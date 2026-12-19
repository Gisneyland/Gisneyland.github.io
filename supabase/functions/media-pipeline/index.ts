// 媒體管線 Edge Function（issue #94，設計 §4.2 方案 B / §13 / §14）。
// Actions 只開放三個：list-pending / rewrite-urls / delete-objects。
// - bucket 硬編碼 site-editor-media，不接受參數指定；private bucket
//   （screening-test-photos、health-document-files）永遠不列、不讀、不刪。
// - 驗證：header x-media-pipeline-secret 與 function secret MEDIA_PIPELINE_SECRET
//   常數時間比對；未設定 secret 時 fail-closed 回 500，絕不放行。
// - service_role 只在本函式內使用（Supabase 自動注入），不進 Actions secrets。
// 部署順序見 docs/media-pipeline-setup.md：先套 migration、設 secret，再部署本函式
// （--no-verify-jwt，因為呼叫端是 GitHub Actions、以共享密鑰驗證）。
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const BUCKET = 'site-editor-media';
const LOGICAL_PATH = /^media:\/\/(image|document)\/\d+\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const BUCKET_PATH = /^[0-9a-fA-F-]{36}\/[0-9a-fA-F-]{36}\.[A-Za-z0-9]{2,5}$/;

const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const pipelineSecret = Deno.env.get('MEDIA_PIPELINE_SECRET') || '';

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function constantTimeEqual(a: string, b: string) {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) diff |= (left[i] || 0) ^ (right[i] || 0);
  return diff === 0;
}

function publicUrl(bucketPath: string) {
  return `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${bucketPath}`;
}

// 掃描所有可能引用 bucket URL 的位置，回傳 bucket_path → 引用次數。
// site_content（body/summary/url）、活動單次覆寫 fields、site-editor 草稿與已發布文件。
async function scanReferences(client: any) {
  const references = new Map<string, number>();
  const pattern = new RegExp(
    `/storage/v1/object/public/${BUCKET}/([0-9a-fA-F-]{36}/[0-9a-fA-F-]{36}\\.[A-Za-z0-9]{2,5})`, 'g');
  const scanText = (text: string) => {
    for (const match of String(text || '').matchAll(pattern)) {
      references.set(match[1], (references.get(match[1]) || 0) + 1);
    }
  };
  const scanTable = async (table: string, columns: string, pick: (row: any) => string[]) => {
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await client.from(table).select(columns)
        .range(from, from + pageSize - 1);
      if (error) throw new Error(`scan ${table}: ${error.message}`);
      for (const row of data || []) pick(row).forEach(scanText);
      if (!data || data.length < pageSize) break;
    }
  };
  await scanTable('site_content', 'body,summary,url',
    (row) => [row.body, row.summary, row.url]);
  await scanTable('site_content_occurrences', 'fields',
    (row) => [JSON.stringify(row.fields || {})]);
  await scanTable('site_editor_drafts', 'document',
    (row) => [JSON.stringify(row.document || {})]);
  await scanTable('site_editor_publications', 'document',
    (row) => [JSON.stringify(row.document || {})]);
  return references;
}

async function listBucketObjects(client: any) {
  // 物件路徑為 <uid>/<uuid>.<ext>：先列 uid 資料夾，再逐夾列物件。
  const objects = new Map<string, { size: number; mime: string; created_at: string }>();
  const { data: folders, error } = await client.storage.from(BUCKET)
    .list('', { limit: 1000 });
  if (error) throw new Error(`list bucket: ${error.message}`);
  for (const folder of folders || []) {
    if (folder.id) continue; // 根目錄檔案（非預期結構）略過
    const { data: files, error: filesError } = await client.storage.from(BUCKET)
      .list(folder.name, { limit: 1000 });
    if (filesError) throw new Error(`list bucket/${folder.name}: ${filesError.message}`);
    for (const file of files || []) {
      if (!file.id) continue;
      objects.set(`${folder.name}/${file.name}`, {
        size: file.metadata?.size ?? 0,
        mime: file.metadata?.mimetype ?? '',
        created_at: file.created_at || ''
      });
    }
  }
  return objects;
}

