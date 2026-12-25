(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, { className: 'material-icons notranslate', translate: false, ariaHidden: 'true' });
  const model = () => root.VolunteerModel;
  const STYLE = `
    .vb-card{border-radius:1rem;padding:.8rem;margin:.8rem 0;background:rgba(127,127,127,.1);border-left:.4rem solid var(--vb,#2563eb)}
    .vb-row{display:flex;flex-wrap:wrap;gap:var(--space-2,.5rem);align-items:center;margin:.4rem 0}.vb-row input,.vb-row select,.vb-row textarea{min-height:var(--touch-target,2.75rem)}
    .vb-chip{display:inline-flex;align-items:center;gap:.3rem;border:0;border-radius:var(--radius-pill,2rem);padding:.3rem .8rem;min-height:var(--touch-target,2.75rem);cursor:pointer;touch-action:manipulation;background:rgba(127,127,127,.18);color:inherit}
    .vb-row input[type=search]{flex:1 1 10rem;min-width:0}
    .vb-invites{margin:.6rem 0}.vb-invites h4{margin:.4rem 0;font-size:var(--text-sm,.9rem)}
    .vb-invite-row{display:flex;flex-wrap:wrap;gap:var(--space-2,.5rem);align-items:center;padding:var(--space-2,.5rem) 0;border-top:1px solid var(--border,rgba(127,127,127,.3))}
    .vb-invite-who{flex:1 1 10rem;min-width:0;overflow-wrap:anywhere}
    .vb-invite-meta{display:block;font-size:var(--text-xs,.82rem);color:var(--text-muted,inherit)}
    .vb-invite-state{border-radius:var(--radius-pill,999px);padding:.15rem .6rem;font-size:var(--text-xs,.82rem);background:var(--status-warning-bg,#ffedbd);color:var(--status-warning-text,#754e08)}
    .vb-invite-state.expired{background:var(--status-danger-bg,#f9dddd);color:var(--status-danger-text,#9f2525)}
    @media(max-width:640px){.vb-row button.vb-chip,.vb-invite-row button.vb-chip{flex:1 1 7rem;justify-content:center}.vb-row input[type=email]{flex:1 1 100%}}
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

  // Batch approve/remove for pending members (issue #85): one confirm
  // naming the count, then the same volunteer_set_member RPC per
  // person, reporting partial failures instead of hiding them.
  function pendingBatchBar(group, ctx, status) {
    const pending = group.members.filter(member => member.status === 'pending');
    if (group.access !== 'staff' || pending.length < 2 || !root.AdminBatch) return null;
    const bar = node('div', '', { className: 'vb-row', style: 'flex:1 1 100%' });
    const runBatch = async (label, status_) => {
      const confirmed = await root.AdminBatch.confirmBatch({
        title: label,
        message: root.AdminBatch.confirmMessage(label, pending.length,
          pending.map(member => member.name)),
        confirmLabel: `確定${label}`
      });
      if (!confirmed) return;
      status.textContent = '處理中…';
      const { done, failed } = await root.AdminBatch.runEach(pending, member =>
        ctx.db.rpc('volunteer_set_member', {
          p_group: group.id, p_volunteer: member.volunteer_id,
          p_status: status_, p_leader: false
        }));
      status.textContent = failed
        ? `⚠ 已${label} ${done} 位，${failed} 位未成功，請重新整理後再試。`
        : `✓ 已${label} ${done} 位`;
      ctx.reload();
    };
    const approve = node('button', `批次核准待審（${pending.length}）`,
      { type: 'button', className: 'vb-chip' });
    approve.addEventListener('click', () => runBatch('核准', 'active'));
    const remove = node('button', `批次移出待審（${pending.length}）`,
      { type: 'button', className: 'vb-chip' });
    remove.addEventListener('click', () => runBatch('移出', 'removed'));
    bar.append(approve, remove);
    return bar;
  }

  // 成員分段渲染＋搜尋＋分頁載入（issue #109）：board 每組先給
  // 100 筆與 member_count；畫面先渲染 30 個 chip，「顯示更多」
  // 先展開已載入的，載入完再以 volunteer_group_members 分頁補撈。
  // 搜尋先過濾已載入成員；尚有未載入成員時改以 RPC 關鍵字查詢
  // （RPC 未部署時退回本機過濾並提示）。
  const MEMBER_RENDER_CHUNK = 30;
  function memberChips(group, ctx, status) {
    const wrap = node('div');
    const staff = group.access === 'staff';
    const total = typeof group.member_count === 'number'
      ? group.member_count : group.members.length;
    let shown = MEMBER_RENDER_CHUNK;
    let keyword = '';
    let searchRows = null; // RPC 搜尋結果（null = 用已載入成員）
    let searchTimer = null;
    let searchRun = 0;

    const tools = node('div', '', { className: 'vb-row' });
    const search = node('input', '', {
      type: 'search', placeholder: '搜尋成員姓名', ariaLabel: `搜尋${group.label}成員`,
      maxLength: 40
    });
    const count = node('span', '', { className: 'vb-member-count' });
    const more = node('button', '', { type: 'button', className: 'vb-chip' });
    tools.append(search, count, more);
    const chipsRow = node('div', '', { className: 'vb-row' });
    wrap.append(tools, chipsRow);
    if (total <= MEMBER_RENDER_CHUNK) tools.hidden = true;

    const visibleMembers = () => {
      const source = searchRows || group.members;
      const needle = keyword.toLowerCase();
      return needle && !searchRows
        ? source.filter(member => member.name.toLowerCase().includes(needle))
        : source;
    };

    function draw() {
      const batchBar = pendingBatchBar(group, ctx, status);
      const visible = visibleMembers();
      chipsRow.replaceChildren(...(batchBar ? [batchBar] : []),
        ...visible.slice(0, shown).map(memberChip));
      const loadedAll = group.members.length >= total;
      count.textContent = keyword
        ? `符合 ${visible.length} 位${searchRows ? '' : loadedAll ? '' : '（僅已載入成員）'}`
        : `成員 ${total} 位，已載入 ${group.members.length} 位`;
      more.hidden = shown >= visible.length && (loadedAll || keyword);
      more.textContent = shown < visible.length
        ? `顯示更多成員（已顯示 ${Math.min(shown, visible.length)}／${visible.length}）`
        : `載入更多成員（已載入 ${group.members.length}／共 ${total}）`;
    }

    more.addEventListener('click', async () => {
      if (shown < visibleMembers().length) { shown += MEMBER_RENDER_CHUNK; draw(); return; }
      more.disabled = true;
      status.textContent = '載入成員中…';
      const { data, error } = await ctx.db.rpc('volunteer_group_members', {
        p_group: group.id, p_limit: 100, p_offset: group.members.length, p_keyword: ''
      });
      more.disabled = false;
      if (error) {
        status.textContent = '✕ 成員載入失敗，請稍後重試。';
        return;
      }
      const known = new Set(group.members.map(member => member.volunteer_id));
      group.members.push(...(data || []).filter(member => !known.has(member.volunteer_id)));
      if (data?.[0]?.total_count != null) group.member_count = Number(data[0].total_count);
      status.textContent = '✓';
      shown += MEMBER_RENDER_CHUNK;
      draw();
    });

    search.addEventListener('input', () => {
      keyword = search.value.trim();
      shown = MEMBER_RENDER_CHUNK;
      searchRows = null;
      draw();
      clearTimeout(searchTimer);
      if (!keyword || group.members.length >= total) return;
      const run = ++searchRun;
      searchTimer = setTimeout(async () => {
        const { data, error } = await ctx.db.rpc('volunteer_group_members', {
          p_group: group.id, p_limit: 100, p_offset: 0, p_keyword: keyword
        });
        if (run !== searchRun || keyword !== search.value.trim()) return;
        if (!error && data) { searchRows = data; draw(); }
      }, 300);
    });

    function memberChip(member) {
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
    }

    draw();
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
    const waiting = slot.assignments.filter(a => a.status === 'pending' || a.status === 'waitlist');
    if (waiting.length > 1 && root.AdminBatch) {
      const confirmAll = node('button', `批次確認排班（${waiting.length}）`,
        { type: 'button', className: 'vb-chip' });
      confirmAll.addEventListener('click', async () => {
        const confirmed = await root.AdminBatch.confirmBatch({
          title: '批次確認排班',
          message: root.AdminBatch.confirmMessage('確認排班', waiting.length,
            waiting.map(a => a.name)),
          confirmLabel: '確定確認'
        });
        if (!confirmed) return;
        status.textContent = '處理中…';
        const { done, failed } = await root.AdminBatch.runEach(waiting, a =>
          ctx.db.rpc('volunteer_assign', {
            p_slot: slot.id, p_volunteer: a.volunteer_id, p_status: 'confirmed'
          }));
        status.textContent = failed
          ? `⚠ 已確認 ${done} 位，${failed} 位未成功，請重新整理後再試。`
          : `✓ 已確認 ${done} 位`;
        ctx.reload();
      });
      box.append(confirmAll);
    }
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

  const formatTime = iso => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-TW', {
      timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false
    });
  };

  // Records/extends the invite and emails the invitee via the
  // invite-volunteer function. If the function is not deployed yet or
  // unreachable, fall back to recording the invite only, so staff can
  // still pass the copyable text along. Permission and validation
  // answers from the function are final and are not retried.
  async function sendInvite(group, ctx, email) {
    if (typeof ctx.db.functions?.invoke === 'function') {
      try {
        const { data, error } = await ctx.db.functions.invoke('invite-volunteer', {
          body: { email, group_id: group.id }
        });
        if (!error && data) {
          return { recorded: true, emailStatus: data.email_status || 'failed', message: data.message || '' };
        }
        const body = await error?.context?.json?.().catch(() => null);
        if (body?.message && ['group_staff_required', 'invalid_email', 'invalid_group', 'invalid_invitation', 'unauthorized'].includes(body.code)) {
          return { recorded: false, emailStatus: 'failed', message: body.message };
        }
      } catch { /* fall through to the record-only path */ }
    }
    const { error } = await ctx.db.rpc('volunteer_create_invite', { p_email: email, p_group: group.id });
    if (error) return { recorded: false, emailStatus: 'failed', message: model().errorText(error) };
    return {
      recorded: true, emailStatus: 'failed',
      message: '邀請已記錄，但寄信服務尚未啟用或寄送失敗，請複製下方說明傳給對方。'
    };
  }

  function copyBox(group, email, status) {
    const link = new URL('/admin/', document.baseURI).href;
    const text = `邀請你加入風城部屋「${group.label}」志工組別。請用 ${email} 到 ${link} 註冊／登入，登入後即可直接加入（邀請 14 天內有效）。`;
    const box = field({ tag: 'textarea', readOnly: true, rows: 3, value: text, ariaLabel: '邀請說明（可複製）', style: 'width:100%' });
    const copy = node('button', '', { type: 'button', className: 'vb-chip' });
    copy.append(icon('content_copy'), node('span', '複製邀請說明'));
    copy.addEventListener('click', async () => {
      box.select();
      try { await navigator.clipboard.writeText(text); status.textContent = '✓ 已複製邀請說明'; }
      catch { status.textContent = '請長按或 Ctrl+C 複製邀請說明'; }
    });
    return [box, copy];
  }

  // Pending/expired invites for the group, with one-tap resend (extends
  // the 14-day window and re-emails) and revoke. Loaded in place so the
  // rest of the board and the status line stay put.
  function inviteList(group, ctx, status) {
    const wrap = node('div', '', { className: 'vb-invites' });
    const body = node('div');
    wrap.append(node('h4', '待加入邀請'), body);
    async function load() {
      if (typeof ctx.db.rpc !== 'function') {
        body.replaceChildren(node('p', '待加入清單尚未啟用。', { className: 'vb-invite-hint' }));
        return;
      }
      const { data, error } = await ctx.db.rpc('volunteer_list_invites', { p_group: group.id });
      if (error) {
        body.replaceChildren(node('p', '待加入清單暫時無法載入（資料庫更新後啟用），邀請仍可送出。', { className: 'vb-invite-hint' }));
        return;
      }
      if (!(data || []).length) {
        body.replaceChildren(node('p', '目前沒有待加入的邀請。', { className: 'vb-invite-hint' }));
        return;
      }
      body.replaceChildren(...data.map(invite => {
        const expired = invite.status === 'expired';
        const row = node('div', '', { className: 'vb-invite-row' });
        const who = node('span', '', { className: 'vb-invite-who' });
        who.append(node('span', invite.email),
          node('span', `邀請於 ${formatTime(invite.created_at)}・有效至 ${formatTime(invite.expires_at)}`, { className: 'vb-invite-meta' }));
        const resend = node('button', '', { type: 'button', className: 'vb-chip', ariaLabel: `重新寄送邀請給 ${invite.email}` });
        resend.append(icon('forward_to_inbox'), node('span', '重新寄送'));
        resend.addEventListener('click', async () => {
          resend.disabled = true;
          status.textContent = `寄送中：${invite.email}…`;
          const result = await sendInvite(group, ctx, invite.email);
          status.textContent = result.recorded
            ? `${result.emailStatus === 'sent' ? '✓' : '⚠'} ${result.message}`
            : `✕ ${result.message}`;
          if (result.recorded && result.emailStatus !== 'sent') {
            body.prepend(...copyBox(group, invite.email, status));
            resend.disabled = false;
          } else if (result.recorded) load();
          else resend.disabled = false;
        });
        const revoke = node('button', '', { type: 'button', className: 'vb-chip', ariaLabel: `撤銷 ${invite.email} 的邀請` });
        revoke.append(icon('person_remove'), node('span', '撤銷'));
        revoke.addEventListener('click', async () => {
          if (typeof root.confirm === 'function' && !root.confirm(`撤銷 ${invite.email} 的邀請？對方將無法再以此邀請直接加入。`)) return;
          revoke.disabled = true;
          if (await call(status, () => ctx.db.rpc('volunteer_revoke_invite', { p_email: invite.email, p_group: group.id }))) {
            status.textContent = `✓ 已撤銷 ${invite.email} 的邀請`;
            load();
          } else revoke.disabled = false;
        });
        row.append(who,
          node('span', expired ? '已過期' : '待加入', { className: `vb-invite-state${expired ? ' expired' : ''}` }),
          resend, revoke);
        return row;
      }));
    }
    load();
    return { element: wrap, load };
  }

  // The invitee registers/logs in with the invited email and then joins
  // directly; the system emails them, with copyable text as fallback.
  function inviteForm(group, ctx, status) {
    const wrap = node('div');
    const form = node('form', '', { className: 'vb-row' });
    const email = field({ type: 'email', required: true, maxLength: 254, placeholder: '受邀者電子郵件', ariaLabel: '受邀者電子郵件' });
    const send = node('button', '', { type: 'submit', className: 'vb-chip', ariaLabel: '邀請加入組別並寄信', title: '邀請加入組別並寄信' });
    send.append(icon('mail'), node('span', '邀請'));
    const hint = node('p', '邀請步驟：1 輸入對方信箱按「邀請」→ 2 系統寄出邀請信（寄送失敗時複製邀請說明傳給對方）→ 3 對方用該信箱註冊／登入後直接加入。', { className: 'vb-invite-hint' });
    const pending = node('div', '', { className: 'vb-invite-pending', hidden: true });
    const list = inviteList(group, ctx, status);
    form.append(email, send);
    wrap.append(form, hint, pending, list.element);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const invited = email.value.trim().toLowerCase();
      send.disabled = true;
      // Duplicate warning (issue #86): already a member stops here;
      // already invited asks before re-sending. If the check is not
      // deployed yet, fall through to the existing invite path.
      const check = await ctx.db.rpc('volunteer_invite_duplicate_check',
        { p_group: group.id, p_email: invited }).catch(() => null);
      if (check?.data === 'member') {
        send.disabled = false;
        status.textContent = `⚠ ${invited} 已是本組成員，不需要再邀請。`;
        return;
      }
      if (check?.data === 'invited') {
        const resend = root.AdminUI?.confirmDialog
          ? await root.AdminUI.confirmDialog({
            title: '已邀請、待加入',
            message: `${invited} 已受邀但尚未加入。要重新寄送並延長 14 天有效期嗎？`,
            confirmLabel: '重新寄送'
          })
          : root.confirm(`${invited} 已受邀但尚未加入，要重新寄送嗎？`);
        if (!resend) { send.disabled = false; return; }
      }
      status.textContent = `寄送中：${invited}…`;
      const result = await sendInvite(group, ctx, invited);
      send.disabled = false;
      if (!result.recorded) { status.textContent = `✕ ${result.message}`; return; }
      status.textContent = `${result.emailStatus === 'sent' ? '✓' : '⚠'} ${result.message}`;
      if (result.emailStatus === 'sent') {
        pending.replaceChildren(node('p', `⏳ 待加入：已邀請 ${invited}，對方開啟邀請信登入後會直接加入本組（14 天內有效）。`));
      } else {
        pending.replaceChildren(
          node('p', `⏳ 待加入：已邀請 ${invited}，對方用此信箱註冊／登入後會直接加入本組（14 天內有效）。`),
          ...copyBox(group, invited, status));
      }
      pending.hidden = false;
      form.reset();
      list.load();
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
