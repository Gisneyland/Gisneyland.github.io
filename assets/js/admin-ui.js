(function (global) {
  'use strict';
  // Shared admin UI helpers (issue #65). New modules should use AdminUI
  // instead of writing their own element/button/error helpers.
  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function button(text, type = 'button', className = 'admin-button secondary') {
    const node = el('button', text, className);
    node.type = type;
    return node;
  }
  // Options-object button: AdminUI.Button({ label, variant, onClick }).
  function Button({ label, variant = 'secondary', type = 'button', onClick, className } = {}) {
    const node = button(label, type,
      className || (variant === 'primary' ? 'admin-button' : `admin-button ${variant}`));
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }
  function card(className) {
    return el('section', '', className ? `admin-panel ${className}` : 'admin-panel');
  }
  function definitionList(pairs, className) {
    const dl = el('dl', '', className ? `admin-defs ${className}` : 'admin-defs');
    for (const [label, value] of pairs) {
      if (value === null || value === undefined || value === '') continue;
      dl.append(el('dt', label), el('dd', String(value)));
    }
    return dl;
  }
  // Mobile card tables (structure phase 3): stamp each cell with its
  // column label so admin-tables.css can render label/value cards at
  // <=640px (same language as definitionList). Falsy labels (action
  // cells) stay unlabeled and span the card width. Desktop ignores
  // data-label, so table rendering is unchanged.
  function labelCells(row, labels) {
    Array.from(row.children).forEach((cell, index) => {
      if (labels[index]) cell.dataset.label = labels[index];
    });
    return row;
  }
  // Shared help ("i") component; AdminInfoTip loads after this file.
  function help(text, label) {
    if (global.AdminInfoTip) return global.AdminInfoTip.create(text, label);
    const fallback = el('span', text, 'admin-help-fallback');
    if (label) fallback.setAttribute('aria-label', label);
    return fallback;
  }
  function closeHelp() {
    global.AdminInfoTip?.closeAll();
  }

  // Single source for backend error wording; callers pass domain
  // overrides (code -> message) for cases the shared map cannot know.
  const ERROR_MESSAGES = {
    '42501': '沒有權限執行此操作。',
    '23505': '資料重複或狀態已改變，請重新整理後再確認。',
    P0002: '項目已不存在，請重新整理。',
    '22023': '輸入或狀態不符，請重新整理後核對。'
  };
  function errorText(error, overrides) {
    // Month lock (issue #87) raises 42501 with a marker message; it is
    // not a permission problem, so explain the correction path instead.
    if (String(error?.message || '').includes('FINANCE_MONTH_LOCKED')) {
      return '該月份已月結鎖定，紀錄不可直接修改；請到「差異與月結」記錄沖銷／更正，或請管理員解鎖。';
    }
    const map = overrides ? { ...ERROR_MESSAGES, ...overrides } : ERROR_MESSAGES;
    if (error?.code && map[error.code]) return map[error.code];
    // Unknown errors stay plain-language; keep only the code for support.
    return error?.code ? `操作未成功，請稍後再試。（代碼 ${error.code}）` : '操作未成功，請稍後再試。';
  }

  // Uniform panel heading: title matches the nav label, plus one
  // sentence saying what the panel is for (issue #65 phase 2).
  function panelHeader({ title, description, id, actions } = {}) {
    const header = el('div', '', 'admin-panel-header');
    const text = el('div', '', 'admin-panel-header-text');
    const heading = el('h2', title);
    if (id) heading.id = id;
    text.append(heading);
    if (description) text.append(el('p', description, 'admin-panel-description'));
    header.append(text);
    if (actions?.length) {
      const row = el('div', '', 'admin-panel-header-actions');
      row.append(...actions);
      header.append(row);
    }
    return header;
  }

  // Uniform empty state: what is empty plus the next step as a CTA
  // instead of a dead-end sentence.
  function emptyState({ message, hint, actionLabel, onAction, secondaryLabel, onSecondary } = {}) {
    const box = el('div', '', 'admin-empty-state');
    box.append(el('p', message, 'admin-empty-state-message'));
    if (hint) box.append(el('p', hint, 'admin-empty-state-hint'));
    const actions = [];
    if (actionLabel) actions.push(Button({ label: actionLabel, variant: 'primary', onClick: onAction }));
    if (secondaryLabel) actions.push(Button({ label: secondaryLabel, onClick: onSecondary }));
    if (actions.length) {
      const row = el('div', '', 'admin-empty-state-actions');
      row.append(...actions);
      box.append(row);
    }
    return box;
  }

  // Numbered next-step hint for multi-step flows (issue #65 phase 3):
  // plain text, no state, so every panel can drop it above its form.
  function stepGuide(steps, label = '操作步驟') {
    const list = el('ol', '', 'admin-step-guide');
    list.setAttribute?.('aria-label', label);
    steps.forEach(step => list.append(el('li', step)));
    return list;
  }

  function statusBanner(text, kind = 'info') {
    const node = el('p', text, `admin-status-banner is-${kind}`);
    node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    return node;
  }
  function setStatus(node, text, kind = 'info') {
    node.textContent = text;
    node.className = `admin-status-banner is-${kind}`;
    node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    node.hidden = !text;
  }

  // In-page confirm dialog replacing window.prompt for flows that need
  // a reason: chips fill the reason in one tap, free text stays
  // editable. Resolves null on cancel, { reason } on confirm.
  function confirmDialog({ title, message, confirmLabel = '確認', cancelLabel = '取消',
    requireReason = false, reasonLabel = '說明', chips = [],
    inputLabel = '', inputValue = '', inputPlaceholder = '' } = {}) {
    return new Promise(resolve => {
      const dialog = el('dialog', '', 'admin-confirm-dialog');
      dialog.setAttribute('aria-label', title || confirmLabel);
      const form = el('form', '', 'admin-confirm-form');
      if (title) form.append(el('h3', title));
      if (message) form.append(el('p', message, 'admin-muted'));
      let reason = null;
      let input = null;
      if (inputLabel) {
        const label = el('label', inputLabel);
        input = el('input', '', 'admin-confirm-input');
        input.type = 'text';
        input.value = inputValue;
        input.placeholder = inputPlaceholder;
        label.append(input);
        form.append(label);
      }
      if (requireReason) {
        const label = el('label', reasonLabel);
        reason = el('textarea', '', 'admin-confirm-reason');
        reason.rows = 3;
        reason.required = true;
        label.append(reason);
        form.append(label);
        if (chips.length) {
          const row = el('div', '', 'admin-confirm-chips');
          chips.forEach(chip => {
            const pick = Button({ label: chip, onClick: () => { reason.value = chip; reason.focus(); } });
            pick.className = 'admin-button secondary admin-confirm-chip';
            row.append(pick);
          });
          form.append(row);
        }
      }
      const actions = el('div', '', 'admin-confirm-actions');
      const cancel = Button({ label: cancelLabel, onClick: () => finish(null) });
      const confirm = Button({ label: confirmLabel, variant: 'primary', type: 'submit' });
      actions.append(cancel, confirm);
      form.append(actions);
      dialog.append(form);
      document.body.append(dialog);
      let done = false;
      function finish(value) {
        if (done) return;
        done = true;
        dialog.close();
        dialog.remove();
        resolve(value);
      }
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (requireReason && !reason.value.trim()) { reason.focus(); return; }
        finish({ reason: reason ? reason.value.trim() : '', input: input ? input.value : '' });
      });
      dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
      dialog.showModal();
      (input || reason || confirm).focus();
    });
  }

  // Edit drawer (Filament slide-over pattern): master-data editing
  // without leaving the list. Full-screen sheet on mobile, right-side
  // drawer on desktop (admin-dialog.css). Fields share definitions
  // with the add forms: { key, label, type, options, groups, value,
  // max, required, hint }. onSubmit(values) resolves { error } to
  // keep the drawer open with the message, anything else closes it.
  // Closing with unsaved changes asks before discarding.
  function editDrawer({ title, note, fields = [], submitLabel = '儲存', onSubmit } = {}) {
    const dialog = el('dialog', '', 'admin-edit-drawer');
    dialog.setAttribute('aria-label', title || submitLabel);
    const form = el('form', '', 'admin-edit-drawer-form');
    form.noValidate = true;
    const head = el('div', '', 'admin-edit-drawer-head');
    head.append(el('h3', title || '編輯'));
    const close = Button({ label: '✕', className: 'admin-button secondary admin-edit-drawer-close', onClick: () => attemptClose() });
    close.setAttribute('aria-label', '關閉');
    head.append(close);
    form.append(head);
    if (note) form.append(el('p', note, 'admin-muted'));
    const inputs = new Map();
    fields.forEach(field => {
      const label = el('label', field.label, 'admin-edit-field');
      let input;
      if (field.options || field.groups) {
        input = el('select');
        (field.options || []).forEach(([value, text]) => {
          const option = el('option', text); option.value = value; input.append(option);
        });
        (field.groups || []).forEach(group => {
          const optgroup = document.createElement('optgroup');
          optgroup.label = group.label;
          group.options.forEach(([value, text]) => {
            const option = el('option', text); option.value = value; optgroup.append(option);
          });
          input.append(optgroup);
        });
      } else {
        input = el('input');
        input.type = field.type || 'text';
        if (field.max) input.maxLength = field.max;
        if (field.type === 'number') { input.min = '0'; input.inputMode = 'numeric'; }
      }
      input.value = field.value ?? '';
      input.setAttribute('aria-label', field.label);
      inputs.set(field.key, input);
      label.append(input);
      if (field.hint) label.append(el('small', field.hint, 'admin-muted'));
      form.append(label);
    });
    const errorLine = el('p', '', 'admin-status-banner is-error');
    errorLine.setAttribute('role', 'alert');
    errorLine.hidden = true;
    const discard = el('div', '', 'admin-edit-drawer-discard');
    discard.hidden = true;
    discard.append(el('span', '有未儲存的變更，確定要捨棄嗎？'));
    const discardYes = Button({ label: '捨棄變更', onClick: () => finish(false) });
    const discardNo = Button({ label: '繼續編輯', variant: 'primary', onClick: () => { discard.hidden = true; } });
    discard.append(discardYes, discardNo);
    const actions = el('div', '', 'admin-confirm-actions');
    const cancel = Button({ label: '取消', onClick: () => attemptClose() });
    const save = Button({ label: submitLabel, variant: 'primary', type: 'submit' });
    actions.append(cancel, save);
    form.append(errorLine, discard, actions);
    dialog.append(form);
    document.body.append(dialog);
    const initial = () => JSON.stringify([...inputs.values()].map(input => input.value));
    const initialValues = initial();
    let done = false;
    function finish(saved) {
      if (done) return;
      done = true;
      dialog.close();
      dialog.remove();
      return saved;
    }
    function attemptClose() {
      if (initial() !== initialValues) { discard.hidden = false; discardYes.focus(); return; }
      finish(false);
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const values = Object.fromEntries([...inputs.entries()].map(([key, input]) => [key, input.value]));
      save.disabled = true;
      errorLine.hidden = true;
      try {
        const result = await onSubmit(values);
        if (result?.error) {
          errorLine.textContent = result.error;
          errorLine.hidden = false;
          save.disabled = false;
          return;
        }
        finish(true);
      } catch {
        errorLine.textContent = '儲存未成功，請稍後再試。';
        errorLine.hidden = false;
        save.disabled = false;
      }
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); attemptClose(); });
    dialog.addEventListener('click', event => { if (event.target === dialog) attemptClose(); });
    dialog.showModal();
    inputs.values().next().value?.focus();
    return dialog;
  }

  // Download text (CSV exports) as a file without a backend round-trip.
  function downloadText(filename, text, type = 'text/csv;charset=utf-8') {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Cross-panel shortcut: switch through the existing tab button so
  // permission/hidden logic in admin.js stays authoritative, then
  // scroll the target section into view.
  function openPanel(tabId, targetId) {
    const tab = document.getElementById(tabId);
    if (!tab) {
      // Legacy panel tab ids (admin-tab-pos etc.) now live as subtabs
      // under 財務總務/志工; AdminStructure maps them to the new home.
      if (!global.AdminStructure?.openLegacyTab(tabId)) return false;
    } else {
      if (tab.hidden || tab.disabled) return false;
      tab.click();
    }
    if (targetId) {
      const target = document.getElementById(targetId);
      if (target) {
        target.scrollIntoView({ block: 'start' });
        if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
        target.focus({ preventScroll: true });
      }
    }
    return true;
  }

  // Inline status line used by the admin.js modules (structure phase 2):
  // plain text plus the legacy .error class, unlike setStatus banners.
  function showStatus(element, message, isError = false) {
    element.textContent = message;
    element.classList.toggle('error', isError);
    element.hidden = false;
  }

  function setButtonBusy(button, busy, label) {
    button.disabled = busy;
    button.querySelector('.material-icons')?.classList.toggle('spin', busy);
    const labelElement = button.querySelector('[data-button-label]');
    const textNodes = Array.from(button.childNodes).filter(node => node.nodeType === Node.TEXT_NODE);
    const text = textNodes[textNodes.length - 1];
    if (labelElement) {
      labelElement.textContent = label;
    } else if (text) {
      text.textContent = ` ${label}`;
    }
  }

  function materialIcon(name) {
    const icon = document.createElement('span');
    icon.className = 'material-icons notranslate';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = name;
    return icon;
  }

  // Lazy script loader (structure phase 2): panels that are only used on
  // demand (CDC export + JSZip) load on first use instead of at page
  // load. Concurrent calls share one load; a failed load clears the
  // cache so the next attempt retries.
  const scriptLoads = new Map();
  function loadScript(src, { integrity, crossOrigin } = {}) {
    if (!scriptLoads.has(src)) {
      scriptLoads.set(src, new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        if (integrity) script.integrity = integrity;
        if (crossOrigin) script.crossOrigin = crossOrigin;
        script.addEventListener('load', () => resolve(src), { once: true });
        script.addEventListener('error', () => {
          scriptLoads.delete(src);
          script.remove();
          reject(new Error(`script load failed: ${src}`));
        }, { once: true });
        document.head.append(script);
      }));
    }
    return scriptLoads.get(src);
  }

  global.AdminUI = {
    el, button, Button, card, definitionList, labelCells, help, closeHelp,
    errorText, panelHeader, emptyState, statusBanner, setStatus,
    confirmDialog, editDrawer, downloadText, openPanel, stepGuide,
    showStatus, setButtonBusy, materialIcon, loadScript
  };
})(window);
