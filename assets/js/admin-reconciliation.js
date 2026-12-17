(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const client = () => root.questionnaireSupabase;
  const model = root.ReconciliationModel;
  const dayFormat = value => (value ? new Date(value).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }) : '—');
  const errorText = error => root.AdminUI.errorText(error, {
    '23505': '狀態已改變，請重新整理後再確認。'
  });

  async function call(output, name, params, success) {
    root.AdminUI.setStatus(output, '處理中…');
    const { data, error } = await client().rpc(name, params);
    root.AdminUI.setStatus(output,
      error ? `未成功（${errorText(error)}）` : success || '',
      error ? 'error' : 'success');
    return error ? null : { data };
  }

  function overviewSection(panel) {
    const section = node('section', '', { id: 'reconciliation-overview' });
    const output = root.AdminUI.statusBanner(''); output.hidden = true;
    const summary = node('ul');
    const note = node('p', '待領用以問卷判讀即時計算，不另存預留，不會與實際脫節。');
    note.append(' ', root.AdminUI.help('「待領用」是已判讀、還沒登記耗用的試劑數量；可用量扣掉待領用後不足時會出現庫存警示。', '待領用說明'));
    section.append(node('h3', '對帳總覽'), note, summary, output);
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
    const section = node('section', '', { id: 'reconciliation-items' });
    const output = root.AdminUI.statusBanner(''); output.hidden = true;
    const month = node('input', '', { type: 'month' });
    const showResolved = node('input', '', { type: 'checkbox' });
    const list = node('ul');
    const label = node('label', '月份（留空為全部）');
    label.append(month);
    const resolvedLabel = node('label', '顯示已簽註項目');
    resolvedLabel.prepend(showResolved);
    const note = node('p', '簽註說明只記錄處理原因，請勿填寫姓名、電話等個人資料。');
    note.append(' ', root.AdminUI.help('「簽註」是為差異留下處理原因（例如金額已核對、時間差），不改金額本身；簽註後該項視為已處理。', '簽註說明'));
    section.append(node('h3', '待處理差異'),
      root.AdminUI.stepGuide(['看差異項目與金額', '能配對的先找配對', '其餘按「簽註不需調整」選原因'], '差異簽註步驟'),
      note, label, resolvedLabel, list, output);
    panel.append(section);

    async function resolve(item, resolved) {
      const answer = await root.AdminUI.confirmDialog({
        title: resolved ? '簽註不需調整' : '重新開啟此項目',
        message: '說明只記錄處理原因，請勿填寫姓名、電話等個人資料。',
        confirmLabel: resolved ? '簽註' : '重新開啟',
        requireReason: true,
        reasonLabel: resolved ? '為何不需調整' : '重新開啟的原因',
        chips: resolved
          ? ['金額已核對無誤', '重複紀錄', '已於其他管道處理', '時間差，次月入帳']
          : ['需重新核對', '資料有更新']
      });
      if (!answer) return;
      const note = answer.reason;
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
          const ok = await root.AdminUI.confirmDialog({
            title: '確認配對', message: `確認收據 ${item.subject} 對應問卷 #${match.response_id}？`, confirmLabel: '確認配對'
          });
          if (!ok) return;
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
      root.AdminUI.setStatus(output, total > items.length ? `共 ${total} 項，僅顯示前 ${items.length} 項；請先處理或選擇月份縮小範圍。` : `共 ${total} 項，顯示 ${Math.min(shown, items.length)} 項。`);
      if (!items.length) {
        list.replaceChildren(root.AdminUI.emptyState({
          message: month.value ? '這個月份沒有待處理差異。' : '目前沒有待處理差異。',
          hint: '差異處理完後，可到下方產生月報或月結。',
          actionLabel: '重新整理',
          onAction: load
        }));
        return;
      }
      list.replaceChildren(...items.slice(0, shown).map(item => {
        const row = node('li', '', { className: 'recon-item' });
        row.append(node('strong', model.ITEM_KINDS[item.item_kind]),
          root.AdminUI.definitionList([...model.describeItemPairs(item), ['日期', dayFormat(item.occurred_at)]]));
        if (item.resolved) {
          row.append(node('span', `已簽註：${item.note}`, { className: 'recon-meta' }));
          row.append(root.AdminUI.Button({ label: '重新開啟', onClick: () => resolve(item, false) }));
        } else {
          if (item.changed) row.append(node('span', '⚠ 內容已變動，需重新簽註', { className: 'recon-meta' }));
          row.append(root.AdminUI.Button({ label: '簽註不需調整', onClick: () => resolve(item, true) }));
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
    const output = root.AdminUI.statusBanner(''); output.hidden = true;
    const month = node('input', '', { type: 'month', value: model.latestCompletedMonth(Date.now()).slice(0, 7) });
    const view = node('button', '產生月報', { type: 'button' });
    const close = node('button', '月結', { type: 'button' });
    const print = node('button', '列印', { type: 'button' });
    const body = node('ul');
    const label = node('label', '月份');
    label.append(month);
    const note = node('p', '月報只含數量與金額。月結會儲存快照且無法撤銷；之後的簽註不會改寫快照。');
    note.append(' ', root.AdminUI.help('「月結」是把該月對帳結果定版存檔，只能結算已結束的月份；建議先處理完差異再月結。', '月結說明'));
    section.append(node('h3', '去識別化月報與月結'),
      root.AdminUI.stepGuide(['選月份產生月報', '確認未結項目', '按「月結」定版'], '月結步驟'),
      note, label, view, close, print, body, output);
    panel.append(section);

    async function fetchReport() {
      const start = model.monthStart(month.value);
      if (!start) { root.AdminUI.setStatus(output, '請選擇月份。', 'warning'); return null; }
      const result = await call(output, 'get_reconciliation_report', { p_month: start }, '');
      if (result) body.replaceChildren(...model.reportLines(result.data).map(line => node('li', line)));
      return result && { start, report: result.data };
    }
    view.addEventListener('click', fetchReport);
    print.addEventListener('click', () => {
      const win = root.open('', '_blank');
      if (!win) { root.AdminUI.setStatus(output, '無法開啟列印視窗，請允許彈出視窗。', 'warning'); return; }
      win.document.title = '去識別化月報';
      win.document.body.append(body.cloneNode(true));
      win.focus();
      win.print();
    });
    close.addEventListener('click', async () => {
      const current = await fetchReport();
      if (!current) return;
      if (!model.isCompleted(current.start, Date.now())) { root.AdminUI.setStatus(output, '只能結算已結束的月份。', 'warning'); return; }
      const open = model.openTotal(current.report);
      const ok = await root.AdminUI.confirmDialog({
        title: `確定結算 ${current.start.slice(0, 7)}？`,
        message: open > 0
          ? `仍有 ${open} 項未處理或未簽註。月結後無法撤銷，之後的簽註不會改寫快照。`
          : '月結後無法撤銷，之後的簽註不會改寫快照。',
        confirmLabel: open > 0 ? '仍要結算' : '確定月結'
      });
      if (!ok) return;
      const done = await call(output, 'close_reconciliation_month', { p_month: current.start, p_acknowledge_open: open > 0 }, '已月結。');
      if (done) { body.replaceChildren(...model.reportLines(done.data).map(line => node('li', line))); refreshOverview(); }
    });
  }

  function countsSection(panel, refreshOverview) {
    const section = node('section', '', { id: 'reconciliation-counts' });
    const output = root.AdminUI.statusBanner(''); output.hidden = true;
    const list = node('ul');
    section.append(node('h3', '庫存盤點'), node('p', '登記實際清點數量。盤點不會自動改庫存；有差異時請按「依盤點更正」留下更正紀錄。'), list, output);
    panel.append(section);
    const stateText = { never: '尚未盤點', variance: '有差異待更正', stale: '超過 35 天未盤點', ok: '盤點正常' };

    async function load() {
      const result = await call(output, 'list_stock_count_status', {}, '');
      if (!result) return;
      if (!result.data.length) {
        list.replaceChildren(root.AdminUI.emptyState({
          message: '目前沒有可盤點的試劑批次。',
          hint: '先到「試劑庫存」登記到貨入庫，再回來盤點。',
          actionLabel: '前往試劑庫存',
          onAction: () => root.AdminUI.openPanel('admin-tab-inventory')
        }));
        return;
      }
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
            const ok = await root.AdminUI.confirmDialog({
              title: '依盤點更正庫存',
              message: `依此盤點更正 ${row.lot}？目前顯示差異 ${row.variance}，實際更正數會依最新庫存紀錄計算。`,
              confirmLabel: '確定更正'
            });
            if (!ok) return;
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
      panel.append(root.AdminUI.panelHeader({
        title: '差異與月結',
        description: '處理收款與庫存差異、簽註說明，並產生月報與月結；庫存盤點也在這裡。'
      }));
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
