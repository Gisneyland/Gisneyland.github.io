const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const CdcUploadModel = require('../assets/js/cdc-upload-model.js');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function element() {
  return {
    value: '', hidden: false, disabled: false, dataset: {}, children: [], listeners: {},
    attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }, append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, callback) { this.listeners[type] = callback; },
    dispatchEvent() {}, contains() { return false; }, focus() {},
    get childElementCount() { return this.children.length; }
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function placeReviewHarness(responses, update, get) {
  const panel = element();
  const dashboardStatus = element();
  const pickerOptions = [];
  let currentResponses = responses;
  const candidates = [
    { label: 'Place A', coordinates: [120, 24] },
    { label: 'Place B', coordinates: [121, 25] }
  ];
  const context = vm.createContext({
    window: {
      StaffAccess: { canAccess: () => true },
      AdminPlacePicker: {
        validCoordinates: () => true,
        create(options) {
          pickerOptions.push(options);
          const picker = element();
          picker.getValue = () => options.value;
          picker.getCoordinates = () => [120, 24];
          return picker;
        }
      }
    },
    document: {
      getElementById: id => id === 'screening-place-review' ? panel : dashboardStatus,
      createElement: element
    },
    activeStaffProfile: {},
    dashboardStatus,
    CdcUploadModel,
    responses: currentResponses,
    normalizePlace: value => String(value || '').trim().toLowerCase(),
    screeningPlaces: [],
    findPlaceCandidates: () => candidates.map(place => ({ place })),
    SiteData: { responses: {
      updateIfCurrent: (id, updatedAt, patch, returning) => update(id, patch, updatedAt, returning),
      get: id => get ? get(id) : Promise.resolve({
        data: currentResponses.find(response => response.id === id), error: null
      })
    } },
    showStatus(status, message, isError) {
      status.textContent = message;
      status.hidden = false;
      status.isError = isError;
    },
    renderResponses() { context.renderPlaceReview(context.responses); }
  });
  const source = read('assets/js/admin-screening-map.js');
  const code = source.slice(source.indexOf('    function renderPlaceReview('),
    source.indexOf('    function getPositiveResultCountForMap('));
  context.ctx = context;
  context.savingPlaceReviewGroups = new Set();
  vm.runInContext(`${code}\nthis.renderPlaceReview = renderPlaceReview;`, context);
  return {
    context, panel, dashboardStatus, pickerOptions,
    render: () => context.renderPlaceReview(context.responses),
    setResponses(nextResponses) { currentResponses = nextResponses; context.responses = currentResponses; }
  };
}

test('invalid screening date ranges clear the place review panel', () => {
  const source = read('assets/js/admin-screening-map.js');
  const start = source.indexOf('    function renderScreeningAnalytics(');
  const end = source.indexOf('    // 找不到或有多個可能地點的紀錄', start);
  const context = vm.createContext({
    document: {
      getElementById: () => ({ textContent: '' }),
      querySelector: () => ({ value: 'all' })
    },
    ExternalTasksModel: { summarize: () => ({ done: 0, total: 0 }) },
    getConsultationCode: () => '',
    getResponseTasks: () => [],
    filterResponsesForMap: () => null,
    renderScreeningMap: (...args) => { context.mapArguments = args; },
    renderPlaceReview: (...args) => { context.placeReviewArguments = args; }
  });
  context.ctx = context;
  vm.runInContext(source.slice(start, end), context);
  context.renderScreeningAnalytics([]);

  assert.deepEqual(Array.from(context.mapArguments[0]), []);
  assert.deepEqual(Array.from(context.placeReviewArguments[0]), []);
});

