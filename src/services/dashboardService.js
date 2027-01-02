/**
 * Executive & Operations Command Dashboard Service (Type C: Executive + Ward Readiness + Action Center)
 * - รวมภาพรวมทั้งโรงพยาบาลหรือกรองรายหอผู้ป่วยตามสิทธิ์ ABAC
 * - ใช้ SSOT Engine เดียวกับหน้าตารางเวร (evaluateUnitMonthRoster) และหน้าตรวจสอบสแกนนิ้ว (reconcileUnitAttendance)
 * - Zero External Dependencies
 */

const {
  evaluateUnitMonthRoster,
  resolveUnitMonthStaffBundle,
  getMonthDays,
  getCurrentThaiDate
} = require('./rosterValidator');
const { loadFairTierPolicy } = require('./fairTierPolicyService');
const { SWAP_STATUS, REQUEST_TYPES, loadShiftHeadcountPolicy } = require('../config/rosterPolicy');
const { reconcileUnitAttendance } = require('./attendanceService');
const { round1 } = require('../utils/numberUtils');

const THAI_SHORT_MONTH_LABELS = Object.freeze([
  'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
  'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
]);

function buildMonthlyTrend12M(storage, endMonthStr, allowedUnitSet) {
  const [endYear, endMonthNum] = String(endMonthStr || '').split('-').map(Number);
  if (!endYear || !endMonthNum) return [];
  const buckets = [];
  const byMonth = {};
  for (let offset = 11; offset >= 0; offset--) {
    const dtObj = new Date(Date.UTC(endYear, (endMonthNum - 1) - offset, 1));
    const yrNum = dtObj.getUTCFullYear();
    const moNum = dtObj.getUTCMonth() + 1;
    const ymKey = `${yrNum}-${String(moNum).padStart(2, '0')}`;
    const item = {
      month: ymKey,
      label_th: THAI_SHORT_MONTH_LABELS[moNum - 1] || String(moNum),
      be_year_short: String((yrNum + 543) % 100).padStart(2, '0'),
      day_shifts: 0,
      night_shifts: 0,
      ot_shifts: 0,
      total_shifts: 0
    };
    buckets.push(item);
    byMonth[ymKey] = item;
  }

  const firstMonth = buckets[0].month;
  const lastDayOfEnd = new Date(Date.UTC(endYear, endMonthNum, 0)).getUTCDate();
  const rangeStart = `${firstMonth}-01`;
  const rangeEnd = `${endMonthStr}-${String(lastDayOfEnd).padStart(2, '0')}`;
  const rosterRows = storage.getRosterRange
    ? storage.getRosterRange({ startDate: rangeStart, endDate: rangeEnd })
    : [];

  for (const row of rosterRows) {
    if (!allowedUnitSet.has(row.unit_id)) continue;
    const ymKey = String(row.work_date || '').slice(0, 7);
    const bucket = byMonth[ymKey];
    if (!bucket) continue;
    const shiftCodeVal = String(row.shift_code || '').toUpperCase();
    if (shiftCodeVal === 'D') {
      bucket.day_shifts++;
      bucket.total_shifts++;
      if (row.is_overtime) bucket.ot_shifts++;
    } else if (shiftCodeVal === 'N') {
      bucket.night_shifts++;
      bucket.total_shifts++;
      if (row.is_overtime) bucket.ot_shifts++;
    }
  }
  return buckets;
}

