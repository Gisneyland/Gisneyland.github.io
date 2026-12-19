begin;

-- 月結鎖定＋triage 佇列＋內容版本歷史 (issue #87).
-- Borrowed from ERPNext cancel/amend, Linear triage and Directus revisions.
--
-- 1) Month lock: closing a reconciliation month now also locks it.
--    Financial rows dated in a locked month can no longer be edited or
--    voided in place; corrections are recorded as new trail entries
--    (cash correct/refund events dated today, refund events, or an
--    explicit finance_month_corrections row with a reason). Only an
--    administrator may unlock, with a reason, and lock/unlock/correction
--    all write audit_log rows (#84). The month-close snapshot itself
--    stays immutable and is never deleted by unlocking.
--    External facts are not blocked: a LINE Pay confirmation or refund
--    landing after lock still records confirmed_at/refunded_amount;
--    only amount/kind/method edits and deletes are refused.
-- 2) Triage queue: one list over form inbox, volunteer pending,
--    reconciliation exceptions, staff approvals and deletion requests.
--    Snooze/dismiss state is stored per source item; handling itself
--    still happens in the owning panel, so no source status is copied.
--    Labels never include form answers, phone numbers or emails.
-- 3) Content versions: every site_content insert/update that changes
--    a visible field snapshots the new state (last 50 kept). Restore
--    writes the snapshot back, which itself becomes a new version.

-- ---------------------------------------------------------------- locks
create table if not exists public.finance_month_locks (
  month date primary key check (extract(day from month) = 1),
  locked_at timestamptz not null default clock_timestamp(),
  locked_by uuid not null,
  unlocked_at timestamptz,
  unlocked_by uuid,
  unlock_reason text check (unlock_reason is null
    or (char_length(unlock_reason) between 1 and 300
        and unlock_reason = btrim(unlock_reason)
        and unlock_reason !~ '[[:cntrl:]]')),
  check ((unlocked_at is null) = (unlocked_by is null)),
  check (unlocked_at is null or unlock_reason is not null)
);

