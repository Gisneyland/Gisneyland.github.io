const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const { webcrypto } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// --- content.js loaders -------------------------------------------------

function contentContext(rowsByTable, failures = {}) {
  const calls = [];
  function builder(table) {
    const q = { table, columns: '', eq: [], lt: [], gte: [], lte: [], in: [], or: [], limit: null, range: null };
    calls.push(q);
    const self = {
      select(columns) { q.columns = columns; return self; },
      eq(column, value) { q.eq.push([column, value]); return self; },
      lt(column, value) { q.lt.push([column, value]); return self; },
      gte(column, value) { q.gte.push([column, value]); return self; },
      lte(column, value) { q.lte.push([column, value]); return self; },
      in(column, value) { q.in.push([column, value]); return self; },
      or(value) { q.or.push(value); return self; },
      order() { return self; },
      limit(value) { q.limit = value; return self; },
      range(start, end) {
        q.range = [start, end];
        if (failures[table]) return Promise.resolve({ data: null, error: failures[table] });
        return Promise.resolve({ data: (rowsByTable[table] || []).slice(start, end + 1), error: null });
      },
      then(resolve, reject) {
        const result = failures[table]
          ? { data: null, error: failures[table] }
          : { data: rowsByTable[table] || [], error: null };
        return Promise.resolve(result).then(resolve, reject);
      }
    };
    return self;
  }
  const context = vm.createContext({
    window: {
      questionnaireSupabase: { from: builder },
      SiteCalendarModel: require('../assets/js/calendar-model.js')
    },
    document: { addEventListener() {}, querySelectorAll: () => [], createElement: () => ({}) },
    console: { warn() {} }
  });
  vm.runInContext(read('assets/js/content.js'), context);
  return { context, calls };
}

test('event query carries a date window and DB-side screening-map filter', async () => {
  const { context, calls } = contentContext({ site_content: [], site_content_occurrences: [] });
  await vm.runInContext(`fetchPublishedContent('event', {
    screeningMapOnly: true,
    window: { start: '2026-12-20', end: '2027-12-21' },
    occurrenceUntil: '2027-03-31'
  })`, context);
  const query = calls.find(call => call.table === 'site_content');
  assert.deepEqual(query.eq.filter(([column]) => column === 'show_on_screening_map'),
    [['show_on_screening_map', true]]);
  assert.deepEqual(query.lt, [['event_start', '2028-12-25']]); // end + 370-day override grace
  assert.match(query.or[0], /event_end\.gte\.2026-12-20/);
  assert.match(query.or[0], /recurrence_frequency\.in\.\(weekly,monthly\)/);
  assert.match(query.or[0], /recurrence_until\.gte\.2025-12-15/); // start - 370 days
});

test('published content memoizes per window and evicts failures', async () => {
  const rows = { site_content: [{ id: 1, content_type: 'event' }], site_content_occurrences: [] };
  const { context, calls } = contentContext(rows);
  const options = `{ window: { start: '2026-04-01', end: '2027-10-01' } }`;
  await vm.runInContext(`fetchPublishedContent('event', ${options})`, context);
  await vm.runInContext(`fetchPublishedContent('event', ${options})`, context);
  assert.equal(calls.filter(call => call.table === 'site_content').length, 1);
  await vm.runInContext(`fetchPublishedContent('event', { window: { start: '2026-07-01', end: '2028-01-01' } })`, context);
  assert.equal(calls.filter(call => call.table === 'site_content').length, 2);

  const failing = contentContext(rows, { site_content: new Error('offline') });
  await assert.rejects(vm.runInContext(`fetchPublishedContent('event', ${options})`, failing.context));
  await assert.rejects(vm.runInContext(`fetchPublishedContent('event', ${options})`, failing.context));
  assert.equal(failing.calls.filter(call => call.table === 'site_content').length, 2);
});

