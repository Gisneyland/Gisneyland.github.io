'use strict';
// 後台待處理佇列分組摺疊（工作包1）：歷史差異只摺疊、不批次標記、
// 不改資料；延後／略過／還原樂觀更新，RPC 失敗還原。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const triage = require('../assets/js/admin-triage.js');

const stock = (n, at) => ({
  kind: 'reconciliation_open',
  key: `stock_unrecorded:${n}:kit-${n}`,
  label: '試劑未登記領用',
  detail: '差異待處理',
  occurred_at: at
});

test('subtype derives from existing triage_list fields only', () => {
  assert.deepEqual(triage.subtypeOf(stock(1)),
    { key: 'stock_unrecorded', label: '試劑未登記領用' });
  assert.deepEqual(triage.subtypeOf({
    kind: 'reconciliation_open', key: 'cash_amount_mismatch:-:cash',
    label: '現金金額差異'
  }), { key: 'cash_amount_mismatch', label: '現金金額差異' });
  assert.deepEqual(triage.subtypeOf({
    kind: 'reconciliation_open', key: 'future_kind:-:x', label: '未來差異'
  }), { key: '未來差異', label: '未來差異' });
  assert.deepEqual(triage.subtypeOf({
    kind: 'form_new', key: '1', label: '活動報名', detail: '表單新收件'
  }), { key: '活動報名', label: '活動報名' });
  assert.deepEqual(triage.subtypeOf({
    kind: 'volunteer_pending', key: 'g:v', label: '某志工', detail: '志工待審・外展組'
  }), { key: '外展組', label: '外展組' });
  assert.deepEqual(triage.subtypeOf({
    kind: 'staff_pending', key: 'u', label: '新人', detail: '工作人員帳號待核准'
  }), { key: '', label: '' });
  assert.deepEqual(triage.subtypeOf(null), { key: '', label: '' });
});

test('120 historical stock items fold into one group with date range', () => {
  const items = Array.from({ length: 120 }, (_, i) =>
    stock(i, `2026-0${1 + (i % 9)}-15T00:00:00Z`));
  items.push({ kind: 'form_new', key: 'f1', label: '活動報名', detail: '表單新收件' });
  items.push({
    kind: 'reconciliation_open', key: 'payment_unverified:9:card',
    label: '付款待查證', detail: '差異待處理・NT$500'
  });
  const groups = triage.groupItems(items);
  assert.equal(groups.length, 3);
  // Kind order first: form before reconciliation; within a kind the
  // larger group leads.
  assert.deepEqual(groups.map(g => [g.title, g.count]), [
    ['表單新收件・活動報名', 1],
    ['差異待處理・試劑未登記領用', 120],
    ['差異待處理・付款待查證', 1]
  ]);
  const folded = groups[1];
  assert.equal(folded.items.length, 120);
  assert.match(triage.dateRangeLabel(folded), /^最舊 .+・最新 .+$/);
  assert.equal(triage.dateRangeLabel(groups[0]), '');
  assert.deepEqual(triage.groupItems([]), []);
  assert.deepEqual(triage.groupItems(null), []);
});

test('group paging shows 10 at a time with remaining count', () => {
  const items = Array.from({ length: 120 }, (_, i) => stock(i));
  const first = triage.pageItems(items, triage.PAGE_SIZE);
  assert.equal(triage.PAGE_SIZE, 10);
  assert.equal(first.visible.length, 10);
  assert.equal(first.remaining, 110);
  assert.equal(first.nextShown, 20);
  const last = triage.pageItems(items, 115);
  assert.equal(last.visible.length, 115);
  assert.equal(last.remaining, 5);
  const all = triage.pageItems(items, 999);
  assert.equal(all.visible.length, 120);
  assert.equal(all.remaining, 0);
});

test('optimistic transition moves rows without mutating the snapshot', () => {
  const now = Date.parse('2026-12-19T00:00:00Z');
  const data = { items: [stock(1), stock(2)], deferred: [] };
  const snoozed = triage.transitionItem(data, stock(1), 'snoozed', 7, now);
  assert.deepEqual(snoozed.items.map(i => i.key), [stock(2).key]);
  assert.equal(snoozed.deferred.length, 1);
  assert.equal(snoozed.deferred[0].state, 'snoozed');
  assert.equal(triage.deferredLabel(snoozed.deferred[0], now), '延後 7 天');
  // Rollback snapshot is untouched.
  assert.equal(data.items.length, 2);
  assert.equal(data.deferred.length, 0);

  const dismissed = triage.transitionItem(snoozed, stock(2), 'dismissed', null, now);
  assert.equal(dismissed.items.length, 0);
  assert.equal(dismissed.deferred.length, 2);
  assert.equal(dismissed.deferred[1].state, 'dismissed');
  assert.equal(dismissed.deferred[1].snooze_until, undefined);

  const restored = triage.transitionItem(dismissed, stock(1), 'open', null, now);
  assert.deepEqual(restored.items.map(i => i.key), [stock(1).key]);
  assert.equal(restored.items[0].state, undefined);
  assert.equal(restored.items[0].snooze_until, undefined);
  assert.equal(restored.deferred.length, 1);

  // Unknown rows are a no-op copy, never a crash.
  const noop = triage.transitionItem(data, stock(99), 'dismissed', null, now);
  assert.equal(noop.items.length, 2);
  assert.notEqual(noop.items, data.items);
});

test('render folds groups, pages rows and keeps RPC semantics', () => {
  const js = read('assets/js/admin-triage.js');
  // Collapsed by default: expansion is opt-in per group.
  assert.match(js, /expanded: new Set\(\)/);
  assert.match(js, /aria-expanded/);
  assert.match(js, /載入更多（還有 \$\{page\.remaining\} 筆）/);
  // Skeleton + load error with retry instead of silently hiding.
  assert.match(js, /triage-skeleton/);
  assert.match(js, /aria-busy/);
  assert.match(js, /待處理佇列載入失敗/);
  assert.match(js, /重新載入/);
  // Same RPCs and payload as before; no batch marking, no new RPC.
  assert.match(js, /rpc\('triage_list', \{\}\)/);
  assert.match(js, /rpc\('triage_set_state', \{\s*p_kind: item\.kind, p_key: item\.key, p_state: state,\s*p_snooze_days: days \|\| null\s*\}\)/);
  assert.equal((js.match(/\.rpc\(/g) || []).length, 2);
  // Optimistic move happens before the RPC; failure rolls back.
  const setState = js.slice(js.indexOf('async function setState'),
    js.indexOf('function renderItem'));
  assert.ok(setState.indexOf('transitionItem') < setState.indexOf("rpc('triage_set_state'"));
  assert.match(setState, /操作未成功，已還原該筆/);
  assert.doesNotMatch(setState, /triage_list|load\(/);
  // 前往處理 behaviour is preserved.
  assert.match(js, /openPanel\(meta\.tab, meta\.target\)/);
});

test('group headers and skeleton keep 44px touch targets, tokens only', () => {
  const css = read('assets/css/admin-triage.css');
  const toggle = css.slice(css.indexOf('.triage-group-toggle'),
    css.indexOf('.triage-group-title'));
  assert.match(toggle, /min-height: var\(--touch-target\)/);
  assert.match(toggle, /width: 100%/);
  assert.match(css, /\.triage-group-title strong \{ overflow-wrap: anywhere; \}/);
  assert.match(css, /\.triage-skeleton-row \{[^}]*min-height: var\(--touch-target\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
});
