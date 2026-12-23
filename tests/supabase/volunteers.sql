-- Run after schema and migrations in a disposable database.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, aud, role, email, raw_user_meta_data)
select ('10000000-0000-0000-0000-00000000000' || n)::uuid, 'authenticated', 'authenticated',
  'volunteer-test-' || n || '@example.test',
  case when n = 1 then '{"nickname":"volunteer-test-manager","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}'::jsonb
       else '{"account_kind":"volunteer"}'::jsonb end
from generate_series(1, 7) n;
update public.admin_profiles set account_role = 'administrator', approval_status = 'approved', privacy_consent_at = now()
where user_id = '10000000-0000-0000-0000-000000000001';
insert into public.volunteer_profiles (user_id, display_name, privacy_notice_version, suspended)
select ('10000000-0000-0000-0000-00000000000' || n)::uuid, 'Volunteer ' || n, 'test', n = 3
from generate_series(2, 7) n;
insert into public.volunteer_groups (id, label, owner_id)
values ('20000000-0000-0000-0000-000000000001', 'Volunteer test group', '10000000-0000-0000-0000-000000000001');
insert into public.volunteer_group_members (group_id, volunteer_id, status)
select '20000000-0000-0000-0000-000000000001', ('10000000-0000-0000-0000-00000000000' || n)::uuid,
  case when n = 4 then 'removed' else 'active' end from generate_series(2, 7) n;
insert into public.site_content (id, content_type, title, event_start)
values ('30000000-0000-0000-0000-000000000001', 'event', 'Volunteer test event', current_date);
insert into public.volunteer_slots (id, group_id, content_id, starts_at, ends_at, needed)
select ('40000000-0000-0000-0000-00000000000' || n)::uuid,
  '20000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001',
  case when n = 1 then now() - interval '2 hours' when n = 2 then now() - interval '1 hour' else now() + interval '1 hour' end,
  case when n = 1 then now() - interval '1 hour' else now() + interval '2 hours' end, 1
from generate_series(1, 5) n;
insert into public.volunteer_assignments (slot_id, volunteer_id, status, source, hours, hours_source, changed_at)
select ('40000000-0000-0000-0000-00000000000' || s)::uuid,
  ('10000000-0000-0000-0000-00000000000' || v)::uuid,
  case when v = 2 then 'confirmed' else 'waitlist' end, 'self',
  case when s = 1 and v = 2 then 1 else null end,
  case when s = 1 and v = 2 then 'manual' else null end, now() + v * interval '1 second'
from generate_series(1, 5) s cross join generate_series(2, 6) v;

insert into public.volunteer_slots (id, group_id, content_id, starts_at, ends_at, needed)
select fixture.id, '20000000-0000-0000-0000-000000000001',
  '30000000-0000-0000-0000-000000000001', fixture.starts_at, fixture.ends_at, 1
from (
  select '40000000-0000-0000-0000-000000000006'::uuid as id,
    clock_timestamp() + interval '30 minutes' as starts_at,
    clock_timestamp() + interval '90 minutes' as ends_at
  union all
  select '40000000-0000-0000-0000-000000000007'::uuid,
    clock_timestamp() - interval '1 second', clock_timestamp() + interval '1 hour'
  union all
  select '40000000-0000-0000-0000-000000000008'::uuid,
    clock_timestamp() - interval '12 hours', clock_timestamp() - interval '11 hours'
  union all
  select '40000000-0000-0000-0000-000000000009'::uuid,
    clock_timestamp() - interval '14 hours', clock_timestamp() - interval '13 hours'
) as fixture;
insert into public.volunteer_assignments (slot_id, volunteer_id, status, source, arrived_at)
select fixture.slot_id, '10000000-0000-0000-0000-000000000002', 'confirmed', 'self',
  case when fixture.slot_id = '40000000-0000-0000-0000-000000000006' then null else slot.starts_at end