test('occurrence overrides are scoped to loaded recurring series and capped by date', async () => {
  const rows = {
    site_content: [
      { id: 'series-a', content_type: 'event', recurrence_frequency: 'weekly' },
      { id: 'one-off', content_type: 'event', recurrence_frequency: null }
    ],
    site_content_occurrences: [{ series_id: 'series-a', occurrence_date: '2027-01-05' }]
  };
  const { context, calls } = contentContext(rows);
  const records = await vm.runInContext(
    `fetchPublishedContent('event', { occurrenceUntil: '2027-03-31' })`, context);
  const overrideQuery = calls.find(call => call.table === 'site_content_occurrences');
  assert.deepEqual(overrideQuery.in, [['series_id', ['series-a']]]);
  assert.deepEqual(overrideQuery.lte, [['occurrence_date', '2027-03-31']]);
  assert.equal(records[0].occurrence_overrides.length, 1);
  assert.equal(records[1].occurrence_overrides.length, 0);
});

test('opening exceptions are windowed, capped, projected, and memoized', async () => {
  const { context, calls } = contentContext({
    site_opening_schedule: [{ weekday: 2, is_closed: false, opens_at: '14:00', closes_at: '22:00' }],
    site_opening_exceptions: [{ date: '2027-01-01', is_closed: true, opens_at: '14:00', closes_at: '22:00', note: '休館' }]
  });
  const range = `{ start: '2026-04-01', end: '2027-10-01' }`;
  const settings = await vm.runInContext(`fetchOpeningSettings(${range})`, context);
  await vm.runInContext(`fetchOpeningSettings(${range})`, context);
  assert.equal(settings.exceptions.length, 1);
  const exceptions = calls.filter(call => call.table === 'site_opening_exceptions');
  assert.equal(exceptions.length, 1);
  assert.deepEqual(exceptions[0].gte, [['date', '2026-04-01']]);
  assert.deepEqual(exceptions[0].lt, [['date', '2027-10-01']]);
  assert.equal(exceptions[0].limit, 1000);
  assert.doesNotMatch(exceptions[0].columns, /\*/);
});

test('calendar query window snaps to quarters so month paging hits the memo', () => {
  const { context } = contentContext({});
  const windowFor = (start, end) => vm.runInContext(
    `calendarQueryWindow(new Date('${start}'), new Date('${end}'))`, context);
  // December 2026 grid and January 2027 grid share one window.
  const december = windowFor('2026-11-29T00:00:00+08:00', '2027-01-03T00:00:00+08:00');
  const january = windowFor('2026-12-27T00:00:00+08:00', '2027-01-31T00:00:00+08:00');
  assert.deepEqual({ ...december }, { start: '2026-04-01', end: '2027-10-01' });
  assert.deepEqual({ ...january }, { ...december });
  const april = windowFor('2027-03-28T00:00:00+08:00', '2027-05-02T00:00:00+08:00');
  assert.notDeepEqual({ ...april }, { ...december });
});

// --- LazyLibs -----------------------------------------------------------

test('LazyLibs loads Leaflet once with SRI and retries after failure', async () => {
  const appended = [];
  global.document = {
    createElement: tag => ({
      tag, listeners: {},
      addEventListener(name, handler) { this.listeners[name] = handler; },
      remove() { this.removed = true; }
    }),
    head: { append(node) { appended.push(node); } }
  };
  delete require.cache[require.resolve('../assets/js/lazy-libs.js')];
  const LazyLibs = require('../assets/js/lazy-libs.js');
  try {
    const first = LazyLibs.ensure('leaflet');
    const second = LazyLibs.ensure('leaflet');
    assert.equal(first, second);
    assert.equal(appended.length, 2);
    assert.match(appended[0].href, /leaflet\.css$/);
    assert.match(appended[1].src, /leaflet\.js$/);
    assert.match(appended[0].integrity, /^sha384-/);
    assert.match(appended[1].integrity, /^sha384-/);
    appended.forEach(node => node.listeners.error());
    await assert.rejects(first, /load failed/);

    const retry = LazyLibs.ensure('leaflet');
    assert.equal(appended.length, 4);
    global.L = {};
    appended.slice(2).forEach(node => node.listeners.load());
    assert.equal(await retry, 'leaflet');
    assert.equal(await LazyLibs.ensure('leaflet'), 'leaflet');
    assert.equal(appended.length, 4);
  } finally {
    delete global.document;
    delete global.L;
    delete global.LazyLibs;
  }
});

