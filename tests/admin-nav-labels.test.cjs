const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { readAdminHtml } = require('./admin-html.cjs');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('mobile bottom nav uses short labels, full names kept for aria/desktop', () => {
  const html = readAdminHtml();
  // Primary tabs: short label aria-hidden, full label + aria-label intact.
  assert.match(html, /id="admin-tab-attendance"[^>]*aria-label="簽到與文件"/);
  assert.match(html, /id="admin-tab-content"[^>]*aria-label="新聞與活動"/);
  assert.match(html, /admin-tab-label-full">簽到與文件<\/span><span class="admin-tab-label-short" aria-hidden="true">簽到文件</);
  assert.match(html, /admin-tab-label-full">新聞與活動<\/span><span class="admin-tab-label-short" aria-hidden="true">新聞活動</);
  // Other primaries already fit (<=4 chars).
  for (const label of ['篩檢分析', '設定']) assert.match(html, new RegExp(`admin-tab-label">${label}<`));

  const css = read('assets/css/admin-mobile.css');
  // Short hidden by default (desktop/drawer show full)...
  assert.match(css, /^\.admin-tab-label-short \{ display: none; \}/m);
  // ...and swapped only inside the bottom-bar (.admin-tabs) on mobile.
  const mobile = css.slice(css.indexOf('@media (max-width: 899.98px) {\n  /* Collapse toggle'));
  assert.match(mobile, /\.admin-nav \.admin-tabs \.admin-tab-label-full \{ display: none; \}/);
  assert.match(mobile, /\.admin-nav \.admin-tabs \.admin-tab-label-short \{ display: inline; \}/);
  // 320px: five tabs, four-char labels at 0.75rem fit a 64px tab.
  assert.match(css, /@media \(max-width: 380px\) \{[\s\S]*?\.admin-nav \.admin-tab-label \{ font-size: 0\.75rem;/);
});

test('aria-label and attendance badge use full/short labels correctly', () => {
  const nav = read('assets/js/admin-nav.js');
  assert.match(nav, /querySelector\('\.admin-tab-label-full'\) \|\| tab\.querySelector\('\.admin-tab-label'\)/);
  const att = read('assets/js/admin-attendance.js');
  assert.match(att, /tabLabelFull\.textContent = others\.length \? `簽到與文件（\$\{others\.length\}）` : '簽到與文件'/);
  assert.match(att, /tabLabelShort\.textContent = others\.length \? `簽到文件（\$\{others\.length\}）` : '簽到文件'/);
  assert.doesNotMatch(att, /tabLabel\.textContent/);
});
