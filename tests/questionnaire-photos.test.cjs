const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'assets/js/questionnaire-screening.js'), 'utf8');
const coreSource = fs.readFileSync(path.join(root, 'assets/js/questionnaire.js'), 'utf8');
const compressSource = fs.readFileSync(path.join(root, 'assets/js/screening-photo.js'), 'utf8');
const photoCode = source.slice(source.indexOf('function initializeScreeningPhotos()'),
  source.indexOf('global.QuestionnaireScreening'));

function client(overrides = {}) {
  const draws = [];
  const urls = [];
  let closed = false;
  const canvas = {
    getContext: () => ({ fillRect() {}, drawImage: (...args) => draws.push(args), fillStyle: '' }),
    toBlob(callback, type) { callback(new Blob(['photo'], { type })); }
  };
  const context = vm.createContext({
    Blob,
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL: url => urls.push(url) },
    createImageBitmap: async () => ({ width: 4000, height: 3000, close() { closed = true; } }),
    document: { createElement: () => canvas },
    ...overrides
  });
  context.window ||= {};
  vm.runInContext(compressSource.replace('})(window);', '})(globalThis.window);'), context);
  vm.runInContext(`
    const screeningPhotos = new Map();
    const screeningPhotoJobs = new Map();
    const screeningPhotoErrors = new Set();
    ${photoCode}
  `, context);
  return { context, canvas, draws, urls, closed: () => closed,
    compress: file => context.window.ScreeningPhoto.compress(file) };
}

const input = { type: 'image/jpeg', size: 10_000_000 };

test('photos become bounded JPEGs with preserved aspect ratio and released bitmap', async () => {
  const fixture = client();
  const blob = await fixture.compress(input);
  assert.equal(blob.type, 'image/jpeg');
  assert.ok(blob.size <= 500_000);
  assert.deepEqual(fixture.draws[0].slice(3), [1280, 960]);
  assert.equal(fixture.closed(), true);
  assert.equal(fixture.canvas.width, 1);
});

test('quality reduction is followed by resizing if the byte cap is still exceeded', async () => {
  const fixture = client();
  let attempts = 0;
  fixture.canvas.toBlob = (callback, type) => {
    attempts += 1;
    callback(new Blob([new Uint8Array(attempts <= 3 ? 500_001 : 500_000)], { type }));
  };
  assert.equal((await fixture.compress(input)).size, 500_000);
  assert.equal(attempts, 4);
  assert.deepEqual(fixture.draws.map(draw => draw.slice(3)), [[1280, 960], [960, 720]]);
});

test('small photos are not enlarged; invalid inputs and encoder failure are rejected', async () => {
  const fixture = client({ createImageBitmap: async () => ({ width: 100, height: 50 }) });
  await fixture.compress(input);
  assert.deepEqual(fixture.draws[0].slice(3), [100, 50]);
  await assert.rejects(fixture.compress({ type: 'text/plain', size: 1 }), /圖片/);
  await assert.rejects(fixture.compress({ ...input, size: 25_000_001 }), /過大/);
  fixture.canvas.toBlob = callback => callback(null);
  await assert.rejects(fixture.compress(input), /無法壓縮/);
});

test('uncompressible images fail without leaking decoded image resources', async () => {
  const fixture = client();
  fixture.canvas.toBlob = (callback, type) =>
    callback(new Blob([new Uint8Array(500_001)], { type }));
  await assert.rejects(fixture.compress(input), /過大/);
  assert.equal(fixture.closed(), true);
  assert.ok(fixture.draws.length > 1);
  assert.ok(fixture.draws.length < 10);
});

test('image-element fallback supports browsers without bitmap decoding and revokes URLs', async () => {
  class Image {
    width = 800;
    height = 600;
    set src(value) { this.onload(); }
  }
  const fixture = client({ createImageBitmap: undefined, Image });
  await fixture.compress(input);
  assert.deepEqual(fixture.draws[0].slice(3), [800, 600]);
  assert.deepEqual(fixture.urls, ['blob:test']);
  const failed = client({
    createImageBitmap: undefined,
    Image: class { set src(value) { this.onerror(); } }
  });
  await assert.rejects(failed.compress(input), /格式無法處理/);
  assert.deepEqual(failed.urls, ['blob:test']);
});

