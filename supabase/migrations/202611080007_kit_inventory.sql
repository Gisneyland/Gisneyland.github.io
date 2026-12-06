begin;

create table if not exists public.screening_stock_lots (
  id uuid primary key default gen_random_uuid(),
  kit text not null check (kit in ('hiv_1_month', 'hiv_3_months', 'syphilis_1_month')),
  lot text not null check (char_length(lot) between 1 and 64 and lot = btrim(lot) and lot !~ '[[:cntrl:]]'),
  available integer not null default 0 check (available >= 0),
  purchase_order text check (char_length(purchase_order) between 1 and 100 and purchase_order = btrim(purchase_order) and purchase_order !~ '[[:cntrl:]]'),
  supplier_invoice text check (char_length(supplier_invoice) between 1 and 100 and supplier_invoice = btrim(supplier_invoice) and supplier_invoice !~ '[[:cntrl:]]'),
  unique (kit, lot)
);

create table if not exists public.screening_stock_movements (
  id uuid primary key default gen_random_uuid(),
  lot_id uuid not null references public.screening_stock_lots(id),
  delta integer not null check (delta between -9999999 and 9999999),
  action text not null,
  created_at timestamptz not null default clock_timestamp(),
  actor_id uuid not null,
  check ((action = 'receive' and delta > 0)
    or (action in ('use', 'additional_use', 'waste') and delta < 0)
    or (action = 'correction' and delta <> 0))
);

create index if not exists screening_stock_movements_lot_idx on public.screening_stock_movements (lot_id, created_at desc);
create index if not exists screening_stock_movements_created_idx on public.screening_stock_movements (created_at desc);

-- Only this private table holds questionnaire identifiers. Deleting a
-- response removes its association, not its stock movement or audit history.
create table if not exists public.screening_stock_response_links (
  movement_id uuid primary key references public.screening_stock_movements(id),
  response_id bigint not null references public.questionnaire_responses(id) on delete cascade,
  screening_kind text not null check (screening_kind in ('hiv', 'syphilis')),
  initial_use boolean not null
);

create index if not exists screening_stock_response_links_response_idx on public.screening_stock_response_links (response_id);
create unique index if not exists screening_stock_response_links_initial_idx
  on public.screening_stock_response_links (response_id, screening_kind) where initial_use;

create table if not exists public.screening_stock_requests (
  actor_id uuid not null,
  request_id uuid not null,
  movement_id uuid unique references public.screening_stock_movements(id),
  primary key (actor_id, request_id)
);

alter table public.screening_stock_lots enable row level security;
alter table public.screening_stock_movements enable row level security;
alter table public.screening_stock_response_links enable row level security;
alter table public.screening_stock_requests enable row level security;

revoke all on public.screening_stock_lots, public.screening_stock_movements,
  public.screening_stock_response_links, public.screening_stock_requests
  from public, anon, authenticated, service_role;
grant select on public.screening_stock_lots, public.screening_stock_movements to authenticated;

drop policy if exists "Procurement reads stock lots" on public.screening_stock_lots;
create policy "Procurement reads stock lots"
  on public.screening_stock_lots for select to authenticated
  using ((select public.has_admin_permission('inventory.manage')));

drop policy if exists "Procurement reads stock movements" on public.screening_stock_movements;
create policy "Procurement reads stock movements"
  on public.screening_stock_movements for select to authenticated
  using ((select public.has_admin_permission('inventory.manage')));

create or replace function public.claim_screening_stock_request(actor uuid, request uuid)
returns uuid
language plpgsql
set search_path = pg_catalog
as $$
declare
  previous_movement uuid;
begin
  -- A concurrent retry waits for the original write; an unsuccessful write
  -- rolls back its claim, so the caller can retry it.
  insert into public.screening_stock_requests (actor_id, request_id) values (actor, request)
    on conflict (actor_id, request_id) do nothing;
  if found then
    return null;
  end if;
  select movement_id into strict previous_movement
  from public.screening_stock_requests
  where actor_id = actor and request_id = request;
  return previous_movement;
