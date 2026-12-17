(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, { className: 'material-icons notranslate', translate: false, ariaHidden: 'true' });
  const client = () => root.questionnaireSupabase;
  const model = root.PosModel;
  const money = value => `$${Number(value || 0).toLocaleString('zh-TW')}`;
  const STYLE = `
    .pos-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(8rem,1fr));gap:.6rem;margin:.6rem 0}
    .pos-tile{position:relative;border:0;border-radius:1rem;padding:.8rem;min-height:6rem;color:#fff;text-align:left;cursor:pointer;touch-action:manipulation;text-shadow:0 1px 2px rgba(0,0,0,.45)}
    .pos-tile b{display:block;font-size:1.3rem}.pos-tile.out{opacity:.35;cursor:not-allowed}.pos-tile:active:not(.out){transform:scale(.95)}
    .pos-tile.low .pos-badge{background:#d97706}.pos-tile.out .pos-badge{background:#6b7280}
    .pos-badge{position:absolute;top:.4rem;right:.4rem;background:rgba(0,0,0,.45);border-radius:1rem;padding:0 .5rem;font-size:.85rem}
    .pos-qty{position:absolute;bottom:.4rem;right:.4rem;background:#fff;color:#111;border-radius:1rem;min-width:1.8rem;text-align:center;font-weight:700;text-shadow:none}
    .pos-bar{position:sticky;bottom:0;display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;padding:.6rem;border-radius:1rem;background:rgba(17,24,39,.9);color:#fff;backdrop-filter:blur(6px)}
    .pos-bar button,.pos-chip{min-height:2.75rem;min-width:2.75rem;border:0;border-radius:2rem;padding:0 1rem;cursor:pointer;touch-action:manipulation;display:inline-flex;align-items:center;gap:.3rem;background:rgba(127,127,127,.2);color:inherit}
    .pos-bar .on,.pos-chip.on{background:#2563eb;color:#fff}.pos-bar .go{background:#16a34a;color:#fff;font-weight:700}.pos-bar .go:disabled{opacity:.4}
    .pos-total{font-size:1.6rem;font-weight:700;margin-right:auto}
    .pos-row{display:flex;flex-wrap:wrap;gap:.4rem;margin:.5rem 0;align-items:center}.pos-row input,.pos-row select{min-height:2.75rem}
    .pos-done{padding:1rem;border-radius:1rem;background:rgba(22,163,74,.18);margin:.6rem 0}.pos-done b{font-size:1.8rem}
    .pos-void{opacity:.5;text-decoration:line-through}
    .pos-tile:focus-visible,.pos-chip:focus-visible,.pos-bar button:focus-visible{outline:3px solid #fbbf24}
    @media(prefers-reduced-motion:reduce){.pos-tile:active:not(.out){transform:none}}
    @media print{body.pos-print *{visibility:hidden}body.pos-print .pos-receipt,body.pos-print .pos-receipt *{visibility:visible}body.pos-print .pos-receipt{position:absolute;left:0;top:0;width:58mm;font-size:11px}}`;

  const errorText = error => ({
    '42501': '沒有權限', '23505': '已有進行中的班次', P0002: '找不到資料'
  }[error.code] || (/Insufficient stock/.test(error.message) ? '庫存不足' : /Open your own shift/.test(error.message) ? '請先開班' : error.message));

  async function load(panel, profile, isCurrent, reload, notice) {
    const db = client();
    const isAdmin = profile.account_role === 'administrator';
    const shiftId = (await db.rpc('pos_current_shift')).data;
    if (!isCurrent()) return;
    const status = node('span', '', { role: 'status' });
    const say = text => { status.textContent = text; };
    const head = node('h2', '義賣收銀');
    const guide = node('div', '', { className: 'pos-row' });
    guide.append(...model.GUIDE.map(step => { const chip = node('span', '', { className: 'pos-chip' }); chip.append(icon(step.icon), node('span', step.text)); return chip; }));

    if (!shiftId) {
      const events = (await db.from('site_content').select('id,title').eq('content_type', 'event').order('created_at', { ascending: false }).limit(50)).data || [];
      if (!isCurrent()) return;
      const form = node('form', '', { className: 'pos-row' });
      const place = node('input', '', { placeholder: '攤位／地點', maxLength: 40, required: true, ariaLabel: '攤位或地點' });
      const float = node('input', '', { type: 'number', min: 0, max: 999999, value: 0, required: true, title: '零用金（元）', ariaLabel: '零用金' });
      const event = node('select', '', { ariaLabel: '關聯活動' });
      event.append(node('option', '不關聯活動', { value: '' }), ...events.map(row => node('option', row.title, { value: row.id })));
      const open = node('button', '', { type: 'submit', className: 'pos-chip on', ariaLabel: '開班' });
      open.append(icon('storefront'), node('span', '開班'));
      form.append(place, float, event, open);
      form.addEventListener('submit', async submitEvent => {
        submitEvent.preventDefault();
        if (!isCurrent()) return;
        const { error } = await db.rpc('pos_open_shift', { p_location: place.value.trim(), p_float: Math.trunc(float.valueAsNumber) || 0, p_content_id: event.value || null });
        if (!isCurrent()) return;
        if (error) say(`✕ ${errorText(error)}`); else reload();
      });
      panel.replaceChildren(node('style', STYLE), head, guide, form, status);
      if (notice) panel.append(node('p', notice));
      if (isAdmin) {
        const alerts = (await db.rpc('pos_open_shift_alerts')).data;
        if (isCurrent() && alerts > 0) panel.append(node('p', `⚠ ${alerts} 個班次超過一天未結`));
      }
      return;
    }

    const [{ data: items }, { data: summary }] = await Promise.all([db.rpc('pos_list_items'), db.rpc('pos_shift_summary', { p_shift: shiftId })]);
    if (!isCurrent()) return;
    const list = (items || []).map(item => ({ ...item, on_hand: Number(item.on_hand) }));
    let cart = {};
    let tender = 'cash';
    let received = null;
    let requestId = null;
    let checkingOut = false;
    let summaryVersion = 0;
    const grid = node('div', '', { className: 'pos-grid' });
    const bar = node('div', '', { className: 'pos-bar' });
    const done = node('div');

    const draw = () => {
      const amount = model.total(cart, list);
      const hasItems = Object.keys(cart).length > 0;
      const cashReceived = amount === 0 ? 0 : received;
      grid.replaceChildren(...list.map(item => {
        const level = model.stockLevel(item.on_hand - (cart[item.id] || 0));
        const tile = node('button', '', { type: 'button', className: `pos-tile ${model.stockLevel(item.on_hand)}`, style: `background:${item.color}`, disabled: checkingOut || item.on_hand <= 0, ariaLabel: `${item.label} ${money(item.price)}` });
        tile.append(node('span', item.label), node('b', money(item.price)), node('span', String(item.on_hand - (cart[item.id] || 0)), { className: 'pos-badge', style: level === 'out' ? 'background:#6b7280' : '' }));
        if (cart[item.id]) tile.append(node('span', `×${cart[item.id]}`, { className: 'pos-qty' }));
        const adjust = delta => {
          if (checkingOut) return;
          const before = cart[item.id] || 0;
          cart = model.add(cart, item.id, item.on_hand, delta);
          // Keep the checkout request ID when the cart is unchanged, so retrying
          // a checkout whose response was lost cannot record a duplicate sale.
          if ((cart[item.id] || 0) !== before) requestId = null;
          draw();
        };
        tile.addEventListener('click', () => adjust(1));
        tile.addEventListener('contextmenu', event => { event.preventDefault(); adjust(-1); });
        return tile;
      }));
      bar.replaceChildren(node('span', money(amount), { className: 'pos-total' }));
      const undo = node('button', '', { type: 'button', ariaLabel: '清空', disabled: checkingOut || !hasItems });
      undo.append(icon('delete_sweep'));
      undo.addEventListener('click', () => { if (checkingOut) return; cart = {}; received = null; requestId = null; draw(); });
      bar.append(undo);
      Object.entries(model.TENDERS).forEach(([key, meta]) => {
        const chip = node('button', '', { type: 'button', className: key === tender ? 'on' : '', ariaLabel: meta.label, title: meta.label, disabled: checkingOut });
        chip.append(icon(meta.icon));
        chip.addEventListener('click', () => { if (checkingOut) return; if (tender !== key) requestId = null; tender = key; received = key === 'cash' ? received : null; draw(); });
        bar.append(chip);
      });
      if (tender === 'cash' && amount) {
        model.quickCash(amount).forEach(value => {
          const cash = node('button', money(value), { type: 'button', className: received === value ? 'on' : '', disabled: checkingOut });
          cash.addEventListener('click', () => { if (checkingOut) return; if (received !== value) requestId = null; received = value; draw(); });
          bar.append(cash);
        });
        const given = model.change(received, amount);
        if (given !== null) bar.append(node('span', `找 ${money(given)}`));
      }
      const go = node('button', '', { type: 'button', className: 'go', ariaLabel: '結帳', disabled: checkingOut || !hasItems || (tender === 'cash' && model.change(cashReceived, amount) === null) });
      go.append(icon('check_circle'), node('span', '結帳'));
      go.addEventListener('click', async () => {
        if (!isCurrent() || checkingOut || !hasItems || (tender === 'cash' && model.change(cashReceived, amount) === null)) return;
        checkingOut = true;
        summaryVersion++;
        requestId = requestId || crypto.randomUUID();
        const sold = { ...cart };
        const saleTender = tender;
        const args = { p_shift: shiftId, p_request_id: requestId, p_items: model.lines(sold), p_tender: saleTender, p_received: saleTender === 'cash' ? cashReceived : null };
        draw();
        try {
          const { data, error } = await db.rpc('pos_checkout', args);
          if (!isCurrent()) return;
          if (error) { say(`✕ ${errorText(error)}`); return; }
          const receipt = node('div', '', { className: 'pos-done pos-receipt' });
          receipt.append(node('div', `${data.receipt_no}`), node('b', money(data.total)), node('div', saleTender === 'cash' ? `找零 ${money(data.change)}` : model.TENDERS[saleTender].label));
          const print = node('button', '', { type: 'button', className: 'pos-chip', ariaLabel: '列印收據' });
          print.append(icon('print'));
          print.addEventListener('click', () => {
            document.body.classList.add('pos-print');
            try { root.print(); } finally { document.body.classList.remove('pos-print'); }
          });
          done.replaceChildren(receipt, print);
          list.forEach(item => { item.on_hand -= sold[item.id] || 0; });
          cart = {}; received = null; requestId = null;
          say('✓');
          await refreshSummary();
        } catch (error) {
          if (isCurrent()) say(`✕ ${errorText(error)}`);
        } finally {
          checkingOut = false;
          if (isCurrent()) draw();
        }
      });
      bar.append(go);
    };
    draw();

    const closeRow = node('form', '', { className: 'pos-row' });
    const counted = node('input', '', { type: 'number', min: 0, max: 9999999, required: true, placeholder: `應有現金 ${money(summary?.expected_cash)}`, ariaLabel: '清點現金' });
    const close = node('button', '', { type: 'submit', className: 'pos-chip', ariaLabel: '結班' });
    close.append(icon('lock_clock'), node('span', '結班'));
    closeRow.append(counted, close);
    closeRow.addEventListener('submit', async event => {
      event.preventDefault();
      if (!isCurrent() || checkingOut) return;
      const { data, error } = await db.rpc('pos_close_shift', { p_shift: shiftId, p_counted: Math.trunc(counted.valueAsNumber) });
      if (!isCurrent()) return;
      if (error) { say(`✕ ${errorText(error)}`); return; }
      const diff = model.variance(data.expected_cash, data.counted_cash);
      await reload(diff === 0 ? '✓ 帳實相符' : `⚠ 差額 ${diff > 0 ? '+' : ''}${money(diff)}`);
    });

    const sales = node('details');
    const renderSummary = current => {
      counted.placeholder = `應有現金 ${money(current?.expected_cash)}`;
      sales.replaceChildren(node('summary', `本班 ${current?.sale_count || 0} 筆 · 作廢 ${current?.void_count || 0}`));
      (current?.sales || []).forEach(sale => {
        const row = node('div', '', { className: `pos-row${sale.voided ? ' pos-void' : ''}` });
        row.append(node('span', `${sale.receipt_no} ${money(sale.total)}`));
        if (isAdmin && !sale.voided) {
          const reason = node('input', '', { placeholder: '作廢原因', maxLength: 100, ariaLabel: '作廢原因' });
          const button = node('button', '', { type: 'button', className: 'pos-chip', ariaLabel: '作廢' });
          button.append(icon('undo'));
          button.addEventListener('click', async () => {
            if (!isCurrent() || checkingOut) return;
            const { error } = await db.rpc('pos_void_sale', { p_sale: sale.id, p_reason: reason.value.trim() });
            if (!isCurrent()) return;
            if (error) say(`✕ ${errorText(error)}`); else reload();
          });
          row.append(reason, button);
        }
        sales.append(row);
      });
    };
    const refreshSummary = async () => {
      if (!isCurrent()) return;
      const version = ++summaryVersion;
      try {
        const { data, error } = await db.rpc('pos_shift_summary', { p_shift: shiftId });
        if (!isCurrent() || version !== summaryVersion) return;
        if (error) throw error;
        renderSummary(data);
      } catch (error) {
        if (!isCurrent() || version !== summaryVersion) return;
        counted.placeholder = '無法更新應有現金';
        sales.replaceChildren(node('summary', '無法更新班次摘要'));
        const retry = node('button', '重新載入摘要', { type: 'button', className: 'pos-chip' });
        retry.addEventListener('click', refreshSummary);
        sales.append(retry);
        say(`✕ ${errorText(error)}`);
      }
    };
    renderSummary(summary);
    const restock = node('form', '', { className: 'pos-row' });
    if (isAdmin || root.StaffAccess.canAccess(profile, 'inventory.manage')) {
      const pick = node('select', '', { ariaLabel: '補貨商品' });
      pick.append(...list.map(item => node('option', item.label, { value: item.id })));
      const qty = node('input', '', { type: 'number', min: -99999, max: 99999, required: true, placeholder: '數量（負數＝盤損）', ariaLabel: '補貨數量' });
      const add = node('button', '', { type: 'submit', className: 'pos-chip', ariaLabel: '補貨' });
      add.append(icon('add_box'));
      restock.append(pick, qty, add);
      restock.addEventListener('submit', async event => {
        event.preventDefault();
        if (!isCurrent() || checkingOut) return;
        const delta = Math.trunc(qty.valueAsNumber);
        const { error } = await db.rpc('pos_restock', { p_item: pick.value, p_delta: delta, p_reason: delta > 0 ? 'restock' : 'adjust' });
        if (!isCurrent()) return;
        if (error) say(`✕ ${errorText(error)}`); else reload();
      });
    }
    panel.replaceChildren(node('style', STYLE), head, node('p', `${summary?.location || ''}`), guide, grid, done, bar, sales, restock, closeRow, status);
    if (notice) panel.append(node('p', notice));
  }

  document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('pos');
    if (!panel || !client() || !model) return;
    let generation = 0;
    let profileIdentity = null;
    const start = (profile, notice) => {
      const current = ++generation;
      const isCurrent = () => generation === current;
      return load(panel, profile, isCurrent, message => isCurrent() ? start(profile, message) : undefined, notice);
    };
    const reset = profile => {
      generation++;
      profileIdentity = profile?.user_id || null;
      panel.replaceChildren();
      if (profile?.approval_status === 'approved' && profile.privacy_consent_at) start(profile);
    };
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    let identity;
    client().auth.onAuthStateChange((event, session) => {
      const next = session?.user?.id || null;
      if (event === 'SIGNED_OUT' || (profileIdentity ? next !== profileIdentity : identity !== undefined && next !== identity)) reset(null);
      identity = next;
    });
  });
})(window);
