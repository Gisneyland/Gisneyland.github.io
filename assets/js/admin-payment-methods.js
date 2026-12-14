document.addEventListener('DOMContentLoaded', () => {
  const panel = document.getElementById('payment-method-settings');
  const client = window.questionnaireSupabase;
  if (!panel || !client || !window.PaymentMethods) return;

  const form = document.getElementById('payment-method-settings-form');
  const fields = document.getElementById('payment-method-settings-fields');
  const followUpLabel = document.getElementById('payment-method-follow-up-label');
  const reload = document.getElementById('payment-method-settings-reload');
  const status = document.getElementById('payment-method-settings-status');
  const { method, label, follow_up_type, follow_up_label, account_display, checkout_provider, settlement, account_id, payment_url, sort_order, enabled } = form.elements;
  let methods = [];
  let sessionVersion = 0;
  let hasLoaded = false;

  function showStatus(message, error = false) {
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  function setBusy(busy) {
    fields.disabled = busy || !hasLoaded;
    reload.disabled = busy;
  }

  function syncFollowUp() {
    followUpLabel.hidden = !follow_up_type.value;
    follow_up_label.required = Boolean(follow_up_type.value);
    follow_up_label.disabled = !follow_up_type.value;
  }

  function syncCheckoutProvider() {
    const verified = checkout_provider.value === 'line_pay';
    payment_url.disabled = verified;
    settlement.disabled = verified;
    settlement.required = !verified;
    payment_url.setCustomValidity('');
  }

  function populateFields() {
    const current = methods.find(item => item.id === method.value);
    label.value = current?.label || '';
    follow_up_type.value = current?.follow_up_type || '';
    follow_up_label.value = current?.follow_up_label || '';
    account_display.value = current?.account_display || '';
    checkout_provider.value = current?.checkout_provider || '';
    if (account_id) account_id.value = current?.account_id || '';
    settlement.value = current?.settlement && current.settlement !== 'line_pay' ? current.settlement : '';
    payment_url.value = current?.payment_url || '';
    sort_order.value = current?.sort_order ?? 100;
    enabled.checked = current?.enabled ?? true;
    syncFollowUp();
    syncCheckoutProvider();
  }

  function render(selectedId = '') {
    method.replaceChildren(new Option('新增付款方式', ''), ...methods.map(item =>
      new Option(`${item.label}${item.enabled ? '' : '（已停用）'}`, item.id)
    ));
    method.value = methods.some(item => item.id === selectedId) ? selectedId : '';
    populateFields();
  }

  function setAccess(allowed) {
    sessionVersion += 1;
    panel.hidden = !allowed;
    if (!allowed) panel.open = false;
    methods = [];
    hasLoaded = false;
    if (account_id) account_id.replaceChildren(new Option('未指定', ''));
    render();
    showStatus('');
    setBusy(false);
    if (allowed && panel.open) load();
  }

  async function loadAccounts() {
    const [accounts, links] = await Promise.all([
      client.from('finance_accounts').select('id,label,enabled').order('label'),
      client.from('payment_methods').select('id,account_id')
    ]);
    if (accounts.error || links.error) throw accounts.error || links.error;
    return { accounts: accounts.data, links: links.data };
  }

  async function load() {
    if (panel.hidden || reload.disabled) return;
    const version = sessionVersion;
    const selectedId = method.value;
    setBusy(true);
    showStatus('正在載入付款方式。');
    try {
      const data = await window.PaymentMethods.load(client, { includeDisabled: true });
      if (version !== sessionVersion) return;
      const accountData = account_id ? await loadAccounts() : null;
      if (version !== sessionVersion) return;
      if (accountData) {
        const byId = new Map(accountData.links.map(row => [row.id, row.account_id]));
        methods = data.map(item => ({ ...item, account_id: byId.get(item.id) || '' }));
        const linkedIds = new Set(methods.map(item => item.account_id));
        const options = accountData.accounts.filter(row => row.enabled || linkedIds.has(row.id)).map(row => {
          const option = new Option(`${row.label}${row.enabled ? '' : '（已停用）'}`, row.id);
          option.disabled = !row.enabled;
          return option;
        });
        account_id.replaceChildren(new Option('未指定', ''), ...options);
      } else {
        methods = data;
      }
      hasLoaded = true;
      render(selectedId);
      showStatus(`共 ${methods.length} 種付款方式。`);
    } catch {
      if (version === sessionVersion) showStatus('無法載入付款方式，請重試。', true);
    } finally {
      if (version === sessionVersion) setBusy(false);
    }
  }

  document.addEventListener('staff-profile-ready', event => {
    const profile = event.detail;
    setAccess(profile?.account_role === 'administrator'
      && profile.approval_status === 'approved' && Boolean(profile.privacy_consent_at));
  });
  client.auth.onAuthStateChange(event => {
    if (event === 'SIGNED_OUT') setAccess(false);
  });
  panel.addEventListener('toggle', () => {
    if (panel.open && !hasLoaded) load();
  });
  reload.addEventListener('click', load);
  method.addEventListener('change', populateFields);
  follow_up_type.addEventListener('change', syncFollowUp);
  checkout_provider.addEventListener('change', syncCheckoutProvider);
  payment_url.addEventListener('input', () => payment_url.setCustomValidity(''));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (panel.hidden || fields.disabled) return;
    label.value = label.value.trim();
    follow_up_label.value = follow_up_label.value.trim();
    const configuredUrl = payment_url.value.trim();
    const paymentUrl = window.PaymentMethods.normalizePaymentUrl(configuredUrl);
    const provider = checkout_provider.value === 'line_pay' ? 'line_pay' : null;
    payment_url.setCustomValidity(!provider && configuredUrl && !paymentUrl ? '請輸入有效的 HTTPS 付款連結，不可包含帳號密碼。' : '');
    if (!form.reportValidity()) return;

    const version = sessionVersion;
    const id = method.value;
    const type = follow_up_type.value || null;
    const payload = {
      label: label.value,
      follow_up_type: type,
      follow_up_label: type ? follow_up_label.value : null,
      account_display: account_display.value.trim() || null,
      checkout_provider: provider,
      settlement: provider ? 'line_pay' : settlement.value,
      ...(account_id ? { account_id: account_id.value || null } : {}),
      payment_url: paymentUrl,
      sort_order: sort_order.valueAsNumber,
      enabled: enabled.checked
    };
    setBusy(true);
    showStatus('正在儲存付款方式。');
    try {
      const table = client.from('payment_methods');
      const query = id ? table.update(payload).eq('id', id) : table.insert(payload);
      const { data, error } = await query.select('id').single();
      if (error) throw error;
      if (version !== sessionVersion) return;

      const saved = { ...payload, id: data.id };
      methods = methods.filter(item => item.id !== saved.id).concat(saved);
      methods.sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));
      render(saved.id);
      showStatus('已儲存付款方式。');
    } catch {
      if (version === sessionVersion) showStatus('無法儲存付款方式，請確認權限或稍後重試。', true);
    } finally {
      if (version === sessionVersion) setBusy(false);
    }
  });
});
