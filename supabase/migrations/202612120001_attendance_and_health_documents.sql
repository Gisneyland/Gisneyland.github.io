-- Electronic event check-in, deletion approval and health bureau document templates/signatures.
-- Paper and manual processes remain valid alternatives; nothing here changes existing tables' data.

create table if not exists public.event_attendance_sessions (
  id uuid primary key default gen_random_uuid(),
  series_id uuid not null references public.site_content(id) on delete restrict,
  occurrence_date date not null,
  entry_token uuid not null unique default gen_random_uuid(),
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  schedule_snapshot jsonb not null,
  is_valid boolean not null default true,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (series_id, occurrence_date),
  check (closes_at > opens_at)
);

create table if not exists public.event_attendance_records (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.event_attendance_sessions(id) on delete restrict,
  request_id uuid not null unique,
  attendee_name text not null check (length(btrim(attendee_name)) between 1 and 80),
  organization text check (organization is null or length(organization) <= 120),
  signature text check (signature is null or length(signature) <= 200000),
  checked_in_at timestamptz not null default now(),
  retain_until date not null default ((now() at time zone 'Asia/Taipei')::date + interval '3 years')::date
);
create index if not exists event_attendance_records_session_idx on public.event_attendance_records (session_id);

create table if not exists public.attendance_deletion_requests (
  id uuid primary key default gen_random_uuid(),
  record_ids uuid[] not null check (cardinality(record_ids) between 1 and 500),
  reason text not null check (length(btrim(reason)) between 1 and 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  requested_at timestamptz not null default now(),
  decided_by uuid references auth.users(id) on delete restrict,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 500),
  check (decided_by is null or decided_by <> requested_by),
  check ((status = 'pending') = (decided_by is null))
);

-- Audit rows keep counts only, never attendee data.
create table if not exists public.attendance_audit (
  id bigint generated always as identity primary key,
  action text not null,
  session_id uuid,
  request_id uuid,
  record_count integer not null default 0,
  actor uuid default auth.uid(),
  created_at timestamptz not null default now()
);

create table if not exists public.health_document_templates (
  id uuid primary key default gen_random_uuid(),
  authority text not null check (length(btrim(authority)) between 1 and 80),
  name text not null check (length(btrim(name)) between 1 and 120),
  version integer not null check (version > 0),
  effective_from date not null,
  is_disabled boolean not null default false,
  -- [{key, label, type: text|date|textarea, required, prefill: null|event_title|event_date|event_location}]
  fields jsonb not null check (jsonb_typeof(fields) = 'array' and jsonb_array_length(fields) between 1 and 60),
  -- Per-authority print layout: {orientation: portrait|landscape, columns: 1|2, header, footer, signature_position: left|center|right}
  layout jsonb not null default '{}'::jsonb check (
    jsonb_typeof(layout) = 'object'
    and (layout - array['orientation', 'columns', 'header', 'footer', 'signature_position']) = '{}'::jsonb
    and coalesce(layout ->> 'orientation', 'portrait') in ('portrait', 'landscape')
    and coalesce(layout ->> 'columns', '1') in ('1', '2')
    and coalesce(layout ->> 'signature_position', 'left') in ('left', 'center', 'right')
    and length(coalesce(layout ->> 'header', '')) <= 200
    and length(coalesce(layout ->> 'footer', '')) <= 200
  ),
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (authority, name, version)
);

create table if not exists public.health_signed_documents (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.health_document_templates(id) on delete restrict,
  template_snapshot jsonb not null,
  event_id uuid references public.site_content(id) on delete set null,
  field_values jsonb not null check (jsonb_typeof(field_values) = 'object'),
  signature text check (signature is null or length(signature) <= 200000),
  signing_method text not null check (signing_method in ('electronic', 'paper_scan')),
  signed_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  signed_at timestamptz not null default now()
);

