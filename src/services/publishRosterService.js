/**
 * Smart Publish & Safe Pending Auto-Approval Service (SSOT)
 * ประเมินและอนุมัติคำขอค้าง (PENDING) อย่างปลอดภัยก่อนประกาศตารางเวรประจำเดือน (PUBLISHED):
 *  - Dry-Run บน Virtual Storage Overlay โดยไม่แตะต้องฐานข้อมูลระหว่างพรีวิว
 *  - Zero-Overwrite Guard: ห้ามเขียนทับช่องที่หัวหน้าจัดไว้คนละกะ/วันหยุดแล้วเด็ดขาด
 *  - FIFO Fairness Ordering + ตรวจ Safety Gate (criticalCount === 0) ก่อนประกาศจริง
 */

const {
  getMonthDays,
  addDaysIso,
  enumerateDateRange,
  checkOffDaysRules,
  checkOffPolicyCapOnApprove,
  checkSingleAssignmentRules,
  checkShiftTotalQuotaRule,
  evaluateUnitMonthRoster,
  resolveUnitMonthStaffBundle
} = require('./rosterValidator');
const { SWAP_STATUS, REQUEST_TYPES, SYSTEM_NOTES, loadShiftHeadcountPolicy } = require('../config/rosterPolicy');
const { loadFairTierPolicy } = require('./fairTierPolicyService');

/**
 * สร้าง Virtual Storage Overlay สำหรับจำลองการอนุมัติคำขอค้างแบบสะสม (Cumulative FIFO Dry-Run)
 */
function createVirtualStorageOverlay(baseStorage) {
  const rosterOverrides = new Map(); // key: `${unit_id}|${staff_id}|${work_date}`
  const swapOverrides = new Map(); // key: swap_id

  const makeRosterKey = (unitId, staffId, workDate) => `${unitId}|${staffId}|${workDate}`;

  const overlay = {
    getUnitById: (unitId) => baseStorage.getUnitById(unitId),
    getStaff: (opts) => baseStorage.getStaff(opts),
    getStaffById: (staffId) => baseStorage.getStaffById(staffId),
    getShiftMap: () => baseStorage.getShiftMap(),
    getMonthlyQuotasMap: (m) => (baseStorage.getMonthlyQuotasMap ? baseStorage.getMonthlyQuotasMap(m) : {}),
    getDailyShiftQuotasMap: (u, s, e) => (baseStorage.getDailyShiftQuotasMap ? baseStorage.getDailyShiftQuotasMap(u, s, e) : {}),
    getHolidaysMap: (opts) => (baseStorage.getHolidaysMap ? baseStorage.getHolidaysMap(opts) : {}),
    getMealGroupsMap: () => (baseStorage.getMealGroupsMap ? baseStorage.getMealGroupsMap() : {}),
    getCompensationPolicy: () => (baseStorage.getCompensationPolicy ? baseStorage.getCompensationPolicy() : {}),
    getSettingsMap: () => (baseStorage.getSettingsMap ? baseStorage.getSettingsMap() : {}),

    getRosterRange: ({ unitId = null, startDate, endDate }) => {
      const baseRows = baseStorage.getRosterRange({ unitId, startDate, endDate }) || [];
      const mergedMap = new Map();
      for (const row of baseRows) {
        mergedMap.set(makeRosterKey(row.unit_id, row.staff_id, row.work_date), { ...row });
      }
      for (const ov of rosterOverrides.values()) {
        if (unitId && ov.unit_id !== unitId) continue;
        if (startDate && ov.work_date < startDate) continue;
        if (endDate && ov.work_date > endDate) continue;
        mergedMap.set(makeRosterKey(ov.unit_id, ov.staff_id, ov.work_date), { ...ov });
      }
      return Array.from(mergedMap.values());
    },

    getSwaps: (unitId = null) => {
      const baseSwaps = baseStorage.getSwaps(unitId) || [];
      return baseSwaps.map(s => (swapOverrides.has(s.swap_id) ? { ...swapOverrides.get(s.swap_id) } : { ...s }));
    },

    getSwapById: (swapId) => {
      if (swapOverrides.has(swapId)) return { ...swapOverrides.get(swapId) };
      return baseStorage.getSwapById(swapId);
    },

    upsertRosterCell: (cell) => {
      const key = makeRosterKey(cell.unit_id, cell.staff_id, cell.work_date);
      const prev = rosterOverrides.get(key) || {};
      rosterOverrides.set(key, {
        ...prev,
        ...cell
      });
      return rosterOverrides.get(key);
    },

    bulkUpsertRoster: (cells = []) => {
      for (const c of cells) {
        overlay.upsertRosterCell(c);
      }
      return cells.length;
    },

    updateSwapStatus: (swapId, patch) => {
      const cur = overlay.getSwapById(swapId);
      if (!cur) return null;
      const updated = { ...cur, ...patch };
      swapOverrides.set(swapId, updated);
      return updated;
    }
  };

  return overlay;
}

