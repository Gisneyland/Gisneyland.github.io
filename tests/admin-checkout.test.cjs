const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { setImmediate: nextTurn } = require('node:timers/promises');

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
    'checkout_provider', 'settlement', 'payment_url', 'sort_order', 'enabled'].map(name => [name, element()]));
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

function paymentHarness() {
  const source = fs.readFileSync(require.resolve('../assets/js/admin-response-payments.js'), 'utf8');
  const responses = [];
  const invokes = [];
  const calls = [];
  const response = { id: 42 };
  const responseDetails = element();
  const dialog = { open: true };
  const lookupNodes = Object.fromEntries(['', '-form', '-id', '-status', '-result']
    .map(suffix => [`payment-order-lookup${suffix}`, element()]));
  const browseNodes = Object.fromEntries(['form', 'start', 'end', 'state', 'status', 'summary', 'result', 'next']
    .map(suffix => [suffix, element()]));
  lookupNodes['payment-order-lookup'].hidden = true;
  const admin = { account_role: 'administrator', approval_status: 'approved', privacy_consent_at: '2026-12-05' };
  let selected = response;
  const pendingRead = () => new Promise(resolve => responses.push(resolve));
  const client = {
    rpc(name, args) {
      calls.push(['rpc', name, name === 'get_accounting_payment_order' ? args.p_order_id : { ...args }]);
      return pendingRead();
    },
    functions: {
      invoke(name, options) {
        calls.push(['invoke', name, JSON.parse(JSON.stringify(options))]);
        return new Promise(resolve => invokes.push(resolve));
      }
    },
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
          return pendingRead();
        },
        single() {
          calls.push(['single']);
          return pendingRead();
        },
        maybeSingle() {
          calls.push(['maybeSingle']);
          return pendingRead();
        }
      };
    }
  };
  const context = vm.createContext({
    document: { createElement: element, getElementById: id => lookupNodes[id] ?? browseNodes[id.replace('payment-order-browse-', '')] },
    activeStaffProfile: admin, activeUser: { id: 'admin-user' }, responseDetails,
    isCurrentDialog: record => dialog.open && record.id === selected.id,
    showStatus(status, message, error = false) { Object.assign(status, { textContent: message, hidden: false, error }); },
    formatDate: value => `formatted ${value}`,
    formatTaipeiDateTime: value => `formatted ${value}`,
    getTaipeiParts: () => ({ year: '2026', month: '11', day: '08' }),
    window: { questionnaireSupabase: client, StaffAccess: {
      canAccess: (profile, permission) => profile?.approval_status === 'approved' && profile.privacy_consent_at
        && (profile.account_role === 'administrator' || profile.permissions?.includes(permission))
    } }
  });
  // Structure phase 2: the module registers its functions on ctx; the
  // sandbox doubles as ctx so profile/user assignments stay in sync.
  vm.runInContext(source, context);
  context.window.AdminResponsePayments.register(context);
  const orders = [
    { id: 'first-order', kind: 'hiv', amount: 200, currency: 'TWD', method_label: 'LINE Pay', transaction_id: '123',
      created_at: 'ordered-at', refunded_amount: 0 },
    { id: 'second-order', kind: 'syphilis', amount: 300, currency: 'TWD', method_label: 'LINE Pay', transaction_id: '234',
      created_at: 'ordered-at', confirmed_at: 'confirmed-at', refunded_amount: 0, last_checked_at: 'checked-at' }
  ];
  const open = (record = response) => {
    selected = record;
    dialog.open = true;
    const panel = context.buildPaymentReconciliation();
    responseDetails.replaceChildren(...(panel ? [panel] : []));
    return { panel, load: panel && context.loadPaymentReconciliation(record, panel) };
  };
  return { context, admin, response, responses, dialog, orders, open, calls, invokes, lookupNodes, browseNodes };
}

test('payment reconciliation visibility requires approved administrators with privacy consent', async () => {
  const { context, admin, open, calls, responses, orders } = paymentHarness();
  for (const profile of [
    null,
    { ...admin, account_role: 'screener', permissions: ['questionnaire.read', 'staff.manage'] },
    { ...admin, approval_status: 'pending' },
    { ...admin, privacy_consent_at: null }
  ]) {
    context.activeStaffProfile = profile;
    assert.equal(open().panel, null);
  }
  assert.equal(calls.length, 0);

  context.activeStaffProfile = admin;
  const { panel, load } = open();
  responses[0]({ data: orders });
  await load;
  context.activeStaffProfile = { ...admin, account_role: 'screener' };
  await panel.children[3].children[1].children[1].events.click();
  assert.equal(calls.some(([call]) => call === 'invoke'), false, 'a stale button cannot run after loss of role');
});

