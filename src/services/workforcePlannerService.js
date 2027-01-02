/**
 * Strategic Nursing Workforce Planning & FTE Calculator (Public Hospital Edition)
 * ระบบคำนวณและวางแผนอัตรากำลังพลทางการพยาบาลเชิงยุทธศาสตร์ (มาตรฐานโรงพยาบาลรัฐ / ก.พ. / สธ. / สภาการพยาบาล)
 *
 * ความสามารถหลัก:
 *  1. โหลดและบันทึกเกณฑ์ยุทธศาสตร์องค์กร (Public Hospital Strategy Profile) ผ่าน m_system_settings
 *  2. คำนวณอัตรากำลังจริง (Actual Active FTE) เทียบเกณฑ์ที่ควรมี (Required FTE) ทั้ง 2 โหมดมาตรฐาน:
 *     - Shift-Coverage + Relief Factor (เวร 12 ชม. D/N จากเกณฑ์ขั้นต่ำของแต่ละแผนก)
 *     - NHPPD / Acuity-Based (จำนวนเตียง × BOR × NHPPD × 365 ÷ ชั่วโมงทำงานสุทธิ/ปี)
 *  3. วิเคราะห์ Skill-Mix (RN:PN), โครงสร้าง Clinical Ladder (พี่เลี้ยง/ชำนาญการ), และทักษะเฉพาะทาง
 *  4. วิเคราะห์ OT Burnout & OT-to-FTE Break-Even (เปรียบเทียบค่า OT จริงต่อปี กับ ต้นทุนจ้างบุคลากรใหม่)
 *  5. Strategic What-If Simulator (จำลองแผนขยายเตียง/เปิด ICU/ปรับ BOR/ลด OT ระยะ 1–3 ปี พร้อมงบประมาณ)
 */

const {
  getMonthDays,
  evaluateUnitMonthRoster,
  resolveUnitMonthStaffBundle
} = require('./rosterValidator');
const { SETTING_KEYS, ALL_CLINICAL_LADDERS, SENIOR_CLINICAL_LADDERS, loadShiftHeadcountPolicy } = require('../config/rosterPolicy');
const { loadFairTierPolicy } = require('./fairTierPolicyService');
const { round1, round2, clampNum } = require('../utils/numberUtils');

const DEFAULT_UNIT_TYPE_STANDARDS = Object.freeze({
  WARD:  { nhppd: 5.5,  target_rn_ratio_pct: 65, default_bor_pct: 85, label_th: 'หอผู้ป่วยในทั่วไป (IPD Ward)' },
  ICU:   { nhppd: 14.0, target_rn_ratio_pct: 80, default_bor_pct: 85, label_th: 'หอผู้ป่วยวิกฤต (ICU / CCU)' },
  ER:    { nhppd: 6.5,  target_rn_ratio_pct: 75, default_bor_pct: 90, label_th: 'อุบัติเหตุ-ฉุกเฉิน (ER)' },
  OPD:   { nhppd: 4.5,  target_rn_ratio_pct: 60, default_bor_pct: 80, label_th: 'ผู้ป่วยนอก (OPD)' },
  OR:    { nhppd: 8.0,  target_rn_ratio_pct: 75, default_bor_pct: 80, label_th: 'ห้องผ่าตัด (OR)' },
  LR:    { nhppd: 8.5,  target_rn_ratio_pct: 75, default_bor_pct: 80, label_th: 'ห้องคลอด (LR)' },
  OTHER: { nhppd: 5.0,  target_rn_ratio_pct: 65, default_bor_pct: 80, label_th: 'หน่วยงานสนับสนุน/เฉพาะทาง' }
});

const DEFAULT_PUBLIC_HOSPITAL_PROFILE = Object.freeze({
  organization_type: 'PUBLIC_HOSPITAL',
  organization_label_th: 'โรงพยาบาลรัฐ (เกณฑ์ ก.พ. / สธ. / สภาการพยาบาล)',
  calculation_mode: 'SHIFT_BASED', // SHIFT_BASED | NHPPD_BASED | HYBRID_MAX
  working_days_per_year: 220,      // วันทำการสุทธิ/คน/ปี (หัก ส-อา, นักขัตฤกษ์, พักร้อน, ลาป่วย/อบรม)
  hours_per_working_day: 8,        // 8 ชม./วันทำการ = 1,760 ชม./ปี
  shift_hours: 12,                 // กะละ 12 ชม. (D / N)
  relief_factor_pct: 15,           // ค่าเผื่อการลา อบรม และทดแทน (%)
  default_bor_pct: 85,             // อัตราครองเตียงมาตรฐาน รพ.รัฐ (%)
  ot_burnout_threshold_pct: 15,    // แจ้งเตือนเมื่อชั่วโมง OT เกิน 15% ของชั่วโมงทำงานรวม
  mentor_min_ratio_pct: 30,        // สัดส่วนพี่เลี้ยง/ชำนาญการ (HEAD/N4/N3) ขั้นต่ำ (%)
  rn_monthly_salary_cost: 32000,   // ต้นทุนจ้าง RN ภาครัฐเฉลี่ย/เดือน (เงินเดือน + พ.ต.ส. + สวัสดิการ)
  pn_monthly_salary_cost: 18000,   // ต้นทุนจ้าง PN ภาครัฐเฉลี่ย/เดือน (พกส./ลูกจ้าง + สวัสดิการ)
  annual_salary_escalation_pct: 4, // อัตราเลื่อนขั้นเงินเดือนเฉลี่ย/ปี (%)
  unit_type_standards: DEFAULT_UNIT_TYPE_STANDARDS
});

const SENIOR_LADDERS = new Set(SENIOR_CLINICAL_LADDERS);

