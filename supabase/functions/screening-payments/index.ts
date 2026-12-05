import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Deploy with: supabase functions deploy screening-payments --no-verify-jwt
// LINE Pay redirects are unauthenticated; the browser start route verifies the bearer itself.
const projectUrl = Deno.env.get('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const allowedOrigin = Deno.env.get('ALLOWED_ORIGIN');
const channelId = Deno.env.get('LINE_PAY_CHANNEL_ID');
const channelSecret = Deno.env.get('LINE_PAY_CHANNEL_SECRET');
const sandboxSetting = Deno.env.get('LINE_PAY_SANDBOX');
const sandbox = sandboxSetting === 'true';
const apiOrigin = sandbox ? 'https://sandbox-api-pay.line.me' : 'https://api-pay.line.me';
// Accept the web checkout host for this environment, not the API or merchant portal hosts.
const checkoutHost = sandbox ? 'sandbox-web-pay.line.me' : 'web-pay.line.me';
const orderColumns = 'id,amount,currency,started_at,transaction_id,checkout_url,confirmed_at';
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const transactionPattern = /^[1-9]\d{0,18}$/;
const encoder = new TextEncoder();
const privateHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow'
};
const corsHeaders = {
  ...privateHeaders,
  'Vary': 'Origin',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  ...(allowedOrigin && allowedOrigin !== '*' ? { 'Access-Control-Allow-Origin': allowedOrigin } : {})
};

type Order = {
  id: string;
  amount: number;
  currency: string;
  started_at: string | null;
  transaction_id: string | null;
  checkout_url: string | null;
  confirmed_at: string | null;
};
type Client = ReturnType<typeof createClient>;

