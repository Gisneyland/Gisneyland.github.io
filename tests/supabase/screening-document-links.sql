-- Run after schema and migrations in a disposable database.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data)
select ('00000000-0000-0000-0000-0000000000' || suffix)::uuid, 'authenticated', 'authenticated',
  'document-test-' || suffix || '@example.test',
  jsonb_build_object('nickname', 'document-test-' || suffix, 'privacy_consent', true,
    'privacy_notice_version', 'staff-privacy-2026-10-v1')
from unnest(array['a1', 'a2', 'a3', 'a4']) as actors(suffix);

update public.admin_profiles set screener_number = 'document-' || right(user_id::text, 2),
  approval_status = case when right(user_id::text, 2) = 'a3' then 'pending' else 'approved' end,
  account_role = case when right(user_id::text, 2) = 'a2' then 'screener' else 'administrator' end,
  privacy_consent_at = case when right(user_id::text, 2) = 'a4' then null else now() end
where user_id::text like '00000000-0000-0000-0000-0000000000a_';

insert into public.questionnaire_responses (id, response_data)
values (880081, '{"screener":"document-a1"}'), (880082, '{"screener":"document-a2"}');
insert into public.screening_payment_orders (id, response_id, kind, amount, method_id, method_label)
values ('00000000-0000-0000-0000-000000880081', 880081, 'hiv', 300, 'line', 'LINE Pay'),
  ('00000000-0000-0000-0000-000000880082', 880082, 'syphilis', 500, 'line', 'LINE Pay');

create function pg_temp.expect_document_error(statement text, expected text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected SQLSTATE % for %', expected, statement;
exception when others then
  if sqlstate <> expected then raise; end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select public.record_cash_ledger_event('DOC-TEST-CASH-1', 'receive', 250, gen_random_uuid());
select public.set_screening_cash_document_link(880081, null, E'\t doc-test-cash-1 ');
select public.set_screening_cash_document_link(880081, null, 'DOC-TEST-CASH-1');
select pg_temp.expect_document_error($q$select public.set_screening_cash_document_link(880082, null, 'MISSING')$q$, 'P0002');
select pg_temp.expect_document_error($q$select public.set_screening_cash_document_link(880082, null, 'DOC-TEST-CASH-1')$q$, '23505');
select pg_temp.expect_document_error($q$select public.set_screening_cash_document_link(880081, 'WRONG', null)$q$, '55000');
select pg_temp.expect_document_error($q$select public.set_screening_donor_receipt_reference(880082, 'DOC-TEST-CASH-1', null, 'REF-1')$q$, 'P0002');
select pg_temp.expect_document_error($q$select public.set_screening_donor_receipt_reference(880081, null, '00000000-0000-0000-0000-000000880082', 'REF-2')$q$, 'P0002');
select pg_temp.expect_document_error($q$select public.set_screening_donor_receipt_reference(880081, null, null, 'REF-2')$q$, '22023');
select pg_temp.expect_document_error($q$select public.set_screening_donor_receipt_reference(880081, 'DOC-TEST-CASH-1', null, 'https://example.test')$q$, '22023');
select public.set_screening_donor_receipt_reference(880081, 'DOC-TEST-CASH-1', null, ' REF-1 ');
select public.set_screening_donor_receipt_reference(880081, null, '00000000-0000-0000-0000-000000880081', 'REF-2');
select public.record_cash_ledger_event('DOC-TEST-CASH-1', 'refund', 25, gen_random_uuid());

do $$
declare
  info jsonb := public.get_screening_document_links(880081);
  other_info jsonb := public.get_screening_document_links(880082);
begin
  if not info @> '{"cash":{"receipt":"DOC-TEST-CASH-1","gross":250,"refunded":25,"donor_receipt_reference":"REF-1"},"line_pay":[{"donor_receipt_reference":"REF-2","amount":300,"confirmed_at":null}]}' then
    raise exception 'Unexpected links or financial evidence: %', info;
  end if;
  if not other_info @> '{"cash":null,"line_pay":[{"donor_receipt_reference":null,"amount":500}]}' then
    raise exception 'Cross-questionnaire data read: %', other_info;
  end if;
end $$;

select pg_temp.expect_document_error('select * from public.screening_cash_document_links', '42501');
select pg_temp.expect_document_error('select * from public.screening_line_pay_donor_receipt_links', '42501');
select pg_temp.expect_document_error('select public.require_screening_document_admin()', '42501');

do $$
declare
  suffix text;
begin
  foreach suffix in array array['a2', 'a3', 'a4', 'a5'] loop
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', '00000000-0000-0000-0000-0000000000' || suffix, 'role', 'authenticated')::text, true);
    perform pg_temp.expect_document_error('select public.get_screening_document_links(880081)', '42501');
    perform pg_temp.expect_document_error('select public.set_screening_cash_document_link(880081, null, null)', '42501');
    perform pg_temp.expect_document_error('select public.set_screening_donor_receipt_reference(880081, null, null, null)', '42501');
  end loop;
end $$;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select pg_temp.expect_document_error('select public.get_screening_document_links(880081)', '42501');
set local role service_role;
select pg_temp.expect_document_error('select public.get_screening_document_links(880081)', '42501');
reset role;

delete from public.questionnaire_responses where id = 880081;
do $$
begin
  if exists (select 1 from public.screening_cash_document_links where response_id = 880081) or
      exists (select 1 from public.screening_line_pay_donor_receipt_links where response_id = 880081) then
    raise exception 'Private link survived questionnaire deletion';
  end if;
  if not exists (select 1 from public.cash_ledger_receipts where receipt = 'DOC-TEST-CASH-1' and gross = 250 and refunded = 25)
      or (select count(*) from public.cash_ledger_events where receipt = 'DOC-TEST-CASH-1') <> 2
      or not exists (select 1 from public.screening_payment_orders where id = '00000000-0000-0000-0000-000000880081'
        and response_id is null and kind is null and amount = 300 and confirmed_at is null and refunded_amount = 0) then
    raise exception 'Financial records were modified or deleted by receipt links';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
select public.set_screening_cash_document_link(880082, null, 'DOC-TEST-CASH-1');
select public.set_screening_cash_document_link(880082, 'DOC-TEST-CASH-1', null);
select pg_temp.expect_document_error($q$select public.set_screening_donor_receipt_reference(880082, null, '00000000-0000-0000-0000-000000880081', 'REF-3')$q$, 'P0002');
rollback;
