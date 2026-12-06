-- Run after schema and migrations in a disposable database.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-0000000000c1', 'authenticated', 'authenticated', 'verified-admin@example.test',
    '{"nickname":"verified-admin","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}'),
  ('00000000-0000-0000-0000-0000000000c2', 'authenticated', 'authenticated', 'verified-reader@example.test',
    '{"nickname":"verified-reader","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}'),
  ('00000000-0000-0000-0000-0000000000c3', 'authenticated', 'authenticated', 'verified-staff@example.test',
    '{"nickname":"verified-staff","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}');

update public.admin_profiles
set approval_status = 'approved', privacy_consent_at = now(),
  account_role = case when user_id = '00000000-0000-0000-0000-0000000000c1'
    then 'administrator' else 'screener' end,
  permissions = case when user_id = '00000000-0000-0000-0000-0000000000c2'
    then array['questionnaire.read'] else array[]::text[] end
where user_id in ('00000000-0000-0000-0000-0000000000c1',
                  '00000000-0000-0000-0000-0000000000c2',
                  '00000000-0000-0000-0000-0000000000c3');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.payment_methods
    where id in ('cash', 'line_pay', 'taiwan_pay', 'bank_transfer') and checkout_provider is not null) then
    raise exception 'existing payment methods must not opt in by default';
  end if;
  begin
    insert into public.payment_methods (label, checkout_provider) values ('Invalid provider', 'other');
    raise exception 'invalid provider accepted';
  exception when check_violation then null;
  end;
  update public.payment_methods set checkout_provider = 'line_pay' where id = 'line_pay';
  if not found then raise exception 'admin could not opt a payment method into verified checkout'; end if;
  begin
    perform public.submit_questionnaire_with_payment_orders('{"screener":"TEST"}', 'en', 1, '[]');
    raise exception 'administrator must not be able to call service RPC';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.get_questionnaire_submission_receipt(gen_random_uuid(), gen_random_uuid());
    raise exception 'administrator must not be able to read submission receipts';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.submit_questionnaire_idempotent('{"screener":"TEST"}', 'en', 1, '[]', gen_random_uuid(), gen_random_uuid());
    raise exception 'administrator must not be able to call idempotent submission RPC';
  exception when insufficient_privilege then null;
  end;
  begin
    perform request_key from public.questionnaire_submission_receipts;
    raise exception 'administrator must not be able to read receipt ownership';
  exception when insufficient_privilege then null;
  end;
end $$;

set local role anon;
do $$
begin
  begin
    perform public.submit_questionnaire_with_payment_orders('{"screener":"TEST"}', 'en', 1, '[]');
    raise exception 'anon must not be able to call service RPC';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.submit_questionnaire_idempotent('{"screener":"TEST"}', 'en', 1, '[]', gen_random_uuid(), gen_random_uuid());
    raise exception 'anon must not be able to call idempotent submission RPC';
  exception when insufficient_privilege then null;
  end;
  begin
    perform id from public.screening_payment_orders;
    raise exception 'anon must not be able to read orders';
  exception when insufficient_privilege then null;
  end;
end $$;

set local role service_role;
do $$
declare
  response jsonb := '{"screener":"VERIFIED-PAYMENTS-TEST"}';
  hiv jsonb := '{"kind":"hiv","amount":200,"method_id":"line_pay","method_label":"LINE Pay"}';
  syphilis jsonb := '{"kind":"syphilis","amount":300,"method_id":"line_pay","method_label":"LINE Pay"}';
  orders jsonb;
  hiv_id uuid;
  syphilis_id uuid;
  request_id uuid := gen_random_uuid();
  empty_request_id uuid := gen_random_uuid();
  actor_id uuid := '00000000-0000-0000-0000-0000000000c1';
  other_actor_id uuid := '00000000-0000-0000-0000-0000000000c2';
  receipt jsonb;
