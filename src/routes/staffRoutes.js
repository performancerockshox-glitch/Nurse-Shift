/**
 * Staff Directory & Quota Management API Routes
 * Handles:
 *  - POST       /api/quotas/adjust
 *  - POST       /api/quotas/shift-adjust
 *  - GET / POST /api/staff
 *  - GET        /api/staff/template
 *  - GET        /api/staff/export
 *  - POST       /api/staff/import/preview
 *  - POST       /api/staff/import/commit
 *  - PUT        /api/staff/:id
 */

const { DUTY_ROLE_LABELS, RULES, RBAC_ROLES, isSuperAdminRole } = require('../config/rosterPolicy');
const {
  generateStaffTemplate,
  generateStaffExport,
  previewStaffImport,
  commitStaffImport
} = require('../services/staffImportExportService');
const { dispatchRouteTable } = require('./routeTable');

function findDuplicateEmployeeCode(storage, employeeCode, excludeStaffId = null) {
  const normalized = String(employeeCode || '').trim().toUpperCase();
  if (!normalized) return null;
  return storage.getStaff({ activeOnly: false }).find(
    s => String(s.employee_code || '').trim().toUpperCase() === normalized && s.staff_id !== excludeStaffId
  ) || null;
}

async function adjustOffQuota(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, getCurrentThaiMonth, buildFullRosterResponse, ADMIN_ROLES, MANAGER_ROLES } = ctx;
  const body = await readJsonBody(req);
  const monthStr = body.month || getCurrentThaiMonth();
  const unitId = body.unit_id || storage.getUnits()[0]?.unit_id;
  if (!requireAuth(MANAGER_ROLES, unitId)) return true;

  if (body.sync_from_shift_quota && unitId) {
    const prePayload = buildFullRosterResponse(unitId, monthStr);
    const cap = prePayload.evaluation.monthlyCapacityBalance;
    const syncedRnQuota = cap.rnStaffCount > 0
      ? cap.recommendedRnOffQuota
      : Number(prePayload.unit.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA);
    const syncedPnQuota = cap.pnStaffCount > 0
      ? cap.recommendedPnOffQuota
      : Number(prePayload.unit.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA);
    const staffInUnit = storage.getStaff({ unitId, activeOnly: true });
    const results = [];
    for (const st of staffInUnit) {
      const qTarget = st.staff_type === 'RN' ? syncedRnQuota : syncedPnQuota;
      results.push(storage.adjustStaffMonthlyOffQuota(st.staff_id, monthStr, { exactQuota: qTarget }));
    }
    logAudit({
      action: 'SYNC_OFF_QUOTA_WITH_SHIFTS',
      unit_id: unitId,
      detail: `ซิงก์โควตาการหยุดรายเดือน ${monthStr} แยกสายวิชาชีพตามโควตากะ ➔ RN คนละ ${syncedRnQuota} วัน | PN คนละ ${syncedPnQuota} วัน`
    });
    const payload = buildFullRosterResponse(unitId, monthStr);
    sendJson(res, 200, { success: true, syncedQuota: syncedRnQuota, syncedRnQuota, syncedPnQuota, adjusted: results, ...payload });
    return true;
  }

  if (body.apply_all_staff) {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const results = storage.getStaff({ activeOnly: true }).map(st =>
      storage.adjustStaffMonthlyOffQuota(st.staff_id, monthStr, { delta: body.delta, exactQuota: body.exact_quota })
    );
    logAudit({
      action: 'ADJUST_ALL_STAFF_OFF_QUOTA',
      unit_id: unitId || 'ALL',
      detail: `ปรับโควตาวันหยุดบุคลากรทุกคนในระบบประจำเดือน ${monthStr} จำนวน ${results.length} คน (${body.delta !== undefined ? (body.delta >= 0 ? `+${body.delta}` : body.delta) : `กำหนดเป็น ${body.exact_quota}`} วัน)`
    });
    sendJson(res, 200, { success: true, adjusted: results, ...buildFullRosterResponse(unitId, monthStr) });
    return true;
  }

  if (body.apply_all_in_unit && unitId) {
    const results = storage.getStaff({ unitId, activeOnly: true }).map(st =>
      storage.adjustStaffMonthlyOffQuota(st.staff_id, monthStr, { delta: body.delta, exactQuota: body.exact_quota })
    );
    logAudit({
      action: 'ADJUST_UNIT_OFF_QUOTA',
      unit_id: unitId,
      detail: `ปรับโควตาวันหยุดทั้งแผนกประจำเดือน ${monthStr} (${body.delta !== undefined ? (body.delta >= 0 ? `+${body.delta}` : body.delta) : `กำหนดเป็น ${body.exact_quota}`} วัน)`
    });
    sendJson(res, 200, { success: true, adjusted: results, ...buildFullRosterResponse(unitId, monthStr) });
    return true;
  }

  const staff = storage.getStaffById(body.staff_id);
  if (!staff) {
    sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรที่ต้องการปรับโควตา' });
    return true;
  }
  if (!requireAuth(MANAGER_ROLES, staff.primary_unit_id || unitId || null)) return true;

  const result = storage.adjustStaffMonthlyOffQuota(staff.staff_id, monthStr, { delta: body.delta, exactQuota: body.exact_quota });
  logAudit({
    action: 'ADJUST_OFF_QUOTA',
    unit_id: unitId || staff.primary_unit_id,
    detail: `ปรับโควตาการหยุดของ ${staff.full_name} (${staff.staff_type}) เดือน ${monthStr}: ${result.previous_quota} ➔ ${result.off_quota} วัน`
  });
  sendJson(res, 200, { success: true, quotaResult: result, ...buildFullRosterResponse(unitId || staff.primary_unit_id, monthStr) });
  return true;
}

