-- Restrict direct public reads to published-content fields; created_by remains
-- private staff audit metadata (same pattern as outreach_slot_changes).
begin;

revoke select on table public.site_content from anon, authenticated;
grant select (
  id, content_type, title, category, summary, body, body_format, url,
  discussion_urls, location, event_start, event_end, is_published,
  published_at, created_at, updated_at, is_all_day, event_start_at,
  event_end_at, location_latitude, location_longitude, recurrence_frequency,
  recurrence_weekdays, recurrence_ordinal, recurrence_weekday, recurrence_until
) on table public.site_content to anon, authenticated;

commit;