test('coordinate hotspots have stable distinct keys and reflect current records', () => {
  const source = read('assets/js/admin-screening-map.js');
  const code = source.slice(source.indexOf('    function parseCoordinates('), source.indexOf('    function initializeMapToggle()'));
  const context = vm.createContext({
    window: { AdminPlacePicker: { validCoordinates: () => true } },
    screeningPlaces: [], distanceBetweenKm: () => Infinity, normalizePlace: value => value
  });
  context.ctx = context;
  vm.runInContext(code, context);
  const response = (place, coordinates) => ({ response_data: {
    screening_place: place, screening_place_coordinates: coordinates
  } });
  const first = context.findScreeningPlace(response('同名', '120.1001,24.1001'));
  const different = context.findScreeningPlace(response('同名', '121.1001,25.1001'));
  const edited = context.findScreeningPlace(response('新名稱', '120.1002,24.1002'));
  assert.notEqual(context.placeKey(first), context.placeKey(different));
  assert.equal(context.placeKey(first), context.placeKey(edited));
  assert.equal(edited.label, '新名稱');
  assert.deepEqual(Array.from(edited.coordinates), [120.1002, 24.1002]);
});

test('admin GPS callbacks cannot overwrite a later choice or report stale errors', async () => {
  const callbacks = [];
  const window = { setTimeout, requestAnimationFrame() {}, AdminPlaceSearch: { reverse: async () => [] } };
  const context = vm.createContext({
    window, document: { createElement: element }, navigator: { geolocation: {
      getCurrentPosition(success, failure) { callbacks.push({ success, failure }); }
    } }, Event, AbortController
  });
  vm.runInContext(read('assets/js/admin-place-picker.js'), context);
  const picker = window.AdminPlacePicker.create({
    value: '', coordinates: [120, 24], localPlaces: [{ label: 'landmark', coordinates: [121, 25] }]
  });
  const [controls, actions, status] = picker.children;
  const [pickerBox] = controls.children;
  const [input, options] = pickerBox.children;
  assert.equal(input.attributes['aria-labelledby'], 'response-edit-label-screening_place');
  assert.match(read('assets/js/admin-response-editor.js'), /label\.id = `response-edit-label-\$\{key\}`/);
  const locate = actions.children[1];
  locate.listeners.click();
  input.listeners.focus();
  options.children[0].listeners.click();
  callbacks[0].success({ coords: { latitude: 26, longitude: 122 } });
  assert.equal(picker.getValue(), 'landmark');
  assert.deepEqual(Array.from(picker.getCoordinates()), [121, 25]);
  locate.listeners.click();
  input.value = 'manual';
  input.listeners.input();
  callbacks[1].failure();
  assert.notEqual(status.textContent, '無法取得目前位置；請確認瀏覽器定位權限，或在地圖上選點。');
  assert.equal(picker.getValue(), 'manual');
  assert.equal(picker.getCoordinates(), null);
});

function frontend() {
  const ids = ['screening_place', 'screening-locate-button', 'screening_place_coordinates',
    'screening-place-suggestions', 'screening-place-status', 'screening-place-map',
    'screening-place-map-canvas', 'screening-place-info-button', 'screening-place-info-popover'];
  const elements = Object.fromEntries(ids.map(id => [id, element()]));
  elements['screening-place-info-button'].parentElement = element();
  const form = { listeners: {}, addEventListener(type, callback) { this.listeners[type] = callback; },
    removeEventListener(type, callback) { if (this.listeners[type] === callback) delete this.listeners[type]; } };
  elements.screening_place.form = form;
  const requests = [];
  const gps = [];
  const mapHandlers = {};
  const marker = { addTo() { return this; }, on() {}, setLatLng() {} };
  const map = { setView() { return this; }, on(name, callback) { mapHandlers[name] = callback; }, invalidateSize() {}, remove() {} };
  const window = { L: { map: () => map, marker: () => marker, tileLayer: () => ({ addTo() {} }) },
    requestAnimationFrame: callback => callback() };
  const context = vm.createContext({
    window, document: { getElementById: id => elements[id], createElement: element, addEventListener() {}, removeEventListener() {} },
    navigator: { geolocation: { getCurrentPosition(success, failure) { gps.push({ success, failure }); } } },
    fetch: () => { const request = deferred(); requests.push(request); return request.promise; },
    URLSearchParams, AbortController, setTimeout, clearTimeout
  });
  const source = read('assets/js/questionnaire-place.js');
  vm.runInContext(source.slice(source.indexOf('function initializeScreeningPlace('), source.indexOf('function initializeLocationPickers(')), context);
  const reset = context.initializeScreeningPlace();
  return { elements, requests, gps, mapHandlers, form, reset };
}

