(function (root) {
  const kits = {
    hiv_1_month: 'HIV 一個月空窗期',
    hiv_3_months: 'HIV 三個月空窗期',
    syphilis_1_month: '梅毒一個月空窗期'
  };
  const actions = { receive: '入庫', use: '耗用', additional_use: '追加耗用', waste: '報廢', correction: '更正' };
  const node = root.AdminUI.el;
  const field = (label, input) => {
    const wrapper = node('label', label);
    wrapper.append(input);
    return wrapper;
  };
  const input = (type, options = {}) => Object.assign(node('input'), { type, ...options });
  const select = () => node('select');
  const option = (value, label) => Object.assign(node('option', label), { value });
  const button = root.AdminUI.button;
  const status = () => {
    const result = node('p');
    result.setAttribute('role', 'status');
    return result;
  };
  const can = (profile, permission) => root.StaffAccess.canAccess(profile, permission);
  const client = () => root.questionnaireSupabase;
  const lotLabel = lot => `${kits[lot.kit]}｜${lot.lot}｜可用 ${lot.available}`;
  const movementPageSize = 50;
  const lotPageSize = 500;
  const historyLotPageSize = 50;
  const taipeiMidnight = (date, dayOffset = 0) =>
    new Date(Date.parse(`${date}T00:00:00+08:00`) + dayOffset * 86_400_000).toISOString();
  const message = error => (error?.code && {
    '23505': '紀錄已存在，請重新整理後核對，不要重複登記。',
    '22023': '無法登記：請核對批號、問卷試劑、數量及可用庫存。',
    '23514': '無法登記：請核對數量及可用庫存。'
  }[error.code]) || (error?.code === '42501' ? root.AdminUI.errorText(error) : undefined);

  function formSubmit(form, submit, output, isCurrent, payload, onSuccess) {
    let pending;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!isCurrent() || submit.disabled || !form.reportValidity()) return;
      const request = payload();
      if (!request) return;
      const [rpc, params] = request;
      const key = JSON.stringify(request);
      if (pending && pending.key !== key) {
        output.textContent = '前次登記結果未明，請用相同資料重試。';
        return;
      }
      pending ??= { key, id: crypto.randomUUID() };
      submit.disabled = true;
      output.textContent = '登記中…';
      try {
        const { error } = await client().rpc(rpc, { ...params, p_request_id: pending.id });
        if (!isCurrent()) return;
        if (error) {
          const known = message(error);
          if (!known) throw error;
          pending = null;
          output.textContent = known;
          return;
        }
        root.AdminRpcCache?.invalidate('get_reconciliation_overview');
        pending = null;
        output.textContent = '已登記。';
        onSuccess();
      } catch {
        if (isCurrent()) output.textContent = '未收到確認；請勿另建紀錄，用相同資料重試。';
      } finally {
        if (isCurrent()) submit.disabled = false;
      }
    });
  }

  function movementHistory(isCurrent, getLot, rememberLots) {
    const lot = select();
    lot.append(option('', '所有批次'));
    const start = input('date', { max: '9999-12-31' });
    const end = input('date', { max: '9999-12-31' });
    const clear = button('清除日期');
    const filters = node('div');
    filters.className = 'screening-institution-form';
    filters.append(field('依批次核對異動', lot), field('開始日期（台北）', start), field('結束日期（台北）', end), clear);

    const output = status();
    const history = node('ul');
    const previous = button('上一頁');
    const next = button('下一頁');
    const controls = node('div');
    controls.append(previous, next);

    let run = 0;
    let pages = [];
    let index = 0;
    let loading = false;
    const syncButtons = () => {
      previous.disabled = loading || index === 0;
      next.disabled = loading || !pages[index]?.hasMore;
    };
    function renderRows() {
      history.replaceChildren(...(pages[index]?.rows || []).map(row => {
        const stockLot = getLot(row.lot_id);
        const li = node('li');
        li.append(root.AdminUI.definitionList([
          ['時間', new Date(row.created_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })],
          ['批次', stockLot ? `${kits[stockLot.kit]} ${stockLot.lot}` : row.lot_id],
          ['可用', stockLot ? stockLot.available : null],
          ['動作', actions[row.action] || row.action], ['數量', row.delta]
        ]));
        return li;
      }));
    }
    function showPage(page) {
      index = page;
      renderRows();
      output.textContent = pages[page].rows.length ? `第 ${page + 1} 頁` : '沒有符合條件的庫存異動。可清除日期或改選「所有批次」再查。';
    }
    async function readPage(page, cursor, ticket) {
      loading = true;
      syncButtons();
      output.textContent = '正在讀取庫存異動…';
      try {
        let query = client().from('screening_stock_movements').select('id,lot_id,delta,action,created_at');
        if (lot.value) query = query.eq('lot_id', lot.value);
        if (start.value) query = query.gte('created_at', taipeiMidnight(start.value));
        if (end.value) query = query.lt('created_at', taipeiMidnight(end.value, 1));
        if (cursor) {
          // Keep the database timestamp verbatim (including microseconds); UUIDs only break ties.
          query = query.or(`created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`);
        }
        const { data, error } = await query.order('created_at', { ascending: false })
          .order('id', { ascending: false }).limit(movementPageSize + 1);
        if (!isCurrent() || ticket !== run) return;
        if (error) throw error;
        if (cursor && !data.length) {
          pages[index].hasMore = false;
          showPage(index);
          return;
        }
        pages[page] = { rows: data.slice(0, movementPageSize), hasMore: data.length > movementPageSize };
        // 主列表只撈有效批次（issue #109）；異動若屬已用完批次，
        // 只按這一頁缺的 lot_id 補撈標籤，不整包歷史一起撈。
        const missing = [...new Set(pages[page].rows.map(row => row.lot_id))]
          .filter(id => !getLot(id));
        if (missing.length && rememberLots) {
          const { data: labels } = await client().from('screening_stock_lots')
            .select('id,kit,lot,available').in('id', missing);
          if (!isCurrent() || ticket !== run) return;
          if (labels) rememberLots(labels);
        }
        showPage(page);
      } catch {
        if (isCurrent() && ticket === run) output.textContent = '無法載入庫存異動，請稍後重試。';
      } finally {
        if (isCurrent() && ticket === run) {
          loading = false;
          syncButtons();
        }
      }
    }

    function reset() {
      if (!isCurrent()) return;
      const ticket = ++run;
      pages = [];
      index = 0;
      loading = false;
      renderRows();
      syncButtons();
      if (!start.validity.valid || !end.validity.valid || (start.value && end.value && start.value > end.value)) {
        output.textContent = '請輸入有效的日期範圍，開始日期不可晚於結束日期。';
        return;
      }
      readPage(0, null, ticket);
    }

    for (const filter of [lot, start, end]) filter.addEventListener('change', reset);
    clear.addEventListener('click', () => { start.value = end.value = ''; reset(); });
    previous.addEventListener('click', () => {
      if (!isCurrent() || previous.disabled) return;
      showPage(index - 1);
      syncButtons();
    });
    next.addEventListener('click', () => {
      if (!isCurrent() || next.disabled) return;
      if (pages[index + 1]) {
        showPage(index + 1);
        syncButtons();
      } else {
        readPage(index + 1, pages[index].rows.at(-1), ++run);
      }
    });
    syncButtons();

    return {
      elements: [node('h3', '庫存異動'), filters, output, history, controls],
      reset,
      updateLots(options) {
        const selected = lot.value;
        lot.replaceChildren(option('', '所有批次'), ...options);
        lot.value = selected && getLot(selected) ? selected : '';
        if (lot.value !== selected) reset();
        else renderRows();
      }
    };
  }

  function renderInventory(panel, isCurrent) {
    const header = root.AdminUI.panelHeader({
      title: '試劑庫存',
      id: 'kit-inventory-title',
      description: '登記試劑到貨、報廢與更正，查看各批次可用量與採購單據。',
      actions: [root.AdminUI.Button({
        label: '盤點',
        onClick: () => root.AdminUI.openPanel('admin-tab-reconciliation', 'reconciliation-counts')
      })]
    });
    const notice = node('p', '只登記既有採購單號及供應商發票號碼。請勿填入問卷或受檢者資料。');
    const receive = node('form');
    const kit = select();
    kit.append(...Object.entries(kits).map(([value, label]) => option(value, label)));
    const lot = input('text', { required: true, maxLength: 80 });
    const units = input('number', { min: '1', step: '1', required: true });
    const po = input('text', { maxLength: 80 });
    const invoice = input('text', { maxLength: 80 });
    const receiveButton = button('登記到貨入庫', 'submit');
    receive.className = 'screening-institution-form';
    receive.append(field('試劑', kit), field('批號', lot), field('到貨數量', units),
      field('採購單號（選填）', po), field('供應商發票號碼（選填）', invoice), receiveButton);
    const receiving = status();
    const move = node('form');
    move.className = 'screening-institution-form';
    const lotPicker = Object.assign(select(), { required: true });
    const action = select();
    action.append(option('waste', '報廢'), option('correction', '庫存更正'));
    const adjustment = input('number', { step: '1', required: true });
    const moveButton = button('登記庫存異動', 'submit');
    const moving = status();
    move.append(field('批次', lotPicker), field('操作', action),
      field('數量（報廢填正數；更正填增減差額）', adjustment), moveButton);
    const reload = button('更新庫存');
    const listing = status();
    const totals = node('ul');
    const list = node('ul');
    // 只撈有效批次（available > 0，issue #109）：下拉與主列表都
    // 只列有效；已用完批次改摺疊區 range 分頁，展開才撈。
    // byId 同時作異動標籤快取（含按需補撈的歷史批次）。
    let byId = new Map();
    const history = movementHistory(isCurrent, id => byId.get(id),
      rows => rows.forEach(row => byId.set(row.id, row)));
    const historyLots = node('details');
    const historyList = node('ul');
    const historyStatus = status();
    const historyMore = button('載入更多已用完批次');
    historyMore.hidden = true;
    historyLots.append(node('summary', '已用完批次（歷史）'), historyStatus, historyList, historyMore);
    let historyOffset = 0;
    let historyLoading = false;
    async function loadHistoryLots() {
      if (historyLoading || !isCurrent()) return;
      historyLoading = true;
      historyMore.disabled = true;
      historyStatus.textContent = '正在讀取已用完批次…';
      try {
        const { data, error } = await client().from('screening_stock_lots')
          .select('id,kit,lot,available,purchase_order,supplier_invoice')
          .eq('available', 0).order('id', { ascending: false })
          .range(historyOffset, historyOffset + historyLotPageSize - 1);
        if (!isCurrent()) return;
        if (error) throw error;
        data.forEach(row => byId.set(row.id, row));
        historyList.append(...data.map(row => {
          const li = node('li');
          li.append(root.AdminUI.definitionList([
            ['試劑', kits[row.kit]], ['批號', row.lot], ['可用', row.available],
            ['採購單', row.purchase_order || '—'], ['供應商發票', row.supplier_invoice || '—']
          ]));
          return li;
        }));
        historyOffset += data.length;
        historyMore.hidden = data.length < historyLotPageSize;
        historyStatus.textContent = historyOffset
          ? `已顯示 ${historyOffset} 個已用完批次。` : '尚無已用完批次。';
      } catch {
        if (isCurrent()) historyStatus.textContent = '無法載入已用完批次，請稍後重試。';
      } finally {
        historyLoading = false;
        historyMore.disabled = false;
      }
    }
    historyLots.addEventListener('toggle', () => {
      if (historyLots.open && historyOffset === 0) loadHistoryLots();
    });
    historyMore.addEventListener('click', loadHistoryLots);
    panel.replaceChildren(header, node('h3', '各試劑可用總量'), totals, reload, listing,
      notice, receive, receiving, node('h3', '報廢與更正'), move, moving,
      node('h3', '庫存批次（有效）'), list, historyLots, ...history.elements);
    let run = 0;
    async function loadLots() {
      const ticket = ++run;
      listing.textContent = '正在讀取庫存…';
      try {
        const lots = [];
        let cursor;
        do {
          let query = client().from('screening_stock_lots')
            .select('id,kit,lot,available,purchase_order,supplier_invoice')
            .gt('available', 0);
          if (cursor) query = query.gt('id', cursor);
          const { data, error } = await query.order('id').limit(lotPageSize);
          if (!isCurrent() || ticket !== run) return;
          if (error) throw error;
          lots.push(...data);
          cursor = data.length === lotPageSize ? data.at(-1).id : null;
        } while (cursor);
        lots.sort((a, b) => a.kit.localeCompare(b.kit) || a.lot.localeCompare(b.lot));
        // 保留已補撈的歷史批次標籤，只覆寫有效批次的最新可用量。
        lots.forEach(row => byId.set(row.id, row));
        const available = Object.fromEntries(Object.keys(kits).map(kit => [kit, 0]));
        for (const row of lots) available[row.kit] += row.available;
        totals.replaceChildren(...Object.entries(kits).map(([kit, label]) => {
          const li = node('li');
          li.append(root.AdminUI.definitionList([['試劑', label], ['可用', available[kit]]]));
          return li;
        }));
        const selected = lotPicker.value;
        lotPicker.replaceChildren(option('', '請選擇批次'), ...lots.map(row => option(row.id, lotLabel(row))));
        lotPicker.value = byId.has(selected) ? selected : '';
        list.replaceChildren(...lots.map(row => {
          const li = node('li');
          li.append(root.AdminUI.definitionList([
            ['試劑', kits[row.kit]], ['批號', row.lot], ['可用', row.available],
            ['採購單', row.purchase_order || '—'], ['供應商發票', row.supplier_invoice || '—']
          ]));
          return li;
        }));
        history.updateLots(lots.map(row => option(row.id, lotLabel(row))));
        listing.textContent = '';
        if (!lots.length) {
          list.replaceChildren(node('li', '', {}));
          list.firstChild.append(root.AdminUI.emptyState({
            message: '目前沒有有效庫存批次。',
            hint: '試劑到貨後，先在下方登記到貨入庫；已用完批次在下方歷史區查看。',
            actionLabel: '登記到貨入庫',
            onAction: () => lot.focus()
          }));
        }
      } catch {
        if (isCurrent() && ticket === run) listing.textContent = '無法載入庫存，請稍後重試。';
      }
    }
    function load() {
      if (!isCurrent()) return;
      historyOffset = 0;
      historyList.replaceChildren();
      historyMore.hidden = true;
      historyStatus.textContent = '';
      if (historyLots.open) loadHistoryLots();
      loadLots();
      history.reset();
    }
    reload.addEventListener('click', load);
    formSubmit(receive, receiveButton, receiving, isCurrent, () => ['receive_screening_stock', {
      p_kit: kit.value, p_lot: lot.value.trim(), p_quantity: units.valueAsNumber,
      p_purchase_order: po.value.trim() || null, p_supplier_invoice: invoice.value.trim() || null
    }], () => { receive.reset(); load(); });
    formSubmit(move, moveButton, moving, isCurrent, () => ['record_screening_stock', {
      p_lot_id: lotPicker.value, p_action: action.value, p_quantity: adjustment.valueAsNumber, p_response_id: null
    }], () => { adjustment.value = ''; load(); });
    load();
  }

  function build(response, profile, current) {
    if (response.status !== 'submitted' || !can(profile, 'questionnaire.read') || !can(profile, 'questionnaire.consultation')) return null;
    const panel = node('details');
    panel.className = 'response-section';
    panel.dataset.tab = 'overview';
    const heading = node('summary', '試劑耗用與庫存核對');
    heading.className = 'response-section-title';
    const form = node('form');
    form.className = 'screening-institution-form';
    const action = select();
    action.append(option('use', '首次耗用'), option('additional_use', '追加耗用（實際多用）'));
    const lot = Object.assign(select(), { required: true });
    const units = input('number', { min: '1', step: '1', required: true });
    const save = button('確認耗用並扣庫', 'submit');
    const output = status();
    const reading = status();
    const history = node('ul');
    form.append(field('操作', action), field('實際使用的試劑批次', lot), field('實際耗用數量', units), save);
    panel.append(heading, node('p', '實際用掉的試劑才扣庫，不論是否捐款。請核對批號及數量後登記。'),
      form, output, reading, history);
    const isCurrent = () => panel.isConnected && current();
    let loaded = false;
    let available = [];
    let usedKinds = new Set();
    const kindOf = kit => kit === 'syphilis_1_month' ? 'syphilis' : 'hiv';
    function fillLots() {
      const selected = lot.value;
      const candidates = available.filter(row => usedKinds.has(kindOf(row.kit)) === (action.value === 'additional_use'));
      lot.replaceChildren(option('', '請選擇批次'), ...candidates.map(row => option(row.id, lotLabel(row))));
      if (candidates.some(row => row.id === selected)) lot.value = selected;
    }
    action.addEventListener('change', fillLots);
    async function load() {
      reading.textContent = '讀取試劑批次與耗用紀錄…';
      try {
        const [lots, used] = await Promise.all([
          client().rpc('list_screening_stock_lots'),
          client().rpc('get_screening_stock_usage', { p_response_id: response.id })
        ]);
        if (!isCurrent()) return;
        if (lots.error || used.error) throw new Error();
        const data = response.response_data || {};
        const results = [].concat(data.screening_interpretation || []);
        const supported = new Set();
        if (results.filter(r => ['hiv_negative', 'hiv_positive'].includes(r)).length === 1) {
          if (data.hiv_window_period === '1_month') supported.add('hiv_1_month');
          if (data.hiv_window_period === '3_months') supported.add('hiv_3_months');
        }
        if (results.filter(r => ['syphilis_negative', 'syphilis_positive'].includes(r)).length === 1) supported.add('syphilis_1_month');
        available = lots.data.filter(row => row.available > 0 && supported.has(row.kit));
        usedKinds = new Set(used.data.filter(row => row.action === 'use').map(row => kindOf(row.kit)));
        fillLots();
        history.replaceChildren(...used.data.map(row => {
          const li = node('li');
          li.append(root.AdminUI.definitionList([
            ['試劑', kits[row.kit]], ['批號', row.lot],
            ['動作', actions[row.action] || row.action], ['數量', Math.abs(row.delta)]
          ]));
          return li;
        }));
        loaded = true;
        reading.textContent = available.length ? (used.data.length ? '' : '尚未登記耗用。')
          : '目前沒有與此問卷相符的可用試劑批次。';
      } catch {
        if (isCurrent()) reading.textContent = '無法讀取試劑庫存或耗用紀錄；可重新展開再試。';
      }
    }
    panel.addEventListener('toggle', () => { if (panel.open && !loaded) load(); });
    formSubmit(form, save, output, isCurrent, () => lot.value && ['record_screening_stock', {
      p_lot_id: lot.value, p_action: action.value, p_quantity: units.valueAsNumber, p_response_id: response.id
    }], () => { form.reset(); load(); });
    return panel;
  }

  document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('kit-inventory');
    if (!panel || !client()) return;
    let generation = 0;
    function reset(profile) {
      const current = ++generation;
      panel.replaceChildren();
      if (can(profile, 'inventory.manage')) {
        const buildPanel = () => renderInventory(panel, () => generation === current);
        if (root.AdminLazy) root.AdminLazy.onPanelFirstOpen('admin-panel-inventory', 'admin-kit-inventory', buildPanel);
        else buildPanel();
      } else root.AdminLazy?.cancel('admin-kit-inventory');
    }
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    client().auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') reset(null); });
  });

  root.KitInventory = Object.freeze({ build });
})(window);
