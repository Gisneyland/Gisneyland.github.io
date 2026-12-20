const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readAdminHtml } = require('./admin-html.cjs');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('phase1: mobile nav has 4 primary tabs and a more drawer', () => {
  const html = readAdminHtml();
  assert.equal((html.match(/data-nav-primary/g) || []).length, 4);
  assert.equal((html.match(/class="admin-tab"/g) || []).length, 8); // merged entries + 表單管理 (2026-12-19)
  const navCss = read('assets/css/admin-nav.css');
  assert.match(navCss, /admin-tab:not\(\[data-nav-primary\]\) \{ display: none; \}/);
  assert.match(read('assets/css/admin-mobile.css'), /is-more-open/);
  assert.match(read('assets/js/admin-nav.js'), /admin-nav-more/);
});

test('phase1: touch targets and sticky table first column', () => {
  assert.match(read('assets/css/admin-nav.css'), /--touch-target/);
  const tables = read('assets/css/admin-tables.css');
  assert.match(tables, /position: sticky/);
  assert.match(tables, /min-width: 560px/);
});

test('phase2: design tokens exist and hardcoded colors converged', () => {
  const tokens = read('assets/css/admin-tokens.css');
  for (const name of ['--space-4', '--text-md', '--radius-md', '--status-success-text', '--touch-target']) {
    assert.ok(tokens.includes(name), name);
  }
  // Structure phase 3: every hard-coded color moved to admin-tokens.css.
  const split = ['admin-base', 'admin-dashboard', 'admin-panels',
    'admin-screening-plan', 'admin-response', 'admin-content-calendar',
    'admin-staff', 'admin-records-tools', 'admin-dialog', 'admin-overrides',
    'admin-nav', 'admin-tables', 'admin-pos', 'admin-resource', 'admin-mobile']
    .map(name => read(`assets/css/${name}.css`)).join('\n');
  const hexes = new Set(split.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi) || []);
  assert.equal(hexes.size, 0, `hardcoded colors outside tokens: ${[...hexes]}`);
  const css = read('assets/css/admin-response.css');
  assert.equal((css.match(/^\.admin-table-wrap \{/gm) || []).length, 1);
});

test('phase3: shared AdminUI helper, migrated modules, deferred scripts, split css', () => {
  assert.match(read('assets/js/admin-ui.js'), /global\.AdminUI = \{[\s\S]*panelHeader, emptyState, statusBanner, setStatus,[\s\S]*confirmDialog, editDrawer, downloadText, openPanel/);
  assert.match(read('assets/js/admin-screening-documents.js'), /AdminUI\.el/);
  assert.match(read('assets/js/admin-kit-inventory.js'), /AdminUI\.button/);
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('admin-ui.js') < layout.indexOf('admin-kit-inventory.js'));
  assert.ok(layout.indexOf('admin-tokens.css') < layout.indexOf('admin-base.css'));
  assert.ok(layout.indexOf('admin-nav.css') > layout.indexOf('admin-overrides.css'));
  assert.doesNotMatch(layout, /assets\/css\/admin\.css/);
  const bodyScripts = layout.split('</main>')[1].match(/<script [^>]*src=/g) || [];
  const deferred = layout.split('</main>')[1].match(/<script defer src=/g) || [];
  assert.equal(deferred.length, bodyScripts.length);
});
