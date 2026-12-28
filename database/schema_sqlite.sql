-- ============================================================================
-- Smart Nurse Roster System — Enterprise Production Schema (SQLite 3 / node:sqlite)
-- 17 ตารางครบชุดระดับโรงพยาบาล (ไม่มี Seed Data จำลอง)
-- ============================================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. ค่าตั้งค่าระบบกลาง (ชื่อโรงพยาบาล, รหัสผ่านกลางแบบ Hash, เงื่อนไขกรอบจองล่วงหน้า)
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
  unit_type TEXT NOT NULL CHECK (unit_type IN ('WARD', 'ICU', 'ER', 'OPD', 'OR', 'LR', 'OTHER')),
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
  max_consecutive_off_days INTEGER NOT NULL DEFAULT 9 CHECK (max_consecutive_off_days <= 9),
  default_off_quota INTEGER NOT NULL DEFAULT 15,
  is_active INTEGER NOT NULL DEFAULT 1
);

-- 3. นิยามรหัสกะและวันลา + อัตราค่าตอบแทนเวรปกติและเรต OT/วันหยุด (RN / PN)
CREATE TABLE IF NOT EXISTS nurse_shift_definitions (
  shift_code TEXT PRIMARY KEY,
  shift_name_th TEXT NOT NULL,
  short_label TEXT NOT NULL,
  shift_category TEXT NOT NULL CHECK (shift_category IN ('WORK', 'OFF', 'LEAVE')),
  start_time TEXT,
  end_time TEXT,
  is_overnight INTEGER NOT NULL DEFAULT 0,
  hours_count REAL NOT NULL DEFAULT 12.0,
  rn_allowance_rate REAL NOT NULL DEFAULT 0,
  pn_allowance_rate REAL NOT NULL DEFAULT 0,
  rn_ot_rate REAL NOT NULL DEFAULT 0,
  pn_ot_rate REAL NOT NULL DEFAULT 0,
  badge_color TEXT NOT NULL DEFAULT '#0284c7'
);

-- 4. รายการทักษะเฉพาะทางมาตรฐานแยกสายวิชาชีพ (RN / PN)
CREATE TABLE IF NOT EXISTS m_nursing_skills (
  skill_id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_type TEXT NOT NULL CHECK (staff_type IN ('RN', 'PN')),
  skill_name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE(staff_type, skill_name)
);

-- 5. ทะเบียนบุคลากรพยาบาล (RN & PN) พร้อมสิทธิ์และรหัส PIN แบบเข้ารหัส (scrypt)
CREATE TABLE IF NOT EXISTS m_nursing_staff (
  staff_id TEXT PRIMARY KEY,
  employee_code TEXT NOT NULL,
  prefix TEXT NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  staff_type TEXT NOT NULL CHECK (staff_type IN ('RN', 'PN')),
  clinical_ladder TEXT NOT NULL DEFAULT 'NEW_RN',
  license_no TEXT DEFAULT '',
  license_expiry_date TEXT,
  primary_unit_id TEXT NOT NULL DEFAULT '',
  phone TEXT DEFAULT '',
  skills_json TEXT NOT NULL DEFAULT '[]',
  is_in_charge INTEGER NOT NULL DEFAULT 0,
  is_float_pool INTEGER NOT NULL DEFAULT 0,
  count_in_shift_quota INTEGER DEFAULT NULL,
  base_off_quota INTEGER,
  pin_hash TEXT DEFAULT '',
  system_role TEXT NOT NULL DEFAULT 'RN' CHECK (system_role IN ('ADMIN', 'HEAD_NURSE', 'RN', 'PN', 'NURSE')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'RESIGNED'))
);

CREATE INDEX IF NOT EXISTS idx_staff_unit_type ON m_nursing_staff(primary_unit_id, staff_type, status);

-- 5B. ตารางเชื่อมพยาบาลจากทะเบียนกลางเข้าประจำตารางเวรของแต่ละหอผู้ป่วย (Many-to-Many)
CREATE TABLE IF NOT EXISTS m_unit_staff_assignments (
  unit_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  PRIMARY KEY (unit_id, staff_id),
  FOREIGN KEY (unit_id) REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY (staff_id) REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE ON UPDATE CASCADE
);

-- 6. ปฏิทินวันหยุดราชการและวันหยุดพิเศษของโรงพยาบาล
CREATE TABLE IF NOT EXISTS m_thai_holidays (
  holiday_date TEXT PRIMARY KEY,
  holiday_name_th TEXT NOT NULL,
  holiday_type TEXT NOT NULL DEFAULT 'PUBLIC' CHECK (holiday_type IN ('PUBLIC', 'SPECIAL')),
  source TEXT NOT NULL DEFAULT 'MANUAL',
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

-- 7. โควตาวันหยุดรายเดือนเฉพาะบุคคล (ปรับเพิ่ม/ลด +/- ได้รายคน)
CREATE TABLE IF NOT EXISTS nurse_monthly_off_quotas (
  staff_id TEXT NOT NULL,
  month_str TEXT NOT NULL,
  off_quota INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (staff_id, month_str),
  FOREIGN KEY (staff_id) REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE
);

-- 8. การปรับโควตากะและเพดานคนหยุดสูงสุดเฉพาะรายวัน (Daily Override)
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
  PRIMARY KEY (unit_id, work_date),
  FOREIGN KEY (unit_id) REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE
);