begin
  begin
    perform public.submit_questionnaire_with_payment_orders(response, 'en', 1, jsonb_build_array(hiv, hiv));
    raise exception 'duplicate kind in the same response was accepted';
  exception when unique_violation then null;
  end;
  begin
    perform public.submit_questionnaire_with_payment_orders(response, 'en', 1,
      jsonb_build_array(hiv, syphilis || '{"method_id":"cash"}'::jsonb));
    raise exception 'non-opted-in method was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.submit_questionnaire_with_payment_orders(response, 'en', 1,
      jsonb_build_array(hiv, syphilis || '{"amount":0}'::jsonb));
    raise exception 'nonpositive amount was accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.submit_questionnaire_idempotent(response, 'en', 1,
      jsonb_build_array(hiv, syphilis || '{"amount":0}'::jsonb), request_id, actor_id);
    raise exception 'invalid order did not abort the idempotent submission';
  exception when check_violation then null;
  end;
  if public.get_questionnaire_submission_receipt(request_id, actor_id) is not null then
    raise exception 'failed submission must not reserve the request key';
  end if;
  receipt := public.submit_questionnaire_idempotent(response, 'en', 1,
    jsonb_build_array(syphilis, hiv), request_id, actor_id);
  if receipt -> 'replayed' is distinct from 'false'::jsonb then
    raise exception 'initial submission did not return a fresh receipt';
  end if;
  orders := receipt -> 'payment_orders';
  if public.get_questionnaire_submission_receipt(request_id, actor_id) is distinct from
    receipt || '{"replayed":true}'::jsonb
    or public.submit_questionnaire_idempotent(null, null, null, null, request_id, actor_id) is distinct from
    receipt || '{"replayed":true}'::jsonb
    or public.get_questionnaire_submission_receipt(request_id, other_actor_id) is not null then
    raise exception 'receipt must replay before validation and only within an account';
  end if;
  receipt := public.submit_questionnaire_idempotent('{"screener":"IDEMPOTENT-EMPTY-TEST"}', 'en',
    1, '[]', empty_request_id, actor_id);
  if receipt is distinct from '{"payment_orders":[],"replayed":false}'::jsonb
    or public.submit_questionnaire_idempotent(null, null, null, null, empty_request_id, actor_id)
      is distinct from '{"payment_orders":[],"replayed":true}'::jsonb then
    raise exception 'orderless submissions must support idempotent replay';
  end if;
  if public.submit_questionnaire_idempotent('{"screener":"IDEMPOTENT-OTHER-TEST"}', 'en',
    1, '[]', request_id, other_actor_id) is distinct from '{"payment_orders":[],"replayed":false}'::jsonb then
    raise exception 'different accounts must be able to use the same request ID independently';
  end if;
  hiv_id := (orders -> 0 ->> 'id')::uuid;
  syphilis_id := (orders -> 1 ->> 'id')::uuid;
  if hiv_id is null or syphilis_id is null or hiv_id = syphilis_id
    or orders is distinct from jsonb_build_array(
      (hiv - 'method_id') || jsonb_build_object('id', hiv_id),
      (syphilis - 'method_id') || jsonb_build_object('id', syphilis_id)
    ) then
    raise exception 'unexpected order summary: %', orders;
  end if;
  if not exists (
    select 1 from public.questionnaire_submission_receipts as owned
    join public.screening_payment_orders as payment on payment.response_id = owned.response_id
    where owned.actor_id = '00000000-0000-0000-0000-0000000000c1' and payment.id = hiv_id
  ) then
    raise exception 'service status lookup must identify the original submission actor';
  end if;
  if public.submit_questionnaire_with_payment_orders('{"screener":"LEGACY-RECEIPT-TEST"}', 'en', 1,
    jsonb_build_array(syphilis, hiv)) -> 0 ->> 'kind' is distinct from 'syphilis' then
    raise exception 'legacy submit RPC must preserve the original order array shape and order';
  end if;
  if not exists (
    select 1 from public.screening_payment_orders
    where id = hiv_id and currency = 'TWD' and provider = 'line_pay'
      and confirmed_at is null and transaction_id is null and checkout_url is null and started_at is null
      and refunded_amount = 0 and last_checked_at is null and not retryable
  ) then
    raise exception 'new order should be pending with provider and currency defaults';
  end if;
  update public.screening_payment_orders
    set started_at = now(), checkout_url = 'https://pay.example.test/checkout'
    where id = hiv_id and started_at is null;
  if not found then raise exception 'service could not claim order'; end if;
  update public.screening_payment_orders
    set transaction_id = '9007199254740993', confirmed_at = now() where id = hiv_id;
  if not found then raise exception 'service could not confirm order'; end if;
  update public.screening_payment_orders
    set refunded_amount = 50, last_checked_at = now() where id = hiv_id;
  begin
    update public.screening_payment_orders set refunded_amount = amount + 1 where id = hiv_id;
    raise exception 'refund cannot exceed order amount';
  exception when check_violation then null;
  end;
  begin
    update public.screening_payment_orders set refunded_amount = -1 where id = hiv_id;
    raise exception 'refund cannot be negative';
  exception when check_violation then null;
  end;
  begin
    update public.screening_payment_orders
      set transaction_id = '9007199254740993', confirmed_at = now() where id = syphilis_id;
    raise exception 'duplicate provider transaction accepted';
  exception when unique_violation then null;
  end;
  perform set_config('test.verified_payment_hiv_id', hiv_id::text, true);
  perform set_config('test.verified_payment_request_id', request_id::text, true);
  perform set_config('test.verified_payment_empty_request_id', empty_request_id::text, true);
