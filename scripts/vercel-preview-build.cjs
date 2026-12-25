#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const zlib = require('node:zlib');

function assertPreviewEnvironment(env = process.env) {
  if (env.VERCEL_ENV !== 'preview') {
    throw new Error('Refusing to build: VERCEL_ENV must be "preview" (received ' + (env.VERCEL_ENV || 'unset') + ').');
  }
}

function createBuildEnvironment(env = process.env) {
  return {
    ...env,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    LC_CTYPE: 'C.UTF-8'
  };
}

function assertRubyUtf8Filesystem(root, env) {
  const result = spawnSync('bundle', [
    'exec',
    'ruby',
    '-e',
    'puts [Encoding.default_external.name, Encoding.find("filesystem").name].join("\\t")'
  ], {
    cwd: root,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Could not verify Ruby UTF-8 filesystem encoding.');
  const [external, filesystem] = result.stdout.trim().split('\t');
  if (!/UTF-8/i.test(external || '') || !/UTF-8/i.test(filesystem || '')) {
    throw new Error('Refusing to build: Ruby must use UTF-8 external and filesystem encodings (received '
      + (external || 'unknown') + ' / ' + (filesystem || 'unknown') + ').');
  }
  process.stdout.write('Ruby encoding verified: external=' + external + ', filesystem=' + filesystem + '.\n');
}

function extractLiteral(source, name) {
  const pattern = new RegExp("(?:const|let|var)\\s+" + name + "\\s*=\\s*(['\"])(.*?)\\1\\s*;");
  const match = source.match(pattern);
  if (!match) throw new Error('Could not read ' + name + ' from the production Supabase config.');
  return match[2];
}

function readProductionConfig(source) {
  const url = extractLiteral(source, 'SUPABASE_URL');
  const key = extractLiteral(source, 'SUPABASE_ANON_KEY');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port
      || parsed.pathname !== '/' || parsed.search || parsed.hash
      || !/^[a-z0-9-]+\.supabase\.co$/i.test(parsed.hostname)) {
    throw new Error('SUPABASE_URL is not a valid hosted Supabase project URL.');
  }
  if (!key || key.startsWith('YOUR_')) {
    throw new Error('SUPABASE_ANON_KEY is missing or still a placeholder.');
  }
  return { url, key };
}

function createPreviewStub() {
  return [
    '// Preview-only stub: never initialize a Supabase client or contact production.',
    'window.VOLUNTEER_VAPID_PUBLIC_KEY = "";',
    'window.SUPABASE_PREVIEW_DISABLED = true;',
    'window.SUPABASE_FUNCTION_NAME = "";',
    'delete window.SUPABASE_URL;',
    'delete window.questionnaireSupabase;',
    '(function () {',
    '  var show = function () {',
    '    if (!document.body || document.getElementById("preview-safety-banner")) return;',
    '    var banner = document.createElement("aside");',
    '    banner.id = "preview-safety-banner";',
    '    banner.setAttribute("role", "status");',
    '    banner.setAttribute("aria-live", "polite");',
    '    banner.textContent = "測試預覽環境：資料庫、工作人員登入、問卷送出與付款功能均已停用；不會連接正式資料。";',
    '    banner.style.cssText = "position:relative;z-index:2147483647;padding:12px 16px;background:#fff3cd;color:#664d03;border-bottom:1px solid #ffecb5;font:600 14px/1.5 sans-serif;text-align:center";',
    '    document.body.prepend(banner);',
    '  };',
    '  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", show, { once: true });',
    '  else show();',
    '})();',
    ''
  ].join('\n');
}

async function scanOutputDirectory(outputDir, productionConfig) {
  const findings = [];
  const needles = [
    { value: productionConfig.url, reason: 'production Supabase project URL' },
    { value: productionConfig.key, reason: 'production Supabase publishable/anon key' }
  ].filter(item => item.value).flatMap(item => [
    { bytes: Buffer.from(item.value, 'utf8'), reason: item.reason },
    { bytes: Buffer.from(encodeURIComponent(item.value), 'utf8'), reason: item.reason + ' (URL encoded)' },
    { bytes: Buffer.from(Buffer.from(item.value, 'utf8').toString('base64'), 'utf8'), reason: item.reason + ' (base64 encoded)' },
    { bytes: Buffer.from(Buffer.from(item.value, 'utf8').toString('base64url'), 'utf8'), reason: item.reason + ' (base64url encoded)' }
  ]);
  function inspectBuffer(content, relativePath) {
    const reasons = [];
    for (const needle of needles) if (needle.bytes.length && content.includes(needle.bytes)) reasons.push(needle.reason);
    if (/sb_publishable_[A-Za-z0-9_-]{8,}/.test(content.toString('latin1'))) reasons.push('Supabase publishable key pattern');
    if (reasons.length) findings.push({ file: relativePath, reasons });
  }
  async function walk(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const filePath = path.join(directory, entry.name);
      const relativePath = path.relative(outputDir, filePath);
      if (entry.isSymbolicLink()) throw new Error('Refusing to scan Preview artifact containing a symbolic link: ' + relativePath);
      if (entry.isDirectory()) { await walk(filePath); continue; }
      if (!entry.isFile()) throw new Error('Refusing to scan unsupported Preview artifact entry: ' + relativePath);
      const content = await fs.readFile(filePath);
      inspectBuffer(content, relativePath);
      const extension = path.extname(entry.name).toLowerCase();
      if (extension === '.gz' || extension === '.svgz') inspectBuffer(zlib.gunzipSync(content), relativePath + ' (gzip decoded)');
      else if (extension === '.br') inspectBuffer(zlib.brotliDecompressSync(content), relativePath + ' (brotli decoded)');
    }
  }
  const outputStat = await fs.lstat(outputDir);
  if (outputStat.isSymbolicLink() || !outputStat.isDirectory()) {
    throw new Error('Refusing to scan Preview output path that is not a real directory: ' + outputDir);
  }
  await walk(outputDir);
  if (findings.length) {
    const detail = findings.map(item => item.file + ': ' + item.reasons.join(', ')).join('\n');
    throw new Error('Preview artifact contains production Supabase configuration:\n' + detail);
  }
  return findings;
}

async function main() {
  assertPreviewEnvironment();
  const root = process.cwd();
  const configPath = path.join(root, 'assets/js/supabase-config.js');
  const outputDir = path.join(root, '_site');
  const original = await fs.readFile(configPath, 'utf8');
  const productionConfig = readProductionConfig(original);
  const buildEnv = createBuildEnvironment();
  assertRubyUtf8Filesystem(root, buildEnv);

  try {
    await fs.writeFile(configPath, createPreviewStub(), 'utf8');
    const result = spawnSync('bundle', ['exec', 'jekyll', 'build'], {
      cwd: root,
      env: buildEnv,
      stdio: 'inherit'
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Jekyll build failed with status ' + result.status + '.');
  } finally {
    await fs.writeFile(configPath, original, 'utf8');
  }

  await scanOutputDirectory(outputDir, productionConfig);
  process.stdout.write('Preview build passed: production Supabase client/config is absent from _site.\n');
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(String(error.stack || error) + '\n');
    process.exitCode = 1;
  });
}

module.exports = {
  assertPreviewEnvironment,
  createBuildEnvironment,
  assertRubyUtf8Filesystem,
  readProductionConfig,
  createPreviewStub,
  scanOutputDirectory
};
