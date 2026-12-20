const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { setImmediate: nextTurn } = require('node:timers/promises');
const model = require('../assets/js/pos-model.js');
const { readAdminHtml } = require('./admin-html.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const sql = read('supabase/migrations/202612170002_pos.sql');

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
  assert.match(readAdminHtml(), /id="admin-panel-pos"/);
  assert.match(read('assets/js/admin.js'), /\['admin-subtab-pos', canReceiveCash\]/);
});

function posHarness(options = {}) {
  const events = {};
  const classes = new Set();
  const element = tag => ({
    tag, children: [], events: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, handler) { this.events[type] = handler; },
    setAttribute() {}
  });
  const panel = element('section');
  const pending = [];
  const calls = [];
  let authChange;
  let summary = { expected_cash: 50, sale_count: 0, void_count: 0, sales: [] };
  let summaryError = null;
  const db = {
    auth: { onAuthStateChange(handler) { authChange = handler; } },
    rpc(name, args) {
      calls.push({ name, args });
      const overridden = options.rpc?.(name, args);
      if (overridden !== undefined) return overridden;
      if (name === 'pos_current_shift') return Promise.resolve({ data: 'shift' });
      if (name === 'pos_list_items') return Promise.resolve({ data: options.items || [{ id: 'item', label: 'Item', price: 100, on_hand: 5 }] });
      if (name === 'pos_shift_summary') return Promise.resolve(summaryError ? { error: summaryError } : { data: summary });
      if (name === 'pos_checkout') return new Promise(resolve => pending.push(resolve));
      throw new Error(`Unexpected RPC: ${name}`);
    },
    from() { return { select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return options.events?.() || Promise.resolve({ data: [] }); } }; }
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
  vm.runInNewContext(read('assets/js/admin-ui.js'), { document, window });
  vm.runInNewContext(read('assets/js/admin-pos.js'), { document, window, crypto: { randomUUID: () => `request-${++uuid}` } });
  events.DOMContentLoaded();
  events['staff-profile-ready']({ detail: { account_role: 'administrator', approval_status: 'approved', privacy_consent_at: 'now' } });
  const all = (root = panel) => [root, ...root.children.flatMap(all)];
  const find = predicate => all().find(predicate);
  return { panel, pending, calls, classes, find, all, isPrinting: () => printing,
    profile: detail => events['staff-profile-ready']({ detail }),
    auth: (event, session) => authChange(event, session),
    setSummary: value => { summary = value; }, setSummaryError: value => { summaryError = value; } };
}

test('free items can be cleared or checked out with zero cash, but empty carts cannot', async () => {
  const h = posHarness({ items: [{ id: 'item', label: 'Free', price: 0, on_hand: 5 }] });
  await nextTurn();
  assert.equal(h.find(node => node.ariaLabel === '結帳').disabled, true);
  h.find(node => node.className?.startsWith('pos-tile')).events.click();
  assert.equal(h.find(node => node.ariaLabel === '清空').disabled, false);
  assert.equal(h.find(node => node.ariaLabel === '結帳').disabled, false);
  h.find(node => node.ariaLabel === '清空').events.click();
  assert.equal(h.find(node => node.ariaLabel === '結帳').disabled, true);
  h.find(node => node.className?.startsWith('pos-tile')).events.click();
  const checkout = h.find(node => node.ariaLabel === '結帳').events.click();
  const args = h.calls.find(call => call.name === 'pos_checkout').args;
  assert.equal(args.p_received, 0);
  assert.equal(args.p_tender, 'cash');
  assert.deepEqual(JSON.parse(JSON.stringify(args.p_items)), [{ item_id: 'item', qty: 1 }]);
  h.pending.shift()({ data: { receipt_no: 'free', total: 0, change: 0 } });
  await checkout;
  assert.equal(h.find(node => node.ariaLabel === '結帳').disabled, true);
  h.find(node => node.className?.startsWith('pos-tile')).events.click();
  h.find(node => node.ariaLabel === '轉帳').events.click();
  const transfer = h.find(node => node.ariaLabel === '結帳').events.click();
  assert.equal(h.calls.filter(call => call.name === 'pos_checkout')[1].args.p_received, null);
  h.pending.shift()({ data: { receipt_no: 'free2', total: 0, change: 0 } });
  await transfer;
});

test('profile changes invalidate delayed shift and item loads and identity changes clear the panel', async () => {
  let resolveShift;
  let resolveItems;
  let shiftCalls = 0;
  const h = posHarness({ rpc(name) {
    if (name === 'pos_current_shift' && ++shiftCalls === 1) return new Promise(resolve => { resolveShift = resolve; });
    if (name === 'pos_list_items') return new Promise(resolve => { resolveItems = resolve; });
  } });
  h.profile({ account_role: 'administrator', approval_status: 'approved', privacy_consent_at: 'now' });
  await nextTurn();
  resolveShift({ data: 'old-shift' });
  await nextTurn();
  assert.equal(h.calls.filter(call => call.name === 'pos_list_items').length, 1);
  h.auth('SIGNED_IN', { user: { id: 'first' } });
  h.auth('SIGNED_IN', { user: { id: 'second' } });
  resolveItems({ data: [{ id: 'item', label: 'stale', price: 0, on_hand: 1 }] });
  await nextTurn();
  assert.equal(h.panel.children.length, 0);
});

