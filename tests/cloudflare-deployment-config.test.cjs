const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const config = JSON.parse(fs.readFileSync('package.json', 'utf8'));

test('GitHub CI pins Ruby 3.3 while Cloudflare uses the default Ruby runtime', () => {
  const workflow = fs.readFileSync('.github/workflows/validate.yml', 'utf8');
  assert.ok(workflow.includes("ruby-version: '3.3'"));
  assert.equal(fs.existsSync('.ruby-version'), false);
  const docs = fs.readFileSync('docs/deployment/cloudflare-workers.md', 'utf8');
  assert.ok(docs.includes('default Ruby 3.4.11'));
});

test('Cloudflare Worker name matches the existing account resource', () => {
  assert.equal(config.name, 'gisneyland-github-io');
});

test('Cloudflare deploy scripts publish only the prebuilt Jekyll output', () => {
  assert.equal(config.scripts['build:site'], 'bundle _4.0.21_ exec jekyll build');
  assert.equal(config.scripts['deploy:cloudflare'], 'npx --yes cf@1.4.0 deploy ./_site');
  assert.equal(config.scripts['preview:cloudflare'], 'npx --yes cf@1.4.0 previews deploy ./_site');
  assert.match(config.scripts['deploy:cloudflare'], /cf@1\\.4\\.0/);
  assert.match(config.scripts['preview:cloudflare'], /cf@1\\.4\\.0/);
});

test('Cloudflare Preview uses the branded 404 while production behavior stays unchanged', () => {
  const cloudflareConfig = fs.readFileSync('cloudflare.config.ts', 'utf8');
  assert.match(cloudflareConfig, /defineConfig\\(\\(\\{\\s*isPreview\\s*\\}\\)/);
  assert.match(cloudflareConfig, /notFoundHandling:\\s*isPreview\\s*\\?\\s*["']404-page["']\\s*:\\s*["']none["']/);
  assert.match(cloudflareConfig, /name:\\s*["']gisneyland-github-io["']/);
  assert.doesNotMatch(cloudflareConfig, /domains:|workersDev:|triggers:/);
  const notFound = fs.readFileSync('404.html', 'utf8');
  assert.match(notFound, /noindex:\\s*true/);
  assert.match(notFound, /sitemap:\\s*false/);
});

test('Cloudflare hosting docs keep production cutover and domain redirects gated', () => {
  const docs = fs.readFileSync('docs/deployment/cloudflare-workers.md', 'utf8');
  assert.match(docs, /Workers Static Assets/);
  assert.ok(docs.includes('C.UTF-8'));
  assert.ok(docs.includes('Encoding.find("filesystem")'));
  assert.match(docs, /Do not attach a production custom domain or change DNS/);
  assert.match(docs, /canonical hostname/);
  assert.match(docs, /preserve the request path and query string/);
});
