begin;

-- The reconciliation layer never copies questionnaire content. It reads the
-- existing private links and exposes only opaque IDs, kinds, amounts and counts
-- to approved administrators; stock counting is open to inventory staff.

create table if not exists public.screening_reconciliation_notes (
  id bigint generated always as identity primary key,
  item_kind text not null check (item_kind in ('stock_unrecorded', 'payment_unverified', 'receipt_unlinked', 'cash_amount_mismatch')),
  response_id bigint references public.questionnaire_responses(id) on delete cascade,
  subject_key text collate "C" not null check (subject_key ~ '^[A-Za-z0-9_-]{1,40}$'),
  action text not null check (action in ('resolve', 'reopen')),
  note text not null check (char_length(note) between 1 and 300 and note = btrim(note) and note !~ '[[:cntrl:]]'),
  actor_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  check ((item_kind = 'receipt_unlinked') = (response_id is null))
);

create index if not exists screening_reconciliation_notes_item_idx
  on public.screening_reconciliation_notes (item_kind, response_id, subject_key, id desc);

create table if not exists public.screening_stock_counts (
  id uuid primary key default gen_random_uuid(),
  lot_id uuid not null references public.screening_stock_lots(id),
  counted integer not null check (counted between 0 and 2147483647),
  expected integer not null check (expected >= 0),
  counted_at timestamptz not null default clock_timestamp(),
  actor_id uuid not null,
  request_id uuid not null,
  unique (actor_id, request_id)
);

create index if not exists screening_stock_counts_lot_idx
  on public.screening_stock_counts (lot_id, counted_at desc);

create table if not exists public.screening_reconciliation_closes (
  month date primary key check (extract(day from month) = 1),
  closed_at timestamptz not null default clock_timestamp(),
  closed_by uuid not null,
  open_items integer not null check (open_items >= 0),
  snapshot jsonb not null
);

alter table public.screening_reconciliation_notes enable row level security;
alter table public.screening_stock_counts enable row level security;
alter table public.screening_reconciliation_closes enable row level security;

revoke all on public.screening_reconciliation_notes, public.screening_stock_counts,
  public.screening_reconciliation_closes from public, anon, authenticated, service_role;
revoke all on sequence public.screening_reconciliation_notes_id_seq from public, anon, authenticated, service_role;

comment on table public.screening_reconciliation_notes is
  'Append-only administrator sign-off for reconciliation exceptions. Notes must not contain personal data; deleting a questionnaire removes its notes.';
comment on table public.screening_stock_counts is
  'Physical stock counts. A count never changes stock; a variance stays open until a correction movement is recorded.';
comment on table public.screening_reconciliation_closes is
  'Immutable month-end snapshot; later resolutions do not rewrite it.';

create or replace function public.reconciliation_results(p_data jsonb)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$
  select case jsonb_typeof(p_data -> 'screening_interpretation')
    when 'array' then p_data -> 'screening_interpretation'
    when 'string' then jsonb_build_array(p_data -> 'screening_interpretation')
    else '[]'::jsonb
  end;
$$;

-- Donation amounts the cash ledger should explain. Kinds confirmed through
-- LINE Pay and bank transfers (identified by the last-five follow-up) are excluded.
create or replace function public.reconciliation_cash_expected(p_response_id bigint, p_data jsonb)
returns numeric
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select coalesce(sum(case when jsonb_typeof(donation.value -> 'amount') = 'number'
      then (donation.value ->> 'amount')::numeric end), 0)
  from jsonb_each(case when jsonb_typeof(p_data -> 'screening_donations') = 'object'
      then p_data -> 'screening_donations' else '{}'::jsonb end) as donation
  where donation.value ->> 'follow_up_type' is distinct from 'last_five'
    and not exists (
      select 1 from public.screening_payment_orders as payment
      where payment.response_id = p_response_id and payment.kind = donation.key and payment.confirmed_at is not null
    );
$$;

