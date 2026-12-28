/**
 * Zero-Dependency Enterprise Installation Manual Generator (.docx)
 * สร้างไฟล์คู่มือการติดตั้งระบบบริหารจัดการตารางเวรทางการพยาบาล (Smart Nurse Roster System)
 * แบบ Step-by-Step ฉบับละเอียดสมบูรณ์ (A4 แนวตั้ง, ฟอนต์ Leelawadee UI + Consolas, ฝังโลโก้ทางการ, เลขหน้าอัตโนมัติ)
 *
 * รันคำสั่ง: node scripts/generate_install_manual_docx.js
 */

const fs = require('fs');
const path = require('path');
const { buildZipBuffer } = require('../src/services/docxReportGenerator');

const ROOT_DIR = path.resolve(__dirname, '..');
const LOGO_PATH = path.join(ROOT_DIR, 'public', 'assets', 'gj_mahidol_login_logo.png');
const OUTPUT_DIR = path.join(ROOT_DIR, 'docs');
const OUTPUT_FILE = path.join(OUTPUT_DIR, 'คู่มือการติดตั้งระบบ_Smart_Nurse_Roster_Step_by_Step.docx');

// A4 Portrait: 11906 x 16838 twips | Margins: L=950, R=950, T=850, B=850 -> Usable Width = 10006 twips
const PAGE_W = 10006;
const PRIMARY_FONT = 'Leelawadee UI';
const CODE_ASCII_FONT = 'Consolas';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function run(text, {
  bold = false,
  italic = false,
  sizePt = 10.5,
  color = '0F172A',
  font = PRIMARY_FONT,
  csFont = PRIMARY_FONT
} = {}) {
  const half = Math.round(sizePt * 2);
  const rPr = `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${csFont}" w:cs="${csFont}"/>${bold ? '<w:b/><w:bCs/>' : ''}${italic ? '<w:i/><w:iCs/>' : ''}<w:color w:val="${color}"/><w:sz w:val="${half}"/><w:szCs w:val="${half}"/><w:lang w:val="en-US" w:bidi="th-TH"/></w:rPr>`;
  const lines = String(text ?? '').split('\n');
  return lines.map((line, i) => `${i > 0 ? '<w:r><w:br/></w:r>' : ''}<w:r>${rPr}<w:t xml:space="preserve">${esc(line)}</w:t></w:r>`).join('');
}

function para(runsXml, {
  align = 'left',
  spaceBefore = 0,
  spaceAfter = 75,
  line = 260,
  indentLeft = 0,
  hanging = 0,
  shading = null,
  borderBottom = null,
  keepNext = false,
  keepLines = false,
  pageBreakBefore = false
} = {}) {
  const jc = align !== 'left' ? `<w:jc w:val="${align}"/>` : '';
  const shd = shading ? `<w:shd w:val="clear" w:color="auto" w:fill="${shading}"/>` : '';
  const ind = (indentLeft || hanging)
    ? `<w:ind${indentLeft ? ` w:left="${indentLeft}"` : ''}${hanging ? ` w:hanging="${hanging}"` : ''}/>`
    : '';
  const pBdr = borderBottom
    ? `<w:pBdr><w:bottom w:val="single" w:sz="${borderBottom.sz || 8}" w:space="4" w:color="${borderBottom.color || '1E3A8A'}"/></w:pBdr>`
    : '';
  const kn = keepNext ? '<w:keepNext/>' : '';
  const kl = keepLines ? '<w:keepLines/>' : '';
  const pb = pageBreakBefore ? '<w:pageBreakBefore/>' : '';
  return `<w:p><w:pPr>${pb}${kn}${kl}${pBdr}${shd}<w:spacing w:before="${spaceBefore}" w:after="${spaceAfter}" w:line="${line}" w:lineRule="auto"/>${ind}${jc}</w:pPr>${runsXml}</w:p>`;
}

function cell(contentXml, {
  widthTwips,
  shading = null,
  colSpan = 1,
  vAlign = 'center',
  padTop = 65,
  padBottom = 65,
  padLeft = 100,
  padRight = 100,
  borders = null
} = {}) {
  const gs = colSpan > 1 ? `<w:gridSpan w:val="${colSpan}"/>` : '';
  const shd = shading ? `<w:shd w:val="clear" w:color="auto" w:fill="${shading}"/>` : '';
  const tcBdr = borders ? `<w:tcBorders>${borders}</w:tcBorders>` : '';
  const mar = `<w:tcMar><w:top w:w="${padTop}" w:type="dxa"/><w:bottom w:w="${padBottom}" w:type="dxa"/><w:left w:w="${padLeft}" w:type="dxa"/><w:right w:w="${padRight}" w:type="dxa"/></w:tcMar>`;
  return `<w:tc><w:tcPr><w:tcW w:w="${widthTwips}" w:type="dxa"/>${gs}${tcBdr}${shd}${mar}<w:vAlign w:val="${vAlign}"/></w:tcPr>${contentXml}</w:tc>`;
}

function row(cellsXml, { isHeader = false, cantSplit = true } = {}) {
  return `<w:tr><w:trPr>${cantSplit ? '<w:cantSplit/>' : ''}${isHeader ? '<w:tblHeader/>' : ''}</w:trPr>${cellsXml}</w:tr>`;
}

