const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const { webcrypto } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/public-calendar-feed/index.ts'), 'utf8')
  .replace(/^import[^\n]*\n/, '');

function handler({ users, records, changes = [], changeError = false, overrides = [], occurrenceError = false, authError = false, authErrorPage = null }) {
  let serve;
  const changeBounds = {};
  const authRequests = [];
  const authUsers = Object.entries(users).map(([id, user]) => ({ id, ...user }));
  const mockClient = {
    auth: { admin: { async listUsers({ page = 1, perPage = 100 } = {}) {
      authRequests.push({ page, perPage });
      const start = (page - 1) * perPage;
      return { data: { users: authUsers.slice(start, start + perPage) }, error: authError || page === authErrorPage ? new Error('unavailable') : null };
    } } },
    from(table) {
      const filters = {};
      const query = {
        select(columns) {
          if (table === 'outreach_slot_changes') changeBounds.columns = columns;
          return this;
        },
        eq(key, value) { filters[key] = value; return this; },
        in() { return this; }, not() { return this; }, order() { return this; },
        lt() { return this; }, or() { return this; },
        gte(key, value) { if (table === 'outreach_slot_changes') changeBounds.start = value; return this; },
        lte(key, value) { if (table === 'outreach_slot_changes') changeBounds.end = value; return this; },
        then(resolve) {
          resolve({ data: Object.keys(users).map(user_id => ({ user_id })), error: null });
        },
        async range(from, to) {
          if (table === 'outreach_slot_changes') return { data: changes.slice(from, to + 1), error: changeError ? new Error('unavailable') : null };
          if (table === 'site_content_occurrences') return { data: overrides, error: occurrenceError ? new Error('unavailable') : null };
          return { data: records.filter(record => record.is_published === filters.is_published), error: null };
        }
      };
      return query;
    }
  };
  const context = vm.createContext({
    Deno: { env: { get: key => ({ SUPABASE_URL: 'https://project.example', SUPABASE_SERVICE_ROLE_KEY: 'test' })[key] }, serve(callback) { serve = callback; } },
    createClient: () => mockClient,
    crypto: webcrypto, TextEncoder, Response, Request, Headers, URL, Intl, Date, console
  });
  vm.runInContext(stripTypeScriptTypes(source), context);
  serve.changeBounds = changeBounds;
  serve.authRequests = authRequests;
  return serve;
}

const plan = name => ({ screening_preferences: { rules: [
  { frequency: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6], name, startTime: '09:00', endTime: '10:00', place: { label: '風城部屋', coordinates: [120.97, 24.8] } }
] } });

test('public outreach reads exclude the staff audit identifier', () => {
  const migration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202611080014_outreach_slot_changes.sql'), 'utf8');
  const grant = migration.match(/grant select\s*\(([\s\S]*?)\)\s*on table public\.outreach_slot_changes to anon, authenticated;/i);
  assert.ok(grant);
  assert.doesNotMatch(grant[1], /\bupdated_by\b/i);
});

test('occurrence audit timestamps are readable only by authenticated staff', () => {
  const migration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/202611080013_event_occurrences.sql'), 'utf8');
  const publicGrant = migration.match(/grant select\s*\(([\s\S]*?)\)\s*on table public\.site_content_occurrences to anon, authenticated;/i);
  assert.ok(publicGrant);
  assert.doesNotMatch(publicGrant[1], /\bupdated_(?:at|by)\b/i);
  assert.match(migration, /grant select\s*\(\s*updated_at\s*\)\s*on table public\.site_content_occurrences to authenticated;/i);
});

function tomorrowTaipei() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date());
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

