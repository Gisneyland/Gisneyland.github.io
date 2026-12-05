const assert = require('node:assert/strict');
const { createHmac, webcrypto } = require('node:crypto');
const fs = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = stripTypeScriptTypes(fs.readFileSync(path.join(
  __dirname, '../supabase/functions/screening-payments/index.ts'
), 'utf8').replace(/^import[^\n]*\n/, ''));
const origin = 'https://gisneyland.example';
const callbackBase = 'https://project.example/functions/v1/screening-payments';
const orderId = '7b7a37a1-45d6-4d57-945a-54b30489e5c2';
const transactionId = '2023042201206549319';
const checkoutUrl = 'https://sandbox-web-pay.line.me/web/payment/wait?transactionReserveId=reserve';
const secret = 'mock-channel-key';
const approved = { account_role: 'screener', approval_status: 'approved', privacy_consent_at: '2026-12-01' };

function providerResponse(info, returnCode = '0000') {
  // Use a numeric JSON literal as LINE Pay does, without converting it to a JS Number.
  return new Response(JSON.stringify({ returnCode, info }).replaceAll(`"${transactionId}"`, transactionId));
}

function payment(overrides = {}) {
  return { orderId, transactionId, payInfo: [{ method: 'BALANCE', amount: 40 }, { method: 'CREDIT_CARD', amount: 60 }],
    ...overrides };
}

function captured(overrides = {}) {
  return payment({ currency: 'TWD', transactionType: 'PAYMENT', payStatus: 'CAPTURE', ...overrides });
}

function harness({ profile = approved, order: initialOrder = {}, provider, failWrite, sandbox = 'true' } = {}) {
  let serve;
  const order = {
    id: orderId, provider: 'line_pay', amount: 100, currency: 'TWD', started_at: null,
    transaction_id: null, checkout_url: null, confirmed_at: null, response_id: 'never-send-this', ...initialOrder
  };
  const writes = [];
  const calls = [];
  const reads = [];
  const logs = [];
  const client = {
    auth: { async getUser(token) {
      return { data: { user: token === 'staff-session' ? { id: 'staff' } : null } };
    } },
    from(table) {
      const filters = [];
      let values, columns;
      return {
        select(list) { columns = list; return this; },
        update(patch) { values = patch; return this; },
        eq(key, value) { filters.push([key, value]); return this; },
        is(key, value) { filters.push([key, value]); return this; },
        async maybeSingle() {
          if (table === 'admin_profiles') {
            assert.deepEqual(filters, [['user_id', 'staff']]);
            return { data: profile };
          }
          assert.equal(table, 'screening_payment_orders');
          assert.ok(filters.some(([key, value]) => key === 'provider' && value === 'line_pay'));
          if (!values) reads.push(table);
          if (!filters.every(([key, value]) => order[key] === value)) return { data: null };
          if (values) {
            assert.ok(filters.some(([key, value]) => key === 'confirmed_at' && value === null));
            if (failWrite?.(values)) return { error: { message: 'private DB failure' } };
            writes.push({ ...values });
            Object.assign(order, values);
          }
          return { data: Object.fromEntries(columns.split(',').map(column => [column, order[column]])) };
        }
      };
    }
  };
  vm.runInNewContext(source, {
    Deno: { env: { get: key => ({
      SUPABASE_URL: 'https://project.example', SUPABASE_SERVICE_ROLE_KEY: 'mock-db-key', ALLOWED_ORIGIN: origin,
      LINE_PAY_CHANNEL_ID: 'channel', LINE_PAY_CHANNEL_SECRET: secret, LINE_PAY_SANDBOX: sandbox
    })[key] }, serve(handler) { serve = handler; } },
    createClient: () => client,
    console: { error: (...args) => logs.push(args), log: (...args) => logs.push(args) },
    fetch: async (input, options) => {
      const url = new URL(input);
      const headers = new Headers(options.headers);
      const nonce = headers.get('X-LINE-Authorization-Nonce');
      const signed = secret + url.pathname + (options.body ?? url.search.slice(1)) + nonce;
      assert.equal(headers.get('X-LINE-ChannelId'), 'channel');
      assert.match(nonce, /^[\da-f-]{36}$/);
      assert.equal(headers.get('X-LINE-Authorization'), createHmac('sha256', secret).update(signed).digest('base64'));
      assert.equal(options.redirect, 'error');
      assert.equal(url.origin, sandbox === 'true' ? 'https://sandbox-api-pay.line.me' : 'https://api-pay.line.me');
      const call = { method: options.method, url, body: options.body && JSON.parse(options.body), nonce };
      calls.push(call);
      return provider?.(call, calls.length);
    },
    URL, URLSearchParams, Request, Response, TextEncoder, crypto: webcrypto, btoa, AbortSignal
  });
  return {
    order, writes, calls, reads, logs,
    start(overrides = {}) {
      const { token = 'staff-session', requestOrigin = origin, body = { order_id: orderId } } = overrides;
      return serve(new Request(callbackBase, { method: 'POST', body: JSON.stringify(body),
        headers: { authorization: ['Bearer', token].join(' '), origin: requestOrigin,
          referer: 'https://untrusted.example/' } }));
    },
    callback(overrides = {}) {
      const params = new URLSearchParams({ action: 'confirm', order_id: orderId, orderId, transactionId, ...overrides });
      return serve(new Request(`${callbackBase}?${params}`));
    }
  };
}

