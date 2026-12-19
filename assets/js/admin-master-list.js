(function (root) {
  'use strict';
  // Master-data list shell for 總務主檔: 「顯示已停用」toggle (disabled
  // rows hidden by default, Odoo/Shopify archive pattern) plus CSV
  // export of exactly what is currently shown. Rendering rows stays
  // with the caller via renderBody(visibleRows).
  // Issue #85: optional batch mode (checklist + AdminBatch action bar;
  // caller supplies key/labelOf/actions, export-selected is built in)
  // and a saved-view bar for the show-disabled toggle. Both degrade
  // to the plain list when their modules are absent.
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, { className: 'material-icons notranslate', translate: false, ariaHidden: 'true' });

  function editButton(label, onClick) {
    const button = node('button', '', {
      type: 'button', className: 'rc-edit', ariaLabel: `編輯${label}`, title: `編輯${label}`
    });
    button.append(icon('edit'));
    button.addEventListener('click', onClick);
    return button;
  }

  function create({ rows, csv, renderBody, batch, savedView }) {
    const wrap = node('div', '', { className: 'rc-master-list' });
    const toolbar = node('div', '', { className: 'rc-master-toolbar' });
    const disabledCount = rows.filter(row => !row.enabled).length;
    const toggleLabel = node('label', '', { className: 'rc-show-disabled' });
    const toggle = node('input', '', { type: 'checkbox' });
    toggle.setAttribute('aria-label', '顯示已停用');
    toggleLabel.append(toggle, node('span', `顯示已停用（${disabledCount}）`));
    const exportButton = node('button', '', {
      type: 'button', className: 'admin-button secondary', ariaLabel: `匯出${csv.name} CSV`
    });
    exportButton.append(icon('download'), node('span', '匯出 CSV'));
    const body = node('div');
    const visible = () => rows.filter(row => toggle.checked || row.enabled);

    let batchMode = false;
    let batchCtl = null;
    const rowById = id => rows.find(row => String(row[batch.key]) === String(id));
    if (batch && root.AdminBatch) {
      batchCtl = root.AdminBatch.create({
        label: `${csv.name}批次操作`,
        labelOf: id => batch.labelOf(rowById(id) || {}),
        actions: [
          ...batch.actions,
          {
            key: 'export-selected', label: '匯出已選 CSV', icon: 'download', confirm: false,
            keepSelection: true, reload: false,
            run: async ids => {
              const picked = ids.map(rowById).filter(Boolean);
              const text = root.ResourceCenterModel.buildCsv(csv.headers, picked.map(csv.rowOf));
              root.AdminUI.downloadText(`${csv.name}-已選.csv`, text);
            }
          }
        ],
        onDone: batch.onDone
      });
    }
    const batchToggle = batchCtl
      ? node('button', '', {
        type: 'button', className: 'admin-button secondary',
        ariaPressed: 'false', ariaLabel: `${csv.name}批次選取`
      })
      : null;
    if (batchToggle) {
      batchToggle.append(icon('checklist'), node('span', '批次選取'));
      batchToggle.addEventListener('click', () => {
        batchMode = !batchMode;
        batchToggle.setAttribute('aria-pressed', String(batchMode));
        if (!batchMode) batchCtl.clear();
        draw();
      });
    }

    function drawBatch() {
      const list = node('ul', '', { className: 'batch-list' });
      const shown = visible();
      const selectAllLabel = node('label', '', { className: 'batch-select-all' });
      const selectAll = node('input', '', {
        type: 'checkbox', ariaLabel: `全選目前顯示的${csv.name}`
      });
      selectAll.addEventListener('change', () => {
        if (selectAll.checked) batchCtl.selectAll(shown.map(row => row[batch.key]));
        else batchCtl.clear();
        draw();
      });
      selectAllLabel.append(selectAll, node('span', `全選目前顯示（${shown.length}）`));
      list.append(...shown.map(row => {
        const item = node('li', '', { className: 'batch-list-item' });
        item.append(
          batchCtl.checkbox(row[batch.key], batch.labelOf(row)),
          node('span', batch.labelOf(row), { className: 'batch-list-label' }),
          node('span', row.enabled ? '啟用' : '已停用', { className: 'batch-list-state' })
        );
        return item;
      }));
      list.addEventListener('change', () => {
        selectAll.checked = shown.length > 0
          && batchCtl.selectedIds().length === shown.length;
      });
      batchCtl.prune(shown.map(row => row[batch.key]));
      selectAll.checked = shown.length > 0
        && batchCtl.selectedIds().length === shown.length;
      body.replaceChildren(selectAllLabel, list, batchCtl.element);
    }
    const draw = () => {
      if (batchMode && batchCtl) drawBatch();
      else body.replaceChildren(renderBody(visible()));
    };
    toggle.addEventListener('change', () => {
      draw();
      savedViews?.refresh();
    });
    exportButton.addEventListener('click', () => {
      const text = root.ResourceCenterModel.buildCsv(csv.headers, visible().map(csv.rowOf));
      root.AdminUI.downloadText(`${csv.name}.csv`, text);
    });
    toolbar.append(toggleLabel, exportButton, ...(batchToggle ? [batchToggle] : []));
    wrap.append(toolbar);
    let savedViews = null;
    if (savedView && root.AdminSavedViews) {
      savedViews = root.AdminSavedViews.bar({
        scope: savedView.scope,
        userId: savedView.userId,
        label: `${csv.name}檢視`,
        getState: () => ({ showDisabled: toggle.checked }),
        applyState: state => {
          toggle.checked = state.showDisabled === true;
          draw();
        }
      });
      wrap.append(savedViews.element);
    }
    wrap.append(body);
    draw();
    return wrap;
  }

  root.AdminMasterList = { create, editButton };
})(window);