-- Blank forms are private; files are immutable once uploaded so signed documents keep valid references.
create table if not exists public.health_template_files (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.health_document_templates(id) on delete restrict,
  kind text not null check (kind = 'form'),
  storage_path text not null unique,
  original_name text not null check (length(original_name) between 1 and 200),
  mime_type text not null,
  size_bytes integer not null check (size_bytes between 1 and 5242880),
  uploaded_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (storage_path like 'forms/' || template_id::text || '/%')
);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('health-document-files', 'health-document-files', false, 5242880,
  array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

alter table public.health_template_files enable row level security;
revoke all on table public.health_template_files from anon, authenticated;
grant select on public.health_template_files to authenticated;
grant insert (template_id, kind, storage_path, original_name, mime_type, size_bytes) on public.health_template_files to authenticated;

create policy "Read template files" on public.health_template_files
  for select to authenticated using (
    (select public.has_admin_permission('site_content.manage')));
create policy "Administrators add template files" on public.health_template_files
  for insert to authenticated with check ((select public.has_admin_permission('staff.manage')));

drop policy if exists "Read health document files" on storage.objects;
create policy "Read health document files" on storage.objects
  for select to authenticated using (
    bucket_id = 'health-document-files'
    and ((name like 'forms/%' and (select public.has_admin_permission('site_content.manage')))
      or (name like 'stamps/' || (select auth.uid())::text || '/%')
      or (name like 'stamps/%' and (select public.has_admin_permission('staff.manage')))));
drop policy if exists "Administrators upload health document files" on storage.objects;
create policy "Administrators upload health document files" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'health-document-files'
    and (name like 'forms/%' or name like 'stamps/%')
    and (select public.has_admin_permission('staff.manage')));

alter table public.event_attendance_sessions enable row level security;
alter table public.event_attendance_records enable row level security;
alter table public.attendance_deletion_requests enable row level security;
alter table public.attendance_audit enable row level security;
alter table public.health_document_templates enable row level security;
alter table public.health_signed_documents enable row level security;

revoke all on table public.event_attendance_sessions, public.event_attendance_records,
  public.attendance_deletion_requests, public.attendance_audit,
  public.health_document_templates, public.health_signed_documents from anon, authenticated;

grant select on public.event_attendance_sessions, public.event_attendance_records,
  public.attendance_deletion_requests, public.health_document_templates,
  public.health_signed_documents to authenticated;
grant select on public.attendance_audit to authenticated;
grant insert (authority, name, version, effective_from, fields, layout) on public.health_document_templates to authenticated;
grant update (is_disabled) on public.health_document_templates to authenticated;

create policy "Content staff read attendance sessions" on public.event_attendance_sessions
  for select to authenticated using ((select public.has_admin_permission('site_content.manage')));
create policy "Content staff read attendance records" on public.event_attendance_records
  for select to authenticated using ((select public.has_admin_permission('site_content.manage')));
create policy "Content staff read deletion requests" on public.attendance_deletion_requests
  for select to authenticated using ((select public.has_admin_permission('site_content.manage')));
create policy "Administrators read attendance audit" on public.attendance_audit
  for select to authenticated using ((select public.has_admin_permission('staff.manage')));
create policy "Content staff read document templates" on public.health_document_templates
  for select to authenticated using ((select public.has_admin_permission('site_content.manage')));
create policy "Administrators add document templates" on public.health_document_templates
  for insert to authenticated with check ((select public.has_admin_permission('staff.manage')));
create policy "Administrators disable document templates" on public.health_document_templates
  for update to authenticated
  using ((select public.has_admin_permission('staff.manage')))
  with check ((select public.has_admin_permission('staff.manage')));
create policy "Content staff read signed documents" on public.health_signed_documents
  for select to authenticated using ((select public.has_admin_permission('site_content.manage')));

create or replace function public.event_occurrence_is_open(p_series_id uuid, p_date date)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.site_content
    where id = p_series_id and content_type = 'event' and is_published
      and event_start is not null and p_date >= event_start
      and (
        p_date = event_start
        or (
          recurrence_frequency is not null
          and (recurrence_until is null or p_date <= recurrence_until)
          and (
            (recurrence_frequency = 'weekly' and extract(dow from p_date)::smallint = any(recurrence_weekdays))
            or (recurrence_frequency = 'monthly'
              and extract(dow from p_date)::smallint = recurrence_weekday
              and (case when recurrence_ordinal = -1
                then extract(month from p_date + 7) <> extract(month from p_date)
                else ((extract(day from p_date)::integer - 1) / 7 + 1) = recurrence_ordinal end))
          )
        )
      )
  ) and not exists (
    select 1 from public.site_content_occurrences
    where series_id = p_series_id and occurrence_date = p_date and is_cancelled
  );
