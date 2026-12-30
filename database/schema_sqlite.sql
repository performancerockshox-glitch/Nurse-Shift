-- ============================================================================
-- Smart Nurse Roster System — Enterprise Production Schema (SQLite 3 / node:sqlite)
-- Single Source of Truth (SSOT) สำหรับโหมดฐานข้อมูลพกพา (ครบทั้ง 23 ตาราง ตรงกับ PostgreSQL)
-- โหลดใช้งานโดยตรงผ่าน src/db/storageEngine.js (_initSqliteTables)
-- ============================================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. ค่าตั้งค่าระบบกลาง (SSOT System Settings)
CREATE TABLE IF NOT EXISTS m_system_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  description_th TEXT DEFAULT '',
  updated_at TEXT NOT NULL
);

-- 2. ข้อมูลหอผู้ป่วย / แผนก และเกณฑ์โควตาพื้นฐานแยก RN / PN
CREATE TABLE IF NOT EXISTS m_nursing_units (
  unit_id TEXT PRIMARY KEY,
  unit_code TEXT NOT NULL,
  unit_name TEXT NOT NULL,
  unit_type TEXT NOT NULL,
  bed_or_room_count INTEGER NOT NULL DEFAULT 20,
  zones_json TEXT NOT NULL DEFAULT '[]',
  min_rn_day INTEGER NOT NULL DEFAULT 7,
  max_rn_day INTEGER,
  min_pn_day INTEGER NOT NULL DEFAULT 4,
  max_pn_day INTEGER,
  min_rn_night INTEGER NOT NULL DEFAULT 6,
  max_rn_night INTEGER,
  min_pn_night INTEGER NOT NULL DEFAULT 4,
  max_pn_night INTEGER,
  quota_total_day INTEGER,
  quota_total_night INTEGER,
  max_consecutive_shifts INTEGER NOT NULL DEFAULT 6,
  max_consecutive_off_days INTEGER NOT NULL DEFAULT 9,
  default_off_quota INTEGER NOT NULL DEFAULT 15,
  is_active INTEGER NOT NULL DEFAULT 1
);

-- 3. นิยามรหัสกะและวันลา + อัตราค่าตอบแทนเวรปกติ ค่า OT และค่าอาหาร (RN / PN)
CREATE TABLE IF NOT EXISTS nurse_shift_definitions (
  shift_code TEXT PRIMARY KEY,
  shift_name_th TEXT NOT NULL,
  short_label TEXT NOT NULL,
  sub_label TEXT DEFAULT '',
  shift_category TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  is_overnight INTEGER NOT NULL DEFAULT 0,
  hours_count REAL NOT NULL DEFAULT 12.0,
  rn_allowance_rate REAL NOT NULL DEFAULT 0,
  pn_allowance_rate REAL NOT NULL DEFAULT 0,
  rn_ot_rate REAL NOT NULL DEFAULT 0,
  pn_ot_rate REAL NOT NULL DEFAULT 0,
  rn_meal_rate REAL NOT NULL DEFAULT 0,
  pn_meal_rate REAL NOT NULL DEFAULT 0,
  badge_color TEXT NOT NULL DEFAULT '#0284c7',
  sort_order INTEGER NOT NULL DEFAULT 10,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_system_locked INTEGER NOT NULL DEFAULT 0
);

