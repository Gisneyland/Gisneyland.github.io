(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // 諮詢處理分頁與試劑照片檢視。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { CONSULTATION_SITE_URL, GENDER_UNDISCLOSED_HINT, SCREENING_PHOTO_BUCKET,
      SCREENING_PHOTO_LABELS, SCREENING_PHOTO_PATH, createMaterialIcon, dialog,
      dirtyDialogForms, formatDate, formatResponseValue, hasResponseValue, isCurrentDialog,
      markDialogDirty, responseDetails, setButtonBusy, showStatus } = ctx;
    function appendConsultationWorkflow(response) {
      if (!window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation')) return;

      const data = response.response_data || {};
      const section = document.createElement('section');
      section.className = 'consultation-workflow';

      const heading = document.createElement('h3');
      heading.textContent = '匿名諮詢處理';
      const headingRow = document.createElement('div');
      headingRow.className = 'consultation-workflow-heading';
      const note = window.AdminUI.help('以下依匿名諮詢網題目順序整理本站可對照答案。外站未詢問或本站未收集的資料會明確標示，請依受檢者意願在外站補填；完成後將諮詢代碼存回此筆紀錄。', '匿名諮詢處理說明');

      const answerFor = key => {
        if (key === 'frequency_closed_relationship' && data[key] === 'none') return '沒有固定性伴侶';
        return hasResponseValue(data[key]) ? formatResponseValue(key, data[key]) : '未填答';
      };
      const answerWithOther = (key, otherKey) => hasResponseValue(data[otherKey])
        ? `${answerFor(key)}（${data[otherKey]}）`
        : answerFor(key);
      const yesNo = key => typeof data[key] === 'boolean'
        ? (data[key] ? '是' : '否')
        : answerFor(key);
      const responseGroup = (title, fields) => ({
        title,
        rows: fields.map(([label, key, value]) => [label, value ?? answerFor(key)])
      });
      const stdFields = [
        ['HIV', 'std_aids'], ['菜花', 'std_genital_warts'], ['梅毒', 'std_syphilis'],
        ['淋病', 'std_gonorrhea'], ['披衣菌', 'std_chlamydia'], ['疱疹', 'std_genital_herpes'],
        ['A 型肝炎', 'std_hepatitis_a'], ['C 型肝炎', 'std_hepatitis_c']
      ].map(([label, key]) => [label, key, yesNo(key)]);
      if (data.std_aids) stdFields.push(['HIV 再次篩檢原因', 'std_aids_reason', answerFor('std_aids_reason')]);
      if (data.std_other_choice) stdFields.push(['其他性病', 'std_others', answerFor('std_others')]);

      const drugFields = [
        ['G 水（GHB）', 'drug_ghb'], ['搖頭丸（MDMA）', 'drug_mdma'], ['愷他命', 'drug_ketamine'],
        ['Rush', 'drug_rush'], ['喵喵／合成卡西酮', 'drug_mephedrone'], ['海洛因', 'drug_heroin'],
        ['大麻', 'drug_weed']
      ].map(([label, key]) => [label, key, yesNo(key)]);
      const amphetamineRoutes = [
        ['吸入', data.drug_amphetamine_inhalant],
        ['注射', data.drug_amphetamine_injection],
        ['口服', data.drug_amphetamine_oral]
      ].filter(([, selected]) => selected).map(([label]) => label);
      drugFields.unshift([
        '安非他命／甲基安非他命',
        'drug_amphetamine',
        data.drug_amphetamine
          ? `是${amphetamineRoutes.length ? `（${amphetamineRoutes.join('、')}）` : ''}`
          : yesNo('drug_amphetamine')
      ]);
      if (data.drug_other_choice) drugFields.push(['其他藥物', 'drug_others', answerFor('drug_others')]);

      const noSex = data.frequency_sex === 'no';
      const noSexAnswer = '一年內沒有發生性行為';
      const riskRows = [
        ['1. 最近一年是否有性行為', 'frequency_sex'],
        ['2. 每次性行為是否全程使用保險套', 'frequency_condom', noSex ? noSexAnswer : undefined],
        ['3. 是否只與固定性伴侶發生性行為', 'frequency_closed_relationship', noSex ? noSexAnswer : undefined],
        ['4. 性行為前後或過程中是否飲酒', 'frequency_alcohol', noSex ? noSexAnswer : undefined],
        ['5. 性行為前後或過程中是否使用藥物', 'frequency_drug', noSex ? noSexAnswer : undefined],
        ['6. 最近一年是否曾感染性病', 'frequency_std'],
        ...(data.frequency_std === 'yes' ? stdFields : []),
        ['7. 最近一年是否曾使用成癮藥物', 'usage_drug'],
        ...(data.usage_drug === 'yes' ? drugFields : []),
        ...(data.usage_drug === 'yes' ? [['目前是否仍持續使用藥物', 'frequency_drug_now']] : []),
        ['8a. 透過網路認識非固定伴侶並發生性行為', 'frequency_online_dating', noSex ? noSexAnswer : undefined],
        ['8b. 在娛樂場所認識非固定伴侶並發生性行為', 'frequency_public_dating', noSex ? noSexAnswer : undefined],
        ['8c. 提供性交易服務', 'frequency_sex_service', noSex ? noSexAnswer : undefined],
        ['8d. 性消費／買春', 'frequency_sex_consumption', noSex ? noSexAnswer : undefined],
        ['9. 固定性伴侶是否為 HIV 感染者', 'closed_relationship_aids', noSex ? noSexAnswer : data.frequency_closed_relationship === 'none' ? '目前沒有固定性伴侶' : undefined],
        ['10. 最近一年是否使用過 PEP', 'frequency_pep'],
        ['11. 是否有意願使用 PEP', 'frequency_pep_willingness'],
        ['12. 是否聽過 PrEP', 'frequency_prep'],
        ['13. 是否有意願使用 PrEP', 'frequency_prep_willingness']
      ];
      const hometown = answerWithOther('hometown', 'hometown_others');
      const residence = answerWithOther('residence', 'residence_others');
      const gender = answerWithOther('gender', 'gender_others');
      const orientation = answerWithOther('orientation', 'orientation_others');
      const answerGroups = [
        {
          title: '一、風險評估',
          rows: riskRows.map(([label, key, value]) => [label, value ?? answerFor(key)])
        },
        responseGroup('二、基本資料', [
          ['性別', 'gender', gender],
          ...(data.gender === 'gender_undisclosed' ? [['性別（外站填寫建議）', '', GENDER_UNDISCLOSED_HINT]] : []),
          ['國籍', 'nationality'], ['出生年份', 'birth'],
          ['18 歲以前居住地', 'hometown', hometown], ['目前居住地', 'residence', residence],
          ['性傾向', 'orientation', orientation], ['教育程度', 'education']
        ]),
        {
          title: '三、篩檢習慣與聯絡資料',
          rows: [
            ['是否定期接受 HIV 篩檢', ({ '-1': '從未篩檢', '0': '否（偶爾篩檢）', '1': '是' })[String(data.frequency_screening)] || '未填答'],
            ['最近一次篩檢日期（本站補充，外站未詢問）', answerFor('last_screening_at')],
            ['外站選填聯絡方式', '本站未收集；如受檢者同意，請在外站另行詢問並填寫']
          ]
        }
      ];
      const answerList = document.createElement('div');
      answerList.className = 'consultation-answer-groups';
      answerGroups.forEach(group => {
        const groupSection = document.createElement('details');
        groupSection.className = 'consultation-answer-group';
        const groupHeading = document.createElement('summary');
        groupHeading.textContent = group.title;
        const details = document.createElement('dl');
        details.className = 'consultation-answers';
        group.rows.forEach(([label, value]) => {
          const term = document.createElement('dt');
          const description = document.createElement('dd');
          term.textContent = label;
          description.textContent = value;
          details.append(term, description);
        });
        groupSection.append(groupHeading, details);
        answerList.append(groupSection);
      });

      const frameToggle = document.createElement('button');
      frameToggle.className = 'admin-button secondary icon-only';
      frameToggle.type = 'button';
      frameToggle.setAttribute('aria-expanded', 'false');
      frameToggle.title = '在本頁內嵌開啟匿名諮詢網';
      frameToggle.setAttribute('aria-label', '在本頁內嵌開啟匿名諮詢網');
      frameToggle.append(createMaterialIcon('web'));
      const openLink = document.createElement('a');
      openLink.className = 'admin-button secondary icon-only';
      openLink.href = CONSULTATION_SITE_URL;
      openLink.target = '_blank';
      openLink.rel = 'noopener noreferrer';
      openLink.title = '以新分頁開啟匿名諮詢網';
      openLink.setAttribute('aria-label', '以新分頁開啟匿名諮詢網');
      openLink.append(createMaterialIcon('open_in_new'));
      const sideButton = document.createElement('button');
      sideButton.className = 'admin-button secondary icon-only';
      sideButton.type = 'button';
      sideButton.title = '並排視窗：在螢幕右半邊開啟匿名諮詢網，左半邊保留填答資料';
      sideButton.setAttribute('aria-label', '並排視窗開啟匿名諮詢網');
      sideButton.append(createMaterialIcon('vertical_split'));
      sideButton.addEventListener('click', () => {
        const availLeft = window.screen.availLeft || 0;
        const availTop = window.screen.availTop || 0;
        const width = Math.floor(window.screen.availWidth / 2);
        const features = `popup=yes,left=${availLeft + width},top=${availTop},width=${width},height=${window.screen.availHeight}`;
        const popup = window.open(CONSULTATION_SITE_URL, 'hiva-consultation', features);
        if (!popup) window.open(CONSULTATION_SITE_URL, '_blank', 'noopener,noreferrer');
      });
      const copyButton = document.createElement('button');
      copyButton.className = 'admin-button secondary icon-only';
      copyButton.type = 'button';
      copyButton.setAttribute('aria-label', '複製對照答案');
      copyButton.title = '複製對照答案';
      const copyIcon = document.createElement('span');
      copyIcon.className = 'material-icons notranslate';
      copyIcon.setAttribute('translate', 'no');
      copyIcon.setAttribute('aria-hidden', 'true');
      copyIcon.textContent = 'content_copy';
      copyButton.append(copyIcon);
      const copyStatus = document.createElement('p');
      copyStatus.className = 'admin-status';
      copyStatus.setAttribute('role', 'status');
      copyStatus.hidden = true;
      copyButton.addEventListener('click', async () => {
        try {
          const copyText = answerGroups.flatMap(group => [
            group.title,
            ...group.rows.map(([label, value]) => `${label}：${value}`)
          ]).join('\n');
          await navigator.clipboard.writeText(copyText);
          showStatus(copyStatus, '對照答案已複製。');
        } catch {
          showStatus(copyStatus, '無法複製答案，請確認瀏覽器剪貼簿權限。', true);
        }
      });
      headingRow.append(heading, note, copyButton);

      const codeForm = document.createElement('form');
      codeForm.className = 'consultation-code-form';
      const codeLabel = document.createElement('label');
      codeLabel.textContent = '諮詢代碼';
      codeLabel.htmlFor = 'consultation-code-input';
      const codeField = document.createElement('div');
      codeField.className = 'consultation-code-field';
      const codeTags = document.createElement('div');
      codeTags.className = 'consultation-code-tags';
      codeTags.setAttribute('aria-label', '已加入的諮詢代碼');
      codeTags.setAttribute('aria-live', 'polite');
      const codeEntry = document.createElement('div');
      codeEntry.className = 'consultation-code-entry';
      const codeInput = document.createElement('input');
      codeInput.type = 'text';
      codeInput.id = 'consultation-code-input';
      codeInput.maxLength = 32;
      codeInput.placeholder = '輸入代碼後按 Enter／逗號';
      codeInput.autocomplete = 'off';
      let consultationCodes = [...new Set(ctx.getConsultationCode(response).split(',').map(code => code.trim()).filter(Boolean))];

      const codeMeta = new Map(CdcUploadModel.getCodeEntries(response).map(entry => [entry.code, entry]));
      const metaFor = code => {
        if (!codeMeta.has(code)) {
          // 新代碼預設為尚未使用的單位，方便同一份問卷同時上傳地方衛生局與疾管署
          const used = new Set([...codeMeta.values()].map(entry => entry.unit));
          const unit = ['cdc', 'local'].find(key => !used.has(key)) || CdcUploadModel.DEFAULT_UNIT;
          codeMeta.set(code, { code, unit, bureau_id: null, uploaded_at: null, uploaded_by: null });
        }
        return codeMeta.get(code);
      };

      let editingCodeIndex = -1;
      const createCodeAction = (icon, text, label, className = '') => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `consultation-code-action ${className}`.trim();
        button.title = label;
        button.setAttribute('aria-label', label);
        button.append(createMaterialIcon(icon));
        const span = document.createElement('span');
        span.textContent = text;
        button.append(span);
        return button;
      };

      const commitCodeRename = (index, input) => {
        const oldCode = consultationCodes[index];
        const next = input.value.trim();
        input.setCustomValidity('');
        if (next !== oldCode) {
          if (!/^[A-Za-z0-9-]{4,32}$/.test(next)) input.setCustomValidity('每組代碼需為 4–32 個英數字或連字號。');
          else if (consultationCodes.includes(next)) input.setCustomValidity('此代碼已存在。');
          if (input.validationMessage) {
            input.reportValidity();
            return;
          }
          const meta = metaFor(oldCode);
          codeMeta.delete(oldCode);
          codeMeta.set(next, { ...meta, code: next, uploaded_at: null, uploaded_by: null });
          consultationCodes[index] = next;
          markDialogDirty('consult');
        }
        editingCodeIndex = -1;
        renderConsultationCodeTags();
      };

      const renderConsultationCodeTags = () => {
        codeTags.replaceChildren();
        codeTags.hidden = consultationCodes.length === 0;
        consultationCodes.forEach((code, index) => {
          const meta = metaFor(code);
          const isUploaded = Boolean(meta.uploaded_at);
          const isEditing = editingCodeIndex === index;
          const card = document.createElement('div');
          card.className = 'consultation-code-card';
          card.classList.toggle('is-uploaded', isUploaded);
          card.setAttribute('role', 'group');
          card.setAttribute('aria-label', `諮詢代碼 ${code}`);

          const header = document.createElement('div');
          header.className = 'consultation-code-card-header';
          let codeInputEl = null;
          if (isEditing) {
            codeInputEl = document.createElement('input');
            codeInputEl.type = 'text';
            codeInputEl.className = 'consultation-code-edit-input';
            codeInputEl.maxLength = 32;
            codeInputEl.value = code;
            codeInputEl.autocomplete = 'off';
            codeInputEl.setAttribute('aria-label', `編輯諮詢代碼 ${code}`);
            codeInputEl.addEventListener('input', () => codeInputEl.setCustomValidity(''));
            codeInputEl.addEventListener('keydown', event => {
              if (event.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                commitCodeRename(index, codeInputEl);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                editingCodeIndex = -1;
                renderConsultationCodeTags();
              }
            });
            header.append(codeInputEl);
          } else {
            const label = document.createElement('span');
            label.className = 'consultation-code-text';
            label.textContent = code;
            header.append(label);
          }
          const badge = document.createElement('span');
          badge.className = `consultation-code-status ${isUploaded ? 'is-uploaded' : 'is-pending'}`;
          badge.textContent = isUploaded ? `已上傳 ${formatDate(meta.uploaded_at)}` : '尚未上傳';
          header.append(badge);

          const body = document.createElement('div');
          body.className = 'consultation-code-card-body';
          const unitLabel = document.createElement('label');
          unitLabel.className = 'consultation-code-unit';
          const unitText = document.createElement('span');
          unitText.textContent = '上傳單位';
          const unitSelect = document.createElement('select');
          unitSelect.setAttribute('aria-label', `諮詢代碼 ${code} 上傳單位`);
          Object.entries(CdcUploadModel.UNITS).forEach(([value, text]) => unitSelect.add(new Option(text, value, false, value === meta.unit)));
          unitSelect.addEventListener('change', () => {
            meta.unit = unitSelect.value;
            meta.bureau_id = null;
            meta.uploaded_at = null;
            meta.uploaded_by = null;
            markDialogDirty('consult');
            renderConsultationCodeTags();
          });
          unitLabel.append(unitText, unitSelect);
          let bureauLabel = null;
          if (meta.unit === 'local') {
            bureauLabel = document.createElement('label');
            bureauLabel.className = 'consultation-code-unit';
            const bureauText = document.createElement('span');
            bureauText.textContent = '衛生局';
            const bureauSelect = document.createElement('select');
            bureauSelect.setAttribute('aria-label', `諮詢代碼 ${code} 上傳的地方衛生局`);
            bureauSelect.add(new Option(ctx.localBureaus.length ? '請選擇衛生局' : '尚未設定衛生局', ''));
            ctx.localBureaus.forEach(bureau => bureauSelect.add(new Option(bureau.name, bureau.id, false, bureau.id === meta.bureau_id)));
            if (meta.bureau_id && !ctx.localBureaus.some(bureau => bureau.id === meta.bureau_id)) {
              bureauSelect.add(new Option('（已刪除的衛生局）', meta.bureau_id, false, true));
            }
            bureauSelect.addEventListener('change', () => {
              meta.bureau_id = bureauSelect.value || null;
              meta.uploaded_at = null;
              meta.uploaded_by = null;
              markDialogDirty('consult');
              renderConsultationCodeTags();
            });
            bureauLabel.append(bureauText, bureauSelect);
          }

          const actions = document.createElement('div');
          actions.className = 'consultation-code-card-actions';
          if (isEditing) {
            const confirm = createCodeAction('check', '確定', `確定修改代碼 ${code}`, 'is-confirm');
            confirm.addEventListener('click', () => commitCodeRename(index, codeInputEl));
            const cancel = createCodeAction('close', '取消', '取消編輯');
            cancel.addEventListener('click', () => {
              editingCodeIndex = -1;
              renderConsultationCodeTags();
            });
            actions.append(confirm, cancel);
          } else {
            const uploadedText = isUploaded ? `取消標示代碼 ${code} 為已上傳` : `標示代碼 ${code} 為已上傳`;
            const uploaded = createCodeAction(isUploaded ? 'cloud_done' : 'cloud_upload', isUploaded ? '取消已上傳' : '標示已上傳', uploadedText, `consultation-code-uploaded${isUploaded ? ' is-on' : ''}`);
            uploaded.setAttribute('aria-pressed', String(isUploaded));
            uploaded.addEventListener('click', () => {
              const next = !meta.uploaded_at;
              meta.uploaded_at = next ? new Date().toISOString() : null;
              meta.uploaded_by = next ? ctx.activeUser?.id || null : null;
              markDialogDirty('consult');
              renderConsultationCodeTags();
            });
            const edit = createCodeAction('edit', '編輯', `編輯代碼 ${code}`);
            edit.addEventListener('click', () => {
              editingCodeIndex = index;
              renderConsultationCodeTags();
              codeTags.querySelector('.consultation-code-edit-input')?.focus();
            });
            const remove = createCodeAction('delete', '刪除', `刪除代碼 ${code}`, 'is-danger');
            remove.dataset.codeIndex = index;
            actions.append(uploaded, edit, remove);
          }
          body.append(...[unitLabel, bureauLabel, actions].filter(Boolean));
          card.append(header, body);
          codeTags.append(card);
        });
      };

      const addConsultationCodes = value => {
        const incomingCodes = value.split(/[\r\n,，;；]+/).map(code => code.trim()).filter(Boolean);
        const invalidCode = incomingCodes.find(code => !/^[A-Za-z0-9-]{4,32}$/.test(code));
        const nextCodes = [...new Set([...consultationCodes, ...incomingCodes])];
        if (invalidCode) codeInput.setCustomValidity('每組代碼需為 4–32 個英數字或連字號。');
        else codeInput.setCustomValidity('');
        if (codeInput.validationMessage) {
          codeInput.reportValidity();
          return false;
        }
        consultationCodes = nextCodes;
        markDialogDirty('consult');
        renderConsultationCodeTags();
        codeInput.value = '';
        return true;
      };

      const commitCodeInput = () => {
        if (!codeInput.value.trim()) return false;
        return addConsultationCodes(codeInput.value);
      };

      codeForm.addEventListener('input', () => markDialogDirty('consult'));
      codeForm.addEventListener('change', () => markDialogDirty('consult'));
      codeInput.addEventListener('input', () => codeInput.setCustomValidity(''));
      codeInput.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if (event.key === 'Enter' || event.key === ',' || event.key === '，' || event.key === ';' || event.key === '；') {
          if (!codeInput.value.trim() && event.key === 'Enter') return;
          event.preventDefault();
          commitCodeInput();
        } else if (event.key === 'Backspace' && !codeInput.value && consultationCodes.length) {
          consultationCodes.pop();
          markDialogDirty('consult');
          renderConsultationCodeTags();
        }
      });
      codeInput.addEventListener('paste', event => {
        const pastedText = event.clipboardData?.getData('text') || '';
        if (!/[\r\n,，;；]/.test(pastedText)) return;
        event.preventDefault();
        addConsultationCodes(pastedText);
      });
      codeTags.addEventListener('click', event => {
        const chip = event.target.closest('[data-code-index]');
        if (!chip) return;
        consultationCodes.splice(Number(chip.dataset.codeIndex), 1);
        markDialogDirty('consult');
        renderConsultationCodeTags();
        codeInput.focus();
      });
      renderConsultationCodeTags();
      const saveButton = document.createElement('button');
      saveButton.className = 'admin-button icon-only';
      saveButton.type = 'submit';
      saveButton.setAttribute('aria-label', '儲存代碼');
      saveButton.title = '儲存代碼';
      const saveIcon = document.createElement('span');
      saveIcon.className = 'material-icons notranslate';
      saveIcon.setAttribute('translate', 'no');
      saveIcon.setAttribute('aria-hidden', 'true');
      saveIcon.textContent = 'save';
      saveButton.append(saveIcon);
      codeEntry.append(codeInput, saveButton);
      codeField.append(codeTags, codeEntry);
      const saveStatus = document.createElement('p');
      saveStatus.className = 'admin-status';
      saveStatus.setAttribute('role', 'status');
      saveStatus.hidden = true;
      const framePanel = document.createElement('section');
      framePanel.className = 'consultation-frame-panel';
      framePanel.hidden = true;
      framePanel.setAttribute('aria-label', '匿名諮詢網（內嵌）');
      const frameNote = document.createElement('p');
      frameNote.className = 'admin-muted';
      frameNote.textContent = '可對照左側填答資料，直接在此填寫匿名諮詢網。若下方空白或顯示被拒絕連線，代表該網站不允許內嵌，請改用「並排視窗開啟」，將網站放在螢幕右半邊對照。';
      const frame = document.createElement('iframe');
      frame.className = 'consultation-frame';
      frame.title = '匿名諮詢網';
      frame.loading = 'lazy';
      framePanel.append(frameNote, frame);
      frameToggle.addEventListener('click', () => {
        const open = framePanel.hidden;
        if (open && !frame.getAttribute('src')) frame.src = CONSULTATION_SITE_URL;
        framePanel.hidden = !open;
        frameToggle.setAttribute('aria-expanded', String(open));
        const toggleLabel = open ? '收合內嵌的匿名諮詢網' : '在本頁內嵌開啟匿名諮詢網';
        frameToggle.title = toggleLabel;
        frameToggle.setAttribute('aria-label', toggleLabel);
        frameToggle.querySelector('.material-icons').textContent = open ? 'close_fullscreen' : 'web';
        dialog.classList.toggle('is-split', open);
      });
      const frameActions = document.createElement('div');
      frameActions.className = 'consultation-frame-actions';
      frameActions.append(frameToggle, sideButton, openLink);
      codeForm.append(codeLabel, codeField, frameActions);
      codeForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (codeInput.value.trim() && !commitCodeInput()) return;
        const codes = consultationCodes;
        if (!codes.length) codeInput.setCustomValidity('請至少輸入一組諮詢代碼。');
        else codeInput.setCustomValidity('');
        if (!codeInput.reportValidity()) return;

        const code = codes.join(',');
        const uploads = codes.map(item => metaFor(item));
        setButtonBusy(saveButton, true, '儲存中');
        const { data: updated, error } = await SiteData.responses.update(response.id, { anonymous_consult_code: code, consult_uploads: uploads }, 'id');
        setButtonBusy(saveButton, false, '儲存代碼');

        if (error || !updated) {
          if (!saveStatus.isConnected) return;
          showStatus(saveStatus, '儲存失敗。請確認資料庫已更新且帳號具管理權限。', true);
          return;
        }

        response.anonymous_consult_code = code;
        response.consult_uploads = uploads;
        response.response_data = { ...response.response_data, anonymous_consult_code: code };
        ctx.renderResponses();
        if (!isCurrentDialog(response)) return;
        dirtyDialogForms.delete('consult');
        ctx.refreshDialogMeta(response);
        showStatus(saveStatus, `已儲存 ${codes.length} 組諮詢代碼。`);
      });

      section.append(headingRow, copyStatus, codeForm, saveStatus, answerList);
      responseDetails.append(section, framePanel);
    }

    async function appendScreeningPhotos(photos) {
      const stored = photos && typeof photos === 'object' ? photos : {};
      const entries = Object.entries(stored)
        .filter(([kind, path]) => SCREENING_PHOTO_LABELS[kind] && SCREENING_PHOTO_PATH.test(String(path)) && String(path).includes(`/${kind}.`));
      const canEdit = window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation');
      if (!entries.length && !canEdit && !Object.keys(stored).length) return;

      const section = document.createElement('section');
      section.className = 'response-section photo-gallery';
      const heading = document.createElement('h3');
      heading.className = 'response-section-title';
      heading.textContent = '已上傳的陽性試劑照片';
      const content = document.createElement('div');
      content.className = 'response-photos';
      section.append(heading, content);
      section.dataset.tab = 'photos';
      // Show saved photos above the uploader so they are never pushed below the fold.
      const uploader = responseDetails.querySelector(':scope > .photo-uploader');
      if (uploader) uploader.before(section);
      else responseDetails.append(section);
      ctx.applyDialogTab();

      if (!entries.length) {
        content.textContent = Object.keys(stored).length
          ? '紀錄中的照片路徑格式不正確，無法顯示。請重新上傳。'
          : '尚未上傳照片。';
        return;
      }
      content.textContent = '照片載入中。';

      const { data, error } = await window.questionnaireSupabase.storage
        .from(SCREENING_PHOTO_BUCKET)
        .createSignedUrls(entries.map(([, path]) => path), 300);
      if (!section.isConnected) return;
      if (error || !data) {
        content.textContent = `無法載入照片（${error?.message || '無回應'}）。請確認帳號具讀取權限；若持續失敗，請聯絡管理員確認系統已更新。`;
        return;
      }

      content.replaceChildren();
      entries.forEach(([kind], index) => {
        const signedUrl = data[index]?.signedUrl;
        if (!signedUrl) return;
        const figure = document.createElement('figure');
        figure.className = 'response-photo';
        const link = document.createElement('a');
        link.href = signedUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        const image = document.createElement('img');
        image.src = signedUrl;
        image.alt = SCREENING_PHOTO_LABELS[kind];
        image.loading = 'lazy';
        image.referrerPolicy = 'no-referrer';
        link.append(image);
        const caption = document.createElement('figcaption');
        caption.textContent = SCREENING_PHOTO_LABELS[kind];
        figure.append(link, caption);
        content.append(figure);
      });
      if (!content.children.length) {
        content.textContent = `照片檔案不存在或無法讀取（${data.map(item => item?.error).filter(Boolean).join('、') || '未知原因'}）。請重新上傳。`;
      }
    }
    Object.assign(ctx, {
      appendConsultationWorkflow, appendScreeningPhotos
    });
  }

  global.AdminResponseConsultation = { register };
})(window);
