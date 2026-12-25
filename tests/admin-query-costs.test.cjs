const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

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

test('successful reconciliation mutations evict a concurrent stale cache refill', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../assets/js/admin-reconciliation.js'), 'utf8');
  const callStart = source.indexOf('async function call(output, name, params, success)');
  const callEnd = source.indexOf('\n  function overviewSection', callStart);
  assert.ok(callStart >= 0 && callEnd > callStart, 'call() helper exists');

  const events = [];
  const store = new Map();
  let reads = 0;
  let startMutation;
  let finishMutation;
  const mutationStarted = new Promise(resolve => { startMutation = resolve; });
  const mutationPending = new Promise(resolve => { finishMutation = resolve; });
  let root;
  const cache = {
    invalidate(name) {
      events.push(['invalidate', name]);
      store.delete(name);
    },
    async rpc(name, params) {
      if (store.has(name)) return { data: store.get(name), error: null };
      const result = await root.questionnaireSupabase.rpc(name, params);
      if (!result.error) store.set(name, result.data);
      return result;
    }
  };
  root = {
    AdminRpcCache: cache,
    AdminUI: { setStatus() {}, errorText: error => error.message },
    questionnaireSupabase: {
      rpc(name) {
        if (name === 'set_reconciliation_resolution') {
          events.push(['mutation-start']);
          startMutation();
          return mutationPending;
        }
        if (name === 'get_reconciliation_overview') {
          events.push(['overview-read']);
          return Promise.resolve({ data: { version: ++reads }, error: null });
        }
        throw new Error(`Unexpected RPC: ${name}`);
      }
    }
  };

  const call = vm.runInNewContext(`(${source.slice(callStart, callEnd)})`, {
    root,
    client: () => root.questionnaireSupabase,
    errorText: error => root.AdminUI.errorText(error)
  });
  const mutation = call({}, 'set_reconciliation_resolution', {}, '已記錄。');
  await mutationStarted;

  const racedRead = await cache.rpc('get_reconciliation_overview', {});
  assert.equal(racedRead.data.version, 1, 'the concurrent read repopulates the old overview');

  finishMutation({ data: { ok: true }, error: null });
  const result = await mutation;
  assert.deepEqual(result.data, { ok: true });
  assert.equal(events.filter(([type, name]) =>
    type === 'invalidate' && name === 'get_reconciliation_overview').length, 2,
  'one invalidation occurs before the write and one after it succeeds');

  const freshRead = await cache.rpc('get_reconciliation_overview', {});
  assert.equal(freshRead.data.version, 2, 'the next read must fetch fresh post-write data');
});

test('cash, stock, POS, and payment mutations invalidate the reconciliation overview cache', () => {
  // The overview combines these ledgers with master-data health, so every successful write must evict it.
  // Keep this validation attached to the refreshed main base after branch synchronization.
  const cash = fs.readFileSync(path.join(__dirname, '../assets/js/admin-cash-ledger.js'), 'utf8');
  const cashWrite = cash.indexOf("await client.rpc('record_cash_ledger_event'");
  const cashInvalidation = cash.indexOf("AdminRpcCache?.invalidate('get_reconciliation_overview')", cashWrite);
  assert.ok(cashWrite >= 0 && cashInvalidation > cashWrite, 'cash ledger invalidates after its write');

  const inventory = fs.readFileSync(path.join(__dirname, '../assets/js/admin-kit-inventory.js'), 'utf8');
  const inventoryWrite = inventory.indexOf('await client().rpc(rpc,');
  const inventoryInvalidation = inventory.indexOf("AdminRpcCache?.invalidate('get_reconciliation_overview')", inventoryWrite);
  assert.ok(inventoryWrite >= 0 && inventoryInvalidation > inventoryWrite, 'screening stock writes invalidate after success');

  const pos = fs.readFileSync(path.join(__dirname, '../assets/js/admin-pos.js'), 'utf8');
  assert.match(pos, /const invalidateOverview = \(\) => root\.AdminRpcCache\?\.invalidate\('get_reconciliation_overview'\)/);
  assert.ok((pos.match(/invalidateOverview\(\)/g) || []).length >= 5, 'all POS write paths invalidate the overview');

  const center = fs.readFileSync(path.join(__dirname, '../assets/js/admin-resource-center.js'), 'utf8');
  assert.ok(center.split("AdminRpcCache?.invalidate('get_reconciliation_overview')").length - 1 >= 3,
    'master-data writes invalidate the overview cache');

  const payments = fs.readFileSync(path.join(__dirname, '../assets/js/admin-response-payments.js'), 'utf8');
  const paymentWrite = payments.indexOf("functions.invoke('screening-payments'");
  const paymentInvalidation = payments.indexOf("AdminRpcCache?.invalidate('get_reconciliation_overview')", paymentWrite);
  assert.ok(paymentWrite >= 0 && paymentInvalidation > paymentWrite, 'payment reconciliation invalidates after a successful update');
});
