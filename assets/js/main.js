const taiwanAdminLocations = [
  '基隆市', '臺北市', '新北市', '桃園市', '新竹市', '新竹縣', '苗栗縣',
  '臺中市', '彰化縣', '南投縣', '雲林縣', '嘉義市', '嘉義縣', '臺南市',
  '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣', '其他'
];
let selectedPageLanguage = 'zh-TW';
let requestedPageLanguage = 'zh-TW';
let googleMachineTranslationActive = false;
const screeningPhotos = new Map();
const screeningPhotoJobs = new Map();
const screeningPhotoErrors = new Set();
let screeningKitPicker;
const noSexAnswer = '一年內沒有發生性行為';
const noSexDependentNames = new Set([
  'frequency_condom', 'frequency_closed_relationship', 'closed_relationship_aids',
  'frequency_alcohol', 'frequency_drug', 'frequency_online_dating',
  'frequency_public_dating', 'frequency_sex_service', 'frequency_sex_consumption'
]);

document.addEventListener('DOMContentLoaded', function() {
  initializeQuestionnaireFields();
  const staffSessionReady = initializeStaffSessionIndicator();

  // 初始化 Materialize 元件
  if (window.M) {
    M.Tooltip.init(document.querySelectorAll('.tooltipped'));
    const siteSelects = Array.from(document.querySelectorAll('select'))
      .filter(select => !select.closest('#questionnaire-form') && !select.classList.contains('utility-select'));
    M.FormSelect.init(siteSelects);
  }

  const languageButton = document.getElementById('language-button');
  const languageMenu = document.getElementById('language-menu');
  if (languageButton && languageMenu) {
    languageButton.addEventListener('click', () => {
      const isOpen = !languageMenu.hidden;
      languageMenu.hidden = isOpen;
      languageButton.setAttribute('aria-expanded', String(!isOpen));
    });
    document.addEventListener('click', event => {
      if (!languageMenu.contains(event.target) && !languageButton.contains(event.target)) {
        languageMenu.hidden = true;
        languageButton.setAttribute('aria-expanded', 'false');
      }
    });
  }
  document.querySelectorAll('.language-option').forEach(option => {
    option.addEventListener('click', () => {
      const value = option.dataset.language;
      const langSelect = document.getElementById('language-select');
      if (langSelect) {
        langSelect.value = value;
        langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (languageMenu) {
        languageMenu.hidden = true;
      }
      if (languageButton) {
        languageButton.setAttribute('aria-expanded', 'false');
      }
    });
  });

  // 語言初始化
  const langSelect = document.getElementById("language-select");
  const browserLanguage = (navigator.language || navigator.userLanguage || 'zh-TW').split('-')[0].toLowerCase();
  const languageAliases = {
    zh: 'zh-TW', en: 'en', id: 'id', th: 'th', vi: 'vi', my: 'my', tl: 'tl', km: 'km', bn: 'bn'
  };
  const browserDefaultLanguage = languageAliases[browserLanguage] || 'zh-TW';
  const savedLanguage = localStorage.getItem('site-language');
  const defaultLanguage = localeOrder.includes(savedLanguage)
    ? savedLanguage
    : browserDefaultLanguage;
  if (langSelect) {
    langSelect.value = defaultLanguage;
    langSelect.addEventListener('change', event => {
      setPageLanguage(event.target.value);
    });
  }
  setPageLanguage(defaultLanguage);

  const questionnaireForm = document.getElementById('questionnaire-form');
  if (questionnaireForm) {
    let pendingSubmission;
    let lockedElements = [];
    const lockSubmissionFields = (submitButton, status) => {
      const keepActive = [submitButton, status];
      const lockSiblings = parent => {
        Array.from(parent.children).forEach(child => {
          if (keepActive.includes(child)) return;
          if (keepActive.some(element => child.contains(element))) lockSiblings(child);
          else {
            lockedElements.push([child, child.inert]);
            child.inert = true;
          }
        });
      };
      lockSiblings(questionnaireForm);
      const navigation = document.querySelector('.questionnaire-section-nav');
      if (navigation) {
        lockedElements.push([navigation, navigation.inert]);
        navigation.inert = true;
      }
    };
    const unlockSubmissionFields = () => {
      lockedElements.forEach(([element, inert]) => { element.inert = inert; });
      lockedElements = [];
    };
    const screenerNumberReady = initializeScreenerNumber(questionnaireForm, staffSessionReady);
    applyPreferredScreeningPlace(staffSessionReady);
    initializeQuestionnaire(questionnaireForm);
    initializeAnonymousConsult(questionnaireForm);
    initializeDraftSubmission(questionnaireForm);
    questionnaireForm.addEventListener('submit', async function(event) {
      event.preventDefault();
      const status = document.getElementById('form-status');
      const submitButton = questionnaireForm.querySelector('button[type="submit"]');
      await screenerNumberReady;
      if (submitButton.dataset.submitState === 'sending') return;
      if (!pendingSubmission && !validateScreenerNumber(questionnaireForm)) return;
      if (!pendingSubmission && !screeningKitPicker.validate()) return;
      if (!pendingSubmission && (screeningPhotoJobs.size || screeningPhotoErrors.size)) {
        showFormStatus(status, screeningPhotoJobs.size
          ? '照片仍在壓縮中，請稍候再送出。'
          : '照片處理失敗，請重新選擇或移除照片後再送出。', true);
        return;
      }

      if (!window.questionnaireSupabase) {
        setQuestionnaireSubmitState(submitButton, 'error');
        status.hidden = true;
        return;
      }

      if (!pendingSubmission) {
        const invalidContact = referralContactState.validate();
        if (invalidContact) {
          invalidContact.focus();
          invalidContact.reportValidity();
          return;
        }

        if (!questionnaireForm.checkValidity()) {
          questionnaireForm.reportValidity();
          return;
        }
      }

      setQuestionnaireSubmitState(submitButton, 'sending');
      status.hidden = true;

      try {
        let submission = pendingSubmission;
        if (!submission) {
          const responseData = collectFormData(questionnaireForm);
          screeningKitPicker.collect(responseData);
          const referralContacts = document.getElementById('hiv-positive-referral')?.disabled
            ? []
            : referralContactState.collect();
          if (referralContacts.length) responseData.hiv_positive_contacts = referralContacts;
          const payload = {
            response_data: responseData,
            language: document.documentElement.dataset.contentLanguage || 'zh-TW',
            schema_version: 1,
            status: 'submitted'
          };
          const photos = Array.from(screeningPhotos, ([kind, { blob }]) => [kind, blob]);
          lockSubmissionFields(submitButton, status);
          if (window.SUPABASE_FUNCTION_NAME && (await staffSessionReady).state === 'staff') {
            payload.request_id = crypto.randomUUID();
            pendingSubmission = { payload: JSON.stringify(payload), photos };
          }
          submission = pendingSubmission || { payload: JSON.stringify(payload), photos };
        }
        let error;
        let receipt;
        let body = JSON.parse(submission.payload);
        if (submission.photos.length) {
          body = new FormData();
          body.append('payload', submission.payload);
          submission.photos.forEach(([kind, blob]) => body.append(`photo_${kind}`, blob, `${kind}.jpg`));
        }

        if (window.SUPABASE_FUNCTION_NAME) {
          const result = await window.questionnaireSupabase.functions.invoke(
            window.SUPABASE_FUNCTION_NAME,
            { body }
          );
          error = result.error;
          receipt = result.data;
        } else {
          if (submission.photos.length) throw new Error('Photo upload requires the submit function');
          const result = await SiteData.responses.insert(body);
          error = result.error;
        }

        if (error) {
          throw error;
        }

        pendingSubmission = undefined;
        unlockSubmissionFields();
        questionnaireForm.reset();
        setQuestionnaireSubmitState(submitButton, 'success');
        renderQuestionnairePaymentOrders(receipt?.payment_orders);
        status.hidden = true;
      } catch (error) {
        console.error('問卷送出失敗:', error);
        setQuestionnaireSubmitState(submitButton, 'error');
        if (pendingSubmission) {
          showFormStatus(status, '未收到送出確認。問卷暫時鎖定，請留在此頁重試同一次問卷；若資料已儲存，將取回原訂單。', true);
        } else {
          unlockSubmissionFields();
        }
      } finally {
        if (submitButton.dataset.submitState === 'sending') {
          setQuestionnaireSubmitState(submitButton, 'error');
        }
      }
    });
    const resetSubmitButton = () => {
      if (['success', 'error'].includes(questionnaireForm.querySelector('button[type="submit"]')?.dataset.submitState)) {
        setQuestionnaireSubmitState(questionnaireForm.querySelector('button[type="submit"]'), 'idle');
      }
    };
    questionnaireForm.addEventListener('input', resetSubmitButton);
    questionnaireForm.addEventListener('change', resetSubmitButton);
  }
});

function renderQuestionnairePaymentOrders(orders) {
  const panel = document.getElementById('questionnaire-payment-orders');
  const list = document.getElementById('questionnaire-payment-order-list');
  list.replaceChildren();
  panel.hidden = !Array.isArray(orders) || !orders.length;
  if (panel.hidden) return;

  for (const order of orders) {
    const item = document.createElement('li');
    const title = document.createElement('p');
    title.textContent = `${order.kind === 'hiv' ? 'HIV' : '梅毒'}：${order.method_label} NT$${order.amount}`;
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = '尚未確認付款。';
    const prepare = document.createElement('button');
    prepare.type = 'button';
    prepare.className = 'btn';
    prepare.textContent = '準備付款';
    const link = document.createElement('a');
    link.textContent = '前往 LINE Pay（另開視窗）';
    link.className = 'screening-kit-payment-link';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.hidden = true;

    prepare.addEventListener('click', async () => {
      prepare.disabled = true;
      try {
        let { data, error } = await window.questionnaireSupabase.functions.invoke('screening-payments', {
          body: { order_id: order.id, ...(link.hidden ? {} : { action: 'status' }) }
        });
        if (error) throw error;
        if (link.hidden && data?.status === 'confirmed') {
          ({ data, error } = await window.questionnaireSupabase.functions.invoke('screening-payments', {
            body: { order_id: order.id, action: 'status' }
          }));
          if (error || data?.status !== 'confirmed') throw error || new Error('Payment status unavailable');
        }
        if (data?.status === 'confirmed') {
          status.textContent = data.refunded_amount > 0 ? `付款已確認；已退款 NT$${data.refunded_amount}。` : '已確認付款成功。';
          prepare.hidden = link.hidden = true;
          link.removeAttribute('href');
          return;
        }
        if (!link.hidden && data?.status === 'pending') {
          status.textContent = '尚未查到收款。若您已付款，請勿重複付款，請由工作人員對帳。';
          return;
        }
        const url = window.PaymentMethods.normalizePaymentUrl(data?.checkout_url);
        if (!url) throw new Error('Checkout link unavailable');
        link.href = url;
        link.hidden = false;
        prepare.textContent = '查詢付款狀態';
        status.textContent = '尚未確認付款。請完成付款並依 LINE Pay 畫面指示返回。';
      } catch {
        status.textContent = '目前無法取得付款狀態。問卷已儲存；若可能已付款，請勿重複付款，請由工作人員查核。';
      } finally {
        prepare.disabled = false;
      }
    });
    item.append(title, prepare, ' ', link, status);
    list.append(item);
  }
  panel.focus();
}

/* 匿名諮詢網（hiva.cdc.gov.tw）風險評估第一頁的題目對照 */
function buildAnonymousConsultAnswers(data) {
  const yn = value => (value === 'yes' ? '是 Yes' : value === 'no' ? '否 No' : '');
  const noSex = data.frequency_sex === 'no';
  const skipped = noSexAnswer;
  const dependent = value => (noSex ? skipped : yn(value));
  const partner = noSex ? skipped : data.frequency_closed_relationship === 'none'
    ? '否 No（本站答「沒有固定性伴侶」）'
    : yn(data.frequency_closed_relationship);
  const drug = data.frequency_drug;
  return [
    ['最近一年是否有與他人發生過性行為（肛交、口交或陰道交）？', yn(data.frequency_sex)],
    ['最近一年每次性行為時都有全程使用保險套？', dependent(data.frequency_condom)],
    ['最近一年發生性行為時，是否都是跟固定性伴侶？', noSex ? skipped : partner],
    ['性行為的前後或過程中是否有用酒？', dependent(data.frequency_alcohol)],
    ['性行為的前後或過程中是否有用藥？', dependent(drug)]
  ];
}

function initializeAnonymousConsult(form) {
  const list = document.getElementById('anonymous-consult-answers');
  const copyButton = document.getElementById('anonymous-consult-copy');
  const copyStatus = document.getElementById('anonymous-consult-copy-status');
  if (!list) return;
  const render = () => {
    const rows = buildAnonymousConsultAnswers(collectFormData(form));
    list.replaceChildren(...rows.map(([question, answer]) => {
      const item = document.createElement('li');
      item.textContent = `${question} → ${answer || '（受檢者尚未填答）'}`;
      return item;
    }));
    return rows;
  };
  render();
  form.addEventListener('change', render);
  form.addEventListener('click', event => {
    if (event.target.closest('#handoff-screening-button')) render();
  });
  copyButton?.addEventListener('click', async () => {
    const text = render().map(([question, answer], index) => `${index + 1}. ${question} ${answer}`).join('\n');
    let message = '已複製。';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      message = '無法自動複製，請手動選取上方文字。';
    }
    copyStatus.textContent = message;
    copyStatus.hidden = false;
  });
}

function collectFormData(form) {
  const data = {};

  Array.from(form.elements).forEach(element => {
    if (!element.name || element.matches(':disabled') || element.closest('#screening-kit-picker')) {
      return;
    }

    if (element.type === 'checkbox') {
      if (element.name.endsWith('[]')) {
        const name = element.name.slice(0, -2);
        data[name] ??= [];
        if (element.checked) data[name].push(element.value);
      } else {
        data[element.name] = element.checked;
      }
    } else if (element.type === 'radio') {
      if (!(element.name in data)) {
        data[element.name] = null;
      }
      if (element.checked) {
        data[element.name] = element.value || true;
      }
    } else if (element.tagName === 'SELECT' && element.multiple) {
      data[element.name] = Array.from(element.selectedOptions).map(option => option.value);
    } else {
      data[element.name] = element.value.trim();
    }
  });

  if (data.frequency_sex === 'no') {
    noSexDependentNames.forEach(name => { data[name] = noSexAnswer; });
  }

  return data;
}

