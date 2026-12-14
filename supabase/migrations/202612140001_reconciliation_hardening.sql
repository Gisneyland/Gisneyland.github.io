begin;

-- Replaces four reconciliation heuristics with recorded facts:
--   1. payment_methods.settlement says whether a method is cash, so the cash
--      expectation no longer guesses from the follow-up field.
--   2. questionnaire_responses.submitted_at is set by the database when a
--      response becomes submitted, so reports no longer use the creation time.
--   3. screening_payment_refund_events records when a refund was first seen.
--   4. Sign-offs store a fingerprint of the item they covered, so a changed
--      item needs a new sign-off.
-- Rows that existed before this migration cannot be reconstructed exactly;
-- their dates are backfilled and flagged as estimated.

-- 1. Payment method settlement
alter table public.payment_methods add column if not exists settlement text;

alter table public.payment_methods
  drop constraint if exists payment_methods_valid_settlement,
  drop constraint if exists payment_methods_settlement_required,
  drop constraint if exists payment_methods_provider_settlement;

alter table public.payment_methods
  add constraint payment_methods_valid_settlement
    check (settlement is null or settlement in ('line_pay', 'cash', 'bank_transfer', 'other')),
  add constraint payment_methods_settlement_required check (settlement is not null) not valid,
  add constraint payment_methods_provider_settlement
    check (checkout_provider is null or settlement = 'line_pay') not valid;

-- Only unambiguous rows are classified; everything else stays null and is
-- reported as unclassified until an administrator chooses a value.
update public.payment_methods set settlement = 'line_pay'
  where settlement is null and checkout_provider = 'line_pay';
update public.payment_methods set settlement = id
  where settlement is null and id in ('cash', 'bank_transfer') and checkout_provider is null;
update public.payment_methods set settlement = 'other'
  where settlement is null and id = 'taiwan_pay' and checkout_provider is null;

grant insert (settlement), update (settlement) on table public.payment_methods to authenticated;

-- 2. Server-side submission time
alter table public.questionnaire_responses
  add column if not exists submitted_at timestamptz,
  add column if not exists submitted_at_estimated boolean not null default false;

update public.questionnaire_responses
  set submitted_at = created_at, submitted_at_estimated = true
  where status = 'submitted' and submitted_at is null;

create or replace function public.stamp_questionnaire_submitted_at()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_op = 'INSERT' then
    new.submitted_at := null;
    new.submitted_at_estimated := false;
  else
    -- The time can only be set once, by the database, never by a client.
    new.submitted_at := old.submitted_at;
    new.submitted_at_estimated := old.submitted_at_estimated;
  end if;
  if new.status = 'submitted' and new.submitted_at is null then
    new.submitted_at := clock_timestamp();
  end if;
  return new;
end;
$$;

revoke all on function public.stamp_questionnaire_submitted_at() from public, anon, authenticated, service_role;

drop trigger if exists stamp_questionnaire_submitted_at on public.questionnaire_responses;
create trigger stamp_questionnaire_submitted_at
  before insert or update of status, submitted_at, submitted_at_estimated on public.questionnaire_responses
  for each row execute function public.stamp_questionnaire_submitted_at();

create index if not exists questionnaire_responses_submitted_at_idx
  on public.questionnaire_responses (submitted_at) where status = 'submitted';

-- 3. Refund events
create table if not exists public.screening_payment_refund_events (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.screening_payment_orders(id) on delete cascade,
  delta integer not null check (delta <> 0),
  cumulative integer not null check (cumulative >= 0),
  detected_at timestamptz not null default clock_timestamp(),
  estimated boolean not null default false
);

create index if not exists screening_payment_refund_events_detected_idx
  on public.screening_payment_refund_events (detected_at);

alter table public.screening_payment_refund_events enable row level security;
revoke all on public.screening_payment_refund_events from public, anon, authenticated, service_role;
revoke all on sequence public.screening_payment_refund_events_id_seq from public, anon, authenticated, service_role;

comment on table public.screening_payment_refund_events is
  'Append-only record of refunded_amount changes. detected_at is when this system first saw the refund, not the provider date; estimated rows were backfilled from the order confirmation time.';

insert into public.screening_payment_refund_events (order_id, delta, cumulative, detected_at, estimated)
select payment.id, payment.refunded_amount, payment.refunded_amount,
  coalesce(payment.confirmed_at, payment.created_at), true
from public.screening_payment_orders as payment
where payment.refunded_amount > 0
  and not exists (select 1 from public.screening_payment_refund_events as e where e.order_id = payment.id);

