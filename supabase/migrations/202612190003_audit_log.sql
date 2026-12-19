begin;

-- 稽核軌跡 (issue #84): who changed finance / master data / permissions.
-- Borrowed from Odoo chatter + EspoCRM audited fields: a database trigger
-- records only the important fields of important tables (never whole
-- rows), so the frontend cannot bypass it and noise stays low.
--
-- Privacy rules baked into the field lists below:
--   * No personal data: admin_profiles email/phone/full_name/nickname/
--     screener_number, volunteer phone/display_name changes, screening
--     response links, transaction ids and checkout URLs are never logged.
--     (nickname/display_name appear only as the record label snapshot so
--     an administrator can tell whose permissions changed.)
--   * No free text bodies: site_content body/summary, form fields,
--     void reasons, notes and snapshots are excluded.
--   * Secrets-ish values are masked: commerce account_number keeps only
--     the last 4 digits; payment account_display / payment_url excluded.
-- An update that touches only unaudited fields (updated_at, body, phone)
-- writes no log row. Retention is permanent (volume is small and the
-- finance trail supports subsidy核銷); there is no delete path.
-- The trigger fails closed: if the audit insert fails, the business
-- write rolls back with it, so a change can never slip through unlogged.

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default clock_timestamp(),
  actor_id uuid,
  actor_label text not null default '系統',
  table_name text not null,
  record_id text not null,
  record_label text not null default '',
  action text not null check (action in ('insert', 'update', 'delete')),
  changes jsonb not null default '{}'::jsonb
    check (jsonb_typeof(changes) = 'object')
);

comment on table public.audit_log is
  '稽核軌跡 (issue #84): trigger-written, administrator-read-only, permanent retention. Important fields only; personal data excluded or masked.';

create index if not exists audit_log_created_idx
  on public.audit_log (created_at desc, id desc);
create index if not exists audit_log_record_idx
  on public.audit_log (table_name, record_id, created_at desc, id desc);
create index if not exists audit_log_actor_idx
  on public.audit_log (actor_id, created_at desc, id desc);

alter table public.audit_log enable row level security;
revoke all on table public.audit_log from public, anon, authenticated, service_role;
grant select on table public.audit_log to authenticated;
drop policy if exists audit_log_administrator_read on public.audit_log;
create policy audit_log_administrator_read
  on public.audit_log for select to authenticated
  using ((select public.is_center_administrator()));

create or replace function public.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  audited_fields text[];
  masked_fields text[] := array[]::text[];
  id_field text := 'id';
  label_field text := 'label';
  old_row jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  new_row jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  field text;
  old_value jsonb;
  new_value jsonb;
  change_set jsonb := '{}'::jsonb;
  actor uuid := auth.uid();
  actor_name text;