function table(colWidths, rowsXml, { borderColor = 'CBD5E1', borderSize = 4, noBorders = false, addTrailingGap = true, keepGapWithNext = false } = {}) {
  const totalW = colWidths.reduce((a, b) => a + b, 0);
  const grid = `<w:tblGrid>${colWidths.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
  const borders = noBorders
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
  const gap = addTrailingGap
    ? `<w:p><w:pPr>${keepGapWithNext ? '<w:keepNext/>' : ''}<w:spacing w:before="0" w:after="70" w:line="60" w:lineRule="exact"/></w:pPr></w:p>`
    : '';
  return `<w:tbl><w:tblPr><w:tblW w:w="${totalW}" w:type="dxa"/><w:tblLayout w:type="fixed"/>${borders}</w:tblPr>${grid}${rowsXml}</w:tbl>${gap}`;
}

// ==================== HIGH-LEVEL DOCUMENT COMPONENTS ====================
function chapterBanner(chapterLabel, titleTh, subtitleTh, { startNewPage = true } = {}) {
  const bannerBdr = (isTop, isBottom) =>
    `<w:pBdr>` +
    `<w:top w:val="${isTop ? 'single' : 'none'}" w:sz="${isTop ? 18 : 0}" w:space="${isTop ? 6 : 0}" w:color="1E3A8A"/>` +
    `<w:left w:val="single" w:sz="30" w:space="10" w:color="14B8A6"/>` +
    `<w:bottom w:val="${isBottom ? 'single' : 'none'}" w:sz="${isBottom ? 18 : 0}" w:space="${isBottom ? 6 : 0}" w:color="1E3A8A"/>` +
    `<w:right w:val="single" w:sz="18" w:space="10" w:color="1E3A8A"/>` +
    `</w:pBdr>`;

  const p1 = `<w:p><w:pPr>${startNewPage ? '<w:pageBreakBefore/>' : ''}<w:keepNext/>${bannerBdr(true, false)}<w:shd w:val="clear" w:color="auto" w:fill="1E3A8A"/><w:spacing w:before="0" w:after="20" w:line="220" w:lineRule="auto"/></w:pPr>${run(chapterLabel, { bold: true, sizePt: 9, color: 'BFDBFE', font: CODE_ASCII_FONT, csFont: PRIMARY_FONT })}</w:p>`;
  const p2 = `<w:p><w:pPr><w:keepNext/>${bannerBdr(false, !subtitleTh)}<w:shd w:val="clear" w:color="auto" w:fill="1E3A8A"/><w:spacing w:before="0" w:after="${subtitleTh ? 25 : 140}" w:line="260" w:lineRule="auto"/></w:pPr>${run(titleTh, { bold: true, sizePt: 14.5, color: 'FFFFFF' })}</w:p>`;
  const p3 = subtitleTh
    ? `<w:p><w:pPr><w:keepNext/>${bannerBdr(false, true)}<w:shd w:val="clear" w:color="auto" w:fill="1E3A8A"/><w:spacing w:before="0" w:after="140" w:line="240" w:lineRule="auto"/></w:pPr>${run(subtitleTh, { sizePt: 9.5, color: 'E2E8F0' })}</w:p>`
    : '';
  return p1 + p2 + p3;
}

function sectionTitle(text) {
  return para(run(text, { bold: true, sizePt: 12, color: '1E3A8A' }), {
    spaceBefore: 130,
    spaceAfter: 65,
    borderBottom: { sz: 8, color: 'CBD5E1' },
    keepNext: true
  });
}

function stepHeading(stepCode, titleTh) {
  const bdr =
    '<w:pBdr>' +
    '<w:top w:val="single" w:sz="4" w:space="5" w:color="99F6E4"/>' +
    '<w:left w:val="single" w:sz="28" w:space="10" w:color="0F766E"/>' +
    '<w:bottom w:val="single" w:sz="4" w:space="5" w:color="99F6E4"/>' +
    '<w:right w:val="single" w:sz="4" w:space="8" w:color="99F6E4"/>' +
    '</w:pBdr>';
  const content =
    run(`[${stepCode}]  `, { bold: true, sizePt: 9.5, color: '0F766E', font: CODE_ASCII_FONT, csFont: PRIMARY_FONT }) +
    run(titleTh, { bold: true, sizePt: 11, color: '0F172A' });
  return `<w:p><w:pPr><w:keepNext/><w:keepLines/>${bdr}<w:shd w:val="clear" w:color="auto" w:fill="F0FDFA"/><w:spacing w:before="130" w:after="75" w:line="250" w:lineRule="auto"/></w:pPr>${content}</w:p>`;
}

function bodyPara(text, { spaceAfter = 75 } = {}) {
  return para(run(text, { sizePt: 10, color: '1E293B' }), { spaceAfter, line: 270 });
}

function bullet(leadBold, text, { indentLevel = 0 } = {}) {
  const left = 320 + indentLevel * 240;
  const marker = indentLevel === 0 ? '•  ' : '◦  ';
  const content = leadBold
    ? run(marker, { bold: true, sizePt: 10, color: '0F766E' }) +
      run(leadBold, { bold: true, sizePt: 10, color: '0F172A' }) +
      run(text, { sizePt: 10, color: '1E293B' })
    : run(marker, { bold: true, sizePt: 10, color: '0F766E' }) +
      run(text, { sizePt: 10, color: '1E293B' });
  return para(content, { spaceAfter: 48, line: 260, indentLeft: left, hanging: 190 });
}

function checklistItem(text) {
  return para(
    run('☐  ', { bold: true, sizePt: 10.5, color: '1E3A8A' }) +
    run(text, { sizePt: 10, color: '0F172A' }),
    { spaceAfter: 48, line: 260, indentLeft: 320, hanging: 220 }
  );
}

function codeBlock(caption, lines, { addTrailingGap = true } = {}) {
  const arr = Array.isArray(lines) ? lines : [String(lines)];
  const codeRuns = arr.map((ln, idx) => {
    const isComment = ln.trim().startsWith('#') || ln.trim().startsWith('--');
    const br = idx > 0 ? '<w:r><w:br/></w:r>' : '';
    return br + run(ln, {
      font: CODE_ASCII_FONT,
      csFont: PRIMARY_FONT,
      sizePt: 8.5,
      color: isComment ? '475569' : '0F172A',
      italic: isComment
    });
  }).join('');

  const content =
    (caption
      ? para(run(caption, { bold: true, sizePt: 9.5, color: '1E3A8A' }), { spaceAfter: 35, keepNext: true })
      : '') +
    para(codeRuns, { spaceAfter: 0, line: 240, keepLines: true });

  const r = row(
    cell(content, {
      widthTwips: PAGE_W,
      shading: 'F1F5F9',
      padTop: 80,
      padBottom: 80,
      padLeft: 145,
      padRight: 120,
      borders: '<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:left w:val="single" w:sz="24" w:space="0" w:color="1E3A8A"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
    })
  );
  return table([PAGE_W], r, { noBorders: true, addTrailingGap });
}

function calloutBox(type, title, bodyLines, { addTrailingGap = true } = {}) {
  const palette = {
    info: { bg: 'EFF6FF', border: '2563EB', titleColor: '1E3A8A', prefix: '[ข้อมูลสำคัญ] ' },
    tip: { bg: 'F0FDFA', border: '0F766E', titleColor: '0F766E', prefix: '[คำแนะนำ] ' },
    warn: { bg: 'FFFBEB', border: 'D97706', titleColor: '92400E', prefix: '[ข้อควรระวัง] ' },
    danger: { bg: 'FEF2F2', border: 'DC2626', titleColor: '991B1B', prefix: '[ห้ามละเลย] ' }
  }[type] || { bg: 'EFF6FF', border: '2563EB', titleColor: '1E3A8A', prefix: '' };

  const items = Array.isArray(bodyLines) ? bodyLines : [bodyLines];
  const inner =
    para(run(`${palette.prefix}${title}`, { bold: true, sizePt: 10, color: palette.titleColor }), { spaceAfter: 35, keepNext: true }) +
    items.map((ln, idx) =>
      para(run(ln, { sizePt: 9.5, color: '1E293B' }), { spaceAfter: idx === items.length - 1 ? 0 : 30, line: 255 })
    ).join('');

  const r = row(
    cell(inner, {
      widthTwips: PAGE_W,
      shading: palette.bg,
      padTop: 80,
      padBottom: 80,
      padLeft: 145,
      padRight: 120,
      borders: `<w:top w:val="single" w:sz="4" w:space="0" w:color="${palette.border}"/><w:left w:val="single" w:sz="24" w:space="0" w:color="${palette.border}"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="${palette.border}"/><w:right w:val="single" w:sz="4" w:space="0" w:color="${palette.border}"/>`
    })
  );
  return table([PAGE_W], r, { noBorders: true, addTrailingGap });
}

function styledTable(headers, dataRows, colWidths, { headerBg = '1E3A8A', aligns = [], addTrailingGap = true, padY = 58 } = {}) {
  const hdrRow = row(
    headers.map((h, i) => cell(
      para(run(h, { bold: true, sizePt: 9.5, color: 'FFFFFF' }), { align: aligns[i] || 'left', spaceAfter: 0 }),
      { widthTwips: colWidths[i], shading: headerBg, padTop: 65, padBottom: 65, padLeft: 85, padRight: 85 }
    )).join(''),
    { isHeader: true }
  );

  const bodyRows = dataRows.map((cols, rIdx) => {
    const bg = rIdx % 2 === 1 ? 'F8FAFC' : 'FFFFFF';
    return row(
      cols.map((val, cIdx) => {
        const isObj = val && typeof val === 'object' && !Array.isArray(val);
        const text = isObj ? val.text : String(val ?? '');
        const isMono = isObj && val.mono;
        const isBold = isObj && val.bold;
        const color = (isObj && val.color) || '0F172A';
        const align = (isObj && val.align) || aligns[cIdx] || 'left';
        return cell(
          para(
            run(text, {
              bold: Boolean(isBold),
              font: isMono ? CODE_ASCII_FONT : PRIMARY_FONT,
              csFont: PRIMARY_FONT,
              sizePt: isMono ? 8.5 : 9.5,
              color
            }),
            { align, spaceAfter: 0, line: 245 }
          ),
          { widthTwips: colWidths[cIdx], shading: bg, padTop: padY, padBottom: padY, padLeft: 85, padRight: 85 }
        );
      }).join('')
    );
  }).join('');

  return table(colWidths, hdrRow + bodyRows, { borderColor: 'CBD5E1', borderSize: 4, addTrailingGap });
}

function imageDrawingXml(rId, widthEmu, heightEmu, docPrId = 1, name = 'HospitalLogo') {
  return `<w:r><w:drawing>
    <wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
      <wp:extent cx="${widthEmu}" cy="${heightEmu}"/>
      <wp:effectExtent l="0" t="0" r="0" b="0"/>
      <wp:docPr id="${docPrId}" name="${esc(name)}"/>
      <wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>
      <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:nvPicPr>
              <pic:cNvPr id="0" name="${esc(name)}.png"/>
              <pic:cNvPicPr/>
            </pic:nvPicPr>
            <pic:blipFill>
              <a:blip r:embed="${rId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>
              <a:stretch><a:fillRect/></a:stretch>
            </pic:blipFill>
            <pic:spPr>
              <a:xfrm><a:off x="0" y="0"/><a:ext cx="${widthEmu}" cy="${heightEmu}"/></a:xfrm>
              <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            </pic:spPr>
          </pic:pic>
        </a:graphicData>
      </a:graphic>
    </wp:inline>
  </w:drawing></w:r>`;
}

// ==================== BUILD FULL MANUAL CONTENT ====================
function buildManualDocumentXml(hasLogo) {
  const parts = [];

  // =========================================================================
  // COVER PAGE (หน้าปก — จัดสัดส่วนให้พอดีครบจบในหน้า 1 อย่างสง่างาม)
  // =========================================================================
  parts.push(para('', { spaceBefore: 120, spaceAfter: 60 }));
  if (hasLogo) {
    // 249 x 206 px -> scale to 1.80" x 1.489" (1645920 x 1361630 EMU)
    parts.push(para(imageDrawingXml('rId4', 1645920, 1361630, 1, 'MahidolGJLogo'), { align: 'center', spaceAfter: 180 }));
  }

  parts.push(
    para(run('คู่มือการติดตั้งและเปิดใช้งานระบบ', {
      bold: true, sizePt: 22, color: '1E3A8A'
    }), { align: 'center', spaceAfter: 40 })
  );
  parts.push(
    para(run('ฉบับละเอียด Step-by-Step สำหรับทีม IT โรงพยาบาลและผู้ดูแลระบบ', {
      bold: true, sizePt: 13, color: '334155'
    }), { align: 'center', spaceAfter: 40 })
  );
  parts.push(
    para(run('INSTALLATION & ENTERPRISE DEPLOYMENT MANUAL (v2.0)', {
      bold: true, sizePt: 10.5, color: '0F766E', font: CODE_ASCII_FONT, csFont: PRIMARY_FONT
    }), { align: 'center', spaceAfter: 180 })
  );

  // Cover Highlight Card
  const coverCard = row(
    cell(
      para(run('ระบบบริหารจัดการตารางเวรทางการพยาบาล (Smart Nurse Roster System)', {
        bold: true, sizePt: 13.5, color: '0F172A'
      }), { align: 'center', spaceAfter: 45 }) +
      para(run('รองรับสายวิชาชีพ RN & PN  •  เวร 12 ชั่วโมง (D: 07:00–19:00 น. / N: 19:00–07:00 น.)', {
        bold: true, sizePt: 10.5, color: '1E3A8A'
      }), { align: 'center', spaceAfter: 45 }) +
      para(run('โหมด Standalone (SQLite / JSON) และโหมด Enterprise Production (PostgreSQL 16+ & PgBouncer ครบ 21 ตาราง)', {
        sizePt: 9.8, color: '334155'
      }), { align: 'center', spaceAfter: 0 }),
      {
        widthTwips: PAGE_W,
        shading: 'EFF6FF',
        padTop: 140,
        padBottom: 140,
        padLeft: 180,
        padRight: 180,
        borders: '<w:top w:val="single" w:sz="18" w:space="0" w:color="1E3A8A"/><w:left w:val="single" w:sz="6" w:space="0" w:color="BFDBFE"/><w:bottom w:val="single" w:sz="18" w:space="0" w:color="0F766E"/><w:right w:val="single" w:sz="6" w:space="0" w:color="BFDBFE"/>'
      }
    )
  );
  parts.push(table([PAGE_W], coverCard, { noBorders: true, addTrailingGap: true }));

  // Cover Metadata Table (Compact so Cover fits cleanly on Page 1!)
  parts.push(styledTable(
    ['หัวข้อเอกสาร', 'รายละเอียด'],
    [
      [{ text: 'ชื่อโปรเจกต์ / โฟลเดอร์', bold: true }, { text: 'nurse Appointment (smart-nurse-roster-standalone v1.0.0)', mono: true }],
      [{ text: 'หน่วยงานเริ่มต้น (SSOT)', bold: true }, 'ศูนย์การแพทย์กาญจนาภิเษก คณะแพทยศาสตร์ศิริราชพยาบาล มหาวิทยาลัยมหิดล (ปรับเปลี่ยนได้)'],
      [{ text: 'สถาปัตยกรรมฐานข้อมูล', bold: true }, '2-Layer Hybrid Persistence (L1 Hot Memory < 1 ms + L2 PostgreSQL 16 ACID Write-Through / SQLite / JSON)'],
      [{ text: 'พอร์ตและช่องทางเข้าใช้งาน', bold: true }, 'HTTP :3210 — หน้าเว็บหลัก (/), มือถือรวมสิทธิ์ (/mobile), พยาบาล (/nurse), หัวหน้าเวร (/admin)'],
      [{ text: 'ระบบปฏิบัติการที่รองรับ', bold: true }, 'Windows Server 2019/2022, Windows 10/11, Ubuntu 22.04/24.04 LTS, Debian 12, Rocky/RHEL 9, Docker'],
      [{ text: 'กลุ่มเป้าหมายของคู่มือ', bold: true }, 'ทีมวิศวกรระบบสารสนเทศโรงพยาบาล (IT / SysAdmin / DevOps) และผู้ดูแลระบบฝ่ายการพยาบาล'],
      [{ text: 'เวอร์ชันเอกสาร / วันที่จัดทำ', bold: true }, 'ฉบับที่ 2.0 (Enterprise PostgreSQL & Standalone Edition) • ธันวาคม พ.ศ. 2569']
    ],
    [3000, PAGE_W - 3000],
    { headerBg: '0F766E', padY: 52 }
  ));

  parts.push(
    para(run('ครอบคลุมครบทุกขั้นตอน: การเตรียมเครื่อง, การติดตั้งโหมด Standalone, Docker PostgreSQL 16 + PgBouncer, Native PostgreSQL บนเครือข่ายปิด, การโอนย้ายข้อมูลจาก SQLite, การตั้งค่า First-Run, รัน 24/7 Service & Nginx HTTPS, Backup/Restore และการแก้ปัญหา', {
      italic: true, sizePt: 9.2, color: '475569'
    }), { align: 'center', spaceBefore: 120, spaceAfter: 0 })
  );

  // =========================================================================
  // TABLE OF CONTENTS & QUICK PATH SELECTION (สารบัญ & ตารางเลือกโหมด)
  // =========================================================================
  parts.push(chapterBanner(
    'DOCUMENT MAP',
    'สารบัญคู่มือและตารางเลือกเส้นทางการติดตั้งที่เหมาะสม',
    'เลือกเส้นทางการติดตั้งให้ตรงกับสภาพแวดล้อมของโรงพยาบาลก่อนเริ่มลงมือปฏิบัติ'
  ));

  parts.push(sectionTitle('สารบัญเนื้อหาทั้งหมด 10 บท'));
  parts.push(styledTable(
    ['บทที่', 'หัวข้อหลัก', 'ขอบเขตเนื้อหาโดยย่อ'],
    [
      [{ text: 'บทที่ 1', bold: true, align: 'center' }, { text: 'ภาพรวมระบบและสถาปัตยกรรม', bold: true }, '2-Layer Hybrid Persistence, โครงสร้างโฟลเดอร์, แผนผัง 21 ตารางฐานข้อมูล'],
      [{ text: 'บทที่ 2', bold: true, align: 'center' }, { text: 'ข้อกำหนดเครื่องและเครือข่าย', bold: true }, 'สเปก CPU/RAM/Disk, Node.js, PostgreSQL, Firewall Ports และเช็กลิสต์ก่อนติดตั้ง'],
      [{ text: 'บทที่ 3', bold: true, align: 'center' }, { text: 'การติดตั้ง Node.js และเตรียมไฟล์', bold: true }, 'วิธีติดตั้ง Node.js บน Windows/Linux ทั้งแบบออนไลน์และเครือข่ายปิด (Offline)'],
      [{ text: 'บทที่ 4', bold: true, align: 'center' }, { text: 'เส้นทางที่ 1: โหมด Standalone', bold: true }, 'ติดตั้งและเปิดใช้งานด้วย SQLite/JSON ภายใน 3 นาที (ไม่ต้องลงเซิร์ฟเวอร์ฐานข้อมูล)'],
      [{ text: 'บทที่ 5', bold: true, align: 'center' }, { text: 'เส้นทางที่ 2: Enterprise PostgreSQL 16', bold: true }, 'ติดตั้ง PostgreSQL 16 + PgBouncer (แบบ Docker และแบบ Native) + การย้ายข้อมูลจาก SQLite'],
      [{ text: 'บทที่ 6', bold: true, align: 'center' }, { text: 'คู่มือตัวแปรสภาพแวดล้อม (.env)', bold: true }, 'อธิบายครบทั้ง 16 ตัวแปร พร้อมค่าเริ่มต้นและแนวปฏิบัติด้านความปลอดภัย'],
      [{ text: 'บทที่ 7', bold: true, align: 'center' }, { text: 'การตั้งค่าครั้งแรก (First-Run Setup)', bold: true }, 'สร้างบัญชี SUPER_ADMIN คนแรก และลำดับการป้อน Master Data 6 ขั้นตอน'],
      [{ text: 'บทที่ 8', bold: true, align: 'center' }, { text: 'Production 24/7 Service & HTTPS', bold: true }, 'รันอัตโนมัติบน Windows (PM2/NSSM), Linux (Systemd) และ Nginx Reverse Proxy HTTPS'],
      [{ text: 'บทที่ 9', bold: true, align: 'center' }, { text: 'การทดสอบระบบและตรวจรับงาน', bold: true }, 'รันชุดทดสอบ 33 หมวด (npm test), ตรวจ Health Probes และ Go-Live Checklist 12 ข้อ'],
      [{ text: 'บทที่ 10', bold: true, align: 'center' }, { text: 'Backup, กู้คืนระบบ และแก้ปัญหา', bold: true }, 'สคริปต์ Backup รายวัน pg_dump/pg_restore และตารางแก้ไขปัญหาที่พบบ่อย 10 กรณี']
    ],
    [1050, 3250, PAGE_W - 4300],
    { aligns: ['center', 'left', 'left'], padY: 46 }
  ));

  parts.push(sectionTitle('ตารางตัดสินใจ: ควรเลือกติดตั้งโหมดใดให้เหมาะกับหน่วยงาน?'));
  parts.push(styledTable(
    ['โหมดการติดตั้ง', 'ฐานข้อมูลที่ใช้', 'เหมาะกับหน่วยงานลักษณะใด', 'เวลาติดตั้ง', 'บทที่ต้องปฏิบัติ'],
    [
      [
        { text: 'โหมด 1: Standalone', bold: true, color: '0F766E' },
        'node:sqlite (หรือ JSON อัตโนมัติ)',
        'ทดลองระบบ, ใช้งาน 1–5 หอผู้ป่วย, เครื่องตั้งโต๊ะเดี่ยวในวอร์ด, ไม่มีทีมดูแลฐานข้อมูล',
        '3–5 นาที',
        'บทที่ 2 → 3 → 4 → 7 → 9'
      ],
      [
        { text: 'โหมด 2A: Enterprise Docker (แนะนำสูงสุด)', bold: true, color: '1E3A8A' },
        'PostgreSQL 16 + PgBouncer (Docker)',
        'ใช้งานจริงทั้งโรงพยาบาล (5–50+ วอร์ด), พยาบาลเปิดจองพร้อมกัน 08:00 น., ต้องการความเสถียร 24/7',
        '10–15 นาที',
        'บทที่ 2 → 3 → 5A → 7 → 8 → 9'
      ],
      [
        { text: 'โหมด 2B: Enterprise Native Server', bold: true, color: '1E3A8A' },
        'PostgreSQL 16 ติดตั้งตรงบน OS',
        'โรงพยาบาลที่มี Windows/Linux Server หรือฐานข้อมูล PostgreSQL กลางอยู่แล้ว (เครือข่ายปิดไม่ใช้ Docker)',
        '15–25 นาที',
        'บทที่ 2 → 3 → 5B → 7 → 8 → 9'
      ],
      [
        { text: 'โหมด 2C: อัปเกรดจาก Standalone ขึ้น PostgreSQL', bold: true, color: '92400E' },
        'โอนย้าย SQLite/JSON → PostgreSQL 16',
        'หน่วยงานที่เคยใช้งานบน SQLite อยู่แล้ว และต้องการย้ายข้อมูลเดิมทั้งหมดขึ้น PostgreSQL โดยไม่เสียข้อมูล',
        '5–10 นาที',
        'บทที่ 5A/5B → 5C → 9'
      ]
    ],
    [2200, 1800, 3256, 1100, 1650],
    { padY: 48 }
  ));

  parts.push(calloutBox(
    'tip',
    'จุดเด่นสำคัญของระบบ: ยืดหยุ่นทุกสภาพแวดล้อมด้วย Multi-Driver Architecture',
    [
      'โค้ดชุดเดียวกันสามารถสลับระหว่างโหมด SQLite, JSON และ PostgreSQL ได้ทันทีผ่านไฟล์ .env (ตัวแปร DB_MODE) โดยไม่ต้องแก้ไขซอร์สโค้ดแม้แต่บรรทัดเดียว และไม่เสียตรรกะคำนวณกฎเวรหรือข้อมูลใดๆ'
    ],
    { addTrailingGap: false }
  ));

  // =========================================================================
  // CHAPTER 1: SYSTEM OVERVIEW & ARCHITECTURE
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 01',
    'บทที่ 1: ภาพรวมระบบ สถาปัตยกรรม และโครงสร้างไฟล์',
    'ทำความเข้าใจสถาปัตยกรรม 2-Layer Hybrid Persistence และโครงสร้าง 21 ตารางก่อนเริ่มติดตั้ง'
  ));

  parts.push(sectionTitle('1.1 ภาพรวมสถาปัตยกรรม 2-Layer Hybrid Persistence'));
  parts.push(bodyPara(
    'ระบบ Smart Nurse Roster ถูกออกแบบให้รองรับการคำนวณกฎตารางเวรทางการพยาบาลที่ซับซ้อน (เช่น การตรวจเวรชน ND, เพดาน 3 วันติด, โควตาหยุดแยกสาย RN/PN, และเอนจินเกลี่ย OT ยุติธรรมตามขั้นบันได) หลายพันรอบต่อการคลิกเพียงครั้งเดียว โดยผสานความเร็วระดับ < 1 มิลลิวินาทีเข้ากับความมั่นคงระดับ Enterprise ของ PostgreSQL 16+:'
  ));

  const archRows = [
    row(cell(
      para(run('ชั้นที่ 1: ผู้ใช้งาน (Client Portals)', { bold: true, sizePt: 10.5, color: '1E3A8A' }), { align: 'center', spaceAfter: 20 }) +
      para(run('Web Desktop (/) สำหรับหัวหน้าหอผู้ป่วย/Admin   |   Mobile Portal (/mobile, /nurse, /admin) สำหรับพยาบาลและหัวหน้าเวร', { sizePt: 9.5, color: '334155' }), { align: 'center', spaceAfter: 0 }),
      { widthTwips: PAGE_W, shading: 'EFF6FF', padTop: 65, padBottom: 65 }
    )),
    row(cell(
      para(run('▼  HTTP / HTTPS REST JSON API (พอร์ต 3210 หรือผ่าน Nginx :443)  ▼', { bold: true, sizePt: 9, color: '0F766E' }), { align: 'center', spaceAfter: 0 }),
      { widthTwips: PAGE_W, shading: 'FFFFFF', padTop: 28, padBottom: 28 }
    )),
    row(cell(
      para(run('ชั้นที่ 2: Application Server & Multi-Driver Storage Engine (server.js + storageEngine.js)', { bold: true, sizePt: 10.5, color: 'FFFFFF' }), { align: 'center', spaceAfter: 20 }) +
      para(run('• อ่านและคำนวณกฎเวรผ่าน L1 Hot Memory Store (< 1 ms)  • บังคับรอ ACID Commit ลง PostgreSQL สำเร็จก่อนตอบ HTTP Response เสมอ', { sizePt: 9.2, color: 'E2E8F0' }), { align: 'center', spaceAfter: 0 }),
      { widthTwips: PAGE_W, shading: '1E3A8A', padTop: 70, padBottom: 70 }
    )),
    row(cell(
      para(run('▼  Parameterized SQL ($1, $2...) • BEGIN ... COMMIT (Auto-Retry 40001/40P01) • Rollback L1 ทันทีหาก DB ขัดข้อง  ▼', { bold: true, sizePt: 9, color: '0F766E' }), { align: 'center', spaceAfter: 0 }),
      { widthTwips: PAGE_W, shading: 'FFFFFF', padTop: 28, padBottom: 28 }
    )),
    row(cell(
      para(run('ชั้นที่ 3: ฐานข้อมูลถาวร (Persistence Layer — เลือกได้ตามโหมด DB_MODE)', { bold: true, sizePt: 10.5, color: '0F766E' }), { align: 'center', spaceAfter: 20 }) +
      para(run('โหมด Enterprise: PgBouncer (:6432 Transaction Pooling) ➔ PostgreSQL 16+ (:5432 • 21 ตาราง • JSONB • BRIN Index • LISTEN/NOTIFY)\nโหมด Standalone: Built-in node:sqlite (data/nurse_roster.sqlite WAL Mode) หรือ Atomic JSON (data/nurse_roster_db.json)', { sizePt: 9.2, color: '1E293B' }), { align: 'center', spaceAfter: 0 }),
      { widthTwips: PAGE_W, shading: 'F0FDFA', padTop: 65, padBottom: 65 }
    ))
  ];
  parts.push(table([PAGE_W], archRows.join(''), { borderColor: '94A3B8', borderSize: 6, addTrailingGap: true }));

  parts.push(sectionTitle('1.2 โครงสร้างโฟลเดอร์และไฟล์สำคัญของโปรเจกต์'));
  parts.push(styledTable(
    ['พาธไฟล์ / โฟลเดอร์', 'หน้าที่และความสำคัญในการติดตั้ง'],
    [
      [{ text: 'server.js', mono: true, bold: true }, 'ไฟล์หลักสำหรับสตาร์ท HTTP Server, โหลด .env, ควบคุม PostgreSQL Commit Lifecycle และ Shutdown อย่างปลอดภัย'],
      [{ text: 'package.json', mono: true, bold: true }, 'ระบุแพ็กเกจ pg (PostgreSQL Driver) และคำสั่ง npm scripts (start, test, db:check:pg, db:migrate:pg)'],
      [{ text: '.env.example', mono: true, bold: true }, 'ไฟล์ต้นแบบตัวแปรสภาพแวดล้อม (ต้องคัดลอกเป็น .env ก่อนปรับค่าใช้งานจริง)'],
      [{ text: 'start-nurse-roster.bat', mono: true, bold: true }, 'สคริปต์ดับเบิลคลิกสำหรับเปิดเซิร์ฟเวอร์ทันทีบนระบบปฏิบัติการ Windows'],
      [{ text: 'docker-compose.postgres.yml', mono: true, bold: true }, 'ชุดคอนเทนเนอร์ PostgreSQL 16 + PgBouncer สำเร็จรูปสำหรับโหมด Enterprise Production'],
      [{ text: 'schemas/001_nurse_roster_postgres.sql', mono: true, bold: true }, 'สคีมาฐานข้อมูล PostgreSQL ครบทั้ง 21 ตารางแบบ Idempotent (รันซ้ำได้ปลอดภัย 100%)'],
      [{ text: 'scripts/migrate_to_postgres.js', mono: true, bold: true }, 'เครื่องมือตรวจสอบสถานะ PostgreSQL และโอนย้ายข้อมูลจาก SQLite/JSON ขึ้น PostgreSQL'],
      [{ text: 'src/db/storageEngine.js', mono: true, bold: true }, 'ชั้นจัดการฐานข้อมูล Multi-Driver (postgres | node:sqlite | json-file)'],
      [{ text: 'src/db/postgresAdapter.js', mono: true, bold: true }, 'เอนจินเชื่อม PostgreSQL, Parameterized Upsert/Delete 21 ตาราง, ACID Retry และ LISTEN/NOTIFY'],
      [{ text: 'src/routes/ & src/services/', mono: true, bold: true }, 'REST API 14 โมดูล และ Business Logic (กฎเวร, เติมกะ/เกลี่ย OT, สแกนนิ้ว, ค่าตอบแทน, DOCX)'],
      [{ text: 'public/', mono: true, bold: true }, 'ไฟล์หน้าเว็บทั้งหมด (index.html, mobile-login.html, nurse.html, admin.html, CSS, JS, โลโก้)'],
      [{ text: 'data/', mono: true, bold: true }, 'โฟลเดอร์เก็บไฟล์ฐานข้อมูลสำหรับโหมด Standalone (nurse_roster.sqlite / nurse_roster_db.json)'],
      [{ text: 'tests/verify_standalone.js', mono: true, bold: true }, 'ชุดทดสอบอัตโนมัติ 33 หมวด ตรวจสอบทุกกฎคลินิก ความปลอดภัย และ PostgreSQL ครบในคำสั่งเดียว']
    ],
    [3500, PAGE_W - 3500],
    { padY: 46 }
  ));

  parts.push(sectionTitle('1.3 รายชื่อฐานข้อมูลครบทั้ง 21 ตาราง (PostgreSQL 16+ / SQLite)'));
  parts.push(styledTable(
    ['กลุ่มข้อมูล', 'รายชื่อตาราง (Table Names)', 'ลักษณะสำคัญ'],
    [
      [{ text: '1. ข้อมูลหลัก\n(Master Data)', bold: true }, { text: 'm_system_settings, m_nursing_units, nurse_shift_definitions, m_meal_allowance_groups, m_nursing_skills, m_thai_holidays, m_nursing_staff, m_unit_staff_assignments', mono: true }, 'เก็บตั้งค่าระบบ SSOT, แผนก, รหัสกะ, เรตค่าอาหาร, ทักษะ, วันหยุดไทย และทะเบียน RN/PN'],
      [{ text: '2. ความปลอดภัย\n(Auth & Audit)', bold: true }, { text: 'sys_users_auth, sys_sessions, nurse_roster_audit_logs', mono: true }, 'บัญชี RBAC/ABAC เข้ารหัส scrypt, Token Hash SHA-256 และ Audit Trail แบบ Append-Only + BRIN Index'],
      [{ text: '3. ตารางเวร\n& การจอง', bold: true }, { text: 'nurse_monthly_off_quotas, nurse_daily_shift_quotas, nurse_roster_schedules, nurse_shift_swap_requests', mono: true }, 'โควตาหยุดรายเดือน/รายวัน, ตารางเวรรายวัน (Unique staff+date) และคิวคำขอจอง/หยุด/แลกเวร FIFO'],
      [{ text: '4. สแกนนิ้ว\n& เวรส่งต่อ', bold: true }, { text: 'nurse_attendance_logs, nurse_biometric_punches, nurse_attendance_verifications, nurse_shift_handover_sbar', mono: true }, 'เวลาเข้า-ออกงาน, ไฟล์สแกนนิ้วดิบเชื่อม SAP ID (BRIN Index), การรับรองเวลา และ SBAR Handover'],
      [{ text: '5. การเงิน\n& แจ้งเตือน', bold: true }, { text: 'nurse_payroll_monthly_snapshots, notification_outbox', mono: true }, 'ล็อกงวดสรุปค่าตอบแทนรายเดือน (JSONB Snapshot) และคิวแจ้งเตือน Transactional Outbox']
    ],
    [1750, 4856, 3400],
    { addTrailingGap: false, padY: 50 }
  ));

  // =========================================================================
  // CHAPTER 2: PREREQUISITES & SYSTEM REQUIREMENTS
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 02',
    'บทที่ 2: ข้อกำหนดด้านฮาร์ดแวร์ ซอฟต์แวร์ และเครือข่าย',
    'ตรวจสอบความพร้อมของเครื่องเซิร์ฟเวอร์และสิทธิ์เครือข่ายก่อนเริ่มติดตั้งทุกโหมด'
  ));

  parts.push(sectionTitle('2.1 สเปกฮาร์ดแวร์ที่แนะนำ (Hardware Sizing)'));
  parts.push(styledTable(
    ['ทรัพยากร', 'ขนาดเล็ก (1–5 วอร์ด / Standalone)', 'ขนาดกลาง–ใหญ่ทั้งโรงพยาบาล (Enterprise PostgreSQL)'],
    [
      [{ text: 'CPU', bold: true }, '2 vCPU (x64 หรือ ARM64)', '4–8 vCPU (รองรับ Peak การจองเวรพร้อมกันเวลา 08:00 น.)'],
      [{ text: 'RAM (หน่วยความจำ)', bold: true }, 'ขั้นต่ำ 2 GB (แนะนำ 4 GB)', 'ขั้นต่ำ 8 GB (แนะนำ 16 GB สำหรับ Node.js + PostgreSQL + PgBouncer)'],
      [{ text: 'พื้นที่ Disk (SSD)', bold: true }, 'ว่างอย่างน้อย 2 GB', 'ว่างอย่างน้อย 50 GB SSD (รองรับ Audit Trail + Biometric 10 ปี + Backup)'],
      [{ text: 'ระบบปฏิบัติการ (OS)', bold: true }, 'Windows 10/11, Windows Server 2019+, Ubuntu 22.04+, macOS', 'Ubuntu 22.04/24.04 LTS, Rocky/RHEL 9, หรือ Windows Server 2019/2022'],
      [{ text: 'เบราว์เซอร์ผู้ใช้งาน', bold: true }, 'Chrome 110+, Edge 110+, Safari 16+ (ทั้ง PC และมือถือ iOS/Android)', 'Chrome / Edge / Safari รุ่นล่าสุด (แนะนำ HTTPS เมื่อเปิดบนมือถือ)']
    ],
    [2200, 3600, PAGE_W - 5800]
  ));

  parts.push(sectionTitle('2.2 ข้อกำหนดซอฟต์แวร์พื้นฐาน (Software Prerequisites)'));
  parts.push(bullet('Node.js (จำเป็นทุกโหมด): ', 'แนะนำเวอร์ชัน 22.12+ LTS หรือ 24+ LTS (รองรับ Built-in node:sqlite ในตัว) • ขั้นต่ำที่รันได้คือ Node.js v18.0.0 ขึ้นไป'));
  parts.push(bullet('PostgreSQL (เฉพาะโหมด Enterprise): ', 'แนะนำเวอร์ชัน 16.x (รองรับตั้งแต่ 15 ขึ้นไป) พร้อม PgBouncer (Transaction Pooling Mode)'));
  parts.push(bullet('Docker & Docker Compose (เฉพาะเส้นทาง 5A): ', 'Docker Desktop (Windows) หรือ Docker Engine v24+ พร้อมปลั๊กอิน docker compose v2 (Linux)'));
  parts.push(bullet('เวลาของเครื่องเซิร์ฟเวอร์ (Timezone & NTP): ', 'ตั้งค่า Timezone เป็น Asia/Bangkok (UTC+7) และเปิดซิงก์เวลา NTP ให้ตรงเสมอ เพื่อให้เวลาเปิดรอบจอง 08:00 น. และเวลาสแกนนิ้วแม่นยำ 100%'));

  parts.push(sectionTitle('2.3 พอร์ตเครือข่ายและกฎ Firewall (Network & Firewall Matrix)'));
  parts.push(styledTable(
    ['พอร์ต (Port)', 'โปรโตคอล', 'บริการ', 'ทิศทางการเปิด Firewall ที่แนะนำ'],
    [
      [{ text: '3210', mono: true, bold: true, align: 'center' }, 'TCP (HTTP)', 'Smart Nurse Roster App (Node.js)', 'เปิดให้เครือข่ายภายใน รพ. (LAN/VLAN) หรือเปิดเฉพาะ localhost หากใช้ Nginx Proxy'],
      [{ text: '80 / 443', mono: true, bold: true, align: 'center' }, 'TCP (HTTP/S)', 'Nginx / IIS Reverse Proxy (HTTPS)', 'เปิดให้ PC และมือถือในเครือข่าย รพ. เข้าใช้งานผ่านโดเมนภายใน เช่น https://roster.hosp.local'],
      [{ text: '6432', mono: true, bold: true, align: 'center' }, 'TCP', 'PgBouncer Connection Pooler', 'เปิดเฉพาะภายในเครื่อง (127.0.0.1) หรือเฉพาะ IP ของ App Server (ห้ามเปิดสู่สาธารณะ)'],
      [{ text: '5432', mono: true, bold: true, align: 'center' }, 'TCP', 'PostgreSQL 16 Database', 'เปิดเฉพาะภายในเครื่อง (127.0.0.1) หรือ Subnet ของ DB Admin สำหรับ Backup/Maintenance']
    ],
    [1250, 1400, 2900, PAGE_W - 5550],
    { aligns: ['center', 'left', 'left', 'left'] }
  ));

  parts.push(sectionTitle('2.4 คำสั่งตรวจสอบความพร้อมเครื่องก่อนเริ่มติดตั้ง'));
  parts.push(codeBlock('ตรวจสอบบน Windows (เปิด PowerShell ในฐานะ Administrator)', [
    '# 1. ตรวจสอบเวอร์ชัน Node.js และ npm',
    'node -v',
    'npm -v',
    '',
    '# 2. ตรวจสอบว่าพอร์ต 3210 ว่างอยู่หรือไม่ (หากว่างจะไม่แสดงผลลัพธ์)',
    'Get-NetTCPConnection -LocalPort 3210 -ErrorAction SilentlyContinue',
    '',
    '# 3. ตรวจสอบโซนเวลาของเครื่อง (ควรเป็น SE Asia Standard Time = UTC+7)',
    'Get-TimeZone',
    '',
    '# 4. (เฉพาะกรณีใช้ Docker) ตรวจสอบ Docker & Docker Compose',
    'docker --version',
    'docker compose version'
  ]));
  parts.push(codeBlock('ตรวจสอบบน Linux (Ubuntu / Debian / Rocky Linux)', [
    'node -v && npm -v',
    'ss -tulpn | grep 3210 || echo "Port 3210 is available"',
    'timedatectl   # ตรวจสอบ Time zone: Asia/Bangkok (+07)',
    'docker --version && docker compose version   # เฉพาะกรณีใช้ Docker'
  ], { addTrailingGap: false }));

  // =========================================================================
  // CHAPTER 3: BASE PREPARATION (NODE.JS & PROJECT FILES)
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 03',
    'บทที่ 3: การติดตั้ง Node.js และการจัดเตรียมโฟลเดอร์ระบบ',
    'ขั้นตอนพื้นฐานที่ต้องทำเหมือนกันทั้งโหมด Standalone และโหมด Enterprise PostgreSQL'
  ));

  parts.push(stepHeading('STEP 3.1', 'ติดตั้ง Node.js LTS บนระบบปฏิบัติการ Windows'));
  parts.push(bullet('กรณีเครื่องต่ออินเทอร์เน็ตได้: ', 'ดาวน์โหลดตัวติดตั้ง Node.js 22 LTS (หรือ 24 LTS) รุ่น Windows Installer (.msi) 64-bit จาก https://nodejs.org'));
  parts.push(bullet('กรณีเครือข่ายปิด (Offline โรงพยาบาล): ', 'ดาวน์โหลดไฟล์ node-v22.x.x-x64.msi จากเครื่องภายนอก ใส่แฟลชไดรฟ์นำมาติดตั้งบนเซิร์ฟเวอร์ (ไม่ต้องต่ออินเทอร์เน็ตตอนติดตั้ง)'));
  parts.push(bullet('ขั้นตอนระหว่างติดตั้ง (.msi): ', 'กด Next ไปเรื่อยๆ โดยคงตัวเลือก "Add to PATH" ไว้เป็นค่าเริ่มต้น (ไม่จำเป็นต้องติ๊ก "Automatically install the necessary tools / Chocolatey")'));
  parts.push(bullet('ยืนยันผลหลังติดตั้ง: ', 'ปิดและเปิดหน้าต่าง PowerShell ใหม่ แล้วพิมพ์ node -v และ npm -v ต้องแสดงเลขเวอร์ชัน (เช่น v22.14.0 หรือ v24.x.x)'));

  parts.push(stepHeading('STEP 3.2', 'ติดตั้ง Node.js LTS บนระบบปฏิบัติการ Linux (Ubuntu / Debian)'));
  parts.push(codeBlock('คำสั่งติดตั้ง Node.js 22 LTS บน Ubuntu 22.04 / 24.04', [
    'sudo apt update && sudo apt install -y curl ca-certificates gnupg',
    'curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -',
    'sudo apt install -y nodejs',
    '',
    '# ตั้งค่า Timezone ให้เป็นเวลาประเทศไทย (Asia/Bangkok)',
    'sudo timedatectl set-timezone Asia/Bangkok',
    '',
    '# ตรวจสอบเวอร์ชัน',
    'node -v && npm -v'
  ]));

  parts.push(stepHeading('STEP 3.3', 'คัดลอกและจัดวางโฟลเดอร์โปรเจกต์ลงเครื่องเซิร์ฟเวอร์'));
  parts.push(bodyPara(
    'คัดลอกโฟลเดอร์ nurse Appointment ทั้งโฟลเดอร์ไปยังตำแหน่งถาวรบนเครื่องเซิร์ฟเวอร์ แนะนำให้วางในพาธที่ไม่มีอักขระพิเศษและจัดการสิทธิ์ง่าย เช่น:'
  ));
  parts.push(bullet('บน Windows Server: ', 'วางไว้ที่ C:\\Apps\\nurse-roster (หรือ C:\\His-project\\nurse Appointment)'));
  parts.push(bullet('บน Linux Server: ', 'วางไว้ที่ /opt/smart-nurse-roster และตั้งสิทธิ์ให้ผู้ใช้งานระบบเป็นเจ้าของโฟลเดอร์ (chown -R nurseapp:nurseapp /opt/smart-nurse-roster)'));

  parts.push(stepHeading('STEP 3.4', 'ติดตั้งหรือตรวจสอบ Dependencies (node_modules)'));
  parts.push(bodyPara(
    'ระบบนี้ถูกออกแบบให้เบามาก โดยมีแพ็กเกจภายนอกเพียงตัวเดียวคือ pg (PostgreSQL Client Driver) สำหรับโหมด PostgreSQL:'
  ));
  parts.push(codeBlock('กรณีเซิร์ฟเวอร์เชื่อมต่ออินเทอร์เน็ตได้', [
    '# เข้าไปยังโฟลเดอร์ของโปรเจกต์',
    'cd "C:\\Apps\\nurse-roster"     # หรือ cd /opt/smart-nurse-roster บน Linux',
    '',
    '# ติดตั้งแพ็กเกจจาก package-lock.json อย่างแม่นยำ',
    'npm ci --omit=dev'
  ]));
  parts.push(calloutBox(
    'info',
    'กรณีติดตั้งในเครือข่ายปิดของโรงพยาบาล (Air-Gapped / ไม่มีอินเทอร์เน็ต)',
    [
      '1) หากใช้งานโหมด Standalone (SQLite / JSON): ไม่จำเป็นต้องรัน npm install เลย สามารถรัน node server.js ได้ทันที 100%',
      '2) หากใช้งานโหมด PostgreSQL ในเครือข่ายปิด: ให้คัดลอกโฟลเดอร์ node_modules/ จากเครื่องพัฒนาที่รัน npm install เรียบร้อยแล้วติดไปพร้อมโฟลเดอร์โปรเจกต์ (แพ็กเกจ pg เป็น Pure JavaScript 100% ไม่มีไฟล์ C++ Native จึงย้ายข้าม Windows/Linux ได้ทันทีโดยไม่ต้องคอมไพล์ใหม่)'
    ],
    { addTrailingGap: false }
  ));

  // =========================================================================
  // CHAPTER 4: PATH 1 — STANDALONE MODE (SQLITE / JSON)
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 04',
    'บทที่ 4: เส้นทางที่ 1 — การติดตั้งแบบ Standalone (SQLite / JSON)',
    'พร้อมเปิดใช้งานได้ทันทีภายใน 3 นาที ไม่ต้องติดตั้งเซิร์ฟเวอร์ฐานข้อมูลแยก'
  ));

  parts.push(bodyPara(
    'หากต้องการติดตั้งแบบ Enterprise PostgreSQL 16 ให้ข้ามบทนี้ไปปฏิบัติตาม บทที่ 5 ได้ทันที แต่หากต้องการรันแบบ Standalone เพื่อใช้งานเฉพาะวอร์ดหรือทดสอบระบบ ให้ทำตาม 4 ขั้นตอนด้านล่างนี้:'
  ));

  parts.push(stepHeading('STEP 4.1', 'สร้างไฟล์ตั้งค่า .env จากต้นแบบ .env.example'));
  parts.push(codeBlock('สร้างไฟล์ .env (เลือกคำสั่งตามระบบปฏิบัติการ)', [
    '# บน Windows PowerShell:',
    'Copy-Item .env.example .env',
    'notepad .env',
    '',
    '# บน Linux:',
    'cp .env.example .env',
    'nano .env'
  ]));

  parts.push(stepHeading('STEP 4.2', 'กำหนดค่าภายในไฟล์ .env สำหรับโหมด Standalone'));
  parts.push(codeBlock('ตัวอย่างเนื้อหาไฟล์ .env (สำหรับเปิดใช้งานจริงแบบฐานข้อมูลเปล่า)', [
    'PORT=3210',
    'HOSPITAL_NAME=ศูนย์การแพทย์กาญจนาภิเษก',
    'DB_MODE=sqlite',
    'DATA_DIR=./data',
    'SEED_DEMO_DATA=false',
    'CLEAR_ROSTER_PASSWORD=1234'
  ]));
  parts.push(calloutBox(
    'warn',
    'ความแตกต่างสำคัญระหว่าง SEED_DEMO_DATA=false กับ true',
    [
      '• SEED_DEMO_DATA=false (ค่าเริ่มต้น — แนะนำสำหรับใช้งานจริง Production): ระบบจะสร้างฐานข้อมูลเปล่าที่มีเฉพาะรหัสกะมาตรฐาน (D, N, OFF, V, SICK, TRN, EDU) และหน้า First-Run Setup ให้สร้างบัญชีผู้ดูแลระบบ (SUPER_ADMIN) คนแรกเอง',
      '• SEED_DEMO_DATA=true (สำหรับทดลอง/อบรม): ระบบจะเติมข้อมูลจำลอง 4 หอผู้ป่วย (WARD-MED, WARD-SURG, ICU-1, OPD-1), รายชื่อพยาบาล RN/PN ตัวอย่าง และวันหยุดไทยอัตโนมัติ พร้อม PIN กลาง 1234'
    ]
  ));

  parts.push(stepHeading('STEP 4.3', 'สตาร์ทเซิร์ฟเวอร์และยืนยันผลลัพธ์'));
  parts.push(codeBlock('วิธีเปิดเซิร์ฟเวอร์ (เลือกวิธีใดวิธีหนึ่ง)', [
    '# วิธีที่ 1: รันผ่าน npm (ใช้ได้ทั้ง Windows และ Linux)',
    'npm start',
    '',
    '# วิธีที่ 2: รันตรงด้วย Node.js',
    'node server.js',
    '',
    '# วิธีที่ 3: (เฉพาะ Windows) ดับเบิลคลิกไฟล์ start-nurse-roster.bat ในโฟลเดอร์โปรเจกต์'
  ]));

  parts.push(stepHeading('STEP 4.4', 'ตรวจสอบข้อความยืนยันบนหน้าจอ Terminal'));
  parts.push(codeBlock('ข้อความที่ถูกต้องเมื่อเซิร์ฟเวอร์เริ่มทำงานสำเร็จ', [
    '==================================================================',
    'Smart Nurse Roster System (RN & PN | D 07:00-19:00, N 19:00-07:00)',
    'Storage Engine : node:sqlite',
    'Web Application: http://localhost:3210',
    '=================================================================='
  ]));
  parts.push(bodyPara(
    'หมายเหตุ: หากเครื่องติดตั้ง Node.js v18 หรือ v20 (ซึ่งยังไม่มีโมดูล node:sqlite) ระบบจะสลับ Storage Engine เป็น json-file (เก็บใน data/nurse_roster_db.json แบบ Atomic Rename) ให้อัตโนมัติโดยไม่เกิด Error เมื่อเห็นข้อความข้างต้น ให้เปิดเบราว์เซอร์ไปที่ http://localhost:3210 แล้วทำต่อที่ บทที่ 7 ได้เลย',
    { spaceAfter: 0 }
  ));

  // =========================================================================
  // CHAPTER 5: PATH 2 — ENTERPRISE POSTGRESQL 16 + PGBOUNCER
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 05',
    'บทที่ 5: เส้นทางที่ 2 — การติดตั้งแบบ Enterprise PostgreSQL 16 + PgBouncer',
    'รองรับการใช้งานจริงระดับโรงพยาบาล 24/7 ครบทั้ง 21 ตาราง พร้อม ACID Transaction และ Connection Pooling'
  ));

  parts.push(bodyPara(
    'บทนี้แบ่งออกเป็น 3 แนวทางย่อย ได้แก่ 5A (ติดตั้งด้วย Docker Compose — แนะนำสูงสุด), 5B (ติดตั้ง PostgreSQL แบบ Native ไม่ใช้ Docker) และ 5C (วิธีโอนย้ายข้อมูลเดิมจาก SQLite/JSON ขึ้นสู่ PostgreSQL) ให้เลือกปฏิบัติ 5A หรือ 5B เพียงหนึ่งวิธี แล้วทำ 5C หากมีข้อมูลเก่าที่ต้องย้าย'
  ));

  // --- 5A: DOCKER ---
  parts.push(sectionTitle('5A. ติดตั้ง PostgreSQL 16 + PgBouncer ด้วย Docker Compose (แนะนำสูงสุด)'));

  parts.push(stepHeading('STEP 5A.1', 'สร้างไฟล์ .env และกำหนดรหัสผ่านฐานข้อมูลให้ปลอดภัย'));
  parts.push(codeBlock('คัดลอกไฟล์ต้นแบบ .env.example เป็น .env', [
    '# Windows PowerShell:',
    'Copy-Item .env.example .env',
    '',
    '# Linux:',
    'cp .env.example .env'
  ]));
  parts.push(codeBlock('ตัวอย่างไฟล์ .env ฉบับสมบูรณ์สำหรับโหมด Docker PostgreSQL + PgBouncer', [
    'PORT=3210',
    'HOSPITAL_NAME=ศูนย์การแพทย์กาญจนาภิเษก',
    'SEED_DEMO_DATA=false',
    '',
    '# บังคับใช้ฐานข้อมูล PostgreSQL (L1 Hot Memory + L2 ACID Write-Through)',
    'DB_MODE=postgres',
    '',
    '# ตัวแปรสำหรับ Docker Compose (snr-postgres และ snr-pgbouncer)',
    'PGDATABASE=smart_nurse_roster',
    'PGUSER=postgres',
    'PGPASSWORD=ChangeThis_StrongPass_2026!',
    'PG_DIRECT_PORT=5432',
    'PGBOUNCER_PORT=6432',
    '',
    '# ชี้แอปพลิเคชันผ่าน PgBouncer พอร์ต 6432 (รองรับ Burst 1,000 Client Connections)',
    'DATABASE_URL=postgres://postgres:ChangeThis_StrongPass_2026!@127.0.0.1:6432/smart_nurse_roster',
    'PGPOOL_MAX=20',
    'PGSSLMODE=disable'
  ]));
  parts.push(calloutBox(
    'danger',
    'ข้อบังคับความปลอดภัยรหัสผ่านฐานข้อมูล',
    [
      '1) ต้องเปลี่ยนค่า PGPASSWORD และรหัสผ่านใน DATABASE_URL เป็นรหัสผ่านที่แข็งแรง (ยาวอย่างน้อย 16 ตัวอักษร ผสมตัวพิมพ์ใหญ่ เล็ก ตัวเลข และอักขระพิเศษ) และให้ทั้งสองบรรทัดตรงกัน',
      '2) ห้ามนำไฟล์ .env ขึ้น Git Repository เด็ดขาด (ไฟล์ .gitignore ป้องกันไว้ให้แล้ว)',
      '3) หากในรหัสผ่านมีอักขระพิเศษเช่น @ # / ? % ให้เข้ารหัส URL-Encode ในบรรทัด DATABASE_URL หรือใช้วิธีแยกตัวแปร PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD แทน DATABASE_URL'
    ]
  ));

  parts.push(stepHeading('STEP 5A.2', 'เปิดทำงานคอนเทนเนอร์ PostgreSQL 16 และ PgBouncer'));
  parts.push(codeBlock('รันคำสั่งภายในโฟลเดอร์ nurse Appointment', [
    '# 1. สตาร์ท PostgreSQL 16 (snr-postgres) และ PgBouncer (snr-pgbouncer) แบบ Background',
    'docker compose -f docker-compose.postgres.yml up -d',
    '',
    '# 2. ตรวจสอบสถานะคอนเทนเนอร์ (รอประมาณ 5-10 วินาทีจนสถานะเป็น Up (healthy))',
    'docker compose -f docker-compose.postgres.yml ps',
    '',
    '# 3. (ถ้าต้องการดู Log การสร้าง 21 ตารางอัตโนมัติครั้งแรก)',
    'docker logs snr-postgres --tail 50'
  ]));
  parts.push(bodyPara(
    'เมื่อคอนเทนเนอร์ snr-postgres เริ่มทำงานครั้งแรก ไฟล์ schemas/001_nurse_roster_postgres.sql จะถูก Mount เข้าไปใน /docker-entrypoint-initdb.d/ และรันสร้างฐานข้อมูลครบทั้ง 21 ตารางพร้อม B-Tree & BRIN Index ให้อัตโนมัติทันที และเก็บข้อมูลถาวรไว้ใน Docker Volume ชื่อ snr_pgdata'
  ));

  parts.push(stepHeading('STEP 5A.3', 'ตรวจสอบการเชื่อมต่อและยืนยันครบทั้ง 21 ตาราง'));
  parts.push(codeBlock('รันคำสั่งตรวจสอบจากโปรเจกต์', [
    'npm run db:check:pg'
  ]));
  parts.push(codeBlock('ผลลัพธ์ที่ถูกต้องเมื่อเชื่อมต่อ PostgreSQL สำเร็จ', [
    '=========================================================================',
    '[PostgreSQL Migration & Health Tool] ระบบบริหารจัดการตารางเวรทางการพยาบาล',
    '=========================================================================',
    'OK: เชื่อมต่อ PostgreSQL สำเร็จ (Latency: 4 ms)',
    '',
    'สรุปจำนวนแถวปัจจุบันในฐานข้อมูล PostgreSQL (21 ตาราง):',
    '  • m_system_settings                    : 0 แถว',
    '  • nurse_shift_definitions              : 0 แถว',
    '  ... (แสดงครบทั้ง 21 ตารางโดยไม่เกิด Error)'
  ]));

  parts.push(stepHeading('STEP 5A.4', 'สตาร์ทแอปพลิเคชัน Smart Nurse Roster ในโหมด PostgreSQL'));
  parts.push(codeBlock('เปิดเซิร์ฟเวอร์ (ระบบจะเติมรหัสเวรพื้นฐานและค่าตั้งค่าเริ่มต้นลง PostgreSQL อัตโนมัติในครั้งแรก)', [
    'npm start'
  ]));
  parts.push(bodyPara(
    'สังเกตบรรทัด Storage Engine บนหน้าจอจะต้องแสดงเป็น "Storage Engine : postgres" แปลว่าระบบเชื่อมต่อและเปิดทำงานบน PostgreSQL 16 สำเร็จ 100%'
  ));

  // --- 5B: NATIVE POSTGRESQL ---
  parts.push(sectionTitle('5B. ติดตั้ง PostgreSQL 16 แบบ Native (ไม่ใช้ Docker — สำหรับ Windows / Linux Server)'));
  parts.push(bodyPara(
    'ใช้แนวทางนี้เมื่อโรงพยาบาลมีนโยบายติดตั้งฐานข้อมูลลงบน OS โดยตรง หรือใช้เซิร์ฟเวอร์ฐานข้อมูล PostgreSQL กลางที่มีอยู่แล้ว:'
  ));

  parts.push(stepHeading('STEP 5B.1', 'ติดตั้งซอฟต์แวร์ PostgreSQL 16'));
  parts.push(bullet('บน Windows Server: ', 'ดาวน์โหลดตัวติดตั้ง PostgreSQL 16 จาก https://www.enterprisedb.com/downloads/postgres-postgresql-downloads เลือกติดตั้ง PostgreSQL Server, pgAdmin 4 และ Command Line Tools กำหนดรหัสผ่านของ postgres และเลือกพอร์ต 5432'));
  parts.push(codeBlock('บน Ubuntu 22.04 / 24.04 Linux', [
    'sudo apt update',
    'sudo apt install -y postgresql-16 postgresql-client-16',
    'sudo systemctl enable --now postgresql',
    'sudo systemctl status postgresql --no-pager'
  ]));

  parts.push(stepHeading('STEP 5B.2', 'สร้าง User และฐานข้อมูล smart_nurse_roster ด้วยสิทธิ์เฉพาะระบบ'));
  parts.push(codeBlock('รันคำสั่งผ่าน psql (บน Linux ใช้ sudo -u postgres psql | บน Windows เปิด SQL Shell (psql))', [
    '-- 1. สร้าง Role ผู้ใช้งานเฉพาะระบบตารางเวรพยาบาล (เปลี่ยนรหัสผ่านก่อนรัน)',
    "CREATE USER snr_app WITH PASSWORD 'ChangeThis_StrongPass_2026!';",
    '',
    '-- 2. สร้างฐานข้อมูลโดยกำหนด UTF-8 และ Timezone ประเทศไทย',
    "CREATE DATABASE smart_nurse_roster OWNER snr_app ENCODING 'UTF8';",
    "ALTER DATABASE smart_nurse_roster SET timezone TO 'Asia/Bangkok';",
    '',
    '-- 3. มอบสิทธิ์ Schema public ให้ snr_app',
    '\\c smart_nurse_roster',
    'GRANT ALL ON SCHEMA public TO snr_app;'
  ]));

  parts.push(stepHeading('STEP 5B.3', 'รันสคีมาสร้างฐานข้อมูล 21 ตาราง (Idempotent DDL)'));
  parts.push(codeBlock('นำเข้าไฟล์ schemas/001_nurse_roster_postgres.sql (รันซ้ำได้ปลอดภัย)', [
    '# บน Linux:',
    'psql -h 127.0.0.1 -p 5432 -U snr_app -d smart_nurse_roster -f schemas/001_nurse_roster_postgres.sql',
    '',
    '# บน Windows PowerShell (ปรับพาธ psql.exe ตามเวอร์ชันที่ติดตั้ง):',
    '& "C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe" -h 127.0.0.1 -p 5432 -U snr_app -d smart_nurse_roster -f ".\\schemas\\001_nurse_roster_postgres.sql"'
  ]));

  parts.push(stepHeading('STEP 5B.4', 'ตั้งค่าไฟล์ .env ชี้ไปยัง Native PostgreSQL และทดสอบ'));
  parts.push(codeBlock('ตัวอย่างไฟล์ .env เมื่อใช้ Native PostgreSQL แบบแยกตัวแปร PG*', [
    'PORT=3210',
    'HOSPITAL_NAME=ศูนย์การแพทย์กาญจนาภิเษก',
    'SEED_DEMO_DATA=false',
    'DB_MODE=postgres',
    '',
    'PGHOST=127.0.0.1',
    'PGPORT=5432',
    'PGDATABASE=smart_nurse_roster',
    'PGUSER=snr_app',
    'PGPASSWORD=ChangeThis_StrongPass_2026!',
    'PGPOOL_MAX=20',
    'PGSSLMODE=disable'
  ]));
  parts.push(codeBlock('ทดสอบการเชื่อมต่อและสตาร์ทเซิร์ฟเวอร์', [
    'npm run db:check:pg',
    'npm start'
  ]));

  // --- 5C: MIGRATION ---
  parts.push(sectionTitle('5C. การโอนย้ายข้อมูลเดิมจาก SQLite / JSON ขึ้นสู่ PostgreSQL (Zero Data Loss)'));
  parts.push(bodyPara(
    'สำหรับหน่วยงานที่เคยเปิดใช้งานแบบ Standalone (มีไฟล์ data/nurse_roster.sqlite หรือ data/nurse_roster_db.json อยู่แล้ว) และต้องการย้ายข้อมูลทั้งหมดขึ้น PostgreSQL โดยไม่ต้องคีย์ข้อมูลใหม่:'
  ));

  parts.push(stepHeading('STEP 5C.1', 'หยุดเซิร์ฟเวอร์เดิมและสำรองไฟล์ข้อมูลต้นทาง'));
  parts.push(codeBlock('สำรองโฟลเดอร์ ./data ไว้ก่อนโอนย้ายเสมอ', [
    '# บน Windows PowerShell:',
    'Copy-Item -Recurse -Path .\\data -Destination ".\\data_backup_$(Get-Date -Format yyyyMMdd_HHmmss)"',
    '',
    '# บน Linux:',
    'cp -r ./data "./data_backup_$(date +%Y%m%d_%H%M%S)"'
  ]));

  parts.push(stepHeading('STEP 5C.2', 'รันสคริปต์โอนย้ายข้อมูลครบทั้ง 21 ตารางในคำสั่งเดียว'));
  parts.push(codeBlock('โอนย้ายจาก SQLite (ค่าเริ่มต้น) หรือระบุ --source=json หากต้นทางเป็นไฟล์ JSON', [
    '# กรณีต้นทางเป็น data/nurse_roster.sqlite:',
    'npm run db:migrate:pg',
    '',
    '# กรณีต้นทางเป็น data/nurse_roster_db.json:',
    'node scripts/migrate_to_postgres.js --source=json'
  ]));
  parts.push(bodyPara(
    'สคริปต์จะอ่านข้อมูลต้นทางทุกตาราง ส่งขึ้น PostgreSQL ภายใน ACID Transaction เดียวแบบ Idempotent (ON CONFLICT DO UPDATE) พร้อมรีเซ็ต Sequence ID ของตารางอัตโนมัติ (syncIdentitySequences) และพิมพ์ตารางสรุปจำนวนแถวเปรียบเทียบระหว่าง "ต้นทาง" กับ "PostgreSQL" ครบทั้ง 21 ตารางให้ตรวจสอบความถูกต้องทันที'
  ));

  parts.push(stepHeading('STEP 5C.3', 'สลับโหมดเป็น PostgreSQL และเปิดใช้งาน'));
  parts.push(bullet('1. แก้ไขไฟล์ .env: ', 'ยืนยันว่า DB_MODE=postgres และกำหนด DATABASE_URL หรือ PGHOST/PGPASSWORD ครบถ้วน'));
  parts.push(bullet('2. สตาร์ทเซิร์ฟเวอร์: ', 'รัน npm start (หรือรีสตาร์ท Service) แล้วตรวจยืนยันว่าหน้าเว็บแสดงแผนก บุคลากร และตารางเวรเดิมครบ 100%'));

  // =========================================================================
  // CHAPTER 6: .ENV COMPLETE REFERENCE (ALL 16 VARIABLES)
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 06',
    'บทที่ 6: ตารางคู่มือตัวแปรสภาพแวดล้อมครบทั้ง 16 ตัวแปร (.env)',
    'อ้างอิงทุกตัวแปรที่ซอร์สโค้ดระบบรองรับ พร้อมค่าเริ่มต้นและข้อแนะนำด้านความปลอดภัย'
  ));

  parts.push(styledTable(
    ['ชื่อตัวแปร (.env)', 'ค่าเริ่มต้น', 'ค่าที่รองรับ / หน้าที่และคำแนะนำ Production'],
    [
      [{ text: 'PORT', mono: true, bold: true }, { text: '3210', mono: true }, 'หมายเลขพอร์ต HTTP ของแอปพลิเคชัน (เปลี่ยนได้หากชนกับบริการอื่น)'],
      [{ text: 'HOSPITAL_NAME', mono: true, bold: true }, 'ศูนย์การแพทย์กาญจนาภิเษก', 'ชื่อโรงพยาบาลเริ่มต้นบนหัวเอกสาร (ภายหลังแก้สดได้จากหน้าตั้งค่าระบบและจะเก็บลง DB)'],
      [{ text: 'DB_MODE', mono: true, bold: true }, { text: 'auto', mono: true }, 'โหมดฐานข้อมูล: auto (ใช้ PG อัตโนมัติถ้ามี DATABASE_URL/PGHOST), postgres, sqlite, หรือ json'],
      [{ text: 'DATA_DIR', mono: true, bold: true }, { text: './data', mono: true }, 'โฟลเดอร์เก็บไฟล์ฐานข้อมูลสำหรับโหมด sqlite / json (ไม่ใช้เมื่อ DB_MODE=postgres)'],
      [{ text: 'SEED_DEMO_DATA', mono: true, bold: true }, { text: 'false', mono: true }, 'false = Production เปล่า (แนะนำ) • true = เติม 4 แผนกและข้อมูลพยาบาลตัวอย่างเพื่อทดสอบ'],
      [{ text: 'CLEAR_ROSTER_PASSWORD', mono: true, bold: true }, { text: '1234', mono: true }, 'PIN กลางตั้งต้นสำหรับยืนยันล้างตาราง/อนุมัติ (ควรเปลี่ยนทันทีตอน First-Run Setup)'],
      [{ text: 'DATABASE_URL', mono: true, bold: true }, '(ว่าง)', 'Connection URI เส้นเดียว เช่น postgres://user:pass@127.0.0.1:6432/smart_nurse_roster (มีลำดับความสำคัญเหนือ PGHOST)'],
      [{ text: 'PGHOST', mono: true, bold: true }, { text: '127.0.0.1', mono: true }, 'IP หรือ Hostname ของเซิร์ฟเวอร์ PostgreSQL / PgBouncer (ใช้เมื่อไม่ได้ตั้ง DATABASE_URL)'],
      [{ text: 'PGPORT', mono: true, bold: true }, { text: '5432', mono: true }, 'พอร์ตของ PostgreSQL (5432) หรือ PgBouncer (6432)'],
      [{ text: 'PGDATABASE', mono: true, bold: true }, { text: 'smart_nurse_roster', mono: true }, 'ชื่อฐานข้อมูลบนเซิร์ฟเวอร์ PostgreSQL'],
      [{ text: 'PGUSER', mono: true, bold: true }, { text: 'postgres', mono: true }, 'ชื่อบัญชีผู้ใช้ฐานข้อมูล (Production แนะนำสร้าง Role เฉพาะ เช่น snr_app)'],
      [{ text: 'PGPASSWORD', mono: true, bold: true }, '(ว่าง)', 'รหัสผ่านฐานข้อมูล PostgreSQL (ห้ามว่างและห้ามใช้รหัสผ่านเดาง่ายใน Production)'],
      [{ text: 'PGPOOL_MAX', mono: true, bold: true }, { text: '20', mono: true }, 'จำนวน Connection สูงสุดใน Node.js Pool ต่อ 1 Instance (ปรับเป็น 20–40 เมื่อมีผู้ใช้งานสูง)'],
      [{ text: 'PGSSLMODE', mono: true, bold: true }, '(ไม่เปิด)', 'disable = ไม่ใช้ SSL (ภายในเครื่องเดียวกัน) • require = บังคับ SSL (ข้ามเครื่อง/Cloud) • no-verify = ใช้ SSL แบบ Self-Signed'],
      [{ text: 'PG_IDLE_TIMEOUT_MS', mono: true, bold: true }, { text: '30000', mono: true }, 'เวลาตัด Idle Connection ใน Pool (มิลลิวินาที • ค่าเริ่มต้น 30 วินาที)'],
      [{ text: 'PG_CONNECT_TIMEOUT_MS', mono: true, bold: true }, { text: '8000', mono: true }, 'เวลารอเชื่อมต่อ PostgreSQL สูงสุดก่อน Timeout (มิลลิวินาที • ค่าเริ่มต้น 8 วินาที)']
    ],
    [2450, 2100, PAGE_W - 4550],
    { addTrailingGap: false, padY: 46 }
  ));

  // =========================================================================
  // CHAPTER 7: FIRST-RUN SETUP & MASTER DATA ONBOARDING
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 07',
    'บทที่ 7: การตั้งค่าเปิดระบบครั้งแรก (First-Run Setup & Onboarding)',
    'ขั้นตอนหลังเปิดเซิร์ฟเวอร์สำเร็จจนพร้อมให้หัวหน้าพยาบาลและพยาบาลทั้งโรงพยาบาลใช้งานจริง'
  ));

  parts.push(sectionTitle('7.1 ช่องทางเข้าใช้งานทั้ง 4 หน้า (Application URLs)'));
  parts.push(styledTable(
    ['เส้นทาง URL', 'กลุ่มผู้ใช้งาน', 'หน้าที่ของหน้าจอ'],
    [
      [{ text: 'http://<IP>:3210/', mono: true, bold: true }, 'หัวหน้าพยาบาล / Admin / ผู้บริหาร', 'หน้าเว็บ Desktop หลัก: จัดตารางเวร Matrix, เติมกะ/เกลี่ย OT, กระทบยอดสแกนนิ้ว, คำนวณค่าตอบแทน, แดชบอร์ดผู้บริหาร, ตั้งค่า Master Data'],
      [{ text: 'http://<IP>:3210/mobile', mono: true, bold: true }, 'พยาบาล (RN/PN) และ หัวหน้าเวร', 'หน้าล็อกอินรวมบนมือถือ (Unified Login — นำทางอัตโนมัติตามสิทธิ์ RBAC/ABAC ไปยัง /nurse หรือ /admin)'],
      [{ text: 'http://<IP>:3210/nurse', mono: true, bold: true }, 'พยาบาลวิชาชีพ (RN) / ผู้ช่วยฯ (PN)', 'พอร์ทัลมือถือส่วนตัว: ดูตารางเวรตัวเอง, จองกะ D/N, ขอหยุดล่วงหน้า, ขอแลกเวร และตรวจชั่วโมง/ค่าเวรประมาณการ'],
      [{ text: 'http://<IP>:3210/admin', mono: true, bold: true }, 'หัวหน้าหอผู้ป่วย / หัวหน้าเวร', 'พอร์ทัลอนุมัติบนมือถือ: ตรวจคิวคำขอจอง/หยุด/แลกเวร FIFO พร้อม Pre-check กฎเหล็กและอนุมัติได้ทันที']
    ],
    [2550, 2350, PAGE_W - 4900]
  ));

  parts.push(stepHeading('STEP 7.2', 'สร้างบัญชีผู้ดูแลระบบคนแรก (First-Run Setup)'));
  parts.push(bodyPara(
    'เมื่อเปิด http://localhost:3210/ ครั้งแรกบนฐานข้อมูลเปล่า (SEED_DEMO_DATA=false) ระบบจะตรวจพบว่ายังไม่มีผู้ดูแลระบบและแสดงแบบฟอร์ม "ตั้งค่าผู้ดูแลระบบคนแรก (First-Run Setup)" อัตโนมัติ ให้กรอกข้อมูลให้ครบ:'
  ));
  parts.push(bullet('1. ชื่อหน่วยงาน / โรงพยาบาล: ', 'เช่น ศูนย์การแพทย์กาญจนาภิเษก (จะแสดงบนหัวกระดาษรายงาน DOCX และหน้าจอทุกโมดูล)'));
  parts.push(bullet('2. ชื่อ-นามสกุล ผู้ดูแลระบบ / หัวหน้าพยาบาล: ', 'ชื่อจริงที่ใช้บันทึกลงใน Audit Trail ทุกครั้งที่มีการแก้ไข'));
  parts.push(bullet('3. Username เข้าสู่ระบบ: ', 'ความยาวอย่างน้อย 3 ตัวอักษร เช่น admin หรือ headnurse'));
  parts.push(bullet('4. PIN 4 หลัก: ', 'รหัสยืนยันความปลอดภัยสำหรับล้างตารางและเข้าสู่ระบบทางมือถือ'));
  parts.push(bullet('5. รหัสผ่านและยืนยันรหัสผ่าน: ', 'ความยาวอย่างน้อย 4 ตัวอักษร (Production แนะนำ 10+ ตัวอักษร ระบบเข้ารหัสด้วย scrypt + random salt อัตโนมัติ)'));
  parts.push(bullet('6. กดปุ่ม "สร้างบัญชีผู้ดูแลระบบและเข้าใช้งาน": ', 'ระบบจะสร้างบัญชีสิทธิ์ SUPER_ADMIN และพาเข้าสู่หน้าหลักทันที'));

  parts.push(sectionTitle('7.3 ลำดับการตั้งค่า Master Data ก่อนเปิดให้พยาบาลใช้งานจริง (6 ขั้นตอน)'));
  parts.push(calloutBox(
    'tip',
    'ควรตั้งค่า Master Data ตามลำดับ 1 ➔ 6 เพื่อป้องกันข้อมูลอ้างอิงไม่ครบ',
    [
      'ขั้นที่ 1 — เมนู "Master เกณฑ์การลงเวลา & การหัก/ระงับค่าตอบแทน": ตั้งกติกาจองเวรล่วงหน้า (เปิด/ปิด, จำนวนเดือนสูงสุด เช่น 2 เดือน, วันที่เปิดรอบ เช่น วันที่ 1, เวลาเปิดรอบ เช่น 08:00 น.) และเกณฑ์สแกนนิ้ว (Grace Period, โควตาลืมสแกน, สูตรหักเงิน)',
      'ขั้นที่ 2 — เมนู "จัดการหอผู้ป่วย / แผนก": สร้างแผนก/วอร์ดทั้งหมด พร้อมกำหนดเกณฑ์อัตรากำลังขั้นต่ำ–สูงสุดแยกสาย RN/PN (กะ D และกะ N) และโควตาวันหยุดมาตรฐานต่อเดือน',
      'ขั้นที่ 3 — เมนู "Master รหัสเวร & อัตราค่าตอบแทน": ตรวจสอบอัตราค่าผลัด, ค่า OT, ค่าหัวหน้าเวร (In-Charge) และสร้างกลุ่มค่าอาหาร (Meal Allowance Groups)',
      'ขั้นที่ 4 — เมนู "วันหยุดนักขัตฤกษ์ไทย": ตรวจสอบปฏิทินวันหยุดประจำปี กดซิงก์วันหยุดล่าสุด หรือเพิ่มวันหยุดพิเศษของโรงพยาบาล',
      'ขั้นที่ 5 — เมนู "ทะเบียนบุคลากร & บัญชีผู้ใช้": เพิ่มรายชื่อพยาบาล RN/PN (ระบุ SAP ID ให้ตรงกับเครื่องสแกนนิ้ว, เลือกกลุ่มค่าอาหาร, ผูกเข้าหอผู้ป่วย) และตั้งสิทธิ์ RBAC/ABAC ให้หัวหน้าแต่ละวอร์ด',
      'ขั้นที่ 6 — ทดสอบ Workflow ครบวงจร: ทดสอบให้พยาบาล 1 คน ล็อกอินผ่าน /mobile จองกะและขอหยุด จากนั้นให้หัวหน้าหอผู้ป่วยอนุมัติและลองกด "เติมกะ & เกลี่ย D:N" แล้วส่งออกรายงาน .docx ตรวจสอบความถูกต้อง'
    ],
    { addTrailingGap: false }
  ));

  // =========================================================================
  // CHAPTER 8: PRODUCTION 24/7 SERVICE & HTTPS REVERSE PROXY
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 08',
    'บทที่ 8: การตั้งค่าให้ระบบทำงาน 24/7 อัตโนมัติ และ HTTPS Reverse Proxy',
    'ป้องกันเซิร์ฟเวอร์ดับเมื่อปิดหน้าต่าง Terminal และเข้ารหัสการสื่อสารด้วย TLS 1.3 (HTTPS)'
  ));

  parts.push(stepHeading('STEP 8.1', 'รันอัตโนมัติ 24/7 บน Windows Server (เลือกใช้ PM2 หรือ NSSM)'));
  parts.push(bodyPara(
    'ไม่แนะนำให้เปิดทิ้งไว้ด้วยหน้าต่าง cmd/PowerShell ในการใช้งานจริง เพราะหากปิดหน้าต่างหรือรีบูตเครื่องเซิร์ฟเวอร์ ระบบจะหยุดทำงาน ให้ติดตั้งเป็น Service ดังนี้:'
  ));
  parts.push(codeBlock('วิธีที่ 1 (แนะนำบน Windows): ใช้ PM2 + pm2-windows-startup', [
    '# 1. ติดตั้ง PM2 แบบ Global',
    'npm install -g pm2 pm2-windows-startup',
    'pm2-startup install',
    '',
    '# 2. สตาร์ทระบบ Smart Nurse Roster ผ่าน PM2',
    'cd "C:\\Apps\\nurse-roster"',
    'pm2 start server.js --name "smart-nurse-roster" --time',
    '',
    '# 3. บันทึกรายการเพื่อให้เปิดอัตโนมัติหลัง Windows รีบูต',
    'pm2 save',
    '',
    '# คำสั่งดูแลประจำวัน:',
    'pm2 status',
    'pm2 logs smart-nurse-roster --lines 100',
    'pm2 restart smart-nurse-roster'
  ]));
  parts.push(codeBlock('วิธีที่ 2 (Windows Service แท้สำหรับเครือข่ายปิด): ใช้ NSSM', [
    '# ดาวน์โหลด nssm.exe แล้วรันใน PowerShell (Administrator):',
    'nssm install SmartNurseRoster "C:\\Program Files\\nodejs\\node.exe" "server.js"',
    'nssm set SmartNurseRoster AppDirectory "C:\\Apps\\nurse-roster"',
    'nssm set SmartNurseRoster AppStdout "C:\\Apps\\nurse-roster\\logs\\stdout.log"',
    'nssm set SmartNurseRoster AppStderr "C:\\Apps\\nurse-roster\\logs\\stderr.log"',
    'nssm set SmartNurseRoster Start SERVICE_AUTO_START',
    'nssm start SmartNurseRoster'
  ]));

  parts.push(stepHeading('STEP 8.2', 'รันอัตโนมัติ 24/7 บน Linux Server ด้วย systemd Service'));
  parts.push(codeBlock('สร้างไฟล์ /etc/systemd/system/smart-nurse-roster.service', [
    '[Unit]',
    'Description=Smart Nurse Roster System (RN & PN 12h D/N)',
    'After=network.target postgresql.service docker.service',
    '',
    '[Service]',
    'Type=simple',
    'User=nurseapp',
    'WorkingDirectory=/opt/smart-nurse-roster',
    'ExecStart=/usr/bin/node /opt/smart-nurse-roster/server.js',
    'Restart=always',
    'RestartSec=5',
    'Environment=NODE_ENV=production',
    'Environment=TZ=Asia/Bangkok',
    'StandardOutput=journal',
    'StandardError=journal',
    '',
    '[Install]',
    'WantedBy=multi-user.target'
  ]));
  parts.push(codeBlock('เปิดใช้งาน Service และตรวจสอบสถานะบน Linux', [
    'sudo systemctl daemon-reload',
    'sudo systemctl enable --now smart-nurse-roster',
    'sudo systemctl status smart-nurse-roster --no-pager',
    'sudo journalctl -u smart-nurse-roster -f   # ดู Log แบบ Real-Time'
  ]));

  parts.push(stepHeading('STEP 8.3', 'ตั้งค่า Nginx Reverse Proxy + HTTPS (TLS 1.3)'));
  parts.push(bodyPara(
    'เพื่อให้พยาบาลใช้งานผ่านมือถือได้อย่างปลอดภัยตามมาตรฐาน PDPA / ISO 27001 ควรวาง Nginx ด้านหน้าเพื่อทำ HTTPS Termination (รองรับอัปโหลดไฟล์สแกนนิ้วขนาดใหญ่ถึง 25 MB):'
  ));
  parts.push(codeBlock('ตัวอย่างคอนฟิก /etc/nginx/sites-available/smart-nurse-roster', [
    'server {',
    '    listen 443 ssl http2;',
    '    server_name roster.hospital.local;',
    '',
    '    ssl_certificate     /etc/ssl/certs/hospital-roster.crt;',
    '    ssl_certificate_key /etc/ssl/private/hospital-roster.key;',
    '    ssl_protocols       TLSv1.2 TLSv1.3;',
    '    client_max_body_size 25M;',
    '',
    '    location / {',
    '        proxy_pass http://127.0.0.1:3210;',
    '        proxy_http_version 1.1;',
    '        proxy_set_header Host $host;',
    '        proxy_set_header X-Real-IP $remote_addr;',
    '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
    '        proxy_set_header X-Forwarded-Proto $scheme;',
    '        proxy_read_timeout 120s;',
    '    }',
    '}'
  ]));
  parts.push(codeBlock('เปิดกฎ Windows Firewall กรณีให้เครื่องอื่นในวง LAN เข้าพอร์ต 3210 โดยตรง', [
    'New-NetFirewallRule -DisplayName "Smart Nurse Roster HTTP 3210" -Direction Inbound -Protocol TCP -LocalPort 3210 -Action Allow'
  ], { addTrailingGap: false }));

  // =========================================================================
  // CHAPTER 9: VERIFICATION, AUTOMATED TESTS & HEALTH PROBES
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 09',
    'บทที่ 9: การตรวจสอบความสมบูรณ์หลังติดตั้งและตรวจรับระบบ',
    'ยืนยันความพร้อม 100% ด้วยชุดทดสอบอัตโนมัติ 33 หมวด, Health Probes และ Go-Live Checklist'
  ));

  parts.push(stepHeading('STEP 9.1', 'รันชุดทดสอบอัตโนมัติครบทั้ง 33 หมวด (Zero-Regression Verification)'));
  parts.push(bodyPara(
    'หลังติดตั้งเสร็จหรือหลังอัปเดตเวอร์ชันทุกครั้ง ให้รันชุดทดสอบอัตโนมัติซึ่งสร้างเซิร์ฟเวอร์ทดสอบชั่วคราวแยกต่างหาก (ไม่แตะต้องฐานข้อมูล Production จริง):'
  ));
  parts.push(codeBlock('คำสั่งรันชุดทดสอบอัตโนมัติ', [
    '# 1. ทดสอบเต็มรูปแบบครบทั้ง 33 หมวด (ใช้เวลาประมาณ 30 วินาที)',
    'npm test',
    '',
    '# 2. ตรวจด่วนเฉพาะการโหลดไฟล์ JS/CSS ทั้งหมด (~1 วินาที)',
    'node tests/verify_standalone.js --only=bundle'
  ]));
  parts.push(bodyPara(
    'เกณฑ์ผ่าน: ต้องแสดงข้อความ "[ALL PASSED] ผ่านการทดสอบระบบ Standalone Smart Nurse Roster ครบทั้ง 33 หมวด 100%!" และ Exit Code = 0'
  ));

  parts.push(stepHeading('STEP 9.2', 'ตรวจสอบ Health Probes ทั้ง 3 เส้น (เหมาะสำหรับ Monitoring / Load Balancer)'));
  parts.push(codeBlock('คำสั่งทดสอบ Health Endpoints (ไม่ต้องใช้ Token)', [
    '# บน Windows PowerShell:',
    'Invoke-RestMethod http://127.0.0.1:3210/api/health/live',
    'Invoke-RestMethod http://127.0.0.1:3210/api/health/ready',
    'Invoke-RestMethod http://127.0.0.1:3210/api/health',
    '',
    '# บน Linux (curl):',
    'curl -s http://127.0.0.1:3210/api/health/live',
    'curl -s http://127.0.0.1:3210/api/health/ready'
  ]));
  parts.push(codeBlock('ตัวอย่าง JSON Response ที่ถูกต้องจาก GET /api/health/ready (โหมด PostgreSQL)', [
    '{',
    '  "success": true,',
    '  "status": "ready",',
    '  "storageDriver": "postgres",',
    '  "database": {',
    '    "healthy": true,',
    '    "driver": "postgres",',
    '    "latencyMs": 3,',
    '    "totalPoolCount": 2,',
    '    "idlePoolCount": 2,',
    '    "waitingPoolCount": 0,',
    '    "hasPendingWrites": false',
    '  }',
    '}'
  ]));

  parts.push(sectionTitle('9.3 เช็กลิสต์ตรวจรับระบบก่อนเปิดใช้งานจริง (Go-Live Sign-Off Checklist)'));
  parts.push(checklistItem('1. เวลาเครื่องเซิร์ฟเวอร์ตรงตามเวลาประเทศไทย (Asia/Bangkok, UTC+7) และเปิดซิงก์ NTP แล้ว'));
  parts.push(checklistItem('2. ตั้งค่าไฟล์ .env ครบถ้วน (SEED_DEMO_DATA=false, รหัสผ่าน PGPASSWORD แข็งแรง และไม่ได้เก็บ .env ใน Git)'));
  parts.push(checklistItem('3. คอนเทนเนอร์/บริการฐานข้อมูล PostgreSQL ทำงานสถานะ Healthy และตรวจผ่าน npm run db:check:pg ครบ 21 ตาราง'));
  parts.push(checklistItem('4. GET /api/health/live คืนค่า HTTP 200 ("alive") และ GET /api/health/ready คืนค่า HTTP 200 ("healthy": true)'));
  parts.push(checklistItem('5. รัน npm test ผ่านครบทั้ง 33 หมวด 100% (Exit Code 0)'));
  parts.push(checklistItem('6. สร้างบัญชี SUPER_ADMIN คนแรกและตั้ง PIN กลางใหม่แทน 1234 เรียบร้อยแล้ว'));
  parts.push(checklistItem('7. ตั้งค่า Master Data ครบทั้ง หอผู้ป่วย, รหัสเวร, อัตราค่าตอบแทน, กลุ่มค่าอาหาร, เกณฑ์สแกนนิ้ว และวันหยุดไทย'));
  parts.push(checklistItem('8. นำเข้าทะเบียนบุคลากร RN/PN พร้อม SAP ID และผูกสิทธิ์ RBAC/ABAC หัวหน้าแต่ละวอร์ดเรียบร้อย'));
  parts.push(checklistItem('9. ทดสอบเปิดหน้า /mobile บนโทรศัพท์มือถือจริงในเครือข่าย Wi-Fi โรงพยาบาล (iOS & Android) ล็อกอินและจองกะได้'));
  parts.push(checklistItem('10. ทดสอบส่งออกรายงานค่าตอบแทน (.docx) และไฟล์ Excel (.csv) เปิดอ่านภาษาไทยได้สมบูรณ์'));
  parts.push(checklistItem('11. ตั้งค่า Background Service (PM2 / NSSM / systemd) และทดสอบรีบูตเครื่องแล้วระบบเปิดเองอัตโนมัติ'));
  parts.push(checklistItem('12. ตั้งตารางเวลา Backup ฐานข้อมูลอัตโนมัติทุกวันและทดสอบกู้คืนไฟล์ Backup ลงเครื่องสำรองสำเร็จแล้ว'));

  // =========================================================================
  // CHAPTER 10: BACKUP, DISASTER RECOVERY & TROUBLESHOOTING
  // =========================================================================
  parts.push(chapterBanner(
    'CHAPTER 10',
    'บทที่ 10: การสำรองข้อมูล การกู้คืน และแก้ไขปัญหาที่พบบ่อย',
    'แนวทางปฏิบัติมาตรฐาน 24/7 สำหรับดูแลรักษาฐานข้อมูลและแก้เหตุขัดข้องอย่างรวดเร็ว'
  ));

  parts.push(stepHeading('STEP 10.1', 'การสำรองและกู้คืนข้อมูล โหมด PostgreSQL (แนะนำตั้งอัตโนมัติทุกวัน 02:00 น.)'));
  parts.push(codeBlock('คำสั่ง Backup ฐานข้อมูล PostgreSQL เป็นไฟล์บีบอัด (.dump)', [
    '# กรณีรันผ่าน Docker (snr-postgres):',
    'docker exec -t snr-postgres pg_dump -U postgres -d smart_nurse_roster -Fc > backup_snr_20261226.dump',
    '',
    '# กรณีติดตั้ง Native PostgreSQL (Linux):',
    'pg_dump -h 127.0.0.1 -p 5432 -U snr_app -d smart_nurse_roster -Fc -f /backups/snr_$(date +%Y%m%d_%H%M).dump',
    '',
    '# ตัวอย่าง Cron Job บน Linux (สำรองทุกวันตี 2 และลบไฟล์เก่าเกิน 30 วัน):',
    '0 2 * * * pg_dump -U snr_app -Fc smart_nurse_roster > /backups/snr_$(date +\\%Y\\%m\\%d).dump && find /backups -name "snr_*.dump" -mtime +30 -delete'
  ]));
  parts.push(codeBlock('คำสั่งกู้คืนข้อมูล (Restore) จากไฟล์ .dump กรณีเกิดเหตุฉุกเฉิน', [
    '# 1. หยุดแอปพลิเคชัน Smart Nurse Roster ชั่วคราวก่อน Restore',
    '# 2. กู้คืนข้อมูล (กรณี Docker):',
    'cat backup_snr_20261226.dump | docker exec -i snr-postgres pg_restore -U postgres -d smart_nurse_roster --clean --if-exists',
    '',
    '# 2. กู้คืนข้อมูล (กรณี Native PostgreSQL):',
    'pg_restore -h 127.0.0.1 -p 5432 -U snr_app -d smart_nurse_roster --clean --if-exists backup_snr_20261226.dump',
    '',
    '# 3. เปิดแอปพลิเคชันกลับขึ้นมาใหม่ (ระบบจะโหลดข้อมูลทั้ง 21 ตารางจาก PostgreSQL เข้า L1 Memory ทันที)'
  ]));

  parts.push(stepHeading('STEP 10.2', 'การสำรองและกู้คืนข้อมูล โหมด Standalone (SQLite / JSON)'));
  parts.push(bullet('การสำรองข้อมูล (Backup): ', 'คัดลอกทั้งโฟลเดอร์ ./data (รวมไฟล์ nurse_roster.sqlite, nurse_roster.sqlite-wal, nurse_roster.sqlite-shm หรือ nurse_roster_db.json) ไปเก็บไว้ที่ไดรฟ์สำรอง/NAS ทุกวัน'));
  parts.push(bullet('การกู้คืนข้อมูล (Restore): ', 'หยุดเซิร์ฟเวอร์ (npm/PM2) ➔ นำไฟล์โฟลเดอร์ ./data ที่สำรองไว้มาวางทับ ➔ สตาร์ทเซิร์ฟเวอร์ใหม่'));

  parts.push(sectionTitle('10.3 ตารางแก้ไขปัญหาที่พบบ่อย (Troubleshooting Guide — 10 กรณีหลัก)'));
  parts.push(styledTable(
    ['อาการ / ข้อความ Error ที่พบ', 'สาเหตุที่เป็นไปได้', 'วิธีแก้ไขอย่างรวดเร็ว'],
    [
      [
        { text: 'Error: listen EADDRINUSE :::3210', mono: true, color: '991B1B' },
        'มีโปรเซสอื่นหรือเซิร์ฟเวอร์รอบเก่ากำลังใช้พอร์ต 3210 อยู่',
        'ตรวจสอบและปิดโปรเซสเดิม หรือเปลี่ยน PORT=3220 ในไฟล์ .env แล้วรันใหม่'
      ],
      [
        { text: 'PGPASSWORD: กรุณาตั้งค่า PGPASSWORD ในไฟล์ .env', mono: true, color: '991B1B' },
        'ยังไม่ได้สร้างไฟล์ .env หรือลืมตั้งค่า PGPASSWORD ก่อนรัน Docker Compose',
        'คัดลอก .env.example เป็น .env แล้วกรอก PGPASSWORD ให้เรียบร้อย จากนั้นรัน docker compose ใหม่'
      ],
      [
        { text: 'ECONNREFUSED 127.0.0.1:6432 หรือ :5432', mono: true, color: '991B1B' },
        'ฐานข้อมูล PostgreSQL หรือ PgBouncer ยังไม่เริ่มทำงาน หรือระบุพอร์ตผิด',
        'รัน docker compose -f docker-compose.postgres.yml ps หรือตรวจ service postgresql ว่าเปิดอยู่และพอร์ตตรงกับ .env'
      ],
      [
        { text: 'password authentication failed for user (28P01)', mono: true, color: '991B1B' },
        'รหัสผ่านใน DATABASE_URL / PGPASSWORD ไม่ตรงกับรหัสผ่านใน PostgreSQL',
        'ตรวจสอบตัวพิมพ์เล็ก-ใหญ่ใน .env (หากใช้ Docker และเปลี่ยนรหัสผ่านทีหลังต้อง ALTER USER ใน DB หรือลบ Volume เก่ากรณีเพิ่งเริ่มใหม่)'
      ],
      [
        { text: 'HTTP 500 POSTGRES_COMMIT_FAILED', mono: true, color: '991B1B' },
        'การเชื่อมต่อ PostgreSQL ขาดชั่วคราวหรือดิสก์ฐานข้อมูลเต็มขณะบันทึก',
        'ระบบได้ Rollback ทั้ง DB และ L1 Memory ให้ปลอดภัยแล้ว • ตรวจดิสก์ (df -h) และ Log ของ PostgreSQL แล้วลองบันทึกใหม่'
      ],
      [
        { text: 'ไม่พบแพ็กเกจ "pg" สำหรับเชื่อมต่อ PostgreSQL', mono: true, color: '991B1B' },
        'ยังไม่ได้ติดตั้ง node_modules บนเครื่องที่เปิด DB_MODE=postgres',
        'รันคำสั่ง npm ci --omit=dev (หรือคัดลอกโฟลเดอร์ node_modules จากเครื่องพัฒนาในกรณีเครือข่ายปิด)'
      ],
      [
        { text: 'เปิดหน้าเว็บจากเครื่องอื่นหรือมือถือในวง LAN ไม่ได้', bold: true, color: '92400E' },
        'Windows Defender Firewall / UFW บล็อกพอร์ต 3210 หรืออยู่คนละ VLAN',
        'เพิ่มกฎ Firewall Inbound TCP 3210 (ดู Step 8.3) และเรียกผ่าน IP เครื่องเซิร์ฟเวอร์ เช่น http://192.168.1.50:3210/mobile'
      ],
      [
        { text: 'HTTP 423 บัญชีถูกล็อกชั่วคราว (Brute-Force Lockout)', bold: true, color: '92400E' },
        'กรอกรหัสผ่านผิดติดต่อกันเกินเกณฑ์ความปลอดภัย',
        'ให้ผู้ดูแลระบบ (ADMIN / SUPER_ADMIN) เข้าเมนู "จัดการบัญชีผู้ใช้" แล้วกดปุ่มปลดล็อกบัญชี (Unlock) หรือรอครบเวลาล็อก'
      ],
      [
        { text: 'เวลาเปิดรอบจอง 08:00 น. คลาดเคลื่อนไป 7 ชั่วโมง', bold: true, color: '92400E' },
        'เครื่องเซิร์ฟเวอร์หรือ Docker Container ไม่ได้ตั้ง Timezone เป็น Asia/Bangkok',
        'ตั้งค่า TZ=Asia/Bangkok (Windows: Set-TimeZone "SE Asia Standard Time", Linux: timedatectl set-timezone Asia/Bangkok)'
      ],
      [
        { text: 'เปิดไฟล์ .csv ใน Excel แล้วภาษาไทยเป็นภาษาต่างดาว', bold: true, color: '92400E' },
        'โปรแกรมเปิดด้วย Encoding ANSI แทน UTF-8',
        'ระบบส่งออกไฟล์แบบ UTF-8 BOM อยู่แล้ว หากยังเพี้ยนให้เปิด Excel → Data → From Text/CSV → เลือก File Origin: 65001 UTF-8'
      ]
    ],
    [2900, 2900, PAGE_W - 5800],
    { padY: 46 }
  ));

  // Final Sign-off Box
  parts.push(calloutBox(
    'info',
    'ข้อมูลอ้างอิงเพิ่มเติมภายในโปรเจกต์',
    [
      '• เอกสารสถาปัตยกรรมเชิงลึก (2-Layer Hybrid Persistence & โมดูลทั้งหมด): ARCHITECTURE.md',
      '• คู่มือภาพรวมฟีเจอร์และ REST API สำหรับเชื่อมต่อ HIS: README.md',
      '• สคีมาฐานข้อมูล PostgreSQL ครบ 21 ตาราง: schemas/001_nurse_roster_postgres.sql'
    ],
    { addTrailingGap: false }
  ));

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${parts.join('\n    ')}
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId2"/>
      <w:footerReference w:type="default" r:id="rId3"/>
      <w:titlePg/>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="850" w:right="950" w:bottom="850" w:left="950" w:header="400" w:footer="400" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;
}

// ==================== OOXML PACKAGE PARTS ====================
function buildHeaderXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  ${para(
    run('คู่มือการติดตั้งระบบบริหารจัดการตารางเวรทางการพยาบาล (Smart Nurse Roster System — Step-by-Step)', {
      italic: true, sizePt: 8.5, color: '64748B'
    }),
    { align: 'right', spaceAfter: 30, borderBottom: { sz: 4, color: 'CBD5E1' } }
  )}
</w:hdr>`;
}

