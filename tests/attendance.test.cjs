const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function fakeCanvas() {
  const handlers = {};
  const calls = [];
  return {
    calls, handlers, width: 600, height: 200, style: {},
    getContext: () => ({ beginPath() {}, moveTo() {}, lineTo() { calls.push('line'); }, stroke() {}, clearRect() { calls.push('clear'); } }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 200 }),
    addEventListener(name, fn) { handlers[name] = fn; },
    toDataURL: () => 'data:image/png;base64,x'
  };
}

test('signature pad returns an empty string until drawn and clears', () => {
  const window = {};
  vm.runInNewContext(read('assets/js/signature-pad.js'), { window });
  const canvas = fakeCanvas();
  const pad = window.SignaturePad.create(canvas);
  assert.equal(pad.toDataURL(), '');
  canvas.handlers.pointerdown({ clientX: 1, clientY: 1 });
  canvas.handlers.pointermove({ clientX: 5, clientY: 5 });
  assert.match(pad.toDataURL(), /^data:image\/png/);
  pad.clear();
  assert.equal(pad.toDataURL(), '');
});

function checkinPage(rpc, search = '?t=abc') {
  const elements = {
    form: { hidden: false, elements: { name: { value: 'A' }, organization: { value: '' } }, reset() { this.wasReset = true; }, reportValidity: () => true, listeners: {},
      addEventListener(name, fn) { this.listeners[name] = fn; },
      querySelector: selector => selector === 'canvas' ? fakeCanvas() : { disabled: false, addEventListener() {} } },
    status: {}, event: {}
  };
  elements.form.querySelector = selector => selector === 'canvas' ? fakeCanvas() : { disabled: false, addEventListener() {} };
  let ready;
  const window = {
    questionnaireSupabase: { rpc },
    SignaturePad: { create: () => ({ clear() {}, toDataURL: () => '' }) }
  };
  const document = {
    addEventListener: (name, fn) => { ready = fn; },
    getElementById: id => ({ 'attendance-form': elements.form, 'attendance-status': elements.status, 'attendance-event': elements.event })[id]
  };
  vm.runInNewContext(read('assets/js/attendance-checkin.js'), {
    window, document, location: { search }, URLSearchParams, crypto: { randomUUID: () => 'req-1' }
  });
  return { elements, start: () => ready() };
}

test('check-in form stays hidden outside the window', async () => {
  const page = checkinPage(async () => ({ data: [{ title: 'E', occurrence_date: '2026-12-12', is_open: false }] }));
  await page.start();
  assert.equal(page.elements.form.hidden, true);
  assert.match(page.elements.status.textContent, /紙本/);
});

test('check-in submits once with a stable request id and clears the shared device', async () => {
  const calls = [];
  const page = checkinPage(async (name, args) => {
    calls.push([name, args]);
    return name === 'get_attendance_entry'
      ? { data: [{ title: 'E', occurrence_date: '2026-12-12', is_open: true }] }
      : { error: null };
  });
  await page.start();
  assert.equal(page.elements.form.hidden, false);
  await page.elements.form.listeners.submit({ preventDefault() {} });
  assert.equal(calls[1][0], 'submit_event_attendance');
  assert.equal(calls[1][1].p_request_id, 'req-1');
  assert.equal(page.elements.form.wasReset, true);
  assert.equal(page.elements.form.hidden, true);
});

test('check-in without a token never calls the server', async () => {
  const page = checkinPage(async () => { throw new Error('unexpected'); }, '');
  await page.start();
  assert.match(page.elements.status.textContent, /QR/);
});

test('admin attendance tab is gated by content permission and loaded by the admin layout', () => {
  assert.match(read('assets/js/admin.js'), /\['admin-tab-attendance', canManageContent\]/);
  assert.match(read('assets/js/admin-attendance.js'), /can\(profile, 'site_content\.manage'\)/);
  assert.match(read('assets/js/admin-attendance.js'), /can\(profile, 'staff\.manage'\)/);
  const layout = read('_layouts/admin.html');
  assert.ok(layout.indexOf('signature-pad.js') < layout.indexOf('admin-attendance.js'));
  assert.match(read('_layouts/default.html'), /attendance-checkin\.js/);
});

