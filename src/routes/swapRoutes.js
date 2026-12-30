/**
 * Shift Booking, Pre-Off Leave & Peer Swap Routes + Review Decision Engine
 * แยกออกจาก apiRoutes.js ตามสถาปัตยกรรม Modular Domain Routes (100% Backward Compatible)
 */

const {
  SWAP_STATUS,
  ROSTER_STATUS,
  REQUEST_TYPES
} = require('../config/rosterPolicy');
const {
  OFF_CODES,
  computeFifoBookingQueue,
  checkOffPolicyCapOnApprove,
  getPendingBookingsMapForStaff,
  getCurrentThaiDate,
  enumerateDateRange,
  checkShiftTotalQuotaRule,
  checkOffDaysRules,
  checkSingleAssignmentRules,
  validateSwapRequest
} = require('../services/rosterValidator');
const {
  AUTO_APPROVE_ACTOR,
  loadAutoApprovePolicy,
  canSelfCancelSwap,
  evaluateAutoApproveEligibility
} = require('../services/autoApprovePolicyService');
const { inspectSwapCellCollision } = require('../services/publishRosterService');
const {
  getStaffHomeUnitIds,
  checkCrossWardEligibility,
  notifyHomeWardHeadsAfterApproval
} = require('../services/crossWardShiftService');