/**
 * ตรวจว่าคำขอชนกับช่องตารางที่จัดไว้แล้วหรือไม่ (Zero-Overwrite Guard)
 * @returns {{ status: 'EMPTY' | 'ALREADY_MATCHED' | 'CONFLICT' | 'SWAP_MANUAL', conflictDate?: string, existingShiftCode?: string, targetShiftCode?: string, matchedDates?: string[] }}
 */
function inspectSwapCellCollision({ storage, swap }) {
  if (!swap) return { status: 'EMPTY', matchedDates: [] };
  if (swap.request_type === REQUEST_TYPES.SWAP || swap.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) {
    return { status: 'SWAP_MANUAL', matchedDates: [] };
  }

  const targetCode = String(
    swap.requester_shift_code || (swap.request_type === REQUEST_TYPES.PRE_OFF_REQUEST ? 'OFF' : '')
  ).trim().toUpperCase();

  const dates = swap.request_type === REQUEST_TYPES.PRE_OFF_REQUEST
    ? enumerateDateRange(swap.requester_date, swap.requester_end_date || swap.requester_date)
    : [String(swap.requester_date || '').slice(0, 10)];

  if (!dates.length) return { status: 'EMPTY', matchedDates: [] };

  const startDate = dates[0];
  const endDate = dates[dates.length - 1];
  const existingRows = (storage.getRosterRange({ unitId: swap.unit_id, startDate, endDate }) || [])
    .filter(r => r.staff_id === swap.requester_staff_id && r.shift_code);

  const byDate = new Map();
  for (const r of existingRows) {
    byDate.set(r.work_date, r);
  }

  const matchedDates = [];
  for (const d of dates) {
    const cell = byDate.get(d);
    if (!cell || !cell.shift_code) continue;
    const cellCode = String(cell.shift_code).trim().toUpperCase();
    if (cellCode !== targetCode) {
      return {
        status: 'CONFLICT',
        conflictDate: d,
        existingShiftCode: cellCode,
        targetShiftCode: targetCode,
        matchedDates
      };
    }
    matchedDates.push(d);
  }

  if (matchedDates.length > 0) {
    return { status: 'ALREADY_MATCHED', matchedDates, targetShiftCode: targetCode };
  }
  return { status: 'EMPTY', matchedDates: [], targetShiftCode: targetCode };
}

function mapRejectionReasonCode(code) {
  if (code === 'EXISTING_CELL_CONFLICT') return 'EXISTING_CELL_CONFLICT';
  if (code === 'SWAP_REQUIRES_MANUAL_REVIEW') return 'SWAP_REQUIRES_MANUAL_REVIEW';
  if (
    code === 'DAILY_RN_OFF_QUOTA_FULL' ||
    code === 'DAILY_PN_OFF_QUOTA_FULL' ||
    code === 'SHIFT_QUOTA_FULL' ||
    code === 'SHIFT_MIN_RN_PROTECTED'
  ) {
    return 'QUOTA_FULL_WAITLIST';
  }
  if (
    code === 'MONTHLY_OFF_QUOTA_EXCEEDED' ||
    code === 'MAX_CONSECUTIVE_OFF_EXCEEDED'
  ) {
    return 'OFF_QUOTA_EXCEEDED';
  }
  return code || 'SAFETY_RULE_BLOCKED';
}