test('approved, privacy-consented staff starts a signed checkout using only the stored amount and opaque order ID', async () => {
  const h = harness({ provider: () => providerResponse({
    transactionId, paymentUrl: { web: checkoutUrl, app: 'line://ignored' }, paymentAccessToken: 'never return'
  }) });
  const response = await h.start({ body: { order_id: orderId, amount: 1, currency: 'USD', name: 'never send' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.deepEqual(await response.json(), { checkout_url: checkoutUrl });
  const [{ url, method, body }] = h.calls;
  assert.equal(method, 'POST');
  assert.equal(url.pathname, '/v3/payments/request');
  assert.deepEqual(body, {
    amount: 100, currency: 'TWD', orderId,
    packages: [{ id: '1', amount: 100, products: [{ id: 'payment', name: 'Payment', quantity: 1, price: 100 }] }],
    redirectUrls: {
      confirmUrl: `${callbackBase}?action=confirm&order_id=${orderId}`,
      cancelUrl: `${callbackBase}?action=cancel&order_id=${orderId}`,
      confirmUrlType: 'CLIENT'
    },
    options: { payment: { capture: true } }
  });
  assert.equal(h.order.transaction_id, transactionId);
  assert.deepEqual(await (await h.start()).json(), { checkout_url: checkoutUrl });
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.logs, []);
});

test('start rejects unauthenticated, pending, unconsented, and wrong-origin requests before order access', async () => {
  const invalid = [
    [harness(), { token: 'invalid' }, 401],
    [harness({ profile: { ...approved, approval_status: 'pending' } }), {}, 403],
    [harness({ profile: { ...approved, privacy_consent_at: null } }), {}, 403],
    [harness(), { requestOrigin: 'https://untrusted.example' }, 403]
  ];
  for (const [h, options, status] of invalid) {
    const response = await h.start(options);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: 'Unable to process payment' });
    assert.deepEqual([h.reads, h.calls, h.writes], [[], [], []]);
  }
});

test('concurrent starts claim once, and a lost response cannot cause another reservation', async () => {
  const h = harness({ provider() { throw new Error('private network payload'); } });
  const responses = await Promise.all([h.start(), h.start()]);
  assert.deepEqual(responses.map(response => response.status).sort(), [409, 503]);
  assert.equal(h.calls.length, 1);
  assert.ok(h.order.started_at);
  assert.equal(h.order.transaction_id, null);
  assert.equal((await h.start()).status, 409);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.logs, []);
});

test('only the configured official HTTPS checkout host is accepted', async () => {
  for (const unsafe of [
    'http://sandbox-web-pay.line.me/',
    'https://sandbox-web-pay.line.me.attacker.example/',
    'https://sandbox-web-pay.line.me@attacker.example/',
    'https://user@sandbox-web-pay.line.me/',
    'https://sandbox-web-pay.line.me:444/',
    'https://web-pay.line.me/',
    'https://pay.line.me/portal/tw/main',
    'line://pay/payment/reserve'
  ]) {
    const h = harness({ provider: () => providerResponse({ transactionId, paymentUrl: { web: unsafe } }) });
    assert.equal((await h.start()).status, 502, unsafe);
    assert.equal(h.order.checkout_url, null);
    assert.equal(h.order.transaction_id, null);
  }
  const url = checkoutUrl.replace('sandbox-web-pay', 'web-pay');
  const h = harness({ sandbox: 'false', provider: () => providerResponse({ transactionId, paymentUrl: { web: url } }) });
  assert.deepEqual(await (await h.start()).json(), { checkout_url: url });
});

