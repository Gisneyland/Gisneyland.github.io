const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { readAdminHtml } = require('./admin-html.cjs');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('README code fences are closed and the local-test sentence is complete', () => {
  const readme = read('README.md');
  const fences = readme.split('\n').filter(line => line.startsWith('```'));
  assert.equal(fences.length % 2, 0, 'unclosed code fence');
  assert.doesNotMatch(readme, /提交前可先執行：\s*\n\s*\n##/);
  assert.match(readme, /提交前可先執行 `node --test/);
});

test('README describes validate accurately and lists latest migrations with PR #61 order warning', () => {
  const readme = read('README.md');
  assert.match(readme, /CDN integrity/);
  assert.match(readme, /supabase-migrations/);
  assert.doesNotMatch(readme, /執行相同的 Jekyll build/);
  for (const name of [
    '202612170001_site_content_audit_privacy.sql',
    '202612170002_pos.sql',
    '202612180001_volunteer_signup.sql',
    '202612180002_volunteers.sql',
    '202612180003_volunteer_management.sql',
    '202612180004_volunteer_recognition.sql',
    '202612180005_volunteer_invites_checkin_push.sql'
  ]) {
    assert.ok(readme.includes(name), `README missing ${name}`);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'supabase/migrations', name)), `${name} not in repo`);
  }
  assert.match(readme, /PR #61[\s\S]*202612170001[\s\S]*之後[\s\S]*select\(\*\)/);
});

test('README has no stale not-yet-run claims and states what is not enabled', () => {
  const readme = read('README.md');
  assert.doesNotMatch(readme, /尚未在實際|未實際執行驗證|尚未在實際環境執行/);
  assert.match(readme, /已套用至正式 Supabase/);
  assert.match(readme, /Edge Functions 已部署/);
  assert.match(readme, /尚未啟用：LINE Pay/);
  assert.match(readme, /志工邀請信自動寄送/);
  assert.match(readme, /PWA 推播實際發送/);
  // /volunteer/ is only a redirect; check-in hours are provided, not pending.
  assert.doesNotMatch(readme, /志工在 `\/volunteer\/` 用自己的帳號註冊/);
  assert.match(readme, /`\/volunteer\/` 僅轉址到 `\/admin\/`/);
  assert.doesNotMatch(readme, /尚未提供：[^。]*簽到與時數自動連動/);
});

test('activity page lists upcoming outreach from the shared content.js slots', () => {
  const page = read('pages/activity/index.html');
  const content = read('assets/js/content.js');
  const style = read('assets/css/style.css');
  assert.match(page, /即將到來的外展篩檢/);
  assert.match(page, /id="upcoming-outreach-list"/);
  assert.match(content, /loadUpcomingOutreach\(\)/);
  assert.match(content, /render\(await fetchOutreachSlots\(\)\)/);
  assert.match(content, /SiteCalendarModel\.outreachEvents/);
  assert.match(content, /目前沒有已排定的外展篩檢場次/);
  assert.match(style, /\.outreach-list \{[^}]*display: grid/);
  assert.match(style, /@media \(max-width: 640px\) \{\s*\.outreach-list \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(style, /\.outreach-card \{[^}]*var\(--accent\)/);
});

test('upcoming outreach selection keeps future sessions sorted and capped', () => {
  const content = read('assets/js/content.js');
  const fn = content.slice(content.indexOf('function upcomingOutreachEvents'), content.indexOf('async function loadUpcomingOutreach'));
  const window = { SiteCalendarModel: { outreachEvents: slots => slots } };
  const upcoming = new Function('window', `${fn}; return upcomingOutreachEvents;`)(window);
  const slots = [
    { start: '2027-01-20T14:00', end: '2027-01-20T16:00' },
    { start: '2026-12-01T14:00', end: '2026-12-01T16:00' },
    { start: '2026-12-20T14:00', end: '2026-12-20T16:00' }
  ];
  const result = upcoming(slots, new Date('2026-12-17T12:00:00+08:00'));
  assert.deepEqual(result.map(e => e.start), ['2026-12-20T14:00', '2027-01-20T14:00']);
});

test('login status sits by the buttons and signup submit is sticky on phones', () => {
  const page = readAdminHtml();
  const admin = read('assets/js/admin.js');
  const mobile = read('assets/css/admin-panels.css');
  assert.ok(page.indexOf('id="login-status"') < page.indexOf('class="admin-auth-links"'));
  assert.ok(page.indexOf('id="login-status"') < page.indexOf('id="signup-form"'));
  assert.match(admin, /activeForm\.append\(loginStatus\)/);
  assert.match(mobile, /@media \(max-width: 640px\) \{[\s\S]*#signup-form > \.admin-button\[type="submit"\][\s\S]*position: sticky/);
});

test('volunteer copy matches behaviour: button opens the volunteer form', () => {
  const page = readAdminHtml();
  const admin = read('assets/js/admin.js');
  assert.match(page, /我是志工，前往註冊/);
  assert.match(page, /id="volunteer-signup-form"/);
  assert.match(page, /註冊志工帳號/);
  const handler = admin.slice(admin.indexOf("getElementById('show-volunteer-signup')"), admin.indexOf("volunteerSignupForm.addEventListener('submit'"));
  assert.match(handler, /showAuthForm\(volunteerSignupForm\)/);
  assert.doesNotMatch(handler, /auth\.signUp/);
});
