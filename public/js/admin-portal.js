/**
 * Frontend Controller — Mobile Admin Approval Portal (/admin)
 * สำหรับหัวหน้าหอผู้ป่วย / ผู้ดูแลระบบ พิจารณาอนุมัติหรือปฏิเสธคำขอจองเวร ขอหยุด และแลกเวรทางมือถือ
 */

const AuthSession = window.SmartNurseAuth;
const ADMIN_SESSION_KEY = AuthSession.KEYS.ADMIN_SESSION;
const ADMIN_MANAGER_ROLES = AuthSession.MANAGER_ROLES;

function getUnifiedAdminToken() {
  return AuthSession.getToken();
}

let adminRedirectingToLogin = false;

async function redirectAdminToLogin(reason = '') {
  if (adminRedirectingToLogin) return;
  adminRedirectingToLogin = true;
  const tok = adminState.authToken || getUnifiedAdminToken();
  adminState.profile = null;
  adminState.authToken = '';
  await AuthSession.logout(tok);
  const reasonParam = reason ? `&reason=${encodeURIComponent(reason)}` : '';
  window.location.replace(`/mobile?next=/admin${reasonParam}`);
}

const adminState = {
  directory: null,
  profile: null,
  authToken: '',
  unitId: '',
  currentMonth: '',
  dashboard: null,
  activeTab: 'pending', // pending | history | daily
  typeFilter: 'ALL',
  historyStatusFilter: 'ALL',
  searchQuery: '',
  pendingRejectSwapId: null
};

const {
  RBAC_ROLES,
  SWAP_STATUS,
  ICONS,
  SWAP_STATUS_LABELS,
  REQUEST_TYPE_LABELS,
  syncRuntimePolicy,
  esc,
  formatDMY,
  formatThaiShortMonthLabel: formatMonthLabel,
  formatThaiShortHeroDate,
  getThaiTimeGreetingHtml,
  shiftMonth,
  createToast,
  syncSelectPinHint
} = window.SmartNurseUI;
const showToast = createToast({
  containerId: 'ap-toast-container',
  toastClass: 'ap-toast',
  durationMs: 3600,
  fadeOutMs: 260,
  formatDates: false
});

function formatThaiShortToday() {
  return formatThaiShortHeroDate();
}

