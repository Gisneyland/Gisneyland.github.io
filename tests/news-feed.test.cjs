const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'assets/js/content.js'), 'utf8');

function setup(result, occurrencePages = []) {
  function element(tag) {
    return {
      tag, children: [], dataset: {}, textContent: '',
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; }
    };
  }
  const feed = element('div');
  feed.dataset.cardClass = 'event-card';
  const pageCalls = [];
  const context = vm.createContext({
    window: { questionnaireSupabase: { from: table => ({
      select() { return this; }, eq() { return this; }, order() { return this; },
      range(start, end) {
        pageCalls.push([start, end]);
        return Promise.resolve({ data: occurrencePages[start / 500] || [], error: null });
      },
      then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); }
    }) } },
    document: {
      addEventListener() {},
      querySelectorAll: () => [feed],
      createElement: element
    },
    console: { warn() {} }
  });
  vm.runInContext(source, context);
  return { context, feed, pageCalls };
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
