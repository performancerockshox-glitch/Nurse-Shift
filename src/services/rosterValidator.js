/**
 * Roster Safety, Skill-Mix, Off-Quota & 12-Hour D/N Fatigue Validator + Payroll Calculator
 * กฎมาตรฐานครบชุด:
 *  - เวร D = Day (07:00 - 19:00, 12 ชม.) | เวร N = Night (19:00 - 07:00 วันถัดไป, 12 ชม. ข้ามคืน)
 *  1) ห้ามจัดหรือจองเวรชน 24 ชม. รูปแบบ ND (N 19:00-07:00 ต่อ D 07:00-19:00 วันถัดไปทันที)
 *     - รูปแบบ N_D / NXD (N -> หยุด 1 วัน -> D): ระบบ/หัวหน้าจัดตารางได้ตามปกติ แต่ห้ามพยาบาลกดขอเวร/ขอหยุด/แลกเวรให้เกิด N_D เอง
 *     - รองรับรูปแบบ DN, DDN, DDDNN, DNN, DNNN, D_N, D_NN, NNN และ DDDNNN (6 เวรติด จัดได้เฉพาะกรณีขาดคน พร้อมแจ้งเตือน WARNING และห้ามกดขอ 6 เวรติดเอง)
 *  2) ห้ามจัดเวร D ติดต่อกันเกิน 3 วัน (3 วันติดทำได้ สูงสุดไม่เกิน 3 วัน) และ ห้ามจัดเวร N ติดต่อกันเกิน 3 วัน (3 คืนติดทำได้ สูงสุดไม่เกิน 3 คืน)
 *  3) ขอหยุดต่อเนื่องห้ามเกิน 9 วัน (OFF / VAC / SICK / TRN ติดกันสูงสุดไม่เกิน 9 วัน)
 *  4) ระบบโควตาเชื่อมโยงครบวงจร (Coupled Off-Quota & Shift Total Quota):
 *     - ปรับโควตาการหยุดรายเดือน เพิ่ม [+] / ลด [-] เองได้ทั้งระดับแผนกและรายบุคคล
 *     - ปรับโควตาจำนวนคนรวมต่อกะ (กะ D และ กะ N) เพิ่ม [+] / ลด [-] เองได้ทั้งค่ามาตรฐานแผนกและปรับเฉพาะวัน
 *     - คำนวณโควตาหยุดรายวันอัตโนมัติจาก (คนพร้อมทำงาน - [โควตารวมกะ D + โควตารวมกะ N]) และบล็อกเมื่อหยุดเกินจนกะขาดคน หรือจองล้นโควตากะ
 *  5) ห้ามจองเวรหรือจัดตารางล่วงหน้าเกิน 2 เดือน (นับจากเดือนปัจจุบัน โดยรอบเดือนใหม่ +2 เดือน เริ่มเปิดให้จองตั้งแต่วันที่ 1 เวลา 08:00 น. เป็นต้นไป)
 *  6) ทุกกะต้องมี RN ครบตามเกณฑ์ขั้นต่ำ + มี In-Charge RN 1 คน + แลกเวรเฉพาะสายวิชาชีพเดียวกัน (RN<->RN, PN<->PN)
 */

const {
  THAI_UTC_OFFSET_MS,
  MS_PER_DAY,
  OFF_CODES,
  EXPLICIT_LEAVE_CODES,
  WORK_SHIFT_CODES,
  SWAP_STATUS,
  REQUEST_TYPES,
  DUTY_ROLE_LABELS,
  SYSTEM_DEFAULTS,
  RULES,
  getDayOfWeekOffCap,
  clampMaxConsecutiveOffDays,
  clampAdvanceBookingMaxMonths,
  clampBookingOpenDay,
  normalizeBookingOpenHour,
  formatBookingOpenTime,
  resolveHorizonSettings,
  loadShiftHeadcountPolicy,
  isStaffCountedInShiftQuota,
  resolveStaffOriginMeta,
  countsTowardDailyQuota,
  computePersonalMinimumMetrics
} = require('../config/rosterPolicy');

const BOOKING_OPEN_HOUR_THAI = RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI;

function isOffOrUnassignedCode(code) {
  const upper = String(code || '').toUpperCase();
  return !WORK_SHIFT_CODES.has(upper);
}

function getPendingBookingsMapForStaff({ storage, staffId, startDate, endDate, excludeSwapId = null }) {
  const map = {};
  if (!storage || typeof storage.getSwaps !== 'function') return map;
  const pendingList = storage.getSwaps().filter(
    s => s.status === SWAP_STATUS.PENDING && s.requester_staff_id === staffId && s.swap_id !== excludeSwapId
  );
  for (const req of pendingList) {
    if ((req.request_type === REQUEST_TYPES.SHIFT_BOOKING || req.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) && req.requester_date >= startDate && req.requester_date <= endDate) {
      map[req.requester_date] = String(req.requester_shift_code || '').toUpperCase();
    } else if (req.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
      const dateList = enumerateDateRange(req.requester_date, req.requester_end_date || req.requester_date);
      for (const d of dateList) {
        if (d >= startDate && d <= endDate) {
          map[d] = String(req.requester_shift_code || 'OFF').toUpperCase();
        }
      }
    }
  }
  return map;
}

function getCurrentThaiDateTimeParts(refInput = null) {
  if (refInput !== null && refInput !== undefined && refInput !== '') {
    if (typeof refInput === 'string') {
      const trimmed = refInput.trim();
      // กรณีส่งเฉพาะวันที่ YYYY-MM-DD (ไม่มีเวลา) ให้ถือเป็นช่วงกลางวันหลัง 08:00 น. (12:00:00)
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        const [yearNum, monthNum, dayItem] = trimmed.split('-').map(Number);
        return {
          year: yearNum,
          month: monthNum,
          day: dayItem,
          hour: 12,
          minute: 0,
          second: 0,
          thaiDate: trimmed,
          thaiTime: '12:00:00'
        };
      }
      // กรณีส่งวันเวลาแบบไม่มี Timezone Offset (เช่น '2027-01-01T07:59:00' หรือ '2027-01-01 08:00:00') ให้ตีความเป็นเวลาไทยโดยตรง
      const localMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?$/);
      if (localMatch) {
        const yearNum = Number(localMatch[1]);
        const monthNum = Number(localMatch[2]);
        const dayItem = Number(localMatch[3]);
        const hoursPad = Number(localMatch[4]);
        const minutesPad = Number(localMatch[5]);
        const secondsPad = Number(localMatch[6] || 0);
        const thaiDate = `${String(yearNum).padStart(4, '0')}-${String(monthNum).padStart(2, '0')}-${String(dayItem).padStart(2, '0')}`;
        const thaiTime = `${String(hoursPad).padStart(2, '0')}:${String(minutesPad).padStart(2, '0')}:${String(secondsPad).padStart(2, '0')}`;
        return { year: yearNum, month: monthNum, day: dayItem, hour: hoursPad, minute: minutesPad, second: secondsPad, thaiDate, thaiTime };
      }
    }
    const parsedMs = refInput instanceof Date ? refInput.getTime() : (typeof refInput === 'number' ? refInput : Date.parse(String(refInput)));
    if (!isNaN(parsedMs)) {
      const thaiIso = new Date(parsedMs + THAI_UTC_OFFSET_MS).toISOString();
      const thaiDate = thaiIso.slice(0, 10);
      const thaiTime = thaiIso.slice(11, 19);
      const [yearNum, monthNum, dayItem] = thaiDate.split('-').map(Number);
      const [hoursPad, minutesPad, secondsPad] = thaiTime.split(':').map(Number);
      return { year: yearNum, month: monthNum, day: dayItem, hour: hoursPad, minute: minutesPad, second: secondsPad, thaiDate, thaiTime };
    }
  }

  const thaiIso = new Date(Date.now() + THAI_UTC_OFFSET_MS).toISOString();
  const thaiDate = thaiIso.slice(0, 10);
  const thaiTime = thaiIso.slice(11, 19);
  const [year, month, day] = thaiDate.split('-').map(Number);
  const [hour, minute, second] = thaiTime.split(':').map(Number);
  return { year, month, day, hour, minute, second, thaiDate, thaiTime };
}

function getCurrentThaiDate() {
  return getCurrentThaiDateTimeParts().thaiDate;
}

function getCurrentThaiMonth() {
  return getCurrentThaiDate().slice(0, 7);
}

function isUnitMonthPublished(storage, unitId, monthStr) {
  if (!storage || !unitId || !/^\d{4}-\d{2}$/.test(String(monthStr || ''))) return false;
  const { days } = getMonthDays(monthStr);
  const rows = storage.getRosterRange({
    unitId,
    startDate: days[0],
    endDate: days[days.length - 1]
  });
  return rows.length > 0 && rows.some(r => String(r.roster_status || '').toUpperCase() === 'PUBLISHED');
}

function addDaysIso(isoDate, deltaDays) {
  const [yearNum, monthNum, dayItem] = String(isoDate).split('-').map(Number);
  return new Date(Date.UTC(yearNum, monthNum - 1, dayItem + deltaDays)).toISOString().slice(0, 10);
}

function enumerateDateRange(startDate, endDate) {
  const start = String(startDate).slice(0, 10);
  const end = String(endDate || startDate).slice(0, 10);
  if (end < start) return [];
  const list = [];
  let cur = start;
  while (cur <= end) {
    list.push(cur);
    cur = addDaysIso(cur, 1);
    if (list.length > 120) break;
  }
  return list;
}

function getMonthDays(monthStr) {
  const [year, month] = String(monthStr).split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const days = [];
  for (let dayItem = 1; dayItem <= daysInMonth; dayItem++) {
    days.push(`${year}-${String(month).padStart(2, '0')}-${String(dayItem).padStart(2, '0')}`);
  }
  const prevDayIso = addDaysIso(days[0], -1);
  const prev2DayIso = addDaysIso(days[0], -2);
  const prev3DayIso = addDaysIso(days[0], -3);
  const lookbackStartIso = addDaysIso(days[0], -10); // ใช้ตรวจวันหยุดต่อเนื่องข้ามเดือนสูงสุด 9+1 วัน และเวร D/N ข้ามเดือน
  const nextDayIso = addDaysIso(days[days.length - 1], 1);
  return { year, month, daysInMonth, days, lookbackStartIso, prev3DayIso, prev2DayIso, prevDayIso, nextDayIso };
}

function diffDays(dateA, dateB) {
  const a = new Date(`${dateA}T00:00:00Z`).getTime();
  const b = new Date(`${dateB}T00:00:00Z`).getTime();
  return Math.round((a - b) / MS_PER_DAY);
}

/**
 * เงื่อนไขข้อ 3: ห้ามจองเวรเกิน 2 เดือนล่วงหน้า และเริ่มเปิดให้จองรอบเดือนใหม่ตั้งแต่วันที่ 1 เวลา 08:00 น. เป็นต้นไป
 *  - เช่น เดือน 2026-12 -> จอง/จัดเวรได้ถึง 2027-02 (+2 เดือน)
 *  - เมื่อเข้าวันที่ 2027-01-01 ช่วงเวลา 00:00 - 07:59 น. -> ยังไม่ปลดล็อกเดือน 2027-03 (ยังจองได้สูงสุดถึง 2027-02)
 *  - เมื่อถึงวันที่ 2027-01-01 เวลา 08:00 น. เป็นต้นไป -> เปิดให้จองเดือน 2027-03 ได้ทันที (ส่วน 2027-04 รอเปิด 2027-02-01 เวลา 08:00 น.)
 */
function checkAdvanceBookingHorizon(targetDateOrMonth, baseThaiDateOrTime = null, openHourOrOptions = null) {
  const opts = (openHourOrOptions && typeof openHourOrOptions === 'object')
    ? openHourOrOptions
    : { openHour: openHourOrOptions };

  const enabled = opts.enabled !== false;
  const openHour = opts.openHour !== null && opts.openHour !== undefined
    ? normalizeBookingOpenHour(opts.openHour)
    : BOOKING_OPEN_HOUR_THAI;
  const openDay = opts.openDay !== null && opts.openDay !== undefined
    ? clampBookingOpenDay(opts.openDay)
    : SYSTEM_DEFAULTS.BOOKING_OPEN_DAY;
  const maxMonths = opts.maxMonths !== null && opts.maxMonths !== undefined
    ? clampAdvanceBookingMaxMonths(opts.maxMonths)
    : RULES.ADVANCE_BOOKING_MAX_MONTHS;
  const bookingOpenTime = formatBookingOpenTime(openHour);

  const nowParts = getCurrentThaiDateTimeParts(baseThaiDateOrTime);
  const isWaitingForUnlock = nowParts.day < openDay || (nowParts.day === openDay && nowParts.hour < openHour);

  // หากยังไม่ถึงวัน/เวลาเปิดรอบของเดือนนี้ ให้คงฐานการนับไว้ที่เดือนก่อนหน้า
  const effBaseObj = new Date(Date.UTC(
    nowParts.year,
    nowParts.month - 1 - (isWaitingForUnlock ? 1 : 0),
    1
  ));
  const effBaseY = effBaseObj.getUTCFullYear();
  const effBaseM = effBaseObj.getUTCMonth() + 1;

  const maxDateObj = new Date(Date.UTC(effBaseY, effBaseM - 1 + maxMonths, 1));
  const maxAllowedMonth = enabled ? maxDateObj.toISOString().slice(0, 7) : null;

  const nextUnlockMonthObj = new Date(Date.UTC(effBaseY, effBaseM - 1 + maxMonths + 1, 1));
  const nextUnlockMonth = enabled ? nextUnlockMonthObj.toISOString().slice(0, 7) : '';

  const nextUnlockDateObj = isWaitingForUnlock
    ? new Date(Date.UTC(nowParts.year, nowParts.month - 1, openDay))
    : new Date(Date.UTC(nowParts.year, nowParts.month, openDay));
  const nextUnlockDate = enabled ? nextUnlockDateObj.toISOString().slice(0, 10) : '';
  const nextUnlockAtThai = enabled ? `${nextUnlockDate} ${bookingOpenTime} น.` : '';

  const targetPrefix = String(targetDateOrMonth || '').slice(0, 7);
  const [tgtY, tgtM] = targetPrefix.split('-').map(Number);

  if (!tgtY || !tgtM) {
    return {
      valid: false,
      code: 'INVALID_TARGET_DATE',
      advanceBookingLimitEnabled: enabled,
      maxAdvanceMonths: maxMonths,
      bookingOpenDay: openDay,
      maxAllowedMonth,
      bookingOpenTime,
      isWaitingFor0800OnDay1: isWaitingForUnlock,
      nextUnlockMonth,
      nextUnlockDate,
      nextUnlockAtThai,
      message: 'รูปแบบวันที่หรือเดือนไม่ถูกต้อง'
    };
  }

  const monthDiff = (tgtY - effBaseY) * 12 + (tgtM - effBaseM);
  if (enabled && monthDiff > maxMonths) {
    const isPendingToday0800 = nowParts.day === openDay && nowParts.hour < openHour && targetPrefix === nextUnlockMonth;
    const message = isPendingToday0800
      ? `ระบบยังไม่เปิดให้จองตารางเดือน ${nextUnlockMonth}: เริ่มเปิดให้จองตั้งแต่วันนี้ (${nowParts.thaiDate}) เวลา ${bookingOpenTime} น. เป็นต้นไป (ขณะนี้เวลา ${nowParts.thaiTime.slice(0, 5)} น. จองได้สูงสุดถึงเดือน ${maxAllowedMonth})`
      : `ห้ามจองเวรล่วงหน้าเกิน ${maxMonths} เดือน: ขณะนี้อนุญาตให้จอง/จัดตารางได้สูงสุดถึงเดือน ${maxAllowedMonth} (รอบเดือน ${nextUnlockMonth} เริ่มเปิดให้จองวันที่ ${nextUnlockDate} เวลา ${bookingOpenTime} น. เป็นต้นไป)`;
    return {
      valid: false,
      code: 'ADVANCE_BOOKING_LIMIT_EXCEEDED',
      subCode: isPendingToday0800 ? 'BOOKING_OPENS_AT_0800' : 'BEYOND_2_MONTH_HORIZON',
      monthDiff,
      advanceBookingLimitEnabled: enabled,
      maxAdvanceMonths: maxMonths,
      bookingOpenDay: openDay,
      maxAllowedMonth,
      bookingOpenTime,
      isWaitingFor0800OnDay1: isWaitingForUnlock,
      nextUnlockMonth,
      nextUnlockDate,
      nextUnlockAtThai,
      message
    };
  }

  return {
    valid: true,
    limitDisabled: !enabled,
    monthDiff,
    advanceBookingLimitEnabled: enabled,
    maxAdvanceMonths: maxMonths,
    bookingOpenDay: openDay,
    maxAllowedMonth,
    bookingOpenTime,
    isWaitingFor0800OnDay1: enabled ? isWaitingForUnlock : false,
    nextUnlockMonth,
    nextUnlockDate,
    nextUnlockAtThai
  };
}