async function adjustShiftQuota(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, getCurrentThaiMonth, checkHorizon, buildFullRosterResponse, MANAGER_ROLES } = ctx;
  const body = await readJsonBody(req);
  const unitId = body.unit_id || storage.getUnits()[0]?.unit_id;
  if (!requireAuth(MANAGER_ROLES, unitId)) return true;
  const unit = storage.getUnitById(unitId);
  if (!unit) {
    sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลแผนกที่ต้องการปรับโควตากะ' });
    return true;
  }

  if (body.work_date) {
    const horizon = checkHorizon(body.work_date);
    if (!horizon.valid) {
      sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
      return true;
    }
    const dailyResult = storage.adjustDailyShiftQuota(unitId, body.work_date, {
      target: body.target || body.shift_code || 'D',
      delta: body.delta,
      exactQuota: body.exact_quota,
      resetOverride: Boolean(body.reset_override)
    });
    logAudit({
      action: 'ADJUST_DAILY_SHIFT_QUOTA',
      unit_id: unitId,
      detail: dailyResult.reset
        ? `รีเซ็ตโควตากะ/โควตาหยุดวันที่ ${body.work_date} กลับเป็นค่ามาตรฐานแผนก`
        : `ปรับโควตา [${dailyResult.target}] เฉพาะวันที่ ${body.work_date}: ${dailyResult.previous_quota} ➔ ${dailyResult.new_quota} คน`
    });
    const monthStr = body.month || String(body.work_date).slice(0, 7);
    sendJson(res, 200, { success: true, dailyQuotaResult: dailyResult, ...buildFullRosterResponse(unitId, monthStr) });
    return true;
  }

  const targetCode = String(body.target || body.shift_code || 'D').toUpperCase();
  const allowedUnitTargets = new Set([
    'D', 'N',
    'RN_D', 'RN_D_MIN', 'RN_D_MAX',
    'PN_D', 'PN_D_MIN', 'PN_D_MAX',
    'RN_N', 'RN_N_MIN', 'RN_N_MAX',
    'PN_N', 'PN_N_MIN', 'PN_N_MAX'
  ]);
  if (!allowedUnitTargets.has(targetCode)) {
    sendJson(res, 400, { success: false, message: `รหัสเป้าหมายโควตากะไม่ถูกต้อง (${targetCode})` });
    return true;
  }
  const shiftResult = storage.adjustUnitShiftQuota(unitId, {
    target: targetCode,
    shiftCode: targetCode,
    delta: body.delta,
    exactQuota: body.exact_quota
  });
  logAudit({
    action: 'ADJUST_UNIT_SHIFT_QUOTA',
    unit_id: unitId,
    detail: `ปรับโควตากะ [${targetCode}] มาตรฐานแผนก ${unit.unit_name}: ${shiftResult.previous_quota} ➔ ${shiftResult.shift_quota} คน/กะ`
  });
  const monthStr = body.month || getCurrentThaiMonth();
  sendJson(res, 200, { success: true, shiftQuotaResult: shiftResult, ...buildFullRosterResponse(unitId, monthStr) });
  return true;
}

