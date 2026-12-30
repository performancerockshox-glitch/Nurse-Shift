/**
 * Master Data & Audit API Routes (SSOT)
 * Handles:
 *  - GET / PUT              /api/settings, /api/settings/auto-approve
 *  - GET / POST             /api/skills
 *  - GET / POST / PUT / DEL /api/units, /api/units/:id/status, /api/units/:id/staff
 *  - GET / POST / PUT / DEL /api/shifts, /api/shifts/:code/status
 *  - GET / POST / DEL / SYNC /api/holidays
 *  - GET                    /api/audits
 */

const {
  RULES,
  SETTING_KEYS,
  EXTERNAL_SERVICE_URLS,
  clampAdvanceBookingMaxMonths,
  clampBookingOpenDay,
  normalizeBookingOpenHour,
  formatBookingOpenTime,
  resolveHorizonSettings,
  loadShiftHeadcountPolicy,
  saveShiftHeadcountPolicy,
  resolveHospitalName,
  getPublicPolicySummary
} = require('../config/rosterPolicy');
const { hashPin } = require('../db/storageEngine');
const { INITIAL_THAI_HOLIDAYS, parseThaiHolidaysIcs } = require('../db/thaiHolidaysSeed');
const { loadAutoApprovePolicy, saveAutoApprovePolicy } = require('../services/autoApprovePolicyService');
const { dispatchRouteTable } = require('./routeTable');

