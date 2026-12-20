document.addEventListener('DOMContentLoaded', () => {
  loadManagedNews();
  loadUpcomingOutreach();
  initializeActivityCalendar();
});

// 政府假日走共用快取載入器（government-calendar.js，#109 工作包5）：
// localStorage TTL 快取，不再每載入以 no-cache 重新驗證。

// Page-lifetime memo for the calendar/screening loaders (#109 工作包4):
// switching month or language re-renders from the same window instead of
// re-running the event/opening queries. Concurrent callers share one
// promise; a failed load is evicted so the next caller retries.
const publishedContentMemo = new Map();
const openingSettingsMemo = new Map();
function memoizeQuery(cache, key, load) {
  if (!cache.has(key)) {
    const promise = load().catch(error => {
      if (cache.get(key) === promise) cache.delete(key);
      throw error;
    });
    cache.set(key, promise);
  }
  return cache.get(key);
}

// options.window = { start, end } 'YYYY-MM-DD' keys, end exclusive.
// options.screeningMapOnly filters show_on_screening_map in the DB
// instead of shipping every event to the screening page.
// options.occurrenceUntil caps override rows at the announcement limit:
// occurrenceDates never expands a series past it, so later overrides
// cannot affect any rendered occurrence.
function fetchPublishedContent(contentType, options = {}) {
  const key = JSON.stringify([contentType, options.window || null,
    Boolean(options.screeningMapOnly), options.occurrenceUntil || null]);
  return memoizeQuery(publishedContentMemo, key, () => loadPublishedContent(contentType, options));
}

async function loadPublishedContent(contentType, options) {
  if (!window.questionnaireSupabase) {
    throw new Error('Content service is unavailable.');
  }

  // Explicit columns only: created_by is private staff audit metadata and is
  // not granted for public reads (see the site_content audit privacy migration).
  let query = window.questionnaireSupabase
    .from('site_content')
    .select('id, content_type, title, category, summary, body, body_format, url, discussion_urls, location, event_start, event_end, is_published, published_at, created_at, updated_at, is_all_day, event_start_at, event_end_at, location_latitude, location_longitude, recurrence_frequency, recurrence_weekdays, recurrence_ordinal, recurrence_weekday, recurrence_until, show_on_screening_map')
    .eq('content_type', contentType)
    .eq('is_published', true);

  if (options.screeningMapOnly) query = query.eq('show_on_screening_map', true);

  if (contentType === 'event' && options.window) {
    // Date window instead of the full event history. One-off events must
    // overlap the window; recurring series must not have ended before it.
    // The 370-day grace on the recurring bounds keeps a series whose
    // single occurrence was moved into the window by an override (the
    // model still filters occurrences to the exact visible range).
    const { start, end } = options.window;
    query = query
      .lt('event_start', addIsoDays(end, 370))
      .or(`event_end.gte.${start},and(event_end.is.null,event_start.gte.${start}),`
        + `and(recurrence_frequency.in.(weekly,monthly),or(recurrence_until.is.null,recurrence_until.gte.${addIsoDays(start, -370)}))`);
  }

  query = contentType === 'event'
    ? query.order('event_start', { ascending: true })
    : query.order('published_at', { ascending: false }).order('created_at', { ascending: false });

  const { data, error } = await query;
  if (error) throw error;
  const records = data || [];
  const recurringIds = records
    .filter(record => record.recurrence_frequency === 'weekly' || record.recurrence_frequency === 'monthly')
    .map(record => record.id);
  if (contentType === 'event' && recurringIds.length) {
    // Overrides only for the series actually loaded (was: whole table),
    // chunked so the in-list stays a bounded URL, paged per chunk.
    const overrides = [];
    for (let index = 0; index < recurringIds.length; index += 50) {
      const chunk = recurringIds.slice(index, index + 50);
      for (let offset = 0; ; offset += 500) {
        let overrideQuery = window.questionnaireSupabase.from('site_content_occurrences')
          .select('series_id, occurrence_date, is_cancelled, fields')
          .in('series_id', chunk);
        if (options.occurrenceUntil) overrideQuery = overrideQuery.lte('occurrence_date', options.occurrenceUntil);
        const { data, error } = await overrideQuery
          .order('series_id', { ascending: true }).order('occurrence_date', { ascending: true }).range(offset, offset + 499);
        if (error) throw error;
        overrides.push(...(data || []));
        if (!data || data.length < 500) break;
      }
    }
    records.forEach(record => {
      record.occurrence_overrides = overrides.filter(item => item.series_id === record.id);
    });
  }
  return records;
}

// The calendar asks for a window snapped to quarter boundaries and
// expanded six months each way, so paging month to month (or switching
// language, which re-renders the same month) hits the memo above and
// only crossing a quarter boundary refetches.
function shiftMonthKey(key, months) {
  const total = Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1 + months;
  return `${Math.floor(total / 12)}-${String(total % 12 + 1).padStart(2, '0')}-01`;
}
function quarterStartKey(key) {
  const month = Math.floor((Number(key.slice(5, 7)) - 1) / 3) * 3 + 1;
  return `${key.slice(0, 4)}-${String(month).padStart(2, '0')}-01`;
}
function calendarQueryWindow(startDate, endDate) {
  const startKey = window.SiteCalendarModel.dateKey(startDate);
  const endKey = window.SiteCalendarModel.dateKey(endDate);
  return {
    start: quarterStartKey(shiftMonthKey(startKey, -6)),
    end: shiftMonthKey(quarterStartKey(shiftMonthKey(endKey, 6)), 3)
  };
}

// News list queries stay light: no body column, one page at a time. The
// full text is fetched per article only when its card is expanded.
const NEWS_LIGHT_COLUMNS = 'id, title, category, summary, url, discussion_urls, published_at, created_at';
const HOME_NEWS_LIMIT = 6;

function newsQuery() {
  if (!window.questionnaireSupabase) throw new Error('Content service is unavailable.');
  return window.questionnaireSupabase.from('site_content');
}

