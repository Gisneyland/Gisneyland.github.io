const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('deploy-functions workflow deploys all six functions with correct JWT settings', t => {
  // The GitHub App used to push this branch cannot write workflow files
  // (403 Resource not accessible by integration), so the workflow must be
  // added through the GitHub UI; see the PR description for its contents.
  if (!fs.existsSync(path.join(root, '.github/workflows/deploy-functions.yml'))) {
    t.skip('deploy-functions.yml not added yet (needs GitHub UI, see PR description)');
    return;
  }
  const workflow = read('.github/workflows/deploy-functions.yml');
  assert.match(workflow, /supabase\/functions\/\*\*/);
  assert.match(workflow, /workflow_dispatch/);
  assert.match(workflow, /secrets\.SUPABASE_ACCESS_TOKEN/);
  assert.match(workflow, /secrets\.SUPABASE_PROJECT_ID/);
  // Missing secrets must fail loudly instead of pretending to deploy.
  assert.match(workflow, /缺少 repo secret SUPABASE_ACCESS_TOKEN/);
  assert.match(workflow, /缺少 repo secret SUPABASE_PROJECT_ID/);
  const noJwt = workflow.match(/for fn in ([^;]+); do\n\s+supabase functions deploy "\$fn" --project-ref "\$SUPABASE_PROJECT_ID" --no-verify-jwt/);
  assert.ok(noJwt, 'no-verify-jwt deploy loop exists');
  assert.deepEqual(noJwt[1].split(' ').sort(),
    ['public-calendar-feed', 'screening-payments', 'staff-calendar-feed', 'submit-questionnaire']);
  const withJwt = workflow.match(/for fn in ([^;]+); do\n\s+supabase functions deploy "\$fn" --project-ref "\$SUPABASE_PROJECT_ID"\n/);
  assert.ok(withJwt, 'JWT deploy loop exists');
  assert.deepEqual(withJwt[1].split(' ').sort(),
    ['environment-feeds', 'invite-staff', 'invite-volunteer']);
});

test('institutions without coordinates are labelled as not appearing in outreach planning', () => {
  const admin = read('assets/js/admin-settings-integration.js');
  assert.match(admin, /validCoordinates\(institution\.coordinates\) \? \[\] : \['未定位，不會出現在外展規劃'\]/);
});

test('jekyll excludes backend, test and script directories from the published site', () => {
  const config = read('_config.yml');
  for (const dir of ['supabase/', 'tests/', 'scripts/']) {
    assert.match(config, new RegExp(`^  - ${dir.replace('/', '\\/')}$`, 'm'), dir);
  }
});

test('homepage title is not duplicated and SEO meta is present', () => {
  const layout = read('_layouts/default.html');
  assert.match(layout, /\{% if page\.title == site\.title %\}\{\{ site\.title \}\}/);
  assert.match(layout, /<link rel="canonical" href="\{\{ page\.url \| absolute_url \}\}">/);
  assert.match(layout, /<meta property="og:image" content="\{\{ '\/assets\/images\/icon-512\.png' \| absolute_url \}\}">/);
  assert.ok(fs.existsSync(path.join(root, 'assets/images/icon-512.png')), 'og:image file exists');
});

test('admin layout is noindex', () => {
  assert.match(read('_layouts/admin.html'), /<meta name="robots" content="noindex, nofollow">/);
});

test('failed outreach load clears stale slots instead of keeping them editable', () => {
  const source = read('assets/js/admin-content.js');
  const loadOutreach = source.match(/async function loadOutreach\(\) \{[\s\S]*?\n  \}/);
  assert.ok(loadOutreach, 'loadOutreach exists');
  assert.match(loadOutreach[0], /catch \{[\s\S]*outreachSlots = \[\];[\s\S]*無法載入外展時段/);
});