test('the public feed merges outreach slots without screener identity and links to the site calendar', async () => {
  const serve = handler({
    users: {
      a: { user_metadata: { nickname: '林小明', ...plan('林的私人安排') } },
      b: { user_metadata: { nickname: '王小華', ...plan('王的私人安排') } }
    },
    records: [{ id: 3, title: '公開活動', event_start: '2099-01-01', event_end: '2099-01-01', is_all_day: true, is_published: true }]
  });

  const response = await serve(new Request('https://project.example/functions/v1/public-calendar-feed'));
  assert.equal(serve.changeBounds.columns, 'slot_date, start_time, end_time, place_label, is_cancelled, new_start_time, new_end_time, note, updated_at');
  const calendar = (await response.text()).replace(/\r\n /g, '');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /public/);
  assert.match(calendar, /SUMMARY:外展篩檢・風城部屋/);
  assert.match(calendar, /URL:https:\/\/gisneyland\.github\.io\/activity\//);
  assert.match(calendar, /GEO:24\.8;120\.97/);
  assert.doesNotMatch(calendar, /林|王|私人安排/);
  const slots = calendar.match(/SUMMARY:外展篩檢/g) || [];
  const dates = new Set(calendar.match(/UID:outreach-[0-9a-f]+/g));
  assert.equal(slots.length, dates.size);
  assert.ok(slots.length > 20);
});

test('old recurring events still reach the public feed and override failures return unavailable', async () => {
  const users = { a: { user_metadata: plan('私人') } };
  const record = {
    id: 8, content_type: 'event', title: '長期活動', event_start: '2000-01-05', event_end: '2000-01-05',
    recurrence_frequency: 'weekly', recurrence_weekdays: [0, 1, 2, 3, 4, 5, 6], is_published: true
  };
  const serve = handler({ users, records: [record] });
  const calendar = await (await serve(new Request('https://project.example/x'))).text();
  assert.match(calendar, /SUMMARY:長期活動/);
  const unavailable = await handler({ users, records: [record], occurrenceError: true })(
    new Request('https://project.example/x')
  );
  assert.equal(unavailable.status, 503);
});

test('public changes cancel or move a slot in both the calendar feed and the JSON list', async () => {
  const users = { a: { user_metadata: plan('私人') } };
  const probe = await handler({ users, records: [] })(new Request('https://project.example/x?format=json'));
  const [first, second] = (await probe.json()).outreach;
  assert.equal(probe.headers.get('content-type').startsWith('application/json'), true);
  const changes = [
    { slot_date: first.date, start_time: '09:00:00', end_time: '10:00:00', place_label: '風城部屋', is_cancelled: true, note: '天候不佳', updated_at: '2026-12-06T00:00:00Z' },
    { slot_date: second.date, start_time: '09:00:00', end_time: '10:00:00', place_label: '風城部屋', is_cancelled: false, new_start_time: '13:00:00', new_end_time: '15:00:00', note: null, updated_at: '2026-12-06T00:00:00Z' }
  ];
  const serve = handler({ users, records: [], changes });
  const list = (await (await serve(new Request('https://project.example/x?format=json'))).json()).outreach;
  assert.equal(list[0].cancelled, true);
  assert.equal(list[0].note, '天候不佳');
  assert.equal(list[1].newStartTime, '13:00');
  assert.equal(list[2].cancelled, false);
  assert.doesNotMatch(JSON.stringify(list), /私人/);

  const calendar = (await (await serve(new Request('https://project.example/x'))).text()).replace(/\r\n /g, '');
  assert.match(calendar, /SUMMARY:已取消：外展篩檢・風城部屋/);
  assert.match(calendar, /STATUS:CANCELLED/);
  assert.match(calendar, /時間已調整，原定 09:00–10:00/);
  assert.match(calendar, /DTSTART:\d{8}T050000Z/);
});

test('malformed rules are skipped and Auth lookup failures make the feed unavailable', async () => {
  const preferences = plan('有效安排');
  preferences.screening_preferences.rules.unshift(null, 'invalid');
  const users = { a: { user_metadata: preferences } };
  const records = [{ id: 8, title: '公開活動', event_start: '2099-01-01', event_end: '2099-01-01', is_all_day: true, is_published: true }];
  const valid = await handler({ users, records })(new Request('https://project.example/x?format=json'));
  assert.equal(valid.status, 200);
  assert.ok((await valid.json()).outreach.length > 0);

  const unavailable = await handler({ users, records, authError: true })(new Request('https://project.example/x?format=json'));
  assert.equal(unavailable.status, 503);
});

