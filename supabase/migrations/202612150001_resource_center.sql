begin;

-- Resource center: one shared set of definitions (categories, products,
-- accounts, accounting codes, reconciliation switches) that payments,
-- inventory, screenings and events point to instead of each module keeping
-- its own hard-coded list. Records are retired with `enabled = false`, never
-- deleted, so existing references cannot dangle. Existing permissions are
-- reused: inventory.manage runs products and categories, administrators run
-- finance definitions, and either may attach resources to activities.

create or replace function public.is_center_administrator()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1 from public.admin_profiles as staff
    where staff.user_id = (select auth.uid())
      and staff.account_role = 'administrator' and staff.approval_status = 'approved'
      and staff.privacy_consent_at is not null
  );
$$;

create table if not exists public.resource_categories (
  id uuid primary key default gen_random_uuid(),
  domain text not null check (domain in ('product', 'event')),
  label text not null check (char_length(label) between 1 and 40 and label = btrim(label) and label !~ '[[:cntrl:]]'),
  color text not null default '#6b7280' check (color ~ '^#[0-9a-f]{6}$'),
  sort_order integer not null default 100 check (sort_order between 0 and 9999),
  enabled boolean not null default true,
  unique (domain, label)
);

create table if not exists public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.resource_categories(id),
  label text not null check (char_length(label) between 1 and 60 and label = btrim(label) and label !~ '[[:cntrl:]]'),
  unit text not null default '個' check (char_length(unit) between 1 and 10 and unit = btrim(unit)),
  attributes jsonb not null default '{}'::jsonb
    check (jsonb_typeof(attributes) = 'object' and pg_column_size(attributes) <= 2048),
  -- Maps the item to a legacy screening kit so existing stock keeps working.
  kit_code text unique check (kit_code in ('hiv_1_month', 'hiv_3_months', 'syphilis_1_month')),
  enabled boolean not null default true,
  unique (category_id, label)
);

create table if not exists public.accounting_codes (
  code text primary key check (code ~ '^[A-Za-z0-9.-]{1,20}$'),
  label text not null check (char_length(label) between 1 and 40 and label = btrim(label) and label !~ '[[:cntrl:]]'),
  enabled boolean not null default true
);

create table if not exists public.finance_accounts (
  id uuid primary key default gen_random_uuid(),
  label text not null unique check (char_length(label) between 1 and 40 and label = btrim(label) and label !~ '[[:cntrl:]]'),
  kind text not null check (kind in ('cash', 'bank', 'line_pay', 'other')),
  accounting_code text references public.accounting_codes(code) on update cascade,
  enabled boolean not null default true
);

-- Each reconciliation check can be switched off by an administrator.
create table if not exists public.reconciliation_rules (
  item_kind text primary key check (item_kind in ('stock_unrecorded', 'payment_unverified', 'receipt_unlinked', 'cash_amount_mismatch')),
  enabled boolean not null default true,
  changed_by uuid,
  changed_at timestamptz not null default now()
);
insert into public.reconciliation_rules (item_kind)
  values ('stock_unrecorded'), ('payment_unverified'), ('receipt_unlinked'), ('cash_amount_mismatch')
  on conflict do nothing;

-- One generic link table lets any activity or screening pick resources.
create table if not exists public.resource_links (
  id bigint generated always as identity primary key,
  resource_type text not null check (resource_type in ('catalog_item', 'finance_account')),
  resource_id uuid not null,
  context_type text not null check (context_type in ('event', 'screening')),
  context_key text not null check (context_key ~ '^[A-Za-z0-9_-]{1,64}$'),
  quantity integer not null default 1 check (quantity between 1 and 100000),
  created_by uuid not null default auth.uid(),
  unique (resource_type, resource_id, context_type, context_key)
);
create index if not exists resource_links_context_idx on public.resource_links (context_type, context_key);

create or replace function public.check_resource_link_target()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if (new.resource_type = 'catalog_item' and not exists (
        select 1 from public.catalog_items as item where item.id = new.resource_id and item.enabled))
      or (new.resource_type = 'finance_account' and not exists (
        select 1 from public.finance_accounts as account where account.id = new.resource_id and account.enabled)) then
    raise exception 'Resource does not exist or is retired' using errcode = '23503';
  end if;
  return new;
end;
$$;
revoke all on function public.check_resource_link_target() from public, anon, authenticated, service_role;
drop trigger if exists check_resource_link_target on public.resource_links;
create trigger check_resource_link_target before insert or update on public.resource_links
  for each row execute function public.check_resource_link_target();

alter table public.payment_methods
  add column if not exists account_id uuid references public.finance_accounts(id);
grant insert (account_id), update (account_id) on table public.payment_methods to authenticated;

alter table public.screening_stock_lots
  add column if not exists catalog_item_id uuid references public.catalog_items(id);

