# 表單管理（2026-12-19）

> 內部文件，`docs/` 已在 `_config.yml` exclude，不發布到網站。

## 舊站表單盤點（2026-12-19 查證，未填寫送出任何表單）

| 表單 | 用途 | 欄位 | 個資 | 目前收件方式 |
| --- | --- | --- | --- | --- |
| 友善醫療諮詢報名（forms.gle/qEJ3fM6yNUTVzCRG7，舊站最新公告 id=477 連結） | 感染科 PrEP/PEP、身心科免費諮詢預約 | 表單頁僅擷取到說明文字，欄位未知 | 是（聯絡方式、健康需求） | Google 表單 |
| 藥愛自助互助團體（forms.gle/GnBj1yL8qKChViA28，同上公告） | 物質使用支持團體報名（2026 年度 12 場） | 稱呼、報名日期（選單）、聯絡方式（電話/LINE）、電子信箱、參加原因，皆必填 | 是（敏感：物質使用） | Google 表單 |
| 志工體驗營報名（forms.gle/twm34vD84FLTM5hw7，2025 年招募） | 志工培訓／招募 | 未開啟查證，欄位未知 | 是 | Google 表單（逐年新開） |
| 活動報名（各活動各自 forms.gle，如 2026 同儕聚會） | 單場活動報名 | 依活動而異 | 是 | Google 表單（逐場新開） |
| 義賣訂購（舊站 Love 伴侶 id=143，2020-06） | 義賣小物訂購 | 未知（2020 年表單） | 是（寄送資訊） | Google 表單，是否仍有效待確認 |
| 參訪／空間使用／活動洽談／異業合作 | 洽詢 | 無表單 | — | 電話 03-5237969（舊站聯絡頁） |
| 外展篩檢預約（歷史公告） | 篩檢預約 | 未知 | 是（敏感） | 歷史 Google 表單；現行篩檢走新站問卷系統，不在此功能範圍 |

新站已搬文章中未找到 Google 表單連結（repo 全文搜尋無 forms.gle）；
聯絡頁目前明寫「沒有直接接收一般聯絡訊息的後端表單」。

## 設計

- 資料表：`forms`（slug/title/description/fields jsonb/status
  draft|published|closed/linked_content_id 掛活動/success_message/
  created_by）與 `form_submissions`（form_id/answers jsonb/status
  new|processing|done/archived/submitted_at/ip_hash）。
- RLS：公開（anon）只能讀 published 表單定義；收件 anon 完全無權限，
  公開送出一律經 Edge Function `submit-form`（service_role 寫入）。
  staff 以既有 `site_content.manage` 權限管理表單與收件（不新增權限
  鍵，管理員自動通過）。`created_by`、`ip_hash` 以欄位級 grant 保護，
  比照 site_content；staff 也讀不到 ip_hash。
- 防濫用：honeypot 欄位、同一 IP 雜湊同表單 10 分鐘 5 次、同一表單
  1 分鐘 30 次；IP 只存加鹽雜湊不存原文。欄位必填/型別/長度/選項
  白名單伺服器端驗證，未知答案鍵丟棄。
- 後台：「內容活動」分組新增「表單管理」分頁（admin-forms.js，
  register(ctx) 解耦）；清單、欄位編輯器（text/textarea/select/
  radio/checkbox/date/phone/email、必填、排序）、收件匣（狀態篩選、
  詳情、狀態更新、CSV 匯出含公式注入防護）、掛活動選擇、複製公開
  連結。
- 公開頁：`/forms/` 列出已發布表單，`/forms/?slug=xxx` 渲染單一
  表單；任何頁面放 `<div data-form-slug="xxx"></div>` 可嵌入
  （活動頁嵌入用）。無障礙 label/fieldset、44px 觸控目標、token 色。
- 種子：友善醫療諮詢、物質使用支持團體、志工申請、參訪/空間洽詢、
  活動報名範本，全部 draft，說明標「待工作人員確認」，確認欄位後
  由後台發布。義賣訂購未建種子（品項/金流待確認，且新站已有義賣
  收銀；是否需要線上訂購表單待工作人員決定）。

## 部署順序（合併後）

1. 套 DB migration `202612190001_form_management.sql`（或 schema.sql
   同步段；兩者皆可重跑）。
2. 部署 Edge Function `submit-form`，**verify_jwt=false**：需手動在
   `.github/workflows/deploy-functions.yml` 的 no-verify-jwt 清單
   加入 `submit-form`（workflow 檔無法由 snapshot push 修改），
   或手動 `supabase functions deploy submit-form --no-verify-jwt`。
3. 前端隨 GitHub Pages 發布（本 PR 合併即生效；表單未發布前公開頁
   只顯示「目前沒有開放填寫的表單」）。
4. 工作人員確認種子表單欄位與說明後，逐一在後台改為已發布；
   同步更新聯絡頁「沒有後端表單」文字與舊站公告的 Google 表單連結
   （切換時機由工作人員決定，避免雙軌收件遺漏）。

## 待確認

- 收件權限是否沿用 `site_content.manage`，或需獨立權限鍵
  （如 forms.manage）與更細分工（醫療/團體收件較敏感）。
- 種子表單欄位、團體場次日期呈現方式（目前 date 欄位；舊表單為
  固定場次選單，發布前可改 select 選項）。
- 是否需要收件通知（email/LINE）——目前只有後台新收件計數。
- 義賣線上訂購是否納入、捐款表單是否需要。
- 個資保存期限與封存/刪除政策（收件含敏感資訊）。
