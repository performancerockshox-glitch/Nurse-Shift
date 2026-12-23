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

const SYSTEM_NOTES = Object.freeze({
  AUTO_FILL_PREFIX: '[Auto-Fill]',
  AUTO_APPROVE_TAG: '[Auto-Approve]',
  AUTO_APPROVE_ACTOR: 'ระบบอนุมัติอัตโนมัติ (ในโควตา)',
  AUTO_APPROVE_ACTOR_MATCH: 'อนุมัติอัตโนมัติ'
});

const SYSTEM_DEFAULTS = Object.freeze({
  HOSPITAL_NAME: 'ศูนย์การแพทย์กาญจนาภิเษก',
  BOOKING_OPEN_DAY: 1,
  BOOKING_OPEN_HOUR_THAI: 8,
  STD_HOURS_PER_DAY: 8,
  CLEAR_ROSTER_DEFAULT_PIN: '1234',
  DEFAULT_COMPENSATION_POLICY: Object.freeze({
    rn_in_charge_rate: 150,
    pn_in_charge_rate: 0,
    ot_stack_shift_allowance: false,
    holiday_pay_mode: 'AUTO_HOLIDAY_OT',
    std_hours_per_day: 8
  }),
  HOSPITAL_PRESET_COMPENSATION: Object.freeze({
    shiftD: Object.freeze({ rn_allowance_rate: 160, pn_allowance_rate: 100, rn_ot_rate: 1800, pn_ot_rate: 1170 }),
    shiftN: Object.freeze({ rn_allowance_rate: 630, pn_allowance_rate: 380, rn_ot_rate: 1800, pn_ot_rate: 1170 }),
    policy: Object.freeze({
      rn_in_charge_rate: 150,
      pn_in_charge_rate: 0,
      ot_stack_shift_allowance: true,
      holiday_pay_mode: 'EXPLICIT_OT_ONLY',
      std_hours_per_day: 8
    })
  })
});

