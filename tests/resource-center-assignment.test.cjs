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
    removeAttribute() {},
    scrollIntoView() {},
    remove() { this.removed = true; },
    reset() {}
  };
}

function fixture(admin = true, extraLots = [], options = {}) {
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
  Object.assign(rows, options.rows);
  const calls = [];
  let authChange;
  const panel = element('section');
  const document = Object.assign(element('document'), { createElement: element, getElementById: () => panel });
  const db = {
    auth: { onAuthStateChange(callback) { authChange = callback; } },
    rpc(name, args) {
      calls.push({ rpc: name, args });
      return options.rpc?.(name, args) || Promise.resolve({ data: name === 'get_center_health' ? [] : null });
    },
    from(table) {
      const query = {
        filters: [], size: Infinity,
        select() { return this; }, order() { return this; },
        update(value) { this.updateValue = value; return this; },
        delete() { this.deleting = true; return this; },
        insert(value) { calls.push({ table, insert: value }); return Promise.resolve({}); },
        eq(key, value) {
          calls.push(this.deleting ? { table, delete: true, key, value } : { table, update: this.updateValue, key, value });
          return options.mutation?.(table) || Promise.resolve({});
        },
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
  if (options.adminRpcCache) window.AdminRpcCache = options.adminRpcCache;
  vm.runInNewContext(fs.readFileSync('assets/js/admin-ui.js', 'utf8'), { window, document });
  vm.runInNewContext(fs.readFileSync('assets/js/admin-master-list.js', 'utf8'), { window, document });
  vm.runInNewContext(source, { window, document, setTimeout, clearTimeout, localStorage: { getItem: () => null, setItem() {} } });
  document.events.DOMContentLoaded();
  document.events['staff-profile-ready']({ detail: {
    user_id: 'user-a', account_role: admin ? 'administrator' : 'staff', approval_status: 'approved', privacy_consent_at: 'yes'
  } });
  return { panel, calls, document, authChange };
}

function descendants(node, tag) {
  return node.children.flatMap(child => [child, ...descendants(child, tag)]).filter(child => child.tag === tag);
}

// 區段首次展開才查詢（issue #109）：展開全部區段並等載入完成。
async function expandAll(panel) {
  descendants(panel, 'details').forEach(details => {
    details.open = true;
    details.events.toggle?.();
  });
  await tick();
  await tick();
}

const profile = (user, role = 'administrator') => ({
  user_id: user, account_role: role, approval_status: 'approved', privacy_consent_at: 'yes'
});
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

test('shared overview cache is invalidated when profile identity or access changes', () => {
  const invalidations = [];
  const { document } = fixture(true, [], {
    adminRpcCache: {
      invalidate: name => invalidations.push(name),
      rpc: async () => ({ data: { center_health: [] }, error: null })
    }
  });
  const initial = invalidations.length;
  document.events['staff-profile-ready']({ detail: profile('user-b', 'staff') });
  assert.equal(invalidations.length, initial + 1);
  document.events['staff-profile-ready']({ detail: profile('user-b', 'staff') });
  assert.equal(invalidations.length, initial + 1);
  document.events['staff-profile-ready']({ detail: profile('user-c', 'administrator') });
  assert.equal(invalidations.length, initial + 2);
  assert.ok(invalidations.every(name => name === 'get_reconciliation_overview'));
});

test('stale loads cannot render after a profile change or sign out', async () => {
  const first = deferred();
  const { panel, document, authChange } = fixture(true, [], {
    rpc: name => name === 'get_center_health' ? first.promise : null
  });
  document.events['staff-profile-ready']({ detail: profile('user-b', 'staff') });
  await expandAll(panel);
  assert.ok(descendants(panel, 'select').some(select => select.ariaLabel?.startsWith('批次 ')));
  assert.equal(descendants(panel, 'select').some(select => select.ariaLabel === '現金的會計科目'), false);
  first.resolve({ data: [] });
  await tick();
  assert.equal(descendants(panel, 'select').some(select => select.ariaLabel === '現金的會計科目'), false);
  authChange('SIGNED_OUT', null);
  assert.equal(panel.children.length, 0);
});

test('a load that finishes after sign out cannot restore the panel', async () => {
  const pending = deferred();
  const { panel, authChange } = fixture(true, [], {
    rpc: name => name === 'get_center_health' ? pending.promise : null
  });
  authChange('SIGNED_OUT', null);
  pending.resolve({ data: [] });
  await tick();
  assert.equal(panel.children.length, 0);
});

test('old callbacks and pending mutations cannot reload after identity changes', async () => {
  const mutation = deferred();
  const { panel, calls, document, authChange } = fixture(true, [], { mutation: () => mutation.promise });
  await expandAll(panel);
  const select = descendants(panel, 'select').find(node => node.ariaLabel === '現金的會計科目');
  const form = descendants(panel, 'form').find(node => node.children.includes(select));
  const pending = form.events.submit({ preventDefault() {} });
  const before = calls.length;
  authChange('SIGNED_IN', { user: { id: 'user-b' } });
  assert.equal(panel.children.length, 0);
  document.events['staff-profile-ready']({ detail: profile('user-b', 'staff') });
  await tick();
  document.events['staff-profile-ready']({ detail: profile('user-a') });
  await tick();
  const afterNewProfile = calls.length;
  mutation.resolve({});
  await pending;
  await form.events.submit({ preventDefault() {} });
  await tick();
  assert.equal(calls.length, afterNewProfile);
  assert.ok(afterNewProfile >= before);
  assert.equal(descendants(panel, 'select').some(node => node.ariaLabel === '現金的會計科目'), false);
});

test('concurrent mutations update locally without refetching every table', async () => {
  const first = deferred();
  const second = deferred();
  const mutations = [first, second];
  const { panel, calls } = fixture(true, [], { mutation: () => mutations.shift().promise });
  await expandAll(panel);
  const select = descendants(panel, 'select').find(node => node.ariaLabel === '現金的會計科目');
  const form = descendants(panel, 'form').find(node => node.children.includes(select));
  const one = form.events.submit({ preventDefault() {} });
  const two = form.events.submit({ preventDefault() {} });
  first.resolve({});
  await one;
  await tick();
  second.resolve({});
  await two;
  await tick();
  // 本機更新（issue #109）：兩次異動只送兩次 update，不重撈整包；
  // 健康計數去抖更新，尚未觸發第二次 RPC。
  assert.equal(calls.filter(call => call.table === 'finance_accounts' && call.update).length, 2);
  assert.equal(calls.filter(call => call.rpc === 'get_center_health').length, 1);
});

test('retired resources are shown only for contexts where attached and can be detached', async () => {
  const { panel, calls } = fixture(true, [], { rows: {
    finance_accounts: [{ id: 'retired-account', label: '舊帳戶', enabled: false }],
    catalog_items: [{ id: 'active', label: '現用產品', enabled: true }, { id: 'old', label: '舊產品', enabled: false }, { id: 'unused', label: '未用產品', enabled: false }],
    activity_materials: [{ id: 'retired-material', label: '舊材料', enabled: false }],
    site_content: [{ id: 'event-1', title: '活動一', content_type: 'event' }, { id: 'event-2', title: '活動二', content_type: 'event' }],
    resource_links: [
      { id: 1, context_type: 'event', context_key: 'event-1', resource_type: 'catalog_item', resource_id: 'old' },
      { id: 2, context_type: 'event', context_key: 'event-1', resource_type: 'finance_account', resource_id: 'retired-account' },
      { id: 3, context_type: 'event', context_key: 'event-1', resource_type: 'material', resource_id: 'retired-material' }
    ]
  } });
  await expandAll(panel);
  const pick = descendants(panel, 'select').find(node => node.ariaLabel === '活動');
  const box = descendants(panel, 'div').find(node => node.children.includes(pick));
  const labels = () => descendants(box.children[1], 'span').map(node => node.textContent);
  assert.ok(labels().includes('舊產品（已停用）'));
  assert.ok(labels().includes('舊帳戶（已停用）'));
  assert.ok(labels().includes('舊材料（已停用）'));
  assert.ok(!labels().includes('未用產品（已停用）'));
  const old = descendants(box.children[1], 'button').find(button => button.children.some(child => child.textContent === '舊產品（已停用）'));
  assert.equal(old.ariaPressed, 'true');
  await old.events.click();
  assert.deepEqual(calls.find(call => call.table === 'resource_links' && call.delete),
    { table: 'resource_links', delete: true, key: 'id', value: 1 });
  pick.value = 'event-2';
  pick.events.change();
  assert.ok(!labels().includes('舊產品（已停用）'));
  assert.ok(labels().includes('現用產品'));
  const screening = descendants(panel, 'select').find(node => node.ariaLabel === '篩檢');
  const screeningBox = descendants(panel, 'div').find(node => node.children.includes(screening));
  assert.ok(!descendants(screeningBox, 'span').some(node => node.textContent?.includes('已停用')));
});

test('a picker remains available when its only resource is retired and attached', async () => {
  const { panel } = fixture(false, [], { rows: {
    catalog_items: [{ id: 'old', label: '舊產品', enabled: false }],
    resource_links: [{ id: 1, context_type: 'screening', context_key: 'hiv', resource_type: 'catalog_item', resource_id: 'old' }]
  } });
  await expandAll(panel);
  const screening = descendants(panel, 'select').find(node => node.ariaLabel === '篩檢');
  const box = descendants(panel, 'div').find(node => node.children.includes(screening));
  assert.ok(descendants(box, 'span').some(node => node.textContent === '舊產品（已停用）'));
});

test('existing accounts can be assigned and cleared without offering retired codes', async () => {
  const { panel, calls } = fixture();
  await expandAll(panel);
  const select = descendants(panel, 'select').find(node => node.ariaLabel === '現金的會計科目');
  // Options are grouped by code prefix (optgroup); retired code 200 absent.
  assert.deepEqual(descendants(select, 'option').map(option => option.value), ['', '100']);
  const form = descendants(panel, 'form').find(node => node.children.includes(select));
  select.value = '100';
  await form.events.submit({ preventDefault() {} });
  assert.equal(JSON.stringify(calls.find(call => call.table === 'finance_accounts')),
    JSON.stringify({ table: 'finance_accounts', update: { accounting_code: '100' }, key: 'id', value: 'a' }));
  await tick();
  const updatedSelect = descendants(panel, 'select').find(node => node.ariaLabel === '現金的會計科目');
  const updatedForm = descendants(panel, 'form').find(node => node.children.includes(updatedSelect));
  updatedSelect.value = '';
  await updatedForm.events.submit({ preventDefault() {} });
  assert.equal(calls.filter(call => call.table === 'finance_accounts').at(-1).update.accounting_code, null);
});

test('inventory staff can repair missing or retired lot links using enabled products', async () => {
  const { panel, calls } = fixture(false);
  await expandAll(panel);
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
  await expandAll(panel);
  assert.ok(descendants(panel, 'select').some(node => node.ariaLabel === '批次 hiv_1_month extra-509 的產品'));
});

test('new receipts map lots by kit without overwriting explicit links', () => {
  const trigger = sql.split('create or replace function public.map_stock_lot_catalog_item()')[1].split('$$;')[0];
  assert.match(trigger, /if new\.catalog_item_id is null then/);
  assert.match(trigger, /item\.kit_code = new\.kit/);
  assert.match(sql, /before insert on public\.screening_stock_lots\s+for each row execute function public\.map_stock_lot_catalog_item\(\)/);
  assert.match(sql, /revoke all on function public\.map_stock_lot_catalog_item\(\) from public, anon, authenticated, service_role/);
});

test('inventory-only staff load events so the activity resource picker renders', async () => {
  const { panel } = fixture(false, [], { rows: {
    site_content: [{ id: 'e1', title: '外展活動', content_type: 'event' }],
    resource_links: []
  } });
  await expandAll(panel);
  const picker = descendants(panel, 'select').find(select => select.ariaLabel === '活動');
  assert.ok(picker, 'activity picker should render for inventory staff');
  assert.equal(picker.children[0].value, 'e1');
});
