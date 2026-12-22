(function (root) {
  'use strict';
  // Global search (issue #85, Shopify Cmd+K / Linear palette pattern):
  // one box across 新聞活動、表單與收件、志工、產品、類別、活動材料、
  // 會計科目與帳戶, grouped results, deep link to the owning panel.
  // Permission model mirrors the panels exactly: a source is only
  // queried when the profile could open that panel, and RLS / the
  // volunteer_board RPC remain the real gate underneath. Personal
  // data is never rendered here: volunteers show name + group (never
  // phone), form submissions show form title + status + date (never
  // answers), accounts show label only. Keywords are stripped of
  // PostgREST filter syntax so a search can never widen itself.

  const LIMIT = 8;
  const sanitizeKeyword = keyword =>
    String(keyword || '').replace(/[%_,()*\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

  const isAdmin = profile => profile?.account_role === 'administrator';
  const approved = profile =>
    profile?.approval_status === 'approved' && Boolean(profile.privacy_consent_at);

  // gate(profile, canAccess): canAccess is StaffAccess.canAccess, which
  // already returns true for administrators on listed permissions.
  const SOURCES = [
    {
      key: 'content', label: '新聞與活動', icon: 'article',
      gate: (profile, can) => can(profile, 'site_content.manage')
    },
    {
      key: 'forms', label: '表單', icon: 'dynamic_form',
      gate: (profile, can) => can(profile, 'site_content.manage')
    },
    {
      key: 'submissions', label: '表單收件', icon: 'inbox',
      gate: (profile, can) => can(profile, 'site_content.manage')
    },
    {
      key: 'volunteers', label: '志工', icon: 'volunteer_activism',
      gate: profile => approved(profile)
    },
    {
      key: 'products', label: '產品', icon: 'inventory_2',
      gate: (profile, can) => can(profile, 'inventory.manage')
    },
    {
      key: 'categories', label: '類別', icon: 'category',
      gate: (profile, can) => can(profile, 'inventory.manage')
        || can(profile, 'site_content.manage')
    },
    {
      key: 'materials', label: '活動材料', icon: 'description',
      gate: (profile, can) => can(profile, 'site_content.manage')
    },
    {
      key: 'codes', label: '會計科目', icon: 'account_balance',
      gate: profile => approved(profile) && isAdmin(profile)
    },
    {
      key: 'accounts', label: '財務帳戶', icon: 'account_balance_wallet',
      gate: profile => approved(profile) && isAdmin(profile)
    }
  ];

  const allowedSources = (profile, canAccess) => {
    if (!approved(profile) || typeof canAccess !== 'function') return [];
    return SOURCES.filter(source => source.gate(profile, canAccess));
  };

  // Panel shortcuts shown for an empty query (command-palette half).
  const SHORTCUTS = [
    { label: '篩檢分析', icon: 'analytics', tab: 'admin-tab-questionnaire',
      gate: (p, can) => can(p, 'questionnaire.read') },
    { label: '試劑庫存', icon: 'vaccines', tab: 'admin-tab-inventory',
      gate: (p, can) => can(p, 'inventory.manage') },
    { label: '簽到與文件', icon: 'how_to_reg', tab: 'admin-tab-attendance',
      gate: (p, can) => can(p, 'site_content.manage') },
    { label: '新聞與活動', icon: 'article', tab: 'admin-tab-content',
      gate: (p, can) => can(p, 'site_content.manage') },
    { label: '表單管理', icon: 'dynamic_form', tab: 'admin-tab-forms',
      gate: (p, can) => can(p, 'site_content.manage') },
    { label: '總務主檔', icon: 'inventory_2', location: { group: 'finance', sub: 'center' },
      gate: (p, can) => isAdmin(p) || can(p, 'inventory.manage') || can(p, 'site_content.manage') },
    { label: '志工管理', icon: 'volunteer_activism', location: { group: 'volunteer', sub: 'volunteers' },
      gate: p => approved(p) },
    { label: '稽核紀錄', icon: 'history', location: { group: 'settings', sub: 'audit' },
      gate: p => approved(p) && isAdmin(p) },
    { label: '設定', icon: 'settings', tab: 'admin-tab-settings',
      gate: p => approved(p) }
  ];
  const shortcutsFor = (profile, canAccess) => {
    if (!approved(profile) || typeof canAccess !== 'function') return [];
    return SHORTCUTS.filter(item => item.gate(profile, canAccess));
  };

  // Prefix matches first, then shorter titles; stable otherwise.
  function rankResults(results, keyword) {
    const needle = String(keyword || '').toLowerCase();
    return [...results].sort((a, b) => {
      const score = item => {
        const title = String(item.title || '').toLowerCase();
        return (title.startsWith(needle) ? 0 : 1) * 1000 + title.length;
      };
      return score(a) - score(b);
    });
  }

  const SUBMISSION_STATUS = {
    new: '新收件', processing: '處理中', done: '已完成', archived: '已封存'
  };

  // Row -> result mappers (pure; only non-personal fields survive).
  const mappers = {
    content: row => ({
      id: row.id, title: row.title,
      meta: [row.content_type === 'event' ? '活動' : '新聞', row.category,
        row.is_published ? '已上架' : '草稿'].filter(Boolean).join(' · '),
      target: { tab: 'admin-tab-content', contentType: row.content_type }
    }),
    forms: row => ({
      id: row.id, title: row.title,
      meta: [{ draft: '草稿', published: '已發布', closed: '已關閉' }[row.status] || row.status,
        row.slug].filter(Boolean).join(' · '),
      target: { tab: 'admin-tab-forms' }
    }),
    submissions: (row, formTitle) => ({
      id: row.id, title: `${formTitle || '表單'}收件`,
      meta: [SUBMISSION_STATUS[row.status] || row.status,
        row.submitted_at ? new Date(row.submitted_at).toLocaleDateString('zh-TW') : '']
        .filter(Boolean).join(' · '),
      target: { tab: 'admin-tab-forms' }
    }),
    products: row => ({
      id: row.id, title: row.label,
      meta: [row.unit, row.enabled ? '啟用' : '已停用'].filter(Boolean).join(' · '),
      target: { location: { group: 'finance', sub: 'center' }, targetId: 'rc-products' }
    }),
    categories: row => ({
      id: row.id, title: row.label,
      meta: [row.domain === 'event' ? '活動類別' : '產品類別',
        row.enabled ? '啟用' : '已停用'].join(' · '),
      target: {
        location: { group: 'finance', sub: 'center' },
        targetId: row.domain === 'event' ? 'rc-activities' : 'rc-products'
      }
    }),
    materials: row => ({
      id: row.id, title: row.label,
      meta: row.enabled ? '啟用' : '已停用',
      target: { location: { group: 'finance', sub: 'center' }, targetId: 'rc-activities' }
    }),
    codes: row => ({
      id: row.code, title: `${row.code} ${row.label}`,
      meta: row.enabled ? '啟用' : '已停用',
      target: { location: { group: 'finance', sub: 'center' }, targetId: 'rc-accounts' }
    }),
    accounts: row => ({
      id: row.id, title: row.label,
      meta: row.enabled ? '啟用' : '已停用',
      target: { location: { group: 'finance', sub: 'center' }, targetId: 'rc-accounts' }
    })
  };

  // Volunteers come from the volunteer_search projection RPC (issue
  // #109): name + group + status only, no phone, and the whole board
  // is never pulled for a search. volunteerResults below is only the
  // fallback while the RPC is not deployed yet; phone numbers in
  // that payload are dropped here and never reach the palette.
  function volunteerSearchResults(rows, keyword) {
    return rankResults((rows || []).map(row => ({
      id: `${row.volunteer_id}:${row.group_id}`,
      title: row.name,
      meta: [row.group_label, row.status === 'pending' ? '待審核' : '組員',
        row.is_leader ? '組長' : ''].filter(Boolean).join(' · '),
      target: { location: { group: 'volunteer', sub: 'volunteers' } }
    })), keyword).slice(0, LIMIT);
  }

  function volunteerResults(board, keyword) {
    const needle = String(keyword || '').toLowerCase();
    const results = [];
    const seen = new Set();
    for (const group of board?.groups || []) {
      for (const member of group.members || []) {
        const name = String(member.name || '');
        if (!name.toLowerCase().includes(needle)
          && !String(group.label || '').toLowerCase().includes(needle)) continue;
        const key = `${member.volunteer_id}:${group.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          id: key, title: name,
          meta: [group.label, member.status === 'pending' ? '待審核' : '組員',
            member.is_leader ? '組長' : ''].filter(Boolean).join(' · '),
          target: { location: { group: 'volunteer', sub: 'volunteers' } }
        });
      }
    }
    return rankResults(results, keyword).slice(0, LIMIT);
  }

  const api = {
    LIMIT, SOURCES, sanitizeKeyword, allowedSources, shortcutsFor,
    rankResults, mappers, volunteerResults, volunteerSearchResults, SUBMISSION_STATUS
  };
  root.AdminGlobalSearch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;

  const node = (tag, text, props) =>
    Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, {
    className: 'material-icons notranslate', translate: false, ariaHidden: 'true'
  });
  const client = () => root.questionnaireSupabase;
  const canAccess = (profile, permission) =>
    Boolean(root.StaffAccess?.canAccess(profile, permission));

  let profile = null;
  let boardCache = null; // { userId, at, board }
  const BOARD_TTL = 60 * 1000;

  async function fetchVolunteerBoard() {
    const userId = profile?.user_id;
    if (boardCache?.userId === userId && Date.now() - boardCache.at < BOARD_TTL) {
      return boardCache.board;
    }
    const { data, error } = await client().rpc('volunteer_board');
    if (error) throw error;
    boardCache = { userId, at: Date.now(), board: data || { groups: [] } };
    return boardCache.board;
  }

  // One fetcher per source; each throws on error so the caller can
  // isolate failures (one broken source never blanks the rest).
  const fetchers = {
    async content(keyword) {
      const { data, error } = await client().from('site_content')
        .select('id,title,content_type,category,is_published')
        .or(`title.ilike.%${keyword}%,category.ilike.%${keyword}%,location.ilike.%${keyword}%`)
        .order('created_at', { ascending: false }).limit(LIMIT);
      if (error) throw error;
      return (data || []).map(mappers.content);
    },
    async forms(keyword) {
      const { data, error } = await client().from('forms')
        .select('id,title,slug,status')
        .or(`title.ilike.%${keyword}%,slug.ilike.%${keyword}%`)
        .order('created_at', { ascending: false }).limit(LIMIT);
      if (error) throw error;
      return (data || []).map(mappers.forms);
    },
    async submissions(keyword) {
      const { data: forms, error: formError } = await client().from('forms')
        .select('id,title').ilike('title', `%${keyword}%`).limit(LIMIT);
      if (formError) throw formError;
      if (!forms?.length) {
        // Status words (新收件/處理中…) search the inbox by status;
        // titles are looked up after, answers are never selected.
        const statusKey = Object.entries(SUBMISSION_STATUS)
          .find(([, label]) => label.includes(keyword))?.[0];
        if (!statusKey) return [];
        const { data, error } = await client().from('form_submissions')
          .select('id,form_id,status,submitted_at').eq('status', statusKey)
          .order('submitted_at', { ascending: false }).limit(LIMIT);
        if (error) throw error;
        const formIds = [...new Set((data || []).map(row => row.form_id))];
        const { data: owners } = formIds.length
          ? await client().from('forms').select('id,title').in('id', formIds)
          : { data: [] };
        const titles = new Map((owners || []).map(form => [form.id, form.title]));
        return (data || []).map(row => mappers.submissions(row, titles.get(row.form_id)));
      }
      const titles = new Map(forms.map(form => [form.id, form.title]));
      const { data, error } = await client().from('form_submissions')
        .select('id,form_id,status,submitted_at')
        .in('form_id', [...titles.keys()])
        .order('submitted_at', { ascending: false }).limit(LIMIT);
      if (error) throw error;
      return (data || []).map(row => mappers.submissions(row, titles.get(row.form_id)));
    },
    async volunteers(keyword) {
      const { data, error } = await client().rpc('volunteer_search',
        { p_keyword: keyword, p_limit: LIMIT });
      if (!error) return volunteerSearchResults(data, keyword);
      // 搜尋 RPC 尚未部署到正式 DB 時才退回舊 board 路徑；
      // 其他錯誤照常拋出，由呼叫端隔離單一來源失敗。
      const missing = error.code === 'PGRST202'
        || /volunteer_search|schema cache/i.test(error.message || '');
      if (!missing) throw error;
      return volunteerResults(await fetchVolunteerBoard(), keyword);
    },
    async products(keyword) {
      const { data, error } = await client().from('catalog_items')
        .select('id,label,unit,enabled').ilike('label', `%${keyword}%`)
        .order('label').limit(LIMIT);
      if (error) throw error;
      return (data || []).map(mappers.products);
    },
    async categories(keyword) {
      const { data, error } = await client().from('resource_categories')
        .select('id,label,domain,enabled').ilike('label', `%${keyword}%`)
        .order('label').limit(LIMIT);
      if (error) throw error;
      return (data || []).map(mappers.categories);
    },
    async materials(keyword) {
      const { data, error } = await client().from('activity_materials')
        .select('id,label,enabled').ilike('label', `%${keyword}%`)
        .order('label').limit(LIMIT);
      if (error) throw error;
      return (data || []).map(mappers.materials);
    },
    async codes(keyword) {
      const { data, error } = await client().from('accounting_codes')
        .select('code,label,enabled')
        .or(`code.ilike.%${keyword}%,label.ilike.%${keyword}%`)
        .order('code').limit(LIMIT);
      if (error) throw error;
      return (data || []).map(mappers.codes);
    },
    async accounts(keyword) {
      const { data, error } = await client().from('finance_accounts')
        .select('id,label,enabled').ilike('label', `%${keyword}%`)
        .order('label').limit(LIMIT);
      if (error) throw error;
      return (data || []).map(mappers.accounts);
    }
  };

  function openTarget(target) {
    if (!target) return false;
    if (target.location) {
      const location = {
        ...target.location,
        tab: root.AdminStructure?.GROUPS[target.location.group]?.tab,
        target: target.targetId || null
      };
      return Boolean(root.AdminStructure?.openLocation(location));
    }
    if (target.tab) {
      const opened = root.AdminUI
        ? root.AdminUI.openPanel(target.tab)
        : Boolean(document.getElementById(target.tab)?.click() || true);
      if (opened && target.contentType) {
        document.querySelector(`[data-content-filter="${target.contentType}"]`)?.click();
        document.querySelector('[data-content-view="records"]')?.click();
      }
      return opened;
    }
    return false;
  }

  document.addEventListener('DOMContentLoaded', () => {
    const openButton = document.getElementById('global-search-button');
    const headerForm = document.getElementById('admin-header-search-form');
    const headerInput = document.getElementById('admin-header-search-input');
    if (!openButton || !client()) return;
    let dialog = null;
    let generation = 0;
    let debounce = null;
    let flatResults = []; // [{ target }] in render order for ↑↓/Enter
    let activeIndex = -1;

    function closeDialog() {
      generation++;
      clearTimeout(debounce);
      dialog?.close();
    }

    function renderGroups(groups, note) {
      const body = dialog.querySelector('.global-search-results');
      flatResults = [];
      activeIndex = -1;
      const sections = groups.filter(group => group.results.length).map(group => {
        const section = node('section', '', { className: 'global-search-group' });
        const heading = node('h3', '', { className: 'global-search-group-title' });
        heading.append(icon(group.icon), node('span', group.label));
        section.append(heading);
        const list = node('ul', '', { className: 'global-search-list', role: 'listbox', ariaLabel: group.label });
        group.results.forEach(result => {
          const index = flatResults.length;
          flatResults.push(result);
          const item = node('li', '', { role: 'option', ariaSelected: 'false' });
          const button = node('button', '', {
            type: 'button', className: 'global-search-result', dataset: { index: String(index) }
          });
          button.append(
            node('span', result.title, { className: 'global-search-result-title' }),
            node('span', result.meta || '', { className: 'global-search-result-meta' })
          );
          button.addEventListener('click', () => {
            closeDialog();
            openTarget(result.target);
          });
          item.append(button);
          list.append(item);
        });
        section.append(list);
        return section;
      });
      if (!sections.length) {
        sections.push(node('p', note || '查無結果，請換個關鍵字試試。',
          { className: 'admin-muted global-search-empty', role: 'status' }));
      } else if (note) {
        sections.push(node('p', note, { className: 'admin-muted global-search-note', role: 'status' }));
      }
      body.replaceChildren(...sections);
    }

    function renderShortcuts() {
      renderGroups([{
        label: '常用入口', icon: 'apps',
        results: shortcutsFor(profile, canAccess).map(item => ({
          id: item.label, title: item.label, meta: '',
          target: item.location ? { location: item.location } : { tab: item.tab }
        }))
      }], '輸入關鍵字搜尋新聞、志工、產品、表單…');
    }

    async function runSearch(rawKeyword) {
      const keyword = sanitizeKeyword(rawKeyword);
      const current = ++generation;
      if (!keyword) {
        renderShortcuts();
        return;
      }
      const sources = allowedSources(profile, canAccess);
      const settled = await Promise.allSettled(
        sources.map(source => fetchers[source.key](keyword)));
      if (generation !== current || !dialog?.open) return;
      let failed = 0;
      const groups = sources.map((source, index) => {
        if (settled[index].status === 'rejected') {
          failed++;
          return { ...source, results: [] };
        }
        return {
          ...source,
          results: rankResults(settled[index].value, keyword).slice(0, LIMIT)
        };
      });
      renderGroups(groups, failed ? '部分資料來源暫時無法搜尋，其餘結果照常顯示。' : '');
    }

    function setActive(index) {
      const buttons = [...dialog.querySelectorAll('.global-search-result')];
      if (!buttons.length) return;
      activeIndex = (index + buttons.length) % buttons.length;
      buttons.forEach((button, i) => {
        button.classList.toggle('is-active', i === activeIndex);
        button.parentElement?.setAttribute('aria-selected', String(i === activeIndex));
      });
      buttons[activeIndex].scrollIntoView({ block: 'nearest' });
    }

    function openDialog() {
      if (!approved(profile)) return;
      dialog?.remove();
      dialog = node('dialog', '', { className: 'global-search-dialog' });
      dialog.setAttribute('aria-label', '全域搜尋');
      const head = node('div', '', { className: 'global-search-head' });
      const input = node('input', '', {
        type: 'search', className: 'global-search-input', maxLength: 60,
        placeholder: '搜尋新聞、活動、志工、產品、表單…',
        ariaLabel: '全域搜尋關鍵字', autocomplete: 'off'
      });
      const close = node('button', '', {
        type: 'button', className: 'admin-button secondary icon-only',
        ariaLabel: '關閉搜尋', title: '關閉'
      });
      close.append(icon('close'));
      close.addEventListener('click', closeDialog);
      head.append(icon('search'), input, close);
      const results = node('div', '', { className: 'global-search-results' });
      const hint = node('p', '↑↓ 選擇、Enter 前往、Esc 關閉。只搜尋你有權限的資料。',
        { className: 'global-search-hint' });
      dialog.append(head, results, hint);
      document.body.append(dialog);
      dialog.addEventListener('close', () => dialog.remove());
      dialog.addEventListener('click', event => {
        if (event.target === dialog) closeDialog();
      });
      input.value = String(headerInput?.value || '').trim();
      input.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => runSearch(input.value), 250);
      });
      dialog.addEventListener('keydown', event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); setActive(activeIndex + 1); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(activeIndex - 1); }
        else if (event.key === 'Enter' && activeIndex >= 0 && flatResults[activeIndex]
          && !event.target.closest?.('.global-search-result')) {
          event.preventDefault();
          const target = flatResults[activeIndex].target;
          closeDialog();
          openTarget(target);
        }
      });
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      if (input.value) runSearch(input.value);
      else renderShortcuts();
      input.focus();
    }

    openButton.addEventListener('click', event => { event.preventDefault(); openDialog(); });
    headerForm?.addEventListener('submit', event => {
      event.preventDefault();
      if (!approved(profile)) return;
      openDialog();
    });
    document.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        if (!approved(profile)) return;
        event.preventDefault();
        if (dialog?.open) closeDialog();
        else openDialog();
      }
    });

    const reset = next => {
      profile = next;
      boardCache = null;
      openButton.hidden = !approved(profile);
      if (headerForm) headerForm.hidden = !approved(profile);
      if (!approved(profile)) closeDialog();
    };
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    let identity;
    client().auth.onAuthStateChange((event, session) => {
      const next = session?.user?.id || null;
      if (event === 'SIGNED_OUT' || (identity !== undefined && next !== identity)) reset(null);
      identity = next;
    });
  });
})(typeof window !== 'undefined' ? window : globalThis);
