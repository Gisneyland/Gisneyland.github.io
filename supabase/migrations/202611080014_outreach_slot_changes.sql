-- Public changes to planned outreach screening slots, e.g. a cancellation for bad weather.
-- A slot is identified by its originally planned date, times and place; the columns hold nothing about screeners.
create table if not exists public.outreach_slot_changes (
  slot_date date not null,
  start_time time not null,
  end_time time not null,
  place_label text not null check (char_length(place_label) between 1 and 200),
  is_cancelled boolean not null default false,
  new_start_time time,
  new_end_time time,
  note text check (note is null or char_length(note) <= 200),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  primary key (slot_date, start_time, end_time, place_label),
  constraint outreach_slot_changes_time_check check (
    (new_start_time is null and new_end_time is null)
    or (new_start_time is not null and new_end_time is not null and new_start_time < new_end_time)
  )
);

alter table public.outreach_slot_changes enable row level security;
revoke all on table public.outreach_slot_changes from anon, authenticated;
grant select (
  slot_date, start_time, end_time, place_label, is_cancelled,
  new_start_time, new_end_time, note, updated_at
)
on table public.outreach_slot_changes to anon, authenticated;
grant insert, update, delete on table public.outreach_slot_changes to authenticated;

drop policy if exists "Anyone can view outreach slot changes" on public.outreach_slot_changes;
create policy "Anyone can view outreach slot changes"
on public.outreach_slot_changes
for select
to anon, authenticated
using (true);

drop policy if exists "Authorized staff can manage outreach slot changes" on public.outreach_slot_changes;
create policy "Authorized staff can manage outreach slot changes"
on public.outreach_slot_changes
for all
to authenticated
using (public.has_admin_permission('site_content.manage'))
with check (public.has_admin_permission('site_content.manage'));
