(function (root) {
  'use strict';
  // First-use guide + todo summary (issue #65 phase 3). Decoupled from
  // admin.js: it only reads tab visibility (the permission gate admin.js
  // already applied), the existing quick-filter badge, and the same
  // read queries the panels themselves use. No new backend, no writes.
  // Any source failing just drops that item; the dashboard never blocks.
  const KEY = 'admin-onboarding-dismissed-v1';
  // Share expensive read RPCs between the dashboard reminders and their panels.
  // Cache only successful results briefly; concurrent callers share one promise.
  const RPC_CACHE_TTL = 15000;
  const rpcCache = new Map();
  function cachedRpc(client, name, params = {}) {
    const key = name + ':' + JSON.stringify(params);
    const existing = rpcCache.get(key);
    if (existing && (!existing.settled || Date.now() - existing.at < RPC_CACHE_TTL)) return existing.promise;
    const entry = { at: Date.now(), settled: false, promise: null };
    const promise = Promise.resolve().then(() => client.rpc(name, params)).then(result => {
      if (result?.error) rpcCache.delete(key);
      else {
        entry.settled = true;
        entry.at = Date.now();
      }
      return result;
    }).catch(error => {
      rpcCache.delete(key);
      throw error;
    });
    entry.promise = promise;
    rpcCache.set(key, entry);
    return promise;
  }
  root.AdminRpcCache = Object.freeze({
    rpc(name, params = {}) {
      const client = root.questionnaireSupabase;
      return client ? cachedRpc(client, name, params)
        : Promise.resolve({ data: null, error: new Error('Supabase client unavailable') });
    },
    invalidate(name) {
      if (!name) { rpcCache.clear(); return; }
      for (const key of rpcCache.keys()) if (key.startsWith(name + ':')) rpcCache.delete(key);
    }
  });
  const GROUPS = [
    ['篩檢業務', '篩檢分析、試劑庫存、簽到與文件'],
    ['內容活動', '新聞與活動的建立與上下架'],
    ['財務總務', '一個入口，子分頁切換現金與付款、義賣收銀、差異與月結、總務主檔'],
    ['人員志工', '「志工」入口分「管理」與「我的」子分頁'],
    ['系統設定', '依主題分子分頁：帳號、篩檢排程、外部串接、付款方式、人員權限、稽核紀錄（管理員）']
  ];
  // Common first tasks; shown only when the target tab is visible
  // (permission already decided by admin.js tab hiding).
  const TASKS = [
    { label: '新增活動', tab: 'admin-tab-content', action: 'new-site-event-button' },
    { label: '建立簽到', tab: 'admin-tab-attendance' },
    { label: '查篩檢紀錄', tab: 'admin-tab-questionnaire', target: 'questionnaire-title' },
    { label: '對帳待辦', tab: 'admin-tab-reconciliation', target: 'reconciliation-items' }
  ];

  const el = (tag, text, className) => root.AdminUI.el(tag, text, className);
  const tabVisible = id => {
    const tab = document.getElementById(id);
    if (tab) return !tab.hidden && !tab.disabled;
    // Merged panels live as subtabs; legacy ids check the subtab.
    const sub = document.getElementById(id.replace('admin-tab-', 'admin-subtab-'));
    return Boolean(sub && !sub.hidden && !sub.disabled);
  };
  const remember = () => {
    try { localStorage.setItem(KEY, '1'); } catch { /* storage unavailable */ }
  };

  function renderGuide(mount) {
    const card = el('section', '', 'admin-guide-card');
    card.setAttribute('aria-labelledby', 'admin-guide-title');
    const head = el('div', '', 'admin-guide-head');
    const title = el('h2', '第一次使用後台？先看這裡');
    title.id = 'admin-guide-title';
    const close = root.AdminUI.Button({
      label: '知道了，不再顯示',
      onClick: () => { remember(); mount.hidden = true; mount.setAttribute('aria-hidden', 'true'); mount.replaceChildren(); }
    });
    head.append(title, close);
    card.append(head, el('p',
      '左側（手機在下方「更多」）依工作分組；點常用任務可直接跳到對應功能。之後想再看，點右上角「?」即可。',
      'admin-panel-description'));
    const visibleGroups = new Set(
      [...document.querySelectorAll('.admin-tab[data-nav-group]')]
        .filter(tab => !tab.hidden)
        .map(tab => tab.getAttribute('data-nav-group')));
    const groups = el('ul', '', 'admin-guide-groups');
    GROUPS.filter(([name]) => visibleGroups.has(name)).forEach(([name, text]) => {
      const item = el('li');
      item.append(el('strong', name), el('span', text));
      groups.append(item);
    });
    if (groups.children.length) card.append(groups);
    const tasks = TASKS.filter(task => tabVisible(task.tab));
    if (tasks.length) {
      const row = el('div', '', 'admin-guide-tasks');
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', '常用任務');
      tasks.forEach(task => row.append(root.AdminUI.Button({
        label: task.label,
        variant: 'primary',
        onClick: () => {
          if (!root.AdminUI.openPanel(task.tab, task.target)) return;
          mount.hidden = true;
          mount.setAttribute('aria-hidden', 'true');
          if (task.action) document.getElementById(task.action)?.click();
        }
      })));
      card.append(row);
    }
    mount.replaceChildren(card);
    mount.hidden = false;
  }

  // Todo items: { key, label, count, tab, target, onOpen }.
  // Count 0 / failed / no permission -> item omitted entirely.
  function renderTodos(mount, items) {
    const wasOpen = !mount.hidden;
    const shown = items.filter(item => item && item.count > 0 && tabVisible(item.tab));
    const total = shown.reduce((sum, item) => sum + (Number(item.count) || 0), 0);
    const indicator = document.getElementById('admin-todo-indicator');
    const menuCount = document.getElementById('admin-header-todos-count');
    const todoButton = document.getElementById('admin-header-todos-open');
    if (indicator) indicator.hidden = total <= 0;
    if (menuCount) { menuCount.textContent = String(total); menuCount.hidden = total <= 0; }
    if (todoButton) todoButton.hidden = total <= 0;
    const moreButton = document.getElementById('admin-header-more-toggle');
    if (moreButton) {
      moreButton.setAttribute('aria-label', total > 0 ? `更多後台工具，有 ${total} 項待辦` : '更多後台工具');
      moreButton.title = total > 0 ? `更多（${total} 項待辦）` : '更多';
    }
    if (!shown.length) { mount.hidden = true; mount.setAttribute('aria-hidden', 'true'); mount.replaceChildren(); return; }
    const title = el('h2', '待辦提醒', 'admin-todos-title');
    const row = el('div', '', 'admin-todos-row');
    shown.forEach(item => {
      const button = root.AdminUI.Button({
        label: `${item.label} ${item.count}`,
        onClick: () => {
          if (item.onOpen) item.onOpen();
          else root.AdminUI.openPanel(item.tab, item.target);
          mount.hidden = true;
          mount.setAttribute('aria-hidden', 'true');
        }
      });
      button.classList.add('admin-todo-chip');
      button.setAttribute('aria-label', `${item.label}，共 ${item.count} 項，點一下前往處理`);
      row.append(button);
    });
    mount.replaceChildren(title, row);
    mount.hidden = !wasOpen;
    mount.setAttribute('aria-hidden', String(!wasOpen));
  }

  async function collectTodos(profile, badgeCount) {
    const client = root.questionnaireSupabase;
    const can = permission => root.StaffAccess?.canAccess(profile, permission);
    const isAdmin = profile.account_role === 'administrator';
    const items = [];
    const safe = async (key, task) => {
      try { items.push(await task()); } catch { /* drop this source only */ }
    };
    const jobs = [];

    // 待填諮詢代碼：沿用篩檢分析已載入紀錄的快捷篩選筆數，不另查。
    if (can('questionnaire.read')) {
      jobs.push(safe('needs-code', async () => ({
        key: 'needs-code', label: '待填諮詢代碼', count: badgeCount(),
        tab: 'admin-tab-questionnaire',
        onOpen: () => {
          if (!root.AdminUI.openPanel('admin-tab-questionnaire', 'questionnaire-title')) return;
          const filter = document.querySelector('[data-records-quick-filter="needs-code"]');
          if (filter && filter.getAttribute('aria-pressed') !== 'true') filter.click();
        }
      })));
    }
    // 待對帳差異 + 庫存警示（管理員）：差異與月結總覽同一支 RPC。
    if (isAdmin && client) {
      jobs.push(safe('reconciliation', async () => {
        const { data, error } = await root.AdminRpcCache.rpc('get_reconciliation_overview', {});
        if (error || !data) return null;
        const open = Object.values(data.open_items || {})
          .reduce((sum, count) => sum + (Number(count) || 0), 0);
        const shortage = (data.kits || []).filter(kit =>
          root.ReconciliationModel
            ? root.ReconciliationModel.kitStatus(kit).shortage
            : (Number(kit.pending_use) || 0) > (Number(kit.available) || 0)).length;
        return [
          { key: 'recon', label: '待對帳差異', count: open + (Number(data.changed_items) || 0),
            tab: 'admin-tab-reconciliation', target: 'reconciliation-items' },
          { key: 'kit-shortage', label: '庫存警示（待領用多於可用）', count: shortage,
            tab: 'admin-tab-reconciliation', target: 'reconciliation-overview' }
        ];
      }));
      // 總務健康問題：與對帳總覽共用同一份計算結果，避免重複掃描。
      jobs.push(safe('center-health', async () => {
        const overview = await root.AdminRpcCache.rpc('get_reconciliation_overview', {});
        let rows = overview.data?.center_health;
        // 舊版 Production RPC 尚未回傳 center_health 時，沿用原健康檢查 RPC。
        if (overview.error || !Array.isArray(rows)) {
          const fallback = await root.AdminRpcCache.rpc('get_center_health');
          if (fallback.error || !fallback.data) return null;
          rows = fallback.data;
        }
        const cards = root.ResourceCenterModel
          ? root.ResourceCenterModel.cards(rows)
          : (rows || []).map(row => ({ count: Number(row.count) || 0 }));
        return { key: 'center', label: '總務健康問題',
          count: cards.reduce((sum, card) => sum + (Number(card.count) || 0), 0),
          tab: 'admin-tab-center', target: 'rc-health' };
      }));
    } else if (can('inventory.manage') && client) {
      // 非管理員的庫存警示：試劑庫存批次中可用量歸零的試劑種類。
      jobs.push(safe('kit-empty', async () => {
        const { data, error } = await client.from('screening_stock_lots')
          .select('kit,available').limit(500);
        if (error || !data?.length) return null;
        const totals = {};
        data.forEach(row => { totals[row.kit] = (totals[row.kit] || 0) + (Number(row.available) || 0); });
        return { key: 'kit-empty', label: '庫存警示（可用量為 0）',
          count: Object.values(totals).filter(total => total <= 0).length,
          tab: 'admin-tab-inventory' };
      }));
    }
    // 待簽核刪除：簽到與文件同一張表，只算別人申請、等我簽核的。
    if (can('staff.manage') && client) {
      jobs.push(safe('deletion', async () => {
        const { data, error } = await client.from('attendance_deletion_requests')
          .select('id,requested_by').eq('status', 'pending');
        if (error || !data) return null;
        return { key: 'deletion', label: '待簽核刪除',
          count: data.filter(row => row.requested_by !== profile.user_id).length,
          tab: 'admin-tab-attendance', target: 'attendance-approvals' };
      }));
    }
    await Promise.all(jobs);
    return items.flat().filter(Boolean);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const guideMount = document.getElementById('admin-onboarding');
    const todoMount = document.getElementById('admin-todos');
    const moreButton = document.getElementById('admin-header-more-toggle');
    const moreMenu = document.getElementById('admin-header-more-menu');
    const todoButton = document.getElementById('admin-header-todos-open');
    const triagePopover = document.getElementById('admin-triage-popover');
    const triageButton = document.getElementById('admin-header-triage-open');
    if (!guideMount || !todoMount || !root.AdminUI) return;
    let generation = 0;
    let profile = null;
    let todoItems = [];
    const badge = document.querySelector(
      '[data-records-quick-filter="needs-code"] .filter-count-badge');
    const badgeCount = () => Number.parseInt(badge?.textContent, 10) || 0;

    const refreshTodos = async () => {
      if (!profile) return;
      const current = ++generation;
      const items = await collectTodos(profile, badgeCount);
      if (current !== generation) return;
      todoItems = items;
      renderTodos(todoMount, todoItems);
    };
    // 篩檢紀錄載入後筆數才更新；只更新該項，不重查其他來源。
    if (badge && typeof MutationObserver === 'function') {
      new MutationObserver(() => {
        const item = todoItems.find(entry => entry.key === 'needs-code');
        if (item) { item.count = badgeCount(); renderTodos(todoMount, todoItems); }
        else if (profile) refreshTodos();
      }).observe(badge, { childList: true, characterData: true, subtree: true });
    }

    const closeMoreMenu = () => {
      if (!moreMenu || !moreButton) return;
      moreMenu.hidden = true;
      moreButton.setAttribute('aria-expanded', 'false');
    };
    const closeCards = () => {
      guideMount.hidden = true;
      todoMount.hidden = true;
      guideMount.setAttribute('aria-hidden', 'true');
      todoMount.setAttribute('aria-hidden', 'true');
      if (triagePopover) {
        triagePopover.hidden = true;
        triagePopover.setAttribute('aria-hidden', 'true');
      }
      if (triageButton) triageButton.setAttribute('aria-expanded', 'false');
    };
    const closeToolbar = () => {
      closeMoreMenu();
      closeCards();
    };
    const openGuide = () => {
      const opening = guideMount.hidden;
      closeCards();
      closeMoreMenu();
      if (opening) {
        renderGuide(guideMount);
        guideMount.hidden = false;
        guideMount.setAttribute('aria-hidden', 'false');
        guideMount.querySelector('button')?.focus({ preventScroll: true });
      }
    };
    const openTodos = () => {
      if (todoMount.hidden) {
        closeCards();
        closeMoreMenu();
        if (todoItems.some(item => item && item.count > 0 && tabVisible(item.tab))) {
          todoMount.hidden = false;
          todoMount.setAttribute('aria-hidden', 'false');
          todoMount.querySelector('button')?.focus({ preventScroll: true });
        }
      } else closeCards();
    };
    if (moreButton && moreMenu) {
      moreButton.addEventListener('click', () => {
        const opening = moreMenu.hidden;
        closeCards();
        moreMenu.hidden = !opening;
        moreButton.setAttribute('aria-expanded', String(opening));
        if (opening) moreMenu.querySelector('[role="menuitem"]:not([hidden])')?.focus();
      });
      moreMenu.addEventListener('keydown', event => {
        const items = [...moreMenu.querySelectorAll('[role="menuitem"]:not([hidden])')];
        if (!items.length) return;
        const index = items.indexOf(document.activeElement);
        let next = null;
        if (event.key === 'ArrowDown') next = items[(index + 1 + items.length) % items.length];
        else if (event.key === 'ArrowUp') next = items[(index - 1 + items.length) % items.length];
        else if (event.key === 'Home') next = items[0];
        else if (event.key === 'End') next = items[items.length - 1];
        if (next) { event.preventDefault(); next.focus(); }
      });
    }
    if (todoButton) todoButton.addEventListener('click', openTodos);
    const positionTriagePopover = () => {
      if (!triagePopover || triagePopover.hidden || !triageButton) return;
      // The trigger lives inside the More menu, which is closed before the
      // popover opens. Anchor to the persistent More toggle, not the hidden item.
      const anchor = (moreButton || triageButton).getBoundingClientRect();
      const gap = 8;
      const margin = 16;
      const width = Math.min(544, window.innerWidth - margin * 2);
      const left = Math.max(margin, Math.min(anchor.right - width, window.innerWidth - width - margin));
      const top = Math.min(anchor.bottom + gap, window.innerHeight - margin - 160);
      triagePopover.style.left = left + 'px';
      triagePopover.style.right = 'auto';
      triagePopover.style.top = Math.max(margin, top) + 'px';
      triagePopover.style.maxHeight = Math.max(160, window.innerHeight - Math.max(margin, top) - margin) + 'px';
    };
    if (triageButton && triagePopover) {
      triageButton.setAttribute('aria-controls', 'admin-triage-popover');
      triageButton.setAttribute('aria-expanded', 'false');
      triagePopover.setAttribute('aria-hidden', 'true');
      triageButton.addEventListener('click', () => {
        const opening = triagePopover.hidden;
        closeCards();
        closeMoreMenu();
        triagePopover.hidden = !opening;
        triagePopover.setAttribute('aria-hidden', String(!opening));
        triageButton.setAttribute('aria-expanded', String(opening));
        if (opening) {
          positionTriagePopover();
          triagePopover.querySelector('button:not([disabled])')?.focus({ preventScroll: true });
        }
      });
      window.addEventListener('resize', positionTriagePopover);
      window.addEventListener('scroll', positionTriagePopover, true);
    }
    const insideToolbarSurface = target =>
      Boolean(target.closest('.admin-header-actions, .admin-header-popover'));
    document.addEventListener('click', event => {
      if (!insideToolbarSurface(event.target)) closeToolbar();
    });
    document.addEventListener('focusin', event => {
      if (!insideToolbarSurface(event.target)) closeToolbar();
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      const wasOpen = (moreMenu && !moreMenu.hidden) || !guideMount.hidden ||
        !todoMount.hidden || (triagePopover && !triagePopover.hidden);
      if (!wasOpen) return;
      closeToolbar();
      moreButton?.focus({ preventScroll: true });
    }, true);
    ['admin-guide-open', 'admin-guide-open-settings'].forEach(id => {
      const button = document.getElementById(id);
      if (button) button.addEventListener('click', openGuide);
    });

    document.addEventListener('staff-profile-ready', event => {
      closeToolbar();
      const next = event.detail;
      const approved = next?.approval_status === 'approved' && next.privacy_consent_at;
      profile = approved ? next : null;
      generation += 1;
      todoItems = [];
      const helpButton = document.getElementById('admin-guide-open');
      if (helpButton) helpButton.hidden = !approved;
      if (triageButton) {
        triageButton.hidden = !approved;
        triageButton.setAttribute('aria-expanded', 'false');
      }
      if (!approved) {
        closeToolbar();
        guideMount.replaceChildren();
        todoMount.replaceChildren();
        if (moreButton) moreButton.hidden = true;
        if (triageButton) triageButton.hidden = true;
        return;
      }
      if (moreButton) moreButton.hidden = false;
      // Tabs are shown/hidden by admin.js in the same event turn;
      // defer one frame so visibility (permission) is settled.
      requestAnimationFrame(() => {
        // The guide is deliberately on-demand; it no longer occupies
        // dashboard space on every first login.
        guideMount.hidden = true;
        refreshTodos();
      });
    });
    root.questionnaireSupabase?.auth?.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') {
        profile = null; generation += 1; todoItems = []; root.AdminRpcCache.invalidate();
        closeToolbar();
        guideMount.replaceChildren();
        todoMount.replaceChildren();
        if (moreButton) moreButton.hidden = true;
      }
    });
  });

  root.AdminOnboarding = Object.freeze({ KEY, GROUPS, TASKS, collectTodos });
})(window);
