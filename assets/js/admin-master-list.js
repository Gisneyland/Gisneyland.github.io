(function (root) {
  'use strict';
  // Master-data list shell for 總務主檔: 「顯示已停用」toggle (disabled
  // rows hidden by default, Odoo/Shopify archive pattern) plus CSV
  // export of exactly what is currently shown. Rendering rows stays
  // with the caller via renderBody(visibleRows).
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

  function create({ rows, csv, renderBody }) {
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
    const draw = () => body.replaceChildren(renderBody(visible()));
    toggle.addEventListener('change', draw);
    exportButton.addEventListener('click', () => {
      const text = root.ResourceCenterModel.buildCsv(csv.headers, visible().map(csv.rowOf));
      root.AdminUI.downloadText(`${csv.name}.csv`, text);
    });
    toolbar.append(toggleLabel, exportButton);
    wrap.append(toolbar, body);
    draw();
    return wrap;
  }

  root.AdminMasterList = { create, editButton };
})(window);
