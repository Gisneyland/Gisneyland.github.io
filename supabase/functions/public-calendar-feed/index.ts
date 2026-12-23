import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const projectUrl = Deno.env.get('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const cacheHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
  'Cache-Control': 'public, max-age=300, must-revalidate',
  'Content-Type': 'text/calendar; charset=utf-8',
  'X-Content-Type-Options': 'nosniff'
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

const siteCalendarUrl = 'https://gisneyland.github.io/activity/';
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// Public outreach slots expose only date, time and place; never the screener or the plan name.
function outreachRuleOn(rule: unknown, date: string) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return false;
  const value = rule as Record<string, any>;
  const place = value.place;
  if (typeof place?.label !== 'string' || !place.label.trim() || !Array.isArray(place.coordinates) || place.coordinates.length !== 2
    || !place.coordinates.every((value: unknown) => Number.isFinite(Number(value)))) return false;
  if (!timePattern.test(String(value.startTime)) || !timePattern.test(String(value.endTime)) || value.startTime >= value.endTime) return false;
  const day = Number(date.slice(8, 10));
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const monthEnd = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
  if (value.frequency === 'weekly') return Array.isArray(value.weekdays) && value.weekdays.includes(weekday);
  if (value.frequency !== 'monthly' || Number(value.weekday) !== weekday) return false;
  return Number(value.ordinal) === -1
    ? day + 7 > monthEnd
    : Number.isInteger(Number(value.ordinal)) && Math.floor((day - 1) / 7) + 1 === Number(value.ordinal);
}

function outreachSlots(preferenceList: unknown[], from: string, to: string) {
  const slots = new Map<string, { date: string; startTime: string; endTime: string; place: { label: string; coordinates: number[] } }>();
  for (const preferences of preferenceList) {
    const rules = (preferences as { rules?: unknown[] } | null)?.rules;
    if (!Array.isArray(rules)) continue;
    for (let date = from; date <= to; date = addDays(date, 1)) {
      for (const rule of rules) {
        if (!outreachRuleOn(rule, date)) continue;
        const place = { label: rule.place.label.trim(), coordinates: rule.place.coordinates.map(Number) };
        slots.set([date, rule.startTime, rule.endTime, place.label].join('|'),
          { date, startTime: rule.startTime, endTime: rule.endTime, place });
      }
    }
  }
  return [...slots.values()].sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
}

async function shortHash(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest).slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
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

// Planned slots from approved screeners, with public cancellations and time changes applied.
// Profiles and slot changes load concurrently, and screener preferences come
// from bounded, paged listUsers responses instead of a getUserById per profile: the
// per-user Auth lookups made this feed take 5-9s, which timed out on phones.
async function loadOutreach(client: ReturnType<typeof createClient>, today: string, announceUntil: string) {
  const loadChanges = async () => {
    const changes: Array<Record<string, any>> = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await client.from('outreach_slot_changes')
        .select('slot_date, start_time, end_time, place_label, is_cancelled, new_start_time, new_end_time, note, updated_at')
        .gte('slot_date', today)
        .lte('slot_date', announceUntil).order('slot_date').order('start_time').order('end_time').order('place_label')
        .range(offset, offset + 499);
      if (error) return null;
      changes.push(...(data || []));
      if (!data || data.length < 500) break;
    }
    return changes;
  };
  const [profileResult, changes] = await Promise.all([
    client.from('admin_profiles').select('user_id')
      .in('account_role', ['administrator', 'screener']).eq('approval_status', 'approved').not('privacy_consent_at', 'is', null),
    loadChanges()
  ]);
  if (profileResult.error || !changes) return null;
  const profiles = profileResult.data || [];
  const changeByKey = new Map(changes.map((change: Record<string, any>) => [
    [change.slot_date, String(change.start_time).slice(0, 5), String(change.end_time).slice(0, 5), change.place_label].join('|'), change
  ]));
  const wanted = new Set(profiles.map(profile => profile.user_id));
  const preferencesById = new Map<string, unknown>();
  // Keep each Auth response small enough to avoid gateway timeouts.
  // A hard page ceiling makes an unexpectedly huge tenant fail closed rather
  // than consuming unbounded Edge Function time.
  const authPageSize = 100;
  const maxAuthPages = 100;
  for (let page = 1; page <= maxAuthPages && preferencesById.size < wanted.size; page += 1) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: authPageSize });
    if (error || !data?.users) return null;
    for (const user of data.users) {
      if (wanted.has(user.id)) preferencesById.set(user.id, user.user_metadata?.screening_preferences || null);
    }
    if (data.users.length < authPageSize) break;
  }
  if (preferencesById.size < wanted.size) return null;
  const preferences = [...preferencesById.values()].filter(Boolean);
  return outreachSlots(preferences, today, announceUntil).map(slot => {
    const change = changeByKey.get([slot.date, slot.startTime, slot.endTime, slot.place.label].join('|'));
    const moved = change?.new_start_time && change?.new_end_time;
    return {
      ...slot,
      newStartTime: moved ? String(change.new_start_time).slice(0, 5) : null,
      newEndTime: moved ? String(change.new_end_time).slice(0, 5) : null,
      cancelled: Boolean(change?.is_cancelled),
      note: change?.note || '',
      changedAt: change?.updated_at || `${slot.date}T00:00:00Z`
    };
  });
}