test('public layout no longer preloads Leaflet; step 4 and near-viewport load it', () => {
  const layout = read('_layouts/default.html');
  assert.doesNotMatch(layout, /leaflet\/1\.9\.4/);
  assert.match(layout, /page\.url == '\/hiva\/' or page\.url == '\/screening\/'[\s\S]*?lazy-libs\.js/);

  const main = read('assets/js/questionnaire.js');
  assert.match(main, /sectionIndexForStep\(steps\[index\]\) === 3[\s\S]*?LazyLibs\?\.ensure\('leaflet'\)/);
  assert.match(read('assets/js/questionnaire-place.js'),
    /window\.LazyLibs\?\.ensure\('leaflet'\)\s*\.then\(\(\) => \{ if \(!map\.hidden\) showMap\(coordinates\); \}\)/);

  const screening = read('assets/js/screening-map.js');
  assert.match(screening, /new IntersectionObserver/);
  assert.match(screening, /rootMargin: '400px 0px'/);
  assert.match(screening, /screeningMapOnly: true/);
  assert.match(screening, /model\.createVisibilityTicker\(render, 60000, document, window\)/);
  assert.doesNotMatch(screening, /setInterval\(/, 'ticker lifecycle is delegated to the visibility-aware model helper');
});

// --- Calendar feeds -----------------------------------------------------

function feedContext(file, client) {
  let serve;
  const context = vm.createContext({
    Deno: {
      env: { get: key => ({ SUPABASE_URL: 'https://project.example', SUPABASE_SERVICE_ROLE_KEY: 'test' })[key] },
      serve(callback) { serve = callback; }
    },
    createClient: () => client,
    crypto: webcrypto,
    TextEncoder,
    Response,
    Request,
    Headers,
    URL,
    Intl,
    Date,
    console
  });
  const source = read(file).replace(/^import[^\n]*\n/, '');
  vm.runInContext(stripTypeScriptTypes(source), context);
  return serve;
}

function tomorrowTaipei() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date());
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function publicFeedClient(state) {
  const calls = [];
  const client = {
    auth: { admin: { async listUsers() { return { data: { users: [] }, error: null }; } } },
    from(table) {
      const q = { table, columns: '', lt: [], or: [], in: [], lte: [] };
      calls.push(q);
      const query = {
        select(columns) { q.columns = columns; return this; },
        eq() { return this; }, in(column, value) { q.in.push([column, value]); return this; },
        not() { return this; }, order() { return this; },
        lt(column, value) { q.lt.push([column, value]); return this; },
        lte(column, value) { q.lte.push([column, value]); return this; },
        gte() { return this; }, or(value) { q.or.push(value); return this; },
        async range() {
          if (table === 'site_content') {
            return q.columns === 'id,updated_at'
              ? { data: state.records.map(({ id, updated_at }) => ({ id, updated_at })), error: null }
              : { data: state.records, error: null };
          }
          if (table === 'site_content_occurrences') return { data: state.overrides, error: null };
          return { data: [], error: null };
        },
        then(resolve, reject) {
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        }
      };
      return query;
    }
  };
  return { client, calls };
}