-- 9. ตารางเวรปฏิบัติงานจริงรายวัน (รองรับเวรข้ามคืน Cross-Midnight และ In-Charge)
CREATE TABLE IF NOT EXISTS nurse_roster_schedules (
  roster_id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  shift_code TEXT NOT NULL,
  shift_start_at TEXT,
  shift_end_at TEXT,
  duty_role TEXT NOT NULL DEFAULT 'BEDSIDE' CHECK (duty_role IN ('IN_CHARGE', 'BEDSIDE', 'NONE')),
  assigned_zone TEXT DEFAULT '',
  is_overtime INTEGER NOT NULL DEFAULT 0,
  ot_in_quota INTEGER NOT NULL DEFAULT 0,
  roster_status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (roster_status IN ('DRAFT', 'PUBLISHED', 'SWAPPED')),
  note TEXT DEFAULT '',
  badge_color TEXT DEFAULT '',
  custom_start_time TEXT DEFAULT '',
  custom_end_time TEXT DEFAULT '',
  is_adhoc INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE(staff_id, work_date),
  FOREIGN KEY (unit_id) REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  FOREIGN KEY (staff_id) REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
  FOREIGN KEY (shift_code) REFERENCES nurse_shift_definitions(shift_code) ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_roster_unit_date ON nurse_roster_schedules(unit_id, work_date);
CREATE INDEX IF NOT EXISTS idx_roster_staff_date ON nurse_roster_schedules(staff_id, work_date);

-- 10. คำขอจองเวรล่วงหน้า (SHIFT_BOOKING), ขอหยุด/ลา (PRE_OFF_REQUEST) และขอแลกเวร (SWAP)
CREATE TABLE IF NOT EXISTS nurse_shift_swap_requests (
  swap_id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('SHIFT_BOOKING', 'PRE_OFF_REQUEST', 'SWAP')),
  requester_staff_id TEXT NOT NULL,
  requester_date TEXT NOT NULL,
  requester_end_date TEXT,
  requester_shift_code TEXT NOT NULL,
  target_staff_id TEXT,
  target_date TEXT,
  target_shift_code TEXT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  reviewed_by TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL,
  reviewed_at TEXT,
  FOREIGN KEY (unit_id) REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  FOREIGN KEY (requester_staff_id) REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_swaps_unit_status ON nurse_shift_swap_requests(unit_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_swaps_requester ON nurse_shift_swap_requests(requester_staff_id, status);

-- 11. บันทึกประวัติตรวจสอบย้อนหลัง (Non-Repudiation Audit Trail)
CREATE TABLE IF NOT EXISTS nurse_roster_audit_logs (
  log_id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  unit_id TEXT,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_unit_time ON nurse_roster_audit_logs(unit_id, created_at);

-- 12. บัญชีผู้ใช้งานและสิทธิ์ RBAC/ABAC (แยกจากข้อมูลส่วนตัวตามมาตรฐาน PDPA / ISO 27001)
CREATE TABLE IF NOT EXISTS sys_users_auth (
  auth_id TEXT PRIMARY KEY,
  staff_id TEXT UNIQUE,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT DEFAULT '',
  password_hash TEXT DEFAULT '',
  pin_hash TEXT DEFAULT '',
  rbac_role TEXT NOT NULL DEFAULT 'RN' CHECK (rbac_role IN ('SUPER_ADMIN', 'ADMIN', 'HEAD_NURSE', 'RN', 'PN', 'NURSE')),
  abac_unit_scope_json TEXT NOT NULL DEFAULT '[]',
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (staff_id) REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE
);

-- 13. เซสชันการเข้าสู่ระบบ (เก็บเฉพาะ SHA-256 Hash ของ Token พร้อมรองรับการ Revoke)
CREATE TABLE IF NOT EXISTS sys_sessions (
  session_id TEXT PRIMARY KEY,
  auth_id TEXT,
  staff_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  device_info TEXT DEFAULT '',
  ip_address TEXT DEFAULT '',
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (auth_id) REFERENCES sys_users_auth(auth_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_staff ON sys_sessions(staff_id, expires_at);

-- 14. บันทึกเวลาสแกนเข้า-ออกเวรจริง (Time Attendance เทียบกับแผนเวร nurse_roster_schedules)
CREATE TABLE IF NOT EXISTS nurse_attendance_logs (
  attendance_id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  roster_id INTEGER,
  work_date TEXT NOT NULL,
  shift_code TEXT NOT NULL,
  check_in_at TEXT,
  check_out_at TEXT,
  check_in_method TEXT NOT NULL DEFAULT 'MANUAL' CHECK (check_in_method IN ('BIOMETRIC', 'QR_CODE', 'MOBILE_GPS', 'MANUAL')),
  late_minutes INTEGER NOT NULL DEFAULT 0,
  early_leave_minutes INTEGER NOT NULL DEFAULT 0,
  actual_hours REAL NOT NULL DEFAULT 0,
  attendance_status TEXT NOT NULL DEFAULT 'ON_TIME' CHECK (attendance_status IN ('ON_TIME', 'LATE', 'EARLY_OUT', 'ABSENT', 'OVERTIME')),
  verified_by TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(staff_id, work_date, shift_code),
  FOREIGN KEY (unit_id) REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  FOREIGN KEY (staff_id) REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
  FOREIGN KEY (roster_id) REFERENCES nurse_roster_schedules(roster_id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_attendance_unit_date ON nurse_attendance_logs(unit_id, work_date);

-- 15. บันทึกการส่งเวรตามโครงสร้าง JCI SBAR (รอบ 07:00 น. / 19:00 น.) เชื่อมหัวหน้าเวร IN_CHARGE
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
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SIGNED_OUTGOING', 'ACKNOWLEDGED')),
  acknowledged_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (unit_id) REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  FOREIGN KEY (outgoing_incharge_id) REFERENCES m_nursing_staff(staff_id) ON DELETE SET NULL,
  FOREIGN KEY (incoming_incharge_id) REFERENCES m_nursing_staff(staff_id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_sbar_unit_date ON nurse_shift_handover_sbar(unit_id, work_date);

-- 16. ล็อกยอดสรุปชั่วโมงทำงานและค่าตอบแทนประจำเดือนเมื่อปิดงวดบัญชี (Payroll Snapshot)
CREATE TABLE IF NOT EXISTS nurse_payroll_monthly_snapshots (
  snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  month_str TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  staff_type TEXT NOT NULL CHECK (staff_type IN ('RN', 'PN')),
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
  snapshot_status TEXT NOT NULL DEFAULT 'LOCKED' CHECK (snapshot_status IN ('LOCKED', 'EXPORTED_ERP', 'PAID')),
  locked_by TEXT NOT NULL DEFAULT '',
  locked_at TEXT NOT NULL,
  UNIQUE(unit_id, month_str, staff_id),
  FOREIGN KEY (unit_id) REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  FOREIGN KEY (staff_id) REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_payroll_snap_unit_month ON nurse_payroll_monthly_snapshots(unit_id, month_str);

-- 17. คิวแจ้งเตือนแบบ Transactional Outbox Pattern (LINE OA / Mobile Push / In-App / Email)
CREATE TABLE IF NOT EXISTS notification_outbox (
  notification_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'LINE_OA' CHECK (channel IN ('LINE_OA', 'MOBILE_PUSH', 'IN_APP', 'EMAIL')),
  recipient_staff_id TEXT,
  unit_id TEXT,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT DEFAULT '',
  scheduled_at TEXT NOT NULL,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (recipient_staff_id) REFERENCES m_nursing_staff(staff_id) ON DELETE SET NULL,
  FOREIGN KEY (unit_id) REFERENCES m_nursing_units(unit_id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_status_sched ON notification_outbox(status, scheduled_at);

-- 18. ข้อมูลสแกนนิ้วดิบจากเครื่องสแกนลายนิ้วมือ (Biometric Raw Punches — เชื่อมด้วย SAP ID)
CREATE TABLE IF NOT EXISTS nurse_biometric_punches (
  punch_id INTEGER PRIMARY KEY AUTOINCREMENT,
  sap_id TEXT NOT NULL,
  punch_at TEXT NOT NULL,
  punch_date TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'IN' CHECK (direction IN ('IN', 'OUT')),
  raw_name TEXT DEFAULT '',
  raw_dep TEXT DEFAULT '',
  source_file TEXT DEFAULT '',
  imported_at TEXT NOT NULL,
  UNIQUE(sap_id, punch_at, direction)
);

CREATE INDEX IF NOT EXISTS idx_bio_punches_date_sap ON nurse_biometric_punches(punch_date, sap_id);
CREATE INDEX IF NOT EXISTS idx_bio_punches_sap_at ON nurse_biometric_punches(sap_id, punch_at);

-- 19. การรับรองเวลา/อนุมัติหรือสั่งหักค่าตอบแทนรายกะโดยหัวหน้าหอผู้ป่วย (Attendance & Pay Verification)
CREATE TABLE IF NOT EXISTS nurse_attendance_verifications (
  verify_id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id TEXT NOT NULL,
  staff_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  shift_code TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'APPROVE_FULL' CHECK (decision IN ('APPROVE_FULL', 'ENFORCE_DEDUCTION', 'DEDUCT_100')),
  manual_check_in TEXT DEFAULT '',
  manual_check_out TEXT DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  verified_by TEXT NOT NULL DEFAULT '',
  verified_role TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL,
  UNIQUE(staff_id, work_date, shift_code),
  FOREIGN KEY (unit_id) REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  FOREIGN KEY (staff_id) REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_att_verify_unit_date ON nurse_attendance_verifications(unit_id, work_date);