-- Seed the legacy kits as catalog items and attach existing lots.
insert into public.resource_categories (domain, label, color, sort_order)
  values ('product', '篩檢試劑', '#2563eb', 10) on conflict do nothing;
insert into public.catalog_items (category_id, label, unit, kit_code)
select category.id, kit.label, '份', kit.code
from public.resource_categories as category
cross join (values ('hiv_1_month', 'HIV 一個月空窗期'), ('hiv_3_months', 'HIV 三個月空窗期'),
  ('syphilis_1_month', '梅毒一個月空窗期')) as kit(code, label)
where category.domain = 'product' and category.label = '篩檢試劑'
on conflict do nothing;
update public.screening_stock_lots as lot set catalog_item_id = item.id
  from public.catalog_items as item where item.kit_code = lot.kit and lot.catalog_item_id is null;

-- Receipt creates lots through an existing RPC; map new lots without changing
-- that RPC's signature or overwriting an explicitly assigned product.
create or replace function public.map_stock_lot_catalog_item()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if new.catalog_item_id is null then
    select item.id into new.catalog_item_id from public.catalog_items as item where item.kit_code = new.kit;
  end if;
  return new;
end;
$$;
revoke all on function public.map_stock_lot_catalog_item() from public, anon, authenticated, service_role;
drop trigger if exists map_stock_lot_catalog_item on public.screening_stock_lots;
create trigger map_stock_lot_catalog_item before insert on public.screening_stock_lots
  for each row execute function public.map_stock_lot_catalog_item();

insert into public.finance_accounts (label, kind)
  values ('現金', 'cash'), ('銀行帳戶', 'bank'), ('LINE Pay', 'line_pay') on conflict do nothing;

alter table public.resource_categories enable row level security;
alter table public.catalog_items enable row level security;
alter table public.accounting_codes enable row level security;
alter table public.finance_accounts enable row level security;
alter table public.reconciliation_rules enable row level security;
alter table public.resource_links enable row level security;

revoke all on public.resource_categories, public.catalog_items, public.accounting_codes,
  public.finance_accounts, public.reconciliation_rules, public.resource_links
  from public, anon, authenticated, service_role;
revoke all on sequence public.resource_links_id_seq from public, anon, authenticated, service_role;

grant select, insert, update on public.resource_categories, public.catalog_items,
  public.accounting_codes, public.finance_accounts to authenticated;
grant select, update (enabled, changed_by, changed_at) on public.reconciliation_rules to authenticated;
grant select, insert, update (quantity), delete on public.resource_links to authenticated;
grant usage on sequence public.resource_links_id_seq to authenticated;

-- Any approved staff member can read definitions to fill pickers.
create policy "Staff read categories" on public.resource_categories for select to authenticated
  using ((select public.has_admin_permission('questionnaire.read') or public.has_admin_permission('inventory.manage')
    or public.has_admin_permission('site_content.manage') or public.has_admin_permission('accounting.read')));
create policy "Staff read items" on public.catalog_items for select to authenticated
  using ((select public.has_admin_permission('questionnaire.read') or public.has_admin_permission('inventory.manage')
    or public.has_admin_permission('site_content.manage')));
create policy "Finance reads codes" on public.accounting_codes for select to authenticated
  using ((select public.has_admin_permission('accounting.read')));
create policy "Finance reads accounts" on public.finance_accounts for select to authenticated
  using ((select public.has_admin_permission('accounting.read')));
create policy "Admins read rules" on public.reconciliation_rules for select to authenticated
  using ((select public.is_center_administrator()));
create policy "Staff read links" on public.resource_links for select to authenticated
  using ((select public.has_admin_permission('questionnaire.read') or public.has_admin_permission('inventory.manage')
    or public.has_admin_permission('site_content.manage')));

create policy "Procurement writes categories" on public.resource_categories for insert to authenticated
  with check (((select public.has_admin_permission('inventory.manage')) and domain = 'product' or (select public.is_center_administrator())));
create policy "Procurement updates categories" on public.resource_categories for update to authenticated
  using (((select public.has_admin_permission('inventory.manage')) and domain = 'product' or (select public.is_center_administrator())))
  with check (((select public.has_admin_permission('inventory.manage')) and domain = 'product' or (select public.is_center_administrator())));
create policy "Procurement writes items" on public.catalog_items for insert to authenticated
  with check ((select public.has_admin_permission('inventory.manage')));
create policy "Procurement updates items" on public.catalog_items for update to authenticated
  using ((select public.has_admin_permission('inventory.manage')))
  with check ((select public.has_admin_permission('inventory.manage')));
create policy "Admins write codes" on public.accounting_codes for insert to authenticated
  with check ((select public.is_center_administrator()));
