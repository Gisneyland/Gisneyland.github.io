#!/usr/bin/env node
// Per-file asset hashes for cache busting (#109 工作包5).
//
// Replaces the old `?v=<commit SHA>` token, which invalidated every CSS/JS
// file on every deploy. Each asset now carries `?v=<first 10 hex of its own
// sha256>`, looked up at build time from _data/asset_hashes.json via
// _includes/asset-url.html. Unchanged files keep their URL (and their
// browser/SW cache entry) across deploys.
//
// Run after changing any file under assets/css or assets/js:
//   node scripts/build-asset-hashes.cjs
// CI runs the unit tests, which recompute the hashes and fail if this
// manifest is stale (tests/cache-pkg5.test.cjs), so a forgotten rerun is
// caught before merge instead of silently serving a stale asset.
// `--check` verifies without writing.
//
// Note: the deploy workflow minifies JS/CSS after the Jekyll build, so the
// hash covers the source file, not the minified bytes. A minifier-only
// change would not bust the cache; a source change always does.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const MANIFEST = path.join(root, '_data', 'asset_hashes.json');

function collect(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full, out);
    else if (/\.(?:css|js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function buildHashes() {
  const files = [
    ...collect(path.join(root, 'assets', 'css'), []),
    ...collect(path.join(root, 'assets', 'js'), [])
  ];
  const hashes = {};
  for (const file of files) {
    const urlPath = '/' + path.relative(root, file).split(path.sep).join('/');
    hashes[urlPath] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
  }
  return hashes;
}

function render(hashes) {
  return JSON.stringify(hashes, null, 2) + '\n';
}

if (require.main === module) {
  const rendered = render(buildHashes());
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(MANIFEST) ? fs.readFileSync(MANIFEST, 'utf8') : '';
    if (current !== rendered) {
      console.error('_data/asset_hashes.json is stale; run: node scripts/build-asset-hashes.cjs');
      process.exit(1);
    }
    console.log('asset hashes up to date');
  } else {
    fs.writeFileSync(MANIFEST, rendered);
    console.log(`wrote ${Object.keys(JSON.parse(rendered)).length} asset hashes`);
  }
}

module.exports = { buildHashes, render, MANIFEST };
