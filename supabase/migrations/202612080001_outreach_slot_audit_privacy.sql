-- Restrict direct public reads to schedule data; updated_by remains private audit metadata.
begin;

revoke select on table public.outreach_slot_changes from anon, authenticated;
grant select (
  slot_date, start_time, end_time, place_label, is_cancelled,
  new_start_time, new_end_time, note, updated_at
) on table public.outreach_slot_changes to anon, authenticated;

create or replace function public.touch_outreach_slot_change_audit()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end;
$$;

revoke all on function public.touch_outreach_slot_change_audit() from public, anon, authenticated;
drop trigger if exists outreach_slot_changes_touch_audit on public.outreach_slot_changes;
create trigger outreach_slot_changes_touch_audit
before update on public.outreach_slot_changes
for each row execute function public.touch_outreach_slot_change_audit();

commit;
