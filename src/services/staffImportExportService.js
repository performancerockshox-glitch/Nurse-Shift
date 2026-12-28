/**
 * Staff Directory Import / Export & Excel Template Service (Zero-Dependency)
 * - สร้างไฟล์ Excel (.xlsx) มาตรฐาน OOXML แท้ด้วย built-in zlib ผ่าน buildZipBuffer (ไม่ต้องติดตั้งแพ็กเกจเพิ่ม)
 * - รองรับทั้ง .xlsx และ .csv (UTF-8 BOM เปิดภาษาไทยใน Excel ไม่เพี้ยน)
 * - ปลอดภัย PDPA/Security: ไฟล์ Export ไม่ส่งออกรหัสผ่านหรือ PIN Hash และบังคับตรวจสิทธิ์ RBAC/In-Charge ตอน Import
 */

const { DUTY_ROLE_LABELS, RBAC_ROLES, RULES } = require('../config/rosterPolicy');
const { buildZipBuffer, xmlEsc } = require('./docxReportGenerator');
const { parseXlsxRows, parseCsvLine } = require('./attendanceService');

const STAFF_COLUMNS = Object.freeze([
  { key: 'staff_id', header: 'staff_id (รหัสระบบ)', width: 14, required: false, note: 'เว้นว่างได้เมื่อเพิ่มบุคลากรใหม่ ระบบจะรันรหัส RN-xxx / PN-xxx ให้อัตโนมัติ' },
  { key: 'employee_code', header: 'employee_code (รหัสพนักงาน)', width: 18, required: false, note: 'คีย์หลักสำหรับจับคู่อัปเดตคนเดิม (เช่น SAP ID หรือ EMP-001)' },
  { key: 'sap_id', header: 'sap_id (รหัสสแกนนิ้ว)', width: 16, required: false, note: 'รหัสตรงกับเครื่องสแกนนิ้วของโรงพยาบาล (ถ้ามี)' },
  { key: 'prefix', header: 'prefix (คำนำหน้า)', width: 13, required: false, note: 'เช่น พว., ผช., นาย, นาง, นางสาว (เว้นว่างจะใส่ตาม RN/PN)' },
  { key: 'first_name', header: 'first_name (ชื่อ)*', width: 18, required: true, note: 'จำเป็นต้องระบุ (ภาษาไทยหรืออังกฤษ)' },
  { key: 'last_name', header: 'last_name (นามสกุล)*', width: 20, required: true, note: 'จำเป็นต้องระบุ' },
  { key: 'nickname', header: 'nickname (ชื่อเล่น)', width: 14, required: false, note: 'ชื่อเล่นสำหรับแสดงย่อบนตารางเวร' },
  { key: 'staff_type', header: 'staff_type (RN/PN)*', width: 15, required: true, note: 'ระบุ RN (พยาบาลวิชาชีพ) หรือ PN (ผู้ช่วยพยาบาล)' },
  { key: 'clinical_ladder', header: 'clinical_ladder (ระดับ)', width: 16, required: false, note: 'เช่น HEAD, N1, N2, N3, N4, PN1, PN2' },
  { key: 'license_no', header: 'license_no (เลขใบประกอบ RN)', width: 22, required: false, note: 'เลขใบอนุญาตประกอบวิชาชีพสภาการพยาบาล (เฉพาะ RN)' },
  { key: 'license_expiry_date', header: 'license_expiry_date (หมดอายุ)', width: 18, required: false, note: 'รูปแบบ YYYY-MM-DD (เช่น 2029-12-31)' },
  { key: 'primary_unit_code', header: 'primary_unit_code (รหัส/ชื่อแผนก)', width: 22, required: false, note: 'ใส่รหัสแผนก (unit_code), unit_id หรือชื่อแผนกตามชีต "คู่มือและรหัสแผนก"' },
  { key: 'phone', header: 'phone (เบอร์โทร)', width: 16, required: false, note: 'หมายเลขโทรศัพท์ติดต่อ' },
  { key: 'skills', header: 'skills (ทักษะ คั่นด้วย ,)', width: 28, required: false, note: 'เช่น In-Charge, ACLS, Bedside RN (คั่นด้วยเครื่องหมายจุลภาค)' },
  { key: 'is_in_charge', header: 'is_in_charge (หัวหน้าเวร 1/0)', width: 16, required: false, note: 'ระบุ 1 หรือ ใช่ ได้เฉพาะ RN เท่านั้น (PN ต้องเป็น 0)' },
  { key: 'is_float_pool', header: 'is_float_pool (พูลกลาง 1/0)', width: 15, required: false, note: 'ระบุ 1 หากเป็นบุคลากรพูลกลางช่วยได้หลายวอร์ด' },
  { key: 'base_off_quota', header: 'base_off_quota (โควตาหยุด)', width: 16, required: false, note: 'ตัวเลข 0–31 (เว้นว่างเพื่อใช้ค่ามาตรฐานแผนก)' },
  { key: 'username', header: 'username (ชื่อผู้ใช้)', width: 18, required: false, note: 'ชื่อล็อกอินเข้าระบบ (เว้นว่างจะใช้รหัสพนักงานอัตโนมัติ)' },
  { key: 'rbac_role', header: 'rbac_role (สิทธิ์ระบบ)', width: 16, required: false, note: 'RN, PN, HEAD_NURSE หรือ ADMIN (ขึ้นอยู่กับสิทธิ์ผู้นำเข้า)' },
  { key: 'initial_pin', header: 'initial_pin (PIN เริ่มต้น)', width: 16, required: false, note: 'PIN 4–6 หลักสำหรับคนใหม่ (เว้นว่างตอนอัปเดตจะคง PIN เดิมไว้)' },
  { key: 'status', header: 'status (ACTIVE/INACTIVE)', width: 16, required: false, note: 'ACTIVE (ใช้งาน) หรือ INACTIVE (ปิดใช้งาน)' }
]);

