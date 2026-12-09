-- Per-occurrence changes for recurring events. `fields` holds only the values that differ from the series.
create table if not exists public.site_content_occurrences (
  series_id uuid not null references public.site_content(id) on delete cascade,
  occurrence_date date not null,
  is_cancelled boolean not null default false,
  fields jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  primary key (series_id, occurrence_date),
  constraint site_content_occurrences_fields_check check (
    jsonb_typeof(fields) = 'object'
    and (fields - array[
      'title', 'category', 'summary', 'body', 'body_format', 'url', 'discussion_urls',
      'location', 'location_latitude', 'location_longitude',
      'is_all_day', 'event_start', 'event_end', 'event_start_at', 'event_end_at'
    ]) = '{}'::jsonb
  )
);

alter table public.site_content_occurrences enable row level security;
revoke all on table public.site_content_occurrences from anon, authenticated;
grant select (series_id, occurrence_date, is_cancelled, fields)
on table public.site_content_occurrences to anon, authenticated;
grant select (updated_at)
on table public.site_content_occurrences to authenticated;
grant insert, update, delete on table public.site_content_occurrences to authenticated;

drop policy if exists "Anyone can view published event occurrences" on public.site_content_occurrences;
create policy "Anyone can view published event occurrences"
on public.site_content_occurrences
for select
to anon, authenticated
using (exists (
  select 1 from public.site_content
  where site_content.id = site_content_occurrences.series_id and site_content.is_published
));

drop policy if exists "Authorized staff can manage event occurrences" on public.site_content_occurrences;
create policy "Authorized staff can manage event occurrences"
on public.site_content_occurrences
for all
to authenticated
using (public.has_admin_permission('site_content.manage'))
with check (public.has_admin_permission('site_content.manage'));

-- Ends the series the day before `p_from` and starts a new series there with `p_changes` applied.
-- Occurrence changes from `p_from` onward move to the new series, except the edited occurrence itself.
create or replace function public.split_event_series(p_series_id uuid, p_from date, p_changes jsonb)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  base public.site_content;
  merged public.site_content;
begin
  select * into base from public.site_content where id = p_series_id for update;
  if not found or base.content_type <> 'event' or base.recurrence_frequency is null then
    raise exception 'Series not found';
  end if;
  if p_from <= base.event_start then
    raise exception 'Use the series editor for the first occurrence';
  end if;

  merged := jsonb_populate_record(base, p_changes);
  merged.id := gen_random_uuid();
  merged.event_start := p_from;
  merged.created_at := now();
  merged.updated_at := now();

  update public.site_content set recurrence_until = p_from - 1, updated_at = now() where id = base.id;
  insert into public.site_content select merged.*;
  delete from public.site_content_occurrences where series_id = base.id and occurrence_date = p_from;
  update public.site_content_occurrences set series_id = merged.id
  where series_id = base.id and occurrence_date > p_from;
  return merged.id;
end;
$$;

revoke all on function public.split_event_series(uuid, date, jsonb) from public, anon;
grant execute on function public.split_event_series(uuid, date, jsonb) to authenticated;
