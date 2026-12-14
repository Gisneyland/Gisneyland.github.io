const assert = require('node:assert/strict');
const test = require('node:test');
require('../assets/js/payment-methods.js');

function fakeClient(result) {
  const calls = [];
  const query = {
    eq(...args) { calls.push(['eq', ...args]); return this; },
    order(...args) { calls.push(['order', ...args]); return this; },
    then(resolve) { resolve(result); }
  };
  const client = {
    from(table) {
      calls.push(['from', table]);
      return { select(columns) { calls.push(['select', columns]); return query; } };
    }
  };
  return { client, calls };
}

test('payment method loader uses the supplied client and filters enabled rows by default', async () => {
  const data = [{ id: 'bank_transfer', label: '銀行轉帳', follow_up_type: 'last_five' }];
  const { client, calls } = fakeClient({ data, error: null });
  assert.deepEqual(await PaymentMethods.load(client), data);
  assert.deepEqual(calls, [
    ['from', 'payment_methods'],
    ['select', 'id,label,follow_up_label,follow_up_type,account_display,payment_url,checkout_provider,settlement,enabled,sort_order'],
    ['eq', 'enabled', true],
    ['order', 'sort_order'],
    ['order', 'id']
  ]);
});

test('checkout URLs must be absolute HTTPS without credentials or ambiguous separators', () => {
  const url = 'https://pay.example.test/checkout?merchant=demo&source=qr#checkout';
  assert.equal(PaymentMethods.normalizePaymentUrl(url), url);
  assert.equal(PaymentMethods.normalizePaymentUrl('HTTPS://EXAMPLE.TEST'), 'https://example.test/');
  for (const invalid of [
    null, '', '/checkout', '//pay.example.test', 'line://pay', 'http://pay.example.test',
    'javascript:alert(1)', 'https:///pay.example.test', 'https://@example.test', 'https://localhost',
    'https://127.0.0.1', 'https://pay.example.test:65536',
    'https://merchant@example.test', 'https://example.test\\@other.test',
    'https://example.test/a b', 'https://example.test/\n', `https://example.test/${'x'.repeat(2048)}`
  ]) assert.equal(PaymentMethods.normalizePaymentUrl(invalid), null, JSON.stringify(invalid));
});

test('payment settings can request disabled rows and load failures propagate', async () => {
  const { client, calls } = fakeClient({ data: null, error: null });
  assert.deepEqual(await PaymentMethods.load(client, { includeDisabled: true }), []);
  assert.ok(!calls.some(([call]) => call === 'eq'));
  const error = new Error('read failed');
  await assert.rejects(PaymentMethods.load(fakeClient({ error }).client), error);
});