create or replace function public.record_payment_refund_event()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  previous integer := case when tg_op = 'UPDATE' then old.refunded_amount else 0 end;
begin
  if new.refunded_amount is distinct from previous then
    insert into public.screening_payment_refund_events (order_id, delta, cumulative)
      values (new.id, new.refunded_amount - previous, new.refunded_amount);
  end if;
  return null;
end;
$$;

revoke all on function public.record_payment_refund_event() from public, anon, authenticated, service_role;

drop trigger if exists record_payment_refund_event_update on public.screening_payment_orders;
create trigger record_payment_refund_event_update
  after update of refunded_amount on public.screening_payment_orders
  for each row when (old.refunded_amount is distinct from new.refunded_amount)
  execute function public.record_payment_refund_event();

drop trigger if exists record_payment_refund_event_insert on public.screening_payment_orders;
create trigger record_payment_refund_event_insert
  after insert on public.screening_payment_orders
  for each row when (new.refunded_amount <> 0)
  execute function public.record_payment_refund_event();

-- 4. Sign-off fingerprints. Notes written before this migration have no
-- fingerprint and keep covering their item.
alter table public.screening_reconciliation_notes
  add column if not exists fingerprint text not null default '';

-- Cash the ledger should explain: only donations whose payment method is
-- classified as cash and that LINE Pay did not already confirm.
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
  join public.payment_methods as method on method.id = donation.value ->> 'method_id'
  where method.settlement = 'cash'
    and not exists (
      select 1 from public.screening_payment_orders as payment
      where payment.response_id = p_response_id and payment.kind = donation.key and payment.confirmed_at is not null
    );
$$;

