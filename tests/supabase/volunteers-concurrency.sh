#!/usr/bin/env bash
# Run against a disposable database after applying the schema and migrations.
set -euo pipefail
db=(psql -X -q -v ON_ERROR_STOP=1 "${1:?PostgreSQL connection string required}")
manager=$("${db[@]}" -Atc 'select gen_random_uuid()')
owner=$("${db[@]}" -Atc 'select gen_random_uuid()')
member=$("${db[@]}" -Atc 'select gen_random_uuid()')
waiter=$("${db[@]}" -Atc 'select gen_random_uuid()')
newcomer=$("${db[@]}" -Atc 'select gen_random_uuid()')
grp=$("${db[@]}" -Atc 'select gen_random_uuid()')
event=$("${db[@]}" -Atc 'select gen_random_uuid()')
slot=$("${db[@]}" -Atc 'select gen_random_uuid()')

"${db[@]}" <<SQL
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values ('$manager', 'authenticated', 'authenticated', '$manager@example.test',
  '{"nickname":"volunteer-race","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}'),
  ('$owner', 'authenticated', 'authenticated', '$owner@example.test',
  '{"nickname":"volunteer-race-owner","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}'),
  ('$member', 'authenticated', 'authenticated', '$member@example.test', '{"account_kind":"volunteer"}'),
  ('$waiter', 'authenticated', 'authenticated', '$waiter@example.test', '{"account_kind":"volunteer"}'),
  ('$newcomer', 'authenticated', 'authenticated', '$newcomer@example.test', '{"account_kind":"volunteer"}');
update public.admin_profiles set account_role = 'administrator', approval_status = 'approved', privacy_consent_at = now()
where user_id = '$manager';
update public.admin_profiles set approval_status = 'approved', privacy_consent_at = now()
where user_id = '$owner';
insert into public.volunteer_profiles (user_id, display_name, privacy_notice_version)
values ('$member', 'Member', 'test'), ('$waiter', 'Waiter', 'test'), ('$newcomer', 'Newcomer', 'test');
insert into public.volunteer_groups (id, label, owner_id) values ('$grp', '$grp', '$manager');
insert into public.volunteer_group_members (group_id, volunteer_id, status)
values ('$grp', '$member', 'active'), ('$grp', '$waiter', 'active'), ('$grp', '$newcomer', 'active');
insert into public.site_content (id, content_type, title, event_start) values ('$event', 'event', 'Volunteer race', current_date);
insert into public.volunteer_slots (id, group_id, content_id, starts_at, ends_at, needed)
values ('$slot', '$grp', '$event', now() + interval '1 hour', now() + interval '2 hours', 1);
insert into public.volunteer_assignments (slot_id, volunteer_id, status, source)
values ('$slot', '$member', 'confirmed', 'self'), ('$slot', '$waiter', 'waitlist', 'self');
SQL

cleanup() {
  "${db[@]}" <<SQL
delete from public.volunteer_assignments where slot_id = '$slot';
delete from public.volunteer_slots where id = '$slot';
delete from public.volunteer_group_members where group_id = '$grp';
delete from public.volunteer_groups where id = '$grp';
delete from public.volunteer_profiles where user_id in ('$member', '$waiter', '$newcomer');
delete from public.site_content where id = '$event';
delete from auth.users where id in ('$manager', '$owner', '$member', '$waiter', '$newcomer');
SQL
}
trap cleanup EXIT

