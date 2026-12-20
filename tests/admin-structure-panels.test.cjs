const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { readAdminHtml } = require('./admin-html.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const html = readAdminHtml();
const structure = read('assets/js/admin-structure.js');

// Minimal DOM double: elements with id/attrs/hidden/click + document
// registry, enough to run admin-structure.js unmodified.
function makeDom() {
  const byId = new Map();
  const make = (id, attrs = {}) => {
    const el = {
      id, hidden: Boolean(attrs.hidden), disabled: false, tabIndex: -1,
      tagName: (attrs.tag || 'button').toUpperCase(), children: [],
      attrs: { ...attrs }, listeners: {},
      getAttribute(name) { return this.attrs[name] ?? null; },
      setAttribute(name, value) { this.attrs[name] = value; },
      addEventListener(name, fn) { this.listeners[name] = fn; },
      click() { this.clicked = (this.clicked || 0) + 1; this.listeners.click?.(); },
      focus() { this.focused = true; },
      scrollIntoView() { this.scrolled = true; },
      querySelectorAll() { return this.children; }
    };
    byId.set(id, el);
    return el;
  };
  const sub = (group, name, panel) => make(
    `admin-subtab-${group === 'settings' ? `settings-${name}` : name}`,
    { 'data-subtab-group': group, 'data-subtab': name, 'aria-controls': panel,
      'aria-selected': 'false', hidden: true });
  make('admin-tab-finance', { hidden: true });
  make('admin-tab-volunteer', { hidden: true });
  make('admin-tab-settings');
  make('admin-panel-settings', { tag: 'section' });
  for (const name of ['payments', 'pos', 'reconciliation', 'center']) {
    sub('finance', name, `admin-panel-${name}`);
    make(`admin-panel-${name}`, { tag: 'section', hidden: true });
  }
  for (const name of ['volunteers', 'my-volunteer']) {
    sub('volunteer', name, `admin-panel-${name}`);
    make(`admin-panel-${name}`, { tag: 'section', hidden: true });
  }
  for (const name of ['account', 'screening', 'integration', 'payment', 'staff', 'audit']) {
    sub('settings', name, `settings-group-${name}`);
    const group = make(`settings-group-${name}`, { tag: 'section', hidden: name !== 'account' });
    const card = { hidden: !['account', 'screening'].includes(name) };
    group.children = [card];
    group.card = card;
  }
  make('cash-ledger', { tag: 'section' });
  const document = {
    getElementById: id => byId.get(id) || null,
    querySelectorAll: selector => selector === '.admin-subtab'
      ? [...byId.values()].filter(el => el.attrs['data-subtab']) : [],
    dispatchEvent(event) { this.events = [...(this.events || []), event]; return true; }
  };
  const window = {
    document,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } }
  };
  vm.runInNewContext(structure, { window, document, module: { exports: {} } });
  return { byId, document, AdminStructure: window.AdminStructure };
}
const show = (byId, ...ids) => ids.forEach(id => { byId.get(id).hidden = false; });

test('structure: nav has one finance and one volunteer entry in five groups', () => {
  const tabs = [...html.matchAll(/<button id="(admin-tab-[\w-]+)" class="admin-tab" data-nav-group="([^"]+)"[^>]*aria-label="([^"]+)"/g)]
    .map(m => [m[1], m[2], m[3]]);
  assert.deepEqual(tabs, [
    ['admin-tab-questionnaire', '篩檢業務', '篩檢分析'],
    ['admin-tab-inventory', '篩檢業務', '試劑庫存'],
    ['admin-tab-attendance', '篩檢業務', '簽到與文件'],
    ['admin-tab-content', '內容活動', '新聞與活動'],
    ['admin-tab-forms', '內容活動', '表單管理'],
    ['admin-tab-finance', '財務總務', '財務總務'],
    ['admin-tab-volunteer', '人員志工', '志工'],
    ['admin-tab-settings', '系統設定', '設定']
  ]);
  // Old panel ids survive as subpanels; wrappers carry the entry title.
  for (const id of ['finance', 'volunteer', 'payments', 'pos', 'reconciliation',
    'center', 'volunteers', 'my-volunteer']) {
    assert.match(html, new RegExp(`id="admin-panel-${id}"`));
  }
  assert.match(html, /<h2>財務總務<\/h2><p class="admin-panel-description">/);
  assert.match(html, /<h2>志工<\/h2><p class="admin-panel-description">/);
  for (const label of ['現金與付款紀錄', '義賣收銀', '差異與月結', '總務主檔']) {
    assert.match(html, new RegExp(`class="admin-subtab"[^>]*>${label}</button>`));
  }
  assert.match(html, /aria-label="志工管理"[^>]*>管理<\/button>/);
  assert.match(html, /aria-label="我的志工"[^>]*>我的<\/button>/);
  // Layout loads the structure module before onboarding and admin.js.
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('admin-structure.js') < layout.indexOf('admin-onboarding.js'));
  assert.ok(layout.indexOf('admin-structure.js') < layout.indexOf('admin.js'));
});

