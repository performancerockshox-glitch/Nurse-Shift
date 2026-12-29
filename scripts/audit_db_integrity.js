/**
 * Read-Only Database Integrity & Normalization Audit Script (23-Table Enterprise Audit)
 * ตรวจสอบความสมบูรณ์ของข้อมูลครบทั้ง 23 ตาราง:
 *  - ตารางครบ 23/23 (รวม Phase 3 1NF Junction: m_staff_skills, sys_user_unit_scopes)
 *  - Orphan Records ข้ามทุกความสัมพันธ์ Foreign Key (17 จุด)
 *  - Auth ↔ Staff Drift (3NF Consistency)
 *  - 1NF Dual-Write Parity (skills_json ↔ m_staff_skills, abac_unit_scope_json ↔ sys_user_unit_scopes)
 *  - Phase 4 Reserved Tables Lifecycle Status & Indexes
 * ใช้งาน: node scripts/audit_db_integrity.js [path/to/nurse_roster.sqlite]
 * หมายเหตุ: เปิดฐานข้อมูลแบบ READ-ONLY 100% ไม่แก้ไขข้อมูลใดๆ
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const EXPECTED_TABLES = [
  'm_nursing_units',
  'nurse_shift_definitions',
  'm_nursing_staff',
  'm_meal_allowance_groups',
  'm_system_settings',
  'm_nursing_skills',
  'm_thai_holidays',
  'm_unit_staff_assignments',
  'nurse_monthly_off_quotas',
  'nurse_daily_shift_quotas',
  'nurse_roster_schedules',
  'nurse_shift_swap_requests',
  'nurse_roster_audit_logs',
  'sys_users_auth',
  'sys_sessions',
  'nurse_attendance_logs',
  'nurse_biometric_punches',
  'nurse_attendance_verifications',
  'nurse_shift_handover_sbar',
  'nurse_payroll_monthly_snapshots',
  'notification_outbox',
  'm_staff_skills',
  'sys_user_unit_scopes'
];

const RESERVED_TABLE_LIFECYCLE = Object.freeze({
  nurse_attendance_logs: '@deprecated / Materialized Cache Reserved (คำนวณสดจาก biometric_punches + verifications)',
  nurse_payroll_monthly_snapshots: 'Active-Ready Reserved (พร้อมสำหรับฟีเจอร์ปิดงวดบัญชีเงินเดือน)',
  notification_outbox: 'Active-Ready Reserved (พร้อมสำหรับ Outbox Worker ส่งแจ้งเตือน LINE OA)'
});

const ORPHAN_CHECKS = [
  {
    name: 'm_unit_staff_assignments.unit_id -> m_nursing_units',
    sql: 'SELECT COUNT(*) AS c FROM m_unit_staff_assignments a LEFT JOIN m_nursing_units u ON u.unit_id = a.unit_id WHERE u.unit_id IS NULL'
  },
  {
    name: 'm_unit_staff_assignments.staff_id -> m_nursing_staff',
    sql: 'SELECT COUNT(*) AS c FROM m_unit_staff_assignments a LEFT JOIN m_nursing_staff s ON s.staff_id = a.staff_id WHERE s.staff_id IS NULL'
  },
  {
    name: 'm_staff_skills.staff_id -> m_nursing_staff',
    sql: 'SELECT COUNT(*) AS c FROM m_staff_skills k LEFT JOIN m_nursing_staff s ON s.staff_id = k.staff_id WHERE s.staff_id IS NULL'
  },
  {
    name: 'm_staff_skills.(staff_type, skill_name) -> m_nursing_skills',
    sql: 'SELECT COUNT(*) AS c FROM m_staff_skills k LEFT JOIN m_nursing_skills m ON m.staff_type = k.staff_type AND m.skill_name = k.skill_name WHERE m.skill_id IS NULL'
  },
  {
    name: 'sys_user_unit_scopes.auth_id -> sys_users_auth',
    sql: 'SELECT COUNT(*) AS c FROM sys_user_unit_scopes sc LEFT JOIN sys_users_auth a ON a.auth_id = sc.auth_id WHERE a.auth_id IS NULL'
  },
  {
    name: 'sys_user_unit_scopes.unit_id -> m_nursing_units',
    sql: 'SELECT COUNT(*) AS c FROM sys_user_unit_scopes sc LEFT JOIN m_nursing_units u ON u.unit_id = sc.unit_id WHERE u.unit_id IS NULL'
  },
  {
    name: 'm_nursing_staff.meal_group_id -> m_meal_allowance_groups',
    sql: "SELECT COUNT(*) AS c FROM m_nursing_staff s LEFT JOIN m_meal_allowance_groups g ON g.group_id = s.meal_group_id WHERE s.meal_group_id IS NOT NULL AND TRIM(s.meal_group_id) != '' AND g.group_id IS NULL"
  },
  {
    name: 'nurse_roster_schedules.unit_id -> m_nursing_units',
    sql: 'SELECT COUNT(*) AS c FROM nurse_roster_schedules r LEFT JOIN m_nursing_units u ON u.unit_id = r.unit_id WHERE u.unit_id IS NULL'
  },
  {
    name: 'nurse_roster_schedules.staff_id -> m_nursing_staff',
    sql: 'SELECT COUNT(*) AS c FROM nurse_roster_schedules r LEFT JOIN m_nursing_staff s ON s.staff_id = r.staff_id WHERE s.staff_id IS NULL'
  },
  {
    name: 'nurse_roster_schedules.shift_code -> nurse_shift_definitions',
    sql: 'SELECT COUNT(*) AS c FROM nurse_roster_schedules r LEFT JOIN nurse_shift_definitions d ON d.shift_code = r.shift_code WHERE d.shift_code IS NULL'
  },
  {
    name: 'nurse_monthly_off_quotas.staff_id -> m_nursing_staff',
    sql: 'SELECT COUNT(*) AS c FROM nurse_monthly_off_quotas q LEFT JOIN m_nursing_staff s ON s.staff_id = q.staff_id WHERE s.staff_id IS NULL'
  },
  {
    name: 'nurse_daily_shift_quotas.unit_id -> m_nursing_units',
    sql: 'SELECT COUNT(*) AS c FROM nurse_daily_shift_quotas q LEFT JOIN m_nursing_units u ON u.unit_id = q.unit_id WHERE u.unit_id IS NULL'
  },
  {
    name: 'nurse_shift_swap_requests.unit_id -> m_nursing_units',
    sql: 'SELECT COUNT(*) AS c FROM nurse_shift_swap_requests w LEFT JOIN m_nursing_units u ON u.unit_id = w.unit_id WHERE u.unit_id IS NULL'
  },
  {
    name: 'nurse_shift_swap_requests.requester_staff_id -> m_nursing_staff',
    sql: 'SELECT COUNT(*) AS c FROM nurse_shift_swap_requests w LEFT JOIN m_nursing_staff s ON s.staff_id = w.requester_staff_id WHERE s.staff_id IS NULL'
  },
  {
    name: 'sys_users_auth.staff_id -> m_nursing_staff',
    sql: "SELECT COUNT(*) AS c FROM sys_users_auth a LEFT JOIN m_nursing_staff s ON s.staff_id = a.staff_id WHERE a.staff_id IS NOT NULL AND TRIM(a.staff_id) != '' AND s.staff_id IS NULL"
  },
  {
    name: 'sys_sessions.auth_id -> sys_users_auth',
    sql: "SELECT COUNT(*) AS c FROM sys_sessions ss LEFT JOIN sys_users_auth a ON a.auth_id = ss.auth_id WHERE ss.auth_id IS NOT NULL AND TRIM(ss.auth_id) != '' AND a.auth_id IS NULL"
  },
  {
    name: 'nurse_attendance_verifications.staff_id -> m_nursing_staff',
    sql: 'SELECT COUNT(*) AS c FROM nurse_attendance_verifications v LEFT JOIN m_nursing_staff s ON s.staff_id = v.staff_id WHERE s.staff_id IS NULL'
  },
  {
    name: 'nurse_shift_handover_sbar.unit_id -> m_nursing_units',
    sql: 'SELECT COUNT(*) AS c FROM nurse_shift_handover_sbar h LEFT JOIN m_nursing_units u ON u.unit_id = h.unit_id WHERE u.unit_id IS NULL'
  }
];

const DRIFT_CHECKS = [
  {
    name: 'sap_id drift (m_nursing_staff vs sys_users_auth)',
    sql: "SELECT COUNT(*) AS c FROM sys_users_auth a JOIN m_nursing_staff s ON s.staff_id = a.staff_id WHERE COALESCE(s.sap_id, '') != '' AND COALESCE(a.sap_id, '') != s.sap_id"
  },
  {
    name: 'role drift (system_role vs rbac_role)',
    sql: "SELECT COUNT(*) AS c FROM sys_users_auth a JOIN m_nursing_staff s ON s.staff_id = a.staff_id WHERE COALESCE(a.rbac_role, '') != '' AND UPPER(COALESCE(s.system_role, '')) != UPPER(a.rbac_role)"
  },
  {
    name: 'pin_hash drift (m_nursing_staff vs sys_users_auth)',
    sql: "SELECT COUNT(*) AS c FROM sys_users_auth a JOIN m_nursing_staff s ON s.staff_id = a.staff_id WHERE COALESCE(a.pin_hash, '') != '' AND COALESCE(s.pin_hash, '') != a.pin_hash"
  },
  {
    name: 'active status drift (status vs is_active)',
    sql: "SELECT COUNT(*) AS c FROM sys_users_auth a JOIN m_nursing_staff s ON s.staff_id = a.staff_id WHERE a.is_active != CASE WHEN s.status = 'ACTIVE' THEN 1 ELSE 0 END"
  }
];

function compute1nfParityDrift(db) {
  let skillsMismatch = 0;
  const staffRows = db.prepare('SELECT staff_id, skills_json FROM m_nursing_staff').all();
  const junctionSkillRows = db.prepare('SELECT staff_id, skill_name FROM m_staff_skills').all();
  const jSkillsByStaff = new Map();
  for (const r of junctionSkillRows) {
    if (!jSkillsByStaff.has(r.staff_id)) jSkillsByStaff.set(r.staff_id, new Set());
    jSkillsByStaff.get(r.staff_id).add(String(r.skill_name || '').trim());
  }
  for (const s of staffRows) {
    let arr = [];
    try { arr = JSON.parse(s.skills_json || '[]'); } catch { arr = []; }
    const expected = new Set((Array.isArray(arr) ? arr : []).map(x => String(x || '').trim()).filter(Boolean));
    const actual = jSkillsByStaff.get(s.staff_id) || new Set();
    if (expected.size !== actual.size || [...expected].some(x => !actual.has(x))) {
      skillsMismatch++;
    }
  }

  let scopeMismatch = 0;
  const validUnits = new Set(db.prepare('SELECT unit_id FROM m_nursing_units').all().map(u => String(u.unit_id)));
  const authRows = db.prepare('SELECT auth_id, abac_unit_scope_json FROM sys_users_auth').all();
  const junctionScopeRows = db.prepare('SELECT auth_id, unit_id FROM sys_user_unit_scopes').all();
  const jScopesByAuth = new Map();
  for (const r of junctionScopeRows) {
    if (!jScopesByAuth.has(r.auth_id)) jScopesByAuth.set(r.auth_id, new Set());
    jScopesByAuth.get(r.auth_id).add(String(r.unit_id));
  }
  for (const a of authRows) {
    let arr = [];
    try { arr = JSON.parse(a.abac_unit_scope_json || '[]'); } catch { arr = []; }
    const expected = new Set((Array.isArray(arr) ? arr : []).map(x => String(x || '').trim()).filter(u => validUnits.has(u)));
    const actual = jScopesByAuth.get(a.auth_id) || new Set();
    if (expected.size !== actual.size || [...expected].some(x => !actual.has(x))) {
      scopeMismatch++;
    }
  }
  return { skillsMismatch, scopeMismatch };
}

function runAudit() {
  const defaultDb = path.resolve(__dirname, '../data/nurse_roster.sqlite');
  const dbPath = path.resolve(process.argv[2] || defaultDb);
  if (!fs.existsSync(dbPath)) {
    console.error(`❌ ไม่พบไฟล์ฐานข้อมูล: ${dbPath}`);
    process.exit(1);
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    console.log('====================================================================');
    console.log('🔍 Smart Nurse Roster — Read-Only Database Integrity Audit (23 Tables)');
    console.log(`📂 DB Path: ${dbPath}`);
    console.log('====================================================================');

    const existingTables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name)
    );
    const missingTables = EXPECTED_TABLES.filter(t => !existingTables.has(t));
    console.log(`\n1) ตารางครบถ้วน: ${EXPECTED_TABLES.length - missingTables.length}/${EXPECTED_TABLES.length}`);
    if (missingTables.length > 0) {
      console.log(`   ⚠️ ตารางที่ขาด: ${missingTables.join(', ')}`);
    }

    console.log('\n2) จำนวนข้อมูลรายตาราง (Row Counts):');
    for (const tbl of EXPECTED_TABLES) {
      if (!existingTables.has(tbl)) continue;
      const cnt = db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get().c;
      const note = RESERVED_TABLE_LIFECYCLE[tbl] ? `  [${RESERVED_TABLE_LIFECYCLE[tbl]}]` : '';
      console.log(`   - ${tbl.padEnd(34)} ${String(cnt).padStart(6)} rows${note}`);
    }

    let orphanTotal = 0;
    console.log('\n3) ตรวจ Orphan Records (Referential Integrity — 18 Checks):');
    for (const chk of ORPHAN_CHECKS) {
      const cnt = Number(db.prepare(chk.sql).get().c || 0);
      orphanTotal += cnt;
      console.log(`   ${cnt === 0 ? '✅' : '⚠️'} ${chk.name}: ${cnt}`);
    }

    let driftTotal = 0;
    console.log('\n4) ตรวจ Auth ↔ Staff Drift (3NF Consistency):');
    for (const chk of DRIFT_CHECKS) {
      const cnt = Number(db.prepare(chk.sql).get().c || 0);
      driftTotal += cnt;
      console.log(`   ${cnt === 0 ? '✅' : '⚠️'} ${chk.name}: ${cnt}`);
    }

    console.log('\n5) ตรวจ 1NF Dual-Write Parity (Phase 3 Junction Tables):');
    const parity = missingTables.length === 0 ? compute1nfParityDrift(db) : { skillsMismatch: -1, scopeMismatch: -1 };
    console.log(`   ${parity.skillsMismatch === 0 ? '✅' : '⚠️'} skills_json ↔ m_staff_skills mismatch: ${parity.skillsMismatch}`);
    console.log(`   ${parity.scopeMismatch === 0 ? '✅' : '⚠️'} abac_unit_scope_json ↔ sys_user_unit_scopes mismatch: ${parity.scopeMismatch}`);
    const parityTotal = Math.max(0, parity.skillsMismatch) + Math.max(0, parity.scopeMismatch);

    const indexes = db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY tbl_name, name").all();
    console.log(`\n6) Custom Indexes ที่มีอยู่ทั้งหมด: ${indexes.length} indexes`);
    for (const idx of indexes) {
      console.log(`   - ${idx.tbl_name}.${idx.name}`);
    }

    console.log('\n====================================================================');
    console.log(`📊 สรุปผล: missingTables=${missingTables.length} | orphanRecords=${orphanTotal} | authStaffDrift=${driftTotal} | parity1nfDrift=${parityTotal}`);
    console.log('====================================================================');
    if (missingTables.length > 0 || orphanTotal > 0 || driftTotal > 0 || parityTotal > 0) {
      process.exitCode = 2;
    }
  } finally {
    db.close();
  }
}

runAudit();
