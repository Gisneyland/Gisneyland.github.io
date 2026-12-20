(function (global) {
  'use strict';
  // 公開表單渲染：/forms/?slug=xxx 依 slug 載入已發布表單定義並渲染，
  // 送出走 Edge Function submit-form（anon 無法直接寫 form_submissions）。
  // 其他頁面（如活動頁）放 <div data-form-slug="xxx"></div> 即可嵌入。
  // 無 slug 時列出全部已發布表單入口。
  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function fieldControl(field, idPrefix) {
    const wrap = el('div', '', 'public-form-field');
    const id = `${idPrefix}-${field.key}`;
    if (field.type === 'radio' || field.type === 'checkbox') {
      const fieldset = el('fieldset', '', 'public-form-fieldset');
      const legend = el('legend', field.label + (field.required ? '（必填）' : ''));
      fieldset.append(legend);
      field.options.forEach((option, index) => {
        const optionId = `${id}-${index}`;
        const label = el('label', '', 'public-form-choice');
        label.htmlFor = optionId;
        const input = document.createElement('input');
        input.type = field.type;
        input.id = optionId;
        input.name = field.key;
        input.value = option;
        label.append(input, document.createTextNode(option));
        fieldset.append(label);
      });
      wrap.append(fieldset);
    } else {
      const label = el('label', field.label + (field.required ? '（必填）' : ''));
      label.htmlFor = id;
      let control;
      if (field.type === 'textarea') {
        control = document.createElement('textarea');
        control.rows = 4;
        control.maxLength = 4000;
      } else if (field.type === 'select') {
        control = document.createElement('select');
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = '請選擇';
        control.append(placeholder);
        field.options.forEach(optionText => {
          const option = document.createElement('option');
          option.value = optionText;
          option.textContent = optionText;
          control.append(option);
        });
      } else {
        control = document.createElement('input');
        control.type = { date: 'date', phone: 'tel', email: 'email' }[field.type] || 'text';
        control.maxLength = 500;
        if (field.type === 'phone') control.autocomplete = 'tel';
        if (field.type === 'email') control.autocomplete = 'email';
      }
      control.id = id;
      control.name = field.key;
      if (field.required) control.required = true;
      if (field.help) control.setAttribute('aria-describedby', `${id}-help`);
      wrap.append(label, control);
    }
    if (field.help) {
      const help = el('p', field.help, 'public-form-help');
      help.id = `${id}-help`;
      wrap.append(help);
    }
    const error = el('p', '', 'public-form-error');
    error.id = `${id}-error`;
    error.setAttribute('role', 'alert');
    error.hidden = true;
    wrap.append(error);
    return wrap;
  }

  function collectAnswers(formEl, fields) {
    const answers = {};
    fields.forEach(field => {
      if (field.type === 'checkbox') {
        answers[field.key] = [...formEl.querySelectorAll(`input[name="${field.key}"]:checked`)]
          .map(input => input.value);
      } else if (field.type === 'radio') {
        answers[field.key] = formEl.querySelector(`input[name="${field.key}"]:checked`)?.value || '';
      } else {
        answers[field.key] = formEl.elements[field.key]?.value || '';
      }
    });
    return answers;
  }

  function showErrors(formEl, idPrefix, errors) {
    let first = null;
    Object.entries(errors || {}).forEach(([key, message]) => {
      const error = document.getElementById(`${idPrefix}-${key}-error`);
      if (error) {
        error.textContent = message;
        error.hidden = false;
        first = first || error;
      }
    });
    first?.scrollIntoView({ block: 'center' });
  }

  async function renderForm(container, slug) {
    const model = global.FormModel;
    const supabase = global.questionnaireSupabase;
    container.replaceChildren(el('p', '表單載入中…', 'public-form-status'));
    if (!model || !supabase) {
      container.replaceChildren(el('p',
        global.SUPABASE_PREVIEW_DISABLED
          ? '此測試預覽環境未連接資料服務，表單資料不會載入或送出。'
          : '表單暫時無法載入，請來電 03-5237969 或透過 LINE（帳號：gisneyland）聯絡我們。',
        'public-form-status'));
      return;
    }
    const { data: form, error } = await supabase.from('forms')
      .select('id, slug, title, description, fields, status, success_message')
      .eq('slug', slug).eq('status', 'published').maybeSingle();
    if (error || !form) {
      container.replaceChildren(
        el('h2', '這份表單目前未開放'),
        el('p', '表單可能已關閉或連結不正確。如需協助，請來電 03-5237969 或透過 LINE（帳號：gisneyland）聯絡我們。')
      );
      return;
    }
    const fields = model.normalizeFields(form.fields);
    const idPrefix = `form-${form.slug}`;
    const formEl = el('form', '', 'public-form');
    formEl.noValidate = true;
    formEl.append(el('h2', form.title));
    if (form.description) formEl.append(el('p', form.description, 'public-form-description'));
    fields.forEach(field => formEl.append(fieldControl(field, idPrefix)));
    // Honeypot：真人看不到、輔助科技也略過的欄位，機器填了會被靜默丟棄。
    const honeypot = document.createElement('input');
    honeypot.type = 'text';
    honeypot.name = 'website';
    honeypot.tabIndex = -1;
    honeypot.autocomplete = 'off';
    honeypot.setAttribute('aria-hidden', 'true');
    honeypot.className = 'public-form-honeypot';
    const status = el('p', '', 'public-form-status');
    status.setAttribute('role', 'status');
    status.hidden = true;
    const submit = el('button', '送出', 'public-form-submit');
    submit.type = 'submit';
    formEl.append(honeypot, status, submit);
    formEl.addEventListener('submit', async event => {
      event.preventDefault();
      formEl.querySelectorAll('.public-form-error').forEach(node => { node.hidden = true; });
      const answers = collectAnswers(formEl, fields);
      const validation = model.validateAnswers(fields, answers);
      if (!validation.ok) {
        showErrors(formEl, idPrefix, validation.errors);
        status.textContent = '有些欄位需要修正，請檢查紅字提示。';
        status.hidden = false;
        return;
      }
      submit.disabled = true;
      submit.textContent = '送出中…';
      status.hidden = true;
      let { data, error: invokeError } = await supabase.functions.invoke('submit-form', {
        body: { slug: form.slug, answers: validation.answers, website: honeypot.value }
      });
      // 非 2xx 時 supabase-js 把回應放在 error.context，取出伺服器訊息。
      if (invokeError && !data && invokeError.context?.json) {
        data = await invokeError.context.json().catch(() => null);
      }
      submit.disabled = false;
      submit.textContent = '送出';
      if (invokeError || !data || data.code !== 'submitted') {
        if (data?.errors) showErrors(formEl, idPrefix, data.errors);
        status.textContent = data?.message
          || '送出失敗，請稍後再試，或來電 03-5237969 聯絡我們。';
        status.hidden = false;
        return;
      }
      container.replaceChildren(
        el('h2', '已收到，謝謝你！'),
        el('p', data.message || form.success_message || '工作人員會盡快與你聯絡。')
      );
      container.scrollIntoView({ block: 'start' });
    });
    container.replaceChildren(formEl);
  }

  async function renderList(container) {
    const supabase = global.questionnaireSupabase;
    container.replaceChildren(el('p', '載入中…', 'public-form-status'));
    if (!supabase) {
      container.replaceChildren(el('p',
        global.SUPABASE_PREVIEW_DISABLED
          ? '此測試預覽環境未連接資料服務，表單清單不會載入。'
          : '目前無法載入表單清單，請來電 03-5237969 聯絡我們。'));
      return;
    }
    const { data, error } = await supabase.from('forms')
      .select('slug, title, description').eq('status', 'published')
      .order('created_at', { ascending: true });
    if (error || !data?.length) {
      container.replaceChildren(el('p',
        '目前沒有開放填寫的表單。如需預約或洽詢，請來電 03-5237969 或透過 LINE（帳號：gisneyland）聯絡我們。'));
      return;
    }
    const list = el('div', '', 'public-form-list');
    data.forEach(form => {
      const card = el('article', '', 'detail-card');
      const link = el('a', form.title);
      link.href = `?slug=${encodeURIComponent(form.slug)}`;
      const heading = el('h3');
      heading.append(link);
      card.append(heading);
      if (form.description) card.append(el('p', form.description));
      list.append(card);
    });
    container.replaceChildren(list);
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-form-slug]').forEach(container => {
      renderForm(container, container.dataset.formSlug);
    });
    const root = document.getElementById('public-form-root');
    if (root) {
      const slug = new URLSearchParams(global.location.search).get('slug');
      if (slug) renderForm(root, slug);
      else renderList(root);
    }
  });

  global.PublicForm = { renderForm, renderList };
})(window);