async function getSettings(req, res, ctx) {
  const { sendJson, storage, config, requireAuth, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  const dbSettings = storage.getSettingsMap();
  const horizonPol = resolveHorizonSettings(storage);
  const shiftHeadcountPolicy = loadShiftHeadcountPolicy(storage);
  sendJson(res, 200, {
    success: true,
    data: {
      hospital_name: resolveHospitalName(storage, config),
      advance_booking_limit_enabled: horizonPol.enabled,
      advance_booking_max_months: horizonPol.maxMonths,
      booking_open_day: horizonPol.openDay,
      booking_open_hour: horizonPol.openHour,
      has_master_password: Boolean(dbSettings[SETTING_KEYS.CLEAR_ROSTER_PASSWORD_HASH]),
      auto_approve_policy: loadAutoApprovePolicy(storage),
      shift_headcount_policy: shiftHeadcountPolicy
    },
    policy: getPublicPolicySummary(horizonPol, shiftHeadcountPolicy)
  });
  return true;
}

async function updateSettings(req, res, ctx) {
  const { readJsonBody, sendJson, storage, config, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const body = await readJsonBody(req);
  if (body.hospital_name !== undefined && String(body.hospital_name).trim()) {
    storage.setSetting(SETTING_KEYS.HOSPITAL_NAME, String(body.hospital_name).trim(), 'ชื่อสถานพยาบาล / ฝ่ายการพยาบาล');
  }
  if (body.advance_booking_limit_enabled !== undefined) {
    const isEnabled = !['0', 'false', 'off', 'no'].includes(String(body.advance_booking_limit_enabled).trim().toLowerCase())
      && Boolean(body.advance_booking_limit_enabled);
    storage.setSetting(SETTING_KEYS.ADVANCE_BOOKING_LIMIT_ENABLED, isEnabled ? '1' : '0', 'เปิดใช้งานกฎจำกัดการจองและจัดตารางเวรล่วงหน้า (1=เปิด, 0=ปิด)');
  }
  if (body.advance_booking_max_months !== undefined) {
    storage.setSetting(SETTING_KEYS.ADVANCE_BOOKING_MAX_MONTHS, String(clampAdvanceBookingMaxMonths(body.advance_booking_max_months)), 'จำนวนเดือนสูงสุดที่อนุญาตให้จองเวรล่วงหน้า');
  }
  if (body.booking_open_day !== undefined) {
    storage.setSetting(SETTING_KEYS.BOOKING_OPEN_DAY, String(clampBookingOpenDay(body.booking_open_day)), 'วันที่เปิดรอบการจองเดือนใหม่');
  }
  if (body.booking_open_hour !== undefined) {
    storage.setSetting(SETTING_KEYS.BOOKING_OPEN_HOUR, String(normalizeBookingOpenHour(body.booking_open_hour)), 'ชั่วโมงที่เปิดรอบการจองเดือนใหม่ (เวลาไทย)');
  }
  if (body.clear_roster_password !== undefined && String(body.clear_roster_password).trim()) {
    storage.setSetting(SETTING_KEYS.CLEAR_ROSTER_PASSWORD_HASH, hashPin(body.clear_roster_password), 'รหัสผ่านกลางสำหรับล้างตารางและผู้ดูแลระบบ (เข้ารหัส scrypt)');
  }
  if (body.shift_headcount_policy && typeof body.shift_headcount_policy === 'object') {
    saveShiftHeadcountPolicy(storage, body.shift_headcount_policy);
  }
  const horizonPol = resolveHorizonSettings(storage);
  const shiftHeadcountPolicy = loadShiftHeadcountPolicy(storage);
  logAudit({
    action: 'UPDATE_SETTINGS',
    unit_id: null,
    detail: `อัปเดตค่าตั้งค่าระบบกลาง (จำกัดจองล่วงหน้า: ${horizonPol.enabled ? `เปิด สูงสุด ${horizonPol.maxMonths} เดือน • เปิดรอบวันที่ ${horizonPol.openDay} เวลา ${formatBookingOpenTime(horizonPol.openHour)} น.` : 'ปิดจำกัดล่วงหน้า'} • ระดับที่นับอัตรากำลัง: [${shiftHeadcountPolicy.counted_ladders.join(', ') || 'ไม่มี'}])`
  });
  const updated = storage.getSettingsMap();
  sendJson(res, 200, {
    success: true,
    data: {
      hospital_name: updated[SETTING_KEYS.HOSPITAL_NAME] || resolveHospitalName(storage, config),
      advance_booking_limit_enabled: horizonPol.enabled,
      advance_booking_max_months: horizonPol.maxMonths,
      booking_open_day: horizonPol.openDay,
      booking_open_hour: horizonPol.openHour,
      has_master_password: Boolean(updated[SETTING_KEYS.CLEAR_ROSTER_PASSWORD_HASH]),
      auto_approve_policy: loadAutoApprovePolicy(storage),
      shift_headcount_policy: shiftHeadcountPolicy
    },
    policy: getPublicPolicySummary(horizonPol, shiftHeadcountPolicy)
  });
  return true;
}

async function getAutoApprovePolicy(req, res, ctx) {
  if (!ctx.requireAuth()) return true;
  ctx.sendJson(res, 200, { success: true, policy: loadAutoApprovePolicy(ctx.storage) });
  return true;
}

async function updateAutoApprovePolicy(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  const body = await readJsonBody(req);
  const saved = saveAutoApprovePolicy(storage, body.policy || body);
  logAudit({
    action: 'UPDATE_AUTO_APPROVE_POLICY',
    unit_id: null,
    detail: `${saved.enabled ? 'เปิด' : 'ปิด'}ระบบอนุมัติอัตโนมัติเมื่อมีโควตาเหลือ (จองเวร D/N: ${saved.auto_shift_booking ? 'เปิด' : 'ปิด'}, ขอหยุด OFF: ${saved.auto_pre_off_only ? 'เปิด' : 'ปิด'}, กันเหมาเวร N เกิน ±${saved.max_dn_spread_for_auto}: ${saved.enforce_dn_fairness_guard ? 'เปิด' : 'ปิด'}, เฉพาะ Draft: ${saved.draft_only ? 'ใช่' : 'ไม่'})`
  });
  sendJson(res, 200, { success: true, policy: saved });
  return true;
}

async function listSkills(req, res, ctx) {
  const { query, sendJson, storage, requireAuth } = ctx;
  if (!requireAuth()) return true;
  sendJson(res, 200, { success: true, data: storage.getSkills(query.staffType || null), byType: storage.getSkillsByType() });
  return true;
}

async function createSkill(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  const body = await readJsonBody(req);
  const skillName = String(body.skill_name || '').trim();
  if (!skillName) {
    sendJson(res, 400, { success: false, message: 'กรุณาระบุชื่อทักษะเฉพาะทาง' });
    return true;
  }
  const saved = storage.addSkill({ staff_type: body.staff_type || 'RN', skill_name: skillName });
  sendJson(res, 200, { success: true, data: saved, byType: storage.getSkillsByType() });
  return true;
}

async function listUnits(req, res, ctx) {
  const { query, sendJson, storage, requireAuth } = ctx;
  if (!requireAuth()) return true;
  sendJson(res, 200, { success: true, data: storage.getUnits({ includeInactive: query.includeInactive === 'true' }) });
  return true;
}

async function createUnit(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const body = await readJsonBody(req);
  if (!body.unit_name) {
    sendJson(res, 400, { success: false, message: 'กรุณาระบุชื่อหอผู้ป่วย/แผนก' });
    return true;
  }
  if (body.max_consecutive_off_days !== undefined && Number(body.max_consecutive_off_days) > RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP) {
    sendJson(res, 400, { success: false, code: 'MAX_OFF_CAP_9', message: 'เพดานขอหยุดต่อเนื่องสูงสุดต้องไม่เกิน 9 วัน' });
    return true;
  }
  const saved = storage.upsertUnit(body);
  logAudit({
    action: 'UPSERT_UNIT',
    unit_id: saved.unit_id,
    detail: `บันทึกข้อมูลแผนก ${saved.unit_name} (${saved.unit_code} | ${saved.unit_type} | ${saved.is_active ? 'Active' : 'Inactive'})`
  });
  sendJson(res, 200, { success: true, data: saved, units: storage.getUnits(), allUnits: storage.getUnits({ includeInactive: true }) });
  return true;
}

async function setUnitStatus(req, res, ctx, match) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const unitId = decodeURIComponent(match[1]);
  const body = await readJsonBody(req);
  const updated = storage.setUnitActive(unitId, Boolean(body.is_active));
  if (!updated) {
    sendJson(res, 404, { success: false, message: 'ไม่พบหอผู้ป่วย/แผนกที่ต้องการเปลี่ยนสถานะ' });
    return true;
  }
  logAudit({
    action: 'SET_UNIT_STATUS',
    unit_id: updated.unit_id,
    detail: `${updated.is_active ? 'เปิดใช้งาน (Active)' : 'ปิดใช้งาน (Inactive)'} หอผู้ป่วย/แผนก ${updated.unit_name} (${updated.unit_code})`
  });
  sendJson(res, 200, { success: true, data: updated, units: storage.getUnits(), allUnits: storage.getUnits({ includeInactive: true }) });
  return true;
}

async function getUnitStaff(req, res, ctx, match) {
  const { sendJson, storage, requireAuth, sanitizeStaff, MANAGER_ROLES } = ctx;
  const unitId = decodeURIComponent(match[1]);
  const unit = storage.getUnitById(unitId);
  if (!unit) {
    sendJson(res, 404, { success: false, message: 'ไม่พบแผนกที่ระบุ' });
    return true;
  }
  if (!requireAuth(MANAGER_ROLES, unitId)) return true;
  sendJson(res, 200, {
    success: true,
    unit,
    assignedStaffIds: storage.getUnitAssignedStaffIds(unitId),
    poolStaff: storage.getStaff({ activeOnly: true }).map(sanitizeStaff)
  });
  return true;
}

async function setUnitStaff(req, res, ctx, match) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, getCurrentThaiMonth, buildFullRosterResponse, MANAGER_ROLES } = ctx;
  const unitId = decodeURIComponent(match[1]);
  const unit = storage.getUnitById(unitId);
  if (!unit) {
    sendJson(res, 404, { success: false, message: 'ไม่พบแผนกที่ระบุ' });
    return true;
  }
  if (!requireAuth(MANAGER_ROLES, unitId)) return true;
  const body = await readJsonBody(req);
  const staffIds = Array.isArray(body.staff_ids) ? [...new Set(body.staff_ids.map(x => String(x || '').trim()).filter(Boolean))] : [];

  const unitsMap = {};
  for (const u of storage.getUnits()) unitsMap[u.unit_id] = u.unit_name;
  const assignedMap = storage.getStaffAssignedUnitsMap();
  for (const sid of staffIds) {
    const staffRec = storage.getStaffById(sid);
    if (!staffRec) continue;
    const otherUnits = [...new Set([...(assignedMap[sid] || []), ...(staffRec.primary_unit_id ? [staffRec.primary_unit_id] : [])])].filter(u => u && u !== unitId);
    if (otherUnits.length > 0) {
      const otherNames = otherUnits.map(u => unitsMap[u] || u).join(', ');
      sendJson(res, 409, {
        success: false, code: 'STAFF_ALREADY_ASSIGNED_OTHER_UNIT', staff_id: sid, other_units: otherUnits,
        message: `ไม่สามารถเลือก ${staffRec.full_name} เข้าแผนกนี้ได้ เนื่องจากประจำอยู่ที่แผนก ${otherNames} อยู่แล้ว (กรุณานำออกจากแผนกเดิมก่อน)`
      });
      return true;
    }
  }
  const savedIds = storage.setUnitStaffAssignments(unitId, staffIds);
  logAudit({ action: 'ASSIGN_UNIT_STAFF', unit_id: unitId, detail: `เลือกพยาบาลเข้าแผนก ${unit.unit_name} จำนวน ${savedIds.length} คน` });
  const monthStr = body.month || getCurrentThaiMonth();
  sendJson(res, 200, { success: true, assignedStaffIds: savedIds, ...buildFullRosterResponse(unitId, monthStr) });
  return true;
}

