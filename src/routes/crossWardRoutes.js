/**
 * Cross-Ward Open Shift API Routes
 * Handles:
 *  - GET /api/cross-ward/policy
 *  - PUT /api/cross-ward/policy
 *  - GET /api/cross-ward/open-shifts?month=YYYY-MM&unitId=ALL&shift=ALL&staffId=...
 */

const {
  loadCrossWardPolicy,
  saveCrossWardPolicy,
  listOpenCrossWardOpportunities
} = require('../services/crossWardShiftService');

async function handleCrossWardRoutes(req, res, ctx) {
  const {
    pathname,
    query,
    readJsonBody,
    sendJson,
    storage,
    requireAuth,
    getHeadNurseAllowedUnits,
    getCurrentAuth,
    getHorizonPolicy,
    getCurrentThaiMonth,
    logAudit,
    ADMIN_ROLES,
    MANAGER_ROLES,
    SELF_SERVICE_ROLES
  } = ctx;

  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;

  // 1. GET /api/cross-ward/policy — อ่านนโยบายกลาง & เกณฑ์สมรรถนะรายวอร์ด
  if (req.method === 'GET' && pathname === '/api/cross-ward/policy') {
    if (!requireAuth()) return true;
    sendJson(res, 200, {
      success: true,
      policy: loadCrossWardPolicy(storage),
      units: storage.getUnits({ includeInactive: false }).map(u => ({
        unit_id: u.unit_id,
        unit_code: u.unit_code,
        unit_name: u.unit_name,
        unit_type: u.unit_type
      }))
    });
    return true;
  }

  // 2. PUT /api/cross-ward/policy — บันทึกนโยบายกลาง (ADMIN/SUPER_ADMIN) หรือเฉพาะแผนกในขอบเขต ABAC (HEAD_NURSE)
  if (req.method === 'PUT' && pathname === '/api/cross-ward/policy') {
    if (!requireAuth(MANAGER_ROLES)) return true;
    const body = await readJsonBody(req);
    const payload = body?.policy && typeof body.policy === 'object' ? body.policy : body;
    const isAdmin = ADMIN_ROLES.has(currentAuth?.rbac_role);
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;

    if (!isAdmin) {
      // HEAD_NURSE ปรับได้เฉพาะ unit_rules ในขอบเขตแผนกของตนเองเท่านั้น
      const currentPol = loadCrossWardPolicy(storage);
      const nextRules = { ...(currentPol.unit_rules || {}) };
      const incomingRules = payload?.unit_rules && typeof payload.unit_rules === 'object' ? payload.unit_rules : {};
      for (const [uid, ruleVal] of Object.entries(incomingRules)) {
        if (allowedUnits && !allowedUnits.has(uid)) {
          sendJson(res, 403, {
            success: false,
            code: 'FORBIDDEN_UNIT_SCOPE',
            message: `บัญชีหัวหน้าแผนกไม่มีสิทธิ์แก้ไขเกณฑ์ขึ้นเวรข้ามวอร์ดของแผนก ${uid}`
          });
          return true;
        }
        nextRules[uid] = ruleVal;
      }
      const saved = saveCrossWardPolicy(storage, { ...currentPol, unit_rules: nextRules });
      logAudit({
        action: 'UPDATE_CROSS_WARD_POLICY',
        unit_id: allowedUnits ? Array.from(allowedUnits)[0] : null,
        detail: 'หัวหน้าแผนกปรับเกณฑ์การรับบุคลากรขึ้นเวรข้ามวอร์ดของแผนกตนเอง'
      });
      sendJson(res, 200, { success: true, policy: saved });
      return true;
    }

    const saved = saveCrossWardPolicy(storage, payload);
    logAudit({
      action: 'UPDATE_CROSS_WARD_POLICY',
      unit_id: null,
      detail: `${saved.enabled ? 'เปิด' : 'ปิด'}ระบบขอขึ้นเวรข้ามวอร์ด (ยกเว้นระดับ: [${saved.blocked_ladders.join(', ') || 'ไม่มี'}], ทับ OFF ต้นสังกัด: ${saved.allow_replace_home_off ? 'ได้' : 'ไม่ได้'}, วันหยุดขั้นต่ำ: ${saved.min_monthly_rest_days} วัน/เดือน)`
    });
    sendJson(res, 200, { success: true, policy: saved });
    return true;
  }

  // 3. GET /api/cross-ward/open-shifts — ดึงรายการเวรว่างข้ามวอร์ดที่ผ่านเกณฑ์ความล้าและสมรรถนะ
  if (req.method === 'GET' && pathname === '/api/cross-ward/open-shifts') {
    if (!requireAuth()) return true;
    const isSelf = SELF_SERVICE_ROLES.has(currentAuth?.rbac_role);
    const requestedStaffId = String(query.staffId || '').trim();
    if (isSelf && requestedStaffId && currentAuth?.staff_id && requestedStaffId !== currentAuth.staff_id) {
      sendJson(res, 403, {
        success: false,
        code: 'FORBIDDEN_SELF_ONLY',
        message: 'สามารถดูรายการเวรว่างข้ามวอร์ดได้เฉพาะสิทธิ์ของตนเองเท่านั้น'
      });
      return true;
    }
    const staffId = isSelf
      ? String(currentAuth?.staff_id || '').trim()
      : String(requestedStaffId || currentAuth?.staff_id || '').trim();
    if (!staffId) {
      sendJson(res, 400, { success: false, message: 'ไม่พบรหัสบุคลากรสำหรับค้นหาเวรว่างข้ามวอร์ด' });
      return true;
    }
    const staff = storage.getStaffById(staffId);
    if (!staff) {
      sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรในระบบ' });
      return true;
    }
    const monthStr = /^\d{4}-\d{2}$/.test(String(query.month || ''))
      ? String(query.month)
      : getCurrentThaiMonth();
    const unitFilterId = String(query.unitId || 'ALL').trim();
    const shiftFilter = String(query.shift || 'ALL').trim().toUpperCase();

    const result = listOpenCrossWardOpportunities({
      storage,
      staff,
      monthStr,
      unitFilterId,
      shiftFilter,
      horizonPolicy: getHorizonPolicy ? getHorizonPolicy() : null
    });

    sendJson(res, 200, {
      success: true,
      ...result
    });
    return true;
  }

  return false;
}

module.exports = {
  handleCrossWardRoutes
};