function createSwapReviewDecisionApplier({ storage, getCurrentAuth, logAudit }) {
  return function applySwapReviewDecision({
    swapId,
    decision,
    reviewedBy,
    reviewNote,
    isAutoApprove = false,
    preserveExistingCellOnConflict = false
  }) {
    const swap = storage.getSwapById(swapId);
    if (!swap) {
      return { ok: false, statusCode: 404, code: 'SWAP_NOT_FOUND', message: 'ไม่พบรายการคำขอ' };
    }
    if (swap.status !== SWAP_STATUS.PENDING) {
      return { ok: false, statusCode: 400, code: 'ALREADY_REVIEWED', message: 'รายการนี้ได้รับการพิจารณาไปแล้ว' };
    }

    const unit = storage.getUnitById(swap.unit_id);

    if (decision === SWAP_STATUS.APPROVED) {
      let collision = null;
      if (preserveExistingCellOnConflict) {
        collision = inspectSwapCellCollision({ storage, swap });
        if (collision.status === 'CONFLICT') {
          return {
            ok: false,
            statusCode: 409,
            code: 'EXISTING_CELL_CONFLICT',
            message: `วันที่ ${collision.conflictDate} มี "${collision.existingShiftCode}" จัดไว้บนตารางแล้ว (ห้ามเขียนทับคำขอ "${collision.targetShiftCode}")`
          };
        }
      }

      if (swap.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
        const requester = storage.getStaffById(swap.requester_staff_id);
        const endDate = swap.requester_end_date || swap.requester_date;
        const offCheck = checkOffDaysRules({
          storage,
          unit,
          staff: requester,
          startDate: swap.requester_date,
          endDate,
          targetShiftCode: swap.requester_shift_code || 'OFF',
          checkQuota: true,
          checkDailyShiftCoverage: false
        });
        if (!offCheck.valid) {
          return { ok: false, statusCode: 409, code: offCheck.code, message: offCheck.message };
        }
        const capCheck = checkOffPolicyCapOnApprove({
          storage,
          unit,
          staff: requester,
          startDate: swap.requester_date,
          endDate,
          excludeSwapId: swap.swap_id
        });
        if (!capCheck.valid) {
          return { ok: false, statusCode: 409, code: capCheck.code, message: capCheck.message };
        }

        const matchedSet = new Set(collision?.matchedDates || []);
        const cells = offCheck.requestedDates
          .filter(d => !preserveExistingCellOnConflict || !matchedSet.has(d))
          .map(d => ({
            unit_id: swap.unit_id,
            staff_id: swap.requester_staff_id,
            work_date: d,
            shift_code: swap.requester_shift_code || 'OFF',
            duty_role: 'NONE',
            roster_status: ROSTER_STATUS.SWAPPED,
            note: `อนุมัติขอหยุด: ${swap.reason}`
          }));
        if (cells.length > 0) {
          storage.bulkUpsertRoster(cells);
        }
      } else if (swap.request_type === REQUEST_TYPES.SHIFT_BOOKING) {
        const requester = storage.getStaffById(swap.requester_staff_id);
        const ruleCheck = checkSingleAssignmentRules({
          storage,
          staff: requester,
          workDate: swap.requester_date,
          targetShiftCode: swap.requester_shift_code
        });
        if (!ruleCheck.valid) {
          return { ok: false, statusCode: 409, code: ruleCheck.code, message: ruleCheck.message };
        }
        const shiftQuotaCheck = checkShiftTotalQuotaRule({
          storage,
          unit,
          staff: requester,
          workDate: swap.requester_date,
          targetShiftCode: swap.requester_shift_code,
          isOvertime: false
        });
        if (!shiftQuotaCheck.valid) {
          return { ok: false, statusCode: 409, code: shiftQuotaCheck.code, message: shiftQuotaCheck.message };
        }
        if (!preserveExistingCellOnConflict || collision?.status !== 'ALREADY_MATCHED') {
          storage.upsertRosterCell({
            unit_id: swap.unit_id,
            staff_id: swap.requester_staff_id,
            work_date: swap.requester_date,
            shift_code: swap.requester_shift_code,
            duty_role: 'BEDSIDE',
            roster_status: ROSTER_STATUS.SWAPPED,
            note: `อนุมัติจองเวรล่วงหน้า: ${swap.reason}`
          });
        }
      } else if (swap.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) {
        const requester = storage.getStaffById(swap.requester_staff_id);
        const crossCheck = checkCrossWardEligibility({
          storage,
          staff: requester,
          targetUnit: unit,
          workDate: swap.requester_date,
          shiftCode: swap.requester_shift_code,
          excludeSwapId: swap.swap_id
        });
        if (!crossCheck.valid) {
          return { ok: false, statusCode: 409, code: crossCheck.code, message: crossCheck.message };
        }
        const homeUnitId = getStaffHomeUnitIds(requester)[0] || '';
        const homeUnitName = homeUnitId ? (storage.getUnitById(homeUnitId)?.unit_name || homeUnitId) : 'ไม่ระบุสังกัด';
        // กติกาโรงพยาบาล: ขึ้นเวรข้ามวอร์ดนับเป็น OT ทุกครั้ง (ot_in_quota = true เพื่อให้เติมกรอบโควตาประจำวันของวอร์ดปลายทางด้วย) และจ่ายงบที่วอร์ดปลายทางตาม Cost Center
        storage.upsertRosterCell({
          unit_id: swap.unit_id,
          staff_id: swap.requester_staff_id,
          work_date: swap.requester_date,
          shift_code: swap.requester_shift_code,
          duty_role: 'BEDSIDE',
          is_overtime: true,
          ot_in_quota: true,
          roster_status: ROSTER_STATUS.SWAPPED,
          note: `ขึ้นเวรข้ามวอร์ด OT (จาก ${homeUnitName})${swap.reason ? `: ${swap.reason}` : ''}`
        });
      } else {
        const requester = storage.getStaffById(swap.requester_staff_id);
        const target = storage.getStaffById(swap.target_staff_id);
        const check = validateSwapRequest({
          requester,
          target,
          requesterDate: swap.requester_date,
          targetDate: swap.target_date,
          storage,
          unit
        });
        if (!check.valid) {
          return { ok: false, statusCode: 409, code: check.code || 'SWAP_CONFLICT', message: check.message };
        }

        if (swap.requester_date === swap.target_date) {
          storage.upsertRosterCell({
            unit_id: swap.unit_id,
            staff_id: requester.staff_id,
            work_date: swap.requester_date,
            shift_code: check.targetOriginalShift,
            roster_status: ROSTER_STATUS.SWAPPED,
            note: `แลกเวรกับ ${target.full_name}`
          });
          storage.upsertRosterCell({
            unit_id: swap.unit_id,
            staff_id: target.staff_id,
            work_date: swap.target_date,
            shift_code: check.requesterOriginalShift,
            roster_status: ROSTER_STATUS.SWAPPED,
            note: `แลกเวรกับ ${requester.full_name}`
          });
        } else {
          storage.upsertRosterCell({
            unit_id: swap.unit_id,
            staff_id: requester.staff_id,
            work_date: swap.requester_date,
            shift_code: 'OFF',
            roster_status: ROSTER_STATUS.SWAPPED
          });
          storage.upsertRosterCell({
            unit_id: swap.unit_id,
            staff_id: requester.staff_id,
            work_date: swap.target_date,
            shift_code: check.targetOriginalShift,
            roster_status: ROSTER_STATUS.SWAPPED,
            note: `ขึ้นแทน ${target.full_name}`
          });
          storage.upsertRosterCell({
            unit_id: swap.unit_id,
            staff_id: target.staff_id,
            work_date: swap.target_date,
            shift_code: 'OFF',
            roster_status: ROSTER_STATUS.SWAPPED
          });
          storage.upsertRosterCell({
            unit_id: swap.unit_id,
            staff_id: target.staff_id,
            work_date: swap.requester_date,
            shift_code: check.requesterOriginalShift,
            roster_status: ROSTER_STATUS.SWAPPED,
            note: `ขึ้นแทน ${requester.full_name}`
          });
        }
      }
    }

    const currentAuth = typeof getCurrentAuth === 'function' ? getCurrentAuth() : null;
    const isApproved = decision === SWAP_STATUS.APPROVED;
    const updated = storage.updateSwapStatus(swapId, {
      status: isApproved ? SWAP_STATUS.APPROVED : SWAP_STATUS.REJECTED,
      reviewed_by: isAutoApprove ? (reviewedBy || AUTO_APPROVE_ACTOR) : (currentAuth?.displayName || reviewedBy || 'หัวหน้าพยาบาล (Head Nurse)'),
      review_note: reviewNote || ''
    });

    logAudit({
      action: isApproved ? 'APPROVE_REQUEST' : 'REJECT_REQUEST',
      actor: updated.reviewed_by,
      unit_id: updated.unit_id,
      detail: `${isApproved ? 'อนุมัติ' : 'ปฏิเสธ'}คำขอ ${updated.swap_id} (${updated.request_type}: ${updated.reason})`
    });
    storage.enqueueNotification({
      event_type: isApproved ? 'SWAP_APPROVED' : 'SWAP_REJECTED',
      channel: 'LINE_OA',
      recipient_staff_id: updated.requester_staff_id,
      unit_id: updated.unit_id,
      title: isApproved ? 'คำขอเวรได้รับการอนุมัติแล้ว' : 'คำขอเวรไม่ได้รับการอนุมัติ',
      message: `คำขอ ${updated.swap_id} (${updated.request_type} วันที่ ${updated.requester_date}) ${isApproved ? 'ได้รับการอนุมัติและลงตารางแล้ว' : `ถูกปฏิเสธ${updated.review_note ? `: ${updated.review_note}` : ''}`}`,
      payload: { swap_id: updated.swap_id, status: updated.status, work_date: updated.requester_date }
    });
    if (isApproved && updated.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) {
      const reqStaff = storage.getStaffById(updated.requester_staff_id);
      if (reqStaff) {
        notifyHomeWardHeadsAfterApproval({
          storage,
          staff: reqStaff,
          targetUnit: unit,
          workDate: updated.requester_date,
          shiftCode: updated.requester_shift_code,
          swapId: updated.swap_id,
          reviewedBy: updated.reviewed_by
        });
      }
    }

    return { ok: true, data: updated };
  };
}

