const test = require('node:test');
const assert = require('node:assert/strict');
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
