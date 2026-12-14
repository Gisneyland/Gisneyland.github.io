begin;

-- Invitations: staff invite an email address into a group. The invitee still
-- registers and accepts themselves; an invite only skips the approval step.
create table if not exists public.volunteer_invites (
  email text not null check (email = lower(btrim(email)) and char_length(email) between 3 and 254),
  group_id uuid not null references public.volunteer_groups(id),
  invited_by uuid not null,
  expires_at timestamptz not null,
  primary key (email, group_id)
);

-- Check-in and push delivery state. Clients never read these tables directly.
create table if not exists public.volunteer_push_subscriptions (
  endpoint text primary key check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  user_id uuid not null references public.volunteer_profiles(user_id) on delete cascade,
  p256dh text not null check (char_length(p256dh) between 1 and 200),
  auth text not null check (char_length(auth) between 1 and 100),
  created_at timestamptz not null default now()
);

create table if not exists public.volunteer_notifications_sent (
  slot_id uuid not null,
  volunteer_id uuid not null,
  kind text not null check (kind in ('assigned', 'reminder')),
  sent_at timestamptz not null default now(),
  primary key (slot_id, volunteer_id, kind),
  foreign key (slot_id, volunteer_id) references public.volunteer_assignments(slot_id, volunteer_id) on delete cascade
);

alter table public.volunteer_invites enable row level security;
alter table public.volunteer_push_subscriptions enable row level security;
alter table public.volunteer_notifications_sent enable row level security;
revoke all on public.volunteer_invites, public.volunteer_push_subscriptions, public.volunteer_notifications_sent
  from public, anon, authenticated, service_role;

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
  delete from public.volunteer_invites where expires_at < clock_timestamp();
  insert into public.volunteer_invites (email, group_id, invited_by, expires_at)
    values (normalized, p_group, auth.uid(), clock_timestamp() + interval '14 days')
    on conflict (email, group_id) do update set invited_by = excluded.invited_by, expires_at = excluded.expires_at;
end;
$$;

create or replace function public.volunteer_my_invites()
returns uuid[]
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select coalesce(array_agg(invite.group_id), array[]::uuid[]) from public.volunteer_invites as invite
  where invite.email = lower(coalesce(auth.jwt() ->> 'email', '')) and invite.expires_at > clock_timestamp()
    and auth.uid() is not null;
$$;