function normalizeWorkforceProfile(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const modeRaw = String(src.calculation_mode || DEFAULT_PUBLIC_HOSPITAL_PROFILE.calculation_mode).toUpperCase();
  const calculationMode = ['SHIFT_BASED', 'NHPPD_BASED', 'HYBRID_MAX'].includes(modeRaw)
    ? modeRaw
    : 'SHIFT_BASED';

  const standards = {};
  const srcStd = (src.unit_type_standards && typeof src.unit_type_standards === 'object')
    ? src.unit_type_standards
    : {};
  for (const [uType, def] of Object.entries(DEFAULT_UNIT_TYPE_STANDARDS)) {
    const overrideMeta = srcStd[uType] || {};
    standards[uType] = {
      nhppd: round2(clampNum(overrideMeta.nhppd, 1, 30, def.nhppd)),
      target_rn_ratio_pct: round1(clampNum(overrideMeta.target_rn_ratio_pct, 20, 100, def.target_rn_ratio_pct)),
      default_bor_pct: round1(clampNum(overrideMeta.default_bor_pct, 10, 120, def.default_bor_pct)),
      label_th: def.label_th
    };
  }

  const workingDays = Math.round(clampNum(src.working_days_per_year, 150, 300, DEFAULT_PUBLIC_HOSPITAL_PROFILE.working_days_per_year));
  const hoursPerDay = round1(clampNum(src.hours_per_working_day, 6, 12, DEFAULT_PUBLIC_HOSPITAL_PROFILE.hours_per_working_day));
  const shiftHours = round1(clampNum(src.shift_hours, 6, 16, DEFAULT_PUBLIC_HOSPITAL_PROFILE.shift_hours));

  return {
    organization_type: 'PUBLIC_HOSPITAL',
    organization_label_th: String(src.organization_label_th || DEFAULT_PUBLIC_HOSPITAL_PROFILE.organization_label_th).trim(),
    calculation_mode: calculationMode,
    working_days_per_year: workingDays,
    hours_per_working_day: hoursPerDay,
    productive_hours_per_year: round1(workingDays * hoursPerDay),
    productive_shifts_per_year: round1((workingDays * hoursPerDay) / shiftHours),
    shift_hours: shiftHours,
    relief_factor_pct: round1(clampNum(src.relief_factor_pct, 0, 50, DEFAULT_PUBLIC_HOSPITAL_PROFILE.relief_factor_pct)),
    default_bor_pct: round1(clampNum(src.default_bor_pct, 20, 120, DEFAULT_PUBLIC_HOSPITAL_PROFILE.default_bor_pct)),
    ot_burnout_threshold_pct: round1(clampNum(src.ot_burnout_threshold_pct, 5, 60, DEFAULT_PUBLIC_HOSPITAL_PROFILE.ot_burnout_threshold_pct)),
    mentor_min_ratio_pct: round1(clampNum(src.mentor_min_ratio_pct, 10, 80, DEFAULT_PUBLIC_HOSPITAL_PROFILE.mentor_min_ratio_pct)),
    rn_monthly_salary_cost: Math.round(clampNum(src.rn_monthly_salary_cost, 10000, 200000, DEFAULT_PUBLIC_HOSPITAL_PROFILE.rn_monthly_salary_cost)),
    pn_monthly_salary_cost: Math.round(clampNum(src.pn_monthly_salary_cost, 8000, 120000, DEFAULT_PUBLIC_HOSPITAL_PROFILE.pn_monthly_salary_cost)),
    annual_salary_escalation_pct: round1(clampNum(src.annual_salary_escalation_pct, 0, 15, DEFAULT_PUBLIC_HOSPITAL_PROFILE.annual_salary_escalation_pct)),
    unit_type_standards: standards
  };
}

function loadWorkforceProfile(storage) {
  try {
    const rawStr = storage.getSetting ? storage.getSetting(SETTING_KEYS.WORKFORCE_STRATEGY_PROFILE, '') : '';
    if (rawStr) {
      return normalizeWorkforceProfile(JSON.parse(rawStr));
    }
  } catch (e) {
    // Fallback to default public hospital profile
  }
  return normalizeWorkforceProfile(DEFAULT_PUBLIC_HOSPITAL_PROFILE);
}

function saveWorkforceProfile(storage, payload) {
  const normalized = normalizeWorkforceProfile(payload);
  if (storage.setSetting) {
    storage.setSetting(
      SETTING_KEYS.WORKFORCE_STRATEGY_PROFILE,
      JSON.stringify(normalized),
      'เกณฑ์การคำนวณอัตรากำลังพลเชิงยุทธศาสตร์ (โรงพยาบาลรัฐ / ก.พ. / สธ. / สภาการพยาบาล)'
    );
  }
  return normalized;
}

function selectRequiredByMode(shiftVal, nhppdVal, mode) {
  if (mode === 'NHPPD_BASED') return nhppdVal;
  if (mode === 'HYBRID_MAX') return Math.max(shiftVal, nhppdVal);
  return shiftVal;
}

function classifyManpowerStatus(actualTotal, requiredTotal) {
  if (requiredTotal <= 0) return { code: 'BALANCED', label_th: 'สมดุล' };
  const ratio = actualTotal / requiredTotal;
  if (ratio < 0.85) return { code: 'CRITICAL_SHORTAGE', label_th: 'ขาดแคลนวิกฤต' };
  if (ratio < 0.97) return { code: 'SHORTAGE', label_th: 'ขาดกำลังพล' };
  if (ratio <= 1.12) return { code: 'BALANCED', label_th: 'สมดุลตามเกณฑ์' };
  return { code: 'SURPLUS', label_th: 'เกินเกณฑ์ (เกลี่ยได้)' };
}

/**
 * คำนวณการวิเคราะห์อัตรากำลังพลจริง vs เกณฑ์ (Shift-Based & NHPPD) + OT Break-Even รายแผนกและรวมองค์กร
 */
