begin;

-- Manager-side volunteer RPCs. Access is decided per group by
-- volunteer_group_access: 'staff' (event managers and the group's owner) or
-- 'leader' (volunteer leaders, limited to their own group).

create or replace function public.volunteer_board()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  return jsonb_build_object(
    'is_manager', public.volunteer_staff_role(me) = 'manager',
    'groups', coalesce((select jsonb_agg(jsonb_build_object(
      'id', g.id, 'label', g.label, 'color', g.color, 'enabled', g.enabled, 'owner_id', g.owner_id,
      'guidelines', g.guidelines, 'help_contact', g.help_contact,
      'owner', (select staff.nickname from public.admin_profiles as staff where staff.user_id = g.owner_id),
      'access', public.volunteer_group_access(g.id, me),
      'members', coalesce((select jsonb_agg(jsonb_build_object('volunteer_id', m.volunteer_id, 'name', v.display_name,
        'phone', v.phone, 'status', m.status, 'is_leader', m.is_leader) order by v.display_name)
        from public.volunteer_group_members as m join public.volunteer_profiles as v on v.user_id = m.volunteer_id
        where m.group_id = g.id and m.status <> 'removed'), '[]'::jsonb),
      'slots', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'event', c.title, 'content_id', s.content_id,
        'starts_at', s.starts_at, 'ends_at', s.ends_at, 'needed', s.needed, 'auto_confirm', s.auto_confirm, 'notes', s.notes,
        'assignments', coalesce((select jsonb_agg(jsonb_build_object('volunteer_id', a.volunteer_id, 'name', v.display_name,
          'status', a.status, 'source', a.source, 'hours', a.hours,
          'arrived_at', a.arrived_at, 'departed_at', a.departed_at) order by a.changed_at)
          from public.volunteer_assignments as a join public.volunteer_profiles as v on v.user_id = a.volunteer_id
          where a.slot_id = s.id and a.status <> 'cancelled'), '[]'::jsonb)
      ) order by s.starts_at)
        from public.volunteer_slots as s join public.site_content as c on c.id = s.content_id
        where s.group_id = g.id and s.enabled and s.ends_at > clock_timestamp() - interval '30 days'), '[]'::jsonb)
    ) order by g.label) from public.volunteer_groups as g
      where public.volunteer_group_access(g.id, me) is not null), '[]'::jsonb));
end;
$$;

create or replace function public.volunteer_staff_options()
returns table (user_id uuid, nickname text)
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if public.volunteer_staff_role(auth.uid()) is distinct from 'manager' then
    raise exception 'Manager required' using errcode = '42501';
  end if;
  return query select staff.user_id, staff.nickname from public.admin_profiles as staff
    where staff.approval_status = 'approved' and staff.privacy_consent_at is not null order by staff.nickname;
end;
$$;