async function updateUnit(req, res, ctx, match) {
  const { readJsonBody, sendJson, storage, requireAuth, getHeadNurseAllowedUnits, logAudit, MANAGER_ROLES } = ctx;
  const unitId = decodeURIComponent(match[1]);
  if (!requireAuth(MANAGER_ROLES, unitId)) return true;
  const body = await readJsonBody(req);
  if (body.max_consecutive_off_days !== undefined && Number(body.max_consecutive_off_days) > RULES.MAX_CONSECUTIVE_OFF_DAYS_HARD_CAP) {
    sendJson(res, 400, { success: false, code: 'MAX_OFF_CAP_9', message: 'เพดานขอหยุดต่อเนื่องสูงสุดต้องไม่เกิน 9 วันตามข้อบังคับระบบ' });
    return true;
  }
  const saved = storage.upsertUnit({ ...body, unit_id: unitId });
  const applyMonth = String(body.apply_default_off_quota_month || '').trim();
  let syncedCount = 0;
  if (applyMonth && /^\d{4}-\d{2}$/.test(applyMonth) && body.default_off_quota !== undefined) {
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    const applyAllStaff = !allowedUnits && body.apply_default_off_quota_all_staff !== false;
    let targetStaffList;
    if (applyAllStaff) {
      targetStaffList = storage.getStaff({ activeOnly: true });
      for (const otherUnit of storage.getUnits()) {
        if (otherUnit.unit_id !== unitId && Number(otherUnit.default_off_quota) !== Number(saved.default_off_quota)) {
          storage.upsertUnit({ ...otherUnit, default_off_quota: saved.default_off_quota });
        }
      }
    } else {
      const staffInUnit = storage.getStaff({ unitId, activeOnly: true });
      const unassignedPool = storage.getStaff({ activeOnly: true }).filter(
        st => (!Array.isArray(st.assigned_units) || st.assigned_units.length === 0) && !st.primary_unit_id
      );
      targetStaffList = [...staffInUnit, ...unassignedPool];
    }
    const targetsMap = new Map();
    for (const st of targetStaffList) targetsMap.set(st.staff_id, st);
    for (const st of targetsMap.values()) {
      storage.adjustStaffMonthlyOffQuota(st.staff_id, applyMonth, { exactQuota: saved.default_off_quota });
      syncedCount++;
    }
  }
  logAudit({
    action: 'UPDATE_UNIT',
    unit_id: saved.unit_id,
    detail: `ปรับเกณฑ์แผนก ${saved.unit_name} (โควตาวันหยุดเริ่มต้น ${saved.default_off_quota} วัน/เดือน${syncedCount > 0 ? ` • อัปเดตโควตาเดือน ${applyMonth} จำนวน ${syncedCount} คน` : ''} | เพดานหยุดต่อเนื่อง ${saved.max_consecutive_off_days} วัน)`
  });
  sendJson(res, 200, {
    success: true, data: saved, syncedQuotaStaffCount: syncedCount,
    units: storage.getUnits(), allUnits: storage.getUnits({ includeInactive: true })
  });
  return true;
}