const ALLOWED_ROLES = new Set(Object.values(RBAC_ROLES));
const ADMIN_ROLE_SET = new Set([RBAC_ROLES.SUPER_ADMIN, RBAC_ROLES.ADMIN]);

function colIndexToLetters(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function buildSheetXml(rows, colWidths = []) {
  const colsXml = colWidths.length > 0
    ? `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';

  const rowsXml = rows.map((row, rIdx) => {
    const rowNum = rIdx + 1;
    const isHeader = rIdx === 0;
    const styleIdx = isHeader ? 1 : (rIdx % 2 === 0 ? 3 : 2);
    const heightAttr = isHeader ? ' ht="26" customHeight="1"' : ' ht="20" customHeight="1"';
    const cellsXml = row.map((rawVal, cIdx) => {
      const ref = `${colIndexToLetters(cIdx)}${rowNum}`;
      const strVal = rawVal === null || rawVal === undefined ? '' : String(rawVal);
      if (strVal === '') {
        return `<c r="${ref}" s="${styleIdx}"/>`;
      }
      return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${xmlEsc(strVal)}</t></is></c>`;
    }).join('');
    return `<row r="${rowNum}"${heightAttr}>${cellsXml}</row>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView workbookViewId="0">
      <pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="20"/>
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
</worksheet>`;
}

/**
 * สร้างไฟล์ Excel (.xlsx) มาตรฐาน OOXML แบบ Zero-Dependency (รองรับหลายชีต)
 */
