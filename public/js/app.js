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
  matrixRoleView: ['ALL', 'RN', 'PN'].includes(localStorage.getItem('snr_matrix_role_view'))
    ? localStorage.getItem('snr_matrix_role_view')
    : 'ALL',
  maxAllowedMonth: '',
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

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.authToken && !headers.Authorization) {
    headers.Authorization = `Bearer ${state.authToken}`;
  }
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    if (res.status === 401 && data.code === 'AUTH_REQUIRED' && !url.startsWith('/api/auth/')) {
      handleSessionExpired();
    }
    const err = new Error(data.message || `HTTP ${res.status}`);
    err.code = data.code;
    err.payload = data;
    throw err;
  }
  return data;
}

function buildAdvanceLimitToastMessage(attemptedMonth) {
  const openTime = state.bookingOpenTime || '08:00';
  if (state.isWaitingFor0800OnDay1 && state.nextUnlockMonth && attemptedMonth === state.nextUnlockMonth) {
    return `⏰ ระบบยังไม่เปิดให้จองตารางเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)}: เริ่มเปิดให้จองตั้งแต่วันนี้ (${formatDMY(state.todayDate)}) เวลา ${openTime} น. เป็นต้นไป (ขณะนี้จองได้สูงสุดถึงเดือน ${formatMonthMMYYYY(state.maxAllowedMonth)})`;
  }
  const nextHint = state.nextUnlockMonth && state.nextUnlockDate
    ? ` — รอบเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} เริ่มเปิดวันที่ ${formatDMY(state.nextUnlockDate)} เวลา ${openTime} น. เป็นต้นไป`
    : '';
  return `⛔ ห้ามจองหรือจัดตารางเวรล่วงหน้าเกิน 2 เดือน (ขณะนี้สูงสุดถึงเดือน ${formatMonthMMYYYY(state.maxAllowedMonth)}${nextHint})`;
}

