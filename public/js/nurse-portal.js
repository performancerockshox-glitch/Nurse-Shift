/**
 * Frontend Controller — Nurse Self-Service Shift Booking Portal (/nurse)
 * รองรับทั้งมือถือ (Mobile-First Slide-Up Bottom Sheet) และคอมพิวเตอร์ (Desktop 2-Column)
 */

const NP_THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
];
const NP_THAI_DAYS_FULL = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
const STORAGE_SESSION_KEY = 'smart_nurse_portal_staff_id';
const STORAGE_TOKEN_KEY = 'smart_nurse_portal_token_v1';

const npState = {
  directory: null,
  staffId: '',
  authToken: localStorage.getItem(STORAGE_TOKEN_KEY) || '',
  currentMonth: '',
  roster: null,
  selectedDate: '',
  activeTab: 'calendar',
  actionMode: 'SHIFT_BOOKING', // SHIFT_BOOKING | PRE_OFF_REQUEST | SWAP
  selectedBookShift: 'D',
  reqFilter: 'ALL'
};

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
  const wrap = document.getElementById('np-toast-container');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = `np-toast ${type}`;
  el.textContent = formatDisplayTextDates(msg);
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function npApi(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (npState.authToken && !headers.Authorization) {
    headers.Authorization = `Bearer ${npState.authToken}`;
  }
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.includes('/login')) {
      localStorage.removeItem(STORAGE_SESSION_KEY);
      localStorage.removeItem(STORAGE_TOKEN_KEY);
      npState.authToken = '';
      npState.staffId = '';
      showLoginScreen();
    }
    const err = new Error(data.message || `เกิดข้อผิดพลาด (${res.status})`);
    err.code = data.code;
    throw err;
  }
  return data;
}

function formatThaiMonth(ym) {
  if (!ym || !ym.includes('-')) return ym || '-';
  const [y, m] = ym.split('-').map(Number);
  return `${NP_THAI_MONTHS[m - 1] || m} ${y + 543}`;
}

function formatThaiFullDate(iso) {
  if (!iso || !iso.includes('-')) return iso || '-';
  const dt = new Date(`${iso}T00:00:00`);
  return `วัน${NP_THAI_DAYS_FULL[dt.getDay()]}ที่ ${formatDMY(iso)}`;
}

function getLastDayOfMonthIso(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m) return '';
  const last = new Date(y, m, 0).getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

function isMobileViewport() {
  return window.innerWidth < 1024;
}

// ==================== LOGIN SCREEN ====================
async function loadDirectory() {
  const dir = await npApi('/api/nurse/directory');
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
      `<option value="${esc(s.staff_id)}" data-pin-hint="${esc(s.pin_demo_hint)}">[${esc(s.staff_type)} • ${esc(s.clinical_ladder)}] ${esc(s.full_name)} (${esc(s.employee_code)})</option>`
    ).join('');
  }
  updateLoginPinHint();
}

function updateLoginPinHint() {
  const staffSel = document.getElementById('login-staff');
  const hintEl = document.getElementById('login-pin-hint');
  if (!staffSel || !hintEl) return;
  const opt = staffSel.options[staffSel.selectedIndex];
  const pinHint = opt?.dataset?.pinHint || '';
  hintEl.textContent = pinHint
    ? `💡 สำหรับทดลองใช้งาน: เลข 4 ตัวท้ายของบุคลากรท่านนี้คือ ${pinHint}`
    : '';
}

function showLoginScreen() {
  document.getElementById('login-screen').style.display = 'flex';
  document.getElementById('portal-app').style.display = 'none';
  closeBottomSheet();
}

function showPortalApp() {
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('portal-app').style.display = 'block';
}

// ==================== LOAD PERSONAL ROSTER ====================
async function loadNurseRoster(keepSelectedDate = true) {
  if (!npState.staffId) return;
  const chosenUnit = document.getElementById('login-unit')?.value || npState.roster?.unit?.unit_id || '';
  const unitParam = chosenUnit ? `&unitId=${encodeURIComponent(chosenUnit)}` : '';
  const url = `/api/nurse/me-roster?staffId=${encodeURIComponent(npState.staffId)}&month=${encodeURIComponent(npState.currentMonth)}${unitParam}`;
  const data = await npApi(url);
  npState.roster = data;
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
}

