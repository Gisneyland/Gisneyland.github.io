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
    const text = (tab.querySelector('.admin-tab-label-full') || tab.querySelector('.admin-tab-label'))?.textContent.trim();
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
    // Narrow screens: secondary tabs move into a separate sheet that
    // overlays above the bottom bar, so opening the drawer never
    // squeezes the primary row (issue #65 field test). Wide screens
    // restore the original sidebar order. Reordering only moves nodes;
    // listeners, hidden state and roving tabindex are preserved.
    const sheet = document.createElement('div');
    sheet.className = 'admin-nav-sheet';
    nav.insertBefore(sheet, tabsEl);
    const originalTabs = [...tabsEl.children];
    // Group headings (issue #65 phase 2) come from data-nav-group;
    // tabs without one keep the plain order. Headings are decorative
    // (tabs keep their own aria-labels) and hide when permission
    // hiding leaves a group empty in that container.
    const groupHeadings = new Map();
    const headingFor = group => {
      if (!groupHeadings.has(group)) {
        const heading = document.createElement('div');
        heading.className = 'admin-nav-group';
        heading.setAttribute('aria-hidden', 'true');
        heading.textContent = group;
        groupHeadings.set(group, heading);
      }
      return groupHeadings.get(group);
    };
    const withHeadings = tabs => {
      const nodes = [];
      let current = null;
      tabs.forEach(tab => {
        const group = tab.getAttribute('data-nav-group');
        if (group && group !== current) nodes.push(headingFor(group));
        if (group) current = group;
        nodes.push(tab);
      });
      return nodes;
    };
    const syncGroupHeadings = () => {
      groupHeadings.forEach((heading, group) => {
        const siblings = heading.parentNode ? [...heading.parentNode.children] : [];
        heading.hidden = !originalTabs.some(tab =>
          tab.getAttribute('data-nav-group') === group && !tab.hidden && siblings.includes(tab));
      });
    };
    const arrangeTabs = () => {
      if (wide.matches) {
        tabsEl.append(...withHeadings(originalTabs), more);
      } else {
        sheet.append(...withHeadings(originalTabs.filter(tab => !tab.hasAttribute('data-nav-primary'))));
        tabsEl.append(...originalTabs.filter(tab => tab.hasAttribute('data-nav-primary')), more);
      }
      syncGroupHeadings();
      if (wide.matches) {
        nav.classList.remove('is-more-open');
        more.setAttribute('aria-expanded', 'false');
      }
    };
    arrangeTabs();
    wide.addEventListener('change', arrangeTabs);
    const syncMore = () => {
      const secondaries = [...nav.querySelectorAll('.admin-tab:not([data-nav-primary])')];
      const activeSecondary = secondaries
        .some(tab => tab.getAttribute('aria-selected') === 'true');
      more.classList.toggle('has-active', activeSecondary);
      // No visible secondary tab (permission hiding) means an empty
      // drawer; hide "更多" instead of opening a blank sheet.
      const hasVisibleSecondary = secondaries.some(tab => !tab.hidden);
      more.hidden = !hasVisibleSecondary;
      if (!hasVisibleSecondary && nav.classList.contains('is-more-open')) {
        nav.classList.remove('is-more-open');
        more.setAttribute('aria-expanded', 'false');
      }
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
    // Selection changes happen in admin.js after our click handler, so
    // observe aria-selected to keep "更多" highlighted for secondaries.
    if (typeof MutationObserver === 'function') {
      const observer = new MutationObserver(() => { syncMore(); syncGroupHeadings(); });
      nav.querySelectorAll('.admin-tab').forEach(tab =>
        observer.observe(tab, { attributes: true, attributeFilter: ['aria-selected', 'hidden'] }));
    }
  }
  toggle.addEventListener('click', () => apply(!nav.classList.contains('is-collapsed'), true));
  wide.addEventListener('change', () => apply(read(), false));
  apply(read(), false);
})();
