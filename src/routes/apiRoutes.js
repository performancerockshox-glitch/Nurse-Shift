/**
 * REST API Handlers สำหรับระบบจัดตารางเวรพยาบาล RN & PN (เวร 12 ชม. D 07:00-19:00 / N 19:00-07:00)
 * รองรับเงื่อนไขเพิ่มเติมครบชุด:
 *  - ห้าม D เกิน 3 วันติด / ห้าม N เกิน 3 วันติด (สูงสุด 3 วันติด) / ห้าม N->D 24 ชม.
 *  - ขอหยุดต่อเนื่องห้ามเกิน 9 วัน
 *  - ปรับโควตาการหยุด เพิ่ม (+) / ลด (-) เองได้ทั้งระดับแผนกและรายบุคคล
 *  - ห้ามจองเวรเกิน 2 เดือนล่วงหน้า
 */

const {
  OFF_CODES,
  isOffOrUnassignedCode,
  getPendingBookingsMapForStaff,
  getCurrentThaiDate,
  addDaysIso,
  enumerateDateRange,
  getMonthDays,
  checkAdvanceBookingHorizon,
  getEffectiveDailyShiftQuota,
  checkShiftTotalQuotaRule,
  checkOffDaysRules,
  checkSingleAssignmentRules,
  evaluateUnitMonthRoster,
  validateSwapRequest,
  getOnDutyStaffAt
} = require('../services/rosterValidator');
const { generateUnitMonthlyRoster } = require('../services/autoRosterGenerator');
const { hashPin } = require('../db/storageEngine');
const { INITIAL_THAI_HOLIDAYS, parseThaiHolidaysIcs } = require('../db/thaiHolidaysSeed');

function sanitizeStaff(st) {
  if (!st) return null;
  const { pin_hash, ...rest } = st;
  return {
    ...rest,
    has_custom_pin: Boolean(pin_hash)
  };
}

function sanitizeUserAuth(u) {
  if (!u) return null;
  const isLocked = Boolean(u.locked_until && new Date(u.locked_until).getTime() > Date.now());
  return {
    auth_id: u.auth_id,
    staff_id: u.staff_id || null,
    username: u.username,
    display_name: u.display_name || u.username,
    rbac_role: u.rbac_role,
    abac_unit_scope: u.abac_unit_scope || [],
    failed_attempts: Number(u.failed_attempts || 0),
    locked_until: u.locked_until || null,
    is_locked: isLocked,
    last_login_at: u.last_login_at || null,
    is_active: Boolean(u.is_active)
  };
}

function parseCookies(req) {
  const header = String(req.headers?.cookie || '');
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch (e) { out[k] = v; }
  }
  return out;
}