function formatCreatedTime(iso) {
  if (!iso) return '-';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const dateLabel = dt.toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const timeLabel = dt.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${dateLabel} ${timeLabel} น.`;
}

const adminApi = window.SmartNurseUI.createApiClient({
  getToken: () => adminState.authToken,
  checkSuccessFlag: true,
  isUnauthorized: (res, _data, url) => res.status === 401 && !url.includes('/login'),
  onUnauthorized: () => redirectAdminToLogin('expired'),
  buildErrorMessage: (res, data) => data.message || `เกิดข้อผิดพลาด (${res.status})`
});

// ==================== INITIALIZATION & LOGIN ====================
async function initAdminPortal() {
  try {
    // ตรวจสอบ Session กลางจากระบบ RBAC/ABAC ก่อนเสมอ
    adminState.authToken = getUnifiedAdminToken();
    const meHeaders = adminState.authToken ? { Authorization: `Bearer ${adminState.authToken}` } : {};
    const meRes = await fetch('/api/auth/me', { credentials: 'same-origin', headers: meHeaders });
    const meData = await meRes.json().catch(() => ({}));

    if (!meData.authenticated || !meData.user) {
      await redirectAdminToLogin();
      return;
    }

    if (!ADMIN_MANAGER_ROLES.has(meData.user.rbac_role)) {
      if (meData.user.staff_id) {
        window.location.replace('/nurse');
      } else {
        await redirectAdminToLogin('unlinked');
      }
      return;
    }

    const dir = await adminApi('/api/admin/directory');
    syncRuntimePolicy(dir);
    adminState.directory = dir;
    adminState.currentMonth = dir.currentMonth;
    const hospEl = document.getElementById('admin-login-hospital');
    if (hospEl) hospEl.textContent = dir.hospitalName;

    bindAdminEvents();

    const switchNurseBtn = document.getElementById('admin-btn-switch-nurse');
    if (switchNurseBtn) {
      switchNurseBtn.style.display = meData.user.staff_id ? 'inline-flex' : 'none';
    }

    const roleLabels = {
      SUPER_ADMIN: 'SUPER ADMIN',
      ADMIN: 'ADMIN',
      HEAD_NURSE: 'HEAD NURSE'
    };
    const scope = Array.isArray(meData.user.abac_unit_scope) ? meData.user.abac_unit_scope : [];
    const savedUnit = (() => {
      try {
        const raw = localStorage.getItem(ADMIN_SESSION_KEY);
        return raw ? (JSON.parse(raw)?.unitId || '') : '';
      } catch (e) {
        return '';
      }
    })();

    let preferredUnit = savedUnit || scope[0] || meData.user.primary_unit_id || dir.units[0]?.unit_id || '';
    if (meData.user.rbac_role === RBAC_ROLES.HEAD_NURSE && scope.length > 0 && !scope.includes(preferredUnit)) {
      preferredUnit = scope[0];
    }

    adminState.profile = {
      staff_id: meData.user.staff_id || meData.user.auth_id || meData.user.username,
      full_name: meData.user.display_name || meData.user.username || 'หัวหน้าพยาบาล',
      role_label: roleLabels[meData.user.rbac_role] || meData.user.rbac_role,
      rbac_role: meData.user.rbac_role,
      primary_unit_id: meData.user.primary_unit_id || scope[0] || '',
      abac_unit_scope: scope
    };
    adminState.unitId = preferredUnit;
    enterWorkspace();
  } catch (err) {
    showToast(err.message || 'ไม่สามารถเชื่อมต่อระบบได้', 'error');
  }
}

function renderHeadNurseOptions() {
  const dir = adminState.directory;
  if (!dir) return;
  const unitId = document.getElementById('admin-login-unit').value;
  const staffSel = document.getElementById('admin-login-staff');
  const unitHeads = (dir.headNurses || []).filter(h => h.primary_unit_id === unitId);
  const otherHeads = (dir.headNurses || []).filter(h => h.primary_unit_id !== unitId);

  const opts = [];
  for (const h of unitHeads) {
    opts.push(`<option value="${esc(h.staff_id)}" data-pin="${esc(h.pin_demo_hint || '')}">${esc(h.full_name)} (หัวหน้าประจำแผนก)</option>`);
  }
  opts.push(`<option value="ADMIN_MASTER" data-pin="${esc(dir.masterPinDemoHint || '')}">หัวหน้าพยาบาล / ผู้ดูแลระบบกลาง (PIN กลาง)</option>`);
  for (const h of otherHeads) {
    opts.push(`<option value="${esc(h.staff_id)}" data-pin="${esc(h.pin_demo_hint || '')}">${esc(h.full_name)} (${esc(h.primary_unit_id)})</option>`);
  }
  staffSel.innerHTML = opts.join('');
  refreshAdminPinHint();
}

function refreshAdminPinHint() {
  syncSelectPinHint({
    selectId: 'admin-login-staff',
    hintId: 'admin-pin-hint',
    attrName: 'data-pin',
    formatMessage: pin => `PIN สำหรับทดสอบ: ${pin}`,
    hideWhenEmpty: true
  });
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const unitId = document.getElementById('admin-login-unit').value;
  const staffId = document.getElementById('admin-login-staff').value;
  const pin = document.getElementById('admin-login-pin').value.trim();

  const btn = document.getElementById('btn-admin-login-submit');
  btn.disabled = true;
  try {
    const res = await adminApi('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ staff_id: staffId, unit_id: unitId, pin })
    });
    adminState.profile = res.profile;
    adminState.authToken = res.session?.token || '';
    adminState.unitId = unitId || res.profile.primary_unit_id || '';
    localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify({
      profile: adminState.profile,
      token: adminState.authToken,
      unitId: adminState.unitId
    }));
    enterWorkspace();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

function enterWorkspace() {
  document.getElementById('admin-login-screen').style.display = 'none';
  document.getElementById('admin-app').style.display = 'block';
  document.getElementById('admin-reviewer-name').textContent = adminState.profile?.full_name || 'หัวหน้าพยาบาล';
  document.getElementById('admin-reviewer-role').textContent = adminState.profile?.role_label || 'HEAD';
  loadAdminDashboard();
}

// ==================== DASHBOARD LOADING & RENDERING ====================
async function loadAdminDashboard() {
  try {
    const url = `/api/admin/dashboard?unitId=${encodeURIComponent(adminState.unitId)}&month=${encodeURIComponent(adminState.currentMonth)}`;
    const data = await adminApi(url);
    syncRuntimePolicy(data);
    adminState.dashboard = data;
    renderHeaderAndKpis();
    renderActivePanel();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderHeaderAndKpis() {
  const dashData = adminState.dashboard;
  if (!dashData) return;

  document.getElementById('admin-unit-subtitle').textContent = dashData.unit ? dashData.unit.unit_name : 'ยังไม่มีหอผู้ป่วยในระบบ';

  // Mobile Hero Card
  const mGreet = document.getElementById('admin-mobile-greeting');
  if (mGreet) mGreet.innerHTML = getThaiTimeGreetingHtml();
  const mName = document.getElementById('admin-mobile-fullname');
  if (mName) mName.textContent = adminState.profile?.full_name || 'หัวหน้าพยาบาล';
  const mToday = document.getElementById('admin-mobile-today');
  if (mToday) mToday.textContent = formatThaiShortToday();
  const mRoleDot = document.getElementById('admin-mobile-role-dot');
  if (mRoleDot) {
    const roleShort = adminState.profile?.rbac_role === RBAC_ROLES.HEAD_NURSE ? 'HN' : 'ADM';
    mRoleDot.textContent = roleShort;
  }
  const mMonthLabel = document.getElementById('admin-mobile-month-label');
  if (mMonthLabel) mMonthLabel.textContent = formatMonthLabel(dashData.month);

  const monthInp = document.getElementById('admin-input-month');
  if (monthInp) {
    monthInp.value = dashData.month;
    if (dashData.horizon?.maxAllowedMonth) monthInp.max = dashData.horizon.maxAllowedMonth;
    else monthInp.removeAttribute('max');
  }

  const unitSel = document.getElementById('admin-unit-select');
  const mobileUnitSel = document.getElementById('admin-mobile-unit-select');
  const abacScope = Array.isArray(adminState.profile?.abac_unit_scope) ? adminState.profile.abac_unit_scope : [];
  const visibleUnits = (adminState.profile?.rbac_role === RBAC_ROLES.HEAD_NURSE && abacScope.length > 0)
    ? (dashData.units || []).filter(u => abacScope.includes(u.unit_id))
    : (dashData.units || []);
  const unitOptionsHtml = visibleUnits.length === 0
    ? `<option value="">ยังไม่มีหอผู้ป่วย (กรุณาเพิ่มที่หน้าหลัก)</option>`
    : visibleUnits.map(u => {
      const pendTxt = u.pending_count > 0 ? ` (รอ ${u.pending_count})` : '';
      return `<option value="${esc(u.unit_id)}" ${u.unit_id === dashData.unit?.unit_id ? 'selected' : ''}>${esc(u.unit_name)}${pendTxt}</option>`;
    }).join('');
  if (unitSel) unitSel.innerHTML = unitOptionsHtml;
  if (mobileUnitSel) mobileUnitSel.innerHTML = unitOptionsHtml;

  const countsSummary = dashData.counts || {};
  document.getElementById('kpi-pending-val').textContent = String(countsSummary.pending || 0);
  document.getElementById('kpi-approved-val').textContent = String(countsSummary.approved || 0);
  document.getElementById('kpi-closed-val').textContent = String((countsSummary.rejected || 0) + (countsSummary.cancelled || 0));

  const crit = dashData.evaluationSummary?.criticalCount || 0;
  const safetyValEl = document.getElementById('kpi-safety-val');
  safetyValEl.textContent = crit === 0 ? 'ผ่าน' : `${crit} จุด`;
  safetyValEl.style.color = crit === 0 ? '#166534' : '#dc2626';

  for (const id of ['admin-badge-desktop', 'admin-nav-badge-pending', 'admin-badge-seg']) {
    const badge = document.getElementById(id);
    if (!badge) continue;
    badge.style.display = (countsSummary.pending || 0) > 0 ? 'inline-flex' : 'none';
    badge.textContent = String(countsSummary.pending || 0);
  }
  renderAdminAccountPanel();
}

function renderAdminAccountPanel() {
  const container = document.getElementById('admin-account-body');
  if (!container) return;
  const profileData = adminState.profile || {};
  const unitName = adminState.dashboard?.unit?.unit_name || '-';
  const hasStaffId = Boolean(profileData.staff_id && !String(profileData.staff_id).startsWith('ADMIN'));

  container.innerHTML = `
    <div class="account-profile-banner">
      <div class="u-font-size-15-5px-aebf u-font-weight-700-e3ec u-color-hex-0f172a-46ba">${esc(profileData.full_name || 'หัวหน้าพยาบาล')}</div>
      <div class="u-font-size-12-5px-6750 u-color-hex-475569-0c43 u-margin-top-2px-7a21">${esc(unitName)}</div>
      <div class="u-font-size-11-5px-1ca9 u-color-hex-0f766e-96ca u-font-weight-700-e3ec u-margin-top-2px-7a21">${esc(profileData.role_label || 'HEAD NURSE')}</div>
    </div>
    <div class="account-menu-list">
      <button type="button" class="account-action-btn primary" id="admin-acc-refresh">
        <span>↻ อัปเดตข้อมูลล่าสุด</span>
        <span>›</span>
      </button>
      ${hasStaffId ? `
        <a href="/nurse" class="account-action-btn primary">
          <span>สลับไปหน้าจองกะของฉัน (/nurse)</span>
          <span>›</span>
        </a>
      ` : ''}
      <button type="button" class="account-action-btn danger" id="admin-acc-logout">
        <span>ออกจากระบบ</span>
        <span>›</span>
      </button>
    </div>
  `;

  document.getElementById('admin-acc-refresh')?.addEventListener('click', () => {
    loadAdminDashboard().then(() => showToast('อัปเดตข้อมูลล่าสุดเรียบร้อย', 'success'));
  });
  document.getElementById('admin-acc-logout')?.addEventListener('click', () => {
    document.getElementById('btn-admin-logout')?.click();
  });
}

function switchAdminTab(tab) {
  adminState.activeTab = tab;
  document.querySelectorAll('[data-admin-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-admin-tab') === tab);
  });
  document.querySelectorAll('.admin-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === `admin-panel-${tab}`);
  });
  const filterSec = document.getElementById('admin-filter-section');
  if (filterSec) {
    filterSec.style.display = (tab === 'daily' || tab === 'account') ? 'none' : 'flex';
  }
  const segPill = document.getElementById('admin-mobile-seg-pill');
  if (segPill) {
    segPill.style.display = (tab === 'pending' || tab === 'history') ? '' : 'none';
  }
  if (tab === 'account') {
    renderAdminAccountPanel();
  } else {
    renderActivePanel();
  }
}

function renderActivePanel() {
  if (adminState.activeTab === 'pending') {
    renderPendingQueue();
  } else if (adminState.activeTab === 'history') {
    renderHistoryList();
  } else {
    renderDailyOverview();
  }
}

function filterSwapsList(swaps) {
  const searchQuery2 = adminState.searchQuery.trim().toLowerCase();
  return swaps.filter(sw => {
    if (adminState.typeFilter !== 'ALL' && sw.request_type !== adminState.typeFilter) return false;
    if (!searchQuery2) return true;
    const hay = `${sw.swap_id} ${sw.requester_name} ${sw.target_name} ${sw.requester_date} ${formatDMY(sw.requester_date)} ${sw.requester_shift_code} ${sw.reason}`.toLowerCase();
    return hay.includes(searchQuery2);
  });
}

function describeRequestType(type) {
  return REQUEST_TYPE_LABELS[type] || REQUEST_TYPE_LABELS.SWAP;
}

function getShiftIconSvg(code) {
  return ICONS.shiftIconSvg(code, 14);
}

function formatRequestShiftSummary(sw) {
  if (sw.request_type === 'PRE_OFF_REQUEST') {
    const endD = sw.requester_end_date || sw.requester_date;
    const dateTxt = endD !== sw.requester_date
      ? `${formatDMY(sw.requester_date)} – ${formatDMY(endD)}`
      : formatDMY(sw.requester_date);
    const code = sw.requester_shift_code || 'OFF';
    return {
      dateTxt,
      chipHtml: `<span class="shift-chip ${esc(code)}">${esc(code)}</span>`
    };
  }
  if (sw.request_type === 'SHIFT_BOOKING') {
    const code = sw.requester_shift_code || 'D';
    return {
      dateTxt: `วันที่ ${formatDMY(sw.requester_date)}`,
      chipHtml: `<span class="shift-chip ${esc(code)}">${getShiftIconSvg(code)}เวร ${esc(code)}</span>`
    };
  }
  if (sw.request_type === 'CROSS_WARD_SHIFT') {
    const code = sw.requester_shift_code || 'D';
    const homeLbl = sw.home_unit_name && sw.home_unit_name !== '-' ? sw.home_unit_name : 'ไม่ระบุสังกัด';
    return {
      dateTxt: `วันที่ ${formatDMY(sw.requester_date)} • จาก ${homeLbl} ➔ ${sw.unit_name || '-'}`,
      chipHtml: `<span class="shift-chip ${esc(code)}">${getShiftIconSvg(code)}ข้ามวอร์ด ${esc(code)}</span>`
    };
  }
  return {
    dateTxt: `${formatDMY(sw.requester_date)} ↔ ${esc(sw.target_name)} (${formatDMY(sw.target_date)})`,
    chipHtml: `<span class="shift-chip ${esc(sw.requester_shift_code)}">${getShiftIconSvg(sw.requester_shift_code)}${esc(sw.requester_shift_code)} ↔ ${getShiftIconSvg(sw.target_shift_code)}${esc(sw.target_shift_code)}</span>`
  };
}

function renderPendingQueue() {
  const dashData = adminState.dashboard;
  if (!dashData) return;
  const allPending = (dashData.swaps || []).filter(sw => sw.status === SWAP_STATUS.PENDING);
  const filtered = filterSwapsList(allPending);

  const safePending = allPending.filter(sw => sw.can_approve);
  const batchBar = document.getElementById('admin-batch-bar');
  if (safePending.length >= 2) {
    batchBar.style.display = 'flex';
    document.getElementById('batch-safe-count').textContent = `${safePending.length} รายการ`;
  } else {
    batchBar.style.display = 'none';
  }

  const box = document.getElementById('admin-pending-list');
  if (filtered.length === 0) {
    box.innerHTML = `<div class="empty-state">${allPending.length === 0 ? 'ไม่มีคำขอค้างพิจารณาในแผนกนี้' : 'ไม่พบรายการรออนุมัติที่ตรงกับตัวกรอง'}</div>`;
    return;
  }

  box.innerHTML = filtered.map(sw => {
    const roleCls = sw.requester_type === 'PN' ? 'pn' : 'rn';
    const summary = formatRequestShiftSummary(sw);
    const fifoInfo = sw.fifo_queue;
    const isWaitlist = fifoInfo && fifoInfo.queue_status === 'WAITLIST';
    const preCheckHtml = sw.can_approve
      ? `<div class="req-quota-check ${isWaitlist ? 'blocked' : 'safe'}">
          <span>${esc(sw.quota_snapshot || 'ผ่านเกณฑ์ความปลอดภัย')}</span>
          <strong>${isWaitlist ? 'คิวสำรอง (Waitlist)' : 'พร้อมอนุมัติ'}</strong>
        </div>`
      : `<div class="req-quota-check blocked">
          <span>${esc(sw.block_reason || 'ไม่สามารถอนุมัติได้ตามเงื่อนไข')}</span>
        </div>`;

    return `
      <article class="req-card ${sw.can_approve ? '' : 'is-blocked'}" data-swap-id="${esc(sw.swap_id)}">
        <div class="req-card-top">
          <div class="req-staff-info">
            <div class="req-staff-line">
              <strong>${esc(sw.requester_name)}</strong>
              <span class="role-tag ${roleCls}">${esc(sw.requester_type)}</span>
            </div>
            <span class="req-type-label">${esc(describeRequestType(sw.request_type))}</span>
          </div>
          <span class="req-status-text PENDING">รอหัวหน้าพยาบาลอนุมัติ</span>
        </div>

        <div class="req-shift-summary">
          <span class="req-date-text">${summary.dateTxt}</span>
          ${summary.chipHtml}
        </div>

        <div class="req-meta-row">
          <div>เหตุผล: ${esc(sw.reason || '-')}</div>
          <div class="u-font-size-12px-6cb2 u-color-hex-64748b-0640">รหัส ${esc(sw.swap_id)} • ยื่นเมื่อ ${esc(formatCreatedTime(sw.created_at))}</div>
        </div>

        ${preCheckHtml}

        <div class="req-card-actions">
          <button type="button" class="ap-btn ap-btn-red" onclick="window.openRejectModal('${esc(sw.swap_id)}')">
            ปฏิเสธ
          </button>
          <button type="button" class="ap-btn ap-btn-green" ${sw.can_approve ? '' : 'disabled'} onclick="window.approveSwapMobile('${esc(sw.swap_id)}')">
            อนุมัติลงตาราง
          </button>
        </div>
      </article>
    `;
  }).join('');
}

function renderHistoryList() {
  const dashData = adminState.dashboard;
  if (!dashData) return;
  let items = dashData.swaps || [];
  if (adminState.historyStatusFilter !== 'ALL') {
    items = items.filter(sw => sw.status === adminState.historyStatusFilter);
  }
  const filtered = filterSwapsList(items);

  const box = document.getElementById('admin-history-list');
  if (filtered.length === 0) {
    box.innerHTML = `<div class="empty-state">ไม่พบประวัติคำขอที่ตรงกับเงื่อนไข</div>`;
    return;
  }

  const statusTextMap = SWAP_STATUS_LABELS;

  box.innerHTML = filtered.map(sw => {
    const roleCls = sw.requester_type === 'PN' ? 'pn' : 'rn';
    const summary = formatRequestShiftSummary(sw);
    return `
      <article class="req-card">
        <div class="req-card-top">
          <div class="req-staff-info">
            <div class="req-staff-line">
              <strong>${esc(sw.requester_name)}</strong>
              <span class="role-tag ${roleCls}">${esc(sw.requester_type)}</span>
            </div>
            <span class="req-type-label">${esc(describeRequestType(sw.request_type))}</span>
          </div>
          <span class="req-status-text ${esc(sw.status)}">${statusTextMap[sw.status] || esc(sw.status)}</span>
        </div>

        <div class="req-shift-summary">
          <span class="req-date-text">${summary.dateTxt}</span>
          ${summary.chipHtml}
        </div>

        <div class="req-meta-row">
          <div>เหตุผล: ${esc(sw.reason || '-')}</div>
          ${sw.reviewed_at ? `<div class="u-font-size-12px-6cb2 u-color-hex-64748b-0640">พิจารณาโดย: ${esc(sw.reviewed_by || '-')} • ${esc(formatCreatedTime(sw.reviewed_at))}${sw.review_note ? ` • หมายเหตุ: ${esc(sw.review_note)}` : ''}</div>` : ''}
        </div>
      </article>
    `;
  }).join('');
}

function renderDailyOverview() {
  const dashData = adminState.dashboard;
  if (!dashData) return;
  const evalData = dashData.evaluationSummary || { criticalCount: 0, warningCount: 0, isSafeToPublish: true };
  document.getElementById('daily-banner-title').textContent = `สถานะตารางเวร ${formatMonthLabel(dashData.month)}`;
  document.getElementById('daily-banner-sub').textContent = evalData.criticalCount === 0
    ? `ผ่านเกณฑ์ความปลอดภัย (0 จุดวิกฤต • แจ้งเตือน ${evalData.warningCount} จุด)`
    : `พบจุดวิกฤต ${evalData.criticalCount} จุด (แนะนำแก้ไขบนตารางรวมก่อนประกาศ)`;

  const box = document.getElementById('admin-daily-list');
  const rows = dashData.dailyOverview || [];
  if (rows.length === 0) {
    box.innerHTML = `<div class="empty-state">ยังไม่มีข้อมูลตารางเวรในเดือนนี้</div>`;
    return;
  }

  const statusText = { OK: 'ครบเกณฑ์', WARN: 'แจ้งเตือน', CRIT: 'ไม่ครบ/เกิน' };
  box.innerHTML = rows.map(r => {
    const holHtml = r.holiday ? `<span class="daily-hol-tag">${esc(r.holiday.holiday_name_th || 'วันหยุดไทย')}</span>` : '';
    const icTxt = (r.incharge_d && r.incharge_n) ? 'IC ครบ' : 'ขาด IC';
    const cwTotal = Number(r.cross_ward_total || 0);
    const cwPillHtml = cwTotal > 0
      ? `<span class="dc-pill is-cross-ward" title="บุคลากรข้ามวอร์ด: เวร D ${Number(r.cross_ward_d || 0)} คน / เวร N ${Number(r.cross_ward_n || 0)} คน">ข้ามวอร์ด +${cwTotal}</span>`
      : '';
    return `
      <div class="daily-row-card">
        <div class="daily-date-col">
          <strong>${esc(formatDMY(r.work_date))}</strong>
          ${holHtml}
        </div>
        <div class="daily-counts-col">
          <span class="dc-pill">D: RN ${r.rn_d}/${r.rn_d_max} • PN ${r.pn_d}/${r.pn_d_max}</span>
          <span class="dc-pill">N: RN ${r.rn_n}/${r.rn_n_max} • PN ${r.pn_n}/${r.pn_n_max}</span>
          ${cwPillHtml}
          <span class="dc-pill">${icTxt}</span>
          <span class="daily-status-badge ${esc(r.status)}">${statusText[r.status] || r.status}</span>
        </div>
      </div>
    `;
  }).join('');
}

// ==================== APPROVE / REJECT / BATCH ACTIONS ====================
window.approveSwapMobile = async function (swapId) {
  try {
    await adminApi(`/api/swaps/${encodeURIComponent(swapId)}/review`, {
      method: 'POST',
      body: JSON.stringify({
        decision: 'APPROVED',
        reviewed_by: adminState.profile?.full_name || 'หัวหน้าพยาบาล (Mobile)'
      })
    });
    showToast(`อนุมัติคำขอ ${swapId} และอัปเดตตารางรวมแล้ว`, 'success');
    await loadAdminDashboard();
  } catch (err) {
    showToast(err.message, 'error');
    await loadAdminDashboard();
  }
};

window.openRejectModal = function (swapId) {
  const swapRec = (adminState.dashboard?.swaps || []).find(s => s.swap_id === swapId);
  if (!swapRec) return;
  adminState.pendingRejectSwapId = swapId;
  const sum = formatRequestShiftSummary(swapRec);
  document.getElementById('reject-target-summary').innerHTML = `
    <strong>${esc(swapRec.requester_name)}</strong> (${esc(swapRec.requester_type)})<br>
    ${esc(describeRequestType(swapRec.request_type))} • ${sum.dateTxt}
  `;
  document.getElementById('reject-note-input').value = '';
  document.getElementById('modal-admin-reject').style.display = 'flex';
};

function closeRejectModal() {
  adminState.pendingRejectSwapId = null;
  document.getElementById('modal-admin-reject').style.display = 'none';
}

async function confirmRejectSubmit() {
  const swapId = adminState.pendingRejectSwapId;
  if (!swapId) return;
  const note = document.getElementById('reject-note-input').value.trim();
  const btn = document.getElementById('btn-confirm-reject');
  btn.disabled = true;
  try {
    await adminApi(`/api/swaps/${encodeURIComponent(swapId)}/review`, {
      method: 'POST',
      body: JSON.stringify({
        decision: 'REJECTED',
        reviewed_by: adminState.profile?.full_name || 'หัวหน้าพยาบาล (Mobile)',
        review_note: note
      })
    });
    closeRejectModal();
    showToast(`ปฏิเสธคำขอ ${swapId} เรียบร้อยแล้ว`, 'info');
    await loadAdminDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

function openAdminConfirmDialog({ title, bodyHtml, confirmLabel = 'ยืนยัน' }) {
  return new Promise((resolve) => {
    const modal = document.getElementById('modal-admin-confirm');
    const titleEl = document.getElementById('admin-confirm-title');
    const bodyEl = document.getElementById('admin-confirm-body');
    const okBtn = document.getElementById('btn-ok-admin-confirm');
    const cancelBtn = document.getElementById('btn-cancel-admin-confirm');
    const closeBtn = document.getElementById('btn-close-admin-confirm');
    if (!modal || !okBtn) {
      resolve(false);
      return;
    }
    if (titleEl) titleEl.textContent = title || 'ยืนยันการดำเนินการ';
    if (bodyEl) bodyEl.innerHTML = bodyHtml || '';
    okBtn.textContent = confirmLabel;

    const cleanup = (ans) => {
      modal.style.display = 'none';
      okBtn.removeEventListener('click', onYes);
      cancelBtn?.removeEventListener('click', onNo);
      closeBtn?.removeEventListener('click', onNo);
      modal.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onEsc);
      resolve(ans);
    };
    const onYes = () => cleanup(true);
    const onNo = () => cleanup(false);
    const onBackdrop = (e) => { if (e.target === modal) cleanup(false); };
    const onEsc = (e) => { if (e.key === 'Escape') cleanup(false); };

    okBtn.addEventListener('click', onYes);
    cancelBtn?.addEventListener('click', onNo);
    closeBtn?.addEventListener('click', onNo);
    modal.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onEsc);
    modal.style.display = 'flex';
  });
}

async function handleBatchApprove() {
  const dashData = adminState.dashboard;
  if (!dashData) return;
  const safeCount = (dashData.swaps || []).filter(s => s.status === SWAP_STATUS.PENDING && s.can_approve).length;
  if (safeCount === 0) return;
  const ok = await openAdminConfirmDialog({
    title: 'ยืนยันอนุมัติคำขอในโควตา (FIFO)',
    bodyHtml: `ยืนยันอนุมัติคำขอที่ผ่านเกณฑ์ในโควตาจำนวน <strong>${safeCount} รายการ</strong> ของแผนก <strong>${esc(dashData.unit.unit_name)}</strong> (${esc(formatMonthLabel(dashData.month))}) ลงตารางเวรจริงตามลำดับคิว FIFO ใช่หรือไม่?`,
    confirmLabel: `ยืนยันอนุมัติ ${safeCount} รายการ`
  });
  if (!ok) return;

  const btn = document.getElementById('btn-batch-approve');
  btn.disabled = true;
  try {
    const res = await adminApi('/api/admin/swaps/approve-batch', {
      method: 'POST',
      body: JSON.stringify({
        unitId: dashData.unit.unit_id,
        month: dashData.month,
        reviewed_by: adminState.profile?.full_name || 'หัวหน้าพยาบาล (Mobile)'
      })
    });
    const skipTxt = res.skippedCount > 0 ? ` (ข้ามรายการที่ติดเงื่อนไข ${res.skippedCount} รายการ)` : '';
    showToast(`อนุมัติสำเร็จ ${res.approvedCount} รายการ${skipTxt}`, 'success');
    await loadAdminDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function handlePublishMonth() {
  const dashData = adminState.dashboard;
  if (!dashData) return;
  const btn = document.getElementById('btn-admin-publish-month');
  btn.disabled = true;
  try {
    const preview = await adminApi('/api/roster/publish/preview', {
      method: 'POST',
      body: JSON.stringify({ unitId: dashData.unit.unit_id, month: dashData.month })
    });
    if (!preview.safety?.isSafeToPublish) {
      showToast(`ไม่สามารถประกาศตารางได้ พบจุดวิกฤต ${preview.safety?.afterCriticalCount || 0} จุด`, 'error');
      return;
    }
    const hasPending = Number(preview.totalPendingCount || 0) > 0;
    const rejectableCnt = (preview.blockedItems || []).filter(i => i.request_type !== 'SWAP').length;
    const pendingHtml = hasPending
      ? `<div class="u-margin-top-8px-8a77 u-font-size-12-5px-6750 u-line-height-1-5-77e2">
           • อนุมัติคำขอค้างในโควตาอัตโนมัติ (FIFO): <strong>${preview.eligibleCount} รายการ</strong><br>
           • ปฏิเสธคำขอเกินโควตา/ขัดตารางพร้อมแจ้งเหตุผล: <strong>${rejectableCnt} รายการ</strong>
         </div>`
      : '<div class="u-margin-top-6px-fe7b u-font-size-12px-6cb2 u-color-hex-15803d-4a12">(ไม่มีคำขอรออนุมัติค้างในเดือนนี้)</div>';
    const ok = await openAdminConfirmDialog({
      title: 'ยืนยันอนุมัติประกาศตารางเวร',
      bodyHtml: `ยืนยันอนุมัติและประกาศใช้ตารางเวร <strong>${esc(formatMonthLabel(dashData.month))}</strong> ของ <strong>${esc(dashData.unit.unit_name)}</strong> อย่างเป็นทางการ?${pendingHtml}`,
      confirmLabel: hasPending && preview.eligibleCount > 0
        ? `ยืนยันอนุมัติ ${preview.eligibleCount} คำขอ & ประกาศ`
        : 'ยืนยันประกาศตารางเวร'
    });
    if (!ok) {
      return;
    }

    const res = await adminApi('/api/roster/publish', {
      method: 'POST',
      body: JSON.stringify({
        unitId: dashData.unit.unit_id,
        month: dashData.month,
        autoApprovePending: hasPending,
        unapprovedAction: hasPending ? 'REJECT_WITH_REASON' : 'KEEP_PENDING',
        rejectReason: preview.defaultRejectReason || window.SmartNurseUI?.getRuntimePolicy?.()?.systemNotes?.publishAutoRejectReason || '',
        rejectIncludeSwaps: false
      })
    });
    const sync = res.publishSyncSummary;
    const syncTxt = sync ? ` • อนุมัติคำขอ ${sync.approvedCount} รายการ` : '';
    showToast(`ประกาศใช้ตารางเวรสำเร็จ (${res.updatedCount} รายการ${syncTxt})`, 'success');
    await loadAdminDashboard();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

// ==================== EVENT BINDINGS ====================
function bindAdminEvents() {
  document.getElementById('admin-login-unit').addEventListener('change', renderHeadNurseOptions);
  document.getElementById('admin-login-staff').addEventListener('change', refreshAdminPinHint);
  document.getElementById('btn-fill-admin-pin').addEventListener('click', () => {
    const staffSel = document.getElementById('admin-login-staff');
    const opt = staffSel.options[staffSel.selectedIndex];
    const hintPin = opt?.getAttribute('data-pin') || '';
    if (hintPin) document.getElementById('admin-login-pin').value = hintPin;
  });
  document.getElementById('form-admin-login').addEventListener('submit', handleLoginSubmit);

  document.getElementById('btn-admin-logout').addEventListener('click', async () => {
    await AuthSession.logout(adminState.authToken);
    adminState.profile = null;
    adminState.authToken = '';
    window.location.replace('/mobile');
  });

  document.getElementById('admin-unit-select').addEventListener('change', (e) => {
    adminState.unitId = e.target.value;
    loadAdminDashboard();
  });
  document.getElementById('admin-mobile-unit-select')?.addEventListener('change', (e) => {
    adminState.unitId = e.target.value;
    loadAdminDashboard();
  });

  document.getElementById('admin-prev-month')?.addEventListener('click', () => {
    adminState.currentMonth = shiftMonth(adminState.currentMonth, -1);
    loadAdminDashboard();
  });
  document.getElementById('admin-next-month')?.addEventListener('click', () => {
    adminState.currentMonth = shiftMonth(adminState.currentMonth, 1);
    loadAdminDashboard();
  });
  document.getElementById('admin-mobile-prev-month')?.addEventListener('click', () => {
    adminState.currentMonth = shiftMonth(adminState.currentMonth, -1);
    loadAdminDashboard();
  });
  document.getElementById('admin-mobile-next-month')?.addEventListener('click', () => {
    adminState.currentMonth = shiftMonth(adminState.currentMonth, 1);
    loadAdminDashboard();
  });
  document.getElementById('admin-mobile-fab-refresh')?.addEventListener('click', () => {
    switchAdminTab('pending');
    loadAdminDashboard().then(() => showToast('อัปเดตคิวรออนุมัติล่าสุดแล้ว', 'success'));
  });
  document.getElementById('admin-input-month')?.addEventListener('change', (e) => {
    const chosen = String(e.target.value || '').trim();
    if (!chosen) return;
    adminState.currentMonth = chosen;
    loadAdminDashboard();
  });

  document.querySelectorAll('[data-admin-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchAdminTab(btn.getAttribute('data-admin-tab')));
  });

  document.querySelectorAll('#admin-type-filters [data-type-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      adminState.typeFilter = btn.getAttribute('data-type-filter');
      document.querySelectorAll('#admin-type-filters [data-type-filter]').forEach(b => b.classList.toggle('active', b === btn));
      renderActivePanel();
    });
  });

  document.querySelectorAll('#admin-history-status-filters [data-status-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      adminState.historyStatusFilter = btn.getAttribute('data-status-filter');
      document.querySelectorAll('#admin-history-status-filters [data-status-filter]').forEach(b => b.classList.toggle('active', b === btn));
      renderHistoryList();
    });
  });

  document.getElementById('admin-search-input').addEventListener('input', (e) => {
    adminState.searchQuery = e.target.value || '';
    renderActivePanel();
  });

  document.getElementById('btn-batch-approve').addEventListener('click', handleBatchApprove);
  document.getElementById('btn-admin-publish-month').addEventListener('click', handlePublishMonth);

  document.getElementById('btn-close-reject-modal').addEventListener('click', closeRejectModal);
  document.getElementById('btn-cancel-reject').addEventListener('click', closeRejectModal);
  document.getElementById('modal-admin-reject').addEventListener('click', (e) => {
    if (e.target.id === 'modal-admin-reject') closeRejectModal();
  });
  document.getElementById('btn-confirm-reject').addEventListener('click', confirmRejectSubmit);

  document.querySelectorAll('#reject-preset-list .preset-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById('reject-note-input').value = btn.getAttribute('data-reason') || '';
    });
  });
}

document.addEventListener('DOMContentLoaded', initAdminPortal);
