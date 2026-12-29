/**
 * Cross-Ward Open Shift Service (SSOT Domain Engine)
 * รองรับกติกาตลาดเวรว่าง & ขอขึ้นเวรข้ามวอร์ดตามข้อกำหนดโรงพยาบาล:
 *  1) อนุมัติ 1 ชั้นโดยหัวหน้าวอร์ดปลายทาง (Host Ward) + แจ้งเตือนหัวหน้าวอร์ดต้นสังกัดอัตโนมัติ
 *  2) บุคลากร Active ทุกคนขอได้ ยกเว้นระดับ New RN / New PN (และวอร์ด ICU/NICU ตั้งเกณฑ์ระดับ/ทักษะได้)
 *  3) ลงเป็นเวรปกติไม่นับ OT (is_overtime = false) โดยวอร์ดปลายทางเป็นคนจ่ายงบตาม Cost Center
 *  4) รับทับ "ช่องว่าง" และวัน "OFF" ของวอร์ดต้นสังกัดได้ (ห้ามทับ V/SICK/TRN/EDU หรือเวร D/N เดิม)
 *     และบังคับเหลือวันหยุดจริงอย่างน้อย 4 วัน/เดือน + ผ่านกฎกันล้าข้ามทุกวอร์ด 100%
 */

const {
  CLINICAL_LADDER_BY_CODE,
  OFF_CODES,
  EXPLICIT_LEAVE_CODES,
  WORK_SHIFT_CODES,
  SWAP_STATUS,
  REQUEST_TYPES,
  loadShiftHeadcountPolicy,
  loadCrossWardPolicy,
  saveCrossWardPolicy,
  countsTowardDailyQuota,
  isStaffCountedInShiftQuota,
  normalizeClinicalLadderCode
} = require('../config/rosterPolicy');
const {
  getMonthDays,
  getCurrentThaiDate,
  enumerateDateRange,
  getEffectiveDailyShiftQuota,
  checkSingleAssignmentRules,
  checkShiftTotalQuotaRule,
  checkAdvanceBookingHorizon
} = require('./rosterValidator');

function getStaffHomeUnitIds(staff) {
  const out = [];
  if (Array.isArray(staff?.assigned_units)) {
    for (const u of staff.assigned_units) {
      const clean = String(u || '').trim();
      if (clean && !out.includes(clean)) out.push(clean);
    }
  }
  const primary = String(staff?.primary_unit_id || '').trim();
  if (primary && !out.includes(primary)) out.push(primary);
  return out;
}

function getEffectiveUnitCrossWardRule(unit, policy) {
  const raw = policy?.unit_rules?.[unit?.unit_id];
  const isCriticalDefault = Boolean(unit && (unit.unit_type === 'ICU' || unit.unit_type === 'NICU'));
  if (!raw || typeof raw !== 'object') {
    return {
      accept_cross_ward: true,
      min_rn_ladder: '',
      min_pn_ladder: '',
      required_skills: [],
      is_critical_unit: isCriticalDefault
    };
  }
  return {
    accept_cross_ward: raw.accept_cross_ward !== false,
    min_rn_ladder: String(raw.min_rn_ladder || '').trim().toUpperCase(),
    min_pn_ladder: String(raw.min_pn_ladder || '').trim().toUpperCase(),
    required_skills: Array.isArray(raw.required_skills) ? raw.required_skills : [],
    is_critical_unit: isCriticalDefault
  };
}

function getStaffCanonicalLadder(staff) {
  const role = String(staff?.staff_type || 'RN').toUpperCase();
  const norm = normalizeClinicalLadderCode(staff?.clinical_ladder, role, role === 'PN' ? 'PN' : 'RN');
  return norm.code;
}

/**
 * คำนวณจำนวนวันหยุด/วันว่างจริงในเดือน (ทุกวันที่ไม่ใช่งาน D/N ในทุกวอร์ด)
 */
