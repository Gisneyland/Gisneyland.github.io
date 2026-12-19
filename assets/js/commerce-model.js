(function (root) {
  'use strict';
  // Pure rules for donation / charity-sale publishing, shared by the admin
  // settings panel and the public support page. The database enforces the
  // same rules (migration 202612190001); this copy only drives the UI, so
  // a tampered client still cannot publish unverified account details.
  const text = value => String(value ?? '').trim();

  function httpsUrl(value) {
    const url = text(value);
    if (!url) return null;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' ? parsed.href : null;
    } catch { return null; }
  }

  // A section may go public only after staff confirmed the details with the
  // foundation / centre. Unverifying always forces the public switch off.
  function normalizeSettings(input = {}) {
    const donationVerified = Boolean(input.donation_verified_at || input.donation_verified);
    const charityVerified = Boolean(input.charity_verified_at || input.charity_verified);
    return {
      love_code: text(input.love_code) || null,
      account_name: text(input.account_name) || null,
      bank_name: text(input.bank_name) || null,
      bank_code: text(input.bank_code) || null,
      account_number: text(input.account_number) || null,
      donation_url: httpsUrl(input.donation_url),
      donation_note: text(input.donation_note) || null,
      donation_verified: donationVerified,
      donation_public: donationVerified && Boolean(input.donation_public),
      order_form_url: httpsUrl(input.order_form_url),
      onsite_note: text(input.onsite_note) || null,
      charity_verified: charityVerified,
      charity_public: charityVerified && Boolean(input.charity_public)
    };
  }

  function validateSettings(input = {}) {
    const errors = [];
    const s = normalizeSettings(input);
    if (text(input.donation_url) && !s.donation_url) errors.push('捐款連結必須是 https 網址');
    if (text(input.order_form_url) && !s.order_form_url) errors.push('訂購表單連結必須是 https 網址');
    if (s.love_code && !/^\d{3,7}$/.test(s.love_code)) errors.push('發票愛心碼應為 3–7 位數字');
    if (s.bank_code && !/^\d{3}$/.test(s.bank_code)) errors.push('銀行代碼應為 3 位數字');
    if (s.account_number && !/^[0-9-]{6,24}$/.test(s.account_number)) errors.push('帳號格式不正確');
    if (s.donation_public && !(s.love_code || s.account_number || s.donation_url)) {
      errors.push('公開捐款資訊前，至少填一項：愛心碼、帳號或捐款連結');
    }
    if (s.donation_public && s.account_number && !(s.account_name && s.bank_name)) {
      errors.push('公開帳號時，戶名與銀行名稱必填');
    }
    if (s.charity_public && !(s.order_form_url || s.onsite_note)) {
      errors.push('公開義賣資訊前，請填訂購表單連結或現場購買說明');
    }
    return errors;
  }

  // What the public may see. Mirrors get_public_commerce(): unverified or
  // unpublished donation details (above all the bank account) never leave.
  function publicDonation(settings) {
    const s = normalizeSettings(settings || {});
    if (!s.donation_public) return null;
    return {
      love_code: s.love_code, account_name: s.account_name, bank_name: s.bank_name,
      bank_code: s.bank_code, account_number: s.account_number,
      donation_url: s.donation_url, donation_note: s.donation_note
    };
  }

  function publicCharity(settings, items) {
    const s = normalizeSettings(settings || {});
    if (!s.charity_public) return null;
    return {
      order_form_url: s.order_form_url,
      onsite_note: s.onsite_note,
      items: visibleItems(items)
    };
  }

  // Only enabled, sellable (POS) products staff explicitly marked public.
  function visibleItems(items) {
    return (items || [])
      .filter(item => item && item.enabled !== false && item.sellable && item.public_visible)
      .map(item => ({
        id: item.id, label: text(item.label), unit: text(item.unit) || '個',
        price: Number.isInteger(item.price) ? item.price : null,
        category: text(item.category) || null,
        image_url: httpsUrl(item.public_image_url || item.image_url),
        description: text(item.public_description || item.description) || null,
        on_hand: Number.isFinite(Number(item.on_hand)) ? Number(item.on_hand) : null,
        sort: Number.isInteger(item.public_sort_order) ? item.public_sort_order : 100
      }))
      .filter(item => item.label)
      .sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label, 'zh-TW'));
  }

  const api = { httpsUrl, normalizeSettings, validateSettings, publicDonation, publicCharity, visibleItems };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.CommerceModel = api;
})(typeof window === 'undefined' ? globalThis : window);
