/**
 * Zero-Dependency Native OOXML (.docx) Report Generator
 * สร้างไฟล์ Microsoft Word (.docx) มาตรฐาน OpenXML (WordprocessingML) ด้วย Node.js Built-in `zlib`
 * รองรับภาษาไทยสมบูรณ์ (TH Sarabun New), กระดาษ A4 แนวนอน, ตารางแยกสายวิชาชีพ RN/PN,
 * กล่องอ้างอิง Master อัตราค่าตอบแทน + สูตรคำนวณ และช่องลงนาม 3 ช่องมาตรฐานโรงพยาบาล
 */

const zlib = require('zlib');
const { THAI_UTC_OFFSET_MS, DUTY_ROLE_LABELS, SYSTEM_DEFAULTS } = require('../config/rosterPolicy');

const THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
];

// ==================== MINIMAL STANDARD ZIP WRITER (CRC32 + DEFLATE) ====================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let colVal = i;
    for (let k = 0; k < 8; k++) {
      colVal = (colVal & 1) ? (0xedb88320 ^ (colVal >>> 1)) : (colVal >>> 1);
    }
    table[i] = colVal >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function buildZipBuffer(entries) {
  const now = new Date();
  const { dosTime, dosDate } = getDosDateTime(now);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(String(entry.name), 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content), 'utf8');
    const crc = crc32(rawBuf);
    const compressedBuf = zlib.deflateRawSync(rawBuf, { level: 6 });

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);        // signature
    lfh.writeUInt16LE(20, 4);                // version needed (2.0)
    lfh.writeUInt16LE(0x0800, 6);            // general purpose flag (UTF-8)
    lfh.writeUInt16LE(8, 8);                 // compression method (8 = deflate)
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressedBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compressedBuf);

    // Central Directory File Header (46 bytes + name)
    const cdfh = Buffer.alloc(46);
    cdfh.writeUInt32LE(0x02014b50, 0);       // signature
    cdfh.writeUInt16LE(20, 4);               // version made by
    cdfh.writeUInt16LE(20, 6);               // version needed
    cdfh.writeUInt16LE(0x0800, 8);           // UTF-8 flag
    cdfh.writeUInt16LE(8, 10);               // deflate
    cdfh.writeUInt16LE(dosTime, 12);
    cdfh.writeUInt16LE(dosDate, 14);
    cdfh.writeUInt32LE(crc, 16);
    cdfh.writeUInt32LE(compressedBuf.length, 20);
    cdfh.writeUInt32LE(rawBuf.length, 24);
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt16LE(0, 30);               // extra length
    cdfh.writeUInt16LE(0, 32);               // comment length
    cdfh.writeUInt16LE(0, 34);               // disk number
    cdfh.writeUInt16LE(0, 36);               // internal attrs
    cdfh.writeUInt32LE(0, 38);               // external attrs
    cdfh.writeUInt32LE(offset, 42);          // relative offset of local header

    centralParts.push(cdfh, nameBuf);
    offset += lfh.length + nameBuf.length + compressedBuf.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);         // EOCD signature
  eocd.writeUInt16LE(0, 4);                  // disk number
  eocd.writeUInt16LE(0, 6);                  // start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

// ==================== XML & FORMATTING HELPERS ====================
function xmlEsc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmtNum(val) {
  const numVal = Number(val || 0);
  return Number.isFinite(numVal) ? numVal.toLocaleString('en-US') : '0';
}

function fmtBaht(val) {
  return `${fmtNum(Math.round(Number(val || 0)))} บาท`;
}

function formatThaiMonth(monthStr) {
  const [yStr, mStr] = String(monthStr || '').split('-');
  const yearNum = Number(yStr);
  const monthNum = Number(mStr);
  if (!yearNum || !monthNum || monthNum < 1 || monthNum > 12) return String(monthStr || '');
  return `${THAI_MONTHS[monthNum - 1]} พ.ศ. ${yearNum + 543}`;
}

function formatThaiTimestamp(date = new Date()) {
  const thaiMs = date.getTime() + THAI_UTC_OFFSET_MS;
  const dateObj = new Date(thaiMs);
  const dayPad = String(dateObj.getUTCDate()).padStart(2, '0');
  const monthPad = THAI_MONTHS[dateObj.getUTCMonth()];
  const yyyy = dateObj.getUTCFullYear() + 543;
  const hoursPad = String(dateObj.getUTCHours()).padStart(2, '0');
  const minuteVal = String(dateObj.getUTCMinutes()).padStart(2, '0');
  return `${dayPad} ${monthPad} ${yyyy} เวลา ${hoursPad}:${minuteVal} น.`;
}

