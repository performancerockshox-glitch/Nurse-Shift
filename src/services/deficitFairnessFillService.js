/**
 * Smart Hour-Deficit & Equitable D:N Balance Auto-Completer Service
 * ระบบเติมกะอัตโนมัติสำหรับพยาบาลที่ลงกะไม่ครบชั่วโมงทำงานมาตรฐานของเดือน
 * ควบคู่กับการเกลี่ยความเท่าเทียมสัดส่วนเวร D : N (กรอบ ±3 ถึง ±4 เวร) และชดเชยประวัติย้อนหลัง
 *
 * หลักการทำงานสำคัญ (Zero-Regression & Zero-Overwrite):
 *  1. คำนวณชั่วโมงเกณฑ์รายเดือนจาก SSOT: (วันในเดือน - วันหยุด ส-อา และนักขัตฤกษ์) × 8 ชม. (หรือโหมดครบโควตากะแผนก)
 *  2. ล็อกช่องเดิม 100%: ไม่ทับเวรเดิม, ไม่ทับวันลา/OFF, ไม่ทับวันที่ขอหยุด PENDING และไม่ชนเวรข้ามแผนก
 *  3. บังคับกฎเหล็กความปลอดภัย 100%: ห้าม ND (ชน 24 ชม.), ห้าม D > 3 วันติด, ห้าม N > 3 คืนติด, ไม่เกิน 5 เวรติด (เลี่ยง N_D)
 *  4. เกลี่ยสมดุล D : N รายบุคคลให้อยู่ในกรอบ ±3–4 เวร + ให้แต้มชดเชยข้ามเดือนแก่ผู้ที่เดือนก่อนได้เวร N น้อยกว่าค่าเฉลี่ยกลุ่ม
 *  5. อ้างอิงพฤติกรรมการขอกะ/ขอหยุดในอดีต และให้ความสำคัญกับวันที่หอผู้ป่วยยังขาดคนต่ำกว่า Min ก่อนเสมอ
 */

const {
  getMonthDays,
  addDaysIso,
  enumerateDateRange,
  getEffectiveDailyShiftQuota,
  checkSingleAssignmentRules,
  checkShiftTotalQuotaRule,
  evaluateUnitMonthRoster
} = require('./rosterValidator');
const {
  OFF_CODES,
  WORK_SHIFT_CODES,
  SWAP_STATUS,
  REQUEST_TYPES,
  SETTING_KEYS,
  SYSTEM_NOTES,
  SYSTEM_DEFAULTS,
  RULES,
  isAutoFillNote,
  loadShiftHeadcountPolicy,
  isStaffCountedInShiftQuota,
  countsTowardDailyQuota,
  computeMinShiftsFromHours
} = require('../config/rosterPolicy');
const {
  loadFairTierPolicy,
  saveFairTierPolicy,
  analyzeStaffRequestsAndTierTargets
} = require('./fairTierPolicyService');

const AUTO_FILL_PREFIX = SYSTEM_NOTES.AUTO_FILL_PREFIX;
const HM_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function buildShortDayShiftWindow(remHours) {
  const safeHrs = Math.max(0.5, Math.min(11.5, Math.round(Number(remHours) * 100) / 100));
  const startTotalMins = 7 * 60; // เริ่มกะเช้า 07:00 น.
  const endTotalMins = startTotalMins + Math.round(safeHrs * 60);
  const hoursPad = String(Math.floor(endTotalMins / 60) % 24).padStart(2, '0');
  const minutesPad = String(endTotalMins % 60).padStart(2, '0');
  const hrsLabel = Number.isInteger(safeHrs) ? String(safeHrs) : String(safeHrs);
  return {
    hours: safeHrs,
    start: '07:00',
    end: `${hoursPad}:${minutesPad}`,
    label: `D${hrsLabel}`
  };
}

function loadPersistedDayOnlyStaffSet(storage) {
  try {
    if (!storage || typeof storage.getSettingsMap !== 'function') return new Set();
    const map = storage.getSettingsMap();
    const raw = map?.[SETTING_KEYS.DEFICIT_DAY_ONLY_STAFF];
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.map(x => String(x || '').trim()).filter(Boolean)) : new Set();
  } catch {
    return new Set();
  }
}

function savePersistedDayOnlyStaffSet(storage, staffIds = []) {
  if (!storage || typeof storage.setSetting !== 'function') return [];
  const clean = Array.from(new Set((staffIds || []).map(x => String(x || '').trim()).filter(Boolean)));
  storage.setSetting(
    SETTING_KEYS.DEFICIT_DAY_ONLY_STAFF,
    JSON.stringify(clean),
    'รายชื่อบุคลากรที่ยกเว้นสมดุล D:N (ขึ้นเฉพาะเวรเช้า D อย่างเดียว)'
  );
  return clean;
}

/**
 * สร้างโปรไฟล์ประวัติการทำงานย้อนหลัง 60 วัน + ประวัติการขอกะ/ขอหยุดรายบุคคล
 * - แยกชัดเจนระหว่าง:
 *   (ก) ความคุ้นเคยวันในสัปดาห์ (Preference Affinity จากการจองเวร/ขอหยุด)
 *   (ข) แต้มต่อชดเชยความยุติธรรม D:N ข้ามเดือน (Compensatory Fairness: เดือนก่อนใครได้ N น้อยกว่าเพื่อน เดือนนี้ได้คิว N ก่อน)
 */
function buildHistoricalAndRequestProfiles({ storage, unit, staffList, monthStartIso }) {
  const histStartIso = addDaysIso(monthStartIso, -60);
  const histEndIso = addDaysIso(monthStartIso, -1);

  const histRows = storage.getRosterRange
    ? storage.getRosterRange({ startDate: histStartIso, endDate: histEndIso })
    : [];
  const allUnitSwaps = storage.getSwaps ? storage.getSwaps(unit.unit_id) : [];

  const rawByStaff = {};
  for (const st of staffList) {
    rawByStaff[st.staff_id] = {
      prev_d: 0,
      prev_n: 0,
      prev_work_total: 0,
      workDowCounts: [0, 0, 0, 0, 0, 0, 0],
      offDowCounts: [0, 0, 0, 0, 0, 0, 0],
      bookDCount: 0,
      bookNCount: 0
    };
  }

  for (const r of histRows) {
    const bucket = rawByStaff[r.staff_id];
    if (!bucket) continue;
    const code = String(r.shift_code || '').toUpperCase();
    const dow = new Date(`${r.work_date}T00:00:00Z`).getUTCDay();
    if (code === 'D') {
      bucket.prev_d++;
      bucket.prev_work_total++;
      bucket.workDowCounts[dow]++;
    } else if (code === 'N') {
      bucket.prev_n++;
      bucket.prev_work_total++;
      bucket.workDowCounts[dow]++;
    } else if (OFF_CODES.has(code)) {
      bucket.offDowCounts[dow]++;
    }
  }

  for (const sw of allUnitSwaps) {
    if (sw.status === SWAP_STATUS.CANCELLED || sw.status === SWAP_STATUS.REJECTED) continue;
    const bucket = rawByStaff[sw.requester_staff_id];
    if (!bucket || !sw.requester_date) continue;
    if (sw.request_type === REQUEST_TYPES.SHIFT_BOOKING) {
      const shiftCodeVal = String(sw.requester_shift_code || '').toUpperCase();
      const dow = new Date(`${sw.requester_date}T00:00:00Z`).getUTCDay();
      if (shiftCodeVal === 'D') bucket.bookDCount++;
      if (shiftCodeVal === 'N') bucket.bookNCount++;
      if (!Number.isNaN(dow)) bucket.workDowCounts[dow] += 2; // น้ำหนักคำขอจองโดยตรงสูงกว่าประวัติปกติ
    } else if (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
      const range = enumerateDateRange(sw.requester_date, sw.requester_end_date || sw.requester_date).slice(0, 10);
      for (const d of range) {
        const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
        if (!Number.isNaN(dow)) bucket.offDowCounts[dow] += 2; // น้ำหนักวันที่มักขอหยุด
      }
    }
  }

  // คำนวณสัดส่วน N เฉลี่ยของแต่ละสายวิชาชีพในอดีต เพื่อหาคนที่เสียสละรับ D เยอะในเดือนก่อน
  const roleAvgNShare = { RN: 0.46, PN: 0.48 };
  for (const role of ['RN', 'PN']) {
    const peers = staffList.filter(s => s.staff_type === role && rawByStaff[s.staff_id].prev_work_total >= 4);
    if (peers.length > 0) {
      const sumShare = peers.reduce((acc, s) => {
        const b = rawByStaff[s.staff_id];
        return acc + (b.prev_n / b.prev_work_total);
      }, 0);
      roleAvgNShare[role] = sumShare / peers.length;
    }
  }

  const profiles = {};
  for (const st of staffList) {
    const b = rawByStaff[st.staff_id];
    const myPrevNShare = b.prev_work_total >= 4 ? (b.prev_n / b.prev_work_total) : roleAvgNShare[st.staff_type];
    // ถ้าเดือนก่อนได้สัดส่วน N น้อยกว่าค่าเฉลี่ยเพื่อนร่วมสายงาน -> ได้แต้มบวกสำหรับรับเวร N ชดเชยในเดือนนี้
    const shareGap = roleAvgNShare[st.staff_type] - myPrevNShare; // บวก = เดือนก่อนเสียสละขึ้น D เยอะ
    const nightCompCredit = Math.max(-18, Math.min(22, Math.round(shareGap * 70)));

    const dowAffinity = [0, 0, 0, 0, 0, 0, 0];
    const maxW = Math.max(1, ...b.workDowCounts);
    const maxO = Math.max(1, ...b.offDowCounts);
    for (let dow = 0; dow < 7; dow++) {
      const wBonus = (b.workDowCounts[dow] / maxW) * 10;
      const oPen = (b.offDowCounts[dow] / maxO) * 12;
      dowAffinity[dow] = Math.round(wBonus - oPen);
    }

    profiles[st.staff_id] = {
      prev_d: b.prev_d,
      prev_n: b.prev_n,
      prev_diff: b.prev_d - b.prev_n,
      prev_work_total: b.prev_work_total,
      night_comp_credit: nightCompCredit,
      dow_affinity: dowAffinity
    };
  }

  return profiles;
}

