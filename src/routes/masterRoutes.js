/**
 * Master Data & Audit API Routes (SSOT)
 * Handles:
 *  - GET / PUT             /api/settings
 *  - GET / POST            /api/skills
 *  - GET / POST / PUT / DEL /api/units, /api/units/:id/status, /api/units/:id/staff
 *  - GET / POST / PUT / DEL /api/shifts, /api/shifts/:code/status
 *  - GET / POST / DEL / SYNC /api/holidays
 *  - GET                   /api/audits
 */

const {
  RULES,
  SETTING_KEYS,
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

async function handleMasterRoutes(req, res, ctx) {
  const {
    pathname, query, readJsonBody, sendJson, storage, config,
    requireAuth, getHeadNurseAllowedUnits, logAudit, verifyActionConfirmPassword,
    getCurrentThaiMonth, buildFullRosterResponse, sanitizeStaff,
    ADMIN_ROLES, MANAGER_ROLES
  } = ctx;

  // 1. GET / PUT /api/settings — จัดการค่าตั้งค่าระบบกลางในฐานข้อมูล (m_system_settings)
  if (pathname === '/api/settings') {
    if (req.method === 'GET') {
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
          has_master_password: Boolean(dbSettings.clear_roster_password_hash),
          auto_approve_policy: loadAutoApprovePolicy(storage),
          shift_headcount_policy: shiftHeadcountPolicy
        },
        policy: getPublicPolicySummary(horizonPol, shiftHeadcountPolicy)
      });
      return true;
    }
    if (req.method === 'PUT') {
      if (!requireAuth(ADMIN_ROLES)) return true;
      const body = await readJsonBody(req);
      if (body.hospital_name !== undefined && String(body.hospital_name).trim()) {
        storage.setSetting('hospital_name', String(body.hospital_name).trim(), 'ชื่อสถานพยาบาล / ฝ่ายการพยาบาล');
      }
      if (body.advance_booking_limit_enabled !== undefined) {
        const isEnabled = !['0', 'false', 'off', 'no'].includes(String(body.advance_booking_limit_enabled).trim().toLowerCase())
          && Boolean(body.advance_booking_limit_enabled);
        storage.setSetting(
          SETTING_KEYS.ADVANCE_BOOKING_LIMIT_ENABLED,
          isEnabled ? '1' : '0',
          'เปิดใช้งานกฎจำกัดการจองและจัดตารางเวรล่วงหน้า (1=เปิด, 0=ปิด)'
        );
      }
      if (body.advance_booking_max_months !== undefined) {
        const m = clampAdvanceBookingMaxMonths(body.advance_booking_max_months);
        storage.setSetting(SETTING_KEYS.ADVANCE_BOOKING_MAX_MONTHS, String(m), 'จำนวนเดือนสูงสุดที่อนุญาตให้จองเวรล่วงหน้า');
      }
      if (body.booking_open_day !== undefined) {
        const d = clampBookingOpenDay(body.booking_open_day);
        storage.setSetting(SETTING_KEYS.BOOKING_OPEN_DAY, String(d), 'วันที่เปิดรอบการจองเดือนใหม่');
      }
      if (body.booking_open_hour !== undefined) {
        const h = normalizeBookingOpenHour(body.booking_open_hour);
        storage.setSetting(SETTING_KEYS.BOOKING_OPEN_HOUR, String(h), 'ชั่วโมงที่เปิดรอบการจองเดือนใหม่ (เวลาไทย)');
      }
      if (body.clear_roster_password !== undefined && String(body.clear_roster_password).trim()) {
        storage.setSetting('clear_roster_password_hash', hashPin(body.clear_roster_password), 'รหัสผ่านกลางสำหรับล้างตารางและผู้ดูแลระบบ (เข้ารหัส scrypt)');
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
          hospital_name: updated.hospital_name || resolveHospitalName(storage, config),
          advance_booking_limit_enabled: horizonPol.enabled,
          advance_booking_max_months: horizonPol.maxMonths,
          booking_open_day: horizonPol.openDay,
          booking_open_hour: horizonPol.openHour,
          has_master_password: Boolean(updated.clear_roster_password_hash),
          auto_approve_policy: loadAutoApprovePolicy(storage),
          shift_headcount_policy: shiftHeadcountPolicy
        },
        policy: getPublicPolicySummary(horizonPol, shiftHeadcountPolicy)
      });
      return true;
    }
  }

  // 1B. GET / PUT /api/settings/auto-approve — ตั้งค่านโยบายอนุมัติคำขออัตโนมัติเมื่อมีโควตาเหลือ
  if (pathname === '/api/settings/auto-approve') {
    if (req.method === 'GET') {
      if (!requireAuth()) return true;
      sendJson(res, 200, {
        success: true,
        policy: loadAutoApprovePolicy(storage)
      });
      return true;
    }
    if (req.method === 'PUT') {
      if (!requireAuth(MANAGER_ROLES)) return true;
      const body = await readJsonBody(req);
      const saved = saveAutoApprovePolicy(storage, body.policy || body);
      logAudit({
        action: 'UPDATE_AUTO_APPROVE_POLICY',
        unit_id: null,
        detail: `${saved.enabled ? 'เปิด' : 'ปิด'}ระบบอนุมัติอัตโนมัติเมื่อมีโควตาเหลือ (จองเวร D/N: ${saved.auto_shift_booking ? 'เปิด' : 'ปิด'}, ขอหยุด OFF: ${saved.auto_pre_off_only ? 'เปิด' : 'ปิด'}, กันเหมาเวร N เกิน ±${saved.max_dn_spread_for_auto}: ${saved.enforce_dn_fairness_guard ? 'เปิด' : 'ปิด'}, เฉพาะ Draft: ${saved.draft_only ? 'ใช่' : 'ไม่'})`
      });
      sendJson(res, 200, {
        success: true,
        policy: saved
      });
      return true;
    }
  }

  // 2. GET / POST /api/skills — จัดการรายการทักษะเฉพาะทางมาตรฐานในฐานข้อมูล (m_nursing_skills)
  if (pathname === '/api/skills') {
    if (req.method === 'GET') {
      if (!requireAuth()) return true;
      sendJson(res, 200, {
        success: true,
        data: storage.getSkills(query.staffType || null),
        byType: storage.getSkillsByType()
      });
      return true;
    }
    if (req.method === 'POST') {
      if (!requireAuth(MANAGER_ROLES)) return true;
      const body = await readJsonBody(req);
      const skillName = String(body.skill_name || '').trim();
      if (!skillName) {
        sendJson(res, 400, { success: false, message: 'กรุณาระบุชื่อทักษะเฉพาะทาง' });
        return true;
      }
      const saved = storage.addSkill({
        staff_type: body.staff_type || 'RN',
        skill_name: skillName
      });
      sendJson(res, 200, { success: true, data: saved, byType: storage.getSkillsByType() });
      return true;
    }
  }

  // 3. GET / POST / PUT / DELETE /api/units (Master หอผู้ป่วย / แผนก)
  if (pathname === '/api/units') {
    if (req.method === 'GET') {
      if (!requireAuth()) return true;
      const includeInactive = query.includeInactive === 'true';
      sendJson(res, 200, { success: true, data: storage.getUnits({ includeInactive }) });
      return true;
    }
    if (req.method === 'POST') {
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
      sendJson(res, 200, {
        success: true,
        data: saved,
        units: storage.getUnits(),
        allUnits: storage.getUnits({ includeInactive: true })
      });
      return true;
    }
  }

  const unitStatusMatch = pathname.match(/^\/api\/units\/([^/]+)\/status$/);
  if (unitStatusMatch && (req.method === 'POST' || req.method === 'PATCH')) {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const unitId = decodeURIComponent(unitStatusMatch[1]);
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
    sendJson(res, 200, {
      success: true,
      data: updated,
      units: storage.getUnits(),
      allUnits: storage.getUnits({ includeInactive: true })
    });
    return true;
  }

  const unitStaffMatch = pathname.match(/^\/api\/units\/([^/]+)\/staff$/);
  if (unitStaffMatch) {
    const unitId = decodeURIComponent(unitStaffMatch[1]);
    const unit = storage.getUnitById(unitId);
    if (!unit) {
      sendJson(res, 404, { success: false, message: 'ไม่พบแผนกที่ระบุ' });
      return true;
    }
    if (req.method === 'GET') {
      if (!requireAuth(MANAGER_ROLES, unitId)) return true;
      const assignedIds = storage.getUnitAssignedStaffIds(unitId);
      const poolStaff = storage.getStaff({ activeOnly: true }).map(sanitizeStaff);
      sendJson(res, 200, {
        success: true,
        unit,
        assignedStaffIds: assignedIds,
        poolStaff
      });
      return true;
    }
    if (req.method === 'PUT') {
      if (!requireAuth(MANAGER_ROLES, unitId)) return true;
      const body = await readJsonBody(req);
      const staffIds = Array.isArray(body.staff_ids) ? [...new Set(body.staff_ids.map(x => String(x || '').trim()).filter(Boolean))] : [];

      // กฎเหล็ก 1 พยาบาล อยู่ได้ทีละ 1 แผนก: ห้ามเลือกคนที่ประจำอยู่แผนกอื่นอยู่แล้ว (ต้องนำออกจากแผนกเดิมก่อน)
      const unitsMap = {};
      for (const u of storage.getUnits()) unitsMap[u.unit_id] = u.unit_name;
      const assignedMap = storage.getStaffAssignedUnitsMap();
      for (const sid of staffIds) {
        const st = storage.getStaffById(sid);
        if (!st) continue;
        const otherUnits = [...new Set([
          ...(assignedMap[sid] || []),
          ...(st.primary_unit_id ? [st.primary_unit_id] : [])
        ])].filter(u => u && u !== unitId);
        if (otherUnits.length > 0) {
          const otherNames = otherUnits.map(u => unitsMap[u] || u).join(', ');
          sendJson(res, 409, {
            success: false,
            code: 'STAFF_ALREADY_ASSIGNED_OTHER_UNIT',
            staff_id: sid,
            other_units: otherUnits,
            message: `ไม่สามารถเลือก ${st.full_name} เข้าแผนกนี้ได้ เนื่องจากประจำอยู่ที่แผนก ${otherNames} อยู่แล้ว (กรุณานำออกจากแผนกเดิมก่อน)`
          });
          return true;
        }
      }

      const savedIds = storage.setUnitStaffAssignments(unitId, staffIds);
      logAudit({
        action: 'ASSIGN_UNIT_STAFF',
        unit_id: unitId,
        detail: `เลือกพยาบาลเข้าแผนก ${unit.unit_name} จำนวน ${savedIds.length} คน`
      });
      const monthStr = body.month || getCurrentThaiMonth();
      const payload = buildFullRosterResponse(unitId, monthStr);
      sendJson(res, 200, { success: true, assignedStaffIds: savedIds, ...payload });
      return true;
    }
  }

  const unitMatch = pathname.match(/^\/api\/units\/([^/]+)$/);
  if (unitMatch && req.method === 'PUT') {
    const unitId = decodeURIComponent(unitMatch[1]);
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
      success: true,
      data: saved,
      syncedQuotaStaffCount: syncedCount,
      units: storage.getUnits(),
      allUnits: storage.getUnits({ includeInactive: true })
    });
    return true;
  }

  if (unitMatch && req.method === 'DELETE') {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const unitId = decodeURIComponent(unitMatch[1]);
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
          success: false,
          code: 'UNIT_IN_USE',
          message: `ไม่สามารถลบแผนก "${targetUnit?.unit_name || unitId}" ได้ เนื่องจาก${reasons.join(', ')} (แนะนำให้เปลี่ยนสถานะเป็น Inactive แทน)`
        });
        return true;
      }
    }
    logAudit({
      action: 'DELETE_UNIT_MASTER',
      unit_id: unitId,
      detail: `ลบหอผู้ป่วย/แผนก ${targetUnit?.unit_name || unitId} (${unitId}) ออกจาก Master`
    });
    sendJson(res, 200, {
      success: true,
      units: storage.getUnits(),
      allUnits: storage.getUnits({ includeInactive: true })
    });
    return true;
  }

  // 4. Master รหัสเวร & ประเภทการลา (SSOT: nurse_shift_definitions)
  if (pathname === '/api/shifts') {
    if (req.method === 'GET') {
      if (!requireAuth()) return true;
      const includeInactive = query.includeInactive === 'true';
      sendJson(res, 200, {
        success: true,
        data: storage.getShifts({ includeInactive })
      });
      return true;
    }
    if (req.method === 'POST') {
      if (!requireAuth(ADMIN_ROLES)) return true;
      const body = await readJsonBody(req);
      const rawCode = String(body.shift_code || '').trim().toUpperCase();
      if (!rawCode || !/^[A-Z0-9_-]{1,12}$/.test(rawCode)) {
        sendJson(res, 400, {
          success: false,
          code: 'INVALID_SHIFT_CODE',
          message: 'รหัสเวร/การลาต้องเป็นตัวอักษรภาษาอังกฤษหรือตัวเลข 1-12 ตัวอักษร (เช่น D, N, OFF, BIZ, MAT)'
        });
        return true;
      }
      if (!String(body.shift_name_th || '').trim()) {
        sendJson(res, 400, {
          success: false,
          code: 'MISSING_SHIFT_NAME',
          message: 'กรุณาระบุชื่อภาษาไทยของรหัสเวร/ประเภทการลา'
        });
        return true;
      }
      try {
        const saved = storage.upsertShiftDefinition({ ...body, shift_code: rawCode });
        logAudit({
          action: 'UPSERT_SHIFT_MASTER',
          detail: `บันทึกรหัส Master เวร/การลา [${saved.shift_code}] ${saved.shift_name_th} (${saved.shift_category} | ${saved.is_active ? 'Active' : 'Inactive'})`
        });
        sendJson(res, 200, {
          success: true,
          data: saved,
          shifts: storage.getShifts(),
          allShifts: storage.getShifts({ includeInactive: true })
        });
      } catch (err) {
        sendJson(res, 400, { success: false, message: err.message });
      }
      return true;
    }
  }

  const shiftStatusMatch = pathname.match(/^\/api\/shifts\/([^/]+)\/status$/);
  if (shiftStatusMatch && (req.method === 'POST' || req.method === 'PATCH')) {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const shiftCode = decodeURIComponent(shiftStatusMatch[1]).toUpperCase();
    const body = await readJsonBody(req);
    try {
      const updated = storage.setShiftActive(shiftCode, Boolean(body.is_active));
      if (!updated) {
        sendJson(res, 404, { success: false, message: 'ไม่พบรหัสเวร/การลาที่ต้องการเปลี่ยนสถานะ' });
        return true;
      }
      logAudit({
        action: 'SET_SHIFT_STATUS',
        detail: `${updated.is_active ? 'เปิดใช้งาน (Active)' : 'ปิดใช้งาน (Inactive)'} รหัสเวร/การลา [${updated.shift_code}] ${updated.shift_name_th}`
      });
      sendJson(res, 200, {
        success: true,
        data: updated,
        shifts: storage.getShifts(),
        allShifts: storage.getShifts({ includeInactive: true })
      });
    } catch (err) {
      sendJson(res, 400, { success: false, code: 'LOCKED_SHIFT_CODE', message: err.message });
    }
    return true;
  }

  const shiftMatch = pathname.match(/^\/api\/shifts\/([^/]+)$/);
  if (shiftMatch && req.method === 'PUT') {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const shiftCode = decodeURIComponent(shiftMatch[1]).toUpperCase();
    const body = await readJsonBody(req);
    try {
      const updated = storage.updateShiftRates(shiftCode, body);
      if (!updated) {
        sendJson(res, 404, { success: false, message: 'ไม่พบรหัสกะที่ต้องการแก้ไข' });
        return true;
      }
      logAudit({
        action: 'UPDATE_SHIFT_MASTER',
        detail: `อัปเดตรหัสเวร/การลา [${shiftCode}] ${updated.shift_name_th} (RN=${updated.rn_allowance_rate}/${updated.rn_ot_rate}/อาหาร ${updated.rn_meal_rate} | PN=${updated.pn_allowance_rate}/${updated.pn_ot_rate}/อาหาร ${updated.pn_meal_rate})`
      });
      sendJson(res, 200, {
        success: true,
        data: updated,
        shifts: storage.getShifts(),
        allShifts: storage.getShifts({ includeInactive: true })
      });
    } catch (err) {
      sendJson(res, 400, { success: false, message: err.message });
    }
    return true;
  }

  if (shiftMatch && req.method === 'DELETE') {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const shiftCode = decodeURIComponent(shiftMatch[1]).toUpperCase();
    try {
      const result = storage.deleteShiftDefinition(shiftCode);
      if (!result.deleted) {
        if (result.reason === 'NOT_FOUND') {
          sendJson(res, 404, { success: false, message: 'ไม่พบรหัสเวร/การลาที่ต้องการลบ' });
          return true;
        }
        if (result.reason === 'IN_USE') {
          sendJson(res, 409, {
            success: false,
            code: 'SHIFT_IN_USE',
            message: `ไม่สามารถลบรหัส "${shiftCode}" ได้ เนื่องจากถูกใช้งานอยู่ในตารางเวรแล้ว ${result.usedCount} รายการ (แนะนำให้เปลี่ยนสถานะเป็น Inactive แทน)`
          });
          return true;
        }
      }
      logAudit({
        action: 'DELETE_SHIFT_MASTER',
        detail: `ลบรหัส Master เวร/การลา [${shiftCode}] ออกจากระบบ`
      });
      sendJson(res, 200, {
        success: true,
        shifts: storage.getShifts(),
        allShifts: storage.getShifts({ includeInactive: true })
      });
    } catch (err) {
      sendJson(res, 400, { success: false, code: 'LOCKED_SHIFT_CODE', message: err.message });
    }
    return true;
  }

  // 5. GET / POST / DELETE / SYNC วันหยุดราชการและวันหยุดนักขัตฤกษ์ประเทศไทย (/api/holidays)
  if (pathname === '/api/holidays') {
    if (req.method === 'GET') {
      if (!requireAuth()) return true;
      const data = storage.getHolidays({
        year: query.year || null,
        month: query.month || null,
        activeOnly: query.includeInactive !== 'true'
      });
      sendJson(res, 200, { success: true, data });
      return true;
    }
    if (req.method === 'POST') {
      if (!requireAuth(MANAGER_ROLES)) return true;
      const body = await readJsonBody(req);
      if (!body.holiday_date || !body.holiday_name_th) {
        sendJson(res, 400, { success: false, message: 'กรุณาระบุวันที่ (YYYY-MM-DD) และชื่อวันหยุด' });
        return true;
      }
      const saved = storage.upsertHoliday({
        holiday_date: body.holiday_date,
        holiday_name_th: body.holiday_name_th,
        holiday_type: body.holiday_type || 'SPECIAL',
        source: 'CUSTOM',
        is_active: body.is_active !== false
      });
      logAudit({
        action: 'UPSERT_HOLIDAY',
        unit_id: body.unit_id || null,
        detail: `บันทึกวันหยุดพิเศษ/นักขัตฤกษ์: ${saved.holiday_date} — ${saved.holiday_name_th} (${saved.holiday_type})`
      });
      sendJson(res, 200, { success: true, data: saved, allHolidays: storage.getHolidays({ activeOnly: true }) });
      return true;
    }
  }

  const holidayDeleteMatch = pathname.match(/^\/api\/holidays\/(\d{4}-\d{2}-\d{2})$/);
  if (holidayDeleteMatch && req.method === 'DELETE') {
    if (!requireAuth(MANAGER_ROLES)) return true;
    const dateIso = holidayDeleteMatch[1];
    const body = await readJsonBody(req);
    const inputPwd = String(body.confirm_password ?? '').trim();
    if (!verifyActionConfirmPassword(inputPwd, query.unitId || null)) {
      sendJson(res, 401, {
        success: false,
        code: 'INVALID_CLEAR_PASSWORD',
        message: 'รหัสผ่านยืนยันการลบวันหยุดไม่ถูกต้อง (กรุณาใช้รหัสผ่าน/PIN บัญชีของคุณ, รหัสผ่านกลาง หรือ PIN หัวหน้าแผนก)'
      });
      return true;
    }
    const delRes = storage.deleteHoliday(dateIso);
    logAudit({
      action: 'DELETE_HOLIDAY',
      unit_id: query.unitId || null,
      detail: `ลบวันหยุดออกจากปฏิทินระบบ: ${dateIso}`
    });
    sendJson(res, 200, { success: true, ...delRes, allHolidays: storage.getHolidays({ activeOnly: true }) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/holidays/sync') {
    if (!requireAuth(MANAGER_ROLES)) return true;
    const body = await readJsonBody(req);
    const GOOGLE_TH_HOLIDAY_ICS = 'https://calendar.google.com/calendar/ical/th.th%23holiday%40group.v.calendar.google.com/public/basic.ics';
    let syncMode = 'online_google_ics';
    let syncedItems = [];

    if (!body.offlineOnly) {
      try {
        const resp = await fetch(GOOGLE_TH_HOLIDAY_ICS, {
          signal: AbortSignal.timeout ? AbortSignal.timeout(7000) : undefined
        });
        if (resp.ok) {
          const icsText = await resp.text();
          syncedItems = parseThaiHolidaysIcs(icsText);
        }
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
        if (!onlineDates.has(seedH.holiday_date)) {
          syncedItems.push(seedH);
        }
      }
    }

    const statsSync = storage.bulkSyncHolidays(syncedItems, { preserveCustom: true });
    logAudit({
      action: 'SYNC_THAI_HOLIDAYS',
      unit_id: body.unit_id || null,
      detail: `ซิงก์ปฏิทินวันหยุดประเทศไทยสำเร็จ (${syncMode === 'online_google_ics' ? 'Google Thai Holidays Online' : 'ฐานข้อมูลวันหยุดไทยในเครื่อง'} — อัปเดต ${statsSync.upsertedCount} วัน)`
    });

    sendJson(res, 200, {
      success: true,
      syncMode,
      ...statsSync,
      allHolidays: storage.getHolidays({ activeOnly: true })
    });
    return true;
  }

  // 6. GET /api/audits
  if (req.method === 'GET' && pathname === '/api/audits') {
    if (!requireAuth(MANAGER_ROLES, query.unitId || null)) return true;
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    const rawAudits = storage.getAuditLogs(query.unitId || null, Number(query.limit || 40));
    const scopedAudits = allowedUnits
      ? rawAudits.filter(a => a.unit_id && allowedUnits.has(a.unit_id))
      : rawAudits;
    sendJson(res, 200, {
      success: true,
      data: scopedAudits
    });
    return true;
  }

  return false;
}

module.exports = {
  handleMasterRoutes
};
