begin;

-- Issue #109 工作包3：志工 board 分頁／投影。
-- 權限模型不變：仍以 volunteer_group_access 決定可見組別，
-- 電話只出現在原本就看得到該組成員的 board／成員分頁 RPC；
-- 全域搜尋投影不含電話。皆為唯讀，不改資料、schema 或 RLS。

-- board 每組成員上限 100 筆並回 member_count，前端以
-- volunteer_group_members 分頁載入其餘成員，不再整包無上限。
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
      'member_count', (select count(*) from public.volunteer_group_members as m
        where m.group_id = g.id and m.status <> 'removed'),
      'members', coalesce((select jsonb_agg(jsonb_build_object('volunteer_id', page.volunteer_id, 'name', page.display_name,
        'phone', page.phone, 'status', page.status, 'is_leader', page.is_leader) order by page.display_name, page.volunteer_id)
        from (select m.volunteer_id, v.display_name, v.phone, m.status, m.is_leader
          from public.volunteer_group_members as m join public.volunteer_profiles as v on v.user_id = m.volunteer_id
          where m.group_id = g.id and m.status <> 'removed'
          order by v.display_name, m.volunteer_id limit 100) as page), '[]'::jsonb),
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

-- 單組成員分頁（可帶姓名關鍵字）。與 board 相同可見範圍：
-- 只有對該組有 staff／leader access 的人能呼叫，電話範圍不放寬。
create or replace function public.volunteer_group_members(
  p_group uuid, p_limit integer default 100, p_offset integer default 0, p_keyword text default ''
)
returns table (
  volunteer_id uuid, name text, phone text, status text, is_leader boolean, total_count bigint
)
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  me uuid := auth.uid();
  needle text := replace(replace(replace(coalesce(btrim(p_keyword), ''), '\', '\\'), '%', '\%'), '_', '\_');
begin
  if me is null or public.volunteer_group_access(p_group, me) is null then
    raise exception 'Group access required' using errcode = '42501';
  end if;
  return query
    select m.volunteer_id, v.display_name, v.phone, m.status, m.is_leader,
      count(*) over ()
    from public.volunteer_group_members as m
    join public.volunteer_profiles as v on v.user_id = m.volunteer_id
    where m.group_id = p_group and m.status <> 'removed'
      and (needle = '' or v.display_name ilike '%' || needle || '%' escape '\')
    order by v.display_name, m.volunteer_id
    limit least(greatest(coalesce(p_limit, 100), 1), 200)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

-- 全域搜尋投影：只回姓名／組別／狀態，不含電話；只搜呼叫者
-- 本來就看得到的組別。前端不再為搜尋撈整包 board。
create or replace function public.volunteer_search(p_keyword text, p_limit integer default 8)
returns table (
  volunteer_id uuid, name text, group_id uuid, group_label text, status text, is_leader boolean
)
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  me uuid := auth.uid();
  needle text := replace(replace(replace(coalesce(btrim(p_keyword), ''), '\', '\\'), '%', '\%'), '_', '\_');
begin
  if me is null then raise exception 'Sign in required' using errcode = '42501'; end if;
  if needle = '' then return; end if;
  return query
    select m.volunteer_id, v.display_name, g.id, g.label, m.status, m.is_leader
    from public.volunteer_groups as g
    join public.volunteer_group_members as m
      on m.group_id = g.id and m.status <> 'removed'
    join public.volunteer_profiles as v on v.user_id = m.volunteer_id
    where public.volunteer_group_access(g.id, me) is not null
      and (v.display_name ilike '%' || needle || '%' escape '\'
        or g.label ilike '%' || needle || '%' escape '\')
    order by v.display_name, g.label, m.volunteer_id
    limit least(greatest(coalesce(p_limit, 8), 1), 50);
end;
$$;

revoke all on function public.volunteer_board(),
  public.volunteer_group_members(uuid, integer, integer, text),
  public.volunteer_search(text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.volunteer_board(),
  public.volunteer_group_members(uuid, integer, integer, text),
  public.volunteer_search(text, integer)
  to authenticated;

commit;
