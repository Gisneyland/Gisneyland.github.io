(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // 篩檢分析紀錄列表：載入、欄位顯示、篩選、匯出 CSV。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { RESPONSE_DETAIL_GROUPS, RESPONSE_FIELD_LABELS, cdcExportButton, consultationFilter,
      csvCell, dashboardStatus, dialog, emptyState, escapeHtml, formatDate,
      formatResponseValue, hasResponseValue, humanizeFieldName, nationalityOptions,
      nationalitySearch, nextPageButton, pageSize, pageStatus, parseTaipeiDateTime,
      previousPageButton, recordsColumnFilters, recordsDateEnd, recordsDateError,
      recordsDateStart, recordsQuickFilters, responseBody, screeningRangeEnd,
      screeningRangeStart, searchInput, selectAllResponses, selectedNationalities,
      selectedNationalityContainer, selectedResponseIds, showStatus, statusFilter, taskFilter,
      uploadFilter } = ctx;
    let searchDebounceTimer = null;
    function updateRecordsFilters() {
      window.clearTimeout(searchDebounceTimer);
      ctx.currentPage = 1;
      renderResponses();
    }
    // 搜尋輸入 debounce（issue #109）：打字停頓 250ms 才重算篩選／分析／地圖，
    // 避免每個字元都全量重渲染。
    function updateRecordsFiltersDebounced() {
      window.clearTimeout(searchDebounceTimer);
      searchDebounceTimer = window.setTimeout(updateRecordsFilters, 250);
    }

    // 待處理逐頁載入（每批 200 筆投影欄位），不再無上限全撈；
    // 總數以 head count 取得，未載完時明確提示並提供「載入更多」，
    // 搜尋／分析只涵蓋已載入筆數這件事不默默發生。
    const PENDING_PAGE_SIZE = 200;
    const RECENT_LIMIT = 200;
    let pendingLoaded = 0;
    let pendingTotal = null;
    let recentTotal = null;
    let loadingMorePending = false;

    function recordsLoadStatus() {
      if (consultationFilter.value === 'pending') {
        return pendingTotal !== null && pendingTotal > ctx.responses.length
          ? `已載入最舊的 ${ctx.responses.length} / ${pendingTotal} 筆待處理資料；搜尋與分析只涵蓋已載入筆數，按下方「載入更多待處理」可繼續載入。`
          : `已載入 ${ctx.responses.length} 筆待處理資料。`;
      }
      const label = consultationFilter.value === 'completed' ? '已完成' : '';
      return recentTotal !== null && recentTotal > ctx.responses.length
        ? `只顯示最近 ${ctx.responses.length} 筆${label}資料（共 ${recentTotal} 筆，較舊的未載入）；待處理項目請切換「匿名諮詢：待處理」逐頁查看。`
        : `已載入 ${ctx.responses.length} 筆資料。`;
    }

    // 已載入列中仍待處理的筆數即下一頁 offset：填完代碼或刪除後
    // 該列已不在 DB 待處理清單，用總載入數會跳過一筆。
    const loadedPendingCount = () =>
      ctx.responses.filter(response => !response.anonymous_consult_code).length;

    function syncLoadMoreButton() {
      pendingLoaded = loadedPendingCount();
      const button = document.getElementById('records-load-more');
      if (!button) return;
      const hasMore = consultationFilter.value === 'pending'
        && pendingTotal !== null && pendingLoaded < pendingTotal;
      button.hidden = !hasMore;
      button.disabled = loadingMorePending;
      if (hasMore) {
        button.textContent = loadingMorePending
          ? '載入中…'
          : `載入更多待處理（已載入 ${pendingLoaded} / ${pendingTotal} 筆）`;
      }
    }

    async function loadResponses() {
      showStatus(dashboardStatus, '資料載入中。');
      const isPendingView = consultationFilter.value === 'pending';
      pendingLoaded = 0;
      pendingTotal = null;
      recentTotal = null;

      if (isPendingView) {
        const [{ data, error }, countResult] = await Promise.all([
          SiteData.responses.listPendingPage(0, PENDING_PAGE_SIZE),
          SiteData.responses.countPending()
        ]);
        if (error) {
          showStatus(dashboardStatus, '無法載入資料，請確認資料庫已更新且帳號具管理權限。', true);
          return;
        }
        ctx.responses = data || [];
        pendingLoaded = ctx.responses.length;
        pendingTotal = countResult.error ? null : countResult.count;
      } else {
        const [{ data, error }, countResult] = await Promise.all([
          SiteData.responses.listRecent(consultationFilter.value, RECENT_LIMIT),
          SiteData.responses.countRecent(consultationFilter.value)
        ]);
        if (error) {
          showStatus(dashboardStatus, '無法載入資料，請確認資料庫已更新且帳號具管理權限。', true);
          return;
        }
        ctx.responses = data || [];
        recentTotal = countResult.error ? null : countResult.count;
      }

      renderNationalityOptions();
      ctx.initializeScreeningDateRange(ctx.responses);
      ctx.currentPage = 1;
      renderResponses();
      showStatus(dashboardStatus, recordsLoadStatus());
    }

    async function loadMorePending() {
      if (loadingMorePending || consultationFilter.value !== 'pending') return;
      loadingMorePending = true;
      syncLoadMoreButton();
      const { data, error } = await SiteData.responses
        .listPendingPage(loadedPendingCount(), PENDING_PAGE_SIZE);
      loadingMorePending = false;
      if (error) {
        syncLoadMoreButton();
        showStatus(dashboardStatus, '無法載入更多待處理資料，請稍後重試。', true);
        return;
      }
      const known = new Set(ctx.responses.map(response => response.id));
      ctx.responses = [...ctx.responses, ...(data || []).filter(row => !known.has(row.id))];
      pendingLoaded = loadedPendingCount();
      if ((data || []).length < PENDING_PAGE_SIZE) pendingTotal = pendingLoaded;
      renderNationalityOptions();
      renderResponses();
      showStatus(dashboardStatus, recordsLoadStatus());
    }

    const RECORDS_COLUMNS = { code: 3, status: 4, screener: 5, place: 6, nationality: 7 };
    const recordsColumnKey = () => `admin-records-columns:${ctx.activeUser?.id || ''}`;

    function applyRecordsColumns(hidden) {
      const table = document.querySelector('.records-table');
      if (!table) return;
      table.dataset.hiddenColumns = hidden.join(' ');
      document.querySelectorAll('[data-records-column]').forEach(box => { box.checked = !hidden.includes(box.dataset.recordsColumn); });
    }

    function loadRecordsColumns() {
      let hidden = null;
      try {
        const saved = JSON.parse(localStorage.getItem(recordsColumnKey()));
        if (Array.isArray(saved)) hidden = saved.filter(key => Object.hasOwn(RECORDS_COLUMNS, key));
      } catch { /* ignore unreadable preference */ }
      applyRecordsColumns(hidden ?? (window.matchMedia('(max-width: 700px)').matches ? ['code', 'screener', 'nationality'] : []));
    }

    function renderResponses() {
      const recordsRange = getRecordsDateRange();
      recordsDateError.hidden = !recordsRange.invalid;
      [recordsDateStart, recordsDateEnd].forEach(input => {
        if (recordsRange.invalid) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
      });
      const filtered = getFilteredResponses({ recordsRange });
      renderRecordsQuickFilters(recordsRange);
      ctx.renderScreeningAnalytics(filtered, getFilteredResponses({ forMap: true }));
      renderTaskFilterOptions();
      ctx.renderPlaceFilterChip();
      ctx.renderActiveFilters();

      const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
      ctx.currentPage = Math.min(ctx.currentPage, totalPages);
      const visibleResponses = filtered.slice((ctx.currentPage - 1) * pageSize, ctx.currentPage * pageSize);

      pageStatus.textContent = `第 ${ctx.currentPage} / ${totalPages} 頁`;
      previousPageButton.disabled = ctx.currentPage <= 1;
      nextPageButton.disabled = ctx.currentPage >= totalPages;
      syncLoadMoreButton();

      responseBody.replaceChildren();
      emptyState.hidden = recordsRange.invalid || filtered.length !== 0;
      visibleResponses.forEach(response => {
        const data = response.response_data || {};
        const nationalities = getResponseNationalities(response).map(formatNationalityLabel);
        const consultationCodes = ctx.getConsultationCode(response).split(',').map(code => code.trim()).filter(Boolean);
        const consultationCode = consultationCodes.join('、');
        const row = document.createElement('tr');
        row.tabIndex = 0;
        const uploadState = CdcUploadModel.getUploadState(response);
        row.setAttribute('aria-label', `${formatDate(response.created_at)}，${CdcUploadModel.stateLabel(uploadState, ctx.localBureaus)}，${consultationCode ? `諮詢代碼 ${consultationCode}` : '諮詢待處理'}。雙擊或按 Enter 查看詳細資料。`);
        row.classList.add(consultationCode ? 'is-consultation-complete' : 'is-consultation-pending');
        const consultationCodeCell = consultationCode
          ? `<span class="consultation-code-badge is-complete">${escapeHtml(consultationCode)}</span>`
          : '<span class="consultation-code-badge is-pending">待處理</span>';
        row.innerHTML = `
          <td class="admin-select-cell"><label class="admin-check-label"><input type="checkbox" data-select-response aria-label="選取 ${escapeHtml(formatDate(response.created_at))} 的資料"${selectedResponseIds.has(response.id) ? ' checked' : ''}></label></td>
          <td data-label="送出時間">${escapeHtml(formatDate(response.created_at))}
            <button type="button" class="admin-button secondary records-details" aria-label="查看詳情：${escapeHtml(formatDate(response.created_at))}">查看詳情</button>
          </td>
          <td class="records-wide-column" data-label="諮詢代碼">${consultationCodeCell}</td>
          <td data-label="下一步／串接狀態">${renderUploadStatusCell(response, uploadState)}${renderTaskChips(response)}</td>
          <td class="records-wide-column" data-label="篩檢員">${escapeHtml(data.screener || '未填寫')}</td>
          <td data-label="地點"><span class="records-place" title="${escapeHtml(data.screening_place || '')}">${escapeHtml(ctx.placeDisplayName(response) || '未填寫')}</span></td>
          <td class="records-wide-column" data-label="國籍">${escapeHtml(nationalities.join('、') || '未填寫')}</td>
        `;
        let lastPointerType = '';
        const openDetails = () => {
          if (!dialog.open) ctx.showResponse(response);
        };
        const selectCell = row.querySelector('.admin-select-cell');
        row.querySelector('.records-details').addEventListener('click', openDetails);
        ['click', 'dblclick', 'keydown', 'pointerdown'].forEach(type => selectCell.addEventListener(type, event => event.stopPropagation()));
        selectCell.querySelector('input').addEventListener('change', event => {
          if (event.target.checked) selectedResponseIds.add(response.id);
          else selectedResponseIds.delete(response.id);
          updateSelectAllState();
        });
        row.addEventListener('pointerdown', event => { lastPointerType = event.pointerType; });
        row.addEventListener('click', () => {
          if (lastPointerType === 'touch' || window.matchMedia('(pointer: coarse)').matches) openDetails();
        });
        row.addEventListener('dblclick', openDetails);
        row.addEventListener('keydown', event => {
          if (event.target !== row || (event.key !== 'Enter' && event.key !== ' ')) return;
          event.preventDefault();
          openDetails();
        });
        responseBody.appendChild(row);
      });
      updateSelectAllState();
    }

    function updateSelectAllState() {
      if (!selectAllResponses) return;
      const filtered = getFilteredResponses();
      const selectedCount = filtered.filter(response => selectedResponseIds.has(response.id)).length;
      selectAllResponses.checked = filtered.length > 0 && selectedCount === filtered.length;
      selectAllResponses.indeterminate = selectedCount > 0 && selectedCount < filtered.length;
      ctx.responseBatch?.refresh();
      cdcExportButton?.setAttribute('title', selectedResponseIds.size ? `產生串接上傳檔（已選 ${selectedResponseIds.size} 筆）` : '產生串接上傳檔');
    }

    function renderUploadStatusCell(response, state) {
      const badge = `<span class="response-status-badge is-${state.key}">${escapeHtml(CdcUploadModel.stateLabel(state, ctx.localBureaus))}</span>`;
      const entries = CdcUploadModel.getCodeEntries(response);
      if (!entries.length) return badge;
      const details = entries.map(entry => `<span class="upload-code-entry ${entry.uploaded_at ? 'is-uploaded' : 'is-pending'}" title="${entry.uploaded_at ? `已於 ${escapeHtml(formatDate(entry.uploaded_at))} 上傳` : '尚未上傳'}">${escapeHtml(entry.code)}→${escapeHtml(CdcUploadModel.unitLabel(entry, ctx.localBureaus))}${entry.uploaded_at ? ' ✓' : ''}</span>`).join('');
      return `${badge}<div class="upload-code-list records-wide-column">${details}</div>`;
    }

    function getResponseTasks(response) {
      return ExternalTasksModel.getTasks(response, ctx.externalLinks, item => {
        const place = ctx.findScreeningPlace(item);
        return [item.response_data?.screening_place, place?.label, place?.name].filter(Boolean).join(' ');
      });
    }

    function matchesTaskFilter(response) {
      const value = taskFilter?.value || 'all';
      if (value === 'all') return true;
      const tasks = getResponseTasks(response);
      if (value === 'pending') return tasks.some(task => !task.done);
      if (value === 'done') return tasks.length > 0 && tasks.every(task => task.done);
      return tasks.some(task => task.link.id === value.slice('link:'.length) && !task.done);
    }

    function renderTaskFilterOptions() {
      if (!taskFilter) return;
      const current = taskFilter.value;
      taskFilter.replaceChildren(
        new Option('全部', 'all'),
        new Option('有未完成待辦', 'pending'),
        new Option('待辦已全部完成', 'done'),
        ...ctx.externalLinks.map(link => new Option(`未完成：${link.label}`, `link:${link.id}`))
      );
      taskFilter.value = [...taskFilter.options].some(option => option.value === current) ? current : 'all';
    }

    function renderTaskChips(response) {
      const tasks = getResponseTasks(response);
      if (!tasks.length) return '';
      return `<div class="task-chip-list">${tasks.filter(task => !task.locked).map(task => `<span class="task-chip ${task.done ? 'is-done' : 'is-pending'}" title="${task.done ? '已完成' : '尚未完成'}">${task.done ? '✓' : '○'} ${escapeHtml(task.link.label)}</span>`).join('')}</div>`;
    }
    function downloadBlob(blob, filename) {
      const link = document.createElement('a');
      const objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
      link.download = filename;
      link.hidden = true;
      document.body.append(link);
      link.click();
      window.setTimeout(() => {
        link.remove();
        URL.revokeObjectURL(objectUrl);
      }, 1000);
    }

    function isDraftResponse(response) {
      return response.status === 'draft';
    }

    function getRecordsDateRange() {
      const start = recordsDateStart.value ? Date.parse(`${recordsDateStart.value}T00:00:00+08:00`) : -Infinity;
      const end = recordsDateEnd.value ? Date.parse(`${recordsDateEnd.value}T23:59:59.999+08:00`) : Infinity;
      return { start, end, invalid: Number.isNaN(start) || Number.isNaN(end) || end < start };
    }

    function resetRecordsDateRange() {
      recordsDateStart.value = '';
      recordsDateEnd.value = '';
    }

    function recordsQuickFilterActive(key) {
      return key === 'draft'
        ? statusFilter.value === 'draft' && uploadFilter.value === 'all'
        : statusFilter.value === 'all' && uploadFilter.value === key;
    }

    function applyRecordsQuickFilter(key) {
      const active = recordsQuickFilterActive(key);
      statusFilter.value = !active && key === 'draft' ? 'draft' : 'all';
      uploadFilter.value = !active && key !== 'draft' ? key : 'all';
    }

    function renderRecordsQuickFilters(recordsRange) {
      const counts = { draft: 0, 'needs-code': 0, 'needs-upload': 0 };
      getFilteredResponses({ recordsRange, ignoreWorkflow: true }).forEach(response => {
        const key = isDraftResponse(response) ? 'draft' : CdcUploadModel.getUploadState(response).key;
        if (Object.hasOwn(counts, key)) counts[key]++;
      });
      recordsQuickFilters.forEach(button => {
        const key = button.dataset.recordsQuickFilter;
        button.querySelector('.filter-count-badge').textContent = String(counts[key]);
        button.setAttribute('aria-pressed', String(recordsQuickFilterActive(key)));
      });
      const nextStep = document.getElementById('records-next-step-text');
      if (nextStep) {
        nextStep.textContent = counts['needs-code'] ? '下一步：點「待填諮詢代碼」，再逐筆「查看詳情」填入代碼。'
          : counts['needs-upload'] ? '下一步：點「待上傳」，勾選紀錄後用上方「產生串接上傳檔」按鈕產生檔案。'
          : counts.draft ? '有草稿尚未送出，點「草稿」確認是否需要補完。'
          : '目前沒有待填諮詢代碼、待上傳或草稿項目。';
      }
    }

    function getFilteredResponses({ forMap = false, recordsRange = forMap ? null : getRecordsDateRange(), ignoreWorkflow = false } = {}) {
      const mapMode = document.querySelector('input[name="screening-map-mode"]:checked')?.value || 'all';
      const keyword = searchInput.value.trim().toLowerCase();
      const columnFilters = forMap ? [] : recordsColumnFilters
        .map(input => [input.dataset.recordsColumnFilter, input.value.trim().toLowerCase()])
        .filter(([, value]) => value);
      if (recordsRange?.invalid) return [];
      const hasRecordsRange = recordsRange && (recordsRange.start !== -Infinity || recordsRange.end !== Infinity);
      const mapStart = forMap ? null : parseTaipeiDateTime(screeningRangeStart.value, false);
      const mapEnd = forMap ? null : parseTaipeiDateTime(screeningRangeEnd.value, true);
      const hasSharedRange = mapStart !== null && mapEnd !== null && mapEnd >= mapStart;
      return ctx.responses.filter(response => {
        const data = response.response_data || {};
        const nationalities = getResponseNationalities(response);
        const nationalityNames = nationalities.map(formatNationalityLabel);
        const consultationCode = ctx.getConsultationCode(response);
        const searchable = [consultationCode, data.screener, data.screening_place, ...nationalities, ...nationalityNames]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        const hasConsultCode = Boolean(consultationCode);
        const columnText = {
          code: consultationCode || '待處理',
          screener: data.screener || '未填寫',
          place: data.screening_place || '未填寫',
          nationality: [...nationalities, ...nationalityNames].join(' ') || '未填寫'
        };
        const matchesColumns = columnFilters.every(([column, value]) => String(columnText[column]).toLowerCase().includes(value));
        const matchesNationality = selectedNationalities.size === 0
          || nationalities.some(country => selectedNationalities.has(country));
        const uploadState = CdcUploadModel.getUploadState(response);
        const matchesUpload = !uploadFilter || uploadFilter.value === 'all'
          || (uploadFilter.value === 'needs-code' && uploadState.key === 'needs-code')
          || (uploadFilter.value === 'uploaded' && uploadState.key === 'uploaded')
          || (uploadFilter.value === 'needs-upload' && uploadState.key === 'needs-upload')
          || (/^needs-upload-/.test(uploadFilter.value) && uploadState.key === 'needs-upload'
            && uploadState.pending.some(entry => entry.unit === uploadFilter.value.slice('needs-upload-'.length)));
        const submittedAt = hasRecordsRange || hasSharedRange ? Date.parse(response.created_at) : NaN;
        const matchesRange = !hasRecordsRange || (submittedAt >= recordsRange.start && submittedAt <= recordsRange.end);
        const matchesSharedRange = !hasSharedRange || (submittedAt >= mapStart && submittedAt <= mapEnd);
        const matchesPlace = forMap || !ctx.selectedMapPlace || ctx.placeKey(ctx.findScreeningPlace(response)) === ctx.selectedMapPlace;
        const matchesTask = matchesTaskFilter(response);
        const matchesMode = ctx.matchesScreeningMode(response, mapMode);
        const matchesStatus = !statusFilter || statusFilter.value === 'all'
          || (statusFilter.value === 'draft') === isDraftResponse(response);
        return (!keyword || searchable.includes(keyword))
          && matchesColumns
          && matchesNationality
          && (ignoreWorkflow || (matchesStatus && matchesUpload))
          && matchesRange
          && matchesSharedRange
          && matchesPlace
          && matchesTask
          && matchesMode
          && (consultationFilter.value === 'all'
            || (consultationFilter.value === 'completed' && hasConsultCode)
            || (consultationFilter.value === 'pending' && !hasConsultCode));
      });
    }

    function getResponseNationalities(response) {
      const value = response.response_data?.nationality;
      const values = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value];
      return [...new Set(values.map(country => String(country).trim())
        .filter(Boolean)
        .map(country => /^[a-z]{2}$/i.test(country) ? country.toUpperCase() : country))];
    }

    function formatNationalityLabel(country) {
      return formatResponseValue('nationality', country);
    }

    function renderNationalityOptions() {
      const countryCounts = new Map();
      ctx.responses.forEach(response => getResponseNationalities(response).forEach(country => {
        countryCounts.set(country, (countryCounts.get(country) || 0) + 1);
      }));
      selectedNationalities.forEach(country => {
        if (!countryCounts.has(country)) countryCounts.set(country, 0);
      });

      const countries = [...countryCounts.keys()].sort((left, right) =>
        formatNationalityLabel(left).localeCompare(formatNationalityLabel(right), 'zh-TW')
      );
      nationalityOptions.replaceChildren();
      if (!countries.length) {
        const empty = document.createElement('p');
        empty.className = 'admin-nationality-empty';
        empty.textContent = '目前載入的紀錄沒有國籍資料。';
        nationalityOptions.append(empty);
        renderSelectedNationalities();
        return;
      }

      countries.forEach(country => {
        const label = document.createElement('label');
        label.className = 'admin-nationality-option';
        label.dataset.searchText = `${formatNationalityLabel(country)} ${country}`.toLocaleLowerCase();
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = country;
        checkbox.dataset.nationalityOption = 'true';
        checkbox.checked = selectedNationalities.has(country);
        const name = document.createElement('span');
        name.className = 'admin-nationality-option-name';
        name.textContent = formatNationalityLabel(country);
        const count = document.createElement('small');
        count.className = 'admin-nationality-option-count';
        count.textContent = String(countryCounts.get(country));
        label.append(checkbox, name, count);
        nationalityOptions.append(label);
      });
      filterNationalityOptions();
      renderSelectedNationalities();
    }

    function filterNationalityOptions() {
      const query = nationalitySearch.value.trim().toLocaleLowerCase();
      nationalityOptions.querySelectorAll('.admin-nationality-option').forEach(option => {
        option.hidden = query !== '' && !option.dataset.searchText.includes(query);
      });
    }

    function renderSelectedNationalities() {
      selectedNationalityContainer.replaceChildren();
      selectedNationalities.forEach(country => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'selected-value';
        chip.dataset.removeNationality = country;
        chip.setAttribute('aria-label', `移除國籍篩選 ${formatNationalityLabel(country)}`);
        chip.textContent = `${formatNationalityLabel(country)} ×`;
        selectedNationalityContainer.append(chip);
      });
    }
    function changePage(direction) {
      ctx.currentPage += direction;
      renderResponses();
    }

    async function exportResponses() {
      const filtered = getFilteredResponses();
      // 列表只有投影欄位；匯出前依 id 分批撈完整答案，撈不到就中止，
      // 不匯出缺欄位的檔案。
      showStatus(dashboardStatus, '匯出準備中，正在載入完整資料。');
      const fullById = new Map();
      for (let offset = 0; offset < filtered.length; offset += 100) {
        const chunk = filtered.slice(offset, offset + 100);
        const { data, error } = await SiteData.responses.getMany(chunk.map(row => row.id));
        if (error || (data || []).length !== chunk.length) {
          showStatus(dashboardStatus, '無法載入完整資料，匯出已中止，請稍後重試。', true);
          return;
        }
        (data || []).forEach(row => fullById.set(row.id, row));
      }
      const exportRows = filtered.map(row => fullById.get(row.id));
      const knownFields = new Set(RESPONSE_DETAIL_GROUPS.flatMap(group => group.fields));
      const exportFields = [
        ...RESPONSE_DETAIL_GROUPS.flatMap(group => group.fields.map(key => ({
          key,
          label: `${group.title} - ${RESPONSE_FIELD_LABELS[key] || humanizeFieldName(key)}`
        }))),
        ...Array.from(new Set(exportRows.flatMap(response => Object.keys(response.response_data || {}))))
          .filter(key => !knownFields.has(key))
          .sort((left, right) => left.localeCompare(right, 'zh-TW'))
          .map(key => ({ key, label: `其他資料 - ${humanizeFieldName(key)}` }))
      ];
      const rows = [[
        '資料編號', '送出時間', '填答語言', '問卷版本',
        ...exportFields.map(field => field.label)
      ]];
      exportRows.forEach(response => {
        const data = response.response_data || {};
        rows.push([
          response.id,
          formatDate(response.created_at),
          response.language === 'en' ? 'English' : '繁體中文',
          response.schema_version ? `第 ${response.schema_version} 版` : '',
          ...exportFields.map(({ key }) => {
            const value = key === 'anonymous_consult_code' ? ctx.getConsultationCode(response) : data[key];
            return hasResponseValue(value) ? formatResponseValue(key, value) : '';
          })
        ]);
      });
      const csv = rows.map(row => row.map(csvCell).join(',')).join('\r\n');
      const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
      const link = document.createElement('a');
      const objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
      link.download = `questionnaire-responses-${new Date().toISOString().slice(0, 10)}.csv`;
      link.hidden = true;
      document.body.append(link);
      link.click();
      window.setTimeout(() => {
        link.remove();
        URL.revokeObjectURL(objectUrl);
      }, 1000);
      showStatus(dashboardStatus, `已匯出 ${exportRows.length} 筆資料。`);
    }

    function initRecordsColumns() {
      document.getElementById('records-load-more')?.addEventListener('click', loadMorePending);
      document.querySelectorAll('[data-records-column]').forEach(box => box.addEventListener('change', () => {
        const hidden = [...document.querySelectorAll('[data-records-column]')].filter(item => !item.checked).map(item => item.dataset.recordsColumn);
        applyRecordsColumns(hidden);
        try { localStorage.setItem(recordsColumnKey(), JSON.stringify(hidden)); } catch { /* storage unavailable */ }
      }));
    }
    Object.assign(ctx, {
      applyRecordsColumns, applyRecordsQuickFilter, changePage, downloadBlob, exportResponses, filterNationalityOptions, formatNationalityLabel, getFilteredResponses, getRecordsDateRange, getResponseNationalities, getResponseTasks, isDraftResponse, loadRecordsColumns, loadResponses, matchesTaskFilter, recordsQuickFilterActive, renderNationalityOptions, renderRecordsQuickFilters, renderResponses, renderSelectedNationalities, renderTaskChips, renderTaskFilterOptions, renderUploadStatusCell, resetRecordsDateRange, updateRecordsFilters, updateRecordsFiltersDebounced, loadMorePending, updateSelectAllState, initRecordsColumns
    });
  }

  global.AdminRecords = { register };
})(window);