async function fetchNewsPage(category, offset, limit) {
  let query = newsQuery()
    .select(NEWS_LIGHT_COLUMNS, { count: 'exact' })
    .eq('content_type', 'news')
    .eq('is_published', true);
  if (category) {
    // Records without a category are grouped under the default label.
    query = category === '最新消息'
      ? query.or('category.eq.最新消息,category.is.null,category.eq.')
      : query.eq('category', category);
  }
  const { data, error, count } = await query
    .order('published_at', { ascending: false })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);
  if (error) throw error;
  return { records: data || [], total: typeof count === 'number' ? count : (data || []).length };
}

// Category counts need only the category column (one short string per post),
// paged so the count stays correct beyond the API row limit.
async function fetchNewsCategoryCounts() {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await newsQuery()
      .select('category')
      .eq('content_type', 'news')
      .eq('is_published', true)
      .range(offset, offset + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

async function fetchNewsBody(id) {
  const { data, error } = await newsQuery()
    .select('body, body_format')
    .eq('id', id)
    .eq('content_type', 'news')
    .eq('is_published', true)
    .maybeSingle();
  if (error) throw error;
  return data || { body: '', body_format: null };
}

function newsSkeleton(count) {
  const wrap = document.createElement('div');
  wrap.className = 'news-skeletons';
  wrap.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < count; i += 1) {
    const card = document.createElement('div');
    card.className = 'news-skeleton';
    wrap.append(card);
  }
  return wrap;
}

async function loadManagedNews() {
  const feeds = Array.from(document.querySelectorAll('[data-managed-news]'));
  if (!feeds.length) return;
  await Promise.all(feeds.map(async feed => {
    const cardClass = feed.dataset.cardClass || 'news-card';
    const isMasonry = typeof feed.hasAttribute === 'function'
      && feed.hasAttribute('data-news-masonry') && typeof NewsFeedModel !== 'undefined';
    feed.replaceChildren(newsSkeleton(isMasonry ? 6 : 3));
    try {
      if (isMasonry) await renderMasonryNewsFeed(feed, cardClass);
      else {
        const { records } = await fetchNewsPage('', 0, HOME_NEWS_LIMIT);
        renderNewsFeed(feed, records);
      }
    } catch (error) {
      feed.replaceChildren();
      const status = document.createElement('p');
      status.className = 'content-feed-empty';
      status.textContent = '目前無法載入最新消息，請稍後再試。';
      feed.append(status);
      console.warn('無法載入上架新聞。', error);
    }
  }));
}

function contentPlainText(record) {
  return typeof RichContentModel === 'undefined' ? record.body : RichContentModel.toPlainText(record.body, record.body_format);
}

function buildNewsCard(record, cardClass) {
  const article = document.createElement('article');
  article.className = cardClass;

  const tag = document.createElement('span');
  tag.className = cardClass === 'news-card' ? 'news-tag' : 'event-tag';
  tag.textContent = record.category || '最新消息';
  article.append(tag);

  const dateText = typeof NewsFeedModel !== 'undefined'
    ? NewsFeedModel.formatPublishedDate(record.published_at || record.created_at)
    : '';
  if (dateText) {
    const time = document.createElement('time');
    time.className = 'news-date';
    time.dateTime = record.published_at || record.created_at;
    time.textContent = dateText;
    article.append(time);
  }

  const title = document.createElement('h3');
  title.className = 'news-card-title';
  title.textContent = record.title;
  const summary = document.createElement('p');
  summary.className = 'news-card-summary';
  summary.textContent = record.summary;
  article.append(title, summary);

  const hasDiscussion = typeof SocialDiscussion !== 'undefined' && record.discussion_urls?.length;
  if (typeof RichContent !== 'undefined' && (record.id || record.body || hasDiscussion)) {
    const details = document.createElement('details');
    details.className = 'rc-news-more';
    const toggle = document.createElement('summary');
    toggle.textContent = '展開詳情';
    const bodyBox = document.createElement('div');
    const discussionBox = document.createElement('div');
    details.append(toggle, bodyBox, discussionBox);
    let loading = false;
    details.addEventListener('toggle', async () => {
      if (typeof SeoMeta !== 'undefined') { if (details.open) SeoMeta.update(record); else SeoMeta.reset(); }
      if (!details.open || loading || bodyBox.hasChildNodes() || discussionBox.hasChildNodes()) return;
      loading = true;
      try {
        // List rows carry no body; fetch this article's full text on expand.
        const full = record.body ? record : await fetchNewsBody(record.id);
        if (full.body && full.body.trim()) RichContent.render(bodyBox, full.body, full.body_format);
        if (hasDiscussion) SocialDiscussion.render(discussionBox, record.discussion_urls);
        if (!bodyBox.hasChildNodes() && !discussionBox.hasChildNodes()) {
          const empty = document.createElement('p');
          empty.className = 'content-feed-empty';
          empty.textContent = '這篇沒有更多內容。';
          bodyBox.append(empty);
        }
      } catch (error) {
        const failed = document.createElement('p');
        failed.className = 'content-feed-empty';
        failed.textContent = '詳情載入失敗，請收合後再展開一次。';
        bodyBox.append(failed);
        console.warn('無法載入新聞詳情。', error);
      } finally {
        loading = false;
      }
    });
    article.append(details);
  }

  if (record.url) {
    const link = createContentLink(record.url, '閱讀完整內容');
    if (link) article.append(link);
  }
  return article;
}

function renderNewsFeed(feed, records) {
  feed.replaceChildren();
  const cardClass = feed.dataset.cardClass || 'news-card';
  if (!records.length) {
    const empty = document.createElement('p');
    empty.className = 'content-feed-empty';
    empty.textContent = '目前沒有已上架的最新消息。';
    feed.append(empty);
    return;
  }
  records.forEach(record => feed.append(buildNewsCard(record, cardClass)));
}

// News page: category chips + equal-height grid + paged queries. The next
// page is prefetched after each batch and appended (never rebuilding cards
// already on screen) when the footer nears the viewport or on button click.
async function renderMasonryNewsFeed(feed, cardClass) {
  const model = NewsFeedModel;
  const pageSize = model.PAGE_SIZE;
  let activeCategory = model.ALL_CATEGORY;
  let shown = 0;
  let total = 0;
  let loading = false;
  let prefetched = null;
  let generation = 0;

  const filterBar = document.createElement('div');
  filterBar.className = 'news-filter-bar';
  filterBar.setAttribute('role', 'group');
  filterBar.setAttribute('aria-label', '依分類篩選新聞');

  const grid = document.createElement('div');
  grid.className = 'news-grid news-masonry';

  const footer = document.createElement('div');
  footer.className = 'news-feed-footer';
  const status = document.createElement('p');
  status.className = 'news-feed-status';
  status.setAttribute('role', 'status');
  const moreButton = document.createElement('button');
  moreButton.type = 'button';
  moreButton.className = 'news-load-more';
  moreButton.textContent = '載入更多';
  footer.append(status, moreButton);

  feed.replaceChildren(filterBar, grid, footer);

  const chips = [];
  const addChip = (category, label, count, hidden) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'news-filter-chip';
    chip.textContent = `${label}（${count}）`;
    chip.hidden = Boolean(hidden);
    chip.setAttribute('aria-pressed', String(category === activeCategory));
    chip.addEventListener('click', () => {
      if (category === activeCategory) return;
      activeCategory = category;
      chips.forEach(item => item.chip.setAttribute('aria-pressed', String(item.category === activeCategory)));
      resetAndLoad();
    });
    chips.push({ category, chip });
    filterBar.append(chip);
    return chip;
  };

  function updateFooter() {
    status.textContent = total ? `已顯示 ${shown} / 共 ${total} 篇` : '';
    moreButton.hidden = shown >= total;
    moreButton.disabled = loading;
  }

  function prefetchNext() {
    if (shown >= total || prefetched) return;
    const gen = generation;
    const category = activeCategory;
    const offset = shown;
    prefetched = fetchNewsPage(category, offset, pageSize)
      .then(page => (gen === generation ? page : null))
      .catch(() => null);
  }

  async function loadNext() {
    if (loading || (shown > 0 && shown >= total)) return;
    loading = true;
    updateFooter();
    const gen = generation;
    try {
      const page = prefetched ? await prefetched : await fetchNewsPage(activeCategory, shown, pageSize);
      prefetched = null;
      if (gen !== generation || !page) return;
      total = page.total;
      if (!page.records.length && shown === 0) {
        const empty = document.createElement('p');
        empty.className = 'content-feed-empty';
        empty.textContent = '這個分類目前沒有新聞。';
        grid.replaceChildren(empty);
      } else {
        if (shown === 0) grid.replaceChildren();
        page.records.forEach(record => grid.append(buildNewsCard(record, cardClass)));
        shown += page.records.length;
      }
    } finally {
      if (gen === generation) {
        loading = false;
        updateFooter();
        prefetchNext();
      }
    }
  }

  function resetAndLoad() {
    generation += 1;
    shown = 0;
    total = 0;
    prefetched = null;
    loading = false;
    grid.replaceChildren(newsSkeleton(6));
    updateFooter();
    loadNext().catch(error => {
      grid.replaceChildren();
      const failed = document.createElement('p');
      failed.className = 'content-feed-empty';
      failed.textContent = '目前無法載入最新消息，請稍後再試。';
      grid.append(failed);
      console.warn('無法載入上架新聞。', error);
    });
  }

  moreButton.addEventListener('click', loadNext);
  if (typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadNext();
    }, { rootMargin: '600px 0px' });
    observer.observe(footer);
  }

  const categoryRows = await fetchNewsCategoryCounts();
  const counts = model.categoriesWithCounts(categoryRows)
    .sort((a, b) => b.count - a.count);
  addChip(model.ALL_CATEGORY, '全部', categoryRows.length, false);
  counts.forEach(({ category, count }, index) => addChip(category, category, count, index >= 5));
  if (counts.length > 5) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'news-filter-chip news-filter-more';
    more.textContent = '更多分類';
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', () => {
      const expanded = more.getAttribute('aria-expanded') === 'true';
      chips.forEach((item, index) => { if (index > 5) item.chip.hidden = expanded; });
      more.setAttribute('aria-expanded', String(!expanded));
      more.textContent = expanded ? '更多分類' : '收合分類';
    });
    filterBar.append(more);
  }

  resetAndLoad();
}