test('reconciliation reads only the current response and shows payment, refund and check details', async () => {
  const { responses, dialog, orders, open, calls } = paymentHarness();
  const { panel: oldPanel, load: oldLoad } = open();
  const { panel, load } = open();
  responses[0]({ data: orders });
  responses[1]({ data: orders });
  await Promise.all([oldLoad, load]);

  assert.deepEqual(calls.slice(0, 4), [
    ['from', 'screening_payment_orders'],
    ['select', 'id,kind,amount,currency,method_label,transaction_id,confirmed_at,refunded_amount,last_checked_at,created_at'],
    ['eq', 'response_id', 42],
    ['order', 'created_at']
  ]);
  assert.equal(panel.dataset.tab, 'overview');
  assert.equal(oldPanel.children[3].children.length, 0, 'a superseded panel for the same response is untouched');
  const [, note, status, list] = panel.children;
  assert.match(note.textContent, /不會請款或退款/);
  assert.equal(status.hidden, true);
  const [hiv, pendingRow, syphilis, confirmedRow] = list.children;
  const [pending] = pendingRow.children;
  const [confirmed] = confirmedRow.children;
  assert.equal(hiv.textContent, 'HIV');
  assert.equal(pending.children[0].textContent, '待確認（不視為已付款）');
  assert.match(pending.children[1], /LINE Pay.*TWD 200.*123.*formatted ordered-at/);
  assert.match(pending.children[1], /退款金額：TWD 0.*最近對帳時間：—/);
  assert.equal(syphilis.textContent, '梅毒');
  assert.equal(confirmed.children[0].textContent, '已確認付款');
  assert.match(confirmed.children[1], /LINE Pay.*TWD 300.*234.*formatted confirmed-at/);
  assert.match(confirmed.children[1], /最近對帳時間：formatted checked-at/);

  const { panel: closedPanel, load: closedLoad } = open();
  dialog.open = false;
  responses[2]({ data: orders });
  await closedLoad;
  assert.equal(closedPanel.children[3].children.length, 0);

  const { panel: navigatedPanel, load: navigatedLoad } = open();
  const { load: nextLoad } = open({ id: 43 });
  responses[3]({ error: {} });
  responses[4]({ data: [] });
  await Promise.all([navigatedLoad, nextLoad]);
  assert.equal(navigatedPanel.children[2].textContent, '正在載入付款紀錄。');
});

test('reconciliation POST targets one order and refreshes only its saved details', async () => {
  const { responses, orders, open, calls, invokes } = paymentHarness();
  const { panel, load } = open();
  responses[0]({ data: orders });
  await load;
  const [, , , list] = panel.children;
  const [summary, button, status] = list.children[1].children;
  const run = button.events.click();
  assert.equal(button.disabled, true);
  await button.events.click();
  assert.equal(invokes.length, 1);
  assert.deepEqual(calls.at(-1), ['invoke', 'screening-payments', {
    method: 'POST', body: { action: 'reconcile', order_id: 'first-order' }
  }]);
  invokes[0]({ data: { status: 'partially_refunded', checkout_url: 'https://pay.example/not-opened' } });
  await nextTurn();
  assert.deepEqual(calls.slice(-3), [['eq', 'response_id', 42], ['eq', 'id', 'first-order'], ['single']]);
  responses[1]({ data: { ...orders[0], confirmed_at: 'confirmed-at', refunded_amount: 101, last_checked_at: 'new-check' } });
  await run;
  assert.equal(summary.children[0].textContent, '已部分退款');
  assert.match(summary.children[1], /退款金額：TWD 101.*最近對帳時間：formatted new-check/);
  assert.equal(list.children[3].children[0].children[0].textContent, '已確認付款');
  assert.equal(status.error, false);
  assert.equal(button.disabled, false);

  const throttled = button.events.click();
  invokes[1]({ data: { status: 'throttled' } });
  await nextTurn();
  responses[2]({ data: { ...orders[0], confirmed_at: 'confirmed-at', refunded_amount: 200, last_checked_at: 'newer-check' } });
  await throttled;
  assert.equal(summary.children[0].textContent, '已全額退款');
  assert.match(status.textContent, /剛查詢過/);
  assert.equal(button.disabled, false);
});

