(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ContentOccurrencesModel = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';

  function groupBySeries(occurrences) {
    const grouped = new Map();
    (Array.isArray(occurrences) ? occurrences : []).forEach(occurrence => {
      if (!occurrence || occurrence.series_id == null) return;
      const rows = grouped.get(occurrence.series_id) || [];
      rows.push(occurrence);
      grouped.set(occurrence.series_id, rows);
    });
    return grouped;
  }

  return { groupBySeries };
});