async function handleSwapRoutes(req, res, ctx) {
  const {
    pathname,
    query,
    readJsonBody,
    sendJson,
    storage,
    requireAuth,
    getHeadNurseAllowedUnits,
    getCurrentAuth,
    checkHorizon,
    resolveUnitForStaff,
    applySwapReviewDecision,
    SELF_SERVICE_ROLES,
    MANAGER_ROLES
  } = ctx;

  const currentAuth = getCurrentAuth();

  // 12A. GET / POST /api/swaps
  if (pathname === '/api/swaps') {
    if (req.method === 'GET') {
      if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return true;
      const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
      const staffMap = {};
      for (const staffItem of storage.getStaff()) staffMap[staffItem.staff_id] = staffItem;
      const unitMap = {};
      for (const unitItem of storage.getUnits()) unitMap[unitItem.unit_id] = unitItem;
      const list = storage.getSwaps(query.unitId || null)
        .filter(swapItem => !allowedUnits || allowedUnits.has(swapItem.unit_id))
        .map(swapItem => {
          const reqStaff = staffMap[swapItem.requester_staff_id];
          const homeUnitId = reqStaff ? (getStaffHomeUnitIds(reqStaff)[0] || '') : '';
          return {
            ...swapItem,
            unit_name: unitMap[swapItem.unit_id]?.unit_name || swapItem.unit_id || '-',
            home_unit_id: homeUnitId,
            home_unit_name: homeUnitId ? (unitMap[homeUnitId]?.unit_name || homeUnitId) : '-',
            requester_name: reqStaff?.full_name || swapItem.requester_staff_id,
            requester_type: reqStaff?.staff_type || '',
            requester_ladder: reqStaff?.clinical_ladder || '',
            target_name: swapItem.target_staff_id ? (staffMap[swapItem.target_staff_id]?.full_name || swapItem.target_staff_id) : '-',
            target_type: swapItem.target_staff_id ? (staffMap[swapItem.target_staff_id]?.staff_type || '') : ''
          };
        });
      sendJson(res, 200, { success: true, data: list });
      return true;
    }

    if (req.method === 'POST') {
      if (!requireAuth()) return true;
      const body = await readJsonBody(req);
      const reqType = String(body.request_type || REQUEST_TYPES.SWAP).toUpperCase();
      if (SELF_SERVICE_ROLES.has(currentAuth.rbac_role) && currentAuth.staff_id && body.requester_staff_id !== currentAuth.staff_id) {
        sendJson(res, 403, {
          success: false,
          code: 'FORBIDDEN_SELF_ONLY',
          message: 'สามารถยื่นคำขอได้เฉพาะในชื่อของตนเองเท่านั้น'
        });
        return true;
      }
      const requester = storage.getStaffById(body.requester_staff_id);
      if (!requester) {
        sendJson(res, 400, { success: false, message: 'กรุณาเลือกผู้ยื่นคำขอ' });
        return true;
      }
      const unit = resolveUnitForStaff(requester, body.unit_id);

      const isNurseSelfService = SELF_SERVICE_ROLES.has(currentAuth.rbac_role) || String(body.source || '').toUpperCase() === 'NURSE_PORTAL';
      const todayIso = getCurrentThaiDate();
      const datesToVerify = [body.requester_date, body.requester_end_date, body.target_date].filter(Boolean);
      for (const dt of datesToVerify) {
        if (isNurseSelfService && String(dt).slice(0, 10) < todayIso) {
          sendJson(res, 400, {
            success: false,
            code: 'PAST_DATE_FORBIDDEN',
            message: 'วันที่ผ่านมาแล้วไม่สามารถจองเวร ขอหยุด หรือขอแลกเวรย้อนหลังได้ (กรุณาติดต่อหัวหน้าหอผู้ป่วยหากต้องการแก้ไขข้อมูลย้อนหลัง)'
          });
          return true;
        }
        const horizon = checkHorizon(dt);
        if (!horizon.valid) {
          sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
          return true;
        }
      }

      // โหมดที่ 1: ขอหยุดต่อเนื่อง / วันลาล่วงหน้า (PRE_OFF_REQUEST)
      if (reqType === REQUEST_TYPES.PRE_OFF_REQUEST) {
        if (!body.requester_date) {
          sendJson(res, 400, { success: false, message: 'กรุณาระบุวันที่ต้องการขอหยุด/ลา' });
          return true;
        }
        const endDate = body.requester_end_date || body.requester_date;
        const leaveCode = String(body.requester_shift_code || 'OFF').toUpperCase();
        if (!OFF_CODES.has(leaveCode)) {
          sendJson(res, 400, {
            success: false,
            code: 'INVALID_LEAVE_CODE',
            message: `รหัส "${leaveCode}" ไม่ใช่ประเภทวันหยุดหรือวันลาในฐานข้อมูล Master`
          });
          return true;
        }

        const existingPendingMap = getPendingBookingsMapForStaff({
          storage,
          staffId: requester.staff_id,
          startDate: body.requester_date,
          endDate
        });
        const dupOffDate = Object.keys(existingPendingMap)[0];
        if (dupOffDate) {
          sendJson(res, 400, {
            success: false,
            code: 'DUPLICATE_PENDING_BOOKING',
            message: `${requester.full_name} มีคำขอจองเวร/ขอหยุดวันที่ ${dupOffDate} รอพิจารณาอยู่แล้ว`
          });
          return true;
        }

        const offCheck = checkOffDaysRules({
          storage,
          unit,
          staff: requester,
          startDate: body.requester_date,
          endDate,
          targetShiftCode: leaveCode,
          checkQuota: true,
          checkDailyShiftCoverage: Boolean(body.strict_quota),
          includePendingBookings: true
        });
        if (!offCheck.valid) {
          sendJson(res, 400, { success: false, code: offCheck.code, message: offCheck.message });
          return true;
        }

        const created = storage.createSwapRequest({
          unit_id: unit.unit_id,
          request_type: REQUEST_TYPES.PRE_OFF_REQUEST,
          requester_staff_id: requester.staff_id,
          requester_date: body.requester_date,
          requester_end_date: endDate,
          requester_shift_code: leaveCode,
          reason: body.reason || 'ขอหยุดล่วงหน้า'
        });

        const autoPolicy = loadAutoApprovePolicy(storage);
        const autoElig = evaluateAutoApproveEligibility({
          storage,
          unit,
          requester,
          requestType: REQUEST_TYPES.PRE_OFF_REQUEST,
          startDate: body.requester_date,
          endDate,
          shiftCode: leaveCode,
          excludeSwapId: created.swap_id,
          policy: autoPolicy
        });

        if (autoElig.eligible) {
          const autoOutcome = applySwapReviewDecision({
            swapId: created.swap_id,
            decision: SWAP_STATUS.APPROVED,
            reviewedBy: AUTO_APPROVE_ACTOR,
            reviewNote: autoElig.reason_th,
            isAutoApprove: true
          });
          if (autoOutcome.ok) {
            sendJson(res, 200, {
              success: true,
              autoApproved: true,
              autoApproveInfo: autoElig,
              data: autoOutcome.data,
              queueInfo: null
            });
            return true;
          }
        }

        const fifoAfter = computeFifoBookingQueue({ storage, unit });
        const queueInfo = fifoAfter.bySwapId[created.swap_id] || null;
        storage.addAuditLog({
          action: REQUEST_TYPES.PRE_OFF_REQUEST,
          actor: requester.full_name,
          unit_id: created.unit_id,
          detail: `${requester.full_name} (${requester.staff_type}) ขอหยุด ${leaveCode} วันที่ ${created.requester_date} ถึง ${endDate} (${offCheck.requestedDaysCount} วัน)${queueInfo ? ` [${queueInfo.queue_label}]` : ''}`
        });
        sendJson(res, 200, { success: true, autoApproved: false, autoApproveInfo: autoElig, data: created, queueInfo });
        return true;
      }

      // โหมดที่ 2: ขอจองเวรล่วงหน้า (SHIFT_BOOKING — D หรือ N)
      if (reqType === REQUEST_TYPES.SHIFT_BOOKING) {
        if (!body.requester_date) {
          sendJson(res, 400, { success: false, message: 'กรุณาระบุวันที่ต้องการจองเวร' });
          return true;
        }
        const bookShift = String(body.requester_shift_code || 'D').toUpperCase();
        if (bookShift !== 'D' && bookShift !== 'N') {
          sendJson(res, 400, { success: false, message: 'การจองเวรล่วงหน้ารองรับเฉพาะเวร D (07:00-19:00) หรือ เวร N (19:00-07:00)' });
          return true;
        }

        const existingPendingOnDay = getPendingBookingsMapForStaff({
          storage,
          staffId: requester.staff_id,
          startDate: body.requester_date,
          endDate: body.requester_date
        });
        if (existingPendingOnDay[body.requester_date]) {
          sendJson(res, 400, {
            success: false,
            code: 'DUPLICATE_PENDING_BOOKING',
            message: `${requester.full_name} มีคำขอจองเวร/ขอหยุดวันที่ ${body.requester_date} รอพิจารณาอยู่แล้ว`
          });
          return true;
        }

        const ruleCheck = checkSingleAssignmentRules({
          storage,
          staff: requester,
          workDate: body.requester_date,
          targetShiftCode: bookShift,
          includePendingBookings: true
        });
        if (!ruleCheck.valid) {
          sendJson(res, 400, { success: false, code: ruleCheck.code, message: ruleCheck.message });
          return true;
        }

        if (body.strict_quota) {
          const shiftQuotaCheck = checkShiftTotalQuotaRule({
            storage,
            unit,
            staff: requester,
            workDate: body.requester_date,
            targetShiftCode: bookShift,
            isOvertime: Boolean(body.is_overtime),
            includePendingBookings: true
          });
          if (!shiftQuotaCheck.valid) {
            sendJson(res, 400, {
              success: false,
              code: shiftQuotaCheck.code,
              roleCode: shiftQuotaCheck.roleCode || null,
              message: shiftQuotaCheck.message
            });
            return true;
          }
        }

        const created = storage.createSwapRequest({
          unit_id: unit.unit_id,
          request_type: REQUEST_TYPES.SHIFT_BOOKING,
          requester_staff_id: requester.staff_id,
          requester_date: body.requester_date,
          requester_end_date: body.requester_date,
          requester_shift_code: bookShift,
          reason: body.reason || `ขอจองเวร ${bookShift} ล่วงหน้า`
        });

        const autoPolicy = loadAutoApprovePolicy(storage);
        const autoElig = evaluateAutoApproveEligibility({
          storage,
          unit,
          requester,
          requestType: REQUEST_TYPES.SHIFT_BOOKING,
          startDate: body.requester_date,
          endDate: body.requester_date,
          shiftCode: bookShift,
          excludeSwapId: created.swap_id,
          policy: autoPolicy
        });

        if (autoElig.eligible) {
          const autoOutcome = applySwapReviewDecision({
            swapId: created.swap_id,
            decision: SWAP_STATUS.APPROVED,
            reviewedBy: AUTO_APPROVE_ACTOR,
            reviewNote: autoElig.reason_th,
            isAutoApprove: true
          });
          if (autoOutcome.ok) {
            sendJson(res, 200, {
              success: true,
              autoApproved: true,
              autoApproveInfo: autoElig,
              data: autoOutcome.data,
              queueInfo: null
            });
            return true;
          }
        }

        const fifoAfter = computeFifoBookingQueue({ storage, unit });
        const queueInfo = fifoAfter.bySwapId[created.swap_id] || null;
        storage.addAuditLog({
          action: REQUEST_TYPES.SHIFT_BOOKING,
          actor: requester.full_name,
          unit_id: created.unit_id,
          detail: `${requester.full_name} (${requester.staff_type}) ยื่นจองเวร ${bookShift} ล่วงหน้า วันที่ ${created.requester_date}${queueInfo ? ` [${queueInfo.queue_label}]` : ''}`
        });
        sendJson(res, 200, { success: true, autoApproved: false, autoApproveInfo: autoElig, data: created, queueInfo });
        return true;
      }

      // โหมดที่ 3: ขอขึ้นเวรข้ามวอร์ด (CROSS_WARD_SHIFT — อนุมัติ 1 ชั้นโดยหัวหน้าวอร์ดปลายทาง, ลงปกติไม่นับ OT)
      if (reqType === REQUEST_TYPES.CROSS_WARD_SHIFT) {
        const targetUnitId = String(body.unit_id || body.target_unit_id || '').trim();
        const targetUnit = targetUnitId ? storage.getUnitById(targetUnitId) : null;
        if (!targetUnit) {
          sendJson(res, 400, { success: false, code: 'TARGET_UNIT_NOT_FOUND', message: 'กรุณาระบุหอผู้ป่วย/แผนกปลายทางที่ต้องการขอขึ้นเวรข้ามวอร์ด' });
          return true;
        }
        if (!body.requester_date) {
          sendJson(res, 400, { success: false, message: 'กรุณาระบุวันที่ต้องการขอขึ้นเวรข้ามวอร์ด' });
          return true;
        }
        const crossShift = String(body.requester_shift_code || 'D').toUpperCase();
        const crossCheck = checkCrossWardEligibility({
          storage,
          staff: requester,
          targetUnit,
          workDate: body.requester_date,
          shiftCode: crossShift
        });
        if (!crossCheck.valid) {
          const denyStatus = crossCheck.code === 'CROSS_WARD_LADDER_BLOCKED' || crossCheck.code === 'CROSS_WARD_LADDER_REQUIREMENT_NOT_MET' || crossCheck.code === 'CROSS_WARD_SKILL_REQUIRED' ? 403 : 400;
          sendJson(res, denyStatus, {
            success: false,
            code: crossCheck.code,
            message: crossCheck.message
          });
          return true;
        }

        const homeUnitId = getStaffHomeUnitIds(requester)[0] || '';
        const homeUnitName = homeUnitId ? (storage.getUnitById(homeUnitId)?.unit_name || homeUnitId) : 'ไม่ระบุสังกัด';
        const created = storage.createSwapRequest({
          unit_id: targetUnit.unit_id,
          request_type: REQUEST_TYPES.CROSS_WARD_SHIFT,
          requester_staff_id: requester.staff_id,
          requester_date: body.requester_date,
          requester_end_date: body.requester_date,
          requester_shift_code: crossShift,
          reason: body.reason || `ขอขึ้นเวรข้ามวอร์ดจาก ${homeUnitName}`
        });
        storage.addAuditLog({
          action: REQUEST_TYPES.CROSS_WARD_SHIFT,
          actor: requester.full_name,
          unit_id: targetUnit.unit_id,
          detail: `${requester.full_name} (${requester.staff_type} • จาก ${homeUnitName}) ขอขึ้นเวร ${crossShift} ข้ามวอร์ดที่ ${targetUnit.unit_name} วันที่ ${created.requester_date}`
        });
        sendJson(res, 200, {
          success: true,
          autoApproved: false,
          crossWardMeta: {
            home_unit_id: homeUnitId,
            home_unit_name: homeUnitName,
            target_unit_id: targetUnit.unit_id,
            target_unit_name: targetUnit.unit_name,
            will_replace_home_off: crossCheck.willReplaceHomeOff,
            rest_days_after: crossCheck.restDaysAfter
          },
          data: created
        });
        return true;
      }

      // โหมดที่ 4: ขอแลกเวร (SWAP)
      const target = storage.getStaffById(body.target_staff_id);
      const check = validateSwapRequest({
        requester,
        target,
        requesterDate: body.requester_date,
        targetDate: body.target_date || body.requester_date,
        storage,
        unit
      });
      if (!check.valid) {
        sendJson(res, 400, { success: false, code: check.code || 'SWAP_VALIDATION_FAILED', message: check.message });
        return true;
      }

      const created = storage.createSwapRequest({
        unit_id: unit.unit_id,
        request_type: REQUEST_TYPES.SWAP,
        requester_staff_id: requester.staff_id,
        requester_date: body.requester_date,
        requester_end_date: body.requester_date,
        requester_shift_code: check.requesterOriginalShift,
        target_staff_id: target.staff_id,
        target_date: body.target_date || body.requester_date,
        target_shift_code: check.targetOriginalShift,
        reason: body.reason || 'ขอสลับเวรระหว่างบุคลากรวิชาชีพเดียวกัน'
      });

      storage.addAuditLog({
        action: 'CREATE_SWAP',
        actor: requester.full_name,
        unit_id: created.unit_id,
        detail: `ขอแลกเวร [${requester.staff_type}↔${target.staff_type}]: ${requester.full_name} (${created.requester_date} เวร ${created.requester_shift_code}) ↔ ${target.full_name} (${created.target_date} เวร ${created.target_shift_code})`
      });
      sendJson(res, 200, { success: true, data: created });
      return true;
    }
  }

  // 12B. POST /api/admin/swaps/approve-batch | /api/swaps/auto-allocate (FIFO Batch Approval)
  if (req.method === 'POST' && (pathname === '/api/admin/swaps/approve-batch' || pathname === '/api/swaps/auto-allocate')) {
    const body = await readJsonBody(req);
    const unitId = body.unitId || body.unit_id;
    if (!requireAuth(MANAGER_ROLES, unitId || null)) return true;
    const reviewedBy = currentAuth.displayName || body.reviewed_by || 'หัวหน้าพยาบาล (Mobile Admin)';
    const monthFilter = String(body.month || '').trim();
    const rejectWaitlist = Boolean(body.reject_waitlist);

    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    const pendingSwaps = storage.getSwaps(unitId || null)
      .filter(s => (!allowedUnits || allowedUnits.has(s.unit_id)) && s.status === SWAP_STATUS.PENDING && s.request_type !== REQUEST_TYPES.CROSS_WARD_SHIFT && (!monthFilter || String(s.requester_date || '').startsWith(monthFilter) || String(s.requester_end_date || '').startsWith(monthFilter)))
      .sort((a, b) => {
        const ta = String(a.created_at || '');
        const tb = String(b.created_at || '');
        if (ta !== tb) return ta.localeCompare(tb);
        return String(a.swap_id || '').localeCompare(String(b.swap_id || ''));
      });

    const approvedIds = [];
    const rejectedIds = [];
    const skipped = [];

    for (const swapItem of pendingSwaps) {
      const outcome = applySwapReviewDecision({
        swapId: swapItem.swap_id,
        decision: SWAP_STATUS.APPROVED,
        reviewedBy,
        reviewNote: body.review_note || 'อนุมัติตามลำดับคิวการจอง (FIFO)'
      });
      if (outcome.ok) {
        approvedIds.push(swapItem.swap_id);
      } else if (rejectWaitlist && (outcome.code === 'DAILY_RN_OFF_QUOTA_FULL' || outcome.code === 'DAILY_PN_OFF_QUOTA_FULL' || outcome.code === 'SHIFT_QUOTA_FULL')) {
        const rej = applySwapReviewDecision({
          swapId: swapItem.swap_id,
          decision: SWAP_STATUS.REJECTED,
          reviewedBy,
          reviewNote: `เกินโควตาประจำวัน (คิวสำรอง FIFO): ${outcome.message}`
        });
        if (rej.ok) rejectedIds.push(swapItem.swap_id);
        else skipped.push({ swap_id: swapItem.swap_id, code: outcome.code, message: outcome.message });
      } else {
        skipped.push({ swap_id: swapItem.swap_id, code: outcome.code, message: outcome.message });
      }
    }

    sendJson(res, 200, {
      success: true,
      mode: 'FIFO',
      approvedCount: approvedIds.length,
      rejectedCount: rejectedIds.length,
      skippedCount: skipped.length,
      approvedIds,
      rejectedIds,
      skipped
    });
    return true;
  }

  // 12C. POST /api/swaps/:swapId/review
  const swapReviewMatch = pathname.match(/^\/api\/swaps\/([^/]+)\/review$/);
  if (swapReviewMatch && req.method === 'POST') {
    const swapId = decodeURIComponent(swapReviewMatch[1]);
    const targetSwap = storage.getSwapById(swapId);
    if (!requireAuth(MANAGER_ROLES, targetSwap?.unit_id || null)) return true;
    const body = await readJsonBody(req);
    const decision = String(body.decision || '').toUpperCase();
    if (![SWAP_STATUS.APPROVED, SWAP_STATUS.REJECTED].includes(decision)) {
      sendJson(res, 400, { success: false, message: 'กรุณาระบุการตัดสินใจ APPROVED หรือ REJECTED' });
      return true;
    }
    const outcome = applySwapReviewDecision({
      swapId,
      decision,
      reviewedBy: currentAuth.displayName || body.reviewed_by || 'หัวหน้าพยาบาล (Head Nurse)',
      reviewNote: body.review_note || ''
    });
    if (!outcome.ok) {
      sendJson(res, outcome.statusCode, {
        success: false,
        code: outcome.code,
        message: outcome.message
      });
      return true;
    }
    sendJson(res, 200, { success: true, data: outcome.data });
    return true;
  }

  // 12D. POST /api/swaps/:swapId/cancel
  const swapCancelMatch = pathname.match(/^\/api\/swaps\/([^/]+)\/cancel$/);
  if (swapCancelMatch && req.method === 'POST') {
    if (!requireAuth()) return true;
    const swapId = decodeURIComponent(swapCancelMatch[1]);
    const body = await readJsonBody(req);
    const isSelfService = SELF_SERVICE_ROLES.has(currentAuth.rbac_role);
    if (isSelfService) {
      const requestedBodyStaffId = String(body.staff_id || '').trim();
      if (requestedBodyStaffId && currentAuth.staff_id && requestedBodyStaffId !== currentAuth.staff_id) {
        sendJson(res, 403, {
          success: false,
          code: 'FORBIDDEN_SELF_ONLY',
          message: 'สามารถยกเลิกได้เฉพาะคำขอของตนเองเท่านั้น'
        });
        return true;
      }
    }
    const staffId = isSelfService
      ? String(currentAuth.staff_id || '').trim()
      : String(body.staff_id || currentAuth.staff_id || '').trim();
    const swap = storage.getSwapById(swapId);
    if (!swap) {
      sendJson(res, 404, { success: false, message: 'ไม่พบรายการคำขอที่ต้องการยกเลิก' });
      return true;
    }
    if (!isSelfService && !requireAuth(MANAGER_ROLES, swap.unit_id || null)) {
      return true;
    }
    if (!staffId || swap.requester_staff_id !== staffId) {
      sendJson(res, 403, {
        success: false,
        code: 'NOT_REQUEST_OWNER',
        message: 'สามารถยกเลิกได้เฉพาะคำขอที่ตนเองเป็นผู้ยื่นเท่านั้น'
      });
      return true;
    }
    const autoPolicy = loadAutoApprovePolicy(storage);
    const allowCancelAutoApproved = swap.status === SWAP_STATUS.APPROVED &&
      canSelfCancelSwap({ storage, swap, staffId, policy: autoPolicy });

    if (swap.status !== SWAP_STATUS.PENDING && !allowCancelAutoApproved) {
      sendJson(res, 400, {
        success: false,
        code: 'CANNOT_CANCEL_NON_PENDING',
        message: 'ไม่สามารถยกเลิกคำขอที่ได้รับการพิจารณาไปแล้วได้'
      });
      return true;
    }

    let removedCellsCount = 0;
    if (allowCancelAutoApproved) {
      const targetDates = enumerateDateRange(swap.requester_date, swap.requester_end_date || swap.requester_date);
      const expectedCode = String(swap.requester_shift_code || '').toUpperCase();
      const currentRows = storage.getRosterRange({
        unitId: swap.unit_id,
        startDate: targetDates[0],
        endDate: targetDates[targetDates.length - 1]
      });
      for (const dateIso of targetDates) {
        const cell = currentRows.find(r => r.staff_id === staffId && r.work_date === dateIso);
        if (cell && String(cell.shift_code || '').toUpperCase() === expectedCode && String(cell.roster_status || '').toUpperCase() !== ROSTER_STATUS.PUBLISHED) {
          storage.deleteRosterCell(staffId, dateIso);
          removedCellsCount++;
        }
      }
    }

    const staff = storage.getStaffById(staffId);
    const cancelled = storage.cancelSwapRequest(swapId, staff?.full_name || staffId);
    storage.addAuditLog({
      action: allowCancelAutoApproved ? 'CANCEL_AUTO_APPROVED_REQUEST' : 'CANCEL_REQUEST',
      actor: staff?.full_name || staffId,
      unit_id: swap.unit_id,
      detail: allowCancelAutoApproved
        ? `${staff?.full_name || staffId} ยกเลิกคำขอที่อนุมัติอัตโนมัติ (Draft) ${swap.swap_id} (${swap.request_type} วันที่ ${swap.requester_date}, ล้างตาราง ${removedCellsCount} ช่อง)`
        : `${staff?.full_name || staffId} ยกเลิกคำขอ ${swap.swap_id} (${swap.request_type} วันที่ ${swap.requester_date})`
    });
    sendJson(res, 200, {
      success: true,
      cancelledAutoApproved: allowCancelAutoApproved,
      removedCellsCount,
      data: cancelled
    });
    return true;
  }

  return false;
}

module.exports = {
  createSwapReviewDecisionApplier,
  handleSwapRoutes
};
