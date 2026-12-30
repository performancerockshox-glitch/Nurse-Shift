/**
 * Zero-Dependency Executive Strategic Workforce Planning DOCX Generator (.docx)
 * สร้างรายงานผู้บริหารโรงพยาบาลรัฐ (A4 แนวนอน, ฟอนต์ TH Sarabun New) ครบชุด:
 *  - ส่วนที่ 1: บทสรุปผู้บริหาร (Actual vs Required FTE, Gap, OT Break-Even)
 *  - ส่วนที่ 2: ตารางวิเคราะห์อัตรากำลังพล & OT Break-Even รายหอผู้ป่วย/แผนก
 *  - ส่วนที่ 3: ผลจำลองยุทธศาสตร์ 1–3 ปี และประมาณการงบประมาณ (What-If Simulator)
 *  - ส่วนที่ 4: ข้อเสนอแนะเชิงนโยบายและช่องลงนามอนุมัติกรอบอัตรากำลัง (3 ช่องมาตรฐาน รพ.รัฐ)
 */

const {
  buildZipBuffer,
  fmtNum,
  fmtBaht,
  formatThaiMonth,
  formatThaiTimestamp,
  wRun,
  wPara,
  wCell,
  wRow,
  wTable,
  CONTENT_TYPES_XML,
  ROOT_RELS_XML,
  DOCUMENT_RELS_XML,
  STYLES_XML
} = require('./docxReportGenerator');

const MODE_LABELS_TH = {
  SHIFT_BASED: 'เกณฑ์จัดเวรจริง 12 ชม. + Relief Factor',
  NHPPD_BASED: 'เกณฑ์ NHPPD / อัตราครองเตียง (สภาการพยาบาล & ก.พ.)',
  HYBRID_MAX: 'เกณฑ์ผสมเพื่อความปลอดภัยสูงสุด (Max of Shift & NHPPD)'
};

function fmtSigned(val) {
  const numVal = Number(val || 0);
  if (numVal > 0) return `+${numVal}`;
  return String(numVal);
}

