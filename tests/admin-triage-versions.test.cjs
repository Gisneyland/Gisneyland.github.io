'use strict';
// 月結鎖定＋triage 佇列＋內容版本歷史 (issue #87).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const triage = require('../assets/js/admin-triage.js');
const versions = require('../assets/js/admin-content-versions.js');

test('triage kinds map to owning panels', () => {
  assert.equal(triage.kindMeta('form_new').tab, 'admin-tab-forms');
  assert.equal(triage.kindMeta('volunteer_pending').tab, 'admin-tab-volunteer');
  assert.equal(triage.kindMeta('reconciliation_open').target, 'reconciliation-items');
  assert.equal(triage.kindMeta('unknown').tab, null);
  assert.deepEqual(triage.SNOOZE_OPTIONS, [1, 7]);
});

test('triage deferred labels and group counts', () => {
  const now = Date.parse('2026-12-19T00:00:00Z');
  assert.equal(triage.deferredLabel({ state: 'dismissed' }, now), '已略過');
  assert.equal(triage.deferredLabel(
    { state: 'snoozed', snooze_until: '2026-12-20T00:00:00Z' }, now), '延後至明天');
  assert.match(triage.deferredLabel(
    { state: 'snoozed', snooze_until: '2026-12-26T00:00:00Z' }, now), /延後 7 天/);
  assert.deepEqual(triage.groupCounts([
    { kind: 'form_new' }, { kind: 'form_new' }, { kind: 'staff_pending' }
  ]), { form_new: 2, staff_pending: 1 });
});

test('version preview strips markup and summarizes snapshot', () => {
  assert.equal(versions.snapshotBodyText({ body: '<p>你好</p><script>x()</script> 世界' }),
    '你好 x() 世界');
  const summary = versions.snapshotSummary({
    title: '活動', content_type: 'event', is_published: false,
    event_start: '2027-01-01', event_end: '2027-01-02', category: ''
  });
  assert.deepEqual(summary, [
    ['標題', '活動'], ['類型', '活動'], ['狀態', '草稿'],
    ['活動日期', '2027-01-01 ～ 2027-01-02']
  ]);
  assert.match(versions.versionLabel(
    { version_no: 3, actor_label: '工作人員', created_at: '2026-12-19T00:00:00Z' }),
  /第 3 版/);
});

test('layout loads triage and versions modules after import wizard', () => {
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('admin-triage.css') > layout.indexOf('admin-import.css'));
  assert.ok(layout.indexOf('admin-triage.js') > layout.indexOf('admin-import.js'));
  assert.ok(layout.indexOf('admin-content-versions.js') > layout.indexOf('admin-triage.js'));
});

test('content menu exposes version history and restore reloads records', () => {
  const content = read('assets/js/admin-content.js');
  assert.match(content, /createActionButton\('versions'/);
  assert.match(content, /AdminContentVersions\?\.open\(record, loadRecords\)/);
  assert.match(content, /versions: 'history'/);
});

test('reconciliation panel exposes lock, unlock and correction trail', () => {
  const recon = read('assets/js/admin-reconciliation.js');
  for (const rpc of ['finance_list_month_locks', 'finance_lock_month',
    'finance_unlock_month', 'finance_record_correction']) {
    assert.match(recon, new RegExp(rpc));
  }
  assert.match(recon, /requireReason: true, reasonLabel: '解鎖原因'/);
  assert.match(recon, /月結的月份自動鎖定/);
});

test('migration locks closed months and guards finance tables', () => {
  const sql = read('supabase/migrations/202612190005_month_lock_triage_versions.sql');
  assert.match(sql, /create trigger finance_lock_on_close/);
  assert.match(sql, /insert into public\.finance_month_locks \(month, locked_at, locked_by\)/);
  for (const table of ['cash_ledger_events', 'pos_sales', 'pos_shifts',
    'screening_payment_orders']) {
    assert.match(sql, new RegExp(`finance_guard[\\s\\S]*?on public\\.${table}`));
  }
  // Confirmation/refund facts may land after lock; amount edits may not.
  assert.match(sql, /new\.amount is not distinct from old\.amount/);
  assert.match(sql, /FINANCE_MONTH_LOCKED/);
  assert.match(sql, /finance_audit\('finance_month_locks'/);
});

test('migration triage never selects answers or contact fields', () => {
  const sql = read('supabase/migrations/202612190005_month_lock_triage_versions.sql');
  const triageSection = sql.slice(sql.indexOf('create table if not exists public.triage_actions'),
    sql.indexOf('-- ------------------------------------------------------------- versions'));
  assert.doesNotMatch(triageSection, /answers|phone|email|ip_hash/);
  for (const kind of ['form_new', 'volunteer_pending', 'reconciliation_open',
    'staff_pending', 'deletion_pending']) {
    assert.match(triageSection, new RegExp(kind));
  }
  assert.match(triageSection, /triage_can\(p_kind, p_key\)/);
});

test('migration versions snapshot, prune and restore with permission', () => {
  const sql = read('supabase/migrations/202612190005_month_lock_triage_versions.sql');
  assert.match(sql, /to_jsonb\(p_row\) - 'created_by'/);
  assert.match(sql, /version_no <= next_no - 50/);
  assert.match(sql, /has_admin_permission\('site_content\.manage'\)/);
  assert.match(sql, /grant select on public\.site_content_versions to authenticated/);
  assert.doesNotMatch(sql, /grant (insert|update|delete)[^;]*site_content_versions/);
});

test('triage css uses tokens and 44px targets, no hard-coded colors', () => {
  const css = read('assets/css/admin-triage.css');
  assert.match(css, /min-height: var\(--touch-target\)/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
});