async function deleteUnit(req, res, ctx, match) {
  const { sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const unitId = decodeURIComponent(match[1]);
  const targetUnit = storage.getUnitById(unitId);
  const result = storage.deleteUnit(unitId);
  if (!result.deleted) {
    if (result.reason === 'NOT_FOUND') {
      sendJson(res, 404, { success: false, message: 'ไม่พบหอผู้ป่วย/แผนกที่ต้องการลบ' });
      return true;
    }
    if (result.reason === 'IN_USE') {
      const reasons = [];
      if (result.staffCount > 0) reasons.push(`มีบุคลากรสังกัด ${result.staffCount} คน`);
      if (result.rosterCount > 0) reasons.push(`มีตารางเวร ${result.rosterCount} รายการ`);
      if (result.swapCount > 0) reasons.push(`มีประวัติคำขอ ${result.swapCount} รายการ`);
      sendJson(res, 409, {
        success: false, code: 'UNIT_IN_USE',
        message: `ไม่สามารถลบแผนก "${targetUnit?.unit_name || unitId}" ได้ เนื่องจาก${reasons.join(', ')} (แนะนำให้เปลี่ยนสถานะเป็น Inactive แทน)`
      });
      return true;
    }
  }
  logAudit({ action: 'DELETE_UNIT_MASTER', unit_id: unitId, detail: `ลบหอผู้ป่วย/แผนก ${targetUnit?.unit_name || unitId} (${unitId}) ออกจาก Master` });
  sendJson(res, 200, { success: true, units: storage.getUnits(), allUnits: storage.getUnits({ includeInactive: true }) });
  return true;
}

async function listShifts(req, res, ctx) {
  if (!ctx.requireAuth()) return true;
  ctx.sendJson(res, 200, { success: true, data: ctx.storage.getShifts({ includeInactive: ctx.query.includeInactive === 'true' }) });
  return true;
}

async function createShift(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const body = await readJsonBody(req);
  const rawCode = String(body.shift_code || '').trim().toUpperCase();
  if (!rawCode || !/^[A-Z0-9_-]{1,12}$/.test(rawCode)) {
    sendJson(res, 400, { success: false, code: 'INVALID_SHIFT_CODE', message: 'รหัสเวร/การลาต้องเป็นตัวอักษรภาษาอังกฤษหรือตัวเลข 1-12 ตัวอักษร (เช่น D, N, OFF, BIZ, MAT)' });
    return true;
  }
  if (!String(body.shift_name_th || '').trim()) {
    sendJson(res, 400, { success: false, code: 'MISSING_SHIFT_NAME', message: 'กรุณาระบุชื่อภาษาไทยของรหัสเวร/ประเภทการลา' });
    return true;
  }
  try {
    const saved = storage.upsertShiftDefinition({ ...body, shift_code: rawCode });
    logAudit({ action: 'UPSERT_SHIFT_MASTER', detail: `บันทึกรหัส Master เวร/การลา [${saved.shift_code}] ${saved.shift_name_th} (${saved.shift_category} | ${saved.is_active ? 'Active' : 'Inactive'})` });
    sendJson(res, 200, { success: true, data: saved, shifts: storage.getShifts(), allShifts: storage.getShifts({ includeInactive: true }) });
  } catch (err) {
    sendJson(res, 400, { success: false, message: err.message });
  }
  return true;
}

async function setShiftStatus(req, res, ctx, match) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const shiftCode = decodeURIComponent(match[1]).toUpperCase();
  const body = await readJsonBody(req);
  try {
    const updated = storage.setShiftActive(shiftCode, Boolean(body.is_active));
    if (!updated) {
      sendJson(res, 404, { success: false, message: 'ไม่พบรหัสเวร/การลาที่ต้องการเปลี่ยนสถานะ' });
      return true;
    }
    logAudit({ action: 'SET_SHIFT_STATUS', detail: `${updated.is_active ? 'เปิดใช้งาน (Active)' : 'ปิดใช้งาน (Inactive)'} รหัสเวร/การลา [${updated.shift_code}] ${updated.shift_name_th}` });
    sendJson(res, 200, { success: true, data: updated, shifts: storage.getShifts(), allShifts: storage.getShifts({ includeInactive: true }) });
  } catch (err) {
    sendJson(res, 400, { success: false, code: 'LOCKED_SHIFT_CODE', message: err.message });
  }
  return true;
}

