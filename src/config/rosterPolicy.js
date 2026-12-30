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

const THAI_UTC_OFFSET_MS = 7 * 3600 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const STANDARD_SHIFT_HOURS = 12;

const RBAC_ROLES = Object.freeze({
  SUPER_ADMIN: 'SUPER_ADMIN',
  ADMIN: 'ADMIN',
  HEAD_NURSE: 'HEAD_NURSE',
  NURSE: 'NURSE',
  RN: 'RN',
  PN: 'PN'
});

const SWAP_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED'
});

const ROSTER_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  PUBLISHED: 'PUBLISHED',
  SWAPPED: 'SWAPPED'
});

const REQUEST_TYPES = Object.freeze({
  SHIFT_BOOKING: 'SHIFT_BOOKING',
  PRE_OFF_REQUEST: 'PRE_OFF_REQUEST',
  SWAP: 'SWAP',
  CROSS_WARD_SHIFT: 'CROSS_WARD_SHIFT'
});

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

const ROLE_GROUPS = Object.freeze({
  SUPER_ADMIN_ROLES: Object.freeze(new Set([RBAC_ROLES.SUPER_ADMIN])),
  ADMIN_ROLES: Object.freeze(new Set([RBAC_ROLES.SUPER_ADMIN, RBAC_ROLES.ADMIN])),
  MANAGER_ROLES: Object.freeze(new Set([RBAC_ROLES.SUPER_ADMIN, RBAC_ROLES.ADMIN, RBAC_ROLES.HEAD_NURSE])),
  SELF_SERVICE_ROLES: Object.freeze(new Set([RBAC_ROLES.NURSE, RBAC_ROLES.RN, RBAC_ROLES.PN]))
});

function resolveNormalizedRole(roleOrUser) {
  const raw = (roleOrUser && typeof roleOrUser === 'object') ? roleOrUser.rbac_role : roleOrUser;
  return String(raw || '').trim().toUpperCase();
}

function isSuperAdminRole(roleOrUser) {
  return ROLE_GROUPS.SUPER_ADMIN_ROLES.has(resolveNormalizedRole(roleOrUser));
}

function isAdminRole(roleOrUser) {
  return ROLE_GROUPS.ADMIN_ROLES.has(resolveNormalizedRole(roleOrUser));
}

function isManagerRole(roleOrUser) {
  return ROLE_GROUPS.MANAGER_ROLES.has(resolveNormalizedRole(roleOrUser));
}

const DUTY_ROLE_LABELS = Object.freeze({
  IN_CHARGE: 'หัวหน้าเวร',
  IN_CHARGE_ZONE: 'หัวหน้าเวรรวม'
});

