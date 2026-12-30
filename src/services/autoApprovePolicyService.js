/**
 * Auto-Approve In-Quota Policy Service (SSOT)
 * ระบบอนุมัติคำขอจองเวร/ขอหยุดอัตโนมัติทันทีเมื่อมีโควตาเหลือ
 * ควบคู่กับเกราะป้องกันความเท่าเทียม D:N (±3–4 เวร), ล็อกตารางที่ Publish แล้ว,
 * Zero-Overwrite และสิทธิ์ยกเลิกด้วยตนเองขณะตารางยังเป็น Draft
 */

const {
  getMonthDays,
  enumerateDateRange,
  isUnitMonthPublished,
  checkSingleAssignmentRules,
  checkShiftTotalQuotaRule,
  checkOffDaysRules,
  checkOffPolicyCapOnApprove
} = require('./rosterValidator');
const {
  RULES,
  REQUEST_TYPES,
  SETTING_KEYS,
  SYSTEM_NOTES,
  isAutoApproveRecord
} = require('../config/rosterPolicy');

const AUTO_APPROVE_SETTING_KEY = SETTING_KEYS.AUTO_APPROVE_POLICY;
const AUTO_APPROVE_ACTOR = SYSTEM_NOTES.AUTO_APPROVE_ACTOR;
const AUTO_APPROVE_NOTE_TAG = SYSTEM_NOTES.AUTO_APPROVE_TAG;

const DEFAULT_AUTO_APPROVE_POLICY = Object.freeze({
  enabled: false,
  auto_shift_booking: true,
  auto_pre_off_only: true,
  auto_other_leaves: false,
  enforce_dn_fairness_guard: true,
  max_dn_spread_for_auto: RULES.FAIRNESS_HARD_MAX_DN_DIFF || 4,
  draft_only: true,
  allow_self_cancel_draft: true
});

function sanitizeAutoApprovePolicy(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const toBool = (val, fallback) => (val === undefined || val === null ? fallback : Boolean(val));
  const rawSpread = Number(src.max_dn_spread_for_auto);
  const spread = Number.isFinite(rawSpread)
    ? Math.min(6, Math.max(1, Math.round(rawSpread)))
    : DEFAULT_AUTO_APPROVE_POLICY.max_dn_spread_for_auto;

  return {
    enabled: toBool(src.enabled, DEFAULT_AUTO_APPROVE_POLICY.enabled),
    auto_shift_booking: toBool(src.auto_shift_booking, DEFAULT_AUTO_APPROVE_POLICY.auto_shift_booking),
    auto_pre_off_only: toBool(src.auto_pre_off_only, DEFAULT_AUTO_APPROVE_POLICY.auto_pre_off_only),
    auto_other_leaves: toBool(src.auto_other_leaves, DEFAULT_AUTO_APPROVE_POLICY.auto_other_leaves),
    enforce_dn_fairness_guard: toBool(src.enforce_dn_fairness_guard, DEFAULT_AUTO_APPROVE_POLICY.enforce_dn_fairness_guard),
    max_dn_spread_for_auto: spread,
    draft_only: toBool(src.draft_only, DEFAULT_AUTO_APPROVE_POLICY.draft_only),
    allow_self_cancel_draft: toBool(src.allow_self_cancel_draft, DEFAULT_AUTO_APPROVE_POLICY.allow_self_cancel_draft)
  };
}

function loadAutoApprovePolicy(storage) {
  try {
    if (!storage || typeof storage.getSettingsMap !== 'function') {
      return { ...DEFAULT_AUTO_APPROVE_POLICY };
    }
    const map = storage.getSettingsMap();
    const rawStr = map?.[AUTO_APPROVE_SETTING_KEY];
    if (!rawStr) return { ...DEFAULT_AUTO_APPROVE_POLICY };
    return sanitizeAutoApprovePolicy(JSON.parse(rawStr));
  } catch {
    return { ...DEFAULT_AUTO_APPROVE_POLICY };
  }
}

function saveAutoApprovePolicy(storage, patch = {}) {
  const current = loadAutoApprovePolicy(storage);
  const merged = sanitizeAutoApprovePolicy({ ...current, ...(patch || {}) });
  if (storage && typeof storage.setSetting === 'function') {
    storage.setSetting(
      AUTO_APPROVE_SETTING_KEY,
      JSON.stringify(merged),
      'นโยบายการอนุมัติคำขอจองเวร/ขอหยุดอัตโนมัติเมื่อมีโควตาเหลือ (Auto-Approve In-Quota)'
    );
  }
  return merged;
}

const isAutoApprovedSwapRecord = isAutoApproveRecord;