create table if not exists public.finance_month_corrections (
  id uuid primary key default gen_random_uuid(),
  locked_month date not null references public.finance_month_locks(month),
  kind text not null check (kind in ('cash', 'pos', 'payment', 'other')),
  reference text not null check (char_length(reference) between 1 and 80
    and reference = btrim(reference) and reference !~ '[[:cntrl:]]'),
  amount integer not null check (amount <> 0 and amount between -9999999 and 9999999),
  reason text not null check (char_length(reason) between 1 and 300
    and reason = btrim(reason) and reason !~ '[[:cntrl:]]'),
  actor_id uuid not null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists finance_month_corrections_month_idx
  on public.finance_month_corrections (locked_month, created_at desc);

alter table public.finance_month_locks enable row level security;
alter table public.finance_month_corrections enable row level security;
revoke all on public.finance_month_locks, public.finance_month_corrections
  from public, anon, authenticated, service_role;

comment on table public.finance_month_locks is
  'Locked finance months (issue #87). Unlocking keeps the row and the month-close snapshot; corrections go through trail entries.';
comment on table public.finance_month_corrections is
  'Correction trail for locked months: reference + signed amount + reason, administrator-written via RPC only. No personal data.';

create or replace function public.finance_month_of(p_at timestamptz)
returns date
language sql
immutable
set search_path = pg_catalog
as $$ select date_trunc('month', p_at at time zone 'Asia/Taipei')::date $$;

create or replace function public.finance_month_is_locked(p_month date)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog
as $$
  select exists (select 1 from public.finance_month_locks as lock_row
    where lock_row.month = p_month and lock_row.unlocked_at is null)
$$;

create or replace function public.finance_audit(
  p_table text, p_record text, p_label text, p_action text, p_changes jsonb)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare actor uuid := auth.uid(); actor_name text;
begin
  if actor is not null then
    select profile.nickname into actor_name
    from public.admin_profiles as profile where profile.user_id = actor;
  end if;
  insert into public.audit_log
    (actor_id, actor_label, table_name, record_id, record_label, action, changes)
  values (actor,
    case when actor is null then '系統'
         else coalesce(nullif(btrim(actor_name), ''), '工作人員') end,
    p_table, p_record, left(coalesce(p_label, ''), 80), p_action, p_changes);
end;
$$;

create or replace function public.finance_require_administrator()
returns void
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  if not public.is_center_administrator() then
    raise exception 'Administrator required' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.finance_lock_month(p_month date)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare current_month date := public.finance_month_of(clock_timestamp());
begin
  perform public.finance_require_administrator();
  if p_month is null or extract(day from p_month) <> 1 or p_month >= current_month then
    raise exception 'Only a completed month can be locked' using errcode = '22023';
  end if;
  insert into public.finance_month_locks (month, locked_by)
  values (p_month, auth.uid())
  on conflict (month) do update
    set locked_at = clock_timestamp(), locked_by = auth.uid(),
        unlocked_at = null, unlocked_by = null, unlock_reason = null
    where public.finance_month_locks.unlocked_at is not null;
  if not found then
    raise exception 'Month is already locked' using errcode = '23505';
  end if;
  perform public.finance_audit('finance_month_locks', p_month::text,
    to_char(p_month, 'YYYY-MM'), 'insert',
    jsonb_build_object('locked', jsonb_build_object('old', false, 'new', true)));
  return jsonb_build_object('month', p_month, 'locked', true);
end;
$$;

create or replace function public.finance_unlock_month(p_month date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  perform public.finance_require_administrator();
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 300
      or btrim(p_reason) ~ '[[:cntrl:]]' then
    raise exception 'Unlock reason required' using errcode = '22023';
  end if;
  update public.finance_month_locks
  set unlocked_at = clock_timestamp(), unlocked_by = auth.uid(),
      unlock_reason = btrim(p_reason)
  where month = p_month and unlocked_at is null;
  if not found then
    raise exception 'Month is not locked' using errcode = '22023';
  end if;
  perform public.finance_audit('finance_month_locks', p_month::text,
    to_char(p_month, 'YYYY-MM'), 'update',
    jsonb_build_object('locked', jsonb_build_object('old', true, 'new', false),
      'unlock_reason', jsonb_build_object('old', null, 'new', btrim(p_reason))));
  return jsonb_build_object('month', p_month, 'locked', false);
end;
$$;

create or replace function public.finance_record_correction(
  p_month date, p_kind text, p_reference text, p_amount integer, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare new_id uuid;
begin
  perform public.finance_require_administrator();
  if not public.finance_month_is_locked(p_month) then
    raise exception 'Corrections are for locked months; edit the record directly while unlocked'
      using errcode = '22023';
  end if;
  if p_kind is null or p_kind not in ('cash', 'pos', 'payment', 'other')
      or p_reference is null or char_length(btrim(p_reference)) not between 1 and 80
      or btrim(p_reference) ~ '[[:cntrl:]]'
      or p_amount is null or p_amount = 0 or p_amount not between -9999999 and 9999999
      or p_reason is null or char_length(btrim(p_reason)) not between 1 and 300
      or btrim(p_reason) ~ '[[:cntrl:]]' then
    raise exception 'Invalid correction' using errcode = '22023';
  end if;
  insert into public.finance_month_corrections
    (locked_month, kind, reference, amount, reason, actor_id)
  values (p_month, p_kind, btrim(p_reference), p_amount, btrim(p_reason), auth.uid())
  returning id into new_id;
  perform public.finance_audit('finance_month_corrections', new_id::text,
    to_char(p_month, 'YYYY-MM') || ' ' || btrim(p_reference), 'insert',
    jsonb_build_object(
      'kind', jsonb_build_object('old', null, 'new', p_kind),
      'amount', jsonb_build_object('old', null, 'new', p_amount),
      'reason', jsonb_build_object('old', null, 'new', btrim(p_reason))));
  return new_id;
end;
$$;

create or replace function public.finance_list_month_locks()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
begin
  perform public.finance_require_administrator();
  return jsonb_build_object(
    'locks', coalesce((select jsonb_agg(jsonb_build_object(
        'month', lock_row.month, 'locked', lock_row.unlocked_at is null,
        'locked_at', lock_row.locked_at, 'unlocked_at', lock_row.unlocked_at,
        'unlock_reason', lock_row.unlock_reason,
        'closed', exists (select 1 from public.screening_reconciliation_closes as closed
          where closed.month = lock_row.month))
      order by lock_row.month desc)
      from (select * from public.finance_month_locks order by month desc limit 24) as lock_row),
      '[]'::jsonb),
    'corrections', coalesce((select jsonb_agg(jsonb_build_object(
        'id', correction.id, 'locked_month', correction.locked_month,
        'kind', correction.kind, 'reference', correction.reference,
        'amount', correction.amount, 'reason', correction.reason,
        'created_at', correction.created_at)
      order by correction.created_at desc)
      from (select * from public.finance_month_corrections
            order by created_at desc limit 50) as correction), '[]'::jsonb));
end;
$$;

-- Closing a month locks it in the same transaction.
create or replace function public.finance_lock_on_close()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  insert into public.finance_month_locks (month, locked_by)
  values (new.month, new.closed_by)
  on conflict (month) do update
    set locked_at = clock_timestamp(), locked_by = excluded.locked_by,
        unlocked_at = null, unlocked_by = null, unlock_reason = null;
  return new;
end;
$$;

drop trigger if exists finance_lock_on_close on public.screening_reconciliation_closes;
create trigger finance_lock_on_close
  after insert on public.screening_reconciliation_closes
  for each row execute function public.finance_lock_on_close();

-- Backfill: months already closed before this migration are locked too.
insert into public.finance_month_locks (month, locked_at, locked_by)
select closed.month, closed.closed_at, closed.closed_by
from public.screening_reconciliation_closes as closed
on conflict (month) do nothing;

-- Guard: refuse in-place edits dated in a locked month.
create or replace function public.finance_guard_locked_month()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  row_at timestamptz;
  row_month date;
begin
  if tg_table_name = 'cash_ledger_events' then
    row_at := coalesce(new.recorded_at, old.recorded_at);
  elsif tg_table_name = 'pos_shifts' then
    -- Closing a still-open shift from a locked month is settlement, not
    -- an edit; once closed, its figures are frozen.
    if tg_op = 'UPDATE' and old.closed_at is null then
      return new;
    end if;
    row_at := coalesce(old.opened_at, new.opened_at);
  elsif tg_table_name = 'screening_payment_orders' then
    if tg_op = 'UPDATE'
        and new.amount is not distinct from old.amount
        and new.kind is not distinct from old.kind
        and new.method_id is not distinct from old.method_id then
      return new; -- confirmation / refund facts may land after lock
    end if;
    row_at := coalesce(old.created_at, new.created_at);
  else -- pos_sales
    row_at := coalesce(old.created_at, new.created_at);
  end if;
  row_month := public.finance_month_of(row_at);
  if public.finance_month_is_locked(row_month) then
    raise exception 'FINANCE_MONTH_LOCKED %', to_char(row_month, 'YYYY-MM')
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists finance_guard_cash_events on public.cash_ledger_events;
create trigger finance_guard_cash_events
  before insert or update or delete on public.cash_ledger_events
  for each row execute function public.finance_guard_locked_month();
drop trigger if exists finance_guard_pos_sales on public.pos_sales;
create trigger finance_guard_pos_sales
  before insert or update or delete on public.pos_sales
  for each row execute function public.finance_guard_locked_month();
drop trigger if exists finance_guard_pos_shifts on public.pos_shifts;
create trigger finance_guard_pos_shifts
  before update or delete on public.pos_shifts
  for each row execute function public.finance_guard_locked_month();
drop trigger if exists finance_guard_payment_orders on public.screening_payment_orders;
create trigger finance_guard_payment_orders
  before insert or update or delete on public.screening_payment_orders
  for each row execute function public.finance_guard_locked_month();

-- --------------------------------------------------------------- triage
create table if not exists public.triage_actions (
  source_kind text not null check (source_kind in
    ('form_new', 'volunteer_pending', 'reconciliation_open',
     'staff_pending', 'deletion_pending')),
  source_key text not null check (char_length(source_key) between 1 and 120
    and source_key !~ '[[:cntrl:]]'),
  state text not null check (state in ('snoozed', 'dismissed')),
  snooze_until timestamptz,
  actor_id uuid not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (source_kind, source_key),
  check ((state = 'snoozed') = (snooze_until is not null))
);
alter table public.triage_actions enable row level security;
revoke all on public.triage_actions from public, anon, authenticated, service_role;
comment on table public.triage_actions is
  'Triage snooze/dismiss state per source item (issue #87). Source status stays in its own panel; no personal data stored.';

create or replace function public.triage_can(p_kind text, p_key text)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare group_id uuid;
begin
  if auth.uid() is null then return false; end if;
  case p_kind
    when 'form_new' then
      return public.has_admin_permission('site_content.manage');
    when 'reconciliation_open' then
      return public.is_center_administrator();
    when 'staff_pending' then
      return public.has_admin_permission('staff.manage');
    when 'deletion_pending' then
      return public.has_admin_permission('staff.manage');
    when 'volunteer_pending' then
      if p_key is null then
        return public.volunteer_staff_role(auth.uid()) = 'manager'
          or exists (select 1 from public.volunteer_groups as g
            where g.owner_id = auth.uid()
              and public.volunteer_staff_role(auth.uid()) is not null);
      end if;
      begin
        group_id := split_part(p_key, ':', 1)::uuid;
      exception when invalid_text_representation then
        return false;
      end;
      return public.volunteer_group_access(group_id, auth.uid()) = 'staff';
    else
      return false;
  end case;
end;
$$;

create or replace function public.triage_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $$
declare items jsonb := '[]'::jsonb; deferred jsonb := '[]'::jsonb;
begin
  if auth.uid() is null
      or not exists (select 1 from public.admin_profiles as staff
        where staff.user_id = auth.uid() and staff.approval_status = 'approved'
          and staff.privacy_consent_at is not null) then
    raise exception 'Approved staff required' using errcode = '42501';
  end if;

  with raw as (
    select 'form_new'::text as kind, submission.id::text as key,
      form.title as label, '表單新收件'::text as detail,
      submission.submitted_at as occurred_at
    from public.form_submissions as submission
    join public.forms as form on form.id = submission.form_id
    where submission.status = 'new'
      and public.triage_can('form_new', null)
    union all
    select 'volunteer_pending', member.group_id::text || ':' || member.volunteer_id::text,
      profile.display_name, '志工待審・' || grp.label, null::timestamptz
    from public.volunteer_group_members as member
    join public.volunteer_groups as grp on grp.id = member.group_id
    join public.volunteer_profiles as profile on profile.user_id = member.volunteer_id
    where member.status = 'pending' and grp.enabled
      and public.volunteer_group_access(member.group_id, auth.uid()) = 'staff'
    union all
    select 'reconciliation_open',
      item.item_kind || ':' || coalesce(item.response::text, '-') || ':' || item.subject_key,
      case item.item_kind
        when 'stock_unrecorded' then '試劑未登記領用'
        when 'payment_unverified' then '付款待查證'
        when 'receipt_unlinked' then '現金收據未對應'
        else '現金金額差異' end,
      '差異待處理' || case when item.money is null then ''
        else '・NT$' || trim(to_char(item.money, 'FM999,999,999')) end,
      item.occurred
    from public.reconciliation_items(null, null) as item
    where not item.resolved and public.triage_can('reconciliation_open', null)
    union all
    select 'staff_pending', profile.user_id::text,
      coalesce(nullif(btrim(profile.nickname), ''), '新工作人員'),
      '工作人員帳號待核准', profile.created_at
    from public.admin_profiles as profile
    where profile.approval_status = 'pending'
      and public.triage_can('staff_pending', null)
    union all
    select 'deletion_pending', request.id::text,
      '簽到紀錄刪除申請（' || cardinality(request.record_ids) || ' 筆）',
      '待簽核刪除', request.requested_at
    from public.attendance_deletion_requests as request
    where request.status = 'pending' and request.requested_by <> auth.uid()
      and public.triage_can('deletion_pending', null)
  ), joined as (
    select raw.*, action.state, action.snooze_until
    from raw
    left join public.triage_actions as action
      on action.source_kind = raw.kind and action.source_key = raw.key
  )
  select
    coalesce((select jsonb_agg(jsonb_build_object(
        'kind', j.kind, 'key', j.key, 'label', j.label, 'detail', j.detail,
        'occurred_at', j.occurred_at)
      order by j.occurred_at nulls last, j.kind, j.key)
      from (select * from joined
            where state is null
               or (state = 'snoozed' and snooze_until <= clock_timestamp())
            order by occurred_at nulls last, kind, key limit 200) as j), '[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object(
        'kind', j.kind, 'key', j.key, 'label', j.label, 'detail', j.detail,
        'occurred_at', j.occurred_at, 'state', j.state,
        'snooze_until', j.snooze_until)
      order by j.snooze_until nulls last, j.kind, j.key)
      from (select * from joined
            where state = 'dismissed'
               or (state = 'snoozed' and snooze_until > clock_timestamp())
            order by snooze_until nulls last, kind, key limit 200) as j), '[]'::jsonb)
  into items, deferred;

  return jsonb_build_object('items', items, 'deferred', deferred);