create or replace function public.reconciliation_items(p_from timestamptz, p_until timestamptz)
returns table (
  item_kind text, response bigint, subject_key text, occurred timestamptz,
  money numeric, paid boolean, resolved boolean, note text
)
language sql
stable
security definer
set search_path = pg_catalog
as $$
  with kinds(kind) as (values ('hiv'), ('syphilis')),
  receipt_first as (
    select event.receipt, min(event.recorded_at) as first_at
    from public.cash_ledger_events as event group by event.receipt
  ),
  raw as (
    -- A recorded result without an initial stock use: the kit was probably
    -- handed out but never deducted. `paid` lists verified LINE Pay cases first.
    select 'stock_unrecorded'::text as item_kind, r.id as response, (k.kind collate "C") as subject_key,
      r.created_at as occurred, null::numeric as money,
      exists (
        select 1 from public.screening_payment_orders as payment
        where payment.response_id = r.id and payment.kind = k.kind
          and payment.confirmed_at is not null and payment.refunded_amount < payment.amount
      ) as paid
    from public.questionnaire_responses as r
    cross join kinds as k
    where r.status = 'submitted'
      and public.reconciliation_results(r.response_data) ?| array[k.kind || '_positive', k.kind || '_negative']
      and not exists (
        select 1 from public.screening_stock_response_links as link
        where link.response_id = r.id and link.screening_kind = k.kind and link.initial_use
      )
    union all
    -- Stock was used and a donation was promised, yet no confirmed payment or cash receipt exists.
    select 'payment_unverified', r.id, (k.kind collate "C"), used.used_at,
      case when jsonb_typeof(r.response_data -> 'screening_donations' -> k.kind -> 'amount') = 'number'
        then (r.response_data -> 'screening_donations' -> k.kind ->> 'amount')::numeric end,
      false
    from public.questionnaire_responses as r
    cross join kinds as k
    cross join lateral (
      select min(movement.created_at) as used_at
      from public.screening_stock_response_links as link
      join public.screening_stock_movements as movement on movement.id = link.movement_id
      where link.response_id = r.id and link.screening_kind = k.kind and link.initial_use
    ) as used
    where r.status = 'submitted' and used.used_at is not null
      and jsonb_typeof(r.response_data -> 'screening_donations' -> k.kind) = 'object'
      and not exists (
        select 1 from public.screening_payment_orders as payment
        where payment.response_id = r.id and payment.kind = k.kind and payment.confirmed_at is not null
      )
      and not exists (select 1 from public.screening_cash_document_links as link where link.response_id = r.id)
    union all
    -- LINE Pay checkouts keep no donation snapshot, so an unconfirmed order whose kit was used is checked here.
    select 'payment_unverified', r.id, (payment.kind collate "C"), used.used_at, payment.amount::numeric, false
    from public.screening_payment_orders as payment
    join public.questionnaire_responses as r on r.id = payment.response_id
    cross join lateral (
      select min(movement.created_at) as used_at
      from public.screening_stock_response_links as link
      join public.screening_stock_movements as movement on movement.id = link.movement_id
      where link.response_id = r.id and link.screening_kind = payment.kind and link.initial_use
    ) as used
    where r.status = 'submitted' and used.used_at is not null
      and payment.confirmed_at is null and payment.refunded_amount = 0
      and not exists (select 1 from public.screening_cash_document_links as link where link.response_id = r.id)
    union all
    -- Cash received and still holding a balance, but not tied to any screening.
    select 'receipt_unlinked', null::bigint, receipt.receipt, rf.first_at,
      (receipt.gross - receipt.refunded)::numeric, false
    from public.cash_ledger_receipts as receipt
    join receipt_first as rf on rf.receipt = receipt.receipt
    where receipt.gross - receipt.refunded > 0
      and not exists (select 1 from public.screening_cash_document_links as link where link.cash_receipt = receipt.receipt)
    union all
    -- A linked receipt whose net amount differs from the donation the questionnaire recorded.
    select 'cash_amount_mismatch', r.id, ('cash' collate "C"), rf.first_at,
      (receipt.gross - receipt.refunded)::numeric, false
    from public.screening_cash_document_links as link
    join public.cash_ledger_receipts as receipt on receipt.receipt = link.cash_receipt
    join receipt_first as rf on rf.receipt = link.cash_receipt
    join public.questionnaire_responses as r on r.id = link.response_id
    where receipt.gross - receipt.refunded is distinct from public.reconciliation_cash_expected(r.id, r.response_data)
  )
  select raw.item_kind, raw.response, raw.subject_key, raw.occurred, raw.money, raw.paid,
    coalesce(latest.action = 'resolve', false), case when latest.action = 'resolve' then latest.note end
  from raw
  left join lateral (
    select n.action, n.note
    from public.screening_reconciliation_notes as n
    where n.item_kind = raw.item_kind and n.subject_key = raw.subject_key
      and n.response_id is not distinct from raw.response
    order by n.id desc limit 1
  ) as latest on true
  where (p_from is null or raw.occurred >= p_from)
    and (p_until is null or raw.occurred < p_until);