-- 4. กลุ่มอัตราค่าอาหารกลางวัน/กลางคืน (Meal Allowance Groups Master)
CREATE TABLE IF NOT EXISTS m_meal_allowance_groups (
  group_id TEXT PRIMARY KEY,
  group_name TEXT NOT NULL,
  day_rate REAL NOT NULL DEFAULT 0,
  night_rate REAL NOT NULL DEFAULT 0,
  description TEXT DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 10,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

-- 5. รายการทักษะเฉพาะทางมาตรฐานแยกสายวิชาชีพ (RN / PN)
CREATE TABLE IF NOT EXISTS m_nursing_skills (
  skill_id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_type TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE(staff_type, skill_name)
);

-- 6. ทะเบียนบุคลากรพยาบาล (RN & PN) พร้อมสิทธิ์และรหัส PIN แบบเข้ารหัส (scrypt)
CREATE TABLE IF NOT EXISTS m_nursing_staff (
  staff_id TEXT PRIMARY KEY,
  employee_code TEXT NOT NULL,
  sap_id TEXT DEFAULT '',
  prefix TEXT NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  nickname TEXT DEFAULT '',
  staff_type TEXT NOT NULL,
  clinical_ladder TEXT NOT NULL DEFAULT 'NEW_RN',
  license_no TEXT DEFAULT '',
  license_expiry_date TEXT,
  primary_unit_id TEXT NOT NULL,
  phone TEXT DEFAULT '',
  skills_json TEXT NOT NULL DEFAULT '[]',
  is_in_charge INTEGER NOT NULL DEFAULT 0,
  is_float_pool INTEGER NOT NULL DEFAULT 0,
  count_in_shift_quota INTEGER DEFAULT NULL,
  base_off_quota INTEGER,
  meal_group_id TEXT DEFAULT NULL,
  pin_hash TEXT DEFAULT '',
  system_role TEXT NOT NULL DEFAULT 'RN',
  status TEXT NOT NULL DEFAULT 'ACTIVE'
);

-- 7. ตารางเชื่อมพยาบาลจากทะเบียนกลางเข้าประจำตารางเวรของแต่ละหอผู้ป่วย (Many-to-Many)
CREATE TABLE IF NOT EXISTS m_unit_staff_assignments (
  unit_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  PRIMARY KEY (unit_id, staff_id)
);

-- 8. ปฏิทินวันหยุดราชการ วันหยุดชดเชย และวันหยุดพิเศษของโรงพยาบาล
CREATE TABLE IF NOT EXISTS m_thai_holidays (
  holiday_date TEXT PRIMARY KEY,
  holiday_name_th TEXT NOT NULL,
  holiday_type TEXT NOT NULL DEFAULT 'PUBLIC',
  source TEXT NOT NULL DEFAULT 'SEED',
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

-- 9. โควตาวันหยุดรายเดือนเฉพาะบุคคล
CREATE TABLE IF NOT EXISTS nurse_monthly_off_quotas (
  staff_id TEXT NOT NULL,
  month_str TEXT NOT NULL,
  off_quota INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (staff_id, month_str)
);

-- 10. การปรับโควตากะและเพดานคนหยุดสูงสุดเฉพาะรายวัน (Daily Override)
CREATE TABLE IF NOT EXISTS nurse_daily_shift_quotas (
  unit_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  min_rn_day INTEGER,
  max_rn_day INTEGER,
  min_pn_day INTEGER,
  max_pn_day INTEGER,
  min_rn_night INTEGER,
  max_rn_night INTEGER,
  min_pn_night INTEGER,
  max_pn_night INTEGER,
  quota_total_day INTEGER,
  quota_total_night INTEGER,
  max_rn_off_override INTEGER,
  max_pn_off_override INTEGER,
  max_off_override INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (unit_id, work_date)
);

-- 11. ตารางเวรปฏิบัติงานจริงรายวัน (Core Roster Matrix)
CREATE TABLE IF NOT EXISTS nurse_roster_schedules (
  roster_id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  shift_code TEXT NOT NULL,
  shift_start_at TEXT,
  shift_end_at TEXT,
  duty_role TEXT NOT NULL DEFAULT 'BEDSIDE',
  assigned_zone TEXT DEFAULT '',
  is_overtime INTEGER NOT NULL DEFAULT 0,
  ot_in_quota INTEGER NOT NULL DEFAULT 0,
  roster_status TEXT NOT NULL DEFAULT 'DRAFT',
  note TEXT DEFAULT '',
  badge_color TEXT DEFAULT '',
  custom_start_time TEXT DEFAULT '',
  custom_end_time TEXT DEFAULT '',
  is_adhoc INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE(staff_id, work_date)
);

-- 12. คำขอจองเวรล่วงหน้า / ขอหยุด / ขอแลกเวร / ขอขึ้นเวรข้ามวอร์ด
CREATE TABLE IF NOT EXISTS nurse_shift_swap_requests (
  swap_id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL,
  request_type TEXT NOT NULL,
  requester_staff_id TEXT NOT NULL,
  requester_date TEXT NOT NULL,
  requester_end_date TEXT,
  requester_shift_code TEXT NOT NULL,
  target_staff_id TEXT,
  target_date TEXT,
  target_shift_code TEXT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  reviewed_by TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL,
  reviewed_at TEXT
);

-- 13. บันทึกประวัติตรวจสอบย้อนหลัง (Append-Only Audit Trail)
CREATE TABLE IF NOT EXISTS nurse_roster_audit_logs (
  log_id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  unit_id TEXT,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 14. บัญชีผู้ใช้งานและสิทธิ์ RBAC/ABAC พร้อมรูปโปรไฟล์ (avatar_data_url)
CREATE TABLE IF NOT EXISTS sys_users_auth (
  auth_id TEXT PRIMARY KEY,
  staff_id TEXT UNIQUE,
  sap_id TEXT DEFAULT '',
  username TEXT NOT NULL UNIQUE,
  display_name TEXT DEFAULT '',
  password_hash TEXT DEFAULT '',
  pin_hash TEXT DEFAULT '',
  rbac_role TEXT NOT NULL DEFAULT 'RN',
  abac_unit_scope_json TEXT NOT NULL DEFAULT '[]',
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  avatar_data_url TEXT DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 15. เซสชันการเข้าสู่ระบบ (เก็บเฉพาะ SHA-256 Hash ของ Token พร้อมรองรับการ Revoke)
CREATE TABLE IF NOT EXISTS sys_sessions (
  session_id TEXT PRIMARY KEY,
  auth_id TEXT,
  staff_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  device_info TEXT DEFAULT '',
  ip_address TEXT DEFAULT '',
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

-- 16. บันทึกเวลาสแกนเข้า-ออกเวรจริง (Time Attendance Logs)
CREATE TABLE IF NOT EXISTS nurse_attendance_logs (
  attendance_id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  roster_id INTEGER,
  work_date TEXT NOT NULL,
  shift_code TEXT NOT NULL,
  check_in_at TEXT,
  check_out_at TEXT,
  check_in_method TEXT NOT NULL DEFAULT 'MANUAL',
  late_minutes INTEGER NOT NULL DEFAULT 0,
  early_leave_minutes INTEGER NOT NULL DEFAULT 0,
  actual_hours REAL NOT NULL DEFAULT 0,
  attendance_status TEXT NOT NULL DEFAULT 'ON_TIME',
  verified_by TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(staff_id, work_date, shift_code)
);

-- 17. ข้อมูลสแกนนิ้วดิบจากเครื่องสแกนลายนิ้วมือ (Biometric Raw Punches — เชื่อมด้วย SAP ID)
CREATE TABLE IF NOT EXISTS nurse_biometric_punches (
  punch_id INTEGER PRIMARY KEY AUTOINCREMENT,
  sap_id TEXT NOT NULL,
  punch_at TEXT NOT NULL,
  punch_date TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'IN',
  raw_name TEXT DEFAULT '',
  raw_dep TEXT DEFAULT '',
  source_file TEXT DEFAULT '',
  imported_at TEXT NOT NULL,
  UNIQUE(sap_id, punch_at, direction)
);

-- 18. การรับรองเวลา/อนุมัติหรือสั่งหักค่าตอบแทนรายกะโดยหัวหน้าหอผู้ป่วย
CREATE TABLE IF NOT EXISTS nurse_attendance_verifications (
  verify_id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  shift_code TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'APPROVE_FULL',
  manual_check_in TEXT DEFAULT '',
  manual_check_out TEXT DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  verified_by TEXT NOT NULL DEFAULT '',
  verified_role TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL,
  UNIQUE(staff_id, work_date, shift_code)
);

-- 19. บันทึกการส่งเวรตามโครงสร้าง JCI SBAR (รอบ 07:00 น. / 19:00 น.)
CREATE TABLE IF NOT EXISTS nurse_shift_handover_sbar (
  handover_id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  from_shift_code TEXT NOT NULL,
  to_shift_code TEXT NOT NULL,
  handover_time TEXT NOT NULL DEFAULT '07:00',
  outgoing_incharge_id TEXT,
  incoming_incharge_id TEXT,
  census_total INTEGER NOT NULL DEFAULT 0,
  critical_patients_count INTEGER NOT NULL DEFAULT 0,
  sbar_situation TEXT NOT NULL DEFAULT '',
  sbar_background TEXT NOT NULL DEFAULT '',
  sbar_assessment TEXT NOT NULL DEFAULT '',
  sbar_recommendation TEXT NOT NULL DEFAULT '',
  high_alert_notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'DRAFT',
  acknowledged_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 20. ล็อกยอดสรุปชั่วโมงทำงานและค่าตอบแทนประจำเดือนเมื่อปิดงวดบัญชี (Payroll Snapshot)
CREATE TABLE IF NOT EXISTS nurse_payroll_monthly_snapshots (
  snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  month_str TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  staff_type TEXT NOT NULL,
  count_d INTEGER NOT NULL DEFAULT 0,
  count_n INTEGER NOT NULL DEFAULT 0,
  count_ot INTEGER NOT NULL DEFAULT 0,
  count_holiday_work INTEGER NOT NULL DEFAULT 0,
  total_hours REAL NOT NULL DEFAULT 0,
  regular_pay REAL NOT NULL DEFAULT 0,
  holiday_pay REAL NOT NULL DEFAULT 0,
  ot_pay REAL NOT NULL DEFAULT 0,
  total_allowance REAL NOT NULL DEFAULT 0,
  rate_snapshot_json TEXT NOT NULL DEFAULT '{}',
  snapshot_status TEXT NOT NULL DEFAULT 'LOCKED',
  locked_by TEXT NOT NULL DEFAULT '',
  locked_at TEXT NOT NULL,
  UNIQUE(unit_id, month_str, staff_id)
);

-- 21. คิวแจ้งเตือนแบบ Transactional Outbox Pattern (LINE OA / Mobile Push / In-App / Email)
CREATE TABLE IF NOT EXISTS notification_outbox (
  notification_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'LINE_OA',
  recipient_staff_id TEXT,
  unit_id TEXT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'PENDING',
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT DEFAULT '',
  scheduled_at TEXT NOT NULL,
  sent_at TEXT,
  created_at TEXT NOT NULL
);

-- 22. ตารางเชื่อมทักษะเฉพาะทางรายบุคลากร (1NF Normalized Junction — Dual-Write คู่กับ m_nursing_staff.skills_json)
CREATE TABLE IF NOT EXISTS m_staff_skills (
  staff_id TEXT NOT NULL,
  staff_type TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  PRIMARY KEY (staff_id, staff_type, skill_name)
);

-- 23. ตารางเชื่อมสิทธิ์ขอบเขตหอผู้ป่วยของผู้ใช้งาน (1NF Normalized ABAC Junction — Dual-Write คู่กับ sys_users_auth.abac_unit_scope_json)
CREATE TABLE IF NOT EXISTS sys_user_unit_scopes (
  auth_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  PRIMARY KEY (auth_id, unit_id)
);

-- [SSOT_INDEX_SECTION]
CREATE INDEX IF NOT EXISTS idx_staff_unit_type ON m_nursing_staff(primary_unit_id, staff_type, status);
CREATE INDEX IF NOT EXISTS idx_staff_sap_id ON m_nursing_staff(sap_id);
CREATE INDEX IF NOT EXISTS idx_roster_unit_date ON nurse_roster_schedules(unit_id, work_date);
CREATE INDEX IF NOT EXISTS idx_roster_staff_date ON nurse_roster_schedules(staff_id, work_date);
CREATE INDEX IF NOT EXISTS idx_swaps_unit_status_created ON nurse_shift_swap_requests(unit_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_swaps_requester_date ON nurse_shift_swap_requests(requester_staff_id, requester_date);
CREATE INDEX IF NOT EXISTS idx_audit_unit_logid ON nurse_roster_audit_logs(unit_id, log_id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_staff ON sys_sessions(staff_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_attendance_unit_date ON nurse_attendance_logs(unit_id, work_date);
CREATE INDEX IF NOT EXISTS idx_bio_punches_date_sap ON nurse_biometric_punches(punch_date, sap_id);
CREATE INDEX IF NOT EXISTS idx_bio_punches_sap_at ON nurse_biometric_punches(sap_id, punch_at);
CREATE INDEX IF NOT EXISTS idx_att_verify_unit_date ON nurse_attendance_verifications(unit_id, work_date);
CREATE INDEX IF NOT EXISTS idx_att_verify_staff_date ON nurse_attendance_verifications(staff_id, work_date);
CREATE INDEX IF NOT EXISTS idx_sbar_unit_date ON nurse_shift_handover_sbar(unit_id, work_date);
CREATE INDEX IF NOT EXISTS idx_payroll_snap_unit_month ON nurse_payroll_monthly_snapshots(unit_id, month_str);
CREATE INDEX IF NOT EXISTS idx_outbox_status_sched ON notification_outbox(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_staff_skills_lookup ON m_staff_skills(staff_type, skill_name, staff_id);
CREATE INDEX IF NOT EXISTS idx_user_unit_scopes_unit ON sys_user_unit_scopes(unit_id, auth_id);