from (values
  ('40000000-0000-0000-0000-000000000006'::uuid),
  ('40000000-0000-0000-0000-000000000007'::uuid),
  ('40000000-0000-0000-0000-000000000008'::uuid),
  ('40000000-0000-0000-0000-000000000009'::uuid)
) as fixture(slot_id)
join public.volunteer_slots as slot on slot.id = fixture.slot_id;

create function pg_temp.expect_state(expected text, action text) returns void language plpgsql as $volunteer_test$
begin
  execute action;
  raise exception 'Expected SQLSTATE % for %', expected, action;
exception when others then
  if sqlstate <> expected then raise; end if;
end $volunteer_test$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
reset role;
update public.volunteer_groups set enabled = false where id = '20000000-0000-0000-0000-000000000001';
set local role authenticated;
select pg_temp.expect_state('22023', $$select public.volunteer_signup('40000000-0000-0000-0000-000000000005')$$);
select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
select pg_temp.expect_state('22023', $$select public.volunteer_assign('40000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000007','confirmed')$$);
reset role;
update public.volunteer_groups set enabled = true where id = '20000000-0000-0000-0000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
select pg_temp.expect_state('22023', $$select public.volunteer_cancel('40000000-0000-0000-0000-000000000001')$$);
-- An early check-in is valid, but check-out must wait until the shift starts.
select public.volunteer_check_in('40000000-0000-0000-0000-000000000006');
select pg_temp.expect_state('22023', $$select public.volunteer_check_out('40000000-0000-0000-0000-000000000006')$$);
-- Once the shift has started, check-out works; the 12-hour grace remains open.
select public.volunteer_check_out('40000000-0000-0000-0000-000000000007');
select public.volunteer_check_out('40000000-0000-0000-0000-000000000008');
select pg_temp.expect_state('22023', $$select public.volunteer_check_out('40000000-0000-0000-0000-000000000009')$$);
select pg_temp.expect_state('42501', $$select public.volunteer_promote_waiter('40000000-0000-0000-0000-000000000003')$$);
select pg_temp.expect_state('42501', $$select public.volunteer_assign('40000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000002','cancelled')$$);
select pg_temp.expect_state('42501', $$select public.volunteer_record_hours('40000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002',1)$$);
select public.volunteer_cancel('40000000-0000-0000-0000-000000000003');

select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
select pg_temp.expect_state('22023', $$select public.volunteer_assign('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','cancelled')$$);
select pg_temp.expect_state('22023', $$select public.volunteer_record_hours('40000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000002',1)$$);
select public.volunteer_record_hours('40000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002',1.5);
select public.volunteer_assign('40000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000002','cancelled');
select public.volunteer_set_member('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','removed',false);

-- Phase 4: pending-invite list and revoke are group-staff only.
select public.volunteer_create_invite('Invitee@Example.test', '20000000-0000-0000-0000-000000000001');
do $$
begin
  if not exists (select 1 from public.volunteer_list_invites('20000000-0000-0000-0000-000000000001')
      where email = 'invitee@example.test' and status = 'pending' and created_at is not null
        and expires_at > now() + interval '13 days') then
    raise exception 'Pending invite missing from staff list';
  end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
select pg_temp.expect_state('42501', $$select * from public.volunteer_list_invites('20000000-0000-0000-0000-000000000001')$$);
select pg_temp.expect_state('42501', $$select public.volunteer_revoke_invite('invitee@example.test','20000000-0000-0000-0000-000000000001')$$);
select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
reset role;
insert into public.volunteer_invites (email, group_id, invited_by, expires_at, created_at)
values ('expired@example.test', '20000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000001', now() - interval '1 day', now() - interval '15 days');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
do $$
begin
  if not exists (select 1 from public.volunteer_list_invites('20000000-0000-0000-0000-000000000001')
      where email = 'expired@example.test' and status = 'expired') then
    raise exception 'Expired invite missing from staff list';
  end if;