function sortPendingSwapsFifo(swaps = []) {
  return [...swaps].sort((a, b) => {
    const createdAtA = String(a.created_at || '');
    const createdAtB = String(b.created_at || '');
    if (createdAtA !== createdAtB) return createdAtA.localeCompare(createdAtB);
    return String(a.swap_id || '').localeCompare(String(b.swap_id || ''));
  });
}

function getPendingSwapsForUnitMonth(storage, unitId, monthStr) {
  const allSwaps = storage.getSwaps ? storage.getSwaps(unitId) : [];
  const pending = allSwaps.filter(s => {
    if (s.status !== SWAP_STATUS.PENDING) return false;
    const sStart = String(s.requester_date || '').slice(0, 7);
    const sEnd = String(s.requester_end_date || s.requester_date || '').slice(0, 7);
    return sStart === monthStr || sEnd === monthStr;
  });
  return sortPendingSwapsFifo(pending);
}

/**
 * จำลองการอนุมัติ 1 คำขอลงบน Virtual Storage (ไม่แตะต้อง DB จริง)
 */
function tryApplyPendingSwapOnVirtual({ virtualStorage, unit, swap }) {
  if (!swap || swap.status !== SWAP_STATUS.PENDING) {
    return { ok: false, code: 'ALREADY_REVIEWED', message: 'คำขอนี้ไม่ได้อยู่ในสถานะรออนุมัติ' };
  }

  if (swap.request_type === REQUEST_TYPES.SWAP || swap.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) {
    return {
      ok: false,
      code: 'SWAP_REQUIRES_MANUAL_REVIEW',
      message: swap.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT
        ? 'คำขอขึ้นเวรข้ามวอร์ดต้องให้หัวหน้าวอร์ดปลายทางพิจารณาอนุมัติแยกต่างหาก'
        : 'คำขอแลกเวร (SWAP) ต้องให้หัวหน้าพิจารณาแยกต่างหาก'
    };
  }

  const collision = inspectSwapCellCollision({ storage: virtualStorage, swap });
  if (collision.status === 'CONFLICT') {
    return {
      ok: false,
      code: 'EXISTING_CELL_CONFLICT',
      message: `วันที่ ${collision.conflictDate} มี "${collision.existingShiftCode}" จัดไว้บนตารางแล้ว (ห้ามเขียนทับกับคำขอ "${collision.targetShiftCode}")`,
      collision
    };
  }

  const requester = virtualStorage.getStaffById(swap.requester_staff_id);
  if (!requester) {
    return { ok: false, code: 'STAFF_NOT_FOUND', message: 'ไม่พบข้อมูลบุคลากรผู้ยื่นคำขอ' };
  }

  if (swap.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
    const endDate = swap.requester_end_date || swap.requester_date;
    const offCheck = checkOffDaysRules({
      storage: virtualStorage,
      unit,
      staff: requester,
      startDate: swap.requester_date,
      endDate,
      targetShiftCode: swap.requester_shift_code || 'OFF',
      checkQuota: true,
      checkDailyShiftCoverage: false
    });
    if (!offCheck.valid) {
      return { ok: false, code: offCheck.code, message: offCheck.message };
    }
    const capCheck = checkOffPolicyCapOnApprove({
      storage: virtualStorage,
      unit,
      staff: requester,
      startDate: swap.requester_date,
      endDate,
      excludeSwapId: swap.swap_id
    });
    if (!capCheck.valid) {
      return { ok: false, code: capCheck.code, message: capCheck.message };
    }

    const matchedSet = new Set(collision.matchedDates || []);
    const cellsToWrite = offCheck.requestedDates
      .filter(d => !matchedSet.has(d))
      .map(d => ({
        unit_id: swap.unit_id,
        staff_id: swap.requester_staff_id,
        work_date: d,
        shift_code: swap.requester_shift_code || 'OFF',
        duty_role: 'NONE',
        roster_status: 'SWAPPED',
        note: `อนุมัติขอหยุด: ${swap.reason}`
      }));
    if (cellsToWrite.length > 0) {
      virtualStorage.bulkUpsertRoster(cellsToWrite);
    }
  } else if (swap.request_type === REQUEST_TYPES.SHIFT_BOOKING) {
    const ruleCheck = checkSingleAssignmentRules({
      storage: virtualStorage,
      staff: requester,
      workDate: swap.requester_date,
      targetShiftCode: swap.requester_shift_code
    });
    if (!ruleCheck.valid) {
      return { ok: false, code: ruleCheck.code, message: ruleCheck.message };
    }
    const shiftQuotaCheck = checkShiftTotalQuotaRule({
      storage: virtualStorage,
      unit,
      staff: requester,
      workDate: swap.requester_date,
      targetShiftCode: swap.requester_shift_code,
      isOvertime: false
    });
    if (!shiftQuotaCheck.valid) {
      return { ok: false, code: shiftQuotaCheck.code, message: shiftQuotaCheck.message };
    }
    if (collision.status !== 'ALREADY_MATCHED') {
      virtualStorage.upsertRosterCell({
        unit_id: swap.unit_id,
        staff_id: swap.requester_staff_id,
        work_date: swap.requester_date,
        shift_code: swap.requester_shift_code,
        duty_role: 'BEDSIDE',
        roster_status: 'SWAPPED',
        note: `อนุมัติจองเวรล่วงหน้า: ${swap.reason}`
      });
    }
  }

  virtualStorage.updateSwapStatus(swap.swap_id, {
    status: 'APPROVED',
    review_note: SYSTEM_NOTES.PUBLISH_AUTO_APPROVE_NOTE
  });

  return { ok: true, collision };
}