test('auth callbacks compare with the current profile even when the profile arrives first', async () => {
  let resolveItems;
  const h = posHarness({ rpc(name) {
    if (name === 'pos_list_items') return new Promise(resolve => { resolveItems = resolve; });
  } });
  h.profile({ user_id: 'old', account_role: 'administrator', approval_status: 'approved', privacy_consent_at: 'now' });
  await nextTurn();
  h.auth('INITIAL_SESSION', { user: { id: 'new' } });
  resolveItems({ data: [{ id: 'item', label: 'stale', price: 0, on_hand: 1 }] });
  await nextTurn();
  assert.equal(h.panel.children.length, 0);

  const matching = posHarness();
  matching.profile({ user_id: 'new', account_role: 'administrator', approval_status: 'approved', privacy_consent_at: 'now' });
  await nextTurn();
  matching.auth('INITIAL_SESSION', { user: { id: 'new' } });
  assert.ok(matching.find(node => node.ariaLabel === '結帳'));

  matching.auth('SIGNED_IN', { user: { id: 'old' } });
  matching.profile({ user_id: 'new', account_role: 'administrator', approval_status: 'approved', privacy_consent_at: 'now' });
  await nextTurn();
  matching.auth('SIGNED_IN', { user: { id: 'new' } });
  assert.ok(matching.find(node => node.ariaLabel === '結帳'));
});

test('delayed open-shift events and alerts cannot render after profile reset', async () => {
  let resolveEvents;
  let resolveAlerts;
  let eventsCalls = 0;
  const h = posHarness({
    rpc(name) {
      if (name === 'pos_current_shift') return Promise.resolve({ data: null });
      if (name === 'pos_open_shift_alerts') return new Promise(resolve => { resolveAlerts = resolve; });
    },
    events() {
      if (++eventsCalls === 1) return new Promise(resolve => { resolveEvents = resolve; });
      return Promise.resolve({ data: [] });
    }
  });
  await nextTurn();
  h.profile({ account_role: 'administrator', approval_status: 'approved', privacy_consent_at: 'now' });
  await nextTurn();
  resolveEvents({ data: [{ id: 'old', title: 'stale' }] });
  await nextTurn();
  assert.equal(h.find(node => node.textContent === 'stale'), undefined);
  h.auth('SIGNED_OUT', null);
  resolveAlerts({ data: 2 });
  await nextTurn();
  assert.equal(h.panel.children.length, 0);
});

test('pending mutations and checkout cannot reload or render after profile changes', async () => {
  let resolveRestock;
  const h = posHarness({ rpc(name) {
    if (name === 'pos_restock') return new Promise(resolve => { resolveRestock = resolve; });
  } });
  await nextTurn();
  const restockForm = h.all().find(node => node.tag === 'form' && node.children.some(child => child.ariaLabel === '補貨'));
  const restockRequest = restockForm.events.submit({ preventDefault() {} });
  h.find(node => node.className?.startsWith('pos-tile')).events.click();
  h.find(node => node.ariaLabel === '轉帳').events.click();
  const checkout = h.find(node => node.ariaLabel === '結帳').events.click();
  h.profile(null);
  resolveRestock({ data: null });
  h.pending.shift()({ data: { receipt_no: 'old', total: 100, change: 0 } });
  await Promise.all([restockRequest, checkout]);
  assert.equal(h.panel.children.length, 0);
  assert.equal(h.calls.filter(call => call.name === 'pos_current_shift').length, 1);
});

test('a close-shift reload cannot append a notice after the profile is cleared', async () => {
  let shifts = 0;
  let resolveReload;
  const h = posHarness({ rpc(name) {
    if (name === 'pos_current_shift' && ++shifts === 2) return new Promise(resolve => { resolveReload = resolve; });
    if (name === 'pos_close_shift') return Promise.resolve({ data: { expected_cash: 50, counted_cash: 50 } });
  } });
  await nextTurn();
  const closeForm = h.all().find(node => node.tag === 'form' && node.children.some(child => child.ariaLabel === '結班'));
  const close = closeForm.events.submit({ preventDefault() {} });
  await nextTurn();
  h.profile(null);
  resolveReload({ data: null });
  await close;
  assert.equal(h.panel.children.length, 0);
});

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
  const style = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'assets/css/admin-pos.css'), 'utf8');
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

test('no-op cart taps keep the checkout request ID for a lost-response retry', async () => {
  const h = posHarness({ items: [
    { id: 'item', label: 'Item', price: 100, on_hand: 5 },
    { id: 'other', label: 'Other', price: 50, on_hand: 5 }
  ] });
  await nextTurn();
  const tiles = () => h.all().filter(node => node.className?.startsWith('pos-tile'));
  tiles()[0].events.click();
  h.find(node => node.ariaLabel === '轉帳').events.click();
  let checkout = h.find(node => node.ariaLabel === '結帳').events.click();
  h.pending.shift()({ error: { code: 'network', message: 'Network error' } });
  await checkout;
  // Right-clicking a product that is not in the cart changes nothing.
  tiles()[1].events.contextmenu({ preventDefault() {} });
  checkout = h.find(node => node.ariaLabel === '結帳').events.click();
  assert.equal(h.calls.filter(call => call.name === 'pos_checkout')[1].args.p_request_id, 'request-1');
  h.pending.shift()({ error: { code: 'network', message: 'Network error' } });
  await checkout;
  // A real quantity change still starts a new request.
  tiles()[0].events.click();
  checkout = h.find(node => node.ariaLabel === '結帳').events.click();
  assert.equal(h.calls.filter(call => call.name === 'pos_checkout')[2].args.p_request_id, 'request-2');
  h.pending.shift()({ error: { code: 'network', message: 'Network error' } });
  await checkout;
});
