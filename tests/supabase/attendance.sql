-- Run against a disposable database after all migrations. All fixtures are rolled back.
\set ON_ERROR_STOP on
begin;
insert into auth.users (id, aud, role, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000ac01', 'authenticated', 'authenticated', 'attendance-editor@example.test',
   '{"nickname":"attendance editor","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}'),
  ('00000000-0000-0000-0000-00000000ac02', 'authenticated', 'authenticated', 'attendance-reader@example.test',
   '{"nickname":"attendance reader","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}');
insert into public.admin_profiles (user_id, nickname, screener_number, approval_status, account_role, permissions, privacy_consent_at, access_model_version)
values
  ('00000000-0000-0000-0000-00000000ac01', 'attendance editor', 'AE01', 'approved', 'screener', array['site_content.manage'], now(), 1),
  ('00000000-0000-0000-0000-00000000ac02', 'attendance reader', 'AR01', 'approved', 'screener', array[]::text[], now(), 1)
on conflict (user_id) do update set approval_status = excluded.approval_status, permissions = excluded.permissions,
  privacy_consent_at = excluded.privacy_consent_at, account_role = excluded.account_role;

insert into public.site_content (id, content_type, title, event_start, event_end, is_published, recurrence_frequency, recurrence_weekdays, recurrence_ordinal, recurrence_weekday, recurrence_until)
values
  ('00000000-0000-0000-0000-00000000ad01', 'event', 'single', '2026-01-05', '2026-01-05', true, null, '{}', null, null, null),
  ('00000000-0000-0000-0000-00000000ad02', 'event', 'weekly', '2026-01-05', '2026-01-05', true, 'weekly', '{1}', null, null, '2026-02-28'),
  ('00000000-0000-0000-0000-00000000ad03', 'event', 'monthly', '2026-01-05', '2026-01-05', true, 'monthly', '{}', 2, 1, null),
  ('00000000-0000-0000-0000-00000000ad04', 'event', 'last monday', '2026-01-05', '2026-01-05', true, 'monthly', '{}', -1, 1, null),
  ('00000000-0000-0000-0000-00000000ad05', 'event', 'timed', '2026-01-05', '2026-01-05', true, 'weekly', '{1}', null, null, null);
update public.site_content set is_all_day = false, event_start_at = '2026-01-05 09:00+08', event_end_at = '2026-01-05 11:00+08'
where id = '00000000-0000-0000-0000-00000000ad05';

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000ac01', true);
do $$
declare
  token uuid;
  new_series uuid;
