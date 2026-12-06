begin;

alter table public.payment_methods
  add column if not exists checkout_provider text,
  drop constraint if exists payment_methods_valid_checkout_provider;
alter table public.payment_methods
  add constraint payment_methods_valid_checkout_provider
  check (checkout_provider is null or checkout_provider = 'line_pay');
grant insert (checkout_provider), update (checkout_provider)
  on table public.payment_methods to authenticated;
grant select on table public.payment_methods to service_role;

create table if not exists public.screening_payment_orders (
  id uuid primary key default gen_random_uuid(),
  response_id bigint not null references public.questionnaire_responses(id) on delete restrict,
  kind text not null check (kind in ('hiv', 'syphilis')),
  amount integer not null check (amount > 0),
  currency text not null default 'TWD' check (currency = 'TWD'),
  provider text not null default 'line_pay' check (provider = 'line_pay'),
  method_id text not null check (method_id ~ '^[a-z0-9_-]{1,80}$'),
  method_label text not null check (length(btrim(method_label)) between 1 and 80),
  transaction_id text unique,
  confirmed_at timestamptz,
  checkout_url text,
  started_at timestamptz,
  created_at timestamptz not null default now(),
  unique (response_id, kind)
);

comment on column public.screening_payment_orders.response_id is
  'Restrict response deletion for all attached payment orders, pending or confirmed, to preserve the payment audit record.';

alter table public.screening_payment_orders enable row level security;
revoke all on table public.screening_payment_orders from public, anon, authenticated, service_role;
grant select (id, response_id, kind, amount, currency, provider, method_id, method_label,
              transaction_id, confirmed_at, started_at, created_at)
  on table public.screening_payment_orders to authenticated;
grant select, insert, update on table public.screening_payment_orders to service_role;

drop policy if exists "Authorized staff can read screening payment orders" on public.screening_payment_orders;
create policy "Authorized staff can read screening payment orders"
on public.screening_payment_orders for select to authenticated
using ((select public.has_admin_permission('questionnaire.read')));

grant insert (response_data, language, schema_version, status), select (id)
  on table public.questionnaire_responses to service_role;

create or replace function public.submit_questionnaire_with_payment_orders(
  p_response_data jsonb,
  p_language text,
  p_schema_version integer,
  p_orders jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  response_id bigint;
  requested_order jsonb;
  saved_order public.screening_payment_orders%rowtype;
  result jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_orders) is distinct from 'array' then
    raise exception 'Payment orders must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_typeof(p_response_data -> 'screener') is distinct from 'string'
    or length(btrim(p_response_data ->> 'screener')) = 0 then
    raise exception 'Screener number is required to submit a questionnaire' using errcode = '22023';
  end if;

  insert into public.questionnaire_responses (response_data, language, schema_version, status)
  values (p_response_data, p_language, p_schema_version, 'submitted')
  returning id into response_id;

  for requested_order in select value from jsonb_array_elements(p_orders) loop
    if jsonb_typeof(requested_order) is distinct from 'object'
      or jsonb_typeof(requested_order -> 'kind') is distinct from 'string'
      or jsonb_typeof(requested_order -> 'amount') is distinct from 'number'
      or jsonb_typeof(requested_order -> 'method_id') is distinct from 'string'
      or jsonb_typeof(requested_order -> 'method_label') is distinct from 'string' then
      raise exception 'Invalid payment order entry' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.payment_methods as method
      where method.id = requested_order ->> 'method_id'
        and method.enabled and method.checkout_provider = 'line_pay'
    ) then
      raise exception 'Payment method is not enabled for LINE Pay checkout' using errcode = '22023';
    end if;

    insert into public.screening_payment_orders (response_id, kind, amount, method_id, method_label)
    values (response_id, requested_order ->> 'kind', (requested_order ->> 'amount')::integer,
            requested_order ->> 'method_id', requested_order ->> 'method_label')
    returning * into saved_order;

    result := result || jsonb_build_array(jsonb_build_object(
      'id', saved_order.id,
      'kind', saved_order.kind,
      'amount', saved_order.amount,
      'method_label', saved_order.method_label
    ));
  end loop;

  return result;
end;
$$;

revoke all on function public.submit_questionnaire_with_payment_orders(jsonb, text, integer, jsonb)
  from public, anon, authenticated;
grant execute on function public.submit_questionnaire_with_payment_orders(jsonb, text, integer, jsonb)
  to service_role;

commit;