function countMonthlyRestDaysAcrossUnits({ storage, staffId, monthStr, simulateWorkDate = '' }) {
  const { days } = getMonthDays(monthStr);
  const rows = storage.getRosterRange({ startDate: days[0], endDate: days[days.length - 1] })
    .filter(r => r.staff_id === staffId);
  const workDateSet = new Set();
  for (const r of rows) {
    if (WORK_SHIFT_CODES.has(String(r.shift_code || '').toUpperCase())) {
      workDateSet.add(r.work_date);
    }
  }
  if (simulateWorkDate && days.includes(simulateWorkDate)) {
    workDateSet.add(simulateWorkDate);
  }
  const restDays = Math.max(0, days.length - workDateSet.size);
  return {
    totalDaysInMonth: days.length,
    workDaysCount: workDateSet.size,
    restDaysRemaining: restDays
  };
}

/**
 * ตรวจสิทธิ์การขอขึ้นเวรข้ามวอร์ดครบทั้ง 9 ด่าน (Single Source of Truth)
 */
function checkCrossWardEligibility({
  storage,
  staff,
  targetUnit,
  workDate,
  shiftCode,
  policy = null,
  excludeSwapId = null,
  skipQuotaCheck = false,
  skipPendingDupCheck = false
}) {
  const pol = policy || loadCrossWardPolicy(storage);
  if (!pol.enabled) {
    return {
      valid: false,
      code: 'CROSS_WARD_DISABLED',
      message: 'ระบบปิดรับคำขอขึ้นเวรข้ามวอร์ดชั่วคราว'
    };
  }
  if (!staff || staff.status !== 'ACTIVE') {
    return {
      valid: false,
      code: 'STAFF_INACTIVE',
      message: 'เฉพาะบุคลากรที่ปฏิบัติงานอยู่ (ACTIVE) เท่านั้นที่ขอขึ้นเวรข้ามวอร์ดได้'
    };
  }
  if (!targetUnit || targetUnit.is_active === false) {
    return {
      valid: false,
      code: 'TARGET_UNIT_NOT_FOUND',
      message: 'ไม่พบหอผู้ป่วย/แผนกปลายทางที่เปิดรับเวร'
    };
  }

  const sc = String(shiftCode || '').trim().toUpperCase();
  if (sc !== 'D' && sc !== 'N') {
    return {
      valid: false,
      code: 'INVALID_SHIFT_CODE',
      message: 'การขอขึ้นเวรข้ามวอร์ดรองรับเฉพาะเวร D (07:00-19:00) หรือ เวร N (19:00-07:00)'
    };
  }

  // ด่าน 1: ห้ามขอวอร์ดต้นสังกัดเดิม (ให้ใช้การจองเวรปกติแทน)
  const homeUnitIds = getStaffHomeUnitIds(staff);
  if (homeUnitIds.includes(targetUnit.unit_id)) {
    return {
      valid: false,
      code: 'SAME_HOME_UNIT',
      message: `${targetUnit.unit_name} เป็นแผนกต้นสังกัดของท่าน กรุณาใช้เมนูจองเวรปกติแทน`
    };
  }

  // ด่าน 2: ตรวจระดับที่ถูกยกเว้น (เช่น NEW_RN, NEW_PN)
  const staffLadder = getStaffCanonicalLadder(staff);
  if (Array.isArray(pol.blocked_ladders) && pol.blocked_ladders.includes(staffLadder)) {
    const label = CLINICAL_LADDER_BY_CODE[staffLadder]?.shortLabel || staffLadder;
    return {
      valid: false,
      code: 'CROSS_WARD_LADDER_BLOCKED',
      message: `บุคลากรระดับ ${label} ยังไม่สามารถขอขึ้นเวรข้ามวอร์ดได้ (ตามเกณฑ์ความปลอดภัยผู้ป่วย)`
    };
  }

  // ด่าน 3: ตรวจใบประกอบวิชาชีพ RN
  if (staff.staff_type === 'RN' && staff.license_expiry_date && staff.license_expiry_date < workDate) {
    return {
      valid: false,
      code: 'RN_LICENSE_EXPIRED',
      message: `ใบประกอบวิชาชีพของ ${staff.full_name} (RN) หมดอายุเมื่อ ${staff.license_expiry_date}`
    };
  }

  // ด่าน 4: ตรวจเกณฑ์เฉพาะวอร์ดปลายทาง (เปิดรับ / ระดับขั้นต่ำ / ทักษะเฉพาะทาง เช่น ICU, NICU)
  const unitRule = getEffectiveUnitCrossWardRule(targetUnit, pol);
  if (!unitRule.accept_cross_ward) {
    return {
      valid: false,
      code: 'TARGET_UNIT_CLOSED_CROSS_WARD',
      message: `แผนก ${targetUnit.unit_name} ยังไม่เปิดรับบุคลากรขึ้นเวรข้ามวอร์ด`
    };
  }
  const staffRank = CLINICAL_LADDER_BY_CODE[staffLadder]?.rank ?? 99;
  const minLadderReq = staff.staff_type === 'PN' ? unitRule.min_pn_ladder : unitRule.min_rn_ladder;
  if (minLadderReq && CLINICAL_LADDER_BY_CODE[minLadderReq]) {
    const reqRank = CLINICAL_LADDER_BY_CODE[minLadderReq].rank;
    if (staffRank > reqRank) {
      const reqLabel = CLINICAL_LADDER_BY_CODE[minLadderReq].shortLabel;
      const myLabel = CLINICAL_LADDER_BY_CODE[staffLadder]?.shortLabel || staffLadder;
      return {
        valid: false,
        code: 'CROSS_WARD_LADDER_REQUIREMENT_NOT_MET',
        message: `แผนก ${targetUnit.unit_name} กำหนดให้ขึ้นเวรข้ามวอร์ดตั้งแต่ระดับ ${reqLabel} ขึ้นไป (ท่านอยู่ระดับ ${myLabel})`
      };
    }
  }
  if (unitRule.required_skills.length > 0) {
    const mySkillsLower = new Set((staff.skills || []).map(s => String(s || '').trim().toLowerCase()));
    const missingSkills = unitRule.required_skills.filter(req => !mySkillsLower.has(String(req).trim().toLowerCase()));
    if (missingSkills.length > 0) {
      return {
        valid: false,
        code: 'CROSS_WARD_SKILL_REQUIRED',
        message: `แผนก ${targetUnit.unit_name} ต้องการทักษะเฉพาะทางก่อนขึ้นเวรข้ามวอร์ด: ${missingSkills.join(', ')}`
      };
    }
  }

  // ด่าน 5: ตรวจช่องเวรเดิมในวันนั้นจากทุกวอร์ด (รับทับได้เฉพาะ "ช่องว่าง" หรือ "OFF")
  const existingOnDate = storage.getRosterRange({ startDate: workDate, endDate: workDate })
    .find(r => r.staff_id === staff.staff_id);
  let willReplaceHomeOff = false;
  let replacedUnitId = '';
  if (existingOnDate && existingOnDate.shift_code) {
    const exCode = String(existingOnDate.shift_code).trim().toUpperCase();
    if (WORK_SHIFT_CODES.has(exCode)) {
      const exUnitName = storage.getUnitById(existingOnDate.unit_id)?.unit_name || existingOnDate.unit_id;
      return {
        valid: false,
        code: 'ALREADY_WORKING_DATE',
        message: `ท่านมีเวร ${exCode} อยู่ที่แผนก ${exUnitName} ในวันที่ ${workDate} แล้ว`
      };
    }
    if (EXPLICIT_LEAVE_CODES.has(exCode)) {
      return {
        valid: false,
        code: 'LEAVE_DATE_PROTECTED',
        message: `ไม่สามารถขอขึ้นเวรข้ามวอร์ดทับวันลา (${exCode}) ในวันที่ ${workDate} ได้`
      };
    }
    if (exCode === 'OFF' || OFF_CODES.has(exCode)) {
      if (!pol.allow_replace_home_off) {
        return {
          valid: false,
          code: 'HOME_OFF_PROTECTED',
          message: `นโยบายไม่อนุญาตให้รับเวรข้ามวอร์ดทับวัน OFF ในวันที่ ${workDate}`
        };
      }
      willReplaceHomeOff = true;
      replacedUnitId = existingOnDate.unit_id;
    }
  }

  // ด่าน 6: ตรวจคำขอ PENDING ซ้ำในวันเดียวกัน (ครอบคลุมจองเวร, ขอหยุด และข้ามวอร์ดทุกแผนก)
  if (!skipPendingDupCheck && typeof storage.getSwaps === 'function') {
    const dupPending = storage.getSwaps(null).find(s => {
      if (s.status !== SWAP_STATUS.PENDING || s.requester_staff_id !== staff.staff_id) return false;
      if (excludeSwapId && s.swap_id === excludeSwapId) return false;
      if (s.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
        const ds = enumerateDateRange(s.requester_date, s.requester_end_date || s.requester_date);
        return ds.includes(workDate);
      }
      if (s.request_type === REQUEST_TYPES.SHIFT_BOOKING || s.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) {
        return s.requester_date === workDate;
      }
      return false;
    });
    if (dupPending) {
      return {
        valid: false,
        code: 'DUPLICATE_PENDING_BOOKING',
        message: `ท่านมีคำขอจองเวร/ขอหยุด/ข้ามวอร์ดวันที่ ${workDate} รอพิจารณาอยู่แล้ว`
      };
    }
  }

  // ด่าน 7: ตรวจกฎความล้าข้ามทุกวอร์ด (ห้าม N->D 24 ชม., ห้าม D/N เกิน 3 วันติด, ห้าม NXD, ห้ามเกิน 5 เวรติดสำหรับคำขอเอง)
  const fatigueCheck = checkSingleAssignmentRules({
    storage,
    staff,
    workDate,
    targetShiftCode: sc,
    includePendingBookings: true,
    excludeSwapId
  });
  if (!fatigueCheck.valid) {
    return {
      valid: false,
      code: fatigueCheck.code,
      message: fatigueCheck.message
    };
  }

  // ด่าน 8: Anti-Burnout — บังคับเหลือวันหยุดจริงอย่างน้อย min_monthly_rest_days วัน/เดือน (ค่าเริ่มต้น 4 วัน)
  const monthStr = String(workDate).slice(0, 7);
  const restCheck = countMonthlyRestDaysAcrossUnits({
    storage,
    staffId: staff.staff_id,
    monthStr,
    simulateWorkDate: workDate
  });
  if (restCheck.restDaysRemaining < pol.min_monthly_rest_days) {
    return {
      valid: false,
      code: 'MIN_MONTHLY_REST_DAYS_VIOLATED',
      restDaysRemaining: restCheck.restDaysRemaining,
      minMonthlyRestDays: pol.min_monthly_rest_days,
      message: `หากรับเวรนี้ ท่านจะเหลือวันหยุดจริงในเดือน ${monthStr} เพียง ${restCheck.restDaysRemaining} วัน (ต้องเหลืออย่างน้อย ${pol.min_monthly_rest_days} วัน/เดือนเพื่อป้องกันภาวะเหนื่อยล้า)`
    };
  }

  // ด่าน 9: ตรวจโควตาวอร์ดปลายทาง (ยังไม่เต็มเพดาน Max และลงเป็นเวรปกติไม่นับ OT)
  if (!skipQuotaCheck) {
    const quotaCheck = checkShiftTotalQuotaRule({
      storage,
      unit: targetUnit,
      staff,
      workDate,
      targetShiftCode: sc,
      isOvertime: false,
      includePendingBookings: false,
      excludeSwapId
    });
    if (!quotaCheck.valid) {
      return {
        valid: false,
        code: quotaCheck.code,
        message: quotaCheck.message
      };
    }
  }

  return {
    valid: true,
    willReplaceHomeOff,
    replacedUnitId,
    restDaysAfter: restCheck.restDaysRemaining,
    minMonthlyRestDays: pol.min_monthly_rest_days,
    unitRule
  };
}

