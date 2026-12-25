# 後台盤點（issue #65）

> 本文件為內部盤點，已在 `_config.yml` 的 `exclude` 加入 `docs/`，
> 不會被 Jekyll 發布到網站；只存在於 repo 供後續開發對照。

## 7 入口一覽（結構第 1 期合併後，Refs #65）

財務四面板合併為「財務總務」入口＋子分頁（現金與付款紀錄／義賣收銀／
差異與月結／總務主檔），志工管理＋我的志工合併為「志工」入口＋
「管理／我的」子分頁，設定依主題分子分頁（帳號／篩檢排程／外部串接／
付款方式／人員權限，只顯示有內容的主題）。子分頁依原權限顯示，
全部無權限時入口隱藏；權限表達式與資料格式未改。舊 panel id 與
hash（`#cash-ledger`、`#admin-panel-pos`、`#admin-tab-center`、
`#finance/pos`、`#settings/payment`、設定卡片 id 等）由
`admin-structure.js` 對應到新位置，無權限不開啟。原面板 id 保留為
子面板 id。下表「面板 id」即子面板 id。

導覽標籤與面板標題一致；面板 id / data 屬性未改，權限判斷與深連結不受影響。
桌機側欄與手機「更多」抽屜共用同一套分組（`data-nav-group`，標題由
`admin-nav.js` 插入，整組被權限隱藏時標題一併隱藏）。

| 分組 | 導覽標籤（面板標題） | 面板 id | 主要工作 | 權限入口（沿用，未改） |
| --- | --- | --- | --- | --- |
| 篩檢業務 | 篩檢分析 | admin-panel-questionnaire | 篩檢紀錄、熱區、諮詢回填 | questionnaire.read |
| 篩檢業務 | 試劑庫存 | admin-panel-inventory | 到貨入庫、報廢/更正、批次可用量 | inventory.manage |
| 篩檢業務 | 簽到與文件 | admin-panel-attendance | 簽到入口 QR、簽到紀錄、衛生局文件 | site_content.manage |
| 內容活動 | 新聞與活動 | admin-panel-content | 新聞/活動新增、編輯、上下架 | site_content.manage |
| 內容活動 | 表單管理 | admin-panel-forms | 公開表單建立/發布、收件匣、CSV 匯出（見 docs/form-management.md） | site_content.manage |
| 財務總務 | 現金與付款紀錄（原「收款與對帳」） | admin-panel-payments | 現金登記、日結、LINE Pay 訂單查詢 | 現金/會計權限 |
| 財務總務 | 義賣收銀（原「收銀」） | admin-panel-pos | 義賣開班、結帳、結班 | 現金權限 |
| 財務總務 | 差異與月結（原「對帳」） | admin-panel-reconciliation | 差異簽註、月報/月結、庫存盤點 | 管理員或 inventory.manage |
| 財務總務 | 總務主檔（原「總務/總務中心」） | admin-panel-center | 帳戶、商品、規則、活動主檔 | 管理員/inventory/site_content |
| 人員志工 | 志工管理（原「志工」） | admin-panel-volunteers | 組別、排班、邀請、勳章 | 已核准帳號（管理功能另限） |
| 人員志工 | 我的志工 | admin-panel-my-volunteer | 我的排班、組別、服務紀錄 | 已核准帳號 |
| 系統設定 | 設定 | admin-panel-settings | 帳號、付款方式、串接、排程、人員權限、稽核紀錄 | 已核准帳號（稽核紀錄僅管理員） |

## 盤點發現的重疊與混淆（第 1 期盤點結論）

- 財務四入口撞名：「收款與對帳 / 對帳 / 收銀 / 總務」看不出差別，
  付款方式設定又在「設定」裡。第 2 期改名為
  現金與付款紀錄 / 差異與月結 / 義賣收銀 / 總務主檔，並在面板說明
  互相指路（例：義賣收銀說明現金捐款去現金與付款紀錄）。
- 庫存盤點埋在「對帳」底部：試劑庫存面板加「盤點」直達按鈕，
  跳到差異與月結的盤點區（`AdminUI.openPanel`，權限仍由 tab 隱藏邏輯決定）。
- 志工兩入口：「志工」（管理）與「我的志工」（個人）改名為
  「志工管理 / 我的志工」並同組呈現。
- 設定是雜物抽屜：帳號、付款方式、外部串接、篩檢排程、人員權限
  五群並列；第 2 期只加面板說明列出內容，拆分列第 3 期。
- 元件不一致：按鈕 6 套、卡片 8 種、表單 6 種、空狀態 79 處句式不一、
  prompt/confirm 22 處、多面板無說明、空狀態無下一步。
  第 2 期先收斂 AdminUI（PanelHeader / EmptyState / StatusBanner /
  Button / ConfirmDialog / errorText），遷移對帳與志工狀態顯示、
  五個面板空狀態（志工/簽到/對帳/庫存/新聞活動）含下一步 CTA。