function classifyDnFairnessStatus(diff, idealSpread = 3, hardSpread = 4, isDayOnly = false) {
  if (isDayOnly) {
    return { status: 'EXEMPT', label: 'ยกเว้น (เฉพาะเวรเช้า)', color: '#64748b' };
  }
  const abs = Math.abs(diff);
  if (abs <= idealSpread) {
    return { status: 'BALANCED', label: `สมดุลดี (${diff > 0 ? `+${diff}` : diff})`, color: '#15803d' };
  }
  if (abs <= hardSpread) {
    return { status: 'ACCEPTABLE', label: `อยู่ในเกณฑ์ผ่อนผัน (${diff > 0 ? `+${diff}` : diff})`, color: '#b45309' };
  }
  return { status: 'IMBALANCED', label: `เหลื่อมล้ำเกินเกณฑ์ (${diff > 0 ? `+${diff}` : diff})`, color: '#dc2626' };
}

/**
 * ตรวจสอบกฎเหล็กความปลอดภัยของกะผู้สมัครบนตารางจำลองแบบ In-Memory 100%
 */
function canSafelyPlaceSimulatedShift({
  staff,
  dStr,
  shiftCode,
  getSimShift,
  simDayCounts,
  dailyQuotaByDate,
  allowExceedQuota = false,
  countsInShiftQuota = true
}) {
  if (staff.staff_type === 'RN' && staff.license_expiry_date && staff.license_expiry_date < dStr) {
    return { ok: false, reason: 'ใบประกอบวิชาชีพหมดอายุ' };
  }

  // 1. ตรวจเพดานโควตากะสูงสุดของวันนั้นแยกสายวิชาชีพ (RN / PN) และโควตารวมของกะ
  // (บุคลากรที่ไม่นับเป็นอัตรากำลังจะไม่ถูกจำกัดโดยเพดาน Max รายวันของวอร์ด)
  let exceedsWardQuota = false;
  const dailyQuota = dailyQuotaByDate[dStr];
  const dayCount = simDayCounts[dStr];
  if (countsInShiftQuota && dailyQuota && dayCount) {
    const isRn = staff.staff_type === 'RN';
    const curRoleCount = shiftCode === 'D'
      ? (isRn ? dayCount.D.rn : dayCount.D.pn)
      : (isRn ? dayCount.N.rn : dayCount.N.pn);
    const maxRoleCount = shiftCode === 'D'
      ? (isRn ? dailyQuota.effectiveMaxRnD : dailyQuota.effectiveMaxPnD)
      : (isRn ? dailyQuota.effectiveMaxRnN : dailyQuota.effectiveMaxPnN);
    if (curRoleCount + 1 > maxRoleCount) {
      if (!allowExceedQuota) return { ok: false, reason: 'โควตากะเต็มเพดาน Max' };
      exceedsWardQuota = true;
    }
    const curTotal = shiftCode === 'D'
      ? (dayCount.D.rn + dayCount.D.pn)
      : (dayCount.N.rn + dayCount.N.pn);
    const shiftQuota = shiftCode === 'D' ? dailyQuota.quotaD : dailyQuota.quotaN;
    if (curTotal + 1 > shiftQuota) {
      if (!allowExceedQuota) return { ok: false, reason: 'โควตารวมของกะเต็ม' };
      exceedsWardQuota = true;
    }
    if (!isRn) {
      const effectiveMinRn = shiftCode === 'D' ? dailyQuota.effectiveMinRnD : dailyQuota.effectiveMinRnN;
      const maxPnSlots = Math.max(0, shiftQuota - effectiveMinRn);
      if (curRoleCount + 1 > maxPnSlots) {
        if (!allowExceedQuota) return { ok: false, reason: 'ต้องสงวนโควตาให้ RN ขั้นต่ำ' };
        exceedsWardQuota = true;
      }
    }
  }

  const dm3 = addDaysIso(dStr, -3);
  const dm2 = addDaysIso(dStr, -2);
  const dm1 = addDaysIso(dStr, -1);
  const dp1 = addDaysIso(dStr, 1);
  const dp2 = addDaysIso(dStr, 2);
  const dp3 = addDaysIso(dStr, 3);

  const simShiftAt = (d) => (d === dStr ? shiftCode : getSimShift(d));

  // 2. ห้าม ND (ชน 24 ชม.) เด็ดขาด
  if (shiftCode === 'D' && simShiftAt(dm1) === 'N') {
    return { ok: false, reason: 'ชนเวร ND 24 ชม.' };
  }
  if (shiftCode === 'N' && simShiftAt(dp1) === 'D') {
    return { ok: false, reason: 'ชนเวร ND 24 ชม.' };
  }

  // 3. ห้าม D เกิน 3 วันติด และห้าม N เกิน 3 คืนติด
  const quads = [
    [dm3, dm2, dm1, dStr],
    [dm2, dm1, dStr, dp1],
    [dm1, dStr, dp1, dp2],
    [dStr, dp1, dp2, dp3]
  ];
  for (const [q1, q2, q3, q4] of quads) {
    if (simShiftAt(q1) === 'D' && simShiftAt(q2) === 'D' && simShiftAt(q3) === 'D' && simShiftAt(q4) === 'D') {
      return { ok: false, reason: 'เกิน D 3 วันติด' };
    }
    if (simShiftAt(q1) === 'N' && simShiftAt(q2) === 'N' && simShiftAt(q3) === 'N' && simShiftAt(q4) === 'N') {
      return { ok: false, reason: 'เกิน N 3 คืนติด' };
    }
  }

  // 4. ห้ามเวรทำงานรวมต่อเนื่องเกิน 5 เวรติด (ไม่สร้าง DDDNNN 6 เวรติด)
  let backWork = 0;
  for (let staffItem = 1; staffItem <= 6; staffItem++) {
    if (WORK_SHIFT_CODES.has(simShiftAt(addDaysIso(dStr, -staffItem)))) backWork++;
    else break;
  }
  let fwdWork = 0;
  for (let staffItem = 1; staffItem <= 6; staffItem++) {
    if (WORK_SHIFT_CODES.has(simShiftAt(addDaysIso(dStr, staffItem)))) fwdWork++;
    else break;
  }
  if (backWork + 1 + fwdWork > RULES.PREFERRED_MAX_CONSECUTIVE_SHIFTS) {
    return { ok: false, reason: 'เกิน 5 เวรติด' };
  }

  // ตรวจสอบว่าทำให้เกิด N_D (N -> ว่าง/หยุด 1 วัน -> D) หรือไม่ (เพื่อให้คะแนนติดลบหลีกเลี่ยงในรอบปกติ)
  const isOffLike = (c) => !c || OFF_CODES.has(c) || !WORK_SHIFT_CODES.has(c);
  const createsNxd =
    (shiftCode === 'D' && simShiftAt(dm2) === 'N' && isOffLike(simShiftAt(dm1))) ||
    (shiftCode === 'N' && isOffLike(simShiftAt(dp1)) && simShiftAt(dp2) === 'D');

  // ตรวจสอบจังหวะทรงเวรมาตรฐานที่น่าทำงาน (DN, DDN, DNN, DDDNN)
  const createsSmoothTransition =
    (shiftCode === 'N' && simShiftAt(dm1) === 'D') ||
    (shiftCode === 'D' && simShiftAt(dm1) === 'D' && simShiftAt(dm2) !== 'D') ||
    (shiftCode === 'N' && simShiftAt(dm1) === 'N' && simShiftAt(dm2) !== 'N') ||
    (shiftCode === 'D' && simShiftAt(dp1) === 'N');

  return {
    ok: true,
    exceedsWardQuota,
    createsNxd,
    createsSmoothTransition,
    streakLen: backWork + 1 + fwdWork
  };
}

