(function (root) {
  'use strict';
  // Batch operations (issue #85): one selection + action-bar pattern
  // shared by the master lists, 新聞與活動, 表單收件匣 and 志工待審.
  // Hosts render their own rows and drop in batch.checkbox(id, label);
  // this module owns the selection set, the sticky action bar, the
  // confirm dialog (with an optional select, e.g. 批次改類別) and
  // running the action. Writes go through the hosts' existing update
  // paths, so RLS and the audit_log triggers (#84) apply per row
  // exactly as single-row edits do. No action runs without a confirm
  // that names the count; export-style actions may opt out.

  // Pure helpers (unit-tested): selection is a Set of string ids.
  const toggleId = (selected, id, checked) => {
    const next = new Set(selected);
    if (checked) next.add(String(id));
    else next.delete(String(id));
    return next;
  };
  // Keep only ids still present (filter changed, rows reloaded).
  const pruneSelection = (selected, presentIds) => {
    const present = new Set([...presentIds].map(String));
    return new Set([...selected].filter(id => present.has(id)));
  };
  const confirmMessage = (actionLabel, count, sampleLabels = []) => {
    const sample = sampleLabels.filter(Boolean).slice(0, 3).join('、');
    const more = count > 3 ? `等共 ${count} 筆` : `共 ${count} 筆`;
    return sample
      ? `確定要${actionLabel}「${sample}」${more}嗎？`
      : `確定要${actionLabel}選取的 ${count} 筆嗎？`;
  };

  const api = { toggleId, pruneSelection, confirmMessage };
  root.AdminBatch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;

  const node = (tag, text, props) =>
    Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, {
    className: 'material-icons notranslate', translate: false, ariaHidden: 'true'
  });

  // Confirm dialog with an optional select field. Resolves null on
  // cancel, { value } on confirm (value = select value or '').
  function confirmBatch({ title, message, confirmLabel, selectLabel, options }) {
    return new Promise(resolve => {
      const dialog = node('dialog', '', { className: 'batch-confirm-dialog' });
      dialog.setAttribute('aria-label', title);
      const form = node('form', '', { className: 'batch-confirm-form' });
      form.append(node('h3', title), node('p', message, { className: 'admin-muted' }));
      let select = null;
      if (options?.length) {
        const label = node('label', '', { className: 'batch-confirm-field' });
        label.append(node('span', selectLabel || '選擇'));
        select = node('select', '', { ariaLabel: selectLabel || '選擇' });
        options.forEach(([value, text]) => select.append(node('option', text, { value })));
        label.append(select);
        form.append(label);
      }
      const actions = node('div', '', { className: 'batch-confirm-actions' });
      const cancel = node('button', '取消', { type: 'button', className: 'admin-button secondary' });
      const confirm = node('button', confirmLabel, { type: 'submit', className: 'admin-button' });
      actions.append(cancel, confirm);
      form.append(actions);
      dialog.append(form);
      document.body.append(dialog);
      let done = false;
      const finish = value => {
        if (done) return;
        done = true;
        dialog.close();
        dialog.remove();
        resolve(value);
      };
      cancel.addEventListener('click', () => finish(null));
      dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
      form.addEventListener('submit', event => {
        event.preventDefault();
        finish({ value: select ? select.value : '' });
      });
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      (select || confirm).focus();
    });
  }
  api.confirmBatch = confirmBatch;

  // Run an action over items one by one (RPC-per-row hosts such as
  // volunteer approvals), reporting how many failed instead of
  // stopping at the first error or pretending all succeeded.
  async function runEach(items, task) {
    let failed = 0;
    for (const item of items) {
      try {
        const result = await task(item);
        if (result?.error) failed++;
      } catch {
        failed++;
      }
    }
    return { done: items.length - failed, failed };
  }
  api.runEach = runEach;

  // actions: [{ key, label, icon, danger?, confirm?: false,
  //   options?: [[value, text]], selectLabel?,
  //   run(ids, value) -> Promise<{error?}|void> }]
  // onDone(action) fires after a successful run (hosts reload).
  // onError(error, action) surfaces failures; default is the bar status.
  function create({ label = '批次操作', actions = [], labelOf = () => '', onDone, onError } = {}) {
    let selected = new Set();
    const bar = node('div', '', {
      className: 'batch-bar', role: 'region', ariaLabel: label, hidden: true
    });
    const count = node('span', '', { className: 'batch-count', role: 'status' });
    const status = node('span', '', { className: 'batch-status', role: 'status' });
    const buttons = actions.map(action => {
      const button = node('button', '', {
        type: 'button',
        className: `admin-button secondary batch-action${action.danger ? ' is-danger' : ''}`
      });
      if (action.icon) button.append(icon(action.icon));
      button.append(node('span', action.label));
      button.addEventListener('click', () => runAction(action));
      return button;
    });
    const clearButton = node('button', '取消選取', {
      type: 'button', className: 'admin-button secondary batch-clear'
    });
    clearButton.addEventListener('click', () => {
      selected = new Set();
      syncCheckboxes();
      refresh();
    });
    bar.append(count, ...buttons, clearButton, status);

    const checkboxes = new Map();
    function syncCheckboxes() {
      checkboxes.forEach((box, id) => { box.checked = selected.has(id); });
    }
    function refresh() {
      count.textContent = selected.size ? `已選 ${selected.size} 筆` : '';
      bar.hidden = selected.size === 0;
    }
    function checkbox(id, rowLabel) {
      const key = String(id);
      const wrap = node('label', '', { className: 'batch-check' });
      const box = node('input', '', {
        type: 'checkbox', checked: selected.has(key),
        ariaLabel: `選取${rowLabel || '這一筆'}做批次操作`
      });
      box.addEventListener('change', () => {
        selected = toggleId(selected, key, box.checked);
        status.textContent = '';
        refresh();
      });
      checkboxes.set(key, box);
      wrap.append(box);
      return wrap;
    }
    // Hosts call after re-rendering rows: drop selections for rows
    // that are no longer present, forget stale checkbox nodes.
    function prune(presentIds) {
      selected = pruneSelection(selected, presentIds);
      const present = new Set([...presentIds].map(String));
      [...checkboxes.keys()].forEach(id => {
        if (!present.has(id)) checkboxes.delete(id);
      });
      syncCheckboxes();
      refresh();
    }
    function selectAll(ids) {
      selected = new Set([...ids].map(String));
      syncCheckboxes();
      refresh();
    }
    async function runAction(action) {
      const ids = [...selected];
      if (!ids.length) return;
      let value = '';
      if (action.confirm !== false) {
        const confirmed = await confirmBatch({
          title: action.label,
          message: confirmMessage(action.label, ids.length, ids.map(labelOf)),
          confirmLabel: `確定${action.label}`,
          selectLabel: action.selectLabel,
          options: action.options
        });
        if (!confirmed) return;
        value = confirmed.value;
      }
      buttons.forEach(button => { button.disabled = true; });
      status.textContent = '處理中…';
      try {
        const result = await action.run(ids, value);
        if (result?.error) throw result.error;
        if (!action.keepSelection) {
          selected = new Set();
          syncCheckboxes();
        }
        status.textContent = '';
        refresh();
        if (action.reload !== false) onDone?.(action);
      } catch (error) {
        status.textContent = root.AdminUI
          ? root.AdminUI.errorText(error) : '操作未成功，請稍後再試。';
        onError?.(error, action);
      } finally {
        buttons.forEach(button => { button.disabled = false; });
      }
    }
    refresh();
    return {
      element: bar, checkbox, prune, selectAll, refresh,
      selectedIds: () => [...selected],
      clear: () => { selected = new Set(); syncCheckboxes(); refresh(); }
    };
  }
  api.create = create;
})(typeof window !== 'undefined' ? window : globalThis);
