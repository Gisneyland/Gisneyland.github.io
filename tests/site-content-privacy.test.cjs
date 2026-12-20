const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Columns the public site and admin editor may read. created_by is private
// staff audit metadata and must never appear in a read grant or select list.
const readableColumns = [
  'id', 'content_type', 'title', 'category', 'summary', 'body', 'body_format',
  'url', 'discussion_urls', 'location', 'event_start', 'event_end',
  'is_published', 'published_at', 'created_at', 'updated_at', 'is_all_day',
  'event_start_at', 'event_end_at', 'location_latitude', 'location_longitude',
  'recurrence_frequency', 'recurrence_weekdays', 'recurrence_ordinal',
  'recurrence_weekday', 'recurrence_until', 'show_on_screening_map'
];

function selectColumns(source) {
  const match = source.match(/\.from\('site_content'\)\s*(?:\/\/[^\n]*\n\s*)?\.select\('([^']+)'\)/);
  assert.ok(match, 'site_content must be read with an explicit column list');
  return match[1].split(',').map(column => column.trim());
}

test('public and admin site_content reads exclude created_by', () => {
  const content = read('assets/js/content.js');
  assert.doesNotMatch(content, /\.from\('site_content'\)\.select\('\*'\)/);
  assert.deepEqual(selectColumns(content), readableColumns);
  // Admin list omits edit-only heavy columns (issue #109); the single-row
  // edit fetch reads the full readable set. Neither may read created_by.
  const admin = read('assets/js/admin-content.js');
  assert.doesNotMatch(admin, /\.from\('site_content'\)\.select\('\*'\)/);
  const heavy = ['body', 'body_format', 'url', 'discussion_urls'];
  assert.deepEqual(selectColumns(admin),
    readableColumns.filter(column => !heavy.includes(column)));
  const selects = [...admin.matchAll(/\.from\('site_content'\)\s*(?:\/\/[^\n]*\n\s*)?\.select\('([^']+)'\)/g)]
    .map(match => match[1].split(',').map(column => column.trim()));
  assert.ok(selects.some(columns =>
    JSON.stringify(columns) === JSON.stringify(readableColumns)),
    'edit fetch must read the full readable column set');
  selects.forEach(columns => assert.ok(!columns.includes('created_by')));
});

test('site_content read grants exclude created_by', () => {
  const migration = read('supabase/migrations/202612170001_site_content_audit_privacy.sql');
  assert.match(migration, /revoke select on table public\.site_content from anon, authenticated;/);
  const grant = migration.match(/grant select \(([^)]+)\) on table public\.site_content/);
  assert.ok(grant, 'migration must grant column-level select');
  // The 202612170001 grant predates show_on_screening_map; the later
  // migration grants exactly that one extra column.
  assert.deepEqual(
    grant[1].split(',').map(column => column.trim()).filter(Boolean),
    readableColumns.filter(column => column !== 'show_on_screening_map')
  );

  const flagMigration = read('supabase/migrations/202612180007_screening_map_event_flag.sql');
  assert.match(flagMigration, /add column if not exists show_on_screening_map boolean not null default false/);
  const flagGrant = flagMigration.match(/grant select \(([^)]+)\)\s+on table public\.site_content/);
  assert.ok(flagGrant, 'screening-map migration must grant column-level select');
  assert.deepEqual(
    flagGrant[1].split(',').map(column => column.trim()).filter(Boolean),
    ['show_on_screening_map']
  );

  const schema = read('supabase/schema.sql');
  assert.doesNotMatch(schema, /grant select on table public\.site_content/);
  assert.match(schema, /show_on_screening_map boolean not null default false/);
  const schemaGrant = schema.match(/grant select \(([^)]+)\) on table public\.site_content/);
  assert.ok(schemaGrant, 'schema.sql must grant column-level select');
  assert.ok(!schemaGrant[1].includes('created_by'));
  assert.ok(schemaGrant[1].includes('show_on_screening_map'));
});

test('screening places data uses aliases and list sources', () => {
  const data = read('_data/screening_places.yml');
  assert.doesNotMatch(data, /alaiases/);
  // sources/aliases must be block lists, not inline scalars, because the
  // place search joins and spreads them as arrays.
  assert.doesNotMatch(data, /^[ \t]+(sources|aliases):[ \t]+\S/m);
  for (const entry of data.split(/^- name:/m).slice(1)) {
    assert.match(entry, /^\s+aliases:\n(?:\s+- .+\n)+/m);
    assert.match(entry, /^\s+sources:\n(?:\s+- .+\n)+/m);
    assert.match(entry, /^\s+coordinates: \[[\d.]+,\s*[\d.]+\]/m);
  }
});

test('place search tolerates scalar sources and aliases', () => {
  const main = read('assets/js/questionnaire-place.js');
  assert.match(main, /Array\.isArray\(place\.sources\) \? place\.sources : \[place\.sources \|\| '在地地標'\]/);
  assert.match(main, /Array\.isArray\(place\.aliases\) \? place\.aliases : \[\]/);
});
