const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const model = require('../assets/js/volunteer-model.js');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const migration = read('supabase/migrations/202612180006_volunteer_invite_list.sql');
const edge = read('supabase/functions/invite-volunteer/index.ts');
const board = read('assets/js/volunteer-board.js');

test('phase4 migration: created_at, staff-only list/revoke, table stays private', () => {
  assert.match(migration, /add column if not exists created_at timestamptz not null default now\(\)/);
  assert.match(migration, /revoke all on public\.volunteer_invites from public, anon, authenticated, service_role/);
  assert.match(migration, /create or replace function public\.volunteer_list_invites\(p_group uuid\)\s+returns table \(email text, status text, expires_at timestamptz, created_at timestamptz\)/);
  assert.match(migration, /case when invite\.expires_at > clock_timestamp\(\) then 'pending' else 'expired' end/);
  assert.match(migration, /create or replace function public\.volunteer_revoke_invite\(p_email text, p_group uuid\)/);
  // Every RPC re-checks group staff and pins search_path.
  assert.equal((migration.match(/volunteer_group_access\(p_group, auth\.uid\(\)\) is distinct from 'staff'/g) || []).length, 3);
  assert.equal((migration.match(/set search_path = pg_catalog/g) || []).length,
    (migration.match(/security definer/g) || []).length);
  assert.match(migration, /revoke all on function public\.volunteer_create_invite\(text, uuid\),\s+public\.volunteer_list_invites\(uuid\), public\.volunteer_revoke_invite\(text, uuid\)\s+from public, anon, authenticated, service_role/);
  assert.match(migration, /grant execute on function public\.volunteer_create_invite\(text, uuid\),\s+public\.volunteer_list_invites\(uuid\), public\.volunteer_revoke_invite\(text, uuid\)\s+to authenticated/);
  assert.doesNotMatch(migration, /grant (select|insert|update|delete|all) on (table )?public\.volunteer_invites/);
  // Expired invites survive a new create so staff can resend/revoke them;
  // resending refreshes created_at and extends the 14-day window.
  assert.doesNotMatch(migration, /delete from public\.volunteer_invites where expires_at </);
  assert.match(migration, /on conflict \(email, group_id\) do update[\s\S]*created_at = excluded\.created_at/);
  assert.match(migration, /interval '14 days'/);
});

