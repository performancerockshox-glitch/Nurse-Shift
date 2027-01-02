/**
 * REST API Dispatcher & Shared Roster Context Builder
 * สำหรับระบบบริหารจัดการตารางเวรทางการพยาบาล (RN & PN)
 *
 * แยก Domain Routes ออกเป็นโมดูลย่อยตาม Clean Architecture:
 *  - authRoutes.js         : ระบบยืนยันตัวตน เซสชัน และจัดการสิทธิ์ RBAC/ABAC
 *  - rosterRoutes.js       : /api/health, /api/bootstrap, /api/roster, /api/roster/cell, /api/roster/clear, /api/roster/on-duty
 *  - publishRoutes.js      : ตรวจสอบและประกาศตารางเวร (Smart Publish + Safe Pending Auto-Approval)
 *  - deficitFillRoutes.js  : เติมกะ & เกลี่ยเวร/OT ยุติธรรมตาม Tier + สมดุล D:N
 *  - swapRoutes.js         : คำขอจองเวร ขอหยุด แลกเวร และอนุมัติแบบรายรายการ/FIFO Batch
 *  - masterRoutes.js       : ตั้งค่าระบบ ทักษะ แผนก รหัสเวร วันหยุด และ Audit Logs
 *  - staffRoutes.js        : ทะเบียนบุคลากร และโควตาการหยุดรายเดือน/รายวัน
 *  - portalRoutes.js       : Mobile Nurse Portal & Mobile Admin Portal APIs
 *  - compensationRoutes.js : Master อัตราค่าตอบแทนและกลุ่มค่าอาหาร
 *  - attendanceRoutes.js   : Master เกณฑ์สแกนนิ้ว และระบบกระทบยอดเวลาเข้า-ออกงาน
 *  - workforceRoutes.js    : วางแผนอัตรากำลังเชิงกลยุทธ์ & What-If Simulator
 *  - reportRoutes.js       : รายงานค่าตอบแทน ส่งออก DOCX และ Payroll Snapshots
 *  - dashboardRoutes.js    : แดชบอร์ดผู้บริหารและภาพรวมปฏิบัติการ
 *  - enterpriseRoutes.js   : เชื่อมต่อระบบภายนอก (Check-in/Out Logs, SBAR Handover, Notification Outbox)
 */

const {
  RBAC_ROLES,
  ROLE_GROUPS,
  SWAP_STATUS,
  ROSTER_STATUS,
  REQUEST_TYPES,
  resolveHorizonSettings,
  loadShiftHeadcountPolicy,
  resolveStaffOriginMeta
} = require('../config/rosterPolicy');
const {
  OFF_CODES,
  computeFifoBookingQueue,
  getCurrentThaiMonth,
  addDaysIso,
  enumerateDateRange,
  getMonthDays,
  checkAdvanceBookingHorizon,
  evaluateUnitMonthRoster,
  resolveUnitMonthStaffBundle
} = require('../services/rosterValidator');
const { generateUnitMonthlyRoster } = require('../services/autoRosterGenerator');
const { loadFairTierPolicy } = require('../services/fairTierPolicyService');

const { createSwapReviewDecisionApplier } = require('./swapRoutes');
const { handleCoreRoutes } = require('./coreRoutes');
const {
  getClientIp,
  buildSessionCookie: buildSecureSessionCookie,
  sanitizeServerErrorMessage,
  createLoginRateLimiter
} = require('../utils/securityGuard');

function sanitizeStaff(staffRecord) {
  if (!staffRecord) return null;
  const { pin_hash, ...rest } = staffRecord;
  return {
    ...rest,
    has_custom_pin: Boolean(pin_hash)
  };
}