function renderHeader() {
  const r = npState.roster;
  if (!r) return;
  const p = r.profile;
  const isPn = p.staff_type === 'PN';

  const avatar = document.getElementById('np-avatar');
  if (avatar) {
    avatar.className = `nurse-avatar ${isPn ? 'pn-av' : ''}`;
    avatar.textContent = isPn ? '🧑‍⚕️' : '👩‍⚕️';
  }
  document.getElementById('np-full-name').textContent = p.full_name;
  const roleBadge = document.getElementById('np-role-badge');
  roleBadge.className = `role-badge ${isPn ? 'pn' : 'rn'}`;
  roleBadge.textContent = p.staff_type;
  document.getElementById('np-ladder-badge').textContent = p.clinical_ladder;
  document.getElementById('np-unit-line').textContent = `${r.unit.unit_name} • ${p.employee_code}`;
  document.getElementById('np-month-label').textContent = formatThaiMonth(r.month);

  const hBar = document.getElementById('np-horizon-bar');
  if (hBar) {
    const horizonTxt = r.isWaitingFor0800OnDay1 && r.nextUnlockMonth
      ? `รอบเดือน ${formatThaiMonth(r.nextUnlockMonth)} เปิดให้จองวันนี้เวลา ${r.bookingOpenTime} น. (ขณะนี้จองได้ถึง ${formatThaiMonth(r.maxAllowedMonth)})`
      : `จองล่วงหน้าได้ถึง ${formatThaiMonth(r.maxAllowedMonth)} (เปิดรอบใหม่วันที่ 1 เวลา ${r.bookingOpenTime} น.)`;
    const ruleTxt = 'รองรับ NNDDD / DDDNN • ห้าม NXD • D/N ≤ 3 วันติด • หยุด ≤ 9 วันติด';
    hBar.innerHTML = `<span>${esc(horizonTxt)}</span><span style="color:#64748b;">${esc(ruleTxt)}</span>`;
  }

  const pendingCount = (r.myRequests || []).filter(x => x.status === 'PENDING' && x.is_requester).length;
  for (const id of ['np-pending-badge-desktop', 'np-pending-badge-mobile']) {
    const b = document.getElementById(id);
    if (b) {
      b.style.display = pendingCount > 0 ? 'inline-flex' : 'none';
      b.textContent = String(pendingCount);
    }
  }
}

function renderMiniKpis() {
  const st = npState.roster?.myStats;
  if (!st) return;
  document.getElementById('kpi-dn-val').textContent = `${st.count_d} / ${st.count_n}`;
  document.getElementById('kpi-hours-sub').textContent = `รวม ${Number(st.total_hours || 0).toLocaleString()} ชม.${st.count_ot ? ` (+${st.count_ot} OT)` : ''}`;

  document.getElementById('kpi-off-val').textContent = `${st.used_off_total} / ${st.off_quota}`;
  const rem = Number(st.remaining_off_quota ?? (st.off_quota - st.used_off_total));
  const remEl = document.getElementById('kpi-off-rem');
  remEl.textContent = rem >= 0 ? `คงเหลือ ${rem} วัน` : `เกินโควตา ${Math.abs(rem)} วัน`;
  remEl.style.color = rem < 0 ? '#dc2626' : '#047857';

  document.getElementById('kpi-pay-val').textContent = `${Number(st.total_allowance || 0).toLocaleString()} ฿`;
  document.getElementById('kpi-hol-sub').textContent = `เวรวันหยุดไทย ${st.count_holiday_work || 0} กะ`;
}

