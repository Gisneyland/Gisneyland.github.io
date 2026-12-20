const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const audit = require('../assets/js/admin-audit.js');
const { readAdminHtml } = require('./admin-html.cjs');
const read = path => fs.readFileSync(path, 'utf8');
const migration = read('supabase/migrations/202612190003_audit_log.sql');

test('audit labels cover every audited table and action', () => {
  for (const table of [
    'finance_accounts', 'accounting_codes', 'catalog_items', 'resource_categories',
    'activity_materials', 'payment_methods', 'commerce_settings',
    'reconciliation_rules', 'admin_profiles', 'volunteer_profiles',
    'cash_ledger_receipts', 'pos_sales', 'pos_shifts', 'screening_payment_orders',
    'screening_reconciliation_closes', 'site_content', 'forms'
  ]) {
    assert.notEqual(audit.tableLabel(table), table, table);
    assert.ok(migration.includes(`'${table}'`), `migration audits ${table}`);
  }
  assert.equal(audit.actionLabel('insert'), '新增');
  assert.equal(audit.actionLabel('update'), '修改');
  assert.equal(audit.actionLabel('delete'), '刪除');
});

test('audit value formatting is human-readable and permission-aware', () => {
  assert.equal(audit.formatValue('enabled', true), '啟用');
  assert.equal(audit.formatValue('enabled', false), '停用');
  assert.equal(audit.formatValue('price', 1500), '1,500');
  assert.equal(audit.formatValue('accounting_code', null), '（空）');
  assert.equal(audit.formatValue('account_role', 'administrator'), '管理員');
  assert.equal(audit.formatValue('permissions', ['staff.manage', 'inventory.manage'],
    { 'staff.manage': '人員管理' }), '人員管理、inventory.manage');
  assert.equal(audit.formatValue('permissions', []), '（無）');
  assert.equal(
    audit.describeChange('price', { old: 100, new: 150 }, 'update'),
    '義賣價：100 → 150');
  assert.equal(
    audit.describeChange('label', { old: null, new: '現金' }, 'insert'),
    '名稱：現金');
  assert.equal(
    audit.describeChange('label', { old: '現金', new: null }, 'delete'),
    '名稱：現金（刪除前）');
});

test('audit keyword cannot widen the PostgREST filter', () => {
  assert.equal(audit.sanitizeKeyword('a%,b(c)_d*'), 'a b c d');
  const calls = [];
  const fake = {
    eq: (...args) => { calls.push(['eq', ...args]); return fake; },
    or: (...args) => { calls.push(['or', ...args]); return fake; },
    gte: (...args) => { calls.push(['gte', ...args]); return fake; },
    lt: (...args) => { calls.push(['lt', ...args]); return fake; }
  };
  audit.applyFilters(fake, {
    table: 'catalog_items', action: 'update', keyword: '徽章,x',
    from: '2026-12-01', to: '2027-01-01'
  });
  assert.deepEqual(calls, [
    ['eq', 'table_name', 'catalog_items'],
    ['eq', 'action', 'update'],
    ['or', 'record_label.ilike.%徽章 x%,actor_label.ilike.%徽章 x%'],
    ['gte', 'created_at', '2026-12-01T00:00:00+08:00'],
    ['lt', 'created_at', '2027-01-01T00:00:00+08:00']
  ]);
});

test('migration: RLS is administrator-read-only and writes are trigger-only', () => {
  assert.match(migration, /alter table public\.audit_log enable row level security/);
  assert.match(migration,
    /revoke all on table public\.audit_log from public, anon, authenticated, service_role/);
  assert.match(migration, /grant select on table public\.audit_log to authenticated/);
  assert.doesNotMatch(migration, /grant (insert|update|delete)/);
  assert.match(migration, /create policy audit_log_administrator_read[\s\S]*?is_center_administrator\(\)/);
  assert.match(migration, /security definer/);
  assert.match(migration, /revoke all on function public\.audit_row_change\(\) from public, anon, authenticated/);
  assert.match(migration, /after insert or update or delete/);
});

test('migration: personal data and free text are never audited, account masked', () => {
  const auditedLists = [...migration.matchAll(/audited_fields := array\[([^\]]*)\]/g)]
    .map(match => match[1]).join(' ');
  for (const forbidden of [
    'email', 'phone', 'full_name', 'screener_number', 'body', 'summary',
    'transaction_id', 'checkout_url', 'response_id', 'account_display',
    'payment_url', 'void_reason', 'snapshot', 'note', 'fields', 'url',
    'attributes', 'public_description', 'donation_note', 'onsite_note'
  ]) {
    assert.ok(!auditedLists.includes(`'${forbidden}'`), `must not audit ${forbidden}`);
  }
  assert.match(migration, /masked_fields := array\['account_number'\]/);
  assert.match(migration, /right\(regexp_replace/);
  // No-op updates (updated_at/body/phone only) write no row.
  assert.match(migration, /if change_set = '\{\}'::jsonb then/);
});

test('wiring: settings subtab, layout assets, timeline buttons', () => {
  const html = readAdminHtml();
  assert.match(html, /id="admin-subtab-settings-audit"[^>]*aria-controls="settings-group-audit"/);
  assert.match(html, /id="settings-group-audit" class="settings-group" role="tabpanel"/);
  assert.match(html, /id="audit-log" class="admin-panel"[^>]*hidden/);
  const layout = read('_layouts/admin.html');
  assert.match(layout, /admin-audit\.css/);
  assert.match(layout, /admin-audit\.js/);
  assert.match(read('assets/js/admin-structure.js'),
    /subs: \['account', 'screening', 'integration', 'payment', 'staff', 'audit'\]/);
  const resource = read('assets/js/admin-resource-center.js');
  assert.match(resource, /AdminAudit\.historyButton\(table, row\[key\]/);
  assert.match(resource, /editAccount, true\)/);
  assert.match(resource, /editItem, isAdmin\)/);
  assert.match(read('assets/js/admin-staff.js'),
    /account_role === 'administrator' && window\.AdminAudit/);
  const css = read('assets/css/admin-audit.css');
  assert.match(css, /min-height: var\(--touch-target\)/);
  assert.match(css, /var\(--surface\)/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  const js = read('assets/js/admin-audit.js');
  assert.doesNotMatch(js, /innerHTML/);
  assert.match(js, /account_role === 'administrator'/);
});