function generateWorkforceExecutiveDocx({
  hospitalName = 'โรงพยาบาลรัฐ',
  analysis,
  simulation = null,
  generatedBy = 'ผู้บริหาร / หัวหน้ากลุ่มงานการพยาบาล'
}) {
  const org = analysis.organization_summary;
  const profile = analysis.profile;
  const units = analysis.units || [];
  const monthLabel = formatThaiMonth(analysis.month);
  const modeLabel = MODE_LABELS_TH[profile.calculation_mode] || profile.calculation_mode;

  // A4 Landscape usable width = 16838 - 1200 = 15638 twips
  const PAGE_W = 15638;
  const parts = [];

  // -------------------- HEADER --------------------
  parts.push(
    wPara(wRun(hospitalName, { bold: true, sizePt: 18, color: '0F172A' }), { align: 'center', spaceAfter: 20 })
  );
  parts.push(
    wPara(
      wRun('รายงานวิเคราะห์และวางแผนอัตรากำลังพลทางการพยาบาลเชิงยุทธศาสตร์ (Strategic Nursing Workforce Planning)', {
        bold: true, sizePt: 15, color: '1E3A8A'
      }),
      { align: 'center', spaceAfter: 30 }
    )
  );
  parts.push(
    wPara(
      wRun(`ฐานข้อมูลตารางเวรประจำเดือน ${monthLabel}  |  เกณฑ์หลัก: ${modeLabel}  |  จัดทำเมื่อ ${formatThaiTimestamp()}`, {
        sizePt: 11.5, color: '475569'
      }),
      { align: 'center', spaceAfter: 120, borderBottom: { sz: 8, color: '1E3A8A' } }
    )
  );

  // -------------------- SECTION 1: EXECUTIVE KPI SUMMARY --------------------
  parts.push(
    wPara(wRun('1. บทสรุปผู้บริหาร: ภาพรวมอัตรากำลังพลจริง เทียบเกณฑ์มาตรฐาน และจุดคุ้มทุน OT (Organization Scorecard)', {
      bold: true, sizePt: 13.5, color: '0F172A'
    }), { spaceBefore: 60, spaceAfter: 60, keepNext: true })
  );

  const kpiColW = [3910, 3910, 3910, 3908];
  const makeKpiCell = (title, mainVal, subText, accentHex, bgHex, width) => wCell(
    wPara(wRun(title, { bold: true, sizePt: 11, color: '475569' }), { spaceAfter: 20 })
    + wPara(wRun(mainVal, { bold: true, sizePt: 16, color: accentHex }), { spaceAfter: 20 })
    + wPara(wRun(subText, { sizePt: 10.5, color: '334155' }), { spaceAfter: 0 }),
    { widthTwips: width, shading: bgHex, padTop: 80, padBottom: 80, padLeft: 100, padRight: 100 }
  );

  const gapAccent = org.gap.total < -0.5 ? 'B91C1C' : (org.gap.total > 1 ? '15803D' : '0369A1');
  const kpiRowXml = wRow(
    makeKpiCell(
      'อัตรากำลังจริง (Active Staff)',
      `${fmtNum(org.actual_total)} คน`,
      `RN ${org.actual_rn} คน | PN ${org.actual_pn} คน | Float ${org.float_pool_count} คน\nสัดส่วน RN ${org.actual_rn_ratio_pct}% | พี่เลี้ยง ${org.mentor_ratio_pct}%`,
      '1E3A8A', 'EFF6FF', kpiColW[0]
    )
    + makeKpiCell(
      'กรอบที่ควรมีตามเกณฑ์ (Required FTE)',
      `${org.required_primary.total} FTE`,
      `RN ${org.required_primary.rn} | PN ${org.required_primary.pn} (${org.total_beds} เตียง)\nShift FTE: ${org.required_shift.total} | NHPPD FTE: ${org.required_nhppd.total}`,
      '0F766E', 'F0FDFA', kpiColW[1]
    )
    + makeKpiCell(
      'ส่วนต่างอัตรากำลัง (Manpower Gap)',
      `${fmtSigned(org.gap.total)} อัตรา`,
      `RN ${fmtSigned(org.gap.rn)} | PN ${fmtSigned(org.gap.pn)}\nสถานะ: ${org.status_label_th} (ขาด ${org.shortage_units_count} แผนก)`,
      gapAccent, org.gap.total < -0.5 ? 'FEF2F2' : 'F0FDF4', kpiColW[2]
    )
    + makeKpiCell(
      'ภาระ OT & จุดคุ้มทุนเปิดกรอบเพิ่ม',
      `${fmtNum(org.annual_ot_cost_total)} บ./ปี`,
      `OT ${org.monthly_ot_shifts} กะ/เดือน (${org.ot_dependency_pct}% | ≈ ${org.ot_equivalent_fte_total} FTE)\nคุ้มทุนเปิดกรอบ: RN ${org.break_even_rn_positions} | PN ${org.break_even_pn_positions} อัตรา`,
      'B45309', 'FFFBEB', kpiColW[3]
    )
  );
  parts.push(wTable(kpiColW, kpiRowXml, { borderColor: 'CBD5E1', borderSize: 6 }));

  // Reference Policy Box
  parts.push(
    wPara(
      wRun('เกณฑ์มาตรฐานอ้างอิงโรงพยาบาลรัฐ: ', { bold: true, sizePt: 11, color: '1E3A8A' })
      + wRun(
        `วันทำการสุทธิ ${profile.working_days_per_year} วัน/ปี (${fmtNum(profile.productive_hours_per_year)} ชม./ปี หรือ ${profile.productive_shifts_per_year} กะ 12 ชม./ปี)  •  Relief Factor ${profile.relief_factor_pct}%  •  BOR มาตรฐาน ${profile.default_bor_pct}%  •  ต้นทุนจ้างเฉลี่ย RN ${fmtNum(profile.rn_monthly_salary_cost)} บ./ด. | PN ${fmtNum(profile.pn_monthly_salary_cost)} บ./ด.`,
        { sizePt: 10.5, color: '334155' }
      ),
      { spaceBefore: 60, spaceAfter: 100, shading: 'F8FAFC' }
    )
  );

  // -------------------- SECTION 2: UNIT-BY-UNIT MANPOWER & OT BREAK-EVEN TABLE --------------------
  parts.push(
    wPara(wRun('2. ตารางวิเคราะห์อัตรากำลังพลจริง เทียบเกณฑ์มาตรฐาน และ OT Break-Even รายหอผู้ป่วย/แผนก', {
      bold: true, sizePt: 13.5, color: '0F172A'
    }), { spaceBefore: 60, spaceAfter: 60, keepNext: true })
  );

  // 11 columns summing to 15638 twips
  const uCols = [2350, 950, 1250, 1300, 1300, 1300, 1050, 1150, 1500, 1300, 2188];
  const uHeaders = [
    'หอผู้ป่วย / แผนก',
    'ประเภท / เตียง',
    'มีจริง\n(RN / PN)',
    'เกณฑ์ Shift\n(RN / PN)',
    'เกณฑ์ NHPPD\n(RN / PN)',
    'ส่วนต่าง Gap\n(RN / PN)',
    'RN:PN\nจริง/เป้า',
    'OT/เดือน\n(กะ / %)',
    'ค่า OT คาดการณ์\n(บาท/ปี)',
    'OT-Eq FTE\n(คุ้มทุนเพิ่ม)',
    'สถานะ & คำแนะนำ'
  ];

  const uHeaderRow = wRow(
    uHeaders.map((h, i) => wCell(
      wPara(wRun(h, { bold: true, sizePt: 10.5, color: 'FFFFFF' }), { align: 'center', spaceAfter: 0 }),
      { widthTwips: uCols[i], shading: '1E3A8A', padTop: 65, padBottom: 65, padLeft: 45, padRight: 45 }
    )).join(''),
    { isHeader: true }
  );

  const uBodyRows = units.map((u, idx) => {
    const rowBg = idx % 2 === 1 ? 'F8FAFC' : 'FFFFFF';
    const gapColor = u.gap.total < -0.5 ? 'B91C1C' : (u.gap.total > 1 ? '15803D' : '0F172A');
    const otColor = u.ot_metrics.is_burnout_risk ? 'B91C1C' : '0F172A';
    const adviceTxt = u.alerts.length > 0 ? u.alerts.slice(0, 2).join(' • ') : 'อัตรากำลังและภาระ OT อยู่ในเกณฑ์เหมาะสม';
    const cells = [
      wCell(
        wPara(wRun(u.unit_name, { bold: true, sizePt: 10.5 }), { spaceAfter: 0 })
        + wPara(wRun(`${u.unit_code} • กะ D:${u.min_rn_day}/${u.min_pn_day} N:${u.min_rn_night}/${u.min_pn_night}`, { sizePt: 9.5, color: '64748B' }), { spaceAfter: 0 }),
        { widthTwips: uCols[0], shading: rowBg, padLeft: 60, padRight: 45 }
      ),
      wCell(
        wPara(wRun(`${u.unit_type}\n${u.bed_or_room_count} เตียง`, { sizePt: 10 }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: uCols[1], shading: rowBg }
      ),
      wCell(
        wPara(wRun(`${u.actual_rn} / ${u.actual_pn}\n(รวม ${u.actual_total})`, { bold: true, sizePt: 10.5, color: '1E3A8A' }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: uCols[2], shading: rowBg }
      ),
      wCell(
        wPara(wRun(`${u.required_shift.rn} / ${u.required_shift.pn}\n(${u.required_shift.total})`, { sizePt: 10 }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: uCols[3], shading: rowBg }
      ),
      wCell(
        wPara(wRun(`${u.required_nhppd.rn} / ${u.required_nhppd.pn}\n(${u.required_nhppd.total})`, { sizePt: 10 }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: uCols[4], shading: rowBg }
      ),
      wCell(
        wPara(wRun(`${fmtSigned(u.gap.rn)} / ${fmtSigned(u.gap.pn)}\n(${fmtSigned(u.gap.total)})`, { bold: true, sizePt: 10.5, color: gapColor }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: uCols[5], shading: rowBg }
      ),
      wCell(
        wPara(wRun(`${u.actual_rn_ratio_pct}%\n(เป้า ${u.target_rn_ratio_pct}%)`, { sizePt: 10 }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: uCols[6], shading: rowBg }
      ),
      wCell(
        wPara(wRun(`${u.ot_metrics.monthly_ot_shifts} กะ\n(${u.ot_metrics.ot_dependency_pct}%)`, { bold: u.ot_metrics.is_burnout_risk, sizePt: 10, color: otColor }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: uCols[7], shading: rowBg }
      ),
      wCell(
        wPara(wRun(fmtNum(u.ot_metrics.annual_ot_cost_total), { bold: true, sizePt: 10.5 }), { align: 'right', spaceAfter: 0 }),
        { widthTwips: uCols[8], shading: rowBg }
      ),
      wCell(
        wPara(wRun(`${u.ot_metrics.ot_equivalent_fte_total} FTE\n(RN:${u.ot_metrics.break_even_rn_positions} PN:${u.ot_metrics.break_even_pn_positions})`, { sizePt: 9.5 }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: uCols[9], shading: rowBg }
      ),
      wCell(
        wPara(wRun(u.status_label_th, { bold: true, sizePt: 10, color: gapColor }), { spaceAfter: 10 })
        + wPara(wRun(adviceTxt, { sizePt: 9.5, color: '334155' }), { spaceAfter: 0 }),
        { widthTwips: uCols[10], shading: rowBg, padLeft: 55, padRight: 55 }
      )
    ];
    return wRow(cells.join(''));
  }).join('');

  const uTotalRow = wRow([
    wCell(wPara(wRun(`รวมทั้งองค์กร (${org.units_count} แผนก)`, { bold: true, sizePt: 10.5, color: '0F172A' }), { spaceAfter: 0 }), { widthTwips: uCols[0], shading: 'E2E8F0' }),
    wCell(wPara(wRun(`${org.total_beds} เตียง`, { bold: true, sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: uCols[1], shading: 'E2E8F0' }),
    wCell(wPara(wRun(`${org.actual_rn} / ${org.actual_pn}\n(${org.actual_total})`, { bold: true, sizePt: 10.5, color: '1E3A8A' }), { align: 'center', spaceAfter: 0 }), { widthTwips: uCols[2], shading: 'E2E8F0' }),
    wCell(wPara(wRun(`${org.required_shift.rn} / ${org.required_shift.pn}\n(${org.required_shift.total})`, { bold: true, sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: uCols[3], shading: 'E2E8F0' }),
    wCell(wPara(wRun(`${org.required_nhppd.rn} / ${org.required_nhppd.pn}\n(${org.required_nhppd.total})`, { bold: true, sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: uCols[4], shading: 'E2E8F0' }),
    wCell(wPara(wRun(`${fmtSigned(org.gap.rn)} / ${fmtSigned(org.gap.pn)}\n(${fmtSigned(org.gap.total)})`, { bold: true, sizePt: 10.5, color: gapAccent }), { align: 'center', spaceAfter: 0 }), { widthTwips: uCols[5], shading: 'E2E8F0' }),
    wCell(wPara(wRun(`RN ${org.actual_rn_ratio_pct}%`, { bold: true, sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: uCols[6], shading: 'E2E8F0' }),
    wCell(wPara(wRun(`${org.monthly_ot_shifts} กะ\n(${org.ot_dependency_pct}%)`, { bold: true, sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: uCols[7], shading: 'E2E8F0' }),
    wCell(wPara(wRun(fmtNum(org.annual_ot_cost_total), { bold: true, sizePt: 10.5 }), { align: 'right', spaceAfter: 0 }), { widthTwips: uCols[8], shading: 'E2E8F0' }),
    wCell(wPara(wRun(`${org.ot_equivalent_fte_total} FTE\n(RN:${org.break_even_rn_positions} PN:${org.break_even_pn_positions})`, { bold: true, sizePt: 9.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: uCols[9], shading: 'E2E8F0' }),
    wCell(wPara(wRun(org.status_label_th, { bold: true, sizePt: 10.5, color: gapAccent }), { spaceAfter: 0 }), { widthTwips: uCols[10], shading: 'E2E8F0' })
  ].join(''));

  parts.push(wTable(uCols, uHeaderRow + uBodyRows + uTotalRow, { borderColor: 'CBD5E1', borderSize: 4 }));

  // -------------------- SECTION 3: STRATEGIC WHAT-IF SIMULATION (1-3 YEARS) --------------------
  if (simulation) {
    const scenarioCfg = simulation.scenario;
    const hiringSum = simulation.hiring_summary;
    const budgetSum = simulation.budget_summary;
    const yRows = simulation.yearly_projections || [];

    parts.push(
      wPara(wRun(`3. ผลจำลองยุทธศาสตร์และประมาณการงบประมาณระยะ ${scenarioCfg.horizon_years} ปี: ${scenarioCfg.scenario_name}`, {
        bold: true, sizePt: 13.5, color: '0F172A'
      }), { spaceBefore: 140, spaceAfter: 50, keepNext: true })
    );

    parts.push(
      wPara(
        wRun('สมมติฐานแผนยุทธศาสตร์: ', { bold: true, sizePt: 11, color: '1E3A8A' })
        + wRun(
          `ขยายเตียง IPD +${scenarioCfg.add_ward_beds} เตียง  •  ขยายเตียง ICU +${scenarioCfg.add_icu_beds} เตียง (เตียงรวม ${simulation.baseline.total_beds} ➔ ${simulation.projected_target.total_beds} เตียง)  •  BOR เป้าหมาย ${scenarioCfg.target_bor_pct}%  •  ความซับซ้อน NHPPD ${fmtSigned(scenarioCfg.nhppd_uplift_pct)}%  •  เป้าลด OT ${scenarioCfg.target_ot_reduction_pct}%  •  คาดการณ์ Turnover ${scenarioCfg.expected_turnover_pct}%/ปี  •  เลื่อนขั้นเงินเดือน ${scenarioCfg.annual_salary_escalation_pct}%/ปี`,
          { sizePt: 10.5, color: '334155' }
        ),
        { spaceAfter: 70, shading: 'F0F9FF' }
      )
    );

    // 9 columns summing to 15638 twips
    const sCols = [1650, 1450, 1450, 1650, 1750, 1950, 1950, 1950, 1838];
    const sHeaders = [
      'ปีงบประมาณ',
      'ขอเปิดกรอบใหม่\n(RN / PN)',
      'รับทดแทนลาออก\n(RN / PN)',
      'รวมสรรหาทั้งสิ้น\n(RN / PN)',
      'กำลังพลสิ้นปี\n(RN / PN / รวม)',
      'งบเงินเดือนเพิ่ม\n(บาท/ปี)',
      'ประหยัดค่า OT\n(บาท/ปี)',
      'ค่า OT คงเหลือ\n(บาท/ปี)',
      'ผลกระทบงบสุทธิ\n(บาท/ปี)'
    ];
    const sHeaderRow = wRow(
      sHeaders.map((h, i) => wCell(
        wPara(wRun(h, { bold: true, sizePt: 10.5, color: 'FFFFFF' }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: sCols[i], shading: '0F766E', padTop: 65, padBottom: 65, padLeft: 45, padRight: 45 }
      )).join(''),
      { isHeader: true }
    );

    const sBodyRows = yRows.map((yr, idx) => {
      const bgColor = idx % 2 === 1 ? 'F8FAFC' : 'FFFFFF';
      const netColor = yr.net_budget_impact <= 0 ? '15803D' : 'B45309';
      return wRow([
        wCell(wPara(wRun(yr.phase_label, { bold: true, sizePt: 10.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[0], shading: bgColor }),
        wCell(wPara(wRun(`+${yr.new_positions_rn} / +${yr.new_positions_pn}\n(รวม +${yr.new_positions_total})`, { bold: true, sizePt: 10.5, color: '1E3A8A' }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[1], shading: bgColor }),
        wCell(wPara(wRun(`${yr.replacement_rn} / ${yr.replacement_pn}`, { sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[2], shading: bgColor }),
        wCell(wPara(wRun(`${yr.total_recruitment_rn} / ${yr.total_recruitment_pn}`, { bold: true, sizePt: 10.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[3], shading: bgColor }),
        wCell(wPara(wRun(`${yr.projected_headcount_rn} / ${yr.projected_headcount_pn} (${yr.projected_headcount_total})`, { sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[4], shading: bgColor }),
        wCell(wPara(wRun(fmtNum(yr.incremental_salary_budget), { sizePt: 10.5 }), { align: 'right', spaceAfter: 0 }), { widthTwips: sCols[5], shading: bgColor }),
        wCell(wPara(wRun(`-${fmtNum(yr.annual_ot_savings)}`, { bold: true, sizePt: 10.5, color: '15803D' }), { align: 'right', spaceAfter: 0 }), { widthTwips: sCols[6], shading: bgColor }),
        wCell(wPara(wRun(fmtNum(yr.projected_remaining_ot_cost), { sizePt: 10 }), { align: 'right', spaceAfter: 0 }), { widthTwips: sCols[7], shading: bgColor }),
        wCell(wPara(wRun(fmtNum(yr.net_budget_impact), { bold: true, sizePt: 10.5, color: netColor }), { align: 'right', spaceAfter: 0 }), { widthTwips: sCols[8], shading: bgColor })
      ].join(''));
    }).join('');

    const sTotalRow = wRow([
      wCell(wPara(wRun(`รวมตลอด ${scenarioCfg.horizon_years} ปี`, { bold: true, sizePt: 10.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[0], shading: 'E2E8F0' }),
      wCell(wPara(wRun(`+${hiringSum.net_new_rn} / +${hiringSum.net_new_pn}\n(รวม +${hiringSum.net_new_total})`, { bold: true, sizePt: 10.5, color: '1E3A8A' }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[1], shading: 'E2E8F0' }),
      wCell(wPara(wRun(`${hiringSum.replacement_rn_total} / ${hiringSum.replacement_pn_total}`, { bold: true, sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[2], shading: 'E2E8F0' }),
      wCell(wPara(wRun(`${hiringSum.grand_recruitment_rn} / ${hiringSum.grand_recruitment_pn}\n(รวม ${hiringSum.grand_recruitment_total})`, { bold: true, sizePt: 10.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[3], shading: 'E2E8F0' }),
      wCell(wPara(wRun(`เป้า ${simulation.projected_target.target_rn} / ${simulation.projected_target.target_pn}`, { bold: true, sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[4], shading: 'E2E8F0' }),
      wCell(wPara(wRun(fmtNum(budgetSum.total_incremental_salary), { bold: true, sizePt: 10.5 }), { align: 'right', spaceAfter: 0 }), { widthTwips: sCols[5], shading: 'E2E8F0' }),
      wCell(wPara(wRun(`-${fmtNum(budgetSum.total_ot_savings)}`, { bold: true, sizePt: 10.5, color: '15803D' }), { align: 'right', spaceAfter: 0 }), { widthTwips: sCols[6], shading: 'E2E8F0' }),
      wCell(wPara(wRun('-', { bold: true, sizePt: 10 }), { align: 'center', spaceAfter: 0 }), { widthTwips: sCols[7], shading: 'E2E8F0' }),
      wCell(wPara(wRun(fmtNum(budgetSum.total_net_budget_impact), { bold: true, sizePt: 10.5, color: budgetSum.total_net_budget_impact <= 0 ? '15803D' : 'B45309' }), { align: 'right', spaceAfter: 0 }), { widthTwips: sCols[8], shading: 'E2E8F0' })
    ].join(''));

    parts.push(wTable(sCols, sHeaderRow + sBodyRows + sTotalRow, { borderColor: 'CBD5E1', borderSize: 4 }));

    // -------------------- SECTION 4: STRATEGIC RECOMMENDATIONS --------------------
    parts.push(
      wPara(wRun('4. ข้อเสนอแนะเชิงนโยบายเพื่อนำเสนอคณะกรรมการบริหารโรงพยาบาล / ขออนุมัติกรอบอัตรากำลัง', {
        bold: true, sizePt: 13.5, color: '0F172A'
      }), { spaceBefore: 120, spaceAfter: 50, keepNext: true })
    );
    const recs = simulation.recommendations || [];
    for (let i = 0; i < recs.length; i++) {
      parts.push(
        wPara(
          wRun(`${i + 1}. `, { bold: true, sizePt: 11.5, color: '1E3A8A' })
          + wRun(recs[i], { sizePt: 11.5, color: '0F172A' }),
          { spaceAfter: 30 }
        )
      );
    }
    parts.push(
      wPara(
        wRun(`สรุปงบประมาณสุทธิเฉลี่ย: ${fmtBaht(budgetSum.avg_annual_net_budget)}/ปี (งบเงินเดือนบุคลากรใหม่รวม ${fmtBaht(budgetSum.total_incremental_salary)} หักค่า OT ที่ประหยัดได้ ${fmtBaht(budgetSum.total_ot_savings)})`, {
          bold: true, sizePt: 11.5, color: '0F766E'
        }),
        { spaceBefore: 30, spaceAfter: 140 }
      )
    );
  }

  // -------------------- SIGNATURES (3-COLUMN PUBLIC HOSPITAL STANDARD) --------------------
  const sigCols = [5212, 5212, PAGE_W - 10424];
  const makeSigCell = (roleHeader, roleSub, width) => wCell(
    wPara(wRun('ลงชื่อ ..........................................................', { sizePt: 12 }), { align: 'center', spaceAfter: 18 })
    + wPara(wRun('( .................................................................. )', { sizePt: 11.5, color: '475569' }), { align: 'center', spaceAfter: 18 })
    + wPara(wRun(roleHeader, { bold: true, sizePt: 12, color: '0F172A' }), { align: 'center', spaceAfter: 10 })
    + wPara(wRun(roleSub, { sizePt: 11, color: '475569' }), { align: 'center', spaceAfter: 10 })
    + wPara(wRun('วันที่ ......... / ................... / .............', { sizePt: 11, color: '475569' }), { align: 'center', spaceAfter: 0 }),
    { widthTwips: width, padTop: 50, padBottom: 40 }
  );

  parts.push(
    wTable(
      sigCols,
      wRow(
        makeSigCell('ผู้เสนอแผนอัตรากำลัง', `หัวหน้ากลุ่มงานการพยาบาล (${generatedBy})`, sigCols[0])
        + makeSigCell('ผู้ตรวจสอบและกลั่นกรอง', 'หัวหน้ากลุ่มงานทรัพยากรบุคคล / การเงินการคลัง', sigCols[1])
        + makeSigCell('ผู้อนุมัติ', 'ผู้อำนวยการโรงพยาบาล', sigCols[2])
      ),
      { noBorders: true }
    )
  );

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${parts.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>
      <w:pgMar w:top="560" w:right="560" w:bottom="560" w:left="560" w:header="360" w:footer="360" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: CONTENT_TYPES_XML },
    { name: '_rels/.rels', content: ROOT_RELS_XML },
    { name: 'word/_rels/document.xml.rels', content: DOCUMENT_RELS_XML },
    { name: 'word/styles.xml', content: STYLES_XML },
    { name: 'word/document.xml', content: documentXml }
  ]);
}

module.exports = {
  generateWorkforceExecutiveDocx
};
