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

// 後台結構第 2 期（Refs #65）：admin.js 只保留登入/session/權限閘門、
// 分頁切換與事件接線；面板邏輯拆到 admin-*.js 模組，各模組以
// register(ctx) 註冊，共用狀態與跨模組函式都經 ctx 存取。CDC 匯出
// 模組（含 JSZip）不在 layout 載入，首次點擊匯出才懶載入（見下方
// initCdcExportLazy）。資料格式與權限判斷未改。
const adminScriptSrc = document.currentScript?.src || '';
const { showStatus, setButtonBusy } = window.AdminUI;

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
  const mapModeControls = [...document.querySelectorAll('input[name="screening-map-mode"]')];
  const screeningRangeStart = document.getElementById('screening-range-start');
  const screeningRangeEnd = document.getElementById('screening-range-end');
  const resetScreeningRangeButton = document.getElementById('reset-screening-range');
  const screeningMapSummary = document.getElementById('screening-map-summary');
  const screeningVolumeLegend = document.getElementById('screening-volume-scale');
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
  const dirtyDialogForms = new Set();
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
  const selectedNationalities = new Set();
  const weekdayLabels = ['日', '一', '二', '三', '四', '五', '六'];
  const pageSize = 25;
  const screeningPlanRuleStates = new WeakMap();
  const placeLabel = window.AdminPlaceSearch.label;
  const isDialogDirty = () => dirtyDialogForms.size > 0;
  const markDialogDirty = source => dirtyDialogForms.add(source);
  // 共用狀態：模組經 ctx 讀寫，取代原本單一 closure 的 let 變數。
  const ctx = {
    screeningPlaces: [],
    screeningMap: null,
    screeningHotspotLayer: null,
    screeningDateBounds: null,
    screeningDateRangeInitialized: false,
    screeningInstitutions: [],
    institutionPicker: null,
    institutionAliases: [],
    externalLinks: [],
    localBureaus: [],
    selectedMapPlace: null,
    currentDialogResponse: null,
    activeDialogTab: 'overview',
    activeStaffProfile: null,
    loginMode: 'password',
    otpSentFor: '',
    responses: [],
    responseBatch: null,
    currentPage: 1,
    screenerNumberUserId: null,
    activeUser: null,
    savedScreeningPreferences: null,
    screeningOutlookKey: '',
    screeningOutlookRequest: 0,
    screeningOutlookLoadedAt: 0,
    screeningOutlookPending: false,
    screeningPlanEditable: false,
    screeningPlanRuleSequence: 0,
    screeningPlanPlaces: []
  };
  const isCurrentDialog = response => dialog.open && ctx.currentDialogResponse?.id === response.id;
  try {
    ctx.screeningPlaces = JSON.parse(placeDataElement?.textContent || '[]');
  } catch {
    ctx.screeningPlaces = [];
  }
  ctx.screeningPlaces.push(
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
  try {
    ctx.screeningPlanPlaces = JSON.parse(document.getElementById('admin-screening-place-data')?.textContent || '[]')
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
    ctx.screeningPlanPlaces = [];
  }
  Object.assign(ctx, {
    loginPanel, dashboard, loginForm, loginEmailInput, loginPasswordInput, loginPasswordField,
    loginOtpField, loginOtpInput, loginOtpResendButton, loginModeButtons, loginSubmitButton,
    loginSubmitLabel, signupForm, volunteerSignupForm, passwordResetForm, passwordUpdateForm,
    authForms, backFromPasswordUpdateButton, loginStatus, dashboardStatus, staffAccessGate,
    staffGateTitle, staffGateMessage, acceptStaffPrivacyButton, signOutButton,
    openQuestionnaireButton, refreshButton, exportButton, adminTabs, placeDataElement,
    mapModeControls, screeningRangeStart, screeningRangeEnd, resetScreeningRangeButton,
    screeningMapSummary, screeningVolumeLegend, previousPageButton, nextPageButton, pageStatus,
    searchInput, recordsDateStart, recordsDateEnd, recordsDateError, recordsColumnFilters,
    recordsQuickFilters, nationalitySearch, nationalityOptions, selectedNationalityContainer,
    consultationFilter, statusFilter, uploadFilter, selectAllResponses, cdcExportButton,
    cdcExportDialog, cdcExportForm, selectedResponseIds, taskFilter, placeFilterChip,
    externalLinkCard, externalLinkList, externalLinkForm, externalLinkStatus, institutionCard,
    institutionList, institutionForm, institutionStatus, selectedLinkNationalities,
    linkNationalitySearch, linkNationalityOptions, linkNationalitySelected, bureauCard,
    bureauList, bureauForm, bureauStatus, responseBody, emptyState, dialog, closeDialogButton,
    responseDetails, responseTabs, responsePrevButton, responseNextButton, responsePosition,
    responseSubtitle, activeFiltersBar, dirtyDialogForms, accountProfileForm,
    accountNicknameInput, accountEmailInput, accountFullNameInput, accountPhoneInput,
    saveAccountProfileButton, accountProfileStatus, accountEmailLabel, screeningPlanForm,
    screeningPlanRulesContainer, screeningPlanRuleTemplate, addScreeningPlanRuleButton,
    screeningPlanInfoButton, screeningPlanInfoDialog, screeningPlanStatus, screeningPlanNext,
    screeningPlanWeather, screeningPlanDisasters, screeningPlanAdvice,
    refreshScreeningOutlookButton, saveScreeningPlanButton, screeningCalendarSubscribeButton,
    calendarSubscriptionDialog, createCalendarFeedButton, calendarFeedUrlPanel,
    calendarFeedUrlInput, copyCalendarFeedUrlButton, revokeCalendarFeedButton,
    calendarSubscriptionStatus, screenerNumberForm, screenerNumberInput, screenerNumberStatus,
    saveScreenerNumberButton, selectedNationalities, weekdayLabels, pageSize,
    screeningPlanRuleStates, placeLabel, isDialogDirty, markDialogDirty, isCurrentDialog,
    RESPONSE_DETAIL_GROUPS, RESPONSE_FIELD_LABELS, SCREENING_PHOTO_LABELS,
    RESPONSE_VALUE_LABELS, RESPONSE_YES_NO_FIELDS, GENDER_UNDISCLOSED_HINT,
    RESPONSE_CONDITIONAL_GROUPS, RESPONSE_EDIT_SKIP_FIELDS, RESPONSE_EDIT_INPUT_TYPES,
    RESPONSE_EDIT_TEXTAREA_FIELDS, RESPONSE_BOOLEAN_FIELD_PATTERN, RESPONSE_EXTRA_OPTIONS,
    formatDate, hasResponseValue, formatResponseValue, humanizeFieldName, escapeHtml, csvCell,
    getTaipeiParts, formatTaipeiDateTime, parseTaipeiDateTime, findScreeningPlanConflict,
    getNextScreeningSlot, distanceBetweenKm, normalizePlace, SCREENING_PHOTO_BUCKET,
    SCREENING_PHOTO_PATH, CONSULTATION_SITE_URL, savingPlaceReviewGroups, showStatus,
    setButtonBusy,
    createMaterialIcon: window.AdminUI.materialIcon
  });

  // 面板模組註冊（layout 以 defer 依序載入，皆在 admin.js 之前）；
  // 註冊只定義函式並掛到 ctx，不讀資料、不接事件，順序不影響行為。
  // admin-cdc-export.js 不在此列：首次點擊匯出才懶載入。
  [
    window.AdminSettingsAccount,
    window.AdminSettingsScreening,
    window.AdminSettingsIntegration,
    window.AdminRecords,
    window.AdminScreeningMap,
    window.AdminResponseDialog,
    window.AdminResponsePayments,
    window.AdminResponseEditor,
    window.AdminResponseConsultation,
    window.AdminForms
  ].forEach(module => module.register(ctx));

  // CDC 匯出懶載入：首次點擊才載入匯出模組、XLSX 產生器與 JSZip，
  // 載入完成後直接開啟匯出對話框；之後的點擊由模組自己的 listener
  // 處理。載入失敗顯示狀態並允許再次點擊重試。
  let cdcExportLoad = null;
  function initCdcExportLazy() {
    if (!cdcExportButton || !cdcExportDialog || !cdcExportForm) return;
    cdcExportButton.addEventListener('click', async () => {
      if (ctx.openCdcExport) return;
      if (!cdcExportLoad) {
        // Sibling modules carry their own per-file hash (#109 工作包5);
        // fall back to admin.js's ?v= when no hash is known.
        const sibling = name => {
          const url = new URL(name, adminScriptSrc || window.location.href);
          const hash = globalThis.AssetHashes?.[`/assets/js/${name}`];
          if (hash) url.search = `?v=${hash}`;
          else if (adminScriptSrc) url.search = new URL(adminScriptSrc).search;
          return url.href;
        };
        cdcExportLoad = Promise.all([
          window.AdminUI.loadScript(sibling('admin-cdc-export.js')),
          window.AdminUI.loadScript(sibling('cdc-upload-xlsx.js')),
          window.AdminUI.loadScript(
            'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
            { integrity: 'sha384-+mbV2IY1Zk/X1p/nWllGySJSUN8uMs+gUAN10Or95UBH0fpj6GfKgPmgC5EXieXG',
              crossOrigin: 'anonymous' })
        ]).then(() => {
          window.AdminCdcExport.register(ctx);
          ctx.initializeCdcExport();
        }).catch(error => {
          cdcExportLoad = null;
          throw error;
        });
      }
      try {
        await cdcExportLoad;
        ctx.openCdcExport?.();
      } catch {
        showStatus(dashboardStatus, '匯出元件載入失敗，請檢查網路後再試一次。', true);
      }
    });
  }

  ctx.initScreeningPlanRules();
  ctx.renderScreeningVolumeLegend();

  if (!window.questionnaireSupabase) {
    showStatus(loginStatus, window.SUPABASE_PREVIEW_DISABLED ? '此測試預覽環境未連接資料服務，管理後台登入功能已停用。' : '資料服務尚未設定，請聯絡系統管理員。', true);
    loginSubmitButton.disabled = true;
    return;
  }

  function updateLoginMode() {
    const usingOtp = ctx.loginMode === 'otp';
    const otpReady = usingOtp && ctx.otpSentFor !== '' && ctx.otpSentFor === loginEmailInput.value.trim();
    loginPasswordField.hidden = usingOtp;
    loginPasswordInput.required = !usingOtp;
    loginOtpField.hidden = !otpReady;
    loginOtpInput.required = otpReady;
    loginOtpResendButton.hidden = !otpReady;
    loginModeButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.adminLoginMode === ctx.loginMode)));
    loginSubmitLabel.textContent = ctx.loginMode === 'password' ? '登入' : otpReady ? '驗證並登入' : '寄送驗證碼';
  }

  loginModeButtons.forEach(button => button.addEventListener('click', () => {
    ctx.loginMode = button.dataset.adminLoginMode;
    loginStatus.hidden = true;
    updateLoginMode();
  }));
  loginEmailInput.addEventListener('input', () => {
    if (ctx.otpSentFor && ctx.otpSentFor !== loginEmailInput.value.trim()) {
      ctx.otpSentFor = '';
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
    ctx.otpSentFor = email;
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
    setButtonBusy(loginSubmitButton, true, ctx.loginMode === 'otp' ? '驗證中' : '登入中');
    showStatus(loginStatus, ctx.loginMode === 'otp' ? '正在處理信箱驗證。' : '登入中，請稍候。');

    let error;
    if (ctx.loginMode === 'otp' && (!ctx.otpSentFor || ctx.otpSentFor !== email)) {
      try {
        await sendLoginOtp();
      } catch {
        showStatus(loginStatus, '目前無法寄送驗證碼，請稍後重試。', true);
      } finally {
        setButtonBusy(loginSubmitButton, false, ctx.loginMode === 'otp' ? '寄送驗證碼' : '登入');
        updateLoginMode();
      }
      return;
    }

    if (ctx.loginMode === 'otp') {
      ({ error } = await window.StaffAccess.verifyEmailOtp(window.questionnaireSupabase, email, loginOtpInput.value));
    } else {
      ({ error } = await window.questionnaireSupabase.auth.signInWithPassword({
        email,
        password: formData.get('password')
      }));
    }

    setButtonBusy(loginSubmitButton, false, ctx.loginMode === 'otp' ? '驗證並登入' : '登入');
    if (error) {
      showStatus(loginStatus, ctx.loginMode === 'otp'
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

  refreshButton.addEventListener('click', ctx.loadResponses);
  exportButton.addEventListener('click', ctx.exportResponses);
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
  previousPageButton.addEventListener('click', () => ctx.changePage(-1));
  nextPageButton.addEventListener('click', () => ctx.changePage(1));
  searchInput.addEventListener('input', ctx.updateRecordsFiltersDebounced);
  recordsColumnFilters.forEach(input => input.addEventListener('input', ctx.updateRecordsFiltersDebounced));
  [recordsDateStart, recordsDateEnd].forEach(input => input.addEventListener('change', ctx.updateRecordsFilters));
  document.getElementById('reset-records-date').addEventListener('click', () => {
    ctx.resetRecordsDateRange();
    ctx.updateRecordsFilters();
  });
  document.querySelector('.records-date-link').addEventListener('click', event => {
    event.preventDefault();
    document.getElementById('filter-more').open = true;
    recordsDateStart.focus();
  });
  nationalitySearch.addEventListener('input', ctx.filterNationalityOptions);
  nationalityOptions.addEventListener('change', event => {
    const checkbox = event.target;
    if (!checkbox.matches('input[data-nationality-option]')) return;
    if (checkbox.checked) selectedNationalities.add(checkbox.value);
    else selectedNationalities.delete(checkbox.value);
    ctx.renderSelectedNationalities();
    ctx.currentPage = 1;
    ctx.renderResponses();
  });
  selectedNationalityContainer.addEventListener('click', event => {
    const removeButton = event.target.closest('[data-remove-nationality]');
    if (!removeButton) return;
    selectedNationalities.delete(removeButton.dataset.removeNationality);
    const checkbox = [...nationalityOptions.querySelectorAll('input[data-nationality-option]')]
      .find(option => option.value === removeButton.dataset.removeNationality);
    if (checkbox) checkbox.checked = false;
    ctx.renderSelectedNationalities();
    ctx.currentPage = 1;
    ctx.renderResponses();
  });
  consultationFilter.addEventListener('change', () => { ctx.currentPage = 1; ctx.loadResponses(); });
  statusFilter?.addEventListener('change', () => { ctx.currentPage = 1; ctx.renderResponses(); });
  uploadFilter?.addEventListener('change', () => { ctx.currentPage = 1; ctx.renderResponses(); });
  recordsQuickFilters.forEach(button => button.addEventListener('click', () => {
    ctx.applyRecordsQuickFilter(button.dataset.recordsQuickFilter);
    ctx.currentPage = 1;
    ctx.renderResponses();
  }));
  selectAllResponses?.addEventListener('change', () => {
    ctx.getFilteredResponses().forEach(response => {
      if (selectAllResponses.checked) selectedResponseIds.add(response.id);
      else selectedResponseIds.delete(response.id);
    });
    ctx.renderResponses();
  });
  initCdcExportLazy();
  ctx.responseBatch = window.AdminResponseBatch?.init({
    format: window.AdminResponseFormat,
    showStatus,
    statusElement: dashboardStatus,
    getSelectedResponses: () => ctx.responses.filter(response => selectedResponseIds.has(response.id)),
    onImported: () => ctx.loadResponses(),
    onDeleted: ids => {
      const removed = new Set(ids);
      ctx.responses = ctx.responses.filter(response => !removed.has(response.id));
      ids.forEach(id => selectedResponseIds.delete(id));
      ctx.renderNationalityOptions();
      ctx.renderResponses();
    }
  });
  ctx.initializeInstitutionSettings();
  ctx.initializeBureauSettings();
  ctx.initializeExternalLinkSettings();
  mapModeControls.forEach(control => control.addEventListener('change', () => { ctx.currentPage = 1; ctx.renderResponses(); }));
  [screeningRangeStart, screeningRangeEnd].forEach(input => {
    input.addEventListener('change', ctx.updateRecordsFilters);
  });
  resetScreeningRangeButton.addEventListener('click', () => {
    ctx.resetScreeningDateRange();
    ctx.updateRecordsFilters();
  });
  taskFilter?.addEventListener('change', () => { ctx.currentPage = 1; ctx.renderResponses(); });
  document.getElementById('place-filter-clear')?.addEventListener('click', () => ctx.selectMapPlace(null));
  closeDialogButton.addEventListener('click', ctx.requestCloseDialog);
  responsePrevButton.addEventListener('click', () => ctx.navigateResponse(-1));
  responseNextButton.addEventListener('click', () => ctx.navigateResponse(1));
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
    ctx.navigateResponse(event.key === 'ArrowLeft' ? -1 : 1);
  });
  ctx.initializeMapToggle();
  ctx.initializeActiveFilters();
  accountProfileForm.addEventListener('submit', ctx.saveAccountProfile);
  screeningPlanForm.addEventListener('submit', ctx.saveScreeningPlan);
  screeningCalendarSubscribeButton?.addEventListener('click', ctx.openCalendarSubscriptionDialog);
  document.addEventListener('open-screening-calendar-subscription', ctx.openCalendarSubscriptionDialog);
  createCalendarFeedButton?.addEventListener('click', ctx.createCalendarFeed);
  copyCalendarFeedUrlButton?.addEventListener('click', ctx.copyCalendarFeedUrl);
  revokeCalendarFeedButton?.addEventListener('click', ctx.revokeCalendarFeed);
  screeningPlanInfoButton.addEventListener('click', () => screeningPlanInfoDialog.showModal());
  screeningPlanInfoDialog.querySelectorAll('[data-close-screening-plan-info]').forEach(button => {
    button.addEventListener('click', () => screeningPlanInfoDialog.close());
  });
  screeningPlanInfoDialog.addEventListener('click', event => {
    if (event.target === screeningPlanInfoDialog) screeningPlanInfoDialog.close();
  });
  refreshScreeningOutlookButton.addEventListener('click', () => ctx.refreshScreeningPlanOutlook(true));
  screenerNumberForm.addEventListener('submit', ctx.saveScreenerNumber);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) ctx.requestCloseDialog();
  });

  const setPaymentOrderLookupAccess = ctx.initializePaymentOrderLookup();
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
  ctx.initRecordsColumns();
  function selectAdminTab(selectedTab) {
    if (selectedTab.hidden || selectedTab.disabled) return;

    adminTabs.forEach(tab => {
      const isSelected = tab === selectedTab;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.tabIndex = isSelected ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !isSelected;
    });
    if (selectedTab.id === 'admin-tab-questionnaire') {
      window.requestAnimationFrame(() => ctx.screeningMap?.invalidateSize());
    }
    // First-open data loads queued via AdminLazy.onPanelFirstOpen flush
    // here (visibility-checked there, so the pre-profile initial
    // selection in showDashboard cannot fire a previous account's work).
    if (typeof CustomEvent === 'function') {
      document.dispatchEvent(new CustomEvent('admin-panel-open', {
        detail: { panelId: selectedTab.getAttribute('aria-controls'), tabId: selectedTab.id }
      }));
    }

    if (selectedTab.id === 'admin-tab-settings') {
      ctx.refreshScreeningPlanOutlook();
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
    await ctx.loadScreenerNumber(data.session);
    if (window.StaffAccess.canAccess(profile, 'questionnaire.read')) {
      await ctx.loadScreeningInstitutions();
      await ctx.loadLocalBureaus();
      await ctx.loadExternalLinks();
      await ctx.loadResponses();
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
    const canReconcile = ctx.canReconcilePayments(profile);
    const accountChanged = dashboard.hidden || ctx.activeUser?.id !== session.user.id;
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
    ctx.activeStaffProfile = profile;
    loginPanel.hidden = true;
    dashboard.hidden = false;
    signOutButton.hidden = false;
    openQuestionnaireButton.hidden = false;
    ctx.activeUser = session.user;
    // Non-critical panel setup must never block the permission gate
    // below: a throw here once left every tab in its initial hidden
    // state, so the nav showed only 篩檢分析/設定 and an empty drawer.
    try { ctx.loadRecordsColumns(); } catch (error) { console.warn(error); }
    const pendingEmail = ctx.activeUser.new_email || '';
    accountNicknameInput.value = profile.nickname || ctx.activeUser.user_metadata?.nickname || '';
    accountEmailInput.value = pendingEmail || ctx.activeUser.email || '';
    accountFullNameInput.value = profile.full_name || '';
    accountPhoneInput.value = profile.phone || '';
    accountNicknameInput.disabled = false;
    accountFullNameInput.disabled = false;
    accountPhoneInput.disabled = false;
    accountEmailInput.disabled = false;
    saveAccountProfileButton.disabled = false;
    accountEmailLabel.textContent = ctx.activeUser.email
      ? `目前登入：${ctx.activeUser.email}${pendingEmail ? `（待確認：${pendingEmail}）` : ''}`
      : '已登入管理員';
    accountProfileStatus.hidden = true;
    try {
      ctx.loadScreeningPlan(ctx.activeUser, profile.approval_status === 'approved' && Boolean(profile.privacy_consent_at));
    } catch (error) { console.warn(error); }

    const hasConsent = Boolean(profile.privacy_consent_at);
    const isApproved = profile.approval_status === 'approved';
    const canRead = isApproved && hasConsent && window.StaffAccess.canAccess(profile, 'questionnaire.read');
    const canEditResponses = canRead && window.StaffAccess.canAccess(profile, 'questionnaire.consultation');
    ctx.responseBatch?.setEnabled(canEditResponses);
    const canManageContent = isApproved && hasConsent && window.StaffAccess.canAccess(profile, 'site_content.manage');
    const canManageStaff = isApproved && hasConsent && window.StaffAccess.canAccess(profile, 'staff.manage');
    const canReceiveCash = isApproved && hasConsent && window.StaffAccess.canAccess(profile, 'accounting.cash.receive');
    // Permission expressions unchanged; finance/volunteer results now
    // hide subtabs, and the merged entry hides when all subtabs do.
    const subAccess = new Map([
      ['admin-subtab-payments', canReceiveCash || canReadAccounting],
      ['admin-subtab-pos', canReceiveCash],
      ['admin-subtab-volunteers', isApproved && hasConsent],
      ['admin-subtab-my-volunteer', isApproved && hasConsent && Boolean(window.VolunteerPortal)],
      ['admin-subtab-reconciliation', isApproved && hasConsent && (profile.account_role === 'administrator' || window.StaffAccess.canAccess(profile, 'inventory.manage'))],
      ['admin-subtab-center', isApproved && hasConsent && (profile.account_role === 'administrator' || window.StaffAccess.canAccess(profile, 'inventory.manage') || window.StaffAccess.canAccess(profile, 'site_content.manage'))],
      ['admin-subtab-commerce', isApproved && hasConsent && (profile.account_role === 'administrator' || canReadAccounting || window.StaffAccess.canAccess(profile, 'inventory.manage'))]
    ]);
    subAccess.forEach((allowed, id) => {
      const button = document.getElementById(id);
      if (button) button.hidden = !allowed;
    });
    const access = new Map([
      ['admin-tab-questionnaire', canRead],
      ['admin-tab-content', canManageContent],
      ['admin-tab-forms', canManageContent],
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
  function showLogin() {
    clearVolunteerPortals();
    ctx.activeStaffProfile = null;
    responseDetails.querySelector(':scope > .payment-reconciliation')?.remove();
    setPaymentOrderLookupAccess(false);
    ctx.responseBatch?.setEnabled(false);
    ctx.screeningPlanEditable = false;
    document.dispatchEvent(new CustomEvent('screening-plan-calendar-change', { detail: null }));
    loginPanel.hidden = false;
    document.getElementById('volunteer-home').hidden = true;
    dashboard.hidden = true;
    signOutButton.hidden = true;
    openQuestionnaireButton.hidden = true;
    ctx.screenerNumberUserId = null;
    ctx.activeUser = null;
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
});