const response = label => ({ ok: true, json: async () => ({ features: [{ properties: { name: label } }] }) });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('scheduled place defaults include coordinates without overriding existing input', async () => {
  const { elements: e } = frontend();
  const source = read('assets/js/questionnaire-place.js');
  const context = vm.createContext({
    document: { getElementById: id => e[id] }, Intl, Date
  });
  vm.runInContext(source.slice(source.indexOf('function applyPreferredScreeningPlace('),
    source.indexOf('function initializeScreeningPlace(')), context);
  const preferences = { rules: [{
    frequency: 'weekly', weekdays: [0, 1, 2, 3, 4, 5, 6],
    startTime: '00:00', endTime: '23:59',
    place: { label: 'custom venue', coordinates: [120.9718534, 24.8035879] }
  }] };
  // Use a fixed Taipei time away from the daily boundary.
  context.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-12-04T04:00:00Z'])); }
  };
  const state = { state: 'staff', screeningPreferences: preferences };
  context.applyPreferredScreeningPlace(Promise.resolve(state));
  await flush();
  assert.equal(e.screening_place.value, 'custom venue');
  assert.equal(e.screening_place_coordinates.value, '120.971853,24.803588');

  e.screening_place.value = 'manual';
  e.screening_place.listeners.input();
  assert.equal(e.screening_place_coordinates.value, '');
  context.applyPreferredScreeningPlace(Promise.resolve(state));
  await flush();
  assert.equal(e.screening_place.value, 'manual');
  assert.equal(e.screening_place_coordinates.value, '');

  e.screening_place.value = '';
  preferences.rules[0].place.coordinates = [999, 24];
  e.screening_place_coordinates.value = 'stale';
  context.applyPreferredScreeningPlace(Promise.resolve(state));
  await flush();
  assert.equal(e.screening_place.value, 'custom venue');
  assert.equal(e.screening_place_coordinates.value, '');
});

test('frontend map selection synchronizes immediately and ignores stale reverse lookups', async () => {
  const { elements: e, requests, gps, mapHandlers, reset } = frontend();
  e['screening_place'].value = 'old landmark';
  e['screening-locate-button'].listeners.click();
  gps[0].success({ coords: { longitude: 120, latitude: 24 } });
  assert.equal(e.screening_place.value, '24.00000, 120.00000');
  assert.equal(e.screening_place_coordinates.value, '120.000000,24.000000');
  mapHandlers.click({ latlng: { lng: 121, lat: 25 } });
  assert.equal(e.screening_place.value, '25.00000, 121.00000');
  assert.equal(e.screening_place_coordinates.value, '121.000000,25.000000');
  requests[1].resolve(response('new'));
  await flush();
  requests[0].resolve(response('old'));
  await flush();
  assert.equal(e.screening_place.value, 'new');
  assert.equal(e.screening_place_coordinates.value, '121.000000,25.000000');
  mapHandlers.click({ latlng: { lng: 122, lat: 26 } });
  e.screening_place.value = 'manual';
  e.screening_place.listeners.input();
  requests[2].resolve(response('stale'));
  await flush();
  assert.equal(e.screening_place.value, 'manual');
  assert.equal(e.screening_place_coordinates.value, '');
  mapHandlers.click({ latlng: { lng: 123, lat: 27 } });
  reset();
  e.screening_place.value = '';
  requests[3].resolve(response('stale after reset'));
  await flush();
  assert.equal(e.screening_place.value, '');
  assert.equal(e.screening_place_coordinates.value, '');
});

test('frontend ignores GPS results after manual changes or reset', () => {
  const { elements: e, gps, requests, reset } = frontend();
  e['screening-locate-button'].listeners.click();
  e.screening_place.value = 'manual';
  e.screening_place.listeners.input();
  gps[0].success({ coords: { longitude: 120, latitude: 24 } });
  assert.equal(e.screening_place.value, 'manual');
  assert.equal(e.screening_place_coordinates.value, '');
  assert.equal(requests.length, 0);
  e['screening-locate-button'].listeners.click();
  reset();
  gps[1].failure({ code: 1 });
  assert.equal(e['screening-place-status'].hidden, true);
});