const RULES = Object.freeze({
  ADVANCE_BOOKING_MAX_MONTHS: 2,
  DEFAULT_BOOKING_OPEN_HOUR_THAI: 8,
  MAX_CONSECUTIVE_SAME_SHIFT: 3,            // ห้าม D เกิน 3 วันติด และห้าม N เกิน 3 คืนติด
  PREFERRED_MAX_CONSECUTIVE_SHIFTS: 5,      // เกณฑ์เวรทำงานต่อเนื่องปกติ (เช่น DDDNN 5 เวรติด; พยาบาลกดขอเวร/แลกเวรเองได้สูงสุด 5 เวรติด)
  MAX_CONSECUTIVE_SHIFTS_DEFAULT: 6,        // เพดานเวรทำงานรวมต่อเนื่องสูงสุดกรณีขาดคน (เช่น DDDNNN 6 เวรติด หัวหน้า/ระบบจัดได้พร้อมขึ้นเตือน WARNING)
  ALLOW_SYSTEM_NXD: true,                   // หัวหน้า/ระบบจัดตาราง N_D (N -> หยุด 1 วัน -> D) ได้
  FORBID_SELF_BOOKING_NXD: true,            // ห้ามพยาบาลกดขอเวร/ขอหยุด/แลกเวรให้เกิด N_D (NXD)
  MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP: 9,     // ห้ามขอหยุดต่อเนื่องเกิน 9 วัน
  DEFAULT_MONTHLY_OFF_QUOTA: 15,
  // เกณฑ์ควบคุมความเท่าเทียมสัดส่วนเวร D : N (ป้องกันความเหลื่อมล้ำค่าเวร D vs N)
  FAIRNESS_IDEAL_MAX_DN_DIFF: 3,            // กรอบผลต่าง |D - N| สมดุลดีเยี่ยม (±3 เวร)
  FAIRNESS_HARD_MAX_DN_DIFF: 4,             // เพดานผลต่าง |D - N| ผ่อนผันสูงสุด (±4 เวร ตามเกณฑ์จัดเวรหน้างานจริง)
  AUTO_FILL_NOTE_PREFIX: SYSTEM_NOTES.AUTO_FILL_PREFIX, // ป้ายกำกับช่องเวรที่ระบบเติมอัตโนมัติ (รองรับ Undo ย้อนกลับ 100%)
  AUTO_APPROVE_NOTE_TAG: SYSTEM_NOTES.AUTO_APPROVE_TAG,
  AUTO_APPROVE_ACTOR: SYSTEM_NOTES.AUTO_APPROVE_ACTOR,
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

function isAutoFillNote(note) {
  return String(note || '').startsWith(SYSTEM_NOTES.AUTO_FILL_PREFIX);
}

function stripAutoFillPrefix(note) {
  return String(note || '').replace(/^\[Auto-Fill\]\s*/i, '').trim();
}

function isAutoApproveRecord(swap) {
  if (!swap || swap.status !== 'APPROVED') return false;
  return String(swap.review_note || '').includes(SYSTEM_NOTES.AUTO_APPROVE_TAG) ||
    String(swap.reviewed_by || '').includes(SYSTEM_NOTES.AUTO_APPROVE_ACTOR_MATCH);
}

function resolveHospitalName(storage = null, config = null) {
  let dbName = '';
  if (storage && typeof storage.getSetting === 'function') {
    dbName = String(storage.getSetting('hospital_name', '') || '').trim();
  } else if (storage && typeof storage.getSettingsMap === 'function') {
    dbName = String(storage.getSettingsMap()?.hospital_name || '').trim();
  }
  if (dbName) return dbName;
  const cfgName = String(config?.hospitalName || '').trim();
  if (cfgName) return cfgName;
  const envName = String(process.env.HOSPITAL_NAME || '').trim();
  if (envName) return envName;
  return SYSTEM_DEFAULTS.HOSPITAL_NAME;
}

/**
 * ส่งออกสรุปกติการะบบ (SSOT) สำหรับให้ Frontend แสดงผลโดยไม่ต้อง Hardcode
 */
function getPublicPolicySummary(bookingOpenHour = RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI) {
  const openHour = normalizeBookingOpenHour(bookingOpenHour);
  return {
    defaultHospitalName: SYSTEM_DEFAULTS.HOSPITAL_NAME,
    stdHoursPerDay: SYSTEM_DEFAULTS.STD_HOURS_PER_DAY,
    advanceBookingMaxMonths: RULES.ADVANCE_BOOKING_MAX_MONTHS,
    bookingOpenDay: SYSTEM_DEFAULTS.BOOKING_OPEN_DAY,
    bookingOpenHour: openHour,
    bookingOpenTime: formatBookingOpenTime(openHour),
    maxConsecutiveSameShift: RULES.MAX_CONSECUTIVE_SAME_SHIFT,
    preferredMaxConsecutiveShifts: RULES.PREFERRED_MAX_CONSECUTIVE_SHIFTS,
    maxConsecutiveShiftsDefault: RULES.MAX_CONSECUTIVE_SHIFTS_DEFAULT,
    allowSystemNxd: RULES.ALLOW_SYSTEM_NXD,
    forbidSelfBookingNxd: RULES.FORBID_SELF_BOOKING_NXD,
    maxConsecutiveOffDaysHardCap: RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP,
    defaultMonthlyOffQuota: RULES.DEFAULT_MONTHLY_OFF_QUOTA,
    defaultUnitQuotas: { ...RULES.DEFAULT_UNIT_QUOTAS },
    defaultCompensationPolicy: { ...SYSTEM_DEFAULTS.DEFAULT_COMPENSATION_POLICY },
    dutyRoleLabels: { ...DUTY_ROLE_LABELS },
    fairness: {
      idealMaxDnDiff: RULES.FAIRNESS_IDEAL_MAX_DN_DIFF,
      hardMaxDnDiff: RULES.FAIRNESS_HARD_MAX_DN_DIFF
    },
    systemNotes: {
      autoFillPrefix: SYSTEM_NOTES.AUTO_FILL_PREFIX,
      autoApproveTag: SYSTEM_NOTES.AUTO_APPROVE_TAG,
      autoApproveActor: SYSTEM_NOTES.AUTO_APPROVE_ACTOR,
      autoApproveActorMatch: SYSTEM_NOTES.AUTO_APPROVE_ACTOR_MATCH
    },
    roleGroups: {
      adminRoles: [...ROLE_GROUPS.ADMIN_ROLES],
      managerRoles: [...ROLE_GROUPS.MANAGER_ROLES],
      selfServiceRoles: [...ROLE_GROUPS.SELF_SERVICE_ROLES]
    },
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
  SYSTEM_NOTES,
  SYSTEM_DEFAULTS,
  RULES,
  syncShiftCodeSets,
  getDayOfWeekOffCap,
  clampMaxConsecutiveOffDays,
  normalizeBookingOpenHour,
  formatBookingOpenTime,
  isAutoFillNote,
  stripAutoFillPrefix,
  isAutoApproveRecord,
  resolveHospitalName,
  getPublicPolicySummary
};
