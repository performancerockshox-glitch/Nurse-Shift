/**
 * Single Source of Truth (SSOT) — Smart Nurse Roster Policy & Rules
 * ศูนย์รวมค่าคงที่ กฎความปลอดภัย โควตาวันหยุดแยกสายวิชาชีพ และสิทธิ์ RBAC ของทั้งระบบ
 * ห้ามกำหนดค่ากฎหรือรหัสเวรซ้ำแยกตามไฟล์อื่น ให้ import จากไฟล์นี้เท่านั้น
 */

const BASE_OFF_CODES = ['OFF', 'V', 'SICK', 'TRN', 'EDU'];
const BASE_EXPLICIT_LEAVE_CODES = ['V', 'SICK', 'TRN', 'EDU'];
const BASE_WORK_SHIFT_CODES = ['D', 'N'];
const LOCKED_SHIFT_CODES = Object.freeze(new Set(['D', 'N', 'OFF']));

const OFF_CODES = new Set(BASE_OFF_CODES);
const EXPLICIT_LEAVE_CODES = new Set(BASE_EXPLICIT_LEAVE_CODES);
const WORK_SHIFT_CODES = new Set(BASE_WORK_SHIFT_CODES);

/**
 * ซิงก์ชุดรหัสเวร/วันหยุด/การลาจาก Master Table (nurse_shift_definitions) เข้าสู่ SSOT Set
 */
function syncShiftCodeSets(shifts = []) {
  OFF_CODES.clear();
  EXPLICIT_LEAVE_CODES.clear();
  WORK_SHIFT_CODES.clear();
  for (const c of BASE_OFF_CODES) OFF_CODES.add(c);
  for (const c of BASE_EXPLICIT_LEAVE_CODES) EXPLICIT_LEAVE_CODES.add(c);
  for (const c of BASE_WORK_SHIFT_CODES) WORK_SHIFT_CODES.add(c);

  for (const s of (shifts || [])) {
    const code = String(s.shift_code || '').trim().toUpperCase();
    const cat = String(s.shift_category || '').trim().toUpperCase();
    if (!code) continue;
    if (cat === 'WORK') {
      WORK_SHIFT_CODES.add(code);
      OFF_CODES.delete(code);
      EXPLICIT_LEAVE_CODES.delete(code);
    } else if (cat === 'LEAVE') {
      OFF_CODES.add(code);
      EXPLICIT_LEAVE_CODES.add(code);
      WORK_SHIFT_CODES.delete(code);
    } else if (cat === 'OFF') {
      OFF_CODES.add(code);
      EXPLICIT_LEAVE_CODES.delete(code);
      WORK_SHIFT_CODES.delete(code);
    }
  }
}

const ROLE_GROUPS = Object.freeze({
  ADMIN_ROLES: Object.freeze(new Set(['SUPER_ADMIN', 'ADMIN'])),
  MANAGER_ROLES: Object.freeze(new Set(['SUPER_ADMIN', 'ADMIN', 'HEAD_NURSE'])),
  SELF_SERVICE_ROLES: Object.freeze(new Set(['NURSE', 'RN', 'PN']))
});

const DUTY_ROLE_LABELS = Object.freeze({
  IN_CHARGE: 'หัวหน้าเวร',
  IN_CHARGE_ZONE: 'หัวหน้าเวรรวม'
});