function buildXlsxWorkbookBuffer(sheets) {
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><color rgb="FF0F172A"/><name val="Sarabun"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Sarabun"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF103B73"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

  const sheetEntries = [];
  const sheetOverrides = [];
  const wbSheets = [];
  const wbRels = [];

  sheets.forEach((sh, idx) => {
    const num = idx + 1;
    const sheetPath = `xl/worksheets/sheet${num}.xml`;
    sheetEntries.push({
      name: sheetPath,
      content: buildSheetXml(sh.rows || [], sh.colWidths || [])
    });
    sheetOverrides.push(
      `<Override PartName="/${sheetPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    );
    wbSheets.push(
      `<sheet name="${xmlEsc(sh.name || `Sheet${num}`)}" sheetId="${num}" r:id="rId${num}"/>`
    );
    wbRels.push(
      `<Relationship Id="rId${num}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${num}.xml"/>`
    );
  });

  const stylesRelId = sheets.length + 1;
  wbRels.push(
    `<Relationship Id="rId${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
  );

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheetOverrides.join('\n  ')}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${wbSheets.join('\n    ')}
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRels.join('\n  ')}
</Relationships>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: stylesXml },
    ...sheetEntries
  ]);
}

function escapeCsvField(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildCsvUtf8BomBuffer(rows) {
  const body = rows.map(r => r.map(escapeCsvField).join(',')).join('\r\n');
  return Buffer.from('\uFEFF' + body + '\r\n', 'utf8');
}

function buildGuideSheet(storage) {
  const units = storage.getUnits ? storage.getUnits() : [];
  const rows = [
    ['หัวข้อ / คอลัมน์', 'จำเป็น?', 'คำอธิบายและรูปแบบที่รองรับ'],
    ...STAFF_COLUMNS.map(col => [col.header, col.required ? 'จำเป็น (*)' : 'ไม่บังคับ', col.note]),
    ['', '', ''],
    ['--- รายชื่อรหัสหอผู้ป่วย / แผนกที่มีในระบบปัจจุบัน ---', 'unit_id', 'ชื่อหอผู้ป่วย / แผนก']
  ];
  for (const u of units) {
    rows.push([u.unit_code || u.unit_id, u.unit_id, u.unit_name || '']);
  }
  return {
    name: 'คู่มือและรหัสแผนก',
    colWidths: [34, 20, 62],
    rows
  };
}

function staffRecordToRow(st, unitMap) {
  const u = unitMap.get(st.primary_unit_id);
  const unitCode = u ? (u.unit_code || u.unit_id) : (st.primary_unit_id || '');
  const skillsStr = Array.isArray(st.skills) ? st.skills.join(', ') : String(st.skills || '');
  return [
    st.staff_id || '',
    st.employee_code || '',
    st.sap_id || '',
    st.prefix || '',
    st.first_name || '',
    st.last_name || '',
    st.nickname || '',
    st.staff_type || 'RN',
    st.clinical_ladder || '',
    st.license_no || '',
    st.license_expiry_date || '',
    unitCode,
    st.phone || '',
    skillsStr,
    st.is_in_charge ? '1' : '0',
    st.is_float_pool ? '1' : '0',
    st.base_off_quota !== null && st.base_off_quota !== undefined ? String(st.base_off_quota) : '',
    st.username || '',
    st.rbac_role || st.system_role || (st.staff_type === 'PN' ? 'PN' : 'RN'),
    '', // ความปลอดภัย: ไม่ส่งออก PIN/Password จริง
    st.status || 'ACTIVE'
  ];
}

function generateStaffTemplate({ storage, format = 'xlsx' }) {
  const units = storage.getUnits ? storage.getUnits() : [];
  const firstUnitCode = units[0]?.unit_code || units[0]?.unit_id || 'WARD-4B';
  const headerRow = STAFF_COLUMNS.map(c => c.header);
  const sampleRows = [
    [
      '', 'EMP-NEW-001', '10090001', 'พว.', 'สมหญิง', 'ใจดี', 'หญิง',
      'RN', 'N2', 'ว.44-1-99001', '2029-12-31', firstUnitCode,
      '081-234-5678', 'In-Charge, ACLS, Bedside RN', '1', '0', '',
      'rn.somying', 'RN', '1234', 'ACTIVE'
    ],
    [
      '', 'EMP-NEW-002', '10090002', 'ผช.', 'มานี', 'รักงาน', 'นี',
      'PN', 'PN1', '', '', firstUnitCode,
      '089-876-5432', 'Vital Signs, Bedside Support', '0', '0', '',
      'pn.manee', 'PN', '1234', 'ACTIVE'
    ]
  ];
  const allRows = [headerRow, ...sampleRows];

  if (String(format).toLowerCase() === 'csv') {
    return {
      buffer: buildCsvUtf8BomBuffer(allRows),
      contentType: 'text/csv; charset=utf-8',
      filename: 'SmartNurse_Staff_Template.csv'
    };
  }
  return {
    buffer: buildXlsxWorkbookBuffer([
      { name: 'บุคลากร_Staff', colWidths: STAFF_COLUMNS.map(c => c.width), rows: allRows },
      buildGuideSheet(storage)
    ]),
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: 'SmartNurse_Staff_Template.xlsx'
  };
}

function generateStaffExport({ storage, enrichStaffWithAuth, unitId = null, staffType = null, activeOnly = false, format = 'xlsx' }) {
  const units = storage.getUnits ? storage.getUnits() : [];
  const unitMap = new Map(units.map(u => [u.unit_id, u]));
  const rawList = storage.getStaff({
    unitId: unitId || null,
    staffType: staffType || null,
    includeFloat: false,
    activeOnly: Boolean(activeOnly)
  });
  const enriched = typeof enrichStaffWithAuth === 'function' ? rawList.map(enrichStaffWithAuth) : rawList;
  const headerRow = STAFF_COLUMNS.map(c => c.header);
  const dataRows = enriched.map(st => staffRecordToRow(st, unitMap));
  const allRows = [headerRow, ...dataRows];
  const dateStamp = new Date().toISOString().slice(0, 10);
  const unitTag = unitId ? `_${String(unitMap.get(unitId)?.unit_code || unitId).replace(/[^A-Za-z0-9_-]/g, '')}` : '_ALL';

  if (String(format).toLowerCase() === 'csv') {
    return {
      buffer: buildCsvUtf8BomBuffer(allRows),
      contentType: 'text/csv; charset=utf-8',
      filename: `SmartNurse_Staff_Export${unitTag}_${dateStamp}.csv`,
      rowCount: dataRows.length
    };
  }
  return {
    buffer: buildXlsxWorkbookBuffer([
      { name: 'บุคลากร_Staff', colWidths: STAFF_COLUMNS.map(c => c.width), rows: allRows },
      buildGuideSheet(storage)
    ]),
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `SmartNurse_Staff_Export${unitTag}_${dateStamp}.xlsx`,
    rowCount: dataRows.length
  };
}

function parseBoolCell(raw, defaultVal = false) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return defaultVal;
  if (['1', 'true', 'yes', 'y', 'ใช่', 'เปิด', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'n', 'ไม่ใช่', 'ปิด', 'off'].includes(s)) return false;
  return defaultVal;
}

