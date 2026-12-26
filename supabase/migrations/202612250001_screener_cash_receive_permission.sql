-- Explicit administrator-managed permission for screener cash donation intake.
-- No existing profiles are backfilled: account-level grants require an administrator audit.
begin;

create or replace function public.admin_update_staff_profile(
  target_user_id uuid,
  target_status text,
  target_role text,
  target_permissions text[],
  target_screener_number text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  current_profile public.admin_profiles%rowtype;
  keeps_staff_access boolean;
begin
  if auth.uid() is null or not public.has_admin_permission('staff.manage') then
    raise exception 'Staff management permission required';
  end if;
  if target_status is null or target_status not in ('pending', 'approved', 'rejected', 'suspended') then
    raise exception 'Invalid application status';
  end if;
  if target_role is null or target_role not in ('screener', 'administrator') then
    raise exception 'Invalid account role';
  end if;
  if exists (
    select 1
    from unnest(coalesce(target_permissions, array[]::text[])) as supplied(permission)
    where supplied.permission is null or supplied.permission not in (
      'questionnaire.read',
      'questionnaire.consultation',
      'inventory.manage',
      'site_content.manage',
      'accounting.read',
      'accounting.cash.receive',
      'staff.manage'
    )
  ) then
    raise exception 'Invalid permission';
  end if;

  select * into current_profile
  from public.admin_profiles
  where user_id = target_user_id
  for update;
  if not found then
    raise exception 'Account application not found';
  end if;
  if target_role is distinct from current_profile.account_role
      and not exists (
        select 1 from public.admin_profiles as actor
        where actor.user_id = auth.uid() and actor.account_role = 'administrator'
          and actor.approval_status = 'approved' and actor.privacy_consent_at is not null
      ) then
    raise exception 'Only administrators can change account role';
  end if;
  if target_status = 'approved' and current_profile.privacy_consent_at is null then
    raise exception 'Current privacy consent is required before approval';
  end if;

  keeps_staff_access := target_status = 'approved'
    and (target_role = 'administrator' or 'staff.manage' = any(coalesce(target_permissions, array[]::text[])));

  if ('accounting.cash.receive' = any(coalesce(target_permissions, array[]::text[])))
      is distinct from ('accounting.cash.receive' = any(coalesce(current_profile.permissions, array[]::text[])))
      and not exists (
        select 1 from public.admin_profiles as actor
        where actor.user_id = auth.uid() and actor.account_role = 'administrator'
          and actor.approval_status = 'approved' and actor.privacy_consent_at is not null
      ) then
    raise exception 'Only administrators can change cash receive permission';
  end if;

  if target_user_id = auth.uid() and not keeps_staff_access then
    raise exception 'You cannot remove your own staff management access';
  end if;
  if current_profile.approval_status = 'approved'
    and (current_profile.account_role = 'administrator' or 'staff.manage' = any(current_profile.permissions))
    and not keeps_staff_access
    and not exists (
      select 1
      from public.admin_profiles as other_profile
      where other_profile.user_id <> target_user_id
        and other_profile.approval_status = 'approved'
        and other_profile.privacy_consent_at is not null
        and (
          other_profile.account_role = 'administrator'
          or 'staff.manage' = any(coalesce(other_profile.permissions, array[]::text[]))
        )
    ) then
    raise exception 'At least one active staff manager must remain';
  end if;

  update public.admin_profiles
  set approval_status = target_status,
      account_role = target_role,
      permissions = coalesce(target_permissions, array[]::text[]),
      screener_number = nullif(btrim(target_screener_number), ''),
      reviewed_at = case when current_profile.approval_status <> target_status then now() else reviewed_at end,
      reviewed_by = case when current_profile.approval_status <> target_status then auth.uid() else reviewed_by end,
      updated_at = now()
  where user_id = target_user_id;
end;
$$;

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
  -- Screeners may receive donations only with an explicit administrator grant.
  if staff_role = 'screener' and not public.has_admin_permission('accounting.cash.receive') then
    raise exception 'Cash receive permission required' using errcode = '42501';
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

commit;
