/**
 * Frontend Controller — Mobile Admin Approval Portal (/admin)
 * สำหรับหัวหน้าหอผู้ป่วย / ผู้ดูแลระบบ พิจารณาอนุมัติหรือปฏิเสธคำขอจองเวร ขอหยุด และแลกเวรทางมือถือ
 */

const ADMIN_SESSION_KEY = 'smart_nurse_roster_admin_session_v1';

const adminState = {
  directory: null,
  profile: null,
  authToken: '',
  unitId: 'WARD-MED',
  currentMonth: '',
  dashboard: null,
  activeTab: 'pending', // pending | history | daily
  typeFilter: 'ALL',
  historyStatusFilter: 'ALL',
  searchQuery: '',
  pendingRejectSwapId: null
};

const THAI_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDMY(iso) {
  if (!iso || typeof iso !== 'string') return '-';
  const clean = iso.slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${Number(m[1]) + 543}`;
}

function formatMonthLabel(monthStr) {
  if (!monthStr) return '-';
  const [y, m] = monthStr.split('-').map(Number);
  return `${THAI_MONTHS_SHORT[(m || 1) - 1]} ${y + 543}`;
}

function formatCreatedTime(iso) {
  if (!iso) return '-';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const d = dt.toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const t = dt.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${d} ${t} น.`;
}

