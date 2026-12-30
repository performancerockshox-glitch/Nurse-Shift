/**
 * Frontend Controller — Nurse Self-Service Shift Booking Portal (/nurse)
 * รองรับทั้งมือถือ (Mobile-First Slide-Up Bottom Sheet) และคอมพิวเตอร์ (Desktop 2-Column)
 */

const AuthSession = window.SmartNurseAuth;
const STORAGE_SESSION_KEY = AuthSession.KEYS.NURSE_STAFF_ID;
const STORAGE_TOKEN_KEY = AuthSession.KEYS.NURSE_TOKEN;
const NP_MANAGER_ROLES = AuthSession.MANAGER_ROLES;

function getUnifiedNurseToken() {
  return AuthSession.getToken();
}

const npState = {
  directory: null,
  staffId: '',
  unitId: '',
  currentUser: null,
  authToken: getUnifiedNurseToken(),
  currentMonth: '',
  roster: null,
  selectedDate: '',
  activeTab: 'calendar',
  actionMode: 'SHIFT_BOOKING', // SHIFT_BOOKING | PRE_OFF_REQUEST | SWAP
  selectedBookShift: 'D',
  reqFilter: 'ALL',
  bookWardMode: 'HOME', // HOME | CROSS_WARD (ใช้เฉพาะในโหมด SHIFT_BOOKING)
  crossWard: null,
  crossWardAll: null,
  cwUnitFilter: 'ALL',
  cwShiftFilter: 'ALL'
};

const {
  SWAP_STATUS,
  DUTY_ROLE_LABELS,
  SWAP_STATUS_LABELS,
  REQUEST_TYPE_LABELS,
  DAY_ICON_SVG,
  NIGHT_ICON_SVG,
  VAC_V_ICON_SVG: npVacVIconSvg,
  ICONS,
  syncRuntimePolicy,
  getRuntimePolicy,
  resolveStaffMinHours,
  formatShiftHoursRange,
  formatShiftTimeLabel,
  buildBookingRuleSummaryText,
  isAutoFillNote,
  esc,
  formatDMY,
  formatMonthMMYYYY,
  formatThaiMonthLabel,
  formatThaiFullDate,
  formatThaiShortHeroDate,
  getThaiTimeGreetingHtml,
  formatDisplayTextDates,
  getLastDayOfMonthIso,
  syncSelectPinHint,
  createToast
} = window.SmartNurseUI;
const npMoney3dSvg = ICONS.money3dSvg;
const showToast = createToast({ containerId: 'np-toast-container', toastClass: 'np-toast', durationMs: 4200 });

const npApi = window.SmartNurseUI.createApiClient({
  getToken: () => npState.authToken,
  checkSuccessFlag: false,
  isUnauthorized: (res, _data, url) => res.status === 401 && !url.includes('/login'),
  onUnauthorized: () => showLoginScreen('expired'),
  buildErrorMessage: (res, data) => data.message || `เกิดข้อผิดพลาด (${res.status})`
});

const formatThaiMonth = formatThaiMonthLabel;

function isMobileViewport() {
  return window.innerWidth < 1024;
}

// ==================== LOGIN SCREEN ====================
async function loadDirectory() {
  const dir = await npApi('/api/nurse/directory');
  syncRuntimePolicy(dir);
  npState.directory = dir;
  npState.currentMonth = npState.currentMonth || dir.currentMonth;

  const hospEl = document.getElementById('login-hospital-title');
  if (hospEl) hospEl.textContent = dir.hospitalName;

  const unitSel = document.getElementById('login-unit');
  if (unitSel) {
    unitSel.innerHTML = (dir.units || [])
      .map(u => `<option value="${esc(u.unit_id)}">${esc(u.unit_name)}</option>`)
      .join('');
  }
  renderLoginStaffOptions();
}

function renderLoginStaffOptions() {
  const dir = npState.directory;
  if (!dir) return;
  const unitId = document.getElementById('login-unit')?.value || '';
  const query = String(document.getElementById('login-staff-search')?.value || '').trim().toLowerCase();
  const staffSel = document.getElementById('login-staff');
  if (!staffSel) return;

  const filtered = (dir.staff || []).filter(s => {
    const unitsForStaff = Array.isArray(s.assigned_units) ? s.assigned_units : [];
    const inSelectedUnit = !unitId
      || unitsForStaff.includes(unitId)
      || s.primary_unit_id === unitId
      || (unitsForStaff.length === 0 && !s.primary_unit_id);
    if (!inSelectedUnit) return false;
    if (!query) return true;
    return (
      String(s.full_name || '').toLowerCase().includes(query) ||
      String(s.staff_id || '').toLowerCase().includes(query) ||
      String(s.employee_code || '').toLowerCase().includes(query)
    );
  });

  if (filtered.length === 0) {
    staffSel.innerHTML = `<option value="">-- ไม่พบรายชื่อที่ค้นหา --</option>`;
  } else {
    staffSel.innerHTML = filtered.map(s =>
      `<option value="${esc(s.staff_id)}" data-pin-hint="${esc(s.pin_demo_hint || '')}">[${esc(s.staff_type)} • ${esc(s.clinical_ladder)}] ${esc(s.full_name)} (${esc(s.employee_code)})</option>`
    ).join('');
  }
  refreshNursePinHint();
}

function refreshNursePinHint() {
  syncSelectPinHint({
    selectId: 'login-staff',
    hintId: 'login-pin-hint',
    attrName: 'data-pin-hint',
    formatMessage: pin => `💡 สำหรับทดลองใช้งาน: เลข 4 ตัวท้ายของบุคลากรท่านนี้คือ ${pin}`,
    hideWhenEmpty: true
  });
}

let npRedirectingToLogin = false;

async function showLoginScreen(reason = '') {
  if (npRedirectingToLogin) return;
  npRedirectingToLogin = true;
  closeBottomSheet();
  const tok = npState.authToken || getUnifiedNurseToken();
  npState.authToken = '';
  npState.staffId = '';
  npState.currentUser = null;
  await AuthSession.logout(tok);
  const nextParam = encodeURIComponent('/nurse' + window.location.search);
  const reasonParam = reason ? `&reason=${encodeURIComponent(reason)}` : '';
  window.location.replace(`/mobile?next=${nextParam}${reasonParam}`);
}

function showPortalApp() {
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('portal-app').style.display = 'block';
}

// ==================== LOAD PERSONAL ROSTER ====================
async function loadNurseRoster(keepSelectedDate = true) {
  if (!npState.staffId) return;
  const chosenUnit = npState.unitId || npState.roster?.unit?.unit_id || '';
  const unitParam = chosenUnit ? `&unitId=${encodeURIComponent(chosenUnit)}` : '';
  const url = `/api/nurse/me-roster?staffId=${encodeURIComponent(npState.staffId)}&month=${encodeURIComponent(npState.currentMonth)}${unitParam}`;
  const data = await npApi(url);
  syncRuntimePolicy(data);
  npState.roster = data;
  npState.unitId = data.unit?.unit_id || npState.unitId;
  npState.currentMonth = data.month;

  if (!keepSelectedDate || !npState.selectedDate || !data.days.includes(npState.selectedDate)) {
    npState.selectedDate = data.days.includes(data.todayDate) ? data.todayDate : data.days[0];
  }

  renderHeader();
  renderMiniKpis();
  renderCalendar();
  renderActionPanel(npState.selectedDate);
  renderRequestsList();
  renderPersonalSummary();
  renderAccountPanel();
  loadCrossWardOpportunities({ silent: true }).catch(() => {});
}

function renderHeader() {
  const rosterState = npState.roster;
  if (!rosterState) return;
  const profileData = rosterState.profile;
  const isPn = profileData.staff_type === 'PN';

  const avatar = document.getElementById('np-avatar');
  if (avatar) {
    avatar.className = `nurse-avatar ${isPn ? 'pn-av' : ''}`;
    avatar.textContent = isPn ? '🧑‍⚕️' : '👩‍⚕️';
  }
  document.getElementById('np-full-name').textContent = profileData.full_name;
  const roleBadge = document.getElementById('np-role-badge');
  roleBadge.className = `role-badge ${isPn ? 'pn' : 'rn'}`;
  roleBadge.textContent = profileData.staff_type;
  document.getElementById('np-ladder-badge').textContent = profileData.clinical_ladder;
  document.getElementById('np-unit-line').textContent = `${rosterState.unit.unit_name} • ${profileData.employee_code}`;

  // Mobile Teal Hero Greeting Card
  const mGreet = document.getElementById('np-mobile-greeting');
  if (mGreet) mGreet.innerHTML = getThaiTimeGreetingHtml();
  const mName = document.getElementById('np-mobile-fullname');
  if (mName) mName.textContent = profileData.full_name;
  const mToday = document.getElementById('np-mobile-today');
  if (mToday) mToday.textContent = formatThaiShortHeroDate(rosterState.todayDate);
  const mRoleDot = document.getElementById('np-mobile-role-dot');
  if (mRoleDot) {
    mRoleDot.className = `mobile-avatar-badge ${isPn ? 'pn' : 'rn'}`;
    mRoleDot.textContent = profileData.staff_type;
  }

  const rtPol = getRuntimePolicy();
  const limitEnabled = rosterState.policy?.advanceBookingLimitEnabled !== false && rosterState.advanceBookingLimitEnabled !== false && Boolean(rosterState.maxAllowedMonth);
  const maxMonths = Number(rosterState.maxAdvanceMonths || rosterState.policy?.advanceBookingMaxMonths || rtPol.advanceBookingMaxMonths);
  const openDay = Number(rosterState.bookingOpenDay || rosterState.policy?.bookingOpenDay || rtPol.bookingOpenDay);
  const openTime = rosterState.bookingOpenTime || rosterState.policy?.bookingOpenTime || rtPol.bookingOpenTime;

  const monthInp = document.getElementById('np-input-month');
  if (monthInp) {
    monthInp.value = rosterState.month;
    if (limitEnabled && rosterState.maxAllowedMonth) monthInp.max = rosterState.maxAllowedMonth;
    else monthInp.removeAttribute('max');
  }

  const hBar = document.getElementById('np-horizon-bar');
  if (hBar) {
    const horizonTxt = !limitEnabled
      ? 'เปิดจองเวรล่วงหน้าไม่จำกัดเดือน (Admin ปิดกติกาจำกัดรอบ)'
      : (rosterState.isWaitingFor0800OnDay1 && rosterState.nextUnlockMonth
        ? `รอบเดือน ${formatThaiMonth(rosterState.nextUnlockMonth)} เปิดให้จองวันนี้เวลา ${openTime} น. (ขณะนี้จองได้ถึง ${formatThaiMonth(rosterState.maxAllowedMonth)})`
        : `จองล่วงหน้าไม่เกิน ${maxMonths} เดือน ได้ถึง ${formatThaiMonth(rosterState.maxAllowedMonth)} (เปิดรอบใหม่วันที่ ${openDay} เวลา ${openTime} น.)`);
    const ruleTxt = buildBookingRuleSummaryText(rosterState.policy || rtPol, rosterState.unit);
    hBar.innerHTML = `<span>${esc(horizonTxt)}</span><span class="u-color-hex-64748b-0640">${esc(ruleTxt)}</span>`;
  }

  const pendingCount = (rosterState.myRequests || []).filter(item => item.status === SWAP_STATUS.PENDING && item.is_requester).length;
  for (const id of ['np-pending-badge-desktop', 'np-pending-badge-mobile', 'np-pending-badge-seg']) {
    const b = document.getElementById(id);
    if (b) {
      b.style.display = pendingCount > 0 ? 'inline-flex' : 'none';
      b.textContent = String(pendingCount);
    }
  }
}

