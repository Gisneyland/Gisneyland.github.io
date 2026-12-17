(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const client = () => root.questionnaireSupabase;
  const model = root.ReconciliationModel;
  const dayFormat = value => (value ? new Date(value).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }) : '—');
  const errorText = error => ({
    '42501': '沒有權限執行此操作。',
    '23505': '狀態已改變，請重新整理後再確認。',
    'P0002': '項目已不存在，請重新整理。',
    '22023': '輸入或狀態不符，請重新整理後核對。'
  })[error.code] || `${error.code || '錯誤'}：${error.message}`;

  async function call(output, name, params, success) {
    output.textContent = '處理中…';
    const { data, error } = await client().rpc(name, params);
    output.textContent = error ? `未成功（${errorText(error)}）` : success || '';
    return error ? null : { data };
  }

  function overviewSection(panel) {
    const section = node('section');
    const output = node('p', '', { role: 'status' });
    const summary = node('ul');
    section.append(node('h3', '對帳總覽'), node('p', '待領用以問卷判讀即時計算，不另存預留，不會與實際脫節。'), summary, output);
    panel.append(section);
    return async function load() {
      const result = await call(output, 'get_reconciliation_overview', {}, '');
      if (!result) return;
      const { data } = result;
      const kitRows = (data.kits || []).map(kit => {
        const status = model.kitStatus(kit);
        const li = node('li');
        li.append(root.AdminUI.definitionList([
          ['試劑', model.KITS[kit.kit] || kit.kit], ['可用', status.available],
          ['待登記領用', status.pending],
          ['提醒', status.shortage ? '⚠ 庫存可能不足，請補貨或核對' : null]
        ]));
        return li;
      });
      const lines = [];
      const open = Object.entries(data.open_items || {}).filter(([, count]) => count > 0);
      lines.push(open.length ? `未結項目：${open.map(([kind, count]) => `${model.ITEM_KINDS[kind]} ${count}`).join('、')}` : '未結項目：無');
      if (data.changed_items > 0) lines.push(`⚠ ${data.changed_items} 項已簽註的項目內容變動，需重新簽註`);
      if ((data.unclassified_methods || []).length) lines.push(`⚠ 尚未設定入帳方式的付款方式（不納入現金對帳）：${data.unclassified_methods.join('、')}`);
      lines.push(`未處理的盤點差異：${data.unresolved_stock_variances || 0}`);
      const closed = (data.closed_months || []).map(row => `${String(row.month).slice(0, 7)}（結帳時未結 ${row.open_items}）`);
      lines.push(`已月結：${closed.length ? closed.join('、') : '尚無'}`);
      summary.replaceChildren(...kitRows, ...lines.map(line => node('li', line)));
    };
  }

  function itemsSection(panel, refreshOverview) {
    const section = node('section');
    const output = node('p', '', { role: 'status' });
    const month = node('input', '', { type: 'month' });
    const showResolved = node('input', '', { type: 'checkbox' });
    const list = node('ul');
    const label = node('label', '月份（留空為全部）');
    label.append(month);
    const resolvedLabel = node('label', '顯示已簽註項目');
    resolvedLabel.prepend(showResolved);
    section.append(node('h3', '待處理差異'), node('p', '簽註說明只記錄處理原因，請勿填寫姓名、電話等個人資料。'), label, resolvedLabel, list, output);
    panel.append(section);

    async function resolve(item, resolved) {
      const note = root.prompt(resolved ? '請簡述為何此項目不需調整（不含個人資料）：' : '請簡述重新開啟的原因：');
      if (note === null) return;
      if (!note.trim()) { output.textContent = '請填寫說明。'; return; }
      const done = await call(output, 'set_reconciliation_resolution', {
        p_item_kind: item.item_kind, p_response_id: item.response_id, p_subject: item.subject,
        p_resolved: resolved, p_note: note.trim()
      }, '已記錄。');
      if (done) { load(); refreshOverview(); }
    }

    async function suggest(item, holder) {
      const result = await call(output, 'suggest_cash_receipt_matches', { p_receipt: item.subject }, '');
      if (!result) return;
      holder.replaceChildren();
      if (!result.data.length) { holder.textContent = '找不到金額與日期相符的問卷，請人工核對。'; return; }
      for (const match of result.data) {
        const choose = node('button', `採用：問卷 #${match.response_id}（${model.money(match.amount)}，${match.same_day ? '同一天' : `相差 ${match.days_apart} 天`}）`, { type: 'button' });
        choose.addEventListener('click', async () => {
          if (!root.confirm(`確認收據 ${item.subject} 對應問卷 #${match.response_id}？`)) return;
          const done = await call(output, 'set_screening_cash_document_link', {
            p_response_id: match.response_id, p_expected_receipt: null, p_cash_receipt: item.subject
          }, '已建立對應。');
          if (done) { load(); refreshOverview(); }
        });
        holder.append(choose);
      }
    }

    async function load() {
      const result = await call(output, 'list_reconciliation_items', {
        p_month: month.value ? model.monthStart(month.value) : null, p_include_resolved: showResolved.checked
      }, '');
      if (!result) return;
      const { items, total } = result.data;
      let shown = 50;
      const render = () => {
      output.textContent = total > items.length ? `共 ${total} 項，僅顯示前 ${items.length} 項；請先處理或選擇月份縮小範圍。` : `共 ${total} 項，顯示 ${Math.min(shown, items.length)} 項。`;
      list.replaceChildren(...items.slice(0, shown).map(item => {
        const row = node('li', '', { className: 'recon-item' });
        row.append(node('strong', model.ITEM_KINDS[item.item_kind]),
          root.AdminUI.definitionList([...model.describeItemPairs(item), ['日期', dayFormat(item.occurred_at)]]));
        if (item.resolved) {
          row.append(node('span', `已簽註：${item.note}`, { className: 'recon-meta' }));
          const reopen = node('button', '重新開啟', { type: 'button' });
          reopen.addEventListener('click', () => resolve(item, false));
          row.append(reopen);
        } else {
          if (item.changed) row.append(node('span', '⚠ 內容已變動，需重新簽註', { className: 'recon-meta' }));
          const note = node('button', '簽註不需調整', { type: 'button' });
          note.addEventListener('click', () => resolve(item, true));
          row.append(note);
          if (item.item_kind === 'receipt_unlinked') {
            const holder = node('div');
            const find = node('button', '找配對', { type: 'button' });
            find.addEventListener('click', () => suggest(item, holder));
            row.append(find, holder);
          }
        }
        return row;
      }));
      if (shown < items.length) {
        const more = node('button', `顯示更多（剩 ${items.length - shown} 項）`, { type: 'button', className: 'admin-button secondary' });
        more.addEventListener('click', () => { shown += 50; render(); });
        list.append(more);
      }
      };
      render();
    }
    month.addEventListener('change', load);
    showResolved.addEventListener('change', load);
    load();
    return load;
  }

  function reportSection(panel, refreshOverview) {
    const section = node('section');
    const output = node('p', '', { role: 'status' });
    const month = node('input', '', { type: 'month', value: model.latestCompletedMonth(Date.now()).slice(0, 7) });
    const view = node('button', '產生月報', { type: 'button' });
    const close = node('button', '月結', { type: 'button' });
    const print = node('button', '列印', { type: 'button' });
    const body = node('ul');
    const label = node('label', '月份');
    label.append(month);
    section.append(node('h3', '去識別化月報與月結'),
      node('p', '月報只含數量與金額。月結會儲存快照且無法撤銷；之後的簽註不會改寫快照。'), label, view, close, print, body, output);
    panel.append(section);

    async function fetchReport() {
      const start = model.monthStart(month.value);
      if (!start) { output.textContent = '請選擇月份。'; return null; }
      const result = await call(output, 'get_reconciliation_report', { p_month: start }, '');
      if (result) body.replaceChildren(...model.reportLines(result.data).map(line => node('li', line)));
      return result && { start, report: result.data };
    }
    view.addEventListener('click', fetchReport);
    print.addEventListener('click', () => {
      const win = root.open('', '_blank');
      if (!win) { output.textContent = '無法開啟列印視窗，請允許彈出視窗。'; return; }
      win.document.title = '去識別化月報';
      win.document.body.append(body.cloneNode(true));
      win.focus();
      win.print();
    });
    close.addEventListener('click', async () => {
      const current = await fetchReport();
      if (!current) return;
      if (!model.isCompleted(current.start, Date.now())) { output.textContent = '只能結算已結束的月份。'; return; }
      const open = model.openTotal(current.report);
      if (!root.confirm(`確定結算 ${current.start.slice(0, 7)}？結算後無法撤銷。`)) return;
      if (open > 0 && !root.confirm(`仍有 ${open} 項未處理或未簽註。確認仍要結算？`)) return;
      const done = await call(output, 'close_reconciliation_month', { p_month: current.start, p_acknowledge_open: open > 0 }, '已月結。');
      if (done) { body.replaceChildren(...model.reportLines(done.data).map(line => node('li', line))); refreshOverview(); }
    });
  }

  function countsSection(panel, refreshOverview) {
    const section = node('section');
    const output = node('p', '', { role: 'status' });
    const list = node('ul');
    section.append(node('h3', '庫存盤點'), node('p', '登記實際清點數量。盤點不會自動改庫存；有差異時請按「依盤點更正」留下更正紀錄。'), list, output);
    panel.append(section);
    const stateText = { never: '尚未盤點', variance: '有差異待更正', stale: '超過 35 天未盤點', ok: '盤點正常' };

    async function load() {
      const result = await call(output, 'list_stock_count_status', {}, '');
      if (!result) return;
      list.replaceChildren(...result.data.map(row => {
        const item = node('li');
        const state = model.countState(row, Date.now());
        const input = node('input', '', { type: 'number', min: '0', step: '1', required: true, ariaLabel: `${row.lot} 實際數量` });
        const record = node('button', '登記盤點', { type: 'button' });
        item.append(root.AdminUI.definitionList([
          ['試劑', model.KITS[row.kit]], ['批號', row.lot], ['系統數量', row.available],
          ['狀態', stateText[state]],
          ['上次盤點', row.counted_at ? `${dayFormat(row.counted_at)} 盤得 ${row.counted}` : null]
        ]), input, record);
        record.addEventListener('click', async () => {
          if (!input.reportValidity() || input.value === '') return;
          const done = await call(output, 'record_screening_stock_count', {
            p_lot_id: row.lot_id, p_counted: Number(input.value), p_request_id: root.crypto.randomUUID()
          }, '已登記盤點。');
          if (done) { load(); refreshOverview(); }
        });
        if (state === 'variance') {
          const fix = node('button', `依盤點更正（${row.variance > 0 ? '+' : ''}${row.variance}）`, { type: 'button' });
          fix.addEventListener('click', async () => {
            if (!root.confirm(`依此盤點更正 ${row.lot}？目前顯示差異 ${row.variance}，實際更正數會依最新庫存紀錄計算。`)) return;
            const done = await call(output, 'apply_screening_stock_count', {
              p_count_id: row.count_id
            }, '已更正庫存。');
            if (done) { load(); refreshOverview(); }
          });
          item.append(fix);
        }
        return item;
      }));
    }
    load();
  }

  document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('reconciliation');
    if (!panel || !client()) return;
    function reset(profile) {
      panel.replaceChildren();
      const approved = profile?.approval_status === 'approved' && profile.privacy_consent_at;
      if (!approved) return;
      const isAdmin = profile.account_role === 'administrator';
      let refresh = () => {};
      if (isAdmin) {
        const load = overviewSection(panel);
        refresh = load;
        itemsSection(panel, load);
        reportSection(panel, load);
        load();
      }
      if (root.StaffAccess.canAccess(profile, 'inventory.manage')) countsSection(panel, () => refresh());
    }
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    client().auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') reset(null); });
  });
})(window);
