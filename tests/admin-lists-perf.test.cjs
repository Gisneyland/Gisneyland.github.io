const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readAdminHtml } = require('./admin-html.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Issue #109 工作包2：後台三大列表 payload／分頁。

function loadSiteData(rows) {
  const calls = [];
  const builder = table => {
    const chain = { table, steps: [] };
    const proxy = new Proxy(chain, {
      get(target, name) {
        if (name === 'then') {
          return resolve => resolve({ data: rows, error: null, count: rows.length });
        }
        return (...args) => { target.steps.push([name, ...args]); return proxy; };
      }
    });
    calls.push(chain);
    return proxy;
  };
  const window = { questionnaireSupabase: { from: builder } };
  vm.runInNewContext(read('assets/js/supabase-data.js'), { window });
  return { SiteData: window.SiteData, calls };
}

test('responses list projects only needed response_data fields', async () => {
  const { SiteData, calls } = loadSiteData([{
    id: 'r1', screener: 'A', screening_place: '公園', nationality: ['TW'],
    screening_interpretation: ['hiv_negative'], screening_at: '2026-12-01',
    hiv_window_period: '1_month', screening_place_coordinates: '121,24'
  }]);
  assert.ok(!/(^|, )response_data(,|$)/.test(SiteData.responses.columns.list),
    'list columns must not select the whole response_data');
  assert.match(SiteData.responses.columns.list, /screener:response_data->>screener/);
  assert.match(SiteData.responses.columns.detail, /(^|, )response_data(,|$)/);
  const { data } = await SiteData.responses.listPendingPage(0, 200);
  assert.equal(data[0].response_data.screener, 'A');
  assert.deepEqual(data[0].response_data.nationality, ['TW']);
  assert.equal(data[0].screener, undefined, 'aliases are folded into response_data');
  assert.equal(data[0]._detailLoaded, false);
  assert.deepEqual(calls[0].steps.at(-1), ['range', 0, 199]);
});

test('responses counts use head count and export fetches detail by ids', () => {
  const { SiteData, calls } = loadSiteData([]);
  SiteData.responses.countPending();
  SiteData.responses.countRecent('completed');
  SiteData.responses.getMany(['a', 'b']);
  const headCount = JSON.stringify(['select', 'id', { count: 'exact', head: true }]);
  assert.equal(JSON.stringify(calls[0].steps[0]), headCount);
  assert.equal(JSON.stringify(calls[1].steps[0]), headCount);
  assert.deepEqual(calls[2].steps,
    [['select', SiteData.responses.columns.detail], ['in', 'id', ['a', 'b']]]);
});

test('records: pending pages incrementally, recent 200 is disclosed, search debounced', () => {
  const records = read('assets/js/admin-records.js');
  assert.doesNotMatch(records, /for \(let offset = 0; ; offset \+= batchSize\)/,
    'pending must not load unbounded pages up front');
  assert.match(records, /loadMorePending/);
  assert.match(records, /只顯示最近/);
  assert.match(records, /updateRecordsFiltersDebounced/);
  assert.match(records, /setTimeout\(updateRecordsFilters, 250\)/);
  assert.match(records, /getMany\(chunk\.map/);
  const admin = read('assets/js/admin.js');
  assert.match(admin, /searchInput\.addEventListener\('input', ctx\.updateRecordsFiltersDebounced\)/);
  assert.match(readAdminHtml(), /id="records-load-more"/);
});

test('response detail and place review fetch full data before editing', () => {
  const dialog = read('assets/js/admin-response-dialog.js');
  assert.match(dialog, /ensureFullResponse/);
  assert.match(dialog, /SiteData\.responses\.get\(response\.id\)/);
  assert.match(dialog, /_detailLoaded/);
  const map = read('assets/js/admin-screening-map.js');
  assert.match(map, /const \{ data: fullItem, error: fullError \} = await SiteData\.responses\.get\(item\.id\)/);
});

test('content list omits body, filters and paginates; edit fetches one row', () => {
  const content = read('assets/js/admin-content.js');
  const listSelect = content.match(/\.from\('site_content'\)\s*(?:\/\/[^\n]*\n\s*)?\.select\('([^']+)'\)/)[1];
  assert.ok(!listSelect.split(',').map(c => c.trim()).includes('body'));
  assert.match(content, /site-content-search/);
  assert.match(content, /site-content-year/);
  assert.match(content, /site-content-category-filter/);
  assert.match(content, /site-content-status-filter/);
  assert.match(content, /CONTENT_PAGE_SIZE = 25/);
  assert.match(content, /pageRecords\.forEach/);
  assert.match(content, /async function editRecord/);
  assert.match(content, /\.eq\('id', seriesId\)\.maybeSingle\(\)/);
  const html = readAdminHtml();
  for (const id of ['site-content-search', 'site-content-year',
    'site-content-category-filter', 'site-content-status-filter',
    'site-content-prev-page', 'site-content-next-page', 'site-content-page-status']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
});

test('content versions list omits snapshot and previews lazily', () => {
  const versions = read('assets/js/admin-content-versions.js');
  assert.match(versions, /\.select\('id, version_no, actor_label, created_at'\)/);
  assert.match(versions, /\.select\('id, snapshot'\)\s*\n\s*\.eq\('id', version\.id\)/);
});

test('forms inbox paginates projected rows, detail and CSV fetch full answers', () => {
  const forms = read('assets/js/admin-forms.js');
  assert.doesNotMatch(forms, /\.limit\(1000\)/, 'unread count must not fetch 1000 rows');
  assert.match(forms, /select\('id', \{ count: 'exact', head: true \}\)/);
  assert.match(forms, /INBOX_PAGE_SIZE = 25/);
  assert.match(forms, /first_answer:answers->/);
  assert.match(forms, /\.range\(\(inboxPage - 1\) \* INBOX_PAGE_SIZE/);
  assert.match(forms, /\.select\(SUBMISSION_COLUMNS\)\.eq\('id', submission\.id\)\.maybeSingle\(\)/);
  assert.match(forms, /exportSubmissionsCsv/);
  assert.doesNotMatch(forms, /\.order\('submitted_at', \{ ascending: false \}\)\.limit\(500\)/);
});

test('signed documents list omits signature and snapshot; detail fetched on demand', () => {
  const attendance = read('assets/js/admin-attendance.js');
  assert.doesNotMatch(attendance,
    /from\('health_signed_documents'\)\.select\('\*'\)/);
  assert.doesNotMatch(attendance,
    /from\('health_document_voids'\)\.select\('\*'\)/);
  assert.match(attendance, /authority:template_snapshot->>authority/);
  assert.match(attendance, /SIGNED_DETAIL_COLUMNS/);
  assert.match(attendance, /fetchSignedDetail\(doc\.id\)/);
  assert.match(attendance, /\.in\('document_id', docs\.data\.map\(row => row\.id\)\)/);
});
