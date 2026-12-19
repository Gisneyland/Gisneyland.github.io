const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'assets/js/content.js'), 'utf8');

function setup(result, occurrencePages = [], options = {}) {
  function element(tag) {
    return {
      tag, children: [], dataset: {}, textContent: '', attributes: {}, listeners: {},
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = [...children]; },
      setAttribute(name, value) { this.attributes[name] = value; },
      getAttribute(name) { return this.attributes[name]; },
      hasAttribute(name) { return name in this.attributes; },
      addEventListener(name, handler) { this.listeners[name] = handler; }
    };
  }
  const feed = element('div');
  feed.dataset.cardClass = 'event-card';
  if (options.masonry) feed.setAttribute('data-news-masonry', '');
  const pageCalls = [];
  const queries = [];
  const allRows = result.data || [];
  function builder(table) {
    const q = { table, columns: '', filters: [], rangeCall: null };
    queries.push(q);
    const self = {
      select(columns) { q.columns = columns; return self; },
      eq(column, value) { q.filters.push([column, value]); return self; },
      or() { return self; },
      lt() { return self; },
      gte() { return self; },
      lte() { return self; },
      in() { return self; },
      limit() { return self; },
      order() { return self; },
      range(start, end) {
        q.rangeCall = [start, end];
        pageCalls.push([start, end]);
        if (table === 'site_content_occurrences') {
          return Promise.resolve({ data: occurrencePages[start / 500] || [], error: null });
        }
        if (result.error) return Promise.resolve(result);
        let rows = allRows;
        const category = q.filters.find(([column]) => column === 'category')?.[1];
        if (category) rows = rows.filter(row => (row.category || '最新消息') === category);
        return Promise.resolve({ data: rows.slice(start, end + 1), error: null, count: rows.length });
      },
      maybeSingle() { return Promise.resolve({ data: { body: '全文', body_format: 'markdown' }, error: null }); },
      then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); }
    };
    return self;
  }
  const context = vm.createContext({
    window: { questionnaireSupabase: { from: builder } },
    document: {
      addEventListener() {},
      querySelectorAll: () => [feed],
      createElement: element
    },
    console: { warn() {} },
    NewsFeedModel: require('../assets/js/news-feed-model.js')
  });
  vm.runInContext(source, context);
  return { context, feed, pageCalls, queries };
}

test('managed news has no build-time sample articles on either public page', () => {
  for (const filename of ['index.html', 'pages/news/index.html']) {
    const page = fs.readFileSync(path.join(root, filename), 'utf8');
    assert.doesNotMatch(page, /site\.data\.news/);
    assert.match(page, /最新消息載入中/);
  }
});

test('news query failure shows an explicit status instead of sample stories', async () => {
  const { context, feed } = setup({ error: new Error('Offline') });
  await vm.runInContext('loadManagedNews()', context);
  assert.equal(feed.children.length, 1);
  assert.equal(feed.children[0].textContent, '目前無法載入最新消息，請稍後再試。');
});

test('empty published results show the empty state', async () => {
  const { context, feed } = setup({ data: [], error: null });
  await vm.runInContext('loadManagedNews()', context);
  assert.equal(feed.children[0].textContent, '目前沒有已上架的最新消息。');
});

test('only returned published news is rendered as text', async () => {
  const { context, feed } = setup({
    data: [{ category: '測試', title: '<script>not markup</script>', summary: '已上架消息' }], error: null
  });
  await vm.runInContext('loadManagedNews()', context);
  assert.equal(feed.children.length, 1);
  assert.equal(feed.children[0].children[1].textContent, '<script>not markup</script>');
});

test('recurring event overrides are loaded in stable pages beyond the API row limit', async () => {
  const pages = [
    Array.from({ length: 500 }, (_value, index) => ({ series_id: index === 0 ? 'series' : 'other' })),
    [{ series_id: 'series', occurrence_date: '2026-12-10' }]
  ];
  const { context, pageCalls } = setup({
    data: [{ id: 'series', content_type: 'event', recurrence_frequency: 'weekly' }], error: null
  }, pages);
  const records = await vm.runInContext('fetchPublishedContent("event")', context);
  assert.deepEqual(pageCalls, [[0, 499], [500, 999]]);
  assert.equal(records[0].occurrence_overrides.length, 2);
});

