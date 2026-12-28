/**
 * Roster Popovers & Matrix Hover Tooltips UI Module
 *  - Draggable Shift Pattern Rules Popover (#roster-rules-popover)
 *  - Draggable Personal Summary Detail Popover (#sum-detail-popover)
 *  - Holiday Header Hover Popover (#holiday-hover-popover)
 *  - Floating White Cell Hover Tooltip (#cell-hover-tooltip)
 * แยกออกมาจาก app.js ตามรูปแบบ Modular Strangler Refactor (100% Zero Regression)
 */
(function () {
  const {
    DUTY_ROLE_LABELS,
    POLICY_DEFAULTS,
    ICONS,
    getRuntimePolicy,
    esc,
    fmtSigned,
    formatDMY,
    formatThaiMonthLabel
  } = window.SmartNurseUI;

  let deps = null;
  let popoversInited = false;
  let hoverTooltipsBound = false;

  const sumDetailState = {
    staffId: '',
    focusFilter: 'HOURS',
    hasCustomPosition: false
  };

  function getState() {
    return deps ? deps.getState() : {};
  }

  function init(injectedDeps) {
    deps = injectedDeps;
    if (popoversInited) return;
    popoversInited = true;
    initDraggableRosterRulesPopover();
    initSumDetailPopover();
  }

  // ==================== MATRIX CELL & HOLIDAY HOVER TOOLTIPS ====================
  function hideCellHoverTooltip() {
    const tipEl = document.getElementById('cell-hover-tooltip');
    if (tipEl) tipEl.style.display = 'none';
  }

  function showCellHoverTooltip(tdEl) {
    const cellHoverTip = document.getElementById('cell-hover-tooltip');
    const isCtxOpen = deps && typeof deps.isCellCtxOpen === 'function' ? deps.isCellCtxOpen() : false;
    if (!cellHoverTip || !tdEl || isCtxOpen) return;
    const state = getState();
    const staffId = tdEl.dataset.staff;
    const dateStr = tdEl.dataset.date;
    const info = state._cellTooltipMap?.[`${staffId}|${dateStr}`];
    if (!info) return;

    const metaHtml = Array.isArray(info.metaRows) && info.metaRows.length > 0
      ? `<div class="cell-tip-meta">${info.metaRows.map(row => {
        const toneCls = row.tone && row.tone !== 'default' ? ` is-${esc(row.tone)}` : '';
        return `<div class="cell-tip-meta-row${toneCls}"><span>${esc(row.icon || '•')}</span><span>${esc(row.text)}</span></div>`;
      }).join('')}</div>`
      : '';

    cellHoverTip.innerHTML = `
      <div class="cell-tip-title">${esc(info.title)}</div>
      <div class="cell-tip-series">
        <span class="cell-tip-swatch" style="--tip-swatch:${esc(info.swatchColor || '#64748b')};"></span>
        <span class="cell-tip-series-text"><strong>${esc(info.seriesLabel)}</strong>: ${esc(info.seriesValue)}</span>
      </div>
      ${metaHtml}
    `;
    cellHoverTip.setAttribute('data-placement', 'bottom');
    cellHoverTip.style.display = 'flex';

    const anchorEl = tdEl.querySelector('.shift-chip, .cross-unit-badge') || tdEl;
    const anchorRect = anchorEl.getBoundingClientRect();
    const tipRect = cellHoverTip.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const anchorCenterX = anchorRect.left + (anchorRect.width / 2);

    let left = anchorCenterX - (tipRect.width / 2);
    if (left + tipRect.width > vw - 10) left = vw - tipRect.width - 10;
    if (left < 10) left = 10;

    let placement = 'bottom';
    let top = anchorRect.bottom + 9;
    if (top + tipRect.height > vh - 10) {
      placement = 'top';
      top = Math.max(10, anchorRect.top - tipRect.height - 9);
    }

    const arrowX = Math.max(14, Math.min(tipRect.width - 14, anchorCenterX - left));
    cellHoverTip.setAttribute('data-placement', placement);
    cellHoverTip.style.setProperty('--tip-arrow-x', `${Math.round(arrowX)}px`);
    cellHoverTip.style.left = `${Math.round(left)}px`;
    cellHoverTip.style.top = `${Math.round(top)}px`;
  }

  function bindMatrixHoverTooltips() {
    if (hoverTooltipsBound) return;
    hoverTooltipsBound = true;

    const holidayHoverPop = document.getElementById('holiday-hover-popover');
    const hideHolidayHoverPopover = () => {
      if (holidayHoverPop) holidayHoverPop.style.display = 'none';
    };
    const showHolidayHoverPopover = (thEl) => {
      if (!holidayHoverPop || !thEl) return;
      const state = getState();
      const iso = thEl.dataset.thDate;
      const holName = thEl.dataset.holidayName || state.rosterData?.holidayMap?.[iso]?.holiday_name_th || '';
      if (!iso || !holName) return;
      const isLookback = thEl.dataset.holidayLookback === '1';
      const noteText = isLookback
        ? 'รอยต่อเดือนก่อนหน้า — ใช้ตรวจสอบเวรต่อเนื่องข้ามเดือนและรอยต่อกะ D/N'
        : 'ผู้ขึ้นเวร D/N ในวันนี้ได้รับเรตค่าเวรพิเศษ / OT อัตโนมัติ (คงโควตากะปกติ)';

      holidayHoverPop.innerHTML = `
        <div class="hol-pop-header">
          <span class="hol-pop-badge">🇹🇭 วันหยุดราชการ / นักขัตฤกษ์</span>
          <span class="hol-pop-date">${esc(formatDMY(iso))}</span>
        </div>
        <div class="hol-pop-body">
          <div class="hol-pop-name">${esc(holName)}</div>
          <div class="hol-pop-note">${esc(noteText)}</div>
        </div>
      `;
      holidayHoverPop.style.display = 'flex';
      const thRect = thEl.getBoundingClientRect();
      const popRect = holidayHoverPop.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = thRect.left + (thRect.width / 2) - (popRect.width / 2);
      if (left + popRect.width > vw - 10) left = vw - popRect.width - 10;
      if (left < 10) left = 10;
      let top = thRect.bottom + 8;
      if (top + popRect.height > vh - 10) top = Math.max(10, thRect.top - popRect.height - 8);
      holidayHoverPop.style.left = `${Math.round(left)}px`;
      holidayHoverPop.style.top = `${Math.round(top)}px`;
    };

    const matrixTableEl = document.getElementById('roster-matrix-table');
    const scrollWrapEl = document.querySelector('.matrix-scroll-wrap');

    matrixTableEl?.addEventListener('mouseover', (e) => {
      const th = e.target.closest('th.day-th.thai-holiday[data-th-date]');
      if (th) {
        if (!e.relatedTarget || !th.contains(e.relatedTarget)) {
          showHolidayHoverPopover(th);
        }
      }
      const td = e.target.closest('td.r-cell[data-staff][data-date]');
      if (td) {
        if (!e.relatedTarget || !td.contains(e.relatedTarget)) {
          showCellHoverTooltip(td);
        }
      }
    });

    matrixTableEl?.addEventListener('mouseout', (e) => {
      const th = e.target.closest('th.day-th.thai-holiday[data-th-date]');
      if (th && (!e.relatedTarget || !th.contains(e.relatedTarget))) {
        hideHolidayHoverPopover();
      }
      const td = e.target.closest('td.r-cell[data-staff][data-date]');
      if (td && (!e.relatedTarget || !td.contains(e.relatedTarget))) {
        hideCellHoverTooltip();
      }
    });

    matrixTableEl?.addEventListener('mouseleave', hideCellHoverTooltip);
    matrixTableEl?.addEventListener('click', () => {
      hideHolidayHoverPopover();
      hideCellHoverTooltip();
    });
    matrixTableEl?.addEventListener('dblclick', hideCellHoverTooltip);

    const hideAllHoverOverlays = () => {
      hideHolidayHoverPopover();
      hideCellHoverTooltip();
    };
    scrollWrapEl?.addEventListener('scroll', hideAllHoverOverlays, { passive: true });
    window.addEventListener('scroll', hideAllHoverOverlays, { passive: true });
    window.addEventListener('resize', hideAllHoverOverlays, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') hideAllHoverOverlays();
    });
  }

  // ==================== DRAGGABLE SHIFT PATTERN RULES POPOVER ====================
  function updateRulesPopoverMonthlyHours(rosterDataArg) {
    const state = getState();
    const rosterData = rosterDataArg !== undefined ? rosterDataArg : state.rosterData;
    const stripEl = document.getElementById('rules-pop-hours-strip');
    const extraNoteEl = document.getElementById('rules-pop-extra-note');
    const rtPol = window.SmartNurseUI?.getRuntimePolicy?.() || {};
    const limitEnabled = rtPol.advanceBookingLimitEnabled !== false && state.advanceBookingLimitEnabled !== false;
    const maxOffDays = Number(rtPol.maxConsecutiveOffDaysHardCap || 9);
    const maxMonths = Number(rtPol.advanceBookingMaxMonths || state.maxAdvanceMonths || 2);
    const openDay = Number(rtPol.bookingOpenDay || state.bookingOpenDay || 1);
    const openTime = String(rosterData?.bookingOpenTime || rtPol.bookingOpenTime || '08:00').trim();
    const idealDn = Number(rtPol.fairness?.idealMaxDnDiff || 3);
    const hardDn = Number(rtPol.fairness?.hardMaxDnDiff || 4);

    if (extraNoteEl) {
      const horizonSummaryTxt = limitEnabled
        ? `จองล่วงหน้าไม่เกิน ${maxMonths} เดือน (เปิดรอบใหม่วันที่ ${openDay} เวลา ${esc(openTime)} น.)`
        : 'เปิดจองและจัดตารางเวรล่วงหน้าไม่จำกัดเดือน (Admin เปิดอิสระ)';
      extraNoteEl.innerHTML = `<strong>กฎเหล็กเพิ่มเติม:</strong> เวรชน 24 ชม. <code>ND</code> บล็อกทั้งพยาบาลและหัวหน้า 100% • ขอหยุดต่อเนื่องสูงสุด ${maxOffDays} วัน • ${horizonSummaryTxt}`;
    }

    if (!stripEl) return;
    const evaluation = rosterData?.evaluation;
    if (!evaluation) {
      stripEl.textContent = 'ยังไม่มีข้อมูลเกณฑ์ชั่วโมงทำงานของเดือนนี้';
      return;
    }
    const monthStr = rosterData.month || state.currentMonth || '';
    const monthLabel = formatThaiMonthLabel ? formatThaiMonthLabel(monthStr) : monthStr;
    const totalDays = Array.isArray(evaluation.days) ? evaluation.days.length : 0;
    const offHolidays = Number(evaluation.weekendAndHolidayCount || 0);
    const workdays = Number(evaluation.standardWorkdays || 0);
    const stdHoursPerDay = Number(
      evaluation.compensationPolicy?.std_hours_per_day
      || rtPol.stdHoursPerDay
      || 8
    );
    const targetHours = Number(evaluation.standardMonthlyHours ?? (workdays * stdHoursPerDay));
    const defaultTierPol = window.SmartNurseUI?.getDefaultFairTierPolicy?.() || {};
    const deductLeave = rosterData?.fairTierPolicy?.deduct_leave_from_min_hours !== undefined
      ? Boolean(rosterData.fairTierPolicy.deduct_leave_from_min_hours)
      : Boolean(defaultTierPol.deduct_leave_from_min_hours ?? true);
    const leaveRuleHtml = deductLeave
      ? `<strong>วันลาตามสิทธิ์ (V/TRN/EDU/SICK):</strong> หักลดเกณฑ์ขั้นต่ำรายบุคคลวันละ <strong>${stdHoursPerDay} ชม.</strong>`
      : `<strong>วันลาตามสิทธิ์ (V/TRN/EDU/SICK):</strong> <span style="color:#64748b;">ปิดการหักลดเกณฑ์ชั่วโมงขั้นต่ำรายบุคคล</span>`;

    const hcPol = rosterData?.shiftHeadcountPolicy
      || rtPol.shiftHeadcountPolicy
      || window.SmartNurseUI?.POLICY_DEFAULTS?.DEFAULT_SHIFT_HEADCOUNT_POLICY
      || { counted_ladders: ['HEAD', 'N4', 'N3', 'N2', 'N1', 'PN2', 'PN1', 'PN0'], auto_fill_non_headcount: 'SEPARATE_NO_QUOTA' };
    const allLadders = Array.isArray(rtPol.allClinicalLadders) && rtPol.allClinicalLadders.length > 0
      ? rtPol.allClinicalLadders
      : (window.SmartNurseUI?.POLICY_DEFAULTS?.ALL_CLINICAL_LADDERS || ['HEAD', 'N4', 'N3', 'N2', 'N1', 'PN2', 'PN1', 'PN0']);
    const countedSet = new Set((hcPol.counted_ladders || []).map(x => String(x || '').toUpperCase()));
    const countedList = allLadders.filter(k => countedSet.has(k));
    const excludedList = allLadders.filter(k => !countedSet.has(k));
    const unitNonHcCount = Array.isArray(evaluation.staffStats)
      ? evaluation.staffStats.filter(s => s.counts_in_shift_quota === false).length
      : 0;
    const autoFillNonHcTxt = hcPol.auto_fill_non_headcount === 'SKIP'
      ? 'ข้ามออกจาก Auto-Fill (จัดมือเอง)'
      : 'เติมครบชั่วโมง (ไม่กินโควตา/OT)';
    const isAdmin = ['ADMIN', 'SUPER_ADMIN'].includes(state.currentUser?.rbac_role);
    const settingsLinkHtml = isAdmin
      ? ` <button type="button" data-jump-headcount-settings="1" style="margin-left:6px; border:none; background:transparent; color:#1d4ed8; font-size:11px; font-weight:700; cursor:pointer; padding:0; text-decoration:underline;">ตั้งค่า ↗</button>`
      : '';
    const hcSummaryParts = [
      `นับระดับ <code>${esc(countedList.length > 0 ? countedList.join(', ') : 'ไม่มี')}</code>`
    ];
    if (excludedList.length > 0) {
      hcSummaryParts.push(`ไม่นับ <code>${esc(excludedList.join(', '))}</code>`);
    } else {
      hcSummaryParts.push('นอกเหนือจากนี้ไม่นับ');
    }
    if (unitNonHcCount > 0) {
      hcSummaryParts.push(`วอร์ดนี้ไม่นับกำลัง <strong>${unitNonHcCount}</strong> คน`);
    }

    stripEl.innerHTML = `
      <div class="rules-pop-hours-summary">
        <span><strong>เกณฑ์ชั่วโมงทำงานเดือน <span style="color:#1d4ed8;">${esc(monthLabel)}</span>:</strong></span>
        <span>จำนวนวัน <strong>${totalDays}</strong> วัน − ส-อา/วันหยุด <strong>${offHolidays}</strong> วัน = วันทำการ <strong>${workdays}</strong> วัน × ${stdHoursPerDay} ชม. = <span class="rules-pop-hours-target">${targetHours} ชม.</span></span>
      </div>
      <div class="rules-pop-hours-sub">
        <span>${leaveRuleHtml}</span>
        <span class="rules-pop-sub-sep" aria-hidden="true">•</span>
        <span><strong>สมดุลเวร D : N:</strong> ผลต่าง <code>|D − N| ≤ ${idealDn}</code> เวร (สมดุลดี) และไม่เกิน <code>±${hardDn}</code> เวรสำหรับ Auto-Fill / Auto-Approve</span>
      </div>
      <div class="rules-pop-hours-sub" id="rules-pop-headcount-sub">
        <span><strong>นับอัตรากำลังลงกะ (SSOT):</strong> ${hcSummaryParts.join(' • ')}</span>
        <span class="rules-pop-sub-sep" aria-hidden="true">•</span>
        <span><strong>Auto-Fill ไม่นับกำลัง:</strong> ${esc(autoFillNonHcTxt)}${settingsLinkHtml}</span>
      </div>
    `;
  }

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
      const state = getState();
      const isVisible = pop.style.display !== 'none';
      if (isVisible) {
        pop.style.display = 'none';
        return;
      }
      updateRulesPopoverMonthlyHours(state.rosterData);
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
      const jumpBtn = e.target.closest('[data-jump-headcount-settings]');
      if (jumpBtn) {
        e.preventDefault();
        e.stopPropagation();
        pop.style.display = 'none';
        if (typeof deps?.switchMainTab === 'function') {
          deps.switchMainTab('attendance-master');
          setTimeout(() => {
            document.getElementById('card-shift-headcount-policy')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, 120);
        }
        return;
      }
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

  // ==================== DRAGGABLE PERSONAL SUMMARY DETAIL POPOVER ====================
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
    const idealMax = Number(pol?.fairness?.idealMaxDnDiff ?? POLICY_DEFAULTS.FAIRNESS_IDEAL_MAX_DN_DIFF);
    const hardMax = Number(pol?.fairness?.hardMaxDnDiff ?? POLICY_DEFAULTS.FAIRNESS_HARD_MAX_DN_DIFF);
    const baseStdHrs = Number(info.std_monthly_hours || 0);
    const stdHrs = Number(info.personal_min_hours ?? baseStdHrs);
    const leaveDeductHrs = Number(info.leave_deduction_hours || 0);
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
          ${stdHrs > 0 ? `<span class="sum-pop-hours-std">/ ${stdHrs.toLocaleString('en-US')} ชม.${leaveDeductHrs > 0 ? ` (มาตรฐาน ${baseStdHrs} − วันลา ${leaveDeductHrs} ชม.)` : (info.std_workdays > 0 ? ` (${info.std_workdays} วันทำการ)` : '')}</span>` : ''}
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
          <div class="sum-pop-m-val" style="color:#ffcc00;">${info.count_ot} <small>เวร</small></div>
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
    const state = getState();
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
    const state = getState();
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

  window.RosterPopoversModule = {
    init,
    bindMatrixHoverTooltips,
    hideCellHoverTooltip,
    showCellHoverTooltip,
    updateRulesPopoverMonthlyHours,
    openSumDetailPopover,
    closeSumDetailPopover,
    refreshOpenSumDetailPopover
  };
})();
