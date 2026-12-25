const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const migration = fs.readFileSync(path.join(__dirname,
  '../supabase/migrations/202612230002_reconciliation_overview_single_scan.sql'), 'utf8');

test('reconciliation overview materializes one shared item scan', () => {
  const body = migration.slice(migration.indexOf('create or replace function public.get_reconciliation_overview()'));
  assert.match(body, /items as materialized\s*\(\s*select \* from public\.reconciliation_items\(null, null\)/i);
  assert.equal((body.match(/public\.reconciliation_items\(null, null\)/g) || []).length, 1);
  assert.match(body, /'open_items'/);
  assert.match(body, /'changed_items'/);
  assert.match(body, /'unclassified_methods'/);
  assert.match(body, /'kits'/);
  assert.match(body, /'unresolved_stock_variances'/);
  assert.match(body, /stock_variances as materialized/);
  assert.match(body, /'center_health'/);
  assert.match(body, /'open_reconciliation_items'/);
  assert.match(body, /'closed_months'/);
  assert.match(body, /perform public\.require_screening_document_admin\(\)/);
  assert.match(body, /security definer[\s\S]*set search_path = pg_catalog/i);
});

test('successful reconciliation mutations evict reads that raced with the write', () => {
  const source = fs.readFileSync(path.join(__dirname, '../assets/js/admin-reconciliation.js'), 'utf8');
  const callStart = source.indexOf('async function call(output, name, params, success)');
  const callEnd = source.indexOf('\n  function overviewSection', callStart);
  assert.ok(callStart >= 0 && callEnd > callStart, 'call() helper exists');
  const body = source.slice(callStart, callEnd);
  const rpcAwait = body.indexOf('const { data, error } = await');
  const successfulEviction = body.indexOf('if (!error && root.AdminRpcCache && isMutation)');
  assert.ok(rpcAwait >= 0, 'mutation RPC is awaited');
  assert.ok(successfulEviction > rpcAwait, 'cache is evicted after the mutation settles');
  assert.match(body.slice(successfulEviction), /invalidate\('get_reconciliation_overview'\)/);
  assert.match(body, /const isMutation = !\['get_reconciliation_overview', 'list_reconciliation_items', 'suggest_cash_receipt_matches'\]/);
});
