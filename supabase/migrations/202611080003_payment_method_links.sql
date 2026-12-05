begin;

alter table public.payment_methods
  add column if not exists payment_url text,
  drop constraint if exists payment_methods_valid_payment_url;

alter table public.payment_methods
  add constraint payment_methods_valid_payment_url check (
    payment_url is null or (
      length(payment_url) <= 2048
      and payment_url collate "C" !~ '[^!-~]'
      and strpos(payment_url, chr(92)) = 0
      -- Require a dotted DNS host with no userinfo; allow paths, queries, and fragments.
      and payment_url collate "C" ~* '^https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?(?::[0-9]{1,5})?(?:[/?#].*)?$'
      and coalesce(substring(lower(payment_url collate "C") from '^https://[a-z0-9.-]+:([0-9]{1,5})(?:[/?#]|$)')::integer, 0) <= 65535
    )
  );

grant insert (payment_url), update (payment_url)
  on table public.payment_methods to authenticated;

commit;