test('phase4 edge function: caller-scoped invite, volunteer mail, human errors', () => {
  // Records as the caller so group-staff access is enforced by the RPC.
  assert.match(edge, /requesterClient\.rpc\('volunteer_create_invite'/);
  assert.match(edge, /group_staff_required/);
  assert.match(edge, /只有本組負責工作人員可以邀請志工加入/);
  // Volunteer semantics only: no staff invite authorization or nickname.
  assert.match(edge, /inviteUserByEmail\(email, \{\s+data: \{ account_kind: 'volunteer' \}/);
  assert.doesNotMatch(edge, /staff_invite_authorizations|staff\.manage|nickname/);
  // Already-registered addresses get a login link instead of failing.
  assert.match(edge, /signInWithOtp\(\{\s+email,\s+options: \{ shouldCreateUser: false/);
  // Mail failure keeps the recorded invite and says so in plain language.
  assert.match(edge, /invitation_recorded_email_failed/);
  assert.match(edge, /email_status: 'sent'/);
  assert.match(edge, /email_rate_limited/);
  assert.match(edge, /verify_jwt = true/);
});

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.listeners = {};
    const classes = new Set();
    this.classList = { add: n => classes.add(n), remove: n => classes.delete(n), contains: n => classes.has(n) };
  }
  append(...children) { this.children.push(...children); }
  prepend(...children) { this.children.unshift(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  reset() {}
  select() {}
}
const descendants = el => [el, ...(el.children || []).flatMap(c => typeof c === 'object' ? descendants(c) : [])];
const find = (el, pred) => descendants(el).find(pred);
const tick = () => new Promise(resolve => setImmediate(resolve));

function boardHarness(db) {
  const document = { createElement: tag => new Element(tag), baseURI: 'https://gisneyland.github.io/admin/' };
  const root = { VolunteerModel: model, confirm: () => true };
  vm.runInNewContext(board, { window: root, document, navigator: {}, URL, Date });
  const box = new Element('div');
  const group = { id: 'g1', label: '外展組', access: 'staff', color: '#2563eb', members: [], slots: [] };
  root.VolunteerBoard.render(box, { board: { groups: [group], is_manager: false }, events: [], staff: [], db, reload() {} });
  return box;
}

test('phase4 board: pending list shows status/time, resend and revoke act in place', async () => {
  const calls = [];
  const invites = [
    { email: 'pending@example.test', status: 'pending', created_at: '2026-12-18T01:00:00Z', expires_at: '2027-01-01T01:00:00Z' },
    { email: 'expired@example.test', status: 'expired', created_at: '2026-11-01T01:00:00Z', expires_at: '2026-11-15T01:00:00Z' }
  ];
  const db = {
    rpc: async (name, args) => { calls.push([name, args]); return { data: name === 'volunteer_list_invites' ? invites : null }; },
    functions: { invoke: async (name, opts) => { calls.push([name, opts.body]); return { data: { code: 'invitation_sent', email_status: 'sent', message: '邀請信已寄送' } }; } }
  };
  const box = boardHarness(db);
  await tick();
  assert.ok(find(box, el => el.textContent === '待加入邀請'));
  assert.ok(find(box, el => el.textContent === 'pending@example.test'));
  assert.ok(find(box, el => el.textContent === '待加入'));
  assert.ok(find(box, el => el.textContent === '已過期'));
  assert.ok(find(box, el => /邀請於 .*有效至/.test(el.textContent || '')));

  await find(box, el => el.ariaLabel === '重新寄送邀請給 pending@example.test').listeners.click();
  assert.ok(calls.some(([name, body]) => name === 'invite-volunteer' && body.email === 'pending@example.test' && body.group_id === 'g1'));
  assert.match(find(box, el => el.role === 'status').textContent, /✓ 邀請信已寄送/);

  await find(box, el => el.ariaLabel === '撤銷 expired@example.test 的邀請').listeners.click();
  assert.ok(calls.some(([name, args]) => name === 'volunteer_revoke_invite' && args.p_email === 'expired@example.test' && args.p_group === 'g1'));
});

test('phase4 board: invite sends mail, mail failure keeps copyable fallback', async () => {
  const calls = [];
  const db = {
    rpc: async (name, args) => { calls.push([name, args]); return { data: name === 'volunteer_list_invites' ? [] : null }; },
    functions: { invoke: async () => ({ data: { code: 'invitation_recorded_email_failed', email_status: 'failed', message: '邀請已記錄，但邀請信寄送失敗' } }) }
  };
  const box = boardHarness(db);
  await tick();
  assert.ok(find(box, el => el.textContent === '目前沒有待加入的邀請。'));
  const email = find(box, el => el.type === 'email');
  email.value = 'New@Example.test';
  await find(box, el => el.tag === 'form').listeners.submit({ preventDefault() {} });
  assert.match(find(box, el => el.role === 'status').textContent, /⚠ 邀請已記錄，但邀請信寄送失敗/);
  assert.ok(find(box, el => el.ariaLabel === '邀請說明（可複製）'));
  assert.ok(find(box, el => el.textContent === '複製邀請說明'));
});

test('phase4 board: list and actions use touch tokens and wrap on narrow screens', () => {
  assert.match(board, /min-height:var\(--touch-target,2\.75rem\)/);
  assert.match(board, /\.vb-invite-row\{display:flex;flex-wrap:wrap/);
  assert.match(board, /overflow-wrap:anywhere/);
  assert.match(board, /@media\(max-width:640px\)\{\.vb-row button\.vb-chip,\.vb-invite-row button\.vb-chip\{flex:1 1 7rem/);
  assert.match(board, /var\(--status-warning-bg/);
  assert.doesNotMatch(board, /系統不會寄信/);
  assert.match(read('assets/js/admin-volunteers.js'), /待加入清單可重新寄送或撤銷/);
});
