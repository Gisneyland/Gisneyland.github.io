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
const batchSecret = 'mock-batch-key';
const approved = { account_role: 'screener', approval_status: 'approved', privacy_consent_at: '2026-12-01' };
const admin = { ...approved, account_role: 'administrator' };
const started = { started_at: '2026-12-01T00:00:00Z', transaction_id: transactionId };

function providerResponse(info, returnCode = '0000') {
  // Use a numeric JSON literal as LINE Pay does, without converting it to a JS Number.
  return new Response(JSON.stringify({ returnCode, info })
    .replace(/("(?:transactionId|originalTransactionId|refundTransactionId)":)"(\d{19})"/g, '$1$2'));
}

function payment(overrides = {}) {
  return { orderId, transactionId, payInfo: [{ method: 'BALANCE', amount: 40 }, { method: 'CREDIT_CARD', amount: 60 }],
    ...overrides };
}

function captured(overrides = {}) {
  return payment({ currency: 'TWD', transactionType: 'PAYMENT', payStatus: 'CAPTURE', ...overrides });
}

function harness({ profile = approved, order: initialOrder = {}, provider, failWrite, sandbox = 'true',
  receiptActor = 'staff', schedulerSecret = batchSecret, otherOrders = [] } = {}) {
  let serve;
  const makeOrder = overrides => ({
    id: orderId, provider: 'line_pay', amount: 100, currency: 'TWD', started_at: null,
    transaction_id: null, checkout_url: null, confirmed_at: null, response_id: 999,
    refunded_amount: 0, last_checked_at: null, retryable: false, ...overrides
  });
  const order = makeOrder(initialOrder);
  const rows = [order, ...otherOrders.map(makeOrder)];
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
      let values, columns, cutoff, max;
      const sorting = [];
      const matches = row => filters.every(([key, value, excluded]) => excluded ? row[key] !== value : row[key] === value);
      const select = row => Object.fromEntries(columns.split(',').map(column => [column, row[column]]));
      return {
        select(list) { columns = list; return this; },
        update(patch) { values = patch; return this; },
        eq(key, value) { filters.push([key, value]); return this; },
        is(key, value) { filters.push([key, value]); return this; },
        not(key, operator, value) { assert.equal(operator, 'is'); filters.push([key, value, true]); return this; },
        or(filter) {
          assert.match(filter, /^last_checked_at\.is\.null,last_checked_at\.lt\./);
          cutoff = filter.split('.lt.')[1]; return this;
        },
        order(key, options) { sorting.push([key, options]); return this; },
        limit(size) {
          max = size;
          assert.deepEqual(JSON.parse(JSON.stringify(sorting)),
            [['last_checked_at', { ascending: true, nullsFirst: true }], ['id', null]]);
          reads.push(table);
          assert.equal(max, 5);
          return { data: rows.filter(row => matches(row) && (!row.last_checked_at || row.last_checked_at < cutoff))
            .sort((a, b) => (a.last_checked_at ?? '').localeCompare(b.last_checked_at ?? '') || a.id.localeCompare(b.id))
            .slice(0, max).map(select) };
        },
        async maybeSingle() {
          if (table === 'admin_profiles') {
            assert.deepEqual(filters, [['user_id', 'staff']]);
            return { data: profile };
          }
          if (table === 'questionnaire_submission_receipts') {
            reads.push(table);
            return { data: matches({ response_id: 999, actor_id: receiptActor }) ? { response_id: 999 } : null };
          }
          assert.equal(table, 'screening_payment_orders');
          assert.ok(filters.some(([key, value]) => key === 'provider' && value === 'line_pay'));
          if (!values) reads.push(table);
          const selected = rows.find(matches);
          if (!selected) return { data: null };
          if (values) {
            assert.ok(filters.some(([key, value]) => key === 'confirmed_at' && value === selected.confirmed_at));
            if (failWrite?.(values)) return { error: { message: 'private DB failure' } };
            writes.push({ ...values });
            Object.assign(selected, values);
          }
          return { data: select(selected) };
        }
      };
    }
  };
  vm.runInNewContext(source, {
    Deno: { env: { get: key => ({
      SUPABASE_URL: 'https://project.example', SUPABASE_SERVICE_ROLE_KEY: 'mock-db-key', ALLOWED_ORIGIN: origin,
      LINE_PAY_CHANNEL_ID: 'channel', LINE_PAY_CHANNEL_SECRET: secret, LINE_PAY_SANDBOX: sandbox,
      PAYMENT_RECONCILIATION_SECRET: schedulerSecret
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
    order, rows, writes, calls, reads, logs,
    start(overrides = {}) {
      const { token = 'staff-session', requestOrigin = origin, body = { order_id: orderId } } = overrides;
      return serve(new Request(callbackBase, { method: 'POST', body: JSON.stringify(body),
        headers: { authorization: ['Bearer', token].join(' '), origin: requestOrigin,
          referer: 'https://untrusted.example/' } }));
    },
    post(action, options = {}) {
      const headers = { ...(options.token && { authorization: ['Bearer', options.token].join(' ') }),
        ...(options.secret && { 'x-reconciliation-secret': options.secret }) };
      return serve(new Request(callbackBase, { method: 'POST', headers,
        body: JSON.stringify({ action, order_id: orderId, ...options.body }) }));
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

test('only the receipt actor or an administrator can start a linked order; no one can start a detached order', async () => {
  for (const h of [harness({ receiptActor: 'other-user' }), harness({ receiptActor: null }),
    harness({ profile: admin, order: { response_id: null } })]) {
    assert.equal((await h.start()).status, 404);
    assert.deepEqual([h.writes, h.calls], [[], []]);
  }
  const authorizedAdmin = harness({ profile: admin, receiptActor: null,
    provider: () => providerResponse({ transactionId, paymentUrl: { web: checkoutUrl } }) });
  assert.deepEqual(await (await authorizedAdmin.start()).json(), { checkout_url: checkoutUrl });
  assert.ok(!authorizedAdmin.reads.includes('questionnaire_submission_receipts'));
});

test('reconciliation routes', async suite => {
    const reconcile = h => h.post('reconcile', { token: 'staff-session' });
    const browserStatus = h => h.post('status', { token: 'staff-session' });
    const batch = h => h.post('reconcile_batch', { secret: batchSecret });
    const refund = (amount, overrides = {}) => ({
      refundTransactionId: '2023042201206549321', refundAmount: -amount, transactionType: 'PARTIAL_REFUND', ...overrides
    });

    await suite.test('reconciliation and retry deny staff without active authorization', async () => {
      for (const [profile, token, status] of [[approved, undefined, 401], [approved, 'staff-session', 403],
        [{ ...approved, permissions: ['accounting.read'], approval_status: 'suspended' }, 'staff-session', 403],
        [{ ...approved, permissions: ['accounting.read'], privacy_consent_at: null }, 'staff-session', 403],
        [{ ...admin, approval_status: 'pending' }, 'staff-session', 403],
        [{ ...admin, privacy_consent_at: null }, 'staff-session', 403]]) {
        const h = harness({ profile, order: started });
        for (const action of ['reconcile', 'retry']) {
          assert.equal((await h.post(action, { token })).status, status);
        }
        assert.deepEqual([h.reads, h.calls, h.writes], [[], [], []]);
      }
    });

    await suite.test('accounting delegates can inquire but cannot request a checkout retry', async () => {
      const h = harness({ profile: { ...approved, permissions: ['accounting.read'] } });
      assert.equal((await h.post('retry', { token: 'staff-session' })).status, 403);
      assert.deepEqual([h.reads, h.calls, h.writes], [[], [], []]);
      assert.deepEqual(await (await reconcile(h)).json(), { status: 'unstarted' });
      assert.deepEqual([h.calls, h.writes], [[], []]);
    });

    await suite.test('browser status is DB-only, actor-scoped and contains only coarse state and validated stored refund amount', async () => {
      const h = harness({ sandbox: 'unconfigured', order: { ...started, checkout_url: checkoutUrl } });
      assert.deepEqual(await (await browserStatus(h)).json(), { status: 'pending' });
      h.order.confirmed_at = '2026-12-01T01:00:00Z';
      h.order.refunded_amount = 20;
      assert.deepEqual(await (await browserStatus(h)).json(), { status: 'confirmed', refunded_amount: 20 });
      for (const inaccessible of [harness({ receiptActor: 'other-user', order: started }),
        harness({ receiptActor: null, order: started }), harness({ order: { ...started, response_id: null } })]) {
        assert.equal((await browserStatus(inaccessible)).status, 404);
        assert.equal((await browserStatus(inaccessible)).headers.get('Cache-Control'), 'no-store');
        assert.deepEqual([inaccessible.calls, inaccessible.writes], [[], []]);
      }
      assert.deepEqual([h.calls, h.writes], [[], []]);
    });

    await suite.test('reconciliation never starts a checkout for a new order', async () => {
      const h = harness({ profile: admin });
      assert.deepEqual(await (await reconcile(h)).json(), { status: 'unstarted' });
      assert.equal((await h.post(null, { token: 'staff-session' })).status, 400);
      assert.deepEqual([h.calls, h.writes], [[], []]);
    });

    await suite.test('authenticated reconciliation recovers an unrecorded capture using only the opaque merchant order ID', async () => {
      const h = harness({ profile: admin, order: { ...started, transaction_id: null }, provider: () => providerResponse([captured()]) });
      const response = await reconcile(h);
      assert.deepEqual(await response.json(), { status: 'confirmed' });
      assert.equal(h.calls[0].method, 'GET');
      assert.equal(h.calls[0].url.pathname + h.calls[0].url.search, `/v3/payments?orderId=${orderId}`);
      assert.equal(h.order.transaction_id, transactionId);
      assert.ok(h.order.confirmed_at);
      assert.ok(h.order.last_checked_at);
      assert.equal(h.order.checkout_url, null);
      assert.deepEqual(h.logs, []);
    });

    await suite.test('known transaction uses signed request-status inquiry only when explicit capture proof is missing', async () => {
      for (const code of ['0000', '0110', '0121', '0122', '0123']) {
        const h = harness({ profile: admin, order: started, provider: (_call, index) => index === 1
          ? providerResponse([captured({ payStatus: undefined })]) : providerResponse(undefined, code) });
        const response = await reconcile(h);
        assert.deepEqual(await response.json(), { status: code === '0123' ? 'confirmed' : 'unresolved' });
        assert.deepEqual(h.calls.map(({ url, method }) => [method, url.pathname + url.search]), [
          ['GET', `/v3/payments?orderId=${orderId}&transactionId=${transactionId}`],
          ['GET', `/v3/payments/requests/${transactionId}/check`]
        ]);
        assert.equal(Boolean(h.order.confirmed_at), code === '0123');
        const before = { ...h.order };
        assert.equal((await h.post('retry', { token: 'staff-session' })).status, 409);
        assert.deepEqual(h.order, before);
        assert.equal(h.calls.length, 2);
      }
    });

    await suite.test('refunds use only validated linked LINE Pay data, preserving the original confirmation timestamp', async () => {
      const confirmed_at = '2026-12-01T00:10:00Z';
      let refunds = [refund(20)];
      const h = harness({ profile: admin, order: { ...started, confirmed_at },
        provider: () => providerResponse([captured({ payStatus: undefined, refundList: refunds })]) });
      assert.deepEqual(await (await reconcile(h)).json(), { status: 'partially_refunded' });
      assert.equal(h.order.refunded_amount, 20);
      h.order.last_checked_at = null;
      refunds = [refund(20), refund(80, { refundTransactionId: '2023042201206549322' })];
      assert.deepEqual(await (await reconcile(h)).json(), { status: 'refunded' });
      assert.equal(h.order.refunded_amount, 100);
      h.order.last_checked_at = null;
      refunds = [refund(100, { transactionType: 'PAYMENT_REFUND' })];
      assert.deepEqual(await (await reconcile(h)).json(), { status: 'refunded' });
      assert.equal(h.order.confirmed_at, confirmed_at);
      h.order.last_checked_at = null;
      refunds = [refund(20)];
      assert.deepEqual(await (await reconcile(h)).json(), { status: 'unresolved' });
      assert.equal(h.order.refunded_amount, 100);
      assert.equal(h.order.confirmed_at, confirmed_at);
      assert.ok(h.calls.every(call => call.method === 'GET'));
    });

    await suite.test('empty, conflicting, or invalid LINE Pay details never clear a claim or update confirmed/refunded state', async () => {
      for (const details of [[], [captured(), captured()], [captured({ orderId: 'wrong' })], [captured({ currency: 'USD' })],
        [captured({ transactionId: '2023042201206549322' })], [captured({ payInfo: [{ amount: 99 }] })],
        [captured({ payStatus: 'AUTHORIZATION' })], [captured({ refundList: [refund(10), refund(10)] })],
        [captured({ refundList: [refund(-20)] })], [captured({ refundList: [refund(101)] })],
        [captured({ refundList: [refund(20, { currency: 'USD' })] })],
        [captured({ refundList: [refund(20, { orderId: 'wrong' })] })],
        [captured({ refundList: [refund(20, { originalTransactionId: '2023042201206549322' })] })],
        [captured(), { transactionType: 'REFUND', originalTransactionId: transactionId }]]) {
        const h = harness({ profile: admin, order: started, provider: () => providerResponse(details) });
        assert.deepEqual(await (await reconcile(h)).json(), { status: 'unresolved' });
        assert.equal(h.order.started_at, started.started_at);
        assert.equal(h.order.transaction_id, transactionId);
        assert.equal(h.order.confirmed_at, null);
        assert.equal(h.order.refunded_amount, 0);
        assert.equal(h.order.retryable, false);
        assert.equal(h.writes.length, 1);
      }
    });

    await suite.test('provider failure is private and concurrent and repeated admin checks are throttled', async () => {
      let received, release;
      const waiting = new Promise(resolve => { received = resolve; });
      const gate = new Promise(resolve => { release = resolve; });
      const h = harness({ profile: admin, order: started, provider: async () => {
        received();
        await gate;
        throw new Error(`private provider body ${checkoutUrl}`);
      } });
      const first = reconcile(h);
      await waiting;
      assert.deepEqual(await (await reconcile(h)).json(), { status: 'throttled' });
      release();
      const failed = await first;
      assert.equal(failed.status, 503);
      assert.deepEqual(await failed.json(), { error: 'Unable to process payment' });
      assert.deepEqual(await (await reconcile(h)).json(), { status: 'throttled' });
      assert.equal(h.calls.length, 1);
      assert.deepEqual(h.logs, []);
    });

    await suite.test('scheduler requires its dedicated secret and processes at most five eligible orders without leaking details', async () => {
      const h = harness({ profile: admin, order: started, otherOrders: Array.from({ length: 8 }, (_, i) => ({
        ...started, id: `${i}b7a37a1-45d6-4d57-945a-54b30489e5c2`,
        ...(i === 0 ? { started_at: null } : {}),
        ...(i === 1 ? { last_checked_at: new Date().toISOString() } : {}),
        ...(i === 2 ? { provider: 'other_provider' } : {})
      })), provider: (call, index) => {
        if (index === 1) throw new Error('private HTTP failure');
        if (index === 2) return providerResponse([]);
        return providerResponse([captured({ orderId: call.url.searchParams.get('orderId') })]);
      } });
      assert.equal((await h.post('reconcile_batch', { token: 'staff-session' })).status, 401);
      assert.equal((await h.post('reconcile_batch', { secret: 'wrong' })).status, 401);
      assert.deepEqual([h.reads, h.calls, h.writes], [[], [], []]);
      const disabled = harness({ schedulerSecret: '' });
      assert.equal((await batch(disabled)).status, 401);
      assert.deepEqual(await (await batch(h)).json(), { checked: 4, updated: 3, unresolved: 1, failed: 1 });
      assert.equal(h.calls.length, 5);
      assert.ok(h.calls.every(call => call.method === 'GET' && call.url.pathname === '/v3/payments'));
      assert.deepEqual(await (await batch(h)).json(), { checked: 1, updated: 1, unresolved: 0, failed: 0 });
      assert.deepEqual(await (await batch(h)).json(), { checked: 0, updated: 0, unresolved: 0, failed: 0 });
      assert.equal(h.calls.length, 6);
      assert.deepEqual(h.logs, []);
    });
});