function renderMiniKpis() {
  const rosterState = npState.roster;
  const staffRec = rosterState?.myStats;
  if (!staffRec) return;
  const totalShifts = Number(staffRec.count_d || 0) + Number(staffRec.count_n || 0);
  document.getElementById('kpi-dn-val').textContent = `${staffRec.count_d} / ${staffRec.count_n}`;
  const otSubHtml = staffRec.count_ot ? ` <span class="u-color-hex-ffcc00-9448 u-font-weight-700-e3ec">(+${Number(staffRec.count_ot)} OT)</span>` : '';
  document.getElementById('kpi-hours-sub').innerHTML = `รวม ${totalShifts} กะ${otSubHtml}`;

  document.getElementById('kpi-off-val').textContent = `${staffRec.used_off_total} / ${staffRec.off_quota}`;
  const rem = Number(staffRec.remaining_off_quota ?? (staffRec.off_quota - staffRec.used_off_total));
  const remEl = document.getElementById('kpi-off-rem');
  remEl.textContent = rem >= 0 ? `คงเหลือ ${rem} วัน` : `เกินโควตา ${Math.abs(rem)} วัน`;
  remEl.style.color = rem < 0 ? '#dc2626' : '#047857';

  const actualHrs = Number(staffRec.total_hours || 0);
  const baseStdHrs = Number(rosterState.standardMonthlyHours || 0);
  const effMinHrs = resolveStaffMinHours(staffRec, baseStdHrs);
  const leaveDeductHrs = Number(staffRec.leave_deduction_hours || 0);
  const valEl = document.getElementById('kpi-std-hours-val');
  const subEl = document.getElementById('kpi-std-hours-sub');
  if (valEl) {
    valEl.textContent = effMinHrs > 0
      ? `${actualHrs.toLocaleString()} / ${effMinHrs.toLocaleString()} ชม.`
      : `${actualHrs.toLocaleString()} ชม.`;
  }
  if (subEl) {
    if (effMinHrs > 0 || baseStdHrs > 0) {
      const diff = actualHrs - effMinHrs;
      const leaveNote = leaveDeductHrs > 0 ? ` • หักวันลา −${leaveDeductHrs} ชม.` : '';
      if (diff >= 0) {
        subEl.textContent = (diff > 0 ? `ครบเกณฑ์ (+${diff.toLocaleString()} ชม.)` : 'ครบเกณฑ์เดือนนี้แล้ว') + leaveNote;
        subEl.style.color = '#047857';
      } else {
        subEl.textContent = `ยังขาด ${Math.abs(diff).toLocaleString()} ชม.${leaveNote}`;
        subEl.style.color = '#ea580c';
      }
    } else {
      subEl.textContent = `เวรวันหยุดไทย ${staffRec.count_holiday_work || 0} กะ`;
      subEl.style.color = '#475569';
    }
  }
}

// ==================== INTERACTIVE CALENDAR ====================
function renderCalendar() {
  const rosterState = npState.roster;
  const grid = document.getElementById('np-cal-grid');
  if (!rosterState || !grid) return;

  const thaiMonthLabel = formatThaiMonth(rosterState.month);
  document.getElementById('np-cal-title').textContent = `ปฏิทินเวรของฉัน — ${thaiMonthLabel}`;
  const mobileMonthTitle = document.getElementById('np-cal-month-title');
  if (mobileMonthTitle) mobileMonthTitle.textContent = thaiMonthLabel;

  const firstDay = new Date(`${rosterState.days[0]}T00:00:00`);
  const leadingEmpty = firstDay.getDay(); // 0=Sun..6=Sat
  const prevMonthLastDate = new Date(firstDay.getFullYear(), firstDay.getMonth(), 0).getDate();
  let html = '';

  for (let i = leadingEmpty - 1; i >= 0; i--) {
    const prevNum = prevMonthLastDate - i;
    html += `<div class="cal-cell-other" aria-hidden="true"><span>${prevNum}</span></div>`;
  }

  for (const iso of rosterState.days) {
    const dt = new Date(`${iso}T00:00:00`);
    const dayNum = dt.getDate();
    const dow = dt.getDay();
    const isWeekend = dow === 0 || dow === 6;
    const isToday = iso === rosterState.todayDate;
    const isPast = Boolean(rosterState.todayDate && iso < rosterState.todayDate);
    const isSelected = iso === npState.selectedDate;
    const dayAvail = rosterState.dayAvailability[iso] || {};
    const code = dayAvail.myShift || '';
    const isInCharge = (code === 'D' || code === 'N') && dayAvail.myRole === 'IN_CHARGE';
    const hasHol = Boolean(dayAvail.holiday);
    const hasPending = Boolean(dayAvail.pendingReq);

    const openSlots = (dayAvail.quotaD?.remaining || 0) + (dayAvail.quotaN?.remaining || 0);
    const availClass = (dayAvail.canBookD || dayAvail.canBookN)
      ? (openSlots >= 2 ? 'open' : 'limited')
      : 'full';

    let mobileDotClass = isPast ? 'mdot-past' : 'mdot-full';
    if (hasPending) mobileDotClass = 'mdot-pend';
    else if (code === 'D') mobileDotClass = 'mdot-d';
    else if (code === 'N') mobileDotClass = 'mdot-n';
    else if (code === 'OFF') mobileDotClass = 'mdot-off';
    else if (code === 'TRN' || code === 'EDU') mobileDotClass = 'mdot-trn';
    else if (code === 'V' || code === 'VAC' || code === 'SICK') mobileDotClass = 'mdot-leave';
    else if (hasHol) mobileDotClass = 'mdot-hol';
    else if (!isPast && (dayAvail.canBookD || dayAvail.canBookN)) mobileDotClass = 'mdot-open';

    const npStarSvg = '<svg class="cal-star-svg" viewBox="0 0 36 36" aria-hidden="true"><polygon points="18,3 22.94,12 33.03,13.92 25.99,21.4 27.29,31.58 18,27.2 8.71,31.58 10.01,21.4 2.97,13.92 13.06,12" fill="var(--star-fill, #0284c7)" stroke="#f59e0b" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/></svg>';
    const chipHtml = code
      ? (isInCharge
        ? `<span class="cal-shift-badge s-${esc(code)} is-incharge-star" title="หัวหน้าเวร (In-Charge)">${npStarSvg}<span class="cal-star-label">${esc(code)}</span>${dayAvail.myIsOt ? ICONS.otBadgeHtml('cal-star-ot') : ''}</span>`
        : `<span class="cal-shift-badge s-${esc(code)}${dayAvail.myIsOt ? ' is-ot-badge' : ''}">${esc(code)}${dayAvail.myIsOt ? ICONS.otBadgeHtml('cal-ot-pill') : ''}</span>`)
      : `<span class="cal-shift-badge s-EMPTY">·</span>`;

    const calClockSvg = '<svg class="cal-pend-clock" width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.8 13.9A9 9 0 1 1 18.4 5.6" stroke="#1e2c3a" stroke-width="2.5" stroke-linecap="round"/><path d="M19.8 2.8L20.5 7.2L16.1 6.5Z" fill="#1e2c3a" stroke="#1e2c3a" stroke-width="1" stroke-linejoin="round"/><g stroke="#1e2c3a" stroke-width="1.8" stroke-linecap="round"><line x1="12" y1="5.2" x2="12" y2="6.6"/><line x1="12" y1="17.4" x2="12" y2="18.8"/><line x1="5.2" y1="12" x2="6.6" y2="12"/><line x1="17.4" y1="12" x2="18.8" y2="12"/></g><polyline points="9.2 7.2 12 12.2 15.6 10.2" stroke="#d6303c" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const footHtml = hasPending
      ? `<span class="cal-pend-tag">${calClockSvg}${esc(dayAvail.pendingReq.shift_code)}</span><i class="cal-mobile-dot ${mobileDotClass}"></i>`
      : (isPast
        ? `<i class="cal-mobile-dot ${mobileDotClass}"></i>`
        : `<i class="avail-dot ${availClass}" title="${(dayAvail.canBookD || dayAvail.canBookN) ? 'มีโควตากะว่าง' : 'เต็มหรือไม่เข้าเงื่อนไข'}"></i><i class="cal-mobile-dot ${mobileDotClass}"></i>`);

    html += `
      <button type="button"
        class="cal-day-btn ${isWeekend ? 'is-weekend' : ''} ${hasHol ? 'is-holiday' : ''} ${dayAvail.isCrossWard ? 'is-cross-ward' : ''} ${isPast ? 'is-past' : ''} ${isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''}"
        data-cal-date="${esc(iso)}">
        <div class="cal-day-top">
          <span class="cal-day-num">${dayNum}</span>
          <span class="cal-hol-flag">${hasHol ? '🇹🇭' : ''}</span>
        </div>
        ${chipHtml}
        ${dayAvail.isCrossWard ? `<span class="cal-cw-tag" title="ขึ้นเวรข้ามวอร์ดที่ ${esc(dayAvail.myUnitName || '')}">${esc(dayAvail.myUnitName || 'ข้ามวอร์ด')}</span>` : ''}
        <div class="cal-day-foot">${footHtml}</div>
      </button>
    `;
  }

  // Fill trailing days of next month so the calendar forms clean complete weeks
  const totalRendered = leadingEmpty + rosterState.days.length;
  const trailingCount = (7 - (totalRendered % 7)) % 7;
  for (let dayItem = 1; dayItem <= trailingCount; dayItem++) {
    html += `<div class="cal-cell-other" aria-hidden="true"><span>${dayItem}</span></div>`;
  }

  grid.innerHTML = html;
}

// ==================== ACTION PANEL / BOTTOM SHEET ====================
function openBottomSheetIfMobile() {
  if (!isMobileViewport()) return;
  document.getElementById('np-sheet-backdrop')?.classList.add('open');
  document.getElementById('np-action-panel')?.classList.add('open');
}

function closeBottomSheet() {
  document.getElementById('np-sheet-backdrop')?.classList.remove('open');
  document.getElementById('np-action-panel')?.classList.remove('open');
}

