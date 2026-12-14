const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('assets/js/admin-resource-center.js', 'utf8');
const sql = fs.readFileSync('supabase/migrations/202612150001_resource_center.sql', 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function element(tag) {
  return {
    tag, children: [], events: {}, value: '',
    append(...children) {
      if (this.tag === 'select' && !this.children.length && children.length) this.value = children[0].value;
      this.children.push(...children);
      this.firstChild = this.children[0];
    },
    replaceChildren(...children) { this.children = []; this.append(...children); },
    addEventListener(name, fn) { this.events[name] = fn; },
    setAttribute() {},
    reset() {}
  };
}

function fixture(admin = true, extraLots = []) {
  const rows = {
    finance_accounts: [{ id: 'a', label: '現金', enabled: true, accounting_code: null }],
    accounting_codes: [{ code: '100', label: '資產', enabled: true }, { code: '200', label: '舊科目', enabled: false }],
    catalog_items: [{ id: 'p', label: '試劑', enabled: true }, { id: 'old', label: '舊試劑', enabled: false }],
    screening_stock_lots: [
      { id: 'l1', kit: 'hiv_1_month', lot: 'A', available: 2, catalog_item_id: null },
      { id: 'l2', kit: 'hiv_1_month', lot: 'B', available: 1, catalog_item_id: 'old' },
      { id: 'l3', kit: 'hiv_1_month', lot: 'C', available: 1, catalog_item_id: 'p' },
      ...extraLots
    ].sort((a, b) => a.id.localeCompare(b.id))
  };
  const calls = [];
  const panel = element('section');
  const document = Object.assign(element('document'), { createElement: element, getElementById: () => panel });
  const db = {
    auth: { onAuthStateChange() {} },
    rpc(name, args) {
      calls.push({ rpc: name, args });
      return Promise.resolve({ data: name === 'get_center_health' ? [] : null });
    },
    from(table) {
      const query = {
        filters: [], size: Infinity,
        select() { return this; }, order() { return this; },
        update(value) { this.updateValue = value; return this; },
        eq(key, value) { calls.push({ table, update: this.updateValue, key, value }); return Promise.resolve({}); },
        then(resolve, reject) {
          const data = (rows[table] || []).filter(row => this.filters.every(([key, value]) => row[key] > value)).slice(0, this.size);
          return Promise.resolve({ data }).then(resolve, reject);
        }
      };
      query.gt = function (key, value) { this.filters.push([key, value]); return this; };
      query.limit = function (size) { this.size = size; return this; };
      return query;
    }
  };
  const window = {
    questionnaireSupabase: db,
    ResourceCenterModel: require('../assets/js/resource-center-model.js'),
    StaffAccess: { canAccess: (_, permission) => permission === 'inventory.manage' }
  };
  vm.runInNewContext(source, { window, document, localStorage: { getItem: () => null, setItem() {} } });
  document.events.DOMContentLoaded();
  document.events['staff-profile-ready']({ detail: {
    account_role: admin ? 'administrator' : 'staff', approval_status: 'approved', privacy_consent_at: 'yes'
  } });
  return { panel, calls };
}

function descendants(node, tag) {
  return node.children.flatMap(child => [child, ...descendants(child, tag)]).filter(child => child.tag === tag);
}

test('existing accounts can be assigned and cleared without offering retired codes', async () => {
  const { panel, calls } = fixture();
  await tick();
  const select = descendants(panel, 'select').find(node => node.ariaLabel === '現金的會計科目');
  assert.deepEqual(select.children.map(option => option.value), ['', '100']);
  const form = descendants(panel, 'form').find(node => node.children.includes(select));
  select.value = '100';
  await form.events.submit({ preventDefault() {} });
  assert.equal(JSON.stringify(calls.find(call => call.table === 'finance_accounts')),
    JSON.stringify({ table: 'finance_accounts', update: { accounting_code: '100' }, key: 'id', value: 'a' }));
  select.value = '';
  await form.events.submit({ preventDefault() {} });
  assert.equal(calls.filter(call => call.table === 'finance_accounts').at(-1).update.accounting_code, null);
});

test('inventory staff can repair missing or retired lot links using enabled products', async () => {
  const { panel, calls } = fixture(false);
  await tick();
  assert.equal(descendants(panel, 'select').some(node => node.ariaLabel === '現金的會計科目'), false);
  const selects = descendants(panel, 'select').filter(node => node.ariaLabel?.startsWith('批次 '));
  assert.equal(selects.length, 2);
  assert.deepEqual(selects[0].children.map(option => option.value), ['', 'p']);
  const form = descendants(panel, 'form').find(node => node.children.includes(selects[0]));
  await form.events.submit({ preventDefault() {} });
  assert.equal(calls.some(call => call.rpc === 'assign_stock_lot_item'), false);
  selects[0].value = 'p';
  await form.events.submit({ preventDefault() {} });
  assert.equal(JSON.stringify(calls.find(call => call.rpc === 'assign_stock_lot_item')),
    JSON.stringify({ rpc: 'assign_stock_lot_item', args: { p_lot_id: 'l1', p_item_id: 'p' } }));
});

test('lot assignment includes rows beyond the first database page', async () => {
  const extraLots = Array.from({ length: 510 }, (_, i) => ({
    id: `z${String(i).padStart(3, '0')}`, kit: 'hiv_1_month', lot: `extra-${i}`, available: 1, catalog_item_id: 'p'
  }));
  extraLots.at(-1).catalog_item_id = null;
  const { panel } = fixture(false, extraLots);
  await tick();
  assert.ok(descendants(panel, 'select').some(node => node.ariaLabel === '批次 hiv_1_month extra-509 的產品'));
});

test('new receipts map lots by kit without overwriting explicit links', () => {
  const trigger = sql.split('create or replace function public.map_stock_lot_catalog_item()')[1].split('$$;')[0];
  assert.match(trigger, /if new\.catalog_item_id is null then/);
  assert.match(trigger, /item\.kit_code = new\.kit/);
  assert.match(sql, /before insert on public\.screening_stock_lots\s+for each row execute function public\.map_stock_lot_catalog_item\(\)/);
  assert.match(sql, /revoke all on function public\.map_stock_lot_catalog_item\(\) from public, anon, authenticated, service_role/);
});
