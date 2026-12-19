'use strict';
/* Decoupled dynamic SEO meta for news/activity detail views.
   No per-item URL exists, so canonical/og:url stay on the list page. */
(function (global) {
  let original = null;
  function meta(selector) { return document.querySelector(selector); }
  function setContent(selector, value) {
    const el = meta(selector);
    if (el && value) el.setAttribute('content', value);
  }
  function truncate(text, max) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
  }
  function safeImage(url) {
    if (!url) return '';
    try {
      const parsed = new URL(url, global.location.href);
      return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.href : '';
    } catch { return ''; }
  }
  function snapshot() {
    if (original) return;
    original = {
      title: document.title,
      description: meta('meta[name="description"]')?.getAttribute('content') || '',
      ogTitle: meta('meta[property="og:title"]')?.getAttribute('content') || '',
      ogDescription: meta('meta[property="og:description"]')?.getAttribute('content') || '',
      ogImage: meta('meta[property="og:image"]')?.getAttribute('content') || ''
    };
  }
  function update(item) {
    if (!item || !item.title) return;
    snapshot();
    const siteTitle = original.title.split(' | ').pop();
    const title = item.title + ' | ' + siteTitle;
    const desc = truncate(item.summary || item.body || '', 160);
    document.title = title;
    if (desc) {
      setContent('meta[name="description"]', desc);
      setContent('meta[property="og:description"]', desc);
      setContent('meta[name="twitter:description"]', desc);
    }
    setContent('meta[property="og:title"]', title);
    setContent('meta[name="twitter:title"]', title);
    const image = safeImage(item.image);
    if (image) {
      setContent('meta[property="og:image"]', image);
      setContent('meta[name="twitter:image"]', image);
    }
  }
  function reset() {
    if (!original) return;
    document.title = original.title;
    setContent('meta[name="description"]', original.description);
    setContent('meta[property="og:title"]', original.ogTitle);
    setContent('meta[property="og:description"]', original.ogDescription);
    setContent('meta[property="og:image"]', original.ogImage);
    original = null;
  }
  global.SeoMeta = { update, reset, truncate, safeImage };
})(typeof window !== 'undefined' ? window : globalThis);
