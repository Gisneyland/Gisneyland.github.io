(function (root) {
  const kits = {
    hiv_1_month: 'HIV 一個月空窗期',
    hiv_3_months: 'HIV 三個月空窗期',
    syphilis_1_month: '梅毒一個月空窗期'
  };
  const actions = { receive: '入庫', use: '耗用', additional_use: '追加耗用', waste: '報廢', correction: '更正' };
  const node = (tag, text) => {
    const result = document.createElement(tag);
    if (text) result.textContent = text;
    return result;
  };
  const field = (label, input) => {
    const wrapper = node('label', label);
    wrapper.append(input);
    return wrapper;
  };
  const input = (type, options = {}) => Object.assign(node('input'), { type, ...options });
  const select = () => node('select');
  const option = (value, label) => Object.assign(node('option', label), { value });
  const button = (text, type = 'button') => Object.assign(node('button', text), { type, className: 'admin-button secondary' });
  const status = () => {
    const result = node('p');
    result.setAttribute('role', 'status');
    return result;
  };
  const can = (profile, permission) => root.StaffAccess.canAccess(profile, permission);
  const client = () => root.questionnaireSupabase;
  const lotLabel = lot => `${kits[lot.kit]}｜${lot.lot}｜可用 ${lot.available}`;
  const message = error => ({
    '23505': '紀錄已存在，請重新整理後核對，不要重複登記。',
    '22023': '無法登記：請核對批號、問卷試劑、數量及可用庫存。',
    '23514': '無法登記：請核對數量及可用庫存。',
    '42501': '沒有權限執行此操作。'
  })[error?.code];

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

  function renderInventory(panel, isCurrent) {
    const header = Object.assign(node('h2', '試劑庫存與採購單據'), { id: 'kit-inventory-title' });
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
    const list = node('ul');
    const history = node('ul');
    const historyLot = select();
    panel.replaceChildren(header, notice, receive, receiving, node('h3', '報廢與更正'), move, moving,
      reload, listing, node('h3', '庫存批次'), list, node('h3', '最近 50 筆庫存異動'),
      field('依批次核對異動', historyLot), history);
    let run = 0;
    async function load() {
      const ticket = ++run;
      listing.textContent = '正在讀取庫存…';
      try {
        const filter = historyLot.value;
        let movements = client().from('screening_stock_movements').select('lot_id,delta,action,created_at');
        if (filter) movements = movements.eq('lot_id', filter);
        const [lots, moves] = await Promise.all([
          client().from('screening_stock_lots').select('id,kit,lot,available,purchase_order,supplier_invoice').order('kit').order('lot'),
          movements.order('id', { ascending: false }).limit(50)
        ]);
        if (!isCurrent() || ticket !== run) return;
        if (lots.error || moves.error) throw new Error();
        const byId = new Map(lots.data.map(row => [row.id, row]));
        const selected = lotPicker.value;
        lotPicker.replaceChildren(option('', '請選擇批次'), ...lots.data.map(row => option(row.id, lotLabel(row))));
        historyLot.replaceChildren(option('', '所有批次'), ...lots.data.map(row => option(row.id, lotLabel(row))));
        historyLot.value = byId.has(filter) ? filter : '';
        lotPicker.value = byId.has(selected) ? selected : '';
        list.replaceChildren(...lots.data.map(row => node('li',
          `${lotLabel(row)}｜採購單 ${row.purchase_order || '—'}｜供應商發票 ${row.supplier_invoice || '—'}`)));
        history.replaceChildren(...moves.data.map(row => node('li', [
          new Date(row.created_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }),
          byId.has(row.lot_id) ? lotLabel(byId.get(row.lot_id)) : row.lot_id,
          actions[row.action] || row.action, row.delta
        ].join('｜'))));
        listing.textContent = lots.data.length ? '' : '尚未建立庫存批次。';
      } catch {
        if (isCurrent() && ticket === run) listing.textContent = '無法載入庫存，請稍後重試。';
      }
    }
    reload.addEventListener('click', load);
    historyLot.addEventListener('change', load);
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
        history.replaceChildren(...used.data.map(row => node('li',
          `${kits[row.kit]}｜${row.lot}｜${actions[row.action] || row.action} ${Math.abs(row.delta)}`)));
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
      if (can(profile, 'inventory.manage')) renderInventory(panel, () => generation === current);
    }
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    client().auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') reset(null); });
  });

  root.KitInventory = Object.freeze({ build });
})(window);
