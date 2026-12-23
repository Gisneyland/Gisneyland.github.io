(function (root) {
  const NOTICE_VERSION = 'volunteer-privacy-2026-12-v1';
  const STATUS = Object.freeze({
    confirmed: { label: '已確認', icon: 'check_circle', color: '#16a34a' },
    pending: { label: '待確認', icon: 'hourglass_top', color: '#d97706' },
    waitlist: { label: '候補', icon: 'schedule', color: '#6b7280' },
    cancelled: { label: '已取消', icon: 'cancel', color: '#dc2626' }
  });
  const GUIDE = Object.freeze([
    { icon: 'groups', text: '加入組別' }, { icon: 'event_available', text: '報名時段' },
    { icon: 'help_outline', text: '有問題找負責人' }, { icon: 'military_tech', text: '累積時數拿勳章' }
  ]);

  const SIGNUP_ERRORS = Object.freeze({ 'Join the group first': '請先加入組別', 'Slot is full': '名額已滿', 'Slot is not open': '此時段已結束' });
  const errorText = error => (error?.code === '42501' ? '沒有權限' : SIGNUP_ERRORS[error?.message] || error?.message || '失敗');

  // A slot is open to a member until it ends, unless they already hold a place.
  const canSignUp = (slot, now = Date.now()) =>
    Date.parse(slot.ends_at) > now && (!slot.my_status || slot.my_status === 'cancelled');
  const canCancel = (slot, now = Date.now()) =>
    Date.parse(slot.ends_at) > now && ['confirmed', 'pending', 'waitlist'].includes(slot.my_status);

  const seatsLeft = slot => Math.max(0, Number(slot.needed) - Number(slot.confirmed));

  function mine(slots) {
    return (slots || []).filter(slot => ['confirmed', 'pending', 'waitlist'].includes(slot.my_status));
  }

  function formatRange(start, end) {
    const fmt = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false });
    return `${fmt.format(new Date(start))}–${time.format(new Date(end))}`;
  }

  // Progress toward the nearest unearned badge, as 0–100 for a progress bar.
  function nextBadge(summary) {
    const todo = (summary?.badges || []).filter(badge => !badge.earned).map(badge => {
      const byHours = badge.min_hours > 0 ? Number(summary.hours) / badge.min_hours : 0;
      const byShifts = badge.min_shifts > 0 ? Number(summary.shifts) / badge.min_shifts : 0;
      return { badge, percent: Math.min(99, Math.floor(100 * Math.max(byHours, byShifts))) };
    });
    return todo.sort((a, b) => b.percent - a.percent)[0] || null;
  }

  // The database stores hours with one decimal; show whole numbers without ".0".
  const hours = value => String(Number(value || 0).toFixed(1)).replace(/\.0$/, '');

  const asTaipeiIso = local => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) ? `${local}:00+08:00` : null);

  // Mirrors the database window: opens 1h before start, closes at end; check-out until 12h after end.
  const attendanceAction = (slot, now = Date.now()) => {
    if (slot.my_status !== 'confirmed' || slot.departed_at) return null;
    const start = Date.parse(slot.starts_at), end = Date.parse(slot.ends_at);
    if (slot.arrived_at) return now >= start && now <= end + 12 * 3600000 ? 'out' : null;
    return now >= start - 3600000 && now <= end ? 'in' : null;
  };
  const urlBase64ToBytes = text => {
    const padded = (text + '='.repeat((4 - text.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
  };

  const api = { attendanceAction, urlBase64ToBytes, NOTICE_VERSION, STATUS, GUIDE, errorText, canSignUp, canCancel, seatsLeft, mine, formatRange, nextBadge, hours, asTaipeiIso };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.VolunteerModel = api;
})(typeof window === 'undefined' ? globalThis : window);