function normalizeHeaderKey(rawHeader) {
  const s = String(rawHeader || '').trim().toLowerCase();
  if (!s) return '';
  // จับคู่ชื่อคอลัมน์มาตรฐานนำหน้า เช่น "employee_code (รหัสพนักงาน)"
  const prefixMatch = s.match(/^([a-z_]+)/);
  if (prefixMatch && STAFF_COLUMNS.some(c => c.key === prefixMatch[1])) {
    return prefixMatch[1];
  }
  // รองรับหัวคอลัมน์ภาษาไทย/คำพ้อง
  if (s.includes('รหัสระบบ') || s === 'staffid') return 'staff_id';
  if (s.includes('รหัสพนักงาน') || s.includes('emp_code') || s === 'emp') return 'employee_code';
  if (s.includes('สแกนนิ้ว') || s === 'sap' || s === 'sap id') return 'sap_id';
  if (s.includes('คำนำหน้า')) return 'prefix';
  if (s.includes('ชื่อเล่น')) return 'nickname';
  if (s.includes('นามสกุล') || s.includes('surname') || s.includes('lastname')) return 'last_name';
  if (s === 'ชื่อ' || s.includes('ชื่อ*') || s.includes('firstname')) return 'first_name';
  if (s.includes('สายวิชาชีพ') || s.includes('ประเภท') || s.includes('rn/pn')) return 'staff_type';
  if (s.includes('ระดับ') || s.includes('ladder')) return 'clinical_ladder';
  if (s.includes('หมดอายุ')) return 'license_expiry_date';
  if (s.includes('ใบประกอบ') || s.includes('license')) return 'license_no';
  if (s.includes('แผนก') || s.includes('หอผู้ป่วย') || s.includes('ward') || s.includes('unit')) return 'primary_unit_code';
  if (s.includes('เบอร์') || s.includes('โทร')) return 'phone';
  if (s.includes('ทักษะ') || s.includes('skill')) return 'skills';
  if (s.includes('หัวหน้าเวร') || s.includes('incharge')) return 'is_in_charge';
  if (s.includes('พูล') || s.includes('float')) return 'is_float_pool';
  if (s.includes('โควตาหยุด') || s.includes('off_quota')) return 'base_off_quota';
  if (s.includes('ชื่อผู้ใช้') || s === 'user') return 'username';
  if (s.includes('สิทธิ์') || s === 'role') return 'rbac_role';
  if (s.includes('pin')) return 'initial_pin';
  if (s.includes('สถานะ') || s === 'active') return 'status';
  return '';
}

