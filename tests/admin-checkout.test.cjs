const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function element() {
  return {
    value: '', children: [], events: {}, dataset: {}, classList: { toggle() {} },
    addEventListener(type, listener) { this.events[type] = listener; },
    setAttribute() {},
    setCustomValidity(validity) { this.validity = validity; },
    append(...nodes) {
      for (const node of nodes) if (typeof node === 'object') node.parentElement = this;
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      for (const node of this.children) if (typeof node === 'object') node.parentElement = null;
      this.children = [];
      this.append(...nodes);
    }
  };
}

test('payment settings load and save an optional verified provider while retaining the fixed URL', async () => {
  const ids = ['payment-method-settings', 'payment-method-settings-form', 'payment-method-settings-fields',
    'payment-method-follow-up-label', 'payment-method-settings-reload', 'payment-method-settings-status'];
  const nodes = Object.fromEntries(ids.map(id => [id, element()]));
  const form = nodes['payment-method-settings-form'];
  const panel = nodes['payment-method-settings'];
  form.elements = Object.fromEntries(['method', 'label', 'follow_up_type', 'follow_up_label', 'account_display',
    'checkout_provider', 'payment_url', 'sort_order', 'enabled'].map(name => [name, element()]));
  form.elements.sort_order.valueAsNumber = 100;
  form.reportValidity = () => true;
  const { checkout_provider, payment_url } = form.elements;
  const writes = [];
  const events = {};
  const document = {
    addEventListener(type, listener) { events[type] = listener; },
    getElementById(id) { return nodes[id]; }
  };
  const client = {
    auth: { onAuthStateChange() {} },
    from(table) {
      assert.equal(table, 'payment_methods');
      return {
        update(payload) {
          writes.push({ ...payload });
          return { eq: () => ({ select: () => ({ single: async () => ({ data: { id: 'line_pay' } }) }) }) };
        }
      };
    }
  };
  const fixedUrl = 'https://pay.example/order';
  vm.runInNewContext(fs.readFileSync(require.resolve('../assets/js/admin-payment-methods.js'), 'utf8'), {
    document, Option: function Option() {},
    window: { questionnaireSupabase: client, PaymentMethods: {
      load: async () => [{ id: 'line_pay', label: 'LINE Pay', payment_url: fixedUrl, checkout_provider: 'line_pay' }],
      normalizePaymentUrl: value => value.startsWith('https://') ? value : null
    } }
  });
  events.DOMContentLoaded();
  events['staff-profile-ready']({
    detail: { account_role: 'administrator', approval_status: 'approved', privacy_consent_at: '2026-12-05' }
  });
  await nodes['payment-method-settings-reload'].events.click();
  assert.equal(panel.hidden, false);
  form.elements.method.value = 'line_pay';
  form.elements.method.events.change();
  assert.equal(checkout_provider.value, 'line_pay');
  assert.equal(payment_url.disabled, true);
  await form.events.submit({ preventDefault() {} });
  assert.equal(writes[0].checkout_provider, 'line_pay');
  assert.equal(writes[0].payment_url, fixedUrl);

  checkout_provider.value = '';
  checkout_provider.events.change();
  assert.equal(payment_url.disabled, false);
  assert.equal(payment_url.value, fixedUrl);
  await form.events.submit({ preventDefault() {} });
  assert.equal(writes[1].checkout_provider, null);
});

test('reconciliation projects read-only fields and distinguishes pending from confirmed', async () => {
  const source = fs.readFileSync(require.resolve('../assets/js/admin.js'), 'utf8');
  const responses = [];
  const calls = [];
  const response = { id: 42 };
  const responseDetails = element();
  const dialog = { open: true };
  let selectedId = response.id;
  const client = {
    from(table) {
      calls.push(['from', table]);
      return {
        select(columns) {
          calls.push(['select', columns]);
          return this;
        },
        eq(column, value) {
          calls.push(['eq', column, value]);
          return this;
        },
        order(column) {
          calls.push(['order', column]);
          return new Promise(resolve => responses.push(resolve));
        }
      };
    }
  };
  const context = vm.createContext({
    document: { createElement: element }, activeStaffProfile: {}, responseDetails,
    isCurrentDialog: record => dialog.open && record.id === selectedId,
    showStatus(status, message) { status.textContent = message; },
    formatDate: value => `formatted ${value}`,
    window: { questionnaireSupabase: client }
  });
  vm.runInContext(source.slice(source.indexOf('  function buildPaymentReconciliation('),
    source.indexOf('  function requestCloseDialog(')), context);
  const oldPanel = context.buildPaymentReconciliation();
  responseDetails.append(oldPanel);
  const oldLoad = context.loadPaymentReconciliation(response, oldPanel);
  const panel = context.buildPaymentReconciliation();
  responseDetails.replaceChildren(panel);
  const load = context.loadPaymentReconciliation(response, panel);
  const orders = [
    { kind: 'hiv', amount: 200, currency: 'TWD', method_label: 'LINE Pay', transaction_id: '123', created_at: 'ordered-at' },
    { kind: 'syphilis', amount: 300, currency: 'TWD', method_label: 'LINE Pay', transaction_id: '234',
      created_at: 'ordered-at', confirmed_at: 'confirmed-at' }
  ];
  responses[0]({ data: orders });
  responses[1]({ data: orders });
  await Promise.all([oldLoad, load]);

  assert.deepEqual(calls.slice(0, 4), [
    ['from', 'screening_payment_orders'],
    ['select', 'id,kind,amount,currency,method_label,transaction_id,confirmed_at,created_at'],
    ['eq', 'response_id', 42],
    ['order', 'created_at']
  ]);
  assert.equal(panel.dataset.tab, 'overview');
  assert.equal(oldPanel.children[2].children.length, 0, 'a superseded panel for the same response is untouched');
  const [, status, list] = panel.children;
  assert.equal(status.hidden, true);
  const [hiv, pending, syphilis, confirmed] = list.children;
  assert.equal(hiv.textContent, 'HIV');
  assert.equal(pending.children[0].textContent, '待確認（不視為已付款）');
  assert.match(pending.children[1], /LINE Pay.*TWD 200.*123.*formatted ordered-at/);
  assert.equal(syphilis.textContent, '梅毒');
  assert.equal(confirmed.children[0].textContent, '已確認付款');
  assert.match(confirmed.children[1], /LINE Pay.*TWD 300.*234.*formatted confirmed-at/);

  const closedPanel = context.buildPaymentReconciliation();
  responseDetails.replaceChildren(closedPanel);
  const closedLoad = context.loadPaymentReconciliation(response, closedPanel);
  dialog.open = false;
  responses[2]({ data: orders });
  await closedLoad;
  assert.equal(closedPanel.children[2].children.length, 0);

  dialog.open = true;
  const navigatedLoad = context.loadPaymentReconciliation(response, closedPanel);
  selectedId = 43;
  responses[3]({ error: {} });
  await navigatedLoad;
  assert.equal(closedPanel.children[1].textContent, '正在載入付款紀錄。');
});
