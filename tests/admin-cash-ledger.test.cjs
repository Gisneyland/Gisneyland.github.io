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
    'cash-ledger-review-form', 'cash-ledger-review-status', 'cash-ledger-events'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  const entry = nodes['cash-ledger-entry'];
  const review = nodes['cash-ledger-review-form'];
  const button = element();
  entry.elements = { receipt: element(), action: element(), amount: element() };
  entry.elements.action.options = ['receive', 'correct', 'refund'].map(value => ({ value }));
  entry.querySelector = () => button;
  entry.reset = () => {
    entry.elements.action.value = 'receive';
    entry.elements.receipt.value = '';
    entry.elements.amount.valueAsNumber = NaN;
  };
  review.elements = { date: element() };
  const document = element();
  document.createElement = element;
  document.getElementById = id => nodes[id];
  let signOut;
  let serial = 0;
  const calls = [];
  const ranges = [];
  const client = {
    auth: { onAuthStateChange(fn) { signOut = () => fn('SIGNED_OUT'); } },
    rpc(name, data) {
      calls.push([name, { ...data }]);
      return client.result;
    },
    from(table) {
      assert.equal(table, 'cash_ledger_events');
      return {
        select() { return this; },
        gte(column, value) { assert.equal(column, 'recorded_at'); ranges.push(value); return this; },
        lt(column, value) { assert.equal(column, 'recorded_at'); ranges.push(value); return this; },
        order() { return this; },
        range() { return client.rows; }
      };
    }
  };
  vm.runInNewContext(source, {
    document, window: { questionnaireSupabase: client },
    crypto: { randomUUID: () => `id-${++serial}` }
  });
  document.events.DOMContentLoaded();
  document.events['staff-profile-ready']({
    detail: { user_id: 'someone', account_role: role, approval_status: 'approved', privacy_consent_at: 'now' }
  });
  return { nodes, entry, review, client, calls, ranges, signOut };
}

test('screeners confirm actual cash with no default and reuse the same request after an ambiguous result', async () => {
  const { nodes, entry, client, calls } = setup('screener');
  const { receipt, action, amount } = entry.elements;
  assert.equal(nodes['cash-ledger'].hidden, false);
  assert.equal(nodes['cash-ledger-review'].hidden, true);
  assert.equal(action.options[2].disabled, true);
  assert.ok(Number.isNaN(amount.valueAsNumber));
  receipt.value = ' r-123 ';
  amount.valueAsNumber = 175;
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
});

test('administrator daily totals apply signed ledger movements within Taiwan dates and clear on sign-out', async () => {
  const { nodes, review, client, ranges, signOut } = setup('administrator');
  const day = review.elements.date;
  day.value = '2026-12-05';
  client.rows = { data: [
    { receipt: 'R-1', action: 'receive', amount: 200, delta: 200, recorded_at: '2026-12-04T18:00:00Z' },
    { receipt: 'R-1', action: 'refund', amount: 50, delta: -50, recorded_at: '2026-12-05T08:00:00Z' }
  ] };
  await review.events.submit(event);
  assert.deepEqual(ranges, ['2026-12-04T16:00:00.000Z', '2026-12-05T16:00:00.000Z']);
  assert.match(nodes['cash-ledger-review-status'].textContent, /NT\$150/);
  assert.equal(nodes['cash-ledger-events'].children.length, 2);
  signOut();
  assert.equal(nodes['cash-ledger'].hidden, true);
  assert.equal(nodes['cash-ledger-events'].children.length, 0);
});
