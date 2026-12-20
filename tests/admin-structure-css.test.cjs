'use strict';
// 後台結構第 3 期（Refs #65）：admin.css 拆分、token 收斂、
// 通用表格手機卡片化。拆分等價性以「layout 載入順序 + 串接後
// 規則地標順序 + 原始行號範圍連續」斷言，避免重排 cascade。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAdminHtml } = require('./admin-html.cjs');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const SPLIT = [
  'admin-base', 'admin-dashboard', 'admin-panels', 'admin-screening-plan',
  'admin-response', 'admin-content-calendar', 'admin-staff',
  'admin-records-tools', 'admin-dialog', 'admin-overrides'
];
const LAYERS = ['admin-nav', 'admin-tables', 'admin-pos', 'admin-resource', 'admin-mobile'];

test('css split: layout loads tokens, split files in original order, then layers', () => {
  const layout = read('_layouts/admin.html');
  const hrefs = [...layout.matchAll(/assets\/css\/([\w-]+)\.css/g)].map(m => m[1]);
  // Feature layers (commerce/forms) load after admin-resource/admin-mobile;
  // assert them separately so parallel feature branches merge cleanly.
  assert.deepEqual(
    hrefs.filter(name => !['admin-commerce', 'admin-forms', 'admin-audit', 'admin-productivity', 'admin-import', 'admin-triage'].includes(name)),
    ['style', 'admin-tokens', ...SPLIT, ...LAYERS, 'rich-content']
  );
  assert.ok(hrefs.indexOf('admin-commerce') > hrefs.indexOf('admin-resource'));
  assert.ok(hrefs.indexOf('admin-forms') > hrefs.indexOf('admin-mobile'));
  assert.ok(hrefs.indexOf('admin-audit') > hrefs.indexOf('admin-forms'));
  assert.ok(hrefs.indexOf('admin-productivity') > hrefs.indexOf('admin-audit'));
  assert.ok(hrefs.indexOf('admin-import') > hrefs.indexOf('admin-productivity'));
  assert.ok(hrefs.indexOf('admin-triage') > hrefs.indexOf('admin-import'));
  // admin.css stub was removed via the GitHub UI after the split.
  assert.equal(fs.existsSync(path.join(root, 'assets/css/admin.css')), false);
});

test('css split: declared original ranges are contiguous and files stay small', () => {
  let expectedStart = 1;
  for (const name of SPLIT) {
    const css = read(`assets/css/${name}.css`);
    const range = css.match(/Split verbatim from admin\.css lines (\d+)-(\d+)/);
    assert.ok(range, `${name} declares its original range`);
    assert.equal(Number(range[1]), expectedStart, `${name} starts where the previous file ended`);
    expectedStart = Number(range[2]) + 1;
    assert.ok(css.split('\n').length <= 1000, `${name} stays under 1000 lines`);
  }
  assert.equal(expectedStart - 1, 4398, 'split covers the whole original admin.css');
});

test('css split: concatenated rule order matches the original cascade landmarks', () => {
  const css = SPLIT.map(name => read(`assets/css/${name}.css`)).join('\n');
  const landmarks = [
    '.admin-body [hidden] {', '.screening-analytics-grid {', '.admin-tabs {',
    '.screening-plan-card {', '.admin-table {', '.site-content-calendar {',
    '.staff-table {', '.cdc-export-grid {', '.info-tip {', '.admin-defs {'
  ];
  const positions = landmarks.map(mark => {
    const at = css.indexOf(mark);
    assert.ok(at >= 0, `landmark present: ${mark}`);
    return at;
  });
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b),
    'landmarks keep original relative order');
});

