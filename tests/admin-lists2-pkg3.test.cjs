const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAdminHtml } = require('./admin-html.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Issue #109 第二期工作包3：後台其餘列表（總務主檔／志工／庫存
// 批次／人員名冊／差異簽註／現金日結）。

test('resource center loads sections lazily and updates locally', () => {
  const rc = read('assets/js/admin-resource-center.js');
  // 進頁不再一次 12 查詢全撈：區段首次展開才查相依表。
  assert.doesNotMatch(rc, /await Promise\.all\(\[\s*isAdmin \? db\.rpc\('get_center_health'\)/);
  assert.match(rc, /defineSection\('accounts'[^)]*\['accounts', 'codes'\]/);
  assert.match(rc, /defineSection\('products'[^)]*\['categories', 'items', 'lots'\]/);
  assert.match(rc, /el\.addEventListener\('toggle', \(\) => \{ if \(el\.open\) loadSection\(sec\); \}\)/);
  assert.match(rc, /展開載入此區段資料/);
  // 健康卡點按自動展開目標區段。
  assert.match(rc, /openSection\(card\.section\)/);
  assert.match(rc, /AdminRpcCache\.rpc\('get_reconciliation_overview'/);
  assert.match(rc, /if \(result\.error \|\| !Array\.isArray\(result\.data\?\.center_health\)\)/);
  assert.match(rc, /AdminRpcCache\.rpc\('get_center_health'\)/);
  assert.match(rc, /AdminRpcCache\?\.invalidate\('get_reconciliation_overview'\)/);
  assert.match(rc, /function scheduleHealth\(\)[\s\S]*?AdminRpcCache\?\.invalidate\('get_reconciliation_overview'\)/);
  // 新增以 returning row 本機更新快取，不全量重撈。
  assert.match(rc, /\.insert\(\{ \.\.\.result\.payload, \.\.\.extra \}\)\.select\('\*'\)\.single\(\)/);
  assert.match(rc, /const touch = \(\.\.\.ids\)/);
  // 首次開啟與手動重新整理可載入；異動路徑不再整包重載。
  assert.equal(rc.match(/reload\(\)/g).length, 2);
  // 失敗區段可重試且不留錯誤快取。
  assert.match(rc, /重新載入此區段/);
});

test('master lists search filters loaded rows locally', () => {
  const masterList = read('assets/js/admin-master-list.js');
  assert.match(masterList, /type: 'search'/);
  assert.match(masterList, /搜尋\$\{csv\.name\}/);
  assert.match(masterList, /textOf\(row\)\.includes\(needle\)/);
  assert.match(masterList, /沒有符合/);
  assert.match(read('assets/css/admin-resource.css'), /\.rc-master-search\{flex:1 1 10rem/);
});

test('volunteer board caps members and search uses phone-free projection', () => {
  const migration = read('supabase/migrations/202612200001_volunteer_board_paging.sql');
  assert.match(migration, /'member_count'/);
  assert.match(migration, /order by v\.display_name, m\.volunteer_id limit 100/);
  assert.match(migration, /create or replace function public\.volunteer_group_members/);
  assert.match(migration, /volunteer_group_access\(p_group, me\) is null/);
  assert.match(migration, /create or replace function public\.volunteer_search/);
  // 搜尋投影不含電話欄位。
  const searchFn = migration.split('volunteer_search')[1];
  assert.doesNotMatch(searchFn.split('revoke all')[0], /phone/);
  assert.match(migration, /grant execute on function public\.volunteer_board\(\),\s*public\.volunteer_group_members\(uuid, integer, integer, text\),\s*public\.volunteer_search\(text, integer\)\s*to authenticated/);

  const board = read('assets/js/volunteer-board.js');
  assert.match(board, /MEMBER_RENDER_CHUNK = 30/);
  assert.match(board, /volunteer_group_members/);
  assert.match(board, /搜尋成員姓名/);
  assert.match(board, /載入更多成員/);

  const search = read('assets/js/admin-global-search.js');
  assert.match(search, /rpc\('volunteer_search'/);
  assert.match(search, /PGRST202/);
});

test('volunteer search mapper never carries phone', () => {
  const search = require('../assets/js/admin-global-search.js');
  const results = search.volunteerSearchResults([
    { volunteer_id: 'v1', name: '小明', group_id: 'g1', group_label: '外展組', status: 'active', is_leader: true },
    { volunteer_id: 'v2', name: '小華', group_id: 'g1', group_label: '外展組', status: 'pending', is_leader: false }
  ], '小');
  assert.equal(results.length, 2);
  assert.match(results[0].meta, /外展組 · 組員 · 組長/);
  assert.match(results[1].meta, /待審核/);
  assert.ok(!JSON.stringify(results).includes('phone'));
});

test('kit inventory loads only active lots, history pages separately', () => {
  const inv = read('assets/js/admin-kit-inventory.js');
  assert.match(inv, /\.gt\('available', 0\)/);
  assert.match(inv, /已用完批次（歷史）/);
  assert.match(inv, /\.eq\('available', 0\)\.order\('id', \{ ascending: false \}\)\s*\.range\(historyOffset, historyOffset \+ historyLotPageSize - 1\)/);
  assert.match(inv, /載入更多已用完批次/);
  // 異動頁缺標籤時只按 lot_id 補撈。
  assert.match(inv, /\.in\('id', missing\)/);
  assert.match(inv, /庫存批次（有效）/);
});

test('staff roster pages with range and exact count', async () => {
  const calls = [];
  const builder = table => {
    const chain = { table, steps: [] };
    const proxy = new Proxy(chain, {
      get(target, name) {
        if (name === 'then') {
          return resolve => resolve({ data: [], error: null, count: 123 });
        }
        return (...args) => { target.steps.push([name, ...args]); return proxy; };
      }
    });
    calls.push(chain);
    return proxy;
  };
  const window = { questionnaireSupabase: { from: builder } };
  vm.runInNewContext(read('assets/js/supabase-data.js'), { window });
  const { count } = await window.SiteData.profiles.listRosterPage(50, 50);
  assert.equal(count, 123);
  assert.deepEqual(calls[0].steps.at(-1), ['range', 50, 99]);
  assert.match(JSON.stringify(calls[0].steps[0]), /"count":"exact"/);

  const staff = read('assets/js/admin-staff.js');
  assert.match(staff, /listRosterPage\(offset, rosterPageSize\)/);
  assert.match(staff, /載入更多工作人員/);
  assert.match(readAdminHtml(), /id="staff-list-more"/);
});

test('reconciliation resolution updates locally without refetching items', () => {
  const recon = read('assets/js/admin-reconciliation.js');
  assert.match(recon, /function applyResolution\(item, resolved, note, remove = false\)/);
  assert.match(recon, /applyResolution\(item, resolved, note\.trim\(\)\); refreshOverview\(\)/);
  assert.match(recon, /applyResolution\(item, true, '', true\); refreshOverview\(\)/);
  const itemsSection = recon.split('function reportSection')[0];
  assert.doesNotMatch(itemsSection, /if \(done\) \{ load\(\); refreshOverview\(\); \}/);
});

test('cash ledger renders the day in chunks', () => {
  const cash = read('assets/js/admin-cash-ledger.js');
  assert.match(cash, /const renderChunk = 100/);
  assert.match(cash, /function renderDayRows\(\)/);
  assert.match(cash, /顯示更多現金紀錄/);
  assert.match(cash, /dayRows = rows;\s*dayShown = 0;\s*renderDayRows\(\)/);
});
