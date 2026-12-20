const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const model = require('../assets/js/reconciliation-model.js');
const { readAdminHtml } = require('./admin-html.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const sql = read('supabase/migrations/202612130001_reconciliation_layer.sql');
const ui = read('assets/js/admin-reconciliation.js');

test('shortage appears when unrecorded uses exceed available stock', () => {
  assert.equal(model.kitStatus({ available: 3, pending_use: 4 }).shortage, true);
  assert.deepEqual({ ...model.kitStatus({ available: 5, pending_use: 2 }) }, { pending: 2, available: 5, shortage: false, remaining: 3 });
});

test('months follow Taipei time and only completed months can be closed', () => {
  assert.equal(model.latestCompletedMonth(Date.parse('2027-01-15T00:00:00Z')), '2026-12-01');
  assert.equal(model.latestCompletedMonth(Date.parse('2026-12-31T17:00:00Z')), '2026-12-01');
  assert.equal(model.latestCompletedMonth(Date.parse('2026-12-31T15:59:00Z')), '2026-11-01');
  assert.equal(model.monthStart('2026-12'), '2026-12-01');
  assert.equal(model.monthStart('2026-13'), null);
  assert.equal(model.isCompleted('2026-11-01', Date.parse('2026-12-12T00:00:00Z')), true);
  assert.equal(model.isCompleted('2026-12-01', Date.parse('2026-12-12T00:00:00Z')), false);
});

test('stock count state flags never, variance and stale counts', () => {
  const now = Date.parse('2026-12-12T00:00:00Z');
  assert.equal(model.countState({ counted_at: null }, now), 'never');
  assert.equal(model.countState({ counted_at: '2026-12-10T00:00:00Z', variance: -2 }, now), 'variance');
  assert.equal(model.countState({ counted_at: '2026-10-01T00:00:00Z', variance: 0 }, now), 'stale');
  assert.equal(model.countState({ counted_at: '2026-12-10T00:00:00Z', variance: 0 }, now), 'ok');
});

test('report lines include open items and never questionnaire content', () => {
  const report = {
    month: '2026-11-01', screenings: { hiv: { positive: 1, negative: 9 }, syphilis: { positive: 0, negative: 4 } },
    stock: [{ kit: 'hiv_1_month', received: 20, used: 10, waste: 0, correction: -1, available: 9 }],
    line_pay: { confirmed_orders: 3, confirmed_amount: 300, refunded_amount: 0 }, cash: { received: 500, refunded: 100 },
    open_items: { stock_unrecorded: 2 }, resolved_items: 1, stock_counts: { lots_with_stock: 2, counted_in_month: 1, unresolved_variances: 1 }
  };
  const text = model.reportLines(report).join('\n');
  assert.match(text, /淨額 NT\$400/);
  assert.match(text, /已有判讀但未登記庫存領用 2/);
  assert.equal(model.openTotal(report), 3);
  assert.doesNotMatch(text, /問卷 #/);
});

test('printing a report copies only the aggregate report to a separate document', async () => {
  const element = tag => ({
    tag, children: [], events: {},
    append(...children) { this.children.push(...children); },
    prepend(...children) { this.children.unshift(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, fn) { this.events[name] = fn; },
    setAttribute() {},
    cloneNode() { const clone = element(this.tag); clone.children = this.children.map(child => ({ textContent: child.textContent })); return clone; }
  });
  const panel = element('section');
  const document = Object.assign(element('document'), { createElement: element, getElementById: () => panel });
  const printedBody = element('body');
  let printed = false;
  const db = {
    auth: { onAuthStateChange() {} },
    rpc(name) {
      const data = name === 'list_reconciliation_items' ? { items: [], total: 0 }
        : name === 'get_reconciliation_overview' ? {}
          : name === 'get_reconciliation_report' ? {
            month: '2026-11-01', screenings: {}, stock: [], line_pay: {}, cash: {}, open_items: {}, stock_counts: {}
          } : [];
      return Promise.resolve({ data });
    }
  };
  const window = {
    questionnaireSupabase: db, ReconciliationModel: model, StaffAccess: { canAccess: () => false },
    open: () => ({ document: { body: printedBody }, focus() {}, print() { printed = true; } })
  };
  vm.runInNewContext(read('assets/js/admin-ui.js'), { document, window });
  vm.runInNewContext(ui, { document, window });
  document.events.DOMContentLoaded();
  document.events['staff-profile-ready']({ detail: {
    approval_status: 'approved', privacy_consent_at: 'yes', account_role: 'administrator'
  } });
  const report = panel.children.find(section => section.children[0].textContent === '去識別化月報與月結');
  await report.children.find(child => child.textContent === '產生月報').events.click();
  report.children.find(child => child.textContent === '列印').events.click();
  assert.equal(printed, true);
  assert.equal(printedBody.children.length, 1);
  assert.equal(printedBody.children[0].tag, 'ul');
  assert.ok(printedBody.children[0].children.length > 0);
  assert.equal(printedBody.children[0].children.some(child => /問卷 #|收據/.test(child.textContent)), false);
});

test('reconciliation SQL exposes only definer functions with locked-down grants', () => {
  const functions = [...sql.matchAll(/create or replace function public\.(\w+)\(/g)].map(match => match[1]);
  assert.ok(functions.length >= 14);
  const exposed = ['get_reconciliation_report', 'get_reconciliation_overview', 'list_reconciliation_items',
    'set_reconciliation_resolution', 'suggest_cash_receipt_matches', 'close_reconciliation_month',
    'record_screening_stock_count', 'list_stock_count_status'];
  const grant = sql.slice(sql.lastIndexOf('grant execute on function'));
  for (const name of functions) {
    assert.match(sql.slice(sql.indexOf('revoke all on function')), new RegExp(`public\\.${name}\\(`), `${name} is revoked`);
    assert.equal(new RegExp(`public\\.${name}\\(`).test(grant), exposed.includes(name), `${name} grant scope`);
  }
  for (const table of ['screening_reconciliation_notes', 'screening_stock_counts', 'screening_reconciliation_closes']) {
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
    assert.doesNotMatch(sql, new RegExp(`grant [^;]*on[^;]*public\\.${table}`));
  }
  for (const block of sql.split(/create or replace function /).slice(1)) {
    if (/security definer/.test(block)) assert.match(block, /set search_path = pg_catalog/);
  }
});

test('administrator reconciliation is separated from inventory counting and returns no questionnaire content', () => {
  const body = name => sql.split(`create or replace function public.${name}(`)[1].split('$$;')[0];
  for (const name of ['get_reconciliation_report', 'get_reconciliation_overview', 'list_reconciliation_items',
    'set_reconciliation_resolution', 'suggest_cash_receipt_matches', 'close_reconciliation_month']) {
    assert.match(body(name), /require_screening_document_admin\(\)/, name);
  }
  for (const name of ['record_screening_stock_count', 'list_stock_count_status']) {
    assert.match(body(name), /has_admin_permission\('inventory\.manage'\)/, name);
  }
  for (const name of ['list_reconciliation_items', 'get_reconciliation_overview', 'build_reconciliation_report', 'suggest_cash_receipt_matches']) {
    assert.doesNotMatch(body(name).replace(/response_data ->> 'hiv_window_period'|response_data \? 'screening_donations'|reconciliation_(results|cash_expected)\([^)]*response_data\)|r\.response_data/g, ''), /response_data/, name);
  }
  assert.match(body('close_reconciliation_month'), /Only completed months can be closed/);
  assert.match(body('close_reconciliation_month'), /require acknowledgement/);
  assert.match(body('record_screening_stock_count'), /for update/);
});

test('unverified payments cover pending LINE Pay orders, closed months keep snapshots, matched counts leave no variance', () => {
  assert.match(sql, /payment\.confirmed_at is null and payment\.refunded_amount = 0/);
  assert.match(sql, /closed\.snapshot \|\| jsonb_build_object\('closed_at'/);
  assert.match(sql, /when latest\.counted = latest\.expected then 0/);
});

test('admin UI calls only defined RPCs and loads its model first', () => {
  const defined = fs.readdirSync(path.join(__dirname, '../supabase/migrations'))
    .map(file => read(`supabase/migrations/${file}`)).join('\n');
  for (const [, name] of ui.matchAll(/(?:call\(output, |rpc\()'(\w+)'/g)) {
    assert.match(defined, new RegExp(`function public\\.${name}\\(`), name);
  }
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('reconciliation-model.js') < layout.indexOf('admin-reconciliation.js'));
  assert.match(read('assets/js/admin.js'), /'admin-subtab-reconciliation', isApproved && hasConsent && \(profile\.account_role === 'administrator'/);
  assert.match(readAdminHtml(), /id="reconciliation"/);
});

const hardening = read('supabase/migrations/202612140001_reconciliation_hardening.sql');

test('hardening replaces heuristics with recorded settlement, submission time, refund events and fingerprints', () => {
  assert.match(hardening, /method\.settlement = 'cash'/);
  assert.doesNotMatch(hardening, /last_five/);
  assert.match(hardening, /payment_methods_settlement_required check \(settlement is not null\) not valid/);
  assert.match(hardening, /payment_methods_provider_settlement\s+check \(checkout_provider is null or settlement = 'line_pay'\) not valid/);
  assert.match(hardening, /grant insert \(settlement\), update \(settlement\) on table public\.payment_methods to authenticated/);
  assert.match(hardening, /new\.submitted_at := old\.submitted_at/);
  assert.match(hardening, /submitted_at_estimated = true/);
  assert.match(hardening, /before insert or update of status, submitted_at, submitted_at_estimated/);
  assert.ok(hardening.indexOf("set submitted_at = created_at") < hardening.indexOf('create trigger stamp_questionnaire_submitted_at'));
  assert.match(hardening, /after update of refunded_amount/);
  assert.match(hardening, /e\.detected_at >= from_time and e\.detected_at < until_time/);
  assert.doesNotMatch(hardening, /payment\.refunded_amount\) filter/);
  assert.match(hardening, /latest\.fingerprint = keyed\.fp/);
  // The unconfirmed-order branch is a fallback: a donation snapshot for the
  // same kind must not also emit payment_unverified from the order branch.
  assert.match(hardening, /payment\.confirmed_at is null and payment\.refunded_amount = 0[\s\S]*?jsonb_typeof\(r\.response_data -> 'screening_donations' -> payment\.kind\) is distinct from 'object'/);
  assert.match(hardening, /current_item\.fingerprint/);
  assert.match(hardening, /alter table public\.screening_payment_refund_events enable row level security/);
  assert.doesNotMatch(hardening, /grant [^;]*on[^;]*public\.screening_payment_refund_events/);
});

test('hardening keeps every replaced function locked down and only RPCs granted', () => {
  const revoked = hardening.slice(hardening.lastIndexOf('revoke all on function'));
  const granted = hardening.slice(hardening.lastIndexOf('grant execute on function'));
  const names = [...hardening.matchAll(/create (?:or replace )?function public\.(\w+)\(/g)].map(match => match[1]);
  const exposed = ['get_reconciliation_overview', 'list_reconciliation_items', 'set_reconciliation_resolution', 'suggest_cash_receipt_matches',
    'list_stock_count_status', 'apply_screening_stock_count'];
  for (const name of names) {
    const trigger = ['stamp_questionnaire_submitted_at', 'record_payment_refund_event'].includes(name);
    assert.match(trigger ? hardening : revoked, new RegExp(`revoke all on function public\\.${name}\\(|public\\.${name}\\(`), `${name} revoked`);
    assert.equal(new RegExp(`public\\.${name}\\(`).test(granted), exposed.includes(name), `${name} grant scope`);
  }
  for (const block of hardening.split(/create (?:or replace )?function /).slice(1)) {
    if (/security definer/.test(block)) assert.match(block, /set search_path = pg_catalog/);
  }
});

test('count correction submits the count rather than a stale client-side variance', () => {
  assert.match(ui, /call\(output, 'apply_screening_stock_count',\s*\{\s*p_count_id: row\.count_id/);
  assert.doesNotMatch(ui, /call\(output, 'record_screening_stock'/);
  assert.match(hardening, /'count_id', latest\.id/);
});

test('report lines flag estimated legacy data and refunds by detection date', () => {
  const text = model.reportLines({
    month: '2026-11-01', screenings: {}, stock: [], estimated_submissions: 2,
    line_pay: { confirmed_orders: 1, confirmed_amount: 300, refunded_amount: 100, estimated_refund_events: 1 },
    cash: {}, open_items: {}, stock_counts: {}
  }).join('\n');
  assert.match(text, /本月偵測到的退款 NT\$100/);
  assert.match(text, /1 筆為舊資料補登/);
  assert.match(text, /2 份問卷的送出時間為舊資料估計值/);
});

const center = read('supabase/migrations/202612150001_resource_center.sql');
const centerModel = require('../assets/js/resource-center-model.js');

test('resource center health cards put problems first and score the rest', () => {
  const rows = [{ key: 'accounts_without_code', count: 0 }, { key: 'lots_without_product', count: 3 }, { key: 'unknown', count: 9 }];
  const cards = centerModel.cards(rows);
  assert.deepEqual(cards.map(card => card.level), ['warn', 'ok']);
  assert.equal(centerModel.score(rows), 50);
  assert.equal(centerModel.score([]), 100);
  assert.ok(centerModel.validCode(' a-1.2 ') && !centerModel.validCode('銷貨'));
});

test('every health key the SQL returns has a UI card', () => {
  const keys = [...center.matchAll(/\(\d+, '(\w+)', '\w+'/g)].map(match => match[1]);
  assert.equal(keys.length, 9);
  for (const key of keys) assert.ok(centerModel.HEALTH[key], key);
});

test('resource center tables are RLS-locked, never deleted from, and every definer pins its search path', () => {
  for (const table of ['resource_categories', 'catalog_items', 'accounting_codes', 'finance_accounts', 'reconciliation_rules', 'resource_links']) {
    assert.match(center, new RegExp(`alter table public\\.${table} enable row level security`));
  }
  assert.doesNotMatch(center, /grant [^;]*\bdelete\b[^;]*(categories|catalog_items|accounting_codes|finance_accounts)/);
  for (const block of center.split(/create (?:or replace )?function /).slice(1)) {
    if (/security definer/.test(block)) assert.match(block, /set search_path = pg_catalog/);
  }
  assert.match(center, /rename to reconciliation_items_all/);
  assert.match(center, /revoke all on function[^;]*reconciliation_items_all/);
  assert.match(center, /grant execute on function public\.is_center_administrator\(\) to authenticated/);
});

test('center UI only reads tables and RPCs the migration defines', () => {
  const ui = read('assets/js/admin-resource-center.js');
  for (const table of ui.match(/from\('(\w+)'\)/g).map(call => call.slice(6, -2))) {
    assert.match(center + activity, new RegExp(`public\\.${table}\\b`), table);
  }
  assert.match(ui, /rpc\('get_center_health'/);
});

const activity = read('supabase/migrations/202612160001_activity_center.sql');

test('activity center extends events without touching site_content and keeps every health key', () => {
  assert.doesNotMatch(activity, /alter table public\.site_content/);
  for (const table of ['activity_profiles', 'activity_materials', 'content_relations']) {
    assert.match(activity, new RegExp(`alter table public\\.${table} enable row level security`));
  }
  assert.match(activity, /frequency in \('once', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'\)/);
  const keys = [...activity.matchAll(/\(\d+, '(\w+)', '\w+'/g)].map(match => match[1]);
  assert.equal(keys.length, 10);
  for (const key of keys) assert.ok(centerModel.HEALTH[key], key);
  for (const frequency of ['once', 'monthly']) assert.ok(centerModel.FREQUENCIES[frequency]);
  assert.match(activity, /rule\.tolerance/);
  for (const block of activity.split(/create (?:or replace )?function /).slice(1)) {
    if (/security definer/.test(block)) assert.match(block, /set search_path = pg_catalog/);
  }
});

test('center UI reads only defined activity tables and offers a dismissible guide', () => {
  const ui = read('assets/js/admin-resource-center.js');
  for (const table of ['activity_profiles', 'activity_materials', 'content_relations', 'resource_links']) {
    assert.match(activity + center, new RegExp(`public\\.${table}\\b`));
    assert.match(ui, new RegExp(`from\\('${table}'\\)`));
  }
  assert.match(ui, /rcGuideSeen/);
  assert.equal(centerModel.GUIDE.length, 4);
});
