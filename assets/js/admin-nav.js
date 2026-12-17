(function () {
  'use strict';
  const nav = document.getElementById('admin-nav');
  const toggle = document.getElementById('admin-nav-toggle');
  if (!nav || !toggle) return;
  const KEY = 'admin-nav-collapsed';
  const wide = window.matchMedia('(min-width: 900px)');
  const label = toggle.querySelector('.admin-nav-toggle-label');
  const icon = toggle.querySelector('.material-icons');
  // Desktop and mobile remember their collapsed state separately.
  const storageKey = () => `${KEY}:${wide.matches ? 'wide' : 'narrow'}`;
  nav.querySelectorAll('.admin-tab').forEach(tab => {
    const text = tab.querySelector('.admin-tab-label')?.textContent.trim();
    if (text) tab.setAttribute('aria-label', text);
  });
  function read() {
    try { return localStorage.getItem(storageKey()) === '1'; } catch { return false; }
  }
  function apply(collapsed, save) {
    nav.classList.toggle('is-collapsed', collapsed);
    document.documentElement.classList.toggle('admin-nav-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    const text = collapsed ? '展開導覽列' : '收合導覽列';
    toggle.setAttribute('aria-label', text);
    toggle.title = text;
    label.textContent = collapsed ? '展開' : '收合';
    icon.textContent = wide.matches ? (collapsed ? 'menu' : 'menu_open') : (collapsed ? 'keyboard_arrow_up' : 'keyboard_arrow_down');
    if (save) { try { localStorage.setItem(storageKey(), collapsed ? '1' : '0'); } catch { /* storage unavailable */ } }
  }
  // Mobile "更多" drawer: non-primary tabs live behind one button (issue #65).
  const tabsEl = typeof nav.querySelector === 'function' ? nav.querySelector('.admin-tabs') : null;
  if (tabsEl && document.createElement) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'admin-nav-more';
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-label', '更多功能');
    const moreIcon = document.createElement('span');
    moreIcon.className = 'material-icons notranslate';
    moreIcon.setAttribute('translate', 'no');
    moreIcon.setAttribute('aria-hidden', 'true');
    moreIcon.textContent = 'more_horiz';
    const moreLabel = document.createElement('span');
    moreLabel.className = 'admin-tab-label';
    moreLabel.textContent = '更多';
    more.append(moreIcon, moreLabel);
    // Narrow screens: secondary tabs come first in the DOM, then the
    // primaries and "更多", so the open drawer's visual order matches
    // DOM/focus order without CSS `order`. Wide screens restore the
    // original sidebar order. Reordering only moves nodes; listeners,
    // hidden state and roving tabindex are preserved.
    const originalTabs = [...tabsEl.children];
    const arrangeTabs = () => {
      const ordered = wide.matches ? originalTabs : [
        ...originalTabs.filter(tab => !tab.hasAttribute('data-nav-primary')),
        ...originalTabs.filter(tab => tab.hasAttribute('data-nav-primary'))
      ];
      tabsEl.append(...ordered, more);
      if (wide.matches) {
        nav.classList.remove('is-more-open');
        more.setAttribute('aria-expanded', 'false');
      }
    };
    arrangeTabs();
    wide.addEventListener('change', arrangeTabs);
    const syncMore = () => {
      const activeSecondary = [...nav.querySelectorAll('.admin-tab:not([data-nav-primary])')]
        .some(tab => tab.getAttribute('aria-selected') === 'true');
      more.classList.toggle('has-active', activeSecondary);
    };
    more.addEventListener('click', () => {
      const open = nav.classList.toggle('is-more-open');
      more.setAttribute('aria-expanded', String(open));
    });
    nav.querySelectorAll('.admin-tab').forEach(tab => tab.addEventListener('click', () => {
      nav.classList.remove('is-more-open');
      more.setAttribute('aria-expanded', 'false');
      syncMore();
    }));
    syncMore();
  }
  toggle.addEventListener('click', () => apply(!nav.classList.contains('is-collapsed'), true));
  wide.addEventListener('change', () => apply(read(), false));
  apply(read(), false);
})();
