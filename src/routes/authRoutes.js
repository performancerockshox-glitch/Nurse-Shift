/**
 * Authentication, Session & RBAC/ABAC User Management API Routes
 * Handles:
 *  - GET  /api/auth/status
 *  - GET  /api/auth/me
 *  - PUT / DELETE /api/auth/me/avatar
 *  - POST /api/auth/setup
 *  - POST /api/auth/login
 *  - POST /api/auth/logout
 *  - GET  /api/auth/sessions
 *  - GET / POST /api/auth/users
 *  - POST /api/auth/users/:id/unlock
 *  - POST / PATCH /api/auth/users/:id/status
 */

const { hashPin } = require('../db/storageEngine');
const {
  resolveHospitalName,
  AVATAR_POLICY,
  SECURITY_POLICY,
  SETTING_KEYS,
  RBAC_ROLES,
  isSuperAdminRole,
  isValidAvatarDataUrl
} = require('../config/rosterPolicy');
const { dispatchLoginSecurityAlert } = require('../services/loginEmailAlertService');
const { dispatchRouteTable } = require('./routeTable');

async function getAuthStatus(req, res, ctx) {
  const { sendJson, storage, config, getAdminAccountCount } = ctx;
  const adminCount = getAdminAccountCount();
  sendJson(res, 200, {
    success: true,
    needsSetup: adminCount === 0,
    adminCount,
    hospitalName: resolveHospitalName(storage, config),
    seedDemoData: Boolean(config.seedDemoData)
  });
  return true;
}

async function getAuthMe(req, res, ctx) {
  const { sendJson, storage, config, getCurrentAuth, getAdminAccountCount } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const adminCount = getAdminAccountCount();
  sendJson(res, 200, {
    success: true,
    authenticated: Boolean(currentAuth),
    needsSetup: adminCount === 0,
    hospitalName: resolveHospitalName(storage, config),
    user: currentAuth ? {
      auth_id: currentAuth.auth_id,
      staff_id: currentAuth.staff_id,
      username: currentAuth.username,
      display_name: currentAuth.displayName,
      rbac_role: currentAuth.rbac_role,
      abac_unit_scope: currentAuth.abac_unit_scope,
      primary_unit_id: currentAuth.primary_unit_id,
      avatar_data_url: String(currentAuth.avatar_data_url || '').trim()
    } : null
  });
  return true;
}

async function updateOrDeleteMyAvatar(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, getCurrentAuth, sanitizeUserAuth } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  if (!requireAuth()) return true;
  if (!currentAuth?.auth_id) {
    sendJson(res, 400, {
      success: false,
      code: 'AVATAR_ACCOUNT_REQUIRED',
      message: 'กรุณาเข้าสู่ระบบด้วยบัญชีผู้ใช้งานรายบุคคลเพื่อเปลี่ยนรูปโปรไฟล์'
    });
    return true;
  }
  if (req.method === 'DELETE') {
    const updated = storage.updateUserAuthAvatar(currentAuth.auth_id, '');
    sendJson(res, 200, { success: true, avatar_data_url: '', user: sanitizeUserAuth(updated) });
    return true;
  }
  const body = await readJsonBody(req);
  const rawDataUrl = String(body?.avatar_data_url || '').trim();
  if (!rawDataUrl) {
    sendJson(res, 400, { success: false, code: 'AVATAR_EMPTY', message: 'ไม่พบข้อมูลรูปภาพที่อัปโหลด' });
    return true;
  }
  if (rawDataUrl.length > AVATAR_POLICY.MAX_DATA_URL_LENGTH) {
    sendJson(res, 413, { success: false, code: 'AVATAR_TOO_LARGE', message: 'ขนาดรูปโปรไฟล์ต้องไม่เกิน 200 KB หลังย่อขนาด' });
    return true;
  }
  if (!isValidAvatarDataUrl(rawDataUrl)) {
    sendJson(res, 400, {
      success: false,
      code: 'AVATAR_INVALID_FORMAT',
      message: 'รองรับเฉพาะไฟล์รูปภาพ PNG, JPEG หรือ WebP เท่านั้น'
    });
    return true;
  }
  const updated = storage.updateUserAuthAvatar(currentAuth.auth_id, rawDataUrl);
  logAudit({ action: 'UPDATE_MY_AVATAR', unit_id: null, detail: `อัปเดตรูปโปรไฟล์ (${currentAuth.username})` });
  sendJson(res, 200, {
    success: true,
    avatar_data_url: String(updated?.avatar_data_url || '').trim(),
    user: sanitizeUserAuth(updated)
  });
  return true;
}