function renderBookShiftPanelHtml(r, av, iso, npDaySvg, npNightSvg) {
  let html = '';
  const cwSource = (npState.crossWardAll && npState.crossWardAll.month === r.month)
    ? npState.crossWardAll
    : ((npState.crossWard && npState.crossWard.month === r.month && npState.cwUnitFilter === 'ALL' && npState.cwShiftFilter === 'ALL') ? npState.crossWard : null);
  const cwDayItems = (cwSource?.eligible && Array.isArray(cwSource.opportunities))
    ? cwSource.opportunities.filter(o => o.work_date === iso)
    : [];
  const cwCountLabel = cwSource ? (cwSource.eligible ? ` (${cwDayItems.length})` : '') : '';

  html += `
    <div class="ap-ward-switch" role="tablist" aria-label="เลือกวอร์ดสำหรับจองกะ">
      <button type="button" class="ap-ward-btn ${npState.bookWardMode === 'HOME' ? 'active' : ''}" data-book-ward-mode="HOME" role="tab" aria-selected="${npState.bookWardMode === 'HOME' ? 'true' : 'false'}">
        ต้นสังกัด (${esc(r.unit.unit_name)})
      </button>
      <button type="button" class="ap-ward-btn is-cross ${npState.bookWardMode === 'CROSS_WARD' ? 'active' : ''}" data-book-ward-mode="CROSS_WARD" role="tab" aria-selected="${npState.bookWardMode === 'CROSS_WARD' ? 'true' : 'false'}">
        ข้ามวอร์ด${esc(cwCountLabel)}
      </button>
    </div>
  `;

  if (npState.bookWardMode === 'CROSS_WARD') {
    if (!cwSource) {
      html += `<div class="ap-cw-empty">กำลังโหลดรายการเวรว่างข้ามวอร์ดสำหรับวันที่ ${esc(formatDMY(iso))}...</div>`;
    } else if (!cwSource.eligible) {
      html += `<div class="cw-blocked-box u-margin-bottom-8px-fdf3">${esc(cwSource.blocked_reason || 'ไม่สามารถขอขึ้นเวรข้ามวอร์ดได้ในขณะนี้')}</div>`;
    } else if (cwDayItems.length === 0) {
      html += `<div class="ap-cw-empty">ไม่มีเวรว่างข้ามวอร์ดที่ผ่านเกณฑ์ในวันที่ ${esc(formatDMY(iso))}</div>`;
    } else {
      html += `
        <div class="ap-cw-hint">นับเป็น OT • วอร์ดปลายทางจ่ายงบตาม Cost Center • อนุมัติ 1 ขั้นตอนโดยหัวหน้าวอร์ดปลายทาง</div>
        <div class="ap-cw-list">
          ${cwDayItems.map(item => {
            const isDef = item.urgency === 'DEFICIT';
            const shiftIcon = item.shift_code === 'N' ? npNightSvg : npDaySvg;
            const shiftTimeTxt = formatShiftTimeLabel(item.shift_code, r.shifts);
            return `
              <article class="ap-cw-opp-card ${isDef ? 'is-deficit' : ''}">
                <div class="cw-opp-top">
                  <div class="cw-opp-ward">${esc(item.unit_name)}</div>
                  <span class="cw-urgency-badge ${esc(item.urgency)}">${isDef ? `ขาด ${item.deficit_count} คน` : `ว่าง ${item.remaining_slots} ที่`}</span>
                </div>
                <div class="cw-opp-meta">
                  <strong>${shiftIcon}${esc(shiftTimeTxt)}</strong>
                  <span class="u-color-hex-64748b-0640">• ${esc(item.staff_type)}: ${item.current_count}/${item.min_quota}-${item.max_quota}</span>
                </div>
                <div class="cw-opp-tags">
                  <span class="cw-tag is-normal">นับเป็น OT</span>
                  ${item.will_replace_home_off ? '<span class="cw-tag is-replace-off">แทนที่ OFF ต้นสังกัด</span>' : '<span class="cw-tag">ช่องว่าง</span>'}
                  <span class="cw-tag">หยุดเหลือ ${item.rest_days_after} วัน</span>
                </div>
                <button type="button" class="np-btn np-btn-primary" onclick="window.npRequestCrossWardShift('${esc(item.unit_id)}', '${esc(item.work_date)}', '${esc(item.shift_code)}')">
                  เลือกเวรนี้ (${esc(item.shift_code)})
                </button>
              </article>
            `;
          }).join('')}
        </div>
      `;
    }
    return html;
  }

  if (npState.selectedBookShift === 'D' && !av.canBookD && av.canBookN) {
    npState.selectedBookShift = 'N';
  } else if (npState.selectedBookShift === 'N' && !av.canBookN && av.canBookD) {
    npState.selectedBookShift = 'D';
  }
  const chosenShift = npState.selectedBookShift;
  const canSubmitShift = (chosenShift === 'D' && av.canBookD) || (chosenShift === 'N' && av.canBookN);

  const dayHoursTxt = formatShiftHoursRange('D', npState.roster?.shifts, { separator: ' – ', suffix: ' น.' });
  const nightHoursTxt = formatShiftHoursRange('N', npState.roster?.shifts, { separator: ' – ', suffix: ' น.' });
  html += `
    <div class="shift-choice-grid">
      <button type="button" class="shift-choice-btn ${chosenShift === 'D' && av.canBookD ? 'selected' : ''}" data-choose-shift="D" ${av.canBookD ? '' : 'disabled'}>
        <span class="sc-head">${npDaySvg}เวร D (เช้า)</span>
        <span class="sc-time">${esc(dayHoursTxt)}</span>
        <span class="sc-status ${av.canBookD ? 'ok' : 'err'}">${av.canBookD ? `✅ จองได้ (ว่าง ${av.quotaD.remaining})` : '🚫 จองไม่ได้'}</span>
      </button>
      <button type="button" class="shift-choice-btn ${chosenShift === 'N' && av.canBookN ? 'selected' : ''}" data-choose-shift="N" ${av.canBookN ? '' : 'disabled'}>
        <span class="sc-head">${npNightSvg}เวร N (ดึก)</span>
        <span class="sc-time">${esc(nightHoursTxt)}</span>
        <span class="sc-status ${av.canBookN ? 'ok' : 'err'}">${av.canBookN ? `✅ จองได้ (ว่าง ${av.quotaN.remaining})` : '🚫 จองไม่ได้'}</span>
      </button>
    </div>
  `;

  if (!av.canBookD && !av.canBookN && cwDayItems.length > 0) {
    html += `<button type="button" class="ap-cw-suggest-btn" data-book-ward-mode="CROSS_WARD">วอร์ดต้นสังกัดไม่ว่าง/เต็มวันนี้ — พบเวรว่างข้ามวอร์ด ${cwDayItems.length} รายการ (แตะเพื่อเลือกวอร์ด)</button>`;
  }
  if (!av.canBookD && av.blockReasonD) {
    html += `<div class="ap-block-alert u-margin-bottom-8px-fdf3">${npDaySvg}เวร D: ${esc(formatDisplayTextDates(av.blockReasonD))}</div>`;
  }
  if (!av.canBookN && av.blockReasonN) {
    html += `<div class="ap-block-alert u-margin-bottom-8px-fdf3">${npNightSvg}เวร N: ${esc(formatDisplayTextDates(av.blockReasonN))}</div>`;
  }
  const fairInfo = r.fairnessInfo;
  if (fairInfo && fairInfo.dn_diff <= -(fairInfo.ideal_max_spread || 3)) {
    html += `<div class="u-margin-bottom-8px-fdf3 u-padding-8px-10px-cfa1 u-border-radius-8px-28a5 u-background-hex-fffbeb-4ba4 u-border-1px-solid-fde68a-a122 u-color-hex-92400e-91ee u-font-size-11-5px-1ca9 u-line-height-1-45-5ce6">⚖️ <strong>สมดุลเวร D : N เดือนนี้ของคุณ:</strong> D ${fairInfo.count_d} : N ${fairInfo.count_n} (เวร N มากกว่า D อยู่ ${Math.abs(fairInfo.dn_diff)} เวร) — แนะนำจองเวร D สลับเพื่อคงความเท่าเทียมในกรอบ ±${fairInfo.ideal_max_spread}–${fairInfo.hard_max_spread} เวร</div>`;
  }
  if (r.autoApprovePolicy?.enabled && r.autoApprovePolicy?.auto_shift_booking && !r.isPublished) {
    html += `<div class="u-margin-bottom-8px-fdf3 u-padding-7px-10px-d1b3 u-border-radius-8px-28a5 u-background-hex-f0fdfa-907d u-border-1px-solid-99f6e4-e0d9 u-color-hex-0f766e-96ca u-font-size-11-5px-1ca9 u-line-height-1-4-ea7c"><strong>โหมดอนุมัติอัตโนมัติเปิดอยู่:</strong> หากโควตากะยังมีว่างและผ่านเกณฑ์ ระบบจะอนุมัติลงตารางให้ทันที</div>`;
  }
  html += `
    <form id="np-form-action" class="login-form u-gap-10px-f3d7">
      <div class="np-field">
        <label for="np-reason">เหตุผล / หมายเหตุ (กดเลือกด่วนหรือพิมพ์เอง)</label>
        <div class="reason-chips">
          <button type="button" class="reason-chip" data-quick-reason="สะดวกเข้าเวรตามแผนก">สะดวกเข้าเวร</button>
          <button type="button" class="reason-chip" data-quick-reason="พร้อมขึ้นเวรช่วงวันหยุด">พร้อมขึ้นเวร</button>
          <button type="button" class="reason-chip" data-quick-reason="จัดตารางเวรต่อเนื่องตามรอบ">จัดตามรอบเวร</button>
        </div>
        <input type="text" id="np-reason" value="สะดวกเข้าเวรตามแผนก" required />
      </div>
      <button type="submit" class="np-btn np-btn-primary np-btn-lg" ${canSubmitShift ? '' : 'disabled'}>
        ${canSubmitShift ? `ส่งคำขอจองเวร ${chosenShift} (${formatDMY(iso)})` : 'ไม่สามารถจองเวรในวันนี้ได้'}
      </button>
    </form>
  `;
  return html;
}

