/**
 * Frontend Controller — Smart Nurse Roster System (RN & PN | เวร D 07:00-19:00 / N 19:00-07:00)
 * รองรับเงื่อนไขครบชุด:
 *  - ห้าม D เกิน 3 วันติด / ห้าม N เกิน 3 วันติด (สูงสุด 3 วันติด) / ห้าม N->D 24 ชม.
 *  - ขอหยุดต่อเนื่องห้ามเกิน 9 วัน
 *  - ปรับโควตาการหยุด เพิ่ม (+) / ลด (-) เองได้ทั้งรายคนและรายแผนก
 *  - ห้ามจองเวรเกิน 2 เดือนล่วงหน้า
 */

const THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
];
const THAI_DOW_SHORT = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

const AUTH_TOKEN_STORAGE_KEY = 'smart_nurse_roster_desktop_token_v1';
const SELF_SERVICE_ROLES = new Set(['NURSE', 'RN', 'PN']);
const DAY_ICON_SVG = '<svg class="shift-svg-icon day" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="#f59e0b"/><g stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="2" x2="12" y2="4.5"/><line x1="12" y1="19.5" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="6.7" y2="6.7"/><line x1="17.3" y1="17.3" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="4.5" y2="12"/><line x1="19.5" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="6.7" y2="17.3"/><line x1="17.3" y1="6.7" x2="19.07" y2="4.93"/></g></svg>';
const NIGHT_ICON_SVG = '<svg class="shift-svg-icon night" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.35 15.36A9 9 0 0 1 8.64 3.65a9 9 0 1 0 11.71 11.71Z" fill="#4f46e5"/><path d="M17.5 4.5l.65 1.45 1.45.65-1.45.65-.65 1.45-.65-1.45-1.45-.65 1.45-.65.65-1.45Z" fill="#f59e0b"/><circle cx="20.5" cy="9.5" r="1" fill="#6366f1"/></svg>';

const state = {
  hospitalName: 'ศูนย์การแพทย์กาญจนาภิเษก',
  storageDriver: 'auto',
  authToken: localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) || '',
  currentUser: null,
  _clockStarted: false,
  _eventsBound: false,
  units: [],
  unitStaffCounts: {},
  unitSearchQuery: '',
  shifts: [],
  currentUnitId: '',
  currentMonth: '',
  maxAllowedMonth: '',
  bookingOpenTime: '08:00',
  isWaitingFor0800OnDay1: false,
  nextUnlockMonth: '',
  nextUnlockDate: '',
  nextUnlockAtThai: '',
  _autoUnlockRefreshing: false,
  todayDate: '',
  dailyBoardDate: '',
  activeBrush: '',
  rosterData: null,
  swapsList: [],
  holidays: [],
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
  updateHolidayTopButton();
}

function updateHolidayTopButton() {
  const btn = document.getElementById('btn-open-holidays');
  if (!btn) return;
  const monthPrefix = state.currentMonth ? `${state.currentMonth}-` : '';
  const monthHols = (state.holidays || []).filter(h => monthPrefix && String(h.holiday_date).startsWith(monthPrefix));
  btn.textContent = monthHols.length > 0
    ? `🇹🇭 วันหยุดไทย (${monthHols.length} วัน)`
    : '🇹🇭 วันหยุดไทย';
  btn.removeAttribute('title');
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDMY(iso) {
  if (!iso) return '-';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso);
  return `${m[3]}/${m[2]}/${Number(m[1]) + 543}`;
}

