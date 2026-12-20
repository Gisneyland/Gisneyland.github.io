const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { readAdminHtml } = require('./admin-html.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const html = readAdminHtml();

test('phase2: nav grouped and renamed, ids and permission hooks unchanged', () => {
  const tabs = [...html.matchAll(/<button id="(admin-tab-[\w-]+)" class="admin-tab" data-nav-group="([^"]+)"[^>]*aria-label="([^"]+)"[^>]*>\s*<span[^>]*>[^<]*<\/span>\s*<span class="admin-tab-label">(?:<span class="admin-tab-label-full">)?([^<]*)/g)]
    .map(m => ({ id: m[1], group: m[2], aria: m[3], label: m[4] }));
  // Structure phase 1 merged finance/volunteer into single entries
  // with subtabs (see admin-structure-panels.test.cjs).
  assert.equal(tabs.length, 8);
  assert.deepEqual(tabs.map(t => [t.group, t.label]), [
    ['篩檢業務', '篩檢分析'], ['篩檢業務', '試劑庫存'], ['篩檢業務', '簽到與文件'],
    ['內容活動', '新聞與活動'], ['內容活動', '表單管理'],
    ['財務總務', '財務總務'],
    ['人員志工', '志工'],
    ['系統設定', '設定']
  ]);
  tabs.forEach(tab => assert.equal(tab.aria, tab.label));
  // Panel ids stay put so permission logic and deep links keep working.
  for (const id of ['questionnaire', 'content', 'payments', 'inventory', 'attendance',
    'pos', 'volunteers', 'my-volunteer', 'reconciliation', 'center', 'settings']) {
    assert.match(html, new RegExp(`id="admin-panel-${id}"`));
  }
  assert.doesNotMatch(html, /收款與對帳|admin-tab-label">對帳<|admin-tab-label">收銀<|admin-tab-label">總務</);
});

test('phase2: every panel has a title matching its nav label plus a description', () => {
  for (const title of ['篩檢分析', '新聞與活動', '現金與付款紀錄', '設定']) {
    assert.match(html, new RegExp(`<h2[^>]*>${title}</h2>\\s*<p class="admin-panel-description">`));
  }
  const jsTitles = {
    'assets/js/admin-kit-inventory.js': '試劑庫存',
    'assets/js/admin-attendance.js': '簽到與文件',
    'assets/js/admin-pos.js': '義賣收銀',
    'assets/js/admin-reconciliation.js': '差異與月結',
    'assets/js/admin-resource-center.js': '總務主檔',
    'assets/js/admin-volunteers.js': '志工管理',
    'assets/js/volunteer-portal.js': '我的志工'
  };
  for (const [file, title] of Object.entries(jsTitles)) {
    assert.match(read(file), new RegExp(`panelHeader\\(\\{\\s*title: '${title}',\\s*(id: '[^']+',\\s*)?description:`), file);
  }
});

test('phase2: AdminUI components behave (header, empty state, banner, errorText)', () => {
  const make = tag => ({
    tag, children: [], textContent: '', className: '', attributes: {}, listeners: {},
    append(...kids) { this.children.push(...kids); },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, fn) { this.listeners[name] = fn; }
  });
  const window = {};
  vm.runInNewContext(read('assets/js/admin-ui.js'), { window, document: { createElement: make } });
  const { AdminUI } = window;
  const header = AdminUI.panelHeader({ title: '差異與月結', description: '說明' });
  assert.equal(header.children[0].children[0].textContent, '差異與月結');
  assert.equal(header.children[0].children[1].textContent, '說明');
  let clicked = false;
  const empty = AdminUI.emptyState({ message: '尚無資料', actionLabel: '新增', onAction: () => { clicked = true; } });
  const cta = empty.children.at(-1).children[0];
  assert.equal(cta.textContent, '新增');
  cta.listeners.click();
  assert.equal(clicked, true);
  const banner = AdminUI.statusBanner('失敗', 'error');
  assert.equal(banner.attributes.role, 'alert');
  assert.match(banner.className, /is-error/);
  assert.equal(AdminUI.errorText({ code: '42501' }), '沒有權限執行此操作。');
  assert.equal(AdminUI.errorText({ code: '23505' }, { '23505': '已有進行中的班次' }), '已有進行中的班次');
  assert.equal(AdminUI.errorText({ code: 'XX', message: 'boom' }), '操作未成功，請稍後再試。（代碼 XX）');
});

test('phase2: flow shortcuts (dual create, publish/draft, summary,盤點， invite copy)', () => {
  assert.match(html, /id="new-site-content-button"[^>]*>[\s\S]*?新增新聞/);
  assert.match(html, /id="new-site-event-button"[^>]*>[\s\S]*?新增活動/);
  assert.match(html, /id="save-site-content-publish"[^>]*type="submit"[\s\S]*?儲存並上架/);
  assert.match(html, /id="save-site-content-draft"[^>]*type="submit"[\s\S]*?存草稿/);
  assert.match(html, /摘要（選填，留空自動帶入內文開頭）/);
  const content = read('assets/js/admin-content.js');
  assert.match(content, /openContentForm\('', 'news'\)/);
  assert.match(content, /openContentForm\('', 'event'\)/);
  assert.match(content, /summary: summaryInput\.value\.trim\(\) \|\| autoSummary\(\)/);
  assert.match(content, /submitterId === 'save-site-content-draft'/);
  assert.match(read('assets/js/admin-kit-inventory.js'),
    /openPanel\('admin-tab-reconciliation', 'reconciliation-counts'\)/);
  assert.match(read('assets/js/admin-reconciliation.js'), /id: 'reconciliation-counts'/);
  const board = read('assets/js/volunteer-board.js');
  assert.match(board, /複製邀請說明/);
  assert.match(board, /待加入：已邀請/);
  // Phase 4: the system emails the invite; copyable text is the fallback.
  assert.match(board, /系統寄出邀請信/);
  assert.doesNotMatch(board, /系統不會寄信/);
});

test('phase2: reconciliation sign-off uses ConfirmDialog, not prompt', () => {
  const recon = read('assets/js/admin-reconciliation.js');
  assert.doesNotMatch(recon, /\.prompt\(/);
  assert.match(recon, /AdminUI\.confirmDialog\(\{/);
  assert.match(recon, /chips: resolved/);
  assert.match(recon, /AdminUI\.errorText\(error/);
  assert.match(recon, /AdminUI\.emptyState\(\{/);
});

test('phase2: attendance upcoming-first dropdown and in-place QR', () => {
  const js = read('assets/js/admin-attendance.js');
  assert.match(js, /Upcoming events first/);
  assert.match(js, /（已結束）/);
  assert.match(js, /簽到入口已建立／更新，QR Code 在下方/);
  assert.match(js, /複製簽到連結/);
  assert.match(js, /AdminUI\.emptyState\(\{/);
});

test('phase2: inventory doc exists and is excluded from Jekyll publish', () => {
  const doc = read('docs/admin-inventory.md');
  for (const word of ['現金與付款紀錄', '差異與月結', '總務主檔', '第 3 期']) {
    assert.match(doc, new RegExp(word));
  }
  assert.match(read('_config.yml'), /exclude:[\s\S]*- docs\//);
});
