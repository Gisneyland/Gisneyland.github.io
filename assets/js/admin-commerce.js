(function (root) {
  'use strict';
  // 捐款與義賣設定 (finance subtab). Decoupled module: owns only this panel,
  // talks to commerce_settings + catalog_items public fields, and reuses
  // AdminUI/StaffAccess. Publishing rules live in CommerceModel and are
  // re-enforced by the database; legacy (2020) donation details are never
  // pre-filled here — staff confirm first, then type them in.
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, { className: 'material-icons notranslate', translate: false, ariaHidden: 'true' });
  const client = () => root.questionnaireSupabase;
  const model = root.CommerceModel;
  const money = value => (value == null ? '—' : `$${Number(value).toLocaleString('zh-TW')}`);

  const missingTable = error => /commerce_settings|public_visible|schema cache|does not exist/i.test(error?.message || '');

  function field(labelText, input, hint) {
    const label = node('label', '', { className: 'commerce-field' });
    label.append(node('span', labelText), input);
    if (hint) label.append(node('small', hint, { className: 'admin-muted' }));
    return label;
  }
  const textInput = (value, max, placeholder) =>
    node('input', '', { type: 'text', value: value || '', maxLength: max, placeholder: placeholder || '', autocomplete: 'off' });
  const checkInput = checked => node('input', '', { type: 'checkbox', checked: Boolean(checked) });

  async function load(panel, profile, isCurrent, reload) {
    const db = client();
    const isAdmin = profile.account_role === 'administrator';
    const canProduct = isAdmin || root.StaffAccess.canAccess(profile, 'inventory.manage');
    const [settingsRes, itemsRes, stockRes] = await Promise.all([
      db.from('commerce_settings').select('*').eq('id', true).maybeSingle(),
      db.from('catalog_items').select('id,label,unit,price,sellable,enabled,public_visible,public_image_url,public_description,public_sort_order')
        .eq('sellable', true).order('label'),
      db.rpc('pos_list_items')
    ]);
    if (!isCurrent()) return;
    const status = node('p', '', { className: 'admin-status', role: 'status', hidden: true });
    const say = text => { status.textContent = text; status.hidden = !text; };
    const head = root.AdminUI.panelHeader({
      title: '捐款與義賣設定',
      description: '設定公開捐款資訊與義賣商品展示。未確認、未開啟公開前，前台不會顯示帳號等資訊。'
    });
    if (settingsRes.error || itemsRes.error) {
      const error = settingsRes.error || itemsRes.error;
      panel.replaceChildren(head, root.AdminUI.emptyState({
        message: missingTable(error) ? '此功能尚未啟用。' : '載入失敗。',
        hint: missingTable(error)
          ? '請管理員確認系統已更新（套用捐款與義賣設定）後再回來。'
          : root.AdminUI.errorText(error)
      }), status);
      return;
    }
    const settings = settingsRes.data || {};
    const stock = new Map((stockRes.data || []).map(row => [row.id, Number(row.on_hand)]));

    // --- Donation + ordering settings form -------------------------------
    const inputs = {
      love_code: textInput(settings.love_code, 7, '例：3–7 位數字'),
      account_name: textInput(settings.account_name, 80, '戶名'),
      bank_name: textInput(settings.bank_name, 40, '例：合作金庫 台大分行'),
      bank_code: textInput(settings.bank_code, 3, '3 位數字'),
      account_number: textInput(settings.account_number, 24, '確認後再填，勿照抄舊資料'),
      donation_url: textInput(settings.donation_url, 500, 'https://…'),
      donation_note: textInput(settings.donation_note, 500, '例：專款專用說明'),
      order_form_url: textInput(settings.order_form_url, 500, 'https://…（訂購表單）'),
      onsite_note: textInput(settings.onsite_note, 500, '例：開放時間可至部屋現場購買')
    };
    const donationVerified = checkInput(settings.donation_verified_at);
    const donationPublic = checkInput(settings.donation_public);
    const charityVerified = checkInput(settings.charity_verified_at);
    const charityPublic = checkInput(settings.charity_public);
    const syncPublic = () => {
      donationPublic.disabled = !isAdmin || !donationVerified.checked;
      if (!donationVerified.checked) donationPublic.checked = false;
      charityPublic.disabled = !isAdmin || !charityVerified.checked;
      if (!charityVerified.checked) charityPublic.checked = false;
    };
    donationVerified.addEventListener('change', syncPublic);
    charityVerified.addEventListener('change', syncPublic);
    Object.values(inputs).forEach(input => { input.disabled = !isAdmin; });
    [donationVerified, charityVerified].forEach(input => { input.disabled = !isAdmin; });
    syncPublic();

    const toggle = (input, labelText) => {
      const label = node('label', '', { className: 'commerce-toggle' });
      label.append(input, node('span', labelText));
      return label;
    };
    const badge = (verifiedAt, isPublic) => node('span',
      isPublic ? '已公開' : verifiedAt ? '已確認・未公開' : '待確認',
      { className: `commerce-badge ${isPublic ? 'on' : verifiedAt ? 'ok' : 'pending'}` });

    const form = node('form', '', { className: 'commerce-form' });
    const donationSection = node('fieldset', '', { className: 'commerce-section' });
    const donationLegend = node('legend', '捐款資訊 ');
    donationLegend.append(badge(settings.donation_verified_at, settings.donation_public));
    donationSection.append(donationLegend,
      node('p', '舊站捐款資料為 2020 年版本，未經工作人員向基金會確認前請勿填入或公開。', { className: 'admin-muted' }),
      field('發票愛心碼', inputs.love_code), field('帳戶名稱（戶名）', inputs.account_name),
      field('銀行／分行', inputs.bank_name), field('銀行代碼', inputs.bank_code),
      field('帳號', inputs.account_number, '只有「已確認」且「公開」都開啟時，前台才會顯示。'),
      field('捐款連結', inputs.donation_url), field('捐款說明', inputs.donation_note),
      toggle(donationVerified, '已向工作人員／基金會確認以上捐款資訊'),
      toggle(donationPublic, '在前台公開捐款資訊'));
    const charitySection = node('fieldset', '', { className: 'commerce-section' });
    const charityLegend = node('legend', '義賣訂購方式 ');
    charityLegend.append(badge(settings.charity_verified_at, settings.charity_public));
    charitySection.append(charityLegend,
      field('訂購表單連結', inputs.order_form_url, '舊表單是否仍收件需先確認。'),
      field('現場購買說明', inputs.onsite_note),
      toggle(charityVerified, '已確認訂購方式與下方公開商品'),
      toggle(charityPublic, '在前台公開義賣商品與訂購方式'));
    const save = node('button', '', { type: 'submit', className: 'admin-button', disabled: !isAdmin });
    save.append(icon('save'), node('span', '儲存設定'));
    form.append(donationSection, charitySection, save);
    if (!isAdmin) form.append(node('p', '只有管理員可以修改捐款／義賣設定；你目前只能檢視。', { className: 'admin-muted' }));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!isCurrent() || !isAdmin) return;
      const raw = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value]));
      raw.donation_verified = donationVerified.checked;
      raw.donation_public = donationPublic.checked;
      raw.charity_verified = charityVerified.checked;
      raw.charity_public = charityPublic.checked;
      const errors = model.validateSettings(raw);
      if (errors.length) { say(`✕ ${errors.join('；')}`); return; }
      const s = model.normalizeSettings(raw);
      const now = new Date().toISOString();
      const payload = {
        id: true, love_code: s.love_code, account_name: s.account_name, bank_name: s.bank_name,
        bank_code: s.bank_code, account_number: s.account_number, donation_url: s.donation_url,
        donation_note: s.donation_note, donation_public: s.donation_public,
        donation_verified_at: s.donation_verified ? (settings.donation_verified_at || now) : null,
        donation_verified_by: s.donation_verified ? profile.user_id : null,
        order_form_url: s.order_form_url, onsite_note: s.onsite_note,
        charity_public: s.charity_public,
        charity_verified_at: s.charity_verified ? (settings.charity_verified_at || now) : null,
        charity_verified_by: s.charity_verified ? profile.user_id : null,
        updated_by: profile.user_id, updated_at: now
      };
      save.disabled = true;
      const { error } = await db.from('commerce_settings').upsert(payload, { onConflict: 'id' });
      if (!isCurrent()) return;
      save.disabled = false;
      if (error) say(`✕ ${root.AdminUI.errorText(error)}`);
      else { say('✓ 已儲存'); reload('✓ 設定已儲存'); }
    });

    // --- Charity products (catalog_items public fields) ------------------
    const productSection = node('section', '', { className: 'commerce-section', ariaLabel: '義賣商品公開展示' });
    productSection.append(node('h3', '義賣商品公開展示'),
      node('p', '商品來自「總務主檔」產品主檔，且須已啟用義賣（可販售＋價格）才會出現在這裡；公開展示另外開關，庫存與 POS 共用。', { className: 'admin-muted' }));
    const items = itemsRes.data || [];
    if (!items.length) {
      productSection.append(root.AdminUI.emptyState({
        message: '目前沒有可販售商品。',
        hint: '先到「總務主檔」新增商品並啟用義賣，再回來設定公開展示。',
        actionLabel: '前往總務主檔',
        onAction: () => root.AdminUI.openPanel('admin-tab-center')
      }));
    }
    items.forEach(item => {
      const row = node('form', '', { className: 'commerce-item' });
      const visible = checkInput(item.public_visible);
      visible.disabled = !canProduct;
      const image = textInput(item.public_image_url, 500, '圖片 https 網址（選填）');
      const description = textInput(item.public_description, 500, '公開說明（選填）');
      const sort = node('input', '', { type: 'number', min: 0, max: 9999, value: item.public_sort_order ?? 100, ariaLabel: '排序' });
      [image, description, sort].forEach(input => { input.disabled = !canProduct; });
      const title = node('div', '', { className: 'commerce-item-title' });
      title.append(node('strong', item.label),
        node('span', `${money(item.price)}／${item.unit || '個'}・庫存 ${stock.has(item.id) ? stock.get(item.id) : '—'}${item.enabled ? '' : '・已停用'}`, { className: 'admin-muted' }));
      const saveItem = node('button', '', { type: 'submit', className: 'admin-button secondary', disabled: !canProduct });
      saveItem.append(icon('save'), node('span', '儲存'));
      row.append(title, toggle(visible, '公開展示'), field('圖片網址', image), field('公開說明', description), field('排序', sort), saveItem);
      row.addEventListener('submit', async event => {
        event.preventDefault();
        if (!isCurrent() || !canProduct) return;
        const imageUrl = image.value.trim();
        if (imageUrl && !model.httpsUrl(imageUrl)) { say('✕ 圖片網址必須是 https'); return; }
        saveItem.disabled = true;
        const { error } = await db.from('catalog_items').update({
          public_visible: visible.checked,
          public_image_url: model.httpsUrl(imageUrl),
          public_description: description.value.trim() || null,
          public_sort_order: Math.min(9999, Math.max(0, Math.trunc(sort.valueAsNumber) || 0))
        }).eq('id', item.id);
        if (!isCurrent()) return;
        saveItem.disabled = false;
        say(error ? `✕ ${root.AdminUI.errorText(error)}` : `✓ ${item.label} 已儲存`);
      });
      productSection.append(row);
    });
    if (!canProduct) productSection.append(node('p', '需要庫存管理權限才能修改商品公開展示。', { className: 'admin-muted' }));

    panel.replaceChildren(head, form, productSection, status);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('commerce-settings');
    if (!panel || !client() || !model) return;
    let generation = 0;
    let profileIdentity = null;
    const start = (profile, notice) => {
      const current = ++generation;
      const isCurrent = () => generation === current;
      return load(panel, profile, isCurrent, message => (isCurrent() ? start(profile, message) : undefined))
        .then(() => { if (notice && isCurrent()) panel.append(node('p', notice, { className: 'admin-status', role: 'status' })); });
    };
    const reset = profile => {
      generation++;
      profileIdentity = profile?.user_id || null;
      panel.replaceChildren();
      const allowed = profile?.approval_status === 'approved' && profile.privacy_consent_at
        && (profile.account_role === 'administrator'
          || root.StaffAccess.canAccess(profile, 'accounting.read')
          || root.StaffAccess.canAccess(profile, 'inventory.manage'));
      if (allowed) {
        if (root.AdminLazy) root.AdminLazy.onPanelFirstOpen('admin-panel-commerce', 'admin-commerce', () => start(profile));
        else start(profile);
      } else root.AdminLazy?.cancel('admin-commerce');
    };
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    let identity;
    client().auth.onAuthStateChange((event, session) => {
      const next = session?.user?.id || null;
      if (event === 'SIGNED_OUT' || (profileIdentity ? next !== profileIdentity : identity !== undefined && next !== identity)) reset(null);
      identity = next;
    });
  });
})(window);
