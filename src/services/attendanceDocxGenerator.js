/**
 * Zero-Dependency Time Attendance & Net Payroll Reconciliation DOCX Generator (.docx)
 * สร้างรายงานตรวจสอบเวลาสแกนนิ้วและสรุปคำนวณรายได้สุทธิรายบุคคล (A4 แนวนอน, ฟอนต์ TH Sarabun New)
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

const MODE_LABELS = {
  TIERED_STEP: 'ขั้นบันไดตามนาทีสาย/ออกก่อน',
  PRO_RATA_MINUTE: 'หักตามสัดส่วนนาทีที่ขาดจริง',
  FLAT_PER_MINUTE: 'หักเหมาบาทต่อนาที',
  NONE: 'บันทึกสถิติ (หัวหน้าพิจารณาหักรายกะ)'
};

function fmtThaiShortDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '-';
  const [yearNum, monthNum, dayItem] = iso.slice(0, 10).split('-').map(Number);
  return `${String(dayItem).padStart(2, '0')}/${String(monthNum).padStart(2, '0')}/${yearNum + 543}`;
}

function generateAttendanceReconcileDocx({
  hospitalName = 'โรงพยาบาล',
  reconcile,
  generatedBy = 'หัวหน้าหอผู้ป่วย / การเงิน'
}) {
  const unit = reconcile.unit || {};
  const pol = reconcile.policy || {};
  const sum = reconcile.summary || {};
  const staffRows = reconcile.staff_summaries || [];
  const exceptions = (reconcile.shift_records || []).filter(r =>
    r.raw_status !== 'ON_TIME' && r.raw_status !== 'PENDING_IMPORT' && r.raw_status !== 'CROSS_CUTOFF_OUT'
  );

  const monthLabel = formatThaiMonth(reconcile.month);
  const modeLabel = MODE_LABELS[pol.late_deduction_mode] || pol.late_deduction_mode;
  const parts = [];

  // Header
  parts.push(
    wPara(wRun(hospitalName, { bold: true, sizePt: 18, color: '0F172A' }), { align: 'center', spaceAfter: 20 })
  );
  parts.push(
    wPara(
      wRun(`รายงานตรวจสอบเวลาสแกนนิ้วเปรียบเทียบตารางเวร และสรุปรายได้สุทธิ — ${unit.unit_name || unit.unit_id}`, {
        bold: true, sizePt: 15, color: '1E3A8A'
      }),
      { align: 'center', spaceAfter: 25 }
    )
  );
  parts.push(
    wPara(
      wRun(
        `ประจำเดือน ${monthLabel}  |  ช่วงข้อมูลสแกนถึง ${fmtThaiShortDate(reconcile.date_range?.effective_cutoff_date)}  |  `
        + `เกณฑ์ Master: ผ่อนผันสาย ${pol.grace_late_minutes} น. / ออกก่อน ${pol.grace_early_out_minutes} น. • ${modeLabel} • โควตาลืมสแกน ${pol.max_waived_forgot_per_month} ครั้ง/ด.`,
        { sizePt: 11, color: '475569' }
      ),
      { align: 'center', spaceAfter: 110, borderBottom: { sz: 8, color: '1E3A8A' } }
    )
  );

  // Section 1: KPI Summary
  parts.push(
    wPara(wRun('1. สรุปภาพรวมการลงเวลาและผลกระทบค่าตอบแทน (Attendance & Payroll Reconciliation Summary)', {
      bold: true, sizePt: 13.5, color: '0F172A'
    }), { spaceBefore: 40, spaceAfter: 50, keepNext: true })
  );

  const kpiW = [3910, 3910, 3910, 3908];
  const kpiCell = (title, val, sub, color, bg, w) => wCell(
    wPara(wRun(title, { bold: true, sizePt: 10.5, color: '475569' }), { spaceAfter: 16 })
    + wPara(wRun(val, { bold: true, sizePt: 15.5, color }), { spaceAfter: 16 })
    + wPara(wRun(sub, { sizePt: 10, color: '334155' }), { spaceAfter: 0 }),
    { widthTwips: w, shading: bg, padTop: 70, padBottom: 70, padLeft: 95, padRight: 95 }
  );

  const kpiRow = wRow(
    kpiCell(
      'สแกนครบตรงเวลา (On-Time)',
      `${fmtNum(sum.on_time_shifts)} กะ`,
      `ตรวจแล้ว ${fmtNum(sum.evaluated_shifts)} / ${fmtNum(sum.total_work_shifts)} กะ (จับคู่ SAP ${sum.matched_staff_count} คน)`,
      '15803D', 'F0FDF4', kpiW[0]
    )
    + kpiCell(
      'มาสาย / ออกก่อนเวลา',
      `${fmtNum((sum.late_shifts || 0) + (sum.early_out_shifts || 0) + (sum.late_and_early_shifts || 0))} กะ`,
      `มาสาย ${sum.late_shifts || 0} | ออกก่อน ${sum.early_out_shifts || 0} | ทั้งคู่ ${sum.late_and_early_shifts || 0}`,
      'B45309', 'FFFBEB', kpiW[1]
    )
    + kpiCell(
      'ลืมสแกน / ไม่พบสแกน (รอยืนยัน)',
      `${fmtNum((sum.missing_in_shifts || 0) + (sum.missing_out_shifts || 0) + (sum.no_scan_shifts || 0))} กะ`,
      `ลืมเข้า ${sum.missing_in_shifts || 0} | ลืมออก ${sum.missing_out_shifts || 0} | ไม่พบ ${sum.no_scan_shifts || 0} | รอยืนยัน ${sum.pending_review_count || 0}`,
      'B91C1C', 'FEF2F2', kpiW[2]
    )
    + kpiCell(
      'รายได้สุทธิผ่านการยืนยัน',
      fmtBaht(sum.net_verified_pay_total),
      `ตามตาราง ${fmtNum(sum.scheduled_pay_total)} บาท | ระงับ ${fmtNum(sum.held_pay_total)} บาท | หัก ${fmtNum(sum.deducted_pay_total)} บาท`,
      '1D4ED8', 'EFF6FF', kpiW[3]
    )
  );
  parts.push(wTable(kpiW, kpiRow));

  // Section 2: Per-Staff Payroll Table
  parts.push(
    wPara(wRun('2. ตารางสรุปเวลาสแกนนิ้วและคำนวณรายได้สุทธิรายบุคคล', {
      bold: true, sizePt: 13.5, color: '0F172A'
    }), { spaceBefore: 120, spaceAfter: 50, keepNext: true })
  );

  const stW = [1250, 2750, 750, 950, 950, 1200, 1250, 1650, 1550, 1550, 1788];
  const thCell = (txt, w, align = 'center') => wCell(
    wPara(wRun(txt, { bold: true, sizePt: 10.5, color: 'FFFFFF' }), { align, spaceAfter: 0 }),
    { widthTwips: w, shading: '1E3A8A', padTop: 60, padBottom: 60, padLeft: 60, padRight: 60 }
  );
  const tdCell = (txt, w, { align = 'left', bold = false, color = '0F172A', bg = null } = {}) => wCell(
    wPara(wRun(txt, { bold, sizePt: 10.5, color }), { align, spaceAfter: 0 }),
    { widthTwips: w, shading: bg, padTop: 48, padBottom: 48, padLeft: 60, padRight: 60 }
  );

  const stHeader = wRow(
    thCell('SAP ID', stW[0])
    + thCell('ชื่อ-สกุล', stW[1], 'left')
    + thCell('สาย', stW[2])
    + thCell('กะตรวจ', stW[3])
    + thCell('ตรงเวลา', stW[4])
    + thCell('สาย/ออกก่อน', stW[5])
    + thCell('ลืมสแกน (อนุโลม)', stW[6])
    + thCell('ยอดตามตาราง (บาท)', stW[7], 'right')
    + thCell('ยอดระงับ (บาท)', stW[8], 'right')
    + thCell('ยอดหัก (บาท)', stW[9], 'right')
    + thCell('รายได้สุทธิ (บาท)', stW[10], 'right'),
    { isHeader: true }
  );

  const stBodyRows = staffRows.map((st, idx) => {
    const bgColor = st.over_forgot_quota ? 'FEF2F2' : (idx % 2 === 1 ? 'F8FAFC' : null);
    const lateStr = (st.late_count + st.early_out_count) > 0
      ? `${st.late_count + st.early_out_count} (${st.late_minutes_total + st.early_out_minutes_total} น.)`
      : '-';
    const forgotStr = st.forgot_scan_total > 0
      ? `${st.forgot_scan_total} (${st.waived_forgot_count}/${pol.max_waived_forgot_per_month})`
      : '-';
    return wRow(
      tdCell(st.sap_id || '-', stW[0], { align: 'center', bg: bgColor })
      + tdCell(st.full_name || st.staff_id, stW[1], { bold: true, bg: bgColor })
      + tdCell(st.staff_type || '-', stW[2], { align: 'center', bg: bgColor })
      + tdCell(`${st.evaluated_shifts}/${st.total_work_shifts}`, stW[3], { align: 'center', bg: bgColor })
      + tdCell(String(st.on_time_count), stW[4], { align: 'center', color: '15803D', bg: bgColor })
      + tdCell(lateStr, stW[5], { align: 'center', color: lateStr === '-' ? '64748B' : 'B45309', bg: bgColor })
      + tdCell(forgotStr, stW[6], { align: 'center', bold: st.over_forgot_quota, color: st.over_forgot_quota ? 'B91C1C' : (forgotStr === '-' ? '64748B' : 'B45309'), bg: bgColor })
      + tdCell(fmtNum(st.scheduled_pay), stW[7], { align: 'right', bg: bgColor })
      + tdCell(st.held_pay > 0 ? fmtNum(st.held_pay) : '-', stW[8], { align: 'right', color: st.held_pay > 0 ? 'B45309' : '64748B', bg: bgColor })
      + tdCell(st.deducted_pay > 0 ? `-${fmtNum(st.deducted_pay)}` : '-', stW[9], { align: 'right', color: st.deducted_pay > 0 ? 'B91C1C' : '64748B', bg: bgColor })
      + tdCell(fmtNum(st.net_verified_pay), stW[10], { align: 'right', bold: true, color: '1E3A8A', bg: bgColor })
    );
  }).join('');

  const stFoot = wRow(
    tdCell(`รวมทั้งสิ้น (${staffRows.length} คน)`, stW[0] + stW[1] + stW[2], { bold: true, bg: 'E2E8F0', align: 'center' })
    + tdCell(`${sum.evaluated_shifts}/${sum.total_work_shifts}`, stW[3], { align: 'center', bold: true, bg: 'E2E8F0' })
    + tdCell(String(sum.on_time_shifts || 0), stW[4], { align: 'center', bold: true, color: '15803D', bg: 'E2E8F0' })
    + tdCell(String((sum.late_shifts || 0) + (sum.early_out_shifts || 0) + (sum.late_and_early_shifts || 0)), stW[5], { align: 'center', bold: true, bg: 'E2E8F0' })
    + tdCell(String((sum.missing_in_shifts || 0) + (sum.missing_out_shifts || 0) + (sum.no_scan_shifts || 0)), stW[6], { align: 'center', bold: true, bg: 'E2E8F0' })
    + tdCell(fmtNum(sum.scheduled_pay_total), stW[7], { align: 'right', bold: true, bg: 'E2E8F0' })
    + tdCell(fmtNum(sum.held_pay_total), stW[8], { align: 'right', bold: true, color: 'B45309', bg: 'E2E8F0' })
    + tdCell(sum.deducted_pay_total > 0 ? `-${fmtNum(sum.deducted_pay_total)}` : '0', stW[9], { align: 'right', bold: true, color: 'B91C1C', bg: 'E2E8F0' })
    + tdCell(fmtNum(sum.net_verified_pay_total), stW[10], { align: 'right', bold: true, color: '1E3A8A', bg: 'E2E8F0' })
  );

  // Merge first 3 cols in foot properly by creating 3 separate cells instead of spanned width
  const stFootSafe = wRow(
    tdCell('รวม', stW[0], { bold: true, bg: 'E2E8F0', align: 'center' })
    + tdCell(`รวมทั้งสิ้น ${staffRows.length} บุคลากร`, stW[1], { bold: true, bg: 'E2E8F0' })
    + tdCell('-', stW[2], { bold: true, bg: 'E2E8F0', align: 'center' })
    + tdCell(`${sum.evaluated_shifts}/${sum.total_work_shifts}`, stW[3], { align: 'center', bold: true, bg: 'E2E8F0' })
    + tdCell(String(sum.on_time_shifts || 0), stW[4], { align: 'center', bold: true, color: '15803D', bg: 'E2E8F0' })
    + tdCell(String((sum.late_shifts || 0) + (sum.early_out_shifts || 0) + (sum.late_and_early_shifts || 0)), stW[5], { align: 'center', bold: true, bg: 'E2E8F0' })
    + tdCell(String((sum.missing_in_shifts || 0) + (sum.missing_out_shifts || 0) + (sum.no_scan_shifts || 0)), stW[6], { align: 'center', bold: true, bg: 'E2E8F0' })
    + tdCell(fmtNum(sum.scheduled_pay_total), stW[7], { align: 'right', bold: true, bg: 'E2E8F0' })
    + tdCell(fmtNum(sum.held_pay_total), stW[8], { align: 'right', bold: true, color: 'B45309', bg: 'E2E8F0' })
    + tdCell(sum.deducted_pay_total > 0 ? `-${fmtNum(sum.deducted_pay_total)}` : '0', stW[9], { align: 'right', bold: true, color: 'B91C1C', bg: 'E2E8F0' })
    + tdCell(fmtNum(sum.net_verified_pay_total), stW[10], { align: 'right', bold: true, color: '1E3A8A', bg: 'E2E8F0' })
  );
  void stFoot;
  parts.push(wTable(stW, stHeader + stBodyRows + stFootSafe));

  // Section 3: Exceptions & Verifications (capped to 80 rows for clean print size)
  if (exceptions.length > 0) {
    parts.push(
      wPara(wRun(`3. รายละเอียดรายการผิดปกติและการรับรองเวลาโดยหัวหน้า (${exceptions.length} รายการ)`, {
        bold: true, sizePt: 13.5, color: '0F172A'
      }), { spaceBefore: 120, spaceAfter: 50, keepNext: true })
    );

    const exW = [1300, 2600, 900, 1550, 1550, 2100, 1450, 4188];
    const exHeader = wRow(
      thCell('วันที่', exW[0])
      + thCell('ชื่อ-สกุล (SAP)', exW[1], 'left')
      + thCell('กะ', exW[2])
      + thCell('สแกนเข้า', exW[3])
      + thCell('สแกนออก', exW[4])
      + thCell('สถานะ', exW[5])
      + thCell('ระงับ/หัก (บาท)', exW[6], 'right')
      + thCell('ผลการพิจารณา / หมายเหตุ Audit', exW[7], 'left'),
      { isHeader: true }
    );

    const exRows = exceptions.slice(0, 80).map((r, i) => {
      const bgColor = i % 2 === 1 ? 'F8FAFC' : null;
      const inTxt = r.check_in_at ? r.check_in_at.slice(11, 16) : 'ไม่พบสแกน';
      const outTxt = r.check_out_at ? r.check_out_at.slice(11, 16) : 'ไม่พบสแกน';
      const impact = r.deducted_pay > 0 ? `หัก ${fmtNum(r.deducted_pay)}` : (r.held_pay > 0 ? `ระงับ ${fmtNum(r.held_pay)}` : '0');
      const auditTxt = r.verification
        ? `${r.deduction_note} | โดย ${r.verification.verified_by} (${r.verification.reason || '-'})`
        : r.deduction_note;
      return wRow(
        tdCell(fmtThaiShortDate(r.work_date), exW[0], { align: 'center', bg: bgColor })
        + tdCell(`${r.full_name} (${r.sap_id || '-'})`, exW[1], { bg: bgColor })
        + tdCell(`${r.shift_code}${r.is_overtime ? ' OT' : ''}`, exW[2], { align: 'center', bold: true, bg: bgColor })
        + tdCell(inTxt, exW[3], { align: 'center', color: r.check_in_at ? '0F172A' : 'B91C1C', bg: bgColor })
        + tdCell(outTxt, exW[4], { align: 'center', color: r.check_out_at ? '0F172A' : 'B91C1C', bg: bgColor })
        + tdCell(r.status_label_th, exW[5], { align: 'center', color: r.effective_status === 'VERIFIED_APPROVED' ? '15803D' : 'B91C1C', bg: bgColor })
        + tdCell(impact, exW[6], { align: 'right', bold: true, color: r.deducted_pay > 0 ? 'B91C1C' : (r.held_pay > 0 ? 'B45309' : '15803D'), bg: bgColor })
        + tdCell(auditTxt || '-', exW[7], { bg: bgColor })
      );
    }).join('');
    parts.push(wTable(exW, exHeader + exRows));
  }

  // Signature block
  parts.push(
    wPara(wRun(`จัดทำรายงานเมื่อ ${formatThaiTimestamp()} โดย ${generatedBy}`, { sizePt: 10, color: '64748B' }), { spaceBefore: 120, spaceAfter: 60 })
  );
  const sigW = [5212, 5213, 5213];
  const sigCell = (roleTitle, w) => wCell(
    wPara(wRun('ลงชื่อ...................................................', { sizePt: 11 }), { align: 'center', spaceBefore: 120, spaceAfter: 25 })
    + wPara(wRun('(.........................................................)', { sizePt: 11 }), { align: 'center', spaceAfter: 20 })
    + wPara(wRun(roleTitle, { bold: true, sizePt: 11, color: '334155' }), { align: 'center', spaceAfter: 0 }),
    { widthTwips: w, padTop: 50, padBottom: 50, noBorder: true }
  );
  parts.push(wTable(sigW, wRow(
    sigCell('ผู้จัดทำ / เจ้าหน้าที่ตรวจสอบเวลา', sigW[0])
    + sigCell('หัวหน้าหอผู้ป่วย / ผู้ตรวจสอบรับรอง', sigW[1])
    + sigCell('หัวหน้ากลุ่มงานการพยาบาล / การเงินอนุมัติ', sigW[2])
  ), { noBorders: true }));

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${parts.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>
      <w:pgMar w:top="600" w:right="600" w:bottom="600" w:left="600" w:header="360" w:footer="360" w:gutter="0"/>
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
  generateAttendanceReconcileDocx
};