// The feed can take several seconds on a cold start; share one in-flight
// request between the upcoming list and the calendar, allow a generous
// timeout with one retry instead of hanging or failing on slow phones, and
// keep the last non-empty result in sessionStorage for instant first paint.
// Empty results are never cached: an empty cache used to mask later load
// failures behind the "no sessions scheduled" empty state.
const OUTREACH_CACHE_KEY = 'outreach-slots-cache-v1';
const OUTREACH_CACHE_MAX_AGE = 15 * 60 * 1000;
let outreachSlotsPromise = null;
function cachedOutreachSlots() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(OUTREACH_CACHE_KEY) || 'null');
    if (!Array.isArray(parsed?.slots) || !parsed.slots.length
      || !(Date.now() - Number(parsed.at) < OUTREACH_CACHE_MAX_AGE)) return null;
    return parsed.slots;
  } catch { return null; }
}
async function requestOutreachSlots() {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 30000) : null;
  try {
    const response = await fetch(`${SUPABASE_URL}/functions/v1/public-calendar-feed?format=json`,
      controller ? { signal: controller.signal } : undefined);
    if (!response.ok) throw new Error('Outreach schedule unavailable');
    return (await response.json()).outreach || [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function fetchOutreachSlots() {
  if (typeof SUPABASE_URL !== 'string') return Promise.resolve([]);
  if (!outreachSlotsPromise) {
    outreachSlotsPromise = (async () => {
      let slots;
      try {
        slots = await requestOutreachSlots();
      } catch (firstError) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        slots = await requestOutreachSlots();
      }
      if (slots.length) {
        try { sessionStorage.setItem(OUTREACH_CACHE_KEY, JSON.stringify({ at: Date.now(), slots })); } catch { /* storage unavailable */ }
      }
      return slots;
    })();
    // A failed load may be retried by the next caller.
    outreachSlotsPromise.catch(() => { outreachSlotsPromise = null; });
  }
  return outreachSlotsPromise;
}

// Upcoming outreach list (issue #64): reuse the same public-calendar-feed
// slots as the calendar, converted by SiteCalendarModel.outreachEvents, so
// visitors do not have to page through months to find the next session.
function upcomingOutreachEvents(slots, now = new Date(), limit = 12) {
  if (!window.SiteCalendarModel?.outreachEvents) return [];
  return window.SiteCalendarModel.outreachEvents(slots)
    .filter(event => new Date(`${event.end}+08:00`) >= now)
    .sort((a, b) => a.start.localeCompare(b.start))
    .slice(0, limit);
}

async function loadUpcomingOutreach() {
  const list = document.getElementById('upcoming-outreach-list');
  if (!list) return;
  const renderEmpty = message => {
    list.replaceChildren();
    const empty = document.createElement('p');
    empty.className = 'content-feed-empty';
    empty.textContent = message;
    list.append(empty);
  };
  const render = slots => {
    const events = upcomingOutreachEvents(slots);
    if (!events.length) {
      renderEmpty('目前沒有已排定的外展篩檢場次，請留意後續公告。');
      return;
    }
    list.replaceChildren();
    events.forEach(event => {
      const record = event.extendedProps.record;
      const card = document.createElement('article');
      card.className = `outreach-card${event.extendedProps.cancelled ? ' is-cancelled' : ''}`;
      const date = document.createElement('p');
      date.className = 'outreach-card-date';
      date.textContent = formatIsoDate(record.event_start);
      const title = document.createElement('h3');
      title.textContent = event.title;
      const time = document.createElement('p');
      time.className = 'outreach-card-time';
      time.textContent = `${event.start.slice(11, 16)}–${event.end.slice(11, 16)}`;
      card.append(date, title, time);
      if (record.summary) {
        const note = document.createElement('p');
        note.className = 'outreach-card-note';
        note.textContent = record.summary;
        card.append(note);
      }
      list.append(card);
    });
  };
  const cached = cachedOutreachSlots();
  if (cached) render(cached);
  try {
    render(await fetchOutreachSlots());
  } catch (error) {
    if (!cached) {
      // Load failure is not the empty state: say so and offer a retry.
      list.replaceChildren();
      const message = document.createElement('p');
      message.className = 'content-feed-empty';
      message.textContent = '外展場次暫時無法載入，請查看下方行事曆，或重新載入。';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'calendar-export-button';
      retry.textContent = '重新載入外展場次';
      retry.addEventListener('click', () => {
        renderEmpty('外展場次載入中。');
        loadUpcomingOutreach();
      });
      list.append(message, retry);
    }
    console.warn('無法載入外展場次。', error);
  }
}

// Two-character short label for phone calendar cells (Latin/digit
// titles keep up to four characters so they stay recognisable).
function shortCalendarLabel(label) {
  const clean = String(label || '').replace(/^已取消[:：]\s*/, '').trim();
  if (/^[A-Za-z0-9]/.test(clean)) return clean.replace(/[^A-Za-z0-9]/g, '').slice(0, 4) || clean.slice(0, 2);
  return Array.from(clean.replace(/\s+/g, '')).slice(0, 2).join('');
}

async function initializeActivityCalendar() {
  const calendarElement = document.getElementById('activity-calendar');
  if (!calendarElement) return;

  const status = document.getElementById('activity-calendar-status');
  const details = document.getElementById('activity-event-details');
  const infoPopover = document.getElementById('calendar-info-popover');
  if (infoPopover) {
    document.addEventListener('click', event => {
      if (infoPopover.open && !infoPopover.contains(event.target)) infoPopover.open = false;
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && infoPopover.open) {
        infoPopover.open = false;
        infoPopover.querySelector('summary')?.focus();
      }
    });
  }
  const savedLanguage = localStorage.getItem('site-language') || 'zh-TW';
  const calendarLocales = { 'zh-TW': 'zh-tw', tl: 'fil' };
  const internationalLocales = { 'zh-TW': 'zh-TW', tl: 'fil' };
  const compactWeekdays = {
    'zh-TW': ['日', '一', '二', '三', '四', '五', '六'],
    en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    id: ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'],
    th: ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'],
    vi: ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'],
    my: ['နွေ', 'လာ', 'ဂါ', 'ဟူး', 'ကြာ', 'သော', 'နေ'],
    tl: ['Lin', 'Lun', 'Mar', 'Miy', 'Huw', 'Biy', 'Sab'],
    km: ['អា', 'ច', 'អ', 'ពុ', 'ព្រ', 'សុ', 'សៅ'],
    bn: ['রবি', 'সোম', 'মঙ্গল', 'বুধ', 'বৃহ', 'শুক্র', 'শনি']
  };
  const fullWeekdays = {
    my: ['တနင်္ဂနွေ', 'တနင်္လာ', 'အင်္ဂါ', 'ဗုဒ္ဓဟူး', 'ကြာသပတေး', 'သောကြာ', 'စနေ'],
    km: ['អាទិត្យ', 'ចន្ទ', 'អង្គារ', 'ពុធ', 'ព្រហស្បតិ៍', 'សុក្រ', 'សៅរ៍']
  };
  if (!window.FullCalendar?.Calendar) {
    calendarElement.replaceChildren?.();
    status.textContent = '行事曆元件載入失敗，請重新整理頁面。';
    return;
  }
  // Drop the static skeleton placeholder before FullCalendar takes over.
  calendarElement.replaceChildren?.();

  const calendar = new FullCalendar.Calendar(calendarElement, {
    initialView: 'dayGridMonth',
    initialDate: new Date(),
    locale: calendarLocales[savedLanguage] || savedLanguage,
    timeZone: 'Asia/Taipei',
    dayHeaderContent: ({ date }) => {
      const language = localStorage.getItem('site-language') || 'zh-TW';
      const weekdayIndex = date.getDay();
      const locale = internationalLocales[language] || language;
      let weekday = compactWeekdays[language]?.[weekdayIndex];
      if (!weekday) weekday = new Intl.DateTimeFormat('en', { weekday: 'narrow' }).format(date);
      const label = document.createElement('span');
      label.className = 'notranslate';
      label.setAttribute('translate', 'no');
      label.setAttribute('aria-label', fullWeekdays[language]?.[weekdayIndex]
        || new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(date));
      label.textContent = weekday;
      return { domNodes: [label] };
    },
    height: 'auto',
    fixedWeekCount: false,
    dayMaxEvents: window.matchMedia?.('(max-width: 640px)').matches ? 2 : false,
    moreLinkText: count => `+${count} 項`,
    dayCellContent: ({ date }) => {
      const dayNumber = document.createElement('span');
      dayNumber.className = 'notranslate';
      dayNumber.setAttribute('translate', 'no');
      dayNumber.textContent = String(date.getDate());
      return { domNodes: [dayNumber] };
    },
    headerToolbar: {
      left: 'title',
      center: '',
      right: 'today prev,next'
    },
    buttonText: { today: '今天' },
    events: async (fetchInfo, successCallback) => {
      const lastVisibleDate = new Date(fetchInfo.end.getTime() - 1);
      const years = Array.from(
        { length: lastVisibleDate.getFullYear() - fetchInfo.start.getFullYear() + 1 },
        (_value, index) => fetchInfo.start.getFullYear() + index
      );
      const queryWindow = calendarQueryWindow(fetchInfo.start, fetchInfo.end);
      const results = await Promise.allSettled([
        fetchPublishedContent('event', {
          window: queryWindow,
          occurrenceUntil: window.SiteCalendarModel.announcementLimit(new Date())
        }),
        fetchOpeningSettings(queryWindow),
        fetchOutreachSlots(),
        ...years.map(fetchGovernmentCalendarYear)
      ]);
      const publishedResult = results[0];
      const publishedEvents = publishedResult.status === 'fulfilled' ? publishedResult.value : [];
      const settings = results[1].status === 'fulfilled' ? results[1].value : { schedule: [], exceptions: [] };
      const outreach = results[2].status === 'fulfilled' ? window.SiteCalendarModel.outreachEvents(results[2].value) : [];
      const officialDays = results.slice(3)
        .filter(result => result.status === 'fulfilled')
        .flatMap(result => result.value);
      const events = publishedEvents.flatMap(record => window.SiteCalendarModel.recordEvents(record, new Date(), {
        start: fetchInfo.start, end: fetchInfo.end
      })
        .map(event => ({ ...event, extendedProps: { ...event.extendedProps, kind: 'activity', record: event.extendedProps.record || record } })))
        .concat(outreach);

      const calendarDayMap = new Map(officialDays.map(day => [formatGovernmentDate(day.date), day]));
      const visibleDay = new Date(
        fetchInfo.start.getFullYear(),
        fetchInfo.start.getMonth(),
        fetchInfo.start.getDate()
      );
      const endDay = new Date(lastVisibleDate.getFullYear(), lastVisibleDate.getMonth(), lastVisibleDate.getDate() + 1);

      while (visibleDay < endDay) {
        const date = formatLocalDate(visibleDay);
        const governmentDay = calendarDayMap.get(date);
        const description = String(governmentDay?.description || '').trim();
        const isNamedHoliday = governmentDay?.isHoliday && description.length > 0;
        const isMakeupWorkday = !governmentDay?.isHoliday && /補行上班|調整上班/.test(description);

        if (isNamedHoliday) {
          events.push({
            id: `dgpa-holiday-${date}`,
            title: description,
            start: date,
            allDay: true,
            classNames: ['dgpa-holiday-event'],
            extendedProps: { kind: 'government-holiday', description }
          });
        } else if (isMakeupWorkday) {
          events.push({
            id: `dgpa-makeup-${date}`,
            title: `${description}（補班）`,
            start: date,
            allDay: true,
            classNames: ['dgpa-makeup-event'],
            extendedProps: { kind: 'government-makeup-workday', description }
          });
        }

        const opening = window.SiteCalendarModel.openingForDate(date, settings.schedule, settings.exceptions, isNamedHoliday);
        if (!opening.closed) {
          events.push({
            id: `opening-hours-${date}`,
            title: `風城部屋開放時段 ${opening.start}–${opening.end}`,
            start: date,
            allDay: true,
            display: 'background',
            classNames: ['opening-hours-event'],
            extendedProps: { kind: 'opening-hours', opening }
          });
        } else if (opening.exception) {
          events.push({ id: `opening-closed-${date}`, title: `休館${opening.note ? ` · ${opening.note}` : ''}`, start: date, allDay: true,
            classNames: ['dgpa-holiday-event'], extendedProps: { kind: 'opening-closure', description: opening.note || '休館' } });
        }

        visibleDay.setDate(visibleDay.getDate() + 1);
      }

      const statusMessages = [];
      if (publishedResult.status === 'rejected') {
        const missingTable = ['PGRST205', '42P01'].includes(publishedResult.reason?.code);
        statusMessages.push(missingTable
          ? '活動資料庫尚未設定；開放時段與政府假日仍可查看。'
          : '活動資料暫時無法載入；開放時段與政府假日仍可查看。');
      }
      if (results[1].status === 'rejected') {
        statusMessages.push('營業設定暫時無法載入，目前顯示預設時段；請以團隊公告為準。');
      }
      if (results[2].status === 'rejected') {
        statusMessages.push('外展時段暫時無法載入，請稍後再試。');
      }
      if (results.slice(3).some(result => result.status === 'rejected')) {
        statusMessages.push(`政府假日僅載入${officialDays.length ? '部分' : '無'}資料。`);
      }
      if (!statusMessages.length) {
        statusMessages.push(`開放日期已依固定時段、國定假日與單日例外更新${publishedEvents.length ? `；查詢範圍內 ${publishedEvents.length} 場已上架活動` : ''}。`);
      }
      status.textContent = statusMessages.join(' ');
      successCallback(events);
    },
    eventContent: info => {
      const { kind, description } = info.event.extendedProps;
      if (kind === 'opening-hours') return { domNodes: [] };
      if (kind !== 'government-holiday' && kind !== 'government-makeup-workday' && kind !== 'opening-closure' && kind !== 'activity') return;

      const label = kind === 'opening-closure' || kind === 'activity' ? info.event.title : description || info.event.title;
      const badge = document.createElement('span');
      badge.className = 'notranslate';
      badge.setAttribute('translate', 'no');
      badge.setAttribute('aria-label', label);
      badge.title = label;
      badge.classList.add(kind === 'activity' ? 'calendar-activity-label' : 'calendar-holiday-label');
      // Phone cells show dot + short label only (style.css); the full
      // label stays as text/aria-label/title and in the details panel.
      const shortLabel = kind === 'government-holiday' ? '假日'
        : kind === 'government-makeup-workday' ? '補班'
        : kind === 'opening-closure' ? '休館'
        : shortCalendarLabel(label);
      badge.setAttribute('data-short-label', shortLabel);
      badge.textContent = label;
      return { domNodes: [badge] };
    },
    eventDidMount: info => {
      const { kind, description, record } = info.event.extendedProps;
      const hoverText = kind === 'opening-hours'
        ? info.event.title
        : kind === 'government-holiday' || kind === 'government-makeup-workday' || kind === 'opening-closure'
          ? `${kind === 'opening-closure' ? info.event.title : description || info.event.title}：${formatIsoDate(info.event.startStr)}`
          : record
            ? [
              record.title,
              formatManagedEventDates(record),
              record.location && `地點：${record.location}`,
              record.summary,
              contentPlainText(record)
            ].filter(Boolean).join('\n')
            : info.event.title;
      if (hoverText) {
        info.el.title = hoverText;
        info.el.setAttribute('aria-label', hoverText);
      }
      if (kind === 'opening-hours') {
        info.el.style.pointerEvents = 'auto';
        info.el.style.cursor = 'help';
      }
    },
    eventClick: info => {
      info.jsEvent.preventDefault();
      const { kind, description, record } = info.event.extendedProps;
      if (record) {
        renderEventDetails(details, record);
      } else if (kind === 'government-holiday' || kind === 'government-makeup-workday' || kind === 'opening-closure') {
        renderCalendarNotice(details, kind === 'government-holiday' ? '國定假日' : kind === 'opening-closure' ? '休館' : '補班日', info.event.startStr, description);
      } else {
        return;
      }
      // Details render below the calendar; on phones they were off-screen
      // with no cue (#109 工作包6). Scroll them into view.
      details.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });

  calendar.render();
  window.matchMedia?.('(max-width: 640px)').addEventListener?.('change', event => {
    calendar.setOption('dayMaxEvents', event.matches ? 2 : false);
  });
  document.addEventListener('site-language-change', () => calendar.render());

  document.getElementById('calendar-export-button')?.addEventListener('click', () => {
    exportActivityCalendar(status);
  });

  const subscribe = document.getElementById('calendar-subscribe');
  const feedUrl = typeof SUPABASE_URL === 'string' ? `${SUPABASE_URL}/functions/v1/public-calendar-feed` : '';
  if (subscribe && feedUrl) {
    subscribe.hidden = false;
    document.getElementById('calendar-subscribe-link').href = feedUrl.replace(/^https?:/, 'webcal:');
    document.getElementById('calendar-subscribe-copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(feedUrl);
        status.textContent = '已複製訂閱網址，請貼到行事曆軟體的「以網址訂閱」。';
      } catch (error) {
        status.textContent = `無法自動複製，請手動複製：${feedUrl}`;
      }
    });
  }
}

