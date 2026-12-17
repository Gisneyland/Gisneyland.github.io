const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = p => fs.readFileSync(p, 'utf8');

test('residuals: definition lists replace pipe sentences in inventory/reconciliation', () => {
  assert.match(read('assets/js/admin-ui.js'), /function definitionList/);
  assert.match(read('assets/js/reconciliation-model.js'), /describeItemPairs/);
  const inv = read('assets/js/admin-kit-inventory.js');
  assert.ok((inv.match(/definitionList/g) || []).length >= 4);
  assert.doesNotMatch(inv, /join\('｜'\)/);
  const rec = read('assets/js/admin-reconciliation.js');
  assert.ok((rec.match(/definitionList/g) || []).length >= 3);
  assert.doesNotMatch(rec, /describeItem\(item\)/);
  assert.match(read('assets/css/admin-mobile.css'), /\.admin-defs \{/);
});

test('residuals: quick filters wrap, checkbox aligned, segmented nowrap', () => {
  const css = read('assets/css/admin-mobile.css');
  assert.match(css, /\.records-quick-filters \{\s+flex-wrap: wrap/);
  assert.match(css, /\.records-table input\[type="checkbox"\]/);
  assert.match(css, /#screening-map-toggle \{ white-space: nowrap/);
  assert.match(css, /\.content-segmented-control button \{ white-space: nowrap/);
});

test('residuals: toolbar single scroll row, signature label, subnav, drawer', () => {
  const css = read('assets/css/admin-mobile.css');
  assert.match(css, /\.site-content-toolbar, \.content-workspace-navigation \{/);
  assert.match(css, /\.attendance-subnav \{/);
  assert.match(css, /max-height: 52vh/);
  const att = read('assets/js/admin-attendance.js');
  assert.match(att, /signature-label/);
  assert.match(att, /attendance-subnav/);
});

test('review: definitionList skips null/empty but keeps 0', () => {
  const vm = require('node:vm');
  const make = tag => ({
    tag, children: [], textContent: '', className: '',
    append(...kids) { this.children.push(...kids); }
  });
  const sandbox = { window: {}, document: { createElement: make } };
  vm.runInNewContext(read('assets/js/admin-ui.js'), sandbox);
  const dl = sandbox.window.AdminUI.definitionList(
    [['可用', 0], ['提醒', null], ['備註', ''], ['未定', undefined], ['批號', 'L1']]);
  assert.deepEqual(dl.children.map(n => [n.tag, n.textContent]),
    [['dt', '可用'], ['dd', '0'], ['dt', '批號'], ['dd', 'L1']]);
});

test('review: describeItemPairs per kind and describeItem composed from pairs', () => {
  const model = require('../assets/js/reconciliation-model.js');
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'stock_unrecorded', response_id: 7, subject: 'hiv', paid: true }),
    [['問卷', '#7'], ['篩檢', 'HIV'], ['付款', '已確認付款，優先處理']]);
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'stock_unrecorded', response_id: 7, subject: 'syphilis', paid: false })[2],
    ['付款', null]);
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'payment_unverified', response_id: 8, subject: 'hiv', amount: null }),
    [['問卷', '#8'], ['篩檢', 'HIV'], ['問卷捐款', '—']]);
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'receipt_unlinked', subject: 'R-1', amount: 500 }),
    [['收據', 'R-1'], ['淨額', 'NT$500']]);
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'cash_amount_mismatch', response_id: 9, amount: 300 }),
    [['問卷', '#9'], ['收據淨額', 'NT$300']]);
  assert.equal(model.describeItem(
    { item_kind: 'stock_unrecorded', response_id: 7, subject: 'hiv', paid: true }),
    '問卷 #7｜HIV｜付款 已確認付款，優先處理');
  assert.equal(model.describeItem(
    { item_kind: 'receipt_unlinked', subject: 'R-1', amount: 500 }),
    '收據 R-1｜淨額 NT$500');
});

test('review: drawer keeps primaries, desktop subnav, fade state, 44px checkbox, tokens', () => {
  const css = read('assets/css/admin-mobile.css');
  assert.doesNotMatch(css, /is-more-open[^{]*\{[^}]*display: none/);
  assert.doesNotMatch(css, /margin-bottom: 3\.6rem/);
  assert.match(css, /grid-template-columns: repeat\(10/);
  assert.match(css, /^\.attendance-subnav \{/m);
  assert.match(css, /^\.signature-label \{/m);
  assert.match(css, /scroll-margin-top/);
  assert.match(css, /\.is-scrollable:not\(\.is-at-end\)/);
  assert.match(css, /\.admin-check-label \{[^}]*min-height: var\(--touch-target\)/s);
  assert.doesNotMatch(css, /var\(--[a-z-]+, #/);
  const att = read('assets/js/admin-attendance.js');
  assert.ok(att.indexOf('stampSection(panel)') < att.indexOf('attendance-subnav'));
  assert.match(read('assets/js/admin-content.js'), /is-at-end/);
});
