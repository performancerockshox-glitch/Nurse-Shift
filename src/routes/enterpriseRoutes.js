/**
 * Enterprise Integration Routes — Attendance Check-In/Out Logs, SBAR Handover Records & Notification Outbox
 * แยกหมวดหมู่ Enterprise API ออกจาก Core Roster Dispatcher เพื่อความเป็นระเบียบและรองรับการเชื่อมต่อระบบภายนอก
 */

const { DUTY_ROLE_LABELS } = require('../config/rosterPolicy');

async function handleEnterpriseRoutes(req, res, ctx) {
  const {
    pathname,
    query,
    readJsonBody,
    sendJson,
    storage,
    requireAuth,
    getHeadNurseAllowedUnits,
    logAudit,
    getCurrentAuth,
    SELF_SERVICE_ROLES,
    MANAGER_ROLES
  } = ctx;

  const currentAuth = getCurrentAuth();

  if (req.method === 'GET' && pathname === '/api/attendance') {
    if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return true;
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    const rows = storage.getAttendanceLogs({
      unitId: query.unitId || null,
      staffId: query.staffId || null,
      startDate: query.startDate || query.date || null,
      endDate: query.endDate || query.date || null
    }).filter(r => !allowedUnits || allowedUnits.has(r.unit_id));
    sendJson(res, 200, {
      success: true,
      data: rows
    });
    return true;
  }

  if (req.method === 'POST' && (pathname === '/api/attendance/check-in' || pathname === '/api/attendance/check-out')) {
    if (!requireAuth()) return true;
    const body = await readJsonBody(req);
    if (SELF_SERVICE_ROLES.has(currentAuth.rbac_role) && currentAuth.staff_id && body.staff_id !== currentAuth.staff_id) {
      sendJson(res, 403, {
        success: false,
        code: 'FORBIDDEN_SELF_ONLY',
        message: 'สามารถบันทึกเวลาขึ้นเวรได้เฉพาะบัญชีของตนเองเท่านั้น'
      });
      return true;
    }
    if (!SELF_SERVICE_ROLES.has(currentAuth.rbac_role) && body.unit_id && !requireAuth(MANAGER_ROLES, body.unit_id)) {
      return true;
    }
    if (!body.unit_id || !body.staff_id || !body.work_date) {
      sendJson(res, 400, { success: false, message: 'กรุณาระบุ unit_id, staff_id และ work_date' });
      return true;
    }
    const nowIso = new Date().toISOString();
    const isOut = pathname.endsWith('/check-out');
    const saved = storage.upsertAttendanceLog({
      ...body,
      verified_by: currentAuth.displayName || body.verified_by || '',
      check_in_at: isOut ? body.check_in_at : (body.check_in_at || nowIso),
      check_out_at: isOut ? (body.check_out_at || nowIso) : body.check_out_at
    });
    sendJson(res, 200, { success: true, data: saved });
    return true;
  }

  if (pathname === '/api/handover-sbar') {
    if (req.method === 'GET') {
      if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return true;
      const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
      const rows = storage.getHandoverSbars({
        unitId: query.unitId || null,
        workDate: query.date || null,
        limit: Number(query.limit || 50)
      }).filter(r => !allowedUnits || allowedUnits.has(r.unit_id));
      sendJson(res, 200, {
        success: true,
        data: rows
      });
      return true;
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!requireAuth(MANAGER_ROLES, body.unit_id || null)) return true;
      if (!body.unit_id || !body.work_date) {
        sendJson(res, 400, { success: false, message: 'กรุณาระบุ unit_id และ work_date สำหรับบันทึก SBAR' });
        return true;
      }
      const saved = storage.upsertHandoverSbar(body);
      storage.enqueueNotification({
        event_type: 'HANDOVER_READY',
        channel: 'IN_APP',
        recipient_staff_id: saved.incoming_incharge_id || null,
        unit_id: saved.unit_id,
        title: `บันทึกส่งเวร SBAR รอบ ${saved.handover_time} น.`,
        message: `ส่งเวร ${saved.from_shift_code} ➔ ${saved.to_shift_code} วันที่ ${saved.work_date} (ผู้ป่วยรวม ${saved.census_total} ราย / วิกฤต ${saved.critical_patients_count} ราย)`,
        payload: { handover_id: saved.handover_id, work_date: saved.work_date }
      });
      logAudit({
        action: 'UPSERT_HANDOVER_SBAR',
        actor: currentAuth.displayName || body.actor || saved.outgoing_incharge_id || DUTY_ROLE_LABELS.IN_CHARGE,
        unit_id: saved.unit_id,
        detail: `บันทึกส่งเวร SBAR (${saved.from_shift_code} ➔ ${saved.to_shift_code}) วันที่ ${saved.work_date} รหัส ${saved.handover_id}`
      });
      sendJson(res, 200, { success: true, data: saved });
      return true;
    }
  }

  const sbarAckMatch = pathname.match(/^\/api\/handover-sbar\/([^/]+)\/acknowledge$/);
  if (sbarAckMatch && req.method === 'POST') {
    if (!requireAuth(MANAGER_ROLES)) return true;
    const handoverId = decodeURIComponent(sbarAckMatch[1]);
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    if (allowedUnits) {
      const existingSbar = storage.getHandoverSbars({ limit: 500 }).find(h => h.handover_id === handoverId);
      if (existingSbar && existingSbar.unit_id && !allowedUnits.has(existingSbar.unit_id)) {
        sendJson(res, 403, {
          success: false,
          code: 'FORBIDDEN_UNIT_SCOPE',
          message: `บัญชีหัวหน้าแผนกไม่มีสิทธิ์รับรองการส่งเวรของแผนก ${existingSbar.unit_id}`
        });
        return true;
      }
    }
    const body = await readJsonBody(req);
    const updated = storage.acknowledgeHandoverSbar(handoverId, body.incoming_incharge_id || currentAuth.staff_id || null);
    if (!updated) {
      sendJson(res, 404, { success: false, message: 'ไม่พบรายการส่งเวร SBAR' });
      return true;
    }
    sendJson(res, 200, { success: true, data: updated });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/notifications/outbox') {
    if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return true;
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    const rows = storage.getNotificationOutbox({
      status: query.status || null,
      unitId: query.unitId || null,
      limit: Number(query.limit || 50)
    }).filter(r => !allowedUnits || !r.unit_id || allowedUnits.has(r.unit_id));
    sendJson(res, 200, {
      success: true,
      data: rows
    });
    return true;
  }

  const notifStatusMatch = pathname.match(/^\/api\/notifications\/outbox\/([^/]+)\/status$/);
  if (notifStatusMatch && req.method === 'POST') {
    if (!requireAuth(MANAGER_ROLES)) return true;
    const notifId = decodeURIComponent(notifStatusMatch[1]);
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    if (allowedUnits) {
      const existingNotif = storage.getNotificationOutbox({ limit: 500 }).find(n => n.notif_id === notifId);
      if (existingNotif && existingNotif.unit_id && !allowedUnits.has(existingNotif.unit_id)) {
        sendJson(res, 403, {
          success: false,
          code: 'FORBIDDEN_UNIT_SCOPE',
          message: `บัญชีหัวหน้าแผนกไม่มีสิทธิ์ปรับสถานะการแจ้งเตือนของแผนก ${existingNotif.unit_id}`
        });
        return true;
      }
    }
    const body = await readJsonBody(req);
    const updated = storage.updateNotificationStatus(notifId, {
      status: body.status || 'SENT',
      last_error: body.last_error || ''
    });
    if (!updated) {
      sendJson(res, 404, { success: false, message: 'ไม่พบรายการแจ้งเตือนในคิว Outbox' });
      return true;
    }
    sendJson(res, 200, { success: true, data: updated });
    return true;
  }

  return false;
}

module.exports = {
  handleEnterpriseRoutes
};