function initializeQuestionnaireFields() {
  const birthYear = document.getElementById('birth');
  if (birthYear) {
    const currentYear = new Date().getFullYear();
    for (let year = currentYear; year >= 1900; year -= 1) {
      birthYear.add(new Option(String(year), String(year)));
    }
  }

  initializeLocationPickers(taiwanAdminLocations);
  initializeNationalityPicker();
  initializeScreeningDate();
  initializeScreeningPlace();
  const resetReferralAddressPicker = initializeScreeningPlace('hiv_positive_address', 'hiv-positive-address', 'hiv-positive-address-locate-button');
  const resetReferralContacts = initializeReferralContacts();
  draftContactState.reset = initializeReferralContacts('draft-contact-list', 'draft-contact-add', draftContactState);
  document.getElementById('questionnaire-form')?.addEventListener('reset', draftContactState.reset);
  initializeScreeningInterpretation(resetReferralAddressPicker, resetReferralContacts);
  initializeScreeningPhotos();
}

function initializeScreeningDate() {
  const input = document.getElementById('screening_at');
  if (!input || input.value) return;
  const now = new Date();
  input.value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const referralContactState = { collect: () => [], validate: () => null };
const draftContactState = { collect: () => [], validate: () => null, reset: () => {} };
const maxReferralContacts = 8;

const normalizeInternationalPhone = value => {
  const compact = value.replace(/[\s().-]/g, '');
  return /^09\d{8}$/.test(compact) ? `+886${compact.slice(1)}` : compact;
};

const referralContactRules = {
  mobile: {
    type: 'tel', autocomplete: 'tel', placeholder: '0912345678', maxLength: 20,
    hint: '請輸入 09 開頭的 10 碼手機號碼。',
    error: '手機號碼需為 09 開頭的 10 碼數字。',
    normalize: value => value.replace(/[\s().-]/g, '').replace(/^\+8860?/, '0'),
    test: value => /^09\d{8}$/.test(value)
  },
  landline: {
    type: 'tel', autocomplete: 'tel', placeholder: '035237969', maxLength: 24,
    hint: '請含區碼，例如 035237969；有分機請加 #123。',
    error: '市話需含區碼（共 9–10 碼），分機請以 # 加數字。',
    normalize: value => value.replace(/[\s().-]/g, '').replace(/^\+886/, '0').replace(/分機|ext\.?/i, '#'),
    test: value => /^0[2-8]\d{7,8}(#\d{1,6})?$/.test(value)
  },
  email: {
    type: 'email', autocomplete: 'email', placeholder: 'name@example.com', maxLength: 254,
    hint: '請輸入完整的電子郵件地址。',
    error: '請輸入正確的電子郵件格式，例如 name@example.com。',
    normalize: value => value.replace(/\s/g, ''),
    test: value => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)
  },
  line: {
    type: 'text', autocomplete: 'off', placeholder: 'LINE ID', maxLength: 30,
    hint: '請輸入 LINE ID（4–20 碼英數字、點、底線或連字號）。',
    error: 'LINE ID 需為 4–20 碼英數字、點、底線或連字號。',
    normalize: value => value.replace(/\s/g, ''),
    test: value => /^@?[A-Za-z0-9._-]{4,20}$/.test(value)
  },
  facebook: {
    type: 'text', autocomplete: 'off', placeholder: 'facebook.com/帳號', maxLength: 200,
    hint: '請輸入 Facebook 個人檔案網址，或 5 碼以上的英數字帳號。',
    error: '請輸入 facebook.com 或 fb.com 網址，或英數字帳號（5–50 碼）。',
    normalize: value => value.replace(/\s/g, ''),
    test: value => /^(https?:\/\/)?((www|m|web)\.)?(facebook|fb)\.com\/\S+$/i.test(value) || /^[A-Za-z0-9.]{5,50}$/.test(value)
  },
  instagram: {
    type: 'text', autocomplete: 'off', placeholder: '@帳號', maxLength: 120,
    hint: '請輸入 Instagram 帳號或個人檔案網址。',
    error: 'Instagram 帳號需為 1–30 碼英數字、點或底線，或 instagram.com 網址。',
    normalize: value => value.replace(/\s/g, '').replace(/^@/, ''),
    test: value => /^[A-Za-z0-9._]{1,30}$/.test(value)
      || /^(https?:\/\/)?(www\.)?instagram\.com\/[A-Za-z0-9._]{1,30}\/?(\?.*)?$/i.test(value)
  },
  threads: {
    type: 'text', autocomplete: 'off', placeholder: '@帳號', maxLength: 120,
    hint: '請輸入 Threads 帳號或個人檔案網址。',
    error: 'Threads 帳號需為 1–30 碼英數字、點或底線，或 threads.net 網址。',
    normalize: value => value.replace(/\s/g, '').replace(/^@/, ''),
    test: value => /^[A-Za-z0-9._]{1,30}$/.test(value)
      || /^(https?:\/\/)?(www\.)?threads\.(net|com)\/@?[A-Za-z0-9._]{1,30}\/?(\?.*)?$/i.test(value)
  },
  whatsapp: {
    type: 'tel', autocomplete: 'tel', placeholder: '+886912345678', maxLength: 20,
    hint: '請包含國碼，例如 +886912345678；09 開頭的台灣手機會自動轉換。',
    error: '請輸入含國碼的手機號碼，例如 +886912345678。',
    normalize: normalizeInternationalPhone,
    test: value => /^\+[1-9]\d{7,14}$/.test(value)
  },
  telegram: {
    type: 'text', autocomplete: 'off', placeholder: '@帳號', maxLength: 120,
    hint: '請輸入 Telegram 帳號（5–32 碼）、t.me 網址，或含國碼的手機號碼。',
    error: 'Telegram 帳號需以英文字母開頭（5–32 碼），或輸入 t.me 網址、含國碼的手機號碼。',
    normalize: value => {
      const compact = value.replace(/\s/g, '');
      return /^\+?[\d().-]{8,}$/.test(compact) ? normalizeInternationalPhone(compact) : compact;
    },
    test: value => /^@?[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value)
      || /^(https?:\/\/)?(t|telegram)\.me\/[A-Za-z][A-Za-z0-9_]{4,31}\/?$/i.test(value)
      || /^\+[1-9]\d{7,14}$/.test(value)
  },
  address: {
    maxLength: 240,
    hint: '請輸入完整通訊地址，可從建議清單選擇並在地圖確認。',
    error: '請輸入完整地址（至少 6 個字）。',
    normalize: value => value,
    test: value => value.length >= 6
  }
};

function translateContactRow(row) {
  const translations = i18n[selectedPageLanguage] || i18n['zh-TW'];
  row.querySelectorAll('[data-i18n]').forEach(element => {
    const translation = translations[element.dataset.i18n];
    if (!translation) return;
    element.classList.add('notranslate');
    element.textContent = translation;
    element.lang = selectedPageLanguage;
  });
  row.querySelectorAll('[data-i18n-aria-label]').forEach(element => {
    const translation = translations[element.dataset.i18nAriaLabel];
    if (translation) element.setAttribute('aria-label', translation);
  });
  row.querySelectorAll('[data-i18n-title]').forEach(element => {
    const translation = translations[element.dataset.i18nTitle];
    if (translation) element.title = translation;
  });
}

function initializeReferralContacts(listId = 'hiv-contact-list', addId = 'hiv-contact-add', state = referralContactState) {
  const list = document.getElementById(listId);
  const addButton = document.getElementById(addId);
  const template = document.getElementById('hiv-contact-template');
  if (!list || !addButton || !template) return () => {};

  const appointment = document.getElementById('hiv_positive_appointment');
  if (appointment) {
    const now = new Date();
    appointment.min = `${new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10)}T00:00`;
  }

  let rowCounter = 0;
  const pickers = new Map();
  const rows = () => Array.from(list.children);
  const typeOf = row => row.querySelector('[data-contact-type]').value;
  const ruleKeyOf = row => (typeOf(row) === 'phone' ? row.querySelector('[data-contact-phone-kind]').value : typeOf(row));
  const inputOf = row => row.querySelector(typeOf(row) === 'address' ? '[data-contact-address-input]' : '[data-contact-value]');
  const rawValueOf = row => inputOf(row).value.normalize('NFKC').trim();

  const setHint = (row, message, isError = false) => {
    const hint = row.querySelector('[data-contact-hint]');
    hint.textContent = message;
    hint.classList.toggle('is-error', isError);
    hint.setAttribute('role', isError ? 'alert' : 'note');
  };

  const applyRule = row => {
    const rule = referralContactRules[ruleKeyOf(row)];
    const isAddress = typeOf(row) === 'address';
    row.querySelector('[data-contact-phone-kind]').hidden = typeOf(row) !== 'phone';
    row.querySelector('[data-contact-plain]').hidden = isAddress;
    row.querySelector('[data-contact-address]').hidden = !isAddress;
    if (!isAddress) {
      const input = row.querySelector('[data-contact-value]');
      input.type = rule.type;
      input.maxLength = rule.maxLength;
      input.placeholder = rule.placeholder;
      input.autocomplete = rule.autocomplete;
      input.inputMode = rule.type === 'tel' ? 'tel' : rule.type === 'email' ? 'email' : 'text';
      input.setCustomValidity('');
    } else {
      row.querySelector('[data-contact-address-input]').setCustomValidity('');
    }
    setHint(row, rule.hint);
  };

  const validateRow = row => {
    const input = inputOf(row);
    const rule = referralContactRules[ruleKeyOf(row)];
    const raw = rawValueOf(row);
    input.setCustomValidity('');
    setHint(row, rule.hint);
    if (!raw) return null;
    const value = rule.normalize(raw);
    if (!rule.test(value)) {
      input.setCustomValidity(rule.error);
      setHint(row, rule.error, true);
      return input;
    }
    input.value = value;
    return null;
  };

  const destroyPicker = row => {
    pickers.get(row)?.destroy();
    pickers.delete(row);
  };

  const updateControls = () => {
    const single = list.children.length <= 1;
    list.querySelectorAll('[data-contact-remove]').forEach(button => { button.hidden = single; });
    addButton.disabled = list.children.length >= maxReferralContacts;
  };

  const addRow = (translate = true) => {
    if (list.children.length >= maxReferralContacts) return;
    const row = template.content.firstElementChild.cloneNode(true);
    const prefix = `${listId}-${++rowCounter}`;
    const assign = (selector, id) => { row.querySelector(selector).id = id; };
    assign('[data-contact-address-input]', `${prefix}-input`);
    assign('[data-contact-locate]', `${prefix}-locate`);
    assign('[data-contact-suggestions]', `${prefix}-suggestions`);
    assign('[data-contact-status]', `${prefix}-status`);
    assign('[data-contact-map]', `${prefix}-map`);
    assign('[data-contact-map-canvas]', `${prefix}-map-canvas`);
    assign('[data-contact-info-button]', `${prefix}-info-button`);
    assign('[data-contact-info-popover]', `${prefix}-info-popover`);
    const addressInput = row.querySelector('[data-contact-address-input]');
    addressInput.setAttribute('aria-controls', `${prefix}-suggestions`);
    row.querySelector('[data-contact-info-button]').setAttribute('aria-controls', `${prefix}-info-popover`);
    list.append(row);

    const plainInput = row.querySelector('[data-contact-value]');
    const clearFeedback = () => {
      inputOf(row).setCustomValidity('');
      setHint(row, referralContactRules[ruleKeyOf(row)].hint);
    };

    row.querySelector('[data-contact-type]').addEventListener('change', () => {
      plainInput.value = '';
      addressInput.value = '';
      if (typeOf(row) === 'address') {
        if (!pickers.has(row)) {
          const reset = initializeScreeningPlace(addressInput.id, prefix, `${prefix}-locate`);
          if (reset) pickers.set(row, reset);
        }
      } else {
        destroyPicker(row);
      }
      applyRule(row);
    });
    row.querySelector('[data-contact-phone-kind]').addEventListener('change', () => {
      applyRule(row);
      if (rawValueOf(row)) validateRow(row);
    });
    [plainInput, addressInput].forEach(input => {
      input.addEventListener('input', clearFeedback);
      input.addEventListener('change', () => validateRow(row));
    });
    row.querySelector('[data-contact-remove]').addEventListener('click', () => {
      destroyPicker(row);
      row.remove();
      updateControls();
    });

    applyRule(row);
    updateControls();
    if (translate) translateContactRow(row);
  };

  addButton.addEventListener('click', () => {
    addRow();
    list.lastElementChild?.querySelector('[data-contact-type]').focus();
  });

  const reset = () => {
    rows().forEach(destroyPicker);
    list.replaceChildren();
    addRow();
  };

  state.validate = () => {
    let firstInvalid = null;
    rows().forEach(row => {
      const invalid = validateRow(row);
      if (invalid && !firstInvalid) firstInvalid = invalid;
    });
    return firstInvalid;
  };
  state.collect = () => rows().flatMap(row => {
    const raw = rawValueOf(row);
    if (!raw) return [];
    const type = typeOf(row);
    const entry = { type, value: referralContactRules[ruleKeyOf(row)].normalize(raw) };
    if (type === 'phone') entry.phone_kind = row.querySelector('[data-contact-phone-kind]').value;
    return [entry];
  });

  addRow(false);
  return reset;
}

function initializeScreeningInterpretation(resetReferralAddressPicker, resetReferralContacts) {
  const picker = document.getElementById('screening-kit-picker');
  if (!picker) return;
  screeningKitPicker = window.ScreeningKits.mount(picker, { client: window.questionnaireSupabase, showPaymentLinks: true });
  picker.querySelectorAll('[data-photo-kind]').forEach(field => {
    screeningKitPicker.getPanel(field.dataset.photoKind).append(field);
  });
  const referralField = document.getElementById('hiv-positive-referral');
  const referralInputs = referralField
    ? Array.from(referralField.querySelectorAll('input, textarea, select'))
      .filter(input => !input.closest('.hiv-contact-methods'))
    : [];
  const updatePositiveReferral = () => {
    const showReferral = screeningKitPicker.getResult('hiv') === 'positive';
    const wasVisible = referralField && !referralField.hidden;
    if (referralField) {
      referralField.hidden = !showReferral;
      referralField.disabled = !showReferral;
    }
    if (!showReferral && wasVisible) {
      referralInputs.forEach(input => {
        input.value = '';
      });
      resetReferralAddressPicker?.();
      resetReferralContacts?.();
    }
  };

  picker.addEventListener('change', updatePositiveReferral);
  updatePositiveReferral();

  const form = document.getElementById('questionnaire-form');
  form?.addEventListener('reset', () => {
    window.setTimeout(() => {
      screeningKitPicker.reset();
      updatePositiveReferral();
    }, 0);
  });
}

function initializeScreeningPhotos() {
  const form = document.getElementById('questionnaire-form');
  const fields = Array.from(document.querySelectorAll('.screening-photo-field'));
  if (!form || !fields.length) return;

  const setStatus = (field, message) => {
    const status = field.querySelector('[data-photo-status]');
    status.textContent = message;
    status.hidden = !message;
  };
  const clearPhoto = field => {
    const kind = field.dataset.photoKind;
    screeningPhotoJobs.delete(kind);
    screeningPhotoErrors.delete(kind);
    const entry = screeningPhotos.get(kind);
    if (entry) URL.revokeObjectURL(entry.url);
    screeningPhotos.delete(kind);
    field.querySelector('[data-photo-input]').value = '';
    field.querySelector('[data-photo-preview]').hidden = true;
    field.querySelector('[data-photo-image]').removeAttribute('src');
    setStatus(field, '');
  };
  const syncVisibility = () => {
    fields.forEach(field => {
      const isVisible = screeningKitPicker.getResult(field.dataset.photoKind) === 'positive';
      field.hidden = !isVisible;
      if (!isVisible) clearPhoto(field);
    });
  };

  fields.forEach(field => {
    const input = field.querySelector('[data-photo-input]');
    field.querySelector('[data-photo-pick]').addEventListener('click', () => input.click());
    field.querySelector('[data-photo-clear]').addEventListener('click', () => clearPhoto(field));
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      clearPhoto(field);
      const kind = field.dataset.photoKind;
      const job = {};
      screeningPhotoJobs.set(kind, job);
      field.querySelector('[data-photo-preview]').hidden = false;
      field.querySelector('[data-photo-image]').hidden = true;
      setStatus(field, '正在壓縮照片至 500 KB 以下…');
      try {
        const blob = await window.ScreeningPhoto.compress(file);
        if (screeningPhotoJobs.get(kind) !== job) return;
        const url = URL.createObjectURL(blob);
        screeningPhotos.set(kind, { blob, url });
        field.querySelector('[data-photo-image]').src = url;
        field.querySelector('[data-photo-image]').hidden = false;
        field.querySelector('[data-photo-preview]').hidden = false;
        setStatus(field, `照片已壓縮：${Math.ceil(blob.size / 1000)} KB（上限 500 KB）。`);
      } catch (error) {
        if (screeningPhotoJobs.get(kind) !== job) return;
        screeningPhotoErrors.add(kind);
        setStatus(field, error.message || '無法處理這張照片，請改選另一張。');
      } finally {
        if (screeningPhotoJobs.get(kind) === job) {
          screeningPhotoJobs.delete(kind);
          input.value = '';
        }
      }
    });
  });

  document.getElementById('screening-kit-picker').addEventListener('change', syncVisibility);
  form.addEventListener('reset', () => {
    fields.forEach(clearPhoto);
    window.setTimeout(() => {
      syncVisibility();
    }, 0);
  });
  syncVisibility();
}

