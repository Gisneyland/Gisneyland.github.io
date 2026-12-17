(function (global) {
  const columns = 'id,label,follow_up_label,follow_up_type,account_display,payment_url,checkout_provider,settlement,enabled,sort_order';

  function normalizePaymentUrl(value) {
    if (typeof value !== 'string' || value.length > 2048 ||
        !/^https:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) || /[\s\\\u0000-\u001f\u007f]/.test(value)) return null;
    try {
      const url = new URL(value);
      const dnsHost = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
      return url.protocol === 'https:' && dnsHost.test(url.hostname) && !url.username && !url.password && url.href.length <= 2048
        ? url.href : null;
    } catch {
      return null;
    }
  }

  async function load(client, { includeDisabled = false } = {}) {
    const query = client.from('payment_methods').select(columns);
    const filteredQuery = includeDisabled ? query : query.eq('enabled', true);
    const { data, error } = await filteredQuery.order('sort_order').order('id');
    if (error) throw error;
    return data || [];
  }

  global.PaymentMethods = Object.freeze({ load, normalizePaymentUrl });
})(globalThis);
