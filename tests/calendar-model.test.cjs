const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const model = require('../assets/js/calendar-model.js');

test('legacy events remain all-day with inclusive final date', () => {
  const event = model.recordEvent({ id: 'old', content_type: 'event', event_start: '2026-10-18', event_end: '2026-10-20' });
  assert.equal(event.allDay, true);
  assert.equal(event.end, '2026-10-21');
});

test('timed events preserve Taipei wall clock and support overnight schedules', () => {
  const payload = model.timedPayload('2026-10-18', '23:30', '2026-10-19', '01:00');
  const event = model.recordEvent({ id: 'timed', content_type: 'event', event_start: '2026-10-18', is_all_day: false, ...payload });
  assert.equal(event.start, '2026-10-18T23:30');
  assert.equal(event.end, '2026-10-19T01:00');
  assert.equal(event.allDay, false);
  assert.equal(model.icsTimestamp(payload.event_start_at), '20261018T153000Z');
  assert.throws(() => model.timedPayload('2026-10-18', '12:00', '2026-10-18', '12:00'));
});

test('recurring events expand weekly and monthly rules until the cutoff date', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const weekly = { id: 'w', content_type: 'event', event_start: '2026-12-16', event_end: '2026-12-16', recurrence_frequency: 'weekly', recurrence_weekdays: [3], recurrence_until: '2027-01-06' };
  assert.deepEqual(model.recordEvents(weekly, now).map(event => event.start), ['2026-12-16', '2026-12-23', '2026-12-30', '2027-01-06']);
  const timed = { ...weekly, ...model.timedPayload('2026-12-16', '17:00', '2026-12-16', '21:00'), is_all_day: false };
  const last = model.recordEvents(timed, now).at(-1);
  assert.equal(last.start, '2027-01-06T17:00');
  assert.equal(last.end, '2027-01-06T21:00');
  const monthly = { id: 'm', content_type: 'event', event_start: '2026-12-31', recurrence_frequency: 'monthly', recurrence_ordinal: -1, recurrence_weekday: 4, recurrence_until: '2027-02-28' };
  assert.deepEqual(model.recordEvents(monthly, now).map(event => event.start), ['2026-12-31', '2027-01-28', '2027-02-25']);
  assert.equal(model.recurrenceLabel(monthly), '每月最後一個星期四，至 2027-02-28 止');
  assert.equal(model.recordEvents({ id: 'one', content_type: 'event', event_start: '2026-12-16' }, now).length, 1);
});

test('recurring events are announced one quarter ahead and open the next quarter 30 days before it ends', () => {
  const series = { id: 's', content_type: 'event', event_start: '2026-10-07', recurrence_frequency: 'weekly', recurrence_weekdays: [3] };
  assert.equal(model.announcementLimit(new Date('2026-11-01T00:00:00Z')), '2026-12-31');
  assert.equal(model.announcementLimit(new Date('2026-12-01T00:00:00Z')), '2027-03-31');
  assert.equal(model.recordEvents(series, new Date('2026-11-01T00:00:00Z')).at(-1).start, '2026-12-30');
  assert.equal(model.recordEvents(series, new Date('2026-12-01T00:00:00Z')).at(-1).start, '2027-03-31');
});

test('occurrence overrides cancel or change a single occurrence and keep the rest of the series', () => {
  const series = {
    id: 's', content_type: 'event', title: '桌遊', event_start: '2026-12-02', event_end: '2026-12-02', is_all_day: false,
    ...model.timedPayload('2026-12-02', '19:00', '2026-12-02', '21:00'),
    recurrence_frequency: 'weekly', recurrence_weekdays: [3], recurrence_until: '2026-12-23',
    occurrence_overrides: [
      { occurrence_date: '2026-12-09', is_cancelled: true, fields: {} },
      { occurrence_date: '2026-12-16', is_cancelled: false, fields: { title: '聖誕桌遊', ...model.timedPayload('2026-12-16', '18:00', '2026-12-16', '22:00'), is_all_day: false, event_start: '2026-12-16', event_end: '2026-12-16' } }
    ]
  };
  const events = model.recordEvents(series, new Date('2026-12-01T00:00:00Z'));
  assert.deepEqual(events.map(event => event.title), ['桌遊', '已取消：桌遊', '聖誕桌遊', '桌遊']);
  assert.equal(events[1].extendedProps.cancelled, true);
  assert.equal(events[2].start, '2026-12-16T18:00');
  assert.equal(events[3].start, '2026-12-23T19:00');
});

