const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const model = require('../assets/js/volunteer-model.js');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const dir = 'supabase/migrations/';
const signup = read(`${dir}202612180001_volunteer_signup.sql`);
const core = read(`${dir}202612180002_volunteers.sql`);
const manage = read(`${dir}202612180003_volunteer_management.sql`);
const recognition = read(`${dir}202612180004_volunteer_recognition.sql`);

test('sign-up and cancel rules follow the slot end and my status', () => {
  const now = Date.parse('2026-12-20T00:00:00Z');
  const future = '2026-12-21T00:00:00Z';
  assert.equal(model.canSignUp({ ends_at: future, my_status: null }, now), true);
  assert.equal(model.canSignUp({ ends_at: future, my_status: 'cancelled' }, now), true);
  assert.equal(model.canSignUp({ ends_at: future, my_status: 'confirmed' }, now), false);
  assert.equal(model.canSignUp({ ends_at: '2026-12-19T00:00:00Z', my_status: null }, now), false);
  assert.equal(model.canCancel({ ends_at: future, my_status: 'waitlist' }, now), true);
  assert.equal(model.seatsLeft({ needed: 3, confirmed: 5 }), 0);
  assert.equal(model.mine([{ my_status: 'confirmed' }, { my_status: 'cancelled' }, {}]).length, 1);
});

test('badge progress, hours and Taipei time conversion', () => {
  const summary = { hours: 7, shifts: 2, badges: [
    { code: 'a', earned: true, min_hours: 0, min_shifts: 1 },
    { code: 'b', earned: false, min_hours: 10, min_shifts: 0 },
    { code: 'c', earned: false, min_hours: 100, min_shifts: 0 }] };
  assert.deepEqual({ code: model.nextBadge(summary).badge.code, percent: model.nextBadge(summary).percent }, { code: 'b', percent: 70 });
  assert.equal(model.nextBadge({ badges: [{ earned: true }] }), null);
  assert.equal(model.hours(12), '12');
  assert.equal(model.hours(2.5), '2.5');
  assert.equal(model.asTaipeiIso('2026-12-20T09:30'), '2026-12-20T09:30:00+08:00');
  assert.equal(model.asTaipeiIso('bad'), null);
});

test('volunteer signups never create a staff application or grant staff access', () => {
  assert.match(signup, /account_kind' = 'volunteer'\s*then\s*return new;/);
  assert.doesNotMatch(core + manage + recognition, /admin_profiles\s*\(|insert into public\.admin_profiles|update public\.admin_profiles/);
});

test('volunteer tables expose no direct client grants and every function pins search_path', () => {
  assert.doesNotMatch(core + manage + recognition, /grant (select|insert|update|delete|all) on (table )?public\./);
  for (const sql of [core, manage, recognition]) {
    const functions = (sql.match(/create or replace function/g) || []).length;
    assert.equal((sql.match(/set search_path = pg_catalog/g) || []).length, functions);
    assert.match(sql, /revoke all on function/);
  }
});

test('leaders are limited to their group and cannot appoint leaders', () => {
  assert.match(manage, /Staff must appoint leaders/);
  assert.match(manage, /Leaders cannot change leaders/);
  assert.match(manage, /volunteer_save_slot[\s\S]*is distinct from 'staff'/);
  assert.match(manage, /where id = p_id and group_id = p_group/);
  assert.match(core, /m\.is_leader and m\.status = 'active'/);
});

test('slot placement locks the slot, caps confirmations and promotes the waitlist', () => {
  assert.match(core, /from public\.volunteer_slots where id = p_slot and enabled for update/);
  assert.match(core, /Slot is full/);
  assert.match(core, /status = 'waitlist' order by a\.changed_at limit 1/);
});

test('volunteers see staff nicknames only and group guidance only as members', () => {
  assert.match(core, /staff\.nickname/);
  assert.doesNotMatch(core, /staff\.(email|phone|full_name)/);
  assert.match(core, /'guidelines', case when exists/);
});

test('badges are derived from live hours instead of stored awards', () => {
  assert.match(recognition, /'earned', \(b\.min_hours > 0 and total_hours >= b\.min_hours\)/);
  assert.doesNotMatch(recognition, /volunteer_awards/);
});

test('portal and admin wiring load the model before the board and portal', () => {
  assert.doesNotMatch(read('_layouts/default.html'), /volunteer-portal/);
  const admin = read('_layouts/admin.html');
  assert.ok(admin.indexOf('volunteer-model.js') < admin.indexOf('volunteer-board.js'));
  assert.ok(admin.indexOf('volunteer-board.js') < admin.indexOf('volunteer-portal.js'));
  assert.ok(admin.indexOf('volunteer-portal.js') < admin.indexOf('/assets/js/admin.js'));
  const page = read('pages/admin/index.html');
  assert.match(page, /id="admin-panel-volunteers"/);
  assert.match(page, /id="volunteer-portal"/);
  assert.match(read('assets/js/volunteer-portal.js'), /account_kind: 'volunteer'/);
  assert.match(read('assets/js/admin.js'), /account_kind === 'volunteer'/);
  assert.match(read('pages/volunteer/index.html'), /url=\{\{ '\/admin\/'/);
});

test('check-in opens an hour early and check-out follows arrival', () => {
  const slot = { my_status: 'confirmed', starts_at: '2026-12-20T02:00:00Z', ends_at: '2026-12-20T06:00:00Z' };
  const at = iso => Date.parse(iso);
  assert.equal(model.attendanceAction(slot, at('2026-12-20T00:30:00Z')), null);
  assert.equal(model.attendanceAction(slot, at('2026-12-20T01:30:00Z')), 'in');
  assert.equal(model.attendanceAction(slot, at('2026-12-20T06:30:00Z')), null);
  assert.equal(model.attendanceAction({ ...slot, arrived_at: '2026-12-20T02:00:00Z' }, at('2026-12-20T06:30:00Z')), 'out');
  assert.equal(model.attendanceAction({ ...slot, arrived_at: 'x', departed_at: 'y' }, at('2026-12-20T03:00:00Z')), null);
  assert.equal(model.attendanceAction({ ...slot, my_status: 'pending' }, at('2026-12-20T03:00:00Z')), null);
});

const extra = read(`${dir}202612180005_volunteer_invites_checkin_push.sql`);

test('invites only skip approval and manual hours survive automatic check-out', () => {
  assert.match(extra, /if public\.volunteer_group_access\(p_group, auth\.uid\(\)\) is distinct from 'staff'/);
  assert.match(extra, /case when invited then 'active' else 'pending' end/);
  assert.match(extra, /hours = case when hours_source = 'manual' then hours else worked end/);
  assert.match(core, /arrived_at = null, departed_at = null/);
});

test('push tables are private and delivery functions are service-role only', () => {
  assert.match(extra, /revoke all on public\.volunteer_invites, public\.volunteer_push_subscriptions, public\.volunteer_notifications_sent\s+from public, anon, authenticated, service_role/);
  assert.match(extra, /grant execute on function public\.volunteer_due_notifications\(\), public\.volunteer_mark_notified\(uuid, uuid, text\),\s+public\.volunteer_drop_push\(text\) to service_role/);
  assert.equal((extra.match(/set search_path = pg_catalog/g) || []).length, (extra.match(/security definer/g) || []).length);
  assert.match(read('sw.js'), /addEventListener\('push'/);
});
