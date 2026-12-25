const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { readAdminHtml } = require('./admin-html.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const html = readAdminHtml();
const onboarding = read('assets/js/admin-onboarding.js');

test('phase3: guide mounts, reopen entries and script order', () => {
  assert.match(html, /id="admin-onboarding"[^>]*hidden/);
  assert.match(html, /id="admin-todos"[^>]*aria-label="待辦提醒" hidden/);
  assert.match(html, /id="admin-guide-open"[^>]*aria-label="開啟首次使用引導"/);
  assert.match(html, /id="admin-guide-open-settings"[^>]*>重新開啟首次使用引導</);
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('admin-onboarding.js') > layout.indexOf('admin-resource-center.js'));
  assert.ok(layout.indexOf('admin-onboarding.js') < layout.indexOf('admin.js'));
  // Guide remembers dismissal, filters by visible tabs, never blocks.
  assert.match(onboarding, /admin-onboarding-dismissed-v1/);
  assert.match(onboarding, /localStorage\.setItem\(KEY, '1'\)/);
  assert.match(onboarding, /visibleGroups/);
  assert.match(onboarding, /TASKS\.filter\(task => tabVisible\(task\.tab\)\)/);
  for (const label of ['新增活動', '建立簽到', '查篩檢紀錄', '對帳待辦']) {
    assert.match(onboarding, new RegExp(label));
  }
});

test('phase3: collectTodos reuses existing queries, permission-gated, failure-isolated', async () => {
  const calls = [];
  const client = {
    rpc: async name => {
      calls.push(name);
      if (name === 'get_reconciliation_overview') {
        return { data: { open_items: { a: 2, b: 1 }, changed_items: 1,
          kits: [{ pending_use: 5, available: 3 }, { pending_use: 0, available: 9 }],
          center_health: [{ key: 'x', count: 3 }] } };
      }
      return { data: null, error: { code: 'XX' } };
    },
    from: table => ({
      select: () => ({
        eq: async () => ({ data: [
          { id: 1, requested_by: 'other' }, { id: 2, requested_by: 'me' }] }),
        limit: async () => ({ data: [{ kit: 'hiv', available: 0 }] })
      })
    })
  };
  const window = {
    questionnaireSupabase: client,
    AdminUI: { el: () => ({}) },
    StaffAccess: { canAccess: (profile, permission) =>
      profile.account_role === 'administrator' || (profile.permissions || []).includes(permission) },
    ReconciliationModel: { kitStatus: kit => ({ shortage: kit.pending_use > kit.available }) },
    ResourceCenterModel: { cards: rows => rows.map(row => ({ count: row.count })) }
  };
  const sandbox = { window, document: { addEventListener() {}, getElementById: () => null } };
  vm.runInNewContext(onboarding, sandbox);
  const admin = { account_role: 'administrator', user_id: 'me', permissions: [] };
  const items = await window.AdminOnboarding.collectTodos(admin, () => 4);
  const byKey = Object.fromEntries(items.map(item => [item.key, item.count]));
  assert.deepEqual(byKey, { 'needs-code': 4, recon: 4, 'kit-shortage': 1, center: 3, deletion: 1 });
  assert.equal(calls.filter(name => name === 'get_reconciliation_overview').length, 1);
  assert.ok(!calls.includes('get_center_health'));

  // Older Production RPC payloads remain compatible until the new migration is applied.
  calls.length = 0;
  window.AdminRpcCache.invalidate();
  client.rpc = async name => {
    calls.push(name);
    if (name === 'get_reconciliation_overview') {
      return { data: { open_items: {}, changed_items: 0, kits: [] }, error: null };
    }
    if (name === 'get_center_health') {
      return { data: [{ key: 'legacy', count: 4 }], error: null };
    }
    return { data: null, error: { code: 'XX' } };
  };
  const legacy = await window.AdminOnboarding.collectTodos(admin, () => 4);
  assert.equal(legacy.find(item => item.key === 'center')?.count, 4);
  assert.ok(calls.includes('get_reconciliation_overview'));
  assert.ok(calls.includes('get_center_health'));

  // No permissions -> no queries for gated sources, no items.
  calls.length = 0;
  const none = await window.AdminOnboarding.collectTodos(
    { account_role: 'screener', user_id: 'me', permissions: [] }, () => 9);
  assert.equal(none.length, 0);
  assert.equal(calls.length, 0);

  // A failing source drops only itself.
  window.AdminRpcCache.invalidate();
  client.rpc = async () => { throw new Error('down'); };
  const partial = await window.AdminOnboarding.collectTodos(admin, () => 2);
  assert.ok(partial.some(item => item.key === 'needs-code'));
  assert.ok(!partial.some(item => item.key === 'recon'));
});

