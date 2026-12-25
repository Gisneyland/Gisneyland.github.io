(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // 付款查證與紀錄對帳：LINE Pay 訂單查詢/瀏覽、紀錄付款對帳面板。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { formatDate, formatTaipeiDateTime, getTaipeiParts, isCurrentDialog, responseDetails,
      showStatus } = ctx;
    function canReconcilePayments(profile) {
      return profile?.account_role === 'administrator'
        && profile.approval_status === 'approved' && Boolean(profile.privacy_consent_at);
    }

    function paymentOrderQuery() {
      return window.questionnaireSupabase.from('screening_payment_orders')
        .select('id,kind,amount,currency,method_label,transaction_id,confirmed_at,refunded_amount,last_checked_at,created_at');
    }

    function initializePaymentOrderLookup() {
      const panel = document.getElementById('payment-order-lookup');
      const form = document.getElementById('payment-order-lookup-form');
      const input = document.getElementById('payment-order-lookup-id');
      const status = document.getElementById('payment-order-lookup-status');
      const list = document.getElementById('payment-order-lookup-result');
      const browse = initializePaymentOrderBrowse(panel);
      let generation = 0;

      function clearResult() {
        generation++;
        list.replaceChildren();
        status.textContent = '';
        status.hidden = true;
      }

      input.addEventListener('input', clearResult);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const userId = ctx.activeUser?.id;
        if (panel.hidden || !userId || !window.StaffAccess.canAccess(ctx.activeStaffProfile, 'accounting.read')) return;
        clearResult();
        const lookup = generation;
        const isCurrent = () => lookup === generation && !panel.hidden
          && userId === ctx.activeUser?.id && window.StaffAccess.canAccess(ctx.activeStaffProfile, 'accounting.read');
        const orderId = input.value.trim().toLowerCase();
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(orderId)) {
          showStatus(status, '請輸入完整的付款訂單 UUID。', true);
          return;
        }
        const readOrder = () => window.questionnaireSupabase.rpc('get_accounting_payment_order', { p_order_id: orderId });
        showStatus(status, '正在查詢付款訂單。');
        try {
          const { data, error } = await readOrder();
          if (!isCurrent()) return;
          if (error) throw error;
          if (!data) {
            showStatus(status, '查無此付款訂單。請確認輸入的是訂單 UUID，而非交易編號。');
            return;
          }
          appendPaymentOrder(list, data, { isCurrent, readOrder, accounting: true, onUpdated: browse.invalidateSummary });
          status.hidden = true;
        } catch {
          if (isCurrent()) showStatus(status, '無法查詢付款訂單，請稍後再試。', true);
        }
      });

      return (allowed, accountChanged = false) => {
        panel.hidden = !allowed;
        browse.setAccess(allowed, accountChanged);
        if (!allowed || accountChanged) {
          clearResult();
          input.value = '';
          panel.open = false;
        }
      };
    }

    function initializePaymentOrderBrowse(panel) {
      const form = document.getElementById('payment-order-browse-form');
      const start = document.getElementById('payment-order-browse-start');
      const end = document.getElementById('payment-order-browse-end');
      const orderState = document.getElementById('payment-order-browse-state');
      const status = document.getElementById('payment-order-browse-status');
      const summary = document.getElementById('payment-order-browse-summary');
      const list = document.getElementById('payment-order-browse-result');
      const next = document.getElementById('payment-order-browse-next');
      let generation = 0;
      let filters;
      let cursor;
      let page = 0;

      function clear() {
        generation++;
        filters = cursor = null;
        page = 0;
        list.replaceChildren();
        status.textContent = summary.textContent = '';
        status.hidden = summary.hidden = next.hidden = true;
        next.disabled = false;
      }

      function invalidateSummary() {
        if ((!page && !next.disabled) || !filters) return;
        cursor = null;
        next.hidden = true;
        summary.hidden = true;
        // Ignore any pending browse response taken before reconciliation.
        if (next.disabled) {
          generation++;
          next.disabled = false;
        }
        showStatus(status, '對帳後，訂單狀態及合計可能已變更。請重新查詢以更新列表及合計。');
      }

      async function loadPage() {
        const userId = ctx.activeUser?.id;
        if (!filters || panel.hidden || !userId || !window.StaffAccess.canAccess(ctx.activeStaffProfile, 'accounting.read')) return;
        const request = ++generation;
        const isCurrent = () => request === generation && !panel.hidden
          && userId === ctx.activeUser?.id && window.StaffAccess.canAccess(ctx.activeStaffProfile, 'accounting.read');
        list.replaceChildren();
        summary.hidden = true;
        next.disabled = true;
        showStatus(status, '正在查詢 LINE Pay 訂單。');
        try {
          const { data, error } = await window.questionnaireSupabase.rpc('list_accounting_payment_orders', {
            ...filters,
            p_before_created_at: cursor?.created_at ?? null,
            p_before_id: cursor?.id ?? null
          });
          if (!isCurrent()) return;
          if (error) throw error;
          const { orders, summary: totals, next_cursor: nextCursor } = data;
          summary.textContent = `全部符合條件（不限本頁）：${totals.order_count} 筆｜待確認 ${totals.pending_count} 筆（不計入已收）｜已確認收款 TWD ${totals.confirmed_gross}｜累計退款 TWD ${totals.refunded_total}｜淨額 TWD ${totals.net}`;
          summary.hidden = false;
          page++;
          cursor = nextCursor;
          next.hidden = !cursor;
          for (const order of orders) {
            appendPaymentOrder(list, order, {
              isCurrent,
              readOrder: () => window.questionnaireSupabase.rpc('get_accounting_payment_order', { p_order_id: order.id }),
              accounting: true,
              onUpdated: invalidateSummary
            });
          }
          showStatus(status, orders.length ? `第 ${page} 頁，顯示 ${orders.length} 筆。`
            : page === 1 ? '沒有符合條件的訂單。可放寬日期範圍或清除篩選再查。' : '沒有更多符合條件的訂單；資料可能已更新。');
        } catch {
          if (isCurrent()) showStatus(status, '無法載入 LINE Pay 訂單，請稍後再試。', true);
        } finally {
          if (isCurrent()) next.disabled = false;
        }
      }

      form.addEventListener('input', clear);
      form.addEventListener('submit', event => {
        event.preventDefault();
        clear();
        const days = (Date.parse(`${end.value}T00:00:00Z`) - Date.parse(`${start.value}T00:00:00Z`)) / 86400000;
        if (!Number.isInteger(days) || days < 0 || days > 30) {
          showStatus(status, '請選擇有效的日期範圍，最多 31 天（含起訖日）。', true);
          return;
        }
        filters = { p_start_day: start.value, p_end_day: end.value, p_status: orderState.value };
        return loadPage();
      });
      next.addEventListener('click', () => {
        if (cursor && !next.disabled) return loadPage();
      });

      function setAccess(allowed, accountChanged) {
        if (!allowed || accountChanged) {
          clear();
          start.value = end.value = '';
          orderState.value = 'all';
        }
        if (allowed && !start.value && !end.value) {
          const { year, month, day } = getTaipeiParts();
          start.value = end.value = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }
      }
      return { setAccess, invalidateSummary };
    }

    function buildPaymentReconciliation() {
      if (!canReconcilePayments(ctx.activeStaffProfile)) return null;
      const panel = document.createElement('details');
      panel.className = 'response-section payment-reconciliation';
      panel.dataset.tab = 'overview';
      panel.open = true;
      const heading = document.createElement('summary');
      heading.className = 'response-section-title';
      heading.textContent = '付款對帳（僅限管理員）';
      const note = document.createElement('p');
      note.textContent = '對帳只查詢付款平台並更新紀錄，不會請款或退款。';
      const status = document.createElement('p');
      status.className = 'admin-status';
      status.setAttribute('role', 'status');
      status.textContent = '正在載入付款紀錄。';
      const list = document.createElement('dl');
      list.className = 'response-details';
      panel.append(heading, note, status, list);
      return panel;
    }

    async function loadPaymentReconciliation(response, panel) {
      const [, , status, list] = panel.children;
      const userId = ctx.activeUser?.id;
      // The panel identity also changes when the same response is reopened or re-rendered.
      const isCurrent = () => Boolean(userId) && userId === ctx.activeUser?.id
        && canReconcilePayments(ctx.activeStaffProfile) && isCurrentDialog(response) && panel.parentElement === responseDetails;
      if (!isCurrent()) return;
      const orderQuery = () => paymentOrderQuery().eq('response_id', response.id);
      try {
        // One order per screening kind; only read orders belonging to this response.
        const { data, error } = await orderQuery().order('created_at', { ascending: false });
        if (!isCurrent()) return;
        if (error) throw error;
        if (!data?.length) {
          showStatus(status, '沒有可查閱的付款紀錄。問卷中的捐款填報不代表已付款。');
          return;
        }
        data.forEach(order => appendPaymentOrder(list, order, {
          isCurrent,
          readOrder: () => orderQuery().eq('id', order.id).single()
        }));
        status.hidden = true;
      } catch {
        if (isCurrent()) showStatus(status, '無法載入付款紀錄，請確認權限或重新開啟紀錄。', true);
      }
    }

    function appendPaymentOrder(list, order, { isCurrent, readOrder, accounting = false, onUpdated }) {
      const orderId = order.id;
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      const summary = document.createElement('p');
      const reconcile = document.createElement('button');
      reconcile.type = 'button';
      reconcile.className = 'admin-button secondary';
      reconcile.textContent = '查詢並對帳';
      function render(current) {
        term.textContent = accounting ? 'LINE Pay' : current.kind === 'hiv' ? 'HIV' : current.kind === 'syphilis' ? '梅毒' : '已解除問卷關聯';
        reconcile.setAttribute('aria-label', `查詢並對帳：${accounting ? orderId : term.textContent}`);
        renderPaymentOrder(summary, current, accounting);
      }
      render(order);
      const orderStatus = document.createElement('p');
      orderStatus.className = 'admin-status';
      orderStatus.setAttribute('role', 'status');
      orderStatus.hidden = true;
      reconcile.addEventListener('click', async () => {
        if (!isCurrent() || reconcile.disabled) return;
        reconcile.disabled = true;
        showStatus(orderStatus, '正在查詢付款平台。');
        try {
          const { data: result, error: invokeError } = await window.questionnaireSupabase.functions.invoke('screening-payments', {
            method: 'POST',
            body: { action: 'reconcile', order_id: orderId }
          });
          if (!isCurrent()) return;
          if (invokeError) {
            showStatus(orderStatus, '無法完成付款對帳，請稍後再查詢。', true);
            return;
          }
          if (!['throttled', 'unstarted'].includes(result?.status)) {
            window.AdminRpcCache?.invalidate('get_reconciliation_overview');
            onUpdated?.();
          }
          const { data: updated, error: readError } = await readOrder();
          if (!isCurrent()) return;
          if (readError || !updated) {
            showStatus(orderStatus, '已送出對帳查詢，但無法重新載入付款紀錄，請重新查詢此訂單。', true);
            return;
          }
          render(updated);
          if (result?.status === 'throttled') {
            showStatus(orderStatus, '此筆付款剛查詢過，請稍後再試。');
          } else if (result?.status === 'unstarted') {
            showStatus(orderStatus, '此筆付款尚未開始。');
          } else if (result?.status === 'unresolved') {
            showStatus(orderStatus, '付款平台尚未提供可確認的結果；若仍待確認，請勿視為已付款。');
          } else {
            showStatus(orderStatus, '已更新對帳結果。');
          }
        } catch {
          if (isCurrent()) showStatus(orderStatus, '無法更新付款對帳結果，請稍後再查詢。', true);
        } finally {
          if (isCurrent()) reconcile.disabled = false;
        }
      });
      description.append(summary, reconcile, orderStatus);
      list.append(term, description);
    }

    function renderPaymentOrder(summary, order, accounting) {
      const confirmed = Boolean(order.confirmed_at);
      const refunded = order.refunded_amount;
      const displayDate = accounting
        ? value => `${formatTaipeiDateTime(value).replace('T', ' ')}（台灣時間）`
        : formatDate;
      const state = document.createElement('strong');
      if (refunded > 0) state.textContent = refunded >= order.amount ? '已全額退款' : '已部分退款';
      else state.textContent = confirmed ? '已確認付款' : '待確認（不視為已付款）';
      const details = [
        `方式：${accounting ? 'LINE Pay' : order.method_label || '—'}`,
        `金額：${order.currency} ${order.amount}`,
        `退款金額：TWD ${Number.isInteger(refunded) ? refunded : '—'}`,
        `訂單 UUID：${order.id}`,
        `交易編號：${order.transaction_id ?? '—'}`,
        `建立時間：${order.created_at ? displayDate(order.created_at) : '—'}`,
        `最近對帳時間：${order.last_checked_at ? displayDate(order.last_checked_at) : '—'}`
      ];
      if (accounting) details.push(`收據編號：${order.donor_receipt_reference ?? '—'}`);
      if (confirmed) details.push(`確認時間：${displayDate(order.confirmed_at)}`);
      summary.replaceChildren(state, `｜${details.join('｜')}`);
    }
    Object.assign(ctx, {
      appendPaymentOrder, buildPaymentReconciliation, canReconcilePayments, initializePaymentOrderBrowse, initializePaymentOrderLookup, loadPaymentReconciliation, paymentOrderQuery, renderPaymentOrder
    });
  }

  global.AdminResponsePayments = { register };
})(window);