function parseStaffBufferToRecords(buf, filename = '') {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    throw new Error('ไม่พบเนื้อหาไฟล์ หรือไฟล์ว่างเปล่า');
  }
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05);
  let rows = [];
  if (isZip || /\.xlsx$/i.test(filename)) {
    rows = parseXlsxRows(buf);
  } else {
    const text = buf.toString('utf8').replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
    rows = lines.map(parseCsvLine);
  }
  if (rows.length < 2) {
    throw new Error('ไม่พบข้อมูลบุคลากรในไฟล์ (ต้องมีแถวหัวคอลัมน์และข้อมูลอย่างน้อย 1 แถว)');
  }

  const headerRow = rows[0];
  const colIndexByKey = {};
  for (let i = 0; i < headerRow.length; i++) {
    const k = normalizeHeaderKey(headerRow[i]);
    if (k && colIndexByKey[k] === undefined) {
      colIndexByKey[k] = i;
    }
  }
  if (colIndexByKey.first_name === undefined || colIndexByKey.last_name === undefined) {
    throw new Error('ไม่พบคอลัมน์ที่จำเป็น "first_name (ชื่อ)" หรือ "last_name (นามสกุล)" กรุณาใช้ไฟล์ Template ของระบบ');
  }

  const parsed = [];
  for (let r = 1; r < rows.length; r++) {
    const arr = rows[r];
    if (!Array.isArray(arr) || !arr.some(v => String(v ?? '').trim() !== '')) continue;
    const obj = { _rowNumber: r + 1 };
    for (const col of STAFF_COLUMNS) {
      const idx = colIndexByKey[col.key];
      obj[col.key] = idx !== undefined ? String(arr[idx] ?? '').trim() : '';
    }
    parsed.push(obj);
  }
  return parsed;
}

function resolveUnitFromCodeOrName(rawUnit, units, fallbackUnitId = '') {
  const token = String(rawUnit || '').trim();
  if (token) {
    const low = token.toLowerCase();
    const match = units.find(u =>
      String(u.unit_id || '').toLowerCase() === low ||
      String(u.unit_code || '').toLowerCase() === low ||
      String(u.unit_name || '').toLowerCase() === low
    );
    if (match) return { unit: match, usedFallback: false, unmatchedToken: '' };
  }
  if (fallbackUnitId) {
    const fb = units.find(u => u.unit_id === fallbackUnitId);
    if (fb) return { unit: fb, usedFallback: Boolean(token), unmatchedToken: token };
  }
  const first = units[0] || null;
  if (first && !token) return { unit: first, usedFallback: true, unmatchedToken: '' };
  return { unit: null, usedFallback: false, unmatchedToken: token };
}

