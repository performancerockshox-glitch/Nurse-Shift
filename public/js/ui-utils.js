/**
 * Single Source of Truth (SSOT) — Smart Nurse Roster Frontend UI, Icons, Formatters & Runtime Policy
 * ศูนย์รวมค่าคงที่ปฏิทินไทย, ไอคอน SVG/PNG, ฟังก์ชันจัดรูปแบบวันที่/ตัวเลข และกติการะบบที่ซิงก์สดจาก Backend (/api/policy, /api/bootstrap)
 * ใช้ร่วมกันทุกหน้าจอ: app.js (Desktop), nurse-portal.js (/nurse), admin-portal.js (/admin) และโมดูลย่อยทั้งหมด
 */
(function initSmartNurseUI(global) {
  const THAI_MONTHS_FULL = Object.freeze([
    'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
    'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
  ]);
  const THAI_MONTHS_SHORT = Object.freeze([
    'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
    'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
  ]);
  const THAI_DOW_FULL = Object.freeze([
    'อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'
  ]);
  const THAI_DOW_SHORT = Object.freeze(['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส']);

  const DUTY_ROLE_LABELS = {
    IN_CHARGE: 'หัวหน้าเวร',
    IN_CHARGE_ZONE: 'หัวหน้าเวรรวม'
  };

  const SWAP_STATUS_LABELS = Object.freeze({
    PENDING: 'รอหัวหน้าพยาบาลอนุมัติ',
    APPROVED: 'อนุมัติแล้ว',
    APPROVED_AUTO: 'อนุมัติอัตโนมัติ (ในโควตา)',
    REJECTED: 'ปฏิเสธแล้ว',
    CANCELLED: 'ยกเลิกโดยผู้ยื่น'
  });

  const REQUEST_TYPE_LABELS = Object.freeze({
    SHIFT_BOOKING: 'ขอจองเวรล่วงหน้า',
    PRE_OFF_REQUEST: 'ขอหยุด / ลาล่วงหน้า',
    SWAP: 'ขอแลกเวร',
    CROSS_WARD_SHIFT: 'ขอขึ้นเวรข้ามวอร์ด'
  });

  const SYSTEM_NOTES = {
    AUTO_FILL_PREFIX: '[Auto-Fill]',
    AUTO_APPROVE_TAG: '[Auto-Approve]',
    AUTO_APPROVE_ACTOR: 'ระบบอนุมัติอัตโนมัติ (ในโควตา)',
    AUTO_APPROVE_ACTOR_MATCH: 'อนุมัติอัตโนมัติ',
    PUBLISH_AUTO_APPROVE_NOTE: 'อนุมัติอัตโนมัติพร้อมประกาศตารางเวรประจำเดือน',
    PUBLISH_AUTO_REJECT_REASON: 'ประกาศตารางเวรประจำเดือนแล้ว (คำขอเกินโควตาหรือขัดกับตารางที่หัวหน้าจัด)'
  };

  const POLICY_DEFAULTS = Object.freeze({
    DEFAULT_HOSPITAL_NAME: 'ศูนย์การแพทย์กาญจนาภิเษก',
    DEFAULT_COMPENSATION_POLICY: Object.freeze({
      rn_in_charge_rate: 150,
      pn_in_charge_rate: 0,
      ot_stack_shift_allowance: false,
      holiday_pay_mode: 'AUTO_HOLIDAY_OT',
      ot_calc_mode: 'SHIFT_FLAG',
      std_hours_per_day: 8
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
      default_is_overtime: false,
      unit_rules: Object.freeze({})
    }),
    ALL_CLINICAL_LADDERS: Object.freeze(['HEAD', 'SR_RN', 'RN', 'NEW_RN', 'SR_PN', 'PN', 'NEW_PN']),
    SENIOR_CLINICAL_LADDERS: Object.freeze(['HEAD', 'SR_RN']),
    CLINICAL_LADDER_CATALOG: Object.freeze([
      Object.freeze({ code: 'HEAD', staffType: 'RN', shortLabel: 'Head Nurse', label: 'Head Nurse — หัวหน้าหอผู้ป่วย/แผนก', rank: 1, isSenior: true }),
      Object.freeze({ code: 'SR_RN', staffType: 'RN', shortLabel: 'Senior RN', label: 'Senior RN — พยาบาลวิชาชีพอาวุโส', rank: 2, isSenior: true }),
      Object.freeze({ code: 'RN', staffType: 'RN', shortLabel: 'RN', label: 'RN — พยาบาลวิชาชีพปฏิบัติการ', rank: 3, isSenior: false }),
      Object.freeze({ code: 'NEW_RN', staffType: 'RN', shortLabel: 'New RN', label: 'New RN — พยาบาลวิชาชีพใหม่', rank: 4, isSenior: false }),
      Object.freeze({ code: 'SR_PN', staffType: 'PN', shortLabel: 'Senior PN', label: 'Senior PN — ผู้ช่วยพยาบาลอาวุโส', rank: 5, isSenior: false }),
      Object.freeze({ code: 'PN', staffType: 'PN', shortLabel: 'PN', label: 'PN — ผู้ช่วยพยาบาลปฏิบัติการ', rank: 6, isSenior: false }),
      Object.freeze({ code: 'NEW_PN', staffType: 'PN', shortLabel: 'New PN', label: 'New PN — ผู้ช่วยพยาบาลใหม่', rank: 7, isSenior: false })
    ]),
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

  let runtimePolicy = {
    defaultHospitalName: POLICY_DEFAULTS.DEFAULT_HOSPITAL_NAME,
    stdHoursPerDay: POLICY_DEFAULTS.DEFAULT_COMPENSATION_POLICY.std_hours_per_day,
    advanceBookingLimitEnabled: true,
    advanceBookingMaxMonths: 2,
    bookingOpenDay: 1,
    bookingOpenHour: 8,
    bookingOpenTime: '08:00',
    maxConsecutiveSameShift: 3,
    preferredMaxConsecutiveShifts: 5,
    maxConsecutiveShiftsDefault: 6,
    maxConsecutiveOffDaysHardCap: 9,
    defaultMonthlyOffQuota: 15,
    defaultCompensationPolicy: { ...POLICY_DEFAULTS.DEFAULT_COMPENSATION_POLICY },
    defaultFairTierPolicy: {
      ...POLICY_DEFAULTS.DEFAULT_FAIR_TIER_POLICY,
      tiers: POLICY_DEFAULTS.DEFAULT_FAIR_TIER_POLICY.tiers.map(t => ({ ...t }))
    },
    allClinicalLadders: [...POLICY_DEFAULTS.ALL_CLINICAL_LADDERS],
    seniorClinicalLadders: [...POLICY_DEFAULTS.SENIOR_CLINICAL_LADDERS],
    clinicalLadderCatalog: POLICY_DEFAULTS.CLINICAL_LADDER_CATALOG.map(x => ({ ...x })),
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

  function syncRuntimePolicy(payloadOrPolicy) {
    if (!payloadOrPolicy || typeof payloadOrPolicy !== 'object') return runtimePolicy;
    const pol = (payloadOrPolicy.policy && typeof payloadOrPolicy.policy === 'object')
      ? payloadOrPolicy.policy
      : payloadOrPolicy;
    runtimePolicy = {
      ...runtimePolicy,
      ...pol,
      defaultCompensationPolicy: {
        ...runtimePolicy.defaultCompensationPolicy,
        ...(pol.defaultCompensationPolicy || {})
      },
      defaultFairTierPolicy: pol.defaultFairTierPolicy && typeof pol.defaultFairTierPolicy === 'object'
        ? {
          ...runtimePolicy.defaultFairTierPolicy,
          ...pol.defaultFairTierPolicy,
          tiers: Array.isArray(pol.defaultFairTierPolicy.tiers)
            ? pol.defaultFairTierPolicy.tiers.map(t => ({ ...t }))
            : runtimePolicy.defaultFairTierPolicy.tiers
        }
        : runtimePolicy.defaultFairTierPolicy,
      clinicalLadderCatalog: Array.isArray(pol.clinicalLadderCatalog) && pol.clinicalLadderCatalog.length > 0
        ? pol.clinicalLadderCatalog.map(x => ({ ...x }))
        : runtimePolicy.clinicalLadderCatalog,
      seniorClinicalLadders: Array.isArray(pol.seniorClinicalLadders) && pol.seniorClinicalLadders.length > 0
        ? [...pol.seniorClinicalLadders]
        : runtimePolicy.seniorClinicalLadders,
      shiftHeadcountPolicy: pol.shiftHeadcountPolicy && typeof pol.shiftHeadcountPolicy === 'object'
        ? {
          ...runtimePolicy.shiftHeadcountPolicy,
          ...pol.shiftHeadcountPolicy,
          counted_ladders: Array.isArray(pol.shiftHeadcountPolicy.counted_ladders)
            ? [...pol.shiftHeadcountPolicy.counted_ladders]
            : runtimePolicy.shiftHeadcountPolicy.counted_ladders
        }
        : runtimePolicy.shiftHeadcountPolicy,
      fairness: {
        ...runtimePolicy.fairness,
        ...(pol.fairness || {})
      },
      systemNotes: {
        ...runtimePolicy.systemNotes,
        ...(pol.systemNotes || {})
      }
    };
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
    return runtimePolicy;
  }

  function getRuntimePolicy() {
    return runtimePolicy;
  }

  function getDefaultFairTierPolicy() {
    const rt = runtimePolicy?.defaultFairTierPolicy || POLICY_DEFAULTS.DEFAULT_FAIR_TIER_POLICY;
    return {
      ...rt,
      tiers: Array.isArray(rt.tiers) ? rt.tiers.map(t => ({ ...t })) : []
    };
  }

  /**
   * คืนค่าเกณฑ์ชั่วโมงขั้นต่ำสุทธิรายบุคคล (หลังหักวันลาตามสิทธิ์) จาก SSOT staffStats
   */
  function resolveStaffMinHours(stat, fallbackStdHours = 0) {
    if (stat && stat.personal_min_hours !== undefined && stat.personal_min_hours !== null) {
      const n = Number(stat.personal_min_hours);
      if (Number.isFinite(n)) return n;
    }
    const fb = Number(stat?.standard_monthly_hours ?? fallbackStdHours ?? 0);
    return Number.isFinite(fb) ? fb : 0;
  }

  // ==================== SHARED ICONS (SSOT) ====================
  function daySvg(size = 15, extraStyle = '', color = '#f59e0b') {
    const styleAttr = extraStyle ? ` style="${extraStyle}"` : '';
    return `<svg class="shift-svg-icon day" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true"${styleAttr}><circle cx="12" cy="12" r="5" fill="${color}"/><g stroke="${color}" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="2" x2="12" y2="4.5"/><line x1="12" y1="19.5" x2="12" y2="22"/><line x1="4.93" y1="4.93" x2="6.7" y2="6.7"/><line x1="17.3" y1="17.3" x2="19.07" y2="19.07"/><line x1="2" y1="12" x2="4.5" y2="12"/><line x1="19.5" y1="12" x2="22" y2="12"/><line x1="4.93" y1="19.07" x2="6.7" y2="17.3"/><line x1="17.3" y1="6.7" x2="19.07" y2="4.93"/></g></svg>`;
  }

  function nightSvg(size = 15, extraStyle = '') {
    const styleAttr = extraStyle ? ` style="${extraStyle}"` : '';
    return `<svg class="shift-svg-icon night" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true"${styleAttr}><path d="M20.35 15.36A9 9 0 0 1 8.64 3.65a9 9 0 1 0 11.71 11.71Z" fill="#4f46e5"/><path d="M17.5 4.5l.65 1.45 1.45.65-1.45.65-.65 1.45-.65-1.45-1.45-.65 1.45-.65.65-1.45Z" fill="#f59e0b"/><circle cx="20.5" cy="9.5" r="1" fill="#6366f1"/></svg>`;
  }

  function vacVSvg(size = 15, extraStyle = '') {
    const styleAttr = extraStyle ? ` style="${extraStyle}"` : '';
    return `<svg class="shift-svg-icon vac" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true"${styleAttr}><line x1="6" y1="3.8" x2="12" y2="19.5" stroke="#ed1c24" stroke-width="5.2" stroke-linecap="round"/><line x1="18" y1="3.8" x2="12" y2="19.5" stroke="#2b4fa2" stroke-width="5.2" stroke-linecap="round"/><line x1="18" y1="3.8" x2="14.8" y2="12.1" stroke="#f5a614" stroke-width="5.2" stroke-linecap="round"/></svg>`;
  }

  function money3dSvg(size = 16) {
    return `<svg class="np-money-3d-icon inline" width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect x="2" y="13" width="23" height="12" rx="3" fill="#15803d"/><rect x="2" y="10" width="23" height="12" rx="3" fill="#16a34a"/><rect x="2" y="7" width="23" height="12" rx="3" fill="#22c55e" stroke="#bbf7d0" stroke-width="0.9"/><rect x="10.5" y="7" width="6" height="12" rx="1" fill="#fef9c3" opacity="0.92"/><circle cx="7" cy="13" r="1.5" fill="#bbf7d0"/><circle cx="20" cy="13" r="1.5" fill="#bbf7d0"/><circle cx="23.5" cy="21" r="6.5" fill="#b45309"/><circle cx="23" cy="19.5" r="6.5" fill="#f59e0b" stroke="#fef08a" stroke-width="1"/><circle cx="23" cy="19.5" r="2.2" fill="#78350f" opacity="0.7"/></svg>`;
  }

  function shiftIconSvg(code, size = 15) {
    const upper = String(code || '').toUpperCase();
    if (upper === 'D') return daySvg(size);
    if (upper === 'N') return nightSvg(size);
    return '';
  }

  function starImg(size = 14, style = 'vertical-align:-0.18em; margin-right:3px;') {
    const styleAttr = style ? ` style="${style}"` : '';
    return `<img src="/assets/star.png" alt="" width="${size}" height="${size}"${styleAttr}>`;
  }

  function crownImg(size = 13, className = 'head-nurse-crown-mark', title = 'Head Nurse — หัวหน้าหอผู้ป่วย/แผนก') {
    const clsAttr = className ? ` class="${className}"` : '';
    const titleAttr = title ? ` title="${title}"` : '';
    return `<img src="/assets/crown.png" alt="Head Nurse" width="${size}" height="${size}"${clsAttr}${titleAttr}>`;
  }

  function seniorRnRankImg(size = 13, className = 'head-nurse-crown-mark', title = 'Senior RN — พยาบาลวิชาชีพอาวุโส') {
    const clsAttr = className ? ` class="${className}"` : '';
    const titleAttr = title ? ` title="${title}"` : '';
    return `<img src="/assets/senior-rn-star.png" alt="Senior RN" width="${size}" height="${size}"${clsAttr}${titleAttr}>`;
  }

  function renderClinicalLadderIconHtml(code, size = 13, className = 'head-nurse-crown-mark') {
    const upper = String(code || '').trim().toUpperCase();
    if (upper === 'HEAD') return crownImg(size, className, 'Head Nurse — หัวหน้าหอผู้ป่วย/แผนก');
    if (upper === 'SR_RN') return seniorRnRankImg(size, className, 'Senior RN — พยาบาลวิชาชีพอาวุโส');
    return '';
  }

  function thunderImg(size = 14, style = 'vertical-align:-0.18em; margin-right:3px;') {
    const styleAttr = style ? ` style="${style}"` : '';
    return `<img src="/assets/thunder.png" alt="" width="${size}" height="${size}"${styleAttr}>`;
  }

  function thunderSvg(size = 9, color = '#fef08a') {
    return `<svg class="ot-bolt-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${color}" aria-hidden="true"><polygon points="13,2 3,14 12,14 11,22 21,10 12,10"/></svg>`;
  }

  function otBadgeHtml(className = 'ot-dot', size = 14, withTitle = true) {
    const titleAttr = withTitle ? ' title="เวรล่วงเวลา (OT)"' : '';
    return `<span class="${className}"${titleAttr}><img class="ot-thunder-img" src="/assets/thunder.png" alt="OT" width="${size}" height="${size}"></span>`;
  }

  function swapArrowsImg(size = 15, style = 'vertical-align:-0.2em; margin-right:5px;') {
    const styleAttr = style ? ` style="${style}"` : '';
    return `<img src="/assets/up-and-down-arrows.png" alt="" width="${size}" height="${size}"${styleAttr}>`;
  }

  function clipboardImg(size = 16, style = 'flex-shrink:0; display:block;') {
    const styleAttr = style ? ` style="${style}"` : '';
    return `<img src="/assets/schedule.png" alt="" width="${size}" height="${size}"${styleAttr}>`;
  }

  function bookingImg(size = 15, style = 'vertical-align:-0.2em; margin-right:5px;') {
    const styleAttr = style ? ` style="${style}"` : '';
    return `<img src="/assets/booking.png" alt="" width="${size}" height="${size}"${styleAttr}>`;
  }

  function profitImg(size = 18, style = 'vertical-align:-0.22em; margin-right:6px;') {
    const styleAttr = style ? ` style="${style}"` : '';
    return `<img src="/assets/profit.png" alt="" width="${size}" height="${size}"${styleAttr}>`;
  }

  function clockImg(size = 18, style = 'vertical-align:-0.24em; margin-right:5px;') {
    const styleAttr = style ? ` style="${style}"` : '';
    return `<img src="/assets/vecteezy_clock-icon-illustration-clock-with-blue-style-flat-icon_83072746.png" alt="" width="${size}" height="${size}"${styleAttr}>`;
  }

  function formatShiftTimeLabel(code, shifts = [], fallbackLabel = '') {
    const upper = String(code || '').toUpperCase();
    const match = Array.isArray(shifts)
      ? shifts.find(s => s && String(s.shift_code || '').toUpperCase() === upper)
      : null;
    if (match && match.start_time && match.end_time) {
      const prefix = upper === 'D' ? 'เวรกลางวัน' : (upper === 'N' ? 'เวรกลางคืน' : (match.short_label || upper));
      return `${prefix} (${upper}: ${match.start_time}–${match.end_time})`;
    }
    if (fallbackLabel) return fallbackLabel;
    if (upper === 'D') return 'เวรกลางวัน (D: 07:00–19:00)';
    if (upper === 'N') return 'เวรกลางคืน (N: 19:00–07:00)';
    return upper;
  }

  function buildBookingRuleSummaryText(policy = null, unit = null) {
    const pol = policy && typeof policy === 'object' ? policy : getRuntimePolicy();
    const maxPref = Number(pol?.preferredMaxConsecutiveShifts || 5);
    const maxSame = Number(pol?.maxConsecutiveSameShift || 3);
    const maxTotal = Number(pol?.maxConsecutiveShiftsDefault || 6);
    const maxOff = Number(unit?.max_consecutive_off_days || pol?.maxConsecutiveOffDaysHardCap || 9);
    return `ขอเวรได้: DN, DDN, DDDNN, DNN, DNNN, D_N, D_NN, NNN (≤ ${maxPref} เวรติด) • ห้ามกดขอ ND, N_D และ ${maxTotal} เวรติด (DDDNNN) • D/N ≤ ${maxSame} วันติด • หยุด ≤ ${maxOff} วันติด`;
  }

  function simClockSvg(size = null) {
    const dimAttr = size ? ` width="${size}" height="${size}"` : '';
    return `<svg${dimAttr} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.8 13.9A9 9 0 1 1 18.4 5.6" stroke="#1e2c3a" stroke-width="2.6" stroke-linecap="round"/><path d="M19.8 2.8L20.5 7.2L16.1 6.5Z" fill="#1e2c3a" stroke="#1e2c3a" stroke-width="1" stroke-linejoin="round"/><g stroke="#1e2c3a" stroke-width="1.8" stroke-linecap="round"><line x1="12" y1="5.2" x2="12" y2="6.6"/><line x1="12" y1="17.4" x2="12" y2="18.8"/><line x1="5.2" y1="12" x2="6.6" y2="12"/><line x1="17.4" y1="12" x2="18.8" y2="12"/></g><polyline points="9.2 7.2 12 12.2 15.6 10.2" stroke="#d6303c" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  const DAY_ICON_SVG = daySvg(15);
  const NIGHT_ICON_SVG = nightSvg(15);
  const VAC_V_ICON_SVG = vacVSvg(15);

  const ICONS = Object.freeze({
    DAY_ICON_SVG,
    NIGHT_ICON_SVG,
    VAC_V_ICON_SVG,
    daySvg,
    nightSvg,
    vacVSvg,
    money3dSvg,
    shiftIconSvg,
    starImg,
    crownImg,
    seniorRnRankImg,
    thunderImg,
    thunderSvg,
    otBadgeHtml,
    swapArrowsImg,
    clipboardImg,
    bookingImg,
    profitImg,
    clockImg,
    simClockSvg
  });

  // ==================== SHARED SYSTEM NOTE & RECORD HELPERS ====================
  function isAutoFillNote(note) {
    return String(note || '').startsWith(SYSTEM_NOTES.AUTO_FILL_PREFIX);
  }

  function stripAutoFillPrefix(note) {
    return String(note || '').replace(/^\[Auto-Fill\]\s*/i, '').trim();
  }

  function isAutoApproveRecord(sw) {
    if (!sw) return false;
    if (sw.is_auto_approved) return true;
    if (sw.status !== 'APPROVED') return false;
    return String(sw.review_note || '').includes(SYSTEM_NOTES.AUTO_APPROVE_TAG) ||
      String(sw.reviewed_by || '').includes(SYSTEM_NOTES.AUTO_APPROVE_ACTOR_MATCH);
  }

  // ==================== SHARED ESCAPE, NUMBER & DATE FORMATTERS ====================
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/`/g, '&#96;');
  }

  function sanitizeCsvCell(val) {
    const s = val === null || val === undefined ? '' : String(val);
    if (!s) return '';
    const ch = s[0];
    if (ch === '=' || ch === '@' || ch === '\t' || ch === '\r') return `'${s}`;
    if ((ch === '+' || ch === '-') && !/^[+-]\d+(\.\d+)?$/.test(s.trim())) return `'${s}`;
    return s;
  }

  function fmtNum(val) {
    const n = Number(val || 0);
    return Number.isFinite(n) ? n.toLocaleString('en-US') : '0';
  }

  function fmtInt(val) {
    const n = Number(val || 0);
    return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '0';
  }

  function fmtSigned(val) {
    const n = Number(val || 0);
    return n > 0 ? `+${n}` : String(n);
  }

  function formatDMY(iso) {
    if (!iso || typeof iso !== 'string') return iso ? String(iso) : '-';
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return iso;
    return `${m[3]}/${m[2]}/${Number(m[1]) + 543}`;
  }

  function formatShortDate(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return iso || '-';
    return `${m[3]}/${m[2]}`;
  }

  function formatDateTimeDMY(ts) {
    if (!ts) return '-';
    const s = String(ts).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return formatDMY(s);
    const dt = new Date(s);
    if (!Number.isNaN(dt.getTime())) {
      const dPart = dt.toLocaleDateString('th-TH', {
        timeZone: 'Asia/Bangkok',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
      });
      const tPart = dt.toLocaleTimeString('th-TH', {
        timeZone: 'Asia/Bangkok',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      });
      return `${dPart} ${tPart}`;
    }
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/);
    if (!m) return s;
    const dmy = `${m[3]}/${m[2]}/${Number(m[1]) + 543}`;
    return m[4] ? `${dmy} ${m[4]}` : dmy;
  }

  function formatMonthMMYYYY(ym) {
    if (!ym) return '-';
    const m = String(ym).match(/^(\d{4})-(\d{2})$/);
    if (!m) return String(ym);
    return `${m[2]}/${Number(m[1]) + 543}`;
  }

  function formatThaiMonthLabel(ym) {
    if (!ym || !String(ym).includes('-')) return ym || '-';
    const [y, m] = String(ym).split('-').map(Number);
    if (!y || !m) return String(ym);
    return `${THAI_MONTHS_FULL[m - 1] || m} ${y + 543}`;
  }

  function formatThaiShortMonthLabel(ym) {
    if (!ym || !String(ym).includes('-')) return ym || '-';
    const [y, m] = String(ym).split('-').map(Number);
    if (!y || !m) return String(ym);
    return `${THAI_MONTHS_SHORT[(m || 1) - 1] || m} ${y + 543}`;
  }

  function formatThaiFullDate(iso) {
    if (!iso || !String(iso).includes('-')) return iso || '-';
    const dt = new Date(`${iso}T00:00:00`);
    if (Number.isNaN(dt.getTime())) return iso;
    return `วัน${THAI_DOW_FULL[dt.getDay()]}ที่ ${formatDMY(iso)}`;
  }

  function formatThaiShortHeroDate(iso) {
    const dt = iso && String(iso).includes('-') ? new Date(`${iso}T00:00:00`) : new Date();
    if (Number.isNaN(dt.getTime())) return iso || '-';
    const dowShort = THAI_DOW_SHORT[dt.getDay()] || '';
    const day = dt.getDate();
    const monShort = THAI_MONTHS_SHORT[dt.getMonth()] || '';
    const beYear = dt.getFullYear() + 543;
    return `${dowShort} ${day} ${monShort} ${beYear}`;
  }

  function getThaiTimeGreetingHtml() {
    const hr = new Date().getHours();
    const sunSvg = daySvg(16, 'margin-left:5px; margin-right:0; vertical-align:-0.18em;', '#fde047');
    const moonSvg = nightSvg(16, 'margin-left:5px; margin-right:0; vertical-align:-0.18em;');
    if (hr >= 5 && hr < 12) return `สวัสดีตอนเช้า${sunSvg}`;
    if (hr >= 12 && hr < 17) return `สวัสดีตอนบ่าย${sunSvg}`;
    if (hr >= 17 && hr < 21) return `สวัสดีตอนเย็น${sunSvg}`;
    return `สวัสดีตอนดึก${moonSvg}`;
  }

  function shiftMonth(monthStr, delta) {
    const [y, m] = String(monthStr || '').split('-').map(Number);
    if (!y || !m) return String(monthStr || '');
    const dt = new Date(Date.UTC(y, (m - 1) + Number(delta || 0), 1));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  function syncSelectPinHint({
    selectId,
    hintId,
    attrName = 'data-pin',
    formatMessage = pin => `PIN สำหรับทดสอบ: ${pin}`,
    hideWhenEmpty = false
  } = {}) {
    const staffSel = document.getElementById(selectId);
    const hintEl = document.getElementById(hintId);
    if (!staffSel || !hintEl) return;
    const opt = staffSel.options[staffSel.selectedIndex];
    const hintPin = opt?.getAttribute(attrName) || '';
    hintEl.textContent = hintPin ? formatMessage(hintPin) : '';
    if (hideWhenEmpty) {
      hintEl.style.display = hintPin ? '' : 'none';
    }
  }

  function formatDisplayTextDates(text) {
    if (text === null || text === undefined) return '';
    return String(text)
      .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, y, mo, d) => `${d}/${mo}/${Number(y) + 543}`)
      .replace(/\b(20\d{2})-(\d{2})\b/g, (_, y, mo) => `${mo}/${Number(y) + 543}`);
  }

  function getLastDayOfMonthIso(ym) {
    const [y, m] = String(ym || '').split('-').map(Number);
    if (!y || !m) return '';
    const last = new Date(y, m, 0).getDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  }

  function createToast({
    containerId = 'toast-container',
    toastClass = 'toast',
    durationMs = 4500,
    fadeOutMs = 0,
    formatDates = true
  } = {}) {
    return function showToast(msg, type = 'info', opts = null) {
      const wrap = document.getElementById(containerId);
      if (!wrap) return;
      const el = document.createElement('div');
      el.className = `${toastClass} ${type}`;
      const text = formatDates ? formatDisplayTextDates(msg) : String(msg ?? '');
      if (opts && opts.iconHtml) {
        el.style.display = 'inline-flex';
        el.style.alignItems = 'center';
        el.style.gap = '6px';
        const iconSpan = document.createElement('span');
        iconSpan.style.display = 'inline-flex';
        iconSpan.style.flexShrink = '0';
        iconSpan.innerHTML = opts.iconHtml;
        el.appendChild(iconSpan);
        el.appendChild(document.createTextNode(text));
      } else {
        el.textContent = text;
      }
      wrap.appendChild(el);
      if (fadeOutMs > 0) {
        setTimeout(() => {
          el.style.opacity = '0';
          el.style.transition = `opacity ${fadeOutMs}ms ease`;
          setTimeout(() => el.remove(), fadeOutMs);
        }, durationMs);
      } else {
        setTimeout(() => el.remove(), durationMs);
      }
    };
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

  const ADMIN_ROLE_SET = Object.freeze(new Set([RBAC_ROLES.SUPER_ADMIN, RBAC_ROLES.ADMIN]));
  const MANAGER_ROLE_SET = Object.freeze(new Set([RBAC_ROLES.SUPER_ADMIN, RBAC_ROLES.ADMIN, RBAC_ROLES.HEAD_NURSE, 'DIRECTOR']));

  function resolveRoleUpper(roleOrUser) {
    const raw = (roleOrUser && typeof roleOrUser === 'object') ? roleOrUser.rbac_role : roleOrUser;
    return String(raw || '').trim().toUpperCase();
  }

  function isSuperAdminRole(roleOrUser) {
    return resolveRoleUpper(roleOrUser) === RBAC_ROLES.SUPER_ADMIN;
  }

  function isAdminRole(roleOrUser) {
    return ADMIN_ROLE_SET.has(resolveRoleUpper(roleOrUser));
  }

  function isManagerRole(roleOrUser) {
    return MANAGER_ROLE_SET.has(resolveRoleUpper(roleOrUser));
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

  function getCurrentThaiDateObj(baseMs = Date.now()) {
    return new Date(baseMs + THAI_UTC_OFFSET_MS);
  }

  function resolveMonthInputValue(inputId, appState) {
    const inp = document.getElementById(inputId);
    const val = String(inp?.value || '').trim();
    if (/^\d{4}-\d{2}$/.test(val)) return val;
    const fallback = appState?.currentMonth || String(appState?.todayDate || '').slice(0, 7);
    if (inp && fallback) inp.value = fallback;
    return fallback;
  }

  function createApiClient({
    getToken = () => '',
    checkSuccessFlag = true,
    isUnauthorized = (res) => res.status === 401,
    onUnauthorized = null,
    buildErrorMessage = (res, data) => data.message || `HTTP ${res.status}`
  } = {}) {
    return async function apiRequest(url, options = {}) {
      const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
      const token = typeof getToken === 'function' ? getToken() : '';
      if (token && !headers.Authorization) {
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch(url, {
        credentials: 'same-origin',
        ...options,
        headers
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || (checkSuccessFlag && data.success === false)) {
        if (typeof onUnauthorized === 'function' && isUnauthorized(res, data, url)) {
          onUnauthorized(res, data, url);
        }
        const err = new Error(buildErrorMessage(res, data));
        err.code = data.code || '';
        err.payload = data;
        throw err;
      }
      return data;
    };
  }

  function getClinicalLadderCatalog() {
    return (Array.isArray(runtimePolicy.clinicalLadderCatalog) && runtimePolicy.clinicalLadderCatalog.length > 0)
      ? runtimePolicy.clinicalLadderCatalog
      : POLICY_DEFAULTS.CLINICAL_LADDER_CATALOG;
  }

  function getClinicalLadderShortLabel(code) {
    const raw = String(code || '').trim().toUpperCase();
    if (!raw) return '-';
    const cat = getClinicalLadderCatalog();
    const hit = cat.find(x => String(x.code || '').toUpperCase() === raw);
    if (hit) return hit.shortLabel || hit.code;
    if (['N4', 'N3', 'RN4', 'RN3'].includes(raw)) return 'Senior RN';
    if (['N2', 'RN2'].includes(raw)) return 'RN';
    if (raw === 'N1' || raw === 'RN1') return 'New RN';
    if (raw === 'PN2') return 'Senior PN';
    if (raw === 'PN1') return 'PN';
    if (raw === 'PN0') return 'New PN';
    return raw;
  }

  function isHeadNurseLadder(code) {
    return String(code || '').trim().toUpperCase() === 'HEAD';
  }

  function getClinicalLadderFullLabel(code) {
    const raw = String(code || '').trim().toUpperCase();
    if (!raw) return '-';
    const cat = getClinicalLadderCatalog();
    const hit = cat.find(x => String(x.code || '').toUpperCase() === raw);
    return hit ? (hit.label || hit.shortLabel || hit.code) : getClinicalLadderShortLabel(raw);
  }

  global.SmartNurseUI = {
    THAI_UTC_OFFSET_MS,
    MS_PER_DAY,
    STANDARD_SHIFT_HOURS,
    RBAC_ROLES,
    isSuperAdminRole,
    isAdminRole,
    isManagerRole,
    SWAP_STATUS,
    ROSTER_STATUS,
    THAI_MONTHS_FULL,
    THAI_MONTHS_SHORT,
    THAI_DOW_FULL,
    THAI_DOW_SHORT,
    DUTY_ROLE_LABELS,
    SWAP_STATUS_LABELS,
    REQUEST_TYPE_LABELS,
    SYSTEM_NOTES,
    POLICY_DEFAULTS,
    DAY_ICON_SVG,
    NIGHT_ICON_SVG,
    VAC_V_ICON_SVG,
    ICONS,
    syncRuntimePolicy,
    getRuntimePolicy,
    getClinicalLadderCatalog,
    getClinicalLadderShortLabel,
    getClinicalLadderFullLabel,
    isHeadNurseLadder,
    renderClinicalLadderIconHtml,
    getDefaultFairTierPolicy,
    resolveStaffMinHours,
    formatShiftTimeLabel,
    buildBookingRuleSummaryText,
    isAutoFillNote,
    stripAutoFillPrefix,
    isAutoApproveRecord,
    getCurrentThaiDateObj,
    resolveMonthInputValue,
    createApiClient,
    esc,
    sanitizeCsvCell,
    fmtNum,
    fmtInt,
    fmtSigned,
    formatDMY,
    formatShortDate,
    formatDateTimeDMY,
    formatMonthMMYYYY,
    formatThaiMonthLabel,
    formatThaiShortMonthLabel,
    formatThaiFullDate,
    formatThaiShortHeroDate,
    getThaiTimeGreetingHtml,
    shiftMonth,
    formatDisplayTextDates,
    getLastDayOfMonthIso,
    syncSelectPinHint,
    createToast
  };
})(window);
