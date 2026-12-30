/**
 * ปฏิทินวันหยุดราชการและวันหยุดนักขัตฤกษ์ในประเทศไทย (Built-in Standalone Seed 2025 - 2028)
 * - ใช้ทำงานแบบ Offline ได้ทันที 100% แม้ติดตั้งในเครือข่าย Intranet โรงพยาบาลที่ไม่ได้ต่ออินเทอร์เน็ต
 * - รองรับการซิงก์อัปเดตออนไลน์เพิ่มเติม (Google Public Thai Holidays iCal) และการเพิ่มวันหยุดพิเศษเอง (CUSTOM)
 */

const INITIAL_THAI_HOLIDAYS = [
  // ==================== 2025 (พ.ศ. 2568) ====================
  { holiday_date: '2025-01-01', holiday_name_th: 'วันขึ้นปีใหม่', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-02-12', holiday_name_th: 'วันมาฆบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-04-06', holiday_name_th: 'วันจักรี', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-04-07', holiday_name_th: 'วันชดเชยวันจักรี', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2025-04-13', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-04-14', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-04-15', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-04-16', holiday_name_th: 'วันชดเชยวันสงกรานต์', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2025-05-01', holiday_name_th: 'วันแรงงานแห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-05-04', holiday_name_th: 'วันฉัตรมงคล', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-05-05', holiday_name_th: 'วันชดเชยวันฉัตรมงคล', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2025-05-11', holiday_name_th: 'วันวิสาขบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-05-12', holiday_name_th: 'วันชดเชยวันวิสาขบูชา', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2025-06-03', holiday_name_th: 'วันเฉลิมพระชนมพรรษาสมเด็จพระนางเจ้าฯ พระบรมราชินี', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-07-10', holiday_name_th: 'วันอาสาฬหบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-07-11', holiday_name_th: 'วันเข้าพรรษา', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-07-28', holiday_name_th: 'วันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระเจ้าอยู่หัว', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-08-12', holiday_name_th: 'วันแม่แห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-10-13', holiday_name_th: 'วันนวมินทรมหาราช', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-10-23', holiday_name_th: 'วันปิยมหาราช', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-12-05', holiday_name_th: 'วันคล้ายวันพระบรมราชสมภพ ร.9 / วันพ่อแห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-12-10', holiday_name_th: 'วันรัฐธรรมนูญ', holiday_type: 'PUBLIC' },
  { holiday_date: '2025-12-31', holiday_name_th: 'วันสิ้นปี', holiday_type: 'PUBLIC' },

  // ==================== 2026 (พ.ศ. 2569) ====================
  { holiday_date: '2026-01-01', holiday_name_th: 'วันขึ้นปีใหม่', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-01-02', holiday_name_th: 'วันหยุดราชการกรณีพิเศษช่วงปีใหม่', holiday_type: 'SPECIAL' },
  { holiday_date: '2026-03-03', holiday_name_th: 'วันมาฆบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-04-06', holiday_name_th: 'วันจักรี', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-04-13', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-04-14', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-04-15', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-05-01', holiday_name_th: 'วันแรงงานแห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-05-04', holiday_name_th: 'วันฉัตรมงคล', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-05-31', holiday_name_th: 'วันวิสาขบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-06-01', holiday_name_th: 'วันชดเชยวันวิสาขบูชา', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2026-06-03', holiday_name_th: 'วันเฉลิมพระชนมพรรษาสมเด็จพระนางเจ้าฯ พระบรมราชินี', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-07-28', holiday_name_th: 'วันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระเจ้าอยู่หัว', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-07-29', holiday_name_th: 'วันอาสาฬหบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-07-30', holiday_name_th: 'วันเข้าพรรษา', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-08-12', holiday_name_th: 'วันแม่แห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-10-13', holiday_name_th: 'วันนวมินทรมหาราช', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-10-23', holiday_name_th: 'วันปิยมหาราช', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-12-05', holiday_name_th: 'วันคล้ายวันพระบรมราชสมภพ ร.9 / วันพ่อแห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-12-07', holiday_name_th: 'วันชดเชยวันพ่อแห่งชาติ', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2026-12-10', holiday_name_th: 'วันรัฐธรรมนูญ', holiday_type: 'PUBLIC' },
  { holiday_date: '2026-12-31', holiday_name_th: 'วันสิ้นปี', holiday_type: 'PUBLIC' },

  // ==================== 2027 (พ.ศ. 2570) ====================
  { holiday_date: '2027-01-01', holiday_name_th: 'วันขึ้นปีใหม่', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-02-21', holiday_name_th: 'วันมาฆบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-02-22', holiday_name_th: 'วันชดเชยวันมาฆบูชา', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2027-04-06', holiday_name_th: 'วันจักรี', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-04-13', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-04-14', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-04-15', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-05-01', holiday_name_th: 'วันแรงงานแห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-05-03', holiday_name_th: 'วันชดเชยวันแรงงานแห่งชาติ', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2027-05-04', holiday_name_th: 'วันฉัตรมงคล', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-05-20', holiday_name_th: 'วันวิสาขบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-06-03', holiday_name_th: 'วันเฉลิมพระชนมพรรษาสมเด็จพระนางเจ้าฯ พระบรมราชินี', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-07-18', holiday_name_th: 'วันอาสาฬหบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-07-19', holiday_name_th: 'วันเข้าพรรษา / ชดเชยวันอาสาฬหบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-07-28', holiday_name_th: 'วันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระเจ้าอยู่หัว', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-08-12', holiday_name_th: 'วันแม่แห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-10-13', holiday_name_th: 'วันนวมินทรมหาราช', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-10-23', holiday_name_th: 'วันปิยมหาราช', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-10-25', holiday_name_th: 'วันชดเชยวันปิยมหาราช', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2027-12-05', holiday_name_th: 'วันคล้ายวันพระบรมราชสมภพ ร.9 / วันพ่อแห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-12-06', holiday_name_th: 'วันชดเชยวันพ่อแห่งชาติ', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2027-12-10', holiday_name_th: 'วันรัฐธรรมนูญ', holiday_type: 'PUBLIC' },
  { holiday_date: '2027-12-31', holiday_name_th: 'วันสิ้นปี', holiday_type: 'PUBLIC' },

  // ==================== 2028 (พ.ศ. 2571) ====================
  { holiday_date: '2028-01-01', holiday_name_th: 'วันขึ้นปีใหม่', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-01-03', holiday_name_th: 'วันชดเชยวันขึ้นปีใหม่', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2028-02-10', holiday_name_th: 'วันมาฆบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-04-06', holiday_name_th: 'วันจักรี', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-04-13', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-04-14', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-04-15', holiday_name_th: 'วันสงกรานต์', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-04-17', holiday_name_th: 'วันชดเชยวันสงกรานต์', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2028-05-01', holiday_name_th: 'วันแรงงานแห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-05-04', holiday_name_th: 'วันฉัตรมงคล', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-05-09', holiday_name_th: 'วันวิสาขบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-06-03', holiday_name_th: 'วันเฉลิมพระชนมพรรษาสมเด็จพระนางเจ้าฯ พระบรมราชินี', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-06-05', holiday_name_th: 'วันชดเชยวันเฉลิมพระชนมพรรษาสมเด็จพระนางเจ้าฯ พระบรมราชินี', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2028-07-06', holiday_name_th: 'วันอาสาฬหบูชา', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-07-07', holiday_name_th: 'วันเข้าพรรษา', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-07-28', holiday_name_th: 'วันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระเจ้าอยู่หัว', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-08-12', holiday_name_th: 'วันแม่แห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-08-14', holiday_name_th: 'วันชดเชยวันแม่แห่งชาติ', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2028-10-13', holiday_name_th: 'วันนวมินทรมหาราช', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-10-23', holiday_name_th: 'วันปิยมหาราช', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-12-05', holiday_name_th: 'วันคล้ายวันพระบรมราชสมภพ ร.9 / วันพ่อแห่งชาติ', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-12-10', holiday_name_th: 'วันรัฐธรรมนูญ', holiday_type: 'PUBLIC' },
  { holiday_date: '2028-12-11', holiday_name_th: 'วันชดเชยวันรัฐธรรมนูญ', holiday_type: 'SUBSTITUTE' },
  { holiday_date: '2028-12-31', holiday_name_th: 'วันสิ้นปี', holiday_type: 'PUBLIC' }
].map(h => ({
  ...h,
  source: 'SEED',
  is_active: true
}));

/**
 * แปลงเนื้อหาไฟล์ปฏิทินมาตรฐาน iCalendar (.ics) จาก Google Public Thai Holidays เป็นรายการวันหยุด
 */
function parseThaiHolidaysIcs(icsText) {
  if (!icsText || typeof icsText !== 'string') return [];
  const unfolded = icsText.replace(/\r?\n[ \t]/g, '');
  const events = unfolded.split('BEGIN:VEVENT').slice(1);
  const parsed = [];

  for (const rawEv of events) {
    const evBlock = rawEv.split('END:VEVENT')[0] || '';
    const lines = evBlock.split(/\r?\n/);
    let dateIso = '';
    let summary = '';
    let description = '';

    for (const line of lines) {
      if (line.startsWith('DTSTART')) {
        const val = (line.split(':').slice(1).join(':') || '').trim();
        const regexMatch = val.match(/^(\d{4})(\d{2})(\d{2})/);
        if (regexMatch) dateIso = `${regexMatch[1]}-${regexMatch[2]}-${regexMatch[3]}`;
      } else if (line.startsWith('SUMMARY')) {
        summary = (line.split(':').slice(1).join(':') || '').trim()
          .replace(/\\,/g, ',')
          .replace(/\\;/g, ';')
          .replace(/\\n/g, ' ');
      } else if (line.startsWith('DESCRIPTION')) {
        description = (line.split(':').slice(1).join(':') || '').trim();
      }
    }

    if (!dateIso || !summary) continue;
    // กรองเฉพาะวันหยุดราชการ/วันหยุดชดเชย (ข้ามวันสังเกตการณ์ที่ไม่ใช่วันหยุดราชการ เช่น วันวาเลนไทน์ หรือวันฮาโลวีน)
    const descLower = description.toLowerCase();
    if (descLower.includes('observance') && !summary.includes('ชดเชย') && !summary.includes('หยุด')) {
      continue;
    }
    const holidayType = summary.includes('ชดเชย')
      ? 'SUBSTITUTE'
      : (summary.includes('พิเศษ') ? 'SPECIAL' : 'PUBLIC');
    parsed.push({
      holiday_date: dateIso,
      holiday_name_th: summary,
      holiday_type: holidayType,
      source: 'ONLINE_SYNC',
      is_active: true
    });
  }
  return parsed;
}

module.exports = {
  INITIAL_THAI_HOLIDAYS,
  parseThaiHolidaysIcs
};
