begin;

create table if not exists public.payment_methods (
  id text primary key default gen_random_uuid()::text check (id ~ '^[a-z0-9_-]{1,80}$'),
  label text not null check (length(btrim(label)) between 1 and 80),
  follow_up_label text,
  follow_up_type text,
  account_display text check (length(btrim(account_display)) between 1 and 300),
  enabled boolean not null default true,
  sort_order integer not null default 100 check (sort_order between 0 and 9999),
  constraint payment_methods_valid_follow_up check (
    (follow_up_type is null and follow_up_label is null)
    or (
      follow_up_type is not null and follow_up_type in ('text', 'last_five')
      and follow_up_label is not null and length(btrim(follow_up_label)) between 1 and 80
    )
  )
);

comment on column public.payment_methods.account_display is
  'Staff-facing payment instructions, not a place to store passwords, keys, or other credentials.';

alter table public.payment_methods enable row level security;
revoke all on table public.payment_methods from public, anon, authenticated;
grant select on table public.payment_methods to authenticated;
grant insert (label, follow_up_label, follow_up_type, account_display, enabled, sort_order),
      update (label, follow_up_label, follow_up_type, account_display, enabled, sort_order)
  on table public.payment_methods to authenticated;

drop policy if exists "Active staff can read payment methods" on public.payment_methods;
create policy "Active staff can read payment methods"
on public.payment_methods for select to authenticated
using (
  exists (
    select 1 from public.admin_profiles as staff
    where staff.user_id = (select auth.uid())
      and staff.approval_status = 'approved' and staff.privacy_consent_at is not null
      and (payment_methods.enabled or staff.account_role = 'administrator')
  )
);

drop policy if exists "Administrators can add payment methods" on public.payment_methods;
create policy "Administrators can add payment methods"
on public.payment_methods for insert to authenticated
with check (
  exists (
    select 1 from public.admin_profiles as staff
    where staff.user_id = (select auth.uid()) and staff.account_role = 'administrator'
      and staff.approval_status = 'approved' and staff.privacy_consent_at is not null
  )
);

drop policy if exists "Administrators can update payment methods" on public.payment_methods;
create policy "Administrators can update payment methods"
on public.payment_methods for update to authenticated
using (
  exists (
    select 1 from public.admin_profiles as staff
    where staff.user_id = (select auth.uid()) and staff.account_role = 'administrator'
      and staff.approval_status = 'approved' and staff.privacy_consent_at is not null
  )
);

insert into public.payment_methods (id, label, follow_up_label, follow_up_type, sort_order)
values
  ('cash', '現金', null, null, 10),
  ('line_pay', 'LINE Pay', null, null, 20),
  ('taiwan_pay', '台灣 Pay', null, null, 30),
  ('bank_transfer', '銀行轉帳', '轉帳帳號末五碼', 'last_five', 40)
on conflict (id) do nothing;

drop policy if exists "Anonymous submissions cannot record donations" on public.questionnaire_responses;
create policy "Anonymous submissions cannot record donations"
on public.questionnaire_responses as restrictive for insert to anon
with check (not (response_data ? 'screening_donations'));

commit;
