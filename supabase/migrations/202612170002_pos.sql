begin;

-- Charity merchandise and booth sales. Sales stay in their own ledger: cash
-- screening receipts are matched to questionnaires, so mixing them would raise
-- false "unlinked receipt" reconciliation items. The shift close is the
-- reconciliation point for this ledger.

alter table public.catalog_items
  add column if not exists price integer check (price between 0 and 999999),
  add column if not exists sellable boolean not null default false;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'catalog_items_sellable_price_check') then
    alter table public.catalog_items add constraint catalog_items_sellable_price_check
      check (not sellable or price is not null);
  end if;
end $$;

create table if not exists public.pos_shifts (
  id uuid primary key default gen_random_uuid(),
  opened_by uuid not null,
  opened_at timestamptz not null default clock_timestamp(),
  location text not null check (char_length(location) between 1 and 40 and location = btrim(location) and location !~ '[[:cntrl:]]'),
  content_id uuid references public.site_content(id) on delete set null,
  opening_float integer not null default 0 check (opening_float between 0 and 999999),
  closed_at timestamptz,
  closed_by uuid,
  expected_cash integer,
  counted_cash integer check (counted_cash between 0 and 9999999),
  check ((closed_at is null) = (counted_cash is null))
);
-- One open register per staff member keeps a shift's cash attributable.
create unique index if not exists pos_shifts_one_open_idx on public.pos_shifts (opened_by) where closed_at is null;

create sequence if not exists public.pos_receipt_seq;

create table if not exists public.pos_sales (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null references public.pos_shifts(id),
  receipt_no text not null unique,
  cashier_id uuid not null,
  request_id uuid not null,
  tender text not null check (tender in ('cash', 'transfer', 'line_pay', 'other')),
  total integer not null check (total between 0 and 9999999),
  received integer check (received between 0 and 9999999),
  created_at timestamptz not null default clock_timestamp(),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text check (char_length(void_reason) between 1 and 100),
  unique (cashier_id, request_id),
  check (tender <> 'cash' or received >= total),
  check ((voided_at is null) = (void_reason is null))
);
create index if not exists pos_sales_shift_idx on public.pos_sales (shift_id, created_at);

create table if not exists public.pos_sale_items (
  sale_id uuid not null references public.pos_sales(id),
  item_id uuid not null references public.catalog_items(id),
  label text not null,
  unit_price integer not null check (unit_price >= 0),
  qty integer not null check (qty between 1 and 999),
  primary key (sale_id, item_id)
);

-- On-hand quantity is the sum of movements; sales and voids append, never edit.
create table if not exists public.pos_stock_movements (
  id bigint generated always as identity primary key,
  item_id uuid not null references public.catalog_items(id),
  delta integer not null check (delta <> 0 and delta between -99999 and 99999),
  reason text not null check (reason in ('restock', 'sale', 'void', 'adjust')),
  sale_id uuid references public.pos_sales(id),
  actor_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp()
);
create index if not exists pos_stock_movements_item_idx on public.pos_stock_movements (item_id);

alter table public.pos_shifts enable row level security;
alter table public.pos_sales enable row level security;
alter table public.pos_sale_items enable row level security;
alter table public.pos_stock_movements enable row level security;
revoke all on public.pos_shifts, public.pos_sales, public.pos_sale_items, public.pos_stock_movements
  from public, anon, authenticated, service_role;
revoke all on sequence public.pos_receipt_seq, public.pos_stock_movements_id_seq
  from public, anon, authenticated, service_role;

-- Any approved staff member (volunteers included) may run a register; voids and
-- other people's shifts require an administrator.
create or replace function public.require_pos_staff()
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare staff_role text;
begin
  select staff.account_role into staff_role from public.admin_profiles as staff
  where staff.user_id = auth.uid() and staff.approval_status = 'approved'
    and staff.privacy_consent_at is not null;
  if staff_role is null then
    raise exception 'Approved staff with privacy consent required' using errcode = '42501';
  end if;
  return staff_role;
end;
$$;

