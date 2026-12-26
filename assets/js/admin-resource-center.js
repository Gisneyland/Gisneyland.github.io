(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, { className: 'material-icons notranslate', translate: false, ariaHidden: 'true' });
  const client = () => root.questionnaireSupabase;
  const model = root.ResourceCenterModel;
  const KINDS = { cash: '現金', bank: '銀行', line_pay: 'LINE Pay', other: '其他' };
  const list = rows => rows || [];

  async function runTaskData(status, task, isCurrent, isIdentityCurrent) {
    if (!isCurrent()) return { ok: false };
    status.textContent = '…';
    const result = await task();
    if (!isIdentityCurrent()) return { ok: false };
    const { data, error } = result || {};
    if (isCurrent()) status.textContent = error ? `✕ ${error.code === '23505' ? '重複' : error.code === '42501' ? '沒有權限' : error.message}` : '✓';
    return { ok: !error, data, error };
  }

  // Chip list: tap toggles enabled, so retiring never deletes referenced
  // rows. editOf(row), when given, adds a separate edit button so the
  // toggle tap target stays unambiguous. onDone(row) patches the local
  // cache and re-renders only its section (issue #109) instead of
  // re-fetching every table.
  function chips(rows, table, key, labelOf, onDone, status, run, colorOf, editOf, historyOf) {
    const wrap = node('div');
    wrap.append(...rows.map(row => {
      const chip = node('button', '', { type: 'button', className: `rc-chip${row.enabled ? '' : ' off'}`, title: row.enabled ? '點一下停用' : '點一下啟用' });
      if (colorOf) chip.append(node('span', '', { className: 'rc-dot', style: `background:${colorOf(row)}` }));
      chip.append(node('span', labelOf(row)), icon(row.enabled ? 'toggle_on' : 'toggle_off'));
      chip.addEventListener('click', async () => {
        if (await run(status, () => client().from(table).update({ enabled: !row.enabled }).eq(key, row[key]))) {
          row.enabled = !row.enabled;
          onDone(row);
        }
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

  function addForm(fields, submit) {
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
      if (await submit(values)) form.reset();
    });
    return form;
  }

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

  // 總務主檔（issue #109 工作包3）：區段首次展開才查詢（不再進頁
  // 一次 12 查詢全撈），查詢結果進本機快取供多區段共用；新增／
  // 編輯／停用／批次都本機更新快取並只重渲染該區段，不全量重撈。
  // 健康卡計數在異動後以單一 RPC 更新；「重新整理」才整包重載。
  async function load(panel, profile, isCurrent, isIdentityCurrent, reload) {
    const db = client();
    const isAdmin = profile.account_role === 'administrator';
    const canProduct = isAdmin || root.StaffAccess.canAccess(profile, 'inventory.manage');
    const canEvents = isAdmin || root.StaffAccess.canAccess(profile, 'site_content.manage');
    const none = () => Promise.resolve({ data: [] });
    const fetchers = {
      health: isAdmin ? () => (root.AdminRpcCache
        ? root.AdminRpcCache.rpc('get_reconciliation_overview', {}).then(result => {
          if (result.error || !Array.isArray(result.data?.center_health)) {
            return root.AdminRpcCache.rpc('get_center_health');
          }
          return { ...result, data: result.data.center_health };
        })
        : db.rpc('get_center_health')) : none,
      accounts: isAdmin ? () => db.from('finance_accounts').select('id,label,kind,accounting_code,enabled').order('label') : none,
      codes: isAdmin ? () => db.from('accounting_codes').select('code,label,standard_version,successor_code,enabled').order('code') : none,
      categories: () => db.from('resource_categories').select('id,domain,label,color,sort_order,enabled').order('sort_order').order('label'),
      items: () => db.from('catalog_items').select('id,label,unit,category_id,price,sellable,enabled').order('label'),
      lots: canProduct ? () => loadStockLots(db, isCurrent) : none,
      rules: isAdmin ? () => db.from('reconciliation_rules').select('item_kind,enabled,tolerance').order('item_kind') : none,
      materials: canEvents ? () => db.from('activity_materials').select('id,label,kind,url,enabled').order('label') : none,
      profiles: canEvents ? () => db.from('activity_profiles').select('content_id,category_id,frequency,detail') : none,
      // Inventory staff also need the RLS-visible events so the activity
      // resource picker renders; editing activity definitions stays canEvents-only.
      contents: (canEvents || canProduct)
        ? () => db.from('site_content').select('id,title,content_type').order('created_at', { ascending: false }).limit(200)
        : none,
      relations: canEvents ? () => db.from('content_relations').select('news_id,event_id') : none,
      links: () => db.from('resource_links').select('id,resource_type,resource_id,context_type,context_key')
    };
    const cache = {};
    const inflight = {};
    const ensure = keys => Promise.all(keys.map(key => {
      if (cache[key]) return Promise.resolve(cache[key]);
      inflight[key] ||= fetchers[key]().then(result => {
        cache[key] = result;
        delete inflight[key];
        return result;
      }, error => {
        delete inflight[key];
        cache[key] = { data: [], error };
        return cache[key];
      });
      return inflight[key];
    }));
    const data = key => list(cache[key]?.data);
    const runData = (status, task) => runTaskData(status, task, isCurrent, isIdentityCurrent);
    const run = async (status, task) => (await runData(status, task)).ok;
    const status = node('span', '', { role: 'status' });

    const sections = {};
    const sectionOrder = [];
    function defineSection(id, title, glyph, deps, render) {
      const el = node('details', '', { id: `rc-${id}` });
      const summary = node('summary', '');
      summary.append(icon(glyph), node('strong', ` ${title}`));
      const body = node('div');
      body.append(node('p', '展開載入此區段資料。', { className: 'admin-muted rc-section-hint' }));
      el.append(summary, body);
      const sec = { id, el, body, deps, render, loaded: false, loading: false };
      sections[id] = sec;
      sectionOrder.push(sec);
      el.addEventListener('toggle', () => { if (el.open) loadSection(sec); });
      return sec;
    }
    function renderSection(sec) {
      sec.body.replaceChildren(...sec.render());
      sec.loaded = true;
    }
    async function loadSection(sec) {
      if (sec.loaded || sec.loading || !isCurrent()) return;
      sec.loading = true;
      sec.body.setAttribute('aria-busy', 'true');
      sec.body.replaceChildren(node('p', '載入中…', { className: 'admin-muted rc-section-hint', role: 'status' }));
      const results = await ensure(sec.deps);
      sec.loading = false;
      sec.body.removeAttribute('aria-busy');
      if (!isCurrent()) return;
      const failed = results.find(result => result?.error);
      if (failed) {
        // 失敗不留快取，展開／重試時重新查詢該區段相依表。
        sec.deps.forEach(key => { if (cache[key]?.error) delete cache[key]; });
        const retry = node('button', '重新載入此區段', { type: 'button', className: 'admin-button secondary' });
        retry.addEventListener('click', () => loadSection(sec));
        sec.body.replaceChildren(
          node('p', `✕ 載入失敗：${failed.error.message}`, { className: 'rc-section-hint', role: 'alert' }),
          retry);
        return;
      }
      renderSection(sec);
    }
    const openSection = id => {
      const sec = sections[id];
      if (!sec) return;
      sec.el.open = true;
      loadSection(sec);
      sec.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    // 健康卡：進頁只撈這一個 RPC（管理員），異動後去抖更新。
    const top = node('div', '', { id: 'rc-health' });
    let healthTimer = null;
    function renderHealth() {
      if (!isAdmin) return;
      const bar = node('div', '', { className: 'rc-bar' });
      bar.append(node('i', '', { style: `width:${model.score(data('health'))}%` }));
      const grid = node('div', '', { className: 'rc-grid' });
      grid.append(...model.cards(data('health')).map(card => {
        const button = node('button', '', { type: 'button', className: `rc-card ${card.level}` });
        button.append(node('b', card.count ? String(card.count) : '✓'), node('span', card.label));
        button.setAttribute('aria-label', `${card.label}：${card.count ? `${card.count} 項待處理` : '正常'}，點一下跳到該區段`);
        button.addEventListener('click', () => openSection(card.section));
        return button;
      }));
      top.replaceChildren(bar, grid);
    }
    function scheduleHealth() {
      if (!isAdmin) return;
      root.AdminRpcCache?.invalidate('get_reconciliation_overview');
      clearTimeout(healthTimer);
      healthTimer = setTimeout(async () => {
        delete cache.health;
        await ensure(['health']);
        if (isCurrent()) renderHealth();
      }, 800);
    }
    // 本機更新後只重渲染已載入的相關區段。
    const touch = (...ids) => {
      ids.forEach(id => {
        const sec = sections[id];
        if (sec?.loaded) renderSection(sec);
      });
      scheduleHealth();
    };
    const addToCache = (key, row, compare) => {
      if (!cache[key]) cache[key] = { data: [] };
      cache[key].data = [...data(key), row];
      if (compare) cache[key].data.sort(compare);
    };
    const byLabel = (a, b) => String(a.label).localeCompare(String(b.label), 'zh-Hant');

    // Shared add/edit field definitions per master entity; validation
    // and payload shaping live in ResourceCenterModel.validateMaster.
    const codeGroups = rows => model.groupCodes(rows).map(group => ({
      label: `${group.prefix} ${group.label}`,
      options: group.codes.map(c => [c.code, `${c.code} ${c.label}${c.enabled ? '' : '（已停用）'}`])
    }));
    const productCategories = () => data('categories').filter(c => c.domain === 'product');
    const eventCategories = () => data('categories').filter(c => c.domain === 'event');
    const accountFields = () => {
      const enabledCodes = data('codes').filter(c => c.enabled);
      return [
        { key: 'label', label: '帳戶名稱', max: 40 },
        { key: 'kind', label: '類型', options: Object.entries(KINDS) },
        { key: 'accounting_code', label: '會計科目（選填）', options: [['', '未指定科目']],
          groups: codeGroups(enabledCodes), required: false }
      ];
    };
    const categoryFields = (color = '#2563eb') => [
      { key: 'label', label: '類別名稱', max: 40 },
      { key: 'color', label: '顏色', type: 'color', value: color }
    ];
    const itemFields = () => [
      { key: 'label', label: '產品名稱', max: 60 },
      { key: 'unit', label: '單位', max: 10 },
      { key: 'category_id', label: '類別', options: productCategories().filter(c => c.enabled).map(c => [c.id, c.label]) },
      { key: 'price', label: '義賣價（元，空白＝不賣）', type: 'number', max: 6, required: false }
    ];
    const materialFields = [
      { key: 'label', label: '材料名稱', max: 60 },
      { key: 'kind', label: '種類', options: [['form', '表單'], ['handout', '講義'], ['poster', '海報'], ['other', '其他']] },
      { key: 'url', label: 'https 連結（選填）', type: 'url', max: 2048, required: false }
    ];
    // Insert returns the created row so the cache can be patched
    // locally; if the returning select is ever blocked, fall back to
    // re-fetching just that one table.
    const insertMaster = (entity, table, cacheKey, sectionId, extra = {}, compare = byLabel) =>
      async values => {
        const result = model.validateMaster(entity, values);
        if (result.error) {
          status.textContent = `✕ ${result.error}`;
          return false;
        }
        const { ok, data: row } = await runData(status,
          () => db.from(table).insert({ ...result.payload, ...extra }).select('*').single());
        if (!ok) return false;
        if (row) addToCache(cacheKey, row, compare);
        else { delete cache[cacheKey]; await ensure([cacheKey]); }
        touch(sectionId);
        return true;
      };
    const openEdit = (entity, table, key, row, title, fields, note, sectionId) => {
      root.AdminUI.editDrawer({
        title, note,
        fields: fields.map(field => ({ ...field, value: row[field.key] ?? field.value ?? '' })),
        onSubmit: async values => {
          const result = model.validateMaster(entity, values);
          if (result.error) return result;
          const ok = await run(status, () => db.from(table).update(result.payload).eq(key, row[key]));
          if (ok) { Object.assign(row, result.payload); touch(sectionId); }
          return ok ? {} : { error: '儲存未成功，可能是名稱重複或沒有權限，請確認後再試。' };
        }
      });
    };
    const stateText = row => row.enabled ? '啟用' : '停用';
    // Batch actions (issue #85): one update … in (ids) per action, so
    // RLS and the audit triggers see exactly the single-chip writes,
    // just for many rows. Success patches the cache rows in place.
    const masterBatch = (table, key, labelOf, cacheKey, sectionId, extraActions = []) => {
      const patch = (ids, fields) => {
        const wanted = new Set(ids.map(String));
        data(cacheKey).forEach(row => {
          if (wanted.has(String(row[key]))) Object.assign(row, fields);
        });
      };
      const wrap = (action, fieldsOf) => ({
        ...action,
        run: async (ids, value) => {
          const result = await action.run(ids, value);
          if (!result?.error) patch(ids, fieldsOf(value));
          return result;
        }
      });
      return {
        key, labelOf,
        actions: [
          wrap({
            key: 'enable', label: '批次啟用', icon: 'toggle_on',
            run: ids => db.from(table).update({ enabled: true }).in(key, ids)
          }, () => ({ enabled: true })),
          wrap({
            key: 'disable', label: '批次停用', icon: 'toggle_off',
            run: ids => db.from(table).update({ enabled: false }).in(key, ids)
          }, () => ({ enabled: false })),
          ...extraActions.map(action => wrap(action, action.patchOf || (() => ({}))))
        ],
        onDone: () => touch(sectionId)
      };
    };
    const masterView = scope => ({ scope, userId: profile.user_id });

    function renderAccounts() {
      const accounts = data('accounts');
      const codes = data('codes');
      const enabledCodes = codes.filter(c => c.enabled);
      const editAccount = account => openEdit('account', 'finance_accounts', 'id', account,
        `編輯帳戶：${account.label}`, accountFields(), null, 'accounts');
      const editCode = code => openEdit('code', 'accounting_codes', 'code', code,
        `編輯科目：${code.code} ${code.label}`,
        [{ key: 'label', label: '科目名稱', max: 40 }],
        `代碼 ${code.code}（${model.versionLabel(code) || '未標版本'}）不可修改：代碼是對外對照的識別，改碼等於換科目；打錯碼請停用後重新新增。`
        + (code.successor_code ? `117 年度版對應代碼為 ${code.successor_code}，目前未啟用，版本更新時再切換。` : ''),
        'accounts');
      const nodes = [];
      if (!accounts.length) {
        nodes.push(root.AdminUI.emptyState({
          message: '尚無帳戶。', hint: '在下方填帳戶名稱與類型，按「＋」新增第一個帳戶。'
        }));
      }
      nodes.push(
        root.AdminMasterList.create({
          rows: accounts,
          csv: {
            name: '帳戶', headers: ['帳戶名稱', '類型', '會計科目', '狀態'],
            rowOf: a => [a.label, KINDS[a.kind] || a.kind, a.accounting_code || '', stateText(a)]
          },
          batch: masterBatch('finance_accounts', 'id', a => a.label || '', 'accounts', 'accounts'),
          savedView: masterView('master-accounts'),
          renderBody: rows => chips(rows, 'finance_accounts', 'id',
            a => `${a.label}${a.accounting_code ? ` · ${a.accounting_code}` : ''}`,
            () => touch('accounts', 'links'), status, run, null, editAccount, true)
        }),
        ...accounts.map(account => {
          const form = node('form', '', { className: 'rc-add' });
          const select = node('select', '', { ariaLabel: `${account.label}的會計科目` });
          select.append(node('option', '未指定科目', { value: '' }));
          codeGroups(codes.filter(c => c.enabled || c.code === account.accounting_code))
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
            if (await run(status, () => db.from('finance_accounts').update({ accounting_code: select.value || null }).eq('id', account.id))) {
              account.accounting_code = select.value || null;
              touch('accounts');
            }
          });
          return form;
        }),
        addForm(accountFields(), insertMaster('account', 'finance_accounts', 'accounts', 'accounts')),
        node('p', '會計科目依商業會計項目表 112 年度版；117 年度版對照科目已保留、未啟用，版本更新時再切換。',
          { className: 'admin-muted rc-version-note' }),
        root.AdminMasterList.create({
          rows: codes,
          csv: {
            name: '會計科目', headers: ['科目代碼', '科目名稱', '版本', '117版對應代碼', '狀態'],
            rowOf: c => [c.code, c.label, model.versionLabel(c), c.successor_code || '', stateText(c)]
          },
          batch: masterBatch('accounting_codes', 'code', c => `${c.code} ${c.label}`, 'codes', 'accounts'),
          savedView: masterView('master-codes'),
          renderBody: rows => {
            const wrap = node('div');
            wrap.append(...model.groupCodes(rows).map(group => {
              const details = node('details', '', { className: 'rc-code-group', open: true });
              details.append(node('summary', `${group.prefix} ${group.label}（${group.codes.length}）`));
              details.append(chips(group.codes, 'accounting_codes', 'code',
                c => `${c.code} ${c.label}`, () => touch('accounts'), status, run, null, editCode, true));
              return details;
            }));
            return wrap;
          }
        }),
        addForm([{ key: 'code', label: '科目代碼', max: 20 }, { key: 'label', label: '科目名稱', max: 40 }],
          async values => {
            if (!model.validCode(values.code)) {
              status.textContent = '✕ 代碼格式不符';
              return false;
            }
            const result = model.validateMaster('code', values);
            if (result.error) {
              status.textContent = `✕ ${result.error}`;
              return false;
            }
            const { ok, data: row } = await runData(status, () => db.from('accounting_codes')
              .insert({ code: model.normalizeCode(values.code), ...result.payload }).select('*').single());
            if (!ok) return false;
            if (row) addToCache('codes', row, (a, b) => String(a.code).localeCompare(String(b.code)));
            else { delete cache.codes; await ensure(['codes']); }
            touch('accounts');
            return true;
          }));
      return nodes;
    }

    function renderRules() {
      return data('rules').map(rule => {
        const label = node('label', '', { className: 'rc-chip' });
        const box = node('input', '', { type: 'checkbox', checked: rule.enabled });
        box.addEventListener('change', async () => {
          if (await run(status, () => db.from('reconciliation_rules').update({ enabled: box.checked, changed_by: profile.user_id, changed_at: new Date().toISOString() }).eq('item_kind', rule.item_kind))) {
            rule.enabled = box.checked;
            scheduleHealth();
          } else box.checked = !box.checked;
        });
        label.append(box, node('span', root.ReconciliationModel?.ITEM_KINDS?.[rule.item_kind] || rule.item_kind));
        if (rule.item_kind === 'cash_amount_mismatch') {
          const tol = node('input', '', { type: 'number', min: 0, max: 1000, value: rule.tolerance, title: '容許差額（元）', ariaLabel: '容許差額', style: 'width:5rem' });
          tol.addEventListener('change', async () => {
            const value = Math.min(1000, Math.max(0, Math.trunc(tol.valueAsNumber) || 0));
            if (await run(status, () => db.from('reconciliation_rules').update({ tolerance: value }).eq('item_kind', rule.item_kind))) {
              rule.tolerance = value;
              scheduleHealth();
            }
          });
          label.append(icon('straighten'), tol, root.AdminUI.help('「容許差額」是現金對帳可接受的誤差上限（元）；差額在此範圍內不列為待處理差異。', '容許差額說明'));
        }
        return label;
      });
    }

    function renderProducts() {
      const items = data('items');
      const categories = productCategories();
      const categoryName = id => categories.find(c => c.id === id)?.label || '';
      const editCategory = category => openEdit('category', 'resource_categories', 'id', category,
        `編輯類別：${category.label}`, categoryFields(), null, 'products');
      const editItem = item => openEdit('item', 'catalog_items', 'id', item,
        `編輯產品：${item.label}`, itemFields(), null, 'products');
      const nodes = [];
      if (!items.length) {
        nodes.push(root.AdminUI.emptyState({
          message: '尚無產品。', hint: '在下方填產品名稱、單位與類別，按「＋」新增。'
        }));
      }
      nodes.push(
        root.AdminMasterList.create({
          rows: categories,
          csv: {
            name: '產品類別', headers: ['類別名稱', '顏色', '狀態'],
            rowOf: c => [c.label, c.color, stateText(c)]
          },
          batch: masterBatch('resource_categories', 'id', c => c.label || '', 'categories', 'products'),
          savedView: masterView('master-product-categories'),
          renderBody: rows => chips(rows, 'resource_categories', 'id', c => c.label,
            () => touch('products'), status, run, c => c.color, editCategory, isAdmin)
        }),
        addForm(categoryFields(),
          insertMaster('category', 'resource_categories', 'categories', 'products', { domain: 'product' }, null)),
        root.AdminMasterList.create({
          rows: items,
          csv: {
            name: '產品', headers: ['產品名稱', '單位', '類別', '義賣價', '狀態'],
            rowOf: i => [i.label, i.unit, categoryName(i.category_id), i.sellable ? i.price : '', stateText(i)]
          },
          batch: masterBatch('catalog_items', 'id', i => i.label || '', 'items', 'products',
            categories.some(c => c.enabled) ? [{
              key: 'recategorize', label: '批次改類別', icon: 'category',
              selectLabel: '改到哪個產品類別',
              options: categories.filter(c => c.enabled).map(c => [c.id, c.label]),
              patchOf: categoryId => ({ category_id: categoryId }),
              run: (ids, categoryId) => categoryId
                ? db.from('catalog_items').update({ category_id: categoryId }).in('id', ids)
                : { error: { code: '22023' } }
            }] : []),
          savedView: masterView('master-products'),
          renderBody: rows => chips(rows, 'catalog_items', 'id',
            i => `${i.label}（${i.unit}）${i.sellable ? ` $${i.price}` : ''}`,
            () => touch('products', 'links'), status, run, null, editItem, isAdmin)
        }),
        addForm(itemFields(), insertMaster('item', 'catalog_items', 'items', 'products')));
      if (canProduct) {
        if (root.AdminImport) {
          const importButton = node('button', '', { type: 'button', className: 'admin-button secondary' });
          importButton.append(icon('upload_file'), node('span', '匯入產品 CSV'));
          importButton.addEventListener('click', () => root.AdminImport.open({
            kind: 'product', db,
            categories: categories.map(c => ({ label: c.label, enabled: c.enabled })),
            existing: items.map(i => ({ label: i.label, category: categoryName(i.category_id) })),
            onDone: async () => {
              delete cache.items;
              await ensure(['items']);
              touch('products', 'links');
            }
          }));
          nodes.push(importButton);
        }
      }
      const activeItems = items.filter(item => item.enabled);
      const needsProduct = data('lots').filter(lot => !items.some(item => item.id === lot.catalog_item_id && item.enabled));
      if (needsProduct.length) nodes.push(node('h3', '指定庫存批次產品'));
      nodes.push(...needsProduct.map(lot => {
        const form = node('form', '', { className: 'rc-add' });
        const select = node('select', '', { ariaLabel: `批次 ${lot.kit} ${lot.lot} 的產品`, required: true });
        select.append(node('option', '選擇產品', { value: '' }), ...activeItems.map(item => node('option', item.label, { value: item.id })));
        const save = node('button', '指定產品', { type: 'submit', className: 'admin-button', disabled: !activeItems.length });
        form.append(node('span', `${lot.kit} · ${lot.lot}（${lot.available}）`), select, save);
        form.addEventListener('submit', async event => {
          event.preventDefault();
          if (!select.value) return;
          if (await run(status, () => db.rpc('assign_stock_lot_item', { p_lot_id: lot.id, p_item_id: select.value }))) {
            lot.catalog_item_id = select.value;
            touch('products');
          }
        });
        return form;
      }));
      return nodes;
    }

    function renderActivities() {
      const contents = data('contents');
      const events = contents.filter(c => c.content_type === 'event');
      const news = contents.filter(c => c.content_type === 'news');
      const categories = eventCategories();
      const profileOf = id => data('profiles').find(p => p.content_id === id);
      const materialKinds = Object.fromEntries(materialFields[1].options);
      const nodes = [
        root.AdminMasterList.create({
          rows: categories,
          csv: {
            name: '活動類別', headers: ['類別名稱', '顏色', '狀態'],
            rowOf: c => [c.label, c.color, stateText(c)]
          },
          batch: masterBatch('resource_categories', 'id', c => c.label || '', 'categories', 'activities'),
          savedView: masterView('master-event-categories'),
          renderBody: rows => chips(rows, 'resource_categories', 'id', c => c.label,
            () => touch('activities'), status, run, c => c.color,
            category => openEdit('category', 'resource_categories', 'id', category,
              `編輯類別：${category.label}`, categoryFields('#dc2626'), null, 'activities'), isAdmin)
        }),
        addForm(categoryFields('#dc2626'),
          insertMaster('category', 'resource_categories', 'categories', 'activities', { domain: 'event' }, null)),
        root.AdminMasterList.create({
          rows: data('materials'),
          csv: {
            name: '活動材料', headers: ['材料名稱', '種類', '連結', '狀態'],
            rowOf: m => [m.label, materialKinds[m.kind] || m.kind, m.url || '', stateText(m)]
          },
          batch: masterBatch('activity_materials', 'id', m => m.label || '', 'materials', 'activities'),
          savedView: masterView('master-materials'),
          renderBody: rows => chips(rows, 'activity_materials', 'id', m => m.label,
            () => touch('activities', 'links'), status, run, null,
            material => openEdit('material', 'activity_materials', 'id', material,
              `編輯材料：${material.label}`, materialFields, null, 'activities'), isAdmin)
        }),
        addForm(materialFields,
          insertMaster('material', 'activity_materials', 'materials', 'activities'))
      ];

      const eventSelect = node('select', '', { ariaLabel: '選擇活動' });
      events.forEach(e => eventSelect.append(node('option', e.title, { value: e.id })));
      const profileBox = node('div', '', { className: 'rc-add' });
      const drawProfile = () => {
        const current = profileOf(eventSelect.value) || {};
        const cat = node('select', '', { ariaLabel: '類別' });
        cat.append(node('option', '類別', { value: '' }), ...categories.filter(c => c.enabled || c.id === current.category_id).map(c => node('option', c.label, { value: c.id })));
        cat.value = current.category_id || '';
        const freq = node('select', '', { ariaLabel: '頻率' });
        Object.entries(model.FREQUENCIES).forEach(([value, text]) => freq.append(node('option', text, { value })));
        freq.value = current.frequency || 'once';
        const detail = node('input', '', { maxLength: 80, placeholder: '細項', ariaLabel: '細項', value: current.detail || '' });
        const save = node('button', '', { type: 'button', className: 'admin-button', ariaLabel: '儲存' });
        save.append(icon('save'));
        save.addEventListener('click', async () => {
          const row = { content_id: eventSelect.value, category_id: cat.value || null, frequency: freq.value, detail: detail.value.trim() };
          if (await run(status, () => db.from('activity_profiles').upsert(row))) {
            const existing = profileOf(row.content_id);
            if (existing) Object.assign(existing, row);
            else addToCache('profiles', row);
            scheduleHealth();
          }
        });
        profileBox.replaceChildren(cat, freq, detail, save);
      };
      eventSelect.addEventListener('change', drawProfile);
      if (events.length) { nodes.push(eventSelect, profileBox); drawProfile(); }

      const relationBox = node('div');
      const newsSelect = node('select', '', { ariaLabel: '選擇新聞' });
      news.forEach(n => newsSelect.append(node('option', n.title, { value: n.id })));
      const titleOf = id => contents.find(c => c.id === id)?.title || id;
      const relationChip = relation => {
        const chip = node('button', '', { type: 'button', className: 'rc-chip', title: '點一下取消關聯' });
        chip.append(icon('newspaper'), node('span', `${titleOf(relation.news_id)} → ${titleOf(relation.event_id)}`), icon('close'));
        chip.addEventListener('click', async () => {
          if (await run(status, () => db.from('content_relations').delete().match(relation))) {
            cache.relations.data = data('relations').filter(row => row !== relation);
            chip.remove();
            scheduleHealth();
          }
        });
        return chip;
      };
      relationBox.append(...data('relations').map(relationChip));
      const relate = node('button', '', { type: 'button', className: 'admin-button', ariaLabel: '關聯新聞與活動' });
      relate.append(icon('add_link'));
      relate.addEventListener('click', async () => {
        const relation = { news_id: newsSelect.value, event_id: eventSelect.value };
        if (await run(status, () => db.from('content_relations').insert(relation))) {
          addToCache('relations', relation);
          relationBox.append(relationChip(relation));
          scheduleHealth();
        }
      });
      if (news.length && events.length) nodes.push(node('div', '', { className: 'rc-add' }), newsSelect, relate, relationBox);
      return nodes;
    }

    function renderLinks() {
      // Shared picker: tap a resource to attach it to an activity or a screening kind.
      const resourceChoices = [
        ...data('items').map(i => ({ type: 'catalog_item', id: i.id, label: i.label, enabled: i.enabled, glyph: 'inventory_2' })),
        ...data('accounts').map(a => ({ type: 'finance_account', id: a.id, label: a.label, enabled: a.enabled, glyph: 'account_balance_wallet' })),
        ...data('materials').map(m => ({ type: 'material', id: m.id, label: m.label, enabled: m.enabled, glyph: 'description' }))
      ];
      if (!resourceChoices.length) {
        return [root.AdminUI.emptyState({
          message: '尚無可連結的資源。',
          hint: '先在產品與類別、帳戶或活動區段建立資源，再回來連結。'
        })];
      }
      const picker = (contextType, contexts) => {
        const box = node('div');
        const pick = node('select', '', { ariaLabel: contextType === 'event' ? '活動' : '篩檢' });
        contexts.forEach(([value, text]) => pick.append(node('option', text, { value })));
        const draw = () => {
          const attached = data('links').filter(l => l.context_type === contextType && l.context_key === pick.value);
          const row = node('div');
          row.append(...resourceChoices.filter(choice => choice.enabled || attached.some(l => l.resource_type === choice.type && l.resource_id === choice.id)).map(choice => {
            const link = attached.find(l => l.resource_type === choice.type && l.resource_id === choice.id);
            const chip = node('button', '', { type: 'button', className: `rc-chip${link ? '' : ' off'}`, ariaPressed: String(Boolean(link)) });
            chip.append(icon(choice.glyph), node('span', `${choice.label}${choice.enabled ? '' : '（已停用）'}`), icon(link ? 'check_circle' : 'radio_button_unchecked'));
            chip.addEventListener('click', async () => {
              if (link) {
                if (await run(status, () => db.from('resource_links').delete().eq('id', link.id))) {
                  cache.links.data = data('links').filter(row => row !== link);
                  draw();
                  scheduleHealth();
                }
                return;
              }
              const { ok, data: created } = await runData(status, () => db.from('resource_links')
                .insert({ resource_type: choice.type, resource_id: choice.id, context_type: contextType, context_key: pick.value })
                .select('*').single());
              if (!ok) return;
              if (created) addToCache('links', created);
              else { delete cache.links; await ensure(['links']); }
              draw();
              scheduleHealth();
            });
            return chip;
          }));
          box.replaceChildren(pick, row);
        };
        pick.addEventListener('change', draw);
        draw();
        return box;
      };
      const nodes = [];
      const eventContexts = data('contents').filter(c => c.content_type === 'event').map(c => [c.id, c.title]);
      if (eventContexts.length) nodes.push(picker('event', eventContexts));
      nodes.push(picker('screening', [['hiv', 'HIV 篩檢'], ['syphilis', '梅毒篩檢']]));
      return nodes;
    }

    if (isAdmin) {
      defineSection('accounts', model.SECTIONS.accounts, 'account_balance',
        ['accounts', 'codes'], renderAccounts);
    }
    if (canProduct) {
      defineSection('products', model.SECTIONS.products, 'inventory_2',
        ['categories', 'items', 'lots'], renderProducts);
    }
    if (isAdmin) {
      defineSection('rules', model.SECTIONS.rules, 'rule', ['rules'], renderRules);
    }
    if (canEvents) {
      defineSection('activities', model.SECTIONS.activities, 'event',
        ['categories', 'materials', 'profiles', 'contents', 'relations'], renderActivities);
    }
    defineSection('links', model.SECTIONS.links, 'link',
      ['items', 'accounts', 'materials', 'contents', 'links'], renderLinks);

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
    const refresh = node('button', '', { type: 'button', className: 'admin-button secondary' });
    refresh.append(icon('refresh'), node('span', '重新整理主檔'));
    refresh.addEventListener('click', () => {
      root.AdminRpcCache?.invalidate('get_reconciliation_overview');
      reload();
    });
    const footer = node('div', '', { className: 'rc-add' });
    footer.append(status, refresh);
    panel.replaceChildren(header, guide, top,
      ...sectionOrder.map(sec => sec.el), footer);
    if (isAdmin) {
      top.append(node('p', '載入健康狀態中…', { className: 'admin-muted rc-section-hint', role: 'status' }));
      ensure(['health']).then(() => { if (isCurrent()) renderHealth(); });
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('resource-center');
    if (!panel || !client()) return;
    let generation = 0;
    let panelProfileId = null;
    let panelAccessKey = null;
    let authIdentity;
    const reset = profile => {
      const accessKey = profile ? [
        profile.user_id || '',
        profile.account_role || '',
        profile.approval_status || '',
        profile.privacy_consent_at ? 'consented' : 'no-consent',
        JSON.stringify(profile.permissions || {})
      ].join(':') : null;
      if (panelAccessKey !== accessKey) root.AdminRpcCache?.invalidate('get_reconciliation_overview');
      panelAccessKey = accessKey;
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
