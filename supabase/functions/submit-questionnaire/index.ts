import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const allowedOrigin = Deno.env.get('ALLOWED_ORIGIN');

const corsHeaders = {
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Origin': allowedOrigin ?? '*',
  'Content-Type': 'application/json'
};

const maxBodyBytes = 120_000;
const maxMultipartBytes = 6_000_000;
const maxPhotoBytes = 2_500_000;
const photoBucket = 'screening-test-photos';
const contactTypes = new Set([
  'phone', 'email', 'line', 'facebook', 'instagram', 'threads', 'whatsapp', 'telegram', 'address'
]);
const photoRequiredResult: Record<string, string> = {
  hiv: 'hiv_positive',
  syphilis: 'syphilis_positive'
};

function jsonResponse(body: Record<string, unknown>, status: number) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function detectImageType(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { mime: 'image/png', ext: 'png' };
  }
  const isRiff = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const isWebp = bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  return isRiff && isWebp ? { mime: 'image/webp', ext: 'webp' } : null;
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const requestOrigin = request.headers.get('origin');
  if (allowedOrigin && requestOrigin !== allowedOrigin) {
    return jsonResponse({ error: 'Origin not allowed' }, 403);
  }

  const isMultipart = (request.headers.get('content-type') ?? '').startsWith('multipart/form-data');
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (isMultipart && contentLength === 0) {
    return jsonResponse({ error: 'Invalid request' }, 400);
  }
  if (contentLength > (isMultipart ? maxMultipartBytes : maxBodyBytes)) {
    return jsonResponse({ error: 'Request is too large' }, 413);
  }

  const uploadedPaths: string[] = [];
  let idempotentWriteStarted = false;
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  try {
    let payload;
    const photoFiles = new Map<string, File>();

    if (isMultipart) {
      const form = await request.formData();
      const rawPayload = form.get('payload');
      if (typeof rawPayload !== 'string' || rawPayload.length > 110_000) {
        return jsonResponse({ error: 'Invalid questionnaire payload' }, 400);
      }
      payload = JSON.parse(rawPayload);
      for (const kind of Object.keys(photoRequiredResult)) {
        const file = form.get(`photo_${kind}`);
        if (file instanceof File) photoFiles.set(kind, file);
      }
    } else {
      payload = await request.json();
    }

    const responseData = payload?.response_data;
    const language = payload?.language;
    const schemaVersion = payload?.schema_version;
    const status = payload?.status ?? 'submitted';

    if (
      !responseData ||
      typeof responseData !== 'object' ||
      Array.isArray(responseData) ||
      !['draft', 'submitted'].includes(status) ||
      (status === 'submitted' &&
        (typeof responseData.screener !== 'string' || responseData.screener.trim().length === 0)) ||
      !['zh-TW', 'en'].includes(language) ||
      schemaVersion !== 1 ||
      JSON.stringify(responseData).length > 100_000
    ) {
      return jsonResponse({ error: 'Invalid questionnaire payload' }, 400);
    }

    const requestId = payload?.request_id;
    let actorId: string | undefined;
    if (requestId !== undefined) {
      if (status !== 'submitted' || typeof requestId !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
        return jsonResponse({ error: 'Invalid submission identifier' }, 400);
      }
      const [scheme, token, ...extra] = (request.headers.get('authorization') ?? '').split(/\s+/);
      if (scheme.toLowerCase() !== 'bearer' || !token || extra.length || token.includes(',')) {
        return jsonResponse({ error: 'Staff login required' }, 403);
      }
      const { data: auth, error: authError } = await supabase.auth.getUser(token);
      if (authError || !auth?.user) return jsonResponse({ error: 'Staff login required' }, 403);
      const { data: profile, error: profileError } = await supabase.from('admin_profiles')
        .select('approval_status,privacy_consent_at,account_role').eq('user_id', auth.user.id).maybeSingle();
      if (profileError) return jsonResponse({ error: 'Unable to verify staff' }, 503);
      if (profile?.approval_status !== 'approved' || !profile.privacy_consent_at ||
        !['screener', 'administrator'].includes(profile.account_role)) {
        return jsonResponse({ error: 'Staff login required' }, 403);
      }
      actorId = auth.user.id;
      const { data: receipt, error } = await supabase.rpc('get_questionnaire_submission_receipt', {
        p_request_id: requestId, p_actor_id: actorId
      });
      if (error) return jsonResponse({ error: 'Unable to retrieve questionnaire receipt' }, 503);
      if (receipt) return jsonResponse({ message: 'Questionnaire already saved', payment_orders: receipt.payment_orders }, 200);
    }

    // 草稿交由篩檢員在後台補完，不接受受檢者端的篩檢結果與照片；陽性轉介聯絡方式為選填，可由受檢者提供。
    if (status === 'draft') {
      for (const key of [
        'screener', 'screening_at', 'screening_place', 'screening_place_coordinates', 'screening_interpretation', 'hiv_window_period',
        'hiv_positive_contact_phone', 'hiv_positive_appointment',
        'hiv_positive_address', 'hiv_positive_notes', 'anonymous_consult_code', 'screening_donations'
      ]) delete responseData[key];
      if (photoFiles.size > 0) return jsonResponse({ error: 'Invalid photo' }, 400);
    }

    // 照片路徑只能由伺服器寫入，避免前端指定任意儲存路徑。
    delete responseData.screening_photos;

    const contacts = responseData.hiv_positive_contacts;
    const consultCode = responseData.anonymous_consult_code;
    if (
      consultCode !== undefined &&
      (typeof consultCode !== 'string' || (consultCode !== '' && !/^[A-Za-z0-9-]{4,32}$/.test(consultCode)))
    ) {
      return jsonResponse({ error: 'Invalid anonymous consultation code' }, 400);
    }
    if (
      contacts !== undefined &&
      (!Array.isArray(contacts) ||
        contacts.length > 8 ||
        contacts.some(contact =>
          !contact ||
          typeof contact !== 'object' ||
          !contactTypes.has(contact.type) ||
          typeof contact.value !== 'string' ||
          contact.value.length === 0 ||
          contact.value.length > 300
        ))
    ) {
      return jsonResponse({ error: 'Invalid contact methods' }, 400);
    }

    const paymentOrders = [];
    const donations = responseData.screening_donations;
    if (donations !== undefined) {
      const invalidDonation = () => jsonResponse({ error: 'Invalid screening donation' }, 400);
      if (!donations || typeof donations !== 'object' || Array.isArray(donations)) return invalidDonation();
      const kinds = Object.keys(donations);
      const results = responseData.screening_interpretation;
      if (!kinds.length || !Array.isArray(results) || kinds.some(kind =>
        !Object.hasOwn(photoRequiredResult, kind) ||
        results.filter(value => value === `${kind}_negative` || value === `${kind}_positive`).length !== 1 ||
        (kind === 'hiv' && responseData.hiv_window_period !== '1_month')
      )) return invalidDonation();

      const authorization = request.headers.get('authorization');
      if (!authorization?.startsWith('Bearer ')) return jsonResponse({ error: 'Staff login required' }, 403);
      const staffClient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: authorization } }
      });
      for (const kind of kinds) {
        const entry = donations[kind];
        if (
          !entry || typeof entry !== 'object' ||
          !Number.isInteger(entry.amount) || entry.amount < 1 || entry.amount > 9_999_999 ||
          typeof entry.method_id !== 'string' || !/^[a-z0-9_-]{1,80}$/.test(entry.method_id) ||
          (entry.follow_up_answer !== undefined &&
            (typeof entry.follow_up_answer !== 'string' || entry.follow_up_answer.length > 120))
        ) return invalidDonation();
        // Use the requester's RLS permissions and take display labels from the configured method.
        const { data: method, error } = await staffClient
          .from('payment_methods')
          .select('id, label, follow_up_label, follow_up_type, checkout_provider')
          .eq('id', entry.method_id).eq('enabled', true).maybeSingle();
        if (error || !method) return jsonResponse({ error: 'Payment method unavailable' }, 403);
        if (method.checkout_provider === 'line_pay') {
          paymentOrders.push({ kind, amount: entry.amount, method_id: method.id, method_label: method.label });
          delete donations[kind];
          continue;
        }
        const answer = entry.follow_up_answer?.trim();
        if (answer && (!method.follow_up_type ||
          (method.follow_up_type === 'last_five' && !/^[0-9]{5}$/.test(answer)))) return invalidDonation();
        donations[kind] = {
          amount: entry.amount,
          method_id: method.id,
          method_label: method.label,
          ...(method.follow_up_label ? { follow_up_label: method.follow_up_label, follow_up_type: method.follow_up_type } : {}),
          ...(answer ? { follow_up_answer: answer } : {})
        };
      }
      if (!Object.keys(donations).length) delete responseData.screening_donations;
    }

    if (photoFiles.size > 0) {
      const results = Array.isArray(responseData.screening_interpretation)
        ? responseData.screening_interpretation
        : [];
      const photoPaths: Record<string, string> = {};
      const folder = crypto.randomUUID();
      const validatedPhotos = [];

      for (const [kind, file] of photoFiles) {
        if (!results.includes(photoRequiredResult[kind]) || file.size === 0 || file.size > maxPhotoBytes) {
          return jsonResponse({ error: 'Invalid photo' }, 400);
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const imageType = detectImageType(bytes);
        if (!imageType) {
          return jsonResponse({ error: 'Invalid photo' }, 400);
        }
        validatedPhotos.push({ kind, bytes, imageType });
      }

      for (const { kind, bytes, imageType } of validatedPhotos) {
        const path = `${folder}/${kind}.${imageType.ext}`;
        const { error: uploadError } = await supabase.storage
          .from(photoBucket)
          .upload(path, bytes, { contentType: imageType.mime, cacheControl: '0', upsert: false });
        if (uploadError) {
          console.error('Photo upload failed:', uploadError.message);
          if (uploadedPaths.length) await supabase.storage.from(photoBucket).remove(uploadedPaths);
          return jsonResponse({ error: 'Unable to save photo' }, 500);
        }
        uploadedPaths.push(path);
        photoPaths[kind] = path;
      }
      responseData.screening_photos = photoPaths;
    }

    if (actorId) {
      idempotentWriteStarted = true;
      const { data: receipt, error } = await supabase.rpc('submit_questionnaire_idempotent', {
        p_response_data: responseData, p_language: language, p_schema_version: schemaVersion,
        p_orders: paymentOrders, p_request_id: requestId, p_actor_id: actorId
      });
      if (error || !receipt) {
        // Preserve candidate photos on an ambiguous delivery error: the transaction may have committed.
        if (/^(22|23)/.test(error?.code ?? '') && uploadedPaths.length) {
          await supabase.storage.from(photoBucket).remove(uploadedPaths);
        }
        return jsonResponse({ error: 'Unable to confirm questionnaire receipt' }, 503);
      }
      if (receipt.replayed && uploadedPaths.length) await supabase.storage.from(photoBucket).remove(uploadedPaths);
      return jsonResponse({ message: 'Questionnaire saved', payment_orders: receipt.payment_orders }, receipt.replayed ? 200 : 201);
    }

    const { data: savedOrders, error } = paymentOrders.length
      ? await supabase.rpc('submit_questionnaire_with_payment_orders', {
        p_response_data: responseData, p_language: language, p_schema_version: schemaVersion, p_orders: paymentOrders
      })
      : await supabase.from('questionnaire_responses')
        .insert({ response_data: responseData, language, schema_version: schemaVersion, status });

    if (error) {
      console.error('Database insert failed:', error.message);
      if (uploadedPaths.length) await supabase.storage.from(photoBucket).remove(uploadedPaths);
      return jsonResponse({ error: 'Unable to save questionnaire' }, 500);
    }

    return jsonResponse({
      message: 'Questionnaire saved',
      ...(paymentOrders.length ? { payment_orders: savedOrders } : {})
    }, 201);
  } catch (error) {
    console.error('Request handling failed:', error);
    if (!idempotentWriteStarted && uploadedPaths.length) await supabase.storage.from(photoBucket).remove(uploadedPaths);
    return jsonResponse({ error: 'Invalid request' }, 400);
  }
});
