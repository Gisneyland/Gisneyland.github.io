const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../assets/js/calendar-model.js');

test('recurrence cutoff excludes the first occurrence when it begins after the announcement window', () => {
  const future = { id: 'future', content_type: 'event', event_start: '2027-04-07', recurrence_frequency: 'weekly', recurrence_weekdays: [3] };
  assert.deepEqual(model.occurrenceDates(future, '2027-03-31'), []);
});

test('ongoing recurrence series is not capped by its lifetime count', () => {
  const series = { id: 'old', content_type: 'event', event_start: '2000-01-05', recurrence_frequency: 'weekly', recurrence_weekdays: [3] };
  const dates = model.occurrenceDates(series, '2026-12-31');
  assert.ok(dates.length > 500);
  assert.equal(dates.at(-1), '2026-12-30');
});

test('calendar range expansion retains overlapping and moved occurrences from older series', () => {
  const series = {
    id: 'old', content_type: 'event', event_start: '2000-01-05', event_end: '2000-01-12',
    recurrence_frequency: 'weekly', recurrence_weekdays: [3],
    occurrence_overrides: [{
      occurrence_date: '2026-11-18', fields: { event_start: '2026-12-03', event_end: '2026-12-04' }
    }]
  };
  const range = { start: new Date('2026-12-01T00:00:00Z'), end: new Date('2026-12-08T00:00:00Z') };
  const events = model.recordEvents(series, new Date('2026-12-01T00:00:00Z'), range);
  assert.ok(events.some(event => event.extendedProps.occurrenceDate === '2026-11-25'));
  assert.ok(events.some(event => event.extendedProps.occurrenceDate === '2026-11-18' && event.start === '2026-12-03'));
  assert.ok(events.every(event => event.start.slice(0, 10) < '2026-12-08'));
});

test('moving or cancelling a recurring occurrence preserves its original calendar identity', () => {
  const series = {
    id: 'series', content_type: 'event', title: '活動', event_start: '2026-12-02', event_end: '2026-12-02',
    is_all_day: false, ...model.timedPayload('2026-12-02', '19:00', '2026-12-02', '21:00'),
    recurrence_frequency: 'weekly', recurrence_weekdays: [3], recurrence_until: '2026-12-16'
  };
  const now = new Date('2026-12-01T00:00:00Z');
  const original = model.recordEvents(series, now)[1];
  const changed = model.recordEvents({
    ...series,
    occurrence_overrides: [{
      occurrence_date: '2026-12-09', is_cancelled: true,
      fields: {
        event_start: '2026-12-10', event_end: '2026-12-10',
        ...model.timedPayload('2026-12-10', '18:00', '2026-12-10', '20:00')
      }
    }]
  }, now);
  assert.equal(original.id, 'series@2026-12-09');
  assert.equal(changed[1].id, original.id);
  assert.equal(changed[1].extendedProps.occurrenceDate, '2026-12-09');
  assert.equal(changed[1].start, '2026-12-10T18:00');
  assert.equal(changed[1].extendedProps.cancelled, true);
  assert.equal(changed[2].id, 'series@2026-12-16');
  assert.equal(changed[2].start, '2026-12-16T19:00');
});

test('admin and exported calendars pass their visible range to recurring event expansion', () => {
  const root = path.resolve(__dirname, '..');
  const admin = fs.readFileSync(path.join(root, 'assets/js/admin-content.js'), 'utf8');
  const content = fs.readFileSync(path.join(root, 'assets/js/content.js'), 'utf8');
  assert.match(admin, /model\.recordEvents\(record, new Date\(\), fetchInfo\)/);
  assert.match(content, /recordEvents\(series, new Date\(\), \{\s*start: firstDate, end: lastDate\s*\}\)/);
});