end $$;
-- Resending an expired invite extends it back to pending; revoke removes it.
select public.volunteer_create_invite('expired@example.test', '20000000-0000-0000-0000-000000000001');
select public.volunteer_revoke_invite('expired@example.test', '20000000-0000-0000-0000-000000000001');
select public.volunteer_revoke_invite('expired@example.test', '20000000-0000-0000-0000-000000000001');
do $$
begin
  if exists (select 1 from public.volunteer_list_invites('20000000-0000-0000-0000-000000000001')
      where email = 'expired@example.test') then
    raise exception 'Revoked invite still listed';
  end if;
end $$;

-- Issue #109: board member cap + member_count, member paging and
-- phone-free search projection keep the same group-access gate.
do $$
declare board jsonb := public.volunteer_board();
begin
  if (board->'groups'->0->>'member_count')::int <> 4
      or jsonb_array_length(board->'groups'->0->'members') <> 4 then
    raise exception 'Board member_count/members mismatch: %', board->'groups'->0;
  end if;
  if (select count(*) from public.volunteer_group_members(
      '20000000-0000-0000-0000-000000000001', 2, 0, '')) <> 2
      or (select max(total_count) from public.volunteer_group_members(
      '20000000-0000-0000-0000-000000000001', 2, 2, '')) <> 4
      or (select count(*) from public.volunteer_group_members(
      '20000000-0000-0000-0000-000000000001', 100, 0, 'Volunteer 5')) <> 1 then
    raise exception 'Member paging/keyword mismatch';
  end if;
  if (select count(*) from public.volunteer_search('Volunteer test group', 50)) <> 4 then
    raise exception 'Volunteer search projection mismatch';
  end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
select pg_temp.expect_state('42501', $$select * from public.volunteer_group_members('20000000-0000-0000-0000-000000000001', 100, 0, '')$$);
do $$
begin
  if exists (select 1 from public.volunteer_search('Volunteer', 50)) then
    raise exception 'Volunteer search leaked a group without access';
  end if;
end $$;

reset role;
do $$
begin
  if (select departed_at is not null from public.volunteer_assignments
      where slot_id = '40000000-0000-0000-0000-000000000007') is not true
    or (select departed_at is not null from public.volunteer_assignments
      where slot_id = '40000000-0000-0000-0000-000000000008') is not true
    or (select departed_at from public.volunteer_assignments
      where slot_id = '40000000-0000-0000-0000-000000000006') is not null
    or (select departed_at from public.volunteer_assignments
      where slot_id = '40000000-0000-0000-0000-000000000009') is not null then
    raise exception 'Checkout boundary or grace window did not preserve expected assignment states';
  end if;
  if not exists (select 1 from public.volunteer_assignments
    where slot_id = '40000000-0000-0000-0000-000000000001' and volunteer_id = '10000000-0000-0000-0000-000000000002'
      and status = 'confirmed' and hours = 1 and hours_source = 'manual') then
    raise exception 'Completed assignment was modified';
  end if;
  if exists (select 1 from public.volunteer_assignments
    where slot_id in ('40000000-0000-0000-0000-000000000002','40000000-0000-0000-0000-000000000003',
      '40000000-0000-0000-0000-000000000004','40000000-0000-0000-0000-000000000005')
      and volunteer_id = '10000000-0000-0000-0000-000000000002' and status <> 'cancelled') then
    raise exception 'Open assignment was not cancelled';
  end if;
  if (select count(*) from public.volunteer_assignments
    where slot_id in ('40000000-0000-0000-0000-000000000002','40000000-0000-0000-0000-000000000003',
      '40000000-0000-0000-0000-000000000004','40000000-0000-0000-0000-000000000005')
      and volunteer_id = '10000000-0000-0000-0000-000000000005' and status = 'confirmed') <> 4 then
    raise exception 'Oldest eligible waiter was not promoted';
  end if;
  if exists (select 1 from public.volunteer_assignments
    where volunteer_id in ('10000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000004',
      '10000000-0000-0000-0000-000000000006') and status = 'confirmed') then
    raise exception 'Wrong waiter promoted';
  end if;
end $$;
rollback;