- 程式面：admin.js 5208 行、node() helper 10 份、errorText 7 份。
  第 2 期 errorText 收斂為 `AdminUI.errorText`（含領域覆寫參數），
  對帳/志工/簽到/庫存/收銀改用；其餘模組逐步遷移。

## 主要流程步驟（第 2 期前 → 後）

| 流程 | 前 | 後 |
| --- | --- | --- |
| 新增新聞/活動 | 按「新增」→ 表單內選類型 → 填必填摘要 → 勾「立即上架」→ 儲存 | 按「新增新聞」或「新增活動」（預選類型）→ 摘要選填自動帶內文開頭 → 「儲存並上架」或「存草稿」 |
| 建立簽到入口 | 活動下拉依標題排序找活動 → 建立 → 到下方清單找 QR | 下拉即將舉行優先（含日期、已結束標示）→ 建立後原地顯示 QR/連結/複製按鈕 |
| 試劑盤點 | 進「對帳」→ 捲到底部盤點區 | 試劑庫存按「盤點」直達差異與月結盤點區 |
| 邀請志工 | 輸入信箱邀請 → 自己想辦法通知對方 | 邀請後產生可複製邀請說明（含登入連結）＋「待加入」提示（不寄信） |
| 差異簽註 | window.prompt 輸入理由 | ConfirmDialog：理由 chips 一鍵帶入＋可編輯文字 |

## 第 3 期完成狀態（首次使用引導，Refs #65）

- 首次引導卡（`admin-onboarding.js`，解耦新模組）：第一次進後台顯示
  分組導覽說明（只列有權限的分組）＋常用任務入口（新增活動／建立簽到／
  查篩檢紀錄／對帳待辦，只列有權限者）；關閉後以 localStorage
  `admin-onboarding-dismissed-v1` 記住不再顯示，右上角「?」與設定面板
  按鈕可重新開啟。熟手不受打擾。
- 待辦提醒彙總（後台頂部）：待填諮詢代碼（沿用篩檢分析快捷篩選筆數）、
  待對帳差異＋庫存警示（`get_reconciliation_overview`，管理員）、
  總務健康問題（共用 `get_reconciliation_overview.center_health`，管理員）、待簽核刪除
  （`attendance_deletion_requests` pending 且非本人申請，staff.manage）、
  非管理員庫存警示（`screening_stock_lots` 可用量歸零種類，inventory.manage）。
  全部沿用現有查詢、無新後端；無權限不查不顯示，單一來源失敗只略過該項，
  全無待辦時整區隱藏。點按跳對應面板區段（`AdminUI.openPanel`）。
- 流程步驟指示（`AdminUI.stepGuide`）：建立簽到、差異簽註、月結、
  新增內容（編輯器內）、志工邀請（邀請表單提示改三步驟）。
  術語首次出現加 `AdminUI.help`：簽註、待領用、月結、容許差額、開班／結班。
- 空狀態下一步補齊第 2 期未涵蓋處：待簽核刪除、到期簽到、已簽署文件、
  總務帳戶／產品、義賣商品、勳章門檻、我的志工排班／可報名時段、
  篩檢紀錄、人員名單、LINE Pay 訂單、庫存異動、現金日結。
- 錯誤人話化：使用者可見訊息移除 migration 編號／名稱，改「請聯絡管理員
  確認系統已更新」；裸 confirm/prompt 能換 ConfirmDialog 者全換
  （含批次刪除輸入「刪除」改對話框輸入欄、文件作廢／更正）。
  僅剩 4 處同步 dirty-close guard 保留原生 confirm（須同步回答才能
  阻止關閉），已加註解。另修簽到待簽核／到期清單被提早 return 擋住
  未渲染的死碼。
- 未改資料格式與權限；引導／待辦只讀 tab 可見性與既有查詢。

## 結構第 2 期完成狀態（admin.js 拆分＋懶載入，Refs #65）

- admin.js 5,242 行拆為 core 1,004 行（登入/session/權限閘門、分頁
  切換、事件接線）＋面板模組：設定帳號 87、設定篩檢排程 948、設定
  外部串接 489、篩檢紀錄 462、熱區地圖 567、紀錄對話框 449、付款
  查證/對帳 322、紀錄編輯 427、諮詢處理 586、CDC 匯出 160。各模組
  以 `register(ctx)` 註冊，共用狀態與跨模組函式經 ctx 存取，不可變
  DOM 參照與格式 helper 註冊時解構；註冊不讀資料、不接事件。
