import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Deploy with: supabase functions deploy screening-payments --no-verify-jwt
// LINE Pay redirects are unauthenticated; the browser start route verifies the bearer itself.
const projectUrl = Deno.env.get('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const allowedOrigin = Deno.env.get('ALLOWED_ORIGIN');
const channelId = Deno.env.get('LINE_PAY_CHANNEL_ID');
const channelSecret = Deno.env.get('LINE_PAY_CHANNEL_SECRET');
const reconciliationSecret = Deno.env.get('PAYMENT_RECONCILIATION_SECRET');
const sandboxSetting = Deno.env.get('LINE_PAY_SANDBOX');
const sandbox = sandboxSetting === 'true';
const apiOrigin = sandbox ? 'https://sandbox-api-pay.line.me' : 'https://api-pay.line.me';
// Accept the web checkout host for this environment, not the API or merchant portal hosts.
const checkoutHost = sandbox ? 'sandbox-web-pay.line.me' : 'web-pay.line.me';
const orderColumns = 'id,response_id,amount,currency,started_at,transaction_id,checkout_url,confirmed_at,refunded_amount,last_checked_at,retryable';
const manualInterval = 60_000;
const batchInterval = 15 * 60_000;
const batchLimit = 5;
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
  response_id: number | null;
  amount: number;
  currency: string;
  started_at: string | null;
  transaction_id: string | null;
  checkout_url: string | null;
  confirmed_at: string | null;
  refunded_amount: number;
  last_checked_at: string | null;
  retryable: boolean;
};
type Client = ReturnType<typeof createClient>;

function json(body: Record<string, string | number>, status = 200) {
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
      digits && ['transactionId', 'originalTransactionId', 'refundTransactionId'].includes(JSON.parse(key)) ? `${key}${separator}"${digits}"` : token
  );
  return record(JSON.parse(quotedIds));
}