async function refreshHorizonAt0800IfNeeded() {
  if (!state.isWaitingFor0800OnDay1 || state._autoUnlockRefreshing) return;
  const thaiNow = new Date(Date.now() + 7 * 3600 * 1000);
  const thaiHour = thaiNow.getUTCHours();
  const openHourNum = Number(String(state.bookingOpenTime || '08:00').split(':')[0]) || 8;
  if (thaiHour < openHourNum) return;

  state._autoUnlockRefreshing = true;
  try {
    const boot = await api('/api/bootstrap');
    syncRuntimePolicy(boot);
    const prevMax = state.maxAllowedMonth;
    state.maxAllowedMonth = boot.maxAllowedMonth || state.maxAllowedMonth;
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
  if (!state.maxAllowedMonth) return;
  const monthInput = document.getElementById('input-month');
  if (monthInput) {
    monthInput.max = state.maxAllowedMonth;
  }
  const pill = document.getElementById('horizon-limit-pill');
  if (pill) {
    const openTime = state.bookingOpenTime || '08:00';
    if (state.isWaitingFor0800OnDay1 && state.nextUnlockMonth) {
      pill.className = 'kpi-pill warn';
      pill.textContent = `รอบเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} เปิดจองวันนี้ ${openTime} น. (ขณะนี้ถึง ${formatMonthMMYYYY(state.maxAllowedMonth)})`;
      pill.title = `วันที่ 1 ก่อนเวลา ${openTime} น. ยังไม่เปิดรอบเดือนใหม่ — เริ่มเปิดให้จองเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} ตั้งแต่เวลา ${openTime} น. เป็นต้นไป`;
    } else {
      pill.className = 'kpi-pill';
      pill.textContent = `จองล่วงหน้าไม่เกิน 2 เดือน (ถึง ${formatMonthMMYYYY(state.maxAllowedMonth)} • เปิดรอบใหม่วันที่ 1 เวลา ${openTime} น.)`;
      pill.title = state.nextUnlockMonth && state.nextUnlockDate
        ? `รอบเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} จะเริ่มเปิดให้จองตั้งแต่วันที่ ${formatDMY(state.nextUnlockDate)} เวลา ${openTime} น. เป็นต้นไป`
        : `ห้ามจองเวรล่วงหน้าเกิน 2 เดือน โดยเริ่มเปิดให้จองตั้งแต่วันที่ 1 เวลา ${openTime} น. เป็นต้นไป`;
    }
  }
  const maxDateIso = getLastDayOfMonthIso(state.maxAllowedMonth);
  for (const id of ['swap-requester-date', 'swap-requester-end-date', 'swap-target-date']) {
    const el = document.getElementById(id);
    if (el && maxDateIso) {
      el.max = maxDateIso;
      if (el._shadcnDatePicker && el._shadcnDatePicker.isOpen) {
        el._shadcnDatePicker.renderDaysGrid();
      }
    }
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
  renderAutoApprovePolicyCard();
  renderMealGroupSelectors();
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

  document.getElementById('hospital-title').textContent = state.hospitalName;
  document.getElementById('print-hospital-title').textContent = state.hospitalName;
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

function syncShiftMasterState(activeShifts, allShifts) {
  const activeList = Array.isArray(activeShifts) ? activeShifts : [];
  const allList = Array.isArray(allShifts) && allShifts.length > 0 ? allShifts : activeList;
  state.shifts = activeList;
  state.allShifts = allList;
  const map = {};
  for (const s of allList) {
    if (!s || !s.shift_code) continue;
    map[s.shift_code] = s;
    BRUSH_DISPLAY_LABELS[s.shift_code] = s.short_label || s.shift_code;
  }
  state.shiftMap = map;
  renderDynamicShiftUi();
}

function renderDynamicShiftUi() {
  const activeList = state.shifts || [];

  // Dynamic #swap-leave-code (ฟอร์มขอหยุด / ลาล่วงหน้า)
  const swapLeaveSel = document.getElementById('swap-leave-code');
  if (swapLeaveSel && activeList.length > 0) {
    const leaveList = activeList.filter(s => s.shift_category === 'OFF' || s.shift_category === 'LEAVE');
    if (leaveList.length > 0) {
      const prevVal = swapLeaveSel.value;
      swapLeaveSel.innerHTML = leaveList.map(s =>
        `<option value="${esc(s.shift_code)}">${esc(s.shift_code)} — ${esc(s.shift_name_th || s.sub_label || s.shift_code)}</option>`
      ).join('');
      if (prevVal && leaveList.some(s => s.shift_code === prevVal)) {
        swapLeaveSel.value = prevVal;
      }
    }
  }

  // 4. Master Table ใน #tab-staff
  renderShiftMasterTable();
}

function renderShiftMasterTable() {
  const tbody = document.getElementById('shift-master-tbody');
  if (!tbody) return;
  const list = state.allShifts || state.shifts || [];
  const canAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(String(state.currentUser?.rbac_role || '').toUpperCase());
  const addBtn = document.getElementById('btn-open-add-shift-master');
  if (addBtn) addBtn.style.display = canAdmin ? '' : 'none';

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center" style="padding:18px; color:#94a3b8;">ยังไม่มีข้อมูลรหัสเวร/การลาใน Master</td></tr>`;
    return;
  }

  const catLabels = {
    WORK: { text: 'เวรปฏิบัติงาน (WORK)', cls: 'cat-work' },
    OFF: { text: 'วันหยุด (OFF)', cls: 'cat-off' },
    LEAVE: { text: 'วันลา (LEAVE)', cls: 'cat-leave' }
  };

  tbody.innerHTML = list.map(s => {
    const cat = catLabels[s.shift_category] || { text: s.shift_category, cls: 'cat-off' };
    const isLocked = Boolean(s.is_system_locked);
    const isActive = s.is_active !== false;
    const timeStr = (s.shift_category === 'WORK' && s.start_time && s.end_time)
      ? `${s.start_time}–${s.end_time} (${Number(s.hours_count || 12)} ชม.)`
      : '-';
    const subPreview = s.sub_label ? ` <small style="color:#64748b;">(${esc(s.sub_label)})</small>` : '';
    const statusHtml = canAdmin
      ? `<button type="button" class="user-status-toggle ${isActive ? 'is-active' : 'is-inactive'}" ${isLocked ? 'disabled title="รหัสแกนหลักของระบบ (D, N, OFF) ถูกล็อกให้เปิดใช้งานเสมอ"' : `onclick="window.toggleShiftMasterStatus('${esc(s.shift_code)}', ${isActive ? 'false' : 'true'})" title="${isActive ? 'คลิกเพื่อปิดใช้งาน (Inactive)' : 'คลิกเพื่อเปิดใช้งาน (Active)'}"`}><span class="status-dot"></span>${isActive ? 'Active' : 'Inactive'}</button>`
      : `<span class="user-status-toggle ${isActive ? 'is-active' : 'is-inactive'}" style="cursor:default;"><span class="status-dot"></span>${isActive ? 'Active' : 'Inactive'}</span>`;

    const actionsHtml = canAdmin
      ? `<div style="display:inline-flex; gap:6px; align-items:center; justify-content:center;">
          <button type="button" class="btn btn-xs btn-float-blue" onclick="window.openEditShiftMaster('${esc(s.shift_code)}')">แก้ไข</button>
          ${!isLocked ? `<button type="button" class="btn btn-xs q-step-minus" onclick="window.deleteShiftMaster('${esc(s.shift_code)}')">ลบ</button>` : ''}
        </div>`
      : '<span style="color:#94a3b8; font-size:11.5px;">อ่านอย่างเดียว</span>';

    return `
      <tr style="${!isActive ? 'opacity:0.65; background:#f8fafc;' : ''}">
        <td class="text-center" style="font-weight:700; color:#475569;">${esc(s.sort_order ?? 10)}</td>
        <td>
          <span class="shift-master-code-pill" style="background:${esc(s.badge_color || '#0d9488')};">${esc(s.shift_code)}</span>
          ${isLocked ? '<span class="shift-lock-tag" title="รหัสแกนหลักที่ผูกกับกฎความปลอดภัย NXD">ล็อกระบบ</span>' : ''}
        </td>
        <td><strong>${esc(s.shift_name_th || s.shift_code)}</strong></td>
        <td>${esc(s.short_label || s.shift_code)}${subPreview}</td>
        <td><span class="shift-cat-badge ${cat.cls}">${esc(cat.text)}</span></td>
        <td class="text-center" style="font-size:12px; color:#334155;">${esc(timeStr)}</td>
        <td class="text-center">${statusHtml}</td>
        <td class="text-center">${actionsHtml}</td>
      </tr>
    `;
  }).join('');
}

function setShiftMasterStatusToggle(isActive, { disabled = false, title = '' } = {}) {
  const hiddenEl = document.getElementById('sm-is-active');
  const btnEl = document.getElementById('btn-sm-status-toggle');
  const activeBool = Boolean(isActive);
  if (hiddenEl) hiddenEl.value = activeBool ? 'true' : 'false';
  if (btnEl) {
    btnEl.classList.toggle('is-active', activeBool);
    btnEl.classList.toggle('is-inactive', !activeBool);
    btnEl.disabled = Boolean(disabled);
    btnEl.setAttribute('aria-pressed', activeBool ? 'true' : 'false');
    btnEl.innerHTML = `<span class="status-dot"></span>${activeBool ? 'Active' : 'Inactive'}`;
    btnEl.title = title || (activeBool
      ? 'สถานะ Active (คลิกเพื่อเปลี่ยนเป็น Inactive)'
      : 'สถานะ Inactive (คลิกเพื่อเปิดใช้งาน Active)');
  }
}

function syncShiftMasterCategoryFields() {
  const catEl = document.getElementById('sm-category');
  const workWrap = document.getElementById('sm-work-fields');
  if (!catEl || !workWrap) return;
  const isWork = catEl.value === 'WORK';
  workWrap.style.display = isWork ? '' : 'none';
  ['sm-start-time', 'sm-end-time', 'sm-hours', 'sm-overnight'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = !isWork;
  });
}

function openShiftMasterModal(shiftObj = null) {
  const isEdit = Boolean(shiftObj);
  const isLocked = Boolean(shiftObj?.is_system_locked);
  const titleEl = document.getElementById('modal-shift-master-title');
  const submitBtn = document.getElementById('btn-sm-submit');
  if (titleEl) {
    titleEl.textContent = isEdit
      ? `แก้ไขรหัส Master: ${shiftObj.shift_code}`
      : 'เพิ่มรหัสเวร / ประเภทการลาใหม่ (Master)';
  }
  if (submitBtn) {
    submitBtn.textContent = isEdit ? 'อัปเดตข้อมูล Master' : 'บันทึกข้อมูล Master';
  }

  document.getElementById('sm-orig-code').value = shiftObj?.shift_code || '';
  const codeEl = document.getElementById('sm-code');
  codeEl.value = shiftObj?.shift_code || '';
  codeEl.disabled = isEdit;

  const catEl = document.getElementById('sm-category');
  catEl.value = shiftObj?.shift_category || 'LEAVE';
  catEl.disabled = isLocked;

  document.getElementById('sm-name').value = shiftObj?.shift_name_th || '';
  document.getElementById('sm-short-label').value = shiftObj?.short_label || '';
  document.getElementById('sm-sub-label').value = shiftObj?.sub_label || '';

  const colorVal = shiftObj?.badge_color || '#0d9488';
  document.getElementById('sm-color').value = /^#[0-9a-fA-F]{6}$/.test(colorVal) ? colorVal : '#0d9488';
  const hexLbl = document.getElementById('sm-color-hex');
  if (hexLbl) hexLbl.textContent = document.getElementById('sm-color').value;

  const nextSort = isEdit
    ? Number(shiftObj.sort_order ?? 10)
    : (Math.max(0, ...(state.allShifts || []).map(x => Number(x.sort_order || 0))) + 1);
  document.getElementById('sm-sort-order').value = nextSort;

  document.getElementById('sm-start-time').value = shiftObj?.start_time || '07:00';
  document.getElementById('sm-end-time').value = shiftObj?.end_time || '19:00';
  document.getElementById('sm-hours').value = Number(shiftObj?.hours_count) > 0 ? Number(shiftObj.hours_count) : 12;
  document.getElementById('sm-overnight').checked = Boolean(shiftObj?.is_overnight);

  setShiftMasterStatusToggle(shiftObj ? shiftObj.is_active !== false : true, {
    disabled: isLocked,
    title: isLocked ? 'รหัสแกนหลักของระบบ (D, N, OFF) ถูกล็อกให้เปิดใช้งานเสมอ' : ''
  });
  syncShiftMasterCategoryFields();

  document.getElementById('modal-shift-master').style.display = 'flex';
}

window.openEditShiftMaster = function (shiftCode) {
  const item = (state.allShifts || state.shifts || []).find(s => s.shift_code === shiftCode);
  if (!item) return;
  openShiftMasterModal(item);
};

window.toggleShiftMasterStatus = async function (shiftCode, nextActive) {
  try {
    const res = await api(`/api/shifts/${encodeURIComponent(shiftCode)}/status`, {
      method: 'POST',
      body: JSON.stringify({ is_active: Boolean(nextActive) })
    });
    syncShiftMasterState(res.shifts || state.shifts, res.allShifts || state.allShifts);
    showToast(`เปลี่ยนสถานะรหัส ${shiftCode} เป็น ${nextActive ? 'Active' : 'Inactive'} เรียบร้อยแล้ว`, 'success');
    if (state.currentUnitId) await refreshAllCurrentUnitViews();
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

window.deleteShiftMaster = async function (shiftCode) {
  if (!confirm(`ต้องการลบรหัส "${shiftCode}" ออกจากฐานข้อมูล Master ใช่หรือไม่?\n(หากรหัสนี้เคยถูกใช้ในตารางเวรแล้ว ระบบจะป้องกันไม่ให้ลบ และแนะนำให้เปลี่ยนเป็น Inactive แทน)`)) return;
  try {
    const res = await api(`/api/shifts/${encodeURIComponent(shiftCode)}`, { method: 'DELETE' });
    syncShiftMasterState(res.shifts || state.shifts, res.allShifts || state.allShifts);
    showToast(`ลบรหัส ${shiftCode} ออกจาก Master เรียบร้อยแล้ว`, 'warning');
    if (state.currentUnitId) await refreshAllCurrentUnitViews();
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

// ==================== UNIT / WARD MASTER (SSOT) ====================
function syncUnitsMasterState(activeUnits, allUnits) {
  const uScope = state.currentUser?.rbac_role === 'HEAD_NURSE' ? (state.currentUser?.abac_unit_scope || []) : [];
  if (Array.isArray(activeUnits)) {
    state.units = uScope.length > 0 ? activeUnits.filter(u => uScope.includes(u.unit_id)) : activeUnits;
  }
  if (Array.isArray(allUnits)) {
    state.allUnits = uScope.length > 0 ? allUnits.filter(u => uScope.includes(u.unit_id)) : allUnits;
  } else if (Array.isArray(activeUnits)) {
    state.allUnits = [...state.units];
  }
  if (!state.units.some(u => u.unit_id === state.currentUnitId)) {
    state.currentUnitId = state.units[0]?.unit_id || '';
  }
  renderUnitSelectors();
  renderUnitMasterTable();
}

window.toggleUnitMasterSort = function (key) {
  if (!key) return;
  const cur = state.unitMasterSort || { key: 'unit_code', dir: 'asc' };
  if (cur.key === key) {
    state.unitMasterSort = { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' };
  } else {
    state.unitMasterSort = { key, dir: 'asc' };
  }
  renderUnitMasterTable();
};

function renderUnitMasterTable() {
  const tbody = document.getElementById('unit-master-tbody');
  if (!tbody) return;
  const rawList = (state.allUnits && state.allUnits.length > 0) ? state.allUnits : (state.units || []);
  const sortCfg = state.unitMasterSort || { key: 'unit_code', dir: 'asc' };
  document.querySelectorAll('#unit-master-table thead th.th-sortable[data-sort-key]').forEach(th => {
    const k = th.dataset.sortKey;
    th.setAttribute('aria-sort', k === sortCfg.key ? (sortCfg.dir === 'asc' ? 'ascending' : 'descending') : 'none');
  });

  const mult = sortCfg.dir === 'desc' ? -1 : 1;
  const list = [...rawList].sort((a, b) => {
    let cmp = 0;
    if (sortCfg.key === 'bed_or_room_count') {
      cmp = Number(a.bed_or_room_count ?? 0) - Number(b.bed_or_room_count ?? 0);
    } else if (sortCfg.key === 'staff_count') {
      cmp = Number(state.unitStaffCounts?.[a.unit_id] ?? 0) - Number(state.unitStaffCounts?.[b.unit_id] ?? 0);
    } else if (sortCfg.key === 'is_active') {
      cmp = (a.is_active !== false ? 0 : 1) - (b.is_active !== false ? 0 : 1);
    } else if (sortCfg.key === 'unit_name') {
      cmp = String(a.unit_name || '').localeCompare(String(b.unit_name || ''), 'th', { numeric: true, sensitivity: 'base' });
    } else if (sortCfg.key === 'unit_type') {
      cmp = String(a.unit_type || '').localeCompare(String(b.unit_type || ''), 'en', { numeric: true, sensitivity: 'base' });
    } else {
      cmp = String(a.unit_code || a.unit_id || '').localeCompare(String(b.unit_code || b.unit_id || ''), 'th', { numeric: true, sensitivity: 'base' });
    }
    if (cmp !== 0) return cmp * mult;
    return String(a.unit_code || a.unit_id || '').localeCompare(String(b.unit_code || b.unit_id || ''), 'th', { numeric: true, sensitivity: 'base' });
  });

  const canAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(String(state.currentUser?.rbac_role || '').toUpperCase());
  const addBtn = document.getElementById('btn-open-add-unit-master');
  if (addBtn) addBtn.style.display = canAdmin ? '' : 'none';

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center" style="padding:18px; color:#94a3b8;">ยังไม่มีข้อมูลหอผู้ป่วย / แผนกใน Master — กด "+ เพิ่มหอผู้ป่วย / แผนก" เพื่อเริ่มต้น</td></tr>`;
    return;
  }

  const typeMeta = {
    WARD: { label: 'IPD Ward', cls: 'type-ward' },
    ICU: { label: 'ICU', cls: 'type-icu' },
    ER: { label: 'ER', cls: 'type-er' },
    OPD: { label: 'OPD', cls: 'type-opd' }
  };

  tbody.innerHTML = list.map(u => {
    const t = typeMeta[String(u.unit_type || 'WARD').toUpperCase()] || { label: u.unit_type || 'WARD', cls: 'type-ward' };
    const { pastelClass } = getUnitVisualMeta(u);
    const dotClass = pastelClass.replace('pastel-', 'dot-');
    const isActive = u.is_active !== false;
    const staffCount = state.unitStaffCounts?.[u.unit_id] ?? 0;
    const zonesTxt = Array.isArray(u.zones_list) && u.zones_list.length > 0
      ? u.zones_list.join(' • ')
      : '';
    const rnD = fmtRange(u.min_rn_day, u.max_rn_day);
    const pnD = fmtRange(u.min_pn_day, u.max_pn_day);
    const rnN = fmtRange(u.min_rn_night, u.max_rn_night);
    const pnN = fmtRange(u.min_pn_night, u.max_pn_night);

    const statusHtml = canAdmin
      ? `<button type="button" class="user-status-toggle ${isActive ? 'is-active' : 'is-inactive'}" onclick="window.toggleUnitMasterStatus('${esc(u.unit_id)}', ${isActive ? 'false' : 'true'})" title="${isActive ? 'คลิกเพื่อปิดใช้งาน (Inactive)' : 'คลิกเพื่อเปิดใช้งาน (Active)'}"><span class="status-dot"></span>${isActive ? 'Active' : 'Inactive'}</button>`
      : `<span class="user-status-toggle ${isActive ? 'is-active' : 'is-inactive'}" style="cursor:default;"><span class="status-dot"></span>${isActive ? 'Active' : 'Inactive'}</span>`;

    const actionsHtml = canAdmin
      ? `<div style="display:inline-flex; gap:6px; align-items:center; justify-content:center;">
          <button type="button" class="btn btn-xs btn-float-blue" onclick="window.openEditUnitMaster('${esc(u.unit_id)}')">แก้ไข</button>
          <button type="button" class="btn btn-xs q-step-minus" onclick="window.deleteUnitMaster('${esc(u.unit_id)}')">ลบ</button>
        </div>`
      : '<span style="color:#94a3b8; font-size:11.5px;">อ่านอย่างเดียว</span>';

    return `
      <tr style="${!isActive ? 'opacity:0.65; background:#f8fafc;' : ''}">
        <td>
          <span style="display:inline-flex; align-items:center; gap:7px; font-weight:700; color:#0f172a;">
            <span class="unit-color-dot ${dotClass}" aria-hidden="true"></span>
            ${esc(u.unit_code || u.unit_id)}
          </span>
        </td>
        <td>
          <strong>${esc(u.unit_name)}</strong>
          ${zonesTxt ? `<div class="unit-zones-sub">โซน: ${esc(zonesTxt)}</div>` : ''}
        </td>
        <td class="text-center"><span class="unit-type-badge ${t.cls}">${esc(t.label)}</span></td>
        <td class="text-center" style="font-weight:600; color:#334155;">${esc(u.bed_or_room_count ?? 0)}</td>
        <td class="text-center" style="font-weight:700; color:#0369a1;">${esc(staffCount)} คน</td>
        <td style="font-size:12px; color:#334155;">
          <div>D: <strong style="color:#3730a3;">RN ${esc(rnD)}</strong> • <strong style="color:#047857;">PN ${esc(pnD)}</strong></div>
          <div>N: <strong style="color:#3730a3;">RN ${esc(rnN)}</strong> • <strong style="color:#047857;">PN ${esc(pnN)}</strong></div>
        </td>
        <td class="text-center">${statusHtml}</td>
        <td class="text-center">${actionsHtml}</td>
      </tr>
    `;
  }).join('');
}

function setUnitModalStatusToggle(isActive) {
  const hiddenEl = document.getElementById('unit-is-active');
  const btnEl = document.getElementById('btn-unit-status-toggle');
  const activeBool = Boolean(isActive);
  if (hiddenEl) hiddenEl.value = activeBool ? 'true' : 'false';
  if (btnEl) {
    btnEl.classList.toggle('is-active', activeBool);
    btnEl.classList.toggle('is-inactive', !activeBool);
    btnEl.setAttribute('aria-pressed', activeBool ? 'true' : 'false');
    btnEl.innerHTML = `<span class="status-dot"></span>${activeBool ? 'Active' : 'Inactive'}`;
    btnEl.title = activeBool
      ? 'สถานะ Active (คลิกเพื่อเปลี่ยนเป็น Inactive)'
      : 'สถานะ Inactive (คลิกเพื่อเปิดใช้งาน Active)';
  }
}

function openUnitMasterModal(unitObj = null) {
  const isEdit = Boolean(unitObj);
  const titleEl = document.getElementById('modal-unit-title');
  const submitBtn = document.getElementById('btn-unit-modal-submit');
  if (titleEl) {
    titleEl.textContent = isEdit
      ? `แก้ไขหอผู้ป่วย / แผนก (${unitObj.unit_code || unitObj.unit_id})`
      : 'เพิ่มหอผู้ป่วย / แผนกใหม่';
  }
  if (submitBtn) {
    submitBtn.textContent = isEdit ? 'อัปเดตข้อมูลแผนก' : 'สร้างแผนก';
  }

  document.getElementById('unit-orig-id').value = unitObj?.unit_id || '';
  const codeEl = document.getElementById('new-unit-code');
  codeEl.value = unitObj?.unit_code || unitObj?.unit_id || '';
  codeEl.disabled = false;

  document.getElementById('new-unit-type').value = unitObj?.unit_type || 'WARD';
  document.getElementById('new-unit-name').value = unitObj?.unit_name || '';
  document.getElementById('new-unit-beds').value = Number(unitObj?.bed_or_room_count ?? 20);
  document.getElementById('new-unit-default-off').value = Number(unitObj?.default_off_quota ?? 15);
  document.getElementById('new-unit-zones').value = Array.isArray(unitObj?.zones_list) ? unitObj.zones_list.join(', ') : '';

  document.getElementById('new-min-rn-d').value = Number(unitObj?.min_rn_day ?? 7);
  document.getElementById('new-max-rn-d').value = Number(unitObj?.max_rn_day ?? unitObj?.min_rn_day ?? 8);
  document.getElementById('new-min-pn-d').value = Number(unitObj?.min_pn_day ?? 4);
  const maxPnDEl = document.getElementById('new-max-pn-d');
  if (maxPnDEl) maxPnDEl.value = Number(unitObj?.max_pn_day ?? unitObj?.min_pn_day ?? 4);
  document.getElementById('new-min-rn-n').value = Number(unitObj?.min_rn_night ?? 6);
  const maxRnNEl = document.getElementById('new-max-rn-n');
  if (maxRnNEl) maxRnNEl.value = Number(unitObj?.max_rn_night ?? unitObj?.min_rn_night ?? 6);
  document.getElementById('new-min-pn-n').value = Number(unitObj?.min_pn_night ?? 4);
  const maxPnNEl = document.getElementById('new-max-pn-n');
  if (maxPnNEl) maxPnNEl.value = Number(unitObj?.max_pn_night ?? unitObj?.min_pn_night ?? 4);
  const maxConsecEl = document.getElementById('new-unit-max-consecutive');
  if (maxConsecEl) maxConsecEl.value = Number(unitObj?.max_consecutive_shifts ?? 4);
  const maxConsecOffEl = document.getElementById('new-unit-max-consecutive-off');
  if (maxConsecOffEl) maxConsecOffEl.value = Number(unitObj?.max_consecutive_off_days ?? 9);

  setUnitModalStatusToggle(unitObj ? unitObj.is_active !== false : true);
  document.getElementById('modal-unit').style.display = 'flex';
}

window.openEditUnitMaster = function (unitId) {
  const target = (state.allUnits || state.units || []).find(u => u.unit_id === unitId);
  if (!target) return;
  openUnitMasterModal(target);
};

window.toggleUnitMasterStatus = async function (unitId, nextActive) {
  try {
    const res = await api(`/api/units/${encodeURIComponent(unitId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ is_active: Boolean(nextActive) })
    });
    syncUnitsMasterState(res.units, res.allUnits);
    showToast(`เปลี่ยนสถานะแผนก ${res.data?.unit_name || unitId} เป็น ${nextActive ? 'Active' : 'Inactive'} เรียบร้อยแล้ว`, 'success');
    if (state.currentUnitId) await refreshAllCurrentUnitViews();
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

window.deleteUnitMaster = async function (unitId) {
  const target = (state.allUnits || state.units || []).find(u => u.unit_id === unitId);
  if (!confirm(`ต้องการลบหอผู้ป่วย/แผนก "${target?.unit_name || unitId}" ออกจาก Master ใช่หรือไม่?\n(หากแผนกมีบุคลากรสังกัด ตารางเวร หรือประวัติคำขออยู่ ระบบจะป้องกันไม่ให้ลบ และแนะนำให้เปลี่ยนเป็น Inactive แทน)`)) return;
  try {
    const res = await api(`/api/units/${encodeURIComponent(unitId)}`, { method: 'DELETE' });
    syncUnitsMasterState(res.units, res.allUnits);
    showToast(`ลบแผนก ${target?.unit_name || unitId} ออกจาก Master เรียบร้อยแล้ว`, 'warning');
    if (state.currentUnitId) await refreshAllCurrentUnitViews();
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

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
    toggleLookbackBtn.classList.toggle('is-active', Boolean(state.showLookbackDays));
    toggleLookbackBtn.textContent = state.showLookbackDays ? '✓ รอยต่อ 6 วันก่อน' : '+ รอยต่อ 6 วันก่อน';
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
  const simToggleBtn = document.getElementById('btn-toggle-simulate-pending');
  const simCountBadge = document.getElementById('sim-pending-count-badge');
  if (simCountBadge) simCountBadge.textContent = String(pendingSim.totalPendingRequests || 0);
  if (simToggleBtn) {
    simToggleBtn.classList.toggle('is-active', simActive);
    simToggleBtn.innerHTML = `${simActive ? '✓ ' : ''}จำลองคำขอรออนุมัติ (<span id="sim-pending-count-badge">${pendingSim.totalPendingRequests || 0}</span>)`;
  }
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
    const mShort = isLookback ? `${THAI_MONTHS[dt.getMonth()].slice(0, 3)}.` : '';
    const isDividerEnd = isLookback && iso === lookbackLastIso;
    const thTip = isLookback
      ? ` title="${esc(`รอยต่อเดือนก่อน (${formatDMY(iso)})${hol ? ` • 🇹🇭 ${hol.holiday_name_th}` : ''} — ใช้ตรวจสอบเวรต่อเนื่องข้ามเดือนและรอยต่อกะ D/N`)}"`
      : (hol
        ? ` title="${esc(`🇹🇭 ${hol.holiday_name_th} (${formatDMY(iso)}) — ผู้ขึ้นเวร D/N ในวันนี้ได้รับเรตค่าเวรพิเศษ/OT อัตโนมัติ (คงโควตากะปกติ)`)}"`
        : '');
    return `<th class="day-th ${isLookback ? 'lookback-th' : ''} ${isDividerEnd ? 'lookback-divider-end' : ''} ${isWeekend ? 'weekend' : ''} ${hol ? 'thai-holiday' : ''} ${isToday ? 'today' : ''}" data-th-date="${esc(iso)}"${thTip}>
      ${isLookback ? `<div style="font-size:8.5px; font-weight:700; color:#64748b; line-height:1;">${esc(mShort)}</div>` : ''}
      <div>${dayNum}</div>
      <div style="font-size:10px; font-weight:500;">${THAI_DOW_SHORT[dow]}</div>
      ${hol ? `<span class="hol-dot-badge" title="${esc(hol.holiday_name_th)}">🇹🇭</span>` : ''}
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

  const resultSubColsHtml = `
      <th class="sum-col sum-subcol-th" title="จำนวนเวร D (07:00-19:00)">D</th>
      <th class="sum-col sum-subcol-th" title="จำนวนเวร N (19:00-07:00)">N</th>
      <th class="sum-col sum-subcol-th" title="จำนวนเวรล่วงเวลา OT">OT</th>
      <th class="sum-col sum-subcol-th" style="min-width:48px;" title="วันหยุดใช้ไป / โควตาการหยุด (คลิกตัวเลขเพื่อไฮไลต์วันหยุด)">หยุด/โควตา</th>
      <th class="sum-col sum-subcol-th" style="min-width:36px;" title="ชั่วโมงทำงานรวม (กะละ 12 ชม.)">ชม.</th>
  `;

  thead.innerHTML = showRn
    ? `
      <tr class="group-divider-row rn-group">
        <td colspan="${dateSpanCols}"><div style="display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%;"><span>กลุ่มพยาบาลวิชาชีพ (<span style="color:#3730a3;">RN — Registered Nurse</span>) • จำนวน ${rnStaff.length} คน</span><button type="button" class="roster-rules-trigger-btn no-print" data-open-roster-rules="1" title="ดูกฎรูปแบบการลงกะ (คลิกเปิดและลากย้ายหน้าต่างได้)" aria-label="ดูกฎรูปแบบการลงกะ">${ICONS.clipboardImg(16)}</button></div></td>
        <th colspan="5" class="sum-col sum-group-th" title="สรุปผลจำนวนเวร วันหยุด และชั่วโมงทำงานประจำเดือน">Result</th>
      </tr>
      <tr>
        <th class="sticky-col-staff">รายชื่อพยาบาลวิชาชีพ (RN)</th>
        ${dayHeaders}
        ${resultSubColsHtml}
      </tr>
    `
    : `
      <tr class="group-divider-row pn-group">
        <td colspan="${dateSpanCols}"><div style="display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%;"><span>กลุ่มผู้ช่วยพยาบาล (<span style="color:#047857;">PN — Practical Nurse</span>) • จำนวน ${pnStaff.length} คน</span><button type="button" class="roster-rules-trigger-btn no-print" data-open-roster-rules="1" title="ดูกฎรูปแบบการลงกะ (คลิกเปิดและลากย้ายหน้าต่างได้)" aria-label="ดูกฎรูปแบบการลงกะ">${ICONS.clipboardImg(16)}</button></div></td>
        <th colspan="5" class="sum-col sum-group-th" title="สรุปผลจำนวนเวร วันหยุด และชั่วโมงทำงานประจำเดือน">Result</th>
      </tr>
      <tr class="pn-date-header-row">
        <th class="sticky-col-staff pn-subhead-staff">รายชื่อผู้ช่วยพยาบาล (PN)</th>
        ${dayHeaders}
        ${resultSubColsHtml}
      </tr>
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
      const tooltipParts = [`${st.full_name} (${st.staff_type}) • ${formatDMY(iso)}${isLookback ? ' (รอยต่อเดือนก่อน)' : ''}`];
      if (hol) tooltipParts.push(`🇹🇭 วันหยุด: ${hol.holiday_name_th}`);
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
      const isAutoFilledCell = Boolean(!isLookback && !simDisplayCode && cell && isAutoFillNote(rawNoteText));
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

      if (isAdhocCell) {
        const activityLabel = rawZoneText && !isInChargeDefaultZone ? rawZoneText : chipLabelText;
        if (activityLabel) tooltipParts.push(`📌 กิจกรรม (Ad-Hoc): ${activityLabel}`);
        if (hasCustomWindow) {
          tooltipParts.push(`🕒 ช่วงเวลา (Ad-Hoc): ${cell.custom_start_time}–${cell.custom_end_time} น. (${customWindowHrs} ชม. • ฐานกะ ${code})`);
        } else if (code) {
          const shiftDesc = shiftDef
            ? `${shiftDef.shift_name_th || code}${(shiftDef.start_time && shiftDef.end_time) ? ` (${shiftDef.start_time}-${shiftDef.end_time})` : ''}`
            : `${code}${code === 'D' ? ' (07:00-19:00)' : (code === 'N' ? ' (19:00-07:00)' : '')}`;
          tooltipParts.push(`ฐานกะ (Ad-Hoc): ${code} — ${shiftDesc}`);
        }
      } else if (code) {
        const shiftDesc = shiftDef
          ? `${shiftDef.shift_name_th || code}${(shiftDef.start_time && shiftDef.end_time) ? ` (${shiftDef.start_time}-${shiftDef.end_time})` : ''}`
          : `${code}${code === 'D' ? ' (07:00-19:00)' : (code === 'N' ? ' (19:00-07:00)' : '')}`;
        tooltipParts.push(`เวร: ${code} — ${shiftDesc}`);
      }
      if (simCell) {
        const simStatusText = simCell.queue_status === 'WAITLIST'
          ? `คิวสำรอง/เกินโควตา (${simCell.queue_label})`
          : `อยู่ในโควตา (${simCell.queue_label})`;
        tooltipParts.push(`[จำลองคำขอรออนุมัติ] ขอลง "${simCell.shift_code}" • ${simStatusText}${simCell.reason ? ` • เหตุผล: ${simCell.reason}` : ''}`);
      }
      if (extCell) tooltipParts.push(`📌 ติดเวร "${extCell.shift_code}" ที่แผนก ${extCell.unit_name} (ห้ามลงซ้อนข้ามแผนก)`);
      if (!isLookback && hol && (code === 'D' || code === 'N')) tooltipParts.push('คิดค่าเวรเรตวันหยุดพิเศษ/OT อัตโนมัติ');
      if (isInCharge) tooltipParts.push(`${DUTY_ROLE_LABELS.IN_CHARGE} (RN)`);
      if (!isAdhocCell && rawZoneText) tooltipParts.push(`กิจกรรม/โซน: ${rawZoneText}`);
      if (isOt) tooltipParts.push('เวรล่วงเวลา (OT)');
      if (isAutoFilledCell) {
        const cleanAutoReason = stripAutoFillPrefix(rawNoteText) || 'เติมกะให้ครบเกณฑ์ชั่วโมงและสมดุล D:N';
        tooltipParts.push(`✦ จัดเติมอัตโนมัติโดยระบบ: ${cleanAutoReason}`);
      } else if (rawNoteText) {
        tooltipParts.push(`${isAdhocCell ? 'ตัวย่อ/รายละเอียด' : 'ตัวย่อ/หมายเหตุ'}: ${rawNoteText}`);
      }
      warns.forEach(w => tooltipParts.push(`⚠️ ${formatDisplayTextDates(w.message)}`));

      const isCustomCode = Boolean(cellCustomColor) || (displayCode && !BUILTIN_SHIFT_CHIP_CODES.has(displayCode));
      const pillVisual = displayCode ? getShiftPillVisual(displayCode, cellCustomColor) : null;
      const customStyleAttr = pillVisual
        ? ` style="--chip-bg:${esc(pillVisual.bg)}; --chip-color:${esc(pillVisual.fg)};"`
        : '';
      const showActualMarks = Boolean(code && displayCode === code);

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
          ? `<span class="shift-chip ${isCustomCode ? 's-custom' : `s-${esc(displayCode)}`} is-incharge-star"${customStyleAttr} title="${esc(DUTY_ROLE_LABELS.IN_CHARGE)} (RN)">
              ${simClockHtml}
              ${inChargeStarSvg}
              <span class="incharge-star-label">${esc(chipLabelText)}</span>
              ${showActualMarks && isOt ? '<span class="ot-dot">OT</span>' : ''}
            </span>`
          : `<span class="shift-chip ${isCustomCode ? 's-custom' : `s-${esc(displayCode)}`} ${isAdhocCell ? 's-adhoc' : ''}"${customStyleAttr}>
              ${simClockHtml}
              ${esc(chipLabelText)}
              ${showActualMarks && isInCharge ? `<span class="star-mark" title="${esc(DUTY_ROLE_LABELS.IN_CHARGE)} (RN)">${ICONS.starImg(11, 'display:block;')}</span>` : ''}
              ${showActualMarks && isOt ? '<span class="ot-dot">OT</span>' : ''}
            </span>`)
        : (simCell
          ? `<span class="shift-chip s-custom" style="--chip-bg:#7c3aed; --chip-color:#ffffff;">${simClockHtml}⇄</span>`
          : (extCell
            ? `<span class="cross-unit-badge" title="${esc(extCell.unit_name)}">${esc(extCell.shift_code)}<small>${esc(extCell.unit_name)}</small></span>`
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
        title="${esc(tooltipParts.join(' | '))}">${autoFillCornerHtml}${chipHtml}</td>`;
    }).join('');

    const subText = st.staff_type === 'RN'
      ? `${st.clinical_ladder} • ${st.license_no || 'ไม่ระบุใบอนุญาต'}`
      : `${st.clinical_ladder} • ผู้ช่วยพยาบาล`;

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
    const stdWorkdays = Number(d.evaluation?.standardWorkdays || 0);
    const isShortHours = stdMonthlyHours > 0 && stStat.total_hours < stdMonthlyHours;
    const dnDiff = Number(stStat.count_d || 0) - Number(stStat.count_n || 0);
    const absDnDiff = Math.abs(dnDiff);
    const totalDnShifts = Number(stStat.count_d || 0) + Number(stStat.count_n || 0);
    const dnDiffText = fmtSigned(dnDiff);
    const showDnDelta = totalDnShifts >= 4 && absDnDiff >= 4;
    const dnDeltaColor = absDnDiff >= 5 ? '#dc2626' : '#b45309';
    const hoursColor = isShortHours ? '#c2410c' : '#0f172a';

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
      used_off_total: Number(stStat.used_off_total || 0),
      off_quota: Number(stStat.off_quota || 0),
      total_hours: Number(stStat.total_hours || 0),
      std_monthly_hours: stdMonthlyHours,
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

    return `
      <tr data-row-staff="${esc(st.staff_id)}" class="${rowSimCount > 0 ? 'has-sim-pending' : ''}">
        <td class="sticky-col-staff">
          <div class="staff-cell-meta">
            <div style="min-width:0;">
              <div class="staff-name-line" title="${esc(st.full_name)}">${esc(st.full_name)}${rowSimCount > 0 ? ` <span class="sim-row-badge" title="มีคำขอรออนุมัติจำลองในเดือนนี้ ${rowSimCount} ช่อง">🕒 ${rowSimCount}</span>` : ''}</div>
              <div class="staff-sub-line">${esc(subText)}${st.is_float_pool ? ' • 🔄 Float' : ''}</div>
            </div>
          </div>
        </td>
        ${dayTds}
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="D" style="color:#0369a1;" title="${esc(dTitle)}"><div>${stStat.count_d}</div>${simActive && simDeltaD !== 0 ? `<div class="sum-sim-delta no-print">${esc(fmtDelta(simDeltaD))}</div>` : ''}</td>
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="N" style="color:#3730a3;" title="${esc(nTitle)}"><div>${stStat.count_n}</div>${simActive && simDeltaN !== 0 ? `<div class="sum-sim-delta no-print">${esc(fmtDelta(simDeltaN))}</div>` : ''}</td>
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="OT" style="color:#d97706;" title="${esc(sumCellHint)}">${stStat.count_ot}</td>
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
      <tr class="pn-date-header-row">
        <th class="sticky-col-staff pn-subhead-staff">รายชื่อผู้ช่วยพยาบาล (PN)</th>
        ${dayHeaders}
        ${resultSubColsHtml}
      </tr>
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

  // อัปเดตตัวเลขจำนวนช่องที่ระบบเติมอัตโนมัติในคู่มือสัญลักษณ์ (หน้าต่าง clipboard.png)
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

  // อัปเดตสัญลักษณ์และจำนวนช่องคำขอรออนุมัติ (นาฬิกา) ในคู่มือสัญลักษณ์ (หน้าต่าง clipboard.png)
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

function closeCellContextMenu() {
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

  const holBanner = document.getElementById('daily-holiday-banner');
  if (holBanner) {
    if (res.holiday) {
      holBanner.style.display = 'block';
      holBanner.innerHTML = `🇹🇭 <strong>วันหยุดราชการ/นักขัตฤกษ์ (${esc(formatDMY(res.targetDate))}): ${esc(res.holiday.holiday_name_th)}</strong> — บุคลากรที่ขึ้นเวร D และเวร N ในวันนี้ถูกดึงไปคำนวณค่าเวรเรตพิเศษ/OT โดยอัตโนมัติ (คงเกณฑ์โควตากะปกติ)`;
    } else {
      holBanner.style.display = 'none';
      holBanner.innerHTML = '';
    }
  }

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
            ${item.is_overtime ? '<span style="background:#f97316;color:#fff;font-size:10px;padding:1px 5px;border-radius:4px;">OT</span>' : ''}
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

// ==================== TAB 3: SHIFT BOOKING, PRE-OFF (<=9 DAYS) & SWAPS ====================
function populateSwapFormSelects() {
  const d = state.rosterData;
  if (!d) return;
  const reqSel = document.getElementById('swap-requester-id');
  if (!reqSel) return;

  const unitNameMap = {};
  for (const u of (state.units || [])) unitNameMap[u.unit_id] = u.unit_name;
  const poolList = (d.allPoolStaff && d.allPoolStaff.length > 0) ? d.allPoolStaff : (d.staff || []);

  const prevVal = reqSel.value;
  if (poolList.length === 0) {
    reqSel.innerHTML = `<option value="">-- ยังไม่มีรายชื่อพยาบาลในระบบ --</option>`;
  } else {
    reqSel.innerHTML = poolList.map(s => {
      const uid = s.assigned_units?.[0] || s.primary_unit_id || '';
      const uLbl = uid ? ` • ${unitNameMap[uid] || uid}` : ' • ยังไม่สังกัดแผนก';
      return `<option value="${esc(s.staff_id)}">[${esc(s.staff_type)}] ${esc(s.full_name)} (${esc(s.clinical_ladder)}${esc(uLbl)})</option>`;
    }).join('');
  }
  if (prevVal && poolList.some(s => s.staff_id === prevVal)) {
    reqSel.value = prevVal;
  }

  const reqDateEl = document.getElementById('swap-requester-date');
  const reqEndEl = document.getElementById('swap-requester-end-date');
  const tgtDateEl = document.getElementById('swap-target-date');
  if (reqDateEl && !reqDateEl.value) reqDateEl.value = state.todayDate;
  if (reqEndEl && !reqEndEl.value) reqEndEl.value = reqDateEl?.value || state.todayDate;
  if (tgtDateEl && !tgtDateEl.value) tgtDateEl.value = state.todayDate;

  syncSwapTargetPeers();
  renderRequesterInlineQuota();
  renderDateShiftQuotaBar();
  updateOffRangeHint();
}

function renderDateShiftQuotaBar() {
  const bar = document.getElementById('swap-date-shift-quota-bar');
  const d = state.rosterData;
  if (!bar || !d) return;
  const selDate = document.getElementById('swap-requester-date')?.value;
  if (!selDate) {
    bar.innerHTML = '';
    return;
  }

  const poolList = (d.allPoolStaff && d.allPoolStaff.length > 0) ? d.allPoolStaff : (d.staff || []);
  const reqId = document.getElementById('swap-requester-id')?.value;
  const requester = poolList.find(s => s.staff_id === reqId);
  const role = requester?.staff_type || 'RN';
  const reqUnitId = requester?.assigned_units?.[0] || requester?.primary_unit_id || '';
  const reqUnit = state.units.find(u => u.unit_id === reqUnitId) || d.unit;
  if (!reqUnit) {
    bar.innerHTML = '';
    return;
  }

  const hm = (reqUnit.unit_id === d.unit?.unit_id) ? d.evaluation.dailyHeatmap?.[selDate] : null;
  if (!hm) {
    const dLbl = role === 'RN' ? fmtRange(reqUnit.min_rn_day, reqUnit.max_rn_day) : fmtRange(reqUnit.min_pn_day, reqUnit.max_pn_day);
    const nLbl = role === 'RN' ? fmtRange(reqUnit.min_rn_night, reqUnit.max_rn_night) : fmtRange(reqUnit.min_pn_night, reqUnit.max_pn_night);
    bar.innerHTML = `<div style="color:#475569;">เกณฑ์แผนก <strong>${esc(reqUnit.unit_name)}</strong> (${esc(role)}): ${DAY_ICON_SVG}${esc(role)} Day <strong>${dLbl}</strong> คน • ${NIGHT_ICON_SVG}${esc(role)} Night <strong>${nLbl}</strong> คน</div>`;
    return;
  }

  const dCur = role === 'RN' ? hm.D.regularRn : hm.D.regularPn;
  const dMax = role === 'RN' ? hm.D.maxRn : hm.D.maxPn;
  const dLbl = role === 'RN' ? hm.D.rnLabel : hm.D.pnLabel;
  const nCur = role === 'RN' ? hm.N.regularRn : hm.N.regularPn;
  const nMax = role === 'RN' ? hm.N.maxRn : hm.N.maxPn;
  const nLbl = role === 'RN' ? hm.N.rnLabel : hm.N.pnLabel;

  const offCur = role === 'RN' ? hm.OFF.rn : hm.OFF.pn;
  const offMax = role === 'RN' ? hm.OFF.maxRnOffToday : hm.OFF.maxPnOffToday;
  const remOff = Math.max(0, offMax - offCur);

  bar.innerHTML = `
    <div>
      <strong>โควตา ${esc(reqUnit.unit_name)} (${esc(role)}) วันที่ ${esc(formatDMY(selDate))}:</strong>
      ${DAY_ICON_SVG}${esc(role)} Day <strong>${dCur}/${esc(dLbl)}</strong> (จองเพิ่มได้ ${Math.max(0, dMax - dCur)}) •
      ${NIGHT_ICON_SVG}${esc(role)} Night <strong>${nCur}/${esc(nLbl)}</strong> (จองเพิ่มได้ ${Math.max(0, nMax - nCur)}) •
      ${VAC_V_ICON_SVG}โควตาหยุด ${esc(role)} วันนี้ <strong>${offCur}/${offMax}</strong>
      (<span style="color:${remOff > 0 ? '#047857' : '#dc2626'}; font-weight:700;">หยุดเพิ่มได้อีก ${remOff} คน</span>)
    </div>
    <button type="button" class="btn btn-outline btn-sm" onclick="window.openDailyQuotaModal('${esc(selDate)}')">⚙️ ปรับโควตาวันนี้ (-/+)</button>
  `;
}

function renderRequesterInlineQuota() {
  const bar = document.getElementById('swap-requester-quota-bar');
  const d = state.rosterData;
  if (!bar || !d) return;
  const reqId = document.getElementById('swap-requester-id')?.value;
  const statsSrc = (d.allPoolStats && d.allPoolStats.length > 0) ? d.allPoolStats : (d.evaluation.staffStats || []);
  const stat = statsSrc.find(s => s.staff_id === reqId);
  if (!stat) {
    bar.innerHTML = '';
    return;
  }
  const remColor = stat.remaining_off_quota >= 0 ? '#047857' : '#dc2626';
  bar.innerHTML = `
    <div>
      โควตาการหยุดเดือน <strong>${esc(formatMonthMMYYYY(state.currentMonth))}</strong>:
      ใช้ไปแล้ว <strong>${stat.used_off_total}</strong> / โควตา <strong>${stat.off_quota}</strong> วัน
      (<span style="color:${remColor}; font-weight:700;">คงเหลือ ${stat.remaining_off_quota} วัน</span>)
    </div>
    <div style="display:flex; align-items:center; gap:4px;">
      <span style="font-size:11.5px; color:#475569;">ปรับโควตา:</span>
      <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustStaffOffQuota('${esc(stat.staff_id)}', -1)">-</button>
      <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustStaffOffQuota('${esc(stat.staff_id)}', 1)">+</button>
    </div>
  `;
}

function updateOffRangeHint() {
  const hint = document.getElementById('swap-off-range-hint');
  if (!hint) return;
  const s = document.getElementById('swap-requester-date')?.value;
  const e = document.getElementById('swap-requester-end-date')?.value || s;
  if (!s || !e) {
    hint.textContent = '';
    return;
  }
  const daysDiff = Math.round((new Date(`${e}T00:00:00Z`) - new Date(`${s}T00:00:00Z`)) / 86400000) + 1;
  const maxOff = state.rosterData?.unit?.max_consecutive_off_days || 9;
  if (daysDiff <= 0) {
    hint.style.color = '#dc2626';
    hint.textContent = '⚠️ วันที่สิ้นสุดต้องไม่น้อยกว่าวันที่เริ่มต้น';
  } else if (daysDiff > maxOff) {
    hint.style.color = '#dc2626';
    hint.textContent = `⛔ เลือก ${daysDiff} วันต่อเนื่อง (ห้ามเกิน ${maxOff} วันติด!)`;
  } else {
    hint.style.color = '#047857';
    hint.textContent = `✅ รวมขอหยุด ${daysDiff} วันต่อเนื่อง (ไม่เกินเพดาน ${maxOff} วัน)`;
  }
}

function syncSwapRequestTypeFields() {
  const reqType = document.getElementById('swap-req-type').value;
  document.getElementById('swap-leave-fields').style.display = reqType === 'PRE_OFF_REQUEST' ? 'block' : 'none';
  document.getElementById('swap-end-date-wrap').style.display = reqType === 'PRE_OFF_REQUEST' ? 'flex' : 'none';
  document.getElementById('swap-booking-fields').style.display = reqType === 'SHIFT_BOOKING' ? 'block' : 'none';
  document.getElementById('swap-peer-fields').style.display = reqType === 'SWAP' ? 'block' : 'none';
  document.getElementById('lbl-swap-start-date').innerHTML =
    reqType === 'PRE_OFF_REQUEST'
      ? 'ตั้งแต่วันที่ขอหยุด <span class="req-star">*</span>'
      : (reqType === 'SHIFT_BOOKING'
        ? 'วันที่ต้องการจองเวร <span class="req-star">*</span>'
        : 'วันที่เวรของผู้ยื่น <span class="req-star">*</span>');
}

function syncSwapTargetPeers() {
  const d = state.rosterData;
  if (!d) return;
  const poolList = (d.allPoolStaff && d.allPoolStaff.length > 0) ? d.allPoolStaff : (d.staff || []);
  const reqId = document.getElementById('swap-requester-id')?.value;
  const requester = poolList.find(s => s.staff_id === reqId);
  const tgtSel = document.getElementById('swap-target-id');
  if (!tgtSel || !requester) return;

  const reqUnitId = requester.assigned_units?.[0] || requester.primary_unit_id || '';
  const peers = poolList.filter(s => {
    if (s.staff_id === requester.staff_id || s.staff_type !== requester.staff_type) return false;
    if (!reqUnitId) return true;
    const pUnitId = s.assigned_units?.[0] || s.primary_unit_id || '';
    return pUnitId === reqUnitId;
  });
  tgtSel.innerHTML = peers.length > 0
    ? peers.map(p => `<option value="${esc(p.staff_id)}">[${esc(p.staff_type)}] ${esc(p.full_name)} (${esc(p.clinical_ladder)})</option>`).join('')
    : `<option value="">-- ไม่มีเพื่อนร่วมสายวิชาชีพในแผนกเดียวกัน --</option>`;
}

async function loadSwapsList() {
  const res = await api('/api/swaps');
  state.swapsList = res.data || [];

  const pendingCount = state.swapsList.filter(x => x.status === 'PENDING').length;
  const badge = document.getElementById('pending-swap-badge');
  if (badge) {
    badge.style.display = pendingCount > 0 ? 'inline-flex' : 'none';
    badge.textContent = String(pendingCount);
  }

  renderSwapsListView();
}

function renderAutoApprovePolicyCard() {
  const pol = state.autoApprovePolicy || {
    enabled: false,
    auto_shift_booking: true,
    auto_pre_off_only: true,
    auto_other_leaves: false,
    enforce_dn_fairness_guard: true,
    max_dn_spread_for_auto: 4,
    draft_only: true,
    allow_self_cancel_draft: true
  };
  const enabledEl = document.getElementById('aa-enabled-toggle');
  const pillEl = document.getElementById('aa-status-pill');
  const lblEl = document.getElementById('aa-switch-label');
  const shiftBookEl = document.getElementById('aa-shift-booking');
  const preOffEl = document.getElementById('aa-pre-off-only');
  const dnGuardEl = document.getElementById('aa-dn-guard');
  const spreadEl = document.getElementById('aa-max-dn-spread');
  const draftOnlyEl = document.getElementById('aa-draft-only');
  const selfCancelEl = document.getElementById('aa-self-cancel');
  const optsRow = document.getElementById('aa-policy-options-row');

  if (enabledEl) enabledEl.checked = Boolean(pol.enabled);
  if (pillEl) {
    pillEl.className = `aa-status-pill ${pol.enabled ? 'is-on' : 'is-off'}`;
    pillEl.textContent = pol.enabled ? 'เปิดใช้งาน (อนุมัติทันทีเมื่อมีโควตา)' : 'ปิด (รอหัวหน้าอนุมัติ FIFO)';
  }
  if (lblEl) lblEl.textContent = pol.enabled ? 'เปิดใช้งาน' : 'ปิดใช้งาน';
  if (shiftBookEl) shiftBookEl.checked = pol.auto_shift_booking !== false;
  if (preOffEl) preOffEl.checked = pol.auto_pre_off_only !== false;
  if (dnGuardEl) dnGuardEl.checked = pol.enforce_dn_fairness_guard !== false;
  if (spreadEl) {
    spreadEl.value = String(pol.max_dn_spread_for_auto || 4);
    spreadEl.disabled = !pol.enforce_dn_fairness_guard;
  }
  if (draftOnlyEl) draftOnlyEl.checked = pol.draft_only !== false;
  if (selfCancelEl) selfCancelEl.checked = pol.allow_self_cancel_draft !== false;
  if (optsRow) optsRow.classList.toggle('is-dimmed', !pol.enabled);
}

async function saveAutoApprovePolicyFromUi() {
  const payload = {
    enabled: Boolean(document.getElementById('aa-enabled-toggle')?.checked),
    auto_shift_booking: Boolean(document.getElementById('aa-shift-booking')?.checked),
    auto_pre_off_only: Boolean(document.getElementById('aa-pre-off-only')?.checked),
    enforce_dn_fairness_guard: Boolean(document.getElementById('aa-dn-guard')?.checked),
    max_dn_spread_for_auto: Number(document.getElementById('aa-max-dn-spread')?.value || 4),
    draft_only: Boolean(document.getElementById('aa-draft-only')?.checked),
    allow_self_cancel_draft: Boolean(document.getElementById('aa-self-cancel')?.checked)
  };
  try {
    const res = await api('/api/settings/auto-approve', {
      method: 'PUT',
      body: JSON.stringify({ policy: payload })
    });
    state.autoApprovePolicy = res.policy;
    renderAutoApprovePolicyCard();
    showToast(
      res.policy.enabled
        ? `เปิดระบบอนุมัติอัตโนมัติเมื่อมีโควตาเหลือเรียบร้อยแล้ว (กรอบกันเหมาเวร N: ±${res.policy.max_dn_spread_for_auto} เวร)`
        : 'ปิดระบบอนุมัติอัตโนมัติแล้ว (คำขอใหม่จะเข้าคิวรอหัวหน้าอนุมัติ)',
      'success'
    );
    loadAuditLogs();
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
    renderAutoApprovePolicyCard();
  }
}

function renderSwapsListView() {
  const container = document.getElementById('swap-requests-list');
  if (!container) return;
  const filterUnitId = document.getElementById('swap-filter-unit')?.value || '';
  const list = filterUnitId
    ? (state.swapsList || []).filter(sw => sw.unit_id === filterUnitId)
    : (state.swapsList || []);

  if (list.length === 0) {
    container.innerHTML = `<div style="text-align:center; color:#94a3b8; padding:24px;">ยังไม่มีรายการจองเวร ขอหยุด หรือขอแลกเวร</div>`;
    return;
  }

  container.innerHTML = list.map(sw => {
    const isAutoApproved = isAutoApproveRecord(sw);
    const statusBadge = sw.status === 'PENDING'
      ? `<span class="kpi-pill warn">รอหัวหน้าพยาบาลอนุมัติ</span>`
      : (sw.status === 'APPROVED'
        ? (isAutoApproved
          ? `<span class="kpi-pill ok" style="background:#ecfdf5; color:#0f766e; border-color:#99f6e4;">อนุมัติอัตโนมัติ (ในโควตา)</span>`
          : `<span class="kpi-pill ok">✅ อนุมัติแล้ว</span>`)
        : (sw.status === 'CANCELLED'
          ? `<span class="kpi-pill" style="background:transparent; border:none; color:#475569; padding:0;">🚫 ยกเลิกโดยผู้ยื่น</span>`
          : `<span class="kpi-pill crit">❌ ปฏิเสธ</span>`));

    const getShiftIcon = (code) => ICONS.shiftIconSvg(code, 15);
    let detailHtml = '';
    if (sw.request_type === 'PRE_OFF_REQUEST') {
      const endD = sw.requester_end_date || sw.requester_date;
      const rangeTxt = endD !== sw.requester_date ? `${formatDMY(sw.requester_date)} ถึง ${formatDMY(endD)}` : formatDMY(sw.requester_date);
      detailHtml = `<div><strong>${VAC_V_ICON_SVG}ขอหยุด/ลาล่วงหน้า:</strong> ${esc(sw.requester_name)} (${esc(sw.requester_type)}) ขอ <strong>${esc(sw.requester_shift_code)}</strong> ช่วงวันที่ <strong>${esc(rangeTxt)}</strong></div>`;
    } else if (sw.request_type === 'SHIFT_BOOKING') {
      detailHtml = `<div><strong>${ICONS.bookingImg(15)}ขอจองเวรล่วงหน้า:</strong> ${esc(sw.requester_name)} (${esc(sw.requester_type)}) จองเวร <strong>${getShiftIcon(sw.requester_shift_code)}${esc(sw.requester_shift_code)}</strong> วันที่ <strong>${esc(formatDMY(sw.requester_date))}</strong></div>`;
    } else {
      detailHtml = `<div><strong>${ICONS.swapArrowsImg(15)}ขอแลกเวร [${esc(sw.requester_type)}↔${esc(sw.target_type)}]:</strong> ${esc(sw.requester_name)} (วันที่ ${esc(formatDMY(sw.requester_date))} เวร <strong>${getShiftIcon(sw.requester_shift_code)}${esc(sw.requester_shift_code)}</strong>) ↔ ${esc(sw.target_name)} (วันที่ ${esc(formatDMY(sw.target_date))} เวร <strong>${getShiftIcon(sw.target_shift_code)}${esc(sw.target_shift_code)}</strong>)</div>`;
    }

    const actionBtns = sw.status === 'PENDING'
      ? `<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:8px;">
          <button type="button" class="btn btn-success btn-sm btn-float-green" onclick="window.reviewSwap('${esc(sw.swap_id)}', 'APPROVED')">อนุมัติและลงตารางอัตโนมัติ</button>
          <button type="button" class="btn btn-danger btn-sm btn-float-red" onclick="window.reviewSwap('${esc(sw.swap_id)}', 'REJECTED')">ปฏิเสธ</button>
        </div>`
      : '';

    const unitPill = sw.unit_name ? `<span style="font-size:11px; font-weight:700; color:#0369a1; padding:2px 4px;">${esc(sw.unit_name)}</span>` : '';
    const replyHtml = (sw.review_note || sw.status === 'REJECTED' || (sw.status === 'APPROVED' && sw.reviewed_by))
      ? `<div class="swap-reply-note ${sw.status === 'REJECTED' ? 'is-rejected' : (sw.status === 'APPROVED' ? 'is-approved' : '')}">
           <strong>${sw.status === 'REJECTED' ? 'เหตุผลตอบกลับผู้สร้างคำขอ:' : 'บันทึกการพิจารณา:'}</strong>
           <span>${esc(sw.review_note || (sw.status === 'REJECTED' ? 'ไม่ได้ระบุเหตุผลเพิ่มเติม' : 'อนุมัติตามคำขอ'))}</span>
           ${sw.reviewed_by ? `<small>• โดย ${esc(sw.reviewed_by)}</small>` : ''}
         </div>`
      : '';

    return `
      <div class="swap-item-card">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:4px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:6px;">
            <strong style="font-size:12px; color:#475569;">#${esc(sw.swap_id)}</strong>
            ${unitPill}
          </div>
          ${statusBadge}
        </div>
        ${detailHtml}
        <div style="font-size:12px; color:#64748b; margin-top:3px;">เหตุผล: ${esc(sw.reason)}</div>
        ${replyHtml}
        ${actionBtns}
      </div>
    `;
  }).join('');
}

window.openSwapRejectModal = function (swapId) {
  const sw = (state.swapsList || []).find(item => item.swap_id === swapId);
  const modal = document.getElementById('modal-swap-reject');
  const idInput = document.getElementById('swap-reject-id');
  const summaryEl = document.getElementById('swap-reject-summary');
  const noteEl = document.getElementById('swap-reject-note');
  if (!modal || !idInput || !noteEl) return;

  idInput.value = swapId;
  noteEl.value = '';
  if (summaryEl) {
    if (sw) {
      const typeLabel = sw.request_type === 'PRE_OFF_REQUEST'
        ? `ขอหยุด/ลาล่วงหน้า (${sw.requester_shift_code || 'OFF'})`
        : (sw.request_type === 'SHIFT_BOOKING'
          ? `ขอจองเวรล่วงหน้า (${sw.requester_shift_code || ''})`
          : 'ขอแลกเวร');
      const endD = sw.requester_end_date || sw.requester_date;
      const dateTxt = sw.request_type === 'PRE_OFF_REQUEST' && endD !== sw.requester_date
        ? `${formatDMY(sw.requester_date)} ถึง ${formatDMY(endD)}`
        : formatDMY(sw.requester_date);
      summaryEl.innerHTML = `
        <div><strong>#${esc(sw.swap_id)}</strong> • <strong>${esc(sw.requester_name)}</strong> (${esc(sw.requester_type || '')})</div>
        <div style="margin-top:3px; color:#475569;">${esc(typeLabel)} • วันที่ ${esc(dateTxt)}</div>
        ${sw.reason ? `<div style="margin-top:3px; color:#64748b; font-size:12px;">เหตุผลที่ยื่น: ${esc(sw.reason)}</div>` : ''}
      `;
    } else {
      summaryEl.innerHTML = `<strong>คำขอ #${esc(swapId)}</strong>`;
    }
  }
  modal.style.display = 'flex';
  setTimeout(() => noteEl.focus(), 40);
};

window.reviewSwap = async function (swapId, decision, reviewNote) {
  if (decision === 'REJECTED' && reviewNote === undefined) {
    window.openSwapRejectModal(swapId);
    return;
  }
  try {
    await api(`/api/swaps/${encodeURIComponent(swapId)}/review`, {
      method: 'POST',
      body: JSON.stringify({
        decision,
        review_note: reviewNote !== undefined ? String(reviewNote).trim() : '',
        reviewed_by: state.authUser?.displayName || 'หัวหน้าพยาบาล'
      })
    });
    showToast(
      decision === 'APPROVED'
        ? '✅ อนุมัติและอัปเดตตารางเวรเรียบร้อยแล้ว'
        : 'บันทึกการปฏิเสธและส่งเหตุผลตอบกลับผู้สร้างคำขอเรียบร้อยแล้ว',
      'success'
    );
    await refreshAllCurrentUnitViews();
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

// ==================== TAB 4: STAFF, UNIT RULES, QUOTAS & PAYROLL ====================
function populateStaffAndRuleForms() {
  const d = state.rosterData;
  const chosenRuleUnitId = state.ruleSelectedUnitId || state.currentUnitId;
  const u = state.units.find(x => x.unit_id === chosenRuleUnitId) || d?.unit;
  if (u) {
    state.ruleSelectedUnitId = u.unit_id;
    const ruleNameEl = document.getElementById('rule-unit-name');
    if (ruleNameEl) ruleNameEl.textContent = u.unit_name;
  }

  const shiftD = state.shifts.find(s => s.shift_code === 'D');
  const shiftN = state.shifts.find(s => s.shift_code === 'N');
  if (shiftD) {
    document.getElementById('rate-d-rn').value = shiftD.rn_allowance_rate;
    document.getElementById('rate-d-pn').value = shiftD.pn_allowance_rate;
    document.getElementById('rate-d-rn-ot').value = shiftD.rn_ot_rate;
    document.getElementById('rate-d-pn-ot').value = shiftD.pn_ot_rate;
  }
  if (shiftN) {
    document.getElementById('rate-n-rn').value = shiftN.rn_allowance_rate;
    document.getElementById('rate-n-pn').value = shiftN.pn_allowance_rate;
    document.getElementById('rate-n-rn-ot').value = shiftN.rn_ot_rate;
    document.getElementById('rate-n-pn-ot').value = shiftN.pn_ot_rate;
  }
  const cp = state.compensationPolicy || {};
  const rnIcEl = document.getElementById('comp-rn-incharge');
  const pnIcEl = document.getElementById('comp-pn-incharge');
  const stdHrsEl = document.getElementById('comp-std-hours');
  const otStackEl = document.getElementById('comp-ot-stack-mode');
  const holModeEl = document.getElementById('comp-holiday-pay-mode');
  if (rnIcEl) rnIcEl.value = Number(cp.rn_in_charge_rate ?? 150);
  if (pnIcEl) pnIcEl.value = Number(cp.pn_in_charge_rate ?? 0);
  if (stdHrsEl) stdHrsEl.value = Number(cp.std_hours_per_day ?? 8);
  if (otStackEl) otStackEl.value = cp.ot_stack_shift_allowance ? '1' : '0';
  if (holModeEl) holModeEl.value = cp.holiday_pay_mode === 'EXPLICIT_OT_ONLY' ? 'EXPLICIT_OT_ONLY' : 'AUTO_HOLIDAY_OT';

  renderExtraWorkShiftRateInputs();
  renderCompensationFormulaGuides(false);
  renderShiftMasterTable();
}

function renderExtraWorkShiftRateInputs() {
  window.CompensationUiModule?.renderExtraWorkShiftRateInputs();
}

function renderCompensationFormulaGuides(fromFormInputs = false) {
  window.CompensationUiModule?.renderCompensationFormulaGuides(fromFormInputs);
}

function syncStaffFilterTriggerUi() {
  const activeFilter = state.staffTypeFilter || 'ALL';
  const toggleBtn = document.getElementById('btn-staff-filter-toggle');
  const activeLabelEl = document.getElementById('staff-filter-active-label');
  const countMap = {
    ALL: document.getElementById('staff-filter-count-all')?.textContent ?? '0',
    RN: document.getElementById('staff-filter-count-rn')?.textContent ?? '0',
    PN: document.getElementById('staff-filter-count-pn')?.textContent ?? '0',
    INACTIVE: document.getElementById('staff-filter-count-inactive')?.textContent ?? '0'
  };
  const labelMap = {
    ALL: `ทั้งหมด (${countMap.ALL})`,
    RN: `RN (${countMap.RN})`,
    PN: `PN (${countMap.PN})`,
    INACTIVE: `Inactive (${countMap.INACTIVE})`
  };

  if (activeLabelEl) {
    activeLabelEl.textContent = labelMap[activeFilter] || labelMap.ALL;
  }
  if (toggleBtn) {
    toggleBtn.classList.toggle('is-filtered-rn', activeFilter === 'RN');
    toggleBtn.classList.toggle('is-filtered-pn', activeFilter === 'PN');
    toggleBtn.classList.toggle('is-filtered-inactive', activeFilter === 'INACTIVE');
  }
  document.querySelectorAll('[data-staff-filter]').forEach(opt => {
    const isCurrent = (opt.dataset.staffFilter || 'ALL') === activeFilter;
    opt.classList.toggle('is-active', isCurrent);
    opt.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
  });
}

function renderStaffPayrollTable() {
  const d = state.rosterData;
  if (!d) return;
  const tbody = document.getElementById('staff-payroll-tbody');
  const tfoot = document.getElementById('staff-payroll-tfoot');
  if (!tbody || !tfoot) return;

  const statsMap = {};
  const statsSource = (d.allPoolStats && d.allPoolStats.length > 0) ? d.allPoolStats : (d.evaluation.staffStats || []);
  for (const s of statsSource) statsMap[s.staff_id] = s;
  const staffRowsSource = (d.allPoolStaff && d.allPoolStaff.length > 0) ? d.allPoolStaff : (d.allUnitStaff || []);
  const inactiveRowsSource = Array.isArray(d.inactivePoolStaff) ? d.inactivePoolStaff : [];
  const totalRn = staffRowsSource.filter(s => s.staff_type === 'RN').length;
  const totalPn = staffRowsSource.filter(s => s.staff_type === 'PN').length;
  const countAllEl = document.getElementById('staff-filter-count-all');
  const countRnEl = document.getElementById('staff-filter-count-rn');
  const countPnEl = document.getElementById('staff-filter-count-pn');
  const countInactiveEl = document.getElementById('staff-filter-count-inactive');
  if (countAllEl) countAllEl.textContent = staffRowsSource.length;
  if (countRnEl) countRnEl.textContent = totalRn;
  if (countPnEl) countPnEl.textContent = totalPn;
  if (countInactiveEl) countInactiveEl.textContent = inactiveRowsSource.length;
  syncStaffFilterTriggerUi();

  const unitNameMap = {};
  for (const u of (state.units || [])) unitNameMap[u.unit_id] = u.unit_name;

  const activeFilter = state.staffTypeFilter || 'ALL';
  const rawSearch = String(state.staffSearchQuery || '').trim();
  const searchTokens = rawSearch ? rawSearch.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const matchesStaffSearch = (st) => {
    if (searchTokens.length === 0) return true;
    const assignedIds = Array.isArray(st.assigned_units) && st.assigned_units.length > 0
      ? st.assigned_units
      : (st.primary_unit_id ? [st.primary_unit_id] : []);
    const wardNames = assignedIds.map(id => `${id} ${unitNameMap[id] || ''}`).join(' ');
    const haystack = [
      st.staff_id,
      st.employee_code,
      st.sap_id,
      st.full_name,
      st.nickname,
      st.staff_type,
      st.clinical_ladder,
      st.license_no,
      st.phone,
      wardNames,
      Array.isArray(st.skills) ? st.skills.join(' ') : '',
      st.is_float_pool ? 'float pool' : ''
    ].filter(Boolean).join(' ').toLowerCase();
    return searchTokens.every(tok => haystack.includes(tok));
  };

  const baseStaffRows = activeFilter === 'INACTIVE'
    ? inactiveRowsSource
    : (activeFilter === 'ALL'
      ? staffRowsSource
      : staffRowsSource.filter(s => s.staff_type === activeFilter));
  const filteredStaffRows = searchTokens.length > 0
    ? baseStaffRows.filter(matchesStaffSearch)
    : baseStaffRows;

  let sumD = 0;
  let sumN = 0;
  let sumHolWork = 0;
  let sumOT = 0;
  let sumHours = 0;

  if (filteredStaffRows.length === 0) {
    const emptyMsg = rawSearch
      ? `ไม่พบบุคลากรที่ตรงกับคำค้นหา <strong>"${esc(rawSearch)}"</strong>${activeFilter !== 'ALL' ? ` ในหมวด <strong>${esc(activeFilter)}</strong>` : ''}`
      : (activeFilter === 'INACTIVE'
        ? 'ไม่มีบุคลากรที่ถูกปิดการใช้งาน (Inactive)'
        : (staffRowsSource.length === 0
          ? 'ยังไม่มีรายชื่อพยาบาลในระบบ — กดปุ่ม <strong>+ เพิ่มพยาบาล RN / ผู้ช่วย PN</strong> เพื่อเพิ่มบุคลากรเข้าทะเบียนกลาง'
          : `ไม่พบบุคลากรสายวิชาชีพ <strong>${esc(activeFilter)}</strong>`));
    tbody.innerHTML = `<tr><td colspan="12" class="text-center" style="color:#64748b; padding:20px;">${emptyMsg}</td></tr>`;
  } else {
    tbody.innerHTML = filteredStaffRows.map(st => {
      const stat = statsMap[st.staff_id] || {
        count_d: 0, count_n: 0, count_holiday_work: 0, holiday_work_dates: [], count_ot: 0,
        used_off_total: 0, off_quota: d.unit.default_off_quota ?? 15, total_hours: 0
      };
      const holCount = Number(stat.count_holiday_work || 0);
      sumD += stat.count_d;
      sumN += stat.count_n;
      sumHolWork += holCount;
      sumOT += stat.count_ot;
      sumHours += stat.total_hours;

      const licText = st.staff_type === 'RN'
        ? `${esc(st.license_no || '-')}${st.license_expiry_date ? ` <small style="color:#64748b;">(หมดอายุ ${esc(formatDMY(st.license_expiry_date))})</small>` : ''}`
        : '<span style="color:#94a3b8;">- (สายสนับสนุน PN)</span>';

      const overQ = stat.used_off_total > stat.off_quota;

      const holDatesDmy = (stat.holiday_work_dates || []).map(formatDMY).join(', ');
      const holCellHtml = holCount > 0
        ? `<span class="holiday-work-pill" title="ขึ้นเวรตรงวันหยุดไทย ${holCount} กะ (${esc(holDatesDmy)})">${holCount}</span>`
        : '<span style="color:#94a3b8;">0</span>';

      const assignedUnitId = (Array.isArray(st.assigned_units) && st.assigned_units.length > 0)
        ? st.assigned_units[0]
        : (st.primary_unit_id || '');
      const assignedUnitName = assignedUnitId ? (unitNameMap[assignedUnitId] || assignedUnitId) : '';
      const wardBadgeHtml = assignedUnitName
        ? `<div style="font-size:11px; color:#0369a1; margin-top:2px;">Ward: ${esc(assignedUnitName)}</div>`
        : `<div style="font-size:11px; color:#94a3b8; margin-top:2px;">ยังไม่สังกัด Ward</div>`;

      const inactiveBadgeHtml = String(st.status || '').toUpperCase() === 'INACTIVE'
        ? '<span class="staff-inactive-badge">Inactive</span>'
        : '';
      const sapIdText = String(st.employee_code || st.sap_id || '-').trim() || '-';
      return `
      <tr>
        <td title="รหัสอ้างอิงระบบ: ${esc(st.staff_id)}"><strong>${esc(sapIdText)}</strong></td>
        <td class="text-center" style="color:${st.staff_type === 'RN' ? '#3730a3' : '#047857'}; font-weight:700; text-align:center;">${esc(st.staff_type)}</td>
        <td><strong>${esc(st.full_name)}</strong>${st.nickname ? ` <span style="color:#64748b; font-size:11.5px;">(${esc(st.nickname)})</span>` : ''}${inactiveBadgeHtml}${wardBadgeHtml}</td>
        <td>${esc(st.clinical_ladder)}</td>
        <td>${licText}</td>
        <td class="text-center">${stat.count_d}</td>
        <td class="text-center">${stat.count_n}</td>
        <td class="text-center">${holCellHtml}</td>
        <td class="text-center">${stat.count_ot}</td>
        <td class="text-center">
          <div class="quota-stepper">
            <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustStaffOffQuota('${esc(st.staff_id)}', -1)">-</button>
            <strong style="color:${overQ ? '#dc2626' : '#0f172a'}; min-width:44px; display:inline-block;">${stat.used_off_total} / ${stat.off_quota}</strong>
            <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustStaffOffQuota('${esc(st.staff_id)}', 1)">+</button>
          </div>
        </td>
        <td class="text-right"><strong>${stat.total_hours.toLocaleString()}</strong> ชม.</td>
        <td class="text-center">
          <button type="button" class="btn btn-sm btn-float-blue" onclick="window.openEditStaffModal('${esc(st.staff_id)}')">แก้ไข</button>
        </td>
      </tr>
    `;
    }).join('');
  }

  tfoot.innerHTML = `
    <tr>
      <td colspan="5">รวมทั้งหมด (${filteredStaffRows.length} คน${activeFilter !== 'ALL' ? ` • กรอง ${esc(activeFilter)}` : ''}${rawSearch ? ` • ค้นหา "${esc(rawSearch)}"` : ''})</td>
      <td class="text-center">${sumD}</td>
      <td class="text-center">${sumN}</td>
      <td class="text-center">${sumHolWork}</td>
      <td class="text-center">${sumOT}</td>
      <td class="text-center">-</td>
      <td class="text-right">${sumHours.toLocaleString()} ชม.</td>
      <td></td>
    </tr>
  `;
  renderCompensationFormulaGuides(false);
}

async function loadAuditLogs() {
  return window.HolidaysAuditsModule?.loadAuditLogs();
}

function renderAuditLogsList() {
  window.HolidaysAuditsModule?.renderAuditLogsList();
}

const STANDARD_SKILLS_BY_TYPE = {
  RN: [
    'In-Charge',
    'ACLS',
    'ATLS/ACLS',
    'High-Alert Med',
    'e-MAR',
    'IV/Blood Check',
    'SBAR Trainer',
    'Bedside RN',
    'Wound Care',
    'Telemetry',
    'ICU Critical',
    'Ventilator',
    'CRRT',
    'Inotropes/HAM',
    'A-Line Care',
    'ESI Triage',
    'Resuscitation',
    'Fast-Track Stroke/STEMI',
    'Sepsis Fast-Track',
    'Trauma Care',
    'Observe Care',
    'OPD Triage',
    'OPD Screening',
    'OPD Assessment',
    'Specialty Clinic',
    'Treatment Room',
    'Injection/Dressing',
    'Vaccination'
  ],
  PN: [
    'Vital Signs',
    'ADL Care',
    'Bedside Support',
    'Patient Transfer',
    'Wheelchair Support',
    'I&O Chart',
    'I&O Precision',
    'Positioning',
    'ECG',
    'ECG Prep',
    'Specimen Transport',
    'Equipment Sterile Prep',
    'Wound Prep',
    'CPR/Stretcher',
    'Splint Assist',
    'ICU Bedside Support',
    'Exam Room Assist',
    'Triage Assist',
    'Triage Queue Assist',
    'Queue Coordinator'
  ]
};

function getAvailableSkillsForStaffType(staffType) {
  const normalizedType = staffType === 'PN' ? 'PN' : 'RN';
  const result = [];
  const seenLower = new Set();
  const pushUnique = (raw) => {
    const val = String(raw || '').trim();
    if (!val) return;
    const low = val.toLowerCase();
    if (seenLower.has(low)) return;
    seenLower.add(low);
    result.push(val);
  };

  (STANDARD_SKILLS_BY_TYPE[normalizedType] || []).forEach(pushUnique);

  const customMap = state.customSkillsByType || { RN: new Set(), PN: new Set() };
  if (customMap[normalizedType]) {
    customMap[normalizedType].forEach(pushUnique);
  }

  const allKnownStaff = state.rosterData?.allUnitStaff || state.rosterData?.staff || [];
  allKnownStaff.forEach(s => {
    if (s.staff_type === normalizedType && Array.isArray(s.skills)) {
      s.skills.forEach(pushUnique);
    }
  });

  (state.selectedStaffSkills || []).forEach(pushUnique);
  return result;
}

function openSkillsDropdown() {
  const wrap = document.getElementById('st-skills-multiselect');
  const dd = document.getElementById('st-skills-dropdown');
  const searchEl = document.getElementById('st-skills-search');
  if (!wrap || !dd) return;
  wrap.classList.add('open');
  dd.style.display = 'block';
  renderSkillsMultiSelect();
  if (searchEl) {
    setTimeout(() => searchEl.focus(), 10);
  }
}

function closeSkillsDropdown() {
  const wrap = document.getElementById('st-skills-multiselect');
  const dd = document.getElementById('st-skills-dropdown');
  const searchEl = document.getElementById('st-skills-search');
  if (wrap) wrap.classList.remove('open');
  if (dd) dd.style.display = 'none';
  if (searchEl && searchEl.value) {
    searchEl.value = '';
  }
}

function setStaffModalSkills(skillsInput) {
  const arr = Array.isArray(skillsInput)
    ? skillsInput
    : String(skillsInput || '').split(',');
  const cleaned = [];
  const seen = new Set();
  for (const item of arr) {
    const val = String(item || '').trim();
    if (!val) continue;
    const low = val.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    cleaned.push(val);
  }
  state.selectedStaffSkills = cleaned;
  closeSkillsDropdown();
  renderSkillsMultiSelect();
}

function addOrSelectSkillTag(skillText) {
  const trimmed = String(skillText || '').trim();
  if (!trimmed) return;
  const currentType = document.getElementById('st-type')?.value === 'PN' ? 'PN' : 'RN';
  if (!state.customSkillsByType) {
    state.customSkillsByType = { RN: new Set(), PN: new Set() };
  }
  const available = getAvailableSkillsForStaffType(currentType);
  const existingMatch = available.find(s => s.toLowerCase() === trimmed.toLowerCase());
  const finalSkill = existingMatch || trimmed;
  if (!existingMatch) {
    state.customSkillsByType[currentType].add(finalSkill);
    api('/api/skills', {
      method: 'POST',
      body: JSON.stringify({ staff_type: currentType, skill_name: finalSkill })
    }).catch(() => { });
  }
  if (!Array.isArray(state.selectedStaffSkills)) {
    state.selectedStaffSkills = [];
  }
  const alreadySelected = state.selectedStaffSkills.some(s => s.toLowerCase() === finalSkill.toLowerCase());
  if (!alreadySelected) {
    state.selectedStaffSkills.push(finalSkill);
  }
  const searchEl = document.getElementById('st-skills-search');
  if (searchEl) searchEl.value = '';
  renderSkillsMultiSelect();
}

function toggleSkillSelection(skillName, shouldSelect) {
  if (!Array.isArray(state.selectedStaffSkills)) {
    state.selectedStaffSkills = [];
  }
  const low = String(skillName || '').toLowerCase();
  if (shouldSelect) {
    if (!state.selectedStaffSkills.some(s => s.toLowerCase() === low)) {
      state.selectedStaffSkills.push(skillName);
    }
  } else {
    state.selectedStaffSkills = state.selectedStaffSkills.filter(s => s.toLowerCase() !== low);
  }
  renderSkillsMultiSelect();
}

function renderSkillsMultiSelect() {
  const chipsEl = document.getElementById('st-skills-chips');
  const countEl = document.getElementById('st-skills-count');
  const clearBtn = document.getElementById('st-skills-clear-all');
  const roleHintEl = document.getElementById('st-skills-role-hint');
  const optionsEl = document.getElementById('st-skills-options');
  const hiddenInput = document.getElementById('st-skills');
  const searchEl = document.getElementById('st-skills-search');
  const currentType = document.getElementById('st-type')?.value === 'PN' ? 'PN' : 'RN';
  const isPn = currentType === 'PN';

  const selected = Array.isArray(state.selectedStaffSkills) ? state.selectedStaffSkills : [];
  if (hiddenInput) {
    hiddenInput.value = selected.join(', ');
  }

  if (chipsEl) {
    if (selected.length === 0) {
      chipsEl.innerHTML = `<span class="skills-ms-placeholder">คลิกเพื่อเลือกทักษะเฉพาะทาง (${isPn ? 'สาย PN' : 'สาย RN'} • เลือกได้หลายรายการ)...</span>`;
    } else {
      chipsEl.innerHTML = selected.map(sk => `
        <span class="skill-tag-chip ${isPn ? 'pn-chip' : ''}">
          <span>${esc(sk)}</span>
          <button type="button" class="skill-tag-remove" data-remove-skill="${esc(sk)}" title="ลบ ${esc(sk)}">&times;</button>
        </span>
      `).join('');
    }
  }

  if (countEl) {
    if (selected.length > 0) {
      countEl.style.display = 'inline-block';
      countEl.textContent = `${selected.length}`;
    } else {
      countEl.style.display = 'none';
    }
  }

  if (clearBtn) {
    clearBtn.style.display = selected.length > 0 ? 'inline-block' : 'none';
  }

  if (roleHintEl) {
    roleHintEl.className = `skills-ms-role-hint ${isPn ? 'pn-hint' : ''}`;
    roleHintEl.textContent = isPn
      ? '🧑‍⚕️ รายการทักษะสำหรับผู้ช่วยพยาบาล (PN) — ติ๊กเลือกได้หลายทักษะ'
      : '👩‍⚕️ รายการทักษะเฉพาะทางสำหรับพยาบาลวิชาชีพ (RN) — ติ๊กเลือกได้หลายทักษะ';
  }

  if (optionsEl) {
    const query = String(searchEl?.value || '').trim();
    const queryLow = query.toLowerCase();
    const allOptions = getAvailableSkillsForStaffType(currentType);
    const filtered = query
      ? allOptions.filter(sk => sk.toLowerCase().includes(queryLow))
      : allOptions;
    const hasExactMatch = query
      ? allOptions.some(sk => sk.toLowerCase() === queryLow)
      : true;

    const selectedLowerSet = new Set(selected.map(s => s.toLowerCase()));
    let html = '';

    if (query && !hasExactMatch) {
      html += `
        <div class="skill-opt-add-new" data-add-custom-skill="${esc(query)}">
          <span>➕ เพิ่มทักษะใหม่: <strong>"${esc(query)}"</strong></span>
          <span>คลิกหรือกด Enter เพื่อเพิ่ม</span>
        </div>
      `;
    }

    if (filtered.length === 0 && hasExactMatch) {
      html += `<div class="skills-ms-empty">ไม่พบทักษะที่ค้นหา</div>`;
    } else {
      html += filtered.map(sk => {
        const isChecked = selectedLowerSet.has(sk.toLowerCase());
        return `
          <label class="skill-opt-item ${isChecked ? 'checked' : ''} ${isPn ? 'pn-opt' : ''}">
            <input type="checkbox" data-skill-opt="${esc(sk)}" ${isChecked ? 'checked' : ''} />
            <span>${esc(sk)}</span>
          </label>
        `;
      }).join('');
    }

    optionsEl.innerHTML = html;
  }
}

function renderAbacUnitScopeCheckboxes(selectedUnitIds = []) {
  const wrap = document.getElementById('st-abac-scope-list');
  if (!wrap) return;
  const selectedSet = new Set(Array.isArray(selectedUnitIds) ? selectedUnitIds : []);
  const units = state.units || [];
  if (units.length === 0) {
    wrap.innerHTML = '<small style="color:#94a3b8;">ยังไม่มีหอผู้ป่วยในระบบ</small>';
    return;
  }
  wrap.innerHTML = units.map(u => `
    <label style="display:inline-flex; align-items:center; gap:5px; font-size:12px; cursor:pointer; padding:2px 6px; border-radius:6px; background:#f8fafc; border:1px solid #e2e8f0;">
      <input type="checkbox" class="st-abac-unit-chk" value="${esc(u.unit_id)}" ${selectedSet.has(u.unit_id) ? 'checked' : ''} />
      <span>${esc(u.unit_name)}</span>
    </label>
  `).join('');
}

function getSelectedAbacUnitScope() {
  return [...document.querySelectorAll('.st-abac-unit-chk:checked')].map(el => el.value);
}

function applyRoleOptionPermissions() {
  const roleSel = document.getElementById('st-rbac-role');
  if (!roleSel) return;
  const myRole = state.currentUser?.rbac_role || '';
  const isSuper = myRole === 'SUPER_ADMIN';
  const isAdmin = isSuper || myRole === 'ADMIN';
  [...roleSel.options].forEach(opt => {
    if (opt.value === 'SUPER_ADMIN') opt.hidden = !isSuper;
    else if (opt.value === 'ADMIN') opt.hidden = !isAdmin;
    else opt.hidden = false;
  });
}

function syncUnifiedStaffModalUi(fromRoleChange = false) {
  const roleSel = document.getElementById('st-rbac-role');
  const role = String(roleSel?.value || 'RN').toUpperCase();
  const isPureAdmin = (role === 'ADMIN' || role === 'SUPER_ADMIN') && !document.getElementById('st-id')?.value.trim();
  const clinicalSec = document.getElementById('st-clinical-section');
  const abacWrap = document.getElementById('st-abac-scope-wrap');
  const lnameEl = document.getElementById('st-lname');
  const lnameReq = document.getElementById('st-lname-req');
  const typeEl = document.getElementById('st-type');
  const ladderEl = document.getElementById('st-ladder');
  const prefixEl = document.getElementById('st-prefix');

  if (clinicalSec) clinicalSec.style.display = isPureAdmin ? 'none' : 'flex';
  if (abacWrap) abacWrap.style.display = role === 'HEAD_NURSE' ? 'flex' : 'none';
  if (lnameEl) lnameEl.required = !isPureAdmin;
  if (lnameReq) lnameReq.style.display = isPureAdmin ? 'none' : '';

  if (isPureAdmin) {
    if (fromRoleChange && prefixEl && (prefixEl.value === 'พว.' || prefixEl.value === 'ผช.')) {
      prefixEl.value = '';
    }
    return;
  }

  if (fromRoleChange && typeEl) {
    if (role === 'PN') {
      typeEl.value = 'PN';
      if (ladderEl && !['PN1', 'PN2'].includes(ladderEl.value)) ladderEl.value = 'PN1';
      if (prefixEl && (prefixEl.value === 'พว.' || !prefixEl.value)) prefixEl.value = 'ผช.';
    } else if (role === 'HEAD_NURSE') {
      typeEl.value = 'RN';
      if (ladderEl) ladderEl.value = 'HEAD';
      if (prefixEl && (prefixEl.value === 'ผช.' || !prefixEl.value)) prefixEl.value = 'พว.';
    } else {
      typeEl.value = 'RN';
      if (ladderEl && ['PN1', 'PN2', 'HEAD'].includes(ladderEl.value)) ladderEl.value = 'N2';
      if (prefixEl && (prefixEl.value === 'ผช.' || !prefixEl.value)) prefixEl.value = 'พว.';
    }
  }
  toggleRnLicenseVisibility();
}

function splitDisplayNameParts(displayName, defaultPrefix = '') {
  const raw = String(displayName || '').trim();
  const knownPrefixes = [
    'ว่าที่ ร.ต.', 'ผศ.ดร.', 'รศ.ดร.', 'ศ.ดร.', 'นางสาว', 'น.ส.',
    'พว.', 'ผช.', 'ด.ร.', 'ดร.', 'นพ.', 'พญ.', 'ทพญ.', 'ทพ.',
    'ภญ.', 'ภก.', 'ผศ.', 'รศ.', 'ศ.', 'นาย', 'นาง', 'คุณ',
    'Mr.', 'Mrs.', 'Ms.', 'Dr.'
  ];
  let prefix = defaultPrefix;
  let body = raw;
  let matched = false;
  for (const p of knownPrefixes) {
    if (raw.startsWith(p)) {
      prefix = p;
      body = raw.slice(p.length).trim();
      matched = true;
      break;
    }
  }
  if (!matched) {
    // Fallback: รองรับคำนำหน้าแบบตัวย่อมีจุด เช่น พ.ต.อ. หรือ วท.บ. ที่ติดหน้าชื่อ
    const abbrMatch = raw.match(/^((?:[ก-ฮA-Za-z]{1,6}\.)+)(?:\s*(.+))$/);
    if (abbrMatch && abbrMatch[2]) {
      prefix = abbrMatch[1].trim();
      body = abbrMatch[2].trim();
    }
  }
  const parts = body.split(/\s+/).filter(Boolean);
  return {
    prefix,
    first_name: parts[0] || body || '',
    last_name: parts.slice(1).join(' ')
  };
}

function setUnifiedStaffStatusToggle(isActive, { disabled = false, title = '' } = {}) {
  const hiddenEl = document.getElementById('st-is-active');
  const btnEl = document.getElementById('btn-st-status-toggle');
  const activeBool = Boolean(isActive);
  if (hiddenEl) hiddenEl.value = activeBool ? 'true' : 'false';
  if (btnEl) {
    btnEl.classList.toggle('is-active', activeBool);
    btnEl.classList.toggle('is-inactive', !activeBool);
    btnEl.disabled = Boolean(disabled);
    btnEl.setAttribute('aria-pressed', activeBool ? 'true' : 'false');
    btnEl.innerHTML = `<span class="status-dot"></span>${activeBool ? 'Active' : 'Inactive'}`;
    btnEl.title = title || (activeBool
      ? 'สถานะ Active (คลิกเพื่อเปลี่ยนเป็น Inactive)'
      : 'สถานะ Inactive (คลิกเพื่อเปิดใช้งาน Active)');
  }
}

function openUnifiedStaffAccountModal({ staff = null, authUser = null, defaultRole = 'RN', isSelfProfile = false } = {}) {
  applyRoleOptionPermissions();
  const isEdit = Boolean(staff || authUser);
  const resolvedRole = String(
    authUser?.rbac_role || staff?.rbac_role || staff?.system_role || (staff?.staff_type === 'PN' ? 'PN' : defaultRole)
  ).toUpperCase();
  const normalizedRole = resolvedRole === 'NURSE' ? 'RN' : resolvedRole;

  const titleEl = document.getElementById('modal-staff-title');
  const submitBtn = document.getElementById('btn-st-submit');
  if (titleEl) {
    if (isSelfProfile) {
      titleEl.textContent = `โปรไฟล์ของฉัน (${authUser?.username || staff?.username || ''})`;
    } else {
      titleEl.textContent = isEdit
        ? `แก้ไขบุคลากร & บัญชีผู้ใช้ (${authUser?.username || staff?.username || staff?.staff_id || ''})`
        : 'เพิ่มบุคลากร & บัญชีผู้ใช้งานใหม่ (RN / PN / RBAC)';
    }
  }
  if (submitBtn) {
    submitBtn.textContent = isSelfProfile
      ? 'บันทึกโปรไฟล์ของฉัน'
      : (isEdit ? 'อัปเดตข้อมูลบุคลากร & บัญชีผู้ใช้' : 'บันทึกข้อมูลบุคลากร & บัญชีผู้ใช้');
  }

  document.getElementById('st-id').value = staff?.staff_id || '';
  document.getElementById('st-auth-id').value = authUser?.auth_id || staff?.auth_id || '';

  const targetAuthId = authUser?.auth_id || staff?.auth_id || '';
  const isSelfAccount = Boolean(state.currentUser?.auth_id && targetAuthId && state.currentUser.auth_id === targetAuthId);
  const initialIsActive = authUser?.is_active !== undefined
    ? Boolean(authUser.is_active)
    : (staff?.auth_is_active !== undefined
      ? Boolean(staff.auth_is_active)
      : (staff?.status ? String(staff.status).toUpperCase() === 'ACTIVE' : true));
  const cannotToggleTarget = isSelfAccount || (normalizedRole === 'SUPER_ADMIN' && state.currentUser?.rbac_role !== 'SUPER_ADMIN');
  setUnifiedStaffStatusToggle(initialIsActive, {
    disabled: cannotToggleTarget,
    title: isSelfAccount
      ? 'ไม่สามารถปิดการใช้งานบัญชีของตนเองที่กำลังล็อกอินอยู่ได้'
      : (cannotToggleTarget ? 'เฉพาะ SUPER_ADMIN เท่านั้นที่ปรับสถานะบัญชี SUPER_ADMIN ได้' : '')
  });

  const roleSel = document.getElementById('st-rbac-role');
  if (roleSel) {
    roleSel.value = normalizedRole;
    roleSel.disabled = Boolean(isSelfProfile || isSelfAccount);
  }

  const unameEl = document.getElementById('st-username');
  if (unameEl) unameEl.value = authUser?.username || staff?.username || (staff?.employee_code ? String(staff.employee_code).toLowerCase() : '');

  const pwdEl = document.getElementById('st-password');
  const pwdLbl = document.getElementById('st-password-label');
  const hasExistingPwd = Boolean(authUser?.has_password || staff?.has_password || isEdit);
  if (pwdEl) {
    pwdEl.value = '';
    pwdEl.required = !isEdit;
    pwdEl.placeholder = isEdit ? 'เว้นว่างหากไม่เปลี่ยนรหัสผ่าน' : 'อย่างน้อย 4 ตัวอักษร';
  }
  if (pwdLbl) {
    pwdLbl.innerHTML = isEdit
      ? 'รหัสผ่านใหม่ (ไม่บังคับ)'
      : 'รหัสผ่าน <span class="req-star">*</span>';
  }

  const pinEl = document.getElementById('st-pin');
  if (pinEl) {
    pinEl.value = '';
    pinEl.placeholder = isEdit ? 'เว้นว่างหากไม่เปลี่ยน PIN' : 'เช่น 1234 (ไม่บังคับ)';
  }

  const scope = Array.isArray(authUser?.abac_unit_scope)
    ? authUser.abac_unit_scope
    : (Array.isArray(staff?.abac_unit_scope) ? staff.abac_unit_scope : []);
  renderAbacUnitScopeCheckboxes(scope);

  if (staff) {
    document.getElementById('st-type').value = staff.staff_type || (normalizedRole === 'PN' ? 'PN' : 'RN');
    document.getElementById('st-ladder').value = staff.clinical_ladder || (normalizedRole === 'PN' ? 'PN1' : 'N2');
    document.getElementById('st-prefix').value = staff.prefix ?? '';
    document.getElementById('st-fname').value = staff.first_name || '';
    document.getElementById('st-lname').value = staff.last_name || '';
    const nickEl = document.getElementById('st-nickname');
    if (nickEl) nickEl.value = staff.nickname || '';
    document.getElementById('st-empcode').value = staff.employee_code || '';
    document.getElementById('st-phone').value = staff.phone || '';
    document.getElementById('st-float').checked = Boolean(staff.is_float_pool);
    setStaffModalSkills(staff.skills || []);
  } else if (authUser) {
    const isAdminOnly = normalizedRole === 'ADMIN' || normalizedRole === 'SUPER_ADMIN';
    const parts = splitDisplayNameParts(authUser.display_name || authUser.username, isAdminOnly ? '' : (normalizedRole === 'PN' ? 'ผช.' : 'พว.'));
    document.getElementById('st-type').value = normalizedRole === 'PN' ? 'PN' : 'RN';
    document.getElementById('st-ladder').value = normalizedRole === 'HEAD_NURSE' ? 'HEAD' : (normalizedRole === 'PN' ? 'PN1' : 'N2');
    document.getElementById('st-prefix').value = parts.prefix;
    document.getElementById('st-fname').value = parts.first_name;
    document.getElementById('st-lname').value = parts.last_name;
    const nickEl = document.getElementById('st-nickname');
    if (nickEl) nickEl.value = '';
    document.getElementById('st-empcode').value = String(authUser.username || '').toUpperCase();
    document.getElementById('st-phone').value = '';
    document.getElementById('st-float').checked = false;
    setStaffModalSkills([]);
  } else {
    document.getElementById('st-type').value = normalizedRole === 'PN' ? 'PN' : 'RN';
    document.getElementById('st-ladder').value = normalizedRole === 'HEAD_NURSE' ? 'HEAD' : (normalizedRole === 'PN' ? 'PN1' : 'N2');
    document.getElementById('st-prefix').value = normalizedRole === 'PN' ? 'ผช.' : (normalizedRole === 'ADMIN' || normalizedRole === 'SUPER_ADMIN' ? '' : 'พว.');
    document.getElementById('st-fname').value = '';
    document.getElementById('st-lname').value = '';
    const nickEl = document.getElementById('st-nickname');
    if (nickEl) nickEl.value = '';
    document.getElementById('st-empcode').value = '';
    document.getElementById('st-phone').value = '';
    document.getElementById('st-float').checked = false;
    setStaffModalSkills([]);
  }

  syncUnifiedStaffModalUi(false);
  document.getElementById('modal-staff').style.display = 'flex';
}

window.openEditStaffModal = function (staffId) {
  const st = state.rosterData?.allPoolStaff?.find(x => x.staff_id === staffId)
    || state.rosterData?.inactivePoolStaff?.find(x => x.staff_id === staffId)
    || state.rosterData?.allUnitStaff?.find(x => x.staff_id === staffId);
  if (!st) return;
  const linkedAuth = (state.adminUsersList || []).find(u => u.staff_id === staffId) || null;
  openUnifiedStaffAccountModal({ staff: st, authUser: linkedAuth });
};

function toggleRnLicenseVisibility() {
  const type = document.getElementById('st-type').value;
  const grp = document.getElementById('rn-license-group');
  const prefixEl = document.getElementById('st-prefix');
  const ladderEl = document.getElementById('st-ladder');
  const roleEl = document.getElementById('st-rbac-role');
  if (type === 'PN') {
    if (grp) grp.style.display = 'none';
    if (prefixEl.value === 'พว.') prefixEl.value = 'ผช.';
    if (!['PN1', 'PN2'].includes(ladderEl.value)) ladderEl.value = 'PN1';
    if (roleEl && roleEl.value === 'RN') roleEl.value = 'PN';
  } else {
    if (grp) grp.style.display = 'grid';
    if (prefixEl.value === 'ผช.') prefixEl.value = 'พว.';
    if (['PN1', 'PN2'].includes(ladderEl.value)) ladderEl.value = 'N2';
    if (roleEl && roleEl.value === 'PN') roleEl.value = 'RN';
  }
  renderSkillsMultiSelect();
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

// ==================== EVENT BINDINGS ====================
function bindEvents() {
  if (state._eventsBound) return;
  state._eventsBound = true;
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      switchMainTab(btn.dataset.tab);
    });
  });

  const appShell = document.getElementById('app-shell');
  const btnCollapseUnits = document.getElementById('btn-collapse-units');
  const toggleUnitsDrawer = () => {
    if (!appShell) return;
    const isCollapsed = appShell.classList.toggle('units-collapsed');
    if (btnCollapseUnits) {
      btnCollapseUnits.textContent = isCollapsed ? '›' : '‹';
      btnCollapseUnits.title = isCollapsed ? 'ขยายแถบเมนู (ศูนย์ควบคุมและรายชื่อแผนก)' : 'ย่อแถบเมนูเพื่อขยายตาราง';
    }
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
    if (state.maxAllowedMonth && e.target.value > state.maxAllowedMonth) {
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
    if (delta > 0 && state.maxAllowedMonth && nextMonthStr > state.maxAllowedMonth) {
      showToast(buildAdvanceLimitToastMessage(nextMonthStr), 'error');
      return;
    }
    state.currentMonth = nextMonthStr;
    document.getElementById('input-month').value = state.currentMonth;
    await refreshAllCurrentUnitViews();
  };
  document.getElementById('btn-prev-month').addEventListener('click', () => shiftMonth(-1));
  document.getElementById('btn-next-month').addEventListener('click', () => shiftMonth(1));
  document.getElementById('btn-toggle-lookback')?.addEventListener('click', () => {
    state.showLookbackDays = !state.showLookbackDays;
    try {
      localStorage.setItem('snr_show_lookback_days', state.showLookbackDays ? '1' : '0');
    } catch (e) { /* ignore */ }
    renderRosterMatrix();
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
  document.getElementById('btn-sim-approve-in-quota')?.addEventListener('click', async () => {
    const sim = state.rosterData?.pendingSimulation || {};
    const inQ = Number(sim.inQuotaRequests || 0);
    if (inQ <= 0) {
      showToast('ไม่มีคำขอในโควตาที่รออนุมัติในเดือนนี้', 'warning');
      return;
    }
    const ok = window.confirm(
      `ยืนยันอนุมัติคำขอที่อยู่ในโควตาทั้งหมด (${inQ} รายการ) ของเดือน ${formatMonthMMYYYY(state.currentMonth)} ลงตารางเวรจริงตามลำดับคิว FIFO หรือไม่?\n`
      + `(รายการที่เกินโควตา/คิวสำรองจะยังคงสถานะรออนุมัติไว้เช่นเดิม)`
    );
    if (!ok) return;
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
      showToast(`✅ อนุมัติคำขอลงตารางจริงสำเร็จ ${res.approvedCount} รายการ${res.skippedCount > 0 ? ` (ข้ามคิวสำรอง/เกินเกณฑ์ ${res.skippedCount} รายการ)` : ''}`, 'success');
      await refreshAllCurrentUnitViews();
    } catch (err) {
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

  document.getElementById('btn-publish-roster').addEventListener('click', async () => {
    try {
      const res = await api('/api/roster/publish', {
        method: 'POST',
        body: JSON.stringify({ unitId: state.currentUnitId, month: state.currentMonth })
      });
      state.rosterData = res;
      renderTopKpis();
      renderSafetyBanner();
      showToast('✅ อนุมัติและประกาศใช้ตารางเวรอย่างเป็นทางการเรียบร้อยแล้ว', 'success');
      await loadAuditLogs();
    } catch (err) {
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

  // Tab 3 Request Form
  syncSwapRequestTypeFields();
  document.getElementById('swap-req-type').addEventListener('change', syncSwapRequestTypeFields);
  document.getElementById('swap-requester-id').addEventListener('change', () => {
    syncSwapTargetPeers();
    renderRequesterInlineQuota();
    renderDateShiftQuotaBar();
  });
  document.getElementById('swap-requester-date').addEventListener('change', (e) => {
    const endEl = document.getElementById('swap-requester-end-date');
    if (endEl && (!endEl.value || endEl.value < e.target.value)) {
      endEl.value = e.target.value;
    }
    updateOffRangeHint();
    renderDateShiftQuotaBar();
  });
  document.getElementById('swap-requester-end-date').addEventListener('change', updateOffRangeHint);

  document.getElementById('swap-filter-unit')?.addEventListener('change', renderSwapsListView);
  document.getElementById('aa-enabled-toggle')?.addEventListener('change', saveAutoApprovePolicyFromUi);
  document.getElementById('aa-dn-guard')?.addEventListener('change', (e) => {
    const spreadEl = document.getElementById('aa-max-dn-spread');
    if (spreadEl) spreadEl.disabled = !e.target.checked;
  });
  document.getElementById('btn-save-auto-approve-policy')?.addEventListener('click', saveAutoApprovePolicyFromUi);

  document.getElementById('form-swap-request').addEventListener('submit', async (e) => {
    e.preventDefault();
    const reqType = document.getElementById('swap-req-type').value;
    const startD = document.getElementById('swap-requester-date').value;
    const endD = reqType === 'PRE_OFF_REQUEST'
      ? (document.getElementById('swap-requester-end-date').value || startD)
      : startD;

    let shiftCode = 'D';
    if (reqType === 'PRE_OFF_REQUEST') shiftCode = document.getElementById('swap-leave-code').value;
    else if (reqType === 'SHIFT_BOOKING') shiftCode = document.getElementById('swap-book-shift-code').value;

    const reqStaffId = document.getElementById('swap-requester-id').value;
    const poolList = state.rosterData?.allPoolStaff || state.rosterData?.staff || [];
    const reqStaff = poolList.find(s => s.staff_id === reqStaffId);
    const resolvedUnitId = reqStaff?.assigned_units?.[0] || reqStaff?.primary_unit_id || '';
    if (!resolvedUnitId) {
      showToast('กรุณาเลือกพยาบาลเข้าแผนก (Ward) ก่อนยื่นคำขอจองเวร/ขอหยุด', 'warning');
      return;
    }

    const payload = {
      unit_id: resolvedUnitId,
      request_type: reqType,
      requester_staff_id: reqStaffId,
      requester_date: startD,
      requester_end_date: endD,
      requester_shift_code: shiftCode,
      target_staff_id: reqType === 'SWAP' ? document.getElementById('swap-target-id').value : null,
      target_date: reqType === 'SWAP' ? document.getElementById('swap-target-date').value : null,
      reason: document.getElementById('swap-reason').value
    };
    try {
      const res = await api('/api/swaps', { method: 'POST', body: JSON.stringify(payload) });
      document.getElementById('swap-reason').value = '';
      if (res?.autoApproved) {
        showToast('อนุมัติคำขออัตโนมัติและลงตารางเวรเรียบร้อยแล้ว!', 'success');
        await refreshAllCurrentUnitViews();
      } else if (res?.autoApproveInfo?.defer_code === 'DN_FAIRNESS_GUARD_PENDING') {
        showToast(`ส่งคำขอเข้าคิวรอหัวหน้าพิจารณา: ${res.autoApproveInfo.defer_reason_th}`, 'warning');
        await loadSwapsList();
        await loadAuditLogs();
      } else {
        showToast('ส่งคำขอเข้าสู่ระบบเรียบร้อยแล้ว รอหัวหน้าพยาบาลพิจารณาอนุมัติ', 'success');
        await loadSwapsList();
        await loadAuditLogs();
      }
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

  const staffFilterWrap = document.getElementById('staff-type-filter-group');
  const staffFilterToggleBtn = document.getElementById('btn-staff-filter-toggle');
  const closeStaffFilterMenu = () => {
    if (!staffFilterWrap) return;
    staffFilterWrap.classList.remove('open');
    if (staffFilterToggleBtn) staffFilterToggleBtn.setAttribute('aria-expanded', 'false');
  };

  if (staffFilterToggleBtn && staffFilterWrap) {
    staffFilterToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !staffFilterWrap.classList.contains('open');
      staffFilterWrap.classList.toggle('open', willOpen);
      staffFilterToggleBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
    document.addEventListener('click', (e) => {
      if (!staffFilterWrap.contains(e.target)) closeStaffFilterMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeStaffFilterMenu();
    });
  }

  document.querySelectorAll('[data-staff-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.staffTypeFilter = btn.dataset.staffFilter || 'ALL';
      syncStaffFilterTriggerUi();
      closeStaffFilterMenu();
      renderStaffPayrollTable();
    });
  });

  const staffSearchInput = document.getElementById('staff-directory-search');
  const staffSearchClearBtn = document.getElementById('btn-clear-staff-search');
  if (staffSearchInput) {
    const syncStaffSearch = () => {
      state.staffSearchQuery = staffSearchInput.value || '';
      if (staffSearchClearBtn) staffSearchClearBtn.hidden = !state.staffSearchQuery.trim();
      renderStaffPayrollTable();
    };
    staffSearchInput.addEventListener('input', syncStaffSearch);
    staffSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && staffSearchInput.value) {
        staffSearchInput.value = '';
        syncStaffSearch();
      }
    });
    if (staffSearchClearBtn) {
      staffSearchClearBtn.addEventListener('click', () => {
        staffSearchInput.value = '';
        syncStaffSearch();
        staffSearchInput.focus();
      });
    }
  }

  const COMP_GUIDE_COLLAPSE_KEY = 'snr_comp_formula_guide_collapsed';
  function applyCompGuideCollapseState(isCollapsed) {
    const card = document.getElementById('comp-formula-guide-card');
    const btn = document.getElementById('btn-toggle-comp-guide');
    if (!card || !btn) return;
    card.classList.toggle('is-collapsed', Boolean(isCollapsed));
    btn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    btn.title = isCollapsed ? 'ขยายคำอธิบายสูตรการคำนวณค่าตอบแทน' : 'ย่อคำอธิบายสูตรการคำนวณค่าตอบแทน';
  }
  applyCompGuideCollapseState(localStorage.getItem(COMP_GUIDE_COLLAPSE_KEY) === '1');
  document.getElementById('btn-toggle-comp-guide')?.addEventListener('click', () => {
    const card = document.getElementById('comp-formula-guide-card');
    const nextCollapsed = !card?.classList.contains('is-collapsed');
    localStorage.setItem(COMP_GUIDE_COLLAPSE_KEY, nextCollapsed ? '1' : '0');
    applyCompGuideCollapseState(nextCollapsed);
  });

  // Tab 4 Bulk Quota Buttons & Shortcut to Master Units
  const adjustWholeUnitQuota = async (delta) => {
    const targetRuleUnitId = state.ruleSelectedUnitId || state.currentUnitId;
    try {
      const res = await api('/api/quotas/adjust', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: targetRuleUnitId,
          month: state.currentMonth,
          apply_all_staff: true,
          delta
        })
      });
      if (targetRuleUnitId === state.currentUnitId) {
        state.rosterData = res;
        renderTopKpis();
        renderSafetyBanner();
        renderRosterMatrix();
      }
      await refreshAllCurrentUnitViews();
      showToast(`ปรับโควตาวันหยุดของบุคลากรทุกคนประจำเดือน ${state.currentMonth} (${delta > 0 ? `+${delta}` : delta} วัน) เรียบร้อย`, 'success');
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  };
  document.getElementById('btn-unit-quota-minus')?.addEventListener('click', () => adjustWholeUnitQuota(-1));
  document.getElementById('btn-unit-quota-plus')?.addEventListener('click', () => adjustWholeUnitQuota(1));
  document.getElementById('btn-unit-quota-sync')?.addEventListener('click', () => {
    const targetRuleUnitId = state.ruleSelectedUnitId || state.currentUnitId;
    window.syncUnitOffQuotaFromShifts(targetRuleUnitId);
  });
  document.getElementById('btn-goto-units-master-from-staff')?.addEventListener('click', () => {
    switchMainTab('units-master');
  });

  document.getElementById('btn-goto-comp-master')?.addEventListener('click', () => {
    switchMainTab('shift-master');
    setTimeout(() => {
      document.getElementById('card-compensation-master')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  });

  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.close === 'modal-staff') closeSkillsDropdown();
      document.getElementById(btn.dataset.close).style.display = 'none';
    });
  });

  // Multi-Select Dropdown + Tag Chips สำหรับทักษะเฉพาะทาง (#st-skills-multiselect)
  const skillsWrap = document.getElementById('st-skills-multiselect');
  const skillsControl = document.getElementById('st-skills-control');
  const skillsDropdown = document.getElementById('st-skills-dropdown');
  const skillsSearch = document.getElementById('st-skills-search');
  const skillsOptions = document.getElementById('st-skills-options');
  const skillsClearBtn = document.getElementById('st-skills-clear-all');
  const skillsDoneBtn = document.getElementById('st-skills-done-btn');

  if (skillsControl) {
    skillsControl.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('[data-remove-skill]');
      if (removeBtn) {
        e.stopPropagation();
        toggleSkillSelection(removeBtn.dataset.removeSkill, false);
        return;
      }
      const isOpen = skillsDropdown && skillsDropdown.style.display !== 'none';
      if (isOpen) closeSkillsDropdown();
      else openSkillsDropdown();
    });
    skillsControl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target.closest('[data-remove-skill]')) return;
        e.preventDefault();
        const isOpen = skillsDropdown && skillsDropdown.style.display !== 'none';
        if (isOpen) closeSkillsDropdown();
        else openSkillsDropdown();
      } else if (e.key === 'Escape') {
        closeSkillsDropdown();
      }
    });
  }

  if (skillsSearch) {
    skillsSearch.addEventListener('input', () => {
      renderSkillsMultiSelect();
    });
    skillsSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const q = skillsSearch.value.trim();
        if (q) addOrSelectSkillTag(q);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeSkillsDropdown();
      }
    });
  }

  if (skillsOptions) {
    skillsOptions.addEventListener('change', (e) => {
      const chk = e.target.closest('input[data-skill-opt]');
      if (!chk) return;
      toggleSkillSelection(chk.dataset.skillOpt, chk.checked);
    });
    skillsOptions.addEventListener('click', (e) => {
      const addBtn = e.target.closest('[data-add-custom-skill]');
      if (!addBtn) return;
      e.stopPropagation();
      addOrSelectSkillTag(addBtn.dataset.addCustomSkill);
    });
  }

  if (skillsClearBtn) {
    skillsClearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.selectedStaffSkills = [];
      renderSkillsMultiSelect();
    });
  }

  if (skillsDoneBtn) {
    skillsDoneBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeSkillsDropdown();
    });
  }

  document.addEventListener('click', (e) => {
    if (skillsWrap && skillsDropdown && skillsDropdown.style.display !== 'none') {
      if (!skillsWrap.contains(e.target)) {
        closeSkillsDropdown();
      }
    }
  });

  document.getElementById('st-type')?.addEventListener('change', toggleRnLicenseVisibility);
  document.getElementById('st-rbac-role')?.addEventListener('change', () => syncUnifiedStaffModalUi(true));
  document.getElementById('btn-st-status-toggle')?.addEventListener('click', () => {
    const btn = document.getElementById('btn-st-status-toggle');
    if (btn?.disabled) return;
    const curActive = document.getElementById('st-is-active')?.value !== 'false';
    setUnifiedStaffStatusToggle(!curActive);
  });
  document.getElementById('btn-open-add-staff')?.addEventListener('click', () => {
    openUnifiedStaffAccountModal({ defaultRole: 'RN' });
  });
  document.getElementById('btn-admin-open-unified-create')?.addEventListener('click', () => {
    openUnifiedStaffAccountModal({ defaultRole: 'RN' });
  });

  document.getElementById('form-staff-modal')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const existingStaffId = document.getElementById('st-id')?.value.trim() || '';
    const existingAuthId = document.getElementById('st-auth-id')?.value.trim() || '';
    const rbacRole = String(document.getElementById('st-rbac-role')?.value || 'RN').toUpperCase();
    const username = String(document.getElementById('st-username')?.value || '').trim().toLowerCase();
    const password = String(document.getElementById('st-password')?.value || '').trim();
    const pin = String(document.getElementById('st-pin')?.value || '').trim();
    const prefix = String(document.getElementById('st-prefix')?.value || '').trim();
    const firstName = String(document.getElementById('st-fname')?.value || '').trim();
    const lastName = String(document.getElementById('st-lname')?.value || '').trim();
    const nickname = String(document.getElementById('st-nickname')?.value || '').trim();
    const isActiveVal = document.getElementById('st-is-active')?.value !== 'false';
    const isPureAdmin = (rbacRole === 'ADMIN' || rbacRole === 'SUPER_ADMIN') && !existingStaffId;

    if (!existingStaffId && !existingAuthId && !password) {
      showToast('กรุณากรอกรหัสผ่านสำหรับบัญชีผู้ใช้งานใหม่', 'error');
      return;
    }

    try {
      let savedAuthData = null;
      if (isPureAdmin) {
        const displayName = `${prefix}${firstName} ${lastName}`.trim() || username;
        const savedRes = await api('/api/auth/users', {
          method: 'POST',
          body: JSON.stringify({
            auth_id: existingAuthId || undefined,
            display_name: displayName,
            username,
            password: password || undefined,
            pin: pin || undefined,
            rbac_role: rbacRole,
            abac_unit_scope: [],
            is_active: isActiveVal
          })
        });
        savedAuthData = savedRes.data || null;
      } else {
        const staffTypeVal = document.getElementById('st-type').value;
        const abacScope = rbacRole === 'HEAD_NURSE' ? getSelectedAbacUnitScope() : [];
        const payload = {
          staff_id: existingStaffId || undefined,
          auth_id: existingAuthId || undefined,
          username: username || undefined,
          password: password || undefined,
          pin: pin || undefined,
          rbac_role: rbacRole,
          abac_unit_scope: abacScope,
          staff_type: staffTypeVal,
          clinical_ladder: document.getElementById('st-ladder').value,
          prefix,
          first_name: firstName,
          last_name: lastName,
          nickname,
          employee_code: document.getElementById('st-empcode').value.trim(),
          phone: document.getElementById('st-phone').value.trim(),
          skills: Array.isArray(state.selectedStaffSkills) ? [...state.selectedStaffSkills] : [],
          is_float_pool: document.getElementById('st-float').checked,
          is_active: isActiveVal,
          status: isActiveVal ? 'ACTIVE' : 'INACTIVE'
        };
        const url = existingStaffId ? `/api/staff/${encodeURIComponent(existingStaffId)}` : '/api/staff';
        const method = existingStaffId ? 'PUT' : 'POST';
        const savedRes = await api(url, { method, body: JSON.stringify(payload) });
        if (savedRes.data && state.currentUser?.auth_id && savedRes.data.auth_id === state.currentUser.auth_id) {
          savedAuthData = {
            ...state.currentUser,
            display_name: savedRes.data.full_name || state.currentUser.display_name,
            username: savedRes.data.username || state.currentUser.username,
            rbac_role: savedRes.data.rbac_role || state.currentUser.rbac_role
          };
        }
      }

      if (savedAuthData && state.currentUser?.auth_id === savedAuthData.auth_id) {
        state.currentUser = savedAuthData;
        renderLoggedInUserBadge();
      }

      closeSkillsDropdown();
      document.getElementById('modal-staff').style.display = 'none';
      showToast(
        (existingStaffId || existingAuthId)
          ? '💾 อัปเดตข้อมูลบุคลากรและบัญชีผู้ใช้เรียบร้อยแล้ว'
          : '💾 บันทึกข้อมูลบุคลากรและบัญชีผู้ใช้เรียบร้อยแล้ว',
        'success'
      );

      // อัปเดตตารางบัญชีผู้ใช้ทันทีหากหน้าต่างตั้งค่าระบบเปิดอยู่
      const adminModal = document.getElementById('modal-admin-accounts');
      if (adminModal && adminModal.style.display !== 'none') {
        const usersRes = await api('/api/auth/users');
        renderAdminUsersTable(usersRes.data || []);
      }
      if (state.currentUnitId) await refreshAllCurrentUnitViews();
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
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

  document.getElementById('btn-assign-unit-staff-top')?.addEventListener('click', openAssignUnitStaffModal);
  document.getElementById('assign-staff-search')?.addEventListener('input', renderAssignStaffChecklist);
  document.getElementById('btn-assign-select-all')?.addEventListener('click', () => {
    const checkboxes = document.querySelectorAll('#assign-staff-list input[type="checkbox"]:not(:disabled)');
    checkboxes.forEach(cb => {
      cb.checked = true;
      state.assignSelectedIds.add(cb.value);
      cb.closest('.assign-staff-item')?.classList.add('is-selected');
    });
    updateAssignSelectedCount();
  });
  document.getElementById('btn-assign-clear-all')?.addEventListener('click', () => {
    const checkboxes = document.querySelectorAll('#assign-staff-list input[type="checkbox"]:not(:disabled)');
    checkboxes.forEach(cb => {
      cb.checked = false;
      state.assignSelectedIds.delete(cb.value);
      cb.closest('.assign-staff-item')?.classList.remove('is-selected');
    });
    updateAssignSelectedCount();
  });
  document.getElementById('form-assign-unit-staff')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.currentUnitId) return;
    try {
      await api(`/api/units/${encodeURIComponent(state.currentUnitId)}/staff`, {
        method: 'PUT',
        body: JSON.stringify({
          staff_ids: [...state.assignSelectedIds],
          month: state.currentMonth
        })
      });
      document.getElementById('modal-assign-unit-staff').style.display = 'none';
      await refreshAllCurrentUnitViews();
      showToast('บันทึกรายชื่อพยาบาลเข้า Ward เรียบร้อยแล้ว', 'success');
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

  document.getElementById('swap-reject-reason-chips')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-swap-reject-reason]');
    if (!chip) return;
    const noteEl = document.getElementById('swap-reject-note');
    if (noteEl) {
      noteEl.value = chip.dataset.swapRejectReason || '';
      noteEl.focus();
    }
  });

  document.getElementById('form-swap-reject')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const swapId = document.getElementById('swap-reject-id')?.value.trim() || '';
    const noteEl = document.getElementById('swap-reject-note');
    const note = noteEl ? noteEl.value.trim() : '';
    if (!swapId) return;
    if (!note) {
      showToast('กรุณากรอกเหตุผลที่ปฏิเสธเพื่อตอบกลับผู้สร้างคำขอ', 'warn');
      noteEl?.focus();
      return;
    }
    const submitBtn = document.getElementById('btn-swap-reject-submit');
    if (submitBtn) submitBtn.disabled = true;
    try {
      await window.reviewSwap(swapId, 'REJECTED', note);
      document.getElementById('modal-swap-reject').style.display = 'none';
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.getElementById('btn-open-add-unit-master')?.addEventListener('click', () => {
    openUnitMasterModal(null);
  });
  document.getElementById('btn-unit-status-toggle')?.addEventListener('click', () => {
    const curVal = document.getElementById('unit-is-active')?.value === 'true';
    setUnitModalStatusToggle(!curVal);
  });
  document.getElementById('form-unit-modal').addEventListener('submit', async (e) => {
    e.preventDefault();
    const origId = document.getElementById('unit-orig-id')?.value.trim() || '';
    const unitCodeVal = document.getElementById('new-unit-code').value.trim().toUpperCase();
    const unitIdVal = origId || unitCodeVal;
    const minRnD = Number(document.getElementById('new-min-rn-d').value);
    const maxRnDEl = document.getElementById('new-max-rn-d');
    const maxRnD = maxRnDEl ? Math.max(minRnD, Number(maxRnDEl.value)) : minRnD;
    const minPnD = Number(document.getElementById('new-min-pn-d').value);
    const maxPnDEl = document.getElementById('new-max-pn-d');
    const maxPnD = maxPnDEl ? Math.max(minPnD, Number(maxPnDEl.value)) : minPnD;
    const minRnN = Number(document.getElementById('new-min-rn-n').value);
    const maxRnNEl = document.getElementById('new-max-rn-n');
    const maxRnN = maxRnNEl ? Math.max(minRnN, Number(maxRnNEl.value)) : minRnN;
    const minPnN = Number(document.getElementById('new-min-pn-n').value);
    const maxPnNEl = document.getElementById('new-max-pn-n');
    const maxPnN = maxPnNEl ? Math.max(minPnN, Number(maxPnNEl.value)) : minPnN;
    const maxConsecVal = Number(document.getElementById('new-unit-max-consecutive')?.value ?? 4);
    const maxConsecOffVal = Math.min(9, Math.max(1, Number(document.getElementById('new-unit-max-consecutive-off')?.value ?? 9)));
    const zonesRaw = String(document.getElementById('new-unit-zones')?.value || '');
    const zonesList = zonesRaw.split(',').map(z => z.trim()).filter(Boolean);
    const isActiveVal = document.getElementById('unit-is-active')?.value !== 'false';
    const payload = {
      unit_id: unitIdVal,
      unit_code: unitCodeVal,
      unit_type: document.getElementById('new-unit-type').value,
      unit_name: document.getElementById('new-unit-name').value.trim(),
      bed_or_room_count: Number(document.getElementById('new-unit-beds')?.value ?? 20),
      default_off_quota: Number(document.getElementById('new-unit-default-off')?.value ?? 15),
      zones_list: zonesList,
      min_rn_day: minRnD,
      max_rn_day: maxRnD,
      min_pn_day: minPnD,
      max_pn_day: maxPnD,
      min_rn_night: minRnN,
      max_rn_night: maxRnN,
      min_pn_night: minPnN,
      max_pn_night: maxPnN,
      quota_total_day: maxRnD + maxPnD,
      quota_total_night: maxRnN + maxPnN,
      max_consecutive_shifts: maxConsecVal,
      max_consecutive_off_days: maxConsecOffVal,
      apply_default_off_quota_month: origId ? state.currentMonth : undefined,
      apply_default_off_quota_all_staff: origId ? true : undefined,
      is_active: isActiveVal
    };
    try {
      const url = origId ? `/api/units/${encodeURIComponent(origId)}` : '/api/units';
      const method = origId ? 'PUT' : 'POST';
      const res = await api(url, { method, body: JSON.stringify(payload) });
      syncUnitsMasterState(res.units || (origId ? state.units : [...state.units, res.data]), res.allUnits);
      if (!origId && isActiveVal && res.data?.unit_id) {
        state.currentUnitId = res.data.unit_id;
        renderUnitSelectors();
      }
      document.getElementById('modal-unit').style.display = 'none';
      showToast(origId ? `อัปเดตแผนก ${res.data.unit_name} เรียบร้อยแล้ว` : `สร้างแผนก ${res.data.unit_name} เรียบร้อยแล้ว`, 'success');
      if (state.currentUnitId) await refreshAllCurrentUnitViews();
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

  // ==================== SHIFT & LEAVE MASTER (SSOT) EVENTS ====================
  document.getElementById('btn-open-add-shift-master')?.addEventListener('click', () => {
    openShiftMasterModal(null);
  });

  document.getElementById('btn-sm-status-toggle')?.addEventListener('click', () => {
    const btnEl = document.getElementById('btn-sm-status-toggle');
    if (btnEl?.disabled) return;
    const curVal = document.getElementById('sm-is-active')?.value === 'true';
    setShiftMasterStatusToggle(!curVal);
  });

  document.getElementById('sm-category')?.addEventListener('change', syncShiftMasterCategoryFields);

  document.getElementById('sm-color')?.addEventListener('input', (e) => {
    const hexLbl = document.getElementById('sm-color-hex');
    if (hexLbl) hexLbl.textContent = e.target.value;
  });

  document.getElementById('form-shift-master')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const origCode = document.getElementById('sm-orig-code').value.trim().toUpperCase();
    const code = (origCode || document.getElementById('sm-code').value).trim().toUpperCase();
    const category = document.getElementById('sm-category').value;
    const isWork = category === 'WORK';
    const payload = {
      shift_code: code,
      shift_name_th: document.getElementById('sm-name').value.trim(),
      short_label: document.getElementById('sm-short-label').value.trim() || code,
      sub_label: document.getElementById('sm-sub-label').value.trim(),
      shift_category: category,
      badge_color: document.getElementById('sm-color').value || '#0d9488',
      sort_order: Number(document.getElementById('sm-sort-order').value || 10),
      is_active: document.getElementById('sm-is-active').value === 'true',
      start_time: isWork ? (document.getElementById('sm-start-time').value || '07:00') : null,
      end_time: isWork ? (document.getElementById('sm-end-time').value || '19:00') : null,
      hours_count: isWork ? Number(document.getElementById('sm-hours').value || 12) : 0,
      is_overnight: isWork ? document.getElementById('sm-overnight').checked : false
    };
    try {
      const url = origCode ? `/api/shifts/${encodeURIComponent(origCode)}` : '/api/shifts';
      const method = origCode ? 'PUT' : 'POST';
      const res = await api(url, { method, body: JSON.stringify(payload) });
      document.getElementById('modal-shift-master').style.display = 'none';
      syncShiftMasterState(res.shifts || state.shifts, res.allShifts || state.allShifts);
      showToast(`บันทึกรหัส Master [${code}] ${payload.shift_name_th} เรียบร้อยแล้ว`, 'success');
      if (state.currentUnitId) await refreshAllCurrentUnitViews();
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });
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
  if (!state.currentUnitId) {
    showToast('กรุณาสร้างหรือเลือกหอผู้ป่วยก่อนครับ', 'warning');
    return;
  }
  const modal = document.getElementById('modal-assign-unit-staff');
  if (!modal) return;
  try {
    const res = await api(`/api/units/${encodeURIComponent(state.currentUnitId)}/staff`);
    state.assignPoolStaff = res.poolStaff || [];
    state.assignSelectedIds = new Set(res.assignedStaffIds || []);
    const titleEl = document.getElementById('assign-unit-modal-title');
    if (titleEl) {
      titleEl.textContent = `เลือกพยาบาลเข้า ${res.unit?.unit_name || state.currentUnitId}`;
    }
    const searchEl = document.getElementById('assign-staff-search');
    if (searchEl) searchEl.value = '';
    renderAssignStaffChecklist();
    modal.style.display = 'flex';
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
}

function updateAssignSelectedCount() {
  const el = document.getElementById('assign-selected-count');
  if (el) el.textContent = `เลือกแล้ว ${state.assignSelectedIds?.size || 0} คน`;
}

function renderAssignStaffChecklist() {
  const listEl = document.getElementById('assign-staff-list');
  if (!listEl) return;
  const pool = state.assignPoolStaff || [];
  const q = String(document.getElementById('assign-staff-search')?.value || '').trim().toLowerCase();
  const unitNameMap = {};
  for (const u of (state.units || [])) unitNameMap[u.unit_id] = u.unit_name;

  const filtered = pool.filter(st => {
    if (!q) return true;
    return (
      String(st.full_name || '').toLowerCase().includes(q) ||
      String(st.staff_id || '').toLowerCase().includes(q) ||
      String(st.employee_code || '').toLowerCase().includes(q) ||
      String(st.staff_type || '').toLowerCase().includes(q)
    );
  });

  if (filtered.length === 0) {
    listEl.innerHTML = `<div style="text-align:center; color:#64748b; padding:24px;">ยังไม่มีรายชื่อพยาบาลในทะเบียนกลาง (สามารถเพิ่มได้ที่ปุ่ม "+ เพิ่มพยาบาล RN / ผู้ช่วย PN" หรือในเมนูจัดการบัญชีผู้ใช้งาน)</div>`;
    updateAssignSelectedCount();
    return;
  }

  listEl.innerHTML = filtered.map(st => {
    const isChecked = state.assignSelectedIds?.has(st.staff_id);
    const otherUnits = (st.assigned_units || [])
      .filter(uid => uid !== state.currentUnitId)
      .map(uid => unitNameMap[uid] || uid);
    const isLockedOther = otherUnits.length > 0 && !isChecked;
    const otherBadge = isLockedOther
      ? `<span class="assign-other-unit is-locked">อยู่แผนก: ${esc(otherUnits.join(', '))} (เลือกซ้ำไม่ได้)</span>`
      : (isChecked
        ? `<span class="assign-in-current">ประจำแผนกนี้</span>`
        : `<span class="assign-pool-free">ว่าง (เลือกได้)</span>`);
    return `
      <label class="assign-staff-item ${isChecked ? 'is-selected' : ''} ${isLockedOther ? 'is-locked-other' : ''}" ${isLockedOther ? `title="ประจำอยู่ที่แผนก ${esc(otherUnits.join(', '))} อยู่แล้ว กรุณานำออกจากแผนกเดิมก่อน"` : ''}>
        <input type="checkbox" value="${esc(st.staff_id)}" ${isChecked ? 'checked' : ''} ${isLockedOther ? 'disabled' : ''} onchange="window.onToggleAssignStaff(this)" />
        <span class="role-tag ${st.staff_type === 'RN' ? 'rn' : 'pn'}">${esc(st.staff_type)}</span>
        <span class="assign-staff-meta">
          <strong>${esc(st.full_name)}</strong>
          <small>${esc(st.employee_code || st.staff_id)} • ${esc(st.clinical_ladder)}</small>
        </span>
        ${otherBadge}
      </label>
    `;
  }).join('');
  updateAssignSelectedCount();
}

window.onToggleAssignStaff = function (checkbox) {
  if (!state.assignSelectedIds) state.assignSelectedIds = new Set();
  if (checkbox.checked) state.assignSelectedIds.add(checkbox.value);
  else state.assignSelectedIds.delete(checkbox.value);
  checkbox.closest('.assign-staff-item')?.classList.toggle('is-selected', checkbox.checked);
  updateAssignSelectedCount();
};

async function openMyProfileModal() {
  try {
    const meRes = await api('/api/auth/me');
    const meUser = meRes?.user || state.currentUser;
    if (!meUser) {
      showToast('ไม่พบข้อมูลผู้ใช้งานที่กำลังเข้าสู่ระบบ', 'error');
      return;
    }
    state.currentUser = meUser;
    renderLoggedInUserBadge();

    let linkedStaff = meUser.staff_id
      ? (state.rosterData?.allPoolStaff?.find(x => x.staff_id === meUser.staff_id)
        || state.rosterData?.allUnitStaff?.find(x => x.staff_id === meUser.staff_id)
        || null)
      : null;
    if (meUser.staff_id && !linkedStaff) {
      try {
        const res = await api('/api/staff');
        linkedStaff = (res.data || []).find(x => x.staff_id === meUser.staff_id) || null;
      } catch (e) { }
    }
    openUnifiedStaffAccountModal({ staff: linkedStaff, authUser: meUser, isSelfProfile: true });
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
}

window.openEditAdminUser = async function (authId) {
  const u = (state.adminUsersList || []).find(x => x.auth_id === authId);
  if (!u) return;
  if (u.rbac_role === 'SUPER_ADMIN' && state.currentUser?.rbac_role !== 'SUPER_ADMIN') {
    showToast('เฉพาะ SUPER_ADMIN เท่านั้นที่แก้ไขบัญชีนี้ได้', 'error');
    return;
  }
  let linkedStaff = u.staff_id
    ? (state.rosterData?.allPoolStaff?.find(x => x.staff_id === u.staff_id)
      || state.rosterData?.allUnitStaff?.find(x => x.staff_id === u.staff_id)
      || null)
    : null;
  if (u.staff_id && !linkedStaff) {
    try {
      const res = await api('/api/staff');
      linkedStaff = (res.data || []).find(x => x.staff_id === u.staff_id) || null;
    } catch (e) { }
  }
  openUnifiedStaffAccountModal({ staff: linkedStaff, authUser: u });
};

function renderAdminUsersTable(users) {
  state.adminUsersList = users || [];
  const tbody = document.getElementById('admin-users-tbody');
  if (!tbody) return;
  if (!users || users.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center" style="color:#94a3b8; padding:16px;">ยังไม่มีบัญชีผู้ใช้งาน</td></tr>`;
    return;
  }
  const isSuperAdmin = state.currentUser?.rbac_role === 'SUPER_ADMIN';
  tbody.innerHTML = users.map(u => {
    let lastTxt = '-';
    if (u.last_login_at) {
      const dt = new Date(u.last_login_at);
      if (!Number.isNaN(dt.getTime())) {
        const dPart = dt.toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', year: 'numeric' });
        const tPart = dt.toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
        lastTxt = `${dPart} ${tPart}`;
      } else {
        lastTxt = formatDateTimeDMY(u.last_login_at);
      }
    }
    const roleTagCls = (u.rbac_role === 'SUPER_ADMIN' || u.rbac_role === 'ADMIN' || u.rbac_role === 'RN')
      ? 'rn'
      : ((u.rbac_role === 'HEAD_NURSE' || u.rbac_role === 'PN') ? 'pn' : '');
    const isSelf = Boolean(state.currentUser?.auth_id && state.currentUser.auth_id === u.auth_id);
    const unlockBtn = u.is_locked
      ? `<button type="button" class="btn btn-danger btn-xs" onclick="window.unlockAuthUser('${esc(u.auth_id)}')">ปลดล็อก (${u.failed_attempts})</button>`
      : '';
    let activeControl = '';
    if (isSuperAdmin) {
      if (isSelf) {
        activeControl = `<button type="button" class="user-status-toggle is-active" disabled title="บัญชีของคุณ (กำลังใช้งานอยู่)"><span class="status-dot"></span>Active</button>`;
      } else if (u.is_active) {
        activeControl = `<button type="button" class="user-status-toggle is-active" onclick="window.toggleAuthUserStatus('${esc(u.auth_id)}', false)" title="คลิกเพื่อปิดการใช้งาน (Inactive)"><span class="status-dot"></span>Active</button>`;
      } else {
        activeControl = `<button type="button" class="user-status-toggle is-inactive" onclick="window.toggleAuthUserStatus('${esc(u.auth_id)}', true)" title="คลิกเพื่อเปิดใช้งาน (Active)"><span class="status-dot"></span>Inactive</button>`;
      }
    } else if (!u.is_locked) {
      activeControl = u.is_active
        ? `<span class="user-status-badge is-active"><span class="status-dot"></span>Active</span>`
        : `<span class="user-status-badge is-inactive"><span class="status-dot"></span>Inactive</span>`;
    }
    const statusHtml = `<div class="user-status-actions">${unlockBtn}${activeControl}</div>`;
    const canEdit = isSuperAdmin || u.rbac_role !== 'SUPER_ADMIN';
    const editBtnHtml = canEdit
      ? `<button type="button" class="btn btn-sm btn-float-blue" onclick="window.openEditAdminUser('${esc(u.auth_id)}')">แก้ไข</button>`
      : `<button type="button" class="btn btn-sm btn-outline" disabled title="เฉพาะ SUPER_ADMIN เท่านั้นที่แก้ไขได้">แก้ไข</button>`;
    return `
      <tr>
        <td><strong>${esc(u.display_name)}</strong></td>
        <td><code>${esc(u.username)}</code></td>
        <td><span class="role-tag ${roleTagCls}">${esc(u.rbac_role)}</span></td>
        <td style="font-size:12.5px;">${esc(lastTxt)}</td>
        <td class="text-center">${statusHtml}</td>
        <td class="text-center">${editBtnHtml}</td>
      </tr>
    `;
  }).join('');
}

window.toggleAuthUserStatus = async function (authId, nextActive) {
  try {
    const res = await api(`/api/auth/users/${encodeURIComponent(authId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ is_active: Boolean(nextActive) })
    });
    const usersRes = await api('/api/auth/users');
    renderAdminUsersTable(usersRes.data || []);
    if (state.currentUnitId) await refreshAllCurrentUnitViews();
    const uName = res.data?.username || authId;
    showToast(
      nextActive ? `เปิดใช้งานบัญชี ${uName} (Active) แล้ว` : `ปิดใช้งานบัญชี ${uName} (Inactive) แล้ว`,
      nextActive ? 'success' : 'warning'
    );
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

window.unlockAuthUser = async function (authId) {
  try {
    await api(`/api/auth/users/${encodeURIComponent(authId)}/unlock`, { method: 'POST', body: JSON.stringify({}) });
    const usersRes = await api('/api/auth/users');
    renderAdminUsersTable(usersRes.data || []);
    showToast('ปลดล็อกบัญชีผู้ใช้งานเรียบร้อยแล้ว', 'success');
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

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

  document.getElementById('btn-open-accounts-modal')?.addEventListener('click', openMyProfileModal);
  document.getElementById('btn-drawer-mini-profile')?.addEventListener('click', openMyProfileModal);

  document.getElementById('form-system-settings')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          hospital_name: document.getElementById('set-hospital-name').value.trim(),
          advance_booking_max_months: Number(document.getElementById('set-max-months').value || 2),
          clear_roster_password: document.getElementById('set-master-pin').value.trim() || undefined
        })
      });
      state.hospitalName = res.data.hospital_name;
      document.getElementById('hospital-title').textContent = state.hospitalName;
      document.getElementById('print-hospital-title').textContent = state.hospitalName;
      document.getElementById('set-master-pin').value = '';
      showToast('บันทึกการตั้งค่าระบบกลางเรียบร้อยแล้ว', 'success');
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });
}

window.addEventListener('DOMContentLoaded', () => {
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
    switchMainTab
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
  initDraggableRosterRulesPopover();
  initSumDetailPopover();
  initAuthGate().catch(err => {
    console.error('Auth init error:', err);
    showToast(`ไม่สามารถโหลดสถานะการเข้าสู่ระบบได้: ${err.message}`, 'error');
  });
});

// ==================== DRAGGABLE SHIFT PATTERN RULES POPOVER ====================
function initDraggableRosterRulesPopover() {
  const pop = document.getElementById('roster-rules-popover');
  const handle = document.getElementById('roster-rules-drag-handle');
  const closeBtn = document.getElementById('btn-close-roster-rules');
  if (!pop || !handle) return;

  let hasCustomPosition = false;
  let dragging = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;

  function clampPosition(left, top) {
    const rect = pop.getBoundingClientRect();
    const w = rect.width || Math.min(1080, window.innerWidth - 24);
    const h = rect.height || 220;
    const maxL = Math.max(8, window.innerWidth - w - 8);
    const maxT = Math.max(8, window.innerHeight - Math.min(h, window.innerHeight - 16) - 8);
    return {
      left: Math.min(Math.max(8, left), maxL),
      top: Math.min(Math.max(8, top), maxT)
    };
  }

  function openPopoverNear(anchorEl) {
    const isVisible = pop.style.display !== 'none';
    if (isVisible) {
      pop.style.display = 'none';
      return;
    }
    pop.style.display = 'flex';
    if (!hasCustomPosition) {
      const aRect = anchorEl ? anchorEl.getBoundingClientRect() : null;
      const pRect = pop.getBoundingClientRect();
      const rawLeft = aRect ? (aRect.right - pRect.width) : (window.innerWidth - pRect.width - 24);
      const rawTop = aRect ? (aRect.bottom + 8) : 96;
      const pos = clampPosition(rawLeft, rawTop);
      pop.style.left = `${pos.left}px`;
      pop.style.top = `${pos.top}px`;
    } else {
      const curL = parseFloat(pop.style.left) || 24;
      const curT = parseFloat(pop.style.top) || 80;
      const pos = clampPosition(curL, curT);
      pop.style.left = `${pos.left}px`;
      pop.style.top = `${pos.top}px`;
    }
  }

  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-open-roster-rules]');
    if (!trigger) return;
    e.preventDefault();
    e.stopPropagation();
    openPopoverNear(trigger);
  });

  closeBtn?.addEventListener('click', () => {
    pop.style.display = 'none';
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pop.style.display !== 'none') {
      pop.style.display = 'none';
    }
  });

  handle.addEventListener('pointerdown', (e) => {
    if (e.target.closest('#btn-close-roster-rules')) return;
    dragging = true;
    hasCustomPosition = true;
    handle.classList.add('is-dragging');
    const rect = pop.getBoundingClientRect();
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    if (handle.setPointerCapture) {
      try { handle.setPointerCapture(e.pointerId); } catch {}
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const pos = clampPosition(e.clientX - dragOffsetX, e.clientY - dragOffsetY);
    pop.style.left = `${pos.left}px`;
    pop.style.top = `${pos.top}px`;
  });

  const stopDrag = () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('is-dragging');
  };
  window.addEventListener('pointerup', stopDrag);
  window.addEventListener('pointercancel', stopDrag);

  window.addEventListener('resize', () => {
    if (pop.style.display === 'none') return;
    const curL = parseFloat(pop.style.left) || 24;
    const curT = parseFloat(pop.style.top) || 80;
    const pos = clampPosition(curL, curT);
    pop.style.left = `${pos.left}px`;
    pop.style.top = `${pos.top}px`;
  });
}

// ==================== DRAGGABLE PERSONAL SUMMARY DETAIL POPOVER (DOUBLE-CLICK RESULT CELLS) ====================
const sumDetailState = {
  staffId: '',
  focusFilter: 'HOURS',
  hasCustomPosition: false
};

function closeSumDetailPopover() {
  const pop = document.getElementById('sum-detail-popover');
  if (pop) pop.style.display = 'none';
  sumDetailState.staffId = '';
}

function renderSumDetailPopoverContent(info, focusFilter = 'HOURS') {
  const titleEl = document.getElementById('sum-detail-title');
  const bodyEl = document.getElementById('sum-detail-body');
  if (!titleEl || !bodyEl || !info) return;

  const isPn = info.staff_type === 'PN';
  const roleColor = isPn ? '#047857' : '#3730a3';
  const monthLabel = info.month ? formatThaiMonthLabel(info.month) : '';
  titleEl.innerHTML = `
    <span class="sum-pop-name">${esc(info.full_name)}</span>
    <span class="sum-pop-role" style="color:${roleColor};">${esc(info.staff_type)}${info.clinical_ladder ? ` • ${esc(info.clinical_ladder)}` : ''}</span>
    ${monthLabel ? `<span class="sum-pop-month">${esc(monthLabel)}</span>` : ''}
  `;

  const pol = getRuntimePolicy ? getRuntimePolicy() : null;
  const idealMax = Number(pol?.fairness?.idealMaxDnDiff ?? 3);
  const hardMax = Number(pol?.fairness?.hardMaxDnDiff ?? 4);
  const stdHrs = Number(info.std_monthly_hours || 0);
  const actHrs = Number(info.total_hours || 0);

  const hasSimChanges = Boolean(info.sim_active && (
    info.row_sim_count > 0 ||
    info.sim_delta_d !== 0 ||
    info.sim_delta_n !== 0 ||
    info.sim_delta_off !== 0 ||
    info.sim_delta_hours !== 0
  ));

  const dispHrs = hasSimChanges ? Number(info.sim_total_hours || 0) : actHrs;
  const dispD = hasSimChanges ? Number(info.sim_total_d || 0) : Number(info.count_d || 0);
  const dispN = hasSimChanges ? Number(info.sim_total_n || 0) : Number(info.count_n || 0);
  const dispOff = hasSimChanges ? Number(info.sim_total_off || 0) : Number(info.used_off_total || 0);
  const dispDnDiff = dispD - dispN;

  const diffHrs = dispHrs - stdHrs;
  const pct = stdHrs > 0 ? Math.min(100, Math.max(0, Math.round((dispHrs / stdHrs) * 100))) : 100;

  let hrsStatusHtml = '';
  let barClass = 'is-ok';
  if (stdHrs > 0) {
    if (diffHrs < 0) {
      barClass = 'is-short';
      hrsStatusHtml = `<span class="sum-pop-status is-short">ต่ำกว่าเกณฑ์ ขาด ${Math.abs(diffHrs)} ชม.</span>`;
    } else if (diffHrs === 0) {
      hrsStatusHtml = '<span class="sum-pop-status is-ok">ครบเกณฑ์เดือนนี้พอดี</span>';
    } else {
      barClass = 'is-over';
      hrsStatusHtml = `<span class="sum-pop-status is-ok">ครบเกณฑ์ (+${diffHrs} ชม.)</span>`;
    }
  } else {
    hrsStatusHtml = '<span class="sum-pop-status is-muted">ไม่ระบุเกณฑ์เดือน</span>';
  }

  const absDn = Math.abs(dispDnDiff);
  const dnSign = fmtSigned(dispDnDiff);
  const dnTone = absDn <= idealMax ? 'is-ok' : (absDn <= hardMax ? 'is-warn' : 'is-bad');
  const dnLabel = absDn <= idealMax
    ? `สมดุลดี (กรอบ ±${idealMax})`
    : (absDn <= hardMax ? `อยู่ในกรอบผ่อนผัน (±${hardMax})` : `ต่างเกินกรอบ ±${hardMax}`);

  const overOff = dispOff > info.off_quota;
  const remOff = info.off_quota - dispOff;

  const simHoursSubHtml = (hasSimChanges && info.sim_delta_hours !== 0)
    ? `<div class="sum-pop-sim-sub">จริง ${actHrs.toLocaleString('en-US')} ชม. • จำลอง <strong>${esc(fmtSigned(info.sim_delta_hours))} ชม.</strong></div>`
    : '';
  const simDSubHtml = (hasSimChanges && info.sim_delta_d !== 0)
    ? `<div class="sum-pop-m-sim">จริง ${info.count_d} • <strong>${esc(fmtSigned(info.sim_delta_d))}</strong></div>`
    : '';
  const simNSubHtml = (hasSimChanges && info.sim_delta_n !== 0)
    ? `<div class="sum-pop-m-sim">จริง ${info.count_n} • <strong>${esc(fmtSigned(info.sim_delta_n))}</strong></div>`
    : '';
  const simOffSubHtml = (hasSimChanges && info.sim_delta_off !== 0)
    ? `<div class="sum-pop-m-sim">จริง ${info.used_off_total} • <strong>${esc(fmtSigned(info.sim_delta_off))}</strong></div>`
    : '';
  const simDnOrigHtml = (hasSimChanges && (info.sim_delta_d !== 0 || info.sim_delta_n !== 0))
    ? ` <small style="opacity:0.8;">(เดิม ${info.count_d}:${info.count_n})</small>`
    : '';

  const simSectionHtml = hasSimChanges
    ? `
      <div class="sum-pop-sim-box is-compact">
        <div class="sum-pop-sim-head">
          <span class="sum-pop-sim-ico">${ICONS.simClockSvg(15)}</span>
          <span><strong>โหมดจำลองคำขอรออนุมัติ (${info.row_sim_count} ช่อง):</strong> ตัวเลขด้านบนคำนวณรวมคำขอค้างแล้ว (ยังไม่บันทึกลงตารางจริง)</span>
        </div>
      </div>
    `
    : '';

  const focusCls = (key) => (focusFilter === key ? ' is-focus' : '');

  bodyEl.innerHTML = `
    <div class="sum-pop-hours-card${focusCls('HOURS')}">
      <div class="sum-pop-hours-top">
        <span class="sum-pop-card-label">${hasSimChanges ? 'ชั่วโมงทำงานรวมจำลอง / เกณฑ์เดือนนี้' : 'ชั่วโมงทำงานจริง / เกณฑ์เดือนนี้'}</span>
        ${hrsStatusHtml}
      </div>
      <div class="sum-pop-hours-val">
        <strong>${dispHrs.toLocaleString('en-US')}</strong>
        <span class="sum-pop-hours-unit">ชม.</span>
        ${stdHrs > 0 ? `<span class="sum-pop-hours-std">/ ${stdHrs.toLocaleString('en-US')} ชม.${info.std_workdays > 0 ? ` (${info.std_workdays} วันทำการ)` : ''}</span>` : ''}
      </div>
      ${simHoursSubHtml}
      ${stdHrs > 0 ? `<div class="sum-pop-progress"><div class="sum-pop-progress-fill ${barClass}" style="width:${pct}%;"></div></div>` : ''}
    </div>

    <div class="sum-pop-metrics-grid">
      <div class="sum-pop-metric${focusCls('D')}">
        <div class="sum-pop-m-label">${ICONS.daySvg(14)}<span>เวรเช้า (D)</span></div>
        <div class="sum-pop-m-val" style="color:#0369a1;">${dispD} <small>เวร</small></div>
        ${simDSubHtml}
      </div>
      <div class="sum-pop-metric${focusCls('N')}">
        <div class="sum-pop-m-label">${ICONS.nightSvg(14)}<span>เวรดึก (N)</span></div>
        <div class="sum-pop-m-val" style="color:#3730a3;">${dispN} <small>เวร</small></div>
        ${simNSubHtml}
      </div>
      <div class="sum-pop-metric${focusCls('OT')}">
        <div class="sum-pop-m-label">${ICONS.thunderImg(13, 'vertical-align:-0.12em;')}<span>เวรเสริม OT</span></div>
        <div class="sum-pop-m-val" style="color:#d97706;">${info.count_ot} <small>เวร</small></div>
      </div>
      <div class="sum-pop-metric${focusCls('OFF')}">
        <div class="sum-pop-m-label">${ICONS.vacVSvg(13)}<span>หยุด / โควตา</span></div>
        <div class="sum-pop-m-val" style="color:${overOff ? '#dc2626' : '#0f172a'};">${dispOff}/${info.off_quota} <small>${overOff ? `เกิน ${Math.abs(remOff)}` : `เหลือ ${remOff}`}</small></div>
        ${simOffSubHtml}
      </div>
    </div>

    <div class="sum-pop-fairness-row ${dnTone}">
      <span>สัดส่วน <strong>D : N = ${dispD} : ${dispN}</strong>${simDnOrigHtml}</span>
      <span>ผลต่าง <strong>Δ ${esc(dnSign)} เวร</strong> • ${esc(dnLabel)}</span>
    </div>

    ${(info.count_in_charge > 0 || info.count_holiday_work > 0) ? `
      <div class="sum-pop-extra-chips">
        ${info.count_in_charge > 0 ? `<span>${ICONS.starImg(13, 'vertical-align:-0.14em; margin-right:3px;')}${esc(DUTY_ROLE_LABELS.IN_CHARGE)} <strong>${info.count_in_charge}</strong> เวร</span>` : ''}
        ${info.count_holiday_work > 0 ? `<span>🇹🇭 วันหยุดไทย <strong>${info.count_holiday_work}</strong> เวร</span>` : ''}
      </div>
    ` : ''}

    ${simSectionHtml}
  `;
}

function clampSumPopPosition(pop, left, top) {
  const rect = pop.getBoundingClientRect();
  const w = rect.width || 356;
  const h = rect.height || 260;
  const maxL = Math.max(8, window.innerWidth - w - 8);
  const maxT = Math.max(8, window.innerHeight - Math.min(h, window.innerHeight - 16) - 8);
  return {
    left: Math.min(Math.max(8, left), maxL),
    top: Math.min(Math.max(8, top), maxT)
  };
}

function openSumDetailPopover(staffId, focusFilter, anchorEl, clientX, clientY) {
  const pop = document.getElementById('sum-detail-popover');
  const info = state._rowSummaryMap?.[staffId];
  if (!pop || !info) return;

  sumDetailState.staffId = staffId;
  sumDetailState.focusFilter = focusFilter || 'HOURS';
  renderSumDetailPopoverContent(info, sumDetailState.focusFilter);

  pop.style.visibility = 'hidden';
  pop.style.display = 'flex';

  const pRect = pop.getBoundingClientRect();
  let rawLeft;
  let rawTop;
  if (sumDetailState.hasCustomPosition) {
    rawLeft = parseFloat(pop.style.left) || 24;
    rawTop = parseFloat(pop.style.top) || 80;
  } else {
    const aRect = anchorEl ? anchorEl.getBoundingClientRect() : null;
    rawLeft = aRect ? (aRect.left - pRect.width - 10) : ((Number(clientX) || window.innerWidth / 2) - pRect.width - 12);
    if (rawLeft < 12) {
      rawLeft = (aRect ? aRect.right + 10 : (Number(clientX) || 24) + 12);
    }
    rawTop = aRect ? (aRect.top - 12) : (Number(clientY) || 96);
  }
  const pos = clampSumPopPosition(pop, rawLeft, rawTop);
  pop.style.left = `${Math.round(pos.left)}px`;
  pop.style.top = `${Math.round(pos.top)}px`;
  pop.style.visibility = 'visible';
}

function refreshOpenSumDetailPopover() {
  const pop = document.getElementById('sum-detail-popover');
  if (!pop || pop.style.display === 'none' || !sumDetailState.staffId) return;
  const info = state._rowSummaryMap?.[sumDetailState.staffId];
  if (!info) {
    closeSumDetailPopover();
    return;
  }
  renderSumDetailPopoverContent(info, sumDetailState.focusFilter);
}

function initSumDetailPopover() {
  const pop = document.getElementById('sum-detail-popover');
  const handle = document.getElementById('sum-detail-drag-handle');
  const closeBtn = document.getElementById('btn-close-sum-detail');
  if (!pop || !handle) return;

  let dragging = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;

  closeBtn?.addEventListener('click', closeSumDetailPopover);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pop.style.display !== 'none') {
      closeSumDetailPopover();
    }
  });

  document.addEventListener('mousedown', (e) => {
    if (pop.style.display === 'none') return;
    if (e.target.closest('#sum-detail-popover') || e.target.closest('.sum-filter-cell') || e.target.closest('#btn-toggle-simulate-pending')) return;
    closeSumDetailPopover();
  });

  handle.addEventListener('pointerdown', (e) => {
    if (e.target.closest('#btn-close-sum-detail')) return;
    dragging = true;
    sumDetailState.hasCustomPosition = true;
    handle.classList.add('is-dragging');
    const rect = pop.getBoundingClientRect();
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    if (handle.setPointerCapture) {
      try { handle.setPointerCapture(e.pointerId); } catch {}
    }
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const pos = clampSumPopPosition(pop, e.clientX - dragOffsetX, e.clientY - dragOffsetY);
    pop.style.left = `${Math.round(pos.left)}px`;
    pop.style.top = `${Math.round(pos.top)}px`;
  });

  const stopDrag = () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('is-dragging');
  };
  window.addEventListener('pointerup', stopDrag);
  window.addEventListener('pointercancel', stopDrag);

  window.addEventListener('resize', () => {
    if (pop.style.display === 'none') return;
    const curL = parseFloat(pop.style.left) || 24;
    const curT = parseFloat(pop.style.top) || 80;
    const pos = clampSumPopPosition(pop, curL, curT);
    pop.style.left = `${Math.round(pos.left)}px`;
    pop.style.top = `${Math.round(pos.top)}px`;
  });
}
