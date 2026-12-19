const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const imp = require('../assets/js/admin-import.js');
const read = path => fs.readFileSync(path, 'utf8');

test('parseCsv handles BOM, quotes, CRLF and semicolons', () => {
  const parsed = imp.parseCsv('﻿信箱,姓名,備註\r\n"a@example.org","王,小明","說""好"""\r\nb@example.org,李小華,\r\n');
  assert.deepEqual(parsed.headers, ['信箱', '姓名', '備註']);
  assert.deepEqual(parsed.rows[0], ['a@example.org', '王,小明', '說"好"']);
  const semi = imp.parseCsv('產品名稱;類別\n徽章;義賣品\n');
  assert.deepEqual(semi.headers, ['產品名稱', '類別']);
  assert.deepEqual(semi.rows, [['徽章', '義賣品']]);
});

test('parseCsv rejects empty, header-only, duplicate headers, oversize', () => {
  assert.match(imp.parseCsv('').error, /空/);
  assert.match(imp.parseCsv('信箱\n').error, /資料列/);
  assert.match(imp.parseCsv('信箱,信箱\na@b.co,c@d.co\n').error, /重複/);
  assert.match(imp.parseCsv('"未關閉\n').error, /引號/);
  const big = `信箱\n${Array.from({ length: 501 }, (_, i) => `u${i}@example.org`).join('\n')}\n`;
  assert.match(imp.parseCsv(big).error, /500/);
});

test('guessMapping matches Chinese and English aliases once each', () => {
  assert.deepEqual(
    imp.guessMapping('volunteer', ['Name', 'E-mail', '手機', '備註']),
    { email: 1, name: 0, phone: 2 });
  assert.deepEqual(
    imp.guessMapping('product', ['價格', '名稱', 'category', '單位', '狀態']),
    { label: 1, category: 2, unit: 3, price: 0, enabled: 4 });
  // A column claimed by a required field is not reused.
  assert.equal(imp.guessMapping('product', ['名稱']).category, -1);
});

test('volunteer validation: duplicates by email and phone, errors', () => {
  const parsed = imp.parseCsv([
    '信箱,姓名,電話',
    'new@example.org,新人,0912000111',
    'NEW@example.org,重複,0922000222',
    'invited@example.org,已邀請,0933000333',
    'family@example.org,家人,0912-000-111',
    'member-phone@example.org,同電話,0987654321',
    'not-an-email,壞信箱,0912',
    'bad-phone@example.org,壞電話,123'
  ].join('\n'));
  const mapping = imp.guessMapping('volunteer', parsed.headers);
  const results = imp.validateRows('volunteer',
    imp.applyMapping('volunteer', parsed, mapping),
    { invitedEmails: ['invited@example.org'], memberPhones: ['0987 654 321'] });
  assert.deepEqual(results.map(r => r.status),
    ['ok', 'duplicate', 'duplicate', 'duplicate', 'duplicate', 'error', 'error']);
  // Phone duplicates are the only overridable kind.
  assert.deepEqual(results.map(r => r.overridable),
    [false, false, false, true, true, false, false]);
  assert.deepEqual(imp.summarize(results), { ok: 1, duplicate: 4, error: 2 });
  assert.match(results[2].reasons.join(), /已邀請/);
  // Email duplicate + phone duplicate together: not overridable.
  const both = imp.validateRows('volunteer', [
    { row: 2, values: { email: 'a@example.org', name: '', phone: '0912000111' } },
    { row: 3, values: { email: 'a@example.org', name: '', phone: '0912000111' } }
  ], {});
  assert.equal(both[1].status, 'duplicate');
  assert.equal(both[1].overridable, false);
});

