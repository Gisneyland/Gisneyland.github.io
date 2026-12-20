const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const lines = file => read(file).split('\n').length;

test('main.js is a slim shell; questionnaire logic lives in /hiva/-only modules (#109 工作包7)', () => {
  assert.ok(lines('assets/js/main.js') < 120, 'main.js stays a bootstrap shell');
  const main = read('assets/js/main.js');
  assert.ok(!main.includes('questionnaire-form') || main.includes('window.Questionnaire.init'));
  for (const gone of ['initializeQuestionnaire(', 'collectFormData', 'ensureGoogleTranslate',
    'initializeStaffSessionIndicator', 'initializeScreeningPlace(']) {
    assert.ok(!main.includes(`function ${gone}`), `${gone} moved out of main.js`);
  }
  const layout = read('_layouts/default.html');
  for (const file of ['questionnaire-place.js', 'questionnaire-contacts.js',
    'questionnaire-screening.js', 'questionnaire.js']) {
    assert.ok(layout.includes(`'/assets/js/${file}'`), `${file} loaded`);
  }
  // Shell modules are precached; questionnaire modules are page-scoped.
  const shell = read('_data/shell_scripts.yml');
  for (const file of ['page-language.js', 'staff-session.js', 'site-editor-dialogs.js']) {
    assert.ok(shell.includes(`/assets/js/${file}`), `${file} in SW precache list`);
  }
  assert.ok(!shell.includes('questionnaire'), 'questionnaire modules not precached');
});

test('split modules expose frozen APIs and keep no shared mutable globals', () => {
  const expectations = {
    'assets/js/page-language.js': 'global.PageLanguage = Object.freeze',
    'assets/js/staff-session.js': 'global.StaffSession = Object.freeze',
    'assets/js/questionnaire-place.js': 'global.QuestionnairePlace = Object.freeze',
    'assets/js/questionnaire-contacts.js': 'global.QuestionnaireContacts = Object.freeze',
    'assets/js/questionnaire-screening.js': 'global.QuestionnaireScreening = Object.freeze',
    'assets/js/questionnaire.js': 'global.Questionnaire = Object.freeze',
    'assets/js/site-editor-dialogs.js': 'global.SiteEditorDialogs = Object.freeze'
  };
  for (const [file, marker] of Object.entries(expectations)) {
    assert.ok(read(file).includes(marker), `${file} exports a frozen API`);
  }
  // Language state is read through the getter, never a bare global.
  for (const file of ['assets/js/questionnaire.js', 'assets/js/questionnaire-contacts.js',
    'assets/js/staff-session.js', 'assets/js/main.js']) {
    assert.ok(!/\bselectedPageLanguage\b/.test(read(file)), `${file} uses PageLanguage.selected`);
  }
});

test('site-editor dialogs are decoupled from the inline editor closure', () => {
  assert.ok(lines('assets/js/site-editor-inline.js') < 760);
  const inline = read('assets/js/site-editor-inline.js');
  assert.ok(inline.includes('global.SiteEditorDialogs.create({'));
  for (const gone of ['function findReplace', 'function sourceEditor',
    'function mediaEditor', 'function componentEditor', 'function makeDialog']) {
    assert.ok(!inline.includes(gone), `${gone} moved to site-editor-dialogs.js`);
  }
  const layout = read('_layouts/default.html');
  assert.ok(layout.indexOf('site-editor-dialogs.js') < layout.indexOf('site-editor-inline.js'),
    'dialogs load before inline');
});

test('admin panels are Jekyll includes assembled by a slim page (#109 工作包7)', () => {
  const page = read('pages/admin/index.html');
  assert.ok(page.length < 2000, 'admin page only assembles includes');
  const includes = [...page.matchAll(/\{% include (admin\/[\w-]+\.html) %\}/g)].map(m => m[1]);
  assert.ok(includes.length >= 10, 'panels split into includes');
  for (const file of includes) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', '_includes', file)), `${file} exists`);
  }
  const { readAdminHtml } = require('./admin-html.cjs');
  const html = readAdminHtml();
  // Every tab panel id survives exactly once in the expanded markup.
  for (const id of ['admin-panel-questionnaire', 'admin-panel-content', 'admin-panel-forms',
    'admin-panel-finance', 'admin-panel-volunteer', 'admin-panel-inventory',
    'admin-panel-attendance', 'admin-panel-settings', 'admin-login', 'admin-dashboard']) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, `${id} exactly once`);
  }
  // Settings captures are defined before the settings panel outputs them.
  assert.ok(html.indexOf('{% capture account_settings %}') < html.indexOf('{{ account_settings }}'));
  assert.ok(html.indexOf('{% capture payment_method_settings %}') < html.indexOf('{{ payment_method_settings }}'));
});
