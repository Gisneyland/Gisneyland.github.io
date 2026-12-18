const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const format = require('../assets/js/admin-response-format.js');
const { SCREENING_PHOTO_LABELS } = format;

// Structure phase 2: editor/dialog code lives in split modules; slices
// run with ctx pointing at the sandbox so ctx.<state> reads the stubs.
const snippet = (file, start, end) => {
  const source = fs.readFileSync(require.resolve(`../assets/js/${file}`), 'utf8');
  return source.slice(source.indexOf(start), source.indexOf(end));
};
const withCtx = context => { context.ctx = context; return context; };

function element(tag = '') {
  return {
    tagName: tag.toUpperCase(), value: '', dataset: {}, children: [], events: {},
    append(...children) { this.children.push(...children); },
    setAttribute() {},
    addEventListener(type, listener) { this.events[type] = listener; }
  };
}

test('admin requires screening only when completing a draft and preserves untouched answers', async () => {
  const responseDetails = element();
  const requirements = [];
  const writes = [];
  const client = {};
  const initial = { screener: 'A123', custom: [17, 'last, first'], legacy: { nested: true } };
  let result = '';
  const context = vm.createContext({
    ...format, responseDetails,
    document: { createElement: element },
    Option: function Option() {},
    isDraftResponse: response => response.status === 'draft',
    activeStaffProfile: {},
    screeningPlaces: [],
    parseCoordinates: () => null,
    markDialogDirty() {},
    setButtonBusy(button, busy) { button.disabled = busy; },
    renderResponses() {},
    isCurrentDialog: () => false,
    updateResponseWithScreeningPhotos: async (id, update) => {
      writes.push(update);
      return { data: { id, status: update.status } };
    },
    window: {
      questionnaireSupabase: client,
      StaffAccess: { canAccess: () => true },
      AdminUI: { help: element, closeHelp() {} },
      AdminPlacePicker: { create: ({ value }) => Object.assign(element(), {
        getValue: () => value, getCoordinates: () => null, dataset: { editKind: 'place' }
      }) },
      ScreeningKits: { mount(root, options) {
        assert.equal(root.children.length, 0);
        assert.equal(options.data.legacy, initial.legacy);
        assert.equal(options.client, client);
        assert.equal(Object.hasOwn(options, 'loadMethods'), false);
        return {
          getPanel: () => element(),
          getResult: () => result,
          validate({ required }) { requirements.push(required); return !required || Boolean(result); },
          collect(data) { if (result) data.screening_interpretation = [`hiv_${result}`]; }
        };
      } }
    }
  });
  vm.runInContext([
    snippet('admin-response-dialog.js', '    function responseEditFields(', '    Object.assign(ctx,'),
    snippet('admin-response-editor.js', '    function createResponseFieldControl(', '    function buildPhotoUploader(')
  ].join('\n'), withCtx(context));
  const response = { id: 1, status: 'draft', response_data: initial };
  const submitEvent = { preventDefault() {} };
  context.appendResponseEditor(response);
  const form = responseDetails.children.at(-1).children[1];
  const complete = form.children.at(-2).children[0].children[0];

  await form.events.submit(submitEvent);
  assert.equal(writes.length, 0);
  complete.checked = false;
  await form.events.submit(submitEvent);
  assert.equal(writes[0].status, undefined);
  assert.equal(writes[0].response_data.custom, initial.custom);
  assert.equal(writes[0].response_data.legacy, initial.legacy);
  assert.equal(writes[0].response_data.screening_interpretation, undefined);
  complete.checked = true;
  result = 'negative';
  await form.events.submit(submitEvent);
  assert.equal(writes[1].status, 'submitted');
  assert.equal(writes[1].response_data.screening_interpretation[0], 'hiv_negative');

  result = '';
  context.appendResponseEditor({ id: 2, status: 'submitted', response_data: initial });
  await responseDetails.children.at(-1).children[1].events.submit(submitEvent);
  assert.equal(writes.length, 3);
  assert.deepEqual(requirements, [true, false, true, false]);
});

