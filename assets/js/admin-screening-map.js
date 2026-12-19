(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // 篩檢分析熱區地圖與地點對應：分析彙總、地點審核、熱區渲染、篩選標籤。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { activeFiltersBar, consultationFilter, dashboardStatus, distanceBetweenKm,
      emptyState, formatTaipeiDateTime, mapModeControls, nationalityOptions, normalizePlace,
      parseTaipeiDateTime, placeFilterChip, recordsColumnFilters, recordsDateEnd,
      recordsDateStart, savingPlaceReviewGroups, screeningMapSummary, screeningRangeEnd,
      screeningRangeStart, screeningVolumeLegend, searchInput, selectedNationalities,
      showStatus, statusFilter, taskFilter, uploadFilter } = ctx;
    function renderScreeningAnalytics(filteredResponses, mapBaseResponses = filteredResponses) {
      const screeningCounts = {
        hivScreenings: 0,
        hivPositive: 0,
        syphilisScreenings: 0,
        syphilisPositive: 0
      };

      filteredResponses.forEach(response => {
        const data = response.response_data || {};
        const interpretationValues = Array.isArray(data.screening_interpretation)
          ? data.screening_interpretation
          : [data.screening_interpretation];
        const interpretations = new Set(interpretationValues.filter(value => typeof value === 'string'));
        const hasHivResult = interpretations.has('hiv_positive') || interpretations.has('hiv_negative');
        const hasSyphilisResult = interpretations.has('syphilis_positive') || interpretations.has('syphilis_negative');

        if (hasHivResult) screeningCounts.hivScreenings += 1;
        if (interpretations.has('hiv_positive')) screeningCounts.hivPositive += 1;
        if (hasSyphilisResult) screeningCounts.syphilisScreenings += 1;
        if (interpretations.has('syphilis_positive')) screeningCounts.syphilisPositive += 1;
      });

      const consultationFilledCount = filteredResponses.filter(response => Boolean(ctx.getConsultationCode(response))).length;
      document.getElementById('hiv-screening-ratio').textContent = `${screeningCounts.hivPositive} / ${screeningCounts.hivScreenings}`;
      document.getElementById('syphilis-screening-ratio').textContent = `${screeningCounts.syphilisPositive} / ${screeningCounts.syphilisScreenings}`;
      document.getElementById('consultation-fill-ratio').textContent = `${consultationFilledCount} / ${filteredResponses.length}`;

      const mapMode = document.querySelector('input[name="screening-map-mode"]:checked')?.value || 'all';
      const taskTotals = filteredResponses.reduce((total, response) => {
        const summary = ExternalTasksModel.summarize(ctx.getResponseTasks(response));
        return { done: total.done + summary.done, total: total.total + summary.total };
      }, { done: 0, total: 0 });
      document.getElementById('task-progress-ratio').textContent = `${taskTotals.done} / ${taskTotals.total}`;

      const mapResponses = filterResponsesForMap(mapBaseResponses, mapMode);
      if (!mapResponses) {
        renderScreeningMap([]);
        renderPlaceReview([]);
        return;
      }

      const locationCounts = new Map();
      const totalPositiveCount = mapResponses.reduce(
        (total, response) => total + getPositiveResultCountForMap(response, mapMode),
        0
      );
      mapResponses.forEach(response => {
        const matchedPlace = findScreeningPlace(response);
        if (!matchedPlace) return;
        const positiveCount = getPositiveResultCountForMap(response, mapMode);
        const key = placeKey(matchedPlace);
        const previousLocation = locationCounts.get(key);
        locationCounts.set(key, {
          place: matchedPlace,
          count: (previousLocation?.count || 0) + 1,
          positiveCount: (previousLocation?.positiveCount || 0) + positiveCount
        });
      });

      const mappedCount = [...locationCounts.values()].reduce((total, location) => total + location.count, 0);
      const modeLabels = { all: '總篩檢', hiv: 'HIV', syphilis: '梅毒' };
      screeningMapSummary.textContent = `${modeLabels[mapMode]}：${mapResponses.length} 筆紀錄，陽性 ${totalPositiveCount} 件，${mappedCount} 筆可定位${mappedCount < mapResponses.length ? `，${mapResponses.length - mappedCount} 筆找不到地點（可在紀錄的「修正填答」中重新選擇地點）` : ''}`;
      renderScreeningMap([...locationCounts.values()], totalPositiveCount, mapResponses.length);
      renderPlaceReview(mapResponses.filter(response => !findScreeningPlace(response)));
    }

    // 找不到或有多個可能地點的紀錄：依填寫文字分組，讓工作人員選擇後直接改寫問卷回應資料。
    function renderPlaceReview(unresolved) {
      const panel = document.getElementById('screening-place-review');
      if (!panel) return;
      panel.replaceChildren();
      const canEdit = window.StaffAccess.canAccess(ctx.activeStaffProfile, 'questionnaire.consultation');
      panel.hidden = !unresolved.length || !canEdit;
      if (panel.hidden) return;
      const groups = new Map();
      unresolved.forEach(response => {
        const text = String(response.response_data?.screening_place || '').trim();
        const key = normalizePlace(text);
        if (!groups.has(key)) groups.set(key, { text, items: [] });
        groups.get(key).items.push(response);
      });
      const title = document.createElement('strong');
      title.textContent = `待確認地點（${unresolved.length} 筆）`;
      const note = document.createElement('p');
      note.className = 'admin-muted';
      note.textContent = '這些紀錄的地點無法判定或對應到多個地點。選擇正確地點後會直接更新問卷回應資料，並納入熱區分析。';
      panel.append(title, note);
      let groupIndex = 0;
      groups.forEach(({ text, items }, key) => {
        const row = document.createElement('div');
        row.className = 'screening-place-review-row';
        const heading = document.createElement('p');
        const fieldKey = `screening-place-review-${groupIndex++}`;
        heading.id = `response-edit-label-${fieldKey}`;
        heading.textContent = `「${text || '未填寫'}」共 ${items.length} 筆`;
        const status = document.createElement('p');
        status.className = 'admin-muted';
        status.setAttribute('role', 'status');
        status.hidden = true;
        const applyButtons = [];
        const apply = async (value, coordinates) => {
          if (savingPlaceReviewGroups.has(key)) return;
          if (!value || !window.AdminPlacePicker.validCoordinates(coordinates)) {
            showStatus(status, '請先選擇地點建議或在地圖上選點，才能儲存。', true);
            return;
          }
          const coordinateText = coordinates.map(item => Number(Number(item).toFixed(6))).join(',');
          savingPlaceReviewGroups.add(key);
          applyButtons.forEach(button => { button.disabled = true; });
          let failed = 0;
          try {
            for (const item of items) {
              try {
                // 列表列只有投影欄位：改寫 response_data 前先撈完整答案，
                // 否則整包覆寫會洗掉未投影的欄位（issue #109）。
                let currentItem = item;
                if (!item._detailLoaded) {
                  const { data: fullItem, error: fullError } = await SiteData.responses.get(item.id);
                  if (fullError || !fullItem) throw fullError || new Error('Response no longer exists');
                  currentItem = fullItem;
                }
                let saved = null;
                for (let attempt = 0; attempt < 3; attempt += 1) {
                  const nextData = {
                    ...(currentItem.response_data || {}),
                    screening_place: value,
                    screening_place_coordinates: coordinateText
                  };
                  const { data: updated, error } = await SiteData.responses.updateIfCurrent(
                    item.id, currentItem.updated_at, { response_data: nextData }, 'id, updated_at'
                  );
                  if (error) throw error;
                  if (updated) {
                    saved = { nextData, updated };
                    break;
                  }
                  if (attempt === 2) break;
                  const { data: latest, error: readError } = await SiteData.responses.get(item.id);
                  if (readError || !latest) throw readError || new Error('Response no longer exists');
                  currentItem = latest;
                }
                if (!saved) failed += 1;
                else {
                  const { nextData, updated } = saved;
                  const currentItem = ctx.responses.find(response => response.id === item.id);
                  const currentUpdatedAt = Date.parse(currentItem?.updated_at);
                  const savedUpdatedAt = Date.parse(updated.updated_at);
                  const hasNewerSnapshot = currentItem
                    && Number.isFinite(currentUpdatedAt)
                    && Number.isFinite(savedUpdatedAt)
                    && currentUpdatedAt >= savedUpdatedAt;
                  if (!hasNewerSnapshot) {
                    item.response_data = nextData;
                    item._detailLoaded = true;
                    item.updated_at = updated.updated_at;
                  }
                  if (currentItem && !hasNewerSnapshot) {
                    currentItem.response_data = nextData;
                    currentItem.updated_at = updated.updated_at;
                  }
                }
              } catch {
                failed += 1;
              }
            }
          } finally {
            savingPlaceReviewGroups.delete(key);
            ctx.renderResponses();
          }
          if (failed) showStatus(dashboardStatus, `${failed} 筆儲存失敗，請稍後再試。`, true);
        };
        row.append(heading);
        const candidates = findPlaceCandidates(items[0]).map(item => item.place);
        if (candidates.length) {
          const suggestions = document.createElement('div');
          suggestions.className = 'screening-plan-place-actions';
          candidates.forEach(place => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'admin-button secondary';
            button.textContent = place.label || place.name;
            button.disabled = savingPlaceReviewGroups.has(key);
            button.addEventListener('click', () => apply(place.label || place.name, place.coordinates));
            applyButtons.push(button);
            suggestions.append(button);
          });
          row.append(suggestions);
        }
        const picker = window.AdminPlacePicker.create({ value: text, localPlaces: ctx.screeningPlaces, fieldKey });
        const save = document.createElement('button');
        save.type = 'button';
        save.className = 'admin-button';
        save.textContent = '套用';
        save.disabled = savingPlaceReviewGroups.has(key);
        save.addEventListener('click', () => apply(picker.getValue(), picker.getCoordinates()));
        applyButtons.push(save);
        row.append(picker, save, status);
        panel.append(row);
      });
    }

    function getPositiveResultCountForMap(response, mapMode) {
      const values = Array.isArray(response.response_data?.screening_interpretation)
        ? response.response_data.screening_interpretation
        : [response.response_data?.screening_interpretation];
      const results = new Set(values.filter(value => typeof value === 'string'));
      const hivPositive = results.has('hiv_positive');
      const syphilisPositive = results.has('syphilis_positive');
      if (mapMode === 'hiv') return Number(hivPositive);
      if (mapMode === 'syphilis') return Number(syphilisPositive);
      return Number(hivPositive) + Number(syphilisPositive);
    }

    // 地圖類型同時決定紀錄列表：HIV／梅毒只列出有該項篩檢結果的紀錄
    function matchesScreeningMode(response, mode) {
      if (mode !== 'hiv' && mode !== 'syphilis') return true;
      const values = Array.isArray(response.response_data?.screening_interpretation)
        ? response.response_data.screening_interpretation
        : [response.response_data?.screening_interpretation];
      return values.some(value => typeof value === 'string' && value.startsWith(`${mode}_`));
    }

    function parseCoordinates(value) {
      const parts = Array.isArray(value) ? value : String(value ?? '').split(',');
      const coordinates = parts.length === 2 && parts.every(part => String(part).trim() !== '') ? parts.map(Number) : null;
      return coordinates && window.AdminPlacePicker.validCoordinates(coordinates) ? coordinates : null;
    }

    // 前台選點／後台修改時存下的座標最準確：優先對應到最近的常用地點，否則以座標自成一個熱區。
    function placeKey(place) {
      return place ? (place.key || `place:${place.name}`) : null;
    }

    function findPlaceByCoordinates(response) {
      const coordinates = parseCoordinates(response.response_data?.screening_place_coordinates);
      if (!coordinates) return null;
      const nearest = ctx.screeningPlaces
        .map(place => ({ place, km: distanceBetweenKm(coordinates[1], coordinates[0], Number(place.coordinates?.[1]), Number(place.coordinates?.[0])) }))
        .filter(item => Number.isFinite(item.km) && item.km <= 0.15)
        .sort((left, right) => left.km - right.km)[0];
      if (nearest) return nearest.place;
      const coordinateKey = coordinates.map(item => item.toFixed(3)).join(',');
      const label = String(response.response_data?.screening_place || '').trim() || coordinateKey;
      return { key: `coordinates:${coordinateKey}`, name: `座標：${label}`, label, coordinates };
    }

    // 以別名／簡稱比對常用地點；最長的相符別名優先，同分且不同地點時視為有歧義，需由工作人員選擇。
    function findPlaceCandidates(response) {
      const normalizedLocation = normalizePlace(String(response.response_data?.screening_place || '').trim());
      if (!normalizedLocation) return [];
      const aliasesOf = place => [place.name, place.label, String(place.label || '').split('、')[0], ...(place.aliases || [])]
        .map(normalizePlace).filter(Boolean);
      const candidates = ctx.screeningPlaces.map(place => {
        const aliases = aliasesOf(place);
        const forward = Math.max(0, ...aliases.filter(alias => normalizedLocation.includes(alias)).map(alias => alias.length));
        // 填寫內容比別名短或只是片段（如「風城」）時，反向比對。
        const reverse = normalizedLocation.length >= 3 && aliases.some(alias => alias.includes(normalizedLocation)) ? 1 : 0;
        return { place, score: forward ? forward + 1000 : reverse };
      }).filter(item => item.score > 0).sort((left, right) => right.score - left.score);
      const unique = new Map();
      candidates.forEach(item => {
        const identity = CdcUploadModel.placeIdentity(item.place);
        if (!unique.has(identity) || unique.get(identity).score < item.score) unique.set(identity, item);
      });
      return [...unique.values()].sort((left, right) => right.score - left.score);
    }

    // Short name for the recorded screening place: a known place when one matches, otherwise a trimmed address.
    function placeDisplayName(response) {
      const raw = String(response.response_data?.screening_place || '').trim();
      if (!raw) return '';
      const known = findScreeningPlace(response);
      if (known?.name && !known.key?.startsWith('coordinates:')) return known.name;
      return window.AdminPlaceSearch.shortLabel(raw);
    }

    function findScreeningPlace(response) {
      const byCoordinates = findPlaceByCoordinates(response);
      if (byCoordinates) return byCoordinates;
      const candidates = findPlaceCandidates(response);
      if (!candidates.length) return null;
      const tied = candidates.filter(item => item.score === candidates[0].score);
      return tied.length === 1 ? tied[0].place : null;
    }

    function initializeMapToggle() {
      const toggle = document.getElementById('screening-map-toggle');
      const panel = toggle?.closest('.screening-map-panel');
      if (!toggle || !panel) return;
      toggle.addEventListener('click', () => {
        const collapsed = panel.classList.toggle('is-collapsed');
        toggle.setAttribute('aria-expanded', String(!collapsed));
        toggle.textContent = collapsed ? '展開地圖' : '收合地圖';
        if (!collapsed) {
          if (ctx.screeningMap) window.requestAnimationFrame(() => ctx.screeningMap.invalidateSize());
          else ctx.renderResponses?.();
        }
      });
    }

    function activeFilterDescriptors() {
      const filters = [];
      const keyword = searchInput.value.trim();
      if (keyword) filters.push({ label: `搜尋：${keyword}`, clear: () => { searchInput.value = ''; } });
      if (ctx.screeningDateBounds) {
        const start = formatTaipeiDateTime(ctx.screeningDateBounds.start);
        const end = formatTaipeiDateTime(ctx.screeningDateBounds.end);
        if (screeningRangeStart.value !== start || screeningRangeEnd.value !== end) {
          filters.push({
            label: `共用時間：${screeningRangeStart.value.replace('T', ' ')} ～ ${screeningRangeEnd.value.replace('T', ' ')}`,
            clear: resetScreeningDateRange
          });
        }
      }
      if (recordsDateStart.value || recordsDateEnd.value) {
        filters.push({
          label: `送出日期：${recordsDateStart.value || '不限'} ～ ${recordsDateEnd.value || '不限'}`,
          clear: ctx.resetRecordsDateRange
        });
      }
      recordsColumnFilters.forEach(input => {
        const value = input.value.trim();
        if (value) filters.push({ label: `${input.labels[0].textContent}：${value}`, clear: () => { input.value = ''; } });
      });
      const mode = mapModeControls.find(control => control.checked)?.value;
      if (mode && mode !== 'all') {
        filters.push({ label: `篩檢類型：${mode === 'hiv' ? 'HIV' : '梅毒'}`, clear: () => { mapModeControls.find(control => control.value === 'all').checked = true; } });
      }
      if (ctx.selectedMapPlace) {
        filters.push({ label: `地點：${selectedMapPlaceLabel()}`, clear: () => { ctx.selectedMapPlace = null; } });
      }
      selectedNationalities.forEach(country => {
        filters.push({
          label: `國籍：${ctx.formatNationalityLabel(country)}`,
          more: true,
          clear: () => {
            selectedNationalities.delete(country);
            const checkbox = [...nationalityOptions.querySelectorAll('input[data-nationality-option]')].find(option => option.value === country);
            if (checkbox) checkbox.checked = false;
            ctx.renderSelectedNationalities();
          }
        });
      });
      [[consultationFilter, '匿名諮詢', true, true], [statusFilter, '處理狀態', false, false], [taskFilter, '外部待辦', true, false], [uploadFilter, '串接上傳', false, false]].forEach(([select, name, more, reload]) => {
        if (!select || select.value === 'all') return;
        filters.push({ label: `${name}：${select.selectedOptions[0]?.textContent || select.value}`, more, reload, clear: () => { select.value = 'all'; } });
      });
      return filters;
    }

    function applyFilterClear(filters) {
      filters.forEach(filter => filter.clear());
      ctx.currentPage = 1;
      if (filters.some(filter => filter.reload)) ctx.loadResponses();
      else ctx.renderResponses();
    }

    function renderActiveFilters() {
      if (!activeFiltersBar) return;
      const filters = activeFilterDescriptors();
      const moreCount = document.getElementById('filter-more-count');
      const moreActive = filters.filter(filter => filter.more).length;
      if (moreCount) {
        moreCount.hidden = !moreActive;
        moreCount.textContent = String(moreActive);
      }
      activeFiltersBar.hidden = !filters.length;
      activeFiltersBar.replaceChildren();
      if (!filters.length) return;
      const title = document.createElement('span');
      title.className = 'active-filters-title';
      title.textContent = `目前篩選（${ctx.getFilteredResponses().length} 筆）`;
      activeFiltersBar.append(title);
      filters.forEach(filter => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'active-filter-chip';
        chip.textContent = `${filter.label} ✕`;
        chip.setAttribute('aria-label', `移除篩選：${filter.label}`);
        chip.addEventListener('click', () => applyFilterClear([filter]));
        activeFiltersBar.append(chip);
      });
      const clearAll = document.createElement('button');
      clearAll.type = 'button';
      clearAll.className = 'admin-button secondary active-filters-clear';
      clearAll.textContent = '清除全部';
      clearAll.addEventListener('click', () => applyFilterClear(activeFilterDescriptors()));
      activeFiltersBar.append(clearAll);
    }

    function initializeActiveFilters() {
      renderActiveFilters();
    }

    function selectMapPlace(key) {
      ctx.selectedMapPlace = key && key !== ctx.selectedMapPlace ? key : null;
      ctx.currentPage = 1;
      ctx.renderResponses();
      if (ctx.selectedMapPlace) document.querySelector('.questionnaire-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function selectedMapPlaceLabel() {
      const place = ctx.responses.map(findScreeningPlace).find(item => placeKey(item) === ctx.selectedMapPlace);
      return place?.label || place?.name || ctx.selectedMapPlace || '';
    }

    function renderPlaceFilterChip() {
      placeFilterChip.hidden = !ctx.selectedMapPlace;
      document.getElementById('place-filter-name').textContent = selectedMapPlaceLabel();
    }

    function filterResponsesForMap(filteredResponses, mapMode) {
      const rangeStart = parseTaipeiDateTime(screeningRangeStart.value, false);
      const rangeEnd = parseTaipeiDateTime(screeningRangeEnd.value, true);
      screeningRangeStart.removeAttribute('aria-invalid');
      screeningRangeEnd.removeAttribute('aria-invalid');

      if (rangeStart === null || rangeEnd === null || rangeEnd < rangeStart) {
        screeningRangeStart.setAttribute('aria-invalid', 'true');
        screeningRangeEnd.setAttribute('aria-invalid', 'true');
        screeningMapSummary.textContent = '請輸入有效的開始與結束時間範圍。';
        return null;
      }

      return filteredResponses.filter(response => {
        const submittedAt = new Date(response.created_at).getTime();
        if (!Number.isFinite(submittedAt) || submittedAt < rangeStart || submittedAt > rangeEnd) return false;

        const values = Array.isArray(response.response_data?.screening_interpretation)
          ? response.response_data.screening_interpretation
          : [response.response_data?.screening_interpretation];
        const results = new Set(values.filter(value => typeof value === 'string'));
        const hasHivResult = results.has('hiv_positive') || results.has('hiv_negative');
        const hasSyphilisResult = results.has('syphilis_positive') || results.has('syphilis_negative');
        if (mapMode === 'hiv') return hasHivResult;
        if (mapMode === 'syphilis') return hasSyphilisResult;
        return hasHivResult || hasSyphilisResult;
      });
    }

    function initializeScreeningDateRange(items) {
      if (ctx.screeningDateRangeInitialized) return;
      const submittedTimes = items
        .map(response => new Date(response.created_at).getTime())
        .filter(Number.isFinite);
      const now = Date.now();
      ctx.screeningDateBounds = submittedTimes.length
        ? { start: Math.min(...submittedTimes), end: Math.max(...submittedTimes) }
        : { start: now - 30 * 24 * 60 * 60 * 1000, end: now };
      resetScreeningDateRange();
      ctx.screeningDateRangeInitialized = true;
    }

    function resetScreeningDateRange() {
      if (!ctx.screeningDateBounds) return;
      screeningRangeStart.value = formatTaipeiDateTime(ctx.screeningDateBounds.start);
      screeningRangeEnd.value = formatTaipeiDateTime(ctx.screeningDateBounds.end);
    }

    let screeningMapRenderToken = 0;
    function renderScreeningMap(locations, totalPositiveCount = 0, totalScreeningCount = 0) {
      const mapElement = document.getElementById('screening-map');
      const emptyState = document.getElementById('screening-map-empty');
      const token = ++screeningMapRenderToken;
      if (!window.L) {
        // Leaflet loads on first analytics render (the map is visible in
        // the questionnaire panel); only the latest render is replayed.
        mapElement.textContent = '地圖載入中…';
        mapElement.classList.add('screening-map-unavailable');
        emptyState.hidden = true;
        window.AdminLazy?.ensure('leaflet').then(() => {
          if (token === screeningMapRenderToken) {
            renderScreeningMap(locations, totalPositiveCount, totalScreeningCount);
          }
        }).catch(() => {
          if (token !== screeningMapRenderToken) return;
          mapElement.textContent = '地圖目前無法載入，請稍後重新整理或切換篩選重試。';
          mapElement.classList.add('screening-map-unavailable');
          emptyState.hidden = true;
        });
        if (!window.AdminLazy) mapElement.textContent = '地圖目前無法載入。';
        return;
      }

      if (!ctx.screeningMap) {
        mapElement.replaceChildren();
        ctx.screeningMap = window.L.map(mapElement, { scrollWheelZoom: false, attributionControl: true })
          .setView([24.75, 120.93], 10);
        ctx.screeningHotspotLayer = window.L.featureGroup().addTo(ctx.screeningMap);
        window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }).addTo(ctx.screeningMap);
      }

      mapElement.classList.remove('screening-map-unavailable');
      ctx.screeningHotspotLayer.clearLayers();
      emptyState.hidden = locations.length > 0;
      locations.forEach(({ place, count, positiveCount }) => {
        const [longitude, latitude] = place.coordinates.map(Number);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
        const screeningShare = totalScreeningCount ? count / totalScreeningCount : 0;
        const positiveShare = totalPositiveCount ? positiveCount / totalPositiveCount : 0;
        const fillColor = interpolateHeatColor(positiveShare);

        const marker = window.L.circleMarker([latitude, longitude], {
          radius: 30 * Math.sqrt(screeningShare),
          color: '#ffffff',
          weight: 2,
          fillColor,
          fillOpacity: 0.52 + positiveShare * 0.4
        });
        const popup = document.createElement('div');
        const placeName = document.createElement('strong');
        const placeCount = document.createElement('p');
        placeName.textContent = place.label || place.name;
        placeCount.textContent = `${positiveCount} 件陽性 / ${count} 筆篩檢；篩檢量占比 ${Math.round(screeningShare * 100)}%，陽性占比 ${Math.round(positiveShare * 100)}%`;
        popup.append(placeName, placeCount);
        const isSelected = ctx.selectedMapPlace === placeKey(place);
        if (isSelected) marker.setStyle({ color: '#1b3a57', weight: 4 });
        const hint = document.createElement('p');
        hint.textContent = isSelected ? '已篩選此地點，再點一次取消。' : '點選可只看此地點的紀錄。';
        popup.append(hint);
        marker.bindPopup(popup).addTo(ctx.screeningHotspotLayer);
        marker.on('click', () => selectMapPlace(placeKey(place)));
      });

      if (locations.length === 1) {
        const [longitude, latitude] = locations[0].place.coordinates.map(Number);
        ctx.screeningMap.setView([latitude, longitude], 12);
      } else if (locations.length > 1) {
        ctx.screeningMap.fitBounds(ctx.screeningHotspotLayer.getBounds().pad(0.2), { maxZoom: 12 });
      }
      window.requestAnimationFrame(() => ctx.screeningMap.invalidateSize());
    }

    function renderScreeningVolumeLegend() {
      if (!screeningVolumeLegend) return;
      screeningVolumeLegend.replaceChildren();
      for (let step = 0; step <= 10; step += 1) {
        const share = step / 10;
        const diameter = 16 * Math.sqrt(share);
        const circle = document.createElement('span');
        circle.className = 'map-size-example';
        circle.style.width = `${diameter}px`;
        circle.style.height = `${diameter}px`;
        circle.title = `${step * 10}%`;
        screeningVolumeLegend.append(circle);
      }
    }

    function interpolateHeatColor(share) {
      const stops = [
        { position: 0, color: '#70b7a7' },
        { position: 0.25, color: '#a2b85a' },
        { position: 0.5, color: '#e0bd52' },
        { position: 0.75, color: '#e78b46' },
        { position: 1, color: '#c8505d' }
      ];
      const upperIndex = stops.findIndex(stop => share <= stop.position);
      const upperStop = stops[Math.max(0, upperIndex)];
      const lowerStop = stops[Math.max(0, upperIndex - 1)];
      const ratio = upperStop.position === lowerStop.position
        ? 0
        : (share - lowerStop.position) / (upperStop.position - lowerStop.position);
      const lowerChannels = lowerStop.color.slice(1).match(/.{2}/g).map(channel => parseInt(channel, 16));
      const upperChannels = upperStop.color.slice(1).match(/.{2}/g).map(channel => parseInt(channel, 16));
      const blendedChannels = lowerChannels.map((channel, index) =>
        Math.round(channel + (upperChannels[index] - channel) * ratio)
      );
      return `#${blendedChannels.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
    }
    Object.assign(ctx, {
      activeFilterDescriptors, applyFilterClear, filterResponsesForMap, findPlaceByCoordinates, findPlaceCandidates, findScreeningPlace, getPositiveResultCountForMap, initializeActiveFilters, initializeMapToggle, initializeScreeningDateRange, interpolateHeatColor, matchesScreeningMode, parseCoordinates, placeDisplayName, placeKey, renderActiveFilters, renderPlaceFilterChip, renderPlaceReview, renderScreeningAnalytics, renderScreeningMap, renderScreeningVolumeLegend, resetScreeningDateRange, selectMapPlace, selectedMapPlaceLabel
    });
  }

  global.AdminScreeningMap = { register };
})(window);