async function initializeStaffSessionIndicator() {
  const indicator = document.querySelector('.staff-session-tool');
  const indicatorButton = document.getElementById('staff-session-button');
  const label = document.getElementById('staff-session-status');
  const menu = document.getElementById('staff-session-menu');
  const signoutButton = document.getElementById('staff-signout-button');
  const adminLink = document.getElementById('staff-admin-link');
  const loginForm = document.getElementById('staff-login-form');
  const loginEmail = document.getElementById('staff-login-email');
  const loginPassword = document.getElementById('staff-login-password');
  const loginPasswordField = document.getElementById('staff-login-password-field');
  const loginOtpField = document.getElementById('staff-login-otp-field');
  const loginOtpInput = document.getElementById('staff-login-otp');
  const loginOtpResendButton = document.getElementById('staff-login-otp-resend');
  const loginModeButtons = [...document.querySelectorAll('[data-staff-login-mode]')];
  const loginButton = document.getElementById('staff-login-submit');
  const loginFeedback = document.getElementById('staff-login-feedback');
  if (!indicator || !indicatorButton || !label || !menu) return { state: 'unknown' };
  let loginMode = 'password';
  let otpSentFor = '';

  const translate = (key, fallback) => i18n[selectedPageLanguage]?.[key] || fallback;
  const updateLoginMode = () => {
    const usingOtp = loginMode === 'otp';
    const otpReady = usingOtp && otpSentFor !== '' && otpSentFor === loginEmail.value.trim();
    loginPasswordField.hidden = usingOtp;
    loginPassword.required = !usingOtp;
    loginOtpField.hidden = !otpReady;
    loginOtpInput.required = otpReady;
    loginOtpResendButton.hidden = !otpReady;
    loginModeButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.staffLoginMode === loginMode)));
    const labelNode = [...loginButton.childNodes].find(node => node.nodeType === Node.TEXT_NODE);
    if (labelNode) labelNode.textContent = ` ${!usingOtp ? translate('staff_login', '登入') : otpReady ? translate('staff_verify_otp', '驗證並登入') : translate('staff_send_otp', '寄送驗證碼')}`;
  };

  loginModeButtons.forEach(button => button.addEventListener('click', () => {
    loginMode = button.dataset.staffLoginMode;
    loginFeedback.hidden = true;
    updateLoginMode();
  }));
  loginEmail.addEventListener('input', () => {
    if (otpSentFor && otpSentFor !== loginEmail.value.trim()) {
      otpSentFor = '';
      loginOtpInput.value = '';
      updateLoginMode();
    }
  });

  const sendStaffOtp = async () => {
    if (!loginEmail.reportValidity()) return false;
    const email = loginEmail.value.trim();
    const { error } = await window.StaffAccess.requestEmailOtp(
      window.questionnaireSupabase,
      email,
      `${window.location.origin}${window.location.pathname}`
    );
    if (error) {
      loginFeedback.textContent = window.StaffAccess.otpErrorMessage(error);
      loginFeedback.hidden = false;
      return false;
    }
    otpSentFor = email;
    loginFeedback.textContent = translate('staff_otp_sent', '驗證碼已寄出，請查看信箱。');
    loginFeedback.hidden = false;
    updateLoginMode();
    return true;
  };

  const setState = (state, key, fallback, hasSession = false) => {
    indicator.dataset.state = state;
    label.textContent = i18n[selectedPageLanguage]?.[key] || fallback;
    if (loginForm) loginForm.hidden = state !== 'signed-out';
    if (adminLink) adminLink.hidden = !['signed-in', 'unbound'].includes(state);
    if (signoutButton) signoutButton.hidden = !hasSession;
  };

  if (!indicator.dataset.ready) {
    indicatorButton.addEventListener('click', () => {
      const isOpen = !menu.hidden;
      menu.hidden = isOpen;
      indicatorButton.setAttribute('aria-expanded', String(!isOpen));
    });
    document.addEventListener('click', event => {
      if (!indicator.contains(event.target)) {
        menu.hidden = true;
        indicatorButton.setAttribute('aria-expanded', 'false');
      }
    });
    indicatorButton.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        menu.hidden = true;
        indicatorButton.setAttribute('aria-expanded', 'false');
        indicatorButton.focus();
      }
    });
    indicator.dataset.ready = 'true';
  }

  if (signoutButton && window.questionnaireSupabase) {
    signoutButton.addEventListener('click', async () => {
      try {
        await window.questionnaireSupabase.auth.signOut();
        if (menu) menu.hidden = true;
        window.location.reload();
      } catch (error) {
        console.error('登出失敗', error);
      }
    });
  }

  if (loginForm && window.questionnaireSupabase) {
    loginForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!loginForm.reportValidity()) return;

      loginFeedback.hidden = true;
      loginButton.disabled = true;
      try {
        const email = loginEmail.value.trim();
        let error;
        if (loginMode === 'otp' && (!otpSentFor || otpSentFor !== email)) {
          await sendStaffOtp();
          return;
        }
        if (loginMode === 'otp') {
          ({ error } = await window.StaffAccess.verifyEmailOtp(window.questionnaireSupabase, email, loginOtpInput.value));
        } else {
          ({ error } = await window.questionnaireSupabase.auth.signInWithPassword({
            email,
            password: loginPassword.value
          }));
        }
        if (error) {
          loginFeedback.textContent = loginMode === 'otp'
            ? window.StaffAccess.otpErrorMessage(error, true)
            : '登入失敗，請確認帳號與密碼。';
          loginFeedback.hidden = false;
          return;
        }
        loginPassword.value = '';
        loginOtpInput.value = '';
        window.location.reload();
      } catch {
        loginFeedback.textContent = '目前無法連線登入服務，請稍後再試。';
        loginFeedback.hidden = false;
      } finally {
        loginButton.disabled = false;
        updateLoginMode();
      }
    });
    loginOtpResendButton.addEventListener('click', async () => {
      loginOtpResendButton.disabled = true;
      try {
        await sendStaffOtp();
      } catch {
        loginFeedback.textContent = '目前無法寄送驗證碼，請稍後重試。';
        loginFeedback.hidden = false;
      } finally {
        loginOtpResendButton.disabled = false;
      }
    });
    updateLoginMode();
  }

  if (!window.questionnaireSupabase) {
    setState('error', 'staff_status_error', '無法確認登入狀態');
    return { state: 'error' };
  }

  setState('checking', 'staff_status_checking', '確認工作人員登入狀態');
  let sessionData;
  let sessionError;
  try {
    ({ data: sessionData, error: sessionError } = await window.questionnaireSupabase.auth.getSession());
  } catch (error) {
    sessionError = error;
  }

  if (sessionError) {
    setState('error', 'staff_status_error', '無法確認登入狀態');
    return { state: 'error' };
  }
  if (!sessionData.session) {
    setState('signed-out', 'staff_status_signed_out', '工作人員未登入');
    return { state: 'signed-out' };
  }

  try {
    const { data: profile, error } = await SiteData.profiles.fetchOwn(sessionData.session.user.id, SiteData.profiles.columns.screenerAccess);

    if (error) {
      setState('error', 'staff_status_error', '無法確認工作人員權限', true);
      return { state: 'error', session: sessionData.session };
    }
    if (!profile || profile.approval_status !== 'approved' || !profile.privacy_consent_at) {
      setState('not-staff', 'staff_status_not_authorized', '目前帳號不是授權工作人員', true);
      return { state: 'not-staff', session: sessionData.session };
    }

    const screenerNumber = String(profile.screener_number || '').trim();
    if (!screenerNumber) {
      setState('unbound', 'staff_status_unbound', '工作人員已登入，編號尚未綁定', true);
      return { state: 'unbound', session: sessionData.session };
    }

    setState('signed-in', 'staff_status_signed_in', '工作人員已登入', true);
    return {
      state: 'staff',
      session: sessionData.session,
      screenerNumber,
      screeningPreferences: sessionData.session.user.user_metadata?.screening_preferences || null
    };
  } catch {
    setState('error', 'staff_status_error', '無法確認工作人員權限', true);
    return { state: 'error', session: sessionData.session };
  }
}

async function initializeScreenerNumber(form, staffSessionReady) {
  const input = form.querySelector('#screener');
  const status = document.getElementById('screener-status');
  if (!input || !window.questionnaireSupabase) return;

  form.addEventListener('reset', () => {
    window.setTimeout(() => {
      if (input.dataset.bindingReady === 'true') {
        input.value = input.dataset.boundScreenerNumber || '';
      }
    }, 0);
  });

  const staffState = await staffSessionReady;
  if (staffState.state === 'signed-out') return;
  input.dataset.accountBindingRequired = 'true';
  input.dataset.bindingReady = 'false';
  input.readOnly = true;
  input.value = '';

  if (staffState.state !== 'staff') {
    const messages = {
      unbound: '此帳號尚未綁定篩檢員編號。請先至管理後台完成綁定。',
      'not-staff': '目前登入帳號未列入工作人員名單，無法完成篩檢。',
      error: '無法確認工作人員登入狀態，請重新整理或聯絡管理員。'
    };
    setScreenerNumberStatus(status, messages[staffState.state] || messages.error, true);
    return;
  }

  input.readOnly = false;
  input.value = staffState.screenerNumber;
  input.dataset.bindingReady = 'true';
  input.dataset.boundScreenerNumber = staffState.screenerNumber;
  setScreenerNumberStatus(status, `已自動帶入篩檢員編號（可修改）：${staffState.screenerNumber}`);
}

function validateScreenerNumber(form) {
  const input = form.querySelector('#screener');
  const status = document.getElementById('screener-status');
  const hasNumber = Boolean(input?.value.trim());
  const accountBindingReady = input?.dataset.accountBindingRequired !== 'true'
    || input.dataset.bindingReady === 'true';

  if (hasNumber && accountBindingReady) return true;

  const message = !hasNumber
    ? '篩檢員編號為必填，請先完成綁定或填寫編號。'
    : '此登入帳號尚未綁定篩檢員編號，請先至管理後台完成設定。';
  setScreenerNumberStatus(status, message, true);
  input?.focus();
  return false;
}

function setScreenerNumberStatus(status, message, isError = false) {
  if (!status) return;
  status.textContent = message;
  status.setAttribute('role', isError ? 'alert' : 'status');
  status.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  status.hidden = !message;
}

