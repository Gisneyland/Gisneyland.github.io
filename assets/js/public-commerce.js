(function (root) {
  'use strict';
  // Public support page: renders only what get_public_commerce() returns.
  // Unpublished/unverified sections come back null, so no account number
  // exists in this file or in the page HTML to leak.
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const money = value => (value == null ? '' : `NT$ ${Number(value).toLocaleString('zh-TW')}`);

  function donationCard(donation) {
    const card = node('div', '', { className: 'detail-card commerce-card' });
    card.append(node('h3', '捐款方式'));
    const rows = [
      ['發票愛心碼', donation.love_code],
      ['帳戶名稱', donation.account_name],
      ['銀行', [donation.bank_name, donation.bank_code ? `(${donation.bank_code})` : ''].filter(Boolean).join(' ')],
      ['帳號', donation.account_number]
    ].filter(([, value]) => value);
    const list = node('dl', '', { className: 'commerce-rows' });
    rows.forEach(([label, value]) => list.append(node('dt', label), node('dd', value)));
    card.append(list);
    if (donation.donation_note) card.append(node('p', donation.donation_note));
    const url = root.CommerceModel?.httpsUrl(donation.donation_url);
    if (url) {
      const link = node('a', '前往捐款頁面', { href: url, target: '_blank', rel: 'noopener noreferrer', className: 'commerce-cta' });
      card.append(link);
    }
    return card;
  }

  function charitySection(charity) {
    const wrap = node('div');
    if (charity.onsite_note) wrap.append(node('p', charity.onsite_note));
    const grid = node('div', '', { className: 'info-grid commerce-grid' });
    (charity.items || []).forEach(item => {
      const card = node('article', '', { className: 'detail-card commerce-card' });
      const imageUrl = root.CommerceModel?.httpsUrl(item.image_url);
      if (imageUrl) card.append(node('img', '', { src: imageUrl, alt: item.label, loading: 'lazy', decoding: 'async', width: 800, height: 600, className: 'commerce-image' }));
      card.append(node('h3', item.label));
      if (item.category) card.append(node('p', item.category, { className: 'commerce-category' }));
      if (item.description) card.append(node('p', item.description));
      const soldOut = item.on_hand != null && Number(item.on_hand) <= 0;
      card.append(node('p', soldOut ? '已售完' : [money(item.price), item.unit ? `／${item.unit}` : ''].join(''),
        { className: soldOut ? 'commerce-soldout' : 'commerce-price' }));
      grid.append(card);
    });
    wrap.append(grid);
    const formUrl = root.CommerceModel?.httpsUrl(charity.order_form_url);
    if (formUrl) {
      wrap.append(node('a', '填寫訂購表單', { href: formUrl, target: '_blank', rel: 'noopener noreferrer', className: 'commerce-cta' }));
    }
    return wrap;
  }

  async function load() {
    const donationMount = document.getElementById('commerce-donation');
    const charityMount = document.getElementById('commerce-charity');
    if (!donationMount || !charityMount) return;
    if (!root.questionnaireSupabase) {
      const message = root.SUPABASE_PREVIEW_DISABLED
        ? '此測試預覽環境未連接資料服務，捐款與義賣資料不會載入。'
        : '目前無法載入資訊，請稍後再試。';
      const fallback = text => node('p', text, { className: 'commerce-fallback' });
      donationMount.replaceChildren(fallback(message));
      charityMount.replaceChildren(fallback(message));
      return;
    }
    let data = null;
    try {
      const result = await root.questionnaireSupabase.rpc('get_public_commerce');
      if (!result.error) data = result.data;
    } catch { data = null; }
    const fallback = text => node('p', text, { className: 'commerce-fallback' });
    donationMount.replaceChildren(data?.donation
      ? donationCard(data.donation)
      : fallback('捐款資訊整理中，確認後會在此公開；想先支持我們，歡迎聯絡部屋。'));
    charityMount.replaceChildren(data?.charity
      ? charitySection(data.charity)
      : fallback('義賣資訊整理中，確認後會在此公開；活動現場也會有小物攤位，歡迎來逛逛。'));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
})(window);