function renderOffOrSwapPanelHtml(r, av, iso, role, npSwapSvg) {
  if (npState.actionMode === 'PRE_OFF_REQUEST') {
    const maxOff = Number(r.unit.max_consecutive_off_days || getRuntimePolicy().maxConsecutiveOffDaysHardCap);
    const maxDateIso = getLastDayOfMonthIso(r.maxAllowedMonth);
    const dynamicLeaveDefs = Array.isArray(r.shifts)
      ? r.shifts.filter(s => s && (s.shift_category === 'OFF' || s.shift_category === 'LEAVE'))
      : [];
    const leaveOptsHtml = dynamicLeaveDefs.length > 0
      ? dynamicLeaveDefs.map(s => `<option value="${esc(s.shift_code)}">${esc(s.shift_code)} — ${esc(s.shift_name_th || s.sub_label || s.short_label || s.shift_code)}</option>`).join('')
      : `<option value="OFF">OFF — ขอหยุดพักเวร</option>
         <option value="V">V — ลาพักร้อน</option>
         <option value="SICK">SICK — ลาป่วย</option>
         <option value="TRN">TRN — ไปอบรม/ประชุมวิชาการ</option>`;
    const blockAlert = !av.canRequestOff && av.blockReasonOff
      ? `<div class="ap-block-alert">${npVacVIconSvg}${esc(formatDisplayTextDates(av.blockReasonOff))}</div>`
      : '';
    return blockAlert + `
      <form id="np-form-action" class="login-form u-gap-10px-f3d7">
        <div class="np-field">
          <label for="np-leave-code">ประเภทวันหยุด / การลา</label>
          <select id="np-leave-code">${leaveOptsHtml}</select>
        </div>
        <div class="np-field">
          <label for="np-off-end-date">หยุดถึงวันที่ (ต่อเนื่องสูงสุดไม่เกิน ${maxOff} วัน)</label>
          <input type="date" id="np-off-end-date" value="${esc(iso)}" min="${esc(iso)}" ${maxDateIso ? `max="${esc(maxDateIso)}"` : ''} data-clearable="false" />
          <small id="np-off-days-hint" class="field-hint">รวมขอหยุด 1 วัน (โควตาคงเหลือส่วนตัว ${r.myStats.remaining_off_quota} วัน)</small>
        </div>
        <div class="np-field">
          <label for="np-reason">เหตุผล</label>
          <div class="reason-chips">
            <button type="button" class="reason-chip" data-quick-reason="ขอหยุดพักผ่อนประจำเดือน">พักผ่อนประจำเดือน</button>
            <button type="button" class="reason-chip" data-quick-reason="ติดภารกิจครอบครัว">ติดธุระครอบครัว</button>
            <button type="button" class="reason-chip" data-quick-reason="ลาพักร้อนล่วงหน้า">ลาพักร้อน</button>
          </div>
          <input type="text" id="np-reason" value="ขอหยุดพักผ่อนประจำเดือน" required />
        </div>
        <button type="submit" class="np-btn np-btn-primary np-btn-lg">${npVacVIconSvg}ส่งคำขอหยุด / ลาล่วงหน้า</button>
      </form>
    `;
  }

  const peers = r.sameRolePeers || [];
  const peerOpts = peers.map(p =>
    `<option value="${esc(p.staff_id)}">[${esc(p.staff_type)} • ${esc(p.clinical_ladder)}] ${esc(p.full_name)}</option>`
  ).join('');
  return `
    <form id="np-form-action" class="login-form u-gap-10px-f3d7">
      <div class="np-field">
        <label for="np-swap-peer">เพื่อนร่วมสายวิชาชีพที่ต้องการแลก (${esc(role)} ↔ ${esc(role)})</label>
        <select id="np-swap-peer" required>${peerOpts || '<option value="">ไม่พบเพื่อนร่วมสายวิชาชีพ</option>'}</select>
      </div>
      <div class="np-field">
        <label for="np-swap-target-date">วันที่เวรของเพื่อนที่ขอสลับ</label>
        <input type="date" id="np-swap-target-date" value="${esc(iso)}" ${getLastDayOfMonthIso(r.maxAllowedMonth) ? `max="${esc(getLastDayOfMonthIso(r.maxAllowedMonth))}"` : ''} data-clearable="false" required />
      </div>
      <div class="np-field">
        <label for="np-reason">เหตุผลประกอบการแลกเวร</label>
        <div class="reason-chips">
          <button type="button" class="reason-chip" data-quick-reason="ตกลงแลกเวรกับเพื่อนร่วมทีมแล้ว">ตกลงกับเพื่อนแล้ว</button>
          <button type="button" class="reason-chip" data-quick-reason="ติดภารกิจส่วนตัว ขอสลับวันขึ้นเวร">ติดภารกิจส่วนตัว</button>
        </div>
        <input type="text" id="np-reason" value="ตกลงแลกเวรกับเพื่อนร่วมทีมแล้ว" required />
      </div>
      <button type="submit" class="np-btn np-btn-primary np-btn-lg" ${peers.length > 0 ? '' : 'disabled'}>${npSwapSvg}ส่งคำขอแลกเวร</button>
    </form>
  `;
}

function bindActionPanelInteractions(bodyEl, r, iso) {
  if (window.ShadcnDatePicker) {
    if (typeof window.ShadcnDatePicker.setHolidaysMap === 'function') window.ShadcnDatePicker.setHolidaysMap(r.holidayMap || {});
    if (typeof window.ShadcnDatePicker.enhanceAll === 'function') window.ShadcnDatePicker.enhanceAll(bodyEl);
  }
  bodyEl.querySelectorAll('[data-ap-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      npState.actionMode = btn.dataset.apMode;
      if (npState.actionMode !== 'SHIFT_BOOKING') npState.bookWardMode = 'HOME';
      renderActionPanel(iso);
    });
  });
  bodyEl.querySelectorAll('[data-book-ward-mode]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const nextMode = btn.dataset.bookWardMode === 'CROSS_WARD' ? 'CROSS_WARD' : 'HOME';
      npState.bookWardMode = nextMode;
      if (nextMode === 'CROSS_WARD' && (!npState.crossWardAll || npState.crossWardAll.month !== npState.currentMonth)) {
        renderActionPanel(iso);
        await ensureCrossWardAllForMonth();
      }
      renderActionPanel(iso);
    });
  });
  bodyEl.querySelectorAll('[data-choose-shift]').forEach(btn => {
    btn.addEventListener('click', () => {
      npState.selectedBookShift = btn.dataset.chooseShift;
      renderActionPanel(iso);
    });
  });
  bodyEl.querySelectorAll('[data-quick-reason]').forEach(btn => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById('np-reason');
      if (inp) inp.value = btn.dataset.quickReason;
    });
  });
  const endDateInp = document.getElementById('np-off-end-date');
  if (endDateInp) {
    endDateInp.addEventListener('change', () => {
      const hint = document.getElementById('np-off-days-hint');
      if (!hint) return;
      const diff = Math.round((new Date(`${endDateInp.value}T00:00:00Z`) - new Date(`${iso}T00:00:00Z`)) / (window.SmartNurseUI?.MS_PER_DAY || 86400000)) + 1;
      const maxOff = Number(r.unit.max_consecutive_off_days || getRuntimePolicy().maxConsecutiveOffDaysHardCap);
      if (diff <= 0) {
        hint.textContent = '⚠️ วันที่สิ้นสุดต้องไม่น้อยกว่าวันที่เริ่มต้น';
        hint.style.color = '#dc2626';
      } else if (diff > maxOff) {
        hint.textContent = `⛔ ขอหยุด ${diff} วันติด เกินเพดานสูงสุด ${maxOff} วัน`;
        hint.style.color = '#dc2626';
      } else {
        hint.textContent = `✅ รวมขอหยุด ${diff} วัน (โควตาคงเหลือส่วนตัว ${r.myStats.remaining_off_quota} วัน)`;
        hint.style.color = '#047857';
      }
    });
  }
  const form = document.getElementById('np-form-action');
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      await submitBookingAction(iso);
    });
  }
}

