-- Run against the schema snapshot and again after all migrations.
\set ON_ERROR_STOP on
begin;
set local time zone 'America/Los_Angeles';

insert into auth.users (id, aud, role, email, raw_user_meta_data)
select ('00000000-0000-0000-0000-0000000000' || suffix)::uuid, 'authenticated', 'authenticated',
  'accounting-test-' || suffix || '@example.test',
  jsonb_build_object('nickname', 'accounting-test-' || suffix, 'privacy_consent', true,
    'privacy_notice_version', 'staff-privacy-2026-10-v1')
from unnest(array['b1', 'b2', 'b3', 'b4', 'b5', 'b6']) as actors(suffix);

insert into public.admin_profiles (user_id, screener_number, approval_status, account_role, permissions, privacy_consent_at)
select id, 'accounting-' || right(id::text, 2),
  case when right(id::text, 2) in ('b2', 'b4') then 'pending' else 'approved' end,
  case when right(id::text, 2) = 'b1' then 'administrator' else 'screener' end,
  case right(id::text, 2)
    when 'b3' then array['questionnaire.read', 'questionnaire.consultation']
    when 'b4' then array['accounting.read']
    when 'b5' then array['accounting.read']
    when 'b6' then array['staff.manage']
    else array[]::text[]
  end,
  case when right(id::text, 2) <> 'b5' then now() end
from auth.users where email like 'accounting-test-%@example.test'
on conflict (user_id) do update set screener_number = excluded.screener_number,
  approval_status = excluded.approval_status, account_role = excluded.account_role,
  permissions = excluded.permissions, privacy_consent_at = excluded.privacy_consent_at;

insert into public.questionnaire_responses (id, response_data)
values (880091, '{"screener":"accounting-b3","private":"not visible"}');
insert into storage.objects (bucket_id, name) values ('screening-test-photos', 'accounting-test/photo.png');
insert into public.screening_payment_orders
  (id, response_id, kind, amount, method_id, method_label, transaction_id, confirmed_at,
   refunded_amount, last_checked_at, created_at)
values
  ('00000000-0000-0000-0000-000000880091', 880091, 'hiv', 300, 'line', 'Private method label',
    '12345678901234567890', '2026-11-08 00:00+08', 20, '2026-11-08 01:00+08', '2026-11-07 23:00+08'),
  ('00000000-0000-0000-0000-000000880092', null, null, 500, 'line', 'Private method label',
    null, null, 0, null, '2026-11-08 00:00+08');
insert into public.screening_line_pay_donor_receipt_links (order_id, response_id, donor_receipt_reference)
values ('00000000-0000-0000-0000-000000880091', 880091, 'LINE-REF');
-- 51 orders at the same microsecond, plus three at distinct ordering/date boundaries.
insert into public.screening_payment_orders
  (id, amount, method_id, method_label, confirmed_at, refunded_amount, created_at)
select ('00000000-0000-0000-0000-' || lpad((881000 + n)::text, 12, '0'))::uuid,
  100, 'line', 'Private method label',
  case when n in (52, 53) then '2026-12-19 00:00+08'::timestamptz end,
  case n when 52 then 100 when 51 then 5 else 0 end,
  case n when 54 then '2026-12-09 16:00:00+00'::timestamptz
         when 53 then '2026-12-09 15:59:59.999999+00'::timestamptz
         when 52 then '2026-12-09 15:59:59.999998+00'::timestamptz
         else '2026-12-08 16:00:00.000001+00'::timestamptz end
from generate_series(1, 54) as fixture(n);
insert into public.cash_ledger_receipts (receipt, gross) values ('ACCT-1', 300), ('ACCT-2', 3);
insert into public.screening_cash_document_links (response_id, cash_receipt, donor_receipt_reference)
values (880091, 'ACCT-1', 'CASH-REF');
-- Taipei Nov 8 is [Nov 7 16:00 UTC, Nov 8 16:00 UTC). Use IDs beyond JS safe integers.
insert into public.cash_ledger_events (id, receipt, action, amount, delta, recorded_at, actor_id)
overriding system value
select 9007199254740992 + n, case when n = 251 then 'ACCT-2' else 'ACCT-1' end,
  'receive', 3, 3,
  case n when 0 then '2026-11-07 15:59:59.999999+00'::timestamptz
         when 252 then '2026-11-08 16:00:00+00'::timestamptz
         else '2026-11-07 16:00:00+00'::timestamptz end,
  '00000000-0000-0000-0000-0000000000b1'::uuid
from generate_series(0, 252) as fixture(n);

