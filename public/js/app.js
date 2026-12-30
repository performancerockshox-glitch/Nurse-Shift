/**
 * Frontend Controller — Smart Nurse Roster System (RN & PN | เวร D 07:00-19:00 / N 19:00-07:00)
 * รองรับเงื่อนไขครบชุด:
 *  - ห้าม D เกิน 3 วันติด / ห้าม N เกิน 3 วันติด (สูงสุด 3 วันติด) / ห้าม N->D 24 ชม.
 *  - ขอหยุดต่อเนื่องห้ามเกิน 9 วัน
 *  - ปรับโควตาการหยุด เพิ่ม (+) / ลด (-) เองได้ทั้งรายคนและรายแผนก
 *  - ห้ามจองเวรเกิน 2 เดือนล่วงหน้า
 */

const {
  RBAC_ROLES,
  THAI_MONTHS_FULL: THAI_MONTHS,
  THAI_DOW_SHORT,
  DUTY_ROLE_LABELS,
  POLICY_DEFAULTS,
  DAY_ICON_SVG,
  NIGHT_ICON_SVG,
  VAC_V_ICON_SVG,
  ICONS,
  syncRuntimePolicy,
  getRuntimePolicy,
  formatShiftHoursRange,
  isAutoFillNote,
  stripAutoFillPrefix,
  isAutoApproveRecord,
  esc,
  fmtSigned,
  formatDMY,
  formatDateTimeDMY,
  formatMonthMMYYYY,
  formatThaiMonthLabel,
  formatDisplayTextDates,
  getLastDayOfMonthIso,
  createToast
} = window.SmartNurseUI;
const showToast = createToast({ containerId: 'toast-container', toastClass: 'toast', durationMs: 4500 });

const AuthSession = window.SmartNurseAuth;
const AUTH_TOKEN_STORAGE_KEY = AuthSession.KEYS.DESKTOP_TOKEN;
const SELF_SERVICE_ROLES = AuthSession.SELF_SERVICE_ROLES;

const state = {
  hospitalName: POLICY_DEFAULTS.DEFAULT_HOSPITAL_NAME,
  storageDriver: 'auto',
  authToken: AuthSession.getToken(),
  currentUser: null,
  _clockStarted: false,
  _eventsBound: false,
  units: [],
  allUnits: [],
  unitStaffCounts: {},
  unitSearchQuery: '',
  shifts: [],
  allShifts: [],
  shiftMap: {},
  compensationPolicy: { ...POLICY_DEFAULTS.DEFAULT_COMPENSATION_POLICY },
  currentUnitId: '',
  currentMonth: '',
  showLookbackDays: localStorage.getItem('snr_show_lookback_days') === '1',
  simulatePendingMode: localStorage.getItem('snr_simulate_pending_mode') === '1',
  unitsCollapsed: (() => {
    try { return localStorage.getItem('snr_units_collapsed') === '1'; } catch (e) { return false; }
  })(),
  drawerGroupCollapsed: (() => {
    const defaults = { ops: false, analytics: false, master: true };
    try {
      const saved = JSON.parse(localStorage.getItem('snr_drawer_groups_v1') || '{}');
      return (saved && typeof saved === 'object') ? { ...defaults, ...saved } : defaults;
    } catch (e) {
      return defaults;
    }
  })(),
  unitGroupCollapsed: (() => {
    try {
      const saved = JSON.parse(localStorage.getItem('snr_drawer_unit_groups_v1') || '{}');
      return (saved && typeof saved === 'object') ? saved : {};
    } catch (e) {
      return {};
    }
  })(),
  matrixRoleView: ['ALL', 'RN', 'PN'].includes(localStorage.getItem('snr_matrix_role_view'))
    ? localStorage.getItem('snr_matrix_role_view')
    : 'ALL',
  maxAllowedMonth: '',
  advanceBookingLimitEnabled: true,
  maxAdvanceMonths: 2,
  bookingOpenDay: 1,
  bookingOpenTime: '08:00',
  isWaitingFor0800OnDay1: false,
  nextUnlockMonth: '',
  nextUnlockDate: '',
  nextUnlockAtThai: '',
  _autoUnlockRefreshing: false,
  todayDate: '',
  dailyBoardDate: '',
  rosterData: null,
  swapsList: [],
  holidays: [],
  mealGroups: [],
  staffTypeFilter: 'ALL',
  staffSearchQuery: '',
  allHolidaysMap: {},
  editingDailyQuotaDate: ''
};

function syncAllHolidaysState(holidaysList) {
  if (!Array.isArray(holidaysList)) return;
  state.holidays = holidaysList;
  const map = {};
  for (const h of holidaysList) {
    if (h && h.holiday_date && h.is_active !== false) {
      map[h.holiday_date] = h;
    }
  }
  state.allHolidaysMap = map;
  if (window.ShadcnDatePicker && typeof window.ShadcnDatePicker.setHolidaysMap === 'function') {
    window.ShadcnDatePicker.setHolidaysMap(map);
  }
  if (typeof renderHolidaysModalTable === 'function') renderHolidaysModalTable();
}

const api = window.SmartNurseUI.createApiClient({
  getToken: () => state.authToken,
  checkSuccessFlag: true,
  isUnauthorized: (res, data, url) => res.status === 401 && data.code === 'AUTH_REQUIRED' && !url.startsWith('/api/auth/'),
  onUnauthorized: () => handleSessionExpired(),
  buildErrorMessage: (res, data) => data.message || `HTTP ${res.status}`
});

function buildAdvanceLimitToastMessage(attemptedMonth) {
  const openTime = state.bookingOpenTime || '08:00';
  const maxMonths = Number(state.maxAdvanceMonths || 2);
  const openDay = Number(state.bookingOpenDay || 1);
  if (state.isWaitingFor0800OnDay1 && state.nextUnlockMonth && attemptedMonth === state.nextUnlockMonth) {
    return `⏰ ระบบยังไม่เปิดให้จองตารางเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)}: เริ่มเปิดให้จองตั้งแต่วันนี้ (${formatDMY(state.todayDate)}) เวลา ${openTime} น. เป็นต้นไป (ขณะนี้จองได้สูงสุดถึงเดือน ${formatMonthMMYYYY(state.maxAllowedMonth)})`;
  }
  const nextHint = state.nextUnlockMonth && state.nextUnlockDate
    ? ` — รอบเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} เริ่มเปิดวันที่ ${formatDMY(state.nextUnlockDate)} เวลา ${openTime} น. เป็นต้นไป (เปิดรอบใหม่วันที่ ${openDay})`
    : '';
  return `⛔ ห้ามจองหรือจัดตารางเวรล่วงหน้าเกิน ${maxMonths} เดือน (ขณะนี้สูงสุดถึงเดือน ${formatMonthMMYYYY(state.maxAllowedMonth)}${nextHint})`;
}

async function refreshHorizonAt0800IfNeeded() {
  if (!state.isWaitingFor0800OnDay1 || state._autoUnlockRefreshing) return;
  const thaiNow = window.SmartNurseUI.getCurrentThaiDateObj();
  const thaiHour = thaiNow.getUTCHours();
  const openHourNum = Number(String(state.bookingOpenTime || '08:00').split(':')[0]) || 8;
  if (thaiHour < openHourNum) return;

  state._autoUnlockRefreshing = true;
  try {
    const boot = await api('/api/bootstrap');
    syncRuntimePolicy(boot);
    const prevMax = state.maxAllowedMonth;
    state.advanceBookingLimitEnabled = boot.advanceBookingLimitEnabled !== false;
    state.maxAdvanceMonths = Number(boot.maxAdvanceMonths || 2);
    state.bookingOpenDay = Number(boot.bookingOpenDay || 1);
    state.maxAllowedMonth = boot.maxAllowedMonth || '';
    state.bookingOpenTime = boot.bookingOpenTime || '08:00';
    state.isWaitingFor0800OnDay1 = Boolean(boot.isWaitingFor0800OnDay1);
    state.nextUnlockMonth = boot.nextUnlockMonth || '';
    state.nextUnlockDate = boot.nextUnlockDate || '';
    state.nextUnlockAtThai = boot.nextUnlockAtThai || '';
    applyAdvanceHorizonBounds();
    if (!state.isWaitingFor0800OnDay1 && state.maxAllowedMonth && state.maxAllowedMonth !== prevMax) {
      showToast(`🔓 เวลา ${state.bookingOpenTime} น. — เปิดระบบให้จองตารางเวรเดือน ${state.maxAllowedMonth} ได้แล้วครับ`, 'success');
    }
  } catch (e) {
    // ignore transient network check
  } finally {
    state._autoUnlockRefreshing = false;
  }
}

function updateLiveClock() {
  const now = new Date();
  const hourNum = now.getHours();
  const dayClockRange = formatShiftHoursRange('D', state.shifts, { separator: ' - ', suffix: ' น.' });
  const nightClockRange = formatShiftHoursRange('N', state.shifts, { separator: ' - ', suffix: ' น.' });
  const shiftNow = (hourNum >= 7 && hourNum < 19)
    ? `${DAY_ICON_SVG} D (${dayClockRange})`
    : `${NIGHT_ICON_SVG} N (${nightClockRange})`;
  const timeLabel = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const clockHtml = `<div class="clock-line-time">เวลา : ${esc(timeLabel)} น.</div><div class="clock-line-shift">${shiftNow}</div>`;
  document.querySelectorAll('#live-clock-badge, #live-clock-badge-top').forEach(el => {
    el.innerHTML = clockHtml;
  });
  refreshHorizonAt0800IfNeeded();
}

function applyAdvanceHorizonBounds() {
  const isLimitEnabled = state.advanceBookingLimitEnabled !== false && Boolean(state.maxAllowedMonth);
  const maxMonths = Number(state.maxAdvanceMonths || 2);
  const openDay = Number(state.bookingOpenDay || 1);
  const openTime = state.bookingOpenTime || '08:00';
  const isAdminUser = Boolean(window.SmartNurseUI?.isAdminRole?.(state.currentUser));
  const editableCls = isAdminUser ? ' horizon-pill-editable' : '';
  const adminHint = isAdminUser ? ' (คลิกเพื่อตั้งค่ากติกา)' : '';

  const monthInput = document.getElementById('input-month');
  if (monthInput) {
    if (isLimitEnabled) monthInput.max = state.maxAllowedMonth;
    else monthInput.removeAttribute('max');
  }
  const pill = document.getElementById('horizon-limit-pill');
  if (pill) {
    if (!isLimitEnabled) {
      pill.className = `kpi-pill unrestricted${editableCls}`;
      pill.textContent = 'จองและจัดตารางเวรล่วงหน้าได้ไม่จำกัดเดือน (ปิดกติกาจำกัดรอบ)';
      pill.title = `ผู้ดูแลระบบเปิดให้จองและจัดตารางเวรล่วงหน้าได้โดยไม่จำกัดจำนวนเดือน${adminHint}`;
    } else if (state.isWaitingFor0800OnDay1 && state.nextUnlockMonth) {
      pill.className = `kpi-pill warn${editableCls}`;
      pill.textContent = `รอบเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} เปิดจองวันนี้ ${openTime} น. (ขณะนี้ถึง ${formatMonthMMYYYY(state.maxAllowedMonth)})`;
      pill.title = `วันที่ ${openDay} ก่อนเวลา ${openTime} น. ยังไม่เปิดรอบเดือนใหม่ — เริ่มเปิดให้จองเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} ตั้งแต่เวลา ${openTime} น. เป็นต้นไป${adminHint}`;
    } else {
      pill.className = `kpi-pill${editableCls}`;
      pill.textContent = `จองล่วงหน้าไม่เกิน ${maxMonths} เดือน (ถึง ${formatMonthMMYYYY(state.maxAllowedMonth)} • เปิดรอบใหม่วันที่ ${openDay} เวลา ${openTime} น.)`;
      pill.title = state.nextUnlockMonth && state.nextUnlockDate
        ? `รอบเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} จะเริ่มเปิดให้จองตั้งแต่วันที่ ${formatDMY(state.nextUnlockDate)} เวลา ${openTime} น. เป็นต้นไป${adminHint}`
        : `ห้ามจองเวรล่วงหน้าเกิน ${maxMonths} เดือน โดยเริ่มเปิดให้จองตั้งแต่วันที่ ${openDay} เวลา ${openTime} น. เป็นต้นไป${adminHint}`;
    }
  }
  const maxDateIso = isLimitEnabled ? getLastDayOfMonthIso(state.maxAllowedMonth) : '';
  for (const id of ['swap-requester-date', 'swap-requester-end-date', 'swap-target-date']) {
    const el = document.getElementById(id);
    if (el) {
      if (isLimitEnabled && maxDateIso) el.max = maxDateIso;
      else el.removeAttribute('max');
      if (el._shadcnDatePicker && el._shadcnDatePicker.isOpen) {
        el._shadcnDatePicker.renderDaysGrid();
      }
    }
  }
  const rulesHintEl = document.getElementById('swap-create-rules-hint');
  if (rulesHintEl) {
    const horizonTxt = isLimitEnabled
      ? `ห้ามจองเกิน ${maxMonths} เดือนล่วงหน้า (เปิดรอบเดือนใหม่วันที่ ${openDay} เวลา ${openTime} น.)`
      : 'เปิดจองล่วงหน้าไม่จำกัดเดือน (Admin ปิดการจำกัดรอบ)';
    rulesHintEl.textContent = `กฎระบบ: ${horizonTxt} • รองรับ DN, DDN, DDDNN, DNN, DNNN, D_N, D_NN, NNN • ห้ามกดขอเวร N_D หรือ 6 เวรติด (DDDNNN) • ห้ามหยุดต่อเนื่องเกิน 9 วัน • ตรวจโควตาการหยุดและโควตากะ • ห้าม D/N เกิน 3 วันติด`;
  }
}

async function bootstrapApp() {
  if (!state._clockStarted) {
    state._clockStarted = true;
    updateLiveClock();
    setInterval(updateLiveClock, 1000);
  }

  const boot = await api('/api/bootstrap');
  syncRuntimePolicy(boot);
  state.hospitalName = boot.hospitalName;
  state.storageDriver = boot.storageDriver;
  const allUnitsActive = boot.units || [];
  const allUnitsFull = boot.allUnits || allUnitsActive;
  const uScope = state.currentUser?.rbac_role === RBAC_ROLES.HEAD_NURSE ? (state.currentUser?.abac_unit_scope || []) : [];
  state.units = uScope.length > 0 ? allUnitsActive.filter(u => uScope.includes(u.unit_id)) : allUnitsActive;
  state.allUnits = uScope.length > 0 ? allUnitsFull.filter(u => uScope.includes(u.unit_id)) : allUnitsFull;
  state.unitStaffCounts = boot.unitStaffCounts || {};
  syncShiftMasterState(boot.shifts || [], boot.allShifts || boot.shifts || []);
  state.customSkillsByType = {
    RN: new Set(boot.skillsByType?.RN || []),
    PN: new Set(boot.skillsByType?.PN || [])
  };
  state.currentMonth = boot.currentMonth;
  syncAllHolidaysState(boot.holidays || []);
  state.mealGroups = Array.isArray(boot.mealGroups) ? boot.mealGroups : [];
  if (boot.compensationPolicy && typeof boot.compensationPolicy === 'object') {
    state.compensationPolicy = { ...state.compensationPolicy, ...boot.compensationPolicy };
  }
  if (boot.autoApprovePolicy && typeof boot.autoApprovePolicy === 'object') {
    state.autoApprovePolicy = { ...boot.autoApprovePolicy };
  }
  if (boot.fairTierPolicy && typeof boot.fairTierPolicy === 'object') {
    state.fairTierPolicy = JSON.parse(JSON.stringify(boot.fairTierPolicy));
  }
  renderAutoApprovePolicyCard();
  renderMealGroupSelectors();
  state.advanceBookingLimitEnabled = boot.advanceBookingLimitEnabled !== false;
  state.maxAdvanceMonths = Number(boot.maxAdvanceMonths || 2);
  state.bookingOpenDay = Number(boot.bookingOpenDay || 1);
  state.maxAllowedMonth = boot.maxAllowedMonth || '';
  state.bookingOpenTime = boot.bookingOpenTime || '08:00';
  state.isWaitingFor0800OnDay1 = Boolean(boot.isWaitingFor0800OnDay1);
  state.nextUnlockMonth = boot.nextUnlockMonth || '';
  state.nextUnlockDate = boot.nextUnlockDate || '';
  state.nextUnlockAtThai = boot.nextUnlockAtThai || '';
  state.todayDate = boot.todayDate;
  state.dailyBoardDate = boot.todayDate;
  const preferredUnitId = state.currentUser?.primary_unit_id || state.currentUser?.abac_unit_scope?.[0] || '';
  const hasPreferred = preferredUnitId && state.units.some(u => u.unit_id === preferredUnitId);
  state.currentUnitId = hasPreferred ? preferredUnitId : (state.units[0]?.unit_id || '');

  const printHospEl = document.getElementById('print-hospital-title');
  if (printHospEl) printHospEl.textContent = state.hospitalName;
  document.getElementById('storage-driver-badge').textContent = `DB: ${state.storageDriver}`;
  document.getElementById('input-month').value = state.currentMonth;
  document.getElementById('input-daily-date').value = state.dailyBoardDate;

  renderLoggedInUserBadge();
  applyAdvanceHorizonBounds();
  renderUnitSelectors();
  bindEvents();
  await refreshAllCurrentUnitViews();
}

function computeUserAvatarInitial(user) {
  const rawName = String(user?.display_name || user?.full_name || '').trim();
  const stripped = rawName
    .replace(/^(ศ\.ดร\.|รศ\.ดร\.|ผศ\.ดร\.|ดร\.|พว\.|นพ\.|พญ\.|ผช\.|นางสาว|น\.ส\.|นาง|นาย)\s*/i, '')
    .trim();
  const pickSource = stripped || String(user?.username || 'U').trim();
  const ch = Array.from(pickSource)[0] || 'U';
  return /^[a-z]$/i.test(ch) ? ch.toUpperCase() : ch;
}

function closeUserAvatarMenu() {
  const wrap = document.getElementById('user-avatar-menu-wrap');
  const trigger = document.getElementById('btn-user-avatar-menu');
  if (wrap) wrap.classList.remove('open');
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
}

function applyAvatarVisual(el, avatarUrl, initialText) {
  if (!el) return;
  const cleanUrl = String(avatarUrl || '').trim();
  const isSafe = Boolean(window.SmartNurseUI?.isValidAvatarDataUrl?.(cleanUrl));
  if (isSafe) {
    el.style.backgroundImage = `url("${cleanUrl}")`;
    el.textContent = '';
    el.classList.add('has-image');
  } else {
    el.style.backgroundImage = '';
    el.textContent = initialText;
    el.classList.remove('has-image');
  }
}