// ==================== INTERACTIVE CALENDAR ====================
function renderCalendar() {
  const r = npState.roster;
  const grid = document.getElementById('np-cal-grid');
  if (!r || !grid) return;

  document.getElementById('np-cal-title').textContent = `ปฏิทินเวรของฉัน — ${formatThaiMonth(r.month)}`;

  const firstDay = new Date(`${r.days[0]}T00:00:00`);
  const leadingEmpty = firstDay.getDay(); // 0=Sun..6=Sat
  let html = '';

  for (let i = 0; i < leadingEmpty; i++) {
    html += `<div class="cal-cell-empty"></div>`;
  }

  for (const iso of r.days) {
    const dt = new Date(`${iso}T00:00:00`);
    const dayNum = dt.getDate();
    const dow = dt.getDay();
    const isWeekend = dow === 0 || dow === 6;
    const isToday = iso === r.todayDate;
    const isSelected = iso === npState.selectedDate;
    const av = r.dayAvailability[iso] || {};
    const code = av.myShift || '';
    const isInCharge = (code === 'D' || code === 'N') && av.myRole === 'IN_CHARGE';
    const hasHol = Boolean(av.holiday);
    const hasPending = Boolean(av.pendingReq);

    const openSlots = (av.quotaD?.remaining || 0) + (av.quotaN?.remaining || 0);
    const availClass = (av.canBookD || av.canBookN)
      ? (openSlots >= 2 ? 'open' : 'limited')
      : 'full';

    const chipHtml = code
      ? `<span class="cal-shift-badge s-${esc(code)}">${esc(code)}${isInCharge ? '⭐' : ''}${av.myIsOt ? '<small style="font-size:8px;color:#ea580c;">OT</small>' : ''}</span>`
      : `<span class="cal-shift-badge s-EMPTY">·</span>`;

    const footHtml = hasPending
      ? `<span class="cal-pend-tag">⏳ ${esc(av.pendingReq.shift_code)}</span>`
      : `<i class="avail-dot ${availClass}" title="${(av.canBookD || av.canBookN) ? 'มีโควตากะว่าง' : 'เต็มหรือไม่เข้าเงื่อนไข'}"></i>`;

    html += `
      <button type="button"
        class="cal-day-btn ${isWeekend ? 'is-weekend' : ''} ${hasHol ? 'is-holiday' : ''} ${isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''}"
        data-cal-date="${esc(iso)}">
        <div class="cal-day-top">
          <span class="cal-day-num">${dayNum}</span>
          <span>${hasHol ? '🇹🇭' : ''}</span>
        </div>
        ${chipHtml}
        <div class="cal-day-foot">${footHtml}</div>
      </button>
    `;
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

function renderActionPanel(iso) {
  const r = npState.roster;
  const titleEl = document.getElementById('ap-date-title');
  const subEl = document.getElementById('ap-date-sub');
  const bodyEl = document.getElementById('ap-body');
  if (!r || !iso || !bodyEl) return;

  const av = r.dayAvailability[iso];
  if (!av) {
    bodyEl.innerHTML = `<div class="empty-placeholder">กรุณาเลือกวันที่ภายในเดือน ${esc(formatThaiMonth(r.month))}</div>`;
    return;
  }

  const role = r.profile.staff_type;
  titleEl.textContent = formatThaiFullDate(iso);
  subEl.textContent = `โควตากะสายวิชาชีพ ${role} • ${r.unit.unit_name}`;

  let html = '';

  if (av.holiday) {
    html += `
      <div class="ap-holiday-box">
        🇹🇭 <strong>${esc(av.holiday.holiday_name_th)}</strong><br/>
        <span style="font-size:11.5px;">💰 ผู้ขึ้นเวร D / N ในวันนี้จะได้รับเรตค่าเวรพิเศษวันหยุด (OT) โดยอัตโนมัติ</span>
      </div>
    `;
  }

  const npDaySvg = '<svg class="shift-svg-icon day" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="#f59e0b"/><g stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="2" x2="12" y2="4.5"/><line x1="12" y1="19.5" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="6.7" y2="6.7"/><line x1="17.3" y1="17.3" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="4.5" y2="12"/><line x1="19.5" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="6.7" y2="17.3"/><line x1="17.3" y1="6.7" x2="19.07" y2="4.93"/></g></svg>';
  const npNightSvg = '<svg class="shift-svg-icon night" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.35 15.36A9 9 0 0 1 8.64 3.65a9 9 0 1 0 11.71 11.71Z" fill="#4f46e5"/><path d="M17.5 4.5l.65 1.45 1.45.65-1.45.65-.65 1.45-.65-1.45-1.45-.65 1.45-.65.65-1.45Z" fill="#f59e0b"/><circle cx="20.5" cy="9.5" r="1" fill="#6366f1"/></svg>';
  const shiftDescMap = {
    D: 'เวร D (07:00 – 19:00 น.)',
    N: 'เวร N (19:00 – 07:00 น.)',
    OFF: '⚪ OFF (วันหยุดพักเวร)',
    VAC: '🏖️ VAC (ลาพักร้อน)',
    SICK: '🤒 SICK (ลาป่วย)',
    TRN: '📚 TRN (อบรม/ประชุม)'
  };
  const curShiftText = av.myShift ? (shiftDescMap[av.myShift] || av.myShift) : 'ยังไม่มีเวรจัดไว้ (ว่าง)';
  const curShiftIcon = av.myShift === 'D' ? npDaySvg : (av.myShift === 'N' ? npNightSvg : '');

  html += `
    <div class="ap-current-box">
      <div>
        <div style="font-size:11.5px; color:#64748b; font-weight:600;">ตารางปัจจุบันของฉันในวันนี้</div>
        <div style="font-size:14px; font-weight:700; margin-top:2px;">
          ${curShiftIcon}${esc(curShiftText)}
          ${av.myRole === 'IN_CHARGE' ? ' <span style="color:#d97706;">⭐ In-Charge</span>' : ''}
          ${av.myIsOt ? ' <span style="color:#ea580c;">⚡ OT</span>' : ''}
        </div>
        ${av.myZone ? `<div style="font-size:11.5px; color:#475569;">โซน/ห้อง: <strong>${esc(av.myZone)}</strong></div>` : ''}
      </div>
    </div>
  `;

  html += `
    <div class="ap-quota-grid">
      <div class="ap-quota-tile ${av.quotaD.remaining > 0 ? 'q-open' : 'q-full'}">
        <div class="q-title">${npDaySvg}กะ D (${esc(role)})</div>
        <div class="q-num">${av.quotaD.remaining > 0 ? `ว่าง ${av.quotaD.remaining}` : 'เต็มแล้ว'}</div>
        <div style="font-size:10.5px; color:#64748b;">${av.quotaD.current}/${av.quotaD.max} คน</div>
      </div>
      <div class="ap-quota-tile ${av.quotaN.remaining > 0 ? 'q-open' : 'q-full'}">
        <div class="q-title">${npNightSvg}กะ N (${esc(role)})</div>
        <div class="q-num">${av.quotaN.remaining > 0 ? `ว่าง ${av.quotaN.remaining}` : 'เต็มแล้ว'}</div>
        <div style="font-size:10.5px; color:#64748b;">${av.quotaN.current}/${av.quotaN.max} คน</div>
      </div>
      <div class="ap-quota-tile ${av.quotaOff.remaining > 0 ? 'q-open' : 'q-full'}">
        <div class="q-title">🏖️ หยุด (${esc(role)})</div>
        <div class="q-num">${av.quotaOff.remaining > 0 ? `ว่าง ${av.quotaOff.remaining}` : 'เต็มแล้ว'}</div>
        <div style="font-size:10.5px; color:#64748b;">${av.quotaOff.current}/${av.quotaOff.max} คน</div>
      </div>
    </div>
  `;

  if (av.pendingReq) {
    html += `
      <div class="ap-pending-card">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong style="color:#92400e;">⏳ มีคำขอรออนุมัติในวันนี้</strong>
          <span class="req-status-pill PENDING">#${esc(av.pendingReq.swap_id)}</span>
        </div>
        <div style="font-size:13px;">
          รายการที่ยื่นไว้: <strong>${esc(av.pendingReq.shift_code)}</strong> (${esc(av.pendingReq.request_type === 'SHIFT_BOOKING' ? 'จองเวรล่วงหน้า' : (av.pendingReq.request_type === 'PRE_OFF_REQUEST' ? 'ขอหยุด/ลาล่วงหน้า' : 'ขอแลกเวร'))})
        </div>
        <div style="font-size:12px; color:#64748b;">เหตุผล: ${esc(av.pendingReq.reason)}</div>
        <button type="button" class="np-btn np-btn-danger-soft" onclick="window.npCancelRequest('${esc(av.pendingReq.swap_id)}')">
          ยกเลิกคำขอนี้ (เพื่อจองใหม่)
        </button>
      </div>
    `;
    bodyEl.innerHTML = html;
    return;
  }

  if (r.isBeyondAdvanceLimit) {
    html += `<div class="ap-block-alert">🔒 ${esc(formatDisplayTextDates(r.advanceLimitMessage))}</div>`;
    bodyEl.innerHTML = html;
    return;
  }

  // Mode Tabs (Book Shift | Request Off | Swap)
  html += `
    <div class="ap-mode-tabs">
      <button type="button" class="ap-mode-btn ${npState.actionMode === 'SHIFT_BOOKING' ? 'active' : ''}" data-ap-mode="SHIFT_BOOKING">${npDaySvg}จองกะ D/N</button>
      <button type="button" class="ap-mode-btn ${npState.actionMode === 'PRE_OFF_REQUEST' ? 'active' : ''}" data-ap-mode="PRE_OFF_REQUEST">🏖️ ขอหยุด/ลา</button>
      <button type="button" class="ap-mode-btn ${npState.actionMode === 'SWAP' ? 'active' : ''}" data-ap-mode="SWAP">🔄 ขอแลกเวร</button>
    </div>
  `;

  if (npState.actionMode === 'SHIFT_BOOKING') {
    if (npState.selectedBookShift === 'D' && !av.canBookD && av.canBookN) {
      npState.selectedBookShift = 'N';
    } else if (npState.selectedBookShift === 'N' && !av.canBookN && av.canBookD) {
      npState.selectedBookShift = 'D';
    }
    const chosenShift = npState.selectedBookShift;
    const canSubmitShift = (chosenShift === 'D' && av.canBookD) || (chosenShift === 'N' && av.canBookN);

    html += `
      <div class="shift-choice-grid">
        <button type="button" class="shift-choice-btn ${chosenShift === 'D' && av.canBookD ? 'selected' : ''}" data-choose-shift="D" ${av.canBookD ? '' : 'disabled'}>
          <span class="sc-head">${npDaySvg}เวร D (เช้า)</span>
          <span class="sc-time">07:00 – 19:00 น.</span>
          <span class="sc-status ${av.canBookD ? 'ok' : 'err'}">${av.canBookD ? `✅ จองได้ (ว่าง ${av.quotaD.remaining})` : '🚫 จองไม่ได้'}</span>
        </button>
        <button type="button" class="shift-choice-btn ${chosenShift === 'N' && av.canBookN ? 'selected' : ''}" data-choose-shift="N" ${av.canBookN ? '' : 'disabled'}>
          <span class="sc-head">${npNightSvg}เวร N (ดึก)</span>
          <span class="sc-time">19:00 – 07:00 น.</span>
          <span class="sc-status ${av.canBookN ? 'ok' : 'err'}">${av.canBookN ? `✅ จองได้ (ว่าง ${av.quotaN.remaining})` : '🚫 จองไม่ได้'}</span>
        </button>
      </div>
    `;

    if (!av.canBookD && av.blockReasonD) {
      html += `<div class="ap-block-alert" style="margin-bottom:8px;">${npDaySvg}เวร D: ${esc(formatDisplayTextDates(av.blockReasonD))}</div>`;
    }
    if (!av.canBookN && av.blockReasonN) {
      html += `<div class="ap-block-alert" style="margin-bottom:8px;">${npNightSvg}เวร N: ${esc(formatDisplayTextDates(av.blockReasonN))}</div>`;
    }

    html += `
      <form id="np-form-action" class="login-form" style="gap:10px;">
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
  } else if (npState.actionMode === 'PRE_OFF_REQUEST') {
    const maxOff = r.unit.max_consecutive_off_days || 9;
    const maxDateIso = getLastDayOfMonthIso(r.maxAllowedMonth);
    html += !av.canRequestOff && av.blockReasonOff
      ? `<div class="ap-block-alert">🏖️ ${esc(formatDisplayTextDates(av.blockReasonOff))}</div>`
      : '';
    html += `
      <form id="np-form-action" class="login-form" style="gap:10px;">
        <div class="np-field">
          <label for="np-leave-code">ประเภทวันหยุด / การลา</label>
          <select id="np-leave-code">
            <option value="OFF">⚪ OFF — ขอหยุดพักเวร</option>
            <option value="VAC">🏖️ VAC — ลาพักร้อน</option>
            <option value="SICK">🤒 SICK — ลาป่วย</option>
            <option value="TRN">📚 TRN — ไปอบรม/ประชุมวิชาการ</option>
          </select>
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
        <button type="submit" class="np-btn np-btn-primary np-btn-lg">🏖️ ส่งคำขอหยุด / ลาล่วงหน้า</button>
      </form>
    `;
  } else {
    const peers = r.sameRolePeers || [];
    const peerOpts = peers.map(p =>
      `<option value="${esc(p.staff_id)}">[${esc(p.staff_type)} • ${esc(p.clinical_ladder)}] ${esc(p.full_name)}</option>`
    ).join('');
    html += `
      <form id="np-form-action" class="login-form" style="gap:10px;">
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
        <button type="submit" class="np-btn np-btn-primary np-btn-lg" ${peers.length > 0 ? '' : 'disabled'}>🔄 ส่งคำขอแลกเวร</button>
      </form>
    `;
  }

  bodyEl.innerHTML = html;

  if (window.ShadcnDatePicker) {
    if (typeof window.ShadcnDatePicker.setHolidaysMap === 'function') {
      window.ShadcnDatePicker.setHolidaysMap(r.holidayMap || {});
    }
    if (typeof window.ShadcnDatePicker.enhanceAll === 'function') {
      window.ShadcnDatePicker.enhanceAll(bodyEl);
    }
  }

  // Bind dynamic interactions inside Action Panel
  bodyEl.querySelectorAll('[data-ap-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      npState.actionMode = btn.dataset.apMode;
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
      const diff = Math.round((new Date(`${endDateInp.value}T00:00:00Z`) - new Date(`${iso}T00:00:00Z`)) / 86400000) + 1;
      const maxOff = r.unit.max_consecutive_off_days || 9;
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

async function submitBookingAction(iso) {
  const r = npState.roster;
  if (!r) return;
  const reason = String(document.getElementById('np-reason')?.value || '').trim() || 'ดำเนินการผ่านหน้าจองกะพยาบาล';
  let payload;

  if (npState.actionMode === 'SHIFT_BOOKING') {
    payload = {
      unit_id: r.unit.unit_id,
      request_type: 'SHIFT_BOOKING',
      requester_staff_id: r.profile.staff_id,
      requester_date: iso,
      requester_end_date: iso,
      requester_shift_code: npState.selectedBookShift,
      reason
    };
  } else if (npState.actionMode === 'PRE_OFF_REQUEST') {
    const endD = document.getElementById('np-off-end-date')?.value || iso;
    const leaveCode = document.getElementById('np-leave-code')?.value || 'OFF';
    payload = {
      unit_id: r.unit.unit_id,
      request_type: 'PRE_OFF_REQUEST',
      requester_staff_id: r.profile.staff_id,
      requester_date: iso,
      requester_end_date: endD,
      requester_shift_code: leaveCode,
      reason
    };
  } else {
    payload = {
      unit_id: r.unit.unit_id,
      request_type: 'SWAP',
      requester_staff_id: r.profile.staff_id,
      requester_date: iso,
      target_staff_id: document.getElementById('np-swap-peer')?.value,
      target_date: document.getElementById('np-swap-target-date')?.value || iso,
      reason
    };
  }

  try {
    await npApi('/api/swaps', { method: 'POST', body: JSON.stringify(payload) });
    showToast('✅ ส่งคำขอเรียบร้อยแล้ว! รอหัวหน้าหอผู้ป่วยพิจารณาอนุมัติ', 'success');
    closeBottomSheet();
    await loadNurseRoster(true);
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
}

window.npCancelRequest = async function (swapId) {
  if (!confirm('ยืนยันการยกเลิกคำขอนี้ใช่หรือไม่?')) return;
  try {
    await npApi(`/api/swaps/${encodeURIComponent(swapId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ staff_id: npState.staffId })
    });
    showToast('ยกเลิกคำขอเรียบร้อยแล้ว สามารถจองกะใหม่ได้ทันที', 'warning');
    closeBottomSheet();
    await loadNurseRoster(true);
  } catch (err) {
    showToast(`⛔ ${err.message}`, 'error');
  }
};