test('native form reset invalidates pending location results and removes its handler on destroy', async () => {
  const { elements: e, gps, requests, form, reset } = frontend();
  e['screening-locate-button'].listeners.click();
  gps[0].success({ coords: { longitude: 120, latitude: 24 } });
  e['screening-locate-button'].listeners.click();

  form.listeners.reset();
  e.screening_place.value = '';
  e.screening_place_coordinates.value = '';
  gps[1].success({ coords: { longitude: 121, latitude: 25 } });
  requests[0].resolve(response('stale reverse lookup'));
  await flush();

  assert.equal(e.screening_place.value, '');
  assert.equal(e.screening_place_coordinates.value, '');

  reset.destroy();
  assert.equal(form.listeners.reset, undefined);
});

test('alias matches prefer the longest alias and flag ties as ambiguous', () => {
  const source = read('assets/js/admin-screening-map.js');
  const code = source.slice(source.indexOf('    function parseCoordinates('), source.indexOf('    function initializeMapToggle()'));
  const context = vm.createContext({
    window: { AdminPlacePicker: { validCoordinates: () => true } },
    CdcUploadModel,
    screeningPlaces: [
      { name: 'A', label: 'A館', aliases: ['風城'], coordinates: [120, 24] },
      { name: 'B', label: 'B館', aliases: ['風城公園'], coordinates: [121, 25] },
      { name: 'C', label: 'C站', aliases: ['車站'], coordinates: [122, 26] },
      { name: 'D', label: 'D站', aliases: ['車站'], coordinates: [123, 27] }
    ],
    distanceBetweenKm: () => Infinity, normalizePlace: value => String(value || '')
  });
  context.ctx = context;
  vm.runInContext(code, context);
  const response = place => ({ response_data: { screening_place: place } });
  assert.equal(context.findScreeningPlace(response('風城公園')).name, 'B');
  assert.equal(context.findScreeningPlace(response('車站')), null);
  assert.equal(context.findPlaceCandidates(response('車站')).length, 2);
  assert.equal(context.findScreeningPlace(response('不存在')), null);
});

test('place review locks a group across rerenders and gives each picker a row label', async () => {
  const firstUpdate = deferred();
  const updateCalls = [];
  const responses = [
    { id: 'one', response_data: { screening_place: 'unknown' } },
    { id: 'two', response_data: { screening_place: 'unknown' } },
    { id: 'three', response_data: { screening_place: 'other' } }
  ];
  const harness = placeReviewHarness(responses, (id, changes) => {
    updateCalls.push({ id, changes });
    return updateCalls.length === 1
      ? firstUpdate.promise
      : Promise.resolve({ data: { updated_at: 'now' }, error: null });
  });

  harness.render();
  let rows = harness.panel.children.slice(2);
  const firstHeading = rows[0].children[0];
  const secondHeading = rows[1].children[0];
  assert.notEqual(firstHeading.id, secondHeading.id);
  assert.equal(harness.pickerOptions[0].fieldKey, firstHeading.id.replace('response-edit-label-', ''));
  assert.equal(harness.pickerOptions[1].fieldKey, secondHeading.id.replace('response-edit-label-', ''));

  const save = rows[0].children[1].children[0].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updateCalls.length, 1);
  assert.ok(rows[0].children[1].children.every(button => button.disabled));
  assert.equal(rows[0].children[3].disabled, true);

  harness.render();
  rows = harness.panel.children.slice(2);
  assert.ok(rows[0].children[1].children.every(button => button.disabled));
  assert.equal(rows[0].children[3].disabled, true);
  assert.equal(rows[1].children[1].children[0].disabled, false);
  await rows[0].children[1].children[1].listeners.click();
  assert.equal(updateCalls.length, 1);

  firstUpdate.resolve({ data: { updated_at: 'now' }, error: null });
  await save;
  assert.equal(updateCalls.length, 2);
  assert.equal(rows[0].children[1].children[0].disabled, true);
  assert.equal(harness.panel.children[2].children[1].children[0].disabled, false);
});

