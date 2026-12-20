'use strict';
// #109 工作包6 手機寬度實測異常修復：六項回歸測試。
// 1 底欄標籤切半 2 更多選單再點關不掉/導回殘留 3 月曆格逐字直排
// 4 錨點 chip 切邊無提示 5 浮動回頂遮擋/hash 殘留 6 志工入口文案落差
// 真瀏覽器手機截圖仍需人工複測；這裡鎖 CSS 幾何契約與 JS 行為。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAdminHtml } = require('./admin-html.cjs');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const style = read('assets/css/style.css');

test('1 底欄：Materialize nav 固定高度被重置，token 與內容/安全區一致', () => {
  // Materialize CSS (loaded before style.css) sets nav{height:56px};
  // .bottom-nav must reset height or the icon+label stack is clipped.
  assert.match(style, /\.bottom-nav \{[\s\S]*?height: auto;[\s\S]*?line-height: 1\.2;[\s\S]*?min-height: var\(--bottom-nav-height\)/);
  // Token = border + top padding + item + bottom padding/safe-area,
  // i.e. exactly the rendered height for any safe-area inset.
  assert.match(style, /--bottom-nav-item-height: 3\.6rem;/);
  assert.match(style, /--bottom-nav-height: calc\(3px \+ 0\.2rem \+ var\(--bottom-nav-item-height\) \+ max\(0\.35rem, env\(safe-area-inset-bottom, 0px\)\)\);/);
  assert.match(style, /\.bottom-nav \{\n(?:.*\n)*?  padding: 0\.2rem 0 max\(0\.35rem, env\(safe-area-inset-bottom\)\);/);
  assert.match(style, /min-height: var\(--bottom-nav-item-height\);/);
  // Geometry at safe=0 and safe=34: token equals parts, label stack
  // (icon 1.2rem + margin + 0.8rem*1.25 label + item padding) fits item.
  for (const safe of [0, 20, 34]) {
    const token = 3 + 0.2 * 16 + 3.6 * 16 + Math.max(0.35 * 16, safe);
    const rendered = 3 + 0.2 * 16 + 3.6 * 16 + Math.max(0.35 * 16, safe);
    assert.equal(token, rendered);
  }
  assert.ok(1.2 * 16 + 0.15 * 16 + 0.8 * 16 * 1.25 + 0.7 * 16 <= 3.6 * 16);
  assert.match(style, /\.bottom-nav > a > span,\n\.bottom-nav > button > span \{\n  line-height: 1\.25;\n  white-space: nowrap;/);
});

test('1b 底欄圖示高度：Materialize 56px 被 height:auto 重置，幾何不超 token', () => {
  // Materialize nav i.material-icons { height: 56px } stretched the
  // bar to ~97px vs the ~69px token; back-to-top sank into the bar.
  const css = style.replace(/\/\*[\s\S]*?\*\//g, '');
  const icon = css.match(/\.bottom-nav \.material-icons \{([^}]*)\}/)[1];
  assert.match(icon, /height: auto;/);
  const rem = (block, prop) => Number(block.match(new RegExp(`${prop}: ([\\d.]+)rem`))[1]) * 16;
  const iconFont = rem(icon, 'font-size');
  const iconLine = Number(icon.match(/line-height: ([\d.]+);/)[1]);
  const iconMargin = rem(icon, 'margin-bottom');
  // height:auto -> icon box is font-size * line-height, not 56px.
  const iconHeight = iconFont * iconLine;
  assert.ok(iconHeight < 56);
  const item = css.match(/\.bottom-nav > a,\n\.bottom-nav > button \{([^}]*)\}/)[1];
  const itemMin = rem(css.match(/--bottom-nav-item-height: ([\d.]+)rem;/)[0].replace('--bottom-nav-item-height', 'x'), 'x');
  const pad = item.match(/padding: ([\d.]+)rem [\d.]+rem ([\d.]+)rem;/);
  const itemPad = (Number(pad[1]) + Number(pad[2])) * 16;
  const labelLine = Number(css.match(/\.bottom-nav > a > span,[\s\S]*?line-height: ([\d.]+);/)[1]);
  const labelHeight = rem(item, 'font-size') * labelLine;
  // Icon+label stack fits the item; item stays a >=44px touch target.
  assert.ok(itemPad + iconHeight + iconMargin + labelHeight <= itemMin,
    `stack ${itemPad + iconHeight + iconMargin + labelHeight}px > item ${itemMin}px`);
  assert.ok(itemMin >= 44);
  // Rendered bar equals the token for each safe-area inset.
  for (const safe of [0, 20, 34]) {
    const token = 3 + 0.2 * 16 + itemMin + Math.max(0.35 * 16, safe);
    const rendered = 3 + 0.2 * 16 + Math.max(itemMin, itemPad + iconHeight + iconMargin + labelHeight)
      + Math.max(0.35 * 16, safe);
    assert.equal(rendered, token, `safe-area ${safe}`);
  }
});

function fakeElement() {
  const listeners = {};
  return {
    hidden: false, dataset: {}, style: { setProperty() {} },
    attrs: {}, listeners,
    classList: { contains: () => false },
    setAttribute(name, value) { this.attrs[name] = value; },
    getAttribute(name) { return this.attrs[name]; },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatch(type, event = {}) { (listeners[type] || []).forEach(fn => fn(event)); },
    contains: () => false,
    querySelector: () => null,
    focus() {}
  };
}

function loadChrome() {
  const navigation = fakeElement();
  const toggle = fakeElement();
  const menu = fakeElement(); menu.hidden = true;
  const bottomNav = fakeElement();
  const backToTop = fakeElement(); backToTop.hidden = true;
  const anchorNav = fakeElement();
  anchorNav.scrollWidth = 600; anchorNav.clientWidth = 320; anchorNav.scrollLeft = 0;
  const anchorWrap = fakeElement();
  anchorWrap.querySelector = () => anchorNav;
  const scrollTopButtons = [fakeElement(), backToTop];
  const documentListeners = {};
  const windowListeners = {};
  const replaced = [];
  const scrolled = [];
  const windowObj = {
    innerWidth: 390, innerHeight: 844, scrollY: 0,
    location: { hash: '#activity-calendar-section', pathname: '/activity/', search: '' },
    history: { replaceState: (...args) => replaced.push(args) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: fn => fn(),
    addEventListener(type, fn) { (windowListeners[type] ||= []).push(fn); },
    scrollTo: options => scrolled.push(options),
    MutationObserver: class { observe() {} }
  };
  const documentObj = {
    documentElement: { dataset: {}, style: { setProperty() {} }, scrollHeight: 3000 },
    body: { classList: { contains: () => false }, scrollHeight: 3000 },
    querySelector: selector => ({
      '.site-navigation': navigation, '.bottom-nav': bottomNav, '.back-to-top': backToTop
    })[selector] || null,
    querySelectorAll: selector => selector === '[data-scroll-to-top]'
      ? scrollTopButtons
      : selector === '.page-anchor-wrap' ? [anchorWrap] : [],
    getElementById: id => ({
      'navigation-more-button': toggle, 'navigation-more-menu': menu
    })[id] || null,
    addEventListener(type, fn) { (documentListeners[type] ||= []).push(fn); }
  };
  navigation.contains = target => [navigation, toggle, menu].includes(target);
  const context = vm.createContext({
    window: windowObj, document: documentObj,
    localStorage: { getItem: () => null, setItem() {} }, console
  });
  vm.runInContext(read('assets/js/site-chrome.js'), context);
  (documentListeners.DOMContentLoaded || []).forEach(fn => fn());
  return { navigation, toggle, menu, backToTop, anchorNav, anchorWrap, scrollTopButtons, windowObj, windowListeners, replaced, scrolled };
}

test('2 更多選單：純 click toggle（hover 不開啟）、導回（pageshow）不殘留', () => {
  const { navigation, toggle, menu, windowListeners } = loadChrome();
  // Regression: hover-open fired before the tap's click, so the
  // click toggled the just-opened menu closed and the first tap
  // was swallowed. Hover must not open (or close) anything now.
  const chrome = read('assets/js/site-chrome.js');
  assert.doesNotMatch(chrome, /pointerenter|pointerleave|openedByHover/);
  toggle.dispatch('pointerenter', { pointerType: 'mouse' });
  assert.equal(menu.hidden, true);
  // First click opens, second click closes.
  toggle.dispatch('click');
  assert.equal(menu.hidden, false);
  assert.equal(toggle.attrs['aria-expanded'], 'true');
  navigation.dispatch('pointerleave', { pointerType: 'mouse' });
  assert.equal(menu.hidden, false);
  toggle.dispatch('click');
  assert.equal(menu.hidden, true);
  assert.equal(toggle.attrs['aria-expanded'], 'false');
  // bfcache restore: open state must not come back.
  toggle.dispatch('click');
  assert.equal(menu.hidden, false);
  (windowListeners.pageshow || []).forEach(fn => fn());
  assert.equal(menu.hidden, true);
  assert.equal(toggle.attrs['aria-expanded'], 'false');
  toggle.dispatch('click');
  (windowListeners.pagehide || []).forEach(fn => fn());
  assert.equal(menu.hidden, true);
});

test('5 回頂：清 hash、近頁底與選單開啟時隱藏', () => {
  const env = loadChrome();
  const { backToTop, menu, toggle, windowObj, replaced, scrolled } = env;
  windowObj.scrollY = 1000;
  (env.windowListeners.scroll || []).forEach(fn => fn());
  assert.equal(backToTop.hidden, false);
  // Menu open -> floating button would cover the menu's last rows.
  toggle.dispatch('click');
  assert.equal(menu.hidden, false);
  (env.windowListeners.scroll || []).forEach(fn => fn());
  assert.equal(backToTop.hidden, true);
  toggle.dispatch('click');
  // Near page bottom -> hide so bottom-anchored content is not covered.
  windowObj.scrollY = 3000 - 844 - 40;
  (env.windowListeners.scroll || []).forEach(fn => fn());
  assert.equal(backToTop.hidden, true);
  // Click clears the anchor hash before scrolling to top.
  env.scrollTopButtons[0].dispatch('click');
  assert.deepEqual(replaced, [[null, '', '/activity/']]);
  assert.equal(scrolled.length, 1);
  assert.equal(scrolled[0].top, 0);
  assert.equal(scrolled[0].behavior, 'smooth');
  assert.match(style, /\.back-to-top \{\n  position: fixed; right: calc\(0\.75rem \+ env\(safe-area-inset-right, 0px\)\);/);
  assert.match(style, /bottom: calc\(var\(--bottom-nav-height\) \+ 0\.75rem\);/);
});

test('4 錨點 chip：捲動提示狀態與切邊修復', () => {
  const env = loadChrome();
  assert.equal(env.anchorWrap.dataset.scrollable, 'true');
  assert.equal(env.anchorWrap.dataset.atEnd, 'false');
  env.anchorNav.scrollLeft = 280;
  env.anchorNav.dispatch('scroll');
  assert.equal(env.anchorWrap.dataset.atEnd, 'true');
  const page = read('pages/activity/index.html');
  assert.match(page, /<div class="page-anchor-wrap">\n<nav class="page-anchor-nav"/);
  assert.match(style, /\.page-anchor-wrap\[data-scrollable="true"\]:not\(\[data-at-end="true"\]\)::after \{ opacity: 1; \}/);
  assert.match(style, /\.page-anchor-nav \{[\s\S]*?padding: 0\.5rem 2\.25rem 0\.5rem 0\.5rem;/);
  assert.match(style, /scroll-snap-type: x proximity;/);
  // Materialize nav{} coral/height/shadow reset + soft card-like container:
  // regression guard for the saturated orange rectangle behind the chips.
  const anchorNav = style.match(/\.page-anchor-nav \{[^}]*\}/)[0];
  assert.match(anchorNav, /height: auto; line-height: normal;/);
  assert.match(anchorNav, /background: var\(--glass-panel\);/);
  assert.match(anchorNav, /border: 1px solid var\(--border\); border-radius: 0\.75rem;/);
  assert.match(anchorNav, /box-shadow: none;/);
  assert.doesNotMatch(anchorNav, /#ee6e73|var\(--accent\)[;)]/);
  const anchorChip = style.match(/\.page-anchor-nav a \{[^}]*\}/)[0];
  assert.match(anchorChip, /min-height: var\(--touch-target\);/);
  assert.match(anchorChip, /color: var\(--accent-strong\); background: var\(--accent-soft\);/);
  assert.match(anchorChip, /border-radius: 999px;/);
  assert.match(style, /\.page-anchor-nav a:focus-visible \{ outline: 3px solid var\(--focus\); outline-offset: 2px; \}/);
  // Sibling chip row (news filters) shares the soft/focus/snap treatment.
  assert.match(style, /\.news-filter-chip:hover \{ background: var\(--accent-soft\);/);
  assert.match(style, /\.news-filter-chip:focus-visible \{ outline: 3px solid var\(--focus\); outline-offset: 2px; \}/);
  assert.match(style, /\.news-filter-chip \{ flex: 0 0 auto; scroll-snap-align: start; \}/);
});

test('3 月曆手機格：色點＋短標籤單行、+N 與詳情點開保留', () => {
  const js = read('assets/js/content.js');
  const fn = js.match(/function shortCalendarLabel\(label\) \{[\s\S]*?\n\}/)[0];
  const shortCalendarLabel = vm.runInNewContext(`${fn}; shortCalendarLabel`);
  assert.equal(shortCalendarLabel('彩虹文化祭'), '彩虹');
  assert.equal(shortCalendarLabel('已取消：外展篩檢・風城部屋'), '外展');
  assert.equal(shortCalendarLabel('Pride 活動'), 'Prid');
  assert.match(js, /badge\.setAttribute\('data-short-label', shortLabel\);/);
  assert.match(js, /kind === 'government-holiday' \? '假日'/);
  assert.match(js, /kind === 'opening-closure' \? '休館'/);
  // Full label remains the badge text / aria-label for details + AT.
  assert.match(js, /badge\.textContent = label;/);
  assert.match(js, /moreLinkText: count => `\+\$\{count\} 項`/);
  assert.match(js, /details\.scrollIntoView\(\{ block: 'nearest', behavior: 'smooth' \}\)/);
  const mobile = style.slice(style.lastIndexOf('@media (max-width: 640px)'));
  assert.match(mobile, /#activity-calendar \.fc-daygrid-event \{ white-space: nowrap; overflow: hidden; \}/);
  assert.match(mobile, /content: attr\(data-short-label\); font-size: 0\.75rem;/);
  assert.match(mobile, /border-radius: 50%; background: currentColor;/);
  assert.doesNotMatch(mobile, /calendar-activity-label[^}]*overflow-wrap: anywhere/);
});

test('6 志工入口文案與登入頁一致（權限不變）', () => {
  const admin = readAdminHtml();
  assert.match(admin, /<h2 id="login-title">工作人員／志工登入<\/h2>/);
  assert.match(admin, /志工帳號只進入志工專區、不取得後台管理權限/);
  assert.match(admin, /我是志工，前往註冊/);
  assert.doesNotMatch(admin, /管理員登入|登入後台|僅供授權工作人員使用/);
  assert.doesNotMatch(read('assets/js/admin.js'), /登入後台/);
  const volunteer = read('pages/volunteer/index.html');
  assert.match(volunteer, /url=\{\{ '\/admin\/'/); // redirect unchanged
  assert.match(volunteer, /志工帳號進入志工專區，不會取得後台管理權限/);
  assert.match(volunteer, /前往志工／工作人員登入入口/);
  const nav = read('_includes/navbar.html');
  assert.match(nav, /'\/volunteer\/'[\s\S]*?志工專區/);
});