begin
  case tg_table_name
    when 'finance_accounts' then
      audited_fields := array['label', 'kind', 'accounting_code', 'enabled'];
    when 'accounting_codes' then
      audited_fields := array['label', 'enabled', 'standard_version', 'successor_code'];
      id_field := 'code';
    when 'catalog_items' then
      audited_fields := array['label', 'unit', 'category_id', 'price', 'sellable',
        'public_visible', 'public_sort_order', 'kit_code', 'enabled'];
    when 'resource_categories' then
      audited_fields := array['label', 'domain', 'sort_order', 'enabled'];
    when 'activity_materials' then
      audited_fields := array['label', 'kind', 'enabled'];
    when 'payment_methods' then
      audited_fields := array['label', 'settlement', 'account_id',
        'checkout_provider', 'sort_order', 'enabled'];
    when 'commerce_settings' then
      audited_fields := array['love_code', 'bank_code', 'account_number',
        'donation_public', 'charity_public',
        'donation_verified_at', 'charity_verified_at'];
      masked_fields := array['account_number'];
      label_field := null;
    when 'reconciliation_rules' then
      audited_fields := array['enabled', 'tolerance'];
      id_field := 'item_kind';
      label_field := 'item_kind';
    when 'admin_profiles' then
      audited_fields := array['approval_status', 'account_role', 'permissions', 'reviewed_by'];
      id_field := 'user_id';
      label_field := 'nickname';
    when 'volunteer_profiles' then
      audited_fields := array['suspended'];
      id_field := 'user_id';
      label_field := 'display_name';
    when 'cash_ledger_receipts' then
      audited_fields := array['gross', 'refunded'];
      id_field := 'receipt';
      label_field := 'receipt';
    when 'pos_sales' then
      audited_fields := array['tender', 'total', 'received', 'voided_at', 'voided_by'];
      label_field := 'receipt_no';
    when 'pos_shifts' then
      audited_fields := array['location', 'opening_float', 'expected_cash',
        'counted_cash', 'closed_at', 'closed_by'];
      label_field := 'location';
    when 'screening_payment_orders' then
      audited_fields := array['kind', 'amount', 'refunded_amount', 'method_id', 'confirmed_at'];
      label_field := 'kind';
    when 'screening_reconciliation_closes' then
      audited_fields := array['closed_by', 'open_items'];
      id_field := 'month';
      label_field := 'month';
    when 'site_content' then
      audited_fields := array['content_type', 'title', 'category',
        'is_published', 'published_at', 'show_on_screening_map'];
      label_field := 'title';
    when 'forms' then
      audited_fields := array['slug', 'title', 'status'];
      label_field := 'title';
    else
      return coalesce(new, old);
  end case;

  foreach field in array audited_fields loop
    old_value := old_row -> field;
    new_value := new_row -> field;
    if tg_op = 'INSERT' and (new_value is null or new_value = 'null'::jsonb) then
      continue;
    end if;
    if tg_op = 'DELETE' and (old_value is null or old_value = 'null'::jsonb) then
      continue;
    end if;
    if tg_op = 'UPDATE' and old_value is not distinct from new_value then
      continue;
    end if;
    if field = any (masked_fields) then
      old_value := case when old_value is null or old_value = 'null'::jsonb then 'null'::jsonb
        else to_jsonb('••' || right(regexp_replace(old_value #>> '{}', '[^0-9]', '', 'g'), 4)) end;
      new_value := case when new_value is null or new_value = 'null'::jsonb then 'null'::jsonb
        else to_jsonb('••' || right(regexp_replace(new_value #>> '{}', '[^0-9]', '', 'g'), 4)) end;
    end if;
    -- Cap long strings so one rename cannot bloat the trail.
    if jsonb_typeof(old_value) = 'string' and length(old_value #>> '{}') > 120 then
      old_value := to_jsonb(left(old_value #>> '{}', 120) || '…');
    end if;
    if jsonb_typeof(new_value) = 'string' and length(new_value #>> '{}') > 120 then
      new_value := to_jsonb(left(new_value #>> '{}', 120) || '…');
    end if;
    change_set := change_set || jsonb_build_object(
      field, jsonb_build_object('old', coalesce(old_value, 'null'::jsonb),
                                'new', coalesce(new_value, 'null'::jsonb)));
  end loop;

  if change_set = '{}'::jsonb then
    return coalesce(new, old);
  end if;

  if actor is not null then
    select profile.nickname into actor_name
    from public.admin_profiles as profile
    where profile.user_id = actor;
  end if;

  insert into public.audit_log
    (actor_id, actor_label, table_name, record_id, record_label, action, changes)
  values (
    actor,
    case when actor is null then '系統'
         else coalesce(nullif(btrim(actor_name), ''), '工作人員') end,
    tg_table_name,
    case when tg_table_name = 'commerce_settings' then 'settings'
         else coalesce(new_row ->> id_field, old_row ->> id_field, '') end,
    left(coalesce(
      case when label_field is null then '捐款與義賣設定'
           else coalesce(new_row ->> label_field, old_row ->> label_field) end,
      ''), 80),
    lower(tg_op),
    change_set
  );
  return coalesce(new, old);
end;
$$;

revoke all on function public.audit_row_change() from public, anon, authenticated;

do $$
declare
  audited_table text;
begin
  foreach audited_table in array array[
    'finance_accounts', 'accounting_codes', 'catalog_items',
    'resource_categories', 'activity_materials', 'payment_methods',
    'commerce_settings', 'reconciliation_rules', 'admin_profiles',
    'volunteer_profiles', 'cash_ledger_receipts', 'pos_sales', 'pos_shifts',
    'screening_payment_orders', 'screening_reconciliation_closes',
    'site_content', 'forms'
  ] loop
    execute format('drop trigger if exists audit_%I on public.%I',
      audited_table, audited_table);
    execute format(
      'create trigger audit_%I after insert or update or delete on public.%I '
      'for each row execute function public.audit_row_change()',
      audited_table, audited_table);
  end loop;
end $$;

commit;
