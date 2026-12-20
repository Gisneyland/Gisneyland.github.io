const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const layout = read('_layouts/admin.html');
const scripts = [...layout.matchAll(/<script[^>]+src="\{% include asset-url\.html path='\/assets\/js\/([^']+)' %\}/g)]
  .map(match => match[1]);

// Structure phase 2 (Refs #65): admin.js split into register(ctx) modules.
const MODULES = [
  ['admin-settings-account.js', 'AdminSettingsAccount', ['saveAccountProfile']],
  ['admin-settings-screening.js', 'AdminSettingsScreening',
    ['createScreeningPlanRule', 'loadScreeningPlan', 'saveScreeningPlan', 'initScreeningPlanRules']],
  ['admin-settings-integration.js', 'AdminSettingsIntegration',
    ['loadExternalLinks', 'loadScreeningInstitutions', 'loadLocalBureaus', 'initializeInstitutionSettings']],
  ['admin-records.js', 'AdminRecords', ['loadResponses', 'renderResponses', 'exportResponses', 'initRecordsColumns']],
  ['admin-screening-map.js', 'AdminScreeningMap',
    ['renderScreeningAnalytics', 'renderScreeningMap', 'initializeMapToggle', 'renderScreeningVolumeLegend']],
  ['admin-response-dialog.js', 'AdminResponseDialog', ['showResponse', 'requestCloseDialog', 'buildTasksPanel']],
  ['admin-response-payments.js', 'AdminResponsePayments',
    ['canReconcilePayments', 'initializePaymentOrderLookup', 'buildPaymentReconciliation']],
  ['admin-response-editor.js', 'AdminResponseEditor', ['appendResponseEditor', 'updateResponseWithScreeningPhotos']],
  ['admin-response-consultation.js', 'AdminResponseConsultation',
    ['appendConsultationWorkflow', 'appendScreeningPhotos']]
];

test('structure-js: layout loads split modules deferred, grouped before admin.js', () => {
  const adminIndex = scripts.indexOf('admin.js');
  assert.ok(adminIndex > 0);
  for (const [file] of MODULES) {
    const index = scripts.indexOf(file);
    assert.ok(index >= 0 && index < adminIndex, `${file} must load before admin.js`);
    assert.match(layout, new RegExp(`<script defer src="\\{% include asset-url\\.html path='/assets/js/${file.replace('.', '\\.')}'`),
      `${file} must be deferred`);
  }
  // Shared helpers and models admin.js reads at load time stay ahead of it.
  for (const file of ['admin-ui.js', 'admin-response-format.js', 'screening-plan-model.js',
    'admin-structure.js', 'admin-onboarding.js']) {
    assert.ok(scripts.indexOf(file) < adminIndex, `${file} before admin.js`);
  }
  // admin.js core shrank from ~5,200 lines; no module is a new monolith.
  assert.ok(read('assets/js/admin.js').split('\n').length < 1200);
  for (const [file] of MODULES) {
    assert.ok(read(`assets/js/${file}`).split('\n').length < 1000, file);
  }
});

test('structure-js: CDC export, XLSX builder and JSZip are lazy, not in layout', () => {
  assert.ok(!layout.includes('admin-cdc-export.js'));
  assert.ok(!layout.includes('cdc-upload-xlsx.js'));
  assert.ok(!layout.includes('jszip'));
  const admin = read('assets/js/admin.js');
  // First click on the export button loads all three, then opens.
  assert.match(admin, /initCdcExportLazy\(\)/);
  assert.match(admin, /loadScript\(sibling\('admin-cdc-export\.js'\)\)/);
  assert.match(admin, /loadScript\(sibling\('cdc-upload-xlsx\.js'\)\)/);
  assert.match(admin, /jszip@3\.10\.1\/dist\/jszip\.min\.js/);
  assert.match(admin, /integrity: 'sha384-\+mbV2IY1Zk\/X1p\/nWllGySJSUN8uMs\+gUAN10Or95UBH0fpj6GfKgPmgC5EXieXG'/);
  assert.match(admin, /ctx\.openCdcExport\?\.\(\)/);
});

test('structure-js: modules register panel functions on ctx without load-time DOM work', () => {
  const window = {};
  // No document in the sandbox: loading and registering must not touch DOM.
  const sandbox = vm.createContext({ window });
  for (const [file, globalName] of MODULES) {
    vm.runInContext(read(`assets/js/${file}`), sandbox);
    assert.equal(typeof window[globalName]?.register, 'function', globalName);
  }
  vm.runInContext(read('assets/js/admin-cdc-export.js'), sandbox);
  assert.equal(typeof window.AdminCdcExport?.register, 'function');

  const ctx = {};
  for (const [, globalName, functions] of MODULES) {
    window[globalName].register(ctx);
    for (const name of functions) assert.equal(typeof ctx[name], 'function', `${globalName}.${name}`);
  }
  window.AdminCdcExport.register(ctx);
  assert.equal(typeof ctx.initializeCdcExport, 'function');
});

test('structure-js: AdminUI.loadScript dedupes, sets integrity and retries after failure', async () => {
  const appended = [];
  const document = {
    createElement: () => ({
      listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; },
      remove() { this.removed = true; }
    }),
    head: { append(script) { appended.push(script); } }
  };
  const window = {};
  vm.runInNewContext(read('assets/js/admin-ui.js'), { window, document, Node: { TEXT_NODE: 3 } });
  const { loadScript } = window.AdminUI;

  const first = loadScript('https://example.test/a.js', { integrity: 'sha384-x', crossOrigin: 'anonymous' });
  const second = loadScript('https://example.test/a.js');
  assert.equal(first, second);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].integrity, 'sha384-x');
  assert.equal(appended[0].crossOrigin, 'anonymous');
  appended[0].listeners.load();
  assert.equal(await first, 'https://example.test/a.js');

  const failing = loadScript('https://example.test/b.js');
  appended[1].listeners.error();
  await assert.rejects(failing, /script load failed/);
  assert.equal(appended[1].removed, true);
  const retry = loadScript('https://example.test/b.js');
  assert.equal(appended.length, 3, 'failed load is retried with a new script');
  appended[2].listeners.load();
  await retry;
});

