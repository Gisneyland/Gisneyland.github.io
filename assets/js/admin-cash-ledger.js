document.addEventListener('DOMContentLoaded', () => {
  const client = window.questionnaireSupabase;
  const panel = document.getElementById('cash-ledger');
  if (!client || !panel) return;
  const entry = document.getElementById('cash-ledger-entry');
  const receipt = entry.elements.receipt;
  const action = entry.elements.action;
  const amount = entry.elements.amount;
  const save = entry.querySelector('button[type="submit"]');
  const entryStatus = document.getElementById('cash-ledger-entry-status');
  const review = document.getElementById('cash-ledger-review');
  const reviewForm = document.getElementById('cash-ledger-review-form');
  const date = reviewForm.elements.date;
  const reviewStatus = document.getElementById('cash-ledger-review-status');
  const list = document.getElementById('cash-ledger-events');
  const adjustments = Array.from(action.options).filter(option => option.value !== 'receive');
  const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', dateStyle: 'short' });
  const timeFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', timeStyle: 'medium' });
  const labels = { receive: '收款', correct: '更正', refund: '退款' };
  let access = null;
  let generation = 0;
  let query = 0;
  let pending = null;

  function show(node, message) {
    node.textContent = message;
    node.hidden = !message;
  }

  function syncAction() {
    amount.min = action.value === 'correct' ? '0' : '1';
    save.textContent = { receive: '確認現金已收', correct: '登記更正', refund: '登記現金已退' }[action.value];
  }

  function setAccess(profile) {
    const role = profile?.approval_status === 'approved' && profile.privacy_consent_at
      && ['administrator', 'screener'].includes(profile.account_role) ? profile.account_role : null;
    const next = role ? `${profile.user_id}:${role}` : null;
    if (access !== next || !next) {
      generation++;
      pending = null;
      entry.reset();
      save.disabled = false;
      show(entryStatus, '');
      show(reviewStatus, '');
      list.replaceChildren();
      date.value = dateFormat.format(new Date());
      panel.open = false;
      syncAction();
    }
    access = next;
    panel.hidden = !role;
    review.hidden = role !== 'administrator';
    for (const option of adjustments) option.disabled = option.hidden = review.hidden;
  }

  action.addEventListener('change', syncAction);
  entry.addEventListener('submit', async event => {
    event.preventDefault();
    if (panel.hidden || save.disabled || (action.value !== 'receive' && review.hidden)) return;
    const reference = receipt.value.trim().toUpperCase();
    const value = amount.valueAsNumber;
    const operation = action.value;
    if (!/^[A-Z0-9-]{1,40}$/.test(reference) || !Object.hasOwn(labels, operation)
      || !Number.isInteger(value) || value < Number(amount.min) || value > 9_999_999) {
      show(entryStatus, '請輸入有效的收款編號（英文字母、數字或連字號）與整數金額。');
      return;
    }
    const key = JSON.stringify([reference, operation, value]);
    if (pending && pending.key !== key) {
      show(entryStatus, '上次登記結果未明。請先以原編號、操作與金額重試，勿另建收款。');
      return;
    }
    pending ??= { key, id: crypto.randomUUID() };
    const current = generation;
    save.disabled = true;
    show(entryStatus, '正在登記…');
    try {
      const { error } = await client.rpc('record_cash_ledger_event', {
        p_receipt: reference, p_action: operation, p_amount: value, p_request_id: pending.id
      });
      if (current !== generation) return;
      if (error) {
        const message = {
          '23505': '此收款編號已登記。請勿換編號重登同一筆現金；如需更正請聯絡管理員。',
          '22023': '無法登記：請確認編號、操作與金額，或是否超過可退餘額。',
          '42501': '目前帳號沒有權限執行此操作。',
          'P0002': '查無原收款，請確認收款編號。'
        }[error.code];
        if (!message) throw error;
        pending = null;
        show(entryStatus, message);
        return;
      }
      pending = null;
      entry.reset();
      syncAction();
      show(entryStatus, `${reference}：已登記${labels[operation]}。`);
      if (!review.hidden) await loadDay();
    } catch {
      if (current === generation) show(entryStatus, '未收到登記確認。請留在此頁，以相同編號、操作與金額重試。');
    } finally {
      if (current === generation) save.disabled = false;
    }
  });

  async function loadDay() {
    if (review.hidden) return;
    const day = date.value;
    const start = new Date(`${day}T00:00:00+08:00`).getTime();
    const current = generation;
    const run = ++query;
    const isCurrent = () => current === generation && run === query && !review.hidden;
    list.replaceChildren();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(start)) {
      show(reviewStatus, '請選擇登記日期。');
      return;
    }
    const rows = [];
    show(reviewStatus, '正在讀取現金紀錄…');
    try {
      const pageSize = 250;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await client.from('cash_ledger_events')
          .select('receipt,action,amount,delta,recorded_at,actor_id')
          .gte('recorded_at', new Date(start).toISOString())
          .lt('recorded_at', new Date(start + 86_400_000).toISOString())
          .order('id').range(offset, offset + pageSize - 1);
        if (!isCurrent()) return;
        if (error || !Array.isArray(data)) throw new Error('Cash ledger unavailable');
        rows.push(...data);
        if (data.length < pageSize) break;
      }
      const total = rows.reduce((sum, row) => sum + row.delta, 0);
      for (const row of rows) {
        const item = document.createElement('li');
        item.textContent = `${timeFormat.format(new Date(row.recorded_at))}｜${row.receipt}｜${labels[row.action]} NT$${row.amount}｜淨額變動 ${row.delta > 0 ? '+' : ''}${row.delta}｜經手帳號 ${row.actor_id ?? '已解除關聯'}`;
        list.append(item);
      }
      show(reviewStatus, `${day}：${rows.length} 筆，本日現金淨額 NT$${total.toLocaleString('zh-TW')}。`);
    } catch {
      if (isCurrent()) {
        list.replaceChildren();
        show(reviewStatus, '無法讀取完整紀錄；請稍後重試，不要用不完整的金額日結。');
      }
    }
  }

  date.addEventListener('input', () => {
    query++;
    list.replaceChildren();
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