function buildMonthEval(storage, unit, monthStr) {
  const { days, lookbackStartIso } = getMonthDays(monthStr);
  const monthEnd = days[days.length - 1];
  const next3End = addDaysIso(monthEnd, 3);
  const shiftMap = storage.getShiftMap();
  const quotaMap = storage.getMonthlyQuotasMap ? storage.getMonthlyQuotasMap(monthStr) : {};
  const dailyShiftQuotaMap = storage.getDailyShiftQuotasMap
    ? storage.getDailyShiftQuotasMap(unit.unit_id, days[0], monthEnd)
    : {};
  const holidayMap = storage.getHolidaysMap
    ? storage.getHolidaysMap({ startDate: days[0], endDate: monthEnd, activeOnly: true })
    : {};
  const mealGroupMap = storage.getMealGroupsMap ? storage.getMealGroupsMap() : {};
  const compensationPolicy = storage.getCompensationPolicy ? storage.getCompensationPolicy() : {};
  const fairTierPolicy = loadFairTierPolicy(storage);
  const rosterEntries = storage.getRosterRange({
    unitId: unit.unit_id,
    startDate: lookbackStartIso,
    endDate: next3End
  }).filter(r => r.work_date <= monthEnd);
  const { effectiveActiveStaff: staffList } = resolveUnitMonthStaffBundle({
    storage,
    unitId: unit.unit_id,
    days,
    rosterEntries
  });

  return evaluateUnitMonthRoster({
    unit,
    staffList,
    rosterEntries,
    shiftMap,
    monthStr,
    quotaMap,
    dailyShiftQuotaMap,
    holidayMap,
    mealGroupMap,
    compensationPolicy,
    fairTierPolicy,
    shiftHeadcountPolicy: loadShiftHeadcountPolicy(storage)
  });
}

/**
 * จำลองแผนการประกาศตารางเวรพร้อมอนุมัติคำขอค้าง (Dry-Run Preview — ไม่แก้ฐานข้อมูล)
 */