async function listStaff(req, res, ctx) {
  const { query, sendJson, storage, requireAuth, getHeadNurseAllowedUnits, isStaffInAllowedUnits, enrichStaffWithAuth, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return true;
  const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
  const data = storage.getStaff({
    unitId: query.unitId || null,
    staffType: query.staffType || null,
    includeFloat: query.includeFloat === 'true',
    activeOnly: query.activeOnly === 'true'
  })
    .filter(s => !allowedUnits || isStaffInAllowedUnits(s, allowedUnits))
    .map(enrichStaffWithAuth);
  sendJson(res, 200, { success: true, data });
  return true;
}

async function createStaff(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, getHeadNurseAllowedUnits, logAudit, getCurrentAuth, enrichStaffWithAuth, ADMIN_ROLES, MANAGER_ROLES } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const body = await readJsonBody(req);
  const nextPrimaryUnitId = String(body.primary_unit_id || '').trim();
  if (!requireAuth(MANAGER_ROLES, nextPrimaryUnitId || null)) return true;
  const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
  if (nextPrimaryUnitId && !storage.getUnitById(nextPrimaryUnitId)) {
    sendJson(res, 400, { success: false, code: 'INVALID_PRIMARY_UNIT', message: `ไม่พบหอผู้ป่วย/แผนกต้นสังกัด "${nextPrimaryUnitId}" ในระบบ` });
    return true;
  }
  if (nextPrimaryUnitId && allowedUnits && !allowedUnits.has(nextPrimaryUnitId)) {
    sendJson(res, 403, { success: false, code: 'FORBIDDEN_UNIT_SCOPE', message: `ไม่มีสิทธิ์กำหนดสังกัดไปยังแผนก ${nextPrimaryUnitId} นอกความรับผิดชอบ` });
    return true;
  }
  if (!body.first_name || !body.last_name) {
    sendJson(res, 400, { success: false, message: 'กรุณากรอกชื่อและนามสกุลบุคลากร' });
    return true;
  }
  const incomingType = String(body.staff_type || 'RN').toUpperCase();
  const requestedRole = String(body.rbac_role || body.system_role || (incomingType === 'PN' ? 'PN' : 'RN')).toUpperCase();
  if (requestedRole === RBAC_ROLES.SUPER_ADMIN && !isSuperAdminRole(currentAuth)) {
    sendJson(res, 403, { success: false, code: 'FORBIDDEN_ROLE', message: 'เฉพาะ SUPER_ADMIN เท่านั้นที่กำหนดสิทธิ์ SUPER_ADMIN ได้' });
    return true;
  }
  if (requestedRole === RBAC_ROLES.ADMIN && !ADMIN_ROLES.has(currentAuth.rbac_role)) {
    sendJson(res, 403, { success: false, code: 'FORBIDDEN_ROLE', message: 'เฉพาะ ADMIN / SUPER_ADMIN เท่านั้นที่กำหนดสิทธิ์ ADMIN ได้' });
    return true;
  }
  if (body.username) {
    const dupAuth = storage.getUserAuthByUsername(String(body.username).trim().toLowerCase());
    if (dupAuth && dupAuth.staff_id && dupAuth.staff_id !== body.staff_id && dupAuth.auth_id !== body.auth_id) {
      sendJson(res, 409, { success: false, code: 'USERNAME_TAKEN', message: `Username "${body.username}" ถูกใช้งานโดยบัญชีอื่นแล้ว` });
      return true;
    }
  }
  const dupEmpCreate = findDuplicateEmployeeCode(storage, body.employee_code, body.staff_id || null);
  if (dupEmpCreate) {
    sendJson(res, 409, {
      success: false,
      code: 'EMPLOYEE_CODE_TAKEN',
      message: `รหัสพนักงาน (SAP ID) "${String(body.employee_code).trim()}" ถูกใช้งานโดย ${dupEmpCreate.full_name || dupEmpCreate.staff_id} (${dupEmpCreate.staff_id}) แล้ว`
    });
    return true;
  }
  if (incomingType === 'PN' && Boolean(body.is_in_charge)) {
    sendJson(res, 400, {
      success: false,
      code: 'PN_CANNOT_BE_IN_CHARGE',
      message: `ไม่อนุญาตให้ตั้งผู้ช่วยพยาบาล (PN) เป็น${DUTY_ROLE_LABELS.IN_CHARGE} ต้องเป็นพยาบาลวิชาชีพ (RN) เท่านั้น`
    });
    return true;
  }
  const hasExplicitEmptyLicense = Object.prototype.hasOwnProperty.call(body, 'license_no') && !String(body.license_no || '').trim();
  if (incomingType === 'RN' && hasExplicitEmptyLicense) {
    sendJson(res, 400, { success: false, message: 'พยาบาลวิชาชีพ (RN) ต้องระบุเลขใบประกอบวิชาชีพสภาการพยาบาล' });
    return true;
  }
  const resolvedStatus = body.is_active !== undefined
    ? (Boolean(body.is_active) ? 'ACTIVE' : 'INACTIVE')
    : String(body.status || 'ACTIVE').toUpperCase();
  const saved = storage.upsertStaff({ ...body, primary_unit_id: nextPrimaryUnitId, status: resolvedStatus });
  const unitLabel = saved.primary_unit_id ? ` | สังกัด ${storage.getUnitById(saved.primary_unit_id)?.unit_name || saved.primary_unit_id}` : '';
  logAudit({
    action: 'UPSERT_STAFF',
    unit_id: saved.primary_unit_id,
    detail: `บันทึกบุคลากร [${saved.staff_type}] ${saved.full_name} (${saved.staff_id} | ระดับ ${saved.clinical_ladder}${saved.is_in_charge ? ` | ⭐ ${DUTY_ROLE_LABELS.IN_CHARGE}` : ''}${unitLabel} | ${saved.status})`
  });
  sendJson(res, 200, { success: true, data: enrichStaffWithAuth(saved) });
  return true;
}