end;
$$;

create or replace function public.receive_screening_stock(
  p_kit text, p_lot text, p_quantity integer, p_purchase_order text, p_supplier_invoice text, p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  actor uuid := auth.uid();
  lot_label text := btrim(p_lot);
  po_ref text := nullif(btrim(p_purchase_order), '');
  invoice_ref text := nullif(btrim(p_supplier_invoice), '');
  stock public.screening_stock_lots%rowtype;
  existing public.screening_stock_movements%rowtype;
  movement uuid;
begin
  if not public.has_admin_permission('inventory.manage') then
    raise exception 'Inventory management permission required' using errcode = '42501';
  end if;
  if p_request_id is null or p_kit is null or p_kit not in ('hiv_1_month', 'hiv_3_months', 'syphilis_1_month')
      or p_quantity is null or p_quantity not between 1 and 9999999
      or lot_label is null or char_length(lot_label) not between 1 and 64 or lot_label ~ '[[:cntrl:]]'
      or char_length(po_ref) > 100 or po_ref ~ '[[:cntrl:]]'
      or char_length(invoice_ref) > 100 or invoice_ref ~ '[[:cntrl:]]' then
    raise exception 'Invalid stock receipt' using errcode = '22023';
  end if;

  movement := public.claim_screening_stock_request(actor, p_request_id);
  if movement is not null then
    select * into strict existing from public.screening_stock_movements where id = movement;
    select * into strict stock from public.screening_stock_lots where id = existing.lot_id;
    if existing.action <> 'receive' or existing.delta <> p_quantity
      or stock.kit <> p_kit or stock.lot <> lot_label
      or stock.purchase_order is distinct from po_ref or stock.supplier_invoice is distinct from invoice_ref then
      raise exception 'Stock request already used with different input' using errcode = '22023';
    end if;
    return jsonb_build_object('movement_id', movement, 'lot_id', stock.id);
  end if;

  insert into public.screening_stock_lots (kit, lot, purchase_order, supplier_invoice)
    values (p_kit, lot_label, po_ref, invoice_ref) on conflict (kit, lot) do nothing;
  select * into strict stock from public.screening_stock_lots
    where kit = p_kit and lot = lot_label for update;
  if stock.purchase_order is distinct from po_ref or stock.supplier_invoice is distinct from invoice_ref then
    raise exception 'Stock lot already has different purchasing references' using errcode = '23505';
  end if;
  if stock.available::bigint + p_quantity > 2147483647 then
    raise exception 'Stock balance exceeds the supported range' using errcode = '22023';
  end if;
  update public.screening_stock_lots set available = available + p_quantity where id = stock.id;
  insert into public.screening_stock_movements (lot_id, delta, action, actor_id)
    values (stock.id, p_quantity, 'receive', actor) returning id into movement;
  update public.screening_stock_requests set movement_id = movement
    where actor_id = actor and request_id = p_request_id;
  return jsonb_build_object('movement_id', movement, 'lot_id', stock.id);
end;
$$;

create or replace function public.record_screening_stock(
  p_lot_id uuid, p_action text, p_quantity integer, p_response_id bigint, p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  actor uuid := auth.uid();
  linked boolean := p_action in ('use', 'additional_use');
  stock public.screening_stock_lots%rowtype;
  existing public.screening_stock_movements%rowtype;
  response public.questionnaire_responses%rowtype;
  results jsonb;
  kind text;
  movement uuid;
  quantity_delta integer;
  balance bigint;
  previous_response bigint;
  had_initial_use boolean;
begin
  if linked then
    if not (public.has_admin_permission('questionnaire.read')
      and public.has_admin_permission('questionnaire.consultation')) then
      raise exception 'Questionnaire consultation permission required' using errcode = '42501';
    end if;
  elsif not public.has_admin_permission('inventory.manage') then
    raise exception 'Inventory management permission required' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('use', 'additional_use', 'waste', 'correction')
      or p_lot_id is null or p_request_id is null
      or p_quantity is null or p_quantity not between -9999999 and 9999999 or p_quantity = 0
      or (p_action <> 'correction' and p_quantity < 0)
      or (linked <> (p_response_id is not null)) then
    raise exception 'Invalid stock movement' using errcode = '22023';
  end if;
  quantity_delta := case when p_action = 'correction' then p_quantity else -p_quantity end;

  movement := public.claim_screening_stock_request(actor, p_request_id);
  if movement is not null then
    select * into strict existing from public.screening_stock_movements where id = movement;
    if linked then
      select response_id into previous_response from public.screening_stock_response_links where movement_id = movement;
    end if;
    if existing.lot_id <> p_lot_id or existing.delta <> quantity_delta or existing.action <> p_action
      or previous_response is distinct from p_response_id then
      raise exception 'Stock request already used with different input or its response link was removed'
        using errcode = '22023';
    end if;
    return jsonb_build_object('movement_id', movement, 'lot_id', p_lot_id);
  end if;

  if linked then
    -- Serialize use across lots of the same kind, and lock out concurrent edits
    -- or deletion while validating the result and inserting the private link.
    select * into response from public.questionnaire_responses as r
      where r.id = p_response_id and r.status = 'submitted' for no key update;
    if not found then
      raise exception 'Submitted questionnaire required' using errcode = 'P0002';
    end if;
  end if;
  select * into stock from public.screening_stock_lots where id = p_lot_id for update;
  if not found then
    raise exception 'Stock lot does not exist' using errcode = 'P0002';
  end if;

  if linked then
    kind := case when stock.kit = 'syphilis_1_month' then 'syphilis' else 'hiv' end;
    results := response.response_data -> 'screening_interpretation';
    if jsonb_typeof(results) is distinct from 'array' then
      results := jsonb_build_array(results);
    end if;
    if (results ? (kind || '_positive')) = (results ? (kind || '_negative'))
      or (kind = 'hiv' and response.response_data ->> 'hiv_window_period' is distinct from
        case stock.kit when 'hiv_1_month' then '1_month' else '3_months' end) then
      raise exception 'Questionnaire result does not match this kit' using errcode = '22023';
    end if;
    select exists (
      select 1 from public.screening_stock_response_links as link
      where link.response_id = p_response_id and link.screening_kind = kind and link.initial_use
    ) into had_initial_use;
    if p_action = 'use' and had_initial_use then
      raise exception 'Initial stock use is already recorded for this screening' using errcode = '23505';
    end if;
    if p_action = 'additional_use' and not had_initial_use then
      raise exception 'Initial stock use must be recorded first' using errcode = '22023';
    end if;
  end if;

  balance := stock.available::bigint + quantity_delta;
  if balance not between 0 and 2147483647 then
    raise exception 'Stock balance would be outside the supported range' using errcode = '22023';
  end if;
  update public.screening_stock_lots set available = balance where id = stock.id;
  insert into public.screening_stock_movements (lot_id, delta, action, actor_id)
    values (stock.id, quantity_delta, p_action, actor) returning id into movement;
  if linked then
    insert into public.screening_stock_response_links (movement_id, response_id, screening_kind, initial_use)
      values (movement, p_response_id, kind, p_action = 'use');
  end if;
  update public.screening_stock_requests set movement_id = movement
    where actor_id = actor and request_id = p_request_id;
  return jsonb_build_object('movement_id', movement, 'lot_id', stock.id);
end;
$$;

create or replace function public.get_screening_stock_usage(p_response_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if not (public.has_admin_permission('questionnaire.read')
    and public.has_admin_permission('questionnaire.consultation')) then
    raise exception 'Questionnaire consultation permission required' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', movement.id, 'lot_id', stock.id, 'kit', stock.kit, 'lot', stock.lot,
      'delta', movement.delta, 'action', movement.action, 'created_at', movement.created_at
    ) order by movement.created_at, movement.id), '[]'::jsonb)
    from public.screening_stock_response_links as link
    join public.screening_stock_movements as movement on movement.id = link.movement_id
    join public.screening_stock_lots as stock on stock.id = movement.lot_id
    where link.response_id = p_response_id
  );
