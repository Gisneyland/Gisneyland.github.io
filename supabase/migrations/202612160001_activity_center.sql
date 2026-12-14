begin;

-- Activity center: category, frequency and material definitions extend the
-- existing site_content events and news without altering that table, and
-- plug into the same resource_links used by the resource center.

create table if not exists public.activity_profiles (
  content_id uuid primary key references public.site_content(id) on delete cascade,
  category_id uuid references public.resource_categories(id),
  frequency text not null default 'once' check (frequency in ('once', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly')),
  detail text not null default '' check (char_length(detail) <= 80 and detail !~ '[[:cntrl:]]')
);

create table if not exists public.activity_materials (
  id uuid primary key default gen_random_uuid(),
  label text not null check (char_length(label) between 1 and 60 and label = btrim(label) and label !~ '[[:cntrl:]]'),
  kind text not null default 'handout' check (kind in ('form', 'handout', 'poster', 'other')),
  url text check (url is null or (length(url) <= 2048 and url collate "C" ~ '^https://[^\s/]+(/[^\s]*)?$')),
  enabled boolean not null default true,
  unique (kind, label)
);

-- Links a news item to the event it reports on.
create table if not exists public.content_relations (
  news_id uuid not null references public.site_content(id) on delete cascade,
  event_id uuid not null references public.site_content(id) on delete cascade,
  primary key (news_id, event_id),
  check (news_id <> event_id)
);

create or replace function public.check_content_relation()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if not exists (select 1 from public.site_content where id = new.news_id and content_type = 'news')
      or not exists (select 1 from public.site_content where id = new.event_id and content_type = 'event') then
    raise exception 'A relation joins one news item to one event' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.check_content_relation() from public, anon, authenticated, service_role;
drop trigger if exists check_content_relation on public.content_relations;
create trigger check_content_relation before insert or update on public.content_relations
  for each row execute function public.check_content_relation();

alter table public.resource_links drop constraint if exists resource_links_resource_type_check;
alter table public.resource_links add constraint resource_links_resource_type_check
  check (resource_type in ('catalog_item', 'finance_account', 'material'));

create or replace function public.check_resource_link_target()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if (new.resource_type = 'catalog_item' and not exists (
        select 1 from public.catalog_items as item where item.id = new.resource_id and item.enabled))
      or (new.resource_type = 'finance_account' and not exists (
        select 1 from public.finance_accounts as account where account.id = new.resource_id and account.enabled))
      or (new.resource_type = 'material' and not exists (
        select 1 from public.activity_materials as material where material.id = new.resource_id and material.enabled)) then
    raise exception 'Resource does not exist or is retired' using errcode = '23503';
  end if;
  return new;
end;
$$;

alter table public.reconciliation_rules
  add column if not exists tolerance integer not null default 0 check (tolerance between 0 and 1000);
grant update (tolerance) on public.reconciliation_rules to authenticated;

insert into public.resource_categories (domain, label, color, sort_order)
  values ('event', '外展篩檢', '#dc2626', 10), ('event', '教育訓練', '#7c3aed', 20), ('event', '宣導活動', '#0891b2', 30)
  on conflict do nothing;

alter table public.activity_profiles enable row level security;
alter table public.activity_materials enable row level security;
alter table public.content_relations enable row level security;
revoke all on public.activity_profiles, public.activity_materials, public.content_relations
  from public, anon, authenticated, service_role;
grant select, insert, update on public.activity_profiles, public.activity_materials to authenticated;
grant select, insert, delete on public.content_relations to authenticated;

create policy "Staff read profiles" on public.activity_profiles for select to authenticated
  using ((select public.has_admin_permission('site_content.manage')));
create policy "Editors write profiles" on public.activity_profiles for insert to authenticated
  with check ((select public.has_admin_permission('site_content.manage')));
create policy "Editors update profiles" on public.activity_profiles for update to authenticated
  using ((select public.has_admin_permission('site_content.manage')))
  with check ((select public.has_admin_permission('site_content.manage')));
create policy "Staff read materials" on public.activity_materials for select to authenticated
  using ((select public.has_admin_permission('site_content.manage') or public.has_admin_permission('questionnaire.read')));
create policy "Editors write materials" on public.activity_materials for insert to authenticated
  with check ((select public.has_admin_permission('site_content.manage')));
create policy "Editors update materials" on public.activity_materials for update to authenticated
  using ((select public.has_admin_permission('site_content.manage')))
  with check ((select public.has_admin_permission('site_content.manage')));
create policy "Editors read relations" on public.content_relations for select to authenticated
  using ((select public.has_admin_permission('site_content.manage')));
create policy "Editors write relations" on public.content_relations for insert to authenticated
  with check ((select public.has_admin_permission('site_content.manage')));
create policy "Editors delete relations" on public.content_relations for delete to authenticated
  using ((select public.has_admin_permission('site_content.manage')));

-- Event categories are managed by content editors; product ones stay with procurement.
drop policy if exists "Procurement writes categories" on public.resource_categories;
drop policy if exists "Procurement updates categories" on public.resource_categories;
create policy "Procurement writes categories" on public.resource_categories for insert to authenticated
  with check ((select public.is_center_administrator()
    or (domain = 'product' and public.has_admin_permission('inventory.manage'))
    or (domain = 'event' and public.has_admin_permission('site_content.manage'))));
create policy "Procurement updates categories" on public.resource_categories for update to authenticated
  using ((select public.is_center_administrator()
    or (domain = 'product' and public.has_admin_permission('inventory.manage'))
    or (domain = 'event' and public.has_admin_permission('site_content.manage'))))
  with check ((select public.is_center_administrator()
    or (domain = 'product' and public.has_admin_permission('inventory.manage'))
    or (domain = 'event' and public.has_admin_permission('site_content.manage'))));

-- Cash mismatches within the administrator's tolerance are not exceptions.
create or replace function public.reconciliation_items(p_from timestamptz, p_until timestamptz)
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
  left join public.reconciliation_rules as rule on rule.item_kind = item.item_kind
  left join public.questionnaire_responses as r on r.id = item.response
  where coalesce(rule.enabled, true)
    and (item.item_kind <> 'cash_amount_mismatch' or coalesce(rule.tolerance, 0) = 0
      or abs(item.money - public.reconciliation_cash_expected(r.id, r.response_data)) > rule.tolerance);
$$;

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
            or (link.resource_type = 'finance_account' and not exists (select 1 from public.finance_accounts as a where a.id = link.resource_id and a.enabled))
            or (link.resource_type = 'material' and not exists (select 1 from public.activity_materials as m where m.id = link.resource_id and m.enabled)))),
      (10, 'events_without_category', 'activities',
        (select count(*) from public.site_content as e where e.content_type = 'event' and e.is_published
          and not exists (select 1 from public.activity_profiles as p where p.content_id = e.id and p.category_id is not null)))
    ) as c(ord, key, fix, total)
  );
end;
$$;

revoke all on function public.check_resource_link_target(), public.reconciliation_items(timestamptz, timestamptz),
  public.get_center_health() from public, anon, authenticated, service_role;
grant execute on function public.get_center_health() to authenticated;

commit;