function wRun(text, { bold = false, italic = false, sizePt = 13, color = '0F172A', font = 'TH Sarabun New' } = {}) {
  const halfPts = Math.round(sizePt * 2);
  const lines = String(text ?? '').split('\n');
  const rPr = `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>${bold ? '<w:b/><w:bCs/>' : ''}${italic ? '<w:i/><w:iCs/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${halfPts}"/><w:szCs w:val="${halfPts}"/></w:rPr>`;
  return lines.map((line, idx) => {
    const lineBreakXml = idx > 0 ? '<w:br/>' : '';
    return `<w:r>${rPr}${lineBreakXml}<w:t xml:space="preserve">${xmlEsc(line)}</w:t></w:r>`;
  }).join('');
}

function wPara(runsXml, { align = 'left', spaceBefore = 0, spaceAfter = 60, line = 240, shading = null, borderBottom = null, keepNext = false } = {}) {
  const justifyXml = align !== 'left' ? `<w:jc w:val="${align}"/>` : '';
  const shd = shading ? `<w:shd w:val="clear" w:color="auto" w:fill="${shading}"/>` : '';
  const pBdr = borderBottom
    ? `<w:pBdr><w:bottom w:val="single" w:sz="${borderBottom.sz || 8}" w:space="4" w:color="${borderBottom.color || '2563EB'}"/></w:pBdr>`
    : '';
  const keepNextXml = keepNext ? '<w:keepNext/>' : '';
  return `<w:p><w:pPr>${keepNextXml}${pBdr}${shd}<w:spacing w:before="${spaceBefore}" w:after="${spaceAfter}" w:line="${line}" w:lineRule="auto"/>${justifyXml}</w:pPr>${runsXml}</w:p>`;
}

function wCell(contentXml, {
  widthTwips,
  shading = null,
  colSpan = 1,
  vAlign = 'center',
  padTop = 65,
  padBottom = 65,
  padLeft = 80,
  padRight = 80,
  borders = null
} = {}) {
  const gridSpan = colSpan > 1 ? `<w:gridSpan w:val="${colSpan}"/>` : '';
  const shd = shading ? `<w:shd w:val="clear" w:color="auto" w:fill="${shading}"/>` : '';
  const tcBorders = borders
    ? `<w:tcBorders>${borders}</w:tcBorders>`
    : '';
  const tcMar = `<w:tcMar><w:top w:w="${padTop}" w:type="dxa"/><w:bottom w:w="${padBottom}" w:type="dxa"/><w:left w:w="${padLeft}" w:type="dxa"/><w:right w:w="${padRight}" w:type="dxa"/></w:tcMar>`;
  return `<w:tc><w:tcPr><w:tcW w:w="${widthTwips}" w:type="dxa"/>${gridSpan}${tcBorders}${shd}${tcMar}<w:vAlign w:val="${vAlign}"/></w:tcPr>${contentXml}</w:tc>`;
}

function wRow(cellsXml, { isHeader = false, cantSplit = true } = {}) {
  const trPr = `<w:trPr>${cantSplit ? '<w:cantSplit/>' : ''}${isHeader ? '<w:tblHeader/>' : ''}</w:trPr>`;
  return `<w:tr>${trPr}${cellsXml}</w:tr>`;
}

