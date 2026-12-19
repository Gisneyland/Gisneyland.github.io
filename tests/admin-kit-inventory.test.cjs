const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const uiSource = fs.readFileSync(require.resolve('../assets/js/admin-ui.js'), 'utf8');
const source = fs.readFileSync(require.resolve('../assets/js/admin-kit-inventory.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const uuid = id => `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
const lotRow = (id, fields = {}) => ({
  id: uuid(id), kit: 'hiv_1_month', lot: `LOT-${id}`, available: 2, ...fields
});
const movement = (id, created_at, lotId = 1) => ({
  id: uuid(id), lot_id: uuid(lotId), created_at, action: 'use', delta: -id
});
const defer = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

function element(tag) {
  return {
    tag, children: [], events: {}, dataset: {}, validity: { valid: true }, value: '', disabled: false,
    addEventListener(name, handler) { this.events[name] = handler; },
    append(...nodes) {
      if (this.tag === 'select' && !this.children.length && nodes.length) this.value = nodes[0].value;
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
    setAttribute() {},
    reset() {},
    reportValidity() { return true; },
    fire(name, event) { return this.events[name]?.(event); }
  };
}

function fixture({ lots = [lotRow(1)], movements = [] } = {}) {
  const panel = element('section');
  const document = Object.assign(element('document'), { createElement: element, getElementById: () => panel });
  const calls = [];
  const writes = [];
  let auth;
  const client = {
    auth: { onAuthStateChange(fn) { auth = fn; } },
    from(table) {
      const call = { table, filters: [], sort: [], size: 1000 };
      const query = {
        select(columns) { call.columns = columns; return this; },
        order(column, { ascending = true } = {}) { call.sort.push([column, ascending]); return this; },
        limit(size) { call.size = size; return this; },
        range(from, to) { call.offset = from; call.size = to - from + 1; return this; },
        in(column, values) { call.filters.push(['in', column, values]); return this; },
        or(value) { call.cursor = value; return this; },
        then(resolve, reject) {
          calls.push(call);
          const rows = (table === 'screening_stock_lots' ? lots : movements).filter(row => {
            if (!call.filters.every(([op, column, value]) => {
              if (op === 'in') return value.includes(row[column]);
              if (op === 'eq') return row[column] === value;
              if (op === 'gt') return row[column] > value;
              if (op === 'gte') return Date.parse(row[column]) >= Date.parse(value);
              return Date.parse(row[column]) < Date.parse(value);
            })) return false;
            if (!call.cursor) return true;
            const [, at, id] = /^created_at\.lt\.([^,]+),and\(created_at\.eq\.\1,id\.lt\.([^)]+)\)$/.exec(call.cursor);
            return row.created_at < at || (row.created_at === at && row.id < id);
          }).sort((a, b) => {
            for (const [column, ascending] of call.sort) {
              if (a[column] !== b[column]) return (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1);
            }
            return 0;
          }).slice(call.offset || 0, (call.offset || 0) + call.size);
          const result = { data: rows };
          return Promise.resolve(client.intercept?.(call, result) ?? result).then(resolve, reject);
        }
      };
      for (const op of ['eq', 'gt', 'gte', 'lt']) query[op] = (column, value) => {
        call.filters.push([op, column, value]);
        return query;
      };
      return query;
    },
    async rpc(name, payload) { writes.push([name, { ...payload }]); return {}; }
  };
  const window = { questionnaireSupabase: client, StaffAccess: { canAccess: (profile, permission) => profile?.includes(permission) } };
  const ctx = { document, window, crypto: { randomUUID: () => uuid(1234) } };
  vm.runInNewContext(uiSource, ctx);
  vm.runInNewContext(source, ctx);
  document.fire('DOMContentLoaded');
  const profile = (...permissions) => document.fire('staff-profile-ready', { detail: permissions });
  const buttons = text => descendants(panel, 'button').find(button => button.textContent === text);
  const textOf = node => (node.textContent || '') + (node.children || []).map(textOf).join('');
  const lists = () => descendants(panel, 'ul').map(list => list.children.map(textOf));
  const moves = () => calls.filter(c => c.table === 'screening_stock_movements');
  return { panel, client, profile, signOut: () => auth('SIGNED_OUT'), calls, writes, buttons, lists, moves };
}

function descendants(node, tag) {
  return node.children.flatMap(child => [child, ...descendants(child, tag)]).filter(child => child.tag === tag);
}
function change(control, value) {
  control.value = value;
  control.fire('change');
}
const delta = row => Number(row.match(/數量(-?\d+)$/)[1]);

test('inventory stays permission-gated and aggregates all batches without date-filtering current totals or documents', async () => {
  const lots = Array.from({ length: 501 }, (_, i) => lotRow(i + 1));
  lots[500] = lotRow(501, { kit: 'syphilis_1_month', available: 7, purchase_order: 'PO-1', supplier_invoice: 'INV-1' });
  const inventory = fixture({ lots });
  inventory.profile('questionnaire.read', 'questionnaire.consultation');
  assert.deepEqual(inventory.panel.children, []);
  assert.deepEqual(inventory.calls, []);
  inventory.profile('inventory.manage');
  await tick();
  const [totals, batches] = inventory.lists();
  assert.deepEqual(totals, ['試劑HIV 一個月空窗期可用1000', '試劑HIV 三個月空窗期可用0', '試劑梅毒一個月空窗期可用7']);
  assert.equal(batches.length, 501);
  assert.match(batches.find(row => row.includes('LOT-501')), /採購單PO-1供應商發票INV-1/);
  assert.deepEqual(inventory.calls.filter(c => c.table === 'screening_stock_lots').map(c => c.filters),
    [[['gt', 'available', 0]], [['gt', 'available', 0], ['gt', 'id', uuid(500)]]]);
  const [start] = descendants(inventory.panel, 'input').filter(input => input.type === 'date');
  change(start, '2026-12-06');
  await tick();
  assert.deepEqual(inventory.lists().slice(0, 2), [totals, batches]);
  assert.equal(inventory.calls.length, 4);
  assert.equal(inventory.moves()[0].columns, 'id,lot_id,delta,action,created_at');
  assert.equal(descendants(inventory.panel, 'a').length, 0);
});

test('Taipei date filters include the entire end day, combine with batch, and can be cleared', async () => {
  const inventory = fixture({
    lots: [lotRow(1), lotRow(2)],
    movements: [
      movement(4, '2026-12-05T15:59:59.999999Z'),
      movement(2, '2026-12-05T16:00:00.000000Z'),
      movement(1, '2026-12-06T15:59:59.999999Z'),
      movement(5, '2026-12-06T16:00:00.000000Z'),
      movement(3, '2026-12-06T15:59:59.999999Z', 2)
    ]
  });
  inventory.profile('inventory.manage');
  await tick();
  assert.deepEqual(inventory.lists()[3].map(delta), [-5, -3, -1, -2, -4]);
  assert.match(inventory.lists()[3][0], /可用2/);
  const [start, end] = descendants(inventory.panel, 'input').filter(input => input.type === 'date');
  const batch = descendants(inventory.panel, 'select').at(-1);
  change(start, '2026-12-06');
  await tick();
  assert.deepEqual(inventory.lists()[3].map(delta), [-5, -3, -1, -2]);
  change(end, '2026-12-06');
  change(batch, uuid(1));
  await tick();
  assert.deepEqual(inventory.moves().at(-1).filters, [
    ['eq', 'lot_id', uuid(1)], ['gte', 'created_at', '2026-12-05T16:00:00.000Z'],
    ['lt', 'created_at', '2026-12-06T16:00:00.000Z']
  ]);
  assert.deepEqual(inventory.lists()[3].map(delta), [-1, -2]);
  const count = inventory.moves().length;
  change(start, '2026-12-07');
  await tick();
  assert.equal(inventory.moves().length, count);
  assert.deepEqual(inventory.lists()[3], []);
  assert.equal(inventory.buttons('下一頁').disabled, true);
  inventory.buttons('清除日期').fire('click');
  await tick();
  assert.equal(batch.value, uuid(1));
  assert.deepEqual(inventory.lists()[3].map(delta), [-5, -1, -2, -4]);
  change(end, '2026-12-06');
  await tick();
  assert.deepEqual(inventory.lists()[3].map(delta), [-1, -2, -4]);
});

test('timestamp/UUID cursor keeps pages stable across timestamp ties and new arrivals', async () => {
  const time = '2026-12-06T12:00:00.123456Z';
  const rows = Array.from({ length: 52 }, (_, i) => movement(i + 2, time));
  rows.push(movement(1, '2026-12-06T12:00:00.123457Z'), movement(999, '2026-12-06T12:00:00.123455Z'));
  const inventory = fixture({ movements: rows });
  inventory.profile('inventory.manage');
  await tick();
  const first = inventory.lists()[3].map(delta);
  assert.deepEqual(first, [-1, ...Array.from({ length: 49 }, (_, i) => i - 53)]);
  assert.deepEqual(inventory.moves()[0].sort, [['created_at', false], ['id', false]]);
  assert.equal(inventory.buttons('上一頁').disabled, true);
  assert.equal(inventory.buttons('下一頁').disabled, false);
  rows.push(movement(888, '2026-12-06T13:00:00.000000Z'));
  inventory.buttons('下一頁').fire('click');
  inventory.buttons('下一頁').fire('click');
  await tick();
  assert.equal(inventory.moves().length, 2);
  assert.equal(inventory.moves()[1].cursor, `created_at.lt.${time},and(created_at.eq.${time},id.lt.${uuid(5)})`);
  assert.deepEqual(inventory.lists()[3].map(delta), [-4, -3, -2, -999]);
  assert.equal(inventory.buttons('下一頁').disabled, true);
  inventory.buttons('上一頁').fire('click');
  assert.deepEqual(inventory.lists()[3].map(delta), first);
  inventory.buttons('更新庫存').fire('click');
  await tick();
  assert.equal(delta(inventory.lists()[3][0]), -888);
  assert.equal(inventory.buttons('上一頁').disabled, true);
});

test('superseded and signed-out reads cannot restore stale rows or change pagination', async () => {
  const at = '2026-12-06T12:00:00.000000Z';
  const inventory = fixture({ movements: Array.from({ length: 51 }, (_, i) => movement(i + 1, at)) });
  const stalePage = defer();
  const staleLots = defer();
  inventory.client.intercept = call => {
    if (call.cursor) return stalePage.promise;
    if (call.table === 'screening_stock_lots' && call.filters.length === 1 && inventory.calls.length === 1) return staleLots.promise;
  };
  inventory.profile('inventory.manage');
  await tick();
  inventory.buttons('下一頁').fire('click');
  const [start] = descendants(inventory.panel, 'input').filter(input => input.type === 'date');
  change(start, '2026-12-07');
  await tick();
  stalePage.resolve({ data: [movement(1, at)] });
  await tick();
  assert.deepEqual(inventory.lists()[3], []);
  assert.equal(inventory.buttons('上一頁').disabled, true);
  assert.equal(inventory.buttons('下一頁').disabled, true);
  inventory.signOut();
  staleLots.resolve({ data: Array.from({ length: 500 }, (_, i) => lotRow(i + 1)) });
  await tick();
  assert.deepEqual(inventory.panel.children, []);
  // 有效批次主查詢＋異動頁缺標籤時的一次 lot_id 補撈（issue #109）。
  assert.equal(inventory.calls.filter(call => call.table === 'screening_stock_lots').length, 2);
});

test('a failed next page keeps the current rows and can be retried', async () => {
  const at = '2026-12-06T12:00:00.000000Z';
  const inventory = fixture({ movements: Array.from({ length: 51 }, (_, i) => movement(i + 1, at)) });
  inventory.profile('inventory.manage');
  await tick();
  const first = inventory.lists()[3];
  inventory.client.intercept = call => call.cursor ? { error: new Error('request failed') } : undefined;
  inventory.buttons('下一頁').fire('click');
  await tick();
  assert.deepEqual(inventory.lists()[3], first);
  assert.equal(inventory.buttons('上一頁').disabled, true);
  assert.equal(inventory.buttons('下一頁').disabled, false);
  inventory.client.intercept = null;
  inventory.buttons('下一頁').fire('click');
  await tick();
  assert.deepEqual(inventory.lists()[3].map(delta), [-1]);
  assert.equal(inventory.buttons('下一頁').disabled, true);
});

test('existing write RPCs refresh the live batches and history without removing the filter', async () => {
  const lots = [lotRow(1)];
  const inventory = fixture({ lots });
  inventory.profile('inventory.manage');
  await tick();
  const [receive, adjust] = descendants(inventory.panel, 'form');
  const [lot, units, po, invoice] = descendants(receive, 'input');
  lot.value = ' LOT-1 ';
  units.valueAsNumber = 4;
  po.value = ' PO-1 ';
  invoice.value = ' INV-1 ';
  const [start] = descendants(inventory.panel, 'input').filter(input => input.type === 'date');
  change(start, '2026-12-06');
  lots[0] = lotRow(1, { available: 6 });
  await receive.fire('submit', { preventDefault() {} });
  await tick();
  assert.match(inventory.lists()[0][0], /可用6$/);
  assert.deepEqual(inventory.writes[0], ['receive_screening_stock', {
    p_kit: 'hiv_1_month', p_lot: 'LOT-1', p_quantity: 4, p_purchase_order: 'PO-1',
    p_supplier_invoice: 'INV-1', p_request_id: uuid(1234)
  }]);
  const [batch] = descendants(adjust, 'select');
  batch.value = uuid(1);
  descendants(adjust, 'input')[0].valueAsNumber = 2;
  lots[0] = lotRow(1, { available: 4 });
  await adjust.fire('submit', { preventDefault() {} });
  await tick();
  assert.match(inventory.lists()[0][0], /可用4$/);
  assert.equal(batch.value, uuid(1));
  assert.deepEqual(inventory.writes[1], ['record_screening_stock', {
    p_lot_id: uuid(1), p_action: 'waste', p_quantity: 2, p_response_id: null, p_request_id: uuid(1234)
  }]);
  assert.deepEqual(inventory.moves().at(-1).filters, [['gte', 'created_at', '2026-12-05T16:00:00.000Z']]);
});
