/**
 * Roster Matrix Renderer Module (Clean Strangler Extraction from app.js)
 * แยกหน้าที่การเรนเดอร์ตารางเวรรายเดือน (Header, Lookback, Staff Rows, Simulation Delta, Heatmap Footer, Legend Counters)
 * ออกเป็นฟังก์ชันย่อยที่ชัดเจน อ่านง่าย และซิงก์ข้อมูลจาก SSOT (SmartNurseUI)
 */
(function initRosterMatrixRendererModule() {
  const UI = window.SmartNurseUI || {};
  const {
    esc,
    formatDMY,
    formatDisplayTextDates,
    formatShiftHoursRange,
    fmtSigned,
    isAutoFillNote,
    stripAutoFillPrefix,
    DUTY_ROLE_LABELS,
    ICONS,
    DAY_ICON_SVG,
    NIGHT_ICON_SVG,
    VAC_V_ICON_SVG,
    THAI_MONTHS_FULL: THAI_MONTHS,
    THAI_DOW_SHORT
  } = UI;
  const STANDARD_SHIFT_HOURS = Number(UI.STANDARD_SHIFT_HOURS || 12);

  const IN_CHARGE_STAR_SVG = '<svg class="incharge-star-svg" viewBox="0 0 36 36" aria-hidden="true"><polygon points="18,3 22.94,12 33.03,13.92 25.99,21.4 27.29,31.58 18,27.2 8.71,31.58 10.01,21.4 2.97,13.92 13.06,12" fill="var(--chip-bg, #0284c7)" stroke="#f59e0b" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/></svg>';

  let deps = null;

  function init(injectedDeps) {
    deps = injectedDeps;
  }

  function buildRenderContext() {
    const state = deps.getState();
    const rosterPayload = state.rosterData;
    const { days, cellMap, cellWarnings, dailyHeatmap, staffStats } = rosterPayload.evaluation;
    const monthHolidayMap = rosterPayload.holidayMap || state.allHolidaysMap || {};
    const lookbackDays = state.showLookbackDays && Array.isArray(rosterPayload.lookbackDays) ? rosterPayload.lookbackDays : [];
    const lookbackDaySet = new Set(lookbackDays);
    const lookbackCellMap = rosterPayload.lookbackCellMap || {};
    const lookbackHolidayMap = rosterPayload.lookbackHolidayMap || {};
    const allDisplayDays = [...lookbackDays, ...days];
    const lookbackLastIso = lookbackDays.length > 0 ? lookbackDays[lookbackDays.length - 1] : '';

    const pendingSim = rosterPayload.pendingSimulation || {
      totalPendingRequests: 0,
      inQuotaRequests: 0,
      waitlistRequests: 0,
      crossWardPendingRequests: 0,
      totalPendingCells: 0,
      overlayMap: {},
      dailyDelta: {},
      extraCrossWardStaff: []
    };
    const simActive = Boolean(state.simulatePendingMode);
    const actualRnStaff = rosterPayload.staff.filter(s => s.staff_type === 'RN');
    const actualPnStaff = rosterPayload.staff.filter(s => s.staff_type === 'PN');
    const existingStaffIds = new Set(rosterPayload.staff.map(s => s.staff_id));
    const pendingExtraStaff = simActive && Array.isArray(pendingSim.extraCrossWardStaff)
      ? pendingSim.extraCrossWardStaff.filter(s => s && s.staff_id && !existingStaffIds.has(s.staff_id))
      : [];
    const rnStaff = [...actualRnStaff, ...pendingExtraStaff.filter(s => s.staff_type === 'RN')];
    const pnStaff = [...actualPnStaff, ...pendingExtraStaff.filter(s => s.staff_type === 'PN')];
    const roleView = ['ALL', 'RN', 'PN'].includes(state.matrixRoleView) ? state.matrixRoleView : 'ALL';
    const showRn = roleView !== 'PN';
    const showPn = roleView !== 'RN';

    const statsMap = {};
    for (const st of staffStats) statsMap[st.staff_id] = st;

    const visibleStaffIds = new Set([
      ...(showRn ? rnStaff : []),
      ...(showPn ? pnStaff : [])
    ].map(s => s.staff_id));
    const simCountByStaff = {};
    let visibleSimCells = 0;
    let hiddenSimRnCells = 0;
    let hiddenSimPnCells = 0;
    const staffTypeLookup = {};
    for (const s of [...rosterPayload.staff, ...pendingExtraStaff]) staffTypeLookup[s.staff_id] = s.staff_type;
    for (const [sid, dateObj] of Object.entries(pendingSim.overlayMap || {})) {
      const cnt = Object.keys(dateObj || {}).length;
      if (cnt <= 0) continue;
      simCountByStaff[sid] = cnt;
      if (visibleStaffIds.has(sid)) visibleSimCells += cnt;
      else if (staffTypeLookup[sid] === 'RN') hiddenSimRnCells += cnt;
      else if (staffTypeLookup[sid] === 'PN') hiddenSimPnCells += cnt;
    }

    const rowSummaryMap = {};
    const cellTooltipMap = {};
    state._rowSummaryMap = rowSummaryMap;
    state._cellTooltipMap = cellTooltipMap;

    return {
      state, d: rosterPayload, days, cellMap, cellWarnings, dailyHeatmap, staffStats, statsMap,
      monthHolidayMap, lookbackDays, lookbackDaySet, lookbackCellMap, lookbackHolidayMap,
      allDisplayDays, lookbackLastIso, pendingSim, simActive,
      actualRnStaff, actualPnStaff, rnStaff, pnStaff, roleView, showRn, showPn,
      simCountByStaff, visibleSimCells, hiddenSimRnCells, hiddenSimPnCells,
      rowSummaryMap, cellTooltipMap,
      dateSpanCols: allDisplayDays.length + 1
    };
  }

  function syncToolbarAndSimBanner(ctx) {
    const { state, pendingSim, simActive, actualRnStaff, actualPnStaff, roleView, visibleSimCells, hiddenSimRnCells, hiddenSimPnCells } = ctx;
    const toggleLookbackBtn = document.getElementById('btn-toggle-lookback');
    if (toggleLookbackBtn) {
      const lbOn = Boolean(state.showLookbackDays);
      toggleLookbackBtn.classList.toggle('is-active', lbOn);
      toggleLookbackBtn.setAttribute('aria-checked', lbOn ? 'true' : 'false');
    }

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
      if (cAll) cAll.textContent = String(actualRnStaff.length + actualPnStaff.length);
      if (cRn) cRn.textContent = String(actualRnStaff.length);
      if (cPn) cPn.textContent = String(actualPnStaff.length);
    }

    const simBanner = document.getElementById('simulate-pending-banner');
    if (!simBanner) return;
    simBanner.style.display = simActive ? 'flex' : 'none';
    const simBannerText = document.getElementById('sim-pending-banner-text');
    const simApproveBtn = document.getElementById('btn-sim-approve-in-quota');
    if (simBannerText) {
      if (pendingSim.totalPendingRequests > 0) {
        const hiddenParts = [];
        if (hiddenSimRnCells > 0) hiddenParts.push(`กลุ่ม RN ${hiddenSimRnCells} ช่อง`);
        if (hiddenSimPnCells > 0) hiddenParts.push(`กลุ่ม PN ${hiddenSimPnCells} ช่อง`);
        const hiddenWarnHtml = hiddenParts.length > 0
          ? ` <span class="u-color-hex-b45309-6ddf u-font-weight-700-e3ec">(ซ่อนอยู่ตามตัวกรองใน${hiddenParts.join(', ')} — กดปุ่ม "ทั้งหมด" เพื่อดูครบ)</span>`
          : '';
        const cwPendingCnt = Number(pendingSim.crossWardPendingRequests || 0);
        const cwBannerPart = cwPendingCnt > 0
          ? ` | ข้ามวอร์ด <strong class="u-color-hex-0369a1-15cd">${cwPendingCnt}</strong>`
          : '';
        simBannerText.innerHTML = `พบคำขอรออนุมัติในเดือนนี้ <strong>${pendingSim.totalPendingRequests} รายการ</strong> (อยู่ในโควตา <strong class="u-color-hex-047857-9740">${pendingSim.inQuotaRequests}</strong> | คิวสำรอง/เกินโควตา <strong class="u-color-hex-c2410c-b339">${pendingSim.waitlistRequests}</strong>${cwBannerPart}) • แสดงจำลองบนตาราง <strong>${visibleSimCells}/${pendingSim.totalPendingCells} ช่อง</strong>${hiddenWarnHtml} (นำเมาส์ชี้ที่ช่องเพื่อดูรายละเอียดคิวและเหตุผล)`;
      } else {
        simBannerText.textContent = 'ไม่มีคำขอรออนุมัติ (PENDING) ในเดือนและแผนกนี้';
      }
    }
    if (simApproveBtn) {
      const canApprove = pendingSim.inQuotaRequests > 0 && Boolean(window.SmartNurseUI?.isManagerRole?.(state.currentUser));
      simApproveBtn.style.display = canApprove ? 'inline-flex' : 'none';
      simApproveBtn.textContent = `อนุมัติคำขอในโควตาทั้งหมด (${pendingSim.inQuotaRequests})`;
    }
  }

  function buildDayHeaderCell(iso, isLookback, ctx) {
    const { state, lookbackHolidayMap, monthHolidayMap, lookbackLastIso } = ctx;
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
      <div class="u-font-size-10px-0d5b u-font-weight-500-02a2">${THAI_DOW_SHORT[dow]}</div>
      ${hol ? `<span class="hol-dot-badge">🇹🇭</span>` : ''}
    </th>`;
  }

  function buildResultSubColsHtml(rowspanAttr = '', shiftsList = []) {
    const dayRange = formatShiftHoursRange('D', shiftsList, { separator: '-' });
    const nightRange = formatShiftHoursRange('N', shiftsList, { separator: '-' });
    return `
      <th${rowspanAttr} class="sum-col sum-subcol-th" title="จำนวนเวร D (${esc(dayRange)})">D</th>
      <th${rowspanAttr} class="sum-col sum-subcol-th" title="จำนวนเวร N (${esc(nightRange)})">N</th>
      <th${rowspanAttr} class="sum-col sum-subcol-th" title="จำนวนเวรล่วงเวลา OT">OT</th>
      <th${rowspanAttr} class="sum-col sum-subcol-th" style="min-width:48px;" title="วันหยุดใช้ไป / โควตาการหยุด (คลิกตัวเลขเพื่อไฮไลต์วันหยุด)">หยุด/โควตา</th>
      <th${rowspanAttr} class="sum-col sum-subcol-th" style="min-width:36px;" title="ชั่วโมงทำงานรวม (กะละ ${STANDARD_SHIFT_HOURS} ชม.)">ชม.</th>
    `;
  }

  function buildDateHeaderRowsHtml(staffLabel, ctx, { isPnSubhead = false } = {}) {
    const { state, lookbackDays, days, dayHeadersHtml } = ctx;
    const shiftsList = state?.shifts || [];
    const hasLookbackCols = lookbackDays.length > 0;
    const staffCls = isPnSubhead ? 'sticky-col-staff pn-subhead-staff' : 'sticky-col-staff';
    const rowClsAttr = isPnSubhead ? ' class="pn-date-header-row"' : '';
    if (!hasLookbackCols) {
      return `
      <tr${rowClsAttr}>
        <th class="${staffCls}">${staffLabel}</th>
        ${dayHeadersHtml}
        ${buildResultSubColsHtml('', shiftsList)}
      </tr>`;
    }
    const lookbackMonthLabel = window.SmartNurseUI?.formatThaiMonthLabel
      ? window.SmartNurseUI.formatThaiMonthLabel(lookbackDays[0].slice(0, 7))
      : THAI_MONTHS[new Date(`${lookbackDays[0]}T00:00:00`).getMonth()];
    const currentMonthLabel = days.length > 0
      ? (window.SmartNurseUI?.formatThaiMonthLabel
        ? window.SmartNurseUI.formatThaiMonthLabel(days[0].slice(0, 7))
        : THAI_MONTHS[new Date(`${days[0]}T00:00:00`).getMonth()])
      : '';
    return `
      <tr class="lookback-month-banner-row${isPnSubhead ? ' pn-date-header-row' : ''}">
        <th rowspan="2" class="${staffCls}">${staffLabel}</th>
        <th colspan="${lookbackDays.length}" class="lookback-month-th lookback-divider-end" title="รอยต่อ 6 วันสุดท้ายของเดือน${esc(lookbackMonthLabel)}">${esc(lookbackMonthLabel)}</th>
        <th colspan="${days.length}" class="current-month-th">${esc(currentMonthLabel)}</th>
        ${buildResultSubColsHtml(' rowspan="2"', shiftsList)}
      </tr>
      <tr class="lookback-days-subrow${isPnSubhead ? ' pn-date-header-row' : ''}">
        ${dayHeadersHtml}
      </tr>`;
  }

  function buildGroupDividerRowHtml(roleKey, count, ctx) {
    const isRn = roleKey === 'RN';
    const cls = isRn ? 'rn-group' : 'pn-group';
    const list = isRn ? (ctx.actualRnStaff || ctx.rnStaff || []) : (ctx.actualPnStaff || ctx.pnStaff || []);
    const cwCount = list.filter(s => s && s.is_cross_ward_staff && !s.is_pending_only_sim).length;
    const cwSuffix = cwCount > 0 ? ` <span class="group-cross-ward-note">(รวมช่วยข้ามวอร์ด ${cwCount} คน)</span>` : '';
    const labelHtml = isRn
      ? `กลุ่มพยาบาลวิชาชีพ (<span class="u-color-hex-3730a3-6b49">RN — Registered Nurse</span>) • จำนวน ${count} คน${cwSuffix}`
      : `กลุ่มผู้ช่วยพยาบาล (<span class="u-color-hex-047857-9740">PN — Practical Nurse</span>) • จำนวน ${count} คน${cwSuffix}`;
    return `
      <tr class="group-divider-row ${cls}">
        <td colspan="${ctx.dateSpanCols}"><div class="u-align-items-center-7c61 u-justify-content-space-between-a562 u-gap-8px-33fc u-width-100pct-0466" style="display:flex;"><span>${labelHtml}</span><button type="button" class="roster-rules-trigger-btn no-print" data-open-roster-rules="1" title="ดูกฎรูปแบบการลงกะ (คลิกเปิดและลากย้ายหน้าต่างได้)" aria-label="ดูกฎรูปแบบการลงกะ">${ICONS.clipboardImg(16)}</button></div></td>
        <th colspan="5" class="sum-col sum-group-th" title="สรุปผลจำนวนเวร วันหยุด และชั่วโมงทำงานประจำเดือน">Result</th>
      </tr>`;
  }

  function buildShiftDesc(code, shiftDef) {
    if (shiftDef) {
      const timeRange = (shiftDef.start_time && shiftDef.end_time) ? ` (${shiftDef.start_time}-${shiftDef.end_time})` : '';
      return `${shiftDef.shift_name_th || code}${timeRange}`;
    }
    if (code === 'D' || code === 'N') {
      return `${code} (${formatShiftHoursRange(code, deps?.getState?.()?.shifts || [], { separator: '-' })})`;
    }
    return code;
  }

  function buildStaffDayCellHtml(st, iso, sCells, lbCells, crossCells, ctx) {
    const {
      state, lookbackDaySet, lookbackLastIso, lookbackHolidayMap, monthHolidayMap,
      simActive, pendingSim, cellWarnings, cellTooltipMap
    } = ctx;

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

    const simDisplayCode = (simCell && simCell.shift_code && simCell.shift_code !== 'SWAP') ? simCell.shift_code : '';
    const displayCode = simDisplayCode || code;
    const displayShiftDef = displayCode ? state.shiftMap?.[displayCode] : null;
    const customWin = !simDisplayCode && cell
      ? deps.computeCustomTimeRangeDuration(cell.custom_start_time, cell.custom_end_time)
      : null;
    const hasCustomWindow = Boolean(customWin);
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
        cell.is_adhoc || hasCustomWindow || cellCustomColor || hasShortNoteAbbr || (hasShortZoneAbbr && rawNoteText && !isSystemNote)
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
        const winText = `ช่วงเวลา (Ad-Hoc): ${cell.custom_start_time}–${cell.custom_end_time} น. (${customWin.hours} ชม. • ฐานกะ ${code})`;
        tooltipParts.push(`🕒 ${winText}`);
        tipMetaRows.push({ icon: '🕒', text: winText, tone: 'default' });
      } else if (code) {
        const baseText = `ฐานกะ (Ad-Hoc): ${code} — ${buildShiftDesc(code, shiftDef)}`;
        tooltipParts.push(baseText);
        tipMetaRows.push({ icon: '📌', text: baseText, tone: 'default' });
      }
    } else if (code) {
      const shiftDesc = buildShiftDesc(code, shiftDef);
      tipSeriesLabel = `เวร ${code}`;
      tipSeriesValue = shiftDesc;
      tooltipParts.push(`เวร: ${code} — ${shiftDesc}`);
    } else if (simDisplayCode) {
      tipSeriesLabel = `จำลองคำขอ ${simDisplayCode}`;
      tipSeriesValue = buildShiftDesc(simDisplayCode, displayShiftDef);
    }

    if (simCell) {
      const simStatusText = simCell.queue_status === 'WAITLIST'
        ? `คิวสำรอง/เกินโควตา (${simCell.queue_label})`
        : `อยู่ในโควตา (${simCell.queue_label})`;
      const isSimCw = simCell.request_type === 'CROSS_WARD_SHIFT';
      const simCwOrigin = isSimCw ? ` จาก ${simCell.home_unit_name || simCell.home_unit_code || 'ไม่ระบุสังกัด'}` : '';
      const simMsg = `[${isSimCw ? 'จำลองคำขอข้ามวอร์ดรออนุมัติ' : 'จำลองคำขอรออนุมัติ'}]${simCwOrigin} ขอลง "${simCell.shift_code}" • ${simStatusText}${simCell.reason ? ` • เหตุผล: ${simCell.reason}` : ''}`;
      tooltipParts.push(simMsg);
      if (!tipSeriesLabel) {
        tipSeriesLabel = isSimCw ? 'จำลองคำขอข้ามวอร์ดรออนุมัติ' : 'จำลองคำขอรออนุมัติ';
        tipSeriesValue = `${isSimCw ? `จาก ${simCell.home_unit_name || simCell.home_unit_code || 'ไม่ระบุสังกัด'} • ` : ''}ขอลง "${simCell.shift_code}" (${simStatusText})`;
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
      tooltipParts.push(`กิจกรรม/โซน: ${rawZoneText}`);
      tipMetaRows.push({ icon: '📍', text: `กิจกรรม/โซน: ${rawZoneText}`, tone: 'default' });
    }
    if (isOt) {
      tooltipParts.push('เวรล่วงเวลา (OT)');
      tipMetaRows.push({ icon: '⚡', text: 'เวรล่วงเวลา (OT)', tone: 'warn' });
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
    for (const w of warns) {
      const wMsg = formatDisplayTextDates(w.message);
      tooltipParts.push(`⚠️ ${wMsg}`);
      tipMetaRows.push({ icon: '⚠️', text: wMsg, tone: w.severity === 'CRITICAL' ? 'crit' : 'warn' });
    }

    const isCustomCode = Boolean(cellCustomColor) || (displayCode && !deps.builtinShiftChipCodes.has(displayCode));
    const pillVisual = displayCode ? deps.getShiftPillVisual(displayCode, cellCustomColor) : null;
    const customStyleAttr = pillVisual ? ` style="--chip-bg:${esc(pillVisual.bg)}; --chip-color:${esc(pillVisual.fg)};"` : '';
    const showActualMarks = Boolean(code && displayCode === code);

    if (!tipSeriesLabel) {
      tipSeriesLabel = 'สถานะ';
      tipSeriesValue = isLookback ? 'รอยต่อเดือนก่อน (ไม่มีเวร)' : 'ยังไม่ได้จัดเวร (ดับเบิลคลิกเพื่อลงเวร)';
    }
    cellTooltipMap[`${st.staff_id}|${iso}`] = {
      title: tipTitleText,
      swatchColor: pillVisual?.bg || (simCell ? '#7c3aed' : (extCell ? '#64748b' : '#cbd5e1')),
      seriesLabel: tipSeriesLabel,
      seriesValue: tipSeriesValue,
      metaRows: tipMetaRows
    };

    const simClockHtml = simCell ? `<span class="sim-clock-mark" aria-hidden="true">${ICONS.simClockSvg()}</span>` : '';
    const useInChargeStarChip = Boolean(
      showActualMarks && isInCharge && !isAdhocCell && (chipLabelText === 'D' || chipLabelText === 'N')
    );

    let chipHtml;
    if (displayCode) {
      if (useInChargeStarChip) {
        chipHtml = `<span class="shift-chip ${isCustomCode ? 's-custom' : `s-${esc(displayCode)}`} is-incharge-star${showActualMarks && isOt ? ' is-ot-chip' : ''}"${customStyleAttr}>${simClockHtml}${IN_CHARGE_STAR_SVG}<span class="incharge-star-label">${esc(chipLabelText)}</span>${showActualMarks && isOt ? ICONS.otBadgeHtml('ot-dot', 14, false) : ''}</span>`;
      } else {
        chipHtml = `<span class="shift-chip ${isCustomCode ? 's-custom' : `s-${esc(displayCode)}`} ${isAdhocCell ? 's-adhoc' : ''}${showActualMarks && isOt ? ' is-ot-chip' : ''}"${customStyleAttr}>${simClockHtml}${esc(chipLabelText)}${showActualMarks && isInCharge ? `<span class="star-mark">${ICONS.starImg(11, 'display:block;')}</span>` : ''}${showActualMarks && isOt ? ICONS.otBadgeHtml('ot-dot', 14, false) : ''}</span>`;
      }
    } else if (simCell) {
      chipHtml = `<span class="shift-chip s-custom" style="--chip-bg:#7c3aed; --chip-color:#ffffff;">${simClockHtml}⇄</span>`;
    } else if (extCell) {
      chipHtml = `<span class="cross-unit-badge">${esc(extCell.shift_code)}<small>${esc(extCell.unit_name)}</small></span>`;
    } else {
      chipHtml = '<span class="u-color-hex-cbd5e1-f8c6">·</span>';
    }

    const autoFillCornerHtml = isAutoFilledCell ? '<span class="autofill-corner-mark no-print" aria-hidden="true"></span>' : '';
    return `<td class="r-cell ${simCell ? 'sim-pending-cell' : ''} ${isAutoFilledCell ? 'is-autofill-cell' : ''} ${isLookback ? 'lookback-cell' : ''} ${isDividerEnd ? 'lookback-divider-end' : ''} ${hol ? 'holiday-bg' : (isWeekend ? 'weekend-bg' : '')} ${hasCrit ? 'has-crit' : ''} ${hasWarn ? 'has-warn' : ''} ${extCell ? 'has-cross-unit' : ''}"
      data-staff="${esc(st.staff_id)}"
      data-date="${esc(iso)}"
      data-shift="${esc(displayCode)}"
      data-ot="${showActualMarks && isOt ? '1' : '0'}"
      data-adhoc="${isAdhocCell ? '1' : '0'}"
      data-autofill="${isAutoFilledCell ? '1' : '0'}"
      aria-label="${esc(tooltipParts.join(' | '))}">${autoFillCornerHtml}${chipHtml}</td>`;
  }

  function computeStaffSimDelta(staffId, sCells, ctx) {
    const { state, pendingSim } = ctx;
    let dDelta = 0, nDelta = 0, offDelta = 0, hoursDelta = 0;
    const staffSimObj = pendingSim.overlayMap?.[staffId] || {};
    for (const [iso, simCell] of Object.entries(staffSimObj)) {
      if (!simCell) continue;
      const prevCode = String(sCells[iso]?.shift_code || '').toUpperCase();
      const prevIsOff = Boolean(prevCode && deps.isOffOrLeaveShiftCode(prevCode));
      const prevHrs = (prevCode === 'D' || prevCode === 'N')
        ? (Number(state.shiftMap?.[prevCode]?.hours_count) || STANDARD_SHIFT_HOURS)
        : 0;

      if ((simCell.request_type === 'SHIFT_BOOKING' || simCell.request_type === 'CROSS_WARD_SHIFT') && (simCell.shift_code === 'D' || simCell.shift_code === 'N')) {
        const nextCode = simCell.shift_code;
        if (prevCode !== nextCode) {
          if (nextCode === 'D') dDelta += 1;
          else nDelta += 1;
          if (prevCode === 'D') dDelta -= 1;
          else if (prevCode === 'N') nDelta -= 1;
          else if (prevIsOff) offDelta -= 1;
          const nextHrs = Number(state.shiftMap?.[nextCode]?.hours_count) || STANDARD_SHIFT_HOURS;
          hoursDelta += (nextHrs - prevHrs);
        }
      } else if (simCell.request_type === 'PRE_OFF_REQUEST' && !prevIsOff) {
        offDelta += 1;
        if (prevCode === 'D') dDelta -= 1;
        else if (prevCode === 'N') nDelta -= 1;
        hoursDelta -= prevHrs;
      }
    }
    return { dDelta, nDelta, offDelta, hoursDelta };
  }

  function buildStaffMatrixRowHtml(st, ctx) {
    const { state, d: dayItem, cellMap, lookbackCellMap, statsMap, allDisplayDays, simActive, simCountByStaff, rowSummaryMap } = ctx;
    const sCells = cellMap[st.staff_id] || {};
    const crossCells = dayItem.crossUnitCellsMap?.[st.staff_id] || {};
    const lbCells = lookbackCellMap[st.staff_id] || {};
    const stStat = statsMap[st.staff_id] || {
      count_d: 0, count_n: 0, count_ot: 0, used_off_total: 0, off_quota: 15, total_hours: 0
    };

    const dayTds = allDisplayDays.map(iso => buildStaffDayCellHtml(st, iso, sCells, lbCells, crossCells, ctx)).join('');
    const rowSimCount = simActive ? (simCountByStaff[st.staff_id] || 0) : 0;
    const { dDelta, nDelta, offDelta, hoursDelta } = (simActive && rowSimCount > 0)
      ? computeStaffSimDelta(st.staff_id, sCells, ctx)
      : { dDelta: 0, nDelta: 0, offDelta: 0, hoursDelta: 0 };

    const simTotalD = stStat.count_d + dDelta;
    const simTotalN = stStat.count_n + nDelta;
    const simTotalOff = stStat.used_off_total + offDelta;
    const simTotalHours = stStat.total_hours + hoursDelta;
    const stdMonthlyHours = Number(dayItem.evaluation?.standardMonthlyHours || 0);
    const personalMinHours = window.SmartNurseUI.resolveStaffMinHours(stStat, stdMonthlyHours);
    const leaveDeductionHours = Number(stStat.leave_deduction_hours || 0);
    const stdWorkdays = Number(dayItem.evaluation?.standardWorkdays || 0);
    const isShortHours = personalMinHours > 0 && stStat.total_hours < personalMinHours;
    const dnDiff = Number(stStat.count_d || 0) - Number(stStat.count_n || 0);
    const absDnDiff = Math.abs(dnDiff);
    const showDnDelta = (Number(stStat.count_d || 0) + Number(stStat.count_n || 0)) >= 4 && absDnDiff >= 4;
    const dnDeltaColor = absDnDiff >= 5 ? '#dc2626' : '#b45309';
    const quotaColor = stStat.used_off_total > stStat.off_quota ? '#dc2626' : '#0f172a';
    const hoursColor = isShortHours ? '#dc2626' : '#16a34a';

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
      sim_delta_d: dDelta,
      sim_delta_n: nDelta,
      sim_delta_off: offDelta,
      sim_delta_hours: hoursDelta,
      sim_total_d: simTotalD,
      sim_total_n: simTotalN,
      sim_total_off: simTotalOff,
      sim_total_hours: simTotalHours,
      month: dayItem.month || state.currentMonth || ''
    };

    const sumCellHint = 'คลิกเพื่อไฮไลต์แถว • ดับเบิลคลิกเพื่อดูรายละเอียดสรุป';
    const isHeadNurse = Boolean(window.SmartNurseUI?.isHeadNurseLadder?.(st.clinical_ladder));
    const ladderIconHtml = window.SmartNurseUI?.renderClinicalLadderIconHtml?.(st.clinical_ladder, 12, 'staff-ladder-corner-mark') || '';
    const ladderShortLabel = window.SmartNurseUI?.getClinicalLadderShortLabel?.(st.clinical_ladder) || st.clinical_ladder || '';
    const ladderFullLabel = window.SmartNurseUI?.getClinicalLadderFullLabel?.(st.clinical_ladder) || ladderShortLabel;
    const isCrossWardStaff = Boolean(st.is_cross_ward_staff);
    const homeUnitCode = String(st.home_unit_code || '').trim();
    const homeUnitName = String(st.home_unit_name || st.home_unit_id || '').trim();
    const originCompact = homeUnitCode || homeUnitName || 'ไม่ระบุสังกัด';
    const originFull = homeUnitName || homeUnitCode || 'ไม่ระบุสังกัด';
    const originTagHtml = isCrossWardStaff
      ? `<span class="staff-cross-ward-tag" title="มาช่วยขึ้นเวรข้ามวอร์ด จาก ${esc(originFull)}">จาก ${esc(originCompact)}</span>`
      : '';
    const hasLadderSub = Boolean(ladderShortLabel && ladderShortLabel !== '-');
    const ladderSubHtml = (hasLadderSub || isCrossWardStaff)
      ? `<div class="staff-ladder-sub" title="${esc(isCrossWardStaff ? `${ladderFullLabel || ladderShortLabel} • ข้ามวอร์ดจาก ${originFull}` : ladderFullLabel)}">${hasLadderSub ? esc(ladderShortLabel) : ''}${hasLadderSub && isCrossWardStaff ? ' • ' : ''}${originTagHtml}</div>`
      : '';
    const isPendingOnlySim = Boolean(st.is_pending_only_sim);
    const staffNameTitle = `${st.full_name}${stStat.counts_in_shift_quota === false ? ' (ไม่นับอัตรากำลังในการลงกะ)' : ''}${isCrossWardStaff ? ` (${isPendingOnlySim ? 'คำขอข้ามวอร์ดรออนุมัติ' : 'ช่วยข้ามวอร์ด'}จาก ${originFull})` : ''}`;

    return `
      <tr data-row-staff="${esc(st.staff_id)}" class="${rowSimCount > 0 ? 'has-sim-pending' : ''}${isCrossWardStaff ? ' is-cross-ward-row' : ''}${isPendingOnlySim ? ' is-pending-only-sim' : ''}">
        <td class="sticky-col-staff${isHeadNurse ? ' is-head-nurse-cell' : ''}${isCrossWardStaff ? ' is-cross-ward-staff-cell' : ''}">${ladderIconHtml}
          <div class="staff-cell-meta">
            <div class="u-min-width-0-3922">
              <div class="staff-name-line" title="${esc(staffNameTitle)}">${esc(st.full_name)}${rowSimCount > 0 ? ` <span class="sim-row-badge" title="มีคำขอรออนุมัติจำลองในเดือนนี้ ${rowSimCount} ช่อง">🕒 ${rowSimCount}</span>` : ''}</div>
              ${ladderSubHtml}
            </div>
          </div>
        </td>
        ${dayTds}
        <td class="sum-col sum-filter-cell u-color-hex-0369a1-15cd" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="D" title="${esc(sumCellHint)}"><div>${stStat.count_d}</div>${simActive && dDelta !== 0 ? `<div class="sum-sim-delta no-print">${esc(fmtSigned(dDelta))}</div>` : ''}</td>
        <td class="sum-col sum-filter-cell u-color-hex-3730a3-6b49" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="N" title="${esc(sumCellHint)}"><div>${stStat.count_n}</div>${simActive && nDelta !== 0 ? `<div class="sum-sim-delta no-print">${esc(fmtSigned(nDelta))}</div>` : ''}</td>
        <td class="sum-col sum-filter-cell u-color-hex-ffcc00-9448" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="OT" title="${esc(sumCellHint)}">${stStat.count_ot}</td>
        <td class="sum-col sum-filter-cell" data-quota-staff="${esc(st.staff_id)}" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="OFF" style="color:${quotaColor};" title="${esc(sumCellHint)}"><div>${stStat.used_off_total}/${stStat.off_quota}</div>${simActive && offDelta !== 0 ? `<div class="sum-sim-delta no-print ${simTotalOff > stStat.off_quota ? 'is-over' : ''}">${esc(fmtSigned(offDelta))}</div>` : ''}</td>
        <td class="sum-col sum-filter-cell" data-sum-staff="${esc(st.staff_id)}" data-sum-filter="HOURS" style="color:${hoursColor};" title="${esc(sumCellHint)}"><div>${stStat.total_hours}</div>${simActive && hoursDelta !== 0 ? `<div class="sum-sim-delta no-print ${stdMonthlyHours > 0 && simTotalHours >= stdMonthlyHours ? 'is-ok' : ''}">→${simTotalHours}</div>` : (showDnDelta ? `<div class="sum-dn-delta" style="color:${dnDeltaColor};">Δ${esc(fmtSigned(dnDiff))}</div>` : '')}</td>
      </tr>`;
  }

  function buildMatrixHeatmapFooterHtml(ctx) {
    const { d: dayItem, days, dailyHeatmap, lookbackDays, lookbackLastIso, lookbackCellMap, statsMap, simActive, pendingSim, showRn, showPn } = ctx;
    const singleRoleClass = (showRn && showPn) ? '' : 'hm-single-role';

    const countLookbackDay = (iso, targetType) => {
      let rnCount = 0, pnCount = 0;
      for (const st of dayItem.staff) {
        if (statsMap[st.staff_id]?.counts_in_shift_quota === false) continue;
        const shiftCodeVal = lookbackCellMap[st.staff_id]?.[iso]?.shift_code;
        if (!shiftCodeVal) continue;
        const match = targetType === 'OFF' ? (shiftCodeVal === 'OFF' || shiftCodeVal === 'V' || shiftCodeVal === 'SICK' || shiftCodeVal === 'TRN') : (shiftCodeVal === targetType);
        if (match) {
          if (st.staff_type === 'RN') rnCount++;
          else pnCount++;
        }
      }
      return { rn: rnCount, pn: pnCount };
    };

    const buildLookbackHmTds = (targetType) => lookbackDays.map(iso => {
      const { rn: rnCount, pn: pnCount } = countLookbackDay(iso, targetType);
      const isDividerEnd = iso === lookbackLastIso;
      const tipText = (showRn && showPn)
        ? `รอยต่อเดือนก่อน (${formatDMY(iso)}): RN ${rnCount} คน, PN ${pnCount} คน`
        : (showRn ? `รอยต่อเดือนก่อน (${formatDMY(iso)}): RN ${rnCount} คน` : `รอยต่อเดือนก่อน (${formatDMY(iso)}): PN ${pnCount} คน`);
      const bodyHtml = (showRn && showPn)
        ? `<div>R:${rnCount}</div><div class="u-font-weight-500-02a2 u-font-size-8px-3494">P:${pnCount}</div>`
        : (showRn ? `<div>R:${rnCount}</div>` : `<div>P:${pnCount}</div>`);
      return `<td class="hm-cell lookback-hm-cell ${singleRoleClass} ${isDividerEnd ? 'lookback-divider-end' : ''}" title="${esc(tipText)}">${bodyHtml}</td>`;
    }).join('');

    const buildHeatmapTds = (shiftCode) => buildLookbackHmTds(shiftCode) + days.map(iso => {
      const b = dailyHeatmap[iso]?.[shiftCode] || {
        rn: 0, pn: 0, regularRn: 0, regularPn: 0, minRn: 0, maxRn: 0, minPn: 0, maxPn: 0,
        total: 0, regularTotal: 0, ot: 0, rnLabel: '0', pnLabel: '0', totalLabel: '0',
        inCharge: 0, hasOverride: false, status: 'EMPTY', issues: []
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
        const simTip = (simActive && (delta.rn !== 0 || delta.pn !== 0)) ? ` | จำลองหลังอนุมัติคำขอในโควตา: RN=${simRn}, PN=${simPn}` : '';
        tip = (b.issues.length > 0
          ? `${formatDisplayTextDates(b.issues.join(' | '))} (คลิกเพื่อปรับโควตากะ RN/PN เฉพาะวันนี้)`
          : `${formatDMY(iso)} เวร ${shiftCode}: RN ${b.regularRn}/${b.rnLabel} คน, PN ${b.regularPn}/${b.pnLabel} คน (รวม ${b.regularTotal}/${b.totalLabel}${b.ot ? ` +${b.ot} OT` : ''}) — คลิกเพื่อปรับโควตาเฉพาะวันนี้`) + simTip;
        cellHtml = `<div>R:${b.regularRn}${rnDeltaHtml}/${esc(b.rnLabel)}${b.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div><div class="u-font-weight-500-02a2 u-font-size-8px-3494">P:${b.regularPn}${pnDeltaHtml}/${esc(b.pnLabel)}${b.ot ? `+${b.ot}` : ''}</div>`;
      } else if (showRn) {
        cellStatus = (b.rn === 0 && b.minRn > 0) ? 'EMPTY' : (b.rn < b.minRn ? 'CRITICAL' : ((b.regularRn > b.maxRn || (b.rn > 0 && b.inCharge === 0)) ? 'WARNING' : 'OK'));
        const simTip = (simActive && delta.rn !== 0) ? ` | จำลองหลังอนุมัติคำขอในโควตา: RN=${simRn}` : '';
        tip = `${formatDMY(iso)} เวร ${shiftCode} (RN): ${b.regularRn}/${b.rnLabel} คน${b.rn > 0 && b.inCharge === 0 ? ' • ยังไม่ตั้งหัวหน้าเวร' : ''} — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTip}`;
        cellHtml = `<div>R:${b.regularRn}${rnDeltaHtml}/${esc(b.rnLabel)}${b.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>`;
      } else {
        cellStatus = (b.pn === 0 && b.minPn > 0) ? 'EMPTY' : ((b.pn < b.minPn || b.regularPn > b.maxPn) ? 'WARNING' : 'OK');
        const simTip = (simActive && delta.pn !== 0) ? ` | จำลองหลังอนุมัติคำขอในโควตา: PN=${simPn}` : '';
        tip = `${formatDMY(iso)} เวร ${shiftCode} (PN): ${b.regularPn}/${b.pnLabel} คน — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTip}`;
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
        const simTip = (simActive && (delta.rn !== 0 || delta.pn !== 0)) ? ` | จำลองหลังอนุมัติคำขอในโควตา: RN หยุด=${simRn}, PN หยุด=${simPn}` : '';
        tip = `${formatDMY(iso)} โควตาหยุดรายวันแยกสาย: RN หยุด ${offB.rn}/${offB.maxRnOffToday} คน • PN หยุด ${offB.pn}/${offB.maxPnOffToday} คน (รวมหยุด ${offB.total}/${offB.maxOffToday}) — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTip}`;
        cellHtml = `<div>R:${offB.rn}${rnDeltaHtml}/${offB.maxRnOffToday}${offB.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div><div class="u-font-weight-500-02a2 u-font-size-8px-3494">P:${offB.pn}${pnDeltaHtml}/${offB.maxPnOffToday}</div>`;
      } else if (showRn) {
        cellStatus = offB.rn > offB.maxRnOffToday ? 'OVER' : (offB.maxRnOffToday > 0 && offB.rn === offB.maxRnOffToday ? 'FULL' : 'OK');
        const simTip = (simActive && delta.rn !== 0) ? ` | จำลองหลังอนุมัติคำขอในโควตา: RN หยุด=${simRn}` : '';
        tip = `${formatDMY(iso)} โควตาหยุดรายวัน (RN): ${offB.rn}/${offB.maxRnOffToday} คน — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTip}`;
        cellHtml = `<div>R:${offB.rn}${rnDeltaHtml}/${offB.maxRnOffToday}${offB.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>`;
      } else {
        cellStatus = offB.pn > offB.maxPnOffToday ? 'OVER' : (offB.maxPnOffToday > 0 && offB.pn === offB.maxPnOffToday ? 'FULL' : 'OK');
        const simTip = (simActive && delta.pn !== 0) ? ` | จำลองหลังอนุมัติคำขอในโควตา: PN หยุด=${simPn}` : '';
        tip = `${formatDMY(iso)} โควตาหยุดรายวัน (PN): ${offB.pn}/${offB.maxPnOffToday} คน — คลิกเพื่อปรับโควตาเฉพาะวันนี้${simTip}`;
        cellHtml = `<div>P:${offB.pn}${pnDeltaHtml}/${offB.maxPnOffToday}${offB.hasOverride ? '<span class="override-pin">📌</span>' : ''}</div>`;
      }
      return `<td class="hm-cell clickable hm-${cellStatus} ${singleRoleClass}" data-hm-date="${esc(iso)}" data-hm-shift="OFF" onclick="window.openDailyQuotaModal('${esc(iso)}')" title="${esc(tip)}">${cellHtml}</td>`;
    }).join('');

    const cap = dayItem.evaluation.monthlyCapacityBalance;
    const rnDLbl = deps.fmtRange(dayItem.unit.min_rn_day, dayItem.unit.max_rn_day);
    const pnDLbl = deps.fmtRange(dayItem.unit.min_pn_day, dayItem.unit.max_pn_day);
    const rnNLbl = deps.fmtRange(dayItem.unit.min_rn_night, dayItem.unit.max_rn_night);
    const pnNLbl = deps.fmtRange(dayItem.unit.min_pn_night, dayItem.unit.max_pn_night);

    const daySumText = (showRn && showPn) ? `รวม ${deps.fmtRange(dayItem.unit.min_total_day, dayItem.unit.max_total_day)} คน/กะ` : (showRn ? `RN ${rnDLbl} คน/กะ` : `PN ${pnDLbl} คน/กะ`);
    const nightSumText = (showRn && showPn) ? `รวม ${deps.fmtRange(dayItem.unit.min_total_night, dayItem.unit.max_total_night)} คน/กะ` : (showRn ? `RN ${rnNLbl} คน/กะ` : `PN ${pnNLbl} คน/กะ`);
    const offRoleTag = (showRn && showPn) ? '(RN/PN)' : (showRn ? '(RN)' : '(PN)');
    const offPoolVal = cap ? Math.max(0, (showRn && showPn) ? cap.unitMaxOffPool : (showRn ? cap.rnMaxOffPool : cap.pnMaxOffPool)) : '-';

    const buildShiftStepper = (roleLabel, color, code, lbl) => `
      <span class="footer-stepper" title="โควตา ${roleLabel} (${lbl} คน)">
        <small style="color:${color}; font-weight:700;">${roleLabel}</small>
        <button type="button" class="footer-step-btn q-step-minus no-print" onclick="window.adjustUnitShiftQuota('${code}', -1)">-</button>
        <span>${esc(lbl)}</span>
        <button type="button" class="footer-step-btn q-step-plus no-print" onclick="window.adjustUnitShiftQuota('${code}', 1)">+</button>
      </span>`;

    return `
      <tr class="heatmap-row">
        <td class="sticky-col-staff">
          <div class="footer-quota-line">
            <span>${DAY_ICON_SVG}Day</span>
            <span class="u-gap-4px-d767 u-align-items-center-7c61" style="display:inline-flex;">
              ${showRn ? buildShiftStepper('RN', '#3730a3', 'RN_D', rnDLbl) : ''}
              ${showPn ? buildShiftStepper('PN', '#047857', 'PN_D', pnDLbl) : ''}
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
            <span class="u-gap-4px-d767 u-align-items-center-7c61" style="display:inline-flex;">
              ${showRn ? buildShiftStepper('RN', '#3730a3', 'RN_N', rnNLbl) : ''}
              ${showPn ? buildShiftStepper('PN', '#047857', 'PN_N', pnNLbl) : ''}
            </span>
          </div>
        </td>
        ${buildHeatmapTds('N')}
        <td colspan="5" class="sum-col">${nightSumText}</td>
      </tr>
      <tr class="heatmap-row">
        <td class="sticky-col-staff">
          <div class="footer-quota-line">
            <span>${VAC_V_ICON_SVG}หยุด/วัน <small class="u-color-hex-047857-9740 u-font-weight-600-eed0">${offRoleTag}</small></span>
            <button type="button" class="footer-step-btn no-print u-width-auto-30e7 u-padding-0-5px-55a4" onclick="window.syncUnitOffQuotaFromShifts()" title="ซิงก์โควตาหยุดรายเดือนแยกสาย RN และ PN">⚖️ ซิงก์</button>
          </div>
        </td>
        ${buildDailyOffTds()}
        <td colspan="5" class="sum-col">หยุด ≤ ${offPoolVal} วัน/ด.</td>
      </tr>`;
  }

  function syncLegendCounters(ctx) {
    const { d: dayItem, days, cellMap, pendingSim } = ctx;
    const autoFillCntEl = document.getElementById('autofill-legend-count');
    if (autoFillCntEl) {
      let autoFillCount = 0;
      for (const st of (dayItem.staff || [])) {
        const cellsObj = cellMap[st.staff_id] || {};
        for (const iso of days) {
          if (isAutoFillNote(cellsObj[iso]?.note)) autoFillCount++;
        }
      }
      autoFillCntEl.textContent = String(autoFillCount);
    }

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
  }

  function renderRosterMatrix() {
    if (!deps) return;
    deps.closeCellContextMenu?.();
    const state = deps.getState();
    if (!state.rosterData) return;

    const thead = document.getElementById('roster-thead');
    const tbody = document.getElementById('roster-tbody');
    const tfoot = document.getElementById('roster-tfoot');
    if (!thead || !tbody || !tfoot) return;

    const ctx = buildRenderContext();
    syncToolbarAndSimBanner(ctx);

    ctx.dayHeadersHtml = [
      ...ctx.lookbackDays.map(iso => buildDayHeaderCell(iso, true, ctx)),
      ...ctx.days.map(iso => buildDayHeaderCell(iso, false, ctx))
    ].join('');

    thead.innerHTML = ctx.showRn
      ? `${buildGroupDividerRowHtml('RN', ctx.actualRnStaff.length, ctx)}${buildDateHeaderRowsHtml('รายชื่อพยาบาลวิชาชีพ (RN)', ctx)}`
      : `${buildGroupDividerRowHtml('PN', ctx.actualPnStaff.length, ctx)}${buildDateHeaderRowsHtml('รายชื่อผู้ช่วยพยาบาล (PN)', ctx, { isPnSubhead: true })}`;

    const renderStaffRowsWithCrossWardSplit = (list, roleCode) => {
      const ownList = list.filter(st => !st.is_cross_ward_staff);
      const cwList = list.filter(st => Boolean(st.is_cross_ward_staff));
      const ownHtml = ownList.map(st => buildStaffMatrixRowHtml(st, ctx)).join('');
      if (cwList.length === 0) return ownHtml;
      const cwRealCnt = cwList.filter(st => !st.is_pending_only_sim).length;
      const cwPendingCnt = cwList.length - cwRealCnt;
      const countText = cwPendingCnt > 0
        ? (cwRealCnt > 0 ? `${cwRealCnt} คน • จำลองรออนุมัติ ${cwPendingCnt} คน` : `จำลองคำขอรออนุมัติ ${cwPendingCnt} คน`)
        : `${cwRealCnt} คน`;
      const subHeadHtml = `
        <tr class="sub-group-divider-row cross-ward-subhead">
          <td colspan="${ctx.dateSpanCols + 5}">บุคลากรช่วยงานข้ามวอร์ด (${esc(roleCode)}) • ${esc(countText)}</td>
        </tr>`;
      return `${ownHtml}${subHeadHtml}${cwList.map(st => buildStaffMatrixRowHtml(st, ctx)).join('')}`;
    };

    if (ctx.showRn && ctx.showPn) {
      tbody.innerHTML = `
        ${renderStaffRowsWithCrossWardSplit(ctx.rnStaff, 'RN')}
        ${buildGroupDividerRowHtml('PN', ctx.actualPnStaff.length, ctx)}
        ${buildDateHeaderRowsHtml('รายชื่อผู้ช่วยพยาบาล (PN)', ctx, { isPnSubhead: true })}
        ${renderStaffRowsWithCrossWardSplit(ctx.pnStaff, 'PN')}
      `;
    } else if (ctx.showRn) {
      tbody.innerHTML = renderStaffRowsWithCrossWardSplit(ctx.rnStaff, 'RN');
    } else {
      tbody.innerHTML = renderStaffRowsWithCrossWardSplit(ctx.pnStaff, 'PN');
    }

    tfoot.innerHTML = buildMatrixHeatmapFooterHtml(ctx);
    deps.applyRowGreenHighlight?.();
    deps.applyColGreenHighlight?.();
    window.DeficitAutoFillModule?.updateToolbarBadge(ctx.d);
    syncLegendCounters(ctx);
    deps.updateRulesPopoverMonthlyHours?.(ctx.d);
    deps.refreshOpenSumDetailPopover?.();
  }

  window.RosterMatrixRendererModule = {
    init,
    renderRosterMatrix
  };
})();
