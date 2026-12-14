#!/usr/bin/env bash
# Run after all migrations on a disposable database.
set -euo pipefail
db=(psql -X -q -v ON_ERROR_STOP=1 "${1:?PostgreSQL connection string required}")
actor=$("${db[@]}" -Atc 'select gen_random_uuid()')
cleanup() {
  "${db[@]}" <<SQL
begin;
delete from public.screening_stock_counts where actor_id = '$actor';
delete from public.screening_stock_requests where actor_id = '$actor';
delete from public.screening_stock_movements where actor_id = '$actor';
delete from public.screening_stock_lots where lot = 'reconciliation-$actor';
delete from auth.users where id = '$actor';
commit;
SQL
}
trap cleanup EXIT

lot=$("${db[@]}" -At <<SQL
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values ('$actor', 'authenticated', 'authenticated', '$actor@example.test',
  '{"nickname":"reconciliation-race","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}');
update public.admin_profiles set account_role = 'administrator', approval_status = 'approved', privacy_consent_at = now()
where user_id = '$actor';
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
select public.receive_screening_stock('hiv_1_month', 'reconciliation-$actor', 10, null, null, gen_random_uuid()) ->> 'lot_id';
commit;
SQL
)
count() {
  "${db[@]}" -At <<SQL
begin;
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
select public.record_screening_stock_count('$lot', $1, gen_random_uuid()) ->> 'count_id';
commit;
SQL
}
race() {
  local first=$1 second=$2 state=$3 pid ready=0 result=0
  local leader="reconciliation-leader-$actor" contender="reconciliation-contender-$actor"
  PGAPPNAME="$leader" "${db[@]}" <<SQL &
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
do \$\$ begin perform $first; end \$\$;
reset role;
do \$\$
declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
begin
  perform pg_advisory_xact_lock(pg_backend_pid());
  loop
    perform pg_stat_clear_snapshot();
    exit when exists (select from pg_stat_activity where application_name = '$contender'
      and pg_backend_pid() = any(pg_blocking_pids(pid)));
    if clock_timestamp() >= deadline then raise exception 'No blocked contender'; end if;
    perform pg_sleep(0.02);
  end loop;
end \$\$;
commit;
SQL
  pid=$!
  for ((i = 0; i < 100; i++)); do
    if [[ $("${db[@]}" -Atc "select exists (select from pg_locks join pg_stat_activity using (pid)
      where locktype = 'advisory' and granted and application_name = '$leader')") == t ]]; then
      ready=1
      break
    fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.05
  done
  if (( ! ready )); then wait "$pid" || true; echo 'Leader did not reach synchronization point' >&2; return 1; fi
  PGAPPNAME="$contender" "${db[@]}" <<SQL || result=$?
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
do \$\$
begin
  perform $second;
  if '$state' <> '00000' then raise exception 'Expected %', '$state'; end if;
exception when others then
  if sqlstate <> '$state' then raise; end if;
end \$\$;
commit;
SQL
  wait "$pid"
  return "$result"
}

count_id=$(count 7)
race "public.apply_screening_stock_count('$count_id')" "public.apply_screening_stock_count('$count_id')" 22023
count_id=$(count 5)
race "public.record_screening_stock('$lot', 'correction', -1, null, gen_random_uuid())" \
  "public.apply_screening_stock_count('$count_id')" 00000
count_id=$(count 3)
race "public.record_screening_stock_count('$lot', 4, gen_random_uuid())" \
  "public.apply_screening_stock_count('$count_id')" 22023
"${db[@]}" <<SQL
do \$\$
begin
  if not exists (select from public.screening_stock_lots where id = '$lot' and available = 5)
    or (select count(*) from public.screening_stock_movements where lot_id = '$lot' and action = 'correction') <> 3 then
    raise exception 'Unexpected balance or correction history';
  end if;
end \$\$;
SQL
