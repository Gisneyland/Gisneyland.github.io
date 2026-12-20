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