function formatQuotaRangeLabel(minVal, maxVal) {
  const minCount = Number(minVal ?? 0);
  const maxCount = Number(maxVal ?? minCount);
  return minCount === maxCount ? `${minCount}` : `${minCount}-${maxCount}`;
}

/**
 * คำนวณเกณฑ์โควตากะแยกสายวิชาชีพแบบช่วง Min-Max (เช่น RN Day 7-8, RN Night 6 | PN Day 4, PN Night 4)
 * เชื่อมโยงกับโควตาคนหยุดพร้อมกันสูงสุดรายวันแยกสาย RN และ PN อัตโนมัติ (ดึงกติกาจาก SSOT rosterPolicy.js)
 */
function getEffectiveDailyShiftQuota({ unit, activeStaff = [], dailyOverrideMap = {}, workDate, shiftHeadcountPolicy = null }) {
  const countedStaff = shiftHeadcountPolicy
    ? activeStaff.filter(s => isStaffCountedInShiftQuota(s, shiftHeadcountPolicy))
    : activeStaff;
  const totalActiveStaff = countedStaff.length;
  const totalActiveRn = countedStaff.filter(s => s.staff_type === 'RN').length;
  const totalActivePn = totalActiveStaff - totalActiveRn;

  const qDef = RULES.DEFAULT_UNIT_QUOTAS;
  const baseMinRnD = Math.max(0, Number(unit?.min_rn_day ?? qDef.min_rn_day));
  const baseMaxRnD = Math.max(baseMinRnD, Number(unit?.max_rn_day ?? baseMinRnD));
  const baseMinPnD = Math.max(0, Number(unit?.min_pn_day ?? qDef.min_pn_day));
  const baseMaxPnD = Math.max(baseMinPnD, Number(unit?.max_pn_day ?? baseMinPnD));

  const baseMinRnN = Math.max(0, Number(unit?.min_rn_night ?? qDef.min_rn_night));
  const baseMaxRnN = Math.max(baseMinRnN, Number(unit?.max_rn_night ?? baseMinRnN));
  const baseMinPnN = Math.max(0, Number(unit?.min_pn_night ?? qDef.min_pn_night));
  const baseMaxPnN = Math.max(baseMinPnN, Number(unit?.max_pn_night ?? baseMinPnN));

  const overrideMeta = dailyOverrideMap ? dailyOverrideMap[workDate] : null;
  const hasVal = (v) => v !== null && v !== undefined && v !== '';

  const hasRoleOverrideD = Boolean(overrideMeta && (hasVal(overrideMeta.min_rn_day) || hasVal(overrideMeta.max_rn_day) || hasVal(overrideMeta.min_pn_day) || hasVal(overrideMeta.max_pn_day)));
  const hasRoleOverrideN = Boolean(overrideMeta && (hasVal(overrideMeta.min_rn_night) || hasVal(overrideMeta.max_rn_night) || hasVal(overrideMeta.min_pn_night) || hasVal(overrideMeta.max_pn_night)));
  const hasTotalOverrideD = Boolean(overrideMeta && hasVal(overrideMeta.quota_total_day));
  const hasTotalOverrideN = Boolean(overrideMeta && hasVal(overrideMeta.quota_total_night));
  const hasOverrideD = hasRoleOverrideD || hasTotalOverrideD;
  const hasOverrideN = hasRoleOverrideN || hasTotalOverrideN;

  const hasRnOffOverride = Boolean(overrideMeta && hasVal(overrideMeta.max_rn_off_override));
  const hasPnOffOverride = Boolean(overrideMeta && hasVal(overrideMeta.max_pn_off_override));
  const hasMaxOffOverride = Boolean(overrideMeta && hasVal(overrideMeta.max_off_override));

  const minRnD = (overrideMeta && hasVal(overrideMeta.min_rn_day)) ? Math.max(0, Number(overrideMeta.min_rn_day)) : baseMinRnD;
  const maxRnD = (overrideMeta && hasVal(overrideMeta.max_rn_day)) ? Math.max(minRnD, Number(overrideMeta.max_rn_day)) : Math.max(minRnD, baseMaxRnD);
  const minPnD = (overrideMeta && hasVal(overrideMeta.min_pn_day)) ? Math.max(0, Number(overrideMeta.min_pn_day)) : baseMinPnD;
  const maxPnD = (overrideMeta && hasVal(overrideMeta.max_pn_day)) ? Math.max(minPnD, Number(overrideMeta.max_pn_day)) : Math.max(minPnD, baseMaxPnD);

  const minRnN = (overrideMeta && hasVal(overrideMeta.min_rn_night)) ? Math.max(0, Number(overrideMeta.min_rn_night)) : baseMinRnN;
  const maxRnN = (overrideMeta && hasVal(overrideMeta.max_rn_night)) ? Math.max(minRnN, Number(overrideMeta.max_rn_night)) : Math.max(minRnN, baseMaxRnN);
  const minPnN = (overrideMeta && hasVal(overrideMeta.min_pn_night)) ? Math.max(0, Number(overrideMeta.min_pn_night)) : baseMinPnN;
  const maxPnN = (overrideMeta && hasVal(overrideMeta.max_pn_night)) ? Math.max(minPnN, Number(overrideMeta.max_pn_night)) : Math.max(minPnN, baseMaxPnN);

  const roleMinTotalD = minRnD + minPnD;
  const roleMaxTotalD = maxRnD + maxPnD;
  const roleMinTotalN = minRnN + minPnN;
  const roleMaxTotalN = maxRnN + maxPnN;

  const unitQuotaD = hasVal(unit?.quota_total_day) ? Math.max(0, Number(unit.quota_total_day)) : (baseMaxRnD + baseMaxPnD);
  const unitQuotaN = hasVal(unit?.quota_total_night) ? Math.max(0, Number(unit.quota_total_night)) : (baseMaxRnN + baseMaxPnN);

  const quotaD = hasTotalOverrideD ? Math.max(0, Number(overrideMeta.quota_total_day)) : (hasRoleOverrideD ? roleMaxTotalD : unitQuotaD);
  const quotaN = hasTotalOverrideN ? Math.max(0, Number(overrideMeta.quota_total_night)) : (hasRoleOverrideN ? roleMaxTotalN : unitQuotaN);

  // ปรับ effective min/max ของแต่ละสายให้สอดคล้องกับเพดานรวมกะ (กรณีมีการปรับลด/เพิ่ม quota_total_day / quota_total_night โดยตรง)
  const effectiveMinRnD = Math.min(minRnD, quotaD);
  const effectiveMinPnD = Math.min(minPnD, Math.max(0, quotaD - effectiveMinRnD));
  const extraAboveRoleMaxD = Math.max(0, quotaD - roleMaxTotalD);
  const effectiveMaxRnD = Math.min(quotaD, maxRnD + extraAboveRoleMaxD);
  const effectiveMaxPnD = Math.min(Math.max(0, quotaD - effectiveMinRnD), maxPnD + extraAboveRoleMaxD);

  const effectiveMinRnN = Math.min(minRnN, quotaN);
  const effectiveMinPnN = Math.min(minPnN, Math.max(0, quotaN - effectiveMinRnN));
  const extraAboveRoleMaxN = Math.max(0, quotaN - roleMaxTotalN);
  const effectiveMaxRnN = Math.min(quotaN, maxRnN + extraAboveRoleMaxN);
  const effectiveMaxPnN = Math.min(Math.max(0, quotaN - effectiveMinRnN), maxPnN + extraAboveRoleMaxN);

  const minTotalD = hasTotalOverrideD && !hasRoleOverrideD ? quotaD : (effectiveMinRnD + effectiveMinPnD);
  const maxTotalD = quotaD;
  const minTotalN = hasTotalOverrideN && !hasRoleOverrideN ? quotaN : (effectiveMinRnN + effectiveMinPnN);
  const maxTotalN = quotaN;

  // โควตาหยุดรายวันแยกสาย RN และ PN:
  // - RN Day เป็นช่วงยืดหยุ่น (เช่น 7-8 คน): วันปกติใช้ RN 8+6=14 (หยุดได้ 7 คน) และยืดหยุ่นยุบ RN Day เหลือ 7 คนได้ (ใช้ 7+6=13 ➔ RN หยุดได้สูงสุด 8 คน)
  // - PN ใช้ขั้นต่ำ 4+4=8 คน ➔ PN หยุดได้สูงสุด Total_PN - 8
  const requiredMinRnWork = effectiveMinRnD + effectiveMinRnN;
  const targetMaxRnWork = effectiveMaxRnD + effectiveMaxRnN;
  const requiredMinPnWork = effectiveMinPnD + effectiveMinPnN;
  const targetMaxPnWork = effectiveMaxPnD + effectiveMaxPnN;

  const normalRnOffToday = Math.max(0, totalActiveRn - targetMaxRnWork);
  const autoMaxRnOffToday = Math.max(0, totalActiveRn - requiredMinRnWork);
  const autoMaxPnOffToday = Math.max(0, totalActivePn - requiredMinPnWork);

  const maxRnOffToday = hasRnOffOverride ? Math.max(0, Number(overrideMeta.max_rn_off_override)) : autoMaxRnOffToday;
  const maxPnOffToday = hasPnOffOverride ? Math.max(0, Number(overrideMeta.max_pn_off_override)) : autoMaxPnOffToday;

  const requiredMinWorkTotal = minTotalD + minTotalN;
  const requiredWorkTotal = maxTotalD + maxTotalN;
  const autoMaxOffToday = (hasTotalOverrideD && !hasRoleOverrideD) || (hasTotalOverrideN && !hasRoleOverrideN)
    ? Math.max(0, totalActiveStaff - requiredMinWorkTotal)
    : (maxRnOffToday + maxPnOffToday);
  const maxOffToday = hasMaxOffOverride ? Math.max(0, Number(overrideMeta.max_off_override)) : autoMaxOffToday;

  const dowCap = getDayOfWeekOffCap(workDate);
  const rnRequestOffCap = hasRnOffOverride ? Math.max(0, Number(overrideMeta.max_rn_off_override)) : dowCap.rnRequestOffCap;
  const pnRequestOffCap = hasPnOffOverride ? Math.max(0, Number(overrideMeta.max_pn_off_override)) : dowCap.pnRequestOffCap;

  return {
    workDate,
    dow: dowCap.dow,
    dayNameThai: dowCap.dayNameThai,
    rnRequestOffCap,
    pnRequestOffCap,
    totalActiveStaff,
    totalActiveRn,
    totalActivePn,
    unitQuotaD,
    unitQuotaN,
    quotaD,
    quotaN,
    minTotalD,
    maxTotalD,
    minTotalN,
    maxTotalN,
    hasOverrideD,
    hasOverrideN,
    hasRnOffOverride,
    hasPnOffOverride,
    hasMaxOffOverride,
    hasAnyOverride: hasOverrideD || hasOverrideN || hasRnOffOverride || hasPnOffOverride || hasMaxOffOverride,
    effectiveMinRnD,
    effectiveMaxRnD,
    effectiveMinPnD,
    effectiveMaxPnD,
    effectiveMinRnN,
    effectiveMaxRnN,
    effectiveMinPnN,
    effectiveMaxPnN,
    rnDayLabel: formatQuotaRangeLabel(effectiveMinRnD, effectiveMaxRnD),
    pnDayLabel: formatQuotaRangeLabel(effectiveMinPnD, effectiveMaxPnD),
    rnNightLabel: formatQuotaRangeLabel(effectiveMinRnN, effectiveMaxRnN),
    pnNightLabel: formatQuotaRangeLabel(effectiveMinPnN, effectiveMaxPnN),
    totalDayLabel: formatQuotaRangeLabel(minTotalD, maxTotalD),
    totalNightLabel: formatQuotaRangeLabel(minTotalN, maxTotalN),
    requiredMinWorkTotal,
    requiredWorkTotal,
    requiredRnWorkTotal: requiredMinRnWork,
    targetMaxRnWork,
    requiredPnWorkTotal: requiredMinPnWork,
    targetMaxPnWork,
    normalRnOffToday,
    autoMaxRnOffToday,
    autoMaxPnOffToday,
    autoMaxOffToday,
    maxRnOffToday,
    maxPnOffToday,
    maxOffToday
  };
}

/**
 * ตรวจสอบโควตากะแยกสายวิชาชีพ (RN / PN Min-Max) และโควตารวมต่อกะ เมื่อจองเวรหรือวางเวรทำงาน
 * - เช่น RN Day = 7-8 คน (รับได้สูงสุด 8 คน คนที่ 9 บล็อก), RN Night = 6 คน, PN Day = 4 คน, PN Night = 4 คน
 * - ยกเว้นกด [+] เพิ่มโควตา หรือระบุเป็นเวรเสริม OT (isOvertime = true)
 */