/**
 * ดึงรายการเวรว่างข้ามวอร์ดทั้งหมดที่พยาบาลคนนี้มีสิทธิ์กดขอได้จริงในเดือนที่ระบุ
 * จัดเรียงกะที่ "ขาดคนต่ำกว่าขั้นต่ำ (DEFICIT)" ขึ้นก่อนกะที่ "โควตายังว่าง (OPEN)"
 */
function listOpenCrossWardOpportunities({
  storage,
  staff,
  monthStr,
  unitFilterId = '',
  shiftFilter = 'ALL',
  horizonPolicy = null
}) {
  const pol = loadCrossWardPolicy(storage);
  const headcountPolicy = loadShiftHeadcountPolicy(storage);
  const { days } = getMonthDays(monthStr);
  const todayIso = getCurrentThaiDate();
  const homeUnitIds = getStaffHomeUnitIds(staff);
  const restStats = countMonthlyRestDaysAcrossUnits({ storage, staffId: staff.staff_id, monthStr });

  const baseInfo = {
    enabled: pol.enabled,
    month: monthStr,
    min_monthly_rest_days: pol.min_monthly_rest_days,
    current_rest_days: restStats.restDaysRemaining,
    allow_replace_home_off: pol.allow_replace_home_off,
    blocked_ladders: pol.blocked_ladders,
    staff_ladder: getStaffCanonicalLadder(staff),
    home_unit_ids: homeUnitIds,
    opportunities: [],
    available_units: [],
    eligible: true,
    blocked_reason: null,
    blocked_code: null
  };

  if (!pol.enabled) {
    return { ...baseInfo, eligible: false, blocked_code: 'CROSS_WARD_DISABLED', blocked_reason: 'ระบบปิดรับคำขอขึ้นเวรข้ามวอร์ดชั่วคราว' };
  }
  if (!staff || staff.status !== 'ACTIVE') {
    return { ...baseInfo, eligible: false, blocked_code: 'STAFF_INACTIVE', blocked_reason: 'บัญชีบุคลากรไม่อยู่ในสถานะปฏิบัติงาน' };
  }
  const staffLadder = getStaffCanonicalLadder(staff);
  if (pol.blocked_ladders.includes(staffLadder)) {
    const label = CLINICAL_LADDER_BY_CODE[staffLadder]?.shortLabel || staffLadder;
    return {
      ...baseInfo,
      eligible: false,
      blocked_code: 'CROSS_WARD_LADDER_BLOCKED',
      blocked_reason: `บุคลากรระดับ ${label} ยังไม่สามารถขอขึ้นเวรข้ามวอร์ดได้ (ตามเกณฑ์ความปลอดภัยผู้ป่วย)`
    };
  }
  if (horizonPolicy) {
    const hCheck = checkAdvanceBookingHorizon(monthStr, null, horizonPolicy);
    if (!hCheck.valid) {
      return { ...baseInfo, eligible: false, blocked_code: hCheck.code, blocked_reason: hCheck.message };
    }
  }

  const allUnits = storage.getUnits({ includeInactive: false });
  const targetUnits = allUnits.filter(u => {
    if (homeUnitIds.includes(u.unit_id)) return false;
    const rule = getEffectiveUnitCrossWardRule(u, pol);
    if (!rule.accept_cross_ward) return false;
    return true;
  });

  baseInfo.available_units = targetUnits.map(u => ({
    unit_id: u.unit_id,
    unit_code: u.unit_code,
    unit_name: u.unit_name,
    unit_type: u.unit_type
  }));

  const staffMap = {};
  for (const s of storage.getStaff()) staffMap[s.staff_id] = s;

  const allSwaps = storage.getSwaps ? storage.getSwaps(null) : [];
  const pendingCrossWardCountByKey = {};
  const myPendingDates = new Set();
  for (const sw of allSwaps) {
    if (sw.status !== SWAP_STATUS.PENDING) continue;
    if (sw.requester_staff_id === staff.staff_id) {
      if (sw.requester_date && sw.requester_date >= days[0] && sw.requester_date <= days[days.length - 1]) {
        myPendingDates.add(sw.requester_date);
      }
    }
    if (sw.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT && sw.requester_date >= days[0] && sw.requester_date <= days[days.length - 1]) {
      const peer = staffMap[sw.requester_staff_id];
      if (peer && peer.staff_type === staff.staff_type) {
        const key = `${sw.unit_id}|${sw.requester_date}|${String(sw.requester_shift_code || '').toUpperCase()}`;
        pendingCrossWardCountByKey[key] = (pendingCrossWardCountByKey[key] || 0) + 1;
      }
    }
  }

  // โหลดตารางเดือนทั้งโรงพยาบาลครั้งเดียวเพื่อความเร็ว O(N)
  const monthAllRows = storage.getRosterRange({ startDate: days[0], endDate: days[days.length - 1] });
  const myCellByDate = {};
  const unitDayRoleCount = {};
  for (const r of monthAllRows) {
    if (r.staff_id === staff.staff_id) {
      myCellByDate[r.work_date] = r;
    }
    const rStaff = staffMap[r.staff_id];
    const sc = String(r.shift_code || '').toUpperCase();
    if (!WORK_SHIFT_CODES.has(sc) || !countsTowardDailyQuota(r, rStaff, headcountPolicy)) continue;
    const role = rStaff?.staff_type === 'PN' ? 'PN' : 'RN';
    const k = `${r.unit_id}|${r.work_date}|${sc}|${role}`;
    unitDayRoleCount[k] = (unitDayRoleCount[k] || 0) + 1;
  }

  const holidayMap = storage.getHolidaysMap({ startDate: days[0], endDate: days[days.length - 1], activeOnly: true });
  const shiftsToCheck = shiftFilter === 'D' ? ['D'] : (shiftFilter === 'N' ? ['N'] : ['D', 'N']);
  const opportunities = [];

  for (const targetUnit of targetUnits) {
    if (unitFilterId && unitFilterId !== 'ALL' && targetUnit.unit_id !== unitFilterId) continue;

    // ตรวจเกณฑ์ระดับ/ทักษะของวอร์ดปลายทางล่วงหน้า 1 ครั้งต่อวอร์ด
    const unitRule = getEffectiveUnitCrossWardRule(targetUnit, pol);
    const staffRank = CLINICAL_LADDER_BY_CODE[staffLadder]?.rank ?? 99;
    const minLadderReq = staff.staff_type === 'PN' ? unitRule.min_pn_ladder : unitRule.min_rn_ladder;
    if (minLadderReq && CLINICAL_LADDER_BY_CODE[minLadderReq] && staffRank > CLINICAL_LADDER_BY_CODE[minLadderReq].rank) {
      continue;
    }
    if (unitRule.required_skills.length > 0) {
      const mySkillsLower = new Set((staff.skills || []).map(s => String(s || '').trim().toLowerCase()));
      if (unitRule.required_skills.some(req => !mySkillsLower.has(String(req).trim().toLowerCase()))) {
        continue;
      }
    }

    const activeUnitStaff = storage.getStaff({ unitId: targetUnit.unit_id, activeOnly: true });
    const dailyOverrideMap = storage.getDailyShiftQuotasMap(targetUnit.unit_id, days[0], days[days.length - 1]);

    for (const iso of days) {
      if (iso < todayIso) continue;
      if (myPendingDates.has(iso)) continue;

      const myCell = myCellByDate[iso] || null;
      const myCode = myCell ? String(myCell.shift_code || '').toUpperCase() : '';
      if (myCode && WORK_SHIFT_CODES.has(myCode)) continue;
      if (myCode && EXPLICIT_LEAVE_CODES.has(myCode)) continue;
      if (myCode && OFF_CODES.has(myCode) && !pol.allow_replace_home_off) continue;

      const dq = getEffectiveDailyShiftQuota({
        unit: targetUnit,
        activeStaff: activeUnitStaff,
        dailyOverrideMap,
        workDate: iso,
        shiftHeadcountPolicy: headcountPolicy
      });

      for (const sc of shiftsToCheck) {
        const isRn = staff.staff_type === 'RN';
        const minQ = sc === 'D' ? (isRn ? dq.effectiveMinRnD : dq.effectiveMinPnD) : (isRn ? dq.effectiveMinRnN : dq.effectiveMinPnN);
        const maxQ = sc === 'D' ? (isRn ? dq.effectiveMaxRnD : dq.effectiveMaxPnD) : (isRn ? dq.effectiveMaxRnN : dq.effectiveMaxPnN);
        const curCount = unitDayRoleCount[`${targetUnit.unit_id}|${iso}|${sc}|${staff.staff_type}`] || 0;
        const remaining = maxQ - curCount;
        if (remaining <= 0) continue;

        const elig = checkCrossWardEligibility({
          storage,
          staff,
          targetUnit,
          workDate: iso,
          shiftCode: sc,
          policy: pol,
          skipQuotaCheck: true,
          skipPendingDupCheck: true
        });
        if (!elig.valid) continue;

        const pendingKey = `${targetUnit.unit_id}|${iso}|${sc}`;
        const pendingCount = pendingCrossWardCountByKey[pendingKey] || 0;
        const urgency = curCount < minQ ? 'DEFICIT' : 'OPEN';
        const deficitCount = Math.max(0, minQ - curCount);

        opportunities.push({
          unit_id: targetUnit.unit_id,
          unit_code: targetUnit.unit_code,
          unit_name: targetUnit.unit_name,
          unit_type: targetUnit.unit_type,
          work_date: iso,
          shift_code: sc,
          staff_type: staff.staff_type,
          current_count: curCount,
          min_quota: minQ,
          max_quota: maxQ,
          remaining_slots: remaining,
          deficit_count: deficitCount,
          pending_requests_count: pendingCount,
          urgency,
          will_replace_home_off: elig.willReplaceHomeOff,
          home_shift_code: myCode || '',
          rest_days_after: elig.restDaysAfter,
          holiday: holidayMap[iso] || null
        });
      }
    }
  }

  // จัดเรียง: วันที่ใกล้สุด & ขาดคนด่วน (DEFICIT) ขึ้นก่อน
  opportunities.sort((a, b) => {
    if (a.urgency !== b.urgency) return a.urgency === 'DEFICIT' ? -1 : 1;
    if (a.work_date !== b.work_date) return a.work_date.localeCompare(b.work_date);
    if (a.shift_code !== b.shift_code) return a.shift_code.localeCompare(b.shift_code);
    return a.unit_name.localeCompare(b.unit_name);
  });

  return {
    ...baseInfo,
    total_count: opportunities.length,
    deficit_count: opportunities.filter(o => o.urgency === 'DEFICIT').length,
    opportunities
  };
}

