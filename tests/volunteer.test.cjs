const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const model = require('../assets/js/volunteer-model.js');
const { readAdminHtml } = require('./admin-html.cjs');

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
  const page = readAdminHtml();
  assert.match(page, /id="admin-panel-volunteers"/);
  assert.match(page, /id="volunteer-portal"/);
  assert.match(read('assets/js/volunteer-portal.js'), /account_kind: 'volunteer'/);
  assert.match(read('assets/js/admin.js'), /account_kind === 'volunteer'/);
  assert.match(read('pages/volunteer/index.html'), /url=\{\{ '\/admin\/'/);
});

test('check-in opens an hour early but check-out cannot happen before the scheduled start', () => {
  const slot = { my_status: 'confirmed', starts_at: '2026-12-20T02:00:00Z', ends_at: '2026-12-20T06:00:00Z' };
  const arrived = { ...slot, arrived_at: '2026-12-20T01:30:00Z' };
  const at = iso => Date.parse(iso);
  assert.equal(model.attendanceAction(slot, at('2026-12-20T00:30:00Z')), null);
  assert.equal(model.attendanceAction(slot, at('2026-12-20T01:30:00Z')), 'in');
  assert.equal(model.attendanceAction(slot, at('2026-12-20T06:30:00Z')), null);
  assert.equal(model.attendanceAction(arrived, at('2026-12-20T01:59:59Z')), null);
  assert.equal(model.attendanceAction(arrived, at('2026-12-20T02:00:00Z')), 'out');
  assert.equal(model.attendanceAction(arrived, at('2026-12-20T06:30:00Z')), 'out');
  assert.equal(model.attendanceAction(arrived, at('2026-12-20T18:00:00Z')), 'out');
  assert.equal(model.attendanceAction(arrived, at('2026-12-20T18:00:01Z')), null);
  assert.equal(model.attendanceAction({ ...arrived, departed_at: 'y' }, at('2026-12-20T03:00:00Z')), null);
  assert.equal(model.attendanceAction({ ...arrived, my_status: 'pending' }, at('2026-12-20T03:00:00Z')), null);
});

const extra = read(`${dir}202612180005_volunteer_invites_checkin_push.sql`);
const checkoutBoundary = read(`${dir}202612230001_volunteer_checkout_start_boundary.sql`);