async function setupSuperAdmin(req, res, ctx) {
  const { readJsonBody, sendJson, storage, getAdminAccountCount, sanitizeUserAuth, buildSessionCookie } = ctx;
  if (getAdminAccountCount() > 0) {
    sendJson(res, 409, {
      success: false,
      code: 'SETUP_ALREADY_COMPLETED',
      message: 'ระบบมีบัญชีผู้ดูแลระบบอยู่แล้ว กรุณาเข้าสู่ระบบด้วยบัญชีที่มีอยู่'
    });
    return true;
  }
  const body = await readJsonBody(req);
  const displayName = String(body.display_name || '').trim();
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '').trim();
  const pin = String(body.pin || '').trim();
  const hospName = String(body.hospital_name || '').trim();

  if (!displayName || username.length < 3 || password.length < 8) {
    sendJson(res, 400, {
      success: false,
      message: 'กรุณาระบุชื่อ-นามสกุล, Username (อย่างน้อย 3 ตัวอักษร) และรหัสผ่านผู้ดูแลระบบ (อย่างน้อย 8 ตัวอักษร)'
    });
    return true;
  }
  if (hospName) storage.setSetting(SETTING_KEYS.HOSPITAL_NAME, hospName, 'ชื่อสถานพยาบาล / ฝ่ายการพยาบาล');
  if (pin) storage.setSetting(SETTING_KEYS.CLEAR_ROSTER_PASSWORD_HASH, hashPin(pin), 'รหัสผ่านกลางสำหรับล้างตารางและผู้ดูแลระบบ (เข้ารหัส scrypt)');

  const created = storage.upsertUserAuth({
    auth_id: 'AUTH-SUPERADMIN-01',
    username,
    display_name: displayName,
    password,
    pin: pin || undefined,
    rbac_role: RBAC_ROLES.SUPER_ADMIN,
    abac_unit_scope: [],
    is_active: true
  });
  const session = storage.createSession({
    auth_id: created.auth_id,
    staff_id: created.staff_id || null,
    device_info: String(req.headers['user-agent'] || '').slice(0, 160),
    ip_address: String(req.socket?.remoteAddress || '')
  });
  storage.addAuditLog({
    action: 'SETUP_SUPER_ADMIN',
    actor: created.display_name,
    unit_id: null,
    detail: `ตั้งค่าผู้ดูแลระบบคนแรกสำเร็จ (${created.username} • SUPER_ADMIN)`
  });
  sendJson(res, 200, { success: true, session, user: sanitizeUserAuth(created) }, { 'Set-Cookie': buildSessionCookie(session.token) });
  return true;
}