async function compressAvatarFileToDataUrl(file) {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์รูปภาพได้'));
      i.src = objectUrl;
    });
    const avatarPolicy = window.SmartNurseUI?.AVATAR_POLICY || { CANVAS_SIZE_PX: 160, COMPRESS_QUALITY: 0.84 };
    const size = avatarPolicy.CANVAS_SIZE_PX;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    const side = Math.min(srcW, srcH);
    const sx = Math.max(0, (srcW - side) / 2);
    const sy = Math.max(0, (srcH - side) / 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    let dataUrl = canvas.toDataURL('image/webp', avatarPolicy.COMPRESS_QUALITY);
    if (!dataUrl.startsWith('data:image/webp;base64,')) {
      dataUrl = canvas.toDataURL('image/jpeg', avatarPolicy.COMPRESS_QUALITY);
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function renderLoggedInUserBadge() {
  const userRec = state.currentUser;
  const name = userRec?.display_name || userRec?.full_name || userRec?.username || '-';
  const role = userRec?.rbac_role || '-';
  const usernameTxt = userRec?.username ? `@${userRec.username}` : '-';
  const initial = computeUserAvatarInitial(userRec);
  const avatarUrl = String(userRec?.avatar_data_url || '').trim();
  const hasValidAvatar = Boolean(window.SmartNurseUI?.isValidAvatarDataUrl?.(avatarUrl));
  const drawerNameEl = document.getElementById('drawer-user-name');
  const drawerRoleEl = document.getElementById('drawer-user-role');
  const usernameEl = document.getElementById('user-menu-username');
  const avatarSmEl = document.getElementById('user-avatar-initial');
  const avatarLgEl = document.getElementById('user-avatar-initial-lg');
  const acctBtn = document.getElementById('btn-open-accounts-modal');
  const removeAvatarBtn = document.getElementById('btn-uam-remove-avatar');
  if (drawerNameEl) drawerNameEl.textContent = name;
  if (drawerRoleEl) drawerRoleEl.textContent = role;
  if (usernameEl) usernameEl.textContent = usernameTxt;
  applyAvatarVisual(avatarSmEl, avatarUrl, initial);
  applyAvatarVisual(avatarLgEl, avatarUrl, initial);
  if (removeAvatarBtn) {
    removeAvatarBtn.style.display = (userRec?.auth_id && hasValidAvatar) ? 'inline-flex' : 'none';
  }
  if (acctBtn) {
    acctBtn.style.display = userRec ? 'inline-flex' : 'none';
  }
  const canViewAudits = Boolean(window.SmartNurseUI?.isSuperAdminRole?.(userRec));
  const isManager = Boolean(window.SmartNurseUI?.isManagerRole?.(userRec) || window.SmartNurseUI?.isAdminRole?.(userRec));
  document.querySelectorAll('.drawer-cmd-btn[data-tab="audits"]').forEach(btn => {
    btn.style.display = canViewAudits ? '' : 'none';
  });
  const uamAdminLink = document.getElementById('uam-link-admin');
  if (uamAdminLink) uamAdminLink.style.display = isManager ? 'flex' : 'none';
  const uamAlertsBtn = document.getElementById('uam-btn-login-alerts');
  if (uamAlertsBtn) uamAlertsBtn.style.display = canViewAudits ? 'flex' : 'none';
  const uamAuditsBtn = document.getElementById('uam-btn-audits');
  if (uamAuditsBtn) uamAuditsBtn.style.display = canViewAudits ? 'flex' : 'none';
}

function handleSessionExpired() {
  state.authToken = '';
  state.currentUser = null;
  AuthSession.clearAll();
  initAuthGate(true).catch(() => { });
}

async function initAuthGate(forceLoginOnly = false) {
  const gate = document.getElementById('auth-gate-screen');
  const shell = document.getElementById('app-shell');
  const setupForm = document.getElementById('form-auth-setup');
  const loginForm = document.getElementById('form-auth-login');
  const noticeEl = document.getElementById('auth-role-notice');

  const meData = await api('/api/auth/me');
  if (meData.hospitalName) {
    state.hospitalName = meData.hospitalName;
    const hTitle = document.getElementById('auth-gate-hospital');
    if (hTitle) hTitle.textContent = meData.hospitalName;
    const setupHosp = document.getElementById('setup-hospital-name');
    if (setupHosp) setupHosp.value = meData.hospitalName;
  }

  if (!forceLoginOnly && meData.authenticated && meData.user) {
    if (SELF_SERVICE_ROLES.has(meData.user.rbac_role)) {
      if (shell) shell.style.display = 'none';
      if (gate) gate.style.display = 'flex';
      if (setupForm) setupForm.style.display = 'none';
      if (loginForm) loginForm.style.display = 'flex';
      if (noticeEl) {
        noticeEl.style.display = 'block';
        noticeEl.innerHTML = `บัญชี <strong>${esc(meData.user.display_name)}</strong> มีสิทธิ์ระดับบุคลากรหน้างาน (<strong>${esc(meData.user.rbac_role)}</strong>) — สามารถใช้งานได้ที่ <a href="/nurse">หน้าจองกะพยาบาล (/nurse)</a> หรือเข้าสู่ระบบด้วยบัญชีหัวหน้าพยาบาล/ผู้ดูแลระบบด้านล่าง`;
      }
      return;
    }
    state.currentUser = meData.user;
    applyUnitsDrawerCollapsed(state.unitsCollapsed, false);
    if (gate) gate.style.display = 'none';
    if (shell) shell.style.display = '';
    if (noticeEl) noticeEl.style.display = 'none';
    await bootstrapApp();
    return;
  }

  if (shell) shell.style.display = 'none';
  if (gate) gate.style.display = 'flex';
  if (noticeEl) noticeEl.style.display = 'none';

  if (meData.needsSetup) {
    if (setupForm) setupForm.style.display = 'flex';
    if (loginForm) loginForm.style.display = 'none';
  } else {
    if (setupForm) setupForm.style.display = 'none';
    if (loginForm) loginForm.style.display = 'flex';
  }
}

function getUnitVisualMeta(unit) {
  const type = String(unit?.unit_type || '').toUpperCase();
  if (type === 'ICU') return { pastelClass: 'pastel-rose', emoji: '🫀' };
  if (type === 'ER') return { pastelClass: 'pastel-amber', emoji: '🚑' };
  if (type === 'OPD') return { pastelClass: 'pastel-green', emoji: '🩺' };
  if (type === 'WARD') return { pastelClass: 'pastel-blue', emoji: '🏥' };
  return { pastelClass: 'pastel-purple', emoji: '🏨' };
}

const COMMAND_TABS = new Set(['dashboard', 'swaps', 'staff', 'attendance', 'workforce', 'audits', 'units-master', 'shift-master', 'attendance-master', 'holidays']);

function updateStageUnitHeader() {
  const titleEl = document.getElementById('stage-unit-title');
  const subEl = document.getElementById('stage-unit-subtitle');
  const subnoteEl = document.getElementById('stage-unit-subnote');
  const squircle = document.getElementById('stage-unit-squircle');
  const kpiLeft = document.getElementById('stage-kpi-left');
  const horizonPill = document.getElementById('horizon-limit-pill');
  const isCommandTab = COMMAND_TABS.has(state.activeTab);
  if (kpiLeft) kpiLeft.style.display = isCommandTab ? 'none' : '';
  if (horizonPill) horizonPill.style.display = isCommandTab ? 'none' : '';
  if (subnoteEl) {
    subnoteEl.style.display = 'none';
    subnoteEl.textContent = '';
  }

  if (state.activeTab === 'dashboard') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-blue';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"></rect><rect x="14" y="3" width="7" height="5" rx="1.5"></rect><rect x="14" y="12" width="7" height="9" rx="1.5"></rect><rect x="3" y="16" width="7" height="5" rx="1.5"></rect></svg>`;
    }
    if (titleEl) titleEl.textContent = 'ภาพรวมระบบบริหารตารางเวรและกำลังพล';
    if (subEl) subEl.textContent = 'Command Dashboard — ความพร้อมรายหอผู้ป่วย งบค่าตอบแทน วินัยสแกนนิ้ว และศูนย์งานค้างทั้งหมดในหน้าเดียว';
    return;
  }

  if (state.activeTab === 'swaps') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-amber';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"></polyline><path d="M3 11V9a4 4 0 0 1 4-4h14"></path><polyline points="7 23 3 19 7 15"></polyline><path d="M21 13v2a4 4 0 0 1-4 4H3"></path></svg>`;
    }
    if (titleEl) titleEl.textContent = 'จองเวร / ขอหยุด & แลกเวร';
    if (subEl) subEl.textContent = 'ศูนย์ควบคุมกลาง — รับคำขอจองกะ ขอหยุด และอนุมัติแลกเวรรวมทุกหอผู้ป่วย/แผนก';
    return;
  }

  if (state.activeTab === 'staff') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-green';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>`;
    }
    if (titleEl) titleEl.textContent = 'ทะเบียนบุคลากรพยาบาล (RN & PN)';
    if (subEl) subEl.textContent = 'ศูนย์ควบคุมกลาง — ทะเบียนพยาบาล RN/PN ทั้งโรงพยาบาล • ปรับโควตาวันหยุดรายเดือนและสรุปชั่วโมงทำงาน';
    return;
  }

  if (state.activeTab === 'attendance') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-blue';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15.5 14"></polyline><path d="M16.5 19.5l2 2 4-4"></path></svg>`;
    }
    if (titleEl) titleEl.textContent = 'ตรวจสอบเวลาสแกนนิ้ว & คำนวณรายได้สุทธิจริง';
    if (subEl) subEl.textContent = 'นำเข้าไฟล์เครื่องสแกน (.xlsx / .csv) เชื่อมด้วย SAP ID • ตรวจมาสาย/ออกก่อน/ลืมสแกน • รับรองเวลาและคำนวณรายได้สุทธิตามเกณฑ์ Master';
    return;
  }

  if (state.activeTab === 'attendance-master') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-amber';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><circle cx="12" cy="11" r="3"></circle><polyline points="12 9.5 12 11 13.2 11.8"></polyline></svg>`;
    }
    if (titleEl) titleEl.textContent = 'Master เกณฑ์การลงเวลา & การหัก/ระงับค่าตอบแทน';
    if (subEl) subEl.textContent = 'Adjust Master Data (SSOT) — ตั้งค่าเวลาผ่อนผันสาย/ออกก่อน, สูตรหักค่าตอบแทน, การระงับค่าเวรกรณีลืมสแกน และโควตาอนุโลมรายเดือน';
    return;
  }

  if (state.activeTab === 'workforce') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-blue';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line><line x1="2" y1="20" x2="22" y2="20"></line></svg>`;
    }
    if (titleEl) titleEl.textContent = 'วางแผนอัตรากำลังพลเชิงยุทธศาสตร์ (โรงพยาบาลรัฐ)';
    if (subEl) subEl.textContent = 'วิเคราะห์ Actual vs Required FTE (Shift 12 ชม. & NHPPD ก.พ./สภาการพยาบาล) • จุดคุ้มทุน OT Break-Even • จำลองยุทธศาสตร์ 1–3 ปี & รายงานผู้บริหาร (.docx)';
    return;
  }

  if (state.activeTab === 'audits') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-purple';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><polyline points="9 12 11 14 15 10"></polyline></svg>`;
    }
    if (titleEl) titleEl.textContent = 'ประวัติการจัดการ (Audit Trail)';
    if (subEl) subEl.textContent = 'ศูนย์ควบคุมกลาง — ตรวจสอบประวัติการแก้ไขตารางเวร การอนุมัติคำขอ และการเปลี่ยนแปลงข้อมูลย้อนหลัง';
    return;
  }

  if (state.activeTab === 'units-master') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-blue';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"></path><path d="M5 21V7l8-4v18"></path><path d="M19 21V11l-6-4"></path><path d="M9 9v.01"></path><path d="M9 12v.01"></path><path d="M9 15v.01"></path><path d="M9 18v.01"></path></svg>`;
    }
    if (titleEl) titleEl.textContent = 'Master หอผู้ป่วย / แผนก';
    if (subEl) subEl.textContent = 'ข้อมูลหลัก (Master SSOT) — จัดการรายชื่อหอผู้ป่วย/แผนก ประเภทหน่วยงาน โซนพื้นที่ เกณฑ์อัตรากำลัง และสถานะใช้งาน';
    return;
  }

  if (state.activeTab === 'shift-master') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-blue';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"></line><line x1="4" y1="10" x2="4" y2="3"></line><line x1="12" y1="21" x2="12" y2="12"></line><line x1="12" y1="8" x2="12" y2="3"></line><line x1="20" y1="21" x2="20" y2="16"></line><line x1="20" y1="12" x2="20" y2="3"></line><line x1="1" y1="14" x2="7" y2="14"></line><line x1="9" y1="8" x2="15" y2="8"></line><line x1="17" y1="16" x2="23" y2="16"></line></svg>`;
    }
    if (titleEl) titleEl.textContent = 'รหัสเวร การลา & อัตราค่าตอบแทน';
    if (subEl) subEl.textContent = 'ข้อมูลหลัก (Master SSOT) — จัดการรหัสเวร ประเภทวันลา ลำดับสี และอัตราค่าตอบแทนกะ 12 ชม. แยก RN/PN';
    return;
  }

  if (state.activeTab === 'holidays') {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-rose';
      squircle.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`;
    }
    if (titleEl) titleEl.textContent = 'ปฏิทินวันหยุดราชการ / นักขัตฤกษ์ / กิจกรรม';
    if (subEl) subEl.textContent = 'ข้อมูลหลัก (Master SSOT) — ซิงก์วันหยุดไทย เพิ่มวันหยุดพิเศษ และเชื่อมคำนวณค่าเวรวันหยุดอัตโนมัติ';
    if (subnoteEl) {
      subnoteEl.textContent = 'ผู้ขึ้นเวร D หรือ N ตรงกับวันหยุดในรายการนี้จะถูกคำนวณด้วยเรตค่าเวรพิเศษ/OT อัตโนมัติ (โดยคงโควตากะปกติ)';
      subnoteEl.style.display = '';
    }
    return;
  }

  const activeUnit = state.units.find(u => u.unit_id === state.currentUnitId) || state.rosterData?.unit || state.units[0];
  if (!activeUnit) {
    if (squircle) {
      squircle.className = 'stage-unit-squircle pastel-blue';
      squircle.textContent = '🏥';
    }
    if (titleEl) titleEl.textContent = 'ยังไม่มีหอผู้ป่วย / แผนกในระบบ';
    if (subEl) subEl.textContent = 'ฐานข้อมูลเปล่าพร้อมใช้งาน — กรุณากด "+ สร้างหอผู้ป่วย" เพื่อเริ่มต้น';
    return;
  }
  const { pastelClass, emoji } = getUnitVisualMeta(activeUnit);
  if (squircle) {
    squircle.className = `stage-unit-squircle ${pastelClass}`;
    squircle.textContent = emoji;
  }
  if (titleEl) {
    titleEl.textContent = activeUnit.unit_name;
  }
  if (subEl) {
    const rosterPayload = state.rosterData;
    const staffTotal = (rosterPayload && rosterPayload.unit?.unit_id === activeUnit.unit_id)
      ? rosterPayload.staff.length
      : (state.unitStaffCounts[activeUnit.unit_id] ?? 0);
    const monthLbl = state.currentMonth ? formatThaiMonthLabel(state.currentMonth) : '';
    subEl.textContent = `${activeUnit.unit_code} • ${staffTotal} บุคลากรในแผนก${monthLbl ? ` • ประจำเดือน ${monthLbl}` : ''}`;
  }
}

const TAB_TO_DRAWER_GROUP = {
  dashboard: 'ops',
  swaps: 'ops',
  staff: 'ops',
  attendance: 'analytics',
  workforce: 'analytics',
  'units-master': 'master',
  'shift-master': 'master',
  'attendance-master': 'master',
  holidays: 'master',
  audits: 'master'
};

const UNIT_TYPE_GROUP_ORDER = ['ICU', 'ER', 'OR', 'WARD', 'OPD', 'OTHER'];
const UNIT_TYPE_GROUP_LABELS = {
  ICU: 'หอผู้ป่วยวิกฤต (ICU)',
  ER: 'ห้องฉุกเฉิน (ER)',
  OR: 'ห้องผ่าตัด (OR)',
  WARD: 'หอผู้ป่วยใน (WARD)',
  OPD: 'ผู้ป่วยนอก (OPD)',
  OTHER: 'หน่วยงานอื่นๆ'
};

function saveDrawerGroupState() {
  try { localStorage.setItem('snr_drawer_groups_v1', JSON.stringify(state.drawerGroupCollapsed || {})); } catch (storageErr) { /* ignore quota/private-mode storage error */ }
}

function saveUnitGroupState() {
  try { localStorage.setItem('snr_drawer_unit_groups_v1', JSON.stringify(state.unitGroupCollapsed || {})); } catch (storageErr) { /* ignore quota/private-mode storage error */ }
}

function applyDrawerNavGroupsState() {
  document.querySelectorAll('#units-drawer-card .drawer-nav-group[data-drawer-group]').forEach(grp => {
    const key = grp.dataset.drawerGroup;
    const isCollapsed = Boolean(state.drawerGroupCollapsed?.[key]);
    grp.classList.toggle('is-collapsed', isCollapsed);
    const btn = grp.querySelector('[data-drawer-group-toggle]');
    if (btn) btn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
  });
}

function ensureDrawerGroupExpandedForTab(tabName) {
  const grpKey = TAB_TO_DRAWER_GROUP[tabName];
  if (!grpKey) return;
  if (state.drawerGroupCollapsed && state.drawerGroupCollapsed[grpKey]) {
    state.drawerGroupCollapsed[grpKey] = false;
    saveDrawerGroupState();
    applyDrawerNavGroupsState();
  }
}

function switchMainTab(tabName) {
  if (!tabName) return;
  if (tabName === 'audits' && !window.SmartNurseUI?.isSuperAdminRole?.(state.currentUser)) {
    showToast('ประวัติการจัดการ (Audit Trail) ดูได้เฉพาะบัญชี SUPER_ADMIN เท่านั้น', 'error');
    return;
  }
  state.activeTab = tabName;
  ensureDrawerGroupExpandedForTab(tabName);
  if (tabName !== 'matrix' && document.body.classList.contains('roster-focus-fullscreen')) {
    setRosterFullscreenMode(false, { syncBrowser: true });
  }
  const isCommandTab = COMMAND_TABS.has(tabName);
  document.querySelectorAll('.tab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  document.querySelectorAll('#units-drawer-list .unit-drawer-item[data-unit-id]').forEach(item => {
    item.classList.toggle('active', !isCommandTab && item.dataset.unitId === state.currentUnitId);
  });
  updateStageUnitHeader();
  if (tabName === 'dashboard') {
    window.DashboardOverviewModule?.loadTab().catch(() => { });
  } else if (tabName === 'swaps') {
    populateSwapFormSelects();
    loadSwapsList().catch(() => { });
  } else if (tabName === 'staff') {
    populateStaffAndRuleForms();
  } else if (tabName === 'attendance') {
    renderCompensationFormulaGuides(false);
    window.AttendanceReconcileModule?.loadReconcileTab().catch(() => { });
  } else if (tabName === 'attendance-master') {
    loadHorizonPolicyCard().catch(() => { });
    renderAutoApprovePolicyCard();
    window.CrossWardPolicyUiModule?.load().catch(() => { });
    window.LoginAlertPolicyUiModule?.load().catch(() => { });
    window.AttendanceReconcileModule?.loadMasterTab().catch(() => { });
  } else if (tabName === 'workforce') {
    window.WorkforcePlannerModule?.loadTab().catch(() => { });
  } else if (tabName === 'units-master') {
    renderUnitMasterTable();
  } else if (tabName === 'shift-master') {
    populateStaffAndRuleForms();
    renderShiftMasterTable();
    renderMealGroupsTable();
    api('/api/meal-groups?includeInactive=true')
      .then(res => {
        if (Array.isArray(res?.data)) {
          state.mealGroups = res.data;
          renderMealGroupSelectors();
          renderMealGroupsTable();
        }
      })
      .catch(() => { });
  } else if (tabName === 'holidays') {
    const defaultDate = `${state.currentMonth || (state.todayDate || '').slice(0, 7)}-01`;
    const holDateEl = document.getElementById('hol-input-date');
    if (holDateEl && !holDateEl.value && /^\d{4}-\d{2}-01$/.test(defaultDate)) holDateEl.value = defaultDate;
    renderHolidaysModalTable();
  } else if (tabName === 'audits') {
    loadAuditLogs().catch(() => { });
  }
}

function renderUnitSelectors() {
  const sel = document.getElementById('select-unit');
  const swapFilterSel = document.getElementById('swap-filter-unit');
  const auditFilterSel = document.getElementById('audit-filter-unit');
  const drawerList = document.getElementById('units-drawer-list');
  const optsHtml = state.units.map(u => `<option value="${esc(u.unit_id)}">${esc(u.unit_name)}</option>`).join('');
  if (sel) {
    sel.innerHTML = optsHtml;
    sel.value = state.currentUnitId;
  }
  if (swapFilterSel) {
    const prevFilter = swapFilterSel.value;
    swapFilterSel.innerHTML = `<option value="">ทุกแผนก (รวมทั้งหมด)</option>` + optsHtml;
    swapFilterSel.value = (prevFilter && state.units.some(u => u.unit_id === prevFilter)) ? prevFilter : '';
  }
  if (auditFilterSel) {
    const prevAuditFilter = auditFilterSel.value;
    auditFilterSel.innerHTML = `<option value="">ทุกแผนก (รวมทั้งหมด)</option>` + optsHtml;
    auditFilterSel.value = (prevAuditFilter && state.units.some(u => u.unit_id === prevAuditFilter)) ? prevAuditFilter : '';
  }
  state.ruleSelectedUnitId = (state.ruleSelectedUnitId && state.units.some(u => u.unit_id === state.ruleSelectedUnitId))
    ? state.ruleSelectedUnitId
    : state.currentUnitId;
  if (drawerList) {
    const searchQuery = String(state.unitSearchQuery || '').trim().toLowerCase();
    const filteredUnits = (searchQuery
      ? state.units.filter(u =>
        String(u.unit_name || '').toLowerCase().includes(searchQuery) ||
        String(u.unit_code || '').toLowerCase().includes(searchQuery) ||
        String(u.unit_id || '').toLowerCase().includes(searchQuery)
      )
      : [...state.units]
    ).sort((a, b) => window.SmartNurseUI.compareUnitsByNameThenCode(a, b));

    if (filteredUnits.length === 0) {
      drawerList.innerHTML = `<div class="u-text-align-center-91a8 u-color-hex-94a3b8-5dcd u-font-size-12px-6cb2 u-padding-18px-8px-9b12">ไม่พบแผนกที่ค้นหา</div>`;
    } else {
      const isCommandMode = COMMAND_TABS.has(state.activeTab);
      const renderUnitItemBtn = (u) => {
        const isActive = !isCommandMode && u.unit_id === state.currentUnitId;
        const { pastelClass } = getUnitVisualMeta(u);
        const dotClass = pastelClass.replace('pastel-', 'dot-');
        const count = state.unitStaffCounts[u.unit_id] ?? '-';
        const codeLabel = String(u.unit_code || u.unit_id || '').trim();
        return `
          <button type="button" class="unit-drawer-item ${isActive ? 'active' : ''}" data-unit-id="${esc(u.unit_id)}" title="${esc(u.unit_name)} (${esc(codeLabel)})">
            <span class="unit-item-left">
              <span class="unit-color-dot ${dotClass}" aria-hidden="true"></span>
              <span class="unit-item-meta">
                <span class="unit-item-name">${esc(u.unit_name)}</span>
                <span class="unit-item-code">${esc(codeLabel)}</span>
              </span>
            </span>
            <span class="unit-item-count">${esc(count)}</span>
          </button>
        `;
      };

      const groupedMap = new Map();
      for (const u of filteredUnits) {
        const rawType = String(u.unit_type || '').trim().toUpperCase();
        const typeKey = UNIT_TYPE_GROUP_LABELS[rawType] ? rawType : 'OTHER';
        if (!groupedMap.has(typeKey)) groupedMap.set(typeKey, []);
        groupedMap.get(typeKey).push(u);
      }
      const groupKeys = [...groupedMap.keys()].sort((a, b) => {
        const indexA = UNIT_TYPE_GROUP_ORDER.indexOf(a);
        const indexB = UNIT_TYPE_GROUP_ORDER.indexOf(b);
        return (indexA === -1 ? 99 : indexA) - (indexB === -1 ? 99 : indexB);
      });

      if (groupKeys.length <= 1) {
        drawerList.innerHTML = filteredUnits.map(renderUnitItemBtn).join('');
      } else {
        drawerList.innerHTML = groupKeys.map(typeKey => {
          const items = groupedMap.get(typeKey) || [];
          const hasActiveUnit = !isCommandMode && items.some(u => u.unit_id === state.currentUnitId);
          const isCollapsed = !searchQuery && !hasActiveUnit && Boolean(state.unitGroupCollapsed?.[typeKey]);
          const label = UNIT_TYPE_GROUP_LABELS[typeKey] || typeKey;
          return `
            <div class="drawer-unit-group ${isCollapsed ? 'is-collapsed' : ''}" data-unit-group="${esc(typeKey)}">
              <button type="button" class="drawer-unit-group-head" data-unit-group-toggle="${esc(typeKey)}" aria-expanded="${isCollapsed ? 'false' : 'true'}" title="พับ/กางหมวด ${esc(label)}">
                <span class="drawer-unit-group-left">
                  <span class="drawer-cat-label">${esc(label)}</span>
                  <span class="drawer-unit-group-count">${items.length}</span>
                </span>
                <span class="drawer-cat-chevron" aria-hidden="true">▾</span>
              </button>
              <div class="drawer-unit-group-body">
                ${items.map(renderUnitItemBtn).join('')}
              </div>
            </div>
          `;
        }).join('');
      }
    }
  }
  updateStageUnitHeader();
}

async function refreshAllCurrentUnitViews() {
  if (!state.currentUnitId || state.units.length === 0) {
    renderEmptyUnitsGuide();
    return;
  }
  await loadMonthlyRoster();
  await Promise.all([
    loadDailyDutyBoard(),
    loadSwapsList(),
    loadAuditLogs()
  ]);
  populateStaffAndRuleForms();
}

function renderEmptyUnitsGuide() {
  updateStageUnitHeader();
  const topKpi = document.getElementById('top-kpi-strip');
  if (topKpi) {
    topKpi.innerHTML = `<span class="kpi-pill">ยังไม่มีข้อมูลหอผู้ป่วยในฐานข้อมูล (Clean Production Mode)</span>`;
  }
  const banner = document.getElementById('safety-summary-banner');
  setSafetyButtonVisual('ok', '0', 'ฐานข้อมูลพร้อมใช้งาน');
  if (banner) {
    banner.className = 'safety-banner ok no-print';
    banner.innerHTML = `
      <div class="safety-menu-header">
        <span class="safety-menu-icon" aria-hidden="true">
          <img src="/assets/check.png" alt="" width="22" height="22" />
        </span>
        <span class="safety-menu-title">
          <strong>ฐานข้อมูลเปล่าพร้อมใช้งาน (ไม่มีข้อมูลจำลอง)</strong>
          <small>กรุณาเพิ่มหอผู้ป่วย/แผนกแรก และเพิ่มรายชื่อพยาบาล RN / PN ของโรงพยาบาล</small>
        </span>
      </div>`;
  }
  const tbody = document.getElementById('roster-tbody');
  if (tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" class="u-padding-36px-20px-1345 u-text-align-center-91a8 u-background-hex-ffffff-60b3">
          <div class="u-font-size-15px-de00 u-font-weight-700-e3ec u-color-hex-0f172a-46ba u-margin-bottom-6px-4e42">เริ่มต้นตั้งค่าระบบจัดตารางเวรพยาบาล</div>
          <div class="u-font-size-13-5px-e785 u-color-hex-64748b-0640 u-margin-bottom-14px-2b58">ยังไม่มีข้อมูลแผนกและบุคลากรในฐานข้อมูล สามารถสร้างหอผู้ป่วยแรกได้ทันที</div>
          <button type="button" class="btn btn-success btn-float-green" onclick="openUnitMasterModal(null)">+ สร้างหอผู้ป่วย / แผนกแรก</button>
        </td>
      </tr>
    `;
  }
}