function previewStaffImport({
  storage,
  buffer,
  filename = '',
  mode = 'UPSERT', // UPSERT | CREATE_ONLY
  fallbackUnitId = '',
  defaultPin = '',
  actorRole = RBAC_ROLES.ADMIN
}) {
  const rawRecords = parseStaffBufferToRecords(buffer, filename);
  const units = storage.getUnits ? storage.getUnits() : [];
  const existingStaffAll = storage.getStaff({ activeOnly: false });
  const existingById = new Map(existingStaffAll.map(s => [String(s.staff_id).trim().toUpperCase(), s]));
  const existingByEmp = new Map(
    existingStaffAll
      .filter(s => String(s.employee_code || '').trim())
      .map(s => [String(s.employee_code).trim().toUpperCase(), s])
  );

  const importMode = String(mode || 'UPSERT').toUpperCase() === 'CREATE_ONLY' ? 'CREATE_ONLY' : 'UPSERT';
  const cleanDefaultPin = String(defaultPin || '').trim();
  const seenEmpInFile = new Set();
  const seenUserInFile = new Set();

  const items = [];
  let createCount = 0;
  let updateCount = 0;
  let skipCount = 0;
  let errorCount = 0;

  for (const raw of rawRecords) {
    const errors = [];
    const warnings = [];
    const firstName = raw.first_name;
    const lastName = raw.last_name;
    if (!firstName) errors.push('ไม่ได้ระบุชื่อ (first_name)');
    if (!lastName) errors.push('ไม่ได้ระบุนามสกุล (last_name)');

    const staffTypeRaw = String(raw.staff_type || 'RN').trim().toUpperCase();
    if (staffTypeRaw !== 'RN' && staffTypeRaw !== 'PN') {
      errors.push(`สายวิชาชีพต้องเป็น RN หรือ PN (พบ "${raw.staff_type}")`);
    }
    const staffType = staffTypeRaw === 'PN' ? 'PN' : 'RN';

    // จับคู่บุคลากรเดิมจาก staff_id หรือ employee_code
    const idKey = String(raw.staff_id || '').trim().toUpperCase();
    const empKey = String(raw.employee_code || '').trim().toUpperCase();
    let matchedExisting = (idKey && existingById.get(idKey)) || (empKey && existingByEmp.get(empKey)) || null;

    // ตรวจรหัสพนักงานซ้ำในไฟล์เดียวกัน
    if (empKey) {
      if (seenEmpInFile.has(empKey)) {
        errors.push(`รหัสพนักงาน "${raw.employee_code}" ซ้ำกันในไฟล์`);
      } else {
        seenEmpInFile.add(empKey);
      }
      const dupEmp = existingByEmp.get(empKey);
      if (dupEmp && matchedExisting && dupEmp.staff_id !== matchedExisting.staff_id) {
        errors.push(`รหัสพนักงาน "${raw.employee_code}" ซ้ำกับ ${dupEmp.full_name} (${dupEmp.staff_id})`);
      }
    }

    // ตรวจ In-Charge สำหรับ PN
    const isInCharge = parseBoolCell(raw.is_in_charge, matchedExisting ? Boolean(matchedExisting.is_in_charge) : false);
    if (staffType === 'PN' && isInCharge) {
      errors.push(`ไม่อนุญาตให้ตั้งผู้ช่วยพยาบาล (PN) เป็น${DUTY_ROLE_LABELS.IN_CHARGE}`);
    }

    // ตรวจสิทธิ์ RBAC ตามสิทธิ์ของผู้กดนำเข้า
    const ladderUpper = String(raw.clinical_ladder || matchedExisting?.clinical_ladder || (staffType === 'RN' ? 'N1' : 'PN1')).trim().toUpperCase();
    const defaultRole = staffType === 'PN' ? RBAC_ROLES.PN : (ladderUpper === 'HEAD' ? RBAC_ROLES.HEAD_NURSE : RBAC_ROLES.RN);
    const requestedRole = String(raw.rbac_role || matchedExisting?.system_role || defaultRole).trim().toUpperCase();
    if (!ALLOWED_ROLES.has(requestedRole)) {
      errors.push(`สิทธิ์ระบบไม่ถูกต้อง (${raw.rbac_role})`);
    } else if (requestedRole === RBAC_ROLES.SUPER_ADMIN && actorRole !== RBAC_ROLES.SUPER_ADMIN) {
      errors.push('เฉพาะ SUPER_ADMIN เท่านั้นที่นำเข้าสิทธิ์ SUPER_ADMIN ได้');
    } else if (requestedRole === RBAC_ROLES.ADMIN && !ADMIN_ROLE_SET.has(actorRole)) {
      errors.push('เฉพาะ ADMIN / SUPER_ADMIN เท่านั้นที่นำเข้าสิทธิ์ ADMIN ได้');
    }

    // ตรวจ Username ซ้ำ
    const usernameNorm = String(raw.username || '').trim().toLowerCase();
    if (usernameNorm) {
      if (seenUserInFile.has(usernameNorm)) {
        errors.push(`Username "${usernameNorm}" ซ้ำกันในไฟล์`);
      } else {
        seenUserInFile.add(usernameNorm);
      }
      const dupAuth = storage.getUserAuthByUsername ? storage.getUserAuthByUsername(usernameNorm) : null;
      const ownAuth = matchedExisting && storage.getUserAuthByStaffId ? storage.getUserAuthByStaffId(matchedExisting.staff_id) : null;
      if (dupAuth && dupAuth.auth_id !== ownAuth?.auth_id) {
        errors.push(`Username "${usernameNorm}" ถูกใช้งานโดยบัญชีอื่นแล้ว`);
      }
    }

    // ตรวจแผนก
    const unitRes = resolveUnitFromCodeOrName(raw.primary_unit_code, units, fallbackUnitId || matchedExisting?.primary_unit_id || '');
    if (!unitRes.unit) {
      errors.push(`ไม่พบแผนก "${raw.primary_unit_code}" และไม่ได้เลือกแผนกสำรอง`);
    } else if (unitRes.usedFallback && unitRes.unmatchedToken) {
      warnings.push(`ไม่พบรหัสแผนก "${unitRes.unmatchedToken}" ➔ ใช้แผนกสำรอง "${unitRes.unit.unit_name}"`);
    }

    // ตรวจ base_off_quota
    let baseOffQuota = matchedExisting ? matchedExisting.base_off_quota : null;
    if (raw.base_off_quota !== '') {
      const qNum = Number(raw.base_off_quota);
      if (!Number.isFinite(qNum) || qNum < 0 || qNum > 31) {
        errors.push(`โควตาหยุดต้องเป็นตัวเลข 0–31 (พบ "${raw.base_off_quota}")`);
      } else {
        baseOffQuota = Math.round(qNum);
      }
    }

    // ตรวจสถานะ
    const statusNorm = String(raw.status || matchedExisting?.status || 'ACTIVE').trim().toUpperCase();
    const resolvedStatus = statusNorm === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';

    // ตรวจ PIN
    const pinToSet = raw.initial_pin || (!matchedExisting ? cleanDefaultPin : '');
    if (pinToSet && !/^\d{4,10}$/.test(pinToSet)) {
      errors.push('PIN เริ่มต้นต้องเป็นตัวเลข 4–10 หลัก');
    }

    let action = matchedExisting ? 'UPDATE' : 'CREATE';
    if (errors.length > 0) {
      action = 'ERROR';
      errorCount++;
    } else if (matchedExisting && importMode === 'CREATE_ONLY') {
      action = 'SKIP';
      warnings.push('มีบุคลากรนี้อยู่แล้ว (โหมดเพิ่มเฉพาะคนใหม่)');
      skipCount++;
    } else if (action === 'CREATE') {
      createCount++;
    } else {
      updateCount++;
    }

    const prefix = raw.prefix || matchedExisting?.prefix || (staffType === 'RN' ? 'พว.' : 'ผช.');
    const payload = {
      staff_id: matchedExisting ? matchedExisting.staff_id : (raw.staff_id || undefined),
      employee_code: raw.employee_code || matchedExisting?.employee_code || undefined,
      sap_id: raw.sap_id || matchedExisting?.sap_id || '',
      prefix,
      first_name: firstName,
      last_name: lastName,
      nickname: raw.nickname || matchedExisting?.nickname || '',
      staff_type: staffType,
      clinical_ladder: ladderUpper,
      license_no: staffType === 'RN' ? (raw.license_no || matchedExisting?.license_no || '') : '',
      license_expiry_date: staffType === 'RN' ? (raw.license_expiry_date || matchedExisting?.license_expiry_date || null) : null,
      primary_unit_id: unitRes.unit ? unitRes.unit.unit_id : '',
      phone: raw.phone || matchedExisting?.phone || '',
      skills: raw.skills ? raw.skills.split(',').map(x => x.trim()).filter(Boolean) : (matchedExisting?.skills || []),
      is_in_charge: staffType === 'RN' ? isInCharge : false,
      is_float_pool: parseBoolCell(raw.is_float_pool, matchedExisting ? Boolean(matchedExisting.is_float_pool) : false),
      base_off_quota: baseOffQuota,
      username: usernameNorm || undefined,
      rbac_role: requestedRole,
      pin: pinToSet || undefined,
      status: resolvedStatus
    };

    items.push({
      rowNumber: raw._rowNumber,
      action,
      matchedStaffId: matchedExisting ? matchedExisting.staff_id : null,
      displayName: `${prefix}${firstName} ${lastName}`.trim(),
      employeeCode: payload.employee_code || '(สร้างอัตโนมัติ)',
      staffType,
      clinicalLadder: ladderUpper,
      unitId: payload.primary_unit_id,
      unitName: unitRes.unit ? unitRes.unit.unit_name : '-',
      rbacRole: requestedRole,
      status: resolvedStatus,
      errors,
      warnings,
      payload
    });
  }

  return {
    filename,
    mode: importMode,
    summary: {
      total: items.length,
      create: createCount,
      update: updateCount,
      skip: skipCount,
      error: errorCount,
      readyToCommit: createCount + updateCount
    },
    items
  };
}