test('structure: legacy hash/id mapping resolves to merged subtab', () => {
  const { AdminStructure } = makeDom();
  const cases = {
    '#cash-ledger': ['finance', 'payments'],
    '#admin-panel-payments': ['finance', 'payments'],
    '#admin-tab-pos': ['finance', 'pos'],
    '#reconciliation': ['finance', 'reconciliation'],
    '#admin-panel-center': ['finance', 'center'],
    '#finance/pos': ['finance', 'pos'],
    '#admin-tab-volunteers': ['volunteer', 'volunteers'],
    '#admin-panel-my-volunteer': ['volunteer', 'my-volunteer'],
    '#volunteer/my-volunteer': ['volunteer', 'my-volunteer'],
    '#settings/payment': ['settings', 'payment'],
    '#payment-method-settings': ['settings', 'payment'],
    '#staff-management': ['settings', 'staff'],
    '#settings/audit': ['settings', 'audit'],
    '#audit-log': ['settings', 'audit'],
    '#screening-plan-card': ['settings', 'screening'],
    '#external-links-card': ['settings', 'integration']
  };
  for (const [hash, [group, sub]] of Object.entries(cases)) {
    const hit = AdminStructure.resolveHash(hash);
    assert.equal(hit.group, group, hash);
    assert.equal(hit.sub, sub, hash);
  }
  // Unknown/auth/anchor hashes never hijack navigation.
  for (const hash of ['', '#main-content', '#access_token=x&type=recovery',
    '#questionnaire-title', '#nope']) {
    assert.equal(AdminStructure.resolveHash(hash), null, hash);
  }
  assert.deepEqual(
    (({ group, sub, tab }) => [group, sub, tab])(
      AdminStructure.resolveLegacyTab('admin-tab-reconciliation')),
    ['finance', 'reconciliation', 'admin-tab-finance']);
  assert.equal(AdminStructure.resolveLegacyTab('admin-tab-questionnaire'), null);
});

test('structure: permission hiding — subtab, entry, selection fallback', () => {
  const { byId, AdminStructure } = makeDom();
  // Nobody permitted: both merged entries hidden.
  AdminStructure.syncGroupVisibility();
  assert.equal(byId.get('admin-tab-finance').hidden, true);
  assert.equal(byId.get('admin-tab-volunteer').hidden, true);
  // Cash-only user: finance entry shows, only payments+pos subtabs,
  // first visible selected and its panel shown.
  show(byId, 'admin-subtab-payments', 'admin-subtab-pos');
  AdminStructure.syncGroupVisibility();
  assert.equal(byId.get('admin-tab-finance').hidden, false);
  assert.equal(AdminStructure.selectedSub('finance'), 'payments');
  assert.equal(byId.get('admin-panel-payments').hidden, false);
  assert.equal(byId.get('admin-panel-pos').hidden, true);
  // Hidden subtab cannot be selected (no permission leak via deep link).
  assert.equal(AdminStructure.selectSubtab('finance', 'reconciliation'), false);
  assert.equal(AdminStructure.openHash('#admin-panel-reconciliation'), false);
  // Losing permission on the selected subtab falls back to a visible one.
  AdminStructure.selectSubtab('finance', 'pos');
  byId.get('admin-subtab-pos').hidden = true;
  AdminStructure.syncGroupVisibility();
  assert.equal(AdminStructure.selectedSub('finance'), 'payments');
  assert.equal(byId.get('admin-panel-pos').hidden, true);
  // Volunteer: 管理 only -> 我的 hidden, entry visible, 管理 selected.
  show(byId, 'admin-subtab-volunteers');
  AdminStructure.syncGroupVisibility();
  assert.equal(byId.get('admin-tab-volunteer').hidden, false);
  assert.equal(AdminStructure.selectedSub('volunteer'), 'volunteers');
  assert.equal(AdminStructure.openHash('#admin-panel-my-volunteer'), false);
});