end;
$$;

create or replace function public.triage_set_state(
  p_kind text, p_key text, p_state text, p_snooze_days integer default null)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
begin
  if p_kind is null or p_key is null
      or char_length(p_key) not between 1 and 120 or p_key ~ '[[:cntrl:]]'
      or p_state is null or p_state not in ('snoozed', 'dismissed', 'open') then
    raise exception 'Invalid triage state' using errcode = '22023';
  end if;
  if not public.triage_can(p_kind, p_key) then
    raise exception 'No permission for this triage source' using errcode = '42501';
  end if;
  if p_state = 'open' then
    delete from public.triage_actions
    where source_kind = p_kind and source_key = p_key;
    return;
  end if;
  if p_state = 'snoozed'
      and (p_snooze_days is null or p_snooze_days not between 1 and 30) then
    raise exception 'Snooze days must be 1-30' using errcode = '22023';
  end if;
  insert into public.triage_actions
    (source_kind, source_key, state, snooze_until, actor_id)
  values (p_kind, p_key, p_state,
    case when p_state = 'snoozed'
      then clock_timestamp() + make_interval(days => p_snooze_days) end,
    auth.uid())
  on conflict (source_kind, source_key) do update
    set state = excluded.state, snooze_until = excluded.snooze_until,
        actor_id = excluded.actor_id, updated_at = clock_timestamp();