test('media-only rich event details remain visible', () => {
  const { context } = setup({ data: [], error: null });
  const node = () => ({
    children: [], hidden: true, textContent: '',
    append(...children) { this.children.push(...children); },
    hasChildNodes() { return this.children.length > 0 || Boolean(this.textContent); },
    removeAttribute() {}
  });
  const elements = new Map([
    ['activity-event-title', node()],
    ['activity-event-date', node()],
    ['activity-event-location', node()],
    ['activity-event-summary', node()],
    ['activity-event-discussion', node()],
    ['activity-event-link', node()]
  ]);
  context.document.getElementById = id => elements.get(id);
  context.RichContent = { render: summary => summary.append(node()) };
  context.SocialDiscussion = { render: discussion => { discussion.hidden = true; } };
  context.renderEventDetails(node(), {
    title: 'Media event', event_start: '2026-01-01', body: '<img src="/image.png">', body_format: 'html'
  });
  assert.equal(elements.get('activity-event-summary').hidden, false);
});

test('news feed pages light columns, appends batches, and collapses chips', async () => {
  const categories = ['外展篩檢', '媒體報導', '活動公告', '課程講座', '月刊刊物', '友善醫療', '其他公告'];
  const data = Array.from({ length: 30 }, (_, i) => ({
    id: `n${i}`,
    category: i < 10 ? '外展篩檢' : i < 20 ? '媒體報導' : categories[2 + (i % 5)],
    title: `新聞 ${i}`, summary: '摘要', published_at: '2026-12-01T17:40:00+08:00'
  }));
  const { context, feed, queries } = setup({ data, error: null }, [], { masonry: true });
  await vm.runInContext('loadManagedNews()', context);
  await new Promise(resolve => setImmediate(resolve));
  const [filterBar, grid, footer] = feed.children;
  assert.equal(grid.children.length, 24);
  assert.equal(footer.children[0].textContent, '已顯示 24 / 共 30 篇');
  assert.equal(footer.children[1].hidden, false);
  assert.equal(grid.children[0].children[2].textContent, '新聞 0');
  // List query is light (no body) and ranged; counts query is category-only.
  const pageQuery = queries.find(q => q.columns.includes('title'));
  assert.doesNotMatch(pageQuery.columns, /\bbody\b/);
  assert.deepEqual(pageQuery.rangeCall, [0, 23]);
  assert.ok(queries.some(q => q.columns === 'category'));
  // Append keeps existing card nodes (expanded state/scroll preserved).
  const firstCard = grid.children[0];
  await footer.children[1].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(grid.children.length, 30);
  assert.equal(grid.children[0], firstCard);
  assert.equal(footer.children[0].textContent, '已顯示 30 / 共 30 篇');
  assert.equal(footer.children[1].hidden, true);
  // Chips sorted by count; beyond top 5 hidden behind 更多分類.
  assert.equal(filterBar.children[0].textContent, '全部（30）');
  assert.equal(filterBar.children[1].textContent, '外展篩檢（10）');
  const moreChip = filterBar.children[filterBar.children.length - 1];
  assert.equal(moreChip.textContent, '更多分類');
  assert.ok(filterBar.children.some(chip => chip.hidden));
  moreChip.listeners.click();
  assert.ok(filterBar.children.every(chip => !chip.hidden));
  // Filtering re-queries from page one.
  filterBar.children[1].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(grid.children.length, 10);
  assert.equal(filterBar.children[1].getAttribute('aria-pressed'), 'true');
  assert.equal(footer.children[0].textContent, '已顯示 10 / 共 10 篇');
});

test('home news feed fetches only the latest six light rows', async () => {
  const data = Array.from({ length: 20 }, (_, i) => ({
    id: `n${i}`, category: '測試', title: `新聞 ${i}`, summary: '摘要'
  }));
  const { context, feed, queries } = setup({ data, error: null });
  await vm.runInContext('loadManagedNews()', context);
  assert.equal(feed.children.length, 6);
  const pageQuery = queries.find(q => q.columns.includes('title'));
  assert.deepEqual(pageQuery.rangeCall, [0, 5]);
  assert.doesNotMatch(pageQuery.columns, /\bbody\b/);
});

test('news grid is equal-height CSS grid with clamped summary and skeletons', () => {
  const css = fs.readFileSync(path.join(root, 'assets/css/style.css'), 'utf8');
  assert.match(css, /\.news-masonry \{[^}]*display: grid/);
  assert.doesNotMatch(css, /\.news-masonry \{[^}]*\n  columns:/);
  assert.match(css, /\.news-card-summary \{[^}]*-webkit-line-clamp: 3/);
  assert.match(css, /\.news-skeleton \{/);
  assert.match(source, /IntersectionObserver/);
  assert.match(source, /rootMargin: '600px 0px'/);
});