async function updateShift(req, res, ctx, match) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const shiftCode = decodeURIComponent(match[1]).toUpperCase();
  const body = await readJsonBody(req);
  try {
    const updated = storage.updateShiftRates(shiftCode, body);
    if (!updated) {
      sendJson(res, 404, { success: false, message: 'ไม่พบรหัสกะที่ต้องการแก้ไข' });
      return true;
    }
    logAudit({ action: 'UPDATE_SHIFT_MASTER', detail: `อัปเดตรหัสเวร/การลา [${shiftCode}] ${updated.shift_name_th} (RN=${updated.rn_allowance_rate}/${updated.rn_ot_rate}/อาหาร ${updated.rn_meal_rate} | PN=${updated.pn_allowance_rate}/${updated.pn_ot_rate}/อาหาร ${updated.pn_meal_rate})` });
    sendJson(res, 200, { success: true, data: updated, shifts: storage.getShifts(), allShifts: storage.getShifts({ includeInactive: true }) });
  } catch (err) {
    sendJson(res, 400, { success: false, message: err.message });
  }
  return true;
}

async function deleteShift(req, res, ctx, match) {
  const { sendJson, storage, requireAuth, logAudit, ADMIN_ROLES } = ctx;
  if (!requireAuth(ADMIN_ROLES)) return true;
  const shiftCode = decodeURIComponent(match[1]).toUpperCase();
  try {
    const result = storage.deleteShiftDefinition(shiftCode);
    if (!result.deleted) {
      if (result.reason === 'NOT_FOUND') {
        sendJson(res, 404, { success: false, message: 'ไม่พบรหัสเวร/การลาที่ต้องการลบ' });
        return true;
      }
      if (result.reason === 'IN_USE') {
        sendJson(res, 409, {
          success: false, code: 'SHIFT_IN_USE',
          message: `ไม่สามารถลบรหัส "${shiftCode}" ได้ เนื่องจากถูกใช้งานอยู่ในตารางเวรแล้ว ${result.usedCount} รายการ (แนะนำให้เปลี่ยนสถานะเป็น Inactive แทน)`
        });
        return true;
      }
    }
    logAudit({ action: 'DELETE_SHIFT_MASTER', detail: `ลบรหัส Master เวร/การลา [${shiftCode}] ออกจากระบบ` });
    sendJson(res, 200, { success: true, shifts: storage.getShifts(), allShifts: storage.getShifts({ includeInactive: true }) });
  } catch (err) {
    sendJson(res, 400, { success: false, code: 'LOCKED_SHIFT_CODE', message: err.message });
  }
  return true;
}

