# Gisneyland 發布、測試與回復流程

> 本文件規範程式碼與資料庫變更的安全發布方式。正式環境操作仍須由具權限的維護者確認；自動化代理不得自行合併 `main`、部署 Production、操作正式資料或觸發真實付款。

## 1. 環境與資料安全原則

- **Production**：正式網站與正式 Supabase 專案。只允許經審查、核准的發布流程使用。
- **Preview**：用於檢查靜態頁面與前端版面。Preview SSO 必須保持啟用。
- **Local Supabase**：CI／本機 migration 與 RLS 測試環境，使用假資料。
- **Staging Supabase**：目前尚未確認已建立獨立專案；在正式建立並驗證前，不得把 Preview 或整合測試指向 Production。
- 禁止將正式個資、問卷答案、照片、付款資料或任何可識別資料複製到 Preview、CI 或 staging。
- 不得把 Supabase service-role key、付款商戶密鑰、備份金鑰或其他伺服器端秘密提交到 repository。

## 2. 標準程式碼發布流程

1. 從最新 `main` 建立短期 feature／fix branch。
2. 將一個可獨立審查的工作包對應至既有 Issue；避免重複建立相同範圍的 Issue。
3. 提交程式碼與測試，更新所有衍生資產（例如 per-file asset hash manifest）。
4. 開 Draft PR，說明目的、範圍、風險、測試方式及未完成事項。
5. 執行 Review 與 CI；所有必要檢查通過後才轉為 Ready for review。
6. 由維護者審查差異與測試報告。涉及資料庫、權限、付款或個資的變更須額外檢查。
7. 只有經明確核准後，才可合併 `main` 及進行 Production 發布。
8. 發布後依第 7 節執行健康檢查；失敗時啟動回復程序。

## 3. CI 必要檢查

目前 repository 的 `.github/workflows/validate.yml` 應至少維持：

- CDN integrity hash 驗證。
- Node.js 單元／整合測試（`node --test tests/*.test.cjs`）。
- Jekyll production-site build。
- 本機 Supabase schema snapshot 與 migration 重放。
- RLS、權限、付款狀態、現金帳、庫存及收據文件連結測試。

新增測試必須確定被 CI 測試命令涵蓋。CI 綠燈不代表瀏覽器流程、網路請求或實際使用體驗已驗收。

## 4. Preview 驗收

- Preview 部署必須要求 SSO；不得公開測試網址或關閉保護來繞過驗收。
- Preview build 必須 fail closed：只有 Vercel Preview 環境可執行 Preview build guard。
- Preview 產物不得包含 Production Supabase URL／key 或初始化 Production client 的程式設定。
- Preview 不得呼叫 Supabase Auth、Database、Storage、RPC、Edge Functions、付款、退款或對帳端點。
- 在尚無獨立 staging Supabase 前，登入、資料寫入、問卷送出與交易流程一律以停用狀態或 mock 測試；不可為了讓畫面可用而連接正式資料。
- 驗收報告記錄 commit SHA、Preview URL、SSO 狀態、CI run、瀏覽器 Console、Network request、手機／桌面檢查與已知限制。
- 若 Preview deployment 因平台額度或授權阻塞，應記錄阻塞並先完成不依賴部署的測試；不得反覆無限制重試。


### Vercel Preview 專案設定（2026-12-28）

專案：`gisneyland-preview`（`prj_nW4jL7SNcI5MT2MVU1tWIEpnEctQ`）。SSO 回讀為 `enabled=true`、`deploymentType=all`，不得關閉。

已透過 Vercel Project Settings API 提交以下設定更新：

- Framework：`jekyll`
- Install Command：`bundle install`
- Build Command：`node scripts/vercel-preview-build.cjs`
- Output Directory：`_site`
- Node.js：`22.x`
- Ignored Build Step：`node -e "process.exit(process.env.VERCEL_ENV === 'production' ? 0 : 1)"`（Production 回傳 0 以略過；Preview 回傳 1 以繼續建置）

