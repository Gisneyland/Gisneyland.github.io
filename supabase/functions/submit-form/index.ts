import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// 公開表單收件（表單管理）：驗證表單已發布、欄位必填/型別/長度，
// honeypot + 頻率限制基本防濫用，service_role 寫入 form_submissions。
// anon 對 form_submissions 無任何權限，公開送出一律經本函式。
// Deploy with JWT verification disabled (verify_jwt = false)，
// 需在 .github/workflows/deploy-functions.yml 的 no-verify-jwt 清單
// 加入 submit-form（workflow 檔需手動修改，見 PR 說明）。
// 驗證規則與 assets/js/form-model.js 等價，改規則時兩邊同步。

const allowedOrigins = new Set([
  'https://gisneyland.github.io',
  'http://127.0.0.1:4000',
  'http://localhost:4000'
]);

const FIELD_TYPES = new Set(['text', 'textarea', 'select', 'radio', 'checkbox', 'date', 'phone', 'email']);
const CHOICE_TYPES = new Set(['select', 'radio', 'checkbox']);
const MAX_BODY_BYTES = 64_000;
const RATE_LIMIT_PER_IP = 5; // 同一 IP 雜湊、同一表單、10 分鐘內
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_PER_FORM = 30; // 同一表單 1 分鐘內總量（防分散灌爆）
const FORM_WINDOW_MS = 60 * 1000;

function headers(origin: string | null) {
  return {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    ...(origin && allowedOrigins.has(origin) ? { 'Access-Control-Allow-Origin': origin } : {}),
    'Content-Type': 'application/json',
    'Vary': 'Origin'
  };
}

function jsonResponse(body: Record<string, unknown>, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: headers(origin) });
}

type FieldDef = {
  key: string; label: string; type: string; required: boolean; options?: string[];
};

function normalizeFields(raw: unknown): FieldDef[] {
  if (!Array.isArray(raw)) return [];
  const fields: FieldDef[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const type = typeof record.type === 'string' && FIELD_TYPES.has(record.type) ? record.type : '';
    const label = typeof record.label === 'string' ? record.label.trim().slice(0, 120) : '';
    const key = typeof record.key === 'string' ? record.key.trim().toLowerCase() : '';
    if (!type || !label || !/^[a-z][a-z0-9_]{0,39}$/.test(key) || seen.has(key)) continue;
    const field: FieldDef = { key, label, type, required: record.required === true };
    if (CHOICE_TYPES.has(type)) {
      const options = (Array.isArray(record.options) ? record.options : [])
        .filter((option): option is string => typeof option === 'string')
        .map(option => option.trim().slice(0, 120))
        .filter(Boolean)
        .slice(0, 30);
      field.options = [...new Set(options)];
      if (!field.options.length) continue;
    }
    seen.add(key);
    fields.push(field);
  }
  return fields;
}

function validateAnswers(fields: FieldDef[], raw: unknown) {
  const errors: Record<string, string> = {};
  const answers: Record<string, string | string[]> = {};
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown> : {};
  for (const field of fields) {
    const value = source[field.key];
    const empty = value === undefined || value === null
      || (typeof value === 'string' && value.trim() === '')
      || (Array.isArray(value) && value.length === 0);
    if (empty) {
      if (field.required) errors[field.key] = `請填寫「${field.label}」。`;
      continue;
    }
    if (field.type === 'checkbox') {
      if (!Array.isArray(value)) {
        errors[field.key] = `「${field.label}」格式不正確。`;
        continue;
      }
      const picked = [...new Set(value.map(item => String(item ?? '').trim().slice(0, 120)))];
      if (picked.some(item => !field.options?.includes(item))) {
        errors[field.key] = `「${field.label}」包含不允許的選項。`;
        continue;
      }
      answers[field.key] = picked;
      continue;
    }
    if (typeof value !== 'string') {
      errors[field.key] = `「${field.label}」格式不正確。`;
      continue;
    }
    const text = value.trim();
    const maxLength = field.type === 'textarea' ? 4000 : 500;
    if (text.length > maxLength) {
      errors[field.key] = `「${field.label}」最多 ${maxLength} 字。`;
      continue;
    }
    if (CHOICE_TYPES.has(field.type) && !field.options?.includes(text)) {
      errors[field.key] = `「${field.label}」包含不允許的選項。`;
      continue;
    }
    if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
      errors[field.key] = `「${field.label}」需為有效的電子郵件。`;
      continue;
    }
    if (field.type === 'phone' && !/^[+0-9][0-9\s\-()]{5,24}$/.test(text)) {
      errors[field.key] = `「${field.label}」需為有效的電話號碼。`;
      continue;
    }
    if (field.type === 'date') {
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
      if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
        errors[field.key] = `「${field.label}」需為有效日期。`;
        continue;
      }
    }
    answers[field.key] = text;
  }
  return { errors, answers };
}