end;
$$;

create or replace function public.list_screening_stock_lots()
returns table (id uuid, kit text, lot text, available integer)
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if not (public.has_admin_permission('questionnaire.read')
    and public.has_admin_permission('questionnaire.consultation')) then
    raise exception 'Questionnaire consultation permission required' using errcode = '42501';
  end if;
  return query select stock.id, stock.kit, stock.lot, stock.available
    from public.screening_stock_lots as stock where stock.available > 0 order by stock.kit, stock.lot, stock.id;
end;
$$;

revoke all on function public.claim_screening_stock_request(uuid, uuid),
  public.receive_screening_stock(text, text, integer, text, text, uuid),
  public.record_screening_stock(uuid, text, integer, bigint, uuid),
  public.get_screening_stock_usage(bigint), public.list_screening_stock_lots()
  from public, anon, authenticated, service_role;
grant execute on function public.receive_screening_stock(text, text, integer, text, text, uuid),
  public.record_screening_stock(uuid, text, integer, bigint, uuid),
  public.get_screening_stock_usage(bigint), public.list_screening_stock_lots()
  to authenticated;

create or replace function public.admin_update_staff_profile(
  target_user_id uuid,
  target_status text,
  target_role text,
  target_permissions text[],
  target_screener_number text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  current_profile public.admin_profiles%rowtype;
  keeps_staff_access boolean;
begin
  if auth.uid() is null or not public.has_admin_permission('staff.manage') then
    raise exception 'Staff management permission required';
  end if;
  if target_status is null or target_status not in ('pending', 'approved', 'rejected', 'suspended') then
    raise exception 'Invalid application status';
  end if;
  if target_role is null or target_role not in ('screener', 'administrator') then
    raise exception 'Invalid account role';
  end if;
  if exists (
    select 1
    from unnest(coalesce(target_permissions, array[]::text[])) as supplied(permission)
    where supplied.permission is null or supplied.permission not in (
      'questionnaire.read',
      'questionnaire.consultation',
      'inventory.manage',
      'site_content.manage',
      'staff.manage'
    )
  ) then
    raise exception 'Invalid permission';
  end if;

  select * into current_profile
  from public.admin_profiles
  where user_id = target_user_id
  for update;
  if not found then
    raise exception 'Account application not found';
  end if;
  if target_status = 'approved' and current_profile.privacy_consent_at is null then
    raise exception 'Current privacy consent is required before approval';
  end if;

  keeps_staff_access := target_status = 'approved'
    and (target_role = 'administrator' or 'staff.manage' = any(coalesce(target_permissions, array[]::text[])));

  if target_user_id = auth.uid() and not keeps_staff_access then
    raise exception 'You cannot remove your own staff management access';
  end if;
  if current_profile.approval_status = 'approved'
    and (current_profile.account_role = 'administrator' or 'staff.manage' = any(current_profile.permissions))
    and not keeps_staff_access
    and not exists (
      select 1
      from public.admin_profiles as other_profile
      where other_profile.user_id <> target_user_id
        and other_profile.approval_status = 'approved'
        and other_profile.privacy_consent_at is not null
        and (
          other_profile.account_role = 'administrator'
          or 'staff.manage' = any(coalesce(other_profile.permissions, array[]::text[]))
        )
    ) then
    raise exception 'At least one active staff manager must remain';
  end if;

  update public.admin_profiles
  set approval_status = target_status,
      account_role = target_role,
      permissions = coalesce(target_permissions, array[]::text[]),
      screener_number = nullif(btrim(target_screener_number), ''),
      reviewed_at = case when current_profile.approval_status <> target_status then now() else reviewed_at end,
      reviewed_by = case when current_profile.approval_status <> target_status then auth.uid() else reviewed_by end,
      updated_at = now()
  where user_id = target_user_id;
end;
$$;

revoke all on function public.admin_update_staff_profile(uuid, text, text, text[], text) from public, anon;
grant execute on function public.admin_update_staff_profile(uuid, text, text, text[], text) to authenticated;

commit;
