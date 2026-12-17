(function (root) {
  'use strict';

  const kits = [
    ['hiv_3_months', 'HIV 三個月空窗期'],
    ['hiv_1_month', 'HIV 一個月空窗期'],
    ['syphilis_1_month', '梅毒一個月空窗期']
  ];
  const kinds = ['hiv', 'syphilis'];
  const defaultAmount = 200;
  let mountId = 0;

  function readSelection(data) {
    const values = Array.isArray(data.screening_interpretation) ? data.screening_interpretation : [data.screening_interpretation];
    const results = Object.fromEntries(kinds.map(kind => [
      kind, ['positive', 'negative'].find(result => values.includes(`${kind}_${result}`)) || ''
    ]));
    return {
      results,
      hiv: results.hiv ? (data.hiv_window_period === '1_month' ? 'hiv_1_month' : 'hiv_3_months') : '',
      syphilis: Boolean(results.syphilis)
    };
  }

  function mount(container, { data = {}, client, showPaymentLinks = false, loadMethods = () => root.PaymentMethods.load(client) } = {}) {
    const className = 'screening-kits';
    container.classList.add(className);
    const id = `${className}-${++mountId}`;
    const make = (tag, text) => {
      const node = document.createElement(tag);
      if (text) node.textContent = text;
      return node;
    };
    const makeLabel = (input, text) => {
      const label = make('label');
      label.append(input, make('span', text));
      return label;
    };
    const field = (input, text) => {
      const label = make('label');
      label.className = 'screening-kit-field';
      label.append(make('span', text), input);
      return label;
    };

    const saved = readSelection(data);
    const selector = make('details');
    const summary = make('summary', '選擇篩檢試劑');
    const options = make('div');
    const selected = make('div');
    options.className = 'screening-kit-options';
    selected.className = 'screening-kit-selected';
    selector.append(summary, options);
    const boxes = new Map(kits.map(([key, label]) => {
      const box = make('input');
      box.type = 'checkbox';
      box.value = key;
      options.append(makeLabel(box, label));
      return [key, box];
    }));
    const panels = make('div');
    panels.className = 'screening-kit-panels screening-interpretation-pairs';
    const status = make('p');
    status.setAttribute('role', 'alert');
    status.hidden = true;
    container.append(selector, selected, panels, status);

    const sections = Object.fromEntries(kinds.map(kind => {
      const label = kind === 'hiv' ? 'HIV' : '梅毒';
      const panel = make('fieldset');
      panel.className = 'interpretation-pair screening-kit-panel';
      panel.append(make('legend', label));
      const results = ['negative', 'positive'].map(result => {
        const input = make('input');
        input.type = 'radio';
        input.name = `${id}-${kind}`;
        input.value = `${kind}_${result}`;
        const resultLabel = makeLabel(input, `${label} ${result === 'positive' ? '陽性' : '陰性'}`);
        resultLabel.querySelector('span').dataset.i18n = input.value;
        panel.append(resultLabel);
        return input;
      });
      const donation = make('fieldset');
      donation.className = 'screening-kit-donation';
      const method = make('select');
      const amount = make('input');
      amount.type = 'number';
      amount.min = '1';
      amount.max = '9999999';
      amount.step = '1';
      amount.required = true;
      amount.inputMode = 'numeric';
      const instructions = make('p');
      const paymentLink = make('a', '前往付款（另開視窗）');
      paymentLink.className = 'screening-kit-payment-link';
      paymentLink.target = '_blank';
      paymentLink.rel = 'noopener noreferrer';
      paymentLink.hidden = true;
      const checkoutNote = make('p');
      checkoutNote.hidden = true;
      const cashLink = make('a', '前往登記現金（另開視窗）');
      cashLink.className = 'screening-kit-payment-link';
      cashLink.target = '_blank';
      cashLink.rel = 'noopener noreferrer';
      cashLink.hidden = true;
      if (showPaymentLinks && container.dataset.cashLedgerUrl) cashLink.href = container.dataset.cashLedgerUrl;
      const followUp = make('input');
      followUp.type = 'text';
      const followUpLabel = field(followUp, '');
      const paymentStatus = make('p');
      paymentStatus.setAttribute('role', 'status');
      const retry = make('button', '重新載入付款方式');
      retry.type = 'button';
      retry.addEventListener('click', fetchMethods);
      donation.append(make('legend', '捐款（選填，NT$）'), field(method, '付款方式'), field(amount, '金額'), instructions, paymentLink, checkoutNote, cashLink, followUpLabel, paymentStatus, retry);
      panel.append(donation);
      panels.append(panel);
      return [kind, { panel, results, donation, method, amount, instructions, paymentLink, checkoutNote, cashLink, followUp, followUpLabel, paymentStatus, retry, historical: null }];
    }));
    let methods;
    let loading = false;
    let loadFailed = false;
    const isHiv = () => boxes.get('hiv_1_month').checked || boxes.get('hiv_3_months').checked;
    const isUsed = kind => kind === 'hiv' ? isHiv() : boxes.get('syphilis_1_month').checked;
    const hasDonation = kind => kind === 'hiv' ? boxes.get('hiv_1_month').checked : isUsed(kind);
    const getResult = kind => isUsed(kind) ? sections[kind].results.find(input => input.checked)?.value.split('_')[1] || '' : '';
    const available = section => [
      ...(methods || []),
      ...(section.historical && !methods?.some(item => item.id === section.historical.id) ? [section.historical] : [])
    ];
    const selectedMethod = section => section.method.value === section.historical?.id
      ? section.historical
      : available(section).find(item => item.id === section.method.value);

    function renderMethod(section) {
      const method = selectedMethod(section);
      const configured = methods?.find(item => item.id === method?.id);
      section.amount.disabled = !method;
      section.instructions.textContent = configured?.account_display || '';
      section.instructions.hidden = !section.instructions.textContent;
      const monitored = configured?.checkout_provider === 'line_pay';
      const cash = method?.id === 'cash' && !monitored;
      section.checkoutNote.textContent = cash
        ? '這裡只填報捐款，不代表已收款。找零後請在後台「現金與付款紀錄」按實收金額登記，同一筆現金只登記一次。'
        : '請先送出問卷以建立訂單，再前往付款。送出問卷不代表已收款。';
      section.checkoutNote.hidden = !cash && (!showPaymentLinks || !monitored);
      section.cashLink.hidden = !cash || !section.cashLink.hasAttribute('href');
      const paymentUrl = showPaymentLinks && configured?.enabled && !monitored
        ? root.PaymentMethods.normalizePaymentUrl(configured.payment_url) : null;
      section.paymentLink.hidden = !paymentUrl;
      if (paymentUrl) section.paymentLink.href = paymentUrl;
      else section.paymentLink.removeAttribute('href');
      const followUp = (!monitored || !showPaymentLinks) && method?.follow_up_label || '';
      section.followUpLabel.hidden = !followUp;
      section.followUpLabel.firstElementChild.textContent = followUp;
      section.followUp.disabled = !followUp;
      const lastFive = method?.follow_up_type === 'last_five';
      section.followUp.pattern = lastFive ? '[0-9]{5}' : '.*';
      section.followUp.inputMode = lastFive ? 'numeric' : 'text';
      section.followUp.maxLength = lastFive ? 5 : 120;
      section.followUp.title = lastFive ? '請輸入五位數字' : '';
    }

    function renderMethods(section, value = section.method.value) {
      section.method.replaceChildren(new Option('無捐款／不記錄', ''));
      available(section).forEach(item => section.method.append(new Option(
        item === section.historical && methods ? `${item.label}（歷史紀錄）` : item.label, item.id
      )));
      section.method.value = value;
      if (!section.method.selectedOptions.length) section.method.value = '';
      section.paymentStatus.hidden = Boolean(methods?.length);
      section.paymentStatus.textContent = loadFailed
        ? '無法載入付款方式，請確認工作人員登入狀態後重試。'
        : loading ? '正在載入付款方式…' : '目前沒有可用的付款方式。';
      section.retry.hidden = !loadFailed;
      renderMethod(section);
    }

    async function fetchMethods() {
      if (loading) return;
      loading = true;
      loadFailed = false;
      Object.values(sections).forEach(section => renderMethods(section));
      try {
        const loaded = await loadMethods();
        methods = showPaymentLinks ? loaded : loaded.filter(method => !method.checkout_provider);
      } catch {
        loadFailed = true;
      } finally {
        loading = false;
        Object.values(sections).forEach(section => renderMethods(section));
      }
    }

    function clearDonation(section) {
      section.method.value = '';
      section.amount.value = String(defaultAmount);
      section.followUp.value = '';
      renderMethod(section);
    }

    function sync() {
      selected.replaceChildren();
      for (const [key, label] of kits) {
        const box = boxes.get(key);
        if (!box.checked) continue;
        const remove = make('button', `${label} ×`);
        remove.type = 'button';
        remove.setAttribute('aria-label', `移除${label}`);
        remove.addEventListener('click', () => {
          box.checked = false;
          box.dispatchEvent(new Event('change', { bubbles: true }));
          summary.focus();
        });
        selected.append(remove);
      }
      for (const kind of kinds) {
        const section = sections[kind];
        section.panel.hidden = section.panel.disabled = !isUsed(kind);
        if (!isUsed(kind)) section.results.forEach(input => { input.checked = false; });
        section.donation.hidden = section.donation.disabled = !hasDonation(kind);
        if (!hasDonation(kind)) clearDonation(section);
        section.results.forEach(input => input.closest('label').classList.toggle('is-selected', input.checked));
      }
      if (kinds.some(hasDonation) && methods === undefined && !loading && !loadFailed) fetchMethods();
      status.hidden = true;
    }

    const setInitial = (initial = {}, selection = readSelection(initial)) => {
      for (const [key, box] of boxes) box.checked = key === 'syphilis_1_month' ? selection.syphilis : selection.hiv === key;
      for (const kind of kinds) {
        const section = sections[kind];
        const entry = initial.screening_donations?.[kind];
        section.historical = entry?.method_id && entry.method_label ? {
          id: entry.method_id, label: entry.method_label, follow_up_label: entry.follow_up_label, follow_up_type: entry.follow_up_type
        } : null;
        section.amount.value = String(entry?.amount ?? defaultAmount);
        section.followUp.value = entry?.follow_up_answer || '';
        section.results.forEach(input => { input.checked = input.value === `${kind}_${selection.results[kind]}`; });
        renderMethods(section, entry?.method_id || '');
      }
      sync();
    };

    container.addEventListener('change', event => {
      const option = event.target;
      if (option === boxes.get(option.value) && option.checked && option.value.startsWith('hiv_')) {
        const other = option.value === 'hiv_1_month' ? 'hiv_3_months' : 'hiv_1_month';
        if (boxes.get(other).checked) sections.hiv.results.forEach(input => { input.checked = false; });
        boxes.get(other).checked = false;
      }
      for (const section of Object.values(sections)) {
        if (option !== section.method) continue;
        section.followUp.value = '';
        renderMethod(section);
      }
      sync();
    });
    setInitial(data, saved);

    return {
      reset: () => setInitial(),
      getPanel: kind => sections[kind].panel,
      getResult,
      validate({ required = true } = {}) {
        const missing = kinds.find(kind => isUsed(kind) && !getResult(kind));
        if (!missing && (!required || kinds.some(isUsed))) return true;
        status.textContent = missing ? '請為每項已選試劑填寫判讀結果。' : '請至少選擇一項篩檢試劑。';
        status.hidden = false;
        (missing ? sections[missing].results[0] : summary).focus();
        return false;
      },
      collect(target) {
        delete target.screening_interpretation;
        delete target.hiv_window_period;
        delete target.screening_donations;
        const results = kinds.filter(kind => getResult(kind)).map(kind => `${kind}_${getResult(kind)}`);
        if (results.length) target.screening_interpretation = results;
        if (getResult('hiv')) target.hiv_window_period = hasDonation('hiv') ? '1_month' : '3_months';
        const donations = {};
        for (const kind of kinds) {
          if (!getResult(kind) || !hasDonation(kind)) continue;
          const section = sections[kind];
          const method = selectedMethod(section);
          if (!method) continue;
          const entry = { amount: Number(section.amount.value), method_id: method.id, method_label: method.label };
          if (!section.followUp.disabled && method.follow_up_label) {
            entry.follow_up_label = method.follow_up_label;
            if (method.follow_up_type) entry.follow_up_type = method.follow_up_type;
            if (section.followUp.value.trim()) entry.follow_up_answer = section.followUp.value.trim();
          }
          donations[kind] = entry;
        }
        if (Object.keys(donations).length) target.screening_donations = donations;
      }
    };
  }

  const api = { mount, readSelection };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ScreeningKits = api;
})(typeof window !== 'undefined' ? window : globalThis);