const CLINICAL_LADDER_CATALOG = Object.freeze([
  Object.freeze({
    code: 'HEAD',
    staffType: 'RN',
    shortLabel: 'Head Nurse',
    label: 'Head Nurse — หัวหน้าหอผู้ป่วย/แผนก',
    rank: 1,
    isSenior: true,
    aliases: Object.freeze(['HEAD', 'HN', 'HEAD NURSE', 'HEAD_NURSE', 'HEADNURSE', 'หัวหน้าหอผู้ป่วย/แผนก', 'หัวหน้าหอผู้ป่วย', 'หัวหน้าแผนก', 'หัวหน้าตึก', 'หัวหน้าพยาบาล', 'หัวหน้างาน'])
  }),
  Object.freeze({
    code: 'SR_RN',
    staffType: 'RN',
    shortLabel: 'Senior RN',
    label: 'Senior RN — พยาบาลวิชาชีพอาวุโส',
    rank: 2,
    isSenior: true,
    aliases: Object.freeze(['SR_RN', 'SENIOR RN', 'SENIOR_RN', 'SENIORRN', 'SR RN', 'N4', 'N3', 'RN4', 'RN3', 'พยาบาลวิชาชีพชำนาญการพิเศษ', 'พยาบาลชำนาญการพิเศษ', 'ชำนาญการพิเศษ', 'พยาบาลเชี่ยวชาญ', 'เชี่ยวชาญ', 'พยาบาลวิชาชีพอาวุโส', 'พยาบาลอาวุโส', 'พยาบาลวิชาชีพชำนาญการ', 'พยาบาลชำนาญการ', 'ชำนาญการ'])
  }),
  Object.freeze({
    code: 'RN',
    staffType: 'RN',
    shortLabel: 'RN',
    label: 'RN — พยาบาลวิชาชีพปฏิบัติการ',
    rank: 3,
    isSenior: false,
    aliases: Object.freeze(['RN', 'STAFF RN', 'STAFF_RN', 'GENERAL RN', 'RN_STAFF', 'N2', 'RN2', 'พยาบาลวิชาชีพปฏิบัติการ', 'พยาบาลปฏิบัติการ', 'พยาบาลวิชาชีพ', 'พยาบาลทั่วไป'])
  }),
  Object.freeze({
    code: 'NEW_RN',
    staffType: 'RN',
    shortLabel: 'New RN',
    label: 'New RN — พยาบาลวิชาชีพใหม่',
    rank: 4,
    isSenior: false,
    aliases: Object.freeze(['NEW_RN', 'NEW RN', 'NEWRN', 'N1', 'RN1', 'พยาบาลวิชาชีพใหม่', 'พยาบาลใหม่', 'พยาบาลจบใหม่', 'จบใหม่', 'NEW GRAD'])
  }),
  Object.freeze({
    code: 'SR_PN',
    staffType: 'PN',
    shortLabel: 'Senior PN',
    label: 'Senior PN — ผู้ช่วยพยาบาลอาวุโส',
    rank: 5,
    isSenior: false,
    aliases: Object.freeze(['SR_PN', 'SENIOR PN', 'SENIOR_PN', 'SENIORPN', 'SR PN', 'PN2', 'ผู้ช่วยพยาบาลอาวุโส', 'ผู้ช่วยอาวุโส', 'ผู้ช่วยพยาบาลชำนาญงาน', 'ผู้ช่วยชำนาญงาน'])
  }),
  Object.freeze({
    code: 'PN',
    staffType: 'PN',
    shortLabel: 'PN',
    label: 'PN — ผู้ช่วยพยาบาลปฏิบัติการ',
    rank: 6,
    isSenior: false,
    aliases: Object.freeze(['PN', 'STAFF PN', 'STAFF_PN', 'GENERAL PN', 'PN_STAFF', 'PN1', 'ผู้ช่วยพยาบาลปฏิบัติการ', 'ผู้ช่วยปฏิบัติการ', 'ผู้ช่วยพยาบาล', 'ผู้ช่วย'])
  }),
  Object.freeze({
    code: 'NEW_PN',
    staffType: 'PN',
    shortLabel: 'New PN',
    label: 'New PN — ผู้ช่วยพยาบาลใหม่',
    rank: 7,
    isSenior: false,
    aliases: Object.freeze(['NEW_PN', 'NEW PN', 'NEWPN', 'PN0', 'ผู้ช่วยพยาบาลใหม่', 'ผู้ช่วยใหม่', 'ผู้ช่วยจบใหม่'])
  })
]);

const ALL_CLINICAL_LADDERS = Object.freeze(CLINICAL_LADDER_CATALOG.map(x => x.code));
const SENIOR_CLINICAL_LADDERS = Object.freeze(CLINICAL_LADDER_CATALOG.filter(x => x.isSenior).map(x => x.code));
const CLINICAL_LADDER_BY_CODE = Object.freeze(
  Object.fromEntries(CLINICAL_LADDER_CATALOG.map(x => [x.code, x]))
);
const CLINICAL_LADDER_ALIAS_MAP = new Map();
for (const opt of CLINICAL_LADDER_CATALOG) {
  CLINICAL_LADDER_ALIAS_MAP.set(opt.code.toLowerCase(), opt.code);
  CLINICAL_LADDER_ALIAS_MAP.set(opt.shortLabel.toLowerCase(), opt.code);
  CLINICAL_LADDER_ALIAS_MAP.set(opt.label.toLowerCase().replace(/\s+/g, ' '), opt.code);
  for (const al of opt.aliases) {
    CLINICAL_LADDER_ALIAS_MAP.set(al.toLowerCase().replace(/\s+/g, ' '), opt.code);
  }
}

