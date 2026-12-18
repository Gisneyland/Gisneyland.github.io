const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = p => fs.readFileSync(p, 'utf8');

test('drawer secondaries live in overlay sheet, primary row untouched', () => {
  const nav = read('assets/js/admin-nav.js');
  assert.match(nav, /admin-nav-sheet/);
  assert.match(nav, /sheet\.append\(\.\.\.withHeadings\(originalTabs\.filter\(tab => !tab\.hasAttribute\('data-nav-primary'\)\)\)\)/);
  const css = read('assets/css/admin-mobile.css');
  assert.match(css, /\.admin-nav\.is-more-open \.admin-nav-sheet \{[^}]*position: absolute;[^}]*bottom: 100%/s);
  assert.doesNotMatch(css, /is-more-open \.admin-tabs \{[^}]*flex-wrap/s);
});

test('more button keeps active state via aria-selected observer', () => {
  assert.match(read('assets/js/admin-nav.js'), /MutationObserver\(\(\) => \{ syncMore\(\); syncGroupHeadings\(\); \}\)/);
});

test('outreach feed shared, timed out, cached', () => {
  const c = read('assets/js/content.js');
  assert.match(c, /outreachSlotsPromise/);
  assert.match(c, /AbortController/);
  assert.match(c, /30000/);
  assert.match(c, /sessionStorage\.setItem\(OUTREACH_CACHE_KEY/);
  assert.match(c, /if \(cached\) render\(cached\)/);
  // upcoming list shows all future slots (limit 12), not just current month
  assert.match(c, /upcomingOutreachEvents\(slots, now = new Date\(\), limit = 12\)/);
});

test('subnav fade, map-mode and privacy padding use tokens', () => {
  const css = read('assets/css/admin-overrides.css') + read('assets/css/admin-staff.css');
  assert.match(css, /\.attendance-subnav \{[^}]*mask-image/s);
  assert.match(css, /\.staff-privacy-notice \{\s*padding: var\(--space-4\)/);
});
