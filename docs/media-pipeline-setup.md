# 媒體管線設定（工作人員操作手冊）

公開媒體由 Supabase `site-editor-media` bucket 定時轉移進圖檔/文檔 repo，
主站以邏輯路徑 `media://<kind>/<generation>/<path>` 引用、前端 resolver 解析。
設計背景：issue #94、`media-pipeline-design.md` §13/§14（工作區文件）。

## 架構速覽

| 元件 | 位置 | 說明 |
|---|---|---|
| 世代 registry | `_data/media_repos.yml` | 第 0 代主站 59 圖（readonly）、第 1 代 `gisneyland-media` / `gisneyland-documents`（active），門檻 warn 700MB / rollover 850MB |
| Resolver | `assets/js/media-resolver.js` + `_includes/media-resolver.html` | 建置時注入 registry；新聞/活動/site-editor 預覽動態渲染的 `media://` 由 MutationObserver 就地解析，非 `media://` 原樣放行 |
| 管線腳本 | `scripts/media-pipeline/pipeline.py` | 下載→去 EXIF/壓 WebP→內容定址寫入 active 世代→push→驗證 Pages→改 DB 邏輯路徑→寬限 7 天刪 bucket |
| Edge Function | `supabase/functions/media-pipeline/` | list-pending / rewrite-urls / delete-objects；bucket 硬編碼 `site-editor-media`；service_role 不出 Supabase |
| 登錄表 | migration `202612190006_media_pipeline.sql` | `media_pipeline_assets`，RLS 全鎖（僅 service_role）；同時放行 site-editor 文件的 `media://` 邏輯路徑 |
| 排程 | `.github/workflows/media-pipeline.yml`（待瀏覽器 UI 新增，見下） | 每日台北 03:17（UTC 19:17）+ 手動 dry_run/limit |

個資紅線：管線只處理被公開內容/草稿引用的 `site-editor-media` 檔案。
`screening-test-photos`、`health-document-files` 等 private bucket 永遠不列、不讀、不刪、不進 repo。
影片永遠不進任何 repo：先傳 YouTube（或 Odysee，刪除不可逆限制見設計 §13.7）再嵌入主站；管線遇到影片只報告。

## 部署順序（依序做，勿跳步）

1. **建立兩個媒體 repo**（org Gisneyland，公開）：`gisneyland-media`、`gisneyland-documents`。
   各放 `.nojekyll`、`index.html` 說明頁（用途、回主站連結、下架/撤回聯絡）、`README.md`
   （分類規則、命名、權利聲明）；Settings → Pages 啟用（Deploy from branch: main / root），
   確認 `https://gisneyland.github.io/gisneyland-media/` 與 `.../gisneyland-documents/` 可讀。
   main 建議開 branch protection 禁 force-push/刪分支，但允許管線直推新 commit。
2. **套用 migration** 到正式 DB：`supabase/migrations/202612190006_media_pipeline.sql`
   （建登錄表 + 放行 `media://` 驗證）。未套用前不要啟用管線改寫，否則 site-editor
   文件改寫會被 CHECK 擋下。
3. **設定 secrets**（下表），產生一組高熵隨機字串當 `MEDIA_PIPELINE_SECRET`。
4. **部署 Edge Function**（帶 `--no-verify-jwt`，呼叫端以共享密鑰驗證）：
   `supabase functions deploy media-pipeline --project-ref <專案ref> --no-verify-jwt`
   注意：`deploy-functions.yml` 目前未包含 media-pipeline，合併本 PR 不會自動部署它，
   需人工部署或日後把函式名加進該 workflow 的 no-verify-jwt 清單。
5. **新增 workflow**：在 GitHub 網頁 UI 於主站 repo 新增 `.github/workflows/media-pipeline.yml`
   （內容由維護者提供的工作區檔案 `media-pipeline.yml` 貼上；Muse GitHub App 無
   Workflows 權限，無法由程式推送）。
6. **驗證**：Actions 手動跑一次 `dry_run=true`（只列清單與容量）；再上傳一張測試圖到
   新聞/活動，手動跑 `dry_run=false, limit=5`，確認：圖檔 repo 出現
   `images/YYYY/MM/<hash>.webp`、Pages URL 200、DB 內文變 `media://image/1/...`、
   前台圖片正常顯示；7 天後 bucket 原檔被刪。

## Secrets 清單（工作人員要設的）

| 名稱 | 放在哪 | 值/範圍 |
|---|---|---|
| `MEDIA_PIPELINE_SECRET` | 主站 repo Actions secret **且** Supabase function secret（同值） | 自行產生高熵隨機字串（如 `openssl rand -hex 32`）；Actions 端：Settings → Secrets and variables → Actions。Supabase 端：Dashboard → Edge Functions → Secrets，或 `supabase secrets set MEDIA_PIPELINE_SECRET=...` |
| `MEDIA_REPO_TOKEN` | 主站 repo Actions secret | 跨 repo 寫入憑證，二選一（下） |
| `SUPABASE_URL` | 主站 repo Actions **variable**（或 secret） | `https://<專案ref>.supabase.co`；非機密，管線用它組函式 URL |

不要把 Supabase `service_role` key 放進 Actions secrets：外洩等於整庫（含篩檢/健康資料）全開。
管線只需要上面的專用密鑰，爆炸半徑限於「列/改/刪公開媒體 URL」。

### 跨 repo 憑證二選一

- **fine-grained PAT（先上線可用）**：Resource owner 選 org `Gisneyland`，Repository access
  只選 `gisneyland-media` + `gisneyland-documents` 兩 repo，Permissions 只給
  `Contents: Read and write`（Metadata 自動唯讀）；不給 Administration/Actions/Secrets/Issues。
  到期設 90–180 天，指定輪替負責人，到期前 14 天換新 token 更新 `MEDIA_REPO_TOKEN` 並撤銷舊的。
  注意：PAT 綁建立者個人帳號，該人離開 org 即失效；org 可能要求 owner 核准後才生效。
- **GitHub App（長期建議）**：org 擁有的 App，權限只給 `Contents: Read and write`，
  只安裝於上述兩 repo；workflow 以 `actions/create-github-app-token` 每輪鑄約 1 小時
  installation token（需另存 App ID + 私鑰為 secrets，並調整 workflow 的 checkout token 來源）。
  機器身分不綁個人，交接與稽核較乾淨；私鑰輪替：產新鑰→更新 secret→驗證→刪舊鑰。

兩者外洩的爆炸半徑都限於「寫入兩個公開媒體 repo」，不碰主站程式與 Supabase。

## 日常運作與容量世代

- 每輪報告在 Actions run 的 Summary：待轉/已轉/失敗數、各 active 世代容量與佔 1GB 百分比。
- active 世代 ≥700MB（warn）：啟動新世代流程——建 `gisneyland-media-v2`（文檔同理）、
  啟用 Pages、跨 repo 憑證加入新 repo、registry PR 新增 generation 2 列（active）並把
  第 1 代改 `readonly`，合併即切換；舊世代鎖定寫入、Pages 續發布，舊連結與 DB 零改動。
- ≥850MB（rollover）：管線自動停止寫入該世代並在報告標示失敗，直到新世代切換完成。
- 孤兒檔（上傳未引用 >90 天）只報告不自動刪，人工確認後再處理。
- 單檔失敗不擋其他檔；attempts ≥5 的檔案報告標示人工處理（登錄表改回 pending 可重試）。
- public repo 若 60 天無活動，GitHub 會自動停用排程 workflow，需到 Actions 頁重新啟用。