test('product validation: category, price, duplicate name in category', () => {
  const parsed = imp.parseCsv([
    '產品名稱,類別,單位,義賣價,狀態',
    '新徽章,義賣品,個,100,啟用',
    '新徽章,義賣品,個,100,啟用',
    '舊徽章,義賣品,個,,停用',
    '同名不同類,文宣品,張,50,啟用',
    '無類別產品,不存在,個,10,啟用',
    '停用類產品,已停用類,個,10,啟用',
    '壞價格,義賣品,個,-5,啟用',
    ',義賣品,個,10,啟用'
  ].join('\n'));
  const mapping = imp.guessMapping('product', parsed.headers);
  const results = imp.validateRows('product',
    imp.applyMapping('product', parsed, mapping),
    {
      categories: [
        { label: '義賣品', enabled: true },
        { label: '文宣品', enabled: true },
        { label: '已停用類', enabled: false }
      ],
      existing: [{ label: '舊徽章', category: '義賣品' }]
    });
  assert.deepEqual(results.map(r => r.status),
    ['ok', 'duplicate', 'duplicate', 'ok', 'error', 'error', 'error', 'error']);
});

test('preview masking never shows full email or phone', () => {
  assert.equal(imp.maskEmail('ming.wang@example.org'), 'm•••@example.org');
  assert.equal(imp.maskPhone('0912-345-678'), '0912•••678');
  assert.equal(imp.maskPhone('123'), '•••');
});

test('problemCsv carries reasons and guards spreadsheet formulas', () => {
  const csv = imp.problemCsv('product', [
    { row: 2, values: { label: '=SUM(A1)', category: '義賣品', unit: '個', price: '', enabled: '' },
      status: 'error', reasons: ['測試'] },
    { row: 3, values: { label: '好產品', category: '義賣品' }, status: 'ok', reasons: [] }
  ]);
  assert.match(csv, /列,產品名稱,類別,單位,義賣價,狀態,狀態,原因/);
  assert.match(csv, /'=SUM\(A1\)/);
  assert.doesNotMatch(csv, /好產品/);
});

test('wiring: layout, entry points and permission gates', () => {
  const layout = read('_layouts/admin.html');
  assert.match(layout, /admin-import\.css/);
  assert.match(layout, /admin-import\.js/);
  const rc = read('assets/js/admin-resource-center.js');
  assert.match(rc, /AdminImport\.open\(\{\s*kind: 'product'/);
  // Product entry sits inside the canProduct block.
  assert.ok(rc.indexOf("kind: 'product'") > rc.indexOf('if (canProduct)'));
  const volunteers = read('assets/js/admin-volunteers.js');
  assert.match(volunteers, /group\.access === 'staff'/);
  assert.match(volunteers, /kind: 'volunteer'/);
  const board = read('assets/js/volunteer-board.js');
  assert.match(board, /volunteer_invite_duplicate_check/);
  assert.match(board, /已是本組成員/);
});

test('wizard masks preview, caps rows and confirms before import', () => {
  const js = read('assets/js/admin-import.js');
  assert.match(js, /maskEmail\(value\)/);
  assert.match(js, /maskPhone\(value\)/);
  assert.match(js, /MAX_ROWS = 500/);
  assert.match(js, /confirmDialog/);
  assert.match(js, /import_revert_batch/);
  assert.match(js, /problemCsv/);
  // Name/phone are never sent as stored fields: volunteer payload is
  // email + phone-for-dedupe only, no name.
  assert.match(js, /email: r\.email, phone: r\.phone/);
  assert.doesNotMatch(js, /name: r\.name/);
  const css = read('assets/css/admin-import.css');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.match(css, /min-height: var\(--touch-target\)/);
  assert.match(css, /@media \(max-width: 640px\)/);
});

test('migration: RPC gates, dedupe, revert and audit without PII', () => {
  const sql = read('supabase/migrations/202612190004_import_wizard.sql');
  assert.match(sql, /create table if not exists public\.import_batches/);
  assert.match(sql, /revoke all on public\.import_batches, public\.import_batch_items/);
  assert.match(sql, /has_admin_permission\('inventory\.manage'\)/);
  assert.match(sql, /volunteer_group_access\(p_group, auth\.uid\(\)\) is distinct from 'staff'/);
  assert.match(sql, /已是本組成員/);
  assert.match(sql, /同類別已有同名產品/);
  assert.match(sql, /foreign_key_violation/);
  assert.match(sql, /import_audit/);
  // Batch audit stores counts only; name/phone columns do not exist.
  assert.doesNotMatch(sql, /display_name|full_name/);
  assert.match(sql, /grant execute on function public\.import_products/);
});
