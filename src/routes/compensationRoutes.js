/**
 * Compensation Master & Meal Allowance Groups Routes
 * Handles:
 *  - GET/PUT /api/compensation-master
 *  - POST /api/compensation-master/apply-hospital-preset
 *  - GET/POST /api/meal-groups
 *  - POST /api/meal-groups/bulk-assign
 *  - PUT/DELETE /api/meal-groups/:groupId
 */

const { DUTY_ROLE_LABELS, SYSTEM_DEFAULTS } = require('../config/rosterPolicy');
const { dispatchRouteTable } = require('./routeTable');

async function getCompensationMaster(req, res, ctx) {
  const { sendJson, storage, requireAuth } = ctx;
  if (!requireAuth()) return true;
  sendJson(res, 200, {
    success: true,
    policy: storage.getCompensationPolicy(),
    shifts: storage.getShifts(),
    allShifts: storage.getShifts({ includeInactive: true }),
    mealGroups: storage.getMealGroups({ includeInactive: true })
  });
  return true;
}

async function updateCompensationMaster(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const body = await readJsonBody(req);
  try {
    const policyPayload = body.policy && typeof body.policy === 'object' ? body.policy : body;
    const updatedPolicy = storage.updateCompensationPolicy(policyPayload);
    if (Array.isArray(body.shifts)) {
      for (const sh of body.shifts) {
        if (!sh || !sh.shift_code) continue;
        storage.updateShiftRates(sh.shift_code, {
          rn_allowance_rate: Number(sh.rn_allowance_rate ?? 0),
          pn_allowance_rate: Number(sh.pn_allowance_rate ?? 0),
          rn_ot_rate: Number(sh.rn_ot_rate ?? 0),
          pn_ot_rate: Number(sh.pn_ot_rate ?? 0)
        });
      }
    }
    logAudit({
      action: 'UPDATE_COMPENSATION_MASTER',
      detail: `อัปเดต Master ค่าตอบแทน (${DUTY_ROLE_LABELS.IN_CHARGE} RN=${updatedPolicy.rn_in_charge_rate} บาท/PN=${updatedPolicy.pn_in_charge_rate} บาท, OTบวกผลัด=${updatedPolicy.ot_stack_shift_allowance ? 'เปิด' : 'ปิด'}, วันหยุด=${updatedPolicy.holiday_pay_mode}, ชม.มาตรฐาน=${updatedPolicy.std_hours_per_day}ชม./วัน)`
    });
    sendJson(res, 200, {
      success: true,
      policy: updatedPolicy,
      shifts: storage.getShifts(),
      allShifts: storage.getShifts({ includeInactive: true }),
      mealGroups: storage.getMealGroups({ includeInactive: true })
    });
    return true;
  } catch (err) {
    sendJson(res, 400, { success: false, message: err.message });
    return true;
  }
}

