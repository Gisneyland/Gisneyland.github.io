-- 媒體管線 migration 檢查（只能在拋棄式測試資料庫、套用全部 migration 後執行）：
-- psql "$PGURL" -v ON_ERROR_STOP=1 -f tests/supabase/media-pipeline.sql
begin;

do $$
begin
  -- 登錄表存在且 RLS 啟用、anon/authenticated 無任何權限
  if not exists (
    select 1 from pg_class
    where oid = 'public.media_pipeline_assets'::regclass and relrowsecurity
  ) then raise exception 'media_pipeline_assets RLS 未啟用'; end if;
  if has_table_privilege('anon', 'public.media_pipeline_assets', 'select')
    or has_table_privilege('authenticated', 'public.media_pipeline_assets', 'select')
    or has_table_privilege('authenticated', 'public.media_pipeline_assets', 'insert')
  then raise exception 'media_pipeline_assets 不應授予 anon/authenticated'; end if;

  -- 邏輯路徑放行、危險路徑仍擋
  if not public.site_editor_safe_url('media://image/1/images/2026/12/0123456789abcdef.webp')
  then raise exception 'media:// 邏輯路徑應放行'; end if;
  if public.site_editor_safe_url('media://image/1/../secret.txt')
    or public.site_editor_safe_url('media://video/1/clips/x.mp4')
    or public.site_editor_safe_url('javascript:alert(1)')
  then raise exception '危險 URL 不應放行'; end if;

  -- 含邏輯路徑的 image block 通過文件驗證
  if not public.site_editor_valid_document(jsonb_build_object(
    'version', 1, 'patches', '{}'::jsonb, 'orders', '{}'::jsonb,
    'blocks', jsonb_build_array(jsonb_build_object(
      'id', 'b1', 'parent', 'main', 'title', '', 'body', '',
      'url', 'media://image/1/images/2026/12/0123456789abcdef.webp',
      'label', '', 'type', 'image')),
    'navigation', 'null'::jsonb))
  then raise exception '含 media:// 的文件應通過驗證'; end if;
end;
$$;

rollback;
