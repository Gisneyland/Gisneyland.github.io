---
layout: null
---
{%- comment -%}
Service worker (#109 工作包5):
- CACHE name is stable across deploys. Assets carry per-file ?v=<hash>
  URLs, so a deploy only downloads changed files; unchanged hashed
  entries stay cached. Bump the suffix only if the SW strategy changes.
- Precaches the public shell: core pages, shell styles and shell scripts
  (hashed), icons and the offline page. Admin/checkin/volunteer pages are
  never precached or runtime-cached (staff surfaces, no stale HTML).
- Hashed (?v=) assets are content-addressed: cache-first, no revalidate.
- Unhashed same-origin assets (images incl. gen0 news photos, icons,
  manifest) use stale-while-revalidate throttled by the cached response's
  Date header: at most one revalidation per REVALIDATE_MS per URL.
- Navigations are network-first; offline falls back to the cached page,
  then the offline page. Supabase/CDN/form posts bypass the SW entirely,
  so staff and screening data is never cached.
{%- endcomment %}
const CACHE = 'gisneyland-shell-v2';
const OFFLINE_URL = '{{ "/offline.html" | relative_url }}';
const REVALIDATE_MS = 6 * 60 * 60 * 1000;
const MAX_ENTRIES = 400;
const PRECACHE = [
  OFFLINE_URL,
  '{{ "/" | relative_url }}',
  '{{ "/news/" | relative_url }}',
  '{{ "/activity/" | relative_url }}',
  '{{ "/screening/" | relative_url }}',
  '{{ "/support/" | relative_url }}',
  '{{ "/about/" | relative_url }}',
  '{{ "/services/" | relative_url }}',
  '{{ "/contact/" | relative_url }}',
  '{{ "/privacy/" | relative_url }}',
  '{{ "/pride/" | relative_url }}',
  '{{ "/forms/" | relative_url }}',
  '{{ "/manifest.webmanifest" | relative_url }}',
  '{{ "/assets/images/icon-192.png" | relative_url }}',
  '{{ "/assets/images/icon-512.png" | relative_url }}',
  '{{ "/assets/images/favicon.ico" | relative_url }}'
  {%- for style in site.data.shell_styles %}
  , '{% include asset-url.html path=style %}'
  {%- endfor %}
  {%- for script in site.data.shell_scripts %}
  , '{% include asset-url.html path=script %}'
  {%- endfor %}
];
const NO_CACHE_PATHS = [/^\/admin(\/|$)/, /^\/checkin(\/|$)/, /^\/volunteer(\/|$)/];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('gisneyland-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => pruneCache())
      .then(() => self.clients.claim())
  );
});

// Old hashed asset versions accumulate across deploys; cap the cache by
// dropping the oldest non-precache entries once it grows past MAX_ENTRIES.
async function pruneCache() {
  try {
    const cache = await caches.open(CACHE);
    const keys = await cache.keys();
    if (keys.length <= MAX_ENTRIES) return;
    const keep = new Set(PRECACHE.map((url) => new URL(url, self.location.origin).href));
    let excess = keys.length - MAX_ENTRIES;
    for (const request of keys) {
      if (excess <= 0) break;
      if (keep.has(request.url)) continue;
      await cache.delete(request);
      excess -= 1;
    }
  } catch { /* pruning is best-effort */ }
}

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (error) { data = {}; }
  event.waitUntil(self.registration.showNotification(String(data.title || 'GisneyLand 志工通知').slice(0, 80), {
    body: String(data.body || '').slice(0, 200),
    icon: '{{ "/assets/images/icon-192.png" | relative_url }}',
    data: { url: '{{ "/admin/" | relative_url }}' }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then((windows) => {
    const open = windows.find((client) => client.url.startsWith(target));
    return open ? open.focus() : self.clients.openWindow(target);
  }));
});

function isFresh(cached) {
  const date = cached.headers.get('date');
  if (!date) return false;
  const age = Date.now() - Date.parse(date);
  return Number.isFinite(age) && age >= 0 && age < REVALIDATE_MS;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    const cacheable = !NO_CACHE_PATHS.some((pattern) => pattern.test(url.pathname));
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (cacheable && response.ok) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {}));
          }
          return response;
        })
        .catch(async () => {
          if (cacheable) {
            const cached = await caches.match(request, { ignoreSearch: true });
            if (cached) return cached;
          }
          return caches.match(OFFLINE_URL);
        })
    );
    return;
  }

  if (/\.(?:css|js|png|ico|svg|woff2?|jpe?g|webp|gif|avif|webmanifest)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const hashed = url.searchParams.has('v');
        if (cached && (hashed || isFresh(cached))) return cached;
        const network = fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            return caches.open(CACHE)
              .then((cache) => cache.put(request, copy))
              .catch(() => {})
              .then(() => response);
          }
          return response;
        });
        if (cached) {
          event.waitUntil(network.catch(() => {}));
          return cached;
        }
        return network;
      })
    );
  }
});