drop function if exists public.reconciliation_items(timestamptz, timestamptz);
create function public.reconciliation_items(p_from timestamptz, p_until timestamptz)
returns table (
  item_kind text, response bigint, subject_key text, occurred timestamptz,
  money numeric, paid boolean, resolved boolean, note text, changed boolean, fingerprint text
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
    -- `basis` carries what else the item depends on, so a sign-off covers only the facts it was written for.
    select 'stock_unrecorded'::text as item_kind, r.id as response, (k.kind collate "C") as subject_key,
      coalesce(r.submitted_at, r.created_at) as occurred, null::numeric as money,
      exists (
        select 1 from public.screening_payment_orders as payment
        where payment.response_id = r.id and payment.kind = k.kind
          and payment.confirmed_at is not null and payment.refunded_amount < payment.amount
      ) as paid,
      ''::text as basis
    from public.questionnaire_responses as r
    cross join kinds as k
    where r.status = 'submitted'
      and public.reconciliation_results(r.response_data) ?| array[k.kind || '_positive', k.kind || '_negative']
      and not exists (
        select 1 from public.screening_stock_response_links as link
        where link.response_id = r.id and link.screening_kind = k.kind and link.initial_use
      )
    union all
    select 'payment_unverified', r.id, (k.kind collate "C"), used.used_at,
      case when jsonb_typeof(r.response_data -> 'screening_donations' -> k.kind -> 'amount') = 'number'
        then (r.response_data -> 'screening_donations' -> k.kind ->> 'amount')::numeric end,
      false, ''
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
    select 'payment_unverified', r.id, (payment.kind collate "C"), used.used_at, payment.amount::numeric, false, ''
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
    select 'receipt_unlinked', null::bigint, receipt.receipt, rf.first_at,
      (receipt.gross - receipt.refunded)::numeric, false, ''
    from public.cash_ledger_receipts as receipt
    join receipt_first as rf on rf.receipt = receipt.receipt
    where receipt.gross - receipt.refunded > 0
      and not exists (select 1 from public.screening_cash_document_links as link where link.cash_receipt = receipt.receipt)
    union all
    select 'cash_amount_mismatch', r.id, ('cash' collate "C"), rf.first_at,
      (receipt.gross - receipt.refunded)::numeric, false,
      public.reconciliation_cash_expected(r.id, r.response_data)::text
    from public.screening_cash_document_links as link
    join public.cash_ledger_receipts as receipt on receipt.receipt = link.cash_receipt
    join receipt_first as rf on rf.receipt = link.cash_receipt
    join public.questionnaire_responses as r on r.id = link.response_id
    where receipt.gross - receipt.refunded is distinct from public.reconciliation_cash_expected(r.id, r.response_data)
  ),
  keyed as (
    select raw.*, md5(concat_ws('|', raw.item_kind, coalesce(raw.response::text, ''), raw.subject_key,
      coalesce(raw.money::text, ''), raw.paid::text, raw.basis)) as fp
    from raw
  )
  select keyed.item_kind, keyed.response, keyed.subject_key, keyed.occurred, keyed.money, keyed.paid,
    coalesce(latest.action = 'resolve' and (latest.fingerprint = '' or latest.fingerprint = keyed.fp), false),
    case when latest.action = 'resolve' and (latest.fingerprint = '' or latest.fingerprint = keyed.fp) then latest.note end,
    coalesce(latest.action = 'resolve' and latest.fingerprint <> '' and latest.fingerprint <> keyed.fp, false),
    keyed.fp
  from keyed
  left join lateral (
    select n.action, n.note, n.fingerprint
    from public.screening_reconciliation_notes as n
    where n.item_kind = keyed.item_kind and n.subject_key = keyed.subject_key
      and n.response_id is not distinct from keyed.response
    order by n.id desc limit 1
  ) as latest on true
  where (p_from is null or keyed.occurred >= p_from)
    and (p_until is null or keyed.occurred < p_until);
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
          where r.status = 'submitted' and coalesce(r.submitted_at, r.created_at) >= from_time
            and coalesce(r.submitted_at, r.created_at) < until_time
            and public.reconciliation_results(r.response_data) ? (k.kind || '_positive')),
        'negative', (select count(*) from public.questionnaire_responses as r
          where r.status = 'submitted' and coalesce(r.submitted_at, r.created_at) >= from_time
            and coalesce(r.submitted_at, r.created_at) < until_time
            and public.reconciliation_results(r.response_data) ? (k.kind || '_negative'))
      ))
      from (values ('hiv'), ('syphilis')) as k(kind)
    ),
    'estimated_submissions', (
      select count(*) from public.questionnaire_responses as r
      where r.status = 'submitted' and r.submitted_at_estimated
        and r.submitted_at >= from_time and r.submitted_at < until_time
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
    'line_pay', jsonb_build_object(
      'confirmed_orders', (select count(*) from public.screening_payment_orders as payment
        where payment.confirmed_at >= from_time and payment.confirmed_at < until_time),
      'confirmed_amount', (select coalesce(sum(payment.amount), 0) from public.screening_payment_orders as payment
        where payment.confirmed_at >= from_time and payment.confirmed_at < until_time),
      -- Refunds are counted in the month this system first saw them.
      'refunded_amount', (select coalesce(sum(e.delta), 0) from public.screening_payment_refund_events as e
        where e.detected_at >= from_time and e.detected_at < until_time),
      'estimated_refund_events', (select count(*) from public.screening_payment_refund_events as e
        where e.estimated and e.detected_at >= from_time and e.detected_at < until_time)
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
    'changed_items', (select count(*) from public.reconciliation_items(null, null) as item where item.changed),
    'unclassified_methods', (
      select coalesce(jsonb_agg(method.label order by method.sort_order, method.id), '[]'::jsonb)
      from public.payment_methods as method where method.settlement is null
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
    'resolved', page.resolved, 'changed', page.changed, 'note', page.note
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
  select item.resolved, item.fingerprint into current_item
  from public.reconciliation_items(null, null) as item
  where item.item_kind = p_item_kind and item.response is not distinct from p_response_id
    and item.subject_key = p_subject;
  if not found then
    raise exception 'Reconciliation item no longer exists' using errcode = 'P0002';
  end if;
  if current_item.resolved = p_resolved then
    raise exception 'Reconciliation item is already in this state' using errcode = '23505';
  end if;

  insert into public.screening_reconciliation_notes
      (item_kind, response_id, subject_key, action, note, actor_id, fingerprint)
    values (p_item_kind, p_response_id, p_subject, case when p_resolved then 'resolve' else 'reopen' end,
      normalized_note, auth.uid(), current_item.fingerprint);
end;
$$;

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
          abs((coalesce(r.submitted_at, r.created_at) at time zone 'Asia/Taipei')::date - first_day) as days_apart
        from public.questionnaire_responses as r
        where r.status = 'submitted' and r.response_data ? 'screening_donations'
          and not exists (select 1 from public.screening_cash_document_links as link where link.response_id = r.id)
          and abs((coalesce(r.submitted_at, r.created_at) at time zone 'Asia/Taipei')::date - first_day) <= 14
      ) as fm
      where fm.expected = net
      order by fm.days_apart, fm.id
      limit 5
    ) as candidate
  );
end;
$$;

revoke all on function public.reconciliation_cash_expected(bigint, jsonb),
  public.reconciliation_items(timestamptz, timestamptz), public.build_reconciliation_report(date),
  public.get_reconciliation_overview(), public.list_reconciliation_items(date, boolean),
  public.set_reconciliation_resolution(text, bigint, text, boolean, text),
  public.suggest_cash_receipt_matches(text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_reconciliation_overview(), public.list_reconciliation_items(date, boolean),
  public.set_reconciliation_resolution(text, bigint, text, boolean, text),
  public.suggest_cash_receipt_matches(text)
  to authenticated;

commit;
