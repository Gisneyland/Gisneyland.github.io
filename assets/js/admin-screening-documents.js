(function (global) {
  'use strict';

  const CASH_NUMBER = /^[A-Za-z0-9-]{1,40}$/;
  const DONOR_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/;
  const trimNumber = value => value.replace(/^[ \t\r\n\f\v]+|[ \t\r\n\f\v]+$/g, '');
  const errors = {
    '22023': '編號格式不符，請確認後再試。',
    '23505': '此現金收據已連結其他問卷。',
    '42501': '目前帳號無權管理此紀錄。',
    'P0002': '找不到此收據或關聯，請確認編號或重新載入。',
    '55000': '收據關聯已變更，請重新載入後再試。'
  };

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(text, type = 'button') {
    const node = element('button', text, 'admin-button secondary');
    node.type = type;
    return node;
  }

  function numberForm(labelText, value, actionText, pattern, save) {
    const form = element('form');
    const label = element('label', labelText);
    const input = element('input');
    input.type = 'text';
    input.maxLength = 40;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.required = true;
    input.value = value || '';
    label.append(input);
    form.append(label, button(actionText, 'submit'));
    form.addEventListener('submit', event => {
      event.preventDefault();
      const number = trimNumber(input.value);
      if (!pattern.test(number)) {
        input.setCustomValidity('請輸入 1–40 個英文字母、數字或半形連字號；捐款收據編號須以英文字母或數字開頭。');
        input.reportValidity();
        return;
      }
      save(number);
    });
    input.addEventListener('input', () => input.setCustomValidity(''));
    return form;
  }

  function cashStatus({ gross, refunded }) {
    if (gross === 0) return '無實收餘額（帳本實收為 NT$0）';
    if (refunded === gross) return '已全額退款';
    if (refunded > 0) return '已部分退款';
    return '帳本已記錄現金實收';
  }

  function lineStatus({ amount, confirmed_at: confirmed, refunded_amount: refunded }) {
    if (!confirmed) return '未確認付款';
    if (refunded === amount) return '已全額退款';
    if (refunded > 0) return '已部分退款';
    return '已確認付款';
  }

  function build(response, profile, isCurrent) {
    if (profile?.account_role !== 'administrator' || profile.approval_status !== 'approved' ||
        !profile.privacy_consent_at || !response?.id || typeof isCurrent !== 'function') return null;
    const client = global.questionnaireSupabase;
    if (!client?.rpc) return null;
    const panel = element('details', null, 'response-section screening-document-links');
    panel.dataset.tab = 'overview';
    panel.open = true;
    const title = element('summary', '收據關聯（僅限管理員）', 'response-section-title');
    const note = element('p', '只連結既有現金收據、登錄既有捐款收據編號，不會開立收據或變更款項。供應商發票不在此登錄；付款狀態以帳本或 LINE Pay 訂單為準。');
    const status = element('p', '正在載入收據關聯。', 'admin-status');
    status.setAttribute('role', 'status');
    const refresh = button('重新載入收據關聯與付款狀態');
    const records = element('fieldset');
    records.hidden = true;
    panel.append(title, note, refresh, status, records);
    const current = () => panel.isConnected && isCurrent();
    const responseId = response.id;
    let busy = false;

    async function read(message = '') {
      const { data, error } = await client.rpc('get_screening_document_links', { p_response_id: responseId });
      if (!current()) return;
      if (error) throw error;
      render(data);
      status.textContent = message;
    }

    async function request(name, parameters, successMessage) {
      if (busy || !current()) return;
      busy = true;
      records.disabled = refresh.disabled = true;
      status.textContent = name ? '正在儲存收據關聯。' : '正在載入收據關聯。';
      let saved = false;
      try {
        if (name) {
          const { error } = await client.rpc(name, { p_response_id: responseId, ...parameters });
          if (!current()) return;
          if (error) throw error;
          saved = true;
        }
        await read(successMessage);
      } catch (error) {
        if (!current()) return;
        if (saved || !name || error?.code === '42501') {
          records.replaceChildren();
          records.hidden = true;
        }
        status.textContent = saved ? '已儲存，但無法重新載入，請使用重新載入按鈕。'
          : errors[error?.code] || (name ? '無法儲存收據關聯，請稍後再試。' : '無法載入收據關聯，請稍後再試。');
      } finally {
        busy = false;
        if (current()) records.disabled = refresh.disabled = false;
      }
    }

    function donorForm(cashReceipt, orderId, reference, targetLabel) {
      const save = number => request('set_screening_donor_receipt_reference', {
        p_cash_receipt: cashReceipt, p_order_id: orderId, p_reference: number
      }, number === null ? '已清除捐款收據編號。' : '已儲存捐款收據編號。');
      const form = numberForm(`${targetLabel}的捐款收據編號`, reference, '儲存捐款收據編號', DONOR_REFERENCE, save);
      if (reference) {
        const remove = button('清除捐款收據編號');
        remove.addEventListener('click', () => save(null));
        form.append(remove);
      }
      return form;
    }

    function render(data) {
      const { cash, line_pay: linePay } = data;
      const cashSection = element('section');
      cashSection.append(element('h4', '現金帳本收據'));
      const link = (expected, receipt) => request('set_screening_cash_document_link', {
        p_expected_receipt: expected, p_cash_receipt: receipt
      }, receipt === null ? '已解除現金收據關聯。' : '已連結既有現金收據。');
      if (cash) {
        cashSection.append(
          element('p', `收據號碼：${cash.receipt}`),
          element('p', `付款狀態：${cashStatus(cash)}｜實收 NT$${cash.gross}｜退款 NT$${cash.refunded}`),
          donorForm(cash.receipt, null, cash.donor_receipt_reference, '現金帳本收據')
        );
        const unlink = button('解除現金收據關聯');
        unlink.addEventListener('click', () => link(cash.receipt, null));
        cashSection.append(element('p', '解除關聯也會清除這筆關聯上的捐款收據編號，現金帳本不受影響。'), unlink);
      } else {
        cashSection.append(element('p', '尚未連結現金帳本收據。'),
          numberForm('既有現金收據號碼', '', '連結現金收據', CASH_NUMBER,
            number => link(null, number.toUpperCase())));
      }
      const lineSection = element('section');
      lineSection.append(element('h4', 'LINE Pay 訂單收據'));
      if (!linePay.length) lineSection.append(element('p', '這筆問卷沒有 LINE Pay 訂單。'));
      for (const order of linePay) {
        const kind = order.kind === 'hiv' ? 'HIV' : '梅毒';
        lineSection.append(
          element('p', `${kind}｜付款狀態：${lineStatus(order)}｜訂單 NT$${order.amount}｜退款 NT$${order.refunded_amount}`),
          donorForm(null, order.id, order.donor_receipt_reference, `${kind} LINE Pay 訂單`)
        );
      }
      records.replaceChildren(cashSection, lineSection);
      records.hidden = false;
    }

    refresh.addEventListener('click', () => request());
    // The caller attaches the node and opens the response dialog synchronously.
    queueMicrotask(() => request());
    return panel;
  }

  global.ScreeningDocuments = Object.freeze({ build });
})(window);