async function downloadStaffTemplate(req, res, ctx) {
  const { query, storage, requireAuth, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  const format = String(query.format || 'xlsx').toLowerCase() === 'csv' ? 'csv' : 'xlsx';
  const out = generateStaffTemplate({ storage, format });
  res.writeHead(200, {
    'Content-Type': out.contentType,
    'Content-Disposition': `attachment; filename="${out.filename}"; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
    'Cache-Control': 'no-store'
  });
  res.end(out.buffer);
  return true;
}

async function exportStaffDirectory(req, res, ctx) {
  const { query, storage, requireAuth, getHeadNurseAllowedUnits, logAudit, enrichStaffWithAuth, MANAGER_ROLES } = ctx;
  let scopeUnitId = query.unitId ? String(query.unitId).trim() : null;
  if (!requireAuth(MANAGER_ROLES, scopeUnitId)) return true;
  const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
  if (!scopeUnitId && allowedUnits && allowedUnits.size > 0) {
    scopeUnitId = Array.from(allowedUnits)[0];
  }
  const format = String(query.format || 'xlsx').toLowerCase() === 'csv' ? 'csv' : 'xlsx';
  const out = generateStaffExport({
    storage,
    enrichStaffWithAuth,
    unitId: scopeUnitId,
    staffType: query.staffType ? String(query.staffType).trim().toUpperCase() : null,
    activeOnly: query.activeOnly === 'true',
    format
  });
  logAudit({
    action: 'EXPORT_STAFF',
    unit_id: scopeUnitId || 'ALL',
    detail: `ส่งออกทะเบียนบุคลากร (${out.rowCount} รายการ | รูปแบบ ${format.toUpperCase()})`
  });
  res.writeHead(200, {
    'Content-Type': out.contentType,
    'Content-Disposition': `attachment; filename="${out.filename}"; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
    'Cache-Control': 'no-store'
  });
  res.end(out.buffer);
  return true;
}

async function previewStaffImportFile(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, getCurrentAuth, MANAGER_ROLES } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const body = await readJsonBody(req);
  const fallbackUnitId = String(body.fallbackUnitId || body.fallback_unit_id || '').trim();
  if (!requireAuth(MANAGER_ROLES, fallbackUnitId || null)) return true;
  const rawB64 = String(body.fileBase64 || body.file_base64 || '').trim();
  if (!rawB64) {
    sendJson(res, 400, { success: false, message: 'กรุณาเลือกไฟล์ .xlsx หรือ .csv ที่ต้องการนำเข้า' });
    return true;
  }
  try {
    const cleanedB64 = rawB64.includes(',') ? rawB64.split(',').pop() : rawB64;
    const buf = Buffer.from(cleanedB64, 'base64');
    const preview = previewStaffImport({
      storage,
      buffer: buf,
      filename: String(body.filename || 'staff_import.xlsx'),
      mode: body.mode || 'UPSERT',
      fallbackUnitId,
      defaultPin: body.defaultPin || body.default_pin || '',
      actorRole: currentAuth?.rbac_role || 'ADMIN'
    });
    sendJson(res, 200, { success: true, preview });
  } catch (err) {
    sendJson(res, 400, { success: false, message: err.message || 'ไม่สามารถอ่านไฟล์นำเข้าได้' });
  }
  return true;
}

