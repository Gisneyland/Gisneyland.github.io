const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const zlib = require('node:zlib');
const {
  assertPreviewEnvironment,
  createBuildEnvironment,
  readProductionConfig,
  createPreviewStub,
  scanOutputDirectory
} = require('../scripts/vercel-preview-build.cjs');

const productionSource = "const SUPABASE_URL = 'https://project-ref.supabase.co';\n"
  + "const SUPABASE_ANON_KEY = 'sb_publishable_fixture_key_123456789';\n";

test('Preview guard fails closed outside the Vercel Preview environment', () => {
  assert.doesNotThrow(() => assertPreviewEnvironment({ VERCEL_ENV: 'preview' }));
  for (const env of [{ VERCEL_ENV: 'production' }, { VERCEL_ENV: 'development' }, {}]) {
    assert.throws(() => assertPreviewEnvironment(env), /Refusing to build/);
  }
});

test('Jekyll build environment explicitly uses UTF-8 locales', () => {
  const env = createBuildEnvironment({
    PATH: '/usr/bin',
    LANG: 'C',
    LC_ALL: 'C',
    LC_CTYPE: 'POSIX',
    VERCEL_ENV: 'preview'
  });
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.VERCEL_ENV, 'preview');
  assert.equal(env.LANG, 'C.UTF-8');
  assert.equal(env.LC_ALL, 'C.UTF-8');
  assert.equal(env.LC_CTYPE, 'C.UTF-8');
});

test('production Supabase settings are extracted and validated before replacement', () => {
  assert.deepEqual(readProductionConfig(productionSource), {
    url: 'https://project-ref.supabase.co',
    key: 'sb_publishable_fixture_key_123456789'
  });
  assert.throws(() => readProductionConfig('const SUPABASE_URL = "https://project-ref.supabase.co";'), /SUPABASE_ANON_KEY/);
  assert.throws(
    () => readProductionConfig('const SUPABASE_URL = "http://project-ref.supabase.co"; const SUPABASE_ANON_KEY = "fixture";'),
    /valid hosted Supabase/
  );
  for (const unsafeUrl of [
    'https://project-ref.supabase.co.evil.example',
    'https://user@project-ref.supabase.co',
    'https://project-ref.supabase.co:8443',
    'https://project-ref.supabase.co/path'
  ]) {
    const source = 'const SUPABASE_URL = "' + unsafeUrl + '"; const SUPABASE_ANON_KEY = "fixture";';
    assert.throws(() => readProductionConfig(source), /valid hosted Supabase/);
  }
});

test('Preview stub cannot initialize or expose the production Supabase client', () => {
  const stub = createPreviewStub();
  assert.match(stub, /SUPABASE_PREVIEW_DISABLED = true/);
  assert.match(stub, /delete window\.SUPABASE_URL/);
  assert.match(stub, /delete window\.questionnaireSupabase/);
  assert.match(stub, /SUPABASE_FUNCTION_NAME = ""/);
  assert.match(stub, /preview-safety-banner/);
  assert.match(stub, /付款功能均已停用/);
  assert.doesNotMatch(stub, /createClient|SUPABASE_URL =|SUPABASE_ANON_KEY|supabase\.co|sb_publishable_/);
});

test('artifact scan rejects the production URL, exact key, and publishable-key pattern', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vercel-preview-'));
  const output = path.join(root, '_site');
  await fs.mkdir(path.join(output, 'assets/js'), { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const config = readProductionConfig(productionSource);
  await fs.writeFile(path.join(output, 'index.html'), '<main>Preview content</main>');
  await assert.doesNotReject(() => scanOutputDirectory(output, config));

  await fs.writeFile(path.join(output, 'assets/js/leak.js'), "const endpoint = '" + config.url + "';");
  await assert.rejects(() => scanOutputDirectory(output, config), /production Supabase project URL/);

  await fs.writeFile(path.join(output, 'assets/js/leak.js'), "const token = '" + config.key + "';");
  await assert.rejects(() => scanOutputDirectory(output, config), /production Supabase publishable\/anon key/);

  await fs.writeFile(path.join(output, 'assets/js/leak.js'), "const token = 'sb_publishable_another_key_123456789';");
  await assert.rejects(() => scanOutputDirectory(output, config), /Supabase publishable key pattern/);
});

test('artifact scan detects binary, encoded, gzip, and brotli Supabase secrets', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vercel-preview-encoded-'));
  const output = path.join(root, '_site');
  await fs.mkdir(output, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const config = readProductionConfig(productionSource);
  await fs.writeFile(path.join(output, 'binary.dat'), Buffer.concat([Buffer.from([0, 255, 1]), Buffer.from(config.key)]));
  await assert.rejects(() => scanOutputDirectory(output, config), /production Supabase publishable\/anon key/);
  await fs.rm(path.join(output, 'binary.dat'));
  await fs.writeFile(path.join(output, 'encoded.js'), Buffer.from(Buffer.from(config.key).toString('base64')));
  await assert.rejects(() => scanOutputDirectory(output, config), /production Supabase publishable\/anon key/);
  await fs.rm(path.join(output, 'encoded.js'));
  await fs.writeFile(path.join(output, 'bundle.js.gz'), zlib.gzipSync(Buffer.from(config.url)));
  await assert.rejects(() => scanOutputDirectory(output, config), /gzip decoded/);
  await fs.rm(path.join(output, 'bundle.js.gz'));
  await fs.writeFile(path.join(output, 'bundle.js.br'), zlib.brotliCompressSync(Buffer.from(config.url)));
  await assert.rejects(() => scanOutputDirectory(output, config), /brotli decoded/);
});

test('artifact scan rejects a symbolic-link output root', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vercel-preview-root-symlink-'));
  const realOutput = path.join(root, 'real-output');
  const output = path.join(root, '_site');
  await fs.mkdir(realOutput, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.symlink(realOutput, output);
  await assert.rejects(
    () => scanOutputDirectory(output, readProductionConfig(productionSource)),
    /not a real directory/);
});

test('artifact scan fails closed on malformed compressed assets', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vercel-preview-corrupt-'));
  const output = path.join(root, '_site');
  await fs.mkdir(output, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const config = readProductionConfig(productionSource);
  await fs.writeFile(path.join(output, 'broken.js.gz'), Buffer.from('not-gzip'));
  await assert.rejects(() => scanOutputDirectory(output, config));
  await fs.rm(path.join(output, 'broken.js.gz'));
  await fs.writeFile(path.join(output, 'broken.js.br'), Buffer.from('not-brotli'));
  await assert.rejects(() => scanOutputDirectory(output, config));
});

test('artifact scan rejects file and directory symbolic links', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vercel-preview-symlink-'));
  const output = path.join(root, '_site');
  const outside = path.join(root, 'outside.txt');
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(outside, 'no secret here');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.symlink(outside, path.join(output, 'linked-file.txt'));
  await assert.rejects(() => scanOutputDirectory(output, readProductionConfig(productionSource)), /symbolic link/);
  await fs.rm(path.join(output, 'linked-file.txt'));
  await fs.symlink(root, path.join(output, 'linked-directory'));
  await assert.rejects(() => scanOutputDirectory(output, readProductionConfig(productionSource)), /symbolic link/);
});