// Warm instances reuse the outreach result for a minute; concurrent
// requests share one load. Failures are never cached.
let outreachCache: { key: string; at: number; value: Promise<any> } | null = null;
function cachedOutreach(client: ReturnType<typeof createClient>, today: string, announceUntil: string) {
  const key = `${today}|${announceUntil}`;
  if (outreachCache && outreachCache.key === key && Date.now() - outreachCache.at < 60000) return outreachCache.value;
  const value = loadOutreach(client, today, announceUntil).then(result => {
    if (!result && outreachCache?.value === value) outreachCache = null;
    return result;
  }, error => {
    if (outreachCache?.value === value) outreachCache = null;
    throw error;
  });
  outreachCache = { key, at: Date.now(), value };
  return value;
}

// Output window: occurrences ending after today and starting before
// `until`; recurring series expand only to the announcement limit. The
// 370-day grace on the recurring bounds keeps a series whose single
// occurrence was moved into the window by an override.
function eventWindow(today: string, until: string) {
  return {
    startBefore: addDays(until, 370),
    overlap: `event_end.gte.${today},and(event_end.is.null,event_start.gte.${today}),`
      + `and(recurrence_frequency.in.(weekly,monthly),or(recurrence_until.is.null,recurrence_until.gte.${addDays(today, -370)}))`
  };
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

  const client = createClient(projectUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const today = dateKey(new Date());
  const announceUntil = announcementLimit(today);
  const outreach = await cachedOutreach(client, today, announceUntil);
  if (!outreach) return response(503, 'Calendar feed temporarily unavailable');
  if (new URL(request.url).searchParams.get('format') === 'json') {
    return new Response(request.method === 'HEAD' ? null : JSON.stringify({ outreach }), {
      headers: { ...cacheHeaders, 'Cache-Control': 'public, max-age=60', 'Content-Type': 'application/json; charset=utf-8' }
    });
  }

  const until = addDays(today, 366);
  const windowFilter = eventWindow(today, until);

  // ETag pre-check (#109 工作包4): fingerprint the inputs with light
  // columns (id + updated_at; every admin write path bumps updated_at)
  // inside the same date window, so a matching If-None-Match answers
  // 304 without loading bodies or rendering the calendar. The outreach
  // slots are hashed whole, so preference/slot changes invalidate too.
  const [eventMarks, occurrenceMarks] = await Promise.all([
    pagedRows(offset => client.from('site_content')
      .select('id,updated_at')
      .eq('is_published', true).eq('content_type', 'event')
      .lt('event_start', windowFilter.startBefore).or(windowFilter.overlap)
      .order('id', { ascending: true }).range(offset, offset + 499)),
    pagedRows(offset => client.from('site_content_occurrences')
      .select('series_id,occurrence_date,updated_at')
      .lte('occurrence_date', announceUntil)
      .order('series_id').order('occurrence_date').range(offset, offset + 499))
  ]);
  if (!eventMarks || !occurrenceMarks) return response(503, 'Calendar feed temporarily unavailable');
  const etag = `"${await sha256Hex(JSON.stringify([today, announceUntil, outreach, eventMarks, occurrenceMarks]))}"`;
  const headers = { ...cacheHeaders, ETag: etag, 'Content-Disposition': 'inline; filename="gisneyland-activities.ics"' };
  if (etagMatches(request, etag)) return new Response(null, { status: 304, headers });
  if (request.method === 'HEAD') return new Response(null, { headers });

  const records = await pagedRows(offset => client.from('site_content')
    .select('id,title,summary,body,updated_at,published_at,created_at,event_start,event_end,is_all_day,event_start_at,event_end_at,recurrence_frequency,recurrence_weekdays,recurrence_ordinal,recurrence_weekday,recurrence_until,location,url,location_latitude,location_longitude')
    .eq('is_published', true).eq('content_type', 'event')
    .lt('event_start', windowFilter.startBefore).or(windowFilter.overlap)
    .order('created_at', { ascending: true }).range(offset, offset + 499));
  if (!records) return response(503, 'Calendar feed temporarily unavailable');

  // Overrides only for the recurring series in the window, capped at
  // the announcement limit (later occurrences never expand).
  const recurringIds = records
    .filter(record => record.recurrence_frequency === 'weekly' || record.recurrence_frequency === 'monthly')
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
  for (const record of records) {
    if (!record.event_start) continue;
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
      if (instance.url && /^https?:\/\//.test(instance.url)) properties.push(`URL:${escapeText(instance.url)}`);
      if (instance.location_latitude != null && instance.location_longitude != null

        && Number.isFinite(Number(instance.location_latitude)) && Number.isFinite(Number(instance.location_longitude))) {

        properties.push(`GEO:${instance.location_latitude};${instance.location_longitude}`);
      }
      const uid = occurrence === firstDate ? `activity-${record.id}` : `activity-${record.id}-${occurrence}`;
      events.push(eventLines(uid, instance.title, properties, latestTimestamp(
        record.updated_at, override?.updated_at, record.published_at, record.created_at
      )));
    }
  }

  for (const slot of outreach) {
    const startTime = slot.newStartTime || slot.startTime;
    const endTime = slot.newEndTime || slot.endTime;
    const uid = `outreach-${await shortHash([slot.date, slot.startTime, slot.endTime, slot.place.label].join('|'))}`;
    const status = slot.cancelled ? '此場外展篩檢已取消' : slot.newStartTime ? `時間已調整，原定 ${slot.startTime}–${slot.endTime}` : '';
    events.push(eventLines(uid, `${slot.cancelled ? '已取消：' : ''}外展篩檢・${slot.place.label}`, [
      `DTSTART:${utcStamp(new Date(`${slot.date}T${startTime}:00+08:00`))}`,
      `DTEND:${utcStamp(new Date(`${slot.date}T${endTime}:00+08:00`))}`,
      `DESCRIPTION:${escapeText([status, slot.note, `外展篩檢時間可能臨時調整或取消，出發前請至網站行事曆確認：${siteCalendarUrl}`].filter(Boolean).join('\n'))}`,
      `LOCATION:${escapeText(slot.place.label)}`, `GEO:${slot.place.coordinates[1]};${slot.place.coordinates[0]}`,
      `URL:${siteCalendarUrl}`, 'CATEGORIES:外展篩檢', slot.cancelled ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED'
    ], slot.changedAt));
  }

  const calendar = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//GisneyLand//Public Activity Subscription//ZH-TW',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${escapeText('風城部屋活動與外展篩檢')}`,
    'X-WR-TIMEZONE:Asia/Taipei', 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', 'X-PUBLISHED-TTL:PT6H',
    ...events.flat(), 'END:VCALENDAR'
  ].map(foldLine).join('\r\n') + '\r\n';
  return new Response(calendar, { headers });
});
