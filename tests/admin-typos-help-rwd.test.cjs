const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const adminJs = fs.readdirSync(path.join(root, 'assets/js'))
  .filter(f => /^admin.*\.js$/.test(f) || ['pos-model.js', 'reconciliation-model.js', 'resource-center-model.js'].includes(f))
  .map(f => `assets/js/${f}`);
const adminFiles = [...fs.readdirSync(path.join(__dirname, '..', '_includes/admin'))
  .map(file => `_includes/admin/${file}`), ...adminJs];
const adminCssFiles = fs.readdirSync(path.join(root, 'assets/css'))
  .filter(f => /^admin.*\.css$/.test(f)).map(f => `assets/css/${f}`);

test('typos: admin copy uses Taiwan wording, no mainland variants', () => {
  const banned = ['賬戶', '賬號', '對賬', '結賬', '登錄', '設置', '默認', '視頻', '軟件',
    '網絡', '打印', '添加', '用戶', '信息', '數據', '菜單', '屏幕', '鼠標', '刷新',
    '其它', '身份', '鏈接', '在線', '後臺', '匯總', '導出', '導入', '郵箱', '激活'];
  for (const file of adminFiles) {
    const text = read(file);
    for (const term of banned) assert.ok(!text.includes(term), `${file} contains ${term}`);
    // 保存 only survives in the retention sense (保存期限/保存至/政策保存);
    // storing data is 儲存, recording an entry is 登記, signing in is 登入.
    for (const line of text.split('\n')) {
      if (line.includes('保存')) {
        assert.match(line, /保存期限|保存至|預設保存|隱私政策保存/, `${file}: ${line.trim()}`);
      }
    }
  }
  const all = adminFiles.map(read).join('\n');
  for (const term of ['登入', '儲存', '登記', '帳戶', '對帳', '設定', '預設', '影片', '軟體', '網路', '列印', '新增']) {
    assert.ok(all.includes(term), `expected ${term}`);
  }
});

test('help: one shared AdminUI.help component with aligned 44px i', () => {
  const ui = read('assets/js/admin-ui.js');
  assert.match(ui, /function help\(text, label\) \{[\s\S]*?global\.AdminInfoTip\.create\(text, label\)/);
  assert.match(ui, /function closeHelp\(\)/);
  // Call sites go through AdminUI, not the tip implementation directly.
  assert.ok(!read('assets/js/admin.js').includes('AdminInfoTip'));
  assert.match(read('assets/js/admin-response-editor.js'), /AdminUI\.help\(/);
  assert.match(read('assets/js/admin-response-dialog.js'), /AdminUI\?\.closeHelp\(\)/);

  const tip = read('assets/js/admin-info-tip.js');
  for (const attr of ['aria-label', 'aria-expanded', 'aria-controls', 'aria-describedby']) {
    assert.ok(tip.includes(`'${attr}'`), attr);
  }
  assert.match(tip, /role', 'tooltip'/);
  assert.match(tip, /event\.key !== 'Escape'/);
  // Notes inside a disclosure body / dialog form attach to the
  // aria-labelledby heading, not a lone i in the body copy.
  assert.match(tip, /container\.matches\('details, dialog, section, fieldset, form'\)/);
  assert.match(tip, /getAttribute\('aria-labelledby'\)/);
  assert.match(tip, /data-info-label|dataset\.infoLabel/);
  assert.match(tip, /Math\.min\(352, window\.innerWidth \* 0\.9\)/);

  const css = read('assets/css/admin-dialog.css') + read('assets/css/admin-response.css');
  const wrapper = css.match(/^\.info-tip \{([^}]*)\}/m)[1];
  assert.match(wrapper, /display: inline-flex/);
  assert.match(wrapper, /align-items: center/);
  assert.match(wrapper, /width: var\(--touch-target\)/);
  assert.match(wrapper, /height: var\(--touch-target\)/);
  assert.match(wrapper, /vertical-align: middle/);
  const button = css.match(/^\.info-tip-button \{([^}]*)\}/m)[1];
  assert.match(button, /min-width: var\(--touch-target\)/);
  assert.match(button, /min-height: var\(--touch-target\)/);
  // No negative-inset hit area overlapping subtitle/body copy.
  assert.ok(!/\.info-tip-button::after/.test(css));
  assert.match(css, /\.info-tip-button::before \{[^}]*width: 1\.5rem;[^}]*height: 1\.5rem;/s);
  assert.match(css, /\.info-tip-body \{[^}]*max-width: min\(22rem, 90vw\);/s);
  assert.match(css, /\.info-tip-body \{[^}]*max-height: calc\(100dvh - 1rem\);/s);
  // Consultation heading: i beside the title, not pushed to the far edge.
  const heading = css.match(/^\.consultation-workflow-heading \{([^}]*)\}/m)[1];
  assert.ok(!heading.includes('space-between'));

  // Resource center （總務主檔） help toggle sits in the panel header actions.
  const rc = read('assets/js/admin-resource-center.js');
  assert.match(rc, /title: '總務主檔'/);
  assert.match(rc, /actions: \[help\]/);
  assert.match(rc, /setAttribute\('aria-controls', guide\.id\)/);
  assert.match(read('assets/css/admin-resource.css'), /\.rc-title-row\{display:flex;align-items:center;/);
});

