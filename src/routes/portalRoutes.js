/**
 * Mobile Nurse & Admin Portal Routes Module (Clean Architecture)
 * รองรับ:
 *  - GET  /api/nurse/directory
 *  - POST /api/nurse/login
 *  - GET  /api/nurse/me-roster
 *  - GET  /api/admin/directory
 *  - POST /api/admin/login
 *  - GET  /api/admin/dashboard
 */

const {
  RULES,
  SYSTEM_DEFAULTS,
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
  checkShiftTotalQuotaRule,
  checkOffDaysRules,
  checkOffPolicyCapOnApprove,
  validateSwapRequest,
  evaluateUnitMonthRoster
} = require('../services/rosterValidator');
const {
  loadAutoApprovePolicy,
  isAutoApprovedSwapRecord,
  canSelfCancelSwap
} = require('../services/autoApprovePolicyService');
const {
  getStaffHomeUnitIds,
  countMonthlyRestDaysAcrossUnits,
  checkCrossWardEligibility
} = require('../services/crossWardShiftService');
const { dispatchLoginSecurityAlert } = require('../services/loginEmailAlertService');
const { loadFairTierPolicy } = require('../services/fairTierPolicyService');

async function handlePortalRoutes(req, res, ctx) {
  const {
    pathname,
    query,
    readJsonBody,
    sendJson,
    storage,
    config,
    getCurrentAuth,
    requireAuth,
    getHeadNurseAllowedUnits,
    isStaffInAllowedUnits,
    getAdminAccountCount,
    loginRateLimiter,
    getClientIp,
    getHorizonPolicy,
    getBookingOpenHour,
    buildSessionCookie,
    resolveUnitForStaff,
    buildFullRosterResponse,
    checkHorizon,
    SELF_SERVICE_ROLES,
    MANAGER_ROLES
  } = ctx;

  // 2B. GET /api/nurse/directory — รายชื่อแผนกและบุคลากรแบบย่อสำหรับหน้าเข้าสู่ระบบพยาบาล (/nurse)
  // PDPA & Security Hardening:
  //  - โหมด Production (seedDemoData=false) ไม่ส่ง pin_demo_hint และไม่เปิดเผยรายชื่อบุคลากรให้ผู้ที่ยังไม่ได้เข้าสู่ระบบ
  //  - บัญชีพยาบาลทั่วไปเห็นเฉพาะข้อมูลตนเอง และหัวหน้าแผนกเห็นเฉพาะขอบเขตแผนกของตน (ABAC)
  if (req.method === 'GET' && pathname === '/api/nurse/directory') {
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
        activeStaff = currentAuth.staff_id
          ? activeStaff.filter(s => s.staff_id === currentAuth.staff_id)
          : [];
      } else if (allowedUnits) {
        activeStaff = activeStaff.filter(s => isStaffInAllowedUnits(s, allowedUnits));
      }
    }

    const staffList = activeStaff.map(s => {
      const item = {
        staff_id: s.staff_id,
        employee_code: s.employee_code,
        full_name: s.full_name,
        staff_type: s.staff_type,
        clinical_ladder: s.clinical_ladder,
        primary_unit_id: s.primary_unit_id || '',
        assigned_units: s.assigned_units || []
      };
      if (isDemoMode) {
        const digits = String(s.phone || '').replace(/\D/g, '');
        item.pin_demo_hint = digits.length >= 4 ? digits.slice(-4) : '0000';
      }
      return item;
    });
    sendJson(res, 200, {
      ...basePayload,
      units: visibleUnits,
      staff: staffList
    });
    return true;
  }

  // 2C. POST /api/nurse/login — ยืนยันตัวตนพยาบาลด้วยรหัสพนักงาน/staff_id + PIN (พร้อม Brute-Force Lockout & Rate Limit)
  if (req.method === 'POST' && pathname === '/api/nurse/login') {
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
      sendJson(res, preBlock.statusCode, {
        success: false,
        code: preBlock.code,
        message: preBlock.message
      }, preBlock.retryAfterSec ? { 'Retry-After': String(preBlock.retryAfterSec) } : {});
      return true;
    }

    const activeStaff = storage.getStaff({ activeOnly: true });
    const staff = activeStaff.find(
      s => String(s.staff_id).toUpperCase() === queryKey || String(s.employee_code).toUpperCase() === queryKey
    );
    if (!staff) {
      const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, accBucketKey) : { blocked: false };
      if (failStatus.blocked) {
        sendJson(res, failStatus.statusCode, {
          success: false,
          code: failStatus.code,
          message: failStatus.message
        }, failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
        return true;
      }
      sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรในระบบ' });
      return true;
    }

    const authRec = storage.getUserAuthByStaffId(staff.staff_id);
    if (authRec && !authRec.is_active) {
      sendJson(res, 403, {
        success: false,
        code: 'ACCOUNT_INACTIVE',
        message: 'บัญชีผู้ใช้งานถูกปิดการใช้งาน (Inactive) กรุณาติดต่อผู้ดูแลระบบ'
      });
      return true;
    }
    if (authRec?.locked_until && new Date(authRec.locked_until).getTime() > Date.now()) {
      sendJson(res, 423, {
        success: false,
        code: 'ACCOUNT_LOCKED',
        message: 'บัญชีถูกล็อกชั่วคราวเนื่องจากใส่รหัส PIN ผิดเกินกำหนด กรุณาติดต่อผู้ดูแลระบบหรือรอ 15 นาที'
      });
      return true;
    }

    const pinOk = storage.verifyStaffPin(staff, inputPin)
      || (authRec && storage.verifyAuthSecret(authRec, String(body.pin || '').trim()));
    if (!pinOk) {
      const updatedFail = authRec ? storage.recordFailedLogin(authRec.auth_id, 5, 15) : null;
      const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, `nurse:${staff.staff_id}`) : { blocked: false };
      if (updatedFail?.locked_until && new Date(updatedFail.locked_until).getTime() > Date.now()) {
        const lockUnitId = staff.primary_unit_id || null;
        const lockUnitName = lockUnitId ? (storage.getUnitById(lockUnitId)?.unit_name || lockUnitId) : '';
        dispatchLoginSecurityAlert({
          storage,
          config,
          eventType: 'LOGIN_LOCKOUT',
          sourceChannel: 'MOBILE NURSE (/nurse)',
          username: authRec?.username || staff.employee_code || staff.staff_id,
          displayName: staff.full_name,
          staffId: staff.staff_id,
          rbacRole: authRec?.rbac_role || staff.staff_type || 'RN',
          unitId: lockUnitId,
          unitName: lockUnitName,
          ipAddress: clientIp,
          userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
          note: 'ใส่รหัส PIN ผิดครบ 5 ครั้ง บัญชีถูกล็อกชั่วคราว 15 นาที'
        });
        sendJson(res, 423, {
          success: false,
          code: 'ACCOUNT_LOCKED',
          message: 'ใส่รหัส PIN ผิดครบ 5 ครั้ง บัญชีถูกล็อกชั่วคราว 15 นาที'
        });
        return true;
      }
      if (failStatus.blocked) {
        sendJson(res, failStatus.statusCode, {
          success: false,
          code: failStatus.code,
          message: failStatus.message
        }, failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
        return true;
      }
      sendJson(res, 401, {
        success: false,
        code: 'INVALID_PIN',
        message: 'รหัส PIN ยืนยันตัวตนไม่ถูกต้อง'
      });
      return true;
    }

    if (loginRateLimiter) {
      loginRateLimiter.clearAccount(accBucketKey, `nurse:${staff.staff_id}`, authRec?.auth_id, authRec?.username);
    }

    const session = storage.createSession({
      auth_id: authRec?.auth_id || null,
      staff_id: staff.staff_id,
      device_info: String(req.headers['user-agent'] || '').slice(0, 160),
      ip_address: clientIp
    });
    const nurseUnitId = staff.primary_unit_id || null;
    const nurseUnitName = nurseUnitId ? (storage.getUnitById(nurseUnitId)?.unit_name || nurseUnitId) : '';
    dispatchLoginSecurityAlert({
      storage,
      config,
      eventType: 'LOGIN_SUCCESS',
      sourceChannel: 'MOBILE NURSE (/nurse)',
      username: authRec?.username || staff.employee_code || staff.staff_id,
      displayName: staff.full_name,
      staffId: staff.staff_id,
      rbacRole: authRec?.rbac_role || staff.staff_type || 'RN',
      unitId: nurseUnitId,
      unitName: nurseUnitName,
      ipAddress: clientIp,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 160)
    });
    sendJson(res, 200, {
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
    return true;
  }

  // 2D. GET /api/nurse/me-roster — ข้อมูลปฏิทินส่วนตัว โควตาว่างรายวัน และ Pre-Check กฎเหล็กเฉพาะพยาบาลคนนั้น (PDPA-Safe)
  if (req.method === 'GET' && pathname === '/api/nurse/me-roster') {
    if (!requireAuth()) return true;
    const currentAuth = getCurrentAuth();
    const staffId = String(query.staffId || '').trim();
    if (SELF_SERVICE_ROLES.has(currentAuth.rbac_role) && currentAuth.staff_id && currentAuth.staff_id !== staffId) {
      sendJson(res, 403, {
        success: false,
        code: 'FORBIDDEN_SELF_ONLY',
        message: 'สามารถดูตารางเวรส่วนตัวได้เฉพาะข้อมูลของตนเองเท่านั้น'
      });
      return true;
    }
    const monthStr = query.month || getCurrentThaiMonth();
    const staff = storage.getStaffById(staffId);
    if (!staff || staff.status !== 'ACTIVE') {
      sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากรที่ระบุ' });
      return true;
    }
    const requestedUnitId = String(query.unitId || '').trim();
    const unit = resolveUnitForStaff(staff, requestedUnitId);
    if (!unit) {
      sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลหอผู้ป่วย/แผนกของบุคลากร' });
      return true;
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
      off_quota: unit.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA,
      remaining_off_quota: unit.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA,
      total_hours: 0,
      standard_monthly_hours: full.evaluation.standardMonthlyHours || 0,
      personal_min_hours: full.evaluation.standardMonthlyHours || 0,
      leave_deduction_hours: 0,
      regular_allowance: 0,
      holiday_allowance: 0,
      ot_allowance: 0,
      total_allowance: 0
    };

    const staffNameMap = {};
    for (const s of storage.getStaff()) staffNameMap[s.staff_id] = s.full_name;
    const unitNameMap = {};
    for (const u of storage.getUnits({ includeInactive: true })) unitNameMap[u.unit_id] = u.unit_name;

    const allGlobalSwaps = storage.getSwaps(null);
    const allUnitSwaps = allGlobalSwaps.filter(sw => sw.unit_id === unit.unit_id);
    const fifo = computeFifoBookingQueue({
      storage,
      unit,
      activeStaff: full.staff,
      dailyOverrideMap: full.dailyOverrideMap,
      swaps: allUnitSwaps
    });

    // ดึงเวรที่ไปช่วยข้ามวอร์ดในเดือนนี้เพื่อแสดงบนปฏิทินและรวมยอดชั่วโมง/ค่าตอบแทนจริงตาม Cost Center
    const allMonthStaffRows = storage.getRosterRange({
      startDate: days[0],
      endDate: days[days.length - 1]
    }).filter(r => r.staff_id === staff.staff_id);
    const crossWardCells = {};
    const crossWardUnitIds = new Set();
    for (const row of allMonthStaffRows) {
      if (row.unit_id !== unit.unit_id && row.work_date >= days[0] && row.work_date <= days[days.length - 1]) {
        crossWardUnitIds.add(row.unit_id);
        crossWardCells[row.work_date] = {
          unit_id: row.unit_id,
          unit_name: unitNameMap[row.unit_id] || row.unit_id,
          shift_code: row.shift_code,
          duty_role: row.duty_role || '',
          assigned_zone: row.assigned_zone || '',
          is_overtime: Boolean(row.is_overtime),
          note: row.note || ''
        };
      }
    }

    const crossWardBreakdown = [];
    let crossWardD = 0;
    let crossWardN = 0;
    let crossWardOt = 0;
    let crossWardHolWork = 0;
    let crossWardHours = 0;
    let crossWardAllowance = 0;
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
        const cwEntries = allMonthStaffRows.filter(r => r.unit_id === cwUid);
        const cwEval = evaluateUnitMonthRoster({
          unit: cwUnit,
          staffList: [staff],
          rosterEntries: cwEntries,
          shiftMap: cwShiftMap,
          monthStr,
          quotaMap: cwQuotaMap,
          dailyShiftQuotaMap: storage.getDailyShiftQuotasMap(cwUid, days[0], days[days.length - 1]),
          holidayMap: cwHolMap,
          mealGroupMap: cwMealMap,
          compensationPolicy: cwCompPol,
          fairTierPolicy: cwFairPol,
          shiftHeadcountPolicy: cwHcPol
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
          unit_id: cwUid,
          unit_name: cwUnit.unit_name,
          count_d: Number(cwStat.count_d || 0),
          count_n: Number(cwStat.count_n || 0),
          count_ot: Number(cwStat.count_ot || 0),
          total_hours: Number(cwStat.total_hours || 0),
          total_allowance: Number(cwStat.total_allowance || 0)
        });
      }
    }
    const crossWardPolicy = loadCrossWardPolicy(storage);
    const restDayInfo = countMonthlyRestDaysAcrossUnits({ storage, staffId: staff.staff_id, monthStr });
    const myCrossWardSummary = {
      cross_ward_d: crossWardD,
      cross_ward_n: crossWardN,
      cross_ward_shifts: crossWardD + crossWardN,
      cross_ward_ot: crossWardOt,
      cross_ward_holiday_work: crossWardHolWork,
      cross_ward_hours: crossWardHours,
      cross_ward_allowance: crossWardAllowance,
      combined_count_d: Number(myStats.count_d || 0) + crossWardD,
      combined_count_n: Number(myStats.count_n || 0) + crossWardN,
      combined_total_hours: Number(myStats.total_hours || 0) + crossWardHours,
      combined_total_allowance: Number(myStats.total_allowance || 0) + crossWardAllowance,
      rest_days_remaining: restDayInfo.restDaysRemaining,
      min_monthly_rest_days: crossWardPolicy.min_monthly_rest_days,
      breakdown: crossWardBreakdown
    };

    const autoApprovePolicy = loadAutoApprovePolicy(storage);
    const homeUnitIdForReq = getStaffHomeUnitIds(staff)[0] || unit.unit_id;
    const myRequests = allGlobalSwaps
      .filter(sw => (
        (sw.unit_id === unit.unit_id || sw.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) &&
        (sw.requester_staff_id === staff.staff_id || sw.target_staff_id === staff.staff_id)
      ))
      .map(sw => ({
        ...sw,
        unit_name: unitNameMap[sw.unit_id] || sw.unit_id,
        home_unit_id: homeUnitIdForReq,
        home_unit_name: unitNameMap[homeUnitIdForReq] || homeUnitIdForReq,
        is_requester: sw.requester_staff_id === staff.staff_id,
        requester_name: staffNameMap[sw.requester_staff_id] || sw.requester_staff_id,
        target_name: sw.target_staff_id ? (staffNameMap[sw.target_staff_id] || sw.target_staff_id) : '-',
        fifo_queue: sw.unit_id === unit.unit_id ? (fifo.bySwapId[sw.swap_id] || null) : null,
        is_auto_approved: isAutoApprovedSwapRecord(sw),
        can_self_cancel: canSelfCancelSwap({ storage, swap: sw, staffId: staff.staff_id, policy: autoApprovePolicy })
      }));

    // สร้างแผนที่คำขอ PENDING รายวันของพยาบาลคนนี้เพื่อแสดงป้าย ⏳ บนปฏิทิน
    const pendingByDate = {};
    for (const sw of myRequests) {
      if (sw.status !== 'PENDING' || !sw.is_requester) continue;
      const ds = sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST
        ? enumerateDateRange(sw.requester_date, sw.requester_end_date || sw.requester_date)
        : [sw.requester_date];
      for (const d of ds) {
        pendingByDate[d] = {
          swap_id: sw.swap_id,
          request_type: sw.request_type,
          shift_code: sw.requester_shift_code,
          reason: sw.reason,
          unit_id: sw.unit_id,
          unit_name: sw.unit_name,
          is_cross_ward: sw.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT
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
      const horizonDay = checkHorizon(iso);
      const cell = myCells[iso] || null;
      const cwCell = crossWardCells[iso] || null;
      const effectiveCell = cwCell || cell;
      const isCrossWardDay = Boolean(cwCell);
      const myPending = pendingByDate[iso] || null;

      // นับโควตาคงเหลือเฉพาะสาย RN หรือ PN ของพยาบาลคนนี้ (รวมคำขอ PENDING ของเพื่อนในแผนก)
      const pendingShiftByStaffD = new Set();
      const pendingShiftByStaffN = new Set();
      const pendingOffByStaff = new Set();
      for (const sw of allUnitSwaps) {
        if (sw.status !== 'PENDING') continue;
        const peer = activeStaffMap[sw.requester_staff_id];
        if (!peer || peer.staff_type !== staff.staff_type) continue;
        if (sw.request_type === REQUEST_TYPES.SHIFT_BOOKING && sw.requester_date === iso) {
          const sc = String(sw.requester_shift_code || '').toUpperCase();
          if (sc === 'D') pendingShiftByStaffD.add(peer.staff_id);
          if (sc === 'N') pendingShiftByStaffN.add(peer.staff_id);
        } else if (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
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
      const dowInfo = getDayOfWeekOffCap(iso);
      const dayFifoSum = fifo.dailySummary[iso];
      const maxOff = isRn ? (dq?.rnRequestOffCap ?? dowInfo.rnRequestOffCap) : (dq?.pnRequestOffCap ?? dowInfo.pnRequestOffCap);
      const usedOff = isRn
        ? ((dayFifoSum?.rnOffApproved || 0) + (dayFifoSum?.rnOffPending || 0))
        : ((dayFifoSum?.pnOffApproved || 0) + (dayFifoSum?.pnOffPending || 0));

      // นับรวมคนที่มี PENDING แต่ยังไม่ได้อยู่ในกะนั้นบนตารางจริง
      let extraPendingD = 0;
      for (const sid of pendingShiftByStaffD) {
        if (full.evaluation.cellMap[sid]?.[iso]?.shift_code !== 'D') extraPendingD++;
      }
      let extraPendingN = 0;
      for (const sid of pendingShiftByStaffN) {
        if (full.evaluation.cellMap[sid]?.[iso]?.shift_code !== 'N') extraPendingN++;
      }

      const usedD = baseD + extraPendingD;
      const usedN = baseN + extraPendingN;

      let canBookD = true;
      let blockReasonD = null;
      let blockCodeD = null;
      let waitlistD = false;
      let canBookN = true;
      let blockReasonN = null;
      let blockCodeN = null;
      let waitlistN = false;
      let canRequestOff = true;
      let blockReasonOff = null;
      let blockCodeOff = null;
      let waitlistOff = false;

      if (!horizonDay.valid) {
        canBookD = false;
        canBookN = false;
        canRequestOff = false;
        blockReasonD = blockReasonN = blockReasonOff = horizonDay.message;
        blockCodeD = blockCodeN = blockCodeOff = horizonDay.code;
      } else if (isCrossWardDay) {
        canBookD = false;
        canBookN = false;
        canRequestOff = false;
        const cwMsg = `มีเวรข้ามวอร์ด (${cwCell.shift_code}) ที่แผนก ${cwCell.unit_name} ในวันนี้แล้ว`;
        blockReasonD = blockReasonN = blockReasonOff = cwMsg;
        blockCodeD = blockCodeN = blockCodeOff = 'CROSS_WARD_ALREADY_ASSIGNED';
      } else if (myPending) {
        canBookD = false;
        canBookN = false;
        canRequestOff = false;
        const dupMsg = `มีคำขอรออนุมัติ (${myPending.shift_code}) ในวันนี้อยู่แล้ว (สามารถกดยกเลิกคำขอเดิมก่อนจองใหม่ได้)`;
        blockReasonD = blockReasonN = blockReasonOff = dupMsg;
        blockCodeD = blockCodeN = blockCodeOff = 'DUPLICATE_PENDING_BOOKING';
      } else {
        // จังหวะที่ 1: บล็อกเฉพาะกฎความปลอดภัยส่วนบุคคล (Hard Block) ส่วนโควตาระดับแผนกเปิดให้ส่งเข้าคิว FIFO (Waitlist) ได้
        const dRule = checkSingleAssignmentRules({ storage, staff, workDate: iso, targetShiftCode: 'D', includePendingBookings: true });
        if (!dRule.valid) {
          canBookD = false;
          blockReasonD = dRule.message;
          blockCodeD = dRule.code;
        } else if (usedD >= maxD) {
          waitlistD = true;
        }

        const nRule = checkSingleAssignmentRules({ storage, staff, workDate: iso, targetShiftCode: 'N', includePendingBookings: true });
        if (!nRule.valid) {
          canBookN = false;
          blockReasonN = nRule.message;
          blockCodeN = nRule.code;
        } else if (usedN >= maxN) {
          waitlistN = true;
        }

        const offCheck = checkOffDaysRules({
          storage,
          unit,
          staff,
          startDate: iso,
          endDate: iso,
          targetShiftCode: 'OFF',
          checkQuota: true,
          checkDailyShiftCoverage: false,
          includePendingBookings: true
        });
        if (!offCheck.valid) {
          canRequestOff = false;
          blockReasonOff = offCheck.message;
          blockCodeOff = offCheck.code;
        } else if (usedOff >= maxOff) {
          waitlistOff = true;
        }
      }

      dayAvailability[iso] = {
        iso,
        dayNameThai: dq?.dayNameThai || dowInfo.dayNameThai,
        holiday: full.holidayMap[iso] || null,
        myShift: effectiveCell?.shift_code || '',
        myRole: effectiveCell?.duty_role || '',
        myZone: effectiveCell?.assigned_zone || '',
        myIsOt: Boolean(effectiveCell?.is_overtime),
        myNote: effectiveCell?.note || '',
        isCrossWard: isCrossWardDay,
        myUnitId: isCrossWardDay ? cwCell.unit_id : unit.unit_id,
        myUnitName: isCrossWardDay ? cwCell.unit_name : unit.unit_name,
        pendingReq: myPending,
        quotaD: { current: usedD, min: minD, max: maxD, remaining: Math.max(0, maxD - usedD) },
        quotaN: { current: usedN, min: minN, max: maxN, remaining: Math.max(0, maxN - usedN) },
        quotaOff: { current: usedOff, max: maxOff, remaining: Math.max(0, maxOff - usedOff) },
        canBookD,
        waitlistD,
        blockReasonD,
        blockCodeD,
        canBookN,
        waitlistN,
        blockReasonN,
        blockCodeN,
        canRequestOff,
        waitlistOff,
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

    sendJson(res, 200, {
      success: true,
      hospitalName: resolveHospitalName(storage, config),
      todayDate: getCurrentThaiDate(),
      month: monthStr,
      advanceBookingLimitEnabled: full.advanceBookingLimitEnabled,
      maxAdvanceMonths: full.maxAdvanceMonths,
      bookingOpenDay: full.bookingOpenDay,
      maxAllowedMonth: full.maxAllowedMonth,
      bookingOpenTime: full.bookingOpenTime,
      isWaitingFor0800OnDay1: full.isWaitingFor0800OnDay1,
      nextUnlockMonth: full.nextUnlockMonth,
      nextUnlockDate: full.nextUnlockDate,
      nextUnlockAtThai: full.nextUnlockAtThai,
      isBeyondAdvanceLimit: full.isBeyondAdvanceLimit,
      advanceLimitMessage: full.advanceLimitMessage,
      isPublished: full.isPublished,
      policy: getPublicPolicySummary(getHorizonPolicy ? getHorizonPolicy() : getBookingOpenHour(), loadShiftHeadcountPolicy(storage), crossWardPolicy),
      autoApprovePolicy,
      crossWardPolicy,
      fairTierPolicy: full.fairTierPolicy,
      standardMonthlyHours: full.evaluation.standardMonthlyHours || 0,
      standardWorkdays: full.evaluation.standardWorkdays || 0,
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
      shifts: storage.getShifts(),
      holidayMap: full.holidayMap,
      myCells,
      crossWardCells,
      myStats,
      myCrossWardSummary,
      fairnessInfo: (() => {
        const cD = Number(myStats.count_d || 0);
        const cN = Number(myStats.count_n || 0);
        const diff = cD - cN;
        const idealMax = RULES.FAIRNESS_IDEAL_MAX_DN_DIFF || 3;
        const hardMax = RULES.FAIRNESS_HARD_MAX_DN_DIFF || 4;
        const abs = Math.abs(diff);
        return {
          count_d: cD,
          count_n: cN,
          dn_diff: diff,
          ideal_max_spread: idealMax,
          hard_max_spread: hardMax,
          status: abs <= idealMax ? 'BALANCED' : (abs <= hardMax ? 'ACCEPTABLE' : 'IMBALANCED')
        };
      })(),
      myRequests,
      sameRolePeers,
      dayAvailability
    });
    return true;
  }

  // 2E. GET /api/admin/directory — รายชื่อหัวหน้าหอผู้ป่วยและหอผู้ป่วยสำหรับหน้าอนุมัติบนมือถือ (/admin)
  // PDPA & Security Hardening: โหมด Production ไม่ส่ง pin_demo_hint / masterPinDemoHint และไม่เปิดเผยรายชื่อให้ผู้ที่ไม่มีสิทธิ์ผู้จัดการ
  if (req.method === 'GET' && pathname === '/api/admin/directory') {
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
    const allActive = storage.getStaff({ activeOnly: true });
    const headNurses = allActive
      .filter(s => s.clinical_ladder === 'HEAD' && (!allowedUnits || isStaffInAllowedUnits(s, allowedUnits)))
      .map(s => {
        const item = {
          staff_id: s.staff_id,
          employee_code: s.employee_code,
          full_name: s.full_name,
          staff_type: s.staff_type,
          clinical_ladder: s.clinical_ladder,
          primary_unit_id: s.primary_unit_id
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
      if (sw.status === 'PENDING' && Object.prototype.hasOwnProperty.call(pendingByUnit, sw.unit_id)) {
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

  // 2F. POST /api/admin/login — ยืนยันตัวตนหัวหน้าหอผู้ป่วย / ผู้ดูแลระบบ (พร้อม Brute-Force Lockout & ป้องกัน Default PIN 1234 บน Production)
  if (req.method === 'POST' && pathname === '/api/admin/login') {
    const body = await readJsonBody(req);
    const reviewerId = String(body.staff_id || 'ADMIN_MASTER').trim().toUpperCase();
    const inputPin = String(body.pin || '').trim();
    const clientIp = getClientIp ? getClientIp() : String(req.socket?.remoteAddress || '');
    const accBucketKey = `admin:${reviewerId}`;

    const preBlock = loginRateLimiter ? loginRateLimiter.checkBlocked(clientIp, accBucketKey) : { blocked: false };
    if (preBlock.blocked) {
      sendJson(res, preBlock.statusCode, {
        success: false,
        code: preBlock.code,
        message: preBlock.message
      }, preBlock.retryAfterSec ? { 'Retry-After': String(preBlock.retryAfterSec) } : {});
      return true;
    }

    const allActive = storage.getStaff({ activeOnly: true });
    const headList = allActive.filter(s => s.clinical_ladder === 'HEAD' || s.system_role === 'HEAD_NURSE' || s.system_role === 'ADMIN');

    if (reviewerId === 'ADMIN_MASTER') {
      const isProductionMode = !Boolean(config.seedDemoData);
      const hasCustomEnvPin = Boolean(String(process.env.CLEAR_ROSTER_PASSWORD || '').trim());
      const hasAdmins = getAdminAccountCount ? getAdminAccountCount() > 0 : false;
      if (isProductionMode && hasAdmins && !hasCustomEnvPin && inputPin === SYSTEM_DEFAULTS.CLEAR_ROSTER_DEFAULT_PIN) {
        sendJson(res, 403, {
          success: false,
          code: 'DEFAULT_PIN_BLOCKED',
          message: 'ไม่อนุญาตให้เข้าสู่ระบบด้วยรหัสผ่านกลางเริ่มต้นในโหมดใช้งานจริง กรุณาเข้าสู่ระบบด้วยบัญชีผู้ดูแลระบบ หรือเปลี่ยนรหัสผ่านกลางในหน้าตั้งค่าก่อน'
        });
        return true;
      }

      const validMaster = Boolean(inputPin) && (
        storage.verifyMasterAdminPin(inputPin) ||
        headList.some(h => storage.verifyStaffPin(h, inputPin))
      );
      if (!validMaster) {
        const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, accBucketKey) : { blocked: false };
        if (failStatus.blocked) {
          sendJson(res, failStatus.statusCode, {
            success: false,
            code: failStatus.code,
            message: failStatus.message
          }, failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
          return true;
        }
        sendJson(res, 401, {
          success: false,
          code: 'INVALID_ADMIN_PIN',
          message: 'รหัส PIN สำหรับผู้ดูแล/หัวหน้าพยาบาลไม่ถูกต้อง'
        });
        return true;
      }
      if (loginRateLimiter) loginRateLimiter.clearAccount(accBucketKey);
      const session = storage.createSession({
        auth_id: null,
        staff_id: 'ADMIN_MASTER',
        device_info: String(req.headers['user-agent'] || '').slice(0, 160),
        ip_address: clientIp
      });
      const masterUnitId = body.unit_id || storage.getUnits()[0]?.unit_id || null;
      const masterUnitName = masterUnitId ? (storage.getUnitById(masterUnitId)?.unit_name || masterUnitId) : '';
      dispatchLoginSecurityAlert({
        storage,
        config,
        eventType: 'LOGIN_SUCCESS',
        sourceChannel: 'MOBILE ADMIN (/admin)',
        username: 'ADMIN_MASTER',
        displayName: 'หัวหน้าพยาบาล (PIN กลาง)',
        staffId: 'ADMIN_MASTER',
        rbacRole: 'ADMIN',
        unitId: masterUnitId,
        unitName: masterUnitName,
        ipAddress: clientIp,
        userAgent: String(req.headers['user-agent'] || '').slice(0, 160)
      });
      sendJson(res, 200, {
        success: true,
        session,
        profile: {
          staff_id: 'ADMIN_MASTER',
          full_name: 'หัวหน้าพยาบาล (Head Nurse)',
          role_label: 'ผู้ดูแลระบบ / หัวหน้าพยาบาล',
          primary_unit_id: body.unit_id || storage.getUnits()[0]?.unit_id || ''
        }
      }, { 'Set-Cookie': buildSessionCookie(session.token) });
      return true;
    }

    const headStaff = headList.find(s => String(s.staff_id).toUpperCase() === reviewerId);
    if (!headStaff) {
      const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, accBucketKey) : { blocked: false };
      if (failStatus.blocked) {
        sendJson(res, failStatus.statusCode, {
          success: false,
          code: failStatus.code,
          message: failStatus.message
        }, failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
        return true;
      }
      sendJson(res, 404, { success: false, message: 'ไม่พบรายชื่อหัวหน้าพยาบาลที่เลือก' });
      return true;
    }

    const headAuth = storage.getUserAuthByStaffId(headStaff.staff_id);
    if (headAuth && !headAuth.is_active) {
      sendJson(res, 403, {
        success: false,
        code: 'ACCOUNT_INACTIVE',
        message: 'บัญชีผู้ใช้งานถูกปิดการใช้งาน (Inactive) กรุณาติดต่อผู้ดูแลระบบ'
      });
      return true;
    }
    if (headAuth?.locked_until && new Date(headAuth.locked_until).getTime() > Date.now()) {
      sendJson(res, 423, {
        success: false,
        code: 'ACCOUNT_LOCKED',
        message: 'บัญชีถูกล็อกชั่วคราวเนื่องจากใส่รหัส PIN ผิดเกินกำหนด กรุณาติดต่อผู้ดูแลระบบหรือรอ 15 นาที'
      });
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
      const updatedFail = headAuth ? storage.recordFailedLogin(headAuth.auth_id, 5, 15) : null;
      const failStatus = loginRateLimiter ? loginRateLimiter.recordFailure(clientIp, accBucketKey) : { blocked: false };
      if (updatedFail?.locked_until && new Date(updatedFail.locked_until).getTime() > Date.now()) {
        const lockHeadUnitId = headStaff.primary_unit_id || null;
        const lockHeadUnitName = lockHeadUnitId ? (storage.getUnitById(lockHeadUnitId)?.unit_name || lockHeadUnitId) : '';
        dispatchLoginSecurityAlert({
          storage,
          config,
          eventType: 'LOGIN_LOCKOUT',
          sourceChannel: 'MOBILE ADMIN (/admin)',
          username: headAuth?.username || headStaff.employee_code || headStaff.staff_id,
          displayName: headStaff.full_name,
          staffId: headStaff.staff_id,
          rbacRole: headAuth?.rbac_role || 'HEAD_NURSE',
          unitId: lockHeadUnitId,
          unitName: lockHeadUnitName,
          ipAddress: clientIp,
          userAgent: String(req.headers['user-agent'] || '').slice(0, 160),
          note: 'ใส่รหัส PIN ผิดครบ 5 ครั้ง บัญชีถูกล็อกชั่วคราว 15 นาที'
        });
        sendJson(res, 423, {
          success: false,
          code: 'ACCOUNT_LOCKED',
          message: 'ใส่รหัส PIN ผิดครบ 5 ครั้ง บัญชีถูกล็อกชั่วคราว 15 นาที'
        });
        return true;
      }
      if (failStatus.blocked) {
        sendJson(res, failStatus.statusCode, {
          success: false,
          code: failStatus.code,
          message: failStatus.message
        }, failStatus.retryAfterSec ? { 'Retry-After': String(failStatus.retryAfterSec) } : {});
        return true;
      }
      sendJson(res, 401, {
        success: false,
        code: 'INVALID_ADMIN_PIN',
        message: 'รหัส PIN (PIN ส่วนตัวหัวหน้าแผนก หรือ PIN กลาง) ไม่ถูกต้อง'
      });
      return true;
    }

    if (loginRateLimiter) {
      loginRateLimiter.clearAccount(accBucketKey, headAuth?.auth_id, headAuth?.username, headStaff.staff_id);
    }
    const headSession = storage.createSession({
      auth_id: headAuth?.auth_id || null,
      staff_id: headStaff.staff_id,
      device_info: String(req.headers['user-agent'] || '').slice(0, 160),
      ip_address: clientIp
    });
    const headUnitId = headStaff.primary_unit_id || null;
    const headUnitName = headUnitId ? (storage.getUnitById(headUnitId)?.unit_name || headUnitId) : '';
    dispatchLoginSecurityAlert({
      storage,
      config,
      eventType: 'LOGIN_SUCCESS',
      sourceChannel: 'MOBILE ADMIN (/admin)',
      username: headAuth?.username || headStaff.employee_code || headStaff.staff_id,
      displayName: headStaff.full_name,
      staffId: headStaff.staff_id,
      rbacRole: headAuth?.rbac_role || 'HEAD_NURSE',
      unitId: headUnitId,
      unitName: headUnitName,
      ipAddress: clientIp,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 160)
    });
    sendJson(res, 200, {
      success: true,
      session: headSession,
      profile: {
        staff_id: headStaff.staff_id,
        full_name: `${headStaff.full_name} (หัวหน้าแผนก)`,
        role_label: `${headStaff.clinical_ladder} • ${headStaff.staff_type}`,
        primary_unit_id: headStaff.primary_unit_id
      }
    }, { 'Set-Cookie': buildSessionCookie(headSession.token) });
    return true;
  }

  // 2G. GET /api/admin/dashboard — คิวอนุมัติคำขอบนมือถือ + Pre-check ความปลอดภัยและโควตารายวัน + สถานะตารางเวรเดือน
  if (req.method === 'GET' && pathname === '/api/admin/dashboard') {
    if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return true;
    const units = storage.getUnits();
    const monthStr = query.month || getCurrentThaiMonth();
    if (units.length === 0) {
      sendJson(res, 200, {
        success: true,
        emptyState: true,
        unit: null,
        units: [],
        month: monthStr,
        horizon: checkHorizon(monthStr),
        counts: { pending: 0, approved: 0, rejected: 0, cancelled: 0, total: 0 },
        evaluationSummary: { criticalCount: 0, warningCount: 0, isSafeToPublish: true },
        swaps: [],
        dailyOverview: []
      });
      return true;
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

    const unitMapAll = {};
    for (const u of units) unitMapAll[u.unit_id] = u;
    const crossWardPolAdmin = loadCrossWardPolicy(storage);

    const unitSwaps = allSwapsGlobal.filter(sw => sw.unit_id === unit.unit_id);
    const adminFifo = computeFifoBookingQueue({
      storage,
      unit,
      activeStaff: full.staff,
      dailyOverrideMap: full.dailyOverrideMap,
      swaps: unitSwaps
    });
    const enrichedSwaps = unitSwaps.map(sw => {
      const reqStaff = staffMap[sw.requester_staff_id];
      const tgtStaff = sw.target_staff_id ? staffMap[sw.target_staff_id] : null;
      const fifoInfo = adminFifo.bySwapId[sw.swap_id] || null;
      let canApprove = sw.status === 'PENDING';
      let blockCode = null;
      let blockReason = null;
      let quotaSnapshot = '';

      if (sw.status === 'PENDING' && reqStaff) {
        const dStr = sw.requester_date;
        const dq = full.dailyShiftQuotas?.[dStr] || null;
        const hm = full.evaluation?.dailyHeatmap?.[dStr] || null;
        const isRn = reqStaff.staff_type === 'RN';

        if (sw.request_type === REQUEST_TYPES.SHIFT_BOOKING) {
          const sc = String(sw.requester_shift_code || '').toUpperCase();
          const curCnt = sc === 'D'
            ? (isRn ? (hm?.D?.regularRn || 0) : (hm?.D?.regularPn || 0))
            : (isRn ? (hm?.N?.regularRn || 0) : (hm?.N?.regularPn || 0));
          const maxCnt = sc === 'D'
            ? (isRn ? (dq?.effectiveMaxRnD ?? unit.max_rn_day) : (dq?.effectiveMaxPnD ?? unit.max_pn_day))
            : (isRn ? (dq?.effectiveMaxRnN ?? unit.max_rn_night) : (dq?.effectiveMaxPnN ?? unit.max_pn_night));
          quotaSnapshot = fifoInfo
            ? `เวร ${sc} (${reqStaff.staff_type}): ${curCnt}/${maxCnt} คน • ${fifoInfo.queue_label}`
            : `เวร ${sc} (${reqStaff.staff_type}): ${curCnt}/${maxCnt} คน`;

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
        } else if (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
          const dowCap = getDayOfWeekOffCap(dStr);
          const maxOff = isRn ? (dq?.rnRequestOffCap ?? dowCap.rnRequestOffCap) : (dq?.pnRequestOffCap ?? dowCap.pnRequestOffCap);
          quotaSnapshot = fifoInfo
            ? `ขอหยุด ${reqStaff.staff_type} วัน${dowCap.dayNameThai}: ${fifoInfo.queue_label}`
            : `ขอหยุด ${reqStaff.staff_type} วัน${dowCap.dayNameThai} (โควตา ${maxOff} คน)`;

          const offChk = checkOffDaysRules({
            storage,
            unit,
            staff: reqStaff,
            startDate: dStr,
            endDate: sw.requester_end_date || dStr,
            targetShiftCode: sw.requester_shift_code || 'OFF',
            checkQuota: true,
            checkDailyShiftCoverage: false
          });
          const capChk = offChk.valid
            ? checkOffPolicyCapOnApprove({
              storage,
              unit,
              staff: reqStaff,
              startDate: dStr,
              endDate: sw.requester_end_date || dStr,
              excludeSwapId: sw.swap_id
            })
            : offChk;
          if (!capChk.valid) {
            canApprove = false;
            blockCode = capChk.code;
            blockReason = capChk.message;
          }
        } else if (sw.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT) {
          const cwChk = checkCrossWardEligibility({
            storage,
            staff: reqStaff,
            targetUnit: unit,
            workDate: dStr,
            shiftCode: sw.requester_shift_code,
            policy: crossWardPolAdmin,
            excludeSwapId: sw.swap_id
          });
          const homeUid = getStaffHomeUnitIds(reqStaff)[0] || '';
          const homeName = homeUid ? (unitMapAll[homeUid]?.unit_name || homeUid) : 'ไม่ระบุสังกัด';
          quotaSnapshot = `ข้ามวอร์ดจาก ${homeName} • เวร ${sw.requester_shift_code} (ปกติ ไม่นับ OT)`;
          if (!cwChk.valid) {
            canApprove = false;
            blockCode = cwChk.code;
            blockReason = cwChk.message;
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

      const homeUnitId = reqStaff ? (getStaffHomeUnitIds(reqStaff)[0] || '') : '';
      return {
        ...sw,
        unit_name: unit.unit_name,
        home_unit_id: homeUnitId,
        home_unit_name: homeUnitId ? (unitMapAll[homeUnitId]?.unit_name || homeUnitId) : '-',
        requester_name: reqStaff?.full_name || sw.requester_staff_id,
        requester_type: reqStaff?.staff_type || '',
        requester_ladder: reqStaff?.clinical_ladder || '',
        target_name: tgtStaff ? tgtStaff.full_name : '-',
        target_type: tgtStaff ? tgtStaff.staff_type : '',
        can_approve: canApprove,
        block_code: blockCode,
        block_reason: blockReason,
        quota_snapshot: quotaSnapshot,
        fifo_queue: fifoInfo
      };
    });

    const counts = {
      pending: enrichedSwaps.filter(s => s.status === 'PENDING').length,
      approved: enrichedSwaps.filter(s => s.status === 'APPROVED').length,
      rejected: enrichedSwaps.filter(s => s.status === 'REJECTED').length,
      cancelled: enrichedSwaps.filter(s => s.status === 'CANCELLED').length,
      total: enrichedSwaps.length
    };

    const crossWardStaffIdSet = new Set(
      (full.staff || []).filter(s => s.is_cross_ward_staff).map(s => s.staff_id)
    );
    const crossWardByDay = {};
    for (const entry of (full.rosterEntries || [])) {
      if (!crossWardStaffIdSet.has(entry.staff_id)) continue;
      const sc = String(entry.shift_code || '').toUpperCase();
      if (sc !== 'D' && sc !== 'N') continue;
      if (!crossWardByDay[entry.work_date]) {
        crossWardByDay[entry.work_date] = { d: new Set(), n: new Set(), all: new Set() };
      }
      if (sc === 'D') crossWardByDay[entry.work_date].d.add(entry.staff_id);
      if (sc === 'N') crossWardByDay[entry.work_date].n.add(entry.staff_id);
      crossWardByDay[entry.work_date].all.add(entry.staff_id);
    }

    const overviewDays = full.evaluation?.days || full.days || [];
    const dailyOverview = overviewDays.map(iso => {
      const hm = full.evaluation?.dailyHeatmap?.[iso] || {};
      const dq = full.dailyShiftQuotaMap?.[iso] || full.dailyShiftQuotas?.[iso] || {};
      const cwDay = crossWardByDay[iso] || null;
      const dOk = hm.D?.status === 'OK';
      const nOk = hm.N?.status === 'OK';
      return {
        work_date: iso,
        holiday: full.holidayMap?.[iso] || null,
        rn_d: hm.D?.regularRn || 0,
        rn_d_min: hm.D?.minRn ?? dq.effectiveMinRnD ?? unit.min_rn_day,
        rn_d_max: hm.D?.maxRn ?? dq.effectiveMaxRnD ?? unit.max_rn_day,
        pn_d: hm.D?.regularPn || 0,
        pn_d_max: hm.D?.maxPn ?? dq.effectiveMaxPnD ?? unit.max_pn_day,
        rn_n: hm.N?.regularRn || 0,
        rn_n_max: hm.N?.maxRn ?? dq.effectiveMaxRnN ?? unit.max_rn_night,
        pn_n: hm.N?.regularPn || 0,
        pn_n_max: hm.N?.maxPn ?? dq.effectiveMaxPnN ?? unit.max_pn_night,
        off_rn: hm.OFF?.rn || 0,
        off_pn: hm.OFF?.pn || 0,
        cross_ward_d: cwDay ? cwDay.d.size : 0,
        cross_ward_n: cwDay ? cwDay.n.size : 0,
        cross_ward_total: cwDay ? cwDay.all.size : 0,
        incharge_d: Boolean(hm.D?.hasInCharge),
        incharge_n: Boolean(hm.N?.hasInCharge),
        status: (dOk && nOk) ? 'OK' : ((hm.D?.status === 'CRIT' || hm.N?.status === 'CRIT') ? 'CRIT' : 'WARN')
      };
    });

    sendJson(res, 200, {
      success: true,
      policy: getPublicPolicySummary(getHorizonPolicy ? getHorizonPolicy() : getBookingOpenHour(), loadShiftHeadcountPolicy(storage), crossWardPolAdmin),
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
    return true;
  }

  return false;
}

module.exports = {
  handlePortalRoutes
};