- 共用 helper 收斂進 AdminUI：`showStatus`、`setButtonBusy`、
  `materialIcon`（原 createMaterialIcon）、`loadScript`（懶載入器，
  同 src 去重、失敗可重試）。
- layout 分組 defer 載入模組（設定→紀錄/地圖→對話框群）後才載
  admin.js。懶載入範圍：CDC 匯出模組、`cdc-upload-xlsx.js` 與
  JSZip 不再於頁面載入，首次點擊匯出按鈕才載入並直接開啟對話框；
  載入失敗顯示狀態、可重試。其餘面板模組維持 defer 分組載入：
  既有面板靠 DOMContentLoaded＋staff-profile-ready 初始化，事後
  載入會漏事件，且紀錄/設定資料在 session 載入時即被使用，貿然
  懶載入風險高，待初始化事件改為可重播後再評估。
- 行為等價：拆分僅搬移程式碼（原行逐行保留，僅縮排與 ctx 前綴），
  未改資料格式、權限表達式與 RWD。回歸測試
  `tests/admin-structure-js.test.cjs` 覆蓋載入順序、面板註冊、
  懶載入觸發與 AdminUI helper。

## 仍待決策（未在本期處理，需產品／權限確認）

1. ~~財務合併子分頁~~ 結構第 1 期完成（見上）。
2. ~~志工合併~~ 結構第 1 期完成（見上）。
3. ~~設定面板拆分~~ 結構第 1 期以主題子分頁完成；付款方式仍在設定
   「付款方式」主題，未移入財務總務語境。
4. ~~admin.js 拆分~~ 結構第 2 期完成（見下）；node() helper 其餘份數
   逐步改用 AdminUI。
5. ~~CSS 拆分與表格手機卡片化~~ 結構第 3 期完成：admin.css
   （4398 行）依原 cascade 順序拆為 10 檔、硬編碼色全收斂至
   admin-tokens.css、JS 表格加 data-label 並於 ≤640px 卡片化
   （records／內容列表維持既有專屬卡片）；深連結 hash 統一未做。
6. 志工邀請待加入清單（需後端查詢邀請狀態，目前僅邀請當下提示）。

## 後續結構項（第 2 期記錄，保留對照）

1. admin.js（5208 行）拆分：篩檢紀錄、設定各群、權限閘門分模組，
   node() helper 其餘 10 份逐步改用 AdminUI。
2. 設定面板拆分或分頁：付款方式設定移至財務總務語境評估；
   人員權限與篩檢排程獨立入口評估（需權限矩陣確認）。
3. 按鈕/卡片/表單全面收斂到 AdminUI 元件與 token；
   空狀態其餘句式、prompt/confirm 其餘 22 處逐一遷移 ConfirmDialog。
4. 表格手機卡片化（欄位 data-label）、深連結 hash 統一
   （目前僅 #cash-ledger 等少數捷徑）。
5. 志工邀請待加入清單（需後端查詢邀請狀態，目前僅邀請當下提示）。

## 稽核軌跡（issue #84）

- `audit_log` 資料表＋trigger（migration `202612190003`）：財務帳戶、
  會計科目、產品、類別、活動材料、付款方式、捐款與義賣設定、對帳規則、
  人員權限、志工停用、現金收據、義賣銷售/班次、篩檢付款訂單、月結、
  新聞活動、表單的重要欄位變更（新增/修改/刪除、舊值→新值、操作者、
  時間）。只記重要欄位：個資（信箱/電話/姓名/篩檢員編號）、內文、備註、
  交易編號不記錄，捐款帳號只留末四碼；只改未稽核欄位不寫紀錄。
- RLS 僅管理員可讀（`is_center_administrator`），前端無寫入權限，
  紀錄永久保留。UI：設定→「稽核紀錄」全域查詢（類型/動作/關鍵字/日期、
  分頁載入），總務主檔與人員權限列有「變更紀錄」timeline 按鈕
  （僅管理員顯示）。模組 `assets/js/admin-audit.js`＋`admin-audit.css`。

## 全域搜尋 / 批次操作 / saved views（issue #85）

- 全域搜尋（`admin-global-search.js`）：表頭搜尋鈕＋Cmd/Ctrl+K 開
  palette（手機全屏、桌面對話框，↑↓/Enter/Esc），跨新聞活動、表單、
  表單收件（只顯示表單名＋狀態＋日期，不查 answers）、志工（走
  `volunteer_board`，只顯示姓名＋組別，不顯示電話）、產品、類別、
  活動材料、會計科目與財務帳戶（後兩者僅管理員）。來源權限與面板
  一致（無權限不查詢），RLS 為第二層；空查詢顯示有權限的常用入口。
  結果深連結到所屬面板（總務主檔捲到對應區段、內容切到該類型清單）。
