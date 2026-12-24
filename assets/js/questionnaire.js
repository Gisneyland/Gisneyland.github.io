// Questionnaire core for /hiva/ (#109 工作包7 結構拆分): form steps,
// confirmation editor, screener number, draft + final submission.
// Loaded only on /hiva/ after questionnaire-place/contacts/screening.
// Cross-module state is reached only through those modules' frozen APIs
// and PageLanguage.selected; main.js calls Questionnaire.init(form,
// staffSessionReady) when the form exists.
(function (global) {
  'use strict';
const noSexAnswer = '一年內沒有發生性行為';
const noSexDependentNames = new Set([
  'frequency_condom', 'frequency_closed_relationship', 'closed_relationship_aids',
  'frequency_alcohol', 'frequency_drug', 'frequency_online_dating',
  'frequency_public_dating', 'frequency_sex_service', 'frequency_sex_consumption'
]);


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

  global.QuestionnairePlace.initializeLocationPickers(global.QuestionnairePlace.locations);
  global.QuestionnairePlace.initializeNationalityPicker();
  initializeScreeningDate();
  global.QuestionnairePlace.initializeScreeningPlace();
  const resetReferralAddressPicker = global.QuestionnairePlace.initializeScreeningPlace('hiv_positive_address', 'hiv-positive-address', 'hiv-positive-address-locate-button');
  const resetReferralContacts = global.QuestionnaireContacts.init();
  global.QuestionnaireContacts.draftState.reset = global.QuestionnaireContacts.init('draft-contact-list', 'draft-contact-add', global.QuestionnaireContacts.draftState);
  document.getElementById('questionnaire-form')?.addEventListener('reset', global.QuestionnaireContacts.draftState.reset);
  global.QuestionnaireScreening.initInterpretation(resetReferralAddressPicker, resetReferralContacts);
  global.QuestionnaireScreening.initPhotos();
}

function initializeScreeningDate() {
  const input = document.getElementById('screening_at');
  if (!input || input.value) return;
  const now = new Date();
  input.value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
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
      const known = global.QuestionnairePlace.locations.includes(location.value.trim());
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
  const label = i18n[global.PageLanguage.selected]?.[status.key] || status.fallback;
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
  const label = key => i18n[global.PageLanguage.selected]?.[key];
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
    const invalidContact = global.QuestionnaireContacts.draftState.validate();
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
      const draftContacts = global.QuestionnaireContacts.draftState.collect();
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

function initQuestionnaire(form, staffSessionReady) {
  const questionnaireForm = form;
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
  global.QuestionnairePlace.applyPreferred(staffSessionReady);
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
    if (!pendingSubmission && !global.QuestionnaireScreening.kitPicker.validate()) return;
    if (!pendingSubmission && (global.QuestionnaireScreening.photoJobs.size || global.QuestionnaireScreening.photoErrors.size)) {
      showFormStatus(status, global.QuestionnaireScreening.photoJobs.size
        ? '照片仍在壓縮中，請稍候再送出。'
        : '照片處理失敗，請重新選擇或移除照片後再送出。', true);
      return;
    }

    if (!window.questionnaireSupabase) {
      setQuestionnaireSubmitState(submitButton, 'error');
      showFormStatus(status, window.SUPABASE_PREVIEW_DISABLED
        ? '此測試預覽環境未連接資料服務，問卷不會送出，也不會建立付款訂單。'
        : '目前無法連線至資料服務，問卷尚未送出。請稍後再試或聯絡工作人員。', true);
      return;
    }

    if (!pendingSubmission) {
      const invalidContact = global.QuestionnaireContacts.referralState.validate();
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
        global.QuestionnaireScreening.kitPicker.collect(responseData);
        const referralContacts = document.getElementById('hiv-positive-referral')?.disabled
          ? []
          : global.QuestionnaireContacts.referralState.collect();
        if (referralContacts.length) responseData.hiv_positive_contacts = referralContacts;
        const payload = {
          response_data: responseData,
          language: document.documentElement.dataset.contentLanguage || 'zh-TW',
          schema_version: 1,
          status: 'submitted'
        };
        const photos = Array.from(global.QuestionnaireScreening.photos, ([kind, { blob }]) => [kind, blob]);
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
  global.Questionnaire = Object.freeze({ init: initQuestionnaire, initFields: initializeQuestionnaireFields });
})(globalThis);