async function loadMonthlyRoster() {
  if (!state.currentUnitId || !state.currentMonth) return;
  const data = await api(`/api/roster?unitId=${encodeURIComponent(state.currentUnitId)}&month=${encodeURIComponent(state.currentMonth)}`);
  state.rosterData = data;
  if (data.maxAllowedMonth) {
    state.maxAllowedMonth = data.maxAllowedMonth;
    state.bookingOpenTime = data.bookingOpenTime || state.bookingOpenTime || '08:00';
    state.isWaitingFor0800OnDay1 = Boolean(data.isWaitingFor0800OnDay1);
    state.nextUnlockMonth = data.nextUnlockMonth || state.nextUnlockMonth || '';
    state.nextUnlockDate = data.nextUnlockDate || state.nextUnlockDate || '';
    state.nextUnlockAtThai = data.nextUnlockAtThai || state.nextUnlockAtThai || '';
    applyAdvanceHorizonBounds();
  }

  const uIdx = state.units.findIndex(u => u.unit_id === data.unit.unit_id);
  if (uIdx >= 0) state.units[uIdx] = data.unit;
  const auIdx = (state.allUnits || []).findIndex(u => u.unit_id === data.unit.unit_id);
  if (auIdx >= 0) state.allUnits[auIdx] = data.unit;
  if (!state.unitStaffCounts) state.unitStaffCounts = {};
  state.unitStaffCounts[data.unit.unit_id] = data.staff.length;
  syncShiftMasterState(data.shifts || state.shifts, data.allShifts || state.allShifts || data.shifts || state.shifts);
  if (data.compensationPolicy && typeof data.compensationPolicy === 'object') {
    state.compensationPolicy = { ...state.compensationPolicy, ...data.compensationPolicy };
  }
  renderUnitSelectors();
  renderUnitMasterTable();

  const printDayRange = formatShiftHoursRange('D', state.shifts, { separator: '-' });
  const printNightRange = formatShiftHoursRange('N', state.shifts, { separator: '-' });
  document.getElementById('print-roster-subtitle').textContent =
    `ตารางปฏิบัติงานบุคลากรทางการพยาบาล (RN & PN) — ${data.unit.unit_name} | ประจำเดือน ${formatThaiMonthLabel(state.currentMonth)} | เวร D (${printDayRange}) & เวร N (${printNightRange})`;

  renderTopKpis();
  renderSafetyBanner();
  renderRosterMatrix();
  renderStaffPayrollTable();
  populateSwapFormSelects();
}

window.adjustStaffOffQuota = async function (staffId, delta) {
  try {
    const res = await api('/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: state.currentUnitId,
        staff_id: staffId,
        month: state.currentMonth,
        delta: Number(delta)
      })
    });
    state.rosterData = res;
    renderTopKpis();
    renderSafetyBanner();
    renderRosterMatrix();
    renderStaffPayrollTable();
    renderRequesterInlineQuota();
    renderDateShiftQuotaBar();
    loadAuditLogs();
    const quotaRes = res.quotaResult;
    if (quotaRes) {
      showToast(`ปรับโควตาวันหยุด (${quotaRes.staff_id}): ${quotaRes.previous_quota} ➔ ${quotaRes.off_quota} วัน`, 'success');
    }
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

function fmtRange(minVal, maxVal) {
  const minCount = Number(minVal ?? 0);
  const maxCount = Number(maxVal ?? minCount);
  return minCount === maxCount ? `${minCount}` : `${minCount}-${maxCount}`;
}

window.adjustUnitShiftQuota = async function (targetCode, delta) {
  try {
    const res = await api('/api/quotas/shift-adjust', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: state.currentUnitId,
        month: state.currentMonth,
        target: targetCode,
        shift_code: targetCode,
        delta: Number(delta)
      })
    });
    state.rosterData = res;
    const uIdx = state.units.findIndex(u => u.unit_id === res.unit.unit_id);
    if (uIdx >= 0) state.units[uIdx] = res.unit;
    renderTopKpis();
    renderSafetyBanner();
    renderRosterMatrix();
    renderStaffPayrollTable();
    populateStaffAndRuleForms();
    renderRequesterInlineQuota();
    renderDateShiftQuotaBar();
    loadAuditLogs();
    const shiftQuotaRes = res.shiftQuotaResult;
    if (shiftQuotaRes) {
      showToast(`ปรับโควตากะ [${shiftQuotaRes.target || shiftQuotaRes.shift_code}] มาตรฐานแผนก: ${shiftQuotaRes.previous_quota} ➔ ${shiftQuotaRes.shift_quota} คน`, 'success');
    }
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

window.syncUnitOffQuotaFromShifts = async function (overrideUnitId = null) {
  const targetUnitId = overrideUnitId || state.currentUnitId;
  try {
    const res = await api('/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: targetUnitId,
        month: state.currentMonth,
        sync_from_shift_quota: true
      })
    });
    if (targetUnitId === state.currentUnitId) {
      state.rosterData = res;
      renderTopKpis();
      renderSafetyBanner();
      renderRosterMatrix();
      renderStaffPayrollTable();
      renderRequesterInlineQuota();
      renderDateShiftQuotaBar();
    } else {
      await refreshAllCurrentUnitViews();
    }
    loadAuditLogs();
    showToast(`ซิงก์โควตาหยุดแยกสายสำเร็จ (RN คนละ ${res.syncedRnQuota ?? res.syncedQuota} วัน | PN คนละ ${res.syncedPnQuota ?? res.syncedQuota} วัน)`, 'success');
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

window.openDailyQuotaModal = function (workDate) {
  state.editingDailyQuotaDate = workDate;
  renderDailyQuotaModalContent();
  document.getElementById('modal-daily-quota').style.display = 'flex';
};

function renderDailyQuotaModalContent() {
  const rosterPayload = state.rosterData;
  const workDate = state.editingDailyQuotaDate;
  const bodyEl = document.getElementById('modal-daily-quota-body');
  if (!rosterPayload || !workDate || !bodyEl) return;

  document.getElementById('modal-daily-quota-title').textContent = `⚙️ ปรับโควตากะ RN / PN & โควตาหยุด • วันที่ ${formatDMY(workDate)}`;
  const dayHeatmap = rosterPayload.evaluation.dailyHeatmap[workDate];
  if (!dayHeatmap) {
    bodyEl.innerHTML = `<div class="u-color-hex-64748b-0640">กรุณาเลือกวันที่ภายในเดือน ${esc(formatMonthMMYYYY(state.currentMonth))}</div>`;
    return;
  }

  const dailyQuota = dayHeatmap.dailyQuotaMeta;
  const modalDayRange = formatShiftHoursRange('D', state.shifts, { separator: '-' });
  const modalNightRange = formatShiftHoursRange('N', state.shifts, { separator: '-' });
  bodyEl.innerHTML = `
    <div class="u-background-hex-f0f9ff-bab2 u-border-1px-solid-bae6fd-776f u-border-radius-8px-28a5 u-padding-10px-12px-2285 u-font-size-12px-6cb2">
      <div><strong>บุคลากรในแผนก:</strong> รวม ${dailyQuota.totalActiveStaff} คน (👩‍⚕️ RN ${dailyQuota.totalActiveRn} คน | 🧑‍⚕️ PN ${dailyQuota.totalActivePn} คน)</div>
      <div class="u-color-hex-0369a1-15cd u-margin-top-3px-c00d">
        • <strong>RN:</strong> ใช้ขึ้นเวร ${dailyQuota.requiredRnWorkTotal}–${dailyQuota.targetMaxRnWork} คน/วัน ➔ <strong>RN หยุดได้สูงสุด ${dailyQuota.maxRnOffToday} คน</strong> (หยุดปกติ ${dailyQuota.normalRnOffToday} คน)<br/>
        • <strong>PN:</strong> ใช้ขึ้นเวร ${dailyQuota.requiredPnWorkTotal} คน/วัน ➔ <strong>PN หยุดได้สูงสุด ${dailyQuota.maxPnOffToday} คน</strong>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div class="u-font-weight-700-e3ec">${DAY_ICON_SVG}RN Day (${esc(modalDayRange)}) • โควตา ${esc(dailyQuota.rnDayLabel)} คน</div>
        <div class="u-font-size-11-5px-1ca9 u-color-hex-64748b-0640">จัดแล้ว: <strong>${dayHeatmap.D.regularRn}</strong> คนปกติ (ปรับขั้นต่ำ Min / เพดาน Max)</div>
      </div>
      <div class="u-gap-6px-f0ab u-align-items-center-7c61" style="display:flex;">
        <div class="quota-stepper" title="ปรับขั้นต่ำ Min ของ RN Day">
          <small class="u-font-size-10px-0d5b u-color-hex-64748b-0640">Min</small>
          <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('RN_D_MIN', -1)">-</button>
          <strong>${dailyQuota.effectiveMinRnD}</strong>
          <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('RN_D_MIN', 1)">+</button>
        </div>
        <div class="quota-stepper" title="ปรับเพดานสูงสุด Max ของ RN Day">
          <small class="u-font-size-10px-0d5b u-color-hex-64748b-0640">Max</small>
          <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('RN_D_MAX', -1)">-</button>
          <strong>${dailyQuota.effectiveMaxRnD}</strong>
          <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('RN_D_MAX', 1)">+</button>
        </div>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div class="u-font-weight-700-e3ec">${DAY_ICON_SVG}PN Day (${esc(modalDayRange)}) • โควตา ${esc(dailyQuota.pnDayLabel)} คน</div>
        <div class="u-font-size-11-5px-1ca9 u-color-hex-64748b-0640">จัดแล้ว: <strong>${dayHeatmap.D.regularPn}</strong> คนปกติ</div>
      </div>
      <div class="quota-stepper">
        <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('PN_D', -1)">-</button>
        <strong class="u-min-width-28px-367b u-text-align-center-91a8">${dailyQuota.effectiveMaxPnD}</strong>
        <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('PN_D', 1)">+</button>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div class="u-font-weight-700-e3ec">${NIGHT_ICON_SVG}RN Night (${esc(modalNightRange)}) • โควตา ${esc(dailyQuota.rnNightLabel)} คน</div>
        <div class="u-font-size-11-5px-1ca9 u-color-hex-64748b-0640">จัดแล้ว: <strong>${dayHeatmap.N.regularRn}</strong> คนปกติ</div>
      </div>
      <div class="quota-stepper">
        <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('RN_N', -1)">-</button>
        <strong class="u-min-width-28px-367b u-text-align-center-91a8">${dailyQuota.effectiveMaxRnN}</strong>
        <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('RN_N', 1)">+</button>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div class="u-font-weight-700-e3ec">${NIGHT_ICON_SVG}PN Night (${esc(modalNightRange)}) • โควตา ${esc(dailyQuota.pnNightLabel)} คน</div>
        <div class="u-font-size-11-5px-1ca9 u-color-hex-64748b-0640">จัดแล้ว: <strong>${dayHeatmap.N.regularPn}</strong> คนปกติ</div>
      </div>
      <div class="quota-stepper">
        <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('PN_N', -1)">-</button>
        <strong class="u-min-width-28px-367b u-text-align-center-91a8">${dailyQuota.effectiveMaxPnN}</strong>
        <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('PN_N', 1)">+</button>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div class="u-font-weight-700-e3ec">${VAC_V_ICON_SVG}โควตาคนหยุดสูงสุดวันนี้ (แยก RN / PN)</div>
        <div class="u-font-size-11-5px-1ca9 u-color-hex-64748b-0640">หยุดแล้ว: RN ${dayHeatmap.OFF.rn}/${dailyQuota.maxRnOffToday} คน • PN ${dayHeatmap.OFF.pn}/${dailyQuota.maxPnOffToday} คน</div>
      </div>
      <div class="u-gap-6px-f0ab" style="display:flex;">
        <div class="quota-stepper" title="ปรับเพดานหยุด RN วันนี้">
          <small class="u-font-size-10px-0d5b u-color-hex-1d4ed8-a372">RN</small>
          <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('RN_OFF', -1)">-</button>
          <strong>${dailyQuota.maxRnOffToday}</strong>
          <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('RN_OFF', 1)">+</button>
        </div>
        <div class="quota-stepper" title="ปรับเพดานหยุด PN วันนี้">
          <small class="u-font-size-10px-0d5b u-color-hex-047857-9740">PN</small>
          <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('PN_OFF', -1)">-</button>
          <strong>${dailyQuota.maxPnOffToday}</strong>
          <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('PN_OFF', 1)">+</button>
        </div>
      </div>
    </div>

    <div class="modal-footer">
      ${dailyQuota.hasAnyOverride ? `<button type="button" class="btn btn-danger-outline btn-sm" onclick="window.resetDailyQuotaOverride()">🔄 รีเซ็ตกลับค่ามาตรฐานแผนก</button>` : ''}
      <button type="button" class="btn btn-primary btn-sm" onclick="document.getElementById('modal-daily-quota').style.display='none'">เสร็จสิ้น</button>
    </div>
  `;
}

window.adjustDailyQuotaField = async function (target, delta, specificDate = null) {
  const workDate = specificDate || state.editingDailyQuotaDate;
  if (!workDate) return;
  try {
    const res = await api('/api/quotas/shift-adjust', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: state.currentUnitId,
        month: state.currentMonth,
        work_date: workDate,
        target,
        delta: Number(delta)
      })
    });
    state.rosterData = res;
    renderTopKpis();
    renderSafetyBanner();
    renderRosterMatrix();
    renderStaffPayrollTable();
    renderDateShiftQuotaBar();
    if (document.getElementById('modal-daily-quota').style.display !== 'none') {
      renderDailyQuotaModalContent();
    }
    loadAuditLogs();
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

window.resetDailyQuotaOverride = async function () {
  const workDate = state.editingDailyQuotaDate;
  if (!workDate) return;
  try {
    const res = await api('/api/quotas/shift-adjust', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: state.currentUnitId,
        month: state.currentMonth,
        work_date: workDate,
        reset_override: true
      })
    });
    state.rosterData = res;
    renderTopKpis();
    renderSafetyBanner();
    renderRosterMatrix();
    renderStaffPayrollTable();
    renderDateShiftQuotaBar();
    renderDailyQuotaModalContent();
    loadAuditLogs();
    showToast(`รีเซ็ตโควตาวันที่ ${workDate} กลับเป็นค่ามาตรฐานแผนกเรียบร้อย`, 'success');
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

function renderTopKpis() {
  const strip = document.getElementById('top-kpi-strip');
  const rosterPayload = state.rosterData;
  if (!strip || !rosterPayload) return;

  const rnCount = rosterPayload.staff.filter(s => s.staff_type === 'RN').length;
  const pnCount = rosterPayload.staff.filter(s => s.staff_type === 'PN').length;

  strip.innerHTML = `
    <span class="kpi-pill rn">RN: ${rnCount} คน</span>
    <span class="kpi-pill pn">PN: ${pnCount} คน</span>
  `;
}

const BRUSH_DISPLAY_LABELS = {
  D: 'เวร D',
  N: 'เวร N',
  OFF: 'OFF',
  V: 'V',
  SICK: 'SICK',
  TRN: 'TRN',
  CLEAR: 'ล้างช่อง',
  TOGGLE_INCHARGE: `ตั้ง${DUTY_ROLE_LABELS.IN_CHARGE}`,
  TOGGLE_OT: 'สลับเวร OT',
  INSPECT: 'งานเฉพาะกิจ'
};

const BUILTIN_SHIFT_CHIP_CODES = new Set(['D', 'N', 'OFF', 'V', 'SICK', 'TRN']);

const DEFAULT_SHIFT_BADGE_COLORS = POLICY_DEFAULTS.DEFAULT_SHIFT_BADGE_COLORS;

function getShiftPillVisual(shiftCode, overrideColor = '') {
  const code = String(shiftCode || '').toUpperCase();
  const validOverride = /^#[0-9a-fA-F]{6}$/.test(String(overrideColor || '').trim())
    ? String(overrideColor).trim()
    : '';
  const masterColor = state.shiftMap?.[code]?.badge_color || '';
  const bgColor = validOverride || masterColor || DEFAULT_SHIFT_BADGE_COLORS[code] || '#0d9488';
  return {
    bg: bgColor,
    fg: getContrastTextColor(bgColor)
  };
}

function isOffOrLeaveShiftCode(code) {
  const upper = String(code || '').toUpperCase();
  if (!upper) return false;
  const def = state.shiftMap?.[upper];
  if (def) return def.shift_category === 'OFF' || def.shift_category === 'LEAVE';
  return ['OFF', 'V', 'SICK', 'TRN'].includes(upper);
}

function getContrastTextColor(hex) {
  const clean = String(hex || '').replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#ffffff';
  const redVal = parseInt(clean.slice(0, 2), 16);
  const greenVal = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const yiq = (redVal * 299 + greenVal * 587 + b * 114) / 1000;
  return yiq >= 150 ? '#0f172a' : '#ffffff';
}

// ==================== SHIFT & UNIT MASTER DELEGATORS (units-shifts-master-ui.js) ====================
function syncShiftMasterState(activeShifts, allShifts) {
  window.UnitsShiftsMasterUiModule?.syncShiftMasterState(activeShifts, allShifts);
}

function renderDynamicShiftUi() {
  window.UnitsShiftsMasterUiModule?.renderDynamicShiftUi();
}

function renderShiftMasterTable() {
  window.UnitsShiftsMasterUiModule?.renderShiftMasterTable();
}

function openShiftMasterModal(shiftObj = null) {
  window.UnitsShiftsMasterUiModule?.openShiftMasterModal(shiftObj);
}

function syncUnitsMasterState(activeUnits, allUnits) {
  window.UnitsShiftsMasterUiModule?.syncUnitsMasterState(activeUnits, allUnits);
}

function renderUnitMasterTable() {
  window.UnitsShiftsMasterUiModule?.renderUnitMasterTable();
}

function openUnitMasterModal(unitObj = null) {
  window.UnitsShiftsMasterUiModule?.openUnitMasterModal(unitObj);
}

function clearAlertFocusHighlights() {
  if (state._focusHighlightTimer) {
    clearTimeout(state._focusHighlightTimer);
    state._focusHighlightTimer = null;
  }
  document.querySelectorAll(
    '.alert-focus-target, .alert-focus-col, .alert-focus-candidate, .alert-focus-row'
  ).forEach(el => {
    el.classList.remove('alert-focus-target', 'alert-focus-col', 'alert-focus-candidate', 'alert-focus-row');
  });
}

