const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../assets/js/news-feed-model.js');

const records = Array.from({ length: 267 }, (_, i) => ({
  title: `新聞 ${i}`,
  category: i % 3 === 0 ? '外展篩檢' : i % 3 === 1 ? '活動行事曆' : '媒體報導'
}));

test('categoriesWithCounts counts and keeps first-appearance order', () => {
  assert.deepEqual(model.categoriesWithCounts(records), [
    { category: '外展篩檢', count: 89 },
    { category: '活動行事曆', count: 89 },
    { category: '媒體報導', count: 89 }
  ]);
  assert.deepEqual(model.categoriesWithCounts([{ category: '' }, {}]), [
    { category: '最新消息', count: 2 }
  ]);
  assert.deepEqual(model.categoriesWithCounts([]), []);
});

test('filterByCategory filters, ALL returns a copy of everything', () => {
  assert.equal(model.filterByCategory(records, '外展篩檢').length, 89);
  assert.equal(model.filterByCategory(records, model.ALL_CATEGORY).length, 267);
  assert.equal(model.filterByCategory(records, '不存在的分類').length, 0);
  assert.notEqual(model.filterByCategory(records, ''), records);
});

test('batch loading grows by PAGE_SIZE and caps at total', () => {
  assert.equal(model.PAGE_SIZE, 24);
  let shown = model.PAGE_SIZE;
  assert.equal(model.pageSlice(records, shown).length, 24);
  shown = model.nextShown(shown, records.length);
  assert.equal(shown, 48);
  for (let i = 0; i < 20; i += 1) shown = model.nextShown(shown, records.length);
  assert.equal(shown, 267);
  assert.equal(model.pageSlice(records, shown).length, 267);
  assert.equal(model.nextShown(24, 10), 10);
  assert.equal(model.pageSlice(records, 0).length, 0);
});

test('formatPublishedDate renders Asia/Taipei date, tolerates bad input', () => {
  assert.equal(model.formatPublishedDate('2026-12-01T17:40:00+08:00'), '2026年12月1日');
  // 16:30 UTC is already the next day in Taipei.
  assert.equal(model.formatPublishedDate('2026-12-01T16:30:00Z'), '2026年12月2日');
  assert.equal(model.formatPublishedDate(''), '');
  assert.equal(model.formatPublishedDate('not-a-date'), '');
  assert.equal(model.formatPublishedDate(null), '');
});

test('news page opts into masonry; activity/home feeds untouched', () => {
  const root = path.join(__dirname, '..');
  const news = fs.readFileSync(path.join(root, 'pages/news/index.html'), 'utf8');
  assert.match(news, /data-news-masonry/);
  const home = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.doesNotMatch(home, /data-news-masonry/);
  const css = fs.readFileSync(path.join(root, 'assets/css/style.css'), 'utf8');
  assert.match(css, /\.news-masonry \{[^}]*display: grid;/);
  assert.match(css, /\.news-card-summary \{[^}]*-webkit-line-clamp: 3;/);
  assert.match(css, /@media \(max-width: 640px\) \{[^}]*\.news-masonry, \.news-skeletons \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});
