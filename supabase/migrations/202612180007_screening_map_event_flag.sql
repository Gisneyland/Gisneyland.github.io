-- Public screening map (issue #64): staff opt an activity in to the
-- screening map only when it offers screening and may be shown publicly
-- (e.g. a school session limited to students stays off the map).
-- Default false so existing activities never appear without a decision.
begin;

alter table public.site_content
  add column if not exists show_on_screening_map boolean not null default false;

-- Column-level read grant, same pattern as the audit-privacy migration:
-- the new flag is public, created_by stays unreadable.
grant select (show_on_screening_map)
  on table public.site_content to anon, authenticated;

commit;
