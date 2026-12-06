-- Run after schema and migrations in a disposable database.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data)
select ('00000000-0000-0000-0000-0000000000' || suffix)::uuid, 'authenticated', 'authenticated',
  'kit-inventory-' || suffix || '@example.test',
  jsonb_build_object('nickname', 'kit-inventory-' || suffix, 'privacy_consent', true,
    'privacy_notice_version', 'staff-privacy-2026-10-v1')
from unnest(array['d1', 'd2', 'd3', 'd4', 'd5']) as actors(suffix);

update public.admin_profiles set approval_status = 'approved', privacy_consent_at = now()
where user_id in ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d2',
  '00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000d4');
update public.admin_profiles set account_role = 'administrator'
where user_id = '00000000-0000-0000-0000-0000000000d1';
update public.admin_profiles set privacy_consent_at = null, permissions = array['inventory.manage']
where user_id = '00000000-0000-0000-0000-0000000000d4';

insert into public.questionnaire_responses (response_data)
values ('{"screening_interpretation":["hiv_negative","syphilis_positive"],"hiv_window_period":"1_month"}')
returning id as response_id \gset
insert into public.questionnaire_responses (response_data)
values ('{"screening_interpretation":"hiv_negative","hiv_window_period":"1_month"}')
returning id as other_response_id \gset
insert into public.questionnaire_responses (response_data, status)
values ('{}', 'draft') returning id as draft_id \gset
insert into public.questionnaire_responses (response_data)
values ('{"screening_interpretation":{"hiv_negative":true},"hiv_window_period":"1_month"}')
returning id as invalid_result_id \gset