test('structure-js: AdminUI shared status/busy/icon helpers keep legacy behavior', () => {
  const document = {
    createElement: tag => ({
      tag, className: '', textContent: '', attrs: {},
      setAttribute(name, value) { this.attrs[name] = value; }
    })
  };
  const window = {};
  vm.runInNewContext(read('assets/js/admin-ui.js'), { window, document, Node: { TEXT_NODE: 3 } });
  const { showStatus, setButtonBusy, materialIcon } = window.AdminUI;

  const status = { hidden: true, classList: { toggle(name, on) { this[name] = on; } } };
  showStatus(status, '完成');
  assert.deepEqual([status.textContent, status.hidden, status.classList.error], ['完成', false, false]);
  showStatus(status, '失敗', true);
  assert.equal(status.classList.error, true);

  const label = { textContent: '' };
  const button = {
    disabled: false, childNodes: [],
    querySelector: selector => selector === '[data-button-label]' ? label : null
  };
  setButtonBusy(button, true, '儲存中');
  assert.deepEqual([button.disabled, label.textContent], [true, '儲存中']);

  const icon = materialIcon('check');
  assert.equal(icon.className, 'material-icons notranslate');
  assert.equal(icon.attrs['aria-hidden'], 'true');
  assert.equal(icon.textContent, 'check');
});

test('structure-js: lazy CDC module initializes on demand and opens the dialog', () => {
  const element = () => ({
    hidden: false, open: false, textContent: '', listeners: {}, children: [],
    addEventListener(type, fn) { this.listeners[type] = fn; },
    replaceChildren(...nodes) { this.children = nodes; },
    querySelectorAll: () => [],
    closest: () => ({ hidden: false }),
    showModal() { this.open = true; },
    close() { this.open = false; }
  });
  const button = element();
  const dialog = element();
  const form = element();
  form.elements = {
    includeUploaded: { checked: false },
    bureauId: Object.assign(element(), { value: '' }),
    method: { value: 'cdc' },
    unit: { value: 'cdc' }
  };
  const byId = {
    'cdc-export-status': element(), 'cdc-export-skipped': element(),
    'cdc-export-scope': element(), 'cdc-export-mark': element(),
    'cdc-export-generate': element(), 'cdc-export-close': element()
  };
  const window = {};
  const sandbox = vm.createContext({
    window,
    document: { getElementById: id => byId[id] },
    localStorage: { getItem: () => null, setItem() {} },
    FormData: class { entries() { return []; } },
    Option: class { constructor(label, value) { this.label = label; this.value = value; } },
    CdcUploadModel: {
      UNITS: { cdc: '疾管署' },
      buildImportRows: () => ({ rows: [], skipped: [] })
    }
  });
  vm.runInContext(read('assets/js/admin-cdc-export.js'), sandbox);
  const ctx = {
    cdcExportButton: button, cdcExportDialog: dialog, cdcExportForm: form,
    selectedResponseIds: new Set(), responses: [], localBureaus: [],
    screeningInstitutions: [], getFilteredResponses: () => [],
    showStatus() {}, setButtonBusy() {}
  };
  window.AdminCdcExport.register(ctx);
  ctx.initializeCdcExport();
  assert.equal(typeof ctx.openCdcExport, 'function');
  assert.equal(button.listeners.click, ctx.openCdcExport);
  ctx.openCdcExport();
  assert.equal(dialog.open, true);
});
