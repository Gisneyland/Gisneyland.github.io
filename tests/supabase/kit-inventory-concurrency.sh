#!/usr/bin/env bash
# Run after applying schema and migrations on a disposable database.
set -euo pipefail
db=(psql -X -q -v ON_ERROR_STOP=1 "${1:?PostgreSQL connection string required}")
actor=$("${db[@]}" -Atc 'select gen_random_uuid()')

cleanup() {
  "${db[@]}" <<SQL
begin;
delete from public.screening_stock_response_links where movement_id in
  (select id from public.screening_stock_movements where actor_id = '$actor');
delete from public.screening_stock_requests where actor_id = '$actor';
delete from public.screening_stock_movements where actor_id = '$actor';
delete from public.screening_stock_lots where lot in ('A-$actor', 'B-$actor');
delete from public.questionnaire_responses where response_data ->> 'inventory_test_actor' = '$actor';
delete from auth.users where id = '$actor';
commit;
SQL
}
trap cleanup EXIT

setup_output=$("${db[@]}" -At -F ' ' <<SQL
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values ('$actor', 'authenticated', 'authenticated', '$actor@example.test',
  '{"nickname":"kit-inventory-race","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}');
update public.admin_profiles set account_role = 'administrator', approval_status = 'approved', privacy_consent_at = now()
where user_id = '$actor';
begin;
insert into public.questionnaire_responses (response_data)
values ('{"screening_interpretation":["hiv_negative"],"hiv_window_period":"1_month","inventory_test_actor":"$actor"}')
returning id as response_id \gset
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
select public.receive_screening_stock('hiv_1_month', 'A-$actor', 2, null, null, gen_random_uuid()) ->> 'lot_id' as lot_a \gset
select public.receive_screening_stock('hiv_1_month', 'B-$actor', 2, null, null, gen_random_uuid()) ->> 'lot_id' as lot_b \gset
select :response_id, :'lot_a', :'lot_b';
commit;
SQL
)
read -r response_id lot_a lot_b <<< "$setup_output"

race() {
  local first=$1 second=$2 state=$3 pid second_result=0 ready=0
  local leader="inventory-leader-$actor" contender="inventory-contender-$actor"

  PGAPPNAME="$leader" "${db[@]}" <<SQL &
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
do \$\$ begin perform public.record_screening_stock($first); end \$\$;
reset role;
do \$\$
declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
begin
  perform pg_advisory_xact_lock(pg_backend_pid());
  loop
    perform pg_stat_clear_snapshot();
    exit when exists (
      select from pg_stat_activity
      where application_name = '$contender' and pg_backend_pid() = any(pg_blocking_pids(pid))
    );
    if clock_timestamp() >= deadline then raise exception 'No blocked inventory contender'; end if;
    perform pg_sleep(0.02);
  end loop;
end
\$\$;
commit;
SQL
  pid=$!
  for ((i = 0; i < 100; i++)); do
    if [[ $("${db[@]}" -Atc "select exists (
      select from pg_locks join pg_stat_activity using (pid)
      where locktype = 'advisory' and granted and application_name = '$leader')") == t ]]; then
      ready=1
      break
    fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.05
  done
  if (( ! ready )); then
    wait "$pid" || true
    echo 'Inventory leader did not reach synchronization point' >&2
    return 1
  fi

  PGAPPNAME="$contender" "${db[@]}" <<SQL || second_result=$?
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
do \$\$
begin
  perform public.record_screening_stock($second);
  if '$state' <> '00000' then raise exception 'Expected % from the contender', '$state'; end if;
exception when others then
  if sqlstate <> '$state' then raise; end if;
end
\$\$;
commit;
SQL
  wait "$pid"
  return "$second_result"
}

race "'$lot_a', 'use', 1, $response_id, gen_random_uuid()" \
     "'$lot_b', 'use', 1, $response_id, gen_random_uuid()" 23505
same_request="'$lot_a', 'waste', 1, null, '10000000-0000-0000-0000-000000000001'"
race "$same_request" "$same_request" 00000
race "'$lot_b', 'waste', 2, null, gen_random_uuid()" \
     "'$lot_b', 'waste', 1, null, gen_random_uuid()" 22023

"${db[@]}" <<SQL
do \$\$
begin
  if (select count(*) from public.screening_stock_movements where actor_id = '$actor') <> 5
    or (select count(*) from public.screening_stock_lots where id in ('$lot_a', '$lot_b') and available = 0) <> 2
    or (select count(*) from public.screening_stock_response_links where response_id = $response_id) <> 1 then
    raise exception 'Inventory races produced unexpected balances or history';
  end if;
end
\$\$;
SQL
