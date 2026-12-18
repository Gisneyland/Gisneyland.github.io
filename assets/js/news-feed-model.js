(function (root, factory) {
  const model = factory();
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.NewsFeedModel = model;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PAGE_SIZE = 24;
  const ALL_CATEGORY = '';

  function categoryOf(record) {
    return String(record?.category || '').trim() || '最新消息';
  }

  // [{ category, count }] in first-appearance order (records arrive newest
  // first, so categories surface roughly by recency).
  function categoriesWithCounts(records) {
    const counts = new Map();
    (records || []).forEach(record => {
      const category = categoryOf(record);
      counts.set(category, (counts.get(category) || 0) + 1);
    });
    return Array.from(counts, ([category, count]) => ({ category, count }));
  }

  function filterByCategory(records, category) {
    const list = records || [];
    if (!category || category === ALL_CATEGORY) return list.slice();
    return list.filter(record => categoryOf(record) === category);
  }

  // Batch state: shown grows by PAGE_SIZE, never beyond total.
  function nextShown(shown, total, pageSize = PAGE_SIZE) {
    return Math.min(total, Math.max(0, shown) + pageSize);
  }

  function pageSlice(records, shown) {
    return (records || []).slice(0, Math.max(0, shown));
  }

  function formatPublishedDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: 'long', day: 'numeric'
    }).format(date);
  }

  return { PAGE_SIZE, ALL_CATEGORY, categoryOf, categoriesWithCounts, filterByCategory, nextShown, pageSlice, formatPublishedDate };
});