/**
 * คำนวณคะแนน Multi-Objective Fairness + Ward Need + Personal History สำหรับตัวเลือกกะ (dStr, shiftCode)
 */
function scoreCandidateShiftOption({
  stState,
  dStr,
  shiftCode,
  dow,
  upcomingShortD,
  currAbs,
  idealSpread,
  clampedSpread,
  enforceStrictSpread,
  allowExceedQuota,
  getSimShift,
  simDayCounts,
  dailyQuotaByDate
}) {
  const { staff, hist, isDayOnly } = stState;
  const nextD = shiftCode === 'D' ? stState.simD + 1 : stState.simD;
  const nextN = shiftCode === 'N' ? stState.simN + 1 : stState.simN;
  const nextAbs = Math.abs((nextD + upcomingShortD) - nextN);

  if (!isDayOnly && enforceStrictSpread && nextAbs > clampedSpread && nextAbs >= currAbs) {
    return null;
  }

  const safe = canSafelyPlaceSimulatedShift({
    staff,
    dStr,
    shiftCode,
    getSimShift,
    simDayCounts,
    dailyQuotaByDate,
    allowExceedQuota,
    countsInShiftQuota: stState.countsInShiftQuota
  });
  if (!safe.ok) return null;

  let score = 0;
  const reasons = [];

  // 1) คะแนนความเท่าเทียม D:N + ชดเชยเดือนก่อน
  if (!isDayOnly) {
    if (nextAbs < currAbs) {
      score += 75 + (currAbs - nextAbs) * 8;
      reasons.push(`ดึงสมดุล D:N (${stState.simD}:${stState.simN} ➔ ${nextD}:${nextN})`);
    } else if (nextAbs <= idealSpread) {
      score += 36 - nextAbs * 6;
    } else if (nextAbs <= clampedSpread) {
      score += 10;
    } else {
      score -= (nextAbs - clampedSpread) * 28;
    }

    if (shiftCode === 'N' && (hist?.night_comp_credit || 0) !== 0) {
      score += hist.night_comp_credit;
      if (hist.night_comp_credit >= 8) reasons.push('ชดเชยเวร N จากประวัติเดือนก่อน');
    }
  }

  // 2) คะแนนความต้องการอัตรากำลังของหอผู้ป่วยในวันนั้น
  const isRn = staff.staff_type === 'RN';
  const dailyQuota = dailyQuotaByDate[dStr];
  const dayCountRec = simDayCounts[dStr];
  const curRole = shiftCode === 'D' ? (isRn ? dayCountRec.D.rn : dayCountRec.D.pn) : (isRn ? dayCountRec.N.rn : dayCountRec.N.pn);
  const minRole = shiftCode === 'D' ? (isRn ? dailyQuota.effectiveMinRnD : dailyQuota.effectiveMinPnD) : (isRn ? dailyQuota.effectiveMinRnN : dailyQuota.effectiveMinPnN);
  const maxRole = shiftCode === 'D' ? (isRn ? dailyQuota.effectiveMaxRnD : dailyQuota.effectiveMaxPnD) : (isRn ? dailyQuota.effectiveMaxRnN : dailyQuota.effectiveMaxPnN);

  if (!stState.countsInShiftQuota) {
    score += 10;
    reasons.push('เติมกะครบชั่วโมง (ไม่นับอัตรากำลังวอร์ด)');
  } else if (curRole < minRole) {
    score += 68 + (minRole - curRole) * 6;
    reasons.push(`กะ ${shiftCode} ยังขาดคน (${curRole}/${minRole})`);
  } else if (!safe.exceedsWardQuota) {
    score += Math.max(0, (maxRole - curRole)) * 5;
  } else {
    score -= (curRole - maxRole + 1) * 14;
    reasons.push(`เสริม Surge OT เกินเพดาน (${curRole + 1}/${maxRole})`);
  }

  // 3) ทรงเวรมาตรฐาน & หลีกเลี่ยง N_D
  if (safe.createsNxd) {
    score -= 95;
  } else if (safe.createsSmoothTransition) {
    score += 18;
    reasons.push('ต่อเนื่องทรงเวรเดิม');
  }
  if (safe.streakLen >= 5) score -= 8;

  // 4) ความชอบวันในสัปดาห์จากประวัติการขอกะ/ขอหยุด
  const dowAff = hist?.dow_affinity?.[dow] || 0;
  score += dowAff;
  if (dowAff >= 6 && reasons.length < 2) reasons.push('ตรงช่วงวันที่มักขึ้นเวร');

  return {
    date: dStr,
    shift_code: shiftCode,
    score,
    nextD,
    nextN,
    exceedsWardQuota: Boolean(safe.exceedsWardQuota),
    createsNxd: safe.createsNxd,
    reason_th: reasons.slice(0, 2).join(' • ') || `กะ ${shiftCode} ยังว่าง (${curRole}/${maxRole})`
  };
}

/**
 * จำลองการเติมกะอัตโนมัติให้ผู้ที่ชั่วโมงทำงานไม่ครบเกณฑ์ + เกลี่ยความเท่าเทียม D:N (±3–4 เวร)
 */