function checkShiftTotalQuotaRule({
  storage,
  unit,
  staff,
  workDate,
  targetShiftCode,
  isOvertime = false,
  otInQuota = false,
  includePendingBookings = false,
  excludeSwapId = null
}) {
  const upperCode = String(targetShiftCode || '').toUpperCase();
  if ((upperCode !== 'D' && upperCode !== 'N') || !unit) {
    return { valid: true };
  }
  if (Boolean(isOvertime) && !Boolean(otInQuota)) {
    return { valid: true, bypassedByOt: true };
  }

  const headcountPolicy = loadShiftHeadcountPolicy(storage);
  // หากบุคลากรนี้ถูกตั้งค่าไม่นับเป็นอัตรากำลังลงกะ (Supernumerary / อยู่นอก Whitelist) -> ไม่กินโควตากะ Min/Max
  if (!isStaffCountedInShiftQuota(staff, headcountPolicy)) {
    return { valid: true, skippedNonHeadcount: true };
  }

  const activeStaff = storage.getStaff({ unitId: unit.unit_id, activeOnly: true });
  const staffMapById = {};
  const staffTypeMap = {};
  for (const s of activeStaff) {
    staffMapById[s.staff_id] = s;
    staffTypeMap[s.staff_id] = s.staff_type;
  }

  const dailyOverrideMap = storage.getDailyShiftQuotasMap(unit.unit_id, workDate, workDate);
  const dailyQuota = getEffectiveDailyShiftQuota({ unit, activeStaff, dailyOverrideMap, workDate, shiftHeadcountPolicy: headcountPolicy });

  const shiftQuota = upperCode === 'D' ? dailyQuota.quotaD : dailyQuota.quotaN;
  const effectiveMinRn = upperCode === 'D' ? dailyQuota.effectiveMinRnD : dailyQuota.effectiveMinRnN;
  const effectiveMaxRn = upperCode === 'D' ? dailyQuota.effectiveMaxRnD : dailyQuota.effectiveMaxRnN;
  const effectiveMinPn = upperCode === 'D' ? dailyQuota.effectiveMinPnD : dailyQuota.effectiveMinPnN;
  const effectiveMaxPn = upperCode === 'D' ? dailyQuota.effectiveMaxPnD : dailyQuota.effectiveMaxPnN;

  const dayRows = storage.getRosterRange({ unitId: unit.unit_id, startDate: workDate, endDate: workDate });
  const effectiveShiftByStaff = {};
  for (const r of dayRows) {
    const rowStaff = staffMapById[r.staff_id] || storage.getStaffById(r.staff_id);
    if (!countsTowardDailyQuota(r, rowStaff, headcountPolicy)) continue;
    effectiveShiftByStaff[r.staff_id] = r.shift_code;
  }
  if (includePendingBookings && typeof storage.getSwaps === 'function') {
    const pendingShiftBookings = storage.getSwaps().filter(
      s => s.status === SWAP_STATUS.PENDING &&
        s.unit_id === unit.unit_id &&
        s.request_type === REQUEST_TYPES.SHIFT_BOOKING &&
        s.requester_date === workDate &&
        s.swap_id !== excludeSwapId
    );
    for (const pb of pendingShiftBookings) {
      const pbStaff = staffMapById[pb.requester_staff_id] || storage.getStaffById(pb.requester_staff_id);
      if (pbStaff && !isStaffCountedInShiftQuota(pbStaff, headcountPolicy)) continue;
      effectiveShiftByStaff[pb.requester_staff_id] = String(pb.requester_shift_code || '').toUpperCase();
    }
  }

  let otherRegularTotal = 0;
  let otherRegularRn = 0;
  let otherRegularPn = 0;

  for (const [sid, sCode] of Object.entries(effectiveShiftByStaff)) {
    if (sid === staff.staff_id) continue;
    if (sCode !== upperCode) continue;
    otherRegularTotal++;
    const stType = staffTypeMap[sid] || storage.getStaffById(sid)?.staff_type;
    if (stType === 'PN') otherRegularPn++;
    else otherRegularRn++;
  }

  // 1. ตรวจเพดานสูงสุดแยกตามสายวิชาชีพ (RN vs PN)
  if (staff.staff_type === 'RN' && otherRegularRn + 1 > effectiveMaxRn) {
    const rangeLbl = formatQuotaRangeLabel(effectiveMinRn, effectiveMaxRn);
    return {
      valid: false,
      code: 'SHIFT_TOTAL_QUOTA_FULL',
      roleCode: upperCode === 'D' ? 'RN_DAY_QUOTA_FULL' : 'RN_NIGHT_QUOTA_FULL',
      role: 'RN',
      workDate,
      shiftCode: upperCode,
      currentCount: otherRegularRn,
      minQuota: effectiveMinRn,
      maxQuota: effectiveMaxRn,
      shiftQuota,
      message: `โควตาพยาบาลวิชาชีพ (RN) กะ ${upperCode} วันที่ ${workDate} เต็มแล้ว (${otherRegularRn}/${rangeLbl} คน) — หากต้องการเพิ่มคนกรุณากด [+] เพิ่มโควตา RN กะ ${upperCode} หรือลงเป็นเวรเสริม OT`
    };
  }

  if (staff.staff_type === 'PN' && otherRegularPn + 1 > effectiveMaxPn) {
    const rangeLbl = formatQuotaRangeLabel(effectiveMinPn, effectiveMaxPn);
    return {
      valid: false,
      code: 'SHIFT_TOTAL_QUOTA_FULL',
      roleCode: upperCode === 'D' ? 'PN_DAY_QUOTA_FULL' : 'PN_NIGHT_QUOTA_FULL',
      role: 'PN',
      workDate,
      shiftCode: upperCode,
      currentCount: otherRegularPn,
      minQuota: effectiveMinPn,
      maxQuota: effectiveMaxPn,
      shiftQuota,
      message: `โควตาผู้ช่วยพยาบาล (PN) กะ ${upperCode} วันที่ ${workDate} เต็มแล้ว (${otherRegularPn}/${rangeLbl} คน) — หากต้องการเพิ่มคนกรุณากด [+] เพิ่มโควตา PN กะ ${upperCode} หรือลงเป็นเวรเสริม OT`
    };
  }

  // 2. ตรวจเพดานจำนวนคนรวมของกะ (กรณีมีการตั้ง quota_total_day / quota_total_night ต่ำกว่าผลรวมเพดานรายสาย)
  if (otherRegularTotal + 1 > shiftQuota) {
    return {
      valid: false,
      code: 'SHIFT_TOTAL_QUOTA_FULL',
      workDate,
      shiftCode: upperCode,
      currentCount: otherRegularTotal,
      shiftQuota,
      message: `โควตาจำนวนรวมกะ ${upperCode} วันที่ ${workDate} เต็มแล้ว (${otherRegularTotal}/${shiftQuota} คน) — หากต้องการเพิ่มคนกรุณากด [+] เพิ่มโควตากะ ${upperCode} หรือลงเป็นเวรเสริม OT`
    };
  }

  if (staff.staff_type === 'PN') {
    const maxPnSlots = Math.max(0, shiftQuota - effectiveMinRn);
    if (otherRegularPn + 1 > maxPnSlots) {
      return {
        valid: false,
        code: 'SHIFT_RN_SLOT_RESERVED',
        workDate,
        shiftCode: upperCode,
        currentPn: otherRegularPn,
        maxPnSlots,
        effectiveMinRn,
        shiftQuota,
        message: `กะ ${upperCode} วันที่ ${workDate} ต้องสงวนโควตาไว้ให้พยาบาลวิชาชีพ (RN ขั้นต่ำ ${effectiveMinRn} คน จากโควตารวม ${shiftQuota} คน) — หากต้องการเพิ่ม PN กรุณากด [+] เพิ่มโควตารวมกะ ${upperCode} หรือลงเป็นเวรเสริม OT`
      };
    }
  }

  return {
    valid: true,
    shiftQuota,
    projectedCount: otherRegularTotal + 1
  };
}

/**
 * เงื่อนไขข้อ 1 & ข้อ 2:
 *  - ขอหยุดต่อเนื่องห้ามเกิน 9 วัน (หรือไม่เกิน max_consecutive_off_days ของแผนก ซึ่งสูงสุดไม่เกิน 9 วัน)
 *  - ตรวจโควตาการหยุดรายเดือน (ซึ่งปรับเพิ่ม [+] / ลด [-] เองได้รายบุคคลและรายแผนก)
 */
function checkOffDaysRules({
  storage,
  unit,
  staff,
  startDate,
  endDate = null,
  targetShiftCode = 'OFF',
  checkQuota = true,
  checkDailyShiftCoverage = true,
  includePendingBookings = false,
  excludeSwapId = null,
  allowSystemNxd = false
}) {
  const upperCode = String(targetShiftCode || 'OFF').toUpperCase();
  if (!OFF_CODES.has(upperCode)) {
    return { valid: true };
  }

  const reqStart = String(startDate).slice(0, 10);
  const reqEnd = String(endDate || startDate).slice(0, 10);
  if (reqEnd < reqStart) {
    return {
      valid: false,
      code: 'INVALID_OFF_DATE_RANGE',
      message: 'วันที่สิ้นสุดการขอหยุดต้องไม่น้อยกว่าวันที่เริ่มต้น'
    };
  }

  const requestedDates = enumerateDateRange(reqStart, reqEnd);
  const maxConsecutiveOff = clampMaxConsecutiveOffDays(unit?.max_consecutive_off_days);

  // 1. ตรวจช่วงวันที่ขอหยุดโดยตรงก่อน
  if (requestedDates.length > maxConsecutiveOff) {
    return {
      valid: false,
      code: 'MAX_CONSECUTIVE_OFF_EXCEEDED',
      streakLen: requestedDates.length,
      maxAllowed: maxConsecutiveOff,
      message: `ขอหยุดต่อเนื่องห้ามเกิน ${maxConsecutiveOff} วัน: คุณเลือกหยุดติดต่อกัน ${requestedDates.length} วัน (${reqStart} ถึง ${reqEnd})`
    };
  }

  // 2. ตรวจรวมกับวันหยุดที่มีอยู่แล้วข้างเคียง (หน้า-หลัง 12 วัน) เพื่อกันการขอหยุดต่อกันจนเกิน 9 วัน
  const winStart = addDaysIso(reqStart, -12);
  const winEnd = addDaysIso(reqEnd, 12);
  const existingRows = storage.getRosterRange({ startDate: winStart, endDate: winEnd })
    .filter(r => r.staff_id === staff.staff_id);
  const existingMap = {};
  for (const r of existingRows) {
    existingMap[r.work_date] = r.shift_code;
  }
  if (includePendingBookings) {
    const pendingMap = getPendingBookingsMapForStaff({
      storage,
      staffId: staff.staff_id,
      startDate: winStart,
      endDate: winEnd,
      excludeSwapId
    });
    Object.assign(existingMap, pendingMap);
  }

  const reqSet = new Set(requestedDates);

  // 2A. ตรวจห้ามกดขอหยุดให้เกิดรูปแบบ N_D / NXD (เฉพาะฝั่งพยาบาลกดขอเอง; ส่วนหัวหน้าจัดตาราง allowSystemNxd = true จัด N_D ได้)
  if (!allowSystemNxd) {
    for (const d of requestedDates) {
      const prevD = addDaysIso(d, -1);
      const nextD = addDaysIso(d, 1);
      const prevCode = reqSet.has(prevD) ? upperCode : (existingMap[prevD] || '');
      const nextCode = reqSet.has(nextD) ? upperCode : (existingMap[nextD] || '');
      if (prevCode === 'N' && nextCode === 'D') {
        return {
          valid: false,
          code: 'NXD_PATTERN_FORBIDDEN',
          message: `ไม่สามารถกดขอหยุดคั่นกลางให้เกิดรูปแบบ N_D (ดึก-หยุด 1 วัน-เช้า) ได้: ${staff.full_name} มีเวร N วันที่ ${prevD} และเวร D วันที่ ${nextD} (คั่นวันหยุดวันที่ ${d} เพียง 1 วัน)`
        };
      }
    }
  }
  const allWindowDates = enumerateDateRange(winStart, winEnd);

  let streakStart = null;
  let streakEnd = null;
  let streakLen = 0;
  let touchesRequested = false;

  for (const d of allWindowDates) {
    const simCode = reqSet.has(d) ? upperCode : (existingMap[d] || '');
    if (OFF_CODES.has(simCode)) {
      if (streakLen === 0) streakStart = d;
      streakEnd = d;
      streakLen++;
      if (reqSet.has(d)) touchesRequested = true;

      if (touchesRequested && streakLen > maxConsecutiveOff) {
        // ขยายหาวันสิ้นสุดของชุดหยุดต่อเนื่องนี้เพื่อให้แสดงข้อความชัดเจน
        let tail = d;
        while (true) {
          const nxt = addDaysIso(tail, 1);
          const nxtCode = reqSet.has(nxt) ? upperCode : (existingMap[nxt] || '');
          if (nxt <= winEnd && OFF_CODES.has(nxtCode)) {
            tail = nxt;
            streakLen++;
          } else {
            break;
          }
        }
        return {
          valid: false,
          code: 'MAX_CONSECUTIVE_OFF_EXCEEDED',
          streakLen,
          maxAllowed: maxConsecutiveOff,
          message: `ขอหยุดต่อเนื่องห้ามเกิน ${maxConsecutiveOff} วัน: ${staff.full_name} จะมีวันหยุดต่อเนื่องรวม ${streakLen} วัน (${streakStart} ถึง ${tail})`
        };
      }
    } else {
      streakStart = null;
      streakEnd = null;
      streakLen = 0;
      touchesRequested = false;
    }
  }

  // 3. ตรวจโควตาการหยุดรายเดือน (ที่สามารถปรับเพิ่ม + / ลด - เองได้)
  if (checkQuota) {
    const datesByMonth = {};
    for (const d of requestedDates) {
      const monthNum = d.slice(0, 7);
      if (!datesByMonth[monthNum]) datesByMonth[monthNum] = [];
      datesByMonth[monthNum].push(d);
    }

    for (const [mStr, mReqDates] of Object.entries(datesByMonth)) {
      const { days } = getMonthDays(mStr);
      const monthRows = storage.getRosterRange({ startDate: days[0], endDate: days[days.length - 1] })
        .filter(r => r.staff_id === staff.staff_id);
      const mReqSet = new Set(mReqDates);

      let existingOtherOffCount = 0;
      for (const r of monthRows) {
        if (!mReqSet.has(r.work_date) && OFF_CODES.has(r.shift_code)) {
          existingOtherOffCount++;
        }
      }

      const projectedOff = existingOtherOffCount + mReqDates.length;
      const effectiveQuota = storage.getEffectiveStaffOffQuota(staff.staff_id, mStr);

      if (projectedOff > effectiveQuota) {
        return {
          valid: false,
          code: 'OFF_QUOTA_EXCEEDED',
          month: mStr,
          projectedOff,
          effectiveQuota,
          message: `เกินโควตาการหยุดประจำเดือน ${mStr} ของ ${staff.full_name} (หยุดรวม ${projectedOff} วัน / โควตาที่ตั้งไว้ ${effectiveQuota} วัน — สามารถกดปุ่ม [+] ปรับเพิ่มโควตาได้)`
        };
      }
    }
  }

  // 4. ตรวจโควตาการหยุดรายวันแยกสาย RN / PN และโควตารวม เชื่อมโยงกับเกณฑ์โควตากะ (เช่น RN D:7-8, N:6 | PN D:4, N:4)
  // บุคลากรที่ไม่นับเป็นอัตรากำลังลงกะ (Supernumerary) จะไม่ตัดโควตาขอหยุดรายวันของกลุ่มอัตรากำลังจริง
  const headcountPolicyForOff = loadShiftHeadcountPolicy(storage);
  if (checkDailyShiftCoverage && unit && isStaffCountedInShiftQuota(staff, headcountPolicyForOff)) {
    const activeStaff = storage.getStaff({ unitId: unit.unit_id, activeOnly: true });
    const activeStaffMap = {};
    for (const s of activeStaff) activeStaffMap[s.staff_id] = s;

    const dailyOverrideMap = storage.getDailyShiftQuotasMap(unit.unit_id, reqStart, reqEnd);
    const unitRangeRows = storage.getRosterRange({ unitId: unit.unit_id, startDate: reqStart, endDate: reqEnd });

    const pendingUnitOffByDate = {};
    if (includePendingBookings && typeof storage.getSwaps === 'function') {
      const pendingOffReqs = storage.getSwaps().filter(
        s => s.status === SWAP_STATUS.PENDING &&
          s.unit_id === unit.unit_id &&
          s.request_type === REQUEST_TYPES.PRE_OFF_REQUEST &&
          s.swap_id !== excludeSwapId
      );
      for (const pr of pendingOffReqs) {
        const dateList = enumerateDateRange(pr.requester_date, pr.requester_end_date || pr.requester_date);
        for (const d of dateList) {
          if (d >= reqStart && d <= reqEnd) {
            if (!pendingUnitOffByDate[d]) pendingUnitOffByDate[d] = new Set();
            pendingUnitOffByDate[d].add(pr.requester_staff_id);
          }
        }
      }
    }

    for (const d of requestedDates) {
      const dailyQuota = getEffectiveDailyShiftQuota({ unit, activeStaff, dailyOverrideMap, workDate: d, shiftHeadcountPolicy: headcountPolicyForOff });
      const offStaffIdsToday = new Set();
      for (const r of unitRangeRows) {
        if (r.work_date !== d || r.staff_id === staff.staff_id) continue;
        if (!OFF_CODES.has(r.shift_code)) continue;
        const offSt = activeStaffMap[r.staff_id];
        if (offSt && isStaffCountedInShiftQuota(offSt, headcountPolicyForOff)) offStaffIdsToday.add(r.staff_id);
      }
      if (pendingUnitOffByDate[d]) {
        for (const sid of pendingUnitOffByDate[d]) {
          const offSt = activeStaffMap[sid];
          if (sid !== staff.staff_id && offSt && isStaffCountedInShiftQuota(offSt, headcountPolicyForOff)) offStaffIdsToday.add(sid);
        }
      }

      let otherOffAll = 0;
      let otherOffRn = 0;
      let otherOffPn = 0;
      for (const sid of offStaffIdsToday) {
        otherOffAll++;
        if (activeStaffMap[sid].staff_type === 'RN') otherOffRn++;
        else otherOffPn++;
      }

      if (staff.staff_type === 'RN' && !dailyQuota.hasMaxOffOverride && (otherOffRn + 1 > dailyQuota.maxRnOffToday)) {
        return {
          valid: false,
          code: 'DAILY_RN_OFF_QUOTA_FULL',
          workDate: d,
          currentRnOff: otherOffRn,
          maxRnOffToday: dailyQuota.maxRnOffToday,
          message: `โควตาหยุดของพยาบาลวิชาชีพ (RN) วันที่ ${d} เต็มแล้ว (RN หยุดแล้ว ${otherOffRn}/${dailyQuota.maxRnOffToday} คน — ต้องคง RN ขึ้นเวรขั้นต่ำรวม ${dailyQuota.requiredRnWorkTotal} คน [Day ${dailyQuota.rnDayLabel}, Night ${dailyQuota.rnNightLabel}])`
        };
      }

      if (staff.staff_type === 'PN' && !dailyQuota.hasMaxOffOverride && (otherOffPn + 1 > dailyQuota.maxPnOffToday)) {
        return {
          valid: false,
          code: 'DAILY_PN_OFF_QUOTA_FULL',
          workDate: d,
          currentPnOff: otherOffPn,
          maxPnOffToday: dailyQuota.maxPnOffToday,
          message: `โควตาหยุดของผู้ช่วยพยาบาล (PN) วันที่ ${d} เต็มแล้ว (PN หยุดแล้ว ${otherOffPn}/${dailyQuota.maxPnOffToday} คน — ต้องคง PN ขึ้นเวรขั้นต่ำรวม ${dailyQuota.requiredPnWorkTotal} คน [Day ${dailyQuota.pnDayLabel}, Night ${dailyQuota.pnNightLabel}])`
        };
      }

      if (otherOffAll + 1 > dailyQuota.maxOffToday) {
        return {
          valid: false,
          code: 'DAILY_OFF_QUOTA_FULL',
          workDate: d,
          currentOff: otherOffAll,
          maxOffToday: dailyQuota.maxOffToday,
          quotaD: dailyQuota.quotaD,
          quotaN: dailyQuota.quotaN,
          message: `โควตาการหยุดรวมของวันที่ ${d} เต็มแล้ว (หยุดแล้ว ${otherOffAll}/${dailyQuota.maxOffToday} คน — ต้องสงวนกำลังคนขึ้นเวรขั้นต่ำรวม ${dailyQuota.requiredMinWorkTotal} คน)`
        };
      }
    }
  }

  return { valid: true, requestedDaysCount: requestedDates.length, requestedDates };
}

