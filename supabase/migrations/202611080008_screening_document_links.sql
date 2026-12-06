begin;

create table if not exists public.screening_cash_document_links (
  response_id bigint primary key references public.questionnaire_responses(id) on delete cascade,
  cash_receipt text collate "C" not null unique references public.cash_ledger_receipts(receipt),
  donor_receipt_reference text collate "C" check (donor_receipt_reference ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,39}$')
);

create table if not exists public.screening_line_pay_donor_receipt_links (
  order_id uuid primary key references public.screening_payment_orders(id) on delete cascade,
  response_id bigint not null references public.questionnaire_responses(id) on delete cascade,
  donor_receipt_reference text collate "C" not null check (donor_receipt_reference ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,39}$')
);

create index if not exists screening_line_pay_donor_receipt_links_response_idx
  on public.screening_line_pay_donor_receipt_links (response_id);

comment on table public.screening_cash_document_links is
  'Private questionnaire link to an existing cash ledger receipt. Deleting the questionnaire removes the link and its optional donor receipt reference without altering the ledger.';
comment on table public.screening_line_pay_donor_receipt_links is
  'Private references to existing donor receipts, not supplier invoices or evidence of payment. Deleting the questionnaire removes these references without altering the orders.';

alter table public.screening_cash_document_links enable row level security;
alter table public.screening_line_pay_donor_receipt_links enable row level security;
revoke all on public.screening_cash_document_links, public.screening_line_pay_donor_receipt_links
  from public, anon, authenticated, service_role;

create or replace function public.require_screening_document_admin()
returns void
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if not exists (
    select 1 from public.admin_profiles as staff
    where staff.user_id = (select auth.uid())
      and staff.account_role = 'administrator' and staff.approval_status = 'approved'
      and staff.privacy_consent_at is not null
  ) then
    raise exception 'Approved administrator with privacy consent required' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.get_screening_document_links(p_response_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  perform public.require_screening_document_admin();
  if not exists (select 1 from public.questionnaire_responses where id = p_response_id) then
    raise exception 'Questionnaire not found' using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'cash', (
      select jsonb_build_object(
        'receipt', receipt.receipt, 'gross', receipt.gross, 'refunded', receipt.refunded,
        'donor_receipt_reference', link.donor_receipt_reference
      )
      from public.screening_cash_document_links as link
      join public.cash_ledger_receipts as receipt on receipt.receipt = link.cash_receipt
      where link.response_id = p_response_id
    ),
    'line_pay', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', payment.id, 'kind', payment.kind, 'amount', payment.amount,
        'confirmed_at', payment.confirmed_at, 'refunded_amount', payment.refunded_amount,
        'donor_receipt_reference', link.donor_receipt_reference
      ) order by payment.kind)
      from public.screening_payment_orders as payment
      left join public.screening_line_pay_donor_receipt_links as link
        on link.order_id = payment.id and link.response_id = payment.response_id
      where payment.response_id = p_response_id and payment.provider = 'line_pay'
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.set_screening_cash_document_link(
  p_response_id bigint, p_expected_receipt text, p_cash_receipt text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  current_receipt text;
  normalized_receipt text := upper(btrim(p_cash_receipt, E' \t\n\r\f\x0b') collate "C");
begin
  perform public.require_screening_document_admin();
  if normalized_receipt is not null and normalized_receipt collate "C" !~ '^[A-Z0-9-]{1,40}$' then
    raise exception 'Invalid cash receipt number' using errcode = '22023';
  end if;

  -- Serialize link and donor reference changes with each other and questionnaire deletion.
  perform 1 from public.questionnaire_responses where id = p_response_id for update;
  if not found then
    raise exception 'Questionnaire not found' using errcode = 'P0002';
  end if;
  select cash_receipt into current_receipt
    from public.screening_cash_document_links where response_id = p_response_id;
  if current_receipt is not distinct from normalized_receipt then
    return;
  end if;
  if current_receipt is distinct from p_expected_receipt or
      (current_receipt is not null and normalized_receipt is not null) then
    raise exception 'Cash receipt link has changed or must first be removed' using errcode = '55000';
  end if;
  if normalized_receipt is null then
    delete from public.screening_cash_document_links where response_id = p_response_id;
    return;
  end if;
  if not exists (select 1 from public.cash_ledger_receipts where receipt = normalized_receipt) then
    raise exception 'Existing cash receipt required' using errcode = 'P0002';
  end if;

  insert into public.screening_cash_document_links (response_id, cash_receipt)
    values (p_response_id, normalized_receipt);
end;
$$;

create or replace function public.set_screening_donor_receipt_reference(
  p_response_id bigint, p_cash_receipt text, p_order_id uuid, p_reference text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  normalized_reference text := btrim(p_reference, E' \t\n\r\f\x0b');
begin
  perform public.require_screening_document_admin();
  if (p_cash_receipt is null) = (p_order_id is null) or
      (normalized_reference is not null and normalized_reference collate "C" !~ '^[A-Za-z0-9][A-Za-z0-9-]{0,39}$') then
    raise exception 'Invalid donor reference or payment target' using errcode = '22023';
  end if;

  perform 1 from public.questionnaire_responses where id = p_response_id for update;
  if not found then
    raise exception 'Questionnaire not found' using errcode = 'P0002';
  end if;
  if p_cash_receipt is not null then
    update public.screening_cash_document_links set donor_receipt_reference = normalized_reference
      where response_id = p_response_id and cash_receipt = p_cash_receipt;
    if not found then
      raise exception 'Cash receipt is not linked to this questionnaire' using errcode = 'P0002';
    end if;
    return;
  end if;

  perform 1 from public.screening_payment_orders
    where id = p_order_id and response_id = p_response_id and provider = 'line_pay' for share;
  if not found then
    raise exception 'LINE Pay order is not linked to this questionnaire' using errcode = 'P0002';
  end if;
  if normalized_reference is null then
    delete from public.screening_line_pay_donor_receipt_links
      where order_id = p_order_id and response_id = p_response_id;
  else
    insert into public.screening_line_pay_donor_receipt_links (order_id, response_id, donor_receipt_reference)
      values (p_order_id, p_response_id, normalized_reference)
    on conflict (order_id) do update
      set donor_receipt_reference = excluded.donor_receipt_reference
      where screening_line_pay_donor_receipt_links.response_id = excluded.response_id;
    if not found then
      raise exception 'LINE Pay order is not linked to this questionnaire' using errcode = 'P0002';
    end if;
  end if;
end;
$$;

revoke all on function public.require_screening_document_admin(), public.get_screening_document_links(bigint),
  public.set_screening_cash_document_link(bigint, text, text),
  public.set_screening_donor_receipt_reference(bigint, text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_screening_document_links(bigint),
  public.set_screening_cash_document_link(bigint, text, text),
  public.set_screening_donor_receipt_reference(bigint, text, uuid, text)
  to authenticated;

commit;