$$;

create or replace function public.stock_count_rows()
returns table (
  lot_id uuid, kit text, lot text, available integer,
  counted integer, expected integer, counted_at timestamptz, variance integer
)
language sql
stable
security definer
set search_path = pg_catalog
as $$
  -- Variance left to fix: what the count found missing or extra, minus corrections made since.
  -- A count that matched the system never leaves a variance.
  select stock.id, stock.kit, stock.lot, stock.available, latest.counted, latest.expected, latest.counted_at,
    (case when latest.id is null then null when latest.counted = latest.expected then 0
      else latest.counted - latest.expected - coalesce((
      select sum(movement.delta) from public.screening_stock_movements as movement
      where movement.lot_id = stock.id and movement.action = 'correction' and movement.created_at > latest.counted_at
    ), 0) end)::integer
  from public.screening_stock_lots as stock
  left join lateral (
    select c.id, c.counted, c.expected, c.counted_at
    from public.screening_stock_counts as c
    where c.lot_id = stock.id
    order by c.counted_at desc, c.id desc limit 1
  ) as latest on true;
$$;

create or replace function public.month_bounds(p_month date)
returns tstzrange
language plpgsql
stable
set search_path = pg_catalog
as $$
begin
  if p_month is null or not isfinite(p_month) or p_month < date '2000-01-01' or p_month > date '9000-01-01'
      or extract(day from p_month) <> 1 then
    raise exception 'The first day of a valid month is required' using errcode = '22023';
  end if;
  return tstzrange(p_month::timestamp at time zone 'Asia/Taipei',
    (p_month::timestamp + interval '1 month') at time zone 'Asia/Taipei', '[)');
end;
$$;

create or replace function public.build_reconciliation_report(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  bounds tstzrange := public.month_bounds(p_month);
  from_time timestamptz := lower(bounds);
  until_time timestamptz := upper(bounds);
begin
  return jsonb_build_object(
    'month', p_month,
    'screenings', (
      select jsonb_object_agg(k.kind, jsonb_build_object(
        'positive', (select count(*) from public.questionnaire_responses as r
          where r.status = 'submitted' and r.created_at >= from_time and r.created_at < until_time
            and public.reconciliation_results(r.response_data) ? (k.kind || '_positive')),
        'negative', (select count(*) from public.questionnaire_responses as r
          where r.status = 'submitted' and r.created_at >= from_time and r.created_at < until_time
            and public.reconciliation_results(r.response_data) ? (k.kind || '_negative'))
      ))
      from (values ('hiv'), ('syphilis')) as k(kind)
    ),
    'stock', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'kit', t.kit, 'received', t.received, 'used', t.used, 'waste', t.waste,
        'correction', t.correction, 'available', t.available
      ) order by t.kit), '[]'::jsonb)
      from (
        select s.kit,
          coalesce(sum(m.delta) filter (where m.action = 'receive' and m.created_at >= from_time and m.created_at < until_time), 0) as received,
          coalesce(-sum(m.delta) filter (where m.action in ('use', 'additional_use') and m.created_at >= from_time and m.created_at < until_time), 0) as used,
          coalesce(-sum(m.delta) filter (where m.action = 'waste' and m.created_at >= from_time and m.created_at < until_time), 0) as waste,
          coalesce(sum(m.delta) filter (where m.action = 'correction' and m.created_at >= from_time and m.created_at < until_time), 0) as correction,
          (select coalesce(sum(lot.available), 0) from public.screening_stock_lots as lot where lot.kit = s.kit) as available
        from (values ('hiv_1_month'), ('hiv_3_months'), ('syphilis_1_month')) as s(kit)
        left join public.screening_stock_lots as stock on stock.kit = s.kit
        left join public.screening_stock_movements as m on m.lot_id = stock.id
        group by s.kit
      ) as t
    ),
    'line_pay', (
      select jsonb_build_object(
        'confirmed_orders', count(*) filter (where payment.confirmed_at >= from_time and payment.confirmed_at < until_time),
        'confirmed_amount', coalesce(sum(payment.amount) filter (where payment.confirmed_at >= from_time and payment.confirmed_at < until_time), 0),
        'refunded_amount', coalesce(sum(payment.refunded_amount) filter (where payment.confirmed_at >= from_time and payment.confirmed_at < until_time), 0)
      )
      from public.screening_payment_orders as payment
    ),
    'cash', (
      select jsonb_build_object(
        'received', coalesce(sum(event.delta) filter (where event.action in ('receive', 'correct')), 0),
        'refunded', coalesce(-sum(event.delta) filter (where event.action = 'refund'), 0)
      )
      from public.cash_ledger_events as event
      where event.recorded_at >= from_time and event.recorded_at < until_time
    ),
    'open_items', (
      select coalesce(jsonb_object_agg(grouped.item_kind, grouped.total), '{}'::jsonb)
      from (
        select item.item_kind, count(*) as total
        from public.reconciliation_items(from_time, until_time) as item
        where not item.resolved group by item.item_kind
      ) as grouped
    ),
    'resolved_items', (
      select count(*) from public.reconciliation_items(from_time, until_time) as item where item.resolved
    ),
    'stock_counts', jsonb_build_object(
      'lots_with_stock', (select count(*) from public.screening_stock_lots as lot where lot.available > 0),
      'counted_in_month', (
        select count(distinct c.lot_id) from public.screening_stock_counts as c
        where c.counted_at >= from_time and c.counted_at < until_time
      ),
      'unresolved_variances', (select count(*) from public.stock_count_rows() as sc where sc.variance <> 0)
    )
  );
