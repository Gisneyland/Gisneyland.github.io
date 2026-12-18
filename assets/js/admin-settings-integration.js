(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // 設定「外部串接」：待辦連結、機構地點、地方衛生局主檔。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { bureauCard, bureauForm, bureauList, bureauStatus, externalLinkCard,
      externalLinkForm, externalLinkList, externalLinkStatus, institutionCard, institutionForm,
      institutionList, institutionStatus, linkNationalityOptions, linkNationalitySearch,
      linkNationalitySelected, selectedLinkNationalities, showStatus } = ctx;
    async function loadExternalLinks() {
      const { data, error } = await window.questionnaireSupabase
        .from('external_links')
        .select('id, kind, nationality, nationalities, match_keywords, label, url')
        .order('created_at', { ascending: true });
      if (error) {
        showStatus(externalLinkStatus, '無法載入待辦連結，請確認已執行最新資料庫更新。', true);
        return;
      }
      ctx.externalLinks = data || [];
      renderExternalLinks();
    }

    function countryChoices() {
      const names = new Intl.DisplayNames(['zh-TW'], { type: 'region' });
      const choices = [];
      for (let first = 65; first <= 90; first += 1) {
        for (let second = 65; second <= 90; second += 1) {
          const code = String.fromCharCode(first, second);
          let name = '';
          try { name = names.of(code); } catch { /* 非有效區域碼 */ }
          if (name && name !== code) choices.push({ code, name });
        }
      }
      return choices;
    }

    function describeNationality(value) {
      const match = countryChoices().find(choice => choice.code === String(value).toUpperCase());
      return match ? `${match.name} (${match.code})` : value;
    }

    function renderLinkNationalities() {
      linkNationalitySelected.replaceChildren(...[...selectedLinkNationalities].map(code => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'selected-value';
        chip.dataset.removeLinkNationality = code;
        chip.setAttribute('aria-label', `移除國籍 ${describeNationality(code)}`);
        chip.textContent = `${describeNationality(code)} ×`;
        return chip;
      }));
      linkNationalityOptions.querySelectorAll('input[data-link-nationality]').forEach(box => {
        box.checked = selectedLinkNationalities.has(box.value);
      });
    }

    function setLinkNationalities(codes) {
      selectedLinkNationalities.clear();
      codes.forEach(code => selectedLinkNationalities.add(code));
      linkNationalitySearch.value = '';
      filterLinkNationalities();
      renderLinkNationalities();
    }

    function filterLinkNationalities() {
      const query = linkNationalitySearch.value.trim().toLocaleLowerCase();
      linkNationalityOptions.querySelectorAll('.admin-nationality-option').forEach(option => {
        option.hidden = query !== '' && !option.dataset.searchText.includes(query);
      });
    }

    function initializeLinkNationalityPicker() {
      linkNationalityOptions.replaceChildren(...countryChoices().map(choice => {
        const label = document.createElement('label');
        label.className = 'admin-nationality-option';
        label.dataset.searchText = `${choice.name} ${choice.code}`.toLocaleLowerCase();
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = choice.code;
        box.dataset.linkNationality = 'true';
        const name = document.createElement('span');
        name.className = 'admin-nationality-option-name';
        name.textContent = `${choice.name} (${choice.code})`;
        label.append(box, name);
        return label;
      }));
      linkNationalitySearch.addEventListener('input', filterLinkNationalities);
      linkNationalityOptions.addEventListener('change', event => {
        const box = event.target;
        if (!box.matches('input[data-link-nationality]')) return;
        if (box.checked) selectedLinkNationalities.add(box.value);
        else selectedLinkNationalities.delete(box.value);
        renderLinkNationalities();
      });
      linkNationalitySelected.addEventListener('click', event => {
        const button = event.target.closest('[data-remove-link-nationality]');
        if (!button) return;
        selectedLinkNationalities.delete(button.dataset.removeLinkNationality);
        renderLinkNationalities();
      });
    }

    function renderExternalLinks() {
      if (!externalLinkCard) return;
      externalLinkCard.hidden = !window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.read');
      const canEdit = window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation');
      externalLinkForm.hidden = !canEdit;
      externalLinkList.replaceChildren(...ctx.externalLinks.map(link => {
        const item = document.createElement('li');
        item.className = 'external-link-item';
        const text = document.createElement('div');
        text.className = 'external-link-text';
        const target = link.kind === 'nationality_questionnaire'
          ? ExternalTasksModel.linkNationalities(link).map(code => describeNationality(code.toUpperCase())).join('、')
          : ((link.match_keywords || []).join('、') || '全部地點');
        const badge = document.createElement('span');
        badge.className = 'external-link-kind';
        badge.textContent = ExternalTasksModel.KINDS[link.kind] || link.kind;
        const title = document.createElement('strong');
        title.textContent = link.label;
        const meta = document.createElement('span');
        meta.className = 'admin-muted';
        meta.textContent = target;
        text.append(badge, title, meta);
        if (ExternalTasksModel.isSafeUrl(link.url)) {
          const anchor = document.createElement('a');
          anchor.className = 'external-link-url';
          anchor.href = link.url;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          anchor.title = link.url;
          anchor.textContent = link.url;
          text.append(anchor);
        } else {
          const raw = document.createElement('span');
          raw.className = 'external-link-url admin-muted';
          raw.textContent = link.url || '（無網址）';
          text.append(raw);
        }
        item.append(text);
        if (canEdit) {
          const actions = document.createElement('div');
          actions.className = 'external-link-actions';
          const edit = document.createElement('button');
          edit.type = 'button';
          edit.className = 'admin-button secondary';
          edit.textContent = '編輯';
          edit.addEventListener('click', () => {
            const values = externalLinkForm.elements;
            values.id.value = link.id;
            values.kind.value = link.kind;
            setLinkNationalities(ExternalTasksModel.linkNationalities(link).map(code => code.toUpperCase()));
            values.keywords.value = (link.match_keywords || []).join(', ');
            values.label.value = link.label;
            values.url.value = link.url;
            syncExternalLinkKind();
            document.getElementById('external-link-cancel').hidden = false;
            externalLinkForm.scrollIntoView({ block: 'center', behavior: 'smooth' });
            values.label.focus({ preventScroll: true });
          });
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'admin-button secondary';
          remove.textContent = '刪除';
          remove.addEventListener('click', async () => {
            if (!await window.AdminUI.confirmDialog({ title: '刪除待辦連結', message: `確定刪除「${link.label}」？已記錄的完成狀態也會一併失效。`, confirmLabel: '確定刪除' })) return;
            const { data, error } = await window.questionnaireSupabase.from('external_links').delete().eq('id', link.id).select('id');
            if (error || !data?.length) { showStatus(externalLinkStatus, '刪除失敗，請確認帳號具編輯權限。', true); return; }
            ctx.externalLinks = ctx.externalLinks.filter(entry => entry.id !== link.id);
            renderExternalLinks();
            ctx.renderResponses();
            showStatus(externalLinkStatus, '已刪除。');
          });
          actions.append(edit, remove);
          item.append(actions);
        }
        return item;
      }));
    }

    function syncExternalLinkKind() {
      const kind = externalLinkForm.elements.kind.value;
      externalLinkForm.querySelectorAll('[data-kind]').forEach(label => { label.hidden = label.dataset.kind !== kind; });
    }

    function initializeExternalLinkSettings() {
      if (!externalLinkForm) return;
      initializeLinkNationalityPicker();
      const cancel = document.getElementById('external-link-cancel');
      const reset = () => { externalLinkForm.reset(); externalLinkForm.elements.id.value = ''; setLinkNationalities([]); cancel.hidden = true; syncExternalLinkKind(); };
      externalLinkForm.elements.kind.addEventListener('change', syncExternalLinkKind);
      cancel.addEventListener('click', reset);
      externalLinkForm.addEventListener('submit', async event => {
        event.preventDefault();
        const values = externalLinkForm.elements;
        const kind = values.kind.value;
        const record = {
          kind,
          nationality: kind === 'nationality_questionnaire' ? [...selectedLinkNationalities][0] || '' : '',
          nationalities: kind === 'nationality_questionnaire' ? [...selectedLinkNationalities] : [],
          match_keywords: kind === 'agency_site'
            ? [...new Set(values.keywords.value.split(/[,，、;；]+/).map(word => word.trim()).filter(Boolean))]
            : [],
          label: values.label.value.trim(),
          url: values.url.value.trim()
        };
        if (kind === 'nationality_questionnaire' && !record.nationalities.length) { showStatus(externalLinkStatus, '請至少選擇一個國籍。', true); return; }
        if (!ExternalTasksModel.isSafeUrl(record.url)) { showStatus(externalLinkStatus, '網址需以 http:// 或 https:// 開頭。', true); return; }
        const id = values.id.value;
        const table = window.questionnaireSupabase.from('external_links');
        const { data, error } = await (id ? table.update(record).eq('id', id) : table.insert(record))
          .select('id, kind, nationality, nationalities, match_keywords, label, url').maybeSingle();
        if (error || !data) { showStatus(externalLinkStatus, '儲存失敗，請確認帳號具編輯權限。', true); return; }
        ctx.externalLinks = id ? ctx.externalLinks.map(entry => (entry.id === id ? data : entry)) : [...ctx.externalLinks, data];
        reset();
        renderExternalLinks();
        ctx.renderResponses();
        showStatus(externalLinkStatus, '已儲存連結。');
      });
      syncExternalLinkKind();
    }
    async function loadScreeningInstitutions() {
      const { data, error } = await window.questionnaireSupabase
        .from('screening_institutions')
        .select('id, name, address, contact, staff, aliases, coordinates')
        .order('created_at', { ascending: true });
      if (error) {
        showStatus(institutionStatus, '無法載入機構清單，請確認已執行最新資料庫更新。', true);
        return;
      }
      ctx.screeningInstitutions = data || [];
      syncInstitutionPlaces();
      renderInstitutions();
      loadInstitutionStaffNames();
    }

    // 只取得暱稱（不含姓名與電話），讓編輯機構的人員也能從帳號挑選。
    async function loadInstitutionStaffNames() {
      const pickLabel = document.getElementById('screening-institution-staff-pick-label');
      const pick = document.getElementById('screening-institution-staff-pick');
      if (!pick || !window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation')) return;
      const { data, error } = await window.questionnaireSupabase.rpc('list_staff_nicknames');
      if (error || !data?.length) return;
      pick.replaceChildren(pick.options[0], ...data.map(entry => new Option(entry.nickname, entry.nickname)));
      pickLabel.hidden = false;
    }

    // 有座標的機構也是常用地點：可在地點選擇器搜尋，並用於問卷地點對應。
    function syncInstitutionPlaces() {
      [ctx.screeningPlaces, ctx.screeningPlanPlaces].forEach(places => {
        for (let index = places.length - 1; index >= 0; index -= 1) {
          if (places[index].institutionId) places.splice(index, 1);
        }
        ctx.screeningInstitutions.forEach(institution => {
          if (!window.AdminPlacePicker.validCoordinates(institution.coordinates)) return;
          places.push({
            institutionId: institution.id,
            name: institution.name,
            label: institution.address || institution.name,
            coordinates: institution.coordinates.map(Number),
            aliases: institution.aliases || []
          });
        });
      });
    }

    function renderInstitutions() {
      if (!institutionCard) return;
      institutionCard.hidden = !window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.read');
      const canEdit = window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation');
      institutionForm.hidden = !canEdit;
      institutionList.replaceChildren(...ctx.screeningInstitutions.map(institution => {
        const item = document.createElement('li');
        const text = document.createElement('span');
        text.textContent = [institution.name, institution.address, institution.contact && `聯絡：${institution.contact}`, (institution.staff || []).length ? `人員：${institution.staff.join('、')}` : '', (institution.aliases || []).length ? `別名：${institution.aliases.join('、')}` : '']
          .concat(window.AdminPlacePicker.validCoordinates(institution.coordinates) ? [] : ['未定位，不會出現在外展規劃'])
          .filter(Boolean).join('｜');
        item.append(text);
        if (canEdit) {
          const edit = document.createElement('button');
          edit.type = 'button';
          edit.className = 'admin-button secondary';
          edit.textContent = '編輯';
          edit.addEventListener('click', () => {
            institutionForm.elements.id.value = institution.id;
            institutionForm.elements.name.value = institution.name;
            ctx.institutionPicker.setPlace(institution.address || '', institution.coordinates);
            institutionForm.elements.contact.value = institution.contact || '';
            institutionForm.elements.staff.value = (institution.staff || []).join(', ');
            ctx.institutionAliases = [...(institution.aliases || [])];
            renderInstitutionAliases();
            document.getElementById('screening-institution-cancel').hidden = false;
            institutionForm.elements.name.focus();
          });
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'admin-button secondary';
          remove.textContent = '刪除';
          remove.addEventListener('click', async () => {
            if (!await window.AdminUI.confirmDialog({ title: '刪除機構地點', message: `確定刪除「${institution.name}」？`, confirmLabel: '確定刪除' })) return;
            const { error } = await window.questionnaireSupabase.from('screening_institutions').delete().eq('id', institution.id);
            if (error) { showStatus(institutionStatus, '刪除失敗，請確認帳號具編輯權限。', true); return; }
            ctx.screeningInstitutions = ctx.screeningInstitutions.filter(entry => entry.id !== institution.id);
            renderInstitutions();
            showStatus(institutionStatus, '已刪除。');
          });
          item.append(edit, remove);
        }
        return item;
      }));
    }

    // 別名以標籤呈現，名稱本身可含逗號；點選標籤即移除。
    function renderInstitutionAliases() {
      const container = document.getElementById('screening-institution-aliases');
      container.hidden = ctx.institutionAliases.length === 0;
      container.replaceChildren(...ctx.institutionAliases.map((alias, index) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'consultation-code-chip';
        chip.dataset.aliasIndex = index;
        chip.setAttribute('aria-label', `移除別名 ${alias}`);
        chip.textContent = `${alias} ×`;
        return chip;
      }));
    }

    function initializeInstitutionSettings() {
      if (!institutionForm) return;
      const cancel = document.getElementById('screening-institution-cancel');
      document.getElementById('screening-institution-staff-pick')?.addEventListener('change', event => {
        const name = event.target.value;
        event.target.value = '';
        if (!name) return;
        const names = institutionForm.elements.staff.value.split(/[,，、;；]+/).map(entry => entry.trim()).filter(Boolean);
        if (!names.includes(name)) institutionForm.elements.staff.value = [...names, name].join(', ');
      });
      ctx.institutionPicker = window.AdminPlacePicker.create({
        fieldKey: 'institution_address', mapLabel: '機構位置地圖', localPlaces: ctx.screeningPlaces
      });
      document.getElementById('screening-institution-place').append(ctx.institutionPicker);
      const reset = () => {
        institutionForm.reset();
        institutionForm.elements.id.value = '';
        ctx.institutionPicker.setPlace('', null);
        ctx.institutionAliases = [];
        renderInstitutionAliases();
        cancel.hidden = true;
      };
      cancel.addEventListener('click', reset);
      const aliasInput = document.getElementById('screening-institution-alias-input');
      const commitAlias = () => {
        const alias = aliasInput.value.trim();
        aliasInput.value = '';
        if (alias && !ctx.institutionAliases.includes(alias)) {
          ctx.institutionAliases = [...ctx.institutionAliases, alias];
          renderInstitutionAliases();
        }
      };
      aliasInput.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          commitAlias();
        } else if (event.key === 'Backspace' && !aliasInput.value && ctx.institutionAliases.length) {
          ctx.institutionAliases = ctx.institutionAliases.slice(0, -1);
          renderInstitutionAliases();
        }
      });
      aliasInput.addEventListener('blur', commitAlias);
      document.getElementById('screening-institution-aliases').addEventListener('click', event => {
        const chip = event.target.closest('[data-alias-index]');
        if (!chip) return;
        ctx.institutionAliases = ctx.institutionAliases.filter((_, index) => index !== Number(chip.dataset.aliasIndex));
        renderInstitutionAliases();
        aliasInput.focus();
      });
      institutionForm.addEventListener('submit', async event => {
        event.preventDefault();
        const values = institutionForm.elements;
        const record = {
          name: values.name.value.trim(),
          address: ctx.institutionPicker.getValue(),
          coordinates: ctx.institutionPicker.getCoordinates(),
          contact: values.contact.value.trim(),
          staff: [...new Set(values.staff.value.split(/[,，、;；]+/).map(name => name.trim()).filter(Boolean))],
          aliases: ctx.institutionAliases
        };
        const id = values.id.value;
        const table = window.questionnaireSupabase.from('screening_institutions');
        const { data, error } = await (id ? table.update(record).eq('id', id) : table.insert(record)).select('id, name, address, contact, staff, aliases, coordinates').maybeSingle();
        if (error || !data) { showStatus(institutionStatus, '儲存失敗，請確認帳號具編輯權限。', true); return; }
        ctx.screeningInstitutions = id
          ? ctx.screeningInstitutions.map(entry => (entry.id === id ? data : entry))
          : [...ctx.screeningInstitutions, data];
        syncInstitutionPlaces();
        reset();
        renderInstitutions();
        showStatus(institutionStatus, '已儲存機構。');
      });
    }

    async function loadLocalBureaus() {
      const { data, error } = await window.questionnaireSupabase
        .from('local_health_bureaus')
        .select('id, name')
        .order('created_at', { ascending: true });
      if (error) {
        showStatus(bureauStatus, '無法載入地方衛生局清單，請確認已執行最新資料庫更新。', true);
        return;
      }
      ctx.localBureaus = data || [];
      renderLocalBureaus();
    }

    function renderLocalBureaus() {
      if (!bureauCard) return;
      bureauCard.hidden = !window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.read');
      const canEdit = window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation');
      bureauForm.hidden = !canEdit;
      bureauList.replaceChildren(...ctx.localBureaus.map(bureau => {
        const item = document.createElement('li');
        const text = document.createElement('span');
        text.textContent = bureau.name;
        item.append(text);
        if (canEdit) {
          const edit = document.createElement('button');
          edit.type = 'button';
          edit.className = 'admin-button secondary';
          edit.textContent = '編輯';
          edit.addEventListener('click', () => {
            bureauForm.elements.id.value = bureau.id;
            bureauForm.elements.name.value = bureau.name;
            document.getElementById('local-bureau-cancel').hidden = false;
            bureauForm.elements.name.focus();
          });
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'admin-button secondary';
          remove.textContent = '刪除';
          remove.addEventListener('click', async () => {
            if (!await window.AdminUI.confirmDialog({ title: '刪除地方衛生局', message: `確定刪除「${bureau.name}」？已指定此衛生局的諮詢代碼會顯示為「地方衛生局（已刪除）」。`, confirmLabel: '確定刪除' })) return;
            const { error } = await window.questionnaireSupabase.from('local_health_bureaus').delete().eq('id', bureau.id);
            if (error) { showStatus(bureauStatus, '刪除失敗，請確認帳號具編輯權限。', true); return; }
            ctx.localBureaus = ctx.localBureaus.filter(entry => entry.id !== bureau.id);
            renderLocalBureaus();
            ctx.renderResponses();
            showStatus(bureauStatus, '已刪除。');
          });
          item.append(edit, remove);
        }
        return item;
      }));
    }

    function initializeBureauSettings() {
      if (!bureauForm) return;
      const cancel = document.getElementById('local-bureau-cancel');
      const reset = () => { bureauForm.reset(); bureauForm.elements.id.value = ''; cancel.hidden = true; };
      cancel.addEventListener('click', reset);
      bureauForm.addEventListener('submit', async event => {
        event.preventDefault();
        const id = bureauForm.elements.id.value;
        const name = bureauForm.elements.name.value.trim();
        if (ctx.localBureaus.some(entry => entry.id !== id && entry.name === name)) {
          showStatus(bureauStatus, '已有相同名稱的衛生局。', true);
          return;
        }
        const table = window.questionnaireSupabase.from('local_health_bureaus');
        const { data, error } = await (id ? table.update({ name }).eq('id', id) : table.insert({ name })).select('id, name').maybeSingle();
        if (error || !data) { showStatus(bureauStatus, '儲存失敗，請確認帳號具編輯權限。', true); return; }
        ctx.localBureaus = id
          ? ctx.localBureaus.map(entry => (entry.id === id ? data : entry))
          : [...ctx.localBureaus, data];
        reset();
        renderLocalBureaus();
        ctx.renderResponses();
        showStatus(bureauStatus, '已儲存衛生局。');
      });
    }
    Object.assign(ctx, {
      countryChoices, describeNationality, filterLinkNationalities, initializeBureauSettings, initializeExternalLinkSettings, initializeInstitutionSettings, initializeLinkNationalityPicker, loadExternalLinks, loadInstitutionStaffNames, loadLocalBureaus, loadScreeningInstitutions, renderExternalLinks, renderInstitutionAliases, renderInstitutions, renderLinkNationalities, renderLocalBureaus, setLinkNationalities, syncExternalLinkKind, syncInstitutionPlaces
    });
  }

  global.AdminSettingsIntegration = { register };
})(window);