/**
 * ตรวจสอบกฎระดับเซลล์และการจองเวร เมื่อต้องการวาง/จองเวร D หรือ N ลงในวันที่ workDate (ตรวจหน้าต่าง -6 ถึง +6 วัน)
 * - บล็อก N -> D (ND ชน 24 ชม. ห้ามทั้งจองและจัดเวร)
 * - รูปแบบ N_D / NXD (N -> หยุด 1 วัน -> D): ห้ามกดขอจองเวรเอง (allowSystemNxd = false) แต่ระบบ/หัวหน้าจัดตารางได้ (allowSystemNxd = true)
 * - รองรับ DN, DDN, DDDNN, DNN, DNNN, D_N, D_NN, NNN
 * - รูปแบบ DDDNNN (6 เวรติด): ห้ามกดขอจองเวรเอง (allowSixConsecutive = false, ขอได้สูงสุด 5 เวรติด) แต่หัวหน้าจัดตารางได้กรณีขาดคน (allowSixConsecutive = true)
 * - อนุญาต D หรือ N ติดต่อกันได้สูงสุด 3 วัน และบล็อกเมื่อเกิน 3 วันติด (ตั้งแต่ 4 วันติดขึ้นไป)
 */
function checkSingleAssignmentRules({
  storage,
  staff,
  workDate,
  targetShiftCode,
  includePendingBookings = false,
  excludeSwapId = null,
  allowSystemNxd = false,
  allowSixConsecutive = false,
  maxConsecutiveWorkLimit = null
}) {
  const upperCode = String(targetShiftCode || '').toUpperCase();
  if (upperCode !== 'D' && upperCode !== 'N') {
    return { valid: true };
  }

  const dMinus6 = addDaysIso(workDate, -6);
  const dMinus3 = addDaysIso(workDate, -3);
  const dMinus2 = addDaysIso(workDate, -2);
  const dMinus1 = addDaysIso(workDate, -1);
  const dPlus1 = addDaysIso(workDate, 1);
  const dPlus2 = addDaysIso(workDate, 2);
  const dPlus3 = addDaysIso(workDate, 3);
  const dPlus6 = addDaysIso(workDate, 6);

  const around = storage.getRosterRange({ startDate: dMinus6, endDate: dPlus6 })
    .filter(r => r.staff_id === staff.staff_id);
  const aroundMap = {};
  for (const r of around) {
    aroundMap[r.work_date] = r.shift_code;
  }
  if (includePendingBookings) {
    const pendingMap = getPendingBookingsMapForStaff({
      storage,
      staffId: staff.staff_id,
      startDate: dMinus6,
      endDate: dPlus6,
      excludeSwapId
    });
    Object.assign(aroundMap, pendingMap);
  }

  const shiftAt = (d) => {
    if (d === workDate) return upperCode;
    return aroundMap[d] || 'OFF';
  };

  // 1. บล็อก ND ชน 24 ชม. (N 19:00-07:00 ต่อ D 07:00-19:00 วันถัดไปทันที — ห้ามจองและห้ามจัดเวร)
  if (upperCode === 'D' && shiftAt(dMinus1) === 'N') {
    return {
      valid: false,
      code: 'N_TO_D_24H_CLASH',
      message: `ไม่สามารถจองหรือจัดเวรรูปแบบ ND (ชน 24 ชม.) ได้: ${staff.full_name} มีเวร N (19:00-07:00) วันที่ ${dMinus1} จึงไม่สามารถต่อเวร D (07:00-19:00) วันที่ ${workDate} ทันทีได้`
    };
  }
  if (upperCode === 'N' && shiftAt(dPlus1) === 'D') {
    return {
      valid: false,
      code: 'N_TO_D_24H_CLASH',
      message: `ไม่สามารถจองหรือจัดเวรรูปแบบ ND (ชน 24 ชม.) ได้: ${staff.full_name} มีเวร D (07:00-19:00) วันที่ ${dPlus1} รออยู่ จึงไม่สามารถลงเวร N (19:00-07:00) วันที่ ${workDate} ได้`
    };
  }

  // 2. บล็อกการกดขอเวรรูปแบบ N_D / NXD (N -> หยุดพัก 1 วัน -> D) เฉพาะฝั่งพยาบาลกดขอเอง (ส่วนหัวหน้า/ระบบจัดตาราง allowSystemNxd = true จัดได้)
  if (!allowSystemNxd) {
    if (upperCode === 'D' && shiftAt(dMinus2) === 'N' && isOffOrUnassignedCode(shiftAt(dMinus1))) {
      return {
        valid: false,
        code: 'NXD_PATTERN_FORBIDDEN',
        message: `ห้ามกดขอเวรรูปแบบ N_D (ดึก-หยุด 1 วัน-เช้า): ${staff.full_name} มีเวร N วันที่ ${dMinus2} และหยุดพัก 1 วันในวันที่ ${dMinus1} จึงไม่สามารถกดขอเวร D วันที่ ${workDate} ได้ (เฉพาะหัวหน้าหอผู้ป่วย/ระบบจัดตารางเท่านั้นที่จัด N_D ได้)`
      };
    }
    if (upperCode === 'N' && isOffOrUnassignedCode(shiftAt(dPlus1)) && shiftAt(dPlus2) === 'D') {
      return {
        valid: false,
        code: 'NXD_PATTERN_FORBIDDEN',
        message: `ห้ามกดขอเวรรูปแบบ N_D (ดึก-หยุด 1 วัน-เช้า): ${staff.full_name} มีเวร D วันที่ ${dPlus2} รออยู่ (คั่นวันหยุดวันที่ ${dPlus1} เพียง 1 วัน) จึงไม่สามารถกดขอเวร N วันที่ ${workDate} ได้ (เฉพาะหัวหน้าหอผู้ป่วย/ระบบจัดตารางเท่านั้นที่จัด N_D ได้)`
      };
    }
  }

  // 3. ตรวจชุด 4 วันต่อเนื่องที่ครอบคลุม workDate (3 วันติดทำได้ แต่ถ้าครบ 4 วันติด = เกิน 3 วัน บล็อกทันที)
  const quadruplets = [
    [dMinus3, dMinus2, dMinus1, workDate],
    [dMinus2, dMinus1, workDate, dPlus1],
    [dMinus1, workDate, dPlus1, dPlus2],
    [workDate, dPlus1, dPlus2, dPlus3]
  ];

  for (const [d1, d2, d3, d4] of quadruplets) {
    if (shiftAt(d1) === 'D' && shiftAt(d2) === 'D' && shiftAt(d3) === 'D' && shiftAt(d4) === 'D') {
      return {
        valid: false,
        code: 'CONSECUTIVE_D_EXCEEDED',
        message: `ห้ามจัดเวร D ติดต่อกันเกิน 3 วัน (สูงสุดได้ไม่เกิน 3 วันติด): ${staff.full_name} จะมีเวร D (07:00-19:00) ติดกัน 4 วันรวด (${d1} ถึง ${d4})`
      };
    }
    if (shiftAt(d1) === 'N' && shiftAt(d2) === 'N' && shiftAt(d3) === 'N' && shiftAt(d4) === 'N') {
      return {
        valid: false,
        code: 'CONSECUTIVE_N_EXCEEDED',
        message: `ห้ามจัดเวร N ติดต่อกันเกิน 3 วัน (สูงสุดได้ไม่เกิน 3 คืนติด): ${staff.full_name} จะมีเวร N (19:00-07:00) ติดกัน 4 คืนรวด (${d1} ถึง ${d4})`
      };
    }
  }

  // 4. ตรวจจำนวนเวรทำงานรวมต่อเนื่อง (D+N รวมกัน):
  //    - พยาบาลกดขอเวรเอง (allowSixConsecutive = false): ขอได้สูงสุด 5 เวรติด (เช่น DDDNN, DNNN) ห้ามกดขอจนเกิด 6 เวรติด (DDDNNN)
  //    - หัวหน้าจัดตาราง (allowSixConsecutive = true): จัด 6 เวรติด (DDDNNN) ได้กรณีขาดคน (พร้อมขึ้นแจ้งเตือน WARNING บนตาราง) แต่บล็อกหากเกินเพดานสูงสุด
  let backWork = 0;
  for (let step = 1; step <= 6; step++) {
    if (WORK_SHIFT_CODES.has(shiftAt(addDaysIso(workDate, -step)))) backWork++;
    else break;
  }
  let fwdWork = 0;
  for (let step = 1; step <= 6; step++) {
    if (WORK_SHIFT_CODES.has(shiftAt(addDaysIso(workDate, step)))) fwdWork++;
    else break;
  }
  const totalConsecutiveWork = backWork + 1 + fwdWork;
  const maxAllowedConsecutiveWork = allowSixConsecutive
    ? Math.max(RULES.MAX_CONSECUTIVE_SHIFTS_DEFAULT, Number(maxConsecutiveWorkLimit || RULES.MAX_CONSECUTIVE_SHIFTS_DEFAULT))
    : RULES.PREFERRED_MAX_CONSECUTIVE_SHIFTS;

  if (totalConsecutiveWork > maxAllowedConsecutiveWork) {
    const streakStart = addDaysIso(workDate, -backWork);
    const streakEnd = addDaysIso(workDate, fwdWork);
    if (!allowSixConsecutive && totalConsecutiveWork === RULES.MAX_CONSECUTIVE_SHIFTS_DEFAULT) {
      return {
        valid: false,
        code: 'SELF_BOOKING_6_CONSECUTIVE_FORBIDDEN',
        streakLen: totalConsecutiveWork,
        maxAllowed: maxAllowedConsecutiveWork,
        message: `ห้ามกดขอเวรติดต่อกันถึง 6 เวรติด (เช่น DDDNNN): ${staff.full_name} จะมีเวรทำงานต่อเนื่อง ${totalConsecutiveWork} เวร (${streakStart} ถึง ${streakEnd}) — กดขอเวรได้สูงสุด ${maxAllowedConsecutiveWork} เวรติด (เช่น DDDNN) เฉพาะกรณีขาดคนจริงๆ เท่านั้นที่หัวหน้าหอผู้ป่วยจะจัด 6 เวรติด`
      };
    }
    return {
      valid: false,
      code: 'MAX_CONSECUTIVE_WORK_EXCEEDED',
      streakLen: totalConsecutiveWork,
      maxAllowed: maxAllowedConsecutiveWork,
      message: `ห้ามจัดหรือจองเวรทำงานติดต่อกันเกิน ${maxAllowedConsecutiveWork} เวรติด: ${staff.full_name} จะมีเวรทำงานต่อเนื่อง ${totalConsecutiveWork} เวร (${streakStart} ถึง ${streakEnd})`
    };
  }

  return { valid: true };
}

function normalizeCompensationAndTierConfig(compensationPolicy = {}, fairTierPolicy = null) {
  const defComp = SYSTEM_DEFAULTS.DEFAULT_COMPENSATION_POLICY;
  const defTierPol = SYSTEM_DEFAULTS.DEFAULT_FAIR_TIER_POLICY;
  const deductLeaveFromMinHours = fairTierPolicy && fairTierPolicy.deduct_leave_from_min_hours !== undefined
    ? Boolean(fairTierPolicy.deduct_leave_from_min_hours)
    : Boolean(defTierPol.deduct_leave_from_min_hours);
  const minThresholdMode = fairTierPolicy && fairTierPolicy.min_threshold_mode
    ? String(fairTierPolicy.min_threshold_mode).toUpperCase()
    : defTierPol.min_threshold_mode;
  const compPolicy = {
    rn_in_charge_rate: Math.max(0, Number(compensationPolicy?.rn_in_charge_rate ?? 0) || 0),
    pn_in_charge_rate: Math.max(0, Number(compensationPolicy?.pn_in_charge_rate ?? 0) || 0),
    ot_stack_shift_allowance: Boolean(compensationPolicy?.ot_stack_shift_allowance),
    holiday_pay_mode: String(compensationPolicy?.holiday_pay_mode || defComp.holiday_pay_mode).toUpperCase() === 'EXPLICIT_OT_ONLY'
      ? 'EXPLICIT_OT_ONLY'
      : 'AUTO_HOLIDAY_OT',
    ot_calc_mode: String(compensationPolicy?.ot_calc_mode || defComp.ot_calc_mode || 'SHIFT_FLAG').toUpperCase() === 'HOURLY_NET_EXCESS'
      ? 'HOURLY_NET_EXCESS'
      : 'SHIFT_FLAG',
    std_hours_per_day: Math.max(1, Number(compensationPolicy?.std_hours_per_day ?? defComp.std_hours_per_day) || defComp.std_hours_per_day)
  };
  return { compPolicy, deductLeaveFromMinHours, minThresholdMode };
}

function computeMonthWorkdayBaseline(days = [], holidayMap = {}, stdHoursPerDay = 8) {
  let standardWorkdays = 0;
  let weekendAndHolidayCount = 0;
  for (const dayIso of days) {
    const dt = new Date(`${dayIso}T00:00:00Z`);
    const dow = dt.getUTCDay();
    const isWeekend = dow === 0 || dow === 6;
    const isHol = Boolean(holidayMap && holidayMap[dayIso]);
    if (isWeekend || isHol) weekendAndHolidayCount++;
    else standardWorkdays++;
  }
  return {
    standardWorkdays,
    weekendAndHolidayCount,
    standardMonthlyHours: standardWorkdays * stdHoursPerDay
  };
}

/**
 * SSOT Helper: ดึงชุดบุคลากรประจำวอร์ด + บุคลากรที่มาขึ้นเวรข้ามวอร์ดในเดือนนั้นให้ตรงกันทุกโมดูล
 */
function resolveUnitMonthStaffBundle({
  storage,
  unitId,
  days = [],
  rosterEntries = [],
  allActiveStaff = null,
  includeInactiveAssigned = false
}) {
  const assignedList = includeInactiveAssigned
    ? (storage.getStaff ? storage.getStaff({ unitId }) : [])
    : (Array.isArray(allActiveStaff)
      ? allActiveStaff.filter(
        staffRec => (Array.isArray(staffRec.assigned_units) && staffRec.assigned_units.includes(unitId))
          || staffRec.primary_unit_id === unitId
      )
      : (storage.getStaff ? storage.getStaff({ unitId, activeOnly: true }) : []));

  const assignedStaffMap = new Map(assignedList.map(staffRec => [staffRec.staff_id, staffRec]));
  const monthStart = days[0] || '';
  const monthEnd = days[days.length - 1] || '';
  const extraCrossWardStaffIds = new Set();

  for (const entry of (rosterEntries || [])) {
    if (entry.unit_id && unitId && entry.unit_id !== unitId) continue;
    if (monthStart && entry.work_date < monthStart) continue;
    if (monthEnd && entry.work_date > monthEnd) continue;
    if (!assignedStaffMap.has(entry.staff_id)) {
      extraCrossWardStaffIds.add(entry.staff_id);
    }
  }

  const allUnitStaff = [...assignedList];
  if (extraCrossWardStaffIds.size > 0) {
    const poolSource = (!includeInactiveAssigned && Array.isArray(allActiveStaff))
      ? allActiveStaff
      : (storage.getStaff ? storage.getStaff() : []);
    for (const poolStaff of poolSource) {
      if (extraCrossWardStaffIds.has(poolStaff.staff_id)) {
        allUnitStaff.push({ ...poolStaff, is_cross_ward_staff: true });
      }
    }
  }

  const assignedActiveStaff = assignedList.filter(staffRec => staffRec.status === 'ACTIVE');
  const effectiveActiveStaff = allUnitStaff.filter(staffRec => staffRec.status === 'ACTIVE');

  return {
    assignedActiveStaff,
    effectiveActiveStaff,
    allUnitStaff,
    assignedStaffMap,
    extraCrossWardStaffIds
  };
}

