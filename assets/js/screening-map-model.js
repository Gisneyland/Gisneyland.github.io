(function (root, factory) {
  const model = factory();
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.ScreeningMapModel = model;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  // Pure logic for the public screening map (issue #64): merge the center
  // (opening-hours driven), outreach slots and staff-flagged activities
  // into one sorted place list with countdown labels. DOM, Leaflet and
  // fetching live in screening-map.js; opening-hours and recurrence rules
  // stay in calendar-model.js and are passed in as `calendar`.
  // All wall-clock times are Asia/Taipei (UTC+8, no DST).

  const taipeiFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });

  function taipeiParts(value) {
    return Object.fromEntries(taipeiFormatter.formatToParts(new Date(value)).map(part => [part.type, part.value]));
  }

  function dateKey(value) {
    const parts = taipeiParts(value);
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function addDays(date, amount) {
    const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + amount);
    return day.toISOString().slice(0, 10);
  }

  function dayDifference(from, to) {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
  }

  // 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM' Taipei wall time -> epoch ms.
  function taipeiTime(value) {
    const text = String(value || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return Date.parse(`${text}T00:00:00+08:00`);
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text)) {
      return Date.parse(`${text.length === 16 ? `${text}:00` : text}+08:00`);
    }
    return NaN;
  }

  function validCoordinates(latitude, longitude) {
    const missing = value => value === null || value === undefined
      || (typeof value === 'string' && value.trim() === '');
    if (missing(latitude) || missing(longitude)) return false;
    const lat = Number(latitude);
    const lon = Number(longitude);
    return Number.isFinite(lat) && Number.isFinite(lon)
      && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
      && !(lat === 0 && lon === 0);
  }

  function navigationUrl(latitude, longitude) {
    return `https://www.google.com/maps/dir/?api=1&destination=${Number(latitude)},${Number(longitude)}`;
  }

  function timeLabel(value) {
    const parts = taipeiParts(value);
    return `${parts.hour}:${parts.minute}`;
  }

  function dateLabel(value) {
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei', month: 'long', day: 'numeric', weekday: 'short'
    }).format(new Date(value));
  }

  function relativeDayLabel(date, now) {
    const diff = dayDifference(dateKey(now), date);
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    return dateLabel(taipeiTime(date));
  }

  // Countdown text only; never seconds. In-progress sessions say when
  // they end instead of counting down to a start that already passed.
  function countdownLabel(startAt, endAt, now, allDay = false) {
    if (!Number.isFinite(startAt)) return '';
    if (now >= startAt && Number.isFinite(endAt) && now < endAt) {
      return allDay ? '進行中' : `進行中，至 ${timeLabel(endAt)}`;
    }
    if (allDay) {
      const days = dayDifference(dateKey(now), dateKey(startAt));
      if (days <= 0) return '今天';
      if (days === 1) return '明天';
      return `還有 ${days} 天`;
    }
    const diff = startAt - now;
    if (diff <= 0) return '即將開始';
    const minutes = Math.ceil(diff / 60000);
    if (minutes < 60) return `還有 ${minutes} 分鐘`;
    const hours = Math.floor(diff / 3600000);
    if (hours < 24) return `還有 ${hours} 小時`;
    const days = Math.floor(hours / 24);
    const restHours = hours % 24;
    return restHours ? `還有 ${days} 天 ${restHours} 小時` : `還有 ${days} 天`;
  }

  function sessionDateLabel(startAt, endAt, allDay) {
    if (allDay) {
      const startDate = dateKey(startAt);
      // All-day ends are exclusive in the calendar model.
      const lastDate = Number.isFinite(endAt) ? addDays(dateKey(endAt), -1) : startDate;
      return lastDate > startDate
        ? `${dateLabel(startAt)}至${dateLabel(taipeiTime(lastDate))}（整天）`
        : `${dateLabel(startAt)}（整天）`;
    }
    const sameDay = Number.isFinite(endAt) && dateKey(startAt) === dateKey(endAt);
    const end = Number.isFinite(endAt)
      ? sameDay ? `–${timeLabel(endAt)}` : ` 至 ${dateLabel(endAt)} ${timeLabel(endAt)}`
      : '';
    return `${dateLabel(startAt)} ${timeLabel(startAt)}${end}`;
  }

  function baseEntry(fields) {
    return {
      title: '', note: '', allDay: false, startAt: null, endAt: null,
      state: 'upcoming', statusLabel: '', countdownLabel: '', dateLabel: '',
      ...fields
    };
  }

  function finishEntry(entry, now) {
    entry.countdownLabel = countdownLabel(entry.startAt, entry.endAt, now, entry.allDay);
    if (entry.state === 'upcoming' && entry.startAt !== null && now >= entry.startAt) entry.state = 'ongoing';
    if (!entry.dateLabel && entry.startAt !== null) {
      entry.dateLabel = sessionDateLabel(entry.startAt, entry.endAt, entry.allDay);
    }
    return entry;
  }

  // Center entry: always present. `settings` is null when opening hours
  // failed to load; then we say so instead of guessing from defaults.
  // Loaded-but-empty settings keep the calendar model's fallback hours,
  // matching the activity page.
  function centerEntry({ center, settings, holidays, now, calendar }) {
    const coordinatesValid = validCoordinates(center.latitude, center.longitude);
    const entry = baseEntry({
      id: 'center', kind: 'center', name: center.name,
      latitude: coordinatesValid ? Number(center.latitude) : null,
      longitude: coordinatesValid ? Number(center.longitude) : null
    });
    if (!settings || !calendar?.openingForDate) {
      entry.state = 'unknown';
      entry.statusLabel = '營業時間請以公告為準';
      return entry;
    }
    const holidaySet = holidays instanceof Set ? holidays : new Set(holidays || []);
    const today = dateKey(now);
    for (let offset = 0; offset <= 21; offset += 1) {
      const date = addDays(today, offset);
      const opening = calendar.openingForDate(date, settings.schedule || [], settings.exceptions || [], holidaySet.has(date));
      if (opening.closed) continue;
      const startAt = taipeiTime(`${date}T${opening.start}`);
      const endAt = taipeiTime(`${date}T${opening.end}`);
      if (now >= endAt) continue;
      entry.startAt = startAt;
      entry.endAt = endAt;
      if (now >= startAt) {
        entry.state = 'open';
        entry.statusLabel = `營業中，可篩檢至 ${opening.end}`;
        entry.dateLabel = `今天 ${opening.start}–${opening.end} 營業`;
      } else {
        entry.state = 'upcoming';
        entry.statusLabel = `下次營業：${relativeDayLabel(date, now)} ${opening.start}`;
        entry.dateLabel = `${dateLabel(startAt)} ${opening.start}–${opening.end} 營業`;
      }
      return finishEntry(entry, now);
    }
    entry.state = 'unknown';
    entry.statusLabel = '近期休館，營業時間請以公告為準';
    return entry;
  }

  // Outreach slots from public-calendar-feed. Coordinates arrive as
  // [longitude, latitude]; cancelled slots never reach the map and only
  // the next session per place is shown.
  function outreachEntries(slots, now) {
    const byPlace = new Map();
    for (const slot of slots || []) {
      if (!slot || slot.cancelled || !slot.place) continue;
      const coordinates = Array.isArray(slot.place.coordinates) ? slot.place.coordinates : [];
      const rawLongitude = coordinates[0];
      const rawLatitude = coordinates[1];
      if (!validCoordinates(rawLatitude, rawLongitude)) continue;
      const longitude = Number(rawLongitude);
      const latitude = Number(rawLatitude);
      const startAt = taipeiTime(`${slot.date}T${slot.newStartTime || slot.startTime}`);
      const endAt = taipeiTime(`${slot.date}T${slot.newEndTime || slot.endTime}`);
      if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= now) continue;
      const name = String(slot.place.label || '').trim();
      if (!name) continue;
      const key = `${name}|${latitude}|${longitude}`;
      const existing = byPlace.get(key);
      if (existing && existing.startAt <= startAt) continue;
      const notes = [
        slot.newStartTime ? `時間已調整，原定 ${slot.startTime}–${slot.endTime}` : '',
        slot.note || ''
      ].filter(Boolean);
      byPlace.set(key, finishEntry(baseEntry({
        id: `outreach-${key}`, kind: 'outreach', name, title: '外展篩檢',
        note: notes.join('；'), latitude, longitude, startAt, endAt
      }), now));
    }
    return [...byPlace.values()];
  }

  // General activities staff flagged with show_on_screening_map.
  // Recurring series expand through the calendar model; cancelled
  // occurrences and coordinate-less activities are excluded entirely.
  function eventEntries(records, now, calendar) {
    if (!calendar?.recordEvents) return [];
    const range = { start: new Date(now - 86400000), end: new Date(now + 370 * 86400000) };
    const entries = [];
    for (const record of records || []) {
      if (!record || record.content_type !== 'event' || !record.is_published || !record.show_on_screening_map) continue;
      let next = null;
      for (const event of calendar.recordEvents(record, new Date(now), range)) {
        if (event.extendedProps?.cancelled) continue;
        const instance = event.extendedProps?.record || record;
        if (!validCoordinates(instance.location_latitude, instance.location_longitude)) continue;
        const startAt = taipeiTime(event.start);
        const endAt = taipeiTime(event.end);
        if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= now) continue;
        if (next && next.startAt <= startAt) continue;
        const location = String(instance.location || '').trim();
        next = finishEntry(baseEntry({
          id: `event-${record.id}`, kind: 'event',
          name: location || String(instance.title || '').trim(),
          title: location ? String(instance.title || '').trim() : '',
          latitude: Number(instance.location_latitude),
          longitude: Number(instance.location_longitude),
          startAt, endAt, allDay: Boolean(event.allDay)
        }), now);
      }
      if (next && next.name) entries.push(next);
    }
    return entries;
  }

  function sortRank(entry) {
    if (entry.kind === 'center' && entry.state === 'open') return 0;
    if (entry.state === 'ongoing') return 1;
    if (entry.kind === 'center' && entry.state === 'unknown') return 2;
    return 3;
  }

  // Keep the minute-granular countdown ticker completely stopped while the
  // document is backgrounded. Re-entering the page refreshes once immediately
  // and then resumes the single interval.
  function createVisibilityTicker(callback, intervalMs, documentRef, timers) {
    let timer = null;
    const start = () => {
      if (!documentRef.hidden && timer === null) timer = timers.setInterval(callback, intervalMs);
    };
    const stop = () => {
      if (timer === null) return;
      timers.clearInterval(timer);
      timer = null;
    };
    const onVisibilityChange = () => {
      if (documentRef.hidden) stop();
      else {
        callback();
        start();
      }
    };
    documentRef.addEventListener('visibilitychange', onVisibilityChange);
    start();
    return {
      stop() {
        stop();
        documentRef.removeEventListener?.('visibilitychange', onVisibilityChange);
      }
    };
  }

  function collectPlaces({ center, settings, holidays, slots, records, now, calendar }) {
    const entries = [
      centerEntry({ center, settings, holidays, now, calendar }),
      ...outreachEntries(slots, now),
      ...eventEntries(records, now, calendar)
    ].filter(entry => validCoordinates(entry.latitude, entry.longitude));
    return entries.sort((a, b) => sortRank(a) - sortRank(b)
      || (a.startAt ?? Infinity) - (b.startAt ?? Infinity)
      || a.name.localeCompare(b.name, 'zh-TW'));
  }

  return {
    taipeiTime, dateKey, validCoordinates, navigationUrl,
    countdownLabel, centerEntry, outreachEntries, eventEntries, collectPlaces, createVisibilityTicker
  };
});