function buildCoverageDonutPayload({
  compliantSlots,
  warningSlots,
  deficitSlots,
  publishedUnits,
  draftUnits,
  emptyUnits
}) {
  const slotTotal = compliantSlots + warningSlots + deficitSlots;
  if (slotTotal > 0) {
    const compliantPct = Math.round((compliantSlots / slotTotal) * 100);
    const warningPct = Math.round((warningSlots / slotTotal) * 100);
    const deficitPct = Math.max(0, 100 - compliantPct - warningPct);
    const statusLabel = compliantPct >= 70 ? 'ปกติ' : (compliantPct >= 50 ? 'เฝ้าระวัง' : 'ต้องเร่งแก้');
    return {
      mode: 'SHIFT_SLOTS',
      compliant_count: compliantSlots,
      warning_count: warningSlots,
      deficit_count: deficitSlots,
      total_count: slotTotal,
      compliant_pct: compliantPct,
      warning_pct: warningPct,
      deficit_pct: deficitPct,
      status_label_th: statusLabel
    };
  }
  const unitTotal = publishedUnits + draftUnits + emptyUnits;
  if (unitTotal === 0) {
    return {
      mode: 'UNIT_STATUS',
      compliant_count: 0,
      warning_count: 0,
      deficit_count: 0,
      total_count: 0,
      compliant_pct: 0,
      warning_pct: 0,
      deficit_pct: 0,
      status_label_th: 'รอข้อมูล'
    };
  }
  const compliantPct = Math.round((publishedUnits / unitTotal) * 100);
  const warningPct = Math.round((draftUnits / unitTotal) * 100);
  const deficitPct = Math.max(0, 100 - compliantPct - warningPct);
  const statusLabel = compliantPct >= 70 ? 'ปกติ' : (compliantPct >= 40 ? 'ฉบับร่าง' : 'ยังไม่จัดเวร');
  return {
    mode: 'UNIT_STATUS',
    compliant_count: publishedUnits,
    warning_count: draftUnits,
    deficit_count: emptyUnits,
    total_count: unitTotal,
    compliant_pct: compliantPct,
    warning_pct: warningPct,
    deficit_pct: deficitPct,
    status_label_th: statusLabel
  };
}

