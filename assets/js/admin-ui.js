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
  global.AdminUI = { el, button, card };
})(window);
