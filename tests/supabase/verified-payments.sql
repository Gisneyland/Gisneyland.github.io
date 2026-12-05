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
  orders := public.submit_questionnaire_with_payment_orders(response, 'en', 1, jsonb_build_array(hiv, syphilis));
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
    select 1 from public.screening_payment_orders
    where id = hiv_id and currency = 'TWD' and provider = 'line_pay'
      and confirmed_at is null and transaction_id is null and checkout_url is null and started_at is null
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
  begin
    update public.screening_payment_orders
      set transaction_id = '9007199254740993', confirmed_at = now() where id = syphilis_id;
    raise exception 'duplicate provider transaction accepted';
  exception when unique_violation then null;
  end;
  perform set_config('test.verified_payment_hiv_id', hiv_id::text, true);
end $$;

reset role;
do $$
begin
  if (select count(*) from public.questionnaire_responses
    where response_data = '{"screener":"VERIFIED-PAYMENTS-TEST"}') <> 1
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
  if not exists (select 1 from public.screening_payment_orders
    where id = order_id and transaction_id = '9007199254740993' and confirmed_at is not null) then
    raise exception 'authorized reader could not see reconciliation details';
  end if;
  begin
    perform checkout_url from public.screening_payment_orders where id = order_id;
    raise exception 'checkout URL must be excluded from authenticated projections';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
do $$
declare
  order_id uuid := current_setting('test.verified_payment_hiv_id')::uuid;
  linked_response bigint;
begin
  select response_id into strict linked_response from public.screening_payment_orders where id = order_id;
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
  begin
    delete from public.questionnaire_responses where id = linked_response;
    raise exception 'response deletion should not remove the audit record';
  exception when foreign_key_violation then null;
  end;
end $$;

rollback;