function canSelfCancelSwap({ storage, swap, staffId, policy = null }) {
  if (!swap || !staffId || swap.requester_staff_id !== staffId) return false;
  if (swap.status === 'PENDING') return true;

  const pol = policy || loadAutoApprovePolicy(storage);
  if (!pol.allow_self_cancel_draft) return false;
  if (!isAutoApprovedSwapRecord(swap)) return false;
  if (swap.request_type !== REQUEST_TYPES.SHIFT_BOOKING && swap.request_type !== REQUEST_TYPES.PRE_OFF_REQUEST) return false;

  const dates = enumerateDateRange(swap.requester_date, swap.requester_end_date || swap.requester_date);
  const months = Array.from(new Set(dates.map(d => d.slice(0, 7))));
  for (const ym of months) {
    if (isUnitMonthPublished(storage, swap.unit_id, ym)) {
      return false;
    }
  }
  return true;
}

/**
 * ประเมินว่าคำขอที่เพิ่งยื่นเข้ามาผ่านเกณฑ์ "อนุมัติอัตโนมัติทันที" หรือไม่
 */
function evaluateAutoApproveEligibility({
  storage,
  unit,
  requester,
  requestType,
  startDate,
  endDate = null,
  shiftCode,
  excludeSwapId = null,
  policy = null
}) {
  const pol = policy || loadAutoApprovePolicy(storage);
  const type = String(requestType || '').toUpperCase();
  const upperCode = String(shiftCode || '').toUpperCase();
  const sDate = String(startDate || '').slice(0, 10);
  const eDate = String(endDate || startDate || '').slice(0, 10);

  if (!pol.enabled) {
    return {
      eligible: false,
      defer_code: 'POLICY_DISABLED',
      defer_reason_th: 'ปิดโหมดอนุมัติอัตโนมัติ (รอหัวหน้าพิจารณาตามคิว FIFO)'
    };
  }

  if (type === REQUEST_TYPES.SWAP) {
    return {
      eligible: false,
      defer_code: 'SWAP_REQUIRES_HEAD_REVIEW',
      defer_reason_th: 'คำขอแลกเวรระหว่างเพื่อนร่วมงานต้องรอหัวหน้าตรวจสอบและอนุมัติ'
    };
  }

  if (type === REQUEST_TYPES.SHIFT_BOOKING && !pol.auto_shift_booking) {
    return {
      eligible: false,
      defer_code: 'SHIFT_BOOKING_AUTO_OFF',
      defer_reason_th: 'นโยบายปิดการอนุมัติอัตโนมัติสำหรับคำขอจองเวร D/N'
    };
  }

  if (type === REQUEST_TYPES.PRE_OFF_REQUEST) {
    if (upperCode === 'OFF' && !pol.auto_pre_off_only) {
      return {
        eligible: false,
        defer_code: 'PRE_OFF_AUTO_OFF',
        defer_reason_th: 'นโยบายปิดการอนุมัติอัตโนมัติสำหรับคำขอหยุดพักเวร (OFF)'
      };
    }
    if (upperCode !== 'OFF' && !pol.auto_other_leaves) {
      return {
        eligible: false,
        defer_code: 'LEAVE_REQUIRES_HEAD_REVIEW',
        defer_reason_th: `การลาประเภท ${upperCode} ต้องรอหัวหน้าหอผู้ป่วยตรวจสอบเอกสารและอนุมัติ`
      };
    }
  }

  const targetDates = enumerateDateRange(sDate, eDate);
  if (targetDates.length === 0) {
    return { eligible: false, defer_code: 'INVALID_DATES', defer_reason_th: 'ช่วงวันที่ไม่ถูกต้อง' };
  }

  // 1. ตรวจว่าเดือนที่ขอต้องยังไม่ประกาศใช้ (DRAFT เท่านั้น)
  if (pol.draft_only) {
    const months = Array.from(new Set(targetDates.map(d => d.slice(0, 7))));
    for (const ym of months) {
      if (isUnitMonthPublished(storage, unit.unit_id, ym)) {
        return {
          eligible: false,
          defer_code: 'MONTH_ALREADY_PUBLISHED',
          defer_reason_th: `ตารางเวรเดือน ${ym} ประกาศใช้แล้ว (PUBLISHED) — ส่งคำขอเข้าคิวรอหัวหน้าพิจารณา`
        };
      }
    }
  }

  // 2. Zero-Overwrite Guard: หากช่องวันนั้นมีเวรหรือวันหยุดเดิมจัดไว้แล้ว ห้ามอนุมัติทับอัตโนมัติ
  const existingRows = storage.getRosterRange({ startDate: sDate, endDate: eDate })
    .filter(r => r.staff_id === requester.staff_id && r.shift_code);
  if (existingRows.length > 0) {
    return {
      eligible: false,
      defer_code: 'EXISTING_CELL_OCCUPIED',
      defer_reason_th: `วันที่ ${existingRows[0].work_date} มีข้อมูล "${existingRows[0].shift_code}" อยู่บนตารางเดิมแล้ว — ส่งคำขอเข้าคิวรอหัวหน้าพิจารณา`
    };
  }

  // 3. ตรวจเกณฑ์เฉพาะประเภทคำขอ
  if (type === REQUEST_TYPES.SHIFT_BOOKING) {
    // 3A. เกราะป้องกันความเท่าเทียม D:N (กันคนกดไวเหมาเวร N เกินกรอบ ±max_dn_spread_for_auto)
    if (pol.enforce_dn_fairness_guard && upperCode === 'N') {
      const ym = sDate.slice(0, 7);
      const { days } = getMonthDays(ym);
      const monthRows = storage.getRosterRange({
        unitId: unit.unit_id,
        startDate: days[0],
        endDate: days[days.length - 1]
      }).filter(r => r.staff_id === requester.staff_id);
      let curD = 0;
      let curN = 0;
      for (const r of monthRows) {
        const sc = String(r.shift_code || '').toUpperCase();
        if (sc === 'D') curD++;
        else if (sc === 'N') curN++;
      }
      const nextNLead = (curN + 1) - curD;
      if (nextNLead > pol.max_dn_spread_for_auto) {
        return {
          eligible: false,
          defer_code: 'DN_FAIRNESS_GUARD_PENDING',
          defer_reason_th: `เวร N สะสมจะนำเวร D อยู่ +${nextNLead} เวร (D ${curD} : N ${curN + 1} เกินกรอบอนุมัติอัตโนมัติ ±${pol.max_dn_spread_for_auto} เวร) — ส่งเข้าคิวรอหัวหน้าพิจารณาเพื่อความเท่าเทียม`
        };
      }
    }

    // 3B. ตรวจกฎเหล็กส่วนบุคคล (ห้าม ND, ห้ามขอ N_D, ห้าม D/N > 3 ติด, ห้ามเกิน 5 เวรติด)
    const ruleCheck = checkSingleAssignmentRules({
      storage,
      staff: requester,
      workDate: sDate,
      targetShiftCode: upperCode,
      allowSystemNxd: false,
      allowSixConsecutive: false,
      excludeSwapId
    });
    if (!ruleCheck.valid) {
      return {
        eligible: false,
        defer_code: ruleCheck.code || 'SAFETY_RULE_BLOCKED',
        defer_reason_th: ruleCheck.message
      };
    }

    // 3C. ตรวจโควตากะรายวัน (Max RN/PN และโควตารวม)
    const quotaCheck = checkShiftTotalQuotaRule({
      storage,
      unit,
      staff: requester,
      workDate: sDate,
      targetShiftCode: upperCode,
      isOvertime: false
    });
    if (!quotaCheck.valid) {
      return {
        eligible: false,
        defer_code: 'QUOTA_FULL_WAITLIST',
        defer_reason_th: `โควตากะ ${upperCode} วันที่ ${sDate} เต็มแล้ว — ระบบนำเข้าคิวสำรอง (FIFO Waitlist) รอหัวหน้าพิจารณา`
      };
    }

    return {
      eligible: true,
      reason_th: `${AUTO_APPROVE_NOTE_TAG} อนุมัติจองเวร ${upperCode} อัตโนมัติทันที (โควตากะยังมีว่างและผ่านกฎความปลอดภัยครบถ้วน)`
    };
  }

  if (type === REQUEST_TYPES.PRE_OFF_REQUEST) {
    const offCheck = checkOffDaysRules({
      storage,
      unit,
      staff: requester,
      startDate: sDate,
      endDate: eDate,
      targetShiftCode: upperCode,
      checkQuota: true,
      checkDailyShiftCoverage: false,
      excludeSwapId
    });
    if (!offCheck.valid) {
      return {
        eligible: false,
        defer_code: offCheck.code || 'OFF_RULE_BLOCKED',
        defer_reason_th: offCheck.message
      };
    }

    const capCheck = checkOffPolicyCapOnApprove({
      storage,
      unit,
      staff: requester,
      startDate: sDate,
      endDate: eDate,
      excludeSwapId
    });
    if (!capCheck.valid) {
      return {
        eligible: false,
        defer_code: 'OFF_QUOTA_FULL_WAITLIST',
        defer_reason_th: `โควตาหยุดประจำวันเต็มแล้ว — ระบบนำเข้าคิวสำรอง (FIFO Waitlist) รอหัวหน้าพิจารณา`
      };
    }

    return {
      eligible: true,
      reason_th: `${AUTO_APPROVE_NOTE_TAG} อนุมัติขอหยุด (${upperCode}) อัตโนมัติทันที (โควตาหยุดรายวันและรายเดือนยังมีว่าง)`
    };
  }

  return { eligible: false, defer_code: 'UNSUPPORTED_TYPE', defer_reason_th: 'ประเภทคำขอไม่รองรับการอนุมัติอัตโนมัติ' };
}

module.exports = {
  AUTO_APPROVE_SETTING_KEY,
  AUTO_APPROVE_ACTOR,
  AUTO_APPROVE_NOTE_TAG,
  DEFAULT_AUTO_APPROVE_POLICY,
  sanitizeAutoApprovePolicy,
  loadAutoApprovePolicy,
  saveAutoApprovePolicy,
  isUnitMonthPublished,
  isAutoApprovedSwapRecord,
  canSelfCancelSwap,
  evaluateAutoApproveEligibility
};