test('artifact scan fails closed when the build output directory is missing', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vercel-preview-missing-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await assert.rejects(
    () => scanOutputDirectory(path.join(root, '_site'), readProductionConfig(productionSource)),
    /ENOENT/
  );
});

test('Preview-disabled pages explain unavailable services instead of silently failing', async () => {
  const read = file => fs.readFile(path.join(__dirname, '..', 'assets/js', file), 'utf8');
  const [questionnaire, staff, admin, publicForm, commerce] = await Promise.all([
    read('questionnaire.js'),
    read('staff-session.js'),
    read('admin.js'),
    read('public-form.js'),
    read('public-commerce.js')
  ]);
  assert.match(questionnaire, /SUPABASE_PREVIEW_DISABLED[\s\S]*問卷不會送出/);
  assert.match(staff, /SUPABASE_PREVIEW_DISABLED[\s\S]*staff_status_preview_disabled/);
  assert.match(admin, /SUPABASE_PREVIEW_DISABLED[\s\S]*管理後台登入功能已停用/);
  assert.match(publicForm, /SUPABASE_PREVIEW_DISABLED[\s\S]*表單資料不會載入或送出/);
  assert.match(commerce, /SUPABASE_PREVIEW_DISABLED[\s\S]*捐款與義賣資料不會載入/);
});

test('browser smoke job serves an isolated Preview build, never a production-config build', async () => {
  const workflow = await fs.readFile(path.join(__dirname, '..', '.github/workflows/validate.yml'), 'utf8');
  const browserJob = workflow.split('\n  browser-smoke:\n')[1];
  assert.ok(browserJob, 'browser-smoke job exists');
  const previewBuild = browserJob.indexOf('run: node scripts/vercel-preview-build.cjs');
  const serve = browserJob.indexOf('Serve built site');
  assert.ok(previewBuild >= 0 && serve > previewBuild,
    'browser smoke must build the Preview-safe artifact before serving it');
  assert.match(browserJob.slice(Math.max(0, previewBuild - 120), previewBuild), /VERCEL_ENV: preview/);
  assert.doesNotMatch(browserJob.slice(0, serve), /bundle exec jekyll build/,
    'browser smoke must not serve an unguarded production-config build');
});

test('a failed Preview Jekyll build restores the original Supabase config', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vercel-preview-restore-'));
  const scripts = path.join(root, 'scripts');
  const assets = path.join(root, 'assets/js');
  const bin = path.join(root, 'bin');
  await Promise.all([
    fs.mkdir(scripts, { recursive: true }),
    fs.mkdir(assets, { recursive: true }),
    fs.mkdir(bin, { recursive: true })
  ]);
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const buildScript = await fs.readFile(path.join(__dirname, '..', 'scripts/vercel-preview-build.cjs'), 'utf8');
  const configPath = path.join(assets, 'supabase-config.js');
  await fs.writeFile(path.join(scripts, 'vercel-preview-build.cjs'), buildScript);
  await fs.writeFile(configPath, productionSource);

  const fakeBundle = path.join(bin, 'bundle');
  await fs.writeFile(fakeBundle, [
    '#!/bin/sh',
    'if [ "$1" = "exec" ] && [ "$2" = "ruby" ]; then printf "UTF-8\\tUTF-8\\n"; exit 0; fi',
    'if [ "$1" = "exec" ] && [ "$2" = "jekyll" ]; then echo "synthetic Jekyll failure" >&2; exit 23; fi',
    'exit 97'
  ].join('\n') + '\n', { mode: 0o755 });

  const result = spawnSync(process.execPath, [path.join(scripts, 'vercel-preview-build.cjs')], {
    cwd: root,
    env: {
      ...process.env,
      VERCEL_ENV: 'preview',
      PATH: bin + path.delimiter + process.env.PATH
    },
    encoding: 'utf8'
  });

  assert.notEqual(result.status, 0, 'synthetic Jekyll failure should fail the Preview build');
  assert.match(result.stderr, /Jekyll build failed with status 23/);
  assert.equal(await fs.readFile(configPath, 'utf8'), productionSource,
    'the original production config must be restored after a failed Preview build');
});