end $$;

reset role;
do $$
begin
  if (select count(*) from public.questionnaire_responses
    where response_data = '{"screener":"VERIFIED-PAYMENTS-TEST"}') <> 1
    or (select count(*) from public.questionnaire_responses
      where response_data = '{"screener":"IDEMPOTENT-EMPTY-TEST"}') <> 1
    or (select count(*) from public.questionnaire_responses as response
      join public.screening_payment_orders as payment on payment.response_id = response.id
      where response.response_data = '{"screener":"VERIFIED-PAYMENTS-TEST"}'
        and response.status = 'submitted' and response.language = 'en' and response.schema_version = 1) <> 2 then
    raise exception 'failed orders must roll back the response and any earlier orders';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c3","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.screening_payment_orders) then
    raise exception 'staff without questionnaire.read can see payment orders';
  end if;
  update public.payment_methods set checkout_provider = 'line_pay' where id = 'cash';
  if found then raise exception 'non-administrator staff opted a payment method in'; end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}', true);
do $$
declare
  order_id uuid := current_setting('test.verified_payment_hiv_id')::uuid;
begin
  if exists (select 1 from public.screening_payment_orders where id = order_id) then
    raise exception 'questionnaire.read must not grant access to reconciliation details';
  end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
do $$
declare
  order_id uuid := current_setting('test.verified_payment_hiv_id')::uuid;
  linked_response bigint;
begin
  select response_id into strict linked_response from public.screening_payment_orders
    where id = order_id and transaction_id = '9007199254740993' and confirmed_at is not null
      and refunded_amount = 50 and last_checked_at is not null and not retryable;
  begin
    perform checkout_url from public.screening_payment_orders where id = order_id;
    raise exception 'checkout URL must be excluded from authenticated projections';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.screening_payment_orders set confirmed_at = null where id = order_id;
    raise exception 'administrator should not be able to mutate payment orders';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.screening_payment_orders where id = order_id;
    raise exception 'administrator should not be able to delete payment orders';
  exception when insufficient_privilege then null;
  end;
  delete from public.questionnaire_responses where id = linked_response;
  if not found then raise exception 'administrator could not delete response'; end if;
  if not exists (select 1 from public.screening_payment_orders
    where id = order_id and response_id is null and kind is null and amount = 200 and refunded_amount = 50
      and confirmed_at is not null and transaction_id = '9007199254740993') then
    raise exception 'deletion must retain financial audit and remove screening linkage';
  end if;
  delete from public.questionnaire_responses where response_data = '{"screener":"IDEMPOTENT-EMPTY-TEST"}';
  if not found then raise exception 'administrator could not delete response without orders'; end if;
end $$;

set local role service_role;
do $$
declare
  submitter_id uuid := '00000000-0000-0000-0000-0000000000c1';
  request_id uuid;
begin
  foreach request_id in array array[current_setting('test.verified_payment_request_id')::uuid,
    current_setting('test.verified_payment_empty_request_id')::uuid]
  loop
    if public.get_questionnaire_submission_receipt(request_id, submitter_id)
      is distinct from '{"payment_orders":[],"replayed":true}'::jsonb
      or public.submit_questionnaire_idempotent(null, null, null, null, request_id, submitter_id)
      is distinct from '{"payment_orders":[],"replayed":true}'::jsonb then
      raise exception 'deleted submission must retain a tombstone, not recreate the response or expose old orders';
    end if;
    if not exists (select 1 from public.questionnaire_submission_receipts as receipt
      where receipt.request_key = sha256(uuid_send(submitter_id) || uuid_send(request_id))
        and receipt.actor_id is null and receipt.response_id is null) then
      raise exception 'tombstone must retain no direct link to actor or response';
    end if;
  end loop;
end $$;

rollback;
