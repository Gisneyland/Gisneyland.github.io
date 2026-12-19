document.addEventListener('DOMContentLoaded', () => {
  loadManagedNews();
  loadUpcomingOutreach();
  initializeActivityCalendar();
});

const governmentCalendarCache = new Map();
const governmentCalendarDataUrl = 'https://raw.githubusercontent.com/ruyut/TaiwanCalendar/master/data';

async function fetchPublishedContent(contentType) {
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

  query = contentType === 'event'
    ? query.order('event_start', { ascending: true })
    : query.order('published_at', { ascending: false }).order('created_at', { ascending: false });

  const { data, error } = await query;
  if (error) throw error;
  const records = data || [];
  if (contentType === 'event' && records.some(record => record.recurrence_frequency)) {
    const overrides = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await window.questionnaireSupabase.from('site_content_occurrences')
        .select('series_id, occurrence_date, is_cancelled, fields')
        .order('series_id', { ascending: true }).order('occurrence_date', { ascending: true }).range(offset, offset + 499);
      if (error) throw error;
      overrides.push(...(data || []));
      if (!data || data.length < 500) break;
    }
    records.forEach(record => {
      record.occurrence_overrides = overrides.filter(item => item.series_id === record.id);
    });
  }
  return records;
}

async function loadManagedNews() {
  const feeds = Array.from(document.querySelectorAll('[data-managed-news]'));
  if (!feeds.length) return;

  try {
    const records = await fetchPublishedContent('news');
    feeds.forEach(feed => renderNewsFeed(feed, records));
  } catch (error) {
    feeds.forEach(feed => {
      feed.replaceChildren();
      const status = document.createElement('p');
      status.className = 'content-feed-empty';
      status.textContent = '目前無法載入最新消息，請稍後再試。';
      feed.append(status);
    });
    console.warn('無法載入上架新聞。', error);
  }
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
  title.textContent = record.title;
  const summary = document.createElement('p');
  summary.textContent = record.summary;
  article.append(title, summary);

  const hasDiscussion = typeof SocialDiscussion !== 'undefined' && record.discussion_urls?.length;
  if (((record.body && record.body.trim()) || hasDiscussion) && typeof RichContent !== 'undefined') {
    const details = document.createElement('details');
    details.className = 'rc-news-more';
    const toggle = document.createElement('summary');
    toggle.textContent = '展開詳情';
    const bodyBox = document.createElement('div');
    const discussionBox = document.createElement('div');
    details.append(toggle, bodyBox, discussionBox);
    details.addEventListener('toggle', () => {
      if (typeof SeoMeta !== 'undefined') { if (details.open) SeoMeta.update(record); else SeoMeta.reset(); }
      if (!details.open || bodyBox.hasChildNodes() || discussionBox.hasChildNodes()) return;
      if (record.body) RichContent.render(bodyBox, record.body, record.body_format);
      if (hasDiscussion) SocialDiscussion.render(discussionBox, record.discussion_urls);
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
  if (typeof feed.hasAttribute === 'function' && feed.hasAttribute('data-news-masonry') && typeof NewsFeedModel !== 'undefined') {
    renderMasonryNewsFeed(feed, records, cardClass);
    return;
  }
  records.forEach(record => feed.append(buildNewsCard(record, cardClass)));
}

// News page: category filter chips + masonry columns + batch loading, so
// hundreds of migrated posts do not render as one endless single column.
function renderMasonryNewsFeed(feed, records, cardClass) {
  const model = NewsFeedModel;
  let activeCategory = model.ALL_CATEGORY;
  let shown = model.PAGE_SIZE;

  const filterBar = document.createElement('div');
  filterBar.className = 'news-filter-bar';
  filterBar.setAttribute('role', 'group');
  filterBar.setAttribute('aria-label', '依分類篩選新聞');

  const grid = document.createElement('div');
  grid.className = 'news-masonry';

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

  const chips = [];
  const addChip = (category, label, count) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'news-filter-chip';
    chip.textContent = `${label}（${count}）`;
    chip.setAttribute('aria-pressed', String(category === activeCategory));
    chip.addEventListener('click', () => {
      activeCategory = category;
      shown = model.PAGE_SIZE;
      chips.forEach(item => item.chip.setAttribute('aria-pressed', String(item.category === activeCategory)));
      renderBatch();
    });
    chips.push({ category, chip });
    filterBar.append(chip);
  };
  addChip(model.ALL_CATEGORY, '全部', records.length);
  model.categoriesWithCounts(records).forEach(({ category, count }) => addChip(category, category, count));

  function renderBatch() {
    const filtered = model.filterByCategory(records, activeCategory);
    const visible = model.pageSlice(filtered, shown);
    grid.replaceChildren();
    if (!visible.length) {
      const empty = document.createElement('p');
      empty.className = 'content-feed-empty';
      empty.textContent = '這個分類目前沒有新聞。';
      grid.append(empty);
    } else {
      visible.forEach(record => grid.append(buildNewsCard(record, cardClass)));
    }
    status.textContent = `已顯示 ${visible.length} / 共 ${filtered.length} 篇`;
    moreButton.hidden = visible.length >= filtered.length;
  }

  moreButton.addEventListener('click', () => {
    const total = model.filterByCategory(records, activeCategory).length;
    shown = model.nextShown(shown, total);
    renderBatch();
  });

  feed.append(filterBar, grid, footer);
  renderBatch();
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
    status.textContent = '行事曆元件載入失敗，請重新整理頁面。';
    return;
  }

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
    dayMaxEvents: false,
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
      const results = await Promise.allSettled([
        fetchPublishedContent('event'),
        fetchOpeningSettings(),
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
        statusMessages.push(`開放日期已依固定時段、國定假日與單日例外更新${publishedEvents.length ? `；${publishedEvents.length} 場已上架活動` : ''}。`);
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
        return;
      }
      if (kind === 'government-holiday' || kind === 'government-makeup-workday' || kind === 'opening-closure') {
        renderCalendarNotice(details, kind === 'government-holiday' ? '國定假日' : kind === 'opening-closure' ? '休館' : '補班日', info.event.startStr, description);
      }
    }
  });

  calendar.render();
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

async function fetchGovernmentCalendarYear(year) {
  if (governmentCalendarCache.has(year)) return governmentCalendarCache.get(year);
  const request = fetch(`${governmentCalendarDataUrl}/${year}.json`, { cache: 'no-cache' })
    .then(response => {
      if (!response.ok) throw new Error(`DGPA calendar ${year} unavailable`);
      return response.json();
    })
    .catch(error => {
      governmentCalendarCache.delete(year);
      throw error;
    });
  governmentCalendarCache.set(year, request);
  return request;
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
    const settings = await fetchOpeningSettings();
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
      activityRecords = await fetchPublishedContent('event');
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

async function fetchOpeningSettings() {
  const results = await Promise.all([
    window.questionnaireSupabase.from('site_opening_schedule').select('*'),
    window.questionnaireSupabase.from('site_opening_exceptions').select('*')
  ]);
  for (const result of results) {
    if (result.error && !['PGRST205', '42P01'].includes(result.error.code)) throw result.error;
  }
  return { schedule: results[0].data || [], exceptions: results[1].data || [] };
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