(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // 設定「篩檢排程」：篩檢安排規則、行事曆訂閱、天氣/災害展望、篩檢員編號。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { addScreeningPlanRuleButton, calendarFeedUrlInput, calendarFeedUrlPanel,
      calendarSubscriptionDialog, calendarSubscriptionStatus, createCalendarFeedButton,
      distanceBetweenKm, findScreeningPlanConflict, getNextScreeningSlot, getTaipeiParts,
      placeLabel, refreshScreeningOutlookButton, revokeCalendarFeedButton,
      saveScreenerNumberButton, saveScreeningPlanButton, screenerNumberInput,
      screenerNumberStatus, screeningCalendarSubscribeButton, screeningPlanAdvice,
      screeningPlanDisasters, screeningPlanForm, screeningPlanNext, screeningPlanRuleStates,
      screeningPlanRuleTemplate, screeningPlanRulesContainer, screeningPlanStatus,
      screeningPlanWeather, setButtonBusy, showStatus, weekdayLabels } = ctx;
    function createScreeningPlanRule(rule = {}) {
      const fragment = screeningPlanRuleTemplate.content.cloneNode(true);
      const row = fragment.querySelector('.screening-plan-rule');
      const frequency = row.querySelector('.screening-plan-rule-frequency');
      const weeklyPanel = row.querySelector('.screening-plan-rule-weekly');
      const monthlyPanel = row.querySelector('.screening-plan-rule-monthly');
      const monthlyOrdinal = row.querySelector('.screening-plan-rule-ordinal');
      const monthlyWeekday = row.querySelector('.screening-plan-rule-monthly-weekday');
      const ruleName = row.querySelector('.screening-plan-rule-name');
      const ruleSummary = row.querySelector('.screening-plan-rule-summary');
      const ruleFields = row.querySelector('.screening-plan-rule-fields');
      const moveUpButton = row.querySelector('.screening-plan-rule-move-up');
      const moveDownButton = row.querySelector('.screening-plan-rule-move-down');
      const collapseButton = row.querySelector('.screening-plan-rule-collapse');
      const placeInput = row.querySelector('.screening-plan-rule-place');
      const options = row.querySelector('.screening-plan-place-options');
      const searchButton = row.querySelector('.screening-plan-rule-search');
      const mapToggle = row.querySelector('.screening-plan-rule-map-toggle');
      const geolocateButton = row.querySelector('.screening-plan-rule-geolocate');
      const mapContainer = row.querySelector('.screening-plan-rule-map');
      const mapCanvas = row.querySelector('.screening-plan-rule-map-canvas');
      const placeStatus = row.querySelector('.screening-plan-rule-place-status');
      ruleName.value = rule.name || '';
      ruleFields.id = `screening-plan-rule-fields-${++ctx.screeningPlanRuleSequence}`;
      collapseButton.setAttribute('aria-controls', ruleFields.id);
      const state = {
        place: rule.place || null,
        map: null,
        marker: null,
        searchRequest: null,
        reverseRequest: null,
        revision: 0
      };
      screeningPlanRuleStates.set(row, state);
      const renderRuleSummary = () => {
        const weekdays = [...weeklyPanel.querySelectorAll('input:checked')].map(input => Number(input.value));
        const ordinal = Number(monthlyOrdinal.value);
        const monthlyOrdinalLabel = ordinal === -1 ? '最後一個' : `第 ${ordinal} 個`;
        const monthlyWeekdayLabel = weekdayLabels[Number(monthlyWeekday.value)];
        const cadence = frequency.value === 'weekly'
          ? `每週${weekdays.length ? `・週${weekdays.map(day => weekdayLabels[day]).join('、')}` : '・尚未選星期'}`
          : `每月・${monthlyOrdinalLabel}星期${monthlyWeekdayLabel}`;
        const startTime = row.querySelector('.screening-plan-rule-start').value;
        const endTime = row.querySelector('.screening-plan-rule-end').value;
        const previewPlace = state.place || {
          label: placeInput.value.trim() || '尚未設定地點',
          coordinates: [0, 0]
        };
        const previewRule = {
          frequency: frequency.value,
          weekdays,
          ordinal,
          weekday: Number(monthlyWeekday.value),
          startTime,
          endTime,
          place: previewPlace
        };
        const nextSlot = getNextScreeningSlot({ rules: [previewRule] });
        ruleSummary.replaceChildren();
        const appendPart = (iconName, text) => {
          const part = document.createElement('span');
          part.className = 'screening-plan-rule-summary-part';
          const icon = document.createElement('span');
          icon.className = 'material-icons notranslate';
          icon.setAttribute('translate', 'no');
          icon.setAttribute('aria-hidden', 'true');
          icon.textContent = iconName;
          part.append(icon, document.createTextNode(text));
          ruleSummary.append(part);
        };
        appendPart('repeat', cadence);
        appendPart('event', nextSlot ? `下次 ${nextSlot.dateLabel}` : '日期未設定');
        appendPart('schedule', startTime && endTime ? `${startTime}–${endTime}` : '時間未設定');
        appendPart('place', previewPlace.label);
        ruleSummary.hidden = !ruleFields.hidden;
      };
      frequency.value = rule.frequency === 'monthly' ? 'monthly' : 'weekly';
      weeklyPanel.querySelectorAll('input[type="checkbox"]').forEach(input => {
        input.checked = Array.isArray(rule.weekdays) && rule.weekdays.includes(Number(input.value));
      });
      monthlyOrdinal.value = String(rule.ordinal || 2);
      monthlyWeekday.value = String(Number.isInteger(rule.weekday) ? rule.weekday : 5);
      row.querySelector('.screening-plan-rule-start').value = rule.startTime || '14:00';
      row.querySelector('.screening-plan-rule-end').value = rule.endTime || '16:00';
      placeInput.value = rule.place?.label || '';
      const closeOptions = () => {
        options.hidden = true;
        placeInput.setAttribute('aria-expanded', 'false');
      };
      const showOptions = places => {
        options.replaceChildren();
        places.forEach(place => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'screening-plan-place-option';
          button.setAttribute('role', 'option');
          button.textContent = place.label;
          button.addEventListener('pointerdown', event => event.preventDefault());
          button.addEventListener('click', () => setPlace(place));
          options.append(button);
        });
        options.hidden = places.length === 0;
        placeInput.setAttribute('aria-expanded', String(places.length > 0));
      };
      const matchingLocalPlaces = () => {
        const query = placeInput.value.trim().toLocaleLowerCase().replace(/[\s、,，.-]/g, '');
        return ctx.screeningPlanPlaces.filter(place => !query
          || [place.name, place.label, ...place.aliases].some(value =>
            value.toLocaleLowerCase().replace(/[\s、,，.-]/g, '').includes(query)));
      };
      const localOptions = () => showOptions(matchingLocalPlaces());
      const ensureMap = async () => {
        if (!window.L) {
          placeStatus.textContent = '地圖載入中…';
          placeStatus.hidden = false;
          try {
            await window.AdminLazy.ensure('leaflet');
          } catch {
            placeStatus.textContent = 'Leaflet 地圖無法載入，仍可輸入地址後儲存。';
            placeStatus.hidden = false;
            return false;
          }
          if (!row.isConnected) return false;
        }
        mapContainer.hidden = false;
        mapToggle.setAttribute('aria-expanded', 'true');
        if (!state.map) {
          const center = state.place?.coordinates
            ? [state.place.coordinates[1], state.place.coordinates[0]]
            : [24.8036, 120.9719];
          state.map = window.L.map(mapCanvas, { scrollWheelZoom: false }).setView(center, 13);
          window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          }).addTo(state.map);
          state.map.on('click', event => chooseMapPoint(event.latlng.lat, event.latlng.lng));
        }
        window.requestAnimationFrame(() => state.map?.invalidateSize());
        return true;
      };
      const moveMarker = async (latitude, longitude) => {
        if (!await ensureMap()) return;
        state.map.setView([latitude, longitude], 16);
        if (!state.marker) {
          state.marker = window.L.marker([latitude, longitude], { draggable: true }).addTo(state.map);
          state.marker.on('dragend', () => {
            const point = state.marker.getLatLng();
            chooseMapPoint(point.lat, point.lng);
          });
        } else state.marker.setLatLng([latitude, longitude]);
      };
      const setPlace = place => {
        state.revision += 1;
        state.searchRequest?.abort();
        state.reverseRequest?.abort();
        state.place = { ...place, coordinates: place.coordinates.map(Number) };
        placeInput.value = place.label;
        closeOptions();
        if (state.place.coordinates?.length === 2) moveMarker(state.place.coordinates[1], state.place.coordinates[0]);
        placeStatus.textContent = `已選位置：${place.label}`;
        placeStatus.hidden = false;
        renderRuleSummary();
      };
      const chooseMapPoint = async (latitude, longitude) => {
        state.revision += 1;
        const revision = state.revision;
        state.searchRequest?.abort();
        state.reverseRequest?.abort();
        moveMarker(latitude, longitude);
        const coordinates = [longitude, latitude];
        const coordinateLabel = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
        state.place = { name: '地圖選點', label: coordinateLabel, coordinates };
        placeInput.value = coordinateLabel;
        placeStatus.textContent = '已標記位置，正在查詢地址…';
        placeStatus.hidden = false;
        const request = new AbortController();
        state.reverseRequest = request;
        try {
          const [feature] = await window.AdminPlaceSearch.reverse(latitude, longitude, { signal: request.signal });
          const label = feature && placeLabel(feature);
          if (revision !== state.revision) return;
          if (label) {
            state.place = { name: feature.properties?.name || label, label, coordinates };
            placeInput.value = label;
            placeStatus.textContent = `已選位置：${label}`;
          } else placeStatus.textContent = `已標記座標：${coordinateLabel}`;
          renderRuleSummary();
        } catch {
          if (revision === state.revision) placeStatus.textContent = `地址查詢未完成，已保留座標：${coordinateLabel}`;
        }
      };
      const searchPlace = async () => {
        const query = placeInput.value.trim();
        if (!query) {
          placeStatus.textContent = '請先輸入地點名稱或地址。';
          placeStatus.hidden = false;
          placeInput.focus();
          return;
        }
        state.searchRequest?.abort();
        closeOptions();
        const request = new AbortController();
        state.searchRequest = request;
        searchButton.disabled = true;
        placeStatus.textContent = '正在搜尋地點…';
        placeStatus.hidden = false;
        const localPlaces = matchingLocalPlaces();
        try {
          const features = await window.AdminPlaceSearch.search(query, { signal: request.signal });
          if (state.searchRequest !== request || request.signal.aborted) return;
          const remotePlaces = features
            .map(feature => ({
              name: feature.properties?.name || query,
              label: placeLabel(feature) || query,
              coordinates: feature.geometry.coordinates.map(Number)
            }))
            .filter(place => place.coordinates.length === 2 && place.coordinates.every(Number.isFinite));
          const places = [...localPlaces, ...remotePlaces].filter((place, index, all) =>
            all.findIndex(other => other.label === place.label) === index);
          ensureMap();
          showOptions(places);
          placeStatus.textContent = places.length
            ? `找到 ${places.length} 個地點，請選擇結果或在地圖上點選。`
            : '找不到搜尋結果，可直接在地圖上點選位置。';
          if (!places.length) closeOptions();
        } catch {
          if (state.searchRequest === request && !request.signal.aborted) {
            ensureMap();
            showOptions(localPlaces);
            placeStatus.textContent = localPlaces.length
              ? '線上搜尋暫時無法使用，可選擇常用地點或在地圖上點選位置。'
              : '搜尋服務暫時無法使用，可在地圖上點選位置。';
          }
        } finally {
          if (state.searchRequest === request) searchButton.disabled = !ctx.screeningPlanEditable;
        }
      };
      frequency.addEventListener('change', () => {
        weeklyPanel.hidden = frequency.value !== 'weekly';
        monthlyPanel.hidden = frequency.value !== 'monthly';
        renderRuleSummary();
      });
      collapseButton.addEventListener('click', () => {
        const expanded = collapseButton.getAttribute('aria-expanded') === 'true';
        collapseButton.setAttribute('aria-expanded', String(!expanded));
        collapseButton.setAttribute('aria-label', expanded ? '展開此安排' : '收合此安排');
        collapseButton.title = expanded ? '展開此安排' : '收合此安排';
        collapseButton.querySelector('.material-icons').textContent = expanded ? 'expand_more' : 'expand_less';
        ruleFields.hidden = expanded;
        ruleSummary.hidden = !expanded;
        if (expanded) renderRuleSummary();
        if (!expanded) state.map && window.requestAnimationFrame(() => state.map.invalidateSize());
      });
      moveUpButton.addEventListener('click', () => {
        const previous = row.previousElementSibling;
        if (!previous) return;
        screeningPlanRulesContainer.insertBefore(row, previous);
        updateScreeningPlanRuleNumbers();
        row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      moveDownButton.addEventListener('click', () => {
        const next = row.nextElementSibling;
        if (!next) return;
        screeningPlanRulesContainer.insertBefore(next, row);
        updateScreeningPlanRuleNumbers();
        row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      frequency.dispatchEvent(new Event('change'));
      placeInput.addEventListener('focus', localOptions);
      placeInput.addEventListener('input', () => {
        state.revision += 1;
        state.place = null;
        state.searchRequest?.abort();
        state.searchRequest = null;
        searchButton.disabled = !ctx.screeningPlanEditable;
        state.reverseRequest?.abort();
        localOptions();
        renderRuleSummary();
      });
      row.querySelectorAll('.screening-plan-rule-fields input, .screening-plan-rule-fields select').forEach(control => {
        control.addEventListener('input', renderRuleSummary);
        control.addEventListener('change', renderRuleSummary);
      });
      placeInput.addEventListener('keydown', event => {
        if (event.key === 'ArrowDown' && !options.hidden) {
          event.preventDefault();
          options.querySelector('button')?.focus();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          searchPlace();
        } else if (event.key === 'Escape') closeOptions();
      });
      options.addEventListener('keydown', event => {
        const buttons = [...options.querySelectorAll('button')];
        const index = buttons.indexOf(document.activeElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          buttons[Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
        } else if (event.key === 'Escape') {
          closeOptions();
          placeInput.focus();
        }
      });
      row.querySelector('.screening-plan-rule-search').addEventListener('click', searchPlace);
      row.querySelector('.screening-plan-rule-map-toggle').addEventListener('click', () => {
        const toggle = row.querySelector('.screening-plan-rule-map-toggle');
        const shouldOpen = mapContainer.hidden;
        if (shouldOpen) ensureMap();
        else mapContainer.hidden = true;
        toggle.setAttribute('aria-expanded', String(shouldOpen));
        if (shouldOpen && state.place?.coordinates) moveMarker(state.place.coordinates[1], state.place.coordinates[0]);
      });
      row.querySelector('.screening-plan-rule-geolocate').addEventListener('click', () => {
        if (!navigator.geolocation) {
          placeStatus.textContent = '此瀏覽器不支援目前位置定位。';
          placeStatus.hidden = false;
          return;
        }
        const button = row.querySelector('.screening-plan-rule-geolocate');
        button.disabled = true;
        placeStatus.textContent = '正在取得目前位置…';
        placeStatus.hidden = false;
        navigator.geolocation.getCurrentPosition(position => {
          button.disabled = !ctx.screeningPlanEditable;
          ensureMap();
          chooseMapPoint(position.coords.latitude, position.coords.longitude);
        }, () => {
          button.disabled = !ctx.screeningPlanEditable;
          placeStatus.textContent = '無法取得目前位置；請確認瀏覽器定位權限，或在地圖上選點。';
        }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
      });
      row.querySelector('.screening-plan-rule-remove').addEventListener('click', () => {
        state.searchRequest?.abort();
        state.reverseRequest?.abort();
        state.map?.remove();
        row.remove();
        updateScreeningPlanRuleNumbers();
      });
      row.querySelectorAll('input, select, button').forEach(control => {
        if (control.classList.contains('screening-plan-rule-remove')) return;
        control.disabled = !ctx.screeningPlanEditable;
      });
      row.querySelector('.screening-plan-rule-monthly').hidden = frequency.value !== 'monthly';
      row.querySelector('.screening-plan-rule-weekly').hidden = frequency.value !== 'weekly';
      ruleSummary.hidden = true;
      screeningPlanRulesContainer.append(row);
      renderRuleSummary();
      updateScreeningPlanRuleNumbers();
      return row;
    }
    function updateScreeningPlanRuleNumbers() {
      [...screeningPlanRulesContainer.children].forEach((row, index) => {
        row.querySelector('.screening-plan-rule-name').placeholder = '自訂名稱（選填）';
        row.querySelector('.screening-plan-rule-name').setAttribute('aria-label', `安排 ${index + 1} 名稱`);
        row.querySelector('.screening-plan-rule-move-up').disabled = !ctx.screeningPlanEditable || index === 0;
        row.querySelector('.screening-plan-rule-move-down').disabled = !ctx.screeningPlanEditable
          || index === screeningPlanRulesContainer.children.length - 1;
      });
      addScreeningPlanRuleButton.disabled = !ctx.screeningPlanEditable || screeningPlanRulesContainer.children.length >= 16;
    }
    function setScreeningPlanDisabled(disabled) {
      ctx.screeningPlanEditable = !disabled;
      addScreeningPlanRuleButton.disabled = disabled || screeningPlanRulesContainer.children.length >= 16;
      screeningPlanRulesContainer.querySelectorAll('input, select, button').forEach(control => {
        control.disabled = disabled;
      });
      updateScreeningPlanRuleNumbers();
      saveScreeningPlanButton.disabled = disabled;
      refreshScreeningOutlookButton.disabled = disabled;
    }

    function loadScreeningPlan(user, canEdit) {
      const stored = user.user_metadata?.screening_preferences || {};
      const rules = Array.isArray(stored.rules)
        ? stored.rules
        : stored.place && Array.isArray(stored.weekdays)
          ? [{
            frequency: 'weekly',
            weekdays: stored.weekdays,
            place: stored.place,
            startTime: stored.startTime,
            endTime: stored.endTime
          }]
          : [];
      [...screeningPlanRulesContainer.children].forEach(row => screeningPlanRuleStates.get(row)?.map?.remove());
      screeningPlanRulesContainer.replaceChildren();
      ctx.savedScreeningPreferences = { version: 2, rules };
      ctx.screeningPlanEditable = canEdit;
      if (screeningCalendarSubscribeButton) screeningCalendarSubscribeButton.disabled = !canEdit;
      if (Array.isArray(stored.rules) || rules.length) rules.forEach(rule => createScreeningPlanRule(rule));
      else createScreeningPlanRule();
      setScreeningPlanDisabled(!canEdit);
      ctx.screeningOutlookKey = '';
      renderNextScreeningSlot(ctx.savedScreeningPreferences);
      publishScreeningPlanToCalendar(user);
    }

    let calendarFeedActive = false;

    async function openCalendarSubscriptionDialog() {
      if (!ctx.activeUser || !calendarSubscriptionDialog) return;
      calendarSubscriptionDialog.showModal();
      calendarSubscriptionStatus.hidden = true;
      await refreshCalendarFeedStatus();
    }

    async function refreshCalendarFeedStatus() {
      const { data, error } = await window.questionnaireSupabase.rpc('has_staff_calendar_feed');
      if (error) {
        calendarFeedActive = false;
        createCalendarFeedButton.disabled = true;
        revokeCalendarFeedButton.hidden = true;
        showStatus(calendarSubscriptionStatus, '無法確認訂閱狀態，請稍後重試；若持續發生，請聯絡管理員確認系統已更新。', true);
        return;
      }
      calendarFeedActive = data === true;
      createCalendarFeedButton.disabled = false;
      revokeCalendarFeedButton.hidden = !calendarFeedActive;
      createCalendarFeedButton.textContent = calendarFeedActive ? '重新產生訂閱連結' : '建立訂閱連結';
      if (calendarFeedActive && !calendarFeedUrlInput.value) {
        showStatus(calendarSubscriptionStatus, '目前已有有效連結；重新產生會使舊連結立即失效。');
      }
    }

    async function createCalendarFeed() {
      if (!ctx.activeUser) return;
      if (calendarFeedActive && !await window.AdminUI.confirmDialog({ title: '重新產生訂閱網址', message: '重新產生會立即使舊訂閱網址失效。繼續？', confirmLabel: '重新產生' })) return;
      createCalendarFeedButton.disabled = true;
      showStatus(calendarSubscriptionStatus, '正在建立個人訂閱連結…');
      try {
        const tokenBytes = window.crypto.getRandomValues(new Uint8Array(32));
        const token = Array.from(tokenBytes, byte => byte.toString(16).padStart(2, '0')).join('');
        const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
        const tokenHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        const { error } = await window.questionnaireSupabase.rpc('create_staff_calendar_feed', { p_token_hash: tokenHash });
        if (error) throw error;
        const supabaseUrl = window.SUPABASE_URL || window.questionnaireSupabase.supabaseUrl;
        const feedUrl = new URL('/functions/v1/staff-calendar-feed', supabaseUrl);
        feedUrl.searchParams.set('token', token);
        calendarFeedUrlInput.value = feedUrl.toString();
        calendarFeedUrlPanel.hidden = false;
        calendarFeedActive = true;
        revokeCalendarFeedButton.hidden = false;
        createCalendarFeedButton.textContent = '重新產生訂閱連結';
        showStatus(calendarSubscriptionStatus, '連結已建立。請複製並貼到行事曆軟體的「訂閱行事曆」功能。');
      } catch (error) {
        showStatus(calendarSubscriptionStatus, `建立失敗：${error.message || '請確認已部署 staff-calendar-feed 函式。'}`, true);
      } finally {
        createCalendarFeedButton.disabled = false;
      }
    }

    async function copyCalendarFeedUrl() {
      if (!calendarFeedUrlInput.value) return;
      try {
        await navigator.clipboard.writeText(calendarFeedUrlInput.value);
        showStatus(calendarSubscriptionStatus, '訂閱網址已複製。');
      } catch {
        calendarFeedUrlInput.select();
        calendarFeedUrlInput.focus();
        showStatus(calendarSubscriptionStatus, '無法自動複製，請選取欄位中的完整網址。', true);
      }
    }

    async function revokeCalendarFeed() {
      if (!calendarFeedActive || !await window.AdminUI.confirmDialog({ title: '撤銷訂閱網址', message: '撤銷後，已匯入此網址的行事曆將無法再更新。確定撤銷？', confirmLabel: '確定撤銷' })) return;
      revokeCalendarFeedButton.disabled = true;
      try {
        const { error } = await window.questionnaireSupabase.rpc('revoke_staff_calendar_feed');
        if (error) throw error;
        calendarFeedActive = false;
        calendarFeedUrlInput.value = '';
        calendarFeedUrlPanel.hidden = true;
        revokeCalendarFeedButton.hidden = true;
        createCalendarFeedButton.textContent = '建立訂閱連結';
        showStatus(calendarSubscriptionStatus, '訂閱連結已撤銷。');
      } catch (error) {
        showStatus(calendarSubscriptionStatus, `撤銷失敗：${error.message || '請稍後再試。'}`, true);
      } finally {
        revokeCalendarFeedButton.disabled = false;
      }
    }

    async function saveScreeningPlan(event) {
      event.preventDefault();
      if (!ctx.activeUser || !screeningPlanForm.reportValidity()) return;
      const rows = [...screeningPlanRulesContainer.querySelectorAll('.screening-plan-rule')];

      setButtonBusy(saveScreeningPlanButton, true, '儲存中');
      try {
        const rules = [];
        for (const [index, row] of rows.entries()) {
          const frequency = row.querySelector('.screening-plan-rule-frequency').value;
          const weekdays = [...row.querySelectorAll('.screening-plan-rule-weekly input:checked')]
            .map(input => Number(input.value))
            .sort((left, right) => left - right);
          const startTime = row.querySelector('.screening-plan-rule-start').value;
          const endTime = row.querySelector('.screening-plan-rule-end').value;
          const placeInput = row.querySelector('.screening-plan-rule-place');
          const placeQuery = placeInput.value.trim();
          if (frequency === 'weekly' && !weekdays.length) {
            showStatus(screeningPlanStatus, `安排 ${index + 1}：每週請至少選一個星期。`, true);
            row.querySelector('.screening-plan-rule-weekly input')?.focus();
            return;
          }
          if (startTime >= endTime) {
            showStatus(screeningPlanStatus, `安排 ${index + 1}：結束時間需晚於開始時間。`, true);
            row.querySelector('.screening-plan-rule-end').focus();
            return;
          }
          const state = screeningPlanRuleStates.get(row);
          const place = await resolveScreeningPlanPlace(placeQuery, state?.place);
          if (!place) {
            showStatus(screeningPlanStatus, `安排 ${index + 1}：無法定位地點，請輸入較完整地址或在地圖選點。`, true);
            placeInput.focus();
            return;
          }
          rules.push(frequency === 'monthly'
            ? {
              frequency,
              ordinal: Number(row.querySelector('.screening-plan-rule-ordinal').value),
              weekday: Number(row.querySelector('.screening-plan-rule-monthly-weekday').value),
              name: row.querySelector('.screening-plan-rule-name').value.trim(),
              place,
              startTime,
              endTime
            }
            : { frequency, weekdays, name: row.querySelector('.screening-plan-rule-name').value.trim(), place, startTime, endTime });
        }
        const conflict = findScreeningPlanConflict(rules);
        if (conflict) {
          const leftName = conflict.left.rule.name || `安排 ${conflict.left.index + 1}`;
          const rightName = conflict.right.rule.name || `安排 ${conflict.right.index + 1}`;
          showStatus(screeningPlanStatus,
            `${conflict.dateLabel} ${conflict.startTime}–${conflict.endTime}：${leftName} 與 ${rightName} 時段重疊，但地點不同。請調整時間或地點。`, true);
          const conflictedRow = rows[conflict.right.index];
          conflictedRow.querySelector('.screening-plan-rule-fields').hidden = false;
          conflictedRow.querySelector('.screening-plan-rule-summary').hidden = true;
          const collapseButton = conflictedRow.querySelector('.screening-plan-rule-collapse');
          collapseButton.setAttribute('aria-expanded', 'true');
          collapseButton.setAttribute('aria-label', '收合此安排');
          collapseButton.title = '收合此安排';
          collapseButton.querySelector('.material-icons').textContent = 'expand_less';
          conflictedRow.querySelector('.screening-plan-rule-start').focus();
          return;
        }
        const preferences = {
          version: 2,
          rules
        };
        const { data, error } = await window.questionnaireSupabase.auth.updateUser({
          data: { screening_preferences: preferences }
        });
        if (error) {
          showStatus(screeningPlanStatus, '篩檢安排儲存失敗，請稍後再試。', true);
          return;
        }
        ctx.activeUser = data.user || ctx.activeUser;
        ctx.activeUser.user_metadata = {
          ...ctx.activeUser.user_metadata,
          screening_preferences: preferences
        };
        ctx.savedScreeningPreferences = preferences;
        ctx.screeningOutlookKey = '';
        renderNextScreeningSlot(preferences);
        publishScreeningPlanToCalendar(ctx.activeUser);
        showStatus(screeningPlanStatus, rules.length
          ? `已儲存 ${rules.length} 筆篩檢安排。符合日期與時段時，問卷會預填對應地點。`
          : '已儲存：目前沒有固定篩檢排程（未安排或休假）。問卷不會預填排程地點。');
        refreshScreeningPlanOutlook(true);
      } catch {
        showStatus(screeningPlanStatus, '目前無法連線儲存，請稍後再試。', true);
      } finally {
        setButtonBusy(saveScreeningPlanButton, false, '儲存篩檢安排');
      }
    }

    async function resolveScreeningPlanPlace(query, chosenPlace) {
      if (!query) return null;
      if (chosenPlace?.label === query
        && Array.isArray(chosenPlace.coordinates)
        && chosenPlace.coordinates.length === 2
        && chosenPlace.coordinates.every(Number.isFinite)) return chosenPlace;
      const savedPlace = ctx.screeningPlanPlaces.find(place => place.label === query || place.name === query);
      if (savedPlace) return savedPlace;
      try {
        const [feature] = await window.AdminPlaceSearch.search(query);
        const coordinates = feature?.geometry?.coordinates?.map(Number);
        if (!Array.isArray(coordinates) || coordinates.length !== 2 || !coordinates.every(Number.isFinite)) return null;
        const properties = feature.properties || {};
        const label = placeLabel(feature) || query;
        return { name: properties.name || query, label, coordinates };
      } catch {
        return null;
      }
    }

    function publishScreeningPlanToCalendar(user = ctx.activeUser) {
      const slot = ctx.screeningPlanEditable ? getNextScreeningSlot(ctx.savedScreeningPreferences) : null;
      const nickname = String(ctx.activeStaffProfile?.nickname || user?.user_metadata?.nickname || '').trim();
      document.dispatchEvent(new CustomEvent('screening-plan-calendar-change', {
        detail: slot && user?.id ? { userId: user.id, nickname: nickname || '篩檢員', slot } : null
      }));
    }

    function renderNextScreeningSlot(preferences) {
      const slot = getNextScreeningSlot(preferences);
      screeningPlanNext.replaceChildren();
      if (!slot) {
        appendScreeningPlanFact(screeningPlanNext, 'event_busy', '尚未設定有效排程');
        return;
      }
      appendScreeningPlanFact(screeningPlanNext, 'event', slot.dateLabel);
      appendScreeningPlanFact(screeningPlanNext, 'schedule', `${slot.startTime}–${slot.endTime}`);
      if (slot.name) appendScreeningPlanFact(screeningPlanNext, 'label', slot.name);
      appendScreeningPlanFact(screeningPlanNext, 'place', slot.place.label);
    }

    function appendScreeningPlanFact(container, iconName, text, tone = '') {
      const fact = document.createElement('span');
      fact.className = 'screening-plan-fact';
      if (tone) fact.dataset.tone = tone;
      const icon = document.createElement('span');
      icon.className = 'material-icons notranslate';
      icon.setAttribute('translate', 'no');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = iconName;
      fact.append(icon, document.createTextNode(text));
      container.append(fact);
    }

    function renderScreeningWeather(weather) {
      screeningPlanWeather.replaceChildren();
      if (!weather.available) {
        appendScreeningPlanFact(screeningPlanWeather, 'cloud_off', weather.message, 'warning');
        return;
      }
      const tone = weather.maxProbability >= 50 ? 'warning' : '';
      appendScreeningPlanFact(screeningPlanWeather, 'umbrella', `${Math.round(weather.maxProbability)}% 降雨`, tone);
      appendScreeningPlanFact(screeningPlanWeather, 'water_drop', `${weather.totalPrecipitation.toFixed(1)} mm`);
    }

    function renderScreeningPlanAdvice(weather, disasters) {
      const items = [];
      if (!weather.available) {
        items.push(['cloud_off', '天氣資料暫缺', 'warning']);
      } else if (weather.maxProbability >= 50) {
        items.push(['umbrella', '高降雨：備雨具與室內備案', 'warning']);
      } else if (weather.maxProbability >= 25) {
        items.push(['umbrella', '可能降雨：準備雨具', 'warning']);
      } else {
        items.push(['wb_sunny', '降雨機率低', '']);
      }
      if (disasters.nearby.length) {
        items.push(['warning', '附近有災害：查看官方公告', 'danger']);
      } else if (!disasters.usgsAvailable || disasters.failedSources.length) {
        items.push(['error_outline', '災害資料不完整，風險未知', 'warning']);
      } else {
        items.push(['verified_user', '出發前仍請留意官方警報', '']);
      }
      screeningPlanAdvice.replaceChildren();
      items.forEach(([iconName, text, tone]) => appendScreeningPlanFact(screeningPlanAdvice, iconName, text, tone));
      screeningPlanAdvice.hidden = false;
    }

    async function refreshScreeningPlanOutlook(force = false) {
      const slot = getNextScreeningSlot(ctx.savedScreeningPreferences);
      if (!slot) {
        ctx.screeningOutlookKey = '';
        renderScreeningWeather({ available: false, message: '尚未設定有效排程' });
        screeningPlanDisasters.textContent = '設定排程後顯示';
        screeningPlanAdvice.hidden = true;
        return;
      }
      const requestKey = `${slot.dateKey}|${slot.place.coordinates.join(',')}|${slot.startTime}|${slot.endTime}`;
      if (!force && requestKey === ctx.screeningOutlookKey
        && (ctx.screeningOutlookPending || Date.now() - ctx.screeningOutlookLoadedAt < 600000)) return;
      ctx.screeningOutlookKey = requestKey;
      const requestId = ++ctx.screeningOutlookRequest;
      ctx.screeningOutlookPending = true;
      refreshScreeningOutlookButton.disabled = true;
      renderScreeningWeather({ available: false, message: '查詢中…' });
      screeningPlanDisasters.textContent = '查詢中…';
      screeningPlanAdvice.hidden = true;

      const [weather, disasters] = await Promise.all([
        loadScreeningWeather(slot),
        loadNearbyDisasters(slot.place.coordinates)
      ]);
      if (requestId !== ctx.screeningOutlookRequest) return;
      ctx.screeningOutlookPending = false;
      ctx.screeningOutlookLoadedAt = Date.now();
      refreshScreeningOutlookButton.disabled = !ctx.screeningPlanEditable;
      renderScreeningWeather(weather);
      renderScreeningDisasters(disasters);
      renderScreeningPlanAdvice(weather, disasters);
    }

    async function loadScreeningWeather(slot) {
      const today = getTaipeiParts();
      const todayUtc = Date.UTC(Number(today.year), Number(today.month) - 1, Number(today.day));
      const slotUtc = Date.parse(`${slot.dateKey}T00:00:00Z`);
      if (slotUtc - todayUtc > 15 * 86400000) {
        return {
          available: false,
          maxProbability: null,
          message: '此時段超出目前約 16 日的預報範圍，接近篩檢日期後可重新查詢。'
        };
      }
      try {
        const params = new URLSearchParams({
          latitude: String(slot.place.coordinates[1]),
          longitude: String(slot.place.coordinates[0]),
          hourly: 'precipitation_probability,precipitation',
          forecast_days: '16',
          timezone: 'Asia/Taipei'
        });
        const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, {
          signal: AbortSignal.timeout(15000)
        });
        if (!response.ok) throw new Error('Weather feed unavailable');
        const payload = await response.json();
        if (!Array.isArray(payload.hourly?.time) || !Array.isArray(payload.hourly?.precipitation_probability)
          || !Array.isArray(payload.hourly?.precipitation)) throw new Error('Invalid weather feed');
        const startHour = Number(slot.startTime.slice(0, 2));
        const endHour = Number(slot.endTime.slice(0, 2)) + (Number(slot.endTime.slice(3, 5)) > 0 ? 1 : 0);
        const indices = payload.hourly.time.map((time, index) => ({ time, index }))
          .filter(item => item.time.startsWith(`${slot.dateKey}T`))
          .filter(item => Number(item.time.slice(11, 13)) >= startHour && Number(item.time.slice(11, 13)) < endHour);
        if (!indices.length) throw new Error('Forecast time unavailable');
        const probabilities = indices.map(item => Number(payload.hourly.precipitation_probability[item.index])).filter(Number.isFinite);
        const precipitation = indices.map(item => Number(payload.hourly.precipitation[item.index])).filter(Number.isFinite);
        if (!probabilities.length) throw new Error('Forecast values unavailable');
        const maxProbability = Math.max(...probabilities);
        const totalPrecipitation = precipitation.reduce((total, amount) => total + amount, 0);
        return {
          available: true,
          maxProbability,
          totalPrecipitation,
          message: `時段最高降雨機率 ${Math.round(maxProbability)}%，預估累積雨量約 ${totalPrecipitation.toFixed(1)} mm（Open-Meteo）。`
        };
      } catch {
        return { available: false, maxProbability: null, message: '目前無法取得此時段降雨預報，請稍後重試或查看官方天氣資訊。' };
      }
    }

    async function loadNearbyDisasters(coordinates) {
      const result = { usgsAvailable: false, failedSources: [], nearby: [], globalAdvisories: [] };
      const earthquakeRequest = (async () => {
        try {
          const response = await fetch('https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson', {
            signal: AbortSignal.timeout(15000)
          });
          if (!response.ok) throw new Error('USGS unavailable');
          const payload = await response.json();
          if (payload.type !== 'FeatureCollection' || !Array.isArray(payload.features)) throw new Error('Invalid USGS feed');
          result.usgsAvailable = true;
          payload.features.forEach(feature => {
            const [longitude, latitude] = feature.geometry?.coordinates || [];
            if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
            const distance = distanceBetweenKm(coordinates[1], coordinates[0], latitude, longitude);
            if (distance > 300) return;
            result.nearby.push({
              title: `地震 M${Number(feature.properties.mag).toFixed(1)} · ${feature.properties.place || '位置未提供'}`,
              distance,
              time: feature.properties.time,
              url: feature.properties.url,
              source: 'USGS'
            });
          });
        } catch {
          result.failedSources.push('USGS 地震資料');
        }
      })();
      const advisoryRequest = (async () => {
        try {
          const { data, error } = await window.questionnaireSupabase.functions.invoke('environment-feeds', {
            body: {},
            timeout: 20000
          });
          if (error || !Array.isArray(data?.sources)) throw new Error('Disaster feeds unavailable');
          data.sources.forEach(source => {
            if (!source.ok || !source.xml) {
              result.failedSources.push(source.id || 'GDACS／海嘯資料');
              return;
            }
            const entries = parseScreeningDisasterFeed(source);
            entries.forEach(entry => {
              if (Number.isFinite(entry.latitude) && Number.isFinite(entry.longitude)) {
                const distance = distanceBetweenKm(coordinates[1], coordinates[0], entry.latitude, entry.longitude);
                if (distance <= 500) result.nearby.push({ ...entry, distance });
              } else if (source.id === 'ptwc' || source.id === 'ntwc') {
                result.globalAdvisories.push(entry);
              }
            });
          });
        } catch {
          result.failedSources.push('GDACS／海嘯資料');
        }
      })();
      await Promise.allSettled([earthquakeRequest, advisoryRequest]);
      result.nearby.sort((left, right) => left.distance - right.distance);
      result.nearby = result.nearby.slice(0, 5);
      result.globalAdvisories = result.globalAdvisories.slice(0, 3);
      result.failedSources = [...new Set(result.failedSources)];
      return result;
    }

    function parseScreeningDisasterFeed(source) {
      if (/<!DOCTYPE|<!ENTITY/i.test(source.xml)) return [];
      const xml = new DOMParser().parseFromString(source.xml, 'application/xml');
      if (xml.querySelector('parsererror')) return [];
      const text = (element, tag) => element.getElementsByTagNameNS('*', tag)[0]?.textContent?.trim() || '';
      const gdacs = source.id === 'gdacs';
      const nodes = [...xml.getElementsByTagNameNS('*', gdacs ? 'item' : 'entry')];
      return nodes.map(node => {
        const point = text(node, 'point').split(/\s+/).map(Number);
        const link = gdacs
          ? text(node, 'link')
          : [...node.getElementsByTagNameNS('*', 'link')].find(item => ['alternate', ''].includes(item.getAttribute('rel') || ''))?.getAttribute('href');
        const eventType = text(node, 'eventtype');
        const title = `${gdacs ? `${eventType || 'GDACS'} · ` : `${source.id.toUpperCase()} · `}${text(node, 'title')}`;
        const time = Date.parse(text(node, gdacs ? 'datemodified' : 'updated') || text(node, 'pubDate'));
        return {
          title,
          time: Number.isFinite(time) ? time : Date.now(),
          latitude: point.length === 2 ? point[0] : NaN,
          longitude: point.length === 2 ? point[1] : NaN,
          url: link,
          source: source.id.toUpperCase()
        };
      }).filter(entry => entry.title.length > source.id.length + 3);
    }

    function renderScreeningDisasters(result) {
      screeningPlanDisasters.replaceChildren();
      if (result.nearby.length) {
        const list = document.createElement('ul');
        result.nearby.forEach(entry => {
          const item = document.createElement('li');
          const link = document.createElement('a');
          link.textContent = `${entry.title} · 約 ${Math.round(entry.distance)} 公里`;
          if (/^https:\/\//i.test(entry.url || '')) {
            link.href = entry.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
          }
          item.append(link);
          list.append(item);
        });
        screeningPlanDisasters.append(list);
      } else if (result.usgsAvailable) {
        const noNearby = document.createElement('p');
        noNearby.textContent = '近 7 日 300 公里內未查到 M2.5 以上地震（USGS）。';
        screeningPlanDisasters.append(noNearby);
      }
      result.globalAdvisories.forEach(entry => {
        const advisory = document.createElement('p');
        advisory.textContent = `${entry.title}（來源未提供座標，無法判斷是否影響此地點）`;
        screeningPlanDisasters.append(advisory);
      });
      if (result.failedSources.length) {
        const unavailable = document.createElement('p');
        unavailable.textContent = `資料來源不可用：${result.failedSources.join('、')}（風險未知）`;
        screeningPlanDisasters.append(unavailable);
      }
      if (!result.usgsAvailable && !result.globalAdvisories.length && !result.nearby.length && !result.failedSources.length) {
        screeningPlanDisasters.textContent = '目前沒有可用的災害資料。';
      }
    }

    async function loadScreenerNumber(session) {
      ctx.screenerNumberUserId = session.user.id;
      screenerNumberInput.value = '';
      screenerNumberInput.disabled = true;
      saveScreenerNumberButton.disabled = true;
      showStatus(screenerNumberStatus, '正在讀取帳號綁定資料。');

      const { data, error } = await SiteData.profiles.fetchOwn(ctx.screenerNumberUserId, SiteData.profiles.columns.screenerNumber);

      if (error || !data) {
        showStatus(screenerNumberStatus, error
          ? '無法載入篩檢員編號。請確認資料庫已更新並聯絡系統管理員。'
          : '此帳號不在管理員名單中，無法設定篩檢員編號。', true);
        return;
      }

      screenerNumberInput.disabled = false;
      saveScreenerNumberButton.disabled = false;
      screenerNumberInput.value = data.screener_number || '';
      showStatus(screenerNumberStatus, data.screener_number
        ? `目前綁定編號：${data.screener_number}`
        : '尚未綁定編號。請輸入已分配給此帳號的篩檢員編號。');
    }

    async function saveScreenerNumber(event) {
      event.preventDefault();
      const screenerNumber = screenerNumberInput.value.trim();
      screenerNumberInput.value = screenerNumber;
      if (!screenerNumberInput.reportValidity() || !ctx.screenerNumberUserId) return;

      setButtonBusy(saveScreenerNumberButton, true, '儲存中');
      const { data, error } = await SiteData.profiles.update(ctx.screenerNumberUserId, { screener_number: screenerNumber }, 'screener_number');
      setButtonBusy(saveScreenerNumberButton, false, '儲存編號');

      if (error || !data) {
        const message = error?.code === '23505'
          ? '此篩檢員編號已綁定其他帳號，請確認編號後再試。'
          : '儲存失敗。請確認資料庫已更新，或聯絡系統管理員。';
        showStatus(screenerNumberStatus, message, true);
        return;
      }

      screenerNumberInput.value = data.screener_number;
      showStatus(screenerNumberStatus, `已綁定篩檢員編號：${data.screener_number}`);
    }

    function initScreeningPlanRules() {
      addScreeningPlanRuleButton.addEventListener('click', () => {
        const row = createScreeningPlanRule();
        row.querySelector('.screening-plan-rule-name').focus();
        row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      function closeScreeningPlanPlaceOptions(event) {
        if (event?.target?.closest('.screening-plan-place-picker')) return;
        screeningPlanRulesContainer.querySelectorAll('.screening-plan-place-options').forEach(options => {
          options.hidden = true;
          options.closest('.screening-plan-rule')?.querySelector('.screening-plan-rule-place')?.setAttribute('aria-expanded', 'false');
        });
      }
      document.addEventListener('pointerdown', closeScreeningPlanPlaceOptions);
    }
    Object.assign(ctx, {
      appendScreeningPlanFact, copyCalendarFeedUrl, createCalendarFeed, createScreeningPlanRule, loadNearbyDisasters, loadScreenerNumber, loadScreeningPlan, loadScreeningWeather, openCalendarSubscriptionDialog, parseScreeningDisasterFeed, publishScreeningPlanToCalendar, refreshCalendarFeedStatus, refreshScreeningPlanOutlook, renderNextScreeningSlot, renderScreeningDisasters, renderScreeningPlanAdvice, renderScreeningWeather, resolveScreeningPlanPlace, revokeCalendarFeed, saveScreenerNumber, saveScreeningPlan, setScreeningPlanDisabled, updateScreeningPlanRuleNumbers, initScreeningPlanRules
    });
  }

  global.AdminSettingsScreening = { register };
})(window);