$$;
revoke all on function public.event_occurrence_is_open(uuid, date) from public, anon, authenticated;

-- A session is keyed by the original occurrence date, even if an override moves it.
-- Compare effective scheduling fields rather than unrelated title or location changes.
create or replace function public.attendance_schedule_snapshot(p_series_id uuid, p_date date)
returns jsonb
language sql
stable
security definer
set search_path = public
set timezone = 'UTC'
as $$
  select jsonb_build_object(
    'event_start', p_date,
    'event_end', c.event_end + (p_date - c.event_start),
    'event_start_at', c.event_start_at + (p_date - c.event_start) * interval '1 day',
    'event_end_at', c.event_end_at + (p_date - c.event_start) * interval '1 day',
    'is_all_day', c.is_all_day
  ) || coalesce((select coalesce((select jsonb_object_agg(k, v) from jsonb_each(o.fields) as f(k, v)
      where k = any(array['event_start', 'event_end', 'event_start_at', 'event_end_at', 'is_all_day'])), '{}'::jsonb)
                 from public.site_content_occurrences o
                 where o.series_id = c.id and o.occurrence_date = p_date
                   and c.recurrence_frequency is not null), '{}'::jsonb)
  from public.site_content c where c.id = p_series_id;
$$;
revoke all on function public.attendance_schedule_snapshot(uuid, date) from public, anon, authenticated;

create or replace function public.invalidate_stale_attendance_sessions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_table_name = 'site_content' then
    update public.event_attendance_sessions s set is_valid = false
    where s.series_id = new.id and s.is_valid
      and (not public.event_occurrence_is_open(s.series_id, s.occurrence_date)
        or s.schedule_snapshot is distinct from public.attendance_schedule_snapshot(s.series_id, s.occurrence_date));
  else
    update public.event_attendance_sessions s set is_valid = false
    where s.is_valid
      and ((tg_op <> 'INSERT' and s.series_id = old.series_id and s.occurrence_date = old.occurrence_date)
        or (tg_op <> 'DELETE' and s.series_id = new.series_id and s.occurrence_date = new.occurrence_date))
      and (not public.event_occurrence_is_open(s.series_id, s.occurrence_date)
        or s.schedule_snapshot is distinct from public.attendance_schedule_snapshot(s.series_id, s.occurrence_date));
  end if;
  return null;
end;
$$;
revoke all on function public.invalidate_stale_attendance_sessions() from public, anon, authenticated;

-- Serialize occurrence edits with opening and submitting sessions for the same series.
create or replace function public.lock_attendance_series_for_occurrence()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1 from public.site_content
  where id in (case when tg_op <> 'INSERT' then old.series_id end,
               case when tg_op <> 'DELETE' then new.series_id end)
  order by id for update;
  return coalesce(new, old);
end;
$$;
revoke all on function public.lock_attendance_series_for_occurrence() from public, anon, authenticated;
create trigger attendance_schedule_occurrence_lock
  before insert or update or delete on public.site_content_occurrences
  for each row execute function public.lock_attendance_series_for_occurrence();
create trigger attendance_schedule_content_changed
  after update of content_type, is_published, event_start, event_end, event_start_at, event_end_at, is_all_day,
    recurrence_frequency, recurrence_weekdays, recurrence_ordinal, recurrence_weekday, recurrence_until
  on public.site_content for each row execute function public.invalidate_stale_attendance_sessions();
create trigger attendance_schedule_occurrence_changed
  after insert or update or delete on public.site_content_occurrences
  for each row execute function public.invalidate_stale_attendance_sessions();

