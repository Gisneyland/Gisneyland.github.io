const assert = require('node:assert/strict');
const test = require('node:test');
const calendar = require('../assets/js/calendar-model.js');
const model = require('../assets/js/screening-map-model.js');

const center = { name: '風城部屋', latitude: 24.8035879, longitude: 120.9718535 };
const at = text => model.taipeiTime(text);
// 2026-12-18 is a Friday; fallback hours are Tue–Sat 14:00–22:00.
const fridayAfternoon = at('2026-12-18T15:00');

function slot(overrides = {}) {
  return {
    date: '2027-01-20', startTime: '20:00', endTime: '22:00',
    newStartTime: null, newEndTime: null, cancelled: false, note: '',
    place: { label: '獅子亭（竹南頭份運動公園）', coordinates: [120.8881885, 24.6895851] },
    ...overrides
  };
}

function record(overrides = {}) {
  return {
    id: 'event-1', content_type: 'event', title: '校園篩檢', location: '某大學',
    is_published: true, show_on_screening_map: true,
    is_all_day: false, event_start: '2026-12-25', event_end: '2026-12-25',
    event_start_at: '2026-12-25T10:00:00+08:00', event_end_at: '2026-12-25T12:00:00+08:00',
    location_latitude: 24.79, location_longitude: 120.99,
    recurrence_frequency: null, recurrence_weekdays: [], recurrence_ordinal: null,
    recurrence_weekday: null, recurrence_until: null, occurrence_overrides: [],
    ...overrides
  };
}

test('countdown uses minutes, hours, then days without seconds', () => {
  const now = at('2026-12-18T15:00');
  assert.equal(model.countdownLabel(at('2026-12-18T15:30'), at('2026-12-18T17:00'), now), '還有 30 分鐘');
  assert.equal(model.countdownLabel(at('2026-12-18T15:01'), at('2026-12-18T17:00'), now), '還有 1 分鐘');
  assert.equal(model.countdownLabel(at('2026-12-18T18:00'), at('2026-12-18T20:00'), now), '還有 3 小時');
  assert.equal(model.countdownLabel(at('2026-12-19T15:00'), at('2026-12-19T17:00'), now), '還有 1 天');
  assert.equal(model.countdownLabel(at('2026-12-20T18:00'), at('2026-12-20T20:00'), now), '還有 2 天 3 小時');
  assert.equal(model.countdownLabel(at('2027-01-20T20:00'), at('2027-01-20T22:00'), now), '還有 33 天 5 小時');
});

test('countdown reports in-progress and all-day sessions', () => {
  const now = at('2026-12-18T15:00');
  assert.equal(model.countdownLabel(at('2026-12-18T14:00'), at('2026-12-18T22:00'), now), '進行中，至 22:00');
  assert.equal(model.countdownLabel(at('2026-12-18'), at('2026-12-19'), now, true), '進行中');
  assert.equal(model.countdownLabel(at('2026-12-19'), at('2026-12-20'), now, true), '明天');
  assert.equal(model.countdownLabel(at('2026-12-25'), at('2026-12-26'), now, true), '還有 7 天');
});

test('center with missing coordinates is excluded from the map', () => {
  const entries = model.collectPlaces({
    center: { ...center, latitude: null }, settings: { schedule: [], exceptions: [] },
    holidays: [], slots: [], records: [], now: fridayAfternoon, calendar
  });
  assert.deepEqual(entries, []);
});

test('center is open during opening hours with an until-close label', () => {
  const entry = model.centerEntry({
    center, settings: { schedule: [], exceptions: [] }, holidays: [], now: fridayAfternoon, calendar
  });
  assert.equal(entry.state, 'open');
  assert.equal(entry.statusLabel, '營業中，可篩檢至 22:00');
  assert.equal(entry.countdownLabel, '進行中，至 22:00');
  assert.equal(entry.latitude, center.latitude);
  assert.equal(entry.longitude, center.longitude);
});

test('center counts down to today, then skips closed days', () => {
  const beforeOpen = model.centerEntry({
    center, settings: { schedule: [], exceptions: [] }, holidays: [],
    now: at('2026-12-18T10:00'), calendar
  });
  assert.equal(beforeOpen.state, 'upcoming');
  assert.equal(beforeOpen.statusLabel, '下次營業：今天 14:00');
  assert.equal(beforeOpen.countdownLabel, '還有 4 小時');

  // Saturday after close: Sunday and Monday are closed in the fallback.
  const afterClose = model.centerEntry({
    center, settings: { schedule: [], exceptions: [] }, holidays: [],
    now: at('2026-12-19T23:00'), calendar
  });
  assert.match(afterClose.statusLabel, /^下次營業：12月22日/);
  assert.equal(afterClose.countdownLabel, '還有 2 天 15 小時');
});