async function listPending(client: any, payload: any) {
  const limit = Math.min(Math.max(Number(payload.limit) || 50, 1), 200);
  const claim = payload.claim === true;
  const [references, objects] = await Promise.all([scanReferences(client), listBucketObjects(client)]);
  const { data: known, error } = await client.from('media_pipeline_assets').select('*');
  if (error) throw new Error(`assets: ${error.message}`);
  const byPath = new Map((known || []).map((row: any) => [row.bucket_path, row]));
  const bySha = new Map((known || [])
    .filter((row: any) => row.sha256 && row.logical_path && row.status !== 'failed')
    .map((row: any) => [row.sha256, row]));

  const assets = [];
  for (const [bucketPath, referenceCount] of references) {
    const row = byPath.get(bucketPath);
    if (row && (row.status === 'rewritten' || row.status === 'deleted')) continue;
    const object = objects.get(bucketPath);
    if (!object) continue; // 被引用但 bucket 無此檔：異常，交人工（不自動處理）
    if (!row) {
      const { error: insertError } = await client.from('media_pipeline_assets').insert({
        bucket_path: bucketPath, public_url: publicUrl(bucketPath),
        status: 'pending', size_before: object.size, mime: object.mime
      });
      if (insertError) throw new Error(`insert asset: ${insertError.message}`);
    } else if (claim) {
      await client.from('media_pipeline_assets')
        .update({ attempts: (row.attempts || 0) + 1, updated_at: new Date().toISOString() })
        .eq('bucket_path', bucketPath);
    }
    assets.push({
      bucket_path: bucketPath, public_url: publicUrl(bucketPath),
      size: object.size, mime: object.mime, created_at: object.created_at,
      references: referenceCount, attempts: (row?.attempts || 0) + (claim && row ? 1 : 0),
      // 跨世代去重提示由管線依 sha256 判斷；此處附已知登錄供除錯。
      known_sha256: row?.sha256 || null,
      existing_logical_path: row?.logical_path || null
    });
    if (assets.length >= limit) break;
  }

  const graceCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const deletable = (known || [])
    .filter((row: any) => row.status === 'rewritten' && row.rewritten_at
      && new Date(row.rewritten_at).getTime() < graceCutoff
      && !references.has(row.bucket_path))
    .map((row: any) => ({ bucket_path: row.bucket_path, rewritten_at: row.rewritten_at }));

  const orphanCutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
  const orphans = [...objects.entries()]
    .filter(([path, object]) => !references.has(path)
      && object.created_at && new Date(object.created_at).getTime() < orphanCutoff)
    .map(([path]) => path);

  return { assets, deletable, orphans_over_90d: orphans, known_sha_count: bySha.size };
}

function countOccurrences(text: string, needle: string) {
  return needle ? text.split(needle).length - 1 : 0;
}

