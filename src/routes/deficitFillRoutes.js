/**
 * Smart Hour-Deficit & Equitable D:N Balance Auto-Completer Routes
 * Handles:
 *  - POST /api/roster/deficit-fill/preview
 *  - POST /api/roster/deficit-fill/apply
 *  - POST /api/roster/deficit-fill/undo
 *
 * หมายเหตุ: ไม่แตะต้อง POST /api/roster/auto-generate (คงสถานะ 410 AUTO_ROSTER_DISABLED เพื่อ Zero-Regression)
 */

const { SYSTEM_NOTES } = require('../config/rosterPolicy');
const {
  savePersistedDayOnlyStaffSet,
  previewDeficitAndFairnessFill,
  applyDeficitAndFairnessFill,
  undoDeficitAndFairnessFill
} = require('../services/deficitFairnessFillService');

async function handleDeficitFillRoutes(req, res, ctx) {
  const {
    pathname, readJsonBody, sendJson, storage,
    requireAuth, logAudit, getCurrentThaiMonth,
    checkHorizon, buildFullRosterResponse, MANAGER_ROLES
  } = ctx;

  // 1. POST /api/roster/deficit-fill/preview — จำลองเติมกะสำหรับพยาบาลที่ชั่วโมงไม่ครบเกณฑ์ + เกลี่ย D:N
  if (req.method === 'POST' && pathname === '/api/roster/deficit-fill/preview') {
    const body = await readJsonBody(req);
    const unitId = String(body.unitId || body.unit_id || '').trim();
    if (!requireAuth(MANAGER_ROLES, unitId || null)) return true;

    const unit = storage.getUnitById(unitId) || (!unitId ? storage.getUnits()[0] : null);
    if (!unit) {
      sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนกที่ระบุ' });
      return true;
    }

    const monthStr = /^\d{4}-\d{2}$/.test(String(body.month || ''))
      ? String(body.month)
      : getCurrentThaiMonth();
    const horizon = checkHorizon(monthStr);

    if (body.persistDayOnly === true && Array.isArray(body.dayOnlyStaffIds)) {
      savePersistedDayOnlyStaffSet(storage, body.dayOnlyStaffIds);
    }

    const preview = previewDeficitAndFairnessFill({
      storage,
      unit,
      monthStr,
      targetMode: body.targetMode || 'STANDARD_HOURS',
      maxDnSpread: body.maxDnSpread,
      respectPendingRequests: body.respectPendingRequests !== false,
      dayOnlyStaffIds: Array.isArray(body.dayOnlyStaffIds) ? body.dayOnlyStaffIds : null,
      selectedStaffIds: Array.isArray(body.selectedStaffIds) ? body.selectedStaffIds : null
    });

    sendJson(res, 200, {
      success: true,
      horizon,
      canApply: Boolean(horizon.valid),
      preview
    });
    return true;
  }

  // 2. POST /api/roster/deficit-fill/apply — ยืนยันเติมกะลงตาราง Draft (Zero-Overwrite 100%)
  if (req.method === 'POST' && pathname === '/api/roster/deficit-fill/apply') {
    const body = await readJsonBody(req);
    const unitId = String(body.unitId || body.unit_id || '').trim();
    if (!requireAuth(MANAGER_ROLES, unitId || null)) return true;

    const unit = storage.getUnitById(unitId);
    if (!unit) {
      sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนกที่ระบุ' });
      return true;
    }

    const monthStr = /^\d{4}-\d{2}$/.test(String(body.month || ''))
      ? String(body.month)
      : getCurrentThaiMonth();

    if (!body.allowForce) {
      const horizon = checkHorizon(monthStr);
      if (!horizon.valid) {
        sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
        return true;
      }
    }

    let placements = Array.isArray(body.placements) ? body.placements : null;
    if (!placements) {
      const computed = previewDeficitAndFairnessFill({
        storage,
        unit,
        monthStr,
        targetMode: body.targetMode || 'STANDARD_HOURS',
        maxDnSpread: body.maxDnSpread,
        respectPendingRequests: body.respectPendingRequests !== false,
        dayOnlyStaffIds: Array.isArray(body.dayOnlyStaffIds) ? body.dayOnlyStaffIds : null,
        selectedStaffIds: Array.isArray(body.selectedStaffIds) ? body.selectedStaffIds : null
      });
      placements = computed.deficit_staff.flatMap(st =>
        (st.proposed_shifts || []).map(sh => ({
          staff_id: st.staff_id,
          work_date: sh.work_date,
          shift_code: sh.shift_code,
          reason_th: sh.reason_th
        }))
      );
    }

    const result = applyDeficitAndFairnessFill({
      storage,
      unit,
      monthStr,
      placements,
      dayOnlyStaffIds: Array.isArray(body.dayOnlyStaffIds) ? body.dayOnlyStaffIds : null
    });

    logAudit({
      action: 'AUTO_FILL_DEFICIT_FAIRNESS',
      unit_id: unit.unit_id,
      detail: `เติมกะอัตโนมัติ (ชม.ไม่ครบ & เกลี่ย D:N) เดือน ${monthStr} จำนวน ${result.appliedCount} ช่อง` +
        (result.skippedOccupiedCount > 0 ? ` (ข้ามช่องมีเวรเดิม ${result.skippedOccupiedCount} ช่อง)` : '') +
        (result.skippedRuleConflictCount > 0 ? ` (ข้ามติดกฎความปลอดภัย/โควตา ${result.skippedRuleConflictCount} ช่อง)` : '')
    });

    const refreshed = buildFullRosterResponse(unit.unit_id, monthStr);
    sendJson(res, 200, {
      success: true,
      result,
      ...refreshed
    });
    return true;
  }

  // 3. POST /api/roster/deficit-fill/undo — ยกเลิกเฉพาะช่องเวรที่เติมอัตโนมัติ ([Auto-Fill])
  if (req.method === 'POST' && pathname === '/api/roster/deficit-fill/undo') {
    const body = await readJsonBody(req);
    const unitId = String(body.unitId || body.unit_id || '').trim();
    if (!requireAuth(MANAGER_ROLES, unitId || null)) return true;

    const unit = storage.getUnitById(unitId);
    if (!unit) {
      sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนกที่ระบุ' });
      return true;
    }

    const monthStr = /^\d{4}-\d{2}$/.test(String(body.month || ''))
      ? String(body.month)
      : getCurrentThaiMonth();

    const { removedCount } = undoDeficitAndFairnessFill({
      storage,
      unit,
      monthStr
    });

    logAudit({
      action: 'UNDO_AUTO_FILL_DEFICIT',
      unit_id: unit.unit_id,
      detail: `ยกเลิกกะที่ระบบเติมอัตโนมัติ (${SYSTEM_NOTES.AUTO_FILL_PREFIX}) เดือน ${monthStr} จำนวน ${removedCount} ช่อง`
    });

    const refreshed = buildFullRosterResponse(unit.unit_id, monthStr);
    sendJson(res, 200, {
      success: true,
      removedCount,
      ...refreshed
    });
    return true;
  }

  return false;
}

module.exports = {
  handleDeficitFillRoutes
};
