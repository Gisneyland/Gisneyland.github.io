(function (global) {
  'use strict';
  // 表單管理純函數（欄位定義正規化、答案驗證、CSV 匯出）。
  // 後台編輯器、公開表單頁共用；Edge Function submit-form 有一份
  // 等價的伺服器端驗證（Deno 無法直接載入瀏覽器 JS），改規則時兩邊同步。
  const FIELD_TYPES = ['text', 'textarea', 'select', 'radio', 'checkbox', 'date', 'phone', 'email'];
  const CHOICE_TYPES = ['select', 'radio', 'checkbox'];
  const FORM_STATUSES = ['draft', 'published', 'closed'];
  const SUBMISSION_STATUSES = ['new', 'processing', 'done', 'archived'];
  const MAX_FIELDS = 40;
  const MAX_OPTIONS = 30;
  const MAX_LABEL_LENGTH = 120;
  const MAX_TEXT_LENGTH = 500;
  const MAX_TEXTAREA_LENGTH = 4000;
  const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
  const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const PHONE_PATTERN = /^[+0-9][0-9\s\-()]{5,24}$/;
  const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

  const STATUS_LABELS = { draft: '草稿', published: '已發布', closed: '已關閉' };
  const SUBMISSION_STATUS_LABELS = {
    new: '新收件', processing: '處理中', done: '已完成', archived: '已封存'
  };
  const FIELD_TYPE_LABELS = {
    text: '短文字', textarea: '長文字', select: '下拉選單', radio: '單選',
    checkbox: '多選', date: '日期', phone: '電話', email: '電子郵件'
  };

  function cleanText(value, maxLength) {
    return String(value ?? '').trim().slice(0, maxLength);
  }

  // 正規化單一欄位定義；不合法回傳 null（呼叫端決定略過或報錯）。
  function normalizeField(raw, index) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const type = FIELD_TYPES.includes(raw.type) ? raw.type : null;
    const label = cleanText(raw.label, MAX_LABEL_LENGTH);
    if (!type || !label) return null;
    let key = cleanText(raw.key, 40).toLowerCase();
    if (!FIELD_KEY_PATTERN.test(key)) key = `field_${(index ?? 0) + 1}`;
    const field = {
      key,
      label,
      type,
      required: raw.required === true,
      help: cleanText(raw.help, 300)
    };
    if (CHOICE_TYPES.includes(type)) {
      const options = (Array.isArray(raw.options) ? raw.options : [])
        .map(option => cleanText(option, MAX_LABEL_LENGTH))
        .filter(Boolean)
        .slice(0, MAX_OPTIONS);
      field.options = [...new Set(options)];
      if (!field.options.length) return null;
    }
    return field;
  }

  function normalizeFields(raw) {
    const fields = [];
    const seen = new Set();
    (Array.isArray(raw) ? raw : []).slice(0, MAX_FIELDS).forEach((item, index) => {
      const field = normalizeField(item, index);
      if (!field || seen.has(field.key)) return;
      seen.add(field.key);
      fields.push(field);
    });
    return fields;
  }

  // 儲存前檢查表單定義；回傳錯誤訊息陣列（空陣列 = 可儲存）。
  function validateDefinition(definition) {
    const errors = [];
    const slug = cleanText(definition?.slug, 64);
    if (!SLUG_PATTERN.test(slug)) errors.push('網址代稱需為 2–64 字元的小寫英數字與連字號，且以英數字開頭。');
    if (!cleanText(definition?.title, 200)) errors.push('請填寫表單標題。');
    if (!FORM_STATUSES.includes(definition?.status)) errors.push('表單狀態不正確。');
    const rawFields = Array.isArray(definition?.fields) ? definition.fields : [];
    if (!rawFields.length) errors.push('至少需要一個欄位。');
    if (rawFields.length > MAX_FIELDS) errors.push(`欄位最多 ${MAX_FIELDS} 個。`);
    const keys = new Set();
    rawFields.forEach((raw, index) => {
      const field = normalizeField(raw, index);
      if (!field) {
        errors.push(`第 ${index + 1} 個欄位不完整（需標題與類型，選項型需至少一個選項）。`);
        return;
      }
      if (keys.has(field.key)) errors.push(`欄位代碼「${field.key}」重複。`);
      keys.add(field.key);
    });
    return errors;
  }

  function isEmptyAnswer(value) {
    return value === undefined || value === null
      || (typeof value === 'string' && value.trim() === '')
      || (Array.isArray(value) && value.length === 0);
  }

  // 依欄位定義驗證答案；只保留定義內的欄位（丟棄未知鍵），
  // 回傳 { ok, errors: {key: message}, answers: cleaned }。
  function validateAnswers(fields, rawAnswers) {
    const errors = {};
    const answers = {};
    const source = rawAnswers && typeof rawAnswers === 'object' && !Array.isArray(rawAnswers)
      ? rawAnswers : {};
    normalizeFields(fields).forEach(field => {
      const value = source[field.key];
      if (isEmptyAnswer(value)) {
        if (field.required) errors[field.key] = `請填寫「${field.label}」。`;
        return;
      }
      if (field.type === 'checkbox') {
        if (!Array.isArray(value)) {
          errors[field.key] = `「${field.label}」格式不正確。`;
          return;
        }
        const picked = [...new Set(value.map(item => cleanText(item, MAX_LABEL_LENGTH)))];
        if (picked.some(item => !field.options.includes(item))) {
          errors[field.key] = `「${field.label}」包含不允許的選項。`;
          return;
        }
        answers[field.key] = picked;
        return;
      }
      if (typeof value !== 'string') {
        errors[field.key] = `「${field.label}」格式不正確。`;
        return;
      }
      const text = value.trim();
      const maxLength = field.type === 'textarea' ? MAX_TEXTAREA_LENGTH : MAX_TEXT_LENGTH;
      if (text.length > maxLength) {
        errors[field.key] = `「${field.label}」最多 ${maxLength} 字。`;
        return;
      }
      if (CHOICE_TYPES.includes(field.type) && !field.options.includes(text)) {
        errors[field.key] = `「${field.label}」包含不允許的選項。`;
        return;
      }
      if (field.type === 'email' && !EMAIL_PATTERN.test(text)) {
        errors[field.key] = `「${field.label}」需為有效的電子郵件。`;
        return;
      }
      if (field.type === 'phone' && !PHONE_PATTERN.test(text)) {
        errors[field.key] = `「${field.label}」需為有效的電話號碼。`;
        return;
      }
      if (field.type === 'date') {
        const parsed = DATE_PATTERN.test(text) ? new Date(`${text}T00:00:00Z`) : null;
        if (!parsed || Number.isNaN(parsed.getTime())
          || parsed.toISOString().slice(0, 10) !== text) {
          errors[field.key] = `「${field.label}」需為有效日期。`;
          return;
        }
      }
      answers[field.key] = text;
    });
    return { ok: Object.keys(errors).length === 0, errors, answers };
  }

  // CSV 公式注入防護：開頭為 = + - @（含前置空白/Tab/CR）時加單引號，
  // 與 admin-response-format 的 csvCell 同規則。
  function csvCell(value) {
    const text = Array.isArray(value) ? value.join('、') : String(value ?? '');
    const safeText = /^[\t\r ]*[=+\-@]/.test(text) ? `'${text}` : text;
    return `"${safeText.replaceAll('"', '""')}"`;
  }

  function submissionsToCsv(fields, submissions) {
    const normalized = normalizeFields(fields);
    const header = ['收件時間', '狀態', ...normalized.map(field => field.label)];
    const lines = [header.map(csvCell).join(',')];
    (submissions || []).forEach(submission => {
      const answers = submission.answers || {};
      lines.push([
        submission.submitted_at || '',
        SUBMISSION_STATUS_LABELS[submission.status] || submission.status || '',
        ...normalized.map(field => answers[field.key] ?? '')
      ].map(csvCell).join(','));
    });
    return lines.join('\r\n');
  }

  global.FormModel = {
    FIELD_TYPES, CHOICE_TYPES, FORM_STATUSES, SUBMISSION_STATUSES,
    MAX_FIELDS, MAX_OPTIONS, SLUG_PATTERN, FIELD_KEY_PATTERN,
    STATUS_LABELS, SUBMISSION_STATUS_LABELS, FIELD_TYPE_LABELS,
    normalizeField, normalizeFields, validateDefinition, validateAnswers,
    csvCell, submissionsToCsv
  };
})(typeof window !== 'undefined' ? window : globalThis);
