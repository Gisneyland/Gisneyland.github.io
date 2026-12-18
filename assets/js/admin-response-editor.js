(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // 紀錄編輯分頁：欄位控制項、試劑照片挑選/上傳、儲存變更。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { RESPONSE_BOOLEAN_FIELD_PATTERN, RESPONSE_EDIT_INPUT_TYPES,
      RESPONSE_EDIT_TEXTAREA_FIELDS, RESPONSE_EXTRA_OPTIONS, RESPONSE_FIELD_LABELS,
      RESPONSE_VALUE_LABELS, RESPONSE_YES_NO_FIELDS, SCREENING_PHOTO_BUCKET,
      SCREENING_PHOTO_LABELS, SCREENING_PHOTO_PATH, hasResponseValue, humanizeFieldName,
      isCurrentDialog, markDialogDirty, responseDetails, setButtonBusy, showStatus } = ctx;
    function createResponseFieldControl(key, value, coordinatesValue) {
      const id = `response-edit-${key}`;
      const optionLabels = { ...(RESPONSE_VALUE_LABELS[key] || {}), ...(RESPONSE_EXTRA_OPTIONS[key] || {}) };
      if (key === 'screening_place') {
        const picker = window.AdminPlacePicker.create({
          value: value === undefined || value === null ? '' : String(value),
          coordinates: ctx.parseCoordinates(coordinatesValue),
          localPlaces: ctx.screeningPlaces
        });
        picker.dataset.editKey = key;
        return picker;
      }
      if (key === 'hiv_positive_address') {
        const picker = window.AdminPlacePicker.create({
          value: value === undefined || value === null ? '' : String(value),
          fieldKey: key,
          localPlaces: ctx.screeningPlaces,
          mapLabel: '就診地址地圖'
        });
        picker.dataset.editKey = key;
        return picker;
      }
      const isBoolean = typeof value === 'boolean'
        || (value === undefined && RESPONSE_BOOLEAN_FIELD_PATTERN.test(key));
      const isYesNo = !isBoolean && (RESPONSE_YES_NO_FIELDS.has(key) || value === 'yes' || value === 'no');
      if (isBoolean || isYesNo || Object.keys(optionLabels).length) {
        const select = document.createElement('select');
        select.id = id;
        const options = isBoolean
          ? { true: '是', false: '否' }
          : isYesNo ? { yes: '是', no: '否', ...(RESPONSE_EXTRA_OPTIONS[key] || {}) } : optionLabels;
        const empty = new Option('（未填）', '');
        select.append(empty);
        const current = value === undefined || value === null ? '' : String(value);
        Object.entries(options).forEach(([optionValue, label]) => select.append(new Option(label, optionValue)));
        if (current && !Object.hasOwn(options, current)) select.append(new Option(current, current));
        select.value = current;
        select.dataset.editKind = isBoolean ? 'boolean' : 'string';
        select.dataset.editKey = key;
        return select;
      }
      const control = document.createElement(RESPONSE_EDIT_TEXTAREA_FIELDS.has(key) ? 'textarea' : 'input');
      control.id = id;
      if (control.tagName === 'INPUT') control.type = RESPONSE_EDIT_INPUT_TYPES[key] || 'text';
      else control.rows = 3;
      control.maxLength = key === 'hiv_positive_notes' ? 1000 : 300;
      const isList = Array.isArray(value);
      control.value = isList ? value.join(', ') : value === undefined || value === null ? '' : String(value);
      control.dataset.editKind = isList ? 'list' : control.type === 'number' ? 'number' : 'string';
      control.dataset.editKey = key;
      return control;
    }

    function readResponseFieldControl(control) {
      const kind = control.dataset.editKind;
      if (kind === 'place') return control.getValue() || undefined;
      const value = control.value.trim();
      if (value === '') return undefined;
      if (kind === 'boolean') return value === 'true';
      if (kind === 'number') return Number(value);
      if (kind === 'list') return value.split(/[,，、]/).map(item => item.trim()).filter(Boolean);
      return value;
    }

    function readResponseEditorField(control) {
      const value = readResponseFieldControl(control);
      const coordinates = control.dataset.editKey === 'screening_place' && value !== undefined
        ? control.getCoordinates() : null;
      return [value, coordinates];
    }

    function appendEditorPhotoPickers(root, kits) {
      const fields = Object.entries(SCREENING_PHOTO_LABELS).map(([kind, label]) => {
        const field = document.createElement('div');
        field.className = 'photo-uploader-field';
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.id = `response-edit-photo-${kind}`;
        const caption = document.createElement('label');
        caption.htmlFor = input.id;
        caption.textContent = label;
        const status = document.createElement('p');
        status.className = 'admin-status';
        status.setAttribute('role', 'status');
        status.hidden = true;
        const pick = { kind, field, input, status, request: null, pending: false, blob: null };
        field.append(caption, input, status);
        kits.getPanel(kind).append(field);
        input.addEventListener('change', async () => {
          const request = {};
          pick.request = request;
          pick.blob = null;
          const file = input.files?.[0];
          pick.pending = Boolean(file && kits.getResult(kind) === 'positive');
          status.hidden = true;
          if (!pick.pending) return;
          showStatus(status, '正在壓縮照片…');
          try {
            const blob = await window.ScreeningPhoto.compress(file);
            if (pick.request !== request) return;
            pick.blob = blob;
            showStatus(status, `已壓縮為 ${Math.ceil(blob.size / 1000)} KB，儲存變更時會上傳。`);
          } catch (error) {
            if (pick.request !== request) return;
            input.value = '';
            showStatus(status, error.message || '無法處理這張照片，請改選另一張。', true);
          } finally {
            if (pick.request === request) pick.pending = false;
          }
        });
        return pick;
      });
      const syncVisibility = () => fields.forEach(pick => {
        const visible = kits.getResult(pick.kind) === 'positive';
        pick.field.hidden = !visible;
        pick.input.disabled = !visible;
        if (visible) return;
        pick.input.value = '';
        pick.status.hidden = true;
        pick.request = null;
        pick.pending = false;
        pick.blob = null;
      });
      root.addEventListener('change', syncVisibility);
      syncVisibility();
      return () => fields.filter(pick => !pick.field.hidden && kits.getResult(pick.kind) === 'positive');
    }

    async function lookupOwnScreenerNumber() {
      if (!ctx.activeUser) return '';
      const { data } = await SiteData.profiles.fetchOwn(ctx.activeUser.id, SiteData.profiles.columns.screenerNumber);
      return data?.screener_number || '';
    }

    function appendResponseEditor(response, keepOpen = false) {
      if (!window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation')) return;
      const draft = ctx.isDraftResponse(response);
      const data = response.response_data || {};
      const section = document.createElement('details');
      section.className = 'response-editor';
      section.open = draft || keepOpen;
      const summary = document.createElement('summary');
      summary.className = 'response-section-title';
      summary.textContent = draft ? '草稿：補完篩檢結果並修正填答' : '修正填答與篩檢結果';
      const form = document.createElement('form');
      form.className = 'response-edit-form';
      const note = document.createElement('p');
      note.className = 'response-edit-note';
      note.append('修正填答與篩檢結果 ', window.AdminUI.help('可修正受檢者的問卷填答與篩檢結果；清空欄位會移除該筆答案。可為陽性結果選擇試劑照片，儲存變更時上傳，並於「照片」分頁查看。陽性轉介聯絡方式需由受檢者端送出，此處不會變更。', '編輯說明'));
      form.append(note);
      form.addEventListener('input', () => markDialogDirty('editor'));
      form.addEventListener('change', () => markDialogDirty('editor'));

      let kits;
      let getPhotoPicks;
      const fieldsets = [];
      const initialFields = new Map();
      const fieldsByGroup = new Map();
      ctx.responseEditFields(data).forEach(({ group, key }) => {
        if (!fieldsByGroup.has(group)) fieldsByGroup.set(group, []);
        fieldsByGroup.get(group).push(key);
      });
      fieldsByGroup.forEach((keys, title) => {
        const fieldset = document.createElement('fieldset');
        fieldsets.push(fieldset);
        fieldset.className = 'response-edit-group';
        const legend = document.createElement('legend');
        legend.textContent = title;
        fieldset.append(legend);
        keys.forEach(key => {
          const field = document.createElement('div');
          field.className = 'response-edit-field';
          if (key === 'screening_interpretation') {
            const label = document.createElement('span');
            label.id = 'response-edit-label-screening_interpretation';
            label.textContent = RESPONSE_FIELD_LABELS[key];
            const root = document.createElement('div');
            root.setAttribute('role', 'group');
            root.setAttribute('aria-labelledby', label.id);
            field.append(label, root);
            fieldset.append(field);
            kits = window.ScreeningKits.mount(root, { data, client: window.questionnaireSupabase });
            getPhotoPicks = appendEditorPhotoPickers(root, kits);
            return;
          }
          const control = createResponseFieldControl(key, data[key], data.screening_place_coordinates);
          const label = document.createElement('label');
          label.textContent = RESPONSE_FIELD_LABELS[key] || humanizeFieldName(key);
          if (control.id) label.htmlFor = control.id;
          else label.id = `response-edit-label-${key}`;
          field.append(label, control);
          fieldset.append(field);
          initialFields.set(control, JSON.stringify(readResponseEditorField(control)));
        });
        form.append(fieldset);
      });

      const actions = document.createElement('div');
      actions.className = 'response-edit-actions';
      const completeLabel = document.createElement('label');
      completeLabel.className = 'response-edit-complete';
      const complete = document.createElement('input');
      complete.type = 'checkbox';
      complete.checked = draft;
      complete.hidden = !draft;
      completeLabel.hidden = !draft;
      completeLabel.append(complete, ' 儲存後標示為已完成（需有篩檢員編號及至少一項篩檢結果）');
      const save = document.createElement('button');
      save.type = 'submit';
      save.className = 'admin-button';
      save.textContent = '儲存變更';
      const status = document.createElement('p');
      status.className = 'admin-status';
      status.setAttribute('role', 'status');
      status.hidden = true;
      actions.append(completeLabel, save);
      form.append(actions, status);

      if (draft && !hasResponseValue(data.screener)) {
        lookupOwnScreenerNumber().then(number => {
          const input = form.querySelector('[data-edit-key="screener"]');
          if (number && input && !input.value) input.value = number;
        }).catch(() => {});
      }

      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (save.disabled) return;
        const nextData = { ...response.response_data };
        initialFields.forEach((initialValue, control) => {
          const key = control.dataset.editKey;
          const [value, coordinates] = readResponseEditorField(control);
          if (JSON.stringify([value, coordinates]) === initialValue) return;
          if (value === undefined || (Array.isArray(value) && !value.length)) delete nextData[key];
          else nextData[key] = value;
          if (key === 'screening_place') {
            if (coordinates) nextData.screening_place_coordinates = coordinates.map(item => Number(item.toFixed(6))).join(',');
            else delete nextData.screening_place_coordinates;
          }
        });
        const markComplete = draft && complete.checked;
        status.hidden = true;
        if (!kits.validate({ required: markComplete })) return;
        if (markComplete && !hasResponseValue(nextData.screener)) {
          showStatus(status, '標示為已完成前，請先填寫篩檢員編號。', true);
          return;
        }
        const picks = getPhotoPicks();
        if (picks.some(pick => pick.pending)) {
          showStatus(status, '照片正在壓縮，請稍候再儲存。', true);
          return;
        }
        const photoPicks = new Map(picks.filter(pick => pick.blob).map(pick => [pick.kind, pick.blob]));
        kits.collect(nextData);
        setButtonBusy(save, true, '儲存中');
        fieldsets.forEach(fieldset => { fieldset.disabled = true; });
        complete.disabled = true;
        const update = { response_data: nextData };
        if (markComplete) update.status = 'submitted';
        let updated;
        try {
          const result = await updateResponseWithScreeningPhotos(response.id, update, 'id, status, updated_at', photoPicks);
          if (result.error || !result.data) throw new Error('儲存失敗。請確認帳號具編輯權限；若持續失敗，請聯絡管理員確認系統已更新。');
          updated = result.data;
        } catch (error) {
          if (status.isConnected) showStatus(status, error.message || '儲存失敗。', true);
          return;
        } finally {
          setButtonBusy(save, false, '儲存變更');
          fieldsets.forEach(fieldset => { fieldset.disabled = false; });
          complete.disabled = false;
        }
        response.response_data = nextData;
        response.status = updated.status || response.status;
        response.updated_at = updated.updated_at;
        ctx.renderResponses();
        if (!isCurrentDialog(response)) return;
        ctx.showResponse(response, { editorOpen: true });
        const refreshed = responseDetails.querySelector('.response-editor .admin-status');
        if (refreshed) showStatus(refreshed, '已儲存變更。');
      });

      section.append(summary, form);
      responseDetails.append(section);
    }

    function buildPhotoUploader(response) {
      const section = document.createElement('section');
      section.className = 'response-section photo-uploader';
      section.dataset.tab = 'photos';
      const heading = document.createElement('h3');
      heading.className = 'response-section-title';
      heading.textContent = '上傳陽性試劑照片';
      const note = document.createElement('p');
      note.className = 'admin-muted';
      note.textContent = '照片會先壓縮（JPEG、500 KB 以下、移除定位資訊），按「上傳並儲存」後立即存入此筆紀錄。該項目需已儲存為陽性。';
      section.append(heading, note);
      Object.entries(SCREENING_PHOTO_LABELS).forEach(([kind, label]) => {
        const field = document.createElement('div');
        field.className = 'photo-uploader-field';
        const inputId = `response-photo-${kind}`;
        const labelElement = document.createElement('label');
        labelElement.htmlFor = inputId;
        labelElement.textContent = label;
        const input = document.createElement('input');
        input.type = 'file';
        input.id = inputId;
        input.accept = 'image/*';
        const upload = document.createElement('button');
        upload.type = 'button';
        upload.className = 'admin-button';
        upload.textContent = '上傳並儲存';
        upload.disabled = true;
        const status = document.createElement('p');
        status.className = 'admin-status';
        status.setAttribute('role', 'status');
        status.hidden = true;
        let picked = null;
        input.addEventListener('change', async () => {
          picked = null;
          upload.disabled = true;
          const file = input.files?.[0];
          if (!file) { status.hidden = true; return; }
          showStatus(status, '正在壓縮照片…');
          try {
            picked = await window.ScreeningPhoto.compress(file);
            showStatus(status, `已壓縮為 ${Math.ceil(picked.size / 1000)} KB，按「上傳並儲存」完成。`);
            upload.disabled = false;
          } catch (error) {
            input.value = '';
            showStatus(status, error.message || '無法處理這張照片，請改選另一張。', true);
          }
        });
        upload.addEventListener('click', async () => {
          if (!picked) return;
          const results = response.response_data?.screening_interpretation;
          if (!(Array.isArray(results) ? results : [results]).includes(`${kind}_positive`)) {
            showStatus(status, `此紀錄尚未儲存為${kind === 'hiv' ? ' HIV' : '梅毒'}陽性，請先到「編輯」分頁設定並儲存結果。`, true);
            return;
          }
          upload.disabled = true;
          showStatus(status, '上傳中…');
          try {
            const nextData = { ...response.response_data };
            const { data: updated, error } = await updateResponseWithScreeningPhotos(
              response.id, { response_data: nextData }, 'id, updated_at', new Map([[kind, picked]])
            );
            if (error || !updated) throw new Error('無法儲存照片紀錄。請確認帳號具編輯權限後重試。');
            response.response_data = nextData;
            response.updated_at = updated.updated_at;
            ctx.renderResponses();
            if (!isCurrentDialog(response)) return;
            ctx.showResponse(response, { keepTab: true });
            const refreshed = responseDetails.querySelector('.photo-uploader .admin-status');
            if (refreshed) showStatus(refreshed, `${label}已上傳並儲存。`);
          } catch (error) {
            upload.disabled = false;
            showStatus(status, error.message || '照片上傳失敗。', true);
          }
        });
        field.append(labelElement, input, upload, status);
        section.append(field);
      });
      return section;
    }

    async function updateResponseWithScreeningPhotos(id, update, columns, photoPicks) {
      if (!photoPicks.size) return SiteData.responses.update(id, update, columns);

      const bucket = window.questionnaireSupabase.storage.from(SCREENING_PHOTO_BUCKET);
      const current = update.response_data.screening_photos;
      const photos = { ...(current && typeof current === 'object' ? current : {}) };
      const uploaded = [];
      const replaced = [];
      const remove = async paths => {
        if (!paths.length) return;
        try { await bucket.remove(paths); } catch { /* Best-effort cleanup. */ }
      };
      let result;
      try {
        for (const [kind, blob] of photoPicks) {
          // Record ids are numeric, so use a UUID folder like the questionnaire server does.
          const path = `${crypto.randomUUID()}/${kind}.jpg`;
          const { error } = await bucket.upload(path, blob, { contentType: 'image/jpeg', cacheControl: '0', upsert: false });
          if (error) throw new Error(`${SCREENING_PHOTO_LABELS[kind]}上傳失敗（${error.message || '權限不足'}）。請確認帳號具編輯權限；若持續失敗，請聯絡管理員確認系統已更新。`);
          uploaded.push(path);
          const previous = photos[kind];
          if (typeof previous === 'string' && SCREENING_PHOTO_PATH.test(previous) && previous.includes(`/${kind}.`)) {
            replaced.push(previous);
          }
          photos[kind] = path;
        }
        result = await SiteData.responses.update(id, { ...update, response_data: { ...update.response_data, screening_photos: photos } }, columns);
      } catch (error) {
        await remove(uploaded);
        throw error;
      }
      if (result.error || !result.data) {
        await remove(uploaded);
      } else {
        update.response_data.screening_photos = photos;
        // Keep the recorded photos intact until the new paths are saved.
        const remaining = new Set(Object.values(photos));
        await remove(replaced.filter(path => !remaining.has(path)));
      }
      return result;
    }
    Object.assign(ctx, {
      appendEditorPhotoPickers, appendResponseEditor, buildPhotoUploader, createResponseFieldControl, lookupOwnScreenerNumber, readResponseEditorField, readResponseFieldControl, updateResponseWithScreeningPhotos
    });
  }

  global.AdminResponseEditor = { register };
})(window);
