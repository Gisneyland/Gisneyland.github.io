(function (root, factory) {
  const model = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.MediaResolver = model;
})(typeof globalThis === 'object' ? globalThis : this, function (root) {
  // 邏輯路徑 media://<kind>/<generation>/<相對路徑> → registry base_url + '/' + 相對路徑。
  // registry 真相是 _data/media_repos.yml，建置時由 _includes/media-resolver.html
  // 注入 window.MediaRepos；本模組不硬編碼任何世代，換世代只改 registry。
  // 非 media:// 字串（既有絕對 URL、/assets/... 相對路徑）原樣放行，逐步遷移。
  // 未知 kind/世代或格式錯誤：回傳原字串（不丟例外、不產生假 URL），
  // 讓問題在畫面上可見（破圖＋原始邏輯路徑）而不是被靜默吞掉。
  const LOGICAL = /^media:\/\/(image|document)\/(\d+)\/([A-Za-z0-9][A-Za-z0-9._/-]*)$/;

  function entries(registry) {
    const source = registry || root.MediaRepos || {};
    const all = [];
    for (const key of ['media', 'documents']) {
      if (Array.isArray(source[key])) all.push(...source[key]);
    }
    return all;
  }

  function find(registry, kind, generation) {
    return entries(registry).find(
      (entry) => entry && entry.kind === kind && Number(entry.generation) === Number(generation)
    ) || null;
  }

  function activeFor(registry, kind) {
    return entries(registry).find((entry) => entry && entry.kind === kind && entry.status === 'active') || null;
  }

  function parse(value) {
    if (typeof value !== 'string') return null;
    const match = LOGICAL.exec(value.trim());
    if (!match) return null;
    const path = match[3];
    if (path.split('/').some((segment) => segment === '..' || segment === '.')) return null;
    return { kind: match[1], generation: Number(match[2]), path };
  }

  function resolve(value, registry) {
    const parsed = parse(value);
    if (!parsed) return value;
    const entry = find(registry, parsed.kind, parsed.generation);
    if (!entry || !entry.base_url) return value;
    return String(entry.base_url).replace(/\/+$/, '') + '/' + parsed.path;
  }

  // 內文（markdown/html/純文字）中的邏輯路徑批次展開；未知世代保留原字串。
  function resolveText(text, registry) {
    if (typeof text !== 'string') return text;
    return text.replace(/media:\/\/(?:image|document)\/\d+\/[A-Za-z0-9][A-Za-z0-9._/-]*/g,
      (match) => resolve(match, registry));
  }

  // 把已渲染 DOM 內仍是 media:// 的 src/href/poster 換成絕對 URL。
  // 只碰 media:// 開頭的屬性，其餘完全不動；換完即不再是 media://，重跑冪等。
  const ATTRS = ['src', 'href', 'poster'];
  function applyToDom(scope, registry) {
    const doc = scope && scope.querySelectorAll ? scope : root.document;
    if (!doc || !doc.querySelectorAll) return 0;
    let changed = 0;
    const selector = '[src^="media://"],[href^="media://"],[poster^="media://"]';
    const nodes = [...doc.querySelectorAll(selector)];
    if (doc.nodeType === 1 && doc.matches && doc.matches(selector)) nodes.unshift(doc);
    nodes.forEach((node) => {
      for (const attr of ATTRS) {
        const value = node.getAttribute && node.getAttribute(attr);
        if (value && value.startsWith('media://')) {
          const resolved = resolve(value, registry);
          if (resolved !== value) { node.setAttribute(attr, resolved); changed += 1; }
        }
      }
    });
    return changed;
  }

  // 瀏覽器端自動接線：新聞/活動/site-editor 預覽都是動態渲染，
  // 以 MutationObserver 在節點加入時就地解析，不改各渲染器的程式（解耦）。
  function watch(doc) {
    const target = doc || root.document;
    if (!target || typeof root.MutationObserver !== 'function') return null;
    applyToDom(target);
    const observer = new root.MutationObserver((mutations) => {
      for (const mutation of mutations) {
        mutation.addedNodes.forEach((node) => {
          if (node.nodeType === 1) applyToDom(node);
        });
        if (mutation.type === 'attributes' && mutation.target) applyToDom(mutation.target);
      }
    });
    observer.observe(target.documentElement || target, {
      childList: true, subtree: true, attributes: true, attributeFilter: ATTRS
    });
    return observer;
  }

  if (root.document && typeof root.addEventListener === 'function') {
    if (root.document.readyState === 'loading') {
      root.addEventListener('DOMContentLoaded', () => watch(), { once: true });
    } else {
      watch();
    }
  }

  return { parse, resolve, resolveText, applyToDom, activeFor, entries };
});