function getDefaultLadderForStaffType(staffType = 'RN') {
  return String(staffType || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
}

function normalizeThaiPrefix(rawPrefix) {
  const s = String(rawPrefix ?? '').trim();
  if (!s) return '';
  if (s === 'นางสาว' || s === 'นางสาว.' || s === 'น.ส') return 'น.ส.';
  return s;
}

function getClinicalLadderLabel(code) {
  const key = String(code || '').trim().toUpperCase();
  const matched = CLINICAL_LADDER_BY_CODE[key];
  if (matched) return matched.shortLabel;
  const resolved = CLINICAL_LADDER_ALIAS_MAP.get(key.toLowerCase());
  return resolved ? CLINICAL_LADDER_BY_CODE[resolved].shortLabel : (key || '-');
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
  // ตัดส่วนคำอธิบายด้านหลัง เช่น "Head Nurse — หัวหน้าหอผู้ป่วย/แผนก", "Senior RN - ...", "HEAD — ...", "N2 — ..."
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

const SYSTEM_NOTES = Object.freeze({
  AUTO_FILL_PREFIX: '[Auto-Fill]',
  AUTO_APPROVE_TAG: '[Auto-Approve]',
  AUTO_APPROVE_ACTOR: 'ระบบอนุมัติอัตโนมัติ (ในโควตา)',
  AUTO_APPROVE_ACTOR_MATCH: 'อนุมัติอัตโนมัติ',
  PUBLISH_AUTO_APPROVE_NOTE: 'อนุมัติอัตโนมัติพร้อมประกาศตารางเวรประจำเดือน',
  PUBLISH_AUTO_REJECT_REASON: 'ประกาศตารางเวรประจำเดือนแล้ว (คำขอเกินโควตาหรือขัดกับตารางที่หัวหน้าจัด)'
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
    ot_calc_mode: 'SHIFT_FLAG',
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
      ot_calc_mode: 'SHIFT_FLAG',
      std_hours_per_day: 8
    })
  }),
  DEFAULT_FAIR_TIER_POLICY: Object.freeze({
    tiers: Object.freeze([
      Object.freeze({ tier_id: 'TIER_1', label_th: 'ขอน้อย / ยืดหยุ่นสูง (0–5 วัน)', min_req: 0, max_req: 5, target_shifts: 18 }),
      Object.freeze({ tier_id: 'TIER_2', label_th: 'ขอปานกลาง (6–10 วัน)', min_req: 6, max_req: 10, target_shifts: 16 }),
      Object.freeze({ tier_id: 'TIER_3', label_th: 'ขอมาก (11–15+ วัน)', min_req: 11, max_req: 99, target_shifts: 14 })
    ]),
    tier_step_shifts: 2,
    min_threshold_mode: 'NET_HOURS_ROUND',
    deduct_leave_from_min_hours: true,
    auto_mark_ot_above_min: true,
    allow_ot_above_ward_cap: false
  }),
  DEFAULT_SHIFT_HEADCOUNT_POLICY: Object.freeze({
    // ตัวเลือก A (Whitelist): ระดับที่อยู่ในรายการนี้นับเป็นอัตรากำลังลงกะและเข้า Auto-Fill • ระดับที่ไม่ได้ติ๊กไม่นับและข้าม Auto-Fill เสมอ
    counted_ladders: Object.freeze(['HEAD', 'SR_RN', 'RN', 'NEW_RN', 'SR_PN', 'PN', 'NEW_PN']),
    auto_fill_non_headcount: 'SKIP'
  }),
  DEFAULT_CROSS_WARD_POLICY: Object.freeze({
    enabled: true,
    blocked_ladders: Object.freeze(['NEW_RN', 'NEW_PN']),
    allow_replace_home_off: true,
    min_monthly_rest_days: 4,
    default_is_overtime: true,
    unit_rules: Object.freeze({})
  }),
  DEFAULT_LOGIN_EMAIL_ALERT_POLICY: Object.freeze({
    enabled: false,
    recipients: Object.freeze([]),
    notify_on_success: true,
    notify_on_lockout: true,
    notify_roles: Object.freeze([]),
    skip_usernames: Object.freeze([]),
    cooldown_seconds: 60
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

function clampAdvanceBookingMaxMonths(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return RULES.ADVANCE_BOOKING_MAX_MONTHS;
  return Math.min(12, Math.max(1, Math.round(n)));
}

function clampBookingOpenDay(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return SYSTEM_DEFAULTS.BOOKING_OPEN_DAY;
  return Math.min(28, Math.max(1, Math.round(n)));
}

function formatBookingOpenTime(hour) {
  const h = normalizeBookingOpenHour(hour);
  return `${String(h).padStart(2, '0')}:00`;
}

/**
 * อ่านค่าตั้งค่ากฎจำกัดการจองและจัดตารางล่วงหน้าจาก m_system_settings (SSOT)
 */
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

function normalizeCountInShiftQuotaFlag(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val === 0 ? false : (val === 1 ? true : null);
  const s = String(val).trim().toLowerCase();
  if (!s || ['auto', 'default', 'null', 'ตามนโยบาย', 'อัตโนมัติ'].includes(s)) return null;
  if (['1', 'true', 'yes', 'y', 'on', 'ใช่', 'นับ', 'นับกำลัง', 'เปิด'].includes(s)) return true;
  if (['0', 'false', 'no', 'n', 'off', 'ไม่ใช่', 'ไม่นับ', 'ไม่นับกำลัง', 'ปิด', 'supernumerary'].includes(s)) return false;
  return null;
}

function sanitizeShiftHeadcountPolicy(raw = {}) {
  const def = SYSTEM_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY;
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawList = Array.isArray(src.counted_ladders) ? src.counted_ladders : def.counted_ladders;
  const mapped = [];
  for (const x of rawList) {
    const token = String(x || '').trim().toUpperCase();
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
    // บังคับมาตรฐานเดียว: ระดับที่ไม่ได้ติ๊กจะไม่นับเป็นอัตรากำลังและข้ามออกจากระบบ Auto-Fill เสมอ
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

/**
 * ตรวจว่าช่องเวรทำงานนี้นับรวมในกรอบโควตาอัตรากำลังรายวันของหอผู้ป่วยหรือไม่ (SSOT)
 * - หากบุคลากรถูกตั้งค่าไม่นับเป็นอัตรากำลัง (Supernumerary หรืออยู่นอก Whitelist) -> คืนค่า false ทันที
 * - เวรปกติ (!is_overtime) และ เวร OT ในกรอบวอร์ด (is_overtime && ot_in_quota) -> นับรวมในกรอบวอร์ด 100% (ป้องกันจัดคนล้นวอร์ด)
 * - เวรเสริมพิเศษนอกกรอบ (is_overtime && !ot_in_quota) -> ไม่กินโควตาปกติ (เฉพาะหัวหน้า Override เอง)
 */
function countsTowardDailyQuota(cell, staff = null, headcountPolicy = null) {
  if (!cell) return false;
  if (staff && !isStaffCountedInShiftQuota(staff, headcountPolicy)) return false;
  return !cell.is_overtime || Boolean(cell.ot_in_quota);
}

/**
 * แปลงชั่วโมงเกณฑ์ขั้นต่ำเป็นจำนวนเวรเต็ม (กะละ 12 ชม.) ตามโหมดนโยบายกลาง (SSOT)
 */
function computeMinShiftsFromHours(hours, mode = 'NET_HOURS_ROUND', shiftHours = 12) {
  const h = Math.max(0, Number(hours || 0));
  const perShift = Math.max(1, Number(shiftHours || 12));
  if (h <= 0) return 0;
  return String(mode || '').toUpperCase() === 'NET_HOURS_CEIL'
    ? Math.ceil(h / perShift)
    : Math.round(h / perShift);
}

/**
 * คำนวณชั่วโมงขั้นต่ำสุทธิและจำนวนเวรขั้นต่ำสุทธิรายบุคคลหลังหักวันลาตามสิทธิ์ (SSOT)
 * ใช้ร่วมกันทั้งระบบ: evaluateUnitMonthRoster, Fair-Request Tier Engine, Publish Preview, Payroll & Nurse Portal
 */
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

function sanitizeCrossWardPolicy(raw = {}) {
  const def = SYSTEM_DEFAULTS.DEFAULT_CROSS_WARD_POLICY;
  const src = (raw && typeof raw === 'object') ? raw : {};
  const enabled = src.enabled === undefined ? def.enabled : Boolean(src.enabled);
  const blockedRaw = Array.isArray(src.blocked_ladders) ? src.blocked_ladders : [...def.blocked_ladders];
  const blockedSet = new Set();
  for (const item of blockedRaw) {
    const k = String(item || '').trim().toUpperCase();
    const canonical = CLINICAL_LADDER_BY_CODE[k]
      ? k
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
        ? [...new Set(ruleRaw.required_skills.map(s => String(s || '').trim()).filter(Boolean))]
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
    blocked_ladders: ALL_CLINICAL_LADDERS.filter(c => blockedSet.has(c)),
    allow_replace_home_off: src.allow_replace_home_off === undefined
      ? def.allow_replace_home_off
      : Boolean(src.allow_replace_home_off),
    min_monthly_rest_days: minMonthlyRestDays,
    // กติกาโรงพยาบาล: ข้ามวอร์ดนับเป็น OT ทุกครั้ง (ot_in_quota = true เพื่อนับรวมเติมกรอบโควตาวอร์ดปลายทางด้วย) และจ่ายงบที่วอร์ดปลายทางตาม Cost Center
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
  const s = String(raw || '').trim();
  if (!s || s.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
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
  const invalidEmails = parsedRecipients.filter(e => !isValidEmailAddress(e));
  if (strictEmailValidation && invalidEmails.length > 0) {
    const err = new Error(`รูปแบบอีเมลผู้รับไม่ถูกต้อง: ${invalidEmails.join(', ')}`);
    err.statusCode = 400;
    err.code = 'INVALID_EMAIL_FORMAT';
    throw err;
  }
  const validRecipients = parsedRecipients.filter(isValidEmailAddress).slice(0, 10);

  const rawRoles = Array.isArray(src.notify_roles) ? src.notify_roles : [...def.notify_roles];
  const validRolesSet = new Set(VALID_ALERT_ROLES);
  const notifyRoles = [...new Set(rawRoles.map(r => String(r || '').trim().toUpperCase()).filter(r => validRolesSet.has(r)))];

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

/**
 * ส่งออกสรุปกติการะบบ (SSOT) สำหรับให้ Frontend แสดงผลโดยไม่ต้อง Hardcode
 */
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
      tiers: SYSTEM_DEFAULTS.DEFAULT_FAIR_TIER_POLICY.tiers.map(t => ({ ...t }))
    },
    allClinicalLadders: [...ALL_CLINICAL_LADDERS],
    seniorClinicalLadders: [...SENIOR_CLINICAL_LADDERS],
    clinicalLadderCatalog: CLINICAL_LADDER_CATALOG.map(x => ({
      code: x.code,
      staffType: x.staffType,
      shortLabel: x.shortLabel,
      label: x.label,
      rank: x.rank,
      isSenior: x.isSenior,
      aliases: [...x.aliases]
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
    for (const u of staff.assigned_units) {
      const clean = String(u || '').trim();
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

module.exports = {
  THAI_UTC_OFFSET_MS,
  MS_PER_DAY,
  STANDARD_SHIFT_HOURS,
  RBAC_ROLES,
  isSuperAdminRole,
  isAdminRole,
  isManagerRole,
  SWAP_STATUS,
  ROSTER_STATUS,
  REQUEST_TYPES,
  REQUEST_ID_PREFIXES,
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
  getClinicalLadderLabel,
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
  sanitizeCrossWardPolicy,
  loadCrossWardPolicy,
  saveCrossWardPolicy,
  isValidEmailAddress,
  sanitizeLoginEmailAlertPolicy,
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
