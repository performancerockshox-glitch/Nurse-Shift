/**
 * Fair-Request Tiered Allocation & Leave-Adjusted Minimum Policy Service (SSOT)
 * ระบบคำนวณโควตาเวรและ OT อย่างยุติธรรมตามขั้นบันไดจำนวนวันที่ขอเวร (ขอน้อยได้มาก / ขอมากได้น้อย)
 *
 * กติกาหลัก:
 *  1. นับยอดคำขอรวม (Request Count) เฉพาะ D + N + OFF ที่เจ้าตัวขอหรือถูกล็อกไว้ก่อนเติมอัตโนมัติ (ไม่นับช่อง [Auto-Fill])
 *  2. กลุ่มไม่ขอเวรเลย (0 วัน) ยุบรวมในกลุ่มสูงสุดเดียวกับ 0–5 วัน (Tier 1)
 *  3. วันลาตามสิทธิ์ (หมวด LEAVE: V, TRN, EDU, SICK) ไม่นับเป็นโควตาวันที่ขอ แต่นำไปหักลดเกณฑ์ชั่วโมงขั้นต่ำรายบุคคล (วันละ 8 ชม.)
 *  4. คำนวณเวรเป้าหมายรายบุคคล = เวรขั้นต่ำสุทธิรายบุคคล + โบนัสเวรตาม Tier (ค่าเริ่มต้น 18 / 16 / 14 บนฐานขั้นต่ำ 13 เวร)
 *  5. รองรับ Auto-Fit เกลี่ยเพดาน Tier อัตโนมัติให้รวมพอดีกับกรอบอัตรากำลังของหอผู้ป่วยในเดือนนั้น
 */

const {
  EXPLICIT_LEAVE_CODES,
  REQUEST_TYPES,
  SETTING_KEYS,
  SYSTEM_DEFAULTS,
  isAutoFillNote,
  isStaffCountedInShiftQuota,
  computeMinShiftsFromHours,
  computePersonalMinimumMetrics
} = require('../config/rosterPolicy');
const { enumerateDateRange } = require('./rosterValidator');

function sanitizeFairTierPolicy(raw = {}) {
  const def = SYSTEM_DEFAULTS.DEFAULT_FAIR_TIER_POLICY;
  const src = raw && typeof raw === 'object' ? raw : {};

  const stepRaw = Number(src.tier_step_shifts);
  const tierStep = Number.isFinite(stepRaw)
    ? Math.min(6, Math.max(0, Math.round(stepRaw)))
    : def.tier_step_shifts;

  const rawMode = String(src.min_threshold_mode || def.min_threshold_mode).trim().toUpperCase();
  const minThresholdMode = rawMode === 'NET_HOURS_CEIL' ? 'NET_HOURS_CEIL' : 'NET_HOURS_ROUND';

  const deductLeave = src.deduct_leave_from_min_hours === undefined
    ? Boolean(def.deduct_leave_from_min_hours)
    : Boolean(src.deduct_leave_from_min_hours && src.deduct_leave_from_min_hours !== '0' && src.deduct_leave_from_min_hours !== 'false');

  const autoMarkOt = src.auto_mark_ot_above_min === undefined
    ? Boolean(def.auto_mark_ot_above_min)
    : Boolean(src.auto_mark_ot_above_min && src.auto_mark_ot_above_min !== '0' && src.auto_mark_ot_above_min !== 'false');

  const allowSurgeOt = src.allow_ot_above_ward_cap === undefined
    ? Boolean(def.allow_ot_above_ward_cap)
    : Boolean(src.allow_ot_above_ward_cap && src.allow_ot_above_ward_cap !== '0' && src.allow_ot_above_ward_cap !== 'false');

  const inTiers = Array.isArray(src.tiers) && src.tiers.length >= 3 ? src.tiers : def.tiers;
  const t1Max = Math.min(20, Math.max(0, Math.round(Number(inTiers[0]?.max_req ?? 5) || 5)));
  const t2Min = t1Max + 1;
  const t2Max = Math.min(28, Math.max(t2Min, Math.round(Number(inTiers[1]?.max_req ?? 10) || 10)));
  const t3Min = t2Max + 1;

  const clampTarget = (val, fallback) => {
    const numVal = Number(val);
    if (!Number.isFinite(numVal)) return fallback;
    return Math.min(26, Math.max(1, Math.round(numVal)));
  };

  const t1Target = clampTarget(inTiers[0]?.target_shifts, def.tiers[0].target_shifts);
  const t2Target = clampTarget(inTiers[1]?.target_shifts, def.tiers[1].target_shifts);
  const t3Target = clampTarget(inTiers[2]?.target_shifts, def.tiers[2].target_shifts);

  const tiers = [
    {
      tier_id: 'TIER_1',
      tier_index: 1,
      label_th: `ขอน้อย (0–${t1Max} วัน)`,
      min_req: 0,
      max_req: t1Max,
      target_shifts: t1Target
    },
    {
      tier_id: 'TIER_2',
      tier_index: 2,
      label_th: `ขอปานกลาง (${t2Min}–${t2Max} วัน)`,
      min_req: t2Min,
      max_req: t2Max,
      target_shifts: t2Target
    },
    {
      tier_id: 'TIER_3',
      tier_index: 3,
      label_th: `ขอมาก (${t3Min}+ วัน)`,
      min_req: t3Min,
      max_req: 99,
      target_shifts: t3Target
    }
  ];

  return {
    tiers,
    tier_step_shifts: tierStep,
    min_threshold_mode: minThresholdMode,
    deduct_leave_from_min_hours: deductLeave,
    auto_mark_ot_above_min: autoMarkOt,
    allow_ot_above_ward_cap: allowSurgeOt
  };
}

