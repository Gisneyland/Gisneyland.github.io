const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { parseTaipeiDateTime } = require('../assets/js/screening-plan-model.js');
const { readAdminHtml } = require('./admin-html.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const control = (value = '') => ({ value, selectedOptions: [], setAttribute() {}, removeAttribute() {} });
const column = (name, label) => ({
  ...control(), dataset: { recordsColumnFilter: name }, labels: [{ textContent: label }]
});
const response = (id, created_at, data = {}, extras = {}) => ({
  id, created_at, response_data: {
    screening_interpretation: ['hiv_negative'], screener: 'Mei',
    screening_place: 'Taipei', nationality: 'tw', code: 'E123',
    ...data
  },
  status: 'submitted', uploadState: { key: 'uploaded' }, ...extras
});

function harness(responses) {
  const columns = [column('code', '諮詢代碼'), column('screener', '篩檢員'), column('place', '地點'), column('nationality', '國籍')];
  const state = vm.createContext({
    responses, document: { querySelector: () => ({ value: 'all' }), getElementById: () => ({}) }, mapModeControls: [],
    recordsDateStart: control(), recordsDateEnd: control(), recordsColumnFilters: columns,
    screeningRangeStart: control(), screeningRangeEnd: control(),
    screeningDateBounds: null, screeningMapSummary: {}, parseTaipeiDateTime,
    searchInput: control(), selectedNationalities: new Set(), selectedMapPlace: null,
    statusFilter: control('all'), uploadFilter: control('all'), consultationFilter: control('all'), taskFilter: control('all'),
    CdcUploadModel: { getUploadState: row => row.uploadState },
    getConsultationCode: row => row.response_data.code,
    formatResponseValue: (key, code) => ({ TW: '臺灣', JP: '日本' })[code] || code,
    ExternalTasksModel: { getTasks: row => row.taskStatus === 'done' ? [{ done: true, link: { id: 'x' } }] : [] },
    externalLinks: [], screeningPlaces: [], recordsQuickFilters: [],
    normalizePlace: value => String(value || '').trim().toLowerCase(),
    distanceBetweenKm: () => Infinity,
    window: { AdminPlacePicker: { validCoordinates: () => true },
      AdminPlaceSearch: { shortLabel: value => value } }
  });
  // Structure phase 2: register the split modules on the sandbox-as-ctx,
  // then restore the cross-module place stubs these filter tests rely on
  // (records calls them through ctx, so the stubs take effect).
  vm.runInContext(read('assets/js/admin-records.js'), state);
  vm.runInContext(read('assets/js/admin-screening-map.js'), state);
  state.window.AdminRecords.register(state);
  state.window.AdminScreeningMap.register(state);
  state.matchesScreeningMode = () => true;
  state.selectedMapPlaceLabel = () => state.selectedMapPlace;
  state.placeKey = value => value;
  state.findScreeningPlace = row => row.response_data.screening_place;
  return { state, columns };
}

const ids = rows => Array.from(rows, row => row.id);

test('records dates include both Taipei end dates and intersect with the existing shared datetime range', () => {
  const { state } = harness([
    response('before', '2026-12-01T15:59:59.999Z'),
    response('start', '2026-12-01T16:00:00.000Z'),
    response('end', '2026-12-02T15:59:59.999Z'),
    response('map', '2026-12-02T16:00:00.000Z'),
    response('missing', null)
  ]);
  assert.deepEqual(ids(state.getFilteredResponses()), ['before', 'start', 'end', 'map', 'missing']);
  state.recordsDateStart.value = '2026-12-02';
  assert.deepEqual(ids(state.getFilteredResponses()), ['start', 'end', 'map']);
  state.recordsDateEnd.value = '2026-12-02';
  assert.deepEqual(ids(state.getFilteredResponses()), ['start', 'end']);
  state.recordsDateStart.value = '';
  assert.deepEqual(ids(state.getFilteredResponses()), ['before', 'start', 'end']);
  state.screeningRangeStart.value = '2026-12-02T00:03';
  state.screeningRangeEnd.value = '2026-12-03T23:59';
  assert.deepEqual(ids(state.getFilteredResponses()), ['end']);
  assert.deepEqual(ids(state.filterResponsesForMap(state.getFilteredResponses({ forMap: true }), 'all')), ['end', 'map']);
  state.recordsDateStart.value = '2026-12-04';
  assert.equal(state.getRecordsDateRange().invalid, true);
  assert.deepEqual(ids(state.getFilteredResponses()), []);
  state.activeFilterDescriptors().find(filter => filter.label.startsWith('送出日期')).clear();
  assert.deepEqual(ids(state.getFilteredResponses()), ['end', 'map']);
  assert.equal(state.screeningRangeStart.value, '2026-12-02T00:03');
});

test('direct column filters are scoped and intersect with lookup, status, upload, task, nationality and map place', () => {
  const timestamp = '2026-12-02T16:00:00Z';
  const { state, columns } = harness([
    response('match', timestamp, {}, { taskStatus: 'done' }),
    response('code', timestamp, { code: 'meixyz' }, { taskStatus: 'done' }),
    response('screener', timestamp, { screener: 'Chen', code: 'E123MEI' }, { taskStatus: 'done' }),
    response('place', timestamp, { screening_place: 'Taichung' }, { taskStatus: 'done' }),
    response('nationality', timestamp, { nationality: 'JP' }, { taskStatus: 'done' }),
    response('draft', timestamp, {}, { status: 'draft', taskStatus: 'done' }),
    response('upload', timestamp, {}, { uploadState: { key: 'needs-upload' }, taskStatus: 'done' }),
    response('task', timestamp)
  ]);
  for (const [index, value] of [' e123 ', 'mEi', 'taipei', '臺灣'].entries()) columns[index].value = value;
  assert.deepEqual(ids(state.getFilteredResponses()), ['match', 'draft', 'upload', 'task']);
  state.searchInput.value = 'mei';
  state.statusFilter.value = 'submitted';
  state.uploadFilter.value = 'uploaded';
  state.taskFilter.value = 'done';
  state.consultationFilter.value = 'completed';
  state.selectedNationalities.add('TW');
  state.selectedMapPlace = 'Taipei';
  assert.deepEqual(ids(state.getFilteredResponses()), ['match']);
  assert.deepEqual(ids(state.getFilteredResponses({ forMap: true })), ['match', 'code', 'screener', 'place']);
  state.activeFilterDescriptors().find(filter => filter.label === '諮詢代碼：e123').clear();
  assert.deepEqual(ids(state.getFilteredResponses()), ['match', 'code']);
});

test('quick task counts match their filters without changing the selected Taipei dates or other filters', () => {
  const day = '2026-12-02T12:00:00Z';
  const { state, columns } = harness([
    response('code', day, {}, { uploadState: { key: 'needs-code' } }),
    response('upload', day, {}, { uploadState: { key: 'needs-upload' } }),
    response('draft', day, {}, { status: 'draft', uploadState: { key: 'draft' } }),
    response('other-place', day, { screening_place: 'Tainan' }, { uploadState: { key: 'needs-code' } }),
    response('other-day', '2026-12-01T15:59:59Z', {}, { uploadState: { key: 'needs-code' } })
  ]);
  columns[2].value = 'Taipei';
  state.recordsDateStart.value = state.recordsDateEnd.value = '2026-12-02';
  state.statusFilter.value = 'submitted';
  state.uploadFilter.value = 'uploaded';
  const buttons = ['needs-code', 'needs-upload', 'draft'].map(key => {
    const count = {};
    return { dataset: { recordsQuickFilter: key }, count, querySelector: () => count,
      setAttribute(name, value) { this[name] = value; } };
  });
  state.recordsQuickFilters.splice(0, Infinity, ...buttons);
  state.renderRecordsQuickFilters(state.getRecordsDateRange());
  assert.deepEqual(buttons.map(button => button.count.textContent), ['1', '1', '1']);
  for (const [index, id] of ['code', 'upload', 'draft'].entries()) {
    const key = buttons[index].dataset.recordsQuickFilter;
    state.applyRecordsQuickFilter(key);
    state.renderRecordsQuickFilters(state.getRecordsDateRange());
    assert.equal(buttons[index]['aria-pressed'], 'true');
    assert.deepEqual(ids(state.getFilteredResponses()), [id]);
  }
  state.applyRecordsQuickFilter('draft');
  assert.deepEqual(ids(state.getFilteredResponses()), ['code', 'upload', 'draft']);
  assert.equal(state.recordsDateStart.value, '2026-12-02');
  assert.equal(state.recordsDateEnd.value, '2026-12-02');
  assert.equal(columns[2].value, 'Taipei');
});

test('records date controls are outside the scrollable table and direct filters are labeled in the header', () => {
  const markup = readAdminHtml();
  const map = markup.slice(markup.indexOf('id="screening-map-title"'), markup.indexOf('class="questionnaire-workspace"'));
  const records = markup.slice(markup.indexOf('class="questionnaire-workspace"'));
  const header = records.match(/<thead>[\s\S]*?<\/thead>/)[0];
  assert.match(map, /id="screening-range-start" type="datetime-local"/);
  assert.doesNotMatch(records, /id="screening-range-start"/);
  assert.match(records.slice(0, records.indexOf('<table')), /id="records-date-start" type="date"/);
  assert.match(header, /href="#records-date-start"/);
  for (const id of ['records-filter-code', 'records-filter-screener', 'records-filter-place', 'records-filter-nationality', 'upload-filter']) {
    assert.match(header, new RegExp(`<label for="${id}">[^<]+</label>\\s*<(?:input|select) id="${id}"`));
  }
});