test('reconciliation errors preserve payment state and late results do not update stale dialogs', async () => {
  const { responses, orders, open, invokes, calls, context } = paymentHarness();
  const { panel, load } = open();
  responses[0]({ data: orders });
  await load;
  const [summary, button, status] = panel.children[3].children[1].children;
  const failed = button.events.click();
  invokes[0]({ error: {} });
  await failed;
  assert.equal(summary.children[0].textContent, '待確認（不視為已付款）');
  assert.equal(status.error, true);
  assert.equal(button.disabled, false);

  const stale = button.events.click();
  const { panel: nextPanel, load: nextLoad } = open({ id: 43 });
  responses[1]({ data: [] });
  invokes[1]({ data: { status: 'confirmed' } });
  await Promise.all([stale, nextLoad]);
  assert.equal(calls.some(([call]) => call === 'single'), false, 'late provider response skips the follow-up read');
  assert.match(nextPanel.children[2].textContent, /沒有可查閱的付款紀錄/);

  const { panel: lastPanel, load: lastLoad } = open();
  responses[2]({ data: orders });
  await lastLoad;
  const [lastSummary, lastButton] = lastPanel.children[3].children[1].children;
  const lastRun = lastButton.events.click();
  invokes[2]({ data: { status: 'confirmed' } });
  await nextTurn();
  context.activeUser = null;
  responses[3]({ data: { ...orders[0], confirmed_at: 'confirmed-at' } });
  await lastRun;
  assert.equal(lastSummary.children[0].textContent, '待確認（不視為已付款）');
});

test('delegated accounting lookup uses only the financial projection and reuses reconciliation', async () => {
  const { context, lookupNodes, calls, responses, orders, invokes } = paymentHarness();
  const [panel, form, input, status, result] = Object.values(lookupNodes);
  const setAccess = context.initializePaymentOrderLookup();
  const submit = () => form.events.submit({ preventDefault() {} });
  const id = 'a1234567-89ab-4cde-8fab-123456789abc';
  context.activeStaffProfile = { ...context.activeStaffProfile, account_role: 'screener', permissions: ['accounting.read'] };
  assert.equal(context.buildPaymentReconciliation(), null);

  input.value = id;
  await submit();
  assert.equal(calls.length, 0, 'hidden lookup does not query');
  setAccess(true);
  assert.equal(panel.hidden, false);
  input.value = '123';
  await submit();
  assert.match(status.textContent, /UUID/);
  assert.equal(calls.length, 0);

  input.value = ` ${id.toUpperCase()} `;
  const lookup = submit();
  assert.deepEqual(calls, [['rpc', 'get_accounting_payment_order', id]]);
  const detached = { ...orders[0], id, donor_receipt_reference: 'DON-42', method_label: 'Sensitive label' };
  responses[0]({ data: detached });
  await lookup;
  const [label, row] = result.children;
  const [summary, button] = row.children;
  assert.equal(label.textContent, 'LINE Pay');
  assert.match(summary.children[1], /收據編號：DON-42/);
  assert.doesNotMatch(summary.children[1], /Sensitive label/);
  assert.match(summary.children[1], new RegExp(`訂單 UUID：${id}`));
  const recheck = button.events.click();
  assert.deepEqual(calls.at(-1), ['invoke', 'screening-payments', {
    method: 'POST', body: { action: 'reconcile', order_id: id }
  }]);
  invokes[0]({ data: { status: 'partially_refunded' } });
  await nextTurn();
  assert.deepEqual(calls.at(-1), ['rpc', 'get_accounting_payment_order', id]);
  responses[1]({ data: { ...detached, refunded_amount: 20, last_checked_at: 'checked-now' } });
  await recheck;
  assert.match(summary.children[1], /退款金額：TWD 20.*formatted checked-now/);
});

test('new UUID searches and access loss clear private results and ignore pending requests', async () => {
  const { context, admin, lookupNodes, calls, responses, orders } = paymentHarness();
  const [panel, form, input, status, result] = Object.values(lookupNodes);
  const setAccess = context.initializePaymentOrderLookup();
  const submit = () => form.events.submit({ preventDefault() {} });
  const firstId = 'a1234567-89ab-4cde-8fab-123456789abc';
  const secondId = 'b1234567-89ab-4cde-8fab-123456789abc';
  setAccess(true);
  input.value = firstId;
  const first = submit();
  input.value = secondId;
  input.events.input();
  const second = submit();
  responses[1]({ data: null });
  await second;
  responses[0]({ data: { ...orders[0], id: firstId } });
  await first;
  assert.equal(result.children.length, 0);
  assert.match(status.textContent, /查無此付款訂單/);

  const pending = submit();
  context.activeStaffProfile = { ...admin, account_role: 'screener' };
  setAccess(false);
  responses[2]({ data: { ...orders[0], id: secondId } });
  await pending;
  assert.equal(panel.hidden, true);
  assert.equal(result.children.length, 0);
  assert.equal(status.hidden, true);
  assert.equal(input.value, '');
  const previousCallCount = calls.length;
  await submit();
  assert.equal(calls.length, previousCallCount);
});