test('phase3: step guides and term help on main flows', () => {
  assert.match(read('assets/js/admin-ui.js'), /function stepGuide\(steps/);
  assert.match(read('assets/js/admin-attendance.js'), /stepGuide\(\['選活動與場次日期'/);
  const recon = read('assets/js/admin-reconciliation.js');
  assert.match(recon, /stepGuide\(\['看差異項目與金額'/);
  assert.match(recon, /AdminUI\.help\('「簽註」/);
  assert.match(recon, /AdminUI\.help\('「待領用」/);
  assert.match(recon, /AdminUI\.help\('「月結」/);
  assert.match(read('assets/js/admin-resource-center.js'), /AdminUI\.help\('「容許差額」/);
  assert.match(read('assets/js/admin-pos.js'), /AdminUI\.help\('「開班」/);
  assert.match(read('assets/js/admin-pos.js'), /AdminUI\.help\('「結班」/);
  assert.match(read('assets/js/volunteer-board.js'), /邀請步驟：1 輸入對方信箱/);
  assert.match(html, /admin-step-guide" aria-label="新增內容步驟"/);
});

test('phase3: empty states with next steps beyond phase 2 panels', () => {
  const checks = {
    'assets/js/admin-attendance.js': ['目前沒有待簽核的刪除申請', '60 天內沒有到期的簽到紀錄', '尚無已簽署文件'],
    'assets/js/admin-resource-center.js': ['尚無帳戶', '尚無產品'],
    'assets/js/admin-pos.js': ['目前沒有可販售商品'],
    'assets/js/admin-volunteers.js': ['尚無勳章門檻'],
    'assets/js/volunteer-portal.js': ['目前沒有排班', '目前沒有可報名時段']
  };
  for (const [file, messages] of Object.entries(checks)) {
    const source = read(file);
    assert.match(source, /AdminUI\.emptyState\(\{/, file);
    messages.forEach(message => assert.match(source, new RegExp(message), `${file}: ${message}`));
  }
  assert.match(html, /目前沒有符合條件的資料。可放寬日期或清除篩選條件再試/);
  assert.match(html, /目前沒有工作人員帳號。可用上方邀請表單/);
  assert.match(read('assets/js/admin-cash-ledger.js'), /尚無現金紀錄；收到現金後在上方/);
});

test('phase3: no migration wording or bare prompt in user-facing admin JS', () => {
  const files = fs.readdirSync(path.join(__dirname, '..', 'assets/js'))
    .filter(file => /^(admin|volunteer|screening)(-.+)?\.js$/.test(file));
  for (const file of files) {
    const source = read(`assets/js/${file}`);
    assert.doesNotMatch(source, /migration/i, file);
    assert.doesNotMatch(source, /\.prompt\(/, file);
  }
  // Only synchronous dirty-close guards may keep native confirm.
  const confirms = files.flatMap(file =>
    [...read(`assets/js/${file}`).matchAll(/window\.confirm\(/g)].map(() => file));
  assert.deepEqual(confirms.sort(), [
    'admin-content.js', 'admin-response-dialog.js', 'admin-response-dialog.js', 'admin.js'
  ]);
  assert.match(read('assets/js/admin-response-batch.js'), /inputLabel: '若確定刪除，請輸入「刪除」'/);
});

test('phase3: attendance approvals actually render (dead return removed)', () => {
  const source = read('assets/js/admin-attendance.js');
  const load = source.slice(source.indexOf('async function load()'), source.indexOf('const created ='));
  assert.ok(load.indexOf('approvals.replaceChildren') < load.lastIndexOf('return sessions.data'));
  assert.match(source, /id: 'attendance-approvals'/);
  assert.match(read('assets/js/admin-reconciliation.js'), /id: 'reconciliation-items'/);
  assert.match(read('assets/js/admin-resource-center.js'), /id: 'rc-health'/);
});

test('phase3: guide/todo/step CSS uses tokens, 44px targets, wraps', () => {
  const css = read('assets/css/admin-nav.css');
  for (const selector of ['.admin-guide-card', '.admin-todo-chip', '.admin-step-guide']) {
    assert.match(css, new RegExp(selector.replace('.', '\\.')));
  }
  assert.match(css, /\.admin-guide-tasks \.admin-button, \.admin-todo-chip \{ min-height: var\(--touch-target\)/);
  assert.match(css, /flex-wrap: wrap/);
  assert.match(css, /--status-warning-bg/);
});

test('phase3: inventory doc records completion and pending decisions', () => {
  const doc = read('docs/admin-inventory.md');
  for (const word of ['第 3 期完成狀態', '財務合併子分頁', '志工合併', 'admin.js 拆分', 'CSS 拆分']) {
    assert.match(doc, new RegExp(word));
  }
});

test('admin RPC cache deduplicates concurrent reads and invalidates after writes', async () => {
  let calls = 0;
  const client = { rpc: async () => {
    calls += 1;
    await Promise.resolve();
    return { data: { value: 1 }, error: null };
  } };
  const window = { questionnaireSupabase: client, AdminUI: { el: () => ({}) } };
  const sandbox = { window, document: { addEventListener() {}, getElementById: () => null } };
  vm.runInNewContext(onboarding, sandbox);

  const [first, second] = await Promise.all([
    window.AdminRpcCache.rpc('get_reconciliation_overview', {}),
    window.AdminRpcCache.rpc('get_reconciliation_overview', {})
  ]);
  assert.deepEqual(first.data, { value: 1 });
  assert.deepEqual(second.data, { value: 1 });
  assert.equal(calls, 1);

  window.AdminRpcCache.invalidate('get_reconciliation_overview');
  await window.AdminRpcCache.rpc('get_reconciliation_overview', {});
  assert.equal(calls, 2);
});


test('compact header toolbar: search stays available, actions and cards are on demand', () => {
  const header = read('_includes/admin/shell-header.html');
  const nav = read('_includes/admin/dashboard-nav.html');
  const css = read('assets/css/admin-productivity.css');
  const search = read('assets/js/admin-global-search.js');

  assert.match(header, /id="admin-header-search-form"[^>]*hidden/);
  assert.match(header, /id="admin-header-search-input"/);
  assert.match(header, /id="global-search-button"[^>]*type="submit"/);
  assert.match(header, /id="admin-header-more-toggle"[^>]*aria-expanded="false"[^>]*hidden/);
  assert.match(header, /id="admin-header-more-menu"[^>]*role="menu"[^>]*hidden/);
  assert.match(header, /id="admin-todo-indicator"[^>]*hidden/);
  assert.match(header, /id="admin-header-todos-open"/);
  assert.match(header, /id="admin-header-triage-open"/);
  assert.match(header, /id="admin-triage-popover"[^>]*hidden/);
  assert.match(header, /id="admin-triage"[^>]*hidden/);
  assert.match(header, /id="admin-onboarding"[^>]*hidden/);
  assert.match(header, /id="admin-todos"[^>]*hidden/);
  assert.doesNotMatch(nav, /id="admin-onboarding"|id="admin-todos"/);

  assert.match(onboarding, /admin-todo-indicator/);
  assert.match(onboarding, /admin-header-todos-count/);
  assert.match(onboarding, /admin-header-triage-open/);
  assert.match(onboarding, /triagePopover/);
  assert.match(onboarding, /triagePopover && !triagePopover.hidden/);
  assert.match(onboarding, /positionTriagePopover/);
  assert.match(onboarding, /aria-controls', 'admin-triage-popover'/);
  assert.match(onboarding, /aria-expanded/);
  assert.match(onboarding, /event.key !== 'Escape'/);
  assert.match(onboarding, /closeToolbar/);
  assert.match(onboarding, /mount\.setAttribute\('aria-hidden', 'true'\)/);
  assert.ok(search.includes('button.dataset.index = String(index)'));
  assert.ok(!search.includes('dataset: { index:'));
  assert.match(search, /if \(input\.value\) runSearch\(input\.value\)/);

  for (const selector of ['.admin-toolbar', '.admin-header-search-input',
    '.admin-header-more-menu', '.admin-header-popover', '.admin-todo-indicator']) {
    assert.ok(css.includes(selector), selector);
  }
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /Put the heading and toolbar on separate rows/);
  assert.match(css, /position: fixed/);
  assert.match(css, /#admin-triage-popover\s*\{\s*position:\s*fixed;/);
  const triage = read('assets/js/admin-triage.js');
  assert.match(triage, /document\.getElementById\('admin-triage'\)/);
  assert.match(triage, /updateQueueCount\(items\.length \+ deferred\.length\)/);
  assert.match(triage, /button\.hidden = false/);
  assert.doesNotMatch(triage, /todos\.after\(mount\)/);
});


test('global search renders result indices without assigning the read-only dataset property', () => {
  const search = read('assets/js/admin-global-search.js');
  assert.ok(search.includes('button.dataset.index = String(index)'));
  assert.ok(!search.includes('dataset: { index:'));
});

test('triage popover uses viewport coordinates on desktop and clamps to narrow viewports', () => {
  const start = onboarding.indexOf('const positionTriagePopover = () => {');
  const end = onboarding.indexOf('    if (triageButton && triagePopover)', start);
  assert.ok(start >= 0 && end > start, 'positionTriagePopover implementation is present');
  const implementation = onboarding.slice(start, end);

  const position = (width, height, anchorRect) => {
    const context = {
      triagePopover: { hidden: false, style: {} },
      triageButton: {},
      moreButton: { getBoundingClientRect: () => anchorRect },
      window: { innerWidth: width, innerHeight: height }
    };
    vm.runInNewContext(implementation + '\npositionTriagePopover();', context);
    return context.triagePopover.style;
  };

  // Desktop: fixed popover coordinates must be viewport coordinates, not
  // offsets relative to the header or its positioned ancestors.
  const desktop = position(1280, 800, { right: 1200, bottom: 80 });
  assert.equal(desktop.left, '656px');
  assert.equal(desktop.top, '88px');
  assert.equal(desktop.right, 'auto');

  // Narrow viewport: keep the panel inside the 16px horizontal margin and
  // leave at least 160px of usable vertical space.
  const narrow = position(360, 700, { right: 350, bottom: 650 });
  assert.equal(narrow.left, '16px');
  assert.equal(narrow.top, '524px');
  assert.equal(narrow.maxHeight, '160px');
});

test('triage queue keeps its entry visible for empty, populated and failed states', () => {
  const triage = read('assets/js/admin-triage.js');
  const start = triage.indexOf('function updateQueueCount(count, failed) {');
  const end = triage.indexOf('  async function load', start);
  assert.ok(start >= 0 && end > start, 'queue count updater is present');
  const implementation = triage.slice(start, end);
  const button = { hidden: true, attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } };
  const badge = { textContent: '', hidden: false };
  const document = { getElementById(id) {
    return id === 'admin-header-triage-open' ? button :
      (id === 'admin-header-triage-count' ? badge : null);
  } };
  const context = { document };
  vm.runInNewContext(implementation + '\nupdateQueueCount(0, false);', context);
  assert.equal(button.hidden, false, 'empty queue remains reachable');
  assert.equal(badge.hidden, true, 'zero count badge is hidden');
  assert.equal(button.attributes['aria-label'], '待處理佇列，目前沒有待處理項目');

  vm.runInNewContext(implementation + '\nupdateQueueCount(3, false);', context);
  assert.equal(button.hidden, false);
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '3');

  vm.runInNewContext(implementation + '\nupdateQueueCount(0, true);', context);
  assert.equal(button.hidden, false, 'failed queue remains reachable for retry');
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '!');
});
