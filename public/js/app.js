/**
 * Frontend Controller — Smart Nurse Roster System (RN & PN | เวร D 07:00-19:00 / N 19:00-07:00)
 * รองรับเงื่อนไขครบชุด:
 *  - ห้าม D เกิน 3 วันติด / ห้าม N เกิน 3 วันติด (สูงสุด 3 วันติด) / ห้าม N->D 24 ชม.
 *  - ขอหยุดต่อเนื่องห้ามเกิน 9 วัน
 *  - ปรับโควตาการหยุด เพิ่ม (+) / ลด (-) เองได้ทั้งรายคนและรายแผนก
 *  - ห้ามจองเวรเกิน 2 เดือนล่วงหน้า
 */

const {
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
  const h = now.getHours();
  const shiftNow = (h >= 7 && h < 19)
    ? `${DAY_ICON_SVG} D (07:00 - 19:00 น.)`
    : `${NIGHT_ICON_SVG} N (19:00 - 07:00 น.)`;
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
  const isAdminUser = ['ADMIN', 'SUPER_ADMIN'].includes(state.currentUser?.rbac_role);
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
  const uScope = state.currentUser?.rbac_role === 'HEAD_NURSE' ? (state.currentUser?.abac_unit_scope || []) : [];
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

function renderLoggedInUserBadge() {
  const u = state.currentUser;
  const name = u?.display_name || u?.full_name || u?.username || '-';
  const role = u?.rbac_role || '-';
  const drawerNameEl = document.getElementById('drawer-user-name');
  const drawerRoleEl = document.getElementById('drawer-user-role');
  const acctBtn = document.getElementById('btn-open-accounts-modal');
  if (drawerNameEl) drawerNameEl.textContent = name;
  if (drawerRoleEl) drawerRoleEl.textContent = role;
  if (acctBtn) {
    acctBtn.style.display = u ? 'inline-flex' : 'none';
  }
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

  const me = await api('/api/auth/me');
  if (me.hospitalName) {
    state.hospitalName = me.hospitalName;
    const hTitle = document.getElementById('auth-gate-hospital');
    if (hTitle) hTitle.textContent = me.hospitalName;
    const setupHosp = document.getElementById('setup-hospital-name');
    if (setupHosp) setupHosp.value = me.hospitalName;
  }

  if (!forceLoginOnly && me.authenticated && me.user) {
    if (SELF_SERVICE_ROLES.has(me.user.rbac_role)) {
      if (shell) shell.style.display = 'none';
      if (gate) gate.style.display = 'flex';
      if (setupForm) setupForm.style.display = 'none';
      if (loginForm) loginForm.style.display = 'flex';
      if (noticeEl) {
        noticeEl.style.display = 'block';
        noticeEl.innerHTML = `บัญชี <strong>${esc(me.user.display_name)}</strong> มีสิทธิ์ระดับบุคลากรหน้างาน (<strong>${esc(me.user.rbac_role)}</strong>) — สามารถใช้งานได้ที่ <a href="/nurse">หน้าจองกะพยาบาล (/nurse)</a> หรือเข้าสู่ระบบด้วยบัญชีหัวหน้าพยาบาล/ผู้ดูแลระบบด้านล่าง`;
      }
      return;
    }
    state.currentUser = me.user;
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

  if (me.needsSetup) {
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
    const d = state.rosterData;
    const staffTotal = (d && d.unit?.unit_id === activeUnit.unit_id)
      ? d.staff.length
      : (state.unitStaffCounts[activeUnit.unit_id] ?? 0);
    const monthLbl = state.currentMonth ? formatThaiMonthLabel(state.currentMonth) : '';
    subEl.textContent = `${activeUnit.unit_code} • ${staffTotal} บุคลากรในแผนก${monthLbl ? ` • ประจำเดือน ${monthLbl}` : ''}`;
  }
}

function switchMainTab(tabName) {
  if (!tabName) return;
  state.activeTab = tabName;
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
    const q = String(state.unitSearchQuery || '').trim().toLowerCase();
    const filteredUnits = q
      ? state.units.filter(u =>
        String(u.unit_name || '').toLowerCase().includes(q) ||
        String(u.unit_code || '').toLowerCase().includes(q) ||
        String(u.unit_id || '').toLowerCase().includes(q)
      )
      : state.units;

    if (filteredUnits.length === 0) {
      drawerList.innerHTML = `<div style="text-align:center; color:#94a3b8; font-size:12px; padding:18px 8px;">ไม่พบแผนกที่ค้นหา</div>`;
    } else {
      const isCommandMode = COMMAND_TABS.has(state.activeTab);
      drawerList.innerHTML = filteredUnits.map(u => {
        const isActive = !isCommandMode && u.unit_id === state.currentUnitId;
        const { pastelClass } = getUnitVisualMeta(u);
        const dotClass = pastelClass.replace('pastel-', 'dot-');
        const count = state.unitStaffCounts[u.unit_id] ?? '-';
        return `
          <button type="button" class="unit-drawer-item ${isActive ? 'active' : ''}" data-unit-id="${esc(u.unit_id)}" title="${esc(u.unit_name)} (${esc(u.unit_code)})">
            <span class="unit-item-left">
              <span class="unit-color-dot ${dotClass}" aria-hidden="true"></span>
              <span class="unit-item-name">${esc(u.unit_name)}</span>
            </span>
            <span class="unit-item-count">${esc(count)}</span>
          </button>
        `;
      }).join('');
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
        <td colspan="10" style="padding:36px 20px; text-align:center; background:#ffffff;">
          <div style="font-size:15px; font-weight:700; color:#0f172a; margin-bottom:6px;">เริ่มต้นตั้งค่าระบบจัดตารางเวรพยาบาล</div>
          <div style="font-size:13.5px; color:#64748b; margin-bottom:14px;">ยังไม่มีข้อมูลแผนกและบุคลากรในฐานข้อมูล สามารถสร้างหอผู้ป่วยแรกได้ทันที</div>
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

  document.getElementById('print-roster-subtitle').textContent =
    `ตารางปฏิบัติงานบุคลากรทางการพยาบาล (RN & PN) — ${data.unit.unit_name} | ประจำเดือน ${formatThaiMonthLabel(state.currentMonth)} | เวร D (07:00-19:00) & เวร N (19:00-07:00)`;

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
    const q = res.quotaResult;
    if (q) {
      showToast(`ปรับโควตาวันหยุด (${q.staff_id}): ${q.previous_quota} ➔ ${q.off_quota} วัน`, 'success');
    }
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

function fmtRange(minVal, maxVal) {
  const mn = Number(minVal ?? 0);
  const mx = Number(maxVal ?? mn);
  return mn === mx ? `${mn}` : `${mn}-${mx}`;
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
    const sq = res.shiftQuotaResult;
    if (sq) {
      showToast(`ปรับโควตากะ [${sq.target || sq.shift_code}] มาตรฐานแผนก: ${sq.previous_quota} ➔ ${sq.shift_quota} คน`, 'success');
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
  const d = state.rosterData;
  const workDate = state.editingDailyQuotaDate;
  const bodyEl = document.getElementById('modal-daily-quota-body');
  if (!d || !workDate || !bodyEl) return;

  document.getElementById('modal-daily-quota-title').textContent = `⚙️ ปรับโควตากะ RN / PN & โควตาหยุด • วันที่ ${formatDMY(workDate)}`;
  const hm = d.evaluation.dailyHeatmap[workDate];
  if (!hm) {
    bodyEl.innerHTML = `<div style="color:#64748b;">กรุณาเลือกวันที่ภายในเดือน ${esc(formatMonthMMYYYY(state.currentMonth))}</div>`;
    return;
  }

  const dq = hm.dailyQuotaMeta;
  bodyEl.innerHTML = `
    <div style="background:#f0f9ff; border:1px solid #bae6fd; border-radius:8px; padding:10px 12px; font-size:12px;">
      <div><strong>บุคลากรในแผนก:</strong> รวม ${dq.totalActiveStaff} คน (👩‍⚕️ RN ${dq.totalActiveRn} คน | 🧑‍⚕️ PN ${dq.totalActivePn} คน)</div>
      <div style="color:#0369a1; margin-top:3px;">
        • <strong>RN:</strong> ใช้ขึ้นเวร ${dq.requiredRnWorkTotal}–${dq.targetMaxRnWork} คน/วัน ➔ <strong>RN หยุดได้สูงสุด ${dq.maxRnOffToday} คน</strong> (หยุดปกติ ${dq.normalRnOffToday} คน)<br/>
        • <strong>PN:</strong> ใช้ขึ้นเวร ${dq.requiredPnWorkTotal} คน/วัน ➔ <strong>PN หยุดได้สูงสุด ${dq.maxPnOffToday} คน</strong>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div style="font-weight:700;">${DAY_ICON_SVG}RN Day (07:00-19:00) • โควตา ${esc(dq.rnDayLabel)} คน</div>
        <div style="font-size:11.5px; color:#64748b;">จัดแล้ว: <strong>${hm.D.regularRn}</strong> คนปกติ (ปรับขั้นต่ำ Min / เพดาน Max)</div>
      </div>
      <div style="display:flex; gap:6px; align-items:center;">
        <div class="quota-stepper" title="ปรับขั้นต่ำ Min ของ RN Day">
          <small style="font-size:10px;color:#64748b;">Min</small>
          <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('RN_D_MIN', -1)">-</button>
          <strong>${dq.effectiveMinRnD}</strong>
          <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('RN_D_MIN', 1)">+</button>
        </div>
        <div class="quota-stepper" title="ปรับเพดานสูงสุด Max ของ RN Day">
          <small style="font-size:10px;color:#64748b;">Max</small>
          <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('RN_D_MAX', -1)">-</button>
          <strong>${dq.effectiveMaxRnD}</strong>
          <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('RN_D_MAX', 1)">+</button>
        </div>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div style="font-weight:700;">${DAY_ICON_SVG}PN Day (07:00-19:00) • โควตา ${esc(dq.pnDayLabel)} คน</div>
        <div style="font-size:11.5px; color:#64748b;">จัดแล้ว: <strong>${hm.D.regularPn}</strong> คนปกติ</div>
      </div>
      <div class="quota-stepper">
        <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('PN_D', -1)">-</button>
        <strong style="min-width:28px; text-align:center;">${dq.effectiveMaxPnD}</strong>
        <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('PN_D', 1)">+</button>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div style="font-weight:700;">${NIGHT_ICON_SVG}RN Night (19:00-07:00) • โควตา ${esc(dq.rnNightLabel)} คน</div>
        <div style="font-size:11.5px; color:#64748b;">จัดแล้ว: <strong>${hm.N.regularRn}</strong> คนปกติ</div>
      </div>
      <div class="quota-stepper">
        <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('RN_N', -1)">-</button>
        <strong style="min-width:28px; text-align:center;">${dq.effectiveMaxRnN}</strong>
        <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('RN_N', 1)">+</button>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div style="font-weight:700;">${NIGHT_ICON_SVG}PN Night (19:00-07:00) • โควตา ${esc(dq.pnNightLabel)} คน</div>
        <div style="font-size:11.5px; color:#64748b;">จัดแล้ว: <strong>${hm.N.regularPn}</strong> คนปกติ</div>
      </div>
      <div class="quota-stepper">
        <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('PN_N', -1)">-</button>
        <strong style="min-width:28px; text-align:center;">${dq.effectiveMaxPnN}</strong>
        <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('PN_N', 1)">+</button>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div style="font-weight:700;">${VAC_V_ICON_SVG}โควตาคนหยุดสูงสุดวันนี้ (แยก RN / PN)</div>
        <div style="font-size:11.5px; color:#64748b;">หยุดแล้ว: RN ${hm.OFF.rn}/${dq.maxRnOffToday} คน • PN ${hm.OFF.pn}/${dq.maxPnOffToday} คน</div>
      </div>
      <div style="display:flex; gap:6px;">
        <div class="quota-stepper" title="ปรับเพดานหยุด RN วันนี้">
          <small style="font-size:10px;color:#1d4ed8;">RN</small>
          <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('RN_OFF', -1)">-</button>
          <strong>${dq.maxRnOffToday}</strong>
          <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('RN_OFF', 1)">+</button>
        </div>
        <div class="quota-stepper" title="ปรับเพดานหยุด PN วันนี้">
          <small style="font-size:10px;color:#047857;">PN</small>
          <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustDailyQuotaField('PN_OFF', -1)">-</button>
          <strong>${dq.maxPnOffToday}</strong>
          <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustDailyQuotaField('PN_OFF', 1)">+</button>
        </div>
      </div>
    </div>

    <div class="modal-footer">
      ${dq.hasAnyOverride ? `<button type="button" class="btn btn-danger-outline btn-sm" onclick="window.resetDailyQuotaOverride()">🔄 รีเซ็ตกลับค่ามาตรฐานแผนก</button>` : ''}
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
  const d = state.rosterData;
  if (!strip || !d) return;

  const rnCount = d.staff.filter(s => s.staff_type === 'RN').length;
  const pnCount = d.staff.filter(s => s.staff_type === 'PN').length;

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
  const bg = validOverride || masterColor || DEFAULT_SHIFT_BADGE_COLORS[code] || '#0d9488';
  return {
    bg,
    fg: getContrastTextColor(bg)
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
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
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
  const d = state.rosterData;
  const v = d?.evaluation?.violations?.[idx];
  if (!d || !v) return;

  // ปิดเมนู dropdown แจ้งเตือนก่อนเลื่อนไปไฮไลต์จุดที่เกิดปัญหา
  const safetyWrap = document.getElementById('safety-dropdown-wrap');
  const safetyMenuBtn = document.getElementById('btn-safety-menu');
  if (safetyWrap) safetyWrap.classList.remove('open');
  if (safetyMenuBtn) safetyMenuBtn.setAttribute('aria-expanded', 'false');

  // 1. สลับมาที่แท็บ 1 (ตารางเวรรายเดือน) เสมอ
  switchMainTab('matrix');

  // 2. คำแนะนำการแก้ไขตามประเภทการแจ้งเตือน
  const recommendedBrush = getRecommendedBrushForViolation(v);

  // 3. ล้างไฮไลต์เก่าและค้นหาตำแหน่งเป้าหมายในตาราง
  clearAlertFocusHighlights();

  const wrap = document.querySelector('.matrix-scroll-wrap');
  const stickyColEl = document.querySelector('#roster-thead .sticky-col-staff');
  const stickyWidth = stickyColEl ? stickyColEl.offsetWidth : 295;

  const th = v.work_date
    ? document.querySelector(`#roster-thead th[data-th-date="${v.work_date}"]`)
    : null;

  let verticalScrollEl = null;

  if (th) {
    document.querySelectorAll(`#roster-matrix-table th[data-th-date="${v.work_date}"]`).forEach(h => {
      h.classList.add('alert-focus-target');
    });

    const specificCell = v.staff_id
      ? document.querySelector(`#roster-tbody td.r-cell[data-staff="${v.staff_id}"][data-date="${v.work_date}"]`)
      : null;

    if (specificCell) {
      specificCell.classList.add('alert-focus-target');
      const staffRow = document.querySelector(`#roster-tbody tr[data-row-staff="${v.staff_id}"]`);
      if (staffRow) staffRow.classList.add('alert-focus-row');
      verticalScrollEl = specificCell;
    } else {
      // แจ้งเตือนระดับวันที่ / กะ (เช่น MISSING_IN_CHARGE, โควตากะขาด/เกิน, หยุดเกินเพดานรายวัน)
      const hmShift = (v.shift_code === 'D' || v.shift_code === 'N') ? v.shift_code : 'OFF';
      const hmCell = document.querySelector(
        `#roster-tfoot td.hm-cell[data-hm-date="${v.work_date}"][data-hm-shift="${hmShift}"]`
      );
      if (hmCell) hmCell.classList.add('alert-focus-target');

      document.querySelectorAll(`#roster-tbody td.r-cell[data-date="${v.work_date}"]`).forEach(td => {
        td.classList.add('alert-focus-col');
      });

      if (v.code === 'MISSING_IN_CHARGE' && (v.shift_code === 'D' || v.shift_code === 'N')) {
        const cellMap = d.evaluation?.cellMap || {};
        const candidateRns = (d.staff || []).filter(
          st => st.staff_type === 'RN' && cellMap[st.staff_id]?.[v.work_date]?.shift_code === v.shift_code
        );
        candidateRns.forEach((st, cIdx) => {
          const td = document.querySelector(
            `#roster-tbody td.r-cell[data-staff="${st.staff_id}"][data-date="${v.work_date}"]`
          );
          if (td) {
            td.classList.add('alert-focus-candidate');
            if (cIdx === 0) verticalScrollEl = td;
          }
        });
      } else if (v.shift_code === 'D' || v.shift_code === 'N') {
        const cellMap = d.evaluation?.cellMap || {};
        const roleFilter = (v.code === 'ZERO_RN_SHIFT' || v.code === 'MIN_RN_SHORTAGE' || v.code === 'MAX_RN_EXCEEDED')
          ? 'RN'
          : ((v.code === 'MIN_PN_SHORTAGE' || v.code === 'MAX_PN_EXCEEDED') ? 'PN' : null);
        (d.staff || []).forEach(st => {
          if (roleFilter && st.staff_type !== roleFilter) return;
          const sc = cellMap[st.staff_id]?.[v.work_date]?.shift_code || '';
          if (sc === v.shift_code) {
            const td = document.querySelector(
              `#roster-tbody td.r-cell[data-staff="${st.staff_id}"][data-date="${v.work_date}"]`
            );
            if (td) {
              td.classList.add('alert-focus-candidate');
              if (!verticalScrollEl) verticalScrollEl = td;
            }
          }
        });
      }

      if (!verticalScrollEl) verticalScrollEl = th;
    }

    if (wrap) {
      const visibleCalendarWidth = Math.max(120, wrap.clientWidth - stickyWidth);
      const targetLeft = Math.max(
        0,
        th.offsetLeft - stickyWidth - (visibleCalendarWidth / 2) + (th.offsetWidth / 2)
      );
      wrap.scrollTo({ left: targetLeft, behavior: 'smooth' });
    }
  } else if (v.staff_id) {
    const staffRow = document.querySelector(`#roster-tbody tr[data-row-staff="${v.staff_id}"]`);
    const quotaTd = document.querySelector(`#roster-tbody td[data-quota-staff="${v.staff_id}"]`);
    if (staffRow) {
      staffRow.classList.add('alert-focus-row');
      verticalScrollEl = staffRow;
    }
    if (quotaTd) {
      quotaTd.classList.add('alert-focus-target');
      if (wrap && v.code === 'OFF_QUOTA_EXCEEDED') {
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
  if (v.code === 'MISSING_IN_CHARGE') {
    showToast(
      `🎯 โฟกัสวันที่ ${v.work_date} เวร ${v.shift_code} — ดับเบิลคลิกช่อง RN ที่ไฮไลต์ แล้วเลือก "${brushLabel}" ได้ทันที`,
      'success'
    );
  } else if (brushLabel) {
    showToast(
      `🎯 โฟกัสจุดแจ้งเตือน${v.work_date ? ` วันที่ ${v.work_date}` : ''} — ดับเบิลคลิกที่ช่องเพื่อปรับเป็น "${brushLabel}"`,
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
  const d = state.rosterData;
  if (!el || !d) return;

  if (d.isBeyondAdvanceLimit) {
    setSafetyButtonVisual('crit', '!', 'เกินขอบเขตเวลาจองเวรล่วงหน้า 2 เดือน');
    el.className = 'safety-banner crit no-print';
    el.innerHTML = `
      <div class="safety-menu-header">
        <span class="safety-menu-icon" aria-hidden="true">
          <img src="/assets/warning.png" alt="" width="22" height="22" />
        </span>
        <span class="safety-menu-title">
          <strong>${esc(formatDisplayTextDates(d.advanceLimitMessage))}</strong>
          <small>เปิดดูได้เท่านั้น ไม่สามารถจองหรือจัดเวรล่วงหน้าเกิน 2 เดือนได้</small>
        </span>
      </div>`;
    return;
  }

  const { violations, summary } = d.evaluation;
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
          <small>รองรับ DN, DDN, DDDNN, DNN, DNNN, D_N, D_NN, NNN, N_D (ระบบจัดได้) • ไม่มี ND ชน 24 ชม. • ไม่เกิน D/N 3 วันติด • ไม่มี 6 เวรติด (DDDNNN) • หยุดไม่เกิน ${d.unit.max_consecutive_off_days || 9} วัน</small>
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
  closeCellContextMenu();
  const d = state.rosterData;
  if (!d) return;

  const thead = document.getElementById('roster-thead');
  const tbody = document.getElementById('roster-tbody');
  const tfoot = document.getElementById('roster-tfoot');
  const { days, cellMap, cellWarnings, dailyHeatmap, staffStats } = d.evaluation;

  const monthHolidayMap = d.holidayMap || state.allHolidaysMap || {};
  const lookbackDays = state.showLookbackDays && Array.isArray(d.lookbackDays) ? d.lookbackDays : [];
  const lookbackDaySet = new Set(lookbackDays);
  const lookbackCellMap = d.lookbackCellMap || {};
  const lookbackHolidayMap = d.lookbackHolidayMap || {};
  const allDisplayDays = [...lookbackDays, ...days];
  const lookbackLastIso = lookbackDays.length > 0 ? lookbackDays[lookbackDays.length - 1] : '';

  const toggleLookbackBtn = document.getElementById('btn-toggle-lookback');
  if (toggleLookbackBtn) {
    const lbOn = Boolean(state.showLookbackDays);
    toggleLookbackBtn.classList.toggle('is-active', lbOn);
    toggleLookbackBtn.setAttribute('aria-checked', lbOn ? 'true' : 'false');
  }

  const pendingSim = d.pendingSimulation || {
    totalPendingRequests: 0,
    inQuotaRequests: 0,
    waitlistRequests: 0,
    totalPendingCells: 0,
    overlayMap: {},
    dailyDelta: {}
  };
  const simActive = Boolean(state.simulatePendingMode);
  const rowSummaryMap = {};
  state._rowSummaryMap = rowSummaryMap;
  const cellTooltipMap = {};
  state._cellTooltipMap = cellTooltipMap;
  const simToggleBtn = document.getElementById('btn-toggle-simulate-pending');
  const simCountBadge = document.getElementById('sim-pending-count-badge');
  const pendingReqCount = Number(pendingSim.totalPendingRequests || 0);
  if (simCountBadge) simCountBadge.textContent = String(pendingReqCount);
  if (simToggleBtn) {
    simToggleBtn.classList.toggle('is-active', simActive);
    simToggleBtn.setAttribute('aria-checked', simActive ? 'true' : 'false');
  }
  const mvFilterBtn = document.getElementById('btn-matrix-view-filter');
  const mvFilterLbl = document.getElementById('matrix-view-filter-label');
  const mvPendingDot = document.getElementById('matrix-view-pending-dot');
  const activeViewFilterCount = (state.showLookbackDays ? 1 : 0) + (simActive ? 1 : 0);
  if (mvFilterBtn) mvFilterBtn.classList.toggle('has-active-filters', activeViewFilterCount > 0);
  if (mvFilterLbl) mvFilterLbl.textContent = activeViewFilterCount > 0 ? `แสดงผล (${activeViewFilterCount})` : 'แสดงผล';
  if (mvPendingDot) mvPendingDot.hidden = !(pendingReqCount > 0 && !simActive);
  const rnStaff = d.staff.filter(s => s.staff_type === 'RN');
  const pnStaff = d.staff.filter(s => s.staff_type === 'PN');
  const roleView = ['ALL', 'RN', 'PN'].includes(state.matrixRoleView) ? state.matrixRoleView : 'ALL';
  const showRn = roleView !== 'PN';
  const showPn = roleView !== 'RN';

  // นับจำนวนช่องจำลองที่มองเห็นได้จริงตามตัวกรองสายวิชาชีพปัจจุบัน
  const visibleStaffIds = new Set([
    ...(showRn ? rnStaff : []),
    ...(showPn ? pnStaff : [])
  ].map(s => s.staff_id));
  const simCountByStaff = {};
  let visibleSimCells = 0;
  let hiddenSimRnCells = 0;
  let hiddenSimPnCells = 0;
  const staffTypeLookup = {};
  for (const s of d.staff) staffTypeLookup[s.staff_id] = s.staff_type;
  for (const [sid, dateObj] of Object.entries(pendingSim.overlayMap || {})) {
    const cnt = Object.keys(dateObj || {}).length;
    if (cnt <= 0) continue;
    simCountByStaff[sid] = cnt;
    if (visibleStaffIds.has(sid)) {
      visibleSimCells += cnt;
    } else if (staffTypeLookup[sid] === 'RN') {
      hiddenSimRnCells += cnt;
    } else if (staffTypeLookup[sid] === 'PN') {
      hiddenSimPnCells += cnt;
    }
  }

  const simBanner = document.getElementById('simulate-pending-banner');
  if (simBanner) {
    simBanner.style.display = simActive ? 'flex' : 'none';
    const simBannerText = document.getElementById('sim-pending-banner-text');
    const simApproveBtn = document.getElementById('btn-sim-approve-in-quota');
    if (simBannerText) {
      if (pendingSim.totalPendingRequests > 0) {
        const hiddenParts = [];
        if (hiddenSimRnCells > 0) hiddenParts.push(`กลุ่ม RN ${hiddenSimRnCells} ช่อง`);
        if (hiddenSimPnCells > 0) hiddenParts.push(`กลุ่ม PN ${hiddenSimPnCells} ช่อง`);
        const hiddenWarnHtml = hiddenParts.length > 0
          ? ` <span style="color:#b45309; font-weight:700;">(ซ่อนอยู่ตามตัวกรองใน${hiddenParts.join(', ')} — กดปุ่ม "ทั้งหมด" เพื่อดูครบ)</span>`
          : '';
        simBannerText.innerHTML = `พบคำขอรออนุมัติในเดือนนี้ <strong>${pendingSim.totalPendingRequests} รายการ</strong> (อยู่ในโควตา <strong style="color:#047857;">${pendingSim.inQuotaRequests}</strong> | คิวสำรอง/เกินโควตา <strong style="color:#c2410c;">${pendingSim.waitlistRequests}</strong>) • แสดงจำลองบนตาราง <strong>${visibleSimCells}/${pendingSim.totalPendingCells} ช่อง</strong>${hiddenWarnHtml} (นำเมาส์ชี้ที่ช่องเพื่อดูรายละเอียดคิวและเหตุผล)`;
      } else {
        simBannerText.textContent = 'ไม่มีคำขอรออนุมัติ (PENDING) ในเดือนและแผนกนี้';
      }
    }
    if (simApproveBtn) {
      const canApprove = pendingSim.inQuotaRequests > 0 && ['HEAD_NURSE', 'ADMIN', 'SUPER_ADMIN'].includes(state.currentUser?.rbac_role);
      simApproveBtn.style.display = canApprove ? 'inline-flex' : 'none';
      simApproveBtn.textContent = `อนุมัติคำขอในโควตาทั้งหมด (${pendingSim.inQuotaRequests})`;
    }
  }

  const buildDayHeader = (iso, isLookback) => {
    const dt = new Date(`${iso}T00:00:00`);
    const dayNum = dt.getDate();
    const dow = dt.getDay();
    const isWeekend = dow === 0 || dow === 6;
    const isToday = iso === state.todayDate;
    const hol = (isLookback ? lookbackHolidayMap[iso] : monthHolidayMap[iso]) || null;
    const isDividerEnd = isLookback && iso === lookbackLastIso;
    const thTip = (isLookback && !hol)
      ? ` title="${esc(`รอยต่อเดือนก่อน (${formatDMY(iso)}) — ใช้ตรวจสอบเวรต่อเนื่องข้ามเดือนและรอยต่อกะ D/N`)}"`
      : '';
    const holAttrs = hol
      ? ` data-holiday-name="${esc(hol.holiday_name_th || 'วันหยุดราชการ')}"${isLookback ? ' data-holiday-lookback="1"' : ''}`
      : '';
    return `<th class="day-th ${isLookback ? 'lookback-th' : ''} ${isDividerEnd ? 'lookback-divider-end' : ''} ${isWeekend ? 'weekend' : ''} ${hol ? 'thai-holiday' : ''} ${isToday ? 'today' : ''}" data-th-date="${esc(iso)}"${thTip}${holAttrs}>
      <div>${dayNum}</div>
      <div style="font-size:10px; font-weight:500;">${THAI_DOW_SHORT[dow]}</div>
      ${hol ? `<span class="hol-dot-badge">🇹🇭</span>` : ''}
    </th>`;
  };

  const dayHeaders = [
    ...lookbackDays.map(iso => buildDayHeader(iso, true)),
    ...days.map(iso => buildDayHeader(iso, false))
  ].join('');

  const statsMap = {};
  for (const st of staffStats) statsMap[st.staff_id] = st;

  const roleSwitchWrap = document.getElementById('matrix-role-switch');
  if (roleSwitchWrap) {
    roleSwitchWrap.querySelectorAll('.role-switch-btn').forEach(btn => {
      const isActive = btn.dataset.roleView === roleView;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
    const cAll = document.getElementById('role-count-all');
    const cRn = document.getElementById('role-count-rn');
    const cPn = document.getElementById('role-count-pn');
    if (cAll) cAll.textContent = String(rnStaff.length + pnStaff.length);
    if (cRn) cRn.textContent = String(rnStaff.length);
    if (cPn) cPn.textContent = String(pnStaff.length);
  }

  const totalCols = allDisplayDays.length + 6;
  const dateSpanCols = allDisplayDays.length + 1;

  const buildResultSubColsHtml = (rowspanAttr = '') => `
      <th${rowspanAttr} class="sum-col sum-subcol-th" title="จำนวนเวร D (07:00-19:00)">D</th>
      <th${rowspanAttr} class="sum-col sum-subcol-th" title="จำนวนเวร N (19:00-07:00)">N</th>
      <th${rowspanAttr} class="sum-col sum-subcol-th" title="จำนวนเวรล่วงเวลา OT">OT</th>
      <th${rowspanAttr} class="sum-col sum-subcol-th" style="min-width:48px;" title="วันหยุดใช้ไป / โควตาการหยุด (คลิกตัวเลขเพื่อไฮไลต์วันหยุด)">หยุด/โควตา</th>
      <th${rowspanAttr} class="sum-col sum-subcol-th" style="min-width:36px;" title="ชั่วโมงทำงานรวม (กะละ 12 ชม.)">ชม.</th>
  `;

  const hasLookbackCols = lookbackDays.length > 0;
  const lookbackMonthLabel = hasLookbackCols
    ? (window.SmartNurseUI?.formatThaiMonthLabel
      ? window.SmartNurseUI.formatThaiMonthLabel(lookbackDays[0].slice(0, 7))
      : THAI_MONTHS[new Date(`${lookbackDays[0]}T00:00:00`).getMonth()])
    : '';
  const currentMonthLabel = days.length > 0
    ? (window.SmartNurseUI?.formatThaiMonthLabel
      ? window.SmartNurseUI.formatThaiMonthLabel(days[0].slice(0, 7))
      : THAI_MONTHS[new Date(`${days[0]}T00:00:00`).getMonth()])
    : '';

  const buildDateHeaderRowsHtml = (staffLabel, { isPnSubhead = false } = {}) => {
    const staffCls = isPnSubhead ? 'sticky-col-staff pn-subhead-staff' : 'sticky-col-staff';
    const rowClsAttr = isPnSubhead ? ' class="pn-date-header-row"' : '';
    if (!hasLookbackCols) {
      return `
      <tr${rowClsAttr}>
        <th class="${staffCls}">${staffLabel}</th>
        ${dayHeaders}
        ${buildResultSubColsHtml('')}
      </tr>`;
    }
    return `
      <tr class="lookback-month-banner-row${isPnSubhead ? ' pn-date-header-row' : ''}">
        <th rowspan="2" class="${staffCls}">${staffLabel}</th>
        <th colspan="${lookbackDays.length}" class="lookback-month-th lookback-divider-end" title="รอยต่อ 6 วันสุดท้ายของเดือน${esc(lookbackMonthLabel)}">${esc(lookbackMonthLabel)}</th>
        <th colspan="${days.length}" class="current-month-th">${esc(currentMonthLabel)}</th>
        ${buildResultSubColsHtml(' rowspan="2"')}
      </tr>
      <tr class="lookback-days-subrow${isPnSubhead ? ' pn-date-header-row' : ''}">
        ${dayHeaders}
      </tr>`;
  };

  thead.innerHTML = showRn
    ? `
      <tr class="group-divider-row rn-group">
        <td colspan="${dateSpanCols}"><div style="display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%;"><span>กลุ่มพยาบาลวิชาชีพ (<span style="color:#3730a3;">RN — Registered Nurse</span>) • จำนวน ${rnStaff.length} คน</span><button type="button" class="roster-rules-trigger-btn no-print" data-open-roster-rules="1" title="ดูกฎรูปแบบการลงกะ (คลิกเปิดและลากย้ายหน้าต่างได้)" aria-label="ดูกฎรูปแบบการลงกะ">${ICONS.clipboardImg(16)}</button></div></td>
        <th colspan="5" class="sum-col sum-group-th" title="สรุปผลจำนวนเวร วันหยุด และชั่วโมงทำงานประจำเดือน">Result</th>
      </tr>
      ${buildDateHeaderRowsHtml('รายชื่อพยาบาลวิชาชีพ (RN)')}
    `
    : `
      <tr class="group-divider-row pn-group">
        <td colspan="${dateSpanCols}"><div style="display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%;"><span>กลุ่มผู้ช่วยพยาบาล (<span style="color:#047857;">PN — Practical Nurse</span>) • จำนวน ${pnStaff.length} คน</span><button type="button" class="roster-rules-trigger-btn no-print" data-open-roster-rules="1" title="ดูกฎรูปแบบการลงกะ (คลิกเปิดและลากย้ายหน้าต่างได้)" aria-label="ดูกฎรูปแบบการลงกะ">${ICONS.clipboardImg(16)}</button></div></td>
        <th colspan="5" class="sum-col sum-group-th" title="สรุปผลจำนวนเวร วันหยุด และชั่วโมงทำงานประจำเดือน">Result</th>
      </tr>
      ${buildDateHeaderRowsHtml('รายชื่อผู้ช่วยพยาบาล (PN)', { isPnSubhead: true })}
    `;

  const renderStaffRows = (list) => list.map(st => {
    const sCells = cellMap[st.staff_id] || {};
    const crossCells = d.crossUnitCellsMap?.[st.staff_id] || {};
    const stStat = statsMap[st.staff_id] || {
      count_d: 0, count_n: 0, count_ot: 0, used_off_total: 0, off_quota: 15, total_hours: 0
    };

    const lbCells = lookbackCellMap[st.staff_id] || {};
    const dayTds = allDisplayDays.map(iso => {
      const isLookback = lookbackDaySet.has(iso);
      const isDividerEnd = isLookback && iso === lookbackLastIso;
      const dt = new Date(`${iso}T00:00:00`);
      const isWeekend = dt.getDay() === 0 || dt.getDay() === 6;
      const hol = (isLookback ? lookbackHolidayMap[iso] : monthHolidayMap[iso]) || null;
      const cell = isLookback ? lbCells[iso] : sCells[iso];
      const extCell = (!isLookback && !cell) ? crossCells[iso] : null;
      const simCell = (simActive && !isLookback) ? (pendingSim.overlayMap?.[st.staff_id]?.[iso] || null) : null;
      const code = cell?.shift_code || '';
      const warns = isLookback ? [] : (cellWarnings[`${st.staff_id}_${iso}`] || []);
      const hasCrit = warns.some(w => w.severity === 'CRITICAL');
      const hasWarn = !hasCrit && warns.length > 0;
      const isInCharge = (code === 'D' || code === 'N') && cell?.duty_role === 'IN_CHARGE';
      const isOt = Boolean(cell?.is_overtime);

      const shiftDef = code ? state.shiftMap?.[code] : null;
      const tipTitleText = `${st.full_name} (${st.staff_type}) • ${formatDMY(iso)}${isLookback ? ' (รอยต่อเดือนก่อน)' : ''}`;
      const tooltipParts = [tipTitleText];
      const tipMetaRows = [];
      if (hol) {
        tooltipParts.push(`🇹🇭 วันหยุด: ${hol.holiday_name_th}`);
        tipMetaRows.push({ icon: '🇹🇭', text: `วันหยุด: ${hol.holiday_name_th}`, tone: 'highlight' });
      }
      const simDisplayCode = (simCell && simCell.shift_code && simCell.shift_code !== 'SWAP')
        ? simCell.shift_code
        : '';
      const displayCode = simDisplayCode || code;
      const displayShiftDef = displayCode ? state.shiftMap?.[displayCode] : null;
      const customWin = !simDisplayCode && cell
        ? computeCustomTimeRangeDuration(cell.custom_start_time, cell.custom_end_time)
        : null;
      const hasCustomWindow = Boolean(customWin);
      const customWindowHrs = customWin ? customWin.hours : null;
      const rawZoneText = (!simDisplayCode && cell?.assigned_zone) ? String(cell.assigned_zone).trim() : '';
      const rawNoteText = (!simDisplayCode && cell?.note) ? String(cell.note).trim() : '';
      const isAutoFilledCell = Boolean(!simDisplayCode && cell && isAutoFillNote(rawNoteText));
      const isSystemNote = rawNoteText.startsWith('นำเข้า') || rawNoteText.startsWith('อนุมัติ') || isAutoFilledCell;
      const isInChargeDefaultZone = rawZoneText === DUTY_ROLE_LABELS.IN_CHARGE_ZONE || rawZoneText === 'หัวหน้าเวรรวม (In-Charge)';
      const cellCustomColor = (!simDisplayCode && cell?.badge_color && /^#[0-9a-fA-F]{6}$/.test(cell.badge_color))
        ? cell.badge_color
        : '';
      const hasShortNoteAbbr = Boolean(rawNoteText && !isSystemNote && rawNoteText.length <= 12);
      const hasShortZoneAbbr = Boolean(rawZoneText && !isInChargeDefaultZone && rawZoneText.length <= 12);
      const isAdhocCell = Boolean(
        !simDisplayCode && cell && (
          cell.is_adhoc ||
          hasCustomWindow ||
          cellCustomColor ||
          hasShortNoteAbbr ||
          (hasShortZoneAbbr && rawNoteText && !isSystemNote)
        )
      );
      let chipLabelText = displayCode;
      if (isAdhocCell) {
        if (hasShortNoteAbbr) chipLabelText = rawNoteText;
        else if (hasShortZoneAbbr) chipLabelText = rawZoneText;
        else if (cell?.is_adhoc && rawNoteText && !isSystemNote) chipLabelText = rawNoteText;
        else if (cell?.is_adhoc && rawZoneText && !isInChargeDefaultZone) chipLabelText = rawZoneText;
      }

      let tipSeriesLabel = '';
      let tipSeriesValue = '';
      if (isAdhocCell) {
        const activityLabel = rawZoneText && !isInChargeDefaultZone ? rawZoneText : chipLabelText;
        tipSeriesLabel = 'กิจกรรม (Ad-Hoc)';
        tipSeriesValue = activityLabel || displayCode || '-';
        if (activityLabel) tooltipParts.push(`📌 กิจกรรม (Ad-Hoc): ${activityLabel}`);
        if (hasCustomWindow) {
          const winText = `ช่วงเวลา (Ad-Hoc): ${cell.custom_start_time}–${cell.custom_end_time} น. (${customWindowHrs} ชม. • ฐานกะ ${code})`;
          tooltipParts.push(`🕒 ${winText}`);
          tipMetaRows.push({ icon: '🕒', text: winText, tone: 'default' });
        } else if (code) {
          const shiftDesc = shiftDef
            ? `${shiftDef.shift_name_th || code}${(shiftDef.start_time && shiftDef.end_time) ? ` (${shiftDef.start_time}-${shiftDef.end_time})` : ''}`
            : `${code}${code === 'D' ? ' (07:00-19:00)' : (code === 'N' ? ' (19:00-07:00)' : '')}`;
          const baseText = `ฐานกะ (Ad-Hoc): ${code} — ${shiftDesc}`;
          tooltipParts.push(baseText);
          tipMetaRows.push({ icon: '📌', text: baseText, tone: 'default' });
        }
      } else if (code) {
        const shiftDesc = shiftDef
          ? `${shiftDef.shift_name_th || code}${(shiftDef.start_time && shiftDef.end_time) ? ` (${shiftDef.start_time}-${shiftDef.end_time})` : ''}`
          : `${code}${code === 'D' ? ' (07:00-19:00)' : (code === 'N' ? ' (19:00-07:00)' : '')}`;
        tipSeriesLabel = `เวร ${code}`;
        tipSeriesValue = shiftDesc;
        tooltipParts.push(`เวร: ${code} — ${shiftDesc}`);
      } else if (simDisplayCode) {
        const simDesc = displayShiftDef
          ? `${displayShiftDef.shift_name_th || simDisplayCode}${(displayShiftDef.start_time && displayShiftDef.end_time) ? ` (${displayShiftDef.start_time}-${displayShiftDef.end_time})` : ''}`
          : simDisplayCode;
        tipSeriesLabel = `จำลองคำขอ ${simDisplayCode}`;
        tipSeriesValue = simDesc;
      }
      if (simCell) {
        const simStatusText = simCell.queue_status === 'WAITLIST'
          ? `คิวสำรอง/เกินโควตา (${simCell.queue_label})`
          : `อยู่ในโควตา (${simCell.queue_label})`;
        const simMsg = `[จำลองคำขอรออนุมัติ] ขอลง "${simCell.shift_code}" • ${simStatusText}${simCell.reason ? ` • เหตุผล: ${simCell.reason}` : ''}`;
        tooltipParts.push(simMsg);
        if (!tipSeriesLabel) {
          tipSeriesLabel = 'จำลองคำขอรออนุมัติ';
          tipSeriesValue = `ขอลง "${simCell.shift_code}" (${simStatusText})`;
        } else {
          tipMetaRows.push({ icon: '🕒', text: simMsg, tone: 'sim' });
        }
      }
      if (extCell) {
        const extMsg = `ติดเวร "${extCell.shift_code}" ที่แผนก ${extCell.unit_name} (ห้ามลงซ้อนข้ามแผนก)`;
        tooltipParts.push(`📌 ${extMsg}`);
        if (!tipSeriesLabel) {
          tipSeriesLabel = `ติดเวร ${extCell.shift_code} ต่างแผนก`;
          tipSeriesValue = `${extCell.unit_name} (ห้ามลงซ้อนข้ามแผนก)`;
        } else {
          tipMetaRows.push({ icon: '📌', text: extMsg, tone: 'warn' });
        }
      }
      if (!isLookback && hol && (code === 'D' || code === 'N')) {
        const holPayMsg = 'คิดค่าเวรเรตวันหยุดพิเศษ/OT อัตโนมัติ';
        tooltipParts.push(holPayMsg);
        tipMetaRows.push({ icon: '💰', text: holPayMsg, tone: 'highlight' });
      }
      if (isInCharge) {
        const icMsg = `${DUTY_ROLE_LABELS.IN_CHARGE} (RN)`;
        tooltipParts.push(icMsg);
        tipMetaRows.push({ icon: '⭐', text: icMsg, tone: 'highlight' });
      }
      if (!isAdhocCell && rawZoneText) {
        const zoneMsg = `กิจกรรม/โซน: ${rawZoneText}`;
        tooltipParts.push(zoneMsg);
        tipMetaRows.push({ icon: '📍', text: zoneMsg, tone: 'default' });
      }
      if (isOt) {
        const otMsg = 'เวรล่วงเวลา (OT)';
        tooltipParts.push(otMsg);
        tipMetaRows.push({ icon: '⚡', text: otMsg, tone: 'warn' });
      }
      if (isAutoFilledCell) {
        const cleanAutoReason = stripAutoFillPrefix(rawNoteText) || 'เติมกะให้ครบเกณฑ์ชั่วโมงและสมดุล D:N';
        tooltipParts.push(`✦ จัดเติมอัตโนมัติโดยระบบ: ${cleanAutoReason}`);
        tipMetaRows.push({ icon: '✦', text: `จัดเติมอัตโนมัติโดยระบบ: ${cleanAutoReason}`, tone: 'autofill' });
      } else if (rawNoteText) {
        const noteMsg = `${isAdhocCell ? 'ตัวย่อ/รายละเอียด' : 'ตัวย่อ/หมายเหตุ'}: ${rawNoteText}`;
        tooltipParts.push(noteMsg);
        tipMetaRows.push({ icon: '📝', text: noteMsg, tone: 'default' });
      }
      warns.forEach(w => {
        const wMsg = formatDisplayTextDates(w.message);
        tooltipParts.push(`⚠️ ${wMsg}`);
        tipMetaRows.push({
          icon: '⚠️',
          text: wMsg,
          tone: w.severity === 'CRITICAL' ? 'crit' : 'warn'
        });
      });

      const isCustomCode = Boolean(cellCustomColor) || (displayCode && !BUILTIN_SHIFT_CHIP_CODES.has(displayCode));
      const pillVisual = displayCode ? getShiftPillVisual(displayCode, cellCustomColor) : null;
      const customStyleAttr = pillVisual
        ? ` style="--chip-bg:${esc(pillVisual.bg)}; --chip-color:${esc(pillVisual.fg)};"`
        : '';
      const showActualMarks = Boolean(code && displayCode === code);

      if (!tipSeriesLabel) {
        tipSeriesLabel = 'สถานะ';
        tipSeriesValue = isLookback ? 'รอยต่อเดือนก่อน (ไม่มีเวร)' : 'ยังไม่ได้จัดเวร (ดับเบิลคลิกเพื่อลงเวร)';
      }
      const tipSwatchColor = pillVisual?.bg
        || (simCell ? '#7c3aed' : (extCell ? '#64748b' : '#cbd5e1'));
      cellTooltipMap[`${st.staff_id}|${iso}`] = {
        title: tipTitleText,
        swatchColor: tipSwatchColor,
        seriesLabel: tipSeriesLabel,
        seriesValue: tipSeriesValue,
        metaRows: tipMetaRows
      };

      const simClockHtml = simCell
        ? `<span class="sim-clock-mark" aria-hidden="true">${ICONS.simClockSvg()}</span>`
        : '';

      const simCellClass = simCell ? 'sim-pending-cell' : '';

      const useInChargeStarChip = Boolean(
        showActualMarks && isInCharge && !isAdhocCell && (chipLabelText === 'D' || chipLabelText === 'N')
      );

      const inChargeStarSvg = '<svg class="incharge-star-svg" viewBox="0 0 36 36" aria-hidden="true"><polygon points="18,3 22.94,12 33.03,13.92 25.99,21.4 27.29,31.58 18,27.2 8.71,31.58 10.01,21.4 2.97,13.92 13.06,12" fill="var(--chip-bg, #0284c7)" stroke="#f59e0b" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/></svg>';

      const chipHtml = displayCode
        ? (useInChargeStarChip
          ? `<span class="shift-chip ${isCustomCode ? 's-custom' : `s-${esc(displayCode)}`} is-incharge-star${showActualMarks && isOt ? ' is-ot-chip' : ''}"${customStyleAttr}>
              ${simClockHtml}
              ${inChargeStarSvg}
              <span class="incharge-star-label">${esc(chipLabelText)}</span>
              ${showActualMarks && isOt ? ICONS.otBadgeHtml('ot-dot', 14, false) : ''}
            </span>`
          : `<span class="shift-chip ${isCustomCode ? 's-custom' : `s-${esc(displayCode)}`} ${isAdhocCell ? 's-adhoc' : ''}${showActualMarks && isOt ? ' is-ot-chip' : ''}"${customStyleAttr}>
              ${simClockHtml}
              ${esc(chipLabelText)}
              ${showActualMarks && isInCharge ? `<span class="star-mark">${ICONS.starImg(11, 'display:block;')}</span>` : ''}
              ${showActualMarks && isOt ? ICONS.otBadgeHtml('ot-dot', 14, false) : ''}
            </span>`)
        : (simCell
          ? `<span class="shift-chip s-custom" style="--chip-bg:#7c3aed; --chip-color:#ffffff;">${simClockHtml}⇄</span>`
          : (extCell
            ? `<span class="cross-unit-badge">${esc(extCell.shift_code)}<small>${esc(extCell.unit_name)}</small></span>`
            : `<span style="color:#cbd5e1;">·</span>`));

      const autoFillCornerHtml = isAutoFilledCell
        ? '<span class="autofill-corner-mark no-print" aria-hidden="true"></span>'
        : '';

      return `<td class="r-cell ${simCellClass} ${isAutoFilledCell ? 'is-autofill-cell' : ''} ${isLookback ? 'lookback-cell' : ''} ${isDividerEnd ? 'lookback-divider-end' : ''} ${hol ? 'holiday-bg' : (isWeekend ? 'weekend-bg' : '')} ${hasCrit ? 'has-crit' : ''} ${hasWarn ? 'has-warn' : ''} ${extCell ? 'has-cross-unit' : ''}"
        data-staff="${esc(st.staff_id)}"
        data-date="${esc(iso)}"
        data-shift="${esc(displayCode)}"
        data-ot="${showActualMarks && isOt ? '1' : '0'}"
        data-adhoc="${isAdhocCell ? '1' : '0'}"
        data-autofill="${isAutoFilledCell ? '1' : '0'}"
        aria-label="${esc(tooltipParts.join(' | '))}">${autoFillCornerHtml}${chipHtml}</td>`;
    }).join('');

    const overQuota = stStat.used_off_total > stStat.off_quota;
    const quotaColor = overQuota ? '#dc2626' : '#0f172a';
    const rowSimCount = simActive ? (simCountByStaff[st.staff_id] || 0) : 0;

    // คำนวณยอดเปลี่ยนแปลงจำลอง (Delta) ของบุคลากรคนนี้เมื่อเปิดโหมดจำลองคำขอรออนุมัติ
    let simDeltaD = 0;
    let simDeltaN = 0;
    let simDeltaOff = 0;
    let simDeltaHours = 0;
    if (simActive && rowSimCount > 0) {
      const staffSimObj = pendingSim.overlayMap?.[st.staff_id] || {};
      for (const [iso, simCell] of Object.entries(staffSimObj)) {
        if (!simCell) continue;
        const prevCode = String(sCells[iso]?.shift_code || '').toUpperCase();
        const prevIsOff = Boolean(prevCode && isOffOrLeaveShiftCode(prevCode));
        const prevHrs = (prevCode === 'D' || prevCode === 'N')
          ? (Number(state.shiftMap?.[prevCode]?.hours_count) || 12)
          : 0;

        if (simCell.request_type === 'SHIFT_BOOKING' && (simCell.shift_code === 'D' || simCell.shift_code === 'N')) {
          const nextCode = simCell.shift_code;
          if (prevCode !== nextCode) {
            if (nextCode === 'D') simDeltaD += 1;
            else simDeltaN += 1;
            if (prevCode === 'D') simDeltaD -= 1;
            else if (prevCode === 'N') simDeltaN -= 1;
            else if (prevIsOff) simDeltaOff -= 1;
            const nextHrs = Number(state.shiftMap?.[nextCode]?.hours_count) || 12;
            simDeltaHours += (nextHrs - prevHrs);
          }
        } else if (simCell.request_type === 'PRE_OFF_REQUEST') {
          if (!prevIsOff) {
            simDeltaOff += 1;
            if (prevCode === 'D') simDeltaD -= 1;
            else if (prevCode === 'N') simDeltaN -= 1;
            simDeltaHours -= prevHrs;
          }
        }
      }
    }

    const simTotalD = stStat.count_d + simDeltaD;
    const simTotalN = stStat.count_n + simDeltaN;
    const simTotalOff = stStat.used_off_total + simDeltaOff;
    const simTotalHours = stStat.total_hours + simDeltaHours;
    const fmtDelta = fmtSigned;

    const stdMonthlyHours = Number(d.evaluation?.standardMonthlyHours || 0);
    const personalMinHours = window.SmartNurseUI.resolveStaffMinHours(stStat, stdMonthlyHours);
    const leaveDeductionHours = Number(stStat.leave_deduction_hours || 0);
    const stdWorkdays = Number(d.evaluation?.standardWorkdays || 0);
    const isShortHours = personalMinHours > 0 && stStat.total_hours < personalMinHours;
    const dnDiff = Number(stStat.count_d || 0) - Number(stStat.count_n || 0);
    const absDnDiff = Math.abs(dnDiff);
    const totalDnShifts = Number(stStat.count_d || 0) + Number(stStat.count_n || 0);
    const dnDiffText = fmtSigned(dnDiff);
    const showDnDelta = totalDnShifts >= 4 && absDnDiff >= 4;
    const dnDeltaColor = absDnDiff >= 5 ? '#dc2626' : '#b45309';
    const hoursColor = isShortHours ? '#dc2626' : '#16a34a';

    // เก็บข้อมูลสรุปรายบุคคลไว้เป็น SSOT สำหรับหน้าต่างดับเบิลคลิกดูรายละเอียด (#sum-detail-popover)
    rowSummaryMap[st.staff_id] = {
      staff_id: st.staff_id,
      full_name: st.full_name,
      staff_type: st.staff_type,
      clinical_ladder: st.clinical_ladder || '',
      count_d: Number(stStat.count_d || 0),
      count_n: Number(stStat.count_n || 0),
      count_ot: Number(stStat.count_ot || 0),
      count_in_charge: Number(stStat.count_in_charge || 0),
      count_holiday_work: Number(stStat.count_holiday_work || 0),
      count_leave: Number(stStat.count_leave || 0),
      leave_deduction_hours: leaveDeductionHours,
      used_off_total: Number(stStat.used_off_total || 0),
      off_quota: Number(stStat.off_quota || 0),
      total_hours: Number(stStat.total_hours || 0),
      std_monthly_hours: stdMonthlyHours,
      personal_min_hours: personalMinHours,
      std_workdays: stdWorkdays,
      dn_diff: dnDiff,
      row_sim_count: rowSimCount,
      sim_active: simActive,
      sim_delta_d: simDeltaD,
      sim_delta_n: simDeltaN,
      sim_delta_off: simDeltaOff,
      sim_delta_hours: simDeltaHours,
      sim_total_d: simTotalD,
      sim_total_n: simTotalN,
      sim_total_off: simTotalOff,
      sim_total_hours: simTotalHours,
      month: d.month || state.currentMonth || ''
    };

    const sumCellHint = 'คลิกเพื่อไฮไลต์แถว • ดับเบิลคลิกเพื่อดูรายละเอียดสรุป';
    const hoursTitle = sumCellHint;
    const dTitle = sumCellHint;
    const nTitle = sumCellHint;
    const offTitle = sumCellHint;

    const isHeadNurse = Boolean(window.SmartNurseUI?.isHeadNurseLadder?.(st.clinical_ladder));
    const ladderIconHtml = window.SmartNurseUI?.renderClinicalLadderIconHtml?.(st.clinical_ladder, 12, 'staff-ladder-corner-mark') || '';

    return `
      <tr data-row-staff="${esc(st.staff_id)}" class="${rowSimCount > 0 ? 'has-sim-pending' : ''}">
        <td class="sticky-col-staff${isHeadNurse ? ' is-head-nurse-cell' : ''}">${ladderIconHtml}
          <div class="staff-cell-meta">
            <div style="min-width:0;">
              <div class="staff-name-line" title="${esc(st.full_name)}${stStat.counts_in_shift_quota === false ? ' (ไม่นับอัตรากำลังในการลงกะ)' : ''}">${esc(st.full_name)}${rowSimCount > 0 ? ` <span class="sim-row-badge" title="มีคำขอรออนุมัติจำลองในเดือนนี้ ${rowSimCount} ช่อง">🕒 ${rowSimCount}</span>` : ''}</div>
            </div>
          </div>
        </td>
        ${dayTds}
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="D" style="color:#0369a1;" title="${esc(dTitle)}"><div>${stStat.count_d}</div>${simActive && simDeltaD !== 0 ? `<div class="sum-sim-delta no-print">${esc(fmtDelta(simDeltaD))}</div>` : ''}</td>
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="N" style="color:#3730a3;" title="${esc(nTitle)}"><div>${stStat.count_n}</div>${simActive && simDeltaN !== 0 ? `<div class="sum-sim-delta no-print">${esc(fmtDelta(simDeltaN))}</div>` : ''}</td>
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="OT" style="color:#ffcc00;" title="${esc(sumCellHint)}">${stStat.count_ot}</td>
        <td class="sum-col sum-filter-cell" data-quota-staff="${esc(st.staff_id)}" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="OFF" style="color:${quotaColor};" title="${esc(offTitle)}"><div>${stStat.used_off_total}/${stStat.off_quota}</div>${simActive && simDeltaOff !== 0 ? `<div class="sum-sim-delta no-print ${simTotalOff > stStat.off_quota ? 'is-over' : ''}">${esc(fmtDelta(simDeltaOff))}</div>` : ''}</td>
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="HOURS" style="color:${hoursColor};" title="${esc(hoursTitle)}"><div>${stStat.total_hours}</div>${simActive && simDeltaHours !== 0 ? `<div class="sum-sim-delta no-print ${stdMonthlyHours > 0 && simTotalHours >= stdMonthlyHours ? 'is-ok' : ''}">→${simTotalHours}</div>` : (showDnDelta ? `<div class="sum-dn-delta" style="color:${dnDeltaColor};">Δ${esc(dnDiffText)}</div>` : '')}</td>
      </tr>
    `;
  }).join('');

  if (showRn && showPn) {
    tbody.innerHTML = `
      ${renderStaffRows(rnStaff)}
      <tr class="group-divider-row pn-group">
        <td colspan="${dateSpanCols}"><div style="display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%;"><span>กลุ่มผู้ช่วยพยาบาล (<span style="color:#047857;">PN — Practical Nurse</span>) • จำนวน ${pnStaff.length} คน</span><button type="button" class="roster-rules-trigger-btn no-print" data-open-roster-rules="1" title="ดูกฎรูปแบบการลงกะ (คลิกเปิดและลากย้ายหน้าต่างได้)" aria-label="ดูกฎรูปแบบการลงกะ">${ICONS.clipboardImg(16)}</button></div></td>
        <th colspan="5" class="sum-col sum-group-th" title="สรุปผลจำนวนเวร วันหยุด และชั่วโมงทำงานประจำเดือน">Result</th>
      </tr>
      ${buildDateHeaderRowsHtml('รายชื่อผู้ช่วยพยาบาล (PN)', { isPnSubhead: true })}
      ${renderStaffRows(pnStaff)}
    `;
  } else if (showRn) {
    tbody.innerHTML = renderStaffRows(rnStaff);
  } else {
    tbody.innerHTML = renderStaffRows(pnStaff);
  }

  const countLookbackDay = (iso, targetType) => {
    let rn = 0;
    let pn = 0;
    for (const st of d.staff) {
      if (statsMap[st.staff_id]?.counts_in_shift_quota === false) continue;
      const c = lookbackCellMap[st.staff_id]?.[iso];
      if (!c) continue;
      const sc = c.shift_code;
      const match = targetType === 'OFF' ? (sc === 'OFF' || sc === 'V' || sc === 'SICK' || sc === 'TRN') : (sc === targetType);
      if (match) {
        if (st.staff_type === 'RN') rn++;
        else pn++;
      }
    }
    return { rn, pn };
  };

  const singleRoleClass = (showRn && showPn) ? '' : 'hm-single-role';

  const buildLookbackHmTds = (targetType) => lookbackDays.map(iso => {
    const { rn, pn } = countLookbackDay(iso, targetType);
    const isDividerEnd = iso === lookbackLastIso;
    const tipText = (showRn && showPn)
      ? `รอยต่อเดือนก่อน (${formatDMY(iso)}): RN ${rn} คน, PN ${pn} คน`
      : (showRn
        ? `รอยต่อเดือนก่อน (${formatDMY(iso)}): RN ${rn} คน`
        : `รอยต่อเดือนก่อน (${formatDMY(iso)}): PN ${pn} คน`);
    const bodyHtml = (showRn && showPn)
      ? `<div>R:${rn}</div><div style="font-weight:500; font-size:8px;">P:${pn}</div>`
      : (showRn ? `<div>R:${rn}</div>` : `<div>P:${pn}</div>`);
    return `<td class="hm-cell lookback-hm-cell ${singleRoleClass} ${isDividerEnd ? 'lookback-divider-end' : ''}" title="${esc(tipText)}">${bodyHtml}</td>`;
  }).join('');

  const buildHeatmapTds = (shiftCode) => buildLookbackHmTds(shiftCode) + days.map(iso => {
    const b = dailyHeatmap[iso]?.[shiftCode] || {
      rn: 0, pn: 0, regularRn: 0, regularPn: 0, minRn: 0, maxRn: 0, minPn: 0, maxPn: 0,
      total: 0, regularTotal: 0, ot: 0,
      rnLabel: '0', pnLabel: '0', totalLabel: '0', inCharge: 0, hasOverride: false, status: 'EMPTY', issues: []
    };
    const delta = simActive ? (pendingSim.dailyDelta?.[iso]?.[shiftCode] || { rn: 0, pn: 0 }) : { rn: 0, pn: 0 };
    const simRn = b.regularRn + Number(delta.rn || 0);
    const simPn = b.regularPn + Number(delta.pn || 0);
    const rnDeltaHtml = (simActive && delta.rn !== 0) ? `<span class="sim-hm-delta">→${simRn}</span>` : '';
    const pnDeltaHtml = (simActive && delta.pn !== 0) ? `<span class="sim-hm-delta">→${simPn}</span>` : '';

    let cellStatus = b.status;
    let tip = '';
    let cellHtml = '';
    if (showRn && showPn) {
      const simTipSuffix = (simActive && (delta.rn !== 0 || delta.pn !== 0))
        ? ` | จำลองหลังอนุมัติคำขอในโควตา: RN=${simRn}, PN=${simPn}`
        : '';
      tip = (b.issues.length > 0
        ? `${formatDisplayTextDates(b.issues.join(' | '))} (คลิกเพื่อปรับโควตากะ RN/PN เฉพาะวันนี้)`
        : `${formatDMY(iso)} เวร ${shiftCode}: RN ${b.regularRn}/${b.rnLabel} คน, PN ${b.regularPn}/${b.pnLabel} คน (รวม ${b.regularTotal}/${b.totalLabel}${b.ot ? ` +${b.ot} OT` : ''}) — คลิกเพื่อปรับโควตาเฉพาะวันนี้`) + simTipSuffix;
      cellHtml = `<div>R:${b.regularRn}${rnDeltaHtml}/${esc(b.rnLabel)}${b.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>
      <div style="font-weight:500; font-size:8px;">P:${b.regularPn}${pnDeltaHtml}/${esc(b.pnLabel)}${b.ot ? `+${b.ot}` : ''}</div>`;
    } else if (showRn) {
      if (b.rn === 0 && b.minRn > 0) cellStatus = 'EMPTY';
      else if (b.rn < b.minRn) cellStatus = 'CRITICAL';
      else if (b.regularRn > b.maxRn || (b.rn > 0 && b.inCharge === 0)) cellStatus = 'WARNING';
      else cellStatus = 'OK';
      const simTipSuffix = (simActive && delta.rn !== 0) ? ` | จำลองหลังอนุมัติคำขอในโควตา: RN=${simRn}` : '';
      tip = `${formatDMY(iso)} เวร ${shiftCode} (RN): ${b.regularRn}/${b.rnLabel} คน${b.rn > 0 && b.inCharge === 0 ? ' • ยังไม่ตั้งหัวหน้าเวร' : ''} — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTipSuffix}`;
      cellHtml = `<div>R:${b.regularRn}${rnDeltaHtml}/${esc(b.rnLabel)}${b.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>`;
    } else {
      if (b.pn === 0 && b.minPn > 0) cellStatus = 'EMPTY';
      else if (b.pn < b.minPn || b.regularPn > b.maxPn) cellStatus = 'WARNING';
      else cellStatus = 'OK';
      const simTipSuffix = (simActive && delta.pn !== 0) ? ` | จำลองหลังอนุมัติคำขอในโควตา: PN=${simPn}` : '';
      tip = `${formatDMY(iso)} เวร ${shiftCode} (PN): ${b.regularPn}/${b.pnLabel} คน — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTipSuffix}`;
      cellHtml = `<div>P:${b.regularPn}${pnDeltaHtml}/${esc(b.pnLabel)}${b.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>`;
    }

    return `<td class="hm-cell clickable hm-${cellStatus} ${singleRoleClass}" data-hm-date="${esc(iso)}" data-hm-shift="${esc(shiftCode)}" onclick="window.openDailyQuotaModal('${esc(iso)}')" title="${esc(tip)}">${cellHtml}</td>`;
  }).join('');

  const buildDailyOffTds = () => buildLookbackHmTds('OFF') + days.map(iso => {
    const offB = dailyHeatmap[iso]?.OFF || {
      total: 0, rn: 0, pn: 0, maxOffToday: 0, maxRnOffToday: 0, maxPnOffToday: 0,
      remainingOffSlots: 0, hasOverride: false, status: 'OK'
    };
    const delta = simActive ? (pendingSim.dailyDelta?.[iso]?.OFF || { rn: 0, pn: 0 }) : { rn: 0, pn: 0 };
    const simRn = offB.rn + Number(delta.rn || 0);
    const simPn = offB.pn + Number(delta.pn || 0);
    const rnDeltaHtml = (simActive && delta.rn !== 0) ? `<span class="sim-hm-delta">→${simRn}</span>` : '';
    const pnDeltaHtml = (simActive && delta.pn !== 0) ? `<span class="sim-hm-delta">→${simPn}</span>` : '';

    let cellStatus = offB.status;
    let tip = '';
    let cellHtml = '';
    if (showRn && showPn) {
      const simTipSuffix = (simActive && (delta.rn !== 0 || delta.pn !== 0))
        ? ` | จำลองหลังอนุมัติคำขอในโควตา: RN หยุด=${simRn}, PN หยุด=${simPn}`
        : '';
      tip = `${formatDMY(iso)} โควตาหยุดรายวันแยกสาย: RN หยุด ${offB.rn}/${offB.maxRnOffToday} คน • PN หยุด ${offB.pn}/${offB.maxPnOffToday} คน (รวมหยุด ${offB.total}/${offB.maxOffToday}) — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTipSuffix}`;
      cellHtml = `<div>R:${offB.rn}${rnDeltaHtml}/${offB.maxRnOffToday}${offB.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>
      <div style="font-weight:500; font-size:8px;">P:${offB.pn}${pnDeltaHtml}/${offB.maxPnOffToday}</div>`;
    } else if (showRn) {
      cellStatus = offB.rn > offB.maxRnOffToday ? 'OVER' : (offB.maxRnOffToday > 0 && offB.rn === offB.maxRnOffToday ? 'FULL' : 'OK');
      const simTipSuffix = (simActive && delta.rn !== 0) ? ` | จำลองหลังอนุมัติคำขอในโควตา: RN หยุด=${simRn}` : '';
      tip = `${formatDMY(iso)} โควตาหยุดรายวัน (RN): ${offB.rn}/${offB.maxRnOffToday} คน — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTipSuffix}`;
      cellHtml = `<div>R:${offB.rn}${rnDeltaHtml}/${offB.maxRnOffToday}${offB.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>`;
    } else {
      cellStatus = offB.pn > offB.maxPnOffToday ? 'OVER' : (offB.maxPnOffToday > 0 && offB.pn === offB.maxPnOffToday ? 'FULL' : 'OK');
      const simTipSuffix = (simActive && delta.pn !== 0) ? ` | จำลองหลังอนุมัติคำขอในโควตา: PN หยุด=${simPn}` : '';
      tip = `${formatDMY(iso)} โควตาหยุดรายวัน (PN): ${offB.pn}/${offB.maxPnOffToday} คน — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTipSuffix}`;
      cellHtml = `<div>P:${offB.pn}${pnDeltaHtml}/${offB.maxPnOffToday}${offB.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>`;
    }

    return `<td class="hm-cell clickable hm-${cellStatus} ${singleRoleClass}" data-hm-date="${esc(iso)}" data-hm-shift="OFF" onclick="window.openDailyQuotaModal('${esc(iso)}')" title="${esc(tip)}">${cellHtml}</td>`;
  }).join('');

  const cap = d.evaluation.monthlyCapacityBalance;
  const rnDLbl = fmtRange(d.unit.min_rn_day, d.unit.max_rn_day);
  const pnDLbl = fmtRange(d.unit.min_pn_day, d.unit.max_pn_day);
  const rnNLbl = fmtRange(d.unit.min_rn_night, d.unit.max_rn_night);
  const pnNLbl = fmtRange(d.unit.min_pn_night, d.unit.max_pn_night);

  const daySumText = (showRn && showPn)
    ? `รวม ${fmtRange(d.unit.min_total_day, d.unit.max_total_day)} คน/กะ`
    : (showRn ? `RN ${rnDLbl} คน/กะ` : `PN ${pnDLbl} คน/กะ`);
  const nightSumText = (showRn && showPn)
    ? `รวม ${fmtRange(d.unit.min_total_night, d.unit.max_total_night)} คน/กะ`
    : (showRn ? `RN ${rnNLbl} คน/กะ` : `PN ${pnNLbl} คน/กะ`);
  const offRoleTag = (showRn && showPn) ? '(RN/PN)' : (showRn ? '(RN)' : '(PN)');
  const offPoolVal = cap
    ? Math.max(0, (showRn && showPn) ? cap.unitMaxOffPool : (showRn ? cap.rnMaxOffPool : cap.pnMaxOffPool))
    : '-';

  tfoot.innerHTML = `
    <tr class="heatmap-row">
      <td class="sticky-col-staff">
        <div class="footer-quota-line">
          <span>${DAY_ICON_SVG}Day</span>
          <span style="display:inline-flex; gap:4px; align-items:center;">
            ${showRn ? `<span class="footer-stepper" title="โควตา RN Day (${rnDLbl} คน)">
              <small style="color:#3730a3; font-weight:700;">RN</small>
              <button type="button" class="footer-step-btn q-step-minus no-print" onclick="window.adjustUnitShiftQuota('RN_D', -1)">-</button>
              <span>${esc(rnDLbl)}</span>
              <button type="button" class="footer-step-btn q-step-plus no-print" onclick="window.adjustUnitShiftQuota('RN_D', 1)">+</button>
            </span>` : ''}
            ${showPn ? `<span class="footer-stepper" title="โควตา PN Day (${pnDLbl} คน)">
              <small style="color:#047857; font-weight:700;">PN</small>
              <button type="button" class="footer-step-btn q-step-minus no-print" onclick="window.adjustUnitShiftQuota('PN_D', -1)">-</button>
              <span>${esc(pnDLbl)}</span>
              <button type="button" class="footer-step-btn q-step-plus no-print" onclick="window.adjustUnitShiftQuota('PN_D', 1)">+</button>
            </span>` : ''}
          </span>
        </div>
      </td>
      ${buildHeatmapTds('D')}
      <td colspan="5" class="sum-col">${daySumText}</td>
    </tr>
    <tr class="heatmap-row">
      <td class="sticky-col-staff">
        <div class="footer-quota-line">
          <span>${NIGHT_ICON_SVG}Night</span>
          <span style="display:inline-flex; gap:4px; align-items:center;">
            ${showRn ? `<span class="footer-stepper" title="โควตา RN Night (${rnNLbl} คน)">
              <small style="color:#3730a3; font-weight:700;">RN</small>
              <button type="button" class="footer-step-btn q-step-minus no-print" onclick="window.adjustUnitShiftQuota('RN_N', -1)">-</button>
              <span>${esc(rnNLbl)}</span>
              <button type="button" class="footer-step-btn q-step-plus no-print" onclick="window.adjustUnitShiftQuota('RN_N', 1)">+</button>
            </span>` : ''}
            ${showPn ? `<span class="footer-stepper" title="โควตา PN Night (${pnNLbl} คน)">
              <small style="color:#047857; font-weight:700;">PN</small>
              <button type="button" class="footer-step-btn q-step-minus no-print" onclick="window.adjustUnitShiftQuota('PN_N', -1)">-</button>
              <span>${esc(pnNLbl)}</span>
              <button type="button" class="footer-step-btn q-step-plus no-print" onclick="window.adjustUnitShiftQuota('PN_N', 1)">+</button>
            </span>` : ''}
          </span>
        </div>
      </td>
      ${buildHeatmapTds('N')}
      <td colspan="5" class="sum-col">${nightSumText}</td>
    </tr>
    <tr class="heatmap-row">
      <td class="sticky-col-staff">
        <div class="footer-quota-line">
          <span>${VAC_V_ICON_SVG}หยุด/วัน <small style="color:#047857; font-weight:600;">${offRoleTag}</small></span>
          <button type="button" class="footer-step-btn no-print" style="width:auto; padding:0 5px;" onclick="window.syncUnitOffQuotaFromShifts()" title="ซิงก์โควตาหยุดรายเดือนแยกสาย RN และ PN">⚖️ ซิงก์</button>
        </div>
      </td>
      ${buildDailyOffTds()}
      <td colspan="5" class="sum-col">หยุด ≤ ${offPoolVal} วัน/ด.</td>
    </tr>
  `;

  applyRowGreenHighlight();
  applyColGreenHighlight();
  window.DeficitAutoFillModule?.updateToolbarBadge(d);

  // อัปเดตตัวเลขจำนวนช่องที่ระบบเติมอัตโนมัติในคู่มือสัญลักษณ์ (หน้าต่าง schedule.png)
  const autoFillCntEl = document.getElementById('autofill-legend-count');
  if (autoFillCntEl) {
    let autoFillCount = 0;
    for (const st of (d.staff || [])) {
      const cellsObj = cellMap[st.staff_id] || {};
      for (const iso of days) {
        if (isAutoFillNote(cellsObj[iso]?.note)) autoFillCount++;
      }
    }
    autoFillCntEl.textContent = String(autoFillCount);
  }

  // อัปเดตสัญลักษณ์และจำนวนช่องคำขอรออนุมัติ (นาฬิกา) ในคู่มือสัญลักษณ์ (หน้าต่าง schedule.png)
  const simClockLegendIconEl = document.getElementById('sim-clock-legend-icon');
  if (simClockLegendIconEl && !simClockLegendIconEl.dataset.ssotBound) {
    simClockLegendIconEl.innerHTML = ICONS.simClockSvg(15);
    simClockLegendIconEl.dataset.ssotBound = '1';
  }
  const simClockCntEl = document.getElementById('sim-clock-legend-count');
  if (simClockCntEl) {
    let totalPendingCells = 0;
    for (const dateObj of Object.values(pendingSim.overlayMap || {})) {
      totalPendingCells += Object.keys(dateObj || {}).length;
    }
    simClockCntEl.textContent = String(totalPendingCells);
  }
  updateRulesPopoverMonthlyHours(d);
  // ซิงก์หน้าต่างสรุปรายบุคคล (#sum-detail-popover) ให้ตรงกับข้อมูลล่าสุดเสมอหากเปิดค้างอยู่
  if (typeof refreshOpenSumDetailPopover === 'function') {
    refreshOpenSumDetailPopover();
  }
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

  const hl = state.rowHighlight;
  if (!hl || !hl.staffId) return;

  const rowEl = document.querySelector(`#roster-tbody tr[data-row-staff="${hl.staffId}"]`);
  if (!rowEl) return;

  rowEl.classList.add('row-green-hl');

  const activeSumCell = rowEl.querySelector(`td.sum-filter-cell[data-sum-filter="${hl.filter}"]`);
  if (activeSumCell) {
    activeSumCell.classList.add('sum-green-active');
  }

  rowEl.querySelectorAll('td.r-cell').forEach(td => {
    const code = td.dataset.shift || '';
    const isOt = td.dataset.ot === '1';
    let isMatch = false;
    if (hl.filter === 'CELL') isMatch = Boolean(hl.dateStr && td.dataset.date === hl.dateStr);
    else if (hl.filter === 'D') isMatch = code === 'D';
    else if (hl.filter === 'N') isMatch = code === 'N';
    else if (hl.filter === 'OT') isMatch = isOt && (code === 'D' || code === 'N');
    else if (hl.filter === 'OFF') isMatch = isOffOrLeaveShiftCode(code);
    else if (hl.filter === 'HOURS') isMatch = code === 'D' || code === 'N';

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
  const d = state.rosterData;
  const menuEl = document.getElementById('cell-context-menu');
  if (!d || !td || !menuEl) return;

  const staffId = td.dataset.staff;
  const dateStr = td.dataset.date;
  if (!staffId || !dateStr) return;

  if (td.classList.contains('lookback-cell')) {
    showToast('💡 ช่องรอยต่อเดือนก่อนหน้าใช้สำหรับตรวจสอบความต่อเนื่องเท่านั้น กรุณากดปุ่ม ◀ เพื่อย้อนไปแก้ไขในเดือนก่อนหน้า', 'info');
    return;
  }

  const staff = d.staff.find(s => s.staff_id === staffId);
  if (!staff) return;

  closeCellContextMenu();

  const existing = d.evaluation?.cellMap?.[staffId]?.[dateStr] || null;
  const currentCode = String(existing?.shift_code || '').toUpperCase();
  const dt = new Date(`${dateStr}T00:00:00`);
  const dowLabel = Number.isNaN(dt.getTime()) ? '' : `${THAI_DOW_SHORT[dt.getDay()]}. `;
  const holidayMap = d.holidayMap || state.allHolidaysMap || {};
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
        <span class="cell-ctx-icon" aria-hidden="true"><img src="/assets/trash.png" alt="" width="16" height="16" style="object-fit:contain; display:block;"></span>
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
      <span class="cell-ctx-icon" aria-hidden="true"><img src="/assets/to-do-list.png" alt="" width="16" height="16" style="object-fit:contain; display:block;"></span>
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
  const d = state.rosterData;
  if (!d) return;

  const brush = overrideBrush;
  if (!brush) {
    showToast('ดับเบิลคลิก ที่ช่องตารางเพื่อเลือกกะ / ล้างช่อง', 'info', { iconHtml: DOUBLE_CLICK_ICON_SVG });
    return;
  }

  const isLookbackOnly = Array.isArray(d.lookbackDays) && d.lookbackDays.includes(dateStr) && !(d.evaluation?.days || []).includes(dateStr);
  if (isLookbackOnly) {
    showToast('💡 ช่องรอยต่อเดือนก่อนหน้าใช้สำหรับตรวจสอบความต่อเนื่องเท่านั้น กรุณากดปุ่ม ◀ เพื่อย้อนไปแก้ไขในเดือนก่อนหน้า', 'info');
    return;
  }

  const existing = d.evaluation.cellMap[staffId]?.[dateStr] || null;
  const staff = d.staff.find(s => s.staff_id === staffId);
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
      unit_id: d.unit.unit_id,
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
      unit_id: d.unit.unit_id,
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
      unit_id: d.unit.unit_id,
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
    const [h, m] = hm.split(':').map(Number);
    return h * 60 + m;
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
      const ov = Math.min(aEnd, sEnd + offset) - Math.max(aStart, sStart + offset);
      if (ov > 0) overlap += ov;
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
  const s = String(startVal || '').trim();
  const e = String(endVal || '').trim();
  if (!hmRe.test(s) || !hmRe.test(e)) return null;
  const [sh, sm] = s.split(':').map(Number);
  const [eh, em] = e.split(':').map(Number);
  let mins = (eh * 60 + em) - (sh * 60 + sm);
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

  const dl = document.getElementById('unit-zones-datalist');
  if (dl && state.rosterData?.unit?.zones_list) {
    dl.innerHTML = state.rosterData.unit.zones_list.map(z => `<option value="${esc(z)}"></option>`).join('');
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
  const inChargeTxt = live.inCharge
    ? `${ICONS.starImg(14, 'vertical-align:-0.18em; margin-right:4px;')}หัวหน้าเวรปัจจุบัน: <strong>${esc(live.inCharge.full_name)} (RN)</strong>`
    : '⚠️ ยังไม่ระบุหัวหน้าเวรในกะปัจจุบัน';
  liveEl.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
      <div>
        <strong>สถานะผู้กำลังปฏิบัติงานจริง ณ ขณะนี้ (${esc(live.activeShiftHint)} — รองรับกะ N ข้ามเที่ยงคืน):</strong>
        รวม <strong>${live.onDuty.length}</strong> คน (👩‍⚕️ RN ${live.rnCount} คน | 🧑‍⚕️ PN ${live.pnCount} คน) • ${inChargeTxt}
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
      container.innerHTML = `<div style="text-align:center; color:#94a3b8; padding:24px;">ยังไม่มีผู้ถูกจัดขึ้นเวรในกะนี้</div>`;
      return;
    }

    container.innerHTML = list.map(item => `
      <div class="duty-member-row ${item.duty_role === 'IN_CHARGE' ? 'in-charge' : ''}">
        <div style="flex:1; min-width:0;">
          <div style="font-weight:700; font-size:13px; display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
            <span>${item.duty_role === 'IN_CHARGE' ? ICONS.starImg(14, 'vertical-align:-0.18em; margin-right:4px;') : ''}${esc(item.full_name)}</span>
            <small style="color:#64748b; font-weight:600;">(${esc(item.clinical_ladder)})</small>
            ${item.is_overtime ? '<span style="color:#ffcc00;font-size:11px;font-weight:800;">OT</span>' : ''}
          </div>
          <div style="font-size:11.5px; color:#475569; margin-top:2px;">
            บทบาท: <strong>${esc(item.duty_role)}</strong>
            ${item.assigned_zone ? ` • โซน/ห้อง: <strong>${esc(item.assigned_zone)}</strong>` : ''}
            ${item.skills?.length ? ` • ทักษะ: ${esc(item.skills.join(', '))}` : ''}
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
          <span class="role-tag ${item.staff_type.toLowerCase()}">${esc(item.staff_type)}</span>
        </div>
      </div>
    `).join('');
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
  const d = state.rosterData;
  if (!d) return;
  const { days, cellMap, staffStats, dailyHeatmap } = d.evaluation;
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
    'ค่าตอบแทนเวรรวม (บาท)'
  ];

  const rows = [header];
  for (const st of d.staff) {
    const sCells = cellMap[st.staff_id] || {};
    const stat = statsMap[st.staff_id] || { count_d: 0, count_n: 0, count_holiday_work: 0, count_ot: 0, used_off_total: 0, off_quota: 15, total_hours: 0, total_allowance: 0 };
    const dayVals = days.map(iso => {
      const c = sCells[iso];
      if (!c) return '';
      let txt = c.shift_code;
      if (c.duty_role === 'IN_CHARGE') txt += '*';
      if (c.is_overtime) txt += '(OT)';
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
      stat.total_allowance
    ]);
  }

  rows.push(['', '', '', 'สรุปเวร D (07:00-19:00) RN/PN', ...days.map(iso => `RN:${dailyHeatmap[iso].D.rn}/PN:${dailyHeatmap[iso].D.pn}`)]);
  rows.push(['', '', '', 'สรุปเวร N (19:00-07:00) RN/PN', ...days.map(iso => `RN:${dailyHeatmap[iso].N.rn}/PN:${dailyHeatmap[iso].N.pn}`)]);

  const csvContent = '\uFEFF' + rows.map(r =>
    r.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')
  ).join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Nurse_Roster_${d.unit.unit_code}_${state.currentMonth}.csv`;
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
    const cs = window.getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  });
  if (openModal) return true;
  const rulesPop = document.getElementById('roster-rules-popover');
  if (rulesPop && window.getComputedStyle(rulesPop).display !== 'none') return true;
  if (document.getElementById('matrix-view-filter-group')?.classList.contains('open')) return true;
  return false;
}

function bindEvents() {
  if (state._eventsBound) return;
  state._eventsBound = true;
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchMainTab(btn.dataset.tab);
    });
  });

  const btnCollapseUnits = document.getElementById('btn-collapse-units');
  applyUnitsDrawerCollapsed(state.unitsCollapsed, false);
  const toggleUnitsDrawer = () => {
    applyUnitsDrawerCollapsed(!state.unitsCollapsed, true);
  };
  btnCollapseUnits?.addEventListener('click', toggleUnitsDrawer);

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
    const [y, m] = state.currentMonth.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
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
    try {
      localStorage.setItem('snr_show_lookback_days', state.showLookbackDays ? '1' : '0');
    } catch (e) { /* ignore */ }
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
    try {
      localStorage.setItem('snr_matrix_role_view', nextView);
    } catch (err) { /* ignore */ }
    renderRosterMatrix();
  });

  const setSimulatePendingMode = async (nextVal) => {
    state.simulatePendingMode = Boolean(nextVal);
    try {
      localStorage.setItem('snr_simulate_pending_mode', state.simulatePendingMode ? '1' : '0');
    } catch (e) { /* ignore */ }

    // หากเปิดโหมดจำลองแต่ตัวกรอง RN/PN ปัจจุบันซ่อนช่องคำขอทั้งหมด ให้สลับเป็น "ทั้งหมด" อัตโนมัติ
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
      // โหลดข้อมูลล่าสุดจากเซิร์ฟเวอร์เพื่อให้คำขอใหม่จากมือถือแสดงทันที
      if (state.currentUnitId && state.currentMonth) {
        try {
          await refreshAllCurrentUnitViews();
        } catch (e) { /* ignore */ }
      }
      const firstSimCell = document.querySelector('#roster-tbody td.r-cell.sim-pending-cell');
      if (firstSimCell) {
        firstSimCell.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      }
    }
  };
  document.getElementById('btn-toggle-simulate-pending')?.addEventListener('click', () => {
    setSimulatePendingMode(!state.simulatePendingMode);
  });
  document.getElementById('btn-sim-close-banner')?.addEventListener('click', () => {
    setSimulatePendingMode(false);
  });
  const simApproveModal = document.getElementById('modal-sim-approve-confirm');
  const closeSimApproveModal = () => {
    if (simApproveModal) simApproveModal.style.display = 'none';
  };
  document.getElementById('btn-close-sim-approve-modal')?.addEventListener('click', closeSimApproveModal);
  document.getElementById('btn-cancel-sim-approve-modal')?.addEventListener('click', closeSimApproveModal);
  simApproveModal?.addEventListener('click', (e) => {
    if (e.target === simApproveModal) closeSimApproveModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && simApproveModal && simApproveModal.style.display !== 'none') {
      closeSimApproveModal();
    }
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
          <div class="publish-kpi-val" style="color:#047857;">${inQ} รายการ</div>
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
    const td = e.target.closest('.r-cell');
    if (!td) return;

    toggleRowGreenHighlight(td.dataset.staff, 'CELL', td.dataset.date);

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
        // คงไฮไลต์แถวสีเขียวที่ช่องที่ดับเบิลคลิก (ป้องกัน click 2 ครั้งก่อนหน้าสลับปิดไฮไลต์)
        state.rowHighlight = { staffId, filter: filterType, dateStr: '' };
        applyRowGreenHighlight();
        openSumDetailPopover(staffId, filterType, sumTd, e.clientX, e.clientY);
      }
      return;
    }
    const td = e.target.closest('.r-cell');
    if (!td) return;
    clearEmptyBrushHintTimer();
    openCellContextMenu(td, e.clientX, e.clientY);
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
    if (!cellCtxState.staffId) return;
    if (!e.target.closest('#cell-context-menu')) {
      closeCellContextMenu();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && cellCtxState.staffId) {
      closeCellContextMenu();
    }
  });

  document.querySelector('.matrix-scroll-wrap')?.addEventListener('scroll', closeCellContextMenu, { passive: true });
  window.addEventListener('scroll', closeCellContextMenu, { passive: true });
  window.addEventListener('resize', closeCellContextMenu, { passive: true });

  window.RosterPopoversModule?.bindMatrixHoverTooltips();

  const publishModalState = {
    preview: null,
    selectedEligibleIds: new Set(),
    isSubmitting: false
  };

  function closePublishRosterModal() {
    const modal = document.getElementById('modal-publish-roster');
    if (modal) modal.style.display = 'none';
    publishModalState.isSubmitting = false;
  }

  function renderPublishModalBody(preview) {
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

    if (autoLabel) {
      autoLabel.textContent = `อนุมัติและลงตารางอัตโนมัติสำหรับคำขอค้างที่ผ่านเกณฑ์ (${preview.eligibleCount} รายการ)`;
    }
    if (autoCheck) {
      autoCheck.disabled = preview.eligibleCount === 0;
      if (preview.eligibleCount === 0) autoCheck.checked = false;
    }

    const deselectedCount = Math.max(0, preview.eligibleCount - activeSelectedCount);
    const remainingForAction = (preview.blockedCount || 0) + deselectedCount;
    if (unappBox) {
      unappBox.style.display = remainingForAction > 0 ? 'flex' : 'none';
    }
    if (unappTitle) {
      unappTitle.textContent = `การจัดการคำขอที่เหลือ (${remainingForAction} รายการ — ขัดตาราง / เกินโควตา / ไม่ได้เลือก):`;
    }
    if (rejectInput && !rejectInput.value.trim()) {
      const ssotReason = preview.defaultRejectReason || window.SmartNurseUI?.getRuntimePolicy?.()?.systemNotes?.publishAutoRejectReason || '';
      rejectInput.value = ssotReason;
    }

    const syncRejectReasonVisibility = () => {
      const actionVal = document.querySelector('input[name="pub-unapproved-action"]:checked')?.value || 'REJECT_WITH_REASON';
      const wrap = document.getElementById('publish-reject-reason-wrap');
      if (wrap) wrap.style.display = actionVal === 'REJECT_WITH_REASON' ? 'block' : 'none';
    };
    syncRejectReasonVisibility();

    const formatDateSpan = (item) => {
      const s = window.SmartNurseUI?.formatDMY ? window.SmartNurseUI.formatDMY(item.requester_date) : item.requester_date;
      if (!item.requester_end_date || item.requester_end_date === item.requester_date) return s;
      const e = window.SmartNurseUI?.formatDMY ? window.SmartNurseUI.formatDMY(item.requester_end_date) : item.requester_end_date;
      return `${s} – ${e}`;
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
            <td style="text-align:center;">
              <input type="checkbox" class="pub-eligible-item-check" data-swap-id="${esc(item.swap_id)}" ${checked ? 'checked' : ''} ${autoCheck?.checked ? '' : 'disabled'} />
            </td>
            <td>
              <strong>${esc(item.requester_name)}</strong>
              ${item.requester_staff_type ? `<small style="color:#64748b;"> (${esc(item.requester_staff_type)})</small>` : ''}
            </td>
            <td>${esc(formatDateSpan(item))}</td>
            <td style="text-align:center;"><strong>${typeLabel(item)}</strong></td>
            <td>
              <span class="publish-badge is-ok">พร้อมอนุมัติ</span>
              <div style="font-size:11.5px; color:#475569; margin-top:2px;">${esc(item.note_th || '')}</div>
            </td>
          </tr>
        `;
      }).join('');

      const blockedRows = (preview.blockedItems || []).map(item => `
        <tr class="is-blocked">
          <td style="text-align:center; color:#94a3b8;">—</td>
          <td>
            <strong>${esc(item.requester_name)}</strong>
            ${item.requester_staff_type ? `<small style="color:#64748b;"> (${esc(item.requester_staff_type)})</small>` : ''}
          </td>
          <td>${esc(formatDateSpan(item))}</td>
          <td style="text-align:center;"><strong>${typeLabel(item)}</strong></td>
          <td>
            ${badgeForBlocked(item)}
            <div style="font-size:11.5px; color:#78350f; margin-top:2px;">${esc(item.reason_th || '')}</div>
          </td>
        </tr>
      `).join('');

      tbody.innerHTML = eligibleRows + blockedRows;
    }

    const selectAllEl = document.getElementById('pub-select-all-eligible');
    if (selectAllEl) {
      selectAllEl.checked = preview.eligibleCount > 0 && activeSelectedCount === preview.eligibleCount;
      selectAllEl.disabled = preview.eligibleCount === 0 || !autoCheck?.checked;
    }
  }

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

      renderPublishModalBody(preview);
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
    if (e.key === 'Escape' && modal && modal.style.display !== 'none') {
      closePublishRosterModal();
    }
  });

  document.getElementById('pub-auto-approve-check')?.addEventListener('change', () => {
    if (publishModalState.preview) renderPublishModalBody(publishModalState.preview);
  });
  document.getElementById('pub-select-all-eligible')?.addEventListener('change', (e) => {
    const preview = publishModalState.preview;
    if (!preview) return;
    if (e.target.checked) {
      publishModalState.selectedEligibleIds = new Set((preview.eligibleItems || []).map(i => i.swap_id));
    } else {
      publishModalState.selectedEligibleIds.clear();
    }
    renderPublishModalBody(preview);
  });
  document.getElementById('publish-preview-tbody')?.addEventListener('change', (e) => {
    const cb = e.target.closest('.pub-eligible-item-check');
    if (!cb || !publishModalState.preview) return;
    const sid = cb.dataset.swapId;
    if (cb.checked) publishModalState.selectedEligibleIds.add(sid);
    else publishModalState.selectedEligibleIds.delete(sid);
    renderPublishModalBody(publishModalState.preview);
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
    document.addEventListener('click', (e) => {
      if (!exportWrap.contains(e.target)) closeExportMenu();
    });
  }
  if (safetyMenuBtn && safetyWrap) {
    safetyMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !safetyWrap.classList.contains('open');
      if (willOpen) closeExportMenu();
      safetyWrap.classList.toggle('open', willOpen);
      safetyMenuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
    document.addEventListener('click', (e) => {
      if (!safetyWrap.contains(e.target)) closeSafetyMenu();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeExportMenu();
      closeSafetyMenu();
    }
  });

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

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(`📄 ดาวน์โหลดไฟล์ ${fileName} เรียบร้อยแล้ว`, 'success');
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  }

  document.getElementById('btn-export-csv').addEventListener('click', () => {
    closeExportMenu();
    exportMonthlyCsv();
  });
  document.getElementById('btn-export-docx')?.addEventListener('click', () => {
    closeExportMenu();
    downloadPayrollDocxReport({ scope: 'unit' });
  });
  document.getElementById('btn-print-roster').addEventListener('click', () => {
    closeExportMenu();
    window.print();
  });

  document.getElementById('input-daily-date').addEventListener('change', (e) => {
    state.dailyBoardDate = e.target.value;
    loadDailyDutyBoard();
  });
  document.getElementById('btn-daily-today').addEventListener('click', () => {
    state.dailyBoardDate = state.todayDate;
    document.getElementById('input-daily-date').value = state.todayDate;
    loadDailyDutyBoard();
  });

  window.SwapQueueUiModule?.bindEvents();
  window.StaffAccountsUiModule?.bindEvents();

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
    const s = document.getElementById('cell-start-time');
    const e = document.getElementById('cell-end-time');
    if (s) s.value = '';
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
  setTimeout(() => pwdEl?.focus(), 40);
}

async function openAssignUnitStaffModal() {
  return window.StaffAccountsUiModule?.openAssignUnitStaffModal();
}

async function openMyProfileModal() {
  return window.StaffAccountsUiModule?.openMyProfileModal();
}

async function saveHorizonPolicySettings() {
  return window.StaffAccountsUiModule?.saveHorizonPolicySettings();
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

  document.getElementById('btn-auth-logout')?.addEventListener('click', async () => {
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
    saveHorizonPolicy: saveHorizonPolicySettings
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
  bindAuthGateEvents();
  initAuthGate().catch(err => {
    console.error('Auth init error:', err);
    showToast(`ไม่สามารถโหลดสถานะการเข้าสู่ระบบได้: ${err.message}`, 'error');
  });
});
