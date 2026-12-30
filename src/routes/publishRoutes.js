/**
 * Publish Roster Routes Module (Clean Architecture)
 * รองรับ:
 *  - POST /api/roster/publish/preview (Dry-Run ประเมินคำขอค้าง FIFO & Safety Gate)
 *  - POST /api/roster/publish         (Smart Publish + Safe Pending Auto-Approval & Collision Guard)
 */

const { REQUEST_TYPES, SYSTEM_NOTES } = require('../config/rosterPolicy');
const { getCurrentThaiMonth } = require('../services/rosterValidator');
const { evaluatePendingPublishPlan } = require('../services/publishRosterService');

async function handlePublishRoutes({
  req,
  res,
  pathname,
  storage,
  readJsonBody,
  sendJson,
  requireAuth,
  MANAGER_ROLES,
  checkHorizon,
  getCurrentAuth,
  applySwapReviewDecision,
  buildFullRosterResponse,
  logAudit
}) {
  if (req.method === 'POST' && pathname === '/api/roster/publish/preview') {
    const body = await readJsonBody(req);
    const unitId = body.unitId;
    if (!requireAuth(MANAGER_ROLES, unitId)) return true;
    const monthStr = body.month || getCurrentThaiMonth();

    const horizon = checkHorizon(monthStr);
    if (!horizon.valid) {
      sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
      return true;
    }

    const unit = storage.getUnitById(unitId);
    if (!unit) {
      sendJson(res, 404, { success: false, code: 'UNIT_NOT_FOUND', message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนก' });
      return true;
    }

    const selectedApproveSwapIds = Array.isArray(body.selectedApproveSwapIds) ? body.selectedApproveSwapIds : null;
    const plan = evaluatePendingPublishPlan({ storage, unit, monthStr, selectedApproveSwapIds });
    sendJson(res, 200, { success: true, ...plan });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/roster/publish') {
    const body = await readJsonBody(req);
    const unitId = body.unitId;
    if (!requireAuth(MANAGER_ROLES, unitId)) return true;
    const monthStr = body.month || getCurrentThaiMonth();

    const horizon = checkHorizon(monthStr);
    if (!horizon.valid) {
      sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
      return true;
    }

    const autoApprovePending = Boolean(body.autoApprovePending);
    let publishSyncSummary = null;

    if (autoApprovePending) {
      const unit = storage.getUnitById(unitId);
      if (!unit) {
        sendJson(res, 404, { success: false, code: 'UNIT_NOT_FOUND', message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนก' });
        return true;
      }

      const selectedApproveSwapIds = Array.isArray(body.selectedApproveSwapIds)
        ? body.selectedApproveSwapIds
        : null;
      const dryRunPlan = evaluatePendingPublishPlan({
        storage,
        unit,
        monthStr,
        selectedApproveSwapIds
      });

      if (!dryRunPlan.safety.isSafeToPublish && !body.forcePublish) {
        sendJson(res, 409, {
          success: false,
          code: 'ROSTER_HAS_CRITICAL_ISSUES',
          message: `ไม่สามารถประกาศตารางเวรได้ พบข้อผิดพลาดระดับวิกฤต ${dryRunPlan.safety.afterCriticalCount} จุด`,
          violations: dryRunPlan.safety.criticalViolations,
          preview: dryRunPlan
        });
        return true;
      }

      const approvedIds = [];
      const rejectedIds = [];
      const skippedItems = [];
      const currentAuth = typeof getCurrentAuth === 'function' ? getCurrentAuth() : null;
      const reviewerName = currentAuth?.displayName || 'หัวหน้าพยาบาล (Head Nurse)';

      for (const item of dryRunPlan.eligibleItems) {
        const outcome = applySwapReviewDecision({
          swapId: item.swap_id,
          decision: 'APPROVED',
          reviewedBy: reviewerName,
          reviewNote: SYSTEM_NOTES.PUBLISH_AUTO_APPROVE_NOTE,
          preserveExistingCellOnConflict: true
        });
        if (outcome.ok) {
          approvedIds.push(item.swap_id);
        } else {
          skippedItems.push({
            swap_id: item.swap_id,
            code: outcome.code || 'APPROVE_SKIPPED',
            message: outcome.message || 'ไม่สามารถอนุมัติคำขอได้'
          });
        }
      }

      const unapprovedAction = String(body.unapprovedAction || 'KEEP_PENDING').toUpperCase();
      if (unapprovedAction === 'REJECT_WITH_REASON') {
        const rejectNote = String(body.rejectReason || SYSTEM_NOTES.PUBLISH_AUTO_REJECT_REASON).trim()
          || SYSTEM_NOTES.PUBLISH_AUTO_REJECT_REASON;
        const includeSwaps = Boolean(body.rejectIncludeSwaps);
        for (const item of dryRunPlan.blockedItems) {
          if (!includeSwaps && item.request_type === REQUEST_TYPES.SWAP) {
            skippedItems.push({
              swap_id: item.swap_id,
              code: 'SWAP_KEPT_PENDING',
              message: 'คงคำขอแลกเวรไว้ให้หัวหน้าพิจารณาแยก'
            });
            continue;
          }
          const rejOutcome = applySwapReviewDecision({
            swapId: item.swap_id,
            decision: 'REJECTED',
            reviewedBy: reviewerName,
            reviewNote: rejectNote
          });
          if (rejOutcome.ok) {
            rejectedIds.push(item.swap_id);
          } else {
            skippedItems.push({
              swap_id: item.swap_id,
              code: rejOutcome.code || 'REJECT_SKIPPED',
              message: rejOutcome.message || 'ไม่สามารถปฏิเสธคำขอได้'
            });
          }
        }
      }

      publishSyncSummary = {
        autoApprovePending: true,
        unapprovedAction,
        approvedCount: approvedIds.length,
        rejectedCount: rejectedIds.length,
        keptPendingCount: Math.max(0, dryRunPlan.totalPendingCount - approvedIds.length - rejectedIds.length),
        approvedIds,
        rejectedIds,
        skippedItems
      };
    }

    const current = buildFullRosterResponse(unitId, monthStr);
    if (!current.evaluation.summary.isSafeToPublish && !body.forcePublish) {
      sendJson(res, 409, {
        success: false,
        code: 'ROSTER_HAS_CRITICAL_ISSUES',
        message: `ไม่สามารถประกาศตารางเวรได้ พบข้อผิดพลาดระดับวิกฤต ${current.evaluation.summary.criticalCount} จุด`,
        violations: current.evaluation.violations.filter(v => v.severity === 'CRITICAL')
      });
      return true;
    }

    const updatedCount = storage.publishUnitMonthRoster(unitId, monthStr);
    const syncDetail = publishSyncSummary
      ? ` • อนุมัติคำขอค้าง ${publishSyncSummary.approvedCount} รายการ` +
        (publishSyncSummary.rejectedCount > 0 ? ` / ปฏิเสธคำขอค้าง ${publishSyncSummary.rejectedCount} รายการ` : '')
      : '';
    logAudit({
      action: 'PUBLISH_ROSTER',
      unit_id: unitId,
      detail: `อนุมัติและประกาศใช้ตารางเวรประจำเดือน ${monthStr} อย่างเป็นทางการ (${updatedCount} รายการ${syncDetail})`
    });
    storage.enqueueNotification({
      event_type: 'ROSTER_PUBLISHED',
      channel: 'LINE_OA',
      unit_id: unitId,
      title: `ประกาศตารางเวรประจำเดือน ${monthStr}`,
      message: `ตารางเวรประจำเดือน ${monthStr} ได้รับการอนุมัติและประกาศใช้อย่างเป็นทางการแล้ว (${updatedCount} รายการ)`,
      payload: { unit_id: unitId, month: monthStr, updatedCount, publishSyncSummary }
    });

    const refreshed = buildFullRosterResponse(unitId, monthStr);
    sendJson(res, 200, { success: true, updatedCount, publishSyncSummary, ...refreshed });
    return true;
  }

  return false;
}

module.exports = {
  handlePublishRoutes
};
