(function () {
  'use strict';

  function initializeAmbientRainbow() {
    const root = document.documentElement;
    let nextX = 50;
    let nextY = 42;
    let framePending = false;

    const updateFromPointer = event => {
      if (!event.isPrimary || !window.innerWidth || !window.innerHeight) return;
      nextX = Math.max(0, Math.min(100, (event.clientX / window.innerWidth) * 100));
      nextY = Math.max(0, Math.min(100, (event.clientY / window.innerHeight) * 100));
      if (framePending) return;

      framePending = true;
      window.requestAnimationFrame(() => {
        root.style.setProperty('--ambient-x', `${nextX.toFixed(2)}%`);
        root.style.setProperty('--ambient-y', `${nextY.toFixed(2)}%`);
        framePending = false;
      });
    };

    document.addEventListener('pointermove', updateFromPointer, { passive: true });
    document.addEventListener('pointerdown', updateFromPointer, { passive: true });
  }

  function initializeSiteNavigation() {
    const navigation = document.querySelector('.site-navigation');
    const toggle = document.getElementById('navigation-more-button');
    const menu = document.getElementById('navigation-more-menu');
    if (!navigation || !toggle || !menu) return;
    let openedByHover = false;
    const editing = () => document.body.classList.contains('site-editor-editing');

    const closeMenu = () => {
      menu.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      openedByHover = false;
    };

    const openMenu = byHover => {
      menu.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      openedByHover = byHover;
    };

    // A tap/click always toggles. Previously a hover-opened menu (real
    // mouse hover, or the emulated hover mobile browsers fire before
    // the tap's click) treated the first click as "pin open", so
    // tapping 更多 again appeared to do nothing.
    toggle.addEventListener('click', () => {
      if (menu.hidden) openMenu(false);
      else closeMenu();
    });

    toggle.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse' && menu.hidden) openMenu(true);
    });

    navigation.addEventListener('pointerleave', event => {
      if (event.pointerType === 'mouse' && openedByHover) closeMenu();
    });

    navigation.addEventListener('click', event => {
      if (!editing() && event.target.closest('#navigation-more-menu a')) closeMenu();
    });

    document.addEventListener('click', event => {
      if (!navigation.contains(event.target)) closeMenu();
    });

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !menu.hidden) {
        closeMenu();
        toggle.focus();
      }
    });

    // Back/forward-cache restores the DOM as it was left; never bring
    // the menu (or a stale aria-expanded) back with it.
    window.addEventListener('pagehide', () => { if (!editing()) closeMenu(); });
    window.addEventListener('pageshow', () => { if (!editing()) closeMenu(); });

    // Both the more-menu entry and the floating button scroll to top;
    // the floating one is the easy-reach path (#109 工作包6). Clear
    // the anchor hash so reload/back does not jump back down, and
    // honour reduced-motion instead of always smooth-scrolling.
    document.querySelectorAll('[data-scroll-to-top]').forEach(button => {
      button.addEventListener('click', () => {
        closeMenu();
        if (window.location.hash) {
          window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
        }
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
      });
    });
  }

  function initializeBottomNavProgress() {
    const navigation = document.querySelector('.bottom-nav');
    if (!navigation) return;
    const backToTop = document.querySelector('.back-to-top');
    const moreMenu = document.getElementById('navigation-more-menu');

    let updateScheduled = false;
    const update = () => {
      const documentHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
      const maximumScroll = Math.max(0, documentHeight - window.innerHeight);
      const progress = maximumScroll > 0 ? Math.min(1, Math.max(0, window.scrollY / maximumScroll)) : 0;
      navigation.style.setProperty('--reading-progress', String(progress));
      if (backToTop) {
        // Hide near the page bottom and while the more-menu is open:
        // in both spots the floating button covered bottom-anchored
        // content / the menu's last rows on phones.
        const remaining = maximumScroll - window.scrollY;
        backToTop.hidden = window.scrollY < 600 || remaining <= 80
          || Boolean(moreMenu && !moreMenu.hidden);
      }
      updateScheduled = false;
    };
    const scheduleUpdate = () => {
      if (updateScheduled) return;
      updateScheduled = true;
      window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate);
    // Menu open/close changes back-to-top visibility without scrolling.
    if (moreMenu && window.MutationObserver) {
      new window.MutationObserver(scheduleUpdate)
        .observe(moreMenu, { attributes: true, attributeFilter: ['hidden'] });
    }
  }

  // Anchor-chip scroll hint: mark wrappers that can scroll and whether
  // they are at the end, so CSS only shows the fade/chevron while
  // chips remain off-screen.
  function initializeAnchorNavHints() {
    document.querySelectorAll('.page-anchor-wrap').forEach(wrap => {
      const nav = wrap.querySelector('.page-anchor-nav');
      if (!nav) return;
      const update = () => {
        const scrollable = nav.scrollWidth > nav.clientWidth + 1;
        wrap.dataset.scrollable = String(scrollable);
        wrap.dataset.atEnd = String(!scrollable
          || nav.scrollLeft + nav.clientWidth >= nav.scrollWidth - 1);
      };
      update();
      nav.addEventListener('scroll', update, { passive: true });
      window.addEventListener('resize', update);
    });
  }

  function setMode(mode) {
    const allowedModes = ['auto', 'light', 'dark'];
    const selectedMode = allowedModes.includes(mode) ? mode : 'auto';
    const resolvedMode = selectedMode === 'auto'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : selectedMode;

    document.documentElement.dataset.theme = resolvedMode;
    document.documentElement.dataset.mode = selectedMode;
    localStorage.setItem('site-mode', selectedMode);

    const button = document.getElementById('theme-toggle-button');
    if (!button) return;
    button.dataset.siteMode = selectedMode;
    const icon = button.querySelector('.material-icons');
    const iconName = selectedMode === 'auto' ? 'brightness_auto' : resolvedMode === 'dark' ? 'dark_mode' : 'light_mode';
    if (icon) icon.textContent = iconName;
    const label = selectedMode === 'auto' ? '自動主題' : resolvedMode === 'dark' ? '暗黑主題' : '明亮主題';
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  function initializeThemeToggle() {
    setMode(localStorage.getItem('site-mode') || 'auto');
    const themeButton = document.getElementById('theme-toggle-button');
    themeButton?.addEventListener('click', () => {
      const currentMode = localStorage.getItem('site-mode') || 'auto';
      const effectiveTheme = document.documentElement.dataset.theme
        || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const nextMode = currentMode === 'auto'
        ? (effectiveTheme === 'dark' ? 'light' : 'dark')
        : (effectiveTheme === 'dark' ? 'light' : 'dark');
      setMode(nextMode);
    });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (localStorage.getItem('site-mode') === 'auto') setMode('auto');
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initializeAmbientRainbow();
    initializeSiteNavigation();
    initializeBottomNavProgress();
    initializeAnchorNavHints();
    initializeThemeToggle();
  });
})();