end;
$$;

create or replace function public.get_reconciliation_report(p_month date)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  perform public.require_screening_document_admin();
  perform public.month_bounds(p_month);
  -- A closed month always shows the saved snapshot, not today's recomputation.
  return coalesce(
    (select closed.snapshot || jsonb_build_object('closed_at', closed.closed_at)
      from public.screening_reconciliation_closes as closed where closed.month = p_month),
    public.build_reconciliation_report(p_month));
end;
$$;

create or replace function public.get_reconciliation_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  perform public.require_screening_document_admin();
  return jsonb_build_object(
    'open_items', (
      select coalesce(jsonb_object_agg(grouped.item_kind, grouped.total), '{}'::jsonb)
      from (
        select item.item_kind, count(*) as total
        from public.reconciliation_items(null, null) as item
        where not item.resolved group by item.item_kind
      ) as grouped
    ),
    -- Pending use is computed, never stored, so it cannot drift from the questionnaires.
    'kits', (
      select jsonb_agg(jsonb_build_object('kit', s.kit, 'available', (
          select coalesce(sum(lot.available), 0) from public.screening_stock_lots as lot where lot.kit = s.kit
        ), 'pending_use', (
          select count(*)
          from public.reconciliation_items(null, null) as item
          join public.questionnaire_responses as r on r.id = item.response
          where item.item_kind = 'stock_unrecorded' and not item.resolved
            and s.kit = case when item.subject_key = 'syphilis' then 'syphilis_1_month'
              when r.response_data ->> 'hiv_window_period' = '1_month' then 'hiv_1_month'
              else 'hiv_3_months' end
        )) order by s.kit)
      from (values ('hiv_1_month'), ('hiv_3_months'), ('syphilis_1_month')) as s(kit)
    ),
    'unresolved_stock_variances', (select count(*) from public.stock_count_rows() as sc where sc.variance <> 0),
    'closed_months', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'month', closed.month, 'closed_at', closed.closed_at, 'open_items', closed.open_items
      ) order by closed.month desc), '[]'::jsonb)
      from (select * from public.screening_reconciliation_closes order by month desc limit 12) as closed
    )
  );
end;
$$;

