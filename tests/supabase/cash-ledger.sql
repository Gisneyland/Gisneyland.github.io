-- Run after schema and migrations in a disposable database.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data)
select ('00000000-0000-0000-0000-0000000000' || suffix)::uuid, 'authenticated', 'authenticated',
  'cash-ledger-' || suffix || '@example.test',
  jsonb_build_object('nickname', 'cash-ledger-' || suffix, 'privacy_consent', true,
    'privacy_notice_version', 'staff-privacy-2026-10-v1')
from unnest(array['e1', 'e2', 'e3', 'e4']) as actors(suffix);

update public.admin_profiles
set account_role = 'administrator', approval_status = 'approved', privacy_consent_at = now()
where user_id in ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e4');
update public.admin_profiles set approval_status = 'approved', privacy_consent_at = now(),
  permissions = array['accounting.cash.receive']::text[]
where user_id = '00000000-0000-0000-0000-0000000000e2';
update public.admin_profiles set approval_status = 'approved', privacy_consent_at = now(), permissions = array[]::text[]
where user_id = '00000000-0000-0000-0000-0000000000e3';
update public.admin_profiles set privacy_consent_at = null
where user_id = '00000000-0000-0000-0000-0000000000e4';

create function pg_temp.expect_cash_ledger_state(
  expected text, receipt text, action text, amount integer, request_id uuid default gen_random_uuid()
)
returns void language plpgsql as $$
begin
  perform public.record_cash_ledger_event(receipt, action, amount, request_id);
  raise exception 'Expected SQLSTATE % for % on %', expected, action, receipt;
exception when others then
  if sqlstate <> expected then raise; end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
select public.record_cash_ledger_event(E' \tcash-test-1\r\n ', 'receive', 500, '00000000-0000-0000-0000-000000000001');
select public.record_cash_ledger_event('CASH-TEST-1', 'receive', 500, '00000000-0000-0000-0000-000000000001');
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-1', 'receive', 501, '00000000-0000-0000-0000-000000000001');
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-2', 'receive', 500, '00000000-0000-0000-0000-000000000001');
select pg_temp.expect_cash_ledger_state('23505', 'cash-test-1', 'receive', 500);
select pg_temp.expect_cash_ledger_state('42501', 'CASH-TEST-1', 'correct', 100);
select pg_temp.expect_cash_ledger_state('42501', 'CASH-TEST-1', 'refund', 100);

do $$
begin
  if exists (select 1 from public.cash_ledger_events) then
    raise exception 'Screener can read the ledger';
  end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e3","role":"authenticated"}', true);
select pg_temp.expect_cash_ledger_state('42501', 'CASH-TEST-3', 'receive', 100);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e4","role":"authenticated"}', true);
select pg_temp.expect_cash_ledger_state('42501', 'CASH-TEST-4', 'receive', 100);
do $$
begin
  if exists (select 1 from public.cash_ledger_events) then
    raise exception 'Administrator without consent can read the ledger';
  end if;
end $$;

set local role anon;
select pg_temp.expect_cash_ledger_state('42501', 'CASH-TEST-5', 'receive', 100);
do $$
begin
  perform id from public.cash_ledger_events;
  raise exception 'Anon can access the ledger';
exception when insufficient_privilege then null;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);

-- The admin can reuse the screener's UUID under their own account.
select public.record_cash_ledger_event('CASH-TEST-1', 'refund', 150, '00000000-0000-0000-0000-000000000001');
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-1', 'correct', 150, '00000000-0000-0000-0000-000000000001');
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-1', 'correct', 149);
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-1', 'correct', 0);
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-1', 'refund', 351, '00000000-0000-0000-0000-000000000002');
select public.record_cash_ledger_event('CASH-TEST-1', 'correct', 400, gen_random_uuid());
-- A failed write did not reserve its UUID.
select public.record_cash_ledger_event('CASH-TEST-1', 'refund', 250, '00000000-0000-0000-0000-000000000002');
-- Replays succeed even when the original amount would no longer fit.
select public.record_cash_ledger_event('CASH-TEST-1', 'refund', 150, '00000000-0000-0000-0000-000000000001');
select public.record_cash_ledger_event('CASH-TEST-1', 'correct', 400, gen_random_uuid());
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-1', 'refund', 1);

