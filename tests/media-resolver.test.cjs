const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const resolver = require(path.join(root, 'assets/js/media-resolver.js'));

// 以最小 YAML 解析讀 registry（結構固定：media/documents 下的世代清單），
// 避免測試引入額外相依；格式若改版，這裡會先失敗提醒同步。
function readRegistry() {
  const text = fs.readFileSync(path.join(root, '_data/media_repos.yml'), 'utf8');
  const registry = {};
  let section = null;
  let entry = null;
  for (const line of text.split('\n')) {
    if (/^\s*#/.test(line) || !line.trim()) continue;
    const top = /^(\w+):\s*$/.exec(line);
    if (top) { section = top[1]; registry[section] = []; entry = null; continue; }
    const first = /^\s*-\s+(\w+):\s*(.+)$/.exec(line);
    if (first) { entry = {}; registry[section].push(entry); entry[first[1]] = coerce(first[2]); continue; }
    const field = /^\s+(\w+):\s*(.+)$/.exec(line);
    if (field && entry) entry[field[1]] = coerce(field[2]);
  }
  return registry;
}
function coerce(value) {
  const trimmed = value.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
}

const registry = readRegistry();

test('registry 登記第 0 代 readonly 與第 1 代圖檔/文檔 active，門檻 700/850', () => {
  const gen0 = registry.media.find((e) => e.generation === 0);
  assert.equal(gen0.status, 'readonly');
  assert.equal(gen0.repo, 'Gisneyland/Gisneyland.github.io');
  assert.equal(gen0.base_url, 'https://gisneyland.github.io/assets/images');
  const media1 = registry.media.find((e) => e.generation === 1);
  assert.equal(media1.status, 'active');
  assert.equal(media1.base_url, 'https://gisneyland.github.io/gisneyland-media');
  const doc1 = registry.documents.find((e) => e.generation === 1);
  assert.equal(doc1.status, 'active');
  assert.equal(doc1.kind, 'document');
  assert.equal(doc1.base_url, 'https://gisneyland.github.io/gisneyland-documents');
  for (const entry of [...registry.media, ...registry.documents]) {
    assert.equal(entry.warn_mb, 700);
    assert.equal(entry.rollover_mb, 850);
  }
});

test('registry 一致性：每 kind 恰一個 active、世代號不重複、base_url 為 https 且無尾斜線', () => {
  const all = [...registry.media, ...registry.documents];
  for (const kind of ['image', 'document']) {
    assert.equal(all.filter((e) => e.kind === kind && e.status === 'active').length, 1, kind);
    const generations = all.filter((e) => e.kind === kind).map((e) => e.generation);
    assert.equal(new Set(generations).size, generations.length, kind);
  }
  for (const entry of all) {
    assert.match(entry.base_url, /^https:\/\/[^\s/]+(\/[^\s]*)?$/);
    assert.ok(!entry.base_url.endsWith('/'), entry.base_url);
    assert.ok(['active', 'readonly'].includes(entry.status));
  }
});

test('各世代邏輯路徑解析成 base_url + 相對路徑', () => {
  assert.equal(
    resolver.resolve('media://image/0/news/2023/abc.jpg', registry),
    'https://gisneyland.github.io/assets/images/news/2023/abc.jpg');
  assert.equal(
    resolver.resolve('media://image/1/images/2026/12/0123456789abcdef.webp', registry),
    'https://gisneyland.github.io/gisneyland-media/images/2026/12/0123456789abcdef.webp');
  assert.equal(
    resolver.resolve('media://document/1/monthly/2026/2026-12-monthly.pdf', registry),
    'https://gisneyland.github.io/gisneyland-documents/monthly/2026/2026-12-monthly.pdf');
});

test('非 media:// 的既有 URL 原樣放行', () => {
  for (const value of [
    'https://example.supabase.co/storage/v1/object/public/site-editor-media/uid/uuid.jpg',
    '/assets/images/news/2023/abc.jpg',
    'https://gisneyland.github.io/gisneyland-media/images/2026/12/x.webp',
    '', null, undefined, 42
  ]) {
    assert.equal(resolver.resolve(value, registry), value);
  }
});

test('未知世代/kind/格式錯誤回原字串，不產生假 URL', () => {
  for (const value of [
    'media://image/99/images/2026/12/x.webp',
    'media://document/0/monthly/x.pdf',
    'media://video/1/clips/x.mp4',
    'media://image/1/../secret.txt',
    'media://image/1/',
    'media://image//images/x.webp'
  ]) {
    assert.equal(resolver.resolve(value, registry), value, value);
  }
});

test('resolveText 展開內文中的邏輯路徑，未知世代保留', () => {
  const text = '![圖](media://image/1/images/2026/12/a.webp) 與 media://image/99/x.webp 及 https://example.com/a.jpg';
  assert.equal(
    resolver.resolveText(text, registry),
    '![圖](https://gisneyland.github.io/gisneyland-media/images/2026/12/a.webp) 與 media://image/99/x.webp 及 https://example.com/a.jpg');
  assert.equal(resolver.resolveText(null, registry), null);
});

test('activeFor 回傳目前寫入世代', () => {
  assert.equal(resolver.activeFor(registry, 'image').generation, 1);
  assert.equal(resolver.activeFor(registry, 'document').generation, 1);
  assert.equal(resolver.activeFor(registry, 'video'), null);
});

test('default layout 在 site-editor 前載入 registry include，include 注入 MediaRepos', () => {
  const layout = fs.readFileSync(path.join(root, '_layouts/default.html'), 'utf8');
  const includeAt = layout.indexOf('{% include media-resolver.html %}');
  assert.ok(includeAt >= 0);
  assert.ok(includeAt < layout.indexOf('site-editor-model.js'));
  const include = fs.readFileSync(path.join(root, '_includes/media-resolver.html'), 'utf8');
  assert.match(include, /window\.MediaRepos = \{\{ site\.data\.media_repos \| jsonify \}\}/);
  assert.match(include, /assets\/js\/media-resolver\.js/);
});
