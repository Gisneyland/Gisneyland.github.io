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

  // 商業會計項目表首碼大類; codes carry their hierarchy in the prefix,
  // so grouping needs no parent column.
  const CODE_GROUPS = Object.freeze([
    ['1', '資產'], ['2', '負債'], ['3', '權益'], ['4', '營業收入'],
    ['5', '營業成本'], ['6', '營業費用'], ['7', '營業外收益及費損']
  ]);

  // Group codes by first digit, sorted by code inside each group.
  // Codes outside 1-7 (legacy/custom) land in a trailing 其他 group.
  function groupCodes(codes) {
    const groups = CODE_GROUPS.map(([prefix, label]) => ({ prefix, label, codes: [] }));
    const other = { prefix: '', label: '其他', codes: [] };
    [...(codes || [])]
      .sort((a, b) => String(a.code).localeCompare(String(b.code)))
      .forEach(code => {
        const group = groups.find(g => String(code.code).startsWith(g.prefix)) || other;
        group.codes.push(code);
      });
    return [...groups, other].filter(group => group.codes.length);
  }

  const versionLabel = code => {
    if (!code) return '';
    if (code.standard_version === '112') return '112 年度版';
    if (code.standard_version === '117') return '117 年度版（未啟用）';
    if (code.standard_version === '增列') return '中心增列';
    if (code.standard_version === '舊種子') return '舊科目';
    return '';
  };

  // CSV cell escaping (RFC 4180) plus a formula-injection guard for
  // spreadsheet apps: leading =,+,-,@ get a leading apostrophe.
  function csvCell(value) {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }

  // Build a CSV document with BOM so Excel shows Chinese correctly.
  function buildCsv(headers, rows) {
    const lines = [headers, ...(rows || [])].map(row => row.map(csvCell).join(','));
    return `﻿${lines.join('\r\n')}\r\n`;
  }

  // Shared validation for master-data add/edit forms. Returns
  // { payload } ready to insert/update, or { error } with a plain
  // message. Field limits mirror the database checks.
  function validateMaster(entity, values) {
    const text = (value, max) => {
      const trimmed = String(value ?? '').trim();
      return trimmed && trimmed.length <= max ? trimmed : null;
    };
    const label = text(values.label, entity === 'item' || entity === 'material' ? 60 : 40);
    if (!label) return { error: '名稱必填，且不可超過字數上限。' };
    if (entity === 'account') {
      if (!['cash', 'bank', 'line_pay', 'other'].includes(values.kind)) return { error: '請選擇帳戶類型。' };
      return { payload: { label, kind: values.kind, accounting_code: values.accounting_code || null } };
    }
    if (entity === 'code') return { payload: { label } };
    if (entity === 'category') {
      if (!/^#[0-9a-fA-F]{6}$/.test(values.color || '')) return { error: '請選擇顏色。' };
      return { payload: { label, color: values.color.toLowerCase() } };
    }
    if (entity === 'item') {
      const unit = text(values.unit, 10);
      if (!unit) return { error: '單位必填（最多 10 字）。' };
      if (!values.category_id) return { error: '請選擇類別。' };
      const priceText = String(values.price ?? '').trim();
      if (priceText === '') {
        return { payload: { label, unit, category_id: values.category_id, price: null, sellable: false } };
      }
      const price = Number(priceText);
      if (!Number.isInteger(price) || price < 0 || price > 999999) {
        return { error: '義賣價需為 0–999999 整數，空白表示不賣。' };
      }
      return { payload: { label, unit, category_id: values.category_id, price, sellable: true } };
    }
    if (entity === 'material') {
      if (!['form', 'handout', 'poster', 'other'].includes(values.kind)) return { error: '請選擇材料種類。' };
      const url = String(values.url ?? '').trim();
      if (url && !/^https:\/\//.test(url)) return { error: '連結需以 https:// 開頭。' };
      if (url.length > 2048) return { error: '連結過長。' };
      return { payload: { label, kind: values.kind, url: url || null } };
    }
    return { error: '未知的主檔類型。' };
  }

  const api = {
    HEALTH, SECTIONS, FREQUENCIES, GUIDE, CODE_GROUPS, level, cards, score,
    normalizeCode, validCode, groupCodes, versionLabel, csvCell, buildCsv, validateMaster
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ResourceCenterModel = api;
})(typeof window === 'undefined' ? globalThis : window);
