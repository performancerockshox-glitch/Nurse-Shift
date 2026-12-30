/**
 * Single Source of Truth (SSOT) — Smart Nurse Roster Frontend UI, Icons, Formatters & Runtime Policy
 * เชื่อมต่อค่าคงที่และฟังก์ชันกลางแบบ Isomorphic จาก public/js/shared-policy.js (window.SmartNurseSharedPolicy)
 * ใช้ร่วมกันทุกหน้าจอ: app.js (Desktop), nurse-portal.js (/nurse), admin-portal.js (/admin) และโมดูลย่อยทั้งหมด
 */
(function initSmartNurseUI(global) {
  const sharedPol = global.SmartNurseSharedPolicy;
  if (!sharedPol) {
    throw new Error('[SSOT] ต้องโหลด /js/shared-policy.js ก่อน /js/ui-utils.js เสมอ');
  }

  const POLICY_DEFAULTS = sharedPol.POLICY_DEFAULTS;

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

  let runtimePolicy = sharedPol.buildInitialRuntimePolicy();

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
            ? pol.defaultFairTierPolicy.tiers.map(tier => ({ ...tier }))
            : runtimePolicy.defaultFairTierPolicy.tiers
        }
        : runtimePolicy.defaultFairTierPolicy,
      clinicalLadderCatalog: Array.isArray(pol.clinicalLadderCatalog) && pol.clinicalLadderCatalog.length > 0
        ? pol.clinicalLadderCatalog.map(item => ({ ...item }))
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
    sharedPol.applyRuntimeLabelOverrides(pol);
    return runtimePolicy;
  }

  function getRuntimePolicy() {
    return runtimePolicy;
  }

  function getDefaultFairTierPolicy() {
    const defaultTierPol = runtimePolicy?.defaultFairTierPolicy || POLICY_DEFAULTS.DEFAULT_FAIR_TIER_POLICY;
    return {
      ...defaultTierPol,
      tiers: Array.isArray(defaultTierPol.tiers) ? defaultTierPol.tiers.map(tier => ({ ...tier })) : []
    };
  }

  function resolveStaffMinHours(stat, fallbackStdHours = 0) {
    if (stat && stat.personal_min_hours !== undefined && stat.personal_min_hours !== null) {
      const numVal = Number(stat.personal_min_hours);
      if (Number.isFinite(numVal)) return numVal;
    }
    const fallbackHours = Number(stat?.standard_monthly_hours ?? fallbackStdHours ?? 0);
    return Number.isFinite(fallbackHours) ? fallbackHours : 0;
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

  function resolveShiftWindowBounds(code, shifts = []) {
    const upper = String(code || '').toUpperCase();
    const match = Array.isArray(shifts)
      ? shifts.find(shiftDef => shiftDef && String(shiftDef.shift_code || '').toUpperCase() === upper)
      : null;
    if (match && match.start_time && match.end_time) {
      return { start: String(match.start_time).slice(0, 5), end: String(match.end_time).slice(0, 5), shortLabel: match.short_label || upper };
    }
    if (upper === 'N') return { start: '19:00', end: '07:00', shortLabel: 'N' };
    return { start: '07:00', end: '19:00', shortLabel: upper || 'D' };
  }

  function formatShiftHoursRange(code, shifts = [], { separator = ' - ', suffix = '' } = {}) {
    const bounds = resolveShiftWindowBounds(code, shifts);
    return `${bounds.start}${separator}${bounds.end}${suffix}`;
  }

  function formatShiftTimeLabel(code, shifts = [], fallbackLabel = '') {
    const upper = String(code || '').toUpperCase();
    const match = Array.isArray(shifts)
      ? shifts.find(shiftDef => shiftDef && String(shiftDef.shift_code || '').toUpperCase() === upper)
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
    const strVal = val === null || val === undefined ? '' : String(val);
    if (!strVal) return '';
    const ch = strVal[0];
    if (ch === '=' || ch === '@' || ch === '\t' || ch === '\r') return `'${strVal}`;
    if ((ch === '+' || ch === '-') && !/^[+-]\d+(\.\d+)?$/.test(strVal.trim())) return `'${strVal}`;
    return strVal;
  }

  function fmtNum(val) {
    const numVal = Number(val || 0);
    return Number.isFinite(numVal) ? numVal.toLocaleString('en-US') : '0';
  }

  function fmtInt(val) {
    const numVal = Number(val || 0);
    return Number.isFinite(numVal) ? Math.round(numVal).toLocaleString('en-US') : '0';
  }

  function fmtSigned(val) {
    const numVal = Number(val || 0);
    return numVal > 0 ? `+${numVal}` : String(numVal);
  }

  function formatDMY(iso) {
    if (!iso || typeof iso !== 'string') return iso ? String(iso) : '-';
    const regexMatch = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!regexMatch) return iso;
    return `${regexMatch[3]}/${regexMatch[2]}/${Number(regexMatch[1]) + 543}`;
  }

  function formatShortDate(iso) {
    const regexMatch = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!regexMatch) return iso || '-';
    return `${regexMatch[3]}/${regexMatch[2]}`;
  }

  function formatDateTimeDMY(ts) {
    if (!ts) return '-';
    const strVal = String(ts).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(strVal)) return formatDMY(strVal);
    const dt = new Date(strVal);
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
    const regexMatch = strVal.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/);
    if (!regexMatch) return strVal;
    const dmy = `${regexMatch[3]}/${regexMatch[2]}/${Number(regexMatch[1]) + 543}`;
    return regexMatch[4] ? `${dmy} ${regexMatch[4]}` : dmy;
  }

  function formatMonthMMYYYY(ym) {
    if (!ym) return '-';
    const regexMatch = String(ym).match(/^(\d{4})-(\d{2})$/);
    if (!regexMatch) return String(ym);
    return `${regexMatch[2]}/${Number(regexMatch[1]) + 543}`;
  }

  function formatThaiMonthLabel(ym) {
    if (!ym || !String(ym).includes('-')) return ym || '-';
    const [yearNum, monthNum] = String(ym).split('-').map(Number);
    if (!yearNum || !monthNum) return String(ym);
    return `${THAI_MONTHS_FULL[monthNum - 1] || monthNum} ${yearNum + 543}`;
  }

  function formatThaiShortMonthLabel(ym) {
    if (!ym || !String(ym).includes('-')) return ym || '-';
    const [yearNum, monthNum] = String(ym).split('-').map(Number);
    if (!yearNum || !monthNum) return String(ym);
    return `${THAI_MONTHS_SHORT[(monthNum || 1) - 1] || monthNum} ${yearNum + 543}`;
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
    const currentHour = new Date().getHours();
    const sunSvg = daySvg(16, 'margin-left:5px; margin-right:0; vertical-align:-0.18em;', '#fde047');
    const moonSvg = nightSvg(16, 'margin-left:5px; margin-right:0; vertical-align:-0.18em;');
    if (currentHour >= 5 && currentHour < 12) return `สวัสดีตอนเช้า${sunSvg}`;
    if (currentHour >= 12 && currentHour < 17) return `สวัสดีตอนบ่าย${sunSvg}`;
    if (currentHour >= 17 && currentHour < 21) return `สวัสดีตอนเย็น${sunSvg}`;
    return `สวัสดีตอนดึก${moonSvg}`;
  }

  function shiftMonth(monthStr, delta) {
    const [yearNum, monthVal] = String(monthStr || '').split('-').map(Number);
    if (!yearNum || !monthVal) return String(monthStr || '');
    const dt = new Date(Date.UTC(yearNum, (monthVal - 1) + Number(delta || 0), 1));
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
      .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, yearPart, monthPart, dayPart) => `${dayPart}/${monthPart}/${Number(yearPart) + 543}`)
      .replace(/\b(20\d{2})-(\d{2})\b/g, (_, yearPart, monthPart) => `${monthPart}/${Number(yearPart) + 543}`);
  }

  function getLastDayOfMonthIso(ym) {
    const [yearNum, monthNum] = String(ym || '').split('-').map(Number);
    if (!yearNum || !monthNum) return '';
    const last = new Date(yearNum, monthNum, 0).getDate();
    return `${yearNum}-${String(monthNum).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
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
      : sharedPol.getClinicalLadderCatalogFallback
        ? sharedPol.getClinicalLadderCatalogFallback()
        : runtimePolicy.clinicalLadderCatalog;
  }

  function getClinicalLadderShortLabel(code) {
    const raw = String(code || '').trim().toUpperCase();
    if (!raw) return '-';
    const cat = getClinicalLadderCatalog();
    const hit = cat.find(item => String(item.code || '').toUpperCase() === raw);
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
    const hit = cat.find(item => String(item.code || '').toUpperCase() === raw);
    return hit ? (hit.label || hit.shortLabel || hit.code) : getClinicalLadderShortLabel(raw);
  }

  const UI_TIMINGS = Object.freeze({
    FOCUS_DELAY_MS: 40,
    SEARCH_FOCUS_DELAY_MS: 10,
    MENU_SCROLL_DELAY_MS: 80,
    BLOB_REVOKE_DELAY_MS: 1500,
    BLOB_REVOKE_DELAY_LONG_MS: 2500
  });

  function parseContentDispositionFilename(dispositionHeader, fallbackFilename = 'download.bin') {
    const disp = String(dispositionHeader || '');
    const utf8Match = disp.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match && utf8Match[1]) {
      try {
        return decodeURIComponent(utf8Match[1]);
      } catch (_decErr) {
        return utf8Match[1];
      }
    }
    const asciiMatch = disp.match(/filename="([^"]+)"/i);
    return asciiMatch && asciiMatch[1] ? asciiMatch[1] : fallbackFilename;
  }

  function readFileAsDataUrl(fileObj, { stripPrefix = false } = {}) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const resStr = String(reader.result || '');
        if (stripPrefix && resStr.includes(',')) {
          resolve(resStr.split(',').pop());
          return;
        }
        resolve(resStr);
      };
      reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ที่เลือกได้'));
      reader.readAsDataURL(fileObj);
    });
  }

  function triggerBlobDownloadWithRevoke(blob, filename, revokeDelayMs = UI_TIMINGS.BLOB_REVOKE_DELAY_MS) {
    const url = URL.createObjectURL(blob);
    const anchorEl = document.createElement('a');
    anchorEl.href = url;
    anchorEl.download = filename;
    document.body.appendChild(anchorEl);
    anchorEl.click();
    anchorEl.remove();
    setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
  }

  global.SmartNurseUI = Object.assign({}, sharedPol, {
    UI_TIMINGS,
    parseContentDispositionFilename,
    readFileAsDataUrl,
    triggerBlobDownloadWithRevoke,
    THAI_MONTHS_FULL,
    THAI_MONTHS_SHORT,
    THAI_DOW_FULL,
    THAI_DOW_SHORT,
    SWAP_STATUS_LABELS,
    REQUEST_TYPE_LABELS,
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
    formatShiftHoursRange,
    formatShiftTimeLabel,
    buildBookingRuleSummaryText,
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
  });
})(window);
