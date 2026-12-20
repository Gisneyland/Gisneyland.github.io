const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const search = require('../assets/js/admin-global-search.js');
const batch = require('../assets/js/admin-batch.js');
const views = require('../assets/js/admin-saved-views.js');
const { readAdminHtml } = require('./admin-html.cjs');
const read = path => fs.readFileSync(path, 'utf8');

const approved = permissions => ({
  user_id: 'u1', approval_status: 'approved', privacy_consent_at: '2026-12-19',
  account_role: 'screener', permissions
});
const admin = { ...approved([]), account_role: 'administrator' };
// Mirrors StaffAccess.canAccess (administrator passes listed keys).
const canAccess = (profile, permission) =>
  profile?.approval_status === 'approved' && Boolean(profile.privacy_consent_at)
  && (profile.account_role === 'administrator'
    || (profile.permissions || []).includes(permission));
const sourceKeys = profile => search.allowedSources(profile, canAccess).map(s => s.key);

test('global search sources mirror panel permissions', () => {
  assert.deepEqual(sourceKeys(admin),
    ['content', 'forms', 'submissions', 'volunteers', 'products',
      'categories', 'materials', 'codes', 'accounts']);
  // Content editor: no products, no finance master data.
  assert.deepEqual(sourceKeys(approved(['site_content.manage'])),
    ['content', 'forms', 'submissions', 'volunteers', 'categories', 'materials']);
  // Inventory: products/categories only, plus own volunteer groups.
  assert.deepEqual(sourceKeys(approved(['inventory.manage'])),
    ['volunteers', 'products', 'categories']);
  // Questionnaire-only staff never search drafts, forms or finance.
  assert.deepEqual(sourceKeys(approved(['questionnaire.read'])), ['volunteers']);
  // Unapproved / no consent / signed out: nothing.
  assert.deepEqual(sourceKeys({ ...admin, approval_status: 'pending' }), []);
  assert.deepEqual(sourceKeys({ ...admin, privacy_consent_at: null }), []);
  assert.deepEqual(sourceKeys(null), []);
});

test('global search shortcuts follow the same gates', () => {
  const labels = profile => search.shortcutsFor(profile, canAccess).map(s => s.label);
  assert.ok(labels(admin).includes('稽核紀錄'));
  assert.ok(!labels(approved(['site_content.manage'])).includes('稽核紀錄'));
  assert.ok(!labels(approved(['questionnaire.read'])).includes('新聞與活動'));
  assert.deepEqual(labels(null), []);
});

test('search keyword cannot widen the PostgREST filter', () => {
  assert.equal(search.sanitizeKeyword('a%,b(c)_d*'), 'a b c d');
  assert.equal(search.sanitizeKeyword('  徽章  '), '徽章');
  assert.equal(search.sanitizeKeyword('x'.repeat(100)).length, 60);
});

test('search results never carry personal data', () => {
  const board = {
    groups: [{
      id: 'g1', label: '外展組',
      members: [
        { volunteer_id: 'v1', name: '小明', phone: '0912345678', status: 'active', is_leader: true },
        { volunteer_id: 'v2', name: '小華', phone: '0987654321', status: 'pending', is_leader: false }
      ]
    }]
  };
  const results = search.volunteerResults(board, '小');
  assert.equal(results.length, 2);
  assert.ok(!JSON.stringify(results).includes('0912345678'));
  assert.ok(!JSON.stringify(results).includes('phone'));
  assert.match(results[0].meta, /外展組/);
  // Group-name search finds members without exposing contact fields.
  assert.equal(search.volunteerResults(board, '外展').length, 2);
  assert.equal(search.volunteerResults(board, '不存在').length, 0);

  const submission = search.mappers.submissions(
    { id: 's1', status: 'new', submitted_at: '2026-12-19T00:00:00+08:00',
      answers: { name: '秘密姓名' } },
    '報名表');
  assert.equal(submission.title, '報名表收件');
  assert.ok(!JSON.stringify(submission).includes('秘密姓名'));

  const account = search.mappers.accounts(
    { id: 'a1', label: '銀行帳戶', enabled: true, account_number: '123456789' });
  assert.ok(!JSON.stringify(account).includes('123456789'));
});