function applyPreferredScreeningPlace(staffSessionReady) {
  const input = document.getElementById('screening_place');
  const status = document.getElementById('screening-place-status');
  if (!input) return;
  staffSessionReady.then(staffState => {
    const preferences = staffState.screeningPreferences;
    if (staffState.state !== 'staff' || !preferences || input.value.trim()) return;

    const rules = Array.isArray(preferences.rules)
      ? preferences.rules
      : preferences.place && Array.isArray(preferences.weekdays)
        ? [{
          frequency: 'weekly',
          weekdays: preferences.weekdays,
          place: preferences.place,
          startTime: preferences.startTime,
          endTime: preferences.endTime
        }]
        : [];
    if (!rules.length) return;

    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Taipei', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date()).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    const weekdayNumbers = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const currentMinutes = Number(parts.hour) * 60 + Number(parts.minute);
    const weekday = weekdayNumbers[parts.weekday];
    const dayOfMonth = Number(parts.day);
    const daysInMonth = new Date(Date.UTC(Number(parts.year), Number(parts.month), 0)).getUTCDate();
    const matchingRules = rules.filter(rule => {
      if (!rule.place?.label || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.startTime || '')
        || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rule.endTime || '')
        || rule.startTime >= rule.endTime) return false;
      const startMinutes = Number(rule.startTime.slice(0, 2)) * 60 + Number(rule.startTime.slice(3, 5));
      const endMinutes = Number(rule.endTime.slice(0, 2)) * 60 + Number(rule.endTime.slice(3, 5));
      if (currentMinutes < startMinutes || currentMinutes >= endMinutes) return false;
      if (rule.frequency === 'weekly') {
        return Array.isArray(rule.weekdays) && rule.weekdays.includes(weekday);
      }
      if (rule.frequency !== 'monthly' || Number(rule.weekday) !== weekday) return false;
      if (Number(rule.ordinal) === -1) return dayOfMonth + 7 > daysInMonth;
      return Number.isInteger(Number(rule.ordinal))
        && Math.floor((dayOfMonth - 1) / 7) + 1 === Number(rule.ordinal);
    });
    const matchingPlaces = new Map(matchingRules.map(rule => [
      `${rule.place.label}|${rule.place.coordinates?.join(',') || ''}`,
      rule.place
    ]));
    if (matchingPlaces.size !== 1) return;

    const place = [...matchingPlaces.values()][0];
    input.value = place.label;
    const coordinatesInput = document.getElementById('screening_place_coordinates');
    if (coordinatesInput) {
      const coordinates = place.coordinates;
      coordinatesInput.value = Array.isArray(coordinates) && coordinates.length === 2
        && coordinates.every(Number.isFinite)
        && Math.abs(coordinates[0]) <= 180 && Math.abs(coordinates[1]) <= 90
        ? coordinates.map(value => value.toFixed(6)).join(',')
        : '';
    }
    if (status) {
      status.textContent = '已依目前日期與時段帶入常用地點；你仍可修改。';
      status.hidden = false;
    }
  }).catch(() => {});
}

function initializeScreeningPlace(inputId = 'screening_place', idPrefix = 'screening-place', locateButtonId = 'screening-locate-button') {
  const input = document.getElementById(inputId);
  const locateButton = document.getElementById(locateButtonId);
  const coordinatesInput = document.getElementById(`${inputId}_coordinates`);
  const suggestions = document.getElementById(`${idPrefix}-suggestions`);
  const status = document.getElementById(`${idPrefix}-status`);
  const map = document.getElementById(`${idPrefix}-map`);
  const mapCanvas = document.getElementById(`${idPrefix}-map-canvas`);
  const infoButton = document.getElementById(`${idPrefix}-info-button`);
  const infoPopover = document.getElementById(`${idPrefix}-info-popover`);
  if (!input || !locateButton || !suggestions || !status || !map || !mapCanvas || !infoButton || !infoPopover) return;
  let localPlaces = [];
  try {
    localPlaces = JSON.parse(document.getElementById('screening-place-local-data')?.textContent || '[]');
  } catch {
    localPlaces = [];
  }

  let currentPosition = null;
  let debounceTimer = null;
  let nominatimTimer = null;
  let photonRequest = null;
  let nominatimRequest = null;
  let searchRevision = 0;
  let locationRevision = 0;
  let lastLocatedLabel = '';
  let leafletMap = null;
  let placeMarker = null;
  const infoContainer = infoButton.parentElement;
  let infoPointerType = 'mouse';

  const showLocationError = message => {
    status.textContent = message;
    status.hidden = false;
  };

  const clearLocationError = () => {
    status.textContent = '';
    status.hidden = true;
  };

  const setInfoOpen = isOpen => {
    infoPopover.hidden = !isOpen;
    infoButton.setAttribute('aria-expanded', String(isOpen));
  };

  const featureLabel = feature => {
    const properties = feature?.properties || {};
    const parts = [properties.name, properties.housenumber, properties.street, properties.district, properties.city, properties.county, properties.state]
      .map(value => String(value || '').trim())
      .filter((value, index, values) => value && values.indexOf(value) === index);
    return parts.join('、');
  };

  const reverseGeocode = async coordinates => {
    const [longitude, latitude] = coordinates || [];
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';
    try {
      const params = new URLSearchParams({ lat: String(latitude), lon: String(longitude) });
      const response = await fetch(`https://photon.komoot.io/reverse?${params}`);
      if (response.ok) {
        const result = await response.json();
        const label = featureLabel(result.features?.[0]);
        if (label) return label;
      }
    } catch {
    }
    try {
      const params = new URLSearchParams({
        lat: String(latitude),
        lon: String(longitude),
        format: 'jsonv2',
        addressdetails: '1',
        'accept-language': 'zh-TW'
      });
      const response = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`);
      if (!response.ok) return '';
      return nominatimLabel(await response.json());
    } catch {
      return '';
    }
  };

  // 儲存選定地點的座標，讓後台熱區不必只靠文字比對。
  let coordinatesLabel = '';
  const syncCoordinates = () => {
    if (!coordinatesInput) return;
    coordinatesInput.value = currentPosition && input.value.trim()
      ? currentPosition.map(value => Number(value).toFixed(6)).join(',')
      : '';
    coordinatesLabel = input.value;
  };

  const chooseMapPoint = async coordinates => {
    const revision = ++locationRevision;
    currentPosition = coordinates;
    input.value = `${coordinates[1].toFixed(5)}, ${coordinates[0].toFixed(5)}`;
    lastLocatedLabel = input.value;
    syncCoordinates();
    const label = await reverseGeocode(coordinates);
    if (revision !== locationRevision) return;
    if (label) {
      input.value = label;
      lastLocatedLabel = label;
      syncCoordinates();
    }
  };

  const showMap = coordinates => {
    const [longitude, latitude] = coordinates || [];
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    map.hidden = false;
    if (!window.L) {
      // Leaflet loads lazily (#109 工作包4): entering step 4 preloads
      // it, and picking a place before it arrives waits here instead.
      // A failed load is evicted by LazyLibs, so the next pick retries;
      // the chosen place and coordinates are already recorded either way.
      window.LazyLibs?.ensure('leaflet')
        .then(() => { if (!map.hidden) showMap(coordinates); })
        .catch(() => {});
      return;
    }
    if (!leafletMap) {
      leafletMap = window.L.map(mapCanvas, { scrollWheelZoom: false }).setView([latitude, longitude], 16);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      }).addTo(leafletMap);
      placeMarker = window.L.marker([latitude, longitude], { draggable: true }).addTo(leafletMap);
      const updateFromMap = position => chooseMapPoint([position.lng, position.lat]);
      placeMarker.on('dragend', () => updateFromMap(placeMarker.getLatLng()));
      leafletMap.on('click', event => {
        placeMarker.setLatLng(event.latlng);
        updateFromMap(event.latlng);
      });
    } else {
      leafletMap.setView([latitude, longitude], 16);
      placeMarker.setLatLng([latitude, longitude]);
    }
    window.requestAnimationFrame(() => leafletMap.invalidateSize());
  };

  const closeSuggestions = () => {
    suggestions.hidden = true;
    input.setAttribute('aria-expanded', 'false');
  };

  const renderSuggestions = places => {
    suggestions.replaceChildren();
    places.forEach(place => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'screening-place-option';
      option.setAttribute('role', 'option');
      const label = document.createElement('span');
      label.className = 'screening-place-option-name';
      label.textContent = place.label;
      const source = document.createElement('small');
      source.className = 'screening-place-option-source';
      source.textContent = place.sources.join(' + ');
      option.append(label, source);
      option.addEventListener('pointerdown', event => event.preventDefault());
      option.addEventListener('click', () => {
        locationRevision += 1;
        input.value = place.label;
        lastLocatedLabel = '';
        currentPosition = place.coordinates;
        if (currentPosition) showMap(currentPosition);
        syncCoordinates();
        clearLocationError();
        closeSuggestions();
      });
      suggestions.append(option);
    });
    suggestions.hidden = suggestions.childElementCount === 0;
    input.setAttribute('aria-expanded', String(!suggestions.hidden));
  };

  const photonPlacesFrom = features => features.map(feature => ({
    label: featureLabel(feature),
    coordinates: feature.geometry?.coordinates,
    sources: ['Photon']
  })).filter(place => place.label && place.coordinates?.length === 2);

  const nominatimLabel = item => {
    const address = item.address || {};
    const street = [address.road, address.house_number].filter(Boolean).join(' ');
    const parts = [item.name, street, address.neighbourhood, address.suburb,
      address.city || address.town || address.village || address.municipality,
      address.county, address.state]
      .map(value => String(value || '').trim())
      .filter((value, index, values) => value && values.indexOf(value) === index);
    return parts.join('、') || item.display_name || '';
  };

  const nominatimPlacesFrom = items => items.map(item => ({
    label: nominatimLabel(item),
    coordinates: [Number(item.lon), Number(item.lat)],
    sources: ['Nominatim']
  })).filter(place => place.label && place.coordinates.every(Number.isFinite));

  const localPlacesFor = query => {
    const normalizedQuery = query.toLocaleLowerCase().replace(/[\s、,，.-]/g, '');
    if (normalizedQuery.length < 2) return [];
    return localPlaces.filter(place => [place.name, place.label,
      ...(Array.isArray(place.aliases) ? place.aliases : [])].some(alias =>
      String(alias || '').toLocaleLowerCase().replace(/[\s、,，.-]/g, '').includes(normalizedQuery)
    )).map(place => ({
      label: place.label || place.name,
      coordinates: place.coordinates.map(Number),
      // Tolerate a hand-edited scalar sources value instead of breaking search.
      sources: Array.isArray(place.sources) ? place.sources : [place.sources || '在地地標']
    }));
  };

  const mergePlaces = (photonPlaces, nominatimPlaces, localCandidates = []) => {
    const merged = photonPlaces.map(place => ({ ...place, sources: [...place.sources] }));
    [...nominatimPlaces, ...localCandidates].forEach(place => {
      const key = place.label.toLocaleLowerCase().replace(/[\s、,，.-]/g, '');
      const nameKey = place.label.split('、')[0].toLocaleLowerCase().replace(/[\s,，.-]/g, '');
      const matchingPlace = merged.find(candidate => {
        const distance = Math.hypot(
            (candidate.coordinates[1] - place.coordinates[1]) * 111000,
            (candidate.coordinates[0] - place.coordinates[0]) * 111000 * Math.cos(place.coordinates[1] * Math.PI / 180)
          );
        const localMatch = (candidate.sources.includes('在地地標') || place.sources.includes('在地地標')) && distance < 80;
        return candidate.label.toLocaleLowerCase().replace(/[\s、,，.-]/g, '') === key
          || localMatch
          || (candidate.label.split('、')[0].toLocaleLowerCase().replace(/[\s,，.-]/g, '') === nameKey && distance < 80);
      });
      if (matchingPlace) {
        matchingPlace.sources = [...new Set([...matchingPlace.sources, ...place.sources])];
        if (place.sources.includes('在地地標')) {
          matchingPlace.label = place.label;
          matchingPlace.coordinates = place.coordinates;
        }
      }
      else merged.push(place);
    });
    return merged.slice(0, 8);
  };

  const searchPlaces = async query => {
    const revision = ++searchRevision;
    clearTimeout(nominatimTimer);
    photonRequest?.abort();
    nominatimRequest?.abort();
    if (query.length < 2) {
      closeSuggestions();
      return;
    }
    let photonPlaces = [];
    let nominatimPlaces = [];
    const localCandidates = localPlacesFor(query);
    renderSuggestions(mergePlaces(photonPlaces, nominatimPlaces, localCandidates));
    photonRequest = new AbortController();
    const params = new URLSearchParams({ q: query, limit: '6' });
    const searchOrigin = currentPosition || [120.9718535, 24.8035879];
    params.set('lon', String(searchOrigin[0]));
    params.set('lat', String(searchOrigin[1]));
    const photonLookup = (async () => {
      try {
        const response = await fetch(`https://photon.komoot.io/api/?${params}`, { signal: photonRequest.signal });
        if (response.ok && revision === searchRevision) {
          const result = await response.json();
          photonPlaces = photonPlacesFrom(result.features || []);
          renderSuggestions(mergePlaces(photonPlaces, nominatimPlaces, localCandidates));
        }
      } catch (error) {
        if (error.name !== 'AbortError' && revision === searchRevision) closeSuggestions();
      }
    })();

    nominatimTimer = setTimeout(async () => {
      nominatimRequest = new AbortController();
      const params = new URLSearchParams({
        q: query,
        format: 'jsonv2',
        addressdetails: '1',
        limit: '6',
        countrycodes: 'tw',
        'accept-language': 'zh-TW'
      });
      try {
        const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { signal: nominatimRequest.signal });
        if (!response.ok || revision !== searchRevision) return;
        nominatimPlaces = nominatimPlacesFrom(await response.json());
        renderSuggestions(mergePlaces(photonPlaces, nominatimPlaces, localCandidates));
      } catch (error) {
        if (error.name !== 'AbortError' && revision === searchRevision && photonPlaces.length) {
          renderSuggestions(photonPlaces);
        }
      }
    }, 1200);
    await photonLookup;
  };

  input.addEventListener('input', () => {
    locationRevision += 1;
    if (input.value !== lastLocatedLabel) lastLocatedLabel = '';
    if (coordinatesInput && input.value !== coordinatesLabel) coordinatesInput.value = '';
    clearTimeout(nominatimTimer);
    photonRequest?.abort();
    nominatimRequest?.abort();
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => searchPlaces(input.value.trim()), 350);
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' && !suggestions.hidden) {
      event.preventDefault();
      suggestions.querySelector('button')?.focus();
    } else if (event.key === 'Escape') closeSuggestions();
  });
  input.addEventListener('focus', () => {
    if (currentPosition) showMap(currentPosition);
  });

  locateButton.addEventListener('click', () => {
    const revision = ++locationRevision;
    if (!navigator.geolocation) {
      showLocationError('此瀏覽器不支援定位，請直接輸入地點。');
      return;
    }
    clearLocationError();
    locateButton.disabled = true;
    navigator.geolocation.getCurrentPosition(position => {
      locateButton.disabled = false;
      if (revision !== locationRevision) return;
      const coordinates = [position.coords.longitude, position.coords.latitude];
      showMap(coordinates);
      chooseMapPoint(coordinates);
    }, error => {
      locateButton.disabled = false;
      if (revision !== locationRevision) return;
      showLocationError(error.code === 1
        ? '未取得定位權限，仍可直接輸入或搜尋地點。'
        : '目前無法取得位置，請直接輸入或搜尋地點。');
    }, { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 });
  });

  infoContainer.addEventListener('pointerenter', event => {
    if (event.pointerType === 'mouse') setInfoOpen(true);
  });
  infoContainer.addEventListener('pointerleave', event => {
    if (event.pointerType === 'mouse') setInfoOpen(false);
  });
  infoButton.addEventListener('pointerdown', event => {
    infoPointerType = event.pointerType;
  });
  infoButton.addEventListener('focus', () => setInfoOpen(true));
  infoButton.addEventListener('click', event => {
    if (infoPointerType === 'touch' || infoPointerType === 'pen') {
      setInfoOpen(infoPopover.hidden);
    } else if (event.detail === 0) {
      setInfoOpen(true);
    }
  });
  const onDocumentKeydown = event => {
    if (event.key === 'Escape') {
      closeSuggestions();
      setInfoOpen(false);
    }
  };
  const onDocumentPointerdown = event => {
    if (!input.contains(event.target) && !suggestions.contains(event.target)) closeSuggestions();
    if (!infoContainer.contains(event.target)) setInfoOpen(false);
  };
  document.addEventListener('keydown', onDocumentKeydown);
  document.addEventListener('pointerdown', onDocumentPointerdown);

  const reset = () => {
    clearTimeout(debounceTimer);
    clearTimeout(nominatimTimer);
    photonRequest?.abort();
    nominatimRequest?.abort();
    searchRevision += 1;
    locationRevision += 1;
    locateButton.disabled = false;
    currentPosition = null;
    lastLocatedLabel = '';
    if (coordinatesInput) coordinatesInput.value = '';
    closeSuggestions();
    clearLocationError();
    map.hidden = true;
    setInfoOpen(false);
  };
  const form = input.form;
  form?.addEventListener('reset', reset);
  // 動態新增／移除的欄位需要解除全域監聽並釋放地圖。
  reset.destroy = () => {
    reset();
    form?.removeEventListener('reset', reset);
    document.removeEventListener('keydown', onDocumentKeydown);
    document.removeEventListener('pointerdown', onDocumentPointerdown);
    leafletMap?.remove();
    leafletMap = null;
  };
  return reset;
}