async function applyHospitalCompensationPreset(req, res, ctx) {
  const { sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  try {
    const preset = SYSTEM_DEFAULTS.HOSPITAL_PRESET_COMPENSATION;
    storage.updateShiftRates('D', preset.shiftD);
    storage.updateShiftRates('N', preset.shiftN);
    const updatedPolicy = storage.updateCompensationPolicy(preset.policy);
    storage.upsertMealGroup({
      group_id: 'MG-STD-HOSP',
      group_name: 'กลุ่มผู้ปฏิบัติงานทั่วไป (RN / PN)',
      day_rate: 40,
      night_rate: 0,
      sort_order: 1,
      description: 'ได้ค่าอาหาร 40 บาท/กะ เฉพาะเวรกลางวัน/กะ D (ทั้งปกติและ OT) • เวรดึก/กะ N = 0 บาท'
    });
    storage.upsertMealGroup({
      group_id: 'MG-HEAD-EXEMPT',
      group_name: 'หัวหน้าหน่วย (ยกเว้นค่าอาหาร)',
      day_rate: 0,
      night_rate: 0,
      sort_order: 2,
      description: 'ตำแหน่งหัวหน้าหน่วย ไม่คำนวณค่าอาหารรายเวร (0 บาท)'
    });
    logAudit({
      action: 'APPLY_HOSPITAL_COMPENSATION_PRESET',
      detail: 'โหลดเรตค่าตอบแทนมาตรฐานโรงพยาบาล (RN: D160/N630/OT1800/IC150 | PN: D100/N380/OT1170 | OT บวกค่าผลัดซ้ำ | คิด OT เฉพาะติ๊ก OT)'
    });
    sendJson(res, 200, {
      success: true,
      policy: updatedPolicy,
      shifts: storage.getShifts(),
      allShifts: storage.getShifts({ includeInactive: true }),
      mealGroups: storage.getMealGroups({ includeInactive: true })
    });
    return true;
  } catch (err) {
    sendJson(res, 400, { success: false, message: err.message });
    return true;
  }
}

async function listMealGroups(req, res, ctx) {
  const { query, sendJson, storage, requireAuth } = ctx;
  if (!requireAuth()) return true;
  const includeInactive = query.includeInactive !== 'false';
  sendJson(res, 200, { success: true, data: storage.getMealGroups({ includeInactive }) });
  return true;
}

async function createMealGroup(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const body = await readJsonBody(req);
  try {
    const saved = storage.upsertMealGroup(body);
    logAudit({
      action: 'UPSERT_MEAL_GROUP',
      detail: `สร้างกลุ่มค่าอาหาร [${saved.group_id}] ${saved.group_name} (D=${saved.day_rate} บาท, N=${saved.night_rate} บาท)`
    });
    sendJson(res, 201, {
      success: true,
      data: saved,
      mealGroups: storage.getMealGroups({ includeInactive: true })
    });
    return true;
  } catch (err) {
    sendJson(res, 400, { success: false, message: err.message });
    return true;
  }
}

async function bulkAssignMealGroup(req, res, ctx) {
  const {
    readJsonBody, sendJson, storage, requireAuth,
    getHeadNurseAllowedUnits, isStaffInAllowedUnits, logAudit, MANAGER_ROLES
  } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  const body = await readJsonBody(req);
  try {
    const staffIds = Array.isArray(body.staff_ids) ? body.staff_ids : [];
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    if (allowedUnits && allowedUnits.size > 0) {
      for (const sid of staffIds) {
        const stRec = storage.getStaffById(String(sid || '').trim());
        if (stRec && !isStaffInAllowedUnits(stRec, allowedUnits)) {
          sendJson(res, 403, {
            success: false,
            code: 'FORBIDDEN_UNIT_SCOPE',
            message: `บัญชีหัวหน้าแผนกไม่มีสิทธิ์กำหนดกลุ่มค่าอาหารให้บุคลากรนอกแผนก (${stRec.full_name || sid})`
          });
          return true;
        }
      }
    }
    const mealGroupId = body.meal_group_id ? String(body.meal_group_id).trim() : null;
    const updatedCount = storage.bulkAssignMealGroup(staffIds, mealGroupId);
    logAudit({
      action: 'BULK_ASSIGN_MEAL_GROUP',
      detail: `กำหนดกลุ่มค่าอาหาร [${mealGroupId || 'ใช้เรตมาตรฐานกลาง'}] ให้บุคลากร ${updatedCount} คน`
    });
    sendJson(res, 200, {
      success: true,
      updatedCount,
      mealGroups: storage.getMealGroups({ includeInactive: true })
    });
    return true;
  } catch (err) {
    sendJson(res, 400, { success: false, message: err.message });
    return true;
  }
}

async function updateMealGroup(req, res, ctx, match) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  const groupId = decodeURIComponent(match[1]);
  if (!requireAuth(ADMIN_ROLES)) return true;
  const body = await readJsonBody(req);
  try {
    const saved = storage.upsertMealGroup({ ...body, group_id: groupId });
    logAudit({
      action: 'UPSERT_MEAL_GROUP',
      detail: `แก้ไขกลุ่มค่าอาหาร [${saved.group_id}] ${saved.group_name} (D=${saved.day_rate} บาท, N=${saved.night_rate} บาท)`
    });
    sendJson(res, 200, {
      success: true,
      data: saved,
      mealGroups: storage.getMealGroups({ includeInactive: true })
    });
    return true;
  } catch (err) {
    sendJson(res, 400, { success: false, message: err.message });
    return true;
  }
}

async function deleteMealGroup(req, res, ctx, match) {
  const { sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  const groupId = decodeURIComponent(match[1]);
  if (!requireAuth(ADMIN_ROLES)) return true;
  const deleted = storage.deleteMealGroup(groupId);
  if (!deleted) {
    sendJson(res, 404, { success: false, message: 'ไม่พบกลุ่มค่าอาหารที่ต้องการลบ' });
    return true;
  }
  logAudit({
    action: 'DELETE_MEAL_GROUP',
    detail: `ลบกลุ่มค่าอาหาร [${groupId}] (บุคลากรในกลุ่มถูกปรับกลับเป็นเรตมาตรฐานกลาง)`
  });
  sendJson(res, 200, {
    success: true,
    mealGroups: storage.getMealGroups({ includeInactive: true })
  });
  return true;
}

const COMPENSATION_ROUTES = [
  { method: 'GET', path: '/api/compensation-master', handler: getCompensationMaster },
  { method: 'PUT', path: '/api/compensation-master', handler: updateCompensationMaster },
  { method: 'POST', path: '/api/compensation-master/apply-hospital-preset', handler: applyHospitalCompensationPreset },
  { method: 'GET', path: '/api/meal-groups', handler: listMealGroups },
  { method: 'POST', path: '/api/meal-groups', handler: createMealGroup },
  { method: 'POST', path: '/api/meal-groups/bulk-assign', handler: bulkAssignMealGroup },
  { method: 'PUT', pattern: /^\/api\/meal-groups\/([^/]+)$/, handler: updateMealGroup },
  { method: 'DELETE', pattern: /^\/api\/meal-groups\/([^/]+)$/, handler: deleteMealGroup }
];

async function handleCompensationRoutes(req, res, ctx) {
  return dispatchRouteTable(COMPENSATION_ROUTES, req, res, ctx);
}

module.exports = { handleCompensationRoutes };
