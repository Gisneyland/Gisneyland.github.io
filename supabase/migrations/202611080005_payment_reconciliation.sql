begin;

alter table public.screening_payment_orders
  add column if not exists refunded_amount integer not null default 0,
  add column if not exists last_checked_at timestamptz,
  add column if not exists retryable boolean not null default false,
  alter column response_id drop not null,
  alter column kind drop not null,
  drop constraint if exists screening_payment_orders_response_id_fkey,
  drop constraint if exists screening_payment_orders_refunded_amount_check,
  drop constraint if exists screening_payment_orders_kind_link_check;

alter table public.screening_payment_orders
  add constraint screening_payment_orders_response_id_fkey
    foreign key (response_id) references public.questionnaire_responses(id) on delete set null,
  add constraint screening_payment_orders_refunded_amount_check check (refunded_amount between 0 and amount),
  add constraint screening_payment_orders_kind_link_check check ((response_id is null) = (kind is null));

comment on column public.screening_payment_orders.response_id is
  'Deleting a questionnaire clears its link and screening kind while retaining the financial audit record.';

create index if not exists screening_payment_orders_reconcile_idx
  on public.screening_payment_orders (last_checked_at asc nulls first, id)
  where started_at is not null;

drop policy if exists "Authorized staff can read screening payment orders" on public.screening_payment_orders;
drop policy if exists "Administrators can read screening payment orders" on public.screening_payment_orders;
create policy "Administrators can read screening payment orders"
on public.screening_payment_orders for select to authenticated
using (
  exists (
    select 1 from public.admin_profiles as staff
    where staff.user_id = (select auth.uid()) and staff.account_role = 'administrator'
      and staff.approval_status = 'approved' and staff.privacy_consent_at is not null
  )
);

grant select (refunded_amount, last_checked_at, retryable) on public.screening_payment_orders to authenticated;

create table if not exists public.questionnaire_submission_receipts (
  request_key bytea primary key,
  response_id bigint unique references public.questionnaire_responses(id) on delete set null,
  actor_id uuid references auth.users(id) on delete set null
);

create index if not exists questionnaire_submission_receipts_actor_idx
  on public.questionnaire_submission_receipts (actor_id) where actor_id is not null;

comment on table public.questionnaire_submission_receipts is
  'Service-only account-scoped idempotency keys. Deletion keeps only a digest tombstone to prevent recreating deleted questionnaires from retries; no response payload or receipt copy is stored.';

alter table public.questionnaire_submission_receipts enable row level security;
revoke all on public.questionnaire_submission_receipts from public, anon, authenticated, service_role;
grant select, insert, update on public.questionnaire_submission_receipts to service_role;

create or replace function public.clear_detached_questionnaire_link()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if tg_table_name = 'screening_payment_orders' then
    new.kind := null;
  else
    new.actor_id := null;
  end if;
  return new;
end;
$$;

revoke all on function public.clear_detached_questionnaire_link() from public, anon, authenticated;

drop trigger if exists clear_detached_questionnaire_link on public.screening_payment_orders;
create trigger clear_detached_questionnaire_link
  before update of response_id on public.screening_payment_orders
  for each row when (old.response_id is not null and new.response_id is null)
  execute function public.clear_detached_questionnaire_link();

drop trigger if exists clear_detached_questionnaire_link on public.questionnaire_submission_receipts;
create trigger clear_detached_questionnaire_link
  before update of response_id on public.questionnaire_submission_receipts
  for each row when (old.response_id is not null and new.response_id is null)
  execute function public.clear_detached_questionnaire_link();

create or replace function public.insert_submitted_questionnaire_with_orders(
  p_response_data jsonb,
  p_language text,
  p_schema_version integer,
  p_orders jsonb
)
returns bigint
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  saved_response_id bigint;
  requested_order jsonb;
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
  returning id into saved_response_id;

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
    values (saved_response_id, requested_order ->> 'kind', (requested_order ->> 'amount')::integer,
            requested_order ->> 'method_id', requested_order ->> 'method_label');
  end loop;
  return saved_response_id;
end;
$$;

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
  saved_response_id bigint := public.insert_submitted_questionnaire_with_orders(
    p_response_data, p_language, p_schema_version, p_orders);
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object('id', payment.id, 'kind', payment.kind,
      'amount', payment.amount, 'method_label', payment.method_label) order by requested.position), '[]'::jsonb)
    from jsonb_array_elements(p_orders) with ordinality as requested(entry, position)
    join public.screening_payment_orders as payment
      on payment.response_id = saved_response_id and payment.kind = requested.entry ->> 'kind'
  );
end;
$$;

create or replace function public.get_questionnaire_submission_receipt(p_request_id uuid, p_actor_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog
as $$
  select jsonb_build_object('replayed', true, 'payment_orders', coalesce((
    select jsonb_agg(jsonb_build_object('id', payment.id, 'kind', payment.kind,
      'amount', payment.amount, 'method_label', payment.method_label) order by payment.kind)
    from public.screening_payment_orders as payment
    where payment.response_id = receipt.response_id
  ), '[]'::jsonb))
  from public.questionnaire_submission_receipts as receipt
  where receipt.request_key = sha256(uuid_send(p_actor_id) || uuid_send(p_request_id));
$$;

create or replace function public.submit_questionnaire_idempotent(
  p_response_data jsonb,
  p_language text,
  p_schema_version integer,
  p_orders jsonb,
  p_request_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog
as $$
declare
  submission_key bytea;
  saved_response_id bigint;
begin
  if p_request_id is null or p_actor_id is null then
    raise exception 'Submission request and actor are required' using errcode = '22023';
  end if;
  submission_key := sha256(uuid_send(p_actor_id) || uuid_send(p_request_id));

  -- A concurrent duplicate waits for the winning transaction before reading its receipt.
  insert into public.questionnaire_submission_receipts (request_key)
    values (submission_key) on conflict do nothing;
  if not found then
    return public.get_questionnaire_submission_receipt(p_request_id, p_actor_id);
  end if;

  saved_response_id := public.insert_submitted_questionnaire_with_orders(
    p_response_data, p_language, p_schema_version, p_orders);
  update public.questionnaire_submission_receipts
    set response_id = saved_response_id, actor_id = p_actor_id
    where request_key = submission_key;
  return public.get_questionnaire_submission_receipt(p_request_id, p_actor_id)
    || '{"replayed":false}'::jsonb;
end;
$$;

revoke all on function public.insert_submitted_questionnaire_with_orders(jsonb, text, integer, jsonb),
  public.submit_questionnaire_with_payment_orders(jsonb, text, integer, jsonb),
  public.get_questionnaire_submission_receipt(uuid, uuid),
  public.submit_questionnaire_idempotent(jsonb, text, integer, jsonb, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.insert_submitted_questionnaire_with_orders(jsonb, text, integer, jsonb),
  public.submit_questionnaire_with_payment_orders(jsonb, text, integer, jsonb),
  public.get_questionnaire_submission_receipt(uuid, uuid),
  public.submit_questionnaire_idempotent(jsonb, text, integer, jsonb, uuid, uuid)
  to service_role;

commit;
