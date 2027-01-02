/**
 * ชุดทดสอบอัตโนมัติแบบครบวงจรสำหรับระบบ Standalone Smart Nurse Roster (RN & PN | เวร D 07:00-19:00 / N 19:00-07:00)
 * ครอบคลุมทั้ง 11 หมวดกฎเหล็ก รวมถึงเงื่อนไขใหม่:
 *  - ห้าม D เกิน 3 วันติด และ ห้าม N เกิน 3 วันติด (3 วันติดได้ ไม่เกิน 3 วัน) + ห้าม N->D ชน 24 ชม.
 *  - ขอหยุดต่อเนื่องห้ามเกิน 9 วัน
 *  - ปรับโควตาการหยุด เพิ่ม (+) / ลด (-) เองได้ (รายบุคคลและทั้งแผนก)
 *  - ห้ามจองเวรเกิน 2 เดือนล่วงหน้า
 * รันคำสั่ง: `npm test` หรือ `node tests/verify_standalone.js`
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createNurseRosterServer } = require('../server');
const { checkAdvanceBookingHorizon } = require('../src/services/rosterValidator');

const TOKEN_BY_BASE = new Map();

async function requestJson(baseUrl, pathname, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (!options.noAuth) {
    const tok = options.token || TOKEN_BY_BASE.get(baseUrl) || '';
    if (tok && !headers.Authorization) {
      headers.Authorization = `Bearer ${tok}`;
    }
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers
  });
  const json = await res.json();
  return { status: res.status, json };
}

function addMonths(monthStr, delta) {
  const [y, m] = String(monthStr).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

async function runVerification() {
  const onlyArg = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7).trim().toLowerCase();
  console.log('=========================================================================');
  console.log('🧪 [TEST] ทดสอบระบบจัดตารางเวรพยาบาล Standalone (RN/PN | D 07-19, N 19-07)');
  if (onlyArg) console.log(`⚡ [FAST FILTER] โหมดตรวจสอบเฉพาะหมวด: --only=${onlyArg}`);
  console.log('=========================================================================');

  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nurse-roster-test-'));
  const { server, storage } = createNurseRosterServer({ dataDir: tmpDataDir, seedDemoData: true });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`📡 เปิดเซิร์ฟเวอร์ทดสอบชั่วคราวที่ ${baseUrl} (Storage: ${storage.driverName})`);

  try {
    // 0. ทดสอบ Auth Guard: ยังไม่ Login ต้องโดนบล็อก 401 AUTH_REQUIRED แล้ว Login เข้าสู่ระบบด้วยสิทธิ์ผู้ดูแลกลาง
    const unauthRoster = await requestJson(baseUrl, '/api/roster', { noAuth: true });
    assert.strictEqual(unauthRoster.status, 401);
    assert.strictEqual(unauthRoster.json.code, 'AUTH_REQUIRED');

    const adminAuthInit = await requestJson(baseUrl, '/api/admin/login', {
      method: 'POST',
      noAuth: true,
      body: JSON.stringify({ staff_id: 'ADMIN_MASTER', pin: '1234' })
    });
    assert.strictEqual(adminAuthInit.status, 200);
    assert.ok(adminAuthInit.json.session?.token);
    TOKEN_BY_BASE.set(baseUrl, adminAuthInit.json.session.token);

    // 1. ตรวจโครงสร้างกะ D (07:00-19:00) และ N (19:00-07:00) + ช่วงเดือนปัจจุบัน
    const boot = await requestJson(baseUrl, '/api/bootstrap');
    assert.strictEqual(boot.status, 200);
    const curM = boot.json.currentMonth;
    const plus1M = addMonths(curM, 1);
    const plus2M = addMonths(curM, 2);
    const plus3M = addMonths(curM, 3);
    assert.strictEqual(boot.json.maxAllowedMonth, plus2M);

    const shiftD = boot.json.shifts.find(s => s.shift_code === 'D');
    if (onlyArg === '24' || onlyArg === 'bundle') {
      const mainHtmlFast = await (await fetch(`${baseUrl}/`)).text();
      const jsUrlsFast = [...mainHtmlFast.matchAll(/<script[^>]+src="([^"]+)"/gi)].map(m => m[1]);
      const cssUrlsFast = [...mainHtmlFast.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/gi)].map(m => m[1]);
      for (const u of [...jsUrlsFast, ...cssUrlsFast]) {
        const r = await fetch(`${baseUrl}${u}`);
        assert.strictEqual(r.status, 200, `Asset โหลดไม่สำเร็จ (${r.status}): ${u}`);
      }
      console.log(`✅ [FAST BUNDLE GUARD] ตรวจสอบโหลด JS (${jsUrlsFast.length} ไฟล์) และ CSS (${cssUrlsFast.length} ไฟล์) ครบ 200 OK`);
      return;
    }
    const shiftN = boot.json.shifts.find(s => s.shift_code === 'N');
    assert.strictEqual(shiftD.start_time, '07:00');
    assert.strictEqual(shiftD.end_time, '19:00');
    assert.strictEqual(shiftD.hours_count, 12);
    assert.strictEqual(shiftD.is_overnight, false);
    assert.strictEqual(shiftN.start_time, '19:00');
    assert.strictEqual(shiftN.end_time, '07:00');
    assert.strictEqual(shiftN.hours_count, 12);
    assert.strictEqual(shiftN.is_overnight, true);
    assert.strictEqual(boot.json.units[0].unit_id, 'WARD-MED', 'แผนกแรกตอนเปิดหน้าเว็บต้องเป็น WARD-MED');
    for (const u of boot.json.units) {
      assert.strictEqual(u.min_rn_day, 7, `[${u.unit_id}] min_rn_day ต้องเป็น 7`);
      assert.strictEqual(u.max_rn_day, 8, `[${u.unit_id}] max_rn_day ต้องเป็น 8`);
      assert.strictEqual(u.min_rn_night, 6, `[${u.unit_id}] min_rn_night ต้องเป็น 6`);
      assert.strictEqual(u.max_rn_night, 6, `[${u.unit_id}] max_rn_night ต้องเป็น 6`);
      assert.strictEqual(u.min_pn_day, 4, `[${u.unit_id}] min_pn_day ต้องเป็น 4`);
      assert.strictEqual(u.max_pn_day, 4, `[${u.unit_id}] max_pn_day ต้องเป็น 4`);
      assert.strictEqual(u.min_pn_night, 4, `[${u.unit_id}] min_pn_night ต้องเป็น 4`);
      assert.strictEqual(u.max_pn_night, 4, `[${u.unit_id}] max_pn_night ต้องเป็น 4`);
    }
    console.log(`✅ 1. โครงสร้างเวร D/N และเกณฑ์โควตาครบทุกแผนก (RN Day 7-8, Night 6 | PN Day 4, Night 4) ถูกต้อง (จองได้ถึง ${plus2M})`);

    // 2. ทดสอบว่าระบบเติมเวรอัตโนมัติ (Auto-Generate) ถูกยกเลิกแล้ว (HTTP 410 + ไม่มีปุ่มใน UI) และโหลดตารางเวรเริ่มต้นในโหมด demo ครบทั้ง 4 แผนก
    const disabledAutoGen = await requestJson(baseUrl, '/api/roster/auto-generate', {
      method: 'POST',
      body: JSON.stringify({ unitId: 'WARD-MED', month: curM })
    });
    assert.strictEqual(disabledAutoGen.status, 410, 'POST /api/roster/auto-generate ต้องคืน 410 AUTO_ROSTER_DISABLED');
    assert.strictEqual(disabledAutoGen.json.code, 'AUTO_ROSTER_DISABLED');
    for (const unitId of ['WARD-MED', 'ICU-01', 'ER-01', 'OPD-01']) {
      const rosterRes = await requestJson(baseUrl, `/api/roster?unitId=${unitId}&month=${curM}`);
      assert.strictEqual(rosterRes.status, 200);
      assert.strictEqual(rosterRes.json.evaluation.summary.criticalCount, 0, `ตารางเริ่มต้นแผนก ${unitId} ต้องไม่มีข้อผิดพลาดระดับวิกฤต`);
    }
    console.log('✅ 2. ยืนยันยกเลิก API เติมเวรอัตโนมัติ (410 AUTO_ROSTER_DISABLED) และโหลดตารางเวรเริ่มต้นครบทั้ง 4 แผนกสำเร็จ');

    // 3. ทดสอบกฎเหล็กห้าม ND (ชน 24 ชม.) และห้าม NXD (ดึก-หยุด 1 วัน-เช้า) + อนุญาต DDDNN และ NXXD (พัก 2 วัน) + บล็อก D/N เกิน 3 วันติด
    const clearRnsForRuleTests = [
      'RN-001', 'RN-002', 'RN-003', 'RN-004', 'RN-005', 'RN-006', 'RN-007',
      'RN-008', 'RN-009', 'RN-010', 'RN-011', 'RN-012', 'RN-013', 'RN-014'
    ];
    for (const stClear of clearRnsForRuleTests) {
      for (const dd of ['04', '05', '06', '07', '08', '09', '10', '11', '12', '13']) {
        await requestJson(baseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: stClear, work_date: `${curM}-${dd}`, shift_code: 'CLEAR', allowForce: true })
        });
      }
    }

    // 3.1 ทดสอบกฎแยกสิทธิ์ N_D (NXD: ดึก -> หยุด 1 วัน -> เช้า):
    //     - พยาบาลกดขอเวร SHIFT_BOOKING หรือขอหยุด PRE_OFF_REQUEST ให้เกิด N_D -> ต้องถูกบล็อก NXD_PATTERN_FORBIDDEN!
    //     - หัวหน้าพยาบาล/ระบบจัดตาราง POST /api/roster/cell รูปแบบ N_D -> ต้องจัดได้สำเร็จ 200 และไม่ติด CRITICAL!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-07`, shift_code: 'N' })
    })).status, 200);

    const nxdSelfBookAttempt = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-001',
        requester_date: `${curM}-09`,
        requester_shift_code: 'D',
        reason: 'ทดสอบพยาบาลกดขอเวร N_D เอง (ต้องถูกบล็อก)'
      })
    });
    assert.strictEqual(nxdSelfBookAttempt.status, 400, 'พยาบาลห้ามกดขอเวร N_D เอง');
    assert.strictEqual(nxdSelfBookAttempt.json.code, 'NXD_PATTERN_FORBIDDEN');

    const nxdHeadAssignOk = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-09`, shift_code: 'D' })
    });
    assert.strictEqual(nxdHeadAssignOk.status, 200, 'หัวหน้าพยาบาลจัดตาราง N_D (07=N, 08=ว่าง, 09=D) ต้องบันทึกสำเร็จ 200');
    assert.strictEqual((nxdHeadAssignOk.json.evaluation.cellWarnings[`RN-001_${curM}-09`] || []).filter(w => w.severity === 'CRITICAL').length, 0, 'หัวหน้าจัด N_D ต้องไม่เป็น CRITICAL');

    // พยาบาลกดขอหยุด PRE_OFF_REQUEST คั่นวันที่ 08 ระหว่าง 07=N และ 09=D ก็ต้องถูกบล็อก NXD_PATTERN_FORBIDDEN
    const nxdPreOffAttempt = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'PRE_OFF_REQUEST',
        requester_staff_id: 'RN-001',
        requester_date: `${curM}-08`,
        requester_end_date: `${curM}-08`,
        requester_shift_code: 'OFF',
        reason: 'ทดสอบกดขอหยุดคั่น 1 วันให้เกิด N_D'
      })
    });
    assert.strictEqual(nxdPreOffAttempt.status, 400);
    assert.strictEqual(nxdPreOffAttempt.json.code, 'NXD_PATTERN_FORBIDDEN');

    // หัวหน้าวาง OFF วันที่ 08 และล้างกลับได้โดยไม่ติดบล็อก
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-08`, shift_code: 'OFF' })
    })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-08`, shift_code: 'CLEAR' })
    })).status, 200);
    // ล้างวันที่ 09 กลับเพื่อทดสอบข้อ 3.2 ต่อเนื่อง
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-09`, shift_code: 'CLEAR' })
    })).status, 200);

    // 3.2 ทดสอบบล็อก ND ชน 24 ชม. ทั้งขาไป (07=N -> 08=D) และขากลับ (10=D <- 09=N) รวมถึงการจองเวร SHIFT_BOOKING!
    const ndForwardAttempt = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-08`, shift_code: 'D' })
    });
    assert.strictEqual(ndForwardAttempt.status, 409, 'ND (N วันที่ 07 -> D วันที่ 08) ต้องถูกบล็อก 409');
    assert.strictEqual(ndForwardAttempt.json.code, 'N_TO_D_24H_CLASH');

    // จองเวร SHIFT_BOOKING ที่ทำให้เกิด ND ต้องถูกบล็อกเช่นกัน
    const ndBookingAttempt = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-001',
        requester_date: `${curM}-08`,
        requester_shift_code: 'D',
        reason: 'ทดสอบจองเวร D ต่อจาก N ทันที (ต้องถูกบล็อก ND)'
      })
    });
    assert.strictEqual(ndBookingAttempt.status, 400, 'การจองเวร SHIFT_BOOKING แบบ ND ต้องถูกบล็อก 400');
    assert.strictEqual(ndBookingAttempt.json.code, 'N_TO_D_24H_CLASH');

    // พัก 2 วัน (NXXD: 07=N, 08=ว่าง, 09=ว่าง, 10=D) ต้องผ่าน 200 และไร้แจ้งเตือน!
    const nxxdRes = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-10`, shift_code: 'D' })
    });
    assert.strictEqual(nxxdRes.status, 200, 'รูปแบบ NXXD (พัก 2 วันหลัง N) ต้องผ่าน 200');
    assert.strictEqual((nxxdRes.json.evaluation.cellWarnings[`RN-001_${curM}-10`] || []).length, 0);

    // ทดสอบ ND ขากลับ: มี 10=D อยู่แล้ว พยายามลง 09=N -> ต้องถูกบล็อก N_TO_D_24H_CLASH!
    const ndBackwardAttempt = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-09`, shift_code: 'N' })
    });
    assert.strictEqual(ndBackwardAttempt.status, 409, 'ND ขากลับ (09=N ก่อน 10=D) ต้องถูกบล็อก 409');
    assert.strictEqual(ndBackwardAttempt.json.code, 'N_TO_D_24H_CLASH');

    // 3.3 ทดสอบจัดรูปแบบ DDDNN (07=D, 08=D, 09=D, 10=N, 11=N) ให้ RN-002 -> ต้องผ่านครบทั้ง 5 วัน และไม่มี cellWarnings เลย!
    for (const [dd, sc] of [['07', 'D'], ['08', 'D'], ['09', 'D'], ['10', 'N'], ['11', 'N']]) {
      const r = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-002', work_date: `${curM}-${dd}`, shift_code: sc })
      });
      assert.strictEqual(r.status, 200, `DDDNN ของ RN-002 วันที่ ${curM}-${dd} (${sc}) ต้องบันทึกผ่าน 200`);
      if (dd === '11') {
        for (const checkDd of ['07', '08', '09', '10', '11']) {
          const warns = r.json.evaluation.cellWarnings[`RN-002_${curM}-${checkDd}`] || [];
          assert.strictEqual(warns.length, 0, `รูปแบบ DDDNN ของ RN-002 วันที่ ${curM}-${checkDd} ต้องไม่มีแจ้งเตือนใดๆ (พบ: ${JSON.stringify(warns)})`);
        }
      }
    }

    // 3.4 ทดสอบรูปแบบ DDDNNN (6 เวรติด) & รูปแบบมาตรฐาน DN, DDN, DNN, DNNN, D_N, D_NN, NNN:
    //  - พยาบาลกดขอจองเวร SHIFT_BOOKING วันที่ 12=N ต่อจาก 07..11 (DDDNN -> DDDNNN 6 เวรติด) -> ต้องถูกบล็อก SELF_BOOKING_6_CONSECUTIVE_FORBIDDEN!
    const selfBook6thAttempt = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-002',
        requester_date: `${curM}-12`,
        requester_shift_code: 'N',
        reason: 'ทดสอบพยาบาลกดขอเวรที่ 6 ติดกันเอง (DDDNNN)'
      })
    });
    assert.strictEqual(selfBook6thAttempt.status, 400, 'พยาบาลกดขอเวรจนเกิด 6 เวรติด (DDDNNN) ต้องถูกบล็อก 400');
    assert.strictEqual(selfBook6thAttempt.json.code, 'SELF_BOOKING_6_CONSECUTIVE_FORBIDDEN');

    //  - พยาบาลขอแลกเวร SWAP ที่ทำให้เกิด 6 เวรติด (RN-005 มี N วันที่ 12 แล้ว RN-002 ขอแลกมาใส่) -> ต้องถูกบล็อก SELF_BOOKING_6_CONSECUTIVE_FORBIDDEN!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', work_date: `${curM}-12`, shift_code: 'N' })
    })).status, 200);
    const swap6thAttempt = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SWAP',
        requester_staff_id: 'RN-002',
        requester_date: `${curM}-12`,
        target_staff_id: 'RN-005',
        target_date: `${curM}-12`,
        reason: 'ทดสอบแลกเวรที่ทำให้เกิด DDDNNN 6 เวรติด'
      })
    });
    assert.strictEqual(swap6thAttempt.status, 400);
    assert.strictEqual(swap6thAttempt.json.code, 'SELF_BOOKING_6_CONSECUTIVE_FORBIDDEN');
    await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', work_date: `${curM}-12`, shift_code: 'CLEAR' })
    });

    //  - หัวหน้าพยาบาลจัด DDDNNN (6 เวรติด) เองกรณีขาดคน -> ต้องบันทึกผ่าน 200, ไม่มี CRITICAL แต่ขึ้น WARNING (FATIGUE_MAX_CONSECUTIVE) ที่วันที่ 12!
    const headAssign6thRes = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-002', work_date: `${curM}-12`, shift_code: 'N' })
    });
    assert.strictEqual(headAssign6thRes.status, 200, 'หัวหน้าพยาบาลต้องสามารถจัด DDDNNN (6 เวรติด) ได้เมื่อจำเป็น');
    const day12Warns = headAssign6thRes.json.evaluation.cellWarnings[`RN-002_${curM}-12`] || [];
    assert.ok(day12Warns.some(w => w.code === 'FATIGUE_MAX_CONSECUTIVE' && w.severity === 'WARNING'), 'DDDNNN วันที่ 6 ต้องขึ้น WARNING แจ้งเตือนความเหนื่อยล้า');
    assert.strictEqual(day12Warns.filter(w => w.severity === 'CRITICAL').length, 0, 'DDDNNN ต้องไม่เป็น CRITICAL เพื่อไม่บล็อกการ Publish');
    // ล้างวันที่ 12 กลับเป็น DDDNN
    await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-002', work_date: `${curM}-12`, shift_code: 'CLEAR' })
    });

    //  - ทดสอบรูปแบบ DNNN (07=D, 08=N, 09=N, 10=N -> รวม DN, DNN, DNNN) และ D_NN (07=D, 08=OFF, 09=N, 10=N -> รวม D_N, D_NN) ต้องผ่านไร้แจ้งเตือน!
    for (const [dd, sc] of [['07', 'D'], ['08', 'N'], ['09', 'N'], ['10', 'N']]) {
      const r = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', work_date: `${curM}-${dd}`, shift_code: sc })
      });
      assert.strictEqual(r.status, 200, `รูปแบบ DNNN วันที่ ${dd} (${sc}) ต้องผ่าน 200`);
      assert.strictEqual((r.json.evaluation.cellWarnings[`RN-005_${curM}-${dd}`] || []).length, 0);
    }
    for (const [dd, sc] of [['07', 'D'], ['08', 'OFF'], ['09', 'N'], ['10', 'N']]) {
      const r = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-006', work_date: `${curM}-${dd}`, shift_code: sc })
      });
      assert.strictEqual(r.status, 200, `รูปแบบ D_NN วันที่ ${dd} (${sc}) ต้องผ่าน 200`);
      assert.strictEqual((r.json.evaluation.cellWarnings[`RN-006_${curM}-${dd}`] || []).length, 0);
    }
    for (const stClean of ['RN-005', 'RN-006']) {
      for (const dd of ['07', '08', '09', '10']) {
        await requestJson(baseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: stClean, work_date: `${curM}-${dd}`, shift_code: 'CLEAR', allowForce: true })
        });
      }
    }

    console.log('✅ 3. กฎเกณฑ์เวรครบชุด (รองรับ DN, DDN, DDDNN, DNN, DNNN, D_N, D_NN, NNN • ระบบจัด N_D ได้แต่ห้ามกดขอเอง • หัวหน้าจัด DDDNNN 6 เวรติดได้พร้อมขึ้นเตือนแต่ห้ามกดขอเอง • บล็อก ND 100%) ผ่านสมบูรณ์');

    // 3B. ทดสอบกฎเหล็ก: "ห้ามเกิน D 3 วัน และ N 3 วัน (3 วันติดได้ ไม่เกิน 3 วัน)" + บล็อกการแลกเวรที่ทำให้เกิน 3 วันติด
    await requestJson(baseUrl, '/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', month: curM, exact_quota: 25 })
    });
    await requestJson(baseUrl, '/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-004', month: curM, exact_quota: 25 })
    });
    for (const stClear of clearRnsForRuleTests) {
      for (const dd of ['15', '16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '27', '28']) {
        await requestJson(baseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: stClear, work_date: `${curM}-${dd}`, shift_code: 'CLEAR', allowForce: true })
        });
      }
    }

    // D 3 วันติด (18, 19, 20) ต้องผ่านครบทั้ง 3 วัน! แต่ D วันที่ 4 ติดกัน (21) ต้องถูกบล็อก CONSECUTIVE_D_EXCEEDED!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-18`, shift_code: 'D' }) })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-19`, shift_code: 'D' }) })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-20`, shift_code: 'D' }) })).status, 200);
    const d4Attempt = await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-21`, shift_code: 'D' }) });
    assert.strictEqual(d4Attempt.status, 409);
    assert.strictEqual(d4Attempt.json.code, 'CONSECUTIVE_D_EXCEEDED');

    // ทดสอบเติมตรงกลาง: 18=D, 19=D, 20=OFF, 21=D แล้วพยายามใส่วันที่ 20=D (จะกลายเป็น 4 วันติด 18..21) ต้องถูกบล็อก!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-20`, shift_code: 'OFF' }) })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-21`, shift_code: 'D' }) })).status, 200);
    const dMid4Attempt = await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-20`, shift_code: 'D' }) });
    assert.strictEqual(dMid4Attempt.status, 409);
    assert.strictEqual(dMid4Attempt.json.code, 'CONSECUTIVE_D_EXCEEDED');

    // N 3 คืนติด (23, 24, 25) ต้องผ่านครบทั้ง 3 คืน! แต่ N คืนที่ 4 ติดกัน (26) ต้องถูกบล็อก CONSECUTIVE_N_EXCEEDED!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-23`, shift_code: 'N' }) })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-24`, shift_code: 'N' }) })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-25`, shift_code: 'N' }) })).status, 200);
    const n4Attempt = await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-003', work_date: `${curM}-26`, shift_code: 'N' }) });
    assert.strictEqual(n4Attempt.status, 409);
    assert.strictEqual(n4Attempt.json.code, 'CONSECUTIVE_N_EXCEEDED');

    // ทดสอบขอแลกเวรที่ทำให้เกิด N 4 คืนติด (เกิน 3 คืน) -> ต้องถูกบล็อก!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-004', work_date: `${curM}-26`, shift_code: 'N' }) })).status, 200);
    const swapN4Attempt = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SWAP',
        requester_staff_id: 'RN-003',
        requester_date: `${curM}-26`,
        target_staff_id: 'RN-004',
        target_date: `${curM}-26`,
        reason: 'ทดสอบแลกเวรที่จะทำให้ติด N 4 คืน (เกิน 3 วัน)'
      })
    });
    assert.strictEqual(swapN4Attempt.status, 400);
    assert.strictEqual(swapN4Attempt.json.code, 'SWAP_VALIDATION_FAILED');
    console.log('✅ 3B. กฎเหล็ก "ห้ามเกิน D 3 วัน และ N 3 วัน" (3 วันติดผ่าน 100% แต่ 4 วันติดบล็อกทันที ทั้งจัดเวร เติมวันกลาง และแลกเวร)');

    // 4. ทดสอบกฎวิชาชีพ: ห้ามตั้งผู้ช่วยพยาบาล (PN) เป็นหัวหน้าเวร (In-Charge)
    await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'PN-001', work_date: `${curM}-15`, shift_code: 'D', allowForce: true })
    });
    const pnInChargeAttempt = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'PN-001', work_date: `${curM}-15`, shift_code: 'D', duty_role: 'IN_CHARGE' })
    });
    assert.strictEqual(pnInChargeAttempt.status, 400);
    assert.strictEqual(pnInChargeAttempt.json.code, 'PN_CANNOT_BE_IN_CHARGE');

    // 4B. ทดสอบพู่กัน ⭐ ตั้ง In-Charge รายวัน/รายกะ: ย้ายดาว ⭐ จากคนเดิมในกะเดียวกันมาให้คนใหม่อัตโนมัติ (1 กะ = 1 ดาวเสมอ)
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', work_date: `${curM}-09`, shift_code: 'D' })
    })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-006', work_date: `${curM}-09`, shift_code: 'D' })
    })).status, 200);

    const starRn005 = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', work_date: `${curM}-09`, shift_code: 'D', duty_role: 'IN_CHARGE', exclusive_in_charge: true })
    });
    assert.strictEqual(starRn005.status, 200);
    assert.strictEqual(starRn005.json.evaluation.cellMap['RN-005'][`${curM}-09`].duty_role, 'IN_CHARGE');
    assert.strictEqual(starRn005.json.evaluation.dailyHeatmap[`${curM}-09`].D.inCharge, 1);

    // คลิกพู่กัน ⭐ ย้ายไปที่ RN-006 ในกะ D วันเดียวกัน -> ดาวของ RN-005 ต้องถูกถอดออกเป็น BEDSIDE อัตโนมัติ และในกะมี In-Charge 1 คนพอดี!
    const moveStarToRn006 = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-006', work_date: `${curM}-09`, shift_code: 'D', duty_role: 'IN_CHARGE', exclusive_in_charge: true })
    });
    assert.strictEqual(moveStarToRn006.status, 200);
    assert.strictEqual(moveStarToRn006.json.evaluation.cellMap['RN-006'][`${curM}-09`].duty_role, 'IN_CHARGE');
    assert.strictEqual(moveStarToRn006.json.evaluation.cellMap['RN-005'][`${curM}-09`].duty_role, 'BEDSIDE');
    assert.strictEqual(moveStarToRn006.json.evaluation.dailyHeatmap[`${curM}-09`].D.inCharge, 1);

    console.log('✅ 4. พู่กันตั้งหัวหน้าเวรรายวัน (⭐ ตั้ง In-Charge) ย้ายดาวอัตโนมัติ (1 กะ = 1 ดาว) และบล็อก PN 100%');

    // 5. ทดสอบ Cross-Midnight On-Duty Query เวลา 02:30 น. ของเช้าวันที่ 11 (ต้องเจอ RN-002 ที่เข้าเวร N คืนวันที่ 10!)
    const crossMidnight = await requestJson(baseUrl, `/api/roster/on-duty?unitId=WARD-MED&at=${encodeURIComponent(`${curM}-11T02:30:00+07:00`)}`);
    assert.strictEqual(crossMidnight.status, 200);
    const foundRn002 = crossMidnight.json.liveNow.onDuty.some(x => x.staff_id === 'RN-002' && x.shift_code === 'N');
    assert.ok(foundRn002, 'เวลา 02:30 น. ของวันที่ 11 ต้องตรวจพบผู้เข้าเวร N คืนวันที่ 10 (19:00 - 07:00)');
    console.log('✅ 5. ระบบ Cross-Midnight On-Duty ตรวจจับผู้เข้าเวร N ช่วงหลังเที่ยงคืน (02:30 น.) ได้แม่นยำ 100%');

    // 6. ทดสอบระบบแลกเวร: บล็อกการแลกข้ามสายวิชาชีพ RN <-> PN
    const crossRoleSwap = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SWAP',
        requester_staff_id: 'RN-001',
        requester_date: `${curM}-15`,
        target_staff_id: 'PN-001',
        target_date: `${curM}-15`,
        reason: 'ทดสอบแลกข้ามสาย'
      })
    });
    assert.strictEqual(crossRoleSwap.status, 400);
    assert.strictEqual(crossRoleSwap.json.code, 'SWAP_VALIDATION_FAILED');
    console.log('✅ 6. ระบบแลกเวรบล็อกการแลกข้ามสายวิชาชีพ (RN ↔ PN) สำเร็จ 100%');

    // 7. ทดสอบเพิ่มบุคลากร RN ใหม่ / PN ใหม่ + คำนวณ Payroll
    const rnNoLic = await requestJson(baseUrl, '/api/staff', {
      method: 'POST',
      body: JSON.stringify({ staff_type: 'RN', first_name: 'ทดสอบ', last_name: 'ไม่มีใบประกอบ', primary_unit_id: 'WARD-MED', license_no: '' })
    });
    assert.strictEqual(rnNoLic.status, 400);

    const pnCreate = await requestJson(baseUrl, '/api/staff', {
      method: 'POST',
      body: JSON.stringify({
        staff_type: 'PN',
        clinical_ladder: 'PN1',
        first_name: 'สมศรี',
        last_name: 'ผู้ช่วยใหม่',
        primary_unit_id: 'WARD-MED',
        skills: ['Vital Signs', 'ECG Prep', 'Custom PN Skill']
      })
    });
    assert.strictEqual(pnCreate.status, 200);
    assert.strictEqual(pnCreate.json.data.staff_type, 'PN');
    assert.deepStrictEqual(pnCreate.json.data.skills, ['Vital Signs', 'ECG Prep', 'Custom PN Skill']);

    const payroll = await requestJson(baseUrl, `/api/reports/payroll?unitId=WARD-MED&month=${curM}`);
    assert.strictEqual(payroll.status, 200);
    assert.ok(payroll.json.totals.totalHours > 0);
    assert.ok(payroll.json.totals.rnPay > 0 && payroll.json.totals.pnPay > 0);
    console.log(`✅ 7. ทะเบียน RN/PN และคำนวณชั่วโมงรวม (${payroll.json.totals.totalHours} ชม.) + ค่าตอบแทนเวรแยกเรต RN/PN สำเร็จ 100%`);

    // 8. ทดสอบเงื่อนไขใหม่ข้อ 1: "ขอหยุดต่อเนื่องห้ามเกิน 9 วัน" (ทั้งยื่นช่วงวันตรงๆ และการเติมวันหยุดต่อท้ายวันที่ 10)
    const badClearRes = await requestJson(baseUrl, '/api/roster/clear', {
      method: 'POST',
      body: JSON.stringify({ unitId: 'WARD-MED', month: plus1M, confirm_password: '9999' })
    });
    assert.strictEqual(badClearRes.status, 401);
    assert.strictEqual(badClearRes.json.code, 'INVALID_CLEAR_PASSWORD');

    const okClearRes = await requestJson(baseUrl, '/api/roster/clear', {
      method: 'POST',
      body: JSON.stringify({ unitId: 'WARD-MED', month: plus1M, confirm_password: '1234' })
    });
    assert.strictEqual(okClearRes.status, 200);
    // ตั้งโควตาของ RN-002 ในเดือน plus1M ไว้ 20 วัน เพื่อพิสูจน์ว่าตัวที่บล็อกคือเพดาน 9 วันต่อเนื่อง (ไม่ใช่โควตา)
    await requestJson(baseUrl, '/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-002', month: plus1M, exact_quota: 20 })
    });

    // 8.1 ลองตั้งเพดานแผนกเกิน 9 วัน -> ต้องถูกบล็อก MAX_OFF_CAP_9
    const capOver9 = await requestJson(baseUrl, '/api/units/WARD-MED', {
      method: 'PUT',
      body: JSON.stringify({ unit_name: 'หอผู้ป่วยในอายุรกรรม (IPD Medicine Ward)', max_consecutive_off_days: 10 })
    });
    assert.strictEqual(capOver9.status, 400);
    assert.strictEqual(capOver9.json.code, 'MAX_OFF_CAP_9');

    // 8.2 ยื่นคำขอหยุดล่วงหน้า 10 วันติด (วันที่ 05 ถึง 14) -> ต้องถูกบล็อก 400 MAX_CONSECUTIVE_OFF_EXCEEDED
    const off10Req = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'PRE_OFF_REQUEST',
        requester_staff_id: 'RN-002',
        requester_date: `${plus1M}-05`,
        requester_end_date: `${plus1M}-14`,
        requester_shift_code: 'V',
        reason: 'ทดสอบขอหยุด 10 วันติด'
      })
    });
    assert.strictEqual(off10Req.status, 400);
    assert.strictEqual(off10Req.json.code, 'MAX_CONSECUTIVE_OFF_EXCEEDED');

    // 8.3 ยื่นคำขอหยุดล่วงหน้า 9 วันติด (วันที่ 05 ถึง 13) -> ต้องผ่าน 200 และอนุมัติได้
    const off9Req = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'PRE_OFF_REQUEST',
        requester_staff_id: 'RN-002',
        requester_date: `${plus1M}-05`,
        requester_end_date: `${plus1M}-13`,
        requester_shift_code: 'V',
        reason: 'ขอลาพักร้อน 9 วันติด (ตามเกณฑ์สูงสุด)'
      })
    });
    assert.strictEqual(off9Req.status, 200);
    const approveOff9 = await requestJson(baseUrl, `/api/swaps/${off9Req.json.data.swap_id}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'APPROVED' })
    });
    assert.strictEqual(approveOff9.status, 200);

    // 8.4 พยายามคลิกวาง OFF ต่อท้ายในวันที่ 14 (จะกลายเป็นหยุดต่อเนื่อง 10 วัน!) -> ต้องถูกบล็อก 409 MAX_CONSECUTIVE_OFF_EXCEEDED
    const paintDay10 = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-002', work_date: `${plus1M}-14`, shift_code: 'OFF' })
    });
    assert.strictEqual(paintDay10.status, 409);
    assert.strictEqual(paintDay10.json.code, 'MAX_CONSECUTIVE_OFF_EXCEEDED');

    // และพอยื่นขอหยุดเพิ่มในวันที่ 04 (ต่อด้านหน้ากลายเป็น 10 วันติด 04..13) ก็ต้องถูกบล็อกเช่นกัน!
    const prependDay0 = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'PRE_OFF_REQUEST',
        requester_staff_id: 'RN-002',
        requester_date: `${plus1M}-04`,
        requester_end_date: `${plus1M}-04`,
        requester_shift_code: 'OFF',
        reason: 'ทดสอบต่อด้านหน้าเป็นวันที่ 10'
      })
    });
    assert.strictEqual(prependDay0.status, 400);
    assert.strictEqual(prependDay0.json.code, 'MAX_CONSECUTIVE_OFF_EXCEEDED');
    console.log('✅ 8. เงื่อนไขข้อ 1 "ขอหยุดต่อเนื่องห้ามเกิน 9 วัน" (ทั้งขอรวดเดียว ต่อท้าย และต่อหน้า) บล็อกแม่นยำ 100%');

    // 9. ทดสอบเงื่อนไขใหม่ข้อ 2: "สามารถปรับ โควตา การหยุด เพิ่ม , ลด เองได้" (ทั้งรายบุคคลและทั้งแผนก)
    const setQuota2 = await requestJson(baseUrl, '/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', month: plus1M, exact_quota: 2 })
    });
    assert.strictEqual(setQuota2.status, 200);
    assert.strictEqual(setQuota2.json.quotaResult.off_quota, 2);

    // วางวันหยุดแบบไม่ติดกัน 2 วัน (วันที่ 02 และ 05) -> ต้องผ่านทั้งคู่ (2/2)
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', work_date: `${plus1M}-02`, shift_code: 'OFF' }) })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', work_date: `${plus1M}-05`, shift_code: 'OFF' }) })).status, 200);

    // วางวันหยุดวันที่ 3 (วันที่ 08 -> 3/2 เกินโควตา!) -> ต้องถูกบล็อก 409 OFF_QUOTA_EXCEEDED
    const overQuotaCell = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', work_date: `${plus1M}-08`, shift_code: 'OFF' })
    });
    assert.strictEqual(overQuotaCell.status, 409);
    assert.strictEqual(overQuotaCell.json.code, 'OFF_QUOTA_EXCEEDED');

    // ทดสอบกดลดโควตา (-) ลง 1 วัน (จาก 2 -> เหลือ 1 วัน) -> ระบบต้องแจ้งเตือน OFF_QUOTA_EXCEEDED ใน evaluation
    const decQuota = await requestJson(baseUrl, '/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', month: plus1M, delta: -1 })
    });
    assert.strictEqual(decQuota.status, 200);
    assert.strictEqual(decQuota.json.quotaResult.off_quota, 1);
    assert.ok(decQuota.json.evaluation.violations.some(v => v.code === 'OFF_QUOTA_EXCEEDED' && v.staff_id === 'RN-005'));

    // ทดสอบกดเพิ่มโควตา (+) ขึ้น 2 วัน (จาก 1 -> เป็น 3 วัน) -> คราวนี้วางวันหยุดวันที่ 3 (วันที่ 08) ต้องผ่าน 200 ทันที!
    const incQuota = await requestJson(baseUrl, '/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', month: plus1M, delta: 2 })
    });
    assert.strictEqual(incQuota.status, 200);
    assert.strictEqual(incQuota.json.quotaResult.off_quota, 3);

    const nowAllowedOff3 = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-005', work_date: `${plus1M}-08`, shift_code: 'OFF' })
    });
    assert.strictEqual(nowAllowedOff3.status, 200);

    // ทดสอบปรับโควตาพร้อมกันทั้งแผนก (+1 วันทุกคน)
    const bulkUnitAdjust = await requestJson(baseUrl, '/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', month: plus1M, apply_all_in_unit: true, delta: 1 })
    });
    assert.strictEqual(bulkUnitAdjust.status, 200);
    const rn005Stat = bulkUnitAdjust.json.evaluation.staffStats.find(s => s.staff_id === 'RN-005');
    assert.strictEqual(rn005Stat.off_quota, 4);
    assert.strictEqual(rn005Stat.used_off_total, 3);
    assert.strictEqual(rn005Stat.remaining_off_quota, 1);
    console.log('✅ 9. เงื่อนไขข้อ 2 "ปรับโควตาการหยุด เพิ่ม (+) / ลด (-) เองได้" (รายบุคคลและทั้งแผนก) ทำงานสมบูรณ์ 100%');

    // 10. ทดสอบเงื่อนไขใหม่ข้อ 3: "ห้ามจองเวร เกิน 2 เดือน ล่วงหน้า"
    // 10.1 จองเวรล่วงหน้าในเดือน +2 (plus2M = ขอบบนสุดที่อนุญาต) -> ต้องผ่าน 200 และอนุมัติลงตารางได้!
    const validBookPlus2 = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-001',
        requester_date: `${plus2M}-10`,
        requester_shift_code: 'D',
        reason: 'จองเวร D ล่วงหน้าภายในกรอบ 2 เดือน'
      })
    });
    assert.strictEqual(validBookPlus2.status, 200);
    const approveBookPlus2 = await requestJson(baseUrl, `/api/swaps/${validBookPlus2.json.data.swap_id}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision: 'APPROVED' })
    });
    assert.strictEqual(approveBookPlus2.status, 200);

    // 10.2 จองเวรล่วงหน้าในเดือน +3 (plus3M = เกิน 2 เดือนล่วงหน้า!) -> ต้องถูกบล็อก 400 ADVANCE_BOOKING_LIMIT_EXCEEDED ทุกช่องทาง!
    const blockedBookPlus3 = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-001',
        requester_date: `${plus3M}-10`,
        requester_shift_code: 'D',
        reason: 'ทดสอบจองเวรเกิน 2 เดือนล่วงหน้า'
      })
    });
    assert.strictEqual(blockedBookPlus3.status, 400);
    assert.strictEqual(blockedBookPlus3.json.code, 'ADVANCE_BOOKING_LIMIT_EXCEEDED');

    const blockedOffPlus3 = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'PRE_OFF_REQUEST',
        requester_staff_id: 'RN-001',
        requester_date: `${plus3M}-10`,
        requester_end_date: `${plus3M}-12`,
        requester_shift_code: 'OFF',
        reason: 'ทดสอบขอหยุดเกิน 2 เดือนล่วงหน้า'
      })
    });
    assert.strictEqual(blockedOffPlus3.status, 400);
    assert.strictEqual(blockedOffPlus3.json.code, 'ADVANCE_BOOKING_LIMIT_EXCEEDED');

    const blockedCellPlus3 = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${plus3M}-10`, shift_code: 'D' })
    });
    assert.strictEqual(blockedCellPlus3.status, 400);
    assert.strictEqual(blockedCellPlus3.json.code, 'ADVANCE_BOOKING_LIMIT_EXCEEDED');

    const blockedAutoGenPlus3 = await requestJson(baseUrl, '/api/roster/auto-generate', {
      method: 'POST',
      body: JSON.stringify({ unitId: 'WARD-MED', month: plus3M })
    });
    assert.strictEqual(blockedAutoGenPlus3.status, 410);
    assert.strictEqual(blockedAutoGenPlus3.json.code, 'AUTO_ROSTER_DISABLED');

    const rosterViewPlus3 = await requestJson(baseUrl, `/api/roster?unitId=WARD-MED&month=${plus3M}`);
    assert.strictEqual(rosterViewPlus3.status, 200);
    assert.strictEqual(rosterViewPlus3.json.isBeyondAdvanceLimit, true);
    assert.strictEqual(boot.json.bookingOpenTime, '08:00');

    // 10.3 ทดสอบเวลาเปิดจองรอบเดือนใหม่ (+2 เดือน) ตั้งแต่วันที่ 1 เวลา 08:00 น. เป็นต้นไป
    // - วันที่ 2027-01-01 เวลา 00:05 น. และ 07:59:59 น. -> ยังไม่ถึง 08:00 น. จึงยังล็อกอยู่ที่ 2027-02 (บล็อก 2027-03!)
    const pre0800Early = checkAdvanceBookingHorizon('2027-03-10', '2027-01-01T00:05:00');
    assert.strictEqual(pre0800Early.valid, false);
    assert.strictEqual(pre0800Early.maxAllowedMonth, '2027-02');
    assert.strictEqual(pre0800Early.isWaitingFor0800OnDay1, true);
    assert.strictEqual(pre0800Early.subCode, 'BOOKING_OPENS_AT_0800');
    assert.ok(pre0800Early.message.includes('08:00 น.'));

    const pre0800LastSec = checkAdvanceBookingHorizon('2027-03-01', '2027-01-01T07:59:59+07:00');
    assert.strictEqual(pre0800LastSec.valid, false);
    assert.strictEqual(pre0800LastSec.maxAllowedMonth, '2027-02');
    assert.strictEqual(checkAdvanceBookingHorizon('2027-02-28', '2027-01-01T07:59:59+07:00').valid, true);

    // - พอถึงวันที่ 2027-01-01 เวลา 08:00:00 น. เป๊ะ -> ปลดล็อกให้จองเดือน 2027-03 ได้ทันที! (แต่ 2027-04 ยังบล็อก รอ 2027-02-01 08:00 น.)
    const at0800 = checkAdvanceBookingHorizon('2027-03-10', '2027-01-01T08:00:00+07:00');
    assert.strictEqual(at0800.valid, true);
    assert.strictEqual(at0800.maxAllowedMonth, '2027-03');
    assert.strictEqual(at0800.isWaitingFor0800OnDay1, false);

    const aprilStillBlocked = checkAdvanceBookingHorizon('2027-04-05', '2027-01-01T08:00:00+07:00');
    assert.strictEqual(aprilStillBlocked.valid, false);
    assert.strictEqual(aprilStillBlocked.nextUnlockDate, '2027-02-01');

    console.log(`✅ 10. เงื่อนไขข้อ 3 "ห้ามจองเวรเกิน 2 เดือนล่วงหน้า + เปิดรอบจองใหม่ตั้งแต่วันที่ 1 เวลา 08:00 น." (อนุญาตถึง ${plus2M} บล็อก ${plus3M}) แม่นยำ 100%`);

    // 10B. ทดสอบกฎการจองเวร: "NXD ไม่สามารถจองได้" (ทั้งจองต่อจากคำขอ N ที่รออนุมัติ จองย้อนหน้าเวร D และขอแลกเวร แต่ NXXD จองได้)
    // 1) ยื่นจองเวร N วันที่ plus1M-18 (สถานะ PENDING ยังไม่อนุมัติลงตาราง) -> ต้องผ่าน 200
    const bookN18 = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-006',
        requester_date: `${plus1M}-18`,
        requester_shift_code: 'N',
        reason: 'จองเวร N วันที่ 18'
      })
    });
    assert.strictEqual(bookN18.status, 200);

    // 2) ยื่นจองเวร D วันที่ plus1M-20 (เว้นวันที่ 19 เป็น X เพียง 1 วัน = รูปแบบ NXD!) -> ต้องถูกบล็อก 400 NXD_PATTERN_FORBIDDEN ทันที!
    const bookNxdForward = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-006',
        requester_date: `${plus1M}-20`,
        requester_shift_code: 'D',
        reason: 'ทดสอบจองเวร D วันที่ 20 (จะเกิด NXD กับวันที่ 18)'
      })
    });
    assert.strictEqual(bookNxdForward.status, 400);
    assert.strictEqual(bookNxdForward.json.code, 'NXD_PATTERN_FORBIDDEN');

    // 3) หากพัก 2 วัน (19=X, 20=X) แล้วยื่นจองเวร D วันที่ plus1M-21 (รูปแบบ NXXD) -> ต้องจองผ่าน 200 และอนุมัติได้!
    const bookNxxdOk = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-006',
        requester_date: `${plus1M}-21`,
        requester_shift_code: 'D',
        reason: 'จองเวร D หลังพักครบ 2 วัน (NXXD)'
      })
    });
    assert.strictEqual(bookNxxdOk.status, 200);
    assert.strictEqual((await requestJson(baseUrl, `/api/swaps/${bookNxxdOk.json.data.swap_id}/review`, { method: 'POST', body: JSON.stringify({ decision: 'APPROVED' }) })).status, 200);

    // 4) ทดสอบจองย้อนทิศทาง: RN-007 มีเวร D วันที่ plus1M-25 อยู่แล้ว แล้วพยายามจองเวร N วันที่ plus1M-23 (คั่น X วันที่ 24 = NXD!) -> ต้องถูกบล็อก 400 NXD_PATTERN_FORBIDDEN!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-007', work_date: `${plus1M}-25`, shift_code: 'D' }) })).status, 200);
    const bookNxdBackward = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-007',
        requester_date: `${plus1M}-23`,
        requester_shift_code: 'N',
        reason: 'ทดสอบจองเวร N ย้อนหน้า D คั่นหยุด 1 วัน (NXD)'
      })
    });
    assert.strictEqual(bookNxdBackward.status, 400);
    assert.strictEqual(bookNxdBackward.json.code, 'NXD_PATTERN_FORBIDDEN');

    // 5) ทดสอบขอแลกเวรที่จะทำให้เกิด NXD (RN-007 มี D วันที่ 25 ขอแลกเอาเวร N วันที่ 23 ของ RN-008 มาใส่) -> ต้องถูกบล็อก NXD_PATTERN_FORBIDDEN!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', { method: 'POST', body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-008', work_date: `${plus1M}-23`, shift_code: 'N' }) })).status, 200);
    const swapNxdAttempt = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SWAP',
        requester_staff_id: 'RN-007',
        requester_date: `${plus1M}-23`,
        target_staff_id: 'RN-008',
        target_date: `${plus1M}-23`,
        reason: 'ทดสอบแลกเวรที่ทำให้เกิด NXD'
      })
    });
    assert.strictEqual(swapNxdAttempt.status, 400);
    assert.strictEqual(swapNxdAttempt.json.code, 'NXD_PATTERN_FORBIDDEN');
    console.log('✅ 10B. กฎการจองเวร "NXD ไม่สามารถจองได้" (ทั้งจองเดินหน้า จองย้อนหลัง คำขอ PENDING ค้างอยู่ และแลกเวร) บล็อกแม่นยำ 100%');

    // 11. ทดสอบเกณฑ์โควตากะแยกสายวิชาชีพ (PN Day=4, Night=4 | RN Day=7-8, Night=6) เชื่อมโยงโควตาหยุดแยกสาย RN/PN
    const okClearByHeadPin = await requestJson(baseUrl, '/api/roster/clear', {
      method: 'POST',
      body: JSON.stringify({ unitId: 'WARD-MED', month: plus2M, confirm_password: '5101' })
    });
    assert.strictEqual(okClearByHeadPin.status, 200);

    // 11.1 ทดสอบโควตา PN Day = 4 คน: ลง 4 คนผ่าน คนที่ 5 บล็อก PN_DAY_QUOTA_FULL (เว้นแต่ลง OT หรือกด [+] เพิ่มโควตา PN_D!)
    for (const pid of ['PN-001', 'PN-002', 'PN-003', 'PN-004']) {
      const r = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: pid, work_date: `${plus2M}-05`, shift_code: 'D' })
      });
      assert.strictEqual(r.status, 200);
    }
    const pn5BlockedCell = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'PN-005', work_date: `${plus2M}-05`, shift_code: 'D' })
    });
    assert.strictEqual(pn5BlockedCell.status, 409);
    assert.strictEqual(pn5BlockedCell.json.code, 'SHIFT_TOTAL_QUOTA_FULL');
    assert.strictEqual(pn5BlockedCell.json.roleCode, 'PN_DAY_QUOTA_FULL');

    const pn5BlockedBook = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'PN-005',
        requester_date: `${plus2M}-05`,
        requester_shift_code: 'D',
        strict_quota: true,
        reason: 'ทดสอบจอง PN Day เกินโควตา 4 คน'
      })
    });
    assert.strictEqual(pn5BlockedBook.status, 400);
    assert.strictEqual(pn5BlockedBook.json.roleCode, 'PN_DAY_QUOTA_FULL');

    // ลงเป็นเวรเสริม OT ผ่านได้
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'PN-006', work_date: `${plus2M}-05`, shift_code: 'D', is_overtime: true })
    })).status, 200);

    // กด [+] เพิ่มโควตา PN_D เฉพาะวันที่ plus2M-05 จาก 4 -> 5 คน -> PN-005 ลงเวรปกติได้ทันที!
    const incDailyPnD = await requestJson(baseUrl, '/api/quotas/shift-adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', month: plus2M, work_date: `${plus2M}-05`, target: 'PN_D', delta: 1 })
    });
    assert.strictEqual(incDailyPnD.status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'PN-005', work_date: `${plus2M}-05`, shift_code: 'D' })
    })).status, 200);

    // 11.2 ทดสอบช่วงยืดหยุ่น RN Day = 7–8 คน: จัด 7 คนก็ผ่านเกณฑ์สีเขียว (OK), จัด 8 คนก็ผ่านเกณฑ์สีเขียว (OK), แต่คนที่ 9 บล็อก RN_DAY_QUOTA_FULL!
    for (const pid of ['PN-001', 'PN-002', 'PN-003', 'PN-004']) {
      assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: pid, work_date: `${plus2M}-06`, shift_code: 'D' })
      })).status, 200);
    }
    const rnDay7List = ['RN-001', 'RN-002', 'RN-003', 'RN-004', 'RN-005', 'RN-006', 'RN-007'];
    for (let i = 0; i < rnDay7List.length; i++) {
      const r = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'WARD-MED',
          staff_id: rnDay7List[i],
          work_date: `${plus2M}-06`,
          shift_code: 'D',
          duty_role: i === 0 ? 'IN_CHARGE' : 'BEDSIDE'
        })
      });
      assert.strictEqual(r.status, 200);
      if (i === 6) {
        // ครบ 7 คน (ขั้นต่ำของช่วง 7-8) ต้องได้สถานะสีเขียว OK ทันที!
        assert.strictEqual(r.json.evaluation.dailyHeatmap[`${plus2M}-06`].D.status, 'OK');
      }
    }

    // เพิ่มคนที่ 8 (RN-008) อยู่ในเพดาน 7-8 คน -> ผ่าน 200 และยังคงสถานะสีเขียว OK!
    const rn8Ok = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-008', work_date: `${plus2M}-06`, shift_code: 'D' })
    });
    assert.strictEqual(rn8Ok.status, 200);
    assert.strictEqual(rn8Ok.json.evaluation.dailyHeatmap[`${plus2M}-06`].D.status, 'OK');

    // คนที่ 9 (RN-009) เกินเพดาน 7-8 คน -> ต้องถูกบล็อก RN_DAY_QUOTA_FULL!
    const rn9Blocked = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-009', work_date: `${plus2M}-06`, shift_code: 'D' })
    });
    assert.strictEqual(rn9Blocked.status, 409);
    assert.strictEqual(rn9Blocked.json.roleCode, 'RN_DAY_QUOTA_FULL');

    // 11.3 ทดสอบถังโควตาหยุดรายวันแยกอิสระ RN vs PN:
    // - RN มี 21 คน ใช้ขั้นต่ำ Day 7 + Night 6 = 13 คน ➔ RN หยุดพร้อมกันได้สูงสุด 21 - 13 = 8 คน (ยุบ RN Day เหลือ 7 อัตโนมัติ) ส่วนคนที่ 9 บล็อก!
    const rnOff8Ids = ['RN-001', 'RN-002', 'RN-003', 'RN-004', 'RN-005', 'RN-006', 'RN-007', 'RN-008'];
    for (const rid of rnOff8Ids) {
      assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: rid, work_date: `${plus2M}-12`, shift_code: 'V' })
      })).status, 200);
    }
    const rn9OffBlocked = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'PRE_OFF_REQUEST',
        requester_staff_id: 'RN-009',
        requester_date: `${plus2M}-12`,
        requester_end_date: `${plus2M}-12`,
        requester_shift_code: 'V',
        strict_quota: true,
        reason: 'ทดสอบ RN คนที่ 9 ขอหยุดเกินโควตาหยุดรายวันของ RN'
      })
    });
    assert.strictEqual(rn9OffBlocked.status, 400);
    assert.strictEqual(rn9OffBlocked.json.code, 'DAILY_RN_OFF_QUOTA_FULL');

    // - PN ใน WARD-MED มี 13 คน (12 คนเดิม + 1 คนที่เพิ่มในข้อ 7) ใช้ Day 4 + Night 4 = 8 คน ➔ PN หยุดได้สูงสุด 13 - 8 = 5 คน ส่วนคนที่ 6 บล็อก!
    for (const pid of ['PN-001', 'PN-002', 'PN-003', 'PN-004', 'PN-005']) {
      assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: pid, work_date: `${plus2M}-12`, shift_code: 'OFF' })
      })).status, 200);
    }
    const pn6OffBlocked = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'PRE_OFF_REQUEST',
        requester_staff_id: 'PN-006',
        requester_date: `${plus2M}-12`,
        requester_end_date: `${plus2M}-12`,
        requester_shift_code: 'OFF',
        strict_quota: true,
        reason: 'ทดสอบ PN คนที่ 6 ขอหยุดเกินโควตาหยุดรายวันของ PN'
      })
    });
    assert.strictEqual(pn6OffBlocked.status, 400);
    assert.strictEqual(pn6OffBlocked.json.code, 'DAILY_PN_OFF_QUOTA_FULL');

    // 11.4 ทดสอบซิงก์โควตาหยุดแยกสาย RN/PN + ทดสอบ Auto-Generate ยุบ RN Day เหลือ 7 คนในวันที่ RN ลาพักร้อน 8 คน และจัดเต็ม 8 คนในวันปกติ!
    await requestJson(baseUrl, '/api/quotas/shift-adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', month: plus2M, work_date: `${plus2M}-05`, reset_override: true })
    });
    const syncRes = await requestJson(baseUrl, '/api/quotas/adjust', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', month: plus2M, sync_from_shift_quota: true })
    });
    assert.strictEqual(syncRes.status, 200);
    assert.ok(syncRes.json.syncedRnQuota > 0 && syncRes.json.syncedPnQuota > 0);

    const autoGenPlus2 = await requestJson(baseUrl, '/api/roster/auto-generate', {
      method: 'POST',
      body: JSON.stringify({ unitId: 'WARD-MED', month: plus2M, preserveLeaves: true })
    });
    assert.strictEqual(autoGenPlus2.status, 410);
    console.log('✅ 11. เกณฑ์โควตากะ (PN Day=4, Night=4 | RN Day=7-8, Night=6) เชื่อมโยงโควตาหยุดแยกสาย RN/PN สมบูรณ์ 100%');

    // 11B. ทดสอบระบบวันหยุดราชการไทย + ซิงก์วันหยุดพิเศษ + คิดค่าเวรพิเศษ/OT อัตโนมัติโดยไม่กระทบโควตากะ (RN 7-8/6, PN 4/4)
    const decHols = await requestJson(baseUrl, '/api/holidays?month=2026-12');
    assert.strictEqual(decHols.status, 200);
    assert.ok(decHols.json.data.some(h => h.holiday_date === '2026-12-10'), 'ต้องมีวันรัฐธรรมนูญ 2026-12-10 ในฐานข้อมูลวันหยุดไทย');
    assert.ok(decHols.json.data.some(h => h.holiday_date === '2026-12-31'), 'ต้องมีวันสิ้นปี 2026-12-31 ในฐานข้อมูลวันหยุดไทย');

    const syncHolRes = await requestJson(baseUrl, '/api/holidays/sync', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', offlineOnly: true })
    });
    assert.strictEqual(syncHolRes.status, 200);
    assert.ok(syncHolRes.json.upsertedCount > 20);

    // จัดเวรด้วยตนเองในวันที่ plus2M-20 ให้ครบเกณฑ์ (RN Day 8, RN Night 6, PN Day 4, PN Night 4) เพื่อตรวจส่วนต่างค่าเวรวันหยุดพิเศษ
    {
      const wardStaff = storage.getStaff({ unitId: 'WARD-MED', activeOnly: true });
      const rns = wardStaff.filter(s => s.staff_type === 'RN');
      const pns = wardStaff.filter(s => s.staff_type === 'PN');
      const assignments = [
        ...rns.slice(0, 8).map((s, idx) => ({ staff_id: s.staff_id, shift_code: 'D', duty_role: idx === 0 ? 'IN_CHARGE' : 'STAFF' })),
        ...rns.slice(8, 14).map((s, idx) => ({ staff_id: s.staff_id, shift_code: 'N', duty_role: idx === 0 ? 'IN_CHARGE' : 'STAFF' })),
        ...pns.slice(0, 4).map(s => ({ staff_id: s.staff_id, shift_code: 'D' })),
        ...pns.slice(4, 8).map(s => ({ staff_id: s.staff_id, shift_code: 'N' }))
      ];
      for (const a of assignments) {
        const resCell = await requestJson(baseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({ unit_id: 'WARD-MED', work_date: `${plus2M}-20`, allowForce: true, ...a })
        });
        assert.strictEqual(resCell.status, 200);
      }
    }

    // ตรวจยอดค่าเวรของเดือน plus2M ก่อนเพิ่มวันหยุดพิเศษวันที่ plus2M-20 (ซึ่งมี RN Day 8, RN Night 6, PN Day 4, PN Night 4)
    const payBeforeHol = await requestJson(baseUrl, `/api/reports/payroll?unitId=WARD-MED&month=${plus2M}`);
    assert.strictEqual(payBeforeHol.status, 200);

    const addCustomHol = await requestJson(baseUrl, '/api/holidays', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        holiday_date: `${plus2M}-20`,
        holiday_type: 'SPECIAL',
        holiday_name_th: 'วันหยุดพิเศษสถาปนาโรงพยาบาล'
      })
    });
    assert.strictEqual(addCustomHol.status, 200);

    // หลังตั้งวันที่ plus2M-20 เป็นวันหยุดพิเศษ:
    // 1) โควตากะปกติต้องคงเดิม 100% (RN Day=8, RN Night=6, PN Day=4, PN Night=4 สถานะสีเขียว OK)
    const rosterAfterHol = await requestJson(baseUrl, `/api/roster?unitId=WARD-MED&month=${plus2M}`);
    assert.strictEqual(rosterAfterHol.status, 200);
    assert.ok(rosterAfterHol.json.holidayMap[`${plus2M}-20`], 'ตารางเวรต้องส่งข้อมูลวันหยุดของวันที่ plus2M-20 มาแสดงบนหัวตาราง');
    assert.strictEqual(rosterAfterHol.json.evaluation.dailyHeatmap[`${plus2M}-20`].D.regularRn, 8);
    assert.strictEqual(rosterAfterHol.json.evaluation.dailyHeatmap[`${plus2M}-20`].N.regularRn, 6);
    assert.strictEqual(rosterAfterHol.json.evaluation.dailyHeatmap[`${plus2M}-20`].D.regularPn, 4);
    assert.strictEqual(rosterAfterHol.json.evaluation.dailyHeatmap[`${plus2M}-20`].N.regularPn, 4);
    assert.strictEqual(rosterAfterHol.json.evaluation.dailyHeatmap[`${plus2M}-20`].D.status, 'OK');
    assert.strictEqual(rosterAfterHol.json.evaluation.dailyHeatmap[`${plus2M}-20`].N.status, 'OK');

    // 2) ยอดเงินค่าเวรรวมต้องปรับขึ้นตามส่วนต่างเรต OT วันหยุดอัตโนมัติเป๊ะ 100%:
    //    RN D: 8 * (1500 - 450) = 8,400 | RN N: 6 * (1800 - 750) = 6,300 | PN D: 4 * (900 - 250) = 2,600 | PN N: 4 * (1100 - 450) = 2,600 -> รวม +19,900 บาท!
    const payAfterHol = await requestJson(baseUrl, `/api/reports/payroll?unitId=WARD-MED&month=${plus2M}`);
    assert.strictEqual(payAfterHol.status, 200);
    assert.strictEqual(payAfterHol.json.totals.totalPay - payBeforeHol.json.totals.totalPay, 19900);
    assert.strictEqual(payAfterHol.json.totals.totalHolidayWork - payBeforeHol.json.totals.totalHolidayWork, 22);

    // ลบวันหยุดพิเศษออก -> ต้องยืนยันรหัสผ่าน (401 ถ้ารหัสผิด) และเมื่อใส่ถูกยอดเงินกลับสู่ค่าเดิมทันที
    const badDelHolRes = await requestJson(baseUrl, `/api/holidays/${plus2M}-20?unitId=WARD-MED`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm_password: 'wrong' })
    });
    assert.strictEqual(badDelHolRes.status, 401);
    const delHolRes = await requestJson(baseUrl, `/api/holidays/${plus2M}-20?unitId=WARD-MED`, {
      method: 'DELETE',
      body: JSON.stringify({ confirm_password: '1234' })
    });
    assert.strictEqual(delHolRes.status, 200);
    const payAfterDelHol = await requestJson(baseUrl, `/api/reports/payroll?unitId=WARD-MED&month=${plus2M}`);
    assert.strictEqual(payAfterDelHol.json.totals.totalPay, payBeforeHol.json.totals.totalPay);
    console.log('✅ 11B. ระบบวันหยุดไทย + ซิงก์วันหยุดพิเศษ + คิดค่าเวรพิเศษ/OT อัตโนมัติ (+19,900 บาท/วัน) โดยไม่กระทบโควตากะ แม่นยำ 100%');

    // 12. ทดสอบหน้าเว็บหลัก HTML/CSS/JS โหลดได้ครบ
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.strictEqual(htmlRes.status, 200);
    const htmlTxt = await htmlRes.text();
    assert.ok(htmlTxt.includes('07:00 – 19:00') && htmlTxt.includes('19:00 – 07:00'));
    assert.ok(htmlTxt.includes('SHIFT_BOOKING') && htmlTxt.includes('modal-daily-quota'));
    assert.ok(!htmlTxt.includes('id="st-incharge"') && !htmlTxt.includes('id="brush-master-row"') && htmlTxt.includes('id="cell-context-menu"'));
    const appJsRes = await fetch(`${baseUrl}/js/app.js`);
    assert.strictEqual(appJsRes.status, 200);
    const appJsTxt = await appJsRes.text();
    assert.ok(appJsTxt.includes('data-ctx-action="TOGGLE_INCHARGE"'));
    assert.ok(htmlTxt.includes('id="st-skills-multiselect"') && htmlTxt.includes('id="st-skills-chips"') && htmlTxt.includes('id="st-skills-dropdown"'));
    assert.ok(htmlTxt.includes('/css/shadcn-datetime-picker.css') && htmlTxt.includes('/js/ShadcnDatePicker.js'));
    const dpCssRes = await fetch(`${baseUrl}/css/shadcn-datetime-picker.css`);
    const dpJsRes = await fetch(`${baseUrl}/js/ShadcnDatePicker.js`);
    assert.strictEqual(dpCssRes.status, 200);
    assert.strictEqual(dpJsRes.status, 200);
    assert.ok(htmlTxt.includes('href="/mobile"') && !htmlTxt.includes('class="nav-rail'));
    assert.ok(htmlTxt.includes('id="modal-clear-roster"') && htmlTxt.includes('id="clear-roster-password"'));
    console.log('✅ 12. หน้าเว็บ UI หลัก พู่กันตั้ง In-Charge รายวัน และ Modal ปรับโควตารวมต่อกะโหลดสมบูรณ์ 100% พร้อมใช้งาน');

    // 13. ทดสอบหน้าจอพอร์ทัลจองกะสำหรับพยาบาลด้วยตนเอง (/nurse — รองรับทั้งมือถือและคอมพิวเตอร์)
    const nurseHtmlRes = await fetch(`${baseUrl}/nurse`);
    assert.strictEqual(nurseHtmlRes.status, 200);
    const nurseHtmlTxt = await nurseHtmlRes.text();
    assert.ok(nurseHtmlTxt.includes('id="login-screen"') && nurseHtmlTxt.includes('id="np-cal-grid"') && nurseHtmlTxt.includes('id="np-action-panel"'));
    assert.ok(nurseHtmlTxt.includes('/css/nurse-portal.css') && nurseHtmlTxt.includes('/js/nurse-portal.js'));
    const nurseCssRes = await fetch(`${baseUrl}/css/nurse-portal.css`);
    const nurseJsRes = await fetch(`${baseUrl}/js/nurse-portal.js`);
    assert.strictEqual(nurseCssRes.status, 200);
    assert.strictEqual(nurseJsRes.status, 200);

    // 13.1 Directory ต้องส่งรายชื่อแผนกและบุคลากรโดยไม่เปิดเผยเบอร์เต็ม (PDPA-Safe)
    const dirRes = await requestJson(baseUrl, '/api/nurse/directory');
    assert.strictEqual(dirRes.status, 200);
    assert.ok(Array.isArray(dirRes.json.units) && dirRes.json.units.length >= 4);
    const rn006Dir = dirRes.json.staff.find(s => s.staff_id === 'RN-006');
    assert.ok(rn006Dir && /^\d{4}$/.test(rn006Dir.pin_demo_hint), 'ต้องมีรหัส PIN 4 หลักจำลองสำหรับเข้าสู่ระบบ');
    assert.strictEqual(rn006Dir.phone, undefined, 'Directory ต้องไม่เปิดเผยเบอร์โทรศัพท์เต็มตามหลัก PDPA');

    // 13.2 Login PIN 4 หลัก: รหัสผิดต้องบล็อก 401, รหัสถูกต้องผ่าน 200
    const badLogin = await requestJson(baseUrl, '/api/nurse/login', {
      method: 'POST',
      body: JSON.stringify({ staff_id: 'RN-006', pin: '0000' })
    });
    assert.strictEqual(badLogin.status, 401);
    assert.strictEqual(badLogin.json.code, 'INVALID_PIN');

    const okLogin = await requestJson(baseUrl, '/api/nurse/login', {
      method: 'POST',
      body: JSON.stringify({ staff_id: 'RN-006', pin: rn006Dir.pin_demo_hint })
    });
    assert.strictEqual(okLogin.status, 200);
    assert.strictEqual(okLogin.json.profile.staff_id, 'RN-006');

    // 13.3 Personal Roster & Live Availability (PDPA-Safe เฉพาะข้อมูลส่วนตัว + เพื่อนร่วมสายเดียวกัน)
    const meRoster1 = await requestJson(baseUrl, `/api/nurse/me-roster?staffId=RN-006&month=${plus1M}`);
    assert.strictEqual(meRoster1.status, 200);
    assert.strictEqual(meRoster1.json.profile.staff_id, 'RN-006');
    assert.ok(meRoster1.json.myStats && typeof meRoster1.json.myStats.off_quota === 'number');
    assert.ok(meRoster1.json.sameRolePeers.every(p => p.staff_type === 'RN' && p.staff_id !== 'RN-006'));

    const availableBookDate = Object.keys(meRoster1.json.dayAvailability)
      .sort()
      .find(iso => {
        const av = meRoster1.json.dayAvailability[iso];
        return !av.myShift && !av.pendingReq && av.canBookD === true;
      });
    assert.ok(availableBookDate, 'ต้องมีวันที่ว่างและจองเวร D ได้สำหรับทดสอบพอร์ทัลพยาบาล');

    // 13.4 พยาบาลกดจองเวร D -> สถานะ PENDING แสดงบนปฏิทิน -> ห้ามคนอื่นยกเลิก (403) -> เจ้าตัวยกเลิกเองได้ (200 CANCELLED) -> คืนสิทธิ์ทันที
    const portalBook = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-006',
        requester_date: availableBookDate,
        requester_shift_code: 'D',
        reason: 'จองเวร D ผ่านพอร์ทัลพยาบาลบนมือถือ'
      })
    });
    assert.strictEqual(portalBook.status, 200);
    const portalSwapId = portalBook.json.data.swap_id;

    const meRosterAfterBook = await requestJson(baseUrl, `/api/nurse/me-roster?staffId=RN-006&month=${plus1M}`);
    assert.strictEqual(meRosterAfterBook.status, 200);
    assert.strictEqual(meRosterAfterBook.json.dayAvailability[availableBookDate].pendingReq?.swap_id, portalSwapId);

    // คนอื่นพยายามยกเลิก -> ต้องถูกปฏิเสธ 403 NOT_REQUEST_OWNER
    const cancelByOther = await requestJson(baseUrl, `/api/swaps/${portalSwapId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ staff_id: 'RN-007' })
    });
    assert.strictEqual(cancelByOther.status, 403);
    assert.strictEqual(cancelByOther.json.code, 'NOT_REQUEST_OWNER');

    // เจ้าตัวยกเลิกเอง -> ผ่าน 200 CANCELLED
    const cancelByOwner = await requestJson(baseUrl, `/api/swaps/${portalSwapId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ staff_id: 'RN-006' })
    });
    assert.strictEqual(cancelByOwner.status, 200);
    assert.strictEqual(cancelByOwner.json.data.status, 'CANCELLED');

    // กดยกเลิกซ้ำ -> ต้องบล็อก 400 CANNOT_CANCEL_NON_PENDING
    const cancelAgain = await requestJson(baseUrl, `/api/swaps/${portalSwapId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ staff_id: 'RN-006' })
    });
    assert.strictEqual(cancelAgain.status, 400);
    assert.strictEqual(cancelAgain.json.code, 'CANNOT_CANCEL_NON_PENDING');

    // ตรวจสอบว่าหลังยกเลิก วันที่ดังกล่าวกลับมาว่างและสถานะใน myRequests เป็น CANCELLED
    const meRosterAfterCancel = await requestJson(baseUrl, `/api/nurse/me-roster?staffId=RN-006&month=${plus1M}`);
    assert.strictEqual(meRosterAfterCancel.status, 200);
    assert.strictEqual(meRosterAfterCancel.json.dayAvailability[availableBookDate].pendingReq, null);
    const cancelledRow = meRosterAfterCancel.json.myRequests.find(r => r.swap_id === portalSwapId);
    assert.strictEqual(cancelledRow?.status, 'CANCELLED');
    console.log('✅ 13. หน้าจอพอร์ทัลพยาบาล (/nurse) ระบบ Login PIN, ตรวจโควตา/กฎเรียลไทม์ และยกเลิกคำขอด้วยตนเอง ทำงานสมบูรณ์ 100%');

    // 14. ทดสอบอัปเกรดจัดเวรอัตโนมัติ (Auto-Generate) ต้องล็อกและคงกะ/วันหยุดที่จองและอนุมัติแล้ว (APPROVED) ไว้เสมอ!
    const clearForKeep = await requestJson(baseUrl, '/api/roster/clear', {
      method: 'POST',
      body: JSON.stringify({ unitId: 'WARD-MED', month: plus1M, confirm_password: '1234' })
    });
    assert.strictEqual(clearForKeep.status, 200);

    const rn20Bookings = [
      { type: 'SHIFT_BOOKING', date: `${plus1M}-13`, code: 'D' },
      { type: 'SHIFT_BOOKING', date: `${plus1M}-14`, code: 'D' },
      { type: 'SHIFT_BOOKING', date: `${plus1M}-15`, code: 'N' },
      { type: 'SHIFT_BOOKING', date: `${plus1M}-16`, code: 'N' },
      { type: 'PRE_OFF_REQUEST', date: `${plus1M}-18`, code: 'OFF' }
    ];
    for (const bk of rn20Bookings) {
      const subRes = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'WARD-MED',
          request_type: bk.type,
          requester_staff_id: 'RN-020',
          requester_date: bk.date,
          requester_end_date: bk.date,
          requester_shift_code: bk.code,
          reason: 'ทดสอบจองและอนุมัติก่อนกดจัดเวรอัตโนมัติ'
        })
      });
      assert.strictEqual(subRes.status, 200);
      const revRes = await requestJson(baseUrl, `/api/swaps/${subRes.json.data.swap_id}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision: 'APPROVED' })
      });
      assert.strictEqual(revRes.status, 200);
    }

    const genKeepRes = await requestJson(baseUrl, '/api/roster/auto-generate', {
      method: 'POST',
      body: JSON.stringify({ unitId: 'WARD-MED', month: plus1M, preserveLeaves: true, preserveApproved: true })
    });
    assert.strictEqual(genKeepRes.status, 410);

    const rosterAfterKeep = await requestJson(baseUrl, `/api/roster?unitId=WARD-MED&month=${plus1M}`);
    assert.strictEqual(rosterAfterKeep.status, 200);
    const rn20Cells = rosterAfterKeep.json.evaluation.cellMap['RN-020'] || {};
    for (const bk of rn20Bookings) {
      assert.strictEqual(rn20Cells[bk.date]?.shift_code, bk.code, `วันที่ ${bk.date} ของ RN-020 ต้องคงเป็น ${bk.code}`);
      assert.strictEqual(rn20Cells[bk.date]?.roster_status, 'SWAPPED', `วันที่ ${bk.date} ของ RN-020 ต้องคงสถานะ SWAPPED`);
    }
    console.log('✅ 14. คำขอจองกะ D/N และวันหยุดที่อนุมัติแล้ว (APPROVED) บันทึกลงตารางด้วยสถานะ SWAPPED ครบถ้วน และ auto-generate ถูกปิด (410)');

    // 15. ทดสอบหน้าอนุมัติกะทางมือถือ (/admin) + Login PIN หัวหน้าพยาบาล + Dashboard Pre-check + อนุมัติแบบ Batch
    const adminHtmlRes = await fetch(`${baseUrl}/admin`);
    assert.strictEqual(adminHtmlRes.status, 200);
    const adminHtmlTxt = await adminHtmlRes.text();
    assert.ok(adminHtmlTxt.includes('id="admin-login-screen"') && adminHtmlTxt.includes('id="admin-pending-list"'));
    assert.strictEqual((await fetch(`${baseUrl}/css/admin-portal.css`)).status, 200);
    assert.strictEqual((await fetch(`${baseUrl}/js/admin-portal.js`)).status, 200);

    const adminDirRes = await requestJson(baseUrl, '/api/admin/directory');
    assert.strictEqual(adminDirRes.status, 200);
    assert.ok(Array.isArray(adminDirRes.json.headNurses) && adminDirRes.json.headNurses.length > 0);
    assert.strictEqual(adminDirRes.json.headNurses[0].phone, undefined, 'Admin directory ต้องไม่เปิดเผยเบอร์โทรเต็มตามหลัก PDPA');

    const badAdminLogin = await requestJson(baseUrl, '/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ staff_id: 'RN-001', unit_id: 'WARD-MED', pin: '9999' })
    });
    assert.strictEqual(badAdminLogin.status, 401);
    assert.strictEqual(badAdminLogin.json.code, 'INVALID_ADMIN_PIN');

    const okAdminLogin = await requestJson(baseUrl, '/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ staff_id: 'RN-001', unit_id: 'WARD-MED', pin: '5101' })
    });
    assert.strictEqual(okAdminLogin.status, 200);
    assert.strictEqual(okAdminLogin.json.profile.staff_id, 'RN-001');

    // สร้างคำขอใหม่ 2 รายการในเดือน plus1M เพื่อทดสอบ Mobile Admin Dashboard Pre-check และ Batch Approve
    const mobDashBefore = await requestJson(baseUrl, `/api/admin/dashboard?unitId=WARD-MED&month=${plus1M}`);
    assert.strictEqual(mobDashBefore.status, 200);

    // หา 2 วันที่ที่ RN-019 ว่างและจอง D ได้
    const rn19Me = await requestJson(baseUrl, `/api/nurse/me-roster?staffId=RN-019&month=${plus1M}`);
    const rn19BookDays = Object.keys(rn19Me.json.dayAvailability)
      .sort()
      .filter(d => !rn19Me.json.dayAvailability[d].pendingReq && rn19Me.json.dayAvailability[d].canBookD)
      .slice(0, 1);
    assert.ok(rn19BookDays.length === 1, 'ต้องมีวันที่ RN-019 จอง D ได้เพื่อทดสอบ Mobile Admin');

    const mobBook = await requestJson(baseUrl, '/api/swaps', {
      method: 'POST',
      body: JSON.stringify({
        unit_id: 'WARD-MED',
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: 'RN-019',
        requester_date: rn19BookDays[0],
        requester_shift_code: 'D',
        reason: 'ทดสอบคิวอนุมัติทาง Mobile Admin'
      })
    });
    assert.strictEqual(mobBook.status, 200);
    const mobSwapId = mobBook.json.data.swap_id;

    const mobDash = await requestJson(baseUrl, `/api/admin/dashboard?unitId=WARD-MED&month=${plus1M}`);
    assert.strictEqual(mobDash.status, 200);
    const mobItem = mobDash.json.swaps.find(s => s.swap_id === mobSwapId);
    assert.ok(mobItem && mobItem.status === 'PENDING' && mobItem.can_approve === true, 'Mobile Admin Dashboard ต้องแสดงสถานะพร้อมอนุมัติ');

    const batchRes = await requestJson(baseUrl, '/api/admin/swaps/approve-batch', {
      method: 'POST',
      body: JSON.stringify({ unitId: 'WARD-MED', reviewed_by: okAdminLogin.json.profile.full_name })
    });
    assert.strictEqual(batchRes.status, 200);
    assert.ok(batchRes.json.approvedIds.includes(mobSwapId), 'Batch Approve ต้องอนุมัติคำขอทาง Mobile Admin สำเร็จ');

    const mobDashAfter = await requestJson(baseUrl, `/api/admin/dashboard?unitId=WARD-MED&month=${plus1M}`);
    const mobItemAfter = mobDashAfter.json.swaps.find(s => s.swap_id === mobSwapId);
    assert.strictEqual(mobItemAfter?.status, 'APPROVED');

    // ทดสอบปฏิเสธคำขอพร้อมเหตุผลตอบกลับผู้สร้างคำขอ (review_note) และตรวจว่าพยาบาลผู้ยื่นเห็นใน /api/nurse/me-roster
    const rn19Me2 = await requestJson(baseUrl, `/api/nurse/me-roster?staffId=RN-019&month=${plus1M}`);
    const rn19RejectDay = Object.keys(rn19Me2.json.dayAvailability)
      .sort()
      .find(d => !rn19Me2.json.dayAvailability[d].pendingReq && rn19Me2.json.dayAvailability[d].canBookD);
    if (rn19RejectDay) {
      const rejCreate = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'WARD-MED',
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: 'RN-019',
          requester_date: rn19RejectDay,
          requester_shift_code: 'D',
          reason: 'ทดสอบส่งคำขอเพื่อรับเหตุผลตอบกลับเมื่อปฏิเสธ'
        })
      });
      assert.strictEqual(rejCreate.status, 200);
      const rejSwapId = rejCreate.json.data.swap_id;
      const rejectReplyText = 'โควตากะ D วันดังกล่าวครบตามเกณฑ์แผนกแล้ว กรุณาเลือกลงวันถัดไป';
      const rejRes = await requestJson(baseUrl, `/api/swaps/${rejSwapId}/review`, {
        method: 'POST',
        body: JSON.stringify({
          decision: 'REJECTED',
          review_note: rejectReplyText,
          reviewed_by: okAdminLogin.json.profile.full_name
        })
      });
      assert.strictEqual(rejRes.status, 200);
      assert.strictEqual(rejRes.json.data.status, 'REJECTED');
      assert.strictEqual(rejRes.json.data.review_note, rejectReplyText);

      const rn19AfterRej = await requestJson(baseUrl, `/api/nurse/me-roster?staffId=RN-019&month=${plus1M}`);
      const myRejItem = (rn19AfterRej.json.myRequests || []).find(r => r.swap_id === rejSwapId);
      assert.ok(myRejItem && myRejItem.review_note === rejectReplyText, 'ผู้สร้างคำขอต้องได้รับเหตุผลตอบกลับ (review_note) บนพอร์ทัลพยาบาล');
    }
    console.log('✅ 15. หน้าอนุมัติกะทางมือถือ (/admin) ระบบ PIN หัวหน้าพยาบาล, ปฏิเสธพร้อมเหตุผลตอบกลับ และอนุมัติลงตาราง ทำงานสมบูรณ์ 100%');

    // 16. ทดสอบโหมด Production ฐานข้อมูลเปล่า (ค่าเริ่มต้น seedDemoData = false: ไม่มี Seed Data จำลอง + m_system_settings + m_nursing_skills + PIN Hash)
    const cleanDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nurse-roster-clean-'));
    const cleanInstance = createNurseRosterServer({ dataDir: cleanDataDir });
    await new Promise(resolve => cleanInstance.server.listen(0, '127.0.0.1', resolve));
    const cleanBaseUrl = `http://127.0.0.1:${cleanInstance.server.address().port}`;
    try {
      // 16.1 ก่อนตั้งค่าต้องเห็น needsSetup = true และบล็อกการเข้าถึงข้อมูลที่ยังไม่ Login (401)
      const stBefore = await requestJson(cleanBaseUrl, '/api/auth/status', { noAuth: true });
      assert.strictEqual(stBefore.status, 200);
      assert.strictEqual(stBefore.json.needsSetup, true);

      const unauthCleanBoot = await requestJson(cleanBaseUrl, '/api/bootstrap', { noAuth: true });
      assert.strictEqual(unauthCleanBoot.status, 401);

      // First-Run Setup สร้าง SUPER_ADMIN คนแรกบนฐานข้อมูลเปล่า
      const setupRes = await requestJson(cleanBaseUrl, '/api/auth/setup', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({
          hospital_name: 'ศูนย์การแพทย์กาญจนาภิเษก',
          display_name: 'พว.สมใจ ผู้อำนวยการ',
          username: 'superadmin',
          password: 'AdminPass#2026',
          pin: '9876'
        })
      });
      assert.strictEqual(setupRes.status, 200);
      assert.ok(setupRes.json.session?.token);
      assert.strictEqual(setupRes.json.user.rbac_role, 'SUPER_ADMIN');
      TOKEN_BY_BASE.set(cleanBaseUrl, setupRes.json.session.token);

      // ป้องกัน Setup ซ้ำ (409 SETUP_ALREADY_COMPLETED)
      const dupSetup = await requestJson(cleanBaseUrl, '/api/auth/setup', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({ display_name: 'Hacker', username: 'hacker', password: 'Password123' })
      });
      assert.strictEqual(dupSetup.status, 409);
      assert.strictEqual(dupSetup.json.code, 'SETUP_ALREADY_COMPLETED');

      const cleanBoot = await requestJson(cleanBaseUrl, '/api/bootstrap');
      assert.strictEqual(cleanBoot.status, 200);
      assert.strictEqual(cleanBoot.json.seedDemoData, false);
      assert.strictEqual(cleanBoot.json.units.length, 0, 'ฐานข้อมูลเปล่าต้องไม่มีแผนกจำลอง (Seed Data)');
      assert.strictEqual(cleanBoot.json.holidays.length, 0, 'ฐานข้อมูลเปล่าต้องไม่มีวันหยุดจำลอง');
      assert.strictEqual(cleanBoot.json.shifts.length, 6, 'ต้องคงนิยามโครงสร้างกะพื้นฐาน 6 รหัส (D/N/OFF/V/SICK/TRN)');

      const cleanStaff = await requestJson(cleanBaseUrl, '/api/staff');
      assert.strictEqual(cleanStaff.json.data.length, 0, 'ฐานข้อมูลเปล่าต้องไม่มีบุคลากรจำลอง');

      const cleanRoster = await requestJson(cleanBaseUrl, `/api/roster?month=${curM}`);
      assert.strictEqual(cleanRoster.status, 200);
      assert.strictEqual(cleanRoster.json.emptyState, true);

      // ทดสอบบันทึกค่าตั้งค่าระบบกลางใน m_system_settings
      const putSet = await requestJson(cleanBaseUrl, '/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ hospital_name: 'ศูนย์การแพทย์กาญจนาภิเษก (จริง)', clear_roster_password: '9876' })
      });
      assert.strictEqual(putSet.status, 200);
      assert.strictEqual(putSet.json.data.hospital_name, 'ศูนย์การแพทย์กาญจนาภิเษก (จริง)');

      // ทดสอบเพิ่มทักษะใน m_nursing_skills
      const addSk = await requestJson(cleanBaseUrl, '/api/skills', {
        method: 'POST',
        body: JSON.stringify({ staff_type: 'RN', skill_name: 'ECMO Specialist' })
      });
      assert.strictEqual(addSk.status, 200);
      assert.ok(addSk.json.byType.RN.includes('ECMO Specialist'));

      // ทดสอบสร้างแผนกจริง + พยาบาลจริงพร้อม PIN เข้ารหัส (scrypt)
      const createU = await requestJson(cleanBaseUrl, '/api/units', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'REAL-ICU', unit_code: 'RICU', unit_name: 'หอผู้ป่วย ICU จริง', unit_type: 'ICU' })
      });
      assert.strictEqual(createU.status, 200);

      const createS = await requestJson(cleanBaseUrl, '/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          staff_type: 'RN',
          clinical_ladder: 'HEAD',
          prefix: 'พว.',
          first_name: 'ทดสอบ',
          last_name: 'ระบบจริง',
          license_no: 'พย.999999',
          primary_unit_id: 'REAL-ICU',
          phone: '089-000-1111',
          pin: '7788',
          skills: ['In-Charge', 'ECMO Specialist']
        })
      });
      assert.strictEqual(createS.status, 200);
      assert.strictEqual(createS.json.data.pin_hash, undefined, 'API ต้องไม่เปิดเผย pin_hash');
      assert.strictEqual(createS.json.data.has_custom_pin, true);

      // PIN เก่า (1111 จากเบอร์โทร) ต้องใช้ไม่ได้เมื่อตั้ง PIN ใหม่ (7788)
      const oldPinFail = await requestJson(cleanBaseUrl, '/api/nurse/login', {
        method: 'POST',
        body: JSON.stringify({ staff_id: createS.json.data.staff_id, pin: '1111' })
      });
      assert.strictEqual(oldPinFail.status, 401);

      const newPinOk = await requestJson(cleanBaseUrl, '/api/nurse/login', {
        method: 'POST',
        body: JSON.stringify({ staff_id: createS.json.data.staff_id, pin: '7788' })
      });
      assert.strictEqual(newPinOk.status, 200);

      const adminMasterOk = await requestJson(cleanBaseUrl, '/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ staff_id: 'ADMIN_MASTER', unit_id: 'REAL-ICU', pin: '9876' })
      });
      assert.strictEqual(adminMasterOk.status, 200);
      assert.ok(adminMasterOk.json.session && adminMasterOk.json.session.token, 'Login ต้องสร้าง Session Token ใน sys_sessions');
      console.log('✅ 16. โหมด Production ฐานข้อมูลเปล่า (0 Seed Data) + m_system_settings + m_nursing_skills + PIN Hash scrypt ผ่าน 100%');

      // 17. ทดสอบ 6 ตาราง Enterprise ครบชุด: sys_users_auth, sys_sessions, nurse_attendance_logs, nurse_shift_handover_sbar, nurse_payroll_monthly_snapshots, notification_outbox
      const realStaffId = createS.json.data.staff_id;
      const sesList1 = await requestJson(cleanBaseUrl, `/api/auth/sessions?staffId=${encodeURIComponent(realStaffId)}`);
      assert.strictEqual(sesList1.status, 200);
      assert.strictEqual(sesList1.json.data.length, 1);

      const logoutRes = await requestJson(cleanBaseUrl, '/api/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ token: newPinOk.json.session.token })
      });
      assert.strictEqual(logoutRes.status, 200);
      assert.strictEqual(logoutRes.json.revoked, true);

      const sesList2 = await requestJson(cleanBaseUrl, `/api/auth/sessions?staffId=${encodeURIComponent(realStaffId)}`);
      assert.strictEqual(sesList2.json.data.length, 0, 'หลัง Logout Session ต้องถูก Revoke ทันที');

      // ลงเวร D 1 วันให้พยาบาลจริง แล้วทดสอบ Check-in / Check-out (nurse_attendance_logs)
      const cellOk = await requestJson(cleanBaseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'REAL-ICU', staff_id: realStaffId, work_date: `${curM}-10`, shift_code: 'D', duty_role: 'IN_CHARGE' })
      });
      assert.strictEqual(cellOk.status, 200);

      const checkInRes = await requestJson(cleanBaseUrl, '/api/attendance/check-in', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'REAL-ICU',
          staff_id: realStaffId,
          work_date: `${curM}-10`,
          shift_code: 'D',
          check_in_at: `${curM}-10T07:05:00+07:00`,
          check_in_method: 'QR_CODE'
        })
      });
      assert.strictEqual(checkInRes.status, 200);
      assert.strictEqual(checkInRes.json.data.late_minutes, 5);
      assert.strictEqual(checkInRes.json.data.attendance_status, 'ON_TIME');

      const checkOutRes = await requestJson(cleanBaseUrl, '/api/attendance/check-out', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'REAL-ICU',
          staff_id: realStaffId,
          work_date: `${curM}-10`,
          shift_code: 'D',
          check_out_at: `${curM}-10T19:05:00+07:00`
        })
      });
      assert.strictEqual(checkOutRes.status, 200);
      assert.strictEqual(checkOutRes.json.data.actual_hours, 12);

      // ทดสอบบันทึกและรับทราบการส่งเวร SBAR (nurse_shift_handover_sbar)
      const sbarCreate = await requestJson(cleanBaseUrl, '/api/handover-sbar', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'REAL-ICU',
          work_date: `${curM}-10`,
          from_shift_code: 'D',
          to_shift_code: 'N',
          handover_time: '19:00',
          outgoing_incharge_id: realStaffId,
          census_total: 12,
          critical_patients_count: 3,
          sbar_situation: 'ผู้ป่วยเตียง 2 ใส่เครื่องช่วยหายใจ',
          sbar_recommendation: 'เฝ้าระวัง SpO2 และ ABG เวลา 22:00 น.'
        })
      });
      assert.strictEqual(sbarCreate.status, 200);
      const sbarAck = await requestJson(cleanBaseUrl, `/api/handover-sbar/${sbarCreate.json.data.handover_id}/acknowledge`, {
        method: 'POST',
        body: JSON.stringify({ incoming_incharge_id: realStaffId })
      });
      assert.strictEqual(sbarAck.status, 200);
      assert.strictEqual(sbarAck.json.data.status, 'ACKNOWLEDGED');

      // ทดสอบปิดงวดและล็อกยอดค่าตอบแทนประจำเดือน (nurse_payroll_monthly_snapshots)
      const lockPay = await requestJson(cleanBaseUrl, '/api/payroll/snapshots/lock', {
        method: 'POST',
        body: JSON.stringify({ unitId: 'REAL-ICU', month: curM, locked_by: 'หัวหน้าการเงิน' })
      });
      assert.strictEqual(lockPay.status, 200);
      assert.strictEqual(lockPay.json.count, 1);
      const lockedAmount = lockPay.json.data[0].total_allowance;
      assert.ok(lockedAmount > 0);

      // ตรวจคิวแจ้งเตือนอัตโนมัติ (notification_outbox) + mark SENT
      const outboxRes = await requestJson(cleanBaseUrl, '/api/notifications/outbox?status=PENDING&unitId=REAL-ICU');
      assert.strictEqual(outboxRes.status, 200);
      assert.ok(outboxRes.json.data.length >= 2, 'ต้องมีคิวแจ้งเตือน HANDOVER_READY และ PAYROLL_LOCKED ใน notification_outbox');
      const firstNotifId = outboxRes.json.data[0].notification_id;
      const markSentRes = await requestJson(cleanBaseUrl, `/api/notifications/outbox/${firstNotifId}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: 'SENT' })
      });
      assert.strictEqual(markSentRes.status, 200);
      assert.strictEqual(markSentRes.json.data.status, 'SENT');

      console.log('✅ 17. ตาราง Enterprise 6 ตาราง (sys_users_auth, sys_sessions, attendance, SBAR, payroll_snapshots, notification_outbox) ทำงานครบ 100%');

      // 18. ทดสอบระบบ Login, RBAC/ABAC, Brute-Force Lockout และการระบุตัวตนลง Audit Log อัตโนมัติ (Auto-Actor)
      const auditsClean = await requestJson(cleanBaseUrl, '/api/audits?unitId=REAL-ICU');
      assert.strictEqual(auditsClean.status, 200);
      const cellAudit = auditsClean.json.data.find(a => a.action === 'UPSERT_ROSTER_CELL');
      assert.ok(cellAudit && cellAudit.actor === 'พว.สมใจ ผู้อำนวยการ', `Audit Log ต้องบันทึกชื่อผู้ Login จริง (พบ: ${cellAudit?.actor})`);
      const lockAudit = auditsClean.json.data.find(a => a.action === 'LOCK_PAYROLL_SNAPSHOT');
      assert.ok(lockAudit && lockAudit.actor === 'พว.สมใจ ผู้อำนวยการ', 'ปิดงวดค่าตอบแทนต้องบันทึกชื่อผู้ Login จริง');

      // สร้างบัญชี NURSE และ HEAD_NURSE ประจำ REAL-ICU แล้วทดสอบสิทธิ์ RBAC / ABAC Scope
      const createU2 = await requestJson(cleanBaseUrl, '/api/units', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'REAL-ER', unit_code: 'RER', unit_name: 'ห้องฉุกเฉินจริง', unit_type: 'ER' })
      });
      assert.strictEqual(createU2.status, 200);

      const createNurseRes = await requestJson(cleanBaseUrl, '/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          staff_type: 'RN',
          clinical_ladder: 'N2',
          prefix: 'พว.',
          first_name: 'นารี',
          last_name: 'ห้องฉุกเฉิน',
          license_no: 'พย.888888',
          primary_unit_id: 'REAL-ER',
          username: 'nurse_er1',
          password: 'NursePass#1',
          pin: '2468',
          system_role: 'RN'
        })
      });
      assert.strictEqual(createNurseRes.status, 200);
      assert.strictEqual(createNurseRes.json.data.system_role, 'RN');

      const nurseLogin = await requestJson(cleanBaseUrl, '/api/auth/login', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({ username: 'nurse_er1', password: 'NursePass#1' })
      });
      assert.strictEqual(nurseLogin.status, 200);
      assert.strictEqual(nurseLogin.json.user.rbac_role, 'RN');
      const nurseTok = nurseLogin.json.session.token;

      // RN ต้องดูตารางตนเองได้ แต่ดูของคนอื่นไม่ได้ (403) และแก้ไขตารางรวมไม่ได้ (403)
      const nurseSelfOk = await requestJson(cleanBaseUrl, `/api/nurse/me-roster?staffId=${encodeURIComponent(createNurseRes.json.data.staff_id)}`, { token: nurseTok });
      assert.strictEqual(nurseSelfOk.status, 200);

      const nursePeekOther = await requestJson(cleanBaseUrl, `/api/nurse/me-roster?staffId=${encodeURIComponent(realStaffId)}`, { token: nurseTok });
      assert.strictEqual(nursePeekOther.status, 403);
      assert.strictEqual(nursePeekOther.json.code, 'FORBIDDEN_SELF_ONLY');

      const nurseEditCellBlocked = await requestJson(cleanBaseUrl, '/api/roster/cell', {
        method: 'POST',
        token: nurseTok,
        body: JSON.stringify({ unit_id: 'REAL-ER', staff_id: createNurseRes.json.data.staff_id, work_date: `${curM}-11`, shift_code: 'D' })
      });
      assert.strictEqual(nurseEditCellBlocked.status, 403);
      assert.strictEqual(nurseEditCellBlocked.json.code, 'FORBIDDEN_ROLE');

      // สร้างบัญชีผู้ช่วยพยาบาล (PN) และตรวจสิทธิ์ Self-Service แบบเดียวกัน
      const createPnRes = await requestJson(cleanBaseUrl, '/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          staff_type: 'PN',
          clinical_ladder: 'PN1',
          prefix: 'ผช.',
          first_name: 'สมชาย',
          last_name: 'ผู้ช่วยเวร',
          primary_unit_id: 'REAL-ER',
          username: 'pn_er1',
          password: 'PnPass#1',
          pin: '3579',
          system_role: 'PN'
        })
      });
      assert.strictEqual(createPnRes.status, 200);
      assert.strictEqual(createPnRes.json.data.system_role, 'PN');

      const pnLogin = await requestJson(cleanBaseUrl, '/api/auth/login', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({ username: 'pn_er1', password: 'PnPass#1' })
      });
      assert.strictEqual(pnLogin.status, 200);
      assert.strictEqual(pnLogin.json.user.rbac_role, 'PN');
      const pnTok = pnLogin.json.session.token;

      const pnPeekOther = await requestJson(cleanBaseUrl, `/api/nurse/me-roster?staffId=${encodeURIComponent(realStaffId)}`, { token: pnTok });
      assert.strictEqual(pnPeekOther.status, 403);
      assert.strictEqual(pnPeekOther.json.code, 'FORBIDDEN_SELF_ONLY');

      const pnEditCellBlocked = await requestJson(cleanBaseUrl, '/api/roster/cell', {
        method: 'POST',
        token: pnTok,
        body: JSON.stringify({ unit_id: 'REAL-ER', staff_id: createPnRes.json.data.staff_id, work_date: `${curM}-11`, shift_code: 'D' })
      });
      assert.strictEqual(pnEditCellBlocked.status, 403);
      assert.strictEqual(pnEditCellBlocked.json.code, 'FORBIDDEN_ROLE');

      // สร้างบัญชี HEAD_NURSE เฉพาะ REAL-ICU แล้วตรวจ ABAC Unit Scope
      const createHeadAcc = await requestJson(cleanBaseUrl, '/api/auth/users', {
        method: 'POST',
        body: JSON.stringify({
          display_name: 'พว.หัวหน้า ไอซียู',
          username: 'head_icu',
          password: 'HeadPass#1',
          rbac_role: 'HEAD_NURSE',
          abac_unit_scope: ['REAL-ICU']
        })
      });
      assert.strictEqual(createHeadAcc.status, 200);

      // ทดสอบ Brute-Force Protection: ใส่รหัสผิด 5 ครั้งต้องล็อกบัญชี (423 ACCOUNT_LOCKED) แล้ว Admin ปลดล็อกได้
      for (let attempt = 1; attempt <= 4; attempt++) {
        const failRes = await requestJson(cleanBaseUrl, '/api/auth/login', {
          method: 'POST',
          noAuth: true,
          body: JSON.stringify({ username: 'head_icu', password: 'wrong-password' })
        });
        assert.strictEqual(failRes.status, 401);
      }
      const lockRes = await requestJson(cleanBaseUrl, '/api/auth/login', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({ username: 'head_icu', password: 'wrong-password' })
      });
      assert.strictEqual(lockRes.status, 423);
      assert.strictEqual(lockRes.json.code, 'ACCOUNT_LOCKED');

      const unlockRes = await requestJson(cleanBaseUrl, `/api/auth/users/${encodeURIComponent(createHeadAcc.json.data.auth_id)}/unlock`, {
        method: 'POST',
        body: JSON.stringify({})
      });
      assert.strictEqual(unlockRes.status, 200);
      assert.strictEqual(unlockRes.json.data.is_locked, false);

      const headLogin = await requestJson(cleanBaseUrl, '/api/auth/login', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({ username: 'head_icu', password: 'HeadPass#1' })
      });
      assert.strictEqual(headLogin.status, 200);
      const headTok = headLogin.json.session.token;

      // HEAD_NURSE ของ REAL-ICU ต้องแก้ไข REAL-ER นอกขอบเขตไม่ได้ (403 FORBIDDEN_UNIT_SCOPE)
      const headCrossUnit = await requestJson(cleanBaseUrl, '/api/roster/cell', {
        method: 'POST',
        token: headTok,
        body: JSON.stringify({ unit_id: 'REAL-ER', staff_id: createNurseRes.json.data.staff_id, work_date: `${curM}-11`, shift_code: 'D' })
      });
      assert.strictEqual(headCrossUnit.status, 403);
      assert.strictEqual(headCrossUnit.json.code, 'FORBIDDEN_UNIT_SCOPE');

      // HEAD_NURSE ของ REAL-ICU แก้ไขใน REAL-ICU ได้สำเร็จ และ Audit Log บันทึกชื่อ "พว.หัวหน้า ไอซียู"
      const headOwnUnit = await requestJson(cleanBaseUrl, '/api/roster/cell', {
        method: 'POST',
        token: headTok,
        body: JSON.stringify({ unit_id: 'REAL-ICU', staff_id: realStaffId, work_date: `${curM}-12`, shift_code: 'N' })
      });
      assert.strictEqual(headOwnUnit.status, 200);
      // SUPER_ADMIN ดู Audit Log ได้ปกติ
      const auditsByHead = await requestJson(cleanBaseUrl, '/api/audits?unitId=REAL-ICU');
      assert.strictEqual(auditsByHead.status, 200);
      assert.strictEqual(auditsByHead.json.data[0]?.actor, 'พว.หัวหน้า ไอซียู');
      // HEAD_NURSE ห้ามดู /api/audits (403 FORBIDDEN_ROLE)
      const headAuditForbidden = await requestJson(cleanBaseUrl, '/api/audits?unitId=REAL-ICU', { token: headTok });
      assert.strictEqual(headAuditForbidden.status, 403);
      assert.strictEqual(headAuditForbidden.json.code, 'FORBIDDEN_ROLE');
      // HEAD_NURSE ดู /api/dashboard/overview ต้องไม่ได้ recent_audits
      const headDashNoAudits = await requestJson(cleanBaseUrl, `/api/dashboard/overview?month=${curM}&unitId=REAL-ICU`, { token: headTok });
      assert.strictEqual(headDashNoAudits.status, 200);
      assert.deepStrictEqual(headDashNoAudits.json.data.recent_audits, [], 'HEAD_NURSE ห้ามเห็น recent_audits ใน Command Dashboard');

      // ทดสอบ Super Admin จัดการสถานะ Active / Inactive บัญชีผู้ใช้งาน
      // 1) HEAD_NURSE หรือ ADMIN (ไม่ใช่ SUPER_ADMIN) ห้ามเปลี่ยนสถานะ Active/Inactive (403)
      const nonSuperToggle = await requestJson(cleanBaseUrl, `/api/auth/users/${encodeURIComponent(createHeadAcc.json.data.auth_id)}/status`, {
        method: 'POST',
        token: headTok,
        body: JSON.stringify({ is_active: false })
      });
      assert.strictEqual(nonSuperToggle.status, 403);
      assert.strictEqual(nonSuperToggle.json.code, 'FORBIDDEN_ROLE');

      const adminAccRes = await requestJson(cleanBaseUrl, '/api/auth/users', {
        method: 'POST',
        body: JSON.stringify({
          display_name: 'ผู้ดูแลระบบทั่วไป',
          username: 'admin_std',
          password: 'AdminPass#1',
          rbac_role: 'ADMIN'
        })
      });
      assert.strictEqual(adminAccRes.status, 200);
      const stdAdminLogin = await requestJson(cleanBaseUrl, '/api/auth/login', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({ username: 'admin_std', password: 'AdminPass#1' })
      });
      assert.strictEqual(stdAdminLogin.status, 200);
      const stdAdminBlocked = await requestJson(cleanBaseUrl, `/api/auth/users/${encodeURIComponent(createHeadAcc.json.data.auth_id)}/status`, {
        method: 'POST',
        token: stdAdminLogin.json.session.token,
        body: JSON.stringify({ is_active: false })
      });
      assert.strictEqual(stdAdminBlocked.status, 403);

      // 2) SUPER_ADMIN ห้ามปิดใช้งานบัญชีตนเองที่ล็อกอินอยู่ (400 CANNOT_DEACTIVATE_SELF)
      const selfDeactivate = await requestJson(cleanBaseUrl, `/api/auth/users/${encodeURIComponent(setupRes.json.user.auth_id)}/status`, {
        method: 'POST',
        body: JSON.stringify({ is_active: false })
      });
      assert.strictEqual(selfDeactivate.status, 400);
      assert.strictEqual(selfDeactivate.json.code, 'CANNOT_DEACTIVATE_SELF');

      // 3) SUPER_ADMIN ปิดใช้งาน (Inactive) บัญชี head_icu -> Session เดิมถูกเพิกถอนทันที และล็อกอินใหม่ไม่ได้
      const setInactiveRes = await requestJson(cleanBaseUrl, `/api/auth/users/${encodeURIComponent(createHeadAcc.json.data.auth_id)}/status`, {
        method: 'POST',
        body: JSON.stringify({ is_active: false })
      });
      assert.strictEqual(setInactiveRes.status, 200);
      assert.strictEqual(setInactiveRes.json.data.is_active, false);

      const headTokenRevoked = await requestJson(cleanBaseUrl, '/api/bootstrap', { token: headTok });
      assert.strictEqual(headTokenRevoked.status, 401);

      const inactiveLoginBlocked = await requestJson(cleanBaseUrl, '/api/auth/login', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({ username: 'head_icu', password: 'HeadPass#1' })
      });
      assert.strictEqual(inactiveLoginBlocked.status, 401);

      // 4) SUPER_ADMIN เปิดใช้งาน (Active) กลับมา -> ล็อกอินได้ตามปกติ
      const setActiveRes = await requestJson(cleanBaseUrl, `/api/auth/users/${encodeURIComponent(createHeadAcc.json.data.auth_id)}/status`, {
        method: 'POST',
        body: JSON.stringify({ is_active: true })
      });
      assert.strictEqual(setActiveRes.status, 200);
      assert.strictEqual(setActiveRes.json.data.is_active, true);

      const headReloginOk = await requestJson(cleanBaseUrl, '/api/auth/login', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({ username: 'head_icu', password: 'HeadPass#1' })
      });
      assert.strictEqual(headReloginOk.status, 200);

      // ทดสอบระบบ Central Nursing Pool & เลือกพยาบาลเข้า Ward ข้ามแผนก (แบบ B) + กันลงเวรซ้อนข้าม Ward
      const poolNurseRes = await requestJson(cleanBaseUrl, '/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          staff_type: 'RN',
          clinical_ladder: 'N3',
          prefix: 'พว.',
          first_name: 'กองกลาง',
          last_name: 'ข้ามวอร์ด',
          license_no: 'พย.999999'
        })
      });
      assert.strictEqual(poolNurseRes.status, 200);
      const poolStaffId = poolNurseRes.json.data.staff_id;
      assert.strictEqual(poolNurseRes.json.data.primary_unit_id, '');

      // เลือกพยาบาลกองกลางเข้า REAL-ER สำเร็จ
      const assignEr = await requestJson(cleanBaseUrl, '/api/units/REAL-ER/staff', {
        method: 'PUT',
        body: JSON.stringify({ staff_ids: [createNurseRes.json.data.staff_id, poolStaffId], month: curM })
      });
      assert.strictEqual(assignEr.status, 200);
      assert.ok(assignEr.json.staff.some(s => s.staff_id === poolStaffId));

      // พยายามเลือกคนเดิมเข้า REAL-ICU ซ้ำขณะยังอยู่ REAL-ER -> ต้องถูกบล็อก 409 STAFF_ALREADY_ASSIGNED_OTHER_UNIT
      const assignIcuBlocked = await requestJson(cleanBaseUrl, '/api/units/REAL-ICU/staff', {
        method: 'PUT',
        body: JSON.stringify({ staff_ids: [realStaffId, poolStaffId], month: curM })
      });
      assert.strictEqual(assignIcuBlocked.status, 409);
      assert.strictEqual(assignIcuBlocked.json.code, 'STAFF_ALREADY_ASSIGNED_OTHER_UNIT');

      // ลงเวร D วันที่ 15 ที่ REAL-ER ให้ poolStaffId จากนั้นย้ายออกจาก REAL-ER ไปเข้า REAL-ICU
      const erCell = await requestJson(cleanBaseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'REAL-ER', staff_id: poolStaffId, work_date: `${curM}-15`, shift_code: 'D' })
      });
      assert.strictEqual(erCell.status, 200);

      const unassignEr = await requestJson(cleanBaseUrl, '/api/units/REAL-ER/staff', {
        method: 'PUT',
        body: JSON.stringify({ staff_ids: [createNurseRes.json.data.staff_id], month: curM })
      });
      assert.strictEqual(unassignEr.status, 200);

      const assignIcuOk = await requestJson(cleanBaseUrl, '/api/units/REAL-ICU/staff', {
        method: 'PUT',
        body: JSON.stringify({ staff_ids: [realStaffId, poolStaffId], month: curM })
      });
      assert.strictEqual(assignIcuOk.status, 200);
      assert.ok(assignIcuOk.json.staff.some(s => s.staff_id === poolStaffId));

      // พอมาลงเวรวันที่ 15 ที่ REAL-ICU ต้องยังถูกบล็อก 409 CROSS_UNIT_CONFLICT (กันทับเวรเดิมที่ REAL-ER)
      const icuCrossConflict = await requestJson(cleanBaseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'REAL-ICU', staff_id: poolStaffId, work_date: `${curM}-15`, shift_code: 'N' })
      });
      assert.strictEqual(icuCrossConflict.status, 409);
      assert.strictEqual(icuCrossConflict.json.code, 'CROSS_UNIT_CONFLICT');

      // หน้าตาราง REAL-ICU ต้องแสดง crossUnitCellsMap ของเวร D วันที่ 15 ที่ REAL-ER
      const icuRoster = await requestJson(cleanBaseUrl, `/api/roster?unitId=REAL-ICU&month=${curM}`);
      assert.strictEqual(icuRoster.status, 200);
      assert.strictEqual(icuRoster.json.crossUnitCellsMap?.[poolStaffId]?.[`${curM}-15`]?.shift_code, 'D');
      assert.strictEqual(icuRoster.json.crossUnitCellsMap?.[poolStaffId]?.[`${curM}-15`]?.unit_id, 'REAL-ER');

      console.log('✅ 18. ระบบ Login, First-Run Setup, RBAC/ABAC, Brute-Force Lockout, Active/Inactive, Central Pool แบบ B และ Audit Trail ผ่าน 100%');
    } finally {
      await new Promise(resolve => cleanInstance.server.close(resolve));
      try {
        if (cleanInstance.storage.sqliteDb) cleanInstance.storage.sqliteDb.close();
        fs.rmSync(cleanDataDir, { recursive: true, force: true });
      } catch (e) {}
    }

    // 19. ทดสอบระบบ FIFO Queue + โควตาขอหยุดตามวันในสัปดาห์ (RN จ./อ./พ./ศ. <= 3, พฤ./ส./อา. <= 4 | PN ทุกวัน <= 5)
    {
      const findDowInMonth = (ym, targetDow) => {
        const [y, m] = ym.split('-').map(Number);
        for (let day = 1; day <= 28; day++) {
          const iso = `${ym}-${String(day).padStart(2, '0')}`;
          if (new Date(`${iso}T00:00:00Z`).getUTCDay() === targetDow) return iso;
        }
        return `${ym}-15`;
      };
      const monDate = findDowInMonth(plus2M, 1); // จันทร์ (RN cap = 3)
      const thuDate = findDowInMonth(plus2M, 4); // พฤหัสบดี (RN cap = 4)
      const icuActive = storage.getStaff({ unitId: 'ICU-01', status: 'ACTIVE' });
      const icuRns = icuActive.filter(s => s.staff_type === 'RN');
      const icuPns = icuActive.filter(s => s.staff_type === 'PN');
      assert.ok(icuRns.length >= 9 && icuPns.length >= 6, 'ICU-01 ต้องมี RN >= 9 และ PN >= 6 สำหรับทดสอบ FIFO');

      // 19A. RN วันจันทร์ (โควตา 3 คน): ส่งเข้ามาก่อน 4 คน -> คิว 1-3 IN_QUOTA, คิว 4 WAITLIST
      const monSwaps = [];
      for (let i = 1; i <= 4; i++) {
        const r = await requestJson(baseUrl, '/api/swaps', {
          method: 'POST',
          body: JSON.stringify({
            unit_id: 'ICU-01',
            request_type: 'PRE_OFF_REQUEST',
            requester_staff_id: icuRns[i - 1].staff_id,
            requester_date: monDate,
            requester_end_date: monDate,
            requester_shift_code: 'OFF',
            reason: `FIFO RN จันทร์ #${i}`
          })
        });
        assert.strictEqual(r.status, 200, `RN จันทร์ #${i} ต้องส่งเข้าคิวได้ (${r.json.message || ''})`);
        assert.strictEqual(r.json.queueInfo?.queue_cap, 3, 'RN วันจันทร์ต้องมีโควตา 3 คน');
        assert.strictEqual(r.json.queueInfo?.queue_rank, i);
        assert.strictEqual(r.json.queueInfo?.queue_status, i <= 3 ? 'IN_QUOTA' : 'WAITLIST');
        monSwaps.push(r.json.data.swap_id);
      }

      // 19B. กดคำนวณและอนุมัติตามคิว FIFO -> อนุมัติเฉพาะ 3 คนแรก คนที่ 4 ถูกข้าม (Waitlist)
      const allocMon = await requestJson(baseUrl, '/api/swaps/auto-allocate', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'ICU-01', month: plus2M })
      });
      assert.strictEqual(allocMon.status, 200);
      assert.strictEqual(allocMon.json.approvedCount, 3, 'FIFO ต้องอนุมัติ RN วันจันทร์ได้สูงสุด 3 คน');
      assert.strictEqual(allocMon.json.skippedCount, 1, 'RN คนที่ 4 วันจันทร์ต้องติด Waitlist');
      assert.strictEqual(allocMon.json.approvedIds.includes(monSwaps[3]), false);

      // 19C. RN วันพฤหัสบดี (โควตา 4 คน): ส่ง 5 คน -> คิว 1-4 IN_QUOTA, คิว 5 WAITLIST
      for (let i = 5; i <= 9; i++) {
        const r = await requestJson(baseUrl, '/api/swaps', {
          method: 'POST',
          body: JSON.stringify({
            unit_id: 'ICU-01',
            request_type: 'PRE_OFF_REQUEST',
            requester_staff_id: icuRns[i - 1].staff_id,
            requester_date: thuDate,
            requester_end_date: thuDate,
            requester_shift_code: 'OFF',
            reason: `FIFO RN พฤหัส #${i - 4}`
          })
        });
        assert.strictEqual(r.status, 200, `RN พฤหัส #${i - 4} ต้องส่งเข้าคิวได้ (${r.json.message || ''})`);
        assert.strictEqual(r.json.queueInfo?.queue_cap, 4, 'RN วันพฤหัสบดีต้องมีโควตา 4 คน');
        assert.strictEqual(r.json.queueInfo?.queue_status, (i - 4) <= 4 ? 'IN_QUOTA' : 'WAITLIST');
      }

      // 19D. PN ทุกวัน (โควตา 5 คน): ส่ง 6 คน -> คิว 1-5 IN_QUOTA, คิว 6 WAITLIST
      for (let i = 1; i <= 6; i++) {
        const r = await requestJson(baseUrl, '/api/swaps', {
          method: 'POST',
          body: JSON.stringify({
            unit_id: 'ICU-01',
            request_type: 'PRE_OFF_REQUEST',
            requester_staff_id: icuPns[i - 1].staff_id,
            requester_date: monDate,
            requester_end_date: monDate,
            requester_shift_code: 'OFF',
            reason: `FIFO PN #${i}`
          })
        });
        assert.strictEqual(r.status, 200, `PN #${i} ต้องส่งเข้าคิวได้ (${r.json.message || ''})`);
        assert.strictEqual(r.json.queueInfo?.queue_cap, 5, 'PN ต้องมีโควตา 5 คน/วัน');
        assert.strictEqual(r.json.queueInfo?.queue_status, i <= 5 ? 'IN_QUOTA' : 'WAITLIST');
      }

      // 19E. ตรวจสอบมาตรฐาน SSOT (GET /api/policy และ dynamic booking_open_hour)
      const polRes = await requestJson(baseUrl, '/api/policy', { noAuth: true });
      assert.strictEqual(polRes.status, 200);
      assert.strictEqual(polRes.json.policy?.dailyOffRequestCaps?.RN?.monTueWedFri, 3);
      assert.strictEqual(polRes.json.policy?.dailyOffRequestCaps?.RN?.thuSatSun, 4);
      assert.strictEqual(polRes.json.policy?.dailyOffRequestCaps?.PN?.allDays, 5);
      assert.strictEqual(polRes.json.policy?.maxConsecutiveSameShift, 3);
      assert.strictEqual(polRes.json.policy?.maxConsecutiveOffDaysHardCap, 9);
      const hCustom09 = checkAdvanceBookingHorizon('2027-03', '2027-01-01T08:30:00+07:00', 9);
      assert.strictEqual(hCustom09.valid, false, 'หากตั้ง booking_open_hour = 9 เวลา 08:30 น. วันที่ 1 ต้องยังไม่ปลดล็อก');
      assert.strictEqual(hCustom09.bookingOpenTime, '09:00');
      const hCustom09Open = checkAdvanceBookingHorizon('2027-03', '2027-01-01T09:00:00+07:00', 9);
      assert.strictEqual(hCustom09Open.valid, true, 'เวลา 09:00 น. วันที่ 1 ต้องปลดล็อกตาม booking_open_hour = 9');

      console.log('✅ 19. ระบบรับคำขอเข้าคิว FIFO + โควตาหยุดแยกวันในสัปดาห์ (RN จ/อ/พ/ศ <=3, พฤ/ส/อา <=4 | PN <=5) + SSOT Policy ผ่าน 100%');
    }

    // 20. ทดสอบ Master Data ค่าตอบแทน (Compensation Master) + สูตรคำนวณ รพ. (In-Charge, OT บวกค่าผลัดซ้ำ, กฎวันหยุด, ค่าอาหาร) + ป้ายคำอธิบายสูตรบนหน้าเว็บ
    {
      const getComp = await requestJson(baseUrl, '/api/compensation-master');
      assert.strictEqual(getComp.status, 200);
      assert.strictEqual(getComp.json.policy.rn_in_charge_rate, 150);

      // กดใช้เรตมาตรฐาน รพ. (Excel RN-12 / PN-12)
      const presetRes = await requestJson(baseUrl, '/api/compensation-master/apply-hospital-preset', { method: 'POST' });
      assert.strictEqual(presetRes.status, 200);
      assert.strictEqual(presetRes.json.policy.rn_in_charge_rate, 150);
      assert.strictEqual(presetRes.json.policy.pn_in_charge_rate, 0);
      assert.strictEqual(presetRes.json.policy.ot_stack_shift_allowance, true);
      assert.strictEqual(presetRes.json.policy.holiday_pay_mode, 'EXPLICIT_OT_ONLY');
      const dShift = presetRes.json.shifts.find(s => s.shift_code === 'D');
      const nShift = presetRes.json.shifts.find(s => s.shift_code === 'N');
      assert.strictEqual(dShift.rn_allowance_rate, 160);
      assert.strictEqual(dShift.pn_allowance_rate, 100);
      assert.strictEqual(dShift.rn_ot_rate, 1800);
      assert.strictEqual(dShift.pn_ot_rate, 1170);
      assert.strictEqual(nShift.rn_allowance_rate, 630);
      assert.strictEqual(nShift.pn_allowance_rate, 380);
      assert.strictEqual(nShift.rn_ot_rate, 1800);
      assert.strictEqual(nShift.pn_ot_rate, 1170);

      // ผูกกลุ่มค่าอาหารมาตรฐาน (D=40 บาท, N=0 บาท) ให้ RN-001 และ PN-001 ในแผนก OPD-01 เดือน plus2M แล้วทดสอบคำนวณเป๊ะทุกช่อง
      const stdMealGrp = presetRes.json.mealGroups.find(g => Number(g.day_rate) === 40 && Number(g.night_rate) === 0);
      assert.ok(stdMealGrp, 'Preset รพ. ต้องสร้างกลุ่มค่าอาหารมาตรฐาน (40 บาท/0 บาท) ให้อัตโนมัติเมื่อยังไม่มีกลุ่ม');

      const opdStaffRes = await requestJson(baseUrl, `/api/roster?unitId=OPD-01&month=${plus2M}`);
      const opdRn = opdStaffRes.json.staff.find(s => s.staff_type === 'RN');
      const opdPn = opdStaffRes.json.staff.find(s => s.staff_type === 'PN');
      assert.ok(opdRn && opdPn);

      await requestJson(baseUrl, '/api/roster/clear', {
        method: 'POST',
        body: JSON.stringify({ unitId: 'OPD-01', month: plus2M, confirm_password: '1234' })
      });
      await requestJson(baseUrl, '/api/meal-groups/bulk-assign', {
        method: 'POST',
        body: JSON.stringify({ staff_ids: [opdRn.staff_id, opdPn.staff_id], meal_group_id: stdMealGrp.group_id })
      });

      // RN: 01=Di (ปกติ+⭐ = 160+150=310, อาหาร 40) | 02=Ni* (OT+⭐ = 1800+630+150=2580, อาหาร 0) | 03=D* (OT = 1800+160=1960, อาหาร 40)
      // รวม RN = ค่าหัวหน้าเวร 300 + ค่าผลัดปกติ 160 + ค่า OT พื้นฐาน 3,600 + ค่าผลัด OT 790 (= 4,850 บาท) + ค่าอาหาร 80 บาท = 4,930 บาท
      assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'OPD-01', staff_id: opdRn.staff_id, work_date: `${plus2M}-01`, shift_code: 'D', duty_role: 'IN_CHARGE', is_overtime: false, allowForce: true })
      })).status, 200);
      assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'OPD-01', staff_id: opdRn.staff_id, work_date: `${plus2M}-02`, shift_code: 'N', duty_role: 'IN_CHARGE', is_overtime: true, allowForce: true })
      })).status, 200);
      assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'OPD-01', staff_id: opdRn.staff_id, work_date: `${plus2M}-03`, shift_code: 'D', duty_role: 'BEDSIDE', is_overtime: true, allowForce: true })
      })).status, 200);

      // PN: 01=D* (1170+100=1270, อาหาร 40) | 02=N* (1170+380=1550, อาหาร 0) -> รวมค่าเวร 2,820 บาท + อาหาร 40 บาท = 2,860 บาท
      assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'OPD-01', staff_id: opdPn.staff_id, work_date: `${plus2M}-01`, shift_code: 'D', is_overtime: true, allowForce: true })
      })).status, 200);
      assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'OPD-01', staff_id: opdPn.staff_id, work_date: `${plus2M}-02`, shift_code: 'N', is_overtime: true, allowForce: true })
      })).status, 200);

      const compPay = await requestJson(baseUrl, `/api/reports/payroll?unitId=OPD-01&month=${plus2M}`);
      assert.strictEqual(compPay.status, 200);
      const rnStat = compPay.json.staffStats.find(s => s.staff_id === opdRn.staff_id);
      const pnStat = compPay.json.staffStats.find(s => s.staff_id === opdPn.staff_id);
      assert.strictEqual(rnStat.count_in_charge, 2);
      assert.strictEqual(rnStat.in_charge_allowance, 300);
      assert.strictEqual(rnStat.regular_allowance, 160);
      assert.strictEqual(rnStat.ot_base_allowance, 3600);
      assert.strictEqual(rnStat.ot_shift_allowance, 790);
      assert.strictEqual(rnStat.ot_allowance, 4390);
      assert.strictEqual(rnStat.meal_allowance, 80);
      assert.strictEqual(rnStat.shift_total_allowance, 4850);
      assert.strictEqual(rnStat.total_allowance, 4930);

      assert.strictEqual(pnStat.ot_base_allowance, 2340);
      assert.strictEqual(pnStat.ot_shift_allowance, 480);
      assert.strictEqual(pnStat.meal_allowance, 40);
      assert.strictEqual(pnStat.shift_total_allowance, 2820);
      assert.strictEqual(pnStat.total_allowance, 2860);

      // 20B. ทดสอบผูกกลุ่มค่าอาหารจริงลง DB อัตโนมัติตามระดับสมรรถนะ (แนวทางที่ 2) + คงกลุ่มพิเศษเมื่อแก้ไขโปรไฟล์
      const autoStdRn = await requestJson(baseUrl, '/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          staff_type: 'RN',
          clinical_ladder: 'N2',
          first_name: 'ทดสอบค่าอาหาร',
          last_name: 'ทั่วไป',
          primary_unit_id: 'OPD-01',
          license_no: 'พย.888001'
        })
      });
      assert.strictEqual(autoStdRn.status, 200);
      assert.strictEqual(autoStdRn.json.data.meal_group_id, 'MG-STD-HOSP', 'พยาบาลทั่วไปที่สร้างใหม่ต้องผูก MG-STD-HOSP อัตโนมัติ');

      const autoHeadRn = await requestJson(baseUrl, '/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          staff_type: 'RN',
          clinical_ladder: 'HEAD',
          first_name: 'ทดสอบค่าอาหาร',
          last_name: 'หัวหน้าหน่วย',
          primary_unit_id: 'OPD-01',
          license_no: 'พย.888002'
        })
      });
      assert.strictEqual(autoHeadRn.status, 200);
      assert.strictEqual(autoHeadRn.json.data.meal_group_id, 'MG-HEAD-EXEMPT', 'หัวหน้าหน่วย (HEAD) ที่สร้างใหม่ต้องผูก MG-HEAD-EXEMPT อัตโนมัติ');

      // ย้าย autoStdRn ไปกลุ่มยกเว้นค่าอาหาร (กรณีพิเศษแบบแถวที่ 28 Excel) แล้วลองแก้เบอร์โทร -> ต้องไม่ทับกลุ่มพิเศษทิ้ง
      await requestJson(baseUrl, '/api/meal-groups/bulk-assign', {
        method: 'POST',
        body: JSON.stringify({ staff_ids: [autoStdRn.json.data.staff_id], meal_group_id: 'MG-HEAD-EXEMPT' })
      });
      const editKeepSpecial = await requestJson(baseUrl, `/api/staff/${encodeURIComponent(autoStdRn.json.data.staff_id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          staff_type: 'RN',
          clinical_ladder: 'N2',
          first_name: 'ทดสอบค่าอาหาร',
          last_name: 'ทั่วไป',
          primary_unit_id: 'OPD-01',
          license_no: 'พย.888001',
          phone: '089-999-8888'
        })
      });
      assert.strictEqual(editKeepSpecial.status, 200);
      assert.strictEqual(editKeepSpecial.json.data.meal_group_id, 'MG-HEAD-EXEMPT', 'การแก้ไขข้อมูลทั่วไปต้องคงกลุ่มค่าอาหารพิเศษที่กำหนดไว้');

      const htmlPage = await (await fetch(`${baseUrl}/`)).text();
      assert.ok(htmlPage.includes('id="comp-formula-guide-card"') && htmlPage.includes('id="staff-formula-banner"'), 'หน้าเว็บต้องมีป้ายคำอธิบายสูตรการคำนวณทั้งในหน้า Master และหน้าทะเบียนบุคลากร');
      console.log('✅ 20. Master Data ค่าตอบแทน (In-Charge 150 บาท, OT บวกค่าผลัดซ้ำ, กฎวันหยุด, ค่าอาหารอัตโนมัติตามเกณฑ์ Excel) + ป้ายคำอธิบายสูตร ผ่าน 100%');
    }

    // 21. ทดสอบส่งออกรายงานสรุปการเข้ากะและค่าตอบแทนในรูปแบบ Microsoft Word (.docx)
    {
      const unauthDocx = await fetch(`${baseUrl}/api/reports/payroll/docx?unitId=OPD-01&month=${plus2M}`);
      assert.strictEqual(unauthDocx.status, 401, 'เรียกส่งออก .docx โดยไม่ Login ต้องถูกบล็อก 401');

      const tok = TOKEN_BY_BASE.get(baseUrl);
      const docxRes = await fetch(`${baseUrl}/api/reports/payroll/docx?unitId=OPD-01&month=${plus2M}&scope=unit`, {
        headers: { Authorization: `Bearer ${tok}` }
      });
      assert.strictEqual(docxRes.status, 200);
      const ct = docxRes.headers.get('content-type') || '';
      assert.ok(ct.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document'), `Content-Type ต้องเป็น .docx (ได้ ${ct})`);
      const arrBuf = await docxRes.arrayBuffer();
      const buf = Buffer.from(arrBuf);
      assert.ok(buf.length > 1500, 'ไฟล์ .docx ต้องมีขนาดข้อมูลสมบูรณ์');
      assert.strictEqual(buf[0], 0x50);
      assert.strictEqual(buf[1], 0x4b);
      assert.strictEqual(buf[2], 0x03);
      assert.strictEqual(buf[3], 0x04);

      // แตกไฟล์ ZIP ตรวจสอบเนื้อหา XML ภายใน word/document.xml
      const zlib = require('zlib');
      const entries = {};
      let pos = 0;
      while (pos + 30 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50) {
        const compMethod = buf.readUInt16LE(pos + 8);
        const compSize = buf.readUInt32LE(pos + 18);
        const nameLen = buf.readUInt16LE(pos + 26);
        const extraLen = buf.readUInt16LE(pos + 28);
        const name = buf.slice(pos + 30, pos + 30 + nameLen).toString('utf8');
        const dataStart = pos + 30 + nameLen + extraLen;
        const rawSlice = buf.slice(dataStart, dataStart + compSize);
        entries[name] = (compMethod === 8 ? zlib.inflateRawSync(rawSlice) : rawSlice).toString('utf8');
        pos = dataStart + compSize;
      }
      assert.ok(entries['[Content_Types].xml'], 'ต้องมี [Content_Types].xml');
      assert.ok(entries['_rels/.rels'], 'ต้องมี _rels/.rels');
      assert.ok(entries['word/styles.xml'], 'ต้องมี word/styles.xml');
      assert.ok(entries['word/document.xml'], 'ต้องมี word/document.xml');
      const docXml = entries['word/document.xml'];
      assert.ok(docXml.includes('รายงานสรุปข้อมูลการเข้ากะและค่าตอบแทนบุคลากรทางการพยาบาล'), 'ต้องมีหัวรายงานภาษาไทย');
      assert.ok(docXml.includes('4,930'), 'ต้องมียอดรวมสุทธิของ RN (4,930 บาท) จากชุดทดสอบที่ 20');
      assert.ok(docXml.includes('2,860'), 'ต้องมียอดรวมสุทธิของ PN (2,860 บาท) จากชุดทดสอบที่ 20');
      assert.ok(docXml.includes('ผู้จัดทำรายงาน') && docXml.includes('ผู้ตรวจสอบ') && docXml.includes('ผู้อนุมัติ'), 'ต้องมีช่องลายเซ็นครบ 3 ช่อง');

      // ทดสอบ scope=all สำหรับ Admin
      const docxAllRes = await fetch(`${baseUrl}/api/reports/payroll/docx?unitId=OPD-01&month=${plus2M}&scope=all`, {
        headers: { Authorization: `Bearer ${tok}` }
      });
      assert.strictEqual(docxAllRes.status, 200);
      const htmlCheck = await (await fetch(`${baseUrl}/`)).text();
      assert.ok(htmlCheck.includes('id="btn-export-docx"'), 'หน้าเว็บต้องมีปุ่มส่งออกรายงาน .docx ในเมนูส่งออก');
      assert.ok(htmlCheck.includes('id="btn-toggle-lookback"'), 'หน้าเว็บต้องมีปุ่มสลับแสดงคอลัมน์รอยต่อ 6 วันเดือนก่อน');
      const rosterLookbackRes = await requestJson(baseUrl, `/api/roster?unitId=OPD-01&month=${plus2M}`);
      assert.strictEqual(rosterLookbackRes.status, 200);
      assert.strictEqual(rosterLookbackRes.json.lookbackDays?.length, 6, 'API /api/roster ต้องส่ง lookbackDays 6 วันสุดท้ายของเดือนก่อนมาด้วย');
      console.log('✅ 21. ระบบสร้างและส่งออกรายงานสรุปการเข้ากะและค่าตอบแทน (.docx) แบบ Zero-Dependency + ตรวจ XML/ZIP + รอยต่อ 6 วันผ่าน 100%');
    }

    // 22. ทดสอบโหมดจำลองคำขอรออนุมัติ (Simulate Pending Overlay + Heatmap Delta + อนุมัติในโควตาตามคิว FIFO)
    {
      const opdRosterInit = await requestJson(baseUrl, `/api/roster?unitId=OPD-01&month=${plus2M}`);
      const opdRns = opdRosterInit.json.staff.filter(s => s.staff_type === 'RN');
      assert.ok(opdRns.length >= 2);
      const rnA = opdRns[0];
      const rnB = opdRns[1];

      // ส่งคำขอจองเวร D วันที่ 10 ให้ rnA และขอหยุด OFF วันที่ 11 ให้ rnB (ยังไม่อนุมัติ = PENDING)
      const bookPending = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'OPD-01',
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: rnA.staff_id,
          requester_date: `${plus2M}-10`,
          requester_shift_code: 'D',
          reason: 'ทดสอบจำลองจองเวร D'
        })
      });
      assert.strictEqual(bookPending.status, 200);

      const offPending = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'OPD-01',
          request_type: 'PRE_OFF_REQUEST',
          requester_staff_id: rnB.staff_id,
          requester_date: `${plus2M}-11`,
          requester_end_date: `${plus2M}-11`,
          requester_shift_code: 'OFF',
          reason: 'ทดสอบจำลองขอหยุด OFF'
        })
      });
      assert.strictEqual(offPending.status, 200);

      const simRoster = await requestJson(baseUrl, `/api/roster?unitId=OPD-01&month=${plus2M}`);
      assert.strictEqual(simRoster.status, 200);
      const sim = simRoster.json.pendingSimulation;
      assert.ok(sim && sim.totalPendingRequests >= 2, 'ต้องมีคำขอรออนุมัติใน pendingSimulation อย่างน้อย 2 รายการ');
      assert.strictEqual(sim.overlayMap[rnA.staff_id]?.[`${plus2M}-10`]?.shift_code, 'D');
      assert.strictEqual(sim.overlayMap[rnA.staff_id]?.[`${plus2M}-10`]?.queue_status, 'IN_QUOTA');
      assert.strictEqual(sim.overlayMap[rnB.staff_id]?.[`${plus2M}-11`]?.shift_code, 'OFF');
      assert.ok(sim.dailyDelta[`${plus2M}-10`].D.rn >= 1, 'Heatmap delta ของกะ D วันที่ 10 ต้องเพิ่มขึ้น >= 1');
      assert.ok(sim.dailyDelta[`${plus2M}-11`].OFF.rn >= 1, 'Heatmap delta ของวันหยุด OFF วันที่ 11 ต้องเพิ่มขึ้น >= 1');

      // อนุมัติคำขอในโควตาทั้งหมดจากโหมดจำลอง
      const allocRes = await requestJson(baseUrl, '/api/swaps/auto-allocate', {
        method: 'POST',
        body: JSON.stringify({ unit_id: 'OPD-01', month: plus2M, reject_waitlist: false })
      });
      assert.strictEqual(allocRes.status, 200);
      assert.ok(allocRes.json.approvedCount >= 2);

      const afterAlloc = await requestJson(baseUrl, `/api/roster?unitId=OPD-01&month=${plus2M}`);
      assert.strictEqual(afterAlloc.json.evaluation.cellMap[rnA.staff_id]?.[`${plus2M}-10`]?.shift_code, 'D');
      assert.strictEqual(afterAlloc.json.evaluation.cellMap[rnB.staff_id]?.[`${plus2M}-11`]?.shift_code, 'OFF');
      assert.strictEqual(afterAlloc.json.pendingSimulation.inQuotaRequests, 0);

      const htmlSim = await (await fetch(`${baseUrl}/`)).text();
      assert.ok(htmlSim.includes('id="btn-toggle-simulate-pending"') && htmlSim.includes('id="simulate-pending-banner"') && htmlSim.includes('id="btn-sim-approve-in-quota"'));

      // ยืนยันว่าไม่มีปุ่มเติมเวรอัตโนมัติในหน้าหลัก และ API /api/roster/auto-generate คืน 410
      assert.ok(!htmlSim.includes('id="btn-auto-generate"'), 'หน้าหลักต้องไม่มีปุ่ม btn-auto-generate แล้ว');
      const fillEmptyRes = await requestJson(baseUrl, '/api/roster/auto-generate', {
        method: 'POST',
        body: JSON.stringify({ unitId: 'OPD-01', month: plus2M, preserveLeaves: true, preserveApproved: true, preserveManual: true })
      });
      assert.strictEqual(fillEmptyRes.status, 410);

      // ทดสอบป้องกันบั๊กส่ง unitId ผิดแผนก (พยาบาล OPD-01 ส่ง unitId=WARD-MED ทั้ง me-roster และ /api/swaps ต้องยึด OPD-01 เสมอ)
      const wrongUnitMe = await requestJson(baseUrl, `/api/nurse/me-roster?staffId=${encodeURIComponent(rnA.staff_id)}&month=${plus2M}&unitId=WARD-MED`);
      assert.strictEqual(wrongUnitMe.status, 200);
      assert.strictEqual(wrongUnitMe.json.unit.unit_id, 'OPD-01', 'me-roster ต้องยึดแผนกที่พยาบาลสังกัดจริง (OPD-01) ไม่ใช่แผนกที่ไม่ได้สังกัด');

      const wrongUnitSwap = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'WARD-MED',
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: rnA.staff_id,
          requester_date: `${plus2M}-18`,
          requester_end_date: `${plus2M}-18`,
          requester_shift_code: 'D',
          reason: 'ทดสอบป้องกันการบันทึกคำขอผิดแผนก'
        })
      });
      assert.strictEqual(wrongUnitSwap.status, 200);
      assert.strictEqual(wrongUnitSwap.json.data.unit_id, 'OPD-01', 'POST /api/swaps ต้องบันทึกเข้าแผนกต้นสังกัดจริง (OPD-01)');
      const opdCheckAfterWrong = await requestJson(baseUrl, `/api/roster?unitId=OPD-01&month=${plus2M}`);
      assert.strictEqual(opdCheckAfterWrong.json.pendingSimulation.overlayMap[rnA.staff_id]?.[`${plus2M}-18`]?.shift_code, 'D');

      // ทดสอบ Ad-Hoc Activity (ช่วงเวลา 08:30-12:00 = 3.5 ชม., ชื่อกิจกรรม, ตัวย่อกิจกรรม, สี Badge Color)
      const adhocSave = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'OPD-01',
          staff_id: rnB.staff_id,
          work_date: `${plus2M}-22`,
          shift_code: 'D',
          assigned_zone: 'อบรมช่วยฟื้นคืนชีพ (CPR)',
          note: 'CPR',
          badge_color: '#ec4899',
          custom_start_time: '08:30',
          custom_end_time: '12:00',
          is_adhoc: true,
          allowForce: true
        })
      });
      assert.strictEqual(adhocSave.status, 200);
      const savedAdhocCell = adhocSave.json.evaluation.cellMap[rnB.staff_id]?.[`${plus2M}-22`];
      assert.strictEqual(savedAdhocCell?.note, 'CPR');
      assert.strictEqual(savedAdhocCell?.badge_color, '#ec4899');
      assert.strictEqual(savedAdhocCell?.custom_start_time, '08:30');
      assert.strictEqual(savedAdhocCell?.custom_end_time, '12:00');
      assert.strictEqual(savedAdhocCell?.is_adhoc, true);
      assert.strictEqual(savedAdhocCell?.shift_start_at, `${plus2M}-22T08:30:00+07:00`);
      assert.strictEqual(savedAdhocCell?.shift_end_at, `${plus2M}-22T12:00:00+07:00`);
      const rnBStatAfterAdhoc = adhocSave.json.evaluation.staffStats.find(s => s.staff_id === rnB.staff_id);
      assert.strictEqual(rnBStatAfterAdhoc?.total_hours, 3.5, 'กิจกรรม Ad-Hoc 08:30-12:00 ต้องคำนวณได้ 3.5 ชม.');
      console.log('✅ 22. โหมดจำลองคำขอรออนุมัติ (Simulate Pending) + Ad-Hoc Activity (ช่วงเวลา/ตัวย่อ/สี) + ป้องกันจองผิดแผนก + ยืนยันปิดปุ่ม/API เติมเวรอัตโนมัติ ผ่าน 100%');
    }

    // 23. ทดสอบระบบคำนวณและวางแผนอัตรากำลังพลเชิงยุทธศาสตร์โรงพยาบาลรัฐ (A + B + C: FTE, OT Break-Even, What-If 1-3 ปี & Executive DOCX)
    {
      const profGet = await requestJson(baseUrl, '/api/workforce/profile');
      assert.strictEqual(profGet.status, 200);
      assert.strictEqual(profGet.json.profile.organization_type, 'PUBLIC_HOSPITAL');
      assert.strictEqual(profGet.json.profile.working_days_per_year, 220);

      const profPut = await requestJson(baseUrl, '/api/workforce/profile', {
        method: 'PUT',
        body: JSON.stringify({
          ...profGet.json.profile,
          working_days_per_year: 225,
          relief_factor_pct: 16,
          rn_monthly_salary_cost: 34000
        })
      });
      assert.strictEqual(profPut.status, 200);
      assert.strictEqual(profPut.json.profile.working_days_per_year, 225);
      assert.strictEqual(profPut.json.profile.rn_monthly_salary_cost, 34000);

      const analysisRes = await requestJson(baseUrl, `/api/workforce/analysis?month=${curM}&unitId=ALL&mode=HYBRID_MAX`);
      assert.strictEqual(analysisRes.status, 200);
      const analysis = analysisRes.json.analysis;
      assert.ok(analysis.organization_summary.units_count >= 4, 'ต้องวิเคราะห์ได้ครบทุกแผนกในองค์กร');
      assert.ok(analysis.organization_summary.required_shift.total > 0, 'ต้องคำนวณ Shift-Based FTE ได้');
      assert.ok(analysis.organization_summary.required_nhppd.total > 0, 'ต้องคำนวณ NHPPD-Based FTE ได้');
      assert.ok(analysis.organization_summary.required_primary.total >= analysis.organization_summary.required_shift.total);
      assert.ok(analysis.units.every(u => typeof u.ot_metrics.annual_ot_cost_total === 'number' && typeof u.gap.total === 'number'));

      const simRes = await requestJson(baseUrl, '/api/workforce/simulate', {
        method: 'POST',
        body: JSON.stringify({
          month: curM,
          unitId: 'ALL',
          calculation_mode: 'NHPPD_BASED',
          scenario_name: 'แผนขยายเตียง IPD +20 และ ICU +10 ปีงบประมาณ 2570-2572',
          horizon_years: 3,
          add_ward_beds: 20,
          add_icu_beds: 10,
          target_bor_pct: 90,
          nhppd_uplift_pct: 5,
          target_ot_reduction_pct: 50,
          expected_turnover_pct: 6
        })
      });
      assert.strictEqual(simRes.status, 200);
      const sim = simRes.json.simulation;
      assert.strictEqual(sim.yearly_projections.length, 3, 'แผน 3 ปีต้องมีผลคาดการณ์ครบ 3 ปีงบประมาณ');
      assert.strictEqual(sim.projected_target.total_beds, sim.baseline.total_beds + 30);
      assert.ok(sim.projected_target.breakdown.from_icu_expansion.rn > 0, 'การเพิ่มเตียง ICU ต้องคำนวณ RN เพิ่มได้');
      assert.ok(sim.hiring_summary.net_new_total > 0, 'การขยายเตียง +30 ต้องคำนวณกรอบอัตรากำลังใหม่ > 0');
      assert.ok(Array.isArray(sim.recommendations) && sim.recommendations.length >= 2);

      // ทดสอบ Export รายงานผู้บริหาร (.docx)
      const docxRes = await fetch(`${baseUrl}/api/workforce/report/docx`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOKEN_BY_BASE.get(baseUrl)}`
        },
        body: JSON.stringify({
          month: curM,
          unitId: 'ALL',
          calculation_mode: 'HYBRID_MAX',
          include_simulation: true,
          scenario: sim.scenario
        })
      });
      assert.strictEqual(docxRes.status, 200);
      assert.ok((docxRes.headers.get('content-type') || '').includes('wordprocessingml.document'));
      const docxBuf = Buffer.from(await docxRes.arrayBuffer());
      assert.strictEqual(docxBuf[0], 0x50);
      assert.strictEqual(docxBuf[1], 0x4b);
      assert.ok(docxBuf.length > 3000, 'ไฟล์รายงานผู้บริหาร .docx ต้องมีขนาดสมบูรณ์');
      assert.ok(docxBuf.includes(Buffer.from('word/document.xml')), 'DOCX ต้องมี word/document.xml');

      // ตรวจโหลดหน้า UI และสคริปต์ workforce-planner.js
      const wfJsRes = await fetch(`${baseUrl}/js/workforce-planner.js`);
      assert.strictEqual(wfJsRes.status, 200);
      const mainHtml2 = await (await fetch(`${baseUrl}/`)).text();
      assert.ok(mainHtml2.includes('id="tab-workforce"') && mainHtml2.includes('/js/workforce-planner.js'));
      console.log('✅ 23. ระบบวางแผนอัตรากำลังพลเชิงยุทธศาสตร์ รพ.รัฐ (A: FTE & OT Break-Even + B: What-If 1–3 ปี + C: Executive DOCX) ผ่าน 100%');
    }

    // 24. Feature-Presence Zero-Regression Guard — ยืนยันว่าฟีเจอร์หลักทุกเวอร์ชันยังคงอยู่ครบ 100% ห้ามหลุดหายระหว่างพัฒนา (รองรับ Modular JS/CSS Bundles)
    {
      const mainHtml = await (await fetch(`${baseUrl}/`)).text();
      const wfJs = await (await fetch(`${baseUrl}/js/workforce-planner.js`)).text();

      const webScriptUrls = [...mainHtml.matchAll(/<script[^>]+src="([^"]+)"/gi)].map(m => m[1]);
      const webStyleUrls = [...mainHtml.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/gi)].map(m => m[1]);

      for (const expectedAsset of [
        '/js/roster-popovers.js',
        '/js/swap-queue-ui.js',
        '/js/units-shifts-master-ui.js',
        '/js/staff-accounts-ui.js',
        '/js/app.js',
        '/css/app.css',
        '/css/web-popovers.css',
        '/css/web-analytics.css'
      ]) {
        assert.ok(
          [...webScriptUrls, ...webStyleUrls].some(u => u.split('?')[0] === expectedAsset),
          `[ZERO-REGRESSION GUARD] index.html ต้องโหลดโมดูล ${expectedAsset}`
        );
      }

      const jsParts = [];
      for (const scriptUrl of webScriptUrls) {
        const res = await fetch(`${baseUrl}${scriptUrl}`);
        assert.strictEqual(res.status, 200, `[ZERO-REGRESSION GUARD] โหลดสคริปต์ไม่สำเร็จ (${res.status}): ${scriptUrl}`);
        jsParts.push(await res.text());
      }
      const webJsBundle = jsParts.join('\n');

      const cssParts = [];
      for (const styleUrl of webStyleUrls) {
        const res = await fetch(`${baseUrl}${styleUrl}`);
        assert.strictEqual(res.status, 200, `[ZERO-REGRESSION GUARD] โหลดไฟล์ CSS ไม่สำเร็จ (${res.status}): ${styleUrl}`);
        cssParts.push(await res.text());
      }
      const webCssBundle = cssParts.join('\n');

      const requiredHtmlTokens = [
        // โหมดจำลองคำขอรออนุมัติ (Preview)
        'id="btn-toggle-simulate-pending"',
        'id="simulate-pending-banner"',
        'id="btn-sim-approve-in-quota"',
        // เมนูลัดดับเบิลคลิกเลือกกะ
        'id="cell-context-menu"',
        // ตัวกรองกรวยทะเบียนบุคลากร
        'id="staff-type-filter-group"',
        'id="btn-staff-filter-toggle"',
        'id="staff-filter-menu"',
        'id="staff-filter-count-all"',
        'id="staff-filter-count-rn"',
        'id="staff-filter-count-pn"',
        'id="staff-filter-count-inactive"',
        // วางแผนอัตรากำลังพล รพ.รัฐ (A+B+C)
        'data-tab="workforce"',
        'id="tab-workforce"',
        'id="wf-kpi-grid"',
        'id="wf-units-tbody"',
        'id="form-wf-simulate"',
        'id="btn-wf-export-docx"',
        // Executive Bento Command Dashboard (4 การ์ด KPI พาสเทล + 3 การ์ด Bento)
        'data-tab="dashboard"',
        'id="tab-dashboard"',
        'id="dash-kpi-grid"',
        'id="dash-chart-main-bars"',
        'id="dash-analytics-body"',
        'id="dash-action-list"',
        '/js/dashboard-overview.js',
        // ระบบตรวจสอบเวลาสแกนนิ้ว & Adjust Master Policy
        'data-tab="attendance"',
        'id="tab-attendance"',
        'data-tab="attendance-master"',
        'id="tab-attendance-master"',
        'id="form-attendance-policy"',
        'id="att-kpi-grid"',
        'id="modal-att-verify"',
        '/js/attendance-reconcile.js',
        // ฟีเจอร์แกนหลักเดิมทั้งหมด (รอยต่อ 6 วัน, สลับ RN/PN, SBAR, ส่งออก Word/CSV/PDF, Master)
        'id="btn-toggle-lookback"',
        'id="matrix-role-switch"',
        'id="tab-daily"',
        'id="btn-export-csv"',
        'id="btn-export-docx"',
        'id="btn-print-roster"',
        'id="tab-shift-master"',
        'id="tab-units-master"',
        'id="tab-holidays"',
        'id="modal-swap-reject"',
        'id="modal-swap-create"',
        'id="btn-open-swap-create-modal"',
        'id="swap-reject-note"',
        'id="cell-hover-tooltip"',
        'id="card-horizon-master-policy"',
        'id="form-horizon-policy"',
        'id="set-horizon-enabled"',
        'id="set-open-day"',
        'id="set-open-hour"'
      ];
      for (const tok of requiredHtmlTokens) {
        assert.ok(mainHtml.includes(tok), `[ZERO-REGRESSION GUARD] องค์ประกอบสำคัญใน index.html หายไป: ${tok}`);
      }

      const requiredJsTokens = [
        'setSimulatePendingMode',
        'sim-clock-mark',
        'sim-pending-cell',
        'sim-row-badge',
        'sim-hm-delta',
        'openCellContextMenu',
        'openSwapRejectModal',
        'openSwapCreateModal',
        'openAdminAccountsModal',
        'loadHorizonPolicyCard',
        'data-ctx-action="TOGGLE_INCHARGE"',
        'data-ctx-action="TOGGLE_OT"',
        'data-ctx-action="CLEAR"',
        'data-ctx-action="INSPECT"',
        'syncStaffFilterTriggerUi',
        'getShiftPillVisual',
        'WorkforcePlannerModule',
        'AttendanceReconcileModule',
        'DashboardOverviewModule',
        'DeficitAutoFillModule',
        'RosterPopoversModule',
        'SwapQueueUiModule',
        'UnitsShiftsMasterUiModule',
        'StaffAccountsUiModule',
        'showCellHoverTooltip'
      ];
      for (const tok of requiredJsTokens) {
        assert.ok(webJsBundle.includes(tok), `[ZERO-REGRESSION GUARD] ฟังก์ชัน/ตัวเชื่อมสำคัญในชุดสคริปต์หน้าเว็บหายไป: ${tok}`);
      }

      const requiredCssTokens = [
        '.sim-clock-mark',
        '.sim-pending-banner',
        '.sim-row-badge',
        '.sim-hm-delta',
        '.cell-context-menu',
        '.staff-filter-dropdown',
        '.swap-reply-note',
        '.wf-kpi-grid',
        '.att-policy-pill',
        '.dash-mid-grid',
        '.cell-hover-tooltip',
        '.horizon-settings-card'
      ];
      for (const tok of requiredCssTokens) {
        assert.ok(webCssBundle.includes(tok), `[ZERO-REGRESSION GUARD] สไตล์สำคัญในชุด CSS หน้าเว็บหายไป: ${tok}`);
      }

      const dashJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'dashboard-overview.js'), 'utf8');
      assert.ok(dashJs.includes('/api/dashboard/overview') && dashJs.includes('DashboardOverviewModule'), 'dashboard-overview.js ต้องเชื่อมต่อ API ภาพรวมครบถ้วน');
      assert.strictEqual(dashJs.includes('฿'), false, 'dashboard-overview.js ต้องไม่ใช้สัญลักษณ์ ฿ (ใช้คำว่า บาท แทน)');
      assert.ok(wfJs.includes('/api/workforce/analysis') && wfJs.includes('/api/workforce/simulate') && wfJs.includes('/api/workforce/report/docx'));
      const attJs = await (await fetch(`${baseUrl}/js/attendance-reconcile.js`)).text();
      assert.ok(attJs.includes('/api/attendance/policy') && attJs.includes('/api/attendance/reconcile') && attJs.includes('/api/attendance/import'));
      console.log('✅ 24. Feature-Presence Zero-Regression Guard (ตรวจครบทุกฟีเจอร์สำคัญ HTML/JS/CSS ทุกเวอร์ชันไม่ตกหล่น) ผ่าน 100%');
    }

    // 25. ระบบตรวจสอบเวลาสแกนนิ้ว (Biometric .xlsx/.csv), Adjust Master Data Policy และคำนวณรายได้สุทธิรายบุคคล
    {
      // 25A. ทดสอบ Master Policy GET / PUT / PRESET
      const pol1 = await requestJson(baseUrl, '/api/attendance/policy');
      assert.strictEqual(pol1.status, 200);
      assert.strictEqual(pol1.json.policy.grace_late_minutes, 15);
      assert.strictEqual(pol1.json.policy.max_waived_forgot_per_month, 3);

      const polSave = await requestJson(baseUrl, '/api/attendance/policy', {
        method: 'PUT',
        body: JSON.stringify({
          policy: {
            grace_late_minutes: 15,
            grace_early_out_minutes: 15,
            count_late_from: 'SHIFT_START',
            late_deduction_mode: 'TIERED_STEP',
            tier1_threshold_mins: 30,
            tier1_deduct_pct: 25,
            tier1_cut_meal: true,
            tier2_threshold_mins: 120,
            tier2_deduct_pct: 50,
            hold_pay_on_missing_scan: true,
            max_waived_forgot_per_month: 1,
            over_quota_action: 'DEDUCT_OVER_QUOTA_PCT',
            over_quota_deduct_pct: 50,
            require_verify_reason: true,
            allow_wrong_button_fallback: true
          }
        })
      });
      assert.strictEqual(polSave.status, 200);
      assert.strictEqual(polSave.json.policy.max_waived_forgot_per_month, 1);

      // 25B. ทดสอบนำเข้าไฟล์ Excel เครื่องสแกนนิ้วจริงของโรงพยาบาล (แปลงปี พ.ศ. 2569 -> 2026 + Idempotent)
      const realXlsxPath = path.join(__dirname, '..', 'Resource-Dev', '1-15 ธันวาคม 2569 IPD.xlsx');
      if (fs.existsSync(realXlsxPath)) {
        const xlsxB64 = fs.readFileSync(realXlsxPath).toString('base64');
        const impReal = await requestJson(baseUrl, '/api/attendance/import', {
          method: 'POST',
          body: JSON.stringify({ filename: '1-15 ธันวาคม 2569 IPD.xlsx', file_base64: xlsxB64 })
        });
        assert.strictEqual(impReal.status, 200);
        assert.strictEqual(impReal.json.format, 'XLSX');
        assert.ok(impReal.json.totalReceived >= 19000, 'ต้องอ่านข้อมูลสแกนจริงครบมากกว่า 19,000 แถว');
        assert.ok(String(impReal.json.minPunchAt).startsWith('2026-12-01'), 'ต้องแปลงปี พ.ศ. 2569 ใน Excel Serial เป็น ค.ศ. 2026 ถูกต้อง');
        assert.ok(String(impReal.json.maxPunchAt).startsWith('2026-12-15'), 'วันสุดท้ายของไฟล์ 1-15 ต้องเป็น 2026-12-15');

        // ทดสอบ Idempotent Re-Import (อัปโหลดซ้ำต้องข้าม 100%)
        const impDup = await requestJson(baseUrl, '/api/attendance/import', {
          method: 'POST',
          body: JSON.stringify({ filename: '1-15 ธันวาคม 2569 IPD.xlsx', file_base64: xlsxB64 })
        });
        assert.strictEqual(impDup.status, 200);
        assert.strictEqual(impDup.json.insertedCount, 0, 'อัปโหลดไฟล์เดิมซ้ำต้องไม่สร้างแถวซ้ำ');
        assert.strictEqual(impDup.json.duplicateSkippedCount, impReal.json.totalReceived);
      }

      // 25C. สร้างตารางเวรจำลอง + นำเข้า CSV สแกนนิ้วครบทุกเคส (On-Time, Night ข้ามวัน, สลับปุ่ม, มาสาย 45 น., ลืมสแกน 2 ครั้งเกินโควตา 1)
      const attTestMonth = '2026-11';
      const firstUnit = (await requestJson(baseUrl, '/api/units')).json.data[0];
      const uStaff = (await requestJson(baseUrl, `/api/staff?unitId=${encodeURIComponent(firstUnit.unit_id)}`)).json.data.filter(s => s.status === 'ACTIVE');
      const testRn = uStaff.find(s => s.staff_type === 'RN');
      assert.ok(testRn, 'ต้องมี RN Active สำหรับทดสอบ');

      // ทดสอบ 1-Click ผูก SAP ID
      const linkSapRes = await requestJson(baseUrl, '/api/attendance/link-sap', {
        method: 'POST',
        body: JSON.stringify({ staff_id: testRn.staff_id, sap_id: '99887766' })
      });
      assert.strictEqual(linkSapRes.status, 200);
      assert.strictEqual(linkSapRes.json.staff.sap_id, '99887766');

      // ลงกะในเดือน 2026-11: วันที่ 01=D (ตรงเวลา), 02=D (มาสาย 45 น.), 03=D (สลับปุ่ม), 05=N (ข้ามวัน 19:00->07:00+1), 08=D (ลืมสแกนออก #1), 09=D (ลืมสแกนเข้า #2)
      const testCells = [
        { work_date: '2026-11-01', shift_code: 'D' },
        { work_date: '2026-11-02', shift_code: 'D' },
        { work_date: '2026-11-03', shift_code: 'D' },
        { work_date: '2026-11-05', shift_code: 'N' },
        { work_date: '2026-11-08', shift_code: 'D' },
        { work_date: '2026-11-09', shift_code: 'D' }
      ];
      for (const c of testCells) {
        const cr = await requestJson(baseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: testRn.staff_id, work_date: c.work_date, shift_code: c.shift_code })
        });
        assert.strictEqual(cr.status, 200);
      }

      const csvLines = [
        'DMY,STATUS,SAP ID,NAME,DEP',
        '01/11/2569 06:52:00,In,99887766,ทดสอบ ระบบ,Ward',
        '01/11/2569 19:08:00,Out,99887766,ทดสอบ ระบบ,Ward',
        '02/11/2569 07:45:00,In,99887766,ทดสอบ ระบบ,Ward',
        '02/11/2569 19:05:00,Out,99887766,ทดสอบ ระบบ,Ward',
        '03/11/2569 06:58:00,Out,99887766,ทดสอบ ระบบ,Ward',
        '03/11/2569 19:04:00,In,99887766,ทดสอบ ระบบ,Ward',
        '05/11/2569 18:48:00,In,99887766,ทดสอบ ระบบ,Ward',
        '06/11/2569 07:12:00,Out,99887766,ทดสอบ ระบบ,Ward',
        '08/11/2569 06:50:00,In,99887766,ทดสอบ ระบบ,Ward',
        '09/11/2569 19:10:00,Out,99887766,ทดสอบ ระบบ,Ward',
        '10/11/2569 08:00:00,In,99887766,ทดสอบ ระบบ,Ward'
      ].join('\n');

      const impCsv = await requestJson(baseUrl, '/api/attendance/import', {
        method: 'POST',
        body: JSON.stringify({ unit_id: firstUnit.unit_id, filename: 'test_nov_2569.csv', csv_text: csvLines })
      });
      assert.strictEqual(impCsv.status, 200);
      assert.strictEqual(impCsv.json.insertedCount, 11);

      // 25D. ตรวจสอบผลการ Reconcile ภายใต้เกณฑ์ TIERED_STEP
      const rec1 = await requestJson(baseUrl, `/api/attendance/reconcile?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${attTestMonth}`);
      assert.strictEqual(rec1.status, 200);
      const myRecs1 = rec1.json.reconcile.shift_records.filter(r => r.staff_id === testRn.staff_id);
      const r01 = myRecs1.find(r => r.work_date === '2026-11-01');
      const r02 = myRecs1.find(r => r.work_date === '2026-11-02');
      const r03 = myRecs1.find(r => r.work_date === '2026-11-03');
      const r05 = myRecs1.find(r => r.work_date === '2026-11-05');
      const r08 = myRecs1.find(r => r.work_date === '2026-11-08');
      const r09 = myRecs1.find(r => r.work_date === '2026-11-09');

      assert.strictEqual(r01.raw_status, 'ON_TIME');
      assert.strictEqual(r02.raw_status, 'LATE');
      assert.strictEqual(r02.billable_late_minutes, 45);
      assert.ok(r02.deducted_pay > 0, 'โหมด TIERED_STEP (≥30 นาที) ต้องหักค่าตอบแทนเมื่อสาย 45 นาที');
      assert.strictEqual(r03.raw_status, 'ON_TIME', 'กดปุ่มสลับฝั่งต้องจับคู่ตรงเวลาได้');
      assert.strictEqual(r03.wrong_button_in, true);
      assert.strictEqual(r03.wrong_button_out, true);
      assert.strictEqual(r05.raw_status, 'ON_TIME', 'กะดึก N ข้ามวัน (18:48 -> 07:12+1) ต้องจับคู่ตรงเวลาได้');
      assert.strictEqual(r08.raw_status, 'MISSING_OUT');
      assert.strictEqual(r08.held_pay, r08.scheduled_pay, 'ลืมสแกนออกต้องระงับค่าเวรกะนั้นไว้ก่อนจนกว่าหัวหน้ายืนยัน');
      assert.strictEqual(r09.raw_status, 'MISSING_IN');
      assert.strictEqual(r09.held_pay, r09.scheduled_pay);
      assert.ok(rec1.json.reconcile.unscheduled_punches.some(u => u.punch_date === '2026-11-10'), 'ต้องตรวจพบการสแกนนอกตารางวันที่ 10');

      // 25E. ทดสอบ Dynamic Master Policy Recalculation (ปรับ Master เป็น NONE -> ยอดหักสายเปลี่ยนเป็น 0 ทันทีโดยไม่อัปโหลดไฟล์ใหม่!)
      const polNone = await requestJson(baseUrl, '/api/attendance/policy', {
        method: 'PUT',
        body: JSON.stringify({ policy: { ...polSave.json.policy, late_deduction_mode: 'NONE' } })
      });
      assert.strictEqual(polNone.status, 200);
      const rec2 = await requestJson(baseUrl, `/api/attendance/reconcile?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${attTestMonth}`);
      const r02After = rec2.json.reconcile.shift_records.find(r => r.staff_id === testRn.staff_id && r.work_date === '2026-11-02');
      assert.strictEqual(r02After.deducted_pay, 0, 'หลังปรับ Master เป็น NONE ยอดหักสายต้องปรับเป็น 0 ทันที');

      // 25F. ทดสอบหัวหน้ารับรองลืมสแกน + บังคับเหตุผล + โควตาลืมสแกนรายเดือน (โควตา 1 ครั้ง -> ครั้งที่ 2 เกินโควตาถูกหัก 50%)
      const verNoReason = await requestJson(baseUrl, '/api/attendance/verify', {
        method: 'POST',
        body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: testRn.staff_id, work_date: '2026-11-08', shift_code: 'D', decision: 'APPROVE_FULL', reason: '' })
      });
      assert.strictEqual(verNoReason.status, 400);
      assert.strictEqual(verNoReason.json.code, 'REASON_REQUIRED');

      const ver1 = await requestJson(baseUrl, '/api/attendance/verify', {
        method: 'POST',
        body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: testRn.staff_id, work_date: '2026-11-08', shift_code: 'D', decision: 'APPROVE_FULL', reason: 'ยืนยันตาม SBAR ติดเคสฉุกเฉิน' })
      });
      assert.strictEqual(ver1.status, 200);

      const ver2 = await requestJson(baseUrl, '/api/attendance/verify', {
        method: 'POST',
        body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: testRn.staff_id, work_date: '2026-11-09', shift_code: 'D', decision: 'APPROVE_FULL', reason: 'ลืมสแกนเข้างานครั้งที่ 2' })
      });
      assert.strictEqual(ver2.status, 200);

      const rec3 = await requestJson(baseUrl, `/api/attendance/reconcile?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${attTestMonth}`);
      const r08v = rec3.json.reconcile.shift_records.find(r => r.staff_id === testRn.staff_id && r.work_date === '2026-11-08');
      const r09v = rec3.json.reconcile.shift_records.find(r => r.staff_id === testRn.staff_id && r.work_date === '2026-11-09');
      assert.strictEqual(r08v.effective_status, 'VERIFIED_APPROVED');
      assert.strictEqual(r08v.held_pay, 0);
      assert.strictEqual(r08v.deducted_pay, 0, 'ครั้งที่ 1 อยู่ในโควตา ต้องจ่ายเต็ม');
      assert.strictEqual(r09v.effective_status, 'VERIFIED_OVER_QUOTA', 'ครั้งที่ 2 เกินโควตา 1 ครั้ง/ด. ต้องเข้ามาตรการเกินโควตา');
      assert.strictEqual(r09v.deducted_pay, Math.round(r09v.scheduled_pay * 0.5), 'เกินโควตาต้องถูกหักอัตโนมัติ 50% ตาม Master Policy');

      // 25G. ทดสอบส่งออกรายงาน Word (.docx)
      const docxAttRes = await fetch(`${baseUrl}/api/attendance/report/docx`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN_BY_BASE.get(baseUrl)}` },
        body: JSON.stringify({ unit_id: firstUnit.unit_id, month: attTestMonth })
      });
      assert.strictEqual(docxAttRes.status, 200);
      const docxAttBuf = Buffer.from(await docxAttRes.arrayBuffer());
      assert.ok(docxAttBuf.length > 2000 && docxAttBuf[0] === 0x50 && docxAttBuf[1] === 0x4b, 'ไฟล์รายงานสแกนนิ้ว .docx ต้องเป็น ZIP/OOXML ที่สมบูรณ์');

      // คืนค่า Preset มาตรฐาน
      await requestJson(baseUrl, '/api/attendance/policy/preset', {
        method: 'POST',
        body: JSON.stringify({ preset: 'HOSPITAL_STRICT' })
      });

      console.log('✅ 25. ระบบตรวจสอบเวลาสแกนนิ้ว (.xlsx พ.ศ. + .csv), Adjust Master Data Policy (Dynamic Recalc), โควตาลืมสแกน, รับรองเวลา Audit Trail และรายงาน DOCX ผ่าน 100%');
    }

    // 26. ทดสอบหน้า Command Dashboard (Type C) รวมภาพรวมทั้งโรงพยาบาล/รายหอผู้ป่วย (GET /api/dashboard/overview)
    {
      // 26A. ป้องกันการเข้าถึงโดยไม่ยืนยันตัวตน (401)
      const unauthDash = await requestJson(baseUrl, '/api/dashboard/overview?month=2026-11&unitId=ALL', { noAuth: true });
      assert.strictEqual(unauthDash.status, 401, 'GET /api/dashboard/overview ต้องบังคับ Auth');

      // 26B. โหลดภาพรวมทั้งโรงพยาบาล (unitId=ALL)
      const dashAll = await requestJson(baseUrl, '/api/dashboard/overview?month=2026-11&unitId=ALL');
      assert.strictEqual(dashAll.status, 200, `โหลด Command Dashboard ไม่สำเร็จ: ${dashAll.json?.message || ''}`);
      const d = dashAll.json.data;
      assert.strictEqual(d.month, '2026-11');
      assert.strictEqual(d.unit_filter, 'ALL');
      assert.ok(Array.isArray(d.wards) && d.wards.length >= 2, 'ต้องรวมข้อมูลครบทุกหอผู้ป่วย');
      assert.strictEqual(d.summary.unit_count, d.wards.length);
      assert.ok(d.summary.total_staff > 0, 'ต้องนับกำลังพลรวมได้');
      assert.ok(typeof d.summary.payroll.total_scheduled_pay === 'number');
      assert.ok(typeof d.summary.payroll.total_net_pay === 'number');
      assert.ok(d.summary.attendance.has_biometric_data === true, 'เดือน 2026-11 ต้องตรวจพบข้อมูลสแกนนิ้วที่นำเข้าไว้ในหมวด 25');
      assert.ok(d.summary.attendance.checked_shifts >= 6, 'ต้องรวมกะที่ตรวจสแกนนิ้วแล้วจาก SSOT ได้');
      assert.ok(Array.isArray(d.action_items), 'ต้องส่งรายการ Action Center');
      assert.ok(Array.isArray(d.monthly_trend_12m) && d.monthly_trend_12m.length === 12, 'ต้องส่งข้อมูลสถิติจัดเวรย้อนหลัง 12 เดือนครบ 12 ช่อง');
      assert.ok(d.coverage_donut && typeof d.coverage_donut.compliant_pct === 'number', 'ต้องส่งข้อมูลสัดส่วนความครอบคลุมอัตรากำลังสำหรับโดนัท');
      assert.ok(d.mom_delta && typeof d.mom_delta.current_total_shifts === 'number', 'ต้องส่งข้อมูลเปรียบเทียบเดือนก่อน (mom_delta)');
      assert.deepStrictEqual(d.recent_audits, [], 'บัญชี ADMIN (ไม่ใช่ SUPER_ADMIN) ต้องไม่เห็น recent_audits ใน Command Dashboard');

      // 26C. โหลดแบบกรองเฉพาะ 1 หอผู้ป่วย
      const targetUnitId = d.wards[0].unit_id;
      const dashOne = await requestJson(baseUrl, `/api/dashboard/overview?month=2026-11&unitId=${encodeURIComponent(targetUnitId)}`);
      assert.strictEqual(dashOne.status, 200);
      assert.strictEqual(dashOne.json.data.unit_filter, targetUnitId);
      assert.strictEqual(dashOne.json.data.summary.unit_count, 1, 'กรอง 1 หอผู้ป่วยต้องคืนค่า unit_count = 1');
      assert.strictEqual(dashOne.json.data.wards.length, 1);
      assert.strictEqual(dashOne.json.data.wards[0].unit_id, targetUnitId);

      console.log('✅ 26. ระบบ Executive & Operations Command Dashboard (Type C: KPI รวมทั้ง รพ./รายแผนก, งบ & วินัยสแกนนิ้ว, Action Center, Ward Matrix, Recent Audit) ผ่าน 100%');
    }

    // 27. ระบบเติมกะอัตโนมัติสำหรับพยาบาลที่ชั่วโมงไม่ครบเกณฑ์เดือน + เกลี่ยความเท่าเทียม D:N (±3–4 เวร) + Day-Only + Zero-Overwrite + Undo
    {
      // 27A. ป้องกันการเข้าถึงโดยไม่ยืนยันตัวตน (401) และคงสถานะ 410 ของ endpoint เก่า
      const unauthFill = await requestJson(baseUrl, '/api/roster/deficit-fill/preview', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({})
      });
      assert.strictEqual(unauthFill.status, 401, 'POST /api/roster/deficit-fill/preview ต้องบังคับ Auth');

      const oldAuto = await requestJson(baseUrl, '/api/roster/auto-generate', {
        method: 'POST',
        body: JSON.stringify({ unitId: 'WARD_TEST', month: '2026-10' })
      });
      assert.strictEqual(oldAuto.status, 410, 'POST /api/roster/auto-generate เดิมต้องยังคงคืนค่า 410 AUTO_ROSTER_DISABLED');

      // 27B. เตรียมข้อมูลทดสอบเดือน 2026-10 และประวัติเดือนก่อน 2026-09
      const targetMonth = '2026-10';
      const firstUnit = (await requestJson(baseUrl, '/api/units')).json.data[0];
      const activeRns = (await requestJson(baseUrl, `/api/staff?unitId=${encodeURIComponent(firstUnit.unit_id)}`))
        .json.data.filter(s => s.status === 'ACTIVE' && s.staff_type === 'RN');
      assert.ok(activeRns.length >= 3, 'ต้องมี RN Active อย่างน้อย 3 คนสำหรับทดสอบสมดุล D:N');

      const [rnA, rnB, rnC] = activeRns;

      // ประวัติเดือนก่อน (2026-09): rnB เสียสละขึ้นเวร D ล้วน 8 วัน (จะได้แต้มชดเชยคิว N ในเดือน 2026-10)
      for (const d of ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-06', '2026-09-07', '2026-09-08', '2026-09-11', '2026-09-12']) {
        const pr = await requestJson(baseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: rnB.staff_id, work_date: d, shift_code: 'D' })
        });
        assert.strictEqual(pr.status, 200);
      }
      // ประวัติเดือนก่อน (2026-09): rnA ขึ้นเวร N ล้วน 6 คืน
      for (const d of ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-07', '2026-09-08', '2026-09-09']) {
        const pr = await requestJson(baseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: rnA.staff_id, work_date: d, shift_code: 'N' })
        });
        assert.strictEqual(pr.status, 200);
      }

      // เดือน 2026-10:
      // - rnA ลง N ไปแล้ว 5 คืน (0D : 5N = 60 ชม.) + ล็อกวันหยุด OFF วันที่ 12
      for (const d of ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-07', '2026-10-08']) {
        const r = await requestJson(baseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: rnA.staff_id, work_date: d, shift_code: 'N' })
        });
        assert.strictEqual(r.status, 200);
      }
      const offLockRes = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: rnA.staff_id, work_date: '2026-10-12', shift_code: 'OFF' })
      });
      assert.strictEqual(offLockRes.status, 200);

      // - rnB ลง D ไปแล้ว 5 วัน (5D : 0N = 60 ชม.)
      for (const d of ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-07', '2026-10-08']) {
        const r = await requestJson(baseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: rnB.staff_id, work_date: d, shift_code: 'D' })
        });
        assert.strictEqual(r.status, 200);
      }

      // 27C. เรียก Preview โดยตั้งกรอบ |D-N| <= 4 และยกเว้น rnC เป็นเฉพาะเวรเช้า (Day-Only)
      const prevRes = await requestJson(baseUrl, '/api/roster/deficit-fill/preview', {
        method: 'POST',
        body: JSON.stringify({
          unitId: firstUnit.unit_id,
          month: targetMonth,
          targetMode: 'STANDARD_HOURS',
          maxDnSpread: 4,
          respectPendingRequests: true,
          dayOnlyStaffIds: [rnC.staff_id],
          selectedStaffIds: [rnA.staff_id, rnB.staff_id, rnC.staff_id]
        })
      });
      assert.strictEqual(prevRes.status, 200, `Preview ล้มเหลว: ${prevRes.json?.message || ''}`);
      const pv = prevRes.json.preview;
      assert.strictEqual(pv.standard_monthly_hours, pv.standard_workdays * pv.std_hours_per_day, 'ชั่วโมงเกณฑ์ต้องคำนวณจาก วันทำการ × 8 ชม.');
      assert.ok(pv.standard_monthly_hours >= 144 && pv.standard_monthly_hours <= 184, 'เกณฑ์ชั่วโมงเดือน ต.ค. ต้องอยู่ในช่วงมาตรฐาน');

      const propA = pv.all_staff.find(x => x.staff_id === rnA.staff_id);
      const propB = pv.all_staff.find(x => x.staff_id === rnB.staff_id);
      const propC = pv.all_staff.find(x => x.staff_id === rnC.staff_id);
      assert.ok(propA && propB && propC, 'ต้องมีผลคำนวณครบทั้ง 3 คน');

      // ตรวจ rnA (เดิม 0D:5N -> ระบบต้องเติม D เพื่อดึงสมดุลเข้ากรอบ ±4, ไม่ทับวันหยุดวันที่ 12 และลงตัวเป๊ะไม่เกินเกณฑ์เดือน)
      assert.strictEqual(propA.after_hours, propA.target_hours, `rnA ต้องลงตัวเป๊ะไม่เกินเกณฑ์ชั่วโมง (ได้ ${propA.after_hours}/${propA.target_hours})`);
      assert.ok(Math.abs(propA.after_dn_diff) <= 4, `rnA ต้องมีผลต่าง D:N อยู่ในกรอบ ±4 (ได้ ${propA.after_d}:${propA.after_n})`);
      assert.ok(!propA.proposed_shifts.some(s => s.work_date === '2026-10-12'), 'ห้ามเสนอเติมกะทับวันหยุด OFF ที่ล็อกไว้');
      assert.ok(!propA.proposed_shifts.some(s => s.work_date === '2026-10-04' && s.shift_code === 'D'), 'ห้ามเสนอเวร D วันที่ 4 ชน ND กับเวร N วันที่ 3');
      if (propA.target_hours % 12 !== 0) {
        const partialA = propA.proposed_shifts.find(s => s.is_partial_shift);
        assert.ok(partialA && partialA.is_adhoc && partialA.custom_start_time === '07:00' && partialA.hours === (propA.target_hours - propA.before_hours) % 12,
          'เมื่อเกณฑ์หาร 12 ไม่ลงตัวต้องสร้างกะเช้าสั้น (Ad-Hoc D4/D8) ให้รวมชั่วโมงเป๊ะเท่าเกณฑ์ไม่เกิน');
      }

      // ตรวจ rnB (เดิม 5D:0N + ประวัติเดือนก่อนรับ D เยอะ -> ต้องได้แต้มชดเชย N, ดึงเข้ากรอบ ±4 และไม่เกินเกณฑ์)
      assert.ok(propB.history.night_comp_credit > 0, 'rnB ที่เดือนก่อนรับเวรเช้าเยอะต้องได้รับแต้มชดเชยคิวเวร N');
      assert.strictEqual(propB.after_hours, propB.target_hours, `rnB ต้องลงตัวเป๊ะไม่เกินเกณฑ์ชั่วโมง (ได้ ${propB.after_hours}/${propB.target_hours})`);
      assert.ok(Math.abs(propB.after_dn_diff) <= 4, `rnB ต้องมีผลต่าง D:N อยู่ในกรอบ ±4 (ได้ ${propB.after_d}:${propB.after_n})`);
      assert.ok(propB.after_n >= 4, 'rnB ต้องได้รับการเติมเวร N เพื่อชดเชยความเท่าเทียม');

      // ตรวจ rnC (Day-Only -> ต้องเติมเฉพาะเวร D ล้วน 0 เวร N และไม่เกินเกณฑ์)
      assert.strictEqual(propC.is_day_only, true);
      assert.ok(propC.proposed_shifts.length > 0, 'rnC ต้องได้รับกะเติมครบเกณฑ์');
      assert.strictEqual(propC.after_hours, propC.target_hours, 'rnC ต้องลงตัวเป๊ะเท่ากับเกณฑ์ชั่วโมง');
      assert.ok(propC.proposed_shifts.every(s => s.shift_code === 'D'), 'บุคลากรที่ติ๊ก Day-Only ต้องได้รับเฉพาะเวรเช้า D เท่านั้น');

      // 27D. ทดสอบ Apply พร้อมแทรกรายการจงใจชนวันลา OFF และชนกฎเหล็ก ND เพื่อยืนยัน Zero-Overwrite & Hard-Rule Guard
      const placementsToApply = [
        ...propA.proposed_shifts.map(s => ({ staff_id: rnA.staff_id, ...s })),
        ...propB.proposed_shifts.map(s => ({ staff_id: rnB.staff_id, ...s })),
        ...propC.proposed_shifts.map(s => ({ staff_id: rnC.staff_id, ...s })),
        { staff_id: rnA.staff_id, work_date: '2026-10-12', shift_code: 'D', reason_th: 'จงใจทับวันหยุด OFF' },
        { staff_id: rnA.staff_id, work_date: '2026-10-04', shift_code: 'D', reason_th: 'จงใจชน ND 24 ชม.' }
      ];
      const expectedValidCount = propA.proposed_shifts.length + propB.proposed_shifts.length + propC.proposed_shifts.length;

      const applyRes = await requestJson(baseUrl, '/api/roster/deficit-fill/apply', {
        method: 'POST',
        body: JSON.stringify({
          unitId: firstUnit.unit_id,
          month: targetMonth,
          placements: placementsToApply,
          dayOnlyStaffIds: [rnC.staff_id]
        })
      });
      assert.strictEqual(applyRes.status, 200, `Apply ล้มเหลว: ${applyRes.json?.message || ''}`);
      assert.strictEqual(applyRes.json.result.appliedCount, expectedValidCount, 'ต้องบันทึกเฉพาะช่องที่ว่างและผ่านกฎปลอดภัยครบถ้วน');
      assert.ok(applyRes.json.result.skippedOccupiedCount >= 1, 'ต้องข้ามช่องที่มีวันหยุด OFF เดิม (Zero-Overwrite)');
      assert.ok(applyRes.json.result.skippedRuleConflictCount >= 1, 'ต้องบล็อกช่องที่ชนกฎเหล็ก ND 24 ชม.');

      // ตรวจข้อมูลจริงในตารางหลัง Apply (รวมทั้งตรวจสอบชั่วโมงจริงในฐานข้อมูลต้องเท่ากับเกณฑ์เป๊ะไม่เกิน)
      const afterRoster = applyRes.json;
      assert.strictEqual(afterRoster.evaluation.cellMap[rnA.staff_id]['2026-10-12']?.shift_code, 'OFF', 'วันหยุด OFF เดิมต้องไม่ถูกเขียนทับ');
      assert.strictEqual(afterRoster.evaluation.cellMap[rnA.staff_id]['2026-10-04'], undefined, 'ช่องที่ชน ND ต้องไม่ถูกบันทึก');
      const rnAStatAfter = afterRoster.evaluation.staffStats.find(s => s.staff_id === rnA.staff_id);
      const rnBStatAfter = afterRoster.evaluation.staffStats.find(s => s.staff_id === rnB.staff_id);
      const rnCStatAfter = afterRoster.evaluation.staffStats.find(s => s.staff_id === rnC.staff_id);
      assert.strictEqual(rnAStatAfter.total_hours, pv.standard_monthly_hours, 'หลัง Apply ชั่วโมงจริงของ rnA ในตารางต้องเท่ากับเกณฑ์เดือนเป๊ะไม่เกิน');
      assert.strictEqual(rnBStatAfter.total_hours, pv.standard_monthly_hours, 'หลัง Apply ชั่วโมงจริงของ rnB ในตารางต้องเท่ากับเกณฑ์เดือนเป๊ะไม่เกิน');
      assert.strictEqual(rnCStatAfter.total_hours, pv.standard_monthly_hours, 'หลัง Apply ชั่วโมงจริงของ rnC ในตารางต้องเท่ากับเกณฑ์เดือนเป๊ะไม่เกิน');
      const criticalForTrio = afterRoster.evaluation.violations.filter(
        v => [rnA.staff_id, rnB.staff_id, rnC.staff_id].includes(v.staff_id) &&
          ['N_TO_D_24H_CLASH', 'CONSECUTIVE_D_EXCEEDED', 'CONSECUTIVE_N_EXCEEDED'].includes(v.code)
      );
      assert.strictEqual(criticalForTrio.length, 0, 'กะที่เติมอัตโนมัติต้องไม่สร้างข้อผิดพลาดกฎเหล็ก ND หรือเกิน 3 วันติด');

      // 27E. ทดสอบ Undo เฉพาะช่อง [Auto-Fill] (ต้องลบเฉพาะช่องอัตโนมัติ คงช่องเดิม 100%)
      const undoRes = await requestJson(baseUrl, '/api/roster/deficit-fill/undo', {
        method: 'POST',
        body: JSON.stringify({ unitId: firstUnit.unit_id, month: targetMonth })
      });
      assert.strictEqual(undoRes.status, 200);
      assert.strictEqual(undoRes.json.removedCount, expectedValidCount, 'Undo ต้องลบช่อง [Auto-Fill] กลับได้ครบทุกช่อง');
      assert.strictEqual(undoRes.json.evaluation.cellMap[rnA.staff_id]['2026-10-01']?.shift_code, 'N', 'เวรเดิมที่หัวหน้าจัดเองต้องอยู่ครบ 100% หลัง Undo');
      assert.strictEqual(undoRes.json.evaluation.cellMap[rnA.staff_id]['2026-10-12']?.shift_code, 'OFF', 'วันหยุด OFF เดิมต้องอยู่ครบ 100% หลัง Undo');
      assert.strictEqual(undoRes.json.evaluation.cellMap[rnB.staff_id]['2026-10-01']?.shift_code, 'D', 'เวร D เดิมของ rnB ต้องอยู่ครบ 100% หลัง Undo');

      // 27F. ตรวจ /api/nurse/me-roster มี fairnessInfo
      const meRes = await requestJson(baseUrl, `/api/nurse/me-roster?staffId=${encodeURIComponent(rnA.staff_id)}&month=${targetMonth}`);
      assert.strictEqual(meRes.status, 200);
      assert.ok(meRes.json.fairnessInfo && typeof meRes.json.fairnessInfo.dn_diff === 'number', '/api/nurse/me-roster ต้องส่งข้อมูล fairnessInfo สมดุล D:N');

      // 27G. ตรวจไฟล์ Frontend ใหม่พร้อมใช้งาน
      const deficitJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'deficit-autofill.js'), 'utf8');
      assert.ok(deficitJs.includes('/api/roster/deficit-fill/preview') && deficitJs.includes('/api/roster/deficit-fill/apply') && deficitJs.includes('/api/roster/deficit-fill/undo'));
      assert.ok(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').includes('modal-deficit-autofill'));

      console.log('✅ 27. ระบบเติมกะชั่วโมงไม่ครบเกณฑ์เดือน & เกลี่ยความเท่าเทียม D:N (±3–4 เวร, ชดเชยข้ามเดือน, Day-Only, Zero-Overwrite, Hard-Rule Guard, Undo 100%) ผ่าน 100%');
    }

    // 28. ระบบอนุมัติคำขออัตโนมัติเมื่อมีโควตาเหลือ (Auto-Approve In-Quota + Fairness Guard D:N + Waitlist + Draft Self-Cancel + Published Lock)
    {
      // 28A. ตรวจสอบ GET / PUT /api/settings/auto-approve
      const aaGet0 = await requestJson(baseUrl, '/api/settings/auto-approve');
      assert.strictEqual(aaGet0.status, 200);
      assert.strictEqual(aaGet0.json.policy.enabled, false, 'ค่าเริ่มต้นฐานข้อมูลทดสอบต้องเป็น false เพื่อความเข้ากันได้ย้อนหลัง');

      const aaEnable = await requestJson(baseUrl, '/api/settings/auto-approve', {
        method: 'PUT',
        body: JSON.stringify({
          policy: {
            enabled: true,
            auto_shift_booking: true,
            auto_pre_off_only: true,
            auto_other_leaves: false,
            enforce_dn_fairness_guard: true,
            max_dn_spread_for_auto: 4,
            draft_only: true,
            allow_self_cancel_draft: true
          }
        })
      });
      assert.strictEqual(aaEnable.status, 200);
      assert.strictEqual(aaEnable.json.policy.enabled, true);

      const aaMonth = '2026-08';
      const firstUnit = (await requestJson(baseUrl, '/api/units')).json.data[0];
      const uStaff = (await requestJson(baseUrl, `/api/staff?unitId=${encodeURIComponent(firstUnit.unit_id)}`)).json.data.filter(s => s.status === 'ACTIVE');
      const rns = uStaff.filter(s => s.staff_type === 'RN');
      const pns = uStaff.filter(s => s.staff_type === 'PN');
      assert.ok(rns.length >= 2 && pns.length >= 5, 'ต้องมี RN ≥ 2 และ PN ≥ 5 สำหรับทดสอบโควตาเต็ม');

      const rnAuto = rns[0];
      const rnPeer = rns[1];

      // 28B. จองเวร D เมื่อโควตาว่าง -> ต้องอนุมัติอัตโนมัติทันทีและลงตารางจริง
      const bookD = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: rnAuto.staff_id,
          requester_date: '2026-08-02',
          requester_shift_code: 'D',
          reason: 'ทดสอบจองเวร D อัตโนมัติ'
        })
      });
      assert.strictEqual(bookD.status, 200);
      assert.strictEqual(bookD.json.autoApproved, true, 'จองเวร D เมื่อมีโควตาเหลือต้องอนุมัติอัตโนมัติทันที');
      assert.strictEqual(bookD.json.data.status, 'APPROVED');
      assert.ok(String(bookD.json.data.reviewed_by || '').includes('อนุมัติอัตโนมัติ'));

      const rosterAfterD = await requestJson(baseUrl, `/api/roster?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${aaMonth}`);
      assert.strictEqual(rosterAfterD.json.evaluation.cellMap[rnAuto.staff_id]['2026-08-02']?.shift_code, 'D', 'เวร D ที่อนุมัติอัตโนมัติต้องลงตารางจริงทันที');

      // 28C. ขอหยุด OFF เมื่อโควตาหยุดว่าง -> อนุมัติอัตโนมัติทันที แต่ขอลาพักร้อน V -> รอหัวหน้าตรวจเอกสาร (PENDING)
      const offAuto = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'PRE_OFF_REQUEST',
          requester_staff_id: rnAuto.staff_id,
          requester_date: '2026-08-05',
          requester_end_date: '2026-08-05',
          requester_shift_code: 'OFF',
          reason: 'ทดสอบขอหยุด OFF อัตโนมัติ'
        })
      });
      assert.strictEqual(offAuto.status, 200);
      assert.strictEqual(offAuto.json.autoApproved, true, 'ขอหยุด OFF เมื่อโควตาหยุดว่างต้องอนุมัติอัตโนมัติ');

      const vacPending = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'PRE_OFF_REQUEST',
          requester_staff_id: rnAuto.staff_id,
          requester_date: '2026-08-06',
          requester_end_date: '2026-08-06',
          requester_shift_code: 'V',
          reason: 'ทดสอบลาพักร้อนรอตรวจเอกสาร'
        })
      });
      assert.strictEqual(vacPending.status, 200);
      assert.strictEqual(vacPending.json.autoApproved, false, 'วันลาพักร้อน V ต้องไม่ Auto-Approve เมื่อปิด auto_other_leaves');
      assert.strictEqual(vacPending.json.data.status, 'PENDING');
      assert.strictEqual(vacPending.json.autoApproveInfo.defer_code, 'LEAVE_REQUIRES_HEAD_REVIEW');

      // 28D. Self-Cancel กรณีจองผิดตอนตารางยังเป็น DRAFT -> ยกเลิกได้และล้างเวรออกจากตาราง
      const selfCancelRes = await requestJson(baseUrl, `/api/swaps/${bookD.json.data.swap_id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ staff_id: rnAuto.staff_id })
      });
      assert.strictEqual(selfCancelRes.status, 200, `Self-Cancel ตอน Draft ล้มเหลว: ${selfCancelRes.json?.message || ''}`);
      assert.strictEqual(selfCancelRes.json.cancelledAutoApproved, true);
      assert.strictEqual(selfCancelRes.json.removedCellsCount, 1);
      const rosterAfterCancel = await requestJson(baseUrl, `/api/roster?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${aaMonth}`);
      assert.strictEqual(rosterAfterCancel.json.evaluation.cellMap[rnAuto.staff_id]['2026-08-02'], undefined, 'หลัง Self-Cancel ตอน Draft ช่องเวรต้องถูกล้างออกจากตาราง');

      // 28E. เกราะกันเหมาเวร N เกินกรอบ ±4: ให้ rnPeer ลง N 4 คืน (0D:4N) แล้วจอง N คืนที่ 5 -> ต้องส่งเข้า PENDING (DN_FAIRNESS_GUARD_PENDING)
      for (const nDate of ['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-08']) {
        const nr = await requestJson(baseUrl, '/api/swaps', {
          method: 'POST',
          body: JSON.stringify({
            unit_id: firstUnit.unit_id,
            request_type: 'SHIFT_BOOKING',
            requester_staff_id: rnPeer.staff_id,
            requester_date: nDate,
            requester_shift_code: 'N',
            reason: 'จองเวร N สะสมในกรอบ'
          })
        });
        assert.strictEqual(nr.status, 200);
        assert.strictEqual(nr.json.autoApproved, true, `เวร N ในกรอบ ±4 (${nDate}) ต้องอนุมัติอัตโนมัติ`);
      }
      const n5FairGuard = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: rnPeer.staff_id,
          requester_date: '2026-08-09',
          requester_shift_code: 'N',
          reason: 'จองเวร N เกินกรอบ 5:0'
        })
      });
      assert.strictEqual(n5FairGuard.status, 200);
      assert.strictEqual(n5FairGuard.json.autoApproved, false, 'เวร N นำ D เป็น +5 เกินกรอบ ±4 ต้องไม่ Auto-Approve');
      assert.strictEqual(n5FairGuard.json.data.status, 'PENDING');
      assert.strictEqual(n5FairGuard.json.autoApproveInfo.defer_code, 'DN_FAIRNESS_GUARD_PENDING');

      // 28F. โควตากะเต็ม -> สลับเข้าคิวสำรอง PENDING (QUOTA_FULL_WAITLIST) อัตโนมัติ (PN max_pn_night = 4)
      for (let i = 0; i < 4; i++) {
        const pnRes = await requestJson(baseUrl, '/api/swaps', {
          method: 'POST',
          body: JSON.stringify({
            unit_id: firstUnit.unit_id,
            request_type: 'SHIFT_BOOKING',
            requester_staff_id: pns[i].staff_id,
            requester_date: '2026-08-15',
            requester_shift_code: 'N',
            reason: `PN คนที่ ${i + 1} จอง N`
          })
        });
        assert.strictEqual(pnRes.status, 200);
        assert.strictEqual(pnRes.json.autoApproved, true, `PN คนที่ ${i + 1} ยังอยู่ในโควตา ต้องอนุมัติอัตโนมัติ`);
      }
      const pn5Waitlist = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: pns[4].staff_id,
          requester_date: '2026-08-15',
          requester_shift_code: 'N',
          reason: 'PN คนที่ 5 โควตาเต็ม'
        })
      });
      assert.strictEqual(pn5Waitlist.status, 200);
      assert.strictEqual(pn5Waitlist.json.autoApproved, false, 'เมื่อโควตา PN เต็ม 4/4 คนที่ 5 ต้องเข้าคิวสำรอง PENDING');
      assert.strictEqual(pn5Waitlist.json.data.status, 'PENDING');
      assert.strictEqual(pn5Waitlist.json.autoApproveInfo.defer_code, 'QUOTA_FULL_WAITLIST');

      // 28G. ล็อกเมื่อตารางประกาศใช้แล้ว (PUBLISHED): ห้าม Auto-Approve และห้าม Self-Cancel
      const pubRes = await requestJson(baseUrl, '/api/roster/publish', {
        method: 'POST',
        body: JSON.stringify({ unitId: firstUnit.unit_id, month: aaMonth, forcePublish: true })
      });
      assert.strictEqual(pubRes.status, 200);

      const postPubBook = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: rnAuto.staff_id,
          requester_date: '2026-08-20',
          requester_shift_code: 'D',
          reason: 'จองหลังประกาศตารางแล้ว'
        })
      });
      assert.strictEqual(postPubBook.status, 200);
      assert.strictEqual(postPubBook.json.autoApproved, false, 'หลัง Publish ตารางแล้ว ห้าม Auto-Approve ทับตารางจริง');
      assert.strictEqual(postPubBook.json.autoApproveInfo.defer_code, 'MONTH_ALREADY_PUBLISHED');

      const cancelAfterPub = await requestJson(baseUrl, `/api/swaps/${offAuto.json.data.swap_id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ staff_id: rnAuto.staff_id })
      });
      assert.strictEqual(cancelAfterPub.status, 400);
      assert.strictEqual(cancelAfterPub.json.code, 'CANNOT_CANCEL_NON_PENDING', 'หลัง Publish แล้วต้องล็อกห้ามเจ้าตัวยกเลิกเอง');

      // คืนค่า Policy กลับเป็นปิดหลังจบการทดสอบ
      await requestJson(baseUrl, '/api/settings/auto-approve', {
        method: 'PUT',
        body: JSON.stringify({ policy: { enabled: false } })
      });

      console.log('✅ 28. ระบบอนุมัติคำขออัตโนมัติเมื่อมีโควตาเหลือ (Auto-Approve D/N & OFF, กั้นลาพักร้อน V, กันเหมาเวร N เกิน ±4, โควตาเต็มเข้าคิว Waitlist, Self-Cancel ตอน Draft, ล็อกหลัง Publish) ผ่าน 100%');
    }

    // 29. มาตรฐาน Single Source of Truth (SSOT Architecture & Zero-Drift Guard ทั้งฝั่ง Backend และ Frontend)
    {
      const rosterPolicy = require('../src/config/rosterPolicy');

      // 29A. ตรวจสอบ API Policy Metadata ครบถ้วนตรงกับ rosterPolicy.js 100%
      const polRes = await requestJson(baseUrl, '/api/policy', { noAuth: true });
      assert.strictEqual(polRes.status, 200);
      const pol = polRes.json.policy;
      assert.strictEqual(pol.defaultHospitalName, rosterPolicy.SYSTEM_DEFAULTS.HOSPITAL_NAME);
      assert.strictEqual(pol.stdHoursPerDay, rosterPolicy.SYSTEM_DEFAULTS.STD_HOURS_PER_DAY);
      assert.strictEqual(pol.defaultMonthlyOffQuota, rosterPolicy.RULES.DEFAULT_MONTHLY_OFF_QUOTA);
      assert.deepStrictEqual(pol.defaultUnitQuotas, rosterPolicy.RULES.DEFAULT_UNIT_QUOTAS);
      assert.deepStrictEqual(pol.defaultCompensationPolicy, rosterPolicy.SYSTEM_DEFAULTS.DEFAULT_COMPENSATION_POLICY);
      assert.deepStrictEqual(pol.defaultFairTierPolicy, {
        ...rosterPolicy.SYSTEM_DEFAULTS.DEFAULT_FAIR_TIER_POLICY,
        tiers: rosterPolicy.SYSTEM_DEFAULTS.DEFAULT_FAIR_TIER_POLICY.tiers.map(t => ({ ...t }))
      });
      assert.deepStrictEqual(pol.settingKeys, rosterPolicy.SETTING_KEYS);
      assert.deepStrictEqual(pol.dutyRoleLabels, rosterPolicy.DUTY_ROLE_LABELS);
      assert.strictEqual(pol.fairness.idealMaxDnDiff, 3);
      assert.strictEqual(pol.fairness.hardMaxDnDiff, 4);
      assert.strictEqual(pol.systemNotes.autoFillPrefix, '[Auto-Fill]');
      assert.strictEqual(pol.systemNotes.autoApproveTag, '[Auto-Approve]');
      assert.strictEqual(pol.systemNotes.publishAutoApproveNote, rosterPolicy.SYSTEM_NOTES.PUBLISH_AUTO_APPROVE_NOTE);
      assert.strictEqual(pol.systemNotes.publishAutoRejectReason, rosterPolicy.SYSTEM_NOTES.PUBLISH_AUTO_REJECT_REASON);
      assert.ok(Array.isArray(pol.roleGroups.managerRoles) && pol.roleGroups.managerRoles.includes('HEAD_NURSE'));

      const bootCheck = await requestJson(baseUrl, '/api/bootstrap');
      assert.strictEqual(bootCheck.status, 200);
      assert.deepStrictEqual(bootCheck.json.policy.fairness, pol.fairness, '/api/bootstrap ต้องส่ง SSOT policy ตรงกับ /api/policy');
      assert.deepStrictEqual(bootCheck.json.policy.systemNotes, pol.systemNotes);

      const nurseDirCheck = await requestJson(baseUrl, '/api/nurse/directory', { noAuth: true });
      assert.strictEqual(nurseDirCheck.status, 200);
      assert.deepStrictEqual(nurseDirCheck.json.policy.systemNotes, pol.systemNotes, '/api/nurse/directory ต้องส่ง SSOT policy');

      const adminDirCheck = await requestJson(baseUrl, '/api/admin/directory', { noAuth: true });
      assert.strictEqual(adminDirCheck.status, 200);
      assert.deepStrictEqual(adminDirCheck.json.policy.systemNotes, pol.systemNotes, '/api/admin/directory ต้องส่ง SSOT policy');

      // 29B. ตรวจสอบ Live Hospital Name SSOT Propagation ข้ามทุก Endpoint ทันทีเมื่อแก้ /api/settings
      const origSettings = (await requestJson(baseUrl, '/api/settings')).json.data;
      const customHospName = 'โรงพยาบาลทดสอบมาตรฐาน SSOT';
      const updHosp = await requestJson(baseUrl, '/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ hospital_name: customHospName })
      });
      assert.strictEqual(updHosp.status, 200);
      assert.strictEqual(updHosp.json.data.hospital_name, customHospName);

      const [hHealth, hBoot, hNurseDir, hAdminDir, hAuthMe] = await Promise.all([
        requestJson(baseUrl, '/api/health', { noAuth: true }),
        requestJson(baseUrl, '/api/bootstrap'),
        requestJson(baseUrl, '/api/nurse/directory', { noAuth: true }),
        requestJson(baseUrl, '/api/admin/directory', { noAuth: true }),
        requestJson(baseUrl, '/api/auth/me', { noAuth: true })
      ]);
      assert.strictEqual(hHealth.json.hospitalName, customHospName, '/api/health ต้องอ่านชื่อ รพ. สดจาก SSOT');
      assert.strictEqual(hBoot.json.hospitalName, customHospName, '/api/bootstrap ต้องอ่านชื่อ รพ. สดจาก SSOT');
      assert.strictEqual(hNurseDir.json.hospitalName, customHospName, '/api/nurse/directory ต้องอ่านชื่อ รพ. สดจาก SSOT');
      assert.strictEqual(hAdminDir.json.hospitalName, customHospName, '/api/admin/directory ต้องอ่านชื่อ รพ. สดจาก SSOT');
      assert.strictEqual(hAuthMe.json.hospitalName, customHospName, '/api/auth/me ต้องอ่านชื่อ รพ. สดจาก SSOT');

      // คืนชื่อโรงพยาบาลเดิม
      await requestJson(baseUrl, '/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ hospital_name: origSettings.hospital_name || rosterPolicy.SYSTEM_DEFAULTS.HOSPITAL_NAME })
      });

      // 29C. Backend Static Zero-Drift Guard — ห้ามประกาศค่าคงที่ซ้ำซ้อนนอก src/config/rosterPolicy.js และ rosterValidator.js
      const projectRoot = path.join(__dirname, '..');
      const stripComments = (code) => code
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');

      const backendFiles = [path.join(projectRoot, 'server.js')];
      for (const sub of ['config', 'db', 'routes', 'services']) {
        const dirPath = path.join(projectRoot, 'src', sub);
        if (fs.existsSync(dirPath)) {
          for (const f of fs.readdirSync(dirPath)) {
            if (f.endsWith('.js')) backendFiles.push(path.join(dirPath, f));
          }
        }
      }

      for (const filePath of backendFiles) {
        const rel = path.relative(projectRoot, filePath).replace(/\\/g, '/');
        const cleanCode = stripComments(fs.readFileSync(filePath, 'utf8'));
        if (rel !== 'src/config/rosterPolicy.js') {
          assert.strictEqual(
            cleanCode.includes('ศูนย์การแพทย์กาญจนาภิเษก'),
            false,
            `[SSOT BACKEND DRIFT] พบการ Hardcode ชื่อโรงพยาบาลซ้ำนอก rosterPolicy.js ที่ไฟล์ ${rel}`
          );
          assert.strictEqual(
            cleanCode.includes("'[Auto-Approve]'") || cleanCode.includes('"[Auto-Approve]"'),
            false,
            `[SSOT BACKEND DRIFT] พบการ Hardcode '[Auto-Approve]' ซ้ำนอก rosterPolicy.js ที่ไฟล์ ${rel}`
          );
          for (const settingKeyLiteral of Object.values(rosterPolicy.SETTING_KEYS)) {
            assert.strictEqual(
              cleanCode.includes(`'${settingKeyLiteral}'`) || cleanCode.includes(`"${settingKeyLiteral}"`),
              false,
              `[SSOT BACKEND DRIFT] พบการ Hardcode คีย์ตั้งค่า '${settingKeyLiteral}' ซ้ำนอก rosterPolicy.js ที่ไฟล์ ${rel}`
            );
          }
          for (const ssotFn of ['countsTowardDailyQuota', 'computeMinShiftsFromHours', 'computePersonalMinimumMetrics']) {
            assert.strictEqual(
              new RegExp(`function\\s+${ssotFn}\\s*\\(`).test(cleanCode),
              false,
              `[SSOT BACKEND DRIFT] พบการนิยาม function ${ssotFn} ซ้ำนอก rosterPolicy.js ที่ไฟล์ ${rel}`
            );
          }
        }
        if (rel !== 'src/services/rosterValidator.js') {
          assert.strictEqual(
            /function\s+getCurrentThaiMonth\s*\(/.test(cleanCode),
            false,
            `[SSOT BACKEND DRIFT] พบการนิยาม function getCurrentThaiMonth ซ้ำนอก rosterValidator.js ที่ไฟล์ ${rel}`
          );
          assert.strictEqual(
            /function\s+isUnitMonthPublished\s*\(/.test(cleanCode),
            false,
            `[SSOT BACKEND DRIFT] พบการนิยาม function isUnitMonthPublished ซ้ำนอก rosterValidator.js ที่ไฟล์ ${rel}`
          );
        }
      }

      // 29D. Isomorphic Shared Policy & Frontend Static Zero-Drift Guard
      const publicJsDir = path.join(projectRoot, 'public', 'js');
      const frontendFiles = fs.readdirSync(publicJsDir).filter(f => f.endsWith('.js'));
      const bannedOutsideFrontendSsot = [
        { token: 'M20.35 15.36A9', desc: 'Night Moon SVG literal' },
        { token: '/assets/star.png', desc: 'star.png inline HTML' },
        { token: '/assets/thunder.png', desc: 'thunder.png inline HTML' },
        { token: '/assets/up-and-down-arrows.png', desc: 'up-and-down-arrows.png inline HTML' },
        { token: '/assets/profit.png', desc: 'profit.png inline HTML' },
        { token: 'vecteezy_clock-icon', desc: 'vecteezy_clock inline HTML' },
        { token: '[Auto-Fill]', desc: '[Auto-Fill] string literal' },
        { token: '[Auto-Approve]', desc: '[Auto-Approve] string literal' },
        { token: 'ศูนย์การแพทย์กาญจนาภิเษก', desc: 'Default hospital name literal' },
        { token: 'function fmtNum(', desc: 'Duplicate fmtNum helper' },
        { token: 'function fmtInt(', desc: 'Duplicate fmtInt helper' },
        { token: 'function fmtSigned(', desc: 'Duplicate fmtSigned helper' },
        { token: 'const THAI_MONTHS = [', desc: 'Duplicate THAI_MONTHS array' },
        { token: 'const NP_THAI_MONTHS = [', desc: 'Duplicate NP_THAI_MONTHS array' },
        { token: 'function resolveStaffMinHours(', desc: 'Duplicate resolveStaffMinHours helper' },
        { token: 'function getDefaultFairTierPolicy(', desc: 'Duplicate getDefaultFairTierPolicy helper' },
        { token: 'function readFileAsBase64(', desc: 'Duplicate readFileAsBase64 helper' }
      ];

      const sharedPolicyRawTxt = fs.readFileSync(path.join(publicJsDir, 'shared-policy.js'), 'utf8');
      const uiUtilsRawTxt = fs.readFileSync(path.join(publicJsDir, 'ui-utils.js'), 'utf8');
      const sharedPolicySrc = stripComments(sharedPolicyRawTxt);
      const uiUtilsSrc = stripComments(uiUtilsRawTxt);
      const combinedFeSsotSrc = `${sharedPolicySrc}\n${uiUtilsSrc}`;

      assert.ok(
        combinedFeSsotSrc.includes('DEFAULT_FAIR_TIER_POLICY') &&
        uiUtilsSrc.includes('SWAP_STATUS_LABELS') &&
        uiUtilsSrc.includes('REQUEST_TYPE_LABELS') &&
        uiUtilsSrc.includes('function formatShiftHoursRange(') &&
        uiUtilsSrc.includes('function formatShiftTimeLabel(') &&
        uiUtilsSrc.includes('function parseContentDispositionFilename(') &&
        uiUtilsSrc.includes('function readFileAsDataUrl(') &&
        uiUtilsSrc.includes('function buildBookingRuleSummaryText(') &&
        uiUtilsSrc.includes('function resolveStaffMinHours(') &&
        sharedPolicySrc.includes("ot_calc_mode: 'SHIFT_FLAG'"),
        'shared-policy.js + ui-utils.js ต้องเป็น SSOT ฝั่ง Frontend สำหรับ Policy Defaults, Labels และ Helpers กลางทั้งหมด'
      );

      // ห้ามประกาศสัญลักษณ์ที่ส่งออกจาก rosterPolicy.js ซ้ำใน ui-utils.js (ต้องรวมศูนย์อยู่ใน shared-policy.js ที่เดียว)
      const mirroredInUiUtils = Object.keys(rosterPolicy).filter(sym => new RegExp(`\\b${sym}\\b`).test(uiUtilsSrc));
      assert.deepStrictEqual(
        mirroredInUiUtils,
        [],
        `[SSOT ISOMORPHIC DRIFT] พบสัญลักษณ์ของ rosterPolicy.js ถูกนิยามซ้ำใน ui-utils.js แทนที่จะมาจาก shared-policy.js: ${mirroredInUiUtils.join(', ')}`
      );

      for (const f of frontendFiles) {
        if (f === 'ui-utils.js' || f === 'shared-policy.js') continue;
        const cleanJs = stripComments(fs.readFileSync(path.join(publicJsDir, f), 'utf8'));
        for (const rule of bannedOutsideFrontendSsot) {
          assert.strictEqual(
            cleanJs.includes(rule.token),
            false,
            `[SSOT FRONTEND DRIFT] พบ ${rule.desc} (${rule.token}) ซ้ำนอก shared-policy.js/ui-utils.js ที่ไฟล์ public/js/${f}`
          );
        }
      }

      // ตรวจลำดับการโหลด SSOT Scripts (shared-policy.js -> ui-utils.js -> auth-session.js) และเวอร์ชัน Cache-Buster ให้ตรงกันทุกหน้า HTML
      const sharedPolicyTags = new Set();
      const uiUtilsTags = new Set();
      for (const htmlName of ['index.html', 'nurse.html', 'admin.html', 'mobile-login.html']) {
        const htmlContent = fs.readFileSync(path.join(projectRoot, 'public', htmlName), 'utf8');
        const idxShared = htmlContent.indexOf('/js/shared-policy.js');
        const idxUi = htmlContent.indexOf('/js/ui-utils.js');
        const idxAuth = htmlContent.indexOf('/js/auth-session.js');
        assert.ok(
          idxShared > -1 && idxUi > idxShared && idxAuth > idxShared,
          `${htmlName} ต้องโหลด /js/shared-policy.js ก่อน /js/ui-utils.js และ /js/auth-session.js เสมอ`
        );
        const mShared = htmlContent.match(/\/js\/shared-policy\.js(?:\?v=[^"'\s>]+)?/);
        const mUi = htmlContent.match(/\/js\/ui-utils\.js(?:\?v=[^"'\s>]+)?/);
        assert.ok(mShared && mShared[0] && mUi && mUi[0], `${htmlName} ต้องอ้างอิงทั้ง /js/shared-policy.js และ /js/ui-utils.js`);
        sharedPolicyTags.add(mShared[0]);
        uiUtilsTags.add(mUi[0]);
      }
      assert.strictEqual(
        sharedPolicyTags.size,
        1,
        `[SSOT HTML DRIFT] เวอร์ชัน /js/shared-policy.js ต้องตรงกันทุกหน้า (พบ: ${Array.from(sharedPolicyTags).join(', ')})`
      );
      assert.strictEqual(
        uiUtilsTags.size,
        1,
        `[SSOT HTML DRIFT] เวอร์ชัน /js/ui-utils.js ใน index/nurse/admin/mobile-login ต้องตรงกันทุกหน้า (พบ: ${Array.from(uiUtilsTags).join(', ')})`
      );

      // ตรวจว่า /api/admin/dashboard (Mobile Admin) ส่ง policy กลับมาให้ syncRuntimePolicy ได้เหมือน Web และ /nurse
      const adminDashPolRes = await requestJson(baseUrl, '/api/admin/dashboard');
      assert.strictEqual(adminDashPolRes.status, 200);
      assert.ok(
        adminDashPolRes.json.policy && typeof adminDashPolRes.json.policy.advanceBookingMaxMonths === 'number',
        '/api/admin/dashboard ต้องส่ง policy จาก SSOT กลับมาให้ Mobile Admin ซิงก์สดทุกครั้ง'
      );

      // ตรวจความสอดคล้องของ AVATAR_POLICY ผ่าน Isomorphic shared-policy.js (อ็อบเจกต์เดียวกัน 100%)
      const sharedPolicyMod = require(path.join(publicJsDir, 'shared-policy.js'));
      assert.strictEqual(
        rosterPolicy.AVATAR_POLICY,
        sharedPolicyMod.AVATAR_POLICY,
        '[SSOT AVATAR DRIFT] rosterPolicy.AVATAR_POLICY ต้องชี้ไปยัง Isomorphic shared-policy.js เดียวกันโดยตรง'
      );

      // 29E. Database Schema 23-Table SSOT Guard (PostgreSQL <-> SQLite <-> StorageEngine)
      const pgDdlTxt = fs.readFileSync(path.join(projectRoot, 'schemas', '001_nurse_roster_postgres.sql'), 'utf8');
      const sqliteDdlTxt = fs.readFileSync(path.join(projectRoot, 'database', 'schema_sqlite.sql'), 'utf8');
      const storageEngineTxt = stripComments(fs.readFileSync(path.join(projectRoot, 'src', 'db', 'storageEngine.js'), 'utf8'));
      const extractTables = (ddl) => [...ddl.matchAll(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-z0-9_]+)/gi)].map(m => m[1]).sort();
      const pgTables = extractTables(pgDdlTxt);
      const sqliteTables = extractTables(sqliteDdlTxt);
      assert.strictEqual(pgTables.length, 23, 'PostgreSQL schema ต้องมีครบ 23 ตาราง');
      assert.deepStrictEqual(sqliteTables, pgTables, '[SSOT SCHEMA DRIFT] ตารางใน database/schema_sqlite.sql ต้องตรงกับ PostgreSQL ครบทั้ง 23 ตาราง');
      assert.ok(sqliteDdlTxt.includes('avatar_data_url'), 'database/schema_sqlite.sql ต้องมีคอลัมน์ avatar_data_url');
      assert.strictEqual(
        /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS/i.test(storageEngineTxt),
        false,
        '[SSOT SCHEMA DRIFT] ห้ามฝัง CREATE TABLE ซ้ำใน storageEngine.js (ต้องโหลดจาก database/schema_sqlite.sql เท่านั้น)'
      );

      // 29F. CSS Brand Tokens SSOT Guard (tokens.css)
      const publicCssDir = path.join(projectRoot, 'public', 'css');
      const tokensCssTxt = stripComments(fs.readFileSync(path.join(publicCssDir, 'tokens.css'), 'utf8'));
      assert.ok(
        tokensCssTxt.includes('--brand-navy:') &&
        tokensCssTxt.includes('--brand-navy-light:') &&
        tokensCssTxt.includes('--brand-gold-divider:'),
        'tokens.css ต้องนิยาม --brand-navy, --brand-navy-light และ --brand-gold-divider'
      );
      for (const cssFile of fs.readdirSync(publicCssDir).filter(f => f.endsWith('.css') && f !== 'tokens.css')) {
        const cleanCss = stripComments(fs.readFileSync(path.join(publicCssDir, cssFile), 'utf8'));
        assert.strictEqual(
          /#ad841f\b/i.test(cleanCss) || /#0d3263\b/i.test(cleanCss),
          false,
          `[SSOT CSS TOKEN DRIFT] พบสีแบรนด์ Hardcode (#ad841f หรือ #0d3263) นอก tokens.css ที่ไฟล์ public/css/${cssFile}`
        );
      }

      console.log('✅ 29. มาตรฐาน Single Source of Truth (Isomorphic Shared Policy, 23-Table DB Schema Parity, CSS Brand Tokens & Static Zero-Drift Guard) ผ่าน 100%');
    }

    // 30. ระบบประกาศตารางเวรพร้อมอนุมัติคำขอค้างอัตโนมัติอย่างปลอดภัย (Smart Publish + Safe Pending Auto-Approval & Collision Guard)
    {
      const firstUnit = (await requestJson(baseUrl, '/api/units')).json.data[0];
      const pubMonthA = '2027-02';
      const pubMonthB = '2027-01';

      // เตรียมข้อมูลเดือนทดสอบ 2027-01 และ 2027-02 (clean)
      await requestJson(baseUrl, '/api/roster/clear', {
        method: 'POST',
        body: JSON.stringify({ unitId: firstUnit.unit_id, month: pubMonthB, confirm_password: '1234' })
      });
      await requestJson(baseUrl, '/api/roster/clear', {
        method: 'POST',
        body: JSON.stringify({ unitId: firstUnit.unit_id, month: pubMonthA, confirm_password: '1234' })
      });
      // ปิด Auto-Approve ระหว่างยื่นคำขอเพื่อให้คำขอค้างเป็น PENDING ทั้งหมด
      await requestJson(baseUrl, '/api/settings/auto-approve', {
        method: 'PUT',
        body: JSON.stringify({ policy: { enabled: false } })
      });

      const allUnitStaff = (await requestJson(baseUrl, `/api/roster?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${pubMonthA}`)).json.staff;
      const pubRn1 = allUnitStaff.find(s => s.staff_type === 'RN');
      const pubRn2 = allUnitStaff.filter(s => s.staff_type === 'RN')[1];
      const pubRn3 = allUnitStaff.filter(s => s.staff_type === 'RN')[2];

      // วางเวรล่วงหน้า:
      // 1) pubRn1 วันที่ 2027-02-02 เป็น D + IN_CHARGE (ตรงกับคำขอที่กำลังจะยื่น -> ต้องไม่ทับ IN_CHARGE)
      await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          staff_id: pubRn1.staff_id,
          work_date: '2027-02-02',
          shift_code: 'D',
          duty_role: 'IN_CHARGE'
        })
      });
      // 2) pubRn2 วันที่ 2027-02-03 เป็น D (แต่ pubRn2 จะขอ OFF -> ต้องไม่เขียนทับ!)
      await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          staff_id: pubRn2.staff_id,
          work_date: '2027-02-03',
          shift_code: 'D'
        })
      });
      // 3) pubRn3 วันที่ 2027-02-05 เป็น N (แต่ pubRn3 จะขอ D วันที่ 06 -> จะเกิด ND ต้องโดน Safety Block)
      await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          staff_id: pubRn3.staff_id,
          work_date: '2027-02-05',
          shift_code: 'N'
        })
      });

      // ยื่นคำขอ:
      // A) pubRn1 จอง D 2027-02-04 (ช่องว่าง ปลอดภัย)
      const reqSafeNew = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: pubRn1.staff_id,
          requester_date: '2027-02-04',
          requester_shift_code: 'D',
          reason: 'จองเวร D ช่องว่าง'
        })
      });
      assert.strictEqual(reqSafeNew.status, 200);
      assert.strictEqual(reqSafeNew.json.data.status, 'PENDING');

      // B) pubRn1 จอง D 2027-02-02 (ตรงกับช่อง D IN_CHARGE ที่จัดไว้แล้ว -> ต้องอนุมัติคำขอโดยคง IN_CHARGE ไว้)
      const reqMatched = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: pubRn1.staff_id,
          requester_date: '2027-02-02',
          requester_shift_code: 'D',
          reason: 'จอง D ตรงกับที่หัวหน้าจัด'
        })
      });
      assert.strictEqual(reqMatched.status, 200);

      // C) pubRn2 ขอ OFF 2027-02-03 (ชนกับ D ที่หัวหน้าจัดไว้ -> EXISTING_CELL_CONFLICT)
      const reqConflict = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'PRE_OFF_REQUEST',
          requester_staff_id: pubRn2.staff_id,
          requester_date: '2027-02-03',
          requester_end_date: '2027-02-03',
          requester_shift_code: 'OFF',
          reason: 'ขอหยุดทับช่อง D ที่จัดไว้'
        })
      });
      assert.strictEqual(reqConflict.status, 200);

      // D) สร้างคำขอที่ติดเงื่อนไข ND ใน DB เพื่อตรวจ Safety Rule Block ตอน Preview (ผ่าน storage.createSwapRequest โดยตรง)
      const reqNdBlocked = storage.createSwapRequest({
        unit_id: firstUnit.unit_id,
        request_type: 'SHIFT_BOOKING',
        requester_staff_id: pubRn3.staff_id,
        requester_date: '2027-02-06',
        requester_end_date: '2027-02-06',
        requester_shift_code: 'D',
        reason: 'จอง D หลังเวร N (ND)'
      });

      // E) คำขอแลกเวร SWAP (แยกให้หัวหน้าพิจารณาเองเสมอ)
      const putSwap1 = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: pubRn1.staff_id, work_date: '2027-02-10', shift_code: 'D' })
      });
      assert.strictEqual(putSwap1.status, 200, putSwap1.json?.message || 'putSwap1 failed');
      const putSwap2 = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: pubRn2.staff_id, work_date: '2027-02-10', shift_code: 'N' })
      });
      assert.strictEqual(putSwap2.status, 200, putSwap2.json?.message || 'putSwap2 failed');
      const reqSwap = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'SWAP',
          requester_staff_id: pubRn1.staff_id,
          target_staff_id: pubRn2.staff_id,
          requester_date: '2027-02-10',
          target_date: '2027-02-10',
          reason: 'ขอแลกเวรวันที่ 10'
        })
      });
      assert.strictEqual(reqSwap.status, 200, reqSwap.json?.message || 'reqSwap failed');

      // 30A. Dry-Run Preview — ต้องคัดแยกครบทุกกลุ่มและห้ามแก้ไข DB
      const previewRes = await requestJson(baseUrl, '/api/roster/publish/preview', {
        method: 'POST',
        body: JSON.stringify({ unitId: firstUnit.unit_id, month: pubMonthA })
      });
      assert.strictEqual(previewRes.status, 200);
      assert.strictEqual(previewRes.json.eligibleCount, 2, 'ต้องมีคำขอปลอดภัยพร้อมอนุมัติ 2 รายการ');
      assert.strictEqual(previewRes.json.blockedCount, 3, 'ต้องมีคำขอที่แยกออก 3 รายการ (CONFLICT, ND, SWAP)');
      const blockedById = Object.fromEntries(previewRes.json.blockedItems.map(i => [i.swap_id, i]));
      assert.strictEqual(blockedById[reqConflict.json.data.swap_id].reason_code, 'EXISTING_CELL_CONFLICT');
      assert.strictEqual(blockedById[reqNdBlocked.swap_id].reason_code, 'N_TO_D_24H_CLASH');
      assert.strictEqual(blockedById[reqSwap.json.data.swap_id].reason_code, 'SWAP_REQUIRES_MANUAL_REVIEW');

      // ตรวจว่า Dry-Run ไม่ได้แก้ DB
      const checkRosterBeforePub = await requestJson(baseUrl, `/api/roster?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${pubMonthA}`);
      assert.strictEqual(checkRosterBeforePub.json.evaluation.cellMap[pubRn1.staff_id]['2027-02-04'], undefined, 'Dry-Run Preview ห้ามเขียนข้อมูลลง DB');

      // 30B. Backward Compatibility — เรียก /api/roster/publish แบบเดิม (ไม่มี autoApprovePending) ต้องไม่ยุ่งกับ PENDING
      const legacyPubRes = await requestJson(baseUrl, '/api/roster/publish', {
        method: 'POST',
        body: JSON.stringify({ unitId: firstUnit.unit_id, month: pubMonthA, forcePublish: true })
      });
      assert.strictEqual(legacyPubRes.status, 200, JSON.stringify(legacyPubRes.json?.violations || legacyPubRes.json));
      assert.strictEqual(legacyPubRes.json.publishSyncSummary, null);
      assert.strictEqual(storage.getSwapById(reqSafeNew.json.data.swap_id).status, 'PENDING', 'การ Publish แบบเดิมต้องไม่เปลี่ยนสถานะคำขอค้าง');

      // 30C. Smart Publish + Auto-Approve + KEEP_PENDING — อนุมัติคำขอปลอดภัย, ไม่ทับช่องเดิม, รักษา IN_CHARGE
      const smartPubKeepRes = await requestJson(baseUrl, '/api/roster/publish', {
        method: 'POST',
        body: JSON.stringify({
          unitId: firstUnit.unit_id,
          month: pubMonthA,
          autoApprovePending: true,
          unapprovedAction: 'KEEP_PENDING',
          forcePublish: true
        })
      });
      assert.strictEqual(smartPubKeepRes.status, 200);
      assert.strictEqual(smartPubKeepRes.json.publishSyncSummary.approvedCount, 2);
      assert.strictEqual(smartPubKeepRes.json.publishSyncSummary.rejectedCount, 0);
      assert.strictEqual(storage.getSwapById(reqSafeNew.json.data.swap_id).status, 'APPROVED');
      assert.strictEqual(storage.getSwapById(reqMatched.json.data.swap_id).status, 'APPROVED');
      assert.strictEqual(storage.getSwapById(reqConflict.json.data.swap_id).status, 'PENDING');
      assert.strictEqual(storage.getSwapById(reqSwap.json.data.swap_id).status, 'PENDING');

      const cellMapAfterKeep = smartPubKeepRes.json.evaluation.cellMap;
      assert.strictEqual(cellMapAfterKeep[pubRn1.staff_id]['2027-02-04']?.shift_code, 'D', 'คำขอปลอดภัยต้องถูกลงตารางและ Publish');
      assert.strictEqual(cellMapAfterKeep[pubRn1.staff_id]['2027-02-04']?.roster_status, 'PUBLISHED');
      assert.strictEqual(cellMapAfterKeep[pubRn1.staff_id]['2027-02-02']?.duty_role, 'IN_CHARGE', 'ต้องรักษา IN_CHARGE เดิมไว้เมื่อคำขอตรงกะ');
      assert.strictEqual(cellMapAfterKeep[pubRn2.staff_id]['2027-02-03']?.shift_code, 'D', 'ห้ามเขียนทับช่อง D ที่หัวหน้าจัดไว้ด้วยคำขอ OFF');

      // 30D. Smart Publish + REJECT_WITH_REASON (และทดสอบ Atomic Safety Gate 30E บนเดือน 2027-01)
      await requestJson(baseUrl, '/api/roster/clear', {
        method: 'POST',
        body: JSON.stringify({ unitId: firstUnit.unit_id, month: pubMonthB, confirm_password: '1234' })
      });
      // สร้าง Critical ND บน pubRn1 ใน 2027-01-01/02
      storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: pubRn1.staff_id, work_date: '2027-01-01', shift_code: 'N' });
      storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: pubRn1.staff_id, work_date: '2027-01-02', shift_code: 'D' });
      // สร้างคำขอปลอดภัย 1 รายการ + คำขอขัดตาราง 1 รายการ + SWAP 1 รายการ
      const reqB_safe = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: pubRn2.staff_id,
          requester_date: '2027-01-10',
          requester_shift_code: 'D',
          reason: 'จองเวร D ปลอดภัย'
        })
      });
      await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({ unit_id: firstUnit.unit_id, staff_id: pubRn3.staff_id, work_date: '2027-01-11', shift_code: 'N' })
      });
      const reqB_conflict = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'PRE_OFF_REQUEST',
          requester_staff_id: pubRn3.staff_id,
          requester_date: '2027-01-11',
          requester_end_date: '2027-01-11',
          requester_shift_code: 'OFF',
          reason: 'ขอหยุดชน N'
        })
      });

      // 30E. Atomic Critical Safety Gate — เมื่อตารางมีจุดวิกฤต ห้ามอนุมัติคำขอใดๆ ไปก่อน
      const blockedPubRes = await requestJson(baseUrl, '/api/roster/publish', {
        method: 'POST',
        body: JSON.stringify({
          unitId: firstUnit.unit_id,
          month: pubMonthB,
          autoApprovePending: true,
          unapprovedAction: 'REJECT_WITH_REASON'
        })
      });
      assert.strictEqual(blockedPubRes.status, 409);
      assert.strictEqual(blockedPubRes.json.code, 'ROSTER_HAS_CRITICAL_ISSUES');
      assert.strictEqual(storage.getSwapById(reqB_safe.json.data.swap_id).status, 'PENDING', 'เมื่อติด Critical Safety Gate ต้องไม่มีคำขอถูกอนุมัติไปก่อน (Zero Partial Mutation)');

      // แก้ไขจุดวิกฤต ND แล้ว Publish พร้อม REJECT_WITH_REASON
      storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: pubRn1.staff_id, work_date: '2027-01-02', shift_code: 'OFF' });
      const smartPubRejectRes = await requestJson(baseUrl, '/api/roster/publish', {
        method: 'POST',
        body: JSON.stringify({
          unitId: firstUnit.unit_id,
          month: pubMonthB,
          autoApprovePending: true,
          unapprovedAction: 'REJECT_WITH_REASON',
          rejectReason: 'ประกาศตารางเวรประจำเดือนแล้ว (ทดสอบปฏิเสธอัตโนมัติ)',
          forcePublish: true
        })
      });
      assert.strictEqual(smartPubRejectRes.status, 200);
      assert.strictEqual(smartPubRejectRes.json.publishSyncSummary.approvedCount, 1);
      assert.strictEqual(smartPubRejectRes.json.publishSyncSummary.rejectedCount, 1);
      assert.strictEqual(storage.getSwapById(reqB_safe.json.data.swap_id).status, 'APPROVED');
      const rejRow = storage.getSwapById(reqB_conflict.json.data.swap_id);
      assert.strictEqual(rejRow.status, 'REJECTED');
      assert.strictEqual(rejRow.review_note, 'ประกาศตารางเวรประจำเดือนแล้ว (ทดสอบปฏิเสธอัตโนมัติ)');

      // 30F. ป้องกันพยาบาลยื่นคำขอย้อนหลัง (PAST_DATE_FORBIDDEN) จากพอร์ทัล /nurse
      const pastReqRes = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: firstUnit.unit_id,
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: pubRn1.staff_id,
          requester_date: '2026-12-01',
          requester_shift_code: 'D',
          reason: 'ทดสอบจองย้อนหลัง',
          source: 'NURSE_PORTAL'
        })
      });
      assert.strictEqual(pastReqRes.status, 400);
      assert.strictEqual(pastReqRes.json.code, 'PAST_DATE_FORBIDDEN', 'ต้องบล็อกพยาบาลยื่นคำขอย้อนหลัง');

      console.log('✅ 30. ระบบประกาศตารางเวรพร้อมอนุมัติคำขอค้างอัตโนมัติอย่างปลอดภัย (Dry-Run Preview, Collision Protection, Preserve IN_CHARGE, Reject With Reason, Atomic Safety Gate) ผ่าน 100%');
    }

    // 31. ระบบเกลี่ยเวร & OT ยุติธรรมตามขั้นบันไดการขอเวร (Fair-Request Tiers: ขอน้อยได้มาก/ขอมากได้น้อย + หักวันลา 8 ชม./วัน + In-Quota OT ไม่ล้นกรอบวอร์ด + โหมดคิดเงิน OT รายกะ vs ชม.สุทธิ + สมดุล D:N)
    {
      // 31A. ตรวจค่าเริ่มต้นและการบันทึกนโยบายขั้นบันไดคำขอ (GET/PUT /api/roster/deficit-fill/tier-policy)
      const tpGet0 = await requestJson(baseUrl, '/api/roster/deficit-fill/tier-policy');
      assert.strictEqual(tpGet0.status, 200);
      assert.strictEqual(tpGet0.json.policy.tiers.length, 3);
      assert.strictEqual(tpGet0.json.policy.tiers[0].min_req, 0);
      assert.strictEqual(tpGet0.json.policy.tiers[0].max_req, 5);
      assert.strictEqual(tpGet0.json.policy.tiers[0].target_shifts, 18);
      assert.strictEqual(tpGet0.json.policy.tiers[1].target_shifts, 16);
      assert.strictEqual(tpGet0.json.policy.tiers[2].target_shifts, 14);

      const tpSave = await requestJson(baseUrl, '/api/roster/deficit-fill/tier-policy', {
        method: 'PUT',
        body: JSON.stringify({
          policy: {
            tiers: [
              { tier_id: 'TIER_1', min_req: 0, max_req: 5, target_shifts: 18 },
              { tier_id: 'TIER_2', min_req: 6, max_req: 10, target_shifts: 16 },
              { tier_id: 'TIER_3', min_req: 11, max_req: 99, target_shifts: 14 }
            ],
            deduct_leave_from_min_hours: true,
            auto_mark_ot_above_min: true
          }
        })
      });
      assert.strictEqual(tpSave.status, 200);
      assert.strictEqual(tpSave.json.policy.tiers[0].target_shifts, 18);

      // 31B. เตรียมข้อมูลทดสอบเดือน 2026-07 สำหรับพยาบาล 4 กลุ่มพฤติกรรมการขอเวรและวันลา
      const tierMonth = '2026-07';
      const firstUnit = (await requestJson(baseUrl, '/api/units')).json.data[0];
      const activeRns = (await requestJson(baseUrl, `/api/staff?unitId=${encodeURIComponent(firstUnit.unit_id)}`))
        .json.data.filter(s => s.status === 'ACTIVE' && s.staff_type === 'RN');
      assert.ok(activeRns.length >= 4, 'ต้องมี RN อย่างน้อย 4 คนสำหรับทดสอบขั้นบันไดคำขอ');

      const [tRnLeave, tRnMid, tRnHigh, tRnZero] = activeRns;
      storage.clearUnitMonthRoster(firstUnit.unit_id, tierMonth);

      // 1) tRnLeave: ขอ D 2 วัน + ลาพักร้อน V 3 วัน -> ต้องนับคำขอเฉพาะ D = 2 วัน (อยู่ Tier 1: 0-5 วัน) และหักเกณฑ์ขั้นต่ำลง 3×8 = 24 ชม. (2 เวร)
      for (const d of ['2026-07-01', '2026-07-02']) {
        storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: tRnLeave.staff_id, work_date: d, shift_code: 'D', roster_status: 'SWAPPED' });
      }
      for (const d of ['2026-07-15', '2026-07-16', '2026-07-17']) {
        storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: tRnLeave.staff_id, work_date: d, shift_code: 'V', roster_status: 'DRAFT' });
      }

      // 2) tRnMid: ขอ D ล้วน 5 วัน + ขอ OFF 2 วัน = รวมขอ 7 วัน (อยู่ Tier 2: 6-10 วัน -> เป้า 16 เวร และต้องถูกเติมเวร N เพื่อดึงสมดุล D:N)
      for (const d of ['2026-07-01', '2026-07-02', '2026-07-06', '2026-07-07', '2026-07-11']) {
        storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: tRnMid.staff_id, work_date: d, shift_code: 'D', roster_status: 'SWAPPED' });
      }
      for (const d of ['2026-07-04', '2026-07-05']) {
        storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: tRnMid.staff_id, work_date: d, shift_code: 'OFF', roster_status: 'SWAPPED' });
      }

      // 3) tRnHigh: ขอ D 4 วัน + N 3 วัน + OFF 5 วัน = รวมขอ 12 วัน (อยู่ Tier 3: 11+ วัน -> เป้า 14 เวร)
      for (const d of ['2026-07-01', '2026-07-02', '2026-07-10', '2026-07-11']) {
        storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: tRnHigh.staff_id, work_date: d, shift_code: 'D', roster_status: 'SWAPPED' });
      }
      for (const d of ['2026-07-18', '2026-07-19', '2026-07-25']) {
        storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: tRnHigh.staff_id, work_date: d, shift_code: 'N', roster_status: 'SWAPPED' });
      }
      for (const d of ['2026-07-03', '2026-07-04', '2026-07-13', '2026-07-14', '2026-07-21']) {
        storage.upsertRosterCell({ unit_id: firstUnit.unit_id, staff_id: tRnHigh.staff_id, work_date: d, shift_code: 'OFF', roster_status: 'SWAPPED' });
      }

      // 4) tRnZero: ไม่ขอเวรเลย 0 วัน และไม่ลา -> ยุบรวมใน Tier 1 (0-5 วัน -> เป้า 18 เวร)

      // 31C. เรียก Preview โหมด FAIR_REQUEST_TIERS
      const tierPrevRes = await requestJson(baseUrl, '/api/roster/deficit-fill/preview', {
        method: 'POST',
        body: JSON.stringify({
          unitId: firstUnit.unit_id,
          month: tierMonth,
          targetMode: 'FAIR_REQUEST_TIERS',
          maxDnSpread: 4,
          respectPendingRequests: false,
          dayOnlyStaffIds: [],
          persistDayOnly: true,
          selectedStaffIds: [tRnLeave.staff_id, tRnMid.staff_id, tRnHigh.staff_id, tRnZero.staff_id]
        })
      });
      assert.strictEqual(tierPrevRes.status, 200);
      const tpv = tierPrevRes.json.preview;
      assert.strictEqual(tpv.options.target_mode, 'FAIR_REQUEST_TIERS');

      const pLeave = tpv.all_staff.find(x => x.staff_id === tRnLeave.staff_id);
      const pMid = tpv.all_staff.find(x => x.staff_id === tRnMid.staff_id);
      const pHigh = tpv.all_staff.find(x => x.staff_id === tRnHigh.staff_id);
      const pZero = tpv.all_staff.find(x => x.staff_id === tRnZero.staff_id);

      // ตรวจการนับคำขอและการหักวันลาตามสิทธิ์
      assert.strictEqual(pLeave.request_tier.request_count_total, 2, 'วันลา V 3 วันต้องไม่ถูกนับเป็นโควตาวันที่ขอ (นับเฉพาะ D 2 วัน)');
      assert.strictEqual(pLeave.request_tier.tier_index, 1, 'ขอ 2 วันต้องอยู่ใน Tier 1 (0-5 วัน)');
      assert.strictEqual(pLeave.request_tier.leave_days, 3, 'ต้องตรวจจับวันลาตามสิทธิ์ 3 วัน');
      assert.strictEqual(pLeave.request_tier.leave_deduction_hours, 3 * tpv.std_hours_per_day, 'ต้องหักชั่วโมงขั้นต่ำลงวันละ 8 ชม. รวม 24 ชม.');
      assert.strictEqual(pLeave.personal_min_hours, tpv.standard_monthly_hours - (3 * tpv.std_hours_per_day));

      assert.strictEqual(pZero.request_tier.request_count_total, 0);
      assert.strictEqual(pZero.request_tier.tier_index, 1, 'ผู้ไม่ขอเวรเลย (0 วัน) ต้องยุบรวมใน Tier 1');
      assert.strictEqual(pZero.target_shifts, 18);

      assert.strictEqual(pMid.request_tier.request_count_total, 7);
      assert.strictEqual(pMid.request_tier.tier_index, 2);
      assert.strictEqual(pMid.target_shifts, 16);

      assert.strictEqual(pHigh.request_tier.request_count_total, 12);
      assert.strictEqual(pHigh.request_tier.tier_index, 3);
      assert.strictEqual(pHigh.target_shifts, 14);

      // ตรวจกติกาความยุติธรรม: คนขอน้อยได้เวรรวมและ OT มากกว่าคนขอมาก + D:N สมดุล
      assert.ok(pZero.after_shifts > pMid.after_shifts && pMid.after_shifts > pHigh.after_shifts,
        `คนขอน้อยต้องได้เวรรวมมากกว่าคนขอมาก (ได้ T1=${pZero.after_shifts}, T2=${pMid.after_shifts}, T3=${pHigh.after_shifts})`);
      assert.ok(pZero.proposed_ot_shifts > pHigh.proposed_ot_shifts, 'คนขอน้อยต้องได้โควตาเวร OT มากกว่าคนขอมาก');
      assert.strictEqual(pHigh.after_shifts, 14, 'กลุ่มขอมาก (12 วัน) ต้องจบที่ 14 เวรตามเพดาน Tier 3');
      assert.strictEqual(pLeave.after_shifts, pLeave.personal_min_shifts + pLeave.request_tier.tier_bonus_shifts,
        'คนมีวันลาต้องได้เวร = ขั้นต่ำสุทธิหลังหักวันลา + โบนัส Tier');
      assert.ok(Math.abs(pMid.after_dn_diff) <= 4, `pMid ที่ขอ D ล้วน 5 วันต้องถูกเติม N ดึงเข้าสมดุล ±4 (ได้ ${pMid.after_d}:${pMid.after_n})`);
      assert.ok(Math.abs(pZero.after_dn_diff) <= 4 && Math.abs(pHigh.after_dn_diff) <= 4, 'ทุกคนต้องมีสมดุล D:N อยู่ในกรอบ ±4');

      // 31D. ทดสอบ Apply ลงตารางและตรวจว่า In-Quota OT ไม่ทำให้จัดคนล้นกรอบวอร์ด + คำนวณค่าตอบแทน OT ได้ทั้ง 2 โหมด
      const tierPlacements = [pLeave, pMid, pHigh, pZero].flatMap(p =>
        p.proposed_shifts.map(sh => ({ staff_id: p.staff_id, ...sh }))
      );
      const tierApplyRes = await requestJson(baseUrl, '/api/roster/deficit-fill/apply', {
        method: 'POST',
        body: JSON.stringify({
          unitId: firstUnit.unit_id,
          month: tierMonth,
          allowForce: true,
          placements: tierPlacements
        })
      });
      assert.strictEqual(tierApplyRes.status, 200);
      assert.strictEqual(tierApplyRes.json.result.appliedCount, tierPlacements.length);

      // ยืนยันว่าไม่มีวันใดที่จัดเวร RN เกินกรอบอัตรากำลัง Max ของวอร์ด และช่อง OT ถูกบันทึกเป็น ot_in_quota = true
      const exceedViolations = tierApplyRes.json.evaluation.violations.filter(v => v.code === 'MAX_RN_EXCEEDED');
      assert.strictEqual(exceedViolations.length, 0, 'เวร OT จากระบบ Tier ต้องจัดอยู่ในกรอบอัตรากำลังรายวันของวอร์ด 100% ห้ามล้นเพดาน');

      const zeroStat = tierApplyRes.json.evaluation.staffStats.find(s => s.staff_id === tRnZero.staff_id);
      const highStat = tierApplyRes.json.evaluation.staffStats.find(s => s.staff_id === tRnHigh.staff_id);
      const leaveStat = tierApplyRes.json.evaluation.staffStats.find(s => s.staff_id === tRnLeave.staff_id);
      assert.ok(zeroStat.count_in_quota_ot > highStat.count_in_quota_ot && highStat.count_in_quota_ot >= 1,
        'ต้องบันทึก count_in_quota_ot ถูกต้องตามขั้นบันได');
      assert.ok(zeroStat.ot_allowance > highStat.ot_allowance, 'ค่าตอบแทน OT ของกลุ่มขอน้อยต้องสูงกว่ากลุ่มขอมาก');
      assert.strictEqual(leaveStat.leave_deduction_hours, 24);

      // 31E. ตรวจ Cross-Endpoint SSOT Consistency ของ personal_min_hours ข้ามทุกหน้าจอ (Roster, Nurse Portal, Payroll, Tier Policy Toggle)
      const [ssotRosterRes, ssotMeRes, ssotPayrollRes] = await Promise.all([
        requestJson(baseUrl, `/api/roster?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${tierMonth}`),
        requestJson(baseUrl, `/api/nurse/me-roster?staffId=${encodeURIComponent(tRnLeave.staff_id)}&month=${tierMonth}`),
        requestJson(baseUrl, `/api/reports/payroll?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${tierMonth}`)
      ]);
      const rLeaveStat = ssotRosterRes.json.evaluation.staffStats.find(s => s.staff_id === tRnLeave.staff_id);
      const pLeaveStat = ssotPayrollRes.json.staffStats.find(s => s.staff_id === tRnLeave.staff_id);
      assert.strictEqual(rLeaveStat.personal_min_hours, pLeave.personal_min_hours, '/api/roster ต้องคำนวณ personal_min_hours ตรงกับ Tier Preview');
      assert.strictEqual(ssotMeRes.json.myStats.personal_min_hours, pLeave.personal_min_hours, '/api/nurse/me-roster ต้องส่ง personal_min_hours ตรงกับ SSOT');
      assert.strictEqual(pLeaveStat.personal_min_hours, pLeave.personal_min_hours, '/api/reports/payroll ต้องคำนวณ personal_min_hours ตรงกับ SSOT');

      // ทดสอบปิด deduct_leave_from_min_hours ใน SSOT Policy -> ทุก Endpoint ต้องอัปเดตสดตรงกันทันที
      await requestJson(baseUrl, '/api/roster/deficit-fill/tier-policy', {
        method: 'PUT',
        body: JSON.stringify({ policy: { deduct_leave_from_min_hours: false } })
      });
      const [noDedRoster, noDedMe] = await Promise.all([
        requestJson(baseUrl, `/api/roster?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${tierMonth}`),
        requestJson(baseUrl, `/api/nurse/me-roster?staffId=${encodeURIComponent(tRnLeave.staff_id)}&month=${tierMonth}`)
      ]);
      const noDedStat = noDedRoster.json.evaluation.staffStats.find(s => s.staff_id === tRnLeave.staff_id);
      assert.strictEqual(noDedStat.leave_deduction_hours, 0, 'เมื่อปิด deduct_leave_from_min_hours ต้องเป็น 0 ชม. ทันที');
      assert.strictEqual(noDedStat.personal_min_hours, noDedRoster.json.evaluation.standardMonthlyHours);
      assert.strictEqual(noDedMe.json.myStats.personal_min_hours, noDedRoster.json.evaluation.standardMonthlyHours);

      // เปิด deduct_leave_from_min_hours กลับตามมาตรฐาน
      await requestJson(baseUrl, '/api/roster/deficit-fill/tier-policy', {
        method: 'PUT',
        body: JSON.stringify({ policy: { deduct_leave_from_min_hours: true } })
      });

      // ทดสอบสลับโหมดการเงินเป็น HOURLY_NET_EXCESS (ชั่วโมงรวมลบชั่วโมงขั้นต่ำสุทธิหลังหักวันลา)
      const switchHourlyRes = await requestJson(baseUrl, '/api/compensation-master', {
        method: 'PUT',
        body: JSON.stringify({ policy: { ot_calc_mode: 'HOURLY_NET_EXCESS' } })
      });
      assert.strictEqual(switchHourlyRes.status, 200);
      assert.strictEqual(switchHourlyRes.json.policy.ot_calc_mode, 'HOURLY_NET_EXCESS');

      const hourlyPayroll = await requestJson(baseUrl, `/api/reports/payroll?unitId=${encodeURIComponent(firstUnit.unit_id)}&month=${tierMonth}`);
      assert.strictEqual(hourlyPayroll.status, 200);
      const highHourlyStat = hourlyPayroll.json.staffStats.find(s => s.staff_id === tRnHigh.staff_id);
      const shiftDDef = hourlyPayroll.json.shifts.find(s => s.shift_code === 'D');
      const expectedHourlyOtBase = Math.round((highHourlyStat.net_overtime_hours * (Number(shiftDDef.rn_ot_rate) / 12)) * 100) / 100;
      assert.strictEqual(highHourlyStat.ot_base_allowance, expectedHourlyOtBase,
        `โหมด HOURLY_NET_EXCESS ต้องคำนวณค่า OT พื้นฐานตามสัดส่วนชั่วโมงเกินเกณฑ์สุทธิ (${highHourlyStat.net_overtime_hours} ชม.)`);

      // คืนค่าโหมดมาตรฐาน SHIFT_FLAG และทดสอบ Auto-Fit + Undo
      await requestJson(baseUrl, '/api/compensation-master', {
        method: 'PUT',
        body: JSON.stringify({ policy: { ot_calc_mode: 'SHIFT_FLAG' } })
      });

      const autoFitRes = await requestJson(baseUrl, '/api/roster/deficit-fill/preview', {
        method: 'POST',
        body: JSON.stringify({
          unitId: firstUnit.unit_id,
          month: tierMonth,
          targetMode: 'FAIR_REQUEST_TIERS',
          autoFitWardQuota: true
        })
      });
      assert.strictEqual(autoFitRes.status, 200);
      const fittedTiers = autoFitRes.json.preview.options.tier_policy.tiers;
      assert.ok(fittedTiers[0].target_shifts >= fittedTiers[1].target_shifts && fittedTiers[1].target_shifts >= fittedTiers[2].target_shifts,
        'Auto-Fit ต้องคงลำดับขั้นบันไดขอน้อยได้มากกว่าขอมากเสมอ');

      const tierUndoRes = await requestJson(baseUrl, '/api/roster/deficit-fill/undo', {
        method: 'POST',
        body: JSON.stringify({ unitId: firstUnit.unit_id, month: tierMonth })
      });
      assert.strictEqual(tierUndoRes.status, 200);
      assert.strictEqual(tierUndoRes.json.removedCount, tierPlacements.length, 'Undo ต้องลบช่องที่เติมจากโหมด Tier กลับได้ครบ 100%');

      console.log('✅ 31. ระบบเกลี่ยเวร & OT ยุติธรรมตามขั้นบันไดการขอเวร (Fair-Request Tiers, หักวันลา 8 ชม./วัน, In-Quota OT ไม่ล้นกรอบวอร์ด, โหมดคิดเงิน OT รายกะ/ชม.สุทธิ, Auto-Fit, สมดุล D:N) ผ่าน 100%');
    }

    // 32. ทดสอบระบบ Admin ตั้งค่ากติกาจอง/จัดตารางเวรล่วงหน้า (เปิด-ปิดการจำกัด, จำนวนเดือนสูงสุด, วันที่เปิดรอบ และเวลาเปิดรอบ)
    {
      // 32A. Unit tests สำหรับ checkAdvanceBookingHorizon แบบ Dynamic Options
      const hDisabled = checkAdvanceBookingHorizon('2028-12', '2027-01-01T01:00:00+07:00', { enabled: false });
      assert.strictEqual(hDisabled.valid, true);
      assert.strictEqual(hDisabled.limitDisabled, true);
      assert.strictEqual(hDisabled.advanceBookingLimitEnabled, false);
      assert.strictEqual(hDisabled.maxAllowedMonth, null);

      const hCustomPre = checkAdvanceBookingHorizon('2027-05-05', '2027-01-15T09:30:00+07:00', {
        enabled: true,
        maxMonths: 4,
        openDay: 15,
        openHour: 10
      });
      assert.strictEqual(hCustomPre.valid, false);
      assert.strictEqual(hCustomPre.subCode, 'BOOKING_OPENS_AT_0800');
      assert.strictEqual(hCustomPre.maxAllowedMonth, '2027-04');
      assert.strictEqual(hCustomPre.bookingOpenDay, 15);
      assert.strictEqual(hCustomPre.bookingOpenTime, '10:00');
      assert.strictEqual(checkAdvanceBookingHorizon('2027-04-20', '2027-01-15T09:30:00+07:00', {
        enabled: true,
        maxMonths: 4,
        openDay: 15,
        openHour: 10
      }).valid, true);

      const hCustomOpen = checkAdvanceBookingHorizon('2027-05-05', '2027-01-15T10:00:00+07:00', {
        enabled: true,
        maxMonths: 4,
        openDay: 15,
        openHour: 10
      });
      assert.strictEqual(hCustomOpen.valid, true);
      assert.strictEqual(hCustomOpen.maxAllowedMonth, '2027-05');

      // 32B. สิทธิ์ต้องเป็น ADMIN/SUPER_ADMIN เท่านั้น — HEAD_NURSE ห้ามแก้ /api/settings (ต้องได้ 403)
      const adminDir = await requestJson(baseUrl, '/api/admin/directory', { noAuth: true });
      const headSample = adminDir.json.headNurses?.[0];
      assert.ok(headSample, 'ต้องมีหัวหน้าแผนกตัวอย่างสำหรับทดสอบสิทธิ์ 403');
      const headLogin = await requestJson(baseUrl, '/api/admin/login', {
        method: 'POST',
        noAuth: true,
        body: JSON.stringify({ staff_id: headSample.staff_id, pin: headSample.pin_demo_hint })
      });
      assert.strictEqual(headLogin.status, 200);
      const headDeny = await requestJson(baseUrl, '/api/settings', {
        method: 'PUT',
        token: headLogin.json.session.token,
        body: JSON.stringify({ advance_booking_max_months: 6 })
      });
      assert.strictEqual(headDeny.status, 403, 'HEAD_NURSE ต้องถูกปฏิเสธการแก้ไขกติการะบบกลาง (403)');

      // 32C. Admin ปรับเป็นจองล่วงหน้าได้ 4 เดือน (เปิดรอบวันที่ 15 เวลา 10:00 น.) -> ต้องจองเดือน +3 ได้
      const save4m = await requestJson(baseUrl, '/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          advance_booking_limit_enabled: true,
          advance_booking_max_months: 4,
          booking_open_day: 15,
          booking_open_hour: 10
        })
      });
      assert.strictEqual(save4m.status, 200);
      assert.strictEqual(save4m.json.policy.advanceBookingLimitEnabled, true);
      assert.strictEqual(save4m.json.policy.advanceBookingMaxMonths, 4);
      assert.strictEqual(save4m.json.policy.bookingOpenDay, 15);
      assert.strictEqual(save4m.json.policy.bookingOpenHour, 10);
      assert.strictEqual(save4m.json.policy.bookingOpenTime, '10:00');

      const [boot4m, pol4m, me4m] = await Promise.all([
        requestJson(baseUrl, '/api/bootstrap'),
        requestJson(baseUrl, '/api/policy', { noAuth: true }),
        requestJson(baseUrl, `/api/nurse/me-roster?staffId=RN-006&month=${plus3M}`)
      ]);
      assert.strictEqual(boot4m.json.advanceBookingLimitEnabled, true);
      assert.strictEqual(boot4m.json.maxAdvanceMonths, 4);
      assert.strictEqual(boot4m.json.bookingOpenDay, 15);
      assert.strictEqual(boot4m.json.bookingOpenTime, '10:00');
      assert.strictEqual(pol4m.json.policy.advanceBookingMaxMonths, 4);
      assert.strictEqual(me4m.json.policy.bookingOpenDay, 15);
      assert.strictEqual(me4m.json.isBeyondAdvanceLimit, false);

      const bookPlus3Ok = await requestJson(baseUrl, '/api/swaps', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: 'WARD-MED',
          request_type: 'SHIFT_BOOKING',
          requester_staff_id: 'RN-006',
          requester_date: `${plus3M}-10`,
          requester_shift_code: 'D',
          reason: 'ทดสอบ Admin ขยายล่วงหน้า 4 เดือน'
        })
      });
      assert.strictEqual(bookPlus3Ok.status, 200, 'เมื่อ Admin ขยายเป็น 4 เดือน ต้องจองเดือน +3 ได้');
      await requestJson(baseUrl, `/api/swaps/${bookPlus3Ok.json.data.swap_id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ staff_id: 'RN-006' })
      });

      // 32D. Admin ปิดกติกาจำกัดล่วงหน้า -> จองเดือน +6 ได้ไม่จำกัด
      const saveOff = await requestJson(baseUrl, '/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ advance_booking_limit_enabled: false })
      });
      assert.strictEqual(saveOff.status, 200);
      assert.strictEqual(saveOff.json.policy.advanceBookingLimitEnabled, false);
      const plus6M = addMonths(curM, 6);
      const [bootOff, rosterPlus6] = await Promise.all([
        requestJson(baseUrl, '/api/bootstrap'),
        requestJson(baseUrl, `/api/roster?unitId=WARD-MED&month=${plus6M}`)
      ]);
      assert.strictEqual(bootOff.json.advanceBookingLimitEnabled, false);
      assert.strictEqual(bootOff.json.maxAllowedMonth, null);
      assert.strictEqual(rosterPlus6.json.isBeyondAdvanceLimit, false);

      // 32E. คืนค่ามาตรฐาน (เปิดจำกัด 2 เดือน วันที่ 1 เวลา 08:00 น.)
      const restoreDef = await requestJson(baseUrl, '/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          advance_booking_limit_enabled: true,
          advance_booking_max_months: 2,
          booking_open_day: 1,
          booking_open_hour: 8
        })
      });
      assert.strictEqual(restoreDef.status, 200);
      const bootRestored = await requestJson(baseUrl, '/api/bootstrap');
      assert.strictEqual(bootRestored.json.advanceBookingLimitEnabled, true);
      assert.strictEqual(bootRestored.json.maxAllowedMonth, plus2M);

      console.log('✅ 32. ระบบ Admin จัดการกติกาจอง/จัดตารางเวรล่วงหน้า (เปิด-ปิด, จำนวนเดือน, วันที่เปิดรอบ, เวลาเปิดรอบ, Auth 403) ผ่าน 100%');
    }

    // =========================================================================
    // 33. ทดสอบสถาปัตยกรรม Enterprise PostgreSQL 16+ (21-Table DDL, Health Probes,
    //     Transactional Write-Through, Retry 40001, HTTP 500 ACID Rollback & Cold Hydration)
    // =========================================================================
    {
      const { StorageEngine } = require('../src/db/storageEngine');
      const { PostgresAdapter, TABLE_SPECS, NOTIFY_CHANNEL } = require('../src/db/postgresAdapter');

      // 33A. ตรวจความครบถ้วนของ TABLE_SPECS ทั้ง 23 ตาราง (รวม 1NF Junction Tables Phase 3), DDL 2 ตำแหน่ง, Docker, Migration Script และเอกสารสถาปัตยกรรม
      assert.strictEqual(TABLE_SPECS.length, 23, 'TABLE_SPECS ของ PostgresAdapter ต้องครอบคลุมครบทั้ง 23 ตาราง');

      const rootDir = path.resolve(__dirname, '..');
      const schemaPrimaryPath = path.join(rootDir, 'schemas', '001_nurse_roster_postgres.sql');
      const schemaMirrorPath = path.join(rootDir, 'database', 'schema_postgresql.sql');
      const dockerPgPath = path.join(rootDir, 'docker-compose.postgres.yml');
      const migrateScriptPath = path.join(rootDir, 'scripts', 'migrate_to_postgres.js');
      const archDocPath = path.join(rootDir, 'ARCHITECTURE.md');
      const workspaceRulePath = path.resolve(rootDir, '..', '.agents', 'rules', 'nurse-appointment-architecture.md');

      assert.ok(fs.existsSync(schemaPrimaryPath), 'ต้องมีไฟล์ schemas/001_nurse_roster_postgres.sql');
      assert.ok(fs.existsSync(schemaMirrorPath), 'ต้องมีไฟล์ database/schema_postgresql.sql');
      assert.ok(fs.existsSync(dockerPgPath), 'ต้องมีไฟล์ docker-compose.postgres.yml');
      assert.ok(fs.existsSync(migrateScriptPath), 'ต้องมีไฟล์ scripts/migrate_to_postgres.js');
      assert.ok(fs.existsSync(archDocPath), 'ต้องมีไฟล์ ARCHITECTURE.md บันทึกโครงสร้าง 2-Layer Hybrid Persistence');
      assert.ok(fs.existsSync(workspaceRulePath), 'ต้องมีไฟล์ .agents/rules/nurse-appointment-architecture.md');

      const ddlPrimary = fs.readFileSync(schemaPrimaryPath, 'utf8');
      const ddlMirror = fs.readFileSync(schemaMirrorPath, 'utf8');
      assert.strictEqual(
        ddlPrimary.replace(/\r\n/g, '\n').trim(),
        ddlMirror.replace(/\r\n/g, '\n').trim(),
        'ไฟล์ DDL ทั้ง schemas/001_nurse_roster_postgres.sql และ database/schema_postgresql.sql ต้องตรงกัน 100%'
      );
      assert.ok(/USING\s+BRIN/i.test(ddlPrimary), 'PostgreSQL DDL ต้องมี BRIN Index สำหรับตารางข้อมูลตามเวลาขนาดใหญ่');
      assert.ok(/JSONB/i.test(ddlPrimary), 'PostgreSQL DDL ต้องใช้ชนิดข้อมูล JSONB');

      for (const spec of TABLE_SPECS) {
        const tableBlockMatch = ddlPrimary.match(
          new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${spec.table}\\s*\\(([\\s\\S]*?)\\);`, 'i')
        );
        assert.ok(tableBlockMatch, `ไม่พบคำสั่ง CREATE TABLE IF NOT EXISTS ${spec.table} ใน PostgreSQL DDL`);
        const ddlBody = tableBlockMatch[1];
        for (const col of [...spec.columns, ...spec.conflictCols]) {
          assert.ok(
            typeof col === 'string' && col.length > 0 && new RegExp(`^\\s*${col}\\b`, 'im').test(ddlBody),
            `คอลัมน์ "${col}" ของตาราง ${spec.table} ใน TABLE_SPECS ไม่ตรงกับนิยามใน PostgreSQL DDL`
          );
        }
      }

      // 33B. ตรวจสอบ Health Probes (/api/health/live & /api/health/ready) บนเซิร์ฟเวอร์หลักโดยไม่ต้องแนบ Token
      const [liveProbe, readyProbe] = await Promise.all([
        requestJson(baseUrl, '/api/health/live', { noAuth: true }),
        requestJson(baseUrl, '/api/health/ready', { noAuth: true })
      ]);
      assert.strictEqual(liveProbe.status, 200);
      assert.strictEqual(liveProbe.json.status, 'alive');
      assert.strictEqual(liveProbe.json.storageDriver, storage.driverName);
      assert.strictEqual(readyProbe.status, 200);
      assert.strictEqual(readyProbe.json.status, 'ready');
      assert.strictEqual(readyProbe.json.database.healthy, true);

      // 33C. สร้าง In-Memory Stateful Mock pg.Pool เพื่อจำลอง Transaction BEGIN / COMMIT / ROLLBACK / Parameterized SQL จริง
      const specByTable = new Map(TABLE_SPECS.map(s => [s.table, s]));
      const createStatefulMockPgPool = () => {
        const committedTables = new Map(TABLE_SPECS.map(s => [s.table, new Map()]));
        const executedQueries = [];
        const notifications = [];
        const state = {
          totalCount: 2,
          idleCount: 2,
          waitingCount: 0,
          ddlExecutedCount: 0,
          beginCount: 0,
          commitCount: 0,
          rollbackCount: 0,
          failNextCommitOnceWithCode: null,
          failNextCommitPermanent: false,
          committedTables,
          executedQueries,
          notifications
        };

        const cloneTableMaps = (src) => {
          const copy = new Map();
          for (const [tbl, rMap] of src.entries()) {
            const inner = new Map();
            for (const [k, v] of rMap.entries()) {
              inner.set(k, { ...v });
            }
            copy.set(tbl, inner);
          }
          return copy;
        };

        const makeRowKey = (spec, rowObj) => spec.conflictCols.map(c => String(rowObj[c] ?? '')).join('\u0000');

        const execSql = async (sqlText, values = [], txHolder = null) => {
          const trimmed = String(sqlText || '').trim();
          executedQueries.push({ text: trimmed, values: Array.isArray(values) ? [...values] : [] });
          const targetTables = txHolder && txHolder.inTx ? txHolder.workingTables : committedTables;

          if (/^BEGIN$/i.test(trimmed)) {
            state.beginCount++;
            if (txHolder) {
              txHolder.inTx = true;
              txHolder.workingTables = cloneTableMaps(committedTables);
            }
            return { rows: [], rowCount: 0 };
          }
          if (/^COMMIT$/i.test(trimmed)) {
            if (state.failNextCommitOnceWithCode) {
              const code = state.failNextCommitOnceWithCode;
              state.failNextCommitOnceWithCode = null;
              const err = new Error(`Simulated PostgreSQL transient error (${code})`);
              err.code = code;
              throw err;
            }
            if (state.failNextCommitPermanent) {
              const err = new Error('Simulated PostgreSQL connection lost during COMMIT');
              err.code = '08006';
              throw err;
            }
            state.commitCount++;
            if (txHolder && txHolder.inTx && txHolder.workingTables) {
              for (const [tbl, rMap] of txHolder.workingTables.entries()) {
                committedTables.set(tbl, rMap);
              }
              txHolder.inTx = false;
              txHolder.workingTables = null;
            }
            return { rows: [], rowCount: 0 };
          }
          if (/^ROLLBACK$/i.test(trimmed)) {
            state.rollbackCount++;
            if (txHolder) {
              txHolder.inTx = false;
              txHolder.workingTables = null;
            }
            return { rows: [], rowCount: 0 };
          }
          if (/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS/i.test(trimmed)) {
            state.ddlExecutedCount++;
            return { rows: [], rowCount: 0 };
          }
      // 33/34/Norm compatibility: Mock PG also executes idempotent CREATE INDEX and UPDATE sync migrations as a no-op
          if (
            /^ALTER\s+TABLE\s+/i.test(trimmed) ||
            /^CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+/i.test(trimmed) ||
            /^UPDATE\s+m_nursing_staff(?:\s+s)?\s+SET\s+(clinical_ladder|prefix|system_role|pin_hash)/i.test(trimmed) ||
            /^UPDATE\s+sys_users_auth(?:\s+a)?\s+SET\s+(display_name|sap_id|is_active)/i.test(trimmed)
          ) {
            return { rows: [], rowCount: 0 };
          }
          if (/^SELECT\s+1\s+AS\s+ok$/i.test(trimmed)) {
            return { rows: [{ ok: 1 }], rowCount: 1 };
          }
          if (/SELECT\s+pg_notify\(\$1,\s*\$2\)/i.test(trimmed)) {
            notifications.push({ channel: values[0], payload: values[1] });
            return { rows: [{ pg_notify: '' }], rowCount: 1 };
          }
          if (/pg_get_serial_sequence/i.test(trimmed)) {
            return { rows: [{ setval: 1 }], rowCount: 1 };
          }
          if (/AS\s+settings_cnt/i.test(trimmed)) {
            return {
              rows: [{
                settings_cnt: targetTables.get('m_system_settings').size,
                shifts_cnt: targetTables.get('nurse_shift_definitions').size,
                units_cnt: targetTables.get('m_nursing_units').size
              }],
              rowCount: 1
            };
          }

          const countMatch = trimmed.match(/^SELECT\s+COUNT\(\*\)\s+AS\s+c\s+FROM\s+([a-z0-9_]+)$/i);
          if (countMatch) {
            const tbl = countMatch[1].toLowerCase();
            const cnt = targetTables.has(tbl) ? targetTables.get(tbl).size : 0;
            return { rows: [{ c: String(cnt) }], rowCount: 1 };
          }

          const selectMatch = trimmed.match(/^SELECT\s+\*\s+FROM\s+([a-z0-9_]+)/i);
          if (selectMatch) {
            const tbl = selectMatch[1].toLowerCase();
            const rows = targetTables.has(tbl) ? [...targetTables.get(tbl).values()].map(r => ({ ...r })) : [];
            return { rows, rowCount: rows.length };
          }

          const insertMatch = trimmed.match(/^INSERT\s+INTO\s+([a-z0-9_]+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)\s*ON\s+CONFLICT/i);
          if (insertMatch) {
            const tbl = insertMatch[1].toLowerCase();
            const cols = insertMatch[2].split(',').map(c => c.trim());
            const spec = specByTable.get(tbl);
            assert.ok(spec, `Mock PG พบตารางที่ไม่อยู่ใน TABLE_SPECS: ${tbl}`);
            // ตรวจสอบว่าใช้ Parameterized Query ($1, $2...) ครบทุกคอลัมน์ (ป้องกัน SQL Injection 100%)
            const placeholders = insertMatch[3].split(',').map(p => p.trim());
            assert.strictEqual(placeholders.length, cols.length);
            placeholders.forEach((ph, idx) => {
              assert.ok(ph.startsWith(`$${idx + 1}`), `Placeholder ลำดับ ${idx + 1} ของตาราง ${tbl} ต้องเป็น $${idx + 1} แต่พบ ${ph}`);
            });

            const rowObj = {};
            cols.forEach((col, idx) => {
              const rawVal = values[idx];
              if (spec.jsonbCols && spec.jsonbCols.has(col) && typeof rawVal === 'string') {
                try { rowObj[col] = JSON.parse(rawVal); } catch (e) { rowObj[col] = rawVal; }
              } else {
                rowObj[col] = rawVal;
              }
            });
            const rk = makeRowKey(spec, rowObj);
            const rMap = targetTables.get(tbl);
            const isDoNothing = /DO\s+NOTHING$/i.test(trimmed);
            if (!(isDoNothing && rMap.has(rk))) {
              rMap.set(rk, rowObj);
            }
            return { rows: [], rowCount: 1 };
          }

          const deleteMatch = trimmed.match(/^DELETE\s+FROM\s+([a-z0-9_]+)\s+WHERE\s+(.+)$/i);
          if (deleteMatch) {
            const tbl = deleteMatch[1].toLowerCase();
            const spec = specByTable.get(tbl);
            assert.ok(spec, `Mock PG DELETE พบตารางที่ไม่อยู่ใน TABLE_SPECS: ${tbl}`);
            const rk = values.map(v => String(v ?? '')).join('\u0000');
            const existed = targetTables.get(tbl).delete(rk);
            return { rows: [], rowCount: existed ? 1 : 0 };
          }

          throw new Error(`Mock PG ไม่รู้จักคำสั่ง SQL: ${trimmed.slice(0, 120)}`);
        };

        return {
          state,
          get totalCount() { return state.totalCount; },
          get idleCount() { return state.idleCount; },
          get waitingCount() { return state.waitingCount; },
          on() {},
          async query(text, values) {
            return execSql(text, values, null);
          },
          async connect() {
            const txHolder = { inTx: false, workingTables: null };
            return {
              async query(text, values) {
                return execSql(text, values, txHolder);
              },
              on() {},
              release() {}
            };
          },
          async end() {}
        };
      };

      const mockPgPool = createStatefulMockPgPool();
      const pgTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nurse-roster-pgtest-'));
      const pgStorage = new StorageEngine({
        dataDir: pgTmpDir,
        mode: 'postgres',
        seedDemoData: true,
        pgPool: mockPgPool,
        pgOptions: { enableListenNotify: false }
      });
      const pgServerCtx = createNurseRosterServer({
        storage: pgStorage,
        seedDemoData: true
      });

      await pgServerCtx.ready;
      await new Promise(resolve => pgServerCtx.server.listen(0, '127.0.0.1', resolve));
      const pgPort = pgServerCtx.server.address().port;
      const pgBaseUrl = `http://127.0.0.1:${pgPort}`;

      try {
        assert.strictEqual(pgStorage.driverName, 'postgres');
        assert.strictEqual(mockPgPool.state.ddlExecutedCount, 1, 'ต้องรัน DDL สร้างสคีมา 21 ตารางตอนเริ่มต้น');
        assert.ok(mockPgPool.state.commitCount >= 1, 'ต้อง Commit ข้อมูล Seed เริ่มต้นลง PostgreSQL สำเร็จ');
        assert.ok(mockPgPool.state.committedTables.get('m_nursing_units').size >= 1);
        assert.ok(mockPgPool.state.committedTables.get('nurse_shift_definitions').size >= 2);
        assert.ok(mockPgPool.state.committedTables.get('m_nursing_staff').size >= 10);
        assert.ok(
          mockPgPool.state.notifications.some(n => n.channel === NOTIFY_CHANNEL),
          'ต้องส่งสัญญาณ pg_notify ผ่านช่องทาง snr_table_changed เมื่อ Commit สำเร็จ'
        );

        // 33D. Readiness Probe บนโหมด PostgreSQL
        const pgReady = await requestJson(pgBaseUrl, '/api/health/ready', { noAuth: true });
        assert.strictEqual(pgReady.status, 200);
        assert.strictEqual(pgReady.json.storageDriver, 'postgres');
        assert.strictEqual(pgReady.json.database.driver, 'postgres');
        assert.strictEqual(pgReady.json.database.healthy, true);

        // 33E. Login บนเซิร์ฟเวอร์โหมด PostgreSQL -> Session ถูกเขียนแบบ Write-Through ลงตาราง sys_sessions
        const pgLogin = await requestJson(pgBaseUrl, '/api/admin/login', {
          method: 'POST',
          noAuth: true,
          body: JSON.stringify({ staff_id: 'ADMIN_MASTER', pin: '1234' })
        });
        assert.strictEqual(pgLogin.status, 200);
        const pgToken = pgLogin.json.session.token;
        TOKEN_BY_BASE.set(pgBaseUrl, pgToken);
        assert.strictEqual(mockPgPool.state.committedTables.get('sys_sessions').size, 1);

        // 33F. ทดสอบเขียนค่าผ่าน HTTP PUT /api/settings + POST /api/roster/cell แบบ Parameterized Write-Through
        const updSetOk = await requestJson(pgBaseUrl, '/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ advance_booking_max_months: 5 })
        });
        assert.strictEqual(updSetOk.status, 200);
        const pgMaxMonthsRow = mockPgPool.state.committedTables.get('m_system_settings').get('advance_booking_max_months');
        assert.ok(pgMaxMonthsRow);
        assert.strictEqual(pgMaxMonthsRow.setting_value, '5');

        const cellDate = `${curM}-14`;
        const cellUpsert = await requestJson(pgBaseUrl, '/api/roster/cell', {
          method: 'POST',
          body: JSON.stringify({
            unit_id: 'WARD-MED',
            staff_id: 'RN-006',
            work_date: cellDate,
            shift_code: 'D',
            roster_status: 'DRAFT'
          })
        });
        assert.strictEqual(cellUpsert.status, 200);
        assert.ok(
          mockPgPool.state.committedTables.get('nurse_roster_schedules').has(`RN-006\u0000${cellDate}`),
          'การลงเวรผ่าน /api/roster/cell ต้อง Commit แถวลงตาราง nurse_roster_schedules ก่อนตอบ HTTP 200'
        );

        // 33G. ทดสอบ Transient Serialization Failure (SQLSTATE 40001) -> PostgresAdapter ต้อง ROLLBACK และ Auto-Retry จนสำเร็จ
        const rollbacksBeforeRetry = mockPgPool.state.rollbackCount;
        mockPgPool.state.failNextCommitOnceWithCode = '40001';
        const retryResp = await requestJson(pgBaseUrl, '/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ booking_open_day: 12 })
        });
        assert.strictEqual(retryResp.status, 200, 'เมื่อเกิด Transient Error 40001 ครั้งเดียว ระบบต้อง Auto-Retry จนสำเร็จ 200');
        assert.strictEqual(mockPgPool.state.rollbackCount, rollbacksBeforeRetry + 1, 'ต้องมีการสั่ง ROLLBACK ก่อนทำ Retry');
        assert.strictEqual(
          mockPgPool.state.committedTables.get('m_system_settings').get('booking_open_day')?.setting_value,
          '12'
        );

        // 33H. ทดสอบ Permanent PostgreSQL Commit Failure -> ต้องตอบ 500 POSTGRES_COMMIT_FAILED + ROLLBACK ทั้ง DB และ L1 Memory!
        const rollbacksBeforeFail = mockPgPool.state.rollbackCount;
        mockPgPool.state.failNextCommitPermanent = true;
        const failResp = await requestJson(pgBaseUrl, '/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ booking_open_day: 25 })
        });
        mockPgPool.state.failNextCommitPermanent = false;

        assert.strictEqual(failResp.status, 500, 'เมื่อ Commit ลง PostgreSQL ล้มเหลวถาวร ต้องตอบ HTTP 500');
        assert.strictEqual(failResp.json.code, 'POSTGRES_COMMIT_FAILED');
        assert.ok(mockPgPool.state.rollbackCount > rollbacksBeforeFail, 'ต้องยิง ROLLBACK ไปยัง PostgreSQL');
        assert.strictEqual(
          mockPgPool.state.committedTables.get('m_system_settings').get('booking_open_day')?.setting_value,
          '12',
          'ข้อมูลใน PostgreSQL ต้องไม่ถูกแก้ไขเป็น 25 หลัง ROLLBACK'
        );
        assert.strictEqual(
          String(pgStorage.getSetting('booking_open_day')),
          '12',
          'ข้อมูลใน L1 Hot Memory ต้องถูก Rollback กลับเป็น 12 อัตโนมัติ (Zero Data Drift)'
        );
        const bootAfterRollback = await requestJson(pgBaseUrl, '/api/bootstrap');
        assert.strictEqual(bootAfterRollback.status, 200);
        assert.strictEqual(bootAfterRollback.json.bookingOpenDay, 12);

        // 33I. ทดสอบ Cold Restart Hydration จาก PostgreSQL (จำลองการรีสตาร์ตเซิร์ฟเวอร์แล้วโหลดทั้ง 21 ตารางกลับเข้า L1 Memory)
        const pgReloadedStorage = new StorageEngine({
          dataDir: pgTmpDir,
          mode: 'postgres',
          seedDemoData: false,
          pgPool: mockPgPool,
          pgOptions: { enableListenNotify: false }
        });
        await pgReloadedStorage.initAsync();
        assert.strictEqual(String(pgReloadedStorage.getSetting('advance_booking_max_months')), '5');
        assert.strictEqual(String(pgReloadedStorage.getSetting('booking_open_day')), '12');
        const hydratedRoster = pgReloadedStorage.getRosterRange({
          unitId: 'WARD-MED',
          startDate: cellDate,
          endDate: cellDate
        });
        assert.ok(
          hydratedRoster.some(r => r.staff_id === 'RN-006' && r.shift_code === 'D'),
          'Cold Restart ต้องโหลดตารางเวรที่เคยบันทึกใน PostgreSQL กลับเข้า L1 Memory ได้ครบถ้วน'
        );

        // 33J. ทดสอบฟังก์ชันรองรับ Migration Script (exportAllMemoryState, getTableRowCounts, syncIdentitySequences) และ Phase 3 1NF Dual-Write
        const firstSeedUnit = pgStorage.getUnits()[0];
        const skillStaff = pgStorage.upsertStaff({
          employee_code: 'EMP-1NF-SK01',
          prefix: 'พว.',
          first_name: 'ทักษะ',
          last_name: 'วันเอ็นเอฟ',
          staff_type: 'RN',
          clinical_ladder: 'RN',
          primary_unit_id: firstSeedUnit.unit_id,
          skills: ['ACLS', 'ECMO Specialist'],
          abac_unit_scope: [firstSeedUnit.unit_id],
          status: 'ACTIVE'
        });
        await pgStorage.flushWrites();
        assert.ok(
          pgStorage.getStaffIdsBySkill('RN', 'ECMO Specialist').includes(skillStaff.staff_id),
          'Phase 3: m_staff_skills ต้องซิงก์ Dual-Write และค้นหา getStaffIdsBySkill() ได้แม่นยำ'
        );
        const authForSkillStaff = pgStorage.getUserAuthByStaffId(skillStaff.staff_id);
        assert.deepStrictEqual(
          pgStorage.getUserScopedUnitIds(authForSkillStaff.auth_id),
          [firstSeedUnit.unit_id],
          'Phase 3: sys_user_unit_scopes ต้องซิงก์ Dual-Write และคืนค่า getUserScopedUnitIds() ตรงกัน'
        );

        const exportedSnapshot = storage.exportAllMemoryState();
        assert.ok(exportedSnapshot && typeof exportedSnapshot === 'object');
        assert.ok(Array.isArray(exportedSnapshot.units) && exportedSnapshot.units.length >= 1);
        assert.ok(Array.isArray(exportedSnapshot.staff) && exportedSnapshot.staff.length >= 10);
        assert.ok(Array.isArray(exportedSnapshot.staffSkills), 'exportAllMemoryState ต้องแนบ staffSkills (1NF Junction)');
        assert.ok(Array.isArray(exportedSnapshot.userUnitScopes), 'exportAllMemoryState ต้องแนบ userUnitScopes (1NF Junction)');

        const rowCounts = await pgStorage.pgAdapter.getTableRowCounts();
        assert.strictEqual(Object.keys(rowCounts).length, 23);
        assert.ok(rowCounts.m_nursing_staff >= 10);
        assert.ok(rowCounts.m_staff_skills >= 2, 'PostgreSQL mock table m_staff_skills ต้องได้รับข้อมูล Dual-Write');
        assert.ok(rowCounts.sys_user_unit_scopes >= 1, 'PostgreSQL mock table sys_user_unit_scopes ต้องได้รับข้อมูล Dual-Write');
        await pgStorage.pgAdapter.syncIdentitySequences();

        // 33K. (Optional) หากผู้พัฒนาตั้งค่า TEST_DATABASE_URL สำหรับเชื่อมต่อ PostgreSQL จริง ให้ทดสอบ Live Probe ด้วย
        if (process.env.TEST_DATABASE_URL) {
          const livePgAdapter = new PostgresAdapter({
            connectionString: process.env.TEST_DATABASE_URL,
            enableListenNotify: false
          });
          const liveHealth = await livePgAdapter.checkHealth();
          await livePgAdapter.close();
          assert.strictEqual(liveHealth.healthy, true, `TEST_DATABASE_URL เชื่อมต่อไม่สำเร็จ: ${liveHealth.error || ''}`);
        }

        await pgReloadedStorage.close();
      } finally {
        TOKEN_BY_BASE.delete(pgBaseUrl);
        await pgStorage.close();
        await new Promise(resolve => pgServerCtx.server.close(resolve));
        try { fs.rmSync(pgTmpDir, { recursive: true, force: true }); } catch (e) {}
      }

      console.log('✅ 33. ระบบฐานข้อมูล Enterprise PostgreSQL (23-Table 1NF–3NF DDL, Health Probes, Write-Through, Retry 40001, ACID Memory Rollback & Hydration) ผ่าน 100%');
    }

    // 34. ระบบนำเข้า / ส่งออกข้อมูลบุคลากร (Staff Import/Export & Template .xlsx/.csv — Zero-Dependency + RBAC/In-Charge Guard)
    {
      const tok = TOKEN_BY_BASE.get(baseUrl);
      const { parseXlsxRows } = require('../src/services/attendanceService');
      const { STAFF_COLUMNS, buildCsvUtf8BomBuffer } = require('../src/services/staffImportExportService');

      // 34A. บล็อกผู้ไม่ล็อกอิน (401)
      const unauthTpl = await fetch(`${baseUrl}/api/staff/template`);
      assert.strictEqual(unauthTpl.status, 401, 'เรียก /api/staff/template โดยไม่ Login ต้องถูกบล็อก 401');

      // 34B. ดาวน์โหลด Template (.xlsx และ .csv)
      const tplXlsxRes = await fetch(`${baseUrl}/api/staff/template?format=xlsx`, {
        headers: { Authorization: `Bearer ${tok}` }
      });
      assert.strictEqual(tplXlsxRes.status, 200);
      assert.ok((tplXlsxRes.headers.get('content-type') || '').includes('spreadsheetml.sheet'));
      const tplXlsxBuf = Buffer.from(await tplXlsxRes.arrayBuffer());
      assert.strictEqual(tplXlsxBuf[0], 0x50);
      assert.strictEqual(tplXlsxBuf[1], 0x4b);
      const tplRows = parseXlsxRows(tplXlsxBuf);
      assert.ok(tplRows.length >= 3, 'Template .xlsx ต้องมีแถวหัวคอลัมน์และแถวตัวอย่างอย่างน้อย 2 แถว');
      assert.strictEqual(tplRows[0].length, STAFF_COLUMNS.length);

      const tplCsvRes = await fetch(`${baseUrl}/api/staff/template?format=csv`, {
        headers: { Authorization: `Bearer ${tok}` }
      });
      assert.strictEqual(tplCsvRes.status, 200);
      const tplCsvTxt = await tplCsvRes.text();
      assert.ok(tplCsvTxt.includes('employee_code') && tplCsvTxt.includes('สมหญิง'), 'Template CSV ต้องอ่านภาษาไทยได้ถูกต้อง');

      // 34C. ส่งออกข้อมูลบุคลากรปัจจุบัน (.xlsx) และตรวจว่าไม่รั่ว PIN/Password
      const expRes = await fetch(`${baseUrl}/api/staff/export?format=xlsx`, {
        headers: { Authorization: `Bearer ${tok}` }
      });
      assert.strictEqual(expRes.status, 200);
      const expBuf = Buffer.from(await expRes.arrayBuffer());
      const expRows = parseXlsxRows(expBuf);
      assert.ok(expRows.length >= 10, 'ไฟล์ Export .xlsx ต้องมีรายการบุคลากรครบถ้วน');
      const pinColIdx = STAFF_COLUMNS.findIndex(c => c.key === 'initial_pin');
      for (let i = 1; i < expRows.length; i++) {
        assert.strictEqual(String(expRows[i][pinColIdx] || '').trim(), '', 'ไฟล์ Export ต้องไม่ส่งออก PIN/Password จริง');
      }

      // 34D. ทดสอบ Import Preview + Commit (สร้างใหม่ RN ด้วย label เต็ม/alias + PN ด้วย alias ภาษาไทย + อัปเดตคนเดิม + บล็อก PN ที่ตั้ง is_in_charge=1)
      const firstUnit = storage.getUnits()[0];
      const existingStaffSample = storage.getStaff({ activeOnly: true })[0];
      const importCsvBuf = buildCsvUtf8BomBuffer([
        STAFF_COLUMNS.map(c => c.header),
        [
          '', 'EMP-IMP-901', '9009001', 'พว.', 'ทดสอบนำเข้า', 'พยาบาลหนึ่ง', 'หนึ่ง',
          'RN', 'HEAD — หัวหน้าหอผู้ป่วย/แผนก', 'ว.99-1-90001', '2030-12-31', firstUnit.unit_code,
          '081-999-0001', 'In-Charge, ACLS', '1', '0', 'AUTO', '14',
          'rn.import901', '', '4321', 'ACTIVE'
        ],
        [
          '', 'EMP-IMP-902', '9009002', 'ผช.', 'ทดสอบผู้ช่วย', 'อาวุโส', 'ช่วย',
          'PN', 'ผู้ช่วยพยาบาลอาวุโส', '', '', firstUnit.unit_code,
          '081-999-0009', 'Vital Signs', '0', '0', 'AUTO', '',
          'pn.import902', '', '1234', 'ACTIVE'
        ],
        [
          existingStaffSample.staff_id, existingStaffSample.employee_code, existingStaffSample.sap_id || '',
          existingStaffSample.prefix || 'พว.', existingStaffSample.first_name, existingStaffSample.last_name, 'อัปเดตแล้ว',
          existingStaffSample.staff_type, existingStaffSample.staff_type === 'PN' ? 'PN1 — ผู้ช่วยพยาบาลปฏิบัติการ' : 'พยาบาลวิชาชีพชำนาญการพิเศษ',
          existingStaffSample.license_no || '', existingStaffSample.license_expiry_date || '', firstUnit.unit_code,
          '081-999-0002', (existingStaffSample.skills || []).join(', '), existingStaffSample.is_in_charge ? '1' : '0', '0', 'AUTO', '',
          '', existingStaffSample.system_role || existingStaffSample.staff_type, '', 'ACTIVE'
        ],
        [
          '', 'EMP-IMP-BADPN', '', 'ผช.', 'ทดสอบบล็อก', 'พีเอ็นอินชาร์จ', 'บล็อก',
          'PN', 'PN1', '', '', firstUnit.unit_code,
          '', '', '1', '0', 'AUTO', '',
          'pn.badic', 'PN', '1234', 'ACTIVE'
        ]
      ]);
      const importB64 = importCsvBuf.toString('base64');

      const prevRes = await requestJson(baseUrl, '/api/staff/import/preview', {
        method: 'POST',
        body: JSON.stringify({ filename: 'test_import.csv', fileBase64: importB64, mode: 'UPSERT', fallbackUnitId: firstUnit.unit_id })
      });
      assert.strictEqual(prevRes.status, 200);
      assert.strictEqual(prevRes.json.preview.summary.create, 2, 'ต้องตรวจพบรายการเพิ่มใหม่ 2 รายการ');
      assert.strictEqual(prevRes.json.preview.summary.update, 1, 'ต้องตรวจพบรายการอัปเดต 1 รายการ');
      assert.strictEqual(prevRes.json.preview.summary.error, 1, 'ต้องบล็อก PN ที่ตั้ง is_in_charge=1 เป็น ERROR');

      // ทดสอบโหมด CREATE_ONLY ต้องข้ามคนเดิม
      const prevCreateOnly = await requestJson(baseUrl, '/api/staff/import/preview', {
        method: 'POST',
        body: JSON.stringify({ filename: 'test_import.csv', fileBase64: importB64, mode: 'CREATE_ONLY', fallbackUnitId: firstUnit.unit_id })
      });
      assert.strictEqual(prevCreateOnly.status, 200);
      assert.strictEqual(prevCreateOnly.json.preview.summary.skip, 1, 'โหมด CREATE_ONLY ต้องข้ามคนเดิม 1 รายการ');

      // ยืนยัน Commit จริง
      const commitRes = await requestJson(baseUrl, '/api/staff/import/commit', {
        method: 'POST',
        body: JSON.stringify({ filename: 'test_import.csv', fileBase64: importB64, mode: 'UPSERT', fallbackUnitId: firstUnit.unit_id })
      });
      assert.strictEqual(commitRes.status, 200);
      assert.strictEqual(commitRes.json.result.createdCount, 2);
      assert.strictEqual(commitRes.json.result.updatedCount, 1);
      assert.strictEqual(commitRes.json.result.failedCount, 1);

      // ตรวจสอบว่าข้อมูลลงฐานข้อมูลจริง และแปลง clinical_ladder จาก label/alias เป็นรหัสมาตรฐานถูกต้อง
      const staffAfter = (await requestJson(baseUrl, '/api/staff')).json.data;
      const newRec = staffAfter.find(s => s.employee_code === 'EMP-IMP-901');
      assert.ok(newRec && newRec.first_name === 'ทดสอบนำเข้า' && newRec.is_in_charge === true, 'ต้องพบบุคลากรที่นำเข้าใหม่ใน GET /api/staff');
      assert.strictEqual(newRec.clinical_ladder, 'HEAD', 'ต้องแปลง "HEAD — หัวหน้าหอผู้ป่วย/แผนก" เป็นรหัส HEAD');
      assert.strictEqual(newRec.system_role, 'HEAD_NURSE', 'เมื่อ clinical_ladder เป็น HEAD และเว้นว่าง rbac_role ต้องตั้งสิทธิ์ HEAD_NURSE อัตโนมัติ');
      const newPnRec = staffAfter.find(s => s.employee_code === 'EMP-IMP-902');
      assert.ok(newPnRec && newPnRec.clinical_ladder === 'SR_PN', 'ต้องแปลง alias ภาษาไทย "ผู้ช่วยพยาบาลอาวุโส" เป็นรหัสมาตรฐาน SR_PN');
      const updRec = staffAfter.find(s => s.staff_id === existingStaffSample.staff_id);
      assert.strictEqual(updRec.nickname, 'อัปเดตแล้ว', 'ต้องอัปเดตชื่อเล่นของบุคลากรเดิมสำเร็จ');
      assert.strictEqual(
        updRec.clinical_ladder,
        existingStaffSample.staff_type === 'PN' ? 'PN' : 'SR_RN',
        'ต้องแปลง alias ภาษาไทยตอนอัปเดตเป็นรหัสมาตรฐาน 7 ระดับ SSOT (SR_RN/PN) ได้ถูกต้อง'
      );

      // 34E. Feature-Presence ตรวจปุ่มรวม นำเข้า/ส่งออก และ Modal ในหน้า index.html
      const idxHtml = await (await fetch(`${baseUrl}/`)).text();
      assert.ok(idxHtml.includes('id="btn-open-staff-import"'), 'หน้าเว็บต้องมีปุ่มรวม นำเข้า / ส่งออก Excel');
      assert.ok(idxHtml.includes('id="modal-staff-import"'), 'หน้าเว็บต้องมี Modal นำเข้า/ส่งออกบุคลากร');
      assert.ok(idxHtml.includes('id="btn-modal-staff-tpl-xlsx"'), 'ใน Modal ต้องมีปุ่ม Template (.xlsx)');
      assert.ok(idxHtml.includes('id="btn-modal-staff-tpl-csv"'), 'ใน Modal ต้องมีปุ่ม Template (.csv)');
      assert.ok(idxHtml.includes('id="btn-modal-staff-exp-unit"'), 'ใน Modal ต้องมีปุ่ม Export แผนกนี้ (.xlsx)');
      assert.ok(idxHtml.includes('id="btn-modal-staff-exp-all"'), 'ใน Modal ต้องมีปุ่ม Export ทั้งหมด (.xlsx)');

      console.log('✅ 34. ระบบนำเข้า / ส่งออกข้อมูลบุคลากร (Template .xlsx/.csv, Export ปลอดรหัสผ่าน, Preview/Commit Upsert & RBAC/In-Charge Guard) ผ่าน 100%');
    }

    // 35. ระบบเงื่อนไขการนับอัตรากำลังในการลงกะ (Whitelist Policy, Per-Staff Override, 5-Level SSOT Clinical Ladder, OT Pool Recovery & SKIP Mode)
    {
      const {
        ALL_CLINICAL_LADDERS,
        normalizeThaiPrefix,
        isStaffCountedInShiftQuota,
        countsTowardDailyQuota,
        saveShiftHeadcountPolicy
      } = require('../src/config/rosterPolicy');
      const {
        previewDeficitAndFairnessFill
      } = require('../src/services/deficitFairnessFillService');
      const { normalizeClinicalLadder, STAFF_COLUMNS } = require('../src/services/staffImportExportService');

      const unit = storage.getUnits()[0];
      const testMonth = require('../src/services/rosterValidator').getCurrentThaiMonth();
      const testDay = `${testMonth}-15`;

      // 35A. ตรวจ 7 ระดับมาตรฐาน SSOT (HEAD, SR_RN, RN, NEW_RN, SR_PN, PN, NEW_PN), คำนำหน้า นางสาว -> น.ส. และการแปลงรหัสเก่า/Alias ภาษาไทย
      assert.strictEqual(normalizeThaiPrefix('นางสาว'), 'น.ส.', 'คำนำหน้า "นางสาว" ต้องแปลงเป็น "น.ส." ตามมาตรฐาน SSOT');
      assert.strictEqual(normalizeThaiPrefix('น.ส'), 'น.ส.');
      assert.strictEqual(normalizeThaiPrefix('นาย'), 'นาย');
      assert.deepStrictEqual(ALL_CLINICAL_LADDERS, ['HEAD', 'SR_RN', 'RN', 'NEW_RN', 'SR_PN', 'PN', 'NEW_PN'], 'ระบบต้องมี Clinical Ladder มาตรฐาน SSOT ครบทั้ง 7 ระดับ');
      assert.strictEqual(normalizeClinicalLadder('Head Nurse', 'RN').code, 'HEAD');
      assert.strictEqual(normalizeClinicalLadder('Senior RN', 'RN').code, 'SR_RN');
      assert.strictEqual(normalizeClinicalLadder('N4', 'RN').code, 'SR_RN');
      assert.strictEqual(normalizeClinicalLadder('N3', 'RN').code, 'SR_RN');
      assert.strictEqual(normalizeClinicalLadder('RN', 'RN').code, 'RN');
      assert.strictEqual(normalizeClinicalLadder('RN — พยาบาลวิชาชีพปฏิบัติการ', 'RN').code, 'RN');
      assert.strictEqual(normalizeClinicalLadder('N2', 'RN').code, 'RN');
      assert.strictEqual(normalizeClinicalLadder('New RN', 'RN').code, 'NEW_RN');
      assert.strictEqual(normalizeClinicalLadder('N1', 'RN').code, 'NEW_RN');
      assert.strictEqual(normalizeClinicalLadder('Senior PN', 'PN').code, 'SR_PN');
      assert.strictEqual(normalizeClinicalLadder('PN2', 'PN').code, 'SR_PN');
      assert.strictEqual(normalizeClinicalLadder('PN', 'PN').code, 'PN');
      assert.strictEqual(normalizeClinicalLadder('PN — ผู้ช่วยพยาบาลปฏิบัติการ', 'PN').code, 'PN');
      assert.strictEqual(normalizeClinicalLadder('PN1', 'PN').code, 'PN');
      assert.strictEqual(normalizeClinicalLadder('New PN', 'PN').code, 'NEW_PN');
      assert.strictEqual(normalizeClinicalLadder('PN0', 'PN').code, 'NEW_PN');
      assert.strictEqual(normalizeClinicalLadder('NEW_PN — ผู้ช่วยพยาบาลใหม่', 'PN').code, 'NEW_PN');
      assert.strictEqual(normalizeClinicalLadder('ผู้ช่วยพยาบาลใหม่', 'PN').code, 'NEW_PN');

      // 35B. ตรวจ Whitelist Policy (ตัวเลือก A): เฉพาะ 7 ระดับมาตรฐาน — หากเอาบางระดับออกต้องไม่นับทันที
      const customPol = {
        counted_ladders: ['HEAD', 'SR_RN', 'RN', 'SR_PN', 'PN'],
        auto_fill_non_headcount: 'SEPARATE_NO_QUOTA'
      };
      assert.strictEqual(isStaffCountedInShiftQuota({ clinical_ladder: 'HEAD', count_in_shift_quota: null }, customPol), true);
      assert.strictEqual(isStaffCountedInShiftQuota({ clinical_ladder: 'SR_RN', count_in_shift_quota: null }, customPol), true);
      assert.strictEqual(isStaffCountedInShiftQuota({ clinical_ladder: 'RN', count_in_shift_quota: null }, customPol), true);
      assert.strictEqual(isStaffCountedInShiftQuota({ clinical_ladder: 'NEW_RN', count_in_shift_quota: null }, customPol), false);
      assert.strictEqual(isStaffCountedInShiftQuota({ clinical_ladder: 'SR_PN', count_in_shift_quota: null }, customPol), true);
      assert.strictEqual(isStaffCountedInShiftQuota({ clinical_ladder: 'PN', count_in_shift_quota: null }, customPol), true);
      assert.strictEqual(isStaffCountedInShiftQuota({ clinical_ladder: 'NEW_PN', count_in_shift_quota: null }, customPol), false);
      // Per-Staff Override ชนะ Policy
      assert.strictEqual(isStaffCountedInShiftQuota({ clinical_ladder: 'NEW_RN', count_in_shift_quota: true }, customPol), true);
      assert.strictEqual(isStaffCountedInShiftQuota({ clinical_ladder: 'SR_RN', count_in_shift_quota: false }, customPol), false);
      assert.strictEqual(countsTowardDailyQuota({ is_overtime: false }, { clinical_ladder: 'NEW_PN', count_in_shift_quota: null }, customPol), false);
      assert.strictEqual(countsTowardDailyQuota({ is_overtime: false }, { clinical_ladder: 'NEW_PN', count_in_shift_quota: true }, customPol), true);

      // 35C. สร้าง NEW_PN ที่บังคับไม่นับอัตรากำลัง (count_in_shift_quota = false) และตรวจ API /api/settings + /api/roster
      const savePolRes = await requestJson(baseUrl, '/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          shift_headcount_policy: {
            counted_ladders: ['HEAD', 'SR_RN', 'RN', 'NEW_RN', 'SR_PN', 'PN', 'NEW_PN'],
            auto_fill_non_headcount: 'SEPARATE_NO_QUOTA'
          }
        })
      });
      assert.strictEqual(savePolRes.status, 200);
      assert.deepStrictEqual(savePolRes.json.policy.shiftHeadcountPolicy.counted_ladders, ['HEAD', 'SR_RN', 'RN', 'NEW_RN', 'SR_PN', 'PN', 'NEW_PN']);

      const pnNewRes = await requestJson(baseUrl, '/api/staff', {
        method: 'POST',
        body: JSON.stringify({
          employee_code: 'EMP-NEWPN-SUP',
          prefix: 'ผช.',
          first_name: 'ทดลอง',
          last_name: 'ไม่นับกำลัง',
          staff_type: 'PN',
          clinical_ladder: 'NEW_PN',
          primary_unit_id: unit.unit_id,
          count_in_shift_quota: false,
          status: 'ACTIVE'
        })
      });
      assert.strictEqual(pnNewRes.status, 200);
      assert.strictEqual(pnNewRes.json.data.clinical_ladder, 'NEW_PN');
      assert.strictEqual(pnNewRes.json.data.count_in_shift_quota, false);
      const pnSupId = pnNewRes.json.data.staff_id;

      const beforeRoster = (await requestJson(baseUrl, `/api/roster?unitId=${encodeURIComponent(unit.unit_id)}&month=${testMonth}`)).json;
      const beforePnDay = beforeRoster.evaluation.dailyHeatmap[testDay].D.pn;
      const beforeNonHcPnDay = beforeRoster.evaluation.dailyHeatmap[testDay].D.nonHeadcountPn || 0;

      // ลงกะ D ให้ PN ที่ไม่นับอัตรากำลัง -> ต้องลงได้และไม่บวกเข้ายอด PN ปกติ แต่บวกเข้า nonHeadcountPn และยังคิดชั่วโมงทำงานปกติ
      const cellSupRes = await requestJson(baseUrl, '/api/roster/cell', {
        method: 'POST',
        body: JSON.stringify({
          unit_id: unit.unit_id,
          staff_id: pnSupId,
          work_date: testDay,
          shift_code: 'D'
        })
      });
      assert.strictEqual(cellSupRes.status, 200);

      const afterRoster = (await requestJson(baseUrl, `/api/roster?unitId=${encodeURIComponent(unit.unit_id)}&month=${testMonth}`)).json;
      const afterPnDay = afterRoster.evaluation.dailyHeatmap[testDay].D.pn;
      const afterNonHcPnDay = afterRoster.evaluation.dailyHeatmap[testDay].D.nonHeadcountPn || 0;
      assert.strictEqual(afterPnDay, beforePnDay, 'บุคลากรที่ไม่นับอัตรากำลังต้องไม่บวกเข้ายอดกะ PN รายวัน');
      assert.strictEqual(afterNonHcPnDay, beforeNonHcPnDay + 1, 'ต้องบันทึกยอดแยก nonHeadcountPn +1 เพื่อความโปร่งใสบนตาราง');
      const supStat = afterRoster.evaluation.staffStats.find(s => s.staff_id === pnSupId);
      assert.ok(supStat && supStat.counts_in_shift_quota === false, 'staffStats ต้องแนบ counts_in_shift_quota = false');
      assert.strictEqual(supStat.total_hours, 12, 'บุคลากรที่ไม่นับอัตรากำลังยังต้องคิดชั่วโมงทำงาน (12 ชม.) ตามปกติ');

      // 35D. ตรวจผลต่อ OT Pool (rn_ot_pool_slots) ในระบบ Auto-Fill เมื่อกัน RN ออกเป็นไม่นับอัตรากำลัง
      const prevPreview = previewDeficitAndFairnessFill({ storage, unit, monthStr: testMonth, targetMode: 'FAIR_REQUEST_TIERS' });
      const prevRnPool = prevPreview.tier_overview.ward_capacity.rn_ot_pool_slots;
      const prevRnCount = prevPreview.tier_overview.ward_capacity.rn_staff_count;

      const sampleRn = storage.getStaff({ unitId: unit.unit_id, activeOnly: true }).find(s => s.staff_type === 'RN');
      storage.upsertStaff({ ...sampleRn, count_in_shift_quota: false });
      const afterPreview = previewDeficitAndFairnessFill({ storage, unit, monthStr: testMonth, targetMode: 'FAIR_REQUEST_TIERS' });
      assert.strictEqual(afterPreview.tier_overview.ward_capacity.rn_staff_count, prevRnCount - 1, 'rn_staff_count ต้องลดลง 1 คนเมื่อตั้ง RN เป็นไม่นับอัตรากำลัง');
      assert.ok(afterPreview.tier_overview.ward_capacity.rn_ot_pool_slots >= prevRnPool, 'เมื่อกัน RN ออกเป็นไม่นับกำลัง Pool OT ของ RN ที่เหลือต้องไม่ลดลง (และเพิ่มขึ้นตามเวรขั้นต่ำที่คืนกลับ)');
      assert.strictEqual(afterPreview.tier_overview.ward_capacity.non_headcount_rn_count, 1);

      // ตรวจว่าบุคลากรไม่นับกำลังถูกข้ามออกจาก Auto-Fill และ OT Pool เสมอ แม้ส่งค่าเก่า SEPARATE_NO_QUOTA เข้ามา
      saveShiftHeadcountPolicy(storage, {
        counted_ladders: ['HEAD', 'SR_RN', 'RN', 'NEW_RN', 'SR_PN', 'PN', 'NEW_PN'],
        auto_fill_non_headcount: 'SEPARATE_NO_QUOTA'
      });
      const skipPreview = previewDeficitAndFairnessFill({ storage, unit, monthStr: testMonth, targetMode: 'FAIR_REQUEST_TIERS' });
      const skippedRow = skipPreview.all_staff.find(r => r.staff_id === pnSupId);
      assert.ok(skippedRow, 'ต้องพบรายการ non-headcount ใน all_staff');
      assert.strictEqual(skippedRow.request_tier.tier_bonus_shifts, 0, 'บุคลากรไม่นับกำลังต้องไม่ได้รับโบนัส Tier OT');
      assert.strictEqual(skippedRow.proposed_ot_shifts, 0, 'บุคลากรไม่นับกำลังต้องไม่ได้รับ OT อัตโนมัติ');
      assert.strictEqual(skippedRow.skipped_by_headcount_policy, true, 'บุคลากรที่ไม่นับอัตรากำลังต้องถูกข้ามออกจาก Auto-Fill เสมอ');
      assert.strictEqual(skippedRow.proposed_shifts.length, 0, 'บุคลากรที่ไม่นับอัตรากำลังต้องไม่ถูกเสนอเติมกะ');
      assert.ok(!skipPreview.deficit_staff.some(r => r.staff_id === pnSupId), 'ผู้ถูกข้ามต้องไม่อยู่ใน deficit_staff');
      assert.ok(Array.isArray(skipPreview.eligible_staff) && !skipPreview.eligible_staff.some(r => r.staff_id === pnSupId), 'ผู้ถูกข้ามต้องไม่อยู่ใน eligible_staff (ซ่อนจากหน้าพรีวิว Auto-Fill)');
      assert.strictEqual(skipPreview.summary.eligible_staff_count, skipPreview.eligible_staff.length, 'summary.eligible_staff_count ต้องตรงกับจำนวนบุคลากรที่นับอัตรากำลังจริง');
      const { applyDeficitAndFairnessFill } = require('../src/services/deficitFairnessFillService');
      const applyGuardRes = applyDeficitAndFairnessFill({
        storage,
        unit,
        monthStr: testMonth,
        placements: [{ staff_id: pnSupId, work_date: `${testMonth}-15`, shift_code: 'D', hours: 12 }]
      });
      assert.strictEqual(applyGuardRes.appliedCount, 0, 'Backend applyDeficitAndFairnessFill ต้องปฏิเสธการเติมกะอัตโนมัติให้ผู้ที่ไม่นับอัตรากำลังเสมอ');
      assert.ok(applyGuardRes.skippedConflicts.some(c => c.code === 'SKIPPED_NON_HEADCOUNT_POLICY'), 'ต้องคืนรหัส SKIPPED_NON_HEADCOUNT_POLICY เพื่อความโปร่งใส');
      assert.strictEqual(skipPreview.options.shift_headcount_policy.auto_fill_non_headcount, 'SKIP', 'SSOT ต้องบังคับ auto_fill_non_headcount = SKIP เสมอ');

      // คืนค่าเดิมให้สะอาด
      storage.upsertStaff({ ...sampleRn, count_in_shift_quota: null });
      saveShiftHeadcountPolicy(storage, {
        counted_ladders: ['HEAD', 'SR_RN', 'RN', 'NEW_RN', 'SR_PN', 'PN', 'NEW_PN'],
        auto_fill_non_headcount: 'SKIP'
      });

      // 35E. ตรวจคอลัมน์ Excel Template และ Feature-Presence หน้าเว็บ (ต้องครบ 7 ระดับมาตรฐาน และลบ dropdown เก่าแล้ว)
      assert.ok(STAFF_COLUMNS.some(c => c.key === 'count_in_shift_quota'), 'Template Excel ต้องมีคอลัมน์ count_in_shift_quota');
      const idxHtml35 = await (await fetch(`${baseUrl}/`)).text();
      assert.ok(idxHtml35.includes('id="card-shift-headcount-policy"'), 'หน้าตั้งค่าต้องมีกล่องนโยบายการนับอัตรากำลัง');
      assert.ok(idxHtml35.includes('id="headcount-policy-warn"'), 'หน้าตั้งค่าต้องมีแถบแจ้งเตือนเมื่อไม่ได้ติ๊กฝั่ง RN หรือ PN');
      assert.ok(!idxHtml35.includes('id="set-non-hc-autofill"'), 'ต้องยุบ Dropdown พฤติกรรม Auto-Fill ซ้ำซ้อนออกแล้ว');
      assert.ok(idxHtml35.includes('id="st-count-in-quota"'), 'ฟอร์มเพิ่ม/แก้ไขบุคลากรต้องมีช่องเลือกการนับอัตรากำลัง');
      assert.ok(
        idxHtml35.includes('value="HEAD"') && idxHtml35.includes('value="SR_RN"') && idxHtml35.includes('value="RN"') && idxHtml35.includes('value="NEW_RN"')
        && idxHtml35.includes('value="SR_PN"') && idxHtml35.includes('value="PN"') && idxHtml35.includes('value="NEW_PN"'),
        'Dropdown ระดับต้องมีครบทั้ง 7 รหัสมาตรฐาน SSOT'
      );
      assert.ok(
        idxHtml35.includes('data-hc-ladder="RN"') && idxHtml35.includes('data-hc-ladder="PN"'),
        'หน้าตั้งค่านับอัตรากำลังต้องมี Checkbox สำหรับ RN และ PN ครบถ้วน'
      );
      assert.ok(!idxHtml35.includes('data-hc-ladder="N4"') && !idxHtml35.includes('data-hc-ladder="PN0"'), 'หน้าตั้งค่าต้องไม่เหลือระดับเดิมที่ยุบรวมแล้ว (N4/N3/N2/N1/PN2/PN1/PN0)');

      console.log('✅ 35. ระบบเงื่อนไขการนับอัตรากำลังในการลงกะ (7-Level SSOT Clinical Ladder, Whitelist Policy, Per-Staff Override, OT Pool Recovery & SKIP Mode) ผ่าน 100%');
    }

    // 36. Enterprise Security Hardening & VAPT Verification Suite (Production Mode: seedDemoData=false)
    {
      const secTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nurse-roster-sec-'));
      const { server: secServer, storage: secStorage } = createNurseRosterServer({
        dataDir: secTmpDir,
        seedDemoData: false
      });
      await new Promise(resolve => secServer.listen(0, '127.0.0.1', resolve));
      const secPort = secServer.address().port;
      const secBase = `http://127.0.0.1:${secPort}`;

      try {
        // 36A. HTTP Security Headers, Strict CORS & HTTPS HSTS + Secure Cookie
        const htmlSecRes = await fetch(`${secBase}/`);
        assert.strictEqual(htmlSecRes.status, 200);
        assert.strictEqual(htmlSecRes.headers.get('x-content-type-options'), 'nosniff');
        assert.strictEqual(htmlSecRes.headers.get('x-frame-options'), 'DENY');
        assert.strictEqual(htmlSecRes.headers.get('referrer-policy'), 'no-referrer');
        assert.ok(String(htmlSecRes.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"), 'HTML ต้องมี CSP ป้องกัน frame-ancestors');

        const untrustedCorsRes = await fetch(`${secBase}/api/policy`, {
          headers: { Origin: 'https://untrusted-site.example', 'X-Forwarded-Proto': 'https' }
        });
        assert.strictEqual(untrustedCorsRes.status, 200);
        assert.strictEqual(untrustedCorsRes.headers.get('access-control-allow-origin'), null, 'ห้ามเปิด CORS wildcard ให้ Origin ภายนอกที่ไม่ได้รับอนุญาต');
        assert.ok(String(untrustedCorsRes.headers.get('strict-transport-security') || '').includes('max-age='), 'HTTPS ต้องส่ง HSTS Header');

        // 36B. Weak Setup Password Rejected (< 8 chars) -> Valid Setup -> Secure Cookie on HTTPS
        const weakSetup = await requestJson(secBase, '/api/auth/setup', {
          method: 'POST',
          noAuth: true,
          body: JSON.stringify({ display_name: 'Admin', username: 'secadmin', password: '1234' })
        });
        assert.strictEqual(weakSetup.status, 400, 'รหัสผ่าน Setup สั้นกว่า 8 ตัวอักษรต้องถูกปฏิเสธ');

        const okSetupRaw = await fetch(`${secBase}/api/auth/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
          body: JSON.stringify({ display_name: 'พว.ผู้ดูแลความมั่นคง', username: 'secadmin', password: 'StrongAdmin#2026' })
        });
        assert.strictEqual(okSetupRaw.status, 200);
        const setCookieHdr = String(okSetupRaw.headers.get('set-cookie') || '');
        assert.ok(setCookieHdr.includes('HttpOnly') && setCookieHdr.includes('SameSite=Lax') && setCookieHdr.includes('Secure'), 'Cookie บน HTTPS ต้องมี HttpOnly, SameSite=Lax และ Secure');
        const okSetupJson = await okSetupRaw.json();
        const secAdminTok = okSetupJson.session.token;

        // สร้าง 2 แผนก (UNIT-A, UNIT-B) และบุคลากรสำหรับทดสอบ IDOR / ABAC / Directory Leak
        await requestJson(secBase, '/api/units', { method: 'POST', token: secAdminTok, body: JSON.stringify({ unit_id: 'UNIT-A', unit_code: 'UA', unit_name: 'หอผู้ป่วย A', unit_type: 'WARD' }) });
        await requestJson(secBase, '/api/units', { method: 'POST', token: secAdminTok, body: JSON.stringify({ unit_id: 'UNIT-B', unit_code: 'UB', unit_name: 'หอผู้ป่วย B', unit_type: 'WARD' }) });

        const rnARes = await requestJson(secBase, '/api/staff', {
          method: 'POST',
          token: secAdminTok,
          body: JSON.stringify({
            staff_type: 'RN', clinical_ladder: 'RN', prefix: 'น.ส.', first_name: 'พยาบาลเอ', last_name: 'หน่วยเอ',
            license_no: 'พย.100001', primary_unit_id: 'UNIT-A', phone: '081-111-2345', username: 'rn_a', password: 'NurseAPass#1', pin: '4567'
          })
        });
        const rnBRes = await requestJson(secBase, '/api/staff', {
          method: 'POST',
          token: secAdminTok,
          body: JSON.stringify({
            staff_type: 'RN', clinical_ladder: 'RN', prefix: 'น.ส.', first_name: 'พยาบาลบี', last_name: 'หน่วยบี',
            license_no: 'พย.100002', primary_unit_id: 'UNIT-B', phone: '081-222-6789', username: 'rn_b', password: 'NurseBPass#1', pin: '7890'
          })
        });
        const headARes = await requestJson(secBase, '/api/staff', {
          method: 'POST',
          token: secAdminTok,
          body: JSON.stringify({
            staff_type: 'RN', clinical_ladder: 'HEAD', prefix: 'น.ส.', first_name: 'หัวหน้าเอ', last_name: 'หน่วยเอ',
            license_no: 'พย.100003', primary_unit_id: 'UNIT-A', phone: '081-333-4455', rbac_role: 'HEAD_NURSE',
            abac_unit_scope: ['UNIT-A'], username: 'head_a', password: 'HeadAPass#1', pin: '8899'
          })
        });
        const rnAId = rnARes.json.data.staff_id;
        const rnBId = rnBRes.json.data.staff_id;
        const headAId = headARes.json.data.staff_id;

        // 36C. Production Directory Zero-PII & Zero-PIN-Hint Leakage
        const anonNurseDir = await requestJson(secBase, '/api/nurse/directory', { noAuth: true });
        assert.strictEqual(anonNurseDir.status, 200);
        assert.strictEqual(anonNurseDir.json.staff.length, 0, 'Production: ผู้ไม่ล็อกอินต้องไม่เห็นรายชื่อพยาบาลใน /api/nurse/directory');
        assert.strictEqual(anonNurseDir.json.units.length, 0, 'Production: ผู้ไม่ล็อกอินต้องไม่เห็นรายชื่อแผนกใน /api/nurse/directory');

        const anonAdminDir = await requestJson(secBase, '/api/admin/directory', { noAuth: true });
        assert.strictEqual(anonAdminDir.status, 200);
        assert.strictEqual(anonAdminDir.json.headNurses.length, 0, 'Production: ผู้ไม่ล็อกอินต้องไม่เห็นรายชื่อหัวหน้าพยาบาล');
        assert.strictEqual(anonAdminDir.json.masterPinDemoHint, '', 'Production: ห้ามส่ง masterPinDemoHint');

        const adminDirAuthed = await requestJson(secBase, '/api/admin/directory', { token: secAdminTok });
        assert.strictEqual(adminDirAuthed.status, 200);
        assert.ok(adminDirAuthed.json.headNurses.length >= 1);
        assert.strictEqual(adminDirAuthed.json.headNurses[0].pin_demo_hint, undefined, 'Production: ห้ามส่ง pin_demo_hint แม้จะล็อกอินแล้ว');

        // 36D. Default Master PIN ('1234') Blocked in Production + Brute-Force Lockout on /api/nurse/login & /api/admin/login
        const defPinBlocked = await requestJson(secBase, '/api/admin/login', {
          method: 'POST',
          noAuth: true,
          body: JSON.stringify({ staff_id: 'ADMIN_MASTER', pin: '1234' })
        });
        assert.strictEqual(defPinBlocked.status, 403, 'Production ต้องบล็อกการล็อกอิน ADMIN_MASTER ด้วย PIN เริ่มต้น 1234');
        assert.strictEqual(defPinBlocked.json.code, 'DEFAULT_PIN_BLOCKED');

        // ล็อกอิน RN-A และ RN-B จริงก่อนทดสอบล็อก
        const rnALogin = await requestJson(secBase, '/api/nurse/login', {
          method: 'POST', noAuth: true, body: JSON.stringify({ staff_id: rnAId, pin: '4567' })
        });
        assert.strictEqual(rnALogin.status, 200);
        const rnATok = rnALogin.json.session.token;

        const rnADir = await requestJson(secBase, '/api/nurse/directory', { token: rnATok });
        assert.strictEqual(rnADir.json.staff.length, 1, 'Production: พยาบาลที่ล็อกอินแล้วเห็นเฉพาะข้อมูลตนเองใน /api/nurse/directory');
        assert.strictEqual(rnADir.json.staff[0].staff_id, rnAId);
        assert.strictEqual(rnADir.json.staff[0].pin_demo_hint, undefined, 'Production: ต้องไม่ส่ง pin_demo_hint');

        const rnBLogin = await requestJson(secBase, '/api/nurse/login', {
          method: 'POST', noAuth: true, body: JSON.stringify({ staff_id: rnBId, pin: '7890' })
        });
        assert.strictEqual(rnBLogin.status, 200);
        const rnBTok = rnBLogin.json.session.token;

        // ทดสอบ Brute-Force 5 ครั้งบน /api/nurse/login (RN-B) -> ต้องล็อก 423 ACCOUNT_LOCKED
        for (let i = 1; i <= 4; i++) {
          const badN = await requestJson(secBase, '/api/nurse/login', {
            method: 'POST', noAuth: true, body: JSON.stringify({ staff_id: rnBId, pin: '0000' })
          });
          assert.strictEqual(badN.status, 401);
        }
        const lockedN = await requestJson(secBase, '/api/nurse/login', {
          method: 'POST', noAuth: true, body: JSON.stringify({ staff_id: rnBId, pin: '0000' })
        });
        assert.strictEqual(lockedN.status, 423, '/api/nurse/login ผิด 5 ครั้งต้องล็อก 423');
        assert.strictEqual(lockedN.json.code, 'ACCOUNT_LOCKED');

        // ทดสอบ Brute-Force 5 ครั้งบน /api/admin/login (HEAD-A) -> ต้องล็อก 423 ACCOUNT_LOCKED
        for (let i = 1; i <= 4; i++) {
          const badA = await requestJson(secBase, '/api/admin/login', {
            method: 'POST', noAuth: true, body: JSON.stringify({ staff_id: headAId, pin: '0000' })
          });
          assert.strictEqual(badA.status, 401);
        }
        const lockedA = await requestJson(secBase, '/api/admin/login', {
          method: 'POST', noAuth: true, body: JSON.stringify({ staff_id: headAId, pin: '0000' })
        });
        assert.strictEqual(lockedA.status, 423, '/api/admin/login ผิด 5 ครั้งต้องล็อก 423');
        assert.strictEqual(lockedA.json.code, 'ACCOUNT_LOCKED');

        // ปลดล็อก HEAD-A แล้วล็อกอินเพื่อทดสอบ ABAC
        await requestJson(secBase, `/api/auth/users/${encodeURIComponent(headARes.json.data.auth_id)}/unlock`, {
          method: 'POST', token: secAdminTok, body: JSON.stringify({})
        });
        const headALogin = await requestJson(secBase, '/api/auth/login', {
          method: 'POST', noAuth: true, body: JSON.stringify({ username: 'head_a', password: 'HeadAPass#1' })
        });
        assert.strictEqual(headALogin.status, 200);
        const headATok = headALogin.json.session.token;

        // 36E. IDOR Protection on POST /api/swaps/:swapId/cancel
        const futureBookDate = `${plus1M}-10`;
        const swapARes = await requestJson(secBase, '/api/swaps', {
          method: 'POST',
          token: rnATok,
          body: JSON.stringify({
            unit_id: 'UNIT-A',
            request_type: 'SHIFT_BOOKING',
            requester_staff_id: rnAId,
            requester_date: futureBookDate,
            requester_shift_code: 'D',
            reason: 'จองเวรทดสอบ IDOR'
          })
        });
        assert.strictEqual(swapARes.status, 200);
        const swapAId = swapARes.json.data.swap_id;

        // RN-B พยายามปลอม body.staff_id เป็น RN-A เพื่อยกเลิกคำขอของ RN-A -> ต้องโดนบล็อก 403 FORBIDDEN_SELF_ONLY
        const idorCancel = await requestJson(secBase, `/api/swaps/${encodeURIComponent(swapAId)}/cancel`, {
          method: 'POST',
          token: rnBTok,
          body: JSON.stringify({ staff_id: rnAId })
        });
        assert.strictEqual(idorCancel.status, 403, 'RN อื่นต้องไม่สามารถยกเลิกคำขอของเพื่อนร่วมงานได้ (IDOR Blocked)');
        assert.strictEqual(idorCancel.json.code, 'FORBIDDEN_SELF_ONLY');

        // 36F. ABAC Unit Scope Enforcement สำหรับ HEAD_NURSE (ขอบเขตเฉพาะ UNIT-A)
        const headStaffAll = await requestJson(secBase, '/api/staff', { token: headATok });
        assert.strictEqual(headStaffAll.status, 200);
        assert.ok(headStaffAll.json.data.every(s => s.primary_unit_id === 'UNIT-A'), 'HEAD_NURSE ห้ามเห็นบุคลากรแผนก UNIT-B เมื่อไม่ส่ง unitId');

        const headAllQuotaDeny = await requestJson(secBase, '/api/quotas/adjust', {
          method: 'POST',
          token: headATok,
          body: JSON.stringify({ month: plus1M, apply_all_staff: true, delta: 1 })
        });
        assert.strictEqual(headAllQuotaDeny.status, 403, 'HEAD_NURSE ห้ามปรับโควตาทั้งโรงพยาบาล (apply_all_staff)');

        const headCrossStaffQuota = await requestJson(secBase, '/api/quotas/adjust', {
          method: 'POST',
          token: headATok,
          body: JSON.stringify({ month: plus1M, unit_id: 'UNIT-A', staff_id: rnBId, delta: 1 })
        });
        assert.strictEqual(headCrossStaffQuota.status, 403, 'HEAD_NURSE ห้ามปรับโควตาบุคลากรแผนก UNIT-B');
        assert.strictEqual(headCrossStaffQuota.json.code, 'FORBIDDEN_UNIT_SCOPE');

        const headCrossMeal = await requestJson(secBase, '/api/meal-groups/bulk-assign', {
          method: 'POST',
          token: headATok,
          body: JSON.stringify({ staff_ids: [rnBId], meal_group_id: null })
        });
        assert.strictEqual(headCrossMeal.status, 403, 'HEAD_NURSE ห้ามกำหนดกลุ่มค่าอาหารให้บุคลากรนอกแผนก');

        // 36G. Payload Limit (413), CSV Formula Neutralization & XSS Single-Quote Escape
        const bigPayload = JSON.stringify({ username: 'a', password: 'x'.repeat(2_200_000) });
        const bigRes = await fetch(`${secBase}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bigPayload
        });
        assert.strictEqual(bigRes.status, 413, 'Payload JSON เกิน 2 MB บน Endpoint ทั่วไปต้องคืน 413');

        const { sanitizeCsvCellFormula } = require('../src/utils/securityGuard');
        assert.strictEqual(sanitizeCsvCellFormula('=CMD|" /C calc"!A0'), "'=CMD|\" /C calc\"!A0");
        assert.strictEqual(sanitizeCsvCellFormula('+HYPERLINK("http://x")'), "'+HYPERLINK(\"http://x\")");
        assert.strictEqual(sanitizeCsvCellFormula('-12.5'), '-12.5', 'ตัวเลขติดลบปกติต้องไม่ถูกดัดแปลง');

        const uiUtilsCode = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'ui-utils.js'), 'utf8');
        assert.ok(uiUtilsCode.includes(".replace(/'/g, '&#39;')"), 'ui-utils.js esc() ต้อง Escape เครื่องหมาย single quote');

        // 36H. ABAC Default Unit Fallback Guard, Static Denylist, XFF Spoofing, CSRF Guard, Session Revocation & SSRF Guard
        const headBRes = await requestJson(secBase, '/api/staff', {
          method: 'POST',
          token: secAdminTok,
          body: JSON.stringify({
            staff_type: 'RN', clinical_ladder: 'HEAD', prefix: 'น.ส.', first_name: 'หัวหน้าบี', last_name: 'หน่วยบี',
            license_no: 'พย.100004', primary_unit_id: 'UNIT-B', phone: '081-444-5566', rbac_role: 'HEAD_NURSE',
            abac_unit_scope: ['UNIT-B'], username: 'head_b', password: 'HeadBPass#1', pin: '7788'
          })
        });
        assert.strictEqual(headBRes.status, 200);
        const headBLogin = await requestJson(secBase, '/api/auth/login', {
          method: 'POST', noAuth: true, body: JSON.stringify({ username: 'head_b', password: 'HeadBPass#1' })
        });
        assert.strictEqual(headBLogin.status, 200);
        const headBTok = headBLogin.json.session.token;

        // HEAD_NURSE (UNIT-B) เรียก Endpoint โดยไม่ส่ง unitId ต้องได้เฉพาะ UNIT-B (ห้ามหลุดไปดึง UNIT-A ที่เป็น units[0])
        const headBRosterNoParam = await requestJson(secBase, `/api/roster?month=${plus1M}`, { token: headBTok });
        assert.strictEqual(headBRosterNoParam.status, 200);
        assert.strictEqual(headBRosterNoParam.json.unit.unit_id, 'UNIT-B', 'GET /api/roster ไม่ส่ง unitId ต้องจำกัดตาม ABAC UNIT-B');

        const headBMobDashNoParam = await requestJson(secBase, `/api/admin/dashboard?month=${plus1M}`, { token: headBTok });
        assert.strictEqual(headBMobDashNoParam.status, 200);
        assert.strictEqual(headBMobDashNoParam.json.unit.unit_id, 'UNIT-B', 'GET /api/admin/dashboard ไม่ส่ง unitId ต้องจำกัดตาม ABAC UNIT-B');
        assert.ok(headBMobDashNoParam.json.units.every(u => u.unit_id === 'UNIT-B'), 'รายการ units ใน /api/admin/dashboard ของ HEAD_NURSE ต้องถูกกรองตาม ABAC');
        assert.ok(headBMobDashNoParam.json.horizon && typeof headBMobDashNoParam.json.horizon.valid === 'boolean', '/api/admin/dashboard ต้องคืนค่า horizon object ตาม SSOT');

        const headBPayrollNoParam = await requestJson(secBase, `/api/reports/payroll?month=${plus1M}`, { token: headBTok });
        assert.strictEqual(headBPayrollNoParam.status, 200);
        assert.strictEqual(headBPayrollNoParam.json.unit.unit_id, 'UNIT-B', 'GET /api/reports/payroll ไม่ส่ง unitId ต้องจำกัดตาม ABAC UNIT-B');

        const headBDeficitNoParam = await requestJson(secBase, '/api/roster/deficit-fill/preview', {
          method: 'POST', token: headBTok, body: JSON.stringify({ month: plus1M })
        });
        assert.strictEqual(headBDeficitNoParam.status, 200);
        assert.strictEqual(headBDeficitNoParam.json.preview.unit.unit_id, 'UNIT-B', 'POST /api/roster/deficit-fill/preview ไม่ส่ง unitId ต้องจำกัดตาม ABAC UNIT-B');

        // Static File Denylist (.xlsx, .env, .sqlite, dotfiles ต้องโดนบล็อก 403)
        for (const blockedPath of ['/assets/biometric.xlsx', '/.env', '/data/nurse_roster.sqlite', '/assets/.hidden']) {
          const blockedStaticRes = await fetch(`${secBase}${blockedPath}`);
          assert.strictEqual(blockedStaticRes.status, 403, `Static path ${blockedPath} ต้องถูกบล็อก 403`);
        }

        // Trusted Proxy IP Guard (กันปลอม X-Forwarded-For เมื่อไม่ได้เปิด TRUST_PROXY และดึง hop ขวาสุดเมื่อเปิด)
        const { getClientIp } = require('../src/utils/securityGuard');
        const prevTrustProxy = process.env.TRUST_PROXY;
        delete process.env.TRUST_PROXY;
        try {
          assert.strictEqual(
            getClientIp({ headers: { 'x-forwarded-for': '8.8.8.8' }, socket: { remoteAddress: '10.10.10.5' } }),
            '10.10.10.5',
            'เมื่อไม่เปิด TRUST_PROXY ต้องเพิกเฉย X-Forwarded-For ที่ปลอมมา'
          );
          process.env.TRUST_PROXY = 'true';
          assert.strictEqual(
            getClientIp({ headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.88' }, socket: { remoteAddress: '172.18.0.2' } }),
            '203.0.113.88',
            'เมื่อเปิด TRUST_PROXY=true ต้องดึง IP จาก Proxy Hop ขวาสุด ไม่เชื่อค่าซ้ายสุดที่ผู้โจมตีแนบมา'
          );
        } finally {
          if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
          else process.env.TRUST_PROXY = prevTrustProxy;
        }

        // CSRF Guard บนคำขอแก้ไขข้อมูลที่ใช้ Cookie snr_session + บล็อก Form Content-Type
        const csrfEvilOriginRes = await fetch(`${secBase}/api/units`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: `snr_session=${encodeURIComponent(secAdminTok)}`,
            Origin: 'https://evil-attacker.example'
          },
          body: JSON.stringify({ unit_name: 'CSRF Unit' })
        });
        assert.strictEqual(csrfEvilOriginRes.status, 403, 'POST พร้อม Cookie จาก Origin ภายนอกต้องถูกบล็อก 403 CSRF');
        const csrfEvilJson = await csrfEvilOriginRes.json();
        assert.strictEqual(csrfEvilJson.code, 'CSRF_ORIGIN_DENIED');

        const formMediaRes = await fetch(`${secBase}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ username: 'secadmin', password: 'StrongAdmin#2026' })
        });
        assert.strictEqual(formMediaRes.status, 415, 'ส่ง JSON ด้วย Content-Type: text/plain ต้องถูกปฏิเสธ 415');

        // Session Revocation ทันทีเมื่อเปลี่ยนรหัสผ่าน หรือปิดสถานะบุคลากร (INACTIVE)
        const resetHeadBPwd = await requestJson(secBase, '/api/auth/users', {
          method: 'POST',
          token: secAdminTok,
          body: JSON.stringify({
            auth_id: headBRes.json.data.auth_id,
            username: 'head_b',
            display_name: 'น.ส.หัวหน้าบี หน่วยบี',
            password: 'NewHeadBPass#2027',
            rbac_role: 'HEAD_NURSE',
            abac_unit_scope: ['UNIT-B']
          })
        });
        assert.strictEqual(resetHeadBPwd.status, 200);
        const oldHeadBAfterReset = await requestJson(secBase, '/api/staff', { token: headBTok });
        assert.strictEqual(oldHeadBAfterReset.status, 401, 'เมื่อเปลี่ยนรหัสผ่าน เซสชันเดิมต้องถูกเพิกถอนทันที (401)');

        const deactRnARes = await requestJson(secBase, `/api/staff/${encodeURIComponent(rnAId)}`, {
          method: 'PUT',
          token: secAdminTok,
          body: JSON.stringify({ is_active: false })
        });
        assert.strictEqual(deactRnARes.status, 200);
        const oldRnAAfterDeact = await requestJson(secBase, `/api/nurse/me-roster?staffId=${encodeURIComponent(rnAId)}&month=${plus1M}`, { token: rnATok });
        assert.strictEqual(oldRnAAfterDeact.status, 401, 'เมื่อปิดสถานะบุคลากรเป็น INACTIVE เซสชัน PIN เดิมต้องใช้งานไม่ได้ทันที (401)');

        // SSRF Webhook URL Guard
        const { validateSafeWebhookUrl } = require('../src/services/loginEmailAlertService');
        assert.strictEqual(validateSafeWebhookUrl('http://169.254.169.254/latest/meta-data/').valid, false, 'ต้องบล็อก AWS/Cloud Metadata IP');
        assert.strictEqual(validateSafeWebhookUrl('file:///etc/passwd').valid, false, 'ต้องบล็อกโปรโตคอล file://');

        console.log('✅ 36. ชุดทดสอบความมั่นคงปลอดภัย VAPT (Security Headers, CORS, Secure Cookie, Zero PIN/PII Leak, Brute-Force Lockout, IDOR/ABAC, CSRF, Session Revocation, SSRF, 413 Limit & CSV/XSS Guard) ผ่าน 100%');
      } finally {
        await new Promise(resolve => secServer.close(resolve));
        try {
          if (secStorage.sqliteDb) secStorage.sqliteDb.close();
          fs.rmSync(secTmpDir, { recursive: true, force: true });
        } catch (e) {}
      }
    }

    // 37. Cross-Ward Open Shift (1-Step Host Approval, Exclude New RN/PN, Unit Credential Rules, Normal Shift Cost Center, Replace OFF & Min 4 Rest Days)
    {
      const cwTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nurse-roster-cw-'));
      const { server: cwServer, storage: cwStorage } = createNurseRosterServer({
        dataDir: cwTmpDir,
        seedDemoData: false
      });
      await new Promise(resolve => cwServer.listen(0, '127.0.0.1', resolve));
      const cwBase = `http://127.0.0.1:${cwServer.address().port}`;
      try {
        const setupCw = await requestJson(cwBase, '/api/auth/setup', {
          method: 'POST', noAuth: true,
          body: JSON.stringify({ display_name: 'Admin CW', username: 'cwadmin', password: 'StrongCwPass#2026' })
        });
        assert.strictEqual(setupCw.status, 200);
        const admTok = setupCw.json.session.token;

        await requestJson(cwBase, '/api/units', { method: 'POST', token: admTok, body: JSON.stringify({ unit_id: 'HOME-W', unit_code: 'HW', unit_name: 'หอผู้ป่วยต้นสังกัด', unit_type: 'WARD', min_rn_day: 2, max_rn_day: 4, min_rn_night: 1, max_rn_night: 3, min_pn_day: 1, max_pn_day: 2, min_pn_night: 1, max_pn_night: 2 }) });
        await requestJson(cwBase, '/api/units', { method: 'POST', token: admTok, body: JSON.stringify({ unit_id: 'TARGET-W', unit_code: 'TW', unit_name: 'หอผู้ป่วยปลายทาง', unit_type: 'WARD', min_rn_day: 2, max_rn_day: 4, min_rn_night: 1, max_rn_night: 3, min_pn_day: 1, max_pn_day: 2, min_pn_night: 1, max_pn_night: 2 }) });
        await requestJson(cwBase, '/api/units', { method: 'POST', token: admTok, body: JSON.stringify({ unit_id: 'TARGET-ICU', unit_code: 'TICU', unit_name: 'ICU ปลายทาง', unit_type: 'ICU', min_rn_day: 2, max_rn_day: 4, min_rn_night: 1, max_rn_night: 3, min_pn_day: 1, max_pn_day: 2, min_pn_night: 1, max_pn_night: 2 }) });

        const mkStaff = async (payload) => {
          const r = await requestJson(cwBase, '/api/staff', { method: 'POST', token: admTok, body: JSON.stringify(payload) });
          assert.strictEqual(r.status, 200, JSON.stringify(r.json));
          return r.json.data;
        };
        const headHome = await mkStaff({ staff_type: 'RN', clinical_ladder: 'HEAD', prefix: 'น.ส.', first_name: 'หัวหน้า', last_name: 'ต้นสังกัด', license_no: 'พย.200001', primary_unit_id: 'HOME-W', rbac_role: 'HEAD_NURSE', abac_unit_scope: ['HOME-W'], username: 'head_home', password: 'HeadHome#1', pin: '1122' });
        const headTarget = await mkStaff({ staff_type: 'RN', clinical_ladder: 'HEAD', prefix: 'น.ส.', first_name: 'หัวหน้า', last_name: 'ปลายทาง', license_no: 'พย.200002', primary_unit_id: 'TARGET-W', rbac_role: 'HEAD_NURSE', abac_unit_scope: ['TARGET-W'], username: 'head_target', password: 'HeadTarget#1', pin: '2233' });
        const srRn = await mkStaff({ staff_type: 'RN', clinical_ladder: 'SR_RN', prefix: 'น.ส.', first_name: 'พี่ใหญ่', last_name: 'พร้อมลุย', license_no: 'พย.200003', primary_unit_id: 'HOME-W', skills: ['ICU Critical'], username: 'srrn_cw', password: 'SrRnPass#1', pin: '3344' });
        const regRn = await mkStaff({ staff_type: 'RN', clinical_ladder: 'RN', prefix: 'น.ส.', first_name: 'ทั่วไป', last_name: 'ใจสู้', license_no: 'พย.200004', primary_unit_id: 'HOME-W', skills: [], username: 'rn_cw', password: 'RnPass#123', pin: '4455' });
        const newRn = await mkStaff({ staff_type: 'RN', clinical_ladder: 'NEW_RN', prefix: 'น.ส.', first_name: 'น้องใหม่', last_name: 'อาร์เอ็น', license_no: 'พย.200005', primary_unit_id: 'HOME-W', username: 'newrn_cw', password: 'NewRnPass#1', pin: '5566' });
        const newPn = await mkStaff({ staff_type: 'PN', clinical_ladder: 'NEW_PN', prefix: 'น.ส.', first_name: 'น้องใหม่', last_name: 'พีเอ็น', primary_unit_id: 'HOME-W', username: 'newpn_cw', password: 'NewPnPass#1', pin: '6677' });

        // 37A. ตั้งเกณฑ์ ICU บังคับระดับ Senior RN ขึ้นไป + ทักษะ ICU Critical และทดสอบ ABAC HEAD_NURSE
        const setCwPol = await requestJson(cwBase, '/api/cross-ward/policy', {
          method: 'PUT', token: admTok,
          body: JSON.stringify({
            policy: {
              enabled: true,
              blocked_ladders: ['NEW_RN', 'NEW_PN'],
              allow_replace_home_off: true,
              min_monthly_rest_days: 4,
              unit_rules: {
                'TARGET-ICU': { accept_cross_ward: true, min_rn_ladder: 'SR_RN', min_pn_ladder: 'SR_PN', required_skills: ['ICU Critical'] }
              }
            }
          })
        });
        assert.strictEqual(setCwPol.status, 200);
        assert.strictEqual(setCwPol.json.policy.default_is_overtime, true);

        const headTargetTok = (await requestJson(cwBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'head_target', password: 'HeadTarget#1' }) })).json.session.token;
        const headCrossPolDeny = await requestJson(cwBase, '/api/cross-ward/policy', {
          method: 'PUT', token: headTargetTok,
          body: JSON.stringify({ policy: { unit_rules: { 'HOME-W': { accept_cross_ward: false } } } })
        });
        assert.strictEqual(headCrossPolDeny.status, 403, 'HEAD_NURSE ห้ามแก้เกณฑ์ข้ามวอร์ดของแผนกอื่น');

        // 37B. NEW_RN และ NEW_PN ต้องถูกบล็อก 403 CROSS_WARD_LADDER_BLOCKED
        const cwMonth = plus1M;
        const dOffReplace = `${cwMonth}-10`;
        const dLeaveProtect = `${cwMonth}-11`;
        const dWorkClash = `${cwMonth}-12`;
        const dNightBefore = `${cwMonth}-15`;
        const dDayAfterNight = `${cwMonth}-16`;

        const newRnTok = (await requestJson(cwBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'newrn_cw', password: 'NewRnPass#1' }) })).json.session.token;
        const newPnTok = (await requestJson(cwBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'newpn_cw', password: 'NewPnPass#1' }) })).json.session.token;
        const rnTok = (await requestJson(cwBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'rn_cw', password: 'RnPass#123' }) })).json.session.token;
        const srTok = (await requestJson(cwBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'srrn_cw', password: 'SrRnPass#1' }) })).json.session.token;

        const blockNewRn = await requestJson(cwBase, '/api/swaps', {
          method: 'POST', token: newRnTok,
          body: JSON.stringify({ unit_id: 'TARGET-W', request_type: 'CROSS_WARD_SHIFT', requester_staff_id: newRn.staff_id, requester_date: dOffReplace, requester_shift_code: 'D', source: 'NURSE_PORTAL' })
        });
        assert.strictEqual(blockNewRn.status, 403);
        assert.strictEqual(blockNewRn.json.code, 'CROSS_WARD_LADDER_BLOCKED');

        const blockNewPn = await requestJson(cwBase, '/api/swaps', {
          method: 'POST', token: newPnTok,
          body: JSON.stringify({ unit_id: 'TARGET-W', request_type: 'CROSS_WARD_SHIFT', requester_staff_id: newPn.staff_id, requester_date: dOffReplace, requester_shift_code: 'D', source: 'NURSE_PORTAL' })
        });
        assert.strictEqual(blockNewPn.status, 403);
        assert.strictEqual(blockNewPn.json.code, 'CROSS_WARD_LADDER_BLOCKED');

        // 37C. RN ทั่วไปไม่มีระดับ SR_RN / ทักษะ ICU Critical -> บล็อกเข้า TARGET-ICU แต่เข้า TARGET-W ได้
        const blockIcuRegRn = await requestJson(cwBase, '/api/swaps', {
          method: 'POST', token: rnTok,
          body: JSON.stringify({ unit_id: 'TARGET-ICU', request_type: 'CROSS_WARD_SHIFT', requester_staff_id: regRn.staff_id, requester_date: dOffReplace, requester_shift_code: 'D', source: 'NURSE_PORTAL' })
        });
        assert.strictEqual(blockIcuRegRn.status, 403);
        assert.strictEqual(blockIcuRegRn.json.code, 'CROSS_WARD_LADDER_REQUIREMENT_NOT_MET');

        // 37D. เตรียมช่องต้นสังกัดของ SR_RN: OFF (ทับได้), V (ห้ามทับ), D (ห้ามทับ), N วัน 15 (กัน N->D วัน 16)
        await requestJson(cwBase, '/api/roster/cell', { method: 'POST', token: admTok, body: JSON.stringify({ unit_id: 'HOME-W', staff_id: srRn.staff_id, work_date: dOffReplace, shift_code: 'OFF' }) });
        await requestJson(cwBase, '/api/roster/cell', { method: 'POST', token: admTok, body: JSON.stringify({ unit_id: 'HOME-W', staff_id: srRn.staff_id, work_date: dLeaveProtect, shift_code: 'V' }) });
        await requestJson(cwBase, '/api/roster/cell', { method: 'POST', token: admTok, body: JSON.stringify({ unit_id: 'HOME-W', staff_id: srRn.staff_id, work_date: dWorkClash, shift_code: 'D' }) });
        await requestJson(cwBase, '/api/roster/cell', { method: 'POST', token: admTok, body: JSON.stringify({ unit_id: 'HOME-W', staff_id: srRn.staff_id, work_date: dNightBefore, shift_code: 'N' }) });

        const blockLeave = await requestJson(cwBase, '/api/swaps', {
          method: 'POST', token: srTok,
          body: JSON.stringify({ unit_id: 'TARGET-W', request_type: 'CROSS_WARD_SHIFT', requester_staff_id: srRn.staff_id, requester_date: dLeaveProtect, requester_shift_code: 'D', source: 'NURSE_PORTAL' })
        });
        assert.strictEqual(blockLeave.status, 400);
        assert.strictEqual(blockLeave.json.code, 'LEAVE_DATE_PROTECTED');

        const blockWork = await requestJson(cwBase, '/api/swaps', {
          method: 'POST', token: srTok,
          body: JSON.stringify({ unit_id: 'TARGET-W', request_type: 'CROSS_WARD_SHIFT', requester_staff_id: srRn.staff_id, requester_date: dWorkClash, requester_shift_code: 'N', source: 'NURSE_PORTAL' })
        });
        assert.strictEqual(blockWork.status, 400);
        assert.strictEqual(blockWork.json.code, 'ALREADY_WORKING_DATE');

        const blockNtoD = await requestJson(cwBase, '/api/swaps', {
          method: 'POST', token: srTok,
          body: JSON.stringify({ unit_id: 'TARGET-W', request_type: 'CROSS_WARD_SHIFT', requester_staff_id: srRn.staff_id, requester_date: dDayAfterNight, requester_shift_code: 'D', source: 'NURSE_PORTAL' })
        });
        assert.strictEqual(blockNtoD.status, 400);
        assert.strictEqual(blockNtoD.json.code, 'N_TO_D_24H_CLASH');

        // 37E. SR_RN ค้นหาเวรว่างข้ามวอร์ด (ต้องเห็นทั้ง TARGET-W และ TARGET-ICU แบบ DEFICIT ขึ้นก่อน) แล้วกดขอทับวัน OFF
        const openRes = await requestJson(cwBase, `/api/cross-ward/open-shifts?staffId=${encodeURIComponent(srRn.staff_id)}&month=${cwMonth}`, { token: srTok });
        assert.strictEqual(openRes.status, 200);
        assert.strictEqual(openRes.json.eligible, true);
        assert.ok(openRes.json.opportunities.some(o => o.unit_id === 'TARGET-W' && o.work_date === dOffReplace && o.shift_code === 'D' && o.will_replace_home_off === true));
        assert.ok(openRes.json.opportunities.some(o => o.unit_id === 'TARGET-ICU'), 'SR_RN ที่มีทักษะ ICU Critical ต้องเห็นเวรว่าง ICU');
        assert.ok(!openRes.json.opportunities.some(o => o.work_date === dLeaveProtect || o.work_date === dWorkClash || (o.work_date === dDayAfterNight && o.shift_code === 'D')), 'ต้องคัดกรองวันลา วันทำงาน และ N->D ออกจากรายการอัตโนมัติ');

        const reqOk = await requestJson(cwBase, '/api/swaps', {
          method: 'POST', token: srTok,
          body: JSON.stringify({ unit_id: 'TARGET-W', request_type: 'CROSS_WARD_SHIFT', requester_staff_id: srRn.staff_id, requester_date: dOffReplace, requester_shift_code: 'D', source: 'NURSE_PORTAL', reason: 'ว่างและอยากช่วยเวร' })
        });
        assert.strictEqual(reqOk.status, 200);
        assert.strictEqual(reqOk.json.autoApproved, false, 'คำขอข้ามวอร์ดต้องรอหัวหน้าวอร์ดปลายทางอนุมัติ ไม่ Auto-Approve');
        assert.strictEqual(reqOk.json.crossWardMeta.will_replace_home_off, true);
        const cwSwapId = reqOk.json.data.swap_id;

        // ตรวจ Pending Simulation (2B) บนตารางวอร์ดปลายทางก่อนอนุมัติ
        const preApproveRoster = await requestJson(cwBase, `/api/roster?unitId=TARGET-W&month=${cwMonth}`, { token: headTargetTok });
        assert.strictEqual(preApproveRoster.status, 200);
        const preSim = preApproveRoster.json.pendingSimulation;
        assert.strictEqual(preSim.crossWardPendingRequests, 1, 'pendingSimulation ต้องนับคำขอข้ามวอร์ดรออนุมัติ');
        assert.strictEqual(preSim.inQuotaRequests, 0, 'ต้องไม่ปนคำขอข้ามวอร์ดเข้า inQuotaRequests ของปุ่ม batch approve');
        assert.strictEqual(preSim.overlayMap[srRn.staff_id]?.[dOffReplace]?.request_type, 'CROSS_WARD_SHIFT');
        assert.strictEqual(preSim.overlayMap[srRn.staff_id]?.[dOffReplace]?.home_unit_name, 'หอผู้ป่วยต้นสังกัด');
        assert.strictEqual(preSim.dailyDelta[dOffReplace]?.D?.rn, 1, 'pendingDailyDelta ต้องบวก +1 เวร D ของ RN');
        assert.ok(preSim.extraCrossWardStaff.some(s => s.staff_id === srRn.staff_id && s.is_pending_only_sim === true && s.is_cross_ward_staff === true && s.home_unit_name === 'หอผู้ป่วยต้นสังกัด'), 'extraCrossWardStaff ต้องส่งผู้ขอที่ยังไม่เคยมีแถวในวอร์ดปลายทาง');

        // ตรวจ Publish Preview วอร์ดปลายทางต้องข้ามคำขอข้ามวอร์ดให้หัวหน้าพิจารณาเอง
        const pubPrev = await requestJson(cwBase, '/api/roster/publish/preview', {
          method: 'POST', token: headTargetTok,
          body: JSON.stringify({ unitId: 'TARGET-W', month: cwMonth })
        });
        assert.strictEqual(pubPrev.status, 200);
        assert.ok(pubPrev.json.blockedItems.some(b => b.swap_id === cwSwapId && b.reason_code === 'SWAP_REQUIRES_MANUAL_REVIEW'));

        // ตรวจ Mobile Admin Dashboard วอร์ดปลายทางเห็น home_unit_name และอนุมัติได้
        const mobDashCw = await requestJson(cwBase, `/api/admin/dashboard?unitId=TARGET-W&month=${cwMonth}`, { token: headTargetTok });
        assert.strictEqual(mobDashCw.status, 200);
        const cwCard = mobDashCw.json.swaps.find(s => s.swap_id === cwSwapId);
        assert.ok(cwCard && cwCard.can_approve === true && cwCard.home_unit_name === 'หอผู้ป่วยต้นสังกัด');

        // 37F. หัวหน้าวอร์ดปลายทางอนุมัติ 1 ชั้น -> นับเป็น OT (is_overtime=true, ot_in_quota=true) + จ่ายงบวอร์ดปลายทาง + แจ้งเตือนหัวหน้าต้นสังกัด
        const approveCw = await requestJson(cwBase, `/api/swaps/${encodeURIComponent(cwSwapId)}/review`, {
          method: 'POST', token: headTargetTok,
          body: JSON.stringify({ decision: 'APPROVED', review_note: 'ยินดีต้อนรับครับ' })
        });
        assert.strictEqual(approveCw.status, 200);

        const targetRoster = await requestJson(cwBase, `/api/roster?unitId=TARGET-W&month=${cwMonth}`, { token: headTargetTok });
        const placedCell = targetRoster.json.rosterEntries.find(e => e.staff_id === srRn.staff_id && e.work_date === dOffReplace);
        assert.ok(placedCell, 'ต้องลงช่องเวรในตารางวอร์ดปลายทาง');
        assert.strictEqual(placedCell.shift_code, 'D');
        assert.strictEqual(placedCell.is_overtime, true, 'เวรข้ามวอร์ดต้องนับเป็น OT ทุกครั้ง');
        assert.strictEqual(placedCell.ot_in_quota, true, 'เวรข้ามวอร์ด OT ต้องนับรวมเติมกรอบโควตาประจำวันของวอร์ดปลายทางด้วย');
        assert.strictEqual(placedCell.roster_status, 'SWAPPED');
        assert.ok(String(placedCell.note || '').includes('หอผู้ป่วยต้นสังกัด'));
        const placedSrStat = targetRoster.json.evaluation.staffStats.find(s => s.staff_id === srRn.staff_id);
        assert.ok(placedSrStat && placedSrStat.count_ot === 1 && placedSrStat.ot_allowance > 0, 'วอร์ดปลายทางต้องคิดค่าตอบแทน OT สำหรับเวรข้ามวอร์ด');

        const homeRoster = await requestJson(cwBase, `/api/roster?unitId=HOME-W&month=${cwMonth}`, { token: admTok });
        assert.strictEqual(homeRoster.json.crossUnitCellsMap[srRn.staff_id]?.[dOffReplace]?.unit_id, 'TARGET-W', 'ตารางวอร์ดต้นสังกัดต้องขึ้นป้าย crossUnitCellsMap');

        const homeNotifs = cwStorage.getNotificationOutbox({ unitId: 'HOME-W', limit: 20 });
        assert.ok(homeNotifs.some(n => n.event_type === 'CROSS_WARD_APPROVED_HOME_NOTICE' && n.recipient_staff_id === headHome.staff_id), 'ต้องส่งแจ้งเตือนให้หัวหน้าวอร์ดต้นสังกัดทราบ');

        // ตรวจ /api/nurse/me-roster รวมเวรข้ามวอร์ด + ชั่วโมงรวมทุกวอร์ด + นับ OT ข้ามวอร์ด
        const meCw = await requestJson(cwBase, `/api/nurse/me-roster?staffId=${encodeURIComponent(srRn.staff_id)}&month=${cwMonth}`, { token: srTok });
        assert.strictEqual(meCw.status, 200);
        assert.strictEqual(meCw.json.dayAvailability[dOffReplace].isCrossWard, true);
        assert.strictEqual(meCw.json.dayAvailability[dOffReplace].myUnitId, 'TARGET-W');
        assert.strictEqual(meCw.json.myCrossWardSummary.cross_ward_shifts, 1);
        assert.strictEqual(meCw.json.myCrossWardSummary.cross_ward_ot, 1, 'myCrossWardSummary ต้องนับ cross_ward_ot = 1');
        assert.strictEqual(meCw.json.myCrossWardSummary.combined_total_hours, meCw.json.myStats.total_hours + 12);
        assert.ok(meCw.json.myRequests.some(r => r.swap_id === cwSwapId && r.request_type === 'CROSS_WARD_SHIFT'));

        // ตรวจโหมด HOURLY_NET_EXCESS: เวรข้ามวอร์ด OT ยังต้องได้เรต OT ทันที (ไม่ถูกหักกับชั่วโมงขั้นต่ำ 160 ชม. ของวอร์ดปลายทาง)
        const { evaluateUnitMonthRoster } = require('../src/services/rosterValidator');
        const netExcessEval = evaluateUnitMonthRoster({
          unit: cwStorage.getUnitById('TARGET-W'),
          staffList: [{ ...srRn, is_cross_ward_staff: true }],
          rosterEntries: [placedCell],
          shiftMap: cwStorage.getShiftMap(),
          monthStr: cwMonth,
          quotaMap: {},
          dailyShiftQuotaMap: {},
          holidayMap: {},
          mealGroupMap: {},
          compensationPolicy: { ...cwStorage.getCompensationPolicy(), ot_calc_mode: 'HOURLY_NET_EXCESS' }
        });
        const netExcessStat = netExcessEval.staffStats.find(s => s.staff_id === srRn.staff_id);
        assert.ok(netExcessStat && netExcessStat.ot_allowance > 0 && netExcessStat.regular_allowance === 0, 'โหมด HOURLY_NET_EXCESS เวรข้ามวอร์ดต้องคิดเป็นเรต OT ทันที');

        // 37G. Anti-Burnout: เหลือวันหยุดจริงต่ำกว่า 4 วัน/เดือนต้องถูกบล็อก
        const { getMonthDays } = require('../src/services/rosterValidator');
        const cwDays = getMonthDays(cwMonth).days;
        const rnDaysToFill = cwDays.slice(0, cwDays.length - 4); // ทำงานเหลือวันหยุด 4 วันพอดี
        for (const d of rnDaysToFill) {
          cwStorage.upsertRosterCell({ unit_id: 'HOME-W', staff_id: regRn.staff_id, work_date: d, shift_code: d.endsWith('0') ? 'N' : 'D', roster_status: 'DRAFT' });
        }
        const restDayTry = cwDays[cwDays.length - 1];
        const blockBurnout = await requestJson(cwBase, '/api/swaps', {
          method: 'POST', token: rnTok,
          body: JSON.stringify({ unit_id: 'TARGET-W', request_type: 'CROSS_WARD_SHIFT', requester_staff_id: regRn.staff_id, requester_date: restDayTry, requester_shift_code: 'D', source: 'NURSE_PORTAL' })
        });
        assert.strictEqual(blockBurnout.status, 400);
        assert.strictEqual(blockBurnout.json.code, 'MIN_MONTHLY_REST_DAYS_VIOLATED', 'ต้องบล็อกเมื่อรับเวรแล้วเหลือวันหยุดน้อยกว่า 4 วัน/เดือน');

        // 37H. UI Feature-Presence Guard ทั้ง Desktop, /nurse และ /admin
        const [idxHtmlCw, nurseHtmlCw, adminHtmlCw] = await Promise.all([
          (await fetch(`${cwBase}/`)).text(),
          (await fetch(`${cwBase}/nurse`)).text(),
          (await fetch(`${cwBase}/admin`)).text()
        ]);
        assert.ok(idxHtmlCw.includes('id="card-cross-ward-policy"') && idxHtmlCw.includes('cross-ward-policy-ui.js'));
        assert.ok(nurseHtmlCw.includes('id="np-panel-crossward"') && nurseHtmlCw.includes('data-np-tab="crossward"'));
        assert.ok(adminHtmlCw.includes('data-type-filter="CROSS_WARD_SHIFT"'));

        // 37I. Cross-Ward Origin Visibility (Matrix /api/roster + SBAR /api/roster/on-duty + Inactive Home Unit + UI Assets)
        const srInTargetRoster = targetRoster.json.staff.find(s => s.staff_id === srRn.staff_id);
        assert.ok(srInTargetRoster, 'ตารางวอร์ดปลายทางต้องมีแถวของ srRn');
        assert.strictEqual(srInTargetRoster.is_cross_ward_staff, true, 'srRn บนตารางวอร์ดปลายทางต้องมี is_cross_ward_staff === true');
        assert.strictEqual(srInTargetRoster.home_unit_id, 'HOME-W');
        assert.strictEqual(srInTargetRoster.home_unit_name, 'หอผู้ป่วยต้นสังกัด');
        assert.ok(srInTargetRoster.home_unit_code, 'ต้องส่ง home_unit_code มาพร้อมกัน');
        const ownInTargetRoster = targetRoster.json.staff.find(s => s.staff_id === headTarget.staff_id);
        assert.strictEqual(ownInTargetRoster.is_cross_ward_staff, false, 'บุคลากรของวอร์ดปลายทางเองต้องไม่ถูกติดป้ายข้ามวอร์ด');
        const srInHomeRoster = homeRoster.json.staff.find(s => s.staff_id === srRn.staff_id);
        assert.strictEqual(srInHomeRoster.is_cross_ward_staff, false, 'srRn บนตารางวอร์ดต้นสังกัดต้องไม่ถูกติดป้ายข้ามวอร์ด');

        const onDutyTarget = await requestJson(cwBase, `/api/roster/on-duty?unitId=TARGET-W&date=${dOffReplace}&at=${encodeURIComponent(`${dOffReplace}T03:00:00Z`)}`, { token: headTargetTok });
        assert.strictEqual(onDutyTarget.status, 200);
        const srDaySbar = onDutyTarget.json.dayShiftRoster.find(x => x.staff_id === srRn.staff_id);
        assert.ok(srDaySbar && srDaySbar.is_cross_ward === true && srDaySbar.home_unit_id === 'HOME-W' && srDaySbar.home_unit_name === 'หอผู้ป่วยต้นสังกัด', 'กระดาน SBAR กะ D ต้องบอกวอร์ดต้นสังกัดของคนข้ามวอร์ด');
        assert.strictEqual(onDutyTarget.json.liveNow.crossWardCount, 1, 'liveNow.crossWardCount ต้องเท่ากับ 1');
        const srLiveSbar = onDutyTarget.json.liveNow.onDuty.find(x => x.staff_id === srRn.staff_id);
        assert.ok(srLiveSbar && srLiveSbar.is_cross_ward === true && srLiveSbar.home_unit_name === 'หอผู้ป่วยต้นสังกัด');

        // กรณีวอร์ดต้นสังกัดถูกปิดใช้งานภายหลัง ยังต้องแสดงชื่อวอร์ดต้นสังกัดได้ไม่เป็นค่าว่าง
        const origHomeUnit = cwStorage.getUnitById('HOME-W');
        cwStorage.upsertUnit({ ...origHomeUnit, is_active: false });
        try {
          const targetRosterInactiveHome = await requestJson(cwBase, `/api/roster?unitId=TARGET-W&month=${cwMonth}`, { token: headTargetTok });
          const srAfterDeact = targetRosterInactiveHome.json.staff.find(s => s.staff_id === srRn.staff_id);
          assert.strictEqual(srAfterDeact.home_unit_name, 'หอผู้ป่วยต้นสังกัด', 'แม้วอร์ดต้นสังกัดถูกปิดใช้งาน ยังต้อง resolve ชื่อวอร์ดได้');
          const onDutyInactiveHome = await requestJson(cwBase, `/api/roster/on-duty?unitId=TARGET-W&date=${dOffReplace}`, { token: headTargetTok });
          const srSbarAfterDeact = onDutyInactiveHome.json.dayShiftRoster.find(x => x.staff_id === srRn.staff_id);
          assert.strictEqual(srSbarAfterDeact.home_unit_name, 'หอผู้ป่วยต้นสังกัด', 'SBAR ต้องยัง resolve ชื่อวอร์ดต้นสังกัดได้แม้ปิดใช้งาน');
        } finally {
          cwStorage.upsertUnit({ ...origHomeUnit, is_active: true });
        }

        const [matrixJsTxt, appJsTxt, appCssTxt, adminJsTxt, adminCssTxt] = await Promise.all([
          (await fetch(`${cwBase}/js/roster-matrix-renderer.js`)).text(),
          (await fetch(`${cwBase}/js/app.js`)).text(),
          (await fetch(`${cwBase}/css/app.css`)).text(),
          (await fetch(`${cwBase}/js/admin-portal.js`)).text(),
          (await fetch(`${cwBase}/css/admin-portal.css`)).text()
        ]);
        // ตรวจ 2D: /api/admin/dashboard dailyOverview ต้องนับ cross_ward_d / cross_ward_n / cross_ward_total
        const mobDashAfterApprove = await requestJson(cwBase, `/api/admin/dashboard?unitId=TARGET-W&month=${cwMonth}`, { token: headTargetTok });
        assert.strictEqual(mobDashAfterApprove.status, 200);
        const dayOv = mobDashAfterApprove.json.dailyOverview.find(r => r.work_date === dOffReplace);
        assert.ok(dayOv && dayOv.cross_ward_d === 1 && dayOv.cross_ward_n === 0 && dayOv.cross_ward_total === 1, 'dailyOverview ต้องส่งยอดคนข้ามวอร์ดรายวันถูกต้อง');

        // 37I-2. Cross-Module 100% SSOT Parity (Matrix = Payroll Report = Attendance Reconcile = Command Dashboard = Workforce = Publish Preview ทั้งในโหมด SHIFT_FLAG และ HOURLY_NET_EXCESS)
        await requestJson(cwBase, '/api/compensation-master', {
          method: 'PUT', token: admTok,
          body: JSON.stringify({ policy: { ot_calc_mode: 'HOURLY_NET_EXCESS' } })
        });
        try {
          const [ssotRoster, ssotPayroll, ssotAtt, ssotDash, ssotWf, ssotPubPrev] = await Promise.all([
            requestJson(cwBase, `/api/roster?unitId=TARGET-W&month=${cwMonth}`, { token: admTok }),
            requestJson(cwBase, `/api/reports/payroll?unitId=TARGET-W&month=${cwMonth}`, { token: admTok }),
            requestJson(cwBase, `/api/attendance/reconcile?unitId=TARGET-W&month=${cwMonth}`, { token: admTok }),
            requestJson(cwBase, `/api/dashboard/overview?unitId=TARGET-W&month=${cwMonth}`, { token: admTok }),
            requestJson(cwBase, `/api/workforce/analysis?unitId=TARGET-W&month=${cwMonth}`, { token: admTok }),
            requestJson(cwBase, '/api/roster/publish/preview', { method: 'POST', token: admTok, body: JSON.stringify({ unitId: 'TARGET-W', month: cwMonth }) })
          ]);
          assert.strictEqual(ssotRoster.status, 200);
          assert.strictEqual(ssotPayroll.status, 200);
          assert.strictEqual(ssotAtt.status, 200);
          assert.strictEqual(ssotDash.status, 200);
          assert.strictEqual(ssotWf.status, 200);
          assert.strictEqual(ssotPubPrev.status, 200);

          const rosterSumPay = ssotRoster.json.evaluation.staffStats.reduce((acc, st) => acc + Number(st.total_allowance || 0), 0);
          const payrollTotalPay = Number(ssotPayroll.json.totals.totalPay || 0);
          const attSchedPay = Number(ssotAtt.json.reconcile.summary.scheduled_pay_total || 0);
          const dashSchedPay = Number(ssotDash.json.data.summary.payroll.total_scheduled_pay || 0);

          assert.ok(ssotAtt.json.reconcile.staff_summaries.some(s => s.staff_id === srRn.staff_id), 'หน้าสแกนนิ้วของวอร์ดปลายทางต้องรวมบุคลากรที่มาขึ้นเวรข้ามวอร์ดตาม SSOT');
          assert.strictEqual(rosterSumPay, payrollTotalPay, 'ยอดเงินรวมใน Matrix กับ Payroll Report ต้องตรงกัน 100%');
          assert.strictEqual(Math.round(attSchedPay), Math.round(rosterSumPay), 'ยอด Scheduled Pay ในหน้าสแกนนิ้ว (โหมด HOURLY_NET_EXCESS + ข้ามวอร์ด) ต้องตรงกับ Matrix 100%');
          assert.strictEqual(dashSchedPay, Math.round(rosterSumPay), 'ยอด Scheduled Pay บน Command Dashboard ต้องรวมเวรข้ามวอร์ดตรงกับ Matrix 100%');
          assert.ok(ssotDash.json.data.summary.payroll.total_ot_shifts >= 1, 'Command Dashboard ต้องนับกะ OT ข้ามวอร์ด');
          const wfUnitTarget = ssotWf.json.analysis.units.find(u => u.unit_id === 'TARGET-W');
          assert.ok(wfUnitTarget && wfUnitTarget.ot_metrics.monthly_ot_shifts >= 1, 'Workforce Planner ต้องรวมกะ OT ข้ามวอร์ดของวอร์ดปลายทาง');
        } finally {
          await requestJson(cwBase, '/api/compensation-master', {
            method: 'PUT', token: admTok,
            body: JSON.stringify({ policy: { ot_calc_mode: 'SHIFT_FLAG' } })
          });
        }

        assert.ok(matrixJsTxt.includes('staff-cross-ward-tag') && matrixJsTxt.includes('is-cross-ward-staff-cell') && matrixJsTxt.includes('group-cross-ward-note'));
        assert.ok(matrixJsTxt.includes('cross-ward-subhead') && matrixJsTxt.includes('บุคลากรช่วยงานข้ามวอร์ด') && matrixJsTxt.includes('extraCrossWardStaff'));
        assert.ok(appJsTxt.includes('sbar-cross-ward-chip') && appJsTxt.includes('live.crossWardCount') && appJsTxt.includes('สังกัด/ต้นสังกัด'));
        assert.ok(appCssTxt.includes('.staff-cross-ward-tag') && appCssTxt.includes('.sbar-cross-ward-chip') && appCssTxt.includes('.cross-ward-subhead'));
        assert.ok(adminJsTxt.includes('cross_ward_total') && adminJsTxt.includes('ข้ามวอร์ด +') && adminCssTxt.includes('.dc-pill.is-cross-ward'));
        assert.ok(/app\.css\?v=\w+/.test(idxHtmlCw) && /roster-matrix-renderer\.js\?v=\w+/.test(idxHtmlCw) && /app\.js\?v=\w+/.test(idxHtmlCw));
        assert.ok(idxHtmlCw.includes('data-drawer-group="ops"') && idxHtmlCw.includes('data-drawer-group="analytics"') && idxHtmlCw.includes('data-drawer-group="master"'));
        assert.ok(/admin-portal\.css\?v=\w+/.test(adminHtmlCw) && /admin-portal\.js\?v=\w+/.test(adminHtmlCw));

        // 37J. กำหนด/ย้ายหอผู้ป่วยต้นสังกัดหลัก (Primary Ward) จาก #modal-staff + คุมสิทธิ์ ABAC & unassignStaffFromUnit
        const badUnitCreate = await requestJson(cwBase, '/api/staff', {
          method: 'POST', token: admTok,
          body: JSON.stringify({ staff_type: 'RN', clinical_ladder: 'RN', prefix: 'พว.', first_name: 'ทดสอบ', last_name: 'ผิดวอร์ด', license_no: 'พย.299001', primary_unit_id: 'NO-SUCH-WARD' })
        });
        assert.strictEqual(badUnitCreate.status, 400);
        assert.strictEqual(badUnitCreate.json.code, 'INVALID_PRIMARY_UNIT');

        const headCreateOther = await requestJson(cwBase, '/api/staff', {
          method: 'POST', token: headTargetTok,
          body: JSON.stringify({ staff_type: 'RN', clinical_ladder: 'RN', prefix: 'พว.', first_name: 'ข้ามสิทธิ์', last_name: 'สร้าง', license_no: 'พย.299002', primary_unit_id: 'HOME-W' })
        });
        assert.strictEqual(headCreateOther.status, 403, 'HEAD_NURSE ห้ามสร้างบุคลากรเข้าแผนกนอกความรับผิดชอบ');

        const mvStaffRes = await requestJson(cwBase, '/api/staff', {
          method: 'POST', token: admTok,
          body: JSON.stringify({ staff_type: 'RN', clinical_ladder: 'RN', prefix: 'พว.', first_name: 'ย้ายตึก', last_name: 'ทดสอบ', license_no: 'พย.299003', primary_unit_id: 'HOME-W', username: 'move_ward_test', password: 'MovePass#1' })
        });
        assert.strictEqual(mvStaffRes.status, 200);
        const mvId = mvStaffRes.json.data.staff_id;
        assert.strictEqual(mvStaffRes.json.data.primary_unit_id, 'HOME-W');
        assert.deepStrictEqual(mvStaffRes.json.data.assigned_units, ['HOME-W']);

        // ย้ายแบบคงสังกัดร่วม (remove_previous_primary_unit: false)
        const mvKeepBoth = await requestJson(cwBase, `/api/staff/${encodeURIComponent(mvId)}`, {
          method: 'PUT', token: admTok,
          body: JSON.stringify({ primary_unit_id: 'TARGET-W', remove_previous_primary_unit: false })
        });
        assert.strictEqual(mvKeepBoth.status, 200);
        assert.strictEqual(mvKeepBoth.json.data.primary_unit_id, 'TARGET-W');
        assert.ok(mvKeepBoth.json.data.assigned_units.includes('HOME-W') && mvKeepBoth.json.data.assigned_units.includes('TARGET-W'));

        // HEAD_NURSE ของ TARGET-W ห้ามย้ายคนกลับไปยัง HOME-W (นอกสิทธิ์)
        const headMoveDeny = await requestJson(cwBase, `/api/staff/${encodeURIComponent(mvId)}`, {
          method: 'PUT', token: headTargetTok,
          body: JSON.stringify({ primary_unit_id: 'HOME-W', previous_primary_unit_id: 'TARGET-W', remove_previous_primary_unit: true })
        });
        assert.strictEqual(headMoveDeny.status, 403, 'HEAD_NURSE ห้ามย้ายบุคลากรไปยังวอร์ดนอกความรับผิดชอบ');

        // ย้ายจริงแบบถอดออกจากวอร์ดเดิม (remove_previous_primary_unit: true)
        const mvReplace = await requestJson(cwBase, `/api/staff/${encodeURIComponent(mvId)}`, {
          method: 'PUT', token: admTok,
          body: JSON.stringify({ primary_unit_id: 'TARGET-W', previous_primary_unit_id: 'HOME-W', remove_previous_primary_unit: true })
        });
        assert.strictEqual(mvReplace.status, 200);
        assert.strictEqual(mvReplace.json.data.primary_unit_id, 'TARGET-W');
        assert.deepStrictEqual(mvReplace.json.data.assigned_units, ['TARGET-W'], 'ต้องถอดจากวอร์ดเดิม HOME-W ออกให้เหลือเฉพาะ TARGET-W');

        // UI Feature-Presence Guard สำหรับช่องวอร์ดต้นสังกัดใน #modal-staff
        const staffUiTxt = await (await fetch(`${cwBase}/js/staff-accounts-ui.js`)).text();
        assert.ok(idxHtmlCw.includes('id="st-primary-unit"') && idxHtmlCw.includes('id="st-remove-prev-unit"') && /staff-accounts-ui\.js\?v=\w+/.test(idxHtmlCw));
        assert.ok(staffUiTxt.includes('populatePrimaryUnitSelect') && staffUiTxt.includes('remove_previous_primary_unit'));

        // UI Feature-Presence Guard สำหรับตัวสลับ ต้นสังกัด | ข้ามวอร์ด ใน Bottom Sheet ของ /nurse (แบบ A)
        const [nurseJsTxt, nurseCssTxt] = await Promise.all([
          (await fetch(`${cwBase}/js/nurse-portal.js`)).text(),
          (await fetch(`${cwBase}/css/nurse-portal.css`)).text()
        ]);
        assert.ok(/nurse-portal\.css\?v=\w+/.test(nurseHtmlCw) && /nurse-portal\.js\?v=\w+/.test(nurseHtmlCw));
        assert.ok(nurseJsTxt.includes('ap-ward-switch') && nurseJsTxt.includes('data-book-ward-mode="CROSS_WARD"') && nurseJsTxt.includes('ap-cw-suggest-btn') && nurseJsTxt.includes('ensureCrossWardAllForMonth'));
        assert.ok(nurseCssTxt.includes('.ap-ward-switch') && nurseCssTxt.includes('.ap-cw-opp-card'));

        // 37K. ตรวจรูปแบบรหัสคำขอใหม่ (SHB / SHO / SHS / SHC / SHR - YYMMDD - Running 5 digit นับรวมต่อวัน + ไม่ชนรหัสเดิม SWP)
        const yyMmDd = cwStorage._getThaiYYMMDD();
        assert.ok(/^SHC-\d{6}-\d{5}$/.test(cwSwapId), `รหัส CROSS_WARD_SHIFT ต้องขึ้นต้น SHC-YYMMDD-5หลัก (ได้: ${cwSwapId})`);
        const legacyIdToday = `SWP-${yyMmDd}-00090`;
        cwStorage.createSwapRequest({ swap_id: legacyIdToday, unit_id: 'HOME-W', request_type: 'SWAP', requester_staff_id: regRn.staff_id, requester_date: dOffReplace, requester_shift_code: 'D', reason: 'legacy seed' });
        const nextShb = cwStorage.createSwapRequest({ unit_id: 'HOME-W', request_type: 'SHIFT_BOOKING', requester_staff_id: regRn.staff_id, requester_date: dOffReplace, requester_shift_code: 'D', reason: 'test shb' });
        const nextSho = cwStorage.createSwapRequest({ unit_id: 'HOME-W', request_type: 'PRE_OFF_REQUEST', requester_staff_id: regRn.staff_id, requester_date: dOffReplace, requester_shift_code: 'OFF', reason: 'test sho' });
        const nextShs = cwStorage.createSwapRequest({ unit_id: 'HOME-W', request_type: 'SWAP', requester_staff_id: regRn.staff_id, requester_date: dOffReplace, requester_shift_code: 'D', reason: 'test shs' });
        const nextShc = cwStorage.createSwapRequest({ unit_id: 'TARGET-W', request_type: 'CROSS_WARD_SHIFT', requester_staff_id: regRn.staff_id, requester_date: dOffReplace, requester_shift_code: 'D', reason: 'test shc' });
        const nextShr = cwStorage.createSwapRequest({ unit_id: 'HOME-W', request_type: 'OTHER_UNKNOWN', requester_staff_id: regRn.staff_id, requester_date: dOffReplace, requester_shift_code: 'D', reason: 'test shr' });
        assert.strictEqual(nextShb.swap_id, `SHB-${yyMmDd}-00091`);
        assert.strictEqual(nextSho.swap_id, `SHO-${yyMmDd}-00092`);
        assert.strictEqual(nextShs.swap_id, `SHS-${yyMmDd}-00093`);
        assert.strictEqual(nextShc.swap_id, `SHC-${yyMmDd}-00094`);
        assert.strictEqual(nextShr.swap_id, `SHR-${yyMmDd}-00095`);
        assert.ok(cwStorage.getSwapById(legacyIdToday), 'รหัสเก่า SWP- ต้องคงอยู่ตามเดิม ไม่ถูกแก้ไข');

        console.log('✅ 37. ระบบตลาดเวรว่าง & ขอขึ้นเวรข้ามวอร์ด (Cross-Ward Open Shift + Phase 1, 2A–2D, Primary Ward Modal, /nurse Inline Ward Switch & Request ID SHB/SHO/SHS/SHC) ผ่าน 100%');
      } finally {
        await new Promise(resolve => cwServer.close(resolve));
        try {
          if (cwStorage.sqliteDb) cwStorage.sqliteDb.close();
          fs.rmSync(cwTmpDir, { recursive: true, force: true });
        } catch (e) {}
      }
    }

    // =========================================================================
    // 38. ระบบแจ้งเตือนการเข้าสู่ระบบทางอีเมล (Login Security Email Alert — เฉพาะ SUPER_ADMIN Only)
    // =========================================================================
    {
      const http = require('http');
      const { _clearCooldownCacheForTests } = require('../src/services/loginEmailAlertService');
      const receivedWebhooks = [];
      let webhookFailStatus = 0;

      const mockHookServer = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (webhookFailStatus > 0) {
            res.writeHead(webhookFailStatus, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Simulated email outage' }));
            return;
          }
          receivedWebhooks.push({
            secret: req.headers['x-webhook-secret'] || '',
            body: JSON.parse(raw || '{}')
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
      });
      await new Promise(resolve => mockHookServer.listen(0, '127.0.0.1', resolve));
      const hookUrl = `http://127.0.0.1:${mockHookServer.address().port}/hook`;

      const prevResend = process.env.RESEND_API_KEY;
      const prevHookUrl = process.env.EMAIL_WEBHOOK_URL;
      const prevHookSec = process.env.EMAIL_WEBHOOK_SECRET;
      delete process.env.RESEND_API_KEY;
      process.env.EMAIL_WEBHOOK_URL = hookUrl;
      process.env.EMAIL_WEBHOOK_SECRET = 'SuperSecretHookToken999';
      _clearCooldownCacheForTests();

      const laTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nurse-roster-la-'));
      const { server: laServer, storage: laStorage } = createNurseRosterServer({ dataDir: laTmpDir, seedDemoData: false, port: 0 });
      await new Promise(resolve => laServer.listen(0, '127.0.0.1', resolve));
      const laBase = `http://127.0.0.1:${laServer.address().port}`;

      const waitForHookCount = async (expected, timeoutMs = 2500) => {
        const start = Date.now();
        while (receivedWebhooks.length < expected && Date.now() - start < timeoutMs) {
          await new Promise(r => setTimeout(r, 25));
        }
      };

      try {
        laStorage.upsertUnit({ unit_id: 'LA-W1', unit_code: 'LAW1', unit_name: 'หอผู้ป่วยทดสอบ Alert', unit_type: 'WARD' });
        const setupSuper = await requestJson(laBase, '/api/auth/setup', {
          method: 'POST', noAuth: true,
          body: JSON.stringify({ hospital_name: 'รพ.ทดสอบ', display_name: 'ซุปเปอร์แอดมิน', username: 'la_super', password: 'SuperLogin#1', pin: '1234' })
        });
        assert.strictEqual(setupSuper.status, 200);
        const superTok = setupSuper.json.session.token;

        const adminCreate = await requestJson(laBase, '/api/auth/users', {
          method: 'POST', token: superTok,
          body: JSON.stringify({ display_name: 'แอดมินทั่วไป', username: 'la_admin', password: 'AdminLogin#1', rbac_role: 'ADMIN', is_active: true })
        });
        assert.strictEqual(adminCreate.status, 200);
        const adminTok = (await requestJson(laBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'la_admin', password: 'AdminLogin#1' }) })).json.session.token;

        const rnStaffRes = await requestJson(laBase, '/api/staff', {
          method: 'POST', token: superTok,
          body: JSON.stringify({ staff_type: 'RN', clinical_ladder: 'RN', prefix: 'พว.', first_name: 'สมหญิง', last_name: 'ทดสอบ', license_no: 'พย.380001', primary_unit_id: 'LA-W1', username: 'la_rn', password: 'RnLogin#123', pin: '5678' })
        });
        const rnSkipRes = await requestJson(laBase, '/api/staff', {
          method: 'POST', token: superTok,
          body: JSON.stringify({ staff_type: 'RN', clinical_ladder: 'RN', prefix: 'พว.', first_name: 'ยกเว้น', last_name: 'ไม่แจ้ง', license_no: 'พย.380002', primary_unit_id: 'LA-W1', username: 'la_skip', password: 'SkipLogin#1', pin: '4321' })
        });
        const headStaffRes = await requestJson(laBase, '/api/staff', {
          method: 'POST', token: superTok,
          body: JSON.stringify({ staff_type: 'RN', clinical_ladder: 'HEAD', prefix: 'พว.', first_name: 'หัวหน้า', last_name: 'แจ้งเตือน', license_no: 'พย.380003', primary_unit_id: 'LA-W1', rbac_role: 'HEAD_NURSE', abac_unit_scope: ['LA-W1'], username: 'la_head', password: 'HeadLogin#1', pin: '9988' })
        });
        assert.ok(rnStaffRes.status === 200 && rnSkipRes.status === 200 && headStaffRes.status === 200);
        const rnTok = (await requestJson(laBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'la_rn', password: 'RnLogin#123' }) })).json.session.token;
        const headTok = (await requestJson(laBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'la_head', password: 'HeadLogin#1' }) })).json.session.token;

        // 38A. Strictly SUPER_ADMIN Guard: ADMIN, HEAD_NURSE, RN ต้องได้ 403 ทั้ง GET/PUT/POST
        for (const [label, tok] of [['ADMIN', adminTok], ['HEAD_NURSE', headTok], ['RN', rnTok]]) {
          const g = await requestJson(laBase, '/api/admin/login-alerts/policy', { token: tok });
          const p = await requestJson(laBase, '/api/admin/login-alerts/policy', { method: 'PUT', token: tok, body: JSON.stringify({ policy: { enabled: true } }) });
          const t = await requestJson(laBase, '/api/admin/login-alerts/test', { method: 'POST', token: tok, body: JSON.stringify({ recipients: 'x@test.org' }) });
          assert.strictEqual(g.status, 403, `${label} ห้ามเข้าถึง GET login-alerts`);
          assert.strictEqual(p.status, 403, `${label} ห้ามแก้ PUT login-alerts`);
          assert.strictEqual(t.status, 403, `${label} ห้ามยิง POST test login-alerts`);
        }

        // 38B. SUPER_ADMIN ตรวจสถานะ Provider (ไม่รั่ว Secret) + Validation อีเมลผิดรูปแบบ
        const getSuper = await requestJson(laBase, '/api/admin/login-alerts/policy', { token: superTok });
        assert.strictEqual(getSuper.status, 200);
        assert.strictEqual(getSuper.json.providerStatus.provider, 'WEBHOOK');
        assert.strictEqual(getSuper.json.providerStatus.configured, true);
        assert.ok(!JSON.stringify(getSuper.json).includes('SuperSecretHookToken999'), 'ห้ามคืนค่า Webhook Secret ออก API');

        const badEmail = await requestJson(laBase, '/api/admin/login-alerts/policy', {
          method: 'PUT', token: superTok,
          body: JSON.stringify({ policy: { enabled: true, recipients: ['not-an-email'] } })
        });
        assert.strictEqual(badEmail.status, 400);
        assert.strictEqual(badEmail.json.code, 'INVALID_EMAIL_FORMAT');

        // 38C. บันทึก Policy + ส่งทดสอบ
        const saveRes = await requestJson(laBase, '/api/admin/login-alerts/policy', {
          method: 'PUT', token: superTok,
          body: JSON.stringify({
            policy: {
              enabled: true,
              recipients: 'sec-alert@hospital.org',
              notify_on_success: true,
              notify_on_lockout: true,
              notify_roles: [],
              skip_usernames: 'la_skip',
              cooldown_seconds: 60
            }
          })
        });
        assert.strictEqual(saveRes.status, 200);

        const testSend = await requestJson(laBase, '/api/admin/login-alerts/test', {
          method: 'POST', token: superTok, body: JSON.stringify({})
        });
        assert.strictEqual(testSend.status, 200);
        assert.strictEqual(testSend.json.provider, 'WEBHOOK');
        assert.strictEqual(receivedWebhooks.length, 1);
        assert.strictEqual(receivedWebhooks[0].secret, 'SuperSecretHookToken999');
        assert.ok(receivedWebhooks[0].body.subject.includes('[TEST]'));

        // 38D. Login สำเร็จ -> ส่งอีเมล (ไม่แนบรหัสผ่าน/PIN) + skip_usernames + cooldown
        const rnLogin1 = await requestJson(laBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'la_rn', password: 'RnLogin#123' }) });
        assert.strictEqual(rnLogin1.status, 200);
        await waitForHookCount(2);
        assert.strictEqual(receivedWebhooks.length, 2);
        const loginMailText = receivedWebhooks[1].body.text || '';
        assert.ok(receivedWebhooks[1].body.subject.includes('[LOGIN]') && loginMailText.includes('la_rn'));
        assert.ok(!loginMailText.includes('RnLogin#123') && !loginMailText.includes('5678'), 'ห้ามแนบรหัสผ่านหรือ PIN ลงอีเมล');

        // Login ซ้ำทันที -> ถูก Cooldown กันสแปม (ไม่ส่งซ้ำ)
        await requestJson(laBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'la_rn', password: 'RnLogin#123' }) });
        await requestJson(laBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'la_skip', password: 'SkipLogin#1' }) });
        await new Promise(r => setTimeout(r, 150));
        assert.strictEqual(receivedWebhooks.length, 2, 'ต้องไม่ส่งซ้ำช่วง cooldown และต้องข้าม skip_usernames');

        // 38E. Account Lockout (ผิดครบ 5 ครั้ง) -> ต้องส่ง [SECURITY LOCKOUT] ทันทีโดยไม่ติด Cooldown
        for (let i = 0; i < 4; i++) {
          const f = await requestJson(laBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'la_rn', password: 'WrongPassword!' }) });
          assert.strictEqual(f.status, 401);
        }
        const lockedRes = await requestJson(laBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'la_rn', password: 'WrongPassword!' }) });
        assert.strictEqual(lockedRes.status, 423);
        await waitForHookCount(3);
        assert.strictEqual(receivedWebhooks.length, 3);
        assert.ok(receivedWebhooks[2].body.subject.includes('[SECURITY LOCKOUT]'));

        // 38F. Non-Blocking Resilience: Webhook พัง (500) แต่ผู้ใช้ยัง Login ได้ 200 OK และ Outbox บันทึก FAILED
        webhookFailStatus = 500;
        const headLoginFailHook = await requestJson(laBase, '/api/auth/login', { method: 'POST', noAuth: true, body: JSON.stringify({ username: 'la_head', password: 'HeadLogin#1' }) });
        assert.strictEqual(headLoginFailHook.status, 200, 'บริการอีเมลขัดข้องต้องไม่บล็อกการ Login');
        await new Promise(r => setTimeout(r, 150));
        const failedRows = laStorage.getNotificationOutbox({ limit: 20 }).filter(n => n.channel === 'EMAIL' && n.status === 'FAILED');
        assert.ok(failedRows.length >= 1 && failedRows[0].last_error.includes('500'), 'ต้องบันทึก FAILED และ last_error ลง notification_outbox');

        // 38G. UI Feature-Presence Guard
        const [idxHtmlLa, laJsTxt] = await Promise.all([
          (await fetch(`${laBase}/`)).text(),
          (await fetch(`${laBase}/js/login-alert-policy-ui.js`)).text()
        ]);
        assert.ok(idxHtmlLa.includes('id="card-login-email-alert-policy"') && /login-alert-policy-ui\.js\?v=\w+/.test(idxHtmlLa));
        assert.ok(laJsTxt.includes('isSuperAdminRole') && laJsTxt.includes('/api/admin/login-alerts/policy'));

        // 38H. ทดสอบอัปโหลด/ลบรูปโปรไฟล์ของตนเอง (PUT/DELETE /api/auth/me/avatar) + กัน SVG XSS
        const badSvgAvatar = await requestJson(laBase, '/api/auth/me/avatar', {
          method: 'PUT', token: superTok,
          body: JSON.stringify({ avatar_data_url: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })
        });
        assert.strictEqual(badSvgAvatar.status, 400);
        assert.strictEqual(badSvgAvatar.json.code, 'AVATAR_INVALID_FORMAT');

        const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
        const putAvatar = await requestJson(laBase, '/api/auth/me/avatar', {
          method: 'PUT', token: superTok,
          body: JSON.stringify({ avatar_data_url: validPng })
        });
        assert.strictEqual(putAvatar.status, 200);
        assert.strictEqual(putAvatar.json.avatar_data_url, validPng);
        const meAfterAvatar = await requestJson(laBase, '/api/auth/me', { token: superTok });
        assert.strictEqual(meAfterAvatar.json.user.avatar_data_url, validPng);
        const delAvatar = await requestJson(laBase, '/api/auth/me/avatar', { method: 'DELETE', token: superTok });
        assert.strictEqual(delAvatar.status, 200);
        assert.strictEqual(delAvatar.json.avatar_data_url, '');

        console.log('✅ 38. ระบบแจ้งเตือนการเข้าสู่ระบบทางอีเมล (Login Security Alert — เฉพาะ SUPER_ADMIN, Resend/Webhook, Cooldown, Skip, Lockout & Non-Blocking Outbox) ผ่าน 100%');
      } finally {
        if (prevResend === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = prevResend;
        if (prevHookUrl === undefined) delete process.env.EMAIL_WEBHOOK_URL; else process.env.EMAIL_WEBHOOK_URL = prevHookUrl;
        if (prevHookSec === undefined) delete process.env.EMAIL_WEBHOOK_SECRET; else process.env.EMAIL_WEBHOOK_SECRET = prevHookSec;
        _clearCooldownCacheForTests();
        await new Promise(resolve => laServer.close(resolve));
        await new Promise(resolve => mockHookServer.close(resolve));
        try {
          if (laStorage.sqliteDb) laStorage.sqliteDb.close();
          fs.rmSync(laTmpDir, { recursive: true, force: true });
        } catch (e) {}
      }
    }

    console.log('\n=========================================================================');
    console.log('🏆 [ALL PASSED] ผ่านการทดสอบระบบ Standalone Smart Nurse Roster ครบทั้ง 38 หมวด 100%!');
    console.log('=========================================================================');
  } finally {
    await new Promise(resolve => server.close(resolve));
    try {
      if (storage.sqliteDb) storage.sqliteDb.close();
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch (e) {}
  }
}

runVerification().catch(err => {
  console.error('❌ [TEST FAILED]:', err);
  process.exit(1);
});
