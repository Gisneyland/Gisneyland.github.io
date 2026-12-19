(function (root) {
  'use strict';
  // Triage 處理佇列 (issue #87), borrowed from Linear inbox/triage:
  // form inbox, volunteer pending, reconciliation exceptions, staff
  // approvals and deletion requests in one queue. Each item can be
  // opened in its owning panel （接受）, snoozed or dismissed; handling
  // itself stays in the source panel so statuses never diverge.
  // Labels come from triage_list(), which never returns form answers,
  // phone numbers or emails. Pure helpers are unit-tested.

  const KINDS = {
    form_new: { label: '表單新收件', icon: 'inbox', tab: 'admin-tab-forms' },
    volunteer_pending: { label: '志工待審', icon: 'volunteer_activism', tab: 'admin-tab-volunteer' },
    reconciliation_open: { label: '差異待處理', icon: 'rule', tab: 'admin-tab-reconciliation', target: 'reconciliation-items' },
    staff_pending: { label: '帳號待核准', icon: 'person_add', tab: 'admin-tab-settings' },
    deletion_pending: { label: '待簽核刪除', icon: 'delete_outline', tab: 'admin-tab-settings' }
  };
  const SNOOZE_OPTIONS = [1, 7];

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

  const api = { KINDS, SNOOZE_OPTIONS, kindMeta, deferredLabel, groupCounts };
  root.AdminTriage = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  const node = (tag, text, props) =>
    Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const client = () => root.questionnaireSupabase;
  let generation = 0;
  let showDeferred = false;

  function actionButton(label, icon, onClick, variant) {
    const button = root.AdminUI.Button({ label, variant: variant || 'secondary', onClick });
    button.classList.add('triage-action');
    if (icon) button.prepend(root.AdminUI.materialIcon(icon));
    return button;
  }

  async function setState(item, state, days, output, reload) {
    root.AdminUI.setStatus(output, '處理中…');
    const { error } = await client().rpc('triage_set_state', {
      p_kind: item.kind, p_key: item.key, p_state: state,
      p_snooze_days: days || null
    });
    if (error) {
      root.AdminUI.setStatus(output, root.AdminUI.errorText(error), 'error');
      return;
    }
    reload();
  }

  function renderItem(item, output, reload, deferred) {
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
    if (deferred) {
      actions.append(actionButton('還原到佇列', 'undo',
        () => setState(item, 'open', null, output, reload)));
    } else {
      SNOOZE_OPTIONS.forEach(days => {
        actions.append(actionButton(days === 1 ? '延後 1 天' : '延後 1 週', 'snooze',
          () => setState(item, 'snoozed', days, output, reload)));
      });
      actions.append(actionButton('略過', 'visibility_off',
        () => setState(item, 'dismissed', null, output, reload)));
    }
    row.append(head, actions);
    return row;
  }

  function render(mount, data, reload) {
    const items = data.items || [];
    const deferred = data.deferred || [];
    if (!items.length && !deferred.length) {
      mount.hidden = true;
      mount.replaceChildren();
      return;
    }
    const output = root.AdminUI.statusBanner('');
    output.hidden = true;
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
      node('p', '逐筆前往處理、延後或略過；實際處理在各功能面板完成，完成後會自動離開佇列。',
        { className: 'admin-panel-description' }));
    if (items.length) {
      const list = node('ul', '', { className: 'triage-list' });
      list.append(...items.map(item => renderItem(item, output, reload, false)));
      card.append(list);
    } else {
      card.append(root.AdminUI.emptyState({
        message: '佇列已清空。',
        hint: deferred.length ? '延後或略過的項目在下方，可隨時還原。' : ''
      }));
    }
    if (deferred.length) {
      const toggle = actionButton(
        showDeferred ? '收合延後／略過' : `顯示延後／略過（${deferred.length}）`,
        showDeferred ? 'expand_less' : 'expand_more',
        () => { showDeferred = !showDeferred; render(mount, data, reload); });
      card.append(toggle);
      if (showDeferred) {
        const list = node('ul', '', { className: 'triage-list triage-deferred' });
        list.append(...deferred.map(item => renderItem(item, output, reload, true)));
        card.append(list);
      }
    }
    card.append(output);
    mount.replaceChildren(card);
    mount.hidden = false;
  }

  async function load(mount, gen) {
    if (!client()) return;
    const { data, error } = await client().rpc('triage_list', {});
    if (gen !== generation) return;
    if (error || !data) { mount.hidden = true; mount.replaceChildren(); return; }
    render(mount, data, () => load(mount, gen));
  }

  document.addEventListener('DOMContentLoaded', () => {
    const todos = document.getElementById('admin-todos');
    if (!todos || !root.AdminUI) return;
    const mount = node('section', '', { id: 'admin-triage', hidden: true });
    mount.setAttribute('aria-label', '待處理佇列');
    todos.after(mount);
    document.addEventListener('staff-profile-ready', event => {
      const profile = event.detail;
      generation += 1;
      const gen = generation;
      const approved = profile?.approval_status === 'approved' && profile.privacy_consent_at;
      if (!approved) { mount.hidden = true; mount.replaceChildren(); return; }
      load(mount, gen);
    });
    client()?.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') {
        generation += 1;
        mount.hidden = true;
        mount.replaceChildren();
      }
    });
  });
})(typeof window === 'undefined' ? globalThis : window);
