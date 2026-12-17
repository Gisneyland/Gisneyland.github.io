(function (root) {
  const TENDERS = Object.freeze({ cash: { label: '現金', icon: 'payments' }, transfer: { label: '轉帳', icon: 'account_balance' }, line_pay: { label: 'LINE Pay', icon: 'qr_code_2' }, other: { label: '其他', icon: 'more_horiz' } });
  const GUIDE = Object.freeze([{ icon: 'touch_app', text: '點商品加入' }, { icon: 'payments', text: '選收款方式' }, { icon: 'check_circle', text: '按結帳' }, { icon: 'lock_clock', text: '收攤按結班' }]);

  // Cart is an immutable { itemId: qty } map so undo and re-render stay trivial.
  function add(cart, item, onHand, step = 1) {
    const next = Math.max(0, Math.min(999, (cart[item] || 0) + step));
    if (next > onHand) return cart;
    const copy = { ...cart };
    if (next === 0) delete copy[item]; else copy[item] = next;
    return copy;
  }

  const total = (cart, items) => Object.entries(cart).reduce((sum, [id, qty]) => {
    const item = items.find(entry => entry.id === id);
    return sum + (item ? item.price * qty : 0);
  }, 0);

  const lines = cart => Object.entries(cart).map(([item_id, qty]) => ({ item_id, qty }));

  // One-tap cash buttons: exact amount plus the next common notes, no typing at a busy booth.
  function quickCash(amount) {
    if (!(amount > 0)) return [];
    const out = new Set([amount]);
    [100, 500, 1000, 2000].forEach(note => out.add(Math.ceil(amount / note) * note));
    return [...out].sort((a, b) => a - b).slice(0, 4);
  }

  const change = (received, amount) => (Number.isInteger(received) && received >= amount ? received - amount : null);

  function stockLevel(onHand) {
    return onHand <= 0 ? 'out' : onHand <= 3 ? 'low' : 'ok';
  }

  // Positive means more cash than the sales explain.
  function variance(expected, counted) {
    return Number.isInteger(expected) && Number.isInteger(counted) ? counted - expected : null;
  }

  const api = { TENDERS, GUIDE, add, total, lines, quickCash, change, stockLevel, variance };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PosModel = api;
})(typeof window === 'undefined' ? globalThis : window);
