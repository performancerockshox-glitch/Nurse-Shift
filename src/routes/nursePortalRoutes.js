/**
 * Mobile Nurse Portal Routes Module (Split from portalRoutes.js — Phase 2A Clean Architecture)
 * รองรับ:
 *  - GET  /api/nurse/directory
 *  - POST /api/nurse/login
 *  - GET  /api/nurse/me-roster
 */

const {
  RULES,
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
  enumerateDateRange,
  computeFifoBookingQueue,
  checkSingleAssignmentRules,
  checkOffDaysRules,
  evaluateUnitMonthRoster
} = require('../services/rosterValidator');
const {
  loadAutoApprovePolicy,
  isAutoApprovedSwapRecord,
  canSelfCancelSwap
} = require('../services/autoApprovePolicyService');
const {
  getStaffHomeUnitIds,
  countMonthlyRestDaysAcrossUnits
} = require('../services/crossWardShiftService');
const { dispatchLoginSecurityAlert } = require('../services/loginEmailAlertService');
const { loadFairTierPolicy } = require('../services/fairTierPolicyService');
const { dispatchRouteTable } = require('./routeTable');

async function getNurseDirectory(req, res, ctx) {
  const {
    sendJson, storage, config, getCurrentAuth, getHeadNurseAllowedUnits,
    isStaffInAllowedUnits, getHorizonPolicy, getBookingOpenHour, SELF_SERVICE_ROLES
  } = ctx;
  const isDemoMode = Boolean(config.seedDemoData);
  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const basePayload = {
    success: true,
    hospitalName: resolveHospitalName(storage, config),
    currentMonth: getCurrentThaiMonth(),
    todayDate: getCurrentThaiDate(),
    policy: getPublicPolicySummary(getHorizonPolicy ? getHorizonPolicy() : getBookingOpenHour(), loadShiftHeadcountPolicy(storage))
  };

  if (!isDemoMode && !currentAuth) {
    sendJson(res, 200, { ...basePayload, units: [], staff: [] });
    return true;
  }

  const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
  const allUnits = storage.getUnits();
  const visibleUnits = allowedUnits ? allUnits.filter(u => allowedUnits.has(u.unit_id)) : allUnits;
  let activeStaff = storage.getStaff({ activeOnly: true });

  if (!isDemoMode && currentAuth) {
    if (SELF_SERVICE_ROLES.has(currentAuth.rbac_role)) {
      activeStaff = currentAuth.staff_id ? activeStaff.filter(s => s.staff_id === currentAuth.staff_id) : [];
    } else if (allowedUnits) {
      activeStaff = activeStaff.filter(s => isStaffInAllowedUnits(s, allowedUnits));
    }
  }

  const staffList = activeStaff.map(s => {
    const item = {
      staff_id: s.staff_id, employee_code: s.employee_code, full_name: s.full_name,
      staff_type: s.staff_type, clinical_ladder: s.clinical_ladder,
      primary_unit_id: s.primary_unit_id || '', assigned_units: s.assigned_units || []
    };
    if (isDemoMode) {
      const digits = String(s.phone || '').replace(/\D/g, '');
      item.pin_demo_hint = digits.length >= 4 ? digits.slice(-4) : '0000';
    }
    return item;
  });
  sendJson(res, 200, { ...basePayload, units: visibleUnits, staff: staffList });
  return true;
}

