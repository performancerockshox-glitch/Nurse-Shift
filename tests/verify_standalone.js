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
  console.log('=========================================================================');
  console.log('🧪 [TEST] ทดสอบระบบจัดตารางเวรพยาบาล Standalone (RN/PN | D 07-19, N 19-07)');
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

    // 2. ทดสอบ Auto-Generate ตารางเวรรายเดือนครบทั้ง 4 แผนก -> ตรวจเกณฑ์โควตาแยกสาย RN/PN + 0 ND/NXD + 0 D/N เกิน 3 วันติด + 0 หยุดเกิน 9 วันติด!
    for (const unitId of ['WARD-MED', 'ICU-01', 'ER-01', 'OPD-01']) {
      const genRes = await requestJson(baseUrl, '/api/roster/auto-generate', {
        method: 'POST',
        body: JSON.stringify({ unitId, month: curM })
      });
      assert.strictEqual(genRes.status, 200);
      assert.strictEqual(genRes.json.evaluation.summary.criticalCount, 0, `Auto-Generate แผนก ${unitId} ต้องไม่มีข้อผิดพลาดระดับวิกฤต`);

      const u = genRes.json.unit;
      const { days, cellMap, dailyHeatmap } = genRes.json.evaluation;
      for (const iso of days) {
        const hmD = dailyHeatmap[iso].D;
        const hmN = dailyHeatmap[iso].N;
        assert.ok(hmD.regularRn >= u.min_rn_day && hmD.regularRn <= u.max_rn_day, `[${unitId}] RN Day วันที่ ${iso} ต้องอยู่ในช่วง ${u.min_rn_day}-${u.max_rn_day} (ได้ ${hmD.regularRn})`);
        assert.ok(hmD.regularPn >= u.min_pn_day && hmD.regularPn <= u.max_pn_day, `[${unitId}] PN Day วันที่ ${iso} ต้องอยู่ในช่วง ${u.min_pn_day}-${u.max_pn_day} (ได้ ${hmD.regularPn})`);
        assert.ok(hmN.regularRn >= u.min_rn_night && hmN.regularRn <= u.max_rn_night, `[${unitId}] RN Night วันที่ ${iso} ต้องอยู่ในช่วง ${u.min_rn_night}-${u.max_rn_night} (ได้ ${hmN.regularRn})`);
        assert.ok(hmN.regularPn >= u.min_pn_night && hmN.regularPn <= u.max_pn_night, `[${unitId}] PN Night วันที่ ${iso} ต้องอยู่ในช่วง ${u.min_pn_night}-${u.max_pn_night} (ได้ ${hmN.regularPn})`);
        assert.strictEqual(hmD.status, 'OK', `[${unitId}] สถานะกะ D วันที่ ${iso} ต้องผ่านเกณฑ์สีเขียว (OK)`);
        assert.strictEqual(hmN.status, 'OK', `[${unitId}] สถานะกะ N วันที่ ${iso} ต้องผ่านเกณฑ์สีเขียว (OK)`);
      }
      for (const st of genRes.json.staff) {
        let streakD = 0;
        let streakN = 0;
        let streakOff = 0;
        for (let idx = 0; idx < days.length; idx++) {
          const iso = days[idx];
          const code = cellMap[st.staff_id]?.[iso]?.shift_code || 'OFF';
          streakD = code === 'D' ? streakD + 1 : 0;
          streakN = code === 'N' ? streakN + 1 : 0;
          streakOff = ['OFF', 'VAC', 'SICK', 'TRN'].includes(code) ? streakOff + 1 : 0;
          assert.ok(streakD <= 3, `[${unitId}] ${st.staff_id} ต้องไม่มีเวร D ติดกันเกิน 3 วัน (พบ ${streakD} วันที่ ${iso})`);
          assert.ok(streakN <= 3, `[${unitId}] ${st.staff_id} ต้องไม่มีเวร N ติดกันเกิน 3 วัน (พบ ${streakN} วันที่ ${iso})`);
          assert.ok(streakOff <= 9, `[${unitId}] ${st.staff_id} ต้องไม่มีวันหยุดติดต่อกันเกิน 9 วัน (พบ ${streakOff} วันที่ ${iso})`);
          if (idx >= 2 && code === 'D') {
            const p1 = cellMap[st.staff_id]?.[days[idx - 1]]?.shift_code || 'OFF';
            const p2 = cellMap[st.staff_id]?.[days[idx - 2]]?.shift_code || 'OFF';
            const isNxd = p2 === 'N' && p1 !== 'D' && p1 !== 'N';
            assert.ok(!isNxd, `[${unitId}] ${st.staff_id} ต้องไม่มีรูปแบบเวร NXD (พบที่ ${days[idx - 2]} -> ${days[idx - 1]} -> ${iso})`);
          }
        }
      }
    }
    console.log('✅ 2. จัดตารางเวร D/N อัตโนมัติครบทั้ง 4 แผนกสำเร็จ: ปลอด NXD, D/N ไม่เกิน 3 วันติด, หยุดไม่เกิน 9 วันติด');

    // 3. ทดสอบรูปแบบกะ NNDDD และ DDDNN (อนุญาต 100% ไร้แจ้งเตือน) + ยังคงบล็อกรูปแบบ NXD (ดึก-หยุด 1 วัน-เช้า) และบล็อก D/N เกิน 3 วันติด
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

    // 3.1 ทดสอบบล็อก NXD ก่อน: RN-001 วันที่ 07=N, วันที่ 08=ว่าง(X), พยายามวาง วันที่ 09=D -> ต้องถูกบล็อก NXD_PATTERN_FORBIDDEN!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-07`, shift_code: 'N' })
    })).status, 200);
    const nxdCellAttempt = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-09`, shift_code: 'D' })
    });
    assert.strictEqual(nxdCellAttempt.status, 409);
    assert.strictEqual(nxdCellAttempt.json.code, 'NXD_PATTERN_FORBIDDEN');

    // 3.2 ทดสอบจัดรูปแบบ NNDDD ให้ RN-001 (07=N, 08=N, 09=D, 10=D, 11=D) -> ต้องผ่านครบทั้ง 5 วัน และไม่มี cellWarnings เลย!
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-08`, shift_code: 'N' })
    })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-09`, shift_code: 'D' })
    })).status, 200);
    assert.strictEqual((await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-10`, shift_code: 'D' })
    })).status, 200);
    const nndddLastRes = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-11`, shift_code: 'D' })
    });
    assert.strictEqual(nndddLastRes.status, 200);
    for (const dd of ['07', '08', '09', '10', '11']) {
      const warns = nndddLastRes.json.evaluation.cellWarnings[`RN-001_${curM}-${dd}`] || [];
      assert.strictEqual(warns.length, 0, `รูปแบบ NNDDD ของ RN-001 วันที่ ${curM}-${dd} ต้องไม่มีแจ้งเตือนความผิดพลาดใดๆ (พบ: ${JSON.stringify(warns)})`);
    }
    // และถ้าพยายามลบช่อง 08 (ซึ่งคั่นระหว่าง 07=N กับ 09=D) จะกลายเป็น NXD -> ต้องถูกบล็อก NXD_PATTERN_FORBIDDEN!
    const clearMidNnddd = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-08`, shift_code: 'CLEAR' })
    });
    assert.strictEqual(clearMidNnddd.status, 409);
    assert.strictEqual(clearMidNnddd.json.code, 'NXD_PATTERN_FORBIDDEN');
    // และถ้าพยายามเติม D วันที่ 12 ต่อท้าย NNDDD (กลายเป็น NNDDDD = D 4 วันติด) -> ต้องถูกบล็อก CONSECUTIVE_D_EXCEEDED!
    const nnddddAttempt = await requestJson(baseUrl, '/api/roster/cell', {
      method: 'POST',
      body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: 'RN-001', work_date: `${curM}-12`, shift_code: 'D' })
    });
    assert.strictEqual(nnddddAttempt.status, 409);
    assert.strictEqual(nnddddAttempt.json.code, 'CONSECUTIVE_D_EXCEEDED');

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
    console.log('✅ 3. รูปแบบกะ NNDDD และ DDDNN ทำงานสมบูรณ์ 100% (ไร้แจ้งเตือน) และยังคงบล็อก NXD + D/N เกิน 3 วันติด แม่นยำ 100%');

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
        requester_shift_code: 'VAC',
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
        requester_shift_code: 'VAC',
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
    assert.strictEqual(blockedAutoGenPlus3.status, 400);
    assert.strictEqual(blockedAutoGenPlus3.json.code, 'ADVANCE_BOOKING_LIMIT_EXCEEDED');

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
        body: JSON.stringify({ unit_id: 'WARD-MED', staff_id: rid, work_date: `${plus2M}-12`, shift_code: 'VAC' })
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
        requester_shift_code: 'VAC',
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
    assert.strictEqual(autoGenPlus2.status, 200);
    assert.strictEqual(
      autoGenPlus2.json.evaluation.summary.criticalCount,
      0,
      `Critical violations: ${JSON.stringify(autoGenPlus2.json.evaluation.violations.filter(v => v.severity === 'CRITICAL'))}`
    );
    // วันที่ plus2M-12 มี RN ลาพักร้อน (VAC) ล็อกไว้ 8 คน เหลือ RN 13 คน ➔ ระบบต้องยุบ RN Day เป็น 7 คน และคง RN Night = 6 คน (สถานะ OK สีเขียว!)
    assert.strictEqual(autoGenPlus2.json.evaluation.dailyHeatmap[`${plus2M}-12`].D.regularRn, 7);
    assert.strictEqual(autoGenPlus2.json.evaluation.dailyHeatmap[`${plus2M}-12`].N.regularRn, 6);
    assert.strictEqual(autoGenPlus2.json.evaluation.dailyHeatmap[`${plus2M}-12`].D.status, 'OK');
    assert.strictEqual(autoGenPlus2.json.evaluation.dailyHeatmap[`${plus2M}-12`].N.status, 'OK');
    // วันปกติ เช่น plus2M-20 ➔ RN Day จัดเต็ม 8 คน, RN Night 6 คน, PN Day 4 คน, PN Night 4 คน!
    assert.strictEqual(autoGenPlus2.json.evaluation.dailyHeatmap[`${plus2M}-20`].D.regularRn, 8);
    assert.strictEqual(autoGenPlus2.json.evaluation.dailyHeatmap[`${plus2M}-20`].N.regularRn, 6);
    assert.strictEqual(autoGenPlus2.json.evaluation.dailyHeatmap[`${plus2M}-20`].D.regularPn, 4);
    assert.strictEqual(autoGenPlus2.json.evaluation.dailyHeatmap[`${plus2M}-20`].N.regularPn, 4);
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

    // ลบวันหยุดพิเศษออก -> ยอดเงินกลับสู่ค่าเดิมทันที
    const delHolRes = await requestJson(baseUrl, `/api/holidays/${plus2M}-20?unitId=WARD-MED`, { method: 'DELETE' });
    assert.strictEqual(delHolRes.status, 200);
    const payAfterDelHol = await requestJson(baseUrl, `/api/reports/payroll?unitId=WARD-MED&month=${plus2M}`);
    assert.strictEqual(payAfterDelHol.json.totals.totalPay, payBeforeHol.json.totals.totalPay);
    console.log('✅ 11B. ระบบวันหยุดไทย + ซิงก์วันหยุดพิเศษ + คิดค่าเวรพิเศษ/OT อัตโนมัติ (+19,900฿/วัน) โดยไม่กระทบโควตากะ แม่นยำ 100%');

    // 12. ทดสอบหน้าเว็บหลัก HTML/CSS/JS โหลดได้ครบ
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.strictEqual(htmlRes.status, 200);
    const htmlTxt = await htmlRes.text();
    assert.ok(htmlTxt.includes('07:00 – 19:00') && htmlTxt.includes('19:00 – 07:00'));
    assert.ok(htmlTxt.includes('SHIFT_BOOKING') && htmlTxt.includes('modal-daily-quota'));
    assert.ok(!htmlTxt.includes('id="st-incharge"') && htmlTxt.includes('data-brush="TOGGLE_INCHARGE"'));
    assert.ok(htmlTxt.includes('id="st-skills-multiselect"') && htmlTxt.includes('id="st-skills-chips"') && htmlTxt.includes('id="st-skills-dropdown"'));
    assert.ok(htmlTxt.includes('/css/shadcn-datetime-picker.css') && htmlTxt.includes('/js/ShadcnDatePicker.js'));
    const dpCssRes = await fetch(`${baseUrl}/css/shadcn-datetime-picker.css`);
    const dpJsRes = await fetch(`${baseUrl}/js/ShadcnDatePicker.js`);
    assert.strictEqual(dpCssRes.status, 200);
    assert.strictEqual(dpJsRes.status, 200);
    assert.ok(htmlTxt.includes('href="/nurse"') && htmlTxt.includes('id="btn-stage-nurse-portal"') && !htmlTxt.includes('class="nav-rail'));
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
      { type: 'SHIFT_BOOKING', date: `${plus1M}-13`, code: 'N' },
      { type: 'SHIFT_BOOKING', date: `${plus1M}-14`, code: 'N' },
      { type: 'SHIFT_BOOKING', date: `${plus1M}-15`, code: 'N' },
      { type: 'SHIFT_BOOKING', date: `${plus1M}-16`, code: 'D' },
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
    assert.strictEqual(genKeepRes.status, 200);
    assert.ok(genKeepRes.json.genInfo.preservedCells >= 5, 'ต้องล็อกช่องที่อนุมัติแล้วไว้อย่างน้อย 5 ช่อง');
    assert.strictEqual(
      genKeepRes.json.evaluation.summary.criticalCount,
      0,
      `Auto-Generate หลังล็อกคำขอ APPROVED ต้องไม่มีข้อผิดพลาดระดับวิกฤต: ${JSON.stringify(genKeepRes.json.evaluation.violations.filter(v => v.severity === 'CRITICAL'))}`
    );

    const rn20Cells = genKeepRes.json.evaluation.cellMap['RN-020'] || {};
    for (const bk of rn20Bookings) {
      assert.strictEqual(rn20Cells[bk.date]?.shift_code, bk.code, `วันที่ ${bk.date} ของ RN-020 ต้องคงเป็น ${bk.code}`);
      assert.strictEqual(rn20Cells[bk.date]?.roster_status, 'SWAPPED', `วันที่ ${bk.date} ของ RN-020 ต้องคงสถานะ SWAPPED`);
    }
    assert.strictEqual(genKeepRes.json.evaluation.dailyHeatmap[`${plus1M}-15`].N.regularRn, 6);
    assert.strictEqual(genKeepRes.json.evaluation.dailyHeatmap[`${plus1M}-16`].D.regularRn, 8);
    assert.strictEqual(genKeepRes.json.evaluation.dailyHeatmap[`${plus1M}-15`].N.inCharge, 1);
    assert.strictEqual(genKeepRes.json.evaluation.dailyHeatmap[`${plus1M}-16`].D.inCharge, 1);
    console.log('✅ 14. ระบบจัดเวรอัตโนมัติล็อกและเคารพกะ D/N และวันหยุดที่จองและอนุมัติแล้ว (APPROVED) ไว้ครบถ้วน 100% (0 critical errors)');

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
    console.log('✅ 15. หน้าอนุมัติกะทางมือถือ (/admin) ระบบ PIN หัวหน้าพยาบาล, Pre-check โควตา และอนุมัติลงตาราง ทำงานสมบูรณ์ 100%');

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
      assert.strictEqual(cleanBoot.json.shifts.length, 6, 'ต้องคงนิยามโครงสร้างกะพื้นฐาน 6 รหัส (D/N/OFF/VAC/SICK/TRN)');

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
      const auditsByHead = await requestJson(cleanBaseUrl, '/api/audits?unitId=REAL-ICU');
      assert.strictEqual(auditsByHead.json.data[0]?.actor, 'พว.หัวหน้า ไอซียู');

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

      // รัน Auto D/N ที่ REAL-ICU ต้องไม่ไปทับเวร D วันที่ 15 ของ REAL-ER และหน้าตาราง REAL-ICU ต้องแสดง crossUnitCellsMap
      const icuAuto = await requestJson(cleanBaseUrl, '/api/roster/auto-generate', {
        method: 'POST',
        body: JSON.stringify({ unitId: 'REAL-ICU', month: curM })
      });
      assert.strictEqual(icuAuto.status, 200);
      assert.strictEqual(icuAuto.json.crossUnitCellsMap?.[poolStaffId]?.[`${curM}-15`]?.shift_code, 'D');
      assert.strictEqual(icuAuto.json.crossUnitCellsMap?.[poolStaffId]?.[`${curM}-15`]?.unit_id, 'REAL-ER');

      console.log('✅ 18. ระบบ Login, First-Run Setup, RBAC/ABAC, Brute-Force Lockout, Active/Inactive, Central Pool แบบ B และ Audit Trail ผ่าน 100%');
    } finally {
      await new Promise(resolve => cleanInstance.server.close(resolve));
      try {
        if (cleanInstance.storage.sqliteDb) cleanInstance.storage.sqliteDb.close();
        fs.rmSync(cleanDataDir, { recursive: true, force: true });
      } catch (e) {}
    }

    console.log('\n=========================================================================');
    console.log('🏆 [ALL PASSED] ผ่านการทดสอบระบบ Standalone Smart Nurse Roster ครบทั้ง 18 หมวด 100%!');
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