function json(body: Record<string, string>, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function failure(status: number) {
  return json({ error: 'Unable to process payment' }, status);
}

function callbackPage(message: string, status = 200) {
  return new Response(`${message}\n請關閉此分頁並返回原本的問卷分頁。`, {
    status, headers: { ...privateHeaders, 'Content-Type': 'text/plain; charset=utf-8' }
  });
}

function callbackFailure(status: number) {
  return callbackPage('目前無法確認付款狀態。', status);
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function transactionId(value: unknown): string | null {
  return typeof value === 'string' && transactionPattern.test(value) ? value : null;
}

function checkoutUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === checkoutHost && !url.port
      && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

// LINE Pay sends 64-bit IDs as JSON number literals. Walk JSON string tokens
// before parsing so numeric transactionId fields never become JS Numbers.
function parseLinePay(raw: string) {
  const quotedIds = raw.replace(
    /("(?:[^"\\]|\\.)*")(?:(\s*:\s*)([1-9]\d{0,18})(?=\s*[,}]))?/g,
    (token, key: string, separator?: string, digits?: string) =>
      digits && ['transactionId', 'originalTransactionId'].includes(JSON.parse(key)) ? `${key}${separator}"${digits}"` : token
  );
  return record(JSON.parse(quotedIds));
}

// https://developers-pay.line.me/online-api-v3 — sign the exact JSON bytes or
// the query string (without "?"), not the full URL. Responses arrive over HTTPS.
async function linePay(path: string, request: { body: Record<string, unknown> } | { query: string }) {
  const secret = channelSecret!;
  const nonce = crypto.randomUUID();
  const body = 'body' in request ? JSON.stringify(request.body) : undefined;
  const query = 'query' in request ? request.query : '';
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {
    name: 'HMAC', hash: 'SHA-256'
  }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(secret + path + (body ?? query) + nonce));
  const response = await fetch(`${apiOrigin}${path}${query ? `?${query}` : ''}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-LINE-ChannelId': channelId!,
      'X-LINE-Authorization-Nonce': nonce,
      'X-LINE-Authorization': btoa(String.fromCharCode(...new Uint8Array(signature)))
    },
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  });
  return response.ok ? parseLinePay(await response.text()) : null;
}

function orders(client: Client, id: string) {
  return client.from('screening_payment_orders').select(orderColumns).eq('id', id).eq('provider', 'line_pay');
}

async function readOrder(client: Client, id: string): Promise<Order | null> {
  const { data, error } = await orders(client, id).maybeSingle();
  if (error) throw new Error('Order unavailable');
  return data;
}

function orderUpdate(client: Client, order: Pick<Order, 'id' | 'amount' | 'currency'>, values: Partial<Order>) {
  return client.from('screening_payment_orders').update(values).eq('id', order.id).eq('provider', 'line_pay')
    .eq('amount', order.amount).eq('currency', order.currency).is('confirmed_at', null);
}

function validAmount(order: Order) {
  return Number.isSafeInteger(order.amount) && order.amount > 0 && ['TWD', 'USD', 'THB'].includes(order.currency);
}

function startState(order: Order) {
  if (order.confirmed_at) return json({ status: 'confirmed' });
  const url = checkoutUrl(order.checkout_url);
  return url && transactionId(order.transaction_id) ? json({ checkout_url: url }) : failure(409);
}

async function start(client: Client, request: Request) {
  const [scheme, token, ...rest] = (request.headers.get('authorization') ?? '').split(/\s+/);
  if (scheme.toLowerCase() !== 'bearer' || !token || token.includes(',') || rest.length) return failure(401);
  const { data: auth, error: authError } = await client.auth.getUser(token);
  if (authError || !auth?.user) return failure(401);
  const { data: profile, error: profileError } = await client.from('admin_profiles')
    .select('account_role,approval_status,privacy_consent_at').eq('user_id', auth.user.id).maybeSingle();
  if (profileError) return failure(503);
  if (!profile || !['administrator', 'screener'].includes(profile.account_role)
    || profile.approval_status !== 'approved' || !profile.privacy_consent_at) return failure(403);

  const input = record(await request.json().catch(() => null));
  if (typeof input?.order_id !== 'string' || !uuidPattern.test(input.order_id)) return failure(400);
  const order = await readOrder(client, input.order_id);
  if (!order) return failure(404);
  if (order.started_at || order.confirmed_at || order.checkout_url || order.transaction_id) return startState(order);
  if (!validAmount(order)) return failure(422);

  const callbackUrl = (action: 'confirm' | 'cancel') => {
    const url = new URL('/functions/v1/screening-payments', projectUrl);
    url.search = new URLSearchParams({ action, order_id: order.id }).toString();
    return url.href;
  };
  const redirectUrls = { confirmUrl: callbackUrl('confirm'), cancelUrl: callbackUrl('cancel'), confirmUrlType: 'CLIENT' };
  const startedAt = new Date().toISOString();
  const { data: claimed, error: claimError } = await orderUpdate(client, order, { started_at: startedAt })
    .is('started_at', null).is('transaction_id', null).is('checkout_url', null).select('id').maybeSingle();
  if (claimError) return failure(503);
  if (!claimed) {
    const latest = await readOrder(client, order.id);
    return latest ? startState(latest) : failure(404);
  }

  // Never clear the claim automatically. A timeout, invalid response, or failed
  // DB write may still have created a reservation. Reconcile with LINE Pay
  // before resetting a stuck order; repeated POSTs must not create another.
  // https://developers-pay.line.me/online-api-v3/request-payment
  const result = await linePay('/v3/payments/request', { body: {
    amount: order.amount, currency: order.currency, orderId: order.id,
    packages: [{ id: '1', amount: order.amount, products: [{ id: 'payment', name: 'Payment', quantity: 1, price: order.amount }] }],
    redirectUrls,
    options: { payment: { capture: true } }
  } });
  const info = result?.returnCode === '0000' ? record(result.info) : null;
  const id = transactionId(info?.transactionId);
  const url = checkoutUrl(record(info?.paymentUrl)?.web);
  if (!id || !url) return failure(502);
  const { data: saved, error: saveError } = await orderUpdate(client, order, { transaction_id: id, checkout_url: url })
    .eq('started_at', startedAt).is('transaction_id', null).is('checkout_url', null).select('id').maybeSingle();
  return !saveError && saved ? json({ checkout_url: url }) : failure(503);
}

function matchesPayment(info: Record<string, unknown> | null, order: Order) {
  if (info?.orderId !== order.id || transactionId(info.transactionId) !== order.transaction_id
    || (info.currency !== undefined && info.currency !== order.currency)
    || (info.amount !== undefined && info.amount !== order.amount)
    || !Array.isArray(info.payInfo) || !info.payInfo.length) return false;
  let total = 0;
  for (const part of info.payInfo) {
    const amount = record(part)?.amount;
    if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) return false;
    total += amount;
    if (total > order.amount) return false;
  }
  return total === order.amount;
}

async function capturedPayment(order: Order, transaction: string) {
  // https://developers-pay.line.me/online-api-v3/retrieve-payment-details
  const query = new URLSearchParams({ transactionId: transaction, orderId: order.id }).toString();
  const result = await linePay('/v3/payments', { query });
  if (result?.returnCode !== '0000' || !Array.isArray(result.info)) return false;
  const entries = result.info.map(record);
  const matches = entries.filter(info =>
    info?.orderId === order.id && transactionId(info.transactionId) === transaction
  );
  if (matches.length !== 1) return false;
  const [info] = matches;
  return info?.transactionType === 'PAYMENT' && info.payStatus === 'CAPTURE' && info.currency === order.currency
    && (info.refundList === undefined || (Array.isArray(info.refundList) && !info.refundList.length))
    && !entries.some(entry => entry?.originalTransactionId === transaction)
    && matchesPayment(info, order);
}

function singleParam(params: URLSearchParams, name: string) {
  const values = params.getAll(name);
  return values.length === 1 ? values[0] : null;
}

async function confirm(client: Client, params: URLSearchParams) {
  const id = singleParam(params, 'order_id');
  const merchantId = singleParam(params, 'orderId');
  const transaction = transactionId(singleParam(params, 'transactionId'));
  if (!id || !uuidPattern.test(id) || merchantId !== id || !transaction) return callbackFailure(400);
  const order = await readOrder(client, id);
  if (!order || order.transaction_id !== transaction) return callbackFailure(404);
  if (order.confirmed_at) return callbackPage('付款已確認。');
  if (!validAmount(order)) return callbackFailure(422);

  // https://developers-pay.line.me/online-api-v3/confirm-payment
  // Confirm's success response has no currency field; the signed request sets it.
  const result = await linePay(`/v3/payments/${transaction}/confirm`, {
    body: { amount: order.amount, currency: order.currency }
  }).catch(() => null);
  if (result?.returnCode === '0000') {
    if (!matchesPayment(record(result.info), order)) return callbackFailure(502);
  } else {
    // Duplicate confirmation or an ambiguous provider result can mean capture
    // already happened, including when the previous DB write failed.
    const latest = await readOrder(client, order.id);
    if (latest?.transaction_id === transaction && latest.confirmed_at) return callbackPage('付款已確認。');
    if (!await capturedPayment(order, transaction)) return callbackFailure(502);
  }

  const { data: saved, error } = await orderUpdate(client, order, { confirmed_at: new Date().toISOString() })
    .eq('transaction_id', transaction).select('id').maybeSingle();
  if (error) return callbackFailure(503);
  if (!saved) {
    const latest = await readOrder(client, order.id);
    if (latest?.transaction_id !== transaction || !latest.confirmed_at) return callbackFailure(503);
  }
  return callbackPage('付款已確認。');
}

Deno.serve(async request => {
  const isCallback = request.method === 'GET';
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (!isCallback && request.method !== 'POST') return failure(405);
  try {
    const params = new URL(request.url).searchParams;
    const action = singleParam(params, 'action');
    if (isCallback && action === 'cancel') return callbackPage('付款流程已取消。');
    if (isCallback && action !== 'confirm') return callbackFailure(404);
    const origin = request.headers.get('origin');
    if (!isCallback && origin && (!allowedOrigin || allowedOrigin === '*' || origin !== allowedOrigin)) return failure(403);
    if (!projectUrl || !serviceRoleKey || !channelId || !channelSecret
      || (sandboxSetting !== 'true' && sandboxSetting !== 'false')) {
      return isCallback ? callbackFailure(503) : failure(503);
    }
    const client = createClient(projectUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    return isCallback ? await confirm(client, params) : await start(client, request);
  } catch {
    return isCallback ? callbackFailure(503) : failure(503);
  }
});
