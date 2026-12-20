/**
 * Time Attendance, Configurable Master Policy & Net Payroll Reconciliation Routes
 * Handles:
 *  - GET    /api/attendance/policy
 *  - PUT    /api/attendance/policy
 *  - POST   /api/attendance/policy/preset
 *  - POST   /api/attendance/import
 *  - DELETE /api/attendance/punches
 *  - GET    /api/attendance/reconcile
 *  - POST   /api/attendance/verify
 *  - POST   /api/attendance/link-sap
 *  - POST   /api/attendance/report/docx
 *
 * หมายเหตุ Zero Regression:
 *  Route เดิม (/api/attendance, /api/attendance/check-in, /api/attendance/check-out)
 *  ถูกส่งคืน false ให้ Handler เดิมใน apiRoutes.js ทำงานต่อ 100% ไม่ถูกแตะต้อง
 */

const {
  ATTENDANCE_POLICY_PRESETS,
  loadAttendancePolicy,
  saveAttendancePolicy,
  parseBiometricBuffer,
  reconcileUnitAttendance
} = require('../services/attendanceService');
const { generateAttendanceReconcileDocx } = require('../services/attendanceDocxGenerator');

async function handleAttendanceRoutes(req, res, ctx) {
  const {
    pathname, query, readJsonBody, sendJson, storage, config,
    requireAuth, logAudit, getCurrentAuth, getCurrentThaiMonth,
    ADMIN_ROLES, MANAGER_ROLES
  } = ctx;

  // 1. GET /api/attendance/policy — โหลด Master Policy เกณฑ์การลงเวลาและการหักค่าตอบแทน
  if (req.method === 'GET' && pathname === '/api/attendance/policy') {
    if (!requireAuth(MANAGER_ROLES)) return true;
    const policy = loadAttendancePolicy(storage);
    sendJson(res, 200, {
      success: true,
      policy,
      presets: ATTENDANCE_POLICY_PRESETS
    });
    return true;
  }

  // 2. PUT /api/attendance/policy — บันทึก Master Policy (เฉพาะผู้ดูแลระบบ ADMIN / SUPER_ADMIN)
  if (req.method === 'PUT' && pathname === '/api/attendance/policy') {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const body = await readJsonBody(req);
    const payload = body.policy && typeof body.policy === 'object' ? body.policy : body;
    const saved = saveAttendancePolicy(storage, payload);
    logAudit({
      action: 'UPDATE_ATTENDANCE_POLICY',
      unit_id: null,
      detail: `ปรับ Master เกณฑ์ลงเวลา (ผ่อนผันสาย ${saved.grace_late_minutes} น. / ออกก่อน ${saved.grace_early_out_minutes} น., โหมดหักสาย: ${saved.late_deduction_mode}, ระงับลืมสแกน: ${saved.hold_pay_on_missing_scan ? 'เปิด' : 'ปิด'}, โควตาลืมสแกน: ${saved.max_waived_forgot_per_month} ครั้ง/ด.)`
    });
    sendJson(res, 200, {
      success: true,
      policy: saved,
      presets: ATTENDANCE_POLICY_PRESETS
    });
    return true;
  }

  // 3. POST /api/attendance/policy/preset — โหลดชุดเกณฑ์มาตรฐานสำเร็จรูป
  if (req.method === 'POST' && pathname === '/api/attendance/policy/preset') {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const body = await readJsonBody(req);
    const presetKey = String(body.preset || 'HOSPITAL_STRICT').trim().toUpperCase();
    const presetObj = ATTENDANCE_POLICY_PRESETS[presetKey];
    if (!presetObj) {
      sendJson(res, 400, { success: false, message: `ไม่พบชุดเกณฑ์สำเร็จรูป: ${presetKey}` });
      return true;
    }
    const saved = saveAttendancePolicy(storage, presetObj.policy);
    logAudit({
      action: 'APPLY_ATTENDANCE_POLICY_PRESET',
      unit_id: null,
      detail: `ใช้ชุดเกณฑ์ Master ลงเวลาสำเร็จรูป [${presetKey}]: ${presetObj.name}`
    });
    sendJson(res, 200, {
      success: true,
      policy: saved,
      preset: presetKey,
      presets: ATTENDANCE_POLICY_PRESETS
    });
    return true;
  }

  // 4. POST /api/attendance/import — นำเข้าไฟล์สแกนนิ้ว .xlsx หรือ .csv (ส่งเป็น base64 หรือ csv_text)
  if (req.method === 'POST' && pathname === '/api/attendance/import') {
    if (!requireAuth(MANAGER_ROLES)) return true;
    const body = await readJsonBody(req);
    const filename = String(body.filename || 'biometric_upload.xlsx').trim();
    let buf = null;
    if (body.file_base64) {
      const cleanB64 = String(body.file_base64).replace(/^data:[^;]+;base64,/, '');
      buf = Buffer.from(cleanB64, 'base64');
    } else if (typeof body.csv_text === 'string' && body.csv_text.trim()) {
      buf = Buffer.from(body.csv_text, 'utf8');
    } else {
      sendJson(res, 400, { success: false, message: 'กรุณาแนบไฟล์ .xlsx หรือ .csv (file_base64 หรือ csv_text)' });
      return true;
    }

    try {
      const parsed = parseBiometricBuffer(buf, filename);
      const stats = storage.bulkInsertBiometricPunches(parsed.punches, filename);
      logAudit({
        action: 'IMPORT_BIOMETRIC_ATTENDANCE',
        unit_id: body.unit_id || null,
        detail: `นำเข้าไฟล์สแกนนิ้ว "${filename}" (${parsed.format}) จำนวน ${stats.totalReceived} รายการ (เพิ่มใหม่ ${stats.insertedCount} / ซ้ำเดิมข้าม ${stats.duplicateSkippedCount} / ${stats.uniqueSapCount} SAP ID • ช่วง ${stats.minPunchAt || '-'} ถึง ${stats.maxPunchAt || '-'})`
      });
      sendJson(res, 200, {
        success: true,
        filename,
        format: parsed.format,
        skippedInvalidRows: parsed.skippedInvalidRows,
        ...stats
      });
    } catch (err) {
      sendJson(res, 400, { success: false, message: err.message || 'ไม่สามารถอ่านไฟล์สแกนนิ้วได้' });
    }
    return true;
  }

  // 5. DELETE /api/attendance/punches — ล้างข้อมูลสแกนนิ้วดิบตามไฟล์หรือช่วงวันที่ (เฉพาะ Admin)
  if (req.method === 'DELETE' && pathname === '/api/attendance/punches') {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const removed = storage.clearBiometricPunches({
      startDate: query.startDate || null,
      endDate: query.endDate || null,
      sourceFile: query.sourceFile || null
    });
    logAudit({
      action: 'CLEAR_BIOMETRIC_PUNCHES',
      unit_id: null,
      detail: `ล้างข้อมูลสแกนนิ้วดิบ ${removed} รายการ (ไฟล์: ${query.sourceFile || 'ทั้งหมด'}, ช่วง: ${query.startDate || '*'} ถึง ${query.endDate || '*'})`
    });
    sendJson(res, 200, { success: true, removed });
    return true;
  }

  // 6. GET /api/attendance/reconcile?unitId=W4B&month=2026-12&startDate=...&endDate=...
  if (req.method === 'GET' && pathname === '/api/attendance/reconcile') {
    const unitId = String(query.unitId || '').trim() || (storage.getUnits()[0]?.unit_id || '');
    if (!unitId) {
      sendJson(res, 400, { success: false, message: 'กรุณาระบุหอผู้ป่วย/แผนก (unitId)' });
      return true;
    }
    if (!requireAuth(MANAGER_ROLES, unitId)) return true;
    const monthStr = /^\d{4}-\d{2}$/.test(String(query.month || '')) ? String(query.month) : getCurrentThaiMonth();
    try {
      const reconcile = reconcileUnitAttendance({
        storage,
        unitId,
        monthStr,
        startDate: query.startDate || null,
        endDate: query.endDate || null
      });
      sendJson(res, 200, { success: true, reconcile });
    } catch (err) {
      sendJson(res, 400, { success: false, message: err.message });
    }
    return true;
  }

  // 7. POST /api/attendance/verify — หัวหน้าหอผู้ป่วยกดรับรองเวลา / สั่งหักตามเกณฑ์ / ตัดจ่าย 100% / คืนสถานะรอยืนยัน
  if (req.method === 'POST' && pathname === '/api/attendance/verify') {
    const body = await readJsonBody(req);
    const unitId = String(body.unit_id || '').trim();
    const staffId = String(body.staff_id || '').trim();
    const workDate = String(body.work_date || '').slice(0, 10);
    const shiftCode = String(body.shift_code || '').trim().toUpperCase();
    const decision = String(body.decision || 'APPROVE_FULL').trim().toUpperCase();
    const reason = String(body.reason || '').trim();

    if (!unitId || !staffId || !/^\d{4}-\d{2}-\d{2}$/.test(workDate) || !shiftCode) {
      sendJson(res, 400, { success: false, message: 'กรุณาระบุ unit_id, staff_id, work_date และ shift_code ให้ครบถ้วน' });
      return true;
    }
    if (!requireAuth(MANAGER_ROLES, unitId)) return true;

    const currentAuth = getCurrentAuth();
    const policy = loadAttendancePolicy(storage);

    if (decision !== 'RESET_PENDING' && decision !== 'PENDING' && policy.require_verify_reason && !reason) {
      sendJson(res, 400, {
        success: false,
        code: 'REASON_REQUIRED',
        message: 'เกณฑ์ Master กำหนดให้ระบุเหตุผลประกอบการรับรองเวลา/สั่งหักค่าตอบแทนทุกครั้ง (Audit Trail)'
      });
      return true;
    }

    // ตรวจสอบโควตาลืมสแกนรายเดือนหาก Master ตั้งเป็น HARD_BLOCK_WAIVER
    if (decision === 'APPROVE_FULL' && policy.over_quota_action === 'HARD_BLOCK_WAIVER') {
      const isTopAdmin = ADMIN_ROLES.has(String(currentAuth?.rbac_role || '').toUpperCase());
      if (!isTopAdmin) {
        const monthStr = workDate.slice(0, 7);
        const preCheck = reconcileUnitAttendance({ storage, unitId, monthStr });
        const targetRec = preCheck.shift_records.find(r => r.staff_id === staffId && r.work_date === workDate && r.shift_code === shiftCode);
        const stSum = preCheck.staff_summaries.find(s => s.staff_id === staffId);
        const alreadyApproved = targetRec?.verification?.decision === 'APPROVE_FULL';
        if (targetRec?.is_forgot_scan && !alreadyApproved && stSum && stSum.waived_forgot_count >= policy.max_waived_forgot_per_month) {
          sendJson(res, 403, {
            success: false,
            code: 'FORGOT_SCAN_QUOTA_BLOCKED',
            message: `บุคลากรนี้ใช้โควตาอนุโลมลืมสแกนครบ ${policy.max_waived_forgot_per_month} ครั้ง/เดือนแล้ว ตามเกณฑ์ Master ห้ามอนุโลมจ่ายเต็ม (กรุณาเลือกหักตามเกณฑ์ หรือให้ผู้ดูแลระบบพิจารณา)`
          });
          return true;
        }
      }
    }

    const saved = storage.upsertAttendanceVerification({
      unit_id: unitId,
      staff_id: staffId,
      work_date: workDate,
      shift_code: shiftCode,
      decision,
      manual_check_in: body.manual_check_in || '',
      manual_check_out: body.manual_check_out || '',
      reason,
      verified_by: currentAuth?.displayName || 'หัวหน้าหอผู้ป่วย',
      verified_role: currentAuth?.rbac_role || ''
    });

    const decisionLabel = {
      APPROVE_FULL: 'รับรองเวลา / อนุมัติจ่าย',
      ENFORCE_DEDUCTION: 'ยืนยันหักตามเกณฑ์ Master',
      DEDUCT_100: 'ตัดค่าตอบแทนกะนี้ 100%',
      RESET_PENDING: 'คืนสถานะรอยืนยัน'
    }[decision] || decision;

    logAudit({
      action: 'VERIFY_ATTENDANCE_RECORD',
      unit_id: unitId,
      detail: `${decisionLabel} สำหรับ ${staffId} วันที่ ${workDate} กะ ${shiftCode}${reason ? ` • เหตุผล: ${reason}` : ''}`
    });

    sendJson(res, 200, { success: true, verification: saved });
    return true;
  }

  // 8. POST /api/attendance/link-sap — ผูกรหัส SAP ID เข้าทะเบียนบุคลากรแบบ 1-Click
  if (req.method === 'POST' && pathname === '/api/attendance/link-sap') {
    const body = await readJsonBody(req);
    const staffId = String(body.staff_id || '').trim();
    const sapId = String(body.sap_id || '').trim();
    if (!staffId || !sapId) {
      sendJson(res, 400, { success: false, message: 'กรุณาระบุ staff_id และ sap_id' });
      return true;
    }
    const existing = storage.getStaffById(staffId);
    if (!existing) {
      sendJson(res, 404, { success: false, message: `ไม่พบบุคลากร ${staffId}` });
      return true;
    }
    if (!requireAuth(MANAGER_ROLES, existing.primary_unit_id || null)) return true;

    const updated = storage.upsertStaff({
      staff_id: existing.staff_id,
      sap_id: sapId,
      employee_code: (!existing.employee_code || existing.employee_code.startsWith('EMP-')) ? sapId : existing.employee_code
    });

    logAudit({
      action: 'LINK_STAFF_SAP_ID',
      unit_id: existing.primary_unit_id || null,
      detail: `ผูกรหัส SAP ID [${sapId}] ให้ ${existing.full_name} (${existing.staff_id}) เพื่อเชื่อมข้อมูลสแกนนิ้ว`
    });
    sendJson(res, 200, { success: true, staff: updated });
    return true;
  }

  // 9. POST /api/attendance/report/docx — ส่งออกรายงานตรวจสอบเวลาสแกนนิ้วและรายได้สุทธิ (.docx)
  if (req.method === 'POST' && pathname === '/api/attendance/report/docx') {
    const body = await readJsonBody(req);
    const unitId = String(body.unit_id || body.unitId || '').trim() || (storage.getUnits()[0]?.unit_id || '');
    if (!unitId) {
      sendJson(res, 400, { success: false, message: 'กรุณาระบุหอผู้ป่วย/แผนก (unit_id)' });
      return true;
    }
    if (!requireAuth(MANAGER_ROLES, unitId)) return true;
    const monthStr = /^\d{4}-\d{2}$/.test(String(body.month || '')) ? String(body.month) : getCurrentThaiMonth();

    const reconcile = reconcileUnitAttendance({
      storage,
      unitId,
      monthStr,
      startDate: body.startDate || null,
      endDate: body.endDate || null
    });

    const dbSettings = storage.getSettingsMap ? storage.getSettingsMap() : {};
    const hospitalName = dbSettings.hospital_name || config.hospitalName || 'ศูนย์การแพทย์กาญจนาภิเษก';
    const currentAuth = getCurrentAuth();

    const docxBuffer = generateAttendanceReconcileDocx({
      hospitalName,
      reconcile,
      generatedBy: currentAuth?.displayName || 'หัวหน้าหอผู้ป่วย'
    });

    const safeUnit = String(unitId).replace(/[^A-Za-z0-9_-]/g, '');
    const safeMonth = String(monthStr).replace(/[^0-9-]/g, '');
    const asciiName = `Attendance_Payroll_${safeUnit}_${safeMonth}.docx`;
    const utf8Name = encodeURIComponent(`รายงานสแกนนิ้วและรายได้สุทธิ_${reconcile.unit.unit_name || safeUnit}_${safeMonth}.docx`);

    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`,
      'Content-Length': docxBuffer.length,
      'Cache-Control': 'no-store'
    });
    res.end(docxBuffer);
    return true;
  }

  // ส่งคืน false เพื่อให้ route เดิม (/api/attendance, /api/attendance/check-in, /api/attendance/check-out) ทำงานตามปกติ 100%
  return false;
}

module.exports = {
  handleAttendanceRoutes
};