test('clear, replace, hide and reset invalidate pending photo work', async () => {
  const listeners = {};
  const formListeners = {};
  const elements = Object.fromEntries(['input', 'pick', 'clear', 'preview', 'image', 'status']
    .map(name => [name, {
      value: '', hidden: true, files: [input],
      addEventListener(type, callback) { listeners[`${name}:${type}`] = callback; },
      removeAttribute() {}, click() {}
    }]));
  const field = {
    dataset: { photoKind: 'hiv', photoRequires: 'hiv_positive' },
    querySelector(selector) { return elements[selector.match(/data-photo-(\w+)/)[1]]; }
  };
  const trigger = { checked: true };
  const form = {
    addEventListener(type, callback) { formListeners[type] = callback; }
  };
  const fixture = client({
    document: { getElementById: () => form, querySelectorAll: () => [field] },
    window: { setTimeout: callback => callback() }
  });
  const completions = [];
  fixture.context.window.ScreeningPhoto.compress = () => new Promise(resolve => completions.push(resolve));
  fixture.context.screeningKitPicker = { getResult: () => trigger.checked ? 'positive' : '' };
  fixture.context.initializeScreeningPhotos();
  const change = () => listeners['input:change']();
  const count = expression => vm.runInContext(expression, fixture.context);
  const old = change();
  assert.equal(count('screeningPhotoJobs.size'), 1);
  assert.equal(elements.preview.hidden, false);
  assert.equal(elements.image.hidden, true);
  const recent = change();
  completions[0](new Blob(['old']));
  await old;
  assert.equal(count('screeningPhotos.size'), 0);
  completions[1](new Blob(['new']));
  await recent;
  assert.equal(count('screeningPhotos.size'), 1);
  assert.equal(count('screeningPhotoJobs.size'), 0);
  for (const cancel of [
    () => listeners['clear:click'](),
    () => { trigger.checked = false; formListeners.change(); },
    () => formListeners.reset()
  ]) {
    const pending = change();
    cancel();
    completions.at(-1)(new Blob(['stale']));
    await pending;
    assert.equal(count('screeningPhotos.size'), 0);
    assert.equal(count('screeningPhotoJobs.size'), 0);
  }
  fixture.context.window.ScreeningPhoto.compress = async () => { throw new Error('Unsupported image'); };
  await change();
  assert.equal(count('screeningPhotoErrors.size'), 1);
  assert.equal(elements.preview.hidden, false);
  assert.equal(elements.image.hidden, true);
  listeners['clear:click']();
  assert.equal(count('screeningPhotoErrors.size'), 0);
  assert.equal(elements.preview.hidden, true);
});

function server({ uploadFailure = false, insertFailure = false, paymentMethod = null, staff = false } = {}) {
  const uploads = [];
  const removals = [];
  const inserts = [];
  const orders = [];
  const receipts = new Map();
  const bucket = {
    async upload(...args) {
      uploads.push(args);
      return { error: uploadFailure && uploads.length === 2 ? new Error('offline') : null };
    },
    async remove(paths) { removals.push([...paths]); return { error: null }; }
  };
  let handler;
  const context = vm.createContext({
    Deno: { env: { get: () => undefined }, serve(callback) { handler = callback; } },
    createClient: (_url, _key, options) => ({
      auth: { getUser: async () => ({ data: { user: staff ? { id: 'staff-1' } : null } }) },
      async rpc(name, args) {
        if (name === 'get_questionnaire_submission_receipt') {
          return { data: receipts.get(args.p_request_id) ?? null, error: null };
        }
        if (name === 'submit_questionnaire_idempotent') {
          assert.equal(args.p_actor_id, 'staff-1');
          orders.push(args);
          const receipt = { payment_orders: [], replayed: false };
          receipts.set(args.p_request_id, { ...receipt, replayed: true });
          return { data: receipt, error: null };
        }
        assert.equal(name, 'submit_questionnaire_with_payment_orders');
        orders.push(args);
        return { data: args.p_orders.map(order => ({
          id: 'order-id', kind: order.kind, amount: order.amount, method_label: order.method_label
        })), error: null };
      },
      storage: { from(name) { assert.equal(name, 'screening-test-photos'); return bucket; } },
      from: table => {
        if (table === 'admin_profiles') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({
            data: { approval_status: 'approved', privacy_consent_at: '2026-01-01', account_role: 'screener' }
          }) }) }) };
        }
        if (table === 'payment_methods') {
          assert.ok(options.global.headers.Authorization.startsWith('Bearer '));
          const query = {
            select: () => query,
            eq: (key, value) => {
              if (key === 'id') assert.equal(value, paymentMethod?.id ?? 'bank_transfer');
              else assert.equal(value, true);
              return query;
            },
            maybeSingle: async () => ({ data: paymentMethod, error: null })
          };
          return query;
        }
        return { async insert(payload) {
          inserts.push(payload);
          return { error: insertFailure ? new Error('offline') : null };
        } };
      }
    }),
    console: { error() {} }, crypto, File, Uint8Array, Response
  });

  const code = fs.readFileSync(path.join(root, 'supabase/functions/submit-questionnaire/index.ts'), 'utf8')
    .replace(/^import[^\n]*\n/, '');
  vm.runInContext(stripTypeScriptTypes(code), context);
  return { handler, uploads, removals, inserts, orders };
}