test('center respects exceptions and public holidays', () => {
  const settings = {
    schedule: [{ weekday: 5, is_closed: false, opens_at: '14:00:00', closes_at: '22:00:00' }],
    exceptions: [{ date: '2026-12-18', is_closed: true, opens_at: '14:00:00', closes_at: '22:00:00', note: '休館' }]
  };
  const exceptionDay = model.centerEntry({ center, settings, holidays: [], now: fridayAfternoon, calendar });
  assert.notEqual(exceptionDay.state, 'open');
  // Friday is closed by exception; Saturday fallback hours apply.
  assert.equal(exceptionDay.statusLabel, '下次營業：明天 14:00');

  const holiday = model.centerEntry({
    center, settings: { schedule: settings.schedule, exceptions: [] },
    holidays: ['2026-12-18'], now: fridayAfternoon, calendar
  });
  assert.notEqual(holiday.state, 'open');

  // An explicit exception opening wins over the holiday closure.
  const exceptionOpen = model.centerEntry({
    center,
    settings: {
      schedule: settings.schedule,
      exceptions: [{ date: '2026-12-18', is_closed: false, opens_at: '10:00:00', closes_at: '18:00:00', note: '' }]
    },
    holidays: ['2026-12-18'], now: fridayAfternoon, calendar
  });
  assert.equal(exceptionOpen.state, 'open');
  assert.equal(exceptionOpen.statusLabel, '營業中，可篩檢至 18:00');
});

test('center does not guess hours when settings failed to load', () => {
  const entry = model.centerEntry({ center, settings: null, holidays: [], now: fridayAfternoon, calendar });
  assert.equal(entry.state, 'unknown');
  assert.equal(entry.statusLabel, '營業時間請以公告為準');
  assert.equal(entry.countdownLabel, '');
  assert.equal(entry.startAt, null);
});

test('outreach keeps only the next session per place and swaps coordinates', () => {
  const entries = model.outreachEntries([
    slot({ date: '2027-02-17' }),
    slot({ date: '2027-01-20' }),
    slot({ date: '2026-12-16' }),
    slot({ date: '2026-12-19', cancelled: true })
  ], fridayAfternoon);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, '獅子亭（竹南頭份運動公園）');
  assert.equal(entries[0].latitude, 24.6895851);
  assert.equal(entries[0].longitude, 120.8881885);
  assert.equal(entries[0].countdownLabel, '還有 33 天 5 小時');
});

test('coordinate validation rejects missing values but allows valid zero-axis coordinates', () => {
  for (const value of [null, undefined, '', '   ', 'not-a-number', NaN, Infinity]) {
    assert.equal(model.validCoordinates(value, 120.9), false, `latitude ${String(value)}`);
    assert.equal(model.validCoordinates(24.7, value), false, `longitude ${String(value)}`);
  }
  assert.equal(model.validCoordinates(91, 120), false);
  assert.equal(model.validCoordinates(24, 181), false);
  assert.equal(model.validCoordinates(0, 120.9), true);
  assert.equal(model.validCoordinates(24.7, 0), true);
  assert.equal(model.validCoordinates('24.7', '120.9'), true);
  assert.equal(model.validCoordinates(0, 0), false);
});

test('outreach drops missing or invalid coordinates and notes time changes', () => {
  const entries = model.outreachEntries([
    slot({ place: { label: '無座標', coordinates: [] } }),
    slot({ place: { label: '缺緯度', coordinates: [120.9, null] } }),
    slot({ place: { label: '空緯度', coordinates: [120.9, ''] } }),
    slot({ place: { label: '座標顛倒', coordinates: [24.68, 120.88] } }),
    slot({ newStartTime: '19:00', newEndTime: '21:00', note: '請攜帶健保卡' })
  ], fridayAfternoon);
  assert.equal(entries.length, 1);
  assert.match(entries[0].note, /時間已調整，原定 20:00–22:00/);
  assert.match(entries[0].note, /請攜帶健保卡/);
  assert.match(entries[0].dateLabel, /19:00–21:00/);
});

