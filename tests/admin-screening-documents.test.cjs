const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const uiSource = fs.readFileSync(require.resolve('../assets/js/admin-ui.js'), 'utf8');
const source = fs.readFileSync(require.resolve('../assets/js/admin-screening-documents.js'), 'utf8');
const admin = { account_role: 'administrator', approval_status: 'approved', privacy_consent_at: 'now' };
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const calls = [];
  const sandbox = { document: { createElement }, window: {}, queueMicrotask };
  const client = {
    result: { data: { cash: null, line_pay: [] } },
    rpc(name, payload) {
      calls.push([name, { ...payload }]);
      return name === 'get_screening_document_links' ? this.result : this.writeResult || {};
    }
  };
  sandbox.window.questionnaireSupabase = client;
  vm.runInNewContext(uiSource, sandbox);
  vm.runInNewContext(source, sandbox);
  let active = true;
  const build = profile => sandbox.window.ScreeningDocuments.build({ id: 18 }, profile, () => active);
  return { build, calls, client, leave: () => { active = false; } };
}

function createElement(tag) {
  return {
    tag, children: [], dataset: {}, events: {}, isConnected: false,
    addEventListener(event, callback) { this.events[event] = callback; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute() {},
    setCustomValidity(message) { this.invalidMessage = message; },
    reportValidity() {}
  };
}

function descendants(node, tag) {
  return node.children.flatMap(child => [child, ...descendants(child, tag)]).filter(child => child.tag === tag);
}

function submit(form, value) {
  descendants(form, 'input')[0].value = value;
  form.events.submit({ preventDefault() {} });
}

test('only an approved administrator with consent is allowed to build and load the attached panel', async () => {
  const { build, calls } = fixture();
  assert.equal(build({ ...admin, account_role: 'screener' }), null);
  assert.equal(build({ ...admin, approval_status: 'pending' }), null);
  assert.equal(build({ ...admin, privacy_consent_at: null }), null);
  assert.equal(build(null), null);
  assert.equal(build(admin).tag, 'details');
  await tick();
  assert.deepEqual(calls, []);
  const panel = build(admin);
  panel.isConnected = true;
  await tick();
  assert.deepEqual(calls, [['get_screening_document_links', { p_response_id: 18 }]]);
});

test('validates document numbers and saves only against the displayed cash receipt or order', async () => {
  const { build, client, calls } = fixture();
  const panel = build(admin);
  panel.isConnected = true;
  await tick();
  const [linkForm] = descendants(panel, 'form');
  submit(linkForm, 'https://example.test');
  assert.ok(descendants(linkForm, 'input')[0].invalidMessage);
  assert.equal(calls.length, 1);

  client.result = { data: {
    cash: { receipt: 'CASH-19', gross: 200, refunded: 200, donor_receipt_reference: 'DOC-2' },
    line_pay: [{ id: 'order-id', kind: 'hiv', amount: 300, confirmed_at: null, refunded_amount: 0,
      donor_receipt_reference: 'DOC-3' }]
  } };
  submit(linkForm, ' cash-19 ');
  await tick();
  assert.deepEqual(calls[1], ['set_screening_cash_document_link', {
    p_response_id: 18, p_expected_receipt: null, p_cash_receipt: 'CASH-19'
  }]);
  const paragraphs = descendants(panel, 'p').map(node => node.textContent);
  assert.ok(paragraphs.some(text => text?.includes('已全額退款')));
  assert.ok(paragraphs.some(text => text?.includes('未確認付款')));
  assert.ok(paragraphs.some(text => text?.includes('供應商發票不在此登記')));
  const [cashForm, orderForm] = descendants(panel, 'form');
  assert.equal(descendants(cashForm, 'input')[0].value, 'DOC-2');
  assert.equal(descendants(orderForm, 'input')[0].value, 'DOC-3');
  submit(cashForm, 'D-4');
  await tick();
  assert.deepEqual(calls[3], ['set_screening_donor_receipt_reference', {
    p_response_id: 18, p_cash_receipt: 'CASH-19', p_order_id: null, p_reference: 'D-4'
  }]);
  submit(descendants(panel, 'form')[1], ' D-5 ');
  await tick();
  assert.deepEqual(calls[5], ['set_screening_donor_receipt_reference', {
    p_response_id: 18, p_cash_receipt: null, p_order_id: 'order-id', p_reference: 'D-5'
  }]);
});

test('ignores delayed private data and blocks mutations once the dialog or account changes', async () => {
  const { build, calls, client, leave } = fixture();
  let completeRead;
  client.result = new Promise(resolve => { completeRead = resolve; });
  const panel = build(admin);
  panel.isConnected = true;
  await tick();
  leave();
  completeRead({ data: { cash: { receipt: 'PRIVATE-1' }, line_pay: [] } });
  await tick();
  assert.equal(descendants(panel, 'fieldset')[0].hidden, true);
  descendants(panel, 'button')[0].events.click();
  assert.equal(calls.length, 1);
});