-- Replaces the earlier version: a valid invite joins directly, otherwise the join waits for approval.
create or replace function public.volunteer_join_group(p_group uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare me uuid := public.volunteer_require_profile(); invited boolean;
begin
  if not exists (select 1 from public.volunteer_groups where id = p_group and enabled) then
    raise exception 'Unknown group' using errcode = '22023';
  end if;
  delete from public.volunteer_invites
    where group_id = p_group and email = lower(coalesce(auth.jwt() ->> 'email', '')) and expires_at > clock_timestamp()
    returning true into invited;
  invited := coalesce(invited, false);
  -- A removed volunteer stays removed unless a fresh invite arrives.
  insert into public.volunteer_group_members (group_id, volunteer_id, status)
    values (p_group, me, case when invited then 'active' else 'pending' end)
    on conflict (group_id, volunteer_id) do update set status = 'active'
      where invited and public.volunteer_group_members.status <> 'active';
end;
$$;

-- Check-in opens one hour before the slot and check-out closes twelve hours after it ends.
-- Managers may act for a volunteer who has no phone at hand.
create or replace function public.volunteer_check_in(p_slot uuid, p_volunteer uuid default null)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare target uuid := coalesce(p_volunteer, auth.uid()); slot_row public.volunteer_slots%rowtype;
begin
  select * into slot_row from public.volunteer_slots where id = p_slot and enabled;
  if not found then raise exception 'Unknown slot' using errcode = 'P0002'; end if;
  if target is distinct from auth.uid() then
    if public.volunteer_group_access(slot_row.group_id, auth.uid()) is null then
      raise exception 'Group manager required' using errcode = '42501';
    end if;
  else
    perform public.volunteer_require_profile();
  end if;
  if clock_timestamp() < slot_row.starts_at - interval '1 hour' or clock_timestamp() > slot_row.ends_at then
    raise exception 'Check-in is not open' using errcode = '22023';
  end if;
  update public.volunteer_assignments set arrived_at = coalesce(arrived_at, clock_timestamp()),
      changed_by = auth.uid(), changed_at = clock_timestamp()
    where slot_id = p_slot and volunteer_id = target and status = 'confirmed';
  if not found then raise exception 'Not a confirmed volunteer' using errcode = '22023'; end if;
end;
$$;

-- Hours are rounded to half hours within the scheduled slot, unless a manager already entered them.
create or replace function public.volunteer_check_out(p_slot uuid, p_volunteer uuid default null)
returns numeric
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  target uuid := coalesce(p_volunteer, auth.uid());
  slot_row public.volunteer_slots%rowtype;
  row_ public.volunteer_assignments%rowtype;
  worked numeric;
begin
  select * into slot_row from public.volunteer_slots where id = p_slot and enabled;
  if not found then raise exception 'Unknown slot' using errcode = 'P0002'; end if;
  if target is distinct from auth.uid() then
    if public.volunteer_group_access(slot_row.group_id, auth.uid()) is null then
      raise exception 'Group manager required' using errcode = '42501';
    end if;
  else
    perform public.volunteer_require_profile();
  end if;
  if clock_timestamp() > slot_row.ends_at + interval '12 hours' then
    raise exception 'Check-out is closed' using errcode = '22023';
  end if;
  select * into row_ from public.volunteer_assignments
    where slot_id = p_slot and volunteer_id = target and status = 'confirmed' for update;
  if not found or row_.arrived_at is null then
    raise exception 'Check in first' using errcode = '22023';
  end if;
  if row_.departed_at is not null then return row_.hours; end if;
  worked := greatest(0, round(extract(epoch from
      least(clock_timestamp(), slot_row.ends_at) - greatest(row_.arrived_at, slot_row.starts_at)) / 1800) / 2);
  update public.volunteer_assignments set departed_at = clock_timestamp(),
      hours = case when hours_source = 'manual' then hours else worked end,
      hours_source = case when hours_source = 'manual' then 'manual' else 'auto' end,
      changed_by = auth.uid(), changed_at = clock_timestamp()
    where slot_id = p_slot and volunteer_id = target;
  return case when row_.hours_source = 'manual' then row_.hours else worked end;
end;
$$;

create or replace function public.volunteer_save_push(p_endpoint text, p_p256dh text, p_auth text)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare me uuid := public.volunteer_require_profile();
begin
  if p_endpoint is null or p_endpoint !~ '^https://' or char_length(p_endpoint) > 1000
      or p_p256dh is null or char_length(p_p256dh) not between 1 and 200
      or p_auth is null or char_length(p_auth) not between 1 and 100 then
    raise exception 'Invalid push subscription' using errcode = '22023';
  end if;
  -- An endpoint identifies one browser profile, so a new login on it takes it over.
  insert into public.volunteer_push_subscriptions (endpoint, user_id, p256dh, auth) values (p_endpoint, me, p_p256dh, p_auth)
    on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end;
$$;

create or replace function public.volunteer_remove_push(p_endpoint text)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare me uuid := public.volunteer_require_profile();
begin
  delete from public.volunteer_push_subscriptions where endpoint = p_endpoint and user_id = me;
end;
$$;

-- Service-role only: called by the volunteer-notify edge function.
create or replace function public.volunteer_due_notifications()
returns table (endpoint text, p256dh text, auth text, slot_id uuid, volunteer_id uuid, kind text, title text, body text)
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select sub.endpoint, sub.p256dh, sub.auth, a.slot_id, a.volunteer_id, due.kind,
    case due.kind when 'assigned' then '你被排進志工時段' else '志工服務提醒' end,
    c.title || '・' || g.label || '　' || to_char(s.starts_at at time zone 'Asia/Taipei', 'MM/DD HH24:MI')
      || coalesce('　負責：' || (select staff.nickname from public.admin_profiles as staff where staff.user_id = g.owner_id), '')
  from public.volunteer_assignments as a
  join public.volunteer_slots as s on s.id = a.slot_id and s.enabled
  join public.volunteer_groups as g on g.id = s.group_id and g.enabled
  join public.site_content as c on c.id = s.content_id
  join public.volunteer_profiles as v on v.user_id = a.volunteer_id and not v.suspended
  join public.volunteer_push_subscriptions as sub on sub.user_id = a.volunteer_id
  cross join lateral (values ('assigned'), ('reminder')) as due(kind)
  where a.status = 'confirmed' and s.ends_at > clock_timestamp()
    and not exists (select 1 from public.volunteer_notifications_sent as sent
      where sent.slot_id = a.slot_id and sent.volunteer_id = a.volunteer_id and sent.kind = due.kind)
    and ((due.kind = 'assigned' and a.source = 'assigned' and a.changed_at > clock_timestamp() - interval '2 days')
      or (due.kind = 'reminder' and s.starts_at > clock_timestamp() and s.starts_at <= clock_timestamp() + interval '24 hours'));
$$;

create or replace function public.volunteer_mark_notified(p_slot uuid, p_volunteer uuid, p_kind text)
returns void
language sql
security definer
set search_path = pg_catalog
as $$
  insert into public.volunteer_notifications_sent (slot_id, volunteer_id, kind) values (p_slot, p_volunteer, p_kind)
  on conflict do nothing;
$$;

create or replace function public.volunteer_drop_push(p_endpoint text)
returns void
language sql
security definer
set search_path = pg_catalog
as $$
  delete from public.volunteer_push_subscriptions where endpoint = p_endpoint;
$$;

revoke all on function public.volunteer_create_invite(text, uuid), public.volunteer_my_invites(),
  public.volunteer_join_group(uuid), public.volunteer_check_in(uuid, uuid), public.volunteer_check_out(uuid, uuid),
  public.volunteer_save_push(text, text, text), public.volunteer_remove_push(text),
  public.volunteer_due_notifications(), public.volunteer_mark_notified(uuid, uuid, text), public.volunteer_drop_push(text)
  from public, anon, authenticated, service_role;
grant execute on function public.volunteer_create_invite(text, uuid), public.volunteer_my_invites(),
  public.volunteer_join_group(uuid), public.volunteer_check_in(uuid, uuid), public.volunteer_check_out(uuid, uuid),
  public.volunteer_save_push(text, text, text), public.volunteer_remove_push(text) to authenticated;
grant execute on function public.volunteer_due_notifications(), public.volunteer_mark_notified(uuid, uuid, text),
  public.volunteer_drop_push(text) to service_role;

commit;