async function loginUser(req, res, ctx) {
  const { readJsonBody, sendJson, storage, config, sanitizeUserAuth, buildSessionCookie, loginRateLimiter, getClientIp } = ctx;
  const body = await readJsonBody(req);
  const loginKey = String(body.username || body.staff_id || '').trim().toLowerCase();
  const secret = String(body.password || body.pin || '').trim();
  if (!loginKey || !secret) {
    sendJson(res, 400, { success: false, message: 'กรุณากรอกชื่อผู้ใช้ (Username) และรหัสผ่าน' });
    return true;
  }

  const clientIp = getClientIp ? getClientIp() : String(req.socket?.remoteAddress || '');
  const ipBlock = loginRateLimiter ? loginRateLimiter.checkBlocked(clientIp, '') : { blocked: false };
  if (ipBlock.blocked) {
    sendJson(res, ipBlock.statusCode, { success: false, code: ipBlock.code, message: ipBlock.message },
      ipBlock.retryAfterSec ? { 'Retry-After': String(ipBlock.retryAfterSec) } : {});
    return true;
  }

  let authRec = storage.getUserAuthByUsername(loginKey) || storage.getUserAuthByStaffId(loginKey.toUpperCase());
  if (!authRec) {
    const matchedStaff = storage.getStaff().find(s => String(s.employee_code || '').trim().toLowerCase() === loginKey);
    if (matchedStaff) authRec = storage.getUserAuthByStaffId(matchedStaff.staff_id);
  }
  if (!authRec || !authRec.is_active) {
    const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, '') : { blocked: false };
    if (failStatus.blocked) {
      sendJson(res, failStatus.statusCode, { success: false, code: failStatus.code, message: failStatus.message },
        failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
      return true;
    }
    sendJson(res, 401, { success: false, code: 'INVALID_CREDENTIALS', message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    return true;
  }
  if (authRec.locked_until && new Date(authRec.locked_until).getTime() > Date.now()) {
    sendJson(res, 423, {
      success: false,
      code: 'ACCOUNT_LOCKED',
      message: SECURITY_POLICY.buildAccountLockedMessage('รหัสผ่าน')
    });
    return true;
  }
  if (!storage.verifyAuthSecret(authRec, secret)) {
    const updatedFail = storage.recordFailedLogin(
      authRec.auth_id,
      SECURITY_POLICY.MAX_FAILED_LOGIN_ATTEMPTS,
      SECURITY_POLICY.ACCOUNT_LOCKOUT_MINUTES
    );
    const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, '') : { blocked: false };
    if (updatedFail?.locked_until && new Date(updatedFail.locked_until).getTime() > Date.now()) {
      const lockUnitId = authRec.abac_unit_scope?.[0] || null;
      const lockUnitName = lockUnitId ? (storage.getUnitById(lockUnitId)?.unit_name || lockUnitId) : '';
      const lockMsg = SECURITY_POLICY.buildLockoutTriggeredMessage('รหัสผ่าน');
      dispatchLoginSecurityAlert({
        storage, config, eventType: 'LOGIN_LOCKOUT', sourceChannel: 'WEB / MOBILE AUTH',
        username: authRec.username, displayName: authRec.display_name || authRec.username,
        staffId: authRec.staff_id || '', rbacRole: authRec.rbac_role,
        unitId: lockUnitId, unitName: lockUnitName, ipAddress: clientIp,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
        note: lockMsg
      });
      sendJson(res, 423, { success: false, code: 'ACCOUNT_LOCKED', message: lockMsg });
      return true;
    }
    if (failStatus.blocked) {
      sendJson(res, failStatus.statusCode, { success: false, code: failStatus.code, message: failStatus.message },
        failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
      return true;
    }
    sendJson(res, 401, { success: false, code: 'INVALID_CREDENTIALS', message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    return true;
  }

  if (loginRateLimiter) loginRateLimiter.clearAccount(authRec.auth_id, authRec.username, authRec.staff_id);

  const session = storage.createSession({
    auth_id: authRec.auth_id,
    staff_id: authRec.staff_id || null,
    device_info: String(req.headers['user-agent'] || '').slice(0, 160),
    ip_address: clientIp
  });
  storage.addAuditLog({
    action: 'USER_LOGIN',
    actor: authRec.display_name || authRec.username,
    unit_id: authRec.abac_unit_scope?.[0] || null,
    detail: `เข้าสู่ระบบสำเร็จ (${authRec.username} • ${authRec.rbac_role})`
  });
  const loginStaffRec = authRec.staff_id ? storage.getStaffById(authRec.staff_id) : null;
  const loginUnitId = loginStaffRec?.primary_unit_id || authRec.abac_unit_scope?.[0] || null;
  const loginUnitName = loginUnitId ? (storage.getUnitById(loginUnitId)?.unit_name || loginUnitId) : '';
  dispatchLoginSecurityAlert({
    storage, config, eventType: 'LOGIN_SUCCESS', sourceChannel: 'WEB / MOBILE AUTH',
    username: authRec.username, displayName: authRec.display_name || authRec.username,
    staffId: authRec.staff_id || '', rbacRole: authRec.rbac_role,
    unitId: loginUnitId, unitName: loginUnitName, ipAddress: clientIp,
    userAgent: String(req.headers['user-agent'] || '').slice(0, 160)
  });
  sendJson(res, 200, { success: true, session, user: sanitizeUserAuth(authRec) }, { 'Set-Cookie': buildSessionCookie(session.token) });
  return true;
}

async function logoutUser(req, res, ctx) {
  const { readJsonBody, sendJson, storage, logAudit, getCurrentAuth, extractSessionToken, buildSessionCookie } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const body = await readJsonBody(req);
  const token = body.token || extractSessionToken();
  const revoked = storage.revokeSession(token);
  if (currentAuth) logAudit({ action: 'USER_LOGOUT', unit_id: null, detail: `ออกจากระบบ (${currentAuth.username})` });
  sendJson(res, 200, { success: true, revoked }, { 'Set-Cookie': buildSessionCookie('', 0) });
  return true;
}

async function listSessions(req, res, ctx) {
  const { query, sendJson, storage, requireAuth, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  sendJson(res, 200, { success: true, data: storage.listActiveSessions(query.staffId || null) });
  return true;
}

async function listAuthUsers(req, res, ctx) {
  const { sendJson, storage, requireAuth, sanitizeUserAuth, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  sendJson(res, 200, { success: true, data: storage.listUsersAuth({ includeInactive: true }).map(sanitizeUserAuth) });
  return true;
}

async function upsertAuthUser(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, getCurrentAuth, sanitizeUserAuth, ADMIN_ROLES } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const body = await readJsonBody(req);
  const username = String(body.username || '').trim().toLowerCase();
  const displayName = String(body.display_name || '').trim();
  if (!username || !displayName) {
    sendJson(res, 400, { success: false, message: 'กรุณาระบุ Username และชื่อ-นามสกุลผู้ใช้งาน' });
    return true;
  }
  const authIdParam = body.auth_id ? String(body.auth_id).trim() : '';
  const existingByTarget = authIdParam
    ? storage.getUserAuthById(authIdParam)
    : storage.getUserAuthByUsername(username);
  const requestedRole = String(body.rbac_role || existingByTarget?.rbac_role || RBAC_ROLES.ADMIN).toUpperCase();
  if ((requestedRole === RBAC_ROLES.SUPER_ADMIN || isSuperAdminRole(existingByTarget)) && !isSuperAdminRole(currentAuth)) {
    sendJson(res, 403, {
      success: false,
      code: 'FORBIDDEN_ROLE',
      message: 'เฉพาะผู้ดูแลสูงสุด (SUPER_ADMIN) เท่านั้นที่สามารถสร้างหรือแก้ไขบัญชี SUPER_ADMIN ได้'
    });
    return true;
  }
  if (isSuperAdminRole(existingByTarget) && requestedRole !== RBAC_ROLES.SUPER_ADMIN) {
    const activeSupers = storage.listUsersAuth({ includeInactive: false }).filter(isSuperAdminRole);
    if (activeSupers.length <= 1 && existingByTarget.is_active) {
      sendJson(res, 400, { success: false, code: 'LAST_SUPER_ADMIN', message: 'ต้องมีบัญชี SUPER_ADMIN ที่ใช้งานอยู่อย่างน้อย 1 บัญชี' });
      return true;
    }
  }
  const nextIsActive = body.is_active !== undefined
    ? Boolean(body.is_active)
    : (existingByTarget ? Boolean(existingByTarget.is_active) : true);
  if (!nextIsActive && existingByTarget && currentAuth.auth_id && existingByTarget.auth_id === currentAuth.auth_id) {
    sendJson(res, 400, { success: false, code: 'CANNOT_DEACTIVATE_SELF', message: 'ไม่สามารถปิดการใช้งานบัญชีที่กำลังล็อกอินอยู่ของตนเองได้' });
    return true;
  }
  if (!nextIsActive && isSuperAdminRole(existingByTarget) && existingByTarget.is_active) {
    const activeSupers = storage.listUsersAuth({ includeInactive: false }).filter(isSuperAdminRole);
    if (activeSupers.length <= 1) {
      sendJson(res, 400, { success: false, code: 'LAST_SUPER_ADMIN', message: 'ต้องมีบัญชี SUPER_ADMIN ที่ใช้งานอยู่อย่างน้อย 1 บัญชี' });
      return true;
    }
  }
  let saved = storage.upsertUserAuth({
    auth_id: authIdParam || undefined,
    staff_id: body.staff_id !== undefined ? body.staff_id : (existingByTarget?.staff_id || null),
    sap_id: body.sap_id !== undefined ? String(body.sap_id).trim() : (existingByTarget?.sap_id || ''),
    username,
    display_name: displayName,
    password: body.password || undefined,
    pin: body.pin || undefined,
    rbac_role: requestedRole,
    abac_unit_scope: Array.isArray(body.abac_unit_scope) ? body.abac_unit_scope : [],
    is_active: nextIsActive
  });
  saved = storage.syncAuthUserToNursingStaff(saved, String(body.default_unit_id || '').trim());
  logAudit({
    action: 'UPSERT_USER_AUTH',
    unit_id: saved.abac_unit_scope?.[0] || null,
    detail: `บันทึกบัญชีผู้ใช้ ${saved.display_name} (${saved.username} • ${saved.rbac_role})`
  });
  sendJson(res, 200, { success: true, data: sanitizeUserAuth(saved) });
  return true;
}

async function unlockAuthUser(req, res, ctx, match) {
  const { sendJson, storage, requireAuth, logAudit, sanitizeUserAuth, loginRateLimiter, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const authId = decodeURIComponent(match[1]);
  const unlocked = storage.unlockUserAuth(authId);
  if (!unlocked) {
    sendJson(res, 404, { success: false, message: 'ไม่พบบัญชีผู้ใช้งานที่ระบุ' });
    return true;
  }
  if (loginRateLimiter) {
    loginRateLimiter.clearAccount(
      unlocked.auth_id, unlocked.username, unlocked.staff_id,
      unlocked.staff_id ? `nurse:${unlocked.staff_id}` : '',
      unlocked.staff_id ? `admin:${unlocked.staff_id}` : ''
    );
  }
  logAudit({ action: 'UNLOCK_USER_AUTH', unit_id: null, detail: `ปลดล็อกบัญชีผู้ใช้งาน ${unlocked.username}` });
  sendJson(res, 200, { success: true, data: sanitizeUserAuth(unlocked) });
  return true;
}

async function setAuthUserStatus(req, res, ctx, match) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, getCurrentAuth, sanitizeUserAuth, SUPER_ADMIN_ROLES } = ctx;
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  if (!requireAuth(SUPER_ADMIN_ROLES)) return true;
  const authId = decodeURIComponent(match[1]);
  const target = storage.getUserAuthById(authId);
  if (!target) {
    sendJson(res, 404, { success: false, message: 'ไม่พบบัญชีผู้ใช้งานที่ระบุ' });
    return true;
  }
  const body = await readJsonBody(req);
  if (typeof body.is_active !== 'boolean') {
    sendJson(res, 400, { success: false, message: 'กรุณาระบุสถานะ is_active (true หรือ false)' });
    return true;
  }
  const nextActive = body.is_active;
  if (!nextActive && currentAuth.auth_id && currentAuth.auth_id === authId) {
    sendJson(res, 400, { success: false, code: 'CANNOT_DEACTIVATE_SELF', message: 'ไม่สามารถปิดการใช้งานบัญชีที่กำลังล็อกอินอยู่ของตนเองได้' });
    return true;
  }
  if (!nextActive && isSuperAdminRole(target)) {
    const activeSupers = storage.listUsersAuth({ includeInactive: false }).filter(isSuperAdminRole);
    if (activeSupers.length <= 1) {
      sendJson(res, 400, { success: false, code: 'LAST_SUPER_ADMIN', message: 'ต้องมีบัญชี SUPER_ADMIN ที่ใช้งานอยู่อย่างน้อย 1 บัญชี' });
      return true;
    }
  }
  const updated = storage.setUserAuthActive(authId, nextActive);
  logAudit({
    action: 'SET_USER_AUTH_STATUS',
    unit_id: updated.abac_unit_scope?.[0] || null,
    detail: `${nextActive ? 'เปิดใช้งาน (Active)' : 'ปิดใช้งาน (Inactive)'} บัญชี ${updated.display_name} (${updated.username})`
  });
  sendJson(res, 200, { success: true, data: sanitizeUserAuth(updated) });
  return true;
}

const AUTH_ROUTES = [
  { method: 'GET', path: '/api/auth/status', handler: getAuthStatus },
  { method: 'GET', path: '/api/auth/me', handler: getAuthMe },
  { method: ['PUT', 'DELETE'], path: '/api/auth/me/avatar', handler: updateOrDeleteMyAvatar },
  { method: 'POST', path: '/api/auth/setup', handler: setupSuperAdmin },
  { method: 'POST', path: '/api/auth/login', handler: loginUser },
  { method: 'POST', path: '/api/auth/logout', handler: logoutUser },
  { method: 'GET', path: '/api/auth/sessions', handler: listSessions },
  { method: 'GET', path: '/api/auth/users', handler: listAuthUsers },
  { method: 'POST', path: '/api/auth/users', handler: upsertAuthUser },
  { method: 'POST', pattern: /^\/api\/auth\/users\/([^/]+)\/unlock$/, handler: unlockAuthUser },
  { method: ['POST', 'PATCH'], pattern: /^\/api\/auth\/users\/([^/]+)\/status$/, handler: setAuthUserStatus }
];

async function handleAuthRoutes(req, res, ctx) {
  return dispatchRouteTable(AUTH_ROUTES, req, res, ctx);
}

module.exports = { handleAuthRoutes };