create or replace function public.volunteer_save_group(
  p_id uuid, p_label text, p_color text, p_owner uuid, p_guidelines text, p_help text, p_enabled boolean
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare result uuid;
begin
  if public.volunteer_staff_role(auth.uid()) is distinct from 'manager' then
    raise exception 'Manager required' using errcode = '42501';
  end if;
  if public.volunteer_staff_role(p_owner) is null then
    raise exception 'Owner must be approved staff' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.volunteer_groups (label, color, owner_id, guidelines, help_contact, enabled)
      values (p_label, p_color, p_owner, coalesce(p_guidelines, ''), coalesce(p_help, ''), coalesce(p_enabled, true))
      returning id into result;
  else
    update public.volunteer_groups set label = p_label, color = p_color, owner_id = p_owner,
      guidelines = coalesce(p_guidelines, ''), help_contact = coalesce(p_help, ''), enabled = coalesce(p_enabled, true)
      where id = p_id returning id into result;
    if result is null then raise exception 'Unknown group' using errcode = 'P0002'; end if;
  end if;
  return result;
end;
$$;

create or replace function public.volunteer_save_slot(
  p_id uuid, p_group uuid, p_content uuid, p_starts timestamptz, p_ends timestamptz,
  p_needed integer, p_auto boolean, p_notes text, p_enabled boolean
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare result uuid;
begin
  if public.volunteer_group_access(p_group, auth.uid()) is distinct from 'staff' then
    raise exception 'Group staff required' using errcode = '42501';
  end if;
  perform 1 from public.volunteer_groups where id = p_group for update;
  if public.volunteer_group_access(p_group, auth.uid()) is distinct from 'staff' then
    raise exception 'Group staff required' using errcode = '42501';
  end if;
  if p_id is null then
    insert into public.volunteer_slots (group_id, content_id, starts_at, ends_at, needed, auto_confirm, notes, enabled)
      values (p_group, p_content, p_starts, p_ends, p_needed, coalesce(p_auto, true), coalesce(p_notes, ''), coalesce(p_enabled, true))
      returning id into result;
  else
    -- Slots cannot move between groups, which would leave members unauthorised.
    update public.volunteer_slots set content_id = p_content, starts_at = p_starts, ends_at = p_ends, needed = p_needed,
      auto_confirm = coalesce(p_auto, true), notes = coalesce(p_notes, ''), enabled = coalesce(p_enabled, true)
      where id = p_id and group_id = p_group returning id into result;
    if result is null then raise exception 'Unknown slot' using errcode = 'P0002'; end if;
  end if;
  return result;
end;
$$;

create or replace function public.volunteer_set_member(p_group uuid, p_volunteer uuid, p_status text, p_leader boolean)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare access text := public.volunteer_group_access(p_group, auth.uid()); slot_id uuid;
begin
  if access is null then raise exception 'Group manager required' using errcode = '42501'; end if;
  if p_status is null or p_status not in ('active', 'removed') then
    raise exception 'Invalid status' using errcode = '22023';
  end if;
  -- Only staff appoint leaders, so a leader cannot hand out their own authority.
  if coalesce(p_leader, false) and (access <> 'staff' or p_status <> 'active') then
    raise exception 'Staff must appoint leaders' using errcode = '42501';
  end if;
  if access = 'leader' and (p_volunteer = auth.uid() or exists (select 1 from public.volunteer_group_members
      where group_id = p_group and volunteer_id = p_volunteer and is_leader)) then
    raise exception 'Leaders cannot change leaders' using errcode = '42501';
  end if;
  if not exists (select 1 from public.volunteer_profiles where user_id = p_volunteer and not suspended) then
    raise exception 'Unknown volunteer' using errcode = '22023';
  end if;
  if p_status = 'removed' then
    -- Prevent new slots appearing while taking all open slot locks in a stable
    -- order. Placements and cancellations also lock the slot first.
    perform 1 from public.volunteer_groups where id = p_group for update;
    perform 1 from public.volunteer_slots
      where group_id = p_group and ends_at > clock_timestamp() order by id for update;
    access := public.volunteer_group_access(p_group, auth.uid());
    if access is null or (access = 'leader' and (p_volunteer = auth.uid() or exists (
      select 1 from public.volunteer_group_members
      where group_id = p_group and volunteer_id = p_volunteer and is_leader
    ))) then
      raise exception 'Group manager required' using errcode = '42501';
    end if;
  end if;
  insert into public.volunteer_group_members (group_id, volunteer_id, status, is_leader)
    values (p_group, p_volunteer, p_status, coalesce(p_leader, false) and p_status = 'active')
    on conflict (group_id, volunteer_id) do update set status = excluded.status,
      is_leader = case when access = 'staff' then excluded.is_leader and excluded.status = 'active'
        else public.volunteer_group_members.is_leader and excluded.status = 'active' end;
  if p_status = 'removed' then
    for slot_id in select s.id from public.volunteer_slots as s
      join public.volunteer_assignments as a on a.slot_id = s.id and a.volunteer_id = p_volunteer
      where s.group_id = p_group and s.ends_at > clock_timestamp() and a.status <> 'cancelled'
      order by s.id
    loop
      perform public.volunteer_cancel_assignment(slot_id, p_volunteer, auth.uid(), true);
    end loop;
  end if;
end;
$$;

create or replace function public.volunteer_assign(p_slot uuid, p_volunteer uuid, p_status text)
returns text
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare slot_group uuid;
begin
  select s.group_id into slot_group from public.volunteer_slots as s where s.id = p_slot;
  if slot_group is null or public.volunteer_group_access(slot_group, auth.uid()) is null then
    raise exception 'Group manager required' using errcode = '42501';
  end if;
  perform 1 from public.volunteer_groups where id = slot_group for update;
  if public.volunteer_group_access(slot_group, auth.uid()) is null then
    raise exception 'Group manager required' using errcode = '42501';
  end if;
  if p_status = 'confirmed' then
    return public.volunteer_place(p_slot, p_volunteer, 'assigned', auth.uid());
  elsif p_status = 'cancelled' then
    perform public.volunteer_cancel_assignment(p_slot, p_volunteer, auth.uid(), false);
    return 'cancelled';
  end if;
  raise exception 'Invalid status' using errcode = '22023';
end;
$$;

create or replace function public.volunteer_record_hours(p_slot uuid, p_volunteer uuid, p_hours numeric)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare slot_row public.volunteer_slots%rowtype; slot_group uuid;
begin
  select group_id into slot_group from public.volunteer_slots where id = p_slot;
  if slot_group is null or public.volunteer_group_access(slot_group, auth.uid()) is null then
    raise exception 'Group manager required' using errcode = '42501';
  end if;
  perform 1 from public.volunteer_groups where id = slot_group for update;
  select * into slot_row from public.volunteer_slots where id = p_slot for update;
  if not found or public.volunteer_group_access(slot_row.group_id, auth.uid()) is null then
    raise exception 'Group manager required' using errcode = '42501';
  end if;
  if slot_row.starts_at > clock_timestamp() then
    raise exception 'Slot has not started' using errcode = '22023';
  end if;
  if p_hours is null or p_hours not between 0 and 24 then
    raise exception 'Invalid hours' using errcode = '22023';
  end if;
  update public.volunteer_assignments set hours = p_hours, hours_source = 'manual', changed_by = auth.uid(), changed_at = clock_timestamp()
    where slot_id = p_slot and volunteer_id = p_volunteer and status = 'confirmed';
  if not found then raise exception 'Not a confirmed volunteer' using errcode = '22023'; end if;
end;
$$;

revoke all on function public.volunteer_board(), public.volunteer_staff_options(),
  public.volunteer_save_group(uuid, text, text, uuid, text, text, boolean),
  public.volunteer_save_slot(uuid, uuid, uuid, timestamptz, timestamptz, integer, boolean, text, boolean),
  public.volunteer_set_member(uuid, uuid, text, boolean), public.volunteer_assign(uuid, uuid, text),
  public.volunteer_record_hours(uuid, uuid, numeric) from public, anon, authenticated, service_role;
grant execute on function public.volunteer_board(), public.volunteer_staff_options(),
  public.volunteer_save_group(uuid, text, text, uuid, text, text, boolean),
  public.volunteer_save_slot(uuid, uuid, uuid, timestamptz, timestamptz, integer, boolean, text, boolean),
  public.volunteer_set_member(uuid, uuid, text, boolean), public.volunteer_assign(uuid, uuid, text),
  public.volunteer_record_hours(uuid, uuid, numeric) to authenticated;

commit;