leader="volunteer-leader-$grp"
contender="volunteer-contender-$grp"
race() {
  local leader_actor=$1 leader_action=$2 contender_actor=$3 contender_action=$4 leader_pid ready
  PGAPPNAME="$leader" "${db[@]}" <<SQL &
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$leader_actor","role":"authenticated"}';
do \$\$ begin $leader_action end \$\$;
reset role;
do \$\$
declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
begin
  perform pg_advisory_xact_lock(pg_backend_pid());
  loop
    perform pg_stat_clear_snapshot();
    exit when exists (select 1 from pg_stat_activity
      where application_name = '$contender' and pg_backend_pid() = any(pg_blocking_pids(pid)));
    if clock_timestamp() >= deadline then raise exception 'Volunteer contender did not block'; end if;
    perform pg_sleep(0.02);
  end loop;
end \$\$;
commit;
SQL
  leader_pid=$!
  ready=0
  for ((i = 0; i < 200; i++)); do
    if [[ $("${db[@]}" -Atc "select exists (select 1 from pg_locks join pg_stat_activity using (pid)
    where locktype = 'advisory' and granted and application_name = '$leader')") == t ]]; then
      ready=1
      break
    fi
    kill -0 "$leader_pid" 2>/dev/null || break
    sleep 0.05
  done
  if (( ! ready )); then
    wait "$leader_pid" || true
    echo 'Volunteer leader did not reach synchronization point' >&2
    return 1
  fi
  PGAPPNAME="$contender" "${db[@]}" <<SQL
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$contender_actor","role":"authenticated"}';
do \$\$ begin $contender_action end \$\$;
commit;
SQL
  wait "$leader_pid"
}

reset_assignments() {
  "${db[@]}" <<SQL
update public.volunteer_group_members set status = 'active' where group_id = '$grp' and volunteer_id = '$member';
delete from public.volunteer_assignments where slot_id = '$slot';
insert into public.volunteer_assignments (slot_id, volunteer_id, status, source)
values ('$slot', '$member', 'confirmed', 'self'), ('$slot', '$waiter', 'waitlist', 'self');
SQL
}

check_result() {
  "${db[@]}" <<SQL
do \$\$ begin
  if (select count(*) from public.volunteer_assignments where slot_id = '$slot' and status = 'confirmed') <> 1
    or not exists (select 1 from public.volunteer_assignments where slot_id = '$slot'
      and volunteer_id = '$waiter' and status = 'confirmed')
    or not exists (select 1 from public.volunteer_assignments where slot_id = '$slot'
      and volunteer_id = '$member' and status = 'cancelled') then
    raise exception 'Removal and signup race produced incorrect assignments';
  end if;
end \$\$;
SQL
}

remove="perform public.volunteer_set_member('$grp', '$member', 'removed', false);"
signup="if public.volunteer_signup('$slot') <> 'waitlist' then raise exception 'Signup bypassed the waitlist'; end if;"
cancel="perform public.volunteer_cancel('$slot');"
race "$manager" "$remove" "$newcomer" "$signup"
check_result
reset_assignments
race "$newcomer" "$signup" "$manager" "$remove"
check_result
reset_assignments
race "$member" "$cancel" "$manager" "$remove"
check_result

# A placement waiting behind a group disable must recheck the enabled flag.
disable="perform public.volunteer_save_group('$grp', '$grp', '#2563eb', '$manager', '', '', false);"
deny_signup="begin
  perform public.volunteer_signup('$slot');
  raise exception 'Signup accepted for disabled group';
exception when invalid_parameter_value then null; end;"
deny_placement="begin
  perform public.volunteer_assign('$slot', '$newcomer', 'confirmed');
  raise exception 'Assignment accepted for disabled group';
exception when invalid_parameter_value then null; end;"
race "$manager" "$disable" "$newcomer" "$deny_signup"
"${db[@]}" -c "update public.volunteer_groups set enabled = true where id = '$grp'"
race "$manager" "$disable" "$manager" "$deny_placement"
"${db[@]}" <<SQL
do \$\$ begin
  if exists (select 1 from public.volunteer_assignments where slot_id = '$slot' and volunteer_id = '$newcomer') then
    raise exception 'Disabled group gained an assignment';
  end if;
end \$\$;
update public.volunteer_groups set enabled = true where id = '$grp';
SQL

# The previous owner passes the first access check, then blocks behind an
# ownership change. Both RPCs must recheck after acquiring the group lock.
revoke_owner="perform public.volunteer_save_group('$grp', '$grp', '#2563eb', '$manager', '', '', true);"
deny_save="begin
  perform public.volunteer_save_slot('$slot', '$grp', '$event', now() + interval '1 hour', now() + interval '2 hours', 2, true, 'unauthorized', true);
  raise exception 'Former owner saved a slot';
exception when insufficient_privilege then null; end;"
deny_assign="begin
  perform public.volunteer_assign('$slot', '$waiter', 'cancelled');
  raise exception 'Former owner cancelled an assignment';
exception when insufficient_privilege then null; end;"
"${db[@]}" -c "update public.volunteer_groups set owner_id = '$owner' where id = '$grp'"
race "$manager" "$revoke_owner" "$owner" "$deny_save"
"${db[@]}" -c "update public.volunteer_groups set owner_id = '$owner' where id = '$grp'"
race "$manager" "$revoke_owner" "$owner" "$deny_assign"
"${db[@]}" <<SQL
do \$\$ begin
  if exists (select 1 from public.volunteer_slots where id = '$slot' and (needed <> 1 or notes <> ''))
    or not exists (select 1 from public.volunteer_assignments where slot_id = '$slot'
      and volunteer_id = '$waiter' and status = 'confirmed') then
    raise exception 'Revoked owner modified volunteer data';
  end if;
end \$\$;
SQL
