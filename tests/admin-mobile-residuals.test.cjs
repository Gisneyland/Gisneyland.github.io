const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p, 'utf8');

test('residuals: definition lists replace pipe sentences in inventory/reconciliation', () => {
  assert.match(read('assets/js/admin-ui.js'), /function definitionList/);
  assert.match(read('assets/js/reconciliation-model.js'), /describeItemPairs/);
  const inv = read('assets/js/admin-kit-inventory.js');
  assert.ok((inv.match(/definitionList/g) || []).length >= 4);
  assert.doesNotMatch(inv, /join\('｜'\)/);
  const rec = read('assets/js/admin-reconciliation.js');
  assert.ok((rec.match(/definitionList/g) || []).length >= 3);
  assert.doesNotMatch(rec, /describeItem\(item\)/);
  assert.match(read('assets/css/admin.css'), /^\.admin-defs \{/m);
  assert.doesNotMatch(read('assets/css/admin-mobile.css'), /^\.admin-defs \{/m);
});

test('residuals: quick filters wrap at 44px, checkbox aligned, segmented nowrap', () => {
  const css = read('assets/css/admin-mobile.css');
  assert.match(css, /\.records-quick-filters \{ flex-wrap: wrap; overflow-x: visible; \}/);
  assert.match(css, /\.records-quick-filters \.admin-button \{[^}]*min-height: var\(--touch-target\)/s);
  assert.match(css, /\.records-table input\[type="checkbox"\]/);
  assert.match(css, /#screening-map-toggle \{ white-space: nowrap/);
  assert.match(css, /\.content-segmented-control button \{[^}]*white-space: nowrap/s);
});

test('review High: toolbar wraps, never clips the more-tools menu, no fade dead code', () => {
  const css = read('assets/css/admin-mobile.css');
  assert.match(css, /#site-content-management \.site-content-toolbar \{[^}]*flex-wrap: wrap; overflow: visible;/s);
  assert.match(css, /\.content-toolbar-menu-list \{ max-width: calc\(100vw - 2rem\); \}/);
  assert.match(css, /\.content-workspace-navigation \.content-segmented-control \{[^}]*display: flex; width: 100%;/s);
  assert.doesNotMatch(css, /is-scrollable|is-at-end/);
  assert.doesNotMatch(css, /site-content-toolbar[^{]*\{[^}]*overflow-x: auto/s);
  assert.doesNotMatch(css, /input\[type="search"\]/);
  assert.doesNotMatch(css, /\.calendar-navigation \{ flex-wrap/);
  assert.doesNotMatch(read('assets/js/admin-content.js'), /is-scrollable|is-at-end|syncFade/);
  const html = read('pages/admin/index.html');
  const toolbar = html.slice(html.indexOf('site-content-toolbar'), html.indexOf('site-content-status'));
  assert.match(toolbar, /content-toolbar-menu-list/);
  assert.match(toolbar, /aria-label="更多工具"/);
});

test('review Med: drawer flex sheet, sticky primary row, shrinkable labels, no order', () => {
  const css = read('assets/css/admin-mobile.css');
  assert.doesNotMatch(css, /is-more-open[^{]*\{[^}]*display: none/);
  assert.doesNotMatch(css, /\border:/);
  assert.doesNotMatch(css, /grid-template-columns: repeat\(10/);
  assert.match(css, /\.admin-nav\.is-more-open \.admin-tabs \{[^}]*display: flex; flex-wrap: wrap;/s);
  assert.match(css, /max-height: min\(52dvh, calc\(100dvh - 4\.5rem\)\)/);
  assert.match(css, /admin-tab:not\(\[data-nav-primary\]\) \{[^}]*flex: 1 1 calc\(50% - var\(--space-1\)\)/s);
  assert.match(css, /is-more-open \.admin-tab\[data-nav-primary\],\s+\.admin-nav\.is-more-open \.admin-nav-more \{[^}]*position: sticky; bottom: 0; flex: 1 1 0;/s);
  assert.match(css, /admin-tab-label \{[^}]*text-overflow: ellipsis/s);
  assert.match(css, /@media \(max-width: 380px\) \{[\s\S]*?admin-tab-label \{ font-size: 0\.72rem/);
  assert.doesNotMatch(read('assets/css/admin-nav.css'), /is-more-open \.admin-tab/);
  assert.match(read('assets/js/admin.js'), /availableTabs = \[\.\.\.document\.querySelectorAll\('\.admin-tab'\)\]/);
});

test('review Low: tokens only, desktop rules in admin.css, checkbox label without negative margin', () => {
  const css = read('assets/css/admin-mobile.css');
  assert.doesNotMatch(css, /var\(--[a-z-]+, #/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(css, /rgb\(0 0 0/);
  const admin = read('assets/css/admin.css');
  assert.match(admin, /^\.attendance-subnav \{/m);
  assert.match(admin, /^\.signature-label \{/m);
  assert.match(admin, /^\.admin-check-label \{[^}]*min-height: var\(--touch-target\)/ms);
  assert.doesNotMatch(admin, /\.admin-check-label \{[^}]*margin: calc\(-1/s);
  assert.match(admin, /\.attendance-subnav \{[^}]*margin-inline: calc\(-1 \* var\(--card-padding\)\)/s);
  assert.match(admin, /scroll-margin-top: calc\(var\(--touch-target\)/);
});

test('review Med: checkbox labels wrap their inputs in header and rows', () => {
  assert.match(read('pages/admin/index.html'),
    /<label class="admin-check-label"><input id="select-all-responses" type="checkbox"/);
  assert.match(read('assets/js/admin.js'),
    /<label class="admin-check-label"><input type="checkbox" data-select-response/);
});

test('review: definitionList skips null/empty but keeps 0', () => {
  const make = tag => ({
    tag, children: [], textContent: '', className: '',
    append(...kids) { this.children.push(...kids); }
  });
  const sandbox = { window: {}, document: { createElement: make } };
  vm.runInNewContext(read('assets/js/admin-ui.js'), sandbox);
  const dl = sandbox.window.AdminUI.definitionList(
    [['可用', 0], ['提醒', null], ['備註', ''], ['未定', undefined], ['批號', 'L1']]);
  assert.deepEqual(dl.children.map(n => [n.tag, n.textContent]),
    [['dt', '可用'], ['dd', '0'], ['dt', '批號'], ['dd', 'L1']]);
});

test('review: describeItemPairs per kind and describeItem composed from pairs', () => {
  const model = require('../assets/js/reconciliation-model.js');
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'stock_unrecorded', response_id: 7, subject: 'hiv', paid: true }),
    [['問卷', '#7'], ['篩檢', 'HIV'], ['付款', '已確認，優先處理']]);
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'stock_unrecorded', response_id: 7, subject: 'syphilis', paid: false })[2],
    ['付款', null]);
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'payment_unverified', response_id: 8, subject: 'hiv', amount: null }),
    [['問卷', '#8'], ['篩檢', 'HIV'], ['問卷捐款', '—']]);
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'receipt_unlinked', subject: 'R-1', amount: 500 }),
    [['收據', 'R-1'], ['淨額', 'NT$500']]);
  assert.deepEqual(model.describeItemPairs(
    { item_kind: 'cash_amount_mismatch', response_id: 9, amount: 300 }),
    [['問卷', '#9'], ['收據淨額', 'NT$300']]);
  assert.equal(model.describeItem(
    { item_kind: 'stock_unrecorded', response_id: 7, subject: 'hiv', paid: true }),
    '問卷 #7｜HIV｜付款 已確認，優先處理');
  assert.equal(model.describeItem(
    { item_kind: 'receipt_unlinked', subject: 'R-1', amount: 500 }),
    '收據 R-1｜淨額 NT$500');
});

// Behaviour: run admin-attendance.js against a generic fake DOM and
// verify the sub-navigation DOM, hash-free scrolling and canvas label.
test('review Med/Low: attendance subnav DOM, hash-free click, signature canvas aria-label', async () => {
  const make = tag => ({
    tag, children: [], textContent: '', className: '', style: {}, dataset: {},
    attributes: {}, listeners: {}, value: '', hidden: false,
    append(...kids) { this.children.push(...kids.filter(k => typeof k === 'object')); },
    prepend(...kids) { this.children.unshift(...kids); },
    replaceChildren(...kids) { this.children = [...kids]; },
    remove() {},
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name]; },
    addEventListener(name, fn) { this.listeners[name] = fn; },
    querySelector() { return null; },
    querySelectorAll(selector) {
      const found = [];
      const walk = node => node.children.forEach(child => {
        if (child.tag === selector) found.push(child);
        walk(child);
      });
      walk(this);
      return found;
    },
    scrollIntoView() { this.scrolled = true; },
    focus() { this.focused = true; }
  });
  const panel = make('section');
  const handlers = {};
  const chain = () => {
    const query = {
      select: () => query, eq: () => query, order: () => query,
      limit: () => query, lte: () => query, insert: () => query,
      update: () => query, maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve, reject) => Promise.resolve({ data: [], error: null }).then(resolve, reject)
    };
    return query;
  };
  const window = {
    StaffAccess: { canAccess: () => true },
    SignaturePad: { create: () => ({ clear() {}, toDataURL: () => '' }) },
    questionnaireSupabase: {
      from: chain,
      rpc: async () => ({ data: null, error: null }),
      storage: { from: () => ({ upload: async () => ({}), createSignedUrl: async () => ({ data: {} }) }) },
      auth: { onAuthStateChange() {} }
    }
  };
  vm.runInNewContext(read('assets/js/attendance-model.js'), { window });
  const document = {
    createElement: make,
    getElementById: id => (id === 'attendance-documents' ? panel : null),
    querySelector: () => null,
    addEventListener: (name, fn) => { handlers[name] = fn; },
    baseURI: 'https://example.test/admin/'
  };
  vm.runInNewContext(read('assets/js/admin-attendance.js'), { window, document, URL, crypto });
  handlers.DOMContentLoaded();
  handlers['staff-profile-ready']({ detail: { user_id: 'u1' } });
  await new Promise(resolve => setImmediate(resolve));

  const subnav = panel.children[0];
  assert.equal(subnav.className, 'attendance-subnav');
  assert.equal(subnav.ariaLabel, '簽到文件子導覽');
  assert.deepEqual(subnav.children.map(link => link.textContent),
    ['電子簽到', '已簽署文件', '衛生局文件簽署', '工作人員印章']);
  assert.deepEqual(subnav.children.map(link => link.href),
    ['#attendance-section-0', '#attendance-section-1', '#attendance-section-2', '#attendance-section-3']);

  const headings = panel.querySelectorAll('h3');
  let prevented = false;
  subnav.children[2].listeners.click({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(headings[2].scrolled, true);
  assert.equal(headings[2].focused, true);
  assert.equal(headings[2].tabIndex, -1);

  const canvas = panel.querySelectorAll('canvas')[0];
  assert.equal(canvas.ariaLabel, '簽名畫布（請在框內簽名）');
  assert.equal(canvas.role, 'img');
  const labels = [];
  (function walk(node) {
    if (node.className === 'signature-label') labels.push(node.textContent);
    node.children.forEach(walk);
  })(panel);
  assert.deepEqual(labels, ['簽名（請在下方框內簽名）']);
});
