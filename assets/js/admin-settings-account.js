(function (global) {
  'use strict';
  // 後台結構第 2 期（Refs #65）：admin.js 拆分模組。
  // 設定「帳號」：個人資料與信箱變更儲存。
  // register(ctx)：共用狀態與跨模組函式經 ctx 存取（admin.js 建立），
  // 不可變的 DOM 參照與格式 helper 於註冊時自 ctx 解構。
  function register(ctx) {
    const { accountEmailInput, accountEmailLabel, accountFullNameInput, accountNicknameInput,
      accountPhoneInput, accountProfileStatus, saveAccountProfileButton, setButtonBusy,
      showStatus } = ctx;
    async function saveAccountProfile(event) {
      event.preventDefault();
      if (!ctx.activeUser) return;

      const nickname = accountNicknameInput.value.trim();
      const email = accountEmailInput.value.trim();
      const fullName = accountFullNameInput.value.trim();
      const phone = accountPhoneInput.value.trim();
      accountNicknameInput.value = nickname;
      accountFullNameInput.value = fullName;
      accountPhoneInput.value = phone;
      accountEmailInput.value = email;
      if (!accountEmailInput.reportValidity()) return;

      const currentNickname = ctx.activeStaffProfile.nickname || ctx.activeUser.user_metadata?.nickname || '';
      const currentEmail = ctx.activeUser.new_email || ctx.activeUser.email || '';
      const nicknameChanged = nickname !== currentNickname;
      const emailChanged = email !== currentEmail;
      const fullNameChanged = fullName !== (ctx.activeStaffProfile.full_name || '');
      const phoneChanged = phone !== (ctx.activeStaffProfile.phone || '');
      const updates = {};
      if (nicknameChanged) updates.data = { nickname };
      if (emailChanged) updates.email = email;
      if (!Object.keys(updates).length && !fullNameChanged && !phoneChanged) {
        showStatus(accountProfileStatus, '帳號資料沒有變更。');
        return;
      }

      setButtonBusy(saveAccountProfileButton, true, '儲存中');
      if (Object.keys(updates).length) {
        const { data, error } = await window.questionnaireSupabase.auth.updateUser(updates, {
          emailRedirectTo: ctx.getAdminRedirectUrl()
        });
        if (error) {
          setButtonBusy(saveAccountProfileButton, false, '儲存帳號資料');
          showStatus(accountProfileStatus, '帳號資料更新失敗，請確認信箱格式或稍後再試。', true);
          return;
        }
        ctx.activeUser = data.user || ctx.activeUser;
      }
      if (updates.data) {
        ctx.activeUser.user_metadata = { ...ctx.activeUser.user_metadata, nickname };
      }
      if (emailChanged && !ctx.activeUser.new_email) {
        ctx.activeUser.new_email = email;
      }
      if (nicknameChanged || fullNameChanged || phoneChanged) {
        const patch = {};
        if (nicknameChanged) patch.nickname = nickname;
        if (fullNameChanged) patch.full_name = fullName || null;
        if (phoneChanged) patch.phone = phone || null;
        const { data: profileData, error: profileError } = await SiteData.profiles.update(ctx.activeUser.id, patch, 'nickname, full_name, phone');
        if (profileError || !profileData) {
          setButtonBusy(saveAccountProfileButton, false, '儲存帳號資料');
          showStatus(accountProfileStatus, '登入資料已更新，但個人資料同步失敗，請重新整理後再試。', true);
          return;
        }
        ctx.activeStaffProfile = { ...ctx.activeStaffProfile, ...profileData };
        if (nicknameChanged) ctx.publishScreeningPlanToCalendar(ctx.activeUser);
      }
      setButtonBusy(saveAccountProfileButton, false, '儲存帳號資料');
      accountNicknameInput.value = ctx.activeUser.user_metadata?.nickname || nickname;
      accountEmailInput.value = ctx.activeUser.new_email || ctx.activeUser.email || email;
      accountEmailLabel.textContent = ctx.activeUser.email
        ? `目前登入：${ctx.activeUser.email}${ctx.activeUser.new_email ? `（待確認：${ctx.activeUser.new_email}）` : ''}`
        : '已登入管理員';
      showStatus(accountProfileStatus, emailChanged
        ? `${nicknameChanged || fullNameChanged || phoneChanged ? '個人資料已更新。' : ''}信箱變更已送出，請依確認信完成驗證後生效。`
        : '個人資料已更新。');
    }
    Object.assign(ctx, {
      saveAccountProfile
    });
  }

  global.AdminSettingsAccount = { register };
})(window);
