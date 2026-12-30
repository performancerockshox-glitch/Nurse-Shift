/**
 * Tab 3: Shift Booking, Pre-Off Leave & Peer Swap Queue UI Module
 *  - Auto-Approve Policy Card (#aa-*)
 *  - Swap / Booking / Pre-Off Request Modal & Inline Quota Previews
 *  - Swap Queue List, Review & Reject Modal
 * แยกออกมาจาก app.js ตามรูปแบบ Modular Strangler Refactor (100% Zero Regression)
 */
(function () {
  const {
    SWAP_STATUS,
    REQUEST_TYPES,
    DAY_ICON_SVG,
    NIGHT_ICON_SVG,
    VAC_V_ICON_SVG,
    ICONS,
    SWAP_STATUS_LABELS,
    REQUEST_TYPE_LABELS,
    isAutoApproveRecord,
    esc,
    formatDMY,
    formatMonthMMYYYY
  } = window.SmartNurseUI;

  let deps = null;
  let eventsBound = false;
  let swapCurrentPage = 1;
  let swapPageSize = 10;
  let aaResizeObserver = null;

  function syncSwapStickyHeaderOffset() {
    const tabSwaps = document.getElementById('tab-swaps');
    if (!tabSwaps) return;
    tabSwaps.style.setProperty('--swap-head-sticky-top', '0px');
    const queueHead = document.querySelector('.swap-queue-card > .card-header');
    const headH = queueHead ? Math.round(queueHead.getBoundingClientRect().height) : 0;
    if (headH > 0) {
      tabSwaps.style.setProperty('--swap-thead-sticky-top', `${headH}px`);
    }
  }

  function getState() {
    return deps ? deps.getState() : {};
  }

  function init(injectedDeps) {
    deps = injectedDeps;
  }

  function populateSwapFormSelects() {
    if (!deps) return;
    const state = getState();
    const rosterData = state.rosterData;
    if (!rosterData) return;
    const reqSel = document.getElementById('swap-requester-id');
    if (!reqSel) return;

    const unitNameMap = {};
    for (const unit of (state.units || [])) unitNameMap[unit.unit_id] = unit.unit_name;
    const poolList = (rosterData.allPoolStaff && rosterData.allPoolStaff.length > 0)
      ? rosterData.allPoolStaff
      : (rosterData.staff || []);

    const prevVal = reqSel.value;
    if (poolList.length === 0) {
      reqSel.innerHTML = `<option value="">-- ยังไม่มีรายชื่อพยาบาลในระบบ --</option>`;
    } else {
      reqSel.innerHTML = poolList.map(staff => {
        const uid = staff.assigned_units?.[0] || staff.primary_unit_id || '';
        const uLbl = uid ? ` • ${unitNameMap[uid] || uid}` : ' • ยังไม่สังกัดแผนก';
        return `<option value="${esc(staff.staff_id)}">[${esc(staff.staff_type)}] ${esc(staff.full_name)} (${esc(staff.clinical_ladder)}${esc(uLbl)})</option>`;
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
    if (!deps) return;
    const state = getState();
    const bar = document.getElementById('swap-date-shift-quota-bar');
    const rosterData = state.rosterData;
    if (!bar || !rosterData) return;
    const selDate = document.getElementById('swap-requester-date')?.value;
    if (!selDate) {
      bar.innerHTML = '';
      return;
    }

    const poolList = (rosterData.allPoolStaff && rosterData.allPoolStaff.length > 0)
      ? rosterData.allPoolStaff
      : (rosterData.staff || []);
    const reqId = document.getElementById('swap-requester-id')?.value;
    const requester = poolList.find(s => s.staff_id === reqId);
    const role = requester?.staff_type || 'RN';
    const reqUnitId = requester?.assigned_units?.[0] || requester?.primary_unit_id || '';
    const reqUnit = (state.units || []).find(u => u.unit_id === reqUnitId) || rosterData.unit;
    if (!reqUnit) {
      bar.innerHTML = '';
      return;
    }

    const heatmap = (reqUnit.unit_id === rosterData.unit?.unit_id) ? rosterData.evaluation?.dailyHeatmap?.[selDate] : null;
    if (!heatmap) {
      const dLbl = role === 'RN' ? deps.fmtRange(reqUnit.min_rn_day, reqUnit.max_rn_day) : deps.fmtRange(reqUnit.min_pn_day, reqUnit.max_pn_day);
      const nLbl = role === 'RN' ? deps.fmtRange(reqUnit.min_rn_night, reqUnit.max_rn_night) : deps.fmtRange(reqUnit.min_pn_night, reqUnit.max_pn_night);
      bar.innerHTML = `<div class="u-color-hex-475569-0c43">เกณฑ์แผนก <strong>${esc(reqUnit.unit_name)}</strong> (${esc(role)}): ${DAY_ICON_SVG}${esc(role)} Day <strong>${dLbl}</strong> คน • ${NIGHT_ICON_SVG}${esc(role)} Night <strong>${nLbl}</strong> คน</div>`;
      return;
    }

    const dCur = role === 'RN' ? heatmap.D.regularRn : heatmap.D.regularPn;
    const dMax = role === 'RN' ? heatmap.D.maxRn : heatmap.D.maxPn;
    const dLbl = role === 'RN' ? heatmap.D.rnLabel : heatmap.D.pnLabel;
    const nCur = role === 'RN' ? heatmap.N.regularRn : heatmap.N.regularPn;
    const nMax = role === 'RN' ? heatmap.N.maxRn : heatmap.N.maxPn;
    const nLbl = role === 'RN' ? heatmap.N.rnLabel : heatmap.N.pnLabel;

    const offCur = role === 'RN' ? heatmap.OFF.rn : heatmap.OFF.pn;
    const offMax = role === 'RN' ? heatmap.OFF.maxRnOffToday : heatmap.OFF.maxPnOffToday;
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
    if (!deps) return;
    const state = getState();
    const bar = document.getElementById('swap-requester-quota-bar');
    const rosterData = state.rosterData;
    if (!bar || !rosterData) return;
    const reqId = document.getElementById('swap-requester-id')?.value;
    const statsSrc = (rosterData.allPoolStats && rosterData.allPoolStats.length > 0)
      ? rosterData.allPoolStats
      : (rosterData.evaluation?.staffStats || []);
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
      <div class="u-align-items-center-7c61 u-gap-4px-d767" style="display:flex;">
        <span class="u-font-size-11-5px-1ca9 u-color-hex-475569-0c43">ปรับโควตา:</span>
        <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustStaffOffQuota('${esc(stat.staff_id)}', -1)">-</button>
        <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustStaffOffQuota('${esc(stat.staff_id)}', 1)">+</button>
      </div>
    `;
  }

  function updateOffRangeHint() {
    const state = getState();
    const hint = document.getElementById('swap-off-range-hint');
    if (!hint) return;
    const startVal = document.getElementById('swap-requester-date')?.value;
    const endVal = document.getElementById('swap-requester-end-date')?.value || startVal;
    if (!startVal || !endVal) {
      hint.textContent = '';
      return;
    }
    const daysDiff = Math.round((new Date(`${endVal}T00:00:00Z`) - new Date(`${startVal}T00:00:00Z`)) / (window.SmartNurseUI?.MS_PER_DAY || 86400000)) + 1;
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
    const reqTypeEl = document.getElementById('swap-req-type');
    if (!reqTypeEl) return;
    const reqType = reqTypeEl.value;
    const leaveEl = document.getElementById('swap-leave-fields');
    const endWrapEl = document.getElementById('swap-end-date-wrap');
    const bookEl = document.getElementById('swap-booking-fields');
    const peerEl = document.getElementById('swap-peer-fields');
    const startLblEl = document.getElementById('lbl-swap-start-date');
    if (leaveEl) leaveEl.style.display = reqType === 'PRE_OFF_REQUEST' ? 'block' : 'none';
    if (endWrapEl) endWrapEl.style.display = reqType === 'PRE_OFF_REQUEST' ? 'flex' : 'none';
    if (bookEl) bookEl.style.display = reqType === 'SHIFT_BOOKING' ? 'block' : 'none';
    if (peerEl) peerEl.style.display = reqType === 'SWAP' ? 'block' : 'none';
    if (startLblEl) {
      startLblEl.innerHTML = reqType === 'PRE_OFF_REQUEST'
        ? 'ตั้งแต่วันที่ขอหยุด <span class="req-star">*</span>'
        : (reqType === 'SHIFT_BOOKING'
          ? 'วันที่ต้องการจองเวร <span class="req-star">*</span>'
          : 'วันที่เวรของผู้ยื่น <span class="req-star">*</span>');
    }
  }

  function syncSwapTargetPeers() {
    const state = getState();
    const rosterData = state.rosterData;
    if (!rosterData) return;
    const poolList = (rosterData.allPoolStaff && rosterData.allPoolStaff.length > 0)
      ? rosterData.allPoolStaff
      : (rosterData.staff || []);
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
      ? peers.map(peer => `<option value="${esc(peer.staff_id)}">[${esc(peer.staff_type)}] ${esc(peer.full_name)} (${esc(peer.clinical_ladder)})</option>`).join('')
      : `<option value="">-- ไม่มีเพื่อนร่วมสายวิชาชีพในแผนกเดียวกัน --</option>`;
  }

  async function loadSwapsList() {
    if (!deps) return;
    const state = getState();
    const res = await deps.api('/api/swaps');
    state.swapsList = res.data || [];

    const pendingCount = state.swapsList.filter(item => item.status === SWAP_STATUS.PENDING).length;
    const badge = document.getElementById('pending-swap-badge');
    if (badge) {
      badge.style.display = pendingCount > 0 ? 'inline-flex' : 'none';
      badge.textContent = String(pendingCount);
    }

    renderSwapsListView();
  }

  function renderAutoApprovePolicyCard() {
    const state = getState();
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

    const canManageAutoApprove = Boolean(window.SmartNurseUI?.isManagerRole?.(state.currentUser));
    const aaSaveRow = document.getElementById('aa-sec-save-row');
    if (aaSaveRow) aaSaveRow.style.display = canManageAutoApprove ? '' : 'none';
  }

  async function saveAutoApprovePolicyFromUi(options) {
    if (!deps) return null;
    const silent = Boolean(options && typeof options === 'object' && options.silent === true);
    const state = getState();
    const saveBtn = document.getElementById('btn-save-auto-approve-policy');
    if (saveBtn && !silent) saveBtn.disabled = true;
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
      const res = await deps.api('/api/settings/auto-approve', {
        method: 'PUT',
        body: JSON.stringify({ policy: payload })
      });
      state.autoApprovePolicy = res.policy;
      renderAutoApprovePolicyCard();
      if (!silent) {
        deps.showToast(
          res.policy.enabled
            ? `เปิดระบบอนุมัติอัตโนมัติเมื่อมีโควตาเหลือเรียบร้อยแล้ว (กรอบกันเหมาเวร N: ±${res.policy.max_dn_spread_for_auto} เวร)`
            : 'ปิดระบบอนุมัติอัตโนมัติแล้ว (คำขอใหม่จะเข้าคิวรอหัวหน้าอนุมัติ)',
          'success'
        );
        deps.loadAuditLogs?.();
      }
      return res.policy;
    } catch (err) {
      renderAutoApprovePolicyCard();
      if (silent) throw err;
      deps.showToast(`⛔ ${err.message}`, 'error');
      return null;
    } finally {
      if (saveBtn && !silent) saveBtn.disabled = false;
    }
  }

  function buildSwapPaginationItems(currentPage, totalPages) {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, idx) => idx + 1);
    }
    const items = [1];
    const start = Math.max(2, currentPage - 1);
    const end = Math.min(totalPages - 1, currentPage + 1);
    if (start > 2) items.push('...');
    for (let itemRec = start; itemRec <= end; itemRec++) items.push(itemRec);
    if (end < totalPages - 1) items.push('...');
    items.push(totalPages);
    return items;
  }

  function renderSwapsListView() {
    syncSwapStickyHeaderOffset();
    const state = getState();
    const container = document.getElementById('swap-requests-list');
    if (!container) return;
    const filterUnitId = document.getElementById('swap-filter-unit')?.value || '';
    const list = filterUnitId
      ? (state.swapsList || []).filter(sw => sw.unit_id === filterUnitId)
      : (state.swapsList || []);

    if (list.length === 0) {
      container.innerHTML = `<div class="swap-empty-state">ยังไม่มีรายการจองเวร ขอหยุด หรือขอแลกเวร</div>`;
      return;
    }

    const totalItems = list.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / swapPageSize));
    if (swapCurrentPage > totalPages) swapCurrentPage = totalPages;
    if (swapCurrentPage < 1) swapCurrentPage = 1;

    const startIdx = (swapCurrentPage - 1) * swapPageSize;
    const endIdx = Math.min(startIdx + swapPageSize, totalItems);
    const pageRows = list.slice(startIdx, endIdx);
    const getShiftIcon = (code) => ICONS.shiftIconSvg(code, 14);

    const rowsHtml = pageRows.map((swapItem, idx) => {
      const rowNo = startIdx + idx + 1;
      const isAutoApproved = isAutoApproveRecord(swapItem);
      const statusBadge = swapItem.status === SWAP_STATUS.PENDING
        ? `<span class="kpi-pill warn swap-status-pill">${esc(SWAP_STATUS_LABELS.PENDING)}</span>`
        : (swapItem.status === SWAP_STATUS.APPROVED
          ? (isAutoApproved
            ? `<span class="kpi-pill ok swap-status-pill u-background-hex-ecfdf5-6104 u-color-hex-0f766e-96ca u-border-color-hex-99f6e4-ed73">${esc(SWAP_STATUS_LABELS.APPROVED_AUTO)}</span>`
            : `<span class="kpi-pill ok swap-status-pill">${esc(SWAP_STATUS_LABELS.APPROVED)}</span>`)
          : (swapItem.status === SWAP_STATUS.CANCELLED
            ? `<span class="kpi-pill swap-status-pill is-cancelled">${esc(SWAP_STATUS_LABELS.CANCELLED)}</span>`
            : `<span class="kpi-pill crit swap-status-pill">${esc(SWAP_STATUS_LABELS.REJECTED)}</span>`));

      let typeCellHtml = '';
      let detailHtml = '';
      if (swapItem.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
        const endD = swapItem.requester_end_date || swapItem.requester_date;
        const rangeTxt = endD !== swapItem.requester_date
          ? `${formatDMY(swapItem.requester_date)} – ${formatDMY(endD)}`
          : formatDMY(swapItem.requester_date);
        typeCellHtml = `<span class="swap-type-chip is-off">${VAC_V_ICON_SVG}<span>${esc(REQUEST_TYPE_LABELS.PRE_OFF_REQUEST)}</span></span>`;
        detailHtml = `
          <div class="swap-detail-main">
            <strong>${esc(swapItem.requester_name)}</strong> <span class="swap-role-tag">(${esc(swapItem.requester_type)})</span>
            ขอ <strong>${esc(swapItem.requester_shift_code)}</strong> วันที่ <strong>${esc(rangeTxt)}</strong>
          </div>`;
      } else if (swapItem.request_type === REQUEST_TYPES.SHIFT_BOOKING) {
        typeCellHtml = `<span class="swap-type-chip is-booking">${ICONS.bookingImg(14)}<span>${esc(REQUEST_TYPE_LABELS.SHIFT_BOOKING)}</span></span>`;
        detailHtml = `
          <div class="swap-detail-main">
            <strong>${esc(swapItem.requester_name)}</strong> <span class="swap-role-tag">(${esc(swapItem.requester_type)})</span>
            จองเวร <strong>${getShiftIcon(swapItem.requester_shift_code)}${esc(swapItem.requester_shift_code)}</strong> วันที่ <strong>${esc(formatDMY(swapItem.requester_date))}</strong>
          </div>`;
      } else if (swapItem.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) {
        const homeLbl = swapItem.home_unit_name && swapItem.home_unit_name !== '-' ? swapItem.home_unit_name : 'ไม่ระบุสังกัด';
        typeCellHtml = `<span class="swap-type-chip is-booking">${ICONS.bookingImg(14)}<span>${esc(REQUEST_TYPE_LABELS.CROSS_WARD_SHIFT)}</span></span>`;
        detailHtml = `
          <div class="swap-detail-main">
            <strong>${esc(swapItem.requester_name)}</strong> <span class="swap-role-tag">(${esc(swapItem.requester_type)})</span>
            จาก <strong>${esc(homeLbl)}</strong> <span class="swap-pair-arrow">➔</span> <strong>${esc(swapItem.unit_name || swapItem.unit_id)}</strong>
            • เวร <strong>${getShiftIcon(swapItem.requester_shift_code)}${esc(swapItem.requester_shift_code)}</strong> วันที่ <strong>${esc(formatDMY(swapItem.requester_date))}</strong>
            <span class="u-margin-left-6px-391e u-font-size-11px-11a5 u-color-hex-b45309-6ddf u-font-weight-700-e3ec">(นับเป็น OT • วอร์ดปลายทางจ่ายงบ)</span>
          </div>`;
      } else {
        typeCellHtml = `<span class="swap-type-chip is-swap">${ICONS.swapArrowsImg(14)}<span>${esc(REQUEST_TYPE_LABELS.SWAP)} [${esc(swapItem.requester_type)}↔${esc(swapItem.target_type)}]</span></span>`;
        detailHtml = `
          <div class="swap-detail-main">
            <strong>${esc(swapItem.requester_name)}</strong> (${esc(formatDMY(swapItem.requester_date))} <strong>${getShiftIcon(swapItem.requester_shift_code)}${esc(swapItem.requester_shift_code)}</strong>)
            <span class="swap-pair-arrow">↔</span>
            <strong>${esc(swapItem.target_name)}</strong> (${esc(formatDMY(swapItem.target_date))} <strong>${getShiftIcon(swapItem.target_shift_code)}${esc(swapItem.target_shift_code)}</strong>)
          </div>`;
      }

      const reasonHtml = swapItem.reason
        ? `<div class="swap-detail-reason">เหตุผล: ${esc(swapItem.reason)}</div>`
        : '';

      const unitPill = swapItem.unit_name
        ? `<div class="swap-unit-label">${esc(swapItem.unit_name)}</div>`
        : '';

      const replyHtml = (swapItem.review_note || swapItem.status === SWAP_STATUS.REJECTED || (swapItem.status === SWAP_STATUS.APPROVED && swapItem.reviewed_by))
        ? `<div class="swap-reply-note ${swapItem.status === SWAP_STATUS.REJECTED ? 'is-rejected' : (swapItem.status === SWAP_STATUS.APPROVED ? 'is-approved' : '')}">
             <div class="swap-reply-text">${esc(swapItem.review_note || (swapItem.status === SWAP_STATUS.REJECTED ? 'ไม่ได้ระบุเหตุผลเพิ่มเติม' : 'อนุมัติตามคำขอ'))}</div>
             ${swapItem.reviewed_by ? `<small class="swap-reply-actor">โดย ${esc(swapItem.reviewed_by)}</small>` : ''}
           </div>`
        : `<span class="swap-muted-dash">—</span>`;

      const actionHtml = swapItem.status === SWAP_STATUS.PENDING
        ? `<div class="swap-row-actions">
            <button type="button" class="btn btn-success btn-xs btn-float-green" onclick="window.reviewSwap('${esc(swapItem.swap_id)}', 'APPROVED')" title="อนุมัติและลงตารางอัตโนมัติ">อนุมัติ</button>
            <button type="button" class="btn btn-danger btn-xs btn-float-red" onclick="window.reviewSwap('${esc(swapItem.swap_id)}', 'REJECTED')" title="ปฏิเสธคำขอ">ปฏิเสธ</button>
          </div>`
        : `<span class="swap-muted-dash">—</span>`;

      return `
        <tr class="swap-data-row${swapItem.status === SWAP_STATUS.PENDING ? ' is-pending' : ''}">
          <td class="swap-col-seq text-center">${rowNo}</td>
          <td class="swap-col-id">
            <div class="swap-id-code">#${esc(swapItem.swap_id)}</div>
            ${unitPill}
          </td>
          <td class="swap-col-type">${typeCellHtml}</td>
          <td class="swap-col-detail">${detailHtml}${reasonHtml}</td>
          <td class="swap-col-status text-center">${statusBadge}</td>
          <td class="swap-col-note">${replyHtml}</td>
          <td class="swap-col-action text-right">${actionHtml}</td>
        </tr>
      `;
    }).join('');

    const pageItems = buildSwapPaginationItems(swapCurrentPage, totalPages);
    const pageButtonsHtml = pageItems.map(item => {
      if (item === '...') {
        return `<span class="swap-page-ellipsis" aria-hidden="true">…</span>`;
      }
      const isActive = item === swapCurrentPage;
      return `<button type="button" class="swap-page-btn${isActive ? ' is-active' : ''}" data-swap-page="${item}" aria-label="ไปหน้า ${item}" ${isActive ? 'aria-current="page"' : ''}>${item}</button>`;
    }).join('');

    container.innerHTML = `
      <div class="table-responsive swap-table-wrap">
        <table class="data-table swap-data-table" id="swap-requests-table">
          <thead>
            <tr>
              <th class="swap-col-seq text-center">ลำดับ</th>
              <th class="swap-col-id">รหัส / แผนก</th>
              <th class="swap-col-type">ประเภทคำขอ</th>
              <th class="swap-col-detail">รายละเอียดคำขอ</th>
              <th class="swap-col-status text-center">สถานะ</th>
              <th class="swap-col-note">บันทึกการพิจารณา</th>
              <th class="swap-col-action text-right">จัดการ</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      <div class="swap-pagination-bar no-print" id="swap-pagination-bar">
        <div class="swap-pagination-info">
          <span>แสดง <strong>${startIdx + 1}–${endIdx}</strong> จากทั้งหมด <strong>${totalItems}</strong> รายการ</span>
          <label class="swap-page-size-label">
            <span>แถวต่อหน้า</span>
            <select id="swap-page-size" aria-label="จำนวนรายการต่อหน้า">
              <option value="10"${swapPageSize === 10 ? ' selected' : ''}>10</option>
              <option value="20"${swapPageSize === 20 ? ' selected' : ''}>20</option>
              <option value="50"${swapPageSize === 50 ? ' selected' : ''}>50</option>
            </select>
          </label>
        </div>
        <div class="swap-pagination-controls" role="navigation" aria-label="แบ่งหน้ารายการคำขอ">
          <button type="button" class="swap-page-btn" data-swap-page="1" title="หน้าแรก" aria-label="หน้าแรก" ${swapCurrentPage <= 1 ? 'disabled' : ''}>«</button>
          <button type="button" class="swap-page-btn" data-swap-page="${swapCurrentPage - 1}" title="ก่อนหน้า" aria-label="ก่อนหน้า" ${swapCurrentPage <= 1 ? 'disabled' : ''}>‹</button>
          ${pageButtonsHtml}
          <button type="button" class="swap-page-btn" data-swap-page="${swapCurrentPage + 1}" title="ถัดไป" aria-label="ถัดไป" ${swapCurrentPage >= totalPages ? 'disabled' : ''}>›</button>
          <button type="button" class="swap-page-btn" data-swap-page="${totalPages}" title="หน้าสุดท้าย" aria-label="หน้าสุดท้าย" ${swapCurrentPage >= totalPages ? 'disabled' : ''}>»</button>
        </div>
      </div>
    `;
  }

  function openSwapCreateModal() {
    populateSwapFormSelects();
    syncSwapRequestTypeFields();
    deps?.applyAdvanceHorizonBounds?.();
    const modal = document.getElementById('modal-swap-create');
    if (modal) modal.style.display = 'flex';
  }

  function openSwapRejectModal(swapId) {
    const state = getState();
    const swapItem = (state.swapsList || []).find(item => item.swap_id === swapId);
    const modal = document.getElementById('modal-swap-reject');
    const idInput = document.getElementById('swap-reject-id');
    const summaryEl = document.getElementById('swap-reject-summary');
    const noteEl = document.getElementById('swap-reject-note');
    if (!modal || !idInput || !noteEl) return;

    idInput.value = swapId;
    noteEl.value = '';
    if (summaryEl) {
      if (swapItem) {
        const typeLabel = swapItem.request_type === 'PRE_OFF_REQUEST'
          ? `ขอหยุด/ลาล่วงหน้า (${swapItem.requester_shift_code || 'OFF'})`
          : (swapItem.request_type === 'SHIFT_BOOKING'
            ? `ขอจองเวรล่วงหน้า (${swapItem.requester_shift_code || ''})`
            : (swapItem.request_type === 'CROSS_WARD_SHIFT'
              ? `ขอขึ้นเวรข้ามวอร์ด (${swapItem.requester_shift_code || ''})`
              : 'ขอแลกเวร'));
        const endD = swapItem.requester_end_date || swapItem.requester_date;
        const dateTxt = swapItem.request_type === 'PRE_OFF_REQUEST' && endD !== swapItem.requester_date
          ? `${formatDMY(swapItem.requester_date)} ถึง ${formatDMY(endD)}`
          : formatDMY(swapItem.requester_date);
        summaryEl.innerHTML = `
          <div><strong>#${esc(swapItem.swap_id)}</strong> • <strong>${esc(swapItem.requester_name)}</strong> (${esc(swapItem.requester_type || '')})</div>
          <div class="u-margin-top-3px-c00d u-color-hex-475569-0c43">${esc(typeLabel)} • วันที่ ${esc(dateTxt)}</div>
          ${swapItem.reason ? `<div class="u-margin-top-3px-c00d u-color-hex-64748b-0640 u-font-size-12px-6cb2">เหตุผลที่ยื่น: ${esc(swapItem.reason)}</div>` : ''}
        `;
      } else {
        summaryEl.innerHTML = `<strong>คำขอ #${esc(swapId)}</strong>`;
      }
    }
    modal.style.display = 'flex';
    setTimeout(() => noteEl.focus(), window.SmartNurseUI.UI_TIMINGS.FOCUS_DELAY_MS);
  }

  async function reviewSwap(swapId, decision, reviewNote) {
    if (!deps) return;
    if (decision === 'REJECTED' && reviewNote === undefined) {
      openSwapRejectModal(swapId);
      return;
    }
    const state = getState();
    try {
      await deps.api(`/api/swaps/${encodeURIComponent(swapId)}/review`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          review_note: reviewNote !== undefined ? String(reviewNote).trim() : '',
          reviewed_by: state.currentUser?.display_name || state.authUser?.displayName || 'หัวหน้าพยาบาล'
        })
      });
      deps.showToast(
        decision === 'APPROVED'
          ? '✅ อนุมัติและอัปเดตตารางเวรเรียบร้อยแล้ว'
          : 'บันทึกการปฏิเสธและส่งเหตุผลตอบกลับผู้สร้างคำขอเรียบร้อยแล้ว',
        'success'
      );
      await deps.refreshAllCurrentUnitViews?.();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    document.getElementById('btn-open-swap-create-modal')?.addEventListener('click', openSwapCreateModal);

    syncSwapRequestTypeFields();
    document.getElementById('swap-req-type')?.addEventListener('change', syncSwapRequestTypeFields);
    document.getElementById('swap-requester-id')?.addEventListener('change', () => {
      syncSwapTargetPeers();
      renderRequesterInlineQuota();
      renderDateShiftQuotaBar();
    });
    document.getElementById('swap-requester-date')?.addEventListener('change', (e) => {
      const endEl = document.getElementById('swap-requester-end-date');
      if (endEl && (!endEl.value || endEl.value < e.target.value)) {
        endEl.value = e.target.value;
      }
      updateOffRangeHint();
      renderDateShiftQuotaBar();
    });
    document.getElementById('swap-requester-end-date')?.addEventListener('change', updateOffRangeHint);

    document.getElementById('swap-filter-unit')?.addEventListener('change', () => {
      swapCurrentPage = 1;
      renderSwapsListView();
    });
    document.getElementById('swap-requests-list')?.addEventListener('click', (e) => {
      const pageBtn = e.target.closest('[data-swap-page]');
      if (!pageBtn || pageBtn.disabled) return;
      const nextPage = Number(pageBtn.dataset.swapPage);
      if (!Number.isFinite(nextPage) || nextPage === swapCurrentPage) return;
      swapCurrentPage = nextPage;
      renderSwapsListView();
      const contentWrap = document.querySelector('.content-wrap');
      if (contentWrap) contentWrap.scrollTo({ top: 0, behavior: 'smooth' });
    });
    document.getElementById('swap-requests-list')?.addEventListener('change', (e) => {
      if (e.target && e.target.id === 'swap-page-size') {
        const nextSize = Number(e.target.value);
        if ([10, 20, 50].includes(nextSize)) {
          swapPageSize = nextSize;
          swapCurrentPage = 1;
          renderSwapsListView();
        }
      }
    });
    const queueHeadForObserve = document.querySelector('.swap-queue-card > .card-header');
    if (typeof ResizeObserver === 'function' && !aaResizeObserver && queueHeadForObserve) {
      aaResizeObserver = new ResizeObserver(syncSwapStickyHeaderOffset);
      aaResizeObserver.observe(queueHeadForObserve);
    }
    window.addEventListener('resize', syncSwapStickyHeaderOffset);
    syncSwapStickyHeaderOffset();
    document.getElementById('aa-enabled-toggle')?.addEventListener('change', saveAutoApprovePolicyFromUi);
    document.getElementById('aa-dn-guard')?.addEventListener('change', (e) => {
      const spreadEl = document.getElementById('aa-max-dn-spread');
      if (spreadEl) spreadEl.disabled = !e.target.checked;
    });
    document.getElementById('btn-save-auto-approve-policy')?.addEventListener('click', saveAutoApprovePolicyFromUi);

    document.getElementById('form-swap-request')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!deps) return;
      const state = getState();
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
        deps.showToast('กรุณาเลือกพยาบาลเข้าแผนก (Ward) ก่อนยื่นคำขอจองเวร/ขอหยุด', 'warning');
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
        const res = await deps.api('/api/swaps', { method: 'POST', body: JSON.stringify(payload) });
        document.getElementById('swap-reason').value = '';
        const createModal = document.getElementById('modal-swap-create');
        if (createModal) createModal.style.display = 'none';
        if (res?.autoApproved) {
          deps.showToast('อนุมัติคำขออัตโนมัติและลงตารางเวรเรียบร้อยแล้ว!', 'success');
          await deps.refreshAllCurrentUnitViews?.();
        } else if (res?.autoApproveInfo?.defer_code === 'DN_FAIRNESS_GUARD_PENDING') {
          deps.showToast(`ส่งคำขอเข้าคิวรอหัวหน้าพิจารณา: ${res.autoApproveInfo.defer_reason_th}`, 'warning');
          await loadSwapsList();
          await deps.loadAuditLogs?.();
        } else {
          deps.showToast('ส่งคำขอเข้าสู่ระบบเรียบร้อยแล้ว รอหัวหน้าพยาบาลพิจารณาอนุมัติ', 'success');
          await loadSwapsList();
          await deps.loadAuditLogs?.();
        }
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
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
      if (!deps) return;
      const swapId = document.getElementById('swap-reject-id')?.value.trim() || '';
      const noteEl = document.getElementById('swap-reject-note');
      const note = noteEl ? noteEl.value.trim() : '';
      if (!swapId) return;
      if (!note) {
        deps.showToast('กรุณากรอกเหตุผลที่ปฏิเสธเพื่อตอบกลับผู้สร้างคำขอ', 'warn');
        noteEl?.focus();
        return;
      }
      const submitBtn = document.getElementById('btn-swap-reject-submit');
      if (submitBtn) submitBtn.disabled = true;
      try {
        await reviewSwap(swapId, 'REJECTED', note);
        document.getElementById('modal-swap-reject').style.display = 'none';
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  window.openSwapRejectModal = openSwapRejectModal;
  window.reviewSwap = reviewSwap;

  window.SwapQueueUiModule = {
    init,
    bindEvents,
    populateSwapFormSelects,
    renderDateShiftQuotaBar,
    renderRequesterInlineQuota,
    updateOffRangeHint,
    syncSwapRequestTypeFields,
    syncSwapTargetPeers,
    loadSwapsList,
    renderAutoApprovePolicyCard,
    saveAutoApprovePolicyFromUi,
    renderSwapsListView,
    openSwapCreateModal,
    openSwapRejectModal,
    reviewSwap
  };
})();
