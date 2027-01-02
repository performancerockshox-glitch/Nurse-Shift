/**
 * Mobile Admin Portal Routes Module (Split from portalRoutes.js — Phase 2A Clean Architecture)
 * รองรับ:
 *  - GET  /api/admin/directory
 *  - POST /api/admin/login
 *  - GET  /api/admin/dashboard
 */

const {
  SYSTEM_DEFAULTS,
  SECURITY_POLICY,
  SWAP_STATUS,
  RBAC_ROLES,
  REQUEST_TYPES,
  getDayOfWeekOffCap,
  loadShiftHeadcountPolicy,
  loadCrossWardPolicy,
  resolveHospitalName,
  getPublicPolicySummary
} = require('../config/rosterPolicy');
const {
  getCurrentThaiDate,
  getCurrentThaiMonth,
  computeFifoBookingQueue,
  checkSingleAssignmentRules,
  checkShiftTotalQuotaRule,
  checkOffDaysRules,
  checkOffPolicyCapOnApprove,
  validateSwapRequest
} = require('../services/rosterValidator');
const {
  getStaffHomeUnitIds,
  checkCrossWardEligibility
} = require('../services/crossWardShiftService');
const { dispatchLoginSecurityAlert } = require('../services/loginEmailAlertService');
const { dispatchRouteTable } = require('./routeTable');

async function getAdminDirectory(req, res, ctx) {
  const {
    sendJson, storage, config, getCurrentAuth, getHeadNurseAllowedUnits,
    isStaffInAllowedUnits, getHorizonPolicy, getBookingOpenHour, MANAGER_ROLES
  } = ctx;
  const isDemoMode = Boolean(config.seedDemoData);
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const basePayload = {
    success: true,
    hospitalName: resolveHospitalName(storage, config),
    currentMonth: getCurrentThaiMonth(),
    todayDate: getCurrentThaiDate(),
    masterPinDemoHint: isDemoMode ? String(process.env.CLEAR_ROSTER_PASSWORD || SYSTEM_DEFAULTS.CLEAR_ROSTER_DEFAULT_PIN).trim() : '',
    policy: getPublicPolicySummary(getHorizonPolicy ? getHorizonPolicy() : getBookingOpenHour(), loadShiftHeadcountPolicy(storage))
  };

  if (!isDemoMode && (!currentAuth || !MANAGER_ROLES.has(currentAuth.rbac_role))) {
    sendJson(res, 200, { ...basePayload, units: [], headNurses: [] });
    return true;
  }

  const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
  const units = storage.getUnits().filter(u => !allowedUnits || allowedUnits.has(u.unit_id));
  const headNurses = storage.getStaff({ activeOnly: true })
    .filter(s => s.clinical_ladder === 'HEAD' && (!allowedUnits || isStaffInAllowedUnits(s, allowedUnits)))
    .map(s => {
      const item = {
        staff_id: s.staff_id, employee_code: s.employee_code, full_name: s.full_name,
        staff_type: s.staff_type, clinical_ladder: s.clinical_ladder, primary_unit_id: s.primary_unit_id
      };
      if (isDemoMode) {
        const digits = String(s.phone || '').replace(/\D/g, '');
        item.pin_demo_hint = digits.length >= 4 ? digits.slice(-4) : '0000';
      }
      return item;
    });
  const pendingByUnit = {};
  for (const u of units) pendingByUnit[u.unit_id] = 0;
  for (const sw of storage.getSwaps(null)) {
    if (sw.status === SWAP_STATUS.PENDING && Object.prototype.hasOwnProperty.call(pendingByUnit, sw.unit_id)) {
      pendingByUnit[sw.unit_id] = (pendingByUnit[sw.unit_id] || 0) + 1;
    }
  }
  sendJson(res, 200, {
    ...basePayload,
    units: units.map(u => ({ ...u, pending_count: pendingByUnit[u.unit_id] || 0 })),
    headNurses
  });
  return true;
}

