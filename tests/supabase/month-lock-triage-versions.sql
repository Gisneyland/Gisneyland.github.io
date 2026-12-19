-- 月結鎖定＋triage＋內容版本 (issue #87): run after all migrations.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000e1', 'authenticated', 'authenticated',
   'lock-admin@example.test',
   jsonb_build_object('nickname', '鎖定管理員', 'privacy_consent', true,
     'privacy_notice_version', 'staff-privacy-2026-10-v1')),
  ('00000000-0000-0000-0000-0000000000e2', 'authenticated', 'authenticated',
   'lock-screener@example.test',
   jsonb_build_object('nickname', '鎖定篩檢員', 'privacy_consent', true,
     'privacy_notice_version', 'staff-privacy-2026-10-v1')),
  ('00000000-0000-0000-0000-0000000000e3', 'authenticated', 'authenticated',
   'lock-volunteer@example.test', '{"account_kind":"volunteer"}'::jsonb),
  ('00000000-0000-0000-0000-0000000000e4', 'authenticated', 'authenticated',
   'lock-pending@example.test',
   jsonb_build_object('nickname', '待核准新人', 'privacy_consent', true,
     'privacy_notice_version', 'staff-privacy-2026-10-v1'));
update public.admin_profiles
set approval_status = 'approved', account_role = 'administrator',
    privacy_consent_at = now()
where user_id = '00000000-0000-0000-0000-0000000000e1';
update public.admin_profiles
set approval_status = 'approved', privacy_consent_at = now(), permissions = '{}'
where user_id = '00000000-0000-0000-0000-0000000000e2';

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);

-- Fixtures dated last month: a POS sale and a form/volunteer/staff queue.
insert into public.pos_shifts (id, opened_by, location, opened_at, closed_at, counted_cash)
values ('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000000e1', '鎖定測試攤位',
        (date_trunc('month', now() at time zone 'Asia/Taipei') - interval '1 month'
          + interval '5 days') at time zone 'Asia/Taipei',
        (date_trunc('month', now() at time zone 'Asia/Taipei') - interval '1 month'
          + interval '5 days 2 hours') at time zone 'Asia/Taipei', 500);
insert into public.pos_sales (id, shift_id, receipt_no, cashier_id, request_id,
  tender, total, received, created_at)
values ('00000000-0000-0000-0000-0000000000f2',
        '00000000-0000-0000-0000-0000000000f1', 'LOCK-TEST-1',
        '00000000-0000-0000-0000-0000000000e1',
        '00000000-0000-0000-0000-0000000000f3', 'cash', 500, 500,
        (date_trunc('month', now() at time zone 'Asia/Taipei') - interval '1 month'
          + interval '5 days 1 hour') at time zone 'Asia/Taipei');
insert into public.forms (id, slug, title, status)
values ('00000000-0000-0000-0000-0000000000f4', 'lock-test-form', '鎖定測試表單', 'published');
insert into public.form_submissions (id, form_id, answers)
values ('00000000-0000-0000-0000-0000000000f5',
        '00000000-0000-0000-0000-0000000000f4', '{"secret":"不應出現在佇列"}'::jsonb);
insert into public.volunteer_profiles (user_id, display_name, phone, privacy_notice_version)
values ('00000000-0000-0000-0000-0000000000e3', '待審志工', '0911111111',
        'volunteer-privacy-2026-12-v1');
insert into public.volunteer_groups (id, label, owner_id)
values ('00000000-0000-0000-0000-0000000000f6', '鎖定測試組',
        '00000000-0000-0000-0000-0000000000e1');
insert into public.volunteer_group_members (group_id, volunteer_id, status)
values ('00000000-0000-0000-0000-0000000000f6',
        '00000000-0000-0000-0000-0000000000e3', 'pending');

do $$
declare
  last_month date := (date_trunc('month', now() at time zone 'Asia/Taipei')
    - interval '1 month')::date;
  queue jsonb;
  version_id bigint;