function formatDateTimeDMY(ts) {
  if (!ts) return '-';
  const s = String(ts).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return formatDMY(s);
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) {
    const dPart = dt.toLocaleDateString('th-TH', {
      timeZone: 'Asia/Bangkok',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
    const tPart = dt.toLocaleTimeString('th-TH', {
      timeZone: 'Asia/Bangkok',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
    return `${dPart} ${tPart}`;
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/);
  if (!m) return s;
  const dmy = `${m[3]}/${m[2]}/${Number(m[1]) + 543}`;
  return m[4] ? `${dmy} ${m[4]}` : dmy;
}

function formatMonthMMYYYY(ym) {
  if (!ym) return '-';
  const m = String(ym).match(/^(\d{4})-(\d{2})$/);
  if (!m) return String(ym);
  return `${m[2]}/${Number(m[1]) + 543}`;
}

function formatDisplayTextDates(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, y, mo, d) => `${d}/${mo}/${Number(y) + 543}`)
    .replace(/\b(20\d{2})-(\d{2})\b/g, (_, y, mo) => `${mo}/${Number(y) + 543}`);
}

function showToast(msg, type = 'info') {
  const wrap = document.getElementById('toast-container');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = formatDisplayTextDates(msg);
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 4500);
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

function formatThaiMonthLabel(monthStr) {
  const [y, m] = String(monthStr).split('-').map(Number);
  if (!y || !m) return monthStr;
  return `${THAI_MONTHS[m - 1]} ${y + 543}`;
}

function getLastDayOfMonthIso(monthStr) {
  const [y, m] = String(monthStr).split('-').map(Number);
  if (!y || !m) return '';
  const lastDay = new Date(y, m, 0).getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function buildAdvanceLimitToastMessage(attemptedMonth) {
  if (state.isWaitingFor0800OnDay1 && state.nextUnlockMonth && attemptedMonth === state.nextUnlockMonth) {
    return `⏰ ระบบยังไม่เปิดให้จองตารางเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)}: เริ่มเปิดให้จองตั้งแต่วันนี้ (${formatDMY(state.todayDate)}) เวลา 08:00 น. เป็นต้นไป (ขณะนี้จองได้สูงสุดถึงเดือน ${formatMonthMMYYYY(state.maxAllowedMonth)})`;
  }
  const nextHint = state.nextUnlockMonth && state.nextUnlockDate
    ? ` — รอบเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} เริ่มเปิดวันที่ ${formatDMY(state.nextUnlockDate)} เวลา 08:00 น. เป็นต้นไป`
    : '';
  return `⛔ ห้ามจองหรือจัดตารางเวรล่วงหน้าเกิน 2 เดือน (ขณะนี้สูงสุดถึงเดือน ${formatMonthMMYYYY(state.maxAllowedMonth)}${nextHint})`;
}

async function refreshHorizonAt0800IfNeeded() {
  if (!state.isWaitingFor0800OnDay1 || state._autoUnlockRefreshing) return;
  const thaiNow = new Date(Date.now() + 7 * 3600 * 1000);
  const thaiHour = thaiNow.getUTCHours();
  if (thaiHour < 8) return;

  state._autoUnlockRefreshing = true;
  try {
    const boot = await api('/api/bootstrap');
    const prevMax = state.maxAllowedMonth;
    state.maxAllowedMonth = boot.maxAllowedMonth || state.maxAllowedMonth;
    state.bookingOpenTime = boot.bookingOpenTime || '08:00';
    state.isWaitingFor0800OnDay1 = Boolean(boot.isWaitingFor0800OnDay1);
    state.nextUnlockMonth = boot.nextUnlockMonth || '';
    state.nextUnlockDate = boot.nextUnlockDate || '';
    state.nextUnlockAtThai = boot.nextUnlockAtThai || '';
    applyAdvanceHorizonBounds();
    if (!state.isWaitingFor0800OnDay1 && state.maxAllowedMonth && state.maxAllowedMonth !== prevMax) {
      showToast(`🔓 เวลา 08:00 น. — เปิดระบบให้จองตารางเวรเดือน ${state.maxAllowedMonth} ได้แล้วครับ`, 'success');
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
    ? `${DAY_ICON_SVG}ขณะนี้อยู่ในกะ D (07:00 - 19:00 น.)`
    : `${NIGHT_ICON_SVG}ขณะนี้อยู่ในกะ N (19:00 - 07:00 น.)`;
  const timeLabel = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const badge = document.getElementById('live-clock-badge');
  if (badge) {
    badge.innerHTML = `${esc(timeLabel)} น. • ${shiftNow}`;
  }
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
    if (state.isWaitingFor0800OnDay1 && state.nextUnlockMonth) {
      pill.className = 'kpi-pill warn';
      pill.textContent = `รอบเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} เปิดจองวันนี้ 08:00 น. (ขณะนี้ถึง ${formatMonthMMYYYY(state.maxAllowedMonth)})`;
      pill.title = `วันที่ 1 ช่วง 00:00-07:59 น. ยังไม่เปิดรอบเดือนใหม่ — เริ่มเปิดให้จองเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} ตั้งแต่เวลา 08:00 น. เป็นต้นไป`;
    } else {
      pill.className = 'kpi-pill';
      pill.textContent = `จองล่วงหน้าไม่เกิน 2 เดือน (ถึง ${formatMonthMMYYYY(state.maxAllowedMonth)} • เปิดรอบใหม่วันที่ 1 เวลา 08:00 น.)`;
      pill.title = state.nextUnlockMonth && state.nextUnlockDate
        ? `รอบเดือน ${formatMonthMMYYYY(state.nextUnlockMonth)} จะเริ่มเปิดให้จองตั้งแต่วันที่ ${formatDMY(state.nextUnlockDate)} เวลา 08:00 น. เป็นต้นไป`
        : 'ห้ามจองเวรล่วงหน้าเกิน 2 เดือน โดยเริ่มเปิดให้จองตั้งแต่วันที่ 1 เวลา 08:00 น. เป็นต้นไป';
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
  state.hospitalName = boot.hospitalName;
  state.storageDriver = boot.storageDriver;
  const allUnits = boot.units || [];
  const uScope = state.currentUser?.rbac_role === 'HEAD_NURSE' ? (state.currentUser?.abac_unit_scope || []) : [];
  state.units = uScope.length > 0 ? allUnits.filter(u => uScope.includes(u.unit_id)) : allUnits;
  state.unitStaffCounts = boot.unitStaffCounts || {};
  state.shifts = boot.shifts || [];
  state.customSkillsByType = {
    RN: new Set(boot.skillsByType?.RN || []),
    PN: new Set(boot.skillsByType?.PN || [])
  };
  state.currentMonth = boot.currentMonth;
  syncAllHolidaysState(boot.holidays || []);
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
  const stagePillEl = document.getElementById('stage-user-pill');
  const acctBtn = document.getElementById('btn-open-accounts-modal');
  if (drawerNameEl) drawerNameEl.textContent = name;
  if (drawerRoleEl) drawerRoleEl.textContent = role;
  if (stagePillEl) stagePillEl.textContent = `${name} (${role})`;
  if (acctBtn) {
    acctBtn.style.display = (role === 'SUPER_ADMIN' || role === 'ADMIN') ? 'inline-flex' : 'none';
  }
}

function handleSessionExpired() {
  state.authToken = '';
  state.currentUser = null;
  localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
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

function updateStageUnitHeader() {
  const titleEl = document.getElementById('stage-unit-title');
  const subEl = document.getElementById('stage-unit-subtitle');
  const squircle = document.getElementById('stage-unit-squircle');
  const kpiRow = document.getElementById('stage-kpi-row');
  const isCommandTab = state.activeTab === 'swaps' || state.activeTab === 'staff';
  if (kpiRow) kpiRow.style.display = isCommandTab ? 'none' : '';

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
    if (titleEl) titleEl.textContent = 'บุคลากร & เกณฑ์แผนก';
    if (subEl) subEl.textContent = 'ศูนย์ควบคุมกลาง — ทะเบียนพยาบาล RN/PN ทั้งโรงพยาบาล • อัตราค่าเวร • ตั้งค่าเกณฑ์รายแผนก';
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
  const isCommandTab = tabName === 'swaps' || tabName === 'staff';
  document.querySelectorAll('.tab-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  const wardTabsBar = document.getElementById('ward-segmented-tabs');
  if (wardTabsBar) {
    wardTabsBar.style.display = isCommandTab ? 'none' : '';
  }
  document.querySelectorAll('#units-drawer-list .unit-drawer-item[data-unit-id]').forEach(item => {
    item.classList.toggle('active', !isCommandTab && item.dataset.unitId === state.currentUnitId);
  });
  updateStageUnitHeader();
  if (tabName === 'swaps') {
    populateSwapFormSelects();
    loadSwapsList().catch(() => {});
  } else if (tabName === 'staff') {
    populateStaffAndRuleForms();
    loadAuditLogs().catch(() => {});
  }
}

function renderUnitSelectors() {
  const sel = document.getElementById('select-unit');
  const swapFilterSel = document.getElementById('swap-filter-unit');
  const ruleUnitSel = document.getElementById('rule-unit-select');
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
  if (ruleUnitSel) {
    const targetRuleUnit = (state.ruleSelectedUnitId && state.units.some(u => u.unit_id === state.ruleSelectedUnitId))
      ? state.ruleSelectedUnitId
      : state.currentUnitId;
    state.ruleSelectedUnitId = targetRuleUnit;
    ruleUnitSel.innerHTML = optsHtml;
    ruleUnitSel.value = targetRuleUnit;
  }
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
      const isCommandMode = state.activeTab === 'swaps' || state.activeTab === 'staff';
      drawerList.innerHTML = filteredUnits.map(u => {
        const isActive = !isCommandMode && u.unit_id === state.currentUnitId;
        const { pastelClass, emoji } = getUnitVisualMeta(u);
        const count = state.unitStaffCounts[u.unit_id] ?? '-';
        return `
          <button type="button" class="unit-drawer-item ${isActive ? 'active' : ''}" data-unit-id="${esc(u.unit_id)}" title="${esc(u.unit_name)}">
            <span class="unit-item-left">
              <span class="unit-pastel-icon ${pastelClass}">${emoji}</span>
              <span class="unit-item-text">
                <span class="unit-item-name">${esc(u.unit_name)}</span>
                <span class="unit-item-code">${esc(u.unit_code)}</span>
              </span>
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
  if (banner) {
    banner.className = 'safety-banner ok no-print';
    banner.innerHTML = `<strong>ฐานข้อมูลเปล่าพร้อมใช้งาน (ไม่มีข้อมูลจำลอง):</strong> กรุณาเพิ่มหอผู้ป่วย/แผนกแรก และเพิ่มรายชื่อพยาบาล RN / PN ของโรงพยาบาล`;
  }
  const tbody = document.getElementById('roster-tbody');
  if (tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" style="padding:36px 20px; text-align:center; background:#ffffff;">
          <div style="font-size:15px; font-weight:700; color:#0f172a; margin-bottom:6px;">เริ่มต้นตั้งค่าระบบจัดตารางเวรพยาบาล</div>
          <div style="font-size:13.5px; color:#64748b; margin-bottom:14px;">ยังไม่มีข้อมูลแผนกและบุคลากรในฐานข้อมูล สามารถสร้างหอผู้ป่วยแรกได้ทันที</div>
          <button type="button" class="btn btn-success btn-float-green" onclick="document.getElementById('btn-open-add-unit').click()">+ สร้างหอผู้ป่วย / แผนกแรก</button>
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
  if (!state.unitStaffCounts) state.unitStaffCounts = {};
  state.unitStaffCounts[data.unit.unit_id] = data.staff.length;
  state.shifts = data.shifts || state.shifts;
  renderUnitSelectors();
  updateHolidayTopButton();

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
          <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('RN_D_MIN', -1)">-</button>
          <strong>${dq.effectiveMinRnD}</strong>
          <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('RN_D_MIN', 1)">+</button>
        </div>
        <div class="quota-stepper" title="ปรับเพดานสูงสุด Max ของ RN Day">
          <small style="font-size:10px;color:#64748b;">Max</small>
          <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('RN_D_MAX', -1)">-</button>
          <strong>${dq.effectiveMaxRnD}</strong>
          <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('RN_D_MAX', 1)">+</button>
        </div>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div style="font-weight:700;">${DAY_ICON_SVG}PN Day (07:00-19:00) • โควตา ${esc(dq.pnDayLabel)} คน</div>
        <div style="font-size:11.5px; color:#64748b;">จัดแล้ว: <strong>${hm.D.regularPn}</strong> คนปกติ</div>
      </div>
      <div class="quota-stepper">
        <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('PN_D', -1)">-</button>
        <strong style="min-width:28px; text-align:center;">${dq.effectiveMaxPnD}</strong>
        <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('PN_D', 1)">+</button>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div style="font-weight:700;">${NIGHT_ICON_SVG}RN Night (19:00-07:00) • โควตา ${esc(dq.rnNightLabel)} คน</div>
        <div style="font-size:11.5px; color:#64748b;">จัดแล้ว: <strong>${hm.N.regularRn}</strong> คนปกติ</div>
      </div>
      <div class="quota-stepper">
        <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('RN_N', -1)">-</button>
        <strong style="min-width:28px; text-align:center;">${dq.effectiveMaxRnN}</strong>
        <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('RN_N', 1)">+</button>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div style="font-weight:700;">${NIGHT_ICON_SVG}PN Night (19:00-07:00) • โควตา ${esc(dq.pnNightLabel)} คน</div>
        <div style="font-size:11.5px; color:#64748b;">จัดแล้ว: <strong>${hm.N.regularPn}</strong> คนปกติ</div>
      </div>
      <div class="quota-stepper">
        <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('PN_N', -1)">-</button>
        <strong style="min-width:28px; text-align:center;">${dq.effectiveMaxPnN}</strong>
        <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('PN_N', 1)">+</button>
      </div>
    </div>

    <div class="duty-member-row">
      <div>
        <div style="font-weight:700;">🏖️ โควตาคนหยุดสูงสุดวันนี้ (แยก RN / PN)</div>
        <div style="font-size:11.5px; color:#64748b;">หยุดแล้ว: RN ${hm.OFF.rn}/${dq.maxRnOffToday} คน • PN ${hm.OFF.pn}/${dq.maxPnOffToday} คน</div>
      </div>
      <div style="display:flex; gap:6px;">
        <div class="quota-stepper" title="ปรับเพดานหยุด RN วันนี้">
          <small style="font-size:10px;color:#1d4ed8;">RN</small>
          <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('RN_OFF', -1)">-</button>
          <strong>${dq.maxRnOffToday}</strong>
          <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('RN_OFF', 1)">+</button>
        </div>
        <div class="quota-stepper" title="ปรับเพดานหยุด PN วันนี้">
          <small style="font-size:10px;color:#047857;">PN</small>
          <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('PN_OFF', -1)">-</button>
          <strong>${dq.maxPnOffToday}</strong>
          <button type="button" class="q-step-btn" onclick="window.adjustDailyQuotaField('PN_OFF', 1)">+</button>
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

  const u = d.unit;
  const rnDayLbl = fmtRange(u.min_rn_day, u.max_rn_day);
  const pnDayLbl = fmtRange(u.min_pn_day, u.max_pn_day);
  const rnNightLbl = fmtRange(u.min_rn_night, u.max_rn_night);
  const pnNightLbl = fmtRange(u.min_pn_night, u.max_pn_night);
  const quotaSummaryTxt = `เกณฑ์โควตากะ D [RN ${rnDayLbl} | PN ${pnDayLbl}] • N [RN ${rnNightLbl} | PN ${pnNightLbl}]`;

  strip.innerHTML = `
    <span class="kpi-pill rn">RN: ${rnCount} คน</span>
    <span class="kpi-pill pn">PN: ${pnCount} คน</span>
    <span class="kpi-pill">${esc(quotaSummaryTxt)}</span>
  `;
}

const BRUSH_DISPLAY_LABELS = {
  D: 'เวร D',
  N: 'เวร N',
  OFF: '⚪ OFF',
  VAC: '🏖️ VAC',
  SICK: '🤒 SICK',
  TRN: '📚 TRN',
  CLEAR: '🧹 ล้างช่อง',
  TOGGLE_INCHARGE: '⭐ ตั้ง In-Charge (เฉพาะ RN)',
  TOGGLE_OT: '⚡ สลับเวร OT',
  INSPECT: '📝 แก้ไขรายละเอียดช่อง'
};

function setActiveBrush(brushCode, flashButton = false) {
  document.querySelectorAll('.brush-btn').forEach(b => {
    b.classList.remove('active', 'brush-auto-flash');
  });
  if (!brushCode) {
    state.activeBrush = '';
    return;
  }
  const targetBtn = document.querySelector(`.brush-btn[data-brush="${brushCode}"]`);
  if (!targetBtn) {
    state.activeBrush = '';
    return;
  }
  targetBtn.classList.add('active');
  state.activeBrush = brushCode;
  if (flashButton) {
    // Force reflow so animation replays cleanly on consecutive clicks
    void targetBtn.offsetWidth;
    targetBtn.classList.add('brush-auto-flash');
    if (state._brushFlashTimer) clearTimeout(state._brushFlashTimer);
    state._brushFlashTimer = setTimeout(() => {
      targetBtn.classList.remove('brush-auto-flash');
    }, 2600);
  }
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
    ['N_TO_D_24H_CLASH', 'NXD_PATTERN_FORBIDDEN', 'CONSECUTIVE_D_EXCEEDED', 'CONSECUTIVE_N_EXCEEDED', 'FATIGUE_STREAK_EXCEEDED'].includes(v.code)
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

  // 1. สลับมาที่แท็บ 1 (ตารางเวรรายเดือน) เสมอ
  switchMainTab('matrix');

  // 2. สลับพู่กันด้านบนให้ตรงกับประเภทการแจ้งเตือนโดยอัตโนมัติ
  const recommendedBrush = getRecommendedBrushForViolation(v);
  if (recommendedBrush) {
    setActiveBrush(recommendedBrush, true);
  }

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
      `🎯 โฟกัสวันที่ ${v.work_date} เวร ${v.shift_code} และสลับพู่กันเป็น "${brushLabel}" — คลิกเลือกช่อง RN ที่ไฮไลต์เพื่อติดดาว ⭐ ได้ทันที`,
      'success'
    );
  } else if (brushLabel) {
    showToast(
      `🎯 โฟกัสจุดแจ้งเตือน${v.work_date ? ` วันที่ ${v.work_date}` : ''} และสลับพู่กันเป็น "${brushLabel}" เรียบร้อย`,
      'info'
    );
  }
};

function renderSafetyBanner() {
  const el = document.getElementById('safety-summary-banner');
  const d = state.rosterData;
  if (!el || !d) return;

  if (d.isBeyondAdvanceLimit) {
    el.className = 'safety-banner crit no-print';
    el.innerHTML = `<strong>🔒 ${esc(formatDisplayTextDates(d.advanceLimitMessage))}</strong> (เปิดดูได้เท่านั้น ไม่สามารถจองหรือจัดเวรล่วงหน้าเกิน 2 เดือนได้)`;
    return;
  }

  const { violations, summary } = d.evaluation;
  if (violations.length === 0) {
    el.className = 'safety-banner ok no-print';
    el.innerHTML = `<strong>ตารางเวรผ่านเกณฑ์ความปลอดภัยครบทุกข้อ:</strong> รองรับรูปแบบ NNDDD / DDDNN, ไม่มีรูปแบบ NXD (ดึก-หยุด-เช้า), ไม่มี D หรือ N เกิน 3 วันติด, ไม่มีหยุดต่อเนื่องเกิน ${d.unit.max_consecutive_off_days || 9} วัน และโควตากะครบถ้วน`;
    return;
  }

  el.className = `safety-banner ${summary.criticalCount > 0 ? 'crit' : 'warn'} no-print`;
  const allItemsHtml = violations.map((v, idx) => {
    const recBrush = getRecommendedBrushForViolation(v);
    const tipText = recBrush
      ? `คลิกเพื่อเลื่อนไปไฮไลต์จุดนี้ และสลับพู่กันเป็น "${BRUSH_DISPLAY_LABELS[recBrush]}" อัตโนมัติ`
      : 'คลิกเพื่อเลื่อนไปไฮไลต์จุดที่แจ้งเตือนในตาราง';
    return `<li class="violation-item" onclick="window.focusViolation(${idx})" title="${esc(tipText)}">
      <span><strong>[${v.severity === 'CRITICAL' ? 'วิกฤต' : 'แจ้งเตือน'}]</strong> ${esc(formatDisplayTextDates(v.message))}</span>
      <span class="violation-jump-chip">ไปที่จุดนี้</span>
    </li>`;
  }).join('');

  el.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
      <div><strong>${summary.criticalCount > 0 ? '🔴 พบข้อผิดพลาดด้านความปลอดภัยที่ต้องแก้ไขก่อนประกาศใช้ตาราง' : '🟠 ข้อสังเกตด้านอัตรากำลังและโควตาวันหยุด'}:</strong> (วิกฤต ${summary.criticalCount} จุด | แจ้งเตือน ${summary.warningCount} จุด)</div>
      <small style="opacity:0.85; font-weight:600;">💡 คลิกที่รายการแจ้งเตือนเพื่อเลื่อนไปยังวันนั้นและสลับพู่กันอัตโนมัติ</small>
    </div>
    <ul class="violation-list">${allItemsHtml}</ul>
  `;
}

function renderRosterMatrix() {
  const d = state.rosterData;
  if (!d) return;

  const thead = document.getElementById('roster-thead');
  const tbody = document.getElementById('roster-tbody');
  const tfoot = document.getElementById('roster-tfoot');
  const { days, cellMap, cellWarnings, dailyHeatmap, staffStats } = d.evaluation;

  const monthHolidayMap = d.holidayMap || state.allHolidaysMap || {};

  const dayHeaders = days.map(iso => {
    const dt = new Date(`${iso}T00:00:00`);
    const dayNum = dt.getDate();
    const dow = dt.getDay();
    const isWeekend = dow === 0 || dow === 6;
    const isToday = iso === state.todayDate;
    const hol = monthHolidayMap[iso] || null;
    const thTip = hol
      ? ` title="${esc(`🇹🇭 ${hol.holiday_name_th} (${formatDMY(iso)}) — ผู้ขึ้นเวร D/N ในวันนี้ได้รับเรตค่าเวรพิเศษ/OT อัตโนมัติ (คงโควตากะปกติ)`)}"`
      : '';
    return `<th class="day-th ${isWeekend ? 'weekend' : ''} ${hol ? 'thai-holiday' : ''} ${isToday ? 'today' : ''}" data-th-date="${esc(iso)}"${thTip}>
      <div>${dayNum}</div>
      <div style="font-size:10px; font-weight:500;">${THAI_DOW_SHORT[dow]}</div>
      ${hol ? `<span class="hol-dot-badge" title="${esc(hol.holiday_name_th)}">🇹🇭</span>` : ''}
    </th>`;
  }).join('');

  const statsMap = {};
  for (const st of staffStats) statsMap[st.staff_id] = st;

  const rnStaff = d.staff.filter(s => s.staff_type === 'RN');
  const pnStaff = d.staff.filter(s => s.staff_type === 'PN');
  const totalCols = days.length + 6;
  const dateSpanCols = days.length + 1;

  const resultSubColsHtml = `
      <th class="sum-col sum-subcol-th" title="จำนวนเวร D (07:00-19:00)">D</th>
      <th class="sum-col sum-subcol-th" title="จำนวนเวร N (19:00-07:00)">N</th>
      <th class="sum-col sum-subcol-th" title="จำนวนเวรล่วงเวลา OT">OT</th>
      <th class="sum-col sum-subcol-th" style="min-width:48px;" title="วันหยุดใช้ไป / โควตาการหยุด (คลิกตัวเลขเพื่อไฮไลต์วันหยุด)">หยุด/โควตา</th>
      <th class="sum-col sum-subcol-th" style="min-width:36px;" title="ชั่วโมงทำงานรวม (กะละ 12 ชม.)">ชม.</th>
  `;

  thead.innerHTML = `
    <tr class="group-divider-row rn-group">
      <td colspan="${dateSpanCols}">กลุ่มพยาบาลวิชาชีพ (RN — Registered Nurse) • จำนวน ${rnStaff.length} คน</td>
      <th colspan="5" class="sum-col sum-group-th" title="สรุปผลจำนวนเวร วันหยุด และชั่วโมงทำงานประจำเดือน">Result</th>
    </tr>
    <tr>
      <th class="sticky-col-staff">รายชื่อพยาบาลวิชาชีพ (RN)</th>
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

    const dayTds = days.map(iso => {
      const dt = new Date(`${iso}T00:00:00`);
      const isWeekend = dt.getDay() === 0 || dt.getDay() === 6;
      const hol = monthHolidayMap[iso] || null;
      const cell = sCells[iso];
      const extCell = !cell ? crossCells[iso] : null;
      const code = cell?.shift_code || '';
      const warns = cellWarnings[`${st.staff_id}_${iso}`] || [];
      const hasCrit = warns.some(w => w.severity === 'CRITICAL');
      const hasWarn = !hasCrit && warns.length > 0;
      const isInCharge = (code === 'D' || code === 'N') && cell?.duty_role === 'IN_CHARGE';
      const isOt = Boolean(cell?.is_overtime);

      const tooltipParts = [`${st.full_name} (${st.staff_type}) • ${formatDMY(iso)}`];
      if (hol) tooltipParts.push(`🇹🇭 วันหยุด: ${hol.holiday_name_th}`);
      if (code) tooltipParts.push(`เวร: ${code}${code === 'D' ? ' (07:00-19:00)' : (code === 'N' ? ' (19:00-07:00)' : '')}`);
      if (extCell) tooltipParts.push(`📌 ติดเวร "${extCell.shift_code}" ที่แผนก ${extCell.unit_name} (ห้ามลงซ้อนข้ามแผนก)`);
      if (hol && (code === 'D' || code === 'N')) tooltipParts.push('💰 คิดค่าเวรเรตวันหยุดพิเศษ/OT อัตโนมัติ');
      if (isInCharge) tooltipParts.push('⭐ หัวหน้าเวร (In-Charge RN)');
      if (cell?.assigned_zone) tooltipParts.push(`โซน: ${cell.assigned_zone}`);
      if (isOt) tooltipParts.push('⚡ เวรล่วงเวลา (OT)');
      if (cell?.note) tooltipParts.push(`หมายเหตุ: ${cell.note}`);
      warns.forEach(w => tooltipParts.push(`⚠️ ${formatDisplayTextDates(w.message)}`));

      const chipHtml = code
        ? `<span class="shift-chip s-${esc(code)}">
            ${esc(code)}
            ${isInCharge ? '<span class="star-mark" title="In-Charge RN">⭐</span>' : ''}
            ${isOt ? '<span class="ot-dot">OT</span>' : ''}
          </span>`
        : (extCell
            ? `<span class="cross-unit-badge" title="${esc(extCell.unit_name)}">${esc(extCell.shift_code)}<small>${esc(extCell.unit_name)}</small></span>`
            : `<span style="color:#cbd5e1;">·</span>`);

      return `<td class="r-cell ${hol ? 'holiday-bg' : (isWeekend ? 'weekend-bg' : '')} ${hasCrit ? 'has-crit' : ''} ${hasWarn ? 'has-warn' : ''} ${extCell ? 'has-cross-unit' : ''}"
        data-staff="${esc(st.staff_id)}"
        data-date="${esc(iso)}"
        data-shift="${esc(code)}"
        data-ot="${isOt ? '1' : '0'}"
        title="${esc(tooltipParts.join(' | '))}">${chipHtml}</td>`;
    }).join('');

    const subText = st.staff_type === 'RN'
      ? `${st.clinical_ladder} • ${st.license_no || 'ไม่ระบุใบอนุญาต'}`
      : `${st.clinical_ladder} • ผู้ช่วยพยาบาล`;

    const overQuota = stStat.used_off_total > stStat.off_quota;
    const quotaColor = overQuota ? '#dc2626' : '#0f172a';

    return `
      <tr data-row-staff="${esc(st.staff_id)}">
        <td class="sticky-col-staff">
          <div class="staff-cell-meta">
            <div style="min-width:0;">
              <div class="staff-name-line" title="${esc(st.full_name)}">${esc(st.full_name)}</div>
              <div class="staff-sub-line">${esc(subText)}${st.is_float_pool ? ' • 🔄 Float' : ''}</div>
            </div>
          </div>
        </td>
        ${dayTds}
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="D" style="color:#0369a1;" title="คลิกเพื่อไฮไลต์แถวสีเขียวแนวนอนและเน้นวันที่ขึ้นเวร D (${stStat.count_d} เวร • คลิกซ้ำเพื่อปิด)">${stStat.count_d}</td>
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="N" style="color:#3730a3;" title="คลิกเพื่อไฮไลต์แถวสีเขียวแนวนอนและเน้นวันที่ขึ้นเวร N (${stStat.count_n} เวร • คลิกซ้ำเพื่อปิด)">${stStat.count_n}</td>
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="OT" style="color:#d97706;" title="คลิกเพื่อไฮไลต์แถวสีเขียวแนวนอนและเน้นวันที่มีเวรเสริม OT (${stStat.count_ot} เวร • คลิกซ้ำเพื่อปิด)">${stStat.count_ot}</td>
        <td class="sum-col sum-filter-cell" data-quota-staff="${esc(st.staff_id)}" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="OFF" style="color:${quotaColor};" title="หยุดใช้ไป ${stStat.used_off_total} วัน / โควตา ${stStat.off_quota} วัน (คลิกเพื่อไฮไลต์วันหยุด • คลิกซ้ำเพื่อปิด)">${stStat.used_off_total}/${stStat.off_quota}</td>
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="HOURS" title="คลิกเพื่อไฮไลต์แถวสีเขียวแนวนอนและเน้นวันทำงานทั้งหมด (${stStat.total_hours} ชม. • คลิกซ้ำเพื่อปิด)">${stStat.total_hours}</td>
      </tr>
    `;
  }).join('');

  tbody.innerHTML = `
    ${renderStaffRows(rnStaff)}
    <tr class="group-divider-row pn-group">
      <td colspan="${dateSpanCols}">กลุ่มผู้ช่วยพยาบาล (PN — Practical Nurse) • จำนวน ${pnStaff.length} คน (สนับสนุนการดูแลข้างเตียง สัญญาณชีพ และประจำห้องตรวจ)</td>
      <th colspan="5" class="sum-col sum-group-th" title="สรุปผลจำนวนเวร วันหยุด และชั่วโมงทำงานประจำเดือน">Result</th>
    </tr>
    <tr class="pn-date-header-row">
      <th class="sticky-col-staff pn-subhead-staff">รายชื่อผู้ช่วยพยาบาล (PN)</th>
      ${dayHeaders}
      ${resultSubColsHtml}
    </tr>
    ${renderStaffRows(pnStaff)}
  `;

  const buildHeatmapTds = (shiftCode) => days.map(iso => {
    const b = dailyHeatmap[iso]?.[shiftCode] || {
      rn: 0, pn: 0, regularRn: 0, regularPn: 0, total: 0, regularTotal: 0, ot: 0,
      rnLabel: '0', pnLabel: '0', totalLabel: '0', inCharge: 0, hasOverride: false, status: 'EMPTY', issues: []
    };
    const tip = b.issues.length > 0
      ? `${formatDisplayTextDates(b.issues.join(' | '))} (คลิกเพื่อปรับโควตากะ RN/PN เฉพาะวันนี้)`
      : `${formatDMY(iso)} เวร ${shiftCode}: RN ${b.regularRn}/${b.rnLabel} คน, PN ${b.regularPn}/${b.pnLabel} คน (รวม ${b.regularTotal}/${b.totalLabel}${b.ot ? ` +${b.ot} OT` : ''}) — คลิกเพื่อปรับโควตาเฉพาะวันนี้`;
    return `<td class="hm-cell clickable hm-${b.status}" data-hm-date="${esc(iso)}" data-hm-shift="${esc(shiftCode)}" onclick="window.openDailyQuotaModal('${esc(iso)}')" title="${esc(tip)}">
      <div>R:${b.regularRn}/${esc(b.rnLabel)}${b.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>
      <div style="font-weight:500; font-size:8px;">P:${b.regularPn}/${esc(b.pnLabel)}${b.ot ? `+${b.ot}` : ''}</div>
    </td>`;
  }).join('');

  const buildDailyOffTds = () => days.map(iso => {
    const offB = dailyHeatmap[iso]?.OFF || {
      total: 0, rn: 0, pn: 0, maxOffToday: 0, maxRnOffToday: 0, maxPnOffToday: 0,
      remainingOffSlots: 0, hasOverride: false, status: 'OK'
    };
    const tip = `${formatDMY(iso)} โควตาหยุดรายวันแยกสาย: RN หยุด ${offB.rn}/${offB.maxRnOffToday} คน • PN หยุด ${offB.pn}/${offB.maxPnOffToday} คน (รวมหยุด ${offB.total}/${offB.maxOffToday}) — คลิกเพื่อปรับโควตาเฉพาะวันนี้`;
    return `<td class="hm-cell clickable hm-${offB.status}" data-hm-date="${esc(iso)}" data-hm-shift="OFF" onclick="window.openDailyQuotaModal('${esc(iso)}')" title="${esc(tip)}">
      <div>R:${offB.rn}/${offB.maxRnOffToday}${offB.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>
      <div style="font-weight:500; font-size:8px;">P:${offB.pn}/${offB.maxPnOffToday}</div>
    </td>`;
  }).join('');

  const cap = d.evaluation.monthlyCapacityBalance;
  const rnDLbl = fmtRange(d.unit.min_rn_day, d.unit.max_rn_day);
  const pnDLbl = fmtRange(d.unit.min_pn_day, d.unit.max_pn_day);
  const rnNLbl = fmtRange(d.unit.min_rn_night, d.unit.max_rn_night);
  const pnNLbl = fmtRange(d.unit.min_pn_night, d.unit.max_pn_night);

  tfoot.innerHTML = `
    <tr class="heatmap-row">
      <td class="sticky-col-staff">
        <div class="footer-quota-line">
          <span>${DAY_ICON_SVG}Day</span>
          <span style="display:inline-flex; gap:4px; align-items:center;">
            <span class="footer-stepper" title="โควตา RN Day (${rnDLbl} คน)">
              <small style="color:#3730a3; font-weight:700;">RN</small>
              <button type="button" class="footer-step-btn q-step-minus no-print" onclick="window.adjustUnitShiftQuota('RN_D', -1)">-</button>
              <span>${esc(rnDLbl)}</span>
              <button type="button" class="footer-step-btn q-step-plus no-print" onclick="window.adjustUnitShiftQuota('RN_D', 1)">+</button>
            </span>
            <span class="footer-stepper" title="โควตา PN Day (${pnDLbl} คน)">
              <small style="color:#047857; font-weight:700;">PN</small>
              <button type="button" class="footer-step-btn q-step-minus no-print" onclick="window.adjustUnitShiftQuota('PN_D', -1)">-</button>
              <span>${esc(pnDLbl)}</span>
              <button type="button" class="footer-step-btn q-step-plus no-print" onclick="window.adjustUnitShiftQuota('PN_D', 1)">+</button>
            </span>
          </span>
        </div>
      </td>
      ${buildHeatmapTds('D')}
      <td colspan="5" class="sum-col">รวม ${fmtRange(d.unit.min_total_day, d.unit.max_total_day)} คน/กะ</td>
    </tr>
    <tr class="heatmap-row">
      <td class="sticky-col-staff">
        <div class="footer-quota-line">
          <span>${NIGHT_ICON_SVG}Night</span>
          <span style="display:inline-flex; gap:4px; align-items:center;">
            <span class="footer-stepper" title="โควตา RN Night (${rnNLbl} คน)">
              <small style="color:#3730a3; font-weight:700;">RN</small>
              <button type="button" class="footer-step-btn q-step-minus no-print" onclick="window.adjustUnitShiftQuota('RN_N', -1)">-</button>
              <span>${esc(rnNLbl)}</span>
              <button type="button" class="footer-step-btn q-step-plus no-print" onclick="window.adjustUnitShiftQuota('RN_N', 1)">+</button>
            </span>
            <span class="footer-stepper" title="โควตา PN Night (${pnNLbl} คน)">
              <small style="color:#047857; font-weight:700;">PN</small>
              <button type="button" class="footer-step-btn q-step-minus no-print" onclick="window.adjustUnitShiftQuota('PN_N', -1)">-</button>
              <span>${esc(pnNLbl)}</span>
              <button type="button" class="footer-step-btn q-step-plus no-print" onclick="window.adjustUnitShiftQuota('PN_N', 1)">+</button>
            </span>
          </span>
        </div>
      </td>
      ${buildHeatmapTds('N')}
      <td colspan="5" class="sum-col">รวม ${fmtRange(d.unit.min_total_night, d.unit.max_total_night)} คน/กะ</td>
    </tr>
    <tr class="heatmap-row">
      <td class="sticky-col-staff">
        <div class="footer-quota-line">
          <span>🏖️ หยุด/วัน <small style="color:#047857; font-weight:600;">(RN/PN)</small></span>
          <button type="button" class="footer-step-btn no-print" style="width:auto; padding:0 5px;" onclick="window.syncUnitOffQuotaFromShifts()" title="ซิงก์โควตาหยุดรายเดือนแยกสาย RN และ PN">⚖️ ซิงก์</button>
        </div>
      </td>
      ${buildDailyOffTds()}
      <td colspan="5" class="sum-col">หยุด ≤ ${cap ? Math.max(0, cap.unitMaxOffPool) : '-'} วัน/ด.</td>
    </tr>
  `;

  applyRowGreenHighlight();
}

function toggleRowGreenHighlight(staffId, filterType) {
  if (!staffId || !filterType) return;
  const cur = state.rowHighlight;
  if (cur && cur.staffId === staffId && cur.filter === filterType) {
    state.rowHighlight = null;
  } else {
    state.rowHighlight = { staffId, filter: filterType };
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
    if (hl.filter === 'D') isMatch = code === 'D';
    else if (hl.filter === 'N') isMatch = code === 'N';
    else if (hl.filter === 'OT') isMatch = isOt && (code === 'D' || code === 'N');
    else if (hl.filter === 'OFF') isMatch = ['OFF', 'VAC', 'SICK', 'TRN'].includes(code);
    else if (hl.filter === 'HOURS') isMatch = code === 'D' || code === 'N';

    if (isMatch) {
      td.classList.add('cell-green-match');
    }
  });
}

async function applyBrushToCell(staffId, dateStr) {
  const d = state.rosterData;
  if (!d) return;

  if (!state.activeBrush) {
    showToast('💡 กรุณาเลือกปุ่มในแถบ "กำหนดเวร/วันหยุด" ด้านบนก่อนคลิกช่องตารางครับ', 'info');
    return;
  }

  const existing = d.evaluation.cellMap[staffId]?.[dateStr] || null;
  const staff = d.staff.find(s => s.staff_id === staffId);
  if (!staff) return;

  if (state.activeBrush === 'INSPECT') {
    openInspectCellModal(staff, dateStr, existing);
    return;
  }

  let payload;
  if (state.activeBrush === 'TOGGLE_INCHARGE') {
    if (!existing || (existing.shift_code !== 'D' && existing.shift_code !== 'N')) {
      showToast('กรุณาคลิกบนช่องที่เป็นเวร D หรือ เวร N ของพยาบาล RN เพื่อตั้งหัวหน้าเวร (In-Charge ⭐)', 'warning');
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
        ? 'หัวหน้าเวรรวม (In-Charge)'
        : (existing.assigned_zone === 'หัวหน้าเวรรวม (In-Charge)' ? '' : (existing.assigned_zone || '')),
      is_overtime: existing.is_overtime,
      note: existing.note || ''
    };
  } else if (state.activeBrush === 'TOGGLE_OT') {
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
      note: existing.note || ''
    };
  } else {
    const isWorkBrush = state.activeBrush === 'D' || state.activeBrush === 'N';
    payload = {
      unit_id: d.unit.unit_id,
      staff_id: staffId,
      work_date: dateStr,
      shift_code: state.activeBrush,
      duty_role: isWorkBrush
        ? (existing?.duty_role && existing.duty_role !== 'NONE' && existing.shift_code === state.activeBrush ? existing.duty_role : 'BEDSIDE')
        : 'NONE',
      assigned_zone: isWorkBrush ? (existing?.assigned_zone || '') : '',
      is_overtime: false,
      note: existing?.note || ''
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

function openInspectCellModal(staff, dateStr, existing) {
  document.getElementById('modal-cell-title').textContent = `${staff.full_name} (${staff.staff_type}) • วันที่ ${formatDMY(dateStr)}`;
  document.getElementById('cell-staff-id').value = staff.staff_id;
  document.getElementById('cell-work-date').value = dateStr;
  document.getElementById('cell-shift-code').value = existing?.shift_code || 'OFF';
  document.getElementById('cell-duty-role').value = (existing?.duty_role && existing.duty_role !== 'NONE') ? existing.duty_role : 'BEDSIDE';
  document.getElementById('cell-zone').value = existing?.assigned_zone || '';
  document.getElementById('cell-is-ot').checked = Boolean(existing?.is_overtime);
  document.getElementById('cell-note').value = existing?.note || '';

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
  const inChargeTxt = live.inCharge ? `⭐ หัวหน้าเวรปัจจุบัน: <strong>${esc(live.inCharge.full_name)} (RN)</strong>` : '⚠️ ยังไม่ระบุหัวหน้าเวรในกะปัจจุบัน';
  liveEl.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
      <div>
        <strong>🟢 สถานะผู้กำลังปฏิบัติงานจริง ณ ขณะนี้ (${esc(live.activeShiftHint)} — รองรับกะ N ข้ามเที่ยงคืน):</strong>
        รวม <strong>${live.onDuty.length}</strong> คน (👩‍⚕️ RN ${live.rnCount} คน | 🧑‍⚕️ PN ${live.pnCount} คน) • ${inChargeTxt}
      </div>
      <div style="font-size:12px; color:#047857;">ข้อมูลวันที่กำลังเปิดดู: <strong>${esc(formatDMY(res.targetDate))}</strong></div>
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
            <span>${item.duty_role === 'IN_CHARGE' ? '⭐ ' : ''}${esc(item.full_name)}</span>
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
          <button type="button" class="btn btn-outline btn-sm" onclick="window.editDailyMember('${esc(item.staff_id)}', '${esc(item.work_date)}')">มอบหมายโซน</button>
        </div>
      </div>
    `).join('');
  };

  renderShiftColumn(res.dayShiftRoster, 'daily-d-counts', 'daily-d-list');
  renderShiftColumn(res.nightShiftRoster, 'daily-n-counts', 'daily-n-list');
}

window.editDailyMember = function (staffId, workDate) {
  const d = state.rosterData;
  if (!d) return;
  const staff = d.staff.find(s => s.staff_id === staffId);
  const existing = d.evaluation.cellMap[staffId]?.[workDate] || null;
  if (staff) {
    openInspectCellModal(staff, workDate, existing);
  }
};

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
      🏖️ โควตาหยุด ${esc(role)} วันนี้ <strong>${offCur}/${offMax}</strong>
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
    badge.style.display = pendingCount > 0 ? 'inline-block' : 'none';
    badge.textContent = String(pendingCount);
  }

  renderSwapsListView();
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
    const statusBadge = sw.status === 'PENDING'
      ? `<span class="kpi-pill warn">รอหัวหน้าพยาบาลอนุมัติ</span>`
      : (sw.status === 'APPROVED'
        ? `<span class="kpi-pill ok">✅ อนุมัติแล้ว</span>`
        : (sw.status === 'CANCELLED'
          ? `<span class="kpi-pill" style="background:#f1f5f9; color:#475569; border-color:#cbd5e1;">🚫 ยกเลิกโดยผู้ยื่น</span>`
          : `<span class="kpi-pill crit">❌ ปฏิเสธ</span>`));

    let detailHtml = '';
    if (sw.request_type === 'PRE_OFF_REQUEST') {
      const endD = sw.requester_end_date || sw.requester_date;
      const rangeTxt = endD !== sw.requester_date ? `${formatDMY(sw.requester_date)} ถึง ${formatDMY(endD)}` : formatDMY(sw.requester_date);
      detailHtml = `<div><strong>🏖️ ขอหยุด/ลาล่วงหน้า:</strong> ${esc(sw.requester_name)} (${esc(sw.requester_type)}) ขอ <strong>${esc(sw.requester_shift_code)}</strong> ช่วงวันที่ <strong>${esc(rangeTxt)}</strong></div>`;
    } else if (sw.request_type === 'SHIFT_BOOKING') {
      detailHtml = `<div><strong>ขอจองเวรล่วงหน้า:</strong> ${esc(sw.requester_name)} (${esc(sw.requester_type)}) จองเวร <strong>${esc(sw.requester_shift_code)}</strong> วันที่ <strong>${esc(formatDMY(sw.requester_date))}</strong></div>`;
    } else {
      detailHtml = `<div><strong>🔄 ขอแลกเวร [${esc(sw.requester_type)}↔${esc(sw.target_type)}]:</strong> ${esc(sw.requester_name)} (วันที่ ${esc(formatDMY(sw.requester_date))} เวร <strong>${esc(sw.requester_shift_code)}</strong>) ↔ ${esc(sw.target_name)} (วันที่ ${esc(formatDMY(sw.target_date))} เวร <strong>${esc(sw.target_shift_code)}</strong>)</div>`;
    }

    const actionBtns = sw.status === 'PENDING'
      ? `<div style="display:flex; justify-content:flex-end; gap:8px; margin-top:8px;">
          <button type="button" class="btn btn-success btn-sm btn-float-green" onclick="window.reviewSwap('${esc(sw.swap_id)}', 'APPROVED')">อนุมัติและลงตารางอัตโนมัติ</button>
          <button type="button" class="btn btn-danger btn-sm btn-float-red" onclick="window.reviewSwap('${esc(sw.swap_id)}', 'REJECTED')">ปฏิเสธ</button>
        </div>`
      : '';

    const unitPill = sw.unit_name ? `<span style="font-size:11px; font-weight:700; color:#0369a1; background:#e0f2fe; padding:2px 8px; border-radius:999px;">${esc(sw.unit_name)}</span>` : '';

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
        ${actionBtns}
      </div>
    `;
  }).join('');
}

window.reviewSwap = async function (swapId, decision) {
  try {
    await api(`/api/swaps/${encodeURIComponent(swapId)}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision })
    });
    showToast(decision === 'APPROVED' ? '✅ อนุมัติและอัปเดตตารางเวรเรียบร้อยแล้ว' : 'บันทึกการปฏิเสธคำขอเรียบร้อยแล้ว', 'success');
    await refreshAllCurrentUnitViews();
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

// ==================== TAB 4: STAFF, UNIT RULES, QUOTAS & PAYROLL ====================
function populateStaffAndRuleForms() {
  const d = state.rosterData;
  const ruleUnitSel = document.getElementById('rule-unit-select');
  const chosenRuleUnitId = ruleUnitSel?.value || state.ruleSelectedUnitId || state.currentUnitId;
  const u = state.units.find(x => x.unit_id === chosenRuleUnitId) || d?.unit;
  if (!u) return;
  state.ruleSelectedUnitId = u.unit_id;
  if (ruleUnitSel && ruleUnitSel.value !== u.unit_id) ruleUnitSel.value = u.unit_id;
  const ruleNameEl = document.getElementById('rule-unit-name');
  if (ruleNameEl) ruleNameEl.textContent = u.unit_name;
  document.getElementById('rule-min-rn-day').value = u.min_rn_day;
  document.getElementById('rule-max-rn-day').value = u.max_rn_day ?? u.min_rn_day;
  document.getElementById('rule-min-pn-day').value = u.min_pn_day;
  document.getElementById('rule-max-pn-day').value = u.max_pn_day ?? u.min_pn_day;
  document.getElementById('rule-min-rn-night').value = u.min_rn_night;
  document.getElementById('rule-max-rn-night').value = u.max_rn_night ?? u.min_rn_night;
  document.getElementById('rule-min-pn-night').value = u.min_pn_night;
  document.getElementById('rule-max-pn-night').value = u.max_pn_night ?? u.min_pn_night;
  document.getElementById('rule-quota-total-day').value = u.quota_total_day ?? ((u.max_rn_day ?? u.min_rn_day) + (u.max_pn_day ?? u.min_pn_day));
  document.getElementById('rule-quota-total-night').value = u.quota_total_night ?? ((u.max_rn_night ?? u.min_rn_night) + (u.max_pn_night ?? u.min_pn_night));
  document.getElementById('rule-max-consecutive').value = u.max_consecutive_shifts;
  document.getElementById('rule-max-consecutive-off').value = u.max_consecutive_off_days ?? 9;
  document.getElementById('rule-default-off-quota').value = u.default_off_quota ?? 15;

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
  const unitNameMap = {};
  for (const u of (state.units || [])) unitNameMap[u.unit_id] = u.unit_name;

  let sumD = 0;
  let sumN = 0;
  let sumHolWork = 0;
  let sumOT = 0;
  let sumHours = 0;
  let sumPay = 0;

  if (staffRowsSource.length === 0) {
    tbody.innerHTML = `<tr><td colspan="14" class="text-center" style="color:#64748b; padding:20px;">ยังไม่มีรายชื่อพยาบาลในระบบ — กดปุ่ม <strong>+ เพิ่มพยาบาล RN / ผู้ช่วย PN</strong> เพื่อเพิ่มบุคลากรเข้าทะเบียนกลาง</td></tr>`;
  } else {
    tbody.innerHTML = staffRowsSource.map(st => {
    const stat = statsMap[st.staff_id] || {
      count_d: 0, count_n: 0, count_holiday_work: 0, holiday_work_dates: [], count_ot: 0,
      used_off_total: 0, off_quota: d.unit.default_off_quota ?? 15, total_hours: 0,
      regular_allowance: 0, holiday_allowance: 0, ot_allowance: 0, total_allowance: 0
    };
    const holCount = Number(stat.count_holiday_work || 0);
    const holPay = Number(stat.holiday_allowance || 0);
    const regPay = Number(stat.regular_allowance || 0);
    const otPay = Number(stat.ot_allowance || 0);
    sumD += stat.count_d;
    sumN += stat.count_n;
    sumHolWork += holCount;
    sumOT += stat.count_ot;
    sumHours += stat.total_hours;
    sumPay += stat.total_allowance;

    const licText = st.staff_type === 'RN'
      ? `${esc(st.license_no || '-')}${st.license_expiry_date ? ` <small style="color:#64748b;">(หมดอายุ ${esc(formatDMY(st.license_expiry_date))})</small>` : ''}`
      : '<span style="color:#94a3b8;">- (สายสนับสนุน PN)</span>';

    const skillsText = [
      ...(st.skills || []),
      ...(st.is_float_pool ? ['🔄 Float Pool'] : [])
    ].join(', ') || '-';

    const overQ = stat.used_off_total > stat.off_quota;

    const holDatesDmy = (stat.holiday_work_dates || []).map(formatDMY).join(', ');
    const holCellHtml = holCount > 0
      ? `<span class="holiday-work-pill" title="ขึ้นเวรตรงวันหยุดไทย ${holCount} กะ (${esc(holDatesDmy)}) • ค่าเวรเรตพิเศษวันหยุด: ${holPay.toLocaleString()} ฿">${holCount}</span>`
      : '<span style="color:#94a3b8;">0</span>';

    const payBreakdownTip = `ค่าเวรวันปกติ: ${regPay.toLocaleString()} ฿ | ค่าเวรวันหยุดนักขัตฤกษ์ (เรตพิเศษ/OT): ${holPay.toLocaleString()} ฿ | ค่าเวรเสริม OT: ${otPay.toLocaleString()} ฿`;

    const assignedUnitId = (Array.isArray(st.assigned_units) && st.assigned_units.length > 0)
      ? st.assigned_units[0]
      : (st.primary_unit_id || '');
    const assignedUnitName = assignedUnitId ? (unitNameMap[assignedUnitId] || assignedUnitId) : '';
    const wardBadgeHtml = assignedUnitName
      ? `<div style="font-size:11px; color:#0369a1; margin-top:2px;">Ward: ${esc(assignedUnitName)}</div>`
      : `<div style="font-size:11px; color:#94a3b8; margin-top:2px;">ยังไม่สังกัด Ward</div>`;

    return `
      <tr>
        <td><strong>${esc(st.staff_id)}</strong><div style="font-size:11px;color:#64748b;">${esc(st.employee_code)}</div></td>
        <td>${esc(st.staff_type)}</td>
        <td><strong>${esc(st.full_name)}</strong>${wardBadgeHtml}</td>
        <td>${esc(st.clinical_ladder)}</td>
        <td>${licText}</td>
        <td style="font-size:12px;">${esc(skillsText)}</td>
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
        <td class="text-right" title="${esc(payBreakdownTip)}"><strong>${stat.total_allowance.toLocaleString()}</strong></td>
        <td class="text-center">
          <button type="button" class="btn btn-sm btn-float-blue" onclick="window.openEditStaffModal('${esc(st.staff_id)}')">แก้ไข</button>
        </td>
      </tr>
    `;
  }).join('');
  }

  tfoot.innerHTML = `
    <tr>
      <td colspan="6">รวมทั้งหมด (${staffRowsSource.length} คน)</td>
      <td class="text-center">${sumD}</td>
      <td class="text-center">${sumN}</td>
      <td class="text-center">${sumHolWork}</td>
      <td class="text-center">${sumOT}</td>
      <td class="text-center">-</td>
      <td class="text-right">${sumHours.toLocaleString()} ชม.</td>
      <td class="text-right">${sumPay.toLocaleString()} ฿</td>
      <td></td>
    </tr>
  `;
}

async function loadAuditLogs() {
  const el = document.getElementById('audit-log-list');
  if (!el) return;
  const res = await api('/api/audits?limit=25');
  const logs = res.data || [];
  if (logs.length === 0) {
    el.innerHTML = `<div style="color:#94a3b8;">ยังไม่มีประวัติการดำเนินการ</div>`;
    return;
  }
  el.innerHTML = logs.map(l => `
    <div style="padding:6px 0; border-bottom:1px dashed #e2e8f0; font-size:12.5px; display:flex; justify-content:space-between; gap:12px;">
      <div><strong>[${esc(l.action)}]</strong> ${esc(formatDisplayTextDates(l.detail))} <span style="color:#64748b;">— โดย ${esc(l.actor)}</span></div>
      <div style="color:#64748b; white-space:nowrap;">${esc(formatDateTimeDMY(l.created_at))}</div>
    </div>
  `).join('');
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

window.openEditStaffModal = function (staffId) {
  const st = state.rosterData?.allPoolStaff?.find(x => x.staff_id === staffId)
    || state.rosterData?.allUnitStaff?.find(x => x.staff_id === staffId);
  if (!st) return;
  document.getElementById('modal-staff-title').textContent = `แก้ไขข้อมูลบุคลากร (${st.staff_id})`;
  document.getElementById('st-id').value = st.staff_id;
  document.getElementById('st-type').value = st.staff_type;
  document.getElementById('st-ladder').value = st.clinical_ladder;
  document.getElementById('st-prefix').value = st.prefix;
  document.getElementById('st-fname').value = st.first_name;
  document.getElementById('st-lname').value = st.last_name;
  document.getElementById('st-empcode').value = st.employee_code;
  document.getElementById('st-license').value = st.license_no || '';
  document.getElementById('st-license-exp').value = st.license_expiry_date || '';
  document.getElementById('st-phone').value = st.phone || '';
  document.getElementById('st-float').checked = Boolean(st.is_float_pool);
  toggleRnLicenseVisibility();
  setStaffModalSkills(st.skills || []);
  document.getElementById('modal-staff').style.display = 'flex';
};

function toggleRnLicenseVisibility() {
  const type = document.getElementById('st-type').value;
  const grp = document.getElementById('rn-license-group');
  const prefixEl = document.getElementById('st-prefix');
  const ladderEl = document.getElementById('st-ladder');
  if (type === 'PN') {
    grp.style.display = 'none';
    if (prefixEl.value === 'พว.') prefixEl.value = 'ผช.';
    if (!['PN1', 'PN2'].includes(ladderEl.value)) ladderEl.value = 'PN1';
  } else {
    grp.style.display = 'grid';
    if (prefixEl.value === 'ผช.') prefixEl.value = 'พว.';
    if (['PN1', 'PN2'].includes(ladderEl.value)) ladderEl.value = 'N2';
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
  const toggleUnitsDrawer = () => {
    if (!appShell) return;
    appShell.classList.toggle('units-collapsed');
  };
  document.getElementById('btn-collapse-units')?.addEventListener('click', toggleUnitsDrawer);
  document.getElementById('btn-stage-reopen-units')?.addEventListener('click', () => {
    appShell?.classList.remove('units-collapsed');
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
    const item = e.target.closest('.unit-drawer-item[data-unit-id]');
    if (!item) return;
    const nextUnitId = item.dataset.unitId;
    if (!nextUnitId) return;
    const wasCommandTab = state.activeTab === 'swaps' || state.activeTab === 'staff';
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

  document.querySelectorAll('.brush-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextBrush = state.activeBrush === btn.dataset.brush ? '' : btn.dataset.brush;
      setActiveBrush(nextBrush, false);
    });
  });

  const tbody = document.getElementById('roster-tbody');
  tbody.addEventListener('click', (e) => {
    if (e.target.closest('.q-step-btn')) return;
    const sumTd = e.target.closest('.sum-filter-cell');
    if (sumTd) {
      toggleRowGreenHighlight(sumTd.dataset.sumStaff, sumTd.dataset.sumFilter);
      return;
    }
    const td = e.target.closest('.r-cell');
    if (!td) return;
    applyBrushToCell(td.dataset.staff, td.dataset.date);
  });

  document.getElementById('btn-auto-generate').addEventListener('click', async () => {
    if (!confirm(`ต้องการจัดตารางเวรอัตโนมัติ (เวร D 07:00-19:00 / เวร N 19:00-07:00) ประจำเดือน ${formatMonthMMYYYY(state.currentMonth)} ใช่หรือไม่?\n(ระบบจะล็อกและคงเวร/วันหยุดที่จองและอนุมัติแล้ว รวมถึงวันลา VAC / SICK / TRN ไว้ให้โดยอัตโนมัติ)`)) return;
    try {
      const res = await api('/api/roster/auto-generate', {
        method: 'POST',
        body: JSON.stringify({ unitId: state.currentUnitId, month: state.currentMonth, preserveLeaves: true, preserveApproved: true })
      });
      state.rosterData = res;
      renderTopKpis();
      renderSafetyBanner();
      renderRosterMatrix();
      renderStaffPayrollTable();
      renderRequesterInlineQuota();
      await loadDailyDutyBoard();
      await loadAuditLogs();
      const kept = Number(res.genInfo?.preservedCells || 0);
      showToast(`✨ จัดตารางเวร D/N อัตโนมัติสำเร็จ${kept > 0 ? ` (ล็อกรายการที่อนุมัติ/ลาไว้ ${kept} ช่อง)` : ''} — ปลอด NXD และ D/N ไม่เกิน 3 วันติด`, 'success');
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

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

  document.getElementById('btn-clear-roster').addEventListener('click', () => {
    const unitName = state.rosterData?.unit?.unit_name || state.currentUnitId || '-';
    const monthLabel = formatThaiMonthLabel(state.currentMonth);
    const infoEl = document.getElementById('clear-roster-target-info');
    if (infoEl) infoEl.textContent = `${unitName} • ประจำเดือน ${monthLabel}`;

    const pwdEl = document.getElementById('clear-roster-password');
    const errEl = document.getElementById('clear-roster-error');
    const toggleBtn = document.getElementById('btn-toggle-clear-pwd');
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
      const res = await api('/api/roster/clear', {
        method: 'POST',
        body: JSON.stringify({
          unitId: state.currentUnitId,
          month: state.currentMonth,
          confirm_password: confirmPassword
        })
      });
      document.getElementById('modal-clear-roster').style.display = 'none';
      state.rosterData = res;
      renderTopKpis();
      renderSafetyBanner();
      renderRosterMatrix();
      renderStaffPayrollTable();
      renderRequesterInlineQuota();
      await loadAuditLogs();
      showToast(`ล้างตารางเวรเดือน ${formatMonthMMYYYY(state.currentMonth)} เรียบร้อยแล้ว`, 'warning');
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
  const closeExportMenu = () => {
    if (!exportWrap) return;
    exportWrap.classList.remove('open');
    if (exportMenuBtn) exportMenuBtn.setAttribute('aria-expanded', 'false');
  };
  if (exportMenuBtn && exportWrap) {
    exportMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !exportWrap.classList.contains('open');
      exportWrap.classList.toggle('open', willOpen);
      exportMenuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
    document.addEventListener('click', (e) => {
      if (!exportWrap.contains(e.target)) closeExportMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeExportMenu();
    });
  }

  document.getElementById('btn-export-csv').addEventListener('click', () => {
    closeExportMenu();
    exportMonthlyCsv();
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
  document.getElementById('rule-unit-select')?.addEventListener('change', (e) => {
    state.ruleSelectedUnitId = e.target.value;
    populateStaffAndRuleForms();
  });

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
      await api('/api/swaps', { method: 'POST', body: JSON.stringify(payload) });
      document.getElementById('swap-reason').value = '';
      showToast('ส่งคำขอเข้าสู่ระบบเรียบร้อยแล้ว รอหัวหน้าพยาบาลพิจารณาอนุมัติ', 'success');
      await loadSwapsList();
      await loadAuditLogs();
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

  // Tab 4 Unit Rules & Bulk Quota Buttons
  document.getElementById('form-unit-rules').addEventListener('submit', async (e) => {
    e.preventDefault();
    const targetRuleUnitId = document.getElementById('rule-unit-select')?.value || state.ruleSelectedUnitId || state.currentUnitId;
    const u = state.units.find(x => x.unit_id === targetRuleUnitId) || state.rosterData?.unit;
    if (!u) return;
    const minRnD = Number(document.getElementById('rule-min-rn-day').value);
    const maxRnD = Math.max(minRnD, Number(document.getElementById('rule-max-rn-day').value));
    const minPnD = Number(document.getElementById('rule-min-pn-day').value);
    const maxPnD = Math.max(minPnD, Number(document.getElementById('rule-max-pn-day').value));
    const minRnN = Number(document.getElementById('rule-min-rn-night').value);
    const maxRnN = Math.max(minRnN, Number(document.getElementById('rule-max-rn-night').value));
    const minPnN = Number(document.getElementById('rule-min-pn-night').value);
    const maxPnN = Math.max(minPnN, Number(document.getElementById('rule-max-pn-night').value));
    try {
      await api(`/api/units/${encodeURIComponent(u.unit_id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...u,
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
          max_consecutive_shifts: Number(document.getElementById('rule-max-consecutive').value),
          max_consecutive_off_days: Number(document.getElementById('rule-max-consecutive-off').value),
          default_off_quota: Number(document.getElementById('rule-default-off-quota').value),
          apply_default_off_quota_month: state.currentMonth,
          apply_default_off_quota_all_staff: true,
          zones_list: Array.isArray(u.zones_list) ? u.zones_list : []
        })
      });
      const unitsRes = await api('/api/units');
      if (unitsRes.data) {
        const uScope = state.currentUser?.rbac_role === 'HEAD_NURSE' ? (state.currentUser?.abac_unit_scope || []) : [];
        state.units = uScope.length > 0 ? unitsRes.data.filter(x => uScope.includes(x.unit_id)) : unitsRes.data;
      }
      showToast(`บันทึกเกณฑ์แผนก ${u.unit_name} และอัปเดตโควตาการหยุดให้บุคลากรทุกคนเรียบร้อยแล้ว`, 'success');
      await refreshAllCurrentUnitViews();
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

  const adjustWholeUnitQuota = async (delta) => {
    const targetRuleUnitId = document.getElementById('rule-unit-select')?.value || state.ruleSelectedUnitId || state.currentUnitId;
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
  document.getElementById('btn-unit-quota-minus').addEventListener('click', () => adjustWholeUnitQuota(-1));
  document.getElementById('btn-unit-quota-plus').addEventListener('click', () => adjustWholeUnitQuota(1));
  document.getElementById('btn-unit-quota-sync').addEventListener('click', () => {
    const targetRuleUnitId = document.getElementById('rule-unit-select')?.value || state.ruleSelectedUnitId || state.currentUnitId;
    window.syncUnitOffQuotaFromShifts(targetRuleUnitId);
  });

  document.getElementById('form-shift-rates').addEventListener('submit', async (e) => {
    e.preventDefault();
    await Promise.all([
      api('/api/shifts/D', {
        method: 'PUT',
        body: JSON.stringify({
          rn_allowance_rate: Number(document.getElementById('rate-d-rn').value),
          pn_allowance_rate: Number(document.getElementById('rate-d-pn').value),
          rn_ot_rate: Number(document.getElementById('rate-d-rn-ot').value),
          pn_ot_rate: Number(document.getElementById('rate-d-pn-ot').value)
        })
      }),
      api('/api/shifts/N', {
        method: 'PUT',
        body: JSON.stringify({
          rn_allowance_rate: Number(document.getElementById('rate-n-rn').value),
          pn_allowance_rate: Number(document.getElementById('rate-n-pn').value),
          rn_ot_rate: Number(document.getElementById('rate-n-rn-ot').value),
          pn_ot_rate: Number(document.getElementById('rate-n-pn-ot').value)
        })
      })
    ]);
    showToast('💾 บันทึกอัตราค่าตอบแทนเวร D และ N เรียบร้อยแล้ว', 'success');
    await refreshAllCurrentUnitViews();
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

  document.getElementById('st-type').addEventListener('change', toggleRnLicenseVisibility);
  document.getElementById('btn-open-add-staff').addEventListener('click', () => {
    document.getElementById('modal-staff-title').textContent = 'เพิ่มบุคลากรทางการพยาบาลใหม่ (RN / PN)';
    document.getElementById('st-id').value = '';
    document.getElementById('st-type').value = 'RN';
    document.getElementById('st-ladder').value = 'N2';
    document.getElementById('st-prefix').value = 'พว.';
    document.getElementById('st-fname').value = '';
    document.getElementById('st-lname').value = '';
    document.getElementById('st-empcode').value = '';
    document.getElementById('st-license').value = '';
    document.getElementById('st-license-exp').value = '2029-12-31';
    document.getElementById('st-phone').value = '';
    document.getElementById('st-float').checked = false;
    toggleRnLicenseVisibility();
    setStaffModalSkills([]);
    document.getElementById('modal-staff').style.display = 'flex';
  });

  document.getElementById('form-staff-modal').addEventListener('submit', async (e) => {
    e.preventDefault();
    const existingId = document.getElementById('st-id').value.trim();
    const staffTypeVal = document.getElementById('st-type').value;
    const payload = {
      staff_id: existingId || undefined,
      staff_type: staffTypeVal,
      clinical_ladder: document.getElementById('st-ladder').value,
      prefix: document.getElementById('st-prefix').value,
      first_name: document.getElementById('st-fname').value,
      last_name: document.getElementById('st-lname').value,
      employee_code: document.getElementById('st-empcode').value,
      license_no: document.getElementById('st-license').value,
      license_expiry_date: document.getElementById('st-license-exp').value,
      phone: document.getElementById('st-phone').value,
      skills: Array.isArray(state.selectedStaffSkills) ? [...state.selectedStaffSkills] : [],
      is_float_pool: document.getElementById('st-float').checked,
      status: 'ACTIVE'
    };
    try {
      const url = existingId ? `/api/staff/${encodeURIComponent(existingId)}` : '/api/staff';
      const method = existingId ? 'PUT' : 'POST';
      await api(url, { method, body: JSON.stringify(payload) });
      closeSkillsDropdown();
      document.getElementById('modal-staff').style.display = 'none';
      showToast('💾 บันทึกข้อมูลบุคลากรเรียบร้อยแล้ว', 'success');
      await refreshAllCurrentUnitViews();
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

  document.getElementById('form-cell-modal').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      unit_id: state.currentUnitId,
      staff_id: document.getElementById('cell-staff-id').value,
      work_date: document.getElementById('cell-work-date').value,
      shift_code: document.getElementById('cell-shift-code').value,
      duty_role: document.getElementById('cell-duty-role').value,
      explicit_role: true,
      assigned_zone: document.getElementById('cell-zone').value,
      is_overtime: document.getElementById('cell-is-ot').checked,
      note: document.getElementById('cell-note').value
    };
    try {
      await api('/api/roster/cell', { method: 'POST', body: JSON.stringify(payload) });
      document.getElementById('modal-cell').style.display = 'none';
      showToast('บันทึกข้อมูลช่องตารางเวรเรียบร้อยแล้ว', 'success');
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

  document.getElementById('btn-open-add-unit').addEventListener('click', () => {
    document.getElementById('modal-unit').style.display = 'flex';
  });
  document.getElementById('form-unit-modal').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = document.getElementById('new-unit-code').value.trim().toUpperCase();
    const minRnD = Number(document.getElementById('new-min-rn-d').value);
    const maxRnDEl = document.getElementById('new-max-rn-d');
    const maxRnD = maxRnDEl ? Math.max(minRnD, Number(maxRnDEl.value)) : minRnD;
    const minPnD = Number(document.getElementById('new-min-pn-d').value);
    const minRnN = Number(document.getElementById('new-min-rn-n').value);
    const minPnN = Number(document.getElementById('new-min-pn-n').value);
    const payload = {
      unit_id: code,
      unit_code: code,
      unit_type: document.getElementById('new-unit-type').value,
      unit_name: document.getElementById('new-unit-name').value.trim(),
      min_rn_day: minRnD,
      max_rn_day: maxRnD,
      min_pn_day: minPnD,
      max_pn_day: minPnD,
      min_rn_night: minRnN,
      max_rn_night: minRnN,
      min_pn_night: minPnN,
      max_pn_night: minPnN
    };
    try {
      const res = await api('/api/units', { method: 'POST', body: JSON.stringify(payload) });
      state.units.push(res.data);
      state.currentUnitId = res.data.unit_id;
      renderUnitSelectors();
      document.getElementById('modal-unit').style.display = 'none';
      showToast(`สร้างแผนก ${res.data.unit_name} เรียบร้อยแล้ว`, 'success');
      await refreshAllCurrentUnitViews();
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

  const openHolidaysBtn = document.getElementById('btn-open-holidays');
  if (openHolidaysBtn) {
    openHolidaysBtn.addEventListener('click', () => {
      const defaultDate = `${state.currentMonth || state.todayDate.slice(0, 7)}-01`;
      const holDateEl = document.getElementById('hol-input-date');
      if (holDateEl && !holDateEl.value) holDateEl.value = defaultDate;
      renderHolidaysModalTable();
      document.getElementById('modal-holidays').style.display = 'flex';
    });
  }

  const syncHolidaysBtn = document.getElementById('btn-sync-thai-holidays');
  if (syncHolidaysBtn) {
    syncHolidaysBtn.addEventListener('click', async () => {
      syncHolidaysBtn.disabled = true;
      const origTxt = syncHolidaysBtn.textContent;
      syncHolidaysBtn.textContent = '⏳ กำลังซิงก์...';
      try {
        const res = await api('/api/holidays/sync', {
          method: 'POST',
          body: JSON.stringify({ unit_id: state.currentUnitId })
        });
        syncAllHolidaysState(res.allHolidays || []);
        renderHolidaysModalTable();
        await refreshAllCurrentUnitViews();
        const modeLabel = res.syncMode === 'online_google_ics'
          ? 'ซิงก์ปฏิทินวันหยุดประเทศไทยออนไลน์สำเร็จ'
          : 'ซิงก์ฐานข้อมูลวันหยุดราชการไทยมาตรฐานในเครื่องสำเร็จ';
        showToast(`🇹🇭 ${modeLabel} (อัปเดต ${res.upsertedCount} วัน)`, 'success');
      } catch (err) {
        showToast(`⛔ ${err.message}`, 'error');
      } finally {
        syncHolidaysBtn.disabled = false;
        syncHolidaysBtn.textContent = origTxt;
      }
    });
  }

  const addHolidayForm = document.getElementById('form-add-holiday');
  if (addHolidayForm) {
    addHolidayForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const holiday_date = document.getElementById('hol-input-date').value;
      const holiday_type = document.getElementById('hol-input-type').value;
      const holiday_name_th = document.getElementById('hol-input-name').value.trim();
      if (!holiday_date || !holiday_name_th) return;
      try {
        const res = await api('/api/holidays', {
          method: 'POST',
          body: JSON.stringify({
            unit_id: state.currentUnitId,
            holiday_date,
            holiday_type,
            holiday_name_th
          })
        });
        document.getElementById('hol-input-name').value = '';
        syncAllHolidaysState(res.allHolidays || []);
        renderHolidaysModalTable();
        await refreshAllCurrentUnitViews();
        showToast(`🇹🇭 บันทึกวันหยุด "${holiday_name_th}" (${holiday_date}) เรียบร้อยแล้ว`, 'success');
      } catch (err) {
        showToast(`⛔ ${err.message}`, 'error');
      }
    });
  }
}

function renderHolidaysModalTable() {
  const tbody = document.getElementById('holidays-modal-tbody');
  if (!tbody) return;
  const activeYear = (state.currentMonth || state.todayDate || '').slice(0, 4);
  const yearHolidays = (state.holidays || []).filter(h => !activeYear || String(h.holiday_date).startsWith(`${activeYear}-`));
  if (yearHolidays.length === 0) {
    const activeYearBe = activeYear ? Number(activeYear) + 543 : '';
    tbody.innerHTML = `<tr><td colspan="5" class="text-center" style="color:#94a3b8; padding:18px;">ไม่พบรายการวันหยุดในปี พ.ศ. ${esc(activeYearBe)} — กดปุ่มซิงก์หรือเพิ่มวันหยุดด้านบน</td></tr>`;
    return;
  }
  const typeLabelMap = {
    PUBLIC: 'วันหยุดราชการ',
    SUBSTITUTE: 'วันหยุดชดเชย',
    SPECIAL: 'วันหยุดพิเศษ'
  };
  const srcLabelMap = {
    SEED: 'ฐานข้อมูลไทยในตัว',
    ONLINE_SYNC: 'ซิงก์ออนไลน์',
    CUSTOM: 'กำหนดเอง'
  };
  tbody.innerHTML = yearHolidays.map(h => {
    const inCurMonth = state.currentMonth && String(h.holiday_date).startsWith(`${state.currentMonth}-`);
    return `
      <tr style="${inCurMonth ? 'background:#fffbeb;' : ''}">
        <td><strong>${esc(formatDMY(h.holiday_date))}</strong>${inCurMonth ? ' <small style="color:#d97706;font-weight:700;">(เดือนนี้)</small>' : ''}</td>
        <td>🇹🇭 <strong>${esc(h.holiday_name_th)}</strong></td>
        <td>${esc(typeLabelMap[h.holiday_type] || h.holiday_type)}</td>
        <td><small style="color:#64748b;">${esc(srcLabelMap[h.source] || h.source)}</small></td>
        <td class="text-center">
          <button type="button" class="btn btn-danger-outline btn-sm" onclick="window.removeThaiHoliday('${esc(h.holiday_date)}')">ลบ</button>
        </td>
      </tr>
    `;
  }).join('');
}

window.removeThaiHoliday = async function (holidayDate) {
  try {
    const res = await api(`/api/holidays/${encodeURIComponent(holidayDate)}?unitId=${encodeURIComponent(state.currentUnitId)}`, {
      method: 'DELETE'
    });
    syncAllHolidaysState(res.allHolidays || []);
    renderHolidaysModalTable();
    await refreshAllCurrentUnitViews();
    showToast(`ลบวันหยุดวันที่ ${holidayDate} เรียบร้อยแล้ว`, 'warning');
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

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

async function openAdminAccountsModal() {
  const modal = document.getElementById('modal-admin-accounts');
  if (!modal) return;
  try {
    const [setRes, usersRes] = await Promise.all([
      api('/api/settings'),
      api('/api/auth/users')
    ]);
    const s = setRes.data || {};
    document.getElementById('set-hospital-name').value = s.hospital_name || state.hospitalName || '';
    document.getElementById('set-max-months').value = s.advance_booking_max_months || 2;
    document.getElementById('set-master-pin').value = '';

    resetAdminUserForm();
    renderAdminUsersTable(usersRes.data || []);
    modal.style.display = 'flex';
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
}

function resetAdminUserForm() {
  const idEl = document.getElementById('ua-auth-id');
  if (idEl) idEl.value = '';
  const nameEl = document.getElementById('ua-display-name');
  if (nameEl) nameEl.value = '';
  const unameEl = document.getElementById('ua-username');
  if (unameEl) unameEl.value = '';
  const pwdEl = document.getElementById('ua-password');
  if (pwdEl) {
    pwdEl.value = '';
    pwdEl.required = true;
    pwdEl.placeholder = 'อย่างน้อย 4 ตัว';
  }
  const pwdLbl = document.getElementById('ua-password-label');
  if (pwdLbl) pwdLbl.innerHTML = 'รหัสผ่าน <span class="req-star">*</span>';
  const pinEl = document.getElementById('ua-pin');
  if (pinEl) {
    pinEl.value = '';
    pinEl.placeholder = 'เช่น 1234 (ไม่บังคับ)';
  }
  const roleEl = document.getElementById('ua-role');
  if (roleEl) roleEl.value = 'ADMIN';
  const titleEl = document.getElementById('ua-form-title');
  if (titleEl) titleEl.textContent = 'เพิ่ม / อัปเดตบัญชีผู้ใช้งาน';
  const submitBtn = document.getElementById('btn-ua-submit');
  if (submitBtn) submitBtn.textContent = 'บันทึกบัญชีผู้ใช้';
  const cancelBtn = document.getElementById('btn-ua-cancel-edit');
  if (cancelBtn) cancelBtn.style.display = 'none';
}

window.openEditAdminUser = function (authId) {
  const u = (state.adminUsersList || []).find(x => x.auth_id === authId);
  if (!u) return;
  if (u.rbac_role === 'SUPER_ADMIN' && state.currentUser?.rbac_role !== 'SUPER_ADMIN') {
    showToast('เฉพาะ SUPER_ADMIN เท่านั้นที่แก้ไขบัญชีนี้ได้', 'error');
    return;
  }
  const idEl = document.getElementById('ua-auth-id');
  if (idEl) idEl.value = u.auth_id || '';
  const nameEl = document.getElementById('ua-display-name');
  if (nameEl) nameEl.value = u.display_name || '';
  const unameEl = document.getElementById('ua-username');
  if (unameEl) unameEl.value = u.username || '';
  const pwdEl = document.getElementById('ua-password');
  if (pwdEl) {
    pwdEl.value = '';
    pwdEl.required = false;
    pwdEl.placeholder = 'เว้นว่างหากไม่เปลี่ยนรหัส';
  }
  const pwdLbl = document.getElementById('ua-password-label');
  if (pwdLbl) pwdLbl.textContent = 'รหัสผ่านใหม่ (ไม่บังคับ)';
  const pinEl = document.getElementById('ua-pin');
  if (pinEl) {
    pinEl.value = '';
    pinEl.placeholder = 'เว้นว่างหากไม่เปลี่ยน PIN';
  }
  const roleEl = document.getElementById('ua-role');
  if (roleEl) {
    const mappedRole = u.rbac_role === 'NURSE' ? 'RN' : (u.rbac_role || 'ADMIN');
    roleEl.value = mappedRole;
  }
  const titleEl = document.getElementById('ua-form-title');
  if (titleEl) titleEl.textContent = `แก้ไขบัญชีผู้ใช้งาน (${u.username})`;
  const submitBtn = document.getElementById('btn-ua-submit');
  if (submitBtn) submitBtn.textContent = 'อัปเดตบัญชีผู้ใช้';
  const cancelBtn = document.getElementById('btn-ua-cancel-edit');
  if (cancelBtn) cancelBtn.style.display = '';
  if (nameEl) {
    nameEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    nameEl.focus();
  }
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
      if (state.authToken) localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, state.authToken);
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
        if (errEl) {
          errEl.textContent = `บัญชีระดับบุคลากร (${res.user.rbac_role}) กรุณาเข้าใช้งานที่หน้าจองกะพยาบาล (/nurse)`;
          errEl.style.display = 'block';
        }
        return;
      }
      state.authToken = res.session?.token || '';
      if (state.authToken) localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, state.authToken);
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
    try {
      await api('/api/auth/logout', { method: 'POST', body: JSON.stringify({ token: state.authToken }) });
    } catch (e) { }
    state.authToken = '';
    state.currentUser = null;
    localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    await initAuthGate(true);
    showToast('ออกจากระบบเรียบร้อยแล้ว', 'info');
  });

  document.getElementById('btn-open-accounts-modal')?.addEventListener('click', openAdminAccountsModal);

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

  document.getElementById('btn-ua-cancel-edit')?.addEventListener('click', resetAdminUserForm);

  document.getElementById('form-admin-user-create')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const authIdVal = document.getElementById('ua-auth-id')?.value.trim() || '';
    const pwdVal = document.getElementById('ua-password').value;
    if (!authIdVal && !pwdVal) {
      showToast('กรุณากรอกรหัสผ่านสำหรับบัญชีใหม่', 'error');
      return;
    }
    try {
      const savedRes = await api('/api/auth/users', {
        method: 'POST',
        body: JSON.stringify({
          auth_id: authIdVal || undefined,
          display_name: document.getElementById('ua-display-name').value.trim(),
          username: document.getElementById('ua-username').value.trim(),
          password: pwdVal || undefined,
          pin: (document.getElementById('ua-pin')?.value || '').trim() || undefined,
          rbac_role: document.getElementById('ua-role').value,
          abac_unit_scope: []
        })
      });
      if (savedRes.data && state.currentUser?.auth_id === savedRes.data.auth_id) {
        state.currentUser = savedRes.data;
        renderLoggedInUserBadge();
      }
      resetAdminUserForm();
      const usersRes = await api('/api/auth/users');
      renderAdminUsersTable(usersRes.data || []);
      if (state.currentUnitId) await refreshAllCurrentUnitViews();
      showToast(authIdVal ? 'อัปเดตบัญชีผู้ใช้งานเรียบร้อยแล้ว' : 'บันทึกบัญชีผู้ใช้งานเรียบร้อยแล้ว', 'success');
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });
}

window.addEventListener('DOMContentLoaded', () => {
  bindAuthGateEvents();
  initAuthGate().catch(err => {
    console.error('Auth init error:', err);
    showToast(`ไม่สามารถโหลดสถานะการเข้าสู่ระบบได้: ${err.message}`, 'error');
  });
});