test('search ranking puts prefix matches first', () => {
  const ranked = search.rankResults(
    [{ title: '年度徽章義賣' }, { title: '徽章' }, { title: '徽章套組' }], '徽章');
  assert.deepEqual(ranked.map(r => r.title), ['徽章', '徽章套組', '年度徽章義賣']);
});

test('batch selection helpers prune stale rows', () => {
  let selected = new Set();
  selected = batch.toggleId(selected, 1, true);
  selected = batch.toggleId(selected, '2', true);
  selected = batch.toggleId(selected, 1, false);
  assert.deepEqual([...selected], ['2']);
  assert.deepEqual([...batch.pruneSelection(new Set(['1', '2', '3']), [2, '3'])], ['2', '3']);
  assert.match(batch.confirmMessage('批次停用', 5, ['甲', '乙', '丙', '丁']),
    /確定要批次停用「甲、乙、丙」等共 5 筆嗎/);
  assert.match(batch.confirmMessage('批次刪除', 2, []), /選取的 2 筆/);
});

test('saved views sanitize state, names and tampered storage', () => {
  assert.deepEqual(
    views.sanitizeState({ type: 'news', showDisabled: true, nested: { x: 1 },
      list: [1], 'bad key': 'x', long: 'y'.repeat(200), n: Number.NaN }),
    { type: 'news', showDisabled: true, long: 'y'.repeat(120) });
  assert.equal(views.sanitizeName('  本月   未對帳 '), '本月 未對帳');
  assert.deepEqual(views.sanitizeViews('nope'), []);
  assert.deepEqual(
    views.sanitizeViews([{ name: '甲', state: { a: 1 } }, { name: '甲', state: { a: 2 } },
      { name: '', state: {} }, null]),
    [{ name: '甲', state: { a: 1 } }]);
  assert.ok(views.statesEqual({ a: 1, b: 'x' }, { b: 'x', a: 1 }));
  assert.ok(!views.statesEqual({ a: 1 }, { a: 1, b: 2 }));
});

test('saved views are per-user, overwrite same name, and cap count', () => {
  const data = new Map();
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value)
  };
  const mine = views.createStore(storage, 'user-a');
  const theirs = views.createStore(storage, 'user-b');
  assert.equal(mine.save('audit', '財務修改', { table: 'finance_accounts' }).ok, true);
  assert.deepEqual(theirs.list('audit'), []);
  assert.equal(mine.save('audit', '財務修改', { table: 'catalog_items' }).updated, true);
  assert.deepEqual(mine.list('audit'), [{ name: '財務修改', state: { table: 'catalog_items' } }]);
  assert.ok(mine.save('audit', '   ', {}).error);
  for (let i = 0; i < views.MAX_VIEWS; i++) mine.save('content', `檢視${i}`, {});
  assert.ok(mine.save('content', '多一個', {}).error);
  mine.remove('audit', '財務修改');
  assert.deepEqual(mine.list('audit'), []);
  // Corrupt storage reads as empty instead of throwing.
  data.set(views.storageKey('user-a'), '{broken');
  assert.deepEqual(mine.list('content'), []);
});