test('LINE Pay browse uses the Taiwan date range, filtered totals, and an exact keyset cursor', async () => {
  const { context, calls, responses, orders, browseNodes, invokes } = paymentHarness();
  const { form, start, end, state, summary, status, result, next } = browseNodes;
  const setAccess = context.initializePaymentOrderLookup();
  const submit = () => form.events.submit({ preventDefault() {} });
  context.activeStaffProfile = { ...context.activeStaffProfile, account_role: 'screener', permissions: ['accounting.read'] };
  setAccess(true);
  assert.equal(start.value, '2026-11-08');
  assert.equal(end.value, '2026-11-08');
  start.value = '2026-10-08';
  await submit();
  assert.match(status.textContent, /31 天/);
  assert.equal(calls.length, 0);
  start.value = '2026-11-01';
  state.value = 'partially_refunded';
  const filters = { p_start_day: start.value, p_end_day: end.value, p_status: state.value };
  const order = { ...orders[0], refunded_amount: 20, method_label: 'Not rendered', donor_receipt_reference: 'DON-42' };
  const cursor = { created_at: '2026-11-08T00:00:00.000001+08:00', id: '12345678-1234-1234-1234-123456789abc' };
  const totals = { order_count: 51, pending_count: 0, confirmed_gross: 8500, refunded_total: 180, net: 8320 };
  const firstPage = submit();
  assert.deepEqual(calls.at(-1), ['rpc', 'list_accounting_payment_orders', {
    ...filters, p_before_created_at: null, p_before_id: null
  }]);
  responses[0]({ data: { summary: totals, orders: [order], next_cursor: cursor } });
  await firstPage;
  assert.match(summary.textContent, /不限本頁.*51 筆.*待確認 0 筆.*8500.*180.*8320/);
  assert.equal(next.hidden, false);
  assert.match(result.children[1].children[0].children[1], /DON-42/);
  assert.doesNotMatch(result.children[1].children[0].children[1], /Not rendered/);

  const secondPage = next.events.click();
  assert.deepEqual(calls.at(-1), ['rpc', 'list_accounting_payment_orders', {
    ...filters, p_before_created_at: cursor.created_at, p_before_id: cursor.id
  }]);
  responses[1]({ error: new Error() });
  await secondPage;
  assert.equal(next.disabled, false, 'failed page can be retried');
  const retry = next.events.click();
  responses[2]({ data: { summary: totals, orders: [order], next_cursor: null } });
  await retry;
  assert.match(status.textContent, /第 2 頁/);
  assert.equal(next.hidden, true);
  const recheck = result.children[1].children[1].events.click();
  invokes[0]({ data: { status: 'refunded' } });
  await nextTurn();
  assert.deepEqual(calls.at(-1), ['rpc', 'get_accounting_payment_order', order.id]);
  assert.equal(summary.hidden, true);
  assert.match(status.textContent, /請重新查詢/);
  responses[3]({ data: { ...order, refunded_amount: 200 } });
  await recheck;
  assert.equal(result.children[1].children[0].children[0].textContent, '已全額退款');
});

test('edited browse filters, account changes, and access loss discard in-flight results', async () => {
  const { context, calls, responses, orders, browseNodes } = paymentHarness();
  const { form, state, result, summary, next, status } = browseNodes;
  const setAccess = context.initializePaymentOrderLookup();
  const submit = () => form.events.submit({ preventDefault() {} });
  const response = { data: { summary: {}, orders, next_cursor: { id: 'more' } } };
  await submit();
  assert.equal(calls.length, 0);
  setAccess(true);
  const first = submit();
  state.value = 'pending';
  form.events.input();
  const second = submit();
  context.activeUser = { id: 'different-account' };
  setAccess(true, true);
  const third = submit();
  setAccess(false);
  responses.forEach(resolve => resolve(response));
  await Promise.all([first, second, third]);
  assert.equal(result.children.length, 0);
  assert.equal(state.value, 'all');
  assert.equal(summary.hidden, true);
  assert.equal(next.hidden, true);
  assert.equal(status.hidden, true);
});