/**
 * ค้นหาหัวหน้าวอร์ดต้นสังกัด (Home Ward) เพื่อส่งแจ้งเตือนอัตโนมัติหลังหัวหน้าวอร์ดปลายทางอนุมัติ 1 ชั้น
 */
function notifyHomeWardHeadsAfterApproval({ storage, staff, targetUnit, workDate, shiftCode, swapId, reviewedBy }) {
  const homeUnitIds = getStaffHomeUnitIds(staff).filter(uid => uid !== targetUnit?.unit_id);
  if (homeUnitIds.length === 0) return;

  for (const homeUid of homeUnitIds) {
    const homeUnit = storage.getUnitById(homeUid);
    const homeHeads = storage.getStaff({ unitId: homeUid, activeOnly: true })
      .filter(s => s.clinical_ladder === 'HEAD' || s.system_role === 'HEAD_NURSE');
    const recipients = homeHeads.length > 0 ? homeHeads.map(h => h.staff_id) : [null];
    for (const recipientId of recipients) {
      storage.enqueueNotification({
        event_type: 'CROSS_WARD_APPROVED_HOME_NOTICE',
        channel: 'IN_APP',
        recipient_staff_id: recipientId,
        unit_id: homeUid,
        title: `แจ้งทราบ: ${staff.full_name} ขึ้นเวรข้ามวอร์ด`,
        message: `${staff.full_name} (${staff.staff_type}) ได้รับอนุมัติจาก ${reviewedBy} ให้ไปขึ้นเวร ${shiftCode} (ปกติ) ที่แผนก ${targetUnit?.unit_name || ''} วันที่ ${workDate} (รหัสคำขอ ${swapId}) — ต้นสังกัด ${homeUnit?.unit_name || homeUid}`,
        payload: {
          swap_id: swapId,
          staff_id: staff.staff_id,
          home_unit_id: homeUid,
          target_unit_id: targetUnit?.unit_id || '',
          work_date: workDate,
          shift_code: shiftCode
        }
      });
    }
  }
}

module.exports = {
  loadCrossWardPolicy,
  saveCrossWardPolicy,
  getStaffHomeUnitIds,
  getEffectiveUnitCrossWardRule,
  countMonthlyRestDaysAcrossUnits,
  checkCrossWardEligibility,
  listOpenCrossWardOpportunities,
  notifyHomeWardHeadsAfterApproval
};