function getRecommendedBrushForViolation(v) {
  if (!v || !v.code) return null;
  if (v.code === 'MISSING_IN_CHARGE') return 'TOGGLE_INCHARGE';
  if (
    ['ZERO_RN_SHIFT', 'MIN_RN_SHORTAGE', 'MIN_PN_SHORTAGE', 'SHIFT_TOTAL_QUOTA_SHORTAGE'].includes(v.code) &&
    (v.shift_code === 'D' || v.shift_code === 'N')
  ) {
    return v.shift_code;
  }
  if (['MAX_RN_EXCEEDED', 'MAX_PN_EXCEEDED', 'SHIFT_TOTAL_QUOTA_EXCEEDED'].includes(v.code)) {
    return 'OFF';
  }
  if (
    ['N_TO_D_24H_CLASH', 'NXD_PATTERN_FORBIDDEN', 'CONSECUTIVE_D_EXCEEDED', 'CONSECUTIVE_N_EXCEEDED', 'FATIGUE_STREAK_EXCEEDED', 'FATIGUE_MAX_CONSECUTIVE'].includes(v.code)
  ) {
    return 'OFF';
  }
  if (['DAILY_OFF_QUOTA_EXCEEDED', 'MAX_CONSECUTIVE_OFF_EXCEEDED', 'OFF_QUOTA_EXCEEDED'].includes(v.code)) {
    return 'D';
  }
  if (v.code === 'UNIT_SHIFT_QUOTA_NEEDS_OT') return 'TOGGLE_OT';
  return null;
}