function loadFairTierPolicy(storage) {
  try {
    if (!storage || typeof storage.getSettingsMap !== 'function') {
      return sanitizeFairTierPolicy({});
    }
    const map = storage.getSettingsMap();
    const raw = map?.[SETTING_KEYS.FAIR_TIER_POLICY];
    if (!raw) return sanitizeFairTierPolicy({});
    return sanitizeFairTierPolicy(JSON.parse(raw));
  } catch {
    return sanitizeFairTierPolicy({});
  }
}

function saveFairTierPolicy(storage, patch = {}) {
  const current = loadFairTierPolicy(storage);
  const merged = sanitizeFairTierPolicy({ ...current, ...(patch || {}) });
  if (storage && typeof storage.setSetting === 'function') {
    storage.setSetting(
      SETTING_KEYS.FAIR_TIER_POLICY,
      JSON.stringify(merged),
      'นโยบายเกลี่ยเวรและ OT ตามขั้นบันไดการขอเวร (Fair-Request Tier Policy)'
    );
  }
  return merged;
}

function matchRequestTier(requestCount, tiers) {
  const cnt = Math.max(0, Number(requestCount || 0));
  for (const t of tiers) {
    if (cnt >= t.min_req && cnt <= t.max_req) return t;
  }
  return tiers[tiers.length - 1];
}

/**
 * วิเคราะห์ยอดการขอเวร (D + N + OFF), วันลาตามสิทธิ์ (V/TRN/EDU/SICK)
 * และคำนวณเป้าหมายจำนวนเวรรวม + เวร OT ของบุคลากรแต่ละคนในเดือนนั้น
 */