// ==================== TAB B: MY REQUESTS ====================
function renderRequestsList() {
  const container = document.getElementById('np-requests-list');
  const r = npState.roster;
  if (!container || !r) return;

  const list = (r.myRequests || []).filter(sw => {
    if (npState.reqFilter === 'ALL') return true;
    return sw.status === npState.reqFilter;
  });

  if (list.length === 0) {
    container.innerHTML = `<div class="empty-placeholder">ยังไม่มีรายการคำขอในหมวดนี้</div>`;
    return;
  }

  const statusLabel = {
    PENDING: '⏳ รออนุมัติ',
    APPROVED: '✅ อนุมัติแล้ว',
    REJECTED: '❌ ปฏิเสธ',
    CANCELLED: 'ยกเลิกแล้ว'
  };

  container.innerHTML = list.map(sw => {
    let titleHtml = '';
    if (sw.request_type === 'SHIFT_BOOKING') {
      titleHtml = `<strong>📅 จองเวร ${esc(sw.requester_shift_code)}</strong> • วันที่ ${esc(formatDMY(sw.requester_date))}`;
    } else if (sw.request_type === 'PRE_OFF_REQUEST') {
      const rangeTxt = sw.requester_end_date && sw.requester_end_date !== sw.requester_date
        ? `${formatDMY(sw.requester_date)} ถึง ${formatDMY(sw.requester_end_date)}`
        : formatDMY(sw.requester_date);
      titleHtml = `<strong>🏖️ ขอหยุด (${esc(sw.requester_shift_code)})</strong> • ${esc(rangeTxt)}`;
    } else {
      titleHtml = `<strong>🔄 แลกเวร</strong> • ${esc(sw.requester_name)} (${esc(formatDMY(sw.requester_date))}) ↔ ${esc(sw.target_name)} (${esc(formatDMY(sw.target_date))})`;
    }

    const canCancel = sw.status === 'PENDING' && sw.is_requester;
    return `
      <div class="req-card">
        <div style="flex:1; min-width:220px;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
            <span class="req-status-pill ${esc(sw.status)}">${esc(statusLabel[sw.status] || sw.status)}</span>
            <small style="color:#64748b; font-weight:700;">#${esc(sw.swap_id)}</small>
          </div>
          <div style="font-size:13.5px;">${titleHtml}</div>
          <div style="font-size:12px; color:#64748b; margin-top:3px;">เหตุผล: ${esc(sw.reason)}</div>
        </div>
        ${canCancel ? `
          <div>
            <button type="button" class="np-btn np-btn-danger-soft" onclick="window.npCancelRequest('${esc(sw.swap_id)}')">
              ยกเลิกคำขอ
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
  const r = npState.roster;
  if (!container || !r) return;

  const st = r.myStats;
  const p = r.profile;
  const holDatesTxt = (st.holiday_work_dates || []).length > 0
    ? st.holiday_work_dates.map(formatDMY).join(', ')
    : 'ไม่มี';

  container.innerHTML = `
    <div class="summary-grid">
      <div class="summary-box">
        <h3>📊 สรุปชั่วโมงและจำนวนเวร (${esc(formatThaiMonth(r.month))})</h3>
        <div class="summary-row"><span><svg class="shift-svg-icon day" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="#f59e0b"/><g stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="2" x2="12" y2="4.5"/><line x1="12" y1="19.5" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="6.7" y2="6.7"/><line x1="17.3" y1="17.3" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="4.5" y2="12"/><line x1="19.5" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="6.7" y2="17.3"/><line x1="17.3" y1="6.7" x2="19.07" y2="4.93"/></g></svg>เวรกลางวัน (D: 07:00–19:00)</span><strong>${st.count_d} กะ</strong></div>
        <div class="summary-row"><span><svg class="shift-svg-icon night" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.35 15.36A9 9 0 0 1 8.64 3.65a9 9 0 1 0 11.71 11.71Z" fill="#4f46e5"/><path d="M17.5 4.5l.65 1.45 1.45.65-1.45.65-.65 1.45-.65-1.45-1.45-.65 1.45-.65.65-1.45Z" fill="#f59e0b"/><circle cx="20.5" cy="9.5" r="1" fill="#6366f1"/></svg>เวรกลางคืน (N: 19:00–07:00)</span><strong>${st.count_n} กะ</strong></div>
        <div class="summary-row"><span>🇹🇭 เวรตรงวันหยุดราชการไทย</span><strong style="color:#dc2626;">${st.count_holiday_work || 0} กะ</strong></div>
        <div class="summary-row"><span>⚡ เวรเสริมล่วงเวลา (OT)</span><strong>${st.count_ot || 0} กะ</strong></div>
        <div class="summary-row"><span>🏖️ วันหยุดใช้ไป / โควตาเดือนนี้</span><strong>${st.used_off_total} / ${st.off_quota} วัน</strong></div>
        <div class="summary-row total"><span>⏱️ ชั่วโมงทำงานรวม</span><span>${Number(st.total_hours || 0).toLocaleString()} ชม.</span></div>
      </div>

      <div class="summary-box">
        <h3>💰 ประมาณการค่าตอบแทนเวรส่วนตัว (${esc(p.staff_type)})</h3>
        <div class="summary-row"><span>ค่าเวรวันปกติ</span><strong>${Number(st.regular_allowance || 0).toLocaleString()} ฿</strong></div>
        <div class="summary-row"><span>ค่าเวรวันหยุดนักขัตฤกษ์ (เรตพิเศษ/OT)</span><strong style="color:#b45309;">${Number(st.holiday_allowance || 0).toLocaleString()} ฿</strong></div>
        <div class="summary-row"><span>ค่าเวรล่วงเวลาเสริม (OT)</span><strong>${Number(st.ot_allowance || 0).toLocaleString()} ฿</strong></div>
        <div class="summary-row"><span>วันที่ขึ้นเวรตรงวันหยุดไทย</span><small style="color:#475569; text-align:right;">${esc(holDatesTxt)}</small></div>
        <div class="summary-row total"><span>รวมค่าตอบแทนประมาณการ</span><span>${Number(st.total_allowance || 0).toLocaleString()} ฿</span></div>
      </div>
    </div>
  `;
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
  if (tabName !== 'calendar') closeBottomSheet();
}

async function shiftNpMonth(delta) {
  const [y, m] = npState.currentMonth.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  const nextMonth = dt.toISOString().slice(0, 7);
  if (delta > 0 && npState.roster?.maxAllowedMonth && nextMonth > npState.roster.maxAllowedMonth) {
    showToast(`🔒 ห้ามจองล่วงหน้าเกิน 2 เดือน (เปิดรอบเดือนใหม่วันที่ 1 เวลา ${npState.roster.bookingOpenTime || '08:00'} น.)`, 'error');
    return;
  }
  npState.currentMonth = nextMonth;
  closeBottomSheet();
  await loadNurseRoster(false);
}

function bindEvents() {
  document.getElementById('login-unit')?.addEventListener('change', renderLoginStaffOptions);
  document.getElementById('login-staff-search')?.addEventListener('input', renderLoginStaffOptions);
  document.getElementById('login-staff')?.addEventListener('change', updateLoginPinHint);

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
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(npState.authToken ? { Authorization: `Bearer ${npState.authToken}` } : {}) },
        body: JSON.stringify({ token: npState.authToken })
      });
    } catch (e) {}
    localStorage.removeItem(STORAGE_SESSION_KEY);
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    npState.authToken = '';
    npState.staffId = '';
    npState.roster = null;
    showLoginScreen();
  });

  document.getElementById('np-prev-month')?.addEventListener('click', () => shiftNpMonth(-1));
  document.getElementById('np-next-month')?.addEventListener('click', () => shiftNpMonth(1));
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
}

async function initPortal() {
  bindEvents();
  await loadDirectory();

  const urlParams = new URLSearchParams(window.location.search);
  const savedStaffId = urlParams.get('staffId') || localStorage.getItem(STORAGE_SESSION_KEY);
  if (savedStaffId && npState.directory?.staff?.some(s => s.staff_id === savedStaffId)) {
    npState.staffId = savedStaffId;
    showPortalApp();
    try {
      await loadNurseRoster(false);
    } catch (err) {
      localStorage.removeItem(STORAGE_SESSION_KEY);
      showLoginScreen();
    }
  } else {
    showLoginScreen();
  }
}

window.addEventListener('DOMContentLoaded', () => {
  initPortal().catch(err => {
    console.error('Nurse Portal init error:', err);
    showToast(`ไม่สามารถโหลดหน้าจองกะได้: ${err.message}`, 'error');
  });
});