function buildSessionCookie(token, maxAgeSeconds = 12 * 3600) {
  if (!token) {
    return 'snr_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
  }
  return `snr_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

const ADMIN_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);
const MANAGER_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'HEAD_NURSE']);
const SELF_SERVICE_ROLES = new Set(['NURSE', 'RN', 'PN']);

function getCurrentThaiMonth() {
  return getCurrentThaiDate().slice(0, 7);
}

function createApiHandler(storage, config = {}) {
  const seededUnitMonths = new Set();

  function ensureInitialDemoRoster(unit, monthStr) {
    if (!config.seedDemoData) return;
    const key = `${unit.unit_id}_${monthStr}`;
    if (seededUnitMonths.has(key)) return;
    seededUnitMonths.add(key);

    const { days } = getMonthDays(monthStr);
    const existing = storage.getRosterRange({
      unitId: unit.unit_id,
      startDate: days[0],
      endDate: days[days.length - 1]
    });

    if (existing.length === 0 && monthStr === getCurrentThaiMonth()) {
      const recentLogs = storage.getAuditLogs(unit.unit_id, 200);
      const alreadyHandledMonth = recentLogs.some(log =>
        (log.action === 'CLEAR_ROSTER' || log.action === 'AUTO_SEED') &&
        String(log.detail || '').includes(monthStr)
      );
      if (alreadyHandledMonth) return;

      generateUnitMonthlyRoster({ storage, unit, monthStr, preserveLeaves: true, preserveApproved: true });
      storage.addAuditLog({
        action: 'AUTO_SEED',
        actor: 'ระบบอัตโนมัติ',
        unit_id: unit.unit_id,
        detail: `สร้างร่างตารางเวรเริ่มต้นเดือน ${monthStr} (เวร D 07:00-19:00 / เวร N 19:00-07:00)`
      });
    }
  }

  function buildFullRosterResponse(unitId, monthStr) {
    const unit = storage.getUnitById(unitId) || storage.getUnits()[0];
    if (!unit) {
      throw new Error('ไม่พบข้อมูลแผนก/หอผู้ป่วย');
    }
    ensureInitialDemoRoster(unit, monthStr);

    const { days, lookbackStartIso } = getMonthDays(monthStr);
    const allUnitsMap = {};
    for (const u of storage.getUnits()) allUnitsMap[u.unit_id] = u;

    const assignedStaffList = storage.getStaff({ unitId: unit.unit_id });
    const monthRosterAllUnits = storage.getRosterRange({
      startDate: lookbackStartIso,
      endDate: days[days.length - 1]
    });
    const rosterEntries = monthRosterAllUnits.filter(r => r.unit_id === unit.unit_id);

    const assignedStaffMap = new Map(assignedStaffList.map(s => [s.staff_id, s]));
    const extraStaffIdsInMonth = new Set(
      rosterEntries
        .filter(r => r.work_date >= days[0] && r.work_date <= days[days.length - 1] && !assignedStaffMap.has(r.staff_id))
        .map(r => r.staff_id)
    );
    const staffList = [...assignedStaffList];
    if (extraStaffIdsInMonth.size > 0) {
      for (const s of storage.getStaff()) {
        if (extraStaffIdsInMonth.has(s.staff_id)) staffList.push(s);
      }
    }

    const activeStaff = staffList.filter(s => s.status === 'ACTIVE');
    const activeStaffIdSet = new Set(activeStaff.map(s => s.staff_id));
    const crossUnitCellsMap = {};
    for (const r of monthRosterAllUnits) {
      if (r.unit_id !== unit.unit_id && activeStaffIdSet.has(r.staff_id) && r.work_date >= days[0] && r.work_date <= days[days.length - 1]) {
        if (!crossUnitCellsMap[r.staff_id]) crossUnitCellsMap[r.staff_id] = {};
        crossUnitCellsMap[r.staff_id][r.work_date] = {
          unit_id: r.unit_id,
          unit_name: allUnitsMap[r.unit_id]?.unit_name || r.unit_id,
          shift_code: r.shift_code,
          is_overtime: Boolean(r.is_overtime)
        };
      }
    }
    const allPoolStaffRaw = storage.getStaff({ activeOnly: true });
    const allPoolStaff = allPoolStaffRaw.map(sanitizeStaff);
    const shiftMap = storage.getShiftMap();
    const quotaMap = storage.getMonthlyQuotasMap(monthStr);
    const dailyShiftQuotaMap = storage.getDailyShiftQuotasMap(unit.unit_id, days[0], days[days.length - 1]);
    const holidayMap = storage.getHolidaysMap({ startDate: days[0], endDate: days[days.length - 1], activeOnly: true });
    const horizon = checkAdvanceBookingHorizon(monthStr);

    const evaluation = evaluateUnitMonthRoster({
      unit,
      staffList: activeStaff,
      rosterEntries,
      shiftMap,
      monthStr,
      quotaMap,
      dailyShiftQuotaMap,
      holidayMap
    });
    const allPoolStats = evaluateUnitMonthRoster({
      unit,
      staffList: allPoolStaffRaw,
      rosterEntries: monthRosterAllUnits,
      shiftMap,
      monthStr,
      quotaMap,
      dailyShiftQuotaMap,
      holidayMap
    }).staffStats;

    const monthEntries = rosterEntries.filter(r => r.work_date >= days[0] && r.work_date <= days[days.length - 1]);
    const isPublished = monthEntries.length > 0 && monthEntries.every(r => r.roster_status === 'PUBLISHED');

    return {
      unit,
      month: monthStr,
      maxAllowedMonth: horizon.maxAllowedMonth,
      bookingOpenTime: horizon.bookingOpenTime,
      isWaitingFor0800OnDay1: horizon.isWaitingFor0800OnDay1,
      nextUnlockMonth: horizon.nextUnlockMonth,
      nextUnlockDate: horizon.nextUnlockDate,
      nextUnlockAtThai: horizon.nextUnlockAtThai,
      isBeyondAdvanceLimit: !horizon.valid,
      advanceLimitMessage: horizon.valid ? null : horizon.message,
      isPublished,
      shifts: storage.getShifts(),
      staff: activeStaff.map(sanitizeStaff),
      allUnitStaff: staffList.map(sanitizeStaff),
      allPoolStaff,
      allPoolStats,
      crossUnitCellsMap,
      quotaMap,
      dailyShiftQuotaMap,
      holidayMap,
      holidays: Object.values(holidayMap),
      rosterEntries: monthEntries,
      evaluation
    };
  }

  return async function handleApi(req, res, { pathname, query, readJsonBody, sendJson }) {
    try {
      function extractSessionToken() {
        const authHdr = String(req.headers?.authorization || '');
        if (authHdr.toLowerCase().startsWith('bearer ')) {
          return authHdr.slice(7).trim();
        }
        const cookies = parseCookies(req);
        return cookies.snr_session || '';
      }

      function resolveRequestAuth() {
        const token = extractSessionToken();
        if (!token) return null;
        const sess = storage.getSessionByToken(token);
        if (!sess) return null;
        const authRec = sess.auth_id ? storage.getUserAuthById(sess.auth_id) : (sess.staff_id ? storage.getUserAuthByStaffId(sess.staff_id) : null);
        if (authRec && !authRec.is_active) return null;
        const staff = sess.staff_id ? storage.getStaffById(sess.staff_id) : null;
        if (sess.staff_id === 'ADMIN_MASTER') {
          return {
            authenticated: true,
            token,
            session_id: sess.session_id,
            auth_id: null,
            staff_id: 'ADMIN_MASTER',
            username: 'admin_master',
            displayName: 'หัวหน้าพยาบาล (Head Nurse)',
            rbac_role: 'ADMIN',
            abac_unit_scope: [],
            primary_unit_id: ''
          };
        }
        if (!authRec && !staff) return null;
        return {
          authenticated: true,
          token,
          session_id: sess.session_id,
          auth_id: authRec?.auth_id || null,
          staff_id: authRec?.staff_id || staff?.staff_id || null,
          username: authRec?.username || staff?.employee_code || staff?.staff_id || '',
          displayName: authRec?.display_name || staff?.full_name || authRec?.username || 'ผู้ใช้งานระบบ',
          rbac_role: authRec?.rbac_role || (staff?.clinical_ladder === 'HEAD' ? 'HEAD_NURSE' : (staff?.staff_type === 'PN' ? 'PN' : 'RN')),
          abac_unit_scope: authRec?.abac_unit_scope || (staff?.primary_unit_id ? [staff.primary_unit_id] : []),
          primary_unit_id: staff?.primary_unit_id || authRec?.abac_unit_scope?.[0] || ''
        };
      }

      const currentAuth = resolveRequestAuth();

      function logAudit({ action, actor, unit_id = null, detail }) {
        return storage.addAuditLog({
          action,
          actor: currentAuth?.displayName || actor || 'หัวหน้าพยาบาล (Head Nurse)',
          unit_id,
          detail
        });
      }

      function requireAuth(allowedRoles = null, unitIdToCheck = null) {
        if (!currentAuth) {
          sendJson(res, 401, {
            success: false,
            code: 'AUTH_REQUIRED',
            message: 'กรุณาเข้าสู่ระบบก่อนใช้งานหรือปรับปรุงข้อมูล'
          });
          return false;
        }
        if (allowedRoles && !allowedRoles.has(currentAuth.rbac_role)) {
          sendJson(res, 403, {
            success: false,
            code: 'FORBIDDEN_ROLE',
            message: 'บัญชีของท่านไม่มีสิทธิ์ดำเนินการในส่วนนี้'
          });
          return false;
        }
        if (unitIdToCheck && currentAuth.rbac_role === 'HEAD_NURSE') {
          const scope = currentAuth.abac_unit_scope || [];
          if (scope.length > 0 && !scope.includes(unitIdToCheck)) {
            sendJson(res, 403, {
              success: false,
              code: 'FORBIDDEN_UNIT_SCOPE',
              message: `บัญชีหัวหน้าแผนกไม่มีสิทธิ์จัดการข้อมูลของแผนก ${unitIdToCheck}`
            });
            return false;
          }
        }
        return true;
      }

      function getAdminAccountCount() {
        return storage.listUsersAuth({ includeInactive: false })
          .filter(u => ['SUPER_ADMIN', 'ADMIN', 'HEAD_NURSE'].includes(u.rbac_role))
          .length;
      }

      // 0A. GET /api/auth/status & GET /api/auth/me (Public)
      if (req.method === 'GET' && pathname === '/api/auth/status') {
        const adminCount = getAdminAccountCount();
        const hospitalName = storage.getSetting('hospital_name', '') || config.hospitalName || 'ศูนย์การแพทย์กาญจนาภิเษก';
        return sendJson(res, 200, {
          success: true,
          needsSetup: adminCount === 0,
          adminCount,
          hospitalName,
          seedDemoData: Boolean(config.seedDemoData)
        });
      }

      if (req.method === 'GET' && pathname === '/api/auth/me') {
        const adminCount = getAdminAccountCount();
        const hospitalName = storage.getSetting('hospital_name', '') || config.hospitalName || 'ศูนย์การแพทย์กาญจนาภิเษก';
        return sendJson(res, 200, {
          success: true,
          authenticated: Boolean(currentAuth),
          needsSetup: adminCount === 0,
          hospitalName,
          user: currentAuth ? {
            auth_id: currentAuth.auth_id,
            staff_id: currentAuth.staff_id,
            username: currentAuth.username,
            display_name: currentAuth.displayName,
            rbac_role: currentAuth.rbac_role,
            abac_unit_scope: currentAuth.abac_unit_scope,
            primary_unit_id: currentAuth.primary_unit_id
          } : null
        });
      }

      // 0B. POST /api/auth/setup — สร้างบัญชี SUPER_ADMIN คนแรกเมื่อฐานข้อมูลยังไม่มีผู้ดูแล
      if (req.method === 'POST' && pathname === '/api/auth/setup') {
        if (getAdminAccountCount() > 0) {
          return sendJson(res, 409, {
            success: false,
            code: 'SETUP_ALREADY_COMPLETED',
            message: 'ระบบมีบัญชีผู้ดูแลระบบอยู่แล้ว กรุณาเข้าสู่ระบบด้วยบัญชีที่มีอยู่'
          });
        }
        const body = await readJsonBody(req);
        const displayName = String(body.display_name || '').trim();
        const username = String(body.username || '').trim().toLowerCase();
        const password = String(body.password || '').trim();
        const pin = String(body.pin || '').trim();
        const hospName = String(body.hospital_name || '').trim();

        if (!displayName || username.length < 3 || password.length < 4) {
          return sendJson(res, 400, {
            success: false,
            message: 'กรุณาระบุชื่อ-นามสกุล, Username (อย่างน้อย 3 ตัวอักษร) และรหัสผ่าน (อย่างน้อย 4 ตัวอักษร)'
          });
        }
        if (hospName) {
          storage.setSetting('hospital_name', hospName, 'ชื่อสถานพยาบาล / ฝ่ายการพยาบาล');
        }
        if (pin) {
          storage.setSetting('clear_roster_password_hash', hashPin(pin), 'รหัสผ่านกลางสำหรับล้างตารางและผู้ดูแลระบบ (เข้ารหัส scrypt)');
        }

        const created = storage.upsertUserAuth({
          auth_id: 'AUTH-SUPERADMIN-01',
          username,
          display_name: displayName,
          password,
          pin: pin || undefined,
          rbac_role: 'SUPER_ADMIN',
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
        return sendJson(res, 200, {
          success: true,
          session,
          user: sanitizeUserAuth(created)
        }, { 'Set-Cookie': buildSessionCookie(session.token) });
      }

      // 0C. POST /api/auth/login — เข้าสู่ระบบด้วย Username/รหัสพนักงาน + Password/PIN
      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const loginKey = String(body.username || body.staff_id || '').trim().toLowerCase();
        const secret = String(body.password || body.pin || '').trim();
        if (!loginKey || !secret) {
          return sendJson(res, 400, {
            success: false,
            message: 'กรุณากรอกชื่อผู้ใช้ (Username) และรหัสผ่าน'
          });
        }

        let authRec = storage.getUserAuthByUsername(loginKey);
        if (!authRec) {
          authRec = storage.getUserAuthByStaffId(loginKey.toUpperCase());
        }
        if (!authRec || !authRec.is_active) {
          return sendJson(res, 401, {
            success: false,
            code: 'INVALID_CREDENTIALS',
            message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'
          });
        }
        if (authRec.locked_until && new Date(authRec.locked_until).getTime() > Date.now()) {
          return sendJson(res, 423, {
            success: false,
            code: 'ACCOUNT_LOCKED',
            message: 'บัญชีถูกล็อกชั่วคราวเนื่องจากใส่รหัสผ่านผิดเกินกำหนด กรุณาติดต่อผู้ดูแลระบบหรือรอ 15 นาที'
          });
        }
        if (!storage.verifyAuthSecret(authRec, secret)) {
          const updatedFail = storage.recordFailedLogin(authRec.auth_id, 5, 15);
          if (updatedFail?.locked_until && new Date(updatedFail.locked_until).getTime() > Date.now()) {
            return sendJson(res, 423, {
              success: false,
              code: 'ACCOUNT_LOCKED',
              message: 'ใส่รหัสผ่านผิดครบ 5 ครั้ง บัญชีถูกล็อกชั่วคราว 15 นาที'
            });
          }
          return sendJson(res, 401, {
            success: false,
            code: 'INVALID_CREDENTIALS',
            message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'
          });
        }

        const session = storage.createSession({
          auth_id: authRec.auth_id,
          staff_id: authRec.staff_id || null,
          device_info: String(req.headers['user-agent'] || '').slice(0, 160),
          ip_address: String(req.socket?.remoteAddress || '')
        });
        storage.addAuditLog({
          action: 'USER_LOGIN',
          actor: authRec.display_name || authRec.username,
          unit_id: authRec.abac_unit_scope?.[0] || null,
          detail: `เข้าสู่ระบบสำเร็จ (${authRec.username} • ${authRec.rbac_role})`
        });
        return sendJson(res, 200, {
          success: true,
          session,
          user: sanitizeUserAuth(authRec)
        }, { 'Set-Cookie': buildSessionCookie(session.token) });
      }

      // 0D. GET/POST /api/auth/users & Unlock (SUPER_ADMIN / ADMIN only)
      if (pathname === '/api/auth/users') {
        if (!requireAuth(ADMIN_ROLES)) return;
        if (req.method === 'GET') {
          return sendJson(res, 200, {
            success: true,
            data: storage.listUsersAuth({ includeInactive: true }).map(sanitizeUserAuth)
          });
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          const username = String(body.username || '').trim().toLowerCase();
          const displayName = String(body.display_name || '').trim();
          if (!username || !displayName) {
            return sendJson(res, 400, { success: false, message: 'กรุณาระบุ Username และชื่อ-นามสกุลผู้ใช้งาน' });
          }
          const authIdParam = body.auth_id ? String(body.auth_id).trim() : '';
          const existingByTarget = authIdParam
            ? storage.getUserAuthById(authIdParam)
            : storage.getUserAuthByUsername(username);
          const requestedRole = String(body.rbac_role || existingByTarget?.rbac_role || 'ADMIN').toUpperCase();
          if ((requestedRole === 'SUPER_ADMIN' || existingByTarget?.rbac_role === 'SUPER_ADMIN') && currentAuth.rbac_role !== 'SUPER_ADMIN') {
            return sendJson(res, 403, {
              success: false,
              code: 'FORBIDDEN_ROLE',
              message: 'เฉพาะผู้ดูแลสูงสุด (SUPER_ADMIN) เท่านั้นที่สามารถสร้างหรือแก้ไขบัญชี SUPER_ADMIN ได้'
            });
          }
          if (existingByTarget?.rbac_role === 'SUPER_ADMIN' && requestedRole !== 'SUPER_ADMIN') {
            const activeSupers = storage.listUsersAuth({ includeInactive: false })
              .filter(u => u.rbac_role === 'SUPER_ADMIN');
            if (activeSupers.length <= 1 && existingByTarget.is_active) {
              return sendJson(res, 400, {
                success: false,
                code: 'LAST_SUPER_ADMIN',
                message: 'ต้องมีบัญชี SUPER_ADMIN ที่ใช้งานอยู่อย่างน้อย 1 บัญชี'
              });
            }
          }
          let saved = storage.upsertUserAuth({
            auth_id: authIdParam || undefined,
            staff_id: body.staff_id !== undefined ? body.staff_id : (existingByTarget?.staff_id || null),
            username,
            display_name: displayName,
            password: body.password || undefined,
            pin: body.pin || undefined,
            rbac_role: requestedRole,
            abac_unit_scope: Array.isArray(body.abac_unit_scope) ? body.abac_unit_scope : [],
            is_active: body.is_active !== undefined ? Boolean(body.is_active) : (existingByTarget ? Boolean(existingByTarget.is_active) : true)
          });
          saved = storage.syncAuthUserToNursingStaff(saved, String(body.default_unit_id || '').trim());
          logAudit({
            action: 'UPSERT_USER_AUTH',
            unit_id: saved.abac_unit_scope?.[0] || null,
            detail: `บันทึกบัญชีผู้ใช้ ${saved.display_name} (${saved.username} • ${saved.rbac_role})`
          });
          return sendJson(res, 200, { success: true, data: sanitizeUserAuth(saved) });
        }
      }

      const unlockMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/unlock$/);
      if (unlockMatch && req.method === 'POST') {
        if (!requireAuth(ADMIN_ROLES)) return;
        const authId = decodeURIComponent(unlockMatch[1]);
        const unlocked = storage.unlockUserAuth(authId);
        if (!unlocked) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบบัญชีผู้ใช้งานที่ระบุ' });
        }
        logAudit({
          action: 'UNLOCK_USER_AUTH',
          unit_id: null,
          detail: `ปลดล็อกบัญชีผู้ใช้งาน ${unlocked.username}`
        });
        return sendJson(res, 200, { success: true, data: sanitizeUserAuth(unlocked) });
      }

      const statusMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/status$/);
      if (statusMatch && (req.method === 'POST' || req.method === 'PATCH')) {
        if (!requireAuth(new Set(['SUPER_ADMIN']))) return;
        const authId = decodeURIComponent(statusMatch[1]);
        const target = storage.getUserAuthById(authId);
        if (!target) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบบัญชีผู้ใช้งานที่ระบุ' });
        }
        const body = await readJsonBody(req);
        if (typeof body.is_active !== 'boolean') {
          return sendJson(res, 400, { success: false, message: 'กรุณาระบุสถานะ is_active (true หรือ false)' });
        }
        const nextActive = body.is_active;
        if (!nextActive && currentAuth.auth_id && currentAuth.auth_id === authId) {
          return sendJson(res, 400, {
            success: false,
            code: 'CANNOT_DEACTIVATE_SELF',
            message: 'ไม่สามารถปิดการใช้งานบัญชีที่กำลังล็อกอินอยู่ของตนเองได้'
          });
        }
        if (!nextActive && target.rbac_role === 'SUPER_ADMIN') {
          const activeSupers = storage.listUsersAuth({ includeInactive: false })
            .filter(u => u.rbac_role === 'SUPER_ADMIN');
          if (activeSupers.length <= 1) {
            return sendJson(res, 400, {
              success: false,
              code: 'LAST_SUPER_ADMIN',
              message: 'ต้องมีบัญชี SUPER_ADMIN ที่ใช้งานอยู่อย่างน้อย 1 บัญชี'
            });
          }
        }
        const updated = storage.setUserAuthActive(authId, nextActive);
        logAudit({
          action: 'SET_USER_AUTH_STATUS',
          unit_id: updated.abac_unit_scope?.[0] || null,
          detail: `${nextActive ? 'เปิดใช้งาน (Active)' : 'ปิดใช้งาน (Inactive)'} บัญชี ${updated.display_name} (${updated.username})`
        });
        return sendJson(res, 200, { success: true, data: sanitizeUserAuth(updated) });
      }

      // 1. GET /api/health
      if (req.method === 'GET' && pathname === '/api/health') {
        const live = getOnDutyStaffAt({ storage });
        const horizon = checkAdvanceBookingHorizon(getCurrentThaiMonth());
        return sendJson(res, 200, {
          success: true,
          status: 'ok',
          hospitalName: config.hospitalName || 'ศูนย์การแพทย์กาญจนาภิเษก',
          storageDriver: storage.driverName,
          thaiDate: getCurrentThaiDate(),
          maxAllowedMonth: horizon.maxAllowedMonth,
          bookingOpenTime: horizon.bookingOpenTime,
          isWaitingFor0800OnDay1: horizon.isWaitingFor0800OnDay1,
          nextUnlockMonth: horizon.nextUnlockMonth,
          nextUnlockDate: horizon.nextUnlockDate,
          nextUnlockAtThai: horizon.nextUnlockAtThai,
          activeShiftNow: live.activeShiftHint,
          totalOnDutyNow: live.onDuty.length
        });
      }

      // 2. GET /api/bootstrap
      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        if (!requireAuth()) return;
        const currentMonth = getCurrentThaiMonth();
        const horizon = checkAdvanceBookingHorizon(currentMonth);
        const unitStaffCounts = {};
        for (const u of storage.getUnits()) unitStaffCounts[u.unit_id] = 0;
        const activePool = storage.getStaff({ activeOnly: true });
        for (const st of activePool) {
          const uList = (Array.isArray(st.assigned_units) && st.assigned_units.length > 0)
            ? st.assigned_units
            : (st.primary_unit_id ? [st.primary_unit_id] : []);
          for (const uid of uList) {
            unitStaffCounts[uid] = (unitStaffCounts[uid] || 0) + 1;
          }
        }
        const dbSettings = storage.getSettingsMap ? storage.getSettingsMap() : {};
        const publicSettings = {
          hospital_name: dbSettings.hospital_name || config.hospitalName || 'ศูนย์การแพทย์กาญจนาภิเษก',
          advance_booking_max_months: Number(dbSettings.advance_booking_max_months || 2),
          booking_open_day: Number(dbSettings.booking_open_day || 1),
          booking_open_hour: Number(dbSettings.booking_open_hour || 8)
        };
        return sendJson(res, 200, {
          success: true,
          hospitalName: publicSettings.hospital_name,
          storageDriver: storage.driverName,
          seedDemoData: Boolean(config.seedDemoData),
          settings: publicSettings,
          skillsByType: storage.getSkillsByType ? storage.getSkillsByType() : { RN: [], PN: [] },
          currentMonth,
          todayDate: getCurrentThaiDate(),
          maxAllowedMonth: horizon.maxAllowedMonth,
          bookingOpenTime: horizon.bookingOpenTime,
          isWaitingFor0800OnDay1: horizon.isWaitingFor0800OnDay1,
          nextUnlockMonth: horizon.nextUnlockMonth,
          nextUnlockDate: horizon.nextUnlockDate,
          nextUnlockAtThai: horizon.nextUnlockAtThai,
          units: storage.getUnits(),
          unitStaffCounts,
          shifts: storage.getShifts(),
          holidays: storage.getHolidays({ activeOnly: true })
        });
      }

      // 2A-1. GET / PUT /api/settings — จัดการค่าตั้งค่าระบบกลางในฐานข้อมูล (m_system_settings)
      if (pathname === '/api/settings') {
        if (req.method === 'GET') {
          if (!requireAuth(MANAGER_ROLES)) return;
          const dbSettings = storage.getSettingsMap();
          return sendJson(res, 200, {
            success: true,
            data: {
              hospital_name: dbSettings.hospital_name || config.hospitalName || 'ศูนย์การแพทย์กาญจนาภิเษก',
              advance_booking_max_months: Number(dbSettings.advance_booking_max_months || 2),
              booking_open_day: Number(dbSettings.booking_open_day || 1),
              booking_open_hour: Number(dbSettings.booking_open_hour || 8),
              has_master_password: Boolean(dbSettings.clear_roster_password_hash)
            }
          });
        }
        if (req.method === 'PUT') {
          if (!requireAuth(ADMIN_ROLES)) return;
          const body = await readJsonBody(req);
          if (body.hospital_name !== undefined && String(body.hospital_name).trim()) {
            storage.setSetting('hospital_name', String(body.hospital_name).trim(), 'ชื่อสถานพยาบาล / ฝ่ายการพยาบาล');
          }
          if (body.advance_booking_max_months !== undefined) {
            const m = Math.min(12, Math.max(1, Number(body.advance_booking_max_months) || 2));
            storage.setSetting('advance_booking_max_months', String(m), 'จำนวนเดือนสูงสุดที่อนุญาตให้จองเวรล่วงหน้า');
          }
          if (body.booking_open_day !== undefined) {
            const d = Math.min(28, Math.max(1, Number(body.booking_open_day) || 1));
            storage.setSetting('booking_open_day', String(d), 'วันที่เปิดรอบการจองเดือนใหม่');
          }
          if (body.booking_open_hour !== undefined) {
            const h = Math.min(23, Math.max(0, Number(body.booking_open_hour) || 8));
            storage.setSetting('booking_open_hour', String(h), 'ชั่วโมงที่เปิดรอบการจองเดือนใหม่ (เวลาไทย)');
          }
          if (body.clear_roster_password !== undefined && String(body.clear_roster_password).trim()) {
            storage.setSetting('clear_roster_password_hash', hashPin(body.clear_roster_password), 'รหัสผ่านกลางสำหรับล้างตารางและผู้ดูแลระบบ (เข้ารหัส scrypt)');
          }
          storage.addAuditLog({
            action: 'UPDATE_SETTINGS',
            unit_id: null,
            detail: 'อัปเดตค่าตั้งค่าระบบกลางในฐานข้อมูล (m_system_settings)'
          });
          const updated = storage.getSettingsMap();
          return sendJson(res, 200, {
            success: true,
            data: {
              hospital_name: updated.hospital_name,
              advance_booking_max_months: Number(updated.advance_booking_max_months || 2),
              booking_open_day: Number(updated.booking_open_day || 1),
              booking_open_hour: Number(updated.booking_open_hour || 8),
              has_master_password: Boolean(updated.clear_roster_password_hash)
            }
          });
        }
      }

      // 2A-2. GET / POST /api/skills — จัดการรายการทักษะเฉพาะทางมาตรฐานในฐานข้อมูล (m_nursing_skills)
      if (pathname === '/api/skills') {
        if (req.method === 'GET') {
          if (!requireAuth()) return;
          return sendJson(res, 200, {
            success: true,
            data: storage.getSkills(query.staffType || null),
            byType: storage.getSkillsByType()
          });
        }
        if (req.method === 'POST') {
          if (!requireAuth(MANAGER_ROLES)) return;
          const body = await readJsonBody(req);
          const skillName = String(body.skill_name || '').trim();
          if (!skillName) {
            return sendJson(res, 400, { success: false, message: 'กรุณาระบุชื่อทักษะเฉพาะทาง' });
          }
          const saved = storage.addSkill({
            staff_type: body.staff_type || 'RN',
            skill_name: skillName
          });
          return sendJson(res, 200, { success: true, data: saved, byType: storage.getSkillsByType() });
        }
      }

      // 2B. GET /api/nurse/directory — รายชื่อแผนกและบุคลากรแบบย่อสำหรับหน้าเข้าสู่ระบบพยาบาล (/nurse)
      if (req.method === 'GET' && pathname === '/api/nurse/directory') {
        const units = storage.getUnits();
        const activeStaff = storage.getStaff({ activeOnly: true });
        const staffList = activeStaff.map(s => {
          const digits = String(s.phone || '').replace(/\D/g, '');
          const pinHint = digits.length >= 4 ? digits.slice(-4) : '0000';
          return {
            staff_id: s.staff_id,
            employee_code: s.employee_code,
            full_name: s.full_name,
            staff_type: s.staff_type,
            clinical_ladder: s.clinical_ladder,
            primary_unit_id: s.primary_unit_id || '',
            assigned_units: s.assigned_units || [],
            pin_demo_hint: pinHint
          };
        });
        return sendJson(res, 200, {
          success: true,
          hospitalName: config.hospitalName || 'ศูนย์การแพทย์กาญจนาภิเษก',
          currentMonth: getCurrentThaiMonth(),
          todayDate: getCurrentThaiDate(),
          units,
          staff: staffList
        });
      }

      // 2C. POST /api/nurse/login — ยืนยันตัวตนพยาบาลด้วยรหัสพนักงาน/staff_id + เลข 4 ตัวท้ายเบอร์โทร
      if (req.method === 'POST' && pathname === '/api/nurse/login') {
        const body = await readJsonBody(req);
        const queryKey = String(body.staff_id || body.employee_code || '').trim().toUpperCase();
        const inputPin = String(body.pin || '').replace(/\D/g, '');
        if (!queryKey) {
          return sendJson(res, 400, { success: false, message: 'กรุณาเลือกชื่อบุคลากรหรือระบุรหัสพนักงาน' });
        }
        const activeStaff = storage.getStaff({ activeOnly: true });
        const staff = activeStaff.find(
          s => String(s.staff_id).toUpperCase() === queryKey || String(s.employee_code).toUpperCase() === queryKey
        );
        if (!staff) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรในระบบ' });
        }
        if (!storage.verifyStaffPin(staff, inputPin)) {
          return sendJson(res, 401, {
            success: false,
            code: 'INVALID_PIN',
            message: 'รหัส PIN ยืนยันตัวตนไม่ถูกต้อง'
          });
        }
        const authRec = storage.getUserAuthByStaffId(staff.staff_id);
        if (authRec && !authRec.is_active) {
          return sendJson(res, 403, {
            success: false,
            code: 'ACCOUNT_INACTIVE',
            message: 'บัญชีผู้ใช้งานถูกปิดการใช้งาน (Inactive) กรุณาติดต่อผู้ดูแลระบบ'
          });
        }
        const session = storage.createSession({
          auth_id: authRec?.auth_id || null,
          staff_id: staff.staff_id,
          device_info: String(req.headers['user-agent'] || '').slice(0, 160),
          ip_address: String(req.socket?.remoteAddress || '')
        });
        return sendJson(res, 200, {
          success: true,
          session,
          profile: {
            staff_id: staff.staff_id,
            employee_code: staff.employee_code,
            prefix: staff.prefix,
            first_name: staff.first_name,
            last_name: staff.last_name,
            full_name: staff.full_name,
            staff_type: staff.staff_type,
            clinical_ladder: staff.clinical_ladder,
            primary_unit_id: staff.primary_unit_id,
            skills: staff.skills || [],
            is_float_pool: Boolean(staff.is_float_pool)
          }
        }, { 'Set-Cookie': buildSessionCookie(session.token) });
      }

      // 2D. GET /api/nurse/me-roster — ข้อมูลปฏิทินส่วนตัว โควตาว่างรายวัน และ Pre-Check กฎเหล็กเฉพาะพยาบาลคนนั้น (PDPA-Safe)
      if (req.method === 'GET' && pathname === '/api/nurse/me-roster') {
        if (!requireAuth()) return;
        const staffId = String(query.staffId || '').trim();
        if (SELF_SERVICE_ROLES.has(currentAuth.rbac_role) && currentAuth.staff_id && currentAuth.staff_id !== staffId) {
          return sendJson(res, 403, {
            success: false,
            code: 'FORBIDDEN_SELF_ONLY',
            message: 'สามารถดูตารางเวรส่วนตัวได้เฉพาะข้อมูลของตนเองเท่านั้น'
          });
        }
        const monthStr = query.month || getCurrentThaiMonth();
        const staff = storage.getStaffById(staffId);
        if (!staff || staff.status !== 'ACTIVE') {
          return sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรที่ระบุ' });
        }
        const requestedUnitId = String(query.unitId || '').trim();
        const unit = (requestedUnitId ? storage.getUnitById(requestedUnitId) : null)
          || storage.getUnitById(staff.assigned_units?.[0] || staff.primary_unit_id)
          || storage.getUnits()[0];
        if (!unit) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนกของบุคลากร' });
        }

        const full = buildFullRosterResponse(unit.unit_id, monthStr);
        const days = full.evaluation.days;
        const myCells = full.evaluation.cellMap[staff.staff_id] || {};
        const myStats = full.evaluation.staffStats.find(s => s.staff_id === staff.staff_id) || {
          staff_id: staff.staff_id,
          count_d: 0,
          count_n: 0,
          count_holiday_work: 0,
          holiday_work_dates: [],
          count_ot: 0,
          used_off_total: 0,
          off_quota: unit.default_off_quota ?? 15,
          remaining_off_quota: unit.default_off_quota ?? 15,
          total_hours: 0,
          regular_allowance: 0,
          holiday_allowance: 0,
          ot_allowance: 0,
          total_allowance: 0
        };

        const staffNameMap = {};
        for (const s of full.allUnitStaff) staffNameMap[s.staff_id] = s.full_name;

        const allUnitSwaps = storage.getSwaps(unit.unit_id);
        const myRequests = allUnitSwaps
          .filter(sw => sw.requester_staff_id === staff.staff_id || sw.target_staff_id === staff.staff_id)
          .map(sw => ({
            ...sw,
            is_requester: sw.requester_staff_id === staff.staff_id,
            requester_name: staffNameMap[sw.requester_staff_id] || sw.requester_staff_id,
            target_name: sw.target_staff_id ? (staffNameMap[sw.target_staff_id] || sw.target_staff_id) : '-'
          }));

        // สร้างแผนที่คำขอ PENDING รายวันของพยาบาลคนนี้เพื่อแสดงป้าย ⏳ บนปฏิทิน
        const pendingByDate = {};
        for (const sw of myRequests) {
          if (sw.status !== 'PENDING' || !sw.is_requester) continue;
          const ds = sw.request_type === 'PRE_OFF_REQUEST'
            ? enumerateDateRange(sw.requester_date, sw.requester_end_date || sw.requester_date)
            : [sw.requester_date];
          for (const d of ds) {
            pendingByDate[d] = {
              swap_id: sw.swap_id,
              request_type: sw.request_type,
              shift_code: sw.requester_shift_code,
              reason: sw.reason
            };
          }
        }

        // นับจำนวนคำขอ PENDING รายวันแยกตามสายวิชาชีพทั้งแผนก (ให้ตรงกับการจองจริง)
        const activeStaffMap = {};
        for (const s of full.staff) activeStaffMap[s.staff_id] = s;

        const dayAvailability = {};
        for (const iso of days) {
          const hm = full.evaluation.dailyHeatmap[iso];
          const dq = hm?.dailyQuotaMeta;
          const horizonDay = checkAdvanceBookingHorizon(iso);
          const cell = myCells[iso] || null;
          const myPending = pendingByDate[iso] || null;

          // นับโควตาคงเหลือเฉพาะสาย RN หรือ PN ของพยาบาลคนนี้ (รวมคำขอ PENDING ของเพื่อนในแผนก)
          const pendingShiftByStaffD = new Set();
          const pendingShiftByStaffN = new Set();
          const pendingOffByStaff = new Set();
          for (const sw of allUnitSwaps) {
            if (sw.status !== 'PENDING') continue;
            const peer = activeStaffMap[sw.requester_staff_id];
            if (!peer || peer.staff_type !== staff.staff_type) continue;
            if (sw.request_type === 'SHIFT_BOOKING' && sw.requester_date === iso) {
              const sc = String(sw.requester_shift_code || '').toUpperCase();
              if (sc === 'D') pendingShiftByStaffD.add(peer.staff_id);
              if (sc === 'N') pendingShiftByStaffN.add(peer.staff_id);
            } else if (sw.request_type === 'PRE_OFF_REQUEST') {
              const sD = sw.requester_date;
              const eD = sw.requester_end_date || sD;
              if (iso >= sD && iso <= eD) pendingOffByStaff.add(peer.staff_id);
            }
          }

          const isRn = staff.staff_type === 'RN';
          const baseD = isRn ? (hm?.D?.regularRn || 0) : (hm?.D?.regularPn || 0);
          const maxD = isRn ? (dq?.effectiveMaxRnD ?? unit.max_rn_day) : (dq?.effectiveMaxPnD ?? unit.max_pn_day);
          const minD = isRn ? (dq?.effectiveMinRnD ?? unit.min_rn_day) : (dq?.effectiveMinPnD ?? unit.min_pn_day);
          const baseN = isRn ? (hm?.N?.regularRn || 0) : (hm?.N?.regularPn || 0);
          const maxN = isRn ? (dq?.effectiveMaxRnN ?? unit.max_rn_night) : (dq?.effectiveMaxPnN ?? unit.max_pn_night);
          const minN = isRn ? (dq?.effectiveMinRnN ?? unit.min_rn_night) : (dq?.effectiveMinPnN ?? unit.min_pn_night);
          const baseOff = isRn ? (hm?.OFF?.rn || 0) : (hm?.OFF?.pn || 0);
          const maxOff = isRn ? (dq?.maxRnOffToday ?? 0) : (dq?.maxPnOffToday ?? 0);

          // นับรวมคนที่มี PENDING แต่ยังไม่ได้อยู่ในกะนั้นบนตารางจริง
          let extraPendingD = 0;
          for (const sid of pendingShiftByStaffD) {
            if (full.evaluation.cellMap[sid]?.[iso]?.shift_code !== 'D') extraPendingD++;
          }
          let extraPendingN = 0;
          for (const sid of pendingShiftByStaffN) {
            if (full.evaluation.cellMap[sid]?.[iso]?.shift_code !== 'N') extraPendingN++;
          }
          let extraPendingOff = 0;
          for (const sid of pendingOffByStaff) {
            if (!OFF_CODES.has(full.evaluation.cellMap[sid]?.[iso]?.shift_code || '')) extraPendingOff++;
          }

          const usedD = baseD + extraPendingD;
          const usedN = baseN + extraPendingN;
          const usedOff = baseOff + extraPendingOff;

          let canBookD = true;
          let blockReasonD = null;
          let blockCodeD = null;
          let canBookN = true;
          let blockReasonN = null;
          let blockCodeN = null;
          let canRequestOff = true;
          let blockReasonOff = null;
          let blockCodeOff = null;

          if (!horizonDay.valid) {
            canBookD = false;
            canBookN = false;
            canRequestOff = false;
            blockReasonD = blockReasonN = blockReasonOff = horizonDay.message;
            blockCodeD = blockCodeN = blockCodeOff = horizonDay.code;
          } else if (myPending) {
            canBookD = false;
            canBookN = false;
            canRequestOff = false;
            const dupMsg = `มีคำขอรออนุมัติ (${myPending.shift_code}) ในวันนี้อยู่แล้ว (สามารถกดยกเลิกคำขอเดิมก่อนจองใหม่ได้)`;
            blockReasonD = blockReasonN = blockReasonOff = dupMsg;
            blockCodeD = blockCodeN = blockCodeOff = 'DUPLICATE_PENDING_BOOKING';
          } else {
            const dRule = checkSingleAssignmentRules({ storage, staff, workDate: iso, targetShiftCode: 'D', includePendingBookings: true });
            const dQuota = dRule.valid
              ? checkShiftTotalQuotaRule({ storage, unit, staff, workDate: iso, targetShiftCode: 'D', includePendingBookings: true })
              : dRule;
            if (!dQuota.valid) {
              canBookD = false;
              blockReasonD = dQuota.message;
              blockCodeD = dQuota.code;
            }

            const nRule = checkSingleAssignmentRules({ storage, staff, workDate: iso, targetShiftCode: 'N', includePendingBookings: true });
            const nQuota = nRule.valid
              ? checkShiftTotalQuotaRule({ storage, unit, staff, workDate: iso, targetShiftCode: 'N', includePendingBookings: true })
              : nRule;
            if (!nQuota.valid) {
              canBookN = false;
              blockReasonN = nQuota.message;
              blockCodeN = nQuota.code;
            }

            const offCheck = checkOffDaysRules({
              storage,
              unit,
              staff,
              startDate: iso,
              endDate: iso,
              targetShiftCode: 'OFF',
              checkQuota: true,
              checkDailyShiftCoverage: true,
              includePendingBookings: true
            });
            if (!offCheck.valid) {
              canRequestOff = false;
              blockReasonOff = offCheck.message;
              blockCodeOff = offCheck.code;
            }
          }

          dayAvailability[iso] = {
            iso,
            holiday: full.holidayMap[iso] || null,
            myShift: cell?.shift_code || '',
            myRole: cell?.duty_role || '',
            myZone: cell?.assigned_zone || '',
            myIsOt: Boolean(cell?.is_overtime),
            myNote: cell?.note || '',
            pendingReq: myPending,
            quotaD: { current: usedD, min: minD, max: maxD, remaining: Math.max(0, maxD - usedD) },
            quotaN: { current: usedN, min: minN, max: maxN, remaining: Math.max(0, maxN - usedN) },
            quotaOff: { current: usedOff, max: maxOff, remaining: Math.max(0, maxOff - usedOff) },
            canBookD,
            blockReasonD,
            blockCodeD,
            canBookN,
            blockReasonN,
            blockCodeN,
            canRequestOff,
            blockReasonOff,
            blockCodeOff
          };
        }

        const sameRolePeers = full.staff
          .filter(s => s.staff_id !== staff.staff_id && s.staff_type === staff.staff_type)
          .map(s => ({
            staff_id: s.staff_id,
            full_name: s.full_name,
            clinical_ladder: s.clinical_ladder,
            staff_type: s.staff_type
          }));

        return sendJson(res, 200, {
          success: true,
          hospitalName: config.hospitalName || 'ศูนย์การแพทย์กาญจนาภิเษก',
          todayDate: getCurrentThaiDate(),
          month: monthStr,
          maxAllowedMonth: full.maxAllowedMonth,
          bookingOpenTime: full.bookingOpenTime,
          isWaitingFor0800OnDay1: full.isWaitingFor0800OnDay1,
          nextUnlockMonth: full.nextUnlockMonth,
          nextUnlockDate: full.nextUnlockDate,
          nextUnlockAtThai: full.nextUnlockAtThai,
          isBeyondAdvanceLimit: full.isBeyondAdvanceLimit,
          advanceLimitMessage: full.advanceLimitMessage,
          isPublished: full.isPublished,
          profile: {
            staff_id: staff.staff_id,
            employee_code: staff.employee_code,
            full_name: staff.full_name,
            staff_type: staff.staff_type,
            clinical_ladder: staff.clinical_ladder,
            primary_unit_id: staff.primary_unit_id,
            skills: staff.skills || [],
            is_float_pool: Boolean(staff.is_float_pool)
          },
          unit: {
            unit_id: unit.unit_id,
            unit_code: unit.unit_code,
            unit_name: unit.unit_name,
            unit_type: unit.unit_type,
            min_rn_day: unit.min_rn_day,
            max_rn_day: unit.max_rn_day,
            min_rn_night: unit.min_rn_night,
            max_rn_night: unit.max_rn_night,
            min_pn_day: unit.min_pn_day,
            max_pn_day: unit.max_pn_day,
            min_pn_night: unit.min_pn_night,
            max_pn_night: unit.max_pn_night,
            max_consecutive_off_days: unit.max_consecutive_off_days
          },
          days,
          holidayMap: full.holidayMap,
          myCells,
          myStats,
          myRequests,
          sameRolePeers,
          dayAvailability
        });
      }

      // 2E. GET /api/admin/directory — รายชื่อหัวหน้าหอผู้ป่วยและหอผู้ป่วยสำหรับหน้าอนุมัติบนมือถือ (/admin)
      if (req.method === 'GET' && pathname === '/api/admin/directory') {
        const units = storage.getUnits();
        const allActive = storage.getStaff({ activeOnly: true });
        const headNurses = allActive
          .filter(s => s.clinical_ladder === 'HEAD')
          .map(s => {
            const digits = String(s.phone || '').replace(/\D/g, '');
            const pinHint = digits.length >= 4 ? digits.slice(-4) : '0000';
            return {
              staff_id: s.staff_id,
              employee_code: s.employee_code,
              full_name: s.full_name,
              staff_type: s.staff_type,
              clinical_ladder: s.clinical_ladder,
              primary_unit_id: s.primary_unit_id,
              pin_demo_hint: pinHint
            };
          });
        const pendingByUnit = {};
        for (const u of units) pendingByUnit[u.unit_id] = 0;
        for (const sw of storage.getSwaps(null)) {
          if (sw.status === 'PENDING') {
            pendingByUnit[sw.unit_id] = (pendingByUnit[sw.unit_id] || 0) + 1;
          }
        }
        return sendJson(res, 200, {
          success: true,
          hospitalName: config.hospitalName || 'ศูนย์การแพทย์กาญจนาภิเษก',
          currentMonth: getCurrentThaiMonth(),
          todayDate: getCurrentThaiDate(),
          masterPinDemoHint: String(process.env.CLEAR_ROSTER_PASSWORD || '1234').trim(),
          units: units.map(u => ({ ...u, pending_count: pendingByUnit[u.unit_id] || 0 })),
          headNurses
        });
      }

      // 2F. POST /api/admin/login — ยืนยันตัวตนหัวหน้าหอผู้ป่วย / ผู้ดูแลระบบ (ใช้ PIN หัวหน้าแผนก หรือ PIN กลาง)
      if (req.method === 'POST' && pathname === '/api/admin/login') {
        const body = await readJsonBody(req);
        const reviewerId = String(body.staff_id || 'ADMIN_MASTER').trim().toUpperCase();
        const inputPin = String(body.pin || '').trim();

        const allActive = storage.getStaff({ activeOnly: true });
        const headList = allActive.filter(s => s.clinical_ladder === 'HEAD' || s.system_role === 'HEAD_NURSE' || s.system_role === 'ADMIN');

        if (reviewerId === 'ADMIN_MASTER') {
          const validMaster = Boolean(inputPin) && (
            storage.verifyMasterAdminPin(inputPin) ||
            headList.some(h => storage.verifyStaffPin(h, inputPin))
          );
          if (!validMaster) {
            return sendJson(res, 401, {
              success: false,
              code: 'INVALID_ADMIN_PIN',
              message: 'รหัส PIN สำหรับผู้ดูแล/หัวหน้าพยาบาลไม่ถูกต้อง'
            });
          }
          const session = storage.createSession({
            auth_id: null,
            staff_id: 'ADMIN_MASTER',
            device_info: String(req.headers['user-agent'] || '').slice(0, 160),
            ip_address: String(req.socket?.remoteAddress || '')
          });
          return sendJson(res, 200, {
            success: true,
            session,
            profile: {
              staff_id: 'ADMIN_MASTER',
              full_name: 'หัวหน้าพยาบาล (Head Nurse)',
              role_label: 'ผู้ดูแลระบบ / หัวหน้าพยาบาล',
              primary_unit_id: body.unit_id || storage.getUnits()[0]?.unit_id || ''
            }
          }, { 'Set-Cookie': buildSessionCookie(session.token) });
        }

        const headStaff = headList.find(s => String(s.staff_id).toUpperCase() === reviewerId);
        if (!headStaff) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบรายชื่อหัวหน้าพยาบาลที่เลือก' });
        }
        if (!inputPin || (!storage.verifyStaffPin(headStaff, inputPin) && !storage.verifyMasterAdminPin(inputPin))) {
          return sendJson(res, 401, {
            success: false,
            code: 'INVALID_ADMIN_PIN',
            message: 'รหัส PIN (PIN ส่วนตัวหัวหน้าแผนก หรือ PIN กลาง) ไม่ถูกต้อง'
          });
        }
        const headAuth = storage.getUserAuthByStaffId(headStaff.staff_id);
        const headSession = storage.createSession({
          auth_id: headAuth?.auth_id || null,
          staff_id: headStaff.staff_id,
          device_info: String(req.headers['user-agent'] || '').slice(0, 160),
          ip_address: String(req.socket?.remoteAddress || '')
        });
        return sendJson(res, 200, {
          success: true,
          session: headSession,
          profile: {
            staff_id: headStaff.staff_id,
            full_name: `${headStaff.full_name} (หัวหน้าแผนก)`,
            role_label: `${headStaff.clinical_ladder} • ${headStaff.staff_type}`,
            primary_unit_id: headStaff.primary_unit_id
          }
        }, { 'Set-Cookie': buildSessionCookie(headSession.token) });
      }

      // 2G. GET /api/admin/dashboard — คิวอนุมัติคำขอบนมือถือ + Pre-check ความปลอดภัยและโควตารายวัน + สถานะตารางเวรเดือน
      if (req.method === 'GET' && pathname === '/api/admin/dashboard') {
        if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
        const units = storage.getUnits();
        const monthStr = query.month || getCurrentThaiMonth();
        if (units.length === 0) {
          return sendJson(res, 200, {
            success: true,
            emptyState: true,
            unit: null,
            units: [],
            month: monthStr,
            horizon: checkAdvanceBookingHorizon(monthStr),
            counts: { pending: 0, approved: 0, rejected: 0, cancelled: 0, total: 0 },
            evaluationSummary: { criticalCount: 0, warningCount: 0, isSafeToPublish: true },
            swaps: [],
            dailyOverview: []
          });
        }
        const unitId = query.unitId || units[0]?.unit_id;
        const full = buildFullRosterResponse(unitId, monthStr);
        const unit = full.unit;
        const staffMap = {};
        for (const s of storage.getStaff()) staffMap[s.staff_id] = s;

        const allSwapsGlobal = storage.getSwaps(null);
        const pendingByUnit = {};
        for (const u of units) pendingByUnit[u.unit_id] = 0;
        for (const sw of allSwapsGlobal) {
          if (sw.status === 'PENDING') {
            pendingByUnit[sw.unit_id] = (pendingByUnit[sw.unit_id] || 0) + 1;
          }
        }

        const unitSwaps = allSwapsGlobal.filter(sw => sw.unit_id === unit.unit_id);
        const enrichedSwaps = unitSwaps.map(sw => {
          const reqStaff = staffMap[sw.requester_staff_id];
          const tgtStaff = sw.target_staff_id ? staffMap[sw.target_staff_id] : null;
          let canApprove = sw.status === 'PENDING';
          let blockCode = null;
          let blockReason = null;
          let quotaSnapshot = '';

          if (sw.status === 'PENDING' && reqStaff) {
            const dStr = sw.requester_date;
            const dq = full.dailyShiftQuotas?.[dStr] || null;
            const hm = full.evaluation?.dailyHeatmap?.[dStr] || null;
            const isRn = reqStaff.staff_type === 'RN';

            if (sw.request_type === 'SHIFT_BOOKING') {
              const sc = String(sw.requester_shift_code || '').toUpperCase();
              const curCnt = sc === 'D'
                ? (isRn ? (hm?.D?.regularRn || 0) : (hm?.D?.regularPn || 0))
                : (isRn ? (hm?.N?.regularRn || 0) : (hm?.N?.regularPn || 0));
              const maxCnt = sc === 'D'
                ? (isRn ? (dq?.effectiveMaxRnD ?? unit.max_rn_day) : (dq?.effectiveMaxPnD ?? unit.max_pn_day))
                : (isRn ? (dq?.effectiveMaxRnN ?? unit.max_rn_night) : (dq?.effectiveMaxPnN ?? unit.max_pn_night));
              quotaSnapshot = `เวร ${sc} (${reqStaff.staff_type}): ${curCnt}/${maxCnt} คน`;

              const r1 = checkSingleAssignmentRules({
                storage,
                staff: reqStaff,
                workDate: dStr,
                targetShiftCode: sc
              });
              const r2 = r1.valid
                ? checkShiftTotalQuotaRule({
                  storage,
                  unit,
                  staff: reqStaff,
                  workDate: dStr,
                  targetShiftCode: sc,
                  isOvertime: false
                })
                : r1;
              if (!r2.valid) {
                canApprove = false;
                blockCode = r2.code;
                blockReason = r2.message;
              }
            } else if (sw.request_type === 'PRE_OFF_REQUEST') {
              const curOff = isRn ? (hm?.OFF?.rn || 0) : (hm?.OFF?.pn || 0);
              const maxOff = isRn ? (dq?.maxRnOffToday ?? 0) : (dq?.maxPnOffToday ?? 0);
              quotaSnapshot = `หยุดวันแรก (${reqStaff.staff_type}): ${curOff}/${maxOff} คน`;

              const offChk = checkOffDaysRules({
                storage,
                unit,
                staff: reqStaff,
                startDate: dStr,
                endDate: sw.requester_end_date || dStr,
                targetShiftCode: sw.requester_shift_code || 'OFF',
                checkQuota: true
              });
              if (!offChk.valid) {
                canApprove = false;
                blockCode = offChk.code;
                blockReason = offChk.message;
              }
            } else {
              quotaSnapshot = 'ตรวจเงื่อนไขแลกเวรสายวิชาชีพเดียวกัน';
              const swapChk = tgtStaff
                ? validateSwapRequest({
                  requester: reqStaff,
                  target: tgtStaff,
                  requesterDate: sw.requester_date,
                  targetDate: sw.target_date,
                  storage,
                  unit
                })
                : { valid: false, code: 'TARGET_NOT_FOUND', message: 'ไม่พบข้อมูลคู่แลกเวร' };
              if (!swapChk.valid) {
                canApprove = false;
                blockCode = swapChk.code || 'SWAP_CONFLICT';
                blockReason = swapChk.message;
              }
            }
          }

          return {
            ...sw,
            requester_name: reqStaff?.full_name || sw.requester_staff_id,
            requester_type: reqStaff?.staff_type || '',
            requester_ladder: reqStaff?.clinical_ladder || '',
            target_name: tgtStaff ? tgtStaff.full_name : '-',
            target_type: tgtStaff ? tgtStaff.staff_type : '',
            can_approve: canApprove,
            block_code: blockCode,
            block_reason: blockReason,
            quota_snapshot: quotaSnapshot
          };
        });

        const counts = {
          pending: enrichedSwaps.filter(s => s.status === 'PENDING').length,
          approved: enrichedSwaps.filter(s => s.status === 'APPROVED').length,
          rejected: enrichedSwaps.filter(s => s.status === 'REJECTED').length,
          cancelled: enrichedSwaps.filter(s => s.status === 'CANCELLED').length,
          total: enrichedSwaps.length
        };

        const dailyOverview = (full.days || []).map(iso => {
          const hm = full.evaluation?.dailyHeatmap?.[iso] || {};
          const dq = full.dailyShiftQuotas?.[iso] || {};
          const dOk = hm.D?.status === 'OK';
          const nOk = hm.N?.status === 'OK';
          return {
            work_date: iso,
            holiday: full.holidayMap?.[iso] || null,
            rn_d: hm.D?.regularRn || 0,
            rn_d_min: dq.effectiveMinRnD ?? unit.min_rn_day,
            rn_d_max: dq.effectiveMaxRnD ?? unit.max_rn_day,
            pn_d: hm.D?.regularPn || 0,
            pn_d_max: dq.effectiveMaxPnD ?? unit.max_pn_day,
            rn_n: hm.N?.regularRn || 0,
            rn_n_max: dq.effectiveMaxRnN ?? unit.max_rn_night,
            pn_n: hm.N?.regularPn || 0,
            pn_n_max: dq.effectiveMaxPnN ?? unit.max_pn_night,
            off_rn: hm.OFF?.rn || 0,
            off_pn: hm.OFF?.pn || 0,
            incharge_d: Boolean(hm.D?.hasInCharge),
            incharge_n: Boolean(hm.N?.hasInCharge),
            status: (dOk && nOk) ? 'OK' : ((hm.D?.status === 'CRIT' || hm.N?.status === 'CRIT') ? 'CRIT' : 'WARN')
          };
        });

        return sendJson(res, 200, {
          success: true,
          unit: { ...unit, pending_count: pendingByUnit[unit.unit_id] || 0 },
          units: units.map(u => ({
            unit_id: u.unit_id,
            unit_name: u.unit_name,
            unit_type: u.unit_type,
            pending_count: pendingByUnit[u.unit_id] || 0
          })),
          month: monthStr,
          horizon: full.horizon,
          counts,
          evaluationSummary: full.evaluation?.summary || { criticalCount: 0, warningCount: 0, isSafeToPublish: true },
          swaps: enrichedSwaps,
          dailyOverview
        });
      }

      // 3. GET / POST / PUT /api/units
      if (pathname === '/api/units') {
        if (req.method === 'GET') {
          if (!requireAuth()) return;
          return sendJson(res, 200, { success: true, data: storage.getUnits() });
        }
        if (req.method === 'POST') {
          if (!requireAuth(ADMIN_ROLES)) return;
          const body = await readJsonBody(req);
          if (!body.unit_name) {
            return sendJson(res, 400, { success: false, message: 'กรุณาระบุชื่อหอผู้ป่วย/แผนก' });
          }
          if (body.max_consecutive_off_days !== undefined && Number(body.max_consecutive_off_days) > 9) {
            return sendJson(res, 400, { success: false, code: 'MAX_OFF_CAP_9', message: 'เพดานขอหยุดต่อเนื่องสูงสุดต้องไม่เกิน 9 วัน' });
          }
          const saved = storage.upsertUnit(body);
          logAudit({
            action: 'UPSERT_UNIT',
            unit_id: saved.unit_id,
            detail: `บันทึกข้อมูลแผนก ${saved.unit_name} (โควตาหยุดเริ่มต้น ${saved.default_off_quota} วัน/เดือน, หยุดต่อเนื่องไม่เกิน ${saved.max_consecutive_off_days} วัน)`
          });
          return sendJson(res, 200, { success: true, data: saved });
        }
      }

      const unitStaffMatch = pathname.match(/^\/api\/units\/([^/]+)\/staff$/);
      if (unitStaffMatch) {
        const unitId = decodeURIComponent(unitStaffMatch[1]);
        const unit = storage.getUnitById(unitId);
        if (!unit) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบแผนกที่ระบุ' });
        }
        if (req.method === 'GET') {
          if (!requireAuth(MANAGER_ROLES, unitId)) return;
          const assignedIds = storage.getUnitAssignedStaffIds(unitId);
          const poolStaff = storage.getStaff({ activeOnly: true }).map(sanitizeStaff);
          return sendJson(res, 200, {
            success: true,
            unit,
            assignedStaffIds: assignedIds,
            poolStaff
          });
        }
        if (req.method === 'PUT') {
          if (!requireAuth(MANAGER_ROLES, unitId)) return;
          const body = await readJsonBody(req);
          const staffIds = Array.isArray(body.staff_ids) ? [...new Set(body.staff_ids.map(x => String(x || '').trim()).filter(Boolean))] : [];

          // กฎเหล็ก 1 พยาบาล อยู่ได้ทีละ 1 แผนก: ห้ามเลือกคนที่ประจำอยู่แผนกอื่นอยู่แล้ว (ต้องนำออกจากแผนกเดิมก่อน)
          const unitsMap = {};
          for (const u of storage.getUnits()) unitsMap[u.unit_id] = u.unit_name;
          const assignedMap = storage.getStaffAssignedUnitsMap();
          for (const sid of staffIds) {
            const st = storage.getStaffById(sid);
            if (!st) continue;
            const otherUnits = [...new Set([
              ...(assignedMap[sid] || []),
              ...(st.primary_unit_id ? [st.primary_unit_id] : [])
            ])].filter(u => u && u !== unitId);
            if (otherUnits.length > 0) {
              const otherNames = otherUnits.map(u => unitsMap[u] || u).join(', ');
              return sendJson(res, 409, {
                success: false,
                code: 'STAFF_ALREADY_ASSIGNED_OTHER_UNIT',
                staff_id: sid,
                other_units: otherUnits,
                message: `ไม่สามารถเลือก ${st.full_name} เข้าแผนกนี้ได้ เนื่องจากประจำอยู่ที่แผนก ${otherNames} อยู่แล้ว (กรุณานำออกจากแผนกเดิมก่อน)`
              });
            }
          }

          const savedIds = storage.setUnitStaffAssignments(unitId, staffIds);
          logAudit({
            action: 'ASSIGN_UNIT_STAFF',
            unit_id: unitId,
            detail: `เลือกพยาบาลเข้าแผนก ${unit.unit_name} จำนวน ${savedIds.length} คน`
          });
          const monthStr = body.month || getCurrentThaiMonth();
          const payload = buildFullRosterResponse(unitId, monthStr);
          return sendJson(res, 200, { success: true, assignedStaffIds: savedIds, ...payload });
        }
      }

      const unitMatch = pathname.match(/^\/api\/units\/([^/]+)$/);
      if (unitMatch && req.method === 'PUT') {
        const unitId = decodeURIComponent(unitMatch[1]);
        if (!requireAuth(MANAGER_ROLES, unitId)) return;
        const body = await readJsonBody(req);
        if (body.max_consecutive_off_days !== undefined && Number(body.max_consecutive_off_days) > 9) {
          return sendJson(res, 400, { success: false, code: 'MAX_OFF_CAP_9', message: 'เพดานขอหยุดต่อเนื่องสูงสุดต้องไม่เกิน 9 วันตามข้อบังคับระบบ' });
        }
        const saved = storage.upsertUnit({ ...body, unit_id: unitId });
        const applyMonth = String(body.apply_default_off_quota_month || '').trim();
        let syncedCount = 0;
        if (applyMonth && /^\d{4}-\d{2}$/.test(applyMonth) && body.default_off_quota !== undefined) {
          const applyAllStaff = body.apply_default_off_quota_all_staff !== false;
          let targetStaffList;
          if (applyAllStaff) {
            targetStaffList = storage.getStaff({ activeOnly: true });
            // ซิงก์ค่า default_off_quota ให้ทุกแผนกสอดคล้องกัน เพื่อไม่ให้สลับแผนกแล้วเห็นค่าขัดแย้งกัน
            for (const otherUnit of storage.getUnits()) {
              if (otherUnit.unit_id !== unitId && Number(otherUnit.default_off_quota) !== Number(saved.default_off_quota)) {
                storage.upsertUnit({ ...otherUnit, default_off_quota: saved.default_off_quota });
              }
            }
          } else {
            const staffInUnit = storage.getStaff({ unitId, activeOnly: true });
            const unassignedPool = storage.getStaff({ activeOnly: true }).filter(
              st => (!Array.isArray(st.assigned_units) || st.assigned_units.length === 0) && !st.primary_unit_id
            );
            targetStaffList = [...staffInUnit, ...unassignedPool];
          }
          const targetsMap = new Map();
          for (const st of targetStaffList) targetsMap.set(st.staff_id, st);
          for (const st of targetsMap.values()) {
            storage.adjustStaffMonthlyOffQuota(st.staff_id, applyMonth, { exactQuota: saved.default_off_quota });
            syncedCount++;
          }
        }
        logAudit({
          action: 'UPDATE_UNIT',
          unit_id: saved.unit_id,
          detail: `ปรับเกณฑ์แผนก ${saved.unit_name} (โควตาวันหยุดเริ่มต้น ${saved.default_off_quota} วัน/เดือน${syncedCount > 0 ? ` • อัปเดตโควตาเดือน ${applyMonth} จำนวน ${syncedCount} คน` : ''} | เพดานหยุดต่อเนื่อง ${saved.max_consecutive_off_days} วัน)`
        });
        return sendJson(res, 200, { success: true, data: saved, syncedQuotaStaffCount: syncedCount });
      }

      // 3B. POST /api/quotas/adjust — ปรับโควตาการหยุด เพิ่ม (+) / ลด (-) รายบุคคล ทั้งแผนก หรือซิงก์จากโควตาจำนวนรวมต่อกะ
      if (req.method === 'POST' && pathname === '/api/quotas/adjust') {
        const body = await readJsonBody(req);
        const monthStr = body.month || getCurrentThaiMonth();
        const unitId = body.unit_id || storage.getUnits()[0]?.unit_id;
        if (!requireAuth(MANAGER_ROLES, unitId)) return;

        if (body.sync_from_shift_quota && unitId) {
          const prePayload = buildFullRosterResponse(unitId, monthStr);
          const cap = prePayload.evaluation.monthlyCapacityBalance;
          const syncedRnQuota = cap.rnStaffCount > 0
            ? cap.recommendedRnOffQuota
            : Number(prePayload.unit.default_off_quota ?? 15);
          const syncedPnQuota = cap.pnStaffCount > 0
            ? cap.recommendedPnOffQuota
            : Number(prePayload.unit.default_off_quota ?? 15);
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
          return sendJson(res, 200, {
            success: true,
            syncedQuota: syncedRnQuota,
            syncedRnQuota,
            syncedPnQuota,
            adjusted: results,
            ...payload
          });
        }

        if (body.apply_all_staff) {
          const allActiveStaff = storage.getStaff({ activeOnly: true });
          const results = [];
          for (const st of allActiveStaff) {
            results.push(storage.adjustStaffMonthlyOffQuota(st.staff_id, monthStr, {
              delta: body.delta,
              exactQuota: body.exact_quota
            }));
          }
          logAudit({
            action: 'ADJUST_ALL_STAFF_OFF_QUOTA',
            unit_id: unitId || 'ALL',
            detail: `ปรับโควตาวันหยุดบุคลากรทุกคนในระบบประจำเดือน ${monthStr} จำนวน ${results.length} คน (${body.delta !== undefined ? (body.delta >= 0 ? `+${body.delta}` : body.delta) : `กำหนดเป็น ${body.exact_quota}`} วัน)`
          });
          const payload = buildFullRosterResponse(unitId, monthStr);
          return sendJson(res, 200, { success: true, adjusted: results, ...payload });
        }

        if (body.apply_all_in_unit && unitId) {
          const staffInUnit = storage.getStaff({ unitId, activeOnly: true });
          const results = [];
          for (const st of staffInUnit) {
            results.push(storage.adjustStaffMonthlyOffQuota(st.staff_id, monthStr, {
              delta: body.delta,
              exactQuota: body.exact_quota
            }));
          }
          logAudit({
            action: 'ADJUST_UNIT_OFF_QUOTA',
            unit_id: unitId,
            detail: `ปรับโควตาวันหยุดทั้งแผนกประจำเดือน ${monthStr} (${body.delta !== undefined ? (body.delta >= 0 ? `+${body.delta}` : body.delta) : `กำหนดเป็น ${body.exact_quota}`} วัน)`
          });
          const payload = buildFullRosterResponse(unitId, monthStr);
          return sendJson(res, 200, { success: true, adjusted: results, ...payload });
        }

        const staff = storage.getStaffById(body.staff_id);
        if (!staff) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรที่ต้องการปรับโควตา' });
        }

        const result = storage.adjustStaffMonthlyOffQuota(staff.staff_id, monthStr, {
          delta: body.delta,
          exactQuota: body.exact_quota
        });

        logAudit({
          action: 'ADJUST_OFF_QUOTA',
          unit_id: unitId || staff.primary_unit_id,
          detail: `ปรับโควตาการหยุดของ ${staff.full_name} (${staff.staff_type}) เดือน ${monthStr}: ${result.previous_quota} ➔ ${result.off_quota} วัน`
        });

        const payload = buildFullRosterResponse(unitId || staff.primary_unit_id, monthStr);
        return sendJson(res, 200, { success: true, quotaResult: result, ...payload });
      }

      // 3C. POST /api/quotas/shift-adjust — ปรับโควตาจำนวนคนรวมต่อกะ (กะ D / กะ N) และโควตาหยุดรายวัน เพิ่ม (+) / ลด (-) เองได้
      if (req.method === 'POST' && pathname === '/api/quotas/shift-adjust') {
        const body = await readJsonBody(req);
        const unitId = body.unit_id || storage.getUnits()[0]?.unit_id;
        if (!requireAuth(MANAGER_ROLES, unitId)) return;
        const unit = storage.getUnitById(unitId);
        if (!unit) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลแผนกที่ต้องการปรับโควตากะ' });
        }

        // โหมด 1: ปรับโควตาจำนวนรวมต่อกะ หรือโควตาหยุด "เฉพาะวันที่เลือก"
        if (body.work_date) {
          const horizon = checkAdvanceBookingHorizon(body.work_date);
          if (!horizon.valid) {
            return sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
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
          const payload = buildFullRosterResponse(unitId, monthStr);
          return sendJson(res, 200, { success: true, dailyQuotaResult: dailyResult, ...payload });
        }

        // โหมด 2: ปรับโควตากะมาตรฐานของแผนก (รองรับแยกสาย RN_D, RN_D_MIN, RN_D_MAX, PN_D, RN_N, PN_N และรวมกะ D, N)
        const targetCode = String(body.target || body.shift_code || 'D').toUpperCase();
        const allowedUnitTargets = new Set([
          'D', 'N',
          'RN_D', 'RN_D_MIN', 'RN_D_MAX',
          'PN_D', 'PN_D_MIN', 'PN_D_MAX',
          'RN_N', 'RN_N_MIN', 'RN_N_MAX',
          'PN_N', 'PN_N_MIN', 'PN_N_MAX'
        ]);
        if (!allowedUnitTargets.has(targetCode)) {
          return sendJson(res, 400, { success: false, message: `รหัสเป้าหมายโควตากะไม่ถูกต้อง (${targetCode})` });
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
        const payload = buildFullRosterResponse(unitId, monthStr);
        return sendJson(res, 200, { success: true, shiftQuotaResult: shiftResult, ...payload });
      }

      // 4. PUT /api/shifts/:shiftCode
      const shiftMatch = pathname.match(/^\/api\/shifts\/([^/]+)$/);
      if (shiftMatch && req.method === 'PUT') {
        if (!requireAuth(ADMIN_ROLES)) return;
        const shiftCode = decodeURIComponent(shiftMatch[1]).toUpperCase();
        const body = await readJsonBody(req);
        const updated = storage.updateShiftRates(shiftCode, body);
        if (!updated) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบรหัสกะที่ต้องการแก้ไข' });
        }
        logAudit({
          action: 'UPDATE_SHIFT_RATE',
          detail: `ปรับอัตราค่าตอบแทนกะ ${shiftCode}: RN=${updated.rn_allowance_rate} (OT ${updated.rn_ot_rate}) | PN=${updated.pn_allowance_rate} (OT ${updated.pn_ot_rate})`
        });
        return sendJson(res, 200, { success: true, data: updated });
      }

      // 5. GET / POST / PUT /api/staff
      if (pathname === '/api/staff') {
        if (req.method === 'GET') {
          if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
          const data = storage.getStaff({
            unitId: query.unitId || null,
            staffType: query.staffType || null,
            includeFloat: query.includeFloat === 'true',
            activeOnly: query.activeOnly === 'true'
          }).map(sanitizeStaff);
          return sendJson(res, 200, { success: true, data });
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          if (!requireAuth(MANAGER_ROLES, body.primary_unit_id || null)) return;
          if (!body.first_name || !body.last_name) {
            return sendJson(res, 400, { success: false, message: 'กรุณากรอกชื่อและนามสกุลบุคลากร' });
          }
          const incomingType = String(body.staff_type || 'RN').toUpperCase();
          if (incomingType === 'PN' && Boolean(body.is_in_charge)) {
            return sendJson(res, 400, {
              success: false,
              code: 'PN_CANNOT_BE_IN_CHARGE',
              message: 'ไม่อนุญาตให้ตั้งผู้ช่วยพยาบาล (PN) เป็นหัวหน้าเวร (In-Charge) ต้องเป็นพยาบาลวิชาชีพ (RN) เท่านั้น'
            });
          }
          if (incomingType === 'RN' && !String(body.license_no || '').trim()) {
            return sendJson(res, 400, { success: false, message: 'พยาบาลวิชาชีพ (RN) ต้องระบุเลขใบประกอบวิชาชีพสภาการพยาบาล' });
          }
          const saved = storage.upsertStaff(body);
          logAudit({
            action: 'UPSERT_STAFF',
            unit_id: saved.primary_unit_id,
            detail: `บันทึกบุคลากร [${saved.staff_type}] ${saved.full_name} (${saved.staff_id} | ระดับ ${saved.clinical_ladder}${saved.is_in_charge ? ' | ⭐ In-Charge' : ''})`
          });
          return sendJson(res, 200, { success: true, data: sanitizeStaff(saved) });
        }
      }

      const staffMatch = pathname.match(/^\/api\/staff\/([^/]+)$/);
      if (staffMatch && req.method === 'PUT') {
        const staffId = decodeURIComponent(staffMatch[1]);
        const body = await readJsonBody(req);
        const existingStaff = storage.getStaffById(staffId);
        if (!existingStaff) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรที่ต้องการแก้ไข' });
        }
        if (!requireAuth(MANAGER_ROLES, existingStaff.primary_unit_id || body.primary_unit_id || null)) return;
        const effectiveType = String(body.staff_type || existingStaff.staff_type || 'RN').toUpperCase();
        if (effectiveType === 'PN' && Boolean(body.is_in_charge)) {
          return sendJson(res, 400, {
            success: false,
            code: 'PN_CANNOT_BE_IN_CHARGE',
            message: `ไม่อนุญาตให้ตั้งผู้ช่วยพยาบาล (${existingStaff.full_name} - PN) เป็นหัวหน้าเวร (In-Charge) ต้องเป็นพยาบาลวิชาชีพ (RN) เท่านั้น`
          });
        }
        const saved = storage.upsertStaff({ ...body, staff_id: staffId });
        logAudit({
          action: 'UPDATE_STAFF',
          unit_id: saved.primary_unit_id,
          detail: `แก้ไขข้อมูลบุคลากร [${saved.staff_type}] ${saved.full_name} (${saved.staff_id}${saved.is_in_charge ? ' | ⭐ In-Charge' : ' | ปกติ'})`
        });
        return sendJson(res, 200, { success: true, data: sanitizeStaff(saved) });
      }

      // 6. GET /api/roster
      if (req.method === 'GET' && pathname === '/api/roster') {
        if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
        const units = storage.getUnits();
        const monthStr = query.month || getCurrentThaiMonth();
        if (units.length === 0) {
          const horizon = checkAdvanceBookingHorizon(monthStr);
          return sendJson(res, 200, {
            success: true,
            emptyState: true,
            unit: null,
            month: monthStr,
            maxAllowedMonth: horizon.maxAllowedMonth,
            bookingOpenTime: horizon.bookingOpenTime,
            isWaitingFor0800OnDay1: horizon.isWaitingFor0800OnDay1,
            nextUnlockMonth: horizon.nextUnlockMonth,
            nextUnlockDate: horizon.nextUnlockDate,
            nextUnlockAtThai: horizon.nextUnlockAtThai,
            isBeyondAdvanceLimit: !horizon.valid,
            advanceLimitMessage: horizon.valid ? null : horizon.message,
            isPublished: false,
            shifts: storage.getShifts(),
            staff: [],
            allUnitStaff: [],
            allPoolStaff: storage.getStaff({ activeOnly: true }).map(sanitizeStaff),
            allPoolStats: [],
            crossUnitCellsMap: {},
            quotaMap: {},
            dailyShiftQuotaMap: {},
            holidayMap: {},
            holidays: [],
            rosterEntries: [],
            evaluation: { days: [], cellMap: {}, staffStats: {}, dailyHeatmap: {}, violations: [], summary: { criticalCount: 0, warningCount: 0, isSafeToPublish: true } }
          });
        }
        const unitId = query.unitId || units[0]?.unit_id;
        const payload = buildFullRosterResponse(unitId, monthStr);
        return sendJson(res, 200, { success: true, ...payload });
      }

      // 7. POST /api/roster/cell (บังคับครบทุกกฎ: ห้ามจองเกิน 2 เดือนล่วงหน้า, ห้าม D/N เกิน 3 วันติด, ห้าม N->D, ห้ามหยุดต่อเนื่องเกิน 9 วัน, ตรวจโควตาการหยุด)
      if (req.method === 'POST' && pathname === '/api/roster/cell') {
        const body = await readJsonBody(req);
        const { unit_id, staff_id, work_date, shift_code, duty_role, assigned_zone, is_overtime, note, allowForce } = body;
        if (!requireAuth(MANAGER_ROLES, unit_id || null)) return;
        if (!unit_id || !staff_id || !work_date) {
          return sendJson(res, 400, { success: false, message: 'ข้อมูล unit_id, staff_id หรือ work_date ไม่ครบถ้วน' });
        }

        if (!allowForce) {
          const horizon = checkAdvanceBookingHorizon(work_date);
          if (!horizon.valid) {
            return sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
          }
        }

        const staff = storage.getStaffById(staff_id);
        if (!staff) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากร' });
        }
        const unit = storage.getUnitById(unit_id);
        const upperCode = String(shift_code || '').toUpperCase();

        const existingOnDate = storage.getRosterRange({ startDate: work_date, endDate: work_date })
          .find(r => r.staff_id === staff_id);
        if (existingOnDate && existingOnDate.unit_id !== unit_id) {
          const otherUnit = storage.getUnitById(existingOnDate.unit_id);
          const otherName = otherUnit?.unit_name || existingOnDate.unit_id;
          return sendJson(res, 409, {
            success: false,
            code: 'CROSS_UNIT_CONFLICT',
            message: `${staff.full_name} ถูกจัดเวร "${existingOnDate.shift_code}" ไว้ที่แผนก ${otherName} ในวันที่ ${work_date} แล้ว ไม่สามารถลงซ้ำหรือล้างข้ามแผนกได้`
          });
        }

        if (!upperCode || upperCode === 'CLEAR' || upperCode === '-') {
          if (!allowForce) {
            const prevD = addDaysIso(work_date, -1);
            const nextD = addDaysIso(work_date, 1);
            const aroundClear = storage.getRosterRange({ startDate: prevD, endDate: nextD })
              .filter(r => r.staff_id === staff_id);
            const pCode = aroundClear.find(r => r.work_date === prevD)?.shift_code || '';
            const nCode = aroundClear.find(r => r.work_date === nextD)?.shift_code || '';
            if (pCode === 'N' && nCode === 'D') {
              return sendJson(res, 409, {
                success: false,
                code: 'NXD_PATTERN_FORBIDDEN',
                message: `ไม่สามารถล้างช่องคั่นกลางได้ เนื่องจากจะทำให้ ${staff.full_name} เกิดรูปแบบเวรต้องห้าม NXD (N วันที่ ${prevD} ➔ ว่าง ${work_date} ➔ D วันที่ ${nextD})`
              });
            }
          }
          storage.deleteRosterCell(staff_id, work_date);
          logAudit({
            action: 'CLEAR_ROSTER_CELL',
            unit_id,
            detail: `ล้างช่องเวรของ ${staff.full_name} วันที่ ${work_date}`
          });
          const monthStr = work_date.slice(0, 7);
          const payload = buildFullRosterResponse(unit_id, monthStr);
          return sendJson(res, 200, { success: true, ...payload });
        }

        let resolvedDutyRole = duty_role || 'BEDSIDE';
        if (resolvedDutyRole === 'IN_CHARGE' && staff.staff_type !== 'RN') {
          return sendJson(res, 400, {
            success: false,
            code: 'PN_CANNOT_BE_IN_CHARGE',
            message: `ไม่อนุญาตให้ตั้งผู้ช่วยพยาบาล (${staff.full_name} - PN) เป็นหัวหน้าเวร (In-Charge) ต้องเป็นพยาบาลวิชาชีพ (RN) เท่านั้น`
          });
        }

        if ((upperCode === 'D' || upperCode === 'N') && staff.staff_type === 'RN' && staff.license_expiry_date && staff.license_expiry_date < work_date) {
          return sendJson(res, 400, {
            success: false,
            code: 'RN_LICENSE_EXPIRED',
            message: `ไม่สามารถจัดเวรได้: ใบประกอบวิชาชีพของ ${staff.full_name} (RN) หมดอายุเมื่อ ${staff.license_expiry_date}`
          });
        }

        if (!allowForce && (upperCode === 'D' || upperCode === 'N')) {
          const ruleCheck = checkSingleAssignmentRules({
            storage,
            staff,
            workDate: work_date,
            targetShiftCode: upperCode
          });
          if (!ruleCheck.valid) {
            return sendJson(res, 409, {
              success: false,
              code: ruleCheck.code,
              message: ruleCheck.message
            });
          }

          const shiftQuotaCheck = checkShiftTotalQuotaRule({
            storage,
            unit,
            staff,
            workDate: work_date,
            targetShiftCode: upperCode,
            isOvertime: Boolean(is_overtime)
          });
          if (!shiftQuotaCheck.valid) {
            return sendJson(res, 409, {
              success: false,
              code: shiftQuotaCheck.code,
              roleCode: shiftQuotaCheck.roleCode || null,
              message: shiftQuotaCheck.message
            });
          }
        }

        if (!allowForce && OFF_CODES.has(upperCode)) {
          const offCheck = checkOffDaysRules({
            storage,
            unit,
            staff,
            startDate: work_date,
            endDate: work_date,
            targetShiftCode: upperCode,
            checkQuota: true
          });
          if (!offCheck.valid) {
            return sendJson(res, 409, {
              success: false,
              code: offCheck.code,
              message: offCheck.message
            });
          }
        }

        storage.upsertRosterCell({
          unit_id,
          staff_id,
          work_date,
          shift_code: upperCode,
          duty_role: resolvedDutyRole,
          assigned_zone: assigned_zone || '',
          is_overtime: Boolean(is_overtime),
          note: note || ''
        });
        // ย้ายดาวหัวหน้าเวร (IN_CHARGE ⭐) จากคนเดิมในกะเดียวกันของวันนั้นมาให้คนใหม่อัตโนมัติ (1 กะมี 1 ดาวเสมอ)
        if (resolvedDutyRole === 'IN_CHARGE' && (upperCode === 'D' || upperCode === 'N') && body.exclusive_in_charge !== false) {
          storage.clearOtherInChargeInShift(unit_id, work_date, upperCode, staff_id);
        }
        logAudit({
          action: 'UPSERT_ROSTER_CELL',
          unit_id,
          detail: `ปรับเวร ${staff.full_name} วันที่ ${work_date}: ${upperCode}${resolvedDutyRole === 'IN_CHARGE' ? ' ⭐ In-Charge' : ''}${is_overtime ? ' (OT)' : ''}`
        });

        const monthStr = work_date.slice(0, 7);
        const payload = buildFullRosterResponse(unit_id, monthStr);
        return sendJson(res, 200, { success: true, ...payload });
      }

      // 8. POST /api/roster/auto-generate (ตรวจห้ามจัดตารางล่วงหน้าเกิน 2 เดือน)
      if (req.method === 'POST' && pathname === '/api/roster/auto-generate') {
        const body = await readJsonBody(req);
        const unitId = body.unitId || storage.getUnits()[0]?.unit_id;
        if (!requireAuth(MANAGER_ROLES, unitId)) return;
        const monthStr = body.month || getCurrentThaiMonth();

        const horizon = checkAdvanceBookingHorizon(monthStr);
        if (!horizon.valid) {
          return sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
        }

        const unit = storage.getUnitById(unitId);
        if (!unit) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบแผนกที่ระบุ' });
        }

        const genInfo = generateUnitMonthlyRoster({
          storage,
          unit,
          monthStr,
          preserveLeaves: body.preserveLeaves !== false,
          preserveApproved: body.preserveApproved !== false
        });

        const preservedMsg = genInfo.preservedCells > 0
          ? ` (ล็อกและคงรายการที่จอง/อนุมัติ/ลาไว้แล้ว ${genInfo.preservedCells} ช่อง)`
          : '';
        logAudit({
          action: 'AUTO_GENERATE',
          unit_id: unit.unit_id,
          detail: `จัดตารางเวรอัตโนมัติ (D 07:00-19:00 / N 19:00-07:00) ประจำเดือน ${monthStr} จำนวน ${genInfo.staffCount} คน${preservedMsg}`
        });

        const payload = buildFullRosterResponse(unitId, monthStr);
        return sendJson(res, 200, { success: true, genInfo, ...payload });
      }

      // 9. POST /api/roster/publish
      if (req.method === 'POST' && pathname === '/api/roster/publish') {
        const body = await readJsonBody(req);
        const unitId = body.unitId;
        if (!requireAuth(MANAGER_ROLES, unitId)) return;
        const monthStr = body.month || getCurrentThaiMonth();

        const horizon = checkAdvanceBookingHorizon(monthStr);
        if (!horizon.valid) {
          return sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
        }

        const current = buildFullRosterResponse(unitId, monthStr);
        if (!current.evaluation.summary.isSafeToPublish && !body.forcePublish) {
          return sendJson(res, 409, {
            success: false,
            code: 'ROSTER_HAS_CRITICAL_ISSUES',
            message: `ไม่สามารถประกาศตารางเวรได้ พบข้อผิดพลาดระดับวิกฤต ${current.evaluation.summary.criticalCount} จุด`,
            violations: current.evaluation.violations.filter(v => v.severity === 'CRITICAL')
          });
        }

        const updatedCount = storage.publishUnitMonthRoster(unitId, monthStr);
        logAudit({
          action: 'PUBLISH_ROSTER',
          unit_id: unitId,
          detail: `อนุมัติและประกาศใช้ตารางเวรประจำเดือน ${monthStr} อย่างเป็นทางการ (${updatedCount} รายการ)`
        });
        storage.enqueueNotification({
          event_type: 'ROSTER_PUBLISHED',
          channel: 'LINE_OA',
          unit_id: unitId,
          title: `ประกาศตารางเวรประจำเดือน ${monthStr}`,
          message: `ตารางเวรประจำเดือน ${monthStr} ได้รับการอนุมัติและประกาศใช้อย่างเป็นทางการแล้ว (${updatedCount} รายการ)`,
          payload: { unit_id: unitId, month: monthStr, updatedCount }
        });

        const refreshed = buildFullRosterResponse(unitId, monthStr);
        return sendJson(res, 200, { success: true, updatedCount, ...refreshed });
      }

      // 10. POST /api/roster/clear
      if (req.method === 'POST' && pathname === '/api/roster/clear') {
        const body = await readJsonBody(req);
        const unitId = body.unitId;
        if (!requireAuth(MANAGER_ROLES, unitId)) return;
        const monthStr = body.month || getCurrentThaiMonth();
        const inputPwd = String(body.confirm_password ?? '').trim();

        const unitHeads = storage.getStaff({ unitId, activeOnly: true }).filter(s => s.clinical_ladder === 'HEAD' || s.system_role === 'HEAD_NURSE');
        const allHeads = unitHeads.length > 0
          ? unitHeads
          : storage.getStaff({ activeOnly: true }).filter(s => s.clinical_ladder === 'HEAD' || s.system_role === 'HEAD_NURSE');

        const curAuthRec = currentAuth.auth_id ? storage.getUserAuthById(currentAuth.auth_id) : null;
        const isOwnSecretValid = curAuthRec ? storage.verifyAuthSecret(curAuthRec, inputPwd) : false;

        const isValidPwd = Boolean(inputPwd) && (
          isOwnSecretValid ||
          storage.verifyMasterAdminPin(inputPwd) ||
          allHeads.some(h => storage.verifyStaffPin(h, inputPwd))
        );
        if (!isValidPwd) {
          return sendJson(res, 401, {
            success: false,
            code: 'INVALID_CLEAR_PASSWORD',
            message: 'รหัสผ่านยืนยันการล้างตารางไม่ถูกต้อง (กรุณาใช้รหัสผ่าน/PIN บัญชีของคุณ, รหัสผ่านกลาง หรือ PIN หัวหน้าแผนก)'
          });
        }

        seededUnitMonths.add(`${unitId}_${monthStr}`);
        storage.clearUnitMonthRoster(unitId, monthStr);
        logAudit({
          action: 'CLEAR_ROSTER',
          unit_id: unitId,
          detail: `ล้างข้อมูลตารางเวรเดือน ${monthStr}`
        });
        const refreshed = buildFullRosterResponse(unitId, monthStr);
        return sendJson(res, 200, { success: true, ...refreshed });
      }

      // 11. GET /api/roster/on-duty
      if (req.method === 'GET' && pathname === '/api/roster/on-duty') {
        if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
        const unitId = query.unitId || null;
        const at = query.at || null;
        if (unitId) {
          const unit = storage.getUnitById(unitId);
          const monthToCheck = (at ? String(at).slice(0, 7) : getCurrentThaiMonth());
          if (unit) ensureInitialDemoRoster(unit, monthToCheck);
        }
        const live = getOnDutyStaffAt({ storage, unitId, timestampIso: at });

        const targetDay = query.date || live.thaiDate;
        const dayEntries = storage.getRosterRange({
          unitId,
          startDate: targetDay,
          endDate: targetDay
        });
        const staffMap = {};
        for (const s of storage.getStaff()) staffMap[s.staff_id] = s;

        const enrich = (code) => dayEntries
          .filter(r => r.shift_code === code)
          .map(r => ({
            ...r,
            staff_type: staffMap[r.staff_id]?.staff_type || 'RN',
            full_name: staffMap[r.staff_id]?.full_name || r.staff_id,
            clinical_ladder: staffMap[r.staff_id]?.clinical_ladder || '',
            skills: staffMap[r.staff_id]?.skills || []
          }))
          .sort((a, b) => {
            if (a.duty_role === 'IN_CHARGE' && b.duty_role !== 'IN_CHARGE') return -1;
            if (b.duty_role === 'IN_CHARGE' && a.duty_role !== 'IN_CHARGE') return 1;
            if (a.staff_type !== b.staff_type) return a.staff_type === 'RN' ? -1 : 1;
            return a.staff_id.localeCompare(b.staff_id);
          });

        const targetHoliday = storage.getHolidaysMap({ startDate: targetDay, endDate: targetDay, activeOnly: true })[targetDay] || null;
        return sendJson(res, 200, {
          success: true,
          targetDate: targetDay,
          holiday: targetHoliday,
          liveNow: live,
          dayShiftRoster: enrich('D'),
          nightShiftRoster: enrich('N'),
          handoverSchedule: {
            morningHandover: '07:00 น. (ส่งเวร N 19:00-07:00 ➔ รับเวร D 07:00-19:00)',
            eveningHandover: '19:00 น. (ส่งเวร D 07:00-19:00 ➔ รับเวร N 19:00-07:00)'
          }
        });
      }

      // 12. GET / POST /api/swaps & POST /api/swaps/:swapId/review
      // รองรับครบ 3 โหมด:
      //  1) PRE_OFF_REQUEST (ขอหยุดต่อเนื่องห้ามเกิน 9 วัน + ตรวจโควตาการหยุด + ห้ามเกิน 2 เดือนล่วงหน้า)
      //  2) SHIFT_BOOKING   (จองเวรล่วงหน้า D หรือ N — ห้ามเกิน 2 เดือนล่วงหน้า + ห้าม D/N เกิน 3 วันติด + ห้าม N->D)
      //  3) SWAP            (ขอแลกเวร RN<->RN, PN<->PN — ห้ามเกิน 2 เดือนล่วงหน้า + ไม่เกิด D/N เกิน 3 วันติด / N->D / หยุดเกิน 9 วัน)
      if (pathname === '/api/swaps') {
        if (req.method === 'GET') {
          if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
          const staffMap = {};
          for (const s of storage.getStaff()) staffMap[s.staff_id] = s;
          const unitMap = {};
          for (const u of storage.getUnits()) unitMap[u.unit_id] = u;
          const list = storage.getSwaps(query.unitId || null).map(sw => ({
            ...sw,
            unit_name: unitMap[sw.unit_id]?.unit_name || sw.unit_id || '-',
            requester_name: staffMap[sw.requester_staff_id]?.full_name || sw.requester_staff_id,
            requester_type: staffMap[sw.requester_staff_id]?.staff_type || '',
            target_name: sw.target_staff_id ? (staffMap[sw.target_staff_id]?.full_name || sw.target_staff_id) : '-',
            target_type: sw.target_staff_id ? (staffMap[sw.target_staff_id]?.staff_type || '') : ''
          }));
          return sendJson(res, 200, { success: true, data: list });
        }

        if (req.method === 'POST') {
          if (!requireAuth()) return;
          const body = await readJsonBody(req);
          const reqType = String(body.request_type || 'SWAP').toUpperCase();
          if (SELF_SERVICE_ROLES.has(currentAuth.rbac_role) && currentAuth.staff_id && body.requester_staff_id !== currentAuth.staff_id) {
            return sendJson(res, 403, {
              success: false,
              code: 'FORBIDDEN_SELF_ONLY',
              message: 'สามารถยื่นคำขอได้เฉพาะในชื่อของตนเองเท่านั้น'
            });
          }
          const requester = storage.getStaffById(body.requester_staff_id);
          if (!requester) {
            return sendJson(res, 400, { success: false, message: 'กรุณาเลือกผู้ยื่นคำขอ' });
          }
          const unit = storage.getUnitById(body.unit_id || requester.assigned_units?.[0] || requester.primary_unit_id) || storage.getUnits()[0];

          // ตรวจห้ามจองล่วงหน้าเกิน 2 เดือนทุกประเภทคำขอ
          const datesToVerify = [body.requester_date, body.requester_end_date, body.target_date].filter(Boolean);
          for (const dt of datesToVerify) {
            const horizon = checkAdvanceBookingHorizon(dt);
            if (!horizon.valid) {
              return sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
            }
          }

          // โหมดที่ 1: ขอหยุดต่อเนื่อง / วันลาล่วงหน้า (PRE_OFF_REQUEST)
          if (reqType === 'PRE_OFF_REQUEST') {
            if (!body.requester_date) {
              return sendJson(res, 400, { success: false, message: 'กรุณาระบุวันที่ต้องการขอหยุด/ลา' });
            }
            const endDate = body.requester_end_date || body.requester_date;
            const leaveCode = String(body.requester_shift_code || 'OFF').toUpperCase();

            // ตรวจไม่ให้ยื่นคำขอซ้ำวันเดิมที่ยังมีคำขอรออนุมัติค้างอยู่
            const existingPendingMap = getPendingBookingsMapForStaff({
              storage,
              staffId: requester.staff_id,
              startDate: body.requester_date,
              endDate
            });
            const dupOffDate = Object.keys(existingPendingMap)[0];
            if (dupOffDate) {
              return sendJson(res, 400, {
                success: false,
                code: 'DUPLICATE_PENDING_BOOKING',
                message: `${requester.full_name} มีคำขอจองเวร/ขอหยุดวันที่ ${dupOffDate} รอพิจารณาอยู่แล้ว`
              });
            }

            const offCheck = checkOffDaysRules({
              storage,
              unit,
              staff: requester,
              startDate: body.requester_date,
              endDate,
              targetShiftCode: leaveCode,
              checkQuota: true,
              checkDailyShiftCoverage: true,
              includePendingBookings: true
            });
            if (!offCheck.valid) {
              return sendJson(res, 400, { success: false, code: offCheck.code, message: offCheck.message });
            }

            const created = storage.createSwapRequest({
              unit_id: unit.unit_id,
              request_type: 'PRE_OFF_REQUEST',
              requester_staff_id: requester.staff_id,
              requester_date: body.requester_date,
              requester_end_date: endDate,
              requester_shift_code: leaveCode,
              reason: body.reason || 'ขอหยุดล่วงหน้า'
            });
            storage.addAuditLog({
              action: 'PRE_OFF_REQUEST',
              actor: requester.full_name,
              unit_id: created.unit_id,
              detail: `${requester.full_name} (${requester.staff_type}) ขอหยุด ${leaveCode} วันที่ ${created.requester_date} ถึง ${endDate} (${offCheck.requestedDaysCount} วัน)`
            });
            return sendJson(res, 200, { success: true, data: created });
          }

          // โหมดที่ 2: ขอจองเวรล่วงหน้า (SHIFT_BOOKING — D หรือ N)
          if (reqType === 'SHIFT_BOOKING') {
            if (!body.requester_date) {
              return sendJson(res, 400, { success: false, message: 'กรุณาระบุวันที่ต้องการจองเวร' });
            }
            const bookShift = String(body.requester_shift_code || 'D').toUpperCase();
            if (bookShift !== 'D' && bookShift !== 'N') {
              return sendJson(res, 400, { success: false, message: 'การจองเวรล่วงหน้ารองรับเฉพาะเวร D (07:00-19:00) หรือ เวร N (19:00-07:00)' });
            }

            const existingPendingOnDay = getPendingBookingsMapForStaff({
              storage,
              staffId: requester.staff_id,
              startDate: body.requester_date,
              endDate: body.requester_date
            });
            if (existingPendingOnDay[body.requester_date]) {
              return sendJson(res, 400, {
                success: false,
                code: 'DUPLICATE_PENDING_BOOKING',
                message: `${requester.full_name} มีคำขอจองเวร/ขอหยุดวันที่ ${body.requester_date} รอพิจารณาอยู่แล้ว`
              });
            }

            const ruleCheck = checkSingleAssignmentRules({
              storage,
              staff: requester,
              workDate: body.requester_date,
              targetShiftCode: bookShift,
              includePendingBookings: true
            });
            if (!ruleCheck.valid) {
              return sendJson(res, 400, { success: false, code: ruleCheck.code, message: ruleCheck.message });
            }

            const shiftQuotaCheck = checkShiftTotalQuotaRule({
              storage,
              unit,
              staff: requester,
              workDate: body.requester_date,
              targetShiftCode: bookShift,
              isOvertime: Boolean(body.is_overtime),
              includePendingBookings: true
            });
            if (!shiftQuotaCheck.valid) {
              return sendJson(res, 400, {
                success: false,
                code: shiftQuotaCheck.code,
                roleCode: shiftQuotaCheck.roleCode || null,
                message: shiftQuotaCheck.message
              });
            }

            const created = storage.createSwapRequest({
              unit_id: unit.unit_id,
              request_type: 'SHIFT_BOOKING',
              requester_staff_id: requester.staff_id,
              requester_date: body.requester_date,
              requester_end_date: body.requester_date,
              requester_shift_code: bookShift,
              reason: body.reason || `ขอจองเวร ${bookShift} ล่วงหน้า`
            });
            storage.addAuditLog({
              action: 'SHIFT_BOOKING',
              actor: requester.full_name,
              unit_id: created.unit_id,
              detail: `${requester.full_name} (${requester.staff_type}) ยื่นจองเวร ${bookShift} ล่วงหน้า วันที่ ${created.requester_date}`
            });
            return sendJson(res, 200, { success: true, data: created });
          }

          // โหมดที่ 3: ขอแลกเวร (SWAP)
          const target = storage.getStaffById(body.target_staff_id);
          const check = validateSwapRequest({
            requester,
            target,
            requesterDate: body.requester_date,
            targetDate: body.target_date || body.requester_date,
            storage,
            unit
          });
          if (!check.valid) {
            return sendJson(res, 400, { success: false, code: check.code || 'SWAP_VALIDATION_FAILED', message: check.message });
          }

          const created = storage.createSwapRequest({
            unit_id: unit.unit_id,
            request_type: 'SWAP',
            requester_staff_id: requester.staff_id,
            requester_date: body.requester_date,
            requester_end_date: body.requester_date,
            requester_shift_code: check.requesterOriginalShift,
            target_staff_id: target.staff_id,
            target_date: body.target_date || body.requester_date,
            target_shift_code: check.targetOriginalShift,
            reason: body.reason || 'ขอสลับเวรระหว่างบุคลากรวิชาชีพเดียวกัน'
          });

          storage.addAuditLog({
            action: 'CREATE_SWAP',
            actor: requester.full_name,
            unit_id: created.unit_id,
            detail: `ขอแลกเวร [${requester.staff_type}↔${target.staff_type}]: ${requester.full_name} (${created.requester_date} เวร ${created.requester_shift_code}) ↔ ${target.full_name} (${created.target_date} เวร ${created.target_shift_code})`
          });
          return sendJson(res, 200, { success: true, data: created });
        }
      }

      function applySwapReviewDecision({ swapId, decision, reviewedBy, reviewNote }) {
        const swap = storage.getSwapById(swapId);
        if (!swap) {
          return { ok: false, statusCode: 404, code: 'SWAP_NOT_FOUND', message: 'ไม่พบรายการคำขอ' };
        }
        if (swap.status !== 'PENDING') {
          return { ok: false, statusCode: 400, code: 'ALREADY_REVIEWED', message: 'รายการนี้ได้รับการพิจารณาไปแล้ว' };
        }

        const unit = storage.getUnitById(swap.unit_id);

        if (decision === 'APPROVED') {
          if (swap.request_type === 'PRE_OFF_REQUEST') {
            const requester = storage.getStaffById(swap.requester_staff_id);
            const endDate = swap.requester_end_date || swap.requester_date;
            const offCheck = checkOffDaysRules({
              storage,
              unit,
              staff: requester,
              startDate: swap.requester_date,
              endDate,
              targetShiftCode: swap.requester_shift_code || 'OFF',
              checkQuota: true
            });
            if (!offCheck.valid) {
              return { ok: false, statusCode: 409, code: offCheck.code, message: offCheck.message };
            }

            const cells = offCheck.requestedDates.map(d => ({
              unit_id: swap.unit_id,
              staff_id: swap.requester_staff_id,
              work_date: d,
              shift_code: swap.requester_shift_code || 'OFF',
              duty_role: 'NONE',
              roster_status: 'SWAPPED',
              note: `อนุมัติขอหยุด: ${swap.reason}`
            }));
            storage.bulkUpsertRoster(cells);
          } else if (swap.request_type === 'SHIFT_BOOKING') {
            const requester = storage.getStaffById(swap.requester_staff_id);
            const ruleCheck = checkSingleAssignmentRules({
              storage,
              staff: requester,
              workDate: swap.requester_date,
              targetShiftCode: swap.requester_shift_code
            });
            if (!ruleCheck.valid) {
              return { ok: false, statusCode: 409, code: ruleCheck.code, message: ruleCheck.message };
            }
            const shiftQuotaCheck = checkShiftTotalQuotaRule({
              storage,
              unit,
              staff: requester,
              workDate: swap.requester_date,
              targetShiftCode: swap.requester_shift_code,
              isOvertime: false
            });
            if (!shiftQuotaCheck.valid) {
              return { ok: false, statusCode: 409, code: shiftQuotaCheck.code, message: shiftQuotaCheck.message };
            }
            storage.upsertRosterCell({
              unit_id: swap.unit_id,
              staff_id: swap.requester_staff_id,
              work_date: swap.requester_date,
              shift_code: swap.requester_shift_code,
              duty_role: 'BEDSIDE',
              roster_status: 'SWAPPED',
              note: `อนุมัติจองเวรล่วงหน้า: ${swap.reason}`
            });
          } else {
            const requester = storage.getStaffById(swap.requester_staff_id);
            const target = storage.getStaffById(swap.target_staff_id);
            const check = validateSwapRequest({
              requester,
              target,
              requesterDate: swap.requester_date,
              targetDate: swap.target_date,
              storage,
              unit
            });
            if (!check.valid) {
              return { ok: false, statusCode: 409, code: check.code || 'SWAP_CONFLICT', message: check.message };
            }

            if (swap.requester_date === swap.target_date) {
              storage.upsertRosterCell({
                unit_id: swap.unit_id,
                staff_id: requester.staff_id,
                work_date: swap.requester_date,
                shift_code: check.targetOriginalShift,
                roster_status: 'SWAPPED',
                note: `แลกเวรกับ ${target.full_name}`
              });
              storage.upsertRosterCell({
                unit_id: swap.unit_id,
                staff_id: target.staff_id,
                work_date: swap.target_date,
                shift_code: check.requesterOriginalShift,
                roster_status: 'SWAPPED',
                note: `แลกเวรกับ ${requester.full_name}`
              });
            } else {
              storage.upsertRosterCell({
                unit_id: swap.unit_id,
                staff_id: requester.staff_id,
                work_date: swap.requester_date,
                shift_code: 'OFF',
                roster_status: 'SWAPPED'
              });
              storage.upsertRosterCell({
                unit_id: swap.unit_id,
                staff_id: requester.staff_id,
                work_date: swap.target_date,
                shift_code: check.targetOriginalShift,
                roster_status: 'SWAPPED',
                note: `ขึ้นแทน ${target.full_name}`
              });
              storage.upsertRosterCell({
                unit_id: swap.unit_id,
                staff_id: target.staff_id,
                work_date: swap.target_date,
                shift_code: 'OFF',
                roster_status: 'SWAPPED'
              });
              storage.upsertRosterCell({
                unit_id: swap.unit_id,
                staff_id: target.staff_id,
                work_date: swap.requester_date,
                shift_code: check.requesterOriginalShift,
                roster_status: 'SWAPPED',
                note: `ขึ้นแทน ${requester.full_name}`
              });
            }
          }
        }

        const updated = storage.updateSwapStatus(swapId, {
          status: decision === 'APPROVED' ? 'APPROVED' : 'REJECTED',
          reviewed_by: currentAuth?.displayName || reviewedBy || 'หัวหน้าพยาบาล (Head Nurse)',
          review_note: reviewNote || ''
        });

        logAudit({
          action: decision === 'APPROVED' ? 'APPROVE_REQUEST' : 'REJECT_REQUEST',
          actor: updated.reviewed_by,
          unit_id: updated.unit_id,
          detail: `${decision === 'APPROVED' ? 'อนุมัติ' : 'ปฏิเสธ'}คำขอ ${updated.swap_id} (${updated.request_type}: ${updated.reason})`
        });
        storage.enqueueNotification({
          event_type: decision === 'APPROVED' ? 'SWAP_APPROVED' : 'SWAP_REJECTED',
          channel: 'LINE_OA',
          recipient_staff_id: updated.requester_staff_id,
          unit_id: updated.unit_id,
          title: decision === 'APPROVED' ? 'คำขอเวรได้รับการอนุมัติแล้ว' : 'คำขอเวรไม่ได้รับการอนุมัติ',
          message: `คำขอ ${updated.swap_id} (${updated.request_type} วันที่ ${updated.requester_date}) ${decision === 'APPROVED' ? 'ได้รับการอนุมัติและลงตารางแล้ว' : `ถูกปฏิเสธ${updated.review_note ? `: ${updated.review_note}` : ''}`}`,
          payload: { swap_id: updated.swap_id, status: updated.status, work_date: updated.requester_date }
        });

        return { ok: true, data: updated };
      }

      if (req.method === 'POST' && pathname === '/api/admin/swaps/approve-batch') {
        const body = await readJsonBody(req);
        const unitId = body.unitId;
        if (!requireAuth(MANAGER_ROLES, unitId || null)) return;
        const reviewedBy = currentAuth.displayName || body.reviewed_by || 'หัวหน้าพยาบาล (Mobile Admin)';
        const pendingSwaps = storage.getSwaps(unitId || null).filter(s => s.status === 'PENDING');
        const approvedIds = [];
        const skipped = [];

        for (const sw of pendingSwaps) {
          const outcome = applySwapReviewDecision({
            swapId: sw.swap_id,
            decision: 'APPROVED',
            reviewedBy,
            reviewNote: body.review_note || 'อนุมัติรวดเดียวผ่าน Mobile Admin'
          });
          if (outcome.ok) {
            approvedIds.push(sw.swap_id);
          } else {
            skipped.push({ swap_id: sw.swap_id, code: outcome.code, message: outcome.message });
          }
        }

        return sendJson(res, 200, {
          success: true,
          approvedCount: approvedIds.length,
          skippedCount: skipped.length,
          approvedIds,
          skipped
        });
      }

      const swapReviewMatch = pathname.match(/^\/api\/swaps\/([^/]+)\/review$/);
      if (swapReviewMatch && req.method === 'POST') {
        const swapId = decodeURIComponent(swapReviewMatch[1]);
        const targetSwap = storage.getSwapById(swapId);
        if (!requireAuth(MANAGER_ROLES, targetSwap?.unit_id || null)) return;
        const body = await readJsonBody(req);
        const decision = String(body.decision || '').toUpperCase();
        if (!['APPROVED', 'REJECTED'].includes(decision)) {
          return sendJson(res, 400, { success: false, message: 'กรุณาระบุการตัดสินใจ APPROVED หรือ REJECTED' });
        }
        const outcome = applySwapReviewDecision({
          swapId,
          decision,
          reviewedBy: currentAuth.displayName || body.reviewed_by || 'หัวหน้าพยาบาล (Head Nurse)',
          reviewNote: body.review_note || ''
        });
        if (!outcome.ok) {
          return sendJson(res, outcome.statusCode, {
            success: false,
            code: outcome.code,
            message: outcome.message
          });
        }
        return sendJson(res, 200, { success: true, data: outcome.data });
      }

      const swapCancelMatch = pathname.match(/^\/api\/swaps\/([^/]+)\/cancel$/);
      if (swapCancelMatch && req.method === 'POST') {
        if (!requireAuth()) return;
        const swapId = decodeURIComponent(swapCancelMatch[1]);
        const body = await readJsonBody(req);
        const staffId = String(body.staff_id || currentAuth.staff_id || '').trim();
        const swap = storage.getSwapById(swapId);
        if (!swap) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบรายการคำขอที่ต้องการยกเลิก' });
        }
        if (!staffId || swap.requester_staff_id !== staffId) {
          return sendJson(res, 403, {
            success: false,
            code: 'NOT_REQUEST_OWNER',
            message: 'สามารถยกเลิกได้เฉพาะคำขอที่ตนเองเป็นผู้ยื่นเท่านั้น'
          });
        }
        if (swap.status !== 'PENDING') {
          return sendJson(res, 400, {
            success: false,
            code: 'CANNOT_CANCEL_NON_PENDING',
            message: 'ไม่สามารถยกเลิกคำขอที่ได้รับการพิจารณาไปแล้วได้'
          });
        }
        const staff = storage.getStaffById(staffId);
        const cancelled = storage.cancelSwapRequest(swapId, staff?.full_name || staffId);
        storage.addAuditLog({
          action: 'CANCEL_REQUEST',
          actor: staff?.full_name || staffId,
          unit_id: swap.unit_id,
          detail: `${staff?.full_name || staffId} ยกเลิกคำขอ ${swap.swap_id} (${swap.request_type} วันที่ ${swap.requester_date})`
        });
        return sendJson(res, 200, { success: true, data: cancelled });
      }

      // 13. GET /api/reports/payroll
      if (req.method === 'GET' && pathname === '/api/reports/payroll') {
        if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
        const unitId = query.unitId || storage.getUnits()[0]?.unit_id;
        const monthStr = query.month || getCurrentThaiMonth();
        const full = buildFullRosterResponse(unitId, monthStr);
        const stats = full.evaluation.staffStats;

        const totals = stats.reduce((acc, s) => {
          acc.totalHours += s.total_hours;
          acc.totalD += s.count_d;
          acc.totalN += s.count_n;
          acc.totalOT += s.count_ot;
          acc.totalHolidayWork += Number(s.count_holiday_work || 0);
          acc.totalHolidayPay += Number(s.holiday_allowance || 0);
          acc.totalPay += s.total_allowance;
          if (s.staff_type === 'RN') acc.rnPay += s.total_allowance;
          else acc.pnPay += s.total_allowance;
          return acc;
        }, { totalHours: 0, totalD: 0, totalN: 0, totalOT: 0, totalHolidayWork: 0, totalHolidayPay: 0, totalPay: 0, rnPay: 0, pnPay: 0 });

        return sendJson(res, 200, {
          success: true,
          unit: full.unit,
          month: monthStr,
          shifts: full.shifts,
          holidays: full.holidays,
          staffStats: stats,
          totals
        });
      }

      // 13B. GET / POST / DELETE / SYNC วันหยุดราชการและวันหยุดนักขัตฤกษ์ประเทศไทย (/api/holidays)
      if (pathname === '/api/holidays') {
        if (req.method === 'GET') {
          if (!requireAuth()) return;
          const data = storage.getHolidays({
            year: query.year || null,
            month: query.month || null,
            activeOnly: query.includeInactive !== 'true'
          });
          return sendJson(res, 200, { success: true, data });
        }
        if (req.method === 'POST') {
          if (!requireAuth(MANAGER_ROLES)) return;
          const body = await readJsonBody(req);
          if (!body.holiday_date || !body.holiday_name_th) {
            return sendJson(res, 400, { success: false, message: 'กรุณาระบุวันที่ (YYYY-MM-DD) และชื่อวันหยุด' });
          }
          const saved = storage.upsertHoliday({
            holiday_date: body.holiday_date,
            holiday_name_th: body.holiday_name_th,
            holiday_type: body.holiday_type || 'SPECIAL',
            source: 'CUSTOM',
            is_active: body.is_active !== false
          });
          logAudit({
            action: 'UPSERT_HOLIDAY',
            unit_id: body.unit_id || null,
            detail: `บันทึกวันหยุดพิเศษ/นักขัตฤกษ์: ${saved.holiday_date} — ${saved.holiday_name_th} (${saved.holiday_type})`
          });
          return sendJson(res, 200, { success: true, data: saved, allHolidays: storage.getHolidays({ activeOnly: true }) });
        }
      }

      const holidayDeleteMatch = pathname.match(/^\/api\/holidays\/(\d{4}-\d{2}-\d{2})$/);
      if (holidayDeleteMatch && req.method === 'DELETE') {
        if (!requireAuth(MANAGER_ROLES)) return;
        const dateIso = holidayDeleteMatch[1];
        const delRes = storage.deleteHoliday(dateIso);
        logAudit({
          action: 'DELETE_HOLIDAY',
          unit_id: query.unitId || null,
          detail: `ลบวันหยุดออกจากปฏิทินระบบ: ${dateIso}`
        });
        return sendJson(res, 200, { success: true, ...delRes, allHolidays: storage.getHolidays({ activeOnly: true }) });
      }

      if (req.method === 'POST' && pathname === '/api/holidays/sync') {
        if (!requireAuth(MANAGER_ROLES)) return;
        const body = await readJsonBody(req);
        const GOOGLE_TH_HOLIDAY_ICS = 'https://calendar.google.com/calendar/ical/th.th%23holiday%40group.v.calendar.google.com/public/basic.ics';
        let syncMode = 'online_google_ics';
        let syncedItems = [];

        if (!body.offlineOnly) {
          try {
            const resp = await fetch(GOOGLE_TH_HOLIDAY_ICS, {
              signal: AbortSignal.timeout ? AbortSignal.timeout(7000) : undefined
            });
            if (resp.ok) {
              const icsText = await resp.text();
              syncedItems = parseThaiHolidaysIcs(icsText);
            }
          } catch (netErr) {
            // เครื่องอยู่ในเครือข่ายปิดหรือไม่มีอินเทอร์เน็ต -> ใช้ชุดวันหยุดราชการไทย Built-in ในเครื่องแทนโดยไม่เกิดข้อผิดพลาด
          }
        }

        if (syncedItems.length === 0) {
          syncMode = 'offline_builtin_seed';
          syncedItems = INITIAL_THAI_HOLIDAYS;
        } else {
          // ผสานข้อมูลพื้นฐานในตัวร่วมกับข้อมูลออนไลน์เพื่อให้ครบทุกปี 2025-2028+
          const onlineDates = new Set(syncedItems.map(x => x.holiday_date));
          for (const seedH of INITIAL_THAI_HOLIDAYS) {
            if (!onlineDates.has(seedH.holiday_date)) {
              syncedItems.push(seedH);
            }
          }
        }

        const statsSync = storage.bulkSyncHolidays(syncedItems, { preserveCustom: true });
        logAudit({
          action: 'SYNC_THAI_HOLIDAYS',
          unit_id: body.unit_id || null,
          detail: `ซิงก์ปฏิทินวันหยุดประเทศไทยสำเร็จ (${syncMode === 'online_google_ics' ? 'Google Thai Holidays Online' : 'ฐานข้อมูลวันหยุดไทยในเครื่อง'} — อัปเดต ${statsSync.upsertedCount} วัน)`
        });

        return sendJson(res, 200, {
          success: true,
          syncMode,
          ...statsSync,
          allHolidays: storage.getHolidays({ activeOnly: true })
        });
      }

      // 14. ENTERPRISE APIs: Auth Sessions, Attendance Logs, SBAR Handover, Payroll Snapshots, Notification Outbox
      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        const body = await readJsonBody(req);
        const token = body.token || extractSessionToken();
        const revoked = storage.revokeSession(token);
        if (currentAuth) {
          logAudit({
            action: 'USER_LOGOUT',
            unit_id: null,
            detail: `ออกจากระบบ (${currentAuth.username})`
          });
        }
        return sendJson(res, 200, { success: true, revoked }, { 'Set-Cookie': buildSessionCookie('', 0) });
      }

      if (req.method === 'GET' && pathname === '/api/auth/sessions') {
        if (!requireAuth(ADMIN_ROLES)) return;
        return sendJson(res, 200, {
          success: true,
          data: storage.listActiveSessions(query.staffId || null)
        });
      }

      if (req.method === 'GET' && pathname === '/api/attendance') {
        if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
        return sendJson(res, 200, {
          success: true,
          data: storage.getAttendanceLogs({
            unitId: query.unitId || null,
            staffId: query.staffId || null,
            startDate: query.startDate || query.date || null,
            endDate: query.endDate || query.date || null
          })
        });
      }

      if (req.method === 'POST' && (pathname === '/api/attendance/check-in' || pathname === '/api/attendance/check-out')) {
        if (!requireAuth()) return;
        const body = await readJsonBody(req);
        if (SELF_SERVICE_ROLES.has(currentAuth.rbac_role) && currentAuth.staff_id && body.staff_id !== currentAuth.staff_id) {
          return sendJson(res, 403, { success: false, code: 'FORBIDDEN_SELF_ONLY', message: 'สามารถบันทึกเวลาขึ้นเวรได้เฉพาะบัญชีของตนเองเท่านั้น' });
        }
        if (!body.unit_id || !body.staff_id || !body.work_date) {
          return sendJson(res, 400, { success: false, message: 'กรุณาระบุ unit_id, staff_id และ work_date' });
        }
        const nowIso = new Date().toISOString();
        const isOut = pathname.endsWith('/check-out');
        const saved = storage.upsertAttendanceLog({
          ...body,
          verified_by: currentAuth.displayName || body.verified_by || '',
          check_in_at: isOut ? body.check_in_at : (body.check_in_at || nowIso),
          check_out_at: isOut ? (body.check_out_at || nowIso) : body.check_out_at
        });
        return sendJson(res, 200, { success: true, data: saved });
      }

      if (pathname === '/api/handover-sbar') {
        if (req.method === 'GET') {
          if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
          return sendJson(res, 200, {
            success: true,
            data: storage.getHandoverSbars({
              unitId: query.unitId || null,
              workDate: query.date || null,
              limit: Number(query.limit || 50)
            })
          });
        }
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          if (!requireAuth(MANAGER_ROLES, body.unit_id || null)) return;
          if (!body.unit_id || !body.work_date) {
            return sendJson(res, 400, { success: false, message: 'กรุณาระบุ unit_id และ work_date สำหรับบันทึก SBAR' });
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
            actor: currentAuth.displayName || body.actor || saved.outgoing_incharge_id || 'หัวหน้าเวร (In-Charge)',
            unit_id: saved.unit_id,
            detail: `บันทึกส่งเวร SBAR (${saved.from_shift_code} ➔ ${saved.to_shift_code}) วันที่ ${saved.work_date} รหัส ${saved.handover_id}`
          });
          return sendJson(res, 200, { success: true, data: saved });
        }
      }

      const sbarAckMatch = pathname.match(/^\/api\/handover-sbar\/([^/]+)\/acknowledge$/);
      if (sbarAckMatch && req.method === 'POST') {
        if (!requireAuth(MANAGER_ROLES)) return;
        const handoverId = decodeURIComponent(sbarAckMatch[1]);
        const body = await readJsonBody(req);
        const updated = storage.acknowledgeHandoverSbar(handoverId, body.incoming_incharge_id || currentAuth.staff_id || null);
        if (!updated) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบรายการส่งเวร SBAR' });
        }
        return sendJson(res, 200, { success: true, data: updated });
      }

      if (req.method === 'GET' && pathname === '/api/payroll/snapshots') {
        if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
        const unitId = query.unitId || storage.getUnits()[0]?.unit_id || '';
        const monthStr = query.month || getCurrentThaiMonth();
        return sendJson(res, 200, {
          success: true,
          unit_id: unitId,
          month: monthStr,
          data: unitId ? storage.getPayrollSnapshots(unitId, monthStr) : []
        });
      }

      if (req.method === 'POST' && pathname === '/api/payroll/snapshots/lock') {
        const body = await readJsonBody(req);
        const unitId = body.unitId || storage.getUnits()[0]?.unit_id;
        if (!requireAuth(MANAGER_ROLES, unitId || null)) return;
        const monthStr = body.month || getCurrentThaiMonth();
        if (!unitId) {
          return sendJson(res, 400, { success: false, message: 'กรุณาระบุ unitId ที่ต้องการปิดงวดค่าตอบแทน' });
        }
        const full = buildFullRosterResponse(unitId, monthStr);
        const rateSnapshot = {};
        for (const sh of full.shifts) {
          rateSnapshot[sh.shift_code] = {
            rn_allowance_rate: sh.rn_allowance_rate,
            pn_allowance_rate: sh.pn_allowance_rate,
            rn_ot_rate: sh.rn_ot_rate,
            pn_ot_rate: sh.pn_ot_rate
          };
        }
        const statsByStaffId = {};
        const statsList = Array.isArray(full.evaluation.staffStats)
          ? full.evaluation.staffStats
          : Object.values(full.evaluation.staffStats || {});
        for (const s of statsList) {
          if (s && s.staff_id) statsByStaffId[s.staff_id] = s;
        }
        const rowsToLock = full.allUnitStaff.map(st => {
          const stat = statsByStaffId[st.staff_id] || {};
          return {
            staff_id: st.staff_id,
            staff_type: st.staff_type,
            count_d: stat.count_d || 0,
            count_n: stat.count_n || 0,
            count_ot: stat.count_ot || 0,
            count_holiday_work: stat.count_holiday_work || 0,
            total_hours: stat.total_hours || 0,
            regular_pay: stat.regular_allowance ?? stat.regular_pay ?? 0,
            holiday_pay: stat.holiday_allowance ?? stat.holiday_pay ?? 0,
            ot_pay: stat.ot_allowance ?? stat.ot_pay ?? 0,
            total_allowance: stat.total_allowance || 0,
            rate_snapshot: rateSnapshot
          };
        });
        const lockedBy = currentAuth.displayName || body.locked_by || 'หัวหน้าพยาบาล / การเงิน';
        const lockedRows = storage.savePayrollSnapshots(unitId, monthStr, rowsToLock, lockedBy);
        logAudit({
          action: 'LOCK_PAYROLL_SNAPSHOT',
          actor: lockedBy,
          unit_id: unitId,
          detail: `ปิดงวดและล็อกยอดค่าตอบแทนประจำเดือน ${monthStr} จำนวน ${lockedRows.length} คน`
        });
        storage.enqueueNotification({
          event_type: 'PAYROLL_LOCKED',
          channel: 'IN_APP',
          unit_id: unitId,
          title: `ปิดงวดค่าตอบแทนประจำเดือน ${monthStr}`,
          message: `ล็อกยอดค่าตอบแทนเวรแผนก ${full.unit.unit_name} เรียบร้อยแล้ว (${lockedRows.length} คน)`,
          payload: { unit_id: unitId, month: monthStr, staffCount: lockedRows.length }
        });
        return sendJson(res, 200, { success: true, count: lockedRows.length, data: lockedRows });
      }

      if (req.method === 'GET' && pathname === '/api/notifications/outbox') {
        if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
        return sendJson(res, 200, {
          success: true,
          data: storage.getNotificationOutbox({
            status: query.status || null,
            unitId: query.unitId || null,
            limit: Number(query.limit || 50)
          })
        });
      }

      const notifStatusMatch = pathname.match(/^\/api\/notifications\/outbox\/([^/]+)\/status$/);
      if (notifStatusMatch && req.method === 'POST') {
        if (!requireAuth(MANAGER_ROLES)) return;
        const notifId = decodeURIComponent(notifStatusMatch[1]);
        const body = await readJsonBody(req);
        const updated = storage.updateNotificationStatus(notifId, {
          status: body.status || 'SENT',
          last_error: body.last_error || ''
        });
        if (!updated) {
          return sendJson(res, 404, { success: false, message: 'ไม่พบรายการแจ้งเตือนในคิว Outbox' });
        }
        return sendJson(res, 200, { success: true, data: updated });
      }

      // 15. GET /api/audits
      if (req.method === 'GET' && pathname === '/api/audits') {
        if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return;
        return sendJson(res, 200, {
          success: true,
          data: storage.getAuditLogs(query.unitId || null, Number(query.limit || 40))
        });
      }

      return sendJson(res, 404, { success: false, message: `ไม่พบ API Endpoint: ${req.method} ${pathname}` });
    } catch (err) {
      console.error('[NurseRoster API Error]', err);
      return sendJson(res, 500, { success: false, message: err.message || 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์' });
    }
  };
}

module.exports = {
  createApiHandler
};