function collectChronoWorkItemsForStaff({
  staff,
  days,
  cellsListByDate,
  cellsByDate,
  shiftMap,
  holidayMap,
  mealGroupMap,
  compPolicy
}) {
  const hmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  let countD = 0;
  let countN = 0;
  let countOT = 0;
  let countInQuotaOT = 0;
  let countExtraOT = 0;
  let countHolidayWork = 0;
  let countOFF = 0;
  let countLeave = 0;
  let countInCharge = 0;
  let totalHours = 0;
  let inChargeAllowance = 0;
  let mealAllowance = 0;
  const holidayWorkDates = [];
  const chronoWorkItems = [];

  for (const dayIso of days) {
    const dayCells = cellsListByDate
      ? (cellsListByDate.get(`${staff.staff_id}|${dayIso}`) || [])
      : (cellsByDate && cellsByDate[dayIso] ? [cellsByDate[dayIso]] : []);

    for (let cellIdx = 0; cellIdx < dayCells.length; cellIdx++) {
      const cell = dayCells[cellIdx];
      const def = shiftMap[cell.shift_code];
      if (!def) continue;

      if (cell.shift_code === 'D') countD++;
      else if (cell.shift_code === 'N') countN++;
      else if (def.shift_category === 'OFF') countOFF++;
      else if (def.shift_category === 'LEAVE') countLeave++;
      if (def.shift_category !== 'WORK') continue;

      const stdDefHours = Math.max(1, Number(def.hours_count || 12));
      let shiftHours = stdDefHours;
      if (hmRe.test(String(cell.custom_start_time || '')) && hmRe.test(String(cell.custom_end_time || ''))) {
        const [startHourNum, startMinNum] = String(cell.custom_start_time).split(':').map(Number);
        const [endHourNum, endMinNum] = String(cell.custom_end_time).split(':').map(Number);
        let mins = (endHourNum * 60 + endMinNum) - (startHourNum * 60 + startMinNum);
        if (mins <= 0) mins += 24 * 60;
        shiftHours = Math.round((mins / 60) * 100) / 100;
      }
      totalHours += shiftHours;

      const regRate = Number(staff.staff_type === 'RN' ? (def.rn_allowance_rate || 0) : (def.pn_allowance_rate || 0));
      const otRate = Number(staff.staff_type === 'RN' ? (def.rn_ot_rate || 0) : (def.pn_ot_rate || 0));
      const icRate = staff.staff_type === 'RN' ? compPolicy.rn_in_charge_rate : compPolicy.pn_in_charge_rate;
      const inChargePay = cell.duty_role === 'IN_CHARGE' ? icRate : 0;
      if (cell.duty_role === 'IN_CHARGE') {
        countInCharge++;
        inChargeAllowance += icRate;
      }

      const staffMealGroup = (staff.meal_group_id && mealGroupMap && mealGroupMap[staff.meal_group_id] && mealGroupMap[staff.meal_group_id].is_active !== false)
        ? mealGroupMap[staff.meal_group_id]
        : null;
      const isNightShift = cell.shift_code === 'N' || cell.shift_code === 'ด' || Boolean(def.is_overnight) || /^0[0-5]:/.test(String(def.start_time || ''));
      const isHeadUnitExempt = !staffMealGroup && String(staff.clinical_ladder || '').toUpperCase() === 'HEAD';
      const mealPay = staffMealGroup
        ? Number(isNightShift ? (staffMealGroup.night_rate || 0) : (staffMealGroup.day_rate || 0))
        : (isHeadUnitExempt ? 0 : Number(staff.staff_type === 'RN' ? (def.rn_meal_rate || 0) : (def.pn_meal_rate || 0)));
      mealAllowance += mealPay;

      const isHoliday = Boolean(holidayMap && holidayMap[dayIso]);
      if (cell.is_overtime) {
        countOT++;
        if (cell.ot_in_quota) countInQuotaOT++;
        else countExtraOT++;
      }
      if (isHoliday) {
        countHolidayWork++;
        if (!holidayWorkDates.includes(dayIso)) holidayWorkDates.push(dayIso);
      }

      chronoWorkItems.push({ dayIso, cellIdx, cell, shiftHours, stdDefHours, regRate, otRate, inChargePay, mealPay, isHoliday });
    }
  }

  return {
    countD, countN, countOT, countInQuotaOT, countExtraOT, countHolidayWork,
    holidayWorkDates, countOFF, countLeave, countInCharge, totalHours,
    inChargeAllowance, mealAllowance, chronoWorkItems
  };
}

/**
 * SSOT Per-Shift & Monthly Scheduled Compensation Calculator
 * รองรับครบทั้งโหมด SHIFT_FLAG และ HOURLY_NET_EXCESS ให้หน้าตารางเวร รายงานเงินเดือน และหน้าสแกนนิ้วตรงกัน 100%
 */
function computeStaffMonthlyShiftPayBreakdown({
  staff,
  unitId = '',
  days = [],
  cellsListByDate = null,
  cellsByDate = null,
  shiftMap = {},
  holidayMap = {},
  mealGroupMap = {},
  compensationPolicy = {},
  fairTierPolicy = null,
  standardMonthlyHoursOverride = null
}) {
  const { compPolicy, deductLeaveFromMinHours, minThresholdMode } = normalizeCompensationAndTierConfig(
    compensationPolicy,
    fairTierPolicy
  );
  const stdMonthHrs = standardMonthlyHoursOverride !== null && standardMonthlyHoursOverride !== undefined
    ? Number(standardMonthlyHoursOverride)
    : computeMonthWorkdayBaseline(days, holidayMap, compPolicy.std_hours_per_day).standardMonthlyHours;

  const originMeta = resolveStaffOriginMeta(staff, unitId);
  const isCrossWardStaffForUnit = Boolean(staff?.is_cross_ward_staff || originMeta.is_cross_ward);
  const collected = collectChronoWorkItemsForStaff({
    staff, days, cellsListByDate, cellsByDate, shiftMap, holidayMap, mealGroupMap, compPolicy
  });

  const minMetrics = computePersonalMinimumMetrics({
    standardMonthlyHours: stdMonthHrs,
    stdHoursPerDay: compPolicy.std_hours_per_day,
    leaveDaysCount: collected.countLeave,
    deductLeave: deductLeaveFromMinHours,
    minThresholdMode
  });
  const personalMinHours = minMetrics.personalMinHours;
  const personalOvertimeHoursDiff = Math.round((collected.totalHours - personalMinHours) * 100) / 100;
  const netOvertimeHours = Math.max(0, personalOvertimeHoursDiff);

  let regularAllowance = 0;
  let holidayAllowance = 0;
  let otBaseAllowance = 0;
  let otShiftAllowance = 0;
  const shiftPayMap = new Map();
  let cumQuotaHours = 0;

  for (const item of collected.chronoWorkItems) {
    const { dayIso, cellIdx, cell, shiftHours, stdDefHours, regRate, otRate, inChargePay, mealPay, isHoliday } = item;
    let itemRegPay = 0;
    let itemHolPay = 0;
    let itemOtBase = 0;
    let itemOtShift = 0;

    if (compPolicy.ot_calc_mode === 'HOURLY_NET_EXCESS') {
      const isDirectOtShift = Boolean(cell.is_overtime && (!cell.ot_in_quota || isCrossWardStaffForUnit));
      if (isDirectOtShift) {
        const ratio = shiftHours / stdDefHours;
        itemOtBase = otRate * ratio;
        if (compPolicy.ot_stack_shift_allowance) itemOtShift = regRate * ratio;
      } else {
        const prevCum = cumQuotaHours;
        cumQuotaHours = Math.round((cumQuotaHours + shiftHours) * 100) / 100;
        const regHrsInShift = Math.max(0, Math.min(shiftHours, personalMinHours - prevCum));
        const otHrsInShift = Math.max(0, Math.round((shiftHours - regHrsInShift) * 100) / 100);
        if (regHrsInShift > 0) {
          const regRatio = regHrsInShift / stdDefHours;
          if (isHoliday && compPolicy.holiday_pay_mode !== 'EXPLICIT_OT_ONLY') {
            itemHolPay = (otRate + (compPolicy.ot_stack_shift_allowance ? regRate : 0)) * regRatio;
          } else {
            itemRegPay = regRate * regRatio;
          }
        }
        if (otHrsInShift > 0) {
          const otRatio = otHrsInShift / stdDefHours;
          itemOtBase = otRate * otRatio;
          if (compPolicy.ot_stack_shift_allowance) itemOtShift = regRate * otRatio;
        }
      }
    } else if (cell.is_overtime) {
      itemOtBase = otRate;
      if (compPolicy.ot_stack_shift_allowance) itemOtShift = regRate;
    } else if (isHoliday) {
      if (compPolicy.holiday_pay_mode === 'EXPLICIT_OT_ONLY') {
        itemRegPay = regRate;
      } else {
        itemHolPay = otRate + (compPolicy.ot_stack_shift_allowance ? regRate : 0);
      }
    } else {
      itemRegPay = regRate;
    }

    regularAllowance += itemRegPay;
    holidayAllowance += itemHolPay;
    otBaseAllowance += itemOtBase;
    otShiftAllowance += itemOtShift;

    const round2Val = (numVal) => Math.round(numVal * 100) / 100;
    const cellReg = round2Val(itemRegPay);
    const cellHol = round2Val(itemHolPay);
    const cellOt = round2Val(itemOtBase + itemOtShift);
    const shiftAndOtTotal = round2Val(cellReg + cellOt + cellHol + inChargePay);
    const payDetail = {
      shift_hours: shiftHours,
      shift_minutes: Math.max(60, Math.round(shiftHours * 60)),
      regular_pay: cellReg,
      ot_pay: cellOt,
      holiday_pay: cellHol,
      in_charge_pay: inChargePay,
      meal_pay: mealPay,
      shift_allowance_only: cellReg,
      shift_and_ot_total: shiftAndOtTotal,
      total_pay: round2Val(shiftAndOtTotal + mealPay)
    };
    shiftPayMap.set(`${dayIso}|${cell.shift_code}|${cellIdx}`, payDetail);
    if (!shiftPayMap.has(`${dayIso}|${cell.shift_code}`)) {
      shiftPayMap.set(`${dayIso}|${cell.shift_code}`, payDetail);
    }
  }

  if (compPolicy.ot_calc_mode === 'HOURLY_NET_EXCESS') {
    regularAllowance = Math.round(regularAllowance * 100) / 100;
    holidayAllowance = Math.round(holidayAllowance * 100) / 100;
    otBaseAllowance = Math.round(otBaseAllowance * 100) / 100;
    otShiftAllowance = Math.round(otShiftAllowance * 100) / 100;
  }
  const otAllowance = compPolicy.ot_calc_mode === 'HOURLY_NET_EXCESS'
    ? Math.round((otBaseAllowance + otShiftAllowance) * 100) / 100
    : (otBaseAllowance + otShiftAllowance);

  return {
    countD: collected.countD,
    countN: collected.countN,
    countOT: collected.countOT,
    countInQuotaOT: collected.countInQuotaOT,
    countExtraOT: collected.countExtraOT,
    countHolidayWork: collected.countHolidayWork,
    holidayWorkDates: collected.holidayWorkDates,
    countOFF: collected.countOFF,
    countLeave: collected.countLeave,
    countInCharge: collected.countInCharge,
    totalHours: collected.totalHours,
    standardMonthlyHours: stdMonthHrs,
    leaveDeductionHours: minMetrics.leaveDeductionHours,
    personalMinHours,
    personalMinShifts: minMetrics.personalMinShifts,
    personalOvertimeHoursDiff,
    netOvertimeHours,
    inChargeAllowance: collected.inChargeAllowance,
    regularAllowance,
    holidayAllowance,
    otBaseAllowance,
    otShiftAllowance,
    otAllowance,
    mealAllowance: collected.mealAllowance,
    shiftPayMap
  };
}

