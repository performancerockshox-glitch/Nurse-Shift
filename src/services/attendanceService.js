/**
 * Zero-Dependency Biometric Time Attendance, Configurable Master Policy & Net Payroll Reconciliation Engine
 * - อ่านไฟล์เครื่องสแกนลายนิ้วมือ .xlsx (ZIP + XML ผ่าน Node.js zlib) และ .csv แบบไร้ไลบรารีภายนอก
 * - รองรับแปลงปี พ.ศ. ที่ฝังใน Excel Serial Date (เช่น 2569 -> 2026) อัตโนมัติ
 * - เชื่อมโยงด้วย SAP ID (+ ตัวช่วยแนะนำจับคู่ชื่อบุคลากรที่ยังไม่มี SAP ID)
 * - จับคู่เวลาสแกนตามหน้าต่างกะ (รองรับกะดึกข้ามเที่ยงคืน N, กะเฉพาะกิจ Ad-Hoc, สแกนซ้ำ, กดปุ่ม In/Out สลับฝั่ง, ควงกะต่อเนื่อง D→N, ไฟล์ครึ่งเดือน Cutoff)
 * - ดึงเกณฑ์จาก Master Policy (Adjust Master Data) มาคำนวณยอดมาสาย/ออกก่อน/ระงับลืมสแกน/โควตาลืมสแกนรายเดือน และยอดรายได้สุทธิรายบุคคลแบบ Real-Time
 */

const zlib = require('zlib');
const { MS_PER_DAY, SETTING_KEYS } = require('../config/rosterPolicy');
const {
  getMonthDays,
  addDaysIso,
  resolveUnitMonthStaffBundle,
  computeStaffMonthlyShiftPayBreakdown
} = require('./rosterValidator');
const { loadFairTierPolicy } = require('./fairTierPolicyService');
const { clampNum } = require('../utils/numberUtils');

const DEFAULT_ATTENDANCE_POLICY = {
  // หมวด 1: เวลาผ่อนผัน (Grace Period) & หน้าต่างจับคู่สแกน
  grace_late_minutes: 15,
  grace_early_out_minutes: 15,
  count_late_from: 'SHIFT_START', // 'SHIFT_START' | 'AFTER_GRACE'
  scan_in_before_mins: 180,
  scan_in_after_mins: 240,
  scan_out_before_mins: 240,
  scan_out_after_mins: 300,
  allow_wrong_button_fallback: true,
  detect_continuous_back_to_back: true,

  // หมวด 2: กติกาหักค่าตอบแทนเมื่อมาสาย / ออกก่อนเวลา
  late_deduction_mode: 'TIERED_STEP', // 'TIERED_STEP' | 'PRO_RATA_MINUTE' | 'FLAT_PER_MINUTE' | 'NONE'
  deduct_base_scope: 'SHIFT_AND_OT',  // 'SHIFT_AND_OT' | 'SHIFT_ALLOWANCE_ONLY'
  tier1_threshold_mins: 30,
  tier1_cut_meal: true,
  tier1_deduct_pct: 25,
  tier2_threshold_mins: 120,
  tier2_deduct_pct: 50,
  flat_baht_per_minute: 5,

  // หมวด 3: กติกาลืมสแกนเข้า/ออก ไม่พบสแกน และโควตารายเดือน
  hold_pay_on_missing_scan: true,
  missing_scan_unverified_deduct_pct: 100,
  no_scan_policy: 'HOLD_PENDING', // 'HOLD_PENDING' | 'AUTO_DEDUCT_100'
  max_waived_forgot_per_month: 3,
  over_quota_action: 'DEDUCT_OVER_QUOTA_PCT', // 'DEDUCT_OVER_QUOTA_PCT' | 'HARD_BLOCK_WAIVER' | 'WARN_ONLY'
  over_quota_deduct_pct: 50,
  require_verify_reason: true,
  cutoff_end_date_auto_cap: true
};

const ATTENDANCE_POLICY_PRESETS = {
  HOSPITAL_STRICT: {
    name: 'เกณฑ์มาตรฐาน รพ.รัฐ (ขั้นบันได + ระงับลืมสแกน)',
    description: `ผ่อนผัน ${DEFAULT_ATTENDANCE_POLICY.grace_late_minutes} นาที • สาย/ออกก่อนเกิน ${DEFAULT_ATTENDANCE_POLICY.tier1_threshold_mins} นาที ตัดค่าอาหาร+หัก ${DEFAULT_ATTENDANCE_POLICY.tier1_deduct_pct}% เกิน ${DEFAULT_ATTENDANCE_POLICY.tier2_threshold_mins} นาที หัก ${DEFAULT_ATTENDANCE_POLICY.tier2_deduct_pct}% • ลืมสแกนระงับรอหัวหน้ายืนยัน โควตา ${DEFAULT_ATTENDANCE_POLICY.max_waived_forgot_per_month} ครั้ง/เดือน เกินโควตาหัก ${DEFAULT_ATTENDANCE_POLICY.over_quota_deduct_pct}%`,
    policy: { ...DEFAULT_ATTENDANCE_POLICY }
  },
  PRO_RATA_FAIR: {
    name: 'เกณฑ์หักตามสัดส่วนนาทีจริง (Pro-Rata)',
    description: `ผ่อนผัน ${DEFAULT_ATTENDANCE_POLICY.grace_late_minutes} นาที • หักค่าเวรตามสัดส่วนนาทีที่ขาดจริงเทียบชั่วโมงกะ • ลืมสแกนระงับรอหัวหน้ายืนยัน โควตา ${DEFAULT_ATTENDANCE_POLICY.max_waived_forgot_per_month} ครั้ง/เดือน`,
    policy: {
      ...DEFAULT_ATTENDANCE_POLICY,
      late_deduction_mode: 'PRO_RATA_MINUTE',
      count_late_from: 'SHIFT_START',
      over_quota_action: 'DEDUCT_OVER_QUOTA_PCT',
      over_quota_deduct_pct: 50
    }
  },
  TRACK_ONLY: {
    name: 'โหมดติดตามสถิติ (หัวหน้าพิจารณาหักรายกะ)',
    description: `ผ่อนผัน ${DEFAULT_ATTENDANCE_POLICY.grace_late_minutes} นาที • ไม่หักสายอัตโนมัติ (โชว์ยอดนาทีสายให้หัวหน้าตัดสินใจ) • ลืมสแกนระงับรอหัวหน้ายืนยัน โควตา ${DEFAULT_ATTENDANCE_POLICY.max_waived_forgot_per_month} ครั้ง/เดือน (แจ้งเตือนเมื่อเกิน)`,
    policy: {
      ...DEFAULT_ATTENDANCE_POLICY,
      late_deduction_mode: 'NONE',
      over_quota_action: 'WARN_ONLY'
    }
  }
};