async function commitStaffImportFile(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, getHeadNurseAllowedUnits, logAudit, getCurrentAuth, enrichStaffWithAuth, MANAGER_ROLES } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const body = await readJsonBody(req);
  const fallbackUnitId = String(body.fallbackUnitId || body.fallback_unit_id || '').trim();
  if (!requireAuth(MANAGER_ROLES, fallbackUnitId || null)) return true;
  const rawB64 = String(body.fileBase64 || body.file_base64 || '').trim();
  if (!rawB64) {
    sendJson(res, 400, { success: false, message: 'ไม่พบไฟล์สำหรับนำเข้าข้อมูลบุคลากร' });
    return true;
  }
  try {
    const cleanedB64 = rawB64.includes(',') ? rawB64.split(',').pop() : rawB64;
    const buf = Buffer.from(cleanedB64, 'base64');
    const preview = previewStaffImport({
      storage,
      buffer: buf,
      filename: String(body.filename || 'staff_import.xlsx'),
      mode: body.mode || 'UPSERT',
      fallbackUnitId,
      defaultPin: body.defaultPin || body.default_pin || '',
      actorRole: currentAuth?.rbac_role || 'ADMIN'
    });
    if (preview.summary.readyToCommit === 0) {
      sendJson(res, 400, {
        success: false,
        message: 'ไม่มีรายการที่พร้อมนำเข้า (อาจมีข้อผิดพลาดทั้งหมดหรือข้ามทั้งหมด)',
        preview
      });
      return true;
    }
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    if (allowedUnits && allowedUnits.size > 0) {
      const outOfScopeRow = (preview.rows || []).find(r =>
        (r.status === 'CREATE' || r.status === 'UPDATE') &&
        r.normalized?.primary_unit_id &&
        !allowedUnits.has(r.normalized.primary_unit_id)
      );
      if (outOfScopeRow) {
        sendJson(res, 403, {
          success: false,
          code: 'FORBIDDEN_UNIT_SCOPE',
          message: `บัญชีหัวหน้าแผนกไม่มีสิทธิ์นำเข้าบุคลากรไปยังแผนก ${outOfScopeRow.normalized.primary_unit_id}`
        });
        return true;
      }
    }
    const result = commitStaffImport({ storage, previewResult: preview, enrichStaffWithAuth });
    logAudit({
      action: 'IMPORT_STAFF_BATCH',
      unit_id: fallbackUnitId || 'ALL',
      detail: `นำเข้าข้อมูลบุคลากรจากไฟล์ ${preview.filename} (เพิ่มใหม่ ${result.createdCount} คน • อัปเดต ${result.updatedCount} คน • ข้าม ${result.skippedCount} คน • ผิดพลาด ${result.failedCount} คน)`
    });
    sendJson(res, 200, { success: true, result, summary: preview.summary });
  } catch (err) {
    sendJson(res, 400, { success: false, message: err.message || 'นำเข้าข้อมูลบุคลากรไม่สำเร็จ' });
  }
  return true;
}