function previewDeficitAndFairnessFill({
  storage,
  unit,
  monthStr,
  targetMode = 'STANDARD_HOURS', // 'STANDARD_HOURS' | 'QUOTA_SHIFTS' | 'FAIR_REQUEST_TIERS'
  maxDnSpread = RULES.FAIRNESS_HARD_MAX_DN_DIFF,
  respectPendingRequests = true,
  dayOnlyStaffIds = null,
  selectedStaffIds = null,
  tierPolicy = null,
  autoFitWardQuota = false
}) {
  if (!unit) throw new Error('ไม่พบข้อมูลหอผู้ป่วย/แผนก');
  const { days, lookbackStartIso } = getMonthDays(monthStr);
  const monthStart = days[0];
  const monthEnd = days[days.length - 1];
  const next3End = addDaysIso(monthEnd, 3);

  const clampedSpread = Math.min(6, Math.max(1, Math.round(Number(maxDnSpread) || RULES.FAIRNESS_HARD_MAX_DN_DIFF)));
  const idealSpread = Math.min(RULES.FAIRNESS_IDEAL_MAX_DN_DIFF, clampedSpread);

  const staffList = storage.getStaff({ unitId: unit.unit_id, activeOnly: true });
  const shiftMap = storage.getShiftMap();
  const quotaMap = storage.getMonthlyQuotasMap ? storage.getMonthlyQuotasMap(monthStr) : {};
  const dailyShiftQuotaMap = storage.getDailyShiftQuotasMap
    ? storage.getDailyShiftQuotasMap(unit.unit_id, monthStart, monthEnd)
    : {};
  const holidayMap = storage.getHolidaysMap
    ? storage.getHolidaysMap({ startDate: monthStart, endDate: monthEnd, activeOnly: true })
    : {};
  const mealGroupMap = storage.getMealGroupsMap ? storage.getMealGroupsMap() : {};
  const compensationPolicy = storage.getCompensationPolicy ? storage.getCompensationPolicy() : {};
  const storedTierPolicy = loadFairTierPolicy(storage);
  const effectiveInputTierPolicy = tierPolicy && typeof tierPolicy === 'object'
    ? { ...storedTierPolicy, ...tierPolicy }
    : storedTierPolicy;
  const shiftHeadcountPolicy = loadShiftHeadcountPolicy(storage);

  const allRangeRows = storage.getRosterRange({ startDate: lookbackStartIso, endDate: next3End });
  const unitRosterEntries = allRangeRows.filter(r => r.unit_id === unit.unit_id && r.work_date <= monthEnd);

  const evalRes = evaluateUnitMonthRoster({
    unit,
    staffList,
    rosterEntries: unitRosterEntries,
    shiftMap,
    monthStr,
    quotaMap,
    dailyShiftQuotaMap,
    holidayMap,
    mealGroupMap,
    compensationPolicy,
    fairTierPolicy: effectiveInputTierPolicy,
    shiftHeadcountPolicy
  });

  const standardMonthlyHours = Number(evalRes.standardMonthlyHours || 0);
  const standardWorkdays = Number(evalRes.standardWorkdays || 0);
  const weekendAndHolidayCount = Number(evalRes.weekendAndHolidayCount || 0);

  const persistedDayOnly = loadPersistedDayOnlyStaffSet(storage);
  const effectiveDayOnlySet = Array.isArray(dayOnlyStaffIds)
    ? new Set(dayOnlyStaffIds.map(x => String(x || '').trim()).filter(Boolean))
    : persistedDayOnly;

  const selectedSet = Array.isArray(selectedStaffIds) && selectedStaffIds.length > 0
    ? new Set(selectedStaffIds.map(x => String(x || '').trim()).filter(Boolean))
    : null;

  const histProfiles = buildHistoricalAndRequestProfiles({
    storage,
    unit,
    staffList,
    monthStartIso: monthStart
  });

  // เตรียมตารางจำลองและช่องล็อกห้ามแตะต้อง
  const simGrid = {}; // staff_id -> { [date]: shift_code }
  const lockedDatesByStaff = {}; // staff_id -> Set(date)
  const pendingBookByStaff = {}; // staff_id -> [{ date, shift_code }]

  for (const st of staffList) {
    simGrid[st.staff_id] = {};
    lockedDatesByStaff[st.staff_id] = new Set();
    pendingBookByStaff[st.staff_id] = [];
  }

  for (const r of allRangeRows) {
    if (!simGrid[r.staff_id]) continue;
    if (r.unit_id === unit.unit_id) {
      simGrid[r.staff_id][r.work_date] = String(r.shift_code || '').toUpperCase();
      if (r.work_date >= monthStart && r.work_date <= monthEnd && r.shift_code) {
        lockedDatesByStaff[r.staff_id].add(r.work_date);
      }
    } else {
      // มีเวรอยู่แผนกอื่นในวันนั้น -> ล็อกห้ามลงทับเด็ดขาด และจำรหัสเวรเพื่อกันชน ND ข้ามแผนกด้วย
      simGrid[r.staff_id][r.work_date] = String(r.shift_code || '').toUpperCase();
      if (r.work_date >= monthStart && r.work_date <= monthEnd) {
        lockedDatesByStaff[r.staff_id].add(r.work_date);
      }
    }
  }

  if (respectPendingRequests && typeof storage.getSwaps === 'function') {
    const unitPendingSwaps = storage.getSwaps(unit.unit_id).filter(sw => sw.status === SWAP_STATUS.PENDING);
    for (const sw of unitPendingSwaps) {
      const sid = sw.requester_staff_id;
      if (!lockedDatesByStaff[sid]) continue;
      if (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
        for (const d of enumerateDateRange(sw.requester_date, sw.requester_end_date || sw.requester_date)) {
          if (d >= monthStart && d <= monthEnd) {
            lockedDatesByStaff[sid].add(d);
            if (!simGrid[sid][d]) simGrid[sid][d] = String(sw.requester_shift_code || 'OFF').toUpperCase();
          }
        }
      } else if (sw.request_type === REQUEST_TYPES.SHIFT_BOOKING) {
        const dayItem = sw.requester_date;
        const shiftCodeVal = String(sw.requester_shift_code || '').toUpperCase();
        if (dayItem >= monthStart && dayItem <= monthEnd && !lockedDatesByStaff[sid].has(dayItem) && (shiftCodeVal === 'D' || shiftCodeVal === 'N')) {
          lockedDatesByStaff[sid].add(dayItem);
          simGrid[sid][dayItem] = shiftCodeVal;
          pendingBookByStaff[sid].push({ date: dayItem, shift_code: shiftCodeVal });
        }
      }
    }
  }

  // นับยอดคนเข้าเวรรายวันแยกสาย RN / PN ในตารางจำลอง
  const dailyQuotaByDate = {};
  const simDayCounts = {};
  for (const dStr of days) {
    dailyQuotaByDate[dStr] = getEffectiveDailyShiftQuota({
      unit,
      activeStaff: staffList,
      dailyOverrideMap: dailyShiftQuotaMap,
      workDate: dStr,
      shiftHeadcountPolicy
    });
    simDayCounts[dStr] = {
      D: { rn: 0, pn: 0 },
      N: { rn: 0, pn: 0 }
    };
    for (const st of staffList) {
      if (!isStaffCountedInShiftQuota(st, shiftHeadcountPolicy)) continue;
      const shiftCodeVal = simGrid[st.staff_id][dStr];
      if (shiftCodeVal === 'D' || shiftCodeVal === 'N') {
        const cellObj = evalRes.cellMap?.[st.staff_id]?.[dStr];
        if (cellObj && !countsTowardDailyQuota(cellObj, st, shiftHeadcountPolicy)) continue;
        if (st.staff_type === 'RN') simDayCounts[dStr][shiftCodeVal].rn++;
        else simDayCounts[dStr][shiftCodeVal].pn++;
      }
    }
  }

  const rawModeUpper = String(targetMode || 'STANDARD_HOURS').trim().toUpperCase();
  const resolvedTargetMode = rawModeUpper === 'FAIR_REQUEST_TIERS'
    ? 'FAIR_REQUEST_TIERS'
    : (rawModeUpper === 'QUOTA_SHIFTS' ? 'QUOTA_SHIFTS' : 'STANDARD_HOURS');
  const stdHoursPerDay = Number(compensationPolicy?.std_hours_per_day ?? SYSTEM_DEFAULTS.STD_HOURS_PER_DAY) || SYSTEM_DEFAULTS.STD_HOURS_PER_DAY;
  const allUnitSwapsForTier = typeof storage.getSwaps === 'function' ? storage.getSwaps(unit.unit_id) : [];

  const tierAnalysis = analyzeStaffRequestsAndTierTargets({
    staffList,
    days,
    unitRosterEntries,
    allUnitSwaps: allUnitSwapsForTier,
    shiftMap,
    standardMonthlyHours,
    stdHoursPerDay,
    dailyQuotaByDate,
    respectPendingRequests,
    tierPolicy: effectiveInputTierPolicy,
    autoFitWardQuota: Boolean(autoFitWardQuota),
    shiftHeadcountPolicy
  });

  const staffStatMap = Array.isArray(evalRes.staffStats)
    ? Object.fromEntries(evalRes.staffStats.map(x => [x.staff_id, x]))
    : (evalRes.staffStats || {});
  const unitDefaultOffQuota = Number(unit.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA);

  const staffStates = {};
  for (const st of staffList) {
    const stat = staffStatMap[st.staff_id] || {};
    const pendBooks = pendingBookByStaff[st.staff_id] || [];
    const pendD = pendBooks.filter(p => p.shift_code === 'D').length;
    const pendN = pendBooks.filter(p => p.shift_code === 'N').length;

    const baseHours = Number(stat.total_hours || 0);
    const effectiveBeforeHours = baseHours + (pendBooks.length * 12);
    const beforeD = Number(stat.count_d || 0) + pendD;
    const beforeN = Number(stat.count_n || 0) + pendN;

    const personalOffQuota = quotaMap[st.staff_id] !== undefined
      ? Number(quotaMap[st.staff_id])
      : (st.base_off_quota !== null && st.base_off_quota !== undefined ? Number(st.base_off_quota) : unitDefaultOffQuota);
    const quotaTargetHours = Math.max(0, days.length - personalOffQuota) * 12;
    const tInfo = tierAnalysis.by_staff_id[st.staff_id] || null;
    const beforeWorkShifts = beforeD + beforeN;

    let targetHours = standardMonthlyHours;
    if (resolvedTargetMode === 'QUOTA_SHIFTS') {
      targetHours = quotaTargetHours;
    } else if (resolvedTargetMode === 'FAIR_REQUEST_TIERS' && tInfo) {
      targetHours = tInfo.target_hours;
    }

    // ตรวจจับกรณีหัวหน้าหอผู้ป่วย/พยาบาลเวรเช้า 8 ชม. ล้วน (เช่น ขึ้นเวร ช >= 10 วัน และไม่มี D/N เลย) หรือถูกติ๊ก Day-Only
    const isExplicitDayOnly = effectiveDayOnlySet.has(st.staff_id);
    const isAutoAdminMorning = !isExplicitDayOnly && beforeD === 0 && beforeN === 0 && baseHours >= 80;
    const isDayOnly = isExplicitDayOnly || isAutoAdminMorning;

    let fullShiftsNeeded = 0;
    let remainderHoursNeeded = 0;
    if (resolvedTargetMode === 'FAIR_REQUEST_TIERS' && tInfo) {
      // โหมดเกลี่ยเวร & OT ตามขั้นบันไดการขอเวร: จัดเป็นกะเต็ม 12 ชม. ตามโควตาเวรของ Tier (หักลบเวรทำงานที่มีอยู่แล้ว)
      const targetShiftCount = isAutoAdminMorning
        ? Math.floor(effectiveBeforeHours / 12)
        : tInfo.target_shifts;
      fullShiftsNeeded = Math.max(0, targetShiftCount - beforeWorkShifts);
      remainderHoursNeeded = 0;
      targetHours = Math.max(effectiveBeforeHours, targetShiftCount * 12);
    } else {
      const rawShortfall = Math.max(0, Math.round((targetHours - effectiveBeforeHours) * 100) / 100);
      // แบบ Exact Target = เกณฑ์ชั่วโมง/เดือน: เติมกะเต็ม 12 ชม. + กะเช้าสั้น Ad-Hoc ให้ลงตัวเป๊ะ = เกณฑ์ 100%
      fullShiftsNeeded = rawShortfall > 0 ? Math.floor(rawShortfall / 12) : 0;
      remainderHoursNeeded = rawShortfall > 0
        ? Math.round((rawShortfall - (fullShiftsNeeded * 12)) * 100) / 100
        : 0;
    }
    const countsInShiftQuota = isStaffCountedInShiftQuota(st, shiftHeadcountPolicy);
    // ระดับที่ไม่ได้ติ๊กในนโยบาย (หรือตั้งไม่นับกำลังรายบุคคล) จะไม่นับเป็นอัตรากำลังและข้ามออกจากระบบ Auto-Fill เสมอ
    const skipNonHeadcount = !countsInShiftQuota;
    const shiftsNeeded = fullShiftsNeeded + (remainderHoursNeeded > 0 ? 1 : 0);
    const eligibleForFill = !skipNonHeadcount && (!selectedSet || selectedSet.has(st.staff_id)) && shiftsNeeded > 0;
    const personalMinShifts = tInfo
      ? tInfo.personal_min_shifts
      : computeMinShiftsFromHours(standardMonthlyHours, tierAnalysis.policy.min_threshold_mode);
    const personalMinHours = tInfo ? tInfo.personal_min_hours : standardMonthlyHours;

    staffStates[st.staff_id] = {
      staff: st,
      hist: histProfiles[st.staff_id],
      tierInfo: tInfo,
      countsInShiftQuota,
      skippedByHeadcountPolicy: skipNonHeadcount,
      isDayOnly,
      isExplicitDayOnly,
      targetHours,
      personalMinHours,
      personalMinShifts,
      targetShiftsCount: resolvedTargetMode === 'FAIR_REQUEST_TIERS' && tInfo
        ? Math.max(beforeWorkShifts, tInfo.target_shifts)
        : Math.ceil(targetHours / 12),
      beforeHours: effectiveBeforeHours,
      baseTableHours: baseHours,
      pendingHoursCounted: pendBooks.length * 12,
      beforeD,
      beforeN,
      beforeWorkShifts,
      simHours: effectiveBeforeHours,
      simD: beforeD,
      simN: beforeN,
      simWorkShifts: beforeWorkShifts,
      shiftsNeeded,
      fullShiftsNeeded,
      remainderHoursNeeded,
      remainingToFill: eligibleForFill ? fullShiftsNeeded : 0,
      remainingRemainderHours: eligibleForFill ? remainderHoursNeeded : 0,
      eligibleForFill,
      addedShifts: [],
      unfilledCount: 0,
      unfilledReason: ''
    };
  }

  // ==================== ROUND-ROBIN FAIRNESS & 2-WAVE TIERED OT ALLOCATION ====================
  // - โหมด FAIR_REQUEST_TIERS:
  //     Wave 1: ประกันให้ทุกคนได้เวรครบเกณฑ์ขั้นต่ำสุทธิ (personalMinShifts หลังหักวันลา) ก่อน 100%
  //     Wave 2: เกลี่ยโควตาเวรส่วนเกิน (In-Quota OT) ตามเพดาน Tier (ขอน้อยได้มาก / ขอมากได้น้อย) + สมดุล D:N ภายใต้กรอบวอร์ด
  // - โหมดเดิม (STANDARD_HOURS / QUOTA_SHIFTS): เกลี่ยกะเต็ม 12 ชม. ทีละ 1 กะให้คนที่ยังขาดชั่วโมงมากที่สุดก่อน
  let safetyGuardLoops = 0;
  const maxTotalLoops = staffList.length * days.length + 20;

  while (safetyGuardLoops++ < maxTotalLoops) {
    const allWithRemaining = Object.values(staffStates).filter(stState => stState.remainingToFill > 0);
    if (allWithRemaining.length === 0) break;

    const minGuaranteePool = resolvedTargetMode === 'FAIR_REQUEST_TIERS'
      ? allWithRemaining.filter(stState => stState.simWorkShifts < stState.personalMinShifts)
      : [];
    const inMinWave = minGuaranteePool.length > 0;
    const wavePool = inMinWave ? minGuaranteePool : allWithRemaining;

    const activeCandidates = wavePool.sort((a, b) => {
      if (resolvedTargetMode === 'FAIR_REQUEST_TIERS') {
        if (inMinWave) {
          // Wave 1: คนที่ยังขาดจากเกณฑ์เวรขั้นต่ำสุทธิมากกว่า ได้รับการจัดสรรให้ครบขั้นต่ำก่อน
          const minGapDiff = (b.personalMinShifts - b.simWorkShifts) - (a.personalMinShifts - a.simWorkShifts);
          if (minGapDiff !== 0) return minGapDiff;
        } else {
          // Wave 2: คนที่อยู่ Tier ขอน้อย (ยังขาดเวรจากเพดาน Tier มากกว่า) ได้รับโควตา OT ก่อน
          const remShiftDiff = b.remainingToFill - a.remainingToFill;
          if (remShiftDiff !== 0) return remShiftDiff;
          const tierIdxDiff = (a.tierInfo?.tier_index || 3) - (b.tierInfo?.tier_index || 3);
          if (tierIdxDiff !== 0) return tierIdxDiff;
        }
      } else {
        // โหมดเดิม: คนที่ขาดชั่วโมงเยอะกว่าได้เลือกก่อน
        const remDiff = (b.targetHours - b.simHours) - (a.targetHours - a.simHours);
        if (remDiff !== 0) return remDiff;
      }
      // คนที่ความเหลื่อมล้ำ |D - N| สูงกว่า หรือมีแต้มชดเชยจากเดือนก่อนสูงกว่า ได้เลือกก่อนเพื่อดึงสมดุล D:N
      const spreadDiff = Math.abs(b.simD - b.simN) - Math.abs(a.simD - a.simN);
      if (spreadDiff !== 0) return spreadDiff;
      return (b.hist?.night_comp_credit || 0) - (a.hist?.night_comp_credit || 0);
    });

    let anyPlacedThisWave = false;

    for (const stState of activeCandidates) {
      if (stState.remainingToFill <= 0) continue;
      const { staff, hist, isDayOnly } = stState;
      const sid = staff.staff_id;
      const lockedSet = lockedDatesByStaff[sid];
      const getSimShift = (d) => simGrid[sid][d] || '';

      const shiftChoices = isDayOnly ? ['D'] : ['D', 'N'];
      // เผื่อ +1 กะเช้า (D) ล่วงหน้าหากมีกะเศษสั้นในระยะที่ 2 เพื่อไม่ให้ผลต่าง D:N หลุดกรอบหลังเติมกะเศษ
      const upcomingShortD = stState.remainingRemainderHours > 0 ? 1 : 0;
      const currDiff = (stState.simD + upcomingShortD) - stState.simN;
      const currAbs = Math.abs(currDiff);

      const evaluateOptions = (enforceStrictSpread, allowExceedQuota = false) => {
        let best = null;
        for (const dStr of days) {
          if (lockedSet.has(dStr) || simGrid[sid][dStr]) continue;
          const dow = new Date(`${dStr}T00:00:00Z`).getUTCDay();
          for (const sc of shiftChoices) {
            const candidate = scoreCandidateShiftOption({
              stState,
              dStr,
              shiftCode: sc,
              dow,
              upcomingShortD,
              currAbs,
              idealSpread,
              clampedSpread,
              enforceStrictSpread,
              allowExceedQuota,
              getSimShift,
              simDayCounts,
              dailyQuotaByDate
            });
            if (candidate && (!best || candidate.score > best.score)) {
              best = candidate;
            }
          }
        }
        return best;
      };

      // รอบแรกบังคับกรอบความเท่าเทียม ±maxDnSpread ในกรอบวอร์ดอย่างเคร่งครัด
      let chosen = evaluateOptions(true, false);
      let usedRelaxedSpread = false;
      if (!chosen && !isDayOnly) {
        chosen = evaluateOptions(false, false);
        if (chosen) usedRelaxedSpread = true;
      }
      // หากเปิดสวิตช์ allow_ot_above_ward_cap (Surge OT) ในโหมด FAIR_REQUEST_TIERS และกรอบปกติเต็มแล้ว อนุญาตเติมเป็น Surge OT ได้
      const canUseSurgeOt = resolvedTargetMode === 'FAIR_REQUEST_TIERS' && Boolean(tierAnalysis.policy.allow_ot_above_ward_cap);
      if (!chosen && canUseSurgeOt) {
        chosen = evaluateOptions(true, true);
        if (!chosen && !isDayOnly) {
          chosen = evaluateOptions(false, true);
          if (chosen) usedRelaxedSpread = true;
        }
      }

      if (chosen) {
        simGrid[sid][chosen.date] = chosen.shift_code;
        if (stState.countsInShiftQuota && !chosen.exceedsWardQuota) {
          if (staff.staff_type === 'RN') simDayCounts[chosen.date][chosen.shift_code].rn++;
          else simDayCounts[chosen.date][chosen.shift_code].pn++;
        }

        stState.simD = chosen.nextD;
        stState.simN = chosen.nextN;
        stState.simWorkShifts += 1;
        stState.simHours = Math.round((stState.simHours + 12) * 100) / 100;
        stState.remainingToFill = Math.max(0, stState.remainingToFill - 1);
        stState.addedShifts.push({
          work_date: chosen.date,
          shift_code: chosen.shift_code,
          hours: 12,
          is_overtime: Boolean(chosen.exceedsWardQuota),
          ot_in_quota: false,
          exceeds_ward_quota: Boolean(chosen.exceedsWardQuota),
          is_partial_shift: false,
          is_adhoc: false,
          custom_start_time: '',
          custom_end_time: '',
          assigned_zone: '',
          relaxed_spread: usedRelaxedSpread,
          reason_th: usedRelaxedSpread
            ? `${chosen.reason_th} (ผ่อนผันกรอบ D:N เนื่องจากอีกกะเต็ม)`
            : chosen.reason_th
        });
        anyPlacedThisWave = true;
      } else {
        stState.unfilledCount += stState.remainingToFill;
        stState.remainingToFill = 0;
        stState.unfilledReason = 'วันว่างที่เหลือเต็มโควตากะของแผนก หรือติดกฎความปลอดภัย (ห้าม ND / เกิน 3 วันติด)';
      }
    }

    if (!anyPlacedThisWave) break;
  }

  // มาร์กป้าย OT ในกรอบอัตรากำลังวอร์ด (is_overtime=true, ot_in_quota=true) อัตโนมัติสำหรับกะส่วนที่เกินเกณฑ์เวรขั้นต่ำสุทธิ
  // หมายเหตุ: กลุ่มไม่นับอัตรากำลัง (countsInShiftQuota=false) จะไม่ถูกมาร์ก OT ในกรอบวอร์ดอัตโนมัติ
  if (resolvedTargetMode === 'FAIR_REQUEST_TIERS' && tierAnalysis.policy.auto_mark_ot_above_min) {
    for (const stState of Object.values(staffStates)) {
      if (stState.addedShifts.length === 0) continue;
      if (!stState.countsInShiftQuota) continue;
      stState.addedShifts.sort((a, b) => a.work_date.localeCompare(b.work_date));
      const regularNeededToReachMin = Math.max(0, stState.personalMinShifts - stState.beforeWorkShifts);
      stState.addedShifts.forEach((sh, idx) => {
        if (idx >= regularNeededToReachMin || sh.exceeds_ward_quota) {
          sh.is_overtime = true;
          sh.ot_in_quota = !sh.exceeds_ward_quota;
          const tierTag = sh.exceeds_ward_quota
            ? 'Surge OT นอกกรอบวอร์ด'
            : (stState.tierInfo ? `OT ${stState.tierInfo.tier_label_th}` : 'OT ในกรอบวอร์ด');
          if (!String(sh.reason_th || '').startsWith(tierTag)) {
            sh.reason_th = `${tierTag} • ${sh.reason_th}`;
          }
        }
      });
    }
  }

  // ==================== PHASE 2: EXACT REMAINDER SHORT-SHIFT FILL (4 / 8 ชม.) ====================
  // เติมเศษชั่วโมงที่เหลือ (< 12 ชม.) ด้วยกะเช้าสั้น Ad-Hoc (เช่น D4 = 07:00–11:00, D8 = 07:00–15:00)
  // เพื่อให้ยอดรวม = เกณฑ์ชั่วโมง/เดือน เป๊ะ 100% โดยไม่เกินเกณฑ์แม้แต่ชั่วโมงเดียว
  const remainderCandidates = Object.values(staffStates)
    .filter(stState => stState.remainingRemainderHours > 0)
    .sort((a, b) => b.remainingRemainderHours - a.remainingRemainderHours);

  for (const stState of remainderCandidates) {
    const remHrs = stState.remainingRemainderHours;
    if (remHrs <= 0) continue;
    const { staff, hist, isDayOnly } = stState;
    const sid = staff.staff_id;
    const lockedSet = lockedDatesByStaff[sid];
    const getSimShift = (d) => simGrid[sid][d] || '';
    const shortWin = buildShortDayShiftWindow(remHrs);
    const isRn = staff.staff_type === 'RN';

    const evaluateShortOptions = (enforceStrictSpread) => {
      let best = null;
      const currAbs = Math.abs(stState.simD - stState.simN);
      const nextD = stState.simD + 1;
      const nextN = stState.simN;
      const nextAbs = Math.abs(nextD - nextN);

      if (!isDayOnly && enforceStrictSpread && nextAbs > clampedSpread && nextAbs >= currAbs) {
        return null;
      }

      for (const dStr of days) {
        if (lockedSet.has(dStr) || simGrid[sid][dStr]) continue;
        const safe = canSafelyPlaceSimulatedShift({
          staff,
          dStr,
          shiftCode: 'D',
          getSimShift,
          simDayCounts,
          dailyQuotaByDate,
          countsInShiftQuota: stState.countsInShiftQuota
        });
        if (!safe.ok) continue;

        const dow = new Date(`${dStr}T00:00:00Z`).getUTCDay();
        const dailyQuota = dailyQuotaByDate[dStr];
        const dayCountRec = simDayCounts[dStr];
        const curRole = isRn ? dayCountRec.D.rn : dayCountRec.D.pn;
        const minRole = isRn ? dailyQuota.effectiveMinRnD : dailyQuota.effectiveMinPnD;
        const maxRole = isRn ? dailyQuota.effectiveMaxRnD : dailyQuota.effectiveMaxPnD;

        let score = 0;
        if (curRole < minRole) score += 68 + (minRole - curRole) * 6;
        else score += Math.max(0, maxRole - curRole) * 5;
        if (safe.createsNxd) score -= 95;
        else if (safe.createsSmoothTransition) score += 16;
        if (safe.streakLen >= 5) score -= 10;
        score += (hist?.dow_affinity?.[dow] || 0);

        if (!best || score > best.score) {
          best = { date: dStr, score };
        }
      }
      return best;
    };

    let chosenShort = evaluateShortOptions(true);
    let relaxedShort = false;
    if (!chosenShort) {
      chosenShort = evaluateShortOptions(false);
      if (chosenShort) relaxedShort = true;
    }

    if (chosenShort) {
      simGrid[sid][chosenShort.date] = 'D';
      if (stState.countsInShiftQuota) {
        if (isRn) simDayCounts[chosenShort.date].D.rn++;
        else simDayCounts[chosenShort.date].D.pn++;
      }

      stState.simD += 1;
      stState.simHours = Math.round((stState.simHours + shortWin.hours) * 100) / 100;
      stState.remainingRemainderHours = 0;
      stState.addedShifts.push({
        work_date: chosenShort.date,
        shift_code: 'D',
        hours: shortWin.hours,
        is_partial_shift: true,
        is_adhoc: true,
        custom_start_time: shortWin.start,
        custom_end_time: shortWin.end,
        assigned_zone: shortWin.label,
        relaxed_spread: relaxedShort,
        reason_th: `กะเช้าสั้น ${shortWin.hours} ชม. (${shortWin.start}–${shortWin.end}) เติมให้ครบเกณฑ์ ${stState.targetHours} ชม. พอดี`
      });
    } else {
      stState.unfilledCount += 1;
      stState.unfilledReason = stState.unfilledReason || `ไม่พบวันว่างสำหรับเติมกะสั้น ${shortWin.hours} ชม. (โควตากะ D เต็มหรือติดกฎความปลอดภัย)`;
    }
  }

  // นับจำนวนช่อง [Auto-Fill] ที่มีอยู่เดิมในเดือนนี้ (สำหรับปุ่ม Undo)
  const existingAutoFillCount = unitRosterEntries.filter(
    r => r.work_date >= monthStart &&
      r.work_date <= monthEnd &&
      isAutoFillNote(r.note)
  ).length;

  // สรุปผลรายบุคคลเพื่อส่งให้ UI แสดงตารางเปรียบเทียบอย่างโปร่งใส
  const staffProposals = staffList.map(st => {
    const staffItem = staffStates[st.staff_id];
    const addedSorted = [...staffItem.addedShifts].sort((a, b) => a.work_date.localeCompare(b.work_date));
    const beforeDiff = staffItem.beforeD - staffItem.beforeN;
    const afterDiff = staffItem.simD - staffItem.simN;
    const beforeFair = classifyDnFairnessStatus(beforeDiff, idealSpread, clampedSpread, staffItem.isDayOnly);
    const afterFair = classifyDnFairnessStatus(afterDiff, idealSpread, clampedSpread, staffItem.isDayOnly);
    const tierMeta = staffItem.tierInfo || null;
    const proposedOtCount = addedSorted.filter(x => x.is_overtime).length;
    const afterShiftsCount = staffItem.simD + staffItem.simN;
    const afterTotalOtShifts = Math.max(0, afterShiftsCount - staffItem.personalMinShifts);

    return {
      staff_id: st.staff_id,
      employee_code: st.employee_code || '',
      full_name: st.full_name,
      staff_type: st.staff_type,
      clinical_ladder: st.clinical_ladder || '',
      counts_in_shift_quota: staffItem.countsInShiftQuota,
      skipped_by_headcount_policy: Boolean(staffItem.skippedByHeadcountPolicy),
      is_day_only: staffItem.isDayOnly,
      is_explicit_day_only: staffItem.isExplicitDayOnly,
      request_tier: tierMeta ? {
        tier_id: tierMeta.tier_id,
        tier_index: tierMeta.tier_index,
        tier_label_th: tierMeta.tier_label_th,
        request_count_total: tierMeta.request_count_total,
        request_count_d: tierMeta.request_count_d,
        request_count_n: tierMeta.request_count_n,
        request_count_off: tierMeta.request_count_off,
        leave_days: tierMeta.leave_days,
        leave_deduction_hours: tierMeta.leave_deduction_hours,
        personal_min_hours: tierMeta.personal_min_hours,
        personal_min_shifts: tierMeta.personal_min_shifts,
        tier_bonus_shifts: tierMeta.tier_bonus_shifts,
        target_shifts: tierMeta.target_shifts,
        expected_ot_shifts: tierMeta.expected_ot_shifts
      } : null,
      personal_min_hours: staffItem.personalMinHours,
      personal_min_shifts: staffItem.personalMinShifts,
      target_shifts: staffItem.targetShiftsCount,
      target_hours: staffItem.targetHours,
      before_shifts: staffItem.beforeWorkShifts,
      after_shifts: afterShiftsCount,
      proposed_ot_shifts: proposedOtCount,
      after_ot_shifts: afterTotalOtShifts,
      before_hours: staffItem.beforeHours,
      base_table_hours: staffItem.baseTableHours,
      pending_hours_counted: staffItem.pendingHoursCounted,
      shortfall_hours_before: Math.max(0, staffItem.targetHours - staffItem.beforeHours),
      shifts_needed: staffItem.shiftsNeeded,
      after_hours: staffItem.simHours,
      shortfall_hours_after: Math.max(0, staffItem.targetHours - staffItem.simHours),
      before_d: staffItem.beforeD,
      before_n: staffItem.beforeN,
      before_dn_diff: beforeDiff,
      before_fairness: beforeFair,
      after_d: staffItem.simD,
      after_n: staffItem.simN,
      after_dn_diff: afterDiff,
      after_fairness: afterFair,
      history: {
        prev_d: staffItem.hist?.prev_d || 0,
        prev_n: staffItem.hist?.prev_n || 0,
        prev_diff: staffItem.hist?.prev_diff || 0,
        night_comp_credit: staffItem.hist?.night_comp_credit || 0
      },
      proposed_shifts: addedSorted,
      unfilled_shifts_count: staffItem.unfilledCount,
      unfilled_reason: staffItem.unfilledReason
    };
  });

  const eligibleProposals = staffProposals.filter(p => !p.skipped_by_headcount_policy && p.counts_in_shift_quota !== false);
  const deficitStaffList = eligibleProposals.filter(p => p.shifts_needed > 0);
  const totalProposedShifts = deficitStaffList.reduce((acc, p) => acc + p.proposed_shifts.length, 0);
  const totalProposedHours = Math.round(
    deficitStaffList.reduce(
      (acc, p) => acc + p.proposed_shifts.reduce((s, x) => s + Number(x.hours || 12), 0),
      0
    ) * 100
  ) / 100;
  const totalProposedD = deficitStaffList.reduce((acc, p) => acc + p.proposed_shifts.filter(x => x.shift_code === 'D' && !x.is_partial_shift).length, 0);
  const totalProposedN = deficitStaffList.reduce((acc, p) => acc + p.proposed_shifts.filter(x => x.shift_code === 'N').length, 0);
  const totalProposedPartial = deficitStaffList.reduce((acc, p) => acc + p.proposed_shifts.filter(x => x.is_partial_shift).length, 0);
  const totalProposedOt = deficitStaffList.reduce((acc, p) => acc + p.proposed_shifts.filter(x => x.is_overtime).length, 0);
  const fullyResolvedCount = deficitStaffList.filter(p => p.after_hours >= p.target_hours).length;
  const minHoursMetCount = eligibleProposals.filter(p => p.after_hours >= p.personal_min_hours).length;
  const imbalancedAfterCount = eligibleProposals.filter(p => !p.is_day_only && Math.abs(p.after_dn_diff) > clampedSpread).length;

  return {
    unit: {
      unit_id: unit.unit_id,
      unit_name: unit.unit_name,
      unit_code: unit.unit_code || unit.unit_id
    },
    month: monthStr,
    days_in_month: days.length,
    standard_workdays: standardWorkdays,
    weekend_and_holiday_count: weekendAndHolidayCount,
    standard_monthly_hours: standardMonthlyHours,
    std_hours_per_day: stdHoursPerDay,
    options: {
      target_mode: resolvedTargetMode,
      exact_target_cap: resolvedTargetMode !== 'FAIR_REQUEST_TIERS',
      max_dn_spread: clampedSpread,
      ideal_dn_spread: idealSpread,
      respect_pending_requests: Boolean(respectPendingRequests),
      day_only_staff_ids: Array.from(effectiveDayOnlySet),
      tier_policy: tierAnalysis.policy,
      shift_headcount_policy: shiftHeadcountPolicy,
      auto_fit_ward_quota: Boolean(autoFitWardQuota)
    },
    tier_overview: {
      base_min_shifts: tierAnalysis.base_min_shifts,
      tier_staff_counts: tierAnalysis.tier_staff_counts,
      ward_capacity: tierAnalysis.ward_capacity
    },
    summary: {
      total_active_staff: staffList.length,
      eligible_staff_count: eligibleProposals.length,
      skipped_headcount_staff_count: staffProposals.length - eligibleProposals.length,
      deficit_staff_count: deficitStaffList.length,
      fully_resolved_staff_count: fullyResolvedCount,
      min_hours_met_staff_count: minHoursMetCount,
      partially_resolved_staff_count: deficitStaffList.length - fullyResolvedCount,
      total_proposed_shifts: totalProposedShifts,
      total_proposed_ot_shifts: totalProposedOt,
      total_proposed_hours: totalProposedHours,
      proposed_d_count: totalProposedD,
      proposed_n_count: totalProposedN,
      proposed_partial_count: totalProposedPartial,
      imbalanced_after_count: imbalancedAfterCount,
      existing_autofill_cells_count: existingAutoFillCount
    },
    deficit_staff: deficitStaffList,
    eligible_staff: eligibleProposals,
    all_staff: staffProposals
  };
}

