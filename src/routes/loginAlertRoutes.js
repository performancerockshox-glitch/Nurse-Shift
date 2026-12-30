/**
 * Login Security Email Alert Admin Routes (Strictly SUPER_ADMIN Only)
 * รองรับ:
 *  - GET  /api/admin/login-alerts/policy
 *  - PUT  /api/admin/login-alerts/policy
 *  - POST /api/admin/login-alerts/test
 */

const {
  loadLoginEmailAlertPolicy,
  saveLoginEmailAlertPolicy
} = require('../config/rosterPolicy');
const {
  getEmailProviderStatus,
  sendTestLoginAlertEmail,
  getRecentLoginAlerts
} = require('../services/loginEmailAlertService');

async function handleLoginAlertRoutes(req, res, ctx) {
  const {
    pathname,
    query,
    readJsonBody,
    sendJson,
    storage,
    config,
    requireAuth,
    getCurrentAuth,
    getClientIp,
    logAudit,
    SUPER_ADMIN_ROLES
  } = ctx;

  if (!pathname.startsWith('/api/admin/login-alerts/')) return false;

  // บังคับสิทธิ์เฉพาะ SUPER_ADMIN เท่านั้น (ADMIN, HEAD_NURSE, RN, PN จะถูกปฏิเสธ 403)
  if (!requireAuth(SUPER_ADMIN_ROLES)) return true;

  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;

  if (req.method === 'GET' && pathname === '/api/admin/login-alerts/policy') {
    const limit = Math.max(1, Math.min(50, Number(query.limit) || 20));
    sendJson(res, 200, {
      success: true,
      policy: loadLoginEmailAlertPolicy(storage),
      providerStatus: getEmailProviderStatus(),
      recentAlerts: getRecentLoginAlerts(storage, limit)
    });
    return true;
  }

  if (req.method === 'PUT' && pathname === '/api/admin/login-alerts/policy') {
    const body = await readJsonBody(req);
    const payload = (body.policy && typeof body.policy === 'object') ? body.policy : body;
    let saved;
    try {
      saved = saveLoginEmailAlertPolicy(storage, payload);
    } catch (err) {
      if (err && err.statusCode === 400) {
        sendJson(res, 400, {
          success: false,
          code: err.code || 'INVALID_LOGIN_ALERT_POLICY',
          message: err.message
        });
        return true;
      }
      throw err;
    }

    logAudit({
      action: 'UPDATE_LOGIN_EMAIL_ALERT_POLICY',
      unit_id: null,
      detail: `ปรับการตั้งค่าแจ้งเตือน Login ทางอีเมล (${saved.enabled ? 'เปิด' : 'ปิด'} • ผู้รับ ${saved.recipients.length} อีเมล • สำเร็จ:${saved.notify_on_success ? 'ใช่' : 'ไม่'} • ล็อก:${saved.notify_on_lockout ? 'ใช่' : 'ไม่'})`
    });
    sendJson(res, 200, {
      success: true,
      policy: saved,
      providerStatus: getEmailProviderStatus(),
      recentAlerts: getRecentLoginAlerts(storage, 20)
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/admin/login-alerts/test') {
    const body = await readJsonBody(req);
    const result = await sendTestLoginAlertEmail({
      storage,
      config,
      actorName: currentAuth?.displayName || currentAuth?.username || 'SUPER_ADMIN',
      username: currentAuth?.username || 'super_admin',
      ipAddress: getClientIp ? getClientIp() : String(req.socket?.remoteAddress || ''),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
      recipientsOverride: body.recipients || null
    });

    if (!result.ok) {
      sendJson(res, result.statusCode || 502, {
        success: false,
        code: result.code || 'EMAIL_SEND_FAILED',
        message: result.message,
        provider: result.provider || 'NONE',
        notification_id: result.notification_id || null,
        recentAlerts: getRecentLoginAlerts(storage, 20)
      });
      return true;
    }

    logAudit({
      action: 'TEST_LOGIN_EMAIL_ALERT',
      unit_id: null,
      detail: `ส่งอีเมลทดสอบแจ้งเตือน Login สำเร็จ (${result.provider} • ผู้รับ: ${result.recipients.join(', ')})`
    });
    sendJson(res, 200, {
      success: true,
      provider: result.provider,
      messageId: result.messageId || '',
      recipients: result.recipients,
      notification_id: result.notification_id,
      recentAlerts: getRecentLoginAlerts(storage, 20)
    });
    return true;
  }

  return false;
}

module.exports = {
  handleLoginAlertRoutes
};
