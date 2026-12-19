begin;

-- 匯入精靈＋重複偵測 (issue #86), borrowed from EspoCRM/Odoo/CiviCRM:
-- CSV upload -> column mapping -> preview validation -> duplicate
-- warnings -> import -> result report, with a whole-batch revert.
-- Supports volunteers (as group invites: a volunteer profile belongs
-- to a login account, so import never fabricates profiles; name and
-- phone from the CSV are used only for duplicate checks inside the
-- RPC call and are never stored) and products (catalog_items).
--
-- Privacy: import_batch_items holds invite emails only so a batch can
-- be reverted; the tables have no client grants and every read/write
-- goes through the RPCs below. RPC results never echo name/phone.
-- Audit: product inserts/deletes fire the #84 audit trigger; each
-- batch also writes one audit_log row with counts only (no emails).

create table if not exists public.import_batches (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('volunteer', 'product')),
  group_id uuid references public.volunteer_groups(id),
  actor_id uuid not null,
  row_count integer not null check (row_count between 0 and 500),
  inserted_count integer not null default 0 check (inserted_count between 0 and 500),
  status text not null default 'active' check (status in ('active', 'reverted')),
  created_at timestamptz not null default clock_timestamp(),
  reverted_at timestamptz,
  reverted_by uuid,
  check ((kind = 'volunteer') = (group_id is not null)),
  check ((status = 'reverted') = (reverted_at is not null))
);

create table if not exists public.import_batch_items (
  batch_id uuid not null references public.import_batches(id) on delete cascade,
  -- product: catalog_items.id; volunteer: invite email (revert only).
  product_id uuid,
  invite_email text check (invite_email is null
    or (invite_email = lower(btrim(invite_email)) and char_length(invite_email) between 3 and 254)),
  check ((product_id is null) <> (invite_email is null))
);
create index if not exists import_batch_items_batch_idx
  on public.import_batch_items (batch_id);
create index if not exists import_batches_actor_idx
  on public.import_batches (actor_id, created_at desc);

alter table public.import_batches enable row level security;
alter table public.import_batch_items enable row level security;
revoke all on public.import_batches, public.import_batch_items
  from public, anon, authenticated, service_role;

-- One audit_log row per batch event, counts only.
create or replace function public.import_audit(
  p_batch uuid, p_kind text, p_action text, p_changes jsonb)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare actor_name text;
begin
  select profile.nickname into actor_name
  from public.admin_profiles as profile where profile.user_id = auth.uid();
  insert into public.audit_log
    (actor_id, actor_label, table_name, record_id, record_label, action, changes)
  values (
    auth.uid(),
    coalesce(nullif(btrim(actor_name), ''), '工作人員'),
    'import_batches', p_batch::text,
    case p_kind when 'volunteer' then '志工匯入' else '產品匯入' end,
    p_action, coalesce(p_changes, '{}'::jsonb));
end;
$$;
revoke all on function public.import_audit(uuid, text, text, jsonb)
  from public, anon, authenticated, service_role;

