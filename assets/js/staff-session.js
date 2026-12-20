// Staff session indicator + login menu (#109 工作包7 結構拆分).
// Global shell module: main.js calls StaffSession.init() once on
// DOMContentLoaded and passes the resulting promise to the questionnaire
// module on /hiva/. Reads the current language via PageLanguage.selected.
(function (global) {
  'use strict';
async function initializeStaffSessionIndicator() {
  const indicator = document.querySelector('.staff-session-tool');
  const indicatorButton = document.getElementById('staff-session-button');
  const label = document.getElementById('staff-session-status');
  const menu = document.getElementById('staff-session-menu');
  const signoutButton = document.getElementById('staff-signout-button');
  const adminLink = document.getElementById('staff-admin-link');
  const loginForm = document.getElementById('staff-login-form');
  const loginEmail = document.getElementById('staff-login-email');
  const loginPassword = document.getElementById('staff-login-password');
  const loginPasswordField = document.getElementById('staff-login-password-field');
  const loginOtpField = document.getElementById('staff-login-otp-field');
  const loginOtpInput = document.getElementById('staff-login-otp');
  const loginOtpResendButton = document.getElementById('staff-login-otp-resend');
  const loginModeButtons = [...document.querySelectorAll('[data-staff-login-mode]')];
  const loginButton = document.getElementById('staff-login-submit');
  const loginFeedback = document.getElementById('staff-login-feedback');
  if (!indicator || !indicatorButton || !label || !menu) return { state: 'unknown' };
  let loginMode = 'password';
  let otpSentFor = '';

  const translate = (key, fallback) => i18n[global.PageLanguage.selected]?.[key] || fallback;
  const updateLoginMode = () => {
    const usingOtp = loginMode === 'otp';
    const otpReady = usingOtp && otpSentFor !== '' && otpSentFor === loginEmail.value.trim();
    loginPasswordField.hidden = usingOtp;
    loginPassword.required = !usingOtp;
    loginOtpField.hidden = !otpReady;
    loginOtpInput.required = otpReady;
    loginOtpResendButton.hidden = !otpReady;
    loginModeButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.staffLoginMode === loginMode)));
    const labelNode = [...loginButton.childNodes].find(node => node.nodeType === Node.TEXT_NODE);
    if (labelNode) labelNode.textContent = ` ${!usingOtp ? translate('staff_login', '登入') : otpReady ? translate('staff_verify_otp', '驗證並登入') : translate('staff_send_otp', '寄送驗證碼')}`;
  };

  loginModeButtons.forEach(button => button.addEventListener('click', () => {
    loginMode = button.dataset.staffLoginMode;
    loginFeedback.hidden = true;
    updateLoginMode();
  }));
  loginEmail.addEventListener('input', () => {
    if (otpSentFor && otpSentFor !== loginEmail.value.trim()) {
      otpSentFor = '';
      loginOtpInput.value = '';
      updateLoginMode();
    }
  });

  const sendStaffOtp = async () => {
    if (!loginEmail.reportValidity()) return false;
    const email = loginEmail.value.trim();
    const { error } = await window.StaffAccess.requestEmailOtp(
      window.questionnaireSupabase,
      email,
      `${window.location.origin}${window.location.pathname}`
    );
    if (error) {
      loginFeedback.textContent = window.StaffAccess.otpErrorMessage(error);
      loginFeedback.hidden = false;
      return false;
    }
    otpSentFor = email;
    loginFeedback.textContent = translate('staff_otp_sent', '驗證碼已寄出，請查看信箱。');
    loginFeedback.hidden = false;
    updateLoginMode();
    return true;
  };

  const setState = (state, key, fallback, hasSession = false) => {
    indicator.dataset.state = state;
    label.textContent = i18n[global.PageLanguage.selected]?.[key] || fallback;
    if (loginForm) loginForm.hidden = state !== 'signed-out';
    if (adminLink) adminLink.hidden = !['signed-in', 'unbound'].includes(state);
    if (signoutButton) signoutButton.hidden = !hasSession;
  };

  if (!indicator.dataset.ready) {
    indicatorButton.addEventListener('click', () => {
      const isOpen = !menu.hidden;
      menu.hidden = isOpen;
      indicatorButton.setAttribute('aria-expanded', String(!isOpen));
    });
    document.addEventListener('click', event => {
      if (!indicator.contains(event.target)) {
        menu.hidden = true;
        indicatorButton.setAttribute('aria-expanded', 'false');
      }
    });
    indicatorButton.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        menu.hidden = true;
        indicatorButton.setAttribute('aria-expanded', 'false');
        indicatorButton.focus();
      }
    });
    indicator.dataset.ready = 'true';
  }

  if (signoutButton && window.questionnaireSupabase) {
    signoutButton.addEventListener('click', async () => {
      try {
        await window.questionnaireSupabase.auth.signOut();
        if (menu) menu.hidden = true;
        window.location.reload();
      } catch (error) {
        console.error('登出失敗', error);
      }
    });
  }

  if (loginForm && window.questionnaireSupabase) {
    loginForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!loginForm.reportValidity()) return;

      loginFeedback.hidden = true;
      loginButton.disabled = true;
      try {
        const email = loginEmail.value.trim();
        let error;
        if (loginMode === 'otp' && (!otpSentFor || otpSentFor !== email)) {
          await sendStaffOtp();
          return;
        }
        if (loginMode === 'otp') {
          ({ error } = await window.StaffAccess.verifyEmailOtp(window.questionnaireSupabase, email, loginOtpInput.value));
        } else {
          ({ error } = await window.questionnaireSupabase.auth.signInWithPassword({
            email,
            password: loginPassword.value
          }));
        }
        if (error) {
          loginFeedback.textContent = loginMode === 'otp'
            ? window.StaffAccess.otpErrorMessage(error, true)
            : '登入失敗，請確認帳號與密碼。';
          loginFeedback.hidden = false;
          return;
        }
        loginPassword.value = '';
        loginOtpInput.value = '';
        window.location.reload();
      } catch {
        loginFeedback.textContent = '目前無法連線登入服務，請稍後再試。';
        loginFeedback.hidden = false;
      } finally {
        loginButton.disabled = false;
        updateLoginMode();
      }
    });
    loginOtpResendButton.addEventListener('click', async () => {
      loginOtpResendButton.disabled = true;
      try {
        await sendStaffOtp();
      } catch {
        loginFeedback.textContent = '目前無法寄送驗證碼，請稍後重試。';
        loginFeedback.hidden = false;
      } finally {
        loginOtpResendButton.disabled = false;
      }
    });
    updateLoginMode();
  }

  if (!window.questionnaireSupabase) {
    if (window.SUPABASE_PREVIEW_DISABLED) {
      setState('preview-disabled', 'staff_status_preview_disabled', '測試預覽環境：工作人員登入已停用');
      return { state: 'preview-disabled' };
    }
    setState('error', 'staff_status_error', '無法確認登入狀態');
    return { state: 'error' };
  }

  setState('checking', 'staff_status_checking', '確認工作人員登入狀態');
  let sessionData;
  let sessionError;
  try {
    ({ data: sessionData, error: sessionError } = await window.questionnaireSupabase.auth.getSession());
  } catch (error) {
    sessionError = error;
  }

  if (sessionError) {
    setState('error', 'staff_status_error', '無法確認登入狀態');
    return { state: 'error' };
  }
  if (!sessionData.session) {
    setState('signed-out', 'staff_status_signed_out', '工作人員未登入');
    return { state: 'signed-out' };
  }

  try {
    const { data: profile, error } = await SiteData.profiles.fetchOwn(sessionData.session.user.id, SiteData.profiles.columns.screenerAccess);

    if (error) {
      setState('error', 'staff_status_error', '無法確認工作人員權限', true);
      return { state: 'error', session: sessionData.session };
    }
    if (!profile || profile.approval_status !== 'approved' || !profile.privacy_consent_at) {
      setState('not-staff', 'staff_status_not_authorized', '目前帳號不是授權工作人員', true);
      return { state: 'not-staff', session: sessionData.session };
    }

    const screenerNumber = String(profile.screener_number || '').trim();
    if (!screenerNumber) {
      setState('unbound', 'staff_status_unbound', '工作人員已登入，編號尚未綁定', true);
      return { state: 'unbound', session: sessionData.session };
    }

    setState('signed-in', 'staff_status_signed_in', '工作人員已登入', true);
    return {
      state: 'staff',
      session: sessionData.session,
      screenerNumber,
      screeningPreferences: sessionData.session.user.user_metadata?.screening_preferences || null
    };
  } catch {
    setState('error', 'staff_status_error', '無法確認工作人員權限', true);
    return { state: 'error', session: sessionData.session };
  }
}

  global.StaffSession = Object.freeze({ init: initializeStaffSessionIndicator });
})(globalThis);
