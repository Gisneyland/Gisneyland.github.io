begin;

-- Donation / charity-sale (義賣) publishing settings.
--
-- Legacy-site donation details date from 2020 and are NOT seeded here:
-- staff must confirm them with the foundation, type them in the admin
-- panel, tick "verified" and only then switch a section public.
-- The public never reads these tables directly (no anon grant). The only
-- public entry point is get_public_commerce(), which returns account
-- fields solely when donation_public is on, and the check constraints
-- below make "public but unverified" unrepresentable even for a tampered
-- client. A view was rejected: PostgREST would still need a grant on it,
-- and a definer function keeps the unpublished columns unreachable.

create table if not exists public.commerce_settings (
  id boolean primary key default true check (id),
  -- Donation (捐款)
  love_code text check (love_code ~ '^[0-9]{3,7}$'),
  account_name text check (char_length(account_name) between 1 and 80),
  bank_name text check (char_length(bank_name) between 1 and 40),
  bank_code text check (bank_code ~ '^[0-9]{3}$'),
  account_number text check (account_number ~ '^[0-9-]{6,24}$'),
  donation_url text check (donation_url ~ '^https://[^[:space:]]+$' and char_length(donation_url) <= 500),
  donation_note text check (char_length(donation_note) <= 500),
  donation_verified_at timestamptz,
  donation_verified_by uuid,
  donation_public boolean not null default false,
  -- Charity sale ordering (義賣訂購方式)
  order_form_url text check (order_form_url ~ '^https://[^[:space:]]+$' and char_length(order_form_url) <= 500),
  onsite_note text check (char_length(onsite_note) <= 500),
  charity_verified_at timestamptz,
  charity_verified_by uuid,
  charity_public boolean not null default false,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  check (not donation_public or donation_verified_at is not null),
  check (not charity_public or charity_verified_at is not null),
  check (not donation_public or love_code is not null or account_number is not null or donation_url is not null),
  check (not donation_public or account_number is null or (account_name is not null and bank_name is not null)),
  check (not charity_public or order_form_url is not null or onsite_note is not null)
);
insert into public.commerce_settings (id) values (true) on conflict do nothing;

-- Public display fields on the existing product master (catalog_items).
-- sellable/price already drive the POS; public_visible is a separate,
-- default-off switch so a POS product is never public by accident.
alter table public.catalog_items
  add column if not exists public_visible boolean not null default false,
  add column if not exists public_image_url text
    check (public_image_url ~ '^https://[^[:space:]]+$' and char_length(public_image_url) <= 500),
  add column if not exists public_description text check (char_length(public_description) <= 500),
  add column if not exists public_sort_order integer not null default 100
    check (public_sort_order between 0 and 9999);

alter table public.commerce_settings enable row level security;
revoke all on public.commerce_settings from public, anon, authenticated, service_role;
grant select, insert, update on public.commerce_settings to authenticated;

-- Finance/inventory staff may read the settings; only administrators may
-- change bank-account details or flip a public switch.
create policy "Finance reads commerce settings" on public.commerce_settings
  for select to authenticated
  using ((select public.is_center_administrator()
    or public.has_admin_permission('accounting.read')
    or public.has_admin_permission('inventory.manage')));
create policy "Admins write commerce settings" on public.commerce_settings
  for insert to authenticated
  with check ((select public.is_center_administrator()));
create policy "Admins update commerce settings" on public.commerce_settings
  for update to authenticated
  using ((select public.is_center_administrator()))
  with check ((select public.is_center_administrator()));

-- Sole public read path. Returns null sections while unpublished or
-- unverified; charity items must be enabled, sellable and marked public.
create or replace function public.get_public_commerce()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select jsonb_build_object(
    'donation', case when s.donation_public and s.donation_verified_at is not null then
      jsonb_build_object(
        'love_code', s.love_code, 'account_name', s.account_name,
        'bank_name', s.bank_name, 'bank_code', s.bank_code,
        'account_number', s.account_number, 'donation_url', s.donation_url,
        'donation_note', s.donation_note)
    end,
    'charity', case when s.charity_public and s.charity_verified_at is not null then
      jsonb_build_object(
        'order_form_url', s.order_form_url, 'onsite_note', s.onsite_note,
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', item.id, 'label', item.label, 'unit', item.unit,
            'price', item.price, 'category', category.label,
            'image_url', item.public_image_url,
            'description', item.public_description,
            'on_hand', coalesce((select sum(move.delta)
              from public.pos_stock_movements as move where move.item_id = item.id), 0),
            'public_sort_order', item.public_sort_order)
            order by item.public_sort_order, item.label)
          from public.catalog_items as item
          join public.resource_categories as category on category.id = item.category_id
          where item.enabled and item.sellable and item.public_visible
        ), '[]'::jsonb))
    end
  )
  from public.commerce_settings as s where s.id;
$$;

revoke all on function public.get_public_commerce()
  from public, anon, authenticated, service_role;
grant execute on function public.get_public_commerce() to anon, authenticated;

commit;
