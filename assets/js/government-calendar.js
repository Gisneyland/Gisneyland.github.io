(function (root, factory) {
  const model = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.GovernmentCalendar = model;
})(typeof globalThis === 'object' ? globalThis : this, function (root) {
  // 政府辦公日曆（國定假日）共用載入器（#109 工作包5）。
  // 先前前台 content.js 與後台 admin-content.js 各一份 fetch，且都用
  // cache:'no-cache'，每次載入頁面都向 GitHub raw 重新驗證。假日資料
  // 幾乎不變，改為 localStorage 持久快取＋TTL：過去年份視為不變
  // （365 天）、當年 7 天、未來年份 1 天（可能尚未公布或臨時調整）。
  // 抓取失敗時退回過期快取（有舊資料比沒有假日好）；完全沒快取才丟錯，
  // 由呼叫端顯示「假日可能不完整」。快取只存公開假日資料，無個資。
  const DATA_URL = 'https://raw.githubusercontent.com/ruyut/TaiwanCalendar/master/data';
  const KEY_PREFIX = 'gov-calendar-v1-';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const inflight = new Map();

  function ttlMs(year, now) {
    const currentYear = new Date(now).getFullYear();
    if (year < currentYear) return 365 * DAY_MS;
    if (year > currentYear) return DAY_MS;
    return 7 * DAY_MS;
  }

  function storageOrNull(storage) {
    if (storage) return storage;
    try { return root.localStorage || null; } catch { return null; }
  }

  function readCache(storage, year) {
    if (!storage) return null;
    try {
      const parsed = JSON.parse(storage.getItem(KEY_PREFIX + year) || 'null');
      if (parsed && Number.isFinite(parsed.at) && Array.isArray(parsed.days)) return parsed;
    } catch { /* corrupted entry: treat as missing */ }
    return null;
  }

  function writeCache(storage, year, days, now) {
    if (!storage) return;
    try { storage.setItem(KEY_PREFIX + year, JSON.stringify({ at: now, days })); }
    catch { /* quota/private mode: cache is best-effort */ }
  }

  // deps are injectable for tests: { fetch, storage, now }.
  function fetchYear(year, deps = {}) {
    const numericYear = Number(year);
    const now = deps.now == null ? Date.now() : deps.now;
    const storage = storageOrNull(deps.storage);
    const cached = readCache(storage, numericYear);
    if (cached && now - cached.at < ttlMs(numericYear, now)) {
      return Promise.resolve(cached.days);
    }
    if (!deps.fetch && inflight.has(numericYear)) return inflight.get(numericYear);
    const doFetch = deps.fetch || root.fetch;
    const request = Promise.resolve()
      .then(() => doFetch(`${DATA_URL}/${numericYear}.json`, { cache: 'default' }))
      .then(response => {
        if (!response.ok) throw new Error(`Government calendar ${numericYear} unavailable`);
        return response.json();
      })
      .then(days => {
        if (!Array.isArray(days)) throw new Error(`Government calendar ${numericYear} malformed`);
        writeCache(storage, numericYear, days, now);
        return days;
      })
      .catch(error => {
        if (cached) return cached.days;
        throw error;
      })
      .finally(() => { inflight.delete(numericYear); });
    if (!deps.fetch) inflight.set(numericYear, request);
    return request;
  }

  return { fetchYear, ttlMs, DATA_URL, KEY_PREFIX };
});