create function pg_temp.accounting_actor(suffix text)
returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', '00000000-0000-0000-0000-0000000000' || suffix, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.expect_accounting_error(statement text, expected text)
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
create function pg_temp.expect_no_accounting_access()
returns void language sql as $body$
  select pg_temp.expect_accounting_error(
    $$select public.get_accounting_payment_order('00000000-0000-0000-0000-000000880091')$$, '42501');
  select pg_temp.expect_accounting_error(
    $$select public.list_accounting_cash_events('2026-11-08')$$, '42501');
  select pg_temp.expect_accounting_error(
    $$select public.get_accounting_cash_day_total('2026-11-08')$$, '42501');
  select pg_temp.expect_accounting_error(
    $$select public.list_accounting_payment_orders('2026-12-09', '2026-12-09')$$, '42501');
$body$;

set local role authenticated;
select pg_temp.accounting_actor('b6');
select pg_temp.expect_no_accounting_access();
-- A delegated staff manager can update ordinary profile fields, but cannot grant cash access or change roles.
select public.admin_update_staff_profile('00000000-0000-0000-0000-0000000000b2',
  'approved', 'screener', array['accounting.read'], 'accounting-b2');
select pg_temp.expect_accounting_error(
  $$select public.admin_update_staff_profile('00000000-0000-0000-0000-0000000000b2',
    'approved', 'administrator', array['accounting.read'], 'accounting-b2')$$, 'P0001');
select pg_temp.expect_accounting_error(
  $$select public.admin_update_staff_profile('00000000-0000-0000-0000-0000000000b2',
    'approved', 'screener', array['accounting.read', 'accounting.cash.receive'], 'accounting-b2')$$, 'P0001');

select pg_temp.accounting_actor('b2');
do $$
declare
  payment jsonb := public.get_accounting_payment_order('00000000-0000-0000-0000-000000880091');
  first_page jsonb := public.list_accounting_cash_events('2026-11-08');
  second_page jsonb := public.list_accounting_cash_events('2026-11-08', (first_page -> -1 ->> 'id')::bigint);
  cash_total text := public.get_accounting_cash_day_total('2026-11-08');
begin
  if payment is distinct from jsonb_build_object(
    'id', '00000000-0000-0000-0000-000000880091', 'amount', 300, 'currency', 'TWD',
    'transaction_id', '12345678901234567890', 'confirmed_at', '2026-11-08 00:00+08'::timestamptz,
    'refunded_amount', 20, 'last_checked_at', '2026-11-08 01:00+08'::timestamptz,
    'created_at', '2026-11-07 23:00+08'::timestamptz, 'donor_receipt_reference', 'LINE-REF'
  ) then
    raise exception 'Unexpected accounting payment projection: %', payment;
  end if;
  if public.get_accounting_payment_order('00000000-0000-0000-0000-000000880099') is not null
    or (public.get_accounting_payment_order('00000000-0000-0000-0000-000000880092')
      -> 'donor_receipt_reference') is distinct from 'null'::jsonb then
    raise exception 'Unexpected missing or detached order result';
  end if;
  if cash_total is distinct from '753'
    or public.get_accounting_cash_day_total('2026-11-09') is distinct from '3'
    or jsonb_array_length(first_page) is distinct from 250
    or exists (
      select from jsonb_array_elements(first_page) with ordinality as row(event, n)
      where event is distinct from jsonb_build_object(
        'id', (9007199254740992 + n)::text, 'receipt', 'ACCT-1', 'action', 'receive', 'amount', 3,
        'delta', 3, 'recorded_at', '2026-11-07 16:00+00'::timestamptz, 'donor_receipt_reference', 'CASH-REF'
      )
    )
    or second_page is distinct from jsonb_build_array(jsonb_build_object(
      'id', '9007199254741243', 'receipt', 'ACCT-2', 'action', 'receive', 'amount', 3,
      'delta', 3, 'recorded_at', '2026-11-07 16:00+00'::timestamptz, 'donor_receipt_reference', null
    ))
    or public.list_accounting_cash_events('2026-11-08', 9007199254741243) is distinct from '[]'::jsonb
    or public.list_accounting_cash_events('2026-11-09') -> 0 ->> 'id' is distinct from '9007199254741244' then
    raise exception 'Incorrect Taipei day, cursor, or cash projection';
  end if;
  if exists (select from public.questionnaire_responses where id = 880091)
    or exists (select from storage.objects where bucket_id = 'screening-test-photos' and name = 'accounting-test/photo.png')
    or exists (select id from public.screening_payment_orders where id = '00000000-0000-0000-0000-000000880091')
    or exists (select from public.cash_ledger_events where receipt in ('ACCT-1', 'ACCT-2')) then
    raise exception 'Accounting-only screener can read raw data';
  end if;