create or replace function public.pos_open_shift(p_location text, p_float integer, p_content_id uuid default null)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare new_id uuid;
begin
  perform public.require_pos_staff();
  if p_location is null or char_length(btrim(p_location)) not between 1 and 40 or p_location ~ '[[:cntrl:]]'
      or p_float is null or p_float not between 0 and 999999 then
    raise exception 'Invalid shift' using errcode = '22023';
  end if;
  insert into public.pos_shifts (opened_by, location, opening_float, content_id)
    values (auth.uid(), btrim(p_location), p_float, p_content_id) returning id into new_id;
  return new_id;
exception when unique_violation then
  raise exception 'A shift is already open' using errcode = '23505';
end;
$$;

create or replace function public.pos_list_items()
returns table (id uuid, label text, unit text, price integer, color text, on_hand bigint)
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  perform public.require_pos_staff();
  return query
    select item.id, item.label, item.unit, item.price, category.color,
      coalesce((select sum(move.delta) from public.pos_stock_movements as move where move.item_id = item.id), 0)::bigint
    from public.catalog_items as item
    join public.resource_categories as category on category.id = item.category_id
    where item.enabled and item.sellable
    order by category.sort_order, item.label;
end;
$$;

create or replace function public.pos_checkout(
  p_shift uuid, p_request_id uuid, p_items jsonb, p_tender text, p_received integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  actor uuid := auth.uid();
  shift_row public.pos_shifts%rowtype;
  existing public.pos_sales%rowtype;
  line record;
  item_row public.catalog_items%rowtype;
  stock bigint;
  total integer := 0;
  sale_id uuid;
  receipt text;
begin
  perform public.require_pos_staff();
  if p_request_id is null or p_tender is null or p_tender not in ('cash', 'transfer', 'line_pay', 'other')
      or p_items is null or jsonb_typeof(p_items) <> 'array'
      or jsonb_array_length(p_items) not between 1 and 50 then
    raise exception 'Invalid sale' using errcode = '22023';
  end if;

  -- Retries must wait before checking for an existing sale, even across shifts.
  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || p_request_id::text, 0));
  select * into existing from public.pos_sales where cashier_id = actor and request_id = p_request_id;
  if found then
    return jsonb_build_object('sale_id', existing.id, 'receipt_no', existing.receipt_no, 'total', existing.total,
      'change', case when existing.tender = 'cash' then existing.received - existing.total else 0 end);
  end if;

  select * into shift_row from public.pos_shifts where id = p_shift for update;
  if not found or shift_row.closed_at is not null or shift_row.opened_by <> actor then
    raise exception 'Open your own shift first' using errcode = '22023';
  end if;

  -- Lock items in a stable order so concurrent registers cannot oversell.
  for line in
    select (entry->>'item_id')::uuid as item_id, (entry->>'qty')::integer as qty
    from jsonb_array_elements(p_items) as entry order by 1
  loop
    if line.item_id is null or line.qty is null or line.qty not between 1 and 999 then
      raise exception 'Invalid sale line' using errcode = '22023';
    end if;
    select * into item_row from public.catalog_items where id = line.item_id for update;
    if not found or not item_row.enabled or not item_row.sellable then
      raise exception 'Item is not for sale' using errcode = '22023';
    end if;
    select coalesce(sum(delta), 0) into stock from public.pos_stock_movements where item_id = line.item_id;
    if stock < line.qty then
      raise exception 'Insufficient stock' using errcode = '22023';
    end if;
    total := total + item_row.price * line.qty;
  end loop;
  if total not between 0 and 9999999
      or (select count(distinct entry->>'item_id') from jsonb_array_elements(p_items) as entry) <> jsonb_array_length(p_items) then
    raise exception 'Invalid sale total' using errcode = '22023';
  end if;
  if p_tender = 'cash' and (p_received is null or p_received < total) then
    raise exception 'Received cash is below the total' using errcode = '22023';
  end if;

  receipt := nextval('public.pos_receipt_seq')::text;
  receipt := 'P' || to_char(clock_timestamp() at time zone 'Asia/Taipei', 'YYMMDD') || '-'
    || lpad(receipt, greatest(5, length(receipt)), '0');
  insert into public.pos_sales (shift_id, receipt_no, cashier_id, request_id, tender, total, received)
    values (p_shift, receipt, actor, p_request_id, p_tender, total, case when p_tender = 'cash' then p_received end)
    returning id into sale_id;
  for line in
    select (entry->>'item_id')::uuid as item_id, (entry->>'qty')::integer as qty
    from jsonb_array_elements(p_items) as entry
  loop
    select * into item_row from public.catalog_items where id = line.item_id;
    insert into public.pos_sale_items (sale_id, item_id, label, unit_price, qty)
      values (sale_id, line.item_id, item_row.label, item_row.price, line.qty);
    insert into public.pos_stock_movements (item_id, delta, reason, sale_id, actor_id)
      values (line.item_id, -line.qty, 'sale', sale_id, actor);
  end loop;
  return jsonb_build_object('sale_id', sale_id, 'receipt_no', receipt, 'total', total,
    'change', case when p_tender = 'cash' then p_received - total else 0 end);