function analyzeStaffRequestsAndTierTargets({
  staffList = [],
  days = [],
  unitRosterEntries = [],
  allUnitSwaps = [],
  shiftMap = {},
  standardMonthlyHours = 0,
  stdHoursPerDay = 8,
  dailyQuotaByDate = {},
  respectPendingRequests = true,
  tierPolicy = null,
  autoFitWardQuota = false,
  shiftHeadcountPolicy = null
}) {
  const pol = sanitizeFairTierPolicy(tierPolicy || {});
  const monthStart = days[0] || '';
  const monthEnd = days[days.length - 1] || '';
  const validDaySet = new Set(days);
  const countedStaffList = staffList.filter(s => isStaffCountedInShiftQuota(s, shiftHeadcountPolicy));
  const nonHeadcountRnCount = staffList.filter(s => s.staff_type === 'RN' && !isStaffCountedInShiftQuota(s, shiftHeadcountPolicy)).length;
  const nonHeadcountPnCount = staffList.filter(s => s.staff_type === 'PN' && !isStaffCountedInShiftQuota(s, shiftHeadcountPolicy)).length;

  const isLeaveCode = (code) => {
    const upperCode = String(code || '').trim().toUpperCase();
    if (!upperCode) return false;
    if (EXPLICIT_LEAVE_CODES.has(upperCode)) return true;
    return String(shiftMap?.[upperCode]?.shift_category || '').toUpperCase() === 'LEAVE';
  };

  // 1. รวบรวมวันที่ขอ (D, N, OFF) และวันลาตามสิทธิ์ (LEAVE) รายบุคคล (ไม่นับช่อง [Auto-Fill])
  const rawTrackByStaff = {};
  for (const st of staffList) {
    rawTrackByStaff[st.staff_id] = {
      reqD: new Set(),
      reqN: new Set(),
      reqOff: new Set(),
      leaveDates: new Set(),
      lockedOffLikeDates: new Set(),
      lockedWorkCount: 0
    };
  }

  for (const r of (unitRosterEntries || [])) {
    const trackRec = rawTrackByStaff[r.staff_id];
    if (!trackRec || !validDaySet.has(r.work_date)) continue;
    if (isAutoFillNote(r.note)) continue;

    const code = String(r.shift_code || '').trim().toUpperCase();
    if (!code) continue;

    if (isLeaveCode(code)) {
      trackRec.leaveDates.add(r.work_date);
      trackRec.lockedOffLikeDates.add(r.work_date);
    } else if (code === 'D') {
      trackRec.reqD.add(r.work_date);
      trackRec.lockedWorkCount++;
    } else if (code === 'N') {
      trackRec.reqN.add(r.work_date);
      trackRec.lockedWorkCount++;
    } else if (code === 'OFF') {
      trackRec.reqOff.add(r.work_date);
      trackRec.lockedOffLikeDates.add(r.work_date);
    }
  }

  // รวมคำขอจากตาราง nurse_shift_swap_requests (APPROVED + PENDING เมื่อเปิด respectPendingRequests)
  for (const sw of (allUnitSwaps || [])) {
    const trackRec = rawTrackByStaff[sw.requester_staff_id];
    if (!trackRec) continue;
    const stStatus = String(sw.status || '').toUpperCase();
    const shouldInclude = stStatus === 'APPROVED' || (respectPendingRequests && stStatus === 'PENDING');
    if (!shouldInclude) continue;

    if (sw.request_type === REQUEST_TYPES.SHIFT_BOOKING) {
      const dayItem = String(sw.requester_date || '').slice(0, 10);
      const shiftCodeVal = String(sw.requester_shift_code || '').trim().toUpperCase();
      if (!validDaySet.has(dayItem) || trackRec.leaveDates.has(dayItem)) continue;
      if (shiftCodeVal === 'D') trackRec.reqD.add(dayItem);
      else if (shiftCodeVal === 'N') trackRec.reqN.add(dayItem);
    } else if (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
      const shiftCodeVal = String(sw.requester_shift_code || 'OFF').trim().toUpperCase();
      const range = enumerateDateRange(sw.requester_date, sw.requester_end_date || sw.requester_date);
      for (const d of range) {
        if (!validDaySet.has(d)) continue;
        if (isLeaveCode(shiftCodeVal)) {
          trackRec.leaveDates.add(d);
          trackRec.lockedOffLikeDates.add(d);
          trackRec.reqD.delete(d);
          trackRec.reqN.delete(d);
          trackRec.reqOff.delete(d);
        } else if (shiftCodeVal === 'OFF' && !trackRec.leaveDates.has(d)) {
          trackRec.reqOff.add(d);
          if (stStatus === 'PENDING' && respectPendingRequests) {
            trackRec.lockedOffLikeDates.add(d);
          }
        }
      }
    }
  }

  const baseMinShifts = computeMinShiftsFromHours(standardMonthlyHours, pol.min_threshold_mode);

  // เตรียมข้อมูลพื้นฐานรายคนก่อนคำนวณเป้าหมายจาก Tier
  const basePerStaff = {};
  for (const st of staffList) {
    const trackRec = rawTrackByStaff[st.staff_id];
    for (const ld of trackRec.leaveDates) {
      trackRec.reqD.delete(ld);
      trackRec.reqN.delete(ld);
      trackRec.reqOff.delete(ld);
    }
    const uniqueReqSet = new Set([...trackRec.reqD, ...trackRec.reqN, ...trackRec.reqOff]);
    const leaveDays = trackRec.leaveDates.size;
    const minMetrics = computePersonalMinimumMetrics({
      standardMonthlyHours,
      stdHoursPerDay,
      leaveDaysCount: leaveDays,
      deductLeave: pol.deduct_leave_from_min_hours,
      minThresholdMode: pol.min_threshold_mode
    });
    const maxPossibleWorkShifts = Math.max(0, days.length - trackRec.lockedOffLikeDates.size);
    const personalMinShifts = Math.min(maxPossibleWorkShifts, minMetrics.personalMinShifts);

    basePerStaff[st.staff_id] = {
      staff: st,
      request_count_total: uniqueReqSet.size,
      request_count_d: trackRec.reqD.size,
      request_count_n: trackRec.reqN.size,
      request_count_off: trackRec.reqOff.size,
      leave_days: leaveDays,
      leave_deduction_hours: minMetrics.leaveDeductionHours,
      personal_min_hours: minMetrics.personalMinHours,
      personal_min_shifts: personalMinShifts,
      max_possible_work_shifts: maxPossibleWorkShifts
    };
  }

  // 2. คำนวณกรอบอัตรากำลังรวมทั้งเดือนของหอผู้ป่วยแยกสาย RN / PN
  let wardMinRnSlots = 0;
  let wardMaxRnSlots = 0;
  let wardMinPnSlots = 0;
  let wardMaxPnSlots = 0;
  for (const dStr of days) {
    const dailyQuota = dailyQuotaByDate[dStr];
    if (!dailyQuota) continue;
    wardMinRnSlots += Number(dailyQuota.effectiveMinRnD || 0) + Number(dailyQuota.effectiveMinRnN || 0);
    wardMaxRnSlots += Number(dailyQuota.effectiveMaxRnD || 0) + Number(dailyQuota.effectiveMaxRnN || 0);
    wardMinPnSlots += Number(dailyQuota.effectiveMinPnD || 0) + Number(dailyQuota.effectiveMinPnN || 0);
    wardMaxPnSlots += Number(dailyQuota.effectiveMaxPnD || 0) + Number(dailyQuota.effectiveMaxPnN || 0);
  }
  const wardMinTotalSlots = wardMinRnSlots + wardMinPnSlots;
  const wardMaxTotalSlots = wardMaxRnSlots + wardMaxPnSlots;

  // ฟังก์ชันคำนวณเวรเป้าหมายของแต่ละคนจากชุด Tier ที่กำหนด
  const projectWithTiers = (candidateTiers) => {
    const map = {};
    let sumRn = 0;
    let sumPn = 0;
    const tierStaffCounts = { TIER_1: 0, TIER_2: 0, TIER_3: 0 };

    for (const st of staffList) {
      const b = basePerStaff[st.staff_id];
      const countsInQuota = isStaffCountedInShiftQuota(st, shiftHeadcountPolicy);
      const matched = matchRequestTier(b.request_count_total, candidateTiers);
      if (countsInQuota) {
        tierStaffCounts[matched.tier_id] = (tierStaffCounts[matched.tier_id] || 0) + 1;
      }

      // บุคลากรที่ไม่นับเป็นอัตรากำลัง (Supernumerary) จะไม่รับโบนัส Tier OT เพื่อไม่ให้ได้ OT ฟรีเกินกรอบวอร์ด
      const tierBonusShifts = countsInQuota ? Math.max(0, matched.target_shifts - baseMinShifts) : 0;
      const rawTargetShifts = b.personal_min_shifts + tierBonusShifts;
      const targetShifts = Math.min(b.max_possible_work_shifts, Math.max(b.personal_min_shifts, rawTargetShifts));
      const expectedOtShifts = countsInQuota ? Math.max(0, targetShifts - b.personal_min_shifts) : 0;

      map[st.staff_id] = {
        ...b,
        counts_in_shift_quota: countsInQuota,
        tier_id: matched.tier_id,
        tier_index: matched.tier_index,
        tier_label_th: matched.label_th,
        tier_base_target_shifts: countsInQuota ? matched.target_shifts : b.personal_min_shifts,
        tier_bonus_shifts: tierBonusShifts,
        target_shifts: targetShifts,
        target_hours: targetShifts * 12,
        expected_ot_shifts: expectedOtShifts
      };
      if (countsInQuota) {
        if (st.staff_type === 'RN') sumRn += targetShifts;
        else sumPn += targetShifts;
      }
    }

    return {
      byStaffId: map,
      tierStaffCounts,
      projectedRnShifts: sumRn,
      projectedPnShifts: sumPn,
      projectedTotalShifts: sumRn + sumPn
    };
  };

  // 3. กรณีสั่ง Auto-Fit เพดาน Tier ให้พอดีกับกรอบอัตรากำลังวอร์ดโดยรักษาระยะห่างขั้นบันได (tier_step_shifts)
  let effectiveTiers = pol.tiers.map(t => ({ ...t }));
  if (autoFitWardQuota && staffList.length > 0 && wardMaxTotalSlots > 0) {
    const step = pol.tier_step_shifts;
    const minT1 = Math.max(baseMinShifts, baseMinShifts + 2 * step);
    const maxT1 = Math.min(26, Math.max(minT1, days.length - 4));
    let bestTiers = effectiveTiers;
    let bestCost = Infinity;

    for (let t1 = Math.max(1, baseMinShifts); t1 <= maxT1; t1++) {
      const t2 = Math.max(baseMinShifts, t1 - step);
      const t3 = Math.max(baseMinShifts, t1 - 2 * step);
      const trial = effectiveTiers.map((orig, idx) => ({
        ...orig,
        target_shifts: idx === 0 ? t1 : (idx === 1 ? t2 : t3)
      }));
      const sim = projectWithTiers(trial);
      // เป้าหมาย: ให้ใกล้เคียงกรอบสูงสุดปกติของวอร์ด (wardMaxTotalSlots) โดยไม่ล้นเกินกรอบ และไม่ต่ำกว่า wardMinTotalSlots
      const diffFromMax = wardMaxTotalSlots - sim.projectedTotalShifts;
      let cost = Math.abs(diffFromMax);
      if (sim.projectedTotalShifts > wardMaxTotalSlots) {
        cost += (sim.projectedTotalShifts - wardMaxTotalSlots) * 3.5; // ลงโทษกรณีตั้งเพดานรวมล้นกรอบวอร์ด
      } else if (sim.projectedTotalShifts < wardMinTotalSlots) {
        cost += (wardMinTotalSlots - sim.projectedTotalShifts) * 2.5; // ลงโทษกรณีต่ำกว่าขั้นต่ำวอร์ด
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestTiers = trial;
      }
    }
    effectiveTiers = bestTiers;
  }

  const projected = projectWithTiers(effectiveTiers);

  let fitStatus = 'IN_RANGE';
  let fitLabelTh = 'สมดุลพอดีในกรอบอัตรากำลังวอร์ด';
  if (projected.projectedTotalShifts < wardMinTotalSlots) {
    fitStatus = 'BELOW_MIN';
    fitLabelTh = `ต่ำกว่ากรอบขั้นต่ำวอร์ด ${wardMinTotalSlots - projected.projectedTotalShifts} กะ`;
  } else if (projected.projectedTotalShifts > wardMaxTotalSlots) {
    fitStatus = 'ABOVE_MAX';
    fitLabelTh = `เพดานรวมสูงกว่ากรอบวอร์ด ${projected.projectedTotalShifts - wardMaxTotalSlots} กะ (ระบบจะตัดจบไม่ให้จัดล้นกรอบรายวัน)`;
  }

  const rnStaffCount = countedStaffList.filter(s => s.staff_type === 'RN').length;
  const pnStaffCount = countedStaffList.length - rnStaffCount;
  const rnAvgMaxShifts = rnStaffCount > 0 ? Math.round((wardMaxRnSlots / rnStaffCount) * 10) / 10 : 0;
  const pnAvgMaxShifts = pnStaffCount > 0 ? Math.round((wardMaxPnSlots / pnStaffCount) * 10) / 10 : 0;

  return {
    policy: {
      ...pol,
      tiers: effectiveTiers
    },
    base_min_shifts: baseMinShifts,
    month_range: { start: monthStart, end: monthEnd },
    tier_staff_counts: projected.tier_staff_counts || projected.tierStaffCounts,
    ward_capacity: {
      rn_staff_count: rnStaffCount,
      pn_staff_count: pnStaffCount,
      non_headcount_rn_count: nonHeadcountRnCount,
      non_headcount_pn_count: nonHeadcountPnCount,
      rn_avg_max_shifts: rnAvgMaxShifts,
      pn_avg_max_shifts: pnAvgMaxShifts,
      rn_ot_pool_slots: Math.max(0, wardMaxRnSlots - (rnStaffCount * baseMinShifts)),
      pn_ot_pool_slots: Math.max(0, wardMaxPnSlots - (pnStaffCount * baseMinShifts)),
      ward_min_rn_slots: wardMinRnSlots,
      ward_max_rn_slots: wardMaxRnSlots,
      ward_min_pn_slots: wardMinPnSlots,
      ward_max_pn_slots: wardMaxPnSlots,
      ward_min_total_slots: wardMinTotalSlots,
      ward_max_total_slots: wardMaxTotalSlots,
      projected_rn_shifts: projected.projectedRnShifts,
      projected_pn_shifts: projected.projectedPnShifts,
      projected_total_shifts: projected.projectedTotalShifts,
      fit_status: fitStatus,
      fit_label_th: fitLabelTh
    },
    by_staff_id: projected.byStaffId
  };
}

module.exports = {
  loadFairTierPolicy,
  saveFairTierPolicy,
  computeMinShiftsFromHours,
  analyzeStaffRequestsAndTierTargets
};
