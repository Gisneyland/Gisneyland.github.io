(function (root) {
  'use strict';
  // 稽核軌跡 (issue #84). Decoupled module: owns the administrator-only
  // global audit query (設定 → 稽核紀錄) and the per-record timeline
  // dialog other panels open via AdminAudit.historyButton(). Writes are
  // database triggers (202612190003); this module only reads
  // audit_log, which RLS restricts to administrators. All rendering uses
  // textContent only, because labels are staff-typed text.

  const TABLE_LABELS = {
    finance_accounts: '財務帳戶',
    accounting_codes: '會計科目',
    catalog_items: '產品',
    resource_categories: '類別',
    activity_materials: '活動材料',
    payment_methods: '付款方式',
    commerce_settings: '捐款與義賣設定',
    reconciliation_rules: '對帳規則',
    admin_profiles: '人員權限',
    volunteer_profiles: '志工帳號',
    cash_ledger_receipts: '現金收據',
    pos_sales: '義賣銷售',
    pos_shifts: '義賣班次',
    screening_payment_orders: '篩檢付款訂單',
    screening_reconciliation_closes: '月結',
    site_content: '新聞與活動',
    forms: '表單'
  };
  const FIELD_LABELS = {
    label: '名稱', kind: '種類', accounting_code: '會計科目', enabled: '啟用狀態',
    standard_version: '科目版本', successor_code: '對應代碼', unit: '單位',
    category_id: '類別', price: '義賣價', sellable: '可義賣',
    public_visible: '前台顯示', public_sort_order: '前台排序', kit_code: '試劑對應',
    domain: '領域', sort_order: '排序', settlement: '結算方式', account_id: '入帳帳戶',
    checkout_provider: '線上付款', love_code: '愛心碼', bank_code: '銀行代碼',
    account_number: '帳號（遮罩）', donation_public: '捐款資訊公開',
    charity_public: '義賣資訊公開', donation_verified_at: '捐款資訊確認時間',
    charity_verified_at: '義賣資訊確認時間', tolerance: '容許差額',
    approval_status: '申請狀態', account_role: '角色', permissions: '權限',
    reviewed_by: '審核者', suspended: '停用狀態', gross: '應收金額',
    refunded: '已退款', tender: '收款方式', total: '總額', received: '實收',
    voided_at: '作廢時間', voided_by: '作廢者', location: '地點',
    opening_float: '開班零用金', expected_cash: '應有現金', counted_cash: '盤點現金',
    closed_at: '結班時間', closed_by: '結班者', amount: '金額',
    refunded_amount: '退款金額', method_id: '付款方式', confirmed_at: '確認時間',
    open_items: '未結差異數', content_type: '類型', title: '標題', category: '分類',
    is_published: '上架狀態', published_at: '發布時間',
    show_on_screening_map: '顯示於篩檢地圖', slug: '網址代稱', status: '狀態'
  };
  const ACTION_LABELS = { insert: '新增', update: '修改', delete: '刪除' };
  const VALUE_LABELS = {
    approval_status: { pending: '待審核', approved: '已核准', rejected: '未核准', suspended: '已停用' },
    account_role: { administrator: '管理員', screener: '篩檢員' },
    content_type: { news: '新聞', event: '活動' },
    status: { draft: '草稿', published: '已發布', closed: '已關閉' },
    kind: {
      cash: '現金', bank: '銀行', line_pay: 'LINE Pay', other: '其他',
      hiv: 'HIV', syphilis: '梅毒', form: '表單', handout: '講義', poster: '海報'
    },
    tender: { cash: '現金', transfer: '轉帳', line_pay: 'LINE Pay', other: '其他' },
    settlement: { cash: '現金', bank_transfer: '銀行轉帳', line_pay: 'LINE Pay', other: '其他' },
    domain: { product: '產品', event: '活動' }
  };
  const BOOLEAN_LABELS = {
    enabled: ['啟用', '停用'], sellable: ['可義賣', '不可義賣'],
    public_visible: ['顯示', '不顯示'], donation_public: ['公開', '未公開'],
    charity_public: ['公開', '未公開'], suspended: ['已停用', '正常'],
    is_published: ['已上架', '未上架'], show_on_screening_map: ['顯示', '不顯示']
  };
  const PAGE_SIZE = 50;

  const tableLabel = table => TABLE_LABELS[table] || table || '紀錄';
  const fieldLabel = field => FIELD_LABELS[field] || field;
  const actionLabel = action => ACTION_LABELS[action] || action || '';

  function formatValue(field, value, permissionLabels) {
    if (value === null || value === undefined || value === '') return '（空）';
    if (typeof value === 'boolean') {
      const pair = BOOLEAN_LABELS[field] || ['是', '否'];
      return value ? pair[0] : pair[1];
    }
    if (Array.isArray(value)) {
      if (!value.length) return '（無）';
      return value.map(item => (permissionLabels && permissionLabels[item]) || item).join('、');
    }
    if (VALUE_LABELS[field] && VALUE_LABELS[field][value]) return VALUE_LABELS[field][value];
    if (typeof value === 'number') return value.toLocaleString('zh-TW');
    const text = String(value);
    // ISO timestamps read better in local time; dates stay as-is.
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) {
      const date = new Date(text);
      if (!Number.isNaN(date.getTime())) {
        return date.toLocaleString('zh-TW', { hour12: false });
      }
    }
    return text;
  }

  // One change entry -> 「欄位：舊 → 新」 (insert/delete show one side).
  function describeChange(field, change, action, permissionLabels) {
    const oldText = formatValue(field, change && change.old, permissionLabels);
    const newText = formatValue(field, change && change.new, permissionLabels);
    if (action === 'insert') return `${fieldLabel(field)}：${newText}`;
    if (action === 'delete') return `${fieldLabel(field)}：${oldText}（刪除前）`;
    return `${fieldLabel(field)}：${oldText} → ${newText}`;
  }

  // PostgREST or() filters treat , ( ) as syntax and % _ as wildcards;
  // strip them from the keyword so a search can never widen itself.
  const sanitizeKeyword = keyword =>
    String(keyword || '').replace(/[%_,()*\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

  function applyFilters(query, filters) {
    let next = query;
    if (filters.table) next = next.eq('table_name', filters.table);
    if (filters.action) next = next.eq('action', filters.action);
    const keyword = sanitizeKeyword(filters.keyword);
    if (keyword) {
      next = next.or(`record_label.ilike.%${keyword}%,actor_label.ilike.%${keyword}%`);
    }
    if (filters.from) next = next.gte('created_at', `${filters.from}T00:00:00+08:00`);
    if (filters.to) next = next.lt('created_at', `${filters.to}T00:00:00+08:00`);
    return next;
  }

  const api = {
    TABLE_LABELS, FIELD_LABELS, PAGE_SIZE,
    tableLabel, fieldLabel, actionLabel, formatValue, describeChange,
    sanitizeKeyword, applyFilters
  };
  root.AdminAudit = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root.document) return;

  const node = (tag, text, props) =>
    Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, {
    className: 'material-icons notranslate', translate: false, ariaHidden: 'true'
  });
  const client = () => root.questionnaireSupabase;
  const permissionLabels = () => Object.fromEntries(
    (root.StaffAccess?.PERMISSIONS || []).map(p => [p.key, p.label]));

  function entryNode(entry) {
    const item = node('li', '', { className: 'audit-entry' });
    const head = node('div', '', { className: 'audit-entry-head' });
    const when = node('time', new Date(entry.created_at).toLocaleString('zh-TW', { hour12: false }));
    when.dateTime = entry.created_at;
    head.append(
      node('span', actionLabel(entry.action), { className: `audit-action is-${entry.action}` }),
      node('strong', `${tableLabel(entry.table_name)}${entry.record_label ? `：${entry.record_label}` : ''}`),
      node('span', entry.actor_label || '系統', { className: 'audit-actor' }),
      when
    );
    item.append(head);
    const changes = Object.entries(entry.changes || {});
    if (changes.length) {
      const list = node('ul', '', { className: 'audit-changes' });
      const labels = permissionLabels();
      changes.forEach(([field, change]) =>
        list.append(node('li', describeChange(field, change, entry.action, labels))));
      item.append(list);
    }
    return item;
  }

  function timelineList(entries, emptyText) {
    if (!entries.length) {
      return root.AdminUI
        ? root.AdminUI.emptyState({ message: emptyText })
        : node('p', emptyText, { className: 'admin-muted' });
    }
    const list = node('ol', '', { className: 'audit-timeline' });
    entries.forEach(entry => list.append(entryNode(entry)));
    return list;
  }

  // Per-record timeline (Odoo chatter pattern). Callers only render the
  // button for administrators; RLS is the real gate either way.
  async function openTimeline(table, recordId, label) {
    document.querySelectorAll('.audit-dialog').forEach(open => open.close());
    const dialog = node('dialog', '', { className: 'audit-dialog' });
    dialog.setAttribute('aria-label', `變更紀錄：${label || tableLabel(table)}`);
    const head = node('div', '', { className: 'audit-dialog-head' });
    head.append(node('h3', `變更紀錄：${label || tableLabel(table)}`));
    const close = node('button', '', {
      type: 'button', className: 'admin-button secondary audit-dialog-close', ariaLabel: '關閉'
    });
    close.append(icon('close'));
    close.addEventListener('click', () => dialog.close());
    head.append(close);
    const body = node('div', '', { className: 'audit-dialog-body' });
    body.append(node('p', '載入中…', { className: 'admin-muted', role: 'status' }));
    dialog.append(head, body);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    const { data, error } = await client().from('audit_log')
      .select('id,created_at,actor_label,table_name,record_label,action,changes')
      .eq('table_name', table).eq('record_id', String(recordId))
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .limit(PAGE_SIZE);
    if (!dialog.isConnected) return;
    body.replaceChildren(error
      ? node('p', `載入失敗：${root.AdminUI ? root.AdminUI.errorText(error) : error.message}`,
        { className: 'admin-status error', role: 'alert' })
      : timelineList(data || [], '尚無變更紀錄（稽核啟用前的變更不會出現）。'));
  }

  function historyButton(table, recordId, label) {
    const button = node('button', '', {
      type: 'button', className: 'audit-history-button',
      ariaLabel: `查看${label}的變更紀錄`, title: `變更紀錄：${label}`
    });
    button.append(icon('history'));
    button.addEventListener('click', () => openTimeline(table, recordId, label));
    return button;
  }
  api.openTimeline = openTimeline;
  api.historyButton = historyButton;

  // Global query panel (設定 → 稽核紀錄), administrators only.
  document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('audit-log');
    if (!panel || !client()) return;
    let generation = 0;
    let profileIdentity = null;
    let loadedOnce = false;
    let offset = 0;
    let filters = {};
    let deepLinkOpened = false;

    const status = node('p', '', { className: 'admin-status', role: 'status', hidden: true });
    const say = text => { status.textContent = text; status.hidden = !text; };
    const results = node('div', '', { className: 'audit-results' });
    const moreButton = node('button', '載入更多', {
      type: 'button', className: 'admin-button secondary', hidden: true
    });

    const tableSelect = node('select', '', { ariaLabel: '資料類型' });
    tableSelect.append(node('option', '全部類型', { value: '' }));
    Object.entries(TABLE_LABELS).forEach(([value, text]) =>
      tableSelect.append(node('option', text, { value })));
    const actionSelect = node('select', '', { ariaLabel: '動作' });
    [['', '全部動作'], ['insert', '新增'], ['update', '修改'], ['delete', '刪除']]
      .forEach(([value, text]) => actionSelect.append(node('option', text, { value })));
    const keywordInput = node('input', '', {
      type: 'search', maxLength: 60, placeholder: '紀錄名稱或操作者', ariaLabel: '關鍵字'
    });
    const fromInput = node('input', '', { type: 'date', ariaLabel: '起始日期' });
    const toInput = node('input', '', { type: 'date', ariaLabel: '結束日期（不含）' });
    const searchButton = node('button', '', { type: 'submit', className: 'admin-button' });
    searchButton.append(icon('search'), node('span', '查詢'));
    const field = (labelText, input) => {
      const label = node('label', '', { className: 'audit-filter' });
      label.append(node('span', labelText), input);
      return label;
    };
    const form = node('form', '', { className: 'audit-filters' });
    form.append(
      field('類型', tableSelect), field('動作', actionSelect),
      field('關鍵字', keywordInput), field('從', fromInput),
      field('到（不含）', toInput), searchButton
    );

    async function loadPage(current, append) {
      moreButton.disabled = true;
      const query = applyFilters(
        client().from('audit_log')
          .select('id,created_at,actor_label,table_name,record_id,record_label,action,changes'),
        filters
      ).order('created_at', { ascending: false }).order('id', { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1);
      const { data, error } = await query;
      moreButton.disabled = false;
      if (generation !== current) return;
      if (error) {
        say(`查詢失敗：${root.AdminUI ? root.AdminUI.errorText(error) : error.message}`);
        return;
      }
      const entries = data || [];
      offset += entries.length;
      moreButton.hidden = entries.length < PAGE_SIZE;
      if (append && entries.length) {
        const list = results.querySelector('.audit-timeline');
        if (list) entries.forEach(entry => list.append(entryNode(entry)));
        else results.replaceChildren(timelineList(entries, '查無紀錄。'));
      } else if (!append) {
        results.replaceChildren(timelineList(entries, '查無紀錄。請放寬篩選條件再試。'));
      }
      say(entries.length ? `已顯示 ${offset} 筆。` : '');
    }

    const runSearch = () => {
      filters = {
        table: tableSelect.value, action: actionSelect.value,
        keyword: keywordInput.value, from: fromInput.value, to: toInput.value
      };
      if (filters.from && filters.to && filters.from >= filters.to) {
        say('結束日期須晚於起始日期。');
        return;
      }
      offset = 0;
      loadedOnce = true;
      say('查詢中…');
      loadPage(generation, false);
    };
    form.addEventListener('submit', event => {
      event.preventDefault();
      runSearch();
      savedViews?.refresh();
    });
    moreButton.addEventListener('click', () => loadPage(generation, true));

    // Saved views (issue #85): filter combinations such as
    // 「財務帳戶的修改」reused during month-end checks. Stored locally
    // per administrator; the keyword is whatever they typed.
    let savedViews = null;
    const render = () => {
      const head = root.AdminUI
        ? root.AdminUI.panelHeader({
          title: '稽核紀錄',
          description: '誰在什麼時候改了財務、主檔與權限。只記錄重要欄位，個資不記錄、帳號只留末四碼；紀錄永久保留、無法修改或刪除。'
        })
        : node('h3', '稽核紀錄');
      const parts = [head, form];
      if (root.AdminSavedViews && profileIdentity) {
        savedViews = root.AdminSavedViews.bar({
          scope: 'audit', userId: profileIdentity, label: '稽核檢視',
          getState: () => ({
            table: tableSelect.value, action: actionSelect.value,
            keyword: keywordInput.value, from: fromInput.value, to: toInput.value
          }),
          applyState: state => {
            tableSelect.value = TABLE_LABELS[state.table] ? state.table : '';
            actionSelect.value = ACTION_LABELS[state.action] ? state.action : '';
            keywordInput.value = String(state.keyword || '').slice(0, 60);
            fromInput.value = /^\d{4}-\d{2}-\d{2}$/.test(state.from || '') ? state.from : '';
            toInput.value = /^\d{4}-\d{2}-\d{2}$/.test(state.to || '') ? state.to : '';
            runSearch();
          }
        });
        parts.push(savedViews.element);
      }
      parts.push(status, results, moreButton);
      panel.replaceChildren(...parts);
    };

    const reset = profile => {
      generation++;
      profileIdentity = profile?.user_id || null;
      loadedOnce = false;
      offset = 0;
      results.replaceChildren();
      moreButton.hidden = true;
      say('');
      const allowed = profile?.approval_status === 'approved' && profile.privacy_consent_at
        && profile.account_role === 'administrator';
      panel.hidden = !allowed;
      if (allowed) {
        render();
        // First search waits until the audit settings group is visible
        // (previously the subtab event, which could also fire while the
        // settings panel itself was hidden during visibility sync).
        if (root.AdminLazy) {
          root.AdminLazy.onPanelFirstOpen('settings-group-audit', 'admin-audit', () => {
            if (!loadedOnce) runSearch();
          });
        }
      } else {
        root.AdminLazy?.cancel('admin-audit');
        panel.replaceChildren();
      }
      root.AdminStructure?.syncSettingsSubtabs();
      // Deep link #settings/audit: admin.js checks subtab visibility
      // before staff-profile-ready unhides this panel, so reopen here.
      if (allowed && !deepLinkOpened) {
        const location = root.AdminStructure?.resolveHash(root.location?.hash);
        if (location?.group === 'settings' && location?.sub === 'audit') {
          deepLinkOpened = true;
          root.AdminStructure.openLocation(location);
        }
      }
    };
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    if (!root.AdminLazy) {
      document.addEventListener('admin-subtab-selected', event => {
        if (event.detail?.group === 'settings' && event.detail?.sub === 'audit'
          && !panel.hidden && !loadedOnce) runSearch();
      });
    }
    let identity;
    client().auth.onAuthStateChange((event, session) => {
      const next = session?.user?.id || null;
      if (event === 'SIGNED_OUT'
        || (profileIdentity ? next !== profileIdentity
          : identity !== undefined && next !== identity)) reset(null);
      identity = next;
    });
  });
})(typeof window !== 'undefined' ? window : globalThis);
