const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

function createDemoClient(role = 'administrator') {
  const layout = fs.readFileSync(path.join(__dirname, '..', '_layouts', 'admin-demo.html'), 'utf8');
  const match = layout.match(/<script>\s*([\s\S]*?)<\/script>/);
  assert.ok(match, 'Demo controller inline script must exist');
  const values = new Map();
  const localStorage = {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
  const document = {
    addEventListener() {},
    getElementById(id) { return id === 'demo-role' ? { value: role } : null; }
  };
  const window = { fetch: async () => ({ ok: true }) };
  const context = {
    window, document, localStorage, location: { href: 'https://demo.example.test/admin/demo/' },
    URL, Date, Math, Intl, Promise, Set, Map, JSON, String, Number, Object, Array, RegExp, Error
  };
  vm.runInNewContext(match[1], context, { filename: 'admin-demo-controller.js' });
  return window.questionnaireSupabase;
}

test('Demo POS runtime: open, checkout idempotently, void, and close a local shift', async () => {
  const client = createDemoClient();
  await client.auth.signInWithPassword({ email: 'admin@example.test' });
  const opened = await client.rpc('pos_open_shift', { p_location: '測試攤位', p_float: 100, p_content_id: null });
  assert.equal(opened.error, null);
  assert.ok(opened.data);
  const items = await client.rpc('pos_list_items');
  assert.equal(items.error, null);
  const badge = items.data.find(item => item.id === 'DEMO-POS-001');
  assert.equal(badge.on_hand, 18);
  const requestId = '12345678-1234-4234-8234-123456789abc';
  const args = { p_shift: opened.data, p_request_id: requestId, p_items: [{ item_id: badge.id, qty: 2 }], p_tender: 'cash', p_received: 500 };
  const first = await client.rpc('pos_checkout', args);
  assert.equal(first.error, null);
  assert.equal(first.data.total, 200);
  assert.equal(first.data.change, 300);
  const retry = await client.rpc('pos_checkout', args);
  assert.equal(retry.error, null);
  assert.equal(retry.data.receipt_no, first.data.receipt_no);
  const summary = await client.rpc('pos_shift_summary', { p_shift: opened.data });
  assert.equal(summary.data.sale_count, 1);
  assert.equal(summary.data.expected_cash, 300);
  const voided = await client.rpc('pos_void_sale', { p_sale: first.data.sale_id, p_reason: '測試作廢' });
  assert.equal(voided.error, null);
  const afterVoid = await client.rpc('pos_shift_summary', { p_shift: opened.data });
  assert.equal(afterVoid.data.void_count, 1);
  assert.equal(afterVoid.data.expected_cash, 100);
  const restored = await client.rpc('pos_list_items');
  assert.equal(restored.data.find(item => item.id === badge.id).on_hand, 18);
  const closed = await client.rpc('pos_close_shift', { p_shift: opened.data, p_counted: 100 });
  assert.equal(closed.error, null);
  assert.equal(closed.data.variance, 0);
  const current = await client.rpc('pos_current_shift');
  assert.equal(current.data, null);
});

test('Demo POS runtime: rejects duplicate open shifts, overselling, and unauthorized restock', async () => {
  const client = createDemoClient('staff');
  await client.auth.signInWithPassword({ email: 'staff@example.test' });
  const opened = await client.rpc('pos_open_shift', { p_location: '測試攤位', p_float: 0, p_content_id: null });
  assert.equal(opened.error, null);
  const duplicate = await client.rpc('pos_open_shift', { p_location: '另一攤位', p_float: 0, p_content_id: null });
  assert.equal(duplicate.error.code, '23505');
  const oversell = await client.rpc('pos_checkout', {
    p_shift: opened.data, p_request_id: '12345678-1234-4234-8234-123456789abc',
    p_items: [{ item_id: 'DEMO-POS-001', qty: 999 }], p_tender: 'cash', p_received: 999999
  });
  assert.equal(oversell.error.message, 'Insufficient stock');
  const restock = await client.rpc('pos_restock', { p_item: 'DEMO-POS-001', p_delta: 1, p_reason: 'restock' });
  assert.equal(restock.error.code, '42501');
});