end $$;

select pg_temp.accounting_actor('b1');
do $$
begin
  if public.get_accounting_cash_day_total('2026-11-08') is distinct from '753' then
    raise exception 'Administrator cannot read the authoritative cash total';
  end if;
end $$;
select pg_temp.accounting_actor('b2');

do $$
declare
  first_page jsonb := public.list_accounting_payment_orders('2026-12-09', '2026-12-09');
  cursor jsonb := first_page -> 'next_cursor';
  second_page jsonb := public.list_accounting_payment_orders('2026-12-09', '2026-12-09', 'all',
    (cursor ->> 'created_at')::timestamptz, (cursor ->> 'id')::uuid);
  multi_day jsonb := public.list_accounting_payment_orders('2026-11-07', '2026-11-08');
  expected_summary jsonb := '{"order_count":53,"pending_count":50,"confirmed_gross":200,"refunded_total":105,"net":95}';
  filter_case record;
  filtered jsonb;
begin
  if first_page -> 'summary' is distinct from expected_summary
    or second_page -> 'summary' is distinct from expected_summary
    or jsonb_array_length(first_page -> 'orders') is distinct from 50
    or jsonb_array_length(second_page -> 'orders') is distinct from 3
    or cursor is distinct from jsonb_build_object('id', '00000000-0000-0000-0000-000000881004',
      'created_at', '2026-12-08 16:00:00.000001+00'::timestamptz)
    or second_page -> 'next_cursor' is distinct from 'null'::jsonb
    or exists (
      select from jsonb_array_elements((first_page -> 'orders') || (second_page -> 'orders'))
        with ordinality as row(order_data, n)
      where order_data ->> 'id' is distinct from ('00000000-0000-0000-0000-000000' || (881054 - n)::text)
    ) then
    raise exception 'Unexpected date boundary, keyset page or summary: %, %', first_page, second_page;
  end if;
  -- Check linked and detached projections against the existing exact UUID allowlist.
  if jsonb_array_length(multi_day -> 'orders') is distinct from 2
    or exists (
      select from jsonb_array_elements(multi_day -> 'orders') as row(order_data)
      where order_data is distinct from public.get_accounting_payment_order((order_data ->> 'id')::uuid)
    )
    or (multi_day -> 'orders' -> 1 ->> 'donor_receipt_reference') is distinct from 'LINE-REF'
    or (public.list_accounting_payment_orders('2026-11-08', '2026-11-08') -> 'summary')
       is distinct from '{"order_count":1,"pending_count":1,"confirmed_gross":0,"refunded_total":0,"net":0}'::jsonb then
    raise exception 'Unexpected financial projection or date selection: %', multi_day;
  end if;
  for filter_case in select * from (values
    ('pending', '{"order_count":50,"pending_count":50,"confirmed_gross":0,"refunded_total":0,"net":0}'::jsonb),
    ('confirmed', '{"order_count":1,"pending_count":0,"confirmed_gross":100,"refunded_total":0,"net":100}'::jsonb),
    ('partially_refunded', '{"order_count":1,"pending_count":0,"confirmed_gross":0,"refunded_total":5,"net":-5}'::jsonb),
    ('refunded', '{"order_count":1,"pending_count":0,"confirmed_gross":100,"refunded_total":100,"net":0}'::jsonb)
  ) as filters(status, summary) loop
    filtered := public.list_accounting_payment_orders('2026-12-09', '2026-12-09', filter_case.status);
    if filtered -> 'summary' is distinct from filter_case.summary
      or jsonb_array_length(filtered -> 'orders') is distinct from (filter_case.summary ->> 'order_count')::int
      or filtered -> 'next_cursor' is distinct from 'null'::jsonb then
      raise exception 'Unexpected status match for %: %', filter_case.status, filtered;
    end if;
  end loop;
  if public.list_accounting_payment_orders('2026-12-01', '2026-12-01') is distinct from
     '{"orders":[],"next_cursor":null,"summary":{"order_count":0,"pending_count":0,"confirmed_gross":0,"refunded_total":0,"net":0}}'::jsonb then
    raise exception 'Unexpected empty result';
  end if;
end $$;