function renderCalendarNotice(container, title, date, description) {
  container.hidden = false;
  document.getElementById('activity-event-title').textContent = title;
  document.getElementById('activity-event-date').textContent = formatEventDateRange(date);
  const location = document.getElementById('activity-event-location');
  location.hidden = true;
  location.textContent = '';
  const summary = document.getElementById('activity-event-summary');
  summary.textContent = description || '';
  summary.hidden = !description;
  const noticeDiscussion = document.getElementById('activity-event-discussion');
  if (noticeDiscussion) { noticeDiscussion.replaceChildren(); noticeDiscussion.hidden = true; }
  const link = document.getElementById('activity-event-link');
  link.hidden = true;
  link.removeAttribute('href');
}

function fetchGovernmentCalendarYear(year) {
  if (typeof GovernmentCalendar !== 'undefined') return GovernmentCalendar.fetchYear(year);
  return fetch(`https://raw.githubusercontent.com/ruyut/TaiwanCalendar/master/data/${year}.json`)
    .then(response => {
      if (!response.ok) throw new Error(`DGPA calendar ${year} unavailable`);
      return response.json();
    });
}

function formatGovernmentDate(value) {
  const digits = String(value || '').replaceAll('-', '');
  if (!/^\d{8}$/.test(digits)) return '';
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

function formatLocalDate(date) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function exportActivityCalendar(status) {
  const button = document.getElementById('calendar-export-button');
  const currentYear = Number(window.SiteCalendarModel.dateKey(new Date()).slice(0, 4));
  const years = [currentYear, currentYear + 1];
  button.disabled = true;
  try {
    // Export covers today through the end of next year; query only that
    // window instead of the full event/exception history.
    const exportWindow = {
      start: window.SiteCalendarModel.dateKey(new Date()),
      end: `${currentYear + 2}-01-01`
    };
    const settings = await fetchOpeningSettings(exportWindow);
    const holidayResults = await Promise.allSettled(years.map(fetchGovernmentCalendarYear));
    const availableYears = holidayResults
      .map((result, index) => result.status === 'fulfilled' ? years[index] : null)
      .filter(year => year !== null);
    if (!availableYears.length) throw new Error('DGPA calendar data unavailable');

    const holidayRows = holidayResults
      .filter(result => result.status === 'fulfilled')
      .flatMap(result => result.value);
    const calendarDayMap = new Map(holidayRows.map(day => [formatGovernmentDate(day.date), day]));
    let activityRecords = [];
    try {
      activityRecords = await fetchPublishedContent('event', {
        window: exportWindow,
        occurrenceUntil: window.SiteCalendarModel.announcementLimit(new Date())
      });
    } catch (error) {
      console.warn('匯出行事曆時無法載入活動資料。', error);
    }

    const firstDateKey = window.SiteCalendarModel.dateKey(new Date());
    const lastDateKey = `${Math.max(...availableYears) + 1}-01-01`;
    const firstDate = new Date(`${firstDateKey}T00:00:00Z`);
    const lastDate = new Date(`${lastDateKey}T00:00:00Z`);
    const calendarEvents = [];
    const day = new Date(firstDate);

    while (day < lastDate) {
      const date = day.toISOString().slice(0, 10);
      const dateRow = calendarDayMap.get(date);
      const description = String(dateRow?.description || '').trim();
      const isPublicHoliday = dateRow?.isHoliday && description.length > 0;
      const isMakeupWorkday = !dateRow?.isHoliday && /補行上班|調整上班/.test(description);

      if (isPublicHoliday) {
        calendarEvents.push(createIcsEvent(`holiday-${date}`, description, [
          `DTSTART;VALUE=DATE:${toIcsDate(date)}`,
          `DTEND;VALUE=DATE:${toIcsDate(addIsoDays(date, 1))}`,
          'CATEGORIES:台灣國定假日',
          'DESCRIPTION:依行政院人事行政總處政府行政機關辦公日曆表。'
        ]));
      } else if (isMakeupWorkday) {
        calendarEvents.push(createIcsEvent(`makeup-${date}`, description, [
          `DTSTART;VALUE=DATE:${toIcsDate(date)}`,
          `DTEND;VALUE=DATE:${toIcsDate(addIsoDays(date, 1))}`,
          'CATEGORIES:政府補班日',
          'DESCRIPTION:依行政院人事行政總處政府行政機關辦公日曆表。'
        ]));
      }

      const opening = window.SiteCalendarModel.openingForDate(date, settings.schedule, settings.exceptions, isPublicHoliday);
      if (!opening.closed) {
        calendarEvents.push(createIcsEvent(`opening-${date}`, '風城部屋開放時段', [
          `DTSTART:${window.SiteCalendarModel.icsTimestamp(`${date}T${opening.start}:00+08:00`)}`,
          `DTEND:${window.SiteCalendarModel.icsTimestamp(`${date}T${opening.end}:00+08:00`)}`,
          'CATEGORIES:開放時段',
          `DESCRIPTION:${escapeIcsText(`風城部屋開放 ${opening.start}–${opening.end}（Asia/Taipei）${opening.note ? `；${opening.note}` : ''}`)}`,
          'URL:https://hackmd.io/@HsinchuPride/Welcome'
        ]));
      }
      day.setUTCDate(day.getUTCDate() + 1);
    }

    activityRecords.forEach(series => window.SiteCalendarModel.recordEvents(series, new Date(), {
      start: firstDate, end: lastDate
    }).forEach(event => {
      const record = event.extendedProps.record || series;
      if (event.end <= firstDateKey || event.start >= lastDateKey) return;
      const start = event.start.slice(0, 10);
      const end = event.end.slice(0, 10);
      calendarEvents.push(createIcsEvent(`activity-${event.id.replace('@', '-')}`, record.title, [
        ...(event.allDay ? [
          `DTSTART;VALUE=DATE:${toIcsDate(start)}`,
          `DTEND;VALUE=DATE:${toIcsDate(end)}`
        ] : [
          `DTSTART:${window.SiteCalendarModel.icsTimestamp(`${event.start}:00+08:00`)}`,
          `DTEND:${window.SiteCalendarModel.icsTimestamp(`${event.end}:00+08:00`)}`
        ]),
        `DESCRIPTION:${escapeIcsText([record.summary, contentPlainText(record)].filter(Boolean).join('\n'))}`,
        ...(record.location ? [`LOCATION:${escapeIcsText(record.location)}`] : []),
        ...(Number.isFinite(record.location_latitude) && Number.isFinite(record.location_longitude) ? [`GEO:${record.location_latitude};${record.location_longitude}`] : []),
        ...(record.url ? [`URL:${escapeIcsText(resolveContentUrl(record.url))}`] : []),
        'CATEGORIES:風城部屋活動',
        ...(event.extendedProps.cancelled ? ['STATUS:CANCELLED'] : [])
      ]));
    }));

    const calendarName = '風城部屋開放時段、活動與台灣國定假日';
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//GisneyLand//Activity Calendar//ZH-TW',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
      'X-WR-TIMEZONE:Asia/Taipei',
      'BEGIN:VTIMEZONE',
      'TZID:Asia/Taipei',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0800',
      'TZOFFSETTO:+0800',
      'TZNAME:CST',
      'END:STANDARD',
      'END:VTIMEZONE',
      ...calendarEvents.flat(),
      'END:VCALENDAR'
    ].map(foldIcsLine).join('\r\n');

    const blob = new Blob([lines], { type: 'text/calendar;charset=utf-8' });
    const downloadLink = document.createElement('a');
    const objectUrl = URL.createObjectURL(blob);
    downloadLink.href = objectUrl;
    downloadLink.download = 'gisneyland-activity-calendar.ics';
    downloadLink.hidden = true;
    document.body.append(downloadLink);
    downloadLink.click();
    window.setTimeout(() => {
      downloadLink.remove();
      URL.revokeObjectURL(objectUrl);
    }, 1000);
    status.textContent = `已匯出 ${calendarEvents.length} 筆開放時段、活動與政府假日，涵蓋 ${Math.min(...availableYears)}–${Math.max(...availableYears)} 年。`;
  } catch (error) {
    console.error('匯出行事曆失敗。', error);
    status.textContent = '無法匯出行事曆，請確認網路連線後再試。';
  } finally {
    button.disabled = false;
  }
}

