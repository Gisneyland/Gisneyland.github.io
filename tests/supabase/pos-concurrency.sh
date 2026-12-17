#!/usr/bin/env bash
# Run against a disposable database with schema and migrations applied.
set -euo pipefail
db=(psql -X -q -v ON_ERROR_STOP=1 "${1:?PostgreSQL connection string required}")
actor=$("${db[@]}" -Atc 'select gen_random_uuid()')
category=$("${db[@]}" -Atc 'select gen_random_uuid()')
item=$("${db[@]}" -Atc 'select gen_random_uuid()')
request=$("${db[@]}" -Atc 'select gen_random_uuid()')

cleanup() {
  "${db[@]}" <<SQL
delete from public.pos_stock_movements where actor_id = '$actor';
delete from public.pos_sale_items where sale_id in (select id from public.pos_sales where cashier_id = '$actor');
delete from public.pos_sales where cashier_id = '$actor';
delete from public.pos_shifts where opened_by = '$actor';
delete from public.catalog_items where id = '$item';
delete from public.resource_categories where id = '$category';
delete from auth.users where id = '$actor';
SQL
}
trap cleanup EXIT

setup=$("${db[@]}" -At -F ' ' <<SQL
insert into auth.users (id, aud, role, email, raw_user_meta_data)
values ('$actor', 'authenticated', 'authenticated', '$actor@example.test',
  '{"nickname":"pos-race","privacy_consent":true,"privacy_notice_version":"staff-privacy-2026-10-v1"}');
update public.admin_profiles set account_role = 'administrator', approval_status = 'approved', privacy_consent_at = now()
where user_id = '$actor';
insert into public.resource_categories (id, domain, label) values ('$category', 'product', '$category');
insert into public.catalog_items (id, category_id, label, price, sellable)
values ('$item', '$category', 'Race item', 100, true);
insert into public.pos_stock_movements (item_id, delta, reason, actor_id)
values ('$item', 1, 'restock', '$actor');
insert into public.pos_shifts (opened_by, location, opening_float)
values ('$actor', 'POS race', 50) returning id as shift_id \gset
insert into public.pos_sales (shift_id, receipt_no, cashier_id, request_id, tender, total, received)
values (:'shift_id', 'race-$actor', '$actor', gen_random_uuid(), 'cash', 100, 100)
returning id as sale_id \gset
select :'shift_id', :'sale_id';
SQL
)
read -r shift sale <<< "$setup"

race() {
  local first=$1 second=$2 expected_state=$3 pid ready=0 result=0
  local leader="pos-leader-$actor" contender="pos-contender-$actor"
  PGAPPNAME="$leader" "${db[@]}" <<SQL &
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
select $first;
reset role;
do \$\$
declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
begin
  perform pg_advisory_xact_lock(pg_backend_pid());
  loop
    perform pg_stat_clear_snapshot();
    exit when exists (select from pg_stat_activity where application_name = '$contender'
      and pg_backend_pid() = any(pg_blocking_pids(pid)));
    if clock_timestamp() >= deadline then raise exception 'POS contender did not block'; end if;
    perform pg_sleep(0.02);
  end loop;
end
\$\$;
commit;
SQL
  pid=$!
  for ((i = 0; i < 100; i++)); do
    if [[ $("${db[@]}" -Atc "select exists (select from pg_locks join pg_stat_activity using (pid)
      where locktype = 'advisory' and granted and application_name = '$leader'
        and classid = 0 and objid = pg_stat_activity.pid::oid and objsubid = 1)") == t ]]; then
      ready=1
      break
    fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.05
  done
  if (( ! ready )); then wait "$pid" || true; echo 'POS leader did not synchronize' >&2; return 1; fi
  PGAPPNAME="$contender" "${db[@]}" <<SQL || result=$?
begin;
set local statement_timeout = '20s';
set local role authenticated;
set local request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
do \$\$
begin
  perform $second;
  if '$expected_state' <> '00000' then raise exception 'Expected %', '$expected_state'; end if;
exception when others then
  if sqlstate <> '$expected_state' then raise; end if;
end
\$\$;
commit;
SQL
  wait "$pid"
  return "$result"
}

# If the close wins, the later void must fail and cash must include the sale.
race "public.pos_close_shift('$shift', 150)" "public.pos_void_sale('$sale', 'test')" 22023
"${db[@]}" <<SQL
do \$\$ begin
  if not exists (select from public.pos_shifts where id = '$shift' and expected_cash = 150)
    or not exists (select from public.pos_sales where id = '$sale' and voided_at is null) then
    raise exception 'Close-first balance is inconsistent';
  end if;
end \$\$;
update public.pos_shifts set closed_at = null, closed_by = null, counted_cash = null, expected_cash = null where id = '$shift';
SQL

# If the void wins, the close must wait and exclude the sale from cash.
race "public.pos_void_sale('$sale', 'test')" "public.pos_close_shift('$shift', 50)" 00000
"${db[@]}" <<SQL
do \$\$ begin
  if not exists (select from public.pos_shifts where id = '$shift' and expected_cash = 50)
    or not exists (select from public.pos_sales where id = '$sale' and voided_at is not null) then
    raise exception 'Void-first balance is inconsistent';
  end if;
end \$\$;
SQL

# Retry must return the original result, even if it races with a different shift
# and the first sale consumes the last item.
"${db[@]}" -c "update public.pos_shifts set closed_at = null, closed_by = null, counted_cash = null, expected_cash = null where id = '$shift'"
items="[{\"item_id\":\"$item\",\"qty\":1}]"
race "public.pos_checkout('$shift', '$request', '$items', 'cash', 100)" \
  "public.pos_checkout('00000000-0000-0000-0000-000000000000', '$request', '$items', 'cash', 100)" 00000
"${db[@]}" <<SQL
do \$\$ begin
  if (select count(*) from public.pos_sales where cashier_id = '$actor' and request_id = '$request') <> 1
    or (select sum(delta) from public.pos_stock_movements where item_id = '$item') <> 0 then
    raise exception 'Concurrent retry duplicated the sale or stock movement';
  end if;
end \$\$;
insert into public.pos_stock_movements (item_id, delta, reason, actor_id) values ('$item', 2, 'restock', '$actor');
select setval('public.pos_receipt_seq', 99999);
set role authenticated;
set request.jwt.claims = '{"sub":"$actor","role":"authenticated"}';
select public.pos_checkout('$shift', gen_random_uuid(), '$items', 'cash', 100);
select public.pos_checkout('$shift', gen_random_uuid(), '$items', 'cash', 100);
reset role;
do \$\$ begin
  if (select count(*) from public.pos_sales where cashier_id = '$actor'
    and receipt_no ~ '^P[0-9]{6}-10000[01]$') <> 2 then
    raise exception 'Six-digit receipt sequence was truncated';
  end if;
end \$\$;
SQL
