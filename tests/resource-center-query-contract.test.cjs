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
    const query = new RegExp(`db\\.from\\(['"]${table}['"]\\)\\.select\\(['"]([^'"]+)['"]\\)`);
    const match = fetchers.match(query);
    assert.ok(match, `${table} query exists`);
    assert.equal(match[1], columns, `${table} projection changed; review rendered fields before updating this contract`);
    assert.ok(!match[1].includes('*'), `${table} must not select all columns`);
  }
  assert.doesNotMatch(fetchers, /\\.select\\(['"]\\*['"]\\)/,
    'resource center list fetchers must not use select(*)');
  assert.doesNotMatch(fetchers, /(?:phone|email|account_number|secret|token|document|answers)/i,
    'resource center list projections must not request unrelated personal or secret fields');
});

test('resource center data sections remain lazy and retryable', () => {
  assert.match(source, /el\\.addEventListener\\('toggle', \\(\\) => \\{ if \\(el\\.open\\) loadSection\\(sec\\); \\}\\)/);
  assert.match(source, /if \\(sec\\.loaded \\|\\| sec\\.loading \\|\\| !isCurrent\\(\\)\\) return;/);
  assert.match(source, /sec\\.deps\\.forEach\\(key => \\{ if \\(cache\\[key\\]\\?\\.error\\) delete cache\\[key\\]; \\}\\)/);
  assert.match(source, /重新載入此區段/);
});
