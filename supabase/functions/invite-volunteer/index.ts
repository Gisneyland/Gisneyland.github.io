import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Volunteer group invitations (phase 4, Refs #65). Unlike invite-staff
// this grants no staff access: it records/extends the group invite as
// the caller (volunteer_create_invite enforces group-staff access),
// then emails the invitee through Supabase Auth mail. New addresses get
// an Auth invite marked account_kind=volunteer (no staff application is
// created); addresses that already have an account get a login link.
// A mail failure still leaves the invite recorded, so staff can resend
// from the pending list or pass the copyable text along themselves.
// Deploy with JWT verification enabled (verify_jwt = true).

const allowedOrigins = new Set([
  'https://gisneyland.github.io',
  'http://127.0.0.1:4000',
  'http://localhost:4000'
]);
const redirectTo = 'https://gisneyland.github.io/admin/';

function headers(origin: string | null) {
  return {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    ...(origin && allowedOrigins.has(origin) ? { 'Access-Control-Allow-Origin': origin } : {}),
    'Content-Type': 'application/json',
    'Vary': 'Origin'
  };
}

function jsonResponse(body: Record<string, string>, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: headers(origin) });
}

function mailFailure(error: { code?: string; message?: string } | null) {
  const text = `${error?.code || ''} ${error?.message || ''}`.toLowerCase();
  if (/rate limit|too many requests|over_email_send_rate_limit/.test(text)) {
    return { code: 'email_rate_limited', message: '邀請已記錄，但寄信次數過多，請稍後從待加入清單重新寄送，或複製邀請說明傳給對方。' };
  }
  return { code: 'email_failed', message: '邀請已記錄，但邀請信寄送失敗，請從待加入清單重新寄送，或複製邀請說明傳給對方。' };
}

Deno.serve(async request => {
  const origin = request.headers.get('origin');
  if (origin && !allowedOrigins.has(origin)) {
    return jsonResponse({ code: 'origin_not_allowed', message: '來源不被允許。' }, 403, origin);
  }
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: headers(origin) });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ code: 'method_not_allowed', message: '只接受 POST。' }, 405, origin);
  }

  const authorization = request.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!token) return jsonResponse({ code: 'unauthorized', message: '請先登入後再邀請志工。' }, 401, origin);

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 8_000) {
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

  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const groupId = typeof payload.group_id === 'string' ? payload.group_id.trim() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse({ code: 'invalid_email', message: '請填寫有效的受邀者電子郵件。' }, 400, origin);
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId)) {
    return jsonResponse({ code: 'invalid_group', message: '找不到要邀請加入的組別，請重新整理後再試。' }, 400, origin);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse({ code: 'server_configuration_error', message: '寄信服務尚未設定完成，請聯絡管理員。' }, 500, origin);
  }

  // Record/extend the invite as the caller: the RPC is the authority on
  // group-staff access, so a non-staff caller can neither invite nor
  // trigger mail through this function.
  const requesterClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
  const { data: userData, error: authError } = await requesterClient.auth.getUser(token);
  if (authError || !userData.user) {
    return jsonResponse({ code: 'unauthorized', message: '登入已失效，請重新登入後再邀請志工。' }, 401, origin);
  }

  const { error: inviteError } = await requesterClient.rpc('volunteer_create_invite', {
    p_email: email,
    p_group: groupId
  });
  if (inviteError) {
    if (inviteError.code === '42501') {
      return jsonResponse({ code: 'group_staff_required', message: '只有本組負責工作人員可以邀請志工加入。' }, 403, origin);
    }
    if (inviteError.code === '22023') {
      return jsonResponse({ code: 'invalid_invitation', message: '邀請資料不正確，或組別已停用，請確認後再試。' }, 400, origin);
    }
    console.error('Volunteer invitation record failed:', inviteError.code || 'unknown');
    return jsonResponse({ code: 'invite_failed', message: '邀請未記錄，請稍後再試。' }, 500, origin);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  const { error: mailError } = await adminClient.auth.admin.inviteUserByEmail(email, {
    data: { account_kind: 'volunteer' },
    redirectTo
  });
  if (!mailError) {
    return jsonResponse({
      code: 'invitation_sent', email_status: 'sent',
      message: `邀請信已寄送至 ${email}，對方開啟信件連結登入後即可直接加入本組（14 天內有效）。`
    }, 200, origin);
  }

  // Already-registered addresses cannot receive an Auth invite; send a
  // login link instead so they can sign in and accept the group invite.
  const mailText = `${mailError.code || ''} ${mailError.message || ''}`.toLowerCase();
  if (/already|exists|registered/.test(mailText)) {
    const anonClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
    const { error: otpError } = await anonClient.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false, emailRedirectTo: redirectTo }
    });
    if (!otpError) {
      return jsonResponse({
        code: 'invitation_sent', email_status: 'sent',
        message: `${email} 已有帳號，已寄送登入連結信，對方登入後即可直接加入本組（14 天內有效）。`
      }, 200, origin);
    }
    const failure = mailFailure(otpError);
    return jsonResponse({ code: 'invitation_recorded_email_failed', email_status: 'failed', reason: failure.code, message: failure.message }, 200, origin);
  }

  console.error('Volunteer invitation mail failed:', mailError.code || 'unknown');
  const failure = mailFailure(mailError);
  return jsonResponse({ code: 'invitation_recorded_email_failed', email_status: 'failed', reason: failure.code, message: failure.message }, 200, origin);
});