-- Product import. p_rows: [{row, label, unit, category, price, enabled}]
-- category is the category label (must be an enabled product category;
-- unknown categories are per-row errors, never auto-created).
-- Duplicate = same (category, label) already in catalog_items or
-- earlier in the same file; duplicates are skipped, not errors.
create or replace function public.import_products(p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  batch uuid;
  entry jsonb;
  results jsonb := '[]'::jsonb;
  inserted integer := 0;
  seen text[] := array[]::text[];
  v_label text; v_unit text; v_category text; v_price integer;
  v_enabled boolean; v_category_id uuid; v_id uuid; v_key text;
  v_row integer;
begin
  if not public.has_admin_permission('inventory.manage') then
    raise exception 'Inventory permission required' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array'
      or jsonb_array_length(p_rows) < 1 or jsonb_array_length(p_rows) > 500 then
    raise exception 'Invalid import rows' using errcode = '22023';
  end if;
  insert into public.import_batches (kind, actor_id, row_count)
    values ('product', auth.uid(), jsonb_array_length(p_rows))
    returning id into batch;
  for entry in select value from jsonb_array_elements(p_rows) loop
    v_row := case when entry ->> 'row' ~ '^[0-9]{1,6}$'
      then (entry ->> 'row')::integer else 0 end;
    v_label := btrim(coalesce(entry ->> 'label', ''));
    v_unit := btrim(coalesce(nullif(btrim(entry ->> 'unit'), ''), '個'));
    v_category := btrim(coalesce(entry ->> 'category', ''));
    v_enabled := coalesce(entry ->> 'enabled', 'true') <> 'false';
    v_price := null;
    if nullif(btrim(coalesce(entry ->> 'price', '')), '') is not null then
      if btrim(entry ->> 'price') !~ '^[0-9]{1,6}$' then
        results := results || jsonb_build_object('row', v_row, 'status', 'error', 'reason', '義賣價需為 0–999999 整數');
        continue;
      end if;
      v_price := btrim(entry ->> 'price')::integer;
    end if;
    if char_length(v_label) not between 1 and 60 or v_label ~ '[[:cntrl:]]'
        or char_length(v_unit) not between 1 and 10 then
      results := results || jsonb_build_object('row', v_row, 'status', 'error', 'reason', '產品名稱必填（最多 60 字）、單位最多 10 字');
      continue;
    end if;
    select category.id into v_category_id from public.resource_categories as category
      where category.domain = 'product' and category.label = v_category and category.enabled;
    if v_category_id is null then
      results := results || jsonb_build_object('row', v_row, 'status', 'error',
        'reason', '類別不存在或已停用，請先在產品類別建立');
      continue;
    end if;
    v_key := v_category_id::text || '|' || v_label;
    if v_key = any (seen) or exists (
        select 1 from public.catalog_items as item
        where item.category_id = v_category_id and item.label = v_label) then
      results := results || jsonb_build_object('row', v_row, 'status', 'duplicate',
        'reason', '同類別已有同名產品');
      continue;
    end if;
    seen := seen || v_key;
    insert into public.catalog_items (category_id, label, unit, price, sellable, enabled)
      values (v_category_id, v_label, v_unit, v_price, v_price is not null, v_enabled)
      returning id into v_id;
    insert into public.import_batch_items (batch_id, product_id) values (batch, v_id);
    inserted := inserted + 1;
    results := results || jsonb_build_object('row', v_row, 'status', 'inserted', 'label', v_label);
  end loop;
  update public.import_batches set inserted_count = inserted where id = batch;
  perform public.import_audit(batch, 'product', 'insert', jsonb_build_object(
    'rows', jsonb_build_object('old', null, 'new', jsonb_array_length(p_rows)),
    'inserted', jsonb_build_object('old', null, 'new', inserted)));
  return jsonb_build_object('batch_id', batch, 'inserted', inserted, 'results', results);
end;
$$;

-- Volunteer import = group invites. p_rows: [{row, email, name, phone}]
-- name/phone are duplicate-check inputs only and are never stored.
-- Duplicates: same email earlier in file, an unexpired invite for the
-- group, or an existing group member with that login email. A phone
-- that matches an existing volunteer profile (different email) is a
-- duplicate warning: skipped unless p_allow_phone_duplicates, because
-- families may legitimately share a phone.
create or replace function public.import_volunteer_invites(
  p_group uuid, p_rows jsonb, p_allow_phone_duplicates boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  batch uuid;
  entry jsonb;
  results jsonb := '[]'::jsonb;
  inserted integer := 0;
  seen text[] := array[]::text[];
  seen_phones text[] := array[]::text[];
  v_email text; v_phone text; v_row integer;
begin
  if public.volunteer_group_access(p_group, auth.uid()) is distinct from 'staff' then
    raise exception 'Group staff required' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array'
      or jsonb_array_length(p_rows) < 1 or jsonb_array_length(p_rows) > 500
      or not exists (select 1 from public.volunteer_groups where id = p_group and enabled) then
    raise exception 'Invalid import rows' using errcode = '22023';
  end if;
  -- Expired invites never block a fresh import.
  delete from public.volunteer_invites
    where group_id = p_group and expires_at < clock_timestamp();
  insert into public.import_batches (kind, group_id, actor_id, row_count)
    values ('volunteer', p_group, auth.uid(), jsonb_array_length(p_rows))
    returning id into batch;
  for entry in select value from jsonb_array_elements(p_rows) loop
    v_row := case when entry ->> 'row' ~ '^[0-9]{1,6}$'
      then (entry ->> 'row')::integer else 0 end;
    v_email := lower(btrim(coalesce(entry ->> 'email', '')));
    v_phone := regexp_replace(coalesce(entry ->> 'phone', ''), '[^0-9]', '', 'g');
    if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
        or char_length(v_email) > 254 then
      results := results || jsonb_build_object('row', v_row, 'status', 'error', 'reason', '信箱格式不正確');
      continue;
    end if;
    if v_phone <> '' and char_length(v_phone) not between 6 and 20 then
      results := results || jsonb_build_object('row', v_row, 'status', 'error', 'reason', '電話格式不正確');
      continue;
    end if;
    if v_email = any (seen) then
      results := results || jsonb_build_object('row', v_row, 'status', 'duplicate', 'reason', '檔案內信箱重複');
      continue;
    end if;
    seen := seen || v_email;
    if exists (select 1 from public.volunteer_invites as invite
        where invite.group_id = p_group and invite.email = v_email) then
      results := results || jsonb_build_object('row', v_row, 'status', 'duplicate', 'reason', '已邀請、待加入');
      continue;
    end if;
    if exists (select 1 from public.volunteer_group_members as member
        join auth.users as account on account.id = member.volunteer_id
        where member.group_id = p_group and member.status <> 'removed'
          and lower(coalesce(account.email, '')) = v_email) then
      results := results || jsonb_build_object('row', v_row, 'status', 'duplicate', 'reason', '已是本組成員');
      continue;
    end if;
    if v_phone <> '' and not coalesce(p_allow_phone_duplicates, false) and (
        v_phone = any (seen_phones) or exists (
          select 1 from public.volunteer_profiles as profile
          join auth.users as account on account.id = profile.user_id
          where regexp_replace(coalesce(profile.phone, ''), '[^0-9]', '', 'g') = v_phone
            and lower(coalesce(account.email, '')) <> v_email)) then
      results := results || jsonb_build_object('row', v_row, 'status', 'duplicate',
        'reason', '電話與既有志工或檔案內其他列重複');
      continue;
    end if;
    if v_phone <> '' then seen_phones := seen_phones || v_phone; end if;
    insert into public.volunteer_invites (email, group_id, invited_by, expires_at)
      values (v_email, p_group, auth.uid(), clock_timestamp() + interval '14 days');
    insert into public.import_batch_items (batch_id, invite_email) values (batch, v_email);
    inserted := inserted + 1;
    results := results || jsonb_build_object('row', v_row, 'status', 'inserted');
  end loop;
  update public.import_batches set inserted_count = inserted where id = batch;
  perform public.import_audit(batch, 'volunteer', 'insert', jsonb_build_object(
    'rows', jsonb_build_object('old', null, 'new', jsonb_array_length(p_rows)),
    'inserted', jsonb_build_object('old', null, 'new', inserted)));
  return jsonb_build_object('batch_id', batch, 'inserted', inserted, 'results', results);
end;
$$;

-- Duplicate check for the single-invite form (issue #86: warn before
-- inviting). Returns a status code only, never other people's data.
create or replace function public.volunteer_invite_duplicate_check(p_group uuid, p_email text)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare normalized text := lower(btrim(coalesce(p_email, '')));
begin
  if public.volunteer_group_access(p_group, auth.uid()) is distinct from 'staff' then
    raise exception 'Group staff required' using errcode = '42501';
  end if;
  if exists (select 1 from public.volunteer_group_members as member
      join auth.users as account on account.id = member.volunteer_id
      where member.group_id = p_group and member.status <> 'removed'
        and lower(coalesce(account.email, '')) = normalized) then
    return 'member';
  end if;
  if exists (select 1 from public.volunteer_invites as invite
      where invite.group_id = p_group and invite.email = normalized
        and invite.expires_at > clock_timestamp()) then
    return 'invited';
  end if;
  return 'ok';
end;
$$;

-- Recent batches the caller may revert: their own, plus (for
-- administrators) everyone's product batches and volunteer batches of
-- groups they staff. Counts and group label only, no emails.
create or replace function public.import_list_batches(p_kind text)
returns table (id uuid, kind text, group_label text, row_count integer,
  inserted_count integer, status text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
begin
  if auth.uid() is null or p_kind not in ('volunteer', 'product') then
    raise exception 'Invalid request' using errcode = '22023';
  end if;
  return query
    select batch.id, batch.kind, grp.label, batch.row_count,
      batch.inserted_count, batch.status, batch.created_at
    from public.import_batches as batch
    left join public.volunteer_groups as grp on grp.id = batch.group_id
    where batch.kind = p_kind
      and (batch.actor_id = auth.uid()
        or (p_kind = 'product' and public.is_center_administrator())
        or (p_kind = 'volunteer'
          and public.volunteer_group_access(batch.group_id, auth.uid()) = 'staff'))
    order by batch.created_at desc
    limit 20;
end;
$$;

-- Whole-batch revert. Products: delete what the batch inserted; rows
-- already referenced (sales, stock, links) are disabled instead and
-- reported, never force-deleted. Volunteers: delete invites that are
-- still pending; someone who already joined is reported, not removed.
create or replace function public.import_revert_batch(p_batch uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  batch public.import_batches%rowtype;
  item record;
  removed integer := 0;
  disabled integer := 0;
  gone integer := 0;
begin
  select * into batch from public.import_batches where id = p_batch for update;
  if not found then raise exception 'Unknown batch' using errcode = 'P0002'; end if;
  if batch.status = 'reverted' then
    return jsonb_build_object('batch_id', batch.id, 'already_reverted', true,
      'removed', 0, 'disabled', 0, 'gone', 0);
  end if;
  if batch.kind = 'product' then
    if batch.actor_id <> auth.uid() and not public.is_center_administrator() then
      raise exception 'Batch owner or administrator required' using errcode = '42501';
    end if;
    if not public.has_admin_permission('inventory.manage') then
      raise exception 'Inventory permission required' using errcode = '42501';
    end if;
    for item in select product_id from public.import_batch_items where batch_id = batch.id loop
      begin
        delete from public.catalog_items where id = item.product_id;
        if found then removed := removed + 1; else gone := gone + 1; end if;
      exception when foreign_key_violation then
        update public.catalog_items set enabled = false where id = item.product_id;
        disabled := disabled + 1;
      end;
    end loop;
  else
    if public.volunteer_group_access(batch.group_id, auth.uid()) is distinct from 'staff' then
      raise exception 'Group staff required' using errcode = '42501';
    end if;
    for item in select invite_email from public.import_batch_items where batch_id = batch.id loop
      delete from public.volunteer_invites
        where group_id = batch.group_id and email = item.invite_email;
      if found then removed := removed + 1; else gone := gone + 1; end if;
    end loop;
  end if;
  update public.import_batches
    set status = 'reverted', reverted_at = clock_timestamp(), reverted_by = auth.uid()
    where id = batch.id;
  perform public.import_audit(batch.id, batch.kind, 'update', jsonb_build_object(
    'status', jsonb_build_object('old', 'active', 'new', 'reverted'),
    'removed', jsonb_build_object('old', null, 'new', removed),
    'disabled', jsonb_build_object('old', null, 'new', disabled)));
  return jsonb_build_object('batch_id', batch.id, 'already_reverted', false,
    'removed', removed, 'disabled', disabled, 'gone', gone);
end;
$$;

revoke all on function public.import_products(jsonb),
  public.import_volunteer_invites(uuid, jsonb, boolean),
  public.volunteer_invite_duplicate_check(uuid, text),
  public.import_list_batches(text),
  public.import_revert_batch(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.import_products(jsonb),
  public.import_volunteer_invites(uuid, jsonb, boolean),
  public.volunteer_invite_duplicate_check(uuid, text),
  public.import_list_batches(text),
  public.import_revert_batch(uuid)
  to authenticated;

commit;
