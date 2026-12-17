const {
  RESPONSE_DETAIL_GROUPS, RESPONSE_FIELD_LABELS, SCREENING_PHOTO_LABELS, RESPONSE_VALUE_LABELS,
  RESPONSE_YES_NO_FIELDS, GENDER_UNDISCLOSED_HINT, RESPONSE_CONDITIONAL_GROUPS,
  RESPONSE_EDIT_SKIP_FIELDS, RESPONSE_EDIT_INPUT_TYPES, RESPONSE_EDIT_TEXTAREA_FIELDS,
  RESPONSE_BOOLEAN_FIELD_PATTERN, RESPONSE_EXTRA_OPTIONS,
  formatDate, hasResponseValue, formatResponseValue, humanizeFieldName, escapeHtml, csvCell
} = window.AdminResponseFormat;

const {
  getTaipeiParts, formatTaipeiDateTime, parseTaipeiDateTime, findScreeningPlanConflict,
  getNextScreeningSlot, distanceBetweenKm, normalizePlace
} = window.ScreeningPlanModel;

const SCREENING_PHOTO_BUCKET = 'screening-test-photos';
const SCREENING_PHOTO_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(hiv|syphilis)\.(jpg|png|webp)$/;

const CONSULTATION_SITE_URL = 'https://hiva.cdc.gov.tw/';

const STAFF_PRIVACY_NOTICE_VERSION = 'staff-privacy-2026-10-v1';

const savingPlaceReviewGroups = new Set();

