-- Run after schema and migrations in a disposable database.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000b1', 'authenticated', 'authenticated', 'payment-admin@example.test',
    '{"nickname":"payment-admin","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}'),
  ('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'authenticated', 'payment-staff@example.test',
    '{"nickname":"payment-staff","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}');

update public.admin_profiles
set approval_status = 'approved', privacy_consent_at = now(),
  account_role = case when user_id = '00000000-0000-0000-0000-0000000000b1'
    then 'administrator' else 'screener' end,
  permissions = array['staff.manage']
where user_id in ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b2');

set local role anon;
do $$
begin
  begin
    perform 1 from public.payment_methods;
    raise exception 'anon read should be denied';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.questionnaire_responses (response_data, language, schema_version, status)
      values ('{"screener":"TEST","screening_donations":{}}', 'zh-TW', 1, 'submitted');
    raise exception 'anon insert must not include donations';
  exception when insufficient_privilege then null;
  end;
  insert into public.questionnaire_responses (response_data, language, schema_version, status)
    values ('{}', 'zh-TW', 1, 'draft');
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
do $$
declare saved_id text;
begin
  if (select count(*) from public.payment_methods where id in ('cash', 'line_pay', 'taiwan_pay', 'bank_transfer')) <> 4 then
    raise exception 'missing payment seeds';
  end if;
  insert into public.payment_methods (label, follow_up_label, follow_up_type, account_display)
    values ('Test method', 'Reference', 'text', 'Staff display only') returning id into saved_id;
  update public.payment_methods set enabled = false, label = 'Renamed method' where id = saved_id;
  if not exists (select 1 from public.payment_methods where id = saved_id and label = 'Renamed method' and not enabled) then
    raise exception 'admin could not see disabled method after update';
  end if;
  begin
    insert into public.payment_methods (label, follow_up_label) values ('Invalid config', 'Reference');
    raise exception 'follow-up label without type should be rejected';
  exception when check_violation then null;
  end;
  begin
    update public.payment_methods set id = 'different-id' where id = saved_id;
    raise exception 'method IDs must not be editable';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.payment_methods where id = saved_id;
    raise exception 'methods must be disabled instead of deleted';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.payment_methods where id = 'cash')
    or exists (select 1 from public.payment_methods where label = 'Renamed method') then
    raise exception 'active non-admin should see only enabled methods';
  end if;
  update public.payment_methods set label = 'Not authorized' where id = 'cash';
  if found then raise exception 'staff.manage permission must not grant update access'; end if;
  begin
    insert into public.payment_methods (label) values ('Not authorized');
    raise exception 'staff.manage permission must not grant insert access';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
update public.admin_profiles set approval_status = 'suspended' where user_id = '00000000-0000-0000-0000-0000000000b2';
set local role authenticated;
do $$
begin
  if exists (select 1 from public.payment_methods) then raise exception 'inactive staff should not be able to read methods'; end if;
end $$;

reset role;
update public.admin_profiles set privacy_consent_at = null where user_id = '00000000-0000-0000-0000-0000000000b1';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.payment_methods) then raise exception 'admin without consent should not be able to read methods'; end if;
end $$;

rollback;
