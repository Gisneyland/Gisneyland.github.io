begin;

-- Badges are derived from recorded hours and shifts on every read, so a
-- corrected hour entry can never leave a stale award behind.
create table if not exists public.volunteer_badges (
  code text primary key check (code ~ '^[a-z0-9_]{1,30}$'),
  label text not null check (char_length(label) between 1 and 20 and label = btrim(label) and label !~ '[[:cntrl:]]'),
  icon text not null default 'military_tech' check (icon ~ '^[a-z0-9_]{1,40}$'),
  color text not null default '#d97706' check (color ~ '^#[0-9a-f]{6}$'),
  min_hours numeric(6, 1) not null default 0 check (min_hours between 0 and 9999),
  min_shifts integer not null default 0 check (min_shifts between 0 and 9999),
  enabled boolean not null default true,
  check (min_hours > 0 or min_shifts > 0)
);
alter table public.volunteer_badges enable row level security;
revoke all on public.volunteer_badges from public, anon, authenticated, service_role;

insert into public.volunteer_badges (code, label, icon, color, min_hours, min_shifts) values
  ('first_shift', '初次服務', 'emoji_events', '#16a34a', 0, 1),
  ('hours_10', '服務 10 小時', 'military_tech', '#2563eb', 10, 0),
  ('hours_30', '服務 30 小時', 'workspace_premium', '#7c3aed', 30, 0),
  ('hours_100', '服務 100 小時', 'diversity_1', '#d97706', 100, 0)
on conflict (code) do nothing;

create or replace function public.volunteer_my_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare me uuid := public.volunteer_require_profile(); total_hours numeric; shifts integer;
begin
  select coalesce(sum(a.hours), 0), count(*) filter (where a.hours > 0) into total_hours, shifts
    from public.volunteer_assignments as a where a.volunteer_id = me and a.status = 'confirmed';
  return jsonb_build_object(
    'name', (select display_name from public.volunteer_profiles where user_id = me),
    'hours', total_hours, 'shifts', shifts,
    'badges', coalesce((select jsonb_agg(jsonb_build_object('code', b.code, 'label', b.label, 'icon', b.icon, 'color', b.color,
        'earned', (b.min_hours > 0 and total_hours >= b.min_hours) or (b.min_shifts > 0 and shifts >= b.min_shifts),
        'min_hours', b.min_hours, 'min_shifts', b.min_shifts) order by b.min_hours, b.min_shifts)
      from public.volunteer_badges as b where b.enabled), '[]'::jsonb));
end;
$$;

create or replace function public.volunteer_save_badge(
  p_code text, p_label text, p_icon text, p_color text, p_min_hours numeric, p_min_shifts integer, p_enabled boolean
)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if public.volunteer_staff_role(auth.uid()) is distinct from 'manager' then
    raise exception 'Manager required' using errcode = '42501';
  end if;
  insert into public.volunteer_badges (code, label, icon, color, min_hours, min_shifts, enabled)
    values (p_code, p_label, p_icon, p_color, coalesce(p_min_hours, 0), coalesce(p_min_shifts, 0), coalesce(p_enabled, true))
    on conflict (code) do update set label = excluded.label, icon = excluded.icon, color = excluded.color,
      min_hours = excluded.min_hours, min_shifts = excluded.min_shifts, enabled = excluded.enabled;
end;
$$;

create or replace function public.volunteer_list_badges()
returns setof public.volunteer_badges
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if public.volunteer_staff_role(auth.uid()) is distinct from 'manager' then
    raise exception 'Manager required' using errcode = '42501';
  end if;
  return query select * from public.volunteer_badges order by min_hours, min_shifts;
end;
$$;

revoke all on function public.volunteer_my_summary(), public.volunteer_list_badges(),
  public.volunteer_save_badge(text, text, text, text, numeric, integer, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.volunteer_my_summary(), public.volunteer_list_badges(),
  public.volunteer_save_badge(text, text, text, text, numeric, integer, boolean) to authenticated;

commit;
