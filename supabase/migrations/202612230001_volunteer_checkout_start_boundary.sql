begin;

-- Preserve the one-hour early check-in window, but never allow a volunteer
-- to close their attendance record before the scheduled shift has started.
-- This server-side guard also protects direct RPC callers.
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
  if clock_timestamp() < slot_row.starts_at then
    raise exception 'Check-out is not open' using errcode = '22023';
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

commit;
