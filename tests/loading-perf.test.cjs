const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Minimal DOM stub for admin-lazy: elements capture load/error listeners,
// head.append records injected tags, panels form a hidden-ancestor chain.
function lazySandbox() {
  const listeners = {};
  const panels = new Map();
  const injected = [];
  const makeElement = tag => {
    const el = {
      tag, hidden: false, parentElement: null, nodeType: 1, handlers: {},
      addEventListener(name, fn) { el.handlers[name] = fn; },
      remove() { el.removed = true; }
    };
    return el;
  };
  const document = {
    head: { append: el => injected.push(el) },
    createElement: makeElement,
    getElementById: id => panels.get(id) || null,
    addEventListener(name, fn) { (listeners[name] ||= []).push(fn); }
  };
  const context = vm.createContext({ document, console, Promise, Map, Set, Error });
  context.window = context;
  vm.runInContext(read('assets/js/admin-lazy.js'), context);
  const fire = (name, detail) => (listeners[name] || []).forEach(fn => fn({ detail }));
  const panel = (id, { hidden = false, parent = null } = {}) => {
    const el = makeElement('section');
    el.hidden = hidden;
    el.parentElement = parent;
    panels.set(id, el);
    return el;
  };
  return { context, injected, fire, panel, AdminLazy: context.AdminLazy };
}

test('admin layout no longer preloads the five heavy CDN libraries or Leaflet CSS', () => {
  const layout = read('_layouts/admin.html');
  for (const marker of ['leaflet@1.9.4', 'fullcalendar@6.1.15', 'lunar-javascript@1.7.7',
    'opencc-js@1.0.5', 'astronomy-engine@2.1.19']) {
    assert.ok(!layout.includes(marker), `${marker} must be lazy, not in admin.html`);
  }
  const lazyAt = layout.indexOf('admin-lazy.js');
  assert.ok(lazyAt > layout.indexOf('admin-ui.js'), 'admin-lazy after admin-ui');
  for (const user of ['admin-content.js', 'admin-environment.js', 'admin-place-picker.js',
    'admin-screening-map.js', 'admin-forms.js', 'admin.js']) {
    assert.ok(lazyAt < layout.indexOf(user), `admin-lazy before ${user}`);
  }
});

test('lazy registry keeps the exact CDN urls and integrity hashes', () => {
  const { AdminLazy } = lazySandbox();
  const flat = JSON.stringify(AdminLazy.LIBS);
  for (const expected of [
    'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
    'sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH',
    'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
    'sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H',
    'https://cdn.jsdelivr.net/npm/fullcalendar@6.1.15/index.global.min.js',
    'sha384-B1OFx8Gy9GjPu8UbUyXbGQpzll9ubAUQ9agInFJ8NnD7nYG1u/CLR+Sqr5yifl4q',
    'https://cdn.jsdelivr.net/npm/lunar-javascript@1.7.7/lunar.js',
    'sha384-CkiJVUh8zHLFNZYeiszeRw7KEWYDIf1yIZ+jVnZt+omUzQLv2ilCE94w1VItn8uH',
    'https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/dist/umd/cn2t.js',
    'sha384-9JmxkgxoKE5gP14V/eBemUAwCKh8QSb5IFEJje/JNxxh8cn9hKsIs/q5Ho+mfVau',
    'https://cdn.jsdelivr.net/npm/astronomy-engine@2.1.19/astronomy.browser.min.js',
    'sha384-LTVHvxfbG3XHla4Lu0C0s9U18B2sBOuzJIeOoVHm2t05SOOORvMbBMEVjXrGau9g'
  ]) assert.ok(flat.includes(expected), expected);
  assert.deepEqual(Object.keys(AdminLazy.LIBS).sort(),
    ['astronomy', 'fullcalendar', 'leaflet', 'lunar', 'opencc']);
});

test('ensure dedupes concurrent loads and injects style before the map is used', async () => {
  const { context, injected, AdminLazy } = lazySandbox();
  const first = AdminLazy.ensure('leaflet');
  const second = AdminLazy.ensure('leaflet');
  assert.equal(first, second);
  assert.equal(injected.length, 2, 'one stylesheet + one script');
  assert.equal(injected[0].rel, 'stylesheet');
  assert.equal(injected[1].crossOrigin, 'anonymous');
  context.L = {};
  injected.forEach(el => el.handlers.load());
  assert.equal(await first, 'leaflet');
  assert.equal(await AdminLazy.ensure('leaflet'), 'leaflet');
  assert.equal(injected.length, 2, 'already-loaded library is not re-injected');
});

