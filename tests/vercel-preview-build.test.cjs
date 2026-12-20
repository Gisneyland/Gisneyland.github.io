const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  assertPreviewEnvironment,
  readProductionConfig,
  createPreviewStub,
  scanOutputDirectory
} = require('../scripts/vercel-preview-build.cjs');

const productionSource = `const SUPABASE_URL = 'https://project-ref.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_fixture_key_123456789';
`;

test('Preview guard fails closed outside the Vercel Preview environment', () => {
  assert.doesNotThrow(() => assertPreviewEnvironment({ VERCEL_ENV: 'preview' }));
  for (const env of [{ VERCEL_ENV: 'production' }, { VERCEL_ENV: 'development' }, {}]) {
    assert.throws(() => assertPreviewEnvironment(env), /Refusing to build/);
  }
});

test('production Supabase settings are extracted and validated before replacement', () => {
  assert.deepEqual(readProductionConfig(productionSource), {
    url: 'https://project-ref.supabase.co',
    key: 'sb_publishable_fixture_key_123456789'
  });
  assert.throws(() => readProductionConfig('const SUPABASE_URL = "https://project-ref.supabase.co";'), /SUPABASE_ANON_KEY/);
  assert.throws(() => readProductionConfig(`const SUPABASE_URL = 'http://project-ref.supabase.co'; const SUPABASE_ANON_KEY = 'fixture';`), /valid hosted Supabase/);
});

test('Preview stub cannot initialize or expose the production Supabase client', () => {
  const stub = createPreviewStub();
  assert.match(stub, /SUPABASE_PREVIEW_DISABLED = true/);
  assert.doesNotMatch(stub, /createClient|SUPABASE_URL|SUPABASE_ANON_KEY|supabase\.co|sb_publishable_/);
});

test('artifact scan rejects the production URL, exact key, and publishable-key pattern', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vercel-preview-'));
  const output = path.join(root, '_site');
  await fs.mkdir(path.join(output, 'assets/js'), { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const config = readProductionConfig(productionSource);
  await fs.writeFile(path.join(output, 'index.html'), '<main>Preview content</main>');
  await assert.doesNotReject(() => scanOutputDirectory(output, config));

  await fs.writeFile(path.join(output, 'assets/js/leak.js'), `const endpoint = '${config.url}';`);
  await assert.rejects(() => scanOutputDirectory(output, config), /production Supabase project URL/);

  await fs.writeFile(path.join(output, 'assets/js/leak.js'), `const token = '${config.key}';`);
  await assert.rejects(() => scanOutputDirectory(output, config), /production Supabase publishable\/anon key/);

  await fs.writeFile(path.join(output, 'assets/js/leak.js'), `const token = 'sb_publishable_another_key_123456789';`);
  await assert.rejects(() => scanOutputDirectory(output, config), /Supabase publishable key pattern/);
});