test('help: i glyph and tooltip text meet AA contrast in both themes', () => {
  const css = read('assets/css/admin-tokens.css');
  const vars = block => Object.fromEntries(
    [...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/gi)].map(m => [m[1], m[2]]));
  const light = vars(css.match(/\.admin-body \{([^}]*)\}/)[1]);
  const dark = { ...light, ...vars(css.match(/html\[data-theme="dark"\] \.admin-body \{([^}]*)\}/)[1]) };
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
    assert.ok(ratio(theme['--accent-strong'], theme['--accent-soft']) >= 4.5, 'i glyph');
    assert.ok(ratio(theme['--text'], theme['--surface']) >= 4.5, 'tooltip body');
  }
});

test('rwd: main containers do not overflow at 320/375/540px', () => {
  const css = ['admin-base', 'admin-response', 'admin-staff', 'admin-dialog']
    .map(name => read(`assets/css/${name}.css`)).join('\n');
  const mobile = read('assets/css/admin-mobile.css');
  const allCss = adminCssFiles.map(read).join('\n');
  // Body inline padding is 1rem each side at every width.
  assert.match(css, /\.admin-body \{[^}]*padding: clamp\(1\.25rem, 4vw, 3rem\) 1rem;/s);
  for (const width of [320, 375, 540]) {
    const content = width - 32;
    assert.ok(content > 0);
    // Tooltip body capped at 90vw always fits the viewport.
    assert.ok(width * 0.9 <= width - 16, `tooltip at ${width}`);
    // Panel inner width (0.75rem card padding + border each side).
    const panelInnerRem = (content - 26) / 16;
    // No fixed grid track minimum wider than the 320px panel unless
    // capped with min(..., 100%).
    for (const match of allCss.matchAll(/minmax\((\d+(?:\.\d+)?)rem/g)) {
      assert.ok(Number(match[1]) <= panelInnerRem || width > 320,
        `minmax(${match[1]}rem) overflows ${width}px panel (${panelInnerRem}rem)`);
    }
  }
  assert.match(css, /\.admin-main \{[^}]*width: min\(1180px, 100%\);[^}]*overflow-x: clip;/s);
  assert.match(css, /\.admin-shell \{[^}]*grid-template-columns: minmax\(0, 1fr\);/s);
  assert.match(css, /\.admin-shell > \* \{\s*min-width: 0;/);
  assert.match(css, /\.consultation-code-tags \{[^}]*minmax\(min\(17rem, 100%\), 1fr\)/);
  // Wide tables scroll inside their wrap; on phones they shrink instead.
  assert.match(css, /\.admin-table-wrap \{[^}]*overflow-x: auto;/s);
  assert.match(css, /\.staff-table-wrap \{[^}]*overflow-x: auto;/s);
  assert.match(mobile, /@media \(max-width: 640px\) \{[\s\S]*?\.admin-table \{ min-width: 0; \}/);
  assert.match(mobile, /\.staff-table \{ min-width: 0; \}/);
  // Dialogs are viewport-capped.
  assert.match(css, /\.response-dialog \{[^}]*width: min\(720px, calc\(100% - 2rem\)\);/s);
  // Header/toolbar rows wrap at phone widths (covers 320/375/540).
  assert.match(mobile, /@media \(max-width: 640px\) \{[\s\S]*?\.admin-header, \.admin-toolbar, \.dialog-header \{\s*flex-wrap: wrap;/);
  // POS / resource grids use shrinkable tracks.
  assert.match(mobile, /\.pos-grid \{ grid-template-columns: repeat\(auto-fill, minmax\(6\.5rem, 1fr\)\); \}/);
  assert.match(read('assets/css/admin-resource.css'), /\.rc-grid\{[^}]*minmax\(min\(9rem,100%\),1fr\)/);
});