end;
$$;

create or replace function public.pos_void_sale(p_sale uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare sale_row public.pos_sales%rowtype; shift_id uuid; shift_closed_at timestamptz; line record;
begin
  if public.require_pos_staff() <> 'administrator' then
    raise exception 'Administrator required' using errcode = '42501';
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 100 then
    raise exception 'Void reason required' using errcode = '22023';
  end if;
  select s.shift_id into shift_id from public.pos_sales as s where s.id = p_sale;
  if not found then
    raise exception 'Sale cannot be voided' using errcode = '22023';
  end if;
  -- Match checkout and close lock order: shift before sale.
  select closed_at into shift_closed_at from public.pos_shifts where id = shift_id for update;
  if not found or shift_closed_at is not null then
    raise exception 'Shift already closed' using errcode = '22023';
  end if;
  select * into sale_row from public.pos_sales where id = p_sale for update;
  if not found or sale_row.voided_at is not null then
    raise exception 'Sale cannot be voided' using errcode = '22023';
  end if;
  update public.pos_sales set voided_at = clock_timestamp(), voided_by = auth.uid(), void_reason = btrim(p_reason)
    where id = p_sale;
  for line in select item_id, qty from public.pos_sale_items where sale_id = p_sale loop
    insert into public.pos_stock_movements (item_id, delta, reason, sale_id, actor_id)
      values (line.item_id, line.qty, 'void', p_sale, auth.uid());
  end loop;
end;
$$;

create or replace function public.pos_restock(p_item uuid, p_delta integer, p_reason text)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare stock bigint;
begin
  perform public.require_pos_staff();
  if not public.has_admin_permission('inventory.manage') then
    raise exception 'Inventory permission required' using errcode = '42501';
  end if;
  if p_reason is null or p_reason not in ('restock', 'adjust') or p_delta is null or p_delta = 0
      or p_delta not between -99999 and 99999 or (p_reason = 'restock' and p_delta < 0) then
    raise exception 'Invalid stock movement' using errcode = '22023';
  end if;
  perform 1 from public.catalog_items where id = p_item and enabled for update;
  if not found then raise exception 'Unknown item' using errcode = '22023'; end if;
  select coalesce(sum(delta), 0) into stock from public.pos_stock_movements where item_id = p_item;
  if stock + p_delta < 0 then raise exception 'Stock cannot go below zero' using errcode = '22023'; end if;
  insert into public.pos_stock_movements (item_id, delta, reason, actor_id) values (p_item, p_delta, p_reason, auth.uid());
end;
$$;

-- Totals are always derived from sales, so a closed shift cannot drift from them.
create or replace function public.pos_shift_summary(p_shift uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare shift_row public.pos_shifts%rowtype;
begin
  if public.require_pos_staff() <> 'administrator'
      and not exists (select 1 from public.pos_shifts where id = p_shift and opened_by = auth.uid()) then
    raise exception 'Not your shift' using errcode = '42501';
  end if;
  select * into shift_row from public.pos_shifts where id = p_shift;
  if not found then raise exception 'Unknown shift' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'shift_id', shift_row.id, 'location', shift_row.location, 'opened_at', shift_row.opened_at,
    'closed_at', shift_row.closed_at, 'opening_float', shift_row.opening_float,
    'counted_cash', shift_row.counted_cash,
    'by_tender', coalesce((select jsonb_object_agg(g.tender, g.total) from (
      select s.tender, sum(s.total) as total from public.pos_sales as s
      where s.shift_id = p_shift and s.voided_at is null group by s.tender) as g), '{}'::jsonb),
    'sale_count', (select count(*) from public.pos_sales where shift_id = p_shift and voided_at is null),
    'void_count', (select count(*) from public.pos_sales where shift_id = p_shift and voided_at is not null),
    'expected_cash', shift_row.opening_float + coalesce((select sum(total) from public.pos_sales
      where shift_id = p_shift and voided_at is null and tender = 'cash'), 0),
    'sales', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'receipt_no', s.receipt_no, 'tender', s.tender,
      'total', s.total, 'created_at', s.created_at, 'voided', s.voided_at is not null) order by s.created_at desc)
      from (select * from public.pos_sales where shift_id = p_shift order by created_at desc limit 100) as s), '[]'::jsonb)
  );