test('editor photo selection is cleared on a negative result, even during compression', async () => {
  const panels = { hiv: element(), syphilis: element() };
  const results = { hiv: 'positive', syphilis: '' };
  let finish;
  const context = vm.createContext({
    SCREENING_PHOTO_LABELS,
    document: { createElement: element },
    window: { ScreeningPhoto: { compress: () => new Promise(resolve => { finish = resolve; }) } },
    showStatus(status) { status.hidden = false; }
  });
  vm.runInContext(snippet('admin-response-editor.js', '    function appendEditorPhotoPickers(', '    async function lookupOwnScreenerNumber('), withCtx(context));
  const root = element();
  const getPhotoPicks = context.appendEditorPhotoPickers(root, {
    getPanel: kind => panels[kind],
    getResult: kind => results[kind]
  });
  assert.equal(panels.syphilis.children[0].hidden, true);
  const [pick] = getPhotoPicks();
  pick.input.files = [{}];
  const pending = pick.input.events.change();
  assert.equal(pick.pending, true);
  results.hiv = 'negative';
  root.events.change();
  assert.equal(getPhotoPicks().length, 0);
  assert.equal(pick.input.disabled, true);
  assert.equal(pick.input.value, '');
  results.hiv = 'positive';
  root.events.change();
  finish({ size: 500 });
  await pending;
  assert.equal(getPhotoPicks()[0].blob, null);
  assert.equal(pick.pending, false);
  const current = pick.input.events.change();
  const blob = { size: 400 };
  finish(blob);
  await current;
  assert.equal(getPhotoPicks()[0].blob, blob);
});

test('admin photo writes clean up staged uploads on failure and replace old paths only after save', async () => {
  const oldPath = '10000000-0000-0000-0000-000000000000/hiv.jpg';
  const otherPath = '20000000-0000-0000-0000-000000000000/syphilis.jpg';
  const newPath = '30000000-0000-0000-0000-000000000000/hiv.jpg';
  const calls = [];
  let failUpload = false;
  let failWrite = true;
  const bucket = {
    async upload(path, blob, { contentType, upsert }) {
      calls.push(['upload', path, contentType, upsert]);
      return { error: failUpload && path.endsWith('/syphilis.jpg') ? { message: 'denied' } : null };
    },
    async remove(paths) { calls.push(['remove', ...paths]); }
  };
  const context = vm.createContext({
    SCREENING_PHOTO_LABELS,
    SCREENING_PHOTO_BUCKET: 'screening-test-photos',
    SCREENING_PHOTO_PATH: /^[a-f0-9-]{36}\/(?:hiv|syphilis)\.jpg$/,
    crypto: { randomUUID: () => '30000000-0000-0000-0000-000000000000' },
    window: { questionnaireSupabase: { storage: { from: () => bucket } } },
    SiteData: { responses: { async update(id, update) {
      calls.push(['write', id, update.response_data.screening_photos.hiv]);
      return failWrite ? { error: { message: 'denied' } } : { data: { id } };
    } } }
  });
  vm.runInContext(snippet('admin-response-editor.js', '    async function updateResponseWithScreeningPhotos(', '    Object.assign(ctx,'), withCtx(context));
  const update = { response_data: { screening_photos: { hiv: oldPath, syphilis: otherPath } } };
  const picks = new Map([['hiv', {}]]);
  const expectedUpload = ['upload', newPath, 'image/jpeg', false];

  failUpload = true;
  await assert.rejects(context.updateResponseWithScreeningPhotos(1, update, 'id', new Map([...picks, ['syphilis', {}]])), /denied/);
  assert.equal(calls.some(([action]) => action === 'write'), false);
  assert.deepEqual(calls.at(-1), ['remove', newPath]);
  assert.equal(update.response_data.screening_photos.hiv, oldPath);

  calls.length = 0;
  failUpload = false;
  await context.updateResponseWithScreeningPhotos(1, update, 'id', picks);
  assert.deepEqual(calls, [expectedUpload, ['write', 1, newPath], ['remove', newPath]]);
  assert.equal(update.response_data.screening_photos.hiv, oldPath);

  calls.length = 0;
  failWrite = false;
  await context.updateResponseWithScreeningPhotos(1, update, 'id', picks);
  assert.deepEqual(calls, [expectedUpload, ['write', 1, newPath], ['remove', oldPath]]);
  assert.equal(update.response_data.screening_photos.hiv, newPath);
  assert.equal(update.response_data.screening_photos.syphilis, otherPath);
});
