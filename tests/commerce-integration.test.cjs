const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const model = require('../assets/js/commerce-model.js');
const { readAdminHtml } = require('./admin-html.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const sql = read('supabase/migrations/202612190001_commerce_settings.sql');

test('unverified donation details never become public', () => {
  const settings = { account_number: '1234-5678', account_name: '基金會', bank_name: '銀行', donation_public: true };
  assert.equal(model.normalizeSettings(settings).donation_public, false);
  assert.equal(model.publicDonation(settings), null);
  const verified = { ...settings, donation_verified_at: '2026-12-19T00:00:00Z' };
  assert.equal(model.publicDonation(verified).account_number, '1234-5678');
  // Unverifying forces the switch off again.
  assert.equal(model.publicDonation({ ...verified, donation_verified_at: null, donation_verified: false }), null);
});

test('charity section needs verification and an ordering method', () => {
  assert.equal(model.publicCharity({ charity_public: true, onsite_note: '現場購買' }, []), null);
  const pub = model.publicCharity(
    { charity_public: true, charity_verified: true, onsite_note: '現場購買' }, []);
  assert.equal(pub.onsite_note, '現場購買');
  assert.ok(model.validateSettings({ charity_public: true, charity_verified: true }).length > 0);
});

test('validation rejects non-https links and malformed codes', () => {
  assert.ok(model.validateSettings({ donation_url: 'http://example.org' }).length > 0);
  assert.ok(model.validateSettings({ order_form_url: 'javascript:alert(1)' }).length > 0);
  assert.ok(model.validateSettings({ love_code: '12a' }).length > 0);
  assert.ok(model.validateSettings({ bank_code: '06' }).length > 0);
  assert.deepEqual(model.validateSettings({
    love_code: '121', donation_url: 'https://example.org/donate',
    donation_verified: true, donation_public: true
  }), []);
});

test('only enabled, sellable, explicitly public items are listed', () => {
  const items = [
    { id: 'a', label: '刺繡貼', price: 100, sellable: true, public_visible: true, public_sort_order: 2 },
    { id: 'b', label: '試劑', price: 0, sellable: false, public_visible: true },
    { id: 'c', label: '貼紙', price: 50, sellable: true, public_visible: false },
    { id: 'd', label: '萬年曆', price: 200, sellable: true, public_visible: true, enabled: false },
    { id: 'e', label: 'T shirt', price: 350, sellable: true, public_visible: true, public_sort_order: 1, public_image_url: 'http://x.example/a.png' }
  ];
  const visible = model.visibleItems(items);
  assert.deepEqual(visible.map(item => item.id), ['e', 'a']);
  assert.equal(visible[0].image_url, null); // non-https image dropped
});

test('migration defaults closed, forbids public-but-unverified, no anon table grant', () => {
  assert.match(sql, /donation_public boolean not null default false/);
  assert.match(sql, /charity_public boolean not null default false/);
  assert.match(sql, /check \(not donation_public or donation_verified_at is not null\)/);
  assert.match(sql, /check \(not charity_public or charity_verified_at is not null\)/);
  assert.match(sql, /public_visible boolean not null default false/);
  assert.match(sql, /revoke all on public\.commerce_settings from public, anon/);
  assert.doesNotMatch(sql, /grant[^;]*on public\.commerce_settings to anon/);
  assert.match(sql, /grant execute on function public\.get_public_commerce\(\) to anon, authenticated/);
  assert.match(sql, /security definer[\s\S]*set search_path = pg_catalog/);
  assert.match(sql, /item\.enabled and item\.sellable and item\.public_visible/);
  // Legacy account details are not seeded.
  assert.doesNotMatch(sql, /insert into public\.commerce_settings \(id, [^)]*account/);
});

test('admin shell exposes the commerce subtab and loads model first', () => {
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('commerce-model.js') < layout.indexOf('admin-commerce.js'));
  assert.match(layout, /admin-commerce\.css/);
  const page = readAdminHtml();
  assert.match(page, /id="admin-subtab-commerce"[^>]*aria-controls="admin-panel-commerce"/);
  assert.match(page, /id="admin-panel-commerce"/);
  assert.match(read('assets/js/admin.js'), /\['admin-subtab-commerce', isApproved && hasConsent/);
  const structure = read('assets/js/admin-structure.js');
  assert.match(structure, /'center', 'commerce'/);
  assert.match(structure, /commerce: \{ group: 'finance', sub: 'commerce' \}/);
});

test('public page hardcodes no account and renders only via the RPC', () => {
  const page = read('pages/support/index.html');
  assert.match(page, /id="commerce-donation"/);
  assert.match(page, /id="commerce-charity"/);
  const js = read('assets/js/public-commerce.js');
  assert.match(js, /rpc\('get_public_commerce'\)/);
  for (const source of [page, js, read('assets/js/admin-commerce.js')]) {
    assert.doesNotMatch(source, /\d{4}-\d{3}-\d{6}/); // no bank-account-shaped literal
  }
  const layout = read('_layouts/default.html');
  assert.match(layout, /page\.url == '\/support\/'[\s\S]*public-commerce\.js/);
});

test('public commerce images reserve a stable 4:3 frame without cropping', () => {
  const css = read('assets/css/commerce.css');
  assert.match(css, /\\.commerce-image\\s*\\{[^}]*aspect-ratio:\\s*4\\s*\\/\\s*3/s);
  assert.match(css, /\\.commerce-image\\s*\\{[^}]*object-fit:\\s*contain/s);
  assert.match(css, /\\.commerce-image\\s*\\{[^}]*background:\\s*var\\(--surface-muted\\)/s);
});

test('commerce CSS uses tokens only (no hard-coded colors)', () => {
  for (const file of ['assets/css/admin-commerce.css', 'assets/css/commerce.css']) {
    assert.doesNotMatch(read(file), /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  }
  assert.match(read('assets/css/admin-commerce.css'), /var\(--surface\)/);
  assert.match(read('assets/css/admin-commerce.css'), /@media \(min-width: 720px\)/);
});