test('public outreach changes are paginated beyond the API row limit', async () => {
  const users = { a: { user_metadata: plan('私人') } };
  const baseline = await handler({ users, records: [] })(new Request('https://project.example/x?format=json'));
  const [first] = (await baseline.json()).outreach;
  const changes = Array.from({ length: 500 }, (_value, index) => ({
    slot_date: first.date, start_time: '00:00:00', end_time: '00:01:00', place_label: `無關${index}`
  }));
  changes.push({
    slot_date: first.date, start_time: '09:00:00', end_time: '10:00:00', place_label: '風城部屋',
    is_cancelled: true, updated_at: '2026-12-06T00:00:00Z'
  });
  const serve = handler({ users, records: [], changes });
  const response = await serve(new Request('https://project.example/x?format=json'));
  const list = (await response.json()).outreach;
  assert.equal(list[0].cancelled, true);
  assert.equal(serve.changeBounds.start <= first.date, true);
  assert.equal(serve.changeBounds.end >= first.date, true);
});

test('public event timestamps use the newest series or occurrence update', async () => {
  const date = tomorrowTaipei();
  const record = {
    id: 11, content_type: 'event', title: '更新活動', event_start: date, event_end: date,
    recurrence_frequency: 'weekly', recurrence_weekdays: [0, 1, 2, 3, 4, 5, 6], is_published: true,
    updated_at: '2099-01-02T00:00:00Z', created_at: '2026-12-01T00:00:00Z'
  };
  const serve = handler({
    users: { a: { user_metadata: {} } }, records: [record],
    overrides: [{ series_id: 11, occurrence_date: date, fields: {}, updated_at: '2099-01-01T00:00:00Z' }]
  });
  const calendar = await (await serve(new Request('https://project.example/x'))).text();
  assert.match(calendar, /DTSTAMP:20990102T000000Z/);
});

test('public feed accepts occurrence timestamp overrides without date overrides', async () => {
  const date = tomorrowTaipei();
  const record = {
    id: 12, content_type: 'event', title: '部分時間覆寫', event_start: date, event_end: null, is_all_day: false,
    recurrence_frequency: 'weekly', recurrence_weekdays: [0, 1, 2, 3, 4, 5, 6], is_published: true
  };
  const serve = handler({
    users: { a: { user_metadata: {} } },
    records: [record],
    overrides: [{
      series_id: 12, occurrence_date: date,
      fields: { event_start_at: `${date}T02:00:00Z`, event_end_at: `${date}T03:00:00Z` }
    }]
  });
  const response = await serve(new Request('https://project.example/x'));
  assert.equal(response.status, 200);
  assert.match(await response.text(), /DTSTART:\d{8}T020000Z/);
});

test('Auth user lookup paginates in bounded batches and resolves all approved profiles', async () => {
  const users = Object.fromEntries(Array.from({ length: 101 }, (_value, index) => [
    `user-${index}`, { user_metadata: {} }
  ]));
  const serve = handler({ users, records: [] });
  const response = await serve(new Request('https://project.example/x?format=json'));
  assert.equal(response.status, 200);
  assert.deepEqual(serve.authRequests, [
    { page: 1, perPage: 100 },
    { page: 2, perPage: 100 }
  ]);
});

test('a later Auth pagination failure fails the public feed closed', async () => {
  const users = Object.fromEntries(Array.from({ length: 101 }, (_value, index) => [
    `user-${index}`, { user_metadata: {} }
  ]));
  const serve = handler({ users, records: [], authErrorPage: 2 });
  const response = await serve(new Request('https://project.example/x?format=json'));
  assert.equal(response.status, 503);
  assert.deepEqual(serve.authRequests, [
    { page: 1, perPage: 100 },
    { page: 2, perPage: 100 }
  ]);
});
