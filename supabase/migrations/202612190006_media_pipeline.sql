begin;

-- 媒體管線登錄表（issue #94，設計 §5.4/§13/§14）。
-- 僅 service_role（Edge Function media-pipeline 內部）可存取：RLS 啟用且不建任何
-- policy，anon/authenticated/public 全 revoke。含上傳者 uid 的 bucket_path 不外洩。
create table if not exists public.media_pipeline_assets (
  bucket_path text primary key,          -- <uid>/<uuid>.<ext>，site-editor-media 內路徑
  public_url text not null,              -- 原 bucket 公開 URL（改寫前引用）
  kind text check (kind in ('image', 'document')),
  repo text,                             -- 世代 repo，如 Gisneyland/gisneyland-media
  generation integer check (generation >= 0),
  repo_path text,                        -- 世代 repo 內相對路徑 images/YYYY/MM/<hash>.webp
  logical_path text,                     -- media://<kind>/<generation>/<repo_path>
  sha256 text,                           -- 處理後內容 hash（內容定址/去重）
  status text not null default 'pending'
    check (status in ('pending', 'committed', 'rewritten', 'deleted', 'failed', 'skipped')),
  size_before bigint,
  size_after bigint,
  mime text,
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  rewritten_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists media_pipeline_assets_status_idx
  on public.media_pipeline_assets (status, rewritten_at);
create index if not exists media_pipeline_assets_sha256_idx
  on public.media_pipeline_assets (sha256) where sha256 is not null;

alter table public.media_pipeline_assets enable row level security;
revoke all on table public.media_pipeline_assets from public, anon, authenticated;

-- site-editor 文件改存邏輯路徑 media://<kind>/<generation>/<path>（§14.2）：
-- 放行嚴格格式的邏輯路徑，否則管線改寫 document 時會被 CHECK 擋下。
-- 只擴充白名單，其餘驗證不變（valid_document 以 202611070001 版為準，僅三處
-- src/url 正則加上 media:// 前綴）。
create or replace function public.site_editor_safe_url(value text)
returns boolean language sql immutable set search_path = pg_catalog
as $$
  select value is not null and length(value) between 1 and 2048
    and value !~ '[[:space:][:cntrl:]\\]'
    and (value ~ '^/([^/]|$)' or value ~ '^[#?]' or value ~* '^(https?://|mailto:|tel:)'
      or (value ~ '^media://(image|document)/[0-9]+/[A-Za-z0-9][A-Za-z0-9._/-]*$'
        and value !~ '\.\.'))
    and value !~* '^https?://[^/]*@';
$$;

create or replace function public.site_editor_valid_document(value jsonb)
returns boolean language plpgsql immutable set search_path = pg_catalog, public
as $$
declare
  entry record;
  item jsonb;
  group_name text;
  seen text[];
  row_text text;
  row_count integer;
begin
  if jsonb_typeof(value) is distinct from 'object'
    or value - array['version','patches','orders','blocks','navigation'] <> '{}'::jsonb
    or not (value ?& array['version','patches','orders','blocks','navigation'])
    or value->'version' <> '1'::jsonb
    or octet_length(value::text) > 600000
    or jsonb_typeof(value->'patches') is distinct from 'object'
    or jsonb_typeof(value->'orders') is distinct from 'object'
    or jsonb_typeof(value->'blocks') is distinct from 'array' then return false; end if;
  if (select count(*) from jsonb_object_keys(value->'patches')) > 2500
    or (select count(*) from jsonb_object_keys(value->'orders')) > 500
    or jsonb_array_length(value->'blocks') > 200 then return false; end if;
  for entry in select * from jsonb_each(value->'patches') loop
    if entry.key !~ '^[a-zA-Z0-9_./:#-]{1,240}$'
      or entry.key in ('__proto__','constructor','prototype')
      or jsonb_typeof(entry.value) is distinct from 'object'
      or entry.value - array['text','href','deleted','rich','style','layout','src','alt','icon','variant'] <> '{}'::jsonb then return false; end if;
    if entry.value ? 'text' and (jsonb_typeof(entry.value->'text') is distinct from 'string'
      or length(entry.value->>'text') > 12000) then return false; end if;
    if entry.value ? 'href' and (jsonb_typeof(entry.value->'href') is distinct from 'string'
      or not public.site_editor_safe_url(entry.value->>'href')) then return false; end if;
    if entry.value ? 'deleted' and jsonb_typeof(entry.value->'deleted') is distinct from 'boolean' then return false; end if;
    if entry.value ? 'rich' and not public.site_editor_valid_runs(entry.value->'rich') then return false; end if;
    if entry.value ? 'style' and (jsonb_typeof(entry.value->'style') is distinct from 'string'
      or entry.value->>'style' not in ('p','h1','h2','h3','blockquote','ul','ol')) then return false; end if;
    if entry.value ? 'layout' and not public.site_editor_valid_layout(entry.value->'layout') then return false; end if;
    if entry.value ? 'src' and (jsonb_typeof(entry.value->'src') is distinct from 'string'
      or not public.site_editor_safe_url(entry.value->>'src')
      or entry.value->>'src' !~* '^(/([^/]|$)|https?://|media://(image|document)/[0-9]+/)') then return false; end if;
    if entry.value ? 'alt' and (jsonb_typeof(entry.value->'alt') is distinct from 'string'
      or length(entry.value->>'alt') > 300) then return false; end if;
    if entry.value ? 'icon' and (jsonb_typeof(entry.value->'icon') is distinct from 'string'
      or entry.value->>'icon' !~ '^[a-z][a-z0-9_]{0,63}$') then return false; end if;
    if entry.value ? 'variant' and (jsonb_typeof(entry.value->'variant') is distinct from 'string'
      or entry.value->>'variant' not in ('primary','secondary','outline','text')) then return false; end if;
  end loop;
  for entry in select * from jsonb_each(value->'orders') loop
    if entry.key !~ '^[a-zA-Z0-9_./:#-]{1,240}$'
      or entry.key in ('__proto__','constructor','prototype')
      or jsonb_typeof(entry.value) is distinct from 'array' or jsonb_array_length(entry.value) > 500 then return false; end if;
    seen := array[]::text[];
    for item in select * from jsonb_array_elements(entry.value) loop
      if jsonb_typeof(item) is distinct from 'string' or (item #>> '{}') !~ '^[a-zA-Z0-9_./:#-]{1,240}$'
        or (item #>> '{}') = any(seen)
        or (item #>> '{}') in ('__proto__','constructor','prototype') then return false; end if;
      seen := array_append(seen, item #>> '{}');
    end loop;
  end loop;
  seen := array[]::text[];
  for item in select * from jsonb_array_elements(value->'blocks') loop
    if jsonb_typeof(item) is distinct from 'object'
      or item - array['id','parent','before','title','body','url','label','type','rich','style','layout','language','alt','icon','variant'] <> '{}'::jsonb
      or not (item ?& array['id','parent','title','body','url','label'])
      or jsonb_typeof(item->'id') is distinct from 'string' or item->>'id' !~ '^[a-zA-Z0-9_./:#-]{1,240}$'
      or item->>'id' in ('__proto__','constructor','prototype') or item->>'id' = any(seen)
      or jsonb_typeof(item->'parent') is distinct from 'string' or item->>'parent' !~ '^[a-zA-Z0-9_./:#-]{1,240}$'
      or item->>'parent' in ('__proto__','constructor','prototype')
      or jsonb_typeof(item->'title') is distinct from 'string' or length(item->>'title') > 300
      or jsonb_typeof(item->'body') is distinct from 'string' or length(item->>'body') > 12000
      or jsonb_typeof(item->'label') is distinct from 'string' or length(item->>'label') > 300
      or jsonb_typeof(item->'url') is distinct from 'string'
      or (item->>'url' <> '' and not public.site_editor_safe_url(item->>'url')) then return false; end if;
    if item ? 'before' and (jsonb_typeof(item->'before') is distinct from 'string'
      or (item->>'before' <> '' and item->>'before' !~ '^[a-zA-Z0-9_./:#-]{1,240}$')
      or item->>'before' in ('__proto__','constructor','prototype')) then return false; end if;
    if item ? 'type' and (jsonb_typeof(item->'type') is distinct from 'string'
      or item->>'type' not in ('paragraph','card','image','audio','video','table','code','math','music','mermaid','markdown','button','icon','logo')) then return false; end if;
    if item ? 'rich' and not public.site_editor_valid_runs(item->'rich') then return false; end if;
    if item ? 'style' and (jsonb_typeof(item->'style') is distinct from 'string'
      or item->>'style' not in ('p','h1','h2','h3','blockquote','ul','ol')) then return false; end if;
    if item ? 'layout' and not public.site_editor_valid_layout(item->'layout') then return false; end if;
    if item ? 'language' and (jsonb_typeof(item->'language') is distinct from 'string'
      or length(item->>'language') > 40) then return false; end if;
    if item ? 'alt' and (jsonb_typeof(item->'alt') is distinct from 'string'
      or length(item->>'alt') > 300) then return false; end if;
    if item ? 'icon' and (jsonb_typeof(item->'icon') is distinct from 'string'
      or item->>'icon' !~ '^[a-z][a-z0-9_]{0,63}$') then return false; end if;
    if item ? 'variant' and (jsonb_typeof(item->'variant') is distinct from 'string'
      or item->>'variant' not in ('primary','secondary','outline','text')) then return false; end if;
    if item->>'type' in ('image','audio','video','logo') and item->>'url' <> ''
      and item->>'url' !~* '^(/([^/]|$)|https?://|media://(image|document)/[0-9]+/)' then return false; end if;
    if item->>'type' = 'table' then
      row_count := 0;
      foreach row_text in array string_to_array(item->>'body', E'\n') loop
        row_count := row_count + 1;
        if row_count > 100 or cardinality(string_to_array(row_text, E'\t')) > 30 then return false; end if;
      end loop;
    end if;
    seen := array_append(seen, item->>'id');
  end loop;
  if value->'navigation' <> 'null'::jsonb then
    if jsonb_typeof(value->'navigation') is distinct from 'object'
      or (value->'navigation') - array['main','more'] <> '{}'::jsonb then return false; end if;
    seen := array[]::text[];
    foreach group_name in array array['main','more'] loop
      if jsonb_typeof(value->'navigation'->group_name) is distinct from 'array'
        or jsonb_array_length(value->'navigation'->group_name) > 30 then return false; end if;
      for item in select * from jsonb_array_elements(value->'navigation'->group_name) loop
        if jsonb_typeof(item) is distinct from 'object' or item - array['id','label','url','icon','src','alt'] <> '{}'::jsonb
          or not (item ?& array['id','label','url'])
          or jsonb_typeof(item->'id') is distinct from 'string' or item->>'id' !~ '^[a-zA-Z0-9_./:#-]{1,240}$'
          or item->>'id' in ('__proto__','constructor','prototype') or item->>'id' = any(seen)
          or jsonb_typeof(item->'label') is distinct from 'string' or length(item->>'label') > 100
          or jsonb_typeof(item->'url') is distinct from 'string'
          or not public.site_editor_safe_url(item->>'url') then return false; end if;
        if item ? 'icon' and (jsonb_typeof(item->'icon') is distinct from 'string'
          or (item->>'icon' <> '' and item->>'icon' !~ '^[a-z][a-z0-9_]{0,63}$')) then return false; end if;
        if item ? 'src' and (jsonb_typeof(item->'src') is distinct from 'string'
          or (item->>'src' <> '' and (not public.site_editor_safe_url(item->>'src')
            or item->>'src' !~* '^(/([^/]|$)|https?://|media://(image|document)/[0-9]+/)'))) then return false; end if;
        if item ? 'alt' and (jsonb_typeof(item->'alt') is distinct from 'string'
          or length(item->>'alt') > 300) then return false; end if;
        seen := array_append(seen, item->>'id');
      end loop;
    end loop;
  end if;
  return true;
exception when others then return false;
end;
$$;

commit;
