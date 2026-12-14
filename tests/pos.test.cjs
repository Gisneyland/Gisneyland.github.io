const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { setImmediate: nextTurn } = require('node:timers/promises');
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

function posHarness() {
  const events = {};
  const classes = new Set();
  const element = tag => ({
    tag, children: [], events: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, handler) { this.events[type] = handler; }
  });
  const panel = element('section');
  const pending = [];
  const calls = [];
  let summary = { expected_cash: 50, sale_count: 0, void_count: 0, sales: [] };
  let summaryError = null;
  const db = {
    auth: { onAuthStateChange() {} },
    rpc(name, args) {
      calls.push({ name, args });
      if (name === 'pos_current_shift') return Promise.resolve({ data: 'shift' });
      if (name === 'pos_list_items') return Promise.resolve({ data: [{ id: 'item', label: 'Item', price: 100, on_hand: 5 }] });
      if (name === 'pos_shift_summary') return Promise.resolve(summaryError ? { error: summaryError } : { data: summary });
      if (name === 'pos_checkout') return new Promise(resolve => pending.push(resolve));
      throw new Error(`Unexpected RPC: ${name}`);
    }
  };
  let printing = false;
  const document = {
    createElement: element,
    getElementById: () => panel,
    addEventListener(type, handler) { events[type] = handler; },
    body: { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } }
  };
  const window = { questionnaireSupabase: db, PosModel: model, print() { printing = classes.has('pos-print'); } };
  let uuid = 0;
  vm.runInNewContext(read('assets/js/admin-pos.js'), { document, window, crypto: { randomUUID: () => `request-${++uuid}` } });
  events.DOMContentLoaded();
  events['staff-profile-ready']({ detail: { account_role: 'administrator', approval_status: 'approved', privacy_consent_at: 'now' } });
  const all = (root = panel) => [root, ...root.children.flatMap(all)];
  const find = predicate => all().find(predicate);
  return { panel, pending, calls, classes, find, all, isPrinting: () => printing,
    setSummary: value => { summary = value; }, setSummaryError: value => { summaryError = value; } };
}

test('checkout freezes cart and tender, then refreshes summary without losing receipt', async () => {
  const h = posHarness();
  await nextTurn();
  const tile = h.find(node => node.className?.startsWith('pos-tile'));
  tile.events.click();
  h.find(node => node.ariaLabel === '轉帳').events.click();
  const go = h.find(node => node.ariaLabel === '結帳');
  const checkout = go.events.click();
  assert.equal(h.find(node => node.ariaLabel === '結帳').disabled, true);
  assert.equal(h.find(node => node.className?.startsWith('pos-tile')).disabled, true);
  tile.events.click();
  tile.events.contextmenu({ preventDefault() {} });
  go.events.click();
  assert.equal(h.pending.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.find(call => call.name === 'pos_checkout').args)), {
    p_shift: 'shift', p_request_id: 'request-1', p_items: [{ item_id: 'item', qty: 1 }], p_tender: 'transfer', p_received: null
  });
  h.setSummary({ expected_cash: 150, sale_count: 1, void_count: 0, sales: [{ id: 'sale', receipt_no: 'P1', total: 100 }] });
  h.pending.shift()({ data: { receipt_no: 'P1', total: 100, change: 0 } });
  await checkout;
  assert.equal(h.find(node => node.ariaLabel === '清點現金').placeholder, '應有現金 $150');
  assert.ok(h.find(node => node.ariaLabel === '作廢'));
  assert.ok(h.find(node => node.textContent === '本班 1 筆 · 作廢 0'));
  assert.ok(h.find(node => node.className === 'pos-done pos-receipt'));
  assert.ok(h.find(node => node.textContent === '4'));
  const style = h.find(node => node.tag === 'style').textContent;
  assert.match(style, /body\.pos-print \*\{visibility:hidden\}/);
  assert.doesNotMatch(style, /@media print\{body \*/);
  h.find(node => node.ariaLabel === '列印收據').events.click();
  assert.equal(h.isPrinting(), true);
  assert.equal(h.classes.has('pos-print'), false);
});

test('checkout retries keep the request ID unless the transaction changes; summary errors can be retried', async () => {
  const h = posHarness();
  await nextTurn();
  h.find(node => node.className?.startsWith('pos-tile')).events.click();
  h.find(node => node.ariaLabel === '轉帳').events.click();
  let checkout = h.find(node => node.ariaLabel === '結帳').events.click();
  h.pending.shift()({ error: { code: 'network', message: 'Network error' } });
  await checkout;
  checkout = h.find(node => node.ariaLabel === '結帳').events.click();
  assert.equal(h.calls.filter(call => call.name === 'pos_checkout')[1].args.p_request_id, 'request-1');
  h.pending.shift()({ error: { code: 'network', message: 'Network error' } });
  await checkout;
  h.find(node => node.ariaLabel === '其他').events.click();
  checkout = h.find(node => node.ariaLabel === '結帳').events.click();
  assert.equal(h.calls.filter(call => call.name === 'pos_checkout')[2].args.p_request_id, 'request-2');
  h.setSummaryError({ code: 'network', message: 'Network error' });
  h.pending.shift()({ data: { receipt_no: 'P1', total: 100, change: 0 } });
  await checkout;
  assert.equal(h.find(node => node.ariaLabel === '清點現金').placeholder, '無法更新應有現金');
  assert.ok(h.find(node => node.className === 'pos-done pos-receipt'));
  h.setSummaryError(null);
  h.setSummary({ expected_cash: 50, sale_count: 1, void_count: 0, sales: [] });
  await h.find(node => node.textContent === '重新載入摘要').events.click();
  assert.ok(h.find(node => node.textContent === '本班 1 筆 · 作廢 0'));
});

test('void locks the shift before the sale and rejects closed shifts', () => {
  const body = sql.slice(sql.indexOf('create or replace function public.pos_void_sale'), sql.indexOf('create or replace function public.pos_restock'));
  assert.match(body, /from public\.pos_shifts where id = shift_id for update;[\s\S]*shift_closed_at is not null[\s\S]*from public\.pos_sales where id = p_sale for update/);
});