function evaluateUnitMonthRoster({
  unit,
  staffList,
  rosterEntries,
  shiftMap,
  monthStr,
  quotaMap = {},
  dailyShiftQuotaMap = {},
  holidayMap = {},
  mealGroupMap = {},
  compensationPolicy = {},
  fairTierPolicy = null,
  shiftHeadcountPolicy = null
}) {
  const { days, lookbackStartIso } = getMonthDays(monthStr);
  const lookbackDates = enumerateDateRange(lookbackStartIso, addDaysIso(days[0], -1));
  const { compPolicy } = normalizeCompensationAndTierConfig(compensationPolicy, fairTierPolicy);
  const {
    standardWorkdays,
    weekendAndHolidayCount,
    standardMonthlyHours
  } = computeMonthWorkdayBaseline(days, holidayMap, compPolicy.std_hours_per_day);
  const homeUnitStaffList = staffList.filter(
    staffRec => !(staffRec.is_cross_ward_staff || resolveStaffOriginMeta(staffRec, unit?.unit_id || '').is_cross_ward)
  );

  const cellMap = {};
  for (const r of rosterEntries) {
    if (!cellMap[r.staff_id]) cellMap[r.staff_id] = {};
    cellMap[r.staff_id][r.work_date] = r;
  }

  const violations = [];
  const cellWarnings = {};
  const addCellIssue = (staffId, dateStr, severity, code, message) => {
    const key = `${staffId}_${dateStr}`;
    if (!cellWarnings[key]) cellWarnings[key] = [];
    cellWarnings[key].push({ severity, code, message });
    violations.push({ severity, code, staff_id: staffId, work_date: dateStr, message });
  };

  const maxConsecutiveWork = Number(unit?.max_consecutive_shifts || RULES.MAX_CONSECUTIVE_SHIFTS_DEFAULT);
  const maxConsecutiveOff = clampMaxConsecutiveOffDays(unit?.max_consecutive_off_days);
  const unitDefaultOffQuota = Number(unit?.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA);

  for (const st of staffList) {
    const sCells = cellMap[st.staff_id] || {};
    const orderedDates = [...lookbackDates, ...days];
    const lookbackCount = lookbackDates.length;

    let consecutiveWork = 0;
    let consecutiveD = 0;
    let consecutiveN = 0;
    let consecutiveOff = 0;

    if (st.staff_type === 'RN' && st.license_no && st.license_expiry_date) {
      const firstDay = days[0];
      const daysLeft = diffDays(st.license_expiry_date, firstDay);
      if (daysLeft >= 0 && daysLeft <= 60) {
        violations.push({
          severity: 'WARNING',
          code: 'RN_LICENSE_EXPIRING_SOON',
          staff_id: st.staff_id,
          work_date: st.license_expiry_date,
          message: `${st.full_name} (RN) ใบประกอบวิชาชีพ (${st.license_no}) จะหมดอายุวันที่ ${st.license_expiry_date} (เหลือ ${daysLeft} วัน)`
        });
      }
    }

    for (let i = 0; i < orderedDates.length; i++) {
      const dStr = orderedDates[i];
      const cell = sCells[dStr];
      const code = cell?.shift_code || '';
      const def = shiftMap[code];
      const isWork = def && def.shift_category === 'WORK';
      const isOffOrLeave = OFF_CODES.has(code);

      consecutiveWork = isWork ? consecutiveWork + 1 : 0;
      consecutiveD = code === 'D' ? consecutiveD + 1 : 0;
      consecutiveN = code === 'N' ? consecutiveN + 1 : 0;
      consecutiveOff = isOffOrLeave ? consecutiveOff + 1 : 0;

      if (i < lookbackCount) continue;

      const prevDate = orderedDates[i - 1];
      const prevCell = sCells[prevDate];

      if (prevCell?.shift_code === 'N' && code === 'D') {
        addCellIssue(
          st.staff_id,
          dStr,
          'CRITICAL',
          'N_TO_D_24H_CLASH',
          `ห้ามจัดเวรชน 24 ชม. รูปแบบ ND: ${st.full_name} ลงเวร N วันที่ ${prevDate} แล้วต่อเวร D วันที่ ${dStr} ทันที`
        );
      }

      // หมายเหตุ: รูปแบบ N_D (N -> หยุด 1 วัน -> D) อนุญาตให้ระบบ/หัวหน้าจัดตารางได้ตามเกณฑ์หน้างาน (แต่บล็อกไม่ให้พยาบาลกดขอเวร N_D เอง)

      if (code === 'D' && consecutiveD > 3) {
        addCellIssue(
          st.staff_id,
          dStr,
          'CRITICAL',
          'CONSECUTIVE_D_EXCEEDED',
          `ห้ามขึ้นเวร D เกิน 3 วันติด (สูงสุด 3 วัน): ${st.full_name} มีเวร D ติดต่อกันเป็นวันที่ ${consecutiveD} (วันที่ ${dStr})`
        );
      }

      if (code === 'N' && consecutiveN > 3) {
        addCellIssue(
          st.staff_id,
          dStr,
          'CRITICAL',
          'CONSECUTIVE_N_EXCEEDED',
          `ห้ามขึ้นเวร N เกิน 3 วันติด (สูงสุด 3 คืน): ${st.full_name} มีเวร N ติดต่อกันเป็นคืนที่ ${consecutiveN} (วันที่ ${dStr})`
        );
      }

      if (isOffOrLeave && consecutiveOff > maxConsecutiveOff) {
        addCellIssue(
          st.staff_id,
          dStr,
          'CRITICAL',
          'MAX_CONSECUTIVE_OFF_EXCEEDED',
          `ขอหยุดต่อเนื่องห้ามเกิน ${maxConsecutiveOff} วัน: ${st.full_name} หยุดต่อเนื่องเป็นวันที่ ${consecutiveOff} (วันที่ ${dStr})`
        );
      }

      const preferredMaxWork = Math.min(RULES.PREFERRED_MAX_CONSECUTIVE_SHIFTS, Math.max(1, maxConsecutiveWork - 1));
      if (isWork && consecutiveWork > preferredMaxWork) {
        const isSixStreak = consecutiveWork === maxConsecutiveWork;
        addCellIssue(
          st.staff_id,
          dStr,
          'WARNING',
          'FATIGUE_MAX_CONSECUTIVE',
          isSixStreak
            ? `ข้อสังเกตจัดเวร ${consecutiveWork} เวรติด (เช่น DDDNNN): ${st.full_name} ขึ้นเวร 12 ชม. ติดต่อกันครบ ${consecutiveWork} เวร (วันที่ ${dStr}) — ควรจัดเฉพาะกรณีอัตรากำลังไม่เพียงพอ`
            : `ความเหนื่อยล้าสะสม: ${st.full_name} ขึ้นเวร 12 ชม. รวมติดต่อกันเป็นวันที่ ${consecutiveWork} (เกินเพดานแผนก ${maxConsecutiveWork} เวร)`
        );
      }

      if (isWork && st.staff_type === 'RN' && st.license_expiry_date && st.license_expiry_date < dStr) {
        addCellIssue(
          st.staff_id,
          dStr,
          'CRITICAL',
          'RN_LICENSE_EXPIRED',
          `ใบประกอบวิชาชีพของ ${st.full_name} (RN) หมดอายุแล้ว (${st.license_expiry_date}) ห้ามขึ้นปฏิบัติการ RN`
        );
      }
    }
  }

  // 2. Daily Skill-Mix & Role-Specific Min-Max Quota Heatmap (RN Day 7-8, Night 6 | PN Day 4, Night 4)
  const dailyHeatmap = {};
  let requiredMinMonthD = 0;
  let requiredMaxMonthD = 0;
  let requiredMinMonthN = 0;
  let requiredMaxMonthN = 0;
  let requiredMinMonthRn = 0;
  let requiredMinMonthPn = 0;

  for (const dStr of days) {
    const dailyQuota = getEffectiveDailyShiftQuota({
      unit,
      activeStaff: homeUnitStaffList,
      dailyOverrideMap: dailyShiftQuotaMap,
      workDate: dStr,
      shiftHeadcountPolicy
    });
    requiredMinMonthD += dailyQuota.minTotalD;
    requiredMaxMonthD += dailyQuota.maxTotalD;
    requiredMinMonthN += dailyQuota.minTotalN;
    requiredMaxMonthN += dailyQuota.maxTotalN;
    requiredMinMonthRn += dailyQuota.requiredRnWorkTotal;
    requiredMinMonthPn += dailyQuota.requiredPnWorkTotal;

    const dayBucket = {
      D: {
        rn: 0,
        pn: 0,
        regularRn: 0,
        regularPn: 0,
        nonHeadcountRn: 0,
        nonHeadcountPn: 0,
        total: 0,
        regularTotal: 0,
        inCharge: 0,
        ot: 0,
        quota: dailyQuota.quotaD,
        minTotal: dailyQuota.minTotalD,
        maxTotal: dailyQuota.maxTotalD,
        minRn: dailyQuota.effectiveMinRnD,
        maxRn: dailyQuota.effectiveMaxRnD,
        minPn: dailyQuota.effectiveMinPnD,
        maxPn: dailyQuota.effectiveMaxPnD,
        rnLabel: dailyQuota.rnDayLabel,
        pnLabel: dailyQuota.pnDayLabel,
        totalLabel: dailyQuota.totalDayLabel,
        hasOverride: dailyQuota.hasOverrideD,
        status: 'OK',
        issues: []
      },
      N: {
        rn: 0,
        pn: 0,
        regularRn: 0,
        regularPn: 0,
        nonHeadcountRn: 0,
        nonHeadcountPn: 0,
        total: 0,
        regularTotal: 0,
        inCharge: 0,
        ot: 0,
        quota: dailyQuota.quotaN,
        minTotal: dailyQuota.minTotalN,
        maxTotal: dailyQuota.maxTotalN,
        minRn: dailyQuota.effectiveMinRnN,
        maxRn: dailyQuota.effectiveMaxRnN,
        minPn: dailyQuota.effectiveMinPnN,
        maxPn: dailyQuota.effectiveMaxPnN,
        rnLabel: dailyQuota.rnNightLabel,
        pnLabel: dailyQuota.pnNightLabel,
        totalLabel: dailyQuota.totalNightLabel,
        hasOverride: dailyQuota.hasOverrideN,
        status: 'OK',
        issues: []
      },
      OFF: {
        total: 0,
        rn: 0,
        pn: 0,
        nonHeadcountRn: 0,
        nonHeadcountPn: 0,
        maxOffToday: dailyQuota.maxOffToday,
        autoMaxOffToday: dailyQuota.autoMaxOffToday,
        maxRnOffToday: dailyQuota.maxRnOffToday,
        maxPnOffToday: dailyQuota.maxPnOffToday,
        normalRnOffToday: dailyQuota.normalRnOffToday,
        remainingOffSlots: dailyQuota.maxOffToday,
        remainingRnOffSlots: dailyQuota.maxRnOffToday,
        remainingPnOffSlots: dailyQuota.maxPnOffToday,
        hasOverride: dailyQuota.hasMaxOffOverride || dailyQuota.hasRnOffOverride || dailyQuota.hasPnOffOverride,
        status: 'OK',
        issues: []
      },
      dailyQuotaMeta: dailyQuota
    };

    for (const st of staffList) {
      const cell = cellMap[st.staff_id]?.[dStr];
      if (!cell) continue;
      const countedHeadcount = isStaffCountedInShiftQuota(st, shiftHeadcountPolicy);
      if (cell.shift_code === 'D' || cell.shift_code === 'N') {
        const b = dayBucket[cell.shift_code];
        const inQuota = countsTowardDailyQuota(cell, st, shiftHeadcountPolicy);
        if (countedHeadcount) b.total++;
        if (cell.is_overtime) {
          b.ot++;
          if (cell.ot_in_quota) b.inQuotaOt = (b.inQuotaOt || 0) + 1;
          else b.extraOt = (b.extraOt || 0) + 1;
        }
        if (inQuota) b.regularTotal++;

        if (st.staff_type === 'RN') {
          if (countedHeadcount) b.rn++;
          else b.nonHeadcountRn++;
          if (inQuota) b.regularRn++;
          if (cell.duty_role === 'IN_CHARGE') b.inCharge++;
        } else {
          if (countedHeadcount) b.pn++;
          else b.nonHeadcountPn++;
          if (inQuota) b.regularPn++;
        }
      } else if (OFF_CODES.has(cell.shift_code)) {
        if (countedHeadcount) {
          dayBucket.OFF.total++;
          if (st.staff_type === 'RN') dayBucket.OFF.rn++;
          else dayBucket.OFF.pn++;
        } else {
          if (st.staff_type === 'RN') dayBucket.OFF.nonHeadcountRn++;
          else dayBucket.OFF.nonHeadcountPn++;
        }
      }
    }

    dayBucket.OFF.remainingOffSlots = dailyQuota.maxOffToday - dayBucket.OFF.total;
    dayBucket.OFF.remainingRnOffSlots = dailyQuota.maxRnOffToday - dayBucket.OFF.rn;
    dayBucket.OFF.remainingPnOffSlots = dailyQuota.maxPnOffToday - dayBucket.OFF.pn;

    if (dayBucket.OFF.total > dailyQuota.maxOffToday || (!dailyQuota.hasMaxOffOverride && (dayBucket.OFF.rn > dailyQuota.maxRnOffToday || dayBucket.OFF.pn > dailyQuota.maxPnOffToday))) {
      dayBucket.OFF.status = 'CRITICAL';
      const msg = `วันที่ ${dStr}: มีผู้หยุดเกินเพดานรายวัน (RN หยุด ${dayBucket.OFF.rn}/${dailyQuota.maxRnOffToday}, PN หยุด ${dayBucket.OFF.pn}/${dailyQuota.maxPnOffToday}, รวม ${dayBucket.OFF.total}/${dailyQuota.maxOffToday} คน)`;
      dayBucket.OFF.issues.push(msg);
      violations.push({ severity: 'WARNING', code: 'DAILY_OFF_QUOTA_EXCEEDED', staff_id: null, work_date: dStr, message: msg });
    } else if (dayBucket.OFF.remainingOffSlots === 0 && dailyQuota.maxOffToday > 0) {
      dayBucket.OFF.status = 'FULL';
    }

    const checkShiftBucket = (shiftCode, bucket) => {
      const shiftTitle = shiftCode === 'D' ? 'เวร D (07:00-19:00)' : 'เวร N (19:00-07:00)';
      if (bucket.maxTotal === 0 && bucket.total === 0) {
        bucket.status = 'OK';
        return;
      }
      if (bucket.rn === 0 && bucket.pn === 0) {
        bucket.status = 'EMPTY';
        return;
      }
      if (bucket.minRn > 0 && bucket.rn === 0 && bucket.pn > 0) {
        bucket.status = 'CRITICAL';
        const msg = `วันที่ ${dStr} ${shiftTitle}: มีแต่ PN (${bucket.pn} คน) ไม่มีพยาบาลวิชาชีพ (RN = 0)`;
        bucket.issues.push(msg);
        violations.push({ severity: 'CRITICAL', code: 'ZERO_RN_SHIFT', staff_id: null, work_date: dStr, shift_code: shiftCode, message: msg });
      } else if (bucket.rn < bucket.minRn) {
        bucket.status = 'CRITICAL';
        const msg = `วันที่ ${dStr} ${shiftTitle}: จำนวน RN ไม่ครบโควตาขั้นต่ำ (${bucket.rn}/${bucket.rnLabel} คน)`;
        bucket.issues.push(msg);
        violations.push({ severity: 'CRITICAL', code: 'MIN_RN_SHORTAGE', staff_id: null, work_date: dStr, shift_code: shiftCode, message: msg });
      }

      if (bucket.regularRn > bucket.maxRn) {
        if (bucket.status === 'OK') bucket.status = 'WARNING';
        const msg = `วันที่ ${dStr} ${shiftTitle}: จัดเวรปกติ RN เกินเพดานโควตา (${bucket.regularRn}/${bucket.rnLabel} คน)`;
        bucket.issues.push(msg);
        violations.push({ severity: 'WARNING', code: 'MAX_RN_EXCEEDED', staff_id: null, work_date: dStr, shift_code: shiftCode, message: msg });
      }

      if (bucket.rn > 0 && bucket.inCharge === 0) {
        if (bucket.status === 'OK') bucket.status = 'WARNING';
        const msg = `วันที่ ${dStr} ${shiftTitle}: ยังไม่ได้กำหนด${DUTY_ROLE_LABELS.IN_CHARGE} (RN ⭐)`;
        bucket.issues.push(msg);
        violations.push({ severity: 'WARNING', code: 'MISSING_IN_CHARGE', staff_id: null, work_date: dStr, shift_code: shiftCode, message: msg });
      }

      if (bucket.pn < bucket.minPn) {
        if (bucket.status === 'OK') bucket.status = 'WARNING';
        const msg = `วันที่ ${dStr} ${shiftTitle}: จำนวน PN ต่ำกว่าโควตาขั้นต่ำ (${bucket.pn}/${bucket.pnLabel} คน)`;
        bucket.issues.push(msg);
        violations.push({ severity: 'WARNING', code: 'MIN_PN_SHORTAGE', staff_id: null, work_date: dStr, shift_code: shiftCode, message: msg });
      } else if (bucket.regularPn > bucket.maxPn) {
        if (bucket.status === 'OK') bucket.status = 'WARNING';
        const msg = `วันที่ ${dStr} ${shiftTitle}: จัดเวรปกติ PN เกินเพดานโควตา (${bucket.regularPn}/${bucket.pnLabel} คน)`;
        bucket.issues.push(msg);
        violations.push({ severity: 'WARNING', code: 'MAX_PN_EXCEEDED', staff_id: null, work_date: dStr, shift_code: shiftCode, message: msg });
      }

      if (bucket.total < bucket.minTotal) {
        if (bucket.status === 'OK') bucket.status = 'WARNING';
        const msg = `วันที่ ${dStr} ${shiftTitle}: จำนวนคนรวมในกะยังไม่ครบโควตาขั้นต่ำ (${bucket.total}/${bucket.totalLabel} คน)`;
        bucket.issues.push(msg);
        violations.push({ severity: 'WARNING', code: 'SHIFT_TOTAL_QUOTA_SHORTAGE', staff_id: null, work_date: dStr, shift_code: shiftCode, message: msg });
      } else if (bucket.regularTotal > bucket.maxTotal) {
        if (bucket.status === 'OK') bucket.status = 'WARNING';
        const msg = `วันที่ ${dStr} ${shiftTitle}: จัดเวรปกติรวมเกินเพดานโควตากะ (${bucket.regularTotal}/${bucket.totalLabel} คน)`;
        bucket.issues.push(msg);
        violations.push({ severity: 'WARNING', code: 'SHIFT_TOTAL_QUOTA_EXCEEDED', staff_id: null, work_date: dStr, shift_code: shiftCode, message: msg });
      }
    };

    checkShiftBucket('D', dayBucket.D);
    checkShiftBucket('N', dayBucket.N);
    dailyHeatmap[dStr] = dayBucket;
  }

  // 3. Staff Monthly Stats + Off-Quota Tracking + Payroll (SSOT ร่วมกับหน้าสแกนนิ้ว 100%)
  const staffStats = staffList.map(st => {
    const sCells = cellMap[st.staff_id] || {};
    const payBreak = computeStaffMonthlyShiftPayBreakdown({
      staff: st,
      unitId: unit?.unit_id || '',
      days,
      cellsByDate: sCells,
      shiftMap,
      holidayMap,
      mealGroupMap,
      compensationPolicy,
      fairTierPolicy,
      standardMonthlyHoursOverride: standardMonthlyHours
    });

    const effectiveOffQuota = quotaMap[st.staff_id] !== undefined
      ? Number(quotaMap[st.staff_id])
      : (st.base_off_quota !== null && st.base_off_quota !== undefined ? Number(st.base_off_quota) : unitDefaultOffQuota);
    const usedOffTotal = payBreak.countOFF + payBreak.countLeave;

    if (usedOffTotal > effectiveOffQuota) {
      violations.push({
        severity: 'WARNING',
        code: 'OFF_QUOTA_EXCEEDED',
        staff_id: st.staff_id,
        work_date: null,
        message: `${st.full_name} มีวันหยุด/ลารวม ${usedOffTotal} วัน เกินโควตาที่ตั้งไว้ (${effectiveOffQuota} วัน)`
      });
    }

    const shiftTotalAllowance = payBreak.inChargeAllowance + payBreak.regularAllowance + payBreak.holidayAllowance + payBreak.otAllowance;

    return {
      staff_id: st.staff_id,
      employee_code: st.employee_code,
      full_name: st.full_name,
      staff_type: st.staff_type,
      clinical_ladder: st.clinical_ladder,
      count_in_shift_quota: st.count_in_shift_quota === undefined ? null : st.count_in_shift_quota,
      counts_in_shift_quota: isStaffCountedInShiftQuota(st, shiftHeadcountPolicy),
      count_d: payBreak.countD,
      count_n: payBreak.countN,
      count_work_total: payBreak.countD + payBreak.countN,
      count_in_charge: payBreak.countInCharge,
      count_ot: payBreak.countOT,
      count_in_quota_ot: payBreak.countInQuotaOT,
      count_extra_ot: payBreak.countExtraOT,
      count_holiday_work: payBreak.countHolidayWork,
      holiday_work_dates: payBreak.holidayWorkDates,
      count_off: payBreak.countOFF,
      count_leave: payBreak.countLeave,
      leave_deduction_hours: payBreak.leaveDeductionHours,
      used_off_total: usedOffTotal,
      off_quota: effectiveOffQuota,
      remaining_off_quota: effectiveOffQuota - usedOffTotal,
      total_hours: payBreak.totalHours,
      standard_monthly_hours: standardMonthlyHours,
      personal_min_hours: payBreak.personalMinHours,
      personal_min_shifts: payBreak.personalMinShifts,
      overtime_hours_diff: payBreak.totalHours - standardMonthlyHours,
      personal_overtime_hours_diff: payBreak.personalOvertimeHoursDiff,
      net_overtime_hours: payBreak.netOvertimeHours,
      in_charge_allowance: payBreak.inChargeAllowance,
      regular_allowance: payBreak.regularAllowance,
      holiday_allowance: payBreak.holidayAllowance,
      ot_base_allowance: payBreak.otBaseAllowance,
      ot_shift_allowance: payBreak.otShiftAllowance,
      ot_allowance: payBreak.otAllowance,
      meal_allowance: payBreak.mealAllowance,
      shift_total_allowance: shiftTotalAllowance,
      total_allowance: shiftTotalAllowance + payBreak.mealAllowance
    };
  });

  // 4. Monthly Coupled Capacity Balance (แยกสาย RN / PN และรวมทั้งแผนก — เฉพาะบุคลากรประจำวอร์ดที่นับเป็นอัตรากำลังจริง)
  const countedStaffList = homeUnitStaffList.filter(s => isStaffCountedInShiftQuota(s, shiftHeadcountPolicy));
  const rnStaffCount = countedStaffList.filter(s => s.staff_type === 'RN').length;
  const pnStaffCount = countedStaffList.length - rnStaffCount;
  const totalStaffDays = countedStaffList.length * days.length;
  const totalRnDays = rnStaffCount * days.length;
  const totalPnDays = pnStaffCount * days.length;

  const requiredMonthD = requiredMaxMonthD;
  const requiredMonthN = requiredMaxMonthN;
  const requiredMinMonthSlots = requiredMinMonthD + requiredMinMonthN;
  const requiredMonthShiftSlots = requiredMaxMonthD + requiredMaxMonthN;

  const unitMaxOffPool = totalStaffDays - requiredMinMonthSlots;
  const rnMaxOffPool = totalRnDays - requiredMinMonthRn;
  const pnMaxOffPool = totalPnDays - requiredMinMonthPn;

  const recommendedRnOffQuota = rnStaffCount > 0 ? Math.max(0, Math.ceil(rnMaxOffPool / rnStaffCount)) : 0;
  const recommendedPnOffQuota = pnStaffCount > 0 ? Math.max(0, Math.ceil(pnMaxOffPool / pnStaffCount)) : 0;
  const recommendedOffQuotaPerStaff = countedStaffList.length > 0
    ? Math.max(0, Math.floor(unitMaxOffPool / countedStaffList.length))
    : 0;
  const avgOffPerStaff = countedStaffList.length > 0
    ? Number((Math.max(0, unitMaxOffPool) / countedStaffList.length).toFixed(1))
    : 0;
  const sumPersonalOffQuotas = staffStats.reduce((acc, s) => acc + s.off_quota, 0);
  const totalUsedOffDays = staffStats.reduce((acc, s) => acc + s.used_off_total, 0);
  const totalScheduledWorkShifts = staffStats.reduce((acc, s) => acc + s.count_work_total, 0);
  const totalScheduledOtShifts = staffStats.reduce((acc, s) => acc + s.count_ot, 0);

  if (unitMaxOffPool < 0 || rnMaxOffPool < 0 || pnMaxOffPool < 0) {
    const shortTotal = Math.max(0, -unitMaxOffPool, -rnMaxOffPool, -pnMaxOffPool);
    violations.push({
      severity: 'WARNING',
      code: 'UNIT_SHIFT_QUOTA_NEEDS_OT',
      staff_id: null,
      work_date: null,
      message: `เกณฑ์โควตากะขั้นต่ำทั้งเดือนสูงกว่ากำลังคนปกติของแผนก ต้องใช้เวรเสริม OT หรือเพิ่มบุคลากรอย่างน้อย ${shortTotal} กะ`
    });
  }

  const monthlyCapacityBalance = {
    activeStaffCount: staffList.length,
    rnStaffCount,
    pnStaffCount,
    daysInMonth: days.length,
    totalStaffDays,
    requiredMinMonthD,
    requiredMaxMonthD,
    requiredMinMonthN,
    requiredMaxMonthN,
    requiredMonthD,
    requiredMonthN,
    requiredMinMonthSlots,
    requiredMonthShiftSlots,
    unitMaxOffPool,
    rnMaxOffPool,
    pnMaxOffPool,
    recommendedRnOffQuota,
    recommendedPnOffQuota,
    avgOffPerStaff,
    recommendedOffQuotaPerStaff,
    sumPersonalOffQuotas,
    totalUsedOffDays,
    remainingUnitOffPool: unitMaxOffPool - totalUsedOffDays,
    totalScheduledWorkShifts,
    totalScheduledOtShifts,
    needsOvertimeToFillQuota: unitMaxOffPool < 0 || rnMaxOffPool < 0 || pnMaxOffPool < 0
  };

  const criticalCount = violations.filter(v => v.severity === 'CRITICAL').length;
  const warningCount = violations.filter(v => v.severity === 'WARNING').length;

  return {
    days,
    cellMap,
    cellWarnings,
    dailyHeatmap,
    staffStats,
    compensationPolicy: compPolicy,
    standardWorkdays,
    weekendAndHolidayCount,
    standardMonthlyHours,
    monthlyCapacityBalance,
    violations,
    summary: {
      criticalCount,
      warningCount,
      isSafeToPublish: criticalCount === 0
    }
  };
}