function normalizeAttendancePolicy(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const countFrom = String(src.count_late_from || DEFAULT_ATTENDANCE_POLICY.count_late_from).toUpperCase();
  const mode = String(src.late_deduction_mode || DEFAULT_ATTENDANCE_POLICY.late_deduction_mode).toUpperCase();
  const baseScope = String(src.deduct_base_scope || DEFAULT_ATTENDANCE_POLICY.deduct_base_scope).toUpperCase();
  const noScanPol = String(src.no_scan_policy || DEFAULT_ATTENDANCE_POLICY.no_scan_policy).toUpperCase();
  const overQuotaAct = String(src.over_quota_action || DEFAULT_ATTENDANCE_POLICY.over_quota_action).toUpperCase();

  const tier1Mins = Math.round(clampNum(src.tier1_threshold_mins, 1, 360, DEFAULT_ATTENDANCE_POLICY.tier1_threshold_mins));
  const tier2Mins = Math.round(clampNum(src.tier2_threshold_mins, tier1Mins, 720, Math.max(tier1Mins, DEFAULT_ATTENDANCE_POLICY.tier2_threshold_mins)));

  return {
    grace_late_minutes: Math.round(clampNum(src.grace_late_minutes, 0, 120, DEFAULT_ATTENDANCE_POLICY.grace_late_minutes)),
    grace_early_out_minutes: Math.round(clampNum(src.grace_early_out_minutes, 0, 120, DEFAULT_ATTENDANCE_POLICY.grace_early_out_minutes)),
    count_late_from: countFrom === 'AFTER_GRACE' ? 'AFTER_GRACE' : 'SHIFT_START',
    scan_in_before_mins: Math.round(clampNum(src.scan_in_before_mins, 30, 360, DEFAULT_ATTENDANCE_POLICY.scan_in_before_mins)),
    scan_in_after_mins: Math.round(clampNum(src.scan_in_after_mins, 30, 480, DEFAULT_ATTENDANCE_POLICY.scan_in_after_mins)),
    scan_out_before_mins: Math.round(clampNum(src.scan_out_before_mins, 30, 480, DEFAULT_ATTENDANCE_POLICY.scan_out_before_mins)),
    scan_out_after_mins: Math.round(clampNum(src.scan_out_after_mins, 30, 480, DEFAULT_ATTENDANCE_POLICY.scan_out_after_mins)),
    allow_wrong_button_fallback: src.allow_wrong_button_fallback !== undefined ? Boolean(src.allow_wrong_button_fallback) : DEFAULT_ATTENDANCE_POLICY.allow_wrong_button_fallback,
    detect_continuous_back_to_back: src.detect_continuous_back_to_back !== undefined ? Boolean(src.detect_continuous_back_to_back) : DEFAULT_ATTENDANCE_POLICY.detect_continuous_back_to_back,

    late_deduction_mode: ['TIERED_STEP', 'PRO_RATA_MINUTE', 'FLAT_PER_MINUTE', 'NONE'].includes(mode)
      ? mode
      : DEFAULT_ATTENDANCE_POLICY.late_deduction_mode,
    deduct_base_scope: baseScope === 'SHIFT_ALLOWANCE_ONLY' ? 'SHIFT_ALLOWANCE_ONLY' : 'SHIFT_AND_OT',
    tier1_threshold_mins: tier1Mins,
    tier1_cut_meal: src.tier1_cut_meal !== undefined ? Boolean(src.tier1_cut_meal) : DEFAULT_ATTENDANCE_POLICY.tier1_cut_meal,
    tier1_deduct_pct: clampNum(src.tier1_deduct_pct, 0, 100, DEFAULT_ATTENDANCE_POLICY.tier1_deduct_pct),
    tier2_threshold_mins: tier2Mins,
    tier2_deduct_pct: clampNum(src.tier2_deduct_pct, 0, 100, DEFAULT_ATTENDANCE_POLICY.tier2_deduct_pct),
    flat_baht_per_minute: clampNum(src.flat_baht_per_minute, 0, 500, DEFAULT_ATTENDANCE_POLICY.flat_baht_per_minute),

    hold_pay_on_missing_scan: src.hold_pay_on_missing_scan !== undefined ? Boolean(src.hold_pay_on_missing_scan) : DEFAULT_ATTENDANCE_POLICY.hold_pay_on_missing_scan,
    missing_scan_unverified_deduct_pct: clampNum(src.missing_scan_unverified_deduct_pct, 0, 100, DEFAULT_ATTENDANCE_POLICY.missing_scan_unverified_deduct_pct),
    no_scan_policy: noScanPol === 'AUTO_DEDUCT_100' ? 'AUTO_DEDUCT_100' : 'HOLD_PENDING',
    max_waived_forgot_per_month: Math.round(clampNum(src.max_waived_forgot_per_month, 0, 31, DEFAULT_ATTENDANCE_POLICY.max_waived_forgot_per_month)),
    over_quota_action: ['DEDUCT_OVER_QUOTA_PCT', 'HARD_BLOCK_WAIVER', 'WARN_ONLY'].includes(overQuotaAct)
      ? overQuotaAct
      : DEFAULT_ATTENDANCE_POLICY.over_quota_action,
    over_quota_deduct_pct: clampNum(src.over_quota_deduct_pct, 0, 100, DEFAULT_ATTENDANCE_POLICY.over_quota_deduct_pct),
    require_verify_reason: src.require_verify_reason !== undefined ? Boolean(src.require_verify_reason) : DEFAULT_ATTENDANCE_POLICY.require_verify_reason,
    cutoff_end_date_auto_cap: src.cutoff_end_date_auto_cap !== undefined ? Boolean(src.cutoff_end_date_auto_cap) : DEFAULT_ATTENDANCE_POLICY.cutoff_end_date_auto_cap
  };
}

function loadAttendancePolicy(storage) {
  if (!storage || typeof storage.getSetting !== 'function') {
    return normalizeAttendancePolicy({});
  }
  const rawStr = storage.getSetting(SETTING_KEYS.ATTENDANCE_MASTER_POLICY, '');
  if (!rawStr) return normalizeAttendancePolicy({});
  try {
    return normalizeAttendancePolicy(JSON.parse(rawStr));
  } catch (err) {
    return normalizeAttendancePolicy({});
  }
}

function saveAttendancePolicy(storage, payload) {
  const normalized = normalizeAttendancePolicy(payload);
  if (storage && typeof storage.setSetting === 'function') {
    storage.setSetting(SETTING_KEYS.ATTENDANCE_MASTER_POLICY, JSON.stringify(normalized));
  }
  return normalized;
}

// ==================== ZERO-DEPENDENCY XLSX / CSV BIOMETRIC PARSER ====================

function decodeXmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

const MAX_ZIP_ENTRIES = 200;
const MAX_ZIP_ENTRY_BYTES = 25 * 1024 * 1024; // 25 MB ต่อไฟล์ XML
const MAX_ZIP_TOTAL_BYTES = 50 * 1024 * 1024; // 50 MB รวมทั้งไฟล์ .xlsx (ป้องกัน ZIP Bomb DoS)

