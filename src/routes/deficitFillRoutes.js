/**
 * Smart Hour-Deficit & Equitable D:N Balance Auto-Completer Routes
 * Handles:
 *  - GET/PUT /api/roster/deficit-fill/tier-policy
 *  - POST /api/roster/deficit-fill/preview
 *  - POST /api/roster/deficit-fill/apply
 *  - POST /api/roster/deficit-fill/undo
 *
 * หมายเหตุ: ไม่แตะต้อง POST /api/roster/auto-generate (คงสถานะ 410 AUTO_ROSTER_DISABLED เพื่อ Zero-Regression)
 */

const { SYSTEM_NOTES } = require('../config/rosterPolicy');
const {
  savePersistedDayOnlyStaffSet,
  loadFairTierPolicy,
  saveFairTierPolicy,
  previewDeficitAndFairnessFill,
  applyDeficitAndFairnessFill,
  undoDeficitAndFairnessFill
} = require('../services/deficitFairnessFillService');
const { dispatchRouteTable } = require('./routeTable');

async function getFairTierPolicy(req, res, ctx) {
  const { sendJson, storage, requireAuth, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  sendJson(res, 200, { success: true, policy: loadFairTierPolicy(storage) });
  return true;
}

async function updateFairTierPolicy(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  const body = await readJsonBody(req);
  const payload = body?.policy && typeof body.policy === 'object' ? body.policy : body;
  const saved = saveFairTierPolicy(storage, payload);
  const tSummary = (saved.tiers || []).map(t => `${t.min_req}-${t.max_req >= 90 ? '15+' : t.max_req}วัน=${t.target_shifts}เวร`).join(', ');
  logAudit({
    action: 'UPDATE_FAIR_TIER_POLICY',
    detail: `อัปเดตนโยบายขั้นบันไดการขอเวร (${tSummary} • หักวันลา=${saved.deduct_leave_from_min_hours ? 'เปิด' : 'ปิด'} • ปักป้าย OT อัตโนมัติ=${saved.auto_mark_ot_above_min ? 'เปิด' : 'ปิด'})`
  });
  sendJson(res, 200, { success: true, policy: saved });
  return true;
}

async function previewDeficitFill(req, res, ctx) {
  const {
    readJsonBody, sendJson, storage, requireAuth, resolveScopedDefaultUnitId,
    getCurrentAuth, getCurrentThaiMonth, checkHorizon, ADMIN_ROLES, MANAGER_ROLES
  } = ctx;
  const body = await readJsonBody(req);
  const rawUnitId = String(body.unitId || body.unit_id || '').trim();
  const unitId = resolveScopedDefaultUnitId ? resolveScopedDefaultUnitId(rawUnitId) : rawUnitId;
  if (!requireAuth(MANAGER_ROLES, unitId || null)) return true;

  const unit = storage.getUnitById(unitId);
  if (!unit) {
    sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนกที่ระบุ' });
    return true;
  }

  const monthStr = /^\d{4}-\d{2}$/.test(String(body.month || ''))
    ? String(body.month)
    : getCurrentThaiMonth();
  const horizon = checkHorizon(monthStr);
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const canPersistGlobalPolicy = !currentAuth || ADMIN_ROLES.has(currentAuth.rbac_role) || !(currentAuth.abac_unit_scope?.length > 0);

  if (body.persistDayOnly === true && Array.isArray(body.dayOnlyStaffIds) && canPersistGlobalPolicy) {
    savePersistedDayOnlyStaffSet(storage, body.dayOnlyStaffIds);
  }
  if (body.persistTierPolicy === true && body.tierPolicy && typeof body.tierPolicy === 'object' && canPersistGlobalPolicy) {
    saveFairTierPolicy(storage, body.tierPolicy);
  }

  const preview = previewDeficitAndFairnessFill({
    storage,
    unit,
    monthStr,
    targetMode: body.targetMode || 'STANDARD_HOURS',
    maxDnSpread: body.maxDnSpread,
    respectPendingRequests: body.respectPendingRequests !== false,
    dayOnlyStaffIds: Array.isArray(body.dayOnlyStaffIds) ? body.dayOnlyStaffIds : null,
    selectedStaffIds: Array.isArray(body.selectedStaffIds) ? body.selectedStaffIds : null,
    tierPolicy: body.tierPolicy && typeof body.tierPolicy === 'object' ? body.tierPolicy : null,
    autoFitWardQuota: Boolean(body.autoFitWardQuota)
  });

  sendJson(res, 200, { success: true, horizon, canApply: Boolean(horizon.valid), preview });
  return true;
}

async function applyDeficitFill(req, res, ctx) {
  const {
    readJsonBody, sendJson, storage, requireAuth, resolveScopedDefaultUnitId, getCurrentAuth, logAudit,
    getCurrentThaiMonth, checkHorizon, buildFullRosterResponse, ADMIN_ROLES, MANAGER_ROLES
  } = ctx;
  const body = await readJsonBody(req);
  const rawUnitId = String(body.unitId || body.unit_id || '').trim();
  const unitId = resolveScopedDefaultUnitId ? resolveScopedDefaultUnitId(rawUnitId) : rawUnitId;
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

  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const canPersistGlobalPolicy = !currentAuth || ADMIN_ROLES.has(currentAuth.rbac_role) || !(currentAuth.abac_unit_scope?.length > 0);
  if (body.persistTierPolicy === true && body.tierPolicy && typeof body.tierPolicy === 'object' && canPersistGlobalPolicy) {
    saveFairTierPolicy(storage, body.tierPolicy);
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
      selectedStaffIds: Array.isArray(body.selectedStaffIds) ? body.selectedStaffIds : null,
      tierPolicy: body.tierPolicy && typeof body.tierPolicy === 'object' ? body.tierPolicy : null,
      autoFitWardQuota: Boolean(body.autoFitWardQuota)
    });
    placements = computed.deficit_staff.flatMap(st =>
      (st.proposed_shifts || []).map(sh => ({
        staff_id: st.staff_id,
        work_date: sh.work_date,
        shift_code: sh.shift_code,
        is_overtime: Boolean(sh.is_overtime),
        ot_in_quota: Boolean(sh.ot_in_quota),
        custom_start_time: sh.custom_start_time || '',
        custom_end_time: sh.custom_end_time || '',
        assigned_zone: sh.assigned_zone || '',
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
  sendJson(res, 200, { success: true, result, ...refreshed });
  return true;
}

async function undoDeficitFill(req, res, ctx) {
  const {
    readJsonBody, sendJson, storage, requireAuth, resolveScopedDefaultUnitId, logAudit,
    getCurrentThaiMonth, buildFullRosterResponse, MANAGER_ROLES
  } = ctx;
  const body = await readJsonBody(req);
  const rawUnitId = String(body.unitId || body.unit_id || '').trim();
  const unitId = resolveScopedDefaultUnitId ? resolveScopedDefaultUnitId(rawUnitId) : rawUnitId;
  if (!requireAuth(MANAGER_ROLES, unitId || null)) return true;

  const unit = storage.getUnitById(unitId);
  if (!unit) {
    sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนกที่ระบุ' });
    return true;
  }

  const monthStr = /^\d{4}-\d{2}$/.test(String(body.month || ''))
    ? String(body.month)
    : getCurrentThaiMonth();

  const { removedCount } = undoDeficitAndFairnessFill({ storage, unit, monthStr });

  logAudit({
    action: 'UNDO_AUTO_FILL_DEFICIT',
    unit_id: unit.unit_id,
    detail: `ยกเลิกกะที่ระบบเติมอัตโนมัติ (${SYSTEM_NOTES.AUTO_FILL_PREFIX}) เดือน ${monthStr} จำนวน ${removedCount} ช่อง`
  });

  const refreshed = buildFullRosterResponse(unit.unit_id, monthStr);
  sendJson(res, 200, { success: true, removedCount, ...refreshed });
  return true;
}

const DEFICIT_FILL_ROUTES = [
  { method: 'GET', path: '/api/roster/deficit-fill/tier-policy', handler: getFairTierPolicy },
  { method: 'PUT', path: '/api/roster/deficit-fill/tier-policy', handler: updateFairTierPolicy },
  { method: 'POST', path: '/api/roster/deficit-fill/preview', handler: previewDeficitFill },
  { method: 'POST', path: '/api/roster/deficit-fill/apply', handler: applyDeficitFill },
  { method: 'POST', path: '/api/roster/deficit-fill/undo', handler: undoDeficitFill }
];

async function handleDeficitFillRoutes(req, res, ctx) {
  return dispatchRouteTable(DEFICIT_FILL_ROUTES, req, res, ctx);
}

module.exports = { handleDeficitFillRoutes };
