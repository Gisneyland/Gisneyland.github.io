-- Import wizard + duplicate detection (issue #86): run after all
-- migrations. Everything rolls back.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000b1', 'authenticated', 'authenticated',
   'import-admin@example.test',
   jsonb_build_object('nickname', '匯入管理員', 'privacy_consent', true,
     'privacy_notice_version', 'staff-privacy-2026-10-v1')),
  ('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'authenticated',
   'import-screener@example.test',
   jsonb_build_object('nickname', '匯入篩檢員', 'privacy_consent', true,
     'privacy_notice_version', 'staff-privacy-2026-10-v1')),
  ('00000000-0000-0000-0000-0000000000b3', 'authenticated', 'authenticated',
   'import-member@example.test', '{"account_kind":"volunteer"}'::jsonb);
update public.admin_profiles
set approval_status = 'approved', account_role = 'administrator',
    privacy_consent_at = now()
where user_id = '00000000-0000-0000-0000-0000000000b1';
update public.admin_profiles
set approval_status = 'approved', privacy_consent_at = now(), permissions = '{}'
where user_id = '00000000-0000-0000-0000-0000000000b2';

insert into public.resource_categories (id, domain, label)
values ('00000000-0000-0000-0000-0000000000d1', 'product', '匯入測試類別');
insert into public.volunteer_profiles (user_id, display_name, phone, privacy_notice_version)
values ('00000000-0000-0000-0000-0000000000b3', '既有志工', '0987654321',
        'volunteer-privacy-2026-12-v1');
insert into public.volunteer_groups (id, label, owner_id)
values ('00000000-0000-0000-0000-0000000000d2', '匯入測試組',
        '00000000-0000-0000-0000-0000000000b1');
insert into public.volunteer_group_members (group_id, volunteer_id, status)
values ('00000000-0000-0000-0000-0000000000d2',
        '00000000-0000-0000-0000-0000000000b3', 'active');

-- No inventory permission: product import is refused.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.import_products(
      '[{"row":2,"label":"不該進來","category":"匯入測試類別"}]'::jsonb);
    raise exception 'screener without inventory.manage imported products';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.import_volunteer_invites(
      '00000000-0000-0000-0000-0000000000d2',
      '[{"row":2,"email":"x@example.test"}]'::jsonb, false);
    raise exception 'non-staff imported volunteer invites';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Administrator imports products: 1 inserted, 1 duplicate, 1 error.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
do $$
declare
  result jsonb;
  batch uuid;
  reverted jsonb;
begin
  result := public.import_products('[
    {"row":2,"label":"匯入徽章","unit":"個","category":"匯入測試類別","price":"100","enabled":true},
    {"row":3,"label":"匯入徽章","unit":"個","category":"匯入測試類別","price":"100"},
    {"row":4,"label":"壞類別產品","category":"不存在的類別"}
  ]'::jsonb);
  if (result ->> 'inserted')::integer <> 1
      or result -> 'results' -> 1 ->> 'status' <> 'duplicate'
      or result -> 'results' -> 2 ->> 'status' <> 'error' then
    raise exception 'Unexpected product import result: %', result;
  end if;
  batch := (result ->> 'batch_id')::uuid;
  if not exists (select from public.catalog_items
                 where label = '匯入徽章' and sellable and price = 100) then
    raise exception 'Imported product missing';
  end if;
  reverted := public.import_revert_batch(batch);
  if (reverted ->> 'removed')::integer <> 1
      or exists (select from public.catalog_items where label = '匯入徽章') then
    raise exception 'Product batch revert failed: %', reverted;
  end if;
  if not (public.import_revert_batch(batch) ->> 'already_reverted')::boolean then
    raise exception 'Revert must be idempotent';
  end if;
end $$;

-- Volunteer invites: member email and shared phone are duplicates;
-- the phone duplicate imports only with the explicit override.
do $$
declare
  result jsonb;
  batch uuid;
begin
  if public.volunteer_invite_duplicate_check(
       '00000000-0000-0000-0000-0000000000d2', 'import-member@example.test') <> 'member' then
    raise exception 'Duplicate check should report member';
  end if;
  result := public.import_volunteer_invites(
    '00000000-0000-0000-0000-0000000000d2', '[
      {"row":2,"email":"fresh@example.test","phone":"0912000111"},
      {"row":3,"email":"import-member@example.test","phone":""},
      {"row":4,"email":"family@example.test","phone":"0987-654-321"},
      {"row":5,"email":"bad-email","phone":""}
    ]'::jsonb, false);
  if (result ->> 'inserted')::integer <> 1
      or result -> 'results' -> 1 ->> 'status' <> 'duplicate'
      or result -> 'results' -> 2 ->> 'status' <> 'duplicate'
      or result -> 'results' -> 3 ->> 'status' <> 'error' then
    raise exception 'Unexpected volunteer import result: %', result;
  end if;
  if public.volunteer_invite_duplicate_check(
       '00000000-0000-0000-0000-0000000000d2', 'fresh@example.test') <> 'invited' then
    raise exception 'Duplicate check should report invited';
  end if;
  result := public.import_volunteer_invites(
    '00000000-0000-0000-0000-0000000000d2',
    '[{"row":2,"email":"family@example.test","phone":"0987654321"}]'::jsonb, true);
  if (result ->> 'inserted')::integer <> 1 then
    raise exception 'Phone override import failed: %', result;
  end if;
  batch := (result ->> 'batch_id')::uuid;
  -- Capture first: OR operand order is not guaranteed, so checking
  -- the invite in the same expression could run before the revert.
  result := public.import_revert_batch(batch);
  if (result ->> 'removed')::integer <> 1
      or exists (select from public.volunteer_invites
                 where email = 'family@example.test') then
    raise exception 'Volunteer batch revert failed';
  end if;
  -- The already-joined member is never removed by a revert.
  if not exists (select from public.volunteer_group_members
                 where group_id = '00000000-0000-0000-0000-0000000000d2'
                   and volunteer_id = '00000000-0000-0000-0000-0000000000b3'
                   and status = 'active') then
    raise exception 'Member must survive batch revert';
  end if;
end $$;

-- Batch audit rows carry counts only, never emails or phones.
do $$
begin
  if (select count(*) from public.audit_log
      where table_name = 'import_batches') < 4 then
    raise exception 'Import batch audit rows missing';
  end if;
  if exists (select from public.audit_log
             where table_name = 'import_batches'
               and (changes::text like '%@%' or changes::text like '%0987%')) then
    raise exception 'Import audit leaked personal data';
  end if;
  if has_table_privilege('authenticated', 'public.import_batches', 'select')
      or has_table_privilege('authenticated', 'public.import_batch_items', 'select') then
    raise exception 'Import tables must not be client-readable';
  end if;
end $$;

rollback;
