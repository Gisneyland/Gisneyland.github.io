const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../assets/js/attendance-model.js'), 'utf8'), { window, Date, Error });
const model = window.AttendanceModel;
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('default check-in window runs from an hour before the start to an hour after the end in Taipei time', () => {
  const event = { event_start_at: '2026-12-20T06:00:00Z', event_end_at: '2026-12-20T08:30:00Z', is_all_day: false };
  assert.deepEqual({ ...model.defaultWindow(event, '2026-12-27') }, { opens: '2026-12-27T13:00', closes: '2026-12-27T17:30' });
  assert.deepEqual({ ...model.defaultWindow({ is_all_day: true }, '2026-12-27') }, { opens: '2026-12-27T08:00', closes: '2026-12-27T12:00' });
  // Multi-day timed events keep their real duration: Sat 09:00 to Sun 17:00
  // Taipei closes an hour after the end, not two hours after the start.
  const multiDay = { event_start_at: '2026-12-19T01:00:00Z', event_end_at: '2026-12-20T09:00:00Z', is_all_day: false };
  assert.deepEqual({ ...model.defaultWindow(multiDay, '2026-12-19') }, { opens: '2026-12-19T08:00', closes: '2026-12-20T18:00' });
});

test('prefill reads only the selected event and tolerates missing values', () => {
  const event = { title: '座談', event_start: '2026-12-20', location: '風城部屋' };
  const context = { event, date: '', attendanceCount: 12 };
  assert.equal(model.prefillValue({ prefill: 'event_title' }, context), '座談');
  assert.equal(model.prefillValue({ prefill: 'event_date' }, context), '2026-12-20');
  assert.equal(model.prefillValue({ prefill: 'event_date' }, { ...context, date: '2026-12-27' }), '2026-12-27');
  assert.equal(model.prefillValue({ prefill: 'attendance_count' }, context), '12');
  assert.equal(model.prefillValue({ prefill: 'event_location' }, { event: { title: 'x' } }), '');
  assert.equal(model.prefillValue({ prefill: 'event_title' }, {}), '');
});

test('field editor output is validated before reaching the database', () => {
  const ok = model.buildFields([{ key: 'a_1', label: '甲', type: 'text', required: true, prefill: 'event_title' }, { key: 'b', label: '乙', type: 'date', required: false, prefill: '' }]);
  assert.equal(ok[0].prefill, 'event_title');
  assert.equal('prefill' in ok[1], false);
  for (const bad of [[], [{ key: 'A', label: 'x', type: 'text' }], [{ key: 'a', label: '', type: 'text' }],
    [{ key: 'a', label: 'x', type: 'file' }], [{ key: 'a', label: 'x', type: 'text', prefill: 'screening_result' }],
    [{ key: 'a', label: 'x', type: 'text' }, { key: 'a', label: 'y', type: 'text' }]]) {
    assert.throws(() => model.buildFields(bad));
  }
});

test('expiry horizon is a Taipei calendar date', () => {
  assert.equal(model.expiringBefore(60, Date.parse('2026-12-12T20:00:00Z')), '2027-02-11');
});

test('admin wires QR codes, pending badge, expiry list, signer-only stamps and attendance count prefill', () => {
  const ui = read('assets/js/admin-attendance.js');
  assert.match(ui, /root\.QrCode\.draw/);
  assert.match(ui, /待簽核/);
  assert.match(ui, /expiringBefore/);
  assert.match(ui, /doc\.signed_by === profileId/);
  assert.match(ui, /get_event_attendance_count/);
  const sql = read('supabase/migrations/202612120001_attendance_and_health_documents.sql');
  assert.match(sql, /Only the signer can stamp this document/);
  assert.match(sql, /get_event_attendance_count[\s\S]*Content management permission required/);
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('attendance-model.js') < layout.indexOf('admin-attendance.js'));
  assert.ok(layout.indexOf('qr-code.js') < layout.indexOf('admin-attendance.js'));
});
