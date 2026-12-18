const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// Regression (Refs #65): admin.js split modules run in strict mode, so
// a bare assignment to an undeclared name throws. One such line
// (screeningPlanOutlookKey in loadScreeningPlan) aborted
// showDashboard before the permission gate ran, leaving every tab in
// its initial hidden state: bottom nav showed only 篩檢分析/設定 and
// the 更多 drawer opened empty, even for full-permission accounts.
test('strict admin modules contain no bare assignments to undeclared names', () => {
  const dir = path.join(__dirname, '../assets/js');
  const offenders = [];
  for (const name of fs.readdirSync(dir).filter(file => /^admin.*\.js$/.test(file))) {
    const source = fs.readFileSync(path.join(dir, name), 'utf8');
    if (!source.includes("'use strict'")) continue;
    const declared = new Set();
    for (const match of source.matchAll(/\b(?:let|const|var|function)\s+([A-Za-z_$][\w$]*)/g)) {
      declared.add(match[1]);
    }
    for (const match of source.matchAll(/const\s*\{([^}]*)\}\s*=/gs)) {
      for (const part of match[1].split(',')) {
        const key = part.trim().split(':').pop().trim();
        if (/^[A-Za-z_$][\w$]*$/.test(key)) declared.add(key);
      }
    }
    const params = [
      ...source.matchAll(/\(([^()]*)\)\s*=>/g),
      ...source.matchAll(/function\s*\w*\s*\(([^()]*)\)/g)
    ];
    for (const match of params) {
      for (const part of match[1].split(',')) {
        const key = part.trim().split('=')[0].trim().replace(/[{}[\]]/g, '');
        if (/^[A-Za-z_$][\w$]*$/.test(key)) declared.add(key);
      }
    }
    source.split('\n').forEach((line, index) => {
      const match = line.match(/^\s*([A-Za-z_$][\w$]*)\s*=(?![=>])/);
      if (match && !declared.has(match[1])) {
        offenders.push(`${name}:${index + 1} ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

test('loadScreeningPlan resets the outlook key through ctx', () => {
  const source = read('assets/js/admin-settings-screening.js');
  assert.match(source, /ctx\.screeningOutlookKey = '';/);
  assert.doesNotMatch(source, /^\s*screeningPlanOutlookKey\s*=/m);
});

// Minimal DOM double for admin-nav.js on a narrow screen, with the
// real seven entries and their primary/group layout.
function makeNav(hiddenIds) {
  const entries = [
    ['admin-tab-questionnaire', true, '篩檢業務'],
    ['admin-tab-inventory', false, '篩檢業務'],
    ['admin-tab-attendance', true, '篩檢業務'],
    ['admin-tab-content', true, '內容活動'],
    ['admin-tab-finance', false, '財務總務'],
    ['admin-tab-volunteer', false, '人員志工'],
    ['admin-tab-settings', true, '系統設定']
  ];
  const makeEl = (id, primary, group) => ({
    id, primary, hidden: hiddenIds.includes(id), attributes: {}, listeners: {},
    children: [], parentNode: null,
    querySelector: () => ({ textContent: id }),
    hasAttribute: name => name === 'data-nav-primary' && primary,
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) {
      if (name === 'data-nav-group') return group;
      if (name === 'aria-selected') return 'false';
      return this.attributes[name] ?? null;
    },
    addEventListener(name, fn) { this.listeners[name] = fn; },
    append(...nodes) {
      for (const node of nodes) {
        const from = node.parentNode?.children;
        if (from) from.splice(from.indexOf(node), 1);
        node.parentNode = this;
        this.children.push(node);
      }
    },
    classList: { toggle() {} }
  });
  const tabs = entries.map(([id, primary, group]) => makeEl(id, primary, group));
  const tabsEl = makeEl('tabs', false, null);
  tabsEl.children = [...tabs];
  tabs.forEach(tab => { tab.parentNode = tabsEl; });
  const classes = new Set();
  const nav = {
    classList: {
      toggle(name, value) {
        const on = value === undefined ? !classes.has(name) : value;
        if (on) classes.add(name); else classes.delete(name);
        return on;
      },
      remove(name) { classes.delete(name); },
      contains(name) { return classes.has(name); }
    },
    querySelector: selector => (selector === '.admin-tabs' ? tabsEl : null),
    querySelectorAll: selector => (selector.includes(':not([data-nav-primary])')
      ? tabs.filter(tab => !tab.primary) : tabs),
    insertBefore(node) { this.sheet = node; }
  };
  const toggle = {
    label: {}, icon: {},
    querySelector(selector) { return selector === '.admin-nav-toggle-label' ? this.label : this.icon; },
    setAttribute() {}, addEventListener() {}
  };
  const media = { matches: false, addEventListener() {} };
  const document = {
    documentElement: { classList: { toggle() {} } },
    getElementById: id => (id === 'admin-nav' ? nav : toggle),
    createElement: () => makeEl('created', false, null)
  };
  vm.runInNewContext(read('assets/js/admin-nav.js'), {
    document, window: { matchMedia: () => media },
    localStorage: { getItem: () => null, setItem() {} }
  });
  const more = tabsEl.children.at(-1);
  return { nav, tabs, tabsEl, more, sheet: nav.sheet };
}

test('full permission: seven entries, drawer holds the three secondaries', () => {
  const { nav, tabsEl, more, sheet } = makeNav([]);
  assert.deepEqual(tabsEl.children.filter(el => !el.hidden).map(el => el.id), [
    'admin-tab-questionnaire', 'admin-tab-attendance', 'admin-tab-content',
    'admin-tab-settings', 'created'
  ]);
  const drawerTabs = sheet.children.filter(el => el.id.startsWith('admin-tab-') && !el.hidden);
  assert.deepEqual(drawerTabs.map(el => el.id), [
    'admin-tab-inventory', 'admin-tab-finance', 'admin-tab-volunteer'
  ]);
  assert.equal(more.hidden, false);
  more.listeners.click();
  assert.equal(nav.classList.contains('is-more-open'), true);
});

test('partial permission: only permitted secondaries show, drawer not empty', () => {
  const { more, sheet } = makeNav(['admin-tab-inventory', 'admin-tab-finance']);
  const drawerTabs = sheet.children.filter(el => el.id.startsWith('admin-tab-') && !el.hidden);
  assert.deepEqual(drawerTabs.map(el => el.id), ['admin-tab-volunteer']);
  assert.equal(more.hidden, false);
});

test('no secondary permission: 更多 is hidden instead of opening a blank drawer', () => {
  const { more } = makeNav([
    'admin-tab-inventory', 'admin-tab-finance', 'admin-tab-volunteer'
  ]);
  assert.equal(more.hidden, true);
});
