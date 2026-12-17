const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = p => fs.readFileSync(p, 'utf8');

function luminance(hex) {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(x => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('resource cards pair status bg/text tokens with AA contrast in both themes', () => {
  const css = read('assets/css/admin-resource.css');
  assert.match(css, /\.rc-card\.ok\{background:var\(--status-success-bg\);color:var\(--status-success-text\)/);
  assert.match(css, /\.rc-card\.warn\{background:var\(--status-warning-bg\);color:var\(--status-warning-text\)/);
  assert.doesNotMatch(css, /color:#fff/);
  const tokens = read('assets/css/admin-tokens.css');
  const grab = (block, name) => block.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, 'i'))[1];
  const [light, dark] = tokens.split('html[data-theme="dark"]');
  for (const block of [light, dark]) {
    for (const kind of ['success', 'warning']) {
      assert.ok(ratio(grab(block, `--status-${kind}-bg`), grab(block, `--status-${kind}-text`)) >= 4.5,
        `${kind} contrast below AA`);
    }
  }
});

test('resource grid/chips wrap without overflow; single status indicator; round help', () => {
  const css = read('assets/css/admin-resource.css');
  const mobile = read('assets/css/admin-mobile.css');
  assert.match(css, /@media\(max-width:640px\)\{\.rc-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}\}/);
  assert.match(css, /\.rc-add\{display:flex;flex-wrap:wrap/);
  assert.match(css, /\.rc-help\{width:var\(--touch-target\);height:var\(--touch-target\)[^}]*border-radius:50%/);
  assert.doesNotMatch(mobile, /\.rc-add \{ flex-wrap: nowrap/);
  const js = read('assets/js/admin-resource-center.js');
  assert.doesNotMatch(js, /check_circle' : card\.icon/);
  assert.match(js, /項待處理/);
  assert.match(js, /rc-chip rc-help/);
});

test('attendance: subnav grid, themed file input, short headings, labelled reason', () => {
  const mobile = read('assets/css/admin-mobile.css');
  assert.match(mobile, /\.attendance-subnav \{\s*display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(mobile, /input\[type="file"\]::file-selector-button/);
  const js = read('assets/js/admin-attendance.js');
  for (const heading of ['電子簽到', '衛生局文件簽署', '工作人員印章', '已簽署文件']) {
    assert.match(js, new RegExp(`node\\('h3', '${heading}'\\)`));
  }
  assert.doesNotMatch(js, /node\('h3', '[^']*（/);
  assert.match(js, /admin-section-note/);
  assert.match(js, /labelled\('申請刪除原因/);
  assert.equal((js.match(/className: 'admin-button'/g) || []).length, 3);
});

test('attendance errors are plain-language Chinese with the code kept', () => {
  const js = read('assets/js/admin-attendance.js');
  const fn = js.match(/function errorText\(error\) \{[\s\S]*?\n  \}/)[0];
  const vm = require('node:vm');
  const window = {};
  vm.runInNewContext(read('assets/js/admin-ui.js'), { window, document: { createElement: () => ({}) } });
  const errorText = new Function('root', `${fn}; return errorText;`)(window);
  assert.equal(
    errorText({ code: '22023', message: 'Event occurrence is not available for check-in' }),
    '此活動場次目前無法建立簽到入口，請確認活動日期與場次是否正確。（代碼 22023）');
  assert.match(errorText({ code: '42501', message: 'denied' }), /沒有權限/);
  assert.doesNotMatch(errorText({ code: 'XX000', message: 'internal boom' }), /boom/);
});