/**
 * บันทึกรายการกะที่หัวหน้าพยาบาลยืนยันจากหน้า Preview ลงตารางเวร (Zero-Overwrite 100%)
 */
function applyDeficitAndFairnessFill({
  storage,
  unit,
  monthStr,
  placements = [],
  dayOnlyStaffIds = null
}) {
  if (!unit) throw new Error('ไม่พบข้อมูลหอผู้ป่วย/แผนก');
  if (Array.isArray(dayOnlyStaffIds)) {
    savePersistedDayOnlyStaffSet(storage, dayOnlyStaffIds);
  }

  const { days } = getMonthDays(monthStr);
  const validDaySet = new Set(days);
  const activeStaff = storage.getStaff({ unitId: unit.unit_id, activeOnly: true });
  const staffMap = Object.fromEntries(activeStaff.map(s => [s.staff_id, s]));
  const shiftHeadcountPolicy = loadShiftHeadcountPolicy(storage);

  // ดึงข้อมูลช่องเวรทั้งหมดในเดือนนี้เพื่อป้องกันการเขียนทับ 100%
  const existingRows = storage.getRosterRange({ startDate: days[0], endDate: days[days.length - 1] });
  const occupiedKeySet = new Set();
  for (const r of existingRows) {
    if (r.shift_code) {
      occupiedKeySet.add(`${r.staff_id}_${r.work_date}`);
    }
  }

  let appliedCount = 0;
  let skippedOccupiedCount = 0;
  let skippedRuleConflictCount = 0;
  const skippedConflicts = [];
  const appliedItems = [];

  const sortedPlacements = [...(placements || [])].sort((a, b) =>
    String(a?.work_date || '').localeCompare(String(b?.work_date || ''))
  );

  for (const item of sortedPlacements) {
    const staffId = String(item?.staff_id || '').trim();
    const workDate = String(item?.work_date || '').trim();
    const shiftCode = String(item?.shift_code || '').trim().toUpperCase();
    const staffRec = staffMap[staffId];
    if (!staffRec || !validDaySet.has(workDate) || (shiftCode !== 'D' && shiftCode !== 'N')) continue;

    // SSOT Defense-in-Depth: ห้าม Auto-Fill ลงกะให้บุคลากรที่ไม่นับเป็นอัตรากำลังเสมอ
    if (!isStaffCountedInShiftQuota(staffRec, shiftHeadcountPolicy)) {
      skippedRuleConflictCount++;
      skippedConflicts.push({
        staff_id: staffId,
        full_name: staffRec.full_name,
        work_date: workDate,
        shift_code: shiftCode,
        code: 'SKIPPED_NON_HEADCOUNT_POLICY',
        message: 'ข้ามตามนโยบายไม่นับอัตรากำลังในการลงกะ (SSOT)'
      });
      continue;
    }

    const cellKey = `${staffId}_${workDate}`;
    if (occupiedKeySet.has(cellKey)) {
      skippedOccupiedCount++;
      continue;
    }

    // ตรวจกฎความปลอดภัยและโควตารายวันอีกครั้งก่อนเขียนลง DB (กันกรณีผู้ใช้ปรับสลับ D/N ในหน้า Preview แล้วชน ND หรือเกินเพดาน)
    const ruleCheck = checkSingleAssignmentRules({
      storage,
      staff: staffRec,
      workDate,
      targetShiftCode: shiftCode,
      allowSystemNxd: true,
      allowSixConsecutive: false
    });
    if (!ruleCheck.valid) {
      skippedRuleConflictCount++;
      skippedConflicts.push({
        staff_id: staffId,
        full_name: staffRec.full_name,
        work_date: workDate,
        shift_code: shiftCode,
        code: ruleCheck.code,
        message: ruleCheck.message
      });
      continue;
    }

    const itemIsOt = Boolean(item?.is_overtime);
    const itemOtInQuota = itemIsOt ? (item?.ot_in_quota !== undefined ? Boolean(item.ot_in_quota) : true) : false;

    const quotaCheck = checkShiftTotalQuotaRule({
      storage,
      unit,
      staff: staffRec,
      workDate,
      targetShiftCode: shiftCode,
      isOvertime: itemIsOt,
      otInQuota: itemOtInQuota
    });
    if (!quotaCheck.valid) {
      skippedRuleConflictCount++;
      skippedConflicts.push({
        staff_id: staffId,
        full_name: staffRec.full_name,
        work_date: workDate,
        shift_code: shiftCode,
        code: quotaCheck.code,
        message: quotaCheck.message
      });
      continue;
    }

    const defaultDutyRole = unit.unit_type === 'OPD'
      ? (staffRec.staff_type === 'RN' ? 'TRIAGE' : 'ROOM_ASSIST')
      : 'BEDSIDE';
    const rawCStart = String(item?.custom_start_time || '').trim();
    const rawCEnd = String(item?.custom_end_time || '').trim();
    const hasCustomWindow = HM_TIME_RE.test(rawCStart) && HM_TIME_RE.test(rawCEnd);
    const assignedZone = hasCustomWindow && item?.assigned_zone
      ? String(item.assigned_zone).trim().slice(0, 20)
      : '';
    const cleanReason = String(item?.reason_th || 'เติมกะให้ครบชั่วโมง/สมดุล D:N').slice(0, 110);

    storage.upsertRosterCell({
      unit_id: unit.unit_id,
      staff_id: staffId,
      work_date: workDate,
      shift_code: shiftCode,
      duty_role: defaultDutyRole,
      assigned_zone: assignedZone,
      is_overtime: itemIsOt,
      ot_in_quota: itemOtInQuota,
      roster_status: 'DRAFT',
      note: `${AUTO_FILL_PREFIX} ${cleanReason}`,
      custom_start_time: hasCustomWindow ? rawCStart : '',
      custom_end_time: hasCustomWindow ? rawCEnd : '',
      is_adhoc: hasCustomWindow
    });
    occupiedKeySet.add(cellKey);
    appliedCount++;
    appliedItems.push({
      staff_id: staffId,
      full_name: staffRec.full_name,
      work_date: workDate,
      shift_code: shiftCode,
      is_overtime: itemIsOt,
      ot_in_quota: itemOtInQuota,
      is_adhoc: hasCustomWindow,
      custom_start_time: hasCustomWindow ? rawCStart : '',
      custom_end_time: hasCustomWindow ? rawCEnd : '',
      assigned_zone: assignedZone
    });
  }

  return {
    appliedCount,
    skippedOccupiedCount,
    skippedRuleConflictCount,
    skippedConflicts,
    appliedItems
  };
}

/**
 * ยกเลิกเฉพาะช่องเวรที่ระบบเติมอัตโนมัติ ([Auto-Fill]) ในเดือนและแผนกที่ระบุ (Undo 100%)
 */
function undoDeficitAndFairnessFill({ storage, unit, monthStr }) {
  if (!unit) throw new Error('ไม่พบข้อมูลหอผู้ป่วย/แผนก');
  const { days } = getMonthDays(monthStr);
  const rows = storage.getRosterRange({
    unitId: unit.unit_id,
    startDate: days[0],
    endDate: days[days.length - 1]
  });

  let removedCount = 0;
  for (const r of rows) {
    if (isAutoFillNote(r.note)) {
      storage.deleteRosterCell(r.staff_id, r.work_date);
      removedCount++;
    }
  }
  return { removedCount };
}

module.exports = {
  AUTO_FILL_PREFIX,
  savePersistedDayOnlyStaffSet,
  loadFairTierPolicy,
  saveFairTierPolicy,
  previewDeficitAndFairnessFill,
  applyDeficitAndFairnessFill,
  undoDeficitAndFairnessFill
};
