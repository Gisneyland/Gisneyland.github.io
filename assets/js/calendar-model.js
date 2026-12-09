(function (root, factory) {
  const model = factory();
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.SiteCalendarModel = model;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });

  function localParts(value) {
    return Object.fromEntries(formatter.formatToParts(new Date(value)).map(part => [part.type, part.value]));
  }

  function dateKey(value) {
    const parts = localParts(value);
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function localDateTime(value) {
    const parts = localParts(value);
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  }

  function addDays(value, amount) {
    const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + amount);
    return date.toISOString().slice(0, 10);
  }

  function recordEvent(record) {
    if (record.content_type === 'event') {
      const timed = record.is_all_day === false && record.event_start_at && record.event_end_at;
      if (!record.event_start) return null;
      return {
        id: String(record.id), title: record.title, allDay: !timed,
        start: timed ? localDateTime(record.event_start_at) : record.event_start,
        end: timed ? localDateTime(record.event_end_at) : addDays(record.event_end || record.event_start, 1),
        extendedProps: { record }
      };
    }
    const timestamp = record.published_at || record.created_at;
    if (!timestamp) return null;
    return { id: String(record.id), title: record.title, start: dateKey(timestamp), allDay: true, extendedProps: { record } };
  }

  function isRecurring(record) {
    return record.content_type === 'event' && (record.recurrence_frequency === 'weekly' || record.recurrence_frequency === 'monthly');
  }

  function matchesRecurrence(record, date) {
    const day = new Date(`${date}T00:00:00Z`);
    const weekday = day.getUTCDay();
    if (record.recurrence_frequency === 'weekly') return (record.recurrence_weekdays || []).map(Number).includes(weekday);
    if (Number(record.recurrence_weekday) !== weekday) return false;
    const dayOfMonth = day.getUTCDate();
    const monthEnd = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
    return Number(record.recurrence_ordinal) === -1
      ? dayOfMonth + 7 > monthEnd
      : Math.floor((dayOfMonth - 1) / 7) + 1 === Number(record.recurrence_ordinal);
  }

  function dayDifference(from, to) {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
  }

  function occurrenceDates(record, limit, range, overrides = []) {
    const first = String(record.event_start).slice(0, 10);
    if (!isRecurring(record)) return [first];
    const last = record.recurrence_until && record.recurrence_until < limit ? record.recurrence_until : limit;
    if (first > last) return [];
    const dates = new Set();
    const rangeStart = range ? dateKey(range.start) : first;
    const rangeEnd = range ? dateKey(range.end) : last;
    const duration = Math.max(0, dayDifference(first, String(record.event_end || first).slice(0, 10)));
    const firstCandidate = range ? addDays(rangeStart, -duration) : first;
    const start = firstCandidate > first ? firstCandidate : first;
    for (let date = start; date <= last && (!range || date < rangeEnd); date = addDays(date, 1)) {
      if (date === first || matchesRecurrence(record, date)) dates.add(date);
    }
    if (range) {
      overrides.forEach(override => {
        const fields = override.fields || {};
        const occurrence = String(override.occurrence_date).slice(0, 10);
        const movedStart = fields.event_start || (fields.event_start_at ? dateKey(fields.event_start_at) : occurrence);
        const movedEnd = fields.event_end || (fields.event_end_at ? dateKey(fields.event_end_at)
          : record.event_end ? addDays(String(record.event_end).slice(0, 10), dayDifference(first, occurrence)) : movedStart);
        if (movedStart < rangeEnd && addDays(movedEnd, 1) > rangeStart) {
          if (occurrence >= first && occurrence <= last) dates.add(occurrence);
        }
      });
    }
    return [...dates].sort().slice(range ? -500 : 0);
  }

  // Recurring events are announced one quarter at a time; the next quarter opens shortly before the current one ends.
  const ANNOUNCE_LEAD_DAYS = 30;
  const OVERRIDE_KEYS = ['title', 'category', 'summary', 'body', 'body_format', 'url', 'discussion_urls', 'location',
    'location_latitude', 'location_longitude', 'is_all_day', 'event_start', 'event_end', 'event_start_at', 'event_end_at'];

  function announcementLimit(now = new Date()) {
    const today = dateKey(now);
    const year = Number(today.slice(0, 4));
    const quarter = Math.floor((Number(today.slice(5, 7)) - 1) / 3);
    const quarterEnd = date => new Date(Date.UTC(date.year, date.quarter * 3 + 3, 0)).toISOString().slice(0, 10);
    const current = quarterEnd({ year, quarter });
    if (dayDifference(today, current) > ANNOUNCE_LEAD_DAYS) return current;
    return quarter === 3 ? quarterEnd({ year: year + 1, quarter: 0 }) : quarterEnd({ year, quarter: quarter + 1 });
  }

  function instanceRecord(record, date, override) {
    const shift = dayDifference(String(record.event_start).slice(0, 10), date);
    const move = value => (value ? new Date(Date.parse(value) + shift * 86400000).toISOString() : null);
    const instance = {
      ...record, series_id: record.id, occurrence_date: date, event_start: date,
      event_end: record.event_end ? addDays(record.event_end, shift) : null,
      event_start_at: move(record.event_start_at), event_end_at: move(record.event_end_at),
      is_cancelled: Boolean(override?.is_cancelled), has_override: Boolean(override)
    };
    delete instance.occurrence_overrides;
    OVERRIDE_KEYS.forEach(key => {
      if (override && Object.hasOwn(override.fields || {}, key)) instance[key] = override.fields[key];
    });
    return instance;
  }

  function recordEvents(record, now = new Date(), range) {
    const base = recordEvent(record);
    if (!base || !isRecurring(record)) return base ? [base] : [];
    const overrides = new Map((record.occurrence_overrides || []).map(item => [String(item.occurrence_date).slice(0, 10), item]));
    return occurrenceDates(record, announcementLimit(now), range, [...overrides.values()]).flatMap(date => {
      const instance = instanceRecord(record, date, overrides.get(date));
      const event = recordEvent(instance);
      if (!event) return [];
      return [{
        ...event, id: `${record.id}@${date}`,
        title: instance.is_cancelled ? `已取消：${instance.title}` : instance.title,
        extendedProps: { record: instance, series: record, occurrenceDate: date, cancelled: instance.is_cancelled }
      }];
    });
  }

  // Calendar events for public outreach slots; `record` lets existing detail views render them like activities.
  function outreachEvents(slots) {
    return (slots || []).map(slot => {
      const startTime = slot.newStartTime || slot.startTime;
      const endTime = slot.newEndTime || slot.endTime;
      const title = `外展篩檢・${slot.place.label}`;
      const notes = [
        slot.cancelled ? '此場外展篩檢已取消' : slot.newStartTime ? `時間已調整，原定 ${slot.startTime}–${slot.endTime}` : '',
        slot.note
      ].filter(Boolean);
      const id = `outreach-${slot.date}-${slot.startTime}-${slot.endTime}-${slot.place.label}`;
      const record = {
        id, content_type: 'event', title, is_cancelled: Boolean(slot.cancelled), location: slot.place.label,
        summary: notes.join('；'), event_start: slot.date, event_end: slot.date, is_all_day: false,
        event_start_at: new Date(`${slot.date}T${startTime}:00+08:00`).toISOString(),
        event_end_at: new Date(`${slot.date}T${endTime}:00+08:00`).toISOString(),
        outreach_slot: slot
      };
      return {
        id, title: slot.cancelled ? `已取消：${title}` : title, allDay: false,
        start: `${slot.date}T${startTime}:00`, end: `${slot.date}T${endTime}:00`,
        classNames: ['outreach-event', ...(slot.cancelled ? ['is-cancelled'] : [])],
        extendedProps: { kind: 'outreach', record, cancelled: Boolean(slot.cancelled) }
      };
    });
  }

  function recurrenceLabel(record) {
    if (!isRecurring(record)) return '';
    const names = ['日', '一', '二', '三', '四', '五', '六'];
    const rule = record.recurrence_frequency === 'weekly'
      ? `每週${[...(record.recurrence_weekdays || [])].map(Number).sort((a, b) => a - b).map(day => names[day]).join('、')}`
      : `每月${Number(record.recurrence_ordinal) === -1 ? '最後一個' : `第${record.recurrence_ordinal}個`}星期${names[Number(record.recurrence_weekday)]}`;
    return `${rule}，${record.recurrence_until ? `至 ${record.recurrence_until} 止` : '無截止日'}`;
  }

  function timedPayload(startDate, startTime, endDate, endTime) {
    const start = new Date(`${startDate}T${startTime}:00+08:00`);
    const end = new Date(`${endDate}T${endTime}:00+08:00`);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) throw new Error('活動結束時間必須晚於開始時間。');
    return { event_start_at: start.toISOString(), event_end_at: end.toISOString() };
  }

  function openingForDate(date, schedule, exceptions, isHoliday) {
    const exception = exceptions.find(item => item.date === date);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const regular = schedule.find(item => Number(item.weekday) === weekday);
    const fallback = { is_closed: weekday < 2, opens_at: '14:00', closes_at: '22:00' };
    const setting = exception || regular || fallback;
    if (setting.is_closed || (!exception && isHoliday)) return { closed: true, exception: Boolean(exception), note: exception?.note || '' };
    return { closed: false, start: setting.opens_at.slice(0, 5), end: setting.closes_at.slice(0, 5), exception: Boolean(exception), note: exception?.note || '' };
  }

  function calendarWeek(value) {
    const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    return Math.floor(((date - start) / 86400000 + start.getUTCDay()) / 7) + 1;
  }

  function navigationLabels(view, selectedDate, now = new Date()) {
    const current = localParts(now);
    const [year, month] = selectedDate.slice(0, 10).split('-');
    if (view === 'dayGridMonth') return { title: `${year}年`, today: `${Number(month)}月` };
    if (view === 'listWeek') return { title: `${year}年${Number(month)}月`, today: `第${calendarWeek(selectedDate)}週` };
    if (view === 'timeGridDay') return { title: `${year}年${Number(month)}月`, today: `${Number(selectedDate.slice(8, 10))}日` };
    return { title: `${year}年${Number(month)}月${Number(selectedDate.slice(8, 10))}日`, today: `${Number(current.hour)}時${Number(current.minute)}分` };
  }

  function icsTimestamp(value) {
    return new Date(value).toISOString().replaceAll('-', '').replaceAll(':', '').replace(/\.\d{3}Z$/, 'Z');
  }

  function eventsForDate(events, date) {
    return events.filter(event => event.display !== 'background' && event.start.slice(0, 10) <= date
      && (event.end ? event.end > (event.allDay ? date : `${date}T00:00`) : event.start.slice(0, 10) === date));
  }

  function eventTimeLabel(event, date) {
    if (event.allDay) return '整天';
    return `${event.start.slice(0, 10) < date ? '00:00' : event.start.slice(11, 16)}–${event.end?.slice(0, 10) > date ? '24:00' : event.end?.slice(11, 16) || ''}`;
  }

  return { dateKey, localDateTime, addDays, recordEvent, recordEvents, outreachEvents, instanceRecord, announcementLimit, OVERRIDE_KEYS, occurrenceDates, isRecurring, recurrenceLabel, timedPayload, openingForDate, calendarWeek, navigationLabels, icsTimestamp, eventsForDate, eventTimeLabel };
});
