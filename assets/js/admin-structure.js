(function (root) {
  'use strict';
  // Admin structure phase 1 (Refs #65): merged entries with subtabs.
  // 財務總務 = 現金與付款紀錄/義賣收銀/差異與月結/總務主檔，
  // 志工 = 管理/我的，設定依主題分子分頁。Original panel ids stay as
  // subpanels so module code, permission expressions and deep links
  // keep working; this module only owns subtab selection, legacy
  // id/hash resolution and wrapper visibility. Permission decisions
  // stay in admin.js (it hides subtab buttons); a wrapper entry is
  // hidden exactly when every subtab is hidden.
  const GROUPS = {
    finance: {
      tab: 'admin-tab-finance',
      subs: ['payments', 'pos', 'reconciliation', 'center', 'commerce']
    },
    volunteer: {
      tab: 'admin-tab-volunteer',
      subs: ['volunteers', 'my-volunteer']
    },
    settings: {
      tab: 'admin-tab-settings',
      subs: ['account', 'screening', 'integration', 'payment', 'staff', 'audit']
    }
  };
  // Legacy tab/panel suffix -> merged location.
  const LEGACY = {
    payments: { group: 'finance', sub: 'payments' },
    pos: { group: 'finance', sub: 'pos' },
    reconciliation: { group: 'finance', sub: 'reconciliation' },
    center: { group: 'finance', sub: 'center' },
    commerce: { group: 'finance', sub: 'commerce' },
    volunteers: { group: 'volunteer', sub: 'volunteers' },
    'my-volunteer': { group: 'volunteer', sub: 'my-volunteer' },
    finance: { group: 'finance', sub: null },
    volunteer: { group: 'volunteer', sub: null },
    settings: { group: 'settings', sub: null }
  };
  // Settings card/section ids that old links may point at.
  const SETTINGS_TARGETS = {
    'settings-account-title': 'account',
    'admin-account-title': 'account',
    'settings-screening-title': 'screening',
    'screening-plan-card': 'screening',
    'settings-integration-title': 'integration',
    'external-links-card': 'integration',
    'screening-institutions-card': 'integration',
    'local-bureaus-card': 'integration',
    'settings-payment-title': 'payment',
    'payment-method-settings': 'payment',
    'settings-staff-title': 'staff',
    'staff-management': 'staff',
    'settings-audit-title': 'audit',
    'audit-log': 'audit'
  };

  function resolveLegacyTab(id) {
    if (!id) return null;
    const suffix = String(id).replace(/^admin-(tab|panel)-/, '');
    const hit = LEGACY[suffix];
    if (!hit) return null;
    return { group: hit.group, sub: hit.sub, tab: GROUPS[hit.group].tab };
  }

  // Hash forms kept working: #cash-ledger, #admin-panel-pos,
  // #admin-tab-center, #pos, #finance/pos, #volunteer/my-volunteer,
  // #settings/payment, plus settings card ids. Unknown hashes (skip
  // link, in-page anchors, auth recovery params) resolve to null so
  // they never hijack navigation.
  function resolveHash(hash) {
    if (!hash) return null;
    let raw = String(hash).replace(/^#/, '');
    try { raw = decodeURIComponent(raw); } catch { /* keep raw */ }
    if (!raw || raw.includes('=')) return null;
    if (raw === 'cash-ledger') {
      return { group: 'finance', sub: 'payments', tab: GROUPS.finance.tab, target: 'cash-ledger' };
    }
    if (SETTINGS_TARGETS[raw]) {
      return { group: 'settings', sub: SETTINGS_TARGETS[raw], tab: GROUPS.settings.tab, target: raw };
    }
    const parts = raw.split('/').filter(Boolean);
    if (parts.length === 2 && GROUPS[parts[0]] && GROUPS[parts[0]].subs.includes(parts[1])) {
      return { group: parts[0], sub: parts[1], tab: GROUPS[parts[0]].tab, target: null };
    }
    if (parts.length === 1) {
      const hit = resolveLegacyTab(parts[0]);
      if (hit) return { ...hit, target: null };
      // Bare settings sub names: #account, #staff, ...
      if (GROUPS.settings.subs.includes(parts[0])) {
        return { group: 'settings', sub: parts[0], tab: GROUPS.settings.tab, target: null };
      }
    }
    return null;
  }

  const doc = () => root.document;
  const subtabButton = (group, sub) =>
    doc()?.getElementById(`admin-subtab-${group === 'settings' ? `settings-${sub}` : sub}`);
  const subButtons = group => GROUPS[group].subs
    .map(sub => subtabButton(group, sub)).filter(Boolean);
  const visibleSubs = group => subButtons(group).filter(button => !button.hidden && !button.disabled);

  function selectSubtab(group, sub, options = {}) {
    if (!GROUPS[group]) return false;
    const button = subtabButton(group, sub);
    if (!button || button.hidden || button.disabled) return false;
    subButtons(group).forEach(item => {
      const selected = item === button;
      item.setAttribute('aria-selected', String(selected));
      item.tabIndex = selected ? 0 : -1;
      const panel = doc().getElementById(item.getAttribute('aria-controls'));
      if (panel) panel.hidden = !selected;
    });
    if (options.focus) button.focus();
    doc().dispatchEvent(new root.CustomEvent('admin-subtab-selected', {
      detail: { group, sub }
    }));
    doc().dispatchEvent(new root.CustomEvent('admin-panel-open', {
      detail: { panelId: button.getAttribute('aria-controls'), group, sub }
    }));
    return true;
  }

  function selectedSub(group) {
    const button = subButtons(group)
      .find(item => item.getAttribute('aria-selected') === 'true' && !item.hidden);
    return button ? button.getAttribute('data-subtab') : null;
  }

  // Keep a visible selection: if the selected subtab lost permission,
  // fall back to the first visible one (never show a hidden panel).
  function ensureVisibleSelection(group) {
    const visible = visibleSubs(group);
    if (!visible.length) return null;
    const current = selectedSub(group);
    if (current && visible.some(b => b.getAttribute('data-subtab') === current)) {
      // Re-apply so panel hidden state matches even after re-login.
      selectSubtab(group, current);
      return current;
    }
    const first = visible[0].getAttribute('data-subtab');
    selectSubtab(group, first);
    return first;
  }

  // Wrapper entry hidden iff every subtab is hidden. Settings keeps
  // its own tab rule in admin.js; only finance/volunteer derive here.
  function syncGroupVisibility() {
    for (const group of ['finance', 'volunteer']) {
      const tab = doc()?.getElementById(GROUPS[group].tab);
      if (tab) tab.hidden = visibleSubs(group).length === 0;
      ensureVisibleSelection(group);
    }
    syncSettingsSubtabs();
  }

  // Settings subtab shows only when its group has visible content
  // (same rule the CSS :has() group hiding already used), so people
  // never tap into an empty 主題. Account/screening are always there.
  function syncSettingsSubtabs() {
    if (!doc()?.getElementById('admin-panel-settings')) return;
    for (const sub of GROUPS.settings.subs) {
      const button = subtabButton('settings', sub);
      const panel = doc().getElementById(`settings-group-${sub}`);
      if (!button || !panel) continue;
      const hasContent = [...panel.querySelectorAll(':scope > .admin-panel')]
        .some(card => !card.hidden);
      button.hidden = !hasContent;
    }
    ensureVisibleSelection('settings');
  }

  // Open a merged location through the real tab button so admin.js
  // selection/permission logic stays authoritative. Returns false
  // when the entry or subtab is not permitted (hidden).
  function openLocation(location) {
    if (!location) return false;
    const tab = doc()?.getElementById(location.tab);
    if (!tab || tab.hidden || tab.disabled) return false;
    if (location.sub) {
      const button = subtabButton(location.group, location.sub);
      if (!button || button.hidden || button.disabled) return false;
    }
    tab.click();
    if (location.sub) selectSubtab(location.group, location.sub);
    else ensureVisibleSelection(location.group);
    if (location.target) {
      const target = doc().getElementById(location.target);
      if (target) {
        if (target.tagName === 'DETAILS') target.open = true;
        target.scrollIntoView?.({ block: 'start' });
      }
    }
    return true;
  }

  const openLegacyTab = id => openLocation(resolveLegacyTab(id));
  const openHash = hash => openLocation(resolveHash(hash));

  function init() {
    const document = doc();
    if (!document?.querySelectorAll) return;
    document.querySelectorAll('.admin-subtab').forEach(button => {
      const group = button.getAttribute('data-subtab-group');
      const sub = button.getAttribute('data-subtab');
      button.addEventListener('click', () => selectSubtab(group, sub));
      button.addEventListener('keydown', event => {
        const available = visibleSubs(group);
        const index = available.indexOf(button);
        let next;
        if (event.key === 'ArrowRight') next = available[(index + 1) % available.length];
        else if (event.key === 'ArrowLeft') {
          next = available[(index - 1 + available.length) % available.length];
        } else if (event.key === 'Home') next = available[0];
        else if (event.key === 'End') next = available[available.length - 1];
        else return;
        event.preventDefault();
        if (next) selectSubtab(group, next.getAttribute('data-subtab'), { focus: true });
      });
    });
    // Settings cards unhide after permission checks in several
    // modules; mirror that into subtab visibility without polling.
    const settingsPanel = document.getElementById('admin-panel-settings');
    if (settingsPanel && typeof root.MutationObserver === 'function') {
      const observer = new root.MutationObserver(() => syncSettingsSubtabs());
      settingsPanel.querySelectorAll('.settings-group > .admin-panel').forEach(card =>
        observer.observe(card, { attributes: true, attributeFilter: ['hidden'] }));
    }
    syncSettingsSubtabs();
  }

  root.AdminStructure = {
    GROUPS, resolveLegacyTab, resolveHash, selectSubtab, selectedSub,
    ensureVisibleSelection, syncGroupVisibility, syncSettingsSubtabs,
    openLocation, openLegacyTab, openHash, init
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.AdminStructure;
  }
  init();
})(typeof window !== 'undefined' ? window : globalThis);
