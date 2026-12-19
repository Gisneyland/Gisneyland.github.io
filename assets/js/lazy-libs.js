(function (root) {
  'use strict';
  // Public-page lazy CDN loader (#109 工作包4), following the AdminLazy
  // pattern: a registered library (script + optional stylesheet) loads
  // exactly once on first use, concurrent callers share one promise, and
  // a failed load clears the cache so the next ensure() retries from
  // scratch. Leaflet used to ship with every /hiva/ and /screening/ page
  // load even though the questionnaire only needs it in step 4 and the
  // screening map only when it nears the viewport.
  const LIBS = {
    leaflet: {
      global: 'L',
      styles: [{
        href: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css',
        integrity: 'sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H',
        crossOrigin: 'anonymous'
      }],
      scripts: [{
        src: 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js',
        integrity: 'sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH',
        crossOrigin: 'anonymous'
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

  root.LazyLibs = { LIBS, ensure };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = root.LazyLibs;
  }
})(typeof window !== 'undefined' ? window : globalThis);