function initializeLocationPickers(locations) {
  ['hometown', 'residence'].forEach(inputId => {
    const input = document.getElementById(inputId);
    if (!input) return;

    const listbox = document.createElement('div');
    listbox.id = `${inputId}-options`;
    listbox.className = 'location-options';
    listbox.setAttribute('role', 'listbox');
    listbox.hidden = true;
    document.body.append(listbox);

    let activeIndex = -1;
    const getOptions = () => Array.from(listbox.querySelectorAll('[role="option"]'));
    const close = () => {
      listbox.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      activeIndex = -1;
    };
    const positionListbox = () => {
      if (listbox.hidden) return;
      const rect = input.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom - 8;
      const spaceAbove = rect.top - 8;
      const openAbove = spaceBelow < 180 && spaceAbove > spaceBelow;
      const availableSpace = openAbove ? spaceAbove : spaceBelow;
      const maxHeight = Math.max(96, Math.min(240, availableSpace));
      listbox.style.left = `${rect.left}px`;
      listbox.style.width = `${rect.width}px`;
      listbox.style.maxHeight = `${maxHeight}px`;
      listbox.style.top = openAbove ? `${Math.max(8, rect.top - maxHeight - 4)}px` : `${rect.bottom + 4}px`;
    };
    const choose = value => {
      input.value = value;
      input.setCustomValidity('');
      input.dispatchEvent(new Event('change', { bubbles: true }));
      close();
    };
    const render = query => {
      const normalizedQuery = query.trim().toLocaleLowerCase();
      const matches = locations.filter(location => location.toLocaleLowerCase().includes(normalizedQuery));
      listbox.replaceChildren();
      activeIndex = -1;
      matches.forEach((location, index) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.id = `${inputId}-option-${index}`;
        option.className = 'location-option';
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.textContent = location;
        option.addEventListener('pointerdown', event => event.preventDefault());
        option.addEventListener('click', () => choose(location));
        listbox.append(option);
      });
      if (!matches.length) {
        const emptyMessage = document.createElement('span');
        emptyMessage.className = 'location-no-results';
        emptyMessage.textContent = '沒有符合的縣市';
        listbox.append(emptyMessage);
      }
      listbox.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      positionListbox();
    };

    input.addEventListener('focus', () => render(input.value));
    input.addEventListener('pointerdown', () => render(input.value));
    input.addEventListener('input', () => {
      input.setCustomValidity('');
      render(input.value);
    });
    input.addEventListener('change', close);
    input.addEventListener('keydown', event => {
      const options = getOptions();
      if (event.key === 'Escape') close();
      else if (event.key === 'ArrowDown' && options.length) {
        event.preventDefault();
        activeIndex = Math.min(activeIndex + 1, options.length - 1);
      } else if (event.key === 'ArrowUp' && options.length) {
        event.preventDefault();
        activeIndex = Math.max(activeIndex - 1, 0);
      } else if (event.key === 'Enter' && !listbox.hidden && activeIndex >= 0) {
        event.preventDefault();
        choose(options[activeIndex].textContent);
        return;
      } else return;

      options.forEach((option, index) => {
        const isActive = index === activeIndex;
        option.classList.toggle('is-active', isActive);
        option.setAttribute('aria-selected', String(isActive));
      });
      if (activeIndex >= 0) input.setAttribute('aria-activedescendant', options[activeIndex].id);
      else input.removeAttribute('aria-activedescendant');
    });
    document.addEventListener('pointerdown', event => {
      if (!input.contains(event.target) && !listbox.contains(event.target)) close();
    });
    window.addEventListener('resize', positionListbox);
    window.addEventListener('scroll', positionListbox, true);
  });
}

