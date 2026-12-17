(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, { className: 'material-icons notranslate', translate: false, ariaHidden: 'true' });
  const model = () => root.VolunteerModel;
  const STYLE = `
    .vb-card{border-radius:1rem;padding:.8rem;margin:.8rem 0;background:rgba(127,127,127,.1);border-left:.4rem solid var(--vb,#2563eb)}
    .vb-row{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center;margin:.4rem 0}.vb-row input,.vb-row select,.vb-row textarea{min-height:2.5rem}
    .vb-chip{display:inline-flex;align-items:center;gap:.3rem;border:0;border-radius:2rem;padding:.3rem .8rem;min-height:2.5rem;cursor:pointer;touch-action:manipulation;background:rgba(127,127,127,.18);color:inherit}
    .vb-chip.lead{background:rgba(217,119,6,.35)}.vb-chip:active{transform:scale(.96)}.vb-chip:focus-visible{outline:3px solid #2563eb}
    .vb-invite-hint{margin:.2rem 0;font-size:.85rem;opacity:.8}.vb-invite-pending{margin:.4rem 0}.vb-bar{height:.5rem;border-radius:1rem;background:rgba(127,127,127,.25);overflow:hidden;flex:1 1 6rem}.vb-bar i{display:block;height:100%;background:#16a34a}.vb-bar.short i{background:#d97706}
    @media(prefers-reduced-motion:reduce){.vb-chip:active{transform:none}}`;

  async function call(status, task) {
    status.textContent = '…';
    const { error } = await task();
    status.textContent = error ? `✕ ${model().errorText(error)}` : '✓';
    return !error;
  }

  function field(props) { return node(props.tag || 'input', '', props); }

  function memberChips(group, ctx, status) {
    const wrap = node('div', '', { className: 'vb-row' });
    const staff = group.access === 'staff';
    wrap.append(...group.members.map(member => {
      const chip = node('span', '', { className: `vb-chip${member.is_leader ? ' lead' : ''}` });
      chip.append(icon(member.is_leader ? 'star' : member.status === 'pending' ? 'hourglass_top' : 'person'), node('span', member.name));
      if (member.phone) chip.title = member.phone;
      const act = (glyph, label, status_, leader) => {
        const button = node('button', '', { type: 'button', className: 'vb-chip', ariaLabel: label, title: label });
        button.append(icon(glyph));
        button.addEventListener('click', async () => {
          if (await call(status, () => ctx.db.rpc('volunteer_set_member', { p_group: group.id, p_volunteer: member.volunteer_id, p_status: status_, p_leader: leader }))) ctx.reload();
        });
        return button;
      };
      if (member.status === 'pending') chip.append(act('check', '核准', 'active', false));
      else if (staff) chip.append(act(member.is_leader ? 'star_border' : 'star', member.is_leader ? '取消組長' : '設為組長', 'active', !member.is_leader));
      if (!member.is_leader || staff) chip.append(act('close', '移出', 'removed', false));
      return chip;
    }));
    return wrap;
  }

  function slotView(group, slot, ctx, status) {
    const box = node('div', '', { className: 'vb-row' });
    const confirmed = slot.assignments.filter(a => a.status === 'confirmed');
    const short = confirmed.length < slot.needed;
    const bar = node('span', '', { className: `vb-bar${short ? ' short' : ''}` });
    bar.append(node('i', '', { style: `width:${Math.min(100, 100 * confirmed.length / slot.needed)}%` }));
    box.append(node('strong', `${slot.event} · ${model().formatRange(slot.starts_at, slot.ends_at)}`), node('span', `${confirmed.length}/${slot.needed}`), bar);
    const assignedIds = new Set(slot.assignments.map(a => a.volunteer_id));
    slot.assignments.forEach(a => {
      const meta = model().STATUS[a.status];
      const chip = node('span', '', { className: 'vb-chip', style: `box-shadow:inset 0 -3px ${meta.color}` });
      chip.append(icon(meta.icon), node('span', a.name));
      if (a.status === 'pending' || a.status === 'waitlist') {
        const ok = node('button', '', { type: 'button', className: 'vb-chip', ariaLabel: '確認' });
        ok.append(icon('check'));
        ok.addEventListener('click', async () => { if (await call(status, () => ctx.db.rpc('volunteer_assign', { p_slot: slot.id, p_volunteer: a.volunteer_id, p_status: 'confirmed' }))) ctx.reload(); });
        chip.append(ok);
      }
      if (a.status === 'confirmed' && Date.parse(slot.starts_at) <= Date.now()) {
        const hours = node('input', '', { type: 'number', min: 0, max: 24, step: 0.5, value: a.hours ?? '', placeholder: '時數', ariaLabel: '服務時數', style: 'width:4.5rem' });
        hours.addEventListener('change', async () => { if (hours.value !== '') await call(status, () => ctx.db.rpc('volunteer_record_hours', { p_slot: slot.id, p_volunteer: a.volunteer_id, p_hours: Number(hours.value) })); });
        chip.append(hours);
      }
      if (a.arrived_at) chip.append(icon(a.departed_at ? 'task_alt' : 'directions_walk'));
      const drop = node('button', '', { type: 'button', className: 'vb-chip', ariaLabel: '取消排班' });
      drop.append(icon('close'));
      drop.addEventListener('click', async () => { if (await call(status, () => ctx.db.rpc('volunteer_assign', { p_slot: slot.id, p_volunteer: a.volunteer_id, p_status: 'cancelled' }))) ctx.reload(); });
      chip.append(drop);
      box.append(chip);
    });
    const candidates = group.members.filter(m => m.status === 'active' && !assignedIds.has(m.volunteer_id));
    if (candidates.length && Date.parse(slot.ends_at) > Date.now()) {
      const pick = field({ tag: 'select', ariaLabel: '指派志工' });
      pick.append(...candidates.map(m => node('option', m.name, { value: m.volunteer_id })));
      const add = node('button', '', { type: 'button', className: 'vb-chip', ariaLabel: '指派' });
      add.append(icon('person_add'));
      add.addEventListener('click', async () => { if (await call(status, () => ctx.db.rpc('volunteer_assign', { p_slot: slot.id, p_volunteer: pick.value, p_status: 'confirmed' }))) ctx.reload(); });
      box.append(pick, add);
    }
    return box;
  }

  // Records an invite; the invitee registers with this email and then
  // joins the group directly. No email is sent by the system, so the
  // inviter gets copyable text (with the login link) to pass along,
  // plus a pending hint until the invitee joins.
  function inviteForm(group, ctx, status) {
    const wrap = node('div');
    const form = node('form', '', { className: 'vb-row' });
    const email = field({ type: 'email', required: true, maxLength: 254, placeholder: '受邀者電子郵件', ariaLabel: '受邀者電子郵件' });
    const send = node('button', '', { type: 'submit', className: 'vb-chip', ariaLabel: '邀請加入組別', title: '邀請加入組別' });
    send.append(icon('mail'), node('span', '邀請'));
    const hint = node('p', '邀請步驟：1 輸入對方信箱按「邀請」→ 2 複製邀請說明傳給對方（系統不會寄信）→ 3 對方用該信箱註冊／登入後自動加入。', { className: 'vb-invite-hint' });
    const pending = node('div', '', { className: 'vb-invite-pending', hidden: true });
    form.append(email, send);
    wrap.append(form, hint, pending);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const invited = email.value.trim();
      if (await call(status, () => ctx.db.rpc('volunteer_create_invite', { p_email: invited, p_group: group.id }))) {
        const link = new URL('/admin/', document.baseURI).href;
        const text = `邀請你加入風城部屋「${group.label}」志工組別。請用 ${invited} 到 ${link} 註冊／登入，登入後即可直接加入（邀請 14 天內有效）。`;
        const box = field({ tag: 'textarea', readOnly: true, rows: 3, value: text, ariaLabel: '邀請說明（可複製）', style: 'width:100%' });
        const copy = node('button', '', { type: 'button', className: 'vb-chip' });
        copy.append(icon('content_copy'), node('span', '複製邀請說明'));
        copy.addEventListener('click', async () => {
          box.select();
          try { await navigator.clipboard.writeText(text); status.textContent = '✓ 已複製邀請說明'; }
          catch { status.textContent = '請長按或 Ctrl+C 複製邀請說明'; }
        });
        pending.replaceChildren(
          node('p', `⏳ 待加入：已邀請 ${invited}，對方用此信箱註冊／登入後會直接加入本組（14 天內有效）。`),
          box, copy);
        pending.hidden = false;
        status.textContent = '✓ 已記錄邀請，請複製下方說明傳給對方';
        form.reset();
      }
    });
    return wrap;
  }

  function slotForm(group, ctx, status) {
    const form = node('form', '', { className: 'vb-row' });
    const event = field({ tag: 'select', ariaLabel: '活動' });
    event.append(...ctx.events.map(row => node('option', row.title, { value: row.id })));
    const starts = field({ type: 'datetime-local', required: true, ariaLabel: '開始' });
    const ends = field({ type: 'datetime-local', required: true, ariaLabel: '結束' });
    const needed = field({ type: 'number', min: 1, max: 200, value: 2, required: true, ariaLabel: '需求人數', style: 'width:5rem' });
    const notes = field({ placeholder: '注意事項（選填）', maxLength: 300, ariaLabel: '注意事項' });
    const auto = field({ type: 'checkbox', checked: true, title: '報名自動確認', ariaLabel: '報名自動確認' });
    const add = node('button', '', { type: 'submit', className: 'vb-chip', ariaLabel: '新增時段' });
    add.append(icon('add'));
    form.append(event, starts, ends, needed, notes, auto, add);
    form.addEventListener('submit', async submitEvent => {
      submitEvent.preventDefault();
      const start = model().asTaipeiIso(starts.value);
      const end = model().asTaipeiIso(ends.value);
      if (!start || !end) { status.textContent = '✕ 時間格式不符'; return; }
      if (await call(status, () => ctx.db.rpc('volunteer_save_slot', { p_id: null, p_group: group.id, p_content: event.value, p_starts: start, p_ends: end, p_needed: Math.trunc(needed.valueAsNumber), p_auto: auto.checked, p_notes: notes.value.trim(), p_enabled: true }))) ctx.reload();
    });
    return form;
  }

  function groupForm(ctx, status, group) {
    const form = node('form', '', { className: 'vb-row' });
    const label = field({ placeholder: '組別名稱', maxLength: 40, required: true, value: group?.label || '', ariaLabel: '組別名稱' });
    const color = field({ type: 'color', value: group?.color || '#2563eb', ariaLabel: '顏色' });
    const owner = field({ tag: 'select', ariaLabel: '負責工作人員' });
    owner.append(...ctx.staff.map(row => node('option', row.nickname, { value: row.user_id })));
    if (group) owner.value = group.owner_id;
    const guidelines = field({ tag: 'textarea', placeholder: '注意事項', maxLength: 600, rows: 2, value: group?.guidelines || '', ariaLabel: '注意事項' });
    const help = field({ placeholder: '可尋求的協助（聯絡人、頻道）', maxLength: 200, value: group?.help_contact || '', ariaLabel: '可尋求的協助' });
    const save = node('button', '', { type: 'submit', className: 'vb-chip', ariaLabel: group ? '儲存組別' : '新增組別' });
    save.append(icon(group ? 'save' : 'add'));
    form.append(label, color, owner, guidelines, help, save);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (await call(status, () => ctx.db.rpc('volunteer_save_group', { p_id: group?.id || null, p_label: label.value.trim(), p_color: color.value, p_owner: owner.value, p_guidelines: guidelines.value.trim(), p_help: help.value.trim(), p_enabled: true }))) ctx.reload();
    });
    return form;
  }

  // ctx: { db, board, events, staff, reload }. Controls shown follow each group's access level.
  function render(container, ctx) {
    const status = node('span', '', { role: 'status' });
    const cards = ctx.board.groups.map(group => {
      const card = node('section', '', { className: 'vb-card', style: `--vb:${group.color}` });
      const head = node('div', '', { className: 'vb-row' });
      head.append(icon(group.access === 'staff' ? 'admin_panel_settings' : 'star'), node('strong', group.label), node('span', `負責：${group.owner || '—'}`));
      card.append(head, memberChips(group, ctx, status));
      if (group.access === 'staff') card.append(inviteForm(group, ctx, status));
      if (group.access === 'staff' && ctx.board.is_manager) {
        const edit = node('details');
        edit.append(node('summary', '編輯組別'), groupForm(ctx, status, group));
        card.append(edit);
      }
      group.slots.forEach(slot => card.append(slotView(group, slot, ctx, status)));
      if (group.access === 'staff' && ctx.events.length) card.append(slotForm(group, ctx, status));
      return card;
    });
    const extra = ctx.board.is_manager ? [node('h3', '新增組別'), groupForm(ctx, status)] : [];
    container.replaceChildren(node('style', STYLE), ...cards, ...extra, status);
  }

  const api = { render };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.VolunteerBoard = api;
})(typeof window === 'undefined' ? globalThis : window);