async function hashIp(ip: string, salt: string) {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`${salt}:${ip}`));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async request => {
  const origin = request.headers.get('origin');
  if (origin && !allowedOrigins.has(origin)) {
    return jsonResponse({ code: 'origin_not_allowed', message: '來源不被允許。' }, 403, origin);
  }
  if (request.method === 'OPTIONS') return new Response('ok', { headers: headers(origin) });
  if (request.method !== 'POST') {
    return jsonResponse({ code: 'method_not_allowed', message: '只接受 POST。' }, 405, origin);
  }
  if (Number(request.headers.get('content-length') || 0) > MAX_BODY_BYTES) {
    return jsonResponse({ code: 'request_too_large', message: '請求內容過大。' }, 413, origin);
  }

  let payload: Record<string, unknown>;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ code: 'invalid_request', message: '請求格式不正確。' }, 400, origin);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return jsonResponse({ code: 'invalid_request', message: '請求格式不正確。' }, 400, origin);
  }

  // Honeypot：真人看不到的欄位被填了就假裝成功、不寫入。
  if (typeof payload.website === 'string' && payload.website.trim() !== '') {
    return jsonResponse({ code: 'submitted', message: '已收到，謝謝你！' }, 200, origin);
  }

  const slug = typeof payload.slug === 'string' ? payload.slug.trim() : '';
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(slug)) {
    return jsonResponse({ code: 'invalid_form', message: '找不到這份表單。' }, 404, origin);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ code: 'server_configuration_error', message: '表單服務尚未設定完成，請聯絡管理員。' }, 500, origin);
  }
  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });

  const { data: form, error: formError } = await supabase
    .from('forms')
    .select('id, slug, title, fields, status, success_message')
    .eq('slug', slug)
    .maybeSingle();
  if (formError) {
    console.error('Form lookup failed:', formError.code || 'unknown');
    return jsonResponse({ code: 'lookup_failed', message: '表單暫時無法送出，請稍後再試。' }, 503, origin);
  }
  if (!form || form.status !== 'published') {
    return jsonResponse({ code: 'form_not_open', message: '這份表單目前未開放填寫。' }, 404, origin);
  }

  const { errors, answers } = validateAnswers(normalizeFields(form.fields), payload.answers);
  if (Object.keys(errors).length) {
    return jsonResponse({ code: 'invalid_answers', message: '有些欄位需要修正。', errors }, 422, origin);
  }

  // 頻率限制：IP 只存加鹽雜湊（鹽用 service role key，不外洩不存原始 IP）。
  const forwarded = request.headers.get('x-forwarded-for') || '';
  const ip = forwarded.split(',')[0].trim() || 'unknown';
  const ipHash = await hashIp(ip, serviceRoleKey);
  const now = Date.now();
  const [ipCount, formCount] = await Promise.all([
    supabase.from('form_submissions').select('id', { count: 'exact', head: true })
      .eq('form_id', form.id).eq('ip_hash', ipHash)
      .gte('submitted_at', new Date(now - RATE_WINDOW_MS).toISOString()),
    supabase.from('form_submissions').select('id', { count: 'exact', head: true })
      .eq('form_id', form.id)
      .gte('submitted_at', new Date(now - FORM_WINDOW_MS).toISOString())
  ]);
  if ((ipCount.count ?? 0) >= RATE_LIMIT_PER_IP || (formCount.count ?? 0) >= RATE_LIMIT_PER_FORM) {
    return jsonResponse({ code: 'rate_limited', message: '送出太頻繁，請稍後再試，或直接來電 03-5237969 聯絡我們。' }, 429, origin);
  }

  const { error: insertError } = await supabase
    .from('form_submissions')
    .insert({ form_id: form.id, answers, ip_hash: ipHash });
  if (insertError) {
    console.error('Form submission insert failed:', insertError.code || 'unknown');
    return jsonResponse({ code: 'submit_failed', message: '送出失敗，請稍後再試。' }, 503, origin);
  }

  return jsonResponse({
    code: 'submitted',
    message: form.success_message?.trim() || '已收到，謝謝你！工作人員會盡快與你聯絡。'
  }, 200, origin);
});