create or replace function public.list_reconciliation_items(p_month date default null, p_include_resolved boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  bounds tstzrange;
  from_time timestamptz;
  until_time timestamptz;
  total bigint;
  shown jsonb;
begin
  perform public.require_screening_document_admin();
  if p_month is not null then
    bounds := public.month_bounds(p_month);
    from_time := lower(bounds);
    until_time := upper(bounds);
  end if;

  select count(*) into total
  from public.reconciliation_items(from_time, until_time) as item
  where coalesce(p_include_resolved, false) or not item.resolved;

  select coalesce(jsonb_agg(jsonb_build_object(
    'item_kind', page.item_kind, 'response_id', page.response, 'subject', page.subject_key,
    'occurred_at', page.occurred, 'amount', page.money, 'paid', page.paid,
    'resolved', page.resolved, 'note', page.note
  ) order by page.resolved, page.paid desc, page.occurred, page.subject_key), '[]'::jsonb) into shown
  from (
    select * from public.reconciliation_items(from_time, until_time) as item
    where coalesce(p_include_resolved, false) or not item.resolved
    order by item.resolved, item.paid desc, item.occurred, item.subject_key
    limit 300
  ) as page;

  return jsonb_build_object('total', total, 'items', shown);
end;
$$;

create or replace function public.set_reconciliation_resolution(
  p_item_kind text, p_response_id bigint, p_subject text, p_resolved boolean, p_note text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  normalized_note text := btrim(p_note);
  current_item record;
begin
  perform public.require_screening_document_admin();
  if p_item_kind is null or p_item_kind not in ('stock_unrecorded', 'payment_unverified', 'receipt_unlinked', 'cash_amount_mismatch')
      or p_resolved is null or p_subject is null or p_subject collate "C" !~ '^[A-Za-z0-9_-]{1,40}$'
      or (p_item_kind = 'receipt_unlinked') <> (p_response_id is null)
      or normalized_note is null or char_length(normalized_note) not between 1 and 300
      or normalized_note ~ '[[:cntrl:]]' then
    raise exception 'Invalid reconciliation resolution' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'reconciliation:' || p_item_kind || ':' || coalesce(p_response_id::text, '') || ':' || p_subject, 0));
  select item.resolved into current_item
  from public.reconciliation_items(null, null) as item
  where item.item_kind = p_item_kind and item.response is not distinct from p_response_id
    and item.subject_key = p_subject;
  if not found then
    raise exception 'Reconciliation item no longer exists' using errcode = 'P0002';
  end if;
  if current_item.resolved = p_resolved then
    raise exception 'Reconciliation item is already in this state' using errcode = '23505';
  end if;

  insert into public.screening_reconciliation_notes (item_kind, response_id, subject_key, action, note, actor_id)
    values (p_item_kind, p_response_id, p_subject, case when p_resolved then 'resolve' else 'reopen' end,
      normalized_note, auth.uid());
end;
$$;

-- Suggests, never links: an administrator confirms through set_screening_cash_document_link.
create or replace function public.suggest_cash_receipt_matches(p_receipt text)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  normalized_receipt text := upper(btrim(p_receipt, E' \t\n\r\f\x0b') collate "C");
  net integer;
  first_day date;
begin
  perform public.require_screening_document_admin();
  if normalized_receipt is null or normalized_receipt collate "C" !~ '^[A-Z0-9-]{1,40}$' then
    raise exception 'Invalid cash receipt number' using errcode = '22023';
  end if;
  select receipt.gross - receipt.refunded,
    (select (min(event.recorded_at) at time zone 'Asia/Taipei')::date
      from public.cash_ledger_events as event where event.receipt = receipt.receipt)
  into net, first_day
  from public.cash_ledger_receipts as receipt where receipt.receipt = normalized_receipt;
  if not found then
    raise exception 'Cash receipt does not exist' using errcode = 'P0002';
  end if;
  if net <= 0 or exists (
    select 1 from public.screening_cash_document_links as link where link.cash_receipt = normalized_receipt
  ) then
    return '[]'::jsonb;
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'response_id', candidate.id, 'amount', candidate.expected,
      'same_day', candidate.days_apart = 0, 'days_apart', candidate.days_apart
    ) order by candidate.days_apart, candidate.id), '[]'::jsonb)
    from (
      select fm.id, fm.expected, fm.days_apart
      from (
        select r.id, public.reconciliation_cash_expected(r.id, r.response_data) as expected,
          abs((r.created_at at time zone 'Asia/Taipei')::date - first_day) as days_apart
        from public.questionnaire_responses as r
        where r.status = 'submitted' and r.response_data ? 'screening_donations'
          and not exists (select 1 from public.screening_cash_document_links as link where link.response_id = r.id)
          and abs((r.created_at at time zone 'Asia/Taipei')::date - first_day) <= 14
      ) as fm
      where fm.expected = net
      order by fm.days_apart, fm.id
      limit 5
    ) as candidate
  );
end;
$$;