select pg_temp.expect_accounting_error($$select public.list_accounting_payment_orders(null, '2026-12-09')$$, '22023');
select pg_temp.expect_accounting_error($$select public.list_accounting_payment_orders('2026-12-01', 'infinity')$$, '22023');
select pg_temp.expect_accounting_error($$select public.list_accounting_payment_orders('2026-12-10', '2026-12-09')$$, '22023');
select pg_temp.expect_accounting_error($$select public.list_accounting_payment_orders('2026-12-01', '2027-01-01')$$, '22023');
select pg_temp.expect_accounting_error($$select public.list_accounting_payment_orders('2026-12-09', '2026-12-09', 'invalid')$$, '22023');
select pg_temp.expect_accounting_error($$select public.list_accounting_payment_orders('2026-12-09', '2026-12-09', 'all', '2026-12-09 00:00+08')$$, '22023');
select pg_temp.expect_accounting_error($$select public.list_accounting_payment_orders('2026-12-09', '2026-12-09', 'all',
  '2026-12-10 00:00+08', '00000000-0000-0000-0000-000000881054')$$, '22023');

select pg_temp.expect_accounting_error('select public.list_accounting_cash_events(null)', '22023');
select pg_temp.expect_accounting_error('select public.list_accounting_cash_events(''2026-11-08'', -1)', '22023');
select pg_temp.expect_accounting_error('select * from public.screening_cash_document_links', '42501');
select pg_temp.expect_accounting_error('select * from public.screening_line_pay_donor_receipt_links', '42501');
select pg_temp.expect_accounting_error('select * from public.cash_ledger_receipts', '42501');
select pg_temp.expect_accounting_error('select public.get_screening_document_links(880091)', '42501');
select pg_temp.expect_accounting_error('select public.set_screening_cash_document_link(880091, ''ACCT-1'', null)', '42501');
select pg_temp.expect_accounting_error('update public.cash_ledger_events set amount = 3', '42501');
select pg_temp.expect_accounting_error(
  $$select public.admin_update_staff_profile('00000000-0000-0000-0000-0000000000b2',
    'approved', 'administrator', array[]::text[], 'accounting-b2')$$, 'P0001');
select pg_temp.expect_accounting_error(
  $$select public.record_cash_ledger_event('ACCT-NEW', 'receive', 10, gen_random_uuid())$$, '42501');
select pg_temp.expect_accounting_error(
  $$select public.record_cash_ledger_event('ACCT-1', 'correct', 10, gen_random_uuid())$$, '42501');
select pg_temp.expect_accounting_error(
  $$select public.record_cash_ledger_event('ACCT-1', 'refund', 10, gen_random_uuid())$$, '42501');

select pg_temp.accounting_actor('b1');
select public.admin_update_staff_profile('00000000-0000-0000-0000-0000000000b3',
  'approved', 'screener', array['questionnaire.read', 'questionnaire.consultation', 'accounting.cash.receive'], 'accounting-b3');
select pg_temp.accounting_actor('b3');
select pg_temp.expect_no_accounting_access();
do $$
begin
  if not exists (select from public.questionnaire_responses where id = 880091)
    or not exists (select from storage.objects where bucket_id = 'screening-test-photos' and name = 'accounting-test/photo.png') then
    raise exception 'Questionnaire permissions no longer work';
  end if;
end $$;
select public.record_cash_ledger_event('ACCT-SCREENING', 'receive', 5, gen_random_uuid());

select pg_temp.accounting_actor('b4');
select pg_temp.expect_no_accounting_access();
select pg_temp.accounting_actor('b5');
select pg_temp.expect_no_accounting_access();
select pg_temp.expect_accounting_error(
  $$select public.record_cash_ledger_event('ACCT-NO-GRANT', 'receive', 10, gen_random_uuid())$$, '42501');
select pg_temp.accounting_actor('b7');
select pg_temp.expect_no_accounting_access();

select pg_temp.accounting_actor('b1');
do $$
begin
  if public.get_accounting_payment_order('00000000-0000-0000-0000-000000880091') is null
    or public.list_accounting_payment_orders('2026-12-01', '2026-12-31') -> 'summary' ->> 'order_count' is distinct from '54'
    or jsonb_array_length(public.list_accounting_cash_events('2026-11-08')) is distinct from 250
    or not exists (select from public.cash_ledger_events where receipt = 'ACCT-1')
    or not exists (select kind from public.screening_payment_orders where kind = 'hiv' and response_id = 880091) then
    raise exception 'Administrator access changed';
  end if;
end $$;
-- Revoke the grant, then prove it is checked against the live profile.
select public.admin_update_staff_profile('00000000-0000-0000-0000-0000000000b2',
  'approved', 'screener', array[]::text[], 'accounting-b2');
select pg_temp.accounting_actor('b2');
select pg_temp.expect_no_accounting_access();

-- Leave valid administrator claims set to verify role-level EXECUTE restrictions.
select pg_temp.accounting_actor('b1');
set local role anon;
select pg_temp.expect_no_accounting_access();
set local role service_role;
select pg_temp.expect_no_accounting_access();
rollback;
