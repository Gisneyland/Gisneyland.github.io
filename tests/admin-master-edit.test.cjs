const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const model = require('../assets/js/resource-center-model.js');
const migration = fs.readFileSync('supabase/migrations/202612180009_accounting_codes_112_version.sql', 'utf8');
const resourceCenter = fs.readFileSync('assets/js/admin-resource-center.js', 'utf8');
const adminUi = fs.readFileSync('assets/js/admin-ui.js', 'utf8');

test('accounting codes group by first digit in standard order', () => {
  const groups = model.groupCodes([
    { code: '6111' }, { code: '1113' }, { code: '2171' }, { code: '1111' },
    { code: '723A' }, { code: '410101' }, { code: '4111' }
  ]);
  assert.deepEqual(groups.map(g => `${g.prefix} ${g.label}`),
    ['1 資產', '2 負債', '4 營業收入', '6 營業費用', '7 營業外收益及費損']);
  assert.deepEqual(groups[0].codes.map(c => c.code), ['1111', '1113']);
  // Legacy 6-digit seed codes still group by their first digit.
  assert.deepEqual(groups[2].codes.map(c => c.code), ['410101', '4111']);
});

test('version labels describe 112, 117, custom and legacy codes', () => {
  assert.equal(model.versionLabel({ standard_version: '112' }), '112 年度版');
  assert.match(model.versionLabel({ standard_version: '117' }), /未啟用/);
  assert.equal(model.versionLabel({ standard_version: '增列' }), '中心增列');
  assert.equal(model.versionLabel({ standard_version: '舊種子' }), '舊科目');
  assert.equal(model.versionLabel({}), '');
});

test('CSV export escapes commas, quotes, newlines and formulas, with BOM', () => {
  const csv = model.buildCsv(['名稱', '備註'], [
    ['現金,銀行', '他說"好"'],
    ['=SUM(A1)', '第一行\n第二行'],
    [null, 42]
  ]);
  assert.ok(csv.startsWith('﻿'));
  assert.match(csv, /"現金,銀行","他說""好""/);
  assert.match(csv, /'=SUM\(A1\)/);
  assert.match(csv, /"第一行\n第二行"/);
  assert.match(csv, /,42\r\n$/);
});

test('validateMaster shapes payloads and rejects bad input per entity', () => {
  assert.deepEqual(
    model.validateMaster('account', { label: ' 現金 ', kind: 'cash', accounting_code: '1111' }).payload,
    { label: '現金', kind: 'cash', accounting_code: '1111' });
  assert.ok(model.validateMaster('account', { label: '', kind: 'cash' }).error);
  assert.ok(model.validateMaster('account', { label: 'x', kind: 'nope' }).error);
  // Code edit only ever changes the label; the code itself is identity.
  assert.deepEqual(model.validateMaster('code', { label: '應付帳款', code: '9999' }).payload,
    { label: '應付帳款' });
  assert.deepEqual(
    model.validateMaster('category', { label: '義賣', color: '#A1B2C3' }).payload,
    { label: '義賣', color: '#a1b2c3' });
  assert.ok(model.validateMaster('category', { label: '義賣', color: 'red' }).error);
  assert.deepEqual(
    model.validateMaster('item', { label: '徽章', unit: '個', category_id: 'c1', price: '' }).payload,
    { label: '徽章', unit: '個', category_id: 'c1', price: null, sellable: false });
  assert.deepEqual(
    model.validateMaster('item', { label: '徽章', unit: '個', category_id: 'c1', price: '150' }).payload,
    { label: '徽章', unit: '個', category_id: 'c1', price: 150, sellable: true });
  assert.ok(model.validateMaster('item', { label: '徽章', unit: '個', category_id: 'c1', price: '-1' }).error);
  assert.ok(model.validateMaster('item', { label: '徽章', unit: '個', category_id: '', price: '' }).error);
  assert.deepEqual(
    model.validateMaster('material', { label: '表單', kind: 'form', url: '' }).payload,
    { label: '表單', kind: 'form', url: null });
  assert.ok(model.validateMaster('material', { label: '表單', kind: 'form', url: 'http://x.test' }).error);
});

test('112 version migration keeps history and is re-runnable', () => {
  assert.match(migration, /add column if not exists standard_version/);
  assert.match(migration, /add column if not exists successor_code/);
  assert.match(migration, /references public\.accounting_codes\(code\) on update cascade/);
  // 112 codes enabled with successors pointing at the 117 codes.
  for (const [from, to] of [['2171', '2181'], ['2222', '2162'], ['2392', '2402']]) {
    assert.match(migration, new RegExp(`'${from}'.*true`));
    assert.match(migration, new RegExp(`when '${from}' then '${to}'`));
  }
  // 117 codes retained but disabled; nothing is deleted.
  assert.match(migration, /\('2181', '應付帳款', false\)/);
  assert.doesNotMatch(migration, /delete from/i);
  assert.match(migration, /on conflict \(code\) do update/);
});

test('master lists hide disabled by default and account codes stay grouped', () => {
  const masterList = fs.readFileSync('assets/js/admin-master-list.js', 'utf8');
  assert.match(masterList, /顯示已停用/);
  assert.match(masterList, /row\.enabled/);
  assert.match(masterList, /buildCsv/);
  // Account code picker only offers enabled codes (plus current value).
  assert.match(resourceCenter, /codeGroups\(enabledCodes\)/);
  assert.match(resourceCenter, /112 年度版；117 年度版對照科目已保留、未啟用/);
  // Edit drawer asks before discarding unsaved changes.
  assert.match(adminUi, /有未儲存的變更/);
  assert.match(adminUi, /editDrawer/);
});
