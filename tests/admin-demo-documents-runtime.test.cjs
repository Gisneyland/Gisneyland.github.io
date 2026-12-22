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
  vm.runInNewContext(match[1], {
    window, document, localStorage, location: { href: 'https://demo.example.test/admin/demo/' },
    URL, Date, Math, Intl, Promise, Set, Map, JSON, String, Number, Object, Array, RegExp, Error
  }, { filename: 'admin-demo-controller.js' });
  return window.questionnaireSupabase;
}

test('Demo receipt links: administrator can link/unlink an existing cash receipt and annotate it', async () => {
  const client = createDemoClient();
  await client.auth.signInWithPassword({ email: 'admin@example.test' });
  const initial = await client.rpc('get_screening_document_links', { p_response_id: 'DEMO-RESP-001' });
  assert.equal(initial.error, null);
  assert.equal(initial.data.cash, null);
  assert.equal(initial.data.line_pay.length, 1);
  const linked = await client.rpc('set_screening_cash_document_link', {
    p_response_id: 'DEMO-RESP-001', p_expected_receipt: null, p_cash_receipt: 'demo-cash-001'
  });
  assert.equal(linked.error, null);
  const annotated = await client.rpc('set_screening_donor_receipt_reference', {
    p_response_id: 'DEMO-RESP-001', p_cash_receipt: 'DEMO-CASH-001', p_order_id: null, p_reference: 'DONOR-2026-001'
  });
  assert.equal(annotated.error, null);
  const result = await client.rpc('get_screening_document_links', { p_response_id: 'DEMO-RESP-001' });
  assert.equal(result.data.cash.receipt, 'DEMO-CASH-001');
  assert.equal(result.data.cash.donor_receipt_reference, 'DONOR-2026-001');
  const clearedReference = await client.rpc('set_screening_donor_receipt_reference', {
    p_response_id: 'DEMO-RESP-001', p_cash_receipt: 'DEMO-CASH-001', p_order_id: null, p_reference: null
  });
  assert.equal(clearedReference.error, null);
  const unlinked = await client.rpc('set_screening_cash_document_link', {
    p_response_id: 'DEMO-RESP-001', p_expected_receipt: 'DEMO-CASH-001', p_cash_receipt: null
  });
  assert.equal(unlinked.error, null);
  assert.equal((await client.rpc('get_screening_document_links', { p_response_id: 'DEMO-RESP-001' })).data.cash, null);
});

test('Demo receipt links: duplicate links, stale updates, invalid references, and role denial fail closed', async () => {
  const client = createDemoClient();
  await client.auth.signInWithPassword({ email: 'admin@example.test' });
  const linked = await client.rpc('set_screening_cash_document_link', {
    p_response_id: 'DEMO-RESP-001', p_expected_receipt: null, p_cash_receipt: 'DEMO-CASH-001'
  });
  assert.equal(linked.error, null);
  const duplicate = await client.rpc('set_screening_cash_document_link', {
    p_response_id: 'DEMO-RESP-002', p_expected_receipt: null, p_cash_receipt: 'DEMO-CASH-001'
  });
  assert.equal(duplicate.error.code, '23505');
  const stale = await client.rpc('set_screening_cash_document_link', {
    p_response_id: 'DEMO-RESP-001', p_expected_receipt: 'OTHER-RECEIPT', p_cash_receipt: null
  });
  assert.equal(stale.error.code, '55000');
  const invalid = await client.rpc('set_screening_donor_receipt_reference', {
    p_response_id: 'DEMO-RESP-001', p_cash_receipt: 'DEMO-CASH-001', p_order_id: null, p_reference: 'bad reference!'
  });
  assert.equal(invalid.error.code, '22023');
  const denied = createDemoClient('staff');
  await denied.auth.signInWithPassword({ email: 'staff@example.test' });
  assert.equal((await denied.rpc('get_screening_document_links', { p_response_id: 'DEMO-RESP-001' })).error.code, '42501');
  assert.equal((await denied.rpc('set_screening_cash_document_link', {
    p_response_id: 'DEMO-RESP-001', p_expected_receipt: null, p_cash_receipt: 'DEMO-CASH-001'
  })).error.code, '42501');
});

test('Demo receipt links: LINE Pay donor references are order-scoped and removable', async () => {
  const client = createDemoClient();
  await client.auth.signInWithPassword({ email: 'admin@example.test' });
  const saved = await client.rpc('set_screening_donor_receipt_reference', {
    p_response_id: 'DEMO-RESP-001', p_cash_receipt: null, p_order_id: 'DEMO-ORDER-001', p_reference: 'LP-DONOR-01'
  });
  assert.equal(saved.error, null);
  let data = (await client.rpc('get_screening_document_links', { p_response_id: 'DEMO-RESP-001' })).data;
  assert.equal(data.line_pay[0].donor_receipt_reference, 'LP-DONOR-01');
  const wrongResponse = await client.rpc('set_screening_donor_receipt_reference', {
    p_response_id: 'DEMO-RESP-002', p_cash_receipt: null, p_order_id: 'DEMO-ORDER-001', p_reference: 'OTHER'
  });
  assert.equal(wrongResponse.error.code, 'P0002');
  const removed = await client.rpc('set_screening_donor_receipt_reference', {
    p_response_id: 'DEMO-RESP-001', p_cash_receipt: null, p_order_id: 'DEMO-ORDER-001', p_reference: null
  });
  assert.equal(removed.error, null);
  data = (await client.rpc('get_screening_document_links', { p_response_id: 'DEMO-RESP-001' })).data;
  assert.equal(data.line_pay[0].donor_receipt_reference, null);
});