test('same staff request retrieves the original receipt without another insert', async () => {
  const fixture = server({ staff: true });
  const submission = () => new Request('https://example.test', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: ['Bearer', 'fixture'].join(' ') },
    body: JSON.stringify({
      request_id: '46eeff0e-fca5-4e32-97d8-a01311175664',
      response_data: { screener: 'TEST' }, language: 'zh-TW', schema_version: 1
    })
  });
  assert.equal((await fixture.handler(submission())).status, 201);
  assert.equal((await fixture.handler(submission())).status, 200);
  assert.equal(fixture.orders.length, 1);
  assert.equal(fixture.inserts.length, 0);
  assert.equal((await server().handler(submission())).status, 403);
});

test('a lost staff submission response locks the form and retries the original answers and photos', async () => {
  class Element {
    constructor(children = []) {
      this.children = children;
      this.inert = false;
      this.dataset = {};
    }
    contains(element) { return this === element || this.children.some(child => child.contains(element)); }
  }
  const answer = new Element();
  const status = new Element();
  const button = new Element();
  const navigation = new Element();
  const form = new Element([answer, new Element([status, new Element([button])])]);
  const listeners = {};
  form.querySelector = () => button;
  form.addEventListener = (name, callback) => { listeners[name] = callback; };
  form.checkValidity = () => true;
  form.reset = () => { form.resetCalled = true; };
  let answerValue = 'original';
  const calls = [];
  const photo = new Blob(['original photo'], { type: 'image/jpeg' });
  const context = vm.createContext({
    questionnaireForm: form, staffSessionReady: Promise.resolve({ state: 'staff' }),
    screeningPhotos: new Map([['hiv', { blob: photo }]]),
    global: {
      QuestionnaireScreening: {
        kitPicker: { validate: () => true, collect() {} },
        photoJobs: new Map(), photoErrors: new Set(),
        photos: null // wired below to the same Map the test mutates
      },
      QuestionnaireContacts: { referralState: { validate: () => null, collect: () => [] } },
      QuestionnairePlace: { applyPreferred() {} }
    },
    initializeScreenerNumber: () => Promise.resolve(),
    applyPreferredScreeningPlace() {}, initializeQuestionnaire() {}, initializeAnonymousConsult() {},
    initializeDraftSubmission() {}, validateScreenerNumber: () => true,
    collectFormData: () => ({ answer: answerValue }),
    setQuestionnaireSubmitState: (element, state) => { element.dataset.submitState = state; },
    showFormStatus: (element, message) => { element.textContent = message; },
    renderQuestionnairePaymentOrders() {},
    document: {
      getElementById: id => id === 'form-status' ? status : null,
      querySelector: () => navigation,
      documentElement: { dataset: {} }
    },
    window: { SUPABASE_FUNCTION_NAME: 'submit-questionnaire', questionnaireSupabase: {
      functions: { invoke: async (_name, { body }) => {
        calls.push({ payload: JSON.parse(body.get('payload')), photo: await body.get('photo_hiv').text() });
        return calls.length === 1 ? { error: new Error('response lost') } : { data: { payment_orders: [] } };
      } }
    } },
    crypto, FormData, console: { error() {} }
  });
  context.global.QuestionnaireScreening.photos = context.screeningPhotos;
  const start = coreSource.indexOf('  let pendingSubmission;');
  const end = coreSource.indexOf('  const resetSubmitButton =', start);
  vm.runInContext(coreSource.slice(start, end), context);
  const submit = () => listeners.submit({ preventDefault() {} });
  await submit();
  assert.equal(answer.inert, true);
  assert.equal(navigation.inert, true);
  assert.equal(status.inert, false);
  assert.equal(button.inert, false);
  assert.match(status.textContent, /鎖定/);
  answerValue = 'changed';
  context.screeningPhotos.set('hiv', { blob: new Blob(['replacement']) });
  await submit();
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(calls[0].payload.response_data.answer, 'original');
  assert.equal(calls[0].photo, 'original photo');
  assert.ok(calls[0].payload.request_id);
  assert.equal(answer.inert, false);
  assert.equal(navigation.inert, false);
  assert.equal(form.resetCalled, true);
});