test('events need the flag, publication and coordinates', () => {
  const entries = model.eventEntries([
    record(),
    record({ id: 'off', show_on_screening_map: false }),
    record({ id: 'draft', is_published: false }),
    record({ id: 'no-coords', location_latitude: null, location_longitude: null }),
    record({ id: 'past', event_start: '2026-12-01', event_end: '2026-12-01', event_start_at: '2026-12-01T10:00:00+08:00', event_end_at: '2026-12-01T12:00:00+08:00' })
  ], fridayAfternoon, calendar);
  assert.deepEqual(entries.map(entry => entry.id), ['event-event-1']);
  assert.equal(entries[0].name, '某大學');
  assert.equal(entries[0].title, '校園篩檢');
});

test('recurring events show the next non-cancelled occurrence', () => {
  const recurring = record({
    event_start: '2026-12-11', event_end: '2026-12-11',
    event_start_at: '2026-12-11T10:00:00+08:00', event_end_at: '2026-12-11T12:00:00+08:00',
    recurrence_frequency: 'weekly', recurrence_weekdays: [5], recurrence_until: '2027-01-29',
    occurrence_overrides: [{ occurrence_date: '2026-12-18', is_cancelled: true, fields: {} }]
  });
  const entries = model.eventEntries([recurring], at('2026-12-18T09:00'), calendar);
  assert.equal(entries.length, 1);
  assert.equal(model.dateKey(entries[0].startAt), '2026-12-25');
});

test('all-day flagged events keep date-only labels', () => {
  const entries = model.eventEntries([record({
    is_all_day: true, event_start_at: null, event_end_at: null
  })], fridayAfternoon, calendar);
  assert.equal(entries[0].allDay, true);
  assert.match(entries[0].dateLabel, /整天/);
  assert.equal(entries[0].countdownLabel, '還有 7 天');
});

test('collectPlaces puts the open center first, then by next session', () => {
  const entries = model.collectPlaces({
    center, settings: { schedule: [], exceptions: [] }, holidays: [],
    slots: [slot({ date: '2026-12-18', startTime: '14:00', endTime: '22:00' })],
    records: [record()],
    now: fridayAfternoon, calendar
  });
  assert.deepEqual(entries.map(entry => entry.kind), ['center', 'outreach', 'event']);
});

test('collectPlaces sorts a closed center by its next opening', () => {
  const entries = model.collectPlaces({
    center, settings: { schedule: [], exceptions: [] }, holidays: [],
    slots: [slot({ date: '2026-12-19', startTime: '20:00', endTime: '22:00' })],
    records: [],
    now: at('2026-12-19T23:00'), calendar
  });
  // Outreach is in the past by then, so only the center remains.
  assert.deepEqual(entries.map(entry => entry.kind), ['center']);

  const sooner = model.collectPlaces({
    center, settings: { schedule: [], exceptions: [] }, holidays: [],
    slots: [slot({ date: '2026-12-20', startTime: '20:00', endTime: '22:00' })],
    records: [],
    now: at('2026-12-19T23:00'), calendar
  });
  assert.deepEqual(sooner.map(entry => entry.kind), ['outreach', 'center']);
});

test('navigation URL carries coordinates', () => {
  assert.equal(
    model.navigationUrl(24.8035879, 120.9718535),
    'https://www.google.com/maps/dir/?api=1&destination=24.8035879,120.9718535'
  );
});


test('visibility ticker stops while hidden and resumes with one immediate refresh', () => {
  const listeners = new Map();
  const documentRef = {
    hidden: false,
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); }
  };
  let nextId = 0;
  const active = new Map();
  const timers = {
    setInterval(fn, delay) { const id = ++nextId; active.set(id, { fn, delay }); return id; },
    clearInterval(id) { active.delete(id); }
  };
  let renders = 0;
  const ticker = model.createVisibilityTicker(() => { renders += 1; }, 60000, documentRef, timers);
  assert.equal(active.size, 1, 'one timer while visible');
  assert.equal(renders, 0, 'no eager render on initialization');

  documentRef.hidden = true;
  listeners.get('visibilitychange')();
  assert.equal(active.size, 0, 'timer is cleared while hidden');

  documentRef.hidden = false;
  listeners.get('visibilitychange')();
  assert.equal(renders, 1, 'one immediate refresh when visible again');
  assert.equal(active.size, 1, 'exactly one timer resumes');

  listeners.get('visibilitychange')();
  assert.equal(renders, 2, 'each visible transition refreshes once');
  assert.equal(active.size, 1, 'repeated visibility events do not duplicate timers');

  ticker.stop();
  assert.equal(active.size, 0, 'stop clears timer');
  assert.equal(listeners.size, 0, 'stop removes visibility listener');
});
