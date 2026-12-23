const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function element() {
  return {
    value: '', hidden: false, disabled: false, dataset: {}, children: [], listeners: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, callback) { this.listeners[type] = callback; },
    focus() {}
  };
}

function pickerHarness(search = async () => []) {
  const window = {
    L: {
      map: () => ({ setView() { return this; }, on() {}, invalidateSize() {} }),
      tileLayer: () => ({ addTo() {} })
    },
    requestAnimationFrame: callback => callback(),
    AdminPlaceSearch: { search, label: feature => feature.properties?.name || 'result' }
  };
  const context = vm.createContext({
    window,
    document: { createElement: element },
    navigator: {},
    Event,
    AbortController,
    setTimeout
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'assets/js/admin-place-picker.js'), 'utf8');
  vm.runInContext(source, context);
  return { window, picker: window.AdminPlacePicker.create() };
}

test('coordinate validator rejects missing, blank, non-numeric and out-of-range values', () => {
  const { window } = pickerHarness();
  const valid = window.AdminPlacePicker.validCoordinates;
  for (const value of [
    [null, 24], [undefined, 24], ['', 24], ['   ', 24], [true, 24],
    ['north', 24], [120, NaN], [180.0001, 24], [120, 90.0001],
    null, [120], [120, 24, 1]
  ]) assert.equal(valid(value), false, JSON.stringify(value));
});

test('coordinate validator preserves valid zero coordinates and numeric strings', () => {
  const { window } = pickerHarness();
  const valid = window.AdminPlacePicker.validCoordinates;
  assert.equal(valid([0, 0]), true);
  assert.equal(valid(['0', '0']), true);
  assert.equal(valid([-180, 90]), true);
});

test('picker initialization and updates never coerce missing coordinates into zero', () => {
  const { window, picker } = pickerHarness();
  const invalidInitial = window.AdminPlacePicker.create({ coordinates: [null, 24] });
  assert.equal(invalidInitial.getCoordinates(), null);
  picker.setPlace('missing coordinate', ['', 24]);
  assert.equal(picker.getCoordinates(), null);
  picker.setPlace('zero coordinate', [0, 0]);
  assert.deepEqual(Array.from(picker.getCoordinates()), [0, 0]);
});

test('remote search filters raw missing coordinates before any numeric conversion', async () => {
  const { picker } = pickerHarness(async () => [
    { properties: { name: 'missing' }, geometry: { coordinates: [null, 24] } },
    { properties: { name: 'blank' }, geometry: { coordinates: ['', 24] } },
    { properties: { name: 'zero' }, geometry: { coordinates: [0, 0] } }
  ]);
  const [controls, , , mapBox] = picker.children;
  const [pickerBox] = controls.children;
  const [input] = pickerBox.children;
  const searchButton = controls.children[1];
  input.value = 'place';
  await searchButton.listeners.click();
  const options = pickerBox.children[1];
  assert.deepEqual(options.children.map(option => option.children[0] ? option.children[0].textContent : option.textContent), ['zero']);
  assert.deepEqual(Array.from(picker.getCoordinates() || []), []);
});
