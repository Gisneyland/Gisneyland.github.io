(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const client = () => root.questionnaireSupabase;

  async function load(panel, profile, isCurrent) {
    const db = client();
    const isManager = profile.account_role === 'administrator' || root.StaffAccess.canAccess(profile, 'site_content.manage');
    const [board, events, staff, badges] = await Promise.all([
      db.rpc('volunteer_board'),
      db.from('site_content').select('id,title').eq('content_type', 'event').order('created_at', { ascending: false }).limit(100),
      isManager ? db.rpc('volunteer_staff_options') : { data: [] },
      isManager ? db.rpc('volunteer_list_badges') : { data: [] }
    ]);
    if (!isCurrent()) return;
    const reload = () => { if (isCurrent()) load(panel, profile, isCurrent); };
    const body = node('div');
    root.VolunteerBoard.render(body, { db, board: board.data || { groups: [] }, events: events.data || [], staff: staff.data || [], reload });
    const status = root.AdminUI.statusBanner(''); status.hidden = true;
    let importAction = null;
    const staffGroups = (board.data?.groups || []).filter(group => group.access === 'staff' && group.enabled);
    if (staffGroups.length && root.AdminImport) {
      const importButton = node('button', '', { type: 'button', className: 'admin-button secondary' });
      importButton.append(
        Object.assign(document.createElement('span'), { className: 'material-icons notranslate', textContent: 'upload_file', translate: false }),
        node('span', '匯入志工 CSV（邀請）'));
      importButton.addEventListener('click', () => root.AdminImport.open({
        kind: 'volunteer', db,
        groups: staffGroups.map(group => ({ id: group.id, label: group.label })),
        // board 每組只先給 100 位成員（issue #109）；重複偵測以
        // 已載入成員為準，後端邀請檢查仍是最終防線。
        memberPhones: staffGroups.flatMap(group =>
          (group.members || []).map(member => member.phone).filter(Boolean)),
        onDone: reload
      }));
      importAction = importButton;
    }
    const header = root.AdminUI.panelHeader({
      title: '志工管理',
      description: '管理志工組別、排班與勳章；邀請新志工時系統會寄出邀請信，待加入清單可重新寄送或撤銷。',
      actions: importAction ? [importAction] : []
    });
    const out = [header];
    if (!(board.data?.groups || []).length) {
      out.push(root.AdminUI.emptyState({
        message: '目前尚無志工組別。',
        hint: isManager ? '先建立第一個組別，再邀請志工加入。' : '組別建立後會出現在這裡，請聯絡管理員。',
        actionLabel: isManager ? '新增組別' : '',
        onAction: () => document.querySelector('#volunteers .vb-row input')?.focus()
      }));
    }
    out.push(body);
    if (isManager) {
      const form = node('form', '', { className: 'vb-row' });
      const inputs = [
        node('input', '', { placeholder: '代碼 a-z0-9_', pattern: '[a-z0-9_]{1,30}', required: true, ariaLabel: '勳章代碼' }),
        node('input', '', { placeholder: '名稱', maxLength: 20, required: true, ariaLabel: '勳章名稱' }),
        node('input', '', { type: 'number', min: 0, step: 0.5, placeholder: '時數門檻', ariaLabel: '時數門檻', style: 'width:6rem' }),
        node('input', '', { type: 'number', min: 0, placeholder: '場次門檻', ariaLabel: '場次門檻', style: 'width:6rem' })
      ];
      const save = node('button', '', { type: 'submit', className: 'vb-chip', ariaLabel: '儲存勳章' });
      save.append(Object.assign(document.createElement('span'), { className: 'material-icons notranslate', textContent: 'military_tech', translate: false }));
      form.append(...inputs, save);
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const [code, label, hours, shifts] = inputs.map(input => input.value.trim());
        const { error } = await db.rpc('volunteer_save_badge', { p_code: code, p_label: label, p_icon: 'military_tech', p_color: '#d97706', p_min_hours: Number(hours) || 0, p_min_shifts: Math.trunc(Number(shifts)) || 0, p_enabled: true });
        root.AdminUI.setStatus(status, error ? `✕ ${root.AdminUI.errorText(error)}` : '✓ 已儲存', error ? 'error' : 'success');
        if (!error) reload();
      });
      const list = node('div', '', { className: 'vb-row' });
      list.append(...(badges.data || []).map(badge => {
        const chip = node('button', `${badge.label}（${badge.min_hours > 0 ? `${badge.min_hours}h` : `${badge.min_shifts}場`}）`, { type: 'button', className: 'vb-chip', style: badge.enabled ? '' : 'opacity:.45', title: badge.enabled ? '點一下停用' : '點一下啟用' });
        chip.addEventListener('click', async () => {
          const { error } = await db.rpc('volunteer_save_badge', { p_code: badge.code, p_label: badge.label, p_icon: badge.icon, p_color: badge.color, p_min_hours: badge.min_hours, p_min_shifts: badge.min_shifts, p_enabled: !badge.enabled });
          if (!error) reload();
        });
        return chip;
      }));
      if (!(badges.data || []).length) {
        list.append(root.AdminUI.emptyState({
          message: '尚無勳章門檻。', hint: '在下方填代碼、名稱與時數／場次門檻後儲存。'
        }));
      }
      out.push(node('h3', '勳章門檻'), list, form, status);
    }
    panel.replaceChildren(...out);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const panel = document.getElementById('volunteers');
    if (!panel || !client() || !root.VolunteerBoard) return;
    let generation = 0;
    const reset = profile => {
      const current = ++generation;
      panel.replaceChildren();
      if (profile?.approval_status === 'approved' && profile.privacy_consent_at) {
        const loadPanel = () => load(panel, profile, () => generation === current);
        if (root.AdminLazy) root.AdminLazy.onPanelFirstOpen('admin-panel-volunteers', 'admin-volunteers', loadPanel);
        else loadPanel();
      } else root.AdminLazy?.cancel('admin-volunteers');
    };
    document.addEventListener('staff-profile-ready', event => reset(event.detail));
    let identity;
    client().auth.onAuthStateChange((event, session) => {
      const next = session?.user?.id || null;
      if (event === 'SIGNED_OUT' || (identity !== undefined && next !== identity)) reset(null);
      identity = next;
    });
  });
})(window);