test('public feed answers 304/HEAD from the fingerprint without rendering', async () => {
  const date = tomorrowTaipei();
  const state = {
    records: [{
      id: 7, title: '公開活動', summary: '摘要', event_start: date, event_end: date,
      is_all_day: true, is_published: true, recurrence_frequency: 'weekly',
      recurrence_weekdays: [0, 1, 2, 3, 4, 5, 6], updated_at: '2026-12-20T00:00:00Z',
      created_at: '2026-12-01T00:00:00Z'
    }],
    overrides: []
  };
  const { client, calls } = publicFeedClient(state);
  const serve = feedContext('supabase/functions/public-calendar-feed/index.ts', client);
  const url = 'https://project.example/functions/v1/public-calendar-feed';
  const fullQueries = () => calls.filter(call => call.table === 'site_content' && call.columns !== 'id,updated_at').length;

  const first = await serve(new Request(url));
  assert.equal(first.status, 200);
  assert.match(await first.text(), /SUMMARY:公開活動/);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  assert.equal(fullQueries(), 1);
  const windowed = calls.find(call => call.table === 'site_content');
  assert.equal(windowed.lt[0][0], 'event_start');
  assert.match(windowed.or[0], /event_end\.gte\./);
  const overrideQuery = calls.find(call => call.table === 'site_content_occurrences' && call.in.length);
  assert.equal(JSON.stringify(overrideQuery.in), JSON.stringify([['series_id', [7]]]));
  assert.equal(overrideQuery.lte[0][0], 'occurrence_date');

  const notModified = await serve(new Request(url, { headers: { 'if-none-match': etag } }));
  assert.equal(notModified.status, 304);
  assert.equal(fullQueries(), 1);

  const head = await serve(new Request(url, { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('etag'), etag);
  assert.equal(fullQueries(), 1);

  state.records[0].updated_at = '2026-12-20T01:00:00Z';
  const changed = await serve(new Request(url, { headers: { 'if-none-match': etag } }));
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get('etag'), etag);
  assert.equal(fullQueries(), 2);
});

test('staff feed validates the token before any 304 and skips rendering on match', async () => {
  const token = 'f'.repeat(64);
  const digest = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const tokenHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const date = tomorrowTaipei();
  const state = { revoked: false };
  const calls = [];
  const client = {
    auth: { admin: { async getUserById() { return { data: { user: { id: 'staff-1', updated_at: '2026-10-20T00:00:00Z', user_metadata: {} } }, error: null }; } } },
    from(table) {
      const q = { table, columns: '', filters: {}, or: [] };
      calls.push(q);
      return {
        select(columns) { q.columns = columns; return this; },
        eq(key, value) { q.filters[key] = value; return this; },
        is() { return this; }, in() { return this; }, order() { return this; },
        lt() { return this; }, gte() { return this; }, lte() { return this; },
        or(value) { q.or.push(value); return this; },
        async maybeSingle() {
          if (table === 'staff_calendar_feeds') {
            return { data: !state.revoked && q.filters.token_hash === tokenHash ? { user_id: 'staff-1' } : null, error: null };
          }
          return { data: { nickname: '林', account_role: 'screener', approval_status: 'approved', privacy_consent_at: '2026-10-20' }, error: null };
        },
        async range() {
          if (table === 'site_content_occurrences') return { data: [], error: null };
          const record = {
            id: 3, content_type: 'event', title: '已發布活動', event_start: date, event_end: date,
            is_all_day: true, is_published: true, updated_at: '2026-10-20T00:00:00Z'
          };
          return { data: q.columns === 'id,updated_at' ? [{ id: 3, updated_at: record.updated_at }] : [record], error: null };
        }
      };
    }
  };
  const serve = feedContext('supabase/functions/staff-calendar-feed/index.ts', client);
  const url = `https://project.example/functions/v1/staff-calendar-feed?token=${token}`;
  const fullQueries = () => calls.filter(call => call.table === 'site_content' && call.columns !== 'id,updated_at').length;

  const first = await serve(new Request(url));
  assert.equal(first.status, 200);
  assert.match(await first.text(), /SUMMARY:已發布活動/);
  const etag = first.headers.get('etag');
  assert.match(calls.find(call => call.table === 'site_content').or[0], /content_type\.eq\.news/);
  assert.equal(fullQueries(), 1);

  const notModified = await serve(new Request(url, { headers: { 'if-none-match': etag } }));
  assert.equal(notModified.status, 304);
  assert.equal(fullQueries(), 1);

  state.revoked = true;
  const revoked = await serve(new Request(url, { headers: { 'if-none-match': etag } }));
  assert.equal(revoked.status, 404);
});
