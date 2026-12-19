(function (root) {
  'use strict';
  // Saved views (issue #85, Shopify / CiviCRM SearchKit pattern): named
  // filter states per panel scope, kept on this device only and keyed
  // by staff user id so a shared computer never shows another person's
  // views. States are flat primitives only (select values, toggles,
  // keywords); anything nested or oversized is dropped on save and on
  // load, so a tampered localStorage entry cannot smuggle objects into
  // a panel. Panels own getState/applyState; this module owns storage
  // and the chip bar UI.

  const KEY_PREFIX = 'admin-saved-views-v1:';
  const MAX_VIEWS = 20;
  const MAX_NAME = 30;
  const MAX_VALUE = 120;
  const KEY_PATTERN = /^[a-z][a-z0-9_-]{0,40}$/i;

  const storageKey = userId => `${KEY_PREFIX}${userId || 'anonymous'}`;

  function sanitizeState(state) {
    const clean = {};
    if (!state || typeof state !== 'object' || Array.isArray(state)) return clean;
    for (const [key, value] of Object.entries(state)) {
      if (!KEY_PATTERN.test(key)) continue;
      if (typeof value === 'boolean' || typeof value === 'number') {
        if (typeof value === 'number' && !Number.isFinite(value)) continue;
        clean[key] = value;
      } else if (typeof value === 'string') {
        clean[key] = value.slice(0, MAX_VALUE);
      }
    }
    return clean;
  }

  const sanitizeName = name =>
    String(name || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

  function sanitizeViews(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const views = [];
    for (const entry of raw) {
      const name = sanitizeName(entry?.name);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      views.push({ name, state: sanitizeState(entry.state) });
      if (views.length >= MAX_VIEWS) break;
    }
    return views;
  }

  const statesEqual = (a, b) => {
    const left = sanitizeState(a);
    const right = sanitizeState(b);
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length
      && keys.every(key => left[key] === right[key]);
  };

  // storage is injected (localStorage in the browser, a Map-backed fake
  // in tests). Every read re-sanitizes; every write is whole-document.
  function createStore(storage, userId) {
    const readAll = () => {
      try {
        const parsed = JSON.parse(storage.getItem(storageKey(userId)) || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const all = {};
        for (const [scope, views] of Object.entries(parsed)) {
          if (KEY_PATTERN.test(scope)) all[scope] = sanitizeViews(views);
        }
        return all;
      } catch {
        return {};
      }
    };
    const writeAll = all => {
      try {
        storage.setItem(storageKey(userId), JSON.stringify(all));
        return true;
      } catch {
        return false; // quota / private mode: views simply do not persist
      }
    };
    return {
      list: scope => readAll()[scope] || [],
      // Same name overwrites in place (update the view), new names are
      // capped so one scope cannot grow without bound.
      save(scope, name, state) {
        const cleanName = sanitizeName(name);
        if (!cleanName || !KEY_PATTERN.test(scope)) return { error: '名稱不可空白。' };
        const all = readAll();
        const views = all[scope] || [];
        const existing = views.find(view => view.name === cleanName);
        if (existing) existing.state = sanitizeState(state);
        else if (views.length >= MAX_VIEWS) {
          return { error: `這個清單最多儲存 ${MAX_VIEWS} 個檢視，請先刪除不用的。` };
        } else views.push({ name: cleanName, state: sanitizeState(state) });
        all[scope] = views;
        return writeAll(all) ? { ok: true, updated: Boolean(existing) }
          : { error: '這台裝置無法儲存檢視（瀏覽器儲存空間不可用）。' };
      },
      remove(scope, name) {
        const all = readAll();
        all[scope] = (all[scope] || []).filter(view => view.name !== sanitizeName(name));
        return writeAll(all);
      }
    };
  }

  const api = {
    KEY_PREFIX, MAX_VIEWS, MAX_NAME,
    storageKey, sanitizeState, sanitizeName, sanitizeViews, statesEqual, createStore
  };
  root.AdminSavedViews = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;

  const node = (tag, text, props) =>
    Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, {
    className: 'material-icons notranslate', translate: false, ariaHidden: 'true'
  });

  // Chip bar: [檢視 chips…] [儲存目前篩選]. getState() reads the
  // panel's current filters, applyState(state) restores them. The bar
  // re-renders on refresh() (call after filter changes to move the
  // active highlight) and after its own save/delete.
  function bar({ scope, userId, getState, applyState, label = '儲存的檢視' }) {
    const store = createStore(root.localStorage, userId);
    const wrap = node('div', '', { className: 'saved-views', role: 'group', ariaLabel: label });
    const status = node('span', '', { className: 'saved-views-status', role: 'status' });

    function render() {
      const views = store.list(scope);
      const current = getState();
      const chips = views.map(view => {
        const chip = node('span', '', {
          className: `saved-view-chip${statesEqual(view.state, current) ? ' is-active' : ''}`
        });
        const apply = node('button', view.name, {
          type: 'button', className: 'saved-view-apply',
          ariaLabel: `套用檢視「${view.name}」`,
          ariaPressed: String(statesEqual(view.state, current))
        });
        apply.addEventListener('click', () => { applyState({ ...view.state }); render(); });
        const remove = node('button', '', {
          type: 'button', className: 'saved-view-remove',
          ariaLabel: `刪除檢視「${view.name}」`, title: `刪除檢視「${view.name}」`
        });
        remove.append(icon('close'));
        remove.addEventListener('click', async () => {
          const confirmed = root.AdminUI
            ? await root.AdminUI.confirmDialog({
              title: '刪除檢視', message: `確定刪除檢視「${view.name}」？篩選條件本身不受影響。`,
              confirmLabel: '確定刪除'
            })
            : true;
          if (!confirmed) return;
          store.remove(scope, view.name);
          status.textContent = `已刪除檢視「${view.name}」。`;
          render();
        });
        chip.append(apply, remove);
        return chip;
      });
      const save = node('button', '', { type: 'button', className: 'saved-view-save' });
      save.append(icon('bookmark_add'), node('span', '儲存目前篩選'));
      save.addEventListener('click', async () => {
        if (!root.AdminUI) return;
        const result = await root.AdminUI.confirmDialog({
          title: '儲存檢視',
          message: '把目前的篩選條件存成命名檢視，只存在這台裝置、你的帳號下。同名檢視會被更新。',
          confirmLabel: '儲存',
          inputLabel: '檢視名稱',
          inputPlaceholder: '例如：本月未對帳'
        });
        if (!result) return;
        const saved = store.save(scope, result.input, getState());
        status.textContent = saved.error
          || (saved.updated ? '已更新同名檢視。' : '已儲存檢視。');
        render();
      });
      wrap.replaceChildren(
        node('span', label, { className: 'saved-views-label' }),
        ...chips, save, status
      );
    }
    render();
    return { element: wrap, refresh: render };
  }
  api.bar = bar;

  // 新聞與活動檢視: type filter + workspace (行事曆/內容管理) live in
  // the DOM, so this attaches without touching admin-content.js. The
  // bar only exists while a permitted profile is signed in; identity
  // changes rebuild it so views never cross accounts.
  document.addEventListener('DOMContentLoaded', () => {
    const toolbar = document.querySelector('#site-content-management .site-content-toolbar');
    const filterSelect = document.getElementById('site-content-filter');
    if (!toolbar || !filterSelect) return;
    let current = null;
    const getState = () => ({
      type: filterSelect.value,
      view: document.querySelector('[data-content-view][aria-pressed="true"]')
        ?.dataset.contentView || 'calendar'
    });
    const applyState = state => {
      const type = ['all', 'news', 'event'].includes(state.type) ? state.type : 'all';
      document.querySelector(`[data-content-filter="${type}"]`)?.click();
      const view = state.view === 'records' ? 'records' : 'calendar';
      document.querySelector(`[data-content-view="${view}"]`)?.click();
    };
    const reset = profile => {
      current?.element.remove();
      current = null;
      const allowed = profile?.approval_status === 'approved' && profile.privacy_consent_at
        && root.StaffAccess?.canAccess(profile, 'site_content.manage');
      if (!allowed) return;
      current = bar({
        scope: 'content', userId: profile.user_id, getState, applyState,
        label: '新聞活動檢視'
      });
      toolbar.after(current.element);
    };
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    filterSelect.addEventListener('change', () => current?.refresh());
    document.querySelectorAll('[data-content-view]').forEach(button =>
      button.addEventListener('click', () =>
        // admin-content updates aria-pressed in its own handler;
        // read it after both handlers ran.
        requestAnimationFrame(() => current?.refresh())));
    let identity;
    root.questionnaireSupabase?.auth.onAuthStateChange((event, session) => {
      const next = session?.user?.id || null;
      if (event === 'SIGNED_OUT' || (identity !== undefined && next !== identity)) reset(null);
      identity = next;
    });
  });
})(typeof window !== 'undefined' ? window : globalThis);