test('wiring: layout, header entry, panels and token-only CSS', () => {
  const layout = read('_layouts/admin.html');
  for (const asset of ['admin-productivity.css', 'admin-saved-views.js',
    'admin-batch.js', 'admin-global-search.js']) {
    assert.match(layout, new RegExp(asset.replace('.', '\\.')), asset);
  }
  const page = readAdminHtml();
  assert.match(page, /id="global-search-button"[^>]*hidden/);
  assert.match(page, /id="site-content-batch"/);

  const searchJs = read('assets/js/admin-global-search.js');
  assert.match(searchJs, /metaKey \|\| event\.ctrlKey/);
  assert.match(searchJs, /volunteer_board/);
  assert.doesNotMatch(searchJs, /select\('[^']*phone/);
  assert.doesNotMatch(searchJs, /from\('form_submissions'\)\s*\.select\('[^']*answers/);

  // Every batch host goes through the shared confirm/selection module.
  for (const file of ['assets/js/admin-master-list.js', 'assets/js/admin-content.js',
    'assets/js/admin-forms.js', 'assets/js/volunteer-board.js']) {
    assert.match(read(file), /AdminBatch/, file);
  }
  for (const file of ['assets/js/admin-audit.js', 'assets/js/admin-forms.js',
    'assets/js/admin-master-list.js', 'assets/js/admin-saved-views.js']) {
    assert.match(read(file), /AdminSavedViews/, file);
  }
  // Master batch writes are single in() updates (RLS + audit per row).
  assert.match(read('assets/js/admin-resource-center.js'),
    /update\(\{ enabled: true \}\)\.in\(key, ids\)/);
  assert.match(read('assets/js/admin-resource-center.js'), /批次改類別/);

  const css = read('assets/css/admin-productivity.css');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.match(css, /min-height: var\(--touch-target\)/);
  assert.match(css, /@media \(max-width: 640px\)/);
});

test('batch bar clears the mobile bottom nav, desktop unchanged (issue #109)', () => {
  const tokens = read('assets/css/admin-tokens.css');
  const overrides = read('assets/css/admin-overrides.css');
  const css = read('assets/css/admin-productivity.css');
  const mobile = read('assets/css/admin-mobile.css');

  // Desktop: no bottom bar (left rail), so the token defaults to 0 and
  // the batch bar keeps its original --space-2 sticky gap.
  assert.match(tokens, /--admin-bottom-nav-height: 0rem;/);
  assert.match(css,
    /\.batch-bar \{\s+position: sticky;\s+(?:\/\*[\s\S]*?\*\/\s+)?bottom: calc\(var\(--admin-bottom-nav-height, 0rem\) \+ var\(--space-2\)\);/);
  // The old bare offset (hidden under the 68px bottom nav) is gone.
  assert.doesNotMatch(css, /\.batch-bar \{[^}]*bottom: var\(--space-2\);/s);

  // Mobile (<=899.98px, same breakpoint as the fixed bottom nav):
  // nav height = tab 3.6rem + tabs padding 0.35rem x2 + safe-area,
  // so the sticky bar sits fully above it with a --space-2 gap.
  const navBlock = overrides.match(
    /@media \(max-width: 899\.98px\) \{[\s\S]*?--admin-bottom-nav-height: calc\(([\d.]+)rem \+ env\(safe-area-inset-bottom, 0px\)\);/);
  assert.ok(navBlock, 'mobile bottom-nav height token');
  assert.ok(Number(navBlock[1]) >= 4.3,
    `nav height token ${navBlock[1]}rem must cover 3.6rem tab + 0.7rem padding`);
  assert.match(overrides, /\.admin-tab \{\s+flex: 1 1 0;[^}]*min-height: 3\.6rem;/s);
  assert.match(overrides, /\.admin-nav \.admin-tabs \{[^}]*padding-block: 0\.35rem;/s);
  // Collapsed nav (tabs hidden) shrinks the offset instead of floating.
  assert.match(overrides,
    /:has\(\.admin-nav\.is-collapsed\) \{\s+--admin-bottom-nav-height: 0\.4rem;/);

  // POS sticky bar shares the same token (was 3.6rem, still under nav).
  assert.match(mobile,
    /\.pos-bar \{ bottom: calc\(var\(--admin-bottom-nav-height, 0rem\) \+ var\(--space-2\)\);/);
});
