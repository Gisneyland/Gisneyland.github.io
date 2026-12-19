(function (root) {
  'use strict';
  // CSV 匯入精靈＋重複偵測 (issue #86), borrowed from EspoCRM/Odoo/
  // CiviCRM dedupe: upload -> column mapping -> preview validation
  // with duplicate warnings -> confirm -> result report, plus
  // whole-batch revert. Two kinds: volunteers (imported as group
  // invites; name/phone only feed duplicate checks and are never
  // stored) and products (catalog_items). The preview masks email /
  // phone, writes go through the import RPCs, and the database
  // re-validates everything and enforces permissions, so this module
  // never needs to be trusted. Pure helpers are unit-tested.

  const MAX_ROWS = 500;
  const MAX_BYTES = 1024 * 1024;
  const FIELDS = {
    volunteer: [
      { key: 'email', label: '信箱', required: true, aliases: ['信箱', '電子郵件', 'email', 'e-mail', 'mail'] },
      { key: 'name', label: '姓名（僅供重複比對，不儲存）', aliases: ['姓名', '名字', 'name'] },
      { key: 'phone', label: '電話（僅供重複比對，不儲存）', aliases: ['電話', '手機', '行動電話', 'phone', 'mobile', 'tel'] }
    ],
    product: [
      { key: 'label', label: '產品名稱', required: true, aliases: ['產品名稱', '品名', '名稱', 'label', 'name'] },
      { key: 'category', label: '類別', required: true, aliases: ['類別', '產品類別', 'category'] },
      { key: 'unit', label: '單位', aliases: ['單位', 'unit'] },
      { key: 'price', label: '義賣價（空白＝不賣）', aliases: ['義賣價', '價格', '售價', 'price'] },
      { key: 'enabled', label: '狀態（啟用／停用）', aliases: ['狀態', '啟用', 'enabled', 'status'] }
    ]
  };
  const TEMPLATES = {
    volunteer: '信箱,姓名,電話\r\nexample@example.org,範例志工,0912345678\r\n',
    product: '產品名稱,類別,單位,義賣價,狀態\r\n範例產品,義賣品,個,100,啟用\r\n'
  };

  // --- CSV parsing (RFC 4180-ish): BOM, quotes, CRLF, and , ; tab
  // delimiter detection from the header line. ---
  function detectDelimiter(text) {
    const firstLine = text.split(/\r\n|\r|\n/, 1)[0] || '';
    const counts = [',', ';', '\t'].map(d => [d, firstLine.split(d).length - 1]);
    counts.sort((a, b) => b[1] - a[1]);
    return counts[0][1] > 0 ? counts[0][0] : ',';
  }

  function parseCsv(text) {
    const source = String(text ?? '').replace(/^﻿/, '');
    if (!source.trim()) return { headers: [], rows: [], error: '檔案是空的。' };
    const delimiter = detectDelimiter(source);
    const table = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (quoted) {
        if (ch === '"') {
          if (source[i + 1] === '"') { cell += '"'; i++; }
          else quoted = false;
        } else cell += ch;
      } else if (ch === '"' && cell === '') quoted = true;
      else if (ch === delimiter) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && source[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        table.push(row); row = [];
      } else cell += ch;
    }
    if (quoted) return { headers: [], rows: [], error: 'CSV 引號沒有關閉，請檢查檔案。' };
    row.push(cell);
    table.push(row);
    const cleaned = table.filter(cells => cells.some(value => String(value).trim() !== ''));
    if (cleaned.length < 2) return { headers: [], rows: [], error: '找不到資料列，請確認第一列是欄位名稱。' };
    const headers = cleaned[0].map(value => String(value).trim());
    if (headers.some(header => !header)) return { headers: [], rows: [], error: '欄位名稱不可空白。' };
    if (new Set(headers).size !== headers.length) return { headers: [], rows: [], error: '欄位名稱重複，請改名後再匯入。' };
    const rows = cleaned.slice(1);
    if (rows.length > MAX_ROWS) {
      return { headers: [], rows: [], error: `一次最多匯入 ${MAX_ROWS} 列，請分批匯入。` };
    }
    return { headers, rows };
  }

  const normalizeHeader = header => String(header).trim().toLowerCase().replace(/[\s_-]/g, '');

  // Guess field -> column index from header aliases; each column is
  // claimed once, required fields first.
  function guessMapping(kind, headers) {
    const fields = [...FIELDS[kind]].sort((a, b) => Number(b.required) - Number(a.required));
    const mapping = {};
    const claimed = new Set();
    for (const field of fields) {
      const aliases = field.aliases.map(normalizeHeader);
      const index = headers.findIndex((header, i) =>
        !claimed.has(i) && aliases.includes(normalizeHeader(header)));
      mapping[field.key] = index;
      if (index >= 0) claimed.add(index);
    }
    return mapping;
  }

  function applyMapping(kind, parsed, mapping) {
    return parsed.rows.map((cells, index) => {
      const values = {};
      for (const field of FIELDS[kind]) {
        const column = mapping[field.key];
        values[field.key] = column >= 0 ? String(cells[column] ?? '').trim() : '';
      }
      return { row: index + 2, values };
    });
  }

  const digits = value => String(value ?? '').replace(/[^0-9]/g, '');
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function maskEmail(email) {
    const [local, domain] = String(email ?? '').split('@');
    if (!domain) return '•••';
    return `${local.slice(0, 1)}•••@${domain}`;
  }
  function maskPhone(phone) {
    const value = digits(phone);
    if (value.length < 7) return value ? '•••' : '';
    return `${value.slice(0, 4)}•••${value.slice(-3)}`;
  }

  // Preview validation + duplicate detection. context:
  //   product:   { categories: [{label, enabled}],
  //                existing: [{label, category}] }  (category = label)
  //   volunteer: { invitedEmails: [email], memberPhones: [phone] }
  // Returns rows with status ok | duplicate | error; phone duplicates
  // carry overridable=true (families may share a phone).
  function validateRows(kind, mapped, context = {}) {
    const seen = new Set();
    const seenPhones = new Set();
    const invited = new Set((context.invitedEmails || []).map(e => String(e).toLowerCase()));
    const memberPhones = new Set((context.memberPhones || []).map(digits).filter(Boolean));
    const categories = new Map((context.categories || []).map(c => [c.label, c]));
    const existing = new Set((context.existing || []).map(item => `${item.category}|${item.label}`));
    return mapped.map(({ row, values }) => {
      const reasons = [];
      let status = 'ok';
      let overridable = false;
      const fail = reason => { status = 'error'; reasons.push(reason); };
      const duplicate = (reason, canOverride = false) => {
        // Overridable only when the phone warning is the sole reason:
        // an email duplicate must never ride along with the override.
        if (canOverride && status === 'ok' && reasons.length === 0) overridable = true;
        if (status !== 'error') status = 'duplicate';
        reasons.push(reason);
      };
      if (kind === 'volunteer') {
        const email = values.email.toLowerCase();
        const phone = digits(values.phone);
        if (!EMAIL_RE.test(email) || email.length > 254) fail('信箱格式不正確');
        if (values.phone && (phone.length < 6 || phone.length > 20)) fail('電話格式不正確');
        if (status === 'ok') {
          if (seen.has(email)) duplicate('檔案內信箱重複');
          else if (invited.has(email)) duplicate('已邀請、待加入');
          seen.add(email);
          if (phone && (seenPhones.has(phone) || memberPhones.has(phone))) {
            duplicate('電話與既有志工或檔案內其他列重複', true);
          }
          if (phone) seenPhones.add(phone);
        }
        return { row, values: { ...values, email }, status, reasons, overridable };
      }
      const label = values.label;
      const unit = values.unit || '個';
      if (!label || label.length > 60) fail('產品名稱必填（最多 60 字）');
      if (unit.length > 10) fail('單位最多 10 字');
      const category = categories.get(values.category);
      if (!values.category) fail('類別必填');
      else if (!category) fail('類別不存在，請先在產品類別建立');
      else if (!category.enabled) fail('類別已停用');
      if (values.price && !/^[0-9]{1,6}$/.test(values.price)) fail('義賣價需為 0–999999 整數');
      if (values.enabled && !['啟用', '停用', 'true', 'false', '是', '否', '1', '0'].includes(values.enabled.toLowerCase())) {
        fail('狀態請填「啟用」或「停用」');
      }
      if (status === 'ok') {
        const key = `${values.category}|${label}`;
        if (seen.has(key)) duplicate('檔案內同類別同名重複');
        else if (existing.has(key)) duplicate('同類別已有同名產品');
        seen.add(key);
      }
      return { row, values: { ...values, unit }, status, reasons, overridable };
    });
  }

  const summarize = results => ({
    ok: results.filter(r => r.status === 'ok').length,
    duplicate: results.filter(r => r.status === 'duplicate').length,
    error: results.filter(r => r.status === 'error').length
  });

  // CSV cell escaping + spreadsheet formula-injection guard, same
  // rules as ResourceCenterModel.csvCell.
  function csvCell(value) {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }
  function buildCsv(headers, rows) {
    return `﻿${[headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  }

  // Error/duplicate rows for download: original values + reason, so
  // staff can fix and re-import. This file is the user's own CSV
  // data going back to them; the on-screen preview stays masked.
  function problemCsv(kind, results) {
    const fields = FIELDS[kind];
    const problems = results.filter(r => r.status !== 'ok');
    return buildCsv(
      ['列', ...fields.map(f => f.label.replace(/（.*）/, '')), '狀態', '原因'],
      problems.map(r => [
        r.row,
        ...fields.map(f => r.values[f.key] ?? ''),
        r.status === 'duplicate' ? '重複（已略過）' : '錯誤（未匯入）',
        (r.reasons || []).join('；')
      ]));
  }

  const api = {
    MAX_ROWS, MAX_BYTES, FIELDS, TEMPLATES,
    parseCsv, guessMapping, applyMapping, validateRows, summarize,
    maskEmail, maskPhone, digits, buildCsv, problemCsv
  };
  root.AdminImport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;

  const node = (tag, text, props) =>
    Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, {
    className: 'material-icons notranslate', translate: false, ariaHidden: 'true'
  });
  const button = (label, glyph, secondary) => {
    const el = node('button', '', {
      type: 'button', className: `admin-button${secondary ? ' secondary' : ''}`
    });
    if (glyph) el.append(icon(glyph));
    el.append(node('span', label));
    return el;
  };
  const rpcMissing = error =>
    ['PGRST202', '42883', '42P01'].includes(error?.code)
    || /function|relation/i.test(error?.message || '');

  // open({ kind, db, groups, categories, existing, memberPhones,
  //        onDone }) — groups (volunteer): [{id, label}] staff groups;
  // categories/existing (product) feed preview duplicate checks.
  function open(options) {
    const { kind, db, onDone } = options;
    const isVolunteer = kind === 'volunteer';
    const title = isVolunteer ? '匯入志工（邀請）' : '匯入產品';
    const dialog = node('dialog', '', { className: 'import-dialog' });
    dialog.setAttribute('aria-label', title);
    const head = node('div', '', { className: 'import-head' });
    const heading = node('h3', title);
    const closeButton = button('', 'close', true);
    closeButton.setAttribute('aria-label', '關閉');
    head.append(heading, closeButton);
    const steps = node('ol', '', { className: 'import-steps' });
    const stepLabels = ['上傳', '欄位對應', '預覽驗證', '結果'];
    const body = node('div', '', { className: 'import-body' });
    const status = root.AdminUI.statusBanner('');
    status.hidden = true;
    const foot = node('div', '', { className: 'import-foot' });
    dialog.append(head, steps, body, status, foot);
    document.body.append(dialog);

    const state = {
      step: 1, parsed: null, mapping: null, results: null,
      groupId: options.groups?.[0]?.id || '',
      allowPhoneDuplicates: false, busy: false, imported: false
    };
    const setStatus = (text, kindName) => {
      status.hidden = !text;
      if (text) root.AdminUI.setStatus(status, text, kindName);
    };
    const finish = () => {
      dialog.close();
      dialog.remove();
      if (state.imported && onDone) onDone();
    };
    closeButton.addEventListener('click', finish);
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(); });

    function drawSteps() {
      steps.replaceChildren(...stepLabels.map((label, index) => {
        const item = node('li', `${index + 1}. ${label}`, {
          className: state.step === index + 1 ? 'current' : state.step > index + 1 ? 'done' : ''
        });
        if (state.step === index + 1) item.setAttribute('aria-current', 'step');
        return item;
      }));
    }

    async function drawBatches(container) {
      const { data, error } = await db.rpc('import_list_batches', { p_kind: kind });
      if (error || !data?.length) return;
      const wrap = node('div', '', { className: 'import-batches' });
      wrap.append(node('h4', '最近匯入批次（可整批復原）'));
      for (const batch of data) {
        const row = node('div', '', { className: 'import-batch-row' });
        const when = new Date(batch.created_at).toLocaleString('zh-TW');
        row.append(node('span',
          `${when}${batch.group_label ? `・${batch.group_label}` : ''}・新增 ${batch.inserted_count}／共 ${batch.row_count} 列${batch.status === 'reverted' ? '・已復原' : ''}`,
          { className: 'import-batch-meta' }));
        if (batch.status === 'active' && batch.inserted_count > 0) {
          const revert = button('整批復原', 'undo', true);
          revert.addEventListener('click', () => revertBatch(batch.id, revert));
          row.append(revert);
        }
        wrap.append(row);
      }
      if (state.step === 1) container.append(wrap);
    }

    async function revertBatch(batchId, trigger) {
      const confirmed = await root.AdminUI.confirmDialog({
        title: '整批復原這次匯入？',
        message: isVolunteer
          ? '將撤銷這批仍待加入的邀請；已加入的志工不會被移出。'
          : '將刪除這批新增的產品；已被銷售／庫存引用的產品改為停用，不會強制刪除。',
        confirmLabel: '整批復原'
      });
      if (!confirmed) return;
      trigger.disabled = true;
      const { data, error } = await db.rpc('import_revert_batch', { p_batch: batchId });
      trigger.disabled = false;
      if (error) {
        setStatus(rpcMissing(error)
          ? '✕ 匯入功能尚未啟用，請聯絡管理員確認系統已更新。'
          : `✕ ${root.AdminUI.errorText(error)}`, 'error');
        return;
      }
      state.imported = true;
      state.reverted = true;
      setStatus(`✓ 已復原：移除 ${data.removed} 筆`
        + `${data.disabled ? `、停用 ${data.disabled} 筆（已被引用）` : ''}`
        + `${data.gone ? `、${data.gone} 筆已不存在或已加入` : ''}。`, 'success');
      draw();
    }

    function drawUpload() {
      const parts = [];
      if (isVolunteer) {
        parts.push(node('p',
          '志工帳號需由本人註冊，匯入會依信箱寄出／建立組別邀請（14 天有效）；姓名與電話只用於預覽重複比對，不會儲存。',
          { className: 'admin-muted' }));
        const label = node('label', '', { className: 'import-field' });
        label.append(node('span', '邀請加入哪個組別'));
        const select = node('select', '', { ariaLabel: '邀請加入哪個組別' });
        (options.groups || []).forEach(group =>
          select.append(node('option', group.label, { value: group.id })));
        select.value = state.groupId;
        select.addEventListener('change', () => { state.groupId = select.value; });
        label.append(select);
        parts.push(label);
      } else {
        parts.push(node('p',
          '產品類別需先存在（同類別同名視為重複並略過）；義賣價空白表示不賣。',
          { className: 'admin-muted' }));
      }
      const fileLabel = node('label', '', { className: 'import-field' });
      fileLabel.append(node('span', `選擇 CSV 檔案（最多 ${MAX_ROWS} 列、1 MB，第一列為欄位名稱）`));
      const file = node('input', '', { type: 'file', accept: '.csv,text/csv', ariaLabel: '選擇 CSV 檔案' });
      fileLabel.append(file);
      const template = button('下載範本 CSV', 'download', true);
      template.addEventListener('click', () =>
        root.AdminUI.downloadText(isVolunteer ? '志工匯入範本.csv' : '產品匯入範本.csv',
          `﻿${TEMPLATES[kind]}`));
      const next = button('下一步：欄位對應', 'arrow_forward');
      next.disabled = !state.parsed;
      if (state.parsed) {
        parts.push(node('p', `已讀取 ${state.parsed.rows.length} 列，可直接下一步或重新選擇檔案。`,
          { className: 'admin-muted' }));
      }
      file.addEventListener('change', async () => {
        setStatus('');
        next.disabled = true;
        const picked = file.files?.[0];
        if (!picked) return;
        if (picked.size > MAX_BYTES) {
          setStatus('✕ 檔案超過 1 MB，請分批匯入。', 'error');
          return;
        }
        const parsed = parseCsv(await picked.text());
        if (parsed.error) {
          setStatus(`✕ ${parsed.error}`, 'error');
          return;
        }
        state.parsed = parsed;
        state.mapping = guessMapping(kind, parsed.headers);
        setStatus(`✓ 已讀取 ${parsed.rows.length} 列、${parsed.headers.length} 個欄位。`, 'success');
        next.disabled = false;
      });
      next.addEventListener('click', () => {
        if (isVolunteer && !state.groupId) {
          setStatus('✕ 請先選擇組別。', 'error');
          return;
        }
        state.step = 2;
        setStatus('');
        draw();
      });
      body.replaceChildren(...parts, fileLabel, template);
      foot.replaceChildren(button('取消', '', true), next);
      foot.firstChild.addEventListener('click', finish);
      drawBatches(body);
    }

    function drawMapping() {
      body.replaceChildren(node('p',
        '確認每個欄位對應到 CSV 的哪一欄；必填欄位未對應時無法繼續。',
        { className: 'admin-muted' }));
      const selects = {};
      for (const field of FIELDS[kind]) {
        const label = node('label', '', { className: 'import-field' });
        label.append(node('span', `${field.label}${field.required ? '（必填）' : ''}`));
        const select = node('select', '', { ariaLabel: field.label });
        select.append(node('option', '不匯入', { value: '-1' }));
        state.parsed.headers.forEach((header, index) =>
          select.append(node('option', header, { value: String(index) })));
        select.value = String(state.mapping[field.key] ?? -1);
        selects[field.key] = select;
        label.append(select);
        body.append(label);
      }
      const back = button('上一步', 'arrow_back', true);
      back.addEventListener('click', () => { state.step = 1; draw(); });
      const next = button('下一步：預覽驗證', 'arrow_forward');
      next.addEventListener('click', async () => {
        const mapping = Object.fromEntries(
          Object.entries(selects).map(([key, select]) => [key, Number(select.value)]));
        const missing = FIELDS[kind].filter(f => f.required && mapping[f.key] < 0);
        if (missing.length) {
          setStatus(`✕ 必填欄位尚未對應：${missing.map(f => f.label).join('、')}`, 'error');
          return;
        }
        const claimed = Object.values(mapping).filter(index => index >= 0);
        if (new Set(claimed).size !== claimed.length) {
          setStatus('✕ 同一欄不可對應到兩個欄位。', 'error');
          return;
        }
        state.mapping = mapping;
        next.disabled = true;
        await preparePreview();
        next.disabled = false;
        state.step = 3;
        setStatus('');
        draw();
      });
      foot.replaceChildren(back, next);
    }

    async function preparePreview() {
      let invitedEmails = [];
      if (isVolunteer) {
        const { data } = await db.rpc('volunteer_list_invites', { p_group: state.groupId });
        invitedEmails = (data || [])
          .filter(invite => invite.status === 'pending')
          .map(invite => invite.email);
      }
      state.context = isVolunteer
        ? { invitedEmails, memberPhones: options.memberPhones || [] }
        : { categories: options.categories || [], existing: options.existing || [] };
      revalidate();
    }
    function revalidate() {
      state.results = validateRows(kind,
        applyMapping(kind, state.parsed, state.mapping), state.context);
    }

    function previewCell(result, field) {
      const value = result.values[field.key] ?? '';
      if (field.key === 'email') return maskEmail(value);
      if (field.key === 'phone') return maskPhone(value);
      if (field.key === 'name') return value ? `${String(value).slice(0, 1)}••` : '';
      return value;
    }

    function drawPreview() {
      const counts = summarize(state.results);
      const importable = counts.ok + (state.allowPhoneDuplicates
        ? state.results.filter(r => r.status === 'duplicate' && r.overridable).length : 0);
      const summary = node('div', '', { className: 'import-summary', role: 'status' });
      summary.append(
        node('span', `可匯入 ${importable}`, { className: 'import-chip ok' }),
        node('span', `重複略過 ${counts.duplicate - (importable - counts.ok)}`, { className: 'import-chip duplicate' }),
        node('span', `錯誤 ${counts.error}`, { className: 'import-chip error' }));
      body.replaceChildren(summary);
      if (isVolunteer && state.results.some(r => r.overridable)) {
        const label = node('label', '', { className: 'import-check' });
        const box = node('input', '', { type: 'checkbox', checked: state.allowPhoneDuplicates });
        box.addEventListener('change', () => {
          state.allowPhoneDuplicates = box.checked;
          draw();
        });
        label.append(box, node('span', '電話重複仍匯入（例如家人共用電話）'));
        body.append(label);
      }
      const table = node('table', '', { className: 'import-table' });
      const headRow = node('tr');
      headRow.append(node('th', '列'), ...FIELDS[kind].map(f =>
        node('th', f.label.replace(/（.*）/, ''))), node('th', '狀態'));
      const thead = node('thead'); thead.append(headRow);
      const tbody = node('tbody');
      for (const result of state.results.slice(0, 100)) {
        const tr = node('tr', '', { className: `import-row-${result.status}` });
        const cell = (text, label) => {
          const td = node('td', text);
          td.setAttribute('data-label', label);
          return td;
        };
        tr.append(cell(String(result.row), '列'));
        for (const field of FIELDS[kind]) {
          tr.append(cell(previewCell(result, field), field.label.replace(/（.*）/, '')));
        }
        const stateText = result.status === 'ok' ? '可匯入'
          : result.status === 'duplicate'
            ? `重複：${result.reasons.join('；')}${result.overridable && state.allowPhoneDuplicates ? '（仍匯入）' : ''}`
            : `錯誤：${result.reasons.join('；')}`;
        tr.append(cell(stateText, '狀態'));
        tbody.append(tr);
      }
      table.append(thead, tbody);
      const scroll = node('div', '', { className: 'import-table-scroll' });
      scroll.append(table);
      body.append(scroll);
      if (state.results.length > 100) {
        body.append(node('p', `僅顯示前 100 列，共 ${state.results.length} 列；匯入與錯誤下載涵蓋全部。`,
          { className: 'admin-muted' }));
      }
      const back = button('上一步', 'arrow_back', true);
      back.addEventListener('click', () => { state.step = 2; setStatus(''); draw(); });
      const download = button('下載錯誤／重複列', 'download', true);
      download.disabled = counts.duplicate + counts.error === 0;
      download.addEventListener('click', () => root.AdminUI.downloadText(
        isVolunteer ? '志工匯入問題列.csv' : '產品匯入問題列.csv',
        problemCsv(kind, state.results)));
      const confirm = button(`確認匯入 ${importable} 列`, 'upload');
      confirm.disabled = importable === 0 || state.busy;
      confirm.addEventListener('click', () => runImport(confirm));
      foot.replaceChildren(back, download, confirm);
    }

    async function runImport(trigger) {
      const rows = state.results
        .filter(r => r.status === 'ok'
          || (state.allowPhoneDuplicates && r.status === 'duplicate' && r.overridable))
        .map(r => ({ row: r.row, ...r.values }));
      const confirmed = await root.AdminUI.confirmDialog({
        title: `確認匯入 ${rows.length} 列？`,
        message: isVolunteer
          ? '將建立組別邀請（14 天有效）；重複與錯誤列不會匯入。匯入後可整批復原。'
          : '將新增產品主檔；重複與錯誤列不會匯入。匯入後可整批復原。',
        confirmLabel: '確認匯入'
      });
      if (!confirmed) return;
      state.busy = true;
      trigger.disabled = true;
      setStatus('匯入中…');
      const payload = isVolunteer
        ? rows.map(r => ({ row: r.row, email: r.email, phone: r.phone || '' }))
        : rows.map(r => ({
          row: r.row, label: r.label, unit: r.unit, category: r.category,
          price: r.price || '',
          enabled: !['停用', 'false', '否', '0'].includes(String(r.enabled).toLowerCase())
        }));
      const { data, error } = isVolunteer
        ? await db.rpc('import_volunteer_invites', {
          p_group: state.groupId, p_rows: payload,
          p_allow_phone_duplicates: state.allowPhoneDuplicates
        })
        : await db.rpc('import_products', { p_rows: payload });
      state.busy = false;
      if (error) {
        trigger.disabled = false;
        setStatus(rpcMissing(error)
          ? '✕ 匯入功能尚未啟用，請聯絡管理員確認系統已更新。'
          : `✕ ${root.AdminUI.errorText(error)}`, 'error');
        return;
      }
      state.imported = true;
      // Merge server verdicts back over the preview rows.
      const byRow = new Map((data.results || []).map(r => [r.row, r]));
      state.results = state.results.map(result => {
        const verdict = byRow.get(result.row);
        if (!verdict) return result;
        return {
          ...result,
          status: verdict.status === 'inserted' ? 'ok' : verdict.status,
          inserted: verdict.status === 'inserted',
          reasons: verdict.reason ? [verdict.reason] : result.reasons
        };
      });
      state.batchId = data.batch_id;
      state.inserted = data.inserted;
      state.step = 4;
      setStatus('');
      draw();
    }

    function drawResult() {
      const problems = state.results.filter(r => !r.inserted);
      body.replaceChildren(
        node('p', `✓ 匯入完成：新增 ${state.inserted} 列，略過 ${problems.length} 列（重複／錯誤）。`,
          { className: 'import-result' }),
        node('p', isVolunteer
          ? '邀請已建立（14 天有效），可在志工管理待加入清單重新寄送或撤銷；姓名與電話未儲存。'
          : '產品已加入主檔；如需反悔可用下方整批復原（已被引用的產品改為停用）。',
          { className: 'admin-muted' }));
      if (problems.length) {
        const list = node('ul', '', { className: 'import-problems' });
        list.append(...problems.slice(0, 20).map(r =>
          node('li', `第 ${r.row} 列：${(r.reasons || []).join('；') || '未匯入'}`)));
        if (problems.length > 20) list.append(node('li', `…另有 ${problems.length - 20} 列，見問題列下載。`));
        body.append(list);
      }
      const download = button('下載問題列', 'download', true);
      download.disabled = problems.length === 0;
      download.addEventListener('click', () => root.AdminUI.downloadText(
        isVolunteer ? '志工匯入問題列.csv' : '產品匯入問題列.csv',
        problemCsv(kind, state.results.map(r => r.inserted ? { ...r, status: 'ok' } : r))));
      const revert = button('整批復原', 'undo', true);
      revert.disabled = !state.inserted || state.reverted;
      revert.addEventListener('click', () => revertBatch(state.batchId, revert));
      const done = button('完成', 'done');
      done.addEventListener('click', finish);
      foot.replaceChildren(download, revert, done);
    }

    function draw() {
      drawSteps();
      if (state.step === 1) drawUpload();
      else if (state.step === 2) drawMapping();
      else if (state.step === 3) drawPreview();
      else drawResult();
    }
    draw();
    dialog.showModal();
    return dialog;
  }
  api.open = open;
})(typeof window === 'undefined' ? globalThis : window);