function renderActionPanel(iso) {
  const rosterState = npState.roster;
  const titleEl = document.getElementById('ap-date-title');
  const subEl = document.getElementById('ap-date-sub');
  const bodyEl = document.getElementById('ap-body');
  if (!rosterState || !iso || !bodyEl) return;

  const dayAvail = rosterState.dayAvailability[iso];
  if (!dayAvail) {
    bodyEl.innerHTML = `<div class="empty-placeholder">กรุณาเลือกวันที่ภายในเดือน ${esc(formatThaiMonth(rosterState.month))}</div>`;
    return;
  }

  const role = rosterState.profile.staff_type;
  const isPast = Boolean(rosterState.todayDate && iso < rosterState.todayDate);
  titleEl.textContent = formatThaiFullDate(iso);
  subEl.textContent = isPast
    ? `ประวัติย้อนหลัง (ดูได้อย่างเดียว) • ${rosterState.unit.unit_name}`
    : `โควตากะสายวิชาชีพ ${role} • ${rosterState.unit.unit_name}`;

  let html = '';
  if (dayAvail.holiday) {
    html += `
      <div class="ap-holiday-box">
        🇹🇭 <strong>${esc(dayAvail.holiday.holiday_name_th)}</strong><br/>
        <span class="u-font-size-11-5px-1ca9">${npMoney3dSvg(14)}ผู้ขึ้นเวร D / N ในวันนี้จะได้รับเรตค่าเวรพิเศษวันหยุด (OT) โดยอัตโนมัติ</span>
      </div>
    `;
  }

  const npDaySvg = DAY_ICON_SVG;
  const npNightSvg = NIGHT_ICON_SVG;
  const npSwapSvg = ICONS.swapArrowsImg(15);
  const shiftDescMap = {
    D: `เวร D (${formatShiftHoursRange('D', rosterState.shifts, { separator: ' – ', suffix: ' น.' })})`,
    N: `เวร N (${formatShiftHoursRange('N', rosterState.shifts, { separator: ' – ', suffix: ' น.' })})`,
    OFF: 'OFF (วันหยุดพักเวร)',
    V: 'V (ลาพักร้อน)', SICK: 'SICK (ลาป่วย)', TRN: 'TRN (อบรม/ประชุม)'
  };
  if (Array.isArray(rosterState.shifts)) {
    for (const s of rosterState.shifts) {
      if (!s || !s.shift_code) continue;
      shiftDescMap[s.shift_code] = (s.shift_category === 'WORK' && s.start_time && s.end_time)
        ? `${s.short_label || s.shift_code} (${s.start_time} – ${s.end_time} น.)`
        : `${s.shift_code} (${s.shift_name_th || s.sub_label || s.short_label || s.shift_code})`;
    }
  }
  const curShiftText = dayAvail.myShift ? (shiftDescMap[dayAvail.myShift] || dayAvail.myShift) : 'ยังไม่มีเวรจัดไว้ (ว่าง)';
  const curShiftIcon = dayAvail.myShift === 'D' ? npDaySvg : (dayAvail.myShift === 'N' ? npNightSvg : '');

  html += `
    <div class="ap-current-box">
      <div>
        <div class="u-font-size-11-5px-1ca9 u-color-hex-64748b-0640 u-font-weight-600-eed0">ตารางปัจจุบันของฉันในวันนี้</div>
        <div class="u-font-size-14px-433d u-font-weight-700-e3ec u-margin-top-2px-7a21">
          ${curShiftIcon}${esc(curShiftText)}
          ${dayAvail.myRole === 'IN_CHARGE' ? ` <span class="u-color-hex-d97706-488b">${ICONS.starImg(14)}${esc(DUTY_ROLE_LABELS.IN_CHARGE)}</span>` : ''}
          ${dayAvail.myIsOt ? ' <span class="u-color-hex-ffcc00-9448 u-font-weight-800-2b95">OT</span>' : ''}
        </div>
        ${dayAvail.myZone ? `<div class="u-font-size-11-5px-1ca9 u-color-hex-475569-0c43">โซน/ห้อง: <strong>${esc(dayAvail.myZone)}</strong></div>` : ''}
        ${(dayAvail.myShift && isAutoFillNote(dayAvail.myNote)) ? '<div class="u-margin-top-4px-96ad u-font-size-11-5px-1ca9 u-color-hex-0f766e-96ca u-font-weight-600-eed0">จัดเติมอัตโนมัติโดยระบบเพื่อให้ครบชั่วโมงทำงานและสมดุล D:N</div>' : ''}
      </div>
    </div>
  `;

  if (isPast) {
    if (dayAvail.pendingReq) {
      html += `
        <div class="ap-pending-card">
          <div class="u-justify-content-space-between-a562 u-align-items-center-7c61 u-gap-8px-33fc" style="display:flex;">
            <strong class="u-color-hex-92400e-91ee">⏳ มีคำขอรออนุมัติในวันนี้</strong>
            <span class="req-status-pill PENDING">#${esc(dayAvail.pendingReq.swap_id)}</span>
          </div>
          <div class="u-font-size-13px-5e0f">รายการที่ยื่นไว้: <strong>${esc(dayAvail.pendingReq.shift_code)}</strong> (${esc(REQUEST_TYPE_LABELS[dayAvail.pendingReq.request_type] || REQUEST_TYPE_LABELS.SWAP)})</div>
          <div class="u-font-size-12px-6cb2 u-color-hex-64748b-0640">เหตุผล: ${esc(dayAvail.pendingReq.reason)}</div>
        </div>
      `;
    }
    html += `
      <div class="ap-past-readonly-box">
        <strong>วันที่ผ่านมาแล้ว — ดูข้อมูลย้อนหลังได้อย่างเดียว</strong>
        <span>ไม่สามารถจองเวร ขอหยุด หรือขอแลกเวรย้อนหลังได้ หากต้องการแก้ไขข้อมูล (เช่น ลาป่วยย้อนหลัง) กรุณาติดต่อหัวหน้าหอผู้ป่วย</span>
      </div>
    `;
    bodyEl.innerHTML = html;
    return;
  }

  html += `
    <div class="ap-quota-grid">
      <div class="ap-quota-tile ${dayAvail.quotaD.remaining > 0 ? 'q-open' : 'q-full'}">
        <div class="q-title">${npDaySvg}กะ D (${esc(role)})</div>
        <div class="q-num">${dayAvail.quotaD.remaining > 0 ? `ว่าง ${dayAvail.quotaD.remaining}` : 'เต็มแล้ว'}</div>
        <div class="u-font-size-10-5px-4ade u-color-hex-64748b-0640">${dayAvail.quotaD.current}/${dayAvail.quotaD.max} คน</div>
      </div>
      <div class="ap-quota-tile ${dayAvail.quotaN.remaining > 0 ? 'q-open' : 'q-full'}">
        <div class="q-title">${npNightSvg}กะ N (${esc(role)})</div>
        <div class="q-num">${dayAvail.quotaN.remaining > 0 ? `ว่าง ${dayAvail.quotaN.remaining}` : 'เต็มแล้ว'}</div>
        <div class="u-font-size-10-5px-4ade u-color-hex-64748b-0640">${dayAvail.quotaN.current}/${dayAvail.quotaN.max} คน</div>
      </div>
      <div class="ap-quota-tile ${dayAvail.quotaOff.remaining > 0 ? 'q-open' : 'q-warn'}">
        <div class="q-title">${npVacVIconSvg}หยุด (${esc(role)}${dayAvail.dayNameThai ? ` • ${esc(dayAvail.dayNameThai)}` : ''})</div>
        <div class="q-num">${dayAvail.quotaOff.remaining > 0 ? `ว่าง ${dayAvail.quotaOff.remaining}` : 'คิวสำรอง'}</div>
        <div class="u-font-size-10-5px-4ade u-color-hex-64748b-0640">${dayAvail.quotaOff.current}/${dayAvail.quotaOff.max} คน</div>
      </div>
    </div>
  `;

  if (dayAvail.isCrossWard) {
    html += `
      <div class="ap-pending-card u-background-hex-f0f9ff-bab2 u-border-color-hex-bae6fd-fcad">
        <div class="u-justify-content-space-between-a562 u-align-items-center-7c61 u-gap-8px-33fc" style="display:flex;">
          <strong class="u-color-hex-0369a1-15cd">🌐 เวรข้ามวอร์ดที่ได้รับอนุมัติ</strong>
          <span class="shift-pill ${dayAvail.myShift === 'N' ? 'night' : 'day'}">${esc(dayAvail.myShift)}</span>
        </div>
        <div class="u-font-size-13px-5e0f u-color-hex-0f172a-46ba">สถานที่ปฏิบัติงาน: <strong>${esc(dayAvail.myUnitName || dayAvail.myUnitId)}</strong></div>
        <div class="u-font-size-12px-6cb2 u-color-hex-475569-0c43">นับเป็น OT • วอร์ดปลายทางเป็นผู้จ่ายงบตาม Cost Center</div>
      </div>
    `;
    bodyEl.innerHTML = html;
    return;
  }

  if (dayAvail.pendingReq) {
    html += `
      <div class="ap-pending-card">
        <div class="u-justify-content-space-between-a562 u-align-items-center-7c61 u-gap-8px-33fc" style="display:flex;">
          <strong class="u-color-hex-92400e-91ee">⏳ มีคำขอรออนุมัติในวันนี้</strong>
          <span class="req-status-pill PENDING">#${esc(dayAvail.pendingReq.swap_id)}</span>
        </div>
        <div class="u-font-size-13px-5e0f">รายการที่ยื่นไว้: <strong>${esc(dayAvail.pendingReq.shift_code)}</strong> (${esc(REQUEST_TYPE_LABELS[dayAvail.pendingReq.request_type] || REQUEST_TYPE_LABELS.SWAP)})${dayAvail.pendingReq.is_cross_ward ? ` • ที่ <strong>${esc(dayAvail.pendingReq.unit_name || '')}</strong>` : ''}</div>
        <div class="u-font-size-12px-6cb2 u-color-hex-64748b-0640">เหตุผล: ${esc(dayAvail.pendingReq.reason)}</div>
        <button type="button" class="np-btn np-btn-danger-soft" onclick="window.npCancelRequest('${esc(dayAvail.pendingReq.swap_id)}')">ยกเลิกคำขอนี้ (เพื่อจองใหม่)</button>
      </div>
    `;
    bodyEl.innerHTML = html;
    return;
  }

  if (rosterState.isBeyondAdvanceLimit) {
    html += `<div class="ap-block-alert">🔒 ${esc(formatDisplayTextDates(rosterState.advanceLimitMessage))}</div>`;
    bodyEl.innerHTML = html;
    return;
  }

  html += `
    <div class="ap-mode-tabs">
      <button type="button" class="ap-mode-btn ${npState.actionMode === 'SHIFT_BOOKING' ? 'active' : ''}" data-ap-mode="SHIFT_BOOKING">${npDaySvg}จองกะ D/N</button>
      <button type="button" class="ap-mode-btn ${npState.actionMode === 'PRE_OFF_REQUEST' ? 'active' : ''}" data-ap-mode="PRE_OFF_REQUEST">${npVacVIconSvg}ขอหยุด/ลา</button>
      <button type="button" class="ap-mode-btn ${npState.actionMode === 'SWAP' ? 'active' : ''}" data-ap-mode="SWAP">${npSwapSvg}ขอแลกเวร</button>
    </div>
  `;

  html += npState.actionMode === 'SHIFT_BOOKING'
    ? renderBookShiftPanelHtml(rosterState, dayAvail, iso, npDaySvg, npNightSvg)
    : renderOffOrSwapPanelHtml(rosterState, dayAvail, iso, role, npSwapSvg);

  bodyEl.innerHTML = html;
  bindActionPanelInteractions(bodyEl, rosterState, iso);
}

