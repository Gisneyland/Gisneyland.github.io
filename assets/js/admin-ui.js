(function (global) {
  'use strict';
  // Shared admin UI helpers (issue #65 phase 3). New modules should use
  // AdminUI instead of writing their own element/button helpers.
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
  function card(className) {
    return el('section', '', className ? `admin-panel ${className}` : 'admin-panel');
  }
  // Label/value definition list: replaces pipe-separated long sentences
  // so mobile cards scan as aligned rows (issue #65 residuals).
  function definitionList(pairs, className) {
    const dl = el('dl', '', className ? `admin-defs ${className}` : 'admin-defs');
    for (const [label, value] of pairs) {
      if (value === null || value === undefined || value === '') continue;
      dl.append(el('dt', label), el('dd', String(value)));
    }
    return dl;
  }
  // Shared help ("i") component: every admin help/tooltip goes through
  // here so size, alignment, popover placement and aria stay uniform.
  // AdminInfoTip loads after this file; resolve it at call time.
  function help(text, label) {
    return global.AdminInfoTip.create(text, label);
  }
  function closeHelp() {
    global.AdminInfoTip?.closeAll();
  }
  global.AdminUI = { el, button, card, definitionList, help, closeHelp };
})(window);