function computeOrganizationWorkforceAnalysis({ storage, monthStr, profileOverride = null, unitFilterId = null }) {
  const baseProfile = loadWorkforceProfile(storage);
  const profile = profileOverride
    ? normalizeWorkforceProfile({ ...baseProfile, ...profileOverride })
    : baseProfile;

  const { days, lookbackStartIso } = getMonthDays(monthStr);
  const daysInMonth = days.length || 30;
  const annualizeFactor = 365 / daysInMonth;

  const allUnits = (storage.getUnits ? storage.getUnits() : []).filter(u => u.is_active !== false);
  const targetUnits = unitFilterId && unitFilterId !== 'ALL'
    ? allUnits.filter(u => u.unit_id === unitFilterId)
    : allUnits;

  const allActiveStaff = storage.getStaff ? storage.getStaff({ activeOnly: true }) : [];
  const inactiveStaff = storage.getStaff ? storage.getStaff({ status: 'INACTIVE' }) : [];
  const shiftMap = storage.getShiftMap ? storage.getShiftMap() : {};
  const quotaMap = storage.getMonthlyQuotasMap ? storage.getMonthlyQuotasMap(monthStr) : {};
  const holidayMap = storage.getHolidaysMap
    ? storage.getHolidaysMap({ startDate: days[0], endDate: days[days.length - 1], activeOnly: true })
    : {};
  const mealGroupMap = storage.getMealGroupsMap ? storage.getMealGroupsMap() : {};
  const compensationPolicy = storage.getCompensationPolicy ? storage.getCompensationPolicy() : {};
  const fairTierPolicy = loadFairTierPolicy(storage);

  const monthRosterAllUnits = storage.getRosterRange
    ? storage.getRosterRange({ startDate: lookbackStartIso, endDate: days[days.length - 1] })
    : [];

  const shiftD = shiftMap.D || { rn_ot_rate: 1600, pn_ot_rate: 1100, hours_count: 12 };
  const shiftN = shiftMap.N || { rn_ot_rate: 1600, pn_ot_rate: 1100, hours_count: 12 };
  const avgRnOtShiftCost = Math.round(((Number(shiftD.rn_ot_rate) || 1600) + (Number(shiftN.rn_ot_rate) || 1600)) / 2);
  const avgPnOtShiftCost = Math.round(((Number(shiftD.pn_ot_rate) || 1100) + (Number(shiftN.pn_ot_rate) || 1100)) / 2);

  const productiveHoursPerYear = profile.productive_hours_per_year || 1760;
  const shiftHours = profile.shift_hours || 12;
  const reliefMult = 1 + (profile.relief_factor_pct / 100);
  const annualRnSalaryCost = profile.rn_monthly_salary_cost * 12;
  const annualPnSalaryCost = profile.pn_monthly_salary_cost * 12;

  const unitReports = [];
  const orgSkillCounter = {};
  const orgLadderCounter = Object.fromEntries([...ALL_CLINICAL_LADDERS.map(k => [k, 0]), ['OTHER', 0]]);

  for (const st of allActiveStaff) {
    const ladder = String(st.clinical_ladder || 'OTHER').toUpperCase();
    if (Object.prototype.hasOwnProperty.call(orgLadderCounter, ladder)) {
      orgLadderCounter[ladder] += 1;
    } else {
      orgLadderCounter.OTHER += 1;
    }
    for (const sk of (st.skills || [])) {
      const k = String(sk || '').trim();
      if (!k) continue;
      orgSkillCounter[k] = (orgSkillCounter[k] || 0) + 1;
    }
  }

  for (const unit of targetUnits) {
    const uType = String(unit.unit_type || 'WARD').toUpperCase();
    const uStd = profile.unit_type_standards[uType] || profile.unit_type_standards.OTHER;
    const bedCount = Math.max(1, Number(unit.bed_or_room_count || 20));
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
    const rnList = unitStaff.filter(s => s.staff_type === 'RN');
    const pnList = unitStaff.filter(s => s.staff_type === 'PN');
    const floatCount = unitStaff.filter(s => s.is_float_pool).length;
    const seniorRnCount = rnList.filter(s => SENIOR_LADDERS.has(String(s.clinical_ladder || '').toUpperCase())).length;

    const dailyShiftQuotaMap = storage.getDailyShiftQuotasMap
      ? storage.getDailyShiftQuotasMap(unit.unit_id, days[0], days[days.length - 1])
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

    // 1) วิธี A: Shift-Coverage + Relief Factor (เวร 12 ชม.)
    const rnDailySlots = Math.max(0, Number(unit.min_rn_day || 0)) + Math.max(0, Number(unit.min_rn_night || 0));
    const pnDailySlots = Math.max(0, Number(unit.min_pn_day || 0)) + Math.max(0, Number(unit.min_pn_night || 0));
    const reqRnShiftFte = round1(((rnDailySlots * shiftHours * 365) / productiveHoursPerYear) * reliefMult);
    const reqPnShiftFte = round1(((pnDailySlots * shiftHours * 365) / productiveHoursPerYear) * reliefMult);
    const reqTotalShiftFte = round1(reqRnShiftFte + reqPnShiftFte);

    // 2) วิธี B: NHPPD / Acuity-Based (มาตรฐานสภาการพยาบาล & ก.พ.)
    const borPct = uStd.default_bor_pct || profile.default_bor_pct;
    const nhppd = uStd.nhppd;
    const targetRnRatioPct = uStd.target_rn_ratio_pct;
    const annualPatientDays = bedCount * (borPct / 100) * 365;
    const annualNursingHoursRequired = annualPatientDays * nhppd;
    const reqTotalNhppdFte = round1(annualNursingHoursRequired / productiveHoursPerYear);
    const reqRnNhppdFte = round1(reqTotalNhppdFte * (targetRnRatioPct / 100));
    const reqPnNhppdFte = round1(Math.max(0, reqTotalNhppdFte - reqRnNhppdFte));

    // เลือกเกณฑ์หลักตาม calculation_mode
    const reqRnFte = round1(selectRequiredByMode(reqRnShiftFte, reqRnNhppdFte, profile.calculation_mode));
    const reqPnFte = round1(selectRequiredByMode(reqPnShiftFte, reqPnNhppdFte, profile.calculation_mode));
    const reqTotalFte = round1(reqRnFte + reqPnFte);

    const actualRn = rnList.length;
    const actualPn = pnList.length;
    const actualTotal = actualRn + actualPn;

    const gapRn = round1(actualRn - reqRnFte);
    const gapPn = round1(actualPn - reqPnFte);
    const gapTotal = round1(actualTotal - reqTotalFte);
    const actualRnRatioPct = actualTotal > 0 ? round1((actualRn / actualTotal) * 100) : 0;
    const mentorRatioPct = actualRn > 0 ? round1((seniorRnCount / actualRn) * 100) : 0;

    // 3) OT Burnout & OT-to-FTE Break-Even จากข้อมูลตารางเวรจริงเดือนที่เลือก
    let monthlyWorkHours = 0;
    let monthlyOtShiftsRn = 0;
    let monthlyOtShiftsPn = 0;
    let monthlyOtPayRn = 0;
    let monthlyOtPayPn = 0;
    let monthlyLeaveDays = 0;
    let monthlyOffDays = 0;
    let monthlyTotalAllowance = 0;

    for (const stStat of (evalRes.staffStats || [])) {
      monthlyWorkHours += Number(stStat.total_hours || 0);
      monthlyTotalAllowance += Number(stStat.total_allowance || 0);
      monthlyOffDays += Number(stStat.count_off || 0);
      monthlyLeaveDays += Number(stStat.count_leave ?? (Number(stStat.count_vac || 0) + Number(stStat.count_sick || 0) + Number(stStat.count_trn || 0)));
      const otCount = Number(stStat.count_ot || 0);
      const otPay = Number(stStat.ot_allowance || 0) + Number(stStat.holiday_allowance || 0);
      if (stStat.staff_type === 'RN') {
        monthlyOtShiftsRn += otCount;
        monthlyOtPayRn += otPay;
      } else {
        monthlyOtShiftsPn += otCount;
        monthlyOtPayPn += otPay;
      }
    }

    const monthlyOtShifts = monthlyOtShiftsRn + monthlyOtShiftsPn;
    const monthlyOtHours = round1(monthlyOtShifts * shiftHours);
    const otDependencyPct = monthlyWorkHours > 0 ? round1((monthlyOtHours / monthlyWorkHours) * 100) : 0;

    const annualOtHoursRn = round1(monthlyOtShiftsRn * shiftHours * annualizeFactor);
    const annualOtHoursPn = round1(monthlyOtShiftsPn * shiftHours * annualizeFactor);
    const annualOtHoursTotal = round1(annualOtHoursRn + annualOtHoursPn);

    const annualOtCostRn = Math.round(monthlyOtPayRn * annualizeFactor);
    const annualOtCostPn = Math.round(monthlyOtPayPn * annualizeFactor);
    const annualOtCostTotal = annualOtCostRn + annualOtCostPn;

    const otEquivalentFteRn = round2(annualOtHoursRn / productiveHoursPerYear);
    const otEquivalentFtePn = round2(annualOtHoursPn / productiveHoursPerYear);
    const otEquivalentFteTotal = round2(otEquivalentFteRn + otEquivalentFtePn);

    // คุ้มทุนเปิดกรอบอัตรากำลังเพิ่มเมื่อค่า OT ต่อปี >= 85% ของต้นทุนจ้างประจำ 1 ตำแหน่ง หรือ OT-Eq FTE >= 0.8
    const breakEvenRnPositions = Math.floor(annualOtCostRn / Math.max(1, annualRnSalaryCost));
    const breakEvenPnPositions = Math.floor(annualOtCostPn / Math.max(1, annualPnSalaryCost));
    const recommendedHireRn = Math.max(0, Math.ceil(Math.max(0, -gapRn)), breakEvenRnPositions);
    const recommendedHirePn = Math.max(0, Math.ceil(Math.max(0, -gapPn)), breakEvenPnPositions);

    const statusObj = classifyManpowerStatus(actualTotal, reqTotalFte);
    const unitAlerts = [];
    if (gapRn < -0.5) unitAlerts.push(`ขาด RN ${Math.abs(gapRn)} อัตรา`);
    if (gapPn < -0.5) unitAlerts.push(`ขาด PN ${Math.abs(gapPn)} อัตรา`);
    if (otDependencyPct > profile.ot_burnout_threshold_pct) {
      unitAlerts.push(`OT สูง ${otDependencyPct}% (เกินเพดาน ${profile.ot_burnout_threshold_pct}%)`);
    }
    if (breakEvenRnPositions > 0 || breakEvenPnPositions > 0) {
      unitAlerts.push(`ค่า OT คุ้มทุนเปิดกรอบเพิ่ม RN ${breakEvenRnPositions} / PN ${breakEvenPnPositions} อัตรา`);
    }
    if (actualRn > 0 && mentorRatioPct < profile.mentor_min_ratio_pct) {
      unitAlerts.push(`พี่เลี้ยง/ชำนาญการ (HEAD/N4/N3) ต่ำ (${mentorRatioPct}%)`);
    }
    if (actualTotal > 0 && actualRnRatioPct < targetRnRatioPct - 5) {
      unitAlerts.push(`สัดส่วน RN (${actualRnRatioPct}%) ต่ำกว่าเกณฑ์ (${targetRnRatioPct}%)`);
    }

    const totalSchedSlots = actualTotal * daysInMonth;
    const observedLeaveRatePct = totalSchedSlots > 0 ? round1((monthlyLeaveDays / totalSchedSlots) * 100) : 0;

    unitReports.push({
      unit_id: unit.unit_id,
      unit_code: unit.unit_code,
      unit_name: unit.unit_name,
      unit_type: uType,
      unit_type_label: uStd.label_th,
      bed_or_room_count: bedCount,
      bor_pct: borPct,
      nhppd,
      target_rn_ratio_pct: targetRnRatioPct,
      min_rn_day: Number(unit.min_rn_day || 0),
      min_rn_night: Number(unit.min_rn_night || 0),
      min_pn_day: Number(unit.min_pn_day || 0),
      min_pn_night: Number(unit.min_pn_night || 0),
      actual_rn: actualRn,
      actual_pn: actualPn,
      actual_total: actualTotal,
      float_pool_count: floatCount,
      senior_rn_count: seniorRnCount,
      mentor_ratio_pct: mentorRatioPct,
      actual_rn_ratio_pct: actualRnRatioPct,
      required_shift: { rn: reqRnShiftFte, pn: reqPnShiftFte, total: reqTotalShiftFte },
      required_nhppd: { rn: reqRnNhppdFte, pn: reqPnNhppdFte, total: reqTotalNhppdFte },
      required_primary: { rn: reqRnFte, pn: reqPnFte, total: reqTotalFte },
      gap: { rn: gapRn, pn: gapPn, total: gapTotal },
      status_code: statusObj.code,
      status_label_th: statusObj.label_th,
      ot_metrics: {
        monthly_work_hours: round1(monthlyWorkHours),
        monthly_ot_shifts: monthlyOtShifts,
        monthly_ot_shifts_rn: monthlyOtShiftsRn,
        monthly_ot_shifts_pn: monthlyOtShiftsPn,
        monthly_ot_hours: monthlyOtHours,
        monthly_ot_pay_rn: Math.round(monthlyOtPayRn),
        monthly_ot_pay_pn: Math.round(monthlyOtPayPn),
        monthly_ot_pay_total: Math.round(monthlyOtPayRn + monthlyOtPayPn),
        monthly_total_allowance: Math.round(monthlyTotalAllowance),
        annual_ot_hours_total: annualOtHoursTotal,
        annual_ot_cost_rn: annualOtCostRn,
        annual_ot_cost_pn: annualOtCostPn,
        annual_ot_cost_total: annualOtCostTotal,
        ot_dependency_pct: otDependencyPct,
        ot_equivalent_fte_rn: otEquivalentFteRn,
        ot_equivalent_fte_pn: otEquivalentFtePn,
        ot_equivalent_fte_total: otEquivalentFteTotal,
        break_even_rn_positions: breakEvenRnPositions,
        break_even_pn_positions: breakEvenPnPositions,
        is_burnout_risk: otDependencyPct > profile.ot_burnout_threshold_pct
      },
      observed_leave_days: monthlyLeaveDays,
      observed_off_days: monthlyOffDays,
      observed_leave_rate_pct: observedLeaveRatePct,
      recommended_hire: {
        rn: recommendedHireRn,
        pn: recommendedHirePn,
        total: recommendedHireRn + recommendedHirePn
      },
      alerts: unitAlerts
    });
  }

  // สรุปรวมระดับองค์กร (Organization Totals)
  // หมายเหตุ: จำนวนบุคลากรจริงระดับองค์กรนับ Unique Active Staff (ไม่นับซ้ำคนอยู่หลาย Ward)
  const uniqueActiveRn = allActiveStaff.filter(s => s.staff_type === 'RN').length;
  const uniqueActivePn = allActiveStaff.filter(s => s.staff_type === 'PN').length;
  const uniqueActiveTotal = uniqueActiveRn + uniqueActivePn;
  const uniqueFloatPool = allActiveStaff.filter(s => s.is_float_pool).length;
  const uniqueSeniorRn = allActiveStaff.filter(
    s => s.staff_type === 'RN' && SENIOR_LADDERS.has(String(s.clinical_ladder || '').toUpperCase())
  ).length;

  const orgTotals = unitReports.reduce((acc, u) => {
    acc.total_beds += u.bed_or_room_count;
    acc.assigned_rn_sum += u.actual_rn;
    acc.assigned_pn_sum += u.actual_pn;
    acc.req_shift_rn = round1(acc.req_shift_rn + u.required_shift.rn);
    acc.req_shift_pn = round1(acc.req_shift_pn + u.required_shift.pn);
    acc.req_nhppd_rn = round1(acc.req_nhppd_rn + u.required_nhppd.rn);
    acc.req_nhppd_pn = round1(acc.req_nhppd_pn + u.required_nhppd.pn);
    acc.req_primary_rn = round1(acc.req_primary_rn + u.required_primary.rn);
    acc.req_primary_pn = round1(acc.req_primary_pn + u.required_primary.pn);
    acc.monthly_work_hours = round1(acc.monthly_work_hours + u.ot_metrics.monthly_work_hours);
    acc.monthly_ot_shifts += u.ot_metrics.monthly_ot_shifts;
    acc.monthly_ot_hours = round1(acc.monthly_ot_hours + u.ot_metrics.monthly_ot_hours);
    acc.monthly_ot_pay_total += u.ot_metrics.monthly_ot_pay_total;
    acc.monthly_total_allowance += u.ot_metrics.monthly_total_allowance;
    acc.annual_ot_hours_total = round1(acc.annual_ot_hours_total + u.ot_metrics.annual_ot_hours_total);
    acc.annual_ot_cost_rn += u.ot_metrics.annual_ot_cost_rn;
    acc.annual_ot_cost_pn += u.ot_metrics.annual_ot_cost_pn;
    acc.annual_ot_cost_total += u.ot_metrics.annual_ot_cost_total;
    acc.break_even_rn_positions += u.ot_metrics.break_even_rn_positions;
    acc.break_even_pn_positions += u.ot_metrics.break_even_pn_positions;
    if (u.status_code === 'CRITICAL_SHORTAGE' || u.status_code === 'SHORTAGE') acc.shortage_units_count += 1;
    if (u.ot_metrics.is_burnout_risk) acc.burnout_units_count += 1;
    return acc;
  }, {
    total_beds: 0,
    assigned_rn_sum: 0,
    assigned_pn_sum: 0,
    req_shift_rn: 0,
    req_shift_pn: 0,
    req_nhppd_rn: 0,
    req_nhppd_pn: 0,
    req_primary_rn: 0,
    req_primary_pn: 0,
    monthly_work_hours: 0,
    monthly_ot_shifts: 0,
    monthly_ot_hours: 0,
    monthly_ot_pay_total: 0,
    monthly_total_allowance: 0,
    annual_ot_hours_total: 0,
    annual_ot_cost_rn: 0,
    annual_ot_cost_pn: 0,
    annual_ot_cost_total: 0,
    break_even_rn_positions: 0,
    break_even_pn_positions: 0,
    shortage_units_count: 0,
    burnout_units_count: 0
  });

  const isFilteredSingleUnit = Boolean(unitFilterId && unitFilterId !== 'ALL' && unitReports.length === 1);
  const actualOrgRn = isFilteredSingleUnit ? unitReports[0].actual_rn : uniqueActiveRn;
  const actualOrgPn = isFilteredSingleUnit ? unitReports[0].actual_pn : uniqueActivePn;
  const actualOrgTotal = actualOrgRn + actualOrgPn;
  const reqPrimaryTotal = round1(orgTotals.req_primary_rn + orgTotals.req_primary_pn);
  const orgGapRn = round1(actualOrgRn - orgTotals.req_primary_rn);
  const orgGapPn = round1(actualOrgPn - orgTotals.req_primary_pn);
  const orgGapTotal = round1(actualOrgTotal - reqPrimaryTotal);
  const orgStatus = classifyManpowerStatus(actualOrgTotal, reqPrimaryTotal);
  const orgOtDepPct = orgTotals.monthly_work_hours > 0
    ? round1((orgTotals.monthly_ot_hours / orgTotals.monthly_work_hours) * 100)
    : 0;
  const orgOtEqFte = round2(orgTotals.annual_ot_hours_total / productiveHoursPerYear);
  const orgBreakEvenRn = Math.max(orgTotals.break_even_rn_positions, Math.floor(orgTotals.annual_ot_cost_rn / Math.max(1, annualRnSalaryCost)));
  const orgBreakEvenPn = Math.max(orgTotals.break_even_pn_positions, Math.floor(orgTotals.annual_ot_cost_pn / Math.max(1, annualPnSalaryCost)));
  const orgActualRnRatioPct = actualOrgTotal > 0 ? round1((actualOrgRn / actualOrgTotal) * 100) : 0;
  const orgMentorRatioPct = actualOrgRn > 0
    ? round1(((isFilteredSingleUnit ? unitReports[0].senior_rn_count : uniqueSeniorRn) / actualOrgRn) * 100)
    : 0;

  const topSkills = Object.entries(orgSkillCounter)
    .map(([skill_name, count]) => ({ skill_name, count }))
    .sort((a, b) => b.count - a.count || a.skill_name.localeCompare(b.skill_name, 'th'));

  return {
    month: monthStr,
    days_in_month: daysInMonth,
    unit_filter: unitFilterId || 'ALL',
    profile,
    ot_shift_reference_rates: {
      rn_ot_shift_cost: avgRnOtShiftCost,
      pn_ot_shift_cost: avgPnOtShiftCost
    },
    organization_summary: {
      units_count: unitReports.length,
      total_beds: orgTotals.total_beds,
      actual_rn: actualOrgRn,
      actual_pn: actualOrgPn,
      actual_total: actualOrgTotal,
      inactive_staff_count: inactiveStaff.length,
      float_pool_count: isFilteredSingleUnit ? unitReports[0].float_pool_count : uniqueFloatPool,
      actual_rn_ratio_pct: orgActualRnRatioPct,
      mentor_ratio_pct: orgMentorRatioPct,
      required_shift: {
        rn: orgTotals.req_shift_rn,
        pn: orgTotals.req_shift_pn,
        total: round1(orgTotals.req_shift_rn + orgTotals.req_shift_pn)
      },
      required_nhppd: {
        rn: orgTotals.req_nhppd_rn,
        pn: orgTotals.req_nhppd_pn,
        total: round1(orgTotals.req_nhppd_rn + orgTotals.req_nhppd_pn)
      },
      required_primary: {
        rn: orgTotals.req_primary_rn,
        pn: orgTotals.req_primary_pn,
        total: reqPrimaryTotal
      },
      gap: {
        rn: orgGapRn,
        pn: orgGapPn,
        total: orgGapTotal
      },
      status_code: orgStatus.code,
      status_label_th: orgStatus.label_th,
      shortage_units_count: orgTotals.shortage_units_count,
      burnout_units_count: orgTotals.burnout_units_count,
      monthly_work_hours: orgTotals.monthly_work_hours,
      monthly_ot_shifts: orgTotals.monthly_ot_shifts,
      monthly_ot_hours: orgTotals.monthly_ot_hours,
      monthly_ot_pay_total: orgTotals.monthly_ot_pay_total,
      monthly_total_allowance: orgTotals.monthly_total_allowance,
      annual_ot_hours_total: orgTotals.annual_ot_hours_total,
      annual_ot_cost_rn: orgTotals.annual_ot_cost_rn,
      annual_ot_cost_pn: orgTotals.annual_ot_cost_pn,
      annual_ot_cost_total: orgTotals.annual_ot_cost_total,
      ot_dependency_pct: orgOtDepPct,
      ot_equivalent_fte_total: orgOtEqFte,
      break_even_rn_positions: orgBreakEvenRn,
      break_even_pn_positions: orgBreakEvenPn,
      break_even_total_positions: orgBreakEvenRn + orgBreakEvenPn,
      annual_baseline_salary_est: (actualOrgRn * annualRnSalaryCost) + (actualOrgPn * annualPnSalaryCost)
    },
    ladder_distribution: orgLadderCounter,
    top_skills: topSkills,
    units: unitReports
  };
}