select pg_temp.expect_cash_ledger_state('P0002', 'CASH-MISSING', 'refund', 1);
select pg_temp.expect_cash_ledger_state('P0002', 'CASH-MISSING', 'correct', 1);
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-2', 'receive', 0);
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-2', 'receive', 10000000);
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-2', 'receive', null);
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-2', 'receive', 1, null);
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-2', 'Receive', 1);
select pg_temp.expect_cash_ledger_state('22023', repeat('X', 41), 'receive', 1);
select pg_temp.expect_cash_ledger_state('22023', 'ＣASH-TEST-2', 'receive', 1);
select pg_temp.expect_cash_ledger_state('22023', 'CASH TEST-2', 'receive', 1);
select pg_temp.expect_cash_ledger_state('22023', 'CASH_TEST-2', 'receive', 1);
select pg_temp.expect_cash_ledger_state('22023', E' \t ', 'receive', 1);
select public.record_cash_ledger_event(repeat('x', 40), 'receive', 9999999, gen_random_uuid());
select public.record_cash_ledger_event('CASH-TEST-2', 'receive', 1, gen_random_uuid());
select public.record_cash_ledger_event('CASH-TEST-2', 'correct', 3, gen_random_uuid());
select public.record_cash_ledger_event('CASH-TEST-2', 'correct', 0, gen_random_uuid());
select pg_temp.expect_cash_ledger_state('23505', 'CASH-TEST-2', 'receive', 1);
select pg_temp.expect_cash_ledger_state('22023', 'CASH-TEST-2', 'refund', 1);

do $$
declare
  statement text;
begin
  foreach statement in array array[
    'insert into public.cash_ledger_events (receipt) values (''CASH-TEST-1'')',
    'update public.cash_ledger_events set amount = 1',
    'delete from public.cash_ledger_events',
    'truncate public.cash_ledger_events',
    'select * from public.cash_ledger_requests',
    'select * from public.cash_ledger_receipts',
    'select nextval(''public.cash_ledger_events_id_seq'')'
  ] loop
    begin
      execute statement;
      raise exception 'Direct access succeeded unexpectedly: %', statement;
    exception when insufficient_privilege then null;
    end;
  end loop;
end $$;

reset role;
delete from auth.users where id = '00000000-0000-0000-0000-0000000000e2';
set local role authenticated;
do $$
declare
  actual jsonb;
begin
  select jsonb_agg(jsonb_build_array(action, amount, delta, actor_id) order by id) into actual
  from public.cash_ledger_events where receipt = 'CASH-TEST-1';
  if actual is distinct from '[
    ["receive", 500,  500, "00000000-0000-0000-0000-0000000000e2"],
    ["refund",  150, -150, "00000000-0000-0000-0000-0000000000e1"],
    ["correct", 400, -100, "00000000-0000-0000-0000-0000000000e1"],
    ["refund",  250, -250, "00000000-0000-0000-0000-0000000000e1"],
    ["correct", 400,    0, "00000000-0000-0000-0000-0000000000e1"]
  ]'::jsonb then
    raise exception 'Unexpected event history: %', actual;
  end if;
  if (select array_agg(delta order by id) from public.cash_ledger_events where receipt = 'CASH-TEST-2')
      is distinct from array[1, 2, -3] then
    raise exception 'Expected a receive, gross increase and void for CASH-TEST-2';
  end if;
  if exists (
    select 1 from public.cash_ledger_events where receipt in ('CASH-TEST-1', 'CASH-TEST-2')
      and (recorded_at <= transaction_timestamp() or recorded_at > clock_timestamp())
  ) then
    raise exception 'Event recorded_at is outside the test transaction';
  end if;
end $$;

rollback;
