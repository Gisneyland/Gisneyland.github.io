const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('asset hash manifest matches every css/js file (per-file cache busting)', () => {
  const manifestPath = path.join(root, '_data/asset_hashes.json');
  console.log('ASSET HASH DEBUG', process.cwd(), root, fs.realpathSync(manifestPath), read('_data/asset_hashes.json').match(/admin-cash-ledger[^\\n]*/)?.[0]);
  const { buildHashes, render } = require('../scripts/build-asset-hashes.cjs');
  const actual = read('_data/asset_hashes.json');
  const computed = render(buildHashes());
  console.log('ASSET HASH ASSERT', actual.match(/admin-cash-ledger[^\\n]*/)?.[0], computed.match(/admin-cash-ledger[^\\n]*/)?.[0]);
  assert.equal(actual, computed, 'run: node scripts/build-asset-hashes.cjs');
  const hashes = JSON.parse(read('_data/asset_hashes.json'));
  assert.ok(Object.keys(hashes).length > 100);
  for (const [file, hash] of Object.entries(hashes)) {
    assert.match(hash, /^[0-9a-f]{10}$/, file);
    assert.ok(fs.existsSync(path.join(root, file)), file);
  }
  // Distinct files must not share one deploy-wide token.
  assert.ok(new Set(Object.values(hashes)).size > 100);
});

test('layouts and SW use per-file hashes, never the commit SHA token', () => {
  for (const file of ['_layouts/default.html', '_layouts/admin.html',
    '_includes/media-resolver.html', 'sw.js']) {
    const source = read(file);
    assert.ok(!source.includes('asset_v'), `${file} still uses asset_v`);
    assert.ok(!source.includes('build_revision'), file);
  }
  assert.match(read('_includes/asset-url.html'), /site\.data\.asset_hashes\[include\.path\]/);
  // Dynamically loaded modules get their own hashes.
  const dynamic = read('_includes/asset-hashes.html');
  for (const name of ['i18n/en.js', 'i18n/bn.js', 'admin-cdc-export.js', 'cdc-upload-xlsx.js']) {
    assert.ok(dynamic.includes(name), name);
  }
  assert.match(read('assets/js/i18n.js'), /AssetHashes\?\.\[`\/assets\/js\/i18n\/\$\{locale\}\.js`\]/);
  assert.match(read('assets/js/admin.js'), /AssetHashes\?\.\[`\/assets\/js\/\$\{name\}`\]/);
});

test('SW precaches shell pages/scripts, throttles SWR, skips staff pages', () => {
  const sw = read('sw.js');
  assert.match(sw, /const CACHE = 'gisneyland-shell-v2'/);
  for (const page of ['"/news/"', '"/activity/"', '"/screening/"', '"/support/"', '"/about/"']) {
    assert.ok(sw.includes(page), page);
  }
  assert.match(sw, /for script in site\.data\.shell_scripts/);
  assert.match(sw, /for style in site\.data\.shell_styles/);
  // Image extensions join the runtime cache (gen0 news photos included).
  assert.match(sw, /jpe\?g\|webp\|gif\|avif/);
  // Hashed assets: cache-first. Unhashed: SWR throttled by Date age.
  assert.match(sw, /searchParams\.has\('v'\)/);
  assert.match(sw, /REVALIDATE_MS = 6 \* 60 \* 60 \* 1000/);
  assert.match(sw, /headers\.get\('date'\)/);
  // Staff surfaces are never cached as pages.
  assert.match(sw, /NO_CACHE_PATHS/);
  assert.ok(!sw.includes('"/admin/" | relative_url }}",\n  \'{{ "/checkin'), 'admin not precached');
  const scripts = read('_data/shell_scripts.yml').split('\n')
    .filter((line) => line.startsWith('- ')).map((line) => line.slice(2).trim());
  assert.ok(scripts.length >= 10);
  for (const script of scripts) {
    assert.ok(fs.existsSync(path.join(root, script)), `${script} missing: cache.addAll would fail`);
    assert.ok((read('_layouts/default.html') + read('_includes/media-resolver.html')).includes(script), `${script} not loaded by default layout`);
  }
});

test('Materialize JS removed; icons and font stack fixed', () => {
  const layout = read('_layouts/default.html');
  assert.ok(!layout.includes('materialize.min.js'), 'Materialize JS must stay removed');
  assert.ok(layout.includes('materialize.min.css'), 'Materialize CSS kept for btn/card base');
  const main = read('assets/js/main.js');
  assert.ok(!/M\.(Tooltip|FormSelect)/.test(main));
  for (const file of ['_layouts/default.html', '_layouts/admin.html']) {
    const source = read(file);
    assert.match(source, /rel="preconnect" href="https:\/\/fonts\.gstatic\.com" crossorigin/, file);
    assert.match(source, /Material\+Icons&display=block/, file);
    assert.ok(!/family=Noto/.test(source), `${file} must not web-load Noto Sans TC`);
  }
  const style = read('assets/css/style.css');
  assert.match(style, /font-family: "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", system-ui, sans-serif/);
  assert.match(style, /\.material-icons \{[^}]*width: 1em;[^}]*overflow: hidden;/s);
  assert.match(read('assets/css/admin-base.css'), /\.admin-body \.material-icons \{[^}]*width: 1em;/s);
  // Native selects visible again now that FormSelect is gone.
  assert.match(style, /select:not\(\[hidden\]\) \{ display: block; \}/);
});