async function loginNursePortal(req, res, ctx) {
  const { readJsonBody, sendJson, storage, config, loginRateLimiter, getClientIp, buildSessionCookie } = ctx;
  const body = await readJsonBody(req);
  const queryKey = String(body.staff_id || body.employee_code || '').trim().toUpperCase();
  const inputPin = String(body.pin || '').replace(/\D/g, '');
  if (!queryKey) {
    sendJson(res, 400, { success: false, message: 'กรุณาเลือกชื่อบุคลากรหรือระบุรหัสพนักงาน' });
    return true;
  }

  const clientIp = getClientIp ? getClientIp() : String(req.socket?.remoteAddress || '');
  const accBucketKey = `nurse:${queryKey}`;
  const preBlock = loginRateLimiter ? loginRateLimiter.checkBlocked(clientIp, accBucketKey) : { blocked: false };
  if (preBlock.blocked) {
    sendJson(res, preBlock.statusCode, { success: false, code: preBlock.code, message: preBlock.message },
      preBlock.retryAfterSec ? { 'Retry-After': String(preBlock.retryAfterSec) } : {});
    return true;
  }

  const staff = storage.getStaff({ activeOnly: true }).find(
    s => String(s.staff_id).toUpperCase() === queryKey || String(s.employee_code).toUpperCase() === queryKey
  );
  if (!staff) {
    const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, accBucketKey) : { blocked: false };
    if (failStatus.blocked) {
      sendJson(res, failStatus.statusCode, { success: false, code: failStatus.code, message: failStatus.message },
        failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
      return true;
    }
    sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรในระบบ' });
    return true;
  }

  const authRec = storage.getUserAuthByStaffId(staff.staff_id);
  if (authRec && !authRec.is_active) {
    sendJson(res, 403, { success: false, code: 'ACCOUNT_INACTIVE', message: 'บัญชีผู้ใช้งานถูกปิดการใช้งาน (Inactive) กรุณาติดต่อผู้ดูแลระบบ' });
    return true;
  }
  if (authRec?.locked_until && new Date(authRec.locked_until).getTime() > Date.now()) {
    sendJson(res, 423, { success: false, code: 'ACCOUNT_LOCKED', message: SECURITY_POLICY.buildAccountLockedMessage('รหัส PIN') });
    return true;
  }

  const pinOk = storage.verifyStaffPin(staff, inputPin) || (authRec && storage.verifyAuthSecret(authRec, String(body.pin || '').trim()));
  if (!pinOk) {
    const updatedFail = authRec
      ? storage.recordFailedLogin(
        authRec.auth_id,
        SECURITY_POLICY.MAX_FAILED_LOGIN_ATTEMPTS,
        SECURITY_POLICY.ACCOUNT_LOCKOUT_MINUTES
      )
      : null;
    const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, `nurse:${staff.staff_id}`) : { blocked: false };
    if (updatedFail?.locked_until && new Date(updatedFail.locked_until).getTime() > Date.now()) {
      const lockUnitId = staff.primary_unit_id || null;
      const lockUnitName = lockUnitId ? (storage.getUnitById(lockUnitId)?.unit_name || lockUnitId) : '';
      const lockMsg = SECURITY_POLICY.buildLockoutTriggeredMessage('รหัส PIN');
      dispatchLoginSecurityAlert({
        storage, config, eventType: 'LOGIN_LOCKOUT', sourceChannel: 'MOBILE NURSE (/nurse)',
        username: authRec?.username || staff.employee_code || staff.staff_id, displayName: staff.full_name,
        staffId: staff.staff_id, rbacRole: authRec?.rbac_role || staff.staff_type || RBAC_ROLES.RN,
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
    sendJson(res, 401, { success: false, code: 'INVALID_PIN', message: 'รหัส PIN ยืนยันตัวตนไม่ถูกต้อง' });
    return true;
  }

  if (loginRateLimiter) loginRateLimiter.clearAccount(accBucketKey, `nurse:${staff.staff_id}`, authRec?.auth_id, authRec?.username);
  const session = storage.createSession({ auth_id: authRec?.auth_id || null, staff_id: staff.staff_id, device_info: String(req.headers['user-agent'] || '').slice(0, 160), ip_address: clientIp });
  const nurseUnitId = staff.primary_unit_id || null;
  const nurseUnitName = nurseUnitId ? (storage.getUnitById(nurseUnitId)?.unit_name || nurseUnitId) : '';
  dispatchLoginSecurityAlert({
    storage, config, eventType: 'LOGIN_SUCCESS', sourceChannel: 'MOBILE NURSE (/nurse)',
    username: authRec?.username || staff.employee_code || staff.staff_id, displayName: staff.full_name,
    staffId: staff.staff_id, rbacRole: authRec?.rbac_role || staff.staff_type || 'RN',
    unitId: nurseUnitId, unitName: nurseUnitName, ipAddress: clientIp,
    userAgent: String(req.headers['user-agent'] || '').slice(0, 160)
  });
  sendJson(res, 200, {
    success: true, session,
    profile: {
      staff_id: staff.staff_id, employee_code: staff.employee_code, prefix: staff.prefix,
      first_name: staff.first_name, last_name: staff.last_name, full_name: staff.full_name,
      staff_type: staff.staff_type, clinical_ladder: staff.clinical_ladder,
      primary_unit_id: staff.primary_unit_id, skills: staff.skills || [], is_float_pool: Boolean(staff.is_float_pool)
    }
  }, { 'Set-Cookie': buildSessionCookie(session.token) });
  return true;
}

function computeNurseCrossWardSummary({ storage, staff, unit, days, monthStr, allMonthStaffRows, unitNameMap, myStats }) {
  const crossWardCells = {};
  const crossWardUnitIds = new Set();
  for (const row of allMonthStaffRows) {
    if (row.unit_id !== unit.unit_id && row.work_date >= days[0] && row.work_date <= days[days.length - 1]) {
      crossWardUnitIds.add(row.unit_id);
      crossWardCells[row.work_date] = {
        unit_id: row.unit_id, unit_name: unitNameMap[row.unit_id] || row.unit_id,
        shift_code: row.shift_code, duty_role: row.duty_role || '', assigned_zone: row.assigned_zone || '',
        is_overtime: Boolean(row.is_overtime), note: row.note || ''
      };
    }
  }

  const crossWardBreakdown = [];
  let crossWardD = 0; let crossWardN = 0; let crossWardOt = 0; let crossWardHolWork = 0; let crossWardHours = 0; let crossWardAllowance = 0;
  if (crossWardUnitIds.size > 0) {
    const cwShiftMap = storage.getShiftMap();
    const cwQuotaMap = storage.getMonthlyQuotasMap(monthStr);
    const cwHolMap = storage.getHolidaysMap({ startDate: days[0], endDate: days[days.length - 1], activeOnly: true });
    const cwMealMap = storage.getMealGroupsMap ? storage.getMealGroupsMap() : {};
    const cwCompPol = storage.getCompensationPolicy ? storage.getCompensationPolicy() : {};
    const cwFairPol = loadFairTierPolicy(storage);
    const cwHcPol = loadShiftHeadcountPolicy(storage);
    for (const cwUid of crossWardUnitIds) {
      const cwUnit = storage.getUnitById(cwUid);
      if (!cwUnit) continue;
      const cwEval = evaluateUnitMonthRoster({
        unit: cwUnit, staffList: [staff], rosterEntries: allMonthStaffRows.filter(r => r.unit_id === cwUid),
        shiftMap: cwShiftMap, monthStr, quotaMap: cwQuotaMap,
        dailyShiftQuotaMap: storage.getDailyShiftQuotasMap(cwUid, days[0], days[days.length - 1]),
        holidayMap: cwHolMap, mealGroupMap: cwMealMap, compensationPolicy: cwCompPol,
        fairTierPolicy: cwFairPol, shiftHeadcountPolicy: cwHcPol
      });
      const cwStat = cwEval.staffStats.find(s => s.staff_id === staff.staff_id);
      if (!cwStat) continue;
      crossWardD += Number(cwStat.count_d || 0);
      crossWardN += Number(cwStat.count_n || 0);
      crossWardOt += Number(cwStat.count_ot || 0);
      crossWardHolWork += Number(cwStat.count_holiday_work || 0);
      crossWardHours += Number(cwStat.total_hours || 0);
      crossWardAllowance += Number(cwStat.total_allowance || 0);
      crossWardBreakdown.push({
        unit_id: cwUid, unit_name: cwUnit.unit_name, count_d: Number(cwStat.count_d || 0), count_n: Number(cwStat.count_n || 0),
        count_ot: Number(cwStat.count_ot || 0), total_hours: Number(cwStat.total_hours || 0), total_allowance: Number(cwStat.total_allowance || 0)
      });
    }
  }
  const crossWardPolicy = loadCrossWardPolicy(storage);
  const restDayInfo = countMonthlyRestDaysAcrossUnits({ storage, staffId: staff.staff_id, monthStr });
  const myCrossWardSummary = {
    cross_ward_d: crossWardD, cross_ward_n: crossWardN, cross_ward_shifts: crossWardD + crossWardN,
    cross_ward_ot: crossWardOt, cross_ward_holiday_work: crossWardHolWork, cross_ward_hours: crossWardHours,
    cross_ward_allowance: crossWardAllowance,
    combined_count_d: Number(myStats.count_d || 0) + crossWardD,
    combined_count_n: Number(myStats.count_n || 0) + crossWardN,
    combined_total_hours: Number(myStats.total_hours || 0) + crossWardHours,
    combined_total_allowance: Number(myStats.total_allowance || 0) + crossWardAllowance,
    rest_days_remaining: restDayInfo.restDaysRemaining, min_monthly_rest_days: crossWardPolicy.min_monthly_rest_days,
    breakdown: crossWardBreakdown
  };
  return { crossWardCells, crossWardPolicy, myCrossWardSummary };
}

function computeNurseDayAvailabilityMap({ storage, staff, unit, full, days, myCells, crossWardCells, pendingByDate, allUnitSwaps, fifo, checkHorizon }) {
  const activeStaffMap = {};
  for (const s of full.staff) activeStaffMap[s.staff_id] = s;
  const dayAvailability = {};
  for (const iso of days) {
    const dayHeatmap = full.evaluation.dailyHeatmap[iso];
    const dailyQuota = dayHeatmap?.dailyQuotaMeta;
    const horizonDay = checkHorizon(iso);
    const cell = myCells[iso] || null;
    const cwCell = crossWardCells[iso] || null;
    const effectiveCell = cwCell || cell;
    const isCrossWardDay = Boolean(cwCell);
    const myPending = pendingByDate[iso] || null;

    const pendingShiftByStaffD = new Set();
    const pendingShiftByStaffN = new Set();
    for (const sw of allUnitSwaps) {
      if (sw.status !== SWAP_STATUS.PENDING) continue;
      const peer = activeStaffMap[sw.requester_staff_id];
      if (!peer || peer.staff_type !== staff.staff_type) continue;
      if (sw.request_type === REQUEST_TYPES.SHIFT_BOOKING && sw.requester_date === iso) {
        const shiftCodeVal = String(sw.requester_shift_code || '').toUpperCase();
        if (shiftCodeVal === 'D') pendingShiftByStaffD.add(peer.staff_id);
        if (shiftCodeVal === 'N') pendingShiftByStaffN.add(peer.staff_id);
      }
    }

    const isRn = staff.staff_type === 'RN';
    const baseD = isRn ? (dayHeatmap?.D?.regularRn || 0) : (dayHeatmap?.D?.regularPn || 0);
    const maxD = isRn ? (dailyQuota?.effectiveMaxRnD ?? unit.max_rn_day) : (dailyQuota?.effectiveMaxPnD ?? unit.max_pn_day);
    const minD = isRn ? (dailyQuota?.effectiveMinRnD ?? unit.min_rn_day) : (dailyQuota?.effectiveMinPnD ?? unit.min_pn_day);
    const baseN = isRn ? (dayHeatmap?.N?.regularRn || 0) : (dayHeatmap?.N?.regularPn || 0);
    const maxN = isRn ? (dailyQuota?.effectiveMaxRnN ?? unit.max_rn_night) : (dailyQuota?.effectiveMaxPnN ?? unit.max_pn_night);
    const minN = isRn ? (dailyQuota?.effectiveMinRnN ?? unit.min_rn_night) : (dailyQuota?.effectiveMinPnN ?? unit.min_pn_night);
    const dowInfo = getDayOfWeekOffCap(iso);
    const dayFifoSum = fifo.dailySummary[iso];
    const maxOff = isRn ? (dailyQuota?.rnRequestOffCap ?? dowInfo.rnRequestOffCap) : (dailyQuota?.pnRequestOffCap ?? dowInfo.pnRequestOffCap);
    const usedOff = isRn ? ((dayFifoSum?.rnOffApproved || 0) + (dayFifoSum?.rnOffPending || 0)) : ((dayFifoSum?.pnOffApproved || 0) + (dayFifoSum?.pnOffPending || 0));

    let extraPendingD = 0; for (const sid of pendingShiftByStaffD) if (full.evaluation.cellMap[sid]?.[iso]?.shift_code !== 'D') extraPendingD++;
    let extraPendingN = 0; for (const sid of pendingShiftByStaffN) if (full.evaluation.cellMap[sid]?.[iso]?.shift_code !== 'N') extraPendingN++;
    const usedD = baseD + extraPendingD;
    const usedN = baseN + extraPendingN;

    let canBookD = true; let blockReasonD = null; let blockCodeD = null; let waitlistD = false;
    let canBookN = true; let blockReasonN = null; let blockCodeN = null; let waitlistN = false;
    let canRequestOff = true; let blockReasonOff = null; let blockCodeOff = null; let waitlistOff = false;

    if (!horizonDay.valid) {
      canBookD = canBookN = canRequestOff = false;
      blockReasonD = blockReasonN = blockReasonOff = horizonDay.message;
      blockCodeD = blockCodeN = blockCodeOff = horizonDay.code;
    } else if (isCrossWardDay) {
      canBookD = canBookN = canRequestOff = false;
      blockReasonD = blockReasonN = blockReasonOff = `มีเวรข้ามวอร์ด (${cwCell.shift_code}) ที่แผนก ${cwCell.unit_name} ในวันนี้แล้ว`;
      blockCodeD = blockCodeN = blockCodeOff = 'CROSS_WARD_ALREADY_ASSIGNED';
    } else if (myPending) {
      canBookD = canBookN = canRequestOff = false;
      blockReasonD = blockReasonN = blockReasonOff = `มีคำขอรออนุมัติ (${myPending.shift_code}) ในวันนี้อยู่แล้ว (สามารถกดยกเลิกคำขอเดิมก่อนจองใหม่ได้)`;
      blockCodeD = blockCodeN = blockCodeOff = 'DUPLICATE_PENDING_BOOKING';
    } else {
      const dRule = checkSingleAssignmentRules({ storage, staff, workDate: iso, targetShiftCode: 'D', includePendingBookings: true });
      if (!dRule.valid) { canBookD = false; blockReasonD = dRule.message; blockCodeD = dRule.code; }
      else if (usedD >= maxD) waitlistD = true;

      const nRule = checkSingleAssignmentRules({ storage, staff, workDate: iso, targetShiftCode: 'N', includePendingBookings: true });
      if (!nRule.valid) { canBookN = false; blockReasonN = nRule.message; blockCodeN = nRule.code; }
      else if (usedN >= maxN) waitlistN = true;

      const offCheck = checkOffDaysRules({ storage, unit, staff, startDate: iso, endDate: iso, targetShiftCode: 'OFF', checkQuota: true, checkDailyShiftCoverage: false, includePendingBookings: true });
      if (!offCheck.valid) { canRequestOff = false; blockReasonOff = offCheck.message; blockCodeOff = offCheck.code; }
      else if (usedOff >= maxOff) waitlistOff = true;
    }

    dayAvailability[iso] = {
      iso, dayNameThai: dailyQuota?.dayNameThai || dowInfo.dayNameThai, holiday: full.holidayMap[iso] || null,
      myShift: effectiveCell?.shift_code || '', myRole: effectiveCell?.duty_role || '',
      myZone: effectiveCell?.assigned_zone || '', myIsOt: Boolean(effectiveCell?.is_overtime),
      myNote: effectiveCell?.note || '', isCrossWard: isCrossWardDay,
      myUnitId: isCrossWardDay ? cwCell.unit_id : unit.unit_id, myUnitName: isCrossWardDay ? cwCell.unit_name : unit.unit_name,
      pendingReq: myPending,
      quotaD: { current: usedD, min: minD, max: maxD, remaining: Math.max(0, maxD - usedD) },
      quotaN: { current: usedN, min: minN, max: maxN, remaining: Math.max(0, maxN - usedN) },
      quotaOff: { current: usedOff, max: maxOff, remaining: Math.max(0, maxOff - usedOff) },
      canBookD, waitlistD, blockReasonD, blockCodeD,
      canBookN, waitlistN, blockReasonN, blockCodeN,
      canRequestOff, waitlistOff, blockReasonOff, blockCodeOff
    };
  }
  return dayAvailability;
}

async function getNurseMyRoster(req, res, ctx) {
  const {
    query, sendJson, storage, config, getCurrentAuth, requireAuth,
    getHorizonPolicy, getBookingOpenHour, resolveUnitForStaff, buildFullRosterResponse,
    checkHorizon, SELF_SERVICE_ROLES
  } = ctx;
  if (!requireAuth()) return true;
  const currentAuth = getCurrentAuth();
  const staffId = String(query.staffId || '').trim();
  if (SELF_SERVICE_ROLES.has(currentAuth.rbac_role) && currentAuth.staff_id && currentAuth.staff_id !== staffId) {
    sendJson(res, 403, { success: false, code: 'FORBIDDEN_SELF_ONLY', message: 'สามารถดูตารางเวรส่วนตัวได้เฉพาะข้อมูลของตนเองเท่านั้น' });
    return true;
  }
  const monthStr = query.month || getCurrentThaiMonth();
  const staff = storage.getStaffById(staffId);
  if (!staff || staff.status !== 'ACTIVE') {
    sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรที่ระบุ' });
    return true;
  }
  const unit = resolveUnitForStaff(staff, String(query.unitId || '').trim());
  if (!unit) {
    sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนกของบุคลากร' });
    return true;
  }

  const full = buildFullRosterResponse(unit.unit_id, monthStr);
  const days = full.evaluation.days;
  const myCells = full.evaluation.cellMap[staff.staff_id] || {};
  const myStats = full.evaluation.staffStats.find(s => s.staff_id === staff.staff_id) || {
    staff_id: staff.staff_id, count_d: 0, count_n: 0, count_holiday_work: 0, holiday_work_dates: [],
    count_ot: 0, used_off_total: 0, off_quota: unit.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA,
    remaining_off_quota: unit.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA,
    total_hours: 0, standard_monthly_hours: full.evaluation.standardMonthlyHours || 0,
    personal_min_hours: full.evaluation.standardMonthlyHours || 0, leave_deduction_hours: 0,
    regular_allowance: 0, holiday_allowance: 0, ot_allowance: 0, total_allowance: 0
  };

  const staffNameMap = {};
  for (const s of storage.getStaff()) staffNameMap[s.staff_id] = s.full_name;
  const unitNameMap = {};
  for (const u of storage.getUnits({ includeInactive: true })) unitNameMap[u.unit_id] = u.unit_name;

  const allGlobalSwaps = storage.getSwaps(null);
  const allUnitSwaps = allGlobalSwaps.filter(sw => sw.unit_id === unit.unit_id);
  const fifo = computeFifoBookingQueue({ storage, unit, activeStaff: full.staff, dailyOverrideMap: full.dailyShiftQuotaMap, swaps: allUnitSwaps });

  const allMonthStaffRows = storage.getRosterRange({ startDate: days[0], endDate: days[days.length - 1] }).filter(r => r.staff_id === staff.staff_id);
  const { crossWardCells, crossWardPolicy, myCrossWardSummary } = computeNurseCrossWardSummary({
    storage, staff, unit, days, monthStr, allMonthStaffRows, unitNameMap, myStats
  });

  const autoApprovePolicy = loadAutoApprovePolicy(storage);
  const homeUnitIdForReq = getStaffHomeUnitIds(staff)[0] || unit.unit_id;
  const myRequests = allGlobalSwaps
    .filter(sw => ((sw.unit_id === unit.unit_id || sw.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) && (sw.requester_staff_id === staff.staff_id || sw.target_staff_id === staff.staff_id)))
    .map(sw => ({
      ...sw, unit_name: unitNameMap[sw.unit_id] || sw.unit_id, home_unit_id: homeUnitIdForReq,
      home_unit_name: unitNameMap[homeUnitIdForReq] || homeUnitIdForReq, is_requester: sw.requester_staff_id === staff.staff_id,
      requester_name: staffNameMap[sw.requester_staff_id] || sw.requester_staff_id,
      target_name: sw.target_staff_id ? (staffNameMap[sw.target_staff_id] || sw.target_staff_id) : '-',
      fifo_queue: sw.unit_id === unit.unit_id ? (fifo.bySwapId[sw.swap_id] || null) : null,
      is_auto_approved: isAutoApprovedSwapRecord(sw),
      can_self_cancel: canSelfCancelSwap({ storage, swap: sw, staffId: staff.staff_id, policy: autoApprovePolicy })
    }));

  const pendingByDate = {};
  for (const sw of myRequests) {
    if (sw.status !== SWAP_STATUS.PENDING || !sw.is_requester) continue;
    const dateList = sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST ? enumerateDateRange(sw.requester_date, sw.requester_end_date || sw.requester_date) : [sw.requester_date];
    for (const d of dateList) {
      pendingByDate[d] = { swap_id: sw.swap_id, request_type: sw.request_type, shift_code: sw.requester_shift_code, reason: sw.reason, unit_id: sw.unit_id, unit_name: sw.unit_name, is_cross_ward: sw.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT };
    }
  }

  const dayAvailability = computeNurseDayAvailabilityMap({
    storage, staff, unit, full, days, myCells, crossWardCells, pendingByDate, allUnitSwaps, fifo, checkHorizon
  });

  const sameRolePeers = full.staff
    .filter(s => s.staff_id !== staff.staff_id && s.staff_type === staff.staff_type)
    .map(s => ({ staff_id: s.staff_id, full_name: s.full_name, clinical_ladder: s.clinical_ladder, staff_type: s.staff_type }));

  sendJson(res, 200, {
    success: true, hospitalName: resolveHospitalName(storage, config), todayDate: getCurrentThaiDate(), month: monthStr,
    advanceBookingLimitEnabled: full.advanceBookingLimitEnabled, maxAdvanceMonths: full.maxAdvanceMonths,
    bookingOpenDay: full.bookingOpenDay, maxAllowedMonth: full.maxAllowedMonth, bookingOpenTime: full.bookingOpenTime,
    isWaitingFor0800OnDay1: full.isWaitingFor0800OnDay1, nextUnlockMonth: full.nextUnlockMonth,
    nextUnlockDate: full.nextUnlockDate, nextUnlockAtThai: full.nextUnlockAtThai,
    isBeyondAdvanceLimit: full.isBeyondAdvanceLimit, advanceLimitMessage: full.advanceLimitMessage,
    isPublished: full.isPublished,
    policy: getPublicPolicySummary(getHorizonPolicy ? getHorizonPolicy() : getBookingOpenHour(), loadShiftHeadcountPolicy(storage), crossWardPolicy),
    autoApprovePolicy, crossWardPolicy, fairTierPolicy: full.fairTierPolicy,
    standardMonthlyHours: full.evaluation.standardMonthlyHours || 0, standardWorkdays: full.evaluation.standardWorkdays || 0,
    profile: { staff_id: staff.staff_id, employee_code: staff.employee_code, full_name: staff.full_name, staff_type: staff.staff_type, clinical_ladder: staff.clinical_ladder, primary_unit_id: staff.primary_unit_id, skills: staff.skills || [], is_float_pool: Boolean(staff.is_float_pool) },
    unit: {
      unit_id: unit.unit_id, unit_code: unit.unit_code, unit_name: unit.unit_name, unit_type: unit.unit_type,
      min_rn_day: unit.min_rn_day, max_rn_day: unit.max_rn_day, min_rn_night: unit.min_rn_night, max_rn_night: unit.max_rn_night,
      min_pn_day: unit.min_pn_day, max_pn_day: unit.max_pn_day, min_pn_night: unit.min_pn_night, max_pn_night: unit.max_pn_night,
      max_consecutive_off_days: unit.max_consecutive_off_days
    },
    days, shifts: storage.getShifts(), holidayMap: full.holidayMap, myCells, crossWardCells, myStats, myCrossWardSummary,
    fairnessInfo: (() => {
      const cD = Number(myStats.count_d || 0);
      const cN = Number(myStats.count_n || 0);
      const diff = cD - cN;
      const idealMax = RULES.FAIRNESS_IDEAL_MAX_DN_DIFF || 3;
      const hardMax = RULES.FAIRNESS_HARD_MAX_DN_DIFF || 4;
      const abs = Math.abs(diff);
      return { count_d: cD, count_n: cN, dn_diff: diff, ideal_max_spread: idealMax, hard_max_spread: hardMax, status: abs <= idealMax ? 'BALANCED' : (abs <= hardMax ? 'ACCEPTABLE' : 'IMBALANCED') };
    })(),
    myRequests, sameRolePeers, dayAvailability
  });
  return true;
}

const NURSE_PORTAL_ROUTES = [
  { method: 'GET', path: '/api/nurse/directory', handler: getNurseDirectory },
  { method: 'POST', path: '/api/nurse/login', handler: loginNursePortal },
  { method: 'GET', path: '/api/nurse/me-roster', handler: getNurseMyRoster }
];

async function handleNursePortalRoutes(req, res, ctx) {
  return dispatchRouteTable(NURSE_PORTAL_ROUTES, req, res, ctx);
}

module.exports = { handleNursePortalRoutes };