async function submitBookingAction(iso) {
  const rosterState = npState.roster;
  if (!rosterState) return;
  if (rosterState.todayDate && iso < rosterState.todayDate) {
    showToast('วันที่ผ่านมาแล้วไม่สามารถจองเวร ขอหยุด หรือขอแลกเวรย้อนหลังได้', 'error');
    return;
  }
  const reason = String(document.getElementById('np-reason')?.value || '').trim() || 'ดำเนินการผ่านหน้าจองกะพยาบาล';
  let payload;

  if (npState.actionMode === 'SHIFT_BOOKING') {
    payload = {
      unit_id: rosterState.unit.unit_id,
      request_type: 'SHIFT_BOOKING',
      requester_staff_id: rosterState.profile.staff_id,
      requester_date: iso,
      requester_end_date: iso,
      requester_shift_code: npState.selectedBookShift,
      reason,
      source: 'NURSE_PORTAL'
    };
  } else if (npState.actionMode === 'PRE_OFF_REQUEST') {
    const endD = document.getElementById('np-off-end-date')?.value || iso;
    const leaveCode = document.getElementById('np-leave-code')?.value || 'OFF';
    payload = {
      unit_id: rosterState.unit.unit_id,
      request_type: 'PRE_OFF_REQUEST',
      requester_staff_id: rosterState.profile.staff_id,
      requester_date: iso,
      requester_end_date: endD,
      requester_shift_code: leaveCode,
      reason,
      source: 'NURSE_PORTAL'
    };
  } else {
    payload = {
      unit_id: rosterState.unit.unit_id,
      request_type: 'SWAP',
      requester_staff_id: rosterState.profile.staff_id,
      requester_date: iso,
      target_staff_id: document.getElementById('np-swap-peer')?.value,
      target_date: document.getElementById('np-swap-target-date')?.value || iso,
      reason,
      source: 'NURSE_PORTAL'
    };
  }

  try {
    const res = await npApi('/api/swaps', { method: 'POST', body: JSON.stringify(payload) });
    const searchQuery = res?.queueInfo;
    if (res?.autoApproved) {
      showToast('อนุมัติอัตโนมัติและลงตารางเวรให้คุณทันทีแล้ว!', 'success');
    } else if (res?.autoApproveInfo && ['DN_FAIRNESS_GUARD_PENDING', 'MONTH_ALREADY_PUBLISHED', 'LEAVE_REQUIRES_HEAD_REVIEW'].includes(res.autoApproveInfo.defer_code)) {
      showToast(`ส่งเข้าคิวรอหัวหน้าพิจารณา: ${res.autoApproveInfo.defer_reason_th}`, 'warning');
    } else if (searchQuery && searchQuery.queue_status === 'WAITLIST') {
      showToast(`⏳ ส่งคำขอเข้าคิวสำรองแล้ว • ${searchQuery.queue_label} (รอหัวหน้าพิจารณา)`, 'warning');
    } else if (searchQuery && searchQuery.queue_label) {
      showToast(`✅ ส่งคำขอเรียบร้อย! • ${searchQuery.queue_label}`, 'success');
    } else {
      showToast('✅ ส่งคำขอเรียบร้อยแล้ว! รอหัวหน้าหอผู้ป่วยพิจารณาอนุมัติ', 'success');
    }
    closeBottomSheet();
    await loadNurseRoster(true);
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
}

window.npCancelRequest = async function (swapId) {
  if (!confirm('ยืนยันการยกเลิกคำขอนี้ใช่หรือไม่?')) return;
  try {
    const res = await npApi(`/api/swaps/${encodeURIComponent(swapId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ staff_id: npState.staffId })
    });
    if (res?.cancelledAutoApproved) {
      showToast('ยกเลิกเวรที่อนุมัติอัตโนมัติและนำออกจากตาราง Draft เรียบร้อยแล้ว', 'warning');
    } else {
      showToast('ยกเลิกคำขอเรียบร้อยแล้ว สามารถจองกะใหม่ได้ทันที', 'warning');
    }
    closeBottomSheet();
    await loadNurseRoster(true);
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

// ==================== TAB B: MY REQUESTS ====================
function renderRequestsList() {
  const container = document.getElementById('np-requests-list');
  const rosterState = npState.roster;
  if (!container || !rosterState) return;

  const list = (rosterState.myRequests || []).filter(sw => {
    if (npState.reqFilter === 'ALL') return true;
    return sw.status === npState.reqFilter;
  });

  if (list.length === 0) {
    container.innerHTML = `<div class="empty-placeholder">ยังไม่มีรายการคำขอในหมวดนี้</div>`;
    return;
  }

  const pendingClockSvg = '<svg class="req-status-clock" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.8 13.9A9 9 0 1 1 18.4 5.6" stroke="#1e2c3a" stroke-width="2.5" stroke-linecap="round"/><path d="M19.8 2.8L20.5 7.2L16.1 6.5Z" fill="#1e2c3a" stroke="#1e2c3a" stroke-width="1" stroke-linejoin="round"/><g stroke="#1e2c3a" stroke-width="1.8" stroke-linecap="round"><line x1="12" y1="5.2" x2="12" y2="6.6"/><line x1="12" y1="17.4" x2="12" y2="18.8"/><line x1="5.2" y1="12" x2="6.6" y2="12"/><line x1="17.4" y1="12" x2="18.8" y2="12"/></g><polyline points="9.2 7.2 12 12.2 15.6 10.2" stroke="#d6303c" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const statusLabelHtml = {
    PENDING: `${pendingClockSvg}รออนุมัติ`,
    APPROVED: SWAP_STATUS_LABELS.APPROVED,
    REJECTED: SWAP_STATUS_LABELS.REJECTED,
    CANCELLED: SWAP_STATUS_LABELS.CANCELLED
  };

  const daySvg14 = ICONS.daySvg(14);
  const nightSvg14 = ICONS.nightSvg(14);

  container.innerHTML = list.map(sw => {
    let titleHtml = '';
    if (sw.request_type === 'SHIFT_BOOKING') {
      const shiftCodeVal = String(sw.requester_shift_code || '').toUpperCase();
      const shiftIcon = shiftCodeVal === 'D' ? daySvg14 : (shiftCodeVal === 'N' ? nightSvg14 : '📅 ');
      titleHtml = `<strong>${shiftIcon}จองเวร ${esc(sw.requester_shift_code)}</strong> • วันที่ ${esc(formatDMY(sw.requester_date))}`;
    } else if (sw.request_type === 'PRE_OFF_REQUEST') {
      const rangeTxt = sw.requester_end_date && sw.requester_end_date !== sw.requester_date
        ? `${formatDMY(sw.requester_date)} ถึง ${formatDMY(sw.requester_end_date)}`
        : formatDMY(sw.requester_date);
      titleHtml = `<strong>${npVacVIconSvg}ขอหยุด (${esc(sw.requester_shift_code)})</strong> • ${esc(rangeTxt)}`;
    } else if (sw.request_type === 'CROSS_WARD_SHIFT') {
      const shiftCodeVal = String(sw.requester_shift_code || '').toUpperCase();
      const shiftIcon = shiftCodeVal === 'D' ? daySvg14 : (shiftCodeVal === 'N' ? nightSvg14 : '🌐 ');
      titleHtml = `<strong>${shiftIcon}ขอขึ้นเวรข้ามวอร์ด ${esc(shiftCodeVal)}</strong> • ${esc(sw.home_unit_name || '-')} ➔ <strong>${esc(sw.unit_name || sw.unit_id)}</strong> • วันที่ ${esc(formatDMY(sw.requester_date))}`;
    } else {
      titleHtml = `<strong>${ICONS.swapArrowsImg(15)}แลกเวร</strong> • ${esc(sw.requester_name)} (${esc(formatDMY(sw.requester_date))}) ↔ ${esc(sw.target_name)} (${esc(formatDMY(sw.target_date))})`;
    }

    const canCancel = Boolean(sw.can_self_cancel !== undefined ? sw.can_self_cancel : (sw.status === SWAP_STATUS.PENDING && sw.is_requester));
    const isAutoApproved = Boolean(sw.is_auto_approved);
    const autoPill = isAutoApproved
      ? '<span class="u-align-items-center-7c61 u-padding-2px-8px-c8ee u-border-radius-999px-a286 u-font-size-11px-11a5 u-font-weight-700-e3ec u-background-hex-f0fdfa-907d u-color-hex-0f766e-96ca u-border-1px-solid-99f6e4-e0d9" style="display:inline-flex;">อนุมัติอัตโนมัติ</span>'
      : '';
    const fifoInfo = sw.status === SWAP_STATUS.PENDING ? sw.fifo_queue : null;
    const fifoPill = fifoInfo
      ? `<span style="display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;${fifoInfo.queue_status === 'IN_QUOTA' ? 'background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;' : 'background:#fffbeb;color:#b45309;border:1px solid #fde68a;'}">${esc(fifoInfo.queue_label)}</span>`
      : '';
    const replyHtml = (sw.review_note || sw.status === SWAP_STATUS.REJECTED)
      ? `<div style="margin-top:6px; font-size:12px; line-height:1.45; ${
          sw.status === SWAP_STATUS.REJECTED
            ? 'padding:0; background:transparent; border:none; color:#dc2626;'
            : 'padding:6px 10px; border-radius:8px; background:#f0fdf4; border:1px solid #bbf7d0; color:#166534;'
        }">
           <strong>${sw.status === SWAP_STATUS.REJECTED ? 'เหตุผลตอบกลับ (ปฏิเสธ):' : 'หมายเหตุผู้พิจารณา:'}</strong>
           ${esc(sw.review_note || 'ไม่ได้ระบุเหตุผลเพิ่มเติม')}
           ${sw.reviewed_by ? ` <span style="opacity:0.8;">• โดย ${esc(sw.reviewed_by)}</span>` : ''}
         </div>`
      : '';
    return `
      <div class="req-card">
        <div class="u-flex-1-9744 u-min-width-220px-5af5">
          <div class="u-align-items-center-7c61 u-gap-8px-33fc u-flex-wrap-wrap-62da u-margin-bottom-4px-c81c" style="display:flex;">
            <span class="req-status-pill ${esc(sw.status)}">${statusLabelHtml[sw.status] || esc(sw.status)}</span>
            ${autoPill}
            ${fifoPill}
            <small class="u-color-hex-64748b-0640 u-font-weight-700-e3ec">#${esc(sw.swap_id)}</small>
          </div>
          <div class="u-font-size-13-5px-e785">${titleHtml}</div>
          <div class="u-font-size-12px-6cb2 u-color-hex-64748b-0640 u-margin-top-3px-c00d">เหตุผล: ${esc(sw.reason)}</div>
          ${replyHtml}
        </div>
        ${canCancel ? `
          <div>
            <button type="button" class="np-btn np-btn-danger-soft" onclick="window.npCancelRequest('${esc(sw.swap_id)}')">
              ${sw.status === SWAP_STATUS.APPROVED ? 'ยกเลิกเวรที่จองอัตโนมัติ' : 'ยกเลิกคำขอ'}
            </button>
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

// ==================== TAB C: PERSONAL SUMMARY & PAYROLL ====================
function renderPersonalSummary() {
  const container = document.getElementById('np-summary-body');
  const rosterState = npState.roster;
  if (!container || !rosterState) return;

  const staffRec = rosterState.myStats;
  const crossWardSum = rosterState.myCrossWardSummary || null;
  const holDatesTxt = (staffRec.holiday_work_dates || []).length > 0
    ? staffRec.holiday_work_dates.map(formatDMY).join(', ')
    : 'ไม่มี';

  const cwBreakdownHtml = (crossWardSum && crossWardSum.cross_ward_shifts > 0)
    ? `
      <div class="summary-box u-margin-top-12px-56f4">
        <h3>🌐 สรุปเวรข้ามวอร์ด &amp; ยอดรวมทุกวอร์ด (${esc(formatThaiMonth(rosterState.month))})</h3>
        ${(crossWardSum.breakdown || []).map(b => `
          <div class="summary-row">
            <span>${esc(b.unit_name)} (D:${b.count_d} / N:${b.count_n})</span>
            <strong>${Number(b.total_hours || 0).toLocaleString()} ชม.</strong>
          </div>
        `).join('')}
        <div class="summary-row"><span>เวรข้ามวอร์ดรวม</span><strong>${crossWardSum.cross_ward_shifts} กะ (${Number(crossWardSum.cross_ward_hours || 0).toLocaleString()} ชม.)</strong></div>
        <div class="summary-row total"><span>ชั่วโมงทำงานรวมทุกวอร์ด</span><span>${Number(crossWardSum.combined_total_hours || 0).toLocaleString()} ชม.</span></div>
      </div>
    `
    : '';

  container.innerHTML = `
    <div class="summary-grid">
      <div class="summary-box">
        <h3>${ICONS.profitImg(18)}สรุปชั่วโมงและจำนวนเวร (${esc(formatThaiMonth(rosterState.month))})</h3>
        <div class="summary-row"><span>${DAY_ICON_SVG}${esc(formatShiftTimeLabel('D', rosterState.shifts))}</span><strong>${staffRec.count_d} กะ</strong></div>
        <div class="summary-row"><span>${NIGHT_ICON_SVG}${esc(formatShiftTimeLabel('N', rosterState.shifts))}</span><strong>${staffRec.count_n} กะ</strong></div>
        <div class="summary-row"><span>🇹🇭 เวรตรงวันหยุดราชการไทย</span><strong class="u-color-hex-dc2626-2056">${staffRec.count_holiday_work || 0} กะ</strong></div>
        <div class="summary-row"><span>วันที่ขึ้นเวรตรงวันหยุดไทย</span><small class="u-color-hex-475569-0c43 u-text-align-right-54c2">${esc(holDatesTxt)}</small></div>
        <div class="summary-row"><span>${ICONS.thunderImg(15, 'vertical-align:-0.2em; margin-right:5px;')}เวรเสริมล่วงเวลา (OT)</span><strong class="u-color-hex-ffcc00-9448">${staffRec.count_ot || 0} กะ</strong></div>
        <div class="summary-row"><span>${npVacVIconSvg}วันหยุดใช้ไป / โควตาเดือนนี้</span><strong>${staffRec.used_off_total} / ${staffRec.off_quota} วัน</strong></div>
        <div class="summary-row total"><span>${ICONS.clockImg(18)}ชั่วโมงทำงานรวม</span><span>${Number(staffRec.total_hours || 0).toLocaleString()} ชม.</span></div>
      </div>
      ${cwBreakdownHtml}
    </div>
  `;
}

// ==================== TAB B0: CROSS-WARD OPEN SHIFTS ====================
async function ensureCrossWardAllForMonth() {
  if (!npState.staffId || !npState.currentMonth) return;
  try {
    const url = `/api/cross-ward/open-shifts?staffId=${encodeURIComponent(npState.staffId)}&month=${encodeURIComponent(npState.currentMonth)}&unitId=ALL&shift=ALL`;
    const data = await npApi(url);
    npState.crossWardAll = data;
  } catch (err) {
    // fallback quietly inside action panel
  }
}

async function loadCrossWardOpportunities({ silent = false } = {}) {
  if (!npState.staffId || !npState.currentMonth) return;
  try {
    const uFilter = npState.cwUnitFilter || 'ALL';
    const sFilter = npState.cwShiftFilter || 'ALL';
    const url = `/api/cross-ward/open-shifts?staffId=${encodeURIComponent(npState.staffId)}&month=${encodeURIComponent(npState.currentMonth)}&unitId=${encodeURIComponent(uFilter)}&shift=${encodeURIComponent(sFilter)}`;
    const data = await npApi(url);
    const hadCacheBefore = Boolean(npState.crossWardAll && npState.crossWardAll.month === npState.currentMonth);
    npState.crossWard = data;
    if (uFilter === 'ALL' && sFilter === 'ALL') {
      npState.crossWardAll = data;
    }
    renderCrossWardBoard();
    if (!hadCacheBefore && npState.selectedDate && npState.actionMode === 'SHIFT_BOOKING') {
      renderActionPanel(npState.selectedDate);
    }
  } catch (err) {
    if (!silent) showToast(`ไม่สามารถโหลดเวรว่างข้ามวอร์ดได้: ${err.message}`, 'error');
  }
}

function renderCrossWardBoard() {
  const data = npState.crossWard;
  const listEl = document.getElementById('np-crossward-list');
  const restPill = document.getElementById('np-cw-rest-pill');
  const unitSel = document.getElementById('np-cw-unit-filter');
  if (!listEl || !data) return;

  const totalOpen = Number(data.total_count || 0);
  const badgeIds = ['np-cw-badge-desktop', 'np-cw-badge-seg'];
  for (const id of badgeIds) {
    const b = document.getElementById(id);
    if (b) {
      b.style.display = totalOpen > 0 ? 'inline-flex' : 'none';
      b.textContent = String(totalOpen);
    }
  }

  if (restPill) {
    const curRest = Number(data.current_rest_days ?? 0);
    const minRest = Number(data.min_monthly_rest_days ?? 4);
    restPill.textContent = `วันหยุดคงเหลือ ${curRest} วัน (ขั้นต่ำ ${minRest} วัน/ด.)`;
    restPill.classList.toggle('is-low', curRest <= minRest);
  }

  if (unitSel) {
    const prevVal = npState.cwUnitFilter || 'ALL';
    const opts = ['<option value="ALL">ทุกวอร์ดที่เปิดรับ</option>'];
    for (const u of (data.available_units || [])) {
      opts.push(`<option value="${esc(u.unit_id)}"${u.unit_id === prevVal ? ' selected' : ''}>${esc(u.unit_name)}</option>`);
    }
    unitSel.innerHTML = opts.join('');
  }

  if (!data.eligible) {
    listEl.innerHTML = `<div class="cw-blocked-box">${esc(data.blocked_reason || 'ไม่สามารถขอขึ้นเวรข้ามวอร์ดได้ในขณะนี้')}</div>`;
    return;
  }

  const items = data.opportunities || [];
  if (items.length === 0) {
    listEl.innerHTML = `<div class="empty-placeholder u-grid-column-1--1-4ddcfb">ยังไม่มีเวรว่างข้ามวอร์ดที่ตรงกับเงื่อนไขวันว่างและกฎความล้าในเดือนนี้</div>`;
    return;
  }

  const dayIcon14 = ICONS.daySvg(14);
  const nightIcon14 = ICONS.nightSvg(14);
  listEl.innerHTML = items.map(item => {
    const isDef = item.urgency === 'DEFICIT';
    const shiftIcon = item.shift_code === 'N' ? nightIcon14 : dayIcon14;
    const shiftTimeTxt = formatShiftTimeLabel(item.shift_code, npState.roster?.shifts);
    return `
      <article class="cw-opp-card ${isDef ? 'is-deficit' : ''}">
        <div class="cw-opp-top">
          <div>
            <div class="cw-opp-ward">${esc(item.unit_name)}</div>
            <div class="u-font-size-12px-6cb2 u-color-hex-64748b-0640">${esc(formatThaiFullDate(item.work_date))}</div>
          </div>
          <span class="cw-urgency-badge ${esc(item.urgency)}">${isDef ? `ขาด ${item.deficit_count} คน` : `ว่าง ${item.remaining_slots} ที่`}</span>
        </div>
        <div class="cw-opp-meta">
          <strong>${shiftIcon}${esc(shiftTimeTxt)}</strong>
          <span class="u-color-hex-64748b-0640">• ${esc(item.staff_type)}: ${item.current_count}/${item.min_quota}-${item.max_quota} คน</span>
        </div>
        <div class="cw-opp-tags">
          <span class="cw-tag is-normal">นับเป็น OT</span>
          ${item.will_replace_home_off ? '<span class="cw-tag is-replace-off">แทนที่ OFF ต้นสังกัด</span>' : '<span class="cw-tag">ช่องว่าง</span>'}
          <span class="cw-tag">หยุดคงเหลือ ${item.rest_days_after} วัน</span>
          ${item.holiday ? `<span class="cw-tag">🇹🇭 ${esc(item.holiday.holiday_name_th)}</span>` : ''}
        </div>
        <button type="button" class="np-btn np-btn-primary" onclick="window.npRequestCrossWardShift('${esc(item.unit_id)}', '${esc(item.work_date)}', '${esc(item.shift_code)}')">
          เลือกเวรนี้
        </button>
      </article>
    `;
  }).join('');
}

window.npRequestCrossWardShift = async (unitId, workDate, shiftCode) => {
  if (!npState.staffId) return;
  try {
    await npApi('/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: unitId,
        request_type: 'CROSS_WARD_SHIFT',
        requester_staff_id: npState.staffId,
        requester_date: workDate,
        requester_shift_code: shiftCode,
        source: 'NURSE_PORTAL',
        reason: `ขอขึ้นเวร ${shiftCode} ข้ามวอร์ด`
      })
    });
    showToast(`ส่งคำขอขึ้นเวร ${shiftCode} ข้ามวอร์ดวันที่ ${formatDMY(workDate)} เรียบร้อยแล้ว (รอหัวหน้าวอร์ดปลายทางอนุมัติ)`, 'success');
    closeBottomSheet();
    npState.bookWardMode = 'HOME';
    await loadNurseRoster(true);
    await loadCrossWardOpportunities({ silent: true });
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

// ==================== TAB D: ACCOUNT & RULES (MOBILE) ====================
function renderAccountPanel() {
  const container = document.getElementById('np-account-body');
  const rosterState = npState.roster;
  if (!container || !rosterState) return;

  const profileData = rosterState.profile;
  const rtPol = getRuntimePolicy();
  const isManager = npState.currentUser && NP_MANAGER_ROLES.has(npState.currentUser.rbac_role);
  const limitEnabled = rosterState.policy?.advanceBookingLimitEnabled !== false && rosterState.advanceBookingLimitEnabled !== false && Boolean(rosterState.maxAllowedMonth);
  const openDay = Number(rosterState.bookingOpenDay || rosterState.policy?.bookingOpenDay || rtPol.bookingOpenDay);
  const openTime = rosterState.bookingOpenTime || rosterState.policy?.bookingOpenTime || rtPol.bookingOpenTime;
  const maxPrefShifts = Number(rosterState.policy?.preferredMaxConsecutiveShifts || rtPol.preferredMaxConsecutiveShifts);
  const maxSameShift = Number(rosterState.policy?.maxConsecutiveSameShift || rtPol.maxConsecutiveSameShift);
  const maxOffDays = Number(rosterState.unit.max_consecutive_off_days || rtPol.maxConsecutiveOffDaysHardCap);
  const horizonTxt = !limitEnabled
    ? 'เปิดจองล่วงหน้าได้ไม่จำกัดเดือน'
    : (rosterState.isWaitingFor0800OnDay1 && rosterState.nextUnlockMonth
      ? `รอบเดือน ${formatThaiMonth(rosterState.nextUnlockMonth)} เปิดให้จองวันนี้เวลา ${openTime} น.`
      : `เปิดจองล่วงหน้าได้ถึง ${formatThaiMonth(rosterState.maxAllowedMonth)} (เปิดรอบใหม่วันที่ ${openDay} เวลา ${openTime} น.)`);

  container.innerHTML = `
    <div class="account-profile-banner">
      <div class="u-min-width-0-3922">
        <div class="u-font-size-15-5px-aebf u-font-weight-700-e3ec u-color-hex-0f172a-46ba">${esc(profileData.full_name)}</div>
        <div class="u-font-size-12-5px-6750 u-color-hex-475569-0c43 u-margin-top-2px-7a21">${esc(rosterState.unit.unit_name)}</div>
        <div class="u-font-size-11-5px-1ca9 u-color-hex-1d4ed8-a372 u-font-weight-700-e3ec u-margin-top-2px-7a21">${esc(profileData.staff_type)} • ${esc(profileData.clinical_ladder)} • รหัส ${esc(profileData.employee_code)}</div>
      </div>
    </div>

    <div class="account-info-box">
      <div class="account-info-row"><span>รอบการจองเวร</span><strong class="u-text-align-right-54c2 u-color-hex-ea580c-c874">${esc(horizonTxt)}</strong></div>
      <div class="account-info-row"><span>เกณฑ์เวรต่อเนื่อง</span><strong class="u-text-align-right-54c2">ขอเวรได้สูงสุด ${maxPrefShifts} เวรติด (D/N ≤ ${maxSameShift})</strong></div>
      <div class="account-info-row"><span>เกณฑ์หยุดต่อเนื่อง</span><strong class="u-text-align-right-54c2">ไม่เกิน ${maxOffDays} วันติด</strong></div>
    </div>

    <div class="account-menu-list">
      <button type="button" class="account-action-btn btn btn-float-blue" id="np-acc-refresh">
        <span>↻ อัปเดตข้อมูลตารางเวรล่าสุด</span>
        <span>›</span>
      </button>
      ${isManager ? `
        <a href="/admin" class="account-action-btn primary">
          <span>✅ สลับไปหน้าอนุมัติเวร (หัวหน้าพยาบาล)</span>
          <span>›</span>
        </a>
      ` : ''}
      <button type="button" class="account-action-btn btn q-step-minus" id="np-acc-logout">
        <span>ออกจากระบบ</span>
        <span>›</span>
      </button>
    </div>
  `;

  document.getElementById('np-acc-refresh')?.addEventListener('click', () => {
    loadNurseRoster(true).then(() => showToast('อัปเดตข้อมูลล่าสุดเรียบร้อย', 'info'));
  });
  document.getElementById('np-acc-logout')?.addEventListener('click', () => {
    document.getElementById('btn-switch-nurse')?.click();
  });
}

// ==================== NAVIGATION & EVENTS ====================
function switchNpTab(tabName) {
  npState.activeTab = tabName;
  document.querySelectorAll('[data-np-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.npTab === tabName);
  });
  document.querySelectorAll('.np-panel').forEach(p => {
    p.classList.toggle('active', p.id === `np-panel-${tabName}`);
  });
  const segPill = document.getElementById('np-mobile-seg-pill');
  if (segPill) {
    segPill.style.display = (tabName === 'calendar' || tabName === 'crossward' || tabName === 'requests') ? '' : 'none';
  }
  if (tabName === 'crossward') {
    loadCrossWardOpportunities();
  }
  if (tabName !== 'calendar') closeBottomSheet();
}

async function shiftNpMonth(delta) {
  const [yearNum, monthVal] = npState.currentMonth.split('-').map(Number);
  const dt = new Date(Date.UTC(yearNum, monthVal - 1 + delta, 1));
  const nextMonth = dt.toISOString().slice(0, 7);
  const rosterState = npState.roster;
  const limitEnabled = rosterState?.policy?.advanceBookingLimitEnabled !== false && rosterState?.advanceBookingLimitEnabled !== false;
  if (delta > 0 && limitEnabled && rosterState?.maxAllowedMonth && nextMonth > rosterState.maxAllowedMonth) {
    const rtPol = getRuntimePolicy();
    const maxMonths = Number(rosterState.maxAdvanceMonths || rosterState.policy?.advanceBookingMaxMonths || rtPol.advanceBookingMaxMonths);
    const openDay = Number(rosterState.bookingOpenDay || rosterState.policy?.bookingOpenDay || rtPol.bookingOpenDay);
    const openTime = rosterState.bookingOpenTime || rosterState.policy?.bookingOpenTime || rtPol.bookingOpenTime;
    showToast(`🔒 ห้ามจองล่วงหน้าเกิน ${maxMonths} เดือน (เปิดรอบเดือนใหม่วันที่ ${openDay} เวลา ${openTime} น.)`, 'error');
    return;
  }
  npState.currentMonth = nextMonth;
  closeBottomSheet();
  await loadNurseRoster(false);
}

function bindEvents() {
  document.getElementById('login-unit')?.addEventListener('change', renderLoginStaffOptions);
  document.getElementById('login-staff-search')?.addEventListener('input', renderLoginStaffOptions);
  document.getElementById('login-staff')?.addEventListener('change', refreshNursePinHint);

  document.getElementById('btn-fill-demo-pin')?.addEventListener('click', () => {
    const sel = document.getElementById('login-staff');
    const pinHint = sel?.options[sel.selectedIndex]?.dataset?.pinHint || '';
    const pinInp = document.getElementById('login-pin');
    if (pinInp && pinHint) {
      pinInp.value = pinHint;
      pinInp.focus();
    }
  });

  document.getElementById('form-nurse-login')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const staff_id = document.getElementById('login-staff')?.value;
    const pin = document.getElementById('login-pin')?.value;
    try {
      const res = await npApi('/api/nurse/login', {
        method: 'POST',
        body: JSON.stringify({ staff_id, pin })
      });
      npState.staffId = res.profile.staff_id;
      npState.unitId = res.profile?.assigned_units?.[0] || res.profile?.primary_unit_id || document.getElementById('login-unit')?.value || '';
      npState.authToken = res.session?.token || '';
      localStorage.setItem(STORAGE_SESSION_KEY, npState.staffId);
      if (npState.authToken) localStorage.setItem(STORAGE_TOKEN_KEY, npState.authToken);
      document.getElementById('login-pin').value = '';
      showPortalApp();
      await loadNurseRoster(false);
      showToast(`👋 ยินดีต้อนรับ ${res.profile.full_name}`, 'success');
    } catch (err) {
      showToast(`⛔ ${err.message}`, 'error');
    }
  });

  document.getElementById('btn-switch-nurse')?.addEventListener('click', async () => {
    await AuthSession.logout(npState.authToken);
    npState.authToken = '';
    npState.staffId = '';
    npState.unitId = '';
    npState.currentUser = null;
    npState.roster = null;
    window.location.replace('/mobile');
  });

  document.getElementById('np-prev-month')?.addEventListener('click', () => shiftNpMonth(-1));
  document.getElementById('np-next-month')?.addEventListener('click', () => shiftNpMonth(1));
  document.getElementById('np-cal-prev-month')?.addEventListener('click', () => shiftNpMonth(-1));
  document.getElementById('np-cal-next-month')?.addEventListener('click', () => shiftNpMonth(1));
  document.getElementById('np-mobile-fab-book')?.addEventListener('click', () => {
    if (npState.activeTab !== 'calendar') switchNpTab('calendar');
    const rosterState = npState.roster;
    if (rosterState) {
      if (!npState.selectedDate || !rosterState.days.includes(npState.selectedDate)) {
        npState.selectedDate = rosterState.days.includes(rosterState.todayDate) ? rosterState.todayDate : rosterState.days[0];
      }
      renderCalendar();
      renderActionPanel(npState.selectedDate);
      openBottomSheetIfMobile();
    }
  });
  document.getElementById('np-input-month')?.addEventListener('change', async (e) => {
    const chosen = String(e.target.value || '').trim();
    if (!chosen) return;
    const rosterState = npState.roster;
    const limitEnabled = rosterState?.policy?.advanceBookingLimitEnabled !== false && rosterState?.advanceBookingLimitEnabled !== false;
    if (limitEnabled && rosterState?.maxAllowedMonth && chosen > rosterState.maxAllowedMonth) {
      e.target.value = npState.currentMonth;
      const rtPol = getRuntimePolicy();
      const maxMonths = Number(rosterState.maxAdvanceMonths || rosterState.policy?.advanceBookingMaxMonths || rtPol.advanceBookingMaxMonths);
      const openDay = Number(rosterState.bookingOpenDay || rosterState.policy?.bookingOpenDay || rtPol.bookingOpenDay);
      const openTime = rosterState.bookingOpenTime || rosterState.policy?.bookingOpenTime || rtPol.bookingOpenTime;
      showToast(`🔒 ห้ามจองล่วงหน้าเกิน ${maxMonths} เดือน (เปิดรอบเดือนใหม่วันที่ ${openDay} เวลา ${openTime} น.)`, 'error');
      return;
    }
    npState.currentMonth = chosen;
    closeBottomSheet();
    await loadNurseRoster(false);
  });
  document.getElementById('np-btn-refresh')?.addEventListener('click', () => {
    loadNurseRoster(true).then(() => showToast('อัปเดตข้อมูลล่าสุดเรียบร้อย', 'info'));
  });

  document.querySelectorAll('[data-np-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchNpTab(btn.dataset.npTab));
  });

  document.getElementById('np-cal-grid')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.cal-day-btn[data-cal-date]');
    if (!btn) return;
    npState.selectedDate = btn.dataset.calDate;
    npState.bookWardMode = 'HOME';
    renderCalendar();
    renderActionPanel(npState.selectedDate);
    openBottomSheetIfMobile();
  });

  document.getElementById('np-sheet-backdrop')?.addEventListener('click', closeBottomSheet);
  document.getElementById('ap-close-sheet')?.addEventListener('click', closeBottomSheet);

  document.getElementById('req-status-filters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-req-filter]');
    if (!btn) return;
    npState.reqFilter = btn.dataset.reqFilter;
    document.querySelectorAll('[data-req-filter]').forEach(b => b.classList.toggle('active', b === btn));
    renderRequestsList();
  });

  document.getElementById('np-cw-unit-filter')?.addEventListener('change', (e) => {
    npState.cwUnitFilter = e.target.value || 'ALL';
    loadCrossWardOpportunities();
  });
  document.getElementById('np-cw-shift-filters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cw-shift]');
    if (!btn) return;
    npState.cwShiftFilter = btn.dataset.cwShift || 'ALL';
    document.querySelectorAll('[data-cw-shift]').forEach(b => b.classList.toggle('active', b === btn));
    loadCrossWardOpportunities();
  });
  document.getElementById('np-cw-refresh')?.addEventListener('click', () => {
    loadCrossWardOpportunities().then(() => showToast('อัปเดตรายการเวรว่างข้ามวอร์ดแล้ว', 'info'));
  });
}

async function initPortal() {
  bindEvents();

  // ตรวจสอบ Session กลางจากระบบ RBAC/ABAC ก่อนเสมอ
  npState.authToken = getUnifiedNurseToken();
  const meHeaders = npState.authToken ? { Authorization: `Bearer ${npState.authToken}` } : {};
  const meRes = await fetch('/api/auth/me', { credentials: 'same-origin', headers: meHeaders });
  const meData = await meRes.json().catch(() => ({}));

  if (!meData.authenticated || !meData.user) {
    await showLoginScreen();
    return;
  }

  npState.currentUser = meData.user;
  const isManager = NP_MANAGER_ROLES.has(meData.user.rbac_role);
  const switchAdminBtn = document.getElementById('np-btn-switch-admin');
  if (switchAdminBtn) {
    switchAdminBtn.style.display = isManager ? 'inline-flex' : 'none';
  }

  const urlParams = new URLSearchParams(window.location.search);
  const targetStaffId = isManager
    ? (urlParams.get('staffId') || meData.user.staff_id || '')
    : (meData.user.staff_id || '');

  if (!targetStaffId) {
    if (isManager) {
      window.location.replace('/admin');
      return;
    }
    await showLoginScreen('unlinked');
    return;
  }

  await loadDirectory();
  npState.staffId = targetStaffId;
  const staffEntry = (npState.directory?.staff || []).find(s => s.staff_id === targetStaffId) || null;
  const staffOwnUnits = Array.isArray(staffEntry?.assigned_units) && staffEntry.assigned_units.length > 0
    ? staffEntry.assigned_units
    : (staffEntry?.primary_unit_id ? [staffEntry.primary_unit_id] : []);
  const requestedUrlUnit = String(urlParams.get('unitId') || '').trim();
  npState.unitId = (requestedUrlUnit && (isManager || staffEntry?.is_float_pool || staffOwnUnits.includes(requestedUrlUnit)))
    ? requestedUrlUnit
    : (staffOwnUnits[0] || '');
  const loginUnitSel = document.getElementById('login-unit');
  if (loginUnitSel && npState.unitId && Array.from(loginUnitSel.options).some(o => o.value === npState.unitId)) {
    loginUnitSel.value = npState.unitId;
  }
  localStorage.setItem(STORAGE_SESSION_KEY, targetStaffId);
  showPortalApp();
  try {
    await loadNurseRoster(false);
  } catch (err) {
    if (err.code === 'AUTH_REQUIRED' || err.code === 'FORBIDDEN_SELF_ONLY') {
      await showLoginScreen(err.code === 'FORBIDDEN_SELF_ONLY' ? 'forbidden' : 'expired');
    } else {
      showToast(`ไม่สามารถโหลดตารางเวรได้: ${err.message}`, 'error');
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  initPortal().catch(err => {
    console.error('Nurse Portal init error:', err);
    showToast(`ไม่สามารถโหลดหน้าจองกะได้: ${err.message}`, 'error');
  });
});
