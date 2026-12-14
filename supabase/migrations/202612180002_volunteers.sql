begin;

create table if not exists public.volunteer_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40 and display_name = btrim(display_name) and display_name !~ '[[:cntrl:]]'),
  phone text check (phone is null or char_length(phone) between 6 and 20),
  privacy_consent_at timestamptz not null default now(),
  privacy_notice_version text not null,
  suspended boolean not null default false,
  created_at timestamptz not null default now()
);

-- Each group has one responsible staff member; leaders are volunteers.
-- guidelines and help_contact are shown to members on their own page.
create table if not exists public.volunteer_groups (
  id uuid primary key default gen_random_uuid(),
  label text not null unique check (char_length(label) between 1 and 40 and label = btrim(label) and label !~ '[[:cntrl:]]'),
  color text not null default '#2563eb' check (color ~ '^#[0-9a-f]{6}$'),
  owner_id uuid not null references auth.users(id),
  guidelines text not null default '' check (char_length(guidelines) <= 600),
  help_contact text not null default '' check (char_length(help_contact) <= 200),
  enabled boolean not null default true
);

create table if not exists public.volunteer_group_members (
  group_id uuid not null references public.volunteer_groups(id),
  volunteer_id uuid not null references public.volunteer_profiles(user_id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'active', 'removed')),
  is_leader boolean not null default false,
  primary key (group_id, volunteer_id),
  check (not is_leader or status = 'active')
);

create table if not exists public.volunteer_slots (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.volunteer_groups(id),
  content_id uuid not null references public.site_content(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  needed integer not null check (needed between 1 and 200),
  auto_confirm boolean not null default true,
  notes text not null default '' check (char_length(notes) <= 300),
  enabled boolean not null default true,
  check (ends_at > starts_at and ends_at - starts_at <= interval '24 hours')
);
create index if not exists volunteer_slots_group_idx on public.volunteer_slots (group_id, starts_at);

create table if not exists public.volunteer_assignments (
  slot_id uuid not null references public.volunteer_slots(id) on delete cascade,
  volunteer_id uuid not null references public.volunteer_profiles(user_id) on delete cascade,
  status text not null check (status in ('pending', 'confirmed', 'waitlist', 'cancelled')),
  source text not null check (source in ('self', 'assigned')),
  hours numeric(4, 1) check (hours between 0 and 24),
  -- hours_source 'auto' means derived from check-in/out; a manager's entry is 'manual' and is never overwritten.
  hours_source text check (hours_source in ('auto', 'manual')),
  arrived_at timestamptz,
  departed_at timestamptz,
  changed_by uuid,
  changed_at timestamptz not null default now(),
  primary key (slot_id, volunteer_id),
  check (hours is null or status = 'confirmed'),
  check (departed_at is null or (arrived_at is not null and departed_at >= arrived_at))
);

-- No client grants: every read and write goes through the RPCs.
alter table public.volunteer_profiles enable row level security;
alter table public.volunteer_groups enable row level security;
alter table public.volunteer_group_members enable row level security;
alter table public.volunteer_slots enable row level security;
alter table public.volunteer_assignments enable row level security;
revoke all on public.volunteer_profiles, public.volunteer_groups, public.volunteer_group_members,
  public.volunteer_slots, public.volunteer_assignments from public, anon, authenticated, service_role;

-- 'manager' = administrator or site_content.manage; 'staff' = any other approved staff.
create or replace function public.volunteer_staff_role(p_user uuid)
returns text
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select case
    when staff.account_role = 'administrator' or 'site_content.manage' = any(coalesce(staff.permissions, array[]::text[])) then 'manager'
    else 'staff' end
  from public.admin_profiles as staff
  where staff.user_id = p_user and staff.approval_status = 'approved' and staff.privacy_consent_at is not null;
$$;

-- 'staff' = manager or the group's owner; 'leader' = active volunteer leader of the group.
create or replace function public.volunteer_group_access(p_group uuid, p_user uuid)
returns text
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select case
    when public.volunteer_staff_role(p_user) = 'manager' then 'staff'
    when public.volunteer_staff_role(p_user) is not null
      and exists (select 1 from public.volunteer_groups as g where g.id = p_group and g.owner_id = p_user) then 'staff'
    when exists (select 1 from public.volunteer_group_members as m
      join public.volunteer_profiles as v on v.user_id = m.volunteer_id and not v.suspended
      where m.group_id = p_group and m.volunteer_id = p_user and m.is_leader and m.status = 'active') then 'leader'
    end;
$$;

create or replace function public.volunteer_require_profile()
returns uuid
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if auth.uid() is null or not exists (select 1 from public.volunteer_profiles where user_id = auth.uid() and not suspended) then
    raise exception 'Volunteer registration required' using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;

create or replace function public.volunteer_register(p_name text, p_phone text, p_notice_version text)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if auth.uid() is null or p_notice_version is distinct from 'volunteer-privacy-2026-12-v1'
      or p_name is null or char_length(btrim(p_name)) not between 1 and 40 or p_name ~ '[[:cntrl:]]'
      or (nullif(btrim(p_phone), '') is not null and char_length(btrim(p_phone)) not between 6 and 20) then
    raise exception 'Invalid volunteer registration' using errcode = '22023';
  end if;
  insert into public.volunteer_profiles (user_id, display_name, phone, privacy_notice_version)
    values (auth.uid(), btrim(p_name), nullif(btrim(p_phone), ''), p_notice_version)
    on conflict (user_id) do update set display_name = excluded.display_name, phone = excluded.phone;
end;
$$;

-- Volunteers see the responsible staff nickname and leaders' display names only.
create or replace function public.volunteer_my_groups()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare me uuid := public.volunteer_require_profile();
begin
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', g.id, 'label', g.label, 'color', g.color,
      'owner', (select staff.nickname from public.admin_profiles as staff where staff.user_id = g.owner_id),
      'leaders', coalesce((select jsonb_agg(v.display_name order by v.display_name) from public.volunteer_group_members as l
        join public.volunteer_profiles as v on v.user_id = l.volunteer_id
        where l.group_id = g.id and l.is_leader and l.status = 'active'), '[]'::jsonb),
      'my_status', (select m.status from public.volunteer_group_members as m where m.group_id = g.id and m.volunteer_id = me),
      'is_leader', coalesce((select m.is_leader from public.volunteer_group_members as m where m.group_id = g.id and m.volunteer_id = me), false),
      -- Guidance and help contacts are only for people who already belong.
      'guidelines', case when exists (select 1 from public.volunteer_group_members as m
        where m.group_id = g.id and m.volunteer_id = me and m.status = 'active') then g.guidelines end,
      'help_contact', case when exists (select 1 from public.volunteer_group_members as m
        where m.group_id = g.id and m.volunteer_id = me and m.status = 'active') then g.help_contact end
    ) order by g.label) from public.volunteer_groups as g where g.enabled), '[]'::jsonb);