async function listHolidays(req, res, ctx) {
  const { query, sendJson, storage, requireAuth } = ctx;
  if (!requireAuth()) return true;
  sendJson(res, 200, {
    success: true,
    data: storage.getHolidays({ year: query.year || null, month: query.month || null, activeOnly: query.includeInactive !== 'true' })
  });
  return true;
}

async function upsertHoliday(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  const body = await readJsonBody(req);
  if (!body.holiday_date || !body.holiday_name_th) {
    sendJson(res, 400, { success: false, message: 'กรุณาระบุวันที่ (YYYY-MM-DD) และชื่อวันหยุด' });
    return true;
  }
  const saved = storage.upsertHoliday({
    holiday_date: body.holiday_date, holiday_name_th: body.holiday_name_th,
    holiday_type: body.holiday_type || 'SPECIAL', source: 'CUSTOM', is_active: body.is_active !== false
  });
  logAudit({ action: 'UPSERT_HOLIDAY', unit_id: body.unit_id || null, detail: `บันทึกวันหยุดพิเศษ/นักขัตฤกษ์: ${saved.holiday_date} — ${saved.holiday_name_th} (${saved.holiday_type})` });
  sendJson(res, 200, { success: true, data: saved, allHolidays: storage.getHolidays({ activeOnly: true }) });
  return true;
}

