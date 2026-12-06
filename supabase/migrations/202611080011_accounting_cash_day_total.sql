begin;

create or replace function public.get_accounting_cash_day_total(p_day date)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare
  from_time timestamptz;
  until_time timestamptz;
begin
  if not public.has_admin_permission('accounting.read') then
    raise exception 'Accounting read permission required' using errcode = '42501';
  end if;
  if p_day is null or not isfinite(p_day) or p_day < date '0001-01-01' or p_day > date '9999-12-31' then
    raise exception 'A valid accounting day is required' using errcode = '22023';
  end if;

  from_time := p_day::timestamp at time zone 'Asia/Taipei';
  until_time := (p_day::timestamp + interval '1 day') at time zone 'Asia/Taipei';

  return (
    select coalesce(sum(event.delta), 0)::text
    from public.cash_ledger_events as event
    where event.recorded_at >= from_time and event.recorded_at < until_time
  );
end;
$$;

revoke all on function public.get_accounting_cash_day_total(date)
  from public, anon, authenticated, service_role;
grant execute on function public.get_accounting_cash_day_total(date) to authenticated;

commit;