function buildCommandDashboard(storage, options = {}) {
  const todayDate = getCurrentThaiDate();
  const rawMonth = String(options.monthStr || '').trim();
  const monthStr = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : todayDate.slice(0, 7);
  const requestedUnitId = String(options.unitId || 'ALL').trim() || 'ALL';
  const allowedUnitScope = Array.isArray(options.allowedUnitScope) ? options.allowedUnitScope : [];
  const includeAudits = options.includeAudits !== false;

  const { days, lookbackStartIso } = getMonthDays(monthStr);
  const monthStart = days[0];
  const monthEnd = days[days.length - 1];
  const isTodayInMonth = todayDate >= monthStart && todayDate <= monthEnd;
  const focusDayIso = isTodayInMonth ? todayDate : monthStart;

  const allActiveUnits = (storage.getUnits ? storage.getUnits() : []).filter(u => u.is_active !== false);
  const scopedUnits = allowedUnitScope.length > 0
    ? allActiveUnits.filter(u => allowedUnitScope.includes(u.unit_id))
    : allActiveUnits;

  const targetUnits = requestedUnitId !== 'ALL'
    ? scopedUnits.filter(u => u.unit_id === requestedUnitId)
    : scopedUnits;

  const allActiveStaff = storage.getStaff ? storage.getStaff({ activeOnly: true }) : [];
  const shiftMap = storage.getShiftMap ? storage.getShiftMap() : {};
  const quotaMap = storage.getMonthlyQuotasMap ? storage.getMonthlyQuotasMap(monthStr) : {};
  const holidayMap = storage.getHolidaysMap
    ? storage.getHolidaysMap({ startDate: monthStart, endDate: monthEnd, activeOnly: true })
    : {};
  const mealGroupMap = storage.getMealGroupsMap ? storage.getMealGroupsMap() : {};
  const compensationPolicy = storage.getCompensationPolicy ? storage.getCompensationPolicy() : {};
  const fairTierPolicy = loadFairTierPolicy(storage);

  const monthRosterAllUnits = storage.getRosterRange
    ? storage.getRosterRange({ startDate: lookbackStartIso, endDate: monthEnd })
    : [];

  const allSwaps = storage.getSwaps ? storage.getSwaps(null) : [];
  const allowedUnitSet = new Set(targetUnits.map(u => u.unit_id));

  // กรองคำขอ PENDING ที่อยู่ในขอบเขตหอผู้ป่วยที่เลือก
  const pendingSwaps = allSwaps.filter(sw => sw.status === SWAP_STATUS.PENDING && allowedUnitSet.has(sw.unit_id));
  const pendingSwapsByUnit = {};
  let pendingBookingCount = 0;
  let pendingOffCount = 0;
  let pendingSwapOnlyCount = 0;
  for (const sw of pendingSwaps) {
    pendingSwapsByUnit[sw.unit_id] = (pendingSwapsByUnit[sw.unit_id] || 0) + 1;
    if (sw.request_type === REQUEST_TYPES.SHIFT_BOOKING) pendingBookingCount++;
    else if (sw.request_type === REQUEST_TYPES.PRE_OFF_REQUEST) pendingOffCount++;
    else pendingSwapOnlyCount++;
  }

  // นับจำนวนบุคลากรไม่ซ้ำในขอบเขตแผนกที่เลือก
  const uniqueStaffMap = new Map();
  let totalBeds = 0;

  let publishedUnits = 0;
  let draftUnits = 0;
  let emptyUnits = 0;
  let cleanUnits = 0;
  let unitsWithCritical = 0;
  let totalCritical = 0;
  let totalWarnings = 0;
  let compliantSlots = 0;
  let warningSlots = 0;
  let deficitSlots = 0;

  // On-duty summary for focusDayIso (today if in selected month, else 1st of month)
  let todayRnD = 0;
  let todayPnD = 0;
  let todayRnN = 0;
  let todayPnN = 0;
  let todayMissingInCharge = 0;

  // Payroll summary
  let regularPay = 0;
  let otPay = 0;
  let otBasePay = 0;
  let otShiftPay = 0;
  let inChargePay = 0;
  let holidayPay = 0;
  let mealPay = 0;
  let totalScheduledPay = 0;
  let totalHours = 0;
  let totalShifts = 0;
  let totalOtShifts = 0;

  // Attendance reconcile summary
  let hasBiometricData = false;
  let attCheckedShifts = 0;
  let attOnTimeShifts = 0;
  let attLateShifts = 0;
  let attEarlyOutShifts = 0;
  let attLateAndEarlyShifts = 0;
  let attForgotShifts = 0;
  let attForgotPendingCount = 0;
  let attVerifiedShifts = 0;
  let attUnscheduledCount = 0;
  let attDeductedPay = 0;
  let attHeldPay = 0;
  let attNetPay = 0;

  const wards = [];
  const actionItems = [];
  const dailyTrendMap = {};
  for (const iso of days) {
    dailyTrendMap[iso] = {
      date: iso,
      day_num: Number(iso.slice(8, 10)),
      d_rn: 0,
      d_pn: 0,
      d_total: 0,
      n_rn: 0,
      n_pn: 0,
      n_total: 0,
      min_d: 0,
      min_n: 0,
      is_holiday: Boolean(holidayMap[iso]),
      holiday_name: holidayMap[iso]?.holiday_name_th || ''
    };
  }

  for (const unit of targetUnits) {
    totalBeds += Number(unit.bed_or_room_count || 0);
    const unitRosterEntries = monthRosterAllUnits.filter(r => r.unit_id === unit.unit_id);
    const {
      assignedActiveStaff: unitStaff,
      effectiveActiveStaff
    } = resolveUnitMonthStaffBundle({
      storage,
      unitId: unit.unit_id,
      days,
      rosterEntries: unitRosterEntries,
      allActiveStaff
    });
    for (const s of unitStaff) uniqueStaffMap.set(s.staff_id, s);

    const rnCount = unitStaff.filter(s => s.staff_type === 'RN').length;
    const pnCount = unitStaff.filter(s => s.staff_type === 'PN').length;

    const currentMonthEntries = unitRosterEntries.filter(r => r.work_date >= monthStart && r.work_date <= monthEnd);
    const hasPublished = currentMonthEntries.some(r => String(r.roster_status || '').toUpperCase() === 'PUBLISHED');
    const rosterStatus = currentMonthEntries.length === 0
      ? 'EMPTY'
      : (hasPublished ? 'PUBLISHED' : 'DRAFT');
    if (rosterStatus === 'PUBLISHED') publishedUnits++;
    else if (rosterStatus === 'DRAFT') draftUnits++;
    else emptyUnits++;

    const dailyShiftQuotaMap = storage.getDailyShiftQuotasMap
      ? storage.getDailyShiftQuotasMap(unit.unit_id, monthStart, monthEnd)
      : {};

    const evalRes = evaluateUnitMonthRoster({
      unit,
      staffList: effectiveActiveStaff,
      rosterEntries: unitRosterEntries,
      shiftMap,
      monthStr,
      quotaMap,
      dailyShiftQuotaMap,
      holidayMap,
      mealGroupMap,
      compensationPolicy,
      fairTierPolicy,
      shiftHeadcountPolicy: loadShiftHeadcountPolicy(storage)
    });

    const uCrit = Number(evalRes.summary?.criticalCount || 0);
    const uWarn = Number(evalRes.summary?.warningCount || 0);
    totalCritical += uCrit;
    totalWarnings += uWarn;
    if (uCrit > 0) unitsWithCritical++;
    if (uCrit === 0 && uWarn === 0 && currentMonthEntries.length > 0) cleanUnits++;

    // Aggregate daily staffing trend across all days of the month (for Line/Area Chart)
    for (const iso of days) {
      const dtRec = dailyTrendMap[iso];
      if (!dtRec) continue;
      const dayHeatmap = evalRes.dailyHeatmap?.[iso] || {};
      const hmDayD = dayHeatmap.D || {};
      const hmDayN = dayHeatmap.N || {};
      const dRn = Number(hmDayD.rn || 0);
      const dPn = Number(hmDayD.pn || 0);
      const nRn = Number(hmDayN.rn || 0);
      const nPn = Number(hmDayN.pn || 0);
      dtRec.d_rn += dRn;
      dtRec.d_pn += dPn;
      dtRec.d_total += dRn + dPn;
      dtRec.n_rn += nRn;
      dtRec.n_pn += nPn;
      dtRec.n_total += nRn + nPn;
      dtRec.min_d += Number(hmDayD.minRn ?? unit.min_rn_day ?? 0) + Number(hmDayD.minPn ?? unit.min_pn_day ?? 0);
      dtRec.min_n += Number(hmDayN.minRn ?? unit.min_rn_night ?? 0) + Number(hmDayN.minPn ?? unit.min_pn_night ?? 0);

      if (currentMonthEntries.length > 0) {
        const minDRn = Number(hmDayD.minRn ?? unit.min_rn_day ?? 0);
        const minDPn = Number(hmDayD.minPn ?? unit.min_pn_day ?? 0);
        const minNRn = Number(hmDayN.minRn ?? unit.min_rn_night ?? 0);
        const minNPn = Number(hmDayN.minPn ?? unit.min_pn_night ?? 0);

        if (dRn < minDRn || dPn < minDPn) deficitSlots++;
        else if (dRn > 0 && Number(hmDayD.inCharge || 0) === 0) warningSlots++;
        else compliantSlots++;

        if (nRn < minNRn || nPn < minNPn) deficitSlots++;
        else if (nRn > 0 && Number(hmDayN.inCharge || 0) === 0) warningSlots++;
        else compliantSlots++;
      }
    }

    // Today / Focus day heatmap
    const hmDay = evalRes.dailyHeatmap?.[focusDayIso] || {};
    const hmD = hmDay.D || { rn: 0, pn: 0, inCharge: 0, minRn: unit.min_rn_day || 0, minPn: unit.min_pn_day || 0, status: 'EMPTY' };
    const hmN = hmDay.N || { rn: 0, pn: 0, inCharge: 0, minRn: unit.min_rn_night || 0, minPn: unit.min_pn_night || 0, status: 'EMPTY' };
    todayRnD += Number(hmD.rn || 0);
    todayPnD += Number(hmD.pn || 0);
    todayRnN += Number(hmN.rn || 0);
    todayPnN += Number(hmN.pn || 0);

    let unitMissingIcToday = 0;
    if (Number(hmD.rn || 0) > 0 && Number(hmD.inCharge || 0) === 0) unitMissingIcToday++;
    if (Number(hmN.rn || 0) > 0 && Number(hmN.inCharge || 0) === 0) unitMissingIcToday++;
    todayMissingInCharge += unitMissingIcToday;

    // Unit payroll aggregation from SSOT staffStats
    let uRegPay = 0;
    let uOtPay = 0;
    let uOtBasePay = 0;
    let uOtShiftPay = 0;
    let uIcPay = 0;
    let uHolPay = 0;
    let uMealPay = 0;
    let uSchedPay = 0;
    let uHours = 0;
    let uShifts = 0;
    let uOtShifts = 0;

    const staffStatMap = Array.isArray(evalRes.staffStats)
      ? Object.fromEntries(evalRes.staffStats.map(item => [item.staff_id, item]))
      : (evalRes.staffStats || {});

    for (const st of effectiveActiveStaff) {
      const stat = staffStatMap[st.staff_id];
      if (!stat) continue;
      uRegPay += Number(stat.regular_allowance || 0);
      uOtPay += Number(stat.ot_allowance || 0);
      uOtBasePay += Number(stat.ot_base_allowance || 0);
      uOtShiftPay += Number(stat.ot_shift_allowance || 0);
      uIcPay += Number(stat.in_charge_allowance || 0);
      uHolPay += Number(stat.holiday_allowance || 0);
      uMealPay += Number(stat.meal_allowance || 0);
      uSchedPay += Number(stat.total_allowance || 0);
      uHours += Number(stat.total_hours || 0);
      uShifts += Number(stat.count_d || 0) + Number(stat.count_n || 0);
      uOtShifts += Number(stat.count_ot || 0);
    }

    regularPay += uRegPay;
    otPay += uOtPay;
    otBasePay += uOtBasePay;
    otShiftPay += uOtShiftPay;
    inChargePay += uIcPay;
    holidayPay += uHolPay;
    mealPay += uMealPay;
    totalScheduledPay += uSchedPay;
    totalHours += uHours;
    totalShifts += uShifts;
    totalOtShifts += uOtShifts;

    // Biometric Attendance Reconcile (SSOT)
    let uAttChecked = 0;
    let uAttOnTime = 0;
    let uAttForgotPending = 0;
    let uAttDeducted = 0;
    let uAttHeld = 0;
    let uAttNet = uSchedPay;
    let uOnTimeRate = null;

    try {
      const rec = reconcileUnitAttendance({ storage, unitId: unit.unit_id, monthStr });
      if (rec && rec.summary) {
        const recSummary = rec.summary;
        const unitHasBio = Boolean(rec.date_range?.max_punch_at) || Number(rec.import_summary?.total_rows || 0) > 0 || Number(recSummary.evaluated_shifts || 0) > 0;
        if (unitHasBio) hasBiometricData = true;
        uAttChecked = Number(recSummary.evaluated_shifts || 0);
        uAttOnTime = Number(recSummary.on_time_shifts || 0);
        uAttDeducted = Number(recSummary.deducted_pay_total || 0);
        uAttHeld = Number(recSummary.held_pay_total || 0);
        uAttNet = Number(recSummary.net_verified_pay_total ?? uSchedPay);
        uAttForgotPending = (rec.shift_records || []).filter(r => r.is_forgot_scan && !r.verification && Number(r.held_pay || 0) > 0).length;
        uOnTimeRate = uAttChecked > 0 ? round1((uAttOnTime / uAttChecked) * 100) : null;

        const uForgotTotal = Number(recSummary.missing_in_shifts || 0) + Number(recSummary.missing_out_shifts || 0) + Number(recSummary.no_scan_shifts || 0);
        const uVerifiedTotal = Number(recSummary.verified_approved_count || 0) + Number(recSummary.verified_deducted_count || 0);
        const uUnscheduledTotal = Array.isArray(rec.unscheduled_punches) ? rec.unscheduled_punches.length : 0;

        attCheckedShifts += uAttChecked;
        attOnTimeShifts += uAttOnTime;
        attLateShifts += Number(recSummary.late_shifts || 0);
        attEarlyOutShifts += Number(recSummary.early_out_shifts || 0);
        attLateAndEarlyShifts += Number(recSummary.late_and_early_shifts || 0);
        attForgotShifts += uForgotTotal;
        attForgotPendingCount += uAttForgotPending;
        attVerifiedShifts += uVerifiedTotal;
        attUnscheduledCount += uUnscheduledTotal;
        attDeductedPay += uAttDeducted;
        attHeldPay += uAttHeld;
        attNetPay += uAttNet;
      } else {
        attNetPay += uSchedPay;
      }
    } catch (err) {
      console.warn(`[CommandDashboard] reconcileUnitAttendance failed for unit ${unit.unit_id}:`, err?.message || err);
      attNetPay += uSchedPay;
    }

    const uOtSharePct = uSchedPay > 0 ? round1((uOtPay / uSchedPay) * 100) : 0;
    const uPendingSwaps = pendingSwapsByUnit[unit.unit_id] || 0;

    wards.push({
      unit_id: unit.unit_id,
      unit_code: unit.unit_code || unit.unit_id,
      unit_name: unit.unit_name,
      unit_type: unit.unit_type || 'WARD',
      bed_or_room_count: Number(unit.bed_or_room_count || 0),
      rn_count: rnCount,
      pn_count: pnCount,
      total_staff: unitStaff.length,
      roster_status: rosterStatus,
      critical_count: uCrit,
      warning_count: uWarn,
      pending_swaps: uPendingSwaps,
      today_d_rn: Number(hmD.rn || 0),
      today_d_pn: Number(hmD.pn || 0),
      today_n_rn: Number(hmN.rn || 0),
      today_n_pn: Number(hmN.pn || 0),
      min_rn_day: Number(unit.min_rn_day || 0),
      min_rn_night: Number(unit.min_rn_night || 0),
      min_pn_day: Number(unit.min_pn_day || 0),
      min_pn_night: Number(unit.min_pn_night || 0),
      today_d_status: hmD.status || 'EMPTY',
      today_n_status: hmN.status || 'EMPTY',
      today_missing_ic: unitMissingIcToday,
      total_shifts: uShifts,
      ot_shifts: uOtShifts,
      scheduled_pay: Math.round(uSchedPay),
      ot_pay: Math.round(uOtPay),
      meal_pay: Math.round(uMealPay),
      deducted_pay: Math.round(uAttDeducted),
      held_pay: Math.round(uAttHeld),
      net_pay: Math.round(uAttNet),
      ot_share_pct: uOtSharePct,
      on_time_rate_pct: uOnTimeRate,
      forgot_pending_count: uAttForgotPending
    });

    // Action Center entries per ward
    if (uCrit > 0) {
      actionItems.push({
        severity: 'CRITICAL',
        category: 'SAFETY',
        unit_id: unit.unit_id,
        unit_name: unit.unit_name,
        title: `${unit.unit_name}: พบข้อผิดพลาดความปลอดภัย ${uCrit} จุด`,
        detail: `วิกฤต ${uCrit} จุด • แจ้งเตือน ${uWarn} จุด — ควรแก้ไขก่อนประกาศตารางเวร`,
        target_tab: 'matrix',
        cta_label: 'เปิดตารางเวร'
      });
    }
    if (uAttForgotPending > 0) {
      actionItems.push({
        severity: 'WARN',
        category: 'ATTENDANCE',
        unit_id: unit.unit_id,
        unit_name: unit.unit_name,
        title: `${unit.unit_name}: ลืมสแกนนิ้วรอหัวหน้ารับรอง ${uAttForgotPending} กะ`,
        detail: `ยอดระงับจ่ายชั่วคราว ${Math.round(uAttHeld).toLocaleString('en-US')} บาท`,
        target_tab: 'attendance',
        cta_label: 'ตรวจสอบเวลา'
      });
    }
    if (uOtSharePct >= 25 && uOtPay > 0) {
      actionItems.push({
        severity: 'INFO',
        category: 'WORKFORCE',
        unit_id: unit.unit_id,
        unit_name: unit.unit_name,
        title: `${unit.unit_name}: สัดส่วนค่า OT สูง (${uOtSharePct}%)`,
        detail: `ค่า OT รวม ${Math.round(uOtPay).toLocaleString('en-US')} บาท (${uOtShifts} กะ) — แนะนำตรวจจุดคุ้มทุน FTE`,
        target_tab: 'workforce',
        cta_label: 'วิเคราะห์ FTE'
      });
    }
  }

  // Global Pending Swaps Action Item (Top priority if any)
  if (pendingSwaps.length > 0) {
    actionItems.unshift({
      severity: 'WARN',
      category: 'SWAPS',
      unit_id: requestedUnitId !== 'ALL' ? requestedUnitId : '',
      unit_name: 'ศูนย์คำขอรวม',
      title: `มีคำขอจองเวร / ขอหยุด / แลกเวร รออนุมัติ ${pendingSwaps.length} รายการ`,
      detail: `จองเวร ${pendingBookingCount} • ขอหยุด ${pendingOffCount} • แลกเวร ${pendingSwapOnlyCount}`,
      target_tab: 'swaps',
      cta_label: 'พิจารณาคำขอ'
    });
  }

  const sevRank = { CRITICAL: 0, WARN: 1, INFO: 2 };
  actionItems.sort((a, b) => (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9));

  const uniqueStaffList = Array.from(uniqueStaffMap.values());
  const rnTotal = uniqueStaffList.filter(s => s.staff_type === 'RN').length;
  const pnTotal = uniqueStaffList.filter(s => s.staff_type === 'PN').length;
  const onTimeRatePct = attCheckedShifts > 0 ? round1((attOnTimeShifts / attCheckedShifts) * 100) : null;
  const otSharePct = totalScheduledPay > 0 ? round1((otPay / totalScheduledPay) * 100) : 0;

  // Recent Audit Trail (latest 6 entries — เฉพาะ SUPER_ADMIN เท่านั้น)
  const rawAudits = (includeAudits && storage.getAuditLogs)
    ? storage.getAuditLogs(requestedUnitId !== 'ALL' ? requestedUnitId : null, 20)
    : [];
  const recentAudits = rawAudits
    .filter(a => !a.unit_id || allowedUnitSet.has(a.unit_id))
    .slice(0, 6)
    .map(a => ({
      log_id: a.log_id,
      action: a.action,
      actor: a.actor || 'ระบบ',
      unit_id: a.unit_id || '',
      detail: a.detail || '',
      created_at: a.created_at
    }));

  const monthlyTrend12m = buildMonthlyTrend12M(storage, monthStr, allowedUnitSet);
  const prevBucket = monthlyTrend12m.length >= 2 ? monthlyTrend12m[monthlyTrend12m.length - 2] : null;
  const currBucket = monthlyTrend12m.length >= 1 ? monthlyTrend12m[monthlyTrend12m.length - 1] : null;
  const prevTotalShifts = Number(prevBucket?.total_shifts || 0);
  const currTotalShifts = Number(currBucket?.total_shifts || 0);
  const shiftsChangePct = prevTotalShifts > 0
    ? round1(((currTotalShifts - prevTotalShifts) / prevTotalShifts) * 100)
    : null;
  const coverageDonut = buildCoverageDonutPayload({
    compliantSlots,
    warningSlots,
    deficitSlots,
    publishedUnits,
    draftUnits,
    emptyUnits
  });

  return {
    month: monthStr,
    today_date: todayDate,
    focus_date: focusDayIso,
    is_today_in_month: isTodayInMonth,
    unit_filter: requestedUnitId,
    available_units: scopedUnits.map(u => ({
      unit_id: u.unit_id,
      unit_code: u.unit_code || u.unit_id,
      unit_name: u.unit_name
    })),
    summary: {
      unit_count: targetUnits.length,
      total_beds: totalBeds,
      total_staff: uniqueStaffList.length,
      rn_count: rnTotal,
      pn_count: pnTotal,
      published_units: publishedUnits,
      draft_units: draftUnits,
      empty_units: emptyUnits,
      clean_units: cleanUnits,
      units_with_critical: unitsWithCritical,
      critical_count: totalCritical,
      warning_count: totalWarnings,
      today: {
        date: focusDayIso,
        rn_d: todayRnD,
        pn_d: todayPnD,
        rn_n: todayRnN,
        pn_n: todayPnN,
        total_d: todayRnD + todayPnD,
        total_n: todayRnN + todayPnN,
        missing_in_charge: todayMissingInCharge
      },
      actions: {
        pending_swaps: pendingSwaps.length,
        pending_booking: pendingBookingCount,
        pending_off: pendingOffCount,
        pending_swap_only: pendingSwapOnlyCount,
        forgot_scan_pending: attForgotPendingCount,
        total_urgent_count: pendingSwaps.length + attForgotPendingCount + totalCritical
      },
      payroll: {
        regular_pay: Math.round(regularPay),
        ot_pay: Math.round(otPay),
        ot_base_pay: Math.round(otBasePay),
        ot_shift_pay: Math.round(otShiftPay),
        in_charge_pay: Math.round(inChargePay),
        holiday_pay: Math.round(holidayPay),
        meal_pay: Math.round(mealPay),
        total_scheduled_pay: Math.round(totalScheduledPay),
        total_deducted_pay: Math.round(attDeductedPay),
        total_held_pay: Math.round(attHeldPay),
        total_net_pay: Math.round(attNetPay),
        total_hours: round1(totalHours),
        total_shifts: totalShifts,
        total_ot_shifts: totalOtShifts,
        ot_share_pct: otSharePct
      },
      attendance: {
        has_biometric_data: hasBiometricData,
        checked_shifts: attCheckedShifts,
        on_time_shifts: attOnTimeShifts,
        on_time_rate_pct: onTimeRatePct,
        late_shifts: attLateShifts,
        early_out_shifts: attEarlyOutShifts,
        late_and_early_shifts: attLateAndEarlyShifts,
        late_or_early_total: attLateShifts + attEarlyOutShifts + attLateAndEarlyShifts,
        forgot_scan_shifts: attForgotShifts,
        forgot_pending_count: attForgotPendingCount,
        verified_shifts: attVerifiedShifts,
        unscheduled_count: attUnscheduledCount
      }
    },
    wards,
    daily_trend: days.map(iso => dailyTrendMap[iso]),
    monthly_trend_12m: monthlyTrend12m,
    coverage_donut: coverageDonut,
    mom_delta: {
      prev_month: prevBucket?.month || '',
      prev_total_shifts: prevTotalShifts,
      current_total_shifts: currTotalShifts,
      shifts_change_pct: shiftsChangePct
    },
    action_items: actionItems.slice(0, 12),
    recent_audits: recentAudits,
    generated_at: new Date().toISOString()
  };
}

module.exports = {
  buildCommandDashboard
};