test('tokens: no hard-coded colors outside admin-tokens.css, palette lives there', () => {
  for (const name of [...SPLIT, ...LAYERS]) {
    const css = read(`assets/css/${name}.css`).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i,
      `${name}.css hard-codes a color; add a token instead`);
  }
  const tokens = read('assets/css/admin-tokens.css');
  for (const name of ['--page-bg', '--surface', '--text', '--button-bg',
    '--row-pending-bg', '--badge-info-text', '--event-screening', '--backdrop']) {
    assert.ok(tokens.includes(`${name}:`), `token defined: ${name}`);
  }
  // Dark palette present alongside light.
  assert.match(tokens, /html\[data-theme="dark"\] \.admin-body \{[^}]*--surface: #202c3a;/s);
  // Every var() used by admin css is defined in admin css (tokens or a layer).
  const all = ['admin-tokens', ...SPLIT, ...LAYERS]
    .map(name => read(`assets/css/${name}.css`)).join('\n');
  const defined = new Set([...all.matchAll(/(--[a-z0-9-]+)\s*:/g)].map(m => m[1]));
  for (const [, name] of all.matchAll(/var\((--[a-z0-9-]+)/g)) {
    assert.ok(defined.has(name), `var(${name}) is defined`);
  }
});

test('card tables: AdminUI.labelCells stamps labels, skips action cells', () => {
  const sandbox = { window: {}, document: { createElement: () => ({}) } };
  vm.runInNewContext(read('assets/js/admin-ui.js'), sandbox);
  const cells = [{ dataset: {} }, { dataset: {} }, { dataset: {} }];
  const row = { children: cells };
  assert.equal(sandbox.window.AdminUI.labelCells(row, ['帳號', '角色']), row);
  assert.equal(cells[0].dataset.label, '帳號');
  assert.equal(cells[1].dataset.label, '角色');
  assert.equal(cells[2].dataset.label, undefined, 'unlabeled action cell');
});

test('card tables: JS table sites carry data-labels; generic vs bespoke opt-in', () => {
  assert.match(read('assets/js/admin-staff.js'),
    /labelCells\(row, \['帳號', '申請狀態', '角色', '權限', '篩檢員編號'\]\)/);
  assert.match(readAdminHtml(), /class="staff-table admin-card-table"/);
  assert.match(read('assets/js/admin-environment.js'),
    /calendar-sky-table admin-card-table/);
  assert.match(read('assets/js/admin-environment.js'), /labelCells\(row, skyLabels\)/);
  // Bespoke card layouts keep their grid; they only gained data-labels.
  assert.match(read('assets/js/admin-content.js'),
    /labelCells\(item, \[null, '日期', '內容', '發布狀態'\]\)/);
  assert.doesNotMatch(readAdminHtml(), /site-content-table admin-card-table/);
  const records = read('assets/js/admin-records.js');
  for (const label of ['送出時間', '諮詢代碼', '下一步／串接狀態', '篩檢員', '地點', '國籍']) {
    assert.ok(records.includes(`data-label="${label}"`), `records label: ${label}`);
  }
  assert.doesNotMatch(readAdminHtml(), /records-table admin-card-table/);
  assert.match(read('assets/css/admin-records-tools.css'),
    /content: attr\(data-label\) "：";/);
});

test('card tables: <=640px label/value cards, desktop untouched, defs language', () => {
  const tables = read('assets/css/admin-tables.css');
  const mediaAt = tables.indexOf('@media (max-width: 640px)');
  assert.ok(mediaAt > 0);
  assert.doesNotMatch(tables.slice(0, mediaAt).replace(/\/\*[\s\S]*?\*\//g, ''), /\.admin-card-table/,
    'no card rules outside the phone breakpoint (desktop unchanged)');
  const card = tables.slice(mediaAt);
  assert.match(card, /\.admin-card-table tbody tr \{[^}]*border: 1px solid var\(--border\);/s);
  // Same label column + gap as .admin-defs (definitionList).
  const defs = read('assets/css/admin-overrides.css')
    .match(/\.admin-defs \{([^}]*)\}/)[1];
  assert.match(defs, /grid-template-columns: minmax\(5\.5rem, 8rem\) minmax\(0, 1fr\)/);
  assert.match(card, /grid-template-columns: minmax\(5\.5rem, 8rem\) minmax\(0, 1fr\)/);
  assert.match(card, /td::before \{\s*content: attr\(data-label\);[^}]*color: var\(--text-muted\);[^}]*font-size: var\(--text-xs\);[^}]*font-weight: 700;/s);
  assert.match(card, /td:not\(\[data-label\]\)::before \{ content: none; \}/);
  // Header hidden visually only; sticky first column undone in cards.
  assert.match(card, /\.admin-card-table thead \{[^}]*clip-path: inset\(50%\);/s);
  assert.match(card, /td:first-child \{[^}]*position: static;[^}]*max-width: none;/s);
  assert.match(card, /\.staff-identity[^}]*min-width: 0;/s);
});

test('card tables: label and value colors meet AA in both themes', () => {
  const tokens = read('assets/css/admin-tokens.css');
  const vars = block => Object.fromEntries(
    [...block.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map(m => [m[1], m[2]]));
  const light = vars(tokens.match(/\.admin-body \{([^}]*)\}/)[1]);
  const dark = { ...light,
    ...vars(tokens.match(/html\[data-theme="dark"\] \.admin-body \{([^}]*)\}/)[1]) };
  const luminance = hex => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const theme of [light, dark]) {
    assert.ok(ratio(theme['--text-muted'], theme['--surface']) >= 4.5, 'card label AA');
    assert.ok(ratio(theme['--text'], theme['--surface']) >= 4.5, 'card value AA');
  }
});

// CI re-trigger after CDN integrity timeout.
// retry 2
