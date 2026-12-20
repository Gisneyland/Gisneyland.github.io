const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { readAdminHtml } = require('./admin-html.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const migration = read('supabase/migrations/202612190002_form_management.sql');
const schema = read('supabase/schema.sql');
const edgeFunction = read('supabase/functions/submit-form/index.ts');
const adminForms = read('assets/js/admin-forms.js');
const publicForm = read('assets/js/public-form.js');
const adminPage = readAdminHtml();
const adminJs = read('assets/js/admin.js');
const adminLayout = read('_layouts/admin.html');
const defaultLayout = read('_layouts/default.html');

test('migration and schema.sql stay in sync and are re-runnable', () => {
  for (const sql of [migration, schema]) {
    assert.match(sql, /create table if not exists public\.forms/);
    assert.match(sql, /create table if not exists public\.form_submissions/);
    assert.match(sql, /linked_content_id uuid references public\.site_content\(id\) on delete set null/);
    assert.match(sql, /on conflict \(slug\) do nothing/);
    assert.match(sql, /drop policy if exists "Anyone can view published forms"/);
  }
});

test('RLS: public reads published definitions only, submissions are staff-only', () => {
  assert.match(migration, /using \(status = 'published'\)/);
  assert.doesNotMatch(migration, /on table public\.form_submissions to anon/);
  assert.match(migration, /revoke all on table public\.form_submissions from anon, authenticated/);
  const formsGrant = migration.match(/grant select \(([\s\S]*?)\) on table public\.forms to anon, authenticated/);
  assert.ok(formsGrant && !formsGrant[1].includes('created_by'));
  const submissionsGrant = migration.match(/grant select \(([^)]*)\)\s*on table public\.form_submissions to authenticated/);
  assert.ok(submissionsGrant && !submissionsGrant[1].includes('ip_hash'));
  assert.ok((migration.match(/has_admin_permission\('site_content\.manage'\)/g) || []).length >= 8);
});

test('seed forms are drafts pending staff confirmation', () => {
  for (const slug of [
    'friendly-medical-consult', 'substance-support-group',
    'volunteer-application', 'visit-space-inquiry', 'event-registration-template'
  ]) {
    assert.ok(migration.includes(`'${slug}'`), slug);
  }
  assert.equal((migration.match(/\n\s*'draft',/g) || []).length, 5, 'all seeds stay draft');
});

test('edge function validates, honeypots, rate-limits and uses service role', () => {
  assert.match(edgeFunction, /verify_jwt = false/);
  assert.match(edgeFunction, /payload\.website/);
  assert.match(edgeFunction, /RATE_LIMIT_PER_IP/);
  assert.match(edgeFunction, /ip_hash/);
  assert.match(edgeFunction, /form\.status !== 'published'/);
  assert.match(edgeFunction, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(edgeFunction, /\.insert\(\{ form_id: form\.id/);
  assert.match(edgeFunction, /https:\/\/gisneyland\.github\.io/);
});

test('admin panel is wired into the content group with register(ctx)', () => {
  assert.match(adminPage, /id="admin-tab-forms"/);
  assert.match(adminPage, /id="admin-panel-forms"/);
  assert.match(adminPage, /id="admin-forms-root"/);
  assert.match(adminJs, /window\.AdminForms/);
  assert.match(adminJs, /\['admin-tab-forms', canManageContent\]/);
  assert.match(adminForms, /function register\(ctx\)/);
  assert.match(adminForms, /staff-profile-ready/);
  assert.match(adminForms, /submissionsToCsv/);
  assert.match(adminLayout, /admin-forms\.js/);
  assert.match(adminLayout, /admin-forms\.css/);
  assert.match(adminLayout, /form-model\.js/);
});

test('public page renders by slug, supports embeds and posts via the function', () => {
  const page = read('pages/forms/index.html');
  assert.match(page, /permalink: \/forms\//);
  assert.match(page, /id="public-form-root"/);
  assert.match(publicForm, /data-form-slug/);
  assert.match(publicForm, /functions\.invoke\('submit-form'/);
  assert.match(publicForm, /honeypot/);
  assert.match(publicForm, /htmlFor/);
  assert.match(defaultLayout, /public-form\.js/);
  assert.match(defaultLayout, /form-model\.js/);
  const style = read('assets/css/style.css');
  assert.match(style, /\.public-form-submit \{[^}]*min-height: 44px/);
  const adminCss = read('assets/css/admin-forms.css');
  assert.doesNotMatch(adminCss, /#[0-9a-fA-F]{3,8}\b/, 'admin forms CSS uses tokens only');
});
