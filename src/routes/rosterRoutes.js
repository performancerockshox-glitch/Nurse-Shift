/**
 * Roster Core Routes — Bootstrap, Health, Monthly Roster Matrix, Single Cell Upsert, Clear & Live On-Duty
 * แยกออกจาก apiRoutes.js ตามสถาปัตยกรรม Modular Domain Routes (100% Backward Compatible)
 */

const {
  DUTY_ROLE_LABELS,
  loadShiftHeadcountPolicy,
  loadCrossWardPolicy,
  resolveHospitalName,
  getPublicPolicySummary,
  resolveStaffOriginMeta
} = require('../config/rosterPolicy');
const {
  OFF_CODES,
  getCurrentThaiDate,
  checkShiftTotalQuotaRule,
  checkOffDaysRules,
  checkSingleAssignmentRules,
  getOnDutyStaffAt
} = require('../services/rosterValidator');
const { loadAutoApprovePolicy } = require('../services/autoApprovePolicyService');
const { loadFairTierPolicy } = require('../services/fairTierPolicyService');

async function handleRosterRoutes(req, res, ctx) {
  const {
    pathname,
    query,
    readJsonBody,
    sendJson,
    storage,
    config,
    requireAuth,
    getHeadNurseAllowedUnits,
    logAudit,
    verifyActionConfirmPassword,
    getHorizonPolicy,
    checkHorizon,
    getCurrentThaiMonth,
    enrichStaffWithAuth,
    ensureInitialDemoRoster,
    seededUnitMonths,
    buildFullRosterResponse,
    MANAGER_ROLES
  } = ctx;

  // 1A. GET /api/health/live (Liveness Probe)
  if (req.method === 'GET' && pathname === '/api/health/live') {
    sendJson(res, 200, {
      success: true,
      status: 'alive',
      uptimeSeconds: Math.round(process.uptime()),
      storageDriver: storage.driverName
    });
    return true;
  }

  // 1B. GET /api/health/ready (Readiness Probe — ตรวจความพร้อมของ PostgreSQL / SQLite / L1 Cache)
  if (req.method === 'GET' && pathname === '/api/health/ready') {
    const dbStatus = storage.checkHealth
      ? await storage.checkHealth()
      : { healthy: true, driver: storage.driverName, latencyMs: 0 };
    sendJson(res, dbStatus.healthy ? 200 : 503, {
      success: Boolean(dbStatus.healthy),
      status: dbStatus.healthy ? 'ready' : 'degraded',
      storageDriver: storage.driverName,
      database: dbStatus
    });
    return true;
  }

  // 1. GET /api/health
  if (req.method === 'GET' && pathname === '/api/health') {
    const live = getOnDutyStaffAt({ storage });
    const horizon = checkHorizon(getCurrentThaiMonth());
    sendJson(res, 200, {
      success: true,
      status: 'ok',
      hospitalName: resolveHospitalName(storage, config),
      storageDriver: storage.driverName,
      thaiDate: getCurrentThaiDate(),
      advanceBookingLimitEnabled: horizon.advanceBookingLimitEnabled,
      maxAdvanceMonths: horizon.maxAdvanceMonths,
      bookingOpenDay: horizon.bookingOpenDay,
      maxAllowedMonth: horizon.maxAllowedMonth,
      bookingOpenTime: horizon.bookingOpenTime,
      isWaitingFor0800OnDay1: horizon.isWaitingFor0800OnDay1,
      nextUnlockMonth: horizon.nextUnlockMonth,
      nextUnlockDate: horizon.nextUnlockDate,
      nextUnlockAtThai: horizon.nextUnlockAtThai,
      activeShiftNow: live.activeShiftHint,
      totalOnDutyNow: live.onDuty.length
    });
    return true;
  }

  // 2. GET /api/bootstrap
  if (req.method === 'GET' && pathname === '/api/bootstrap') {
    if (!requireAuth()) return true;
    const currentMonth = getCurrentThaiMonth();
    const horizon = checkHorizon(currentMonth);
    const unitStaffCounts = {};
    for (const u of storage.getUnits({ includeInactive: true })) unitStaffCounts[u.unit_id] = 0;
    const activePool = storage.getStaff({ activeOnly: true });
    for (const st of activePool) {
      const uList = (Array.isArray(st.assigned_units) && st.assigned_units.length > 0)
        ? st.assigned_units
        : (st.primary_unit_id ? [st.primary_unit_id] : []);
      for (const uid of uList) {
        unitStaffCounts[uid] = (unitStaffCounts[uid] || 0) + 1;
      }
    }
    const horizonPolicy = getHorizonPolicy();
    const publicSettings = {
      hospital_name: resolveHospitalName(storage, config),
      advance_booking_limit_enabled: horizonPolicy.enabled,
      advance_booking_max_months: horizonPolicy.maxMonths,
      booking_open_day: horizonPolicy.openDay,
      booking_open_hour: horizonPolicy.openHour
    };
    const shiftHeadcountPolicy = loadShiftHeadcountPolicy(storage);
    const crossWardPolicy = loadCrossWardPolicy(storage);
    sendJson(res, 200, {
      success: true,
      hospitalName: publicSettings.hospital_name,
      storageDriver: storage.driverName,
      seedDemoData: Boolean(config.seedDemoData),
      settings: publicSettings,
      autoApprovePolicy: loadAutoApprovePolicy(storage),
      fairTierPolicy: loadFairTierPolicy(storage),
      shiftHeadcountPolicy,
      crossWardPolicy,
      policy: getPublicPolicySummary(horizonPolicy, shiftHeadcountPolicy, crossWardPolicy),
      skillsByType: storage.getSkillsByType ? storage.getSkillsByType() : { RN: [], PN: [] },
      mealGroups: storage.getMealGroups ? storage.getMealGroups({ includeInactive: true }) : [],
      compensationPolicy: storage.getCompensationPolicy ? storage.getCompensationPolicy() : {},
      currentMonth,
      todayDate: getCurrentThaiDate(),
      advanceBookingLimitEnabled: horizon.advanceBookingLimitEnabled,
      maxAdvanceMonths: horizon.maxAdvanceMonths,
      bookingOpenDay: horizon.bookingOpenDay,
      maxAllowedMonth: horizon.maxAllowedMonth,
      bookingOpenTime: horizon.bookingOpenTime,
      isWaitingFor0800OnDay1: horizon.isWaitingFor0800OnDay1,
      nextUnlockMonth: horizon.nextUnlockMonth,
      nextUnlockDate: horizon.nextUnlockDate,
      nextUnlockAtThai: horizon.nextUnlockAtThai,
      units: storage.getUnits(),
      allUnits: storage.getUnits({ includeInactive: true }),
      unitStaffCounts,
      shifts: storage.getShifts(),
      allShifts: storage.getShifts({ includeInactive: true }),
      holidays: storage.getHolidays({ activeOnly: true })
    });
    return true;
  }

  // 6. GET /api/roster
  if (req.method === 'GET' && pathname === '/api/roster') {
    if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return true;
    const units = storage.getUnits();
    const monthStr = query.month || getCurrentThaiMonth();
    if (units.length === 0) {
      const horizon = checkHorizon(monthStr);
      sendJson(res, 200, {
        success: true,
        emptyState: true,
        unit: null,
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
        isPublished: false,
        shifts: storage.getShifts(),
        allShifts: storage.getShifts({ includeInactive: true }),
        staff: [],
        allUnitStaff: [],
        allPoolStaff: storage.getStaff({ activeOnly: true }).map(enrichStaffWithAuth),
        allPoolStats: [],
        crossUnitCellsMap: {},
        quotaMap: {},
        dailyShiftQuotaMap: {},
        holidayMap: {},
        holidays: [],
        rosterEntries: [],
        evaluation: {
          days: [],
          cellMap: {},
          staffStats: {},
          dailyHeatmap: {},
          violations: [],
          summary: { criticalCount: 0, warningCount: 0, isSafeToPublish: true }
        }
      });
      return true;
    }
    const unitId = query.unitId || units[0]?.unit_id;
    const payload = buildFullRosterResponse(unitId, monthStr);
    sendJson(res, 200, { success: true, ...payload });
    return true;
  }

  // 7. POST /api/roster/cell
  if (req.method === 'POST' && pathname === '/api/roster/cell') {
    const body = await readJsonBody(req);
    const {
      unit_id,
      staff_id,
      work_date,
      shift_code,
      duty_role,
      assigned_zone,
      is_overtime,
      ot_in_quota,
      note,
      badge_color,
      custom_start_time,
      custom_end_time,
      is_adhoc,
      allowForce
    } = body;
    if (!requireAuth(MANAGER_ROLES, unit_id || null)) return true;
    if (!unit_id || !staff_id || !work_date) {
      sendJson(res, 400, { success: false, message: 'ข้อมูล unit_id, staff_id หรือ work_date ไม่ครบถ้วน' });
      return true;
    }

    if (!allowForce) {
      const horizon = checkHorizon(work_date);
      if (!horizon.valid) {
        sendJson(res, 400, { success: false, code: horizon.code, message: horizon.message });
        return true;
      }
    }

    const staff = storage.getStaffById(staff_id);
    if (!staff) {
      sendJson(res, 404, { success: false, message: 'ไม่พบข้อมูลบุคลากร' });
      return true;
    }
    const unit = storage.getUnitById(unit_id);
    const upperCode = String(shift_code || '').toUpperCase();

    const existingOnDate = storage.getRosterRange({ startDate: work_date, endDate: work_date })
      .find(r => r.staff_id === staff_id);
    if (existingOnDate && existingOnDate.unit_id !== unit_id) {
      const otherUnit = storage.getUnitById(existingOnDate.unit_id);
      const otherName = otherUnit?.unit_name || existingOnDate.unit_id;
      sendJson(res, 409, {
        success: false,
        code: 'CROSS_UNIT_CONFLICT',
        message: `${staff.full_name} ถูกจัดเวร "${existingOnDate.shift_code}" ไว้ที่แผนก ${otherName} ในวันที่ ${work_date} แล้ว ไม่สามารถลงซ้ำหรือล้างข้ามแผนกได้`
      });
      return true;
    }

    if (!upperCode || upperCode === 'CLEAR' || upperCode === '-') {
      storage.deleteRosterCell(staff_id, work_date);
      logAudit({
        action: 'CLEAR_ROSTER_CELL',
        unit_id,
        detail: `ล้างช่องเวรของ ${staff.full_name} วันที่ ${work_date}`
      });
      const monthStr = work_date.slice(0, 7);
      const payload = buildFullRosterResponse(unit_id, monthStr);
      sendJson(res, 200, { success: true, ...payload });
      return true;
    }

    const shiftDef = storage.getShiftMap({ includeInactive: true })[upperCode];
    if (!shiftDef) {
      sendJson(res, 400, {
        success: false,
        code: 'UNKNOWN_SHIFT_CODE',
        message: `ไม่พบรหัสเวร/การลา "${upperCode}" ในฐานข้อมูล Master`
      });
      return true;
    }

    const resolvedDutyRole = duty_role || 'BEDSIDE';
    if (resolvedDutyRole === 'IN_CHARGE' && staff.staff_type !== 'RN') {
      sendJson(res, 400, {
        success: false,
        code: 'PN_CANNOT_BE_IN_CHARGE',
        message: `ไม่อนุญาตให้ตั้งผู้ช่วยพยาบาล (${staff.full_name} - PN) เป็น${DUTY_ROLE_LABELS.IN_CHARGE} ต้องเป็นพยาบาลวิชาชีพ (RN) เท่านั้น`
      });
      return true;
    }

    if ((upperCode === 'D' || upperCode === 'N') && staff.staff_type === 'RN' && staff.license_expiry_date && staff.license_expiry_date < work_date) {
      sendJson(res, 400, {
        success: false,
        code: 'RN_LICENSE_EXPIRED',
        message: `ไม่สามารถจัดเวรได้: ใบประกอบวิชาชีพของ ${staff.full_name} (RN) หมดอายุเมื่อ ${staff.license_expiry_date}`
      });
      return true;
    }

    if (!allowForce && (upperCode === 'D' || upperCode === 'N')) {
      const ruleCheck = checkSingleAssignmentRules({
        storage,
        staff,
        workDate: work_date,
        targetShiftCode: upperCode,
        allowSystemNxd: true,
        allowSixConsecutive: true,
        maxConsecutiveWorkLimit: unit?.max_consecutive_shifts
      });
      if (!ruleCheck.valid) {
        sendJson(res, 409, {
          success: false,
          code: ruleCheck.code,
          message: ruleCheck.message
        });
        return true;
      }

      const shiftQuotaCheck = checkShiftTotalQuotaRule({
        storage,
        unit,
        staff,
        workDate: work_date,
        targetShiftCode: upperCode,
        isOvertime: Boolean(is_overtime),
        otInQuota: Boolean(is_overtime && ot_in_quota)
      });
      if (!shiftQuotaCheck.valid) {
        sendJson(res, 409, {
          success: false,
          code: shiftQuotaCheck.code,
          roleCode: shiftQuotaCheck.roleCode || null,
          message: shiftQuotaCheck.message
        });
        return true;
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
        checkQuota: true,
        checkDailyShiftCoverage: false,
        allowSystemNxd: true
      });
      if (!offCheck.valid) {
        sendJson(res, 409, {
          success: false,
          code: offCheck.code,
          message: offCheck.message
        });
        return true;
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
      ot_in_quota: Boolean(is_overtime && ot_in_quota),
      note: note || '',
      badge_color: badge_color || '',
      custom_start_time: custom_start_time || '',
      custom_end_time: custom_end_time || '',
      is_adhoc: Boolean(is_adhoc)
    });
    if (resolvedDutyRole === 'IN_CHARGE' && (upperCode === 'D' || upperCode === 'N') && body.exclusive_in_charge !== false) {
      storage.clearOtherInChargeInShift(unit_id, work_date, upperCode, staff_id);
    }
    logAudit({
      action: 'UPSERT_ROSTER_CELL',
      unit_id,
      detail: `ปรับเวร ${staff.full_name} วันที่ ${work_date}: ${upperCode}${resolvedDutyRole === 'IN_CHARGE' ? ` ⭐ ${DUTY_ROLE_LABELS.IN_CHARGE}` : ''}${is_overtime ? ' (OT)' : ''}`
    });

    const monthStr = work_date.slice(0, 7);
    const payload = buildFullRosterResponse(unit_id, monthStr);
    sendJson(res, 200, { success: true, ...payload });
    return true;
  }

  // 8. POST /api/roster/auto-generate (ยกเลิกการใช้งานระบบเติมเวรอัตโนมัติแล้ว)
  if (req.method === 'POST' && pathname === '/api/roster/auto-generate') {
    sendJson(res, 410, {
      success: false,
      code: 'AUTO_ROSTER_DISABLED',
      message: 'ระบบเติมเวรอัตโนมัติถูกยกเลิกการใช้งานแล้ว กรุณาจัดตารางเวรด้วยตนเอง'
    });
    return true;
  }

  // 10. POST /api/roster/clear
  if (req.method === 'POST' && pathname === '/api/roster/clear') {
    const body = await readJsonBody(req);
    const unitId = body.unitId;
    if (!requireAuth(MANAGER_ROLES, unitId)) return true;
    const monthStr = body.month || getCurrentThaiMonth();
    const inputPwd = String(body.confirm_password ?? '').trim();
    if (!verifyActionConfirmPassword(inputPwd, unitId)) {
      sendJson(res, 401, {
        success: false,
        code: 'INVALID_CLEAR_PASSWORD',
        message: 'รหัสผ่านยืนยันการล้างตารางไม่ถูกต้อง (กรุณาใช้รหัสผ่าน/PIN บัญชีของคุณ, รหัสผ่านกลาง หรือ PIN หัวหน้าแผนก)'
      });
      return true;
    }

    seededUnitMonths.add(`${unitId}_${monthStr}`);
    storage.clearUnitMonthRoster(unitId, monthStr);
    logAudit({
      action: 'CLEAR_ROSTER',
      unit_id: unitId,
      detail: `ล้างข้อมูลตารางเวรเดือน ${monthStr}`
    });
    const refreshed = buildFullRosterResponse(unitId, monthStr);
    sendJson(res, 200, { success: true, ...refreshed });
    return true;
  }

  // 11. GET /api/roster/on-duty
  if (req.method === 'GET' && pathname === '/api/roster/on-duty') {
    if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return true;
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    const unitId = query.unitId || (allowedUnits && allowedUnits.size === 1 ? Array.from(allowedUnits)[0] : null);
    const at = query.at || null;
    if (unitId) {
      const unit = storage.getUnitById(unitId);
      const monthToCheck = (at ? String(at).slice(0, 7) : getCurrentThaiMonth());
      if (unit) ensureInitialDemoRoster(unit, monthToCheck);
    }
    const live = getOnDutyStaffAt({ storage, unitId, timestampIso: at });
    if (allowedUnits && Array.isArray(live.onDuty)) {
      live.onDuty = live.onDuty.filter(item => allowedUnits.has(item.unit_id));
    }

    const targetDay = query.date || live.thaiDate;
    const dayEntries = storage.getRosterRange({
      unitId,
      startDate: targetDay,
      endDate: targetDay
    }).filter(entry => !allowedUnits || allowedUnits.has(entry.unit_id));
    const staffMap = {};
    for (const staffItem of storage.getStaff()) staffMap[staffItem.staff_id] = staffItem;
    const unitsById = {};
    for (const unitItem of storage.getUnits({ includeInactive: true })) unitsById[unitItem.unit_id] = unitItem;

    const enrichShiftEntries = (code) => dayEntries
      .filter(entry => entry.shift_code === code)
      .map(entry => {
        const st = staffMap[entry.staff_id];
        const origin = resolveStaffOriginMeta(st, entry.unit_id, unitsById);
        return {
          ...entry,
          staff_type: st?.staff_type || 'RN',
          full_name: st?.full_name || entry.staff_id,
          clinical_ladder: st?.clinical_ladder || '',
          skills: st?.skills || [],
          home_unit_id: origin.home_unit_id,
          home_unit_code: origin.home_unit_code,
          home_unit_name: origin.home_unit_name,
          is_cross_ward: origin.is_cross_ward
        };
      })
      .sort((a, b) => {
        if (a.duty_role === 'IN_CHARGE' && b.duty_role !== 'IN_CHARGE') return -1;
        if (b.duty_role === 'IN_CHARGE' && a.duty_role !== 'IN_CHARGE') return 1;
        if (a.staff_type !== b.staff_type) return a.staff_type === 'RN' ? -1 : 1;
        return a.staff_id.localeCompare(b.staff_id);
      });

    const targetHoliday = storage.getHolidaysMap({ startDate: targetDay, endDate: targetDay, activeOnly: true })[targetDay] || null;
    sendJson(res, 200, {
      success: true,
      targetDate: targetDay,
      holiday: targetHoliday,
      liveNow: live,
      dayShiftRoster: enrichShiftEntries('D'),
      nightShiftRoster: enrichShiftEntries('N'),
      handoverSchedule: {
        morningHandover: '07:00 น. (ส่งเวร N 19:00-07:00 ➔ รับเวร D 07:00-19:00)',
        eveningHandover: '19:00 น. (ส่งเวร D 07:00-19:00 ➔ รับเวร N 19:00-07:00)'
      }
    });
    return true;
  }

  return false;
}

module.exports = {
  handleRosterRoutes
};
