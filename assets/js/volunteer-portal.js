(function (root) {
  const node = (tag, text, props) => Object.assign(document.createElement(tag), text ? { textContent: text } : {}, props);
  const icon = name => node('span', name, { className: 'material-icons notranslate', translate: false, ariaHidden: 'true' });
  const client = () => root.questionnaireSupabase;
  const model = () => root.VolunteerModel;
  const STYLE = `
    .vp-row{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.5rem 0}.vp-row input{min-height:2.75rem}
    .vp-chip{display:inline-flex;align-items:center;gap:.3rem;border:0;border-radius:2rem;padding:.3rem .9rem;min-height:2.75rem;cursor:pointer;touch-action:manipulation;background:rgba(127,127,127,.18);color:inherit}
    .vp-chip.on{background:#2563eb;color:#fff}.vp-chip:active{transform:scale(.96)}.vp-chip:focus-visible{outline:3px solid #2563eb}
    .vp-big{font-size:2.4rem;font-weight:700;line-height:1}
    .vp-card{border-radius:1rem;padding:.8rem;margin:.6rem 0;background:rgba(127,127,127,.1);border-left:.4rem solid var(--c,#2563eb)}
    .vp-badge{display:inline-flex;flex-direction:column;align-items:center;width:5.5rem;padding:.5rem;border-radius:1rem;text-align:center;font-size:.85rem;background:color-mix(in srgb,var(--c) 22%,transparent)}
    .vp-badge .material-icons{font-size:2.4rem;color:var(--c)}.vp-badge.locked{opacity:.35;filter:grayscale(1)}
    .vp-bar{height:.6rem;border-radius:1rem;background:rgba(127,127,127,.25);overflow:hidden;flex:1 1 8rem}.vp-bar i{display:block;height:100%;background:#16a34a}
    .vp-cert{display:none;text-align:center;padding:2rem;border:4px double #d97706}
    @media print{body.vp-print *{visibility:hidden}body.vp-print .vp-print-target,body.vp-print .vp-print-target *{visibility:visible}body.vp-print .vp-print-target{display:block;position:absolute;inset:0}}
    @media(prefers-reduced-motion:reduce){.vp-chip:active{transform:none}}`;

  const chip = (glyph, label, props) => { const button = node('button', '', Object.assign({ type: 'button', className: 'vp-chip', ariaLabel: label, title: label }, props)); button.append(icon(glyph)); if (props?.text) button.append(node('span', props.text)); return button; };
  const status = () => node('span', '', { role: 'status' });

  function authView(db, say, reload) {
    const form = node('form', '', { className: 'vp-row' });
    const email = node('input', '', { type: 'email', required: true, placeholder: '電子郵件', autocomplete: 'email', ariaLabel: '電子郵件' });
    const password = node('input', '', { type: 'password', required: true, minLength: 8, placeholder: '密碼（至少 8 碼）', autocomplete: 'current-password', ariaLabel: '密碼' });
    const login = chip('login', '登入', { type: 'submit', text: '登入', className: 'vp-chip on' });
    const signup = chip('person_add', '註冊志工帳號', { text: '註冊' });
    form.append(email, password, login, signup);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const { error } = await db.auth.signInWithPassword({ email: email.value.trim(), password: password.value });
      if (error) say('✕ 登入失敗'); else reload();
    });
    signup.addEventListener('click', async () => {
      if (!form.reportValidity()) return;
      const { error } = await db.auth.signUp({ email: email.value.trim(), password: password.value, options: { data: { account_kind: 'volunteer' }, emailRedirectTo: location.href } });
      say(error ? '✕ 註冊失敗' : '✓ 請到信箱點確認連結後登入');
    });
    return [node('p', '用電子郵件登入或註冊，就能報名與查看自己的任務。'), form];
  }

  function registerView(db, say, reload) {
    const form = node('form', '', { className: 'vp-row' });
    const name = node('input', '', { required: true, maxLength: 40, placeholder: '顯示名稱', ariaLabel: '顯示名稱' });
    const phone = node('input', '', { type: 'tel', maxLength: 20, placeholder: '電話（選填，僅組別負責人可見）', ariaLabel: '電話' });
    const consent = node('input', '', { type: 'checkbox', required: true, ariaLabel: '同意個資告知' });
    const label = node('label', '我同意志工資料僅供活動人力安排使用，姓名會顯示給同組志工的組長與負責工作人員。');
    label.prepend(consent);
    const save = chip('check', '完成註冊', { type: 'submit', text: '完成', className: 'vp-chip on' });
    form.append(name, phone, label, save);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const { error } = await db.rpc('volunteer_register', { p_name: name.value.trim(), p_phone: phone.value.trim(), p_notice_version: model().NOTICE_VERSION });
      if (error) say(`✕ ${model().errorText(error)}`); else reload();
    });
    return [node('p', '第一次使用，先留下名稱。'), form];
  }

  function summaryView(summary) {
    const wrap = node('div');
    const top = node('div', '', { className: 'vp-row' });
    const hours = node('div'); hours.append(node('div', model().hours(summary.hours), { className: 'vp-big' }), node('small', '小時'));
    const shifts = node('div'); shifts.append(node('div', String(summary.shifts), { className: 'vp-big' }), node('small', '場服務'));
    top.append(hours, shifts);
    const next = model().nextBadge(summary);
    if (next) {
      const bar = node('span', '', { className: 'vp-bar' });
      bar.append(node('i', '', { style: `width:${next.percent}%` }));
      top.append(bar, node('small', `下一個：${next.badge.label}`));
    }
    const badges = node('div', '', { className: 'vp-row' });
    badges.append(...summary.badges.map(badge => {
      const item = node('span', '', { className: `vp-badge${badge.earned ? '' : ' locked'}`, style: `--c:${badge.color}`, title: badge.earned ? '已獲得' : '尚未達成' });
      item.append(icon(badge.earned ? badge.icon : 'lock'), node('span', badge.label));
      return item;
    }));
    wrap.append(top, badges);
    const earned = summary.badges.filter(badge => badge.earned);
    if (earned.length) {
      const cert = node('div', '', { className: 'vp-cert' });
      cert.append(node('h2', '志工服務感謝狀'), node('p', summary.name), node('p', `累計服務 ${model().hours(summary.hours)} 小時、${summary.shifts} 場`), node('p', earned.map(badge => badge.label).join('、')));
      const print = chip('print', '列印感謝狀', { text: '感謝狀' });
      print.addEventListener('click', () => {
        document.body.classList.add('vp-print');
        cert.classList.add('vp-print-target');
        try { root.print(); } finally {
          cert.classList.remove('vp-print-target');
          document.body.classList.remove('vp-print');
        }
      });
      wrap.append(print, cert);
    }
    return wrap;
  }

  function people(slot) {
    return `負責：${slot.owner || '—'}${slot.leaders?.length ? `　組長：${slot.leaders.join('、')}` : ''}`;
  }

  function slotCard(slot, db, reload, say, mode, now = Date.now()) {
    const card = node('div', '', { className: 'vp-card', style: `--c:${slot.color}` });
    const head = node('div', '', { className: 'vp-row' });
    head.append(node('strong', `${slot.event}`), node('span', slot.group), node('span', model().formatRange(slot.starts_at, slot.ends_at)));
    if (slot.my_status && model().STATUS[slot.my_status]) {
      const meta = model().STATUS[slot.my_status];
      const state = node('span', '', { className: 'vp-chip', style: `box-shadow:inset 0 -3px ${meta.color}` });
      state.append(icon(meta.icon), node('span', meta.label));
      head.append(state);
    }
    if (slot.my_hours != null) head.append(node('span', `${model().hours(slot.my_hours)} 小時`));
    if (mode === 'mine' && model().attendanceAction(slot, now)) {
      const out = model().attendanceAction(slot, now) === 'out';
      const punch = chip(out ? 'logout' : 'login', out ? '簽退' : '簽到', { text: out ? '簽退' : '簽到', className: 'vp-chip on' });
      punch.addEventListener('click', async () => { const { error } = await db.rpc(out ? 'volunteer_check_out' : 'volunteer_check_in', { p_slot: slot.slot_id }); if (error) say(`✕ ${model().errorText(error)}`); else reload(); });
      head.append(punch);
    } else if (slot.arrived_at && slot.departed_at) head.append(node('span', '✓ 已簽到簽退'));
    card.append(head, node('div', people(slot)));
    if (slot.notes) card.append(node('div', `⚠ ${slot.notes}`));
    if (mode === 'open') {
      card.append(node('small', `尚缺 ${model().seatsLeft(slot)} 人`));
      const go = chip('event_available', '報名', { text: model().seatsLeft(slot) ? '報名' : '候補', className: 'vp-chip on' });
      go.addEventListener('click', async () => { const { error } = await db.rpc('volunteer_signup', { p_slot: slot.slot_id }); if (error) say(`✕ ${model().errorText(error)}`); else reload(); });
      card.append(go);
    }
    if (mode === 'mine' && model().canCancel(slot)) {
      const stop = chip('event_busy', '取消報名', { text: '取消' });
      stop.addEventListener('click', async () => { const { error } = await db.rpc('volunteer_cancel', { p_slot: slot.slot_id }); if (error) say(`✕ ${model().errorText(error)}`); else reload(); });
      card.append(stop);
    }
    return card;
  }

  async function pushButton(db, say) {
    const key = root.VOLUNTEER_VAPID_PUBLIC_KEY;
    if (!key || !('serviceWorker' in navigator) || !('PushManager' in root) || !root.isSecureContext) return null;
    const registration = await navigator.serviceWorker.ready.catch(() => null);
    if (!registration) return null;
    const existing = await registration.pushManager.getSubscription();
    const button = chip(existing ? 'notifications_active' : 'notifications', '通知', { text: existing ? '通知已開' : '開啟通知', className: existing ? 'vp-chip on' : 'vp-chip' });
    button.addEventListener('click', async () => {
      const current = await registration.pushManager.getSubscription();
      if (current) {
        await db.rpc('volunteer_remove_push', { p_endpoint: current.endpoint });
        await current.unsubscribe();
        say('通知已關閉'); return;
      }
      if (await Notification.requestPermission() !== 'granted') { say('✕ 瀏覽器未允許通知'); return; }
      const sub = (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: model().urlBase64ToBytes(key) })).toJSON();
      const { error } = await db.rpc('volunteer_save_push', { p_endpoint: sub.endpoint, p_p256dh: sub.keys.p256dh, p_auth: sub.keys.auth });
      say(error ? `✕ ${model().errorText(error)}` : '✓ 已開啟排班通知');
    });
    return button;
  }

  function groupCard(group, db, reload, say, invited) {
    const card = node('div', '', { className: 'vp-card', style: `--c:${group.color}` });
    const head = node('div', '', { className: 'vp-row' });
    head.append(node('strong', group.label), node('span', people(group)));
    if (!group.my_status || (invited && group.my_status !== 'active')) {
      const join = chip('group_add', '加入', { text: invited ? '受邀・直接加入' : '加入', className: 'vp-chip on' });
      join.addEventListener('click', async () => { const { error } = await db.rpc('volunteer_join_group', { p_group: group.id }); if (error) say(`✕ ${model().errorText(error)}`); else reload(); });
      head.append(join);
    } else {
      const meta = { active: model().STATUS.confirmed, pending: model().STATUS.pending, removed: model().STATUS.cancelled }[group.my_status];
      head.append(node('span', group.my_status === 'active' ? (group.is_leader ? '組長' : '已加入') : meta.label));
    }
    card.append(head);
    if (group.guidelines) card.append(node('div', `📌 ${group.guidelines}`));
    if (group.help_contact) card.append(node('div', `🙋 需要協助：${group.help_contact}`));
    return card;
  }

  const generations = new WeakMap();
  function invalidate(box) {
    generations.set(box, (generations.get(box) || 0) + 1);
    box.replaceChildren();
  }

  function logoutButton(db) {
    const logout = chip('logout', '登出', { text: '登出' });
    logout.addEventListener('click', async () => { await db.auth.signOut(); location.reload(); });
    return logout;
  }

  async function start(box) {
    const generation = (generations.get(box) || 0) + 1;
    generations.set(box, generation);
    const isCurrent = () => generations.get(box) === generation;
    const db = client();
    const out = status();
    const say = text => { out.textContent = text; };
    const { data: { session } } = await db.auth.getSession();
    if (!isCurrent()) return;
    const head = node('div', '', { className: 'vp-row' });
    model().GUIDE.forEach(step => { const item = node('span', '', { className: 'vp-chip' }); item.append(icon(step.icon), node('span', step.text)); head.append(item); });
    const reload = () => { if (isCurrent()) start(box); };
    if (!session) { box.replaceChildren(node('style', STYLE), ...authView(db, say, reload), out); return; }
    const summary = await db.rpc('volunteer_my_summary');
    if (!isCurrent()) return;
    if (summary.error) {
      box.replaceChildren(node('style', STYLE), ...(summary.error.code === '42501' ? registerView(db, say, reload) : [node('p', '暫時無法載入')]), logoutButton(db), out);
      return;
    }
    const [groups, slots, board, invites] = await Promise.all([db.rpc('volunteer_my_groups'), db.rpc('volunteer_my_slots'), db.rpc('volunteer_board'), db.rpc('volunteer_my_invites')]);
    if (!isCurrent()) return;
    const invited = new Set(invites.data || []);
    const bell = await pushButton(db, say);
    if (!isCurrent()) return;
    if (bell) head.append(bell);
    const now = Date.now();
    const mine = model().mine(slots.data);
    const upcoming = mine.filter(slot => Date.parse(slot.ends_at) > now || model().attendanceAction(slot, now) === 'out');
    const done = (slots.data || []).filter(slot => slot.my_hours != null);
    const open = (slots.data || []).filter(slot => model().canSignUp(slot, now));
    const out_ = [node('style', STYLE),
      root.AdminUI.panelHeader({
        title: '我的志工',
        description: '查看我的排班、組別與服務紀錄，並報名可參加的時段。'
      }), head];
    const section = (title, glyph, ...children) => { const el = node('section'); const h = node('h2'); h.append(icon(glyph), node('span', ` ${title}`)); el.append(h, ...children); return el; };
    out_.push(section(`${summary.data.name} 的成就`, 'military_tech', summaryView(summary.data)));
    out_.push(section('我的任務', 'assignment', ...(upcoming.length ? upcoming.map(slot => slotCard(slot, db, reload, say, 'mine', now)) : [root.AdminUI.emptyState({
      message: '目前沒有排班。',
      hint: open.length ? '下方「可報名時段」有開放報名的時段。' : '目前也沒有開放報名的時段，之後再回來看看。'
    })])));
    out_.push(section('組別與注意事項', 'groups', ...(groups.data || []).map(group => groupCard(group, db, reload, say, invited.has(group.id)))));
    out_.push(section('可報名時段', 'event_available', ...(open.length ? open.map(slot => slotCard(slot, db, reload, say, 'open', now)) : [root.AdminUI.emptyState({
      message: '目前沒有可報名時段。', hint: '管理員新增時段後會出現在這裡。'
    })])));
    if (done.length) out_.push(section('服務紀錄', 'history', ...done.map(slot => slotCard(slot, db, reload, say, 'done', now))));
    const managed = board.data?.groups || [];
    if (managed.length) {
      const body = node('div');
      root.VolunteerBoard.render(body, { db, board: { is_manager: false, groups: managed }, events: [], staff: [], reload });
      out_.push(section('組別管理', 'admin_panel_settings', body));
    }
    box.replaceChildren(...out_, logoutButton(db), out);
  }

  const api = { invalidate, start: box => (client() && model() && root.VolunteerBoard ? start(box) : box.replaceChildren('志工專區暫時無法使用。')) };
  root.VolunteerPortal = api;
})(window);