async function updateStaff(req, res, ctx, match) {
  const { readJsonBody, sendJson, storage, requireAuth, getHeadNurseAllowedUnits, logAudit, getCurrentAuth, enrichStaffWithAuth, ADMIN_ROLES, MANAGER_ROLES } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const staffId = decodeURIComponent(match[1]);
  const body = await readJsonBody(req);
  const existingStaff = storage.getStaffById(staffId);
  if (!existingStaff) {
    sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรที่ต้องการแก้ไข' });
    return true;
  }
  const existingPrimaryForAuth = existingStaff.primary_unit_id
    || (Array.isArray(existingStaff.assigned_units) ? existingStaff.assigned_units[0] : '')
    || null;
  if (!requireAuth(MANAGER_ROLES, existingPrimaryForAuth)) return true;
  const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
  const hasPrimaryUnitProp = Object.prototype.hasOwnProperty.call(body, 'primary_unit_id');
  const prevPrimaryUnitId = String(existingStaff.primary_unit_id || '').trim();
  const nextPrimaryUnitId = hasPrimaryUnitProp ? String(body.primary_unit_id || '').trim() : prevPrimaryUnitId;
  if (hasPrimaryUnitProp && nextPrimaryUnitId && !storage.getUnitById(nextPrimaryUnitId)) {
    sendJson(res, 400, { success: false, code: 'INVALID_PRIMARY_UNIT', message: `ไม่พบหอผู้ป่วย/แผนกต้นสังกัด "${nextPrimaryUnitId}" ในระบบ` });
    return true;
  }
  if (hasPrimaryUnitProp && allowedUnits && nextPrimaryUnitId && !allowedUnits.has(nextPrimaryUnitId)) {
    sendJson(res, 403, { success: false, code: 'FORBIDDEN_UNIT_SCOPE', message: `ไม่มีสิทธิ์ย้ายบุคลากรไปยังแผนก ${nextPrimaryUnitId} นอกความรับผิดชอบ` });
    return true;
  }
  if (body.remove_previous_primary_unit === true && allowedUnits) {
    const prevToRemove = String(body.previous_primary_unit_id || prevPrimaryUnitId || '').trim();
    if (prevToRemove && prevToRemove !== nextPrimaryUnitId && !allowedUnits.has(prevToRemove)) {
      sendJson(res, 403, { success: false, code: 'FORBIDDEN_UNIT_SCOPE', message: `ไม่มีสิทธิ์นำบุคลากรออกจากแผนก ${prevToRemove} นอกความรับผิดชอบ` });
      return true;
    }
  }
  const effectiveType = String(body.staff_type || existingStaff.staff_type || 'RN').toUpperCase();
  const requestedRole = String(body.rbac_role || body.system_role || existingStaff.system_role || (effectiveType === 'PN' ? 'PN' : 'RN')).toUpperCase();
  if (requestedRole === RBAC_ROLES.SUPER_ADMIN && !isSuperAdminRole(currentAuth)) {
    sendJson(res, 403, { success: false, code: 'FORBIDDEN_ROLE', message: 'เฉพาะ SUPER_ADMIN เท่านั้นที่กำหนดสิทธิ์ SUPER_ADMIN ได้' });
    return true;
  }
  if (requestedRole === RBAC_ROLES.ADMIN && !ADMIN_ROLES.has(currentAuth.rbac_role)) {
    sendJson(res, 403, { success: false, code: 'FORBIDDEN_ROLE', message: 'เฉพาะ ADMIN / SUPER_ADMIN เท่านั้นที่กำหนดสิทธิ์ ADMIN ได้' });
    return true;
  }
  if (body.username) {
    const dupAuth = storage.getUserAuthByUsername(String(body.username).trim().toLowerCase());
    const ownAuth = storage.getUserAuthByStaffId(staffId);
    if (dupAuth && dupAuth.auth_id !== ownAuth?.auth_id && dupAuth.auth_id !== body.auth_id) {
      sendJson(res, 409, { success: false, code: 'USERNAME_TAKEN', message: `Username "${body.username}" ถูกใช้งานโดยบัญชีอื่นแล้ว` });
      return true;
    }
  }
  const dupEmpUpdate = findDuplicateEmployeeCode(storage, body.employee_code, staffId);
  if (dupEmpUpdate) {
    sendJson(res, 409, {
      success: false,
      code: 'EMPLOYEE_CODE_TAKEN',
      message: `รหัสพนักงาน (SAP ID) "${String(body.employee_code).trim()}" ถูกใช้งานโดย ${dupEmpUpdate.full_name || dupEmpUpdate.staff_id} (${dupEmpUpdate.staff_id}) แล้ว`
    });
    return true;
  }
  if (effectiveType === 'PN' && Boolean(body.is_in_charge)) {
    sendJson(res, 400, {
      success: false,
      code: 'PN_CANNOT_BE_IN_CHARGE',
      message: `ไม่อนุญาตให้ตั้งผู้ช่วยพยาบาล (${existingStaff.full_name} - PN) เป็น${DUTY_ROLE_LABELS.IN_CHARGE} ต้องเป็นพยาบาลวิชาชีพ (RN) เท่านั้น`
    });
    return true;
  }
  const ownAuth = storage.getUserAuthByStaffId(staffId)
    || (body.auth_id ? storage.getUserAuthById(body.auth_id) : null);
  const resolvedStatus = body.is_active !== undefined
    ? (Boolean(body.is_active) ? 'ACTIVE' : 'INACTIVE')
    : String(body.status ?? existingStaff.status ?? 'ACTIVE').toUpperCase();
  if (resolvedStatus === 'INACTIVE' && ownAuth) {
    if (currentAuth.auth_id && ownAuth.auth_id === currentAuth.auth_id) {
      sendJson(res, 400, { success: false, code: 'CANNOT_DEACTIVATE_SELF', message: 'ไม่สามารถปิดการใช้งานบัญชีที่กำลังล็อกอินอยู่ของตนเองได้' });
      return true;
    }
    if (isSuperAdminRole(ownAuth) && ownAuth.is_active) {
      const activeSupers = storage.listUsersAuth({ includeInactive: false }).filter(isSuperAdminRole);
      if (activeSupers.length <= 1) {
        sendJson(res, 400, { success: false, code: 'LAST_SUPER_ADMIN', message: 'ต้องมีบัญชี SUPER_ADMIN ที่ใช้งานอยู่อย่างน้อย 1 บัญชี' });
        return true;
      }
    }
  }
  const saved = storage.upsertStaff({
    ...body,
    ...(hasPrimaryUnitProp ? { primary_unit_id: nextPrimaryUnitId } : {}),
    staff_id: staffId,
    status: resolvedStatus
  });
  const unitChanged = hasPrimaryUnitProp && nextPrimaryUnitId !== prevPrimaryUnitId;
  const transferNote = unitChanged
    ? ` | ย้ายสังกัด: ${prevPrimaryUnitId || 'ไม่ระบุ'} ➔ ${saved.primary_unit_id || 'ไม่ระบุ'}${body.remove_previous_primary_unit ? ' (ถอดจากวอร์ดเดิม)' : ''}`
    : '';
  logAudit({
    action: 'UPDATE_STAFF',
    unit_id: saved.primary_unit_id,
    detail: `แก้ไขข้อมูลบุคลากร [${saved.staff_type}] ${saved.full_name} (${saved.staff_id}${saved.is_in_charge ? ` | ⭐ ${DUTY_ROLE_LABELS.IN_CHARGE}` : ' | ปกติ'}${transferNote} | ${saved.status})`
  });
  sendJson(res, 200, { success: true, data: enrichStaffWithAuth(saved) });
  return true;
}

const STAFF_ROUTES = [
  { method: 'POST', path: '/api/quotas/adjust', handler: adjustOffQuota },
  { method: 'POST', path: '/api/quotas/shift-adjust', handler: adjustShiftQuota },
  { method: 'GET', path: '/api/staff', handler: listStaff },
  { method: 'POST', path: '/api/staff', handler: createStaff },
  { method: 'GET', path: '/api/staff/template', handler: downloadStaffTemplate },
  { method: 'GET', path: '/api/staff/export', handler: exportStaffDirectory },
  { method: 'POST', path: '/api/staff/import/preview', handler: previewStaffImportFile },
  { method: 'POST', path: '/api/staff/import/commit', handler: commitStaffImportFile },
  { method: 'PUT', pattern: /^\/api\/staff\/([^/]+)$/, handler: updateStaff }
];

async function handleStaffRoutes(req, res, ctx) {
  return dispatchRouteTable(STAFF_ROUTES, req, res, ctx);
}

module.exports = { handleStaffRoutes };