create or replace function public.open_attendance_session(p_series_id uuid, p_date date, p_opens_at timestamptz, p_closes_at timestamptz)
returns table (session_id uuid, entry_token uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.has_admin_permission('site_content.manage') then
    raise exception 'Content management permission required' using errcode = '42501';
  end if;
  perform 1 from public.site_content where id = p_series_id for share;
  if p_date is null or p_opens_at is null or p_closes_at is null
    or p_closes_at <= p_opens_at or not public.event_occurrence_is_open(p_series_id, p_date) then
    raise exception 'Event occurrence is not available for check-in' using errcode = '22023';
  end if;
  return query
  insert into public.event_attendance_sessions as s (series_id, occurrence_date, opens_at, closes_at, schedule_snapshot)
  values (p_series_id, p_date, p_opens_at, p_closes_at, public.attendance_schedule_snapshot(p_series_id, p_date))
  on conflict (series_id, occurrence_date)
  do update set opens_at = excluded.opens_at, closes_at = excluded.closes_at,
    schedule_snapshot = excluded.schedule_snapshot, is_valid = true
  returning s.id, s.entry_token;
end;
$$;

-- Public entry: reveals only the event title, date and whether the window is open.
create or replace function public.get_attendance_entry(p_token uuid)
returns table (title text, occurrence_date date, is_open boolean)
language sql
stable
security definer
set search_path = public
as $$
  select c.title, s.occurrence_date,
    s.is_valid and now() between s.opens_at and s.closes_at
      and public.event_occurrence_is_open(s.series_id, s.occurrence_date)
      and s.schedule_snapshot = public.attendance_schedule_snapshot(s.series_id, s.occurrence_date)
  from public.event_attendance_sessions s
  join public.site_content c on c.id = s.series_id
  where s.entry_token = p_token;
$$;

create or replace function public.submit_event_attendance(
  p_token uuid, p_name text, p_organization text, p_signature text, p_request_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.event_attendance_sessions;
  locked_series uuid;
begin
  select * into target from public.event_attendance_sessions where entry_token = p_token;
  while found loop
    locked_series := target.series_id;
    perform 1 from public.site_content where id = locked_series for share;
    select * into target from public.event_attendance_sessions where entry_token = p_token;
    exit when not found or target.series_id = locked_series;
  end loop;
  if not found or not target.is_valid or now() not between target.opens_at and target.closes_at
    or not public.event_occurrence_is_open(target.series_id, target.occurrence_date)
    or target.schedule_snapshot is distinct from public.attendance_schedule_snapshot(target.series_id, target.occurrence_date) then
    raise exception 'Check-in is closed' using errcode = '22023';
  end if;
  -- Serialize per session so the limits below cannot be raced.
  perform pg_advisory_xact_lock(hashtextextended(target.id::text, 0));
  if exists (select 1 from public.event_attendance_records where request_id = p_request_id) then
    return;
  end if;
  -- One check-in per person per session, and at most 20 per minute per session.
  if exists (
    select 1 from public.event_attendance_records r
    where r.session_id = target.id
      and lower(btrim(r.attendee_name)) = lower(btrim(p_name))
      and coalesce(lower(btrim(r.organization)), '') = coalesce(lower(btrim(p_organization)), '')
  ) then
    raise exception 'Already checked in' using errcode = '23505';
  end if;
  if (select count(*) from public.event_attendance_records
      where session_id = target.id and checked_in_at > now() - interval '1 minute') >= 20 then
    raise exception 'Too many check-ins, retry shortly' using errcode = '53400';
  end if;
  insert into public.event_attendance_records (session_id, request_id, attendee_name, organization, signature)
  values (target.id, p_request_id, btrim(p_name), nullif(btrim(coalesce(p_organization, '')), ''), nullif(p_signature, ''))
  on conflict (request_id) do nothing;
end;
$$;

create or replace function public.request_attendance_deletion(p_record_ids uuid[], p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  request_id uuid;
begin
  if not public.has_admin_permission('site_content.manage') then
    raise exception 'Content management permission required' using errcode = '42501';
  end if;
  if (select count(*) from public.event_attendance_records where id = any(p_record_ids))
    <> cardinality(array(select distinct unnest(p_record_ids))) then
    raise exception 'Unknown attendance record' using errcode = '22023';
  end if;
  insert into public.attendance_deletion_requests (record_ids, reason)
  values (array(select distinct unnest(p_record_ids)), p_reason)
  returning id into request_id;
  insert into public.attendance_audit (action, request_id, record_count)
  values ('deletion_requested', request_id, cardinality(p_record_ids));
  return request_id;
end;
$$;

-- The approver must be an administrator other than the requester; approval deletes the records.
create or replace function public.decide_attendance_deletion(p_request_id uuid, p_approve boolean, p_note text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  target public.attendance_deletion_requests;
  removed integer := 0;
begin
  if not public.has_admin_permission('staff.manage') then
    raise exception 'Administrator permission required' using errcode = '42501';
  end if;
  select * into target from public.attendance_deletion_requests where id = p_request_id for update;
  if not found or target.status <> 'pending' then
    raise exception 'Request is not pending' using errcode = '22023';
  end if;
  if target.requested_by = auth.uid() then
    raise exception 'Requester cannot approve their own request' using errcode = '42501';
  end if;
  if p_approve then
    delete from public.event_attendance_records where id = any(target.record_ids);
    get diagnostics removed = row_count;
  end if;
  update public.attendance_deletion_requests
  set status = case when p_approve then 'approved' else 'rejected' end,
      decided_by = auth.uid(), decided_at = now(), decision_note = p_note
  where id = p_request_id;
  insert into public.attendance_audit (action, request_id, record_count)
  values (case when p_approve then 'deletion_approved' else 'deletion_rejected' end, p_request_id, removed);
  return removed;
end;
$$;

-- Freezes the template into the document so later versions never rewrite it.
create or replace function public.sign_health_document(
  p_template_id uuid, p_event_id uuid, p_values jsonb, p_signature text, p_method text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  template public.health_document_templates;
  field jsonb;
  document_id uuid;
begin
  if not public.has_admin_permission('site_content.manage') then
    raise exception 'Content management permission required' using errcode = '42501';
  end if;
  select * into template from public.health_document_templates where id = p_template_id;
  if not found or template.is_disabled or template.effective_from > (now() at time zone 'Asia/Taipei')::date then
    raise exception 'Template is not available' using errcode = '22023';
  end if;
  if jsonb_typeof(p_values) <> 'object' then
    raise exception 'Invalid values' using errcode = '22023';
  end if;
  for field in select * from jsonb_array_elements(template.fields) loop
    if coalesce((field ->> 'required')::boolean, false)
      and length(btrim(coalesce(p_values ->> (field ->> 'key'), ''))) = 0 then
      raise exception 'Missing required field %', field ->> 'key' using errcode = '22023';
    end if;
  end loop;
  p_values := p_values - array(select k from jsonb_object_keys(p_values) k
    where not exists (select 1 from jsonb_array_elements(template.fields) f where f ->> 'key' = k));
  insert into public.health_signed_documents (template_id, template_snapshot, event_id, field_values, signature, signing_method)
  values (template.id, to_jsonb(template) - 'created_by' || jsonb_build_object('files', (
      select coalesce(jsonb_agg(jsonb_build_object('kind', f.kind, 'path', f.storage_path, 'name', f.original_name)), '[]'::jsonb)
      from public.health_template_files f where f.template_id = template.id)), p_event_id, p_values, nullif(p_signature, ''), p_method)
  returning id into document_id;
  return document_id;
end;
$$;

-- Recreated from 202611080013 so attendance sessions follow their occurrences into the new series.
create or replace function public.split_event_series(p_series_id uuid, p_from date, p_changes jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  base public.site_content;
  merged public.site_content;
begin
  if not public.has_admin_permission('site_content.manage') then
    raise exception 'Content management permission required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_changes) is distinct from 'object'
    or (p_changes - array['title', 'category', 'summary', 'body', 'body_format', 'url', 'discussion_urls',
      'location', 'location_latitude', 'location_longitude', 'is_all_day',
      'event_start', 'event_end', 'event_start_at', 'event_end_at']) <> '{}'::jsonb then
    raise exception 'Invalid series changes' using errcode = '22023';
  end if;
  select * into base from public.site_content where id = p_series_id for update;
  if not found or base.content_type <> 'event' or base.recurrence_frequency is null then
    raise exception 'Series not found';
  end if;
  if p_from is null or p_from <= base.event_start then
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
  update public.event_attendance_sessions set series_id = merged.id, is_valid = false
  where series_id = base.id and occurrence_date >= p_from;
  return merged.id;
end;
$$;
revoke all on function public.split_event_series(uuid, date, jsonb) from public, anon;
grant execute on function public.split_event_series(uuid, date, jsonb) to authenticated;

revoke all on function public.open_attendance_session(uuid, date, timestamptz, timestamptz),
  public.request_attendance_deletion(uuid[], text),
  public.decide_attendance_deletion(uuid, boolean, text),
  public.sign_health_document(uuid, uuid, jsonb, text, text) from public, anon;
grant execute on function public.open_attendance_session(uuid, date, timestamptz, timestamptz),
  public.request_attendance_deletion(uuid[], text),
  public.decide_attendance_deletion(uuid, boolean, text),
  public.sign_health_document(uuid, uuid, jsonb, text, text) to authenticated;
revoke all on function public.get_attendance_entry(uuid),
  public.submit_event_attendance(uuid, text, text, text, uuid) from public;
grant execute on function public.get_attendance_entry(uuid),
  public.submit_event_attendance(uuid, text, text, text, uuid) to anon, authenticated;

-- Signed documents stay immutable: a void (optionally with a replacement) is recorded beside them with its reason.
create table if not exists public.health_document_voids (
  document_id uuid primary key references public.health_signed_documents(id) on delete restrict,
  reason text not null check (length(btrim(reason)) between 1 and 500),
  replacement_id uuid references public.health_signed_documents(id) on delete restrict,
  voided_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  voided_at timestamptz not null default now(),
  check (replacement_id is null or replacement_id <> document_id)
);
alter table public.health_document_voids enable row level security;
revoke all on table public.health_document_voids from anon, authenticated;
grant select on public.health_document_voids to authenticated;
create policy "Content staff read document voids" on public.health_document_voids
  for select to authenticated using ((select public.has_admin_permission('site_content.manage')));

create or replace function public.void_health_document(p_document_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.has_admin_permission('staff.manage') then
    raise exception 'Administrator permission required' using errcode = '42501';
  end if;
  perform 1 from public.health_signed_documents where id = p_document_id for update;
  if not found then
    raise exception 'Document not found' using errcode = '22023';
  end if;
  insert into public.health_document_voids (document_id, reason) values (p_document_id, p_reason);
end;
$$;

-- Correction = a newly signed replacement plus a void of the original; the original row is never edited.
create or replace function public.correct_health_document(
  p_document_id uuid, p_values jsonb, p_signature text, p_method text, p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  original public.health_signed_documents;
  field jsonb;
  replacement_id uuid;
begin
  if not public.has_admin_permission('staff.manage') then
    raise exception 'Administrator permission required' using errcode = '42501';
  end if;
  select * into original from public.health_signed_documents where id = p_document_id for update;
  if not found or exists (select 1 from public.health_document_voids where document_id = p_document_id) then
    raise exception 'Document is not correctable' using errcode = '22023';
  end if;
  if jsonb_typeof(p_values) <> 'object' then
    raise exception 'Invalid values' using errcode = '22023';
  end if;
  for field in select * from jsonb_array_elements(original.template_snapshot -> 'fields') loop
    if coalesce((field ->> 'required')::boolean, false)
      and length(btrim(coalesce(p_values ->> (field ->> 'key'), ''))) = 0 then
      raise exception 'Missing required field %', field ->> 'key' using errcode = '22023';
    end if;
  end loop;
  p_values := p_values - array(select k from jsonb_object_keys(p_values) k
    where not exists (select 1 from jsonb_array_elements(original.template_snapshot -> 'fields') f where f ->> 'key' = k));
  insert into public.health_signed_documents (template_id, template_snapshot, event_id, field_values, signature, signing_method)
  values (original.template_id, original.template_snapshot, original.event_id, p_values, nullif(p_signature, ''), p_method)
  returning id into replacement_id;
  insert into public.health_document_voids (document_id, reason, replacement_id)
  values (p_document_id, p_reason, replacement_id);
  return replacement_id;
end;
$$;

revoke all on function public.void_health_document(uuid, text),
  public.correct_health_document(uuid, jsonb, text, text, text) from public, anon;
grant execute on function public.void_health_document(uuid, text),
  public.correct_health_document(uuid, jsonb, text, text, text) to authenticated;

-- A personal stamp belongs to one staff member and is applied only when that member exports a PDF of a document they signed.
create table if not exists public.staff_stamps (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  storage_path text not null unique check (storage_path like 'stamps/' || owner_id::text || '/%'),
  is_active boolean not null default true,
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);
create unique index if not exists staff_stamps_one_active on public.staff_stamps (owner_id) where is_active;

create table if not exists public.health_document_stamp_uses (
  id bigint generated always as identity primary key,
  document_id uuid not null references public.health_signed_documents(id) on delete restrict,
  stamp_id uuid not null references public.staff_stamps(id) on delete restrict,
  applied_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  applied_at timestamptz not null default now()
);

alter table public.staff_stamps enable row level security;
alter table public.health_document_stamp_uses enable row level security;
revoke all on table public.staff_stamps, public.health_document_stamp_uses from anon, authenticated;
grant select on public.staff_stamps, public.health_document_stamp_uses to authenticated;
grant insert (owner_id, storage_path) on public.staff_stamps to authenticated;
grant update (is_active) on public.staff_stamps to authenticated;

create policy "Owners and administrators read stamps" on public.staff_stamps
  for select to authenticated using (owner_id = (select auth.uid()) or (select public.has_admin_permission('staff.manage')));
create policy "Administrators assign stamps" on public.staff_stamps
  for insert to authenticated with check ((select public.has_admin_permission('staff.manage')));
create policy "Administrators deactivate stamps" on public.staff_stamps
  for update to authenticated using ((select public.has_admin_permission('staff.manage')))
  with check ((select public.has_admin_permission('staff.manage')));
create policy "Administrators read stamp uses" on public.health_document_stamp_uses
  for select to authenticated using ((select public.has_admin_permission('staff.manage')));

-- Only the stamp's owner can apply it, only to a live document, and every use is logged.
create or replace function public.record_stamp_use(p_document_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  stamp public.staff_stamps;
begin
  if not public.has_admin_permission('site_content.manage') then
    raise exception 'Content management permission required' using errcode = '42501';
  end if;
  select * into stamp from public.staff_stamps where owner_id = auth.uid() and is_active;
  if not found then
    raise exception 'No active stamp assigned to you' using errcode = '42501';
  end if;
  if not exists (select 1 from public.health_signed_documents where id = p_document_id)
    or exists (select 1 from public.health_document_voids where document_id = p_document_id) then
    raise exception 'Document is not available' using errcode = '22023';
  end if;
  -- A stamp may only seal documents its owner signed.
  if not exists (select 1 from public.health_signed_documents where id = p_document_id and signed_by = auth.uid()) then
    raise exception 'Only the signer can stamp this document' using errcode = '42501';
  end if;
  insert into public.health_document_stamp_uses (document_id, stamp_id) values (p_document_id, stamp.id);
  return stamp.id;
end;
$$;
revoke all on function public.record_stamp_use(uuid) from public, anon;
grant execute on function public.record_stamp_use(uuid) to authenticated;

-- Count only (never names) so document fields can be prefilled without exposing attendees.
create or replace function public.get_event_attendance_count(p_event_id uuid, p_date date default null)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.has_admin_permission('site_content.manage') then
    raise exception 'Content management permission required' using errcode = '42501';
  end if;
  return (
    select count(*)::integer
    from public.event_attendance_records r
    join public.event_attendance_sessions s on s.id = r.session_id
    where s.series_id = p_event_id and (p_date is null or s.occurrence_date = p_date)
  );
end;
$$;
revoke all on function public.get_event_attendance_count(uuid, date) from public, anon;
grant execute on function public.get_event_attendance_count(uuid, date) to authenticated;
