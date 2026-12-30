/**
 * Smart 12-Hour D/N Auto-Roster Generator (RN & PN Balanced Scheduler)
 * กฎเหล็กที่บังคับ 100% ทุกกรณี:
 *  - เวร D = Day (07:00-19:00) และ เวร N = Night (19:00-07:00)
 *  1) ห้ามจัดเวรชน 24 ชม. รูปแบบ ND (N -> D) เด็ดขาด; ส่วน N_D (N -> หยุด 1 วัน -> D) และ DDDNNN (6 เวรติด) จะหลีกเลี่ยงในรอบปกติ (ไม่เกิน 5 เวรติด เช่น DDDNN) และอนุญาตให้ระบบจัดได้ในรอบสำรองเมื่ออัตรากำลังไม่พอจริงๆ
 *  2) ห้ามจัดเวร D ติดต่อกันเกิน 3 วันเด็ดขาด (3 วันติดได้ สูงสุดไม่เกิน 3 วันติด)
 *  3) ห้ามจัดเวร N ติดต่อกันเกิน 3 วันเด็ดขาด (3 คืนติดได้ สูงสุดไม่เกิน 3 คืนติด)
 *  4) ใช้ Lookahead Staggering ป้องกันการดึงคนเข้าวันที่ 3 ของเวร D หรือ N พร้อมกันมากเกินไปจนวันถัดไปขาดคน
 *  5) กำหนด In-Charge RN ⭐ ให้อัตโนมัติทุกกะ D และ N ตามลำดับอาวุโส (HEAD > N4 > N3 > N2 > N1)
 */

const { getMonthDays, addDaysIso, getEffectiveDailyShiftQuota } = require('./rosterValidator');
const { OFF_CODES, DUTY_ROLE_LABELS, RULES, CLINICAL_LADDER_CATALOG, clampMaxConsecutiveOffDays, countsTowardDailyQuota } = require('../config/rosterPolicy');

const LADDER_RANK = Object.fromEntries(CLINICAL_LADDER_CATALOG.map(x => [x.code, x.rank]));

const PRESERVED_LEAVE_CODES = new Set(['V', 'SICK', 'TRN']);
const PRESERVED_OFF_CODES = OFF_CODES;

