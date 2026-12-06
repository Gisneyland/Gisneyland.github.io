begin;

create index if not exists screening_payment_orders_accounting_created_idx
  on public.screening_payment_orders (created_at desc, id desc);

create or replace function public.list_accounting_payment_orders(
  p_start_day date, p_end_day date, p_status text default 'all',
  p_before_created_at timestamptz default null, p_before_id uuid default null
)
returns jsonb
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
  if p_start_day is null or p_end_day is null or p_start_day < date '0001-01-01'
      or p_end_day > date '9999-12-31' or p_end_day < p_start_day then
    raise exception 'A valid accounting date range is required' using errcode = '22023';
  end if;
  if p_end_day - p_start_day > 30 or p_status is null
      or p_status not in ('all', 'pending', 'confirmed', 'partially_refunded', 'refunded') then
    raise exception 'A range of up to 31 days and a valid status are required' using errcode = '22023';
  end if;

  from_time := p_start_day::timestamp at time zone 'Asia/Taipei';
  until_time := (p_end_day::timestamp + interval '1 day') at time zone 'Asia/Taipei';
  if (p_before_created_at is null) <> (p_before_id is null)
      or p_before_created_at < from_time or p_before_created_at >= until_time then
    raise exception 'An in-range timestamp and UUID cursor must be supplied together' using errcode = '22023';
  end if;

  return (
    with matches as not materialized (
      select payment.id, payment.amount, payment.currency, payment.transaction_id,
        payment.confirmed_at, payment.refunded_amount, payment.last_checked_at,
        payment.created_at, payment.response_id
      from public.screening_payment_orders as payment
      where payment.created_at >= from_time and payment.created_at < until_time
        and (p_status = 'all' or p_status = case
          when payment.refunded_amount = payment.amount then 'refunded'
          when payment.refunded_amount > 0 then 'partially_refunded'
          when payment.confirmed_at is not null then 'confirmed'
          else 'pending'
        end)
    ), totals as (
      select count(*) as order_count,
        count(*) filter (where confirmed_at is null and refunded_amount = 0) as pending_count,
        coalesce(sum(amount) filter (where confirmed_at is not null), 0) as confirmed_gross,
        coalesce(sum(refunded_amount), 0) as refunded_total
      from matches
    ), candidates as (
      select *
      from matches
      where p_before_created_at is null or (created_at, id) < (p_before_created_at, p_before_id)
      order by created_at desc, id desc
      limit 51
    ), page as (
      select * from candidates order by created_at desc, id desc limit 50
    )
    select jsonb_build_object(
      'summary', jsonb_build_object(
        'order_count', totals.order_count, 'pending_count', totals.pending_count, 'confirmed_gross', totals.confirmed_gross,
        'refunded_total', totals.refunded_total, 'net', totals.confirmed_gross - totals.refunded_total
      ),
      'orders', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', payment.id, 'amount', payment.amount, 'currency', payment.currency,
          'transaction_id', payment.transaction_id, 'confirmed_at', payment.confirmed_at,
          'refunded_amount', payment.refunded_amount, 'last_checked_at', payment.last_checked_at,
          'created_at', payment.created_at, 'donor_receipt_reference', link.donor_receipt_reference
        ) order by payment.created_at desc, payment.id desc), '[]'::jsonb)
        from page as payment
        left join public.screening_line_pay_donor_receipt_links as link
          on link.order_id = payment.id and link.response_id = payment.response_id
      ),
      'next_cursor', (
        select jsonb_build_object('created_at', created_at, 'id', id)
        from page
        where (select count(*) from candidates) > 50
        order by created_at asc, id asc limit 1
      )
    )
    from totals
  );
end;
$$;

revoke all on function public.list_accounting_payment_orders(date, date, text, timestamptz, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_accounting_payment_orders(date, date, text, timestamptz, uuid)
  to authenticated;

commit;