const RULES = Object.freeze({
  ADVANCE_BOOKING_MAX_MONTHS: 2,
  DEFAULT_BOOKING_OPEN_HOUR_THAI: 8,
  MAX_CONSECUTIVE_SAME_SHIFT: 3,      // ห้าม D เกิน 3 วันติด และห้าม N เกิน 3 วันติด
  MAX_CONSECUTIVE_SHIFTS_DEFAULT: 6,  // กะทำงานรวมต่อเนื่องสูงสุดต่อรอบ
  MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP: 9, // ห้ามขอหยุดต่อเนื่องเกิน 9 วัน
  DEFAULT_MONTHLY_OFF_QUOTA: 15,
  // โควตาขอหยุดรายวันแยกสายวิชาชีพตามวันในสัปดาห์ (Phase ปัจจุบัน)
  RN_OFF_CAP_MON_TUE_WED_FRI: 3,      // RN: จันทร์, อังคาร, พุธ, ศุกร์ ไม่เกิน 3 คน/วัน
  RN_OFF_CAP_THU_SAT_SUN: 4,          // RN: พฤหัสบดี, เสาร์, อาทิตย์ ไม่เกิน 4 คน/วัน
  PN_OFF_CAP_DAILY: 5,                // PN: ทุกวัน ไม่เกิน 5 คน/วัน
  RN_FOUR_OFF_DOWS: Object.freeze([0, 4, 6]), // 0=อาทิตย์, 4=พฤหัสบดี, 6=เสาร์
  DEFAULT_UNIT_QUOTAS: Object.freeze({
    min_rn_day: 7,
    max_rn_day: 8,
    min_rn_night: 6,
    max_rn_night: 6,
    min_pn_day: 4,
    max_pn_day: 4,
    min_pn_night: 4,
    max_pn_night: 4
  })
});

const THAI_DOW_NAMES = Object.freeze([
  'อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'
]);

/**
 * คำนวณเพดานโควตาขอหยุดรายวันตามวันในสัปดาห์แยกสาย RN / PN (SSOT)
 */
function getDayOfWeekOffCap(workDate) {
  const dt = new Date(`${workDate}T00:00:00Z`);
  const dow = Number.isNaN(dt.getTime()) ? 1 : dt.getUTCDay();
  const isRnFourDay = RULES.RN_FOUR_OFF_DOWS.includes(dow);
  return {
    dow,
    dayNameThai: THAI_DOW_NAMES[dow] || '',
    rnRequestOffCap: isRnFourDay ? RULES.RN_OFF_CAP_THU_SAT_SUN : RULES.RN_OFF_CAP_MON_TUE_WED_FRI,
    pnRequestOffCap: RULES.PN_OFF_CAP_DAILY
  };
}

function clampMaxConsecutiveOffDays(val) {
  const n = Number(val ?? RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP);
  if (!Number.isFinite(n)) return RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP;
  return Math.min(RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP, Math.max(1, Math.round(n)));
}

function normalizeBookingOpenHour(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI;
  return Math.min(23, Math.max(0, Math.floor(n)));
}

function formatBookingOpenTime(hour) {
  const h = normalizeBookingOpenHour(hour);
  return `${String(h).padStart(2, '0')}:00`;
}

/**
 * ส่งออกสรุปกติการะบบ (SSOT) สำหรับให้ Frontend แสดงผลโดยไม่ต้อง Hardcode
 */
function getPublicPolicySummary(bookingOpenHour = RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI) {
  const openHour = normalizeBookingOpenHour(bookingOpenHour);
  return {
    advanceBookingMaxMonths: RULES.ADVANCE_BOOKING_MAX_MONTHS,
    bookingOpenHour: openHour,
    bookingOpenTime: formatBookingOpenTime(openHour),
    maxConsecutiveSameShift: RULES.MAX_CONSECUTIVE_SAME_SHIFT,
    maxConsecutiveShiftsDefault: RULES.MAX_CONSECUTIVE_SHIFTS_DEFAULT,
    maxConsecutiveOffDaysHardCap: RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP,
    offBookingMode: 'FIFO_WAITLIST',
    dailyOffRequestCaps: {
      RN: {
        monTueWedFri: RULES.RN_OFF_CAP_MON_TUE_WED_FRI,
        thuSatSun: RULES.RN_OFF_CAP_THU_SAT_SUN
      },
      PN: {
        allDays: RULES.PN_OFF_CAP_DAILY
      }
    },
    offCodes: [...OFF_CODES],
    explicitLeaveCodes: [...EXPLICIT_LEAVE_CODES],
    workShiftCodes: [...WORK_SHIFT_CODES]
  };
}

module.exports = {
  OFF_CODES,
  EXPLICIT_LEAVE_CODES,
  WORK_SHIFT_CODES,
  LOCKED_SHIFT_CODES,
  ROLE_GROUPS,
  DUTY_ROLE_LABELS,
  RULES,
  syncShiftCodeSets,
  getDayOfWeekOffCap,
  clampMaxConsecutiveOffDays,
  normalizeBookingOpenHour,
  formatBookingOpenTime,
  getPublicPolicySummary
};