begin
  -- The first monthly occurrence exists even if it is not the selected ordinal.
  perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad03', '2026-01-05', now() - interval '1 hour', now() + interval '1 hour');
  perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad03', '2026-01-12', now() - interval '1 hour', now() + interval '1 hour');
  perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad04', '2026-01-26', now() - interval '1 hour', now() + interval '1 hour');
  begin
    perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad03', '2026-01-19', now() - interval '1 hour', now() + interval '1 hour');
    raise exception 'incorrect monthly ordinal accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad01', '2026-01-06', now() - interval '1 hour', now() + interval '1 hour');
    raise exception 'arbitrary nonrecurring date accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad02', '2026-01-06', now() - interval '1 hour', now() + interval '1 hour');
    raise exception 'incorrect weekday accepted';
  exception when invalid_parameter_value then null; end;
  select entry_token into token from public.open_attendance_session('00000000-0000-0000-0000-00000000ad05', '2026-01-12', now() - interval '1 hour', now() + interval '1 hour');
  insert into public.site_content_occurrences (series_id, occurrence_date, fields)
  values ('00000000-0000-0000-0000-00000000ad05', '2026-01-12',
    '{"event_start_at":"2026-01-12T03:00:00Z","event_end_at":"2026-01-12T05:00:00Z"}');
  if (select is_open from public.get_attendance_entry(token)) then raise exception 'moved time did not invalidate session'; end if;
  perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad05', '2026-01-12', now() - interval '1 hour', now() + interval '1 hour');
  if not (select is_open from public.get_attendance_entry(token)) then raise exception 'moved time could not be reopened'; end if;

  select entry_token into token from public.open_attendance_session('00000000-0000-0000-0000-00000000ad02', '2026-01-12', now() - interval '1 hour', now() + interval '1 hour');
  if not (select is_open from public.get_attendance_entry(token)) then raise exception 'session should be open'; end if;
  insert into public.site_content_occurrences (series_id, occurrence_date, fields)
  values ('00000000-0000-0000-0000-00000000ad02', '2026-01-12', '{"title":"renamed"}');
  if not (select is_open from public.get_attendance_entry(token)) then raise exception 'title invalidated session'; end if;
  update public.site_content_occurrences set fields = '{"event_start":"2026-01-13","event_end":"2026-01-13"}'
  where series_id = '00000000-0000-0000-0000-00000000ad02' and occurrence_date = '2026-01-12';
  if (select is_open from public.get_attendance_entry(token)) then raise exception 'moved session still open'; end if;
  begin
    perform public.submit_event_attendance(token, 'test', '', '', gen_random_uuid());
    raise exception 'moved session accepted check-in';
  exception when invalid_parameter_value then null; end;
  -- The original date remains the identity, not the override's new date.
  perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad02', '2026-01-12', now() - interval '1 hour', now() + interval '1 hour');
  if not (select is_open from public.get_attendance_entry(token)) then raise exception 'reopened moved occurrence denied'; end if;
  update public.site_content_occurrences set is_cancelled = true
  where series_id = '00000000-0000-0000-0000-00000000ad02' and occurrence_date = '2026-01-12';
  update public.site_content_occurrences set is_cancelled = false
  where series_id = '00000000-0000-0000-0000-00000000ad02' and occurrence_date = '2026-01-12';
  if (select is_open from public.get_attendance_entry(token)) then raise exception 'uncancelling revived stale session'; end if;
  perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad02', '2026-01-12', now() - interval '1 hour', now() + interval '1 hour');
  delete from public.site_content_occurrences where series_id = '00000000-0000-0000-0000-00000000ad02' and occurrence_date = '2026-01-12';
  if (select is_open from public.get_attendance_entry(token)) then raise exception 'removing move did not invalidate'; end if;
  perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad02', '2026-01-12', now() - interval '1 hour', now() + interval '1 hour');
  update public.site_content set recurrence_until = '2026-01-05' where id = '00000000-0000-0000-0000-00000000ad02';
  update public.site_content set recurrence_until = '2026-02-28' where id = '00000000-0000-0000-0000-00000000ad02';
  if (select is_open from public.get_attendance_entry(token)) then raise exception 'restored schedule revived stale session'; end if;

  perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad02', '2026-01-12', now() - interval '1 hour', now() + interval '1 hour');
  update public.site_content set event_end = '2026-01-06' where id = '00000000-0000-0000-0000-00000000ad02';
  if (select is_open from public.get_attendance_entry(token)) then raise exception 'duration change did not invalidate session'; end if;
  perform public.open_attendance_session('00000000-0000-0000-0000-00000000ad02', '2026-01-12', now() - interval '1 hour', now() + interval '1 hour');
  perform public.submit_event_attendance(token, 'test', '', '', gen_random_uuid());
  begin
    update public.event_attendance_sessions set is_valid = true where entry_token = token;
    raise exception 'direct attendance update allowed';
  exception when insufficient_privilege then null; end;
  begin
    perform public.split_event_series('00000000-0000-0000-0000-00000000ad02', '2026-01-12', '{"created_by":null}');
    raise exception 'privileged changes accepted';
  exception when invalid_parameter_value then null; end;
  new_series := public.split_event_series('00000000-0000-0000-0000-00000000ad02', '2026-01-12', '{"event_end":"2026-01-13"}');
  if not exists (select 1 from public.event_attendance_sessions s join public.event_attendance_records r on r.session_id = s.id
    where s.series_id = new_series and s.entry_token = token and not s.is_valid) then
    raise exception 'split did not preserve session and records as invalid';
  end if;
  if (select is_open from public.get_attendance_entry(token)) then raise exception 'split session still open'; end if;
  new_series := public.split_event_series('00000000-0000-0000-0000-00000000ad04', '2026-02-23', '{"event_end":"2026-02-23"}');
  if new_series is null then raise exception 'empty split failed'; end if;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000ac02', true);
do $$ begin
  begin
    perform public.split_event_series('00000000-0000-0000-0000-00000000ad03', '2026-01-12', '{}');
    raise exception 'unauthorized split allowed';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
