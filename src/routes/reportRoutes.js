/**
 * Payroll Reports, DOCX Export & Monthly Snapshot Routes
 * Handles:
 *  - GET /api/reports/payroll
 *  - GET /api/reports/payroll/docx
 *  - GET /api/payroll/snapshots
 *  - POST /api/payroll/snapshots/lock
 */

const { resolveHospitalName } = require('../config/rosterPolicy');
const { generateShiftCompensationDocx } = require('../services/docxReportGenerator');
const { dispatchRouteTable } = require('./routeTable');

async function getPayrollReport(req, res, ctx) {
  const { query, sendJson, storage, requireAuth, resolveScopedDefaultUnitId, getCurrentThaiMonth, buildFullRosterResponse, MANAGER_ROLES } = ctx;
  const unitId = resolveScopedDefaultUnitId ? resolveScopedDefaultUnitId(query.unitId) : (query.unitId || storage.getUnits()[0]?.unit_id);
  if (!requireAuth(MANAGER_ROLES, unitId || null)) return true;
  const monthStr = query.month || getCurrentThaiMonth();
  const full = buildFullRosterResponse(unitId, monthStr);
  const stats = full.evaluation.staffStats;

  const totals = stats.reduce((acc, s) => {
    acc.totalHours += s.total_hours;
    acc.totalD += s.count_d;
    acc.totalN += s.count_n;
    acc.totalInCharge += Number(s.count_in_charge || 0);
    acc.totalOT += s.count_ot;
    acc.totalHolidayWork += Number(s.count_holiday_work || 0);
    acc.totalInChargePay += Number(s.in_charge_allowance || 0);
    acc.totalRegularPay += Number(s.regular_allowance || 0);
    acc.totalHolidayPay += Number(s.holiday_allowance || 0);
    acc.totalOtBasePay += Number(s.ot_base_allowance || 0);
    acc.totalOtShiftPay += Number(s.ot_shift_allowance || 0);
    acc.totalOtPay += Number(s.ot_allowance || 0);
    acc.totalMealPay += Number(s.meal_allowance || 0);
    acc.totalShiftPay += Number(s.shift_total_allowance ?? (s.total_allowance - Number(s.meal_allowance || 0)));
    acc.totalPay += s.total_allowance;
    if (s.staff_type === 'RN') acc.rnPay += s.total_allowance;
    else acc.pnPay += s.total_allowance;
    return acc;
  }, {
    totalHours: 0, totalD: 0, totalN: 0, totalInCharge: 0, totalOT: 0, totalHolidayWork: 0,
    totalInChargePay: 0, totalRegularPay: 0, totalHolidayPay: 0,
    totalOtBasePay: 0, totalOtShiftPay: 0, totalOtPay: 0, totalMealPay: 0, totalShiftPay: 0,
    totalPay: 0, rnPay: 0, pnPay: 0
  });

  sendJson(res, 200, {
    success: true,
    unit: full.unit,
    month: monthStr,
    shifts: full.shifts,
    holidays: full.holidays,
    compensationPolicy: full.compensationPolicy,
    standardWorkdays: full.evaluation.standardWorkdays,
    standardMonthlyHours: full.evaluation.standardMonthlyHours,
    staffStats: stats,
    totals
  });
  return true;
}

