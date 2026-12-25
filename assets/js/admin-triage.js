(function (root) {
  'use strict';
  // Triage 處理佇列 (issue #87), borrowed from Linear inbox/triage:
  // form inbox, volunteer pending, reconciliation exceptions, staff
  // approvals and deletion requests in one queue. Each item can be
  // opened in its owning panel （接受）, snoozed or dismissed; handling
  // itself stays in the source panel so statuses never diverge.
  // Labels come from triage_list(), which never returns form answers,
  // phone numbers or emails. Pure helpers are unit-tested.
  //
  // Grouping (工作包1): items fold by kind + subtype so a large
  // historical backlog (e.g. 120 試劑未登記領用） shows as one collapsed
  // group instead of ~500 buttons. Folding is presentation only: no
  // batch marking, no data or RPC changes. Snooze/dismiss/restore are
  // optimistic local moves; a failed RPC restores the previous lists.

  const KINDS = {
    form_new: { label: '表單新收件', icon: 'inbox', tab: 'admin-tab-forms' },
    volunteer_pending: { label: '志工待審', icon: 'volunteer_activism', tab: 'admin-tab-volunteer' },
    reconciliation_open: { label: '差異待處理', icon: 'rule', tab: 'admin-tab-reconciliation', target: 'reconciliation-items' },
    staff_pending: { label: '帳號待核准', icon: 'person_add', tab: 'admin-tab-settings' },
    deletion_pending: { label: '待簽核刪除', icon: 'delete_outline', tab: 'admin-tab-settings' }
  };
  const KIND_ORDER = Object.keys(KINDS);
  const SNOOZE_OPTIONS = [1, 7];
  const PAGE_SIZE = 10;
  // reconciliation_open keys are "<item_kind>:<response>:<subject>", so
  // the subtype is recoverable client-side without touching the RPC.
  const RECONCILIATION_SUBTYPES = {
    stock_unrecorded: '試劑未登記領用',
    payment_unverified: '付款待查證',
    receipt_unlinked: '現金收據未對應',
    cash_amount_mismatch: '現金金額差異'
  };

  function kindMeta(kind) {
    return KINDS[kind] || { label: '待處理', icon: 'inbox', tab: null };
  }
  function deferredLabel(item, now) {
    if (item.state === 'dismissed') return '已略過';
    const until = item.snooze_until ? new Date(item.snooze_until).getTime() : 0;
    const days = Math.ceil((until - (now || Date.now())) / 86400000);
    return days <= 1 ? '延後至明天' : `延後 ${days} 天`;
  }
  function groupCounts(items) {
    const counts = {};
    (items || []).forEach(item => { counts[item.kind] = (counts[item.kind] || 0) + 1; });
    return counts;
  }

  // Subtype within a kind, derived only from fields triage_list
  // already returns (kind/key/label/detail). Returns { key, label };
  // an empty label means the kind forms a single group.
  function subtypeOf(item) {
    if (!item) return { key: '', label: '' };
    if (item.kind === 'reconciliation_open') {
      const prefix = String(item.key || '').split(':')[0];
      if (RECONCILIATION_SUBTYPES[prefix]) {
        return { key: prefix, label: RECONCILIATION_SUBTYPES[prefix] };
      }
      const label = item.label || '';
      return { key: label, label };
    }
    if (item.kind === 'form_new') {
      const label = item.label || '';
      return { key: label, label };
    }
    if (item.kind === 'volunteer_pending') {
      // detail is "志工待審・<group label>".
      const detail = String(item.detail || '');
      const label = detail.includes('・') ? detail.split('・').slice(1).join('・') : '';
      return { key: label, label };
    }
    return { key: '', label: '' };
  }

  function groupTitle(kind, subtypeLabel) {
    const base = kindMeta(kind).label;
    return subtypeLabel ? `${base}・${subtypeLabel}` : base;
  }

  // Fold items into kind+subtype groups. Group order follows KINDS,
  // then larger groups first, then title; items keep input order
  // (triage_list returns oldest first). oldest/newest are epoch ms
  // or null when no item carries occurred_at.
  function groupItems(items) {
    const byId = new Map();
    (items || []).forEach(item => {
      const subtype = subtypeOf(item);
      const id = `${item.kind}|${subtype.key}`;
      if (!byId.has(id)) {
        byId.set(id, {
          id,
          kind: item.kind,
          subtypeKey: subtype.key,
          subtypeLabel: subtype.label,
          title: groupTitle(item.kind, subtype.label),
          items: [],
          count: 0,
          oldest: null,
          newest: null
        });
      }
      const group = byId.get(id);
      group.items.push(item);
      group.count = group.items.length;
      const at = item.occurred_at ? new Date(item.occurred_at).getTime() : NaN;
      if (Number.isFinite(at)) {
        group.oldest = group.oldest === null ? at : Math.min(group.oldest, at);
        group.newest = group.newest === null ? at : Math.max(group.newest, at);
      }
    });
    return [...byId.values()].sort((a, b) => {
      const orderA = KIND_ORDER.indexOf(a.kind);
      const orderB = KIND_ORDER.indexOf(b.kind);
      const rankA = orderA === -1 ? KIND_ORDER.length : orderA;
      const rankB = orderB === -1 ? KIND_ORDER.length : orderB;
      if (rankA !== rankB) return rankA - rankB;
      if (a.count !== b.count) return b.count - a.count;
      return a.title.localeCompare(b.title, 'zh-TW');
    });
  }

  function formatDate(epochMs) {
    return new Date(epochMs).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' });
  }
  // "最舊 2026/1/2" or "最舊 2026/1/2・最新 2026/12/1"; '' when undated.
  function dateRangeLabel(group) {
    if (!group || group.oldest === null || group.oldest === undefined) return '';
    const oldest = `最舊 ${formatDate(group.oldest)}`;
    if (group.newest === null || group.newest === undefined ||
        formatDate(group.newest) === formatDate(group.oldest)) return oldest;
    return `${oldest}・最新 ${formatDate(group.newest)}`;
  }

  // One page of a group: how many rows to show and what remains.
  function pageItems(items, shown) {
    const list = items || [];
    const visibleCount = Math.min(Math.max(shown || PAGE_SIZE, 0), list.length);
    return {
      visible: list.slice(0, visibleCount),
      visibleCount,
      remaining: list.length - visibleCount,
      nextShown: visibleCount + PAGE_SIZE
    };
  }

  function sameItem(a, b) {
    return a && b && a.kind === b.kind && a.key === b.key;
  }

  // Pure optimistic transition between the open and deferred lists.
  // state 'snoozed'/'dismissed' moves items -> deferred (stamping the
  // local snooze deadline so the badge reads correctly); 'open' moves
  // deferred -> items. Input data is never mutated, so the caller can
  // keep it as the rollback snapshot when the RPC fails.
  function transitionItem(data, item, state, days, now) {
    const items = (data && data.items) || [];
    const deferred = (data && data.deferred) || [];
    if (state === 'open') {
      const found = deferred.find(entry => sameItem(entry, item));
      if (!found) return { items: [...items], deferred: [...deferred] };
      const restored = { ...found };
      delete restored.state;
      delete restored.snooze_until;
      return {
        items: [...items, restored],
        deferred: deferred.filter(entry => !sameItem(entry, item))
      };
    }
    const found = items.find(entry => sameItem(entry, item));
    if (!found) return { items: [...items], deferred: [...deferred] };
    const moved = { ...found, state };
    if (state === 'snoozed') {
      moved.snooze_until = new Date((now || Date.now()) + (days || 1) * 86400000).toISOString();
    } else {
      delete moved.snooze_until;
    }
    return {
      items: items.filter(entry => !sameItem(entry, item)),
      deferred: [...deferred, moved]
    };
  }

  const api = {
    KINDS, SNOOZE_OPTIONS, PAGE_SIZE, RECONCILIATION_SUBTYPES,
    kindMeta, deferredLabel, groupCounts,
    subtypeOf, groupTitle, groupItems, dateRangeLabel, pageItems, transitionItem
  };
  root.AdminTriage = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  const node = (tag, text, props) =>
    Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const client = () => root.questionnaireSupabase;
  let generation = 0;
  // UI state survives reloads so expanding a group is not lost when
  // staff-profile-ready fires again; data itself is replaced on load.
  const ui = { expanded: new Set(), shown: new Map(), showDeferred: false };
  let current = null; // { mount, data, status: { text, kind } }
  const pending = new Set(); // kind|key with an RPC in flight

  function actionButton(label, icon, onClick, variant) {
    const button = root.AdminUI.Button({ label, variant: variant || 'secondary', onClick });
    button.classList.add('triage-action');
    if (icon) button.prepend(root.AdminUI.materialIcon(icon));
    return button;
  }

  function setStatus(text, kind) {
    if (!current) return;
    current.status = { text: text || '', kind: kind || 'info' };
    render();
  }

  // Optimistic snooze/dismiss/restore: move the row locally at once
  // (counts follow from the lists), then call the unchanged RPC.
  // Failure restores the exact previous lists and explains; success
  // needs no refetch.
  async function setState(item, state, days) {
    if (!current) return;
    const owner = current;
    const pendingKey = `${item.kind}|${item.key}`;
    if (pending.has(pendingKey)) return;
    pending.add(pendingKey);
    owner.data = transitionItem(owner.data, item, state, days);
    current.status = { text: '', kind: 'info' };
    render();
    let error = null;
    try {
      ({ error } = await client().rpc('triage_set_state', {
        p_kind: item.kind, p_key: item.key, p_state: state,
        p_snooze_days: days || null
      }));
    } catch (caught) {
      error = caught;
    }
    pending.delete(pendingKey);
    // A reload or sign-out replaced the state meanwhile; the server
    // copy wins and there is nothing local left to roll back.
    if (current !== owner) return;
    if (!error) { render(); return; }
    // Roll back only the failed move, preserving any other optimistic
    // moves made while the RPC was in flight.
    {
      const inverse = state === 'open' ? (item.state || 'dismissed') : 'open';
      const inverseDays = item.snooze_until
        ? Math.max(1, Math.ceil((new Date(item.snooze_until).getTime() - Date.now()) / 86400000))
        : null;
      current.data = transitionItem(current.data, item, inverse, inverseDays);
      // transitionItem re-stamps snooze_until; keep the original one.
      if (inverse === 'snoozed' && item.snooze_until) {
        const entry = current.data.deferred.find(e => sameItem(e, item));
        if (entry) entry.snooze_until = item.snooze_until;
      }
    }
    setStatus(`操作未成功，已還原該筆。${root.AdminUI.errorText(error)}`, 'error');
  }

  function renderItem(item, deferred) {
    const meta = kindMeta(item.kind);
    const row = node('li', '', { className: 'triage-item' });
    const head = node('div', '', { className: 'triage-item-head' });
    head.append(root.AdminUI.materialIcon(meta.icon),
      node('strong', item.label || meta.label),
      node('span', item.detail || meta.label, { className: 'triage-detail' }));
    if (item.occurred_at) {
      head.append(node('span',
        new Date(item.occurred_at).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }),
        { className: 'triage-date' }));
    }
    if (deferred) {
      head.append(node('span', deferredLabel(item), { className: 'triage-badge' }));
    }
    const actions = node('div', '', { className: 'triage-actions' });
    if (meta.tab) {
      actions.append(actionButton('前往處理', 'arrow_forward', () => {
        root.AdminUI.openPanel(meta.tab, meta.target);
      }, 'primary'));
    }
    const stateButtons = [];
    if (deferred) {
      stateButtons.push(actionButton('還原到佇列', 'undo',
        () => setState(item, 'open', null)));
    } else {
      SNOOZE_OPTIONS.forEach(days => {
        stateButtons.push(actionButton(days === 1 ? '延後 1 天' : '延後 1 週', 'snooze',
          () => setState(item, 'snoozed', days)));
      });
      stateButtons.push(actionButton('略過', 'visibility_off',
        () => setState(item, 'dismissed', null)));
    }
    if (pending.has(`${item.kind}|${item.key}`)) {
      stateButtons.forEach(button => { button.disabled = true; });
    }
    actions.append(...stateButtons);
    row.append(head, actions);
    return row;
  }

  function renderGroup(group, deferred) {
    const sectionKey = `${deferred ? 'deferred' : 'open'}:${group.id}`;
    const expanded = ui.expanded.has(sectionKey);
    const section = node('section', '', { className: 'triage-group' });
    const toggle = node('button', '', {
      type: 'button',
      className: 'triage-group-toggle'
    });
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    toggle.setAttribute('aria-label',
      `${group.title}，共 ${group.count} 筆，${expanded ? '收合' : '展開'}`);
    const titleWrap = node('span', '', { className: 'triage-group-title' });
    titleWrap.append(root.AdminUI.materialIcon(kindMeta(group.kind).icon),
      node('strong', group.title));
    const range = dateRangeLabel(group);
    if (range) titleWrap.append(node('span', range, { className: 'triage-group-range' }));
    const metaWrap = node('span', '', { className: 'triage-group-meta' });
    metaWrap.append(node('span', `${group.count} 筆`, { className: 'triage-group-count' }),
      root.AdminUI.materialIcon(expanded ? 'expand_less' : 'expand_more'));
    toggle.append(titleWrap, metaWrap);
    toggle.addEventListener('click', () => {
      if (expanded) ui.expanded.delete(sectionKey);
      else ui.expanded.add(sectionKey);
      render();
    });
    section.append(toggle);
    if (expanded) {
      const page = pageItems(group.items, ui.shown.get(sectionKey) || PAGE_SIZE);
      const list = node('ul', '', {
        className: deferred ? 'triage-list triage-deferred' : 'triage-list'
      });
      list.append(...page.visible.map(item => renderItem(item, deferred)));
      section.append(list);
      if (page.remaining > 0) {
        const more = actionButton(
          `載入更多（還有 ${page.remaining} 筆）`, 'expand_more', () => {
            ui.shown.set(sectionKey, page.nextShown);
            render();
          });
        more.classList.add('triage-load-more');
        section.append(more);
      }
    }
    return section;
  }

  function renderGroups(items, deferred) {
    const wrap = node('div', '', { className: 'triage-groups' });
    wrap.append(...groupItems(items).map(group => renderGroup(group, deferred)));
    return wrap;
  }

  function render() {
    if (!current) return;
    const { mount, data } = current;
    const items = data.items || [];
    const deferred = data.deferred || [];
    updateQueueCount(items.length + deferred.length);
    const output = root.AdminUI.statusBanner(current.status.text, current.status.kind);
    output.hidden = !current.status.text;
    const card = node('section', '', { className: 'triage-card' });
    card.setAttribute('aria-labelledby', 'admin-triage-title');
    const head = node('div', '', { className: 'triage-head' });
    const title = node('h2', `待處理佇列（${items.length}）`, { id: 'admin-triage-title' });
    head.append(title);
    const counts = groupCounts(items);
    const summary = Object.entries(counts)
      .map(([kind, count]) => `${kindMeta(kind).label} ${count}`).join('、');
    if (summary) head.append(node('span', summary, { className: 'triage-summary' }));
    card.append(head,
      node('p', '依類別分組摺疊，展開後逐筆前往處理、延後或略過；實際處理在各功能面板完成，完成後會自動離開佇列。',
        { className: 'admin-panel-description' }));
    if (items.length) {
      card.append(renderGroups(items, false));
    } else {
      card.append(root.AdminUI.emptyState({
        message: '佇列已清空。',
        hint: deferred.length ? '延後或略過的項目在下方，可隨時還原。' : ''
      }));
    }
    if (deferred.length) {
      const toggle = actionButton(
        ui.showDeferred ? '收合延後／略過' : `顯示延後／略過（${deferred.length}）`,
        ui.showDeferred ? 'expand_less' : 'expand_more',
        () => { ui.showDeferred = !ui.showDeferred; render(); });
      card.append(toggle);
      if (ui.showDeferred) card.append(renderGroups(deferred, true));
    }
    card.append(output);
    mount.replaceChildren(card);
    mount.hidden = false;
  }

  function renderSkeleton(mount) {
    const card = node('section', '', { className: 'triage-card triage-loading' });
    card.setAttribute('aria-busy', 'true');
    card.setAttribute('aria-label', '待處理佇列載入中');
    const head = node('div', '', { className: 'triage-head' });
    head.append(node('h2', '待處理佇列', { id: 'admin-triage-title' }),
      node('span', '載入中…', { className: 'triage-summary' }));
    card.append(head);
    const rows = node('div', '', { className: 'triage-skeleton' });
    rows.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i += 1) {
      rows.append(node('div', '', { className: 'triage-skeleton-row' }));
    }
    card.append(rows);
    mount.replaceChildren(card);
    mount.hidden = false;
  }

  function renderLoadError(mount, error, retry) {
    const card = node('section', '', { className: 'triage-card' });
    card.setAttribute('aria-labelledby', 'admin-triage-title');
    const head = node('div', '', { className: 'triage-head' });
    head.append(node('h2', '待處理佇列', { id: 'admin-triage-title' }));
    card.append(head,
      root.AdminUI.statusBanner(
        `待處理佇列載入失敗。${root.AdminUI.errorText(error)}`, 'error'));
    const retryButton = actionButton('重新載入', 'refresh', retry, 'primary');
    retryButton.classList.add('triage-retry');
    card.append(retryButton);
    mount.replaceChildren(card);
    mount.hidden = false;
  }

  function updateQueueCount(count, failed) {
    const button = document.getElementById('admin-header-triage-open');
    const badge = document.getElementById('admin-header-triage-count');
    if (!button || !badge) return;
    // Keep the entry available for the explicit empty state; profile approval gates access.
    button.hidden = false;
    badge.textContent = failed ? '!' : String(count || 0);
    badge.hidden = !failed && !(count > 0);
    button.setAttribute('aria-label', failed
      ? '待處理佇列，載入失敗'
      : (count > 0 ? '待處理佇列，' + count + ' 筆待處理' : '待處理佇列，目前沒有待處理項目'));
  }

  async function load(mount, gen) {
    if (!client()) return;
    renderSkeleton(mount);
    let data = null;
    let error = null;
    try {
      ({ data, error } = await client().rpc('triage_list', {}));
    } catch (caught) {
      error = caught;
    }
    if (gen !== generation) return;
    if (error || !data) {
      current = null;
      updateQueueCount(0, true);
      renderLoadError(mount, error || new Error('empty triage_list result'),
        () => load(mount, gen));
      return;
    }
    current = {
      mount,
      data: { items: data.items || [], deferred: data.deferred || [] },
      status: { text: '', kind: 'info' }
    };
    render();
  }

  document.addEventListener('DOMContentLoaded', () => {
    const mount = document.getElementById('admin-triage');
    const popover = document.getElementById('admin-triage-popover');
    const trigger = document.getElementById('admin-header-triage-open');
    if (!mount || !popover || !trigger || !root.AdminUI) return;
    document.addEventListener('staff-profile-ready', event => {
      const profile = event.detail;
      generation += 1;
      const gen = generation;
      const approved = profile?.approval_status === 'approved' && profile.privacy_consent_at;
      if (!approved) {
        current = null;
        mount.hidden = true;
        mount.replaceChildren();
        popover.hidden = true;
        trigger.hidden = true;
        const badge = document.getElementById('admin-header-triage-count');
        if (badge) badge.hidden = true;
        return;
      }
      trigger.hidden = false;
      load(mount, gen);
    });
    client()?.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') {
        generation += 1;
        current = null;
        mount.hidden = true;
        mount.replaceChildren();
        popover.hidden = true;
        trigger.hidden = true;
        const badge = document.getElementById('admin-header-triage-count');
        if (badge) badge.hidden = true;
      }
    });
  });
})(typeof window === 'undefined' ? globalThis : window);