/**
 * Strategic What-If Simulator (จำลองแผนขยายเตียง/เปิด ICU/ปรับยุทธศาสตร์ 1–3 ปี พร้อมงบประมาณ)
 */
function runStrategicWhatIfSimulation({ analysis, scenario = {} }) {
  const profile = analysis.profile;
  const org = analysis.organization_summary;
  const productiveHoursPerYear = profile.productive_hours_per_year || 1760;

  const scenarioName = String(scenario.scenario_name || 'แผนยุทธศาสตร์อัตรากำลังพลโรงพยาบาลรัฐ 1–3 ปี').trim();
  const horizonYears = Math.round(clampNum(scenario.horizon_years, 1, 3, 3));
  const calcModeRaw = String(scenario.calculation_mode || profile.calculation_mode || 'SHIFT_BASED').toUpperCase();
  const calcMode = ['SHIFT_BASED', 'NHPPD_BASED', 'HYBRID_MAX'].includes(calcModeRaw) ? calcModeRaw : 'SHIFT_BASED';

  const addWardBeds = Math.round(clampNum(scenario.add_ward_beds, 0, 500, 0));
  const addIcuBeds = Math.round(clampNum(scenario.add_icu_beds, 0, 200, 0));
  const targetBorPct = round1(clampNum(scenario.target_bor_pct, 30, 120, profile.default_bor_pct));
  const nhppdUpliftPct = round1(clampNum(scenario.nhppd_uplift_pct, -20, 60, 0));
  const targetOtReductionPct = round1(clampNum(scenario.target_ot_reduction_pct, 0, 100, 50));
  const expectedTurnoverPct = round1(clampNum(scenario.expected_turnover_pct, 0, 30, 6));
  const rnSalaryMonthly = Math.round(clampNum(scenario.rn_salary_monthly, 10000, 200000, profile.rn_monthly_salary_cost));
  const pnSalaryMonthly = Math.round(clampNum(scenario.pn_salary_monthly, 8000, 120000, profile.pn_monthly_salary_cost));
  const escalationPct = round1(clampNum(scenario.annual_salary_escalation_pct, 0, 15, profile.annual_salary_escalation_pct));

  const wardStd = profile.unit_type_standards.WARD || DEFAULT_UNIT_TYPE_STANDARDS.WARD;
  const icuStd = profile.unit_type_standards.ICU || DEFAULT_UNIT_TYPE_STANDARDS.ICU;
  const upliftMult = 1 + (nhppdUpliftPct / 100);

  // 1) Baseline Required FTE ตามโหมดที่เลือก (รวมผลปรับ BOR และ NHPPD Uplift สำหรับเตียงเดิม)
  const borRatio = targetBorPct / Math.max(1, profile.default_bor_pct);
  const baseNhppdRnAdjusted = round1(org.required_nhppd.rn * borRatio * upliftMult);
  const baseNhppdPnAdjusted = round1(org.required_nhppd.pn * borRatio * upliftMult);
  const baseShiftRnAdjusted = round1(org.required_shift.rn * Math.max(1, upliftMult));
  const baseShiftPnAdjusted = round1(org.required_shift.pn * Math.max(1, upliftMult));

  const existingTargetRn = round1(selectRequiredByMode(baseShiftRnAdjusted, baseNhppdRnAdjusted, calcMode));
  const existingTargetPn = round1(selectRequiredByMode(baseShiftPnAdjusted, baseNhppdPnAdjusted, calcMode));

  // 2) Incremental FTE จากการขยายเตียง IPD Ward เพิ่ม
  const addWardHoursYear = addWardBeds * (targetBorPct / 100) * (wardStd.nhppd * upliftMult) * 365;
  const addWardTotalFte = round1(addWardHoursYear / productiveHoursPerYear);
  const addWardRnFte = round1(addWardTotalFte * (wardStd.target_rn_ratio_pct / 100));
  const addWardPnFte = round1(Math.max(0, addWardTotalFte - addWardRnFte));

  // 3) Incremental FTE จากการเปิด/ขยายเตียง ICU เพิ่ม
  const addIcuHoursYear = addIcuBeds * (targetBorPct / 100) * (icuStd.nhppd * upliftMult) * 365;
  const addIcuTotalFte = round1(addIcuHoursYear / productiveHoursPerYear);
  const addIcuRnFte = round1(addIcuTotalFte * (icuStd.target_rn_ratio_pct / 100));
  const addIcuPnFte = round1(Math.max(0, addIcuTotalFte - addIcuRnFte));

  // 4) Incremental FTE จากนโยบายลดการพึ่งพา OT (แปลงชั่วโมง OT ที่ลดลงกลับมาเป็น FTE)
  const otReduceFrac = targetOtReductionPct / 100;
  const otReplacedTotalFte = round1(org.ot_equivalent_fte_total * otReduceFrac);
  const otRnShare = org.annual_ot_cost_total > 0
    ? (org.annual_ot_cost_rn / org.annual_ot_cost_total)
    : (org.actual_rn_ratio_pct / 100 || 0.65);
  const otReplacedRnFte = round1(otReplacedTotalFte * otRnShare);
  const otReplacedPnFte = round1(Math.max(0, otReplacedTotalFte - otReplacedRnFte));

  const targetTotalRn = round1(existingTargetRn + addWardRnFte + addIcuRnFte + otReplacedRnFte);
  const targetTotalPn = round1(existingTargetPn + addWardPnFte + addIcuPnFte + otReplacedPnFte);
  const targetTotalAll = round1(targetTotalRn + targetTotalPn);

  const netNewRnNeeded = Math.max(0, Math.ceil(targetTotalRn - org.actual_rn));
  const netNewPnNeeded = Math.max(0, Math.ceil(targetTotalPn - org.actual_pn));
  const netNewTotalNeeded = netNewRnNeeded + netNewPnNeeded;

  // กระจายแผนการขออนุมัติกรอบอัตรากำลังและงบประมาณรายปี (ปีที่ 1 .. horizonYears)
  // โครงสร้างการทยอยรับ (Phasing): ปี 1 = 50% (หรือ 100% ถ้าระยะ 1 ปี), ปี 2 = 30% (หรือ 50%), ปี 3 = 20%
  const phaseWeights = horizonYears === 1
    ? [1]
    : (horizonYears === 2 ? [0.6, 0.4] : [0.5, 0.3, 0.2]);

  const annualOtBaseline = org.annual_ot_cost_total;
  const yearlyProjections = [];
  let cumNewRn = 0;
  let cumNewPn = 0;
  let totalReplacementRn = 0;
  let totalReplacementPn = 0;
  let totalIncrementalSalaryAllYears = 0;
  let totalOtSavingsAllYears = 0;
  let totalNetBudgetImpactAllYears = 0;

  for (let yIdx = 0; yIdx < horizonYears; yIdx++) {
    const yearNo = yIdx + 1;
    const isLast = yIdx === horizonYears - 1;
    const phaseWeight = phaseWeights[yIdx];

    const addRnThisYear = isLast
      ? Math.max(0, netNewRnNeeded - cumNewRn)
      : Math.round(netNewRnNeeded * phaseWeight);
    const addPnThisYear = isLast
      ? Math.max(0, netNewPnNeeded - cumNewPn)
      : Math.round(netNewPnNeeded * phaseWeight);

    cumNewRn += addRnThisYear;
    cumNewPn += addPnThisYear;

    const endHeadcountRn = org.actual_rn + cumNewRn;
    const endHeadcountPn = org.actual_pn + cumNewPn;
    const endHeadcountTotal = endHeadcountRn + endHeadcountPn;

    // อัตรารับทดแทนการลาออก/เกษียณ (Replacement Hiring)
    const replaceRn = Math.round(endHeadcountRn * (expectedTurnoverPct / 100));
    const replacePn = Math.round(endHeadcountPn * (expectedTurnoverPct / 100));
    totalReplacementRn += replaceRn;
    totalReplacementPn += replacePn;

    const escalationMult = Math.pow(1 + (escalationPct / 100), yIdx);
    const annualRnSalY = Math.round(rnSalaryMonthly * 12 * escalationMult);
    const annualPnSalY = Math.round(pnSalaryMonthly * 12 * escalationMult);

    const incrementalSalaryCost = (cumNewRn * annualRnSalY) + (cumNewPn * annualPnSalY);
    const progressRatio = netNewTotalNeeded > 0
      ? Math.min(1, (cumNewRn + cumNewPn) / netNewTotalNeeded)
      : 1;
    const annualOtSavings = Math.round(annualOtBaseline * otReduceFrac * progressRatio);
    const projectedRemainingOtCost = Math.max(0, annualOtBaseline - annualOtSavings);
    const netBudgetImpact = incrementalSalaryCost - annualOtSavings;

    totalIncrementalSalaryAllYears += incrementalSalaryCost;
    totalOtSavingsAllYears += annualOtSavings;
    totalNetBudgetImpactAllYears += netBudgetImpact;

    yearlyProjections.push({
      year_no: yearNo,
      phase_label: `ปีงบประมาณที่ ${yearNo}`,
      new_positions_rn: addRnThisYear,
      new_positions_pn: addPnThisYear,
      new_positions_total: addRnThisYear + addPnThisYear,
      replacement_rn: replaceRn,
      replacement_pn: replacePn,
      total_recruitment_rn: addRnThisYear + replaceRn,
      total_recruitment_pn: addPnThisYear + replacePn,
      cumulative_new_rn: cumNewRn,
      cumulative_new_pn: cumNewPn,
      projected_headcount_rn: endHeadcountRn,
      projected_headcount_pn: endHeadcountPn,
      projected_headcount_total: endHeadcountTotal,
      incremental_salary_budget: incrementalSalaryCost,
      annual_ot_savings: annualOtSavings,
      projected_remaining_ot_cost: projectedRemainingOtCost,
      net_budget_impact: netBudgetImpact
    });
  }

  // สร้างข้อเสนอแนะเชิงยุทธศาสตร์อัตโนมัติ (Executive Recommendations)
  const recommendations = [];
  if (netNewRnNeeded > 0 || netNewPnNeeded > 0) {
    recommendations.push(
      `เสนอขออนุมัติขยายกรอบอัตรากำลังรวม ${netNewTotalNeeded} อัตรา (RN ${netNewRnNeeded} อัตรา, PN ${netNewPnNeeded} อัตรา) ทยอยบรรจุภายใน ${horizonYears} ปีงบประมาณ`
    );
  } else {
    recommendations.push('กรอบอัตรากำลังรวมเพียงพอต่อแผนยุทธศาสตร์ที่จำลอง แนะนำเน้นการบริหาร Float Pool และพัฒนาทักษะเฉพาะทาง');
  }
  if (addIcuBeds > 0) {
    recommendations.push(
      `แผนเปิด/ขยายเตียง ICU เพิ่ม ${addIcuBeds} เตียง ต้องการ RN เฉพาะทางวิกฤตเพิ่มประมาณ ${Math.ceil(addIcuRnFte)} อัตรา (ควรส่งอบรมหลักสูตร ICU/ACLS ล่วงหน้า 6–12 เดือน)`
    );
  }
  if (totalReplacementRn + totalReplacementPn > 0) {
    recommendations.push(
      `วางแผนสรรหาทดแทนการลาออก/เกษียณ (${expectedTurnoverPct}%/ปี) เพิ่มอีก RN ${totalReplacementRn} อัตรา และ PN ${totalReplacementPn} อัตรา ตลอด ${horizonYears} ปี`
    );
  }
  if (totalOtSavingsAllYears > 0) {
    recommendations.push(
      `นโยบายลดการพึ่งพา OT ลง ${targetOtReductionPct}% คาดว่าจะช่วยประหยัดงบค่าล่วงเวลารวม ${totalOtSavingsAllYears.toLocaleString('en-US')} บาท ตลอด ${horizonYears} ปี พร้อมลดความเสี่ยง Burnout`
    );
  }
  if (org.burnout_units_count > 0) {
    recommendations.push(
      `เร่งจัดสรรกำลังพล/Float Pool เข้าช่วย ${org.burnout_units_count} แผนกที่มีภาระ OT เกินเกณฑ์ ${profile.ot_burnout_threshold_pct}% เป็นลำดับแรก`
    );
  }

  return {
    scenario: {
      scenario_name: scenarioName,
      horizon_years: horizonYears,
      calculation_mode: calcMode,
      add_ward_beds: addWardBeds,
      add_icu_beds: addIcuBeds,
      target_bor_pct: targetBorPct,
      nhppd_uplift_pct: nhppdUpliftPct,
      target_ot_reduction_pct: targetOtReductionPct,
      expected_turnover_pct: expectedTurnoverPct,
      rn_salary_monthly: rnSalaryMonthly,
      pn_salary_monthly: pnSalaryMonthly,
      annual_salary_escalation_pct: escalationPct
    },
    baseline: {
      total_beds: org.total_beds,
      actual_rn: org.actual_rn,
      actual_pn: org.actual_pn,
      actual_total: org.actual_total,
      annual_ot_cost_total: annualOtBaseline
    },
    projected_target: {
      total_beds: org.total_beds + addWardBeds + addIcuBeds,
      target_rn: targetTotalRn,
      target_pn: targetTotalPn,
      target_total: targetTotalAll,
      breakdown: {
        existing_adjusted: { rn: existingTargetRn, pn: existingTargetPn },
        from_ward_expansion: { rn: addWardRnFte, pn: addWardPnFte, total: addWardTotalFte },
        from_icu_expansion: { rn: addIcuRnFte, pn: addIcuPnFte, total: addIcuTotalFte },
        from_ot_reduction: { rn: otReplacedRnFte, pn: otReplacedPnFte, total: otReplacedTotalFte }
      }
    },
    hiring_summary: {
      net_new_rn: netNewRnNeeded,
      net_new_pn: netNewPnNeeded,
      net_new_total: netNewTotalNeeded,
      replacement_rn_total: totalReplacementRn,
      replacement_pn_total: totalReplacementPn,
      grand_recruitment_rn: netNewRnNeeded + totalReplacementRn,
      grand_recruitment_pn: netNewPnNeeded + totalReplacementPn,
      grand_recruitment_total: netNewTotalNeeded + totalReplacementRn + totalReplacementPn
    },
    budget_summary: {
      horizon_years: horizonYears,
      total_incremental_salary: totalIncrementalSalaryAllYears,
      total_ot_savings: totalOtSavingsAllYears,
      total_net_budget_impact: totalNetBudgetImpactAllYears,
      avg_annual_net_budget: Math.round(totalNetBudgetImpactAllYears / horizonYears)
    },
    yearly_projections: yearlyProjections,
    recommendations
  };
}

module.exports = {
  loadWorkforceProfile,
  saveWorkforceProfile,
  computeOrganizationWorkforceAnalysis,
  runStrategicWhatIfSimulation
};
