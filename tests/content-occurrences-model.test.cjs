'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../assets/js/content-occurrences-model.js');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('content occurrence index groups rows once by series and ignores invalid rows', () => {
  const a1 = { series_id: 'a', occurrence_date: '2027-01-01' };
  const a2 = { series_id: 'a', occurrence_date: '2027-01-08' };
  const b1 = { series_id: 'b', occurrence_date: '2027-01-02' };
  const grouped = model.groupBySeries([a1, null, { occurrence_date: '2027-01-03' }, b1, a2]);
  assert.deepEqual(grouped.get('a'), [a1, a2]);
  assert.deepEqual(grouped.get('b'), [b1]);
  assert.equal(grouped.has(undefined), false);
  assert.deepEqual(model.groupBySeries(null), new Map());
});

test('admin content attaches occurrence overrides through the index, not repeated full scans', () => {
  const source = read('assets/js/admin-content.js');
  assert.match(source, /ContentOccurrencesModel\\.groupBySeries\\(overrides\\)/);
  assert.match(source, /overridesBySeries\\.get\\(record\\.id\\) \\|\\| \\[\\]/);
  assert.doesNotMatch(source, /overrides\\.filter\\(item => item\\.series_id === record\\.id\\)/);
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('content-occurrences-model.js') < layout.indexOf('admin-content.js'));
});