function buildFooterXml() {
  const fRpr = `<w:rPr><w:rFonts w:ascii="${PRIMARY_FONT}" w:hAnsi="${PRIMARY_FONT}" w:eastAsia="${PRIMARY_FONT}" w:cs="${PRIMARY_FONT}"/><w:color w:val="475569"/><w:sz w:val="17"/><w:szCs w:val="17"/></w:rPr>`;
  const fieldXml = (instr) =>
    `<w:r>${fRpr}<w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
    `<w:r>${fRpr}<w:t>1</w:t></w:r>` +
    `<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

  const footerRow = row(
    cell(
      para(run('ศูนย์การแพทย์กาญจนาภิเษก • คู่มือติดตั้งระบบ Smart Nurse Roster v2.0 (Standalone & PostgreSQL 16)', {
        sizePt: 8, color: '64748B'
      }), { spaceAfter: 0 }),
      { widthTwips: 8306, padTop: 35, padBottom: 0, padLeft: 0, padRight: 40 }
    ) +
    cell(
      para(
        run('หน้า ', { sizePt: 8, color: '475569' }) +
        fieldXml('PAGE') +
        run(' / ', { sizePt: 8, color: '475569' }) +
        fieldXml('NUMPAGES'),
        { align: 'right', spaceAfter: 0 }
      ),
      { widthTwips: 1700, padTop: 35, padBottom: 0, padLeft: 40, padRight: 0 }
    )
  );

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:tbl>
    <w:tblPr>
      <w:tblW w:w="${PAGE_W}" w:type="dxa"/>
      <w:tblLayout w:type="fixed"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        <w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>
      </w:tblBorders>
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="8306"/><w:gridCol w:w="1700"/></w:tblGrid>
    ${footerRow}
  </w:tbl>
</w:ftr>`;
}

function buildStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${PRIMARY_FONT}" w:hAnsi="${PRIMARY_FONT}" w:eastAsia="${PRIMARY_FONT}" w:cs="${PRIMARY_FONT}"/>
        <w:sz w:val="20"/>
        <w:szCs w:val="20"/>
        <w:color w:val="0F172A"/>
        <w:lang w:val="en-US" w:bidi="th-TH"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="75" w:line="260" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
</w:styles>`;
}

function buildFontTableXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:font w:name="${PRIMARY_FONT}">
    <w:altName w:val="Tahoma"/>
    <w:charset w:val="DE"/>
    <w:family w:val="swiss"/>
    <w:pitch w:val="variable"/>
  </w:font>
  <w:font w:name="Tahoma">
    <w:charset w:val="DE"/>
    <w:family w:val="swiss"/>
    <w:pitch w:val="variable"/>
  </w:font>
  <w:font w:name="${CODE_ASCII_FONT}">
    <w:altName w:val="Courier New"/>
    <w:charset w:val="00"/>
    <w:family w:val="modern"/>
    <w:pitch w:val="fixed"/>
  </w:font>
</w:fonts>`;
}

function buildContentTypesXml(hasLogo) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${hasLogo ? '<Default Extension="png" ContentType="image/png"/>' : ''}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`;
}

function buildRootRelsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
}

function buildDocRelsXml(hasLogo) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
  ${hasLogo ? '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/>' : ''}
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/>
</Relationships>`;
}

function main() {
  const hasLogo = fs.existsSync(LOGO_PATH);
  const entries = [
    { name: '[Content_Types].xml', content: buildContentTypesXml(hasLogo) },
    { name: '_rels/.rels', content: buildRootRelsXml() },
    { name: 'word/document.xml', content: buildManualDocumentXml(hasLogo) },
    { name: 'word/styles.xml', content: buildStylesXml() },
    { name: 'word/fontTable.xml', content: buildFontTableXml() },
    { name: 'word/header1.xml', content: buildHeaderXml() },
    { name: 'word/footer1.xml', content: buildFooterXml() },
    { name: 'word/_rels/document.xml.rels', content: buildDocRelsXml(hasLogo) }
  ];
  if (hasLogo) {
    entries.push({ name: 'word/media/logo.png', content: fs.readFileSync(LOGO_PATH) });
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const zipBuf = buildZipBuffer(entries);
  fs.writeFileSync(OUTPUT_FILE, zipBuf);

  console.log(`✅ สร้างไฟล์คู่มือ .docx สำเร็จ: ${OUTPUT_FILE}`);
  console.log(`📦 ขนาดไฟล์: ${(zipBuf.length / 1024).toFixed(1)} KB | โลโก้ฝังในเอกสาร: ${hasLogo ? 'มี (logo.png)' : 'ไม่มี'}`);
}

main();
