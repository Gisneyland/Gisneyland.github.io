(function (global) {
  'use strict';
  // 表單管理（內容活動分組）：表單清單、欄位編輯器、收件匣、CSV 匯出。
  // register(ctx) 解耦註冊（比照 admin-settings-* 模組）；權限沿用
  // site_content.manage，RLS 為最終防線，公開送出走 submit-form 函式。
  function register(ctx) {
    const root = document.getElementById('admin-forms-root');
    if (!root || !global.FormModel || !global.AdminUI) return;
    const model = global.FormModel;
    const { el, Button, emptyState, errorText } = global.AdminUI;
    const showStatus = ctx.showStatus;
    const supabase = () => global.questionnaireSupabase;
    const FORM_COLUMNS = 'id, slug, title, description, fields, status, linked_content_id, success_message, created_at, updated_at';
    const SUBMISSION_COLUMNS = 'id, form_id, answers, status, submitted_at, updated_at';
    // 收件列表不撈完整 answers（issue #109），只投影第一欄作標題；
    // 詳情與 CSV 匯出才撈完整答案。欄位 key 已由 FormModel 驗證為
    // [a-z][a-z0-9_]*，可安全組成 PostgREST JSON 路徑。
    const SUBMISSION_LIST_COLUMNS = 'id, form_id, status, submitted_at, updated_at';
    const INBOX_PAGE_SIZE = 25;

    let canManage = false;
    let forms = [];
    let events = [];
    let newCounts = new Map();
    let editingId = null; // null = 清單；'new' = 新增；uuid = 編輯
    let inboxFormId = null;
    let inboxStatus = 'all';
    let submissions = [];
    let inboxPage = 1;
    let inboxTotal = 0;
    let inboxBatchKey = null;
    const inboxLabels = new Map();
    let selectedSubmission = null;
    let currentUserId = null;
    let inboxBatch = null;
    let inboxViews = null;
    let inboxViewsUserId = null;
    let loadPending = false;

    const statusEl = el('p', '', 'admin-status');
    statusEl.setAttribute('role', 'status');
    statusEl.hidden = true;
    const bodyEl = el('div', '', 'admin-forms-body');
    root.append(statusEl, bodyEl);

    function fail(error, fallback) {
      showStatus(statusEl, fallback || errorText(error), true);
    }

    async function loadAll() {
      if (!canManage) return;
      showStatus(statusEl, '表單載入中。');
      const [formsResult, eventsResult] = await Promise.all([
        supabase().from('forms').select(FORM_COLUMNS).order('created_at', { ascending: true }),
        supabase().from('site_content').select('id, title, event_start')
          .eq('content_type', 'event').order('event_start', { ascending: false }).limit(200)
      ]);
      if (formsResult.error) {
        fail(formsResult.error, '無法載入表單，請稍後重試；若持續發生，請聯絡管理員確認系統已更新。');
        return;
      }
      forms = formsResult.data || [];
      events = eventsResult.error ? [] : (eventsResult.data || []);
      // 未讀數改 head count（issue #109）：不撈列、超過 1,000 筆也不會算錯。
      newCounts = new Map();
      await Promise.all(forms.map(async form => {
        const { count, error } = await supabase().from('form_submissions')
          .select('id', { count: 'exact', head: true })
          .eq('form_id', form.id).eq('status', 'new');
        if (!error && count) newCounts.set(form.id, count);
      }));
      statusEl.hidden = true;
      render();
    }

    function publicUrl(form) {
      return `${global.location.origin}/forms/?slug=${encodeURIComponent(form.slug)}`;
    }

    function render() {
      bodyEl.replaceChildren();
      if (editingId !== null) return renderEditor();
      if (inboxFormId) return renderInbox();
      return renderList();
    }

    // ---------- 清單 ----------
    function renderList() {
      const toolbar = el('div', '', 'admin-forms-toolbar');
      toolbar.append(
        Button({
          label: '新增表單', variant: 'primary',
          onClick: () => { editingId = 'new'; render(); }
        }),
        Button({ label: '重新整理', onClick: loadAll })
      );
      bodyEl.append(toolbar);
      if (!forms.length) {
        bodyEl.append(emptyState({
          message: '目前沒有表單。',
          hint: '新增表單後先存草稿，確認欄位再發布，公開頁才會開放填寫。',
          actionLabel: '新增表單',
          onAction: () => { editingId = 'new'; render(); }
        }));
        return;
      }
      const list = el('div', '', 'admin-forms-list');
      forms.forEach(form => {
        const card = el('article', '', 'admin-forms-card');
        const head = el('div', '', 'admin-forms-card-head');
        head.append(el('h3', form.title));
        const badge = el('span', model.STATUS_LABELS[form.status] || form.status,
          `admin-forms-badge is-${form.status}`);
        head.append(badge);
        const linked = events.find(event => event.id === form.linked_content_id);
        const meta = el('p', [
          `/${form.slug}`,
          `${model.normalizeFields(form.fields).length} 個欄位`,
          linked ? `掛活動：${linked.title}` : null,
          newCounts.get(form.id) ? `新收件 ${newCounts.get(form.id)} 筆` : '無新收件'
        ].filter(Boolean).join('・'), 'admin-muted');
        const actions = el('div', '', 'admin-forms-actions');
        actions.append(
          Button({ label: '收件匣', onClick: () => openInbox(form.id) }),
          Button({ label: '編輯', onClick: () => { editingId = form.id; render(); } }),
          Button({
            label: '複製公開連結',
            onClick: async event => {
              try {
                await navigator.clipboard.writeText(publicUrl(form));
                showStatus(statusEl, form.status === 'published'
                  ? '公開連結已複製。' : '連結已複製，但表單尚未發布，公開頁目前不會開放填寫。');
              } catch { showStatus(statusEl, publicUrl(form)); }
              event.currentTarget.blur();
            }
          })
        );
        card.append(head, meta, actions);
        list.append(card);
      });
      bodyEl.append(list);
    }

    // ---------- 編輯器 ----------
    function fieldRow(field) {
      const row = el('fieldset', '', 'admin-forms-field-row');
      const legend = el('legend', '欄位');
      const labelInput = input('text', field.label, '欄位標題（必填）');
      labelInput.dataset.role = 'label';
      const keyInput = input('text', field.key, '代碼（英文小寫，如 phone）');
      keyInput.dataset.role = 'key';
      const typeSelect = select(
        model.FIELD_TYPES.map(type => [type, model.FIELD_TYPE_LABELS[type]]), field.type);
      typeSelect.dataset.role = 'type';
      const requiredLabel = el('label', '', 'admin-forms-check');
      const requiredInput = document.createElement('input');
      requiredInput.type = 'checkbox';
      requiredInput.checked = field.required === true;
      requiredInput.dataset.role = 'required';
      requiredLabel.append(requiredInput, document.createTextNode('必填'));
      const optionsInput = document.createElement('textarea');
      optionsInput.rows = 3;
      optionsInput.placeholder = '選項，一行一個（下拉／單選／多選用）';
      optionsInput.value = (field.options || []).join('\n');
      optionsInput.dataset.role = 'options';
      const helpInput = input('text', field.help || '', '填寫說明（選填）');
      helpInput.dataset.role = 'help';
      const syncOptions = () => {
        optionsInput.hidden = !model.CHOICE_TYPES.includes(typeSelect.value);
      };
      typeSelect.addEventListener('change', syncOptions);
      syncOptions();
      const moves = el('div', '', 'admin-forms-actions');
      moves.append(
        Button({
          label: '上移', onClick: () => {
            const prev = row.previousElementSibling;
            if (prev) row.parentNode.insertBefore(row, prev);
          }
        }),
        Button({
          label: '下移', onClick: () => {
            const next = row.nextElementSibling;
            if (next) row.parentNode.insertBefore(next, row);
          }
        }),
        Button({ label: '刪除欄位', onClick: () => row.remove() })
      );
      row.append(legend,
        labelled('標題', labelInput), labelled('代碼', keyInput),
        labelled('類型', typeSelect), requiredLabel,
        labelled('選項', optionsInput), labelled('說明', helpInput), moves);
      return row;
    }

    function input(type, value, placeholder) {
      const node = document.createElement('input');
      node.type = type;
      node.value = value || '';
      if (placeholder) node.placeholder = placeholder;
      return node;
    }

    function select(options, value) {
      const node = document.createElement('select');
      options.forEach(([optionValue, label]) => {
        const option = document.createElement('option');
        option.value = optionValue;
        option.textContent = label;
        node.append(option);
      });
      node.value = value;
      return node;
    }

    function labelled(text, control) {
      const label = el('label', '', 'admin-forms-label');
      label.append(el('span', text), control);
      return label;
    }

    function readFieldRows(container) {
      return [...container.querySelectorAll('.admin-forms-field-row')].map(row => {
        const get = role => row.querySelector(`[data-role="${role}"]`);
        return {
          label: get('label').value.trim(),
          key: get('key').value.trim(),
          type: get('type').value,
          required: get('required').checked,
          help: get('help').value.trim(),
          options: get('options').value.split('\n').map(item => item.trim()).filter(Boolean)
        };
      });
    }

    function renderEditor() {
      const existing = forms.find(form => form.id === editingId) || null;
      const draft = existing || {
        slug: '', title: '', description: '', fields: [
          { key: 'name', label: '姓名或暱稱', type: 'text', required: true, help: '' },
          { key: 'phone', label: '聯絡電話', type: 'phone', required: true, help: '' }
        ],
        status: 'draft', linked_content_id: null, success_message: ''
      };
      const formEl = el('form', '', 'admin-forms-editor');
      const titleInput = input('text', draft.title, '表單標題');
      const slugInput = input('text', draft.slug, '如 volunteer-application');
      const descriptionInput = document.createElement('textarea');
      descriptionInput.rows = 3;
      descriptionInput.value = draft.description || '';
      descriptionInput.placeholder = '公開頁顯示的說明（用途、保密承諾、聯絡方式）';
      const statusSelect = select(
        model.FORM_STATUSES.map(status => [status, model.STATUS_LABELS[status]]), draft.status);
      const linkedSelect = select(
        [['', '不掛活動'], ...events.map(event => [
          event.id, `${event.event_start || ''} ${event.title}`.trim()])],
        draft.linked_content_id || '');
      const successInput = input('text', draft.success_message, '送出成功後顯示的訊息（選填）');
      const fieldsBox = el('div', '', 'admin-forms-fields');
      model.normalizeFields(draft.fields).forEach(field => fieldsBox.append(fieldRow(field)));
      const addField = Button({
        label: '新增欄位',
        onClick: () => fieldsBox.append(fieldRow({
          key: '', label: '', type: 'text', required: false, help: '', options: []
        }))
      });
      const actions = el('div', '', 'admin-forms-actions');
      const saveButton = Button({ label: '儲存表單', variant: 'primary', type: 'submit' });
      actions.append(saveButton, Button({
        label: '回到清單', onClick: () => { editingId = null; render(); }
      }));
      if (existing) {
        actions.append(Button({
          label: '刪除表單',
          onClick: async () => {
            if (!global.confirm(`確定刪除「${existing.title}」？收件紀錄會一併刪除，無法復原。`)) return;
            const { error } = await supabase().from('forms').delete().eq('id', existing.id);
            if (error) return fail(error);
            editingId = null;
            showStatus(statusEl, '表單已刪除。');
            loadAll();
          }
        }));
      }
      formEl.append(
        el('h3', existing ? `編輯表單：${existing.title}` : '新增表單'),
        labelled('標題', titleInput),
        labelled('網址代稱（slug）', slugInput),
        labelled('說明', descriptionInput),
        labelled('狀態', statusSelect),
        labelled('掛活動', linkedSelect),
        labelled('成功訊息', successInput),
        el('h4', '欄位'), fieldsBox, addField, actions
      );
      formEl.addEventListener('submit', async event => {
        event.preventDefault();
        const definition = {
          slug: slugInput.value.trim(),
          title: titleInput.value.trim(),
          description: descriptionInput.value.trim(),
          fields: readFieldRows(fieldsBox),
          status: statusSelect.value,
          linked_content_id: linkedSelect.value || null,
          success_message: successInput.value.trim(),
          updated_at: new Date().toISOString()
        };
        const errors = model.validateDefinition(definition);
        if (errors.length) {
          showStatus(statusEl, errors.join(' '), true);
          return;
        }
        definition.fields = model.normalizeFields(definition.fields);
        ctx.setButtonBusy(saveButton, true, '儲存中');
        const query = existing
          ? supabase().from('forms').update(definition).eq('id', existing.id)
          : supabase().from('forms').insert({
            ...definition, created_by: ctx.activeUser?.id || null
          });
        const { error } = await query;
        ctx.setButtonBusy(saveButton, false, '儲存表單');
        if (error) {
          fail(error, error.code === '23505'
            ? '網址代稱已被其他表單使用，請換一個。' : undefined);
          return;
        }
        editingId = null;
        showStatus(statusEl, definition.status === 'published'
          ? '表單已儲存並發布，公開頁可開始填寫。' : '表單已儲存。');
        loadAll();
      });
      bodyEl.append(formEl);
    }

    // ---------- 收件匣 ----------
    async function openInbox(formId) {
      inboxFormId = formId;
      inboxStatus = 'all';
      inboxPage = 1;
      selectedSubmission = null;
      await loadSubmissions();
    }

    async function loadSubmissions() {
      showStatus(statusEl, '收件載入中。');
      const form = forms.find(item => item.id === inboxFormId);
      const firstField = form ? model.normalizeFields(form.fields)[0] : null;
      const columns = firstField
        ? `${SUBMISSION_LIST_COLUMNS}, first_answer:answers->${firstField.key}`
        : SUBMISSION_LIST_COLUMNS;
      let query = supabase().from('form_submissions')
        .select(columns, { count: 'exact' })
        .eq('form_id', inboxFormId)
        .order('submitted_at', { ascending: false })
        .order('id', { ascending: false })
        .range((inboxPage - 1) * INBOX_PAGE_SIZE, inboxPage * INBOX_PAGE_SIZE - 1);
      if (inboxStatus !== 'all') query = query.eq('status', inboxStatus);
      const { data, error, count } = await query;
      if (error) return fail(error, '無法載入收件，請稍後重試。');
      inboxTotal = count ?? (data || []).length;
      // 批次刪除／改狀態後本頁可能變空：退回最後一頁重撈一次。
      if (!(data || []).length && inboxPage > 1 && inboxTotal > 0) {
        inboxPage = Math.ceil(inboxTotal / INBOX_PAGE_SIZE);
        return loadSubmissions();
      }
      submissions = data || [];
      statusEl.hidden = true;
      render();
    }

    // CSV 匯出維持匯出目前狀態篩選的全部收件：分批撈完整 answers，
    // 任一批失敗就中止，不產生缺筆檔案。
    async function exportSubmissionsCsv(form, fields) {
      showStatus(statusEl, '匯出準備中，正在載入完整收件。');
      const rows = [];
      for (let offset = 0; ; offset += 500) {
        let query = supabase().from('form_submissions').select(SUBMISSION_COLUMNS)
          .eq('form_id', inboxFormId)
          .order('submitted_at', { ascending: false })
          .order('id', { ascending: false })
          .range(offset, offset + 499);
        if (inboxStatus !== 'all') query = query.eq('status', inboxStatus);
        const { data, error } = await query;
        if (error) return fail(error, '無法載入完整收件，匯出已中止，請稍後重試。');
        rows.push(...(data || []));
        if ((data || []).length < 500) break;
      }
      const csv = '\uFEFF' + model.submissionsToCsv(fields, rows);
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${form.slug}-submissions.csv`;
      link.click();
      URL.revokeObjectURL(url);
      showStatus(statusEl, `已匯出 ${rows.length} 筆收件。`);
    }

    function answerText(value) {
      return Array.isArray(value) ? value.join('、') : String(value ?? '');
    }

    function renderInbox() {
      const form = forms.find(item => item.id === inboxFormId);
      if (!form) { inboxFormId = null; return renderList(); }
      const fields = model.normalizeFields(form.fields);
      const toolbar = el('div', '', 'admin-forms-toolbar');
      const filter = select(
        [['all', '全部狀態'],
          ...model.SUBMISSION_STATUSES.map(status => [status, model.SUBMISSION_STATUS_LABELS[status]])],
        inboxStatus);
      filter.setAttribute('aria-label', '依狀態篩選收件');
      filter.addEventListener('change', () => {
        inboxStatus = filter.value;
        inboxPage = 1;
        selectedSubmission = null;
        loadSubmissions();
      });
      toolbar.append(
        Button({
          label: '回到清單',
          onClick: () => { inboxFormId = null; loadAll(); }
        }),
        labelled('狀態篩選', filter),
        Button({
          label: '匯出 CSV',
          onClick: () => exportSubmissionsCsv(form, fields)
        })
      );
      bodyEl.append(el('h3', `收件匣：${form.title}`), toolbar);
      // Saved views + batch status/delete (issue #85). Selection lives
      // in the AdminBatch controller across re-renders; prune drops
      // rows the current status filter no longer shows. Writes use
      // the same update/delete paths (and RLS) as single-row edits.
      if (global.AdminSavedViews && currentUserId) {
        if (!inboxViews || inboxViewsUserId !== currentUserId) {
          inboxViewsUserId = currentUserId;
          inboxViews = global.AdminSavedViews.bar({
            scope: 'forms-inbox', userId: currentUserId, label: '收件檢視',
            getState: () => ({ status: inboxStatus }),
            applyState: state => {
              inboxStatus = ['all', ...model.SUBMISSION_STATUSES].includes(state.status)
                ? state.status : 'all';
              inboxPage = 1;
              selectedSubmission = null;
              loadSubmissions();
            }
          });
        }
        inboxViews.refresh();
        bodyEl.append(inboxViews.element);
      }
      if (global.AdminBatch) {
        if (!inboxBatch) {
          inboxBatch = global.AdminBatch.create({
            label: '收件批次操作',
            labelOf: id => inboxLabels.get(String(id)) || '',
            actions: [
              {
                key: 'status', label: '批次改狀態', icon: 'swap_horiz',
                selectLabel: '改成哪個狀態',
                options: model.SUBMISSION_STATUSES.map(status =>
                  [status, model.SUBMISSION_STATUS_LABELS[status]]),
                run: (ids, status) => supabase().from('form_submissions')
                  .update({ status, updated_at: new Date().toISOString() }).in('id', ids)
              },
              {
                key: 'delete', label: '批次刪除', icon: 'delete_outline', danger: true,
                run: ids => supabase().from('form_submissions').delete().in('id', ids)
              }
            ],
            onDone: () => {
              showStatus(statusEl, '批次操作完成。');
              selectedSubmission = null;
              loadSubmissions();
            }
          });
        }
        const batchKey = `${inboxFormId}:${inboxStatus}`;
        if (inboxBatchKey !== batchKey) {
          inboxBatchKey = batchKey;
          inboxBatch.prune(submissions.map(item => item.id));
        }
        bodyEl.append(inboxBatch.element);
      }
      if (!submissions.length) {
        bodyEl.append(emptyState({
          message: '這個狀態目前沒有收件。',
          hint: form.status === 'published'
            ? '公開連結分享出去後，送出的表單會出現在這裡。'
            : '表單尚未發布，公開頁還不能填寫；先到編輯把狀態改為已發布。'
        }));
        return;
      }
      const list = el('div', '', 'admin-forms-list');
      submissions.forEach(submission => {
        inboxLabels.set(String(submission.id),
          new Date(submission.submitted_at).toLocaleDateString('zh-TW'));
        const firstAnswer = answerText(submission.first_answer);
        const card = el('article', '', 'admin-forms-card');
        const head = el('div', '', 'admin-forms-card-head');
        if (inboxBatch) {
          head.append(inboxBatch.checkbox(submission.id,
            `收件（${new Date(submission.submitted_at).toLocaleDateString('zh-TW')}）`));
        }
        head.append(el('h4', firstAnswer || '（未填第一欄）'));
        head.append(el('span', model.SUBMISSION_STATUS_LABELS[submission.status] || submission.status,
          `admin-forms-badge is-${submission.status}`));
        card.append(head, el('p',
          new Date(submission.submitted_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }),
          'admin-muted'));
        const detailButton = Button({
          label: selectedSubmission?.id === submission.id ? '收合詳情' : '查看詳情',
          onClick: async () => {
            if (selectedSubmission?.id === submission.id) {
              selectedSubmission = null;
              render();
              return;
            }
            // 詳情單筆撈完整 answers（issue #109），撈不到不展開空詳情。
            showStatus(statusEl, '收件詳情載入中。');
            const { data, error } = await supabase().from('form_submissions')
              .select(SUBMISSION_COLUMNS).eq('id', submission.id).maybeSingle();
            if (error || !data) return fail(error, '無法載入收件詳情，請稍後重試。');
            statusEl.hidden = true;
            selectedSubmission = data;
            render();
          }
        });
        card.append(detailButton);
        if (selectedSubmission?.id === submission.id) {
          card.append(submissionDetail(form, fields, selectedSubmission));
        }
        list.append(card);
      });
      bodyEl.append(list);
      const totalPages = Math.max(1, Math.ceil(inboxTotal / INBOX_PAGE_SIZE));
      const pagination = el('div', '', 'admin-pagination');
      pagination.setAttribute('aria-label', '收件分頁');
      const prev = Button({
        label: '上一頁',
        onClick: () => { inboxPage -= 1; selectedSubmission = null; loadSubmissions(); }
      });
      prev.disabled = inboxPage <= 1;
      const next = Button({
        label: '下一頁',
        onClick: () => { inboxPage += 1; selectedSubmission = null; loadSubmissions(); }
      });
      next.disabled = inboxPage >= totalPages;
      pagination.append(prev,
        el('span', `第 ${inboxPage} / ${totalPages} 頁（共 ${inboxTotal} 筆）`),
        next);
      bodyEl.append(pagination);
    }

    function submissionDetail(form, fields, submission) {
      const box = el('div', '', 'admin-forms-detail');
      const pairs = fields.map(field => [field.label, answerText(submission.answers?.[field.key])]);
      // 已改版欄位留下的舊答案也顯示，不遺失收件內容。
      Object.entries(submission.answers || {}).forEach(([key, value]) => {
        if (!fields.some(field => field.key === key)) pairs.push([key, answerText(value)]);
      });
      box.append(global.AdminUI.definitionList(pairs, 'admin-forms-defs'));
      const statusSelect = select(
        model.SUBMISSION_STATUSES.map(status => [status, model.SUBMISSION_STATUS_LABELS[status]]),
        submission.status);
      statusSelect.setAttribute('aria-label', '更新收件狀態');
      const updateButton = Button({
        label: '更新狀態', variant: 'primary',
        onClick: async () => {
          ctx.setButtonBusy(updateButton, true, '更新中');
          const { error } = await supabase().from('form_submissions')
            .update({ status: statusSelect.value, updated_at: new Date().toISOString() })
            .eq('id', submission.id);
          ctx.setButtonBusy(updateButton, false, '更新狀態');
          if (error) return fail(error);
          showStatus(statusEl, '收件狀態已更新。');
          selectedSubmission = null;
          loadSubmissions();
        }
      });
      const actions = el('div', '', 'admin-forms-actions');
      actions.append(labelled('處理狀態', statusSelect), updateButton);
      box.append(actions);
      return box;
    }

    document.addEventListener('staff-profile-ready', event => {
      const profile = event.detail;
      canManage = Boolean(profile)
        && global.StaffAccess.canAccess(profile, 'site_content.manage');
      currentUserId = canManage ? profile.user_id : null;
      if (!canManage) {
        forms = [];
        submissions = [];
        inboxBatch?.clear();
        bodyEl.replaceChildren();
        loadPending = false;
        global.AdminLazy?.cancel('admin-forms');
        return;
      }
      const loadPanel = () => { loadPending = false; loadAll(); };
      if (global.AdminLazy) {
        loadPending = !global.AdminLazy.onPanelFirstOpen('admin-panel-forms', 'admin-forms', loadPanel);
      } else loadPanel();
    });
    document.getElementById('admin-tab-forms')?.addEventListener('click', () => {
      // Refresh on re-entry; the first opening is already queued via
      // AdminLazy (this click listener runs before tab selection).
      if (canManage && editingId === null && !inboxFormId && !loadPending) loadAll();
    });

    ctx.formsPanel = { loadAll };
  }

  global.AdminForms = { register };
})(window);
