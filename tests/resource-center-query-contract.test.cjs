'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'assets/js/admin-resource-center.js'), 'utf8');
const fetchersStart = source.indexOf('const fetchers = {');
const fetchersEnd = source.indexOf('\n    };', fetchersStart);
assert.ok(fetchersStart >= 0 && fetchersEnd > fetchersStart, 'resource fetcher map exists');
const fetchers = source.slice(fetchersStart, fetchersEnd);

const expected = {
  finance_accounts: 'id,label,kind,accounting_code,enabled',
  accounting_codes: 'code,label,standard_version,successor_code,enabled',
  resource_categories: 'id,domain,label,color,sort_order,enabled',
  catalog_items: 'id,label,unit,category_id,price,sellable,enabled',
  reconciliation_rules: 'item_kind,enabled,tolerance',
  activity_materials: 'id,label,kind,url,enabled',
  activity_profiles: 'content_id,category_id,frequency,detail',
  content_relations: 'news_id,event_id',
  resource_links: 'id,resource_type,resource_id,context_type,context_key'
};

test('resource center list queries use explicit least-privilege projections', () => {
  for (const [table, columns] of Object.entries(expected)) {
    assert.ok(fetchers.includes(`db.from('${table}').select('${columns}')`),
      `${table} projection changed; review rendered fields before updating this contract`);
  }
  assert.ok(!fetchers.includes(".select('*')"),
    'resource center list fetchers must not use select(*)');
  assert.doesNotMatch(fetchers, /(?:phone|email|account_number|secret|token|document|answers)/i,
    'resource center list projections must not request unrelated personal or secret fields');
});

test('resource center data sections remain lazy and retryable', () => {
  assert.ok(source.includes("el.addEventListener('toggle', () => { if (el.open) loadSection(sec); });"));
  assert.ok(source.includes('if (sec.loaded || sec.loading || !isCurrent()) return;'));
  assert.ok(source.includes('sec.deps.forEach(key => { if (cache[key]?.error) delete cache[key]; });'));
  assert.ok(source.includes('重新載入此區段'));
});

test('resource center projections reference columns present in the migration history', () => {
  const migrationsDir = path.join(root, 'supabase/migrations');
  const migrationSql = fs.readdirSync(migrationsDir)
    .filter(name => name.endsWith('.sql'))
    .sort()
    .map(name => fs.readFileSync(path.join(migrationsDir, name), 'utf8'))
    .join('\n');

  function columnsFor(table) {
    const columns = new Set();
    const createPattern = new RegExp(
      `create\\s+table(?:\\s+if\\s+not\\s+exists)?\\s+public\\.${table}\\s*\\(([\\s\\S]*?)\\n\\);`,
      'gi'
    );
    for (const match of migrationSql.matchAll(createPattern)) {
      for (const line of match[1].split('\n')) {
        const column = line.match(/^\\s*([a-z][a-z0-9_]*)\\s+/i);
        if (column && !['constraint', 'primary', 'foreign', 'unique', 'check', 'exclude'].includes(column[1].toLowerCase())) {
          columns.add(column[1].toLowerCase());
        }
      }
    }

    const alterPattern = new RegExp(
      `alter\\s+table\\s+(?:only\\s+)?public\\.${table}\\b([\\s\\S]*?);`,
      'gi'
    );
    for (const match of migrationSql.matchAll(alterPattern)) {
      for (const added of match[1].matchAll(/add\\s+column(?:\\s+if\\s+not\\s+exists)?\\s+([a-z][a-z0-9_]*)/gi)) {
        columns.add(added[1].toLowerCase());
      }
    }
    return columns;
  }

  for (const [table, projection] of Object.entries(expected)) {
    const available = columnsFor(table);
    for (const column of projection.split(',')) {
      assert.ok(available.has(column), `${table}.${column} must exist in the ordered migration history`);
    }
  }
});
