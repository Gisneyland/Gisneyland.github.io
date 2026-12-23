const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = p => fs.readFileSync(p, 'utf8');

test('outreach feed: generous timeout, one retry, empty results never cached', () => {
  const c = read('assets/js/content.js');
  assert.match(c, /setTimeout\(\(\) => controller\.abort\(\), 30000\)/);
  assert.match(c, /slots = await requestOutreachSlots\(\);\s*\} catch \(firstError\) \{[\s\S]*?slots = await requestOutreachSlots\(\);/);
  // Only non-empty results enter sessionStorage.
  assert.match(c, /if \(slots\.length\) \{\s*try \{ sessionStorage\.setItem\(OUTREACH_CACHE_KEY/);
  // A cached empty or stale entry is ignored, not rendered as the empty state.
  assert.match(c, /!parsed\.slots\.length/);
  assert.match(c, /OUTREACH_CACHE_MAX_AGE/);
});

test('outreach load failure is distinct from the empty state and offers retry', () => {
  const c = read('assets/js/content.js');
  assert.match(c, /目前沒有已排定的外展篩檢場次/);
  assert.match(c, /retry\.textContent = '重新載入外展場次'/);
  assert.match(c, /retry\.addEventListener\('click'/);
});

test('public feed backend: one listUsers call, concurrent loads, warm cache', () => {
  const fn = read('supabase/functions/public-calendar-feed/index.ts');
  assert.doesNotMatch(fn, /\.getUserById\(/);
  assert.match(fn, /const authPageSize = 100;/);\n  assert.match(fn, /listUsers\(\{ page, perPage: authPageSize \}\)/);\n  assert.match(fn, /page <= maxAuthPages/);
  assert.match(fn, /await Promise\.all\(\[\s*client\.from\('admin_profiles'\)/);
  assert.match(fn, /function cachedOutreach\(/);
  // Failures are evicted from the warm cache, never served repeatedly.
  assert.match(fn, /if \(!result && outreachCache\?\.value === value\) outreachCache = null;/);
});

test('map-mode segmented labels are centered with symmetric padding', () => {
  const css = read('assets/css/admin-dashboard.css');
  assert.match(css, /\.map-mode-control label \{[^}]*justify-content: center;[^}]*padding: 0 var\(--space-3\);/s);
  assert.match(css, /\.map-mode-control label span \{[^}]*text-align: center;/s);
  const mobile = read('assets/css/admin-mobile.css');
  assert.match(mobile, /\.map-mode-control label \{ font-size: var\(--text-sm\); padding: 0 var\(--space-2\); \}/);
});