/**
 * ตรวจสอบคำขอแลกเวร:
 *  - ห้ามจอง/แลกเวรเกิน 2 เดือนล่วงหน้า
 *  - บังคับ RN <-> RN และ PN <-> PN
 *  - บล็อก ND (ชน 24 ชม.), บล็อก NXD (ดึก-หยุด 1 วัน-เช้า), ห้าม D เกิน 3 วันติด, ห้าม N เกิน 3 วันติด และห้ามหยุดต่อเนื่องเกิน 9 วัน (รองรับ DDDNN)
 */
function validateSwapRequest({ requester, target, requesterDate, targetDate, storage, unit = null }) {
  if (!requester) return { valid: false, message: 'ไม่พบข้อมูลผู้ขอแลกเวร' };
  if (!target) return { valid: false, message: 'กรุณาเลือกผู้รับแลกเวร' };
  if (requester.staff_id === target.staff_id) return { valid: false, message: 'ไม่สามารถแลกเวรกับตนเองได้' };

  if (requester.staff_type !== target.staff_type) {
    return {
      valid: false,
      message: `ไม่อนุญาตให้แลกเวรข้ามสายวิชาชีพ (${requester.staff_type} กับ ${target.staff_type}) ต้องแลกเฉพาะ RN ↔ RN หรือ PN ↔ PN เท่านั้น`
    };
  }

  const swapDateA = requesterDate;
  const swapDateB = targetDate || requesterDate;
  const horizonSettings = resolveHorizonSettings(storage);

  for (const dCheck of [swapDateA, swapDateB]) {
    const horizon = checkAdvanceBookingHorizon(dCheck, null, horizonSettings);
    if (!horizon.valid) return horizon;
  }

  const maxConsecutiveOff = clampMaxConsecutiveOffDays(unit?.max_consecutive_off_days);
  const minD = [addDaysIso(swapDateA, -10), addDaysIso(swapDateB, -10)].sort()[0];
  const maxD = [addDaysIso(swapDateA, 10), addDaysIso(swapDateB, 10)].sort()[1];
  const rows = storage.getRosterRange({ startDate: minD, endDate: maxD });

  const getShift = (staffId, d) => rows.find(r => r.staff_id === staffId && r.work_date === d)?.shift_code || '';

  const reqOrigOnA = getShift(requester.staff_id, swapDateA) || 'OFF';
  const tgtOrigOnB = getShift(target.staff_id, swapDateB) || 'OFF';

  if (swapDateA === swapDateB && reqOrigOnA === tgtOrigOnB) {
    return { valid: false, message: `ทั้งสองคนมีรหัสเวรเดียวกัน (${reqOrigOnA}) ในวันที่ ${swapDateA} อยู่แล้ว` };
  }

  const simShift = (staffId, d) => {
    if (swapDateA === swapDateB && d === swapDateA) {
      if (staffId === requester.staff_id) return tgtOrigOnB;
      if (staffId === target.staff_id) return reqOrigOnA;
    } else {
      if (staffId === requester.staff_id && d === swapDateA) return 'OFF';
      if (staffId === requester.staff_id && d === swapDateB) return tgtOrigOnB;
      if (staffId === target.staff_id && d === swapDateB) return 'OFF';
      if (staffId === target.staff_id && d === swapDateA) return reqOrigOnA;
    }
    return getShift(staffId, d);
  };

  for (const person of [requester, target]) {
    for (const centerDate of new Set([swapDateA, swapDateB])) {
      const dm3 = addDaysIso(centerDate, -3);
      const dm2 = addDaysIso(centerDate, -2);
      const dm1 = addDaysIso(centerDate, -1);
      const dp1 = addDaysIso(centerDate, 1);
      const dp2 = addDaysIso(centerDate, 2);
      const dp3 = addDaysIso(centerDate, 3);

      const ndPairs = [
        [dm1, centerDate],
        [centerDate, dp1]
      ];
      for (const [p1, p2] of ndPairs) {
        if (simShift(person.staff_id, p1) === 'N' && simShift(person.staff_id, p2) === 'D') {
          return {
            valid: false,
            code: 'N_TO_D_24H_CLASH',
            message: `แลกเวรไม่ได้: จะทำให้ ${person.full_name} เกิดรูปแบบเวรต้องห้าม ND ชน 24 ชม. (เวร N วันที่ ${p1} ➔ เวร D วันที่ ${p2})`
          };
        }
      }

      const nxdTriplets = [
        [dm2, dm1, centerDate],
        [dm1, centerDate, dp1],
        [centerDate, dp1, dp2]
      ];
      for (const [t1, t2, t3] of nxdTriplets) {
        if (simShift(person.staff_id, t1) === 'N' && isOffOrUnassignedCode(simShift(person.staff_id, t2)) && simShift(person.staff_id, t3) === 'D') {
          return {
            valid: false,
            code: 'NXD_PATTERN_FORBIDDEN',
            message: `แลกเวรไม่ได้: จะทำให้ ${person.full_name} เกิดรูปแบบ N_D (เวร N วันที่ ${t1} ➔ หยุด ${t2} ➔ เวร D วันที่ ${t3}) ซึ่งไม่อนุญาตให้กดขอหรือแลกเวรเอง`
          };
        }
      }

      const quadruplets = [
        [dm3, dm2, dm1, centerDate],
        [dm2, dm1, centerDate, dp1],
        [dm1, centerDate, dp1, dp2],
        [centerDate, dp1, dp2, dp3]
      ];
      for (const [d1, d2, d3, d4] of quadruplets) {
        if (simShift(person.staff_id, d1) === 'D' && simShift(person.staff_id, d2) === 'D' && simShift(person.staff_id, d3) === 'D' && simShift(person.staff_id, d4) === 'D') {
          return {
            valid: false,
            message: `แลกเวรไม่ได้: จะทำให้ ${person.full_name} มีเวร D ติดต่อกันเกิน 3 วัน (${d1} ถึง ${d4})`
          };
        }
        if (simShift(person.staff_id, d1) === 'N' && simShift(person.staff_id, d2) === 'N' && simShift(person.staff_id, d3) === 'N' && simShift(person.staff_id, d4) === 'N') {
          return {
            valid: false,
            message: `แลกเวรไม่ได้: จะทำให้ ${person.full_name} มีเวร N ติดต่อกันเกิน 3 คืน (${d1} ถึง ${d4})`
          };
        }
      }

      // ห้ามขอแลกเวรจนทำให้ตนเองหรือคู่แลกมีเวรทำงานติดต่อกันถึง 6 เวรติด (เช่น DDDNNN — จัดได้เฉพาะหัวหน้ากรณีขาดคน)
      if (WORK_SHIFT_CODES.has(simShift(person.staff_id, centerDate))) {
        let backW = 0;
        for (let step = 1; step <= 6; step++) {
          if (WORK_SHIFT_CODES.has(simShift(person.staff_id, addDaysIso(centerDate, -step)))) backW++;
          else break;
        }
        let fwdW = 0;
        for (let step = 1; step <= 6; step++) {
          if (WORK_SHIFT_CODES.has(simShift(person.staff_id, addDaysIso(centerDate, step)))) fwdW++;
          else break;
        }
        const totalSwapWork = backW + 1 + fwdW;
        if (totalSwapWork > RULES.PREFERRED_MAX_CONSECUTIVE_SHIFTS) {
          const sStart = addDaysIso(centerDate, -backW);
          const sEnd = addDaysIso(centerDate, fwdW);
          return {
            valid: false,
            code: 'SELF_BOOKING_6_CONSECUTIVE_FORBIDDEN',
            message: `แลกเวรไม่ได้: จะทำให้ ${person.full_name} มีเวรทำงานติดต่อกันถึง ${totalSwapWork} เวร (${sStart} ถึง ${sEnd}) เช่น DDDNNN (แลกเวรต่อเนื่องได้สูงสุด ${RULES.PREFERRED_MAX_CONSECUTIVE_SHIFTS} เวรติด)`
          };
        }
      }
    }

    // ตรวจไม่ให้เกิดวันหยุดต่อเนื่องเกิน 9 วันหลังสลับเวร
    const winDates = enumerateDateRange(minD, maxD);
    let offRun = 0;
    for (const d of winDates) {
      if (OFF_CODES.has(simShift(person.staff_id, d))) {
        offRun++;
        if (offRun > maxConsecutiveOff) {
          return {
            valid: false,
            message: `แลกเวรไม่ได้: จะทำให้ ${person.full_name} มีวันหยุดต่อเนื่องเกิน ${maxConsecutiveOff} วัน`
          };
        }
      } else {
        offRun = 0;
      }
    }
  }

  return {
    valid: true,
    requesterOriginalShift: reqOrigOnA,
    targetOriginalShift: tgtOrigOnB
  };
}

