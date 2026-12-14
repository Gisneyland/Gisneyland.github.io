const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const model = require('../assets/js/pos-model.js');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const sql = read('supabase/migrations/202612170001_pos.sql');

test('cart never exceeds stock and removes lines at zero', () => {
  let cart = model.add({}, 'a', 2);
  cart = model.add(cart, 'a', 2);
  assert.deepEqual({ ...model.add(cart, 'a', 2) }, { a: 2 });
  assert.deepEqual({ ...model.add(cart, 'a', 2, -2) }, {});
  assert.deepEqual(model.lines({ a: 2 }), [{ item_id: 'a', qty: 2 }]);
});

test('totals, quick cash and change', () => {
  const items = [{ id: 'a', price: 120 }, { id: 'b', price: 35 }];
  assert.equal(model.total({ a: 2, b: 1, gone: 5 }, items), 275);
  assert.deepEqual(model.quickCash(275), [275, 300, 500, 1000]);
  assert.deepEqual(model.quickCash(0), []);
  assert.equal(model.change(300, 275), 25);
  assert.equal(model.change(200, 275), null);
  assert.equal(model.variance(1275, 1270), -5);
  assert.equal(model.stockLevel(3), 'low');
  assert.equal(model.stockLevel(0), 'out');
});

test('POS sales stay out of the questionnaire-linked cash ledger', () => {
  assert.doesNotMatch(sql, /cash_ledger/);
  assert.match(sql, /unique \(cashier_id, request_id\)/);
  assert.match(sql, /pos_shifts_one_open_idx/);
});

test('every POS function is definer-safe and not callable by anon', () => {
  const functions = sql.match(/create or replace function public\.\w+/g);
  assert.equal(functions.length, 10);
  assert.equal((sql.match(/set search_path = pg_catalog/g) || []).length, functions.length);
  assert.match(sql, /revoke all on function[\s\S]*from public, anon, authenticated, service_role/);
  assert.doesNotMatch(sql, /grant execute on function public\.require_pos_staff/);
});

test('checkout locks items, blocks overselling and voids need an administrator', () => {
  assert.match(sql, /for update;\s*if not found or not item_row\.enabled/);
  assert.match(sql, /Insufficient stock/);
  assert.match(sql, /pos_void_sale[\s\S]*<> 'administrator'/);
  assert.match(sql, /Stock cannot go below zero/);
});

test('admin shell exposes the register to staff and loads the model first', () => {
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('pos-model.js') < layout.indexOf('admin-pos.js'));
  assert.match(read('pages/admin/index.html'), /id="admin-panel-pos"/);
  assert.match(read('assets/js/admin.js'), /\['admin-tab-pos', canReceiveCash\]/);
});
