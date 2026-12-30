/**
 * Frontend Controller: Smart Hour-Deficit, Fair-Request Tiered OT & Equitable D:N Balance Auto-Completer
 * ระบบเติมกะและเกลี่ยเวร/OT อย่างยุติธรรมตามขั้นบันไดการขอเวร (ขอน้อยได้มาก / ขอมากได้น้อย)
 * ควบคู่กับการหักวันลาตามสิทธิ์จากเกณฑ์ขั้นต่ำ และการเกลี่ยสมดุลเวร D : N (±3–4 เวร) ภายใต้กรอบอัตรากำลังวอร์ด 100%
 * ทำงานร่วมกับ app.js ผ่าน window.DeficitAutoFillModule
 */
(function () {
  let deps = null;
  let initialized = false;
  let policyHydrated = false;
  let lastPreview = null;
  let canApplyNow = true;
  let horizonMsg = '';
  let loading = false;
  let previewRequestSeq = 0;
  let lastKpiHtml = '';
  let lastTbodyHtml = '';

  // แผนที่สถานะโต้ตอบรายบุคคลและรายชิปกะในหน้า Preview
  let staffEnabledMap = {};
  let chipStateMap = {};
  let dayOnlySet = new Set();

  const {
    fmtSigned: formatSigned,
    formatShortDate,
    ICONS,
    SYSTEM_NOTES,
    POLICY_DEFAULTS,
    getRuntimePolicy,
    getDefaultFairTierPolicy,
    resolveStaffMinHours
  } = window.SmartNurseUI;

  function getFairnessBadgeMeta(diff, idealSpread, maxSpread, isDayOnly) {
    if (isDayOnly) {
      return { cls: 'exempt', text: 'เฉพาะเช้า' };
    }
    const abs = Math.abs(diff);
    const sign = formatSigned(diff);
    if (abs <= idealSpread) {
      return { cls: 'ok', text: `Δ ${sign}` };
    }
    if (abs <= maxSpread) {
      return { cls: 'warn', text: `Δ ${sign}` };
    }
    return { cls: 'bad', text: `Δ ${sign}` };
  }

  function syncTierRangeLabels() {
    const t1MaxEl = document.getElementById('tier1-max-req');
    const t2MaxEl = document.getElementById('tier2-max-req');
    const t2MinLbl = document.getElementById('tier2-min-label');
    const t3MinLbl = document.getElementById('tier3-min-label');
    if (!t1MaxEl || !t2MaxEl) return;

    const t1Max = Math.min(20, Math.max(0, Math.round(Number(t1MaxEl.value) || 0)));
    let t2Max = Math.min(28, Math.max(t1Max + 1, Math.round(Number(t2MaxEl.value) || (t1Max + 5))));
    if (Number(t2MaxEl.value) <= t1Max) {
      t2MaxEl.value = String(t2Max);
    }
    if (t2MinLbl) t2MinLbl.textContent = String(t1Max + 1);
    if (t3MinLbl) t3MinLbl.textContent = String(t2Max + 1);
  }

  function hydrateTierInputsFromPolicy(pol) {
    const defTierPol = getDefaultFairTierPolicy();
    const src = (pol && typeof pol === 'object') ? pol : defTierPol;
    const defTiers = defTierPol.tiers || [];
    const tiers = Array.isArray(src.tiers) && src.tiers.length >= 3 ? src.tiers : defTiers;
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el && val !== undefined && val !== null) el.value = String(val);
    };
    if (tiers[0]) {
      setVal('tier1-max-req', tiers[0].max_req ?? defTiers[0]?.max_req);
      setVal('tier1-target-shifts', tiers[0].target_shifts ?? defTiers[0]?.target_shifts);
    }
    if (tiers[1]) {
      setVal('tier2-max-req', tiers[1].max_req ?? defTiers[1]?.max_req);
      setVal('tier2-target-shifts', tiers[1].target_shifts ?? defTiers[1]?.target_shifts);
    }
    if (tiers[2]) {
      setVal('tier3-target-shifts', tiers[2].target_shifts ?? defTiers[2]?.target_shifts);
    }
    const deductEl = document.getElementById('tier-deduct-leave');
    if (deductEl) {
      deductEl.checked = src.deduct_leave_from_min_hours !== undefined
        ? Boolean(src.deduct_leave_from_min_hours)
        : Boolean(defTierPol.deduct_leave_from_min_hours);
    }
    const markOtEl = document.getElementById('tier-auto-mark-ot');
    if (markOtEl) {
      markOtEl.checked = src.auto_mark_ot_above_min !== undefined
        ? Boolean(src.auto_mark_ot_above_min)
        : Boolean(defTierPol.auto_mark_ot_above_min);
    }
    const surgeOtEl = document.getElementById('tier-allow-surge-ot');
    if (surgeOtEl) {
      surgeOtEl.checked = src.allow_ot_above_ward_cap !== undefined
        ? Boolean(src.allow_ot_above_ward_cap)
        : Boolean(defTierPol.allow_ot_above_ward_cap);
    }
    syncTierRangeLabels();
  }

  function readTierPolicyFromInputs() {
    syncTierRangeLabels();
    const defTierPol = getDefaultFairTierPolicy();
    const defTiers = defTierPol.tiers || [];
    const defT1Max = Number(defTiers[0]?.max_req ?? 5);
    const defT2Max = Number(defTiers[1]?.max_req ?? 10);
    const defT1Shifts = Number(defTiers[0]?.target_shifts ?? 18);
    const defT2Shifts = Number(defTiers[1]?.target_shifts ?? 16);
    const defT3Shifts = Number(defTiers[2]?.target_shifts ?? 14);

    const t1Max = Math.min(20, Math.max(0, Math.round(Number(document.getElementById('tier1-max-req')?.value ?? defT1Max))));
    const t2Min = t1Max + 1;
    const t2Max = Math.min(28, Math.max(t2Min, Math.round(Number(document.getElementById('tier2-max-req')?.value ?? defT2Max))));
    const t3Min = t2Max + 1;

    const t1Target = Math.min(26, Math.max(1, Math.round(Number(document.getElementById('tier1-target-shifts')?.value ?? defT1Shifts) || defT1Shifts)));
    const t2Target = Math.min(26, Math.max(1, Math.round(Number(document.getElementById('tier2-target-shifts')?.value ?? defT2Shifts) || defT2Shifts)));
    const t3Target = Math.min(26, Math.max(1, Math.round(Number(document.getElementById('tier3-target-shifts')?.value ?? defT3Shifts) || defT3Shifts)));
    const deductLeave = document.getElementById('tier-deduct-leave')?.checked !== false;
    const autoMarkOt = document.getElementById('tier-auto-mark-ot')?.checked !== false;
    const allowSurgeOt = Boolean(document.getElementById('tier-allow-surge-ot')?.checked);

    return {
      tiers: [
        { tier_id: 'TIER_1', min_req: 0, max_req: t1Max, target_shifts: t1Target },
        { tier_id: 'TIER_2', min_req: t2Min, max_req: t2Max, target_shifts: t2Target },
        { tier_id: 'TIER_3', min_req: t3Min, max_req: 99, target_shifts: t3Target }
      ],
      tier_step_shifts: Number(defTierPol.tier_step_shifts ?? 2),
      deduct_leave_from_min_hours: deductLeave,
      auto_mark_ot_above_min: autoMarkOt,
      allow_ot_above_ward_cap: allowSurgeOt
    };
  }

  function updateTierPanelVisibility() {
    const mode = document.getElementById('deficit-target-mode')?.value || 'FAIR_REQUEST_TIERS';
    const panel = document.getElementById('deficit-fair-tier-panel');
    if (panel) {
      panel.style.display = mode === 'FAIR_REQUEST_TIERS' ? 'block' : 'none';
    }
  }

  function getControlValues() {
    const rtPol = getRuntimePolicy();
    const defHardSpread = Number(rtPol?.fairness?.hardMaxDnDiff ?? POLICY_DEFAULTS.FAIRNESS_HARD_MAX_DN_DIFF);
    const targetMode = document.getElementById('deficit-target-mode')?.value || 'STANDARD_HOURS';
    const maxDnSpread = Number(document.getElementById('deficit-max-spread')?.value || defHardSpread);
    const respectPendingRequests = document.getElementById('deficit-respect-pending')?.checked !== false;
    const onlyShortfall = document.getElementById('deficit-only-shortfall')?.checked !== false;
    const tierPolicy = readTierPolicyFromInputs();
    return { targetMode, maxDnSpread, respectPendingRequests, onlyShortfall, tierPolicy };
  }

  function computeStaffLiveProjection(staffRow) {
    const enabledStaff = staffEnabledMap[staffRow.staff_id] !== false;
    let addD = 0;
    let addN = 0;
    let addOt = 0;
    let activeCount = 0;
    let addHours = 0;
    for (const sh of (staffRow.proposed_shifts || [])) {
      const key = `${staffRow.staff_id}_${sh.work_date}`;
      const chipState = chipStateMap[key];
      if (enabledStaff && chipState && chipState.enabled) {
        activeCount++;
        addHours += Number(chipState.hours || sh.hours || 12);
        if (chipState.shift_code === 'D') addD++;
        else if (chipState.shift_code === 'N') addN++;
        if (chipState.is_overtime) addOt++;
      }
    }
    const afterD = Number(staffRow.before_d || 0) + addD;
    const afterN = Number(staffRow.before_n || 0) + addN;
    const afterHours = Math.round((Number(staffRow.before_hours || 0) + addHours) * 100) / 100;
    return {
      enabledStaff,
      activeCount,
      addD,
      addN,
      addOt,
      addHours: Math.round(addHours * 100) / 100,
      afterD,
      afterN,
      afterShifts: afterD + afterN,
      afterDiff: afterD - afterN,
      afterHours
    };
  }

  function collectSelectedPlacements() {
    if (!lastPreview) return [];
    const out = [];
    const sourceRows = Array.isArray(lastPreview.eligible_staff)
      ? lastPreview.eligible_staff
      : (lastPreview.all_staff || []).filter(r => !r.skipped_by_headcount_policy && r.counts_in_shift_quota !== false);
    for (const row of sourceRows) {
      if (staffEnabledMap[row.staff_id] === false) continue;
      for (const sh of (row.proposed_shifts || [])) {
        const key = `${row.staff_id}_${sh.work_date}`;
        const chipState = chipStateMap[key];
        if (!chipState || !chipState.enabled) continue;
        const isOt = Boolean(chipState.is_overtime);
        const otInQuota = (isOt && row.counts_in_shift_quota !== false)
          ? Boolean(chipState.ot_in_quota !== undefined ? chipState.ot_in_quota : true)
          : false;
        out.push({
          staff_id: row.staff_id,
          work_date: sh.work_date,
          shift_code: chipState.shift_code,
          hours: Number(chipState.hours || sh.hours || 12),
          is_overtime: isOt,
          ot_in_quota: otInQuota,
          is_partial_shift: Boolean(chipState.is_partial_shift || sh.is_partial_shift),
          is_adhoc: Boolean(chipState.is_adhoc || sh.is_adhoc),
          custom_start_time: chipState.custom_start_time || sh.custom_start_time || '',
          custom_end_time: chipState.custom_end_time || sh.custom_end_time || '',
          assigned_zone: chipState.assigned_zone || sh.assigned_zone || '',
          reason_th: chipState.reason_th || sh.reason_th || 'เติมกะให้ครบชั่วโมง/สมดุล D:N'
        });
      }
    }
    return out;
  }

  function hydrateInteractiveStateFromPreview(preview) {
    staffEnabledMap = {};
    chipStateMap = {};
    dayOnlySet = new Set(preview?.options?.day_only_staff_ids || []);

    for (const row of (preview?.all_staff || [])) {
      const hasProposed = Array.isArray(row.proposed_shifts) && row.proposed_shifts.length > 0;
      staffEnabledMap[row.staff_id] = hasProposed;
      for (const sh of (row.proposed_shifts || [])) {
        const key = `${row.staff_id}_${sh.work_date}`;
        chipStateMap[key] = {
          staff_id: row.staff_id,
          work_date: sh.work_date,
          shift_code: sh.shift_code,
          hours: Number(sh.hours || 12),
          is_overtime: Boolean(sh.is_overtime),
          ot_in_quota: Boolean(sh.ot_in_quota !== undefined ? sh.ot_in_quota : sh.is_overtime),
          is_partial_shift: Boolean(sh.is_partial_shift),
          is_adhoc: Boolean(sh.is_adhoc),
          custom_start_time: sh.custom_start_time || '',
          custom_end_time: sh.custom_end_time || '',
          assigned_zone: sh.assigned_zone || '',
          enabled: true,
          reason_th: sh.reason_th || '',
          relaxed_spread: Boolean(sh.relaxed_spread)
        };
      }
    }
  }

  function buildDeficitKpiHtml({
    p, isTierMode, baseMinShifts, liveMinMet, eligibleCount, selectedCount,
    selOt, selReg, selD, selN, selHours, selPartial, maxSpread, idealSpread,
    liveImbalanced, liveDeficitCount, liveResolved
  }) {
    const tierCounts = p.tier_overview?.tier_staff_counts || { TIER_1: 0, TIER_2: 0, TIER_3: 0 };
    if (isTierMode) {
      return `
        <div class="deficit-kpi-card">
          <span class="dk-label">เกณฑ์ขั้นต่ำเดือนนี้ (หักวันลาอัตโนมัติ)</span>
          <strong class="dk-val is-teal">${p.standard_monthly_hours} ชม. (${baseMinShifts} เวร)</strong>
          <small class="dk-sub">ครบขั้นต่ำสุทธิแล้ว ${liveMinMet} / ${eligibleCount} คน</small>
        </div>
        <div class="deficit-kpi-card">
          <span class="dk-label">สัดส่วนกลุ่มการขอเวร (D+N+OFF)</span>
          <strong class="dk-val is-blue">${tierCounts.TIER_1 || 0} / ${tierCounts.TIER_2 || 0} / ${tierCounts.TIER_3 || 0} คน</strong>
          <small class="dk-sub">ขอน้อย ${tierCounts.TIER_1 || 0} • กลาง ${tierCounts.TIER_2 || 0} • มาก ${tierCounts.TIER_3 || 0} คน</small>
        </div>
        <div class="deficit-kpi-card">
          <span class="dk-label">กะที่เลือกเติม (ในกรอบวอร์ด 100%)</span>
          <strong class="dk-val is-amber">+${selectedCount} กะ (OT ${selOt})</strong>
          <small class="dk-sub">ปกติ ${selReg} • OT ${selOt} (D:${selD} / N:${selN})</small>
        </div>
        <div class="deficit-kpi-card">
          <span class="dk-label">สมดุล D : N หลังเติม (±${maxSpread})</span>
          <strong class="dk-val ${liveImbalanced === 0 ? 'is-green' : 'is-red'}">${liveImbalanced === 0 ? 'สมดุลครบทุกคน' : `เกินกรอบ ${liveImbalanced} คน`}</strong>
          <small class="dk-sub">เกณฑ์เหมาะสม ≤ ±${idealSpread} เวร (ผ่อนผัน ±${maxSpread})</small>
        </div>
      `;
    }
    return `
      <div class="deficit-kpi-card">
        <span class="dk-label">เกณฑ์ชั่วโมงทำงานเดือนนี้</span>
        <strong class="dk-val is-teal">${p.standard_monthly_hours} ชม.</strong>
        <small class="dk-sub">(${p.days_in_month} วัน − หยุด ${p.weekend_and_holiday_count} วัน) × ${p.std_hours_per_day} ชม.</small>
      </div>
      <div class="deficit-kpi-card">
        <span class="dk-label">บุคลากรชั่วโมงไม่ครบเกณฑ์</span>
        <strong class="dk-val ${liveDeficitCount > 0 ? 'is-amber' : 'is-green'}">${liveDeficitCount} / ${eligibleCount} คน</strong>
        <small class="dk-sub">เติมครบพอดีเกณฑ์แล้ว ${liveResolved} คน</small>
      </div>
      <div class="deficit-kpi-card">
        <span class="dk-label">กะที่เลือกเติมลงตาราง</span>
        <strong class="dk-val is-blue">+${selectedCount} กะ (+${selHours} ชม.)</strong>
        <small class="dk-sub">เวร D: ${selD} • เวร N: ${selN}${selPartial > 0 ? ` • กะสั้น: ${selPartial}` : ''}</small>
      </div>
      <div class="deficit-kpi-card">
        <span class="dk-label">สมดุล D : N หลังเติม (±${maxSpread})</span>
        <strong class="dk-val ${liveImbalanced === 0 ? 'is-green' : 'is-red'}">${liveImbalanced === 0 ? 'สมดุลครบทุกคน' : `เกินกรอบ ${liveImbalanced} คน`}</strong>
        <small class="dk-sub">เกณฑ์เหมาะสม ≤ ±${idealSpread} เวร (ผ่อนผัน ±${maxSpread})</small>
      </div>
    `;
  }

  function buildDeficitPreviewRowHtml(row, { esc, isTierMode, idealSpread, maxSpread, baseMinShifts }) {
    const proj = computeStaffLiveProjection(row);
    const hasChips = Array.isArray(row.proposed_shifts) && row.proposed_shifts.length > 0;
    const isRowChecked = hasChips && staffEnabledMap[row.staff_id] !== false;
    const beforeBadge = getFairnessBadgeMeta(row.before_dn_diff, idealSpread, maxSpread, row.is_day_only);
    const afterBadge = getFairnessBadgeMeta(proj.afterDiff, idealSpread, maxSpread, row.is_day_only);
    const roleCls = row.staff_type === 'RN' ? 'rn' : 'pn';

    const reqTier = row.request_tier || null;
    const tierPillHtml = reqTier
      ? `<span class="dtier-staff-pill t${reqTier.tier_index || 1}" title="ขอเวรรวม ${reqTier.request_count_total} วัน (D:${reqTier.request_count_d}, N:${reqTier.request_count_n}, OFF:${reqTier.request_count_off}) • เป้าหมาย ${reqTier.target_shifts} เวร">ขอ ${reqTier.request_count_total} วัน (T${reqTier.tier_index})</span>`
      : '';
    const leaveSubHtml = (reqTier && reqTier.leave_days > 0)
      ? `<div class="dtier-leave-note">ลาตามสิทธิ์ ${reqTier.leave_days} วัน (−${reqTier.leave_deduction_hours} ชม. ➔ ขั้นต่ำ ${reqTier.personal_min_shifts} เวร)</div>`
      : '';

    const hist = row.history || { prev_d: 0, prev_n: 0, prev_diff: 0, night_comp_credit: 0 };
    const histText = (hist.prev_d + hist.prev_n) > 0 ? `D ${hist.prev_d} : N ${hist.prev_n}` : 'ไม่มีประวัติ';
    const compTag = hist.night_comp_credit >= 8
      ? '<div class="deficit-comp-tag is-plus" title="เดือนก่อนรับเวรเช้ามากกว่าค่าเฉลี่ยกลุ่ม — เดือนนี้ได้คิวเวร N ชดเชยก่อน">+คิวชดเชย N</div>'
      : (hist.night_comp_credit <= -8 ? '<div class="deficit-comp-tag is-minus" title="เดือนก่อนได้เวร N มากกว่าค่าเฉลี่ยกลุ่ม">เดือนก่อน N เยอะ</div>' : '');

    const minShifts = Number(row.personal_min_shifts ?? baseMinShifts);
    const hoursOkAfter = isTierMode ? proj.afterShifts >= minShifts : proj.afterHours >= row.target_hours;
    const hoursColHtml = isTierMode
      ? `<div class="deficit-hrs-flow"><span class="dh-before">${row.before_shifts ?? (row.before_d + row.before_n)}</span><span class="dh-arrow">➔</span><strong class="dh-after ${hoursOkAfter ? 'is-ok' : 'is-short'}">${proj.afterShifts} เวร</strong></div><div class="deficit-hrs-target">เป้า ${row.target_shifts} เวร (${proj.afterHours} ชม.)</div>${proj.addOt > 0 ? `<div class="dtier-ot-line"><span class="dtier-ot-inline">OT ${proj.addOt}</span></div>` : ''}`
      : `<div class="deficit-hrs-flow"><span class="dh-before">${row.before_hours}</span><span class="dh-arrow">➔</span><strong class="dh-after ${hoursOkAfter ? 'is-ok' : 'is-short'}">${proj.afterHours}</strong></div><div class="deficit-hrs-target">เกณฑ์ ${row.target_hours} ชม.</div>`;

    const chipsHtml = hasChips
      ? row.proposed_shifts.map(sh => {
        const key = `${row.staff_id}_${sh.work_date}`;
        const chipState = chipStateMap[key] || {
          shift_code: sh.shift_code, enabled: true, hours: sh.hours || 12,
          is_overtime: Boolean(sh.is_overtime), is_partial_shift: Boolean(sh.is_partial_shift),
          assigned_zone: sh.assigned_zone || ''
        };
        const activeCls = (isRowChecked && chipState.enabled) ? 'is-on' : 'is-off';
        const isPartial = Boolean(chipState.is_partial_shift || sh.is_partial_shift);
        const isOt = Boolean(chipState.is_overtime);
        const shiftCls = isPartial ? 'is-partial' : (chipState.shift_code === 'N' ? 'is-n' : 'is-d');
        const codeLabel = isPartial ? (chipState.assigned_zone || `D${chipState.hours || sh.hours}`) : chipState.shift_code;
        const timeTxt = isPartial && (chipState.custom_start_time || sh.custom_start_time)
          ? ` (${chipState.custom_start_time || sh.custom_start_time}–${chipState.custom_end_time || sh.custom_end_time} น.)`
          : '';
        const otHint = isOt ? ' [OT ในกรอบวอร์ด]' : '';
        const tip = `${deps.formatDMY(sh.work_date)} • กะ ${codeLabel}${otHint}${timeTxt} • ${sh.reason_th || ''}`;
        const otBadgeBtn = isPartial ? '' : `<button type="button" class="dsc-ot-btn ${isOt ? 'is-ot-on' : ''}" data-chip-ot="${esc(key)}" title="คลิกเพื่อสลับสถานะเวรปกติ ↔ เวร OT ในกรอบวอร์ด">${isOt ? 'OT' : 'ปกติ'}</button>`;
        return `<span class="deficit-shift-chip ${shiftCls} ${isOt ? 'has-ot' : ''} ${activeCls}" title="${esc(tip)}"><button type="button" class="dsc-toggle" data-chip-toggle="${esc(key)}"><span class="dsc-date">${esc(formatShortDate(sh.work_date))}</span><strong class="dsc-code">${esc(codeLabel)}</strong></button>${isTierMode ? otBadgeBtn : ''}${(row.is_day_only || isPartial) ? '' : `<button type="button" class="dsc-flip" data-chip-flip="${esc(key)}" title="สลับกะ D ↔ N">⇄</button>`}</span>`;
      }).join('')
      : (row.skipped_by_headcount_policy
        ? '<span class="deficit-ok-note">ข้ามตามนโยบายไม่นับอัตรากำลัง (จัดมือเอง)</span>'
        : (row.shifts_needed > 0
          ? `<span class="deficit-empty-note">${esc(row.unfilled_reason || 'ไม่พบวันว่างที่ผ่านกฎความปลอดภัยและโควตาแผนก')}</span>`
          : '<span class="deficit-ok-note">ครบตามโควตาเป้าหมายแล้ว</span>'));

    const unfilledNote = (row.unfilled_shifts_count > 0 && hasChips)
      ? `<div class="deficit-unfilled-warn">เติมได้ไม่ถึงเพดานอีก ${row.unfilled_shifts_count} กะ (${esc(row.unfilled_reason)})</div>`
      : '';

    return `
      <tr class="${row.shifts_needed > 0 ? 'is-deficit-row' : 'is-ok-row'} ${!isRowChecked && hasChips ? 'is-unchecked' : ''}">
        <td class="u-text-align-center-91a8"><input type="checkbox" class="deficit-row-check" data-staff-check="${esc(row.staff_id)}" ${isRowChecked ? 'checked' : ''} ${hasChips ? '' : 'disabled'} /></td>
        <td>
          <div class="deficit-staff-name"><span class="deficit-role-tag ${roleCls}">${esc(row.staff_type)}</span><strong>${esc(row.full_name)}</strong>${window.SmartNurseUI?.renderClinicalLadderIconHtml?.(row.clinical_ladder, 13, 'head-nurse-crown-mark') || ''}</div>
          <div class="deficit-staff-sub"><span>${esc(window.SmartNurseUI?.getClinicalLadderShortLabel?.(row.clinical_ladder) || row.clinical_ladder || '')}${reqTier ? ` • D:${reqTier.request_count_d} N:${reqTier.request_count_n} OFF:${reqTier.request_count_off}` : ''}${row.pending_hours_counted > 0 ? ` • ค้างอนุมัติ +${row.pending_hours_counted} ชม.` : ''}</span>${tierPillHtml}</div>
          ${leaveSubHtml}
        </td>
        <td class="u-text-align-center-91a8"><input type="checkbox" class="deficit-dayonly-check" data-dayonly-staff="${esc(row.staff_id)}" ${dayOnlySet.has(row.staff_id) || row.is_day_only ? 'checked' : ''} title="ติ๊กเพื่อให้ระบบเติมเฉพาะเวรเช้า D เท่านั้น และยกเว้นเกณฑ์สมดุล D:N" /></td>
        <td class="u-text-align-center-91a8"><div class="deficit-hist-val">${esc(histText)}</div>${compTag}</td>
        <td class="u-text-align-center-91a8">${hoursColHtml}</td>
        <td class="u-text-align-center-91a8"><div class="deficit-dn-flow"><span>${row.before_d}:${row.before_n}</span><span class="deficit-dn-pill ${beforeBadge.cls}">${esc(beforeBadge.text)}</span><span class="dh-arrow">➔</span><strong>${proj.afterD}:${proj.afterN}</strong><span class="deficit-dn-pill ${afterBadge.cls}">${esc(afterBadge.text)}</span></div></td>
        <td><div class="deficit-chips-wrap">${chipsHtml}</div>${unfilledNote}</td>
      </tr>
    `;
  }

  function renderPreviewUI() {
    updateTierPanelVisibility();
    const esc = deps.esc;
    const previewData = lastPreview;
    const kpiEl = document.getElementById('deficit-kpi-strip');
    const tbody = document.getElementById('deficit-preview-tbody');
    const subEl = document.getElementById('deficit-modal-subtitle');
    const capNoteEl = document.getElementById('deficit-tier-capacity-note');
    const warnEl = document.getElementById('deficit-horizon-warn');
    const applyBtn = document.getElementById('btn-deficit-apply');
    const undoBtn = document.getElementById('btn-deficit-undo');
    const selectAllEl = document.getElementById('deficit-select-all');
    const safetyNoteEl = document.querySelector('#modal-deficit-autofill .deficit-safety-note');
    if (!previewData || !kpiEl || !tbody) return;

    const { onlyShortfall } = getControlValues();
    const rtPol = getRuntimePolicy();
    const isTierMode = previewData.options?.target_mode === 'FAIR_REQUEST_TIERS';
    const idealSpread = Number(previewData.options?.ideal_dn_spread ?? rtPol?.fairness?.idealMaxDnDiff ?? POLICY_DEFAULTS.FAIRNESS_IDEAL_MAX_DN_DIFF);
    const maxSpread = Number(previewData.options?.max_dn_spread ?? rtPol?.fairness?.hardMaxDnDiff ?? POLICY_DEFAULTS.FAIRNESS_HARD_MAX_DN_DIFF);
    const baseMinShifts = Number(previewData.tier_overview?.base_min_shifts || Math.round((previewData.standard_monthly_hours || 0) / 12));

    if (subEl) {
      const nextSub = `${previewData.unit?.unit_name || ''} • เดือน ${deps.formatThaiMonthLabel(previewData.month)} (${previewData.days_in_month} วัน • หยุด ส-อา/นักขัตฤกษ์ ${previewData.weekend_and_holiday_count} วัน • วันทำการ ${previewData.standard_workdays} วัน × ${previewData.std_hours_per_day} ชม. = เกณฑ์พื้นฐาน ${previewData.standard_monthly_hours} ชม. / ~${baseMinShifts} เวร)`;
      if (subEl.textContent !== nextSub) subEl.textContent = nextSub;
    }

    const selectedPlacements = collectSelectedPlacements();
    const selD = selectedPlacements.filter(x => x.shift_code === 'D' && !x.is_partial_shift).length;
    const selN = selectedPlacements.filter(x => x.shift_code === 'N').length;
    const selOt = selectedPlacements.filter(x => x.is_overtime).length;
    const selReg = selectedPlacements.length - selOt;
    const selPartial = selectedPlacements.filter(x => x.is_partial_shift).length;
    const selHours = Math.round(selectedPlacements.reduce((acc, x) => acc + Number(x.hours || 12), 0) * 100) / 100;

    if (capNoteEl && previewData.tier_overview?.ward_capacity) {
      const wardCap = previewData.tier_overview.ward_capacity;
      const statusCls = wardCap.fit_status === 'BELOW_MIN' ? '#b45309' : (wardCap.fit_status === 'ABOVE_MAX' ? '#0369a1' : '#15803d');
      const roleNotes = [];
      if (wardCap.rn_staff_count > 0) {
        roleNotes.push(wardCap.rn_ot_pool_slots === 0
          ? `RN มี ${wardCap.rn_staff_count} คน แต่โควตาวอร์ดรับได้สูงสุด ${wardCap.ward_max_rn_slots} กะ/เดือน (เฉลี่ย ${wardCap.rn_avg_max_shifts} เวร/คน ≤ ขั้นต่ำ ${baseMinShifts} เวร จึงไม่มีสล็อต OT เหลือในกรอบวอร์ด เว้นแต่เพิ่มโควตากะ RN [+])`
          : `RN มีสล็อต OT ในกรอบวอร์ดสูงสุด ${wardCap.rn_ot_pool_slots} กะ`);
      }
      if (wardCap.pn_staff_count > 0) {
        roleNotes.push(wardCap.pn_ot_pool_slots === 0
          ? `PN มี ${wardCap.pn_staff_count} คน โควตาวอร์ด ${wardCap.ward_max_pn_slots} กะ/เดือน (เฉลี่ย ${wardCap.pn_avg_max_shifts} เวร/คน จึงไม่มีสล็อต OT เหลือ)`
          : `PN มีสล็อต OT ในกรอบวอร์ดสูงสุด ${wardCap.pn_ot_pool_slots} กะ`);
      }
      const existingAuto = Number(previewData.summary?.existing_autofill_cells_count || 0);
      const staleAutoWarn = existingAuto > 0
        ? ` • <span class="u-color-hex-dc2626-2056 u-font-weight-800-2b95">มีเวร ${esc(SYSTEM_NOTES.AUTO_FILL_PREFIX)} รอบเก่าค้างอยู่ ${existingAuto} ช่อง แนะนำกดปุ่ม "ยกเลิกเวรที่เติมอัตโนมัติ (Undo)" ด้านล่างก่อนคำนวณจัดใหม่</span>`
        : '';
      capNoteEl.innerHTML = `เกณฑ์ขั้นต่ำเดือนนี้ <strong>${baseMinShifts} เวร</strong> • เป้าหมาย Tier: <strong>RN ${wardCap.projected_rn_shifts}/${wardCap.ward_max_rn_slots} กะ</strong>, <strong>PN ${wardCap.projected_pn_shifts}/${wardCap.ward_max_pn_slots} กะ</strong> • <span style="color:${statusCls}; font-weight:700;">${esc(roleNotes.join(' | ') || wardCap.fit_label_th)}</span>${staleAutoWarn}`;
    }

    if (safetyNoteEl) {
      safetyNoteEl.textContent = isTierMode
        ? 'ประกันชั่วโมงขั้นต่ำทุกคนก่อนเกลี่ย OT ตาม Tier • เวร OT นับอยู่ในกรอบอัตรากำลังรายวันของวอร์ด (ไม่จัดคนล้นวอร์ด) • ห้าม ND / D≤3 / N≤3 / รวม≤5 เวรติด'
        : 'ลงตัวเป๊ะไม่เกินเกณฑ์เดือน (เติมกะสั้น D4/D8 เมื่อมีเศษ) • ล็อกช่องเดิม 100% • กฎเหล็ก ห้าม ND / D≤3 / N≤3 / รวม≤5 เวรติด';
    }
    if (warnEl) {
      const nextDisplay = (!canApplyNow && horizonMsg) ? 'block' : 'none';
      if (warnEl.style.display !== nextDisplay) warnEl.style.display = nextDisplay;
      if (nextDisplay === 'block') {
        const nextWarn = `⚠️ ${horizonMsg} (สามารถดูพรีวิวได้ แต่ยังไม่สามารถบันทึกทับลงตารางเดือนที่ยังไม่เปิดรอบได้)`;
        if (warnEl.textContent !== nextWarn) warnEl.textContent = nextWarn;
      }
    }

    const eligibleStaff = Array.isArray(previewData.eligible_staff)
      ? previewData.eligible_staff
      : (previewData.all_staff || []).filter(r => !r.skipped_by_headcount_policy && r.counts_in_shift_quota !== false);

    let liveImbalanced = 0; let liveResolved = 0; let liveMinMet = 0; let liveDeficitCount = 0;
    for (const row of eligibleStaff) {
      const proj = computeStaffLiveProjection(row);
      if (!row.is_day_only && Math.abs(proj.afterDiff) > maxSpread) liveImbalanced++;
      if (row.shifts_needed > 0) liveDeficitCount++;
      if (row.shifts_needed > 0 && proj.afterHours >= row.target_hours) liveResolved++;
      if (proj.afterHours >= resolveStaffMinHours(row, previewData.standard_monthly_hours)) liveMinMet++;
    }

    const nextKpiHtml = buildDeficitKpiHtml({
      p: previewData, isTierMode, baseMinShifts, liveMinMet, eligibleCount: eligibleStaff.length,
      selectedCount: selectedPlacements.length, selOt, selReg, selD, selN, selHours, selPartial,
      maxSpread, idealSpread, liveImbalanced, liveDeficitCount, liveResolved
    });
    if (nextKpiHtml !== lastKpiHtml) { kpiEl.innerHTML = nextKpiHtml; lastKpiHtml = nextKpiHtml; }

    const visibleRows = onlyShortfall ? eligibleStaff.filter(r => r.shifts_needed > 0) : eligibleStaff;
    if (selectAllEl) {
      const selectableRows = visibleRows.filter(r => (r.proposed_shifts || []).length > 0);
      selectAllEl.checked = selectableRows.length > 0 && selectableRows.every(r => staffEnabledMap[r.staff_id] !== false);
      selectAllEl.disabled = selectableRows.length === 0;
    }

    let nextTbodyHtml = '';
    if (visibleRows.length === 0) {
      const modeDesc = isTierMode ? 'โควตาเวรตามขั้นบันไดคำขอ' : (previewData.options.target_mode === 'QUOTA_SHIFTS' ? 'โควตากะปกติ' : `${previewData.standard_monthly_hours} ชม.`);
      nextTbodyHtml = `<tr><td colspan="7" class="u-text-align-center-91a8 u-padding-32px-16px-e548 u-color-hex-15803d-4a12 u-font-weight-600-eed0">บุคลากรทุกคนในแผนกนี้มีเวรครบตามเกณฑ์เป้าหมาย (${modeDesc}) แล้ว<div class="u-font-size-12px-6cb2 u-font-weight-400-7e3a u-color-hex-64748b-0640 u-margin-top-4px-96ad">หากต้องการตรวจดูสมดุลเวร D : N และยอดคำขอของทุกคน ให้เอาเครื่องหมาย "แสดงเฉพาะคนที่ต้องเติมกะ" ออก</div></td></tr>`;
    } else {
      nextTbodyHtml = visibleRows.map(row => buildDeficitPreviewRowHtml(row, { esc, isTierMode, idealSpread, maxSpread, baseMinShifts })).join('');
    }
    if (nextTbodyHtml !== lastTbodyHtml) { tbody.innerHTML = nextTbodyHtml; lastTbodyHtml = nextTbodyHtml; }

    if (applyBtn) {
      const nextDisabled = loading || !canApplyNow || selectedPlacements.length === 0;
      const otSuffix = selOt > 0 ? ` • รวม OT ${selOt} กะ` : '';
      const nextApplyTxt = selectedPlacements.length > 0 ? `ยืนยันเติมกะที่เลือก (${selectedPlacements.length} กะ${otSuffix} ➔ Draft)` : 'ไม่มีกะที่เลือกเติม';
      if (applyBtn.disabled !== nextDisabled) applyBtn.disabled = nextDisabled;
      if (applyBtn.textContent !== nextApplyTxt) applyBtn.textContent = nextApplyTxt;
    }
    if (undoBtn) {
      const existingAuto = Number(previewData.summary?.existing_autofill_cells_count || 0);
      const nextUndoDisp = existingAuto > 0 ? 'inline-flex' : 'none';
      const nextUndoTxt = `ยกเลิกเวรที่เติมอัตโนมัติ (Undo ${existingAuto} ช่อง)`;
      if (undoBtn.style.display !== nextUndoDisp) undoBtn.style.display = nextUndoDisp;
      if (undoBtn.textContent !== nextUndoTxt) undoBtn.textContent = nextUndoTxt;
      if (undoBtn.disabled !== loading) undoBtn.disabled = loading;
    }
  }

  async function fetchPreview({ persistDayOnly = false, autoFitWardQuota = false } = {}) {
    if (!deps) return;
    const appState = deps.getState();
    const unitId = appState.currentUnitId;
    const monthStr = appState.currentMonth;
    if (!unitId || !monthStr) {
      deps.showToast('กรุณาเลือกแผนกและเดือนที่ต้องการตรวจสอบก่อน', 'error');
      return;
    }

    updateTierPanelVisibility();
    const reqSeq = ++previewRequestSeq;
    loading = true;
    const tbody = document.getElementById('deficit-preview-tbody');
    const tableWrap = document.querySelector('#modal-deficit-autofill .deficit-table-wrap');
    const recalcBtn = document.getElementById('btn-deficit-recalc');
    const prevScrollTop = tableWrap ? tableWrap.scrollTop : 0;

    if (!lastPreview && tbody) {
      lastTbodyHtml = '';
      tbody.innerHTML = '<tr><td colspan="7" class="u-text-align-center-91a8 u-padding-28px-6091 u-color-hex-64748b-0640">กำลังวิเคราะห์ยอดการขอเวร วันลาตามสิทธิ์ ขั้นบันได OT และสมดุล D:N...</td></tr>';
    }

    const slowTimer = setTimeout(() => {
      if (reqSeq !== previewRequestSeq || !loading) return;
      if (recalcBtn) {
        recalcBtn.disabled = true;
        recalcBtn.textContent = 'กำลังคำนวณ...';
      }
    }, 300);

    try {
      const { targetMode, maxDnSpread, respectPendingRequests, tierPolicy } = getControlValues();
      const payload = {
        unitId,
        month: monthStr,
        targetMode,
        maxDnSpread,
        respectPendingRequests,
        tierPolicy,
        autoFitWardQuota: Boolean(autoFitWardQuota)
      };
      if (persistDayOnly) {
        payload.dayOnlyStaffIds = Array.from(dayOnlySet);
        payload.persistDayOnly = true;
      }

      const res = await deps.api('/api/roster/deficit-fill/preview', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (reqSeq !== previewRequestSeq) return;
      lastPreview = res.preview;
      canApplyNow = res.canApply !== false;
      horizonMsg = res.horizon?.valid === false ? (res.horizon?.message || '') : '';
      if (autoFitWardQuota && lastPreview?.options?.tier_policy) {
        hydrateTierInputsFromPolicy(lastPreview.options.tier_policy);
        const fittedTiers = lastPreview.options.tier_policy.tiers || [];
        deps.showToast(
          `เกลี่ยเพดานพอดีกรอบวอร์ดแล้ว: ${fittedTiers.map(t => `${t.target_shifts} เวร`).join(' / ')}`,
          'success'
        );
      }
      hydrateInteractiveStateFromPreview(lastPreview);
    } catch (err) {
      if (reqSeq !== previewRequestSeq) return;
      if (!lastPreview && tbody) {
        lastTbodyHtml = '';
        tbody.innerHTML = `<tr><td colspan="7" class="u-text-align-center-91a8 u-padding-24px-ddaf u-color-hex-dc2626-2056">เกิดข้อผิดพลาด: ${deps.esc(err.message)}</td></tr>`;
      }
      deps.showToast(`⛔ ${err.message}`, 'error');
    } finally {
      clearTimeout(slowTimer);
      if (reqSeq !== previewRequestSeq) return;
      loading = false;
      if (recalcBtn) {
        if (recalcBtn.disabled) recalcBtn.disabled = false;
        if (recalcBtn.textContent !== 'คำนวณใหม่') recalcBtn.textContent = 'คำนวณใหม่';
      }
      if (lastPreview) {
        renderPreviewUI();
        if (tableWrap) tableWrap.scrollTop = prevScrollTop;
      }
    }
  }

  async function handleSaveDefaultTierPolicy() {
    if (!deps || loading) return;
    const btn = document.getElementById('btn-tier-save-default');
    const policy = readTierPolicyFromInputs();
    if (btn) btn.disabled = true;
    try {
      const res = await deps.api('/api/roster/deficit-fill/tier-policy', {
        method: 'PUT',
        body: JSON.stringify({ policy })
      });
      const appState = deps.getState();
      if (appState && res.policy) appState.fairTierPolicy = res.policy;
      hydrateTierInputsFromPolicy(res.policy);
      deps.showToast('บันทึกค่าเริ่มต้นขั้นบันไดการขอเวรเรียบร้อยแล้ว', 'success');
      fetchPreview();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleApply() {
    if (!deps || !lastPreview || loading) return;
    const placements = collectSelectedPlacements();
    if (placements.length === 0) {
      deps.showToast('กรุณาเลือกอย่างน้อย 1 กะที่ต้องการเติมลงตาราง', 'error');
      return;
    }
    const appState = deps.getState();
    const applyBtn = document.getElementById('btn-deficit-apply');
    loading = true;
    if (applyBtn) {
      applyBtn.disabled = true;
      applyBtn.textContent = 'กำลังบันทึกกะลงตาราง...';
    }

    try {
      const res = await deps.api('/api/roster/deficit-fill/apply', {
        method: 'POST',
        body: JSON.stringify({
          unitId: appState.currentUnitId,
          month: appState.currentMonth,
          placements,
          dayOnlyStaffIds: Array.from(dayOnlySet)
        })
      });

      const applyResult = res.result || {};
      const otCount = (applyResult.appliedItems || []).filter(x => x.is_overtime).length;
      const parts = [`เติมกะลงตาราง Draft สำเร็จ ${applyResult.appliedCount || 0} กะ${otCount > 0 ? ` (เป็น OT ในกรอบวอร์ด ${otCount} กะ)` : ''}`];
      if (applyResult.skippedOccupiedCount > 0) parts.push(`ข้ามช่องที่มีเวรเดิม ${applyResult.skippedOccupiedCount} ช่อง`);
      if (applyResult.skippedRuleConflictCount > 0) parts.push(`ข้ามช่องที่ติดกฎความปลอดภัย/โควตา ${applyResult.skippedRuleConflictCount} ช่อง`);

      deps.showToast(parts.join(' • '), applyResult.skippedRuleConflictCount > 0 ? 'warn' : 'success');
      if (typeof deps.onRosterUpdated === 'function') {
        deps.onRosterUpdated(res);
      }
      closeModal();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    } finally {
      loading = false;
      if (lastPreview) renderPreviewUI();
    }
  }

  function openUndoConfirmDialog({ monthLabel, count }) {
    return new Promise((resolve) => {
      const modal = document.getElementById('modal-deficit-undo-confirm');
      const subEl = document.getElementById('deficit-undo-modal-sub');
      const descEl = document.getElementById('deficit-undo-modal-desc');
      const confirmBtn = document.getElementById('btn-confirm-deficit-undo-modal');
      const closeBtn = document.getElementById('btn-close-deficit-undo-modal');
      if (!modal || !confirmBtn) {
        resolve(false);
        return;
      }
      if (subEl) subEl.textContent = `ประจำเดือน ${monthLabel}`;
      if (descEl) {
        descEl.innerHTML = `ต้องการล้างเฉพาะเวรที่ระบบเติมอัตโนมัติ (<strong>${deps.esc(SYSTEM_NOTES.AUTO_FILL_PREFIX)}</strong>) จำนวน <strong>${count} ช่อง</strong> ในเดือน <strong>${deps.esc(monthLabel)}</strong> ใช่หรือไม่?`;
      }
      confirmBtn.textContent = `ยืนยันล้าง ${count} ช่อง`;

      const cleanup = (ans) => {
        modal.style.display = 'none';
        confirmBtn.removeEventListener('click', onYes);
        closeBtn?.removeEventListener('click', onNo);
        modal.removeEventListener('click', onBackdrop);
        document.removeEventListener('keydown', onEsc);
        resolve(ans);
      };
      const onYes = () => cleanup(true);
      const onNo = () => cleanup(false);
      const onBackdrop = (e) => { if (e.target === modal) cleanup(false); };
      const onEsc = (e) => { if (e.key === 'Escape') cleanup(false); };

      confirmBtn.addEventListener('click', onYes);
      closeBtn?.addEventListener('click', onNo);
      modal.addEventListener('click', onBackdrop);
      document.addEventListener('keydown', onEsc);
      modal.style.display = 'flex';
    });
  }

  async function handleUndo() {
    if (!deps || loading) return;
    const appState = deps.getState();
    const existingAuto = Number(lastPreview?.summary?.existing_autofill_cells_count || 0);
    if (existingAuto <= 0) return;

    const ok = await openUndoConfirmDialog({
      monthLabel: deps.formatThaiMonthLabel(appState.currentMonth),
      count: existingAuto
    });
    if (!ok) return;

    loading = true;
    try {
      const res = await deps.api('/api/roster/deficit-fill/undo', {
        method: 'POST',
        body: JSON.stringify({
          unitId: appState.currentUnitId,
          month: appState.currentMonth
        })
      });
      deps.showToast(`ยกเลิกกะที่ระบบเติมอัตโนมัติเรียบร้อยแล้ว ${res.removedCount || 0} ช่อง`, 'success');
      if (typeof deps.onRosterUpdated === 'function') {
        deps.onRosterUpdated(res);
      }
      await fetchPreview();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    } finally {
      loading = false;
      if (lastPreview) renderPreviewUI();
    }
  }

  function openModal() {
    const modal = document.getElementById('modal-deficit-autofill');
    if (!modal) return;
    const appState = deps?.getState?.();
    if (!policyHydrated) {
      hydrateTierInputsFromPolicy(appState?.fairTierPolicy || getDefaultFairTierPolicy());
      policyHydrated = true;
    }
    updateTierPanelVisibility();
    if (!lastPreview || lastPreview.unit?.unit_id !== appState?.currentUnitId || lastPreview.month !== appState?.currentMonth) {
      lastPreview = null;
      lastKpiHtml = '';
      lastTbodyHtml = '';
    }
    modal.style.display = 'flex';
    fetchPreview();
  }

  function closeModal() {
    const modal = document.getElementById('modal-deficit-autofill');
    if (modal) modal.style.display = 'none';
  }

  function updateToolbarBadge(rosterData) {
    const badge = document.getElementById('deficit-staff-count-badge');
    const btn = document.getElementById('btn-open-deficit-autofill');
    if (!badge || !btn) return;
    const stdHours = Number(rosterData?.evaluation?.standardMonthlyHours || 0);
    const stats = Array.isArray(rosterData?.evaluation?.staffStats)
      ? rosterData.evaluation.staffStats
      : Object.values(rosterData?.evaluation?.staffStats || {});
    if (!stdHours || stats.length === 0) {
      badge.style.display = 'none';
      return;
    }
    const deficitCount = stats.filter(s => {
      const minHrs = resolveStaffMinHours(s, stdHours);
      return Number(s.total_hours || 0) < minHrs;
    }).length;
    badge.textContent = String(deficitCount);
    badge.style.display = deficitCount > 0 ? 'inline-flex' : 'none';
    btn.title = deficitCount > 0
      ? `พบบุคลากรชั่วโมงทำงานต่ำกว่าเกณฑ์ขั้นต่ำสุทธิ จำนวน ${deficitCount} คน — คลิกเพื่อเกลี่ยเวร & OT ตามขั้นบันไดคำขอและสมดุล D:N`
      : `บุคลากรทุกคนครบเกณฑ์ขั้นต่ำแล้ว — คลิกเพื่อเกลี่ยเวร OT ตามขั้นบันไดคำขอหรือตรวจสมดุล D:N`;
  }

  function bindEvents() {
    document.getElementById('btn-open-deficit-autofill')?.addEventListener('click', openModal);
    document.getElementById('btn-close-deficit-modal')?.addEventListener('click', closeModal);
    document.getElementById('btn-deficit-recalc')?.addEventListener('click', () => fetchPreview());
    document.getElementById('btn-deficit-apply')?.addEventListener('click', handleApply);
    document.getElementById('btn-deficit-undo')?.addEventListener('click', handleUndo);

    document.getElementById('deficit-target-mode')?.addEventListener('change', () => {
      updateTierPanelVisibility();
      fetchPreview();
    });
    document.getElementById('deficit-max-spread')?.addEventListener('change', () => fetchPreview());
    document.getElementById('deficit-respect-pending')?.addEventListener('change', () => fetchPreview());
    document.getElementById('deficit-only-shortfall')?.addEventListener('change', () => renderPreviewUI());

    // อีเวนต์สำหรับแผงขั้นบันไดการขอเวร (Fair-Request Tier Panel)
    ['tier1-max-req', 'tier2-max-req', 'tier1-target-shifts', 'tier2-target-shifts', 'tier3-target-shifts'].forEach(id => {
      const el = document.getElementById(id);
      el?.addEventListener('input', syncTierRangeLabels);
      el?.addEventListener('change', () => {
        syncTierRangeLabels();
        fetchPreview();
      });
    });
    document.getElementById('tier-deduct-leave')?.addEventListener('change', () => fetchPreview());
    document.getElementById('tier-auto-mark-ot')?.addEventListener('change', () => fetchPreview());
    document.getElementById('tier-allow-surge-ot')?.addEventListener('change', () => fetchPreview());
    document.getElementById('btn-tier-autofit')?.addEventListener('click', () => fetchPreview({ autoFitWardQuota: true }));
    document.getElementById('btn-tier-save-default')?.addEventListener('click', handleSaveDefaultTierPolicy);

    document.getElementById('deficit-select-all')?.addEventListener('change', (e) => {
      const checked = Boolean(e.target.checked);
      const { onlyShortfall } = getControlValues();
      const rows = onlyShortfall
        ? (lastPreview?.all_staff || []).filter(r => r.shifts_needed > 0)
        : (lastPreview?.all_staff || []);
      for (const r of rows) {
        if ((r.proposed_shifts || []).length > 0) {
          staffEnabledMap[r.staff_id] = checked;
        }
      }
      renderPreviewUI();
    });

    const modal = document.getElementById('modal-deficit-autofill');
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    const tbody = document.getElementById('deficit-preview-tbody');
    tbody?.addEventListener('change', (e) => {
      const rowChk = e.target.closest('.deficit-row-check');
      if (rowChk) {
        const sid = rowChk.dataset.staffCheck;
        if (sid) {
          staffEnabledMap[sid] = Boolean(rowChk.checked);
          renderPreviewUI();
        }
        return;
      }
      const dayOnlyChk = e.target.closest('.deficit-dayonly-check');
      if (dayOnlyChk) {
        const sid = dayOnlyChk.dataset.dayonlyStaff;
        if (sid) {
          if (dayOnlyChk.checked) dayOnlySet.add(sid);
          else dayOnlySet.delete(sid);
          fetchPreview({ persistDayOnly: true });
        }
      }
    });

    tbody?.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('[data-chip-toggle]');
      if (toggleBtn) {
        const key = toggleBtn.dataset.chipToggle;
        if (key && chipStateMap[key]) {
          chipStateMap[key].enabled = !chipStateMap[key].enabled;
          renderPreviewUI();
        }
        return;
      }
      const otBtn = e.target.closest('[data-chip-ot]');
      if (otBtn) {
        const key = otBtn.dataset.chipOt;
        if (key && chipStateMap[key]) {
          chipStateMap[key].is_overtime = !chipStateMap[key].is_overtime;
          chipStateMap[key].ot_in_quota = chipStateMap[key].is_overtime;
          chipStateMap[key].enabled = true;
          renderPreviewUI();
        }
        return;
      }
      const flipBtn = e.target.closest('[data-chip-flip]');
      if (flipBtn) {
        const key = flipBtn.dataset.chipFlip;
        if (key && chipStateMap[key]) {
          chipStateMap[key].shift_code = chipStateMap[key].shift_code === 'D' ? 'N' : 'D';
          chipStateMap[key].enabled = true;
          renderPreviewUI();
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal && modal.style.display !== 'none') {
        closeModal();
      }
    });
  }

  window.DeficitAutoFillModule = {
    init(moduleDeps) {
      deps = moduleDeps;
      if (!initialized) {
        bindEvents();
        initialized = true;
      }
    },
    openModal,
    closeModal,
    updateToolbarBadge
  };
})();