end;
$$;

-- ------------------------------------------------------------- versions
create table if not exists public.site_content_versions (
  id bigint generated always as identity primary key,
  content_id uuid not null references public.site_content(id) on delete cascade,
  version_no integer not null check (version_no >= 1),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  actor_id uuid,
  actor_label text not null default '系統',
  created_at timestamptz not null default clock_timestamp(),
  unique (content_id, version_no)
);
create index if not exists site_content_versions_content_idx
  on public.site_content_versions (content_id, version_no desc);
alter table public.site_content_versions enable row level security;
revoke all on public.site_content_versions from public, anon, authenticated, service_role;
revoke all on sequence public.site_content_versions_id_seq
  from public, anon, authenticated, service_role;
grant select on public.site_content_versions to authenticated;
drop policy if exists site_content_versions_manager_read on public.site_content_versions;
create policy site_content_versions_manager_read
  on public.site_content_versions for select to authenticated
  using ((select public.has_admin_permission('site_content.manage')));
comment on table public.site_content_versions is
  'Content version snapshots (issue #87), last 50 per item. Manager-read only; drafts stay private. created_by is stripped from snapshots.';

create or replace function public.site_content_snapshot(p_row public.site_content)
returns jsonb
language sql
immutable
set search_path = pg_catalog
as $$ select to_jsonb(p_row) - 'created_by' - 'created_at' - 'updated_at' $$;

