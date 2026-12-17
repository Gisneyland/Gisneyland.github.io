(function (root) {
  // Short labels and icons keep the dashboard readable at a glance.
  const HEALTH = Object.freeze({
    methods_unclassified: { label: '付款方式未分類', icon: 'help_outline', section: 'accounts' },
    methods_without_account: { label: '付款方式未綁定帳戶', icon: 'account_balance_wallet', section: 'accounts' },
    accounts_without_code: { label: '帳戶未設定科目', icon: 'tag', section: 'accounts' },
    methods_on_retired_account: { label: '帳戶已停用', icon: 'block', section: 'accounts' },
    lots_without_product: { label: '庫存未指定產品', icon: 'inventory_2', section: 'products' },
    stock_on_retired_product: { label: '產品已停用', icon: 'block', section: 'products' },
    stock_variances: { label: '盤點差異', icon: 'balance', section: 'rules' },
    open_reconciliation_items: { label: '待對帳', icon: 'fact_check', section: 'rules' },
    links_to_retired_resources: { label: '連結失效', icon: 'link_off', section: 'links' },
    events_without_category: { label: '活動未設定類別', icon: 'event_busy', section: 'activities' }
  });

  const SECTIONS = Object.freeze({ accounts: '帳戶與科目', products: '產品與類別', rules: '對帳規則', activities: '活動類別與頻率', links: '資源連結' });
  const FREQUENCIES = Object.freeze({ once: '單次', weekly: '每週', biweekly: '每兩週', monthly: '每月', quarterly: '每季', yearly: '每年' });
  const GUIDE = Object.freeze([{ icon: 'touch_app', text: '點色塊跳到問題' }, { icon: 'toggle_on', text: '點開關停用，不刪除' }, { icon: 'add', text: '填欄位按＋新增' }, { icon: 'link', text: '選活動或篩檢，點資源即連結' }]);

  const level = count => (Number(count) > 0 ? 'warn' : 'ok');

  function cards(rows) {
    return (rows || []).filter(row => HEALTH[row.key]).map(row => ({
      key: row.key, count: Number(row.count) || 0, level: level(row.count), ...HEALTH[row.key]
    })).sort((a, b) => (a.level === b.level ? 0 : a.level === 'warn' ? -1 : 1));
  }

  const score = rows => {
    const list = cards(rows);
    return list.length ? Math.round(100 * list.filter(card => card.level === 'ok').length / list.length) : 100;
  };

  const normalizeCode = value => String(value || '').trim().toUpperCase();
  const validCode = value => /^[A-Z0-9.-]{1,20}$/.test(normalizeCode(value));

  const api = { HEALTH, SECTIONS, FREQUENCIES, GUIDE, level, cards, score, normalizeCode, validCode };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ResourceCenterModel = api;
})(typeof window === 'undefined' ? globalThis : window);