window.focusViolation = function (idx) {
  const rosterPayload = state.rosterData;
  const violationRec = rosterPayload?.evaluation?.violations?.[idx];
  if (!rosterPayload || !violationRec) return;

  // ปิดเมนู dropdown แจ้งเตือนก่อนเลื่อนไปไฮไลต์จุดที่เกิดปัญหา
  const safetyWrap = document.getElementById('safety-dropdown-wrap');
  const safetyMenuBtn = document.getElementById('btn-safety-menu');
  if (safetyWrap) safetyWrap.classList.remove('open');
  if (safetyMenuBtn) safetyMenuBtn.setAttribute('aria-expanded', 'false');

  // 1. สลับมาที่แท็บ 1 (ตารางเวรรายเดือน) เสมอ
  switchMainTab('matrix');

  // 2. คำแนะนำการแก้ไขตามประเภทการแจ้งเตือน
  const recommendedBrush = getRecommendedBrushForViolation(violationRec);

  // 3. ล้างไฮไลต์เก่าและค้นหาตำแหน่งเป้าหมายในตาราง
  clearAlertFocusHighlights();

  const wrap = document.querySelector('.matrix-scroll-wrap');
  const stickyColEl = document.querySelector('#roster-thead .sticky-col-staff');
  const stickyWidth = stickyColEl ? stickyColEl.offsetWidth : 295;

  const headerThEl = violationRec.work_date
    ? document.querySelector(`#roster-thead th[data-th-date="${violationRec.work_date}"]`)
    : null;

  let verticalScrollEl = null;

  if (headerThEl) {
    document.querySelectorAll(`#roster-matrix-table th[data-th-date="${violationRec.work_date}"]`).forEach(h => {
      h.classList.add('alert-focus-target');
    });

    const specificCell = violationRec.staff_id
      ? document.querySelector(`#roster-tbody td.r-cell[data-staff="${violationRec.staff_id}"][data-date="${violationRec.work_date}"]`)
      : null;

    if (specificCell) {
      specificCell.classList.add('alert-focus-target');
      const staffRow = document.querySelector(`#roster-tbody tr[data-row-staff="${violationRec.staff_id}"]`);
      if (staffRow) staffRow.classList.add('alert-focus-row');
      verticalScrollEl = specificCell;
    } else {
      // แจ้งเตือนระดับวันที่ / กะ (เช่น MISSING_IN_CHARGE, โควตากะขาด/เกิน, หยุดเกินเพดานรายวัน)
      const hmShift = (violationRec.shift_code === 'D' || violationRec.shift_code === 'N') ? violationRec.shift_code : 'OFF';
      const hmCell = document.querySelector(
        `#roster-tfoot td.hm-cell[data-hm-date="${violationRec.work_date}"][data-hm-shift="${hmShift}"]`
      );
      if (hmCell) hmCell.classList.add('alert-focus-target');

      document.querySelectorAll(`#roster-tbody td.r-cell[data-date="${violationRec.work_date}"]`).forEach(td => {
        td.classList.add('alert-focus-col');
      });

      if (violationRec.code === 'MISSING_IN_CHARGE' && (violationRec.shift_code === 'D' || violationRec.shift_code === 'N')) {
        const cellMap = rosterPayload.evaluation?.cellMap || {};
        const candidateRns = (rosterPayload.staff || []).filter(
          st => st.staff_type === 'RN' && cellMap[st.staff_id]?.[violationRec.work_date]?.shift_code === violationRec.shift_code
        );
        candidateRns.forEach((st, cIdx) => {
          const cellTdEl = document.querySelector(
            `#roster-tbody td.r-cell[data-staff="${st.staff_id}"][data-date="${violationRec.work_date}"]`
          );
          if (cellTdEl) {
            cellTdEl.classList.add('alert-focus-candidate');
            if (cIdx === 0) verticalScrollEl = cellTdEl;
          }
        });
      } else if (violationRec.shift_code === 'D' || violationRec.shift_code === 'N') {
        const cellMap = rosterPayload.evaluation?.cellMap || {};
        const roleFilter = (violationRec.code === 'ZERO_RN_SHIFT' || violationRec.code === 'MIN_RN_SHORTAGE' || violationRec.code === 'MAX_RN_EXCEEDED')
          ? 'RN'
          : ((violationRec.code === 'MIN_PN_SHORTAGE' || violationRec.code === 'MAX_PN_EXCEEDED') ? 'PN' : null);
        (rosterPayload.staff || []).forEach(st => {
          if (roleFilter && st.staff_type !== roleFilter) return;
          const shiftCodeVal = cellMap[st.staff_id]?.[violationRec.work_date]?.shift_code || '';
          if (shiftCodeVal === violationRec.shift_code) {
            const cellTdEl = document.querySelector(
              `#roster-tbody td.r-cell[data-staff="${st.staff_id}"][data-date="${violationRec.work_date}"]`
            );
            if (cellTdEl) {
              cellTdEl.classList.add('alert-focus-candidate');
              if (!verticalScrollEl) verticalScrollEl = cellTdEl;
            }
          }
        });
      }

      if (!verticalScrollEl) verticalScrollEl = headerThEl;
    }

    if (wrap) {
      const visibleCalendarWidth = Math.max(120, wrap.clientWidth - stickyWidth);
      const targetLeft = Math.max(
        0,
        headerThEl.offsetLeft - stickyWidth - (visibleCalendarWidth / 2) + (headerThEl.offsetWidth / 2)
      );
      wrap.scrollTo({ left: targetLeft, behavior: 'smooth' });
    }
  } else if (violationRec.staff_id) {
    const staffRow = document.querySelector(`#roster-tbody tr[data-row-staff="${violationRec.staff_id}"]`);
    const quotaTd = document.querySelector(`#roster-tbody td[data-quota-staff="${violationRec.staff_id}"]`);
    if (staffRow) {
      staffRow.classList.add('alert-focus-row');
      verticalScrollEl = staffRow;
    }
    if (quotaTd) {
      quotaTd.classList.add('alert-focus-target');
      if (wrap && violationRec.code === 'OFF_QUOTA_EXCEEDED') {
        wrap.scrollTo({ left: wrap.scrollWidth, behavior: 'smooth' });
      }
    }
  }

  if (verticalScrollEl) {
    const rect = verticalScrollEl.getBoundingClientRect();
    const outOfVerticalView = rect.top < 110 || rect.bottom > (window.innerHeight - 40);
    if (outOfVerticalView) {
      verticalScrollEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
  }

  state._focusHighlightTimer = setTimeout(() => {
    clearAlertFocusHighlights();
  }, 4200);

  const brushLabel = recommendedBrush ? BRUSH_DISPLAY_LABELS[recommendedBrush] : null;
  if (violationRec.code === 'MISSING_IN_CHARGE') {
    showToast(
      `🎯 โฟกัสวันที่ ${violationRec.work_date} เวร ${violationRec.shift_code} — ดับเบิลคลิกช่อง RN ที่ไฮไลต์ แล้วเลือก "${brushLabel}" ได้ทันที`,
      'success'
    );
  } else if (brushLabel) {
    showToast(
      `🎯 โฟกัสจุดแจ้งเตือน${violationRec.work_date ? ` วันที่ ${violationRec.work_date}` : ''} — ดับเบิลคลิกที่ช่องเพื่อปรับเป็น "${brushLabel}"`,
      'info'
    );
  }
};

function setSafetyButtonVisual(status, countText, titleText) {
  const safetyBtn = document.getElementById('btn-safety-menu');
  const safetyCount = document.getElementById('safety-btn-count');
  const safetyIcon = document.getElementById('safety-btn-icon');
  const isOk = status === 'ok';
  if (safetyCount) safetyCount.textContent = String(countText);
  if (safetyIcon) {
    safetyIcon.src = isOk ? '/assets/check.png' : '/assets/warning.png';
    safetyIcon.alt = isOk ? 'ผ่านเกณฑ์ความปลอดภัย' : 'แจ้งเตือนความปลอดภัย';
  }
  if (safetyBtn) {
    safetyBtn.classList.remove('has-ok', 'has-crit', 'has-warn');
    safetyBtn.classList.add(status === 'crit' ? 'has-crit' : (status === 'warn' ? 'has-warn' : 'has-ok'));
    if (titleText) safetyBtn.title = titleText;
  }
}

function renderSafetyBanner() {
  const el = document.getElementById('safety-summary-banner');
  const rosterPayload = state.rosterData;
  if (!el || !rosterPayload) return;

  if (rosterPayload.isBeyondAdvanceLimit) {
    setSafetyButtonVisual('crit', '!', 'เกินขอบเขตเวลาจองเวรล่วงหน้า 2 เดือน');
    el.className = 'safety-banner crit no-print';
    el.innerHTML = `
      <div class="safety-menu-header">
        <span class="safety-menu-icon" aria-hidden="true">
          <img src="/assets/warning.png" alt="" width="22" height="22" />
        </span>
        <span class="safety-menu-title">
          <strong>${esc(formatDisplayTextDates(rosterPayload.advanceLimitMessage))}</strong>
          <small>เปิดดูได้เท่านั้น ไม่สามารถจองหรือจัดเวรล่วงหน้าเกิน 2 เดือนได้</small>
        </span>
      </div>`;
    return;
  }

  const { violations, summary } = rosterPayload.evaluation;
  const totalIssues = (summary?.criticalCount || 0) + (summary?.warningCount || 0);
  if (violations.length === 0) {
    setSafetyButtonVisual('ok', '0', 'ตารางเวรผ่านเกณฑ์ความปลอดภัยครบทุกข้อ');
    el.className = 'safety-banner ok no-print';
    el.innerHTML = `
      <div class="safety-menu-header">
        <span class="safety-menu-icon" aria-hidden="true">
          <img src="/assets/check.png" alt="" width="22" height="22" />
        </span>
        <span class="safety-menu-title">
          <strong>ตารางเวรผ่านเกณฑ์ความปลอดภัยครบทุกข้อ</strong>
          <small>รองรับ DN, DDN, DDDNN, DNN, DNNN, D_N, D_NN, NNN, N_D (ระบบจัดได้) • ไม่มี ND ชน 24 ชม. • ไม่เกิน D/N 3 วันติด • ไม่มี 6 เวรติด (DDDNNN) • หยุดไม่เกิน ${rosterPayload.unit.max_consecutive_off_days || 9} วัน</small>
        </span>
      </div>`;
    return;
  }

  setSafetyButtonVisual(
    summary.criticalCount > 0 ? 'crit' : 'warn',
    totalIssues,
    `ตรวจสอบข้อสังเกตและข้อผิดพลาดความปลอดภัย (วิกฤต ${summary.criticalCount} จุด | แจ้งเตือน ${summary.warningCount} จุด)`
  );

  el.className = `safety-banner ${summary.criticalCount > 0 ? 'crit' : 'warn'} no-print`;
  const allItemsHtml = violations.map((v, idx) => {
    const recBrush = getRecommendedBrushForViolation(v);
    const tipText = recBrush
      ? `คลิกเพื่อเลื่อนไปไฮไลต์จุดนี้ (แนะนำปรับเป็น "${BRUSH_DISPLAY_LABELS[recBrush]}")`
      : 'คลิกเพื่อเลื่อนไปไฮไลต์จุดที่แจ้งเตือนในตาราง';
    return `<li class="violation-item" role="menuitem" onclick="window.focusViolation(${idx})" title="${esc(tipText)}">
      <span><strong>[${v.severity === 'CRITICAL' ? 'วิกฤต' : 'แจ้งเตือน'}]</strong> ${esc(formatDisplayTextDates(v.message))}</span>
      <span class="violation-jump-chip">ไปที่จุดนี้<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg></span>
    </li>`;
  }).join('');

  el.innerHTML = `
    <div class="safety-menu-header">
      <span class="safety-menu-icon" aria-hidden="true">
        <img src="/assets/warning.png" alt="" width="22" height="22" />
      </span>
      <span class="safety-menu-title">
        <strong>${summary.criticalCount > 0 ? 'พบข้อผิดพลาดด้านความปลอดภัยที่ต้องแก้ไขก่อนประกาศใช้ตาราง' : 'ข้อสังเกตด้านอัตรากำลังและโควตาวันหยุด'}</strong>
        <small>วิกฤต ${summary.criticalCount} จุด • แจ้งเตือน ${summary.warningCount} จุด (คลิกรายการเพื่อกระโดดไปจุดนั้น)</small>
      </span>
    </div>
    <ul class="violation-list" id="safety-violation-list">${allItemsHtml}</ul>
  `;
}

function renderRosterMatrix() {
  return window.RosterMatrixRendererModule?.renderRosterMatrix();
}

function toggleRowGreenHighlight(staffId, filterType, dateStr = '') {
  if (!staffId || !filterType) return;
  const cur = state.rowHighlight;
  const isSame = cur && cur.staffId === staffId && cur.filter === filterType && (filterType !== 'CELL' || cur.dateStr === dateStr);
  if (isSame) {
    state.rowHighlight = null;
  } else {
    state.rowHighlight = { staffId, filter: filterType, dateStr };
  }
  applyRowGreenHighlight();
}

function applyRowGreenHighlight() {
  document.querySelectorAll('#roster-tbody .row-green-hl').forEach(el => el.classList.remove('row-green-hl'));
  document.querySelectorAll('#roster-tbody .cell-green-match').forEach(el => el.classList.remove('cell-green-match'));
  document.querySelectorAll('#roster-tbody .sum-green-active').forEach(el => el.classList.remove('sum-green-active'));

  const rowHighlight2 = state.rowHighlight;
  if (!rowHighlight2 || !rowHighlight2.staffId) return;

  const rowEl = document.querySelector(`#roster-tbody tr[data-row-staff="${rowHighlight2.staffId}"]`);
  if (!rowEl) return;

  rowEl.classList.add('row-green-hl');

  const activeSumCell = rowEl.querySelector(`td.sum-filter-cell[data-sum-filter="${rowHighlight2.filter}"]`);
  if (activeSumCell) {
    activeSumCell.classList.add('sum-green-active');
  }

  rowEl.querySelectorAll('td.r-cell').forEach(td => {
    const code = td.dataset.shift || '';
    const isOt = td.dataset.ot === '1';
    let isMatch = false;
    if (rowHighlight2.filter === 'CELL') isMatch = Boolean(rowHighlight2.dateStr && td.dataset.date === rowHighlight2.dateStr);
    else if (rowHighlight2.filter === 'D') isMatch = code === 'D';
    else if (rowHighlight2.filter === 'N') isMatch = code === 'N';
    else if (rowHighlight2.filter === 'OT') isMatch = isOt && (code === 'D' || code === 'N');
    else if (rowHighlight2.filter === 'OFF') isMatch = isOffOrLeaveShiftCode(code);
    else if (rowHighlight2.filter === 'HOURS') isMatch = code === 'D' || code === 'N';

    if (isMatch) {
      td.classList.add('cell-green-match');
    }
  });
}

function toggleColGreenHighlight(dateStr) {
  if (!dateStr) return;
  if (state.colHighlightDate === dateStr) {
    state.colHighlightDate = null;
  } else {
    state.colHighlightDate = dateStr;
  }
  applyColGreenHighlight();
}

function applyColGreenHighlight() {
  document.querySelectorAll('#roster-matrix-table .col-green-hl').forEach(el => el.classList.remove('col-green-hl'));
  const targetDate = state.colHighlightDate;
  if (!targetDate) return;

  document.querySelectorAll(`#roster-matrix-table th.day-th[data-th-date="${targetDate}"]`).forEach(el => {
    el.classList.add('col-green-hl');
  });
  document.querySelectorAll(`#roster-tbody td.r-cell[data-date="${targetDate}"]`).forEach(el => {
    el.classList.add('col-green-hl');
  });
  document.querySelectorAll(`#roster-tfoot td.hm-cell[data-hm-date="${targetDate}"]`).forEach(el => {
    el.classList.add('col-green-hl');
  });
}

let emptyBrushHintTimer = null;
const cellCtxState = {
  staffId: '',
  dateStr: '',
  targetEl: null
};

function clearEmptyBrushHintTimer() {
  if (emptyBrushHintTimer) {
    clearTimeout(emptyBrushHintTimer);
    emptyBrushHintTimer = null;
  }
}

function hideCellHoverTooltip() {
  window.RosterPopoversModule?.hideCellHoverTooltip();
}

function showCellHoverTooltip(tdEl) {
  window.RosterPopoversModule?.showCellHoverTooltip(tdEl);
}

function closeCellContextMenu() {
  hideCellHoverTooltip();
  const menuEl = document.getElementById('cell-context-menu');
  if (menuEl) {
    menuEl.style.display = 'none';
    menuEl.innerHTML = '';
  }
  if (cellCtxState.targetEl) {
    cellCtxState.targetEl.classList.remove('ctx-target');
    cellCtxState.targetEl = null;
  }
  cellCtxState.staffId = '';
  cellCtxState.dateStr = '';
}

function buildShiftCtxChipHtml(shiftObj) {
  const code = String(shiftObj?.shift_code || '').toUpperCase();
  const label = shiftObj?.short_label || code;
  const isBuiltin = BUILTIN_SHIFT_CHIP_CODES.has(code);
  const cls = isBuiltin ? `s-${esc(code)}` : 's-custom';
  const pillVisual = getShiftPillVisual(code, shiftObj?.badge_color || '');
  const styleAttr = ` style="--chip-bg:${esc(pillVisual.bg)}; --chip-color:${esc(pillVisual.fg)};"`;
  return `<span class="cell-ctx-chip ${cls}"${styleAttr}>${esc(label)}</span>`;
}

function getContextMenuShiftList() {
  if (Array.isArray(state.shifts) && state.shifts.length > 0) {
    return state.shifts;
  }
  return [
    { shift_code: 'D', short_label: 'D', shift_name_th: 'เวรกลางวัน', shift_category: 'WORK', start_time: '07:00', end_time: '19:00', badge_color: '#0284c7' },
    { shift_code: 'N', short_label: 'N', shift_name_th: 'เวรกลางคืน', shift_category: 'WORK', start_time: '19:00', end_time: '07:00', badge_color: '#4338ca' },
    { shift_code: 'OFF', short_label: 'OFF', shift_name_th: 'วันหยุดประจำสัปดาห์', shift_category: 'OFF', badge_color: '#64748b' },
    { shift_code: 'V', short_label: 'V', shift_name_th: 'ลาพักร้อน', shift_category: 'LEAVE', badge_color: '#0d9488' },
    { shift_code: 'SICK', short_label: 'SICK', shift_name_th: 'ลาป่วย', shift_category: 'LEAVE', badge_color: '#e11d48' },
    { shift_code: 'TRN', short_label: 'TRN', shift_name_th: 'อบรม / ประชุมวิชาการ', shift_category: 'LEAVE', badge_color: '#d97706' }
  ];
}

function openCellContextMenu(td, clientX, clientY) {
  const rosterPayload = state.rosterData;
  const menuEl = document.getElementById('cell-context-menu');
  if (!rosterPayload || !td || !menuEl) return;

  const staffId = td.dataset.staff;
  const dateStr = td.dataset.date;
  if (!staffId || !dateStr) return;

  if (td.classList.contains('lookback-cell')) {
    showToast('💡 ช่องรอยต่อเดือนก่อนหน้าใช้สำหรับตรวจสอบความต่อเนื่องเท่านั้น กรุณากดปุ่ม ◀ เพื่อย้อนไปแก้ไขในเดือนก่อนหน้า', 'info');
    return;
  }

  const staff = rosterPayload.staff.find(s => s.staff_id === staffId);
  if (!staff) return;

  closeCellContextMenu();

  const existing = rosterPayload.evaluation?.cellMap?.[staffId]?.[dateStr] || null;
  const currentCode = String(existing?.shift_code || '').toUpperCase();
  const dt = new Date(`${dateStr}T00:00:00`);
  const dowLabel = Number.isNaN(dt.getTime()) ? '' : `${THAI_DOW_SHORT[dt.getDay()]}. `;
  const holidayMap = rosterPayload.holidayMap || state.allHolidaysMap || {};
  const hol = holidayMap[dateStr] || null;

  const allShifts = getContextMenuShiftList();
  const workShifts = allShifts.filter(s => s.shift_category === 'WORK');
  const offLeaveShifts = allShifts.filter(s => s.shift_category !== 'WORK');

  const renderShiftMenuItem = (s) => {
    const code = String(s.shift_code || '').toUpperCase();
    const isCurrent = currentCode === code && !existing?.is_adhoc;
    const subTime = (s.shift_category === 'WORK' && s.start_time && s.end_time)
      ? `${s.start_time}–${s.end_time} น.`
      : (s.sub_label || '');
    const titleTxt = s.shift_name_th || s.short_label || code;
    return `
      <button type="button" class="cell-ctx-item ${isCurrent ? 'is-active' : ''}" role="menuitem" data-ctx-action="${esc(code)}">
        ${buildShiftCtxChipHtml(s)}
        <span class="cell-ctx-label">
          <strong>${esc(titleTxt)}</strong>
          ${subTime ? `<small>${esc(subTime)}</small>` : ''}
        </span>
        ${isCurrent ? '<span class="cell-ctx-check" aria-hidden="true">✓</span>' : ''}
      </button>
    `;
  };

  const canToggleWorkExtras = Boolean(existing && (currentCode === 'D' || currentCode === 'N'));
  const isOtOn = Boolean(existing?.is_overtime);
  const isInChargeOn = existing?.duty_role === 'IN_CHARGE';

  let extrasHtml = '';
  if (canToggleWorkExtras) {
    extrasHtml += `
      <div class="cell-ctx-divider"></div>
      <div class="cell-ctx-section-label">ตั้งค่าเพิ่มเติมในเวร ${esc(currentCode)}</div>
      <button type="button" class="cell-ctx-item" role="menuitem" data-ctx-action="TOGGLE_OT">
        <span class="cell-ctx-icon" aria-hidden="true">${ICONS.thunderImg(16, 'object-fit:contain; display:block;')}</span>
        <span class="cell-ctx-label">
          <strong>เวรล่วงเวลา (OT)</strong>
          <small>${isOtOn ? 'เปิดสถานะ OT อยู่ (คลิกเพื่อปิด)' : 'คลิกเพื่อเปิดสถานะ OT'}</small>
        </span>
        <span class="cell-ctx-toggle ${isOtOn ? 'is-on is-ot' : ''}" aria-hidden="true"></span>
      </button>
    `;
    if (staff.staff_type === 'RN') {
      extrasHtml += `
        <button type="button" class="cell-ctx-item" role="menuitem" data-ctx-action="TOGGLE_INCHARGE">
          <span class="cell-ctx-icon" aria-hidden="true">${ICONS.starImg(16, 'object-fit:contain; display:block;')}</span>
          <span class="cell-ctx-label">
            <strong>${esc(DUTY_ROLE_LABELS.IN_CHARGE)}</strong>
            <small>${isInChargeOn ? 'กำลังเป็นหัวหน้าเวร (คลิกเพื่อปลด)' : 'ย้ายดาวในกะเดียวกันอัตโนมัติ'}</small>
          </span>
          <span class="cell-ctx-toggle ${isInChargeOn ? 'is-on is-incharge' : ''}" aria-hidden="true"></span>
        </button>
      `;
    }
  }

  const clearHtml = existing
    ? `
      <button type="button" class="cell-ctx-item is-danger" role="menuitem" data-ctx-action="CLEAR">
        <span class="cell-ctx-icon" aria-hidden="true"><img src="/assets/trash.png" alt="" width="16" height="16" class="u-object-fit-contain-d3c7" style="display:block;"></span>
        <span class="cell-ctx-label">
          <strong>ล้างช่องให้ว่าง</strong>
          <small>ลบกะ/วันหยุดของช่องนี้ออก</small>
        </span>
      </button>
    `
    : '';

  const roleClass = staff.staff_type === 'RN' ? 'rn' : 'pn';
  const currentSummary = existing
    ? `ปัจจุบัน: ${existing.shift_code}${isOtOn ? ' (OT)' : ''}${isInChargeOn ? ` (${DUTY_ROLE_LABELS.IN_CHARGE})` : ''}`
    : 'ช่องว่าง';

  menuEl.innerHTML = `
    <div class="cell-ctx-header">
      <div class="cell-ctx-title">
        <span class="cell-ctx-name" title="${esc(staff.full_name)}">${esc(staff.full_name)}</span>
        <span class="cell-ctx-role ${roleClass}">${esc(staff.staff_type)}</span>
      </div>
      <div class="cell-ctx-sub">
        <span>${esc(dowLabel + formatDMY(dateStr))}</span>
        <span>${esc(currentSummary)}</span>
      </div>
      ${hol ? `<div class="cell-ctx-hol">🇹🇭 ${esc(hol.holiday_name_th)}</div>` : ''}
    </div>
    <div class="cell-ctx-section-label">เลือกกะ / วันหยุด</div>
    ${workShifts.map(renderShiftMenuItem).join('')}
    ${workShifts.length > 0 && offLeaveShifts.length > 0 ? '<div class="cell-ctx-divider"></div>' : ''}
    ${offLeaveShifts.map(renderShiftMenuItem).join('')}
    ${extrasHtml}
    <div class="cell-ctx-divider"></div>
    <button type="button" class="cell-ctx-item" role="menuitem" data-ctx-action="INSPECT">
      <span class="cell-ctx-icon" aria-hidden="true"><img src="/assets/to-do-list.png" alt="" width="16" height="16" class="u-object-fit-contain-d3c7" style="display:block;"></span>
      <span class="cell-ctx-label">
        <strong>รายละเอียด / งานเฉพาะกิจ</strong>
        <small>แก้ไขเวลา ชื่อกิจกรรม สีป้าย และหมายเหตุ</small>
      </span>
    </button>
    ${clearHtml}
  `;

  cellCtxState.staffId = staffId;
  cellCtxState.dateStr = dateStr;
  cellCtxState.targetEl = td;
  td.classList.add('ctx-target');

  menuEl.style.visibility = 'hidden';
  menuEl.style.display = 'flex';
  menuEl.style.left = '0px';
  menuEl.style.top = '0px';

  const rect = td.getBoundingClientRect();
  let posX = Number(clientX) > 0 ? clientX : Math.round(rect.left + rect.width * 0.65);
  let posY = Number(clientY) > 0 ? clientY : Math.round(rect.bottom + 2);
  const menuW = menuEl.offsetWidth || 256;
  const menuH = menuEl.offsetHeight || 320;
  const pad = 10;

  if (posX + menuW > window.innerWidth - pad) {
    posX = Math.max(pad, posX - menuW);
  }
  if (posY + menuH > window.innerHeight - pad) {
    posY = Math.max(pad, posY - menuH);
  }
  posX = Math.max(pad, Math.min(posX, window.innerWidth - menuW - pad));
  posY = Math.max(pad, Math.min(posY, window.innerHeight - menuH - pad));

  menuEl.style.left = `${Math.round(posX)}px`;
  menuEl.style.top = `${Math.round(posY)}px`;
  menuEl.style.visibility = 'visible';
  menuEl.focus({ preventScroll: true });
}

const DOUBLE_CLICK_ICON_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="flex-shrink:0;"><path d="M2.3 8.4A8.2 8.2 0 0 1 8.9 1.3" stroke="#2563eb" stroke-width="1.65" stroke-linecap="round"></path><path d="M4.8 9.2A5.5 5.5 0 0 1 9.5 3.6" stroke="#2563eb" stroke-width="1.65" stroke-linecap="round"></path><path d="M7.5 12v-.5A5.5 5.5 0 0 1 13 6.5V12H7.5z" fill="#2563eb" fill-opacity="0.22"></path><rect x="7.5" y="6.5" width="11" height="15" rx="5.5" stroke="#0f172a" stroke-width="1.7"></rect><path d="M13 6.5V12M7.5 12h11" stroke="#0f172a" stroke-width="1.5" stroke-linecap="round"></path></svg>`;

async function applyBrushToCell(staffId, dateStr, overrideBrush = null) {
  const rosterPayload = state.rosterData;
  if (!rosterPayload) return;

  const brush = overrideBrush;
  if (!brush) {
    showToast('ดับเบิลคลิก ที่ช่องตารางเพื่อเลือกกะ / ล้างช่อง', 'info', { iconHtml: DOUBLE_CLICK_ICON_SVG });
    return;
  }

  const isLookbackOnly = Array.isArray(rosterPayload.lookbackDays) && rosterPayload.lookbackDays.includes(dateStr) && !(rosterPayload.evaluation?.days || []).includes(dateStr);
  if (isLookbackOnly) {
    showToast('💡 ช่องรอยต่อเดือนก่อนหน้าใช้สำหรับตรวจสอบความต่อเนื่องเท่านั้น กรุณากดปุ่ม ◀ เพื่อย้อนไปแก้ไขในเดือนก่อนหน้า', 'info');
    return;
  }

  const existing = rosterPayload.evaluation.cellMap[staffId]?.[dateStr] || null;
  const staff = rosterPayload.staff.find(s => s.staff_id === staffId);
  if (!staff) return;

  if (brush === 'INSPECT') {
    openInspectCellModal(staff, dateStr, existing);
    return;
  }

  let payload;
  if (brush === 'TOGGLE_INCHARGE') {
    if (!existing || (existing.shift_code !== 'D' && existing.shift_code !== 'N')) {
      showToast(`กรุณาคลิกบนช่องที่เป็นเวร D หรือ เวร N ของพยาบาล RN เพื่อตั้ง${DUTY_ROLE_LABELS.IN_CHARGE}`, 'warning');
      return;
    }
    const nextRole = existing.duty_role === 'IN_CHARGE' ? 'BEDSIDE' : 'IN_CHARGE';
    payload = {
      unit_id: rosterPayload.unit.unit_id,
      staff_id: staffId,
      work_date: dateStr,
      shift_code: existing.shift_code,
      duty_role: nextRole,
      explicit_role: true,
      exclusive_in_charge: true,
      assigned_zone: nextRole === 'IN_CHARGE'
        ? DUTY_ROLE_LABELS.IN_CHARGE_ZONE
        : ((existing.assigned_zone === DUTY_ROLE_LABELS.IN_CHARGE_ZONE || existing.assigned_zone === 'หัวหน้าเวรรวม (In-Charge)') ? '' : (existing.assigned_zone || '')),
      is_overtime: existing.is_overtime,
      ot_in_quota: Boolean(existing.ot_in_quota),
      note: existing.note || '',
      badge_color: existing.badge_color || '',
      custom_start_time: existing.custom_start_time || '',
      custom_end_time: existing.custom_end_time || '',
      is_adhoc: Boolean(existing.is_adhoc)
    };
  } else if (brush === 'TOGGLE_OT') {
    if (!existing || (existing.shift_code !== 'D' && existing.shift_code !== 'N')) {
      showToast('กรุณาคลิกบนช่องเวร D หรือ เวร N เพื่อสลับสถานะเวร OT', 'warning');
      return;
    }
    payload = {
      unit_id: rosterPayload.unit.unit_id,
      staff_id: staffId,
      work_date: dateStr,
      shift_code: existing.shift_code,
      duty_role: existing.duty_role,
      assigned_zone: existing.assigned_zone,
      is_overtime: !existing.is_overtime,
      note: existing.note || '',
      badge_color: existing.badge_color || '',
      custom_start_time: existing.custom_start_time || '',
      custom_end_time: existing.custom_end_time || '',
      is_adhoc: Boolean(existing.is_adhoc)
    };
  } else {
    const brushDef = state.shiftMap?.[brush];
    const isWorkBrush = brush === 'D' || brush === 'N' || brushDef?.shift_category === 'WORK';
    payload = {
      unit_id: rosterPayload.unit.unit_id,
      staff_id: staffId,
      work_date: dateStr,
      shift_code: brush,
      duty_role: isWorkBrush
        ? (existing?.duty_role && existing.duty_role !== 'NONE' && existing.shift_code === brush ? existing.duty_role : 'BEDSIDE')
        : 'NONE',
      assigned_zone: isWorkBrush ? (existing?.assigned_zone || '') : '',
      is_overtime: false,
      note: isAutoFillNote(existing?.note) ? '' : (existing?.note || ''),
      is_adhoc: false
    };
  }

  try {
    const updated = await api('/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    state.rosterData = updated;
    renderTopKpis();
    renderSafetyBanner();
    renderRosterMatrix();
    renderStaffPayrollTable();
    renderRequesterInlineQuota();
    renderDateShiftQuotaBar();
    if (dateStr === state.dailyBoardDate) {
      loadDailyDutyBoard();
    }
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
}

function inferShiftCodeFromTimeRange(startVal, endVal) {
  const hmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!hmRe.test(startVal) || !hmRe.test(endVal)) return '';
  const toMins = (hm) => {
    const [hourNum, minuteNum] = hm.split(':').map(Number);
    return hourNum * 60 + minuteNum;
  };
  const aStart = toMins(startVal);
  let aEnd = toMins(endVal);
  if (aEnd <= aStart) aEnd += 1440;

  const activeWorkShifts = (Array.isArray(state.shifts) ? state.shifts : Object.values(state.shiftMap || {}))
    .filter(s => s && s.shift_category === 'WORK' && hmRe.test(String(s.start_time || '')) && hmRe.test(String(s.end_time || '')));
  const candidates = activeWorkShifts.length > 0
    ? activeWorkShifts
    : [
      { shift_code: 'D', start_time: '07:00', end_time: '19:00', sort_order: 1 },
      { shift_code: 'N', start_time: '19:00', end_time: '07:00', sort_order: 2 }
    ];

  let bestCode = candidates[0].shift_code;
  let bestOverlap = -1;
  let bestContainsStart = false;
  let bestOrder = Infinity;

  for (const s of candidates) {
    const sStart = toMins(String(s.start_time));
    let sEnd = toMins(String(s.end_time));
    if (sEnd <= sStart) sEnd += 1440;
    let overlap = 0;
    let containsStart = false;
    for (const offset of [-1440, 0, 1440]) {
      const overlapMins = Math.min(aEnd, sEnd + offset) - Math.max(aStart, sStart + offset);
      if (overlapMins > 0) overlap += overlapMins;
      if (aStart >= sStart + offset && aStart < sEnd + offset) containsStart = true;
    }
    const order = Number(s.sort_order ?? 999);
    const isBetter =
      overlap > bestOverlap ||
      (overlap === bestOverlap && containsStart && !bestContainsStart) ||
      (overlap === bestOverlap && containsStart === bestContainsStart && order < bestOrder);
    if (isBetter) {
      bestCode = s.shift_code;
      bestOverlap = overlap;
      bestContainsStart = containsStart;
      bestOrder = order;
    }
  }
  return bestCode;
}

function syncDefaultCellBadgeColorPreview(shiftCode) {
  const colorInp = document.getElementById('cell-badge-color');
  if (!colorInp || colorInp.dataset.customized === '1') return;
  const defColor = state.shiftMap?.[shiftCode]?.badge_color || '#0d9488';
  const safeColor = /^#[0-9a-fA-F]{6}$/.test(defColor) ? defColor : '#0d9488';
  colorInp.value = safeColor;
  const hexLbl = document.getElementById('cell-badge-color-hex');
  if (hexLbl) hexLbl.textContent = `${safeColor} (มาตรฐาน)`;
}

function computeCustomTimeRangeDuration(startVal, endVal) {
  const hmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  const startTimeStr = String(startVal || '').trim();
  const e = String(endVal || '').trim();
  if (!hmRe.test(startTimeStr) || !hmRe.test(e)) return null;
  const [startHourNum, startMinNum] = startTimeStr.split(':').map(Number);
  const [endHourNum, endMinNum] = e.split(':').map(Number);
  let mins = (endHourNum * 60 + endMinNum) - (startHourNum * 60 + startMinNum);
  const overnight = mins <= 0;
  if (overnight) mins += 24 * 60;
  return {
    minutes: mins,
    hours: Math.round((mins / 60) * 100) / 100,
    overnight
  };
}

function updateCellDurationPreview() {
  const prevEl = document.getElementById('cell-duration-preview');
  const shiftInp = document.getElementById('cell-shift-code');
  const startVal = String(document.getElementById('cell-start-time')?.value || '').trim();
  const endVal = String(document.getElementById('cell-end-time')?.value || '').trim();
  const existingCode = String(shiftInp?.dataset.existingCode || '').trim();
  const duration = computeCustomTimeRangeDuration(startVal, endVal);

  if (!duration) {
    if (shiftInp) shiftInp.value = existingCode;
    if (prevEl) {
      if (startVal || endVal) {
        prevEl.textContent = '(ระบุให้ครบทั้งเวลาเริ่มและสิ้นสุด)';
      } else {
        prevEl.textContent = existingCode ? `(คงกะเดิม: ${existingCode})` : '(กรุณาระบุช่วงเวลา)';
      }
    }
    syncDefaultCellBadgeColorPreview(existingCode || 'D');
    return;
  }

  const inferredCode = inferShiftCodeFromTimeRange(startVal, endVal);
  if (shiftInp) shiftInp.value = inferredCode;
  if (prevEl) {
    prevEl.textContent = `(${duration.hours} ชม.${duration.overnight ? ' ข้ามคืน' : ''}${inferredCode ? ` • ฐานกะ ${inferredCode}` : ''})`;
  }
  if (inferredCode) syncDefaultCellBadgeColorPreview(inferredCode);
}

function openInspectCellModal(staff, dateStr, existing) {
  document.getElementById('modal-cell-title').textContent = `${staff.full_name} (${staff.staff_type}) • วันที่ ${formatDMY(dateStr)}`;
  document.getElementById('cell-staff-id').value = staff.staff_id;
  document.getElementById('cell-work-date').value = dateStr;
  const existingCode = String(existing?.shift_code || '').trim();
  const shiftInp = document.getElementById('cell-shift-code');
  if (shiftInp) {
    shiftInp.value = existingCode;
    shiftInp.dataset.existingCode = existingCode;
  }
  document.getElementById('cell-zone').value = existing?.assigned_zone || '';
  document.getElementById('cell-note').value = existing?.note || '';

  const shiftCode = existingCode || 'D';
  const defaultShiftColor = state.shiftMap?.[shiftCode]?.badge_color || '#0d9488';
  const rawExistingColor = String(existing?.badge_color || '').trim();
  const hasCustomColor = /^#[0-9a-fA-F]{6}$/.test(rawExistingColor);
  const resolvedColor = hasCustomColor ? rawExistingColor : (/^#[0-9a-fA-F]{6}$/.test(defaultShiftColor) ? defaultShiftColor : '#0d9488');
  const colorInp = document.getElementById('cell-badge-color');
  const colorHex = document.getElementById('cell-badge-color-hex');
  if (colorInp) {
    colorInp.value = resolvedColor;
    colorInp.dataset.customized = hasCustomColor ? '1' : '0';
    colorInp.dataset.reset = '0';
  }
  if (colorHex) {
    colorHex.textContent = hasCustomColor ? resolvedColor : `${resolvedColor} (มาตรฐาน)`;
  }

  const startInp = document.getElementById('cell-start-time');
  const endInp = document.getElementById('cell-end-time');
  if (startInp) startInp.value = String(existing?.custom_start_time || '');
  if (endInp) endInp.value = String(existing?.custom_end_time || '');
  updateCellDurationPreview();

  const datalistEl = document.getElementById('unit-zones-datalist');
  if (datalistEl && state.rosterData?.unit?.zones_list) {
    datalistEl.innerHTML = state.rosterData.unit.zones_list.map(z => `<option value="${esc(z)}"></option>`).join('');
  }

  document.getElementById('modal-cell').style.display = 'flex';
}

// ==================== TAB 2: DAILY LIVE D/N BOARD ====================
async function loadDailyDutyBoard() {
  if (!state.currentUnitId) return;
  const dateStr = state.dailyBoardDate || state.todayDate;
  const res = await api(`/api/roster/on-duty?unitId=${encodeURIComponent(state.currentUnitId)}&date=${encodeURIComponent(dateStr)}`);

  const liveEl = document.getElementById('live-on-duty-banner');
  const live = res.liveNow;
  const inChargeOrigin = live.inCharge?.is_cross_ward && (live.inCharge.home_unit_name || live.inCharge.home_unit_code)
    ? ` <span class="sbar-cross-ward-chip" title="มาช่วยขึ้นเวรข้ามวอร์ด (ต้นสังกัด: ${esc(live.inCharge.home_unit_name || live.inCharge.home_unit_code)})">จาก ${esc(live.inCharge.home_unit_name || live.inCharge.home_unit_code)}</span>`
    : '';
  const inChargeTxt = live.inCharge
    ? `${ICONS.starImg(14, 'vertical-align:-0.18em; margin-right:4px;')}หัวหน้าเวรปัจจุบัน: <strong>${esc(live.inCharge.full_name)} (RN)</strong>${inChargeOrigin}`
    : '⚠️ ยังไม่ระบุหัวหน้าเวรในกะปัจจุบัน';
  const crossWardSummaryTxt = Number(live.crossWardCount || 0) > 0
    ? ` • ข้ามวอร์ด <strong>${live.crossWardCount}</strong> คน`
    : '';
  liveEl.innerHTML = `
    <div class="u-justify-content-space-between-a562 u-align-items-center-7c61 u-flex-wrap-wrap-62da u-gap-8px-33fc" style="display:flex;">
      <div>
        <strong>สถานะผู้กำลังปฏิบัติงานจริง ณ ขณะนี้ (${esc(live.activeShiftHint)} — รองรับกะ N ข้ามเที่ยงคืน):</strong>
        รวม <strong>${live.onDuty.length}</strong> คน (👩‍⚕️ RN ${live.rnCount} คน | 🧑‍⚕️ PN ${live.pnCount} คน${crossWardSummaryTxt}) • ${inChargeTxt}
      </div>
    </div>
  `;

  const renderShiftColumn = (list, countElId, listElId) => {
    const rns = list.filter(x => x.staff_type === 'RN');
    const pns = list.filter(x => x.staff_type === 'PN');
    document.getElementById(countElId).innerHTML = `
      <span class="kpi-pill rn">RN ${rns.length}</span>
      <span class="kpi-pill pn">PN ${pns.length}</span>
    `;

    const container = document.getElementById(listElId);
    if (list.length === 0) {
      container.innerHTML = `<div class="u-text-align-center-91a8 u-color-hex-94a3b8-5dcd u-padding-24px-ddaf">ยังไม่มีผู้ถูกจัดขึ้นเวรในกะนี้</div>`;
      return;
    }

    container.innerHTML = list.map(item => {
      const originLabel = item.home_unit_name || item.home_unit_code || '';
      const crossChipHtml = item.is_cross_ward && originLabel
        ? `<span class="sbar-cross-ward-chip" title="มาช่วยขึ้นเวรข้ามวอร์ด (ต้นสังกัด: ${esc(originLabel)})">ข้ามวอร์ด • จาก ${esc(originLabel)}</span>`
        : '';
      return `
      <div class="duty-member-row ${item.duty_role === 'IN_CHARGE' ? 'in-charge' : ''}${item.is_cross_ward ? ' is-cross-ward' : ''}">
        <div class="u-flex-1-9744 u-min-width-0-3922">
          <div class="u-font-weight-700-e3ec u-font-size-13px-5e0f u-align-items-center-7c61 u-gap-5px-e51a u-flex-wrap-wrap-62da" style="display:flex;">
            <span>${item.duty_role === 'IN_CHARGE' ? ICONS.starImg(14, 'vertical-align:-0.18em; margin-right:4px;') : ''}${esc(item.full_name)}</span>
            <small class="u-color-hex-64748b-0640 u-font-weight-600-eed0">(${esc(item.clinical_ladder)})</small>
            ${crossChipHtml}
            ${item.is_overtime ? '<span class="u-color-hex-ffcc00-9448 u-font-size-11px-11a5 u-font-weight-800-2b95">OT</span>' : ''}
          </div>
          <div class="u-font-size-11-5px-1ca9 u-color-hex-475569-0c43 u-margin-top-2px-7a21">
            บทบาท: <strong>${esc(item.duty_role)}</strong>
            ${item.assigned_zone ? ` • โซน/ห้อง: <strong>${esc(item.assigned_zone)}</strong>` : ''}
            ${item.skills?.length ? ` • ทักษะ: ${esc(item.skills.join(', '))}` : ''}
          </div>
        </div>
        <div class="u-align-items-center-7c61 u-gap-8px-33fc u-flex-shrink-0-6ee0" style="display:flex;">
          <span class="role-tag ${item.staff_type.toLowerCase()}">${esc(item.staff_type)}</span>
        </div>
      </div>
    `;
    }).join('');
  };

  renderShiftColumn(res.dayShiftRoster, 'daily-d-counts', 'daily-d-list');
  renderShiftColumn(res.nightShiftRoster, 'daily-n-counts', 'daily-n-list');
}

// ==================== TAB 3 & TAB 4 DELEGATORS (swap-queue-ui.js & staff-accounts-ui.js) ====================
function populateSwapFormSelects() {
  window.SwapQueueUiModule?.populateSwapFormSelects();
}

function renderDateShiftQuotaBar() {
  window.SwapQueueUiModule?.renderDateShiftQuotaBar();
}

function renderRequesterInlineQuota() {
  window.SwapQueueUiModule?.renderRequesterInlineQuota();
}

async function loadSwapsList() {
  return window.SwapQueueUiModule?.loadSwapsList();
}

function renderAutoApprovePolicyCard() {
  window.SwapQueueUiModule?.renderAutoApprovePolicyCard();
}

function openSwapCreateModal() {
  window.SwapQueueUiModule?.openSwapCreateModal();
}

function openSwapRejectModal(swapId) {
  window.SwapQueueUiModule?.openSwapRejectModal(swapId);
}

function populateStaffAndRuleForms() {
  window.StaffAccountsUiModule?.populateStaffAndRuleForms();
}

function renderExtraWorkShiftRateInputs() {
  window.CompensationUiModule?.renderExtraWorkShiftRateInputs();
}

function renderCompensationFormulaGuides(fromFormInputs = false) {
  window.CompensationUiModule?.renderCompensationFormulaGuides(fromFormInputs);
}

function syncStaffFilterTriggerUi() {
  window.StaffAccountsUiModule?.syncStaffFilterTriggerUi();
}

function renderStaffPayrollTable() {
  window.StaffAccountsUiModule?.renderStaffPayrollTable();
}

async function loadAuditLogs() {
  return window.HolidaysAuditsModule?.loadAuditLogs();
}

function renderAuditLogsList() {
  window.HolidaysAuditsModule?.renderAuditLogsList();
}

function closeSkillsDropdown() {
  window.StaffAccountsUiModule?.closeSkillsDropdown();
}

function exportMonthlyCsv() {
  const rosterPayload = state.rosterData;
  if (!rosterPayload) return;
  const { days, cellMap, staffStats, dailyHeatmap } = rosterPayload.evaluation;
  const statsMap = {};
  for (const s of staffStats) statsMap[s.staff_id] = s;

  const header = [
    'รหัสบุคลากร',
    'สายวิชาชีพ (RN/PN)',
    'ระดับ',
    'ชื่อ-นามสกุล',
    ...days.map(iso => iso.slice(8, 10)),
    'รวมเวร D (07-19)',
    'รวมเวร N (19-07)',
    'เวรวันหยุดไทย (เรตพิเศษ/OT)',
    'เวรเสริม OT',
    'วันหยุดใช้ไป',
    'โควตาการหยุด',
    'ชั่วโมงรวม',
    'ค่าตอบแทนเวรรวม (บาท)',
    'สังกัด/ต้นสังกัด'
  ];

  const rows = [header];
  for (const st of rosterPayload.staff) {
    const sCells = cellMap[st.staff_id] || {};
    const stat = statsMap[st.staff_id] || { count_d: 0, count_n: 0, count_holiday_work: 0, count_ot: 0, used_off_total: 0, off_quota: 15, total_hours: 0, total_allowance: 0 };
    const dayVals = days.map(iso => {
      const cellRec = sCells[iso];
      if (!cellRec) return '';
      let txt = cellRec.shift_code;
      if (cellRec.duty_role === 'IN_CHARGE') txt += '*';
      if (cellRec.is_overtime) txt += '(OT)';
      return txt;
    });
    rows.push([
      st.staff_id,
      st.staff_type,
      st.clinical_ladder,
      st.full_name,
      ...dayVals,
      stat.count_d,
      stat.count_n,
      stat.count_holiday_work || 0,
      stat.count_ot,
      stat.used_off_total,
      stat.off_quota,
      stat.total_hours,
      stat.total_allowance,
      st.is_cross_ward_staff
        ? `ข้ามวอร์ด (จาก ${st.home_unit_name || st.home_unit_code || 'ไม่ระบุสังกัด'})`
        : `ประจำวอร์ด (${rosterPayload.unit?.unit_name || ''})`
    ]);
  }

  const csvDayRange = formatShiftHoursRange('D', state.shifts, { separator: '-' });
  const csvNightRange = formatShiftHoursRange('N', state.shifts, { separator: '-' });
  rows.push(['', '', '', `สรุปเวร D (${csvDayRange}) RN/PN`, ...days.map(iso => `RN:${dailyHeatmap[iso].D.rn}/PN:${dailyHeatmap[iso].D.pn}`)]);
  rows.push(['', '', '', `สรุปเวร N (${csvNightRange}) RN/PN`, ...days.map(iso => `RN:${dailyHeatmap[iso].N.rn}/PN:${dailyHeatmap[iso].N.pn}`)]);

  const csvContent = '\uFEFF' + rows.map(r =>
    r.map(cell => `"${String(window.SmartNurseUI.sanitizeCsvCell(cell)).replace(/"/g, '""')}"`).join(',')
  ).join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Nurse_Roster_${rosterPayload.unit.unit_code}_${state.currentMonth}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function applyUnitsDrawerCollapsed(isCollapsed, persist = true) {
  const collapsed = Boolean(isCollapsed);
  state.unitsCollapsed = collapsed;
  const appShell = document.getElementById('app-shell');
  const btnCollapseUnits = document.getElementById('btn-collapse-units');
  if (appShell) {
    appShell.classList.toggle('units-collapsed', collapsed);
  }
  if (btnCollapseUnits) {
    btnCollapseUnits.textContent = collapsed ? '›' : '‹';
    btnCollapseUnits.title = collapsed ? 'ขยายแถบเมนู (ศูนย์ควบคุมและรายชื่อแผนก)' : 'ย่อแถบเมนูเพื่อขยายตาราง';
    btnCollapseUnits.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }
  if (persist) {
    try {
      localStorage.setItem('snr_units_collapsed', collapsed ? '1' : '0');
    } catch (e) { /* ignore storage errors */ }
  }
}