function evaluatePendingPublishPlan({
  storage,
  unit,
  monthStr,
  selectedApproveSwapIds = null
}) {
  if (!unit) throw new Error('ไม่พบข้อมูลหอผู้ป่วย/แผนก');

  const beforeEval = buildMonthEval(storage, unit, monthStr);
  const pendingSwaps = getPendingSwapsForUnitMonth(storage, unit.unit_id, monthStr);
  const selectedSet = Array.isArray(selectedApproveSwapIds)
    ? new Set(selectedApproveSwapIds.map(id => String(id)))
    : null;

  const virtualStorage = createVirtualStorageOverlay(storage);
  const staffMap = {};
  for (const st of (storage.getStaff({ unitId: unit.unit_id, activeOnly: false }) || [])) {
    staffMap[st.staff_id] = st;
  }

  const eligibleItems = [];
  const blockedItems = [];

  for (const sw of pendingSwaps) {
    const reqStaff = staffMap[sw.requester_staff_id] || storage.getStaffById(sw.requester_staff_id);
    const targetStaff = sw.target_staff_id ? (staffMap[sw.target_staff_id] || storage.getStaffById(sw.target_staff_id)) : null;

    const baseItem = {
      swap_id: sw.swap_id,
      request_type: sw.request_type,
      requester_staff_id: sw.requester_staff_id,
      requester_name: reqStaff?.full_name || sw.requester_staff_id,
      requester_staff_type: reqStaff?.staff_type || '',
      target_name: targetStaff?.full_name || null,
      requester_date: sw.requester_date,
      requester_end_date: sw.requester_end_date || sw.requester_date,
      requester_shift_code: sw.requester_shift_code || (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST ? 'OFF' : ''),
      reason: sw.reason || '',
      created_at: sw.created_at || ''
    };

    if (selectedSet && !selectedSet.has(sw.swap_id)) {
      blockedItems.push({
        ...baseItem,
        reason_code: 'DESELECTED_BY_MANAGER',
        reason_th: 'ผู้จัดตารางเลือกไม่รวมรายการนี้'
      });
      continue;
    }

    const outcome = tryApplyPendingSwapOnVirtual({ virtualStorage, unit, swap: sw });
    if (outcome.ok) {
      eligibleItems.push({
        ...baseItem,
        collision_status: outcome.collision?.status || 'EMPTY',
        note_th: outcome.collision?.status === 'ALREADY_MATCHED'
          ? 'ตารางมีกะตรงตามคำขอแล้ว (จะยืนยันอนุมัติคำขอ)'
          : 'พร้อมลงตารางอัตโนมัติ (ในโควตา & ผ่านกฎ)'
      });
    } else {
      blockedItems.push({
        ...baseItem,
        reason_code: mapRejectionReasonCode(outcome.code),
        reason_th: outcome.message || 'ไม่สามารถอนุมัติอัตโนมัติได้'
      });
    }
  }

  const afterEval = buildMonthEval(virtualStorage, unit, monthStr);
  const stdHours = Number(afterEval.standardMonthlyHours || 0);
  const beforeFullHoursCount = (beforeEval.staffStats || []).filter(
    s => Number(s.total_hours || 0) >= Number(s.personal_min_hours ?? stdHours)
  ).length;
  const afterFullHoursCount = (afterEval.staffStats || []).filter(
    s => Number(s.total_hours || 0) >= Number(s.personal_min_hours ?? stdHours)
  ).length;

  const criticalViolationsAfter = (afterEval.violations || []).filter(v => v.severity === 'CRITICAL');

  return {
    unitId: unit.unit_id,
    unitName: unit.unit_name,
    month: monthStr,
    totalPendingCount: pendingSwaps.length,
    eligibleCount: eligibleItems.length,
    blockedCount: blockedItems.length,
    eligibleItems,
    blockedItems,
    safety: {
      beforeCriticalCount: Number(beforeEval.summary?.criticalCount || 0),
      afterCriticalCount: criticalViolationsAfter.length,
      isSafeToPublish: criticalViolationsAfter.length === 0,
      criticalViolations: criticalViolationsAfter
    },
    hoursImpact: {
      standardMonthlyHours: stdHours,
      totalStaffCount: (afterEval.staffStats || []).length,
      beforeFullHoursCount,
      afterFullHoursCount
    },
    defaultRejectReason: SYSTEM_NOTES.PUBLISH_AUTO_REJECT_REASON
  };
}

module.exports = {
  inspectSwapCellCollision,
  evaluatePendingPublishPlan
};
