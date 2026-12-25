document.addEventListener('DOMContentLoaded', () => {
  const manager = document.getElementById('site-content-management');
  const contentTab = document.getElementById('admin-tab-content');
  const calendarElement = document.getElementById('site-content-calendar');
  const calendarOutlook = document.getElementById('site-content-calendar-outlook');
  const contentForm = document.getElementById('site-content-form');
  const contentEditor = document.getElementById('site-content-editor');
  const editorTitle = document.getElementById('site-content-editor-title');
  const calendarView = document.getElementById('site-content-calendar-view');
  const recordsView = document.getElementById('site-content-records-view');
  const contentList = document.getElementById('site-content-list');
  const contentStatus = document.getElementById('site-content-status');
  const calendarSubscribeButton = document.getElementById('calendar-subscribe-button');
  const formStatus = document.getElementById('site-content-form-status');
  const emptyState = document.getElementById('site-content-empty');
  if (!manager || !contentForm || !window.questionnaireSupabase) return;

  const supabase = window.questionnaireSupabase;
  const contentId = document.getElementById('site-content-id');
  const contentType = document.getElementById('site-content-type');
  const categoryInput = document.getElementById('site-content-category');
  const titleInput = document.getElementById('site-content-title-input');
  const summaryInput = document.getElementById('site-content-summary');
  const bodyInput = document.getElementById('site-content-body');
  const bodyEditor = window.AdminRichEditor?.init({ textarea: bodyInput });
  const eventFields = document.getElementById('site-content-event-fields');
  const eventStartInput = document.getElementById('site-content-event-start');
  const eventEndInput = document.getElementById('site-content-event-end');
  const allDayInput = document.getElementById('site-content-all-day');
  const startTimeInput = document.getElementById('site-content-start-time');
  const endTimeInput = document.getElementById('site-content-end-time');
  const locationInput = document.getElementById('site-content-location');
  const repeatSelect = document.getElementById('site-content-repeat');
  const repeatWeekly = document.getElementById('site-content-repeat-weekly');
  const repeatOrdinal = document.getElementById('site-content-repeat-ordinal');
  const repeatUntil = document.getElementById('site-content-repeat-until');
  const urlInput = document.getElementById('site-content-url');
  const discussionInput = document.getElementById('site-content-discussion');
  const publishedInput = document.getElementById('site-content-published');
  const screeningMapInput = document.getElementById('site-content-screening-map');
  const screeningMapHint = document.getElementById('site-content-screening-map-hint');
  const filterSelect = document.getElementById('site-content-filter');
  const saveButton = contentForm.querySelector('[type="submit"]');
  const model = window.SiteCalendarModel;
  const eventPlace = new SiteEventPlace({ input: locationInput, form: contentForm });
  const scopeFieldset = document.getElementById('site-content-scope');
  const cancelOccurrenceButton = document.getElementById('toggle-occurrence-cancel-button');
  let editingOccurrence = null;
  const outreachDialog = document.getElementById('outreach-slot-editor');
  const outreachForm = document.getElementById('outreach-slot-form');
  const outreachStatus = document.getElementById('outreach-slot-status');
  let outreachSlots = [];
  let editingOutreach = null;
  let calendarUI = null;
  const openingHours = new SiteOpeningHours({ client: supabase, getDate: () => calendarUI?.selected || model.dateKey(new Date()), onChange: () => renderCalendar() });
  const governmentCalendarData = new Map();
  const governmentCalendarRequested = new Set();
  const governmentCalendarFailures = new Set();
  const almanacCache = new Map();
  const weatherForecast = new Map();
  // 政府假日走共用快取載入器（government-calendar.js，#109 工作包5）。
  const defaultForecastLocation = { name: '風城部屋・新竹', latitude: 24.8036, longitude: 120.9719 };
  let forecastLocation = { ...defaultForecastLocation };
  let weatherRequest = null;
  let locationSearchRequest = null;
  let locationResults = [];
  let locationSelectionVersion = 0;
  let almanacTraditionalizer = window.OpenCC?.Converter?.({ from: 'cn', to: 'tw' });
  let records = [];
  // 內容管理列表篩選／分頁（issue #109）：只影響列表 DOM，
  // 行事曆仍用全部 records。
  const CONTENT_PAGE_SIZE = 25;
  let contentPage = 1;
  let activeUserId = null;
  let contentBatch = null;
  let screeningPlanCalendar = null;
  let calendar = null;
  let calendarViewType = 'dayGridMonth';
  let weatherForecastLoaded = false;
  let weatherForecastFailed = false;
  let editorDirty = false;
  let editorOpener = null;

  document.addEventListener('screening-plan-calendar-change', event => {
    screeningPlanCalendar = event.detail?.slot ? event.detail : null;
    renderCalendar();
  });
  calendarSubscribeButton?.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('open-screening-calendar-subscription'));
  });

  // The mobile toolbar wraps instead of scrolling (admin-mobile.css),
  // so the "more tools" dropdown is never clipped and no scroll-fade
  // bookkeeping is needed here.
  manager.querySelectorAll('[data-content-filter]').forEach(button => button.addEventListener('click', () => {
    filterSelect.value = button.dataset.contentFilter;
    filterSelect.dispatchEvent(new Event('change'));
  }));
  manager.querySelectorAll('[data-content-view]').forEach(button => button.addEventListener('click', () => {
    const isCalendar = button.dataset.contentView === 'calendar';
    calendarView.hidden = !isCalendar;
    recordsView.hidden = isCalendar;
    manager.querySelectorAll('[data-content-view]').forEach(control => control.setAttribute('aria-pressed', String(control === button)));
    if (isCalendar) window.requestAnimationFrame(() => {
      if (calendar) calendar.updateSize();
      else initializeCalendar();
    });
  }));
  contentForm.addEventListener('input', () => { editorDirty = true; updateScreeningMapHint(); });
  contentForm.addEventListener('change', () => { editorDirty = true; updateScreeningMapHint(); });

  // The screening-map toggle only takes effect with coordinates; warn
  // (without blocking save) when staff turned it on but has not picked a
  // place yet, so the session does not silently stay off the map.
  function updateScreeningMapHint() {
    if (!screeningMapInput || !screeningMapHint) return;
    const latitude = document.getElementById('event-location-latitude')?.value;
    const longitude = document.getElementById('event-location-longitude')?.value;
    const hasCoordinates = latitude !== '' && longitude !== ''
      && Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude));
    screeningMapHint.hidden = !(contentType.value === 'event' && screeningMapInput.checked && !hasCoordinates);
  }
  document.getElementById('close-site-content-editor').addEventListener('click', () => closeContentEditor());
  contentEditor.addEventListener('cancel', event => {
    event.preventDefault();
    closeContentEditor();
  });
  document.getElementById('site-content-management').addEventListener('click', event => {
    if (event.target.closest('.content-toolbar-menu-list button')) event.target.closest('details')?.removeAttribute('open');
  });
  document.addEventListener('click', event => {
    manager.querySelectorAll('.content-action-menu[open]').forEach(menu => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });
  manager.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const menu = event.target.closest('.content-action-menu[open]');
    if (menu) { menu.open = false; menu.querySelector('summary').focus(); }
  });

  const locationStatus = document.getElementById('calendar-location-status');
  const locationResultsSelect = document.getElementById('calendar-location-results');
  const locateButton = document.getElementById('calendar-locate');
  document.getElementById('calendar-location-form')?.addEventListener('submit', searchForecastLocations);
  locateButton?.addEventListener('click', detectForecastLocation);
  document.getElementById('calendar-location-reset')?.addEventListener('click', () => setForecastLocation(defaultForecastLocation));
  locationResultsSelect?.addEventListener('change', () => {
    if (locationResultsSelect.value === '') return;
    const result = locationResults[Number(locationResultsSelect.value)];
    if (result) setForecastLocation(result);
  });

  document.getElementById('new-site-content-button').addEventListener('click', () => openContentForm('', 'news'));
  document.getElementById('new-site-event-button')?.addEventListener('click', () => openContentForm('', 'event'));
  contentTab?.addEventListener('click', () => {
    window.requestAnimationFrame(() => {
      if (calendar) {
        calendar.updateSize();
        return;
      }
      initializeCalendar();
    });
  });

  document.getElementById('cancel-site-content-button').addEventListener('click', () => closeContentEditor());

  document.getElementById('refresh-site-content-button').addEventListener('click', async () => {
    await loadRecords();
    await openingHours.load();
  });
  filterSelect.addEventListener('change', () => {
    manager.querySelectorAll('[data-content-filter]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.contentFilter === filterSelect.value)));
    contentPage = 1;
    renderRecords();
    renderCalendar();
  });
  // 搜尋（debounce）／年份／分類／狀態篩選與分頁（issue #109）。
  let contentSearchTimer = null;
  document.getElementById('site-content-search')?.addEventListener('input', () => {
    window.clearTimeout(contentSearchTimer);
    contentSearchTimer = window.setTimeout(() => { contentPage = 1; renderRecords(); }, 250);
  });
  ['site-content-year', 'site-content-category-filter', 'site-content-status-filter']
    .forEach(id => document.getElementById(id)?.addEventListener('change', () => {
      contentPage = 1;
      renderRecords();
    }));
  document.getElementById('site-content-prev-page')?.addEventListener('click', () => {
    contentPage -= 1;
    renderRecords();
  });
  document.getElementById('site-content-next-page')?.addEventListener('click', () => {
    contentPage += 1;
    renderRecords();
  });
  contentType.addEventListener('change', updateEventFields);
  allDayInput.addEventListener('change', updateEventFields);
  repeatSelect.addEventListener('change', updateEventFields);
  contentForm.addEventListener('submit', saveRecord);
  contentList.addEventListener('click', handleRecordAction);
  document.addEventListener('click', event => {
    document.querySelectorAll('#site-content-management .content-action-menu[open]').forEach(menu => {
      if (!menu.contains(event.target)) menu.removeAttribute('open');
    });
  });
  document.getElementById('site-content-management').addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const menu = event.target.closest('.content-action-menu[open]');
    if (!menu) return;
    menu.removeAttribute('open');
    menu.querySelector('summary')?.focus();
  });

  document.addEventListener('staff-profile-ready', event => {
    const profile = event.detail;
    activeUserId = profile?.user_id || null;
    const canManage = window.StaffAccess.canAccess(profile, 'site_content.manage');
    if (!canManage) { closeContentEditor(true); contentBatch?.clear(); }
    manager.hidden = !canManage;
    updateContentTabVisibility();
    if (!canManage) { window.AdminLazy?.cancel('admin-content'); return; }
    // Data + calendar libraries wait for the content panel's first open;
    // tab visibility above still applies immediately on profile-ready.
    const loadPanel = () => {
      loadRecords();
      openingHours.load();
      if (!calendarView.hidden) initializeCalendar();
    };
    if (window.AdminLazy) window.AdminLazy.onPanelFirstOpen('admin-panel-content', 'admin-content', loadPanel);
    else loadPanel();
  });

  function updateContentTabVisibility() {
    if (!contentTab) return;
    contentTab.hidden = manager.hidden;
    if (manager.hidden && contentTab.getAttribute('aria-selected') === 'true') {
      document.getElementById('admin-tab-questionnaire')?.click();
    }
  }

  async function loadRecords() {
    showStatus(contentStatus, '新聞與活動載入中。');
    const loaded = [];
    try {
      for (let offset = 0; ; offset += 500) {
        // Explicit columns only: created_by is not readable via column grants.
        // 列表／行事曆不撈 body 等編輯專用欄位（issue #109），編輯時單筆撈。
        const { data, error } = await supabase.from('site_content')
          .select('id, content_type, title, category, summary, location, event_start, event_end, is_published, published_at, created_at, updated_at, is_all_day, event_start_at, event_end_at, location_latitude, location_longitude, recurrence_frequency, recurrence_weekdays, recurrence_ordinal, recurrence_weekday, recurrence_until, show_on_screening_map')
          .order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + 499);
        if (error) throw error;
        loaded.push(...(data || []));
        if (!data || data.length < 500) break;
      }
    } catch {
      showStatus(contentStatus, '無法載入內容，請稍後重試；若持續發生，請聯絡管理員確認系統已更新。', true);
      return;
    }

    const overrides = [];
    try {
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await supabase.from('site_content_occurrences')
          .select('series_id, occurrence_date, is_cancelled, fields')
          .order('series_id').order('occurrence_date').range(offset, offset + 499);
        if (error) throw error;
        overrides.push(...(data || []));
        if (!data || data.length < 500) break;
      }
    } catch {
      showStatus(contentStatus, '無法載入活動場次變更；現有內容未更新，請稍後再試。', true);
      return;
    }
    // 場次覆寫只保留行事曆需要的輕欄位；body 等重欄位在編輯該場次時
    // 單筆撈回（見 editRecord），避免整包覆寫跟著列表下載。
    const heavyOverrideKeys = ['body', 'body_format', 'url', 'discussion_urls'];
    overrides.forEach(item => {
      heavyOverrideKeys.forEach(key => { delete item.fields?.[key]; });
    });
    // Index overrides once: filtering the complete override list for every
    // record made this O(records × overrides) on large calendars.
    const overridesBySeries = window.ContentOccurrencesModel.groupBySeries(overrides);
    loaded.forEach(record => {
      record.occurrence_overrides = overridesBySeries.get(record.id) || [];
    });

    records = loaded;
    renderRecords();
    renderCalendar();
    contentStatus.hidden = true;
    loadOutreach();
  }

  async function loadOutreach() {
    if (window.GISNEYLAND_DEMO_MODE) {
      try {
        const { data, error } = await supabase.from('outreach_slot_changes').select('*');
        if (error) throw error;
        const base = [{ date: '2026-12-28', startTime: '10:00', endTime: '12:00', place: { label: '新竹市（虛構）' }, cancelled: false }];
        outreachSlots = base.map(slot => {
          const change = (data || []).find(item => item.slot_date === slot.date && item.start_time === `${slot.startTime}:00` && item.end_time === `${slot.endTime}:00` && item.place_label === slot.place.label);
          return { ...slot, cancelled: change?.is_cancelled ?? false, newStartTime: change?.new_start_time?.slice(0, 5) || null, newEndTime: change?.new_end_time?.slice(0, 5) || null, note: change?.note || '' };
        });
      } catch {
        outreachSlots = [];
        showStatus(contentStatus, 'Demo 外展時段假資料載入失敗；現有內容未更新。', true);
      }
      renderCalendar();
      return;
    }
    const baseUrl = window.SUPABASE_URL || supabase.supabaseUrl;
    try {
      const response = await fetch(`${baseUrl}/functions/v1/public-calendar-feed?format=json&_=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      outreachSlots = (await response.json()).outreach || [];
    } catch {
      // 清空舊時段，避免管理員依過期的取消或調整狀態編輯。
      outreachSlots = [];
      showStatus(contentStatus, '無法載入外展時段；目前無法確認最新取消或時間調整。', true);
    }
    renderCalendar();
  }

  function openOutreachSlot(slot) {
    editingOutreach = slot;
    document.getElementById('outreach-slot-info').textContent =
      `${slot.date}　${slot.startTime}–${slot.endTime}（原定）　${slot.place.label}`;
    document.getElementById('outreach-slot-cancelled').checked = slot.cancelled;
    document.getElementById('outreach-slot-start').value = slot.newStartTime || slot.startTime;
    document.getElementById('outreach-slot-end').value = slot.newEndTime || slot.endTime;
    document.getElementById('outreach-slot-note').value = slot.note || '';
    outreachStatus.hidden = true;
    if (!outreachDialog.open) outreachDialog.showModal();
  }

  async function saveOutreachSlot(reset = false) {
    const slot = editingOutreach;
    if (!slot) return;
    const key = { slot_date: slot.date, start_time: `${slot.startTime}:00`, end_time: `${slot.endTime}:00`, place_label: slot.place.label };
    const start = document.getElementById('outreach-slot-start').value;
    const end = document.getElementById('outreach-slot-end').value;
    const cancelled = document.getElementById('outreach-slot-cancelled').checked;
    const note = document.getElementById('outreach-slot-note').value.trim();
    const moved = start !== slot.startTime || end !== slot.endTime;
    if (!reset && moved && start >= end) {
      showStatus(outreachStatus, '結束時間必須晚於開始時間。', true);
      return;
    }
    const unchanged = reset || (!cancelled && !moved && !note);
    const query = supabase.from('outreach_slot_changes');
    const { error } = unchanged
      ? await query.delete().match(key)
      : await query.upsert({
        ...key, is_cancelled: cancelled, note: note || null,
        new_start_time: moved ? `${start}:00` : null, new_end_time: moved ? `${end}:00` : null,
        updated_at: new Date().toISOString()
      }, { onConflict: 'slot_date,start_time,end_time,place_label' });
    if (error) {
      showStatus(outreachStatus, '無法儲存外展變更；請確認具備內容管理權限，若持續失敗請聯絡管理員確認系統已更新。', true);
      return;
    }
    outreachDialog.close();
    showStatus(contentStatus, unchanged ? '已恢復外展原定時段。' : cancelled ? '已取消該場外展，網站與訂閱行事曆會更新。' : '已更新外展時段，網站與訂閱行事曆會更新。');
    await loadOutreach();
  }

  outreachForm.addEventListener('submit', event => { event.preventDefault(); saveOutreachSlot(); });
  document.getElementById('outreach-slot-reset').addEventListener('click', () => saveOutreachSlot(true));
  document.getElementById('outreach-slot-close').addEventListener('click', () => outreachDialog.close());

  function openContentForm(startDate = '', presetType = '') {
    contentForm.reset();
    editingOccurrence = null;
    bodyEditor?.setFormat('markdown');
    contentId.value = '';
    contentType.value = presetType || (startDate || filterSelect.value === 'event' ? 'event' : 'news');
    updateEventFields();
    if (startDate) {
      eventStartInput.value = startDate.slice(0, 10);
      eventEndInput.value = startDate.slice(0, 10);
      if (startDate.includes('T')) {
        allDayInput.checked = false;
        startTimeInput.value = startDate.slice(11, 16);
        const end = new Date(`${startDate.slice(0, 16)}:00+08:00`);
        end.setTime(end.getTime() + 3600000);
        eventEndInput.value = model.dateKey(end);
        endTimeInput.value = model.localDateTime(end).slice(11, 16);
        updateEventFields();
      }
    }
    eventPlace.reset();
    formStatus.hidden = true;
    showContentEditor();
  }

  function showContentEditor() {
    editorDirty = false;
    editorOpener = document.activeElement;
    contentForm.hidden = false;
    updateEditorTitle();
    if (!contentEditor.open) contentEditor.showModal();
    titleInput.focus();
    if (contentType.value === 'event') window.requestAnimationFrame(() => eventPlace.show());
  }

  function updateEditorTitle() {
    editorTitle.textContent = editingOccurrence
      ? `編輯活動場次（${editingOccurrence.date}）`
      : `${contentId.value ? '編輯' : '新增'}${contentType.value === 'event' ? '活動' : '新聞'}`;
  }

  // Native confirm stays here: the dirty-close guard must answer synchronously.
  function closeContentEditor(force = false) {
    if (!contentEditor.open) return;
    if (!force && (saveButton.disabled || (editorDirty && !window.confirm('尚有未儲存的變更，確定放棄？')))) return;
    contentEditor.close();
    contentForm.hidden = true;
    formStatus.hidden = true;
    editorDirty = false;
    const target = editorOpener?.isConnected && editorOpener !== document.body ? editorOpener : document.getElementById('new-site-content-button');
    target?.focus();
  }

  let calendarInitializing = null;
  function initializeCalendar() {
    if (calendar) { calendar.updateSize(); return Promise.resolve(); }
    if (calendarInitializing) return calendarInitializing;
    calendarInitializing = (async () => {
      // FullCalendar is essential; lunar/OpenCC only enrich day cells
      // (農曆/宜忌/節氣), so their failure degrades instead of blocking.
      await Promise.allSettled([
        window.AdminLazy?.ensure('fullcalendar'),
        window.AdminLazy?.ensure('lunar'),
        window.AdminLazy?.ensure('opencc')
      ]);
      if (!almanacTraditionalizer && window.OpenCC?.Converter) {
        almanacTraditionalizer = window.OpenCC.Converter({ from: 'cn', to: 'tw' });
        almanacCache.clear();
      }
      if (!calendarElement || !window.FullCalendar?.Calendar) {
        showStatus(contentStatus, '行事曆元件載入失敗，請稍後重新開啟「新聞與活動」或重新整理頁面。', true);
        return;
      }
      buildCalendar();
    })().finally(() => { calendarInitializing = null; });
    return calendarInitializing;
  }

  function buildCalendar() {

    calendar = new FullCalendar.Calendar(calendarElement, {
      initialView: 'dayGridMonth',
      locale: 'zh-tw',
      timeZone: 'Asia/Taipei',
      height: 'auto',
      lazyFetching: false,
      initialDate: model.dateKey(new Date()),
      now: () => model.localDateTime(new Date()),
      nowIndicator: true,
      scrollTime: '00:00:00',
      slotMinTime: '00:00:00',
      slotMaxTime: '24:00:00',
      slotDuration: '00:30:00',
      slotLabelInterval: '01:00:00',
      slotLabelContent: info => info.date.toISOString().slice(11, 16),
      eventTimeFormat: { hour: '2-digit', minute: '2-digit', hour12: false },
      allDayText: '整天',
      firstDay: 0,
      listDayFormat: { month: 'numeric', day: 'numeric', weekday: 'short' },
      listDaySideFormat: false,
      noEventsText: '這個期間沒有安排',
      fixedWeekCount: false,
      dayMaxEvents: true,
      dayCellContent: ({ date, view }) => {
        if (!view.type.startsWith('dayGrid')) return { domNodes: [] };
        const dateKey = formatTaipeiDateKey(date);
        const almanac = getAlmanacInfo(dateKey);
        const dayContent = document.createElement('span');
        dayContent.className = 'admin-calendar-day-content';

        const dayNumber = document.createElement('span');
        dayNumber.className = 'admin-calendar-day-number notranslate';
        dayNumber.setAttribute('translate', 'no');
        dayNumber.textContent = String(date.getDate());
        dayContent.append(dayNumber);

        if (almanac) {
          const lunarDate = document.createElement('span');
          lunarDate.className = 'admin-calendar-lunar-date notranslate';
          lunarDate.setAttribute('translate', 'no');
          lunarDate.textContent = almanac.lunarDayLabel;
          dayContent.append(lunarDate);

          if (almanac.solarTerm) {
            const solarTerm = document.createElement('span');
            solarTerm.className = 'admin-calendar-solar-term notranslate';
            solarTerm.setAttribute('translate', 'no');
            solarTerm.textContent = almanac.solarTerm;
            dayContent.append(solarTerm);
          }
        }

        const forecast = weatherForecast.get(dateKey);
        if (forecast) {
          const weather = createWeatherIcon(forecast.weatherCode);
          weather.classList.add('admin-calendar-day-weather');
          weather.setAttribute('aria-label', `${weatherForecastDescription(forecast.weatherCode)}，最高 ${Math.round(forecast.maxTemperature)} 度`);
          dayContent.append(weather);
        }

        dayContent.title = getCalendarDateDetails(dateKey);
        dayContent.setAttribute('aria-label', dayContent.title);
        return { domNodes: [dayContent] };
      },
      dayHeaderContent: info => {
        if (!info.view.type.startsWith('timeGrid')) return info.text;
        return { domNodes: [createCalendarDayHeader(info.date)] };
      },
      headerToolbar: false,
      buttonText: { today: '今天', month: '月', week: '週', day: '日', list: '列表' },
      datesSet: info => {
        const nextViewType = info.view.type;
        const viewChanged = calendarViewType !== nextViewType;
        calendarViewType = nextViewType;
        calendarUI?.onDatesSet(info);
        if (viewChanged) window.requestAnimationFrame(() => calendar?.refetchEvents());
        window.requestAnimationFrame(updateCalendarButtonLabels);
      },
      events: (fetchInfo, successCallback, failureCallback) => {
        try {
          successCallback(fetchCalendarEvents(fetchInfo));
        } catch (error) {
          failureCallback(error);
        }
      },
      dateClick: info => openContentForm(info.dateStr),
      eventClick: info => {
        const record = info.event.extendedProps.record;
        if (record?.outreach_slot) openOutreachSlot(record.outreach_slot);
        else if (record) editRecord(record);
        else if (info.event.extendedProps.kind === 'government-holiday') {
          showStatus(contentStatus, `${info.event.extendedProps.description}：${info.event.startStr}`);
        } else if (info.event.extendedProps.kind === 'government-makeup-workday') {
          showStatus(contentStatus, `${info.event.extendedProps.description}：${info.event.startStr}`);
        } else if (info.event.extendedProps.kind === 'solar-term') {
          showStatus(contentStatus, `${info.event.extendedProps.description}：${info.event.startStr}`);
        } else if (info.event.extendedProps.kind === 'screening-plan') {
          showStatus(contentStatus, info.event.extendedProps.description);
        }
      },
      eventDidMount: info => {
        const { kind, description, record } = info.event.extendedProps;
        const hoverText = kind === 'opening-hours'
          ? getCalendarDateDetails(info.event.startStr.slice(0, 10))
          : kind === 'government-holiday' || kind === 'government-makeup-workday'
            ? `${description || info.event.title}：${info.event.startStr}`
            : kind === 'solar-term'
              ? `${description}：${info.event.startStr}`
              : kind === 'screening-plan'
                ? description
            : record
              ? [record.title, record.location, record.summary].filter(Boolean).join('\n')
              : info.event.title;
        info.el.title = hoverText;
        info.el.setAttribute('aria-label', hoverText);
        if (info.event.endStr && !info.event.allDay) info.el.dataset.end = info.event.endStr.slice(0, 16);
        window.requestAnimationFrame(() => calendarUI?.updatePast());
      }
    });
    calendarUI = new SiteCalendarUI({ calendar, element: calendarElement,
      getEvents: (start, end) => fetchCalendarEvents({ start: new Date(`${start}T00:00:00Z`), end: new Date(`${end}T00:00:00Z`) }, 'stream'),
      onEvent: record => (record.outreach_slot ? openOutreachSlot(record.outreach_slot) : editRecord(record)), onDate: openContentForm });
    calendar.render();
    if (window.matchMedia('(max-width: 640px)').matches) calendarUI.choose('listMonth');
    renderCalendar();
    renderCalendarOutlook();
    loadWeatherForecast();
    locationStatus.textContent = `${forecastLocation.name} · 台北時間 UTC+8`;
    document.dispatchEvent(new CustomEvent('calendar-location-change', { detail: forecastLocation }));
    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: 'geolocation' }).then(permission => {
        if (permission.state === 'granted' && forecastLocation.name === defaultForecastLocation.name) detectForecastLocation();
      }).catch(() => {});
    }
  }

  function renderCalendar() {
    if (!calendar) return;
    calendar.refetchEvents();
    calendarUI?.refresh();
  }

  function fetchCalendarEvents(fetchInfo, viewType = calendarViewType) {
    const filter = filterSelect.value;
    const visibleRecords = records.filter(record => filter === 'all' || record.content_type === filter);
    const contentEvents = visibleRecords.flatMap(record => model.recordEvents(record, new Date(), fetchInfo).map(event => {
      return {
        ...event,
        classNames: [
          `site-content-event-${record.content_type}`,
          record.is_published ? 'is-published' : 'is-draft',
          ...(event.extendedProps.cancelled ? ['is-cancelled'] : [])
        ],
        extendedProps: { ...event.extendedProps, record: event.extendedProps.record || record }
      };
    }));

    const lastVisibleDate = new Date(fetchInfo.end.getTime() - 1);
    const firstYear = Number(formatTaipeiDateKey(fetchInfo.start).slice(0, 4));
    const lastYear = Number(formatTaipeiDateKey(lastVisibleDate).slice(0, 4));
    const years = Array.from({ length: lastYear - firstYear + 1 }, (_value, index) => firstYear + index);
    years.forEach(year => {
      if (governmentCalendarData.has(year) || governmentCalendarRequested.has(year)) return;
      governmentCalendarRequested.add(year);
      fetchGovernmentCalendarYear(year)
        .then(days => {
          governmentCalendarData.set(year, days);
          governmentCalendarFailures.delete(year);
          governmentCalendarRequested.delete(year);
          renderCalendar();
        })
        .catch(() => {
          governmentCalendarRequested.delete(year);
          governmentCalendarFailures.add(year);
          updateGovernmentCalendarStatus(years);
        });
    });
    updateGovernmentCalendarStatus(years);
    const governmentDays = years.flatMap(year => governmentCalendarData.get(year) || []);
    const governmentDaysByDate = new Map(governmentDays.map(day => [formatGovernmentDate(day.date), day]));
    const events = [...contentEvents];
    if (filter !== 'news') events.push(...model.outreachEvents(outreachSlots));
    const plannedScreening = screeningPlanCalendar;
    if (plannedScreening?.slot?.dateKey) {
      const { slot, nickname, userId } = plannedScreening;
      const startAt = new Date(`${slot.dateKey}T${slot.startTime}:00+08:00`);
      const endAt = new Date(`${slot.dateKey}T${slot.endTime}:00+08:00`);
      if (startAt < fetchInfo.end && endAt > fetchInfo.start) {
        const description = [
          `篩檢員：${nickname}`,
          `安排：${slot.name || '篩檢'}`,
          `地點：${slot.place.label}`
        ].join('\n');
        events.push({
          id: `screening-plan-${userId}-${slot.dateKey}-${slot.startTime}`,
          title: `${nickname}・篩檢${slot.name ? `・${slot.name}` : ''}`,
          start: `${slot.dateKey}T${slot.startTime}:00`,
          end: `${slot.dateKey}T${slot.endTime}:00`,
          allDay: false,
          classNames: ['screening-plan-event'],
          extendedProps: { kind: 'screening-plan', description, screeningPlan: plannedScreening }
        });
      }
    }
    const visibleDate = new Date(`${formatTaipeiDateKey(fetchInfo.start)}T00:00:00Z`);
    const lastDate = new Date(`${formatTaipeiDateKey(lastVisibleDate)}T00:00:00Z`);
    const isTimeGrid = viewType.startsWith('timeGrid');
    const isListView = viewType.startsWith('list') || viewType === 'stream';

    while (visibleDate <= lastDate) {
      const date = visibleDate.toISOString().slice(0, 10);
      const governmentDay = governmentDaysByDate.get(date);
      const description = String(governmentDay?.description || '').trim();
      const isNamedHoliday = Boolean(governmentDay?.isHoliday && description);
      const isMakeupWorkday = !governmentDay?.isHoliday && /補行上班|調整上班/.test(description);
      const almanac = getAlmanacInfo(date);

      if (isNamedHoliday) {
        events.push({
          id: `admin-holiday-${date}`,
          title: description,
          start: date,
          allDay: true,
          classNames: ['dgpa-holiday-event'],
          extendedProps: { kind: 'government-holiday', description }
        });
      } else if (isMakeupWorkday) {
        events.push({
          id: `admin-makeup-${date}`,
          title: `${description}（補班）`,
          start: date,
          allDay: true,
          classNames: ['dgpa-makeup-event'],
          extendedProps: { kind: 'government-makeup-workday', description }
        });
      }

      if (isListView && almanac?.solarTerm) {
        events.push({
          id: `admin-solar-term-${date}`,
          title: `節氣 ${almanac.solarTerm}`,
          start: date,
          allDay: true,
          classNames: ['solar-term-event'],
          extendedProps: { kind: 'solar-term', description: almanac.solarTerm }
        });
      }

      const opening = openingHours.get(date, isNamedHoliday);
      if (!opening.closed) {
        events.push({
          id: `admin-opening-hours-${date}`,
          title: isListView ? `${opening.exception ? '加開／調整開放' : '開放'}${opening.note ? ` · ${opening.note}` : ''}` : '',
          start: isTimeGrid || isListView ? `${date}T${opening.start}:00` : date,
          end: isTimeGrid || isListView ? `${date}T${opening.end}:00` : addCalendarDay(date),
          allDay: !isTimeGrid && !isListView,
          display: isListView ? 'auto' : 'background',
          classNames: ['opening-hours-event', opening.exception ? 'opening-exception-event' : ''],
          extendedProps: { kind: 'opening-hours' }
        });
      } else if (isListView || opening.exception) {
        events.push({ id: `admin-closed-${date}`, title: `休館${opening.note ? ` · ${opening.note}` : ''}`, start: date, end: addCalendarDay(date), allDay: true,
          classNames: ['opening-closed-event'], extendedProps: { kind: 'opening-hours' } });
      }

      visibleDate.setUTCDate(visibleDate.getUTCDate() + 1);
    }

    return events;
  }

  function fetchGovernmentCalendarYear(year) {
    if (typeof GovernmentCalendar !== 'undefined') return GovernmentCalendar.fetchYear(year);
    return fetch(`https://raw.githubusercontent.com/ruyut/TaiwanCalendar/master/data/${year}.json`)
      .then(response => {
        if (!response.ok) throw new Error(`Government calendar ${year} unavailable`);
        return response.json();
      });
  }

  function updateGovernmentCalendarStatus(years) {
    if (calendarUI && !years.includes(Number(calendarUI.selected.slice(0, 4)))) return;
    const missing = years.filter(year => governmentCalendarFailures.has(year) && !governmentCalendarData.has(year));
    const status = document.getElementById('calendar-source-status');
    status.hidden = !missing.length;
    status.textContent = missing.length ? `${missing.join('、')} 年政府日曆尚未取得，國定假日可能不完整；營業時段仍會套用已儲存設定。` : '';
  }

  async function loadWeatherForecast() {
    if (weatherForecastLoaded) return;
    weatherForecastLoaded = true;
    weatherRequest?.abort();
    const request = new AbortController();
    weatherRequest = request;
    const timeout = window.setTimeout(() => request.abort(), 15000);
    try {
      const parameters = new URLSearchParams({
        latitude: String(forecastLocation.latitude), longitude: String(forecastLocation.longitude),
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
        timezone: 'Asia/Taipei', forecast_days: '7'
      });
      const response = await fetch(`https://api.open-meteo.com/v1/forecast?${parameters}`, { signal: request.signal });
      if (!response.ok) throw new Error('Weather forecast unavailable');
      const payload = await response.json();
      if (weatherRequest !== request) return;
      payload.daily.time.forEach((date, index) => {
        weatherForecast.set(date, {
          weatherCode: payload.daily.weather_code[index],
          maxTemperature: payload.daily.temperature_2m_max[index],
          minTemperature: payload.daily.temperature_2m_min[index],
          precipitationProbability: payload.daily.precipitation_probability_max[index]
        });
      });
    } catch {
      if (weatherRequest !== request) return;
      weatherForecastFailed = true;
    } finally {
      window.clearTimeout(timeout);
    }
    renderCalendarOutlook();
    calendar?.refetchEvents();
  }

  function setForecastLocation(location) {
    locationSelectionVersion += 1;
    forecastLocation = { ...location };
    weatherRequest?.abort();
    weatherForecast.clear();
    weatherForecastLoaded = false;
    weatherForecastFailed = false;
    locationStatus.textContent = `${location.name} · ${location.latitude.toFixed(3)}, ${location.longitude.toFixed(3)} · 台北時間 UTC+8`;
    document.dispatchEvent(new CustomEvent('calendar-location-change', { detail: forecastLocation }));
    renderCalendarOutlook();
    calendar?.refetchEvents();
    loadWeatherForecast();
  }

  async function searchForecastLocations(event) {
    event.preventDefault();
    const query = document.getElementById('calendar-location-query').value.trim();
    if (!query) return;
    locationSearchRequest?.abort();
    const request = new AbortController();
    locationSearchRequest = request;
    const timeout = window.setTimeout(() => request.abort(), 12000);
    locationStatus.textContent = '搜尋地點中…';
    locationResultsSelect.hidden = true;
    try {
      const parameters = new URLSearchParams({ name: query, count: '8', language: 'zh', format: 'json' });
      const response = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${parameters}`, { signal: request.signal });
      if (!response.ok) throw new Error('Location search unavailable');
      const payload = await response.json();
      if (locationSearchRequest !== request) return;
      locationResults = (payload.results || []).map(result => ({
        name: traditionalizeAlmanacText([...new Set((result.country_code === 'TW'
          ? [result.name, '台灣']
          : [result.name, result.admin1, result.country]).filter(Boolean))].join('・')),
        latitude: result.latitude, longitude: result.longitude
      }));
      locationResultsSelect.replaceChildren(new Option('選擇地點', ''));
      locationResults.forEach((result, index) => locationResultsSelect.add(new Option(result.name, String(index))));
      locationResultsSelect.hidden = !locationResults.length;
      locationStatus.textContent = locationResults.length ? `找到 ${locationResults.length} 個地點。` : '找不到地點，請試城市英文名稱。';
    } catch {
      if (locationSearchRequest === request) locationStatus.textContent = '地點搜尋失敗，請稍後再試。';
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function detectForecastLocation() {
    if (!navigator.geolocation) {
      locationStatus.textContent = '瀏覽器不支援定位，請搜尋地點。';
      return;
    }
    locateButton.disabled = true;
    const selectionVersion = ++locationSelectionVersion;
    locationStatus.textContent = '取得目前位置中…';
    navigator.geolocation.getCurrentPosition(position => {
      locateButton.disabled = false;
      if (selectionVersion !== locationSelectionVersion) return;
      setForecastLocation({ name: '目前位置', latitude: position.coords.latitude, longitude: position.coords.longitude });
    }, error => {
      locateButton.disabled = false;
      if (selectionVersion !== locationSelectionVersion) return;
      locationStatus.textContent = error.code === 1 ? '定位未授權，請搜尋地點或調整瀏覽器權限。' : '無法取得位置，請搜尋地點。';
    }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 });
  }

  function renderCalendarOutlook() {
    if (!calendarOutlook) return;
    document.getElementById('calendar-environment-location-summary').textContent = forecastLocation.name;
    const weatherSummary = document.getElementById('calendar-environment-weather-summary');
    const todayForecast = weatherForecast.get(formatTaipeiDateKey(new Date()));
    weatherSummary.replaceChildren();
    if (todayForecast) {
      weatherSummary.append(createWeatherIcon(todayForecast.weatherCode), document.createTextNode(`${Math.round(todayForecast.minTemperature)}–${Math.round(todayForecast.maxTemperature)}°C`));
      weatherSummary.title = weatherForecastDescription(todayForecast.weatherCode);
    } else {
      weatherSummary.textContent = weatherForecastFailed ? '天氣未連線' : '天氣載入中';
      weatherSummary.removeAttribute('title');
    }
    calendarOutlook.replaceChildren();

    const heading = document.createElement('span');
    heading.className = 'site-content-calendar-outlook-heading';
    heading.textContent = `${forecastLocation.name}・未來 7 日`;
    heading.append(document.createTextNode(' · '));
    const sourceLink = document.createElement('a');
    sourceLink.className = 'site-content-calendar-outlook-source';
    sourceLink.href = 'https://open-meteo.com/';
    sourceLink.target = '_blank';
    sourceLink.rel = 'noopener noreferrer';
    sourceLink.textContent = 'Open-Meteo';
    heading.append(sourceLink);

    const days = document.createElement('div');
    days.className = 'site-content-calendar-outlook-days';
    const details = document.createElement('p');
    details.className = 'site-content-calendar-outlook-details';
    details.hidden = true;
    const firstDay = new Date(`${formatTaipeiDateKey(new Date())}T00:00:00Z`);

    for (let index = 0; index < 7; index += 1) {
      const date = new Date(firstDay);
      date.setUTCDate(date.getUTCDate() + index);
      const dateKey = date.toISOString().slice(0, 10);
      const almanac = getAlmanacInfo(dateKey);
      const forecast = weatherForecast.get(dateKey);
      const weekday = new Intl.DateTimeFormat('zh-TW', { weekday: 'short', timeZone: 'Asia/Taipei' })
        .format(new Date(`${dateKey}T12:00:00+08:00`))
        .replace('週', '');
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'site-content-calendar-outlook-day';

      const dateLabel = document.createElement('span');
      dateLabel.className = 'site-content-calendar-outlook-date';
      dateLabel.textContent = `${Number(dateKey.slice(8))} ${weekday}`;
      item.append(dateLabel);

      if (forecast) {
        const weatherRow = document.createElement('span');
        weatherRow.className = 'site-content-calendar-outlook-weather';
        const icon = createWeatherIcon(forecast.weatherCode);
        icon.setAttribute('aria-hidden', 'true');
        const temperature = document.createElement('span');
        temperature.textContent = `${Math.round(forecast.maxTemperature)}°`;
        weatherRow.append(icon, temperature);
        item.append(weatherRow);
      } else {
        const weatherUnavailable = document.createElement('span');
        weatherUnavailable.className = 'site-content-calendar-outlook-weather unavailable';
        weatherUnavailable.textContent = weatherForecastFailed ? '—' : '…';
        item.append(weatherUnavailable);
      }

      if (almanac) {
        const lunarDate = document.createElement('span');
        lunarDate.className = 'site-content-calendar-outlook-lunar';
        lunarDate.textContent = almanac.lunarDayLabel;
        item.append(lunarDate);
        if (almanac.solarTerm) {
          const term = document.createElement('span');
          term.className = 'site-content-calendar-outlook-term';
          term.textContent = almanac.solarTerm;
          item.append(term);
        }
      }

      item.title = getCalendarDateDetails(dateKey);
      item.setAttribute('aria-label', item.title);
      item.addEventListener('click', () => {
        calendarUI?.goTo(dateKey);
        document.dispatchEvent(new CustomEvent('calendar-date-change', { detail: dateKey }));
        details.textContent = getCalendarDateDetails(dateKey);
        details.hidden = false;
      });
      days.append(item);
    }

    calendarOutlook.append(heading, days, details);
  }

  function createCalendarDayHeader(date) {
    const dateKey = formatTaipeiDateKey(date);
    const almanac = getAlmanacInfo(dateKey);
    const header = document.createElement('span');
    header.className = 'admin-calendar-day-header';

    const solarDate = document.createElement('span');
    solarDate.className = 'admin-calendar-header-solar-date';
    const weekday = new Intl.DateTimeFormat('zh-TW', {
      weekday: 'narrow',
      timeZone: 'Asia/Taipei'
    }).format(date);
    solarDate.textContent = `${weekday}${Number(dateKey.slice(8))}`;
    header.append(solarDate);

    if (almanac) {
      const lunarDate = document.createElement('span');
      lunarDate.className = 'admin-calendar-header-lunar-date';
      lunarDate.textContent = almanac.lunarDayLabel;
      header.append(lunarDate);
      if (almanac.solarTerm) {
        const term = document.createElement('span');
        term.className = 'admin-calendar-solar-term';
        term.textContent = almanac.solarTerm;
        header.append(term);
      }
    }

    const forecast = weatherForecast.get(dateKey);
    if (forecast) {
      const weather = document.createElement('span');
      weather.className = 'admin-calendar-header-weather';
      weather.append(createWeatherIcon(forecast.weatherCode), document.createTextNode(`${Math.round(forecast.minTemperature)}°–${Math.round(forecast.maxTemperature)}°`));
      header.append(weather);
    }

    header.title = getCalendarDateDetails(dateKey);
    header.setAttribute('aria-label', header.title);
    return header;
  }

  function getAlmanacInfo(dateKey) {
    if (almanacCache.has(dateKey)) return almanacCache.get(dateKey);
    if (!window.Solar?.fromYmd) return null;
    const [year, month, day] = dateKey.split('-').map(Number);
    const lunar = window.Solar.fromYmd(year, month, day).getLunar();
    const lunarMonth = traditionalizeAlmanacText(lunar.getMonthInChinese());
    const lunarDay = traditionalizeAlmanacText(lunar.getDayInChinese());
    const solarTerm = traditionalizeSolarTerm(lunar.getJieQi());
    const info = {
      lunarDayLabel: lunar.getDay() === 1 ? `${lunarMonth}月` : lunarDay,
      lunarDateLabel: `${lunarMonth}月${lunarDay}`,
      solarTerm,
      suitable: lunar.getDayYi().filter(item => item !== '无').map(traditionalizeAlmanacText),
      unsuitable: lunar.getDayJi().filter(item => item !== '无').map(traditionalizeAlmanacText)
    };
    almanacCache.set(dateKey, info);
    return info;
  }

  function getCalendarDateDetails(dateKey) {
    const almanac = getAlmanacInfo(dateKey);
    const forecast = weatherForecast.get(dateKey);
    const details = [`國曆 ${dateKey}`];
    const [year, month, day] = dateKey.split('-').map(Number);
    const governmentDay = (governmentCalendarData.get(year) || [])
      .find(item => formatGovernmentDate(item.date) === dateKey);
    const holidayDescription = String(governmentDay?.description || '').trim();
    const isNamedHoliday = Boolean(governmentDay?.isHoliday && holidayDescription);
    const opening = openingHours.get(dateKey, isNamedHoliday);

    if (almanac) {
      details.push(`農曆 ${almanac.lunarDateLabel}`);
      if (almanac.solarTerm) details.push(`節氣 ${almanac.solarTerm}`);
      if (almanac.suitable.length) details.push(`宜 ${almanac.suitable.join('、')}`);
      if (almanac.unsuitable.length) details.push(`忌 ${almanac.unsuitable.join('、')}`);
    }
    if (isNamedHoliday) {
      details.push(holidayDescription);
    }
    details.push(opening.closed ? '休館' : `開放時間 ${opening.start}–${opening.end}`);
    if (opening.note) details.push(opening.note);
    if (forecast) {
      details.push(`${weatherForecastDescription(forecast.weatherCode)}，${Math.round(forecast.minTemperature)}°–${Math.round(forecast.maxTemperature)}°，降雨機率 ${forecast.precipitationProbability ?? '—'}%`);
    } else if (weatherForecastFailed) {
      details.push('天氣預報暫時無法載入');
    }
    return details.join('\n');
  }

  function createWeatherIcon(weatherCode) {
    const iconNames = {
      sunny: 'wb_sunny',
      cloudy: 'cloud',
      partlyCloudy: 'wb_cloudy',
      fog: 'blur_on',
      rain: 'umbrella',
      snow: 'ac_unit',
      thunderstorm: 'flash_on'
    };
    const icon = document.createElement('span');
    icon.className = 'material-icons notranslate';
    icon.setAttribute('translate', 'no');
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = iconNames[weatherForecastKind(weatherCode)];
    return icon;
  }

  function weatherForecastKind(weatherCode) {
    if ([0].includes(weatherCode)) return 'sunny';
    if ([1].includes(weatherCode)) return 'partlyCloudy';
    if ([2].includes(weatherCode)) return 'partlyCloudy';
    if ([3].includes(weatherCode)) return 'cloudy';
    if ([45, 48].includes(weatherCode)) return 'fog';
    if ([71, 73, 75, 77, 85, 86].includes(weatherCode)) return 'snow';
    if ([95, 96, 99].includes(weatherCode)) return 'thunderstorm';
    if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(weatherCode)) return 'rain';
    return 'cloudy';
  }

  function weatherForecastDescription(weatherCode) {
    const descriptions = {
      0: '晴朗', 1: '晴時多雲', 2: '多雲時晴', 3: '陰天', 45: '有霧', 48: '霧凇',
      51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨', 56: '凍毛毛雨', 57: '凍毛毛雨',
      61: '小雨', 63: '中雨', 65: '大雨', 66: '凍雨', 67: '凍雨', 71: '小雪',
      73: '中雪', 75: '大雪', 77: '雪粒', 80: '陣雨', 81: '陣雨', 82: '強陣雨',
      85: '陣雪', 86: '強陣雪', 95: '雷雨', 96: '雷雨伴隨冰雹', 99: '強雷雨伴隨冰雹'
    };
    return descriptions[weatherCode] || '天氣狀況未知';
  }

  function traditionalizeSolarTerm(value) {
    return traditionalizeAlmanacText(value);
  }

  function traditionalizeAlmanacText(value) {
    return almanacTraditionalizer ? almanacTraditionalizer(String(value)) : String(value);
  }

  function updateCalendarButtonLabels() {
    const labels = [
      ['.fc-dayGridMonth-button', '月檢視'],
      ['.fc-timeGridWeek-button', '週檢視'],
      ['.fc-timeGridDay-button', '日檢視'],
      ['.fc-listMonth-button', '列表檢視']
    ];
    labels.forEach(([selector, label]) => {
      const button = calendarElement?.querySelector(selector);
      if (!button) return;
      button.setAttribute('aria-label', label);
      button.title = label;
    });
  }

  function formatGovernmentDate(value) {
    const digits = String(value || '').replaceAll('-', '');
    if (!/^\d{8}$/.test(digits)) return '';
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }

  function formatTaipeiDateKey(value) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(value).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function formatCalendarDate(value) {
    if (!value) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(date).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function addCalendarDay(value) {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day + 1));
    return date.toISOString().slice(0, 10);
  }

  // Batch publish/unpublish/delete (issue #85) over the records
  // table. Same update/delete paths as the row switch and menu, so
  // RLS and audit triggers apply per row; AdminBatch confirms with
  // the count before anything runs.
  function ensureContentBatch() {
    if (contentBatch || !window.AdminBatch) return contentBatch;
    const setPublished = published => ids => supabase.from('site_content')
      .update({
        is_published: published,
        published_at: published ? new Date().toISOString() : null,
        updated_at: new Date().toISOString()
      })
      .in('id', ids);
    contentBatch = window.AdminBatch.create({
      label: '新聞活動批次操作',
      labelOf: id => records.find(record => record.id === id)?.title || '',
      actions: [
        { key: 'publish', label: '批次上架', icon: 'publish', run: setPublished(true) },
        { key: 'unpublish', label: '批次下架', icon: 'unpublished', run: setPublished(false) },
        {
          key: 'delete', label: '批次刪除', icon: 'delete_outline', danger: true,
          run: ids => supabase.from('site_content').delete().in('id', ids)
        }
      ],
      onDone: () => loadRecords()
    });
    document.getElementById('site-content-batch')?.append(contentBatch.element);
    return contentBatch;
  }

  function contentRecordYear(record) {
    const value = record.event_start || record.published_at || record.created_at || '';
    return String(value).slice(0, 4);
  }

  function syncContentFilterOptions() {
    const yearSelect = document.getElementById('site-content-year');
    const categorySelect = document.getElementById('site-content-category-filter');
    if (yearSelect) {
      const current = yearSelect.value;
      const years = [...new Set(records.map(contentRecordYear).filter(year => /^\d{4}$/.test(year)))]
        .sort().reverse();
      yearSelect.replaceChildren(new Option('全部年份', ''),
        ...years.map(year => new Option(`${year} 年`, year)));
      yearSelect.value = years.includes(current) ? current : '';
    }
    if (categorySelect) {
      const current = categorySelect.value;
      const categories = [...new Set(records.map(record => record.category).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, 'zh-TW'));
      categorySelect.replaceChildren(new Option('全部分類', ''),
        ...categories.map(category => new Option(category, category)));
      categorySelect.value = categories.includes(current) ? current : '';
    }
  }

  function renderRecords() {
    const filter = filterSelect.value;
    syncContentFilterOptions();
    const keyword = (document.getElementById('site-content-search')?.value || '')
      .trim().toLowerCase();
    const year = document.getElementById('site-content-year')?.value || '';
    const category = document.getElementById('site-content-category-filter')?.value || '';
    const status = document.getElementById('site-content-status-filter')?.value || '';
    const visibleRecords = records.filter(record =>
      (filter === 'all' || record.content_type === filter)
      && (!keyword || [record.title, record.summary, record.category, record.location]
        .filter(Boolean).join(' ').toLowerCase().includes(keyword))
      && (!year || contentRecordYear(record) === year)
      && (!category || record.category === category)
      && (!status || (status === 'published') === Boolean(record.is_published)));
    // 批次選取保留跨頁（prune 到篩選後全部，不只本頁）。
    ensureContentBatch()?.prune(visibleRecords.map(record => record.id));
    const totalPages = Math.max(1, Math.ceil(visibleRecords.length / CONTENT_PAGE_SIZE));
    contentPage = Math.min(Math.max(1, contentPage), totalPages);
    const pageRecords = visibleRecords.slice(
      (contentPage - 1) * CONTENT_PAGE_SIZE, contentPage * CONTENT_PAGE_SIZE);
    const pageStatus = document.getElementById('site-content-page-status');
    if (pageStatus) pageStatus.textContent = `第 ${contentPage} / ${totalPages} 頁`;
    const prevButton = document.getElementById('site-content-prev-page');
    const nextButton = document.getElementById('site-content-next-page');
    if (prevButton) prevButton.disabled = contentPage <= 1;
    if (nextButton) nextButton.disabled = contentPage >= totalPages;
    contentList.replaceChildren();
    emptyState.hidden = visibleRecords.length > 0;
    document.getElementById('site-content-count').textContent = `${visibleRecords.length} 筆內容`;
    if (!visibleRecords.length) {
      const hasListFilters = Boolean(keyword || year || category || status);
      emptyState.replaceChildren(window.AdminUI.emptyState(hasListFilters ? {
        message: '沒有符合搜尋或篩選條件的內容。',
        hint: '可放寬關鍵字，或清除年份／分類／狀態篩選再試。',
        actionLabel: '清除篩選',
        onAction: () => {
          ['site-content-search', 'site-content-year',
            'site-content-category-filter', 'site-content-status-filter']
            .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
          contentPage = 1;
          renderRecords();
        }
      } : {
        message: filter === 'all' ? '目前尚無新聞或活動。' : `目前沒有${filter === 'event' ? '活動' : '新聞'}。`,
        hint: '新增後可先存草稿，確認內容再上架。',
        actionLabel: filter === 'event' ? '新增活動' : '新增新聞',
        onAction: () => openContentForm('', filter === 'event' ? 'event' : 'news'),
        secondaryLabel: filter === 'all' ? '新增活動' : '',
        onSecondary: () => openContentForm('', 'event')
      }));
    }

    pageRecords.forEach(record => {
      const item = document.createElement('tr');
      item.className = 'site-content-item';

      const checkCell = document.createElement('td');
      checkCell.className = 'site-content-item-check';
      if (contentBatch) checkCell.append(contentBatch.checkbox(record.id, `「${record.title}」`));
      item.append(checkCell);

      const dateCell = document.createElement('td');
      dateCell.className = 'site-content-item-date';
      dateCell.textContent = record.content_type === 'event'
        ? formatRecordDates(record)
        : formatTimestamp(record.published_at || record.created_at);
      const information = document.createElement('td');
      information.className = 'site-content-item-info';
      const heading = document.createElement('h3');
      heading.textContent = record.title;
      const metadata = document.createElement('p');
      metadata.className = 'admin-muted';
      const typeLabel = record.content_type === 'event' ? '活動' : '新聞';
      metadata.textContent = [typeLabel, record.category, shortenLocation(record.location)]
        .filter(Boolean)
        .join(' · ');
      const summary = document.createElement('p');
      summary.className = 'site-content-item-summary';
      summary.textContent = record.summary;
      information.append(heading, metadata, summary);

      const state = document.createElement('td');
      state.className = 'site-content-item-state';
      const publishSwitch = createActionButton('toggle', record.id, `${record.is_published ? '下架' : '上架'}「${record.title}」`);
      publishSwitch.className = 'content-publish-switch';
      publishSwitch.setAttribute('role', 'switch');
      publishSwitch.setAttribute('aria-checked', String(record.is_published));
      const track = document.createElement('span');
      track.className = 'content-switch-track';
      track.setAttribute('aria-hidden', 'true');
      publishSwitch.replaceChildren(track, document.createTextNode(record.is_published ? '已上架' : '草稿'));
      state.append(publishSwitch);

      const actions = document.createElement('td');
      actions.className = 'site-content-item-actions';
      actions.append(createActionButton('edit', record.id, `編輯「${record.title}」`));
      const menu = document.createElement('details');
      menu.className = 'content-action-menu';
      const menuButton = document.createElement('summary');
      menuButton.title = `更多操作：${record.title}`;
      menuButton.setAttribute('aria-label', menuButton.title);
      const menuIcon = document.createElement('span');
      menuIcon.className = 'material-icons notranslate';
      menuIcon.setAttribute('translate', 'no');
      menuIcon.setAttribute('aria-hidden', 'true');
      menuIcon.textContent = 'more_vert';
      menuButton.append(menuIcon);
      const deleteButton = createActionButton('delete', record.id, '刪除');
      deleteButton.classList.remove('icon-only');
      deleteButton.classList.add('content-delete-button');
      deleteButton.append(document.createTextNode('刪除'));
      const versionsButton = createActionButton('versions', record.id, '版本歷史');
      versionsButton.classList.remove('icon-only');
      versionsButton.append(document.createTextNode('版本歷史'));
      menu.append(menuButton, versionsButton, deleteButton);
      actions.append(menu);
      item.append(dateCell, information, state, actions);
      window.AdminUI.labelCells(item, [null, '日期', '內容', '發布狀態']);
      contentList.append(item);
    });
  }

  function shortenLocation(value) {
    if (!value) return '';
    return value.split('、').map(part => part.trim()).filter(part => part && part !== 'Taiwan' && part !== '台灣省').join('、');
  }

  function createActionButton(action, id, label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'admin-button secondary icon-only';
    button.dataset.contentAction = action;
    button.dataset.contentId = id;
    button.title = label;
    button.setAttribute('aria-label', label);
    const icon = document.createElement('span');
    icon.className = 'material-icons notranslate';
    icon.setAttribute('translate', 'no');
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = { edit: 'edit', toggle: 'publish', delete: 'delete_outline', versions: 'history' }[action];
    button.append(icon);
    return button;
  }

  async function handleRecordAction(event) {
    const button = event.target.closest('[data-content-action]');
    if (!button) return;
    const record = records.find(item => item.id === button.dataset.contentId);
    if (!record) return;

    if (button.dataset.contentAction === 'versions') {
      button.closest('.content-action-menu')?.removeAttribute('open');
      window.AdminContentVersions?.open(record, loadRecords);
    } else if (button.dataset.contentAction === 'edit') {
      editRecord(record);
    } else {
      button.disabled = true;
      button.closest('.content-action-menu')?.removeAttribute('open');
      try {
        if (button.dataset.contentAction === 'toggle') await togglePublished(record);
        else if (button.dataset.contentAction === 'delete') await deleteRecord(record);
      } catch (error) {
        showStatus(contentStatus, contentErrorMessage(error), true);
      } finally {
        button.disabled = false;
      }
    }
  }

  // 編輯前單筆撈完整欄位（body／url／discussion_urls 等列表未載入者）；
  // 場次編輯另撈該場次覆寫的完整 fields。撈不到就不開編輯器，
  // 避免以空 body 儲存洗掉內文（issue #109）。
  async function editRecord(record) {
    const seriesId = record.occurrence_date ? record.series_id : record.id;
    const seriesRecord = records.find(item => item.id === seriesId) || record;
    let full = seriesRecord;
    if (!seriesRecord._detailLoaded) {
      showStatus(contentStatus, '內容載入中。');
      const { data, error } = await supabase.from('site_content')
        .select('id, content_type, title, category, summary, body, body_format, url, discussion_urls, location, event_start, event_end, is_published, published_at, created_at, updated_at, is_all_day, event_start_at, event_end_at, location_latitude, location_longitude, recurrence_frequency, recurrence_weekdays, recurrence_ordinal, recurrence_weekday, recurrence_until, show_on_screening_map')
        .eq('id', seriesId).maybeSingle();
      if (error || !data) {
        showStatus(contentStatus, '無法載入內容，請稍後重試。', true);
        return;
      }
      data.occurrence_overrides = seriesRecord.occurrence_overrides;
      data._detailLoaded = true;
      const index = records.findIndex(item => item.id === seriesId);
      if (index >= 0) records[index] = data;
      full = data;
      contentStatus.hidden = true;
    }
    if (record.occurrence_date) {
      const { data: override, error } = await supabase.from('site_content_occurrences')
        .select('series_id, occurrence_date, is_cancelled, fields')
        .eq('series_id', seriesId).eq('occurrence_date', record.occurrence_date).maybeSingle();
      if (error) {
        showStatus(contentStatus, '無法載入場次內容，請稍後重試。', true);
        return;
      }
      record = model.instanceRecord(full, record.occurrence_date, override || undefined);
    } else {
      record = full;
    }
    contentForm.reset();
    const series = record.occurrence_date ? records.find(item => item.id === record.series_id) : null;
    editingOccurrence = series ? { series, date: record.occurrence_date, instance: record } : null;
    contentId.value = series ? series.id : record.id;
    contentType.value = record.content_type;
    categoryInput.value = record.category || '';
    titleInput.value = record.title;
    summaryInput.value = record.summary || '';
    bodyInput.value = record.body || '';
    bodyEditor?.setFormat(record.body_format || 'text');
    eventStartInput.value = record.event_start || '';
    eventEndInput.value = record.event_end || '';
    allDayInput.checked = record.is_all_day !== false;
    startTimeInput.value = record.event_start_at ? model.localDateTime(record.event_start_at).slice(11, 16) : '14:00';
    endTimeInput.value = record.event_end_at ? model.localDateTime(record.event_end_at).slice(11, 16) : '16:00';
    repeatSelect.value = !series && model.isRecurring(record) ? record.recurrence_frequency : 'none';
    repeatWeekly.querySelectorAll('input').forEach(input => {
      input.checked = (record.recurrence_weekdays || []).map(Number).includes(Number(input.value));
    });
    repeatOrdinal.value = String(record.recurrence_ordinal || 1);
    repeatUntil.value = record.recurrence_until || '';
    locationInput.value = record.location || '';
    urlInput.value = record.url || '';
    discussionInput.value = (record.discussion_urls || []).join('\n');
    publishedInput.checked = series ? series.is_published : record.is_published;
    screeningMapInput.checked = Boolean(record.show_on_screening_map);
    eventPlace.load(record);
    updateEventFields();
    formStatus.hidden = true;
    showContentEditor();
  }

  function updateEventFields() {
    updateEditorTitle();
    const isEvent = contentType.value === 'event';
    contentType.disabled = Boolean(editingOccurrence);
    eventFields.hidden = !isEvent;
    eventStartInput.required = isEvent;
    eventFields.querySelectorAll('input,select,button').forEach(input => { input.disabled = !isEvent; });
    eventEndInput.required = isEvent && !allDayInput.checked;
    contentForm.querySelector('label[for="site-content-event-end"]').textContent = allDayInput.checked ? '活動結束日期（含當日，可留空）' : '活動結束日期';
    contentForm.querySelectorAll('[data-event-time]').forEach(element => { element.hidden = !isEvent || allDayInput.checked; });
    startTimeInput.required = isEvent && !allDayInput.checked;
    endTimeInput.required = isEvent && !allDayInput.checked;
    startTimeInput.disabled = !isEvent || allDayInput.checked;
    endTimeInput.disabled = !isEvent || allDayInput.checked;
    contentForm.querySelectorAll('[data-series-only]').forEach(element => { element.hidden = Boolean(editingOccurrence); });
    scopeFieldset.hidden = !editingOccurrence;
    cancelOccurrenceButton.hidden = !editingOccurrence;
    const draftButton = document.getElementById('save-site-content-draft');
    if (draftButton) draftButton.hidden = Boolean(editingOccurrence);
    const publishLabel = saveButton.lastChild;
    if (publishLabel) publishLabel.textContent = editingOccurrence ? ' 儲存場次變更' : ' 儲存並上架';
    if (editingOccurrence) {
      cancelOccurrenceButton.querySelector('[data-label]').textContent = editingOccurrence.instance.is_cancelled ? '恢復此場次' : '取消此場次';
    }
    const repeats = isEvent && !editingOccurrence && repeatSelect.value !== 'none';
    repeatSelect.disabled = !isEvent || Boolean(editingOccurrence);
    repeatWeekly.hidden = !(repeats && repeatSelect.value === 'weekly');
    contentForm.querySelectorAll('[data-repeat-monthly]').forEach(element => { element.hidden = !(repeats && repeatSelect.value === 'monthly'); });
    contentForm.querySelectorAll('[data-repeat-until]').forEach(element => { element.hidden = !repeats; });
    repeatWeekly.querySelectorAll('input').forEach(input => { input.disabled = repeatWeekly.hidden; });
    repeatOrdinal.disabled = !repeats || repeatSelect.value !== 'monthly';
    repeatUntil.disabled = !repeats;
    updateScreeningMapHint();
    if (isEvent && contentEditor.open) window.requestAnimationFrame(() => eventPlace.show());
  }

  // Summary is optional: derive it from the body opening so lists and
  // shares still have text without an extra required field.
  function autoSummary() {
    const text = bodyInput.value
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[#>*_`~-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return (text || titleInput.value.trim()).slice(0, 160);
  }

  async function saveRecord(event) {
    event.preventDefault();
    if (saveButton.disabled) return;
    if (!contentForm.reportValidity()) return;

    const existing = records.find(record => record.id === contentId.value);
    const isEvent = contentType.value === 'event';
    if (isEvent && eventEndInput.value && eventEndInput.value < eventStartInput.value) {
      showStatus(formStatus, '活動結束日期不可早於開始日期。', true);
      eventEndInput.focus();
      return;
    }

    let url;
    try {
      url = normalizeUrl(urlInput.value);
    } catch {
      showStatus(formStatus, '連結請使用 http(s) 網址或以 / 開頭的站內路徑。', true);
      urlInput.focus();
      return;
    }

    let timePayload = { event_start_at: null, event_end_at: null };
    let coordinates = { location_latitude: null, location_longitude: null };
    try {
      if (isEvent && !allDayInput.checked) timePayload = model.timedPayload(eventStartInput.value, startTimeInput.value, eventEndInput.value, endTimeInput.value);
      if (isEvent) coordinates = eventPlace.read();
    } catch (error) {
      showStatus(formStatus, error.message, true);
      return;
    }
    let recurrence;
    try {
      recurrence = readRecurrence(isEvent);
    } catch (error) {
      showStatus(formStatus, error.message, true);
      return;
    }
    const submitterId = event.submitter?.id;
    const isPublished = editingOccurrence ? publishedInput.checked
      : submitterId === 'save-site-content-draft' ? false
      : submitterId === 'save-site-content-publish' ? true : publishedInput.checked;
    publishedInput.checked = isPublished;
    const payload = {
      content_type: contentType.value,
      category: categoryInput.value.trim(),
      title: titleInput.value.trim(),
      summary: summaryInput.value.trim() || autoSummary(),
      body: bodyInput.value.trim(),
      body_format: bodyEditor ? bodyEditor.getFormat() : 'text',
      url,
      discussion_urls: window.RichContentModel.parseDiscussionUrls(discussionInput.value),
      event_start: isEvent ? eventStartInput.value : null,
      event_end: isEvent ? eventEndInput.value || null : null,
      is_all_day: !isEvent || allDayInput.checked,
      ...timePayload,
      ...coordinates,
      ...recurrence,
      location: isEvent ? locationInput.value.trim() : '',
      show_on_screening_map: isEvent && screeningMapInput.checked,
      is_published: isPublished,
      published_at: isPublished ? existing?.published_at || new Date().toISOString() : null,
      updated_at: new Date().toISOString()
    };

    if (editingOccurrence) {
      await saveOccurrence(payload);
      return;
    }

    saveButton.disabled = true;
    document.getElementById('save-site-content-draft').disabled = true;
    showStatus(formStatus, '儲存中。');
    try {
      const result = existing
        ? await supabase.from('site_content').update(payload).eq('id', existing.id)
        : await supabase.from('site_content').insert({ ...payload, created_by: activeUserId });
      if (result.error) throw result.error;
      closeContentEditor(true);
      await loadRecords();
    } catch (error) {
      showStatus(formStatus, contentErrorMessage(error), true);
    } finally {
      saveButton.disabled = false;
      document.getElementById('save-site-content-draft').disabled = false;
    }
  }

  function readRecurrence(isEvent) {
    const none = { recurrence_frequency: null, recurrence_weekdays: [], recurrence_ordinal: null, recurrence_weekday: null, recurrence_until: null };
    if (!isEvent || repeatSelect.value === 'none') return none;
    const startWeekday = new Date(`${eventStartInput.value}T00:00:00Z`).getUTCDay();
    const until = repeatUntil.value || null;
    if (until && until < eventStartInput.value) throw new Error('重複截止日不可早於活動開始日期。');
    if (repeatSelect.value === 'weekly') {
      const weekdays = [...repeatWeekly.querySelectorAll('input:checked')].map(input => Number(input.value));
      if (!weekdays.length) throw new Error('請至少選擇一個重複的星期。');
      if (!weekdays.includes(startWeekday)) throw new Error('活動開始日期的星期必須包含在重複的星期中。');
      return { ...none, recurrence_frequency: 'weekly', recurrence_weekdays: weekdays, recurrence_until: until };
    }
    const ordinal = Number(repeatOrdinal.value);
    const probe = { recurrence_frequency: 'monthly', recurrence_ordinal: ordinal, recurrence_weekday: startWeekday };
    if (!matchesMonthlyStart(probe, eventStartInput.value)) {
      throw new Error('活動開始日期必須是所選的每月第幾個星期。');
    }
    return { ...none, recurrence_frequency: 'monthly', recurrence_ordinal: ordinal, recurrence_weekday: startWeekday, recurrence_until: until };
  }

  function matchesMonthlyStart(rule, date) {
    const day = Number(date.slice(8, 10));
    const monthEnd = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
    return rule.recurrence_ordinal === -1 ? day + 7 > monthEnd : Math.floor((day - 1) / 7) + 1 === rule.recurrence_ordinal;
  }

  function overrideChanges(payload, instance) {
    const changes = {};
    model.OVERRIDE_KEYS.forEach(key => {
      if (JSON.stringify(payload[key] ?? null) !== JSON.stringify(instance[key] ?? null)) changes[key] = payload[key] ?? null;
    });
    const timeKeys = ['is_all_day', 'event_start', 'event_end', 'event_start_at', 'event_end_at'];
    if (timeKeys.some(key => key in changes)) timeKeys.forEach(key => { changes[key] = payload[key] ?? null; });
    return changes;
  }

  async function writeOccurrence(series, date, isCancelled, fields) {
    const query = supabase.from('site_content_occurrences');
    const result = !isCancelled && !Object.keys(fields).length
      ? await query.delete().eq('series_id', series.id).eq('occurrence_date', date)
      : await query.upsert({ series_id: series.id, occurrence_date: date, is_cancelled: isCancelled, fields, updated_at: new Date().toISOString() },
        { onConflict: 'series_id,occurrence_date' });
    if (result.error) throw result.error;
  }

  async function saveOccurrence(payload) {
    const { series, date, instance } = editingOccurrence;
    const scope = contentForm.querySelector('input[name="site-content-scope"]:checked').value;
    saveButton.disabled = true;
    document.getElementById('save-site-content-draft').disabled = true;
    showStatus(formStatus, '儲存中。');
    try {
      if (scope === 'following') {
        if (eventStartInput.value !== date) throw new Error('「此場次及之後」不能變更日期；若要改期，請選擇「僅此場次」。');
        const changes = Object.fromEntries(model.OVERRIDE_KEYS.map(key => [key, payload[key] ?? null]));
        if (date === series.event_start) {
          const { error } = await supabase.from('site_content').update({ ...changes, updated_at: new Date().toISOString() }).eq('id', series.id);
          if (error) throw error;
          await writeOccurrence(series, date, false, {});
        } else {
          const { error } = await supabase.rpc('split_event_series', { p_series_id: series.id, p_from: date, p_changes: changes });
          if (error) throw error;
        }
      } else {
        const existing = series.occurrence_overrides.find(item => item.occurrence_date === date);
        const changes = overrideChanges(payload, instance);
        await writeOccurrence(series, date, instance.is_cancelled, { ...(existing?.fields || {}), ...changes });
      }
      closeContentEditor(true);
      await loadRecords();
    } catch (error) {
      showStatus(formStatus, contentErrorMessage(error), true);
    } finally {
      saveButton.disabled = false;
      document.getElementById('save-site-content-draft').disabled = false;
    }
  }

  cancelOccurrenceButton.addEventListener('click', async () => {
    if (!editingOccurrence || saveButton.disabled) return;
    const { series, date, instance } = editingOccurrence;
    const cancel = !instance.is_cancelled;
    if (cancel && !await window.AdminUI.confirmDialog({ title: '取消這一場活動', message: `確定取消 ${date} 這一場「${instance.title}」？行事曆上會標示為已取消。`, confirmLabel: '確定取消' })) return;
    saveButton.disabled = true;
    try {
      const existing = series.occurrence_overrides.find(item => item.occurrence_date === date);
      await writeOccurrence(series, date, cancel, existing?.fields || {});
      closeContentEditor(true);
      await loadRecords();
    } catch (error) {
      showStatus(formStatus, contentErrorMessage(error), true);
    } finally {
      saveButton.disabled = false;
      document.getElementById('save-site-content-draft').disabled = false;
    }
  });

  async function togglePublished(record) {
    const isPublished = !record.is_published;
    const { error } = await supabase
      .from('site_content')
      .update({
        is_published: isPublished,
        published_at: isPublished ? new Date().toISOString() : null,
        updated_at: new Date().toISOString()
      })
      .eq('id', record.id);
    if (error) {
      showStatus(contentStatus, contentErrorMessage(error), true);
      return;
    }
    await loadRecords();
  }

  async function deleteRecord(record) {
    if (!await window.AdminUI.confirmDialog({ title: '刪除內容', message: `確定刪除「${record.title}」？刪除後無法復原。`, confirmLabel: '確定刪除' })) return;
    const { error } = await supabase.from('site_content').delete().eq('id', record.id);
    if (error) {
      showStatus(contentStatus, contentErrorMessage(error), true);
      return;
    }
    await loadRecords();
  }

  function normalizeUrl(value) {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
    const parsed = new URL(trimmed);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Invalid URL protocol');
    return parsed.href;
  }

  function formatEventDates(start, end) {
    if (!start) return '';
    const startLabel = formatDateOnly(start);
    return end && end !== start ? `${startLabel} 至 ${formatDateOnly(end)}` : startLabel;
  }

  function formatRecordDates(record) {
    const label = model.recurrenceLabel(record);
    return label ? `${formatSingleRecordDates(record)}・${label}` : formatSingleRecordDates(record);
  }

  function formatSingleRecordDates(record) {
    if (record.is_all_day !== false || !record.event_start_at || !record.event_end_at) return `${formatEventDates(record.event_start, record.event_end)}（整天）`;
    const formatter = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return `${formatter.format(new Date(record.event_start_at))}–${formatter.format(new Date(record.event_end_at))}`;
  }

  function formatDateOnly(value) {
    const [year, month, day] = value.split('-').map(Number);
    return new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium' })
      .format(new Date(year, month - 1, day));
  }

  function formatTimestamp(value) {
    if (!value) return '';
    return new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium' }).format(new Date(value));
  }

  function contentErrorMessage(error) {
    if (['PGRST204', '42703'].includes(error?.code)) return '活動時間與地圖座標功能尚未啟用，請聯絡管理員確認系統已更新。';
    return error?.code === '42501'
      ? '此帳號沒有內容管理權限。'
      : '儲存失敗，請稍後再試；若持續失敗，請聯絡管理員確認系統已更新。';
  }

  function showStatus(element, message, isError = false) {
    element.textContent = message;
    element.classList.toggle('error', isError);
    element.hidden = false;
  }
});