test('a replayed confirmed order reads refund status before showing confirmation', async () => {
  class Element {
    constructor() { this.children = []; this.hidden = false; this.listeners = {}; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute() {}
    removeAttribute() {}
    addEventListener(name, callback) { this.listeners[name] = callback; }
    focus() {}
  }
  const panel = new Element();
  const list = new Element();
  const calls = [];
  let statusFails = true;
  const context = vm.createContext({
    document: {
      getElementById: id => id === 'questionnaire-payment-orders' ? panel : list,
      createElement: () => new Element()
    },
    window: { questionnaireSupabase: { functions: { invoke: async (_name, { body }) => {
      calls.push(body.action || 'start');
      if (!body.action) return { data: { status: 'confirmed' } };
      return statusFails ? { error: new Error('offline') } : { data: { status: 'confirmed', refunded_amount: 80 } };
    } } } }
  });
  const start = coreSource.indexOf('function renderQuestionnairePaymentOrders(');
  const end = coreSource.indexOf('/* 匿名諮詢網', start);
  vm.runInContext(coreSource.slice(start, end), context);
  context.renderQuestionnairePaymentOrders([{ id: 'order', kind: 'hiv', method_label: 'LINE Pay', amount: 200 }]);
  const [, button, , link, status] = list.children[0].children;
  await button.listeners.click();
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(link.hidden, true);
  assert.match(status.textContent, /無法取得/);
  statusFails = false;
  await button.listeners.click();
  assert.deepEqual(calls, ['start', 'status', 'start', 'status']);
  assert.equal(button.hidden, true);
  assert.match(status.textContent, /已退款 NT\$80/);
});

function request(secondPhoto = new File([new Uint8Array([255, 216, 255, 0])], 'second.jpg')) {
  const form = new FormData();
  form.append('payload', JSON.stringify({
    response_data: { screener: 'TEST', screening_interpretation: ['hiv_positive', 'syphilis_positive'] },
    language: 'zh-TW', schema_version: 1
  }));
  form.append('photo_hiv', new File([new Uint8Array([255, 216, 255, 0])], 'first.jpg'));
  form.append('photo_syphilis', secondPhoto);
  return new Request('https://example.test', {
    method: 'POST', body: form, headers: { 'content-length': '1000' }
  });
}

test('all photos are validated before any upload, avoiding partial-validation orphans', async () => {
  const fixture = server();
  const response = await fixture.handler(request(new File(['invalid'], 'bad.jpg')));
  assert.equal(response.status, 400);
  assert.equal(fixture.uploads.length, 0);
  assert.equal(fixture.inserts.length, 0);
});

test('successful uploads remain private, non-overwriting, uncached and referenced by paths', async () => {
  const fixture = server();
  assert.equal((await fixture.handler(request())).status, 201);
  assert.equal(fixture.uploads.length, 2);
  assert.equal(fixture.removals.length, 0);
  for (const [name, bytes, options] of fixture.uploads) {
    assert.match(name, /^[0-9a-f-]{36}\/(hiv|syphilis)\.jpg$/);
    assert.equal(bytes.length, 4);
    assert.deepEqual({ ...options }, { contentType: 'image/jpeg', cacheControl: '0', upsert: false });
  }
  assert.equal(fixture.inserts[0].response_data.screening_photos.hiv, fixture.uploads[0][0]);
});

test('draft submissions cannot supply screening place coordinates or donations', async () => {
  const fixture = server();
  const response = await fixture.handler(new Request('https://example.test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      response_data: { screening_place: '地點', screening_place_coordinates: '120.97,24.8', screening_donations: { hiv: {} }, other: 'kept' },
      language: 'zh-TW', schema_version: 1, status: 'draft'
    })
  }));
  assert.equal(response.status, 201);
  assert.equal(fixture.inserts[0].response_data.screening_place, undefined);
  assert.equal(fixture.inserts[0].response_data.screening_place_coordinates, undefined);
  assert.equal(fixture.inserts[0].response_data.screening_donations, undefined);
  assert.equal(fixture.inserts[0].response_data.other, 'kept');
});

