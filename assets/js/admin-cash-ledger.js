document.addEventListener('DOMContentLoaded', () => {
  const client = window.questionnaireSupabase;
  const panel = document.getElementById('cash-ledger');
  if (!client || !panel) return;
  const entry = document.getElementById('cash-ledger-entry');
  const tender = entry.elements.tender;
  const change = document.getElementById('cash-register-change');
  const save = entry.querySelector('button[type="submit"]');
  const entryStatus = document.getElementById('cash-ledger-entry-status');
  const review = document.getElementById('cash-ledger-review');
  const adjustments = document.getElementById('cash-ledger-admin-adjustments');
  const lookup = document.getElementById('cash-ledger-lookup');
  const lookupReceipt = lookup.elements.receipt;
  const find = lookup.querySelector('button[type="submit"]');
  const lookupStatus = document.getElementById('cash-ledger-lookup-status');
  const adjustment = document.getElementById('cash-ledger-adjustment');
  const action = adjustment.elements.action;
  const amount = adjustment.elements.amount;
  const adjust = adjustment.querySelector('button[type="submit"]');
  const adjustmentStatus = document.getElementById('cash-ledger-adjustment-status');
  const reviewForm = document.getElementById('cash-ledger-review-form');
  const date = reviewForm.elements.date;
  const reviewStatus = document.getElementById('cash-ledger-review-status');
  const list = document.getElementById('cash-ledger-events');
  const count = document.getElementById('cash-ledger-count');
  const opening = document.getElementById('cash-ledger-opening');
  const counted = document.getElementById('cash-ledger-counted');
  const difference = document.getElementById('cash-ledger-difference');
  const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', dateStyle: 'short' });
  const timeFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', timeStyle: 'medium' });
  const labels = { receive: '收款', correct: '更正', refund: '退款' };
  const receiptPattern = /^[A-Z0-9-]{1,40}$/;
  const pageSize = 250;
  // 現金日結分段渲染（issue #109）：整日紀錄仍完整撈回核對總額，
  // 但 DOM 先渲染 100 筆，「顯示更多」再 append，避免忙日全量渲染。
  const renderChunk = 100;
  let dayRows = [];
  let dayShown = 0;
  const moreButton = document.createElement('button');
  moreButton.type = 'button';
  moreButton.className = 'admin-button secondary';
  moreButton.id = 'cash-ledger-more';
  moreButton.hidden = true;
  list.parentNode?.insertBefore(moreButton, list.nextSibling);

  function renderDayRows() {
    const slice = dayRows.slice(dayShown, dayShown + renderChunk);
    for (const row of slice) {
      const item = document.createElement('li');
      item.textContent = `${timeFormat.format(new Date(row.recorded_at))}｜${row.receipt}｜${labels[row.action]} NT$${row.amount}｜淨額變動 ${row.delta > 0 ? '+' : ''}${row.delta}`
        + (canAdjust ? `｜經手帳號 ${row.actor_id ?? '已解除關聯'}` : `｜捐款收據 ${row.donor_receipt_reference ?? '—'}`);
      list.append(item);
    }
    dayShown += slice.length;
    moreButton.hidden = dayShown >= dayRows.length;
    moreButton.textContent = `顯示更多現金紀錄（已顯示 ${dayShown}／共 ${dayRows.length} 筆）`;
  }
  moreButton.addEventListener('click', renderDayRows);
  function clearDayRows() {
    dayRows = [];
    dayShown = 0;
    moreButton.hidden = true;
  }
  let access = null;
  let generation = 0;
  let query = 0;
  let receiptQuery = 0;
  let balance = null;
  let saving = false;
  let pending = null;
  let dayTotal = null;
  let canAdjust = false;

  const nt = value => `NT$${value.toLocaleString('zh-TW')}`;
  const validCash = (value, min = 1) => Number.isSafeInteger(value) && value >= min && value <= 9_999_999;

  function syncChange() {
    const due = entry.elements.amount.valueAsNumber;
    const given = tender.valueAsNumber;
    const valid = validCash(due) && validCash(given);
    const shortage = valid && given < due;
    change.textContent = !valid ? '輸入本筆金額與交付現金後顯示找零。'
      : shortage ? `尚差 ${nt(due - given)}` : `應找 ${nt(given - due)}`;
    return valid && !shortage;
  }

  function syncDifference() {
    const start = opening.valueAsNumber;
    const actual = counted.valueAsNumber;
    if (dayTotal === null || !validCash(start, 0) || !validCash(actual, 0)) {
      difference.textContent = '請輸入期初零用金及實際盤點金額。';
      return;
    }
    const expected = BigInt(start) + dayTotal;
    const delta = BigInt(actual) - expected;
    difference.textContent = `預期現金 ${nt(expected)}｜${delta === 0n ? '帳實相符'
      : `${delta > 0n ? '現金多出' : '現金短少'} ${nt(delta > 0n ? delta : -delta)}`}`;
  }

  function clearCount(resetInputs = false) {
    dayTotal = null;
    count.hidden = true;
    if (resetInputs) opening.value = counted.value = '';
    syncDifference();
  }

  function show(node, message) {
    node.textContent = message;
    node.hidden = !message;
  }

  function syncAction() {
    amount.min = action.value === 'correct' ? '0' : '1';
    adjust.textContent = action.value === 'correct' ? '登記更正' : '登記現金已退';
  }

  function syncControls() {
    const retryAdjustment = pending && pending.operation !== 'receive';
    const canReceive = syncChange();
    save.disabled = saving || Boolean(retryAdjustment) || !canReceive;
    lookupReceipt.readOnly = find.disabled = !canAdjust || saving || Boolean(retryAdjustment);
    adjustment.hidden = !balance || !canAdjust;
    action.disabled = amount.disabled = adjustment.hidden || saving;
    adjust.disabled = adjustment.hidden || saving || pending?.operation === 'receive';
  }

  function normalize(input) {
    return input.value.trim().toUpperCase();
  }

  function clearBalance() {
    balance = null;
    adjustment.reset();
    syncAction();
    syncControls();
  }

  function setAccess(profile) {
    const role = profile?.approval_status === 'approved' && profile.privacy_consent_at
      && ['administrator', 'screener'].includes(profile.account_role) ? profile.account_role : null;
    const accounting = role === 'administrator' || (role === 'screener'
      && Array.isArray(profile.permissions) && profile.permissions.includes('accounting.read'));
    canAdjust = role === 'administrator';
    const accountingOnly = accounting && !canAdjust && !profile.permissions.includes('questionnaire.read');
    const next = role ? `${profile.user_id}:${role}:${accounting}:${accountingOnly}` : null;
    if (access !== next || !next) {
      generation++;
      pending = null;
      saving = false;
      entry.reset();
      lookup.reset();
      clearBalance();
      show(entryStatus, '');
      show(lookupStatus, '');
      show(adjustmentStatus, '');
      show(reviewStatus, '');
      list.replaceChildren();
      clearDayRows();
      review.open = false;
      clearCount(true);
      date.value = dateFormat.format(new Date());
    }
    access = next;
    panel.hidden = !role || accountingOnly;
    review.hidden = !accounting;
    adjustments.hidden = !canAdjust;
    syncControls();
  }

  action.addEventListener('change', syncAction);
  entry.elements.amount.addEventListener('input', syncControls);
  tender.addEventListener('input', syncControls);
  opening.addEventListener('input', syncDifference);
  counted.addEventListener('input', syncDifference);
  entry.addEventListener('submit', event => {
    event.preventDefault();
    if (panel.hidden || save.disabled || !syncChange()) return;
    return record(normalize(entry.elements.receipt), 'receive', entry.elements.amount.valueAsNumber, entryStatus);
  });

  adjustment.addEventListener('submit', event => {
    event.preventDefault();
    if (!canAdjust || adjust.disabled || !balance || balance.reference !== normalize(lookupReceipt)) return;
    if (!['correct', 'refund'].includes(action.value)) return;
    return record(balance.reference, action.value, amount.valueAsNumber, adjustmentStatus);
  });

  async function record(reference, operation, value, status) {
    const isAdjustment = operation !== 'receive';
    if (!receiptPattern.test(reference) || !Number.isInteger(value)
      || value < (operation === 'correct' ? 0 : 1) || value > 9_999_999) {
      show(status, '請輸入有效的收款編號（英文字母、數字或連字號）與整數金額。');
      return;
    }
    const key = JSON.stringify([reference, operation, value]);
    if (pending && pending.key !== key) {
      show(status, '上次登記結果未明。請先以原編號、操作與金額重試，勿另建收款。');
      return;
    }
    if (!pending && isAdjustment) {
      if (operation === 'correct' && value < balance.refunded) {
        show(status, '更正後的收款總額不得低於已退款金額。');
        return;
      }
      if (operation === 'refund' && value > balance.remaining) {
        show(status, '退款金額不得超過可退餘額。');
        return;
      }
    }
    pending ??= { key, operation, id: crypto.randomUUID() };
    const current = generation;
    saving = true;
    syncControls();
    show(status, '正在登記…');
    try {
      const { error } = await client.rpc('record_cash_ledger_event', {
        p_receipt: reference, p_action: operation, p_amount: value, p_request_id: pending.id
      });
      if (current !== generation) return;
      if (error) {
        const message = {
          '23505': '此收款編號已登記。請勿換編號重登同一筆現金；如需更正請聯絡管理員。',
          '22023': isAdjustment ? '無法登記：請重新查詢原收款，並確認可退餘額及金額。'
            : '無法登記：請確認編號與金額。',
          '42501': '目前帳號沒有權限執行此操作。',
          'P0002': '查無原收款，請確認收款編號。'
        }[error.code];
        if (!message) throw error;
        pending = null;
        if (isAdjustment) {
          clearBalance();
          show(lookupStatus, '');
        }
        show(status, message);
        return;
      }
      window.AdminRpcCache?.invalidate('get_reconciliation_overview');
      pending = null;
      if (!isAdjustment) {
        entry.reset();
        syncChange();
      }
      show(status, `${reference}：已登記${labels[operation]}。`);
      if (!review.hidden) {
        await Promise.all([loadDay(), isAdjustment ? loadReceipt(reference) : undefined]);
      }
    } catch {
      if (current === generation) show(status, '未收到登記確認。請留在此頁，以相同編號、操作與金額重試。');
    } finally {
      if (current === generation) {
        saving = false;
        syncControls();
      }
    }
  }

  async function loadReceipt(reference) {
    const current = generation;
    const run = ++receiptQuery;
    const isCurrent = () => current === generation && run === receiptQuery && !review.hidden
      && reference === normalize(lookupReceipt);
    clearBalance();
    if (!receiptPattern.test(reference)) {
      show(lookupStatus, '請輸入有效的收款編號（英文字母、數字或連字號）。');
      return;
    }
    let gross = null;
    let refunded = 0;
    show(lookupStatus, '正在查詢原收款…');
    try {
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await client.from('cash_ledger_events')
          .select('action,amount').eq('receipt', reference)
          .order('id').range(offset, offset + pageSize - 1);
        if (!isCurrent()) return;
        if (error || !Array.isArray(data)) throw new Error('Cash ledger unavailable');
        if (!offset && !data.length) {
          show(lookupStatus, `${reference}：查無原收款。`);
          return;
        }
        for (const row of data) {
          if (row.action === (gross === null ? 'receive' : 'correct')) {
            gross = row.amount;
          } else if (gross !== null && row.action === 'refund') {
            refunded += row.amount;
          } else {
            throw new Error('Incomplete receipt history');
          }
        }
        if (data.length < pageSize) break;
      }
      const remaining = gross - refunded;
      if (!Number.isInteger(gross) || !Number.isInteger(refunded) || remaining < 0) throw new Error('Invalid receipt balance');
      const nt = value => `NT$${value.toLocaleString('zh-TW')}`;
      balance = { reference, refunded, remaining };
      show(lookupStatus, `${reference}｜收款總額 ${nt(gross)}｜已退款 ${nt(refunded)}｜可退餘額 ${nt(remaining)}`);
      syncControls();
    } catch {
      if (isCurrent()) show(lookupStatus, '無法讀取完整的收款紀錄；請稍後重試。');
    }
  }

  lookupReceipt.addEventListener('input', () => {
    receiptQuery++;
    clearBalance();
    show(lookupStatus, '');
    show(adjustmentStatus, '');
  });
  lookup.addEventListener('submit', event => {
    event.preventDefault();
    if (!canAdjust || find.disabled) return;
    show(adjustmentStatus, '');
    return loadReceipt(normalize(lookupReceipt));
  });

  async function loadDay() {
    if (review.hidden) return;
    const day = date.value;
    const start = new Date(`${day}T00:00:00+08:00`).getTime();
    const current = generation;
    const run = ++query;
    const isCurrent = () => current === generation && run === query && !review.hidden;
    list.replaceChildren();
    clearDayRows();
    clearCount();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(start)) {
      show(reviewStatus, '請選擇登記日期。');
      return;
    }
    show(reviewStatus, '正在讀取現金紀錄…');
    try {
      const { data: aggregate, error: aggregateError } = await client.rpc('get_accounting_cash_day_total', { p_day: day });
      if (!isCurrent()) return;
      if (aggregateError || typeof aggregate !== 'string' || !/^-?\d+$/.test(aggregate)) {
        throw new Error('Cash ledger total unavailable');
      }
      const total = BigInt(aggregate);
      const rows = [];
      let after = '0';
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await (canAdjust ? client.from('cash_ledger_events')
          .select('receipt,action,amount,delta,recorded_at,actor_id')
          .gte('recorded_at', new Date(start).toISOString())
          .lt('recorded_at', new Date(start + 86_400_000).toISOString())
          .order('id').range(offset, offset + pageSize - 1)
          : client.rpc('list_accounting_cash_events', { p_day: day, p_after_id: after }));
        if (!isCurrent()) return;
        if (error || !Array.isArray(data)) throw new Error('Cash ledger unavailable');
        rows.push(...data);
        if (data.length < pageSize) break;
        if (!canAdjust) {
          const next = String(data.at(-1).id);
          if (!/^\d+$/.test(next) || BigInt(next) <= BigInt(after)) throw new Error('Invalid ledger cursor');
          after = next;
        }
      }
      dayRows = rows;
      dayShown = 0;
      renderDayRows();
      show(reviewStatus, rows.length ? `${day}：${rows.length} 筆，本日現金淨額 NT$${total.toLocaleString('zh-TW')}。` : `${day} 尚無現金紀錄；收到現金後在上方「現金收銀台」登記。`);
      dayTotal = total;
      count.hidden = false;
      syncDifference();
    } catch {
      if (isCurrent()) {
        list.replaceChildren();
        clearDayRows();
        clearCount(true);
        show(reviewStatus, '無法讀取完整紀錄；請稍後重試，不要用不完整的金額日結。');
      }
    }
  }

  date.addEventListener('input', () => {
    query++;
    list.replaceChildren();
    clearDayRows();
    clearCount(true);
    show(reviewStatus, '');
  });
  reviewForm.addEventListener('submit', event => {
    event.preventDefault();
    return loadDay();
  });
  document.addEventListener('staff-profile-ready', event => setAccess(event.detail));
  client.auth.onAuthStateChange(event => {
    if (event === 'SIGNED_OUT') setAccess(null);
  });
});
