(function (root) {
  const status = (element, text) => { element.textContent = text; };

  document.addEventListener('DOMContentLoaded', async () => {
    const form = document.getElementById('attendance-form');
    const output = document.getElementById('attendance-status');
    const client = root.questionnaireSupabase;
    if (!form || !output || !client) return;
    const token = new URLSearchParams(location.search).get('t');
    const submit = form.querySelector('button[type="submit"]');
    const pad = root.SignaturePad.create(form.querySelector('canvas'));
    form.querySelector('[data-clear-signature]').addEventListener('click', () => pad.clear());
    form.hidden = true;
    if (!token) return status(output, '請掃描現場提供的簽到 QR Code。');

    const { data, error } = await client.rpc('get_attendance_entry', { p_token: token });
    const entry = data?.[0];
    if (error || !entry) return status(output, '找不到此簽到入口，請改用現場紙本簽到。');
    document.getElementById('attendance-event').textContent = `${entry.title}（${entry.occurrence_date}）`;
    if (!entry.is_open) return status(output, '目前不在簽到時間內，請改用現場紙本簽到。');
    form.hidden = false;

    const requestId = crypto.randomUUID();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled || !form.reportValidity()) return;
      submit.disabled = true;
      status(output, '送出中…');
      const { error: failure } = await client.rpc('submit_event_attendance', {
        p_token: token,
        p_name: form.elements.name.value,
        p_organization: form.elements.organization.value,
        p_signature: pad.toDataURL(),
        p_request_id: requestId
      });
      if (failure) {
        submit.disabled = false;
        if (failure.code === '23505') {
          form.reset();
          pad.clear();
          form.hidden = true;
          return status(output, '此姓名與單位已簽到過，無需重複簽到。');
        }
        if (failure.code === '53400') return status(output, '目前簽到人數過多，請稍候幾秒再按送出。');
        return status(output, '簽到未成功，可能已超過簽到時間；請改用紙本簽到。');
      }
      // Shared devices must not keep the previous attendee's data.
      form.reset();
      pad.clear();
      form.hidden = true;
      status(output, '簽到完成，謝謝。下一位請重新整理頁面。');
    });
  });
})(window);