test('donations require a qualifying result, an available staff payment method and valid follow-up', async () => {
  const paymentMethod = { id: 'bank_transfer', label: '銀行轉帳', follow_up_label: '末五碼', follow_up_type: 'last_five' };
  const fixture = server({ paymentMethod });
  const send = ({ period = '1_month', amount = 200, answer = '01234', auth = true, handler = fixture.handler } = {}) => handler(new Request('https://example.test', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: ['Bearer', 'fixture'].join(' ') } : {}) },
    body: JSON.stringify({
      response_data: {
        screener: 'TEST', screening_interpretation: ['hiv_negative'], hiv_window_period: period,
        screening_donations: { hiv: { amount, method_id: 'bank_transfer', method_label: 'untrusted', follow_up_answer: answer } }
      },
      language: 'zh-TW', schema_version: 1
    })
  }));
  for (const options of [{ period: '3_months' }, { amount: 0 }, { answer: '1234' }]) {
    assert.equal((await send(options)).status, 400);
  }
  assert.equal((await send({ auth: false })).status, 403);
  assert.equal((await send({ handler: server().handler })).status, 403);
  assert.equal((await send()).status, 201);
  assert.equal(fixture.inserts.length, 1);
  assert.deepEqual({ ...fixture.inserts[0].response_data.screening_donations.hiv }, {
    amount: 200, method_id: 'bank_transfer', method_label: '銀行轉帳',
    follow_up_label: '末五碼', follow_up_type: 'last_five', follow_up_answer: '01234'
  });
});

test('upload and database failures clean up previously uploaded objects', async () => {
  for (const options of [{ uploadFailure: true }, { insertFailure: true }]) {
    const fixture = server(options);
    assert.equal((await fixture.handler(request())).status, 500);
    assert.deepEqual(fixture.removals[0], fixture.uploads
      .slice(0, options.uploadFailure ? 1 : 2).map(upload => upload[0]));
  }
});

test('verified checkout stores a pending order atomically, not a paid donation snapshot', async () => {
  const fixture = server({ paymentMethod: { id: 'line_pay', label: 'LINE Pay', checkout_provider: 'line_pay' } });
  const response = await fixture.handler(new Request('https://example.test', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: ['Bearer', 'fixture'].join(' ') },
    body: JSON.stringify({
      response_data: {
        screener: 'TEST', screening_interpretation: ['syphilis_negative'],
        screening_donations: { syphilis: { amount: 200, method_id: 'line_pay', confirmed_at: 'client-claim' } }
      },
      language: 'zh-TW', schema_version: 1
    })
  }));
  assert.equal(response.status, 201);
  assert.equal(fixture.inserts.length, 0);
  assert.equal(fixture.orders.length, 1);
  assert.equal(fixture.orders[0].p_response_data.screening_donations, undefined);
  assert.deepEqual({ ...fixture.orders[0].p_orders[0] }, {
    kind: 'syphilis', amount: 200, method_id: 'line_pay', method_label: 'LINE Pay'
  });
  assert.deepEqual((await response.json()).payment_orders, [
    { id: 'order-id', kind: 'syphilis', amount: 200, method_label: 'LINE Pay' }
  ]);
});
