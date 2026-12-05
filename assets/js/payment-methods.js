(function (global) {
  const columns = 'id,label,follow_up_label,follow_up_type,account_display,enabled,sort_order';

  async function load(client, { includeDisabled = false } = {}) {
    const query = client.from('payment_methods').select(columns);
    const filteredQuery = includeDisabled ? query : query.eq('enabled', true);
    const { data, error } = await filteredQuery.order('sort_order').order('id');
    if (error) throw error;
    return data || [];
  }

  global.PaymentMethods = Object.freeze({ load });
})(globalThis);