create or replace function public.site_content_version_capture()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  actor uuid := auth.uid(); actor_name text; next_no integer;
begin
  if tg_op = 'UPDATE'
      and public.site_content_snapshot(old) is not distinct from
          public.site_content_snapshot(new) then
    return new;
  end if;
  if actor is not null then
    select profile.nickname into actor_name
    from public.admin_profiles as profile where profile.user_id = actor;
  end if;
  select coalesce(max(version.version_no), 0) + 1 into next_no
  from public.site_content_versions as version
  where version.content_id = new.id;
  insert into public.site_content_versions
    (content_id, version_no, snapshot, actor_id, actor_label)
  values (new.id, next_no, public.site_content_snapshot(new), actor,
    case when actor is null then '系統'
         else coalesce(nullif(btrim(actor_name), ''), '工作人員') end);
  delete from public.site_content_versions as version
  where version.content_id = new.id
    and version.version_no <= next_no - 50;
  return new;
end;
$$;

drop trigger if exists site_content_version_capture on public.site_content;
create trigger site_content_version_capture
  after insert or update on public.site_content
  for each row execute function public.site_content_version_capture();

-- Seed one version for existing content so history starts now.
insert into public.site_content_versions (content_id, version_no, snapshot)
select content.id, 1, public.site_content_snapshot(content)
from public.site_content as content
where not exists (select 1 from public.site_content_versions as version
  where version.content_id = content.id);