test('place review reports failures in dashboard status and releases the group lock', async () => {
  const responses = [{ id: 'one', response_data: { screening_place: 'unknown' } }];
  const harness = placeReviewHarness(responses, async () => { throw new Error('save failed'); });
  harness.render();

  await harness.panel.children[2].children[1].children[0].listeners.click();

  assert.equal(harness.dashboardStatus.textContent, '1 筆儲存失敗，請稍後再試。');
  assert.equal(harness.dashboardStatus.isError, true);
  assert.equal(harness.panel.children[2].children[1].children[0].disabled, false);
});

test('place review applies successful saves to responses loaded during the batch', async () => {
  const pendingUpdate = deferred();
  const responses = [{ id: 'one', response_data: { screening_place: 'unknown' } }];
  const harness = placeReviewHarness(responses, () => pendingUpdate.promise);
  harness.render();

  const save = harness.panel.children[2].children[1].children[0].listeners.click();
  const reloadedResponses = [{ id: 'one', response_data: { screening_place: 'unknown' } }];
  harness.setResponses(reloadedResponses);
  pendingUpdate.resolve({ data: { updated_at: 'latest' }, error: null });
  await save;

  assert.equal(reloadedResponses[0].response_data.screening_place, 'Place A');
  assert.equal(reloadedResponses[0].response_data.screening_place_coordinates, '120,24');
  assert.equal(reloadedResponses[0].updated_at, 'latest');
});

test('place review preserves a newer response snapshot when a save reply is delayed', async () => {
  const pendingUpdate = deferred();
  const responses = [{ id: 'one', response_data: { screening_place: 'unknown' } }];
  const harness = placeReviewHarness(responses, () => pendingUpdate.promise);
  harness.render();

  const save = harness.panel.children[2].children[1].children[0].listeners.click();
  const reloadedResponses = [{
    id: 'one',
    updated_at: '2026-12-05T16:00:02.000Z',
    response_data: {
      screening_place: 'Place A',
      screening_place_coordinates: '120,24',
      referral_note: 'new note'
    }
  }];
  harness.setResponses(reloadedResponses);
  pendingUpdate.resolve({
    data: { updated_at: '2026-12-05T16:00:01.000Z' }, error: null
  });
  await save;

  assert.equal(reloadedResponses[0].response_data.referral_note, 'new note');
  assert.equal(reloadedResponses[0].response_data.screening_place, 'Place A');
  assert.equal(reloadedResponses[0].updated_at, '2026-12-05T16:00:02.000Z');
});

test('place review retries conflicting writes using the latest response data', async () => {
  const latest = {
    id: 'one',
    updated_at: 'newer',
    response_data: { screening_place: 'unknown', hiv_positive_appointment: '2026-12-04', referral_note: 'new note' }
  };
  const updates = [];
  const harness = placeReviewHarness([
    { id: 'one', updated_at: 'older', response_data: { screening_place: 'unknown', referral_note: 'old note' } }
  ], async (id, patch, expectedUpdatedAt) => {
    updates.push({ patch, expectedUpdatedAt });
    if (expectedUpdatedAt === 'older') return { data: null, error: null };
    return { data: { updated_at: 'saved' }, error: null };
  }, (() => {
    let calls = 0;
    return async () => (++calls === 1
      ? { data: { id: 'one', updated_at: 'older', response_data: { screening_place: 'unknown', referral_note: 'old note' } }, error: null }
      : { data: latest, error: null });
  })());
  harness.render();

  await harness.panel.children[2].children[1].children[0].listeners.click();

  assert.deepEqual(updates.map(update => update.expectedUpdatedAt), ['older', 'newer']);
  assert.equal(updates[1].patch.response_data.referral_note, 'new note');
  assert.equal(updates[1].patch.response_data.hiv_positive_appointment, '2026-12-04');
  assert.equal(updates[1].patch.response_data.screening_place, 'Place A');
});