test('ensure failure clears the cache so the next call retries; unknown names reject', async () => {
  const { context, injected, AdminLazy } = lazySandbox();
  await assert.rejects(AdminLazy.ensure('nope'), /unknown lazy library/);
  const failed = AdminLazy.ensure('astronomy');
  injected[0].handlers.error();
  await assert.rejects(failed, /script load failed/);
  assert.ok(injected[0].removed);
  const retry = AdminLazy.ensure('astronomy');
  assert.equal(injected.length, 2, 'retry injects a fresh tag');
  context.Astronomy = {};
  injected[1].handlers.load();
  assert.equal(await retry, 'astronomy');
});

test('every heavy library use point goes through AdminLazy.ensure', () => {
  const expectations = {
    'assets/js/admin-environment.js': ["ensure('astronomy')"],
    'assets/js/admin-content.js': ["ensure('fullcalendar')", "ensure('lunar')", "ensure('opencc')"],
    'assets/js/admin-place-picker.js': ["ensure('leaflet')"],
    'assets/js/admin-event-place.js': ["ensure('leaflet')"],
    'assets/js/admin-screening-map.js': ["ensure('leaflet')"],
    'assets/js/admin-settings-screening.js': ["ensure('leaflet')"]
  };
  for (const [file, markers] of Object.entries(expectations)) {
    const source = read(file);
    markers.forEach(marker => assert.ok(source.includes(marker), `${file} ${marker}`));
  }
  // Distance no longer needs Leaflet at all.
  assert.ok(!read('assets/js/admin-environment.js').includes('window.L'));
});

test('panel first-open: visible runs now, hidden queues until open, subpanel needs visible ancestors', () => {
  const { fire, panel, AdminLazy } = lazySandbox();
  fire('staff-profile-ready', { user_id: 'user-a' });
  const finance = panel('admin-panel-finance', { hidden: true });
  panel('admin-panel-pos', { parent: finance });
  panel('admin-panel-content');
  const calls = [];
  assert.equal(AdminLazy.onPanelFirstOpen('admin-panel-content', 'content', () => calls.push('content')), true);
  assert.equal(AdminLazy.onPanelFirstOpen('admin-panel-pos', 'pos', () => calls.push('pos')), false);
  fire('admin-panel-open', { panelId: 'admin-panel-pos' });
  assert.deepEqual(calls, ['content'], 'subtab selected while finance hidden must not load');
  finance.hidden = false;
  fire('admin-panel-open', { panelId: 'admin-panel-finance' });
  assert.deepEqual(calls, ['content', 'pos']);
  fire('admin-panel-open', { panelId: 'admin-panel-finance' });
  assert.deepEqual(calls, ['content', 'pos'], 'first-open callback runs once');
});

test('queued panel work never fires for a previous account or before profile-ready', () => {
  const { fire, panel, AdminLazy } = lazySandbox();
  const content = panel('admin-panel-content', { hidden: true });
  const calls = [];
  // Registered before any profile (defensive): opening must not flush.
  AdminLazy.onPanelFirstOpen('admin-panel-content', 'content', () => calls.push('stale'));
  content.hidden = false;
  fire('admin-panel-open', { panelId: 'admin-panel-content' });
  assert.deepEqual(calls, []);
  fire('staff-profile-ready', { user_id: 'user-a' });
  AdminLazy.onPanelFirstOpen('admin-panel-content', 'content', () => calls.push('a'));
  assert.deepEqual(calls, ['a'], 'already-visible panel loads on registration');
  content.hidden = true;
  AdminLazy.onPanelFirstOpen('admin-panel-content', 'content', () => calls.push('a-queued'));
  fire('staff-profile-ready', { user_id: 'user-b' });
  content.hidden = false;
  fire('admin-panel-open', { panelId: 'admin-panel-content' });
  assert.deepEqual(calls, ['a'], 'account switch drops queued work');
  AdminLazy.onPanelFirstOpen('admin-panel-content', 'content', () => calls.push('b'));
  AdminLazy.cancel('content');
  content.hidden = true;
  AdminLazy.onPanelFirstOpen('admin-panel-content', 'content', () => calls.push('b-queued'));
  AdminLazy.cancel('content');
  content.hidden = false;
  fire('admin-panel-open', { panelId: 'admin-panel-content' });
  assert.deepEqual(calls, ['a', 'b'], 'cancel drops queued work');
  fire('staff-profile-ready', null);
  content.hidden = true;
  AdminLazy.onPanelFirstOpen('admin-panel-content', 'content', () => calls.push('signed-out'));
  content.hidden = false;
  fire('admin-panel-open', { panelId: 'admin-panel-content' });
  assert.deepEqual(calls, ['a', 'b'], 'signed-out profile never flushes');
});