// https://developers-pay.line.me/online-api-v3 — sign the exact JSON bytes or
// the query string (without "?"), not the full URL. Responses arrive over HTTPS.
async function linePay(path: string, request: { body: Record<string, unknown> } | { query: string }, timeout = 10_000) {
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
    signal: AbortSignal.timeout(timeout)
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

function configuredLinePay() {
  return channelId && channelSecret && (sandboxSetting === 'true' || sandboxSetting === 'false');
}

function startState(order: Order) {
  if (order.confirmed_at) return json({ status: 'confirmed' });
  if (order.refunded_amount > 0) return failure(409);
  const url = checkoutUrl(order.checkout_url);
  return url && transactionId(order.transaction_id) ? json({ checkout_url: url }) : failure(409);
}

async function authenticateStaff(client: Client, request: Request) {
  const [scheme, token, ...rest] = (request.headers.get('authorization') ?? '').split(/\s+/);
  if (scheme.toLowerCase() !== 'bearer' || !token || token.includes(',') || rest.length) return failure(401);
  const { data: auth, error: authError } = await client.auth.getUser(token);
  if (authError || !auth?.user) return failure(401);
  const { data: profile, error: profileError } = await client.from('admin_profiles')
    .select('account_role,approval_status,privacy_consent_at,permissions').eq('user_id', auth.user.id).maybeSingle();
  if (profileError) return failure(503);
  if (!profile || !['administrator', 'screener'].includes(profile.account_role)
    || profile.approval_status !== 'approved' || !profile.privacy_consent_at) return failure(403);
  const admin = profile.account_role === 'administrator';
  return { id: auth.user.id, admin, canReconcile: admin
    || (Array.isArray(profile.permissions) && profile.permissions.includes('accounting.read')) };
}

function browserStatus(order: Order) {
  return order.confirmed_at
    ? json({ status: 'confirmed', ...(order.refunded_amount > 0 ? { refunded_amount: order.refunded_amount } : {}) })
    : json({ status: 'pending' });
}

async function isReceiptActor(client: Client, order: Order, actorId: string) {
  if (order.response_id === null) return false;
  const { data, error } = await client.from('questionnaire_submission_receipts')
    .select('response_id').eq('response_id', order.response_id).eq('actor_id', actorId).maybeSingle();
  if (error) throw new Error('Receipt unavailable');
  return Boolean(data);
}

async function start(client: Client, order: Order) {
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
    .eq('response_id', order.response_id)
    .is('started_at', null).is('transaction_id', null).is('checkout_url', null).select('id').maybeSingle();
  if (claimError) return failure(503);
  if (!claimed) {
    const latest = await readOrder(client, order.id);
    return latest && latest.response_id !== null ? startState(latest) : failure(404);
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

async function inquire(order: Order) {
  const knownTransaction = transactionId(order.transaction_id);
  if (order.transaction_id !== null && !knownTransaction) return null;
  const query = new URLSearchParams({ orderId: order.id });
  if (knownTransaction) query.set('transactionId', knownTransaction);
  // Payment details omit payable, unauthenticated requests. No results here
  // tell us nothing about whether it's safe to start another checkout.
  const result = await linePay('/v3/payments', { query: query.toString() }, 5_000);
  if (!result) throw new Error('Inquiry unavailable');
  if (result.returnCode !== '0000' || !Array.isArray(result.info) || result.info.length !== 1) return null;
  const info = record(result.info[0]);
  const transaction = transactionId(info?.transactionId);
  if (!info || !transaction || (knownTransaction && knownTransaction !== transaction)
    || info.transactionType !== 'PAYMENT' || info.currency !== order.currency
    || !matchesPayment(info, { ...order, transaction_id: transaction })
    || (info.payStatus !== undefined && info.payStatus !== 'CAPTURE')) return null;

  // The documented detail response nests negative refund amounts under
  // the original payment. Never count a refund row without that binding.
  let refunded = 0;
  const refunds = info.refundList === undefined ? [] : info.refundList;
  if (!Array.isArray(refunds)) return null;
  const seen = new Set<string>();
  for (const refund of refunds) {
    const entry = record(refund);
    const id = transactionId(entry?.refundTransactionId);
    const amount = entry?.refundAmount;
    if (!entry || !id || id === transaction || seen.has(id)
      || (entry.transactionType !== 'PAYMENT_REFUND' && entry.transactionType !== 'PARTIAL_REFUND')
      || (entry.currency !== undefined && entry.currency !== order.currency)
      || (entry.orderId !== undefined && entry.orderId !== order.id)
      || (entry.originalTransactionId !== undefined && transactionId(entry.originalTransactionId) !== transaction)
      || typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount >= 0) return null;
    seen.add(id);
    refunded -= amount;
    if (refunded > order.amount) return null;
  }

  // A validated refund proves a capture. For unrefunded details without an
  // explicit capture status, use the separate request-status inquiry: 0123
  // means completed. All requests generated here set capture:true.
  if (info.payStatus !== 'CAPTURE' && !refunded) {
    const state = await linePay(`/v3/payments/requests/${transaction}/check`, { query: '' }, 5_000);
    if (!state) throw new Error('Inquiry unavailable');
    if (state.returnCode !== '0123') return null;
  }
  return { transaction, refunded };
}

function reconcileState(client: Client, order: Order, values: Partial<Order>) {
  const pending = client.from('screening_payment_orders').update(values)
    .eq('id', order.id).eq('provider', 'line_pay').eq('amount', order.amount).eq('currency', order.currency)
    .eq('started_at', order.started_at!).eq('refunded_amount', order.refunded_amount);
  return (order.confirmed_at === null ? pending.is('confirmed_at', null) : pending.eq('confirmed_at', order.confirmed_at));
}

async function reconcile(client: Client, order: Order, interval: number) {
  if (!order.started_at) return 'unstarted';
  if (!validAmount(order)) return 'unresolved';
  if (order.last_checked_at && Date.now() - Date.parse(order.last_checked_at) < interval) return 'throttled';
  const checkedAt = new Date().toISOString();
  // Claim the inquiry before network I/O. This bounds concurrent calls and
  // prevents repeated attempts during a provider outage.
  const stamp = reconcileState(client, order, { last_checked_at: checkedAt });
  const { data: claimed, error: claimError } = await (order.last_checked_at === null
    ? stamp.is('last_checked_at', null) : stamp.eq('last_checked_at', order.last_checked_at)).select('id').maybeSingle();
  if (claimError) throw new Error('Inquiry claim unavailable');
  if (!claimed) return 'throttled';

  const details = await inquire(order);
  if (!details || details.refunded < order.refunded_amount) return 'unresolved';
  const values = {
    ...(order.confirmed_at ? {} : { confirmed_at: new Date().toISOString() }),
    ...(order.transaction_id ? {} : { transaction_id: details.transaction }),
    refunded_amount: details.refunded,
    retryable: false
  };
  const save = reconcileState(client, order, values).eq('last_checked_at', checkedAt);
  const { data: saved, error: saveError } = await (order.transaction_id === null
    ? save.is('transaction_id', null) : save.eq('transaction_id', order.transaction_id)).select('id').maybeSingle();
  if (saveError) throw new Error('Inquiry save unavailable');
  if (!saved) return 'unresolved';
  return details.refunded === order.amount ? 'refunded' : details.refunded ? 'partially_refunded' : 'confirmed';
}

async function authorizedScheduler(request: Request) {
  const supplied = request.headers.get('x-reconciliation-secret');
  if (!reconciliationSecret || !supplied || supplied.length > 1024) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(reconciliationSecret), {
    name: 'HMAC', hash: 'SHA-256'
  }, false, ['sign', 'verify']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(reconciliationSecret));
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(supplied));
}

async function reconcileBatch(client: Client) {
  const cutoff = new Date(Date.now() - batchInterval).toISOString();
  const { data, error } = await client.from('screening_payment_orders').select(orderColumns)
    .eq('provider', 'line_pay').not('started_at', 'is', null)
    .or(`last_checked_at.is.null,last_checked_at.lt.${cutoff}`)
    .order('last_checked_at', { ascending: true, nullsFirst: true }).order('id').limit(batchLimit);
  if (error) return failure(503);
  const summary = { checked: 0, updated: 0, unresolved: 0, failed: 0 };
  for (const order of (data as Order[]).slice(0, batchLimit)) {
    try {
      const outcome = await reconcile(client, order, batchInterval);
      if (outcome === 'throttled' || outcome === 'unstarted') continue;
      summary.checked++;
      if (outcome === 'unresolved') summary.unresolved++;
      else summary.updated++;
    } catch {
      summary.failed++;
    }
  }
  return json(summary);
}

async function post(client: Client, request: Request) {
  const input = record(await request.json().catch(() => null));
  const action = input?.action === undefined ? 'start' : input.action;
  if (action === 'reconcile_batch') {
    if (!await authorizedScheduler(request)) return failure(401);
    return configuredLinePay() ? await reconcileBatch(client) : failure(503);
  }
  const staff = await authenticateStaff(client, request);
  if (staff instanceof Response) return staff;
  if (action !== 'start' && action !== 'status' && action !== 'reconcile' && action !== 'retry') return failure(400);
  if ((action === 'reconcile' && !staff.canReconcile) || (action === 'retry' && !staff.admin)) return failure(403);
  const id = input?.order_id;
  if (typeof id !== 'string' || !uuidPattern.test(id)) return failure(400);
  if ((action === 'start' || action === 'reconcile') && !configuredLinePay()) return failure(503);
  const order = await readOrder(client, id);
  if (!order) return failure(404);
  if (action === 'start') {
    if (order.response_id === null || (!staff.admin && !await isReceiptActor(client, order, staff.id))) return failure(404);
    return await start(client, order);
  }
  if (action === 'status') return await isReceiptActor(client, order, staff.id) ? browserStatus(order) : failure(404);
  if (action === 'retry') {
    // /requests/{transactionId}/check may report 0121 for a known canceled
    // or expired request, but does not support order-ID-only checks or guarantee
    // reuse of a merchant order ID (1172). Until a versioned merchant ID and
    // its complete history can be preserved, never release the original claim.
    return json({ status: 'retry_unavailable' }, 409);
  }
  return json({ status: await reconcile(client, order, manualInterval) });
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
    if (!projectUrl || !serviceRoleKey || (isCallback && !configuredLinePay())) {
      return isCallback ? callbackFailure(503) : failure(503);
    }
    const client = createClient(projectUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
    return isCallback ? await confirm(client, params) : await post(client, request);
  } catch {
    return isCallback ? callbackFailure(503) : failure(503);
  }
});
