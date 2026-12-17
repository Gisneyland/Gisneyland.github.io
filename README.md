# 風城部屋網站

這是使用 GitHub Pages 建立的靜態網站，主要提供新竹在地 LGBTQ+ 文化活動與健康資源資訊。

## 🌐 網站連結
[https://gisneyland.github.io/](https://gisneyland.github.io/)

## ✨ 特色
- 彩虹漸層導覽列
- Google Translate 語言選單（支援東南亞移工常用語言：印尼、泰語、越南、緬甸、菲律賓、高棉、孟加拉）
- 暗黑 / 明亮 / 自動 模式切換
- 卡片風格內容版型，提升閱讀舒適度

## 🛠️ 本地測試
Windows 建議使用 RubyInstaller 3.3 或 3.4 的 **Ruby+Devkit** 版本；若使用較新的 Ruby 版本，請先確認 MSYS2/Devkit 已完成安裝，否則部分 Gem 會需要本機編譯而失敗。

```bash
gem install bundler
bundle install
bundle exec jekyll serve
```

網站預設會在 `http://localhost:4000` 啟動。提交前可先執行 `node --test tests/*.test.cjs` 與 `bundle exec jekyll build`（詳見下方「本地與自動檢查」）。

## Supabase 問卷設定

問卷支援兩種資料入口：部署 Edge Function 後的安全入口，以及尚未部署時的暫時直接寫入模式。正式環境應使用 Edge Function；`service_role` key 只能存在 Supabase 的 server-side secrets，絕對不可放入網站。

1. 在 Supabase Dashboard 的 SQL Editor 執行最新版 [supabase/schema.sql](supabase/schema.sql)。除了問卷資料表，也會建立新聞/活動共用的 `site_content` 表與 RLS：訪客只能讀取已上架內容，只有 `admin_profiles` 中的工作人員能新增、編輯、刪除與切換上架狀態。匿名使用者只能新增問卷，不能查詢、修改或刪除問卷資料。

   新專案接著須依檔名順序執行 [supabase/migrations](supabase/migrations) 的所有 SQL，才能建立工作人員權限及其餘功能。既有專案請只依序套用尚未執行的 migrations，勿重跑會覆蓋權限的基礎 schema。

   **正式環境現況（2026-12-17 確認）：**下列 migrations 已套用至正式 Supabase，Edge Functions 已部署。尚未啟用：LINE Pay 自動驗證入帳（僅固定收款連結＋人工對帳）、志工邀請信自動寄送、PWA 推播實際發送；這三項在啟用前不要假設會自動運作，詳見各節說明。

   **最新 migrations 部署清單（依序套用，勿跳號）：**

   1. [202612170001_site_content_audit_privacy.sql](supabase/migrations/202612170001_site_content_audit_privacy.sql)：`site_content` 改欄位級 select，排除工作人員稽核欄位 `created_by`。
   2. [202612170002_pos.sql](supabase/migrations/202612170002_pos.sql)：義賣收銀（POS）資料表與產品義賣價。
   3. [202612180001_volunteer_signup.sql](supabase/migrations/202612180001_volunteer_signup.sql)：志工註冊不建立工作人員申請。
   4. [202612180002_volunteers.sql](supabase/migrations/202612180002_volunteers.sql)：志工個人資料、組別、排班與時數。
   5. [202612180003_volunteer_management.sql](supabase/migrations/202612180003_volunteer_management.sql)：志工管理 RPC（負責人／組長權限）。
   6. [202612180004_volunteer_recognition.sql](supabase/migrations/202612180004_volunteer_recognition.sql)：志工勳章與感謝狀。
   7. [202612180005_volunteer_invites_checkin_push.sql](supabase/migrations/202612180005_volunteer_invites_checkin_push.sql)：志工邀請、簽到時數與推播訂閱資料（邀請信與推播發送端尚未啟用）。

   > **順序警告（PR #61）：**`202612170001` 必須在新版前端（`content.js`／`admin-content.js` 明列欄位、不再 `select(*)`）合併並部署到網站**之後**才套用。若先套 migration，舊版前端的 `select(*)` 會因無 `created_by` 讀取權限而失敗，公開活動／新聞會載入不了。正式環境已依此順序完成；新環境或還原時請照此順序，勿先跑 migration 再部署前端。

2. 到 Supabase Dashboard 的 `Project Settings > API`，複製 `Project URL` 與 `Publishable key`（舊介面可能顯示為 `anon public` key），填入 [assets/js/supabase-config.js](assets/js/supabase-config.js)。這個 key 可以公開，但不要放 `service_role` key。
3. 正式環境部署 Edge Function：

```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase secrets set ALLOWED_ORIGIN=https://gisneyland.github.io
supabase functions deploy submit-questionnaire --no-verify-jwt
```

Edge Functions 亦可由 GitHub Actions 自動部署：`.github/workflows/deploy-functions.yml` 會在 `main` 的 `supabase/functions/**` 變更時部署全部 6 個函式（`public-calendar-feed`、`staff-calendar-feed`、`submit-questionnaire`、`screening-payments` 關閉 JWT 驗證；`environment-feeds`、`invite-staff` 保留預設 JWT 驗證）。啟用前須在 repo Settings → Secrets and variables → Actions 設定 `SUPABASE_ACCESS_TOKEN`（需 `edge_functions_write` 權限）與 `SUPABASE_PROJECT_ID`；未設定時 workflow 會明確失敗並提示。

Edge Function 會使用 Supabase 自動提供的 `SUPABASE_SERVICE_ROLE_KEY`，驗證資料格式與請求來源後才寫入資料表。部署後將 `SUPABASE_FUNCTION_NAME` 設為 `submit-questionnaire`，再部署網站。`ALLOWED_ORIGIN` 必須填實際網站網址，不要保留 `*`。

4. 送出測試問卷，到 `Table Editor > questionnaire_responses` 確認資料；測試完成後，刪除測試資料。

若尚未部署 Edge Function，設定檔中的函式名稱留空即可使用暫時直接寫入模式。此模式容易被機器人灌資料，只適合開發測試。

### 問卷照片壓縮與私人儲存

- 照片在瀏覽器本機轉為 JPEG、移除 EXIF／定位資訊，維持比例且不放大；長邊最多 1280 px，依品質與尺寸逐步壓縮，**每張不超過 500,000 bytes（500 KB）**，不是強制填滿固定檔案大小。請確認預覽仍可辨識試劑結果。原檔最多 25 MB；瀏覽器無法解碼的 HEIC 等格式請先轉成 JPEG／PNG。
- 壓縮中不可送出；處理失敗需重新選圖或按「移除照片」。兩張照片合計最多約 1 MB，可降低行動網路流量及 Edge Function 請求大小。
- 照片必須經 `submit-questionnaire` 上傳至 **私人** `screening-test-photos` bucket，不可改用公開的 `site-editor-media`。更新前端後，亦請重新部署此 Edge Function（指令同上），以套用所有照片先驗證再上傳的處理，避免第二張照片無效時留下第一張孤兒檔案。上傳不覆寫既有檔案，且設為不快取；資料庫寫入或上傳失敗時會嘗試清理已上傳照片。
- 程式庫中的 bucket 設定為私人、上限 2,621,440 bytes，僅接受 JPEG／PNG／WebP；函式每張上限 2,500,000 bytes、multipart 上限 6,000,000 bytes。保留舊限制是為了相容尚未更新的頁面，不需為壓縮功能提高 bucket 上限或開放匿名寫入。既有照片不會自動重新壓縮。
- **線上確認：**本次檢查依據版本庫設定，未連線查閱正式 Supabase。請在 Dashboard 的 Storage 確認 bucket 已存在、Public 關閉、大小及 MIME 限制符合上述設定，並確認工作人員 migrations 的讀取權限已套用；勿為此重跑會覆蓋權限的舊 schema。若 bucket 尚未建立，先依既有部署流程安裝 schema 與後續 migrations。壓縮不能修復缺少 bucket、函式未部署、RLS 或儲存空間配額問題。
- 定期依組織保存期限清理問卷及對應物件；刪除資料表紀錄不會自動刪除 Storage 照片。應透過 Storage API 清理，不要直接刪除 `storage.objects` 中繼資料；清理失敗需由管理員追蹤，避免長期累積無主檔案。

正式使用前設定 Resend 郵件：

1. 在 Resend 驗證組織實際擁有的寄件網域，並依 Resend 提供的 DNS 記錄完成網域驗證。選用該網域下的寄件地址，例如 `no-reply@your-verified-domain`。
2. 在 Supabase `Authentication > Emails > SMTP Settings` 啟用自訂 SMTP：Host `smtp.resend.com`、Port `465`、Username `resend`、Password 填 Resend API key，寄件人使用已驗證的寄件地址。SMTP 密碼/API key 只輸入 Supabase Dashboard，不可提交到 Git。

正式收集健康資料前，請將頁面上的保存期限、管理員權限、刪除流程、資料外洩應變窗口改成組織正式政策，不要只保留範例文字。公開問卷端點仍建議加入 rate limit，避免大量機器人提交。

## 本地與自動檢查

```bash
bundle install
node --test tests/*.test.cjs
bundle exec jekyll build
```

GitHub Actions 的 validate workflow（[.github/workflows/validate.yml](.github/workflows/validate.yml)）在 push 到 `main` 與 Pull Request 時執行，不只是 Jekyll build：`jekyll-build` job 先驗證 CDN integrity hashes、跑 `node --test tests/*.test.cjs`，再做 Jekyll build；`supabase-migrations` job 另啟動本機 Supabase，依序套用 `supabase/schema.sql` 與全部 migrations，並執行 `tests/supabase/` 的權限／RLS SQL 檢查。validate 不部署網站、不套用正式 Supabase，也不部署 Edge Functions（函式部署見上方 `deploy-functions.yml` 說明）。

## 管理後台

後台網址為 `/admin/`，使用 Supabase Auth 登入。問卷資料和新聞/活動管理都限 `admin_profiles` 白名單帳號使用；匿名訪客與一般登入帳號無法管理內容或讀取問卷資料。

後台登入頁可申請帳號。申請者需完成 Supabase 電子郵件驗證（若專案有啟用），但帳號不會自動取得後台權限；管理員審核身分後，仍需將使用者加入 `admin_profiles`。忘記密碼可在登入頁寄送重設連結，連結會返回 `/admin/` 設定新密碼。

1. 先在 SQL Editor 執行最新版 [supabase/schema.sql](supabase/schema.sql)，建立/更新問卷、管理員權限與 `site_content` 內容表。
2. 在 Supabase Dashboard 的 `Authentication > Users` 建立 Email/Password 使用者，並完成 Email 驗證（依專案設定而定）。
3. 複製該使用者的 UUID，在 SQL Editor 執行：

```sql
insert into public.admin_profiles (user_id, screener_number)
values ('YOUR_AUTH_USER_UUID', 'YOUR_ASSIGNED_SCREENER_NUMBER');
```

4. 開啟 `https://gisneyland.github.io/admin/` 登入。後台支援篩檢員編號綁定、問卷搜尋/篩選，以及新聞與活動的新增、編輯、刪除和上架管理。

問卷資料不提供匿名讀取、修改或刪除；已核准的工作人員仍只能更新自己帳號的篩檢員編號。新聞與活動公開端只讀取已上架項目。健康資料屬敏感資訊，請只把必要的工作人員加入白名單，並定期檢查 Supabase Auth 使用者與 `admin_profiles`。

### 問卷付款方式

既有專案請在工作人員帳號 migrations 之後套用 [付款方式 migration](supabase/migrations/202611080002_payment_methods.sql)。管理員可在「設定 → 付款方式」新增、編輯或停用方式；預設提供現金、LINE Pay、台灣 Pay、銀行轉帳。已核准且同意個資告知的工作人員，只能讀取已啟用的方式及其收款說明。收款說明不可填寫登入密碼、驗證碼或 API 金鑰。修改或停用方式不會變更既有紀錄。

套用 migration 後請重新部署 `submit-questionnaire`，再發布網站。前台及後台皆可為一個月空窗期的 HIV 或梅毒試劑分別記錄捐款；金額預設為 NT$200，不收款時選「無捐款／不記錄」。

#### 現金收款與日結

套用 [現金收款簿 migration](supabase/migrations/202611080006_cash_ledger.sql) 後再發布網站。問卷捐款欄是填報紀錄，不會建立現金收款或計入日結。

#### 試劑庫存與單據關聯

套用 [問卷單據關聯](supabase/migrations/202611080008_screening_document_links.sql) 前，必須先套用 [認證付款 migration](supabase/migrations/202611080004_verified_payments.sql) 和 [付款對帳 migration](supabase/migrations/202611080005_payment_reconciliation.sql)：前者建立付款訂單資料表，後者加入退款欄位。即使不啟用 LINE Pay 自動驗證，這兩個 migration 仍是單據關聯的 schema 前置條件。之後依序套用 [試劑庫存](supabase/migrations/202611080007_kit_inventory.sql) 和問卷單據關聯 migration。本版使用獨立的站內庫存，沒有同步試算表或外部系統。若已有庫存帳，先確認切換日期及實際期初數量，避免兩邊重複登記。

- 管理員可授予「管理試劑庫存與採購單據」權限，不必同時授予問卷權限。從「試劑庫存」登記到貨、批號、數量與既有採購單號及供應商發票號碼；採購端可按批次核對耗用、報廢及更正，不顯示問卷編號或篩檢結果。
- 庫存頁頂端按試劑顯示目前可用總量。歷史異動可按批號及台北日期查詢，並逐頁往回查看；日期篩選不會改變目前可用總量。
- 有問卷讀取與編輯權限的人員，從已送出的問卷展開「試劑耗用與庫存核對」，確認批次與實際數量後扣庫。送出問卷或付款本身不扣庫；免費篩檢也須登記。實際多用時才選「追加耗用」，連線不明時不要改用此選項重登。
- 管理員可在問卷關聯既有現金收款及捐款收據號碼，另可查看已關聯的 LINE Pay 訂單。供應商發票留在庫存批次；問卷關聯不會入帳、不會開立發票或收據，也不把篩檢資料交給付款平台。

#### 現金操作

1. 已核准且已同意隱私告知的工作人員可開啟「收款與對帳 → 現金收銀台」，輸入唯一收款編號、本筆金額及對方交付的現金。畫面即時計算找零，金額不足不能確認。找零後按「確認現金已收」；只登記找零後留下的本筆金額，交付現金與找零不入帳。問卷捷徑不帶入資料或預填金額。每筆現金只登記一次，重試使用原編號；不要填入受檢者資訊、問卷編號或篩檢結果。
2. 只有管理員可依編號查到原收款後修正金額或登記退款。更正輸入的是**更正後的原收款總額**，不是差額；退款輸入的是**這一次退還的金額**。兩者都另留紀錄，不覆寫原收款。若未收到登記確認，請在原頁用原操作重試；若已離開頁面，先請管理員查帳，尤其不要重複登記退款。
3. 管理員及具會計權限的人員可在「現金會計」依台灣日期查閱現金淨額。查詢後輸入期初零用金與實際盤點金額，可試算預期現金與差額，不會儲存或入帳。試算只適用同一天、相同收款範圍的現金；先前交接款或其他現金進出請另行核對。隔日退款或更正計入實際登記日。現金帳和 LINE Pay 分開；改用其他付款方式前先確認原款已退款或未收取。

既有專案需再套用 [付款連結 migration](supabase/migrations/202611080003_payment_method_links.sql)。管理員可為 LINE Pay、台灣 Pay 等付款方式設定付款服務提供的 HTTPS 收款連結。選取有連結的方式後，前台問卷會顯示「前往付款（另開視窗）」，原問卷會保留；請在付款頁確認金額，付款後返回問卷。網站不會將問卷內容或金額加到連結，也不會自動確認付款結果。

#### LINE Pay 自動驗證入帳（尚未啟用）

**正式環境尚未啟用 LINE Pay 自動驗證**：目前僅固定收款連結＋人工對帳，填報金額不列為已收款。以下為日後啟用時的步驟。固定收款連結無法自動對帳。若有 LINE Pay Online API 商家資格：

1. 依序套用 [認證付款 migration](supabase/migrations/202611080004_verified_payments.sql) 和 [付款對帳 migration](supabase/migrations/202611080005_payment_reconciliation.sql)。
2. 在 Supabase Edge Function secrets 設定 `LINE_PAY_CHANNEL_ID`、`LINE_PAY_CHANNEL_SECRET` 和 `ALLOWED_ORIGIN`（實際網站來源）。測試專案使用 `LINE_PAY_SANDBOX=true` 與沙盒憑證；正式專案使用 `LINE_PAY_SANDBOX=false` 與正式憑證。不要在測試模式使用正式資料。
3. 重新部署 `submit-questionnaire`，並以 `supabase functions deploy screening-payments --no-verify-jwt` 部署付款函式。建立付款連結時仍須由函式驗證工作人員身分；LINE Pay 回傳入口無須登入，但須經商家 API 確認。網站的 `SUPABASE_FUNCTION_NAME` 必須設定為 `submit-questionnaire`。
4. 在「設定 → 付款方式」為指定方式選擇 LINE Pay 驗證模式。問卷送出時會儲存篩檢資料並建立待付款訂單，接著才能前往付款。付款平台只會收到隨機訂單編號、金額及一般捐款資訊，不會收到篩檢或受檢者資料。

後台的付款訂單與手動填報的捐款分開。只有 LINE Pay 證實已收款才會入帳；退款金額另列，不改寫原確認時間。「查詢並對帳」只查證付款和更新本站紀錄，不會請款、重開付款或退款。

在 Supabase Cron 建立每五分鐘執行的 HTTP POST 工作，指向 `<SUPABASE_URL>/functions/v1/screening-payments`，指定 `Content-Type: application/json`，請求內容為 `{"action":"reconcile_batch"}`。在 Edge Function secrets 設定隨機的 `PAYMENT_RECONCILIATION_SECRET`，從 Supabase Vault 讀取同一密鑰填入排程請求的 `x-reconciliation-secret` 標頭。勿把密鑰寫入 SQL、版本庫或日誌。每批最多查詢五筆，單筆排程查詢至少間隔十五分鐘。啟用後監控回應的 `failed` 和 `unresolved` 計數；若有積壓或連續出錯，請由管理員查核。

送出問卷後若未收到回應，請在原頁面重試：若原資料已儲存，重試會取回原訂單，不會覆寫原問卷。關閉或重新整理頁面後則無法重用該次送出。原送出帳號可查詢本站已記錄的付款狀態，不會觸發請款；升級前沒有提交收據的舊訂單須由管理員處理。若付款卡住或結果不明，請先在後台對帳，再以原訂單編號在 LINE Pay 商家平台查核。查無交易不等於原付款連結已失效；本站不會解除原訂單的付款鎖定或重新建立付款。確認原交易未收款、也不再可能付款後，才可由工作人員改用固定連結並人工對帳。

刪除問卷會解除財務訂單與問卷及試劑類別的關聯，不會刪除原帳務紀錄。付款方式的新增、編輯與停用仍在「設定 → 付款方式」。上線前由資料管理及財務負責人分別核定問卷（含照片）與帳務紀錄的保存期限、刪除程序與稽核方式。不要在帳務備註中保留受檢者身分或篩檢結果。

正式啟用前，請先在沙盒驗證成功、取消、回傳遺失、重複回傳，以及扣款後本站暫時無法寫入時的對帳。沙盒驗證完成前，可維持固定連結並由工作人員人工核對，不把填報金額列為已收款。

#### 委派會計權限

依序套用 [會計權限 migration](supabase/migrations/202611080009_accounting_access.sql)、[付款清單 migration](supabase/migrations/202611080010_accounting_payment_list.sql) 和 [現金日結摘要 migration](supabase/migrations/202611080011_accounting_cash_day_total.sql)，再發布網站。若尚未部署支援會計權限的 `screening-payments`，請先重新部署該函式。管理員可在工作人員管理為已核准、已同意隱私告知的人員勾選「查看會計資料與查證付款（不含篩檢資料）」。若只負責對帳，不需授予問卷、庫存或員工管理權限。

在「收款與對帳」可按日查閱現金流水，或依 LINE Pay **訂單建立日期**（台北時間，每次最多 31 天）及狀態查看清單和摘要。摘要反映符合條件的訂單目前的付款與累計退款狀態，不是款項確認日或退款日的入帳報表。仍可用完整的付款訂單 UUID（不是交易編號）精確查找，包括已解除關聯的訂單。會計查詢不回傳問卷編號、試劑類別、篩檢結果、照片或受檢者資料。未同時具備問卷查看權限的會計人員不能登記現金收款；現金更正、退款登記及問卷單據關聯仍限管理員。

#### 對帳層（金流、庫存與篩檢紀錄）

套用 [對帳層 migration](supabase/migrations/202612130001_reconciliation_layer.sql) 後，後台出現「對帳」分頁（管理員；有庫存管理權限者僅見盤點）。原有的資料表與權限不變，金流、庫存和問卷仍各自獨立；對帳層只讀取既有的私人關聯，輸出問卷編號、類別、金額與數量，不含問卷內容。

- **待領用：** 有篩檢判讀、卻沒有「初次耗用」庫存紀錄的問卷會列為待處理項目；已確認 LINE Pay 付款者優先。待領用由問卷即時計算，不另存預留，所以不會與實際脫節；若數量超過可用庫存，總覽會提示不足。
- **現金配對建議：** 尚未對應的現金收據可按「找配對」，系統以淨額與 14 天內日期找出相符的問卷捐款（只計入入帳方式為「現金」的付款方式，已確認 LINE Pay 者不計入）。只提供建議，仍須管理員確認才建立對應；另會標示已對應但金額與問卷捐款不符者。
- **簽註說明：** 不需調整的差異（例如試劑非由本站庫存提供）由管理員簽註原因並留下紀錄，可重新開啟。請勿在說明填寫個人資料。
- **庫存盤點：** 庫存人員登記實際數量。盤點不會自動改庫存；有差異時需按「依盤點更正」，留下庫存更正紀錄，差異才會結清。超過 35 天未盤點會提示。
- **去識別化月報與月結：** 月報只含篩檢陽性／陰性數、庫存收發、LINE Pay 與現金金額、未結項目；已月結的月份一律顯示當時保存的快照。月結保存快照，不可撤銷，僅限已結束的月份；仍有未結項目時需明確確認，快照會記錄當時的未結數。

#### 對帳層強化（取代原本的推測）

套用 [強化 migration](supabase/migrations/202612140001_reconciliation_hardening.sql) 後：

- **入帳方式：** 付款方式新增必填的「款項實際入帳方式」（現金、銀行轉帳、其他；可驗證的 LINE Pay 固定為 LINE Pay）。現金對帳只比對「現金」方式，不再以後五碼推測。既有的現金、銀行轉帳、台灣 Pay、LINE Pay 會自動歸類，**自訂的付款方式需管理員編輯一次補上**，否則總覽會提示且不納入現金對帳；資料庫對未分類的舊資料列只在下次編輯時強制必填。
- **送出時間：** 問卷新增由資料庫寫入、用戶端不可改的 `submitted_at`；月報與日期比對都以它為準。既有資料以建立時間補上並標記為估計值，月報會註明。
- **退款日期：** 退款變動由資料庫記錄在退款事件表，月報依「系統首次偵測到退款」的月份計算，不是 LINE Pay 的退款日；既有退款以訂單確認時間補登並標示估計。
- **簽註綁定內容：** 簽註會記錄當時項目內容的指紋；金額或狀態之後變動，項目會回到待處理並標示「內容已變動，需重新簽註」。此 migration 之前的簽註維持原效力。

此 migration 已套用至正式 Supabase。日後若在新環境重建，仍請先在隔離環境套用，並用測試資料核對各項差異是否如預期出現，再套用到正式環境。

#### 總務中心

套用 [總務中心 migration](supabase/migrations/202612150001_resource_center.sql) 後出現「總務」分頁：自訂收款帳戶與會計科目、產品與類別、各項對帳檢查的開關，付款方式可指定收款帳戶，庫存批號可歸屬產品。停用以開關代替刪除，已被引用的資料不會失聯。頂端的色塊是 PDCA 的檢查步驟：每項顯示與定義不一致的筆數，點選跳到修正區。管理員管理財務定義；庫存權限者管理產品與類別，沿用既有權限，未新增權限種類。[活動中心 migration](supabase/migrations/202612160001_activity_center.sql) 補上活動類別、頻率與細項、材料（表單、講義、海報）、新聞與活動的關聯；`resource_links` 讓產品、帳戶、材料可連到活動或 HIV／梅毒篩檢，點資源即連結或取消。現金金額不符可設容許差額（元）；頂端有可關閉的圖示教學。活動頻率目前只是分類標示，不會自動產生場次。上述 migrations 已套用至正式 Supabase。

### 志工管理與志工專區

志工與工作人員共用 `/admin/` 入口註冊與登入，系統依帳號分流；`/volunteer/` 僅轉址到 `/admin/`，不是獨立的註冊／登入頁。志工註冊帶 `account_kind: 'volunteer'`，不會建立工作人員申請，也沒有任何後台權限。首次登入填顯示名稱並同意個資告知後，可看到：我的任務（時間、負責工作人員、組長、注意事項）、累計時數與場次、勳章與進度、組別注意事項與可尋求的協助，並可列印感謝狀。

- **組別：** 管理員或具 `site_content.manage` 的工作人員在後台「志工」分頁建立組別，每組指定一位負責的工作人員，並填寫注意事項與求助管道。志工申請加入，由負責工作人員或組長核准。
- **組長：** 只有工作人員能指派組長。組長可在志工專區處理「自己組別」的成員核准、排班指派、確認候補、登記時數，不能新增時段、不能再指派或移除其他組長。
- **排班：** 工作人員建立時段（活動、時間、需求人數、是否自動確認、注意事項）。志工可自行報名，額滿進候補，有人取消時依報名順序遞補；也可由工作人員或組長直接指派。
- **隱私：** 志工只看得到負責工作人員的暱稱和組長的顯示名稱；電話只有該組的負責人與組長看得到。所有讀寫都經過 RPC，資料表沒有對外授權。
- **勳章：** 依累計時數與場次即時計算（預設：初次服務、10／30／100 小時），管理員可在後台調整門檻。時數由工作人員或組長在時段開始後登記。
- 簽到與時數自動連動已提供（見文末「志工：邀請、簽到時數、推播與統一入口」）。尚未提供：志工未註冊就由工作人員代為建檔；志工邀請信自動寄送與 PWA 推播發送尚未啟用，需另行通知志工。

### 義賣收銀（POS）

「收銀」分頁供義賣週邊與活動擺攤使用，任何已核准且同意個資告知的工作人員（含志工帳號）都能開班與結帳。商品、價格在「總務」分頁新增產品時填「義賣價」（空白＝不賣）。流程：開班（攤位、零用金、可關聯活動）→ 點商品加入 → 選收款方式 → 結帳 → 結班（清點現金，系統比對應有現金與差額）。

- 義賣自成一本帳（`pos_*` 資料表），不寫入現金帳冊，因為現金帳冊會與問卷比對；混入會產生假的「收據未連結」對帳項目。
- 庫存以異動加總，結帳在同一交易內鎖定商品並扣庫存，不會超賣；作廢（僅管理員、僅限未結班次）會補回庫存。補貨與盤點調整需 `inventory.manage`。
- 每人同時只能有一個開啟中的班次；重送結帳以 request id 去重。
- 尚未提供：離線收銀、電子發票、條碼掃描、折扣、LINE Pay 以外的刷卡串接，以及義賣資料進月結對帳層。

## 活動行事曆與 ICS

### 活動簽到、刪除簽核與衛生局文件

套用 [202612120001_attendance_and_health_documents.sql](supabase/migrations/202612120001_attendance_and_health_documents.sql) 後，後台「簽到與文件」（需「管理網站內容與行事曆」權限）提供：

- **電子簽到：**為活動場次建立簽到入口與時間窗，產生 `/checkin/?t=…` 網址（可製成 QR Code）。時間窗外、場次取消或活動未發布時伺服器拒收；送出後裝置會清除姓名與簽名。系列拆分會一併移轉場次的簽到入口。簽到資料與篩檢問卷分開，預設保存三年。
- **刪除簽核：**工作人員申請刪除，須由**另一位**管理員核准才會刪除；稽核紀錄只存筆數，不含個資。
- **衛生局文件：**管理員新增範本版本（適用單位、版本、生效日、欄位 JSON，可停用）；簽署時將範本快照存入文件，新版本不會改寫已簽署文件。
- **表單檔：**管理員可為範本上傳空白表單（PDF／PNG／JPG），存於私有 bucket `health-document-files`（5 MB 以內、上傳後不可覆寫），具內容管理權限者可用 60 秒簽名連結下載。簽署時文件快照會記錄當時的檔案清單。
- **個人印章與 PDF：**管理員把印章圖（PNG／JPG）指派給特定工作人員（每人一枚使用中）；只有該工作人員匯出 PDF 時才會套用自己的印章，固定位於右下角並標註「電子用印」與日期，每次用印記錄在 `health_document_stamp_uses`。印章位置與清晰度不做隨機化，避免電子用印被誤認為實體蓋章；未被指派印章者匯出的 PDF 不含印章。
- **作廢、更正與輸出：**已簽署文件不會被改寫。管理員可填寫原因作廢；更正會建立新的簽署文件並作廢原文件（連結替代文件），更正文件以紙本親簽後掃描留存。「已簽署文件」可輸出為固定版面並列印（含範本版本、欄位、簽署時間與文件編號，不自動套印印章）。
- **專屬版面：**每個範本版本可設定紙張方向、欄數、簽名位置與頁首／頁尾文字，輸出時依簽署當時的快照套用，因此各衛生局可有不同版面。
- **簽到限制：**同一場次同姓名與單位只能簽到一次，且每場次每分鐘最多 20 筆（伺服器端以鎖定確保不被併發繞過）。
- **減少人工：**
  - 選擇活動後自動帶入場次日期與簽到時間窗（活動開始前後各 1 小時，全天活動預設 09:00 起 2 小時），仍可修改。
  - 每個簽到入口直接顯示並可下載 QR Code，於瀏覽器本機產生，入口代碼不會傳給第三方。
  - 範本欄位以表單編輯，可設定預填來源：活動名稱、場次日期、活動地點、簽到人數（只帶入人數，不帶姓名）。預填只填入尚未編輯的欄位。
  - 管理員分頁標籤顯示待簽核的他人刪除申請數；自己申請的案件不能自行簽核。
  - 「即將到期的簽到紀錄」列出 60 天內到期的紀錄，可一鍵申請刪除；到期不會自動刪除，仍須另一位管理員簽核。
  - 用印只套用於文件的簽署人本人；其他人匯出的 PDF 不含印章。
- **人工替代：**既有紙本與人工流程不變。尚未向各衛生局確認電子簽署是否被接受前，請維持紙本或人工處理。

印章須由有權單位依其規定授權使用；電子用印是否被各衛生局接受仍待確認。以下為上線前仍須確認的需求：

- 簽到應綁定具體活動場次，提供該場次的 QR Code 與共用公務裝置入口，並僅在設定時間窗開放。重複活動的單場改期、取消、時間調整及系列拆分都須在伺服器端處理場次與入口的一致性；QR Code 本身不能證明身分或到場。共用裝置送出成功後須清除個人資料與簽名。
- 簽到資料須與篩檢問卷分開、依權限查看，預設保存三年供年度結案使用。個別或批次刪除須經簽核，保存期限屆滿不代表可自動刪除。上線前應確認簽核人權限、與申請人的職責區分、例外保存及稽核紀錄。
- 各衛生局的表單與印章預計由管理人員在設定頁上傳，透過可自訂編輯器設定各文件的欄位與自動化。文件範本需記錄適用單位、版本、生效日、停用狀態及欄位對應；新版本不得改寫已簽署文件。只預填必要資料，不自動帶入篩檢結果、捐款或內部備註。
- 表單、印章及完成文件需私有儲存、分權限及留存操作紀錄；簽署後須保留範本版本、時間與完整性資訊，更正或作廢須另留原因。依各單位要求輸出固定格式，並支援授權查詢、下載及列印。
- 對各衛生局逐一確認文件與版本、電子簽名或親簽要求、固定版面、匿名程度、電子留存及保存／銷毀規則；尚未確認前維持紙本或人工處理，不假設電子簽署可被接受。

上線前須在隔離的 Supabase 環境以非正式資料驗證權限、場次變更、刪除簽核、私有儲存及共用裝置清除；也須先確認資料庫、Storage 與設定的備份和還原程序。Git 提交或 Release 只記錄程式版本，並不備份或回復 Supabase 資料，不能取代還原演練。

後台可訂閱個人工作行事曆。需先套用 [202610220001_staff_calendar_subscriptions.sql](supabase/migrations/202610220001_staff_calendar_subscriptions.sql)，再部署 `staff-calendar-feed`：`supabase functions deploy staff-calendar-feed --no-verify-jwt`。訂閱網址是存取密鑰，請勿分享或提交到 Git；行事曆軟體會依自身排程更新，並非即時推送。

活動頁預設開放時段依[風城部屋團隊資訊](https://hackmd.io/@HsinchuPride/Welcome)設定為每週二至週六 14:00–22:00；DGPA 辦公日曆標記的國定假日不排開放時段。套用排程 migration 後，可在後台編輯固定週時段與單日例外；單日例外優先於固定時段及國定假日。假日日曆 JSON 取自 [TaiwanCalendar](https://github.com/ruyut/TaiwanCalendar)，其資料源為[政府資料開放平台的政府行政機關辦公日曆表](https://data.gov.tw/dataset/14718)，年度資料發布後由上游更新。

活動頁的「匯出 .ics」會下載從當日至目前可取得年度範圍的開放時段、國定假日、補班日，以及已上架活動；時間採用 `Asia/Taipei`。若要新增或編輯活動，需先完成上方 Supabase `site_content` migration，並由授權工作人員在 `/admin/` 上架。

公開訂閱：部署 `public-calendar-feed`（`supabase functions deploy public-calendar-feed --no-verify-jwt`）後，活動頁會顯示「訂閱活動與外展篩檢」及複製網址。訂閱內容為已上架活動（重複活動僅預告當季，單場取消標示 `STATUS:CANCELLED`），並整合所有已核准篩檢員的外展規劃（`screening_preferences`）；外展只公開日期、時間與地點，相同時段與地點自動合併，不含篩檢員、暱稱或規劃名稱，並附連回活動頁行事曆的連結，供臨時取消時查證。更新由行事曆軟體定期輪詢，並非即時推送。

外展異動：套用 [202611080014_outreach_slot_changes.sql](supabase/migrations/202611080014_outreach_slot_changes.sql) 後，具「內容管理」權限者（含管理員）可在後台「新聞與活動」行事曆點選外展時段，代篩檢員取消（例如天候不佳）、調整時間或加註公開備註，並可「恢復原定」。異動只依原定日期、時間與地點對應，不記錄也不公開篩檢員；網站行事曆會顯示外展時段與取消／調整狀態（`public-calendar-feed?format=json`，快取約 1 分鐘），訂閱行事曆則標示 `STATUS:CANCELLED` 或新時間，實際更新時間仍取決於行事曆軟體。

後台另提供全球地名搜尋、瀏覽器授權定位、七日天氣、農曆節氣，以及月相、行星方位與天象計算；顯示時間一律採台北時間 UTC+8。全球災害區分 USGS 地震事件、GDACS 衝擊評估與 NOAA 海嘯公告，不等同全球完整即時預警。GDACS／NOAA 須另外部署只讀代理函式，詳見 [environment-feeds 部署與資料來源說明](supabase/functions/environment-feeds/README.md)。未連線或過期時顯示無法確認，不代表沒有警報；應以當地政府避難指示為準。

後台「新聞與活動」以共用工具列篩選全部／新聞／活動，並可切換行事曆或內容管理工作區。行事曆保留月、週、日、列表模式；內容管理提供編輯、發布開關與更多選單中的刪除操作。新增與編輯在原生對話框進行，手機為全螢幕，關閉或 Esc 會確認未儲存變更。天氣、農曆、天文及災害內容收納在環境資訊抽屜，收合後仍保留地點、今日天氣及災害來源連線摘要。所有資料寫入權限及刪除確認維持不變。

後台行事曆訂閱需先在 SQL Editor 執行 [202610220001_staff_calendar_subscriptions.sql](supabase/migrations/202610220001_staff_calendar_subscriptions.sql)，並部署 `staff-calendar-feed` Edge Function（`supabase functions deploy staff-calendar-feed --no-verify-jwt`）。每位工作人員可建立自己的訂閱網址；網址是存取密鑰，請勿分享，並可在後台撤銷。訂閱內容只含已發布新聞/活動及本人最近一次篩檢規劃；更新頻率由行事曆軟體決定。

後台與前台共用 `site-mode` 主題偏好，頁面開啟時即套用亮色／暗色／自動模式；登入區、管理工作區、狀態標籤與行事曆一併適配。後台主題切換按鈕可切換亮／暗色，另有重設為「自動」的按鈕；自動模式即時跟隨作業系統設定，其他分頁變更主題偏好也會同步套用。

### 排程資料更新

既有專案請先在 Supabase SQL Editor 執行 [202610180001_calendar_scheduling.sql](supabase/migrations/202610180001_calendar_scheduling.sql)；新專案需先執行 schema.sql，再執行此 migration。這不會重建活動資料，既有日期活動維持整天。新增活動時間與座標、營業設定的寫入必須在 migration 後才能使用，讀取舊活動仍相容。

- 週檢視為週日至週六逐日分組的新聞／活動清單，沒有時間軸；週次採週日起算，例如 2026/10/18 為第 43 週。
- 日檢視顯示完整 00:00–24:00、整天新聞／活動、現在時間線與過去時段背景遮罩；活動文字不套模糊。
- 清單預設定位現在附近，可向上／下延伸日期範圍，每次 30 天，支援回顧與未來排程。內容以每頁 500 筆讀取，避免只呈現單次查詢上限內的資料。
- 「現在」按鈕位於前後按鈕中間，依模式顯示目前月份、週次、日期或時分；點標題可選 1900–2200 年。
- 活動可設整天（結束日期含當日）或指定起訖時間（結束時間不含在範圍內），支援跨午夜；全部以 Asia/Taipei 儲存與顯示。
- 活動地點與後台常用篩檢地點使用 Photon 搜尋，無結果、逾時或失敗時改用 OpenStreetMap Nominatim（僅在主動搜尋或地圖選點時查詢，備援請求間隔至少一秒）。仍可點選地圖、拖曳標記；活動地點另可輸入經緯度，服務離線時保留手動座標，使用 OpenStreetMap 圖磚。
- 後台「常用地點與時段」可刪除最後一筆安排並儲存，表示沒有固定篩檢排程或休假；重新登入仍維持空白，問卷不會預填排程地點。需要時可再新增安排。
- 店面圖示可編輯固定星期時段或單日休館／開放例外；每日至多一段營業區間，跨午夜需分兩日設定。「恢復預設」會還原原始週規則，或移除單日例外。公開備註會用於前台及匯出，勿填內部敏感資料。
- 前台活動詳情及 ICS 共用活動時間、座標與營業例外；缺少政府日曆年份會提示假日可能不完整。

測試：`node --test tests/calendar-model.test.cjs tests/environment-feeds.test.cjs`。SQL 的實際套用與線上權限仍需在 Supabase 驗證；本機瀏覽器寫入測試使用記憶體替身，未修改真實活動或營業資料。

所有單元測試可執行 `node --test tests/*.test.cjs`。按鈕與後台初始化的瀏覽器回歸測試使用 Node.js 22+ 與本機 Chromium：先執行 `bundle exec jekyll build`，再執行 `CHROMIUM_BIN=/usr/bin/chromium node --test tests/*.test.cjs`（請依環境調整 Chromium 路徑）。未設定 `CHROMIUM_BIN` 時會略過瀏覽器測試。測試使用替身帳號並封鎖外部服務，不會存取或修改正式 Supabase 資料。

## 前台網站編輯器（管理員）

**部署必要步驟：**先套用 `schema.sql` 與既有工作人員 migrations，再在 Supabase SQL Editor 依序執行 [202610200001_site_editor.sql](supabase/migrations/202610200001_site_editor.sql)、[202610200002_site_editor_rich.sql](supabase/migrations/202610200002_site_editor_rich.sql)、[202610200003_site_editor_media.sql](supabase/migrations/202610200003_site_editor_media.sql)、[202610200004_site_editor_components.sql](supabase/migrations/202610200004_site_editor_components.sql)。最後一份擴充既有文件驗證器，允許按鈕、圖示、Logo 及既有圖片等受限屬性，不重設草稿或已發布內容，不改變 RLS／發布權限。單獨重跑 `schema.sql` 不會安裝編輯器資料表、富文字／元件驗證或素材上傳權限。不需要 service-role 瀏覽器金鑰。

在任一公開頁面使用右上角工作人員登入。只有 `admin_profiles` 中 `account_role = administrator`、`approval_status = approved` 且已記錄 `privacy_consent_at` 的帳號，會看到登入圖示旁的編輯按鈕；一般篩檢員即使有內容管理權限也不可使用。管理後台 `/admin/` 不可透過此工具修改。

- 按登入旁的鉛筆進入就地編輯；旁邊提供復原、重做與儲存。精簡浮動操作列直接提供頁面切換、儲存、預覽、發布、還原已發布及結束編輯，不再另開「網站微調」設定視窗，也不顯示文字／節點識別碼清單。再次按鉛筆或關閉按鈕結束編輯，回到已發布版面。
- 浮動操作列、導覽編輯、文字工具列及元件屬性欄位沿用網站亮／暗色主題；新增按鈕的四種預設樣式、圖示與 Logo 也與頁面主題一致。
- 點擊網站文字直接修改；選取文字後顯示隨捲動定位的樣式工具列，提供標題、段落、引文、編號／列點、粗體、斜體、底線、螢光筆、字色、上下標及連結。混合段落保留原有巢狀標記與互動，僅修改個別文字節點；問卷、登入、行事曆等功能性控制項受保護。
- 點選元件後使用其下方「＋」新增段落、卡片、圖片、音訊、影片、表格或程式碼／數學／樂譜／流程圖／Markdown 區塊。長按元件再拖曳可調整同一容器順序；浮動工具亦提供上移、下移及刪除，鍵盤操作不必拖曳。空白文字或語法內容按 Backspace／Delete 可移除，輸入法選字期間不會觸發刪除；媒體可經長按後的刪除操作移除，復原可找回草稿內容。
- 「＋」亦可新增按鈕、Material 圖示與 Logo；點選元件的「編輯元件屬性」修改允許的文字／連結、按鈕預設樣式、Material 圖示名稱或圖片／Logo 網址與替代文字。既有靜態圖片、圖示與連結式按鈕也可就地修改、排序與刪除，操作可復原；問卷、登入、行事曆、工具列等功能按鈕及其圖示不開放移除。不接受任意 HTML、SVG 或 CSS。
- 原生 `<button>` 預設視為可能帶有程式行為，保持受保護；只有開發者已確認沒有功能性事件、並在原始碼明確標記 `data-site-editor-static="true"` 的靜態按鈕才可編輯。編輯器不會自行推測或解除功能按鈕保護。
- 表格以 Tab 分欄、換行分列；語法區塊提供來源編輯與即時預覽，程式碼只顯示、不執行。內建安全預覽支援常用 LaTeX 分數／根號／上下標、單聲部 ABC 樂譜、Mermaid 流程圖及 Markdown 基本文字／清單／連結等子集；不是完整 TeX、ABC 或 Mermaid 引擎，未支援的語法保留原文並提示，不載入或執行使用者 HTML／JavaScript。
- 媒體可貼上有權使用的公開網址、選擇網站現有媒體，或上傳本機 PNG、JPEG、WebP、GIF、MP3、OGG、WAV、MP4、WebM（每檔最多 10 MB）。外部開源素材請先取得檔案網址並確認授權，編輯器不會自動搜尋或授權第三方圖庫。**上傳檔案即為公開素材，不受私人草稿保護**；上傳前會再次確認。新素材使用獨立 `site-editor-media` bucket，只有合格管理員可新增，不存取私人問卷照片；刪除草稿元件不會刪除已上傳檔案。
- 編輯模式下直接點選網站導覽連結，就會在導覽列旁顯示文字、網址、Material 圖示、Logo／圖片網址、替代文字與排序／刪除操作，不會跳頁。「導覽 ＋」可切換「主要導覽／更多導覽」並新增項目，即使該區已清空仍可新增；既有圖示與圖片會預填，清空對應欄位可移除該視覺元素。按「套用至草稿」才修改導覽，刪除會確認，所有操作都可復原／重做。「更多」與回頂端按鈕保留；既有連結保留原節點及響應式樣式，不透過刪除導覽移除實體頁面。圖片只接受安全公開網址，不接受原始 SVG／HTML。
- 導覽文件可選欄位為 `icon`、`src`、`alt`；省略視覺欄位表示保留原始元素，`icon: ""`／`src: ""` 才明確移除圖示／Logo。帶有程式處理或互動語意的來源導覽控制項不納入編輯，「更多」、登入及其他功能按鈕不受導覽 CRUD 影響。
- **儲存草稿 → 預覽 → 離開預覽／結束編輯 → 重新開啟 → 發布已儲存草稿**。預覽先儲存私人草稿，僅目前管理員瀏覽器可見，不會向訪客讀取草稿。進入預覽會隱藏浮動編輯操作，手機也能查看完整草稿頁面；固定預覽工具列可「重新開啟編輯器」（保留預覽）或「離開預覽」。工具區的編輯按鈕也可保留預覽重新編輯。結束編輯會恢復已發布版面；草稿仍可重開。頁面選單先儲存目前頁面及導覽草稿，再前往另一頁繼續編輯。發布一次只原子更新「目前頁面＋全站導覽」，其他頁面草稿需分別發布。
- 多人同時編輯以版本號防止覆寫；收到版本衝突請重新整理，重新檢查其他管理員的最新草稿。就地文字在離開焦點或儲存時寫入草稿。未儲存修改在離頁時提示；復原／重做只在目前登入工作階段保留。
- 「還原已發布」經確認後重新讀取**目前已發布的頁面與全站導覽**，並重新檢查管理員資格及頁面／導覽草稿版本，不是還原成最初的原始碼或保留舊導覽。沒有已發布紀錄才以靜態頁面／導覽為準。還原只修改記憶體內私人草稿，可復原／重做，**不會立即儲存、發布或改動公開內容**；連線失敗、權限撤銷或草稿版本衝突不套用還原，登出／切換帳號後也不接受逾期結果。之後仍須明確儲存與發布才會影響訪客。
- 原始碼結構改版後，無法對應的舊路徑／內容指紋會略過，請重新檢查並編輯；支援既有目錄式公開路徑及 `/404.html` 等靜態 HTML 頁面，但本工具不建立新 Jekyll 檔案／網址，也不刪除實體 GitHub Pages 頁面。

**保護範圍：**問卷與表單、輸入控制、行事曆、動態消息列表、即時狀態、工具按鈕不會擷取為編輯內容；包含這些工具的區段不能移動或刪除。靜態區段排序僅移動原 DOM 節點，受保護工具固定在原位置，保留事件、表單值與動態資料；新聞／活動請使用既有後台。編輯器只保存結構化文字、允許的樣式／Material 圖示名稱、媒體與替代文字、語法來源及連結（站內 `/`、`#`、`?`、HTTP(S)、mailto、tel；媒體僅限 HTTP(S) 或站內絕對路徑），不保存 DOM HTML、登入資訊、使用者回答或健康資料。**勿在公開內容草稿輸入任何個資／健康資料**，發布內容會公開。

`site_editor_drafts` 只有核准並同意個資告知的管理員可讀；`site_editor_publications` 才可匿名讀取。資料表不授予瀏覽器直接寫入，儲存與發布 RPC 均再次檢查管理員資格、驗證結構、使用固定 `search_path`，並在交易中更新頁面與導覽。草稿不存於 localStorage/sessionStorage；登出或切換帳號立即清除編輯介面及記憶體中的草稿，忽略過期請求並恢復已發布版面。同一管理員的例行登入權杖更新會重新確認資格，但成功時保留未儲存草稿與預覽；重新確認發現權限撤銷或失敗時立即清除編輯狀態。尚未安裝 migration／連線失敗時，靜態網站正常顯示，管理員開啟編輯器會收到 migration 提示。

測試：先執行 `bundle exec jekyll build`，再執行 `CHROMIUM_BIN=/usr/bin/chromium node --test tests/site-editor*.test.cjs tests/site-interactions.test.cjs`（Node 22+；包含就地元件、導覽、還原、權限與預覽的本機替身服務 Chromium 流程，不接觸正式 Supabase）。SQL 交易、角色與 RLS 測試位於 `tests/site-editor-database.sql`，元件欄位驗證位於 `tests/site-editor-components-database.sql`；**只能在拋棄式測試資料庫**執行，需安裝 migration、提供 `auth.uid()`，並準備註解所述的管理員／篩檢員／未同意管理員 fixture；測試會 rollback。

完成 migrations 後，以具備測試表寫入權限的帳號執行元件 SQL 驗證；`DISPOSABLE_DATABASE_URL` 必須指向可丟棄的本機／測試 PostgreSQL，**不可指向正式環境**：

```bash
psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/site-editor-components-database.sql
```

## 問卷草稿與後台補填

受檢者檢視填答內容後，可選擇「確認並交給篩檢員」繼續在同一裝置填寫，或「先送出，由篩檢員稍後完成」，後者會以 `status = 'draft'` 儲存（不含篩檢員欄位）。使用前請在 Supabase SQL Editor 執行 [202611040001_questionnaire_drafts.sql](supabase/migrations/202611040001_questionnaire_drafts.sql)，並重新部署 `submit-questionnaire`。具「編輯匿名諮詢與問卷資料」權限的工作人員可在後台詳細資料中修正任何填答與篩檢結果、將草稿標示為已完成；後台也可依處理狀態篩選草稿。匿名諮詢網改為在詳細資料中以 iframe 內嵌，與填答資料並排對照；若對方網站禁止被內嵌，請使用旁邊的「新視窗開啟」。

## 串接上傳檔（疾管署／地方衛生局）

後台「篩檢紀錄」每筆問卷會顯示串接狀態：草稿、待填諮詢代碼、待上傳串接（標示單位）、已上傳串接。可用「串接上傳」篩選器過濾，勾選資料後按上方「產生串接上傳檔」，依 [範例檔 V2503](assets/templates/cdc-anonymous-screening-import-V2503.xlsx) 格式（保留第 1–10 列、從第 11 列起、每檔最多 500 筆、日期為 yyyy/MM/dd、諮詢代碼不含開頭 E）下載 XLSX；若未勾選則使用目前篩選結果。每組諮詢代碼可在問卷詳細資料中指定上傳單位（疾管署或地方衛生局）並標記是否已上傳，同一份問卷因此可有多組代碼分別上傳。使用前請執行 [202611040002_consult_uploads.sql](supabase/migrations/202611040002_consult_uploads.sql)。篩檢單位代碼、篩檢方式等設定只儲存在該瀏覽器。

同時具備「查看篩檢資料」與「編輯匿名諮詢與問卷資料」權限的人員，可在篩檢紀錄使用「批次匯入紀錄」（CSV，每次最多 2000 筆，每 100 筆一批寫入，一律新增、不覆蓋；可下載範本）與「刪除已選取的紀錄」（勾選或全選目前篩選結果，每 100 筆一批，需輸入「刪除」確認，並一併清除陽性試劑照片，無法復原，建議先匯出備份）。使用前請執行 [202611080001_response_batch_manage.sql](supabase/migrations/202611080001_response_batch_manage.sql)。介面在 `assets/js/admin-response-batch.js`，解析與驗證邏輯在 `assets/js/response-batch-model.js`。

若照片清理失敗，頁面會保留待清理路徑並提供重試，路徑也會保存在目前瀏覽器；若瀏覽器無法保存，請在離開頁面前複製路徑以便手動清理。

串接上傳檔預設為快篩。「篩檢地點類別」依設定頁「機構內篩檢地點」清單判斷（機構名稱或別名包含於問卷篩檢地點即為 1，否則為 7），機構搬遷或新增分點時可直接在設定頁調整；使用前請執行 [202611040003_screening_institutions.sql](supabase/migrations/202611040003_screening_institutions.sql)（預設含財團法人台灣紅絲帶基金會、風城部屋、紅樓部屋、桃園部屋、諸羅部屋）。

機構設定亦可填寫地址、聯絡方式與工作人員；問卷篩檢地點包含機構名稱、別名或地址（或為該地址的一部分、至少 6 字）時，串接上傳檔的地點類別填 1。使用前請執行 [202611040004_institution_details.sql](supabase/migrations/202611040004_institution_details.sql)。

機構的工作人員欄可直接輸入，也可從工作人員帳號挑選暱稱加入（透過 [202611080016_staff_name_picker.sql](supabase/migrations/202611080016_staff_name_picker.sql) 的 `list_staff_nicknames()`，只回傳暱稱，不含姓名與電話）；工作人員可在「帳號設定」自行修改暱稱、姓名與電話。

機構地址使用與問卷相同的地圖選擇器，可存下座標（[202611080015_institution_coordinates.sql](supabase/migrations/202611080015_institution_coordinates.sql)）：有座標的機構會出現在後台所有地點選擇器的候選清單，問卷座標落在機構 150 公尺內時，地點類別也填 1。

## 待辦連結與地圖／紀錄共用篩選

設定頁「外國問卷與衛生局／疾管署網站」可不限數量新增連結：外國問卷依受檢者國籍（可複選）自動列入該筆紀錄的待辦，同一國籍可有多份；衛生局／疾管署網站可填縣市關鍵字，篩檢地點包含關鍵字才列入（留空為全部）。紀錄列表會以標籤顯示各項待辦完成與否，詳細資料中可勾選完成或開啟連結，並可用「外部待辦」篩選未完成項目。使用前請執行 [202611040005_external_links.sql](supabase/migrations/202611040005_external_links.sql)。

地圖的時間範圍同時篩選篩檢紀錄。紀錄可另依送出日期縮小範圍（台北時間，包含開始及結束當日；未填的日期端點不限），不影響地圖。可直接在表頭依諮詢代碼、串接狀態、篩檢員、地點或國籍篩選，並與日期、全表搜尋及其他篩選條件合併。點選地圖據點仍可同步篩選該地點的紀錄。

## 後台補傳陽性試劑照片

具「編輯匿名諮詢與問卷資料」權限的人員可在詳細資料的編輯區為 HIV／梅毒陽性紀錄補傳或取代試劑照片。照片沿用問卷填寫頁相同的壓縮函式（`assets/js/screening-photo.js`，JPEG、500 KB 以下、移除 EXIF）後再上傳。使用前請執行 [202611040006_admin_screening_photos.sql](supabase/migrations/202611040006_admin_screening_photos.sql)。

## 篩檢分析介面

紀錄詳細資料改為固定標題列加分頁（概覽、問卷答案、編輯、諮詢與上傳、待辦、照片）：概覽會列出下一步與未完成待辦；標題列顯示目前位置，可用「上一筆／下一筆」按鈕或鍵盤 ←／→ 依目前篩選順序切換紀錄（焦點在輸入欄位、分頁列時不會觸發；有未儲存修改會先詢問）。較長的說明文字改為 ⓘ 按鈕（`assets/js/admin-info-tip.js`），滑過、聚焦或點按即顯示，Esc 關閉；靜態說明只要在 `<p>` 加上 `data-info-note`（可用 `data-info-target` 指定標題）。篩選列保留搜尋、時間、處理狀態與串接上傳，其餘收進「更多篩選」，目前生效的條件以可移除的標籤顯示並可一鍵清除；地圖可收合。不需要資料庫更新。

### 志工：邀請、簽到時數、推播與統一入口

- **統一入口**：志工與工作人員都從 `/admin/` 登入，依帳號分流（無工作人員資料且註冊時標記為志工者進志工專區；已核准工作人員多一個「我的志工」分頁）。`/volunteer/` 會轉址到 `/admin/`。登入頁的「我是志工，前往註冊」會開啟志工註冊表單，送出後以 `account_kind: 'volunteer'` 註冊（不會直接用登入欄位的帳密註冊）。
- **邀請**：組別負責人在志工分頁輸入 email 記錄邀請（14 天有效，`volunteer_create_invite`）。對方用同一信箱註冊/登入後，加入該組別即直接生效、不需審核。目前**不會自動寄信**，需另行通知對方（寄信的 `invite-volunteer` 邊緣函式尚未加入）。
- **簽到與時數**：已確認的志工可在時段開始前 1 小時至結束前簽到，簽退後時數自動以 0.5 小時為單位計入（限時段範圍內）。工作人員手動填寫的時數不會被自動覆蓋；重新報名會清除簽到紀錄。
- **PWA 推播**：`sw.js` 已處理 `push`；需在 `supabase-config.js` 填入 `VOLUNTEER_VAPID_PUBLIC_KEY` 才會顯示「開啟通知」。訂閱資料與待發通知函式（`volunteer_due_notifications` 等，僅 service role）已備妥，但**實際發送端（排程＋邊緣函式）尚未加入**，目前不會送出任何通知。
- 以上 SQL 已套用至正式 Supabase、介面已上線；但邀請信自動寄送與推播實際發送尚未啟用（見上），啟用前需另行通知志工。
