(function (root) {
  'use strict';
  // 內容版本歷史 (issue #87), borrowed from Directus revisions:
  // every site_content save snapshots the new state in
  // site_content_versions (trigger, last 50 kept, manager-read RLS).
  // This dialog lists versions, previews a snapshot as plain text and
  // restores it via RPC; the restore itself becomes a new version, so
  // nothing is ever lost by restoring. Pure helpers are unit-tested.

  function versionLabel(version) {
    const when = version.created_at
      ? new Date(version.created_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })
      : '';
    return `第 ${version.version_no} 版・${when}・${version.actor_label || '系統'}`;
  }
  function snapshotSummary(snapshot) {
    const snap = snapshot || {};
    return [
      ['標題', snap.title || '（無標題）'],
      ['類型', snap.content_type === 'event' ? '活動' : '新聞'],
      ['狀態', snap.is_published ? '已上架' : '草稿'],
      ['分類', snap.category || null],
      ['摘要', snap.summary || null],
      ['地點', snap.location || null],
      ['活動日期', snap.event_start
        ? snap.event_start + (snap.event_end && snap.event_end !== snap.event_start
          ? ` ～ ${snap.event_end}` : '')
        : null]
    ].filter(([, value]) => value);
  }
  function snapshotBodyText(snapshot) {
    const body = (snapshot && snapshot.body) || '';
    // Preview as text only: strip tags so stored HTML never executes here.
    return String(body).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  const api = { versionLabel, snapshotSummary, snapshotBodyText };
  root.AdminContentVersions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  const node = (tag, text, props) =>
    Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const client = () => root.questionnaireSupabase;

  async function open(record, onRestored) {
    const dialog = node('dialog', '', { className: 'versions-dialog' });
    const head = node('div', '', { className: 'versions-head' });
    head.append(node('h3', `版本歷史：${record.title}`));
    const close = root.AdminUI.Button({ label: '關閉', onClick: () => dialog.close() });
    close.classList.add('versions-close');
    head.append(close);
    const output = root.AdminUI.statusBanner('載入版本中…');
    const list = node('ul', '', { className: 'versions-list' });
    const preview = node('section', '', { className: 'versions-preview', hidden: true });
    dialog.append(head,
      node('p', '每次儲存都會留一版（保留最近 50 版）。還原會把內容改回該版，並再留一版新紀錄。',
        { className: 'admin-panel-description' }),
      output, list, preview);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();

    // 列表不撈 snapshot（每版含完整 body，issue #109）；檢視時單筆撈。
    const { data, error } = await client()
      .from('site_content_versions')
      .select('id, version_no, actor_label, created_at')
      .eq('content_id', record.id)
      .order('version_no', { ascending: false })
      .limit(50);
    if (error) {
      root.AdminUI.setStatus(output, root.AdminUI.errorText(error), 'error');
      return dialog;
    }
    if (!data.length) {
      root.AdminUI.setStatus(output, '尚無版本紀錄，下次儲存後會開始留版。');
      return dialog;
    }
    output.hidden = true;

    async function showPreview(version) {
      if (!version.snapshot) {
        output.hidden = false;
        root.AdminUI.setStatus(output, '版本內容載入中…');
        const { data: full, error: detailError } = await client()
          .from('site_content_versions')
          .select('id, snapshot')
          .eq('id', version.id)
          .maybeSingle();
        if (detailError || !full) {
          root.AdminUI.setStatus(output, root.AdminUI.errorText(detailError), 'error');
          return;
        }
        version.snapshot = full.snapshot;
        output.hidden = true;
      }
      preview.replaceChildren(
        node('h4', versionLabel(version)),
        root.AdminUI.definitionList(snapshotSummary(version.snapshot)));
      const bodyText = snapshotBodyText(version.snapshot);
      if (bodyText) preview.append(node('p', bodyText, { className: 'versions-body' }));
      preview.hidden = false;
      preview.scrollIntoView({ block: 'nearest' });
    }

    list.replaceChildren(...data.map((version, index) => {
      const row = node('li', '', { className: 'versions-item' });
      const label = node('span', versionLabel(version) + (index === 0 ? '（目前）' : ''),
        { className: 'versions-label' });
      const view = root.AdminUI.Button({
        label: '檢視', variant: 'secondary', onClick: () => showPreview(version)
      });
      view.classList.add('versions-action');
      row.append(label, view);
      if (index > 0) {
        const restore = root.AdminUI.Button({
          label: '還原此版', variant: 'secondary',
          onClick: async () => {
            const ok = await root.AdminUI.confirmDialog({
              title: `還原到第 ${version.version_no} 版？`,
              message: `「${record.title}」會改回該版內容（含上架狀態）；目前內容會先留成新的一版，可再還原回來。`,
              confirmLabel: '確定還原'
            });
            if (!ok) return;
            restore.disabled = true;
            const { error: rpcError } = await client().rpc(
              'restore_site_content_version', { p_version_id: version.id });
            if (rpcError) {
              restore.disabled = false;
              output.hidden = false;
              root.AdminUI.setStatus(output, root.AdminUI.errorText(rpcError), 'error');
              return;
            }
            dialog.close();
            if (onRestored) onRestored();
          }
        });
        restore.classList.add('versions-action');
        row.append(restore);
      }
      return row;
    }));
    return dialog;
  }
  api.open = open;
})(typeof window === 'undefined' ? globalThis : window);
