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

test('check-in links resolve beside admin and a successful signature refreshes the signed list', () => {
  const ui = read('assets/js/admin-attendance.js');
  assert.match(ui, /new URL\('\.\.\/checkin\/', document\.baseURI\)/);
  assert.equal(new URL('../checkin/', 'https://example.test/project/admin/').href, 'https://example.test/project/checkin/');
  assert.match(ui, /form\.reset\(\); pad\.clear\(\); draw\(\); refreshSigned\(\)/);
  assert.match(ui, /const refreshSigned = signedSection\(panel, profile\)/);
});

test('session defaults use a moved occurrence while preserving the original date identity', async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.value = ''; this.style = {}; }
    append(...children) { this.children.push(...children); if (this.tag === 'select' && !this.value && this.children[0]) this.value = this.children[0].value; }
    replaceChildren(...children) { this.children = []; this.value = ''; this.append(...children); }
    addEventListener(name, fn) { this.listeners[name] = fn; }
  }
  const all = [];
  const document = { createElement: tag => { const el = new Element(tag); all.push(el); return el; },
    querySelector: () => null, addEventListener() {} };
  const occurrence = { series_id: 'series', occurrence_date: '2026-01-05',
    fields: { event_start: '2026-01-06', event_end: '2026-01-06' } };
  const window = { StaffAccess: { canAccess: () => false }, SiteCalendarModel: require('../assets/js/calendar-model.js') };
  vm.runInNewContext(read('assets/js/attendance-model.js'), { window, Date });
  window.questionnaireSupabase = {
    from(table) {
      const query = {
        select() { return this; }, eq() { return this; }, lte() { return this; }, order() { return this; }, limit() { return this; },
        maybeSingle: async () => ({ data: occurrence }),
        then(resolve) {
          resolve({ data: table === 'site_content' ? [{ id: 'series', title: 'event', content_type: 'event',
            recurrence_frequency: 'weekly', event_start: '2026-01-05', event_end: '2026-01-05', is_all_day: true }] : [] });
        }
      };
      return query;
    }
  };
  const source = read('assets/js/admin-attendance.js').replace("  document.addEventListener('DOMContentLoaded', () => {",
    "  root.testSessionsSection = sessionsSection;\n  document.addEventListener('DOMContentLoaded', () => {");
  vm.runInNewContext(source, { window, document, Date, URL });
  window.testSessionsSection(new Element('div'), {});
  await new Promise(resolve => setImmediate(resolve));
  const date = all.find(el => el.type === 'date');
  const times = all.filter(el => el.type === 'datetime-local');
  assert.equal(date.value, '2026-01-05');
  assert.equal(times[0].value, '2026-01-06T08:00');
  assert.equal(times[1].value, '2026-01-06T12:00');
});

function pdfHarness(stamp = false) {
  const images = [];
  const calls = [];
  const ctx = {
    fillRect() {}, fillText() {}, measureText: text => ({ width: text.length * 20 }),
    drawImage: (...args) => images.push(args)
  };
  const document = {
    addEventListener() {},
    createElement(tag) {
      if (tag === 'canvas') return { getContext: () => ctx, toBlob: callback => callback({ arrayBuffer: async () => new ArrayBuffer(4) }) };
      return { click() { calls.push('download'); } };
    }
  };
  class Image {
    set src(value) { this.url = value; this.onload(); }
  }
  const window = {
    StaffAccess: {}, AttendanceModel: {},
    HealthPdf: { build: () => new Uint8Array([1]) },
    questionnaireSupabase: {
      from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: stamp ? { storage_path: 'stamp' } : null }) }),
      storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'stamp-url' } }) }) },
      rpc: async () => { calls.push('stamp'); return {}; }
    }
  };
  const source = read('assets/js/admin-attendance.js').replace("  document.addEventListener('DOMContentLoaded', () => {",
    "  root.testExportPdf = exportPdf;\n  document.addEventListener('DOMContentLoaded', () => {");
  vm.runInNewContext(source, { window, document, Image, Blob, URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} } });
  return { window, images, calls };
}

test('PDF export renders saved PNG signature and rejects overflow before logging or downloading', async () => {
  const doc = { id: 'doc', signed_by: 'owner', signed_at: '2026-01-01T00:00:00Z', signing_method: 'electronic',
    signature: 'data:image/png;base64,abc', field_values: { value: 'ok' },
    template_snapshot: { authority: 'A', name: 'N', version: 1, fields: [{ key: 'value', label: 'Value' }], layout: { signature_position: 'right' } } };
  const page = pdfHarness();
  const output = {};
  await page.window.testExportPdf(doc, null, 'other', output);
  assert.equal(page.images.length, 1);
  assert.equal(page.images[0][0].url, doc.signature);
  assert.equal(page.images[0][1], 1588 - 120 - 600);
  assert.deepEqual(page.calls, ['download']);
  const overflow = pdfHarness(true);
  await overflow.window.testExportPdf({ ...doc, field_values: { value: 'long\n'.repeat(100) } }, null, 'owner', output);
  assert.match(output.textContent, /超過單頁/);
  assert.deepEqual(overflow.calls, []);
  const invalid = pdfHarness();
  await invalid.window.testExportPdf({ ...doc, signature: 'data:image/svg+xml,bad' }, null, 'other', output);
  assert.match(output.textContent, /簽名格式無效/);
  assert.deepEqual(invalid.calls, []);
});
