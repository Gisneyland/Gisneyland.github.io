(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // CDC 上傳匯出（懶載入：首次點擊匯出按鈕才由 admin.js 載入本檔與 JSZip）。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { cdcExportButton, cdcExportDialog, cdcExportForm, selectedResponseIds,
      setButtonBusy, showStatus } = ctx;
    function initializeCdcExport() {
      if (!cdcExportButton || !cdcExportDialog || !cdcExportForm) return;
      const STORAGE_KEY = 'cdcExportSettings';
      const statusElement = document.getElementById('cdc-export-status');
      const skippedList = document.getElementById('cdc-export-skipped');
      const scopeElement = document.getElementById('cdc-export-scope');
      const markButton = document.getElementById('cdc-export-mark');
      const generateButton = document.getElementById('cdc-export-generate');
      let lastExport = null;

      const readOptions = () => {
        const values = Object.fromEntries(new FormData(cdcExportForm).entries());
        return { ...values, includeUploaded: cdcExportForm.elements.includeUploaded.checked };
      };
      const bureauSelect = cdcExportForm.elements.bureauId;
      const exportTargetLabel = options => (options.unit === 'local' && options.bureauId
        ? ctx.localBureaus.find(bureau => bureau.id === options.bureauId)?.name || CdcUploadModel.UNITS.local
        : CdcUploadModel.UNITS[options.unit]);
      const syncBureauOptions = () => {
        if (!bureauSelect) return;
        const current = bureauSelect.value;
        bureauSelect.replaceChildren(new Option('全部地方衛生局（含未指定）', ''), ...ctx.localBureaus.map(bureau => new Option(bureau.name, bureau.id)));
        bureauSelect.value = ctx.localBureaus.some(bureau => bureau.id === current) ? current : '';
        const isLocal = cdcExportForm.elements.unit.value === 'local';
        bureauSelect.closest('label').hidden = !isLocal;
      };
      const getTargets = () => {
        if (selectedResponseIds.size) return ctx.responses.filter(response => selectedResponseIds.has(response.id));
        return ctx.getFilteredResponses();
      };
      const syncMethodFields = () => {
        const method = cdcExportForm.elements.method.value;
        cdcExportForm.querySelectorAll('[data-method]').forEach(label => { label.hidden = label.dataset.method !== method; });
        syncBureauOptions();
      };
      const refreshPreview = () => {
        const targets = getTargets();
        const options = readOptions();
        const { rows, skipped } = CdcUploadModel.buildImportRows(targets, { ...options, institutions: ctx.screeningInstitutions });
        const files = Math.ceil(rows.length / CdcUploadModel.MAX_ROWS_PER_FILE);
        scopeElement.textContent = `${selectedResponseIds.size ? `已選取 ${targets.length} 筆問卷` : `未選取資料，將使用目前篩選的 ${targets.length} 筆問卷`}；`
          + `可匯出 ${rows.length} 組送往${exportTargetLabel(options)}的諮詢代碼${files > 1 ? `（將分成 ${files} 個檔案）` : ''}。`;
        skippedList.replaceChildren(...skipped.map(item => {
          const li = document.createElement('li');
          li.textContent = `代碼 ${item.code}：${item.reason}`;
          return li;
        }));
        skippedList.hidden = skipped.length === 0;
        return { rows, skipped };
      };

      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        ['screeningUnitCode', 'told', 'initialItem', 'cooperation', 'unit'].forEach(name => {
          if (saved[name] !== undefined && cdcExportForm.elements[name]) cdcExportForm.elements[name].value = saved[name];
        });
      } catch { /* 無法讀取先前設定時使用預設值 */ }

      const openCdcExport = () => {
        lastExport = null;
        markButton.hidden = true;
        statusElement.hidden = true;
        syncMethodFields();
        refreshPreview();
        if (!cdcExportDialog.open) cdcExportDialog.showModal();
      };
      ctx.openCdcExport = openCdcExport;
      cdcExportButton.addEventListener('click', openCdcExport);
      document.getElementById('cdc-export-close').addEventListener('click', () => cdcExportDialog.close());
      cdcExportForm.addEventListener('change', () => {
        syncMethodFields();
        lastExport = null;
        markButton.hidden = true;
        refreshPreview();
      });

      cdcExportForm.addEventListener('submit', async event => {
        event.preventDefault();
        const options = readOptions();
        const optionError = CdcUploadModel.validateOptions(options);
        if (optionError) { showStatus(statusElement, optionError, true); return; }
        const { rows } = refreshPreview();
        if (!rows.length) { showStatus(statusElement, '沒有可匯出的諮詢代碼。', true); return; }
        if (!window.JSZip) { showStatus(statusElement, 'XLSX 元件尚未載入，請檢查網路後重新整理。', true); return; }

        setButtonBusy(generateButton, true, '產生中');
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(
            ['screeningUnitCode', 'told', 'initialItem', 'cooperation', 'unit']
              .map(name => [name, options[name]])
          )));
        } catch { /* 無法儲存設定時仍可繼續匯出 */ }
        try {
          const response = await fetch(cdcExportForm.dataset.templateUrl);
          if (!response.ok) throw new Error('template');
          const template = await response.arrayBuffer();
          const chunks = CdcUploadModel.chunkRows(rows);
          const stamp = new Date().toISOString().slice(0, 10);
          for (const [index, chunk] of chunks.entries()) {
            const blob = await CdcUploadXlsx.buildWorkbook(window.JSZip, template, chunk, CdcUploadModel.FIRST_DATA_ROW);
            ctx.downloadBlob(blob, `cdc-upload-${options.unit}-${stamp}${chunks.length > 1 ? `-${index + 1}` : ''}.xlsx`);
            await new Promise(resolve => window.setTimeout(resolve, 300));
          }
          lastExport = { unit: options.unit, bureauId: options.unit === 'local' ? options.bureauId : '', rows };
          markButton.textContent = `標記這 ${rows.length} 組代碼為已上傳${exportTargetLabel(options)}`;
          markButton.hidden = false;
          showStatus(statusElement, `已產生 ${chunks.length} 個檔案。請上傳至${exportTargetLabel(options)}系統，完成後按「標記為已上傳」。`);
        } catch {
          showStatus(statusElement, '無法產生檔案，請確認範例檔可讀取後再試一次。', true);
        }
        setButtonBusy(generateButton, false, '產生 XLSX');
      });

      markButton.addEventListener('click', async () => {
        if (!lastExport) return;
        const markLabel = markButton.textContent.trim();
        setButtonBusy(markButton, true, '標記中');
        const at = new Date().toISOString();
        const codesByResponse = new Map();
        lastExport.rows.forEach(row => {
          if (!codesByResponse.has(row.responseId)) codesByResponse.set(row.responseId, []);
          codesByResponse.get(row.responseId).push(row.code);
        });
        let failed = 0;
        for (const [id, codes] of codesByResponse) {
          const target = ctx.responses.find(response => response.id === id);
          if (!target) continue;
          const nextUploads = CdcUploadModel.markUploaded(target, codes, lastExport.unit, at, ctx.activeUser?.id, lastExport.bureauId);
          const { data: updated, error } = await SiteData.responses.update(id, { consult_uploads: nextUploads }, 'id');
          if (error || !updated) failed += 1;
          else target.consult_uploads = nextUploads;
        }
        setButtonBusy(markButton, false, markLabel);
        ctx.renderResponses();
        if (failed) {
          showStatus(statusElement, `${failed} 筆標記失敗。請確認資料庫已更新且帳號具管理權限。`, true);
          return;
        }
        lastExport = null;
        markButton.hidden = true;
        refreshPreview();
        showStatus(statusElement, '已標記為已上傳。');
      });
    }
    Object.assign(ctx, {
      initializeCdcExport
    });
  }

  global.AdminCdcExport = { register };
})(window);
