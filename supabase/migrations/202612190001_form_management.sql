-- 表單管理（2026-12-19）：獨立表單定義 + 收件匣，取代散落的 Google 表單。
-- 公開只能讀 published 表單定義；收件（form_submissions）不開放 anon
-- 讀寫，公開送出走 Edge Function submit-form（service_role 寫入）。
-- staff 以 site_content.manage 權限管理表單與收件（沿用既有權限，
-- 不新增權限鍵；管理員角色由 has_admin_permission 自動通過）。
-- created_by / ip_hash 以欄位級 grant 保護，不對公開與一般 staff 揭露。
-- 本檔需可重跑：CI 會先套 schema.sql（含本段同步內容）再套全部
-- migrations，因此全程 if not exists / drop policy if exists /
-- on conflict do nothing。
begin;

create table if not exists public.forms (
id uuid primary key default gen_random_uuid(),
slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
title text not null check (length(btrim(title)) between 1 and 200),
description text not null default '' check (length(description) <= 4000),
-- 欄位定義陣列：{key,label,type,required,help,options?}
-- type: text/textarea/select/radio/checkbox/date/phone/email
fields jsonb not null default '[]'::jsonb
check (jsonb_typeof(fields) = 'array' and jsonb_array_length(fields) <= 40),
status text not null default 'draft'
check (status in ('draft', 'published', 'closed')),
-- 可掛活動（site_content 的 event）；活動刪除時表單保留、連結清空。
linked_content_id uuid references public.site_content(id) on delete set null,
success_message text not null default '' check (length(success_message) <= 1000),
created_by uuid references auth.users(id) on delete set null,
created_at timestamptz not null default now(),
updated_at timestamptz not null default now()
);

create index if not exists forms_public_idx
on public.forms (slug) where status = 'published';
create index if not exists forms_linked_content_idx
on public.forms (linked_content_id) where linked_content_id is not null;

create table if not exists public.form_submissions (
id uuid primary key default gen_random_uuid(),
form_id uuid not null references public.forms(id) on delete cascade,
answers jsonb not null check (jsonb_typeof(answers) = 'object'),
status text not null default 'new'
check (status in ('new', 'processing', 'done', 'archived')),
-- 頻率限制用雜湊（Edge Function 以 service role key 為鹽雜湊 IP），
-- 不存原始 IP；欄位級 grant 不給 authenticated，staff 看不到。
ip_hash text,
submitted_at timestamptz not null default now(),
updated_at timestamptz not null default now()
);

create index if not exists form_submissions_inbox_idx
on public.form_submissions (form_id, status, submitted_at desc);
create index if not exists form_submissions_rate_idx
on public.form_submissions (form_id, ip_hash, submitted_at desc)
where ip_hash is not null;

alter table public.forms enable row level security;
alter table public.form_submissions enable row level security;

revoke all on table public.forms from anon, authenticated;
revoke all on table public.form_submissions from anon, authenticated;
-- Column-level read grant: created_by stays private staff audit metadata
-- (比照 site_content).
grant select (
id, slug, title, description, fields, status, linked_content_id,
success_message, created_at, updated_at
) on table public.forms to anon, authenticated;
grant insert, update, delete on table public.forms to authenticated;
-- 收件只給 staff 讀寫且不含 ip_hash；anon 完全無權限。
grant select (id, form_id, answers, status, submitted_at, updated_at)
on table public.form_submissions to authenticated;
grant update (status, updated_at) on table public.form_submissions to authenticated;
grant delete on table public.form_submissions to authenticated;
grant select, insert, update, delete on table public.forms to service_role;
grant select, insert, update, delete on table public.form_submissions to service_role;

drop policy if exists "Anyone can view published forms" on public.forms;
create policy "Anyone can view published forms"
on public.forms
for select
to anon, authenticated
using (status = 'published');

drop policy if exists "Staff can view all forms" on public.forms;
create policy "Staff can view all forms"
on public.forms
for select
to authenticated
using (public.has_admin_permission('site_content.manage'));

drop policy if exists "Staff can insert forms" on public.forms;
create policy "Staff can insert forms"
on public.forms
for insert
to authenticated
with check (
public.has_admin_permission('site_content.manage')
and (created_by is null or created_by = (select auth.uid()))
);

drop policy if exists "Staff can update forms" on public.forms;
create policy "Staff can update forms"
on public.forms
for update
to authenticated
using (public.has_admin_permission('site_content.manage'))
with check (public.has_admin_permission('site_content.manage'));

drop policy if exists "Staff can delete forms" on public.forms;
create policy "Staff can delete forms"
on public.forms
for delete
to authenticated
using (public.has_admin_permission('site_content.manage'));

drop policy if exists "Staff can view form submissions" on public.form_submissions;
create policy "Staff can view form submissions"
on public.form_submissions
for select
to authenticated
using (public.has_admin_permission('site_content.manage'));