test('skeleton/min-height CLS guards on news, calendar, commerce, screening', () => {
  const style = read('assets/css/style.css');
  for (const rule of ['[data-managed-news] { min-height:', '#activity-calendar { min-height:',
    '#upcoming-outreach-list { min-height:', '#screening-place-list { min-height:',
    '#commerce-donation, #commerce-charity { min-height:', '.skeleton-block {']) {
    assert.ok(style.includes(rule), rule);
  }
  assert.match(style, /@media \(prefers-reduced-motion: reduce\) \{\s*\.skeleton-block \{ animation: none; \}/);
  assert.ok(read('index.html').includes('skeleton-block'));
  assert.ok(read('pages/news/index.html').includes('news-skeletons'));
  assert.ok(read('pages/activity/index.html').includes('skeleton-block is-tall'));
  assert.ok(read('pages/support/index.html').includes('skeleton-block'));
  assert.ok(read('pages/screening/index.html').includes('skeleton-block'));
  // Calendar skeleton is dropped before FullCalendar takes over.
  assert.match(read('assets/js/content.js'), /calendarElement\.replaceChildren\?\.\(\);\s*\n\s*const calendar = new FullCalendar/);
});

test('images reserve aspect-ratio; srcset validated, never invented', () => {
  assert.match(read('assets/css/commerce.css'), /\.commerce-image\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*3;[^}]*object-fit:\s*contain;/s);
  assert.match(read('assets/js/public-commerce.js'), /decoding: 'async', width: 800, height: 600/);
  assert.match(read('assets/css/rich-content.css'), /\.rc-content img:not\(\[width\]\) \{ aspect-ratio: 4 \/ 3;/);
  const rich = read('assets/js/rich-content.js');
  assert.match(rich, /IMG: \['src', 'srcset', 'sizes'/);
  assert.match(rich, /function safeSrcset/);
  assert.match(rich, /copy\.decoding = 'async'/);
  // gen0 media links untouched: resolver still passes non-media:// through.
  assert.match(read('assets/js/media-resolver.js'), /if \(!parsed\) return value;/);
});

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map
  };
}

test('government calendar: TTL cache, no revalidate inside TTL, stale fallback', async () => {
  const GovernmentCalendar = require('../assets/js/government-calendar.js');
  const storage = fakeStorage();
  const days = [{ date: '20260101', isHoliday: true, description: '元旦' }];
  let calls = 0;
  const fetchOk = async () => { calls += 1; return { ok: true, json: async () => days }; };
  const now = Date.UTC(2026, 11, 20);

  assert.deepEqual(await GovernmentCalendar.fetchYear(2026, { fetch: fetchOk, storage, now }), days);
  assert.equal(calls, 1);
  // Within the 7-day TTL for the current year: served from cache, no fetch.
  assert.deepEqual(await GovernmentCalendar.fetchYear(2026, { fetch: fetchOk, storage, now: now + 6 * 86400000 }), days);
  assert.equal(calls, 1);
  // Past TTL: refetch.
  await GovernmentCalendar.fetchYear(2026, { fetch: fetchOk, storage, now: now + 8 * 86400000 });
  assert.equal(calls, 2);
  // Fetch failure with a stale cache falls back to the stale days.
  const fetchFail = async () => { throw new Error('offline'); };
  assert.deepEqual(
    await GovernmentCalendar.fetchYear(2026, { fetch: fetchFail, storage, now: now + 30 * 86400000 }), days);
  // No cache + failure rejects so callers can warn.
  await assert.rejects(
    GovernmentCalendar.fetchYear(2030, { fetch: fetchFail, storage: fakeStorage(), now }));
  // TTL policy: past years long, future years short.
  assert.ok(GovernmentCalendar.ttlMs(2020, now) > GovernmentCalendar.ttlMs(2026, now));
  assert.ok(GovernmentCalendar.ttlMs(2027, now) < GovernmentCalendar.ttlMs(2026, now));
  // Both callers delegate; neither revalidates with no-cache anymore.
  for (const file of ['assets/js/content.js', 'assets/js/admin-content.js']) {
    assert.match(read(file), /GovernmentCalendar\.fetchYear\(year\)/, file);
    assert.ok(!read(file).includes("cache: 'no-cache'"), file);
  }
  assert.ok(read('_layouts/default.html').indexOf('government-calendar.js')
    < read('_layouts/default.html').indexOf("path='/assets/js/content.js'"));
  assert.ok(read('_layouts/admin.html').indexOf('government-calendar.js')
    < read('_layouts/admin.html').indexOf("path='/assets/js/admin-content.js'"));
});
