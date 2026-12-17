(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, { className: 'material-icons notranslate', translate: false, ariaHidden: 'true' });
  const client = () => root.questionnaireSupabase;
  const model = root.ResourceCenterModel;
  const KINDS = { cash: '現金', bank: '銀行', line_pay: 'LINE Pay', other: '其他' };
  const STYLE = `
    .rc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(8.5rem,1fr));gap:.6rem}
    .rc-card{border:0;border-radius:.9rem;padding:.7rem;text-align:left;color:#fff;cursor:pointer;min-height:5rem}
    .rc-card.ok{background:rgba(22,163,74,.85)}.rc-card.warn{background:#d97706}
    .rc-card b{display:block;font-size:1.6rem}
    .rc-chip{display:inline-flex;align-items:center;gap:.3rem;border-radius:2rem;padding:.35rem .8rem;margin:.2rem;min-height:2.5rem;background:rgba(127,127,127,.15)}
    .rc-chip.off{opacity:.45}.rc-dot{width:.8rem;height:.8rem;border-radius:50%}
    .rc-add{display:flex;flex-wrap:wrap;gap:.4rem;margin:.6rem 0}.rc-add input,.rc-add select{min-height:2.5rem}
    .rc-chip,.rc-card,.admin-button{touch-action:manipulation}.rc-chip:active,.rc-card:active{transform:scale(.96)}.rc-chip:focus-visible,.rc-card:focus-visible{outline:3px solid #2563eb}
    @media(prefers-reduced-motion:reduce){.rc-chip:active,.rc-card:active{transform:none}}
    .rc-bar{height:.5rem;border-radius:1rem;background:rgba(127,127,127,.25);overflow:hidden}.rc-bar i{display:block;height:100%;background:#16a34a}`;

  async function runTask(status, task, isCurrent, isIdentityCurrent) {
    if (!isCurrent()) return false;
    status.textContent = '…';
    const { error } = await task();
    if (!isIdentityCurrent()) return false;
    if (isCurrent()) status.textContent = error ? `✕ ${error.code === '23505' ? '重複' : error.code === '42501' ? '沒有權限' : error.message}` : '✓';
    return !error;
  }

  // Chip list: tap toggles enabled, so retiring never deletes referenced rows.
  function chips(rows, table, key, labelOf, reload, status, run, colorOf) {
    const wrap = node('div');
    wrap.append(...rows.map(row => {
      const chip = node('button', '', { type: 'button', className: `rc-chip${row.enabled ? '' : ' off'}`, title: row.enabled ? '點一下停用' : '點一下啟用' });
      if (colorOf) chip.append(node('span', '', { className: 'rc-dot', style: `background:${colorOf(row)}` }));
      chip.append(node('span', labelOf(row)), icon(row.enabled ? 'toggle_on' : 'toggle_off'));
      chip.addEventListener('click', async () => {
        if (await run(status, () => client().from(table).update({ enabled: !row.enabled }).eq(key, row[key]))) reload();
      });
      return chip;
    }));
    return wrap;
  }

  function addForm(fields, submit, status, reload, run) {
    const form = node('form', '', { className: 'rc-add' });
    const inputs = fields.map(field => {
      const input = field.options
        ? node('select', '', {}) : node('input', '', { type: field.type || 'text', placeholder: field.label, maxLength: field.max || 40, required: field.required !== false });
      if (field.options) field.options.forEach(([value, text]) => input.append(node('option', text, { value })));
      if (field.value) input.value = field.value;
      input.setAttribute('aria-label', field.label);
      return input;
    });
    const button = node('button', '', { type: 'submit', className: 'admin-button', ariaLabel: '新增' });
    button.append(icon('add'));
    form.append(...inputs, button);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (await run(status, () => submit(inputs.map(input => input.value.trim())))) { form.reset(); reload(); }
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
    const top = node('div');
    if (isAdmin) {
      const bar = node('div', '', { className: 'rc-bar' });
      bar.append(node('i', '', { style: `width:${model.score(health.data)}%` }));
      const grid = node('div', '', { className: 'rc-grid' });
      grid.append(...cards.map(card => {
        const button = node('button', '', { type: 'button', className: `rc-card ${card.level}` });
        button.append(icon(card.level === 'ok' ? 'check_circle' : card.icon), node('b', card.count ? String(card.count) : '✓'), node('span', card.label));
        button.addEventListener('click', () => sections[card.section]?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        return button;
      }));
      top.append(bar, grid);
    }

    const codeOptions = [['', '科目（選填）'], ...list(codes.data).filter(c => c.enabled).map(c => [c.code, `${c.code} ${c.label}`])];
    const accountsSection = section('accounts', model.SECTIONS.accounts, 'account_balance');
    const categoryOptions = productCategories.filter(c => c.enabled).map(c => [c.id, c.label]);
    const productsSection = section('products', model.SECTIONS.products, 'inventory_2');
    const rulesSection = section('rules', model.SECTIONS.rules, 'rule');

    if (isAdmin) {
      accountsSection.append(
        chips(list(accounts.data), 'finance_accounts', 'id', a => `${a.label}${a.accounting_code ? ` · ${a.accounting_code}` : ''}`, reload, status, run),
        ...list(accounts.data).map(account => {
          const form = node('form', '', { className: 'rc-add' });
          const select = node('select', '', { ariaLabel: `${account.label}的會計科目` });
          const options = [['', '未指定科目'], ...list(codes.data).filter(c => c.enabled || c.code === account.accounting_code)
            .map(c => [c.code, `${c.code} ${c.label}${c.enabled ? '' : '（已停用）'}`])];
          options.forEach(([value, label]) => select.append(node('option', label, { value })));
          select.value = account.accounting_code || '';
          const save = node('button', '儲存科目', { type: 'submit', className: 'admin-button' });
          form.append(node('span', account.label), select, save);
          form.addEventListener('submit', async event => {
            event.preventDefault();
            if (await run(status, () => db.from('finance_accounts').update({ accounting_code: select.value || null }).eq('id', account.id))) reload();
          });
          return form;
        }),
        addForm([{ label: '帳戶名稱' }, { label: '類型', options: Object.entries(KINDS) }, { label: '科目', options: codeOptions, required: false }],
          ([label, kind, code]) => db.from('finance_accounts').insert({ label, kind, accounting_code: code || null }), status, reload, run),
        chips(list(codes.data), 'accounting_codes', 'code', c => `${c.code} ${c.label}`, reload, status, run),
        addForm([{ label: '科目代碼', max: 20 }, { label: '科目名稱' }],
          ([code, label]) => model.validCode(code) ? db.from('accounting_codes').insert({ code: model.normalizeCode(code), label }) : { error: { message: '代碼格式不符' } },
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
          label.append(icon('straighten'), tol);
        }
        return label;
      }));
    }
    if (canProduct) {
      productsSection.append(
        chips(productCategories, 'resource_categories', 'id', c => c.label, reload, status, run, c => c.color),
        addForm([{ label: '類別名稱' }, { label: '顏色', type: 'color', value: '#2563eb' }],
          ([label, color]) => db.from('resource_categories').insert({ domain: 'product', label, color }), status, reload, run),
        chips(list(items.data), 'catalog_items', 'id', i => `${i.label}（${i.unit}）${i.sellable ? ` $${i.price}` : ''}`, reload, status, run),
        addForm([{ label: '產品名稱', max: 60 }, { label: '單位', max: 10 }, { label: '類別', options: categoryOptions }, { label: '義賣價（元，空白＝不賣）', type: 'number', max: 6, required: false }],
          ([label, unit, category, price]) => {
            const sell = price !== '' && Number.isInteger(Number(price)) && Number(price) >= 0 && Number(price) <= 999999;
            return price !== '' && !sell ? { error: { message: '價格需為 0–999999 整數' } }
              : db.from('catalog_items').insert({ label, unit, category_id: category, ...(sell ? { price: Number(price), sellable: true } : {}) });
          }, status, reload, run));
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
      activitiesSection.append(
        chips(eventCategories, 'resource_categories', 'id', c => c.label, reload, status, run, c => c.color),
        addForm([{ label: '活動類別' }, { label: '顏色', type: 'color', value: '#dc2626' }],
          ([label, color]) => db.from('resource_categories').insert({ domain: 'event', label, color }), status, reload, run),
        chips(list(materials.data), 'activity_materials', 'id', m => m.label, reload, status, run),
        addForm([{ label: '材料名稱', max: 60 }, { label: '種類', options: [['form', '表單'], ['handout', '講義'], ['poster', '海報'], ['other', '其他']] }, { label: 'https 連結（選填）', type: 'url', max: 2048, required: false }],
          ([label, kind, url]) => db.from('activity_materials').insert({ label, kind, url: url || null }), status, reload, run));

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

    const guide = node('div', '', { className: 'rc-add', hidden: localStorage.getItem('rcGuideSeen') === '1' });
    guide.append(...model.GUIDE.map(step => { const chip = node('span', '', { className: 'rc-chip' }); chip.append(icon(step.icon), node('span', step.text)); return chip; }));
    const dismiss = node('button', '', { type: 'button', className: 'rc-chip', ariaLabel: '知道了' });
    dismiss.append(icon('done'));
    dismiss.addEventListener('click', () => { localStorage.setItem('rcGuideSeen', '1'); guide.hidden = true; });
    guide.append(dismiss);
    const help = node('button', '', { type: 'button', className: 'rc-chip', ariaLabel: '使用教學' });
    help.append(icon('help_outline'));
    help.addEventListener('click', () => { guide.hidden = !guide.hidden; });
    const intro = node('div');
    intro.append(help, guide);
    panel.replaceChildren(node('style', STYLE), node('h2', '總務中心'), intro, top,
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
      if (ok) {
        let revision = 0;
        const reload = () => {
          if (identity !== generation) return;
          const current = ++revision;
          load(panel, profile, () => identity === generation && current === revision, () => identity === generation, reload);
        };
        reload();
      }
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
