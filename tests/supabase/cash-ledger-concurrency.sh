#!/usr/bin/env bash
# Run against a disposable database after applying the schema and migrations.
set -euo pipefail
db=(psql -X -q -v ON_ERROR_STOP=1 "${1:?PostgreSQL connection string required}")
actor=$("${db[@]}" -Atc 'select gen_random_uuid()')

"${db[@]}" <<SQL
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values ('$actor', 'authenticated', 'authenticated', '$actor@example.test',
  '{"nickname":"cash-race","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}');
update public.admin_profiles set account_role = 'administrator', approval_status = 'approved', privacy_consent_at = now()
where user_id = '$actor';
SQL

cleanup() {
  "${db[@]}" <<SQL
begin;
delete from public.cash_ledger_requests where actor_id = '$actor';
delete from public.cash_ledger_events where actor_id = '$actor';
delete from public.cash_ledger_receipts where receipt in (upper('A-$actor'), upper('B-$actor'), upper('C-$actor'));
delete from auth.users where id = '$actor';
commit;
SQL
}
trap cleanup EXIT

race() {
  local first=$1 second=$2 state=$3 first_pid second_result=0
  local leader="cash-leader-$actor" contender="cash-contender-$actor"

  PGAPPNAME="$leader" "${db[@]}" <<SQL &
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
do \$\$ begin perform public.record_cash_ledger_event($first); end \$\$;
reset role;
do \$\$
declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
begin
  -- Signal that the write finished without committing, then wait until the
  -- contender really blocks on this transaction before committing.
  perform pg_advisory_xact_lock(pg_backend_pid());
  loop
    perform pg_stat_clear_snapshot();
    exit when exists (
      select 1 from pg_stat_activity
      where application_name = '$contender' and pg_backend_pid() = any(pg_blocking_pids(pid))
    );
    if clock_timestamp() >= deadline then raise exception 'No blocked cash ledger contender'; end if;
    perform pg_sleep(0.02);
  end loop;
end
\$\$;
commit;
SQL
  first_pid=$!

  local ready=0
  for ((i = 0; i < 100; i++)); do
    if [[ $("${db[@]}" -Atc "select exists (
        select 1 from pg_locks join pg_stat_activity using (pid)
        where locktype = 'advisory' and granted and application_name = '$leader')") == t ]]; then
      ready=1
      break
    fi
    kill -0 "$first_pid" 2>/dev/null || break
    sleep 0.05
  done
  if (( ! ready )); then
    wait "$first_pid" || true
    echo 'Cash ledger leader did not reach the synchronization point' >&2
    return 1
  fi

  PGAPPNAME="$contender" "${db[@]}" <<SQL || second_result=$?
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
do \$\$
begin
  perform public.record_cash_ledger_event($second);
  if '$state' <> '00000' then raise exception 'Expected % from the contender', '$state'; end if;
exception when others then
  if sqlstate <> '$state' then raise; end if;
end
\$\$;
commit;
SQL
  wait "$first_pid"
  return "$second_result"
}

same_request="'A-$actor', 'receive', 100, '10000000-0000-0000-0000-000000000001'"
race "$same_request" "$same_request" 00000
race "'B-$actor', 'receive', 100, gen_random_uuid()" "'b-$actor', 'receive', 100, gen_random_uuid()" 23505
race "'A-$actor', 'refund', 60, gen_random_uuid()" "'A-$actor', 'refund', 60, gen_random_uuid()" 22023
race "'A-$actor', 'refund', 40, '10000000-0000-0000-0000-000000000002'" \
  "'C-$actor', 'receive', 40, '10000000-0000-0000-0000-000000000002'" 22023

"${db[@]}" <<SQL
do \$\$
begin
  if (select count(*) from public.cash_ledger_events where actor_id = '$actor') <> 4
    or (select sum(delta) from public.cash_ledger_events where receipt = upper('A-$actor')) is distinct from 0::bigint
    or exists (select 1 from public.cash_ledger_receipts where receipt = upper('C-$actor')) then
    raise exception 'Cash ledger race produced unexpected events';
  end if;
end
\$\$;
SQL