document.addEventListener('DOMContentLoaded', () => {
  const loginPanel = document.getElementById('admin-login');
  const dashboard = document.getElementById('admin-dashboard');
  const loginForm = document.getElementById('login-form');
  const loginEmailInput = document.getElementById('admin-email');
  const loginPasswordInput = document.getElementById('admin-password');
  const loginPasswordField = document.getElementById('admin-login-password-field');
  const loginOtpField = document.getElementById('admin-login-otp-field');
  const loginOtpInput = document.getElementById('admin-login-otp');
  const loginOtpResendButton = document.getElementById('admin-login-otp-resend');
  const loginModeButtons = [...document.querySelectorAll('[data-admin-login-mode]')];
  const loginSubmitButton = loginForm.querySelector('button[type="submit"]');
  const loginSubmitLabel = document.getElementById('admin-login-submit-label');
  const signupForm = document.getElementById('signup-form');
  const volunteerSignupForm = document.getElementById('volunteer-signup-form');
  const passwordResetForm = document.getElementById('password-reset-form');
  const passwordUpdateForm = document.getElementById('password-update-form');
  const authForms = [loginForm, signupForm, volunteerSignupForm, passwordResetForm, passwordUpdateForm];
  const backFromPasswordUpdateButton = document.getElementById('back-from-password-update');
  const loginStatus = document.getElementById('login-status');
  const dashboardStatus = document.getElementById('dashboard-status');
  const staffAccessGate = document.getElementById('staff-access-gate');
  const staffGateTitle = document.getElementById('staff-gate-title');
  const staffGateMessage = document.getElementById('staff-gate-message');
  const acceptStaffPrivacyButton = document.getElementById('accept-staff-privacy');
  const signOutButton = document.getElementById('sign-out-button');
  const openQuestionnaireButton = document.getElementById('open-questionnaire-button');
  const refreshButton = document.getElementById('refresh-button');
  const exportButton = document.getElementById('export-button');
  const adminTabs = [...document.querySelectorAll('.admin-tab')];
  const placeDataElement = document.getElementById('admin-screening-place-data');
  let screeningPlaces = [];
  try {
    screeningPlaces = JSON.parse(placeDataElement?.textContent || '[]');
  } catch {
    screeningPlaces = [];
  }
  screeningPlaces.push(
    {
      name: '尖筆山（竹南鎮）',
      label: '尖筆山（竹南鎮）',
      coordinates: [120.8981701, 24.7216328],
      aliases: ['尖筆山', 'Jianbishan']
    },
    {
      name: '埔頂（新屋區）',
      label: '埔頂（新屋區，位置約略）',
      coordinates: [121.12, 24.96],
      aliases: ['埔頂', 'Puding Village']
    }
  );
  let screeningMap = null;
  let screeningHotspotLayer = null;
  const mapModeControls = [...document.querySelectorAll('input[name="screening-map-mode"]')];
  const screeningRangeStart = document.getElementById('screening-range-start');
  const screeningRangeEnd = document.getElementById('screening-range-end');
  const resetScreeningRangeButton = document.getElementById('reset-screening-range');
  const screeningMapSummary = document.getElementById('screening-map-summary');
  const screeningVolumeLegend = document.getElementById('screening-volume-scale');
  let screeningDateBounds = null;
  let screeningDateRangeInitialized = false;
  const previousPageButton = document.getElementById('previous-page');
  const nextPageButton = document.getElementById('next-page');
  const pageStatus = document.getElementById('page-status');
  const searchInput = document.getElementById('search-responses');
  const recordsDateStart = document.getElementById('records-date-start');
  const recordsDateEnd = document.getElementById('records-date-end');
  const recordsDateError = document.getElementById('records-date-error');
  const recordsColumnFilters = [...document.querySelectorAll('[data-records-column-filter]')];
  const recordsQuickFilters = [...document.querySelectorAll('[data-records-quick-filter]')];
  const nationalitySearch = document.getElementById('nationality-filter-search');
  const nationalityOptions = document.getElementById('nationality-filter-options');
  const selectedNationalityContainer = document.getElementById('nationality-filter-selected');
  const consultationFilter = document.getElementById('consultation-filter');
  const statusFilter = document.getElementById('status-filter');
  const uploadFilter = document.getElementById('upload-filter');
  const selectAllResponses = document.getElementById('select-all-responses');
  const cdcExportButton = document.getElementById('cdc-export-button');
  const cdcExportDialog = document.getElementById('cdc-export-dialog');
  const cdcExportForm = document.getElementById('cdc-export-form');
  const selectedResponseIds = new Set();
  let screeningInstitutions = [];
  let institutionPicker = null;
  let institutionAliases = [];
  let externalLinks = [];
  let localBureaus = [];
  let selectedMapPlace = null;
  const taskFilter = document.getElementById('task-filter');
  const placeFilterChip = document.getElementById('place-filter-chip');
  const externalLinkCard = document.getElementById('external-links-card');
  const externalLinkList = document.getElementById('external-link-list');
  const externalLinkForm = document.getElementById('external-link-form');
  const externalLinkStatus = document.getElementById('external-link-status');
  const institutionCard = document.getElementById('screening-institutions-card');
  const institutionList = document.getElementById('screening-institution-list');
  const institutionForm = document.getElementById('screening-institution-form');
  const institutionStatus = document.getElementById('screening-institution-status');
  const selectedLinkNationalities = new Set();
  const linkNationalitySearch = document.getElementById('external-link-nationality-search');
  const linkNationalityOptions = document.getElementById('external-link-nationality-options');
  const linkNationalitySelected = document.getElementById('external-link-nationality-selected');
  const bureauCard = document.getElementById('local-bureaus-card');
  const bureauList = document.getElementById('local-bureau-list');
  const bureauForm = document.getElementById('local-bureau-form');
  const bureauStatus = document.getElementById('local-bureau-status');
  const responseBody = document.getElementById('responses-body');
  const emptyState = document.getElementById('empty-state');
  const dialog = document.getElementById('response-dialog');
  const closeDialogButton = document.getElementById('close-dialog-button');
  const responseDetails = document.getElementById('response-details');
  const responseTabs = document.getElementById('response-tabs');
  const responsePrevButton = document.getElementById('response-prev');
  const responseNextButton = document.getElementById('response-next');
  const responsePosition = document.getElementById('response-position');
  const responseSubtitle = document.getElementById('response-dialog-subtitle');
  const activeFiltersBar = document.getElementById('active-filters');
  let currentDialogResponse = null;
  let activeDialogTab = 'overview';
  const dirtyDialogForms = new Set();
  const isDialogDirty = () => dirtyDialogForms.size > 0;
  const markDialogDirty = source => dirtyDialogForms.add(source);
  const isCurrentDialog = response => dialog.open && currentDialogResponse?.id === response.id;
  const accountProfileForm = document.getElementById('account-profile-form');
  const accountNicknameInput = document.getElementById('account-nickname');
  const accountEmailInput = document.getElementById('account-email');
  const accountFullNameInput = document.getElementById('account-full-name');
  const accountPhoneInput = document.getElementById('account-phone');
  const saveAccountProfileButton = document.getElementById('save-account-profile');
  const accountProfileStatus = document.getElementById('account-profile-status');
  const accountEmailLabel = document.getElementById('admin-account-email');
  const screeningPlanForm = document.getElementById('screening-plan-form');
  const screeningPlanRulesContainer = document.getElementById('screening-plan-rules');
  const screeningPlanRuleTemplate = document.getElementById('screening-plan-rule-template');
  const addScreeningPlanRuleButton = document.getElementById('add-screening-plan-rule');
  const screeningPlanInfoButton = document.getElementById('screening-plan-info-button');
  const screeningPlanInfoDialog = document.getElementById('screening-plan-info-dialog');
  const screeningPlanStatus = document.getElementById('screening-plan-status');
  const screeningPlanNext = document.getElementById('screening-plan-next');
  const screeningPlanWeather = document.getElementById('screening-plan-weather');
  const screeningPlanDisasters = document.getElementById('screening-plan-disasters');
  const screeningPlanAdvice = document.getElementById('screening-plan-advice');
  const refreshScreeningOutlookButton = document.getElementById('refresh-screening-outlook');
  const saveScreeningPlanButton = document.getElementById('save-screening-plan');
  const screeningCalendarSubscribeButton = document.getElementById('screening-calendar-subscribe');
  const calendarSubscriptionDialog = document.getElementById('calendar-subscription-dialog');
  const createCalendarFeedButton = document.getElementById('create-calendar-feed');
  const calendarFeedUrlPanel = document.getElementById('calendar-feed-url-panel');
  const calendarFeedUrlInput = document.getElementById('calendar-feed-url');
  const copyCalendarFeedUrlButton = document.getElementById('copy-calendar-feed-url');
  const revokeCalendarFeedButton = document.getElementById('revoke-calendar-feed');
  const calendarSubscriptionStatus = document.getElementById('calendar-subscription-status');
  const screenerNumberForm = document.getElementById('screener-number-form');
  const screenerNumberInput = document.getElementById('screener-number-input');
  const screenerNumberStatus = document.getElementById('screener-number-status');
  const saveScreenerNumberButton = document.getElementById('save-screener-number');
  let activeStaffProfile = null;
  let loginMode = 'password';
  let otpSentFor = '';
  let responses = [];
  let responseBatch = null;
  const selectedNationalities = new Set();
  let currentPage = 1;
  let screenerNumberUserId = null;
  let activeUser = null;
  let savedScreeningPreferences = null;
  let screeningOutlookKey = '';
  let screeningOutlookRequest = 0;
  let screeningOutlookLoadedAt = 0;
  let screeningOutlookPending = false;
  let screeningPlanEditable = false;
  let screeningPlanRuleSequence = 0;
  const weekdayLabels = ['日', '一', '二', '三', '四', '五', '六'];
  const pageSize = 25;

  let screeningPlanPlaces = [];
  try {
    screeningPlanPlaces = JSON.parse(document.getElementById('admin-screening-place-data')?.textContent || '[]')
      .filter(place => Array.isArray(place.coordinates) && place.coordinates.length === 2
        && place.coordinates.every(coordinate => Number.isFinite(Number(coordinate))))
      .map(place => ({
        institutionId: place.institutionId || null,
        name: String(place.name || place.label || '').trim(),
        label: String(place.label || place.name || '').trim(),
        aliases: Array.isArray(place.aliases) ? place.aliases.map(alias => String(alias || '').trim()) : [],
        coordinates: place.coordinates.map(Number)
      }))
      .filter(place => place.label);
  } catch {
    screeningPlanPlaces = [];
  }
  const screeningPlanRuleStates = new WeakMap();
  const placeLabel = window.AdminPlaceSearch.label;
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
    ruleFields.id = `screening-plan-rule-fields-${++screeningPlanRuleSequence}`;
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
      return screeningPlanPlaces.filter(place => !query
        || [place.name, place.label, ...place.aliases].some(value =>
          value.toLocaleLowerCase().replace(/[\s、,，.-]/g, '').includes(query)));
    };
    const localOptions = () => showOptions(matchingLocalPlaces());
    const ensureMap = () => {
      if (!window.L) {
        placeStatus.textContent = 'Leaflet 地圖無法載入，仍可輸入地址後儲存。';
        placeStatus.hidden = false;
        return false;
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
    const moveMarker = (latitude, longitude) => {
      if (!ensureMap()) return;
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
        if (state.searchRequest === request) searchButton.disabled = !screeningPlanEditable;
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
      searchButton.disabled = !screeningPlanEditable;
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
        button.disabled = !screeningPlanEditable;
        ensureMap();
        chooseMapPoint(position.coords.latitude, position.coords.longitude);
      }, () => {
        button.disabled = !screeningPlanEditable;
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
      control.disabled = !screeningPlanEditable;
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
      row.querySelector('.screening-plan-rule-move-up').disabled = !screeningPlanEditable || index === 0;
      row.querySelector('.screening-plan-rule-move-down').disabled = !screeningPlanEditable
        || index === screeningPlanRulesContainer.children.length - 1;
    });
    addScreeningPlanRuleButton.disabled = !screeningPlanEditable || screeningPlanRulesContainer.children.length >= 16;
  }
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

    renderScreeningVolumeLegend();

    if (!window.questionnaireSupabase) {
      showStatus(loginStatus, '資料服務尚未設定，請聯絡系統管理員。', true);
      loginSubmitButton.disabled = true;
      return;
    }

    function updateLoginMode() {
      const usingOtp = loginMode === 'otp';
      const otpReady = usingOtp && otpSentFor !== '' && otpSentFor === loginEmailInput.value.trim();
      loginPasswordField.hidden = usingOtp;
      loginPasswordInput.required = !usingOtp;
      loginOtpField.hidden = !otpReady;
      loginOtpInput.required = otpReady;
      loginOtpResendButton.hidden = !otpReady;
      loginModeButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.adminLoginMode === loginMode)));
      loginSubmitLabel.textContent = loginMode === 'password' ? '登入後台' : otpReady ? '驗證並登入' : '寄送驗證碼';
    }

    loginModeButtons.forEach(button => button.addEventListener('click', () => {
      loginMode = button.dataset.adminLoginMode;
      loginStatus.hidden = true;
      updateLoginMode();
    }));
    loginEmailInput.addEventListener('input', () => {
      if (otpSentFor && otpSentFor !== loginEmailInput.value.trim()) {
        otpSentFor = '';
        loginOtpInput.value = '';
        updateLoginMode();
      }
    });

    async function sendLoginOtp() {
      const email = loginEmailInput.value.trim();
      if (!loginEmailInput.reportValidity()) return false;
      const { error } = await window.StaffAccess.requestEmailOtp(
        window.questionnaireSupabase,
        email,
        getAdminRedirectUrl()
      );
      if (error) {
        showStatus(loginStatus, window.StaffAccess.otpErrorMessage(error), true);
        return false;
      }
      otpSentFor = email;
      loginOtpInput.value = '';
      updateLoginMode();
      showStatus(loginStatus, `驗證碼已寄至 ${email}，請查看收件匣與垃圾郵件。`);
      return true;
    }
  loginOtpResendButton.addEventListener('click', async () => {
    loginOtpResendButton.disabled = true;
    try {
      await sendLoginOtp();
    } catch {
      showStatus(loginStatus, '目前無法寄送驗證碼，請稍後重試。', true);
    } finally {
      loginOtpResendButton.disabled = false;
    }
  });
  updateLoginMode();

  loginForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!loginForm.reportValidity()) return;
    const formData = new FormData(loginForm);
    const email = String(formData.get('email') || '').trim();
    setButtonBusy(loginSubmitButton, true, loginMode === 'otp' ? '驗證中' : '登入中');
    showStatus(loginStatus, loginMode === 'otp' ? '正在處理信箱驗證。' : '登入中，請稍候。');

    let error;
    if (loginMode === 'otp' && (!otpSentFor || otpSentFor !== email)) {
      try {
        await sendLoginOtp();
      } catch {
        showStatus(loginStatus, '目前無法寄送驗證碼，請稍後重試。', true);
      } finally {
        setButtonBusy(loginSubmitButton, false, loginMode === 'otp' ? '寄送驗證碼' : '登入後台');
        updateLoginMode();
      }
      return;
    }

    if (loginMode === 'otp') {
      ({ error } = await window.StaffAccess.verifyEmailOtp(window.questionnaireSupabase, email, loginOtpInput.value));
    } else {
      ({ error } = await window.questionnaireSupabase.auth.signInWithPassword({
        email,
        password: formData.get('password')
      }));
    }

    setButtonBusy(loginSubmitButton, false, loginMode === 'otp' ? '驗證並登入' : '登入後台');
    if (error) {
      showStatus(loginStatus, loginMode === 'otp'
        ? window.StaffAccess.otpErrorMessage(error, true)
        : '登入失敗，請確認帳號與密碼。', true);
      return;
    }

    loginPasswordInput.value = '';
    loginOtpInput.value = '';
    await loadSession();
  });

  document.getElementById('show-signup').addEventListener('click', () => showAuthForm(signupForm));
  // The button only opens the volunteer registration form; signing up
  // happens on that form's explicit submit, never silently with whatever
  // happens to be typed into the login fields.
  document.getElementById('show-volunteer-signup').addEventListener('click', () => {
    document.getElementById('volunteer-signup-email').value = loginEmailInput.value;
    showAuthForm(volunteerSignupForm);
    document.getElementById('volunteer-signup-email').focus();
  });
  volunteerSignupForm.addEventListener('submit', async event => {
    event.preventDefault();
    const formData = new FormData(volunteerSignupForm);
    const password = formData.get('password');
    if (password !== formData.get('password-confirm')) {
      showStatus(loginStatus, '兩次輸入的密碼不一致。', true);
      return;
    }
    const submitButton = volunteerSignupForm.querySelector('button[type="submit"]');
    setButtonBusy(submitButton, true, '註冊中');
    const { error } = await window.questionnaireSupabase.auth.signUp({
      email: String(formData.get('email') || '').trim(),
      password,
      options: { emailRedirectTo: getAdminRedirectUrl(), data: { account_kind: 'volunteer' } }
    });
    setButtonBusy(submitButton, false, '註冊志工帳號');
    if (error) {
      showStatus(loginStatus, '志工註冊失敗，請確認密碼至少 8 碼，或此信箱是否已註冊。', true);
      return;
    }
    volunteerSignupForm.reset();
    showAuthForm(loginForm);
    showStatus(loginStatus, '志工帳號已建立。請到信箱點確認連結後，再用同一組帳密登入。');
  });
  const searchParams = new URLSearchParams(window.location.search);
  const openSignupAfterLoad = searchParams.get('signup') === '1';
  if (openSignupAfterLoad) {
    searchParams.delete('signup');
    const cleanUrl = new URL(window.location.href);
    cleanUrl.search = searchParams.toString();
    window.history.replaceState(null, '', cleanUrl);
  }
  document.getElementById('show-password-reset').addEventListener('click', () => {
    document.getElementById('reset-email').value = document.getElementById('admin-email').value;
    showAuthForm(passwordResetForm);
  });
  document.querySelectorAll('[data-back-to-login]').forEach(button => {
    button.addEventListener('click', () => showAuthForm(loginForm));
  });
  backFromPasswordUpdateButton.addEventListener('click', async () => {
    await window.questionnaireSupabase.auth.signOut();
    showAuthForm(loginForm);
  });

  signupForm.addEventListener('submit', async event => {
    event.preventDefault();
    const formData = new FormData(signupForm);
    const password = formData.get('password');
    if (password !== formData.get('password-confirm')) {
      showStatus(loginStatus, '兩次輸入的密碼不一致。', true);
      return;
    }

    const submitButton = signupForm.querySelector('button[type="submit"]');
    setButtonBusy(submitButton, true, '送出中');
    const { data, error } = await window.questionnaireSupabase.auth.signUp({
      email: formData.get('email'),
      password,
      options: {
        emailRedirectTo: getAdminRedirectUrl(),
        data: {
          nickname: formData.get('nickname'),
          full_name: formData.get('full_name'),
          phone: formData.get('phone'),
          privacy_consent: true,
          privacy_notice_version: STAFF_PRIVACY_NOTICE_VERSION
        }
      }
    });
    setButtonBusy(submitButton, false, '送出帳號申請');
    if (error) {
      showStatus(loginStatus, window.StaffAccess.signupErrorMessage(error), true);
      return;
    }

    signupForm.reset();
    if (data.session) {
      await loadSession();
    } else {
      showAuthForm(loginForm);
      showStatus(loginStatus, '申請已送出。請依電子郵件完成驗證，並等待管理員核准。');
    }
  });

  passwordResetForm.addEventListener('submit', async event => {
    event.preventDefault();
    const submitButton = passwordResetForm.querySelector('button[type="submit"]');
    setButtonBusy(submitButton, true, '寄送中');
    const { error } = await window.questionnaireSupabase.auth.resetPasswordForEmail(
      new FormData(passwordResetForm).get('email'),
      { redirectTo: getAdminRedirectUrl() }
    );
    setButtonBusy(submitButton, false, '寄送重設連結');
    if (error) {
      showStatus(loginStatus, '目前無法寄送重設連結，請稍後再試或聯絡管理員。', true);
      return;
    }

    showStatus(loginStatus, '若此電子郵件已註冊，你將收到密碼重設連結。請檢查收件匣與垃圾郵件。');
  });

  passwordUpdateForm.addEventListener('submit', async event => {
    event.preventDefault();
    const formData = new FormData(passwordUpdateForm);
    const password = formData.get('password');
    if (password !== formData.get('password-confirm')) {
      showStatus(loginStatus, '兩次輸入的密碼不一致。', true);
      return;
    }

    const submitButton = passwordUpdateForm.querySelector('button[type="submit"]');
    setButtonBusy(submitButton, true, '更新中');
    const { error } = await window.questionnaireSupabase.auth.updateUser({ password });
    setButtonBusy(submitButton, false, '更新密碼');
    if (error) {
      showStatus(loginStatus, '密碼更新失敗，請重新開啟重設連結後再試。', true);
      return;
    }

    passwordUpdateForm.reset();
    const cleanUrl = new URL(window.location.href);
    cleanUrl.hash = '';
    cleanUrl.searchParams.delete('type');
    window.history.replaceState(null, '', cleanUrl);
    await loadSession();
    if (!dashboard.hidden) {
      showStatus(dashboardStatus, '密碼已更新。');
    }
  });

  signOutButton.addEventListener('click', async () => {
    await window.questionnaireSupabase.auth.signOut();
    showLogin();
  });

  acceptStaffPrivacyButton.addEventListener('click', async () => {
    acceptStaffPrivacyButton.disabled = true;
    const { error } = await window.questionnaireSupabase.rpc('accept_staff_privacy_notice', {
      notice_version: STAFF_PRIVACY_NOTICE_VERSION
    });
    acceptStaffPrivacyButton.disabled = false;
    if (error) {
      staffGateMessage.textContent = '同意紀錄無法儲存，請稍後重試或聯絡管理員。';
      return;
    }
    await loadSession();
  });
  document.addEventListener('staff-profile-refresh', loadSession);

  refreshButton.addEventListener('click', loadResponses);
  exportButton.addEventListener('click', exportResponses);
  adminTabs.forEach(tab => {
    tab.addEventListener('click', () => selectAdminTab(tab));
    tab.addEventListener('keydown', event => {
      // Live DOM order: admin-nav.js reorders tabs across breakpoints.
      const availableTabs = [...document.querySelectorAll('.admin-tab')]
        .filter(item => !item.hidden && !item.disabled);
      const currentIndex = availableTabs.indexOf(tab);
      let nextIndex;

      if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % availableTabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + availableTabs.length) % availableTabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = availableTabs.length - 1;
      else return;

      event.preventDefault();
      const nextTab = availableTabs[nextIndex];
      selectAdminTab(nextTab);
      nextTab.focus();
    });
  });
  window.addEventListener('hashchange', () => {
    // Old panel id/hash deep links land on the merged entry's subtab.
    if (!dashboard.hidden) window.AdminStructure?.openHash(window.location.hash);
  });
  document.addEventListener('admin-subtab-selected', event => {
    if (event.detail?.group === 'volunteer' && event.detail.sub === 'my-volunteer'
      && !document.getElementById('admin-panel-volunteer').hidden) startMyVolunteer();
  });
  previousPageButton.addEventListener('click', () => changePage(-1));
  nextPageButton.addEventListener('click', () => changePage(1));
  function updateRecordsFilters() {
    currentPage = 1;
    renderResponses();
  }
  searchInput.addEventListener('input', updateRecordsFilters);
  recordsColumnFilters.forEach(input => input.addEventListener('input', updateRecordsFilters));
  [recordsDateStart, recordsDateEnd].forEach(input => input.addEventListener('change', updateRecordsFilters));
  document.getElementById('reset-records-date').addEventListener('click', () => {
    resetRecordsDateRange();
    updateRecordsFilters();
  });
  document.querySelector('.records-date-link').addEventListener('click', event => {
    event.preventDefault();
    document.getElementById('filter-more').open = true;
    recordsDateStart.focus();
  });
  nationalitySearch.addEventListener('input', filterNationalityOptions);
  nationalityOptions.addEventListener('change', event => {
    const checkbox = event.target;
    if (!checkbox.matches('input[data-nationality-option]')) return;
    if (checkbox.checked) selectedNationalities.add(checkbox.value);
    else selectedNationalities.delete(checkbox.value);
    renderSelectedNationalities();
    currentPage = 1;
    renderResponses();
  });
  selectedNationalityContainer.addEventListener('click', event => {
    const removeButton = event.target.closest('[data-remove-nationality]');
    if (!removeButton) return;
    selectedNationalities.delete(removeButton.dataset.removeNationality);
    const checkbox = [...nationalityOptions.querySelectorAll('input[data-nationality-option]')]
      .find(option => option.value === removeButton.dataset.removeNationality);
    if (checkbox) checkbox.checked = false;
    renderSelectedNationalities();
    currentPage = 1;
    renderResponses();
  });
  consultationFilter.addEventListener('change', () => { currentPage = 1; loadResponses(); });
  statusFilter?.addEventListener('change', () => { currentPage = 1; renderResponses(); });
  uploadFilter?.addEventListener('change', () => { currentPage = 1; renderResponses(); });
  recordsQuickFilters.forEach(button => button.addEventListener('click', () => {
    applyRecordsQuickFilter(button.dataset.recordsQuickFilter);
    currentPage = 1;
    renderResponses();
  }));
  selectAllResponses?.addEventListener('change', () => {
    getFilteredResponses().forEach(response => {
      if (selectAllResponses.checked) selectedResponseIds.add(response.id);
      else selectedResponseIds.delete(response.id);
    });
    renderResponses();
  });
  initializeCdcExport();
  responseBatch = window.AdminResponseBatch?.init({
    format: window.AdminResponseFormat,
    showStatus,
    statusElement: dashboardStatus,
    getSelectedResponses: () => responses.filter(response => selectedResponseIds.has(response.id)),
    onImported: () => loadResponses(),
    onDeleted: ids => {
      const removed = new Set(ids);
      responses = responses.filter(response => !removed.has(response.id));
      ids.forEach(id => selectedResponseIds.delete(id));
      renderNationalityOptions();
      renderResponses();
    }
  });
  initializeInstitutionSettings();
  initializeBureauSettings();
  initializeExternalLinkSettings();
  mapModeControls.forEach(control => control.addEventListener('change', () => { currentPage = 1; renderResponses(); }));
  [screeningRangeStart, screeningRangeEnd].forEach(input => {
    input.addEventListener('change', updateRecordsFilters);
  });
  resetScreeningRangeButton.addEventListener('click', () => {
    resetScreeningDateRange();
    updateRecordsFilters();
  });
  taskFilter?.addEventListener('change', () => { currentPage = 1; renderResponses(); });
  document.getElementById('place-filter-clear')?.addEventListener('click', () => selectMapPlace(null));
  closeDialogButton.addEventListener('click', requestCloseDialog);
  responsePrevButton.addEventListener('click', () => navigateResponse(-1));
  responseNextButton.addEventListener('click', () => navigateResponse(1));
  // Native confirm stays for dirty-close guards: they must answer
  // synchronously to stop the dialog closing (issue #65 phase 3).
  dialog.addEventListener('cancel', event => {
    if (isDialogDirty() && !window.confirm('尚有未儲存的修改，確定要關閉？')) event.preventDefault();
  });
  // On document so shortcuts still work after navigating disables the focused button.
  document.addEventListener('keydown', event => {
    if (!dialog.open || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="tablist"]')) return;
    if (event.target !== document.body && !dialog.contains(event.target)) return;
    event.preventDefault();
    navigateResponse(event.key === 'ArrowLeft' ? -1 : 1);
  });
  initializeMapToggle();
  initializeActiveFilters();
  accountProfileForm.addEventListener('submit', saveAccountProfile);
  screeningPlanForm.addEventListener('submit', saveScreeningPlan);
  screeningCalendarSubscribeButton?.addEventListener('click', openCalendarSubscriptionDialog);
  document.addEventListener('open-screening-calendar-subscription', openCalendarSubscriptionDialog);
  createCalendarFeedButton?.addEventListener('click', createCalendarFeed);
  copyCalendarFeedUrlButton?.addEventListener('click', copyCalendarFeedUrl);
  revokeCalendarFeedButton?.addEventListener('click', revokeCalendarFeed);
  screeningPlanInfoButton.addEventListener('click', () => screeningPlanInfoDialog.showModal());
  screeningPlanInfoDialog.querySelectorAll('[data-close-screening-plan-info]').forEach(button => {
    button.addEventListener('click', () => screeningPlanInfoDialog.close());
  });
  screeningPlanInfoDialog.addEventListener('click', event => {
    if (event.target === screeningPlanInfoDialog) screeningPlanInfoDialog.close();
  });
  refreshScreeningOutlookButton.addEventListener('click', () => refreshScreeningPlanOutlook(true));
  screenerNumberForm.addEventListener('submit', saveScreenerNumber);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) requestCloseDialog();
  });

  const setPaymentOrderLookupAccess = initializePaymentOrderLookup();
  let volunteerIdentity;
  function clearVolunteerPortals() {
    ['my-volunteer', 'volunteer-portal'].forEach(id => {
      const box = document.getElementById(id);
      if (!box) return;
      if (window.VolunteerPortal?.invalidate) window.VolunteerPortal.invalidate(box);
      else box.replaceChildren();
    });
  }
  window.questionnaireSupabase.auth.onAuthStateChange((event, session) => {
    const identity = session?.user?.id || null;
    if (event === 'SIGNED_OUT' || (volunteerIdentity !== undefined && identity !== volunteerIdentity)) clearVolunteerPortals();
    volunteerIdentity = identity;
    if (event === 'SIGNED_OUT') {
      responseDetails.querySelector(':scope > .payment-reconciliation')?.remove();
      responseDetails.querySelectorAll(':scope > .response-stock-link, :scope > .response-document-link')
        .forEach(panel => panel.remove());
      setPaymentOrderLookupAccess(false);
    }
    if (event === 'PASSWORD_RECOVERY') {
      showAuthForm(passwordUpdateForm);
      backFromPasswordUpdateButton.hidden = false;
    }
  });

  loadSession();

  function selectAdminTab(selectedTab) {
    if (selectedTab.hidden || selectedTab.disabled) return;

    adminTabs.forEach(tab => {
      const isSelected = tab === selectedTab;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.tabIndex = isSelected ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !isSelected;
    });
    if (selectedTab.id === 'admin-tab-questionnaire') {
      window.requestAnimationFrame(() => screeningMap?.invalidateSize());
    }

    if (selectedTab.id === 'admin-tab-settings') {
      refreshScreeningPlanOutlook();
      window.AdminStructure?.syncSettingsSubtabs();
    }
    if (selectedTab.id === 'admin-tab-volunteer'
      && window.AdminStructure?.selectedSub('volunteer') === 'my-volunteer') startMyVolunteer();
  }

  function startMyVolunteer() {
    const box = document.getElementById('my-volunteer');
    if (window.VolunteerPortal && !box.hasChildNodes()) window.VolunteerPortal.start(box);
  }

  // Deep link (incl. legacy #cash-ledger and old panel ids) resolved
  // to a merged entry; null when unknown or not permitted.
  function deepLinkTab() {
    const location = window.AdminStructure?.resolveHash(window.location.hash);
    if (!location) return null;
    const tab = adminTabs.find(item => item.id === location.tab && !item.hidden && !item.disabled);
    if (!tab) return null;
    if (location.sub) {
      const subId = location.group === 'settings'
        ? `admin-subtab-settings-${location.sub}` : `admin-subtab-${location.sub}`;
      const sub = document.getElementById(subId);
      if (!sub || sub.hidden || sub.disabled) return null;
    }
    return { tab, location };
  }

  async function loadSession() {
    if (isPasswordRecovery()) {
      showAuthForm(passwordUpdateForm);
      backFromPasswordUpdateButton.hidden = false;
      return;
    }
    const { data } = await window.questionnaireSupabase.auth.getSession();
    if (!data.session) {
      document.dispatchEvent(new CustomEvent('staff-profile-ready', { detail: null }));
      showLogin();
      if (openSignupAfterLoad) showAuthForm(signupForm);
      return;
    }

    const { data: profile, error } = await SiteData.profiles.fetchOwn(data.session.user.id, SiteData.profiles.columns.session);

    if (!error && !profile && data.session.user.user_metadata?.account_kind === 'volunteer' && window.VolunteerPortal) {
      document.dispatchEvent(new CustomEvent('staff-profile-ready', { detail: null }));
      showLogin();
      loginPanel.hidden = true;
      document.getElementById('volunteer-home').hidden = false;
      window.VolunteerPortal.start(document.getElementById('volunteer-portal'));
      return;
    }
    if (error || !profile) {
      document.dispatchEvent(new CustomEvent('staff-profile-ready', { detail: null }));
      await window.questionnaireSupabase.auth.signOut();
      showLogin();
      showStatus(loginStatus, '無法確認工作人員申請資料，請聯絡管理員。', true);
      return;
    }

    showDashboard(data.session, profile);
    document.dispatchEvent(new CustomEvent('staff-profile-ready', { detail: profile }));
    if (profile.approval_status !== 'approved' || !profile.privacy_consent_at) return;
    await loadScreenerNumber(data.session);
    if (window.StaffAccess.canAccess(profile, 'questionnaire.read')) {
      await loadScreeningInstitutions();
      await loadLocalBureaus();
      await loadExternalLinks();
      await loadResponses();
    }
  }

  function showAuthForm(activeForm) {
    authForms.forEach(form => { form.hidden = form !== activeForm; });
    document.getElementById('show-signup').hidden = activeForm !== loginForm;
    document.getElementById('show-volunteer-signup').hidden = activeForm !== loginForm;
    document.getElementById('show-password-reset').hidden = activeForm !== loginForm;
    // Keep the status message next to the active form's buttons instead of
    // stranded below every (hidden) form.
    activeForm.append(loginStatus);
    backFromPasswordUpdateButton.hidden = activeForm !== passwordUpdateForm;
    loginStatus.hidden = true;
    loginStatus.textContent = '';
  }

  function getAdminRedirectUrl() {
    return `${window.location.origin}${window.location.pathname}`;
  }

  function isPasswordRecovery() {
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const searchParams = new URLSearchParams(window.location.search);
    return hashParams.get('type') === 'recovery' || searchParams.get('type') === 'recovery';
  }

  function showDashboard(session, profile) {
    const canReconcile = canReconcilePayments(profile);
    const accountChanged = dashboard.hidden || activeUser?.id !== session.user.id;
    if (accountChanged) clearVolunteerPortals();
    if (accountChanged || !canReconcile) {
      responseDetails.querySelector(':scope > .payment-reconciliation')?.remove();
      responseDetails.querySelector(':scope > .response-document-link')?.remove();
    }
    if (accountChanged || !window.StaffAccess.canAccess(profile, 'questionnaire.read')
      || !window.StaffAccess.canAccess(profile, 'questionnaire.consultation')) {
      responseDetails.querySelector(':scope > .response-stock-link')?.remove();
    }
    const canReadAccounting = window.StaffAccess.canAccess(profile, 'accounting.read');
    setPaymentOrderLookupAccess(canReadAccounting, accountChanged);
    activeStaffProfile = profile;
    loginPanel.hidden = true;
    dashboard.hidden = false;
    signOutButton.hidden = false;
    openQuestionnaireButton.hidden = false;
    activeUser = session.user;
    loadRecordsColumns();
    const pendingEmail = activeUser.new_email || '';
    accountNicknameInput.value = profile.nickname || activeUser.user_metadata?.nickname || '';
    accountEmailInput.value = pendingEmail || activeUser.email || '';
    accountFullNameInput.value = profile.full_name || '';
    accountPhoneInput.value = profile.phone || '';
    accountNicknameInput.disabled = false;
    accountFullNameInput.disabled = false;
    accountPhoneInput.disabled = false;
    accountEmailInput.disabled = false;
    saveAccountProfileButton.disabled = false;
    accountEmailLabel.textContent = activeUser.email
      ? `目前登入：${activeUser.email}${pendingEmail ? `（待確認：${pendingEmail}）` : ''}`
      : '已登入管理員';
    accountProfileStatus.hidden = true;
    loadScreeningPlan(activeUser, profile.approval_status === 'approved' && Boolean(profile.privacy_consent_at));

    const hasConsent = Boolean(profile.privacy_consent_at);
    const isApproved = profile.approval_status === 'approved';
    const canRead = isApproved && hasConsent && window.StaffAccess.canAccess(profile, 'questionnaire.read');
    const canEditResponses = canRead && window.StaffAccess.canAccess(profile, 'questionnaire.consultation');
    responseBatch?.setEnabled(canEditResponses);
    const canManageContent = isApproved && hasConsent && window.StaffAccess.canAccess(profile, 'site_content.manage');
    const canManageStaff = isApproved && hasConsent && window.StaffAccess.canAccess(profile, 'staff.manage');
    const canReceiveCash = isApproved && hasConsent && ['administrator', 'screener'].includes(profile.account_role);
    // Permission expressions unchanged; finance/volunteer results now
    // hide subtabs, and the merged entry hides when all subtabs do.
    const subAccess = new Map([
      ['admin-subtab-payments', canReceiveCash || canReadAccounting],
      ['admin-subtab-pos', canReceiveCash],
      ['admin-subtab-volunteers', isApproved && hasConsent],
      ['admin-subtab-my-volunteer', isApproved && hasConsent && Boolean(window.VolunteerPortal)],
      ['admin-subtab-reconciliation', isApproved && hasConsent && (profile.account_role === 'administrator' || window.StaffAccess.canAccess(profile, 'inventory.manage'))],
      ['admin-subtab-center', isApproved && hasConsent && (profile.account_role === 'administrator' || window.StaffAccess.canAccess(profile, 'inventory.manage') || window.StaffAccess.canAccess(profile, 'site_content.manage'))]
    ]);
    subAccess.forEach((allowed, id) => {
      const button = document.getElementById(id);
      if (button) button.hidden = !allowed;
    });
    const access = new Map([
      ['admin-tab-questionnaire', canRead],
      ['admin-tab-content', canManageContent],
      ['admin-tab-inventory', window.StaffAccess.canAccess(profile, 'inventory.manage')],
      ['admin-tab-attendance', canManageContent],
      ['admin-tab-settings', isApproved && hasConsent]
    ]);
    adminTabs.forEach(tab => { tab.hidden = !access.get(tab.id); });
    window.AdminStructure?.syncGroupVisibility();

    acceptStaffPrivacyButton.hidden = hasConsent;
    staffAccessGate.hidden = isApproved && hasConsent;
    if (!hasConsent) {
      staffGateTitle.textContent = '請先閱讀員工帳號個資告知';
      staffGateMessage.textContent = '同意後才能繼續使用工作人員帳號。';
    } else if (!isApproved) {
      const statusMessage = {
        pending: '帳號申請尚待管理員審核。核准前無法使用後台功能。',
        rejected: '帳號申請未獲核准。如需了解原因，請聯絡系統管理員。',
        suspended: '此帳號目前已停用。如需協助，請聯絡系統管理員。'
      };
      staffGateTitle.textContent = '工作人員帳號狀態';
      staffGateMessage.textContent = statusMessage[profile.approval_status] || '此帳號目前無法使用後台。';
    }

    if (!isApproved || !hasConsent) {
      clearVolunteerPortals();
      adminTabs.forEach(tab => {
        const panel = document.getElementById(tab.getAttribute('aria-controls'));
        if (panel) panel.hidden = true;
      });
      return;
    }

    const deepLink = accountChanged ? deepLinkTab() : null;
    const selected = deepLink?.tab
      || (!accountChanged && adminTabs.find(tab => !tab.hidden && tab.getAttribute('aria-selected') === 'true'))
      || adminTabs.find(tab => !tab.hidden && tab.id === 'admin-tab-questionnaire')
      || adminTabs.find(tab => !tab.hidden);
    if (selected) selectAdminTab(selected);
    if (deepLink) window.AdminStructure?.openLocation(deepLink.location);
    if (!canRead) showStatus(dashboardStatus, canManageStaff ? '你可以從「設定」管理工作人員帳號與權限。'
      : canReadAccounting ? '你可以從「財務總務」的「現金與付款紀錄」查看現金日結及查證 LINE Pay 訂單。'
      : canReceiveCash ? '你可以從「財務總務」的「現金與付款紀錄」登記現金。' : '帳號已核准，請聯絡管理員設定後台權限。');
  }

  async function saveAccountProfile(event) {
    event.preventDefault();
    if (!activeUser) return;

    const nickname = accountNicknameInput.value.trim();
    const email = accountEmailInput.value.trim();
    const fullName = accountFullNameInput.value.trim();
    const phone = accountPhoneInput.value.trim();
    accountNicknameInput.value = nickname;
    accountFullNameInput.value = fullName;
    accountPhoneInput.value = phone;
    accountEmailInput.value = email;
    if (!accountEmailInput.reportValidity()) return;

    const currentNickname = activeStaffProfile.nickname || activeUser.user_metadata?.nickname || '';
    const currentEmail = activeUser.new_email || activeUser.email || '';
    const nicknameChanged = nickname !== currentNickname;
    const emailChanged = email !== currentEmail;
    const fullNameChanged = fullName !== (activeStaffProfile.full_name || '');
    const phoneChanged = phone !== (activeStaffProfile.phone || '');
    const updates = {};
    if (nicknameChanged) updates.data = { nickname };
    if (emailChanged) updates.email = email;
    if (!Object.keys(updates).length && !fullNameChanged && !phoneChanged) {
      showStatus(accountProfileStatus, '帳號資料沒有變更。');
      return;
    }

    setButtonBusy(saveAccountProfileButton, true, '儲存中');
    if (Object.keys(updates).length) {
      const { data, error } = await window.questionnaireSupabase.auth.updateUser(updates, {
        emailRedirectTo: getAdminRedirectUrl()
      });
      if (error) {
        setButtonBusy(saveAccountProfileButton, false, '儲存帳號資料');
        showStatus(accountProfileStatus, '帳號資料更新失敗，請確認信箱格式或稍後再試。', true);
        return;
      }
      activeUser = data.user || activeUser;
    }
    if (updates.data) {
      activeUser.user_metadata = { ...activeUser.user_metadata, nickname };
    }
    if (emailChanged && !activeUser.new_email) {
      activeUser.new_email = email;
    }
    if (nicknameChanged || fullNameChanged || phoneChanged) {
      const patch = {};
      if (nicknameChanged) patch.nickname = nickname;
      if (fullNameChanged) patch.full_name = fullName || null;
      if (phoneChanged) patch.phone = phone || null;
      const { data: profileData, error: profileError } = await SiteData.profiles.update(activeUser.id, patch, 'nickname, full_name, phone');
      if (profileError || !profileData) {
        setButtonBusy(saveAccountProfileButton, false, '儲存帳號資料');
        showStatus(accountProfileStatus, '登入資料已更新，但個人資料同步失敗，請重新整理後再試。', true);
        return;
      }
      activeStaffProfile = { ...activeStaffProfile, ...profileData };
      if (nicknameChanged) publishScreeningPlanToCalendar(activeUser);
    }
    setButtonBusy(saveAccountProfileButton, false, '儲存帳號資料');
    accountNicknameInput.value = activeUser.user_metadata?.nickname || nickname;
    accountEmailInput.value = activeUser.new_email || activeUser.email || email;
    accountEmailLabel.textContent = activeUser.email
      ? `目前登入：${activeUser.email}${activeUser.new_email ? `（待確認：${activeUser.new_email}）` : ''}`
      : '已登入管理員';
    showStatus(accountProfileStatus, emailChanged
      ? `${nicknameChanged || fullNameChanged || phoneChanged ? '個人資料已更新。' : ''}信箱變更已送出，請依確認信完成驗證後生效。`
      : '個人資料已更新。');
  }

  function setScreeningPlanDisabled(disabled) {
    screeningPlanEditable = !disabled;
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
    savedScreeningPreferences = { version: 2, rules };
    screeningPlanEditable = canEdit;
    if (screeningCalendarSubscribeButton) screeningCalendarSubscribeButton.disabled = !canEdit;
    if (Array.isArray(stored.rules) || rules.length) rules.forEach(rule => createScreeningPlanRule(rule));
    else createScreeningPlanRule();
    setScreeningPlanDisabled(!canEdit);
    screeningPlanOutlookKey = '';
    renderNextScreeningSlot(savedScreeningPreferences);
    publishScreeningPlanToCalendar(user);
  }

  let calendarFeedActive = false;

  async function openCalendarSubscriptionDialog() {
    if (!activeUser || !calendarSubscriptionDialog) return;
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
    if (!activeUser) return;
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
    if (!activeUser || !screeningPlanForm.reportValidity()) return;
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
      activeUser = data.user || activeUser;
      activeUser.user_metadata = {
        ...activeUser.user_metadata,
        screening_preferences: preferences
      };
      savedScreeningPreferences = preferences;
      screeningOutlookKey = '';
      renderNextScreeningSlot(preferences);
      publishScreeningPlanToCalendar(activeUser);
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
    const savedPlace = screeningPlanPlaces.find(place => place.label === query || place.name === query);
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

  function publishScreeningPlanToCalendar(user = activeUser) {
    const slot = screeningPlanEditable ? getNextScreeningSlot(savedScreeningPreferences) : null;
    const nickname = String(activeStaffProfile?.nickname || user?.user_metadata?.nickname || '').trim();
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
    const slot = getNextScreeningSlot(savedScreeningPreferences);
    if (!slot) {
      screeningOutlookKey = '';
      renderScreeningWeather({ available: false, message: '尚未設定有效排程' });
      screeningPlanDisasters.textContent = '設定排程後顯示';
      screeningPlanAdvice.hidden = true;
      return;
    }
    const requestKey = `${slot.dateKey}|${slot.place.coordinates.join(',')}|${slot.startTime}|${slot.endTime}`;
    if (!force && requestKey === screeningOutlookKey
      && (screeningOutlookPending || Date.now() - screeningOutlookLoadedAt < 600000)) return;
    screeningOutlookKey = requestKey;
    const requestId = ++screeningOutlookRequest;
    screeningOutlookPending = true;
    refreshScreeningOutlookButton.disabled = true;
    renderScreeningWeather({ available: false, message: '查詢中…' });
    screeningPlanDisasters.textContent = '查詢中…';
    screeningPlanAdvice.hidden = true;

    const [weather, disasters] = await Promise.all([
      loadScreeningWeather(slot),
      loadNearbyDisasters(slot.place.coordinates)
    ]);
    if (requestId !== screeningOutlookRequest) return;
    screeningOutlookPending = false;
    screeningOutlookLoadedAt = Date.now();
    refreshScreeningOutlookButton.disabled = !screeningPlanEditable;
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
    screenerNumberUserId = session.user.id;
    screenerNumberInput.value = '';
    screenerNumberInput.disabled = true;
    saveScreenerNumberButton.disabled = true;
    showStatus(screenerNumberStatus, '正在讀取帳號綁定資料。');

    const { data, error } = await SiteData.profiles.fetchOwn(screenerNumberUserId, SiteData.profiles.columns.screenerNumber);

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
    if (!screenerNumberInput.reportValidity() || !screenerNumberUserId) return;

    setButtonBusy(saveScreenerNumberButton, true, '儲存中');
    const { data, error } = await SiteData.profiles.update(screenerNumberUserId, { screener_number: screenerNumber }, 'screener_number');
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

  function showLogin() {
    clearVolunteerPortals();
    activeStaffProfile = null;
    responseDetails.querySelector(':scope > .payment-reconciliation')?.remove();
    setPaymentOrderLookupAccess(false);
    responseBatch?.setEnabled(false);
    screeningPlanEditable = false;
    document.dispatchEvent(new CustomEvent('screening-plan-calendar-change', { detail: null }));
    loginPanel.hidden = false;
    document.getElementById('volunteer-home').hidden = true;
    dashboard.hidden = true;
    signOutButton.hidden = true;
    openQuestionnaireButton.hidden = true;
    screenerNumberUserId = null;
    activeUser = null;
    accountNicknameInput.value = '';
    accountEmailInput.value = '';
    accountNicknameInput.disabled = true;
    accountEmailInput.disabled = true;
    saveAccountProfileButton.disabled = true;
    accountEmailLabel.textContent = '';
    accountProfileStatus.hidden = true;
    screenerNumberInput.value = '';
    screenerNumberInput.disabled = true;
    saveScreenerNumberButton.disabled = true;
    screenerNumberStatus.hidden = true;
    loginForm.reset();
    showAuthForm(loginForm);
  }

  async function loadResponses() {
    showStatus(dashboardStatus, '資料載入中。');
    const isPendingView = consultationFilter.value === 'pending';
    let loadedResponses = [];

    if (isPendingView) {
      const batchSize = 200;
      for (let offset = 0; ; offset += batchSize) {
        const { data, error } = await SiteData.responses.listPendingPage(offset, batchSize);

        if (error) {
          showStatus(dashboardStatus, '無法載入資料，請確認資料庫已更新且帳號具管理權限。', true);
          return;
        }

        loadedResponses.push(...(data || []));
        if ((data || []).length < batchSize) break;
      }
    } else {
      const { data, error } = await SiteData.responses.listRecent(consultationFilter.value);

      if (error) {
        showStatus(dashboardStatus, '無法載入資料，請確認資料庫已更新且帳號具管理權限。', true);
        return;
      }
      loadedResponses = data || [];
    }

    responses = loadedResponses;
    renderNationalityOptions();
    initializeScreeningDateRange(responses);
    currentPage = 1;
    renderResponses();
    showStatus(dashboardStatus, `已載入 ${responses.length} 筆資料。`);
  }

  const RECORDS_COLUMNS = { code: 3, status: 4, screener: 5, place: 6, nationality: 7 };
  const recordsColumnKey = () => `admin-records-columns:${activeUser?.id || ''}`;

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

  document.querySelectorAll('[data-records-column]').forEach(box => box.addEventListener('change', () => {
    const hidden = [...document.querySelectorAll('[data-records-column]')].filter(item => !item.checked).map(item => item.dataset.recordsColumn);
    applyRecordsColumns(hidden);
    try { localStorage.setItem(recordsColumnKey(), JSON.stringify(hidden)); } catch { /* storage unavailable */ }
  }));

  function renderResponses() {
    const recordsRange = getRecordsDateRange();
    recordsDateError.hidden = !recordsRange.invalid;
    [recordsDateStart, recordsDateEnd].forEach(input => {
      if (recordsRange.invalid) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    });
    const filtered = getFilteredResponses({ recordsRange });
    renderRecordsQuickFilters(recordsRange);
    renderScreeningAnalytics(filtered, getFilteredResponses({ forMap: true }));
    renderTaskFilterOptions();
    renderPlaceFilterChip();
    renderActiveFilters();

    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    currentPage = Math.min(currentPage, totalPages);
    const visibleResponses = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);

    pageStatus.textContent = `第 ${currentPage} / ${totalPages} 頁`;
    previousPageButton.disabled = currentPage <= 1;
    nextPageButton.disabled = currentPage >= totalPages;

    responseBody.replaceChildren();
    emptyState.hidden = recordsRange.invalid || filtered.length !== 0;
    visibleResponses.forEach(response => {
      const data = response.response_data || {};
      const nationalities = getResponseNationalities(response).map(formatNationalityLabel);
      const consultationCodes = getConsultationCode(response).split(',').map(code => code.trim()).filter(Boolean);
      const consultationCode = consultationCodes.join('、');
      const row = document.createElement('tr');
      row.tabIndex = 0;
      const uploadState = CdcUploadModel.getUploadState(response);
      row.setAttribute('aria-label', `${formatDate(response.created_at)}，${CdcUploadModel.stateLabel(uploadState, localBureaus)}，${consultationCode ? `諮詢代碼 ${consultationCode}` : '諮詢待處理'}。雙擊或按 Enter 查看詳細資料。`);
      row.classList.add(consultationCode ? 'is-consultation-complete' : 'is-consultation-pending');
      const consultationCodeCell = consultationCode
        ? `<span class="consultation-code-badge is-complete">${escapeHtml(consultationCode)}</span>`
        : '<span class="consultation-code-badge is-pending">待處理</span>';
      row.innerHTML = `
        <td class="admin-select-cell"><label class="admin-check-label"><input type="checkbox" data-select-response aria-label="選取 ${escapeHtml(formatDate(response.created_at))} 的資料"${selectedResponseIds.has(response.id) ? ' checked' : ''}></label></td>
        <td>${escapeHtml(formatDate(response.created_at))}
          <button type="button" class="admin-button secondary records-details" aria-label="查看詳情：${escapeHtml(formatDate(response.created_at))}">查看詳情</button>
        </td>
        <td class="records-wide-column">${consultationCodeCell}</td>
        <td>${renderUploadStatusCell(response, uploadState)}${renderTaskChips(response)}</td>
        <td class="records-wide-column">${escapeHtml(data.screener || '未填寫')}</td>
        <td><span class="records-place" title="${escapeHtml(data.screening_place || '')}">${escapeHtml(placeDisplayName(response) || '未填寫')}</span></td>
        <td class="records-wide-column">${escapeHtml(nationalities.join('、') || '未填寫')}</td>
      `;
      let lastPointerType = '';
      const openDetails = () => {
        if (!dialog.open) showResponse(response);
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
    responseBatch?.refresh();
    cdcExportButton?.setAttribute('title', selectedResponseIds.size ? `產生串接上傳檔（已選 ${selectedResponseIds.size} 筆）` : '產生串接上傳檔');
  }

  function renderUploadStatusCell(response, state) {
    const badge = `<span class="response-status-badge is-${state.key}">${escapeHtml(CdcUploadModel.stateLabel(state, localBureaus))}</span>`;
    const entries = CdcUploadModel.getCodeEntries(response);
    if (!entries.length) return badge;
    const details = entries.map(entry => `<span class="upload-code-entry ${entry.uploaded_at ? 'is-uploaded' : 'is-pending'}" title="${entry.uploaded_at ? `已於 ${escapeHtml(formatDate(entry.uploaded_at))} 上傳` : '尚未上傳'}">${escapeHtml(entry.code)}→${escapeHtml(CdcUploadModel.unitLabel(entry, localBureaus))}${entry.uploaded_at ? ' ✓' : ''}</span>`).join('');
    return `${badge}<div class="upload-code-list records-wide-column">${details}</div>`;
  }

  function getResponseTasks(response) {
    return ExternalTasksModel.getTasks(response, externalLinks, item => {
      const place = findScreeningPlace(item);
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
      ...externalLinks.map(link => new Option(`未完成：${link.label}`, `link:${link.id}`))
    );
    taskFilter.value = [...taskFilter.options].some(option => option.value === current) ? current : 'all';
  }

  function renderTaskChips(response) {
    const tasks = getResponseTasks(response);
    if (!tasks.length) return '';
    return `<div class="task-chip-list">${tasks.filter(task => !task.locked).map(task => `<span class="task-chip ${task.done ? 'is-done' : 'is-pending'}" title="${task.done ? '已完成' : '尚未完成'}">${task.done ? '✓' : '○'} ${escapeHtml(task.link.label)}</span>`).join('')}</div>`;
  }

  async function loadExternalLinks() {
    const { data, error } = await window.questionnaireSupabase
      .from('external_links')
      .select('id, kind, nationality, nationalities, match_keywords, label, url')
      .order('created_at', { ascending: true });
    if (error) {
      showStatus(externalLinkStatus, '無法載入待辦連結，請確認已執行最新資料庫更新。', true);
      return;
    }
    externalLinks = data || [];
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
    externalLinkCard.hidden = !window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.read');
    const canEdit = window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation');
    externalLinkForm.hidden = !canEdit;
    externalLinkList.replaceChildren(...externalLinks.map(link => {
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
          externalLinks = externalLinks.filter(entry => entry.id !== link.id);
          renderExternalLinks();
          renderResponses();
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
      externalLinks = id ? externalLinks.map(entry => (entry.id === id ? data : entry)) : [...externalLinks, data];
      reset();
      renderExternalLinks();
      renderResponses();
      showStatus(externalLinkStatus, '已儲存連結。');
    });
    syncExternalLinkKind();
  }

  function buildTasksPanel(response) {
    const tasks = getResponseTasks(response);
    if (!tasks.length) return null;
    const canEdit = window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation');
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
        const nextProgress = ExternalTasksModel.setDone(response.task_progress, task.link.id, box.checked, new Date().toISOString(), activeUser?.id);
        const { data, error } = await SiteData.responses.update(response.id, { task_progress: nextProgress }, 'id');
        if (error || !data) {
          box.checked = !box.checked;
          box.disabled = false;
          showStatus(status, '儲存失敗，請確認資料庫已更新且帳號具編輯權限。', true);
          return;
        }
        response.task_progress = nextProgress;
        renderResponses();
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

  async function loadScreeningInstitutions() {
    const { data, error } = await window.questionnaireSupabase
      .from('screening_institutions')
      .select('id, name, address, contact, staff, aliases, coordinates')
      .order('created_at', { ascending: true });
    if (error) {
      showStatus(institutionStatus, '無法載入機構清單，請確認已執行最新資料庫更新。', true);
      return;
    }
    screeningInstitutions = data || [];
    syncInstitutionPlaces();
    renderInstitutions();
    loadInstitutionStaffNames();
  }

  // 只取得暱稱（不含姓名與電話），讓編輯機構的人員也能從帳號挑選。
  async function loadInstitutionStaffNames() {
    const pickLabel = document.getElementById('screening-institution-staff-pick-label');
    const pick = document.getElementById('screening-institution-staff-pick');
    if (!pick || !window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation')) return;
    const { data, error } = await window.questionnaireSupabase.rpc('list_staff_nicknames');
    if (error || !data?.length) return;
    pick.replaceChildren(pick.options[0], ...data.map(entry => new Option(entry.nickname, entry.nickname)));
    pickLabel.hidden = false;
  }

  // 有座標的機構也是常用地點：可在地點選擇器搜尋，並用於問卷地點對應。
  function syncInstitutionPlaces() {
    [screeningPlaces, screeningPlanPlaces].forEach(places => {
      for (let index = places.length - 1; index >= 0; index -= 1) {
        if (places[index].institutionId) places.splice(index, 1);
      }
      screeningInstitutions.forEach(institution => {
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
    institutionCard.hidden = !window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.read');
    const canEdit = window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation');
    institutionForm.hidden = !canEdit;
    institutionList.replaceChildren(...screeningInstitutions.map(institution => {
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
          institutionPicker.setPlace(institution.address || '', institution.coordinates);
          institutionForm.elements.contact.value = institution.contact || '';
          institutionForm.elements.staff.value = (institution.staff || []).join(', ');
          institutionAliases = [...(institution.aliases || [])];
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
          screeningInstitutions = screeningInstitutions.filter(entry => entry.id !== institution.id);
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
    container.hidden = institutionAliases.length === 0;
    container.replaceChildren(...institutionAliases.map((alias, index) => {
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
    institutionPicker = window.AdminPlacePicker.create({
      fieldKey: 'institution_address', mapLabel: '機構位置地圖', localPlaces: screeningPlaces
    });
    document.getElementById('screening-institution-place').append(institutionPicker);
    const reset = () => {
      institutionForm.reset();
      institutionForm.elements.id.value = '';
      institutionPicker.setPlace('', null);
      institutionAliases = [];
      renderInstitutionAliases();
      cancel.hidden = true;
    };
    cancel.addEventListener('click', reset);
    const aliasInput = document.getElementById('screening-institution-alias-input');
    const commitAlias = () => {
      const alias = aliasInput.value.trim();
      aliasInput.value = '';
      if (alias && !institutionAliases.includes(alias)) {
        institutionAliases = [...institutionAliases, alias];
        renderInstitutionAliases();
      }
    };
    aliasInput.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        commitAlias();
      } else if (event.key === 'Backspace' && !aliasInput.value && institutionAliases.length) {
        institutionAliases = institutionAliases.slice(0, -1);
        renderInstitutionAliases();
      }
    });
    aliasInput.addEventListener('blur', commitAlias);
    document.getElementById('screening-institution-aliases').addEventListener('click', event => {
      const chip = event.target.closest('[data-alias-index]');
      if (!chip) return;
      institutionAliases = institutionAliases.filter((_, index) => index !== Number(chip.dataset.aliasIndex));
      renderInstitutionAliases();
      aliasInput.focus();
    });
    institutionForm.addEventListener('submit', async event => {
      event.preventDefault();
      const values = institutionForm.elements;
      const record = {
        name: values.name.value.trim(),
        address: institutionPicker.getValue(),
        coordinates: institutionPicker.getCoordinates(),
        contact: values.contact.value.trim(),
        staff: [...new Set(values.staff.value.split(/[,，、;；]+/).map(name => name.trim()).filter(Boolean))],
        aliases: institutionAliases
      };
      const id = values.id.value;
      const table = window.questionnaireSupabase.from('screening_institutions');
      const { data, error } = await (id ? table.update(record).eq('id', id) : table.insert(record)).select('id, name, address, contact, staff, aliases, coordinates').maybeSingle();
      if (error || !data) { showStatus(institutionStatus, '儲存失敗，請確認帳號具編輯權限。', true); return; }
      screeningInstitutions = id
        ? screeningInstitutions.map(entry => (entry.id === id ? data : entry))
        : [...screeningInstitutions, data];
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
    localBureaus = data || [];
    renderLocalBureaus();
  }

  function renderLocalBureaus() {
    if (!bureauCard) return;
    bureauCard.hidden = !window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.read');
    const canEdit = window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation');
    bureauForm.hidden = !canEdit;
    bureauList.replaceChildren(...localBureaus.map(bureau => {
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
          localBureaus = localBureaus.filter(entry => entry.id !== bureau.id);
          renderLocalBureaus();
          renderResponses();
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
      if (localBureaus.some(entry => entry.id !== id && entry.name === name)) {
        showStatus(bureauStatus, '已有相同名稱的衛生局。', true);
        return;
      }
      const table = window.questionnaireSupabase.from('local_health_bureaus');
      const { data, error } = await (id ? table.update({ name }).eq('id', id) : table.insert({ name })).select('id, name').maybeSingle();
      if (error || !data) { showStatus(bureauStatus, '儲存失敗，請確認帳號具編輯權限。', true); return; }
      localBureaus = id
        ? localBureaus.map(entry => (entry.id === id ? data : entry))
        : [...localBureaus, data];
      reset();
      renderLocalBureaus();
      renderResponses();
      showStatus(bureauStatus, '已儲存衛生局。');
    });
  }

  function initializeCdcExport() {
    if (!cdcExportButton || !cdcExportDialog || !cdcExportForm) return;
    const STORAGE_KEY = 'cdcExportSettings';
    const statusElement = document.getElementById('cdc-export-status');
    const skippedList = document.getElementById('cdc-export-skipped');
    const scopeElement = document.getElementById('cdc-export-scope');
    const markButton = document.getElementById('cdc-export-mark');
    const generateButton = document.getElementById('cdc-export-generate');
    let lastExport = null;

    const readOptions = () => {
      const values = Object.fromEntries(new FormData(cdcExportForm).entries());
      return { ...values, includeUploaded: cdcExportForm.elements.includeUploaded.checked };
    };
    const bureauSelect = cdcExportForm.elements.bureauId;
    const exportTargetLabel = options => (options.unit === 'local' && options.bureauId
      ? localBureaus.find(bureau => bureau.id === options.bureauId)?.name || CdcUploadModel.UNITS.local
      : CdcUploadModel.UNITS[options.unit]);
    const syncBureauOptions = () => {
      if (!bureauSelect) return;
      const current = bureauSelect.value;
      bureauSelect.replaceChildren(new Option('全部地方衛生局（含未指定）', ''), ...localBureaus.map(bureau => new Option(bureau.name, bureau.id)));
      bureauSelect.value = localBureaus.some(bureau => bureau.id === current) ? current : '';
      const isLocal = cdcExportForm.elements.unit.value === 'local';
      bureauSelect.closest('label').hidden = !isLocal;
    };
    const getTargets = () => {
      if (selectedResponseIds.size) return responses.filter(response => selectedResponseIds.has(response.id));
      return getFilteredResponses();
    };
    const syncMethodFields = () => {
      const method = cdcExportForm.elements.method.value;
      cdcExportForm.querySelectorAll('[data-method]').forEach(label => { label.hidden = label.dataset.method !== method; });
      syncBureauOptions();
    };
    const refreshPreview = () => {
      const targets = getTargets();
      const options = readOptions();
      const { rows, skipped } = CdcUploadModel.buildImportRows(targets, { ...options, institutions: screeningInstitutions });
      const files = Math.ceil(rows.length / CdcUploadModel.MAX_ROWS_PER_FILE);
      scopeElement.textContent = `${selectedResponseIds.size ? `已選取 ${targets.length} 筆問卷` : `未選取資料，將使用目前篩選的 ${targets.length} 筆問卷`}；`
        + `可匯出 ${rows.length} 組送往${exportTargetLabel(options)}的諮詢代碼${files > 1 ? `（將分成 ${files} 個檔案）` : ''}。`;
      skippedList.replaceChildren(...skipped.map(item => {
        const li = document.createElement('li');
        li.textContent = `代碼 ${item.code}：${item.reason}`;
        return li;
      }));
      skippedList.hidden = skipped.length === 0;
      return { rows, skipped };
    };

    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      ['screeningUnitCode', 'told', 'initialItem', 'cooperation', 'unit'].forEach(name => {
        if (saved[name] !== undefined && cdcExportForm.elements[name]) cdcExportForm.elements[name].value = saved[name];
      });
    } catch { /* 無法讀取先前設定時使用預設值 */ }

    cdcExportButton.addEventListener('click', () => {
      lastExport = null;
      markButton.hidden = true;
      statusElement.hidden = true;
      syncMethodFields();
      refreshPreview();
      if (!cdcExportDialog.open) cdcExportDialog.showModal();
    });
    document.getElementById('cdc-export-close').addEventListener('click', () => cdcExportDialog.close());
    cdcExportForm.addEventListener('change', () => {
      syncMethodFields();
      lastExport = null;
      markButton.hidden = true;
      refreshPreview();
    });

    cdcExportForm.addEventListener('submit', async event => {
      event.preventDefault();
      const options = readOptions();
      const optionError = CdcUploadModel.validateOptions(options);
      if (optionError) { showStatus(statusElement, optionError, true); return; }
      const { rows } = refreshPreview();
      if (!rows.length) { showStatus(statusElement, '沒有可匯出的諮詢代碼。', true); return; }
      if (!window.JSZip) { showStatus(statusElement, 'XLSX 元件尚未載入，請檢查網路後重新整理。', true); return; }

      setButtonBusy(generateButton, true, '產生中');
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(
          ['screeningUnitCode', 'told', 'initialItem', 'cooperation', 'unit']
            .map(name => [name, options[name]])
        )));
      } catch { /* 無法儲存設定時仍可繼續匯出 */ }
      try {
        const response = await fetch(cdcExportForm.dataset.templateUrl);
        if (!response.ok) throw new Error('template');
        const template = await response.arrayBuffer();
        const chunks = CdcUploadModel.chunkRows(rows);
        const stamp = new Date().toISOString().slice(0, 10);
        for (const [index, chunk] of chunks.entries()) {
          const blob = await CdcUploadXlsx.buildWorkbook(window.JSZip, template, chunk, CdcUploadModel.FIRST_DATA_ROW);
          downloadBlob(blob, `cdc-upload-${options.unit}-${stamp}${chunks.length > 1 ? `-${index + 1}` : ''}.xlsx`);
          await new Promise(resolve => window.setTimeout(resolve, 300));
        }
        lastExport = { unit: options.unit, bureauId: options.unit === 'local' ? options.bureauId : '', rows };
        markButton.textContent = `標記這 ${rows.length} 組代碼為已上傳${exportTargetLabel(options)}`;
        markButton.hidden = false;
        showStatus(statusElement, `已產生 ${chunks.length} 個檔案。請上傳至${exportTargetLabel(options)}系統，完成後按「標記為已上傳」。`);
      } catch {
        showStatus(statusElement, '無法產生檔案，請確認範例檔可讀取後再試一次。', true);
      }
      setButtonBusy(generateButton, false, '產生 XLSX');
    });

    markButton.addEventListener('click', async () => {
      if (!lastExport) return;
      const markLabel = markButton.textContent.trim();
      setButtonBusy(markButton, true, '標記中');
      const at = new Date().toISOString();
      const codesByResponse = new Map();
      lastExport.rows.forEach(row => {
        if (!codesByResponse.has(row.responseId)) codesByResponse.set(row.responseId, []);
        codesByResponse.get(row.responseId).push(row.code);
      });
      let failed = 0;
      for (const [id, codes] of codesByResponse) {
        const target = responses.find(response => response.id === id);
        if (!target) continue;
        const nextUploads = CdcUploadModel.markUploaded(target, codes, lastExport.unit, at, activeUser?.id, lastExport.bureauId);
        const { data: updated, error } = await SiteData.responses.update(id, { consult_uploads: nextUploads }, 'id');
        if (error || !updated) failed += 1;
        else target.consult_uploads = nextUploads;
      }
      setButtonBusy(markButton, false, markLabel);
      renderResponses();
      if (failed) {
        showStatus(statusElement, `${failed} 筆標記失敗。請確認資料庫已更新且帳號具管理權限。`, true);
        return;
      }
      lastExport = null;
      markButton.hidden = true;
      refreshPreview();
      showStatus(statusElement, '已標記為已上傳。');
    });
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
    return responses.filter(response => {
      const data = response.response_data || {};
      const nationalities = getResponseNationalities(response);
      const nationalityNames = nationalities.map(formatNationalityLabel);
      const consultationCode = getConsultationCode(response);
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
      const matchesPlace = forMap || !selectedMapPlace || placeKey(findScreeningPlace(response)) === selectedMapPlace;
      const matchesTask = matchesTaskFilter(response);
      const matchesMode = matchesScreeningMode(response, mapMode);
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
    responses.forEach(response => getResponseNationalities(response).forEach(country => {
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

    const consultationFilledCount = filteredResponses.filter(response => Boolean(getConsultationCode(response))).length;
    document.getElementById('hiv-screening-ratio').textContent = `${screeningCounts.hivPositive} / ${screeningCounts.hivScreenings}`;
    document.getElementById('syphilis-screening-ratio').textContent = `${screeningCounts.syphilisPositive} / ${screeningCounts.syphilisScreenings}`;
    document.getElementById('consultation-fill-ratio').textContent = `${consultationFilledCount} / ${filteredResponses.length}`;

    const mapMode = document.querySelector('input[name="screening-map-mode"]:checked')?.value || 'all';
    const taskTotals = filteredResponses.reduce((total, response) => {
      const summary = ExternalTasksModel.summarize(getResponseTasks(response));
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
    const canEdit = window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation');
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
              let currentItem = item;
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
                const currentItem = responses.find(response => response.id === item.id);
                const currentUpdatedAt = Date.parse(currentItem?.updated_at);
                const savedUpdatedAt = Date.parse(updated.updated_at);
                const hasNewerSnapshot = currentItem
                  && Number.isFinite(currentUpdatedAt)
                  && Number.isFinite(savedUpdatedAt)
                  && currentUpdatedAt >= savedUpdatedAt;
                if (!hasNewerSnapshot) {
                  item.response_data = nextData;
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
          renderResponses();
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
      const picker = window.AdminPlacePicker.create({ value: text, localPlaces: screeningPlaces, fieldKey });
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
    const nearest = screeningPlaces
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
    const candidates = screeningPlaces.map(place => {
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
      if (!collapsed) window.requestAnimationFrame(() => screeningMap?.invalidateSize());
    });
  }

  function activeFilterDescriptors() {
    const filters = [];
    const keyword = searchInput.value.trim();
    if (keyword) filters.push({ label: `搜尋：${keyword}`, clear: () => { searchInput.value = ''; } });
    if (screeningDateBounds) {
      const start = formatTaipeiDateTime(screeningDateBounds.start);
      const end = formatTaipeiDateTime(screeningDateBounds.end);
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
        clear: resetRecordsDateRange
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
    if (selectedMapPlace) {
      filters.push({ label: `地點：${selectedMapPlaceLabel()}`, clear: () => { selectedMapPlace = null; } });
    }
    selectedNationalities.forEach(country => {
      filters.push({
        label: `國籍：${formatNationalityLabel(country)}`,
        more: true,
        clear: () => {
          selectedNationalities.delete(country);
          const checkbox = [...nationalityOptions.querySelectorAll('input[data-nationality-option]')].find(option => option.value === country);
          if (checkbox) checkbox.checked = false;
          renderSelectedNationalities();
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
    currentPage = 1;
    if (filters.some(filter => filter.reload)) loadResponses();
    else renderResponses();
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
    title.textContent = `目前篩選（${getFilteredResponses().length} 筆）`;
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
    selectedMapPlace = key && key !== selectedMapPlace ? key : null;
    currentPage = 1;
    renderResponses();
    if (selectedMapPlace) document.querySelector('.questionnaire-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function selectedMapPlaceLabel() {
    const place = responses.map(findScreeningPlace).find(item => placeKey(item) === selectedMapPlace);
    return place?.label || place?.name || selectedMapPlace || '';
  }

  function renderPlaceFilterChip() {
    placeFilterChip.hidden = !selectedMapPlace;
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
    if (screeningDateRangeInitialized) return;
    const submittedTimes = items
      .map(response => new Date(response.created_at).getTime())
      .filter(Number.isFinite);
    const now = Date.now();
    screeningDateBounds = submittedTimes.length
      ? { start: Math.min(...submittedTimes), end: Math.max(...submittedTimes) }
      : { start: now - 30 * 24 * 60 * 60 * 1000, end: now };
    resetScreeningDateRange();
    screeningDateRangeInitialized = true;
  }

  function resetScreeningDateRange() {
    if (!screeningDateBounds) return;
    screeningRangeStart.value = formatTaipeiDateTime(screeningDateBounds.start);
    screeningRangeEnd.value = formatTaipeiDateTime(screeningDateBounds.end);
  }

  function renderScreeningMap(locations, totalPositiveCount = 0, totalScreeningCount = 0) {
    const mapElement = document.getElementById('screening-map');
    const emptyState = document.getElementById('screening-map-empty');
    if (!window.L) {
      mapElement.textContent = '地圖目前無法載入。';
      mapElement.classList.add('screening-map-unavailable');
      emptyState.hidden = true;
      return;
    }

    if (!screeningMap) {
      mapElement.replaceChildren();
      screeningMap = window.L.map(mapElement, { scrollWheelZoom: false, attributionControl: true })
        .setView([24.75, 120.93], 10);
      screeningHotspotLayer = window.L.featureGroup().addTo(screeningMap);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }).addTo(screeningMap);
    }

    mapElement.classList.remove('screening-map-unavailable');
    screeningHotspotLayer.clearLayers();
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
      const isSelected = selectedMapPlace === placeKey(place);
      if (isSelected) marker.setStyle({ color: '#1b3a57', weight: 4 });
      const hint = document.createElement('p');
      hint.textContent = isSelected ? '已篩選此地點，再點一次取消。' : '點選可只看此地點的紀錄。';
      popup.append(hint);
      marker.bindPopup(popup).addTo(screeningHotspotLayer);
      marker.on('click', () => selectMapPlace(placeKey(place)));
    });

    if (locations.length === 1) {
      const [longitude, latitude] = locations[0].place.coordinates.map(Number);
      screeningMap.setView([latitude, longitude], 12);
    } else if (locations.length > 1) {
      screeningMap.fitBounds(screeningHotspotLayer.getBounds().pad(0.2), { maxZoom: 12 });
    }
    window.requestAnimationFrame(() => screeningMap.invalidateSize());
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

  function changePage(direction) {
    currentPage += direction;
    renderResponses();
  }

  function exportResponses() {
    const filtered = getFilteredResponses();
    const knownFields = new Set(RESPONSE_DETAIL_GROUPS.flatMap(group => group.fields));
    const exportFields = [
      ...RESPONSE_DETAIL_GROUPS.flatMap(group => group.fields.map(key => ({
        key,
        label: `${group.title} - ${RESPONSE_FIELD_LABELS[key] || humanizeFieldName(key)}`
      }))),
      ...Array.from(new Set(filtered.flatMap(response => Object.keys(response.response_data || {}))))
        .filter(key => !knownFields.has(key))
        .sort((left, right) => left.localeCompare(right, 'zh-TW'))
        .map(key => ({ key, label: `其他資料 - ${humanizeFieldName(key)}` }))
    ];
    const rows = [[
      '資料編號', '送出時間', '填答語言', '問卷版本',
      ...exportFields.map(field => field.label)
    ]];
    filtered.forEach(response => {
      const data = response.response_data || {};
      rows.push([
        response.id,
        formatDate(response.created_at),
        response.language === 'en' ? 'English' : '繁體中文',
        response.schema_version ? `第 ${response.schema_version} 版` : '',
        ...exportFields.map(({ key }) => {
          const value = key === 'anonymous_consult_code' ? getConsultationCode(response) : data[key];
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
    showStatus(dashboardStatus, `已匯出 ${filtered.length} 筆資料。`);
  }

  function showResponse(response, { editorOpen = false, keepTab = false } = {}) {
    responseDetails.replaceChildren();
    dialog.classList.remove('is-split');
    currentDialogResponse = response;
    dirtyDialogForms.clear();
    window.AdminUI?.closeHelp();
    const data = response.response_data || {};
    const tasksPanel = buildTasksPanel(response);
    if (tasksPanel) responseDetails.append(tasksPanel);
    appendResponseEditor(response, editorOpen);
    appendConsultationWorkflow(response);
    const knownFields = new Set(RESPONSE_DETAIL_GROUPS.flatMap(group => group.fields));
    const groups = [
      {
        title: '提交資訊',
        fields: [
          ['record_id', '資料編號', response.id],
          ['created_at', '送出時間', formatDate(response.created_at)],
          ['language', '填答語言', response.language === 'en' ? 'English' : '繁體中文'],
          ['schema_version', '問卷版本', response.schema_version ? `第 ${response.schema_version} 版` : ''],
          ['status', '處理狀態', isDraftResponse(response) ? '草稿（待篩檢員完成）' : '已完成']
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
        const children = isDraftResponse(response) && rule.parent === 'screening_interpretation'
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
    const paymentPanel = buildPaymentReconciliation();
    if (paymentPanel) responseDetails.append(paymentPanel);
    const relatedProfile = activeStaffProfile;
    const relatedUser = activeUser?.id;
    const relatedCurrent = () => isCurrentDialog(response) && relatedUser === activeUser?.id;
    const stockPanel = window.KitInventory?.build(response, relatedProfile, () => relatedCurrent()
      && window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.read')
      && window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation'));
    const documentPanel = window.ScreeningDocuments?.build(response, relatedProfile, () => relatedCurrent()
      && canReconcilePayments(activeStaffProfile));
    if (stockPanel) {
      stockPanel.classList.add('response-stock-link');
      responseDetails.append(stockPanel);
    }
    if (documentPanel) {
      documentPanel.classList.add('response-document-link');
      responseDetails.append(documentPanel);
    }
    const hasPhotos = Boolean(data.screening_photos && typeof data.screening_photos === 'object' && Object.keys(data.screening_photos).length);
    const canEditPhotos = window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation');
    if (canEditPhotos) responseDetails.append(buildPhotoUploader(response));
    setupDialogTabs(response, { hasPhotos: hasPhotos || canEditPhotos, preferred: editorOpen ? 'edit' : (keepTab ? activeDialogTab : 'overview') });
    updateDialogHeader(response);
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    if (paymentPanel) loadPaymentReconciliation(response, paymentPanel);
    appendScreeningPhotos(data.screening_photos).catch(() => {});
  }

  function canReconcilePayments(profile) {
    return profile?.account_role === 'administrator'
      && profile.approval_status === 'approved' && Boolean(profile.privacy_consent_at);
  }

  function paymentOrderQuery() {
    return window.questionnaireSupabase.from('screening_payment_orders')
      .select('id,kind,amount,currency,method_label,transaction_id,confirmed_at,refunded_amount,last_checked_at,created_at');
  }

  function initializePaymentOrderLookup() {
    const panel = document.getElementById('payment-order-lookup');
    const form = document.getElementById('payment-order-lookup-form');
    const input = document.getElementById('payment-order-lookup-id');
    const status = document.getElementById('payment-order-lookup-status');
    const list = document.getElementById('payment-order-lookup-result');
    const browse = initializePaymentOrderBrowse(panel);
    let generation = 0;

    function clearResult() {
      generation++;
      list.replaceChildren();
      status.textContent = '';
      status.hidden = true;
    }

    input.addEventListener('input', clearResult);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const userId = activeUser?.id;
      if (panel.hidden || !userId || !window.StaffAccess.canAccess(activeStaffProfile, 'accounting.read')) return;
      clearResult();
      const lookup = generation;
      const isCurrent = () => lookup === generation && !panel.hidden
        && userId === activeUser?.id && window.StaffAccess.canAccess(activeStaffProfile, 'accounting.read');
      const orderId = input.value.trim().toLowerCase();
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(orderId)) {
        showStatus(status, '請輸入完整的付款訂單 UUID。', true);
        return;
      }
      const readOrder = () => window.questionnaireSupabase.rpc('get_accounting_payment_order', { p_order_id: orderId });
      showStatus(status, '正在查詢付款訂單。');
      try {
        const { data, error } = await readOrder();
        if (!isCurrent()) return;
        if (error) throw error;
        if (!data) {
          showStatus(status, '查無此付款訂單。請確認輸入的是訂單 UUID，而非交易編號。');
          return;
        }
        appendPaymentOrder(list, data, { isCurrent, readOrder, accounting: true, onUpdated: browse.invalidateSummary });
        status.hidden = true;
      } catch {
        if (isCurrent()) showStatus(status, '無法查詢付款訂單，請稍後再試。', true);
      }
    });

    return (allowed, accountChanged = false) => {
      panel.hidden = !allowed;
      browse.setAccess(allowed, accountChanged);
      if (!allowed || accountChanged) {
        clearResult();
        input.value = '';
        panel.open = false;
      }
    };
  }

  function initializePaymentOrderBrowse(panel) {
    const form = document.getElementById('payment-order-browse-form');
    const start = document.getElementById('payment-order-browse-start');
    const end = document.getElementById('payment-order-browse-end');
    const orderState = document.getElementById('payment-order-browse-state');
    const status = document.getElementById('payment-order-browse-status');
    const summary = document.getElementById('payment-order-browse-summary');
    const list = document.getElementById('payment-order-browse-result');
    const next = document.getElementById('payment-order-browse-next');
    let generation = 0;
    let filters;
    let cursor;
    let page = 0;

    function clear() {
      generation++;
      filters = cursor = null;
      page = 0;
      list.replaceChildren();
      status.textContent = summary.textContent = '';
      status.hidden = summary.hidden = next.hidden = true;
      next.disabled = false;
    }

    function invalidateSummary() {
      if ((!page && !next.disabled) || !filters) return;
      cursor = null;
      next.hidden = true;
      summary.hidden = true;
      // Ignore any pending browse response taken before reconciliation.
      if (next.disabled) {
        generation++;
        next.disabled = false;
      }
      showStatus(status, '對帳後，訂單狀態及合計可能已變更。請重新查詢以更新列表及合計。');
    }

    async function loadPage() {
      const userId = activeUser?.id;
      if (!filters || panel.hidden || !userId || !window.StaffAccess.canAccess(activeStaffProfile, 'accounting.read')) return;
      const request = ++generation;
      const isCurrent = () => request === generation && !panel.hidden
        && userId === activeUser?.id && window.StaffAccess.canAccess(activeStaffProfile, 'accounting.read');
      list.replaceChildren();
      summary.hidden = true;
      next.disabled = true;
      showStatus(status, '正在查詢 LINE Pay 訂單。');
      try {
        const { data, error } = await window.questionnaireSupabase.rpc('list_accounting_payment_orders', {
          ...filters,
          p_before_created_at: cursor?.created_at ?? null,
          p_before_id: cursor?.id ?? null
        });
        if (!isCurrent()) return;
        if (error) throw error;
        const { orders, summary: totals, next_cursor: nextCursor } = data;
        summary.textContent = `全部符合條件（不限本頁）：${totals.order_count} 筆｜待確認 ${totals.pending_count} 筆（不計入已收）｜已確認收款 TWD ${totals.confirmed_gross}｜累計退款 TWD ${totals.refunded_total}｜淨額 TWD ${totals.net}`;
        summary.hidden = false;
        page++;
        cursor = nextCursor;
        next.hidden = !cursor;
        for (const order of orders) {
          appendPaymentOrder(list, order, {
            isCurrent,
            readOrder: () => window.questionnaireSupabase.rpc('get_accounting_payment_order', { p_order_id: order.id }),
            accounting: true,
            onUpdated: invalidateSummary
          });
        }
        showStatus(status, orders.length ? `第 ${page} 頁，顯示 ${orders.length} 筆。`
          : page === 1 ? '沒有符合條件的訂單。可放寬日期範圍或清除篩選再查。' : '沒有更多符合條件的訂單；資料可能已更新。');
      } catch {
        if (isCurrent()) showStatus(status, '無法載入 LINE Pay 訂單，請稍後再試。', true);
      } finally {
        if (isCurrent()) next.disabled = false;
      }
    }

    form.addEventListener('input', clear);
    form.addEventListener('submit', event => {
      event.preventDefault();
      clear();
      const days = (Date.parse(`${end.value}T00:00:00Z`) - Date.parse(`${start.value}T00:00:00Z`)) / 86400000;
      if (!Number.isInteger(days) || days < 0 || days > 30) {
        showStatus(status, '請選擇有效的日期範圍，最多 31 天（含起訖日）。', true);
        return;
      }
      filters = { p_start_day: start.value, p_end_day: end.value, p_status: orderState.value };
      return loadPage();
    });
    next.addEventListener('click', () => {
      if (cursor && !next.disabled) return loadPage();
    });

    function setAccess(allowed, accountChanged) {
      if (!allowed || accountChanged) {
        clear();
        start.value = end.value = '';
        orderState.value = 'all';
      }
      if (allowed && !start.value && !end.value) {
        const { year, month, day } = getTaipeiParts();
        start.value = end.value = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
    return { setAccess, invalidateSummary };
  }

  function buildPaymentReconciliation() {
    if (!canReconcilePayments(activeStaffProfile)) return null;
    const panel = document.createElement('details');
    panel.className = 'response-section payment-reconciliation';
    panel.dataset.tab = 'overview';
    panel.open = true;
    const heading = document.createElement('summary');
    heading.className = 'response-section-title';
    heading.textContent = '付款對帳（僅限管理員）';
    const note = document.createElement('p');
    note.textContent = '對帳只查詢付款平台並更新紀錄，不會請款或退款。';
    const status = document.createElement('p');
    status.className = 'admin-status';
    status.setAttribute('role', 'status');
    status.textContent = '正在載入付款紀錄。';
    const list = document.createElement('dl');
    list.className = 'response-details';
    panel.append(heading, note, status, list);
    return panel;
  }

  async function loadPaymentReconciliation(response, panel) {
    const [, , status, list] = panel.children;
    const userId = activeUser?.id;
    // The panel identity also changes when the same response is reopened or re-rendered.
    const isCurrent = () => Boolean(userId) && userId === activeUser?.id
      && canReconcilePayments(activeStaffProfile) && isCurrentDialog(response) && panel.parentElement === responseDetails;
    if (!isCurrent()) return;
    const orderQuery = () => paymentOrderQuery().eq('response_id', response.id);
    try {
      // One order per screening kind; only read orders belonging to this response.
      const { data, error } = await orderQuery().order('created_at', { ascending: false });
      if (!isCurrent()) return;
      if (error) throw error;
      if (!data?.length) {
        showStatus(status, '沒有可查閱的付款紀錄。問卷中的捐款填報不代表已付款。');
        return;
      }
      data.forEach(order => appendPaymentOrder(list, order, {
        isCurrent,
        readOrder: () => orderQuery().eq('id', order.id).single()
      }));
      status.hidden = true;
    } catch {
      if (isCurrent()) showStatus(status, '無法載入付款紀錄，請確認權限或重新開啟紀錄。', true);
    }
  }

  function appendPaymentOrder(list, order, { isCurrent, readOrder, accounting = false, onUpdated }) {
    const orderId = order.id;
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    const summary = document.createElement('p');
    const reconcile = document.createElement('button');
    reconcile.type = 'button';
    reconcile.className = 'admin-button secondary';
    reconcile.textContent = '查詢並對帳';
    function render(current) {
      term.textContent = accounting ? 'LINE Pay' : current.kind === 'hiv' ? 'HIV' : current.kind === 'syphilis' ? '梅毒' : '已解除問卷關聯';
      reconcile.setAttribute('aria-label', `查詢並對帳：${accounting ? orderId : term.textContent}`);
      renderPaymentOrder(summary, current, accounting);
    }
    render(order);
    const orderStatus = document.createElement('p');
    orderStatus.className = 'admin-status';
    orderStatus.setAttribute('role', 'status');
    orderStatus.hidden = true;
    reconcile.addEventListener('click', async () => {
      if (!isCurrent() || reconcile.disabled) return;
      reconcile.disabled = true;
      showStatus(orderStatus, '正在查詢付款平台。');
      try {
        const { data: result, error: invokeError } = await window.questionnaireSupabase.functions.invoke('screening-payments', {
          method: 'POST',
          body: { action: 'reconcile', order_id: orderId }
        });
        if (!isCurrent()) return;
        if (invokeError) {
          showStatus(orderStatus, '無法完成付款對帳，請稍後再查詢。', true);
          return;
        }
        if (!['throttled', 'unstarted'].includes(result?.status)) onUpdated?.();
        const { data: updated, error: readError } = await readOrder();
        if (!isCurrent()) return;
        if (readError || !updated) {
          showStatus(orderStatus, '已送出對帳查詢，但無法重新載入付款紀錄，請重新查詢此訂單。', true);
          return;
        }
        render(updated);
        if (result?.status === 'throttled') {
          showStatus(orderStatus, '此筆付款剛查詢過，請稍後再試。');
        } else if (result?.status === 'unstarted') {
          showStatus(orderStatus, '此筆付款尚未開始。');
        } else if (result?.status === 'unresolved') {
          showStatus(orderStatus, '付款平台尚未提供可確認的結果；若仍待確認，請勿視為已付款。');
        } else {
          showStatus(orderStatus, '已更新對帳結果。');
        }
      } catch {
        if (isCurrent()) showStatus(orderStatus, '無法更新付款對帳結果，請稍後再查詢。', true);
      } finally {
        if (isCurrent()) reconcile.disabled = false;
      }
    });
    description.append(summary, reconcile, orderStatus);
    list.append(term, description);
  }

  function renderPaymentOrder(summary, order, accounting) {
    const confirmed = Boolean(order.confirmed_at);
    const refunded = order.refunded_amount;
    const displayDate = accounting
      ? value => `${formatTaipeiDateTime(value).replace('T', ' ')}（台灣時間）`
      : formatDate;
    const state = document.createElement('strong');
    if (refunded > 0) state.textContent = refunded >= order.amount ? '已全額退款' : '已部分退款';
    else state.textContent = confirmed ? '已確認付款' : '待確認（不視為已付款）';
    const details = [
      `方式：${accounting ? 'LINE Pay' : order.method_label || '—'}`,
      `金額：${order.currency} ${order.amount}`,
      `退款金額：TWD ${Number.isInteger(refunded) ? refunded : '—'}`,
      `訂單 UUID：${order.id}`,
      `交易編號：${order.transaction_id ?? '—'}`,
      `建立時間：${order.created_at ? displayDate(order.created_at) : '—'}`,
      `最近對帳時間：${order.last_checked_at ? displayDate(order.last_checked_at) : '—'}`
    ];
    if (accounting) details.push(`收據編號：${order.donor_receipt_reference ?? '—'}`);
    if (confirmed) details.push(`確認時間：${displayDate(order.confirmed_at)}`);
    summary.replaceChildren(state, `｜${details.join('｜')}`);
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
    badge.textContent = CdcUploadModel.stateLabel(state, localBureaus);
    responseSubtitle.append(badge, ` ${formatDate(response.created_at)}｜${data.screener || '未填篩檢員'}｜${placeDisplayName(response) || '未填地點'}`);
    const list = getFilteredResponses();
    const index = list.findIndex(entry => entry.id === response.id);
    responsePosition.textContent = index < 0 ? '不在目前篩選中' : `${index + 1} / ${list.length}`;
    responsePrevButton.disabled = index <= 0;
    responseNextButton.disabled = index < 0 || index >= list.length - 1;
  }

  function navigateResponse(delta) {
    if (!currentDialogResponse) return;
    const list = getFilteredResponses();
    const index = list.findIndex(entry => entry.id === currentDialogResponse.id);
    const next = list[index + delta];
    if (index < 0 || !next) return;
    if (isDialogDirty() && !window.confirm('尚有未儲存的修改，仍要切換到其他紀錄？')) return;
    const page = Math.floor((index + delta) / pageSize) + 1;
    if (page !== currentPage) {
      currentPage = page;
      renderResponses();
    }
    showResponse(next, { keepTab: true });
  }

  function dialogTabDefinitions(response, hasPhotos) {
    const tabs = [{ key: 'overview', label: '概覽' }, { key: 'answers', label: '問卷答案' }];
    if (responseDetails.querySelector(':scope > [data-tab="edit"]')) tabs.push({ key: 'edit', label: '編輯' });
    if (responseDetails.querySelector(':scope > [data-tab="consult"]')) tabs.push({ key: 'consult', label: '諮詢與上傳' });
    const tasks = getResponseTasks(response);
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
    activeDialogTab = tabs.some(tab => tab.key === preferred) ? preferred : 'overview';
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
    selectDialogTab(activeDialogTab);
  }

  function selectDialogTab(key) {
    activeDialogTab = key;
    window.AdminUI?.closeHelp();
    responseTabs.querySelectorAll('[role="tab"]').forEach(button => {
      const active = button.dataset.tab === key;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      button.classList.toggle('is-active', active);
    });
    responseDetails.setAttribute('aria-labelledby', `response-tab-${key}`);
    responseDetails.querySelector(':scope > .response-overview')?.remove();
    if (key === 'overview' && currentDialogResponse) responseDetails.prepend(buildOverviewPanel(currentDialogResponse));
    applyDialogTab();
  }

  function applyDialogTab() {
    Array.from(responseDetails.children).forEach(child => {
      child.classList.toggle('is-tab-hidden', (child.dataset.tab || 'answers') !== activeDialogTab);
    });
    const frame = responseDetails.querySelector(':scope > .consultation-frame-panel');
    dialog.classList.toggle('is-split', activeDialogTab === 'consult' && Boolean(frame) && !frame.hidden);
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
    const canEdit = window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation');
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
      nextTitle.textContent = `下一步：${CdcUploadModel.stateLabel(state, localBureaus)}`;
      nextText.textContent = state.pending.map(entry => `${entry.code}→${CdcUploadModel.unitLabel(entry, localBureaus)}`).join('、');
      nextAction.textContent = '前往諮詢與上傳';
      nextAction.addEventListener('click', goto('consult'));
    } else {
      nextTitle.textContent = '串接已完成';
      nextText.textContent = '所有諮詢代碼皆已上傳。';
    }
    next.append(nextTitle, nextText);
    if (canEdit && state.key !== 'uploaded') next.append(nextAction);
    panel.append(next);

    const tasks = getResponseTasks(response);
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
    const nationalities = getResponseNationalities(response).map(formatNationalityLabel).join('、');
    [
      ['篩檢員', data.screener],
      ['篩檢地點', placeDisplayName(response)],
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

  function createResponseFieldControl(key, value, coordinatesValue) {
    const id = `response-edit-${key}`;
    const optionLabels = { ...(RESPONSE_VALUE_LABELS[key] || {}), ...(RESPONSE_EXTRA_OPTIONS[key] || {}) };
    if (key === 'screening_place') {
      const picker = window.AdminPlacePicker.create({
        value: value === undefined || value === null ? '' : String(value),
        coordinates: parseCoordinates(coordinatesValue),
        localPlaces: screeningPlaces
      });
      picker.dataset.editKey = key;
      return picker;
    }
    if (key === 'hiv_positive_address') {
      const picker = window.AdminPlacePicker.create({
        value: value === undefined || value === null ? '' : String(value),
        fieldKey: key,
        localPlaces: screeningPlaces,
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
    if (!activeUser) return '';
    const { data } = await SiteData.profiles.fetchOwn(activeUser.id, SiteData.profiles.columns.screenerNumber);
    return data?.screener_number || '';
  }

  function appendResponseEditor(response, keepOpen = false) {
    if (!window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation')) return;
    const draft = isDraftResponse(response);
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
    responseEditFields(data).forEach(({ group, key }) => {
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
      renderResponses();
      if (!isCurrentDialog(response)) return;
      showResponse(response, { editorOpen: true });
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
          renderResponses();
          if (!isCurrentDialog(response)) return;
          showResponse(response, { keepTab: true });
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

  function appendConsultationWorkflow(response) {
    if (!window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation')) return;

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
    let consultationCodes = [...new Set(getConsultationCode(response).split(',').map(code => code.trim()).filter(Boolean))];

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
          bureauSelect.add(new Option(localBureaus.length ? '請選擇衛生局' : '尚未設定衛生局', ''));
          localBureaus.forEach(bureau => bureauSelect.add(new Option(bureau.name, bureau.id, false, bureau.id === meta.bureau_id)));
          if (meta.bureau_id && !localBureaus.some(bureau => bureau.id === meta.bureau_id)) {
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
            meta.uploaded_by = next ? activeUser?.id || null : null;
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
      renderResponses();
      if (!isCurrentDialog(response)) return;
      dirtyDialogForms.delete('consult');
      refreshDialogMeta(response);
      showStatus(saveStatus, `已儲存 ${codes.length} 組諮詢代碼。`);
    });

    section.append(headingRow, copyStatus, codeForm, saveStatus, answerList);
    responseDetails.append(section, framePanel);
  }

  async function appendScreeningPhotos(photos) {
    const stored = photos && typeof photos === 'object' ? photos : {};
    const entries = Object.entries(stored)
      .filter(([kind, path]) => SCREENING_PHOTO_LABELS[kind] && SCREENING_PHOTO_PATH.test(String(path)) && String(path).includes(`/${kind}.`));
    const canEdit = window.StaffAccess.canAccess(activeStaffProfile, 'questionnaire.consultation');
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
    applyDialogTab();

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

  function createMaterialIcon(name) {
    const icon = document.createElement('span');
    icon.className = 'material-icons notranslate';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = name;
    return icon;
  }

  function showStatus(element, message, isError = false) {
    element.textContent = message;
    element.classList.toggle('error', isError);
    element.hidden = false;
  }

  function setButtonBusy(button, busy, label) {
    button.disabled = busy;
    button.querySelector('.material-icons')?.classList.toggle('spin', busy);
    const labelElement = button.querySelector('[data-button-label]');
    const textNodes = Array.from(button.childNodes).filter(node => node.nodeType === Node.TEXT_NODE);
    const text = textNodes[textNodes.length - 1];
    if (labelElement) {
      labelElement.textContent = label;
    } else if (text) {
      text.textContent = ` ${label}`;
    }
  }
});
