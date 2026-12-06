begin;

-- Lets staff who edit institutions pick colleagues by nickname without reading the full roster
-- (which also holds real names and phone numbers).
create or replace function public.list_staff_nicknames()
returns table (user_id uuid, nickname text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not (public.has_admin_permission('questionnaire.consultation') or public.has_admin_permission('staff.manage')) then
    raise exception 'Not authorized';
  end if;
  return query
    select profile.user_id, profile.nickname
    from public.admin_profiles as profile
    where profile.approval_status = 'approved'
      and nullif(btrim(profile.nickname), '') is not null
    order by profile.nickname;
end;
$$;

revoke all on function public.list_staff_nicknames() from public, anon;
grant execute on function public.list_staff_nicknames() to authenticated;

commit;
