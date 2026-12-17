const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const model = require('../assets/js/calendar-model.js');

// content.js is a browser script with top-level side effects, so extract just
// upcomingOutreachEvents and run it against the real calendar model.
function loadUpcomingOutreachEvents() {
  const content = fs.readFileSync(path.join(__dirname, '..', 'assets/js/content.js'), 'utf8');
  const match = content.match(/function upcomingOutreachEvents[\s\S]*?\n\}/);
  assert.ok(match, 'upcomingOutreachEvents not found in content.js');
  const sandbox = { window: { SiteCalendarModel: model } };
  vm.createContext(sandbox);
  vm.runInContext(`${match[0]}\nthis.upcomingOutreachEvents = upcomingOutreachEvents;`, sandbox);
  return sandbox.upcomingOutreachEvents;
}

test('upcoming outreach keeps future slots and drops past ones (issue #64)', () => {
  const upcomingOutreachEvents = loadUpcomingOutreachEvents();
  const slot = date => ({
    date, startTime: '20:00', endTime: '22:00',
    newStartTime: null, newEndTime: null,
    place: { label: '獅子亭（竹南頭份運動公園）' }, cancelled: false, note: ''
  });
  // outreachEvents emits end with seconds (2027-01-20T22:00:00); the filter
  // must parse that shape instead of appending another ":00".
  const [event] = model.outreachEvents([slot('2027-01-20')]);
  assert.equal(event.end, '2027-01-20T22:00:00');

  const now = new Date('2026-12-17T14:00:00Z');
  const kept = upcomingOutreachEvents(
    [slot('2026-12-16'), slot('2027-01-20'), slot('2027-02-17'), slot('2027-03-17')],
    now
  );
  assert.deepEqual(
    [...kept].map(item => item.start),
    ['2027-01-20T20:00:00', '2027-02-17T20:00:00', '2027-03-17T20:00:00']
  );
});
