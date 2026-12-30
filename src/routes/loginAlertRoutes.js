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
const { dispatchRouteTable } = require('./routeTable');

async function getLoginAlertPolicy(req, res, ctx) {
  const { query, sendJson, storage } = ctx;
  const limit = Math.max(1, Math.min(50, Number(query.limit) || 20));
  sendJson(res, 200, {
    success: true,
    policy: loadLoginEmailAlertPolicy(storage),
    providerStatus: getEmailProviderStatus(),
    recentAlerts: getRecentLoginAlerts(storage, limit)
  });
  return true;
}

async function updateLoginAlertPolicy(req, res, ctx) {
  const { readJsonBody, sendJson, storage, logAudit } = ctx;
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

async function sendTestLoginAlert(req, res, ctx) {
  const { readJsonBody, sendJson, storage, config, getCurrentAuth, getClientIp, logAudit } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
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

const LOGIN_ALERT_ROUTES = [
  { method: 'GET', path: '/api/admin/login-alerts/policy', handler: getLoginAlertPolicy },
  { method: 'PUT', path: '/api/admin/login-alerts/policy', handler: updateLoginAlertPolicy },
  { method: 'POST', path: '/api/admin/login-alerts/test', handler: sendTestLoginAlert }
];

async function handleLoginAlertRoutes(req, res, ctx) {
  if (!ctx.pathname.startsWith('/api/admin/login-alerts/')) return false;
  // บังคับสิทธิ์เฉพาะ SUPER_ADMIN เท่านั้น (ADMIN, HEAD_NURSE, RN, PN จะถูกปฏิเสธ 403)
  if (!ctx.requireAuth(ctx.SUPER_ADMIN_ROLES)) return true;
  return dispatchRouteTable(LOGIN_ALERT_ROUTES, req, res, ctx);
}

module.exports = { handleLoginAlertRoutes };