async function loginAdminPortal(req, res, ctx) {
  const { readJsonBody, sendJson, storage, config, getAdminAccountCount, loginRateLimiter, getClientIp, buildSessionCookie } = ctx;
  const body = await readJsonBody(req);
  const reviewerId = String(body.staff_id || 'ADMIN_MASTER').trim().toUpperCase();
  const inputPin = String(body.pin || '').trim();
  const clientIp = getClientIp ? getClientIp() : String(req.socket?.remoteAddress || '');
  const accBucketKey = `admin:${reviewerId}`;

  const preBlock = loginRateLimiter ? loginRateLimiter.checkBlocked(clientIp, accBucketKey) : { blocked: false };
  if (preBlock.blocked) {
    sendJson(res, preBlock.statusCode, { success: false, code: preBlock.code, message: preBlock.message },
      preBlock.retryAfterSec ? { 'Retry-After': String(preBlock.retryAfterSec) } : {});
    return true;
  }

  const headList = storage.getStaff({ activeOnly: true })
    .filter(s => s.clinical_ladder === 'HEAD' || s.system_role === 'HEAD_NURSE' || s.system_role === 'ADMIN');

  if (reviewerId === 'ADMIN_MASTER') {
    const isProductionMode = !Boolean(config.seedDemoData);
    const hasCustomEnvPin = Boolean(String(process.env.CLEAR_ROSTER_PASSWORD || '').trim());
    const hasAdmins = getAdminAccountCount ? getAdminAccountCount() > 0 : false;
    if (isProductionMode && hasAdmins && !hasCustomEnvPin && inputPin === SYSTEM_DEFAULTS.CLEAR_ROSTER_DEFAULT_PIN) {
      sendJson(res, 403, {
        success: false, code: 'DEFAULT_PIN_BLOCKED',
        message: 'ไม่อนุญาตให้เข้าสู่ระบบด้วยรหัสผ่านกลางเริ่มต้นในโหมดใช้งานจริง กรุณาเข้าสู่ระบบด้วยบัญชีผู้ดูแลระบบ หรือเปลี่ยนรหัสผ่านกลางในหน้าตั้งค่าก่อน'
      });
      return true;
    }

    const validMaster = Boolean(inputPin) && (storage.verifyMasterAdminPin(inputPin) || headList.some(h => storage.verifyStaffPin(h, inputPin)));
    if (!validMaster) {
      const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, accBucketKey) : { blocked: false };
      if (failStatus.blocked) {
        sendJson(res, failStatus.statusCode, { success: false, code: failStatus.code, message: failStatus.message },
          failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
        return true;
      }
      sendJson(res, 401, { success: false, code: 'INVALID_ADMIN_PIN', message: 'รหัส PIN สำหรับผู้ดูแล/หัวหน้าพยาบาลไม่ถูกต้อง' });
      return true;
    }
    if (loginRateLimiter) loginRateLimiter.clearAccount(accBucketKey);
    const session = storage.createSession({ auth_id: null, staff_id: 'ADMIN_MASTER', device_info: String(req.headers['user-agent'] || '').slice(0, 160), ip_address: clientIp });
    const masterUnitId = body.unit_id || storage.getUnits()[0]?.unit_id || null;
    const masterUnitName = masterUnitId ? (storage.getUnitById(masterUnitId)?.unit_name || masterUnitId) : '';
    dispatchLoginSecurityAlert({
      storage, config, eventType: 'LOGIN_SUCCESS', sourceChannel: 'MOBILE ADMIN (/admin)',
      username: 'ADMIN_MASTER', displayName: 'หัวหน้าพยาบาล (PIN กลาง)', staffId: 'ADMIN_MASTER',
      rbacRole: 'ADMIN', unitId: masterUnitId, unitName: masterUnitName, ipAddress: clientIp,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 160)
    });
    sendJson(res, 200, {
      success: true, session,
      profile: {
        staff_id: 'ADMIN_MASTER', full_name: 'หัวหน้าพยาบาล (Head Nurse)',
        role_label: 'ผู้ดูแลระบบ / หัวหน้าพยาบาล', primary_unit_id: body.unit_id || storage.getUnits()[0]?.unit_id || ''
      }
    }, { 'Set-Cookie': buildSessionCookie(session.token) });
    return true;
  }

  const headStaff = headList.find(s => String(s.staff_id).toUpperCase() === reviewerId);
  if (!headStaff) {
    const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, accBucketKey) : { blocked: false };
    if (failStatus.blocked) {
      sendJson(res, failStatus.statusCode, { success: false, code: failStatus.code, message: failStatus.message },
        failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
      return true;
    }
    sendJson(res, 404, { success: false, message: 'ไม่พบรายชื่อหัวหน้าพยาบาลที่เลือก' });
    return true;
  }

  const headAuth = storage.getUserAuthByStaffId(headStaff.staff_id);
  if (headAuth && !headAuth.is_active) {
    sendJson(res, 403, { success: false, code: 'ACCOUNT_INACTIVE', message: 'บัญชีผู้ใช้งานถูกปิดการใช้งาน (Inactive) กรุณาติดต่อผู้ดูแลระบบ' });
    return true;
  }
  if (headAuth?.locked_until && new Date(headAuth.locked_until).getTime() > Date.now()) {
    sendJson(res, 423, { success: false, code: 'ACCOUNT_LOCKED', message: SECURITY_POLICY.buildAccountLockedMessage('รหัส PIN') });
    return true;
  }

  const isDefaultBlocked = !Boolean(config.seedDemoData)
    && !String(process.env.CLEAR_ROSTER_PASSWORD || '').trim()
    && (getAdminAccountCount ? getAdminAccountCount() > 0 : false)
    && inputPin === SYSTEM_DEFAULTS.CLEAR_ROSTER_DEFAULT_PIN;
  const headPinValid = Boolean(inputPin) && (
    storage.verifyStaffPin(headStaff, inputPin) ||
    (headAuth && storage.verifyAuthSecret(headAuth, inputPin)) ||
    (!isDefaultBlocked && storage.verifyMasterAdminPin(inputPin))
  );
  if (!headPinValid) {
    const updatedFail = headAuth
      ? storage.recordFailedLogin(
        headAuth.auth_id,
        SECURITY_POLICY.MAX_FAILED_LOGIN_ATTEMPTS,
        SECURITY_POLICY.ACCOUNT_LOCKOUT_MINUTES
      )
      : null;
    const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, accBucketKey) : { blocked: false };
    if (updatedFail?.locked_until && new Date(updatedFail.locked_until).getTime() > Date.now()) {
      const lockHeadUnitId = headStaff.primary_unit_id || null;
      const lockHeadUnitName = lockHeadUnitId ? (storage.getUnitById(lockHeadUnitId)?.unit_name || lockHeadUnitId) : '';
      const lockMsg = SECURITY_POLICY.buildLockoutTriggeredMessage('รหัส PIN');
      dispatchLoginSecurityAlert({
        storage, config, eventType: 'LOGIN_LOCKOUT', sourceChannel: 'MOBILE ADMIN (/admin)',
        username: headAuth?.username || headStaff.employee_code || headStaff.staff_id, displayName: headStaff.full_name,
        staffId: headStaff.staff_id, rbacRole: headAuth?.rbac_role || RBAC_ROLES.HEAD_NURSE,
        unitId: lockHeadUnitId, unitName: lockHeadUnitName, ipAddress: clientIp,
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
    sendJson(res, 401, { success: false, code: 'INVALID_ADMIN_PIN', message: 'รหัส PIN (PIN ส่วนตัวหัวหน้าแผนก หรือ PIN กลาง) ไม่ถูกต้อง' });
    return true;
  }

  if (loginRateLimiter) loginRateLimiter.clearAccount(accBucketKey, headAuth?.auth_id, headAuth?.username, headStaff.staff_id);
  const headSession = storage.createSession({ auth_id: headAuth?.auth_id || null, staff_id: headStaff.staff_id, device_info: String(req.headers['user-agent'] || '').slice(0, 160), ip_address: clientIp });
  const headUnitId = headStaff.primary_unit_id || null;
  const headUnitName = headUnitId ? (storage.getUnitById(headUnitId)?.unit_name || headUnitId) : '';
  dispatchLoginSecurityAlert({
    storage, config, eventType: 'LOGIN_SUCCESS', sourceChannel: 'MOBILE ADMIN (/admin)',
    username: headAuth?.username || headStaff.employee_code || headStaff.staff_id, displayName: headStaff.full_name,
    staffId: headStaff.staff_id, rbacRole: headAuth?.rbac_role || 'HEAD_NURSE',
    unitId: headUnitId, unitName: headUnitName, ipAddress: clientIp,
    userAgent: String(req.headers['user-agent'] || '').slice(0, 160)
  });
  sendJson(res, 200, {
    success: true, session: headSession,
    profile: {
      staff_id: headStaff.staff_id, full_name: `${headStaff.full_name} (หัวหน้าแผนก)`,
      role_label: `${headStaff.clinical_ladder} • ${headStaff.staff_type}`, primary_unit_id: headStaff.primary_unit_id
    }
  }, { 'Set-Cookie': buildSessionCookie(headSession.token) });
  return true;
}

async function getAdminDashboard(req, res, ctx) {
  const {
    query, sendJson, storage, requireAuth, getHeadNurseAllowedUnits, resolveScopedDefaultUnitId,
    getHorizonPolicy, getBookingOpenHour, buildFullRosterResponse, checkHorizon, MANAGER_ROLES
  } = ctx;
  const allUnits = storage.getUnits();
  const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
  const units = allowedUnits ? allUnits.filter(u => allowedUnits.has(u.unit_id)) : allUnits;
  const monthStr = query.month || getCurrentThaiMonth();
  const resolvedUnitId = resolveScopedDefaultUnitId
    ? resolveScopedDefaultUnitId(query.unitId)
    : (query.unitId || units[0]?.unit_id || '');
  if (!requireAuth(MANAGER_ROLES, resolvedUnitId || null)) return true;
  if (units.length === 0) {
    sendJson(res, 200, {
      success: true, emptyState: true, unit: null, units: [], month: monthStr, horizon: checkHorizon(monthStr),
      counts: { pending: 0, approved: 0, rejected: 0, cancelled: 0, total: 0 },
      evaluationSummary: { criticalCount: 0, warningCount: 0, isSafeToPublish: true }, swaps: [], dailyOverview: []
    });
    return true;
  }
  const unitId = resolvedUnitId || units[0]?.unit_id;
  const full = buildFullRosterResponse(unitId, monthStr);
  const unit = full.unit;
  const staffMap = {};
  for (const s of storage.getStaff()) staffMap[s.staff_id] = s;
  const allSwapsGlobal = storage.getSwaps(null);
  const pendingByUnit = {};
  for (const u of units) pendingByUnit[u.unit_id] = 0;
  for (const sw of allSwapsGlobal) {
    if (sw.status === SWAP_STATUS.PENDING && Object.prototype.hasOwnProperty.call(pendingByUnit, sw.unit_id)) {
      pendingByUnit[sw.unit_id] = (pendingByUnit[sw.unit_id] || 0) + 1;
    }
  }
  const unitMapAll = {};
  for (const u of allUnits) unitMapAll[u.unit_id] = u;
  const crossWardPolAdmin = loadCrossWardPolicy(storage);
  const unitSwaps = allSwapsGlobal.filter(sw => sw.unit_id === unit.unit_id);
  const adminFifo = computeFifoBookingQueue({ storage, unit, activeStaff: full.staff, dailyOverrideMap: full.dailyShiftQuotaMap, swaps: unitSwaps });

  const enrichedSwaps = unitSwaps.map(sw => {
    const reqStaff = staffMap[sw.requester_staff_id];
    const tgtStaff = sw.target_staff_id ? staffMap[sw.target_staff_id] : null;
    const fifoInfo = adminFifo.bySwapId[sw.swap_id] || null;
    let canApprove = sw.status === SWAP_STATUS.PENDING;
    let blockCode = null;
    let blockReason = null;
    let quotaSnapshot = '';

    if (sw.status === SWAP_STATUS.PENDING && reqStaff) {
      const dStr = sw.requester_date;
      const dailyQuota = full.dailyShiftQuotaMap?.[dStr] || null;
      const dayHeatmap = full.evaluation?.dailyHeatmap?.[dStr] || null;
      const isRn = reqStaff.staff_type === 'RN';

      if (sw.request_type === REQUEST_TYPES.SHIFT_BOOKING) {
        const shiftCodeVal = String(sw.requester_shift_code || '').toUpperCase();
        const curCnt = shiftCodeVal === 'D' ? (isRn ? (dayHeatmap?.D?.regularRn || 0) : (dayHeatmap?.D?.regularPn || 0)) : (isRn ? (dayHeatmap?.N?.regularRn || 0) : (dayHeatmap?.N?.regularPn || 0));
        const maxCnt = shiftCodeVal === 'D'
          ? (isRn ? (dailyQuota?.effectiveMaxRnD ?? unit.max_rn_day) : (dailyQuota?.effectiveMaxPnD ?? unit.max_pn_day))
          : (isRn ? (dailyQuota?.effectiveMaxRnN ?? unit.max_rn_night) : (dailyQuota?.effectiveMaxPnN ?? unit.max_pn_night));
        quotaSnapshot = fifoInfo ? `เวร ${shiftCodeVal} (${reqStaff.staff_type}): ${curCnt}/${maxCnt} คน • ${fifoInfo.queue_label}` : `เวร ${shiftCodeVal} (${reqStaff.staff_type}): ${curCnt}/${maxCnt} คน`;
        const r1 = checkSingleAssignmentRules({ storage, staff: reqStaff, workDate: dStr, targetShiftCode: shiftCodeVal });
        const r2 = r1.valid ? checkShiftTotalQuotaRule({ storage, unit, staff: reqStaff, workDate: dStr, targetShiftCode: shiftCodeVal, isOvertime: false }) : r1;
        if (!r2.valid) { canApprove = false; blockCode = r2.code; blockReason = r2.message; }
      } else if (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
        const dowCap = getDayOfWeekOffCap(dStr);
        const maxOff = isRn ? (dailyQuota?.rnRequestOffCap ?? dowCap.rnRequestOffCap) : (dailyQuota?.pnRequestOffCap ?? dowCap.pnRequestOffCap);
        quotaSnapshot = fifoInfo ? `ขอหยุด ${reqStaff.staff_type} วัน${dowCap.dayNameThai}: ${fifoInfo.queue_label}` : `ขอหยุด ${reqStaff.staff_type} วัน${dowCap.dayNameThai} (โควตา ${maxOff} คน)`;
        const offChk = checkOffDaysRules({ storage, unit, staff: reqStaff, startDate: dStr, endDate: sw.requester_end_date || dStr, targetShiftCode: sw.requester_shift_code || 'OFF', checkQuota: true, checkDailyShiftCoverage: false });
        const capChk = offChk.valid ? checkOffPolicyCapOnApprove({ storage, unit, staff: reqStaff, startDate: dStr, endDate: sw.requester_end_date || dStr, excludeSwapId: sw.swap_id }) : offChk;
        if (!capChk.valid) { canApprove = false; blockCode = capChk.code; blockReason = capChk.message; }
      } else if (sw.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) {
        const cwChk = checkCrossWardEligibility({ storage, staff: reqStaff, targetUnit: unit, workDate: dStr, shiftCode: sw.requester_shift_code, policy: crossWardPolAdmin, excludeSwapId: sw.swap_id });
        const homeUid = getStaffHomeUnitIds(reqStaff)[0] || '';
        const homeName = homeUid ? (unitMapAll[homeUid]?.unit_name || homeUid) : 'ไม่ระบุสังกัด';
        const cwOtLabel = crossWardPolAdmin.default_is_overtime !== false ? 'นับเป็น OT ข้ามวอร์ด' : 'ปกติ ไม่นับ OT';
        quotaSnapshot = `ข้ามวอร์ดจาก ${homeName} • เวร ${sw.requester_shift_code} (${cwOtLabel})`;
        if (!cwChk.valid) { canApprove = false; blockCode = cwChk.code; blockReason = cwChk.message; }
      } else {
        quotaSnapshot = 'ตรวจเงื่อนไขแลกเวรสายวิชาชีพเดียวกัน';
        const swapChk = tgtStaff
          ? validateSwapRequest({ requester: reqStaff, target: tgtStaff, requesterDate: sw.requester_date, targetDate: sw.target_date, storage, unit })
          : { valid: false, code: 'TARGET_NOT_FOUND', message: 'ไม่พบข้อมูลคู่แลกเวร' };
        if (!swapChk.valid) { canApprove = false; blockCode = swapChk.code || 'SWAP_CONFLICT'; blockReason = swapChk.message; }
      }
    }

    const homeUnitId = reqStaff ? (getStaffHomeUnitIds(reqStaff)[0] || '') : '';
    return {
      ...sw, unit_name: unit.unit_name, home_unit_id: homeUnitId,
      home_unit_name: homeUnitId ? (unitMapAll[homeUnitId]?.unit_name || homeUnitId) : '-',
      requester_name: reqStaff?.full_name || sw.requester_staff_id, requester_type: reqStaff?.staff_type || '',
      requester_ladder: reqStaff?.clinical_ladder || '', target_name: tgtStaff ? tgtStaff.full_name : '-',
      target_type: tgtStaff ? tgtStaff.staff_type : '', can_approve: canApprove,
      block_code: blockCode, block_reason: blockReason, quota_snapshot: quotaSnapshot, fifo_queue: fifoInfo
    };
  });

  const counts = {
    pending: enrichedSwaps.filter(s => s.status === SWAP_STATUS.PENDING).length,
    approved: enrichedSwaps.filter(s => s.status === SWAP_STATUS.APPROVED).length,
    rejected: enrichedSwaps.filter(s => s.status === SWAP_STATUS.REJECTED).length,
    cancelled: enrichedSwaps.filter(s => s.status === SWAP_STATUS.CANCELLED).length,
    total: enrichedSwaps.length
  };
  const crossWardStaffIdSet = new Set((full.staff || []).filter(s => s.is_cross_ward_staff).map(s => s.staff_id));
  const crossWardByDay = {};
  for (const entry of (full.rosterEntries || [])) {
    if (!crossWardStaffIdSet.has(entry.staff_id)) continue;
    const shiftCodeVal = String(entry.shift_code || '').toUpperCase();
    if (shiftCodeVal !== 'D' && shiftCodeVal !== 'N') continue;
    if (!crossWardByDay[entry.work_date]) crossWardByDay[entry.work_date] = { d: new Set(), n: new Set(), all: new Set() };
    if (shiftCodeVal === 'D') crossWardByDay[entry.work_date].d.add(entry.staff_id);
    if (shiftCodeVal === 'N') crossWardByDay[entry.work_date].n.add(entry.staff_id);
    crossWardByDay[entry.work_date].all.add(entry.staff_id);
  }
  const overviewDays = full.evaluation?.days || [];
  const dailyOverview = overviewDays.map(iso => {
    const dayHeatmap = full.evaluation?.dailyHeatmap?.[iso] || {};
    const dailyQuota = full.dailyShiftQuotaMap?.[iso] || {};
    const cwDay = crossWardByDay[iso] || null;
    const dOk = dayHeatmap.D?.status === 'OK';
    const nOk = dayHeatmap.N?.status === 'OK';
    return {
      work_date: iso, holiday: full.holidayMap?.[iso] || null,
      rn_d: dayHeatmap.D?.regularRn || 0, rn_d_min: dayHeatmap.D?.minRn ?? dailyQuota.effectiveMinRnD ?? unit.min_rn_day, rn_d_max: dayHeatmap.D?.maxRn ?? dailyQuota.effectiveMaxRnD ?? unit.max_rn_day,
      pn_d: dayHeatmap.D?.regularPn || 0, pn_d_max: dayHeatmap.D?.maxPn ?? dailyQuota.effectiveMaxPnD ?? unit.max_pn_day,
      rn_n: dayHeatmap.N?.regularRn || 0, rn_n_max: dayHeatmap.N?.maxRn ?? dailyQuota.effectiveMaxRnN ?? unit.max_rn_night,
      pn_n: dayHeatmap.N?.regularPn || 0, pn_n_max: dayHeatmap.N?.maxPn ?? dailyQuota.effectiveMaxPnN ?? unit.max_pn_night,
      off_rn: dayHeatmap.OFF?.rn || 0, off_pn: dayHeatmap.OFF?.pn || 0,
      cross_ward_d: cwDay ? cwDay.d.size : 0, cross_ward_n: cwDay ? cwDay.n.size : 0, cross_ward_total: cwDay ? cwDay.all.size : 0,
      incharge_d: Boolean(dayHeatmap.D?.hasInCharge), incharge_n: Boolean(dayHeatmap.N?.hasInCharge),
      status: (dOk && nOk) ? 'OK' : ((dayHeatmap.D?.status === 'CRIT' || dayHeatmap.N?.status === 'CRIT') ? 'CRIT' : 'WARN')
    };
  });

  sendJson(res, 200, {
    success: true,
    policy: getPublicPolicySummary(getHorizonPolicy ? getHorizonPolicy() : getBookingOpenHour(), loadShiftHeadcountPolicy(storage), crossWardPolAdmin),
    unit: { ...unit, pending_count: pendingByUnit[unit.unit_id] || 0 },
    units: units.map(u => ({ unit_id: u.unit_id, unit_name: u.unit_name, unit_type: u.unit_type, pending_count: pendingByUnit[u.unit_id] || 0 })),
    month: monthStr, horizon: checkHorizon(monthStr), counts,
    evaluationSummary: full.evaluation?.summary || { criticalCount: 0, warningCount: 0, isSafeToPublish: true },
    swaps: enrichedSwaps, dailyOverview
  });
  return true;
}

const ADMIN_PORTAL_ROUTES = [
  { method: 'GET', path: '/api/admin/directory', handler: getAdminDirectory },
  { method: 'POST', path: '/api/admin/login', handler: loginAdminPortal },
  { method: 'GET', path: '/api/admin/dashboard', handler: getAdminDashboard }
];

async function handleAdminPortalRoutes(req, res, ctx) {
  return dispatchRouteTable(ADMIN_PORTAL_ROUTES, req, res, ctx);
}

module.exports = { handleAdminPortalRoutes };