begin
  -- Current month cannot be locked; last month can, once.
  begin
    perform public.finance_lock_month(
      date_trunc('month', now() at time zone 'Asia/Taipei')::date);
    raise exception 'current month was locked';
  exception when invalid_parameter_value then null;
  end;
  perform public.finance_lock_month(last_month);
  begin
    perform public.finance_lock_month(last_month);
    raise exception 'double lock accepted';
  exception when unique_violation then null;
  end;

  -- Locked-month sale cannot be voided or edited in place.
  begin
    update public.pos_sales set voided_at = now(),
      voided_by = '00000000-0000-0000-0000-0000000000e1', void_reason = '測試'
    where id = '00000000-0000-0000-0000-0000000000f2';
    raise exception 'locked sale was voided';
  exception when insufficient_privilege then null;
  end;

  -- Correction trail requires the locked month, amount and reason.
  perform public.finance_record_correction(
    last_month, 'pos', 'LOCK-TEST-1', -100, '金額登記錯誤，沖銷差額');
  if not exists (select from public.audit_log
      where table_name = 'finance_month_corrections') then
    raise exception 'correction audit row missing';
  end if;

  -- Triage aggregates sources without leaking answers or phone.
  queue := public.triage_list();
  if queue::text like '%不應出現在佇列%' or queue::text like '%0911111111%' then
    raise exception 'triage leaked personal data: %', queue;
  end if;
  if not (queue -> 'items' @> '[{"kind":"form_new"}]'::jsonb)
      or not (queue -> 'items' @> '[{"kind":"volunteer_pending"}]'::jsonb)
      or not (queue -> 'items' @> '[{"kind":"staff_pending"}]'::jsonb) then
    raise exception 'triage items missing: %', queue;
  end if;
  perform public.triage_set_state(
    'form_new', '00000000-0000-0000-0000-0000000000f5', 'snoozed', 7);
  queue := public.triage_list();
  if queue -> 'items' @> '[{"kind":"form_new"}]'::jsonb
      or not (queue -> 'deferred' @> '[{"kind":"form_new","state":"snoozed"}]'::jsonb) then
    raise exception 'snoozed item still in queue: %', queue;
  end if;
  perform public.triage_set_state(
    'form_new', '00000000-0000-0000-0000-0000000000f5', 'open');
  queue := public.triage_list();
  if not (queue -> 'items' @> '[{"kind":"form_new"}]'::jsonb) then
    raise exception 'restored item missing from queue: %', queue;
  end if;

  -- Content versions: insert + edit + restore, restore adds a version.
  insert into public.site_content (id, content_type, title, body, is_published)
  values ('00000000-0000-0000-0000-0000000000f7', 'news', '版本測試', '第一版', true);
  update public.site_content set body = '第二版'
  where id = '00000000-0000-0000-0000-0000000000f7';
  if (select count(*) from public.site_content_versions
      where content_id = '00000000-0000-0000-0000-0000000000f7') <> 2 then
    raise exception 'expected two content versions';
  end if;
  select id into version_id from public.site_content_versions
  where content_id = '00000000-0000-0000-0000-0000000000f7' and version_no = 1;
  perform public.restore_site_content_version(version_id);
  if (select body from public.site_content
      where id = '00000000-0000-0000-0000-0000000000f7') <> '第一版'
      or (select count(*) from public.site_content_versions
          where content_id = '00000000-0000-0000-0000-0000000000f7') <> 3 then
    raise exception 'restore did not write back as a new version';
  end if;

  -- Unlock needs a reason, writes audit, then edits work again.
  begin
    perform public.finance_unlock_month(last_month, '  ');
    raise exception 'unlock without reason accepted';
  exception when invalid_parameter_value then null;
  end;
  perform public.finance_unlock_month(last_month, '修正金額後重新鎖定');
  if not exists (select from public.audit_log
      where table_name = 'finance_month_locks' and action = 'update'
        and changes -> 'unlock_reason' ->> 'new' = '修正金額後重新鎖定') then
    raise exception 'unlock audit row missing';
  end if;
  update public.pos_sales set total = 400
  where id = '00000000-0000-0000-0000-0000000000f2';
  perform public.finance_lock_month(last_month);
end $$;

-- A screener without permissions: no lock, no triage sources, no restore.
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
do $$
declare queue jsonb;
begin
  begin
    perform public.finance_unlock_month(
      (date_trunc('month', now() at time zone 'Asia/Taipei') - interval '1 month')::date,
      '不該成功');
    raise exception 'non-admin unlocked a month';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.triage_set_state(
      'form_new', '00000000-0000-0000-0000-0000000000f5', 'dismissed');
    raise exception 'non-manager triaged a form item';
  exception when insufficient_privilege then null;
  end;
  queue := public.triage_list();
  if queue -> 'items' @> '[{"kind":"form_new"}]'::jsonb
      or queue -> 'items' @> '[{"kind":"staff_pending"}]'::jsonb then
    raise exception 'triage leaked items to screener: %', queue;
  end if;
end $$;

rollback;
