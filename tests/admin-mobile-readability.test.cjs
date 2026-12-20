const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readAdminHtml } = require('./admin-html.cjs');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const mobile = read('assets/css/admin-mobile.css');
const tokens = read('assets/css/admin-tokens.css');
const layout = read('_layouts/admin.html');

test('mobile layer loaded last in admin layout', () => {
  assert.match(layout, /admin-mobile\.css/);
  assert.ok(layout.indexOf('admin-mobile.css') > layout.indexOf('admin-tables.css'));
  assert.match(layout, /admin-pos\.css/);
  assert.match(layout, /admin-resource\.css/);
});

test('stats use 2 columns on mobile', () => {
  assert.match(mobile, /\.admin-stats \{ grid-template-columns: repeat\(2,/);
});

test('tables: no forced min-width, capped sticky column, wrap', () => {
  assert.match(mobile, /\.admin-table \{ min-width: 0; \}/);
  assert.match(mobile, /max-width: 40vw/);
  assert.match(mobile, /overflow-wrap: anywhere/);
  assert.match(mobile, /\.staff-identity \{ min-width: 0;/);
});

test('volunteer badge classes are styled', () => {
  assert.match(mobile, /\.vb-row \{/);
  assert.match(mobile, /\.vb-chip \{/);
  assert.match(mobile, /--touch-target/);
});

test('POS/resource styles extracted from JS inline STYLE', () => {
  for (const js of ['assets/js/admin-pos.js', 'assets/js/admin-resource-center.js']) {
    assert.doesNotMatch(read(js), /const STYLE/);
    assert.doesNotMatch(read(js), /node\('style'/);
  }
  assert.match(read('assets/css/admin-pos.css'), /\.pos-grid/);
  assert.match(read('assets/css/admin-resource.css'), /\.rc-grid/);
  assert.match(mobile, /\.pos-bar \{ bottom: calc\(var\(--admin-bottom-nav-height/);
  assert.match(mobile, /\.pos-grid \{ grid-template-columns: repeat\(auto-fill, minmax\(6\.5rem/);
});

test('multi-column grids collapse at 640px', () => {
  assert.match(mobile, /@media \(max-width: 640px\)/);
  for (const cls of ['screening-plan-rule-monthly', 'screening-plan-times', 'records-date-controls', 'admin-filters']) {
    assert.ok(mobile.includes(`.${cls}`), cls);
  }
  assert.match(mobile, /\.questionnaire-heading \{ flex-direction: column;/);
  assert.doesNotMatch(mobile, /mask-image: linear-gradient/);
});

test('text floor tokens raised', () => {
  assert.match(tokens, /--text-xs: 0\.82rem/);
  assert.match(tokens, /--text-sm: 0\.9rem/);
  assert.match(tokens, /--text-faint: #5f6f6a/);
  assert.match(mobile, /font-size: max\(0\.9rem/);
});

test('nested padding reduced on mobile', () => {
  assert.match(mobile, /--card-padding: 0\.75rem/);
  assert.match(mobile, /\.admin-disclosure-body, \.site-content-disclosure-body \{\s+padding: var\(--space-3\) 0 0;/);
});

test('round 3: nav labels single line, drawer keeps primaries visible, toggle row hidden', () => {
  const html = readAdminHtml();
  assert.match(html, /admin-tab-label-full">新聞與活動<\/span><span class="admin-tab-label-short" aria-hidden="true">新聞活動</);
  assert.match(html, /admin-tab-label-full">簽到與文件<\/span><span class="admin-tab-label-short" aria-hidden="true">簽到文件</);
  assert.match(html, /aria-label="新聞與活動"/);
  const css = read('assets/css/admin-mobile.css');
  assert.match(css, /\.admin-nav \.admin-nav-toggle \{ display: none; \}/);
  assert.doesNotMatch(css, /is-more-open[^{]*\{[^}]*display: none/);
  assert.doesNotMatch(css, /is-more-open[^{]*\{[^}]*\border:/);
  assert.match(css, /is-more-open \.admin-nav-sheet \{[^}]*position: absolute;[^}]*bottom: 100%/s);
  assert.match(css, /admin-tab-label \{\s*white-space: nowrap/);
});

test('round 3: unified inputs, primary color, calendar list default', () => {
  const css = read('assets/css/admin-mobile.css');
  assert.match(css, /:is\(input, select, textarea\)[\s\S]*?border: 1px solid/);
  assert.match(css, /\.admin-button:not\(\.secondary\)[\s\S]*?background: var\(--button-bg\)/);
  assert.match(read('assets/js/admin-content.js'), /matchMedia\('\(max-width: 640px\)'\)[\s\S]*?choose\('listMonth'\)/);
});

test('round 3: reconciliation cards with show-more batches of 50', () => {
  const js = read('assets/js/admin-reconciliation.js');
  assert.match(js, /className: 'recon-item'/);
  assert.match(js, /let shown = 50/);
  assert.match(js, /shown \+= 50/);
  assert.doesNotMatch(js, /｜\$\{model\.describeItem/);
});
