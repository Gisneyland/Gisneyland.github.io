// Public screening map (issue #64): Leaflet rendering + data loading for
// /screening/. Pure merge/countdown logic lives in screening-map-model.js;
// opening settings, outreach slots and published activities reuse the
// loaders in content.js (same sources as the activity page).
(function () {
  const mapElement = document.getElementById('screening-map');
  const listElement = document.getElementById('screening-place-list');
  const statusElement = document.getElementById('screening-map-status');
  if (!mapElement || !listElement || !statusElement || !window.ScreeningMapModel) return;

  const model = window.ScreeningMapModel;
  const center = {
    name: mapElement.dataset.centerName || '風城部屋',
    latitude: Number(mapElement.dataset.centerLatitude),
    longitude: Number(mapElement.dataset.centerLongitude)
  };

  let data = null;
  let failures = [];
  let map = null;
  let markerLayer = null;
  let fitted = false;
  let markerSignature = '';
  // Leaflet and its tiles load only when the map nears the viewport
  // (#109 工作包4); the place list renders regardless.
  let mapNearViewport = typeof IntersectionObserver === 'undefined';
  let leafletLoading = false;
  let latestEntries = null;

  function entryContent(entry) {
    const box = document.createElement('div');
    box.className = 'screening-place-content';
    const name = document.createElement('h3');
    name.textContent = entry.name;
    box.append(name);
    if (entry.title) {
      const title = document.createElement('p');
      title.className = 'screening-place-title';
      title.textContent = entry.title;
      box.append(title);
    }
    if (entry.dateLabel) {
      const date = document.createElement('p');
      date.className = 'screening-place-date';
      date.textContent = entry.dateLabel;
      box.append(date);
    }
    if (entry.statusLabel) {
      const status = document.createElement('p');
      status.className = 'screening-place-status';
      status.textContent = entry.statusLabel;
      box.append(status);
    }
    if (entry.countdownLabel) {
      const chip = document.createElement('span');
      chip.className = `screening-place-countdown is-${entry.state}`;
      chip.textContent = entry.countdownLabel;
      box.append(chip);
    }
    if (entry.note) {
      const note = document.createElement('p');
      note.className = 'screening-place-note';
      note.textContent = entry.note;
      box.append(note);
    }
    const nav = document.createElement('a');
    nav.className = 'screening-place-nav';
    nav.href = model.navigationUrl(entry.latitude, entry.longitude);
    nav.target = '_blank';
    nav.rel = 'noopener noreferrer';
    nav.textContent = '導航前往';
    nav.setAttribute('aria-label', `導航前往${entry.name}（開啟地圖服務）`);
    box.append(nav);
    return box;
  }

  function renderList(entries) {
    listElement.replaceChildren();
    entries.forEach(entry => {
      const card = document.createElement('article');
      card.className = `screening-place-card is-${entry.kind} is-${entry.state}`;
      card.append(entryContent(entry));
      listElement.append(card);
    });
  }

  function renderMap(entries) {
    if (!window.L) {
      mapElement.classList.add('is-unavailable');
      mapElement.textContent = '地圖暫時無法載入，以下清單仍可查看地點與導航。';
      return;
    }
    if (!map) {
      mapElement.classList.remove('is-unavailable');
      mapElement.textContent = '';
      map = window.L.map(mapElement, { scrollWheelZoom: false })
        .setView([center.latitude, center.longitude], 13);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }).addTo(map);
      markerLayer = window.L.layerGroup().addTo(map);
    }
    // Rebuild markers only when places/sessions change, so the per-minute
    // countdown refresh does not close a popup the visitor is reading.
    const signature = entries.map(entry => `${entry.id}|${entry.state}|${entry.startAt}|${entry.endAt}`).join(';');
    if (signature !== markerSignature) {
      markerSignature = signature;
      markerLayer.clearLayers();
      entries.forEach(entry => {
        window.L.marker([entry.latitude, entry.longitude], { title: entry.name })
          .bindPopup(entryContent(entry))
          .addTo(markerLayer);
      });
    }
    if (!fitted && entries.length) {
      fitted = true;
      if (entries.length > 1) {
        map.fitBounds(entries.map(entry => [entry.latitude, entry.longitude]), { padding: [32, 32] });
      } else {
        map.setView([entries[0].latitude, entries[0].longitude], 14);
      }
    }
  }

  function renderStatus(entries) {
    statusElement.replaceChildren();
    const message = document.createElement('span');
    if (failures.length) {
      message.textContent = `部分資料暫時無法載入（${failures.join('、')}），以下為目前可顯示的地點。`;
      statusElement.append(message);
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'screening-map-retry';
      retry.textContent = '重新載入';
      retry.addEventListener('click', () => {
        statusElement.textContent = '篩檢地點載入中。';
        load();
      });
      statusElement.append(retry);
    } else {
      message.textContent = entries.length > 1
        ? `目前顯示 ${entries.length} 個篩檢地點，依下一場時間排序。`
        : '目前顯示風城部屋；有外展或活動場次時會一併顯示。';
      statusElement.append(message);
    }
  }

  function render() {
    if (!data) return;
    const entries = model.collectPlaces({
      center,
      settings: data.settings,
      holidays: data.holidays,
      slots: data.slots,
      records: data.records,
      now: Date.now(),
      calendar: window.SiteCalendarModel
    });
    latestEntries = entries;
    renderList(entries);
    renderStatus(entries);
    if (mapNearViewport) ensureMap();
  }

  function ensureMap() {
    if (!latestEntries) return;
    if (window.L) {
      renderMap(latestEntries);
      return;
    }
    if (leafletLoading || !window.LazyLibs) {
      if (!window.LazyLibs) renderMap(latestEntries);
      return;
    }
    leafletLoading = true;
    window.LazyLibs.ensure('leaflet').then(() => {
      leafletLoading = false;
      if (latestEntries) renderMap(latestEntries);
    }).catch(error => {
      // The list below stays usable; the next minute tick (or reload)
      // retries, since LazyLibs evicts failed loads.
      leafletLoading = false;
      console.warn('篩檢地圖元件載入失敗。', error);
      if (latestEntries) renderMap(latestEntries);
    });
  }

  async function fetchHolidays() {
    const year = Number(model.dateKey(Date.now()).slice(0, 4));
    const results = await Promise.allSettled([
      fetchGovernmentCalendarYear(year),
      fetchGovernmentCalendarYear(year + 1)
    ]);
    const holidays = new Set();
    results.forEach(result => {
      if (result.status !== 'fulfilled') return;
      result.value.forEach(day => {
        if (day?.isHoliday && String(day.description || '').trim()) {
          holidays.add(formatGovernmentDate(day.date));
        }
      });
    });
    if (results.every(result => result.status === 'rejected')) throw new Error('holidays unavailable');
    return holidays;
  }

  async function load() {
    // Only staff-flagged activities, inside the map's lookahead window,
    // filtered in the DB instead of shipping every published event.
    const today = model.dateKey(Date.now());
    const results = await Promise.allSettled([
      fetchOpeningSettings(),
      fetchOutreachSlots(),
      fetchPublishedContent('event', {
        screeningMapOnly: true,
        window: { start: today, end: addIsoDays(today, 371) },
        occurrenceUntil: window.SiteCalendarModel?.announcementLimit(new Date())
      }),
      fetchHolidays()
    ]);
    failures = [];
    // A failed opening-settings load must not fall back to guessed hours:
    // settings stays null and the center card says to check announcements.
    if (results[0].status === 'rejected') failures.push('營業時間');
    if (results[1].status === 'rejected') failures.push('外展場次');
    if (results[2].status === 'rejected') failures.push('活動場次');
    if (results[3].status === 'rejected') failures.push('國定假日');
    data = {
      settings: results[0].status === 'fulfilled' ? results[0].value : null,
      slots: results[1].status === 'fulfilled' ? results[1].value : [],
      records: results[2].status === 'fulfilled' ? results[2].value : [],
      holidays: results[3].status === 'fulfilled' ? results[3].value : new Set()
    };
    if (failures.length) console.warn('篩檢地圖部分資料載入失敗。', failures);
    render();
  }

  document.addEventListener('DOMContentLoaded', () => {
    load();
    if (!mapNearViewport) {
      const observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        mapNearViewport = true;
        observer.disconnect();
        ensureMap();
      }, { rootMargin: '400px 0px' });
      observer.observe(mapElement);
    }
    // Countdowns are minute-granular; refresh labels without refetching,
    // but never rebuild the DOM for a hidden tab. Returning to the tab
    // renders immediately so labels are never a minute stale.
    setInterval(() => {
      if (!document.hidden) render();
    }, 60000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) render();
    });
  });
})();