function getOnDutyStaffAt({ storage, unitId = null, timestampIso = null }) {
  const targetDateObj = timestampIso ? new Date(timestampIso) : new Date();
  const targetMs = targetDateObj.getTime();

  const thaiMs = targetMs + THAI_UTC_OFFSET_MS;
  const thaiTodayIso = new Date(thaiMs).toISOString().slice(0, 10);
  const thaiYesterdayIso = new Date(thaiMs - MS_PER_DAY).toISOString().slice(0, 10);

  const candidates = storage.getRosterRange({
    unitId,
    startDate: thaiYesterdayIso,
    endDate: thaiTodayIso
  });

  const staffMap = {};
  for (const s of storage.getStaff()) {
    staffMap[s.staff_id] = s;
  }
  const unitsById = {};
  if (typeof storage.getUnits === 'function') {
    for (const u of storage.getUnits({ includeInactive: true })) {
      unitsById[u.unit_id] = u;
    }
  }

  const activeList = [];
  for (const row of candidates) {
    if (!row.shift_start_at || !row.shift_end_at) continue;
    const startMs = new Date(row.shift_start_at).getTime();
    const endMs = new Date(row.shift_end_at).getTime();
    if (targetMs >= startMs && targetMs < endMs) {
      const staffRec = staffMap[row.staff_id];
      if (!staffRec) continue;
      const origin = resolveStaffOriginMeta(staffRec, row.unit_id, unitsById);
      activeList.push({
        ...row,
        staff_type: staffRec.staff_type,
        full_name: staffRec.full_name,
        clinical_ladder: staffRec.clinical_ladder,
        license_no: staffRec.license_no,
        skills: staffRec.skills,
        home_unit_id: origin.home_unit_id,
        home_unit_code: origin.home_unit_code,
        home_unit_name: origin.home_unit_name,
        is_cross_ward: origin.is_cross_ward
      });
    }
  }

  activeList.sort((a, b) => {
    if (a.duty_role === 'IN_CHARGE' && b.duty_role !== 'IN_CHARGE') return -1;
    if (b.duty_role === 'IN_CHARGE' && a.duty_role !== 'IN_CHARGE') return 1;
    if (a.staff_type !== b.staff_type) return a.staff_type === 'RN' ? -1 : 1;
    return a.staff_id.localeCompare(b.staff_id);
  });

  return {
    checkedAt: targetDateObj.toISOString(),
    thaiDate: thaiTodayIso,
    activeShiftHint: new Date(thaiMs).getUTCHours() >= 7 && new Date(thaiMs).getUTCHours() < 19 ? 'D (07:00 - 19:00)' : 'N (19:00 - 07:00)',
    rnCount: activeList.filter(x => x.staff_type === 'RN').length,
    pnCount: activeList.filter(x => x.staff_type === 'PN').length,
    crossWardCount: activeList.filter(x => x.is_cross_ward).length,
    inCharge: activeList.find(x => x.duty_role === 'IN_CHARGE') || null,
    onDuty: activeList
  };
}

/**
 * คำนวณลำดับคิว FIFO (First-Come, First-Served) สำหรับคำขอขอหยุด (PRE_OFF_REQUEST) และจองเวร (SHIFT_BOOKING)
 * - แยกนับตามวันที่ และแยกสายวิชาชีพ RN / PN อิสระ
 * - โควตาขอหยุด RN: จ./อ./พ./ศ. <= 3 คน/วัน | พฤ./ส./อา. <= 4 คน/วัน
 * - โควตาขอหยุด PN: ทุกวัน <= 5 คน/วัน
 * - โควตาจองเวร Day (D) และ Night (N): แยกนับตาม RN และ PN
 */
function computeFifoBookingQueue({ storage, unit, activeStaff, dailyOverrideMap, swaps }) {
  const staffList = activeStaff || (unit ? storage.getStaff({ unitId: unit.unit_id, activeOnly: true }) : []);
  const staffMap = {};
  for (const s of staffList) staffMap[s.staff_id] = s;

  const allSwaps = swaps || (unit ? storage.getSwaps(unit.unit_id) : []);
  const relevantSwaps = allSwaps.filter(
    sw => (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST || sw.request_type === REQUEST_TYPES.SHIFT_BOOKING) &&
      (sw.status === SWAP_STATUS.PENDING || sw.status === SWAP_STATUS.APPROVED)
  );

  let minDate = null;
  let maxDate = null;
  for (const sw of relevantSwaps) {
    const sDate = sw.requester_date;
    const eDate = sw.requester_end_date || sw.requester_date;
    if (sDate && (!minDate || sDate < minDate)) minDate = sDate;
    if (eDate && (!maxDate || eDate > maxDate)) maxDate = eDate;
  }

  const committedShiftByKey = {}; // `${workDate}|${staffType}|${shiftCode}` -> Set(staff_id)
  const approvedOffByKey = {};    // `${workDate}|${staffType}` -> Set(staff_id)

  const headcountPolicyQueue = loadShiftHeadcountPolicy(storage);
  if (unit && minDate && maxDate) {
    const rosterRows = storage.getRosterRange({ unitId: unit.unit_id, startDate: minDate, endDate: maxDate });
    for (const r of rosterRows) {
      const staffRec = staffMap[r.staff_id];
      if (!staffRec) continue;
      if (WORK_SHIFT_CODES.has(r.shift_code) && countsTowardDailyQuota(r, staffRec, headcountPolicyQueue)) {
        const key = `${r.work_date}|${staffRec.staff_type}|${r.shift_code}`;
        if (!committedShiftByKey[key]) committedShiftByKey[key] = new Set();
        committedShiftByKey[key].add(r.staff_id);
      } else if (EXPLICIT_LEAVE_CODES.has(r.shift_code) && isStaffCountedInShiftQuota(staffRec, headcountPolicyQueue)) {
        const key = `${r.work_date}|${staffRec.staff_type}`;
        if (!approvedOffByKey[key]) approvedOffByKey[key] = new Set();
        approvedOffByKey[key].add(r.staff_id);
      }
    }
  }

  for (const sw of relevantSwaps) {
    if (sw.status !== SWAP_STATUS.APPROVED || sw.request_type !== REQUEST_TYPES.PRE_OFF_REQUEST) continue;
    const staffRec = staffMap[sw.requester_staff_id];
    if (!staffRec || !isStaffCountedInShiftQuota(staffRec, headcountPolicyQueue)) continue;
    const dates = enumerateDateRange(sw.requester_date, sw.requester_end_date || sw.requester_date);
    for (const d of dates) {
      const key = `${d}|${staffRec.staff_type}`;
      if (!approvedOffByKey[key]) approvedOffByKey[key] = new Set();
      approvedOffByKey[key].add(sw.requester_staff_id);
    }
  }

  const pendingSwaps = relevantSwaps
    .filter(sw => sw.status === SWAP_STATUS.PENDING)
    .sort((a, b) => {
      const createdAtA = String(a.created_at || '');
      const createdAtB = String(b.created_at || '');
      if (createdAtA !== createdAtB) return createdAtA.localeCompare(createdAtB);
      return String(a.swap_id || '').localeCompare(String(b.swap_id || ''));
    });

  const pendingOffCounter = {};
  const pendingShiftCounter = {};
  const bySwapId = {};
  const dailySummary = {};

  const effectiveOverrideMap = dailyOverrideMap || (unit && minDate && maxDate
    ? storage.getDailyShiftQuotasMap(unit.unit_id, minDate, maxDate)
    : {});

  const ensureDailySummary = (d) => {
    if (!dailySummary[d]) {
      const dailyQuota = getEffectiveDailyShiftQuota({ unit, activeStaff: staffList, dailyOverrideMap: effectiveOverrideMap, workDate: d, shiftHeadcountPolicy: headcountPolicyQueue });
      const rnApproved = approvedOffByKey[`${d}|RN`]?.size || 0;
      const pnApproved = approvedOffByKey[`${d}|PN`]?.size || 0;
      dailySummary[d] = {
        workDate: d,
        dayNameThai: dailyQuota.dayNameThai,
        rnOffCap: dailyQuota.rnRequestOffCap,
        pnOffCap: dailyQuota.pnRequestOffCap,
        rnOffApproved: rnApproved,
        pnOffApproved: pnApproved,
        rnOffPending: 0,
        pnOffPending: 0,
        rnDayCap: dailyQuota.effectiveMaxRnD,
        rnNightCap: dailyQuota.effectiveMaxRnN,
        pnDayCap: dailyQuota.effectiveMaxPnD,
        pnNightCap: dailyQuota.effectiveMaxPnN
      };
    }
    return dailySummary[d];
  };

  for (const sw of pendingSwaps) {
    const staffRec = staffMap[sw.requester_staff_id];
    if (!staffRec) continue;
    const role = staffRec.staff_type === 'PN' ? 'PN' : 'RN';
    const isCountedStaff = isStaffCountedInShiftQuota(staffRec, headcountPolicyQueue);

    if (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
      const dates = enumerateDateRange(sw.requester_date, sw.requester_end_date || sw.requester_date);
      const dateEntries = [];
      for (const d of dates) {
        const sum = ensureDailySummary(d);
        const cap = role === 'RN' ? sum.rnOffCap : sum.pnOffCap;
        const key = `${d}|${role}`;
        if (!pendingOffCounter[key]) pendingOffCounter[key] = new Set();
        const baseCount = approvedOffByKey[key]?.size || 0;
        if (isCountedStaff && !approvedOffByKey[key]?.has(staffRec.staff_id)) {
          pendingOffCounter[key].add(staffRec.staff_id);
        }
        const rank = isCountedStaff ? (baseCount + pendingOffCounter[key].size) : 0;
        if (role === 'RN') sum.rnOffPending = pendingOffCounter[key].size;
        else sum.pnOffPending = pendingOffCounter[key].size;

        dateEntries.push({
          work_date: d,
          dayNameThai: sum.dayNameThai,
          rank,
          cap,
          status: !isCountedStaff || rank <= cap ? 'IN_QUOTA' : 'WAITLIST'
        });
      }

      const waitlistDates = dateEntries.filter(x => x.status === 'WAITLIST');
      const worst = waitlistDates.length > 0
        ? waitlistDates.reduce((a, b) => (b.rank - b.cap > a.rank - a.cap ? b : a), waitlistDates[0])
        : dateEntries[0];
      const overallStatus = waitlistDates.length > 0 ? 'WAITLIST' : 'IN_QUOTA';
      bySwapId[sw.swap_id] = {
        queue_status: overallStatus,
        queue_rank: worst ? worst.rank : 1,
        queue_cap: worst ? worst.cap : (role === 'RN' ? 3 : 5),
        day_of_week_thai: worst ? worst.dayNameThai : '',
        queue_label: !isCountedStaff
          ? `ไม่นับกำลัง (ไม่ตัดโควตาหยุด ${role})`
          : (worst
            ? (overallStatus === 'IN_QUOTA'
              ? `คิวที่ ${worst.rank}/${worst.cap} (อยู่ในโควตา ${role})`
              : `คิวที่ ${worst.rank}/${worst.cap} (สำรอง Waitlist • เกินโควตา ${role} วัน${worst.dayNameThai})`)
            : ''),
        dates: dateEntries
      };
    } else if (sw.request_type === REQUEST_TYPES.SHIFT_BOOKING) {
      const dayItem = sw.requester_date;
      const shiftCode = String(sw.requester_shift_code || 'D').toUpperCase();
      const sum = ensureDailySummary(dayItem);
      const cap = role === 'RN'
        ? (shiftCode === 'D' ? sum.rnDayCap : sum.rnNightCap)
        : (shiftCode === 'D' ? sum.pnDayCap : sum.pnNightCap);
      const key = `${dayItem}|${role}|${shiftCode}`;
      if (!pendingShiftCounter[key]) pendingShiftCounter[key] = new Set();
      const baseCount = committedShiftByKey[key]?.size || 0;
      if (isCountedStaff && !committedShiftByKey[key]?.has(staffRec.staff_id)) {
        pendingShiftCounter[key].add(staffRec.staff_id);
      }
      const rank = isCountedStaff ? (baseCount + pendingShiftCounter[key].size) : 0;
      const overallStatus = !isCountedStaff || rank <= cap ? 'IN_QUOTA' : 'WAITLIST';
      bySwapId[sw.swap_id] = {
        queue_status: overallStatus,
        queue_rank: rank,
        queue_cap: cap,
        day_of_week_thai: sum.dayNameThai,
        queue_label: !isCountedStaff
          ? `ไม่นับกำลัง (ไม่กินโควตา ${role} กะ ${shiftCode})`
          : (overallStatus === 'IN_QUOTA'
            ? `คิวที่ ${rank}/${cap} (อยู่ในโควตา ${role} กะ ${shiftCode})`
            : `คิวที่ ${rank}/${cap} (สำรอง Waitlist • เกินโควตา ${role} กะ ${shiftCode})`),
        dates: [{ work_date: dayItem, dayNameThai: sum.dayNameThai, rank, cap, status: overallStatus }]
      };
    }
  }

  return { bySwapId, dailySummary };
}

/**
 * ตรวจสอบเพดานโควตาขอหยุดตามวันในสัปดาห์ตอนหัวหน้ากดอนุมัติ (Stage-2 Approval Check)
 * - RN: จ./อ./พ./ศ. <= 3 คน | พฤ./ส./อา. <= 4 คน
 * - PN: ทุกวัน <= 5 คน
 */
function checkOffPolicyCapOnApprove({ storage, unit, staff, startDate, endDate, excludeSwapId = null }) {
  const headcountPolicy = loadShiftHeadcountPolicy(storage);
  if (!isStaffCountedInShiftQuota(staff, headcountPolicy)) {
    return { valid: true, skippedNonHeadcount: true };
  }
  const requestedDates = enumerateDateRange(startDate, endDate || startDate);
  const activeStaff = storage.getStaff({ unitId: unit.unit_id, activeOnly: true });
  const staffMap = {};
  for (const s of activeStaff) staffMap[s.staff_id] = s;
  const role = staff.staff_type === 'PN' ? 'PN' : 'RN';

  const dailyOverrideMap = requestedDates.length > 0
    ? storage.getDailyShiftQuotasMap(unit.unit_id, requestedDates[0], requestedDates[requestedDates.length - 1])
    : {};

  const allSwaps = storage.getSwaps(unit.unit_id);
  const rosterRows = requestedDates.length > 0
    ? storage.getRosterRange({ unitId: unit.unit_id, startDate: requestedDates[0], endDate: requestedDates[requestedDates.length - 1] })
    : [];

  for (const d of requestedDates) {
    const dailyQuota = getEffectiveDailyShiftQuota({ unit, activeStaff, dailyOverrideMap, workDate: d, shiftHeadcountPolicy: headcountPolicy });
    const cap = role === 'RN' ? dailyQuota.rnRequestOffCap : dailyQuota.pnRequestOffCap;

    const approvedRoleOffIds = new Set();
    for (const sw of allSwaps) {
      if (sw.status !== SWAP_STATUS.APPROVED || sw.request_type !== REQUEST_TYPES.PRE_OFF_REQUEST) continue;
      if (sw.swap_id === excludeSwapId || sw.requester_staff_id === staff.staff_id) continue;
      const staffRec = staffMap[sw.requester_staff_id];
      if (!staffRec || staffRec.staff_type !== role || !isStaffCountedInShiftQuota(staffRec, headcountPolicy)) continue;
      const sDate = sw.requester_date;
      const eDate = sw.requester_end_date || sw.requester_date;
      if (d >= sDate && d <= eDate) approvedRoleOffIds.add(sw.requester_staff_id);
    }
    for (const r of rosterRows) {
      if (r.work_date !== d || r.staff_id === staff.staff_id) continue;
      if (!EXPLICIT_LEAVE_CODES.has(r.shift_code)) continue;
      const staffRec = staffMap[r.staff_id];
      if (staffRec && staffRec.staff_type === role && isStaffCountedInShiftQuota(staffRec, headcountPolicy)) approvedRoleOffIds.add(r.staff_id);
    }

    if (approvedRoleOffIds.size + 1 > cap) {
      const ruleHint = role === 'RN'
        ? `จ./อ./พ./ศ. ไม่เกิน ${RULES.RN_OFF_CAP_MON_TUE_WED_FRI} คน, พฤ./ส./อา. ไม่เกิน ${RULES.RN_OFF_CAP_THU_SAT_SUN} คน`
        : `PN ไม่เกิน ${RULES.PN_OFF_CAP_DAILY} คน/วัน`;
      return {
        valid: false,
        code: role === 'RN' ? 'DAILY_RN_OFF_QUOTA_FULL' : 'DAILY_PN_OFF_QUOTA_FULL',
        workDate: d,
        currentCount: approvedRoleOffIds.size,
        cap,
        dayNameThai: dailyQuota.dayNameThai,
        message: `โควตาขอหยุด ${role} วัน${dailyQuota.dayNameThai} (${d}) เต็มแล้ว (อนุมัติแล้ว ${approvedRoleOffIds.size}/${cap} คน — ${ruleHint})`
      };
    }
  }

  return { valid: true };
}

module.exports = {
  OFF_CODES,
  getDayOfWeekOffCap,
  computeFifoBookingQueue,
  checkOffPolicyCapOnApprove,
  getPendingBookingsMapForStaff,
  getCurrentThaiDate,
  getCurrentThaiMonth,
  isUnitMonthPublished,
  addDaysIso,
  enumerateDateRange,
  getMonthDays,
  checkAdvanceBookingHorizon,
  getEffectiveDailyShiftQuota,
  checkShiftTotalQuotaRule,
  checkOffDaysRules,
  checkSingleAssignmentRules,
  evaluateUnitMonthRoster,
  resolveUnitMonthStaffBundle,
  computeStaffMonthlyShiftPayBreakdown,
  validateSwapRequest,
  getOnDutyStaffAt
};