// ==================== EVENT BINDINGS ====================
function syncRosterFullscreenButtonUi(isActive) {
  const btn = document.getElementById('btn-roster-fullscreen');
  const lbl = document.getElementById('btn-roster-fullscreen-label');
  if (!btn) return;
  btn.classList.toggle('is-active', isActive);
  btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  btn.title = isActive
    ? 'ออกจากโหมดเต็มหน้าจอ (หรือกด Esc)'
    : 'ขยายตารางเวรเต็มหน้าจอ (กด Esc เพื่อออก)';
  if (lbl) lbl.textContent = isActive ? 'ออกจากเต็มจอ' : 'เต็มจอ';
}

function setRosterFullscreenMode(enable, opts = {}) {
  const nextActive = Boolean(enable);
  const syncBrowser = opts.syncBrowser !== false;
  document.body.classList.toggle('roster-focus-fullscreen', nextActive);
  syncRosterFullscreenButtonUi(nextActive);

  if (syncBrowser) {
    if (nextActive) {
      if (!document.fullscreenElement && typeof document.documentElement?.requestFullscreen === 'function') {
        document.documentElement.requestFullscreen().catch(() => { });
      }
    } else if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      document.exitFullscreen().catch(() => { });
    }
  }
}

function hasVisibleModalOrPopoverForEsc() {
  const openModal = Array.from(document.querySelectorAll('.modal-backdrop')).some(el => {
    const computedStyle = window.getComputedStyle(el);
    return computedStyle.display !== 'none' && computedStyle.visibility !== 'hidden';
  });
  if (openModal) return true;
  const rulesPop = document.getElementById('roster-rules-popover');
  if (rulesPop && window.getComputedStyle(rulesPop).display !== 'none') return true;
  if (document.getElementById('matrix-view-filter-group')?.classList.contains('open')) return true;
  return false;
}

function bindNavigationAndMonthEvents() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchMainTab(btn.dataset.tab);
    });
  });

  const btnCollapseUnits = document.getElementById('btn-collapse-units');
  applyUnitsDrawerCollapsed(state.unitsCollapsed, false);
  applyDrawerNavGroupsState();
  btnCollapseUnits?.addEventListener('click', () => {
    applyUnitsDrawerCollapsed(!state.unitsCollapsed, true);
  });

  document.getElementById('units-drawer-card')?.addEventListener('click', (e) => {
    const grpToggle = e.target.closest('[data-drawer-group-toggle]');
    if (!grpToggle) return;
    const key = grpToggle.dataset.drawerGroupToggle;
    if (!key) return;
    state.drawerGroupCollapsed = {
      ...(state.drawerGroupCollapsed || {}),
      [key]: !state.drawerGroupCollapsed?.[key]
    };
    saveDrawerGroupState();
    applyDrawerNavGroupsState();
  });

  document.getElementById('btn-toggle-unit-search')?.addEventListener('click', () => {
    const wrap = document.getElementById('unit-search-wrap');
    const inp = document.getElementById('input-unit-search');
    if (!wrap) return;
    const isHidden = wrap.style.display === 'none';
    wrap.style.display = isHidden ? 'block' : 'none';
    if (isHidden && inp) {
      inp.focus();
    } else if (!isHidden && inp) {
      inp.value = '';
      state.unitSearchQuery = '';
      renderUnitSelectors();
    }
  });

  document.getElementById('input-unit-search')?.addEventListener('input', (e) => {
    state.unitSearchQuery = e.target.value;
    renderUnitSelectors();
  });

  document.getElementById('units-drawer-list')?.addEventListener('click', async (e) => {
    const unitGrpBtn = e.target.closest('[data-unit-group-toggle]');
    if (unitGrpBtn) {
      const grpKey = unitGrpBtn.dataset.unitGroupToggle;
      if (grpKey) {
        state.unitGroupCollapsed = {
          ...(state.unitGroupCollapsed || {}),
          [grpKey]: !state.unitGroupCollapsed?.[grpKey]
        };
        saveUnitGroupState();
        const grpEl = unitGrpBtn.closest('.drawer-unit-group');
        if (grpEl) {
          const isCollapsed = Boolean(state.unitGroupCollapsed[grpKey]);
          grpEl.classList.toggle('is-collapsed', isCollapsed);
          unitGrpBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        }
      }
      return;
    }
    const item = e.target.closest('.unit-drawer-item[data-unit-id]');
    if (!item) return;
    const nextUnitId = item.dataset.unitId;
    if (!nextUnitId) return;
    const wasCommandTab = COMMAND_TABS.has(state.activeTab);
    if (nextUnitId === state.currentUnitId) {
      if (wasCommandTab) switchMainTab('matrix');
      return;
    }
    state.currentUnitId = nextUnitId;
    if (wasCommandTab) switchMainTab('matrix');
    renderUnitSelectors();
    await refreshAllCurrentUnitViews();
  });

  document.getElementById('select-unit').addEventListener('change', async (e) => {
    state.currentUnitId = e.target.value;
    renderUnitSelectors();
    await refreshAllCurrentUnitViews();
  });

  document.getElementById('input-month').addEventListener('change', async (e) => {
    if (!e.target.value) return;
    if (state.advanceBookingLimitEnabled !== false && state.maxAllowedMonth && e.target.value > state.maxAllowedMonth) {
      const attempted = e.target.value;
      e.target.value = state.currentMonth;
      showToast(buildAdvanceLimitToastMessage(attempted), 'error');
      return;
    }
    state.currentMonth = e.target.value;
    await refreshAllCurrentUnitViews();
  });

  const shiftMonth = async (delta) => {
    const [yearNum, monthVal] = state.currentMonth.split('-').map(Number);
    const dt = new Date(Date.UTC(yearNum, monthVal - 1 + delta, 1));
    const nextMonthStr = dt.toISOString().slice(0, 7);
    if (delta > 0 && state.advanceBookingLimitEnabled !== false && state.maxAllowedMonth && nextMonthStr > state.maxAllowedMonth) {
      showToast(buildAdvanceLimitToastMessage(nextMonthStr), 'error');
      return;
    }
    state.currentMonth = nextMonthStr;
    document.getElementById('input-month').value = state.currentMonth;
    await refreshAllCurrentUnitViews();
  };
  document.getElementById('btn-prev-month').addEventListener('click', () => shiftMonth(-1));
  document.getElementById('btn-next-month').addEventListener('click', () => shiftMonth(1));
}

function bindViewFilterAndSimEvents() {
  document.getElementById('btn-matrix-view-filter')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const wrap = document.getElementById('matrix-view-filter-group');
    const trigger = document.getElementById('btn-matrix-view-filter');
    if (!wrap || !trigger) return;
    const nextOpen = !wrap.classList.contains('open');
    wrap.classList.toggle('open', nextOpen);
    trigger.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
  });
  document.addEventListener('click', (e) => {
    const wrap = document.getElementById('matrix-view-filter-group');
    if (!wrap || !wrap.classList.contains('open')) return;
    if (e.target.closest('#matrix-view-filter-group')) return;
    wrap.classList.remove('open');
    document.getElementById('btn-matrix-view-filter')?.setAttribute('aria-expanded', 'false');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const wrap = document.getElementById('matrix-view-filter-group');
    if (wrap && wrap.classList.contains('open')) {
      wrap.classList.remove('open');
      document.getElementById('btn-matrix-view-filter')?.setAttribute('aria-expanded', 'false');
    }
  });

  document.getElementById('btn-toggle-lookback')?.addEventListener('click', () => {
    state.showLookbackDays = !state.showLookbackDays;
    try { localStorage.setItem('snr_show_lookback_days', state.showLookbackDays ? '1' : '0'); } catch (e) { /* ignore */ }
    renderRosterMatrix();
  });

  document.getElementById('btn-roster-fullscreen')?.addEventListener('click', () => {
    const isNowActive = document.body.classList.contains('roster-focus-fullscreen');
    setRosterFullscreenMode(!isNowActive, { syncBrowser: true });
  });
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.body.classList.contains('roster-focus-fullscreen')) {
      setRosterFullscreenMode(false, { syncBrowser: false });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (document.body.classList.contains('roster-focus-fullscreen') && !document.fullscreenElement && !hasVisibleModalOrPopoverForEsc()) {
      setRosterFullscreenMode(false, { syncBrowser: false });
    }
  });

  document.getElementById('matrix-role-switch')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.role-switch-btn[data-role-view]');
    if (!btn) return;
    const nextView = btn.dataset.roleView;
    if (!['ALL', 'RN', 'PN'].includes(nextView) || state.matrixRoleView === nextView) return;
    state.matrixRoleView = nextView;
    try { localStorage.setItem('snr_matrix_role_view', nextView); } catch (err) { /* ignore */ }
    renderRosterMatrix();
  });

  const setSimulatePendingMode = async (nextVal) => {
    state.simulatePendingMode = Boolean(nextVal);
    try { localStorage.setItem('snr_simulate_pending_mode', state.simulatePendingMode ? '1' : '0'); } catch (e) { /* ignore */ }

    if (state.simulatePendingMode && state.rosterData?.pendingSimulation?.totalPendingCells > 0 && state.matrixRoleView !== 'ALL') {
      const overlayIds = Object.keys(state.rosterData.pendingSimulation.overlayMap || {});
      const matchingCurrentRole = (state.rosterData.staff || []).some(
        s => s.staff_type === state.matrixRoleView && overlayIds.includes(s.staff_id)
      );
      if (!matchingCurrentRole) {
        state.matrixRoleView = 'ALL';
        try { localStorage.setItem('snr_matrix_role_view', 'ALL'); } catch (e) { /* ignore */ }
        showToast('💡 สลับมุมมองเป็น "ทั้งหมด" อัตโนมัติเพื่อให้เห็นช่องคำขอรออนุมัติบนตาราง', 'info');
      }
    }

    renderRosterMatrix();

    if (state.simulatePendingMode) {
      if (state.currentUnitId && state.currentMonth) {
        try { await refreshAllCurrentUnitViews(); } catch (e) { /* ignore */ }
      }
      const firstSimCell = document.querySelector('#roster-tbody td.r-cell.sim-pending-cell');
      if (firstSimCell) firstSimCell.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
  };
  document.getElementById('btn-toggle-simulate-pending')?.addEventListener('click', () => setSimulatePendingMode(!state.simulatePendingMode));
  document.getElementById('btn-sim-close-banner')?.addEventListener('click', () => setSimulatePendingMode(false));

  const simApproveModal = document.getElementById('modal-sim-approve-confirm');
  const closeSimApproveModal = () => { if (simApproveModal) simApproveModal.style.display = 'none'; };
  document.getElementById('btn-close-sim-approve-modal')?.addEventListener('click', closeSimApproveModal);
  document.getElementById('btn-cancel-sim-approve-modal')?.addEventListener('click', closeSimApproveModal);
  simApproveModal?.addEventListener('click', (e) => { if (e.target === simApproveModal) closeSimApproveModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && simApproveModal && simApproveModal.style.display !== 'none') closeSimApproveModal();
  });

  document.getElementById('btn-sim-approve-in-quota')?.addEventListener('click', () => {
    const sim = state.rosterData?.pendingSimulation || {};
    const inQ = Number(sim.inQuotaRequests || 0);
    const waitQ = Number(sim.waitlistRequests || 0);
    if (inQ <= 0) {
      showToast('ไม่มีคำขอในโควตาที่รออนุมัติในเดือนนี้', 'warning');
      return;
    }
    const unitName = state.rosterData?.unit?.unit_name || '';
    const monthLabel = window.SmartNurseUI?.formatThaiMonthLabel
      ? window.SmartNurseUI.formatThaiMonthLabel(state.currentMonth)
      : formatMonthMMYYYY(state.currentMonth);
    const subEl = document.getElementById('sim-approve-modal-sub');
    const kpiEl = document.getElementById('sim-approve-kpi-grid');
    const confirmBtn = document.getElementById('btn-confirm-sim-approve-modal');
    if (subEl) subEl.textContent = `${unitName} • ประจำเดือน ${monthLabel}`;
    if (kpiEl) {
      kpiEl.innerHTML = `
        <div class="publish-kpi-box is-ok">
          <div class="publish-kpi-label">พร้อมอนุมัติลงตาราง (ในโควตา)</div>
          <div class="publish-kpi-val u-color-hex-047857-9740">${inQ} รายการ</div>
          <div class="publish-kpi-sub">เรียงตามคิว FIFO (${Number(sim.totalPendingCells || 0)} ช่องบนตาราง)</div>
        </div>
        <div class="publish-kpi-box ${waitQ > 0 ? 'is-warn' : ''}">
          <div class="publish-kpi-label">คิวสำรอง / เกินโควตา</div>
          <div class="publish-kpi-val" style="color:${waitQ > 0 ? '#c2410c' : '#64748b'};">${waitQ} รายการ</div>
          <div class="publish-kpi-sub">ยังคงสถานะ PENDING ไว้ให้พิจารณาต่อ</div>
        </div>
      `;
    }
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = `ยืนยันอนุมัติ ${inQ} รายการลงตาราง`;
    }
    if (simApproveModal) simApproveModal.style.display = 'flex';
  });

  document.getElementById('btn-confirm-sim-approve-modal')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-confirm-sim-approve-modal');
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/swaps/auto-allocate', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: state.currentUnitId,
          month: state.currentMonth,
          reject_waitlist: false,
          review_note: 'อนุมัติตามโหมดจำลองคำขอในโควตา (FIFO)'
        })
      });
      closeSimApproveModal();
      showToast(`✅ อนุมัติคำขอลงตารางจริงสำเร็จ ${res.approvedCount} รายการ${res.skippedCount > 0 ? ` (ข้ามคิวสำรอง/เกินเกณฑ์ ${res.skippedCount} รายการ)` : ''}`, 'success');
      await refreshAllCurrentUnitViews();
    } catch (err) {
      if (btn) btn.disabled = false;
      showToast(`⛔ ${err.message}`, 'error');
    }
  });
}