async function deleteHoliday(req, res, ctx, match) {
  const { query, readJsonBody, sendJson, storage, requireAuth, logAudit, verifyActionConfirmPassword, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  const dateIso = match[1];
  const body = await readJsonBody(req);
  const inputPwd = String(body.confirm_password ?? '').trim();
  if (!verifyActionConfirmPassword(inputPwd, query.unitId || null)) {
    sendJson(res, 401, {
      success: false, code: 'INVALID_CLEAR_PASSWORD',
      message: 'รหัสผ่านยืนยันการลบวันหยุดไม่ถูกต้อง (กรุณาใช้รหัสผ่าน/PIN บัญชีของคุณ, รหัสผ่านกลาง หรือ PIN หัวหน้าแผนก)'
    });
    return true;
  }
  const delRes = storage.deleteHoliday(dateIso);
  logAudit({ action: 'DELETE_HOLIDAY', unit_id: query.unitId || null, detail: `ลบวันหยุดออกจากปฏิทินระบบ: ${dateIso}` });
  sendJson(res, 200, { success: true, ...delRes, allHolidays: storage.getHolidays({ activeOnly: true }) });
  return true;
}

async function syncHolidays(req, res, ctx) {
  const { readJsonBody, sendJson, storage, requireAuth, logAudit, MANAGER_ROLES } = ctx;
  if (!requireAuth(MANAGER_ROLES)) return true;
  const body = await readJsonBody(req);
  let syncMode = 'online_google_ics';
  let syncedItems = [];

  if (!body.offlineOnly) {
    try {
      const resp = await fetch(EXTERNAL_SERVICE_URLS.THAI_HOLIDAY_ICS, {
        signal: AbortSignal.timeout ? AbortSignal.timeout(7000) : undefined
      });
      if (resp.ok) syncedItems = parseThaiHolidaysIcs(await resp.text());
    } catch (netErr) {
      // เครื่องอยู่ในเครือข่ายปิดหรือไม่มีอินเทอร์เน็ต -> ใช้ชุดวันหยุดราชการไทย Built-in ในเครื่องแทน
    }
  }
  if (syncedItems.length === 0) {
    syncMode = 'offline_builtin_seed';
    syncedItems = INITIAL_THAI_HOLIDAYS;
  } else {
    const onlineDates = new Set(syncedItems.map(x => x.holiday_date));
    for (const seedH of INITIAL_THAI_HOLIDAYS) {
      if (!onlineDates.has(seedH.holiday_date)) syncedItems.push(seedH);
    }
  }
  const statsSync = storage.bulkSyncHolidays(syncedItems, { preserveCustom: true });
  logAudit({
    action: 'SYNC_THAI_HOLIDAYS',
    unit_id: body.unit_id || null,
    detail: `ซิงก์ปฏิทินวันหยุดประเทศไทยสำเร็จ (${syncMode === 'online_google_ics' ? 'Google Thai Holidays Online' : 'ฐานข้อมูลวันหยุดไทยในเครื่อง'} — อัปเดต ${statsSync.upsertedCount} วัน)`
  });
  sendJson(res, 200, { success: true, syncMode, ...statsSync, allHolidays: storage.getHolidays({ activeOnly: true }) });
  return true;
}

async function listAudits(req, res, ctx) {
  const { query, sendJson, storage, requireAuth, SUPER_ADMIN_ROLES } = ctx;
  if (!requireAuth(SUPER_ADMIN_ROLES)) return true;
  sendJson(res, 200, { success: true, data: storage.getAuditLogs(query.unitId || null, Number(query.limit || 40)) });
  return true;
}

const MASTER_ROUTES = [
  { method: 'GET', path: '/api/settings', handler: getSettings },
  { method: 'PUT', path: '/api/settings', handler: updateSettings },
  { method: 'GET', path: '/api/settings/auto-approve', handler: getAutoApprovePolicy },
  { method: 'PUT', path: '/api/settings/auto-approve', handler: updateAutoApprovePolicy },
  { method: 'GET', path: '/api/skills', handler: listSkills },
  { method: 'POST', path: '/api/skills', handler: createSkill },
  { method: 'GET', path: '/api/units', handler: listUnits },
  { method: 'POST', path: '/api/units', handler: createUnit },
  { method: ['POST', 'PATCH'], pattern: /^\/api\/units\/([^/]+)\/status$/, handler: setUnitStatus },
  { method: 'GET', pattern: /^\/api\/units\/([^/]+)\/staff$/, handler: getUnitStaff },
  { method: 'PUT', pattern: /^\/api\/units\/([^/]+)\/staff$/, handler: setUnitStaff },
  { method: 'PUT', pattern: /^\/api\/units\/([^/]+)$/, handler: updateUnit },
  { method: 'DELETE', pattern: /^\/api\/units\/([^/]+)$/, handler: deleteUnit },
  { method: 'GET', path: '/api/shifts', handler: listShifts },
  { method: 'POST', path: '/api/shifts', handler: createShift },
  { method: ['POST', 'PATCH'], pattern: /^\/api\/shifts\/([^/]+)\/status$/, handler: setShiftStatus },
  { method: 'PUT', pattern: /^\/api\/shifts\/([^/]+)$/, handler: updateShift },
  { method: 'DELETE', pattern: /^\/api\/shifts\/([^/]+)$/, handler: deleteShift },
  { method: 'GET', path: '/api/holidays', handler: listHolidays },
  { method: 'POST', path: '/api/holidays', handler: upsertHoliday },
  { method: 'DELETE', pattern: /^\/api\/holidays\/(\d{4}-\d{2}-\d{2})$/, handler: deleteHoliday },
  { method: 'POST', path: '/api/holidays/sync', handler: syncHolidays },
  { method: 'GET', path: '/api/audits', handler: listAudits }
];

async function handleMasterRoutes(req, res, ctx) {
  return dispatchRouteTable(MASTER_ROUTES, req, res, ctx);
}

module.exports = { handleMasterRoutes };
