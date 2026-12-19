(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, { className: 'material-icons notranslate', translate: false, ariaHidden: 'true' });
  const client = () => root.questionnaireSupabase;
  const model = root.ResourceCenterModel;
  const KINDS = { cash: '現金', bank: '銀行', line_pay: 'LINE Pay', other: '其他' };

  async function runTask(status, task, isCurrent, isIdentityCurrent) {
    if (!isCurrent()) return false;
    status.textContent = '…';
    const { error } = await task();
    if (!isIdentityCurrent()) return false;
    if (isCurrent()) status.textContent = error ? `✕ ${error.code === '23505' ? '重複' : error.code === '42501' ? '沒有權限' : error.message}` : '✓';
    return !error;
  }

  // Chip list: tap toggles enabled, so retiring never deletes referenced
  // rows. editOf(row), when given, adds a separate edit button so the
  // toggle tap target stays unambiguous.
  function chips(rows, table, key, labelOf, reload, status, run, colorOf, editOf, historyOf) {
    const wrap = node('div');
    wrap.append(...rows.map(row => {
      const chip = node('button', '', { type: 'button', className: `rc-chip${row.enabled ? '' : ' off'}`, title: row.enabled ? '點一下停用' : '點一下啟用' });
      if (colorOf) chip.append(node('span', '', { className: 'rc-dot', style: `background:${colorOf(row)}` }));
      chip.append(node('span', labelOf(row)), icon(row.enabled ? 'toggle_on' : 'toggle_off'));
      chip.addEventListener('click', async () => {
        if (await run(status, () => client().from(table).update({ enabled: !row.enabled }).eq(key, row[key]))) reload();
      });
      if (!editOf && !historyOf) return chip;
      const item = node('span', '', { className: 'rc-item' });
      item.append(chip);
      if (editOf) item.append(root.AdminMasterList.editButton(labelOf(row), () => editOf(row)));
      // 稽核 timeline is administrator-only (RLS); callers pass historyOf
      // only for administrators so others never see a dead button.
      if (historyOf && root.AdminAudit) {
        item.append(root.AdminAudit.historyButton(table, row[key], labelOf(row)));
      }
      return item;
    }));
    return wrap;
  }

  function addForm(fields, submit, status, reload, run) {
    const form = node('form', '', { className: 'rc-add' });
    const inputs = fields.map(field => {
      const input = field.options || field.groups
        ? node('select', '', {}) : node('input', '', { type: field.type || 'text', placeholder: field.label, maxLength: field.max || 40, required: field.required !== false });
      (field.options || []).forEach(([value, text]) => input.append(node('option', text, { value })));
      (field.groups || []).forEach(group => {
        const optgroup = node('optgroup', '', { label: group.label });
        group.options.forEach(([value, text]) => optgroup.append(node('option', text, { value })));
        input.append(optgroup);
      });
      if (field.value) input.value = field.value;
      input.setAttribute('aria-label', field.label);
      return input;
    });
    const button = node('button', '', { type: 'submit', className: 'admin-button', ariaLabel: '新增' });
    button.append(icon('add'));
    form.append(...inputs, button);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const values = Object.fromEntries(fields.map((field, i) => [field.key, inputs[i].value.trim()]));
      if (await run(status, () => submit(values))) { form.reset(); reload(); }
    });
    return form;
  }

  const list = rows => rows || [];

  async function loadStockLots(db, isCurrent) {
    const lots = [];
    let cursor = '';
    while (true) {
      let query = db.from('screening_stock_lots').select('id,kit,lot,available,catalog_item_id')
        .gt('available', 0).order('id').limit(500);
      if (cursor) query = query.gt('id', cursor);
      const { data, error } = await query;
      if (!isCurrent()) return { data: [] };
      if (error) return { data: [], error };
      lots.push(...list(data));
      if (!data || data.length < 500) return { data: lots };
      cursor = data[data.length - 1].id;
    }
  }

  async function load(panel, profile, isCurrent, isIdentityCurrent, reload) {
    const db = client();
    const isAdmin = profile.account_role === 'administrator';
    const canProduct = isAdmin || root.StaffAccess.canAccess(profile, 'inventory.manage');
    const canEvents = isAdmin || root.StaffAccess.canAccess(profile, 'site_content.manage');
    const none = { data: [] };
    const [health, accounts, codes, categories, items, lots, rules, materials, profiles, contents, relations, links] = await Promise.all([
      isAdmin ? db.rpc('get_center_health') : { data: [] },
      isAdmin ? db.from('finance_accounts').select('*').order('label') : { data: [] },
      isAdmin ? db.from('accounting_codes').select('*').order('code') : { data: [] },
      db.from('resource_categories').select('*').order('sort_order').order('label'),
      db.from('catalog_items').select('*').order('label'),
      canProduct ? loadStockLots(db, isCurrent) : none,
      isAdmin ? db.from('reconciliation_rules').select('*').order('item_kind') : { data: [] },
      canEvents ? db.from('activity_materials').select('*').order('label') : none,
      canEvents ? db.from('activity_profiles').select('*') : none,
      // Inventory staff also need the RLS-visible events so the activity
      // resource picker renders; editing activity definitions stays canEvents-only.
      (canEvents || canProduct) ? db.from('site_content').select('id,title,content_type').order('created_at', { ascending: false }).limit(200) : none,
      canEvents ? db.from('content_relations').select('*') : none,
      db.from('resource_links').select('*')
    ]);
    if (!isCurrent()) return;
    const productCategories = list(categories.data).filter(c => c.domain === 'product');
    const eventCategories = list(categories.data).filter(c => c.domain === 'event');
    const run = (status, task) => runTask(status, task, isCurrent, isIdentityCurrent);
    const status = node('span', '', { role: 'status' });
    if (lots.error) status.textContent = `✕ ${lots.error.message}`;
    const sections = {};
    const section = (id, title, glyph) => {
      const el = node('details', '', { id: `rc-${id}`, open: true });
      el.append(node('summary', ''));
      el.firstChild.append(icon(glyph), node('strong', ` ${title}`));
      sections[id] = el;
      return el;
    };
    const cards = model.cards(health.data);
    const top = node('div', '', { id: 'rc-health' });
    if (isAdmin) {
      const bar = node('div', '', { className: 'rc-bar' });
      bar.append(node('i', '', { style: `width:${model.score(health.data)}%` }));
      const grid = node('div', '', { className: 'rc-grid' });
      grid.append(...cards.map(card => {
        const button = node('button', '', { type: 'button', className: `rc-card ${card.level}` });
        button.append(node('b', card.count ? String(card.count) : '✓'), node('span', card.label));
        button.setAttribute('aria-label', `${card.label}：${card.count ? `${card.count} 項待處理` : '正常'}，點一下跳到該區段`);
        button.addEventListener('click', () => sections[card.section]?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        return button;
      }));
      top.append(bar, grid);
    }

    const accountsSection = section('accounts', model.SECTIONS.accounts, 'account_balance');
    const productsSection = section('products', model.SECTIONS.products, 'inventory_2');
    const rulesSection = section('rules', model.SECTIONS.rules, 'rule');
    if (isAdmin && !list(accounts.data).length) {
      accountsSection.append(root.AdminUI.emptyState({
        message: '尚無帳戶。', hint: '在下方填帳戶名稱與類型，按「＋」新增第一個帳戶。'
      }));
    }
    if (canProduct && !list(items.data).length) {
      productsSection.append(root.AdminUI.emptyState({
        message: '尚無產品。', hint: '在下方填產品名稱、單位與類別，按「＋」新增。'
      }));
    }

    // Shared add/edit field definitions per master entity; validation
    // and payload shaping live in ResourceCenterModel.validateMaster.
    const codeGroups = rows => model.groupCodes(rows).map(group => ({
      label: `${group.prefix} ${group.label}`,
      options: group.codes.map(c => [c.code, `${c.code} ${c.label}${c.enabled ? '' : '（已停用）'}`])
    }));
    const enabledCodes = list(codes.data).filter(c => c.enabled);
    const accountFields = [
      { key: 'label', label: '帳戶名稱', max: 40 },
      { key: 'kind', label: '類型', options: Object.entries(KINDS) },
      { key: 'accounting_code', label: '會計科目（選填）', options: [['', '未指定科目']], groups: codeGroups(enabledCodes), required: false }
    ];
    const categoryFields = [
      { key: 'label', label: '類別名稱', max: 40 },
      { key: 'color', label: '顏色', type: 'color', value: '#2563eb' }
    ];
    const itemFields = [
      { key: 'label', label: '產品名稱', max: 60 },
      { key: 'unit', label: '單位', max: 10 },
      { key: 'category_id', label: '類別', options: productCategories.filter(c => c.enabled).map(c => [c.id, c.label]) },
      { key: 'price', label: '義賣價（元，空白＝不賣）', type: 'number', max: 6, required: false }
    ];
    const materialFields = [
      { key: 'label', label: '材料名稱', max: 60 },
      { key: 'kind', label: '種類', options: [['form', '表單'], ['handout', '講義'], ['poster', '海報'], ['other', '其他']] },
      { key: 'url', label: 'https 連結（選填）', type: 'url', max: 2048, required: false }
    ];
    const insertMaster = (entity, table, extra = {}) => values => {
      const result = model.validateMaster(entity, values);
      return result.error ? { error: { message: result.error } }
        : db.from(table).insert({ ...result.payload, ...extra });
    };
    const openEdit = (entity, table, key, row, title, fields, note) => {
      root.AdminUI.editDrawer({
        title, note,
        fields: fields.map(field => ({ ...field, value: row[field.key] ?? field.value ?? '' })),
        onSubmit: async values => {
          const result = model.validateMaster(entity, values);
          if (result.error) return result;
          const ok = await run(status, () => db.from(table).update(result.payload).eq(key, row[key]));
          if (ok) reload();
          return ok ? {} : { error: '儲存未成功，可能是名稱重複或沒有權限，請確認後再試。' };
        }
      });
    };
    const stateText = row => row.enabled ? '啟用' : '停用';
    // Batch actions (issue #85): one update … in (ids) per action, so
    // RLS and the audit triggers see exactly the single-chip writes,
    // just for many rows. Reload on success via onDone.
    const masterBatch = (table, key, labelOf, extraActions = []) => ({
      key, labelOf,
      actions: [
        {
          key: 'enable', label: '批次啟用', icon: 'toggle_on',
          run: ids => db.from(table).update({ enabled: true }).in(key, ids)
        },
        {
          key: 'disable', label: '批次停用', icon: 'toggle_off',
          run: ids => db.from(table).update({ enabled: false }).in(key, ids)
        },
        ...extraActions
      ],
      onDone: reload
    });
    const masterView = scope => ({ scope, userId: profile.user_id });

    if (isAdmin) {
      const editAccount = account => openEdit('account', 'finance_accounts', 'id', account,
        `編輯帳戶：${account.label}`, accountFields);
      const editCode = code => openEdit('code', 'accounting_codes', 'code', code,
        `編輯科目：${code.code} ${code.label}`,
        [{ key: 'label', label: '科目名稱', max: 40 }],
        `代碼 ${code.code}（${model.versionLabel(code) || '未標版本'}）不可修改：代碼是對外對照的識別，改碼等於換科目；打錯碼請停用後重新新增。`
        + (code.successor_code ? `117 年度版對應代碼為 ${code.successor_code}，目前未啟用，版本更新時再切換。` : ''));
      accountsSection.append(
        root.AdminMasterList.create({
          rows: list(accounts.data),
          csv: {
            name: '帳戶', headers: ['帳戶名稱', '類型', '會計科目', '狀態'],
            rowOf: a => [a.label, KINDS[a.kind] || a.kind, a.accounting_code || '', stateText(a)]
          },
          batch: masterBatch('finance_accounts', 'id', a => a.label || ''),
          savedView: masterView('master-accounts'),
          renderBody: rows => chips(rows, 'finance_accounts', 'id',
            a => `${a.label}${a.accounting_code ? ` · ${a.accounting_code}` : ''}`, reload, status, run, null, editAccount, true)
        }),
        ...list(accounts.data).map(account => {
          const form = node('form', '', { className: 'rc-add' });
          const select = node('select', '', { ariaLabel: `${account.label}的會計科目` });
          select.append(node('option', '未指定科目', { value: '' }));
          codeGroups(list(codes.data).filter(c => c.enabled || c.code === account.accounting_code))
            .forEach(group => {
              const optgroup = node('optgroup', '', { label: group.label });
              group.options.forEach(([value, label]) => optgroup.append(node('option', label, { value })));
              select.append(optgroup);
            });
          select.value = account.accounting_code || '';
          const save = node('button', '儲存科目', { type: 'submit', className: 'admin-button' });
          form.append(node('span', account.label), select, save);
          form.addEventListener('submit', async event => {
            event.preventDefault();
            if (await run(status, () => db.from('finance_accounts').update({ accounting_code: select.value || null }).eq('id', account.id))) reload();
          });
          return form;
        }),
        addForm(accountFields, insertMaster('account', 'finance_accounts'), status, reload, run),
        node('p', '會計科目依商業會計項目表 112 年度版；117 年度版對照科目已保留、未啟用，版本更新時再切換。',
          { className: 'admin-muted rc-version-note' }),
        root.AdminMasterList.create({
          rows: list(codes.data),
          csv: {
            name: '會計科目', headers: ['科目代碼', '科目名稱', '版本', '117版對應代碼', '狀態'],
            rowOf: c => [c.code, c.label, model.versionLabel(c), c.successor_code || '', stateText(c)]
          },
          batch: masterBatch('accounting_codes', 'code', c => `${c.code} ${c.label}`),
          savedView: masterView('master-codes'),
          renderBody: rows => {
            const wrap = node('div');
            wrap.append(...model.groupCodes(rows).map(group => {
              const details = node('details', '', { className: 'rc-code-group', open: true });
              details.append(node('summary', `${group.prefix} ${group.label}（${group.codes.length}）`));
              details.append(chips(group.codes, 'accounting_codes', 'code',
                c => `${c.code} ${c.label}`, reload, status, run, null, editCode, true));
              return details;
            }));
            return wrap;
          }
        }),
        addForm([{ key: 'code', label: '科目代碼', max: 20 }, { key: 'label', label: '科目名稱', max: 40 }],
          values => {
            if (!model.validCode(values.code)) return { error: { message: '代碼格式不符' } };
            const result = model.validateMaster('code', values);
            return result.error ? { error: { message: result.error } }
              : db.from('accounting_codes').insert({ code: model.normalizeCode(values.code), ...result.payload });
          },
          status, reload, run));
      rulesSection.append(...list(rules.data).map(rule => {
        const label = node('label', '', { className: 'rc-chip' });
        const box = node('input', '', { type: 'checkbox', checked: rule.enabled });
        box.addEventListener('change', async () => {
          if (!(await run(status, () => db.from('reconciliation_rules').update({ enabled: box.checked, changed_by: profile.user_id, changed_at: new Date().toISOString() }).eq('item_kind', rule.item_kind)))) box.checked = !box.checked;
        });
        label.append(box, node('span', root.ReconciliationModel?.ITEM_KINDS?.[rule.item_kind] || rule.item_kind));
        if (rule.item_kind === 'cash_amount_mismatch') {
          const tol = node('input', '', { type: 'number', min: 0, max: 1000, value: rule.tolerance, title: '容許差額（元）', ariaLabel: '容許差額', style: 'width:5rem' });
          tol.addEventListener('change', () => run(status, () => db.from('reconciliation_rules').update({ tolerance: Math.min(1000, Math.max(0, Math.trunc(tol.valueAsNumber) || 0)) }).eq('item_kind', rule.item_kind)));
          label.append(icon('straighten'), tol, root.AdminUI.help('「容許差額」是現金對帳可接受的誤差上限（元）；差額在此範圍內不列為待處理差異。', '容許差額說明'));
        }
        return label;
      }));
    }
    if (canProduct) {
      const categoryName = id => productCategories.find(c => c.id === id)?.label || '';
      const editCategory = category => openEdit('category', 'resource_categories', 'id', category,
        `編輯類別：${category.label}`, categoryFields);
      const editItem = item => openEdit('item', 'catalog_items', 'id', item,
        `編輯產品：${item.label}`, itemFields);
      productsSection.append(
        root.AdminMasterList.create({
          rows: productCategories,
          csv: {
            name: '產品類別', headers: ['類別名稱', '顏色', '狀態'],
            rowOf: c => [c.label, c.color, stateText(c)]
          },
          batch: masterBatch('resource_categories', 'id', c => c.label || ''),
          savedView: masterView('master-product-categories'),
          renderBody: rows => chips(rows, 'resource_categories', 'id', c => c.label, reload, status, run, c => c.color, editCategory, isAdmin)
        }),
        addForm(categoryFields, insertMaster('category', 'resource_categories', { domain: 'product' }), status, reload, run),
        root.AdminMasterList.create({
          rows: list(items.data),
          csv: {
            name: '產品', headers: ['產品名稱', '單位', '類別', '義賣價', '狀態'],
            rowOf: i => [i.label, i.unit, categoryName(i.category_id), i.sellable ? i.price : '', stateText(i)]
          },
          batch: masterBatch('catalog_items', 'id', i => i.label || '',
            productCategories.some(c => c.enabled) ? [{
              key: 'recategorize', label: '批次改類別', icon: 'category',
              selectLabel: '改到哪個產品類別',
              options: productCategories.filter(c => c.enabled).map(c => [c.id, c.label]),
              run: (ids, categoryId) => categoryId
                ? db.from('catalog_items').update({ category_id: categoryId }).in('id', ids)
                : { error: { code: '22023' } }
            }] : []),
          savedView: masterView('master-products'),
          renderBody: rows => chips(rows, 'catalog_items', 'id',
            i => `${i.label}（${i.unit}）${i.sellable ? ` $${i.price}` : ''}`, reload, status, run, null, editItem, isAdmin)
        }),
        addForm(itemFields, insertMaster('item', 'catalog_items'), status, reload, run));
      if (root.AdminImport) {
        const importButton = node('button', '', { type: 'button', className: 'admin-button secondary' });
        importButton.append(icon('upload_file'), node('span', '匯入產品 CSV'));
        importButton.addEventListener('click', () => root.AdminImport.open({
          kind: 'product', db,
          categories: productCategories.map(c => ({ label: c.label, enabled: c.enabled })),
          existing: list(items.data).map(i => ({ label: i.label, category: categoryName(i.category_id) })),
          onDone: reload
        }));
        productsSection.append(importButton);
      }
      const activeItems = list(items.data).filter(item => item.enabled);
      const needsProduct = list(lots.data).filter(lot => !list(items.data).some(item => item.id === lot.catalog_item_id && item.enabled));
      if (needsProduct.length) productsSection.append(node('h3', '指定庫存批次產品'));
      productsSection.append(...needsProduct.map(lot => {
        const form = node('form', '', { className: 'rc-add' });
        const select = node('select', '', { ariaLabel: `批次 ${lot.kit} ${lot.lot} 的產品`, required: true });
        select.append(node('option', '選擇產品', { value: '' }), ...activeItems.map(item => node('option', item.label, { value: item.id })));
        const save = node('button', '指定產品', { type: 'submit', className: 'admin-button', disabled: !activeItems.length });
        form.append(node('span', `${lot.kit} · ${lot.lot}（${lot.available}）`), select, save);
        form.addEventListener('submit', async event => {
          event.preventDefault();
          if (!select.value) return;
          if (await run(status, () => db.rpc('assign_stock_lot_item', { p_lot_id: lot.id, p_item_id: select.value }))) reload();
        });
        return form;
      }));
    }

    const activitiesSection = section('activities', model.SECTIONS.activities, 'event');
    const linksSection = section('links', model.SECTIONS.links, 'link');
    if (canEvents) {
      const events = list(contents.data).filter(c => c.content_type === 'event');
      const news = list(contents.data).filter(c => c.content_type === 'news');
      const profileOf = id => list(profiles.data).find(p => p.content_id === id);
      const eventCategoryFields = categoryFields.map(field =>
        field.key === 'color' ? { ...field, value: '#dc2626' } : field);
      const materialKinds = Object.fromEntries(materialFields[1].options);
      activitiesSection.append(
        root.AdminMasterList.create({
          rows: eventCategories,
          csv: {
            name: '活動類別', headers: ['類別名稱', '顏色', '狀態'],
            rowOf: c => [c.label, c.color, stateText(c)]
          },
          batch: masterBatch('resource_categories', 'id', c => c.label || ''),
          savedView: masterView('master-event-categories'),
          renderBody: rows => chips(rows, 'resource_categories', 'id', c => c.label, reload, status, run, c => c.color,
            category => openEdit('category', 'resource_categories', 'id', category,
              `編輯類別：${category.label}`, eventCategoryFields), isAdmin)
        }),
        addForm(eventCategoryFields, insertMaster('category', 'resource_categories', { domain: 'event' }), status, reload, run),
        root.AdminMasterList.create({
          rows: list(materials.data),
          csv: {
            name: '活動材料', headers: ['材料名稱', '種類', '連結', '狀態'],
            rowOf: m => [m.label, materialKinds[m.kind] || m.kind, m.url || '', stateText(m)]
          },
          batch: masterBatch('activity_materials', 'id', m => m.label || ''),
          savedView: masterView('master-materials'),
          renderBody: rows => chips(rows, 'activity_materials', 'id', m => m.label, reload, status, run, null,
            material => openEdit('material', 'activity_materials', 'id', material,
              `編輯材料：${material.label}`, materialFields), isAdmin)
        }),
        addForm(materialFields, insertMaster('material', 'activity_materials'), status, reload, run));

      const eventSelect = node('select', '', { ariaLabel: '選擇活動' });
      events.forEach(e => eventSelect.append(node('option', e.title, { value: e.id })));
      const profileBox = node('div', '', { className: 'rc-add' });
      const drawProfile = () => {
        const current = profileOf(eventSelect.value) || {};
        const cat = node('select', '', { ariaLabel: '類別' });
        cat.append(node('option', '類別', { value: '' }), ...eventCategories.filter(c => c.enabled || c.id === current.category_id).map(c => node('option', c.label, { value: c.id })));
        cat.value = current.category_id || '';
        const freq = node('select', '', { ariaLabel: '頻率' });
        Object.entries(model.FREQUENCIES).forEach(([value, text]) => freq.append(node('option', text, { value })));
        freq.value = current.frequency || 'once';
        const detail = node('input', '', { maxLength: 80, placeholder: '細項', ariaLabel: '細項', value: current.detail || '' });
        const save = node('button', '', { type: 'button', className: 'admin-button', ariaLabel: '儲存' });
        save.append(icon('save'));
        save.addEventListener('click', async () => {
          if (await run(status, () => db.from('activity_profiles').upsert({ content_id: eventSelect.value, category_id: cat.value || null, frequency: freq.value, detail: detail.value.trim() }))) reload();
        });
        profileBox.replaceChildren(cat, freq, detail, save);
      };
      eventSelect.addEventListener('change', drawProfile);
      if (events.length) { activitiesSection.append(eventSelect, profileBox); drawProfile(); }

      const relationBox = node('div');
      const newsSelect = node('select', '', { ariaLabel: '選擇新聞' });
      news.forEach(n => newsSelect.append(node('option', n.title, { value: n.id })));
      const titleOf = id => list(contents.data).find(c => c.id === id)?.title || id;
      relationBox.append(...list(relations.data).map(r => {
        const chip = node('button', '', { type: 'button', className: 'rc-chip', title: '點一下取消關聯' });
        chip.append(icon('newspaper'), node('span', `${titleOf(r.news_id)} → ${titleOf(r.event_id)}`), icon('close'));
        chip.addEventListener('click', async () => { if (await run(status, () => db.from('content_relations').delete().match(r))) reload(); });
        return chip;
      }));
      const relate = node('button', '', { type: 'button', className: 'admin-button', ariaLabel: '關聯新聞與活動' });
      relate.append(icon('add_link'));
      relate.addEventListener('click', async () => {
        if (await run(status, () => db.from('content_relations').insert({ news_id: newsSelect.value, event_id: eventSelect.value }))) reload();
      });
      if (news.length && events.length) activitiesSection.append(node('div', '', { className: 'rc-add' }), newsSelect, relate, relationBox);
    }

    // Shared picker: tap a resource to attach it to an activity or a screening kind.
    const resourceChoices = [
      ...list(items.data).map(i => ({ type: 'catalog_item', id: i.id, label: i.label, enabled: i.enabled, glyph: 'inventory_2' })),
      ...list(accounts.data).map(a => ({ type: 'finance_account', id: a.id, label: a.label, enabled: a.enabled, glyph: 'account_balance_wallet' })),
      ...list(materials.data).map(m => ({ type: 'material', id: m.id, label: m.label, enabled: m.enabled, glyph: 'description' }))
    ];
    const picker = (contextType, contexts) => {
      const box = node('div');
      const pick = node('select', '', { ariaLabel: contextType === 'event' ? '活動' : '篩檢' });
      contexts.forEach(([value, text]) => pick.append(node('option', text, { value })));
      const draw = () => {
        const attached = list(links.data).filter(l => l.context_type === contextType && l.context_key === pick.value);
        const row = node('div');
        row.append(...resourceChoices.filter(choice => choice.enabled || attached.some(l => l.resource_type === choice.type && l.resource_id === choice.id)).map(choice => {
          const link = attached.find(l => l.resource_type === choice.type && l.resource_id === choice.id);
          const chip = node('button', '', { type: 'button', className: `rc-chip${link ? '' : ' off'}`, ariaPressed: String(Boolean(link)) });
          chip.append(icon(choice.glyph), node('span', `${choice.label}${choice.enabled ? '' : '（已停用）'}`), icon(link ? 'check_circle' : 'radio_button_unchecked'));
          chip.addEventListener('click', async () => {
            const ok = await run(status, () => link
              ? db.from('resource_links').delete().eq('id', link.id)
              : db.from('resource_links').insert({ resource_type: choice.type, resource_id: choice.id, context_type: contextType, context_key: pick.value }));
            if (ok) reload();
          });
          return chip;
        }));
        box.replaceChildren(pick, row);
      };
      pick.addEventListener('change', draw);
      draw();
      return box;
    };
    if (resourceChoices.length) {
      const eventContexts = list(contents.data).filter(c => c.content_type === 'event').map(c => [c.id, c.title]);
      if (eventContexts.length) linksSection.append(picker('event', eventContexts));
      linksSection.append(picker('screening', [['hiv', 'HIV 篩檢'], ['syphilis', '梅毒篩檢']]));
    }

    const guide = node('div', '', { className: 'rc-add rc-guide', hidden: localStorage.getItem('rcGuideSeen') === '1' });
    guide.append(...model.GUIDE.map(step => { const chip = node('span', '', { className: 'rc-chip' }); chip.append(icon(step.icon), node('span', step.text)); return chip; }));
    const dismiss = node('button', '', { type: 'button', className: 'rc-chip', ariaLabel: '知道了' });
    dismiss.append(icon('done'));
    dismiss.addEventListener('click', () => { localStorage.setItem('rcGuideSeen', '1'); guide.hidden = true; });
    guide.append(dismiss);
    guide.id = 'rc-guide';
    const help = node('button', '', { type: 'button', className: 'rc-chip rc-help', ariaLabel: '使用教學', ariaExpanded: String(guide.hidden === false) });
    help.setAttribute('aria-controls', guide.id);
    help.append(icon('help_outline'));
    help.addEventListener('click', () => { guide.hidden = !guide.hidden; help.setAttribute('aria-expanded', String(!guide.hidden)); });
    const header = root.AdminUI.panelHeader({
      title: '總務主檔',
      description: '維護帳戶、商品、規則與活動主檔，供收銀、庫存與內容引用。',
      actions: [help]
    });
    panel.replaceChildren(header, guide, top,
      ...[accountsSection, productsSection, rulesSection, activitiesSection, linksSection].filter(el => el.children.length > 1), status);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('resource-center');
    if (!panel || !client()) return;
    let generation = 0;
    let panelProfileId = null;
    let authIdentity;
    const reset = profile => {
      const identity = ++generation;
      panelProfileId = profile?.user_id || null;
      panel.replaceChildren();
      const ok = profile?.approval_status === 'approved' && profile.privacy_consent_at
        && (profile.account_role === 'administrator' || root.StaffAccess.canAccess(profile, 'inventory.manage')
          || root.StaffAccess.canAccess(profile, 'site_content.manage'));
      if (!ok) { root.AdminLazy?.cancel('admin-resource-center'); return; }
      let revision = 0;
      const reload = () => {
        if (identity !== generation) return;
        const current = ++revision;
        load(panel, profile, () => identity === generation && current === revision, () => identity === generation, reload);
      };
      if (root.AdminLazy) root.AdminLazy.onPanelFirstOpen('admin-panel-center', 'admin-resource-center', reload);
      else reload();
    };
    document.addEventListener('staff-profile-ready', event => {
      if (event.detail?.user_id && authIdentity !== undefined && event.detail.user_id !== authIdentity) return;
      reset(event.detail);
    });
    client().auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || session?.user?.id) {
        authIdentity = session?.user?.id || null;
        if (event === 'SIGNED_OUT' || (panelProfileId && authIdentity !== panelProfileId)) reset(null);
      }
    });
  });
})(window);
