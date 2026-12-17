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
  assert.match(css, /max-height: 38vh/);
  const att = read('assets/js/admin-attendance.js');
  assert.match(att, /signature-label/);
  assert.match(att, /attendance-subnav/);
});