end;
$$;

create or replace function public.volunteer_join_group(p_group uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare me uuid := public.volunteer_require_profile();
begin
  if not exists (select 1 from public.volunteer_groups where id = p_group and enabled) then
    raise exception 'Unknown group' using errcode = '22023';
  end if;
  -- A removed volunteer stays removed until a manager re-adds them.
  insert into public.volunteer_group_members (group_id, volunteer_id) values (p_group, me)
    on conflict (group_id, volunteer_id) do nothing;
end;
$$;

create or replace function public.volunteer_my_slots()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare me uuid := public.volunteer_require_profile();
begin
  return coalesce((select jsonb_agg(jsonb_build_object(
      'slot_id', s.id, 'group', g.label, 'color', g.color, 'event', c.title, 'notes', s.notes,
      'starts_at', s.starts_at, 'ends_at', s.ends_at, 'needed', s.needed,
      'confirmed', (select count(*) from public.volunteer_assignments as a where a.slot_id = s.id and a.status = 'confirmed'),
      'owner', (select staff.nickname from public.admin_profiles as staff where staff.user_id = g.owner_id),
      'leaders', coalesce((select jsonb_agg(v.display_name order by v.display_name) from public.volunteer_group_members as l
        join public.volunteer_profiles as v on v.user_id = l.volunteer_id
        where l.group_id = g.id and l.is_leader and l.status = 'active'), '[]'::jsonb),
      'my_status', (select a.status from public.volunteer_assignments as a where a.slot_id = s.id and a.volunteer_id = me),
      'my_hours', (select a.hours from public.volunteer_assignments as a where a.slot_id = s.id and a.volunteer_id = me),
      'arrived_at', (select a.arrived_at from public.volunteer_assignments as a where a.slot_id = s.id and a.volunteer_id = me),
      'departed_at', (select a.departed_at from public.volunteer_assignments as a where a.slot_id = s.id and a.volunteer_id = me)
    ) order by s.starts_at)
    from public.volunteer_slots as s
    join public.volunteer_groups as g on g.id = s.group_id and g.enabled
    join public.site_content as c on c.id = s.content_id
    where s.enabled and s.ends_at > clock_timestamp() - interval '30 days'
      and exists (select 1 from public.volunteer_group_members as m
        where m.group_id = s.group_id and m.volunteer_id = me and m.status = 'active')), '[]'::jsonb);
end;
$$;

-- Shared by self sign-up and manager assignment. The slot row lock serialises
-- placements, so the confirmed count cannot be oversubscribed.
create or replace function public.volunteer_place(p_slot uuid, p_volunteer uuid, p_source text, p_actor uuid)
returns text
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare slot_row public.volunteer_slots%rowtype; slot_group uuid; taken integer; result text; previous text;
begin
  select group_id into slot_group from public.volunteer_slots where id = p_slot;
  perform 1 from public.volunteer_groups where id = slot_group and enabled for update;
  if not found then
    raise exception 'Slot is not open' using errcode = '22023';
  end if;
  select * into slot_row from public.volunteer_slots where id = p_slot and enabled for update;
  if not found or slot_row.ends_at <= clock_timestamp() then
    raise exception 'Slot is not open' using errcode = '22023';
  end if;
  if not exists (select 1 from public.volunteer_group_members as m
      join public.volunteer_profiles as v on v.user_id = m.volunteer_id and not v.suspended
      where m.group_id = slot_row.group_id and m.volunteer_id = p_volunteer and m.status = 'active') then
    raise exception 'Join the group first' using errcode = '22023';
  end if;
  select a.status into previous from public.volunteer_assignments as a where a.slot_id = p_slot and a.volunteer_id = p_volunteer;
  if previous = 'confirmed' then return previous; end if;
  select count(*) into taken from public.volunteer_assignments where slot_id = p_slot and status = 'confirmed';
  if p_source = 'assigned' then
    if taken >= slot_row.needed then raise exception 'Slot is full' using errcode = '22023'; end if;
    result := 'confirmed';
  elsif slot_row.auto_confirm then
    result := case when taken < slot_row.needed then 'confirmed' else 'waitlist' end;
  else
    result := 'pending';
  end if;
  insert into public.volunteer_assignments (slot_id, volunteer_id, status, source, changed_by)
    values (p_slot, p_volunteer, result, p_source, p_actor)
    on conflict (slot_id, volunteer_id) do update set status = excluded.status, source = excluded.source,
      hours = null, hours_source = null, arrived_at = null, departed_at = null,
      changed_by = excluded.changed_by, changed_at = clock_timestamp();
  return result;
end;
$$;

create or replace function public.volunteer_signup(p_slot uuid)
returns text
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare me uuid := public.volunteer_require_profile();
begin
  return public.volunteer_place(p_slot, me, 'self', me);
end;
$$;

-- Callers already hold the slot lock. Eligibility is checked under that lock,
-- as membership removal takes the same locks before changing membership.
create or replace function public.volunteer_promote_waiter(p_slot uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare next_up uuid;
begin
  select a.volunteer_id into next_up from public.volunteer_assignments as a
    join public.volunteer_slots as s on s.id = a.slot_id and s.enabled and s.ends_at > clock_timestamp()
    join public.volunteer_groups as g on g.id = s.group_id and g.enabled
    where a.slot_id = p_slot and exists (
      select 1 from public.volunteer_group_members as m
      join public.volunteer_profiles as v on v.user_id = m.volunteer_id and not v.suspended
      where m.group_id = s.group_id and m.volunteer_id = a.volunteer_id and m.status = 'active'
    ) and a.status = 'waitlist' order by a.changed_at limit 1;
  if next_up is not null and (select count(*) from public.volunteer_assignments where slot_id = p_slot and status = 'confirmed')
      < (select needed from public.volunteer_slots where id = p_slot) then
    update public.volunteer_assignments set status = 'confirmed', changed_at = clock_timestamp()
      where slot_id = p_slot and volunteer_id = next_up;
  end if;
end;
$$;

create or replace function public.volunteer_cancel_assignment(p_slot uuid, p_volunteer uuid, p_actor uuid, p_skip_closed boolean)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare slot_row public.volunteer_slots%rowtype; slot_group uuid; previous text;
begin
  select group_id into slot_group from public.volunteer_slots where id = p_slot;
  perform 1 from public.volunteer_groups where id = slot_group for update;
  select * into slot_row from public.volunteer_slots where id = p_slot for update;
  if not found or slot_row.ends_at <= clock_timestamp() then
    if p_skip_closed then return false; end if;
    raise exception 'Slot is not open' using errcode = '22023';
  end if;
  select status into previous from public.volunteer_assignments
    where slot_id = p_slot and volunteer_id = p_volunteer;
  if previous is null or previous = 'cancelled' then return false; end if;
  update public.volunteer_assignments set status = 'cancelled', hours = null, hours_source = null,
    changed_by = p_actor, changed_at = clock_timestamp()
    where slot_id = p_slot and volunteer_id = p_volunteer;
  if previous = 'confirmed' then perform public.volunteer_promote_waiter(p_slot); end if;
  return true;
end;
$$;

create or replace function public.volunteer_cancel(p_slot uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare me uuid := public.volunteer_require_profile();
begin
  if not public.volunteer_cancel_assignment(p_slot, me, me, false) then
    raise exception 'No active sign-up' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.volunteer_staff_role(uuid), public.volunteer_group_access(uuid, uuid),
  public.volunteer_require_profile(), public.volunteer_place(uuid, uuid, text, uuid),
  public.volunteer_promote_waiter(uuid), public.volunteer_cancel_assignment(uuid, uuid, uuid, boolean),
  public.volunteer_register(text, text, text), public.volunteer_my_groups(), public.volunteer_join_group(uuid),
  public.volunteer_my_slots(), public.volunteer_signup(uuid), public.volunteer_cancel(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.volunteer_register(text, text, text), public.volunteer_my_groups(),
  public.volunteer_join_group(uuid), public.volunteer_my_slots(), public.volunteer_signup(uuid),
  public.volunteer_cancel(uuid) to authenticated;

commit;
