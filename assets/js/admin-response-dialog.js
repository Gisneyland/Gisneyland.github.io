(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // 篩檢紀錄詳情對話框：開啟/分頁/總覽/待辦面板。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { RESPONSE_CONDITIONAL_GROUPS, RESPONSE_DETAIL_GROUPS, RESPONSE_EDIT_SKIP_FIELDS,
      RESPONSE_FIELD_LABELS, dialog, dirtyDialogForms, formatDate, formatResponseValue,
      hasResponseValue, humanizeFieldName, isCurrentDialog, isDialogDirty, pageSize,
      responseDetails, responseNextButton, responsePosition, responsePrevButton,
      responseSubtitle, responseTabs, showStatus } = ctx;
    function buildTasksPanel(response) {
      const tasks = ctx.getResponseTasks(response);
      if (!tasks.length) return null;
      const canEdit = window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation');
      const section = document.createElement('section');
      section.className = 'response-section task-panel';
      section.dataset.tab = 'tasks';
      const heading = document.createElement('h3');
      heading.className = 'response-section-title';
      const summary = ExternalTasksModel.summarize(tasks);
      heading.textContent = `待辦事項（${summary.done} / ${summary.total} 已完成）`;
      const list = document.createElement('ul');
      list.className = 'task-list';
      const status = document.createElement('p');
      status.className = 'admin-status';
      status.setAttribute('role', 'status');
      status.hidden = true;
      tasks.forEach(task => {
        const item = document.createElement('li');
        item.className = task.done ? 'is-done' : task.locked ? 'is-locked' : 'is-pending';
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = task.done;
        box.disabled = !canEdit || task.locked;
        label.append(box, ` ${task.link.label}`);
        if (task.locked) {
          const note = document.createElement('small');
          note.className = 'admin-muted';
          note.textContent = '（已完成其他外國問卷，每筆紀錄僅需填一份）';
          label.append(note);
        }
        const open = document.createElement('a');
        open.className = 'admin-button secondary';
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
        if (ExternalTasksModel.isSafeUrl(task.link.url)) open.href = task.link.url;
        open.textContent = '開啟 ↗';
        box.addEventListener('change', async () => {
          box.disabled = true;
          const nextProgress = ExternalTasksModel.setDone(response.task_progress, task.link.id, box.checked, new Date().toISOString(), ctx.activeUser?.id);
          const { data, error } = await SiteData.responses.update(response.id, { task_progress: nextProgress }, 'id');
          if (error || !data) {
            box.checked = !box.checked;
            box.disabled = false;
            showStatus(status, '儲存失敗，請確認資料庫已更新且帳號具編輯權限。', true);
            return;
          }
          response.task_progress = nextProgress;
          ctx.renderResponses();
          if (!isCurrentDialog(response) || !section.isConnected) return;
          section.replaceWith(buildTasksPanel(response));
          applyDialogTab();
          refreshDialogMeta(response);
        });
        item.append(label, open);
        list.append(item);
      });
      section.append(heading, list, status);
      return section;
    }
    // 列表列只有投影欄位（issue #109）：開啟詳情前先單筆撈完整答案並
    // 合併回同一物件（列表與編輯共用身分），撈不到就不開，避免編輯器
    // 以投影子集覆寫 response_data 洗掉其他答案。
    let detailFetchRun = 0;
    async function ensureFullResponse(response) {
      if (response._detailLoaded) return true;
      const { data, error } = await SiteData.responses.get(response.id);
      if (error || !data) return false;
      Object.assign(response, data);
      response._detailLoaded = true;
      return true;
    }
    function showResponse(response, { editorOpen = false, keepTab = false } = {}) {
      if (!response._detailLoaded) {
        const run = ++detailFetchRun;
        showStatus(ctx.dashboardStatus, '詳情載入中。');
        ensureFullResponse(response).then(ok => {
          if (run !== detailFetchRun) return;
          if (!ok) {
            showStatus(ctx.dashboardStatus, '無法載入詳情，請稍後重試。', true);
            return;
          }
          showResponse(response, { editorOpen, keepTab });
        });
        return;
      }
      responseDetails.replaceChildren();
      dialog.classList.remove('is-split');
      ctx.currentDialogResponse = response;
      dirtyDialogForms.clear();
      window.AdminUI?.closeHelp();
      const data = response.response_data || {};
      const tasksPanel = buildTasksPanel(response);
      if (tasksPanel) responseDetails.append(tasksPanel);
      ctx.appendResponseEditor(response, editorOpen);
      ctx.appendConsultationWorkflow(response);
      const knownFields = new Set(RESPONSE_DETAIL_GROUPS.flatMap(group => group.fields));
      const groups = [
        {
          title: '提交資訊',
          fields: [
            ['record_id', '資料編號', response.id],
            ['created_at', '送出時間', formatDate(response.created_at)],
            ['language', '填答語言', response.language === 'en' ? 'English' : '繁體中文'],
            ['schema_version', '問卷版本', response.schema_version ? `第 ${response.schema_version} 版` : ''],
            ['status', '處理狀態', ctx.isDraftResponse(response) ? '草稿（待篩檢員完成）' : '已完成']
          ]
        },
        ...RESPONSE_DETAIL_GROUPS.map(group => ({
          title: group.title,
          fields: group.fields.map(key => [key, RESPONSE_FIELD_LABELS[key] || humanizeFieldName(key), data[key]])
        })),
        {
          title: '其他資料',
          fields: Object.entries(data)
            .filter(([key]) => !knownFields.has(key))
            .sort(([left], [right]) => left.localeCompare(right, 'zh-TW'))
            .map(([key, value]) => [key, humanizeFieldName(key), value])
        }
      ];

      let sectionIndex = 0;
      groups.forEach(group => {
        const conditionalRules = new Map();
        const conditionalChildren = new Map();
        RESPONSE_CONDITIONAL_GROUPS.forEach(rule => {
          const children = ctx.isDraftResponse(response) && rule.parent === 'screening_interpretation'
            ? rule.children.filter(key => key !== 'hiv_positive_contacts')
            : rule.children;
          children.forEach(key => conditionalRules.set(key, rule));
        });
        const visibleFields = group.fields.filter(([key, , value]) => {
          if (key === 'screening_photos' || key === 'anonymous_consult_code' || !hasResponseValue(value)) return false;
          const rule = conditionalRules.get(key);
          return !rule || rule.isActive(data);
        });
        if (!visibleFields.length) return;

        visibleFields.forEach(field => {
          const rule = conditionalRules.get(field[0]);
          if (!rule) return;
          const children = conditionalChildren.get(rule.parent) || [];
          children.push(field);
          conditionalChildren.set(rule.parent, children);
        });

        const section = document.createElement('details');
        section.className = 'response-section';
        section.setAttribute('aria-labelledby', `response-section-${sectionIndex}`);
        const heading = document.createElement('summary');
        heading.id = `response-section-${sectionIndex}`;
        heading.className = 'response-section-title';
        heading.textContent = group.title;
        const fieldsList = document.createElement('dl');
        fieldsList.className = 'response-details';

        const appendConditionalChildren = (container, parentKey, depth = 0) => {
          const children = conditionalChildren.get(parentKey);
          if (!children?.length) return;

          const relatedGroup = document.createElement('div');
          relatedGroup.className = 'response-related-fields';
          if (depth === 0) {
            const relatedHeading = document.createElement('p');
            relatedHeading.className = 'response-related-heading';
            relatedHeading.textContent = '條件式追問';
            relatedGroup.append(relatedHeading);
          }

          children.forEach(([childKey, childLabel, childValue]) => {
            const relatedAnswer = document.createElement('div');
            relatedAnswer.className = 'response-related-answer';
            const relatedLabel = document.createElement('span');
            const relatedValue = document.createElement('span');
            relatedLabel.className = 'response-related-label';
            relatedLabel.textContent = childLabel;
            relatedValue.textContent = formatResponseValue(childKey, childValue);
            relatedAnswer.append(relatedLabel, relatedValue);
            appendConditionalChildren(relatedAnswer, childKey, depth + 1);
            relatedGroup.append(relatedAnswer);
          });

          container.append(relatedGroup);
        };

        visibleFields.filter(([key]) => !conditionalRules.has(key)).forEach(([key, label, value]) => {
          const term = document.createElement('dt');
          const description = document.createElement('dd');
          term.textContent = label;
          description.textContent = key === 'created_at' ? value : formatResponseValue(key, value);
          appendConditionalChildren(description, key);
          fieldsList.append(term, description);
        });

        section.append(heading, fieldsList);
        responseDetails.append(section);
        sectionIndex += 1;
      });
      responseDetails.querySelectorAll(':scope > .response-section:not(.task-panel)').forEach(section => {
        section.open = true;
        section.dataset.tab = 'answers';
      });
      responseDetails.querySelectorAll(':scope > .response-editor').forEach(section => { section.dataset.tab = 'edit'; section.open = true; });
      responseDetails.querySelectorAll(':scope > .consultation-workflow, :scope > .consultation-frame-panel').forEach(section => { section.dataset.tab = 'consult'; });
      const paymentPanel = ctx.buildPaymentReconciliation();
      if (paymentPanel) responseDetails.append(paymentPanel);
      const relatedProfile = ctx.activeStaffProfile;
      const relatedUser = ctx.activeUser?.id;
      const relatedCurrent = () => isCurrentDialog(response) && relatedUser === ctx.activeUser?.id;
      const stockPanel = window.KitInventory?.build(response, relatedProfile, () => relatedCurrent()
        && window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.read')
        && window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation'));
      const documentPanel = window.ScreeningDocuments?.build(response, relatedProfile, () => relatedCurrent()
        && ctx.canReconcilePayments(ctx.activeStaffProfile));
      if (stockPanel) {
        stockPanel.classList.add('response-stock-link');
        responseDetails.append(stockPanel);
      }
      if (documentPanel) {
        documentPanel.classList.add('response-document-link');
        responseDetails.append(documentPanel);
      }
      const hasPhotos = Boolean(data.screening_photos && typeof data.screening_photos === 'object' && Object.keys(data.screening_photos).length);
      const canEditPhotos = window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation');
      if (canEditPhotos) responseDetails.append(ctx.buildPhotoUploader(response));
      setupDialogTabs(response, { hasPhotos: hasPhotos || canEditPhotos, preferred: editorOpen ? 'edit' : (keepTab ? ctx.activeDialogTab : 'overview') });
      updateDialogHeader(response);
      if (!dialog.open) dialog.showModal();
      dialog.scrollTop = 0;
      if (paymentPanel) ctx.loadPaymentReconciliation(response, paymentPanel);
      ctx.appendScreeningPhotos(data.screening_photos).catch(() => {});
    }
    function requestCloseDialog() {
      if (isDialogDirty() && !window.confirm('尚有未儲存的修改，確定要關閉？')) return;
      dirtyDialogForms.clear();
      dialog.close();
    }

    function refreshDialogMeta(response) {
      updateDialogHeader(response);
      const overview = responseDetails.querySelector(':scope > .response-overview');
      if (overview) {
        overview.replaceWith(buildOverviewPanel(response));
        applyDialogTab();
      }
    }

    function updateDialogHeader(response) {
      const state = CdcUploadModel.getUploadState(response);
      const data = response.response_data || {};
      responseSubtitle.replaceChildren();
      const badge = document.createElement('span');
      badge.className = `response-status-badge is-${state.key}`;
      badge.textContent = CdcUploadModel.stateLabel(state, ctx.localBureaus);
      responseSubtitle.append(badge, ` ${formatDate(response.created_at)}｜${data.screener || '未填篩檢員'}｜${ctx.placeDisplayName(response) || '未填地點'}`);
      const list = ctx.getFilteredResponses();
      const index = list.findIndex(entry => entry.id === response.id);
      responsePosition.textContent = index < 0 ? '不在目前篩選中' : `${index + 1} / ${list.length}`;
      responsePrevButton.disabled = index <= 0;
      responseNextButton.disabled = index < 0 || index >= list.length - 1;
    }

    function navigateResponse(delta) {
      if (!ctx.currentDialogResponse) return;
      const list = ctx.getFilteredResponses();
      const index = list.findIndex(entry => entry.id === ctx.currentDialogResponse.id);
      const next = list[index + delta];
      if (index < 0 || !next) return;
      if (isDialogDirty() && !window.confirm('尚有未儲存的修改，仍要切換到其他紀錄？')) return;
      const page = Math.floor((index + delta) / pageSize) + 1;
      if (page !== ctx.currentPage) {
        ctx.currentPage = page;
        ctx.renderResponses();
      }
      showResponse(next, { keepTab: true });
    }

    function dialogTabDefinitions(response, hasPhotos) {
      const tabs = [{ key: 'overview', label: '概覽' }, { key: 'answers', label: '問卷答案' }];
      if (responseDetails.querySelector(':scope > [data-tab="edit"]')) tabs.push({ key: 'edit', label: '編輯' });
      if (responseDetails.querySelector(':scope > [data-tab="consult"]')) tabs.push({ key: 'consult', label: '諮詢與上傳' });
      const tasks = ctx.getResponseTasks(response);
      if (tasks.length) {
        const summary = ExternalTasksModel.summarize(tasks);
        tabs.push({ key: 'tasks', label: '待辦', badge: summary.pending ? String(summary.pending) : '' });
      }
      if (hasPhotos) tabs.push({ key: 'photos', label: '照片' });
      return tabs;
    }

    function setupDialogTabs(response, { hasPhotos, preferred }) {
      const tasksPanel = responseDetails.querySelector(':scope > .task-panel');
      if (tasksPanel) tasksPanel.dataset.tab = 'tasks';
      const tabs = dialogTabDefinitions(response, hasPhotos);
      ctx.activeDialogTab = tabs.some(tab => tab.key === preferred) ? preferred : 'overview';
      responseTabs.replaceChildren(...tabs.map(tab => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'response-tab';
        button.id = `response-tab-${tab.key}`;
        button.dataset.tab = tab.key;
        button.setAttribute('role', 'tab');
        button.append(tab.label);
        if (tab.badge) {
          const badge = document.createElement('span');
          badge.className = 'response-tab-badge';
          badge.textContent = tab.badge;
          button.append(badge);
          button.setAttribute('aria-label', `${tab.label}，${tab.badge} 項未完成`);
        }
        button.addEventListener('click', () => selectDialogTab(tab.key));
        button.addEventListener('keydown', event => {
          const buttons = [...responseTabs.querySelectorAll('[role="tab"]')];
          const index = buttons.indexOf(button);
          const target = { ArrowRight: buttons[(index + 1) % buttons.length], ArrowLeft: buttons[(index - 1 + buttons.length) % buttons.length], Home: buttons[0], End: buttons[buttons.length - 1] }[event.key];
          if (!target) return;
          event.preventDefault();
          target.focus();
          selectDialogTab(target.dataset.tab);
        });
        return button;
      }));
      selectDialogTab(ctx.activeDialogTab);
    }

    function selectDialogTab(key) {
      ctx.activeDialogTab = key;
      window.AdminUI?.closeHelp();
      responseTabs.querySelectorAll('[role="tab"]').forEach(button => {
        const active = button.dataset.tab === key;
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
        button.classList.toggle('is-active', active);
      });
      responseDetails.setAttribute('aria-labelledby', `response-tab-${key}`);
      responseDetails.querySelector(':scope > .response-overview')?.remove();
      if (key === 'overview' && ctx.currentDialogResponse) responseDetails.prepend(buildOverviewPanel(ctx.currentDialogResponse));
      applyDialogTab();
    }

    function applyDialogTab() {
      Array.from(responseDetails.children).forEach(child => {
        child.classList.toggle('is-tab-hidden', (child.dataset.tab || 'answers') !== ctx.activeDialogTab);
      });
      const frame = responseDetails.querySelector(':scope > .consultation-frame-panel');
      dialog.classList.toggle('is-split', ctx.activeDialogTab === 'consult' && Boolean(frame) && !frame.hidden);
    }

    function buildOverviewPanel(response) {
      const data = response.response_data || {};
      const state = CdcUploadModel.getUploadState(response);
      const panel = document.createElement('section');
      panel.className = 'response-overview';
      panel.dataset.tab = 'overview';

      const next = document.createElement('div');
      next.className = `overview-next is-${state.key}`;
      const nextTitle = document.createElement('strong');
      const nextText = document.createElement('span');
      const nextAction = document.createElement('button');
      nextAction.type = 'button';
      nextAction.className = 'admin-button';
      const canEdit = window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation');
      const goto = tab => () => {
        selectDialogTab(tab);
        responseTabs.querySelector(`[data-tab="${tab}"]`)?.focus();
      };
      if (state.key === 'draft') {
        nextTitle.textContent = '下一步：完成草稿';
        nextText.textContent = '補完篩檢結果與篩檢員編號後，標示為已完成。';
        nextAction.textContent = '前往編輯';
        nextAction.addEventListener('click', goto('edit'));
      } else if (state.key === 'needs-code') {
        nextTitle.textContent = '下一步：填寫諮詢代碼';
        nextText.textContent = '到匿名諮詢網完成諮詢，並將代碼存回此筆紀錄。';
        nextAction.textContent = '前往諮詢與上傳';
        nextAction.addEventListener('click', goto('consult'));
      } else if (state.key === 'needs-upload') {
        nextTitle.textContent = `下一步：${CdcUploadModel.stateLabel(state, ctx.localBureaus)}`;
        nextText.textContent = state.pending.map(entry => `${entry.code}→${CdcUploadModel.unitLabel(entry, ctx.localBureaus)}`).join('、');
        nextAction.textContent = '前往諮詢與上傳';
        nextAction.addEventListener('click', goto('consult'));
      } else {
        nextTitle.textContent = '串接已完成';
        nextText.textContent = '所有諮詢代碼皆已上傳。';
      }
      next.append(nextTitle, nextText);
      if (canEdit && state.key !== 'uploaded') next.append(nextAction);
      panel.append(next);

      const tasks = ctx.getResponseTasks(response);
      if (tasks.length) {
        const summary = ExternalTasksModel.summarize(tasks);
        const row = document.createElement('div');
        row.className = `overview-tasks${summary.pending ? ' is-pending' : ' is-done'}`;
        const text = document.createElement('span');
        text.textContent = summary.pending ? `外部待辦：還有 ${summary.pending} 項未完成（${summary.done} / ${summary.total}）` : `外部待辦：${summary.total} 項皆已完成`;
        row.append(text);
        if (summary.pending) {
          const open = document.createElement('button');
          open.type = 'button';
          open.className = 'admin-button secondary';
          open.textContent = '查看待辦';
          open.addEventListener('click', goto('tasks'));
          row.append(open);
        }
        panel.append(row);
      }

      const facts = document.createElement('dl');
      facts.className = 'overview-facts';
      const nationalities = ctx.getResponseNationalities(response).map(ctx.formatNationalityLabel).join('、');
      [
        ['篩檢員', data.screener],
        ['篩檢地點', ctx.placeDisplayName(response)],
        ['篩檢時間', data.screening_at ? (/^\d{4}-\d{2}-\d{2}$/.test(String(data.screening_at)) || Number.isNaN(Date.parse(data.screening_at)) ? formatResponseValue('screening_at', data.screening_at) : formatDate(data.screening_at)) : ''],
        ['篩檢結果', hasResponseValue(data.screening_interpretation) ? formatResponseValue('screening_interpretation', data.screening_interpretation) : ''],
        ['國籍', nationalities],
        ['諮詢代碼', getConsultationCode(response).split(',').map(code => code.trim()).filter(Boolean).join('、')]
      ].forEach(([label, value]) => {
        const term = document.createElement('dt');
        const description = document.createElement('dd');
        term.textContent = label;
        description.textContent = value || '未填寫';
        if (!value) description.className = 'admin-muted';
        facts.append(term, description);
      });
      panel.append(facts);
      return panel;
    }

    function getConsultationCode(response) {
      if (Object.hasOwn(response, 'anonymous_consult_code')) {
        return response.anonymous_consult_code || '';
      }
      return response.response_data?.anonymous_consult_code || '';
    }

    function responseEditFields(data) {
      const known = new Set();
      const fields = [];
      RESPONSE_DETAIL_GROUPS.forEach(group => group.fields.forEach(key => {
        if (RESPONSE_EDIT_SKIP_FIELDS.has(key) || known.has(key)) return;
        known.add(key);
        fields.push({ group: group.title, key });
      }));
      Object.keys(data).sort((left, right) => left.localeCompare(right, 'zh-TW')).forEach(key => {
        if (RESPONSE_EDIT_SKIP_FIELDS.has(key) || known.has(key)) return;
        const value = data[key];
        if (value && typeof value === 'object' && !Array.isArray(value)) return;
        fields.push({ group: '其他資料', key });
      });
      return fields;
    }
    Object.assign(ctx, {
      applyDialogTab, buildOverviewPanel, buildTasksPanel, dialogTabDefinitions, getConsultationCode, navigateResponse, refreshDialogMeta, requestCloseDialog, responseEditFields, selectDialogTab, setupDialogTabs, showResponse, updateDialogHeader
    });
  }

  global.AdminResponseDialog = { register };
})(window);