**驗證限制：**更新 API 已接受請求，且更新後重新讀取確認 SSO 仍啟用；但目前可用的 Vercel Project read API 回傳資料未包含 Build Command、Output Directory、Install Command 或 Ignored Build Step 欄位，因此上述四項仍標記為「已提交、未能獨立 read-back」。在取得設定回讀證據前，不得建立 Vercel Preview deployment，也不得將此項標記為 P0 完成。最近一次已知 Vercel 部署仍為舊版／CANCELED，不可拿來替代最新 PR Preview。

## 5. Supabase Migration 流程

### 開發與測試

- 每個 schema 變更都必須新增 migration，不可只在 Dashboard 手動修改。
- 在乾淨的 Local Supabase 上套用完整 schema snapshot 與 migrations，執行 RLS／權限測試。
- Migration 應盡量採 expand–contract：先新增相容欄位／表，再部署相容程式碼，完成回填與驗證後才移除舊結構。
- 破壞性操作（DROP、TRUNCATE、改型別、無條件 DELETE／UPDATE、刪除 Storage bucket、修改 Auth 設定）必須另列風險、回復策略與核准人。

### Production 變更前

- 先確認最近一次備份成功、可讀取且可還原。
- 由具權限維護者執行備份；備份須加密並存放於私有儲存空間，不能放在 Git repository 或公開雲端路徑。
- 記錄 migration 順序、預期鎖定／停機影響、資料量、驗證 SQL 與回復方案。
- 未完成備份與核准，不執行不可逆操作。

### 備份政策待確認

下列事項尚需組織指定負責人並確認，不可視為已設定：

- 備份負責人與金鑰保管人。
- 備份頻率、保留期限、加密方式及私有儲存位置。
- Production 備份成功監測與失敗通知。
- staging 還原演練頻率及紀錄保存位置。

在上述政策確認前，重大 Production migration 視為阻塞，不得自動執行。

## 6. 付款與財務流程

- CI 使用 Local Supabase 與假資料；付款服務以 mock／測試商戶環境驗證。
- 不得使用 Production LINE Pay、真實信用卡、真實銀行帳戶或正式付款 Edge Function 執行測試。
- 不得在 Preview 產生真實付款訂單、退款或對帳紀錄。
- 上線前檢查付款狀態機、重複請求冪等性、簽章驗證、金額核對、退款權限與稽核紀錄。
- Production 付款設定與商戶密鑰變更須由維護者明確核准。

## 7. Production 發布後檢查

合併與發布後，維護者應在發布紀錄中確認：

- GitHub Actions 與部署狀態成功。
- 首頁、導覽、新聞、活動、支持頁與主要公開表單可正常載入。
- 後台登入、角色權限與敏感操作（僅由授權工作人員驗證）。
- 本次變更相關的資料讀寫與 Edge Function。
- 瀏覽器 Console 無新增未處理錯誤，Network 無非預期請求。
- 手機與桌面版版面正常，無障礙基本操作可用。
- Supabase logs、付款狀態及錯誤監控無異常。

## 8. 回復與事故處理

- **前端程式**：優先以 revert 或修正 PR 回復到已知良好版本，再重新執行 CI。
- **資料庫**：優先採 forward fix；整庫還原是最後手段，因為可能遺失備份後的新資料。
- **Edge Function**：確認相容性後重新部署已知良好版本。
- **付款／個資事故**：立即停止相關流程，保留稽核紀錄，通知具權限維護者；不得由代理自行清除紀錄或修改正式資料。
- 回復後重新執行健康檢查，並記錄事故時間、影響範圍、處置、驗證及後續預防工作。

## 9. 每次 PR／發布報告範本

- Issue／PR：
- Branch／commit SHA：
- 變更範圍：
- 風險與資料分類：
- CI run 與測試結果：
- Preview URL／SSO（若有）：
- 瀏覽器 Console／Network 結果：
- Production／付款隔離確認：
- 已知限制：
- 回復方式：
- 維護者核准狀態：

## 10. 相關追蹤

- Issue #101：staging、發布流程、migration 與備份規範。
- Issue #123：全站 Preview 隔離、功能回歸、安全與維運驗收。
- Issue #109：效能、版面與無障礙改善清單。