test('migration keeps approval separate from the requester and protects signed documents', () => {
  const sql = read('supabase/migrations/202612120001_attendance_and_health_documents.sql');
  assert.match(sql, /requested_by = auth\.uid\(\)/);
  assert.match(sql, /check \(decided_by is null or decided_by <> requested_by\)/);
  assert.doesNotMatch(sql, /grant (insert|update|delete)[^;]*health_signed_documents/);
  assert.doesNotMatch(sql, /grant (insert|update|delete)[^;]*event_attendance_records/);
});

test('template files stay in a private bucket and uploads are immutable', () => {
  const sql = read('supabase/migrations/202612120001_attendance_and_health_documents.sql');
  assert.match(sql, /values \('health-document-files', 'health-document-files', false/);
  assert.match(sql, /name like 'forms\/%' and \(select public\.has_admin_permission\('site_content\.manage'\)\)/);
  assert.match(sql, /for insert to authenticated with check \(\s*bucket_id = 'health-document-files'/);
  assert.doesNotMatch(sql, /on storage\.objects\s+for (update|delete)/);
  assert.doesNotMatch(sql, /grant (update|delete)[^;]*health_template_files/);
  assert.match(sql, /'files', \(/);
  const ui = read('assets/js/admin-attendance.js');
  assert.match(ui, /createSignedUrl/);
  assert.match(ui, /upsert: false/);
});

test('signed documents are voided or corrected without editing the original', () => {
  const sql = read('supabase/migrations/202612120001_attendance_and_health_documents.sql');
  assert.doesNotMatch(sql, /grant (insert|update|delete)[^;]*health_document_voids/);
  assert.match(sql, /void_health_document[\s\S]*Administrator permission required/);
  assert.match(sql, /correct_health_document[\s\S]*insert into public\.health_document_voids \(document_id, reason, replacement_id\)/);
  assert.doesNotMatch(sql, /update public\.health_signed_documents/);
  const ui = read('assets/js/admin-attendance.js');
  assert.match(ui, /signature\.startsWith\(pngPrefix\)/);
  assert.match(ui, /void_health_document/);
  assert.match(ui, /correct_health_document/);
});

test('check-in limits repeats per person and rate per session; templates carry per-authority layouts', () => {
  const sql = read('supabase/migrations/202612120001_attendance_and_health_documents.sql');
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /Already checked in' using errcode = '23505'/);
  assert.match(sql, />= 20 then\s+raise exception 'Too many check-ins/);
  assert.match(sql, /layout jsonb not null default/);
  assert.match(sql, /insert \(authority, name, version, effective_from, fields, layout\)/);
  const ui = read('assets/js/admin-attendance.js');
  assert.match(ui, /template_snapshot\.layout/);
  assert.match(read('assets/js/attendance-checkin.js'), /23505/);
});

test('PDF builder writes a valid single-page structure with correct xref offsets', () => {
  const window = {};
  vm.runInNewContext(read('assets/js/health-pdf.js'), { window, TextEncoder });
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = Buffer.from(window.HealthPdf.build(jpeg, 10, 20, 595, 842));
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.match(text, /\/Filter \/DCTDecode \/Length 4/);
  const xref = Number(/startxref\n(\d+)/.exec(text)[1]);
  assert.ok(text.slice(xref).startsWith('xref'));
  const offsets = [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)].map(match => Number(match[1]));
  offsets.forEach((offset, index) => assert.ok(text.slice(offset).startsWith(`${index + 1} 0 obj`)));
});

test('stamps are bound to their owner, used only by the owner and every use is logged', () => {
  const sql = read('supabase/migrations/202612120001_attendance_and_health_documents.sql');
  assert.match(sql, /staff_stamps_one_active/);
  assert.match(sql, /where owner_id = auth\.uid\(\) and is_active/);
  assert.match(sql, /insert into public\.health_document_stamp_uses/);
  assert.match(sql, /name like 'stamps\/' \|\| \(select auth\.uid\(\)\)::text/);
  assert.doesNotMatch(sql, /grant (insert|update|delete)[^;]*health_document_stamp_uses/);
  const ui = read('assets/js/admin-attendance.js');
  assert.match(ui, /record_stamp_use/);
  assert.match(ui, /電子用印/);
  assert.doesNotMatch(ui, /Math\.random/);
});
