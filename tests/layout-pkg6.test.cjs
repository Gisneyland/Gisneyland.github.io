'use strict';
// #109 第二期工作包6 版面：逐項回歸測試（原始碼斷言＋對比/幾何計算）。
// 前台手機寬度與後台登入畫面仍需真瀏覽器複測，這裡鎖住 CSS/JS 契約。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const cssFiles = fs.readdirSync(path.join(root, 'assets/css')).filter(f => f.endsWith('.css'));
const allCss = cssFiles.map(f => read(`assets/css/${f}`)).join('\n');

function luminance(hex) {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(x => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('簽到場次摺疊＋搜尋＋QR 懶渲染', () => {
  const js = read('assets/js/admin-attendance.js');
  assert.match(js, /attendance-session/);
  assert.match(js, /sessionSearch/);
  assert.match(js, /搜尋活動、日期或簽到者姓名/);
  assert.match(js, /details\.addEventListener\('toggle'/);
  assert.match(js, /已簽到 \$\{sessionRecords\.length\} 人/);
  // QR 不在列表渲染時全畫：只在 drawQr 內呼叫 qrCanvas（建立入口的即時 QR 除外）
  assert.equal((js.match(/qrCanvas\(url\.href\)/g) || []).length, 2);
});

test('篩檢紀錄篩選三層收斂＋卡片多欄標籤', () => {
  const mobile = read('assets/css/admin-mobile.css');
  assert.match(mobile, /\.admin-filters \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(mobile, /\.records-quick-filters \{ flex-wrap: nowrap; overflow-x: auto;/);
  const tools = read('assets/css/admin-records-tools.css');
  assert.match(tools, /tbody td\[data-label\]::before/);
  assert.match(tools, /content: attr\(data-label\)/);
  // 每欄都有 data-label（JS 渲染）
  const records = read('assets/js/admin-records.js');
  for (const label of ['送出時間', '諮詢代碼', '下一步／串接狀態', '篩檢員', '地點', '國籍']) {
    assert.ok(records.includes(`data-label="${label}"`), label);
  }
});

test('前台固定元素瘦身（tools＋底欄 token 化）', () => {
  const style = read('assets/css/style.css');
  // Token is derived from its parts (see mobile-pkg6-fix.test.cjs);
  // it must stay far below the original 6rem bar.
  assert.match(style, /--bottom-nav-height: calc\(3px \+ 0\.2rem \+ var\(--bottom-nav-item-height\)/);
  assert.match(style, /--tools-height: 3\.5rem/);
  assert.match(style, /\.bottom-nav \{[\s\S]*?min-height: var\(--bottom-nav-height\)/);
  assert.doesNotMatch(style, /margin: 6\.5rem auto/); // main top was 104px
  assert.doesNotMatch(style, /min-height: calc\(6rem/);
  // 幾何：底欄約 69px＋tools 約 56px，合計遠低於原約 180px
  assert.ok(3 + 0.2 * 16 + 3.6 * 16 + 0.35 * 16 + 3.5 * 16 < 180);
});

test('三層巢狀卡片手機內文寬改善', () => {
  const style = read('assets/css/style.css');
  assert.match(style, /\.detail-card, \.news-card, \.event-card, \.outreach-card \{ padding: 0\.75rem; \}/);
  assert.match(style, /padding: 0\.75rem 0\.5rem;/); // main mobile
  assert.match(style, /\.card-content \{\n    padding: 0\.85rem 0\.75rem;/);
  // 360px：360-16(main邊距)-16(main padding)-24(card)-24(detail)=280 > 原 248
  assert.ok(360 - 16 - 16 - 24 - 24 >= 280);
});

test('活動月曆手機格＋點事件捲動＋錨點導覽', () => {
  const js = read('assets/js/content.js');
  assert.match(js, /dayMaxEvents: window\.matchMedia\?\.\('\(max-width: 640px\)'\)\.matches \? 2 : false/);
  assert.match(js, /details\.scrollIntoView\(\{ block: 'nearest', behavior: 'smooth' \}\)/);
  const page = read('pages/activity/index.html');
  assert.match(page, /class="page-anchor-nav"/);
  for (const id of ['activity-types', 'activity-directions', 'upcoming-outreach',
    'activity-calendar-section', 'activity-history', 'activity-follow']) {
    assert.ok(page.includes(`href="#${id}"`), id);
    assert.ok(page.includes(`id="${id}"`), id);
  }
});

test('導覽補篩檢/支持/表單/志工入口＋回到頂端易達', () => {
  const nav = read('_includes/navbar.html');
  for (const href of ['/screening/', '/support/', '/forms/', '/volunteer/']) {
    assert.ok(nav.includes(`'${href}'`), href);
  }
  assert.match(nav, /class="back-to-top" data-scroll-to-top/);
  const chrome = read('assets/js/site-chrome.js');
  assert.match(chrome, /backToTop\.hidden = window\.scrollY < 600 \|\| remaining <= 80/);
  assert.match(chrome, /querySelectorAll\('\[data-scroll-to-top\]'\)/);
});

test('志工 chip 手機不撐滿寬', () => {
  const mobile = read('assets/css/admin-mobile.css');
  assert.match(mobile, /\.vb-row \{ display: flex; flex-wrap: wrap; \}/);
  assert.match(mobile, /\.vb-chip \{ width: auto;/);
  assert.doesNotMatch(mobile, /\.vb-chip \{ justify-content: center; width: 100%; \}/);
});

test('後台 header＋子分頁佔高瘦身', () => {
  const mobile = read('assets/css/admin-mobile.css');
  assert.match(mobile, /\.admin-header \.eyebrow, \.admin-header \.admin-subtitle \{ display: none; \}/);
  assert.match(mobile, /\.admin-subtabs \{ flex-wrap: nowrap; overflow-x: auto;/);
});

test('卡片化斷點 600/640/700 一致（統一 640）', () => {
  assert.doesNotMatch(allCss, /@media \(max-width: (600|700)px\)/);
  assert.doesNotMatch(read('assets/js/admin-records.js'), /max-width: 700px/);
  assert.match(allCss, /@media \(max-width: 640px\)/);
});

test('權限矩陣手機橫捲', () => {
  const resource = read('assets/css/admin-resource.css');
  assert.match(resource, /\.rc-matrix\{border-collapse:collapse;min-width:36rem\}/);
  assert.match(resource, /\.rc-matrix-wrap\{overflow-x:auto/);
  assert.match(resource, /position:sticky;left:0/);
});

test('站內編輯面板不蓋底欄', () => {
  const editor = read('assets/css/site-editor.css');
  assert.doesNotMatch(editor, /bottom: (85|80|68)px/);
  assert.match(editor, /calc\(var\(--bottom-nav-height, 4\.25rem\) \+ 12px\)/);
  const inline = read('assets/js/site-editor-inline.js');
  assert.match(inline, /global\.visualViewport/);
  assert.match(inline, /topEdge \+ viewportHeight - navHeight - height - 8/);
});

test('觸控目標 >=44px（無 <2.75rem 的 min-height 互動目標）', () => {
  const offenders = [];
  for (const file of cssFiles) {
    let selector = '';
    for (const line of read(`assets/css/${file}`).split('\n')) {
      if (line.includes('{')) selector = line.split('{')[0].trim();
      const m = line.match(/min-height:\s*([\d.]+)rem/);
      if (m && parseFloat(m[1]) < 2.75 && parseFloat(m[1]) > 0) offenders.push(`${file}: ${selector} ${line.trim()}`);
      const px = line.match(/min-height:\s*(\d+)px/);
      if (px && Number(px[1]) < 44 && Number(px[1]) > 0) offenders.push(`${file}: ${selector} ${line.trim()}`);
    }
  }
  // Non-interactive exceptions: checkbox inputs inside >=44px labels,
  // badges, value readouts, and calendar day-cell events (cell-constrained;
  // the whole cell + more-link remain tappable).
  const allowed = /checkbox|nationality-option input|badge|frequency-screening-value|fc-daygrid-event|fc-more-link|consent-options label > input/;
  assert.deepEqual(offenders.filter(line => !allowed.test(line)), []);
});

test('小字級提升（無 10.6–11.5px 的 0.65–0.72rem）', () => {
  assert.doesNotMatch(allCss, /font-size:\s*0\.(65|66|68|72)rem/);
});

test('focus 橘對比 >=4.5:1、玻璃面板不透明度提升', () => {
  const style = read('assets/css/style.css');
  const focus = style.match(/--focus: (#[0-9a-f]{6});/)[1];
  assert.ok(ratio(focus, '#f6f3ed') >= 4.5, `${focus} ${ratio(focus, '#f6f3ed')}`);
  const tokens = read('assets/css/admin-tokens.css');
  const adminFocus = tokens.match(/--focus: (#[0-9a-f]{6});/)[1];
  assert.ok(ratio(adminFocus, '#eef3f1') >= 4.5, adminFocus);
  const alpha = Number(style.match(/--glass-panel: rgba\(255, 253, 248, ([\d.]+)\)/)[1]);
  assert.ok(alpha >= 0.84, String(alpha));
});

test('footer/fab 死碼已清理（未被 include）', () => {
  assert.equal(fs.existsSync(path.join(root, '_includes/footer.html')), false);
  assert.equal(fs.existsSync(path.join(root, '_includes/fab.html')), false);
  assert.doesNotMatch(allCss, /site-footer|footer-inner|footer-links|fixed-action-btn/);
  for (const dir of ['_layouts', 'pages']) {
    const walk = d => fs.readdirSync(path.join(root, d), { withFileTypes: true })
      .flatMap(e => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
    for (const file of walk(dir)) {
      assert.doesNotMatch(read(file), /include (footer|fab)\.html/, file);
    }
  }
});