function sanitizeUserAuth(userAuth) {
  if (!userAuth) return null;
  const isLocked = Boolean(userAuth.locked_until && new Date(userAuth.locked_until).getTime() > Date.now());
  return {
    auth_id: userAuth.auth_id,
    staff_id: userAuth.staff_id || null,
    sap_id: userAuth.sap_id || '',
    username: userAuth.username,
    display_name: userAuth.display_name || userAuth.username,
    rbac_role: userAuth.rbac_role,
    abac_unit_scope: userAuth.abac_unit_scope || [],
    failed_attempts: Number(userAuth.failed_attempts || 0),
    locked_until: userAuth.locked_until || null,
    is_locked: isLocked,
    last_login_at: userAuth.last_login_at || null,
    avatar_data_url: String(userAuth.avatar_data_url || '').trim(),
    is_active: Boolean(userAuth.is_active)
  };
}

function parseCookies(req) {
  const header = String(req.headers?.cookie || '');
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch (e) {
      cookies[key] = val;
    }
  }
  return cookies;
}

const { SUPER_ADMIN_ROLES, ADMIN_ROLES, MANAGER_ROLES, SELF_SERVICE_ROLES } = ROLE_GROUPS;

function createApiHandler(storage, config = {}) {
  const seededUnitMonths = new Set();
  const loginRateLimiter = createLoginRateLimiter();

  function getHorizonPolicy() {
    return resolveHorizonSettings(storage);
  }

  function getBookingOpenHour() {
    return getHorizonPolicy().openHour;
  }

  function checkHorizon(targetDateOrMonth) {
    return checkAdvanceBookingHorizon(targetDateOrMonth, null, getHorizonPolicy());
  }

  function enrichStaffWithAuth(staffRecord) {
    const clean = sanitizeStaff(staffRecord);
    if (!clean) return null;
    const authRec = storage.getUserAuthByStaffId ? storage.getUserAuthByStaffId(clean.staff_id) : null;
    return {
      ...clean,
      sap_id: clean.sap_id || authRec?.sap_id || '',
      auth_id: authRec?.auth_id || null,
      username: authRec?.username || '',
      rbac_role: authRec?.rbac_role || clean.system_role || (clean.staff_type === 'PN' ? 'PN' : 'RN'),
      abac_unit_scope: Array.isArray(authRec?.abac_unit_scope) ? authRec.abac_unit_scope : [],
      auth_is_active: authRec ? Boolean(authRec.is_active) : (clean.status === 'ACTIVE'),
      has_password: Boolean(authRec?.password_hash),
      has_pin: Boolean(authRec?.pin_hash)
    };
  }

  // Legacy Demo Seed Guard — ทำงานเฉพาะเมื่อเปิดโหมด seedDemoData และเดือนนั้นยังว่างเปล่า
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

  function resolveUnitForStaff(staff, requestedUnitId = '') {
    const reqId = String(requestedUnitId || '').trim();
    const allowedUnitIds = [];
    if (Array.isArray(staff?.assigned_units)) {
      for (const uid of staff.assigned_units) {
        const clean = String(uid || '').trim();
        if (clean && !allowedUnitIds.includes(clean)) allowedUnitIds.push(clean);
      }
    }
    const primaryId = String(staff?.primary_unit_id || '').trim();
    if (primaryId && !allowedUnitIds.includes(primaryId)) allowedUnitIds.push(primaryId);

    const canUseRequested = Boolean(
      reqId && (
        staff?.is_float_pool ||
        allowedUnitIds.length === 0 ||
        allowedUnitIds.includes(reqId)
      )
    );
    if (canUseRequested) {
      const requestedUnit = storage.getUnitById(reqId);
      if (requestedUnit) return requestedUnit;
    }
    for (const uid of allowedUnitIds) {
      const assignedUnit = storage.getUnitById(uid);
      if (assignedUnit) return assignedUnit;
    }
    return (reqId ? storage.getUnitById(reqId) : null) || storage.getUnits()[0] || null;
  }

  function mapUnitStaffWithOrigin(list, unitId, assignedStaffMap, allUnitsMap) {
    return list.map(st => {
      const isCross = !assignedStaffMap.has(st.staff_id);
      const origin = resolveStaffOriginMeta(st, unitId, allUnitsMap);
      return {
        ...enrichStaffWithAuth(st),
        is_cross_ward_staff: isCross,
        home_unit_id: origin.home_unit_id,
        home_unit_code: origin.home_unit_code,
        home_unit_name: origin.home_unit_name || (isCross ? 'ไม่ระบุสังกัด' : '')
      };
    });
  }

  function buildPendingSimulationOverlay({
    unit, days, activeStaff, allPoolStaffRaw, allUnitsMap, dailyShiftQuotaMap, evaluation
  }) {
    const allUnitSwaps = storage.getSwaps(unit.unit_id);
    const fifoQueue = computeFifoBookingQueue({
      storage, unit, activeStaff, dailyOverrideMap: dailyShiftQuotaMap, swaps: allUnitSwaps
    });
    const activeStaffTypeById = {};
    for (const staffItem of activeStaff) activeStaffTypeById[staffItem.staff_id] = staffItem.staff_type;
    const monthStartIso = days[0];
    const monthEndIso = days[days.length - 1];
    const pendingOverlayMap = {};
    const pendingDailyDelta = {};
    for (const iso of days) {
      pendingDailyDelta[iso] = { D: { rn: 0, pn: 0 }, N: { rn: 0, pn: 0 }, OFF: { rn: 0, pn: 0 } };
    }

    const pendingUnitSwaps = allUnitSwaps
      .filter(sw => sw.status === SWAP_STATUS.PENDING)
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || String(a.swap_id || '').localeCompare(String(b.swap_id || '')));

    const allPoolById = {};
    for (const poolItem of allPoolStaffRaw) allPoolById[poolItem.staff_id] = poolItem;
    const extraCrossWardStaffMap = new Map();

    let simTotalRequests = 0;
    let simInQuotaRequests = 0;
    let simWaitlistRequests = 0;
    let simCrossWardRequests = 0;
    let simTotalCells = 0;

    for (const swapItem of pendingUnitSwaps) {
      const startD = swapItem.requester_date;
      const endD = swapItem.requester_end_date || swapItem.requester_date;
      if (!startD || endD < monthStartIso || startD > monthEndIso) continue;

      const isCrossWardReq = swapItem.request_type === REQUEST_TYPES.CROSS_WARD_SHIFT;
      const reqStaffObj = isCrossWardReq ? (allPoolById[swapItem.requester_staff_id] || null) : null;
      const staffType = activeStaffTypeById[swapItem.requester_staff_id] || (isCrossWardReq ? reqStaffObj?.staff_type : '');
      if (!staffType) continue;

      let targetCode;
      let queueStatus;
      const qInfo = fifoQueue.bySwapId[swapItem.swap_id] || null;
      let isWaitlist;
      let originMeta = null;

      if (isCrossWardReq) {
        targetCode = String(swapItem.requester_shift_code || 'D').toUpperCase();
        const hmShift = evaluation.dailyHeatmap?.[startD]?.[targetCode] || null;
        const curCnt = staffType === 'RN' ? Number(hmShift?.regularRn || 0) : Number(hmShift?.regularPn || 0);
        const maxCnt = staffType === 'RN' ? Number(hmShift?.maxRn || 0) : Number(hmShift?.maxPn || 0);
        isWaitlist = !(maxCnt <= 0 || curCnt < maxCnt);
        queueStatus = isWaitlist ? 'WAITLIST' : 'IN_QUOTA';
        originMeta = resolveStaffOriginMeta(reqStaffObj, unit.unit_id, allUnitsMap);
        simTotalRequests++;
        simCrossWardRequests++;
        if (!activeStaffTypeById[swapItem.requester_staff_id] && reqStaffObj && !extraCrossWardStaffMap.has(reqStaffObj.staff_id)) {
          extraCrossWardStaffMap.set(reqStaffObj.staff_id, {
            ...enrichStaffWithAuth(reqStaffObj),
            is_cross_ward_staff: true,
            is_pending_only_sim: true,
            home_unit_id: originMeta.home_unit_id,
            home_unit_code: originMeta.home_unit_code,
            home_unit_name: originMeta.home_unit_name || 'ไม่ระบุสังกัด'
          });
        }
      } else {
        isWaitlist = qInfo ? qInfo.queue_status === 'WAITLIST' : false;
        queueStatus = isWaitlist ? 'WAITLIST' : 'IN_QUOTA';
        targetCode = swapItem.request_type === REQUEST_TYPES.SHIFT_BOOKING
          ? String(swapItem.requester_shift_code || 'D').toUpperCase()
          : (swapItem.request_type === REQUEST_TYPES.PRE_OFF_REQUEST
            ? String(swapItem.requester_shift_code || 'OFF').toUpperCase()
            : REQUEST_TYPES.SWAP);
        simTotalRequests++;
        if (isWaitlist) simWaitlistRequests++;
        else simInQuotaRequests++;
      }

      const coveredDates = enumerateDateRange(
        startD < monthStartIso ? monthStartIso : startD,
        endD > monthEndIso ? monthEndIso : endD
      );
      const roleKey = staffType === 'RN' ? 'rn' : 'pn';

      for (const iso of coveredDates) {
        if (!pendingOverlayMap[swapItem.requester_staff_id]) pendingOverlayMap[swapItem.requester_staff_id] = {};
        if (!pendingOverlayMap[swapItem.requester_staff_id][iso]) {
          pendingOverlayMap[swapItem.requester_staff_id][iso] = {
            swap_id: swapItem.swap_id,
            request_type: swapItem.request_type,
            shift_code: targetCode,
            queue_status: queueStatus,
            queue_rank: qInfo?.queue_rank || null,
            queue_cap: qInfo?.queue_cap || null,
            queue_label: isCrossWardReq
              ? (isWaitlist ? 'รออนุมัติข้ามวอร์ด (โควตาเต็ม)' : 'รออนุมัติข้ามวอร์ด (โควตาว่าง)')
              : (qInfo?.queue_label || (swapItem.request_type === REQUEST_TYPES.SWAP ? 'รอแลกเวร' : 'อยู่ในโควตา')),
            reason: swapItem.reason || '',
            created_at: swapItem.created_at || '',
            ...(isCrossWardReq && originMeta ? {
              home_unit_id: originMeta.home_unit_id,
              home_unit_code: originMeta.home_unit_code,
              home_unit_name: originMeta.home_unit_name || 'ไม่ระบุสังกัด'
            } : {})
          };
          simTotalCells++;

          if (!isWaitlist && (swapItem.request_type === REQUEST_TYPES.SHIFT_BOOKING || isCrossWardReq || swapItem.request_type === REQUEST_TYPES.PRE_OFF_REQUEST)) {
            const existingCell = evaluation.cellMap?.[swapItem.requester_staff_id]?.[iso] || null;
            const prevCode = existingCell?.shift_code || '';
            const prevIsOff = prevCode && OFF_CODES.has(prevCode);
            if ((swapItem.request_type === REQUEST_TYPES.SHIFT_BOOKING || isCrossWardReq) && (targetCode === 'D' || targetCode === 'N')) {
              if (prevCode !== targetCode) {
                pendingDailyDelta[iso][targetCode][roleKey] += 1;
                if (prevCode === 'D' || prevCode === 'N') pendingDailyDelta[iso][prevCode][roleKey] -= 1;
                else if (prevIsOff) pendingDailyDelta[iso].OFF[roleKey] -= 1;
              }
            } else if (swapItem.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) {
              if (!prevIsOff) {
                pendingDailyDelta[iso].OFF[roleKey] += 1;
                if (prevCode === 'D' || prevCode === 'N') pendingDailyDelta[iso][prevCode][roleKey] -= 1;
              }
            }
          }
        }
      }
    }

    return {
      totalPendingRequests: simTotalRequests,
      inQuotaRequests: simInQuotaRequests,
      waitlistRequests: simWaitlistRequests,
      crossWardPendingRequests: simCrossWardRequests,
      totalPendingCells: simTotalCells,
      overlayMap: pendingOverlayMap,
      dailyDelta: pendingDailyDelta,
      extraCrossWardStaff: Array.from(extraCrossWardStaffMap.values())
    };
  }

  function buildFullRosterResponse(unitId, monthStr) {
    const unit = storage.getUnitById(unitId) || storage.getUnits()[0];
    if (!unit) throw new Error('ไม่พบข้อมูลแผนก/หอผู้ป่วย');
    ensureInitialDemoRoster(unit, monthStr);

    const { days, lookbackStartIso } = getMonthDays(monthStr);
    const allUnitsMap = {};
    const allUnitsWithInactive = storage.getUnits ? storage.getUnits({ includeInactive: true }) : [];
    for (const unitItem of allUnitsWithInactive) allUnitsMap[unitItem.unit_id] = unitItem;

    const monthRosterAllUnits = storage.getRosterRange({ startDate: lookbackStartIso, endDate: days[days.length - 1] });
    const rosterEntries = monthRosterAllUnits.filter(r => r.unit_id === unit.unit_id);
    const {
      effectiveActiveStaff: activeStaff,
      allUnitStaff: staffList,
      assignedStaffMap
    } = resolveUnitMonthStaffBundle({
      storage,
      unitId: unit.unit_id,
      days,
      rosterEntries,
      includeInactiveAssigned: true
    });

    const activeStaffIdSet = new Set(activeStaff.map(s => s.staff_id));
    const crossUnitCellsMap = {};
    for (const entry of monthRosterAllUnits) {
      if (entry.unit_id !== unit.unit_id && activeStaffIdSet.has(entry.staff_id) && entry.work_date >= days[0] && entry.work_date <= days[days.length - 1]) {
        if (!crossUnitCellsMap[entry.staff_id]) crossUnitCellsMap[entry.staff_id] = {};
        crossUnitCellsMap[entry.staff_id][entry.work_date] = {
          unit_id: entry.unit_id,
          unit_name: allUnitsMap[entry.unit_id]?.unit_name || entry.unit_id,
          shift_code: entry.shift_code,
          is_overtime: Boolean(entry.is_overtime)
        };
      }
    }
    const allPoolStaffRaw = storage.getStaff({ activeOnly: true });
    const allPoolStaff = allPoolStaffRaw.map(enrichStaffWithAuth);
    const inactivePoolStaff = storage.getStaff({ status: 'INACTIVE' }).map(enrichStaffWithAuth);
    const shiftMap = storage.getShiftMap();
    const quotaMap = storage.getMonthlyQuotasMap(monthStr);
    const dailyShiftQuotaMap = storage.getDailyShiftQuotasMap(unit.unit_id, days[0], days[days.length - 1]);
    const holidayMap = storage.getHolidaysMap({ startDate: days[0], endDate: days[days.length - 1], activeOnly: true });
    const mealGroupMap = storage.getMealGroupsMap ? storage.getMealGroupsMap() : {};
    const compensationPolicy = storage.getCompensationPolicy ? storage.getCompensationPolicy() : {};
    const fairTierPolicy = loadFairTierPolicy(storage);
    const shiftHeadcountPolicy = loadShiftHeadcountPolicy(storage);
    const horizon = checkHorizon(monthStr);

    const evalCommon = { unit, shiftMap, monthStr, quotaMap, dailyShiftQuotaMap, holidayMap, mealGroupMap, compensationPolicy, fairTierPolicy, shiftHeadcountPolicy };
    const evaluation = evaluateUnitMonthRoster({ ...evalCommon, staffList: activeStaff, rosterEntries });
    const allPoolStats = evaluateUnitMonthRoster({ ...evalCommon, staffList: allPoolStaffRaw, rosterEntries: monthRosterAllUnits }).staffStats;

    const monthEntries = rosterEntries.filter(r => r.work_date >= days[0] && r.work_date <= days[days.length - 1]);
    const lookbackDays = enumerateDateRange(addDaysIso(days[0], -6), addDaysIso(days[0], -1));
    const lookbackStart6 = lookbackDays[0];
    const lookbackEnd6 = lookbackDays[lookbackDays.length - 1];
    const lookbackCellMap = {};
    for (const entry of rosterEntries) {
      if (entry.work_date >= lookbackStart6 && entry.work_date <= lookbackEnd6) {
        if (!lookbackCellMap[entry.staff_id]) lookbackCellMap[entry.staff_id] = {};
        lookbackCellMap[entry.staff_id][entry.work_date] = entry;
      }
    }
    const lookbackHolidayMap = storage.getHolidaysMap({ startDate: lookbackStart6, endDate: lookbackEnd6, activeOnly: true });
    const isPublished = monthEntries.length > 0 && monthEntries.every(r => r.roster_status === ROSTER_STATUS.PUBLISHED);
    const pendingSimulation = buildPendingSimulationOverlay({
      unit, days, activeStaff, allPoolStaffRaw, allUnitsMap, dailyShiftQuotaMap, evaluation
    });

    return {
      unit,
      month: monthStr,
      advanceBookingLimitEnabled: horizon.advanceBookingLimitEnabled,
      maxAdvanceMonths: horizon.maxAdvanceMonths,
      bookingOpenDay: horizon.bookingOpenDay,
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
      allShifts: storage.getShifts({ includeInactive: true }),
      staff: mapUnitStaffWithOrigin(activeStaff, unit.unit_id, assignedStaffMap, allUnitsMap),
      allUnitStaff: mapUnitStaffWithOrigin(staffList, unit.unit_id, assignedStaffMap, allUnitsMap),
      allPoolStaff,
      inactivePoolStaff,
      allPoolStats,
      crossUnitCellsMap,
      quotaMap,
      dailyShiftQuotaMap,
      holidayMap,
      holidays: Object.values(holidayMap),
      lookbackDays,
      lookbackCellMap,
      lookbackHolidayMap,
      pendingSimulation,
      compensationPolicy,
      fairTierPolicy,
      shiftHeadcountPolicy,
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
        if (sess.staff_id !== 'ADMIN_MASTER' && staff && String(staff.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
          return null;
        }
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
            primary_unit_id: '',
            avatar_data_url: ''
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
          primary_unit_id: staff?.primary_unit_id || authRec?.abac_unit_scope?.[0] || '',
          avatar_data_url: String(authRec?.avatar_data_url || '').trim()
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

      function verifyActionConfirmPassword(inputPwd, unitId = null) {
        const trimmed = String(inputPwd ?? '').trim();
        if (!trimmed) return false;
        const unitHeads = unitId
          ? storage.getStaff({ unitId, activeOnly: true }).filter(s => s.clinical_ladder === 'HEAD' || s.system_role === 'HEAD_NURSE')
          : [];
        const allHeads = unitHeads.length > 0
          ? unitHeads
          : storage.getStaff({ activeOnly: true }).filter(s => s.clinical_ladder === 'HEAD' || s.system_role === 'HEAD_NURSE');
        const curAuthRec = currentAuth?.auth_id ? storage.getUserAuthById(currentAuth.auth_id) : null;
        const isOwnSecretValid = curAuthRec ? storage.verifyAuthSecret(curAuthRec, trimmed) : false;
        return Boolean(
          isOwnSecretValid ||
          storage.verifyMasterAdminPin(trimmed) ||
          allHeads.some(h => storage.verifyStaffPin(h, trimmed))
        );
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
        if (unitIdToCheck && currentAuth.rbac_role === RBAC_ROLES.HEAD_NURSE) {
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

      function getHeadNurseAllowedUnits() {
        if (!currentAuth || currentAuth.rbac_role !== RBAC_ROLES.HEAD_NURSE) return null;
        const scope = Array.isArray(currentAuth.abac_unit_scope) ? currentAuth.abac_unit_scope.filter(Boolean) : [];
        return scope.length > 0 ? new Set(scope) : null;
      }

      function resolveScopedDefaultUnitId(requestedUnitId = '') {
        const cleanReq = String(requestedUnitId || '').trim();
        if (cleanReq) return cleanReq;
        const allowedSet = getHeadNurseAllowedUnits();
        if (allowedSet && allowedSet.size > 0) {
          return Array.from(allowedSet)[0];
        }
        return storage.getUnits()[0]?.unit_id || '';
      }

      function isStaffInAllowedUnits(staffRec, allowedUnitsSet) {
        if (!allowedUnitsSet || allowedUnitsSet.size === 0) return true;
        if (!staffRec) return false;
        if (staffRec.primary_unit_id && allowedUnitsSet.has(staffRec.primary_unit_id)) return true;
        if (Array.isArray(staffRec.assigned_units) && staffRec.assigned_units.some(uid => allowedUnitsSet.has(uid))) {
          return true;
        }
        return false;
      }

      function buildSessionCookie(token, maxAgeSeconds = 12 * 3600) {
        return buildSecureSessionCookie(token, { req, maxAgeSeconds });
      }

      function getAdminAccountCount() {
        return storage.listUsersAuth({ includeInactive: false })
          .filter(u => MANAGER_ROLES.has(u.rbac_role))
          .length;
      }

      const applySwapReviewDecision = createSwapReviewDecisionApplier({
        storage,
        getCurrentAuth: () => currentAuth,
        logAudit
      });

      const sharedRouteCtx = {
        pathname,
        query,
        readJsonBody,
        sendJson,
        storage,
        config,
        requireAuth,
        getHeadNurseAllowedUnits,
        resolveScopedDefaultUnitId,
        isStaffInAllowedUnits,
        loginRateLimiter,
        getClientIp: () => getClientIp(req),
        logAudit,
        verifyActionConfirmPassword,
        getCurrentAuth: () => currentAuth,
        getAdminAccountCount,
        extractSessionToken,
        sanitizeStaff,
        sanitizeUserAuth,
        enrichStaffWithAuth,
        buildSessionCookie,
        getHorizonPolicy,
        getBookingOpenHour,
        checkHorizon,
        getCurrentThaiMonth,
        resolveUnitForStaff,
        ensureInitialDemoRoster,
        seededUnitMonths,
        buildFullRosterResponse,
        applySwapReviewDecision,
        SUPER_ADMIN_ROLES,
        ADMIN_ROLES,
        MANAGER_ROLES,
        SELF_SERVICE_ROLES
      };

      if (await handleCoreRoutes(req, res, sharedRouteCtx)) return;

      return sendJson(res, 404, { success: false, message: `ไม่พบ API Endpoint: ${req.method} ${pathname}` });
    } catch (err) {
      if (err && (err.statusCode === 400 || err.statusCode === 413 || err.statusCode === 415)) {
        return sendJson(res, err.statusCode, {
          success: false,
          code: err.code || (err.statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : (err.statusCode === 415 ? 'UNSUPPORTED_MEDIA_TYPE' : 'BAD_REQUEST')),
          message: err.message || 'คำขอไม่ถูกต้อง'
        });
      }
      console.error('[NurseRoster API Error]', err);
      return sendJson(res, 500, {
        success: false,
        message: sanitizeServerErrorMessage(err, 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์')
      });
    }
  };
}

module.exports = {
  createApiHandler
};
