const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../assets/js/admin-nav.js'), 'utf8');

test('collapsed admin tabs retain accessible names', () => {
  const tabs = ['篩檢分析', '新聞與活動', '設定'].map(text => ({
    querySelector: () => ({ textContent: text }),
    setAttribute(name, value) { this[name] = value; }
  }));
  const nav = {
    classList: { toggle(name, value) { this.collapsed = value; } },
    querySelectorAll: () => tabs
  };
  const toggle = {
    attributes: {},
    querySelector(selector) { return selector === '.admin-nav-toggle-label' ? this.label : this.icon; },
    label: {}, icon: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener() {}
  };
  const media = { matches: true, addEventListener() {} };
  const document = {
    documentElement: { classList: { toggle() {} } },
    getElementById(id) { return id === 'admin-nav' ? nav : toggle; }
  };
  vm.runInNewContext(source, {
    document, window: { matchMedia: () => media },
    localStorage: { getItem: () => '1', setItem() {} }
  });

  assert.equal(nav.classList.collapsed, true);
  assert.deepEqual(tabs.map(tab => tab['aria-label']), ['篩檢分析', '新聞與活動', '設定']);
});

test('narrow screens move secondary tabs first in DOM; wide restores order', () => {
  const makeTab = (id, primary) => ({
    id, primary, attributes: {}, listeners: {},
    querySelector: () => ({ textContent: id }),
    hasAttribute: name => name === 'data-nav-primary' && primary,
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return name === 'aria-selected' ? 'false' : this.attributes[name]; },
    addEventListener(name, fn) { this.listeners[name] = fn; },
    children: [],
    append(...nodes) { for (const n of nodes) { const i = tabsElRef.children.indexOf(n); if (i >= 0) tabsElRef.children.splice(i, 1); const j = this.children.indexOf(n); if (j >= 0) this.children.splice(j, 1); this.children.push(n); } },
    classList: { toggle() {} }
  });
  let tabsElRef = { children: [] };
  const tabs = [makeTab('a', true), makeTab('b', false), makeTab('c', true), makeTab('d', false)];
  const tabsEl = tabsElRef = {
    children: [...tabs],
    append(...nodes) {
      for (const node of nodes) {
        const index = this.children.indexOf(node);
        if (index >= 0) this.children.splice(index, 1);
        this.children.push(node);
      }
    }
  };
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
    querySelectorAll: () => tabs,
    insertBefore(node) { this.sheet = node; }
  };
  const toggle = {
    label: {}, icon: {},
    querySelector(selector) { return selector === '.admin-nav-toggle-label' ? this.label : this.icon; },
    setAttribute() {}, addEventListener() {}
  };
  const media = { matches: false, listeners: [], addEventListener(name, fn) { this.listeners.push(fn); } };
  const document = {
    documentElement: { classList: { toggle() {} } },
    getElementById: id => (id === 'admin-nav' ? nav : toggle),
    createElement: () => makeTab('more', false)
  };
  vm.runInNewContext(source, {
    document, window: { matchMedia: () => media },
    localStorage: { getItem: () => null, setItem() {} }
  });

  // Secondaries live in the overlay sheet; primary row stays intact.
  assert.deepEqual(tabsEl.children.map(tab => tab.id), ['a', 'c', 'more']);
  assert.deepEqual(nav.sheet.children.map(tab => tab.id), ['b', 'd']);
  const more = tabsEl.children.at(-1);
  more.listeners.click();
  assert.equal(nav.classList.contains('is-more-open'), true);
  assert.equal(more.attributes['aria-expanded'], 'true');
  tabs[0].listeners.click();
  assert.equal(nav.classList.contains('is-more-open'), false);

  // Widening restores the original sidebar order and closes the drawer.
  more.listeners.click();
  media.matches = true;
  media.listeners.forEach(fn => fn());
  assert.deepEqual(tabsEl.children.map(tab => tab.id), ['a', 'b', 'c', 'd', 'more']);
  assert.equal(nav.classList.contains('is-more-open'), false);
  assert.equal(more.attributes['aria-expanded'], 'false');
});
