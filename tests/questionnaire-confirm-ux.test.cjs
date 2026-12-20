const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const main = read('assets/js/questionnaire.js');
const css = read('assets/css/style.css');

test('confirmation page is the editor: all questions expanded in place', () => {
  assert.match(main, /const enterReview = \(\) => \{/);
  assert.match(main, /form\.classList\.add\('is-reviewing'\)/);
  // Entering review no longer renders a read-only summary and advances.
  assert.match(main, /#profile-review-button'\)\) \{\s+if \(!validateStep\(steps\[currentStep\]\)\) return;\s+enterReview\(\);/);
  // Screener summary groups all open with edit buttons always visible.
  assert.match(main, /details\.open = true;/);
  assert.match(main, /editButton\.hidden = false;/);
  assert.doesNotMatch(main, /details\.open = index === 0;/);
});

test('conditional questions update live and are badged with text labels', () => {
  assert.match(main, /因答案變更顯示，請確認/);
  assert.match(main, /reviewBadge\(step, 'changed', changed \? '已變更' : ''\)/);
  assert.match(main, /if \(reviewMode\) \{ refreshReview\(\); return; \}/);
  assert.match(main, /尚有 \$\{missing\.length\} 題必填未完成/);
  assert.match(main, /跳到未完成題目/);
  assert.match(main, /返回修改（回到第一題）/);
});

test('handoff validates missing required before leaving review', () => {
  assert.match(main, /#handoff-screening-button'\)\) \{\s+if \(reviewMode\) \{\s+const missing = refreshReview\(\);/);
  assert.match(main, /exitReview\(\);/);
});

test('submit buttons do not overflow and stack on mobile', () => {
  const split = css.match(/\.profile-submit-split > \.btn \{([^}]*)\}/)[1];
  assert.match(split, /height: auto;/);
  assert.match(split, /white-space: normal;/);
  assert.match(split, /min-height: 2\.75rem;/);
  assert.match(css, /\.profile-submit-split \{\s+flex-direction: column;\s+\}/);
});

test('sticky submit bar clears the bottom navigation and badges use tokens', () => {
  const bar = css.match(/\.review-submit-bar \{([^}]*)\}/)[1];
  assert.match(bar, /position: sticky;/);
  assert.match(bar, /bottom: calc\(6\.25rem \+ env\(safe-area-inset-bottom\)\);/);
  assert.match(css, /#questionnaire-form\.is-reviewing \.is-changed \{[^}]*var\(--accent-soft\)/);
  assert.match(css, /#questionnaire-form\.is-reviewing \.is-new \{[^}]*var\(--focus\)/);
  assert.match(css, /#questionnaire-form\.is-reviewing \.is-missing \{[^}]*var\(--danger\)/);
});
