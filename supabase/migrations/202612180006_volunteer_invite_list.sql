begin;

-- Phase 4 (Refs #65): pending-invite list for group staff.
-- volunteer_invites stays revoke-all; staff reach it only through the
-- security-definer RPCs below. created_at records the latest invite /
-- resend time so the admin list can show when each invite was sent.
alter table public.volunteer_invites
  add column if not exists created_at timestamptz not null default now();

alter table public.volunteer_invites enable row level security;
revoke all on public.volunteer_invites from public, anon, authenticated, service_role;

-- Replaces the 202612180005 version: expired invites are kept (instead of
-- being deleted on every create) so staff can see and resend or revoke
-- them from the pending list; joining still requires an unexpired invite.
create or replace function public.volunteer_create_invite(p_email text, p_group uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare normalized text := lower(btrim(coalesce(p_email, '')));
begin
  if public.volunteer_group_access(p_group, auth.uid()) is distinct from 'staff' then
    raise exception 'Group staff required' using errcode = '42501';
  end if;
  if normalized !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or char_length(normalized) > 254
      or not exists (select 1 from public.volunteer_groups where id = p_group and enabled) then
    raise exception 'Invalid invitation' using errcode = '22023';
  end if;
  insert into public.volunteer_invites (email, group_id, invited_by, expires_at, created_at)
    values (normalized, p_group, auth.uid(), clock_timestamp() + interval '14 days', clock_timestamp())
    on conflict (email, group_id) do update
      set invited_by = excluded.invited_by, expires_at = excluded.expires_at,
          created_at = excluded.created_at;
end;
$$;

-- Pending and expired invites for one group; group staff only.
create or replace function public.volunteer_list_invites(p_group uuid)
returns table (email text, status text, expires_at timestamptz, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if public.volunteer_group_access(p_group, auth.uid()) is distinct from 'staff' then
    raise exception 'Group staff required' using errcode = '42501';
  end if;
  return query
    select invite.email,
      case when invite.expires_at > clock_timestamp() then 'pending' else 'expired' end,
      invite.expires_at, invite.created_at
    from public.volunteer_invites as invite
    where invite.group_id = p_group
    order by invite.expires_at > clock_timestamp() desc, invite.created_at desc, invite.email;
end;
$$;

-- Revoking is idempotent: removing an absent invite is a no-op.
create or replace function public.volunteer_revoke_invite(p_email text, p_group uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if public.volunteer_group_access(p_group, auth.uid()) is distinct from 'staff' then
    raise exception 'Group staff required' using errcode = '42501';
  end if;
  delete from public.volunteer_invites
    where group_id = p_group and email = lower(btrim(coalesce(p_email, '')));
end;
$$;

revoke all on function public.volunteer_create_invite(text, uuid),
  public.volunteer_list_invites(uuid), public.volunteer_revoke_invite(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.volunteer_create_invite(text, uuid),
  public.volunteer_list_invites(uuid), public.volunteer_revoke_invite(text, uuid)
  to authenticated;

commit;