- 批次操作（`admin-batch.js` 共用選取＋底部動作列＋確認對話框，
  確認訊息含筆數與範例名稱）：總務主檔六清單（帳戶/科目/產品類別/
  產品/活動類別/活動材料）批次啟用/停用、產品批次改類別、匯出已選
  CSV；新聞活動批次上架/下架/刪除；表單收件匣批次改狀態/刪除；
  志工待審批次核准/移出、排班待確認批次確認（逐筆 RPC、回報部分
  失敗）。寫入沿用既有 update/delete 路徑，RLS 與 audit trigger
  逐列生效；無新 migration。
- Saved views（`admin-saved-views.js`）：命名篩選檢視存本機
  localStorage、以使用者 id 分鍵（共用電腦不互看），狀態只存扁平
  基本值並清洗。已接：新聞活動（類型＋行事曆/清單）、稽核紀錄
  （類型/動作/關鍵字/日期）、表單收件匣（狀態）、總務主檔各清單
  （顯示已停用）。篩檢紀錄未接（避免把搜尋條件存本機）。

## 匯入精靈＋重複偵測（issue #86）

- 精靈（`admin-import.js`＋`admin-import.css`，解耦新模組）：上傳 CSV
  （≤500 列、1 MB，範本下載）→欄位對應（別名自動猜測、必填檢查）→
  預覽驗證（可匯入／重複／錯誤計數、錯誤與重複列下載、信箱電話姓名
  遮罩）→確認匯入→結果報告＋整批復原；上傳步驟另列最近批次可復原。
  手機全屏 sheet、預覽表格卡片化、token 色、44px。
- 志工匯入＝組別邀請（志工檔案綁登入帳號，不捏造檔案）：入口在志工
  管理（僅該組 staff 顯示），CSV 信箱必填、姓名電話僅供重複比對不
  儲存。重複：檔案內同信箱、已邀請待加入、已是成員（RPC 以登入信箱
  比對）、電話與既有志工或檔案內重複（警告，可勾選仍匯入，如家人
  共用）。單筆邀請表單亦先查 `volunteer_invite_duplicate_check`：
  已是成員擋下、已邀請先確認再重寄。
- 產品匯入：入口在總務主檔產品區（inventory.manage／管理員），欄位
  產品名稱、類別（須為既有啟用類別，不自動建立）、單位、義賣價、
  狀態；同類別同名（既有或檔案內）視為重複略過。
- 後端（migration `202612190004`）：`import_batches`／
  `import_batch_items` 無 client 權限，寫入全走 RPC
  （`import_products`、`import_volunteer_invites`、
  `import_list_batches`、`import_revert_batch`），RPC 內重驗權限與
  每列資料、回報逐列 inserted／duplicate／error（不回姓名電話）。
  整批復原：產品刪除本批新增（已被引用者改停用）、志工撤銷仍待
  加入邀請（已加入者不移出）；僅批次本人／管理員（產品）或組別
  staff（志工）可復原，冪等。稽核：產品逐列走 #84 trigger，批次
  另寫一筆 audit_log（僅計數，不含信箱）。

## 月結鎖定 / triage 佇列 / 內容版本歷史（issue #87）

- 月結鎖定（migration `202612190005`）：月結自動鎖定該月（既有已月結
  月份回填鎖定），差異與月結面板可手動鎖定已結束月份。鎖定月份的
  現金事件、義賣銷售/已結班次、付款訂單金額不可直接改或作廢
  （DB trigger 擋下，錯誤碼 FINANCE_MONTH_LOCKED）；LINE Pay 確認/
  退款等外部事實仍可入帳。更正走沖銷軌跡：現金更正/退款事件（以
  今日日期記錄）、或面板「記錄更正」寫入 `finance_month_corrections`
  （對應紀錄＋正負金額＋原因，不可修改）。解鎖僅管理員且須註明
  原因，月結快照不刪除；鎖定/解鎖/更正皆寫 audit_log。
- Triage 佇列（`admin-triage.js`＋`admin-triage.css`，後台頂部待辦
  下方）：表單新收件、志工待審、差異待處理、帳號待核准、待簽核
  刪除統一佇列（`triage_list` RPC 依權限彙總，不回 answers/電話/
  信箱）。逐筆前往處理（跳所屬面板）、延後 1 天/1 週、略過，狀態
  存 `triage_actions`，延後/略過可還原；來源狀態不在佇列複製，
  處理完自動離開。
- 內容版本歷史（`admin-content-versions.js`）：新聞/活動每次儲存
  由 trigger 快照新狀態至 `site_content_versions`（保留最近 50 版，
  快照不含 created_by，僅 site_content.manage 可讀）。內容列表
  「更多操作→版本歷史」可檢視（純文字預覽）與還原，還原本身再留
  一版，不會遺失目前內容。