function readZipEntries(buf) {
  const entries = {};
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('ไฟล์ .xlsx ไม่ถูกต้องหรือมีขนาดเล็กเกินไป');
  }
  let eocd = buf.length - 22;
  const minEocd = Math.max(0, buf.length - 65558);
  while (eocd >= minEocd && buf.readUInt32LE(eocd) !== 0x06054b50) {
    eocd--;
  }
  if (eocd < minEocd || buf.readUInt32LE(eocd) !== 0x06054b50) {
    throw new Error('ไฟล์ .xlsx ไม่ถูกต้อง (ไม่พบโครงสร้าง ZIP Central Directory)');
  }
  const cdCount = buf.readUInt16LE(eocd + 10);
  if (cdCount > MAX_ZIP_ENTRIES) {
    throw new Error(`ไฟล์ .xlsx มีจำนวนไฟล์ย่อยมากเกินกำหนด (เกิน ${MAX_ZIP_ENTRIES} รายการ)`);
  }
  let cdPos = buf.readUInt32LE(eocd + 16);
  let totalUncompressedBytes = 0;

  for (let i = 0; i < cdCount; i++) {
    if (cdPos < 0 || cdPos + 46 > buf.length || buf.readUInt32LE(cdPos) !== 0x02014b50) break;
    const compMethod = buf.readUInt16LE(cdPos + 10);
    const compSize = buf.readUInt32LE(cdPos + 20);
    const uncompSize = buf.readUInt32LE(cdPos + 24);
    const nameLen = buf.readUInt16LE(cdPos + 28);
    const extraLen = buf.readUInt16LE(cdPos + 30);
    const commentLen = buf.readUInt16LE(cdPos + 32);
    const lfhOffset = buf.readUInt32LE(cdPos + 42);
    if (cdPos + 46 + nameLen > buf.length) {
      throw new Error('โครงสร้างชื่อไฟล์ภายใน .xlsx เสียหาย');
    }
    const name = buf.slice(cdPos + 46, cdPos + 46 + nameLen).toString('utf8');
    cdPos += 46 + nameLen + extraLen + commentLen;

    // ป้องกัน Path Traversal ในชื่อ Entry ภายใน ZIP
    if (!name || name.startsWith('/') || name.includes('..') || name.includes('\\')) {
      continue;
    }
    if (uncompSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error('ขนาดไฟล์ภายใน .xlsx ใหญ่เกินขีดจำกัดความปลอดภัย (ZIP Bomb Guard)');
    }
    if (lfhOffset + 30 > buf.length || buf.readUInt32LE(lfhOffset) !== 0x04034b50) {
      throw new Error('โครงสร้าง Local File Header ภายใน .xlsx ไม่ถูกต้อง');
    }
    const lfhNameLen = buf.readUInt16LE(lfhOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(lfhOffset + 28);
    const dataStart = lfhOffset + 30 + lfhNameLen + lfhExtraLen;
    if (dataStart < 0 || dataStart + compSize > buf.length) {
      throw new Error('ข้อมูลภายในไฟล์ .xlsx เสียหายหรือถูกตัดตอน');
    }
    const raw = buf.slice(dataStart, dataStart + compSize);
    let outBuf = null;
    if (compMethod === 8) {
      try {
        outBuf = zlib.inflateRawSync(raw, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
      } catch (inflateErr) {
        if (inflateErr && inflateErr.code === 'ERR_BUFFER_TOO_LARGE') {
          throw new Error('ขนาดข้อมูลหลังแตกไฟล์ .xlsx เกินขีดจำกัดความปลอดภัย (ZIP Bomb Guard)');
        }
        throw new Error('ไม่สามารถแตกข้อมูลไฟล์ .xlsx ได้ (ไฟล์อาจเสียหาย)');
      }
    } else if (compMethod === 0) {
      if (raw.length > MAX_ZIP_ENTRY_BYTES) {
        throw new Error('ขนาดไฟล์ภายใน .xlsx ใหญ่เกินขีดจำกัดความปลอดภัย');
      }
      outBuf = raw;
    }
    if (outBuf) {
      totalUncompressedBytes += outBuf.length;
      if (totalUncompressedBytes > MAX_ZIP_TOTAL_BYTES) {
        throw new Error('ขนาดข้อมูลรวมหลังแตกไฟล์ .xlsx เกินขีดจำกัดความปลอดภัย (50 MB)');
      }
      entries[name] = outBuf;
    }
  }
  return entries;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function parseExcelSerialToThaiDateTime(serialVal) {
  const num = Number(serialVal);
  if (!Number.isFinite(num) || num < 20000 || num > 400000) return null;
  const days = Math.floor(num);
  const frac = num - days;
  const utcMs = Date.UTC(1899, 11, 30) + days * MS_PER_DAY + Math.round(frac * MS_PER_DAY);
  const dt = new Date(utcMs);
  if (Number.isNaN(dt.getTime())) return null;
  let yearNum = dt.getUTCFullYear();
  if (yearNum >= 2400) yearNum -= 543; // แปลงปี พ.ศ. ที่ฝังใน Serial Date ของเครื่องสแกนไทยเป็น ค.ศ.
  if (yearNum < 2000 || yearNum > 2100) return null;
  const monthPad = pad2(dt.getUTCMonth() + 1);
  const dayPad = pad2(dt.getUTCDate());
  const hoursPad = pad2(dt.getUTCHours());
  const minuteVal = pad2(dt.getUTCMinutes());
  const secondsPad = pad2(dt.getUTCSeconds());
  return {
    punch_date: `${yearNum}-${monthPad}-${dayPad}`,
    punch_at: `${yearNum}-${monthPad}-${dayPad} ${hoursPad}:${minuteVal}:${secondsPad}`
  };
}

function parseDateTimeValue(rawVal) {
  if (rawVal === null || rawVal === undefined) return null;
  const str = String(rawVal).trim();
  if (!str) return null;

  // 1. Numeric Excel Serial Date (เช่น 244684.29497685184 หรือ 46357.295)
  if (/^\d+(\.\d+)?$/.test(str)) {
    return parseExcelSerialToThaiDateTime(Number(str));
  }

  // 2. ISO / YYYY-MM-DD HH:mm(:ss)
  const isoM = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (isoM) {
    let yearNum = Number(isoM[1]);
    if (yearNum >= 2400) yearNum -= 543;
    const monthPart = Number(isoM[2]);
    const dayPart = Number(isoM[3]);
    const hoursPad = Number(isoM[4] || 0);
    const minuteVal = Number(isoM[5] || 0);
    const secondsPad = Number(isoM[6] || 0);
    if (yearNum >= 2000 && yearNum <= 2100 && monthPart >= 1 && monthPart <= 12 && dayPart >= 1 && dayPart <= 31) {
      return {
        punch_date: `${yearNum}-${pad2(monthPart)}-${pad2(dayPart)}`,
        punch_at: `${yearNum}-${pad2(monthPart)}-${pad2(dayPart)} ${pad2(hoursPad)}:${pad2(minuteVal)}:${pad2(secondsPad)}`
      };
    }
  }

  // 3. DD/MM/YYYY HH:mm(:ss) หรือ MM/DD/YYYY HH:mm(:ss) (ไทยมักใช้ DD/MM/YYYY พ.ศ.)
  const dmyM = str.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (dmyM) {
    let a = Number(dmyM[1]);
    let b = Number(dmyM[2]);
    let yearNum = Number(dmyM[3]);
    if (yearNum >= 2400) yearNum -= 543;
    let dayPad = a;
    let monthPart = b;
    // ถ้าตัวหลัง > 12 แสดงว่าเป็น MM/DD/YYYY
    if (b > 12 && a <= 12) {
      monthPart = a;
      dayPad = b;
    }
    const hoursPad = Number(dmyM[4] || 0);
    const minuteVal = Number(dmyM[5] || 0);
    const secondsPad = Number(dmyM[6] || 0);
    if (yearNum >= 2000 && yearNum <= 2100 && monthPart >= 1 && monthPart <= 12 && dayPad >= 1 && dayPad <= 31) {
      return {
        punch_date: `${yearNum}-${pad2(monthPart)}-${pad2(dayPad)}`,
        punch_at: `${yearNum}-${pad2(monthPart)}-${pad2(dayPad)} ${pad2(hoursPad)}:${pad2(minuteVal)}:${pad2(secondsPad)}`
      };
    }
  }

  return null;
}

function normalizeSapId(rawVal) {
  if (rawVal === null || rawVal === undefined) return '';
  let strVal = String(rawVal).trim();
  if (/^\d+\.0+$/.test(strVal)) strVal = strVal.replace(/\.0+$/, '');
  return strVal.replace(/\s+/g, '');
}

function normalizeDirection(rawVal) {
  const strVal = String(rawVal || '').trim().toUpperCase();
  if (!strVal) return 'IN';
  if (strVal === 'OUT' || strVal.includes('OUT') || strVal.includes('ออก') || strVal === 'O' || strVal === '1' || strVal === 'C/OUT') {
    return 'OUT';
  }
  return 'IN';
}

function detectColumnIndices(headerRow) {
  const map = { dmy: -1, status: -1, sap: -1, name: -1, dep: -1 };
  for (let i = 0; i < headerRow.length; i++) {
    const hourNum = String(headerRow[i] || '').trim().toUpperCase();
    if (!hourNum) continue;
    if (map.dmy < 0 && (hourNum === 'DMY' || hourNum.includes('DATE') || hourNum.includes('TIME') || hourNum.includes('วันที่') || hourNum.includes('เวลา'))) {
      map.dmy = i;
    } else if (map.status < 0 && (hourNum === 'STATUS' || hourNum.includes('IN/OUT') || hourNum.includes('TYPE') || hourNum.includes('สถานะ') || hourNum === 'DIRECTION')) {
      map.status = i;
    } else if (map.sap < 0 && (hourNum.includes('SAP') || hourNum.includes('EMP') || hourNum.includes('ID') || hourNum.includes('รหัส'))) {
      map.sap = i;
    } else if (map.name < 0 && (hourNum.includes('NAME') || hourNum.includes('ชื่อ'))) {
      map.name = i;
    } else if (map.dep < 0 && (hourNum === 'DEP' || hourNum.includes('DEPT') || hourNum.includes('UNIT') || hourNum.includes('WARD') || hourNum.includes('แผนก') || hourNum.includes('หน่วยงาน'))) {
      map.dep = i;
    }
  }
  // Fallback ตำแหน่งมาตรฐานไฟล์สแกนนิ้วโรงพยาบาล [DMY, STATUS, SAP ID, NAME, DEP]
  if (map.dmy < 0) map.dmy = 0;
  if (map.status < 0) map.status = 1;
  if (map.sap < 0) map.sap = 2;
  if (map.name < 0) map.name = 3;
  if (map.dep < 0) map.dep = 4;
  return map;
}

function parseXlsxRows(buf) {
  const entries = readZipEntries(buf);
  const ssBuf = entries['xl/sharedStrings.xml'];
  const sharedStrings = [];
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    for (const m of ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      const parts = [];
      for (const tm of m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)) {
        parts.push(decodeXmlEntities(tm[1]));
      }
      sharedStrings.push(parts.join(''));
    }
  }

  let sheetBuf = entries['xl/worksheets/sheet1.xml'];
  if (!sheetBuf) {
    const sheetKey = Object.keys(entries).find(k => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
    if (sheetKey) sheetBuf = entries[sheetKey];
  }
  if (!sheetBuf) {
    throw new Error('ไม่พบชีตข้อมูล (xl/worksheets/sheet1.xml) ในไฟล์ .xlsx');
  }

  const shXml = sheetBuf.toString('utf8');
  const rows = [];
  for (const rm of shXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const rowVals = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cm[1];
      const inner = cm[2];
      const refM = attrs.match(/\br="([A-Z]+)\d+"/);
      const colIdx = refM ? colLettersToIndex(refM[1]) : rowVals.length;
      const typeM = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeM ? typeM[1] : '';

      let val = '';
      if (cellType === 'inlineStr') {
        const tParts = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => decodeXmlEntities(x[1]));
        val = tParts.join('');
      } else {
        const vM = inner.match(/<v>([\s\S]*?)<\/v>/);
        if (vM) {
          val = cellType === 's' ? (sharedStrings[Number(vM[1])] ?? '') : decodeXmlEntities(vM[1]);
        }
      }
      rowVals[colIdx] = val;
    }
    if (rowVals.some(v => v !== undefined && String(v).trim() !== '')) {
      rows.push(rowVals);
    }
  }
  return rows;
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if ((ch === ',' || ch === '\t') && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseBiometricBuffer(buf, filename = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    throw new Error('ไม่พบเนื้อหาไฟล์สแกนนิ้ว หรือไฟล์ว่างเปล่า');
  }
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05);
  let rows = [];
  if (isZip || /\.xlsx$/i.test(filename)) {
    rows = parseXlsxRows(buf);
  } else {
    const text = buf.toString('utf8').replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
    rows = lines.map(parseCsvLine);
  }

  if (rows.length === 0) {
    throw new Error('ไม่พบแถวข้อมูลในไฟล์ที่อัปโหลด');
  }

  // ตรวจสอบว่าแถวแรกเป็น Header หรือไม่
  const firstRow = rows[0];
  const firstIsDate = Boolean(parseDateTimeValue(firstRow[0]));
  const colMap = firstIsDate
    ? { dmy: 0, status: 1, sap: 2, name: 3, dep: 4 }
    : detectColumnIndices(firstRow);
  const startIdx = firstIsDate ? 0 : 1;

  const punches = [];
  let skippedInvalidRows = 0;
  for (let i = startIdx; i < rows.length; i++) {
    const rowItem = rows[i];
    const dt = parseDateTimeValue(rowItem[colMap.dmy]);
    const sapId = normalizeSapId(rowItem[colMap.sap]);
    if (!dt || !sapId) {
      skippedInvalidRows++;
      continue;
    }
    punches.push({
      sap_id: sapId,
      punch_at: dt.punch_at,
      punch_date: dt.punch_date,
      direction: normalizeDirection(rowItem[colMap.status]),
      raw_name: String(rowItem[colMap.name] || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim(),
      raw_dep: String(rowItem[colMap.dep] || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
    });
  }

  if (punches.length === 0) {
    throw new Error('ไม่พบรายการสแกนนิ้วที่มีวันที่และรหัส SAP ID ถูกต้องในไฟล์');
  }

  return {
    punches,
    totalRowsParsed: rows.length - startIdx,
    skippedInvalidRows,
    detectedColumns: colMap,
    format: isZip ? 'XLSX' : 'CSV'
  };
}

// ==================== PER-SHIFT SCHEDULED COMPENSATION (MATCHES rosterValidator.js 100%) ====================

function computeShiftScheduledPay({ staff, cell, def, compPolicy, mealGroupMap, holidayMap }) {
  let shiftHours = Number(def.hours_count || 12);
  const hmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (hmRe.test(String(cell.custom_start_time || '')) && hmRe.test(String(cell.custom_end_time || ''))) {
    const [startHourNum, startMinNum] = String(cell.custom_start_time).split(':').map(Number);
    const [endHourNum, endMinNum] = String(cell.custom_end_time).split(':').map(Number);
    let mins = (endHourNum * 60 + endMinNum) - (startHourNum * 60 + startMinNum);
    if (mins <= 0) mins += 24 * 60;
    shiftHours = Math.round((mins / 60) * 100) / 100;
  }

  const regRate = Number(staff.staff_type === 'RN' ? (def.rn_allowance_rate || 0) : (def.pn_allowance_rate || 0));
  const otRate = Number(staff.staff_type === 'RN' ? (def.rn_ot_rate || 0) : (def.pn_ot_rate || 0));
  const icRate = staff.staff_type === 'RN'
    ? Math.max(0, Number(compPolicy?.rn_in_charge_rate ?? 0) || 0)
    : Math.max(0, Number(compPolicy?.pn_in_charge_rate ?? 0) || 0);
  const otStack = Boolean(compPolicy?.ot_stack_shift_allowance);
  const holidayPayMode = String(compPolicy?.holiday_pay_mode || 'AUTO_HOLIDAY_OT').toUpperCase() === 'EXPLICIT_OT_ONLY'
    ? 'EXPLICIT_OT_ONLY'
    : 'AUTO_HOLIDAY_OT';

  const inChargePay = cell.duty_role === 'IN_CHARGE' ? icRate : 0;

  const staffMealGroup = (staff.meal_group_id && mealGroupMap && mealGroupMap[staff.meal_group_id] && mealGroupMap[staff.meal_group_id].is_active !== false)
    ? mealGroupMap[staff.meal_group_id]
    : null;
  const isNightShift = cell.shift_code === 'N' || cell.shift_code === 'ด' || Boolean(def.is_overnight) || /^0[0-5]:/.test(String(def.start_time || ''));
  const isHeadUnitExempt = !staffMealGroup && String(staff.clinical_ladder || '').toUpperCase() === 'HEAD';
  const mealPay = staffMealGroup
    ? Number(isNightShift ? (staffMealGroup.night_rate || 0) : (staffMealGroup.day_rate || 0))
    : (isHeadUnitExempt ? 0 : Number(staff.staff_type === 'RN' ? (def.rn_meal_rate || 0) : (def.pn_meal_rate || 0)));

  const isHoliday = Boolean(holidayMap && holidayMap[cell.work_date]);
  let regularPay = 0;
  let otPay = 0;
  let holidayPay = 0;

  if (cell.is_overtime) {
    otPay = otRate + (otStack ? regRate : 0);
  } else if (isHoliday) {
    if (holidayPayMode === 'EXPLICIT_OT_ONLY') {
      regularPay = regRate;
    } else {
      holidayPay = otRate + (otStack ? regRate : 0);
    }
  } else {
    regularPay = regRate;
  }

  const shiftAndOtTotal = regularPay + otPay + holidayPay + inChargePay;
  const totalPay = shiftAndOtTotal + mealPay;
  return {
    shift_hours: shiftHours,
    shift_minutes: Math.max(60, Math.round(shiftHours * 60)),
    regular_pay: regularPay,
    ot_pay: otPay,
    holiday_pay: holidayPay,
    in_charge_pay: inChargePay,
    meal_pay: mealPay,
    shift_allowance_only: regularPay,
    shift_and_ot_total: shiftAndOtTotal,
    total_pay: totalPay
  };
}

// ==================== TIME HELPERS ====================

function thaiDateTimeToMs(dateTimeStr) {
  if (!dateTimeStr) return NaN;
  const strVal = String(dateTimeStr).trim();
  const iso = strVal.includes('T') ? strVal : strVal.replace(' ', 'T');
  const withTz = /([+-]\d{2}:\d{2}|Z)$/i.test(iso) ? iso : `${iso}+07:00`;
  return new Date(withTz).getTime();
}

function getShiftWindowMs(workDate, cell, def) {
  const hmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  const startHm = hmRe.test(String(cell.custom_start_time || ''))
    ? String(cell.custom_start_time)
    : (hmRe.test(String(def.start_time || '')) ? String(def.start_time) : (cell.shift_code === 'N' ? '19:00' : '07:00'));
  const endHm = hmRe.test(String(cell.custom_end_time || ''))
    ? String(cell.custom_end_time)
    : (hmRe.test(String(def.end_time || '')) ? String(def.end_time) : (cell.shift_code === 'N' ? '07:00' : '19:00'));

  const [startHourNum, startMinNum] = startHm.split(':').map(Number);
  const [endHourNum, endMinNum] = endHm.split(':').map(Number);
  const startMs = thaiDateTimeToMs(`${workDate} ${startHm}:00`);
  const crossesMidnight = Boolean(def.is_overnight) || (endHourNum * 60 + endMinNum) <= (startHourNum * 60 + startMinNum);
  const endDate = crossesMidnight ? addDaysIso(workDate, 1) : workDate;
  const endMs = thaiDateTimeToMs(`${endDate} ${endHm}:00`);

  return {
    startHm,
    endHm,
    startMs,
    endMs,
    crossesMidnight
  };
}

function normalizeThaiNameForFuzzy(str) {
  return String(str || '')
    .replace(/\u00a0/g, ' ')
    .replace(/^(นางสาว|นาง|นาย|น\.ส\.|พว\.|ผช\.|พย\.|ว่าที่\s*ร\.ต\.)\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// ==================== LATE / EARLY DEDUCTION CALCULATOR ====================

function computeLateEarlyDeduction({ policy, payInfo, billableLateMins, billableEarlyMins }) {
  const totalMissingMins = Math.max(0, billableLateMins) + Math.max(0, billableEarlyMins);
  if (totalMissingMins <= 0 || policy.late_deduction_mode === 'NONE') {
    return { amount: 0, cutMeal: false, formulaTh: 'ไม่หักค่าตอบแทนอัตโนมัติ' };
  }

  const basePay = policy.deduct_base_scope === 'SHIFT_ALLOWANCE_ONLY'
    ? (payInfo.shift_allowance_only > 0 ? payInfo.shift_allowance_only : payInfo.shift_and_ot_total)
    : payInfo.shift_and_ot_total;

  if (policy.late_deduction_mode === 'PRO_RATA_MINUTE') {
    const ratio = Math.min(1, totalMissingMins / Math.max(60, payInfo.shift_minutes));
    const amt = Math.min(payInfo.total_pay, Math.round(basePay * ratio));
    return {
      amount: amt,
      cutMeal: false,
      formulaTh: `สัดส่วนนาที (${totalMissingMins}/${payInfo.shift_minutes} นาที × ${basePay.toLocaleString('en-US')} บาท)`
    };
  }

  if (policy.late_deduction_mode === 'FLAT_PER_MINUTE') {
    const amt = Math.min(payInfo.total_pay, Math.round(totalMissingMins * policy.flat_baht_per_minute));
    return {
      amount: amt,
      cutMeal: false,
      formulaTh: `เหมา ${policy.flat_baht_per_minute} บาท/นาที × ${totalMissingMins} นาที`
    };
  }

  // TIERED_STEP
  if (totalMissingMins >= policy.tier2_threshold_mins) {
    const pctAmt = Math.round(basePay * (policy.tier2_deduct_pct / 100));
    const mealCut = policy.tier1_cut_meal ? payInfo.meal_pay : 0;
    const amt = Math.min(payInfo.total_pay, pctAmt + mealCut);
    return {
      amount: amt,
      cutMeal: mealCut > 0,
      formulaTh: `ขั้นที่ 2 (≥${policy.tier2_threshold_mins} นาที): หัก ${policy.tier2_deduct_pct}%${mealCut > 0 ? ` + ตัดค่าอาหาร ${mealCut} บาท` : ''}`
    };
  }

  if (totalMissingMins >= policy.tier1_threshold_mins) {
    const pctAmt = Math.round(basePay * (policy.tier1_deduct_pct / 100));
    const mealCut = policy.tier1_cut_meal ? payInfo.meal_pay : 0;
    const amt = Math.min(payInfo.total_pay, pctAmt + mealCut);
    return {
      amount: amt,
      cutMeal: mealCut > 0,
      formulaTh: `ขั้นที่ 1 (≥${policy.tier1_threshold_mins} นาที): หัก ${policy.tier1_deduct_pct}%${mealCut > 0 ? ` + ตัดค่าอาหาร ${mealCut} บาท` : ''}`
    };
  }

  return {
    amount: 0,
    cutMeal: false,
    formulaTh: `สาย/ออกก่อน ${totalMissingMins} นาที (ต่ำกว่าเกณฑ์หักขั้นที่ 1: ${policy.tier1_threshold_mins} นาที)`
  };
}

// ==================== CORE RECONCILIATION ENGINE ====================

function reconcileUnitAttendance({
  storage,
  unitId,
  monthStr,
  startDate = null,
  endDate = null,
  policyOverride = null
}) {
  const unit = storage.getUnitById(unitId);
  if (!unit) {
    throw new Error(`ไม่พบหอผู้ป่วย/แผนก ${unitId}`);
  }

  const basePolicy = loadAttendancePolicy(storage);
  const policy = policyOverride ? normalizeAttendancePolicy({ ...basePolicy, ...policyOverride }) : basePolicy;

  const { days } = getMonthDays(monthStr);
  const monthStart = days[0];
  const monthEnd = days[days.length - 1];
  const effStart = (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate) && startDate >= monthStart && startDate <= monthEnd)
    ? startDate
    : monthStart;
  const effEndRequested = (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && endDate >= effStart && endDate <= monthEnd)
    ? endDate
    : monthEnd;

  // โหลด Master Data ประกอบการคำนวณ
  const shifts = storage.getShifts({ includeInactive: true });
  const shiftMap = {};
  for (const s of shifts) shiftMap[s.shift_code] = s;

  const compPolicy = storage.getCompensationPolicy ? storage.getCompensationPolicy() : {};
  const fairTierPolicy = loadFairTierPolicy(storage);
  const mealGroups = storage.getMealGroups ? storage.getMealGroups({ includeInactive: true }) : [];
  const mealGroupMap = {};
  for (const mg of mealGroups) mealGroupMap[mg.group_id] = mg;

  const holidays = storage.getHolidays ? storage.getHolidays({ startDate: monthStart, endDate: monthEnd }) : [];
  const holidayMap = {};
  for (const h of holidays) {
    if (h && h.holiday_date && h.is_active !== false) holidayMap[h.holiday_date] = h;
  }

  // โหลดตารางเวรของแผนกในเดือนนี้ก่อน เพื่อรวมบุคลากรที่มาขึ้นเวรข้ามวอร์ด (SSOT)
  const allUnitsRosterRange = storage.getRosterRange({ startDate: addDaysIso(monthStart, -1), endDate: monthEnd });
  const rosterEntries = allUnitsRosterRange.filter(r => r.unit_id === unitId && r.work_date >= monthStart && r.work_date <= monthEnd);
  const crossUnitWorkDatesByStaff = new Map();
  for (const r of allUnitsRosterRange) {
    if (r.unit_id === unitId) continue;
    if (shiftMap[r.shift_code]?.shift_category !== 'WORK') continue;
    if (!crossUnitWorkDatesByStaff.has(r.staff_id)) crossUnitWorkDatesByStaff.set(r.staff_id, new Set());
    crossUnitWorkDatesByStaff.get(r.staff_id).add(r.work_date);
  }
  const rosterByStaffDate = new Map();
  for (const r of rosterEntries) {
    const key = `${r.staff_id}|${r.work_date}`;
    if (!rosterByStaffDate.has(key)) rosterByStaffDate.set(key, []);
    rosterByStaffDate.get(key).push(r);
  }

  // โหลดบุคลากรของแผนก + บุคลากรที่มาขึ้นเวรข้ามวอร์ดในเดือนนี้ + รหัส SAP ID
  const { effectiveActiveStaff: staffList, assignedStaffMap } = resolveUnitMonthStaffBundle({
    storage,
    unitId,
    days,
    rosterEntries
  });
  const staffBySap = new Map();
  const staffSapKeys = new Map();
  const allAuthUsers = storage.listUsersAuth ? storage.listUsersAuth({ includeInactive: true }) : [];
  const authByStaffId = {};
  for (const au of allAuthUsers) {
    if (au.staff_id) authByStaffId[au.staff_id] = au;
  }

  for (const st of staffList) {
    const keys = [];
    const s1 = normalizeSapId(st.sap_id);
    const s2 = normalizeSapId(st.employee_code);
    const s3 = normalizeSapId(authByStaffId[st.staff_id]?.sap_id);
    if (s1) keys.push(s1);
    if (s2 && !keys.includes(s2)) keys.push(s2);
    if (s3 && !keys.includes(s3)) keys.push(s3);
    staffSapKeys.set(st.staff_id, keys);
    for (const k of keys) {
      staffBySap.set(k, st);
    }
  }

  // โหลดข้อมูลสแกนนิ้วช่วง [monthStart - 1 .. monthEnd + 1] เพื่อรองรับเวร N ข้ามวัน
  const punchStart = addDaysIso(monthStart, -1);
  const punchEnd = addDaysIso(monthEnd, 1);
  const allMonthPunches = storage.getBiometricPunches({ startDate: punchStart, endDate: punchEnd });
  const importSummary = storage.getBiometricImportSummary({ startDate: monthStart, endDate: punchEnd });

  // หาจุด Cutoff สูงสุดของข้อมูลสแกนในเดือนนี้ (ป้องกันวันที่ยังไม่อัปโหลดไฟล์สแกนถูกตีเป็นขาดงาน)
  let maxPunchAtInMonth = null;
  let maxPunchMsInMonth = null;
  let minPunchAtInMonth = null;
  for (const p of allMonthPunches) {
    if (p.punch_date < monthStart) continue;
    if (!minPunchAtInMonth || p.punch_at < minPunchAtInMonth) minPunchAtInMonth = p.punch_at;
    if (!maxPunchAtInMonth || p.punch_at > maxPunchAtInMonth) maxPunchAtInMonth = p.punch_at;
  }
  if (maxPunchAtInMonth) {
    maxPunchMsInMonth = thaiDateTimeToMs(maxPunchAtInMonth);
  }
  const maxPunchDateInMonth = maxPunchAtInMonth ? maxPunchAtInMonth.slice(0, 10) : null;
  const effectiveCutoffDate = (policy.cutoff_end_date_auto_cap && maxPunchDateInMonth && !endDate)
    ? (maxPunchDateInMonth < effEndRequested ? maxPunchDateInMonth : effEndRequested)
    : effEndRequested;

  // จัดกลุ่ม Punches ตาม SAP ID + สร้างดัชนีชื่อเพื่อช่วยจับคู่ SAP ID ให้คนที่ยังไม่ได้กรอก
  const punchesBySap = new Map();
  const rawNameBySap = new Map();
  for (const p of allMonthPunches) {
    const ms = thaiDateTimeToMs(p.punch_at);
    if (Number.isNaN(ms)) continue;
    const item = { ...p, ms, consumed: false };
    if (!punchesBySap.has(p.sap_id)) punchesBySap.set(p.sap_id, []);
    punchesBySap.get(p.sap_id).push(item);
    if (!rawNameBySap.has(p.sap_id) && p.raw_name) {
      rawNameBySap.set(p.sap_id, { sap_id: p.sap_id, raw_name: p.raw_name, raw_dep: p.raw_dep || '', norm: normalizeThaiNameForFuzzy(p.raw_name) });
    }
  }

  // สร้างคำแนะนำผูก SAP ID สำหรับบุคลากรประจำแผนกที่ยังไม่มีสแกนจับคู่ได้เลย
  const sapLinkSuggestions = [];
  const staffUnmatchedSap = [];
  for (const st of staffList) {
    if (!assignedStaffMap.has(st.staff_id)) continue;
    const keys = staffSapKeys.get(st.staff_id) || [];
    const hasMatchedPunch = keys.some(k => punchesBySap.has(k));
    if (hasMatchedPunch) continue;
    const stFull = normalizeThaiNameForFuzzy(`${st.first_name || ''} ${st.last_name || ''}`);
    const stFirst = normalizeThaiNameForFuzzy(st.first_name || '');
    const stLast = normalizeThaiNameForFuzzy(st.last_name || '');
    let bestCand = null;
    if (stFirst) {
      for (const info of rawNameBySap.values()) {
        if (staffBySap.has(info.sap_id)) continue;
        if (info.norm === stFull) {
          bestCand = { ...info, confidence: 'EXACT_NAME' };
          break;
        }
        if (stLast && info.norm.includes(stFirst) && info.norm.includes(stLast)) {
          bestCand = { ...info, confidence: 'HIGH_NAME' };
          break;
        }
        if (!bestCand && stFirst.length >= 3 && info.norm.startsWith(stFirst + ' ')) {
          bestCand = { ...info, confidence: 'FIRST_NAME' };
        }
      }
    }
    staffUnmatchedSap.push({
      staff_id: st.staff_id,
      full_name: st.full_name,
      staff_type: st.staff_type,
      current_sap_id: keys[0] || '',
      suggested_sap_id: bestCand?.sap_id || '',
      suggested_raw_name: bestCand?.raw_name || '',
      suggested_raw_dep: bestCand?.raw_dep || '',
      confidence: bestCand?.confidence || 'NONE'
    });
    if (bestCand) {
      sapLinkSuggestions.push({
        staff_id: st.staff_id,
        full_name: st.full_name,
        staff_type: st.staff_type,
        suggested_sap_id: bestCand.sap_id,
        suggested_raw_name: bestCand.raw_name,
        suggested_raw_dep: bestCand.raw_dep,
        confidence: bestCand.confidence
      });
    }
  }

  const verifications = storage.getAttendanceVerifications({ unitId, startDate: monthStart, endDate: monthEnd });
  const verifyMap = new Map();
  for (const v of verifications) {
    verifyMap.set(`${v.staff_id}|${v.work_date}|${v.shift_code}`, v);
  }

  const shiftRecords = [];
  const staffSummaries = [];
  const unscheduledPunches = [];

  const totals = {
    total_work_shifts: 0,
    evaluated_shifts: 0,
    pending_import_shifts: 0,
    cross_cutoff_shifts: 0,
    on_time_shifts: 0,
    late_shifts: 0,
    early_out_shifts: 0,
    late_and_early_shifts: 0,
    missing_in_shifts: 0,
    missing_out_shifts: 0,
    no_scan_shifts: 0,
    wrong_button_flags: 0,
    pending_review_count: 0,
    verified_approved_count: 0,
    verified_deducted_count: 0,
    over_quota_staff_count: 0,
    scheduled_pay_total: 0,
    held_pay_total: 0,
    deducted_pay_total: 0,
    net_verified_pay_total: 0,
    matched_staff_count: 0,
    unmatched_staff_count: staffUnmatchedSap.length
  };

  for (const st of staffList) {
    const keys = staffSapKeys.get(st.staff_id) || [];
    const staffPunches = [];
    let resolvedSapId = keys[0] || '';
    for (const k of keys) {
      const list = punchesBySap.get(k);
      if (list && list.length > 0) {
        resolvedSapId = k;
        staffPunches.push(...list);
      }
    }
    staffPunches.sort((a, b) => a.ms - b.ms);
    const hasAnyBiometric = staffPunches.length > 0;
    if (hasAnyBiometric) totals.matched_staff_count++;

    const stSummary = {
      staff_id: st.staff_id,
      sap_id: resolvedSapId,
      employee_code: st.employee_code || '',
      full_name: st.full_name,
      staff_type: st.staff_type,
      clinical_ladder: st.clinical_ladder,
      has_biometric_data: hasAnyBiometric,
      punch_count: staffPunches.length,
      total_work_shifts: 0,
      evaluated_shifts: 0,
      pending_import_shifts: 0,
      on_time_count: 0,
      late_count: 0,
      early_out_count: 0,
      late_minutes_total: 0,
      early_out_minutes_total: 0,
      missing_in_count: 0,
      missing_out_count: 0,
      no_scan_count: 0,
      forgot_scan_total: 0,
      waived_forgot_count: 0,
      over_forgot_quota: false,
      pending_review_count: 0,
      regular_pay: 0,
      ot_pay: 0,
      holiday_pay: 0,
      in_charge_pay: 0,
      meal_pay: 0,
      scheduled_pay: 0,
      held_pay: 0,
      deducted_pay: 0,
      net_verified_pay: 0
    };

    // คำนวณค่าเวรตามตารางรายกะจาก SSOT Engine เดียวกับ rosterValidator.js (รองรับทั้ง SHIFT_FLAG และ HOURLY_NET_EXCESS)
    const monthPayBreakdown = computeStaffMonthlyShiftPayBreakdown({
      staff: st,
      unitId,
      days,
      cellsListByDate: rosterByStaffDate,
      shiftMap,
      holidayMap,
      mealGroupMap,
      compensationPolicy: compPolicy,
      fairTierPolicy
    });

    // ดึงกะทำงานทั้งหมดของคนนี้เรียงตามวันที่ (เพื่อคำนวณโควตาลืมสแกนตามลำดับเวลา)
    const myWorkShifts = [];
    for (const dStr of days) {
      if (dStr < effStart || dStr > effEndRequested) continue;
      const cells = rosterByStaffDate.get(`${st.staff_id}|${dStr}`) || [];
      for (let cellIdx = 0; cellIdx < cells.length; cellIdx++) {
        const cell = cells[cellIdx];
        const def = shiftMap[cell.shift_code];
        if (!def || def.shift_category !== 'WORK') continue;
        myWorkShifts.push({ dStr, cell, cellIdx, def });
      }
    }

    for (let idx = 0; idx < myWorkShifts.length; idx++) {
      const { dStr, cell, cellIdx, def } = myWorkShifts[idx];
      const win = getShiftWindowMs(dStr, cell, def);
      const payInfo = monthPayBreakdown.shiftPayMap.get(`${dStr}|${cell.shift_code}|${cellIdx}`)
        || computeShiftScheduledPay({ staff: st, cell, def, compPolicy, mealGroupMap, holidayMap });
      const verification = verifyMap.get(`${st.staff_id}|${dStr}|${cell.shift_code}`) || null;

      stSummary.total_work_shifts++;
      stSummary.regular_pay += payInfo.regular_pay;
      stSummary.ot_pay += payInfo.ot_pay;
      stSummary.holiday_pay += payInfo.holiday_pay;
      stSummary.in_charge_pay += payInfo.in_charge_pay;
      stSummary.meal_pay += payInfo.meal_pay;
      stSummary.scheduled_pay += payInfo.total_pay;
      totals.total_work_shifts++;
      totals.scheduled_pay_total += payInfo.total_pay;

      // หากวันที่อยู่นอกขอบเขตไฟล์สแกนที่มีในเดือนนี้ (และไม่มีการรับรองย้อนหลัง)
      const isAfterCutoff = Boolean(
        maxPunchAtInMonth && policy.cutoff_end_date_auto_cap && !endDate && dStr > effectiveCutoffDate
      );
      const isNoBiometricAtAllInMonth = !maxPunchAtInMonth;

      if (isNoBiometricAtAllInMonth || isAfterCutoff) {
        stSummary.pending_import_shifts++;
        totals.pending_import_shifts++;
        stSummary.net_verified_pay += payInfo.total_pay;
        totals.net_verified_pay_total += payInfo.total_pay;
        shiftRecords.push({
          unit_id: unitId,
          staff_id: st.staff_id,
          sap_id: resolvedSapId,
          full_name: st.full_name,
          staff_type: st.staff_type,
          work_date: dStr,
          shift_code: cell.shift_code,
          is_overtime: Boolean(cell.is_overtime),
          duty_role: cell.duty_role || 'STAFF',
          expected_start: win.startHm,
          expected_end: win.endHm,
          check_in_at: null,
          check_out_at: null,
          check_in_direction: null,
          check_out_direction: null,
          wrong_button_in: false,
          wrong_button_out: false,
          actual_hours: 0,
          late_minutes_raw: 0,
          early_out_minutes_raw: 0,
          billable_late_minutes: 0,
          billable_early_out_minutes: 0,
          raw_status: 'PENDING_IMPORT',
          effective_status: 'PENDING_IMPORT',
          status_label_th: isNoBiometricAtAllInMonth ? 'ยังไม่มีไฟล์สแกนในเดือนนี้' : 'รอไฟล์สแกนรอบถัดไป',
          needs_review: false,
          is_forgot_scan: false,
          forgot_seq_in_month: 0,
          is_over_forgot_quota: false,
          scheduled_pay: payInfo.total_pay,
          pay_breakdown: payInfo,
          held_pay: 0,
          deducted_pay: 0,
          net_pay: payInfo.total_pay,
          deduction_note: isNoBiometricAtAllInMonth ? 'กรุณานำเข้าไฟล์สแกนนิ้ว' : `ไฟล์สแกนล่าสุดถึงวันที่ ${effectiveCutoffDate}`,
          verification: null
        });
        continue;
      }

      stSummary.evaluated_shifts++;
      totals.evaluated_shifts++;

      // หาเวลาสแกนเข้า (Check-In) และเวลาสแกนออก (Check-Out) ตามหน้าต่างกะใน Master Policy
      const inWinStart = win.startMs - policy.scan_in_before_mins * 60000;
      const inWinEnd = win.startMs + policy.scan_in_after_mins * 60000;
      const outWinStart = win.endMs - policy.scan_out_before_mins * 60000;
      const outWinEnd = win.endMs + policy.scan_out_after_mins * 60000;

      const inCandidatesAll = staffPunches.filter(p => p.ms >= inWinStart && p.ms <= inWinEnd);
      const inCandidatesStrict = inCandidatesAll.filter(p => p.direction === 'IN');
      let matchedIn = inCandidatesStrict.length > 0 ? inCandidatesStrict[0] : null;
      let wrongBtnIn = false;
      if (!matchedIn && policy.allow_wrong_button_fallback && inCandidatesAll.length > 0) {
        matchedIn = inCandidatesAll[0];
        wrongBtnIn = matchedIn.direction !== 'IN';
      }

      const outCandidatesAll = staffPunches.filter(p => p.ms >= outWinStart && p.ms <= outWinEnd);
      const outCandidatesStrict = outCandidatesAll.filter(p => p.direction === 'OUT');
      let matchedOut = outCandidatesStrict.length > 0 ? outCandidatesStrict[outCandidatesStrict.length - 1] : null;
      let wrongBtnOut = false;
      if (!matchedOut && policy.allow_wrong_button_fallback && outCandidatesAll.length > 0) {
        const cand = outCandidatesAll[outCandidatesAll.length - 1];
        // ป้องกันใช้สแกนตัวเดียวซ้ำทั้งเข้าและออก
        if (!matchedIn || cand.punch_id !== matchedIn.punch_id || Math.abs(cand.ms - matchedIn.ms) >= 120 * 60000) {
          matchedOut = cand;
          wrongBtnOut = matchedOut.direction !== 'OUT';
        }
      }

      // ป้องกันกรณี matchedIn และ matchedOut เป็น punch เดียวกันเป๊ะ
      if (matchedIn && matchedOut && matchedIn.ms === matchedOut.ms) {
        const distStart = Math.abs(matchedIn.ms - win.startMs);
        const distEnd = Math.abs(matchedOut.ms - win.endMs);
        if (distStart <= distEnd) {
          matchedOut = null;
          wrongBtnOut = false;
        } else {
          matchedIn = null;
          wrongBtnIn = false;
        }
      }

      // ตรวจจับกรณีควงกะต่อเนื่อง (Back-to-Back เช่น D ต่อ N ในวันเดียวกันที่ไม่ได้สแกนคั่นตอน 19:00)
      let continuousNote = '';
      if (policy.detect_continuous_back_to_back) {
        const nextShift = myWorkShifts[idx + 1];
        if (matchedIn && !matchedOut && nextShift) {
          const nextWin = getShiftWindowMs(nextShift.dStr, nextShift.cell, nextShift.def);
          if (Math.abs(nextWin.startMs - win.endMs) <= 60 * 60000) {
            const nextOutStart = nextWin.endMs - policy.scan_out_before_mins * 60000;
            const nextOutEnd = nextWin.endMs + policy.scan_out_after_mins * 60000;
            const hasNextOut = staffPunches.some(p => p.ms >= nextOutStart && p.ms <= nextOutEnd);
            if (hasNextOut) {
              matchedOut = { punch_at: `${dStr} ${win.endHm}:00`, ms: win.endMs, direction: 'OUT', synthetic: true };
              continuousNote = `ควงกะต่อเนื่อง (${cell.shift_code}→${nextShift.cell.shift_code})`;
            }
          }
        }
        const prevShift = idx > 0 ? myWorkShifts[idx - 1] : null;
        if (!matchedIn && matchedOut && prevShift) {
          const prevWin = getShiftWindowMs(prevShift.dStr, prevShift.cell, prevShift.def);
          if (Math.abs(win.startMs - prevWin.endMs) <= 60 * 60000) {
            const prevInStart = prevWin.startMs - policy.scan_in_before_mins * 60000;
            const prevInEnd = prevWin.startMs + policy.scan_in_after_mins * 60000;
            const hasPrevIn = staffPunches.some(p => p.ms >= prevInStart && p.ms <= prevInEnd);
            if (hasPrevIn) {
              matchedIn = { punch_at: `${dStr} ${win.startHm}:00`, ms: win.startMs, direction: 'IN', synthetic: true };
              continuousNote = `ควงกะต่อเนื่อง (${prevShift.cell.shift_code}→${cell.shift_code})`;
            }
          }
        }
      }

      if (matchedIn && !matchedIn.synthetic) matchedIn.consumed = true;
      if (matchedOut && !matchedOut.synthetic) matchedOut.consumed = true;
      if (wrongBtnIn || wrongBtnOut) totals.wrong_button_flags++;

      // ตรวจกรณีเวรดึกวันสุดท้ายของไฟล์ครึ่งเดือน (เช่น N วันที่ 15 ธ.ค. ที่สแกนเข้าแล้ว แต่วันที่ 16 ธ.ค. เช้ายังอยู่ในไฟล์รอบถัดไป)
      const outIsAfterFileMax = Boolean(
        maxPunchMsInMonth && policy.cutoff_end_date_auto_cap && !endDate && win.endMs > maxPunchMsInMonth
      );

      let lateRaw = 0;
      let earlyRaw = 0;
      let actualHours = 0;

      if (matchedIn) {
        lateRaw = Math.max(0, Math.ceil((matchedIn.ms - win.startMs) / 60000));
      }
      if (matchedOut) {
        earlyRaw = Math.max(0, Math.ceil((win.endMs - matchedOut.ms) / 60000));
      }
      if (matchedIn && matchedOut) {
        const hrs = (matchedOut.ms - matchedIn.ms) / 3600000;
        actualHours = hrs > 0 ? Math.round(hrs * 100) / 100 : 0;
      }

      const isLate = Boolean(matchedIn && lateRaw > policy.grace_late_minutes);
      const isEarlyOut = Boolean(matchedOut && earlyRaw > policy.grace_early_out_minutes);
      const billableLate = isLate
        ? (policy.count_late_from === 'AFTER_GRACE' ? Math.max(0, lateRaw - policy.grace_late_minutes) : lateRaw)
        : 0;
      const billableEarly = isEarlyOut
        ? (policy.count_late_from === 'AFTER_GRACE' ? Math.max(0, earlyRaw - policy.grace_early_out_minutes) : earlyRaw)
        : 0;

      // จำแนกสถานะดิบ (raw_status)
      let rawStatus = 'ON_TIME';
      let isForgotScan = false;

      if (!matchedIn && !matchedOut) {
        rawStatus = 'NO_SCAN';
        isForgotScan = true;
      } else if (!matchedIn && matchedOut) {
        rawStatus = 'MISSING_IN';
        isForgotScan = true;
      } else if (matchedIn && !matchedOut) {
        if (outIsAfterFileMax) {
          rawStatus = isLate ? 'LATE' : 'CROSS_CUTOFF_OUT';
        } else {
          rawStatus = 'MISSING_OUT';
          isForgotScan = true;
        }
      } else if (isLate && isEarlyOut) {
        rawStatus = 'LATE_AND_EARLY_OUT';
      } else if (isLate) {
        rawStatus = 'LATE';
      } else if (isEarlyOut) {
        rawStatus = 'EARLY_OUT';
      } else {
        rawStatus = 'ON_TIME';
      }

      // อัปเดตสถิติเวลาสแกนดิบ
      if (rawStatus === 'ON_TIME') { stSummary.on_time_count++; totals.on_time_shifts++; }
      else if (rawStatus === 'CROSS_CUTOFF_OUT') { stSummary.on_time_count++; totals.cross_cutoff_shifts++; }
      else if (rawStatus === 'LATE') { stSummary.late_count++; totals.late_shifts++; }
      else if (rawStatus === 'EARLY_OUT') { stSummary.early_out_count++; totals.early_out_shifts++; }
      else if (rawStatus === 'LATE_AND_EARLY_OUT') { stSummary.late_count++; stSummary.early_out_count++; totals.late_and_early_shifts++; }
      else if (rawStatus === 'MISSING_IN') { stSummary.missing_in_count++; totals.missing_in_shifts++; }
      else if (rawStatus === 'MISSING_OUT') { stSummary.missing_out_count++; totals.missing_out_shifts++; }
      else if (rawStatus === 'NO_SCAN') { stSummary.no_scan_count++; totals.no_scan_shifts++; }

      if (isLate) stSummary.late_minutes_total += billableLate;
      if (isEarlyOut) stSummary.early_out_minutes_total += billableEarly;

      let forgotSeqInMonth = 0;
      if (isForgotScan) {
        stSummary.forgot_scan_total++;
        forgotSeqInMonth = stSummary.forgot_scan_total;
      }

      // คำนวณผลกระทบค่าตอบแทนตาม Master Policy + ผลการรับรองของหัวหน้า
      let heldPay = 0;
      let deductedPay = 0;
      let effectiveStatus = rawStatus;
      let needsReview = false;
      let isOverForgotQuota = false;
      let deductionNote = continuousNote || '';

      const lateDeductCalc = computeLateEarlyDeduction({
        policy,
        payInfo,
        billableLateMins: billableLate,
        billableEarlyMins: billableEarly
      });

      const decision = verification ? String(verification.decision || '').toUpperCase() : null;

      if (isForgotScan) {
        if (decision === 'APPROVE_FULL') {
          stSummary.waived_forgot_count++;
          isOverForgotQuota = stSummary.waived_forgot_count > policy.max_waived_forgot_per_month;
          if (isOverForgotQuota) stSummary.over_forgot_quota = true;

          if (isOverForgotQuota && policy.over_quota_action === 'DEDUCT_OVER_QUOTA_PCT') {
            const cutPct = policy.over_quota_deduct_pct;
            deductedPay = Math.round(payInfo.total_pay * (cutPct / 100));
            effectiveStatus = 'VERIFIED_OVER_QUOTA';
            deductionNote = `รับรองแล้วแต่เกินโควตาลืมสแกน (${stSummary.waived_forgot_count}/${policy.max_waived_forgot_per_month} ครั้ง/ด.) หักอัตโนมัติ ${cutPct}%`;
            totals.verified_deducted_count++;
          } else {
            effectiveStatus = 'VERIFIED_APPROVED';
            deductionNote = isOverForgotQuota
              ? `รับรองจ่ายเต็ม (⚠️ เกินโควตาลืมสแกน ${stSummary.waived_forgot_count}/${policy.max_waived_forgot_per_month} ครั้ง/ด.)`
              : `หัวหน้ารับรองเวลาแล้ว (ใช้โควตาลืมสแกน ${stSummary.waived_forgot_count}/${policy.max_waived_forgot_per_month} ครั้ง/ด.)`;
            totals.verified_approved_count++;
          }
        } else if (decision === 'ENFORCE_DEDUCTION') {
          const pct = policy.missing_scan_unverified_deduct_pct;
          deductedPay = Math.round(payInfo.total_pay * (pct / 100));
          effectiveStatus = 'VERIFIED_DEDUCTED';
          deductionNote = `หัวหน้ายืนยันหักตามเกณฑ์ Master (${pct}%)`;
          totals.verified_deducted_count++;
        } else if (decision === 'DEDUCT_100') {
          deductedPay = payInfo.total_pay;
          effectiveStatus = 'VERIFIED_DEDUCTED';
          deductionNote = 'หัวหน้าสั่งตัดค่าตอบแทนกะนี้ 100%';
          totals.verified_deducted_count++;
        } else {
          // ยังไม่มีหัวหน้าตรวจสอบ
          needsReview = true;
          stSummary.pending_review_count++;
          totals.pending_review_count++;
          if (rawStatus === 'NO_SCAN' && policy.no_scan_policy === 'AUTO_DEDUCT_100') {
            deductedPay = payInfo.total_pay;
            deductionNote = 'ไม่พบสแกนทั้งเข้า-ออก (ตัดค่าเวร 100% ตามเกณฑ์ Master จนกว่าหัวหน้าจะรับรอง)';
          } else if (policy.hold_pay_on_missing_scan) {
            heldPay = payInfo.total_pay;
            deductionNote = rawStatus === 'NO_SCAN'
              ? 'ไม่พบสแกนทั้งเข้า-ออก (ระงับค่าเวรรอหัวหน้าตรวจสอบ)'
              : 'ลืมสแกนนิ้ว (ระงับค่าเวรรอหัวหน้ายืนยันตามเกณฑ์ Master)';
          } else {
            deductionNote = 'ลืมสแกนนิ้ว (ตั้งค่า Master ไม่ระงับค่าเวร)';
          }
        }
      } else if (isLate || isEarlyOut) {
        if (decision === 'APPROVE_FULL') {
          deductedPay = 0;
          effectiveStatus = 'VERIFIED_APPROVED';
          deductionNote = `หัวหน้าอนุมัติอนุโลมจ่ายเต็ม (เหตุผล: ${verification.reason || '-'})`;
          totals.verified_approved_count++;
        } else if (decision === 'DEDUCT_100') {
          deductedPay = payInfo.total_pay;
          effectiveStatus = 'VERIFIED_DEDUCTED';
          deductionNote = 'หัวหน้าสั่งตัดค่าตอบแทนกะนี้ 100%';
          totals.verified_deducted_count++;
        } else {
          deductedPay = lateDeductCalc.amount;
          deductionNote = lateDeductCalc.formulaTh;
          if (decision === 'ENFORCE_DEDUCTION') {
            effectiveStatus = 'VERIFIED_DEDUCTED';
            totals.verified_deducted_count++;
          } else if (policy.late_deduction_mode === 'NONE' || deductedPay > 0) {
            needsReview = !decision && (deductedPay > 0 || policy.late_deduction_mode === 'NONE');
            if (needsReview) {
              stSummary.pending_review_count++;
              totals.pending_review_count++;
            }
          }
        }
      } else if (decision === 'DEDUCT_100') {
        deductedPay = payInfo.total_pay;
        effectiveStatus = 'VERIFIED_DEDUCTED';
        deductionNote = `หัวหน้าสั่งตัดค่าตอบแทน 100% (${verification.reason || '-'})`;
        totals.verified_deducted_count++;
      } else if (rawStatus === 'CROSS_CUTOFF_OUT') {
        deductionNote = `สแกนเข้าเรียบร้อย • รอเวลาออกเวรเช้าวันถัดไปในไฟล์รอบถัดไป`;
      } else if (wrongBtnIn || wrongBtnOut) {
        deductionNote = `ตรงเวลา (หมายเหตุ: พยาบาลกดปุ่ม ${wrongBtnIn ? 'เข้า' : ''}${wrongBtnIn && wrongBtnOut ? '/' : ''}${wrongBtnOut ? 'ออก' : ''} สลับฝั่งบนเครื่องสแกน)`;
      }

      const netPay = Math.max(0, payInfo.total_pay - heldPay - deductedPay);
      stSummary.held_pay += heldPay;
      stSummary.deducted_pay += deductedPay;
      stSummary.net_verified_pay += netPay;

      totals.held_pay_total += heldPay;
      totals.deducted_pay_total += deductedPay;
      totals.net_verified_pay_total += netPay;

      const STATUS_LABELS = {
        ON_TIME: 'ตรงเวลา',
        CROSS_CUTOFF_OUT: 'เข้ากะแล้ว (รอไฟล์รอบถัดไป)',
        LATE: `มาสาย ${billableLate} นาที`,
        EARLY_OUT: `ออกก่อน ${billableEarly} นาที`,
        LATE_AND_EARLY_OUT: `สาย ${billableLate} น. / ออกก่อน ${billableEarly} น.`,
        MISSING_IN: 'ลืมสแกนเข้างาน',
        MISSING_OUT: 'ลืมสแกนออกงาน',
        NO_SCAN: 'ไม่พบข้อมูลสแกน',
        VERIFIED_APPROVED: 'รับรองเวลาแล้ว (จ่ายเต็ม)',
        VERIFIED_OVER_QUOTA: 'รับรองแล้ว (เกินโควตาลืมสแกน)',
        VERIFIED_DEDUCTED: 'ยืนยันหักค่าตอบแทน'
      };

      shiftRecords.push({
        unit_id: unitId,
        staff_id: st.staff_id,
        sap_id: resolvedSapId,
        full_name: st.full_name,
        staff_type: st.staff_type,
        work_date: dStr,
        shift_code: cell.shift_code,
        is_overtime: Boolean(cell.is_overtime),
        duty_role: cell.duty_role || 'STAFF',
        expected_start: win.startHm,
        expected_end: win.endHm,
        check_in_at: matchedIn ? matchedIn.punch_at : null,
        check_out_at: matchedOut ? matchedOut.punch_at : null,
        check_in_direction: matchedIn ? matchedIn.direction : null,
        check_out_direction: matchedOut ? matchedOut.direction : null,
        wrong_button_in: wrongBtnIn,
        wrong_button_out: wrongBtnOut,
        actual_hours: actualHours,
        late_minutes_raw: lateRaw,
        early_out_minutes_raw: earlyRaw,
        billable_late_minutes: billableLate,
        billable_early_out_minutes: billableEarly,
        raw_status: rawStatus,
        effective_status: effectiveStatus,
        status_label_th: STATUS_LABELS[effectiveStatus] || effectiveStatus,
        needs_review: needsReview,
        is_forgot_scan: isForgotScan,
        forgot_seq_in_month: forgotSeqInMonth,
        is_over_forgot_quota: isOverForgotQuota,
        scheduled_pay: payInfo.total_pay,
        pay_breakdown: payInfo,
        held_pay: heldPay,
        deducted_pay: deductedPay,
        net_pay: netPay,
        deduction_note: deductionNote,
        verification
      });
    }

    if (stSummary.over_forgot_quota || stSummary.forgot_scan_total > policy.max_waived_forgot_per_month) {
      stSummary.over_forgot_quota = true;
      totals.over_quota_staff_count++;
    }

    // ตรวจหาการสแกนนิ้วในวันที่ไม่มีเวรทำงานในตาราง (เฉพาะบุคลากรประจำแผนก และข้ามวันที่ไปขึ้นเวรข้ามวอร์ดแผนกอื่น)
    if (assignedStaffMap.has(st.staff_id)) {
      const otherWardDates = crossUnitWorkDatesByStaff.get(st.staff_id) || null;
      for (const p of staffPunches) {
        if (p.consumed) continue;
        if (p.punch_date < effStart || p.punch_date > effectiveCutoffDate) continue;
        if (otherWardDates && (otherWardDates.has(p.punch_date) || (otherWardDates.has(addDaysIso(p.punch_date, -1)) && Number(p.punch_at.slice(11, 13)) <= 11))) {
          continue;
        }
        const cellsOnDay = rosterByStaffDate.get(`${st.staff_id}|${p.punch_date}`) || [];
        const hasWorkOnDay = cellsOnDay.some(c => shiftMap[c.shift_code]?.shift_category === 'WORK');
        const prevCells = rosterByStaffDate.get(`${st.staff_id}|${addDaysIso(p.punch_date, -1)}`) || [];
        const hadNightYesterday = prevCells.some(c => c.shift_code === 'N' || shiftMap[c.shift_code]?.is_overnight);
        const hourNum = Number(p.punch_at.slice(11, 13));
        // ข้ามสแกนออกช่วงเช้าของเวรดึกเมื่อวาน
        if (hadNightYesterday && hourNum <= 11) continue;
        if (!hasWorkOnDay) {
          const scheduledCode = cellsOnDay.map(c => c.shift_code).join('/') || 'ว่าง';
          unscheduledPunches.push({
            staff_id: st.staff_id,
            sap_id: resolvedSapId,
            full_name: st.full_name,
            staff_type: st.staff_type,
            punch_date: p.punch_date,
            punch_at: p.punch_at,
            direction: p.direction,
            scheduled_code: scheduledCode
          });
        }
      }
    }

    staffSummaries.push(stSummary);
  }

  return {
    unit: {
      unit_id: unit.unit_id,
      unit_code: unit.unit_code,
      unit_name: unit.unit_name,
      unit_type: unit.unit_type
    },
    month: monthStr,
    date_range: {
      requested_start: effStart,
      requested_end: effEndRequested,
      effective_cutoff_date: effectiveCutoffDate,
      min_punch_at: minPunchAtInMonth,
      max_punch_at: maxPunchAtInMonth
    },
    policy,
    import_summary: importSummary,
    summary: totals,
    staff_summaries: staffSummaries,
    shift_records: shiftRecords,
    unscheduled_punches: unscheduledPunches,
    unmatched_staff: staffUnmatchedSap,
    sap_link_suggestions: sapLinkSuggestions
  };
}

module.exports = {
  ATTENDANCE_POLICY_PRESETS,
  loadAttendancePolicy,
  saveAttendancePolicy,
  parseBiometricBuffer,
  parseXlsxRows,
  parseCsvLine,
  reconcileUnitAttendance
};