function bindMatrixCellInteractionEvents() {
  const matrixTable = document.getElementById('roster-matrix-table');
  matrixTable?.addEventListener('click', (e) => {
    const dayTh = e.target.closest('th.day-th[data-th-date]');
    if (!dayTh) return;
    closeCellContextMenu();
    toggleColGreenHighlight(dayTh.dataset.thDate);
  });

  const tbody = document.getElementById('roster-tbody');
  tbody.addEventListener('click', (e) => {
    if (e.target.closest('.q-step-btn')) return;
    const sumTd = e.target.closest('.sum-filter-cell');
    if (sumTd) {
      closeCellContextMenu();
      toggleRowGreenHighlight(sumTd.dataset.sumStaff, sumTd.dataset.sumFilter);
      return;
    }
    const cellTdEl = e.target.closest('.r-cell');
    if (!cellTdEl) return;

    toggleRowGreenHighlight(cellTdEl.dataset.staff, 'CELL', cellTdEl.dataset.date);

    clearEmptyBrushHintTimer();
    emptyBrushHintTimer = setTimeout(() => {
      emptyBrushHintTimer = null;
      if (!cellCtxState.staffId) {
        showToast('ดับเบิลคลิก ที่ช่องตารางเพื่อเลือกกะ / ล้างช่อง', 'info', { iconHtml: DOUBLE_CLICK_ICON_SVG });
      }
    }, 240);
  });

  tbody.addEventListener('dblclick', (e) => {
    if (e.target.closest('.q-step-btn')) return;
    const sumTd = e.target.closest('.sum-filter-cell');
    if (sumTd) {
      e.preventDefault();
      closeCellContextMenu();
      const staffId = sumTd.dataset.sumStaff;
      const filterType = sumTd.dataset.sumFilter;
      if (staffId && filterType) {
        state.rowHighlight = { staffId, filter: filterType, dateStr: '' };
        applyRowGreenHighlight();
        openSumDetailPopover(staffId, filterType, sumTd, e.clientX, e.clientY);
      }
      return;
    }
    const cellTdEl = e.target.closest('.r-cell');
    if (!cellTdEl) return;
    clearEmptyBrushHintTimer();
    openCellContextMenu(cellTdEl, e.clientX, e.clientY);
  });

  const cellContextMenu = document.getElementById('cell-context-menu');
  if (cellContextMenu) {
    cellContextMenu.addEventListener('click', async (e) => {
      const itemBtn = e.target.closest('.cell-ctx-item[data-ctx-action]');
      if (!itemBtn) return;
      const action = itemBtn.dataset.ctxAction;
      const targetStaffId = cellCtxState.staffId;
      const targetDateStr = cellCtxState.dateStr;
      closeCellContextMenu();
      if (!targetStaffId || !targetDateStr || !action) return;
      await applyBrushToCell(targetStaffId, targetDateStr, action);
    });

    cellContextMenu.addEventListener('keydown', (e) => {
      const items = Array.from(cellContextMenu.querySelectorAll('.cell-ctx-item'));
      if (items.length === 0) return;
      const currentIdx = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(currentIdx + 1) % items.length].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(currentIdx - 1 + items.length) % items.length].focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1].focus();
      }
    });
  }

  document.addEventListener('mousedown', (e) => {
    if (cellCtxState.staffId && !e.target.closest('#cell-context-menu')) closeCellContextMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && cellCtxState.staffId) closeCellContextMenu();
  });
  document.querySelector('.matrix-scroll-wrap')?.addEventListener('scroll', closeCellContextMenu, { passive: true });
  window.addEventListener('scroll', closeCellContextMenu, { passive: true });
  window.addEventListener('resize', closeCellContextMenu, { passive: true });
  window.RosterPopoversModule?.bindMatrixHoverTooltips();
}

function renderPublishModalBody(preview, publishModalState) {
  const subEl = document.getElementById('publish-modal-subtitle');
  const kpiEl = document.getElementById('publish-kpi-strip');
  const warnEl = document.getElementById('publish-critical-warn');
  const optBox = document.getElementById('publish-options-box');
  const unappBox = document.getElementById('publish-unapproved-box');
  const tableWrap = document.getElementById('publish-table-wrap');
  const tbody = document.getElementById('publish-preview-tbody');
  const noPendingEl = document.getElementById('publish-no-pending-note');
  const confirmBtn = document.getElementById('btn-confirm-publish-modal');
  const autoCheck = document.getElementById('pub-auto-approve-check');
  const autoLabel = document.getElementById('pub-auto-approve-label');
  const unappTitle = document.getElementById('publish-unapproved-title');
  const rejectInput = document.getElementById('pub-reject-reason-input');

  const monthLabel = window.SmartNurseUI?.formatThaiMonthLabel
    ? window.SmartNurseUI.formatThaiMonthLabel(preview.month)
    : preview.month;
  if (subEl) {
    subEl.textContent = `${preview.unitName || ''} • ประจำเดือน ${monthLabel} (คำขอรออนุมัติทั้งหมด ${preview.totalPendingCount || 0} รายการ)`;
  }

  const activeSelectedCount = publishModalState.selectedEligibleIds.size;
  const isSafe = Boolean(preview.safety?.isSafeToPublish);
  const critCount = Number(preview.safety?.afterCriticalCount || 0);
  const hrsImp = preview.hoursImpact || {};

  if (kpiEl) {
    kpiEl.innerHTML = `
      <div class="publish-kpi-box ${activeSelectedCount > 0 ? 'is-ok' : ''}">
        <div class="publish-kpi-label">พร้อมอนุมัติลงตารางอัตโนมัติ</div>
        <div class="publish-kpi-val">${activeSelectedCount} รายการ</div>
        <div class="publish-kpi-sub">ไม่ทับช่องเดิม • อยู่ในโควตา &amp; ผ่านกฎเหล็ก</div>
      </div>
      <div class="publish-kpi-box ${preview.blockedCount > 0 ? 'is-warn' : ''}">
        <div class="publish-kpi-label">ขัดตาราง / เกินโควตา / แลกเวร</div>
        <div class="publish-kpi-val">${preview.blockedCount || 0} รายการ</div>
        <div class="publish-kpi-sub">ป้องกันการเขียนทับตารางที่จัดไว้ 100%</div>
      </div>
      <div class="publish-kpi-box ${isSafe ? 'is-ok' : 'is-bad'}">
        <div class="publish-kpi-label">ผลตรวจความปลอดภัย &amp; ชั่วโมงทำงาน</div>
        <div class="publish-kpi-val">${isSafe ? 'ผ่านเกณฑ์ (0 วิกฤต)' : `พบจุดวิกฤต ${critCount} จุด`}</div>
        <div class="publish-kpi-sub">ครบเกณฑ์ขั้นต่ำสุทธิ (${hrsImp.standardMonthlyHours || 0} ชม.): ${hrsImp.beforeFullHoursCount || 0} → ${hrsImp.afterFullHoursCount || 0} คน</div>
      </div>
    `;
  }

  if (warnEl) {
    if (!isSafe && Array.isArray(preview.safety?.criticalViolations)) {
      const topList = preview.safety.criticalViolations.slice(0, 5)
        .map(v => `<li>${esc(v.message || v.code)}</li>`).join('');
      warnEl.innerHTML = `<strong>ไม่สามารถประกาศตารางได้:</strong> พบข้อผิดพลาดระดับวิกฤต ${critCount} จุด<ul>${topList}</ul>`;
      warnEl.style.display = 'block';
    } else {
      warnEl.style.display = 'none';
      warnEl.innerHTML = '';
    }
  }

  if (confirmBtn) {
    confirmBtn.disabled = !isSafe || publishModalState.isSubmitting;
    confirmBtn.textContent = (autoCheck?.checked && activeSelectedCount > 0)
      ? `ยืนยันอนุมัติ ${activeSelectedCount} คำขอ & ประกาศตาราง`
      : 'ยืนยันประกาศตารางเวร';
  }

  const hasPending = Number(preview.totalPendingCount || 0) > 0;
  if (noPendingEl) noPendingEl.style.display = hasPending ? 'none' : 'block';
  if (optBox) optBox.style.display = hasPending ? 'flex' : 'none';
  if (tableWrap) tableWrap.style.display = hasPending ? 'block' : 'none';
  if (!hasPending) return;

  if (autoLabel) autoLabel.textContent = `อนุมัติและลงตารางอัตโนมัติสำหรับคำขอค้างที่ผ่านเกณฑ์ (${preview.eligibleCount} รายการ)`;
  if (autoCheck) {
    autoCheck.disabled = preview.eligibleCount === 0;
    if (preview.eligibleCount === 0) autoCheck.checked = false;
  }

  const deselectedCount = Math.max(0, preview.eligibleCount - activeSelectedCount);
  const remainingForAction = (preview.blockedCount || 0) + deselectedCount;
  if (unappBox) unappBox.style.display = remainingForAction > 0 ? 'flex' : 'none';
  if (unappTitle) unappTitle.textContent = `การจัดการคำขอที่เหลือ (${remainingForAction} รายการ — ขัดตาราง / เกินโควตา / ไม่ได้เลือก):`;
  if (rejectInput && !rejectInput.value.trim()) {
    rejectInput.value = preview.defaultRejectReason || window.SmartNurseUI?.getRuntimePolicy?.()?.systemNotes?.publishAutoRejectReason || '';
  }

  const actionVal = document.querySelector('input[name="pub-unapproved-action"]:checked')?.value || 'REJECT_WITH_REASON';
  const reasonWrap = document.getElementById('publish-reject-reason-wrap');
  if (reasonWrap) reasonWrap.style.display = actionVal === 'REJECT_WITH_REASON' ? 'block' : 'none';

  const formatDateSpan = (item) => {
    const startDateText = window.SmartNurseUI?.formatDMY ? window.SmartNurseUI.formatDMY(item.requester_date) : item.requester_date;
    if (!item.requester_end_date || item.requester_end_date === item.requester_date) return startDateText;
    const e = window.SmartNurseUI?.formatDMY ? window.SmartNurseUI.formatDMY(item.requester_end_date) : item.requester_end_date;
    return `${startDateText} – ${e}`;
  };
  const typeLabel = (item) => {
    if (item.request_type === 'SHIFT_BOOKING') return `จองเวร ${esc(item.requester_shift_code || '')}`;
    if (item.request_type === 'SWAP') return `แลกเวร (${esc(item.requester_shift_code || '')})`;
    return `ขอหยุด ${esc(item.requester_shift_code || 'OFF')}`;
  };
  const badgeForBlocked = (item) => {
    if (item.reason_code === 'EXISTING_CELL_CONFLICT') return '<span class="publish-badge is-conflict">ขัดกับตารางที่จัด</span>';
    if (item.reason_code === 'SWAP_REQUIRES_MANUAL_REVIEW') return '<span class="publish-badge is-swap">คำขอแลกเวร (SWAP)</span>';
    return '<span class="publish-badge is-waitlist">เกินโควตา / ผิดกฎ</span>';
  };

  if (tbody) {
    const eligibleRows = (preview.eligibleItems || []).map(item => {
      const checked = publishModalState.selectedEligibleIds.has(item.swap_id);
      return `
        <tr>
          <td class="u-text-align-center-91a8">
            <input type="checkbox" class="pub-eligible-item-check" data-swap-id="${esc(item.swap_id)}" ${checked ? 'checked' : ''} ${autoCheck?.checked ? '' : 'disabled'} />
          </td>
          <td><strong>${esc(item.requester_name)}</strong>${item.requester_staff_type ? `<small class="u-color-hex-64748b-0640"> (${esc(item.requester_staff_type)})</small>` : ''}</td>
          <td>${esc(formatDateSpan(item))}</td>
          <td class="u-text-align-center-91a8"><strong>${typeLabel(item)}</strong></td>
          <td><span class="publish-badge is-ok">พร้อมอนุมัติ</span><div class="u-font-size-11-5px-1ca9 u-color-hex-475569-0c43 u-margin-top-2px-7a21">${esc(item.note_th || '')}</div></td>
        </tr>`;
    }).join('');

    const blockedRows = (preview.blockedItems || []).map(item => `
      <tr class="is-blocked">
        <td class="u-text-align-center-91a8 u-color-hex-94a3b8-5dcd">—</td>
        <td><strong>${esc(item.requester_name)}</strong>${item.requester_staff_type ? `<small class="u-color-hex-64748b-0640"> (${esc(item.requester_staff_type)})</small>` : ''}</td>
        <td>${esc(formatDateSpan(item))}</td>
        <td class="u-text-align-center-91a8"><strong>${typeLabel(item)}</strong></td>
        <td>${badgeForBlocked(item)}<div class="u-font-size-11-5px-1ca9 u-color-hex-78350f-f02f u-margin-top-2px-7a21">${esc(item.reason_th || '')}</div></td>
      </tr>`).join('');

    tbody.innerHTML = eligibleRows + blockedRows;
  }

  const selectAllEl = document.getElementById('pub-select-all-eligible');
  if (selectAllEl) {
    selectAllEl.checked = preview.eligibleCount > 0 && activeSelectedCount === preview.eligibleCount;
    selectAllEl.disabled = preview.eligibleCount === 0 || !autoCheck?.checked;
  }
}