end;
$$;

create or replace function public.pos_current_shift()
returns uuid
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select shift.id from public.pos_shifts as shift
  where shift.opened_by = auth.uid() and shift.closed_at is null and public.require_pos_staff() is not null;
$$;

create or replace function public.pos_close_shift(p_shift uuid, p_counted integer)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare shift_row public.pos_shifts%rowtype; expected integer;
begin
  if p_counted is null or p_counted not between 0 and 9999999 then
    raise exception 'Invalid counted cash' using errcode = '22023';
  end if;
  select * into shift_row from public.pos_shifts where id = p_shift for update;
  if not found or shift_row.closed_at is not null then
    raise exception 'Shift cannot be closed' using errcode = '22023';
  end if;
  if public.require_pos_staff() <> 'administrator' and shift_row.opened_by <> auth.uid() then
    raise exception 'Not your shift' using errcode = '42501';
  end if;
  -- Serialize with checkout and void, which also lock the shift row.
  expected := shift_row.opening_float + coalesce((select sum(total) from public.pos_sales
    where shift_id = p_shift and voided_at is null and tender = 'cash'), 0);
  update public.pos_shifts set closed_at = clock_timestamp(), closed_by = auth.uid(),
    expected_cash = expected, counted_cash = p_counted where id = p_shift;
  return jsonb_build_object('expected_cash', expected, 'counted_cash', p_counted, 'variance', p_counted - expected);
end;
$$;

-- Shifts past one day are probably forgotten; surface them for administrators.
create or replace function public.pos_open_shift_alerts()
returns bigint
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  perform public.require_screening_document_admin();
  return (select count(*) from public.pos_shifts where closed_at is null and opened_at < clock_timestamp() - interval '1 day');
end;
$$;

revoke all on function public.require_pos_staff(), public.pos_open_shift(text, integer, uuid), public.pos_list_items(),
  public.pos_checkout(uuid, uuid, jsonb, text, integer), public.pos_void_sale(uuid, text),
  public.pos_restock(uuid, integer, text), public.pos_shift_summary(uuid), public.pos_current_shift(),
  public.pos_close_shift(uuid, integer), public.pos_open_shift_alerts()
  from public, anon, authenticated, service_role;
revoke all on function public.require_pos_staff() from authenticated;
grant execute on function public.pos_open_shift(text, integer, uuid), public.pos_list_items(),
  public.pos_checkout(uuid, uuid, jsonb, text, integer), public.pos_void_sale(uuid, text),
  public.pos_restock(uuid, integer, text), public.pos_shift_summary(uuid), public.pos_current_shift(),
  public.pos_close_shift(uuid, integer), public.pos_open_shift_alerts() to authenticated;

commit;