async function rewriteUrls(client: any, payload: any) {
  const rewrites = Array.isArray(payload.rewrites) ? payload.rewrites : [];
  const rewritten: string[] = [];
  const warnings: string[] = [];
  for (const item of rewrites) {
    const { bucket_path: bucketPath, old_url: oldUrl, logical_path: logicalPath } = item || {};
    if (!BUCKET_PATH.test(bucketPath || '') || !LOGICAL_PATH.test(logicalPath || '')
      || logicalPath.includes('..')
      || oldUrl !== publicUrl(bucketPath)) {
      warnings.push(`${bucketPath || '?'}: 參數驗證失敗，略過`);
      continue;
    }
    // 逐處精確字串取代；PostgREST 無跨表交易，靠冪等重跑收斂（已改處不再含舊 URL）。
    // site-editor document 的 CHECK 已由 migration 放行 media:// 邏輯路徑。
    let replacements = 0;
    const { data: contents, error: contentError } = await client.from('site_content')
      .select('id,body,summary,url')
      .or(`body.like.%${bucketPath}%,summary.like.%${bucketPath}%,url.like.%${bucketPath}%`);
    if (contentError) throw new Error(`rewrite site_content: ${contentError.message}`);
    for (const row of contents || []) {
      const patch: Record<string, string> = {};
      for (const column of ['body', 'summary', 'url']) {
        if (row[column] && row[column].includes(oldUrl)) {
          replacements += countOccurrences(row[column], oldUrl);
          patch[column] = row[column].split(oldUrl).join(logicalPath);
        }
      }
      if (Object.keys(patch).length) {
        const { error } = await client.from('site_content').update(patch).eq('id', row.id);
        if (error) throw new Error(`update site_content ${row.id}: ${error.message}`);
      }
    }
    for (const table of ['site_content_occurrences', 'site_editor_drafts', 'site_editor_publications']) {
      const keyColumns = table === 'site_content_occurrences'
        ? 'series_id,occurrence_date,fields' : 'page_key,document';
      const jsonColumn = table === 'site_content_occurrences' ? 'fields' : 'document';
      const { data: rows, error } = await client.from(table).select(keyColumns);
      if (error) throw new Error(`rewrite ${table}: ${error.message}`);
      for (const row of rows || []) {
        const text = JSON.stringify(row[jsonColumn] || {});
        if (!text.includes(oldUrl)) continue;
        replacements += countOccurrences(text, oldUrl);
        const updated = JSON.parse(text.split(oldUrl).join(logicalPath));
        let query = client.from(table).update({ [jsonColumn]: updated });
        query = table === 'site_content_occurrences'
          ? query.eq('series_id', row.series_id).eq('occurrence_date', row.occurrence_date)
          : query.eq('page_key', row.page_key);
        const { error: updateError } = await query;
        if (updateError) throw new Error(`update ${table}: ${updateError.message}`);
      }
    }
    const { data: existing } = await client.from('media_pipeline_assets')
      .select('status').eq('bucket_path', bucketPath).maybeSingle();
    if (replacements === 0 && existing?.status !== 'rewritten') {
      warnings.push(`${bucketPath}: DB 已無舊 URL 引用，未標記 rewritten，待人工確認`);
      continue;
    }
    const { error: upsertError } = await client.from('media_pipeline_assets').upsert({
      bucket_path: bucketPath, public_url: oldUrl, logical_path: logicalPath,
      sha256: item.sha256 || null, repo: item.repo || null,
      generation: item.generation ?? null, repo_path: item.repo_path || null,
      size_before: item.size_before ?? null, size_after: item.size_after ?? null,
      mime: item.mime || null, status: 'rewritten',
      rewritten_at: new Date().toISOString(), updated_at: new Date().toISOString()
    }, { onConflict: 'bucket_path' });
    if (upsertError) throw new Error(`upsert asset: ${upsertError.message}`);
    rewritten.push(`${bucketPath} → ${logicalPath}（${replacements} 處）`);
  }
  return { rewritten, warnings };
}

async function deleteObjects(client: any, payload: any) {
  const graceDays = Math.min(Math.max(Number(payload.grace_days) || 7, 0), 365);
  const paths = (Array.isArray(payload.bucket_paths) ? payload.bucket_paths : [])
    .filter((path: string) => BUCKET_PATH.test(path || ''));
  const references = await scanReferences(client);
  const deleted: string[] = [];
  const refused: string[] = [];
  const cutoff = Date.now() - graceDays * 24 * 60 * 60 * 1000;
  for (const bucketPath of paths) {
    if (references.has(bucketPath)) {
      refused.push(`${bucketPath}: DB 仍有引用，拒絕刪除`);
      continue;
    }
    const { data: row } = await client.from('media_pipeline_assets')
      .select('status,rewritten_at').eq('bucket_path', bucketPath).maybeSingle();
    if (!row || row.status !== 'rewritten' || !row.rewritten_at
      || new Date(row.rewritten_at).getTime() >= cutoff) {
      refused.push(`${bucketPath}: 未改寫或寬限期（${graceDays} 天）未滿，拒絕刪除`);
      continue;
    }
    const { error } = await client.storage.from(BUCKET).remove([bucketPath]);
    if (error) {
      refused.push(`${bucketPath}: 刪除失敗 ${error.message}`);
      continue;
    }
    await client.from('media_pipeline_assets')
      .update({ status: 'deleted', deleted_at: new Date().toISOString(),
                updated_at: new Date().toISOString() })
      .eq('bucket_path', bucketPath);
    deleted.push(bucketPath);
  }
  return { deleted, refused };
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  if (!pipelineSecret || !supabaseUrl || !serviceRoleKey) {
    return json(500, { error: 'media-pipeline 未設定 MEDIA_PIPELINE_SECRET（fail-closed）' });
  }
  const provided = request.headers.get('x-media-pipeline-secret') || '';
  if (!constantTimeEqual(provided, pipelineSecret)) return json(401, { error: 'unauthorized' });
  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'invalid JSON' });
  }
  const client = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  try {
    if (payload.action === 'list-pending') return json(200, await listPending(client, payload));
    if (payload.action === 'rewrite-urls') return json(200, await rewriteUrls(client, payload));
    if (payload.action === 'delete-objects') return json(200, await deleteObjects(client, payload));
    return json(400, { error: 'unknown action' });
  } catch (error) {
    return json(500, { error: String((error as Error)?.message || error) });
  }
});
