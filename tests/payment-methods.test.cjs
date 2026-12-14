const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: nextTurn } = require('node:timers/promises');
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

function paymentSettingsHarness(loadMethods, loadAccountData) {
  function element(select = false) {
    let value = '';
    return {
      children: [], events: {}, classList: { toggle() {} },
      get value() { return value; },
      set value(next) { value = select && !this.children.some(option => option.value === next) ? '' : next; },
      addEventListener(type, listener) { this.events[type] = listener; },
      replaceChildren(...children) { this.children = children; if (select) value = children[0]?.value || ''; },
      setCustomValidity() {}
    };
  }
  const ids = ['payment-method-settings', 'payment-method-settings-form', 'payment-method-settings-fields',
    'payment-method-follow-up-label', 'payment-method-settings-reload', 'payment-method-settings-status'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  const form = nodes['payment-method-settings-form'];
  form.elements = Object.fromEntries(['method', 'label', 'follow_up_type', 'follow_up_label', 'account_display',
    'checkout_provider', 'settlement', 'account_id', 'payment_url', 'sort_order', 'enabled']
    .map(name => [name, element(name === 'method' || name === 'account_id')]));
  form.elements.sort_order.valueAsNumber = 100;
  form.reportValidity = () => true;
  const events = {};
  const writes = [];
  let authChange;
  const client = {
    auth: { onAuthStateChange(callback) { authChange = callback; } },
    from(table) {
      return {
        select(columns) {
          if (table === 'finance_accounts') {
            assert.equal(columns, 'id,label,enabled');
            return { order: () => loadAccountData().accounts };
          }
          assert.equal(columns, 'id,account_id');
          return loadAccountData().links;
        },
        update(payload) {
          writes.push(payload);
          return { eq: (_column, id) => ({ select: () => ({ single: async () => ({ data: { id } }) }) }) };
        }
      };
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../assets/js/admin-payment-methods.js'), 'utf8'), {
    document: {
      addEventListener(type, listener) { events[type] = listener; },
      getElementById(id) { return nodes[id]; }
    },
    Option: function Option(text, value) { this.text = text; this.value = value; this.disabled = false; },
    window: { questionnaireSupabase: client, PaymentMethods: {
      load: loadMethods, normalizePaymentUrl: PaymentMethods.normalizePaymentUrl
    } }
  });
  events.DOMContentLoaded();
  return {
    form, nodes, writes,
    grant: () => events['staff-profile-ready']({
      detail: { account_role: 'administrator', approval_status: 'approved', privacy_consent_at: '2026-12-05' }
    }),
    signOut: () => authChange('SIGNED_OUT'),
    load: () => nodes['payment-method-settings-reload'].events.click()
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('editing preserves a linked retired account without offering it as a new choice', async () => {
  const harness = paymentSettingsHarness(async () => [
    { id: 'bank', label: 'Bank', settlement: 'other', enabled: true },
    { id: 'cash', label: 'Cash', settlement: 'cash', enabled: true }
  ], () => ({
    accounts: Promise.resolve({ data: [
      { id: 'active', label: 'Active', enabled: true },
      { id: 'retired', label: 'Retired', enabled: false },
      { id: 'unused', label: 'Unused', enabled: false }
    ] }),
    links: Promise.resolve({ data: [{ id: 'bank', account_id: 'retired' }, { id: 'cash', account_id: 'active' }] })
  }));
  harness.grant();
  await harness.load();
  const { method, account_id, label } = harness.form.elements;
  assert.deepEqual(account_id.children.map(option => [option.value, option.text, option.disabled]), [
    ['', '未指定', false], ['active', 'Active', false], ['retired', 'Retired（已停用）', true]
  ]);
  method.value = 'bank';
  method.events.change();
  assert.equal(account_id.value, 'retired');
  label.value = 'Updated';
  await harness.form.events.submit({ preventDefault() {} });
  assert.equal(harness.writes[0].account_id, 'retired');
  account_id.value = 'active';
  await harness.form.events.submit({ preventDefault() {} });
  assert.equal(harness.writes[1].account_id, 'active');
  account_id.value = '';
  await harness.form.events.submit({ preventDefault() {} });
  assert.equal(harness.writes[2].account_id, null);
});

for (const staleFirst of [true, false]) {
  test(`session changes discard pending account queries (${staleFirst ? 'stale' : 'current'} load completes first)`, async () => {
    const pending = [deferred(), deferred()];
    let methodCall = 0;
    let accountCall = 0;
    let currentAccountQuery;
    const harness = paymentSettingsHarness(async () => {
      const id = methodCall++ === 0 ? 'old' : 'new';
      return [{ id, label: id, enabled: true }];
    }, () => {
      if (!currentAccountQuery) currentAccountQuery = pending[accountCall++].promise;
      else {
        const query = currentAccountQuery;
        currentAccountQuery = null;
        return { links: query.then(data => ({ data: data.links })) };
      }
      return { accounts: currentAccountQuery.then(data => ({ data: data.accounts })) };
    });
    const result = id => ({
      accounts: [{ id: `${id}-account`, label: id, enabled: true }],
      links: [{ id, account_id: `${id}-account` }]
    });
    harness.grant();
    const oldLoad = harness.load();
    await nextTurn();
    harness.signOut();
    harness.grant();
    const newLoad = harness.load();
    await nextTurn();
    const { method, account_id } = harness.form.elements;
    if (staleFirst) {
      pending[0].resolve(result('old'));
      await oldLoad;
      assert.equal(harness.nodes['payment-method-settings-fields'].disabled, true);
      assert.deepEqual(method.children.map(option => option.value), ['']);
      assert.deepEqual(account_id.children.map(option => option.value), ['']);
      pending[1].resolve(result('new'));
      await newLoad;
    } else {
      pending[1].resolve(result('new'));
      await newLoad;
      pending[0].resolve(result('old'));
      await oldLoad;
    }
    assert.equal(harness.nodes['payment-method-settings-fields'].disabled, false);
    assert.deepEqual(method.children.map(option => option.value), ['', 'new']);
    assert.deepEqual(account_id.children.map(option => option.value), ['', 'new-account']);
    method.value = 'new';
    method.events.change();
    assert.equal(account_id.value, 'new-account');
    assert.equal(harness.nodes['payment-method-settings-status'].textContent, '共 1 種付款方式。');
  });
}