function generateUnitMonthlyRoster({ storage, unit, monthStr, preserveLeaves = true, preserveApproved = true, preserveManual = false }) {
  const { days, prev3DayIso, prev2DayIso, prevDayIso } = getMonthDays(monthStr);
  const staffList = storage.getStaff({ unitId: unit.unit_id, activeOnly: true });
  const rnPool = staffList.filter(s => s.staff_type === 'RN');
  const pnPool = staffList.filter(s => s.staff_type === 'PN');

  const existingAll = storage.getRosterRange({
    startDate: prev3DayIso,
    endDate: days[days.length - 1]
  });

  const lockedCells = {}; // `${staff_id}_${date}` -> existing cell (SWAPPED bookings/offs + preserved leaves + manual cells + other-unit cells)
  const prevHistory = {}; // `${staff_id}_${date}` -> shift_code on prev3DayIso / prev2DayIso / prevDayIso

  for (const r of existingAll) {
    if (r.work_date === prev3DayIso || r.work_date === prev2DayIso || r.work_date === prevDayIso) {
      prevHistory[`${r.staff_id}_${r.work_date}`] = r.shift_code;
    } else if (r.unit_id !== unit.unit_id) {
      lockedCells[`${r.staff_id}_${r.work_date}`] = { ...r, _otherUnit: true };
    } else if (
      (preserveManual && r.shift_code) ||
      (preserveApproved && r.roster_status === 'SWAPPED' && r.shift_code) ||
      (preserveLeaves && PRESERVED_LEAVE_CODES.has(r.shift_code))
    ) {
      lockedCells[`${r.staff_id}_${r.work_date}`] = r;
    }
  }

  const assigned = {}; // staff_id -> { [date]: cell }
  const counters = {}; // staff_id -> { d: 0, n: 0, total: 0, streak: 0, targetWork: 16 }
  const quotaMap = storage.getMonthlyQuotasMap ? storage.getMonthlyQuotasMap(monthStr) : {};
  const dailyOverrideMap = storage.getDailyShiftQuotasMap
    ? storage.getDailyShiftQuotasMap(unit.unit_id, days[0], days[days.length - 1])
    : {};
  const unitDefaultOffQuota = Number(unit.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA);

  for (const s of staffList) {
    assigned[s.staff_id] = {};
    const sPrev3 = prevHistory[`${s.staff_id}_${prev3DayIso}`] || 'OFF';
    const sPrev2 = prevHistory[`${s.staff_id}_${prev2DayIso}`] || 'OFF';
    const sPrev1 = prevHistory[`${s.staff_id}_${prevDayIso}`] || 'OFF';
    assigned[s.staff_id][prev3DayIso] = { shift_code: sPrev3 };
    assigned[s.staff_id][prev2DayIso] = { shift_code: sPrev2 };
    assigned[s.staff_id][prevDayIso] = { shift_code: sPrev1 };

    let initStreak = 0;
    if (sPrev1 === 'D' || sPrev1 === 'N') {
      initStreak = 1;
      if (sPrev2 === 'D' || sPrev2 === 'N') {
        initStreak = 2;
        if (sPrev3 === 'D' || sPrev3 === 'N') initStreak = 3;
      }
    }

    const personalOffQuota = quotaMap[s.staff_id] !== undefined
      ? Number(quotaMap[s.staff_id])
      : (s.base_off_quota !== null && s.base_off_quota !== undefined ? Number(s.base_off_quota) : unitDefaultOffQuota);
    const targetWork = Math.max(0, days.length - personalOffQuota);

    counters[s.staff_id] = {
      d: 0,
      n: 0,
      inCharge: 0,
      total: 0,
      targetWork,
      streak: initStreak,
      offStreak: 0
    };
  }

  const maxConsecutive = Number(unit.max_consecutive_shifts || RULES.MAX_CONSECUTIVE_SHIFTS_DEFAULT);
  const preferredMaxConsecutive = Math.min(RULES.PREFERRED_MAX_CONSECUTIVE_SHIFTS, Math.max(1, maxConsecutive - 1));
  const maxConsecutiveOff = clampMaxConsecutiveOffDays(unit.max_consecutive_off_days);
  const zones = Array.isArray(unit.zones_list) && unit.zones_list.length > 0
    ? unit.zones_list
    : ['โซนดูแลหลัก'];

  const isValidRnLicense = (st, dStr) => {
    if (st.staff_type !== 'RN') return true;
    if (!st.license_expiry_date) return true;
    return st.license_expiry_date >= dStr;
  };

  const orderedDates = [prev3DayIso, prev2DayIso, prevDayIso, ...days];

  for (let dayIdx = 3; dayIdx < orderedDates.length; dayIdx++) {
    const dStr = orderedDates[dayIdx];
    const prevDate = orderedDates[dayIdx - 1];
    const prev2Date = orderedDates[dayIdx - 2];
    const prev3Date = orderedDates[dayIdx - 3];
    const next1Date = addDaysIso(dStr, 1);
    const next2Date = addDaysIso(dStr, 2);
    const next3Date = addDaysIso(dStr, 3);

    // 1. วางช่องที่ถูกล็อกไว้ก่อน (ทั้งคำขอที่อนุมัติแล้ว SWAPPED: D/N/OFF และวันลา VAC/SICK/TRN)
    for (const st of staffList) {
      const lock = lockedCells[`${st.staff_id}_${dStr}`];
      if (lock) {
        assigned[st.staff_id][dStr] = {
          unit_id: lock._otherUnit ? lock.unit_id : unit.unit_id,
          staff_id: st.staff_id,
          work_date: dStr,
          shift_code: lock.shift_code,
          duty_role: (lock.shift_code === 'D' || lock.shift_code === 'N')
            ? (lock.duty_role || (unit.unit_type === 'OPD' ? (st.staff_type === 'RN' ? 'TRIAGE' : 'ROOM_ASSIST') : 'BEDSIDE'))
            : 'NONE',
          assigned_zone: lock.assigned_zone || '',
          is_overtime: Boolean(lock.is_overtime),
          ot_in_quota: Boolean(lock.ot_in_quota),
          roster_status: lock.roster_status || 'DRAFT',
          note: lock.note || '',
          _otherUnit: Boolean(lock._otherUnit)
        };
      }
    }

    // ฟังก์ชันเลือกบุคลากรลงกะ D และกะ N โดยอนุญาตสูงสุด 3 วันติด (ห้ามเกิน D 3 วัน และ ห้ามเกิน N 3 วัน 100%)
    const pickForShift = (pool, shiftCode, neededCount, otherShiftNeededCount, allowRelaxedTotalStreak = false, shiftAlreadyHasInCharge = false) => {
      if (neededCount <= 0) return [];
      const candidates = pool.filter(st => {
        if (assigned[st.staff_id][dStr]) return false;
        if (!isValidRnLicense(st, dStr)) return false;

        const prev1 = assigned[st.staff_id][prevDate]?.shift_code || 'OFF';
        const prev2 = assigned[st.staff_id][prev2Date]?.shift_code || 'OFF';
        const prev3 = assigned[st.staff_id][prev3Date]?.shift_code || 'OFF';

        // กฎเหล็กข้อ 1: ห้าม ND ชน 24 ชม. (N -> D) เด็ดขาด; ส่วน N_D (NXD) หลีกเลี่ยงในรอบปกติ แต่อนุญาตให้ระบบจัดได้เมื่อคนไม่พอ (allowRelaxedTotalStreak)
        if (shiftCode === 'D' && prev1 === 'N') return false;
        if (!allowRelaxedTotalStreak && shiftCode === 'D' && prev2 === 'N' && prev1 !== 'D' && prev1 !== 'N') return false;

        // กฎเหล็กข้อ 1B (มองไปข้างหน้ากับช่องที่ถูกล็อก): ห้าม ND เด็ดขาด; ส่วน N_D หลีกเลี่ยงในรอบปกติ
        const next1LockCode = lockedCells[`${st.staff_id}_${next1Date}`]?.shift_code || '';
        const next2LockCode = lockedCells[`${st.staff_id}_${next2Date}`]?.shift_code || '';
        const next3LockCode = lockedCells[`${st.staff_id}_${next3Date}`]?.shift_code || '';
        if (shiftCode === 'N' && next1LockCode === 'D') {
          return false;
        }
        if (!allowRelaxedTotalStreak && shiftCode === 'N' && PRESERVED_OFF_CODES.has(next1LockCode) && next2LockCode === 'D') {
          return false;
        }

        // กฎเหล็กข้อ 2 & 3: นับย้อนหลัง + มองไปข้างหน้ากับช่องที่ถูกล็อก ห้าม D เกิน 3 วันติด และห้าม N เกิน 3 คืนติด!
        let backSame = 0;
        if (prev1 === shiftCode) {
          backSame = 1;
          if (prev2 === shiftCode) {
            backSame = 2;
            if (prev3 === shiftCode) backSame = 3;
          }
        }
        let fwdSame = 0;
        if (next1LockCode === shiftCode) {
          fwdSame = 1;
          if (next2LockCode === shiftCode) {
            fwdSame = 2;
            if (next3LockCode === shiftCode) fwdSame = 3;
          }
        }
        if (backSame + 1 + fwdSame > RULES.MAX_CONSECUTIVE_SAME_SHIFT) return false;

        // กฎความเหนื่อยล้ารวม:
        // - รอบปกติ (!allowRelaxedTotalStreak): จำกัดไม่เกิน preferredMaxConsecutive (5 เวรติด เช่น DDDNN, DNNN) เพื่อไม่จัด 6 เวรติดหากไม่ขาดคน
        // - รอบสำรองเมื่อคนขาดจริงๆ (allowRelaxedTotalStreak): อนุญาตสูงสุดถึง maxConsecutive (6 เวรติด เช่น DDDNNN)
        let fwdWork = 0;
        if (next1LockCode === 'D' || next1LockCode === 'N') {
          fwdWork = 1;
          if (next2LockCode === 'D' || next2LockCode === 'N') {
            fwdWork = 2;
            if (next3LockCode === 'D' || next3LockCode === 'N') fwdWork = 3;
          }
        }
        const streakCap = allowRelaxedTotalStreak ? maxConsecutive : preferredMaxConsecutive;
        if (counters[st.staff_id].streak + 1 + fwdWork > streakCap) {
          return false;
        }
        return true;
      });

      // Lookahead Staggering:
      // คนที่ 2 วันก่อนเป็น shiftCode เดียวกัน หากวันนี้ซ้ำอีกจะครบ 3 วันติด (ทำให้พรุ่งนี้ห้ามลงกะนี้ซ้ำเป็นวันที่ 4)
      const availableTodayCount = pool.filter(st => {
        const lock = lockedCells[`${st.staff_id}_${dStr}`];
        return !lock && isValidRnLicense(st, dStr);
      }).length;
      const maxThirdConsecutiveToday = Math.max(1, Math.min(
        Math.ceil(Math.max(1, neededCount) / 2),
        Math.max(1, availableTodayCount - (neededCount + otherShiftNeededCount))
      ));
      const maxSecondConsecutiveToday = Math.max(1, Math.ceil(Math.max(1, neededCount) / 2));

      // เรียงลำดับความยุติธรรม + ป้องกันคนหยุดต่อเนื่องเกิน 9 วัน + Stagger หมุนเวียนสมดุล
      candidates.sort((a, b) => {
        const counterA = counters[a.staff_id];
        const counterB = counters[b.staff_id];
        const aMustBreakOff = counterA.offStreak >= (maxConsecutiveOff - 1) ? 1 : 0;
        const bMustBreakOff = counterB.offStreak >= (maxConsecutiveOff - 1) ? 1 : 0;
        if (aMustBreakOff !== bMustBreakOff) return bMustBreakOff - aMustBreakOff;

        // ป้องกันการเกิด NXD กรณีเมื่อวานเป็น N และพรุ่งนี้ถูกล็อกเป็น D ไว้ (ต้องเชื่อมด้วย D หรือ N ในวันนี้ ห้ามปล่อยว่างเป็น OFF)
        const aBridgeNxd = (assigned[a.staff_id][prevDate]?.shift_code === 'N' &&
          lockedCells[`${a.staff_id}_${next1Date}`]?.shift_code === 'D') ? 1 : 0;
        const bBridgeNxd = (assigned[b.staff_id][prevDate]?.shift_code === 'N' &&
          lockedCells[`${b.staff_id}_${next1Date}`]?.shift_code === 'D') ? 1 : 0;
        if (aBridgeNxd !== bBridgeNxd) return bBridgeNxd - aBridgeNxd;

        const aSameStreak = (assigned[a.staff_id][prevDate]?.shift_code === shiftCode)
          ? ((assigned[a.staff_id][prev2Date]?.shift_code === shiftCode) ? 2 : 1)
          : 0;
        const bSameStreak = (assigned[b.staff_id][prevDate]?.shift_code === shiftCode)
          ? ((assigned[b.staff_id][prev2Date]?.shift_code === shiftCode) ? 2 : 1)
          : 0;

        // ป้องกันการดึงคนที่เพิ่งพักวันแรกหลังลงดึก (prev2=N, prev1=X) กลับไปขึ้นเวร N ซ้ำ (N-X-N)
        // และหากวันพรุ่งนี้หรือมะรืนมีคนลางานเยอะ ให้จัดผู้ที่กำลังจะลา (VAC/SICK/TRN/OFF ล็อก) ขึ้นกะ N/D อย่างเหมาะสม
        const aLockNext1Code = lockedCells[`${a.staff_id}_${next1Date}`]?.shift_code || '';
        const bLockNext1Code = lockedCells[`${b.staff_id}_${next1Date}`]?.shift_code || '';
        const aLeaveTomorrow = PRESERVED_OFF_CODES.has(aLockNext1Code) ? 1 : 0;
        const bLeaveTomorrow = PRESERVED_OFF_CODES.has(bLockNext1Code) ? 1 : 0;

        if (shiftCode === 'D' && aLeaveTomorrow !== bLeaveTomorrow) {
          return bLeaveTomorrow - aLeaveTomorrow;
        }

        if (shiftCode === 'N') {
          const aInFirstPostNightOff = (assigned[a.staff_id][prev2Date]?.shift_code === 'N' &&
            assigned[a.staff_id][prevDate]?.shift_code !== 'D' &&
            assigned[a.staff_id][prevDate]?.shift_code !== 'N') ? 1 : 0;
          const bInFirstPostNightOff = (assigned[b.staff_id][prev2Date]?.shift_code === 'N' &&
            assigned[b.staff_id][prevDate]?.shift_code !== 'D' &&
            assigned[b.staff_id][prevDate]?.shift_code !== 'N') ? 1 : 0;
          if (aInFirstPostNightOff !== bInFirstPostNightOff) {
            return aInFirstPostNightOff - bInFirstPostNightOff;
          }

          const aLockNext2Code = lockedCells[`${a.staff_id}_${next2Date}`]?.shift_code || '';
          const bLockNext2Code = lockedCells[`${b.staff_id}_${next2Date}`]?.shift_code || '';
          const aSingleDayLeaveTomorrow = (aLeaveTomorrow && !PRESERVED_OFF_CODES.has(aLockNext2Code)) ? 1 : 0;
          const bSingleDayLeaveTomorrow = (bLeaveTomorrow && !PRESERVED_OFF_CODES.has(bLockNext2Code)) ? 1 : 0;
          if (aSingleDayLeaveTomorrow !== bSingleDayLeaveTomorrow) {
            return aSingleDayLeaveTomorrow - bSingleDayLeaveTomorrow;
          }
        }

        // ให้ความสำคัญกับผู้ที่ไม่ได้เพิ่งลงกะ N เมื่อวานขึ้นกะ D ก่อน เพื่อลดการสลับ N->D ถี่เกินจำเป็น แต่ยังอนุญาต NNDDD ได้เต็มที่
        if (shiftCode === 'D') {
          const aFromN = assigned[a.staff_id][prevDate]?.shift_code === 'N' ? 1 : 0;
          const bFromN = assigned[b.staff_id][prevDate]?.shift_code === 'N' ? 1 : 0;
          if (aFromN !== bFromN) return aFromN - bFromN;
        }

        const aLoadDiff = counterA.total - counterA.targetWork;
        const bLoadDiff = counterB.total - counterB.targetWork;
        // ถ่วงดุลสัดส่วน D : N ก่อนหากผู้สมัครมีผลต่าง |D - N| เริ่มเอียงเกินกรอบสมดุล (±3 เวร) และยอดเวรรวมห่างกันไม่เกิน 1 เวร
        if (Math.abs(aLoadDiff - bLoadDiff) <= 1) {
          const aNextDiff = Math.abs((shiftCode === 'D' ? counterA.d + 1 : counterA.d) - (shiftCode === 'N' ? counterA.n + 1 : counterA.n));
          const bNextDiff = Math.abs((shiftCode === 'D' ? counterB.d + 1 : counterB.d) - (shiftCode === 'N' ? counterB.n + 1 : counterB.n));
          const aCurrDiff = Math.abs(counterA.d - counterA.n);
          const bCurrDiff = Math.abs(counterB.d - counterB.n);
          const aImprovesSkew = aCurrDiff >= RULES.FAIRNESS_IDEAL_MAX_DN_DIFF && aNextDiff < aCurrDiff ? 1 : 0;
          const bImprovesSkew = bCurrDiff >= RULES.FAIRNESS_IDEAL_MAX_DN_DIFF && bNextDiff < bCurrDiff ? 1 : 0;
          if (aImprovesSkew !== bImprovesSkew) return bImprovesSkew - aImprovesSkew;
        }
        if (aLoadDiff !== bLoadDiff) return aLoadDiff - bLoadDiff;
        if (counterA.total !== counterB.total) return counterA.total - counterB.total;
        if (aSameStreak !== bSameStreak) return aSameStreak - bSameStreak;
        if (shiftCode === 'N' && counterA.n !== counterB.n) return counterA.n - counterB.n;
        if (shiftCode === 'D' && counterA.d !== counterB.d) return counterA.d - counterB.d;
        return ((dayIdx + a.staff_id.charCodeAt(a.staff_id.length - 1)) % 7) -
               ((dayIdx + b.staff_id.charCodeAt(b.staff_id.length - 1)) % 7);
      });

      const nonLeaveTomorrowCount = pool.filter(st => {
        const lockTomorrow = lockedCells[`${st.staff_id}_${next1Date}`];
        return !PRESERVED_OFF_CODES.has(lockTomorrow?.shift_code || '') && isValidRnLicense(st, next1Date);
      }).length;
      const spareOffSlotsTomorrow = Math.max(0, nonLeaveTomorrowCount - (neededCount + otherShiftNeededCount));

      const chosen = [];
      let thirdConsecutiveUsed = 0;
      let secondConsecutiveUsed = 0;
      let forcedOffTomorrowUsed = 0;

      // รอบแรก: เคารพเพดาน Lookahead Staggering ทั้งวันที่ 2 และวันที่ 3 + ตรวจโควตาหยุดคงเหลือของวันพรุ่งนี้
      for (const st of candidates) {
        if (chosen.length >= neededCount) break;
        const prev1 = assigned[st.staff_id][prevDate]?.shift_code;
        const prev2 = assigned[st.staff_id][prev2Date]?.shift_code;
        const isThirdSame = prev1 === shiftCode && prev2 === shiftCode;
        const isSecondSame = prev1 === shiftCode && prev2 !== shiftCode;
        const isLeaveTomorrow = PRESERVED_OFF_CODES.has(lockedCells[`${st.staff_id}_${next1Date}`]?.shift_code || '');

        if (shiftCode === 'N' && isThirdSame && !isLeaveTomorrow && forcedOffTomorrowUsed >= spareOffSlotsTomorrow) {
          continue;
        }

        if (isThirdSame && thirdConsecutiveUsed >= maxThirdConsecutiveToday) {
          continue;
        }
        if (isSecondSame && secondConsecutiveUsed >= maxSecondConsecutiveToday) {
          continue;
        }
        if (isThirdSame) {
          thirdConsecutiveUsed++;
          if (shiftCode === 'N' && !isLeaveTomorrow) forcedOffTomorrowUsed++;
        }
        if (isSecondSame) secondConsecutiveUsed++;
        chosen.push(st);
      }

      // รอบสำรอง: หากยังไม่ครบ neededCount ให้เติมจากผู้ผ่านกฎเหล็กที่เหลือ (ยังคงกัน forcedOffTomorrow สำหรับกะ N ก่อน)
      if (chosen.length < neededCount) {
        for (const st of candidates) {
          if (chosen.length >= neededCount) break;
          if (chosen.includes(st)) continue;
          const isThirdN = shiftCode === 'N' &&
            assigned[st.staff_id][prevDate]?.shift_code === 'N' &&
            assigned[st.staff_id][prev2Date]?.shift_code === 'N';
          const isLeaveTomorrow = PRESERVED_OFF_CODES.has(lockedCells[`${st.staff_id}_${next1Date}`]?.shift_code || '');
          if (isThirdN && !isLeaveTomorrow && forcedOffTomorrowUsed >= spareOffSlotsTomorrow) {
            continue;
          }
          if (isThirdN && !isLeaveTomorrow) forcedOffTomorrowUsed++;
          chosen.push(st);
        }
      }
      if (chosen.length < neededCount) {
        for (const st of candidates) {
          if (chosen.length >= neededCount) break;
          if (!chosen.includes(st)) chosen.push(st);
        }
      }

      // ประกันให้แต่ละกะมีพยาบาล RN ที่ได้รับสิทธิ์ In-Charge ⭐ อย่างน้อย 1 คน (หากกะนี้ยังไม่มี In-Charge จากรายการที่จอง/อนุมัติไว้แล้ว)
      if (!shiftAlreadyHasInCharge && pool.some(s => s.is_in_charge) && chosen.length > 0) {
        if (!chosen.some(s => s.is_in_charge)) {
          const icCand = candidates.find(s => s.is_in_charge && !chosen.includes(s));
          if (icCand) {
            chosen[chosen.length - 1] = icCand;
          }
        } else if (shiftCode === 'D') {
          const remainingIcForNight = pool.filter(s => {
            if (!s.is_in_charge || chosen.includes(s) || assigned[s.staff_id][dStr]) return false;
            if (!isValidRnLicense(s, dStr)) return false;
            const p1 = assigned[s.staff_id][prevDate]?.shift_code;
            const p2 = assigned[s.staff_id][prev2Date]?.shift_code;
            const p3 = assigned[s.staff_id][prev3Date]?.shift_code;
            return !(p1 === 'N' && p2 === 'N' && p3 === 'N');
          });
          const chosenIcList = chosen.filter(s => s.is_in_charge);
          if (remainingIcForNight.length === 0 && chosenIcList.length >= 2) {
            const nonIcReplacement = candidates.find(s => !s.is_in_charge && !chosen.includes(s));
            if (nonIcReplacement) {
              const replaceIdx = chosen.lastIndexOf(chosenIcList[chosenIcList.length - 1]);
              if (replaceIdx >= 0) chosen[replaceIdx] = nonIcReplacement;
            }
          }
        }
      }

      return chosen;
    };

    const dailyQuota = getEffectiveDailyShiftQuota({
      unit,
      activeStaff: staffList,
      dailyOverrideMap,
      workDate: dStr
    });

    const countLockedOnShift = (pool, shiftCode) => pool.filter(s => {
      const colVal = assigned[s.staff_id][dStr];
      return colVal && !colVal._otherUnit && colVal.shift_code === shiftCode && countsTowardDailyQuota(colVal);
    }).length;

    const lockedRnDCount = countLockedOnShift(rnPool, 'D');
    const lockedRnNCount = countLockedOnShift(rnPool, 'N');
    const lockedPnDCount = countLockedOnShift(pnPool, 'D');
    const lockedPnNCount = countLockedOnShift(pnPool, 'N');

    const availableRnsToday = rnPool.filter(s => !assigned[s.staff_id][dStr] && isValidRnLicense(s, dStr)).length;
    const availablePnsToday = pnPool.filter(s => !assigned[s.staff_id][dStr]).length;

    const remMaxRnN = Math.max(0, dailyQuota.effectiveMaxRnN - lockedRnNCount);
    const remMaxPnN = Math.max(0, dailyQuota.effectiveMaxPnN - lockedPnNCount);

    const targetRnD = Math.min(
      dailyQuota.effectiveMaxRnD,
      Math.max(dailyQuota.effectiveMinRnD, lockedRnDCount + availableRnsToday - remMaxRnN)
    );
    const targetPnD = Math.min(
      dailyQuota.effectiveMaxPnD,
      Math.max(dailyQuota.effectiveMinPnD, lockedPnDCount + availablePnsToday - remMaxPnN)
    );

    const markAssigned = (st, shiftCode, dutyRole, zoneName) => {
      assigned[st.staff_id][dStr] = {
        unit_id: unit.unit_id,
        staff_id: st.staff_id,
        work_date: dStr,
        shift_code: shiftCode,
        duty_role: dutyRole,
        assigned_zone: zoneName,
        is_overtime: false,
        roster_status: 'DRAFT',
        note: ''
      };
    };

    for (const [shiftCode, minRn, targetRn, minPn, targetPn, otherRn, otherPn, lockedRnOnShift, lockedPnOnShift, lockedOtherRn, lockedOtherPn] of [
      ['D', dailyQuota.effectiveMinRnD, targetRnD, dailyQuota.effectiveMinPnD, targetPnD, dailyQuota.effectiveMinRnN, dailyQuota.effectiveMinPnN, lockedRnDCount, lockedPnDCount, lockedRnNCount, lockedPnNCount],
      ['N', dailyQuota.effectiveMinRnN, dailyQuota.effectiveMaxRnN, dailyQuota.effectiveMinPnN, dailyQuota.effectiveMaxPnN, dailyQuota.effectiveMinRnD, dailyQuota.effectiveMinPnD, lockedRnNCount, lockedPnNCount, lockedRnDCount, lockedPnDCount]
    ]) {
      const existingLockedRns = rnPool.filter(s => !assigned[s.staff_id][dStr]?._otherUnit && assigned[s.staff_id][dStr]?.shift_code === shiftCode);
      const existingHasInCharge = existingLockedRns.some(s => assigned[s.staff_id][dStr]?.duty_role === 'IN_CHARGE');
      const existingAnyInChargeCapable = existingLockedRns.some(s => s.is_in_charge);

      const needMinRn = Math.max(0, minRn - lockedRnOnShift);
      const needTargetRn = Math.max(0, targetRn - lockedRnOnShift);
      const needOtherRn = Math.max(0, otherRn - lockedOtherRn);

      let chosenRns = [];
      if (needTargetRn > 0) {
        chosenRns = pickForShift(rnPool, shiftCode, needTargetRn, needOtherRn, false, existingHasInCharge || existingAnyInChargeCapable);
        if (chosenRns.length < needMinRn) {
          const remRns = rnPool.filter(x => !chosenRns.includes(x));
          const extra = pickForShift(remRns, shiftCode, needMinRn - chosenRns.length, needOtherRn, true, existingHasInCharge || existingAnyInChargeCapable);
          chosenRns = [...chosenRns, ...extra];
        }
      }

      const needMinPn = Math.max(0, minPn - lockedPnOnShift);
      const needTargetPn = Math.max(0, targetPn - lockedPnOnShift);
      const needOtherPn = Math.max(0, otherPn - lockedOtherPn);

      let chosenPns = [];
      if (needTargetPn > 0) {
        chosenPns = pickForShift(pnPool, shiftCode, needTargetPn, needOtherPn, false, false);
        if (chosenPns.length < needMinPn) {
          const remPns = pnPool.filter(x => !chosenPns.includes(x));
          const extraPn = pickForShift(remPns, shiftCode, needMinPn - chosenPns.length, needOtherPn, true, false);
          chosenPns = [...chosenPns, ...extraPn];
        }
      }

      // หมุนเวียนหัวหน้าเวร (In-Charge ⭐) รายวันอย่างยุติธรรม: หากกะนี้ยังไม่มี In-Charge ที่ถูกล็อกไว้ ให้เลือกผู้เหมาะสม 1 คน
      chosenRns.sort((a, b) => {
        const aSenior = (LADDER_RANK[a.clinical_ladder] || 9) <= 2 ? 1 : 0;
        const bSenior = (LADDER_RANK[b.clinical_ladder] || 9) <= 2 ? 1 : 0;
        if (aSenior !== bSenior) return bSenior - aSenior;
        const aIcCount = counters[a.staff_id]?.inCharge || 0;
        const bIcCount = counters[b.staff_id]?.inCharge || 0;
        if (aIcCount !== bIcCount) return aIcCount - bIcCount;
        return (LADDER_RANK[a.clinical_ladder] || 9) - (LADDER_RANK[b.clinical_ladder] || 9);
      });

      let inChargeGranted = existingHasInCharge;
      if (existingHasInCharge) {
        for (const lrn of existingLockedRns) {
          if (assigned[lrn.staff_id][dStr]?.duty_role === 'IN_CHARGE' && counters[lrn.staff_id]) {
            counters[lrn.staff_id].inCharge++;
          }
        }
      }

      chosenRns.forEach((rn, idx) => {
        const isActingInCharge = !inChargeGranted && idx === 0;
        if (isActingInCharge) {
          inChargeGranted = true;
          if (counters[rn.staff_id]) counters[rn.staff_id].inCharge++;
        }
        markAssigned(
          rn,
          shiftCode,
          isActingInCharge ? 'IN_CHARGE' : (unit.unit_type === 'OPD' ? 'TRIAGE' : 'BEDSIDE'),
          isActingInCharge ? DUTY_ROLE_LABELS.IN_CHARGE_ZONE : zones[(idx + lockedRnOnShift) % zones.length]
        );
      });

      // กรณีช่องกะเต็มจากรายการที่ล็อกไว้ทั้งหมดแต่ยังไม่มี In-Charge ให้แต่งตั้งอาวุโสสุดในกลุ่มที่ล็อกไว้ 1 คน
      if (!inChargeGranted && existingLockedRns.length > 0) {
        const sortedLocked = [...existingLockedRns].sort((a, b) => {
          const aSenior = (LADDER_RANK[a.clinical_ladder] || 9) <= 2 ? 1 : 0;
          const bSenior = (LADDER_RANK[b.clinical_ladder] || 9) <= 2 ? 1 : 0;
          if (aSenior !== bSenior) return bSenior - aSenior;
          return (LADDER_RANK[a.clinical_ladder] || 9) - (LADDER_RANK[b.clinical_ladder] || 9);
        });
        const icLocked = sortedLocked[0];
        if (icLocked && assigned[icLocked.staff_id][dStr]) {
          assigned[icLocked.staff_id][dStr].duty_role = 'IN_CHARGE';
          if (!assigned[icLocked.staff_id][dStr].assigned_zone) {
            assigned[icLocked.staff_id][dStr].assigned_zone = DUTY_ROLE_LABELS.IN_CHARGE_ZONE;
          }
          if (counters[icLocked.staff_id]) counters[icLocked.staff_id].inCharge++;
        }
      }

      chosenPns.forEach((pn, idx) => {
        markAssigned(
          pn,
          shiftCode,
          unit.unit_type === 'OPD' ? 'ROOM_ASSIST' : 'BEDSIDE',
          zones[(idx + lockedPnOnShift) % zones.length]
        );
      });
    }

    // 2. คนที่ไม่ได้ขึ้นเวร D/N และไม่ได้ลา ให้เป็น OFF
    for (const st of staffList) {
      if (!assigned[st.staff_id][dStr]) {
        assigned[st.staff_id][dStr] = {
          unit_id: unit.unit_id,
          staff_id: st.staff_id,
          work_date: dStr,
          shift_code: 'OFF',
          duty_role: 'NONE',
          assigned_zone: '',
          is_overtime: false,
          roster_status: 'DRAFT',
          note: ''
        };
      }

      const code = assigned[st.staff_id][dStr].shift_code;
      if (code === 'D' || code === 'N') {
        counters[st.staff_id].total++;
        if (code === 'D') counters[st.staff_id].d++;
        if (code === 'N') counters[st.staff_id].n++;
        counters[st.staff_id].streak++;
        counters[st.staff_id].offStreak = 0;
      } else {
        counters[st.staff_id].streak = 0;
        counters[st.staff_id].offStreak++;
      }
    }
  }

  const cellsToSave = [];
  for (const st of staffList) {
    for (const dStr of days) {
      if (assigned[st.staff_id][dStr] && !assigned[st.staff_id][dStr]._otherUnit) {
        cellsToSave.push(assigned[st.staff_id][dStr]);
      }
    }
  }

  storage.clearUnitMonthRoster(unit.unit_id, monthStr);
  storage.bulkUpsertRoster(cellsToSave);

  return {
    generatedCells: cellsToSave.length,
    preservedCells: Object.keys(lockedCells).length,
    staffCount: staffList.length,
    daysCount: days.length
  };
}

module.exports = {
  generateUnitMonthlyRoster
};
