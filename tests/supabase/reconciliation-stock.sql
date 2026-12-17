-- Run after all migrations on a disposable database.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data)
values ('00000000-0000-0000-0000-0000000000e1', 'authenticated', 'authenticated',
  'reconciliation-stock@example.test', '{"nickname":"reconciliation-stock","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}'),
 ('00000000-0000-0000-0000-0000000000e2', 'authenticated', 'authenticated',
  'reconciliation-no-access@example.test', '{"nickname":"reconciliation-no-access","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}');
update public.admin_profiles set account_role = 'administrator', approval_status = 'approved', privacy_consent_at = now()
where user_id = '00000000-0000-0000-0000-0000000000e1';
update public.admin_profiles set account_role = 'screener', approval_status = 'approved', privacy_consent_at = now(), permissions = '{}'
where user_id = '00000000-0000-0000-0000-0000000000e2';

create function pg_temp.assert_ok(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;
create function pg_temp.expect_state(expected text, statement text) returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected SQLSTATE %', expected;
exception when others then
  if sqlstate <> expected then raise; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);
reset role;
insert into public.questionnaire_responses (status, response_data)
values ('submitted', '{"screener":"test","screening_interpretation":["hiv_negative","syphilis_negative"],"hiv_window_period":"1_month"}')
returning id as response_id \gset
set local role authenticated;
select public.set_reconciliation_resolution('stock_unrecorded', :'response_id', 'hiv', true, 'Checked');
select public.set_reconciliation_resolution('stock_unrecorded', :'response_id', 'syphilis', true, 'Checked');
reset role;
update public.questionnaire_responses set response_data = jsonb_set(response_data, '{hiv_window_period}', '"3_months"')
where id = :'response_id';
select pg_temp.assert_ok((select not resolved and changed from public.reconciliation_items(null, null)
  where item_kind = 'stock_unrecorded' and response = :'response_id' and subject_key = 'hiv'),
  'HIV kit change did not reopen stock exception');
select pg_temp.assert_ok((select resolved and not changed from public.reconciliation_items(null, null)
  where item_kind = 'stock_unrecorded' and response = :'response_id' and subject_key = 'syphilis'),
  'HIV kit change reopened syphilis exception');
set local role authenticated;
select public.set_reconciliation_resolution('stock_unrecorded', :'response_id', 'hiv', true, 'Checked again');
reset role;
update public.questionnaire_responses set response_data = response_data - 'hiv_window_period'
where id = :'response_id';
select pg_temp.assert_ok((select resolved and not changed from public.reconciliation_items(null, null)
  where item_kind = 'stock_unrecorded' and response = :'response_id' and subject_key = 'hiv'),
  'Equivalent default HIV kit reopened stock exception');
set local role authenticated;
select public.receive_screening_stock('hiv_1_month', 'RECONCILIATION-TEST', 10, null, null, gen_random_uuid()) ->> 'lot_id' as lot_id \gset
select public.record_screening_stock_count(:'lot_id', 7, gen_random_uuid()) ->> 'count_id' as old_count \gset
select public.record_screening_stock_count(:'lot_id', 6, gen_random_uuid()) ->> 'count_id' as count_id \gset
select pg_temp.expect_state('22023', format('select public.apply_screening_stock_count(%L)', :'old_count'));
select pg_temp.assert_ok((select item ->> 'count_id' = :'count_id' and (item ->> 'variance')::int = -4
  from jsonb_array_elements(public.list_stock_count_status()) item where item ->> 'lot_id' = :'lot_id'), 'Wrong count status');

-- A correction after the displayed count changes the remaining variance; usage changes the current balance.
select public.record_screening_stock(:'lot_id', 'correction', -1, null, gen_random_uuid());
select public.record_screening_stock(:'lot_id', 'waste', 2, null, gen_random_uuid());
select public.apply_screening_stock_count(:'count_id') as result \gset
select pg_temp.assert_ok((:'result'::jsonb ->> 'difference')::int = -3, 'Correction was not recomputed');
select pg_temp.assert_ok((select available = 4 from public.screening_stock_lots where id = :'lot_id'), 'Wrong balance');
select pg_temp.expect_state('22023', format('select public.apply_screening_stock_count(%L)', :'count_id'));
select public.record_screening_stock(:'lot_id', 'correction', 1, null, gen_random_uuid());
select pg_temp.assert_ok((select (item ->> 'variance')::int = 0
  from jsonb_array_elements(public.list_stock_count_status()) item where item ->> 'lot_id' = :'lot_id'),
  'Applied count reopened after another correction');
select pg_temp.expect_state('22023', format('select public.apply_screening_stock_count(%L)', :'count_id'));

select public.record_screening_stock_count(:'lot_id', 5, gen_random_uuid()) ->> 'count_id' as matched_count \gset
select pg_temp.expect_state('22023', format('select public.apply_screening_stock_count(%L)', :'matched_count'));
select public.record_screening_stock_count(:'lot_id', 7, gen_random_uuid()) ->> 'count_id' as plus_count \gset
select pg_temp.assert_ok((public.apply_screening_stock_count(:'plus_count') ->> 'difference')::int = 2,
  'Positive correction failed');
select public.record_screening_stock_count(:'lot_id', 0, gen_random_uuid()) ->> 'count_id' as overdraw_count \gset
select public.record_screening_stock(:'lot_id', 'waste', 7, null, gen_random_uuid());
select pg_temp.expect_state('22023', format('select public.apply_screening_stock_count(%L)', :'overdraw_count'));
select public.record_screening_stock_count(:'lot_id', 2147483647, gen_random_uuid()) ->> 'count_id' as large_count \gset
select pg_temp.expect_state('22023', format('select public.apply_screening_stock_count(%L)', :'large_count'));
select public.record_screening_stock_count(:'lot_id', 9, gen_random_uuid()) ->> 'count_id' as offset_count \gset
select public.record_screening_stock(:'lot_id', 'correction', 9, null, gen_random_uuid());
select pg_temp.expect_state('22023', format('select public.apply_screening_stock_count(%L)', :'offset_count'));
select pg_temp.expect_state('P0002', $$select public.apply_screening_stock_count('00000000-0000-0000-0000-000000000000')$$);
select pg_temp.expect_state('22023', 'select public.apply_screening_stock_count(null)');
select pg_temp.expect_state('42501', 'select * from public.screening_stock_counts');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
select pg_temp.expect_state('42501', format('select public.apply_screening_stock_count(%L)', :'plus_count'));
select pg_temp.expect_state('42501', 'select public.list_stock_count_status()');
set local role anon;
select pg_temp.expect_state('42501', format('select public.apply_screening_stock_count(%L)', :'plus_count'));
rollback;