create function pg_temp.expect_state(expected text, statement text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected SQLSTATE % for %', expected, statement;
exception when others then
  if sqlstate <> expected then raise; end if;
end;
$$;

create function pg_temp.assert_ok(ok boolean, message text)
returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception '%', message; end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select public.admin_update_staff_profile('00000000-0000-0000-0000-0000000000d2',
  'approved', 'screener', array['inventory.manage'], null);
select public.admin_update_staff_profile('00000000-0000-0000-0000-0000000000d3',
  'approved', 'screener', array['questionnaire.read', 'questionnaire.consultation'], null);
select public.admin_update_staff_profile('00000000-0000-0000-0000-0000000000d5',
  'approved', 'screener', array['questionnaire.read'], null);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d2","role":"authenticated"}', true);
select public.receive_screening_stock('hiv_1_month', ' TEST-A ', 4, ' PO-1 ', 'INV-1',
  '00000000-0000-0000-0000-000000000001') as receipt \gset
select (:'receipt'::jsonb ->> 'lot_id') as lot_a \gset
select pg_temp.assert_ok(public.receive_screening_stock('hiv_1_month', 'TEST-A', 4, 'PO-1', 'INV-1',
  '00000000-0000-0000-0000-000000000001') = :'receipt'::jsonb, 'Receipt replay did not return its previous movement');
select pg_temp.expect_state('22023', $$select public.receive_screening_stock('hiv_1_month', 'TEST-A', 4, 'PO-1', 'INV-2',
  '00000000-0000-0000-0000-000000000001')$$);
select pg_temp.expect_state('23505', $$select public.receive_screening_stock('hiv_1_month', 'TEST-A', 4, 'PO-1', 'INV-2', gen_random_uuid())$$);
select pg_temp.expect_state('22023', $$select public.receive_screening_stock('hiv_1_month', repeat('a',65), 1, null, null, gen_random_uuid())$$);
select pg_temp.expect_state('22023', $$select public.receive_screening_stock('hiv_1_month', 'TEST-A', 1, repeat('a',101), null, gen_random_uuid())$$);
select pg_temp.expect_state('22023', $$select public.receive_screening_stock('hiv_1_month', 'TEST-A', 1, null, E'a\nb', gen_random_uuid())$$);
select pg_temp.expect_state('22023', $$select public.receive_screening_stock('other', 'TEST-A', 1, null, null, gen_random_uuid())$$);
select pg_temp.assert_ok(
  (select available = 4 and purchase_order = 'PO-1' and supplier_invoice = 'INV-1'
    from public.screening_stock_lots where id = :'lot_a'), 'Receipt balance or references are wrong');
select public.receive_screening_stock('hiv_1_month', 'TEST-B', 1, null, null, gen_random_uuid()) ->> 'lot_id' as lot_b \gset
select public.receive_screening_stock('hiv_3_months', 'TEST-C', 2, null, null, gen_random_uuid()) ->> 'lot_id' as lot_c \gset
select public.receive_screening_stock('syphilis_1_month', 'TEST-D', 2, null, null, gen_random_uuid()) ->> 'lot_id' as lot_d \gset

select pg_temp.expect_state('42501', 'select * from public.screening_stock_response_links');
select pg_temp.expect_state('42501', 'select * from public.screening_stock_requests');
select pg_temp.expect_state('42501', 'update public.screening_stock_lots set available = 1');
select pg_temp.expect_state('42501', 'select * from public.list_screening_stock_lots()');
select pg_temp.expect_state('42501', format('select public.get_screening_stock_usage(%s)', :response_id));
select pg_temp.expect_state('42501', format(
  'select public.record_screening_stock(%L, %L, 1, %s, gen_random_uuid())', :'lot_a', 'use', :response_id));
select pg_temp.expect_state('22023', format(
  'select public.record_screening_stock(%L, %L, -1, %s, gen_random_uuid())', :'lot_a', 'correction', :response_id));
select pg_temp.expect_state('22023', format(
  'select public.record_screening_stock(%L, %L, 1, null, %L)', :'lot_a', 'waste', '00000000-0000-0000-0000-000000000001'));

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d3","role":"authenticated"}', true);
select pg_temp.assert_ok(not exists (select from public.screening_stock_lots)
  and not exists (select from public.screening_stock_movements), 'Screener can directly read procurement history');
select pg_temp.assert_ok(
  (select to_jsonb(safe_lot) = jsonb_build_object('id', :'lot_a'::uuid, 'kit', 'hiv_1_month', 'lot', 'TEST-A', 'available', 4)
    from public.list_screening_stock_lots() as safe_lot where id = :'lot_a'), 'Safe lots returned unexpected fields');
select pg_temp.expect_state('42501', $$select public.receive_screening_stock('hiv_1_month', 'TEST-A', 1, null, null, gen_random_uuid())$$);
select pg_temp.expect_state('42501', format(
  'select public.record_screening_stock(%L, %L, 1, null, gen_random_uuid())', :'lot_a', 'waste'));
select pg_temp.expect_state('P0002', format(
  'select public.record_screening_stock(%L, %L, 1, %s, gen_random_uuid())', :'lot_a', 'use', :draft_id));
select pg_temp.expect_state('22023', format(
  'select public.record_screening_stock(%L, %L, 1, %s, gen_random_uuid())', :'lot_a', 'use', :invalid_result_id));
select pg_temp.expect_state('22023', format(
  'select public.record_screening_stock(%L, %L, 1, %s, gen_random_uuid())', :'lot_c', 'use', :response_id));
select pg_temp.expect_state('22023', format(
  'select public.record_screening_stock(%L, %L, 1, %s, gen_random_uuid())', :'lot_b', 'additional_use', :response_id));

-- The same request UUID can be used by another actor. An overdraw does not reserve it.
select pg_temp.expect_state('22023', format(
  'select public.record_screening_stock(%L, %L, 5, %s, %L)', :'lot_a', 'use', :response_id, '00000000-0000-0000-0000-000000000001'));
select public.record_screening_stock(:'lot_a', 'use', 1, :response_id,
  '00000000-0000-0000-0000-000000000001') as usage \gset
select pg_temp.assert_ok(public.record_screening_stock(:'lot_a', 'use', 1, :response_id,
  '00000000-0000-0000-0000-000000000001') = :'usage'::jsonb, 'Usage replay did not return its previous movement');
select pg_temp.expect_state('22023', format(
  'select public.record_screening_stock(%L, %L, 1, %s, %L)', :'lot_a', 'use', :other_response_id, '00000000-0000-0000-0000-000000000001'));
select pg_temp.expect_state('23505', format(
  'select public.record_screening_stock(%L, %L, 1, %s, gen_random_uuid())', :'lot_a', 'use', :response_id));
select pg_temp.expect_state('23505', format(
  'select public.record_screening_stock(%L, %L, 1, %s, gen_random_uuid())', :'lot_b', 'use', :response_id));
select public.record_screening_stock(:'lot_b', 'additional_use', 1, :response_id, gen_random_uuid());
select public.record_screening_stock(:'lot_a', 'additional_use', 1, :response_id, gen_random_uuid());
select public.record_screening_stock(:'lot_d', 'use', 1, :response_id, gen_random_uuid());
select public.record_screening_stock(:'lot_a', 'use', 1, :other_response_id, gen_random_uuid());
select pg_temp.assert_ok(not exists (select from public.list_screening_stock_lots() where id = :'lot_b'),
  'Depleted lot was listed as available');
select pg_temp.assert_ok(
  (select count(*) = 4 and bool_and(not (movement ?| array['response_id','actor_id','purchase_order','supplier_invoice']))
    and bool_and(movement ?& array['id','lot_id','kit','lot','delta','action','created_at'])
    and sum((movement ->> 'delta')::int) = -4
   from jsonb_array_elements(public.get_screening_stock_usage(:response_id)) as movement), 'Unsafe or wrong usage data');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d4","role":"authenticated"}', true);
select pg_temp.assert_ok(not exists (select from public.screening_stock_lots), 'Staff without consent can read stock');
select pg_temp.expect_state('42501', $$select public.receive_screening_stock('hiv_1_month', 'TEST-E', 1, null, null, gen_random_uuid())$$);

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d5","role":"authenticated"}', true);
select pg_temp.expect_state('42501', format('select public.get_screening_stock_usage(%s)', :response_id));
select pg_temp.expect_state('42501', 'select * from public.list_screening_stock_lots()');

set local role anon;
select pg_temp.expect_state('42501', 'select * from public.screening_stock_lots');
select pg_temp.expect_state('42501', 'select * from public.list_screening_stock_lots()');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
select pg_temp.assert_ok((select available = 1 from public.screening_stock_lots where id = :'lot_a'), 'Wrong balance after use');
select public.record_screening_stock(:'lot_a', 'correction', 5, null, gen_random_uuid());
select public.record_screening_stock(:'lot_a', 'correction', -2, null, gen_random_uuid());
select public.record_screening_stock(:'lot_a', 'waste', 2, null, gen_random_uuid());
select pg_temp.expect_state('22023', format(
  'select public.record_screening_stock(%L, %L, 3, null, gen_random_uuid())', :'lot_a', 'waste'));
select pg_temp.assert_ok((select available = 2 from public.screening_stock_lots where id = :'lot_a'), 'Wrong balance after correction/waste');

reset role;
delete from public.questionnaire_responses where id = :response_id;
select pg_temp.assert_ok(not exists (select from public.screening_stock_response_links where response_id = :response_id),
  'Deleting response did not remove private stock links');
set local role authenticated;
select pg_temp.assert_ok(public.get_screening_stock_usage(:response_id) = '[]'::jsonb, 'Deleted response has linked usage');
select pg_temp.assert_ok(exists (select from public.screening_stock_movements where id = (:'usage'::jsonb ->> 'movement_id')::uuid)
  and (select available = 2 from public.screening_stock_lots where id = :'lot_a'), 'Deleting response changed stock history');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d3","role":"authenticated"}', true);
select pg_temp.expect_state('22023', format(
  'select public.record_screening_stock(%L, %L, 1, %s, %L)', :'lot_a', 'use', :response_id, '00000000-0000-0000-0000-000000000001'));

rollback;