create policy "Admins update codes" on public.accounting_codes for update to authenticated
  using ((select public.is_center_administrator())) with check ((select public.is_center_administrator()));
create policy "Admins write accounts" on public.finance_accounts for insert to authenticated
  with check ((select public.is_center_administrator()));
create policy "Admins update accounts" on public.finance_accounts for update to authenticated
  using ((select public.is_center_administrator())) with check ((select public.is_center_administrator()));
create policy "Admins update rules" on public.reconciliation_rules for update to authenticated
  using ((select public.is_center_administrator())) with check ((select public.is_center_administrator()));
create policy "Staff attach resources" on public.resource_links for insert to authenticated
  with check ((select public.has_admin_permission('inventory.manage') or public.has_admin_permission('site_content.manage')
    or public.is_center_administrator()));
create policy "Staff update links" on public.resource_links for update to authenticated
  using ((select public.has_admin_permission('inventory.manage') or public.has_admin_permission('site_content.manage')
    or public.is_center_administrator()))
  with check ((select public.has_admin_permission('inventory.manage') or public.has_admin_permission('site_content.manage')
    or public.is_center_administrator()));
create policy "Staff detach resources" on public.resource_links for delete to authenticated
  using ((select public.has_admin_permission('inventory.manage') or public.has_admin_permission('site_content.manage')
    or public.is_center_administrator()));

-- Reconciliation switches: the original function keeps its logic and a thin
-- wrapper drops the kinds an administrator turned off.
alter function public.reconciliation_items(timestamptz, timestamptz) rename to reconciliation_items_all;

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
  select item.* from public.reconciliation_items_all(p_from, p_until) as item
  where coalesce((select rule.enabled from public.reconciliation_rules as rule where rule.item_kind = item.item_kind), true);
$$;

-- Lot to product assignment for stock that predates the catalog.
create or replace function public.assign_stock_lot_item(p_lot_id uuid, p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if not public.has_admin_permission('inventory.manage') then
    raise exception 'Inventory permission required' using errcode = '42501';
  end if;
  if not exists (select 1 from public.catalog_items as item where item.id = p_item_id and item.enabled) then
    raise exception 'Product does not exist or is retired' using errcode = 'P0002';
  end if;
  update public.screening_stock_lots set catalog_item_id = p_item_id where id = p_lot_id;
  if not found then
    raise exception 'Stock lot does not exist' using errcode = 'P0002';
  end if;
end;
$$;

-- Check step of the plan-do-check-act loop: each row is a count of records
-- that disagree with the definitions above; zero means healthy.
create or replace function public.get_center_health()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  perform public.require_screening_document_admin();
  return (
    select jsonb_agg(jsonb_build_object('key', c.key, 'count', c.total, 'fix', c.fix) order by c.ord)
    from (values
      (1, 'methods_unclassified', 'payments',
        (select count(*) from public.payment_methods where settlement is null)),
      (2, 'methods_without_account', 'payments',
        (select count(*) from public.payment_methods where enabled and account_id is null)),
      (3, 'accounts_without_code', 'finance',
        (select count(*) from public.finance_accounts where enabled and accounting_code is null)),
      (4, 'methods_on_retired_account', 'payments',
        (select count(*) from public.payment_methods as m join public.finance_accounts as a on a.id = m.account_id
          where m.enabled and not a.enabled)),
      (5, 'lots_without_product', 'inventory',
        (select count(*) from public.screening_stock_lots where catalog_item_id is null and available > 0)),
      (6, 'stock_on_retired_product', 'inventory',
        (select count(*) from public.screening_stock_lots as l join public.catalog_items as i on i.id = l.catalog_item_id
          where l.available > 0 and not i.enabled)),
      (7, 'stock_variances', 'reconciliation',
        (select count(*) from public.stock_count_rows() as sc where sc.variance <> 0)),
      (8, 'open_reconciliation_items', 'reconciliation',
        (select count(*) from public.reconciliation_items(null, null) as item where not item.resolved)),
      (9, 'links_to_retired_resources', 'links',
        (select count(*) from public.resource_links as link
          where (link.resource_type = 'catalog_item' and not exists (select 1 from public.catalog_items as i where i.id = link.resource_id and i.enabled))
            or (link.resource_type = 'finance_account' and not exists (select 1 from public.finance_accounts as a where a.id = link.resource_id and a.enabled))))
    ) as c(ord, key, fix, total)
  );
end;
$$;

revoke all on function public.is_center_administrator(), public.reconciliation_items_all(timestamptz, timestamptz),
  public.reconciliation_items(timestamptz, timestamptz), public.assign_stock_lot_item(uuid, uuid),
  public.get_center_health() from public, anon, authenticated, service_role;
grant execute on function public.is_center_administrator() to authenticated;
grant execute on function public.assign_stock_lot_item(uuid, uuid), public.get_center_health() to authenticated;

commit;