function wTable(colWidths, rowsXml, { borderColor = 'CBD5E1', borderSize = 4, noBorders = false } = {}) {
  const totalWidth = colWidths.reduce((a, b) => a + b, 0);
  const tblGrid = `<w:tblGrid>${colWidths.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
  const tblBorders = noBorders
    ? `<w:tblBorders>
        <w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>
      </w:tblBorders>`
    : `<w:tblBorders>
        <w:top w:val="single" w:sz="${borderSize}" w:space="0" w:color="${borderColor}"/>
        <w:left w:val="single" w:sz="${borderSize}" w:space="0" w:color="${borderColor}"/>
        <w:bottom w:val="single" w:sz="${borderSize}" w:space="0" w:color="${borderColor}"/>
        <w:right w:val="single" w:sz="${borderSize}" w:space="0" w:color="${borderColor}"/>
        <w:insideH w:val="single" w:sz="${borderSize}" w:space="0" w:color="${borderColor}"/>
        <w:insideV w:val="single" w:sz="${borderSize}" w:space="0" w:color="${borderColor}"/>
      </w:tblBorders>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/><w:tblLayout w:type="fixed"/>${tblBorders}</w:tblPr>${tblGrid}${rowsXml}</w:tbl>`;
}

// ==================== STATIC OOXML PARTS ====================
const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOCUMENT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="TH Sarabun New" w:hAnsi="TH Sarabun New" w:cs="TH Sarabun New"/>
        <w:sz w:val="26"/>
        <w:szCs w:val="26"/>
        <w:color w:val="0F172A"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="60" w:line="240" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
</w:styles>`;

// ==================== AGGREGATION HELPER ====================
function aggregateStats(items) {
  return items.reduce((acc, row) => {
    const staffItem = row.stat || {};
    acc.count += 1;
    acc.d += Number(staffItem.count_d || 0);
    acc.n += Number(staffItem.count_n || 0);
    acc.hol += Number(staffItem.count_holiday_work || 0);
    acc.ot += Number(staffItem.count_ot || 0);
    acc.ic += Number(staffItem.count_in_charge || 0);
    acc.hours += Number(staffItem.total_hours || 0);
    acc.icPay += Number(staffItem.in_charge_allowance || 0);
    acc.regPay += Number(staffItem.regular_allowance || 0);
    acc.holPay += Number(staffItem.holiday_allowance || 0);
    acc.otBasePay += Number(staffItem.ot_base_allowance ?? staffItem.ot_allowance ?? 0);
    acc.otShiftPay += Number(staffItem.ot_shift_allowance || 0);
    acc.otPay += Number(staffItem.ot_allowance || 0);
    acc.mealPay += Number(staffItem.meal_allowance || 0);
    acc.shiftTotalPay += Number(staffItem.shift_total_allowance ?? (Number(staffItem.total_allowance || 0) - Number(staffItem.meal_allowance || 0)));
    acc.totalPay += Number(staffItem.total_allowance || 0);
    return acc;
  }, {
    count: 0, d: 0, n: 0, hol: 0, ot: 0, ic: 0, hours: 0,
    icPay: 0, regPay: 0, holPay: 0, otBasePay: 0, otShiftPay: 0, otPay: 0,
    mealPay: 0, shiftTotalPay: 0, totalPay: 0
  });
}

// ==================== MAIN DOCX GENERATOR ====================
function generateShiftCompensationDocx({
  hospitalName = SYSTEM_DEFAULTS.HOSPITAL_NAME,
  unit = null,
  scope = 'unit',
  monthStr = '',
  staffList = [],
  staffStats = [],
  shifts = [],
  mealGroups = [],
  compensationPolicy = {},
  standardWorkdays = 0,
  standardMonthlyHours = 0,
  generatedBy = 'ระบบ Smart Nurse Roster',
  generatedAt = new Date()
}) {
  const statsMap = {};
  for (const s of (staffStats || [])) {
    if (s && s.staff_id) statsMap[s.staff_id] = s;
  }
  const mealGroupById = {};
  for (const g of (mealGroups || [])) {
    if (g && g.group_id) mealGroupById[g.group_id] = g;
  }

  const enrichedRows = (staffList || []).map(st => ({
    staff: st,
    stat: statsMap[st.staff_id] || {
      count_d: 0, count_n: 0, count_holiday_work: 0, count_ot: 0, count_in_charge: 0,
      total_hours: 0, in_charge_allowance: 0, regular_allowance: 0, holiday_allowance: 0,
      ot_base_allowance: 0, ot_shift_allowance: 0, ot_allowance: 0, meal_allowance: 0,
      shift_total_allowance: 0, total_allowance: 0
    }
  }));

  const rnRows = enrichedRows.filter(r => r.staff.staff_type === 'RN');
  const pnRows = enrichedRows.filter(r => r.staff.staff_type !== 'RN');
  const rnSum = aggregateStats(rnRows);
  const pnSum = aggregateStats(pnRows);
  const allSum = aggregateStats(enrichedRows);

  const unitLabel = scope === 'all'
    ? 'ทุกหอผู้ป่วย / แผนก (ทะเบียนกลางรวมทั้งโรงพยาบาล)'
    : `${unit?.unit_name || '-'}${unit?.unit_code ? ` (${unit.unit_code})` : ''}`;

  const thaiMonthLabel = formatThaiMonth(monthStr);
  const defComp = SYSTEM_DEFAULTS.DEFAULT_COMPENSATION_POLICY;
  const compPolicy = {
    rn_in_charge_rate: Number(compensationPolicy?.rn_in_charge_rate ?? defComp.rn_in_charge_rate),
    pn_in_charge_rate: Number(compensationPolicy?.pn_in_charge_rate ?? defComp.pn_in_charge_rate),
    ot_stack_shift_allowance: Boolean(compensationPolicy?.ot_stack_shift_allowance),
    holiday_pay_mode: compensationPolicy?.holiday_pay_mode === 'EXPLICIT_OT_ONLY' ? 'EXPLICIT_OT_ONLY' : defComp.holiday_pay_mode,
    ot_calc_mode: compensationPolicy?.ot_calc_mode === 'HOURLY_NET_EXCESS' ? 'HOURLY_NET_EXCESS' : (defComp.ot_calc_mode || 'SHIFT_FLAG'),
    std_hours_per_day: Number(compensationPolicy?.std_hours_per_day ?? defComp.std_hours_per_day)
  };
  const shiftD = (shifts || []).find(s => s.shift_code === 'D') || { rn_allowance_rate: 0, pn_allowance_rate: 0, rn_ot_rate: 0, pn_ot_rate: 0 };
  const shiftN = (shifts || []).find(s => s.shift_code === 'N') || { rn_allowance_rate: 0, pn_allowance_rate: 0, rn_ot_rate: 0, pn_ot_rate: 0 };

  // Usable page width for A4 Landscape (16838 twips) - 2*600 margins = 15638 twips
  const parts = [];

  // -------------------- HEADER --------------------
  parts.push(wPara(
    wRun(hospitalName, { bold: true, sizePt: 18, color: '0F172A' }),
    { align: 'center', spaceBefore: 0, spaceAfter: 20 }
  ));
  parts.push(wPara(
    wRun('รายงานสรุปข้อมูลการเข้ากะและค่าตอบแทนบุคลากรทางการพยาบาล (RN & PN)', { bold: true, sizePt: 16, color: '1E3A8A' }),
    { align: 'center', spaceBefore: 0, spaceAfter: 40 }
  ));
  parts.push(wPara(
    wRun(`หน่วยงาน: ${unitLabel}   |   ประจำเดือน: ${thaiMonthLabel}`, { bold: true, sizePt: 13.5, color: '334155' }),
    { align: 'center', spaceBefore: 0, spaceAfter: 20 }
  ));
  parts.push(wPara(
    wRun(
      `เกณฑ์ชั่วโมงทำงานมาตรฐานเดือนนี้: ${standardWorkdays} วันทำการ × ${compPolicy.std_hours_per_day} ชม. = ${fmtNum(standardMonthlyHours)} ชม.`
      + `   |   ออกรายงานเมื่อ: ${formatThaiTimestamp(generatedAt)}   |   ผู้จัดทำ: ${generatedBy}`,
      { sizePt: 11.5, color: '475569' }
    ),
    { align: 'center', spaceBefore: 0, spaceAfter: 120, borderBottom: { sz: 10, color: '2563EB' } }
  ));

  // -------------------- SECTION 1: EXECUTIVE SUMMARY KPI TABLE --------------------
  parts.push(wPara(
    wRun('ส่วนที่ 1: สรุปภาพรวมจำนวนเวร ชั่วโมงปฏิบัติงาน และค่าตอบแทนแยกตามสายวิชาชีพ', { bold: true, sizePt: 14, color: '1E3A8A' }),
    { spaceBefore: 80, spaceAfter: 60, keepNext: true }
  ));

  // 13 columns totaling 15638 twips
  const sumCols = [2238, 800, 820, 820, 880, 820, 820, 1100, 1280, 1400, 1620, 1340, 1700];
  const sumHeaders = [
    'สายวิชาชีพ', 'จำนวน\n(คน)', 'เวร D', 'เวร N', 'เวร\nวันหยุด', 'เวร OT', 'เวร ⭐\n(IC)',
    'ชั่วโมงรวม', 'ค่าหัวหน้าเวร\n(บาท)', 'ค่าผลัดปกติ\n(บาท)', 'ค่าวันหยุด/OT\n(บาท)', 'ค่าอาหาร\n(บาท)', 'ยอดรวมสุทธิ\n(บาท)'
  ];
  const sumHeaderRow = wRow(
    sumHeaders.map((h, i) => wCell(
      wPara(wRun(h, { bold: true, sizePt: 11.5, color: 'FFFFFF' }), { align: i === 0 ? 'left' : 'center', spaceAfter: 0 }),
      { widthTwips: sumCols[i], shading: '1E3A8A', padTop: 70, padBottom: 70 }
    )).join(''),
    { isHeader: true }
  );

  const makeSummaryRow = (label, agg, { shading = 'FFFFFF', labelColor = '0F172A', bold = false } = {}) => {
    const holAndOtPay = agg.holPay + agg.otPay;
    const vals = [
      { text: label, align: 'left', color: labelColor, bold: true },
      { text: fmtNum(agg.count), align: 'center' },
      { text: fmtNum(agg.d), align: 'center' },
      { text: fmtNum(agg.n), align: 'center' },
      { text: fmtNum(agg.hol), align: 'center' },
      { text: fmtNum(agg.ot), align: 'center' },
      { text: fmtNum(agg.ic), align: 'center' },
      { text: `${fmtNum(agg.hours)} ชม.`, align: 'right' },
      { text: fmtNum(agg.icPay), align: 'right' },
      { text: fmtNum(agg.regPay), align: 'right' },
      { text: fmtNum(holAndOtPay), align: 'right' },
      { text: fmtNum(agg.mealPay), align: 'right' },
      { text: fmtNum(agg.totalPay), align: 'right', bold: true, color: bold ? '065F46' : '0F172A' }
    ];
    return wRow(
      vals.map((v, i) => wCell(
        wPara(wRun(v.text, { bold: bold || Boolean(v.bold), sizePt: 12, color: v.color || '0F172A' }), { align: v.align, spaceAfter: 0 }),
        { widthTwips: sumCols[i], shading }
      )).join('')
    );
  };

  parts.push(wTable(sumCols, [
    sumHeaderRow,
    makeSummaryRow('พยาบาลวิชาชีพ (RN)', rnSum, { shading: 'FFFFFF', labelColor: '3730A3' }),
    makeSummaryRow('ผู้ช่วยพยาบาล (PN)', pnSum, { shading: 'F8FAFC', labelColor: '047857' }),
    makeSummaryRow('รวมทั้งสิ้น (RN + PN)', allSum, { shading: 'ECFDF5', labelColor: '065F46', bold: true })
  ].join('')));

  // -------------------- SECTION 2: INDIVIDUAL DETAIL TABLE --------------------
  parts.push(wPara(
    wRun(`ส่วนที่ 2: รายละเอียดการเข้ากะและค่าตอบแทนรายบุคคล (ทั้งหมด ${enrichedRows.length} คน)`, { bold: true, sizePt: 14, color: '1E3A8A' }),
    { spaceBefore: 160, spaceAfter: 60, keepNext: true }
  ));

  // 15 columns totaling 15638 twips
  const detCols = [520, 1140, 2678, 660, 560, 560, 660, 580, 580, 1020, 1080, 1260, 1660, 1140, 1540];
  const detHeaders = [
    'ลำดับ', 'SAP ID', 'ชื่อ – นามสกุล (ชื่อเล่น)', 'ระดับ',
    'เวร\nD', 'เวร\nN', 'เวร\nหยุด', 'เวร\nOT', 'เวร\n⭐',
    'ชั่วโมง\nรวม', 'หัวหน้าเวร\n(บาท)', 'ค่าผลัดปกติ\n(บาท)', 'ค่าหยุด/OT\n(บาท)', 'ค่าอาหาร\n(บาท)', 'รวมสุทธิ\n(บาท)'
  ];
  const detHeaderRow = wRow(
    detHeaders.map((h, i) => wCell(
      wPara(wRun(h, { bold: true, sizePt: 11, color: 'FFFFFF' }), { align: i === 2 ? 'left' : 'center', spaceAfter: 0 }),
      { widthTwips: detCols[i], shading: '1E3A8A', padTop: 60, padBottom: 60, padLeft: 55, padRight: 55 }
    )).join(''),
    { isHeader: true }
  );

  const detRowsXml = [detHeaderRow];

  const appendGroupSection = (groupTitle, groupColor, groupBg, rows, groupSum) => {
    if (rows.length === 0) return;
    detRowsXml.push(wRow(
      wCell(
        wPara(wRun(`${groupTitle} (${rows.length} คน)`, { bold: true, sizePt: 12, color: groupColor }), { spaceAfter: 0 }),
        { widthTwips: detCols.reduce((a, b) => a + b, 0), colSpan: detCols.length, shading: groupBg, padTop: 55, padBottom: 55 }
      )
    ));

    rows.forEach((item, idx) => {
      const staffRec = item.staff;
      const staffItem = item.stat;
      const sap = String(staffRec.employee_code || staffRec.sap_id || staffRec.staff_id || '-').trim();
      const nick = staffRec.nickname ? ` (${staffRec.nickname})` : '';
      const mealGrp = staffRec.meal_group_id ? mealGroupById[staffRec.meal_group_id] : null;
      const nameLine = `${staffRec.full_name || `${staffRec.prefix || ''}${staffRec.first_name || ''} ${staffRec.last_name || ''}`.trim()}${nick}`;
      const subNote = mealGrp && Number(mealGrp.day_rate) === 0 && Number(mealGrp.night_rate) === 0
        ? ' [ยกเว้นค่าอาหาร]'
        : '';

      const holAndOt = Number(staffItem.holiday_allowance || 0) + Number(staffItem.ot_allowance || 0);
      const otSub = (Number(staffItem.ot_shift_allowance || 0) > 0)
        ? `\n(OT ${fmtNum(staffItem.ot_base_allowance)} + ผลัด ${fmtNum(staffItem.ot_shift_allowance)})`
        : '';
      const rowBg = idx % 2 === 1 ? 'F8FAFC' : 'FFFFFF';

      const cells = [
        { text: String(idx + 1), align: 'center' },
        { text: sap, align: 'center', bold: true },
        { text: nameLine + subNote, align: 'left' },
        { text: staffRec.clinical_ladder || '-', align: 'center' },
        { text: fmtNum(staffItem.count_d), align: 'center' },
        { text: fmtNum(staffItem.count_n), align: 'center' },
        { text: fmtNum(staffItem.count_holiday_work), align: 'center' },
        { text: fmtNum(staffItem.count_ot), align: 'center' },
        { text: fmtNum(staffItem.count_in_charge), align: 'center' },
        { text: fmtNum(staffItem.total_hours), align: 'right' },
        { text: fmtNum(staffItem.in_charge_allowance), align: 'right' },
        { text: fmtNum(staffItem.regular_allowance), align: 'right' },
        { text: `${fmtNum(holAndOt)}${otSub}`, align: 'right', sizePt: otSub ? 10 : 11.5 },
        { text: fmtNum(staffItem.meal_allowance), align: 'right' },
        { text: fmtNum(staffItem.total_allowance), align: 'right', bold: true }
      ];

      detRowsXml.push(wRow(
        cells.map((c, ci) => wCell(
          wPara(wRun(c.text, { bold: Boolean(c.bold), sizePt: c.sizePt || 11.5, color: '0F172A' }), { align: c.align, spaceAfter: 0 }),
          { widthTwips: detCols[ci], shading: rowBg, padTop: 48, padBottom: 48, padLeft: 55, padRight: 55 }
        )).join('')
      ));
    });

    // Group subtotal row
    const subHolOt = groupSum.holPay + groupSum.otPay;
    detRowsXml.push(wRow(
      [
        wCell(
          wPara(wRun(`รวมย่อย — ${groupTitle} (${groupSum.count} คน)`, { bold: true, sizePt: 11.5, color: groupColor }), { align: 'right', spaceAfter: 0 }),
          { widthTwips: detCols[0] + detCols[1] + detCols[2] + detCols[3], colSpan: 4, shading: groupBg, padTop: 55, padBottom: 55 }
        ),
        wCell(wPara(wRun(fmtNum(groupSum.d), { bold: true, sizePt: 11.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[4], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(groupSum.n), { bold: true, sizePt: 11.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[5], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(groupSum.hol), { bold: true, sizePt: 11.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[6], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(groupSum.ot), { bold: true, sizePt: 11.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[7], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(groupSum.ic), { bold: true, sizePt: 11.5 }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[8], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(groupSum.hours), { bold: true, sizePt: 11.5 }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[9], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(groupSum.icPay), { bold: true, sizePt: 11.5 }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[10], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(groupSum.regPay), { bold: true, sizePt: 11.5 }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[11], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(subHolOt), { bold: true, sizePt: 11.5 }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[12], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(groupSum.mealPay), { bold: true, sizePt: 11.5 }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[13], shading: groupBg }),
        wCell(wPara(wRun(fmtNum(groupSum.totalPay), { bold: true, sizePt: 11.5, color: groupColor }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[14], shading: groupBg })
      ].join('')
    ));
  };

  if (enrichedRows.length === 0) {
    detRowsXml.push(wRow(
      wCell(
        wPara(wRun('ยังไม่มีข้อมูลบุคลากรในแผนก/รอบเดือนที่เลือก', { italic: true, sizePt: 12, color: '64748B' }), { align: 'center', spaceAfter: 0 }),
        { widthTwips: detCols.reduce((a, b) => a + b, 0), colSpan: detCols.length, padTop: 120, padBottom: 120 }
      )
    ));
  } else {
    appendGroupSection('กลุ่มพยาบาลวิชาชีพ (RN — Registered Nurse)', '3730A3', 'EEF2FF', rnRows, rnSum);
    appendGroupSection('กลุ่มผู้ช่วยพยาบาล (PN — Practical Nurse)', '047857', 'ECFDF5', pnRows, pnSum);

    // Grand total row
    const grandHolOt = allSum.holPay + allSum.otPay;
    detRowsXml.push(wRow(
      [
        wCell(
          wPara(wRun(`รวมทั้งสิ้นทั้งหมด (${allSum.count} คน)`, { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'right', spaceAfter: 0 }),
          { widthTwips: detCols[0] + detCols[1] + detCols[2] + detCols[3], colSpan: 4, shading: '0F172A', padTop: 70, padBottom: 70 }
        ),
        wCell(wPara(wRun(fmtNum(allSum.d), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[4], shading: '0F172A' }),
        wCell(wPara(wRun(fmtNum(allSum.n), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[5], shading: '0F172A' }),
        wCell(wPara(wRun(fmtNum(allSum.hol), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[6], shading: '0F172A' }),
        wCell(wPara(wRun(fmtNum(allSum.ot), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[7], shading: '0F172A' }),
        wCell(wPara(wRun(fmtNum(allSum.ic), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'center', spaceAfter: 0 }), { widthTwips: detCols[8], shading: '0F172A' }),
        wCell(wPara(wRun(fmtNum(allSum.hours), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[9], shading: '0F172A' }),
        wCell(wPara(wRun(fmtNum(allSum.icPay), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[10], shading: '0F172A' }),
        wCell(wPara(wRun(fmtNum(allSum.regPay), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[11], shading: '0F172A' }),
        wCell(wPara(wRun(fmtNum(grandHolOt), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[12], shading: '0F172A' }),
        wCell(wPara(wRun(fmtNum(allSum.mealPay), { bold: true, sizePt: 12, color: 'FFFFFF' }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[13], shading: '0F172A' }),
        wCell(wPara(wRun(`${fmtNum(allSum.totalPay)} บาท`, { bold: true, sizePt: 12, color: 'FDE047' }), { align: 'right', spaceAfter: 0 }), { widthTwips: detCols[14], shading: '0F172A' })
      ].join('')
    ));
  }

  parts.push(wTable(detCols, detRowsXml.join('')));

  // -------------------- SECTION 3: RATE MASTER & FORMULA REFERENCE BOX --------------------
  parts.push(wPara(
    wRun('ส่วนที่ 3: เกณฑ์อัตราค่าตอบแทน Master และสูตรการคำนวณอ้างอิงประจำงวด', { bold: true, sizePt: 13.5, color: '1E3A8A' }),
    { spaceBefore: 160, spaceAfter: 50, keepNext: true }
  ));

  const otCalcModeText = compPolicy.ot_calc_mode === 'HOURLY_NET_EXCESS'
    ? 'คิดตามชั่วโมงสุทธิเกินเกณฑ์มาตรฐาน ((ชั่วโมงรวม − ชั่วโมงขั้นต่ำสุทธิหลังหักวันลา) × เรต OT รายชั่วโมง)'
    : 'คิดตามป้ายเวร OT รายกะ 12 ชม. (รวมทั้ง OT ในกรอบอัตรากำลังวอร์ดและเวรเสริมพิเศษ)';
  const otRuleText = compPolicy.ot_stack_shift_allowance
    ? 'บวกค่าผลัดซ้ำเมื่อขึ้นเวร OT (ค่าเวร OT = ค่า OT พื้นฐาน + ค่าผลัดกะนั้น)'
    : 'จ่ายเฉพาะเรต OT รวม (ไม่บวกค่าผลัดซ้ำ)';
  const holRuleText = compPolicy.holiday_pay_mode === 'EXPLICIT_OT_ONLY'
    ? 'เวรปกติวันหยุดนักขัตฤกษ์คิดเป็นค่าผลัดปกติ (จ่าย OT เฉพาะช่องที่ระบุเป็นเวร OT)'
    : 'เวรปกติที่ขึ้นตรงวันหยุดราชการ/นักขัตฤกษ์ไทยคิดเรตพิเศษ/OT อัตโนมัติ';
  const mealListText = (mealGroups || []).filter(g => g.is_active !== false).length > 0
    ? (mealGroups || []).filter(g => g.is_active !== false)
      .map(g => `${g.group_name} (กะ D = ${fmtNum(g.day_rate)} บาท, กะ N = ${fmtNum(g.night_rate)} บาท)`).join('  |  ')
    : 'ไม่มีกลุ่มค่าอาหาร (0 บาท)';

  const refCols = [7819, 7819];
  const refRows = [
    wRow(
      wCell(
        wPara(wRun('อัตราค่าผลัดปกติ & ค่าล่วงเวลา OT (บาท/กะ 12 ชม.)', { bold: true, sizePt: 11.5, color: '0369A1' }), { spaceAfter: 20 })
        + wPara(wRun(`• พยาบาลวิชาชีพ (RN): กะ D ปกติ ${fmtNum(shiftD.rn_allowance_rate)} บาท / OT ${fmtNum(shiftD.rn_ot_rate)} บาท   |   กะ N ปกติ ${fmtNum(shiftN.rn_allowance_rate)} บาท / OT ${fmtNum(shiftN.rn_ot_rate)} บาท`, { sizePt: 11 }), { spaceAfter: 10 })
        + wPara(wRun(`• ผู้ช่วยพยาบาล (PN): กะ D ปกติ ${fmtNum(shiftD.pn_allowance_rate)} บาท / OT ${fmtNum(shiftD.pn_ot_rate)} บาท   |   กะ N ปกติ ${fmtNum(shiftN.pn_allowance_rate)} บาท / OT ${fmtNum(shiftN.pn_ot_rate)} บาท`, { sizePt: 11 }), { spaceAfter: 10 })
        + wPara(wRun(`• ค่า${DUTY_ROLE_LABELS.IN_CHARGE} (⭐): RN = ${fmtNum(compPolicy.rn_in_charge_rate)} บาท/เวร  |  PN = ${fmtNum(compPolicy.pn_in_charge_rate)} บาท/เวร`, { sizePt: 11 }), { spaceAfter: 0 }),
        { widthTwips: refCols[0], shading: 'F0F9FF', padTop: 80, padBottom: 80, padLeft: 110, padRight: 110 }
      )
      + wCell(
        wPara(wRun('นโยบายและสูตรการคำนวณสุทธิประจำเดือน', { bold: true, sizePt: 11.5, color: '0369A1' }), { spaceAfter: 20 })
        + wPara(wRun(`• วิธีคำนวณ OT: ${otCalcModeText}`, { sizePt: 11 }), { spaceAfter: 10 })
        + wPara(wRun(`• กฎบวกค่าผลัด OT: ${otRuleText}`, { sizePt: 11 }), { spaceAfter: 10 })
        + wPara(wRun(`• กฎวันหยุดไทย: ${holRuleText}`, { sizePt: 11 }), { spaceAfter: 10 })
        + wPara(wRun(`• กลุ่มค่าอาหาร: ${mealListText}`, { sizePt: 11 }), { spaceAfter: 0 }),
        { widthTwips: refCols[1], shading: 'F0F9FF', padTop: 80, padBottom: 80, padLeft: 110, padRight: 110 }
      )
    ),
    wRow(
      wCell(
        wPara(
          wRun('สูตรยอดรวมสุทธิรายบุคคล = ค่าหัวหน้าเวร (⭐) + ค่าผลัดปกติ + ค่าเวรวันหยุด + ค่าล่วงเวลา OT', { bold: true, sizePt: 11.5, color: '065F46' })
          + wRun(compPolicy.ot_stack_shift_allowance ? ' + ค่าผลัด OT' : '', { bold: true, sizePt: 11.5, color: '065F46' })
          + wRun(' + ค่าอาหาร (ตามกลุ่มบุคลากร)', { bold: true, sizePt: 11.5, color: '065F46' }),
          { align: 'center', spaceAfter: 0 }
        ),
        { widthTwips: refCols[0] + refCols[1], colSpan: 2, shading: 'ECFDF5', padTop: 65, padBottom: 65 }
      )
    )
  ].join('');
  parts.push(wTable(refCols, refRows, { borderColor: 'BAE6FD', borderSize: 4 }));

  // -------------------- SECTION 4: 3-COLUMN SIGNATURE BLOCK --------------------
  parts.push(wPara('', { spaceBefore: 140, spaceAfter: 40 }));
  const sigCols = [5213, 5213, 5212];
  const makeSigCell = (roleTitle, subTitle, width) => wCell(
    wPara(wRun('ลงชื่อ ....................................................................', { sizePt: 12 }), { align: 'center', spaceBefore: 160, spaceAfter: 20 })
    + wPara(wRun('( .................................................................... )', { sizePt: 12 }), { align: 'center', spaceAfter: 20 })
    + wPara(wRun(roleTitle, { bold: true, sizePt: 12, color: '0F172A' }), { align: 'center', spaceAfter: 10 })
    + wPara(wRun(subTitle, { sizePt: 11, color: '475569' }), { align: 'center', spaceAfter: 10 })
    + wPara(wRun('วันที่ ......... / ................... / .............', { sizePt: 11, color: '475569' }), { align: 'center', spaceAfter: 0 }),
    { widthTwips: width, padTop: 40, padBottom: 40 }
  );

  const sigTable = wTable(
    sigCols,
    wRow(
      makeSigCell('ผู้จัดทำรายงาน', 'หัวหน้าหอผู้ป่วย / ผู้จัดตารางเวร', sigCols[0])
      + makeSigCell('ผู้ตรวจสอบ', 'หัวหน้ากลุ่มงานการพยาบาล / งานบุคคล', sigCols[1])
      + makeSigCell('ผู้อนุมัติ', 'ผู้อำนวยการ / รองผู้อำนวยการฝ่ายการพยาบาล', sigCols[2])
    ),
    { noBorders: true }
  );
  parts.push(sigTable);

  // -------------------- ASSEMBLE WORD DOCUMENT XML --------------------
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${parts.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>
      <w:pgMar w:top="600" w:right="600" w:bottom="600" w:left="600" w:header="400" w:footer="400" w:gutter="0"/>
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
  generateShiftCompensationDocx,
  buildZipBuffer,
  xmlEsc,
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
};