function bindPublishRosterModalEvents() {
  const publishModalState = {
    preview: null,
    selectedEligibleIds: new Set(),
    isSubmitting: false
  };
  const closePublishRosterModal = () => {
    const modal = document.getElementById('modal-publish-roster');
    if (modal) modal.style.display = 'none';
    publishModalState.isSubmitting = false;
  };

  document.getElementById('btn-publish-roster').addEventListener('click', async () => {
    const modal = document.getElementById('modal-publish-roster');
    try {
      const preview = await api('/api/roster/publish/preview', {
        method: 'POST',
        body: JSON.stringify({ unitId: state.currentUnitId, month: state.currentMonth })
      });
      publishModalState.preview = preview;
      publishModalState.selectedEligibleIds = new Set((preview.eligibleItems || []).map(i => i.swap_id));
      publishModalState.isSubmitting = false;

      const autoCheck = document.getElementById('pub-auto-approve-check');
      if (autoCheck) autoCheck.checked = (preview.eligibleCount || 0) > 0;
      const defaultRadio = document.querySelector('input[name="pub-unapproved-action"][value="REJECT_WITH_REASON"]');
      if (defaultRadio) defaultRadio.checked = true;
      const rejectInput = document.getElementById('pub-reject-reason-input');
      if (rejectInput) {
        rejectInput.value = preview.defaultRejectReason || window.SmartNurseUI?.getRuntimePolicy?.()?.systemNotes?.publishAutoRejectReason || '';
      }

      renderPublishModalBody(preview, publishModalState);
      if (modal) modal.style.display = 'flex';
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

  document.getElementById('btn-close-publish-modal')?.addEventListener('click', closePublishRosterModal);
  document.getElementById('modal-publish-roster')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-publish-roster') closePublishRosterModal();
  });
  document.addEventListener('keydown', (e) => {
    const modal = document.getElementById('modal-publish-roster');
    if (e.key === 'Escape' && modal && modal.style.display !== 'none') closePublishRosterModal();
  });

  document.getElementById('pub-auto-approve-check')?.addEventListener('change', () => {
    if (publishModalState.preview) renderPublishModalBody(publishModalState.preview, publishModalState);
  });
  document.getElementById('pub-select-all-eligible')?.addEventListener('change', (e) => {
    const preview = publishModalState.preview;
    if (!preview) return;
    if (e.target.checked) publishModalState.selectedEligibleIds = new Set((preview.eligibleItems || []).map(i => i.swap_id));
    else publishModalState.selectedEligibleIds.clear();
    renderPublishModalBody(preview, publishModalState);
  });
  document.getElementById('publish-preview-tbody')?.addEventListener('change', (e) => {
    const checkboxEl = e.target.closest('.pub-eligible-item-check');
    if (!checkboxEl || !publishModalState.preview) return;
    if (checkboxEl.checked) publishModalState.selectedEligibleIds.add(checkboxEl.dataset.swapId);
    else publishModalState.selectedEligibleIds.delete(checkboxEl.dataset.swapId);
    renderPublishModalBody(publishModalState.preview, publishModalState);
  });
  document.querySelectorAll('input[name="pub-unapproved-action"]').forEach(r => {
    r.addEventListener('change', () => {
      const wrap = document.getElementById('publish-reject-reason-wrap');
      if (wrap) wrap.style.display = r.value === 'REJECT_WITH_REASON' && r.checked ? 'block' : 'none';
    });
  });

  document.getElementById('btn-confirm-publish-modal')?.addEventListener('click', async () => {
    const preview = publishModalState.preview;
    if (!preview || publishModalState.isSubmitting) return;
    const confirmBtn = document.getElementById('btn-confirm-publish-modal');
    const autoCheck = document.getElementById('pub-auto-approve-check');
    const actionVal = document.querySelector('input[name="pub-unapproved-action"]:checked')?.value || 'KEEP_PENDING';
    const rejectReason = String(document.getElementById('pub-reject-reason-input')?.value || '').trim();
    const hasPending = Number(preview.totalPendingCount || 0) > 0;
    const autoApprovePending = hasPending && Boolean(autoCheck?.checked || actionVal === 'REJECT_WITH_REASON');
    const selectedApproveSwapIds = autoCheck?.checked ? Array.from(publishModalState.selectedEligibleIds) : [];

    publishModalState.isSubmitting = true;
    if (confirmBtn) confirmBtn.disabled = true;

    try {
      const res = await api('/api/roster/publish', {
        method: 'POST',
        body: JSON.stringify({
          unitId: state.currentUnitId,
          month: state.currentMonth,
          autoApprovePending,
          selectedApproveSwapIds,
          unapprovedAction: hasPending ? actionVal : 'KEEP_PENDING',
          rejectReason,
          rejectIncludeSwaps: false
        })
      });

      closePublishRosterModal();
      if (state.simulatePendingMode) {
        state.simulatePendingMode = false;
        try { localStorage.setItem('snr_simulate_pending_mode', '0'); } catch (err) { /* ignore */ }
      }
      state.rosterData = res;
      renderRosterMatrix();
      renderTopKpis();
      renderSafetyBanner();

      const sync = res.publishSyncSummary;
      const syncMsg = sync
        ? ` (อนุมัติคำขอค้าง ${sync.approvedCount} รายการ${sync.rejectedCount > 0 ? ` • ปฏิเสธ ${sync.rejectedCount} รายการ` : ''})`
        : '';
      showToast(`✅ อนุมัติและประกาศใช้ตารางเวรอย่างเป็นทางการเรียบร้อยแล้ว${syncMsg}`, 'success');
      await Promise.all([loadSwapsList(), loadAuditLogs()]);
    } catch (err) {
      publishModalState.isSubmitting = false;
      if (confirmBtn) confirmBtn.disabled = false;
      showToast(`⛔ ${err.message}`, 'error');
    }
  });
}

async function downloadPayrollDocxReport({ scope = 'unit' } = {}) {
  try {
    const unitId = state.currentUnitId || state.units?.[0]?.unit_id || '';
    const monthStr = state.currentMonth || '';
    const qs = new URLSearchParams();
    if (unitId) qs.set('unitId', unitId);
    if (monthStr) qs.set('month', monthStr);
    qs.set('scope', scope);

    const headers = {};
    if (state.authToken) headers.Authorization = `Bearer ${state.authToken}`;
    showToast('กำลังสร้างไฟล์รายงาน Word (.docx)...', 'info');
    const res = await fetch(`/api/reports/payroll/docx?${qs.toString()}`, { headers });
    if (!res.ok) {
      let errMsg = `ไม่สามารถส่งออกรายงาน .docx ได้ (${res.status})`;
      try {
        const j = await res.json();
        if (j?.message) errMsg = j.message;
      } catch (e) { /* ignore */ }
      throw new Error(errMsg);
    }
    const blob = await res.blob();
    const unitObj = (state.units || []).find(u => u.unit_id === unitId);
    const unitSlug = scope === 'all' ? 'รวมทุกแผนก' : (unitObj?.unit_name || unitObj?.unit_code || unitId || 'ward');
    const fileName = `สรุปการเข้ากะและค่าตอบแทน_${unitSlug}_${monthStr || 'monthly'}.docx`;

    window.SmartNurseUI.triggerBlobDownloadWithRevoke(blob, fileName);
    showToast(`📄 ดาวน์โหลดไฟล์ ${fileName} เรียบร้อยแล้ว`, 'success');
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
}

function bindExportSafetyAndDailyEvents() {
  document.getElementById('btn-toggle-clear-pwd')?.addEventListener('click', () => {
    const pwdEl = document.getElementById('clear-roster-password');
    const btn = document.getElementById('btn-toggle-clear-pwd');
    if (!pwdEl || !btn) return;
    const isPwd = pwdEl.type === 'password';
    pwdEl.type = isPwd ? 'text' : 'password';
    btn.textContent = isPwd ? '🙈' : '👁️';
    pwdEl.focus();
  });

  document.getElementById('form-clear-roster')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pwdEl = document.getElementById('clear-roster-password');
    const errEl = document.getElementById('clear-roster-error');
    const submitBtn = document.getElementById('btn-confirm-clear-roster');
    const confirmPassword = String(pwdEl?.value || '').trim();
    if (!confirmPassword) {
      if (errEl) {
        errEl.textContent = '⚠️ กรุณากรอกรหัสผ่านก่อนกดตกลง';
        errEl.style.display = 'block';
      }
      pwdEl?.focus();
      return;
    }

    if (errEl) {
      errEl.style.display = 'none';
      errEl.textContent = '';
    }
    if (submitBtn) submitBtn.disabled = true;

    try {
      if (typeof state.pendingConfirmPasswordAction === 'function') {
        await state.pendingConfirmPasswordAction(confirmPassword);
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = `⛔ ${err.message}`;
        errEl.style.display = 'block';
      }
      pwdEl?.select();
      pwdEl?.focus();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  const exportWrap = document.getElementById('export-dropdown-wrap');
  const exportMenuBtn = document.getElementById('btn-export-menu');
  const safetyWrap = document.getElementById('safety-dropdown-wrap');
  const safetyMenuBtn = document.getElementById('btn-safety-menu');
  const closeExportMenu = () => {
    if (!exportWrap) return;
    exportWrap.classList.remove('open');
    if (exportMenuBtn) exportMenuBtn.setAttribute('aria-expanded', 'false');
  };
  const closeSafetyMenu = () => {
    if (!safetyWrap) return;
    safetyWrap.classList.remove('open');
    if (safetyMenuBtn) safetyMenuBtn.setAttribute('aria-expanded', 'false');
  };
  if (exportMenuBtn && exportWrap) {
    exportMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !exportWrap.classList.contains('open');
      if (willOpen) closeSafetyMenu();
      exportWrap.classList.toggle('open', willOpen);
      exportMenuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
    document.addEventListener('click', (e) => { if (!exportWrap.contains(e.target)) closeExportMenu(); });
  }
  if (safetyMenuBtn && safetyWrap) {
    safetyMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !safetyWrap.classList.contains('open');
      if (willOpen) closeExportMenu();
      safetyWrap.classList.toggle('open', willOpen);
      safetyMenuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
    document.addEventListener('click', (e) => { if (!safetyWrap.contains(e.target)) closeSafetyMenu(); });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeExportMenu();
      closeSafetyMenu();
    }
  });

  document.getElementById('btn-export-csv').addEventListener('click', () => { closeExportMenu(); exportMonthlyCsv(); });
  document.getElementById('btn-export-docx')?.addEventListener('click', () => { closeExportMenu(); downloadPayrollDocxReport({ scope: 'unit' }); });
  document.getElementById('btn-print-roster').addEventListener('click', () => { closeExportMenu(); window.print(); });

  document.getElementById('input-daily-date').addEventListener('change', (e) => {
    state.dailyBoardDate = e.target.value;
    loadDailyDutyBoard();
  });
  document.getElementById('btn-daily-today').addEventListener('click', () => {
    state.dailyBoardDate = state.todayDate;
    document.getElementById('input-daily-date').value = state.todayDate;
    loadDailyDutyBoard();
  });
}

function bindCellAdhocModalEvents() {
  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.close === 'modal-staff') closeSkillsDropdown();
      document.getElementById(btn.dataset.close).style.display = 'none';
    });
  });

  const onCellBadgeColorPick = (e) => {
    const val = e.target.value;
    e.target.dataset.customized = '1';
    e.target.dataset.reset = '0';
    const hexLbl = document.getElementById('cell-badge-color-hex');
    if (hexLbl) hexLbl.textContent = val;
  };
  document.getElementById('cell-badge-color')?.addEventListener('input', onCellBadgeColorPick);
  document.getElementById('cell-badge-color')?.addEventListener('change', onCellBadgeColorPick);

  document.getElementById('btn-reset-cell-color')?.addEventListener('click', () => {
    const code = document.getElementById('cell-shift-code')?.value || 'D';
    const defColor = state.shiftMap?.[code]?.badge_color || '#0d9488';
    const safeColor = /^#[0-9a-fA-F]{6}$/.test(defColor) ? defColor : '#0d9488';
    const colorInp = document.getElementById('cell-badge-color');
    const hexLbl = document.getElementById('cell-badge-color-hex');
    if (colorInp) {
      colorInp.value = safeColor;
      colorInp.dataset.customized = '0';
      colorInp.dataset.reset = '1';
    }
    if (hexLbl) hexLbl.textContent = `${safeColor} (มาตรฐาน)`;
  });

  document.getElementById('cell-start-time')?.addEventListener('input', updateCellDurationPreview);
  document.getElementById('cell-start-time')?.addEventListener('change', updateCellDurationPreview);
  document.getElementById('cell-end-time')?.addEventListener('input', updateCellDurationPreview);
  document.getElementById('cell-end-time')?.addEventListener('change', updateCellDurationPreview);
  document.getElementById('btn-clear-cell-time')?.addEventListener('click', () => {
    const startInputEl = document.getElementById('cell-start-time');
    const e = document.getElementById('cell-end-time');
    if (startInputEl) startInputEl.value = '';
    if (e) e.value = '';
    updateCellDurationPreview();
  });

  document.getElementById('form-cell-modal').addEventListener('submit', async (e) => {
    e.preventDefault();
    const staffId = document.getElementById('cell-staff-id').value;
    const workDate = document.getElementById('cell-work-date').value;
    const existingCell = state.rosterData?.evaluation?.cellMap?.[staffId]?.[workDate] || null;
    const customStartTime = String(document.getElementById('cell-start-time')?.value || '').trim();
    const customEndTime = String(document.getElementById('cell-end-time')?.value || '').trim();
    if ((customStartTime && !customEndTime) || (!customStartTime && customEndTime)) {
      showToast('กรุณาระบุทั้งเวลาเริ่มและเวลาสิ้นสุดให้ครบถ้วน (หรือกด "ล้างเวลา")', 'warning');
      return;
    }
    const shiftCode = (customStartTime && customEndTime)
      ? inferShiftCodeFromTimeRange(customStartTime, customEndTime)
      : String(existingCell?.shift_code || '').trim();
    if (!shiftCode) {
      showToast('กรุณาระบุช่วงเวลา (Ad-Hoc) เพื่อคำนวณฐานกะและชั่วโมงทำงาน', 'warning');
      return;
    }
    const preservedRole = (existingCell?.duty_role && existingCell.duty_role !== 'NONE' && existingCell.shift_code === shiftCode)
      ? existingCell.duty_role
      : undefined;
    const colorInp = document.getElementById('cell-badge-color');
    const badgeColor = (colorInp && colorInp.dataset.reset !== '1' && /^#[0-9a-fA-F]{6}$/.test(colorInp.value))
      ? colorInp.value
      : '';
    const payload = {
      unit_id: state.currentUnitId,
      staff_id: staffId,
      work_date: workDate,
      shift_code: shiftCode,
      ...(preservedRole ? { duty_role: preservedRole, explicit_role: true } : {}),
      assigned_zone: document.getElementById('cell-zone').value,
      is_overtime: Boolean(existingCell?.is_overtime && existingCell?.shift_code === shiftCode),
      ot_in_quota: Boolean(existingCell?.ot_in_quota && existingCell?.shift_code === shiftCode),
      note: document.getElementById('cell-note').value,
      badge_color: badgeColor,
      custom_start_time: customStartTime,
      custom_end_time: customEndTime,
      is_adhoc: true
    };
    try {
      const saveRes = await api('/api/roster/cell', { method: 'POST', body: JSON.stringify(payload) });
      const savedCell = saveRes?.evaluation?.cellMap?.[staffId]?.[workDate] || null;
      const missingAdhocBackend = Boolean(
        savedCell && (
          (badgeColor && !savedCell.badge_color) ||
          (customStartTime && !savedCell.custom_start_time) ||
          savedCell.is_adhoc === undefined
        )
      );
      document.getElementById('modal-cell').style.display = 'none';
      if (missingAdhocBackend) {
        showToast('⚠️ บันทึกช่องแล้ว แต่เซิร์ฟเวอร์ยังเป็นเวอร์ชันเก่า (สี/ช่วงเวลา Ad-Hoc ยังไม่ถูกเก็บ) กรุณาปิดแล้วเปิดเซิร์ฟเวอร์ใหม่ครับ', 'warning');
      } else {
        showToast('บันทึกข้อมูลช่องตารางเวร (Ad-Hoc) เรียบร้อยแล้ว', 'success');
      }
      await refreshAllCurrentUnitViews();
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });
}

function bindEvents() {
  if (state._eventsBound) return;
  state._eventsBound = true;
  bindNavigationAndMonthEvents();
  bindViewFilterAndSimEvents();
  bindMatrixCellInteractionEvents();
  bindPublishRosterModalEvents();
  bindExportSafetyAndDailyEvents();
  bindCellAdhocModalEvents();
  window.SwapQueueUiModule?.bindEvents();
  window.StaffAccountsUiModule?.bindEvents();
  window.UnitsShiftsMasterUiModule?.bindEvents();
}

function renderMealGroupSelectors() {
  window.CompensationUiModule?.renderMealGroupSelectors();
}

function renderMealGroupsTable() {
  window.CompensationUiModule?.renderMealGroupsTable();
}

function renderHolidaysModalTable() {
  window.HolidaysAuditsModule?.renderHolidaysModalTable();
}

function openConfirmPasswordModal({ title, warnText, targetInfo, submitLabel, onConfirm }) {
  state.pendingConfirmPasswordAction = onConfirm;
  const titleEl = document.getElementById('modal-clear-roster-title');
  const warnEl = document.getElementById('clear-roster-warn-text');
  const infoEl = document.getElementById('clear-roster-target-info');
  const submitEl = document.getElementById('btn-confirm-clear-roster');
  const pwdEl = document.getElementById('clear-roster-password');
  const errEl = document.getElementById('clear-roster-error');
  const toggleBtn = document.getElementById('btn-toggle-clear-pwd');

  if (titleEl) titleEl.textContent = title;
  if (warnEl) warnEl.textContent = warnText;
  if (infoEl) infoEl.textContent = targetInfo;
  if (submitEl) submitEl.textContent = submitLabel;
  if (pwdEl) {
    pwdEl.value = '';
    pwdEl.type = 'password';
  }
  if (toggleBtn) toggleBtn.textContent = '👁️';
  if (errEl) {
    errEl.style.display = 'none';
    errEl.textContent = '';
  }
  document.getElementById('modal-clear-roster').style.display = 'flex';
  setTimeout(() => pwdEl?.focus(), window.SmartNurseUI.UI_TIMINGS.FOCUS_DELAY_MS);
}

async function openAssignUnitStaffModal() {
  return window.StaffAccountsUiModule?.openAssignUnitStaffModal();
}

async function openMyProfileModal() {
  return window.StaffAccountsUiModule?.openMyProfileModal();
}

async function saveHorizonPolicySettings(scope = 'ALL') {
  return window.StaffAccountsUiModule?.saveHorizonPolicySettings(scope);
}

async function loadHorizonPolicyCard() {
  return window.StaffAccountsUiModule?.loadHorizonPolicyCard();
}

async function openAdminAccountsModal() {
  return window.StaffAccountsUiModule?.openAdminAccountsModal();
}

function updateRulesPopoverMonthlyHours(rosterData = state.rosterData) {
  window.RosterPopoversModule?.updateRulesPopoverMonthlyHours(rosterData);
}

function closeSumDetailPopover() {
  window.RosterPopoversModule?.closeSumDetailPopover();
}

function openSumDetailPopover(staffId, focusFilter, anchorEl, clientX, clientY) {
  window.RosterPopoversModule?.openSumDetailPopover(staffId, focusFilter, anchorEl, clientX, clientY);
}

function refreshOpenSumDetailPopover() {
  window.RosterPopoversModule?.refreshOpenSumDetailPopover();
}

function bindAuthGateEvents() {
  document.getElementById('form-auth-setup')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('auth-setup-error');
    const pwd = document.getElementById('setup-password').value;
    const pwd2 = document.getElementById('setup-password-confirm').value;
    if (pwd !== pwd2) {
      if (errEl) {
        errEl.textContent = 'รหัสผ่านทั้งสองช่องไม่ตรงกัน';
        errEl.style.display = 'block';
      }
      return;
    }
    if (errEl) errEl.style.display = 'none';
    const btn = document.getElementById('btn-auth-setup-submit');
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({
          hospital_name: document.getElementById('setup-hospital-name').value.trim(),
          display_name: document.getElementById('setup-display-name').value.trim(),
          username: document.getElementById('setup-username').value.trim(),
          pin: document.getElementById('setup-pin').value.trim(),
          password: pwd
        })
      });
      state.authToken = res.session?.token || '';
      AuthSession.persistSession(state.authToken, res.user);
      state.currentUser = res.user;
      await initAuthGate();
      showToast('สร้างบัญชี Super Admin สำเร็จ ยินดีต้อนรับเข้าสู่ระบบครับ', 'success');
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.style.display = 'block';
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById('form-auth-login')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('auth-login-error');
    if (errEl) errEl.style.display = 'none';
    const btn = document.getElementById('btn-auth-login-submit');
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: document.getElementById('auth-login-username').value.trim(),
          password: document.getElementById('auth-login-password').value
        })
      });
      if (SELF_SERVICE_ROLES.has(res.user?.rbac_role)) {
        state.authToken = res.session?.token || '';
        AuthSession.persistSession(state.authToken, res.user);
        window.location.replace('/nurse');
        return;
      }
      state.authToken = res.session?.token || '';
      AuthSession.persistSession(state.authToken, res.user);
      state.currentUser = res.user;
      document.getElementById('auth-login-password').value = '';
      await initAuthGate();
      showToast(`ยินดีต้อนรับ ${res.user.display_name}`, 'success');
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.style.display = 'block';
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById('btn-user-avatar-menu')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const wrap = document.getElementById('user-avatar-menu-wrap');
    const trigger = document.getElementById('btn-user-avatar-menu');
    if (!wrap) return;
    const willOpen = !wrap.classList.contains('open');
    wrap.classList.toggle('open', willOpen);
    if (trigger) trigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  });

  document.addEventListener('click', (e) => {
    const wrap = document.getElementById('user-avatar-menu-wrap');
    if (wrap && wrap.classList.contains('open') && !wrap.contains(e.target)) {
      closeUserAvatarMenu();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeUserAvatarMenu();
  });

  document.getElementById('btn-open-accounts-modal')?.addEventListener('click', () => {
    closeUserAvatarMenu();
  });

  document.getElementById('btn-uam-upload-avatar')?.addEventListener('click', () => {
    if (!state.currentUser?.auth_id) {
      showToast('กรุณาเข้าสู่ระบบด้วยบัญชีผู้ใช้งานรายบุคคลเพื่อเปลี่ยนรูปโปรไฟล์', 'error');
      return;
    }
    const fileInp = document.getElementById('uam-avatar-file-input');
    if (fileInp) {
      fileInp.value = '';
      fileInp.click();
    }
  });

  document.getElementById('uam-avatar-file-input')?.addEventListener('change', async (e) => {
    const file = e.target?.files?.[0];
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) {
      showToast('รองรับเฉพาะไฟล์รูปภาพ PNG, JPEG หรือ WebP เท่านั้น', 'error');
      return;
    }
    const maxBytes = window.SmartNurseUI?.AVATAR_POLICY?.MAX_UPLOAD_FILE_BYTES || (5 * 1024 * 1024);
    if (file.size > maxBytes) {
      showToast('ไฟล์รูปภาพใหญ่เกินไป (สูงสุด 5 MB)', 'error');
      return;
    }
    try {
      const dataUrl = await compressAvatarFileToDataUrl(file);
      const res = await api('/api/auth/me/avatar', {
        method: 'PUT',
        body: JSON.stringify({ avatar_data_url: dataUrl })
      });
      if (state.currentUser) {
        state.currentUser.avatar_data_url = res?.avatar_data_url || dataUrl;
      }
      renderLoggedInUserBadge();
      showToast('อัปเดตรูปโปรไฟล์เรียบร้อยแล้ว', 'success');
    } catch (err) {
      showToast(`อัปโหลดรูปโปรไฟล์ไม่สำเร็จ: ${err.message}`, 'error');
    }
  });

  document.getElementById('btn-uam-remove-avatar')?.addEventListener('click', async () => {
    try {
      await api('/api/auth/me/avatar', { method: 'DELETE' });
      if (state.currentUser) state.currentUser.avatar_data_url = '';
      renderLoggedInUserBadge();
      showToast('ลบรูปโปรไฟล์เรียบร้อยแล้ว', 'success');
    } catch (err) {
      showToast(`ลบรูปโปรไฟล์ไม่สำเร็จ: ${err.message}`, 'error');
    }
  });

  document.getElementById('uam-btn-login-alerts')?.addEventListener('click', () => {
    closeUserAvatarMenu();
    switchMainTab('attendance-master');
    setTimeout(() => {
      const card = document.getElementById('card-login-email-alert-policy');
      if (card) {
        const body = card.querySelector('.att-master-sec-body');
        const toggleBtn = card.querySelector('[data-att-sec-toggle]');
        if (body) body.hidden = false;
        card.classList.add('is-expanded');
        if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, window.SmartNurseUI.UI_TIMINGS.MENU_SCROLL_DELAY_MS);
  });

  document.getElementById('uam-btn-audits')?.addEventListener('click', () => {
    closeUserAvatarMenu();
    switchMainTab('audits');
  });

  document.getElementById('btn-auth-logout')?.addEventListener('click', async () => {
    closeUserAvatarMenu();
    await AuthSession.logout(state.authToken);
    state.authToken = '';
    state.currentUser = null;
    await initAuthGate(true);
    showToast('ออกจากระบบเรียบร้อยแล้ว', 'info');
  });

  window.StaffAccountsUiModule?.bindAuthAccountEvents();
}

window.addEventListener('DOMContentLoaded', () => {
  window.RosterPopoversModule?.init({
    getState: () => state,
    isCellCtxOpen: () => Boolean(cellCtxState.staffId),
    switchMainTab
  });
  window.RosterMatrixRendererModule?.init({
    getState: () => state,
    closeCellContextMenu,
    computeCustomTimeRangeDuration,
    getShiftPillVisual,
    isOffOrLeaveShiftCode,
    builtinShiftChipCodes: BUILTIN_SHIFT_CHIP_CODES,
    fmtRange,
    applyRowGreenHighlight,
    applyColGreenHighlight,
    updateRulesPopoverMonthlyHours,
    refreshOpenSumDetailPopover
  });
  window.UnitsShiftsMasterUiModule?.init({
    api,
    showToast,
    getState: () => state,
    brushDisplayLabels: BRUSH_DISPLAY_LABELS,
    getUnitVisualMeta,
    fmtRange,
    renderUnitSelectors,
    refreshAllCurrentUnitViews
  });
  window.SwapQueueUiModule?.init({
    api,
    showToast,
    getState: () => state,
    fmtRange,
    applyAdvanceHorizonBounds,
    refreshAllCurrentUnitViews,
    loadAuditLogs
  });
  window.StaffAccountsUiModule?.init({
    api,
    showToast,
    getState: () => state,
    switchMainTab,
    renderTopKpis,
    renderSafetyBanner,
    renderRosterMatrix,
    renderLoggedInUserBadge,
    applyAdvanceHorizonBounds,
    updateRulesPopoverMonthlyHours,
    refreshAllCurrentUnitViews,
    renderExtraWorkShiftRateInputs,
    renderCompensationFormulaGuides,
    renderShiftMasterTable
  });
  window.WorkforcePlannerModule?.init({
    api,
    esc,
    showToast,
    getState: () => state,
    formatThaiMonthLabel
  });
  window.AttendanceReconcileModule?.init({
    api,
    esc,
    showToast,
    getState: () => state,
    formatThaiMonthLabel,
    switchMainTab,
    saveHorizonPolicy: saveHorizonPolicySettings,
    saveAutoApprovePolicy: (opts) => window.SwapQueueUiModule?.saveAutoApprovePolicyFromUi?.(opts)
  });
  window.DashboardOverviewModule?.init({
    api,
    esc,
    showToast,
    getState: () => state,
    formatThaiMonthLabel,
    formatDMY,
    formatDateTimeDMY,
    switchMainTab,
    navigateToTarget: ({ tabName, unitId, monthStr } = {}) => {
      const targetTab = tabName || 'matrix';
      let unitChanged = false;
      if (unitId && state.units.some(u => u.unit_id === unitId)) {
        if (state.currentUnitId !== unitId) {
          state.currentUnitId = unitId;
          unitChanged = true;
        }
        renderUnitSelectors();
      }
      if (monthStr && /^\d{4}-\d{2}$/.test(monthStr)) {
        if ((targetTab === 'matrix' || targetTab === 'daily') && (!state.maxAllowedMonth || monthStr <= state.maxAllowedMonth)) {
          state.currentMonth = monthStr;
          const mInp = document.getElementById('input-month');
          if (mInp) {
            mInp.value = monthStr;
            mInp.dispatchEvent(new Event('input', { bubbles: true }));
          }
          unitChanged = true;
        }
        if (targetTab === 'attendance') {
          const attMonth = document.getElementById('att-month-input');
          if (attMonth) {
            attMonth.value = monthStr;
            attMonth.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      }
      if (unitId && targetTab === 'attendance') {
        const attUnit = document.getElementById('att-unit-select');
        if (attUnit && Array.from(attUnit.options).some(o => o.value === unitId)) attUnit.value = unitId;
      } else if (unitId && targetTab === 'workforce') {
        const wfUnit = document.getElementById('wf-unit-filter');
        if (wfUnit && Array.from(wfUnit.options).some(o => o.value === unitId)) wfUnit.value = unitId;
      } else if (unitId && targetTab === 'swaps') {
        const swapUnit = document.getElementById('swap-filter-unit');
        if (swapUnit && Array.from(swapUnit.options).some(o => o.value === unitId)) swapUnit.value = unitId;
      }
      switchMainTab(targetTab);
      if ((targetTab === 'matrix' || targetTab === 'daily') && unitChanged) {
        refreshAllCurrentUnitViews().catch(() => { });
      }
    }
  });
  window.CompensationUiModule?.init({
    api,
    esc,
    showToast,
    getState: () => state,
    DUTY_ROLE_LABELS,
    formatThaiMonthLabel,
    syncShiftMasterState,
    refreshAllCurrentUnitViews,
    populateStaffAndRuleForms
  });
  window.HolidaysAuditsModule?.init({
    api,
    esc,
    showToast,
    getState: () => state,
    formatDMY,
    formatDateTimeDMY,
    formatDisplayTextDates,
    openConfirmPasswordModal,
    syncAllHolidaysState,
    refreshAllCurrentUnitViews
  });
  window.DeficitAutoFillModule?.init({
    api,
    esc,
    showToast,
    getState: () => state,
    formatDMY,
    formatThaiMonthLabel,
    onRosterUpdated: (res) => {
      if (res && res.evaluation) {
        state.rosterData = res;
        renderTopKpis();
        renderSafetyBanner();
        renderRosterMatrix();
        renderStaffPayrollTable();
        renderRequesterInlineQuota();
        renderDateShiftQuotaBar();
        loadAuditLogs();
      } else {
        refreshAllCurrentUnitViews().catch(() => { });
      }
    }
  });
  window.CrossWardPolicyUiModule?.init({
    api,
    showToast,
    getState: () => state
  });
  window.LoginAlertPolicyUiModule?.init({
    api,
    showToast,
    getState: () => state
  });
  bindAuthGateEvents();
  initAuthGate().catch(err => {
    console.error('Auth init error:', err);
    showToast(`ไม่สามารถโหลดสถานะการเข้าสู่ระบบได้: ${err.message}`, 'error');
  });
});