test('structure: subtab switching and deep-link opening', () => {
  const { byId, AdminStructure } = makeDom();
  show(byId, 'admin-subtab-payments', 'admin-subtab-pos',
    'admin-subtab-reconciliation', 'admin-subtab-center',
    'admin-subtab-volunteers', 'admin-subtab-my-volunteer');
  AdminStructure.syncGroupVisibility();
  // Click handler wired by init switches panels + aria state.
  byId.get('admin-subtab-pos').click();
  assert.equal(byId.get('admin-panel-pos').hidden, false);
  assert.equal(byId.get('admin-panel-payments').hidden, true);
  assert.equal(byId.get('admin-subtab-pos').attrs['aria-selected'], 'true');
  assert.equal(byId.get('admin-subtab-payments').attrs['aria-selected'], 'false');
  // Legacy deep link clicks the merged entry and selects the subtab.
  assert.equal(AdminStructure.openHash('#admin-tab-center'), true);
  assert.ok(byId.get('admin-tab-finance').clicked >= 1);
  assert.equal(AdminStructure.selectedSub('finance'), 'center');
  assert.equal(AdminStructure.openLegacyTab('admin-tab-my-volunteer'), true);
  assert.equal(AdminStructure.selectedSub('volunteer'), 'my-volunteer');
  assert.equal(AdminStructure.openHash('#cash-ledger'), true);
  assert.equal(AdminStructure.selectedSub('finance'), 'payments');
});

test('structure: settings topics follow visible content', () => {
  const { byId, AdminStructure } = makeDom();
  AdminStructure.syncSettingsSubtabs();
  // Account + screening always present; permission-gated topics hidden.
  assert.equal(byId.get('admin-subtab-settings-account').hidden, false);
  assert.equal(byId.get('admin-subtab-settings-screening').hidden, false);
  for (const name of ['integration', 'payment', 'staff', 'audit']) {
    assert.equal(byId.get(`admin-subtab-settings-${name}`).hidden, true, name);
  }
  assert.equal(AdminStructure.selectedSub('settings'), 'account');
  // Card unhidden by its module -> topic appears; deep link opens it.
  byId.get('settings-group-payment').card.hidden = false;
  AdminStructure.syncSettingsSubtabs();
  assert.equal(byId.get('admin-subtab-settings-payment').hidden, false);
  assert.equal(AdminStructure.openHash('#settings/payment'), true);
  assert.equal(AdminStructure.selectedSub('settings'), 'payment');
  assert.equal(byId.get('settings-group-payment').hidden, false);
  assert.equal(byId.get('settings-group-account').hidden, true);
  // HTML: six 主題 subtabs wired to the six existing groups.
  for (const name of ['account', 'screening', 'integration', 'payment', 'staff', 'audit']) {
    assert.match(html, new RegExp(
      `id="admin-subtab-settings-${name}"[^>]*aria-controls="settings-group-${name}"`));
    assert.match(html, new RegExp(`id="settings-group-${name}" class="settings-group" role="tabpanel"`));
  }
});

test('structure: permission expressions unchanged, applied to subtabs', () => {
  const admin = read('assets/js/admin.js');
  for (const line of [
    "['admin-subtab-payments', canReceiveCash || canReadAccounting]",
    "['admin-subtab-pos', canReceiveCash]",
    "['admin-subtab-volunteers', isApproved && hasConsent]",
    "['admin-subtab-my-volunteer', isApproved && hasConsent && Boolean(window.VolunteerPortal)]",
    "profile.account_role === 'administrator' || window.StaffAccess.canAccess(profile, 'inventory.manage')",
    "['admin-tab-settings', isApproved && hasConsent]",
    'window.AdminStructure?.syncGroupVisibility()',
    'window.AdminStructure?.openHash(window.location.hash)'
  ]) assert.ok(admin.includes(line), line);
  assert.doesNotMatch(admin, /admin-tab-(payments|pos|reconciliation|center|volunteers|my-volunteer)/);
  // Cross-panel shortcuts keep legacy ids; AdminUI maps them.
  assert.match(read('assets/js/admin-kit-inventory.js'),
    /openPanel\('admin-tab-reconciliation', 'reconciliation-counts'\)/);
  assert.match(read('assets/js/admin-ui.js'), /AdminStructure\?\.openLegacyTab\(tabId\)/);
});

test('structure: subtab CSS wraps, 44px targets, token colors', () => {
  const css = read('assets/css/admin-nav.css');
  const block = css.slice(css.indexOf('.admin-subtabs'));
  assert.match(block, /\.admin-subtabs \{[^}]*flex-wrap: wrap/);
  assert.match(block, /\.admin-subtab \{[^}]*min-height: var\(--touch-target\)/);
  assert.match(block, /\.admin-subtab \{[^}]*flex: 1 1 7rem; min-width: 0/);
  assert.match(block, /aria-selected="true"\] \{[^}]*background: var\(--button-bg\); color: var\(--button-text\)/);
  assert.match(block, /\.admin-subtab:focus-visible \{[^}]*outline: 3px solid var\(--focus\)/);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b/i);
});