drop policy if exists "Staff can update form submissions" on public.form_submissions;
create policy "Staff can update form submissions"
on public.form_submissions
for update
to authenticated
using (public.has_admin_permission('site_content.manage'))
with check (public.has_admin_permission('site_content.manage'));

drop policy if exists "Staff can delete form submissions" on public.form_submissions;
create policy "Staff can delete form submissions"
on public.form_submissions
for delete
to authenticated
using (public.has_admin_permission('site_content.manage'));

-- 預設表單種子（全部 draft，不公開）：依舊站表單盤點設計，
-- 欄位與說明待工作人員確認後再由後台發布；已存在同 slug 時不覆寫。
insert into public.forms (slug, title, description, fields, status, success_message)
values
(
'friendly-medical-consult',
'友善醫療諮詢預約',
'免費友善醫療諮詢（感染科 PrEP/PEP、身心科）。不方便留下聯絡資訊，也歡迎來電 03-5237969 預約。',
'[
{"key":"nickname","label":"你想怎麼稱呼","type":"text","required":true,"help":"可用暱稱，不必填真實姓名。"},
{"key":"consult_type","label":"諮詢科別","type":"radio","required":true,"options":["感染科（PrEP/PEP 等）","身心科（睡眠、情緒等）","不確定，想先聊聊"]},
{"key":"contact","label":"聯絡方式（電話或 LINE 帳號）","type":"text","required":true,"help":"工作人員會用這個方式與你確認時間。"},
{"key":"preferred_time","label":"希望的日期","type":"date","required":false},
{"key":"note","label":"想先讓我們知道的事","type":"textarea","required":false}
]'::jsonb,
'draft',
'已收到你的預約需求，工作人員會盡快與你聯絡確認時間。'
),
(
'substance-support-group',
'物質使用支持團體報名',
'藥愛／物質使用自助互助團體報名。團體內容保密，沒有批判評價。',
'[
{"key":"nickname","label":"你想怎麼稱呼","type":"text","required":true,"help":"可用暱稱。"},
{"key":"session_date","label":"要報名的日期","type":"date","required":true},
{"key":"contact","label":"聯絡方式：電話、LINE 帳號（記得開放搜尋）","type":"text","required":true},
{"key":"email","label":"電子信箱（可收到報名成功提醒）","type":"email","required":true},
{"key":"reason","label":"為什麼想來參加本團體？","type":"textarea","required":true}
]'::jsonb,
'draft',
'已收到報名，工作人員會與你聯絡確認。'
),
(
'volunteer-application',
'志工申請',
'風城部屋志工申請，收到後工作人員會與你聯絡後續培訓安排。',
'[
{"key":"name","label":"姓名或暱稱","type":"text","required":true},
{"key":"phone","label":"聯絡電話","type":"phone","required":true},
{"key":"email","label":"電子信箱","type":"email","required":true},
{"key":"interests","label":"有興趣的服務（可複選）","type":"checkbox","required":false,"options":["篩檢諮詢協助","外展服務","活動支援","行政庶務","宣傳設計"]},
{"key":"availability","label":"可配合的時間","type":"textarea","required":false,"help":"例如：週六下午、平日晚間。"},
{"key":"motivation","label":"為什麼想加入？","type":"textarea","required":false}
]'::jsonb,
'draft',
'已收到你的志工申請，工作人員會盡快與你聯絡。'
),
(
'visit-space-inquiry',
'參訪／空間使用洽詢',
'部屋參訪、空間使用、活動洽談與異業合作洽詢。',
'[
{"key":"organization","label":"單位／團體名稱","type":"text","required":false},
{"key":"contact_name","label":"聯絡人","type":"text","required":true},
{"key":"phone","label":"聯絡電話","type":"phone","required":true},
{"key":"email","label":"電子信箱","type":"email","required":false},
{"key":"inquiry_type","label":"洽詢類型","type":"select","required":true,"options":["部屋參訪","空間使用","活動洽談","異業合作","其他"]},
{"key":"preferred_date","label":"預計日期","type":"date","required":false},
{"key":"headcount","label":"預計人數","type":"text","required":false},
{"key":"note","label":"需求說明","type":"textarea","required":true}
]'::jsonb,
'draft',
'已收到洽詢，工作人員會盡快回覆。'
),
(
'event-registration-template',
'活動報名（範本）',
'活動報名範本：複製欄位或改標題後，掛上對應活動再發布。',
'[
{"key":"name","label":"姓名或暱稱","type":"text","required":true},
{"key":"phone","label":"聯絡電話","type":"phone","required":true},
{"key":"email","label":"電子信箱","type":"email","required":false},
{"key":"headcount","label":"參加人數（含自己）","type":"select","required":true,"options":["1","2","3","4","5 人以上"]},
{"key":"note","label":"備註（飲食、無障礙需求等）","type":"textarea","required":false}
]'::jsonb,
'draft',
'報名已收到，期待與你見面！'
)
on conflict (slug) do nothing;

commit;
