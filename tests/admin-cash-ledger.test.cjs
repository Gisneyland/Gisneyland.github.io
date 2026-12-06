const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../assets/js/admin-cash-ledger.js'), 'utf8');
const event = { preventDefault() {} };

function setup(role) {
  function element() {
    return {
      events: {}, children: [],
      addEventListener(name, fn) { this.events[name] = fn; },
      append(node) { this.children.push(node); },
      replaceChildren() { this.children = []; }
    };
  }
  const ids = ['cash-ledger', 'cash-ledger-entry', 'cash-ledger-entry-status', 'cash-ledger-review',
    'cash-ledger-admin-adjustments', 'cash-ledger-lookup', 'cash-ledger-lookup-status', 'cash-ledger-adjustment',
    'cash-ledger-adjustment-status', 'cash-ledger-review-form', 'cash-ledger-review-status', 'cash-ledger-events',
    'cash-register-change', 'cash-ledger-count', 'cash-ledger-opening', 'cash-ledger-counted', 'cash-ledger-difference'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  const entry = nodes['cash-ledger-entry'];
  const lookup = nodes['cash-ledger-lookup'];
  const adjustment = nodes['cash-ledger-adjustment'];
  const review = nodes['cash-ledger-review-form'];
  for (const form of [entry, lookup, adjustment]) {
    form.button = element();
    form.querySelector = () => form.button;
  }
  entry.elements = { receipt: element(), amount: element(), tender: element() };
  entry.reset = () => {
    entry.elements.receipt.value = '';
    entry.elements.amount.valueAsNumber = NaN;
    entry.elements.tender.valueAsNumber = NaN;
  };
  lookup.elements = { receipt: element() };
  lookup.reset = () => { lookup.elements.receipt.value = ''; };
  adjustment.elements = { action: element(), amount: element() };
  adjustment.reset = () => {
    adjustment.elements.action.value = 'correct';
    adjustment.elements.amount.valueAsNumber = NaN;
  };
  review.elements = { date: element() };
  const document = element();
  document.createElement = element;
  document.getElementById = id => nodes[id];
  let signOut;
  let serial = 0;
  const calls = [];
  const ranges = [];
  const lookups = [];
  const client = {
    auth: { onAuthStateChange(fn) { signOut = () => fn('SIGNED_OUT'); } },
    rpc(name, data) {
      calls.push([name, { ...data }]);
      if (name === 'get_accounting_cash_day_total') return client.aggregateResult ?? { data: '0', error: null };
      return client.result;
    },
    from(table) {
      assert.equal(table, 'cash_ledger_events');
      let receipt;
      return {
        select() { return this; },
        eq(column, value) { assert.equal(column, 'receipt'); receipt = value; return this; },
        gte(column, value) { assert.equal(column, 'recorded_at'); ranges.push(value); return this; },
        lt(column, value) { assert.equal(column, 'recorded_at'); ranges.push(value); return this; },
        order(column) { assert.equal(column, 'id'); return this; },
        range(from, to) {
          if (!receipt) return client.rows ?? { data: [] };
          lookups.push([receipt, from, to]);
          return client.receiptRows(receipt, from, to);
        }
      };
    }
  };
  vm.runInNewContext(source, {
    document, window: { questionnaireSupabase: client },
    crypto: { randomUUID: () => `id-${++serial}` }
  });
  document.events.DOMContentLoaded();
  const setRole = (role, permissions) => document.events['staff-profile-ready']({
    detail: { user_id: 'someone', account_role: role, approval_status: 'approved', privacy_consent_at: 'now', permissions }
  });
  setRole(role);
  return { nodes, entry, lookup, adjustment, review, client, calls, ranges, lookups, signOut, setRole };
}

test('delegated accounting reads cash pages without actor IDs and cannot adjust receipts', async () => {
  const { nodes, entry, lookup, adjustment, review, client, calls, setRole } = setup('screener');
  setRole('screener', ['accounting.read']);
  assert.equal(nodes['cash-ledger'].hidden, true);
  assert.equal(nodes['cash-ledger-review'].hidden, false);
  assert.equal(nodes['cash-ledger-admin-adjustments'].hidden, true);
  lookup.elements.receipt.value = 'R-123';
  await lookup.events.submit(event);
  await adjustment.events.submit(event);
  await entry.events.submit(event);
  assert.deepEqual(calls, []);

  review.elements.date.value = '2026-12-05';
  const row = { receipt: 'R-123', action: 'receive', amount: 200, delta: 200,
    recorded_at: '2026-12-04T16:00:00Z', donor_receipt_reference: 'DON-42', actor_id: 'private-actor' };
  const cursor = '9007199254741999';
  client.rpc = (name, args) => {
    calls.push([name, { ...args }]);
    if (name === 'get_accounting_cash_day_total') return { data: '200', error: null };
    return { data: args.p_after_id === '0' ? Array(250).fill({ ...row, id: cursor }) : [] };
  };
  await review.events.submit(event);
  assert.deepEqual(calls, [
    ['get_accounting_cash_day_total', { p_day: '2026-12-05' }],
    ...['0', cursor].map(p_after_id => ['list_accounting_cash_events', { p_day: '2026-12-05', p_after_id }])
  ]);
  assert.match(nodes['cash-ledger-review-status'].textContent, /NT\$200/);
  const list = nodes['cash-ledger-events'];
  assert.match(list.children[0].textContent, /DON-42/);
  assert.doesNotMatch(list.children[0].textContent, /private-actor/);
  setRole('screener', ['accounting.read', 'questionnaire.read']);
  assert.equal(nodes['cash-ledger'].hidden, false);
  setRole('screener');
  assert.equal(nodes['cash-ledger-review'].hidden, true);
  assert.deepEqual(list.children, []);
});

test('screeners confirm actual cash with no default and reuse the same request after an ambiguous result', async () => {
  const { nodes, entry, lookup, adjustment, client, calls, lookups } = setup('screener');
  const { receipt, amount, tender } = entry.elements;
  assert.equal(nodes['cash-ledger'].hidden, false);
  assert.equal(nodes['cash-ledger'].open, undefined);
  assert.equal(nodes['cash-ledger-review'].hidden, true);
  assert.equal(adjustment.hidden, true);
  lookup.elements.receipt.value = 'R-123';
  await lookup.events.submit(event);
  await adjustment.events.submit(event);
  assert.deepEqual(lookups, []);
  assert.deepEqual(calls, []);
  assert.ok(Number.isNaN(amount.valueAsNumber));
  receipt.value = ' r-123 ';
  amount.valueAsNumber = 175;
  tender.valueAsNumber = 150;
  tender.events.input();
  assert.match(nodes['cash-register-change'].textContent, /尚差 NT\$25/);
  assert.equal(entry.button.disabled, true);
  await entry.events.submit(event);
  assert.equal(calls.length, 0);
  tender.valueAsNumber = 500;
  tender.events.input();
  assert.match(nodes['cash-register-change'].textContent, /應找 NT\$325/);
  client.result = { error: {} };
  await entry.events.submit(event);
  amount.valueAsNumber = 200;
  await entry.events.submit(event);
  assert.equal(calls.length, 1);
  amount.valueAsNumber = 175;
  client.result = { error: null };
  await entry.events.submit(event);
  assert.deepEqual(calls, Array(2).fill(['record_cash_ledger_event', {
    p_receipt: 'R-123', p_action: 'receive', p_amount: 175, p_request_id: 'id-1'
  }]));
  assert.match(nodes['cash-ledger-entry-status'].textContent, /已登記收款/);
  assert.ok(Number.isNaN(tender.valueAsNumber));
  assert.equal(entry.button.disabled, true);
});

test('administrator must look up the exact receipt before adjusting and sees the refreshed balance after success', async () => {
  const { nodes, lookup, adjustment, client, calls, lookups } = setup('administrator');
  const { action, amount } = adjustment.elements;
  const rows = [
    { action: 'receive', amount: 500 },
    { action: 'refund', amount: 100 },
    { action: 'correct', amount: 400 },
    { action: 'refund', amount: 50 }
  ];
  client.receiptRows = () => ({ data: rows });
  assert.equal(adjustment.hidden, true);
  assert.equal(adjustment.button.disabled, true);
  lookup.elements.receipt.value = ' r-123 ';
  amount.valueAsNumber = 200;
  await adjustment.events.submit(event);
  assert.deepEqual(calls, []);
  await lookup.events.submit(event);
  assert.deepEqual(lookups, [['R-123', 0, 249]]);
  assert.match(nodes['cash-ledger-lookup-status'].textContent, /收款總額 NT\$400｜已退款 NT\$150｜可退餘額 NT\$250/);
  assert.equal(adjustment.hidden, false);
  assert.equal(adjustment.button.disabled, false);
  assert.ok(Number.isNaN(amount.valueAsNumber));

  amount.valueAsNumber = 149;
  await adjustment.events.submit(event);
  assert.match(nodes['cash-ledger-adjustment-status'].textContent, /不得低於/);
  action.value = 'refund';
  action.events.change();
  amount.valueAsNumber = 251;
  await adjustment.events.submit(event);
  assert.match(nodes['cash-ledger-adjustment-status'].textContent, /不得超過/);
  assert.deepEqual(calls, []);

  amount.valueAsNumber = 250;
  client.result = { error: null };
  rows.push({ action: 'refund', amount: 250 });
  await adjustment.events.submit(event);
  assert.deepEqual(calls.filter(([name]) => name === 'record_cash_ledger_event'), [['record_cash_ledger_event', {
    p_receipt: 'R-123', p_action: 'refund', p_amount: 250, p_request_id: 'id-1'
  }]]);
  assert.match(nodes['cash-ledger-adjustment-status'].textContent, /已登記退款/);
  assert.match(nodes['cash-ledger-lookup-status'].textContent, /已退款 NT\$400｜可退餘額 NT\$0/);
  assert.ok(Number.isNaN(amount.valueAsNumber));

  lookup.elements.receipt.value = 'R-456';
  lookup.elements.receipt.events.input();
  assert.equal(adjustment.hidden, true);
  assert.equal(nodes['cash-ledger-lookup-status'].hidden, true);
});

test('ambiguous adjustment only permits retrying the same receipt, operation, amount and request ID', async () => {
  const { nodes, entry, lookup, adjustment, client, calls, lookups } = setup('administrator');
  const rows = [{ action: 'receive', amount: 500 }];
  client.receiptRows = () => ({ data: rows });
  lookup.elements.receipt.value = 'R-1';
  await lookup.events.submit(event);
  adjustment.elements.amount.valueAsNumber = 0;
  client.result = { error: {} };
  rows.push({ action: 'correct', amount: 0 });
  await adjustment.events.submit(event);
  assert.match(nodes['cash-ledger-adjustment-status'].textContent, /未收到登記確認/);
  assert.equal(lookup.elements.receipt.readOnly, true);
  assert.equal(entry.button.disabled, true);
  await lookup.events.submit(event);
  assert.equal(lookups.length, 1);
  adjustment.elements.amount.valueAsNumber = 1;
  await adjustment.events.submit(event);
  assert.equal(calls.length, 1);
  assert.match(nodes['cash-ledger-adjustment-status'].textContent, /上次登記結果未明/);
  adjustment.elements.amount.valueAsNumber = 0;
  client.result = { error: null };
  await adjustment.events.submit(event);
  assert.deepEqual(calls.filter(([name]) => name === 'record_cash_ledger_event'), Array(2).fill(['record_cash_ledger_event', {
    p_receipt: 'R-1', p_action: 'correct', p_amount: 0, p_request_id: 'id-1'
  }]));
  assert.equal(lookup.elements.receipt.readOnly, false);
  assert.match(nodes['cash-ledger-lookup-status'].textContent, /收款總額 NT\$0/);
});

test('a rejected adjustment clears stale balances and requires another lookup', async () => {
  const { nodes, lookup, adjustment, client, calls } = setup('administrator');
  const rows = [{ action: 'receive', amount: 500 }];
  client.receiptRows = () => ({ data: rows });
  lookup.elements.receipt.value = 'R-5';
  await lookup.events.submit(event);
  adjustment.elements.action.value = 'refund';
  adjustment.elements.amount.valueAsNumber = 300;
  rows.push({ action: 'refund', amount: 300 });
  client.result = { error: { code: '22023' } };
  await adjustment.events.submit(event);
  assert.match(nodes['cash-ledger-adjustment-status'].textContent, /重新查詢原收款/);
  assert.equal(adjustment.hidden, true);
  assert.equal(nodes['cash-ledger-lookup-status'].hidden, true);
  assert.equal(lookup.button.disabled, false);
  await adjustment.events.submit(event);
  assert.equal(calls.length, 1);
  await lookup.events.submit(event);
  assert.match(nodes['cash-ledger-lookup-status'].textContent, /可退餘額 NT\$200/);
});

test('lookup never enables adjustments on missing, incomplete or stale reads', async () => {
  const { nodes, lookup, adjustment, client, lookups, setRole } = setup('administrator');
  lookup.elements.receipt.value = 'R-1';
  client.receiptRows = () => ({ data: [] });
  await lookup.events.submit(event);
  assert.match(nodes['cash-ledger-lookup-status'].textContent, /查無原收款/);
  assert.equal(adjustment.hidden, true);

  const firstPage = [{ action: 'receive', amount: 500 }, ...Array(249).fill({ action: 'refund', amount: 1 })];
  client.receiptRows = (receipt, from) => from ? { error: {} } : { data: firstPage };
  await lookup.events.submit(event);
  assert.deepEqual(lookups.slice(-2), [['R-1', 0, 249], ['R-1', 250, 499]]);
  assert.match(nodes['cash-ledger-lookup-status'].textContent, /無法讀取完整/);
  assert.equal(adjustment.hidden, true);

  let resolve;
  client.receiptRows = () => new Promise(callback => { resolve = callback; });
  const staleInput = lookup.events.submit(event);
  lookup.elements.receipt.value = 'R-2';
  lookup.elements.receipt.events.input();
  resolve({ data: [{ action: 'receive', amount: 500 }] });
  await staleInput;
  assert.equal(nodes['cash-ledger-lookup-status'].hidden, true);
  assert.equal(adjustment.hidden, true);

  const staleSession = lookup.events.submit(event);
  setRole('screener');
  setRole('administrator');
  lookup.elements.receipt.value = 'R-2';
  resolve({ data: [{ action: 'receive', amount: 500 }] });
  await staleSession;
  assert.equal(nodes['cash-ledger-lookup-status'].hidden, true);
  assert.equal(adjustment.hidden, true);
});

test('administrator daily totals use the authoritative aggregate within Taiwan dates and clear on sign-out', async () => {
  const { nodes, review, client, ranges, calls, signOut } = setup('administrator');
  const day = review.elements.date;
  day.value = '2026-12-05';
  client.rows = { data: [
    { receipt: 'R-1', action: 'receive', amount: 200, delta: 200, recorded_at: '2026-12-04T18:00:00Z' },
    { receipt: 'R-1', action: 'refund', amount: 50, delta: -50, recorded_at: '2026-12-05T08:00:00Z' }
  ] };
  client.rpc = (name, args) => {
    calls.push([name, { ...args }]);
    return client.aggregateResult ?? { data: '150', error: null };
  };
  await review.events.submit(event);
  assert.deepEqual(ranges, ['2026-12-04T16:00:00.000Z', '2026-12-05T16:00:00.000Z']);
  assert.deepEqual(calls, [['get_accounting_cash_day_total', { p_day: '2026-12-05' }]]);
  assert.match(nodes['cash-ledger-review-status'].textContent, /NT\$150/);
  assert.equal(nodes['cash-ledger-events'].children.length, 2);
  const opening = nodes['cash-ledger-opening'];
  const counted = nodes['cash-ledger-counted'];
  const difference = nodes['cash-ledger-difference'];
  assert.equal(nodes['cash-ledger-count'].hidden, false);
  opening.valueAsNumber = 100;
  counted.valueAsNumber = 225;
  counted.events.input();
  assert.match(difference.textContent, /預期現金 NT\$250｜現金短少 NT\$25/);
  counted.valueAsNumber = 250;
  counted.events.input();
  assert.match(difference.textContent, /帳實相符/);
  client.aggregateResult = { data: null, error: {} };
  await review.events.submit(event);
  assert.equal(nodes['cash-ledger-count'].hidden, true);
  signOut();
  assert.equal(nodes['cash-ledger'].hidden, true);
  assert.equal(nodes['cash-ledger-events'].children.length, 0);
});