create or replace function public.close_reconciliation_month(p_month date, p_acknowledge_open boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  report jsonb;
  open_total integer;
  current_month_start timestamptz := date_trunc('month', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei';
begin
  perform public.require_screening_document_admin();
  perform public.month_bounds(p_month);
  if (p_month::timestamp at time zone 'Asia/Taipei') >= current_month_start then
    raise exception 'Only completed months can be closed' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('reconciliation_close:' || p_month::text, 0));
  if exists (select 1 from public.screening_reconciliation_closes where month = p_month) then
    raise exception 'This month is already closed' using errcode = '23505';
  end if;

  report := public.build_reconciliation_report(p_month);
  open_total := (select coalesce(sum(value::integer), 0) from jsonb_each_text(report -> 'open_items'))
    + (report -> 'stock_counts' ->> 'unresolved_variances')::integer;
  if open_total > 0 and not coalesce(p_acknowledge_open, false) then
    raise exception 'Open reconciliation items require acknowledgement' using errcode = '22023';
  end if;

  insert into public.screening_reconciliation_closes (month, closed_by, open_items, snapshot)
    values (p_month, auth.uid(), open_total, report || jsonb_build_object('closed_with_open_items', open_total));
  return report || jsonb_build_object('closed_with_open_items', open_total);
end;
$$;

create or replace function public.record_screening_stock_count(p_lot_id uuid, p_counted integer, p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  actor uuid := auth.uid();
  stock public.screening_stock_lots%rowtype;
  existing public.screening_stock_counts%rowtype;
  saved public.screening_stock_counts%rowtype;
begin
  if not public.has_admin_permission('inventory.manage') then
    raise exception 'Inventory management permission required' using errcode = '42501';
  end if;
  if p_lot_id is null or p_request_id is null or p_counted is null or p_counted not between 0 and 2147483647 then
    raise exception 'Invalid stock count' using errcode = '22023';
  end if;

  -- Locking the lot keeps the expected balance consistent with concurrent movements.
  select * into stock from public.screening_stock_lots where id = p_lot_id for update;
  if not found then
    raise exception 'Stock lot does not exist' using errcode = 'P0002';
  end if;
  select * into existing from public.screening_stock_counts where actor_id = actor and request_id = p_request_id;
  if found then
    if existing.lot_id <> p_lot_id or existing.counted <> p_counted then
      raise exception 'Stock count request already used with different input' using errcode = '22023';
    end if;
    return jsonb_build_object('count_id', existing.id, 'expected', existing.expected,
      'counted', existing.counted, 'difference', existing.counted - existing.expected);
  end if;

  insert into public.screening_stock_counts (lot_id, counted, expected, actor_id, request_id)
    values (stock.id, p_counted, stock.available, actor, p_request_id) returning * into saved;
  return jsonb_build_object('count_id', saved.id, 'expected', saved.expected,
    'counted', saved.counted, 'difference', saved.counted - saved.expected);
end;
$$;

create or replace function public.list_stock_count_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if not public.has_admin_permission('inventory.manage') then
    raise exception 'Inventory management permission required' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'lot_id', sc.lot_id, 'kit', sc.kit, 'lot', sc.lot, 'available', sc.available,
      'counted', sc.counted, 'expected', sc.expected, 'counted_at', sc.counted_at, 'variance', sc.variance
    ) order by sc.kit, sc.lot, sc.lot_id), '[]'::jsonb)
    from public.stock_count_rows() as sc
    where sc.available > 0 or coalesce(sc.variance, 0) <> 0
  );
end;
$$;

revoke all on function public.reconciliation_results(jsonb), public.reconciliation_cash_expected(bigint, jsonb),
  public.reconciliation_items(timestamptz, timestamptz), public.stock_count_rows(), public.month_bounds(date),
  public.build_reconciliation_report(date), public.get_reconciliation_report(date),
  public.get_reconciliation_overview(), public.list_reconciliation_items(date, boolean),
  public.set_reconciliation_resolution(text, bigint, text, boolean, text),
  public.suggest_cash_receipt_matches(text), public.close_reconciliation_month(date, boolean),
  public.record_screening_stock_count(uuid, integer, uuid), public.list_stock_count_status()
  from public, anon, authenticated, service_role;
grant execute on function public.get_reconciliation_report(date), public.get_reconciliation_overview(),
  public.list_reconciliation_items(date, boolean),
  public.set_reconciliation_resolution(text, bigint, text, boolean, text),
  public.suggest_cash_receipt_matches(text), public.close_reconciliation_month(date, boolean),
  public.record_screening_stock_count(uuid, integer, uuid), public.list_stock_count_status()
  to authenticated;

commit;
