/**
 * True Isomorphic Single Source of Truth (SSOT) — Smart Nurse Roster Shared Policy
 * โหลดใช้งานร่วมกันทั้งฝั่ง Backend (Node.js require) และฝั่ง Frontend (window.SmartNurseSharedPolicy)
 * ห้ามคัดลอกค่าคงที่หรือฟังก์ชันในไฟล์นี้ไปประกาศซ้ำใน rosterPolicy.js หรือ ui-utils.js
 */
(function initSmartNurseSharedPolicy(rootObj, factoryFn) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factoryFn();
  } else if (rootObj) {
    rootObj.SmartNurseSharedPolicy = factoryFn();
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), () => {
  const THAI_UTC_OFFSET_MS = 7 * 3600 * 1000;
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const STANDARD_SHIFT_HOURS = 12;

  function getCurrentThaiDateObj(baseMs = Date.now()) {
    return new Date(baseMs + THAI_UTC_OFFSET_MS);
  }

  const RBAC_ROLES = Object.freeze({
    SUPER_ADMIN: 'SUPER_ADMIN',
    ADMIN: 'ADMIN',
    HEAD_NURSE: 'HEAD_NURSE',
    NURSE: 'NURSE',
    RN: 'RN',
    PN: 'PN'
  });

  const ROLE_GROUPS = Object.freeze({
    SUPER_ADMIN_ROLES: Object.freeze(new Set([RBAC_ROLES.SUPER_ADMIN])),
    ADMIN_ROLES: Object.freeze(new Set([RBAC_ROLES.SUPER_ADMIN, RBAC_ROLES.ADMIN])),
    MANAGER_ROLES: Object.freeze(new Set([RBAC_ROLES.SUPER_ADMIN, RBAC_ROLES.ADMIN, RBAC_ROLES.HEAD_NURSE])),
    SELF_SERVICE_ROLES: Object.freeze(new Set([RBAC_ROLES.NURSE, RBAC_ROLES.RN, RBAC_ROLES.PN]))
  });

  function resolveNormalizedRole(roleOrUser) {
    const rawRole = (roleOrUser && typeof roleOrUser === 'object') ? roleOrUser.rbac_role : roleOrUser;
    return String(rawRole || '').trim().toUpperCase();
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

  const DUTY_ROLE_LABELS = {
    IN_CHARGE: 'หัวหน้าเวร',
    IN_CHARGE_ZONE: 'หัวหน้าเวรรวม'
  };

  const SYSTEM_NOTES = {
    AUTO_FILL_PREFIX: '[Auto-Fill]',
    AUTO_APPROVE_TAG: '[Auto-Approve]',
    AUTO_APPROVE_ACTOR: 'ระบบอนุมัติอัตโนมัติ (ในโควตา)',
    AUTO_APPROVE_ACTOR_MATCH: 'อนุมัติอัตโนมัติ',
    PUBLISH_AUTO_APPROVE_NOTE: 'อนุมัติอัตโนมัติพร้อมประกาศตารางเวรประจำเดือน',
    PUBLISH_AUTO_REJECT_REASON: 'ประกาศตารางเวรประจำเดือนแล้ว (คำขอเกินโควตาหรือขัดกับตารางที่หัวหน้าจัด)'
  };

  function applyRuntimeLabelOverrides(pol) {
    if (!pol || typeof pol !== 'object') return;
    if (pol.dutyRoleLabels && typeof pol.dutyRoleLabels === 'object') {
      if (pol.dutyRoleLabels.IN_CHARGE) DUTY_ROLE_LABELS.IN_CHARGE = pol.dutyRoleLabels.IN_CHARGE;
      if (pol.dutyRoleLabels.IN_CHARGE_ZONE) DUTY_ROLE_LABELS.IN_CHARGE_ZONE = pol.dutyRoleLabels.IN_CHARGE_ZONE;
    }
    if (pol.systemNotes && typeof pol.systemNotes === 'object') {
      if (pol.systemNotes.autoFillPrefix) SYSTEM_NOTES.AUTO_FILL_PREFIX = pol.systemNotes.autoFillPrefix;
      if (pol.systemNotes.autoApproveTag) SYSTEM_NOTES.AUTO_APPROVE_TAG = pol.systemNotes.autoApproveTag;
      if (pol.systemNotes.autoApproveActor) SYSTEM_NOTES.AUTO_APPROVE_ACTOR = pol.systemNotes.autoApproveActor;
      if (pol.systemNotes.autoApproveActorMatch) SYSTEM_NOTES.AUTO_APPROVE_ACTOR_MATCH = pol.systemNotes.autoApproveActorMatch;
      if (pol.systemNotes.publishAutoApproveNote) SYSTEM_NOTES.PUBLISH_AUTO_APPROVE_NOTE = pol.systemNotes.publishAutoApproveNote;
      if (pol.systemNotes.publishAutoRejectReason) SYSTEM_NOTES.PUBLISH_AUTO_REJECT_REASON = pol.systemNotes.publishAutoRejectReason;
    }
  }

  function isAutoFillNote(note) {
    return String(note || '').startsWith(SYSTEM_NOTES.AUTO_FILL_PREFIX);
  }

  function stripAutoFillPrefix(note) {
    return String(note || '').replace(/^\[Auto-Fill\]\s*/i, '').trim();
  }

  function isAutoApproveRecord(swapRec) {
    if (!swapRec) return false;
    if (swapRec.is_auto_approved) return true;
    if (swapRec.status !== SWAP_STATUS.APPROVED) return false;
    return String(swapRec.review_note || '').includes(SYSTEM_NOTES.AUTO_APPROVE_TAG) ||
      String(swapRec.reviewed_by || '').includes(SYSTEM_NOTES.AUTO_APPROVE_ACTOR_MATCH);
  }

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

  const ALL_CLINICAL_LADDERS = Object.freeze(CLINICAL_LADDER_CATALOG.map(item => item.code));
  const SENIOR_CLINICAL_LADDERS = Object.freeze(CLINICAL_LADDER_CATALOG.filter(item => item.isSenior).map(item => item.code));
  const CLINICAL_LADDER_BY_CODE = Object.freeze(
    Object.fromEntries(CLINICAL_LADDER_CATALOG.map(item => [item.code, item]))
  );

  const SHARED_SYSTEM_DEFAULTS = Object.freeze({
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

  const POLICY_DEFAULTS = Object.freeze({
    DEFAULT_HOSPITAL_NAME: SHARED_SYSTEM_DEFAULTS.HOSPITAL_NAME,
    DEFAULT_COMPENSATION_POLICY: SHARED_SYSTEM_DEFAULTS.DEFAULT_COMPENSATION_POLICY,
    DEFAULT_FAIR_TIER_POLICY: SHARED_SYSTEM_DEFAULTS.DEFAULT_FAIR_TIER_POLICY,
    DEFAULT_SHIFT_HEADCOUNT_POLICY: SHARED_SYSTEM_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY,
    DEFAULT_CROSS_WARD_POLICY: SHARED_SYSTEM_DEFAULTS.DEFAULT_CROSS_WARD_POLICY,
    ALL_CLINICAL_LADDERS,
    SENIOR_CLINICAL_LADDERS,
    CLINICAL_LADDER_CATALOG,
    DEFAULT_SHIFT_BADGE_COLORS: Object.freeze({
      D: '#0284c7',
      N: '#4338ca',
      OFF: '#64748b',
      V: '#0d9488',
      VAC: '#0d9488',
      SICK: '#e11d48',
      TRN: '#d97706'
    }),
    FAIRNESS_IDEAL_MAX_DN_DIFF: 3,
    FAIRNESS_HARD_MAX_DN_DIFF: 4
  });

  const AVATAR_POLICY = Object.freeze({
    MAX_DATA_URL_LENGTH: 280000,
    MAX_UPLOAD_FILE_BYTES: 5 * 1024 * 1024,
    CANVAS_SIZE_PX: 160,
    COMPRESS_QUALITY: 0.84,
    DATA_URL_REGEX: /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/
  });

  function isValidAvatarDataUrl(urlVal) {
    const strVal = String(urlVal || '').trim();
    return Boolean(strVal && strVal.length <= AVATAR_POLICY.MAX_DATA_URL_LENGTH && AVATAR_POLICY.DATA_URL_REGEX.test(strVal));
  }

  function compareUnitsByNameThenCode(a, b) {
    const nameDiff = String(a?.unit_name || '').localeCompare(String(b?.unit_name || ''), 'th', { numeric: true, sensitivity: 'base' });
    if (nameDiff !== 0) return nameDiff;
    const codeDiff = String(a?.unit_code || '').localeCompare(String(b?.unit_code || ''), 'en', { numeric: true, sensitivity: 'base' });
    if (codeDiff !== 0) return codeDiff;
    return String(a?.unit_id || '').localeCompare(String(b?.unit_id || ''), 'en', { numeric: true });
  }

  function buildInitialRuntimePolicy() {
    return {
      defaultHospitalName: POLICY_DEFAULTS.DEFAULT_HOSPITAL_NAME,
      stdHoursPerDay: POLICY_DEFAULTS.DEFAULT_COMPENSATION_POLICY.std_hours_per_day,
      advanceBookingLimitEnabled: true,
      advanceBookingMaxMonths: 2,
      bookingOpenDay: SHARED_SYSTEM_DEFAULTS.BOOKING_OPEN_DAY,
      bookingOpenHour: SHARED_SYSTEM_DEFAULTS.BOOKING_OPEN_HOUR_THAI,
      bookingOpenTime: '08:00',
      maxConsecutiveSameShift: 3,
      preferredMaxConsecutiveShifts: 5,
      maxConsecutiveShiftsDefault: 6,
      maxConsecutiveOffDaysHardCap: 9,
      defaultMonthlyOffQuota: 15,
      defaultCompensationPolicy: { ...POLICY_DEFAULTS.DEFAULT_COMPENSATION_POLICY },
      defaultFairTierPolicy: {
        ...POLICY_DEFAULTS.DEFAULT_FAIR_TIER_POLICY,
        tiers: POLICY_DEFAULTS.DEFAULT_FAIR_TIER_POLICY.tiers.map(tier => ({ ...tier }))
      },
      allClinicalLadders: [...ALL_CLINICAL_LADDERS],
      seniorClinicalLadders: [...SENIOR_CLINICAL_LADDERS],
      clinicalLadderCatalog: CLINICAL_LADDER_CATALOG.map(item => ({ ...item })),
      defaultShiftHeadcountPolicy: {
        ...POLICY_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY,
        counted_ladders: [...POLICY_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY.counted_ladders]
      },
      shiftHeadcountPolicy: {
        ...POLICY_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY,
        counted_ladders: [...POLICY_DEFAULTS.DEFAULT_SHIFT_HEADCOUNT_POLICY.counted_ladders]
      },
      fairness: {
        idealMaxDnDiff: POLICY_DEFAULTS.FAIRNESS_IDEAL_MAX_DN_DIFF,
        hardMaxDnDiff: POLICY_DEFAULTS.FAIRNESS_HARD_MAX_DN_DIFF
      },
      systemNotes: {
        autoFillPrefix: SYSTEM_NOTES.AUTO_FILL_PREFIX,
        autoApproveTag: SYSTEM_NOTES.AUTO_APPROVE_TAG,
        autoApproveActor: SYSTEM_NOTES.AUTO_APPROVE_ACTOR,
        autoApproveActorMatch: SYSTEM_NOTES.AUTO_APPROVE_ACTOR_MATCH,
        publishAutoApproveNote: SYSTEM_NOTES.PUBLISH_AUTO_APPROVE_NOTE,
        publishAutoRejectReason: SYSTEM_NOTES.PUBLISH_AUTO_REJECT_REASON
      }
    };
  }

  return {
    THAI_UTC_OFFSET_MS,
    MS_PER_DAY,
    STANDARD_SHIFT_HOURS,
    getCurrentThaiDateObj,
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
    applyRuntimeLabelOverrides,
    isAutoFillNote,
    stripAutoFillPrefix,
    isAutoApproveRecord,
    CLINICAL_LADDER_CATALOG,
    CLINICAL_LADDER_BY_CODE,
    ALL_CLINICAL_LADDERS,
    SENIOR_CLINICAL_LADDERS,
    SHARED_SYSTEM_DEFAULTS,
    POLICY_DEFAULTS,
    buildInitialRuntimePolicy
  };
});