function createIcsEvent(uid, summary, properties) {
  const timestamp = new Date().toISOString().replaceAll('-', '').replaceAll(':', '').replace(/\.\d{3}Z$/, 'Z');
  return [
    'BEGIN:VEVENT',
    `UID:${uid}@gisneyland.github.io`,
    `DTSTAMP:${timestamp}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    ...properties,
    'END:VEVENT'
  ];
}

function escapeIcsText(value) {
  return String(value || '')
    .replaceAll('\\', '\\\\')
    .replace(/\r\n?|\n/g, '\\n')
    .replaceAll(',', '\\,')
    .replaceAll(';', '\\;');
}

function foldIcsLine(line) {
  let folded = '';
  let lineBytes = 0;
  for (const character of line) {
    const characterBytes = new TextEncoder().encode(character).length;
    if (lineBytes + characterBytes > 75) {
      folded += '\r\n ';
      lineBytes = 1;
    }
    folded += character;
    lineBytes += characterBytes;
  }
  return folded;
}

function toIcsDate(value) {
  return String(value).replaceAll('-', '');
}

function toIcsUtc(date, time) {
  return `${toIcsDate(date)}T${time}Z`;
}

function resolveContentUrl(value) {
  try {
    return value.startsWith('/') && !value.startsWith('//')
      ? new URL(value, window.location.origin).href
      : new URL(value).href;
  } catch {
    return '';
  }
}

function renderEventDetails(container, record) {
  container.hidden = false;
  if (typeof SeoMeta !== 'undefined') SeoMeta.update(record);
  document.getElementById('activity-event-title').textContent = record.is_cancelled ? `已取消：${record.title}` : record.title;
  document.getElementById('activity-event-date').textContent = formatManagedEventDates(record);

  const location = document.getElementById('activity-event-location');
  location.textContent = record.location ? `地點：${record.location}` : '';
  location.hidden = !record.location;

  const summary = document.getElementById('activity-event-summary');
  if (record.body && typeof RichContent !== 'undefined') RichContent.render(summary, record.body, record.body_format);
  else summary.textContent = record.body || record.summary || '';
  summary.hidden = !summary.hasChildNodes();

  const discussion = document.getElementById('activity-event-discussion');
  if (discussion) {
    if (typeof SocialDiscussion !== 'undefined') SocialDiscussion.render(discussion, record.discussion_urls);
    else discussion.hidden = true;
  }

  const link = document.getElementById('activity-event-link');
  link.hidden = true;
  link.removeAttribute('href');
  link.removeAttribute('target');
  link.removeAttribute('rel');
  if (record.url) {
    const safeLink = createContentLink(record.url, '活動詳情');
    if (safeLink) {
      link.href = safeLink.href;
      link.textContent = safeLink.textContent;
      if (safeLink.target) link.target = safeLink.target;
      if (safeLink.rel) link.rel = safeLink.rel;
      link.hidden = false;
    }
  }
}

function formatManagedEventDates(record) {
  const label = window.SiteCalendarModel?.recurrenceLabel(record);
  return label ? `${formatSingleEventDates(record)}・${label}` : formatSingleEventDates(record);
}

function formatSingleEventDates(record) {
  if (record.is_all_day === false && record.event_start_at && record.event_end_at) {
    const formatter = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return `${formatter.format(new Date(record.event_start_at))} 至 ${formatter.format(new Date(record.event_end_at))}`;
  }
  return `${formatEventDateRange(record.event_start, record.event_end)}（整天）`;
}

// Opening exceptions are one row per date with no natural bound, so
// they are always queried inside a date window with an explicit cap
// (the widest caller, calendar export, spans under 731 days). Callers
// pass their visible/export window; the default covers the screening
// map's three-week lookahead plus recent history.
function fetchOpeningSettings(windowRange) {
  const today = window.SiteCalendarModel?.dateKey(new Date()) || formatLocalDate(new Date());
  const range = windowRange || { start: addIsoDays(today, -31), end: addIsoDays(today, 400) };
  return memoizeQuery(openingSettingsMemo, JSON.stringify(range), async () => {
    const results = await Promise.all([
      window.questionnaireSupabase.from('site_opening_schedule')
        .select('weekday, is_closed, opens_at, closes_at').order('weekday', { ascending: true }),
      window.questionnaireSupabase.from('site_opening_exceptions')
        .select('date, is_closed, opens_at, closes_at, note')
        .gte('date', range.start).lt('date', range.end)
        .order('date', { ascending: true }).limit(1000)
    ]);
    for (const result of results) {
      if (result.error && !['PGRST205', '42P01'].includes(result.error.code)) throw result.error;
    }
    return { schedule: results[0].data || [], exceptions: results[1].data || [] };
  });
}

function formatEventDateRange(start, end) {
  const startDate = formatIsoDate(start);
  return end && end !== start ? `${startDate} 至 ${formatIsoDate(end)}` : startDate;
}

function formatIsoDate(value) {
  if (!value) return '';
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('zh-TW', { dateStyle: 'long' })
    .format(new Date(year, month - 1, day));
}

function addIsoDays(value, days) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function createContentLink(value, label) {
  try {
    const url = value.startsWith('/') && !value.startsWith('//')
      ? new URL(value, window.location.origin)
      : new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;

    const link = document.createElement('a');
    link.href = url.href;
    link.textContent = label;
    if (url.origin !== window.location.origin) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    return link;
  } catch {
    return null;
  }
}