async function exportPayrollDocx(req, res, ctx) {
  const {
    query, storage, config, requireAuth, resolveScopedDefaultUnitId, logAudit, getCurrentAuth,
    getCurrentThaiMonth, buildFullRosterResponse, ADMIN_ROLES, MANAGER_ROLES
  } = ctx;
  const scope = String(query.scope || 'unit').toLowerCase() === 'all' ? 'all' : 'unit';
  const unitId = resolveScopedDefaultUnitId ? resolveScopedDefaultUnitId(query.unitId) : (query.unitId || storage.getUnits()[0]?.unit_id);
  if (scope === 'all') {
    if (!requireAuth(ADMIN_ROLES)) return true;
  } else if (!requireAuth(MANAGER_ROLES, unitId || null)) {
    return true;
  }
  const monthStr = query.month || getCurrentThaiMonth();
  const full = buildFullRosterResponse(unitId, monthStr);
  const hospitalName = resolveHospitalName(storage, config);
  const targetStaffList = scope === 'all' ? (full.allPoolStaff || []) : (full.staff || []);
  const targetStaffStats = scope === 'all' ? (full.allPoolStats || []) : (full.evaluation.staffStats || []);
  const mealGroups = storage.getMealGroups ? storage.getMealGroups({ includeInactive: true }) : [];
  const currentAuth = getCurrentAuth();

  const docxBuffer = generateShiftCompensationDocx({
    hospitalName,
    unit: full.unit,
    scope,
    monthStr,
    staffList: targetStaffList,
    staffStats: targetStaffStats,
    shifts: full.shifts,
    mealGroups,
    compensationPolicy: full.compensationPolicy,
    standardWorkdays: full.evaluation.standardWorkdays,
    standardMonthlyHours: full.evaluation.standardMonthlyHours,
    generatedBy: currentAuth?.displayName || 'หัวหน้าพยาบาล / ผู้ดูแลระบบ'
  });

  const safeUnitCode = String(scope === 'all' ? 'ALL_UNITS' : (full.unit?.unit_code || full.unit?.unit_id || 'UNIT'))
    .replace(/[^A-Za-z0-9_-]/g, '_');
  const safeMonth = String(monthStr || '').replace(/[^0-9-]/g, '');
  const asciiName = `Shift_Compensation_${safeUnitCode}_${safeMonth}.docx`;
  const thaiFileName = scope === 'all'
    ? `สรุปการเข้ากะและค่าตอบแทน_รวมทุกแผนก_${safeMonth}.docx`
    : `สรุปการเข้ากะและค่าตอบแทน_${full.unit?.unit_name || safeUnitCode}_${safeMonth}.docx`;

  logAudit({
    action: 'EXPORT_PAYROLL_DOCX',
    unit_id: scope === 'all' ? null : (full.unit?.unit_id || null),
    detail: `ส่งออกรายงานสรุปการเข้ากะและค่าตอบแทน (.docx) เดือน ${monthStr} (${scope === 'all' ? 'รวมทุกแผนก' : full.unit?.unit_name} • ${targetStaffList.length} คน)`
  });

  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(thaiFileName)}`,
    'Content-Length': docxBuffer.length,
    'Cache-Control': 'no-store'
  });
  res.end(docxBuffer);
  return true;
}

async function listPayrollSnapshots(req, res, ctx) {
  const { query, sendJson, storage, requireAuth, resolveScopedDefaultUnitId, getCurrentThaiMonth, MANAGER_ROLES } = ctx;
  const unitId = resolveScopedDefaultUnitId ? resolveScopedDefaultUnitId(query.unitId) : (query.unitId || storage.getUnits()[0]?.unit_id || '');
  if (!requireAuth(MANAGER_ROLES, unitId || null)) return true;
  const monthStr = query.month || getCurrentThaiMonth();
  sendJson(res, 200, {
    success: true,
    unit_id: unitId,
    month: monthStr,
    data: unitId ? storage.getPayrollSnapshots(unitId, monthStr) : []
  });
  return true;
}

async function lockPayrollSnapshots(req, res, ctx) {
  const {
    readJsonBody, sendJson, storage, requireAuth, logAudit,
    getCurrentAuth, getCurrentThaiMonth, buildFullRosterResponse, MANAGER_ROLES
  } = ctx;
  const body = await readJsonBody(req);
  const unitId = ctx.resolveScopedDefaultUnitId
    ? ctx.resolveScopedDefaultUnitId(body.unitId)
    : (body.unitId || storage.getUnits()[0]?.unit_id);
  if (!requireAuth(MANAGER_ROLES, unitId || null)) return true;
  const monthStr = body.month || getCurrentThaiMonth();
  if (!unitId) {
    sendJson(res, 400, { success: false, message: 'กรุณาระบุ unitId ที่ต้องการปิดงวดค่าตอบแทน' });
    return true;
  }
  const full = buildFullRosterResponse(unitId, monthStr);
  const rateSnapshot = { _policy: full.compensationPolicy || {} };
  for (const sh of full.shifts) {
    rateSnapshot[sh.shift_code] = {
      rn_allowance_rate: sh.rn_allowance_rate,
      pn_allowance_rate: sh.pn_allowance_rate,
      rn_ot_rate: sh.rn_ot_rate,
      pn_ot_rate: sh.pn_ot_rate,
      rn_meal_rate: sh.rn_meal_rate || 0,
      pn_meal_rate: sh.pn_meal_rate || 0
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
  const currentAuth = getCurrentAuth();
  const lockedBy = currentAuth?.displayName || body.locked_by || 'หัวหน้าพยาบาล / การเงิน';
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
  sendJson(res, 200, { success: true, count: lockedRows.length, data: lockedRows });
  return true;
}

const REPORT_ROUTES = [
  { method: 'GET', path: '/api/reports/payroll', handler: getPayrollReport },
  { method: 'GET', path: '/api/reports/payroll/docx', handler: exportPayrollDocx },
  { method: 'GET', path: '/api/payroll/snapshots', handler: listPayrollSnapshots },
  { method: 'POST', path: '/api/payroll/snapshots/lock', handler: lockPayrollSnapshots }
];

async function handleReportRoutes(req, res, ctx) {
  return dispatchRouteTable(REPORT_ROUTES, req, res, ctx);
}

module.exports = { handleReportRoutes };