function shiftMonth(monthStr, delta) {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m - 1) + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function showToast(message, type = 'info') {
  const box = document.getElementById('ap-toast-container');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `ap-toast ${type}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3600);
}

async function adminApi(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (adminState.authToken && !headers.Authorization) {
    headers.Authorization = `Bearer ${adminState.authToken}`;
  }
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    if (res.status === 401 && !url.includes('/login')) {
      localStorage.removeItem(ADMIN_SESSION_KEY);
      adminState.profile = null;
      adminState.authToken = '';
      document.getElementById('admin-app').style.display = 'none';
      document.getElementById('admin-login-screen').style.display = 'flex';
    }
    const err = new Error(data.message || `เกิดข้อผิดพลาด (${res.status})`);
    err.code = data.code || '';
    throw err;
  }
  return data;
}

// ==================== INITIALIZATION & LOGIN ====================
async function initAdminPortal() {
  try {
    const dir = await adminApi('/api/admin/directory');
    adminState.directory = dir;
    adminState.currentMonth = dir.currentMonth;
    const hospEl = document.getElementById('admin-login-hospital');
    if (hospEl) hospEl.textContent = dir.hospitalName;

    populateLoginSelectors();
    bindAdminEvents();

    const savedRaw = localStorage.getItem(ADMIN_SESSION_KEY);
    if (savedRaw) {
      try {
        const saved = JSON.parse(savedRaw);
        if (saved && saved.profile && saved.token) {
          adminState.profile = saved.profile;
          adminState.authToken = saved.token;
          adminState.unitId = saved.unitId || saved.profile.primary_unit_id || dir.units[0]?.unit_id || '';
          enterWorkspace();
          return;
        }
      } catch (e) {
        localStorage.removeItem(ADMIN_SESSION_KEY);
      }
    }
  } catch (err) {
    showToast(err.message || 'ไม่สามารถเชื่อมต่อระบบได้', 'error');
  }
}

function populateLoginSelectors() {
  const dir = adminState.directory;
  if (!dir) return;
  const unitSel = document.getElementById('admin-login-unit');
  if (!dir.units || dir.units.length === 0) {
    unitSel.innerHTML = `<option value="">ยังไม่มีหอผู้ป่วยในระบบ (เข้าสู่ระบบกลาง)</option>`;
  } else {
    unitSel.innerHTML = dir.units.map(u => {
      const badge = u.pending_count > 0 ? ` (รออนุมัติ ${u.pending_count})` : '';
      return `<option value="${esc(u.unit_id)}">${esc(u.unit_name)}${badge}</option>`;
    }).join('');
  }

  renderHeadNurseOptions();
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
    opts.push(`<option value="${esc(h.staff_id)}" data-pin="${esc(h.pin_demo_hint)}">${esc(h.full_name)} (หัวหน้าประจำแผนก)</option>`);
  }
  opts.push(`<option value="ADMIN_MASTER" data-pin="${esc(dir.masterPinDemoHint || '1234')}">หัวหน้าพยาบาล / ผู้ดูแลระบบกลาง (PIN กลาง)</option>`);
  for (const h of otherHeads) {
    opts.push(`<option value="${esc(h.staff_id)}" data-pin="${esc(h.pin_demo_hint)}">${esc(h.full_name)} (${esc(h.primary_unit_id)})</option>`);
  }
  staffSel.innerHTML = opts.join('');
  updateLoginPinHint();
}

function updateLoginPinHint() {
  const staffSel = document.getElementById('admin-login-staff');
  const opt = staffSel.options[staffSel.selectedIndex];
  const hintPin = opt?.getAttribute('data-pin') || '1234';
  const hintEl = document.getElementById('admin-pin-hint');
  if (hintEl) {
    hintEl.textContent = `PIN สำหรับทดสอบ: ${hintPin}`;
  }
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
    adminState.dashboard = data;
    renderHeaderAndKpis();
    renderActivePanel();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderHeaderAndKpis() {
  const d = adminState.dashboard;
  if (!d) return;

  document.getElementById('admin-unit-subtitle').textContent = d.unit ? d.unit.unit_name : 'ยังไม่มีหอผู้ป่วยในระบบ';
  document.getElementById('admin-month-label').textContent = formatMonthLabel(d.month);

  const unitSel = document.getElementById('admin-unit-select');
  if (!d.units || d.units.length === 0) {
    unitSel.innerHTML = `<option value="">ยังไม่มีหอผู้ป่วย (กรุณาเพิ่มที่หน้าหลัก)</option>`;
  } else {
    unitSel.innerHTML = d.units.map(u => {
      const pendTxt = u.pending_count > 0 ? ` (รอ ${u.pending_count})` : '';
      return `<option value="${esc(u.unit_id)}" ${u.unit_id === d.unit?.unit_id ? 'selected' : ''}>${esc(u.unit_name)}${pendTxt}</option>`;
    }).join('');
  }

  const c = d.counts || {};
  document.getElementById('kpi-pending-val').textContent = String(c.pending || 0);
  document.getElementById('kpi-approved-val').textContent = String(c.approved || 0);
  document.getElementById('kpi-closed-val').textContent = String((c.rejected || 0) + (c.cancelled || 0));

  const crit = d.evaluationSummary?.criticalCount || 0;
  const safetyValEl = document.getElementById('kpi-safety-val');
  safetyValEl.textContent = crit === 0 ? 'ผ่าน' : `${crit} จุด`;
  safetyValEl.style.color = crit === 0 ? '#166534' : '#dc2626';

  for (const id of ['admin-badge-desktop', 'admin-nav-badge-pending']) {
    const badge = document.getElementById(id);
    if (!badge) continue;
    badge.style.display = (c.pending || 0) > 0 ? 'inline-flex' : 'none';
    badge.textContent = String(c.pending || 0);
  }
}

function switchAdminTab(tab) {
  adminState.activeTab = tab;
  document.querySelectorAll('[data-admin-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-admin-tab') === tab);
  });
  document.querySelectorAll('.admin-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === `admin-panel-${tab}`);
  });
  document.getElementById('admin-filter-section').style.display = tab === 'daily' ? 'none' : 'flex';
  renderActivePanel();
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
  const q = adminState.searchQuery.trim().toLowerCase();
  return swaps.filter(sw => {
    if (adminState.typeFilter !== 'ALL' && sw.request_type !== adminState.typeFilter) return false;
    if (!q) return true;
    const hay = `${sw.swap_id} ${sw.requester_name} ${sw.target_name} ${sw.requester_date} ${formatDMY(sw.requester_date)} ${sw.requester_shift_code} ${sw.reason}`.toLowerCase();
    return hay.includes(q);
  });
}

function describeRequestType(type) {
  if (type === 'SHIFT_BOOKING') return 'ขอจองเวรล่วงหน้า';
  if (type === 'PRE_OFF_REQUEST') return 'ขอหยุด / ลาล่วงหน้า';
  return 'ขอแลกเวร';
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
      chipHtml: `<span class="shift-chip ${esc(code)}">เวร ${esc(code)}</span>`
    };
  }
  return {
    dateTxt: `${formatDMY(sw.requester_date)} ↔ ${esc(sw.target_name)} (${formatDMY(sw.target_date)})`,
    chipHtml: `<span class="shift-chip ${esc(sw.requester_shift_code)}">${esc(sw.requester_shift_code)} ↔ ${esc(sw.target_shift_code)}</span>`
  };
}

function renderPendingQueue() {
  const d = adminState.dashboard;
  if (!d) return;
  const allPending = (d.swaps || []).filter(sw => sw.status === 'PENDING');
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
    const preCheckHtml = sw.can_approve
      ? `<div class="req-quota-check safe">
          <span>${esc(sw.quota_snapshot || 'ผ่านเกณฑ์ความปลอดภัย')}</span>
          <strong>พร้อมอนุมัติ</strong>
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
          <div style="font-size:12px; color:#64748b;">รหัส ${esc(sw.swap_id)} • ยื่นเมื่อ ${esc(formatCreatedTime(sw.created_at))}</div>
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
  const d = adminState.dashboard;
  if (!d) return;
  let items = d.swaps || [];
  if (adminState.historyStatusFilter !== 'ALL') {
    items = items.filter(sw => sw.status === adminState.historyStatusFilter);
  }
  const filtered = filterSwapsList(items);

  const box = document.getElementById('admin-history-list');
  if (filtered.length === 0) {
    box.innerHTML = `<div class="empty-state">ไม่พบประวัติคำขอที่ตรงกับเงื่อนไข</div>`;
    return;
  }

  const statusTextMap = {
    PENDING: 'รอหัวหน้าพยาบาลอนุมัติ',
    APPROVED: '✅ อนุมัติแล้ว',
    REJECTED: 'ปฏิเสธแล้ว',
    CANCELLED: 'ผู้ยื่นยกเลิก'
  };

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
          ${sw.reviewed_at ? `<div style="font-size:12px; color:#64748b;">พิจารณาโดย: ${esc(sw.reviewed_by || '-')} • ${esc(formatCreatedTime(sw.reviewed_at))}${sw.review_note ? ` • หมายเหตุ: ${esc(sw.review_note)}` : ''}</div>` : ''}
        </div>
      </article>
    `;
  }).join('');
}

function renderDailyOverview() {
  const d = adminState.dashboard;
  if (!d) return;
  const ev = d.evaluationSummary || { criticalCount: 0, warningCount: 0, isSafeToPublish: true };
  document.getElementById('daily-banner-title').textContent = `สถานะตารางเวร ${formatMonthLabel(d.month)}`;
  document.getElementById('daily-banner-sub').textContent = ev.criticalCount === 0
    ? `ผ่านเกณฑ์ความปลอดภัย (0 จุดวิกฤต • แจ้งเตือน ${ev.warningCount} จุด)`
    : `พบจุดวิกฤต ${ev.criticalCount} จุด (แนะนำแก้ไขบนตารางรวมก่อนประกาศ)`;

  const box = document.getElementById('admin-daily-list');
  const rows = d.dailyOverview || [];
  if (rows.length === 0) {
    box.innerHTML = `<div class="empty-state">ยังไม่มีข้อมูลตารางเวรในเดือนนี้</div>`;
    return;
  }

  const statusText = { OK: 'ครบเกณฑ์', WARN: 'แจ้งเตือน', CRIT: 'ไม่ครบ/เกิน' };
  box.innerHTML = rows.map(r => {
    const holHtml = r.holiday ? `<span class="daily-hol-tag">${esc(r.holiday.holiday_name_th || 'วันหยุดไทย')}</span>` : '';
    const icTxt = (r.incharge_d && r.incharge_n) ? 'IC ครบ' : 'ขาด IC';
    return `
      <div class="daily-row-card">
        <div class="daily-date-col">
          <strong>${esc(formatDMY(r.work_date))}</strong>
          ${holHtml}
        </div>
        <div class="daily-counts-col">
          <span class="dc-pill">D: RN ${r.rn_d}/${r.rn_d_max} • PN ${r.pn_d}/${r.pn_d_max}</span>
          <span class="dc-pill">N: RN ${r.rn_n}/${r.rn_n_max} • PN ${r.pn_n}/${r.pn_n_max}</span>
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
  const sw = (adminState.dashboard?.swaps || []).find(s => s.swap_id === swapId);
  if (!sw) return;
  adminState.pendingRejectSwapId = swapId;
  const sum = formatRequestShiftSummary(sw);
  document.getElementById('reject-target-summary').innerHTML = `
    <strong>${esc(sw.requester_name)}</strong> (${esc(sw.requester_type)})<br>
    ${esc(describeRequestType(sw.request_type))} • ${sum.dateTxt}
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

async function handleBatchApprove() {
  const d = adminState.dashboard;
  if (!d) return;
  const safeCount = (d.swaps || []).filter(s => s.status === 'PENDING' && s.can_approve).length;
  if (safeCount === 0) return;
  if (!window.confirm(`ยืนยันอนุมัติคำขอที่ผ่านเกณฑ์ทั้งหมด ${safeCount} รายการในแผนก ${d.unit.unit_name} ใช่หรือไม่?`)) return;

  const btn = document.getElementById('btn-batch-approve');
  btn.disabled = true;
  try {
    const res = await adminApi('/api/admin/swaps/approve-batch', {
      method: 'POST',
      body: JSON.stringify({
        unitId: d.unit.unit_id,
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
  const d = adminState.dashboard;
  if (!d) return;
  if (!window.confirm(`ยืนยันอนุมัติและประกาศใช้ตารางเวร ${formatMonthLabel(d.month)} ของ ${d.unit.unit_name}?`)) return;
  const btn = document.getElementById('btn-admin-publish-month');
  btn.disabled = true;
  try {
    const res = await adminApi('/api/roster/publish', {
      method: 'POST',
      body: JSON.stringify({ unitId: d.unit.unit_id, month: d.month })
    });
    showToast(`ประกาศใช้ตารางเวรสำเร็จ (${res.updatedCount} รายการ)`, 'success');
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
  document.getElementById('admin-login-staff').addEventListener('change', updateLoginPinHint);
  document.getElementById('btn-fill-admin-pin').addEventListener('click', () => {
    const staffSel = document.getElementById('admin-login-staff');
    const opt = staffSel.options[staffSel.selectedIndex];
    document.getElementById('admin-login-pin').value = opt?.getAttribute('data-pin') || '1234';
  });
  document.getElementById('form-admin-login').addEventListener('submit', handleLoginSubmit);

  document.getElementById('btn-admin-logout').addEventListener('click', async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(adminState.authToken ? { Authorization: `Bearer ${adminState.authToken}` } : {}) },
        body: JSON.stringify({ token: adminState.authToken })
      });
    } catch (e) {}
    localStorage.removeItem(ADMIN_SESSION_KEY);
    adminState.profile = null;
    adminState.authToken = '';
    document.getElementById('admin-app').style.display = 'none';
    document.getElementById('admin-login-screen').style.display = 'flex';
    document.getElementById('admin-login-pin').value = '';
  });

  document.getElementById('admin-btn-refresh').addEventListener('click', loadAdminDashboard);
  document.getElementById('admin-unit-select').addEventListener('change', (e) => {
    adminState.unitId = e.target.value;
    loadAdminDashboard();
  });

  document.getElementById('admin-prev-month').addEventListener('click', () => {
    adminState.currentMonth = shiftMonth(adminState.currentMonth, -1);
    loadAdminDashboard();
  });
  document.getElementById('admin-next-month').addEventListener('click', () => {
    adminState.currentMonth = shiftMonth(adminState.currentMonth, 1);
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
