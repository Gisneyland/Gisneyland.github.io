import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const projectUrl = Deno.env.get('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const cacheHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
  'Cache-Control': 'private, max-age=300, must-revalidate',
  'Content-Type': 'text/calendar; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow'
};

function response(status: number, message: string) {
  return new Response(message, { status, headers: { ...cacheHeaders, 'Content-Type': 'text/plain; charset=utf-8' } });
}

function escapeText(value: unknown) {
  return String(value || '').replaceAll('\\', '\\\\').replace(/\r\n?|\n/g, '\\n')
    .replaceAll(',', '\\,').replaceAll(';', '\\;');
}

function foldLine(line: string) {
  let folded = '';
  let bytes = 0;
  for (const character of line) {
    const size = new TextEncoder().encode(character).length;
    if (bytes + size > 75) { folded += '\r\n '; bytes = 1; }
    folded += character;
    bytes += size;
  }
  return folded;
}

function utcStamp(value: string | Date) {
  return new Date(value).toISOString().replaceAll('-', '').replaceAll(':', '').replace(/\.\d{3}Z$/, 'Z');
}

function dateKey(value: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(value).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function addDays(value: string, amount: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function matchesRecurrence(record: Record<string, any>, date: string) {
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

// Start dates of an event's occurrences; recurring events repeat until recurrence_until or `limit`.
function occurrenceDates(record: Record<string, any>, limit: string, from = String(record.event_start).slice(0, 10), overrides: Array<Record<string, any>> = []) {
  const first = String(record.event_start).slice(0, 10);
  if (record.recurrence_frequency !== 'weekly' && record.recurrence_frequency !== 'monthly') return [first];
  const last = record.recurrence_until && record.recurrence_until < limit ? record.recurrence_until : limit;
  if (first > last) return [];
  const start = from > first ? from : first;
  const dates = new Set<string>();
  for (let date = start; date <= last; date = addDays(date, 1)) {
    if (date === first || matchesRecurrence(record, date)) dates.add(date);
  }
  for (const override of overrides) {
    const occurrence = String(override.occurrence_date).slice(0, 10);
    if (occurrence < first || occurrence > last) continue;
    const fields = override.fields || {};
    const movedStart = fields.event_start || (fields.event_start_at ? dateKey(new Date(fields.event_start_at)) : occurrence);
    const movedEnd = fields.event_end || (fields.event_end_at ? dateKey(new Date(fields.event_end_at)) : record.event_end
      ? addDays(String(record.event_end).slice(0, 10), dayDifference(first, occurrence)) : movedStart);
    if (movedStart <= limit && addDays(movedEnd, 1) > from) dates.add(occurrence);
  }
  return [...dates].sort().slice(-500);
}

function dayDifference(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

// Recurring events are announced one quarter at a time; the next quarter opens 30 days before the current one ends.
function announcementLimit(today: string) {
  const year = Number(today.slice(0, 4));
  const quarter = Math.floor((Number(today.slice(5, 7)) - 1) / 3);
  const quarterEnd = (endYear: number, endQuarter: number) => new Date(Date.UTC(endYear, endQuarter * 3 + 3, 0)).toISOString().slice(0, 10);
  const current = quarterEnd(year, quarter);
  if (dayDifference(today, current) > 30) return current;
  return quarter === 3 ? quarterEnd(year + 1, 0) : quarterEnd(year, quarter + 1);
}

const overrideKeys = ['title', 'category', 'summary', 'body', 'body_format', 'url', 'discussion_urls', 'location',
  'location_latitude', 'location_longitude', 'is_all_day', 'event_start', 'event_end', 'event_start_at', 'event_end_at'];

function occurrenceRecord(record: Record<string, any>, date: string, override?: Record<string, any>) {
  const shift = dayDifference(String(record.event_start).slice(0, 10), date) * 86400000;
  const move = (value: string | null) => (value ? new Date(Date.parse(value) + shift).toISOString() : null);
  const instance: Record<string, any> = {
    ...record, event_start: date,
    event_end: record.event_end ? addDays(String(record.event_end).slice(0, 10), shift / 86400000) : null,
    event_start_at: move(record.event_start_at), event_end_at: move(record.event_end_at)
  };
  for (const key of overrideKeys) {
    if (override && Object.hasOwn(override.fields || {}, key)) instance[key] = override.fields[key];
  }
  return instance;
}

function nextScreeningSlot(preferences: unknown, now = new Date()) {
  const rules = (preferences as { rules?: Array<Record<string, unknown>> } | null)?.rules;
  if (!Array.isArray(rules)) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  const today = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
  const currentMinutes = Number(parts.hour) * 60 + Number(parts.minute);

  for (let offset = 0; offset <= 370; offset += 1) {
    const date = new Date(today + offset * 86400000);
    const weekday = date.getUTCDay();
    const day = date.getUTCDate();
    const monthEnd = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    const candidates = rules.filter(rule => {
      const place = rule.place as { label?: unknown; coordinates?: unknown } | undefined;
      if (typeof place?.label !== 'string' || !Array.isArray(place.coordinates) || place.coordinates.length !== 2
        || !place.coordinates.every(value => Number.isFinite(Number(value)))) return false;
      if (typeof rule.startTime !== 'string' || typeof rule.endTime !== 'string'
        || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.startTime)
        || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.endTime) || rule.startTime >= rule.endTime) return false;
      if (rule.frequency === 'weekly') return Array.isArray(rule.weekdays) && rule.weekdays.includes(weekday);
      if (rule.frequency !== 'monthly' || Number(rule.weekday) !== weekday) return false;
      return Number(rule.ordinal) === -1
        ? day + 7 > monthEnd
        : Number.isInteger(Number(rule.ordinal)) && Math.floor((day - 1) / 7) + 1 === Number(rule.ordinal);
    }).filter(rule => offset > 0 || Number(String(rule.endTime).slice(0, 2)) * 60
      + Number(String(rule.endTime).slice(3, 5)) > currentMinutes)
      .sort((left, right) => String(left.startTime).localeCompare(String(right.startTime)));
    if (!candidates.length) continue;
    const rule = candidates[0];
    return {
      date: date.toISOString().slice(0, 10),
      startTime: rule.startTime as string,
      endTime: rule.endTime as string,
      name: typeof rule.name === 'string' ? rule.name : '',
      place: rule.place as { label: string; coordinates: number[] }
    };
  }
  return null;
}

function eventLines(uid: string, title: string, properties: string[], changedAt: string | Date = new Date()) {
  const timestamp = utcStamp(changedAt);
  return [
    'BEGIN:VEVENT', `UID:${uid}@gisneyland.github.io`, `DTSTAMP:${timestamp}`,
    `LAST-MODIFIED:${timestamp}`, `SUMMARY:${escapeText(title)}`, ...properties, 'END:VEVENT'
  ];
}

function latestTimestamp(...values: Array<string | null | undefined>) {
  return values.filter((value): value is string => value !== null && value !== undefined && Number.isFinite(Date.parse(value)))
    .sort((left, right) => Date.parse(right) - Date.parse(left))[0] || new Date();
}

async function tokenHash(token: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Output window: events ending after today and starting before `until`
// (recurring series expand only to the announcement limit, with a
// 370-day grace for occurrences moved into the window by an override),
// plus news published in [today, until) Taipei time.
function recordWindow(today: string, until: string) {
  const dayStart = (date: string) => `${date}T00:00:00+08:00`;
  return 'and(content_type.eq.event,'
    + `event_start.lt.${addDays(until, 370)},`
    + `or(event_end.gte.${today},and(event_end.is.null,event_start.gte.${today}),`
    + `and(recurrence_frequency.in.(weekly,monthly),or(recurrence_until.is.null,recurrence_until.gte.${addDays(today, -370)})))),`
    + 'and(content_type.eq.news,'
    + `or(and(published_at.gte.${dayStart(today)},published_at.lt.${dayStart(until)}),`
    + `and(published_at.is.null,created_at.gte.${dayStart(today)},created_at.lt.${dayStart(until)})))`;
}

async function pagedRows(build: (offset: number) => PromiseLike<{ data: any[] | null; error: any }>) {
  const rows: Array<Record<string, any>> = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await build(offset);
    if (error) return null;
    rows.push(...(data || []));
    if (!data || data.length < 500) break;
  }
  return rows;
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function etagMatches(request: Request, etag: string) {
  const header = request.headers.get('if-none-match');
  if (!header) return false;
  return header.split(',').some(candidate => {
    const value = candidate.trim().replace(/^W\//, '');
    return value === '*' || value === etag;
  });
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: cacheHeaders });
  if (request.method !== 'GET' && request.method !== 'HEAD') return response(405, 'Method not allowed');
  if (!projectUrl || !serviceRoleKey) return response(503, 'Calendar feed unavailable');
  const token = new URL(request.url).searchParams.get('token') || '';
  if (!/^[0-9a-f]{64}$/.test(token)) return response(404, 'Calendar feed not found');

  const client = createClient(projectUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: feed, error: feedError } = await client.from('staff_calendar_feeds')
    .select('user_id').eq('token_hash', await tokenHash(token)).is('revoked_at', null).maybeSingle();
  if (feedError || !feed?.user_id) return response(404, 'Calendar feed not found');

  const [{ data: authResult, error: authError }, { data: profile, error: profileError }] = await Promise.all([
    client.auth.admin.getUserById(feed.user_id),
    client.from('admin_profiles').select('nickname,account_role,approval_status,privacy_consent_at')
      .eq('user_id', feed.user_id).maybeSingle()
  ]);
  if (authError || profileError || !authResult.user || !profile
    || !['administrator', 'screener'].includes(profile.account_role)
    || profile.approval_status !== 'approved' || !profile.privacy_consent_at) {
    return response(404, 'Calendar feed not found');
  }

  const today = dateKey(new Date());
  const until = addDays(today, 366);
  const announceUntil = announcementLimit(today);
  const windowFilter = recordWindow(today, until);

  // ETag pre-check (#109 工作包4), after token/profile validation so a
  // revoked feed still answers 404, never 304: fingerprint the inputs
  // with light columns (id + updated_at; every admin write path bumps
  // updated_at) inside the same date window, plus this screener's own
  // profile/preferences, so a matching If-None-Match answers 304
  // without loading bodies or rendering the calendar.
  const [recordMarks, occurrenceMarks] = await Promise.all([
    pagedRows(offset => client.from('site_content')
      .select('id,updated_at')
      .eq('is_published', true).or(windowFilter)
      .order('id', { ascending: true }).range(offset, offset + 499)),
    pagedRows(offset => client.from('site_content_occurrences')
      .select('series_id,occurrence_date,updated_at')
      .lte('occurrence_date', announceUntil)
      .order('series_id').order('occurrence_date').range(offset, offset + 499))
  ]);
  if (!recordMarks || !occurrenceMarks) return response(503, 'Calendar feed temporarily unavailable');
  // The next slot depends on the current time, so hash the computed
  // slot itself rather than the raw preferences.
  const slot = nextScreeningSlot(authResult.user.user_metadata?.screening_preferences);
  const etag = `"${await sha256Hex(JSON.stringify([today, announceUntil, profile.nickname,
    authResult.user.updated_at, authResult.user.user_metadata?.nickname,
    slot, recordMarks, occurrenceMarks]))}"`;
  const headers = { ...cacheHeaders, ETag: etag, 'Content-Disposition': 'inline; filename="gisneyland-staff-calendar.ics"' };
  if (etagMatches(request, etag)) return new Response(null, { status: 304, headers });
  if (request.method === 'HEAD') return new Response(null, { headers });

  const records = await pagedRows(offset => client.from('site_content')
    .select('id,content_type,title,summary,body,published_at,created_at,updated_at,event_start,event_end,is_all_day,event_start_at,event_end_at,recurrence_frequency,recurrence_weekdays,recurrence_ordinal,recurrence_weekday,recurrence_until,location,url,location_latitude,location_longitude')
    .eq('is_published', true).or(windowFilter)
    .order('created_at', { ascending: true }).range(offset, offset + 499));
  if (!records) return response(503, 'Calendar feed temporarily unavailable');

  // Overrides only for the recurring series in the window, capped at
  // the announcement limit (later occurrences never expand).
  const recurringIds = records
    .filter(record => record.content_type === 'event'
      && (record.recurrence_frequency === 'weekly' || record.recurrence_frequency === 'monthly'))
    .map(record => record.id);
  const overrides: Array<Record<string, any>> = [];
  for (let index = 0; index < recurringIds.length; index += 50) {
    const chunk = recurringIds.slice(index, index + 50);
    const rows = await pagedRows(offset => client.from('site_content_occurrences')
      .select('series_id,occurrence_date,is_cancelled,fields,updated_at')
      .in('series_id', chunk).lte('occurrence_date', announceUntil)
      .order('series_id').order('occurrence_date').range(offset, offset + 499));
    if (!rows) return response(503, 'Calendar feed temporarily unavailable');
    overrides.push(...rows);
  }
  const events: string[][] = [];
  for (const record of records || []) {
    if (record.content_type === 'event' && record.event_start) {
      const seriesOverrides = new Map(overrides.filter(item => item.series_id === record.id)
        .map(item => [String(item.occurrence_date).slice(0, 10), item]));
      const recurring = record.recurrence_frequency === 'weekly' || record.recurrence_frequency === 'monthly';
      const firstDate = String(record.event_start).slice(0, 10);
      const seriesOverrideRecords = [...seriesOverrides.values()];
      const overlapDays = Math.max(0, dayDifference(firstDate, String(record.event_end || firstDate).slice(0, 10)));
      const occurrenceStart = recurring ? addDays(today, -overlapDays) : firstDate;
      for (const occurrence of occurrenceDates(record, recurring ? announceUntil : until, occurrenceStart, seriesOverrideRecords)) {
        const override = seriesOverrides.get(occurrence);
        const instance = recurring ? occurrenceRecord(record, occurrence, override) : record;
        const timed = instance.is_all_day === false && instance.event_start_at && instance.event_end_at;
        const startDate = String(instance.event_start).slice(0, 10);
        const endDate = addDays(String(instance.event_end || startDate).slice(0, 10), 1);
        if (endDate <= today || startDate >= until) continue;
        const properties = timed
          ? [`DTSTART:${utcStamp(instance.event_start_at)}`, `DTEND:${utcStamp(instance.event_end_at)}`]
          : [`DTSTART;VALUE=DATE:${startDate.replaceAll('-', '')}`, `DTEND;VALUE=DATE:${endDate.replaceAll('-', '')}`];
        properties.push('CATEGORIES:風城部屋活動', override?.is_cancelled ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED');
        if (instance.summary || instance.body) properties.push(`DESCRIPTION:${escapeText([instance.summary, instance.body].filter(Boolean).join('\n'))}`);
        if (instance.location) properties.push(`LOCATION:${escapeText(instance.location)}`);
        if (instance.url) properties.push(`URL:${escapeText(instance.url)}`);
        if (instance.location_latitude != null && instance.location_longitude != null
          && Number.isFinite(Number(instance.location_latitude)) && Number.isFinite(Number(instance.location_longitude))) {
          properties.push(`GEO:${instance.location_latitude};${instance.location_longitude}`);
        }
        const uid = occurrence === firstDate ? `activity-${record.id}` : `activity-${record.id}-${occurrence}`;
        events.push(eventLines(uid, instance.title, properties, latestTimestamp(
          record.updated_at, override?.updated_at, record.published_at, record.created_at
        )));
      }
    } else if (record.content_type === 'news' && (record.published_at || record.created_at)) {
      const date = dateKey(new Date(record.published_at || record.created_at));
      if (date < today || date >= until) continue;
      events.push(eventLines(`news-${record.id}`, `消息：${record.title}`, [
        `DTSTART;VALUE=DATE:${date.replaceAll('-', '')}`,
        `DTEND;VALUE=DATE:${addDays(date, 1).replaceAll('-', '')}`,
        'CATEGORIES:風城部屋消息', 'STATUS:CONFIRMED',
        ...(record.summary || record.body ? [`DESCRIPTION:${escapeText([record.summary, record.body].filter(Boolean).join('\n'))}`] : [])
      ], record.updated_at || record.published_at || record.created_at));
    }
  }

  if (slot && slot.date >= today && slot.date < until) {
    const nickname = String(profile.nickname || authResult.user.user_metadata?.nickname || '篩檢員').trim();
    const description = [`篩檢員：${nickname}`, `安排：${slot.name || '篩檢'}`, `地點：${slot.place.label}`].join('\n');
    events.push(eventLines(`screening-${feed.user_id}`, `篩檢規劃・${nickname}${slot.name ? `・${slot.name}` : ''}`, [
      `DTSTART:${utcStamp(new Date(`${slot.date}T${slot.startTime}:00+08:00`))}`,
      `DTEND:${utcStamp(new Date(`${slot.date}T${slot.endTime}:00+08:00`))}`,
      `DESCRIPTION:${escapeText(description)}`, `LOCATION:${escapeText(slot.place.label)}`,
      `GEO:${slot.place.coordinates[1]};${slot.place.coordinates[0]}`,
      'CATEGORIES:篩檢規劃', 'STATUS:CONFIRMED'
    ], authResult.user.updated_at || new Date()));
  }

  const calendar = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//GisneyLand//Staff Subscription Calendar//ZH-TW',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${escapeText(`風城部屋工作行事曆・${profile.nickname || '篩檢員'}`)}`,
    'X-WR-TIMEZONE:Asia/Taipei', ...events.flat(), 'END:VCALENDAR'
  ].map(foldLine).join('\r\n') + '\r\n';
  return new Response(calendar, { headers });
});