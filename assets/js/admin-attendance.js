(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const can = (profile, permission) => root.StaffAccess.canAccess(profile, permission);
  const client = () => root.questionnaireSupabase;
  const local = value => new Date(`${value}:00+08:00`).toISOString();
  const model = root.AttendanceModel;

  function labelled(text, input) {
    const wrapper = node('label', text);
    wrapper.append(input);
    return wrapper;
  }

  // Map backend errors to plain language; keep the code for support.
  function errorText(error) {
    if (/not available for check-in/i.test(String(error?.message || ''))) {
      const text = '此活動場次目前無法建立簽到入口，請確認活動日期與場次是否正確。';
      return error?.code ? `${text}（代碼 ${error.code}）` : text;
    }
    const known = root.AdminUI.errorText(error, {
      '22023': '此活動場次目前無法建立簽到入口，請確認活動日期與場次是否正確。',
      '23505': '資料重複，請確認是否已建立過。'
    });
    return error?.code && !known.includes('代碼') ? `${known}（代碼 ${error.code}）` : known;
  }

  async function run(output, task, success) {
    output.textContent = '處理中…';
    const { error } = await task();
    output.textContent = error ? errorText(error) : success;
    return !error;
  }

  function qrCanvas(url) {
    const canvas = node('canvas');
    root.QrCode.draw(canvas, url, 4);
    canvas.style.cssText = 'width:160px;height:160px;display:block';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', '簽到 QR Code');
    const wrapper = node('div');
    const download = node('button', '下載 QR Code', { type: 'button' });
    download.addEventListener('click', () => {
      const big = node('canvas');
      root.QrCode.draw(big, url, 10);
      node('a', '', { href: big.toDataURL('image/png'), download: 'checkin-qr.png' }).click();
    });
    wrapper.append(canvas, download);
    return wrapper;
  }

  function sessionsSection(panel, profile) {
    const section = node('section');
    const output = node('p', '', { role: 'status' });
    const list = node('ul');
    const events = node('select');
    const date = node('input', '', { type: 'date', required: true });
    const opens = node('input', '', { type: 'datetime-local', required: true });
    const closes = node('input', '', { type: 'datetime-local', required: true });
    const form = node('form');
    form.append(labelled('活動', events), labelled('原定場次日期（改期時仍填原日期）', date), labelled('簽到開始', opens),
      labelled('簽到結束', closes), node('button', '建立／更新簽到入口', { type: 'submit', className: 'admin-button' }));
    const reasonInput = node('input', '', { maxLength: 500, placeholder: '申請刪除原因' });
    const sessionSearch = node('input', '', { type: 'search', placeholder: '搜尋活動、日期或簽到者姓名', ariaLabel: '搜尋簽到場次' });
    let sessionRows = null; // { sessions, records, names } for search re-render
    const approvals = node('ul', '', { id: 'attendance-approvals' });
    const expiring = node('ul');
    const tabLabelFull = document.querySelector('#admin-tab-attendance .admin-tab-label-full');
    const tabLabelShort = document.querySelector('#admin-tab-attendance .admin-tab-label-short');
    let eventRows = new Map();
    let defaultsRun = 0;

    // Defaults follow the selected event so most check-ins need one click.
    async function applyDefaults(resetDate) {
      const current = ++defaultsRun;
      const event = eventRows.get(events.value);
      if (!event) return;
      if (resetDate || !date.value) date.value = event.event_start || '';
      if (!date.value) return;
      let override;
      if (root.SiteCalendarModel.isRecurring(event)) {
        const result = await client().from('site_content_occurrences').select('series_id,occurrence_date,is_cancelled,fields')
          .eq('series_id', events.value).eq('occurrence_date', date.value).maybeSingle();
        if (current !== defaultsRun) return;
        if (result.error) {
          opens.value = ''; closes.value = '';
          output.textContent = '無法讀取場次變更，請手動設定簽到時間。';
          return;
        }
        override = result.data;
      }
      const effective = root.SiteCalendarModel.isRecurring(event)
        ? root.SiteCalendarModel.instanceRecord(event, date.value, override) : event;
      const effectiveDate = !effective.is_all_day && effective.event_start_at
        ? root.SiteCalendarModel.dateKey(effective.event_start_at) : effective.event_start;
      const window = model.defaultWindow(effective, effectiveDate || date.value);
      opens.value = window.opens;
      closes.value = window.closes;
    }
    events.addEventListener('change', () => applyDefaults(true));
    date.addEventListener('change', () => applyDefaults(false));
    opens.addEventListener('input', () => { defaultsRun += 1; });
    closes.addEventListener('input', () => { defaultsRun += 1; });

    function deletionButton(ids, reason, label) {
      const button = node('button', label, { type: 'button' });
      button.addEventListener('click', async () => {
        if (!ids().length || !reason().trim()) { output.textContent = '請勾選紀錄並填寫原因。'; return; }
        if (await run(output, () => client().rpc('request_attendance_deletion', { p_record_ids: ids(), p_reason: reason() }), '已送出刪除申請，待另一位管理員簽核。')) load();
      });
      return button;
    }

    // Sessions collapse into <details> with search (#109 工作包6): up to
    // 50 sessions used to render every QR code + attendee list expanded.
    // QR canvases are drawn lazily on first open.
    function renderSessions() {
      if (!sessionRows) return;
      const { sessions, records, names } = sessionRows;
      if (!sessions.length) {
        list.replaceChildren(root.AdminUI.emptyState({
          message: '尚未建立任何簽到入口。',
          hint: '選好活動與場次日期後按「建立／更新簽到入口」，QR Code 會直接顯示在這裡。',
          actionLabel: '建立簽到入口',
          onAction: () => events.focus()
        }));
        return;
      }
      const query = sessionSearch.value.trim().toLowerCase();
      const visible = sessions.filter(session => {
        if (!query) return true;
        const haystack = [names.get(session.series_id) || '', session.occurrence_date,
          ...records.filter(record => record.session_id === session.id)
            .flatMap(record => [record.attendee_name, record.organization || ''])]
          .join(' ').toLowerCase();
        return haystack.includes(query);
      });
      if (!visible.length) {
        list.replaceChildren(root.AdminUI.emptyState({
          message: `沒有符合「${sessionSearch.value.trim()}」的簽到場次。`,
          hint: '可搜尋活動名稱、場次日期或簽到者姓名。'
        }));
        return;
      }
      // Preserve deletion checkboxes across search re-renders.
      const checkedIds = new Set([...list.querySelectorAll('input[type="checkbox"]:checked')].map(box => box.value));
      list.replaceChildren(...visible.map((session, index) => {
        const sessionRecords = records.filter(record => record.session_id === session.id);
        const item = node('li');
        const details = node('details', '', { className: 'attendance-session' });
        const summary = node('summary',
          `${names.get(session.series_id) || '活動'} ${session.occurrence_date}｜已簽到 ${sessionRecords.length} 人${session.is_valid ? '' : '（場次已變更，請重新設定簽到入口）'}`);
        const url = new URL('../checkin/', document.baseURI);
        url.searchParams.set('t', session.entry_token);
        const qrSlot = node('div', '', { className: 'attendance-qr-slot' });
        const drawQr = () => { if (!qrSlot.childNodes.length) qrSlot.append(qrCanvas(url.href)); };
        details.addEventListener('toggle', () => { if (details.open) drawQr(); });
        const sub = node('ul');
        sessionRecords.forEach(record => {
          const box = node('input', '', { type: 'checkbox', value: record.id, checked: checkedIds.has(record.id) });
          const row = node('li');
          row.append(box, ` ${record.attendee_name}${record.organization ? `（${record.organization}）` : ''}`);
          sub.append(row);
        });
        details.append(summary, node('a', '簽到網址', { href: url.href }), qrSlot, sub,
          deletionButton(() => [...sub.querySelectorAll('input:checked')].map(box => box.value), () => reasonInput.value, '申請刪除勾選紀錄'));
        // First session (or search matches) open so the common case is one glance.
        if (query || index === 0) { details.open = true; drawQr(); }
        item.append(details);
        return item;
      }));
    }
    let sessionSearchTimer = 0;
    sessionSearch.addEventListener('input', () => {
      window.clearTimeout(sessionSearchTimer);
      sessionSearchTimer = window.setTimeout(renderSessions, 200);
    });

    async function load() {
      const [titles, sessions, records, requests, due] = await Promise.all([
        client().from('site_content').select('id,title,content_type,event_start,event_end,event_start_at,event_end_at,is_all_day,recurrence_frequency').eq('content_type', 'event').order('title'),
        client().from('event_attendance_sessions').select('id,series_id,occurrence_date,entry_token,is_valid').order('occurrence_date', { ascending: false }).limit(50),
        client().from('event_attendance_records').select('id,session_id,attendee_name,organization,checked_in_at').order('checked_in_at', { ascending: false }).limit(500),
        client().from('attendance_deletion_requests').select('*').eq('status', 'pending'),
        client().from('event_attendance_records').select('id,attendee_name,retain_until,session_id').lte('retain_until', model.expiringBefore(60)).order('retain_until').limit(500)
      ]);
      if (titles.error || sessions.error || records.error || requests.error || due.error) {
        output.textContent = '暫時無法讀取簽到資料，人工簽到仍可使用；若持續發生，請聯絡管理員確認系統已更新。';
        return;
      }
      const previous = events.value;
      eventRows = new Map(titles.data.map(row => [row.id, row]));
      // Upcoming events first (soonest on top), past events after.
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
      const sorted = [...titles.data].sort((a, b) => {
        const aPast = (a.event_end || a.event_start || '') < today;
        const bPast = (b.event_end || b.event_start || '') < today;
        if (aPast !== bPast) return aPast ? 1 : -1;
        return aPast
          ? String(b.event_start || '').localeCompare(String(a.event_start || ''))
          : String(a.event_start || '9999').localeCompare(String(b.event_start || '9999'));
      });
      events.replaceChildren(...sorted.map(row => node('option',
        `${row.event_start ? `${row.event_start} ` : ''}${row.title}${(row.event_end || row.event_start || '') < today ? '（已結束）' : ''}`,
        { value: row.id })));
      if (eventRows.has(previous)) events.value = previous;
      if (!opens.value) applyDefaults(true);
      const names = new Map(titles.data.map(row => [row.id, row.title]));
      const sessionOf = new Map(sessions.data.map(row => [row.id, row]));
      sessionRows = { sessions: sessions.data, records: records.data, names };
      renderSessions();

      const pendingIds = new Set(requests.data.flatMap(row => row.record_ids));
      const dueRows = due.data.filter(row => !pendingIds.has(row.id));
      expiring.replaceChildren(...dueRows.map(row => {
        const item = node('li');
        const box = node('input', '', { type: 'checkbox', value: row.id, checked: true });
        const session = sessionOf.get(row.session_id);
        item.append(box, ` ${row.attendee_name}｜${names.get(session?.series_id) || '活動'} ${session?.occurrence_date || ''}｜保存至 ${row.retain_until}`);
        return item;
      }));
      if (dueRows.length) {
        expiring.append(node('li', '', {}));
        expiring.lastChild.append(deletionButton(() => [...expiring.querySelectorAll('input:checked')].map(box => box.value),
          () => '保存期限屆滿，依年度結案後申請刪除', '申請刪除勾選的到期紀錄（仍須另一位管理員簽核）'));
      } else {
        expiring.replaceChildren(root.AdminUI.emptyState({
          message: '60 天內沒有到期的簽到紀錄。',
          hint: '紀錄到期前 60 天會出現在這裡，到期不會自動刪除。'
        }));
      }

      if (can(profile, 'staff.manage')) {
        const others = requests.data.filter(row => row.requested_by !== profile.user_id);
        if (tabLabelFull) tabLabelFull.textContent = others.length ? `簽到與文件（${others.length}）` : '簽到與文件';
        if (tabLabelShort) tabLabelShort.textContent = others.length ? `簽到文件（${others.length}）` : '簽到文件';
        if (!requests.data.length) {
          approvals.replaceChildren(root.AdminUI.emptyState({
            message: '目前沒有待簽核的刪除申請。',
            hint: '有人申請刪除簽到紀錄時會出現在這裡，需由另一位管理員簽核。'
          }));
        } else approvals.replaceChildren(...requests.data.map(row => {
          const mine = row.requested_by === profile.user_id;
          const item = node('li', `${row.record_ids.length} 筆｜${row.reason}${mine ? '｜由您申請，須由另一位管理員簽核' : ''}`);
          const decide = (approve, text) => {
            const button = node('button', text, { type: 'button', disabled: mine });
            button.addEventListener('click', async () => {
              if (approve) {
                const ok = await root.AdminUI.confirmDialog({
                  title: '核准刪除', message: '核准後將永久刪除這些簽到紀錄，無法復原。', confirmLabel: '核准刪除'
                });
                if (!ok) return;
              }
              if (await run(output, () => client().rpc('decide_attendance_deletion', { p_request_id: row.id, p_approve: approve, p_note: null }), '已完成簽核。')) load();
            });
            return button;
          };
          item.append(' ', decide(true, '核准刪除'), decide(false, '駁回'));
          return item;
        }));
      }
      return sessions.data;
    }
    const created = node('div', '', { className: 'attendance-created', hidden: true });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const seriesId = events.value;
      const occurrence = date.value;
      if (!await run(output, () => client().rpc('open_attendance_session', {
        p_series_id: seriesId, p_date: occurrence, p_opens_at: local(opens.value), p_closes_at: local(closes.value)
      }), '簽到入口已建立／更新，QR Code 在下方。')) return;
      const sessions = await load();
      const session = (sessions || []).find(row => row.series_id === seriesId && row.occurrence_date === occurrence);
      if (!session) return;
      const url = new URL('../checkin/', document.baseURI);
      url.searchParams.set('t', session.entry_token);
      const copy = root.AdminUI.Button({ label: '複製簽到連結', onClick: async () => {
        try { await navigator.clipboard.writeText(url.href); output.textContent = '✓ 已複製簽到連結'; }
        catch { output.textContent = url.href; }
      } });
      created.replaceChildren(
        node('p', `✓ ${eventRows.get(seriesId)?.title || '活動'} ${occurrence} 簽到入口已就緒：`),
        node('a', url.href, { href: url.href }), qrCanvas(url.href), copy);
      created.hidden = false;
      created.scrollIntoView({ block: 'nearest' });
    });
    section.append(node('h3', '電子簽到'),
      root.AdminUI.stepGuide(['選活動與場次日期', '確認簽到起訖時間後建立', '複製 QR Code 或連結分享給參加者'], '建立簽到步驟'),
      node('p', '紀錄預設保存三年；刪除須經另一位管理員簽核。', { className: 'admin-section-note' }),
      form, created, labelled('搜尋簽到場次', sessionSearch), labelled('申請刪除原因（勾選紀錄後申請刪除時填寫）', reasonInput), list,
      node('h4', '即將到期的簽到紀錄'),
      node('p', '到期不會自動刪除。', { className: 'admin-section-note' }), expiring);
    if (can(profile, 'staff.manage')) section.append(node('h4', '待簽核刪除申請'), approvals);
    section.append(output);
    panel.append(section);
    load();
  }

  function fieldEditor() {
    const element = node('fieldset');
    const list = node('div');
    const typeNames = { text: '文字', date: '日期', textarea: '多行文字' };
    function addRow(initial = {}) {
      const row = node('div');
      const key = node('input', '', { maxLength: 40, placeholder: '代碼，例如 event_title', value: initial.key || '' });
      const label = node('input', '', { maxLength: 80, placeholder: '顯示名稱', value: initial.label || '' });
      const type = node('select');
      model.TYPES.forEach(name => type.append(node('option', typeNames[name], { value: name })));
      type.value = initial.type || 'text';
      const required = node('input', '', { type: 'checkbox', checked: Boolean(initial.required) });
      const prefill = node('select');
      prefill.append(node('option', '不預填', { value: '' }));
      Object.entries(model.PREFILLS).forEach(([value, text]) => prefill.append(node('option', `預填：${text}`, { value })));
      prefill.value = initial.prefill || '';
      const remove = node('button', '移除', { type: 'button' });
      remove.addEventListener('click', () => row.remove());
      row.append(key, label, type, labelled('必填', required), prefill, remove);
      row.value = () => ({ key: key.value, label: label.value, type: type.value, required: required.checked, prefill: prefill.value });
      list.append(row);
    }
    addRow({ key: 'event_title', label: '活動名稱', type: 'text', required: true, prefill: 'event_title' });
    const add = node('button', '新增欄位', { type: 'button' });
    add.addEventListener('click', () => addRow());
    element.append(node('legend', '欄位（可預填活動名稱、日期、地點與簽到人數）'), list, add);
    return { element, rows: () => [...list.children].map(row => row.value()) };
  }

  function documentsSection(panel, profile, refreshSigned) {
    const section = node('section');
    const output = node('p', '', { role: 'status' });
    const select = node('select');
    const events = node('select');
    const fields = node('div');
    const form = node('form');
    const canvas = node('canvas', '', {
      width: 600, height: 200, role: 'img', ariaLabel: '簽名畫布（請在框內簽名）'
    });
    canvas.style.cssText = 'width:100%;max-width:600px;border:1px solid var(--border)';
    const pad = root.SignaturePad.create(canvas);
    const method = node('select');
    method.append(node('option', '電子簽名', { value: 'electronic' }), node('option', '紙本親簽後掃描留存', { value: 'paper_scan' }));
    const clear = node('button', '清除簽名', { type: 'button' });
    clear.addEventListener('click', () => pad.clear());
    const occurrence = node('input', '', { type: 'date' });
    form.append(labelled('範本', select), labelled('相關活動（選填；選後自動預填欄位）', events),
      labelled('場次日期（預填日期與簽到人數用）', occurrence), fields,
      node('p', '簽名（請在下方框內簽名）', { className: 'signature-label' }), canvas, clear,
      labelled('簽署方式', method), node('button', '簽署並留存', { type: 'submit' }));
    let templates = [];
    let eventRows = new Map();
    let prefillRun = 0;

    // Fills only untouched inputs, and only from the selected event; staff can still edit every value.
    async function applyPrefill() {
      const current = ++prefillRun;
      const template = templates.find(row => row.id === select.value);
      const event = eventRows.get(events.value);
      if (!template || !event) return;
      let attendanceCount;
      if (template.fields.some(field => field.prefill === 'attendance_count')) {
        const { data } = await client().rpc('get_event_attendance_count', { p_event_id: event.id, p_date: occurrence.value || null });
        attendanceCount = data ?? '';
      }
      if (current !== prefillRun) return;
      template.fields.filter(field => field.prefill).forEach(field => {
        const input = fields.querySelector(`[name="${field.key}"]`);
        if (input && !input.dataset.touched) input.value = model.prefillValue(field, { event, date: occurrence.value, attendanceCount });
      });
    }

    function draw() {
      const template = templates.find(row => row.id === select.value);
      fields.replaceChildren(...(template?.fields || []).map(field => {
        const input = node(field.type === 'textarea' ? 'textarea' : 'input', '', {
          name: field.key, required: Boolean(field.required), type: field.type === 'date' ? 'date' : 'text'
        });
        input.addEventListener('input', () => { input.dataset.touched = '1'; });
        return labelled(field.label, input);
      }));
      applyPrefill();
    }
    select.addEventListener('change', draw);
    events.addEventListener('change', () => {
      occurrence.value = eventRows.get(events.value)?.event_start || '';
      applyPrefill();
    });
    occurrence.addEventListener('change', applyPrefill);

    async function load() {
      const [found, titles] = await Promise.all([
        client().from('health_document_templates').select('*').eq('is_disabled', false).order('authority').order('name').order('version', { ascending: false }),
        client().from('site_content').select('id,title,event_start,location').eq('content_type', 'event').order('title')
      ]);
      if (found.error) { output.textContent = '暫時無法讀取文件範本，人工處理仍可使用；若持續發生，請聯絡管理員確認系統已更新。'; return; }
      templates = found.data;
      select.replaceChildren(...templates.map(row => node('option', `${row.authority}｜${row.name} v${row.version}`, { value: row.id })));
      fileForm?.refreshTargets();
      loadFiles();
      eventRows = new Map((titles.data || []).map(row => [row.id, row]));
      events.replaceChildren(node('option', '（無）', { value: '' }), ...(titles.data || []).map(row => node('option', row.title, { value: row.id })));
      draw();
    }
    const fileList = node('ul');
    const bucket = 'health-document-files';
    const allowedTypes = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' };

    async function loadFiles() {
      const { data, error } = await client().from('health_template_files')
        .select('id,template_id,kind,storage_path,original_name').order('created_at', { ascending: false });
      if (error) return;
      const names = new Map(templates.map(row => [row.id, `${row.authority}｜${row.name} v${row.version}`]));
      fileList.replaceChildren(...data.map(row => {
        const item = node('li', `${names.get(row.template_id) || '範本'}｜表單｜${row.original_name} `);
        const open = node('button', '下載', { type: 'button' });
        open.addEventListener('click', async () => {
          const { data: signed, error: failure } = await client().storage.from(bucket).createSignedUrl(row.storage_path, 60);
          if (failure) output.textContent = '無法取得檔案連結。';
          else window.open(signed.signedUrl, '_blank', 'noopener');
        });
        item.append(open);
        return item;
      }));
    }

    function fileSection() {
      const upload = node('form');
      const target = node('select');
      const file = node('input', '', { type: 'file', required: true, accept: 'application/pdf,image/png,image/jpeg' });
      const refresh = () => target.replaceChildren(...templates.map(row => node('option', `${row.authority}｜${row.name} v${row.version}`, { value: row.id })));
      upload.refreshTargets = refresh;
      upload.append(node('h4', '上傳空白表單'),
        node('p', '私有儲存，上傳後不可覆寫。', { className: 'admin-section-note' }),
        labelled('範本', target),
        labelled('檔案（5 MB 以內）', file), node('button', '上傳', { type: 'submit', className: 'admin-button' }));
      upload.addEventListener('submit', async event => {
        event.preventDefault();
        const chosen = file.files[0];
        const extension = allowedTypes[chosen?.type];
        if (!chosen || !extension || chosen.size > 5 * 1024 * 1024 || !target.value) {
          output.textContent = '請選擇 5 MB 以內的 PDF、PNG 或 JPG 檔。';
          return;
        }
        const path = `forms/${target.value}/${crypto.randomUUID()}.${extension}`;
        output.textContent = '上傳中…';
        const stored = await client().storage.from(bucket).upload(path, chosen, { contentType: chosen.type, upsert: false });
        if (stored.error) { output.textContent = '上傳未成功。'; return; }
        if (await run(output, () => client().from('health_template_files').insert({
          template_id: target.value, kind: 'form', storage_path: path,
          original_name: chosen.name.slice(0, 200), mime_type: chosen.type, size_bytes: chosen.size
        }), '檔案已上傳。')) { upload.reset(); loadFiles(); }
      });
      fileForm = upload;
      return upload;
    }
    let fileForm;

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!form.reportValidity() || !select.value) return;
      const values = Object.fromEntries([...fields.querySelectorAll('input,textarea')].map(input => [input.name, input.value]));
      if (await run(output, () => client().rpc('sign_health_document', {
        p_template_id: select.value, p_event_id: events.value || null, p_values: values,
        p_signature: pad.toDataURL(), p_method: method.value
      }), '已簽署並留存；範本之後改版不會影響此文件。')) { form.reset(); pad.clear(); draw(); refreshSigned(); }
    });
    section.append(node('h3', '衛生局文件簽署'),
      node('p', '尚未確認電子簽署被接受前，請維持紙本或人工處理。', { className: 'admin-section-note' }), form);

    if (can(profile, 'staff.manage')) {
      const add = node('form');
      const authority = node('input', '', { required: true, maxLength: 80 });
      const name = node('input', '', { required: true, maxLength: 120 });
      const version = node('input', '', { type: 'number', min: 1, value: 1, required: true });
      const effective = node('input', '', { type: 'date', required: true });
      const editor = fieldEditor();
      const orientation = node('select');
      orientation.append(node('option', '直式', { value: 'portrait' }), node('option', '橫式', { value: 'landscape' }));
      const columns = node('select');
      columns.append(node('option', '單欄', { value: '1' }), node('option', '雙欄', { value: '2' }));
      const signaturePosition = node('select');
      signaturePosition.append(node('option', '簽名靠左', { value: 'left' }), node('option', '簽名置中', { value: 'center' }), node('option', '簽名靠右', { value: 'right' }));
      const header = node('input', '', { maxLength: 200 });
      const footer = node('input', '', { maxLength: 200 });
      add.append(node('h4', '新增範本版本（已簽署文件不受影響）'), labelled('適用單位', authority), labelled('文件名稱', name),
        labelled('版本', version), labelled('生效日', effective), editor.element,
        labelled('紙張方向', orientation), labelled('欄數', columns), labelled('簽名位置', signaturePosition),
        labelled('頁首文字', header), labelled('頁尾文字', footer), node('button', '新增版本', { type: 'submit' }));
      add.addEventListener('submit', async event => {
        event.preventDefault();
        let parsed;
        try { parsed = model.buildFields(editor.rows()); } catch (error) { output.textContent = error.message; return; }
        if (await run(output, () => client().from('health_document_templates').insert({
          authority: authority.value, name: name.value, version: version.valueAsNumber,
          effective_from: effective.value, fields: parsed,
          layout: { orientation: orientation.value, columns: columns.value, signature_position: signaturePosition.value, header: header.value, footer: footer.value }
        }), '範本已新增。')) load();
      });
      section.append(add, fileSection());
    }
    section.append(fileList);
    section.append(output);
    panel.append(section);
    load();
  }

  const jpegBytes = canvas => new Promise((resolve, reject) => canvas.toBlob(
    blob => (blob ? blob.arrayBuffer().then(buffer => resolve(new Uint8Array(buffer)), reject) : reject(new Error('render'))), 'image/jpeg', 0.92));
  const loadImage = url => new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = url;
  });

  // Draws the document on an A4 canvas (2 px per CSS px). The stamp goes in a fixed corner and is captioned as an electronic seal.
  function renderCanvas(doc, voided, signature, hasStamp) {
    const layout = doc.template_snapshot.layout || {};
    const landscape = layout.orientation === 'landscape';
    const width = (landscape ? 1123 : 794) * 2;
    const height = (landscape ? 794 : 1123) * 2;
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000';
    const margin = 120;
    const bottom = hasStamp ? height - margin - 340 : height - margin;
    let y = margin;
    const reserve = amount => {
      if (y + amount > bottom) throw new Error('PDF_OVERFLOW');
    };
    const line = (text, size, bold, x = margin, lineWidth = width - margin * 2) => {
      ctx.font = `${bold ? 'bold ' : ''}${size}px "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif`;
      for (let rest of String(text).split(/\r\n|\r|\n/)) {
        do {
          let count = rest.length;
          while (count > 1 && ctx.measureText(rest.slice(0, count)).width > lineWidth) count -= 1;
          if (count && ctx.measureText(rest.slice(0, count)).width > lineWidth) throw new Error('PDF_OVERFLOW');
          reserve(size * 1.5);
          y += size * 1.5;
          ctx.fillText(rest.slice(0, count), x, y);
          rest = rest.slice(count);
        } while (rest);
      }
    };
    const snapshot = doc.template_snapshot;
    if (layout.header) line(layout.header, 32);
    line(`${snapshot.authority}｜${snapshot.name}（v${snapshot.version}）`, 52, true);
    if (voided) line(`已作廢：${voided.reason}`, 36, true);
    if (layout.columns === '2') {
      const gap = 40;
      const columnWidth = (width - margin * 2 - gap) / 2;
      for (let i = 0; i < snapshot.fields.length; i += 2) {
        const rowStart = y;
        let rowEnd = y;
        snapshot.fields.slice(i, i + 2).forEach((field, column) => {
          y = rowStart;
          line(`${field.label}：${doc.field_values[field.key] || ''}`, 36, false,
            margin + column * (columnWidth + gap), columnWidth);
          rowEnd = Math.max(rowEnd, y);
        });
        y = rowEnd;
      }
    } else {
      snapshot.fields.forEach(field => line(`${field.label}：${doc.field_values[field.key] || ''}`, 36));
    }
    line(`簽署方式：${doc.signing_method === 'electronic' ? '電子簽名' : '紙本親簽後掃描留存'}`, 32);
    line(`簽署時間：${new Date(doc.signed_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}`, 32);
    line(`文件編號：${doc.id}`, 28);
    if (signature) {
      const signatureWidth = Math.min(600, width - margin * 2);
      const signatureHeight = 200;
      reserve(signatureHeight + 20);
      const x = layout.signature_position === 'right' ? width - margin - signatureWidth
        : layout.signature_position === 'center' ? (width - signatureWidth) / 2 : margin;
      ctx.drawImage(signature, x, y + 20, signatureWidth, signatureHeight);
      y += signatureHeight + 20;
    }
    if (layout.footer) line(layout.footer, 28);
    return { canvas, ctx, width, height, margin, y };
  }

  async function exportPdf(doc, voided, profileId, output) {
    // Only the signer's own stamp may seal a document; anyone else exports it unstamped.
    // Voided documents export unstamped: record_stamp_use rejects them, and the
    // retained copy must stay downloadable.
    const stampRow = !voided && doc.signed_by === profileId
      ? (await client().from('staff_stamps').select('storage_path').eq('owner_id', profileId).eq('is_active', true).maybeSingle()).data
      : null;
    let stampImage = null;
    if (stampRow) {
      const { data: signed } = await client().storage.from('health-document-files').createSignedUrl(stampRow.storage_path, 60);
      if (signed) stampImage = await loadImage(signed.signedUrl).catch(() => null);
      if (!stampImage) { output.textContent = '無法讀取您的印章，未產生 PDF。'; return; }
    }
    let signature = null;
    if (doc.signature) {
      if (typeof doc.signature !== 'string' || !doc.signature.startsWith(pngPrefix)) {
        output.textContent = '簽名格式無效，未產生 PDF。'; return;
      }
      signature = await loadImage(doc.signature).catch(() => null);
      if (!signature) { output.textContent = '無法讀取簽名，未產生 PDF。'; return; }
    }
    let page;
    try { page = renderCanvas(doc, voided, signature, Boolean(stampImage)); }
    catch (error) {
      if (error.message !== 'PDF_OVERFLOW') throw error;
      output.textContent = '文件內容超過單頁 PDF 範圍，請使用輸出／列印功能。'; return;
    }
    if (stampImage) {
      const size = 280;
      const x = page.width - page.margin - size;
      const y = page.height - page.margin - size - 60;
      page.ctx.drawImage(stampImage, x, y, size, size);
      page.ctx.font = '28px "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif';
      page.ctx.fillStyle = '#000';
      page.ctx.fillText(`電子用印｜${new Date().toLocaleDateString('zh-TW')}`, x, y + size + 40);
    }
    const pdf = root.HealthPdf.build(await jpegBytes(page.canvas), page.width, page.height,
      page.width > page.height ? 842 : 595, page.width > page.height ? 595 : 842);
    if (stampImage) {
      const { error } = await client().rpc('record_stamp_use', { p_document_id: doc.id });
      if (error) { output.textContent = '無法登記用印，未產生 PDF。'; return; }
    }
    const link = node('a', '', { href: URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' })), download: `${doc.id}.pdf` });
    link.click();
    URL.revokeObjectURL(link.href);
    output.textContent = stampImage ? '已產生 PDF 並套用您的印章（已登記用印）。'
      : voided ? '已產生 PDF（文件已作廢，未用印）。'
      : (doc.signed_by === profileId ? '已產生 PDF（您尚未被指派印章，未用印）。' : '已產生 PDF（您不是此文件的簽署人，未用印）。');
  }

  async function stampSection(panel) {
    const section = node('section');
    const output = node('p', '', { role: 'status' });
    const staff = node('select');
    const file = node('input', '', { type: 'file', required: true, accept: 'image/png,image/jpeg' });
    const form = node('form');
    form.append(node('h3', '工作人員印章'),
      node('p', '綁定個人；僅本人匯出 PDF 時套用，每次用印皆留紀錄。', { className: 'admin-section-note' }),
      labelled('工作人員', staff), labelled('印章圖檔（PNG／JPG，5 MB 以內）', file),
      node('button', '指派印章', { type: 'submit', className: 'admin-button' }));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const chosen = file.files[0];
      const extension = { 'image/png': 'png', 'image/jpeg': 'jpg' }[chosen?.type];
      if (!extension || chosen.size > 5 * 1024 * 1024 || !staff.value) { output.textContent = '請選擇 5 MB 以內的 PNG 或 JPG。'; return; }
      const path = `stamps/${staff.value}/${crypto.randomUUID()}.${extension}`;
      output.textContent = '上傳中…';
      if ((await client().storage.from('health-document-files').upload(path, chosen, { contentType: chosen.type, upsert: false })).error) {
        output.textContent = '上傳未成功。';
        return;
      }
      const retired = await client().from('staff_stamps').update({ is_active: false }).eq('owner_id', staff.value).eq('is_active', true);
      if (retired.error) { output.textContent = '無法停用舊印章。'; return; }
      if (await run(output, () => client().from('staff_stamps').insert({ owner_id: staff.value, storage_path: path }), '印章已指派。')) form.reset();
    });
    section.append(form, output);
    panel.append(section);
    const { data } = await client().from('admin_profiles').select('user_id,nickname').eq('approval_status', 'approved').order('nickname');
    staff.replaceChildren(...(data || []).map(row => node('option', row.nickname || row.user_id, { value: row.user_id })));
  }

  const pngPrefix = 'data:image/png;base64,';

  // Fixed print layout built with textContent only; signatures render solely from PNG data URLs.
  function printDocument(doc, voided, existingWin) {
    const win = existingWin || window.open('', '_blank');
    if (!win) return false;
    const page = win.document;
    const layout = doc.template_snapshot.layout || {};
    const style = page.createElement('style');
    style.textContent = `@page { size: A4 ${layout.orientation === 'landscape' ? 'landscape' : 'portrait'}; }
      .fields { display: grid; grid-template-columns: repeat(${layout.columns === '2' ? 2 : 1}, minmax(0, 1fr)); column-gap: 20px; }
      .fields p { overflow-wrap: anywhere; }
      .signature { text-align: ${['center', 'right'].includes(layout.signature_position) ? layout.signature_position : 'left'}; }`;
    page.head.append(style);
    page.title = `${doc.template_snapshot.authority} ${doc.template_snapshot.name}`;
    const add = (tag, text) => page.body.append(Object.assign(page.createElement(tag), { textContent: text }));
    if (layout.header) add('p', layout.header);
    add('h1', `${doc.template_snapshot.authority}｜${doc.template_snapshot.name}（v${doc.template_snapshot.version}）`);
    if (voided) add('h2', `已作廢：${voided.reason}`);
    const fieldBox = page.createElement('div');
    fieldBox.className = 'fields';
    for (const field of doc.template_snapshot.fields) {
      fieldBox.append(Object.assign(page.createElement('p'), { textContent: `${field.label}：${doc.field_values[field.key] || ''}` }));
    }
    page.body.append(fieldBox);
    add('p', `簽署方式：${doc.signing_method === 'electronic' ? '電子簽名' : '紙本親簽後掃描留存'}`);
    add('p', `簽署時間：${new Date(doc.signed_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}`);
    add('p', `文件編號：${doc.id}`);
    if (typeof doc.signature === 'string' && doc.signature.startsWith(pngPrefix)) {
      const box = Object.assign(page.createElement('div'), { className: 'signature' });
      box.append(Object.assign(page.createElement('img'), { src: doc.signature, width: 300 }));
      page.body.append(box);
    }
    if (layout.footer) add('p', layout.footer);
    win.print();
    return true;
  }

  function signedSection(panel, profile) {
    const section = node('section');
    const output = node('p', '', { role: 'status' });
    const list = node('ul');
    // 列表只投影標題欄位（issue #109）：不撈簽名圖 data URL、範本快照
    // 與欄位值；列印／匯出／更正時才單筆撈完整文件。
    const SIGNED_LIST_COLUMNS = 'id, signed_at, signed_by, signing_method, '
      + 'authority:template_snapshot->>authority, name:template_snapshot->>name, '
      + 'version:template_snapshot->version';
    const SIGNED_DETAIL_COLUMNS = 'id, template_id, template_snapshot, event_id, '
      + 'field_values, signature, signing_method, signed_by, signed_at';
    async function fetchSignedDetail(id) {
      const { data, error } = await client().from('health_signed_documents')
        .select(SIGNED_DETAIL_COLUMNS).eq('id', id).maybeSingle();
      if (error || !data) {
        output.textContent = '無法讀取文件詳情，請稍後重試。';
        return null;
      }
      return data;
    }
    async function load() {
      const docs = await client().from('health_signed_documents')
        .select(SIGNED_LIST_COLUMNS).order('signed_at', { ascending: false }).limit(50);
      if (docs.error) { output.textContent = '無法讀取已簽署文件。'; return; }
      // 作廢狀態只查本頁 50 筆，不全撈 voids。
      const voids = docs.data.length
        ? await client().from('health_document_voids')
          .select('document_id, reason, replacement_id')
          .in('document_id', docs.data.map(row => row.id))
        : { data: [], error: null };
      if (voids.error) { output.textContent = '無法讀取已簽署文件。'; return; }
      const voidOf = new Map(voids.data.map(row => [row.document_id, row]));
      if (!docs.data.length) {
        list.replaceChildren(root.AdminUI.emptyState({
          message: '尚無已簽署文件。',
          hint: '在上方「衛生局文件簽署」完成簽署後，文件會出現在這裡。'
        }));
        return;
      }
      list.replaceChildren(...docs.data.map(doc => {
        const voided = voidOf.get(doc.id);
        const item = node('li', `${doc.authority}｜${doc.name} v${doc.version}｜${new Date(doc.signed_at).toLocaleDateString('zh-TW')}${voided ? '｜已作廢' : ''} `);
        const print = node('button', '輸出／列印', { type: 'button' });
        print.addEventListener('click', async () => {
          // 先同步開窗（避免非同步撈取後被彈窗封鎖擋下），撈不到就關窗。
          const win = window.open('', '_blank');
          if (!win) { output.textContent = '瀏覽器擋下了列印視窗。'; return; }
          const full = await fetchSignedDetail(doc.id);
          if (!full) { win.close(); return; }
          if (!printDocument(full, voided, win)) output.textContent = '瀏覽器擋下了列印視窗。';
        });
        const exportButton = node('button', '匯出 PDF', { type: 'button' });
        exportButton.addEventListener('click', async () => {
          const full = await fetchSignedDetail(doc.id);
          if (!full) return;
          exportPdf(full, voided, profile.user_id, output)
            .catch(() => { output.textContent = '無法產生 PDF。'; });
        });
        item.append(print, exportButton);
        if (can(profile, 'staff.manage') && !voided) {
          const cancel = node('button', '作廢', { type: 'button' });
          cancel.addEventListener('click', async () => {
            const answer = await root.AdminUI.confirmDialog({
              title: '作廢文件', message: '原文件不會被改寫，作廢原因會留存。',
              confirmLabel: '確定作廢', requireReason: true, reasonLabel: '作廢原因',
              chips: ['填寫錯誤', '重複簽署', '單位要求重簽']
            });
            if (answer?.reason && await run(output, () => client().rpc('void_health_document', { p_document_id: doc.id, p_reason: answer.reason }), '已作廢。')) load();
          });
          const fix = node('button', '更正', { type: 'button' });
          fix.addEventListener('click', async () => {
            const full = await fetchSignedDetail(doc.id);
            if (!full) return;
            const snapshot = full.template_snapshot;
            const reasonAnswer = await root.AdminUI.confirmDialog({
              title: '更正文件', message: '更正會建立新文件並作廢原文件。',
              confirmLabel: '下一步', requireReason: true, reasonLabel: '更正原因'
            });
            const reason = reasonAnswer?.reason;
            if (!reason) return;
            const values = {};
            for (const field of snapshot.fields) {
              const answer = await root.AdminUI.confirmDialog({
                title: '更正欄位', confirmLabel: '下一步',
                inputLabel: field.label, inputValue: full.field_values[field.key] || ''
              });
              if (!answer) return;
              values[field.key] = answer.input;
            }
            if (await run(output, () => client().rpc('correct_health_document', {
              p_document_id: doc.id, p_values: values, p_signature: '', p_method: 'paper_scan', p_reason: reason
            }), '已建立更正文件並作廢原文件；更正文件以紙本親簽後掃描留存。')) load();
          });
          item.append(cancel, fix);
        }
        return item;
      }));
    }
    section.append(node('h3', '已簽署文件'),
      node('p', '作廢與更正僅管理員；原文件不會被改寫。', { className: 'admin-section-note' }), list, output);
    panel.append(section);
    load();
    return load;
  }

  document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('attendance-documents');
    if (!panel || !client()) return;
    function reset(profile) {
      panel.replaceChildren();
      if (!can(profile, 'site_content.manage')) {
        root.AdminLazy?.cancel('admin-attendance');
        return;
      }
      const buildPanel = () => {
        panel.append(root.AdminUI.panelHeader({
          title: '簽到與文件',
          description: '建立活動簽到入口（QR Code）、管理簽到紀錄與衛生局文件簽署。'
        }));
        sessionsSection(panel, profile);
        const refreshSigned = signedSection(panel, profile);
        documentsSection(panel, profile, refreshSigned);
        if (can(profile, 'staff.manage')) stampSection(panel);
        // Sticky sub-navigation for the long attendance page (mobile).
        const subnav = node('nav', '', { className: 'attendance-subnav', ariaLabel: '簽到與文件子導覽' });
        [...(panel.querySelectorAll ? panel.querySelectorAll('h3') : [])].forEach((heading, index) => {
          heading.id = heading.id || `attendance-section-${index}`;
          heading.tabIndex = -1;
          const link = node('a', heading.textContent.split('（')[0], { href: `#${heading.id}` });
          // Scroll without writing the hash: location.hash is reserved
          // for admin shortcuts/recovery params and back-button state.
          link.addEventListener('click', event => {
            event.preventDefault();
            heading.scrollIntoView({ block: 'start' });
            heading.focus({ preventScroll: true });
          });
          subnav.append(link);
        });
        if (subnav.children.length > 1 && panel.prepend) panel.prepend(subnav);
      };
      if (root.AdminLazy) root.AdminLazy.onPanelFirstOpen('admin-panel-attendance', 'admin-attendance', buildPanel);
      else buildPanel();
    }
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    client().auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') reset(null); });
  });
})(window);