test('checkout RPC rejects calls before the scheduled shift start', () => {
  assert.match(checkoutBoundary, /clock_timestamp\(\) < slot_row\.starts_at/);
  assert.match(checkoutBoundary, /Check-out is not open/);
  assert.match(checkoutBoundary, /volunteer_check_out\(p_slot uuid, p_volunteer uuid default null\)/);
});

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

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.listeners = {};
    const classes = new Set();
    this.classList = { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) };
  }
  append(...children) { this.children.push(...children); }
  prepend(...children) { this.children.unshift(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  hasChildNodes() { return this.children.length > 0; }
}
const descendants = element => [element, ...(element.children || []).flatMap(child => typeof child === 'object' ? descendants(child) : [])];
const find = (element, predicate) => descendants(element).find(predicate);
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

function portalHarness(rpc, options = {}) {
  const document = { body: new Element('body'), createElement: tag => new Element(tag) };
  const calls = [];
  const db = {
    auth: { getSession: async () => ({ data: { session: options.session === undefined ? { user: { id: 'a' } } : options.session } }), signOut: async () => { calls.push('signOut'); } },
    rpc: async (name, args) => { calls.push([name, args]); return rpc(name, args); }
  };
  const root = { questionnaireSupabase: db, VolunteerModel: options.model || model, VolunteerBoard: { render() {} },
    AdminUI: { panelHeader: () => new Element('div'), emptyState: () => new Element('div') } };
  const location = { reload: () => calls.push('reload') };
  vm.runInNewContext(read('assets/js/volunteer-portal.js'), { window: root, document, navigator: {}, location, Date: options.Date || Date, Set, WeakMap });
  return { root, document, db, calls, box: new Element('div') };
}
const summary = { name: 'Alice', hours: 2, shifts: 1, badges: [] };
function portalData(overrides = {}) {
  return name => ({ data: ({ volunteer_my_summary: summary, volunteer_my_groups: [], volunteer_my_slots: [], volunteer_board: { groups: [] }, volunteer_my_invites: [], ...overrides })[name] });
}

test('portal invalidation prevents in-flight responses and stale reloads from rendering', async () => {
  const pending = deferred();
  const h = portalHarness(name => name === 'volunteer_my_summary' ? pending.promise : portalData()(name));
  const loading = h.root.VolunteerPortal.start(h.box);
  await tick();
  h.root.VolunteerPortal.invalidate(h.box);
  pending.resolve({ data: summary });
  await loading;
  assert.equal(h.box.children.length, 0);

  const pendingGroups = deferred();
  const h2 = portalHarness(name => name === 'volunteer_my_groups' ? pendingGroups.promise : portalData()(name));
  const loadingGroups = h2.root.VolunteerPortal.start(h2.box);
  await tick();
  h2.root.VolunteerPortal.invalidate(h2.box);
  pendingGroups.resolve({ data: [] });
  await loadingGroups;
  assert.equal(h2.box.children.length, 0);

  const saved = deferred();
  const h3 = portalHarness(name => name === 'volunteer_join_group' ? saved.promise : portalData({ volunteer_my_groups: [{ id: 'g', label: 'group', my_status: null }] })(name));
  await h3.root.VolunteerPortal.start(h3.box);
  const joining = find(h3.box, el => el.ariaLabel === '加入').listeners.click();
  h3.root.VolunteerPortal.invalidate(h3.box);
  saved.resolve({ data: null });
  await joining;
  assert.equal(h3.box.children.length, 0);
});

test('invited non-active members can accept invitations and checked-in shifts remain available for checkout', async () => {
  const now = Date.parse('2026-12-20T07:00:00Z');
  class Clock extends Date { static now() { return now; } }
  const groups = ['pending', 'removed', 'active'].map((my_status, index) => ({ id: String(index), label: my_status, my_status, color: 'blue' }));
  const slots = [
    { slot_id: 'checkout', event: 'service', group: 'group', my_status: 'confirmed', arrived_at: '2026-12-20T02:00:00Z', starts_at: '2026-12-20T02:00:00Z', ends_at: '2026-12-20T06:00:00Z' },
    { slot_id: 'expired', event: 'expired', group: 'group', my_status: 'confirmed', arrived_at: '2026-12-19T02:00:00Z', starts_at: '2026-12-19T02:00:00Z', ends_at: '2026-12-19T06:00:00Z' }
  ];
  const h = portalHarness(portalData({ volunteer_my_groups: groups, volunteer_my_slots: slots, volunteer_my_invites: ['0', '1', '2'] }), {
    Date: Clock,
    model: { ...model, attendanceAction: slot => model.attendanceAction(slot, now) }
  });
  await h.root.VolunteerPortal.start(h.box);
  const buttons = descendants(h.box).filter(el => el.ariaLabel === '加入');
  assert.equal(buttons.length, 2);
  await buttons[0].listeners.click();
  assert.ok(h.calls.some(call => Array.isArray(call) && call[0] === 'volunteer_join_group' && call[1].p_group === '0'));
  assert.ok(find(h.box, el => el.ariaLabel === '簽退'));
  assert.equal(find(h.box, el => el.tag === 'strong' && el.textContent?.startsWith('expired')), undefined);
});

test('registration and error views offer logout', async () => {
  for (const code of ['42501', 'other']) {
    const h = portalHarness(() => ({ error: { code } }));
    await h.root.VolunteerPortal.start(h.box);
    const logout = find(h.box, el => el.ariaLabel === '登出');
    assert.ok(logout);
    await logout.listeners.click();
    assert.deepEqual(h.calls.slice(-2), ['signOut', 'reload']);
  }
});

test('certificate print mode is scoped to the requested print and cleaned up', async () => {
  const h = portalHarness(portalData({ volunteer_my_summary: { ...summary, badges: [{ earned: true, label: 'badge', color: 'blue', icon: 'star' }] } }));
  await h.root.VolunteerPortal.start(h.box);
  const style = find(h.box, el => el.tag === 'style').textContent;
  assert.match(style, /body\.vp-print \*/);
  const cert = find(h.box, el => el.className === 'vp-cert');
  h.root.print = () => {
    assert.equal(h.document.body.classList.contains('vp-print'), true);
    assert.equal(cert.classList.contains('vp-print-target'), true);
  };
  find(h.box, el => el.ariaLabel === '列印感謝狀').listeners.click();
  assert.equal(h.document.body.classList.contains('vp-print'), false);
  assert.equal(cert.classList.contains('vp-print-target'), false);
});

test('staff board only offers slot creation when events are available', () => {
  const document = { createElement: tag => new Element(tag) };
  const root = { VolunteerModel: model };
  vm.runInNewContext(read('assets/js/volunteer-board.js'), { window: root, document });
  const group = { id: 'g', label: 'group', access: 'staff', members: [], slots: [] };
  const box = new Element('div');
  const ctx = { board: { groups: [group] }, events: [], staff: [], db: {}, reload() {} };
  root.VolunteerBoard.render(box, ctx);
  assert.equal(find(box, el => el.ariaLabel === '新增時段'), undefined);
  ctx.events = [{ id: 'event', title: 'Event' }];
  root.VolunteerBoard.render(box, ctx);
  assert.ok(find(box, el => el.ariaLabel === '新增時段'));
});

test('owner board loads readable events and invalidates pending loads on identity change', async () => {
  const events = {};
  const panel = new Element('div');
  const document = {
    createElement: tag => new Element(tag),
    getElementById: () => panel,
    addEventListener: (name, listener) => { events[name] = listener; }
  };
  const pending = deferred();
  let auth;
  let eventQueries = 0;
  let rendered;
  const db = {
    auth: { onAuthStateChange: fn => { auth = fn; } },
    rpc: () => pending.promise,
    from: () => { eventQueries++; return { select() { return this; }, eq() { return this; }, order() { return this; }, limit: async () => ({ data: [{ id: 'event' }] }) }; }
  };
  const root = { questionnaireSupabase: db, StaffAccess: { canAccess: () => false }, VolunteerBoard: { render: (box, ctx) => { rendered = ctx; } },
    AdminUI: { statusBanner: () => new Element('p'), setStatus() {}, errorText: () => '錯誤',
      panelHeader: () => new Element('div'), emptyState: () => new Element('div') } };
  vm.runInNewContext(read('assets/js/admin-volunteers.js'), { window: root, document, Promise });
  events.DOMContentLoaded();
  auth('INITIAL_SESSION', { user: { id: 'a' } });
  events['staff-profile-ready']({ detail: { approval_status: 'approved', privacy_consent_at: 'yes' } });
  assert.equal(eventQueries, 1);
  auth('SIGNED_IN', { user: { id: 'b' } });
  pending.resolve({ data: { groups: [] } });
  await tick();
  assert.equal(rendered, undefined);
  assert.equal(panel.children.length, 0);
  events['staff-profile-ready']({ detail: { approval_status: 'approved', privacy_consent_at: 'yes' } });
  await tick();
  assert.equal(rendered.events[0].id, 'event');
});

test('common admin tab selection initializes the volunteer portal', () => {
  const source = read('assets/js/admin.js');
  const select = source.slice(source.indexOf('  function selectAdminTab('), source.indexOf('  function deepLinkTab('));
  let starts = 0;
  const panel = new Element('div');
  const tab = { id: 'admin-tab-volunteer', hidden: false, disabled: false, setAttribute() {}, getAttribute: () => 'admin-panel-volunteer' };
  const context = {
    adminTabs: [tab], document: { getElementById: () => panel },
    window: { VolunteerPortal: { start: () => { starts++; panel.append(new Element('div')); } },
      AdminStructure: { selectedSub: () => 'my-volunteer', syncSettingsSubtabs() {} } },
    refreshScreeningPlanOutlook() {}
  };
  vm.runInNewContext(`${select}\nselectAdminTab(adminTabs[0]); selectAdminTab(adminTabs[0]);`, context);
  assert.equal(starts, 1);
  assert.match(source, /selectAdminTab\(nextTab\)/);
});


test('volunteer board action chips expand into touch-friendly rows on narrow mobile viewports', () => {
  const board = read('assets/js/volunteer-board.js');
  assert.match(board, /@media\(max-width:640px\)\{\.vb-row button\.vb-chip,\.vb-invite-row button\.vb-chip\{flex:1 1 7rem;justify-content:center\}/);
  assert.match(board, /\.vb-chip\{[^}]*min-height:var\(--touch-target,2\.75rem\)/);
});
