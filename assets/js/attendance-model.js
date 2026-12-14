(function (root) {
  const TAIPEI_OFFSET = 8 * 3600000;
  const PREFILLS = Object.freeze({
    event_title: '活動名稱',
    event_date: '場次日期',
    event_location: '活動地點',
    attendance_count: '簽到人數'
  });
  const TYPES = Object.freeze(['text', 'date', 'textarea']);

  function taipei(ms) {
    const iso = new Date(ms + TAIPEI_OFFSET).toISOString();
    return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
  }

  function shift(date, time, minutes) {
    const parts = taipei(Date.parse(`${date}T${time}:00+08:00`) + minutes * 60000);
    return `${parts.date}T${parts.time}`;
  }

  // Opens an hour before the event starts and closes an hour after it ends (Taipei time); all-day events assume 09:00 for two hours.
  function defaultWindow(event, date) {
    let startTime = '09:00';
    let minutes = 120;
    if (event && !event.is_all_day && event.event_start_at) {
      const start = Date.parse(event.event_start_at);
      startTime = taipei(start).time;
      const length = event.event_end_at ? (Date.parse(event.event_end_at) - start) / 60000 : 0;
      if (length > 0 && length <= 1440) minutes = length;
    }
    return { opens: shift(date, startTime, -60), closes: shift(date, startTime, minutes + 60) };
  }

  function prefillValue(field, context) {
    const { event, date, attendanceCount } = context;
    if (!event) return '';
    const values = {
      event_title: event.title,
      event_date: date || event.event_start,
      event_location: event.location,
      attendance_count: attendanceCount
    };
    const value = values[field.prefill];
    return value === undefined || value === null ? '' : String(value);
  }

  function buildFields(rows) {
    if (!rows.length || rows.length > 60) throw new Error('請設定 1 到 60 個欄位。');
    const seen = new Set();
    return rows.map(row => {
      const key = String(row.key || '').trim();
      const label = String(row.label || '').trim();
      if (!/^[a-z][a-z0-9_]{0,39}$/.test(key)) throw new Error(`欄位代碼「${key}」須為小寫英文開頭，只含小寫英文、數字與底線。`);
      if (seen.has(key)) throw new Error(`欄位代碼「${key}」重複。`);
      seen.add(key);
      if (!label || label.length > 80) throw new Error(`欄位「${key}」需要 1 到 80 字的名稱。`);
      if (!TYPES.includes(row.type)) throw new Error(`欄位「${key}」的類型無效。`);
      if (row.prefill && !PREFILLS[row.prefill]) throw new Error(`欄位「${key}」的預填來源無效。`);
      const field = { key, label, type: row.type, required: Boolean(row.required) };
      if (row.prefill) field.prefill = row.prefill;
      return field;
    });
  }

  function expiringBefore(days, now = Date.now()) {
    return taipei(now + days * 86400000).date;
  }

  root.AttendanceModel = Object.freeze({ PREFILLS, TYPES, defaultWindow, prefillValue, buildFields, expiringBefore });
})(typeof window === 'undefined' ? globalThis : window);