create or replace function public.restore_site_content_version(p_version_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare version public.site_content_versions%rowtype; snap jsonb;
begin
  if not public.has_admin_permission('site_content.manage') then
    raise exception 'site_content.manage required' using errcode = '42501';
  end if;
  select * into version from public.site_content_versions where id = p_version_id;
  if not found then
    raise exception 'Version not found' using errcode = '22023';
  end if;
  snap := version.snapshot;
  update public.site_content set
    content_type = snap ->> 'content_type',
    title = snap ->> 'title',
    category = coalesce(snap ->> 'category', ''),
    summary = coalesce(snap ->> 'summary', ''),
    body = coalesce(snap ->> 'body', ''),
    body_format = coalesce(snap ->> 'body_format', 'text'),
    url = snap ->> 'url',
    discussion_urls = coalesce(
      (select array_agg(value) from jsonb_array_elements_text(
        coalesce(snap -> 'discussion_urls', '[]'::jsonb)) as value), '{}'),
    location = coalesce(snap ->> 'location', ''),
    event_start = (snap ->> 'event_start')::date,
    event_end = (snap ->> 'event_end')::date,
    is_all_day = coalesce((snap ->> 'is_all_day')::boolean, true),
    event_start_at = (snap ->> 'event_start_at')::timestamptz,
    event_end_at = (snap ->> 'event_end_at')::timestamptz,
    location_latitude = (snap ->> 'location_latitude')::double precision,
    location_longitude = (snap ->> 'location_longitude')::double precision,
    recurrence_frequency = snap ->> 'recurrence_frequency',
    recurrence_weekdays = coalesce(
      (select array_agg(value::smallint) from jsonb_array_elements_text(
        coalesce(snap -> 'recurrence_weekdays', '[]'::jsonb)) as value), '{}'),
    recurrence_ordinal = (snap ->> 'recurrence_ordinal')::smallint,
    recurrence_weekday = (snap ->> 'recurrence_weekday')::smallint,
    recurrence_until = (snap ->> 'recurrence_until')::date,
    show_on_screening_map = coalesce((snap ->> 'show_on_screening_map')::boolean, false),
    is_published = coalesce((snap ->> 'is_published')::boolean, false),
    published_at = (snap ->> 'published_at')::timestamptz,
    updated_at = clock_timestamp()
  where id = version.content_id;
  if not found then
    raise exception 'Content no longer exists' using errcode = '22023';
  end if;
  return jsonb_build_object('content_id', version.content_id,
    'restored_version', version.version_no);
end;
$$;

-- ------------------------------------------------------------ privileges
revoke all on function
  public.finance_month_of(timestamptz), public.finance_month_is_locked(date),
  public.finance_audit(text, text, text, text, jsonb),
  public.finance_require_administrator(), public.finance_lock_on_close(),
  public.finance_guard_locked_month(), public.triage_can(text, text),
  public.site_content_snapshot(public.site_content),
  public.site_content_version_capture()
  from public, anon, authenticated, service_role;
revoke all on function
  public.finance_lock_month(date), public.finance_unlock_month(date, text),
  public.finance_record_correction(date, text, text, integer, text),
  public.finance_list_month_locks(), public.triage_list(),
  public.triage_set_state(text, text, text, integer),
  public.restore_site_content_version(bigint)
  from public, anon, authenticated, service_role;
grant execute on function
  public.finance_lock_month(date), public.finance_unlock_month(date, text),
  public.finance_record_correction(date, text, text, integer, text),
  public.finance_list_month_locks(), public.triage_list(),
  public.triage_set_state(text, text, text, integer),
  public.restore_site_content_version(bigint)
  to authenticated;

commit;