function commitStaffImport({ storage, previewResult, enrichStaffWithAuth }) {
  const created = [];
  const updated = [];
  const skipped = [];
  const failed = [];

  for (const item of (previewResult.items || [])) {
    if (item.action === 'SKIP') {
      skipped.push({ rowNumber: item.rowNumber, displayName: item.displayName });
      continue;
    }
    if (item.action === 'ERROR') {
      failed.push({ rowNumber: item.rowNumber, displayName: item.displayName, errors: item.errors });
      continue;
    }
    try {
      const saved = storage.upsertStaff(item.payload);
      const enriched = typeof enrichStaffWithAuth === 'function' ? enrichStaffWithAuth(saved) : saved;
      if (item.action === 'CREATE') created.push(enriched);
      else updated.push(enriched);
    } catch (err) {
      failed.push({ rowNumber: item.rowNumber, displayName: item.displayName, errors: [err.message || 'บันทึกไม่สำเร็จ'] });
    }
  }

  return {
    createdCount: created.length,
    updatedCount: updated.length,
    skippedCount: skipped.length,
    failedCount: failed.length,
    created,
    updated,
    skipped,
    failed
  };
}

module.exports = {
  STAFF_COLUMNS,
  buildXlsxWorkbookBuffer,
  buildCsvUtf8BomBuffer,
  generateStaffTemplate,
  generateStaffExport,
  parseStaffBufferToRecords,
  previewStaffImport,
  commitStaffImport
};
