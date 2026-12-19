-- Audit trail (issue #84): run after all migrations.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'authenticated',
   'audit-admin@example.test',
   jsonb_build_object('nickname', '稽核管理員', 'privacy_consent', true,
     'privacy_notice_version', 'staff-privacy-2026-10-v1')),
  ('00000000-0000-0000-0000-0000000000a2', 'authenticated', 'authenticated',
   'audit-screener@example.test',
   jsonb_build_object('nickname', '稽核篩檢員', 'privacy_consent', true,
     'privacy_notice_version', 'staff-privacy-2026-10-v1'));

update public.admin_profiles
set approval_status = 'approved', account_role = 'administrator',
    privacy_consent_at = now()
where user_id = '00000000-0000-0000-0000-0000000000a1';
update public.admin_profiles
set approval_status = 'approved', privacy_consent_at = now(),
    phone = '0912345678', email = 'audit-screener@example.test'
where user_id = '00000000-0000-0000-0000-0000000000a2';

-- Act as the administrator for the writes below.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);

insert into public.resource_categories (id, domain, label)
values ('00000000-0000-0000-0000-0000000000c1', 'product', '稽核測試類別');
insert into public.catalog_items (id, category_id, label, unit, price, sellable)
values ('00000000-0000-0000-0000-0000000000c2',
        '00000000-0000-0000-0000-0000000000c1', '稽核徽章', '個', 100, true);
update public.catalog_items set price = 150
where id = '00000000-0000-0000-0000-0000000000c2';
-- Unaudited field only: must not write a log row.
update public.catalog_items set attributes = '{"note":"x"}'::jsonb
where id = '00000000-0000-0000-0000-0000000000c2';

update public.commerce_settings set account_number = '12345678901234' where id;
-- Personal-data-only change: no log row. Permission change: logged,
-- without the phone/email values.
update public.admin_profiles set phone = '0987654321'
where user_id = '00000000-0000-0000-0000-0000000000a2';
update public.admin_profiles set permissions = array['inventory.manage']
where user_id = '00000000-0000-0000-0000-0000000000a2';

insert into public.site_content (id, content_type, title, body)
values ('00000000-0000-0000-0000-0000000000c3', 'news', '稽核新聞', '內文一');
update public.site_content set body = '內文二'
where id = '00000000-0000-0000-0000-0000000000c3';
update public.site_content set is_published = true, published_at = now()
where id = '00000000-0000-0000-0000-0000000000c3';
delete from public.catalog_items
where id = '00000000-0000-0000-0000-0000000000c2';

do $$
declare
  price_change jsonb;
  masked jsonb;
begin
  select changes into price_change from public.audit_log
  where table_name = 'catalog_items' and action = 'update'
    and record_id = '00000000-0000-0000-0000-0000000000c2';
  if price_change is distinct from
     '{"price":{"old":100,"new":150}}'::jsonb then
    raise exception 'Unexpected price audit change: %', price_change;
  end if;
  if (select count(*) from public.audit_log
      where table_name = 'catalog_items'
        and record_id = '00000000-0000-0000-0000-0000000000c2') <> 3 then
    raise exception 'catalog item should have insert+price update+delete only';
  end if;
  if exists (select from public.audit_log
             where actor_id = '00000000-0000-0000-0000-0000000000a1'
               and actor_label <> '稽核管理員') then
    raise exception 'Actor label snapshot missing';
  end if;
  select changes into masked from public.audit_log
  where table_name = 'commerce_settings' order by id desc limit 1;
  if masked -> 'account_number' ->> 'new' is distinct from '••1234'
     or masked::text like '%12345678901234%' then
    raise exception 'Account number not masked: %', masked;
  end if;
  if exists (select from public.audit_log
             where table_name = 'admin_profiles'
               and record_id = '00000000-0000-0000-0000-0000000000a2'
               and (changes ? 'phone' or changes ? 'email'
                    or changes::text like '%0987654321%'
                    or changes::text like '%audit-screener%')) then
    raise exception 'Personal data leaked into audit log';
  end if;
  if not exists (select from public.audit_log
                 where table_name = 'admin_profiles' and action = 'update'
                   and record_id = '00000000-0000-0000-0000-0000000000a2'
                   and changes ? 'permissions') then
    raise exception 'Permission change not audited';
  end if;
  if (select count(*) from public.audit_log
      where table_name = 'site_content'
        and record_id = '00000000-0000-0000-0000-0000000000c3') <> 2 then
    raise exception 'site_content body-only update must not be audited';
  end if;
  if exists (select from public.audit_log where changes::text like '%內文%') then
    raise exception 'Content body leaked into audit log';
  end if;
end $$;

create function pg_temp.expect_audit_error(statement text, expected text)
returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlstate <> expected then raise; end if;
    return;
  end;
  raise exception 'Expected SQLSTATE % for %', expected, statement;
end;
$$;

-- Non-administrator staff read nothing (RLS), cannot write the trail.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
do $$
begin
  if exists (select from public.audit_log) then
    raise exception 'Non-administrator can read audit log';
  end if;
end $$;
select pg_temp.expect_audit_error(
  $$insert into public.audit_log (table_name, record_id, action)
    values ('catalog_items', 'x', 'update')$$, '42501');
select pg_temp.expect_audit_error(
  $$update public.audit_log set actor_label = 'x'$$, '42501');
select pg_temp.expect_audit_error(
  $$delete from public.audit_log$$, '42501');

-- Administrator reads the trail.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
do $$
begin
  if not exists (select from public.audit_log
                 where table_name = 'catalog_items' and action = 'delete') then
    raise exception 'Administrator cannot read audit log';
  end if;
end $$;

-- Anonymous has no grant at all.
set local role anon;
select pg_temp.expect_audit_error(
  $$select count(*) from public.audit_log$$, '42501');

rollback;
