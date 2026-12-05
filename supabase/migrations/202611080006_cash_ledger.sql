begin;

-- This private balance row serializes corrections and refunds for a receipt.
create table if not exists public.cash_ledger_receipts (
  receipt text collate "C" primary key check (receipt ~ '^[A-Z0-9-]{1,40}$'),
  gross integer not null check (gross between 0 and 9999999),
  refunded integer not null default 0 check (refunded between 0 and gross)
);

create table if not exists public.cash_ledger_events (
  id bigint generated always as identity primary key,
  receipt text collate "C" not null references public.cash_ledger_receipts(receipt),
  action text not null,
  amount integer not null,
  delta integer not null,
  recorded_at timestamptz not null default clock_timestamp(),
  actor_id uuid not null,
  constraint cash_ledger_event_check check (
    (action = 'receive' and amount between 1 and 9999999 and delta = amount)
    or (action = 'refund' and amount between 1 and 9999999 and delta = -amount)
    or (action = 'correct' and amount between 0 and 9999999 and delta between amount - 9999999 and amount)
  )
);

create index if not exists cash_ledger_events_receipt_idx on public.cash_ledger_events (receipt, id);
create index if not exists cash_ledger_events_recorded_at_idx on public.cash_ledger_events (recorded_at);

-- Request UUIDs are not exposed in the audit feed. Actor IDs are snapshots, so
-- account deletion does not remove or rewrite financial history.
create table if not exists public.cash_ledger_requests (
  actor_id uuid not null,
  request_id uuid not null,
  event_id bigint unique references public.cash_ledger_events(id),
  primary key (actor_id, request_id)
);

alter table public.cash_ledger_receipts enable row level security;
alter table public.cash_ledger_events enable row level security;
alter table public.cash_ledger_requests enable row level security;

revoke all on public.cash_ledger_receipts, public.cash_ledger_events, public.cash_ledger_requests
  from public, anon, authenticated, service_role;
revoke all on sequence public.cash_ledger_events_id_seq from public, anon, authenticated, service_role;
grant select on public.cash_ledger_events to authenticated;

drop policy if exists "Administrators can read cash ledger events" on public.cash_ledger_events;
create policy "Administrators can read cash ledger events"
on public.cash_ledger_events for select to authenticated
using (
  exists (
    select 1 from public.admin_profiles as staff
    where staff.user_id = (select auth.uid()) and staff.account_role = 'administrator'
      and staff.approval_status = 'approved' and staff.privacy_consent_at is not null
  )
);

create or replace function public.record_cash_ledger_event(
  p_receipt text, p_action text, p_amount integer, p_request_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  actor uuid := auth.uid();
  staff_role text;
  normalized_receipt text := upper(btrim(p_receipt, E' \t\n\r\f\x0b') collate "C");
  existing_event public.cash_ledger_events%rowtype;
  balance public.cash_ledger_receipts%rowtype;
  movement integer;
  new_event_id bigint;
begin
  select staff.account_role into staff_role
  from public.admin_profiles as staff
  where staff.user_id = actor and staff.approval_status = 'approved'
    and staff.privacy_consent_at is not null;
  if staff_role is null or staff_role not in ('screener', 'administrator') then
    raise exception 'Approved staff with privacy consent required' using errcode = '42501';
  end if;
  if p_action in ('correct', 'refund') and staff_role <> 'administrator' then
    raise exception 'Administrator required' using errcode = '42501';
  end if;
  if p_request_id is null or normalized_receipt is null
      or normalized_receipt collate "C" !~ '^[A-Z0-9-]{1,40}$'
      or p_action is null or p_action not in ('receive', 'correct', 'refund')
      or p_amount is null or p_amount not between 0 and 9999999
      or (p_action <> 'correct' and p_amount = 0) then
    raise exception 'Invalid cash ledger event' using errcode = '22023';
  end if;

  -- Claim the account-scoped request before touching balances. A concurrent
  -- retry waits for the original transaction, and failures roll back the claim.
  insert into public.cash_ledger_requests (actor_id, request_id) values (actor, p_request_id)
    on conflict (actor_id, request_id) do nothing;
  if not found then
    select event.* into strict existing_event
    from public.cash_ledger_requests as request
    join public.cash_ledger_events as event on event.id = request.event_id
    where request.actor_id = actor and request.request_id = p_request_id;
    if existing_event.receipt <> normalized_receipt or existing_event.action <> p_action
        or existing_event.amount <> p_amount then
      raise exception 'Cash ledger request already used with different input' using errcode = '22023';
    end if;
    return;
  end if;

  if p_action = 'receive' then
    insert into public.cash_ledger_receipts (receipt, gross) values (normalized_receipt, p_amount)
      on conflict (receipt) do nothing;
    if not found then
      raise exception 'Cash receipt already exists' using errcode = '23505';
    end if;
    movement := p_amount;
  else
    select receipt.* into balance from public.cash_ledger_receipts as receipt
      where receipt.receipt = normalized_receipt for update;
    if not found then
      raise exception 'Cash receipt does not exist' using errcode = 'P0002';
    end if;

    if p_action = 'correct' then
      if p_amount < balance.refunded then
        raise exception 'Corrected gross cannot be below cumulative refunds' using errcode = '22023';
      end if;
      movement := p_amount - balance.gross;
      update public.cash_ledger_receipts set gross = p_amount where receipt = normalized_receipt;
    else
      if p_amount > balance.gross - balance.refunded then
        raise exception 'Refund cannot exceed the remaining balance' using errcode = '22023';
      end if;
      movement := -p_amount;
      update public.cash_ledger_receipts set refunded = balance.refunded + p_amount where receipt = normalized_receipt;
    end if;
  end if;

  insert into public.cash_ledger_events (receipt, action, amount, delta, actor_id)
    values (normalized_receipt, p_action, p_amount, movement, actor) returning id into new_event_id;
  update public.cash_ledger_requests set event_id = new_event_id
    where actor_id = actor and request_id = p_request_id;
end;
$$;

revoke all on function public.record_cash_ledger_event(text, text, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.record_cash_ledger_event(text, text, integer, uuid) to authenticated;

commit;