test('single-day closures and extra opening override schedule and holidays', () => {
  assert.equal(model.openingForDate('2026-10-20', [], [{ date: '2026-10-20', is_closed: true }], false).closed, true);
  const opening = model.openingForDate('2026-10-18', [], [{ date: '2026-10-18', is_closed: false, opens_at: '08:00:00', closes_at: '12:00:00' }], true);
  assert.equal(opening.start, '08:00');
  assert.equal(opening.closed, false);
  assert.equal(model.openingForDate('2026-10-20', [], [], true).closed, true);
});

test('calendar closure badges and hover labels retain the full title and date', async () => {
  let options;
  const FullCalendar = { Calendar: class {
    constructor(element, config) { options = config; }
    render() {}
  } };
  const document = {
    addEventListener() {},
    getElementById(id) { return id === 'activity-calendar' ? {} : null; },
    createElement() {
      return {
        attributes: {},
        classList: { add() {} },
        setAttribute(name, value) { this.attributes[name] = value; }
      };
    }
  };
  const context = vm.createContext({
    window: { FullCalendar }, FullCalendar, document,
    localStorage: { getItem() { return null; } }, console
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../assets/js/content.js'), 'utf8'), context);
  await vm.runInContext('initializeActivityCalendar()', context);

  for (const [kind, title, description, expected] of [
    ['opening-closure', '休館 · 設備維修', '設備維修', '休館 · 設備維修'],
    ['opening-closure', '休館', '休館', '休館'],
    ['government-makeup-workday', '補班（補班）', '補班', '補班']
  ]) {
    const event = { title, startStr: '2026-10-20', extendedProps: { kind, description } };
    const badge = options.eventContent({ event }).domNodes[0];
    assert.equal(badge.textContent, expected);
    assert.equal(badge.title, expected);
    assert.equal(badge.attributes['aria-label'], expected);
    const el = { attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } };
    options.eventDidMount({ event, el });
    assert.equal(el.title, `${expected}：2026年10月20日`);
    assert.equal(el.attributes['aria-label'], el.title);
  }
});

test('navigation labels follow the selected period; stream time uses the current clock', () => {
  const now = new Date('2026-10-18T05:03:00+08:00');
  assert.deepEqual(model.navigationLabels('dayGridMonth', '2028-03-01', now), { title: '2028年', today: '3月' });
  assert.equal(model.navigationLabels('timeGridDay', '2028-03-01', now).today, '1日');
  assert.equal(model.navigationLabels('listMonth', '2026-10-18', now).today, '5時3分');
  assert.equal(model.navigationLabels('listWeek', '2028-03-01', now).today, '第10週');
  assert.equal(model.calendarWeek('2026-10-19'), 43);
  assert.equal(model.calendarWeek('2026-10-18'), 43);
});

test('stream splits overnight activities and treats midnight endings as exclusive', () => {
  const overnight = { start: '2026-10-18T23:30', end: '2026-10-19T01:00', allDay: false };
  const midnight = { start: '2026-10-18T20:00', end: '2026-10-19T00:00', allDay: false };
  assert.equal(model.eventsForDate([overnight, midnight], '2026-10-19').length, 1);
  assert.equal(model.eventTimeLabel(overnight, '2026-10-18'), '23:30–24:00');
  assert.equal(model.eventTimeLabel(overnight, '2026-10-19'), '00:00–01:00');
  assert.equal(model.eventsForDate([{ start: '2026-10-18', end: '2026-10-19', allDay: true }], '2026-10-19').length, 0);
});

test('ICS exports timed UTC, inclusive all-day dates, coordinates and opening exceptions', async () => {
  let captured;
  const tables = {
    site_content: [
      { id: 'timed', content_type: 'event', title: 'Timed', event_start: '2026-10-18', event_end: '2026-10-19', is_all_day: false, event_start_at: '2026-10-18T15:30:00Z', event_end_at: '2026-10-18T17:00:00Z', location_latitude: 25.033, location_longitude: 121.5654 },
      { id: 'legacy', content_type: 'event', title: 'All day', event_start: '2026-10-18', event_end: '2026-10-19' }
    ],
    site_opening_schedule: [],
    site_opening_exceptions: [
      { date: '2026-10-18', is_closed: false, opens_at: '08:00', closes_at: '12:00', note: 'Extra opening' },
      { date: '2026-10-20', is_closed: true }
    ]
  };
  const client = { from(table) { const q = { select() { return q; }, eq() { return q; }, lt() { return q; }, gte() { return q; }, lte() { return q; }, in() { return q; }, or() { return q; }, limit() { return q; }, order() { return q; }, range() { return Promise.resolve({ data: tables[table], error: null }); }, then(resolve) { return Promise.resolve({ data: tables[table], error: null }).then(resolve); } }; return q; } };
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-10-17T21:03:00Z'])); }
  }
  class ObjectURL extends URL {
    static createObjectURL(blob) { captured = blob; return 'blob:test'; }
    static revokeObjectURL() {}
  }
  const status = { textContent: '' };
  const context = vm.createContext({
    window: { SiteCalendarModel: model, questionnaireSupabase: client, setTimeout() {}, location: { origin: 'https://example.test' } },
    document: { addEventListener() {}, getElementById() { return { disabled: false }; }, createElement() { return { click() {}, remove() {} }; }, body: { append() {} } },
    fetch: async () => ({ ok: true, json: async () => [] }),
    Date: FixedDate, URL: ObjectURL, Blob, TextEncoder, console, status
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../assets/js/content.js'), 'utf8'), context);
  await vm.runInContext('exportActivityCalendar(status)', context);
  assert.match(status.textContent, /已匯出/);
  const text = (await captured.text()).replaceAll('\r\n ', '');
  const blocks = text.split('BEGIN:VEVENT');
  const timed = blocks.find(block => block.includes('UID:activity-timed@'));
  const allDay = blocks.find(block => block.includes('UID:activity-legacy@'));
  const opening = blocks.find(block => block.includes('UID:opening-2026-10-18@'));
  assert.match(timed, /DTSTART:20261018T153000Z/);
  assert.match(timed, /DTEND:20261018T170000Z/);
  assert.match(timed, /GEO:25.033;121.5654/);
  assert.match(allDay, /DTEND;VALUE=DATE:20261020/);
  assert.match(opening, /DTSTART:20261018T000000Z/);
  assert.match(opening, /DTEND:20261018T040000Z/);
  assert.ok(!text.includes('UID:opening-2026-10-20@'));
});
test('published activities reach the calendar with a titled label', async () => {
  let options;
  const FullCalendar = { Calendar: class { constructor(element, config) { options = config; } render() {} } };
  const record = { id: 'a1', content_type: 'event', title: '彩虹文化祭', event_start: '2026-09-19', event_end: '2026-09-19' };
  const client = { from() { const q = { select() { return q; }, eq() { return q; }, lt() { return q; }, gte() { return q; }, lte() { return q; }, in() { return q; }, or() { return q; }, limit() { return q; }, order() { return q; }, range() { return Promise.resolve({ data: [record], error: null }); }, then(resolve) { return Promise.resolve({ data: [record], error: null }).then(resolve); } }; return q; } };
  const document = {
    addEventListener() {},
    getElementById() { return { textContent: '', addEventListener() {} }; },
    createElement() { return { attributes: {}, classList: { names: [], add(name) { this.names.push(name); } }, setAttribute() {} }; }
  };
  const context = vm.createContext({
    window: { FullCalendar, SiteCalendarModel: model, questionnaireSupabase: client }, FullCalendar, document,
    fetch: async () => ({ ok: true, json: async () => [] }),
    localStorage: { getItem() { return null; } }, console
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../assets/js/content.js'), 'utf8'), context);
  await vm.runInContext('initializeActivityCalendar()', context);
  const events = await new Promise(resolve => options.events({ start: new Date('2026-08-30T00:00:00Z'), end: new Date('2026-10-04T00:00:00Z') }, resolve));
  const activity = events.find(event => event.extendedProps.kind === 'activity');
  assert.equal(activity.title, '彩虹文化祭');
  assert.equal(activity.start, '2026-09-19');
  const badge = options.eventContent({ event: activity }).domNodes[0];
  assert.equal(badge.textContent, '彩虹文化祭');
  assert.deepEqual(badge.classList.names, ['calendar-activity-label']);
});

test('outreach events show the adjusted time and mark cancellations', () => {
  const slot = { date: '2026-12-10', startTime: '09:00', endTime: '10:00', newStartTime: '13:00', newEndTime: '15:00', place: { label: '風城部屋' }, cancelled: false, note: '' };
  const [moved, cancelled] = model.outreachEvents([slot, { ...slot, newStartTime: null, newEndTime: null, cancelled: true, note: '天候不佳' }]);
  assert.equal(moved.start, '2026-12-10T13:00:00');
  assert.match(moved.extendedProps.record.summary, /原定 09:00–10:00/);
  assert.equal(cancelled.title, '已取消：外展篩檢・風城部屋');
  assert.equal(cancelled.extendedProps.record.summary, '此場外展篩檢已取消；天候不佳');
  assert.ok(cancelled.classNames.includes('is-cancelled'));
});