test('heavy admin modules defer first data load to panel first open', () => {
  const expectations = {
    'assets/js/admin-content.js': "onPanelFirstOpen('admin-panel-content'",
    'assets/js/admin-forms.js': "onPanelFirstOpen('admin-panel-forms'",
    'assets/js/admin-attendance.js': "onPanelFirstOpen('admin-panel-attendance'",
    'assets/js/admin-resource-center.js': "onPanelFirstOpen('admin-panel-center'",
    'assets/js/admin-volunteers.js': "onPanelFirstOpen('admin-panel-volunteers'",
    'assets/js/admin-kit-inventory.js': "onPanelFirstOpen('admin-panel-inventory'",
    'assets/js/admin-pos.js': "onPanelFirstOpen('admin-panel-pos'",
    'assets/js/admin-reconciliation.js': "onPanelFirstOpen('admin-panel-reconciliation'",
    'assets/js/admin-commerce.js': "onPanelFirstOpen('admin-panel-commerce'",
    'assets/js/admin-audit.js': "onPanelFirstOpen('settings-group-audit'",
    'assets/js/admin-staff.js': "onPanelFirstOpen('settings-group-staff'"
  };
  for (const [file, marker] of Object.entries(expectations)) {
    assert.ok(read(file).includes(marker), `${file} ${marker}`);
  }
  // Tab/subtab selection is what flushes the queue.
  assert.ok(read('assets/js/admin.js').includes("'admin-panel-open'"));
  assert.ok(read('assets/js/admin-structure.js').includes("'admin-panel-open'"));
  // Already-lazy modules keep their trigger-only queries: cash ledger
  // setAccess only toggles visibility, global search queries on input,
  // payment-method settings load when the details panel opens.
  const cash = read('assets/js/admin-cash-ledger.js');
  assert.ok(!/function setAccess[\s\S]*?\n  }/.exec(cash)[0].includes('.from('));
  assert.ok(read('assets/js/admin-global-search.js').includes("input.addEventListener('input'"));
  assert.ok(read('assets/js/admin-payment-methods.js').includes("panel.addEventListener('toggle'"));
  // First-screen modules stay immediate.
  for (const file of ['assets/js/admin-onboarding.js', 'assets/js/admin-triage.js',
    'assets/js/admin-saved-views.js']) {
    assert.ok(!read(file).includes('onPanelFirstOpen'), `${file} stays immediate`);
  }
});

test('public layout defers shared scripts and scopes questionnaire/checkin helpers by page', () => {
  const layout = read('_layouts/default.html');
  const scriptTags = [...layout.matchAll(/<script[^>]+src="[^"]+"[^>]*>/g)].map(m => m[0]);
  assert.ok(scriptTags.length > 10);
  scriptTags.forEach(tag => assert.match(tag, /\bdefer\b/, tag));
  assert.ok(scriptTags.every(tag => !tag.startsWith('<script defer src=\"https://translate.google.com/')), 'Google Translate is on-demand');
  const scoped = (file, page) => {
    const at = layout.indexOf(file);
    assert.ok(at > 0, file);
    const before = layout.slice(0, at);
    assert.ok(before.lastIndexOf(`page.url == '${page}'`) > before.lastIndexOf('{% endif %}'),
      `${file} only on ${page}`);
  };
  scoped('screening-photo.js', '/hiva/');
  scoped('payment-methods.js', '/hiva/');
  scoped('screening-kits.js', '/hiva/');
  // #109 工作包7: questionnaire modules split out of main.js, /hiva/ only.
  for (const file of ['questionnaire-place.js', 'questionnaire-contacts.js',
    'questionnaire-screening.js', 'questionnaire.js']) scoped(file, '/hiva/');
  scoped('signature-pad.js', '/checkin/');
  scoped('attendance-checkin.js', '/checkin/');
  // main.js stays global (language menu / staff session).
  assert.ok(layout.includes("'/assets/js/main.js'"));
  // Defer order preserves site-editor capture before runtime mutations.
  assert.ok(layout.indexOf('site-editor.js') < layout.indexOf('i18n.js'));
  assert.ok(layout.indexOf('site-editor.js') < layout.indexOf('main.js'));
});

test('google translate loads only for a non-zh-TW selection', () => {
  const main = read('assets/js/page-language.js');
  assert.ok(main.includes('function ensureGoogleTranslate()'));
  assert.ok(main.includes("script.src = 'https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit'"));
  const apply = main.slice(main.indexOf('function applyGoogleTranslation'));
  assert.ok(apply.includes("if (language === 'zh-TW')"));
  assert.ok(apply.indexOf('ensureGoogleTranslate()') > apply.indexOf("if (language === 'zh-TW')"),
    'zh-TW path returns before loading the widget');
});

test('site-editor publications are one merged query with in-flight dedupe', () => {
  const source = read('assets/js/site-editor.js');
  assert.equal((source.match(/site_editor_publications/g) || []).length, 1);
  assert.ok(source.includes(".in('page_key', keys)"));
  assert.ok(source.includes('publicationLoad'));
  assert.ok(!/localStorage|sessionStorage/.test(source));
});
