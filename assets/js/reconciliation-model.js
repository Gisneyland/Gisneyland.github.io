(function (root) {
  const TAIPEI_OFFSET = 8 * 3600000;
  const STALE_COUNT_DAYS = 35;
  const KITS = Object.freeze({
    hiv_1_month: 'HIV 一個月空窗期',
    hiv_3_months: 'HIV 三個月空窗期',
    syphilis_1_month: '梅毒一個月空窗期'
  });
  const SCREENINGS = Object.freeze({ hiv: 'HIV', syphilis: '梅毒' });
  const ITEM_KINDS = Object.freeze({
    stock_unrecorded: '已有判讀但未登記庫存領用',
    payment_unverified: '已領用試劑但沒有已驗證的收款',
    receipt_unlinked: '現金收據尚未對應篩檢',
    cash_amount_mismatch: '現金金額與問卷捐款不符'
  });

  const money = value => `NT$${Number(value || 0).toLocaleString('en-US')}`;

  function describeItem(item) {
    const screening = SCREENINGS[item.subject] || item.subject;
    if (item.item_kind === 'stock_unrecorded') {
      return `問卷 #${item.response_id}｜${screening}${item.paid ? '｜已確認付款，優先處理' : ''}`;
    }
    if (item.item_kind === 'payment_unverified') {
      return `問卷 #${item.response_id}｜${screening}｜問卷捐款 ${item.amount == null ? '—' : money(item.amount)}`;
    }
    if (item.item_kind === 'receipt_unlinked') return `收據 ${item.subject}｜淨額 ${money(item.amount)}`;
    return `問卷 #${item.response_id}｜收據淨額 ${money(item.amount)}`;
  }

  function describeItemPairs(item) {
    const screening = SCREENINGS[item.subject] || item.subject;
    if (item.item_kind === 'stock_unrecorded') {
      return [['問卷', `#${item.response_id}`], ['篩檢', screening],
        ['付款', item.paid ? '已確認付款，優先處理' : null]];
    }
    if (item.item_kind === 'payment_unverified') {
      return [['問卷', `#${item.response_id}`], ['篩檢', screening],
        ['問卷捐款', item.amount == null ? '—' : money(item.amount)]];
    }
    if (item.item_kind === 'receipt_unlinked') {
      return [['收據', item.subject], ['淨額', money(item.amount)]];
    }
    return [['問卷', `#${item.response_id}`], ['收據淨額', money(item.amount)]];
  }

  // Reserved stock is the count of unrecorded uses, so a shortage appears before the kits are handed out.
  function kitStatus(kit) {
    const pending = Number(kit.pending_use) || 0;
    const available = Number(kit.available) || 0;
    return { pending, available, shortage: pending > available, remaining: available - pending };
  }

  function taipeiParts(ms) {
    const iso = new Date(ms + TAIPEI_OFFSET).toISOString();
    return { year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) };
  }

  const monthText = (year, month) => `${year}-${String(month).padStart(2, '0')}-01`;

  function latestCompletedMonth(nowMs) {
    const { year, month } = taipeiParts(nowMs);
    return month === 1 ? monthText(year - 1, 12) : monthText(year, month - 1);
  }

  function monthStart(value) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(value || ''));
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12 || Number(match[1]) < 2000) return null;
    return `${match[1]}-${match[2]}-01`;
  }

  function isCompleted(monthValue, nowMs) {
    const { year, month } = taipeiParts(nowMs);
    return monthValue < monthText(year, month);
  }

  const openTotal = report => Object.values(report?.open_items || {}).reduce((sum, value) => sum + Number(value), 0)
    + Number(report?.stock_counts?.unresolved_variances || 0);

  function reportLines(report) {
    const lines = [`${String(report.month).slice(0, 7)} 對帳月報（已去識別化）`];
    for (const [kind, label] of Object.entries(SCREENINGS)) {
      const counts = report.screenings?.[kind] || {};
      lines.push(`${label}篩檢：陽性 ${counts.positive || 0}、陰性 ${counts.negative || 0}`);
    }
    for (const row of report.stock || []) {
      lines.push(`${KITS[row.kit] || row.kit}：入庫 ${row.received}、耗用 ${row.used}、報廢 ${row.waste}、更正 ${row.correction}、目前可用 ${row.available}`);
    }
    const pay = report.line_pay || {};
    lines.push(`LINE Pay：確認 ${pay.confirmed_orders || 0} 筆，${money(pay.confirmed_amount)}；本月偵測到的退款 ${money(pay.refunded_amount)}（以系統首次偵測日計，非 LINE Pay 退款日）`);
    if (pay.estimated_refund_events) lines.push(`其中 ${pay.estimated_refund_events} 筆為舊資料補登，日期為估計值`);
    if (report.estimated_submissions) lines.push(`${report.estimated_submissions} 份問卷的送出時間為舊資料估計值（以建立時間代替）`);
    const cash = report.cash || {};
    lines.push(`現金：收款 ${money(cash.received)}；退款 ${money(cash.refunded)}；淨額 ${money(Number(cash.received || 0) - Number(cash.refunded || 0))}`);
    const counts = report.stock_counts || {};
    lines.push(`盤點：有庫存批號 ${counts.lots_with_stock || 0}，本月已盤點 ${counts.counted_in_month || 0}，未處理差異 ${counts.unresolved_variances || 0}`);
    const open = Object.entries(report.open_items || {}).filter(([, value]) => Number(value) > 0);
    lines.push(open.length ? `未結對帳項目：${open.map(([kind, value]) => `${ITEM_KINDS[kind] || kind} ${value}`).join('、')}` : '未結對帳項目：無');
    if (report.resolved_items) lines.push(`已簽註說明的項目：${report.resolved_items}`);
    if (report.closed_at) lines.push(`此月份已月結（${String(report.closed_at).slice(0, 10)}），以上為結算時保存的快照。`);
    if (report.closed_with_open_items) lines.push(`結帳時仍有 ${report.closed_with_open_items} 項未處理，已由管理員確認。`);
    return lines;
  }

  function countState(row, nowMs) {
    if (!row.counted_at) return 'never';
    if (Number(row.variance) !== 0) return 'variance';
    return nowMs - Date.parse(row.counted_at) > STALE_COUNT_DAYS * 86400000 ? 'stale' : 'ok';
  }

  const api = {
    KITS, ITEM_KINDS, describeItem, describeItemPairs, kitStatus, latestCompletedMonth, monthStart, isCompleted,
    openTotal, reportLines, countState, money
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReconciliationModel = api;
})(typeof window !== 'undefined' ? window : globalThis);