function initializeNationalityPicker() {
  const options = document.getElementById('nationality-options');
  const search = document.getElementById('nationality-search');
  if (!options || !search) return;

  const countryCodes = `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW`.split(/\s+/);
  const restrictedDualCitizenship = new Set([
    'AE', 'AF', 'AT', 'BH', 'BN', 'CN', 'ID', 'IN', 'IR', 'JP', 'KW', 'LA',
    'MM', 'MY', 'NP', 'OM', 'QA', 'SA', 'SG', 'VN'
  ]);
  const regionNames = new Intl.DisplayNames(['zh-TW'], { type: 'region' });

  countryCodes.forEach(code => {
    const countryName = regionNames.of(code) || code;
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    const text = document.createElement('span');
    checkbox.type = 'checkbox';
    checkbox.name = 'nationality[]';
    checkbox.value = code;
    checkbox.dataset.nationalityName = countryName;
    text.textContent = countryName;
    label.dataset.searchText = `${countryName} ${code}`.toLocaleLowerCase();
    label.append(checkbox, text);
    options.append(label);
  });

  const selectedContainer = document.getElementById('nationality-selected');
  const message = document.getElementById('nationality-message');
  const updateSelected = () => {
    selectedContainer.replaceChildren();
    options.querySelectorAll('input:checked').forEach(checkbox => {
      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'selected-value';
      removeButton.dataset.removeNationality = checkbox.value;
      removeButton.setAttribute('aria-label', `移除國籍 ${checkbox.dataset.nationalityName}`);
      removeButton.textContent = `${checkbox.dataset.nationalityName} ×`;
      selectedContainer.append(removeButton);
    });
  };
  let nationalityTouched = false;
  let suggestedNationalityCode = null;
  const languageRegions = { zh: 'TW', en: 'US', id: 'ID', th: 'TH', vi: 'VN', my: 'MM', tl: 'PH', km: 'KH', bn: 'BD' };
  const suggestNationality = language => {
    if (nationalityTouched) return;
    if (suggestedNationalityCode) {
      const previousSuggestion = options.querySelector(`input[value="${suggestedNationalityCode}"]`);
      if (previousSuggestion) previousSuggestion.checked = false;
    }
    suggestedNationalityCode = null;

    const selectedLanguage = String(language || '').toLowerCase();
    const languageCode = selectedLanguage.split('-')[0];
    const explicitRegion = selectedLanguage.split('-')[1]?.toUpperCase();
    let browserLocale;
    try { browserLocale = new Intl.Locale(navigator.language || 'zh-TW'); } catch { browserLocale = null; }
    const browserRegion = browserLocale?.region?.toUpperCase();
    const region = explicitRegion && countryCodes.includes(explicitRegion)
      ? explicitRegion
      : browserLocale?.language === languageCode && countryCodes.includes(browserRegion)
        ? browserRegion
        : languageRegions[languageCode];
    const checkbox = region && options.querySelector(`input[value="${region}"]`);
    if (!checkbox) {
      updateSelected();
      return;
    }
    checkbox.checked = true;
    suggestedNationalityCode = region;
    updateSelected();
  };

  document.addEventListener('site-language-change', event => suggestNationality(event.detail?.language));

  search.addEventListener('input', () => {
    const query = search.value.trim().toLocaleLowerCase();
    options.querySelectorAll('label').forEach(label => {
      label.hidden = query !== '' && !label.dataset.searchText.includes(query);
    });
  });

  options.addEventListener('change', event => {
    const checkbox = event.target;
    if (checkbox.type !== 'checkbox') return;
    nationalityTouched = true;
    const exclusiveSelected = Array.from(options.querySelectorAll('input:checked'))
      .find(item => item !== checkbox && restrictedDualCitizenship.has(item.value));
    if (checkbox.checked && restrictedDualCitizenship.has(checkbox.value)) {
      options.querySelectorAll('input:checked').forEach(item => {
        if (item !== checkbox) item.checked = false;
      });
      message.textContent = `${checkbox.dataset.nationalityName} 已設為唯一國籍。`;
    } else if (checkbox.checked && exclusiveSelected) {
      checkbox.checked = false;
      message.textContent = `請先移除 ${exclusiveSelected.dataset.nationalityName}，再選擇其他國籍。`;
    } else {
      message.textContent = '';
    }
    updateSelected();
  });

  selectedContainer.addEventListener('click', event => {
    const code = event.target.dataset.removeNationality;
    const checkbox = code && options.querySelector(`input[value="${code}"]`);
    if (checkbox) {
      checkbox.checked = false;
      checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
}

function initializeQuestionnaire(form) {
  const steps = Array.from(form.querySelectorAll('.question-step, .question-group'));
  if (!steps.length) return;

  const genderSelect = document.getElementById('gender_select');
  const genderBirthSelect = document.getElementById('gender_birth_select');
  const genderBirthField = document.getElementById('gender_birth_field');
  const genderOthersField = document.getElementById('gender_others_field');
  const genderValue = document.getElementById('gender_value');
  if (genderSelect && genderBirthSelect && genderBirthField && genderOthersField && genderValue) {
    // Derive the stored legacy category so admin classification and statistics stay unchanged.
    const genderCategories = { man: ['cisman', 'transman'], woman: ['ciswoman', 'transwoman'] };
    const updateGender = () => {
      const identity = genderSelect.value;
      const needsBirth = identity in genderCategories;
      genderBirthField.hidden = !needsBirth;
      genderBirthSelect.required = needsBirth;
      genderOthersField.hidden = identity !== 'nonbinary_other';
      if (!needsBirth) genderBirthSelect.value = '';
      if (genderOthersField.hidden) genderOthersField.querySelector('input').value = '';
      if (needsBirth && genderBirthSelect.value !== 'same' && genderBirthSelect.value !== 'different' && genderBirthSelect.value !== 'undisclosed') genderValue.value = '';
      else if (needsBirth) genderValue.value = genderBirthSelect.value === 'undisclosed' ? 'gender_undisclosed' : genderCategories[identity][genderBirthSelect.value === 'same' ? 0 : 1];
      else genderValue.value = identity === 'nonbinary_other' ? 'gender_others' : identity === 'undisclosed' ? 'gender_undisclosed' : '';
    };
    genderSelect.addEventListener('change', updateGender);
    genderBirthSelect.addEventListener('change', updateGender);
    updateGender();
  }

  [['orientation_select', 'orientation_others', 'orientation_others_field']].forEach(([selectId, otherValue, fieldId]) => {
    const select = document.getElementById(selectId);
    const field = document.getElementById(fieldId);
    const input = field?.querySelector('input');
    if (!select || !field || !input) return;
    const update = () => {
      const visible = select.value === otherValue;
      field.hidden = !visible;
      input.required = visible;
      if (!visible) input.value = '';
    };
    select.addEventListener('change', update);
    update();
  });

  [['hometown', 'hometown-others-field'], ['residence', 'residence-others-field']].forEach(([inputId, fieldId]) => {
    const input = document.getElementById(inputId);
    const field = document.getElementById(fieldId);
    const otherInput = field?.querySelector('input');
    if (!input || !field || !otherInput) return;
    input.addEventListener('change', () => {
      const isOther = input.value === '其他';
      field.hidden = !isOther;
      otherInput.required = isOther;
      if (!isOther) otherInput.value = '';
    });
  });

  const toggleConditional = (panel, visible) => {
    if (!panel) return;
    panel.hidden = !visible;
    if (!visible) panel.querySelectorAll('input').forEach(input => {
      if (input.type === 'checkbox' || input.type === 'radio') input.checked = false;
      else input.value = '';
      input.required = false;
    });
  };
  const updateDrugBranches = () => {
    const yes = form.querySelector('input[name="usage_drug"][value="yes"]')?.checked;
    const amphetamine = form.querySelector('input[name="drug_amphetamine"]')?.checked;
    const other = form.querySelector('input[name="drug_other_choice"]')?.checked;
    toggleConditional(document.getElementById('usage-drug-details'), Boolean(yes));
    toggleConditional(document.getElementById('amphetamine-routes'), Boolean(yes && amphetamine));
    toggleConditional(document.getElementById('drug-others-field'), Boolean(yes && other));
  };
  const updateStdBranches = () => {
    const yes = form.querySelector('input[name="frequency_std"][value="yes"]')?.checked;
    const aids = form.querySelector('input[name="std_aids"]')?.checked;
    const other = form.querySelector('input[name="std_other_choice"]')?.checked;
    toggleConditional(document.getElementById('std-details'), Boolean(yes));
    toggleConditional(document.getElementById('std-aids-reason-field'), Boolean(yes && aids));
    toggleConditional(document.getElementById('std-others-field'), Boolean(yes && other));
  };
  form.querySelectorAll('input[name="usage_drug"], input[name^="drug_"]').forEach(input => input.addEventListener('change', updateDrugBranches));
  form.querySelectorAll('input[name="frequency_std"], input[name^="std_"]').forEach(input => input.addEventListener('change', updateStdBranches));
  updateDrugBranches();
  updateStdBranches();

  const privacyCopy = form.querySelector('.privacy-copy');
  const consentOptions = form.querySelector('.consent-options');
  if (privacyCopy && consentOptions) {
    const unlock = () => {
      consentOptions.disabled = false;
      privacyCopy.dataset.read = 'true';
    };
    const unlockWhenRead = () => {
      const contentFits = privacyCopy.scrollHeight <= privacyCopy.clientHeight + 1;
      const reachedBottom = privacyCopy.scrollTop + privacyCopy.clientHeight >= privacyCopy.scrollHeight - 2;
      if (contentFits || reachedBottom) unlock();
    };
    privacyCopy.addEventListener('scroll', unlockWhenRead, { passive: true });
    unlockWhenRead();
  }

  const frequency = document.getElementById('frequency_screening');
  const output = form.querySelector('.frequency-screening-value');
  const lastScreeningAt = form.querySelector('#last_screening_at');
  if (frequency && output) {
    const labels = form.querySelectorAll('.frequency-labels span');
    const values = new Map([[-1, labels[0]?.textContent.trim() || '從未篩檢'], [0, labels[1]?.textContent.trim() || '偶爾篩檢'], [1, labels[2]?.textContent.trim() || '定期篩檢']]);
    const update = () => {
      const value = Number(frequency.value);
      output.value = values.get(value);
      output.textContent = output.value;
      frequency.setAttribute('aria-valuetext', output.value);
      if (lastScreeningAt) {
        lastScreeningAt.required = value === 1;
        lastScreeningAt.setAttribute('aria-required', String(value === 1));
      }
      const progress = ((value - Number(frequency.min)) / (Number(frequency.max) - Number(frequency.min))) * 100;
      frequency.style.setProperty('--range-progress', `${progress}%`);
      labels.forEach(label => {
        const isActive = Number(label.dataset.frequencyValue) === value;
        label.classList.toggle('is-active', isActive);
        if (isActive) label.setAttribute('aria-current', 'true');
        else label.removeAttribute('aria-current');
      });
      if (value === -1) form.querySelector('#last_screening_at').value = '';
    };
    frequency.addEventListener('input', update);
    update();
  }

  let currentStep = 0;
  const sectionButtons = Array.from(document.querySelectorAll('[data-questionnaire-section]'));
  let furthestSectionIndex = 0;
  let editReturnStep = null;
  let editGroupRange = null;
  let editingSummary = null;
  // Review mode: the confirmation page itself is the editor. All available
  // questions stay expanded in place (same controls, same submit payload),
  // conditional questions appear/disappear live, and changed or newly
  // shown questions are badged so nothing needs a back-and-forth trip.
  let reviewMode = false;
  let reviewSnapshot = new Map();
  let reviewAvailable = new Set();
  let reviewBanner = null;
  let reviewSubmitBar = null;
  let reviewSubmitHome = null;

  const sectionIndexForStep = step => {
    const heading = step.closest('.card')?.querySelector('h2[id^="questionnaire-"]');
    return ['questionnaire-notice', 'questionnaire-risk', 'questionnaire-profile', 'questionnaire-screening']
      .indexOf(heading?.id);
  };

  const updateSectionProgress = () => {
    const currentSectionIndex = sectionIndexForStep(steps[currentStep]);
    if (currentSectionIndex >= 0) furthestSectionIndex = Math.max(furthestSectionIndex, currentSectionIndex);
    sectionButtons.forEach((button, index) => {
      const isCurrent = index === currentSectionIndex;
      const isComplete = index < furthestSectionIndex;
      button.disabled = isCurrent || index >= furthestSectionIndex;
      button.dataset.state = isCurrent ? 'current' : isComplete ? 'complete' : 'upcoming';
      if (isCurrent) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      const marker = button.querySelector('.progress-marker');
      if (marker) marker.textContent = isComplete ? '\u2713' : String(index + 1);
    });
  };

  const updateRiskSubheadings = () => {
    const riskCard = form.querySelector('#questionnaire-risk')?.closest('.card');
    const activeContent = steps[currentStep].closest('.card-content');
    riskCard?.querySelectorAll(':scope > .card-content').forEach(content => {
      const isTitle = Boolean(content.querySelector(':scope > #questionnaire-risk'));
      content.hidden = !isTitle && content !== activeContent;
    });
  };

  steps.forEach((step, index) => {
    if (index === 0) return;
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'btn-flat question-back';
    back.dataset.questionBack = '';
    back.textContent = '上一題';
    const legend = step.matches('fieldset') ? step.querySelector(':scope > legend') : null;
    if (legend) legend.after(back);
    else step.prepend(back);
  });

  steps.forEach(step => {
    if (step.id === 'screener-panel' || step.id === 'profile-review-message' || step.querySelector('#profile-review-button')) return;
    if (step.querySelector('[data-question-next]')) return;
    const needsManualAdvance = step.matches('.consent-options') || step.querySelector(
      'select:not([multiple]), input[type="date"], input[type="month"], input[type="search"][role="combobox"], input[type="text"][required]'
    );
    if (!needsManualAdvance) return;
    const nextButton = document.createElement('button');
    nextButton.type = 'button';
    nextButton.className = 'btn-flat question-next';
    nextButton.dataset.questionNext = '';
    nextButton.textContent = '下一題';
    step.append(nextButton);
  });

  const showStep = (index, scroll = false) => {
    currentStep = index;
    const activeCard = steps[index]?.closest('.card');
    form.querySelectorAll(':scope > .card').forEach(card => {
      card.hidden = card !== activeCard;
    });
    steps.forEach((step, stepIndex) => {
      step.querySelector('.answer-edit-done')?.remove();
      step.hidden = stepIndex !== index;
      const backButton = step.querySelector('[data-question-back]');
      if (backButton) backButton.hidden = Boolean(editGroupRange && stepIndex === editGroupRange.start);
    });
    if (editGroupRange && index >= editGroupRange.start && index <= editGroupRange.end) {
      const doneButton = document.createElement('button');
      doneButton.type = 'button';
      doneButton.className = 'btn-flat answer-edit-done';
      doneButton.dataset.finishAnswerEdit = '';
      doneButton.textContent = '完成修改並返回';
      steps[index].append(doneButton);
    }
    updateSectionProgress();
    updateRiskSubheadings();
    // Step 4 holds the screening-place map; preload Leaflet on entry so
    // it is ready when a place is picked, without shipping it to the
    // first three steps. Failure retries at pick time in showMap.
    if (sectionIndexForStep(steps[index]) === 3) {
      window.LazyLibs?.ensure('leaflet').catch(() => {});
    }
    if (scroll && steps[index]) {
      steps[index].scrollIntoView({ behavior: 'smooth', block: 'center' });
      steps[index].querySelector('input:not([type="hidden"]), select, button:not(.question-back)')?.focus({ preventScroll: true });
    }
  };

  sectionButtons.forEach(button => {
    button.addEventListener('click', () => {
      const sectionIndex = Number(button.dataset.questionnaireSection);
      if (sectionIndex >= furthestSectionIndex) return;
      const firstStepInSection = steps.findIndex(step => sectionIndexForStep(step) === sectionIndex);
      if (firstStepInSection < 0) return;
      if (reviewMode) {
        const target = steps.slice(firstStepInSection).find(step => !step.hidden);
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      showStep(firstStepInSection, true);
    });
  });
  const validateStep = step => {
    const group = step.querySelector('[data-required-group="nationality"]');
    if (group && !group.querySelector('input:checked')) {
      document.getElementById('nationality-message').textContent = '請至少選擇一個國家或地區。';
      document.getElementById('nationality-search').focus();
      return false;
    }
    const location = step.querySelector('#hometown, #residence');
    if (location?.value) {
      const known = taiwanAdminLocations.includes(location.value.trim());
      location.setCustomValidity(known ? '' : '請從台灣縣市候選清單中選擇。');
    }
    const invalid = step.querySelector(':invalid');
    if (invalid) {
      invalid.reportValidity();
      return false;
    }
    return true;
  };
  const isStepAvailable = step => {
    const condition = step.dataset.showIf;
    if (!condition) return true;
    return condition.split('&').every(requirement => {
      const separator = requirement.indexOf(':');
      if (separator < 1) return false;
      const fieldName = requirement.slice(0, separator);
      const expectedValues = requirement.slice(separator + 1).split(',');
      return Array.from(form.querySelectorAll('input, select, textarea')).some(input => {
        if (input.name !== fieldName) return false;
        const value = input.type === 'radio' || input.type === 'checkbox'
          ? input.checked && input.value
          : input.value;
        return expectedValues.includes(String(value));
      });
    });
  };

  const handleRadioAnswer = input => {
    const step = input.closest('.question-group');
    if (!step || steps[currentStep] !== step) return;
    if (input.name === 'frequency_sex' && input.value === 'no') {
      form.querySelectorAll('input').forEach(field => {
        if (!noSexDependentNames.has(field.name)) return;
        if (field.type === 'radio' || field.type === 'checkbox') field.checked = false;
        else field.value = '';
      });
    }
    const branch = input.name === 'usage_drug' ? updateDrugBranches
      : input.name === 'frequency_std' ? updateStdBranches
        : null;
    if (input.value === 'yes' && branch) {
      branch();
      return;
    }
    if (input.value === 'no' && branch) branch();
    advance();
  };

  let answerGroups = new Map();

  const buildQuestionnaireAnswerGroups = () => {
    const groups = new Map();
    const selectedText = id => {
      const select = document.getElementById(id);
      const option = select?.selectedOptions[0];
      return option && !option.disabled ? option.textContent.trim() : '';
    };
    const otherText = (selectId, inputId) => {
      const value = selectedText(selectId);
      const other = document.getElementById(inputId)?.value.trim();
      return value === '其他' && other ? `${value}（${other}）` : value;
    };
    const locationText = (inputId, otherId) => {
      const value = document.getElementById(inputId)?.value.trim();
      const other = document.getElementById(otherId)?.value.trim();
      return value === '其他' && other ? `${value}（${other}）` : value;
    };
    const add = (key, title, step, question, answer, fallback = '尚未填答') => {
      const stepIndex = steps.indexOf(step);
      if (stepIndex < 0) return;
      if (!groups.has(key)) groups.set(key, { key, title, start: stepIndex, end: stepIndex, rows: [] });
      const group = groups.get(key);
      group.start = Math.min(group.start, stepIndex);
      group.end = Math.max(group.end, stepIndex);
      group.rows.push([question, String(answer ?? '').trim() || fallback]);
    };
    const stepFor = selector => form.querySelector(selector)?.closest('.question-step');
    add('nickname', '暱稱', stepFor('#nickname'), '暱稱', document.getElementById('nickname')?.value, '未提供');
    const genderAnswer = [selectedText('gender_select'), document.getElementById('gender_birth_field')?.hidden ? '' : selectedText('gender_birth_select')].filter(Boolean);
    const genderOther = document.getElementById('gender_others')?.value.trim();
    add('profile', '基本資料', stepFor('#gender_select'), '性別', genderAnswer.length > 1 ? `${genderAnswer[0]}（${genderAnswer[1]}）` : genderOther ? `${genderAnswer[0]}（${genderOther}）` : genderAnswer[0]);
    add('profile', '基本資料', stepFor('#orientation_select'), '性傾向', otherText('orientation_select', 'orientation_others'));
    add('profile', '基本資料', stepFor('#birth'), '出生年份', selectedText('birth'));
    add('profile', '基本資料', stepFor('#nationality-search'), '國籍', Array.from(form.querySelectorAll('input[name="nationality[]"]:checked')).map(input => input.dataset.nationalityName).join('、'));
    add('profile', '基本資料', stepFor('#hometown'), '成年前居住地', locationText('hometown', 'hometown_others'));
    add('profile', '基本資料', stepFor('#residence'), '目前居住地', locationText('residence', 'residence_others'));
    add('profile', '基本資料', stepFor('#education'), '教育程度', selectedText('education'));
    const profileGroup = groups.get('profile');
    const profileSteps = steps.map((step, index) => ({ step, index })).filter(({ step }) =>
      step.closest('.profile-fields')
    );
    if (profileGroup && profileSteps.length) {
      profileGroup.start = profileSteps[0].index;
      profileGroup.end = profileSteps.at(-1).index;
    }
    form.querySelectorAll('.consent-options label').forEach(label => {
      const checkbox = label.querySelector('input[type="checkbox"]');
      const statement = label.querySelector('span')?.textContent.trim();
      if (checkbox && statement) add('notice', '篩檢須知', checkbox.closest('.question-step'), '同意確認', `${checkbox.checked ? '已同意' : '未勾選'}：${statement}`);
    });
    add('notice', '篩檢須知', stepFor('#frequency_screening'), '篩檢頻率', document.getElementById('frequency_screening')?.getAttribute('aria-valuetext'));
    if (Number(document.getElementById('frequency_screening')?.value) !== -1) {
      add('notice', '篩檢須知', stepFor('#last_screening_at'), '最近一次篩檢日期', document.getElementById('last_screening_at')?.value);
    }
    const noticeGroup = groups.get('notice');
    const noticeSteps = steps.map((step, index) => ({ step, index })).filter(({ step }) =>
      step.closest('.card')?.querySelector('#questionnaire-notice') && !step.querySelector('#nickname')
    );
    if (noticeGroup && noticeSteps.length) {
      noticeGroup.start = noticeSteps[0].index;
      noticeGroup.end = noticeSteps.at(-1).index;
    }
    const riskCard = form.querySelector('#questionnaire-risk')?.closest('.card');
    const riskContents = Array.from(riskCard?.querySelectorAll(':scope > .card-content') || []);
    const noSex = form.querySelector('[name="frequency_sex"]:checked')?.value === 'no';
    form.querySelectorAll('.question-group').forEach(group => {
      const stepIndex = steps.indexOf(group);
      if (stepIndex < 0) return;
      const content = group.closest('.card-content');
      const contentIndex = riskContents.indexOf(content);
      if (contentIndex < 0) return;
      const heading = content.querySelector(':scope > h3')?.textContent.trim() || '風險評估';
      const key = `risk-${contentIndex}`;
      const groupRange = steps.map((step, index) => ({ step, index })).filter(({ step }) => step.closest('.card-content') === content);
      if (groupRange.length) {
        if (!groups.has(key)) groups.set(key, { key, title: heading, start: groupRange[0].index, end: groupRange.at(-1).index, rows: [] });
        const currentGroup = groups.get(key);
        currentGroup.start = Math.min(currentGroup.start, groupRange[0].index);
        currentGroup.end = Math.max(currentGroup.end, groupRange.at(-1).index);
      }
      const fieldName = group.querySelector('input[name]')?.name;
      const markedNoSex = noSex && noSexDependentNames.has(fieldName);
      if (!isStepAvailable(group) && !markedNoSex) return;
      const question = group.querySelector(':scope > legend')?.textContent.trim().replace(/\s+/g, ' ');
      if (!question) return;
      const radios = Array.from(group.querySelectorAll('input[type="radio"]'));
      const checkedRadio = radios.find(input => input.checked);
      const radioAnswer = checkedRadio?.closest('label')?.querySelector('span')?.textContent.trim();
      const checkedBoxes = Array.from(group.querySelectorAll('input[type="checkbox"]:checked')).map(input => input.closest('label')?.querySelector('span')?.textContent.trim()).filter(Boolean);
      const textAnswers = Array.from(group.querySelectorAll('input[type="text"], textarea')).filter(input => input.value.trim()).map(input => {
        const label = input.id && form.querySelector(`label[for="${input.id}"]`);
        return `${label?.textContent.trim() || '其他'}：${input.value.trim()}`;
      });
      const answers = [];
      if (radios.length) answers.push(radioAnswer || '尚未回答');
      if (checkedBoxes.length) answers.push(checkedBoxes.join('、'));
      else if (checkedRadio?.value === 'yes' && group.querySelector('input[type="checkbox"]')) answers.push('尚未勾選項目');
      answers.push(...textAnswers);
      add(key, heading, group, question, markedNoSex ? noSexAnswer : answers.join('；'), '未回答');
    });
    return Array.from(groups.values()).sort((first, second) => first.start - second.start);
  };

  const renderQuestionnaireAnswerSummary = summary => {
    if (!summary) return;
    answerGroups = new Map(buildQuestionnaireAnswerGroups().map(group => [group.key, group]));
    summary.replaceChildren();
    Array.from(answerGroups.values()).forEach(group => {
      const details = document.createElement('details');
      details.className = 'answer-summary-group';
      details.open = true;
      const heading = document.createElement('summary');
      heading.textContent = group.title;
      const answers = document.createElement('dl');
      answers.className = 'answer-summary-rows';
      group.rows.forEach(([question, answer]) => {
        const term = document.createElement('dt');
        const description = document.createElement('dd');
        term.textContent = question;
        description.textContent = answer;
        answers.append(term, description);
      });
      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.className = 'btn-flat answer-summary-edit';
      editButton.dataset.editAnswerGroup = group.key;
      editButton.textContent = '修改此區段';
      editButton.hidden = false;
      details.append(heading, answers, editButton);
      summary.append(details);
    });
  };


  const reviewStepValue = step => Array.from(step.querySelectorAll('input, select, textarea'))
    .map(input => `${input.name || input.id}:${input.type === 'checkbox' || input.type === 'radio' ? input.checked : input.value}`)
    .join('|');

  const reviewBadge = (step, kind, text) => {
    let badge = step.querySelector(`:scope > .review-badge[data-kind="${kind}"]`);
    if (!text) { badge?.remove(); return; }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'review-badge';
      badge.dataset.kind = kind;
      const legend = step.matches('fieldset') ? step.querySelector(':scope > legend') : null;
      if (legend) legend.after(badge); else step.prepend(badge);
    }
    badge.textContent = text;
  };

  const reviewMissingSteps = () => steps.filter(step =>
    !step.hidden && step.id !== 'screener-panel' && !step.querySelector('#profile-review-button')
    && (step.querySelector(':invalid')
      || (step.querySelector('[data-required-group="nationality"]')
        && !step.querySelector('[data-required-group="nationality"] input:checked'))));

  const refreshReview = () => {
    if (!reviewMode) return;
    if (form.querySelector('[name="frequency_sex"][value="no"]')?.checked) {
      form.querySelectorAll('input').forEach(field => {
        if (!noSexDependentNames.has(field.name)) return;
        if (field.type === 'radio' || field.type === 'checkbox') field.checked = false;
        else field.value = '';
      });
    }
    updateDrugBranches();
    updateStdBranches();
    const newlyShown = [];
    steps.forEach(step => {
      if (step.id === 'screener-panel' || step.querySelector('#profile-review-button')) return;
      const available = isStepAvailable(step);
      const wasAvailable = reviewAvailable.has(step);
      step.hidden = !available;
      if (available && !wasAvailable) newlyShown.push(step);
      if (available) reviewAvailable.add(step); else reviewAvailable.delete(step);
      const changed = available && reviewSnapshot.has(step)
        && reviewSnapshot.get(step) !== reviewStepValue(step);
      step.classList.toggle('is-changed', Boolean(changed));
      reviewBadge(step, 'changed', changed ? '已變更' : '');
      if (!available) reviewBadge(step, 'new', '');
    });
    newlyShown.forEach(step => {
      step.classList.add('is-new');
      reviewBadge(step, 'new', '因答案變更顯示，請確認');
    });
    const missing = reviewMissingSteps();
    steps.forEach(step => step.classList.toggle('is-missing', missing.includes(step)));
    if (reviewBanner) {
      const status = reviewBanner.querySelector('.review-status');
      const jump = reviewBanner.querySelector('.review-jump-missing');
      const changedCount = steps.filter(step => step.classList.contains('is-changed')).length;
      status.textContent = missing.length
        ? `尚有 ${missing.length} 題必填未完成${changedCount ? `，已變更 ${changedCount} 題` : ''}。可直接在下方修改，條件題會即時顯示。`
        : `全部必填已完成${changedCount ? `，已變更 ${changedCount} 題（已標記）` : ''}。可直接在下方修改，或送出。`;
      jump.hidden = !missing.length;
      jump.onclick = () => {
        const target = missing[0];
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.querySelector(':invalid, input:not([type="hidden"]), select')?.focus({ preventScroll: true });
      };
    }
    return missing;
  };

  const enterReview = () => {
    reviewMode = true;
    // Review expands the step-4 place pickers too; preload the map.
    window.LazyLibs?.ensure('leaflet').catch(() => {});
    currentStep = steps.findIndex(step => step.id === 'profile-review-message');
    form.classList.add('is-reviewing');
    document.getElementById('profile-review-message').hidden = false;
    reviewSnapshot = new Map(steps.map(step => [step, reviewStepValue(step)]));
    reviewAvailable = new Set(steps.filter(step => isStepAvailable(step)));
    form.querySelectorAll(':scope > .card').forEach(card => {
      card.hidden = Boolean(card.querySelector('#screener-panel'));
    });
    form.querySelectorAll('.card-content').forEach(content => { content.hidden = false; });
    steps.forEach(step => {
      step.querySelector('.answer-edit-done')?.remove();
      step.hidden = step.id === 'screener-panel'
        || Boolean(step.querySelector('#profile-review-button'))
        || !isStepAvailable(step);
    });
    if (!reviewBanner) {
      reviewBanner = document.createElement('div');
      reviewBanner.className = 'review-banner';
      reviewBanner.setAttribute('role', 'status');
      reviewBanner.innerHTML = '<p class="review-status"></p>'
        + '<div class="review-banner-actions">'
        + '<button type="button" class="btn-flat review-jump-missing" hidden>跳到未完成題目</button>'
        + '<button type="button" class="btn-flat review-back-first">返回修改（回到第一題）</button>'
        + '</div>';
      reviewBanner.querySelector('.review-back-first').addEventListener('click', () => {
        const first = steps.find(step => !step.hidden);
        first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        first?.querySelector('input:not([type="hidden"]), select, button:not(.question-back)')?.focus({ preventScroll: true });
      });
      form.prepend(reviewBanner);
    }
    reviewBanner.hidden = false;
    const split = form.querySelector('.profile-submit-split');
    if (split && !reviewSubmitBar) {
      reviewSubmitHome = { parent: split.parentElement, next: split.nextSibling };
      reviewSubmitBar = document.createElement('div');
      reviewSubmitBar.className = 'review-submit-bar';
      reviewSubmitBar.append(split);
      form.append(reviewSubmitBar);
    }
    if (reviewSubmitBar) reviewSubmitBar.hidden = false;
    form.querySelector('.consent-options details')?.removeAttribute('open');
    refreshReview();
    reviewBanner.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const exitReview = () => {
    if (!reviewMode) return;
    reviewMode = false;
    form.classList.remove('is-reviewing');
    if (reviewBanner) reviewBanner.hidden = true;
    const split = form.querySelector('.profile-submit-split');
    if (split && reviewSubmitHome) {
      reviewSubmitHome.parent.insertBefore(split, reviewSubmitHome.next);
    }
    if (reviewSubmitBar) reviewSubmitBar.hidden = true;
    steps.forEach(step => {
      step.classList.remove('is-changed', 'is-new', 'is-missing');
      step.querySelectorAll(':scope > .review-badge').forEach(badge => badge.remove());
    });
  };

  const finishAnswerEdit = () => {
    const returnStep = editReturnStep;
    const summary = editingSummary;
    editReturnStep = null;
    editGroupRange = null;
    editingSummary = null;
    if (summary) {
      summary.dataset.editMode = 'false';
      const toggle = summary.closest('.screening-answer-summary, .profile-confirmation')
        ?.querySelector('[data-toggle-answer-edit]');
      if (toggle) {
        toggle.textContent = '返回修改';
        toggle.setAttribute('aria-pressed', 'false');
      }
      renderQuestionnaireAnswerSummary(summary);
    }
    if (returnStep !== null) showStep(returnStep, true);
  };

  const advance = () => {
    if (!validateStep(steps[currentStep])) return;
    if (editReturnStep !== null && editGroupRange) {
      let nextEditStep = currentStep + 1;
      while (nextEditStep <= editGroupRange.end && !isStepAvailable(steps[nextEditStep])) nextEditStep += 1;
      if (nextEditStep <= editGroupRange.end) showStep(nextEditStep, true);
      else finishAnswerEdit();
      return;
    }
    let nextStep = currentStep + 1;
    while (nextStep < steps.length && !isStepAvailable(steps[nextStep])) nextStep += 1;
    if (nextStep < steps.length) showStep(nextStep, true);
  };
  form.addEventListener('click', event => {
    if (event.target.closest('[data-question-back]')) {
      let previousStep = currentStep - 1;
      const lowerBound = editGroupRange?.start ?? 0;
      while (previousStep >= lowerBound && !isStepAvailable(steps[previousStep])) previousStep -= 1;
      if (previousStep >= 0) showStep(previousStep, true);
      return;
    }
    if (event.target.closest('[data-finish-answer-edit]')) {
      if (!validateStep(steps[currentStep])) return;
      finishAnswerEdit();
      return;
    }

    const toggleEditButton = event.target.closest('[data-toggle-answer-edit]');
    if (toggleEditButton) {
      if (reviewMode) {
        const first = steps.find(step => !step.hidden);
        first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        first?.querySelector('input:not([type="hidden"]), select')?.focus({ preventScroll: true });
        return;
      }
      const summary = toggleEditButton.closest('.screening-answer-summary, .profile-confirmation')
        ?.querySelector('.answer-summary');
      if (!summary) return;
      summary.querySelectorAll('details.answer-summary-group').forEach(group => { group.open = true; });
      summary.querySelector('details.answer-summary-group')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    const editGroupButton = event.target.closest('[data-edit-answer-group]');
    if (editGroupButton) {
      const summary = editGroupButton.closest('.answer-summary');
      const group = answerGroups.get(editGroupButton.dataset.editAnswerGroup);
      if (!summary || !group) return;
      editReturnStep = currentStep;
      editGroupRange = group;
      editingSummary = summary;
      let firstAvailable = group.start;
      while (firstAvailable <= group.end && !isStepAvailable(steps[firstAvailable])) firstAvailable += 1;
      if (firstAvailable <= group.end) showStep(firstAvailable, true);
      return;
    }
    const radio = event.target.closest('input[type="radio"]')
      || event.target.closest('label')?.querySelector('input[type="radio"]');
    if (radio?.checked) {
      if (reviewMode) { refreshReview(); return; }
      handleRadioAnswer(radio);
      return;
    }
    if (event.target.closest('[data-question-next]')) {
      advance();
      return;
    }
    if (event.target.closest('#profile-review-button')) {
      if (!validateStep(steps[currentStep])) return;
      enterReview();
      return;
    }
    if (event.target.closest('#handoff-screening-button')) {
      if (reviewMode) {
        const missing = refreshReview();
        if (missing.length) {
          missing[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
          missing[0].querySelector(':invalid, input:not([type="hidden"]), select')?.focus({ preventScroll: true });
          return;
        }
        exitReview();
      }
      renderQuestionnaireAnswerSummary(document.getElementById('screening-response-answers'));
      advance();
    }
  });
  form.addEventListener('change', event => {
    const input = event.target;
    if (input.closest('#draft-contact-list')) return;
    if (reviewMode) { refreshReview(); return; }
    const step = input.closest('.question-step, .question-group');
    if (!step || steps[currentStep] !== step) return;
    if (input.type === 'radio' && step.matches('.question-group')) {
      handleRadioAnswer(input);
      return;
    }
    if (input.type === 'checkbox') {
      if (step.matches('.question-group') || step.classList.contains('nationality-question')) return;
      if (step.classList.contains('consent-options')) {
        const required = Array.from(step.querySelectorAll('input[type="checkbox"][required]'));
        if (required.length && required.every(checkbox => checkbox.checked)) advance();
        return;
      }
    }
    if (input.matches('input[type="text"][required]')) {
      if (input.value.trim() && input.checkValidity()) advance();
      return;
    }
    if (input.tagName === 'SELECT') {
      if (input.id === 'gender_select' && ['man', 'woman'].includes(input.value)) {
        document.getElementById('gender_birth_select')?.focus();
        return;
      }
      if (input.value === 'orientation_others' || input.id === 'gender_select' && input.value === 'nonbinary_other') {
        step.querySelector('.conditional-field:not([hidden]) input')?.focus();
        return;
      }
      advance();
      return;
    }
    if (input.matches('#hometown, #residence')) {
      if (input.value === '其他') {
        step.querySelector('.conditional-field:not([hidden]) input')?.focus();
        return;
      }
      if (validateStep(step)) advance();
      return;
    }
    if (input.matches('input[type="date"], input[type="month"]') && input.value) advance();
  });
  form.addEventListener('input', event => {
    if (!reviewMode || event.target.closest('#draft-contact-list')) return;
    refreshReview();
  });
  showStep(0);
}

function setQuestionnaireSubmitState(button, state) {
  const states = {
    idle: { key: 'submit', fallback: '送出問卷', icon: 'send', disabled: false },
    sending: { key: 'questionnaire_sending', fallback: '資料傳送中…', icon: 'hourglass_top', disabled: true },
    success: { key: 'questionnaire_success', fallback: '問卷已送出，謝謝填答', icon: 'check_circle', disabled: true },
    error: { key: 'questionnaire_retry', fallback: '送出失敗，點此重試', icon: 'refresh', disabled: false }
  };
  const status = states[state] || states.idle;
  const label = i18n[selectedPageLanguage]?.[status.key] || status.fallback;
  let icon = button.querySelector('.material-icons');
  if (!icon) icon = document.createElement('i');
  icon.className = 'material-icons right notranslate';
  icon.setAttribute('translate', 'no');
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = status.icon;
  button.dataset.i18n = status.key;
  button.dataset.i18nAriaLabel = status.key;
  button.dataset.submitState = state;
  button.replaceChildren(document.createTextNode(`${label} `), icon);
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-busy', String(state === 'sending'));
  button.disabled = status.disabled;
}

function showFormStatus(status, message, isError = false) {
  if (!status) {
    return;
  }

  status.textContent = message;
  status.setAttribute('role', isError ? 'alert' : 'status');
  status.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  status.classList.toggle('red-text', isError);
  status.classList.toggle('green-text', !isError);
  status.hidden = false;
}

// Google Translate 初始化：element.js 只在選了非 zh-TW 語言時才載入
// （含先前已儲存的語言偏好）；zh-TW 訪客不再下載翻譯元件。
let googleTranslateLoad = null;
let googleTranslateFailedAt = 0;
function ensureGoogleTranslate() {
  if (window.google?.translate?.TranslateElement) return Promise.resolve(true);
  if (googleTranslateLoad) return googleTranslateLoad;
  if (Date.now() - googleTranslateFailedAt < 30000) return Promise.resolve(false);
  googleTranslateLoad = new Promise(resolve => {
    const script = document.createElement('script');
    script.src = 'https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit';
    script.addEventListener('load', () => {
      if (!window.google?.translate?.TranslateElement) {
        googleTranslateLoad = null;
        googleTranslateFailedAt = Date.now();
        resolve(false);
        return;
      }
      resolve(true);
    }, { once: true });
    script.addEventListener('error', () => {
      script.remove();
      googleTranslateLoad = null;
      googleTranslateFailedAt = Date.now();
      resolve(false);
    }, { once: true });
    document.head.append(script);
  });
  return googleTranslateLoad;
}

function googleTranslateElementInit() {
  new google.translate.TranslateElement(
    {
      pageLanguage: 'zh-TW',
      includedLanguages: 'id,th,vi,my,tl,km,bn,en,zh-TW',
      layout: google.translate.TranslateElement.InlineLayout.SIMPLE
    },
    'google_translate_element'
  );
  window.setTimeout(() => applyGoogleTranslation(selectedPageLanguage), 0);
}

function setPageLanguage(language) {
  if (!i18n[language]) {
    // The page already renders in zh-TW, so keep it until the locale file arrives.
    requestedPageLanguage = language;
    loadLocale(language).then(loaded => {
      if (requestedPageLanguage !== language) return;
      if (loaded) setPageLanguage(language);
      else if (language !== 'zh-TW') setPageLanguage('zh-TW');
    });
    return;
  }
  requestedPageLanguage = language;
  selectedPageLanguage = language;
  localStorage.setItem('site-language', language);
  syncGoogleTranslationCookie(language);
  document.dispatchEvent(new CustomEvent('site-language-change', { detail: { language } }));
  const languageSelect = document.getElementById('language-select');
  if (languageSelect && languageSelect.value !== language) {
    languageSelect.value = language;
  }
  const label = document.getElementById('language-button-label');
  const languageLabelMap = {
    'zh-TW': '台灣華文',
    en: 'English',
    id: 'Bahasa Indonesia',
    th: 'ไทย',
    vi: 'Tiếng Việt',
    my: 'မြန်မာ',
    tl: 'Filipino',
    km: 'ភាសាខ្មែរ',
    bn: 'বাংলা'
  };
  if (label) {
    label.textContent = languageLabelMap[language] || '台灣華文';
  }
  setLanguage(language);
  const noticeParagraph = document.querySelector('[data-i18n="notice_paragraph"]');
  if (noticeParagraph) {
    noticeParagraph.textContent = noticeParagraph.textContent.replace(/\s*Taiwan AIDS Organization\s*$/, '');
  }
  const organizationName = document.getElementById('notice-org-name');
  if (organizationName) {
    organizationName.textContent = language === 'zh-TW'
      ? '財團法人台灣紅絲帶基金會'
      : 'Taiwan AIDS Organization';
  }
  document.documentElement.lang = language;
  applyGoogleTranslation(language);
}

function syncGoogleTranslationCookie(language) {
  const googleCookie = document.cookie.match(/(?:^|;\s*)googtrans=\/([^/;]+)\/[^;]*/);
  const sourceLanguage = googleCookie?.[1] || 'zh-CN';

  if (language === 'zh-TW') {
    document.cookie = 'googtrans=; Max-Age=0; path=/; SameSite=Lax';
    return;
  }

  document.cookie = `googtrans=/${sourceLanguage}/${language}; path=/; SameSite=Lax`;
}

function applyGoogleTranslation(language, attempts = 20, menuOpened = false) {
  if (language !== selectedPageLanguage) return;

  const frames = Array.from(document.querySelectorAll('iframe'));
  const frameDocument = frame => {
    try {
      return frame.contentDocument;
    } catch {
      return null;
    }
  };
  const isFrameVisible = frame => {
    if (!frame) return false;
    const rect = frame.getBoundingClientRect();
    const style = window.getComputedStyle(frame);
    return style.display !== 'none'
      && style.visibility !== 'hidden'
      && rect.width > 0
      && rect.height > 0;
  };
  const isTranslationApplied = () => ['translated-ltr', 'translated-rtl'].some(className =>
    document.documentElement.classList.contains(className)
    || document.body.classList.contains(className)
  );
  const translatedToolbar = frames
    .map(frameDocument)
    .find(frame => frame?.body?.innerText.includes('顯示原文'));

  if (language === 'zh-TW') {
    const showOriginalButton = Array.from(translatedToolbar?.querySelectorAll('button') || [])
      .find(button => button.textContent.includes('顯示原文'));
    if (showOriginalButton) {
      showOriginalButton.click();
      googleMachineTranslationActive = false;
    } else if (googleMachineTranslationActive && attempts > 0) {
      window.setTimeout(() => applyGoogleTranslation(language, attempts - 1), 250);
    }
    return;
  }

  const googleLanguageNames = {
    id: '印尼文', bn: '孟加拉文', en: '英文', th: '泰文',
    km: '高棉文', tl: '菲律賓文', vi: '越南文', my: '緬甸文'
  };
  const targetLanguageName = googleLanguageNames[language];
  if (!targetLanguageName) return;
  if (!window.google?.translate?.TranslateElement) {
    // First non-zh-TW selection loads the widget; its init callback
    // re-applies the selected language once ready.
    ensureGoogleTranslate();
    return;
  }

  const menuFrame = frames.find(frame => {
    const body = frameDocument(frame)?.body;
    return isFrameVisible(frame) && body?.innerText.includes(targetLanguageName);
  });
  const languageLink = Array.from(frameDocument(menuFrame)?.querySelectorAll('a') || [])
    .find(link => link.textContent.includes(targetLanguageName));

  if (languageLink) {
    languageLink.click();
    window.setTimeout(() => {
      if (language !== selectedPageLanguage) return;
      if (isTranslationApplied()) {
        googleMachineTranslationActive = true;
        return;
      }
      googleMachineTranslationActive = false;
      if (attempts > 0) applyGoogleTranslation(language, attempts - 1);
    }, 750);
    return;
  }

  const menuButton = document.querySelector('#google_translate_element a[aria-haspopup="true"]');
  if (menuButton && !menuOpened) {
    menuButton.click();
    menuOpened = true;
  }
  if (attempts > 0) {
    window.setTimeout(() => applyGoogleTranslation(language, attempts - 1, menuOpened), 250);
  }
}

/* 受檢者先送出為草稿，篩檢員之後在後台補完篩檢結果。 */
const draftScreenerFields = [
  'screener', 'screening_at', 'screening_place', 'screening_place_coordinates', 'screening_interpretation', 'hiv_window_period',
  'screening_donations', 'hiv_positive_appointment', 'hiv_positive_address', 'hiv_positive_notes', 'hiv_positive_contact_phone'
];

function initializeDraftSubmission(form) {
  document.addEventListener('click', event => {
    const menu = document.getElementById('profile-handoff-menu');
    if (menu?.open && !menu.contains(event.target)) menu.open = false;
  });
  const button = document.getElementById('draft-submit-button');
  const status = document.getElementById('draft-status');
  const handoffButton = document.getElementById('handoff-screening-button');
  if (!button) return;
  const label = key => i18n[selectedPageLanguage]?.[key];
  const setBusy = busy => {
    button.disabled = busy;
    if (handoffButton) handoffButton.disabled = busy;
    button.setAttribute('aria-busy', String(busy));
    button.textContent = busy ? (label('draft_sending') || '資料傳送中…') : (label('draft_submit') || '先送出，由篩檢員稍後完成');
  };

  button.addEventListener('click', async () => {
    if (!window.questionnaireSupabase) {
      showFormStatus(status, label('draft_failed') || '送出失敗，請稍後重試或交給篩檢員。', true);
      return;
    }
    const invalidContact = draftContactState.validate();
    if (invalidContact) {
      invalidContact.focus();
      invalidContact.reportValidity();
      return;
    }
    const screenerPanel = document.getElementById('screener-panel');
    const invalid = Array.from(form.elements).find(element => !screenerPanel?.contains(element) && element.willValidate && !element.checkValidity());
    if (invalid) {
      invalid.focus();
      invalid.reportValidity();
      return;
    }

    setBusy(true);
    status.hidden = true;
    try {
      const responseData = collectFormData(form);
      draftScreenerFields.forEach(key => { delete responseData[key]; });
      const draftContacts = draftContactState.collect();
      if (draftContacts.length) responseData.hiv_positive_contacts = draftContacts;
      const payload = {
        response_data: responseData,
        language: document.documentElement.dataset.contentLanguage || 'zh-TW',
        schema_version: 1,
        status: 'draft'
      };
      let error;
      if (window.SUPABASE_FUNCTION_NAME) {
        ({ error } = await window.questionnaireSupabase.functions.invoke(window.SUPABASE_FUNCTION_NAME, { body: payload }));
      } else {
        ({ error } = await SiteData.responses.insert(payload));
      }
      if (error) throw error;
      form.reset();
      button.hidden = true;
      if (handoffButton) handoffButton.hidden = true;
      showFormStatus(status, label('draft_success') || '已送出，篩檢員會在後台繼續處理，謝謝填答。');
      status.dataset.i18n = 'draft_success';
    } catch (error) {
      console.error('問卷草稿送出失敗:', error);
      showFormStatus(status, label('draft_failed') || '送出失敗，請稍後重試或交給篩檢員。', true);
      status.dataset.i18n = 'draft_failed';
      setBusy(false);
    }
  });
}