test('cancel never confirms, and a callback must match the stored IDs exactly', async () => {
  const h = harness({ order: { transaction_id: transactionId } });
  const cancelled = await h.callback({ action: 'cancel' });
  assert.equal(cancelled.status, 200);
  assert.match(await cancelled.text(), /取消.*\n.*返回.*問卷/);
  assert.equal((await h.callback({ transactionId: '2023042201206549320' })).status, 404);
  assert.equal((await h.callback({ orderId: 'different' })).status, 400);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.writes, []);
});

test('confirm signs the exact stored amount and currency and records confirmation once', async () => {
  const h = harness({ order: { transaction_id: transactionId }, provider: () => providerResponse(payment()) });
  const confirmation = await h.callback();
  assert.equal(confirmation.status, 200);
  assert.equal(confirmation.headers.get('Cache-Control'), 'no-store');
  assert.equal(confirmation.headers.get('Referrer-Policy'), 'no-referrer');
  const text = await confirmation.text();
  assert.match(text, /付款已確認.*\n.*返回.*問卷/);
  assert.ok(!text.includes(orderId) && !text.includes(transactionId));
  const [{ url, method, body }] = h.calls;
  assert.equal(method, 'POST');
  assert.equal(url.pathname, `/v3/payments/${transactionId}/confirm`);
  assert.deepEqual(body, { amount: 100, currency: 'TWD' });
  assert.ok(h.order.confirmed_at);
  assert.equal((await h.callback()).status, 200);
  assert.equal(h.writes.length, 1);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(await (await h.start()).json(), { status: 'confirmed' });
});

test('provider success with incorrect IDs, currency, or payment sum does not confirm', async () => {
  for (const details of [
    { orderId: 'other-order' }, { transactionId: '2023042201206549320' }, { currency: 'USD' },
    { payInfo: [{ amount: 99 }] }, { payInfo: [] }, { payInfo: [{ amount: 101 }, { amount: -1 }] }
  ]) {
    const h = harness({ order: { transaction_id: transactionId }, provider: () => providerResponse(payment(details)) });
    assert.equal((await h.callback()).status, 502);
    assert.equal(h.order.confirmed_at, null);
  }
});

test('simultaneous confirmations cannot overwrite the recorded timestamp', async () => {
  let release;
  const bothConfirming = new Promise(resolve => { release = resolve; });
  const h = harness({
    order: { transaction_id: transactionId },
    provider: async (call, index) => {
      if (index === 2) release();
      await bothConfirming;
      return providerResponse(payment());
    }
  });
  const responses = await Promise.all([h.callback(), h.callback()]);
  assert.deepEqual(responses.map(response => response.status), [200, 200]);
  assert.equal(h.calls.length, 2);
  assert.equal(h.writes.length, 1);
});

test('a retry after capture and DB write failure recovers via signed, matching payment details', async () => {
  let fail = true;
  const h = harness({
    order: { transaction_id: transactionId },
    failWrite: patch => Boolean(patch.confirmed_at && fail),
    provider: (call, index) => call.method === 'GET' ? providerResponse([captured()])
      : index === 1 ? providerResponse(payment()) : providerResponse(undefined, '1172')
  });
  const failed = await h.callback();
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /private DB failure/);
  assert.equal(h.order.confirmed_at, null);
  fail = false;
  assert.equal((await h.callback()).status, 200);
  assert.ok(h.order.confirmed_at);
  assert.equal(h.writes.length, 1);
  const details = h.calls[2];
  assert.equal(details.method, 'GET');
  assert.equal(details.url.pathname + details.url.search, `/v3/payments?transactionId=${transactionId}&orderId=${orderId}`);
  assert.equal(new Set(h.calls.map(call => call.nonce)).size, 3);
});

test('recovery fails closed for non-captured, refunded or inconsistent payment details', async () => {
  for (const entries of [
    [captured({ payStatus: 'AUTHORIZATION' })],
    [captured({ currency: 'USD' })],
    [captured({ refundList: [{}] })],
    [captured(), { transactionType: 'REFUND', originalTransactionId: transactionId }],
    [captured({ payInfo: [{ amount: 99 }] })]
  ]) {
    const h = harness({
      order: { transaction_id: transactionId },
      provider: call => call.method === 'GET' ? providerResponse(entries) : providerResponse(undefined, '1172')
    });
    assert.equal((await h.callback()).status, 502);
    assert.equal(h.order.confirmed_at, null);
  }
});
