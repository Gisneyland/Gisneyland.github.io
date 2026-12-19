(function (root) {
  'use strict';
  // Loading performance (工作包3): heavy CDN libraries and heavy panel
  // data loads are deferred until first use instead of admin first paint.
  //
  // ensure(name): lazy-load a registered CDN library (script + optional
  // stylesheet) exactly once; concurrent callers share one promise and a
  // failed load clears the cache so the next call retries from scratch.
  //
  // onPanelFirstOpen(panelId, key, fn): run fn when the panel (or subpanel
  // / settings group) first becomes visible. If it is already visible the
  // callback runs immediately (initial panel / deep link, where admin.js
  // selects the tab before staff-profile-ready fires). Otherwise the
  // callback is queued and flushed by the admin-panel-open /
  // admin-subtab-selected events, but only while a staff profile is
  // active, so a queued callback from a previous account can never fire
  // during the next account's tab selection. Permission/visibility work
  // stays in each module's staff-profile-ready handler; only the data
  // query is deferred through here. cancel(key) drops a queued callback
  // (permission revoked / signed out).
  const LIBS = {
    leaflet: {
      global: 'L',
      styles: [{
        href: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
        integrity: 'sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H',
        crossOrigin: 'anonymous'
      }],
      scripts: [{
        src: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
        integrity: 'sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH',
        crossOrigin: 'anonymous'
      }]
    },
    fullcalendar: {
      global: 'FullCalendar',
      scripts: [{
        src: 'https://cdn.jsdelivr.net/npm/fullcalendar@6.1.15/index.global.min.js',
        integrity: 'sha384-B1OFx8Gy9GjPu8UbUyXbGQpzll9ubAUQ9agInFJ8NnD7nYG1u/CLR+Sqr5yifl4q',
        crossOrigin: 'anonymous',
        referrerPolicy: 'no-referrer'
      }]
    },
    lunar: {
      global: 'Solar',
      scripts: [{
        src: 'https://cdn.jsdelivr.net/npm/lunar-javascript@1.7.7/lunar.js',
        integrity: 'sha384-CkiJVUh8zHLFNZYeiszeRw7KEWYDIf1yIZ+jVnZt+omUzQLv2ilCE94w1VItn8uH',
        crossOrigin: 'anonymous',
        referrerPolicy: 'no-referrer'
      }]
    },
    opencc: {
      global: 'OpenCC',
      scripts: [{
        src: 'https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/dist/umd/cn2t.js',
        integrity: 'sha384-9JmxkgxoKE5gP14V/eBemUAwCKh8QSb5IFEJje/JNxxh8cn9hKsIs/q5Ho+mfVau',
        crossOrigin: 'anonymous',
        referrerPolicy: 'no-referrer'
      }]
    },
    astronomy: {
      global: 'Astronomy',
      scripts: [{
        src: 'https://cdn.jsdelivr.net/npm/astronomy-engine@2.1.19/astronomy.browser.min.js',
        integrity: 'sha384-LTVHvxfbG3XHla4Lu0C0s9U18B2sBOuzJIeOoVHm2t05SOOORvMbBMEVjXrGau9g',
        crossOrigin: 'anonymous',
        referrerPolicy: 'no-referrer'
      }]
    }
  };

  const loads = new Map();
  function loadScript({ src, integrity, crossOrigin, referrerPolicy }) {
    return new Promise((resolve, reject) => {
      const script = root.document.createElement('script');
      script.src = src;
      if (integrity) script.integrity = integrity;
      if (crossOrigin) script.crossOrigin = crossOrigin;
      if (referrerPolicy) script.referrerPolicy = referrerPolicy;
      script.addEventListener('load', () => resolve(src), { once: true });
      script.addEventListener('error', () => {
        script.remove();
        reject(new Error(`script load failed: ${src}`));
      }, { once: true });
      root.document.head.append(script);
    });
  }
  function loadStyle({ href, integrity, crossOrigin }) {
    return new Promise((resolve, reject) => {
      const link = root.document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      if (integrity) link.integrity = integrity;
      if (crossOrigin) link.crossOrigin = crossOrigin;
      link.addEventListener('load', () => resolve(href), { once: true });
      link.addEventListener('error', () => {
        link.remove();
        reject(new Error(`style load failed: ${href}`));
      }, { once: true });
      root.document.head.append(link);
    });
  }

  function ensure(name) {
    const lib = LIBS[name];
    if (!lib) return Promise.reject(new Error(`unknown lazy library: ${name}`));
    if (root[lib.global]) return Promise.resolve(name);
    if (!loads.has(name)) {
      const promise = Promise.all([
        ...(lib.styles || []).map(loadStyle),
        ...(lib.scripts || []).map(loadScript)
      ]).then(() => {
        if (!root[lib.global]) throw new Error(`lazy library did not initialise: ${name}`);
        return name;
      }).catch(error => {
        // Failure is retryable: drop the cached promise so the next
        // ensure() re-injects the tags instead of replaying the failure.
        loads.delete(name);
        throw error;
      });
      loads.set(name, promise);
    }
    return loads.get(name);
  }

  const pending = new Map();
  let activeUserId = null;
  let profileSeen = false;

  function isPanelVisible(panelId) {
    let node = root.document?.getElementById?.(panelId);
    if (!node) return false;
    while (node) {
      if (node.hidden) return false;
      node = node.parentElement || node.parentNode;
      if (node && node.nodeType && node.nodeType !== 1) break;
    }
    return true;
  }

  function flush() {
    if (!profileSeen || !activeUserId) return;
    [...pending.entries()].forEach(([key, entry]) => {
      if (!isPanelVisible(entry.panelId)) return;
      pending.delete(key);
      entry.fn();
    });
  }

  function onPanelFirstOpen(panelId, key, fn) {
    if (typeof key === 'function') { fn = key; key = panelId; }
    if (isPanelVisible(panelId)) {
      pending.delete(key);
      fn();
      return true;
    }
    pending.set(key, { panelId, fn });
    return false;
  }

  function cancel(key) {
    pending.delete(key);
  }

  function setProfile(userId) {
    if (profileSeen && userId !== activeUserId) pending.clear();
    profileSeen = true;
    activeUserId = userId || null;
    if (!activeUserId) pending.clear();
  }

  const doc = root.document;
  if (doc?.addEventListener) {
    // Registered at script evaluation (defer, before DOMContentLoaded),
    // so this runs ahead of module staff-profile-ready handlers that are
    // registered inside DOMContentLoaded: a previous account's queued
    // callbacks are dropped before the new account registers its own.
    doc.addEventListener('staff-profile-ready', event => {
      setProfile(event.detail?.user_id || null);
    });
    doc.addEventListener('admin-panel-open', flush);
    doc.addEventListener('admin-subtab-selected', flush);
    // Sign-out does not dispatch staff-profile-ready (admin.js showLogin),
    // so also drop queued work on auth changes once the client exists.
    doc.addEventListener('DOMContentLoaded', () => {
      root.questionnaireSupabase?.auth?.onAuthStateChange?.((event, session) => {
        const userId = event === 'SIGNED_OUT' ? null : session?.user?.id || null;
        if (event === 'SIGNED_OUT' || (activeUserId && userId !== activeUserId)) {
          pending.clear();
          activeUserId = null;
          profileSeen = true;
        }
      });
    });
  }

  root.AdminLazy = { LIBS, ensure, onPanelFirstOpen, cancel, flush, isPanelVisible };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.AdminLazy;
  }
})(typeof window !== 'undefined' ? window : globalThis);
