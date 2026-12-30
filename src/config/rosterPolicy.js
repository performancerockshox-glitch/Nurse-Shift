/**
 * Single Source of Truth (SSOT) — Smart Nurse Roster Policy & Rules (Backend)
 * เชื่อมต่อค่าคงที่และฟังก์ชันกลางแบบ Isomorphic จาก public/js/shared-policy.js
 * ห้ามกำหนดค่ากฎ คีย์ตั้งค่า หรือรหัสเวรซ้ำแยกตามไฟล์อื่น ให้ import จากไฟล์นี้เท่านั้น
 */

const sharedPolicy = require('../../public/js/shared-policy');

const {
  THAI_UTC_OFFSET_MS,
  MS_PER_DAY,
  STANDARD_SHIFT_HOURS,
  AVATAR_POLICY,
  isValidAvatarDataUrl,
  compareUnitsByNameThenCode,
  RBAC_ROLES,
  ROLE_GROUPS,
  isSuperAdminRole,
  isAdminRole,
  isManagerRole,
  SWAP_STATUS,
  ROSTER_STATUS,
  REQUEST_TYPES,
  DUTY_ROLE_LABELS,
  SYSTEM_NOTES,
  isAutoFillNote,
  stripAutoFillPrefix,
  isAutoApproveRecord,
  CLINICAL_LADDER_CATALOG,
  CLINICAL_LADDER_BY_CODE,
  ALL_CLINICAL_LADDERS,
  SENIOR_CLINICAL_LADDERS,
  SHARED_SYSTEM_DEFAULTS: SYSTEM_DEFAULTS
} = sharedPolicy;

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
  for (const shiftCode of BASE_OFF_CODES) OFF_CODES.add(shiftCode);
  for (const shiftCode of BASE_EXPLICIT_LEAVE_CODES) EXPLICIT_LEAVE_CODES.add(shiftCode);
  for (const shiftCode of BASE_WORK_SHIFT_CODES) WORK_SHIFT_CODES.add(shiftCode);

  for (const shiftItem of (shifts || [])) {
    const code = String(shiftItem.shift_code || '').trim().toUpperCase();
    const cat = String(shiftItem.shift_category || '').trim().toUpperCase();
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

const REQUEST_ID_PREFIXES = Object.freeze({
  [REQUEST_TYPES.SHIFT_BOOKING]: 'SHB',
  [REQUEST_TYPES.PRE_OFF_REQUEST]: 'SHO',
  [REQUEST_TYPES.SWAP]: 'SHS',
  [REQUEST_TYPES.CROSS_WARD_SHIFT]: 'SHC',
  FALLBACK: 'SHR'
});

function getRequestIdPrefix(requestType) {
  const key = String(requestType || '').trim().toUpperCase();
  return REQUEST_ID_PREFIXES[key] || REQUEST_ID_PREFIXES.FALLBACK;
}

const SECURITY_POLICY = Object.freeze({
  MAX_FAILED_LOGIN_ATTEMPTS: 5,
  MAX_IP_FAILED_ATTEMPTS: 25,
  ACCOUNT_LOCKOUT_MINUTES: 15,
  SESSION_MAX_AGE_SECONDS: 12 * 3600,
  buildAccountLockedMessage(secretLabel = 'รหัสผ่าน') {
    return `บัญชีถูกล็อกชั่วคราวเนื่องจากใส่${secretLabel}ผิดเกินกำหนด กรุณาติดต่อผู้ดูแลระบบหรือรอ ${SECURITY_POLICY.ACCOUNT_LOCKOUT_MINUTES} นาที`;
  },
  buildLockoutTriggeredMessage(
    secretLabel = 'รหัสผ่าน',
    maxAttempts = SECURITY_POLICY.MAX_FAILED_LOGIN_ATTEMPTS,
    lockMinutes = SECURITY_POLICY.ACCOUNT_LOCKOUT_MINUTES
  ) {
    return `ใส่${secretLabel}ผิดครบ ${maxAttempts} ครั้ง บัญชีถูกล็อกชั่วคราว ${lockMinutes} นาที`;
  }
});

const CLINICAL_LADDER_ALIAS_MAP = new Map();
for (const opt of CLINICAL_LADDER_CATALOG) {
  CLINICAL_LADDER_ALIAS_MAP.set(opt.code.toLowerCase(), opt.code);
  CLINICAL_LADDER_ALIAS_MAP.set(opt.shortLabel.toLowerCase(), opt.code);
  CLINICAL_LADDER_ALIAS_MAP.set(opt.label.toLowerCase().replace(/\s+/g, ' '), opt.code);
  for (const aliasText of opt.aliases) {
    CLINICAL_LADDER_ALIAS_MAP.set(aliasText.toLowerCase().replace(/\s+/g, ' '), opt.code);
  }
}

function getDefaultLadderForStaffType(staffType = 'RN') {
  return String(staffType || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
}

function normalizeThaiPrefix(rawPrefix) {
  const strVal = String(rawPrefix ?? '').trim();
  if (!strVal) return '';
  if (strVal === 'นางสาว' || strVal === 'นางสาว.' || strVal === 'น.ส') return 'น.ส.';
  return strVal;
}

function normalizeClinicalLadderCode(rawVal, staffType = 'RN', fallbackCode = '') {
  const role = String(staffType || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
  const defCode = fallbackCode && CLINICAL_LADDER_BY_CODE[String(fallbackCode).toUpperCase()]
    ? String(fallbackCode).toUpperCase()
    : getDefaultLadderForStaffType(role);
  const rawStr = String(rawVal ?? '').trim();
  if (!rawStr) {
    return { code: defCode, isValid: true, normalizedFromAlias: false, rawInput: '' };
  }
  const collapsed = rawStr.replace(/\s+/g, ' ').trim();
  const lower = collapsed.toLowerCase();
  const upper = collapsed.toUpperCase();

  let resolvedCode = '';
  if (CLINICAL_LADDER_BY_CODE[upper]) {
    resolvedCode = upper;
  }
  if (!resolvedCode) {
    const prefixPart = collapsed.split(/\s*[\u2014\u2013\-:|/(]\s*/)[0].trim().toLowerCase();
    if (prefixPart && CLINICAL_LADDER_ALIAS_MAP.has(prefixPart)) {
      resolvedCode = CLINICAL_LADDER_ALIAS_MAP.get(prefixPart);
    }
  }
  if (!resolvedCode && CLINICAL_LADDER_ALIAS_MAP.has(lower)) {
    resolvedCode = CLINICAL_LADDER_ALIAS_MAP.get(lower);
  }
  if (!resolvedCode) {
    if (lower.includes('head') || lower.includes('หัวหน้า')) {
      resolvedCode = 'HEAD';
    } else if (lower.includes('ผู้ช่วย') && (lower.includes('ใหม่') || lower.includes('จบใหม่'))) {
      resolvedCode = 'NEW_PN';
    } else if (lower.includes('new') && lower.includes('pn')) {
      resolvedCode = 'NEW_PN';
    } else if (lower.includes('senior') && lower.includes('pn')) {
      resolvedCode = 'SR_PN';
    } else if (lower.includes('ผู้ช่วย') && (lower.includes('อาวุโส') || lower.includes('ชำนาญงาน'))) {
      resolvedCode = 'SR_PN';
    } else if (lower.includes('ผู้ช่วย')) {
      resolvedCode = 'PN';
    } else if (lower.includes('new') && lower.includes('rn')) {
      resolvedCode = 'NEW_RN';
    } else if (lower.includes('senior') && lower.includes('rn')) {
      resolvedCode = 'SR_RN';
    } else if (lower.includes('ใหม่') || lower.includes('จบใหม่')) {
      resolvedCode = role === 'PN' ? 'NEW_PN' : 'NEW_RN';
    } else if (lower.includes('อาวุโส') || lower.includes('ชำนาญการ') || lower.includes('ชำนาญงาน') || lower.includes('เชี่ยวชาญ')) {
      resolvedCode = role === 'PN' ? 'SR_PN' : 'SR_RN';
    } else if (lower.includes('ปฏิบัติการ') || lower.includes('พยาบาลทั่วไป')) {
      resolvedCode = role === 'PN' ? 'PN' : 'RN';
    } else if (/^N[3-5]$/i.test(upper) || /^RN[3-5]$/i.test(upper)) {
      resolvedCode = 'SR_RN';
    } else if (/^N2$/i.test(upper) || /^RN2$/i.test(upper)) {
      resolvedCode = 'RN';
    } else if (/^N1$/i.test(upper) || /^RN1$/i.test(upper)) {
      resolvedCode = 'NEW_RN';
    } else if (/^PN[2-3]$/i.test(upper)) {
      resolvedCode = 'SR_PN';
    } else if (/^PN1$/i.test(upper)) {
      resolvedCode = 'PN';
    } else if (/^PN0$/i.test(upper)) {
      resolvedCode = 'NEW_PN';
    }
  }

  if (!resolvedCode) {
    return {
      code: upper,
      isValid: false,
      normalizedFromAlias: false,
      rawInput: rawStr,
      error: `ระดับ clinical_ladder ไม่ถูกต้อง ("${rawStr}") — รองรับ 7 ระดับมาตรฐาน: Head Nurse (HEAD), Senior RN (SR_RN), RN (RN), New RN (NEW_RN), Senior PN (SR_PN), PN (PN), New PN (NEW_PN)`
    };
  }

  const meta = CLINICAL_LADDER_BY_CODE[resolvedCode];
  if (meta.staffType !== role) {
    return {
      code: resolvedCode,
      isValid: false,
      normalizedFromAlias: resolvedCode !== upper,
      rawInput: rawStr,
      error: role === 'PN'
        ? `ผู้ช่วยพยาบาล (PN) ไม่สามารถใช้ระดับ "${meta.shortLabel}" ได้ (ต้องเป็น Senior PN, PN หรือ New PN)`
        : `พยาบาลวิชาชีพ (RN) ไม่สามารถใช้ระดับ "${meta.shortLabel}" ได้ (ต้องเป็น Head Nurse, Senior RN, RN หรือ New RN)`
    };
  }

  return {
    code: resolvedCode,
    isValid: true,
    normalizedFromAlias: resolvedCode !== upper,
    rawInput: rawStr
  };
}

const SETTING_KEYS = Object.freeze({
  HOSPITAL_NAME: 'hospital_name',
  CLEAR_ROSTER_PASSWORD_HASH: 'clear_roster_password_hash',
  ATTENDANCE_MASTER_POLICY: 'attendance_master_policy',
  COMP_RN_IN_CHARGE_RATE: 'comp_rn_in_charge_rate',
  COMP_PN_IN_CHARGE_RATE: 'comp_pn_in_charge_rate',
  COMP_OT_STACK_ALLOWANCE: 'comp_ot_stack_allowance',
  COMP_HOLIDAY_PAY_MODE: 'comp_holiday_pay_mode',
  COMP_OT_CALC_MODE: 'comp_ot_calc_mode',
  COMP_STD_HOURS_PER_DAY: 'comp_std_hours_per_day',
  AUTO_APPROVE_POLICY: 'auto_approve_policy_json',
  FAIR_TIER_POLICY: 'fair_request_tier_policy_json',
  SHIFT_HEADCOUNT_POLICY: 'shift_headcount_policy_json',
  CROSS_WARD_POLICY: 'cross_ward_policy_json',
  LOGIN_EMAIL_ALERT_POLICY: 'login_email_alert_policy',
  DEFICIT_DAY_ONLY_STAFF: 'deficit_autofill_day_only_staff',
  WORKFORCE_STRATEGY_PROFILE: 'workforce_strategy_profile',
  ADVANCE_BOOKING_LIMIT_ENABLED: 'advance_booking_limit_enabled',
  ADVANCE_BOOKING_MAX_MONTHS: 'advance_booking_max_months',
  BOOKING_OPEN_DAY: 'booking_open_day',
  BOOKING_OPEN_HOUR: 'booking_open_hour'
});

const RULES = Object.freeze({
  ADVANCE_BOOKING_MAX_MONTHS: 2,
  DEFAULT_BOOKING_OPEN_HOUR_THAI: 8,
  MAX_CONSECUTIVE_SAME_SHIFT: 3,
  PREFERRED_MAX_CONSECUTIVE_SHIFTS: 5,
  MAX_CONSECUTIVE_SHIFTS_DEFAULT: 6,
  ALLOW_SYSTEM_NXD: true,
  FORBID_SELF_BOOKING_NXD: true,
  MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP: 9,
  DEFAULT_MONTHLY_OFF_QUOTA: 15,
  FAIRNESS_IDEAL_MAX_DN_DIFF: 3,
  FAIRNESS_HARD_MAX_DN_DIFF: 4,
  AUTO_FILL_NOTE_PREFIX: SYSTEM_NOTES.AUTO_FILL_PREFIX,
  AUTO_APPROVE_NOTE_TAG: SYSTEM_NOTES.AUTO_APPROVE_TAG,
  AUTO_APPROVE_ACTOR: SYSTEM_NOTES.AUTO_APPROVE_ACTOR,
  RN_OFF_CAP_MON_TUE_WED_FRI: 3,
  RN_OFF_CAP_THU_SAT_SUN: 4,
  PN_OFF_CAP_DAILY: 5,
  RN_FOUR_OFF_DOWS: Object.freeze([0, 4, 6]),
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
  const numVal = Number(val ?? RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP);
  if (!Number.isFinite(numVal)) return RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP;
  return Math.min(RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP, Math.max(1, Math.round(numVal)));
}

function normalizeBookingOpenHour(val) {
  const numVal = Number(val);
  if (!Number.isFinite(numVal)) return RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI;
  return Math.min(23, Math.max(0, Math.floor(numVal)));
}

function clampAdvanceBookingMaxMonths(val) {
  const numVal = Number(val);
  if (!Number.isFinite(numVal) || numVal <= 0) return RULES.ADVANCE_BOOKING_MAX_MONTHS;
  return Math.min(12, Math.max(1, Math.round(numVal)));
}

function clampBookingOpenDay(val) {
  const numVal = Number(val);
  if (!Number.isFinite(numVal) || numVal <= 0) return SYSTEM_DEFAULTS.BOOKING_OPEN_DAY;
  return Math.min(28, Math.max(1, Math.round(numVal)));
}

function formatBookingOpenTime(hour) {
  const hourNum = normalizeBookingOpenHour(hour);
  return `${String(hourNum).padStart(2, '0')}:00`;
}

function resolveHorizonSettings(storage = null) {
  const defaults = {
    enabled: true,
    maxMonths: RULES.ADVANCE_BOOKING_MAX_MONTHS,
    openDay: SYSTEM_DEFAULTS.BOOKING_OPEN_DAY,
    openHour: RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI
  };
  if (!storage || typeof storage.getSettingsMap !== 'function') {
    return defaults;
  }
  const map = storage.getSettingsMap() || {};
  const rawEnabled = map[SETTING_KEYS.ADVANCE_BOOKING_LIMIT_ENABLED];
  const enabled = rawEnabled === undefined || rawEnabled === null
    ? true
    : !['0', 'false', 'off', 'no'].includes(String(rawEnabled).trim().toLowerCase());
  const maxMonths = clampAdvanceBookingMaxMonths(map[SETTING_KEYS.ADVANCE_BOOKING_MAX_MONTHS]);
  const openDay = clampBookingOpenDay(map[SETTING_KEYS.BOOKING_OPEN_DAY]);
  const openHour = normalizeBookingOpenHour(map[SETTING_KEYS.BOOKING_OPEN_HOUR] ?? RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI);
  return { enabled, maxMonths, openDay, openHour };
}

function normalizeCountInShiftQuotaFlag(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val === 0 ? false : (val === 1 ? true : null);
  const strVal = String(val).trim().toLowerCase();
  if (!strVal || ['auto', 'default', 'null', 'ตามนโยบาย', 'อัตโนมัติ'].includes(strVal)) return null;
  if (['1', 'true', 'yes', 'y', 'on', 'ใช่', 'นับ', 'นับกำลัง', 'เปิด'].includes(strVal)) return true;
  if (['0', 'false', 'no', 'n', 'off', 'ไม่ใช่', 'ไม่นับ', 'ไม่นับกำลัง', 'ปิด', 'supernumerary'].includes(strVal)) return false;
  return null;
}

function sanitizeShiftHeadcountPolicy(raw = {}) {
  const def = SYSTEM_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY;
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawList = Array.isArray(src.counted_ladders) ? src.counted_ladders : def.counted_ladders;
  const mapped = [];
  for (const rawItem of rawList) {
    const token = String(rawItem || '').trim().toUpperCase();
    if (!token) continue;
    if (CLINICAL_LADDER_BY_CODE[token]) {
      mapped.push(token);
    } else if (CLINICAL_LADDER_ALIAS_MAP.has(token.toLowerCase())) {
      mapped.push(CLINICAL_LADDER_ALIAS_MAP.get(token.toLowerCase()));
    }
  }
  const cleanLadders = Array.from(new Set(mapped));
  return {
    counted_ladders: cleanLadders,
    auto_fill_non_headcount: 'SKIP'
  };
}

function loadShiftHeadcountPolicy(storage = null) {
  try {
    if (!storage || typeof storage.getSettingsMap !== 'function') {
      return sanitizeShiftHeadcountPolicy({});
    }
    const map = storage.getSettingsMap() || {};
    const raw = map[SETTING_KEYS.SHIFT_HEADCOUNT_POLICY];
    if (!raw) return sanitizeShiftHeadcountPolicy({});
    return sanitizeShiftHeadcountPolicy(JSON.parse(raw));
  } catch {
    return sanitizeShiftHeadcountPolicy({});
  }
}

function saveShiftHeadcountPolicy(storage, patch = {}) {
  const current = loadShiftHeadcountPolicy(storage);
  const merged = sanitizeShiftHeadcountPolicy({
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {})
  });
  if (storage && typeof storage.setSetting === 'function') {
    storage.setSetting(
      SETTING_KEYS.SHIFT_HEADCOUNT_POLICY,
      JSON.stringify(merged),
      'นโยบายการนับอัตรากำลังในการลงกะตามระดับ Clinical Ladder (Shift Headcount Eligibility)'
    );
  }
  return merged;
}

function isStaffCountedInShiftQuota(staff, headcountPolicy = null) {
  if (!staff) return false;
  const override = normalizeCountInShiftQuotaFlag(staff.count_in_shift_quota);
  if (override === true) return true;
  if (override === false) return false;
  const pol = headcountPolicy ? sanitizeShiftHeadcountPolicy(headcountPolicy) : SYSTEM_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY;
  const rawLadder = String(staff.clinical_ladder || '').trim();
  if (!rawLadder) return false;
  const upper = rawLadder.toUpperCase();
  const canonical = CLINICAL_LADDER_BY_CODE[upper]
    ? upper
    : (CLINICAL_LADDER_ALIAS_MAP.get(rawLadder.toLowerCase()) || upper);
  return pol.counted_ladders.includes(canonical);
}

function countsTowardDailyQuota(cell, staff = null, headcountPolicy = null) {
  if (!cell) return false;
  if (staff && !isStaffCountedInShiftQuota(staff, headcountPolicy)) return false;
  return !cell.is_overtime || Boolean(cell.ot_in_quota);
}

function computeMinShiftsFromHours(hours, mode = 'NET_HOURS_ROUND', shiftHours = 12) {
  const hourNum = Math.max(0, Number(hours || 0));
  const perShift = Math.max(1, Number(shiftHours || 12));
  if (hourNum <= 0) return 0;
  return String(mode || '').toUpperCase() === 'NET_HOURS_CEIL'
    ? Math.ceil(hourNum / perShift)
    : Math.round(hourNum / perShift);
}

function computePersonalMinimumMetrics({
  standardMonthlyHours = 0,
  stdHoursPerDay = SYSTEM_DEFAULTS.STD_HOURS_PER_DAY,
  leaveDaysCount = 0,
  deductLeave = true,
  minThresholdMode = SYSTEM_DEFAULTS.DEFAULT_FAIR_TIER_POLICY.min_threshold_mode
} = {}) {
  const stdMonthHrs = Math.max(0, Number(standardMonthlyHours || 0));
  const stdDayHrs = Math.max(1, Number(stdHoursPerDay || SYSTEM_DEFAULTS.STD_HOURS_PER_DAY));
  const leaves = Math.max(0, Number(leaveDaysCount || 0));
  const shouldDeduct = deductLeave !== false;

  const leaveDeductionHours = shouldDeduct
    ? Math.round((leaves * stdDayHrs) * 100) / 100
    : 0;
  const personalMinHours = Math.max(0, Math.round((stdMonthHrs - leaveDeductionHours) * 100) / 100);
  const baseMinShifts = computeMinShiftsFromHours(stdMonthHrs, minThresholdMode);
  const personalMinShifts = (!shouldDeduct || leaves === 0)
    ? baseMinShifts
    : computeMinShiftsFromHours(personalMinHours, minThresholdMode);

  return {
    leaveDeductionHours,
    personalMinHours,
    baseMinShifts,
    personalMinShifts
  };
}

function resolveHospitalName(storage = null, config = null) {
  let dbName = '';
  if (storage && typeof storage.getSetting === 'function') {
    dbName = String(storage.getSetting(SETTING_KEYS.HOSPITAL_NAME, '') || '').trim();
  } else if (storage && typeof storage.getSettingsMap === 'function') {
    dbName = String(storage.getSettingsMap()?.[SETTING_KEYS.HOSPITAL_NAME] || '').trim();
  }
  if (dbName) return dbName;
  const cfgName = String(config?.hospitalName || '').trim();
  if (cfgName) return cfgName;
  const envName = String(process.env.HOSPITAL_NAME || '').trim();
  if (envName) return envName;
  return SYSTEM_DEFAULTS.HOSPITAL_NAME;
}

function sanitizeCrossWardPolicy(raw = {}) {
  const def = SYSTEM_DEFAULTS.DEFAULT_CROSS_WARD_POLICY;
  const src = (raw && typeof raw === 'object') ? raw : {};
  const enabled = src.enabled === undefined ? def.enabled : Boolean(src.enabled);
  const blockedRaw = Array.isArray(src.blocked_ladders) ? src.blocked_ladders : [...def.blocked_ladders];
  const blockedSet = new Set();
  for (const item of blockedRaw) {
    const keyUpper = String(item || '').trim().toUpperCase();
    const canonical = CLINICAL_LADDER_BY_CODE[keyUpper]
      ? keyUpper
      : (CLINICAL_LADDER_ALIAS_MAP.get(String(item || '').trim().toLowerCase()) || '');
    if (canonical && CLINICAL_LADDER_BY_CODE[canonical]) blockedSet.add(canonical);
  }
  const minRestRaw = Number(src.min_monthly_rest_days ?? def.min_monthly_rest_days);
  const minMonthlyRestDays = Number.isFinite(minRestRaw)
    ? Math.max(0, Math.min(20, Math.round(minRestRaw)))
    : def.min_monthly_rest_days;
  const unitRules = {};
  if (src.unit_rules && typeof src.unit_rules === 'object' && !Array.isArray(src.unit_rules)) {
    for (const [uidRaw, ruleRaw] of Object.entries(src.unit_rules)) {
      const uid = String(uidRaw || '').trim();
      if (!uid || !ruleRaw || typeof ruleRaw !== 'object') continue;
      const rMinRnRaw = String(ruleRaw.min_rn_ladder || '').trim().toUpperCase();
      const rMinRn = ['HEAD', 'SR_RN', 'RN'].includes(rMinRnRaw) ? rMinRnRaw : '';
      const rMinPnRaw = String(ruleRaw.min_pn_ladder || '').trim().toUpperCase();
      const rMinPn = ['SR_PN', 'PN'].includes(rMinPnRaw) ? rMinPnRaw : '';
      const reqSkills = Array.isArray(ruleRaw.required_skills)
        ? [...new Set(ruleRaw.required_skills.map(skillTxt => String(skillTxt || '').trim()).filter(Boolean))]
        : [];
      unitRules[uid] = {
        accept_cross_ward: ruleRaw.accept_cross_ward === undefined ? true : Boolean(ruleRaw.accept_cross_ward),
        min_rn_ladder: rMinRn,
        min_pn_ladder: rMinPn,
        required_skills: reqSkills
      };
    }
  }
  return {
    enabled,
    blocked_ladders: ALL_CLINICAL_LADDERS.filter(code => blockedSet.has(code)),
    allow_replace_home_off: src.allow_replace_home_off === undefined
      ? def.allow_replace_home_off
      : Boolean(src.allow_replace_home_off),
    min_monthly_rest_days: minMonthlyRestDays,
    default_is_overtime: true,
    unit_rules: unitRules
  };
}

function loadCrossWardPolicy(storage) {
  if (!storage || typeof storage.getSetting !== 'function') {
    return sanitizeCrossWardPolicy({});
  }
  const rawJson = storage.getSetting(SETTING_KEYS.CROSS_WARD_POLICY, '');
  if (!rawJson) return sanitizeCrossWardPolicy({});
  try {
    return sanitizeCrossWardPolicy(JSON.parse(rawJson));
  } catch (e) {
    return sanitizeCrossWardPolicy({});
  }
}

function saveCrossWardPolicy(storage, rawPolicy) {
  const clean = sanitizeCrossWardPolicy(rawPolicy);
  if (storage && typeof storage.setSetting === 'function') {
    storage.setSetting(
      SETTING_KEYS.CROSS_WARD_POLICY,
      JSON.stringify(clean),
      'นโยบายกลางการขอขึ้นเวรข้ามวอร์ด (Cross-Ward Open Shift) และเกณฑ์สมรรถนะรายวอร์ด'
    );
  }
  return clean;
}

const VALID_ALERT_ROLES = Object.freeze([
  RBAC_ROLES.SUPER_ADMIN,
  RBAC_ROLES.ADMIN,
  RBAC_ROLES.HEAD_NURSE,
  RBAC_ROLES.RN,
  RBAC_ROLES.PN
]);

function isValidEmailAddress(raw) {
  const strVal = String(raw || '').trim();
  if (!strVal || strVal.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(strVal);
}

function parseEmailList(input) {
  const arr = Array.isArray(input)
    ? input
    : String(input || '').split(/[,;\n\r]+/);
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const clean = String(raw || '').trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function parseUsernameList(input) {
  const arr = Array.isArray(input)
    ? input
    : String(input || '').split(/[,;\n\r]+/);
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const clean = String(raw || '').trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.slice(0, 50);
}

function sanitizeLoginEmailAlertPolicy(raw = {}, { strictEmailValidation = false } = {}) {
  const def = SYSTEM_DEFAULTS.DEFAULT_LOGIN_EMAIL_ALERT_POLICY;
  const src = raw && typeof raw === 'object' ? raw : {};

  const parsedRecipients = src.recipients !== undefined ? parseEmailList(src.recipients) : [...def.recipients];
  const invalidEmails = parsedRecipients.filter(addr => !isValidEmailAddress(addr));
  if (strictEmailValidation && invalidEmails.length > 0) {
    const err = new Error(`รูปแบบอีเมลผู้รับไม่ถูกต้อง: ${invalidEmails.join(', ')}`);
    err.statusCode = 400;
    err.code = 'INVALID_EMAIL_FORMAT';
    throw err;
  }
  const validRecipients = parsedRecipients.filter(isValidEmailAddress).slice(0, 10);

  const rawRoles = Array.isArray(src.notify_roles) ? src.notify_roles : [...def.notify_roles];
  const validRolesSet = new Set(VALID_ALERT_ROLES);
  const notifyRoles = [...new Set(rawRoles.map(roleTxt => String(roleTxt || '').trim().toUpperCase()).filter(roleTxt => validRolesSet.has(roleTxt)))];

  const skipUsernames = src.skip_usernames !== undefined ? parseUsernameList(src.skip_usernames) : [...def.skip_usernames];
  const rawCooldown = Number(src.cooldown_seconds);
  const cooldownSeconds = Number.isFinite(rawCooldown)
    ? Math.max(0, Math.min(3600, Math.round(rawCooldown)))
    : def.cooldown_seconds;

  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : def.enabled,
    recipients: validRecipients,
    notify_on_success: src.notify_on_success !== undefined ? Boolean(src.notify_on_success) : def.notify_on_success,
    notify_on_lockout: src.notify_on_lockout !== undefined ? Boolean(src.notify_on_lockout) : def.notify_on_lockout,
    notify_roles: notifyRoles,
    skip_usernames: skipUsernames,
    cooldown_seconds: cooldownSeconds
  };
}

function loadLoginEmailAlertPolicy(storage) {
  if (!storage || typeof storage.getSetting !== 'function') {
    return sanitizeLoginEmailAlertPolicy({});
  }
  const rawJson = storage.getSetting(SETTING_KEYS.LOGIN_EMAIL_ALERT_POLICY, '');
  if (!rawJson) return sanitizeLoginEmailAlertPolicy({});
  try {
    return sanitizeLoginEmailAlertPolicy(JSON.parse(rawJson));
  } catch (e) {
    return sanitizeLoginEmailAlertPolicy({});
  }
}

function saveLoginEmailAlertPolicy(storage, rawPolicy) {
  const clean = sanitizeLoginEmailAlertPolicy(rawPolicy, { strictEmailValidation: true });
  if (storage && typeof storage.setSetting === 'function') {
    storage.setSetting(
      SETTING_KEYS.LOGIN_EMAIL_ALERT_POLICY,
      JSON.stringify(clean),
      'นโยบายแจ้งเตือนการเข้าสู่ระบบทางอีเมล (Login Security Email Alert — เฉพาะ SUPER_ADMIN)'
    );
  }
  return clean;
}

function getPublicPolicySummary(horizonOrHour = RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI, headcountPolicy = null, crossWardPolicy = null) {
  const isObj = horizonOrHour && typeof horizonOrHour === 'object';
  const limitEnabled = isObj ? (horizonOrHour.enabled !== false) : true;
  const maxMonths = isObj
    ? clampAdvanceBookingMaxMonths(horizonOrHour.maxMonths)
    : RULES.ADVANCE_BOOKING_MAX_MONTHS;
  const openDay = isObj
    ? clampBookingOpenDay(horizonOrHour.openDay)
    : SYSTEM_DEFAULTS.BOOKING_OPEN_DAY;
  const openHour = normalizeBookingOpenHour(isObj ? horizonOrHour.openHour : horizonOrHour);
  const resolvedHeadcount = headcountPolicy
    ? sanitizeShiftHeadcountPolicy(headcountPolicy)
    : sanitizeShiftHeadcountPolicy({});
  const resolvedCrossWard = crossWardPolicy
    ? sanitizeCrossWardPolicy(crossWardPolicy)
    : sanitizeCrossWardPolicy({});
  return {
    defaultHospitalName: SYSTEM_DEFAULTS.HOSPITAL_NAME,
    stdHoursPerDay: SYSTEM_DEFAULTS.STD_HOURS_PER_DAY,
    advanceBookingLimitEnabled: limitEnabled,
    advanceBookingMaxMonths: maxMonths,
    bookingOpenDay: openDay,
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
    defaultFairTierPolicy: {
      ...SYSTEM_DEFAULTS.DEFAULT_FAIR_TIER_POLICY,
      tiers: SYSTEM_DEFAULTS.DEFAULT_FAIR_TIER_POLICY.tiers.map(tier => ({ ...tier }))
    },
    allClinicalLadders: [...ALL_CLINICAL_LADDERS],
    seniorClinicalLadders: [...SENIOR_CLINICAL_LADDERS],
    clinicalLadderCatalog: CLINICAL_LADDER_CATALOG.map(item => ({
      code: item.code,
      staffType: item.staffType,
      shortLabel: item.shortLabel,
      label: item.label,
      rank: item.rank,
      isSenior: item.isSenior,
      aliases: [...item.aliases]
    })),
    defaultShiftHeadcountPolicy: {
      ...SYSTEM_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY,
      counted_ladders: [...SYSTEM_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY.counted_ladders]
    },
    shiftHeadcountPolicy: resolvedHeadcount,
    defaultCrossWardPolicy: {
      ...SYSTEM_DEFAULTS.DEFAULT_CROSS_WARD_POLICY,
      blocked_ladders: [...SYSTEM_DEFAULTS.DEFAULT_CROSS_WARD_POLICY.blocked_ladders],
      unit_rules: {}
    },
    crossWardPolicy: resolvedCrossWard,
    settingKeys: { ...SETTING_KEYS },
    dutyRoleLabels: { ...DUTY_ROLE_LABELS },
    fairness: {
      idealMaxDnDiff: RULES.FAIRNESS_IDEAL_MAX_DN_DIFF,
      hardMaxDnDiff: RULES.FAIRNESS_HARD_MAX_DN_DIFF
    },
    systemNotes: {
      autoFillPrefix: SYSTEM_NOTES.AUTO_FILL_PREFIX,
      autoApproveTag: SYSTEM_NOTES.AUTO_APPROVE_TAG,
      autoApproveActor: SYSTEM_NOTES.AUTO_APPROVE_ACTOR,
      autoApproveActorMatch: SYSTEM_NOTES.AUTO_APPROVE_ACTOR_MATCH,
      publishAutoApproveNote: SYSTEM_NOTES.PUBLISH_AUTO_APPROVE_NOTE,
      publishAutoRejectReason: SYSTEM_NOTES.PUBLISH_AUTO_REJECT_REASON
    },
    roleGroups: {
      adminRoles: [...ROLE_GROUPS.ADMIN_ROLES],
      managerRoles: [...ROLE_GROUPS.MANAGER_ROLES],
      selfServiceRoles: [...ROLE_GROUPS.SELF_SERVICE_ROLES]
    },
    enums: {
      rbacRoles: { ...RBAC_ROLES },
      swapStatus: { ...SWAP_STATUS },
      rosterStatus: { ...ROSTER_STATUS },
      requestTypes: { ...REQUEST_TYPES },
      requestIdPrefixes: { ...REQUEST_ID_PREFIXES }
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

function getStaffHomeUnitIds(staff) {
  const out = [];
  if (Array.isArray(staff?.assigned_units)) {
    for (const unitItem of staff.assigned_units) {
      const clean = String(unitItem || '').trim();
      if (clean && !out.includes(clean)) out.push(clean);
    }
  }
  const primary = String(staff?.primary_unit_id || '').trim();
  if (primary && !out.includes(primary)) out.push(primary);
  return out;
}

function resolveStaffOriginMeta(staff, viewedUnitId = '', unitsById = {}) {
  const homeUnitIds = getStaffHomeUnitIds(staff);
  const homeUnitId = homeUnitIds[0] || '';
  const homeUnit = homeUnitId ? (unitsById?.[homeUnitId] || null) : null;
  const homeUnitCode = String(homeUnit?.unit_code || '').trim();
  const homeUnitName = String(homeUnit?.unit_name || homeUnitId || '').trim();
  const isCrossWard = Boolean(viewedUnitId && homeUnitIds.length > 0 && !homeUnitIds.includes(viewedUnitId));
  return {
    home_unit_id: homeUnitId,
    home_unit_code: homeUnitCode,
    home_unit_name: homeUnitName,
    is_cross_ward: isCrossWard
  };
}

const EXTERNAL_SERVICE_URLS = Object.freeze({
  RESEND_EMAILS_API: process.env.RESEND_API_URL || 'https://api.resend.com/emails',
  THAI_HOLIDAY_ICS: process.env.THAI_HOLIDAY_ICS_URL || 'https://calendar.google.com/calendar/ical/th.th%23holiday%40group.v.calendar.google.com/public/basic.ics'
});

module.exports = {
  THAI_UTC_OFFSET_MS,
  MS_PER_DAY,
  STANDARD_SHIFT_HOURS,
  AVATAR_POLICY,
  SECURITY_POLICY,
  EXTERNAL_SERVICE_URLS,
  isValidAvatarDataUrl,
  compareUnitsByNameThenCode,
  RBAC_ROLES,
  isSuperAdminRole,
  isAdminRole,
  isManagerRole,
  SWAP_STATUS,
  ROSTER_STATUS,
  REQUEST_TYPES,
  getRequestIdPrefix,
  OFF_CODES,
  EXPLICIT_LEAVE_CODES,
  WORK_SHIFT_CODES,
  LOCKED_SHIFT_CODES,
  CLINICAL_LADDER_CATALOG,
  CLINICAL_LADDER_BY_CODE,
  ALL_CLINICAL_LADDERS,
  SENIOR_CLINICAL_LADDERS,
  getDefaultLadderForStaffType,
  normalizeThaiPrefix,
  normalizeClinicalLadderCode,
  ROLE_GROUPS,
  DUTY_ROLE_LABELS,
  SETTING_KEYS,
  SYSTEM_NOTES,
  SYSTEM_DEFAULTS,
  RULES,
  syncShiftCodeSets,
  getDayOfWeekOffCap,
  clampMaxConsecutiveOffDays,
  clampAdvanceBookingMaxMonths,
  clampBookingOpenDay,
  normalizeBookingOpenHour,
  formatBookingOpenTime,
  resolveHorizonSettings,
  isAutoFillNote,
  stripAutoFillPrefix,
  isAutoApproveRecord,
  normalizeCountInShiftQuotaFlag,
  sanitizeShiftHeadcountPolicy,
  loadShiftHeadcountPolicy,
  saveShiftHeadcountPolicy,
  loadCrossWardPolicy,
  saveCrossWardPolicy,
  isValidEmailAddress,
  loadLoginEmailAlertPolicy,
  saveLoginEmailAlertPolicy,
  isStaffCountedInShiftQuota,
  countsTowardDailyQuota,
  computeMinShiftsFromHours,
  computePersonalMinimumMetrics,
  resolveHospitalName,
  getPublicPolicySummary,
  getStaffHomeUnitIds,
  resolveStaffOriginMeta
};
