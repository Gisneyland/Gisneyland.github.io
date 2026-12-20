// Referral/draft contact lists for the questionnaire (#109 工作包7).
// Loaded only on /hiva/ after questionnaire-place.js. The two contact
// states are owned here; the questionnaire core reads them through
// window.QuestionnaireContacts instead of shared globals.
(function (global) {
  'use strict';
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
  const translations = i18n[global.PageLanguage.selected] || i18n['zh-TW'];
  row.querySelectorAll('[data-i18n]').forEach(element => {
    const translation = translations[element.dataset.i18n];
    if (!translation) return;
    element.classList.add('notranslate');
    element.textContent = translation;
    element.lang = global.PageLanguage.selected;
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
          const reset = global.QuestionnairePlace.initializeScreeningPlace(addressInput.id, prefix, `${prefix}-locate`);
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

  global.QuestionnaireContacts = Object.freeze({
    referralState: referralContactState,
    draftState: draftContactState,
    init: initializeReferralContacts
  });
})(globalThis);
