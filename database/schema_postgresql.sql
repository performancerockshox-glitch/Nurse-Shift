-- ============================================================================
-- Smart Nurse Roster System — Enterprise Production Schema (PostgreSQL 15+)
-- 17 ตารางครบชุดระดับโรงพยาบาล (ไม่มี Seed Data จำลอง)
-- ออกแบบตามมาตรฐานความเสถียรระดับโรงพยาบาล (Foreign Keys, JSONB, TIMESTAMPTZ, Indexes)
-- ============================================================================

-- 1. ค่าตั้งค่าระบบกลาง
CREATE TABLE IF NOT EXISTS m_system_settings (
  setting_key     VARCHAR(100) PRIMARY KEY,
  setting_value   TEXT NOT NULL,
  description_th  TEXT NOT NULL DEFAULT '',
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. ข้อมูลหอผู้ป่วย / แผนก และเกณฑ์โควตาพื้นฐานแยก RN / PN
CREATE TABLE IF NOT EXISTS m_nursing_units (
  unit_id                  VARCHAR(40) PRIMARY KEY,
  unit_code                VARCHAR(30) NOT NULL UNIQUE,
  unit_name                VARCHAR(180) NOT NULL,
  unit_type                VARCHAR(20) NOT NULL CHECK (unit_type IN ('WARD', 'ICU', 'ER', 'OPD', 'OR', 'LR', 'OTHER')),
  bed_or_room_count        SMALLINT NOT NULL DEFAULT 20 CHECK (bed_or_room_count >= 0),
  zones_json               JSONB NOT NULL DEFAULT '[]'::jsonb,
  min_rn_day               SMALLINT NOT NULL DEFAULT 7,
  max_rn_day               SMALLINT,
  min_pn_day               SMALLINT NOT NULL DEFAULT 4,
  max_pn_day               SMALLINT,
  min_rn_night             SMALLINT NOT NULL DEFAULT 6,
  max_rn_night             SMALLINT,
  min_pn_night             SMALLINT NOT NULL DEFAULT 4,
  max_pn_night             SMALLINT,
  quota_total_day          SMALLINT,
  quota_total_night        SMALLINT,
  max_consecutive_shifts   SMALLINT NOT NULL DEFAULT 6,
  max_consecutive_off_days SMALLINT NOT NULL DEFAULT 9 CHECK (max_consecutive_off_days BETWEEN 1 AND 9),
  default_off_quota        SMALLINT NOT NULL DEFAULT 15 CHECK (default_off_quota BETWEEN 0 AND 31),
  is_active                BOOLEAN NOT NULL DEFAULT TRUE,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. นิยามรหัสกะและวันลา + อัตราค่าตอบแทนเวรปกติและเรต OT/วันหยุด (RN / PN)
CREATE TABLE IF NOT EXISTS nurse_shift_definitions (
  shift_code        VARCHAR(16) PRIMARY KEY,
  shift_name_th     VARCHAR(120) NOT NULL,
  short_label       VARCHAR(24) NOT NULL,
  shift_category    VARCHAR(16) NOT NULL CHECK (shift_category IN ('WORK', 'OFF', 'LEAVE')),
  start_time        TIME,
  end_time          TIME,
  is_overnight      BOOLEAN NOT NULL DEFAULT FALSE,
  hours_count       NUMERIC(4,1) NOT NULL DEFAULT 12.0,
  rn_allowance_rate NUMERIC(10,2) NOT NULL DEFAULT 0,
  pn_allowance_rate NUMERIC(10,2) NOT NULL DEFAULT 0,
  rn_ot_rate        NUMERIC(10,2) NOT NULL DEFAULT 0,
  pn_ot_rate        NUMERIC(10,2) NOT NULL DEFAULT 0,
  badge_color       VARCHAR(20) NOT NULL DEFAULT '#0284c7'
);

-- 4. รายการทักษะเฉพาะทางมาตรฐานแยกสายวิชาชีพ (RN / PN)
CREATE TABLE IF NOT EXISTS m_nursing_skills (
  skill_id    BIGSERIAL PRIMARY KEY,
  staff_type  VARCHAR(4) NOT NULL CHECK (staff_type IN ('RN', 'PN')),
  skill_name  VARCHAR(120) NOT NULL,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (staff_type, skill_name)
);

-- 5. ทะเบียนบุคลากรพยาบาล (RN & PN) พร้อมสิทธิ์และรหัส PIN แบบเข้ารหัส (scrypt)
CREATE TABLE IF NOT EXISTS m_nursing_staff (
  staff_id            VARCHAR(40) PRIMARY KEY,
  employee_code       VARCHAR(40) NOT NULL UNIQUE,
  prefix              VARCHAR(30) NOT NULL,
  first_name          VARCHAR(100) NOT NULL,
  last_name           VARCHAR(100) NOT NULL,
  staff_type          VARCHAR(4) NOT NULL CHECK (staff_type IN ('RN', 'PN')),
  clinical_ladder     VARCHAR(16) NOT NULL DEFAULT 'N1',
  license_no          VARCHAR(60) NOT NULL DEFAULT '',
  license_expiry_date DATE,
  primary_unit_id     VARCHAR(40) NOT NULL DEFAULT '',
  phone               VARCHAR(30) NOT NULL DEFAULT '',
  skills_json         JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_in_charge        BOOLEAN NOT NULL DEFAULT FALSE,
  is_float_pool       BOOLEAN NOT NULL DEFAULT FALSE,
  base_off_quota      SMALLINT CHECK (base_off_quota IS NULL OR base_off_quota BETWEEN 0 AND 31),
  pin_hash            TEXT NOT NULL DEFAULT '',
  system_role         VARCHAR(20) NOT NULL DEFAULT 'RN' CHECK (system_role IN ('ADMIN', 'HEAD_NURSE', 'RN', 'PN', 'NURSE')),
  status              VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE', 'RESIGNED')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_staff_unit_type ON m_nursing_staff (primary_unit_id, staff_type, status);

-- 5B. ตารางเชื่อมพยาบาลจากทะเบียนกลางเข้าประจำตารางเวรของแต่ละหอผู้ป่วย (Many-to-Many)
CREATE TABLE IF NOT EXISTS m_unit_staff_assignments (
  unit_id     VARCHAR(40) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE ON UPDATE CASCADE,
  staff_id    VARCHAR(40) NOT NULL REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE ON UPDATE CASCADE,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (unit_id, staff_id)
);

-- 6. ปฏิทินวันหยุดราชการและวันหยุดพิเศษของโรงพยาบาล
CREATE TABLE IF NOT EXISTS m_thai_holidays (
  holiday_date     DATE PRIMARY KEY,
  holiday_name_th  VARCHAR(180) NOT NULL,
  holiday_type     VARCHAR(20) NOT NULL DEFAULT 'PUBLIC' CHECK (holiday_type IN ('PUBLIC', 'SPECIAL')),
  source           VARCHAR(30) NOT NULL DEFAULT 'MANUAL',
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. โควตาวันหยุดรายเดือนเฉพาะบุคคล
CREATE TABLE IF NOT EXISTS nurse_monthly_off_quotas (
  staff_id    VARCHAR(40) NOT NULL REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
  month_str   CHAR(7) NOT NULL CHECK (month_str ~ '^\d{4}-\d{2}$'),
  off_quota   SMALLINT NOT NULL CHECK (off_quota BETWEEN 0 AND 31),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (staff_id, month_str)
);

-- 8. การปรับโควตากะและเพดานคนหยุดสูงสุดเฉพาะรายวัน (Daily Override)
CREATE TABLE IF NOT EXISTS nurse_daily_shift_quotas (
  unit_id             VARCHAR(40) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  work_date           DATE NOT NULL,
  min_rn_day          SMALLINT,
  max_rn_day          SMALLINT,
  min_pn_day          SMALLINT,
  max_pn_day          SMALLINT,
  min_rn_night        SMALLINT,
  max_rn_night        SMALLINT,
  min_pn_night        SMALLINT,
  max_pn_night        SMALLINT,
  quota_total_day     SMALLINT,
  quota_total_night   SMALLINT,
  max_rn_off_override SMALLINT,
  max_pn_off_override SMALLINT,
  max_off_override    SMALLINT,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (unit_id, work_date)
);

-- 9. ตารางเวรปฏิบัติงานจริงรายวัน
CREATE TABLE IF NOT EXISTS nurse_roster_schedules (
  roster_id       BIGSERIAL PRIMARY KEY,
  unit_id         VARCHAR(40) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  staff_id        VARCHAR(40) NOT NULL REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
  work_date       DATE NOT NULL,
  shift_code      VARCHAR(16) NOT NULL REFERENCES nurse_shift_definitions(shift_code) ON UPDATE CASCADE,
  shift_start_at  TIMESTAMPTZ,
  shift_end_at    TIMESTAMPTZ,
  duty_role       VARCHAR(16) NOT NULL DEFAULT 'BEDSIDE' CHECK (duty_role IN ('IN_CHARGE', 'BEDSIDE', 'NONE')),
  assigned_zone   VARCHAR(120) NOT NULL DEFAULT '',
  is_overtime     BOOLEAN NOT NULL DEFAULT FALSE,
  roster_status     VARCHAR(16) NOT NULL DEFAULT 'DRAFT' CHECK (roster_status IN ('DRAFT', 'PUBLISHED', 'SWAPPED')),
  note              TEXT NOT NULL DEFAULT '',
  badge_color       VARCHAR(20) NOT NULL DEFAULT '',
  custom_start_time VARCHAR(5) NOT NULL DEFAULT '',
  custom_end_time   VARCHAR(5) NOT NULL DEFAULT '',
  is_adhoc          BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (staff_id, work_date)
);

CREATE INDEX IF NOT EXISTS idx_pg_roster_unit_date ON nurse_roster_schedules (unit_id, work_date);
CREATE INDEX IF NOT EXISTS idx_pg_roster_staff_date ON nurse_roster_schedules (staff_id, work_date);
CREATE INDEX IF NOT EXISTS idx_pg_roster_shift_window ON nurse_roster_schedules (unit_id, shift_start_at, shift_end_at);

-- 10. คำขอจองเวรล่วงหน้า / ขอหยุด / ขอแลกเวร
CREATE TABLE IF NOT EXISTS nurse_shift_swap_requests (
  swap_id               VARCHAR(40) PRIMARY KEY,
  unit_id               VARCHAR(40) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  request_type          VARCHAR(24) NOT NULL CHECK (request_type IN ('SHIFT_BOOKING', 'PRE_OFF_REQUEST', 'SWAP')),
  requester_staff_id    VARCHAR(40) NOT NULL REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
  requester_date        DATE NOT NULL,
  requester_end_date    DATE,
  requester_shift_code  VARCHAR(16) NOT NULL,
  target_staff_id       VARCHAR(40) REFERENCES m_nursing_staff(staff_id) ON DELETE SET NULL,
  target_date           DATE,
  target_shift_code     VARCHAR(16),
  reason                TEXT NOT NULL,
  status                VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  reviewed_by           VARCHAR(120),
  review_note           TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_pg_swaps_unit_status ON nurse_shift_swap_requests (unit_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pg_swaps_requester ON nurse_shift_swap_requests (requester_staff_id, status);

-- 11. บันทึกประวัติตรวจสอบย้อนหลัง (Audit Trail)
CREATE TABLE IF NOT EXISTS nurse_roster_audit_logs (
  log_id      BIGSERIAL PRIMARY KEY,
  action      VARCHAR(60) NOT NULL,
  actor       VARCHAR(120) NOT NULL,
  unit_id     VARCHAR(40),
  detail      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_audit_unit_time ON nurse_roster_audit_logs (unit_id, created_at DESC);

-- 12. บัญชีผู้ใช้งานและสิทธิ์ RBAC/ABAC (แยกจากข้อมูลส่วนตัวตามมาตรฐาน PDPA / ISO 27001)
CREATE TABLE IF NOT EXISTS sys_users_auth (
  auth_id               VARCHAR(48) PRIMARY KEY,
  staff_id              VARCHAR(40) UNIQUE REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
  username              VARCHAR(80) NOT NULL UNIQUE,
  display_name          VARCHAR(160) NOT NULL DEFAULT '',
  password_hash         TEXT NOT NULL DEFAULT '',
  pin_hash              TEXT NOT NULL DEFAULT '',
  rbac_role             VARCHAR(20) NOT NULL DEFAULT 'RN' CHECK (rbac_role IN ('SUPER_ADMIN', 'ADMIN', 'HEAD_NURSE', 'RN', 'PN', 'NURSE')),
  abac_unit_scope_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
  failed_attempts       SMALLINT NOT NULL DEFAULT 0,
  locked_until          TIMESTAMPTZ,
  last_login_at         TIMESTAMPTZ,
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. เซสชันการเข้าสู่ระบบ (เก็บเฉพาะ SHA-256 Hash ของ Token พร้อมรองรับการ Revoke)
CREATE TABLE IF NOT EXISTS sys_sessions (
  session_id   VARCHAR(48) PRIMARY KEY,
  auth_id      VARCHAR(48) REFERENCES sys_users_auth(auth_id) ON DELETE CASCADE,
  staff_id     VARCHAR(40),
  token_hash   CHAR(64) NOT NULL UNIQUE,
  device_info  VARCHAR(240) NOT NULL DEFAULT '',
  ip_address   VARCHAR(64) NOT NULL DEFAULT '',
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_sessions_staff ON sys_sessions (staff_id, expires_at DESC);

-- 14. บันทึกเวลาสแกนเข้า-ออกเวรจริง (Time Attendance เทียบกับแผนเวร nurse_roster_schedules)
CREATE TABLE IF NOT EXISTS nurse_attendance_logs (
  attendance_id        BIGSERIAL PRIMARY KEY,
  unit_id              VARCHAR(40) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  staff_id             VARCHAR(40) NOT NULL REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
  roster_id            BIGINT REFERENCES nurse_roster_schedules(roster_id) ON DELETE SET NULL,
  work_date            DATE NOT NULL,
  shift_code           VARCHAR(16) NOT NULL,
  check_in_at          TIMESTAMPTZ,
  check_out_at         TIMESTAMPTZ,
  check_in_method      VARCHAR(20) NOT NULL DEFAULT 'MANUAL' CHECK (check_in_method IN ('BIOMETRIC', 'QR_CODE', 'MOBILE_GPS', 'MANUAL')),
  late_minutes         INTEGER NOT NULL DEFAULT 0,
  early_leave_minutes  INTEGER NOT NULL DEFAULT 0,
  actual_hours         NUMERIC(5,2) NOT NULL DEFAULT 0,
  attendance_status    VARCHAR(20) NOT NULL DEFAULT 'ON_TIME' CHECK (attendance_status IN ('ON_TIME', 'LATE', 'EARLY_OUT', 'ABSENT', 'OVERTIME')),
  verified_by          VARCHAR(120) NOT NULL DEFAULT '',
  note                 TEXT NOT NULL DEFAULT '',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (staff_id, work_date, shift_code)
);

CREATE INDEX IF NOT EXISTS idx_pg_attendance_unit_date ON nurse_attendance_logs (unit_id, work_date DESC);

-- 15. บันทึกการส่งเวรตามโครงสร้าง JCI SBAR (รอบ 07:00 น. / 19:00 น.) เชื่อมหัวหน้าเวร IN_CHARGE
CREATE TABLE IF NOT EXISTS nurse_shift_handover_sbar (
  handover_id              VARCHAR(48) PRIMARY KEY,
  unit_id                  VARCHAR(40) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  work_date                DATE NOT NULL,
  from_shift_code          VARCHAR(16) NOT NULL,
  to_shift_code            VARCHAR(16) NOT NULL,
  handover_time            VARCHAR(10) NOT NULL DEFAULT '07:00',
  outgoing_incharge_id     VARCHAR(40) REFERENCES m_nursing_staff(staff_id) ON DELETE SET NULL,
  incoming_incharge_id     VARCHAR(40) REFERENCES m_nursing_staff(staff_id) ON DELETE SET NULL,
  census_total             INTEGER NOT NULL DEFAULT 0,
  critical_patients_count  INTEGER NOT NULL DEFAULT 0,
  sbar_situation           TEXT NOT NULL DEFAULT '',
  sbar_background          TEXT NOT NULL DEFAULT '',
  sbar_assessment          TEXT NOT NULL DEFAULT '',
  sbar_recommendation      TEXT NOT NULL DEFAULT '',
  high_alert_notes         TEXT NOT NULL DEFAULT '',
  status                   VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SIGNED_OUTGOING', 'ACKNOWLEDGED')),
  acknowledged_at          TIMESTAMPTZ,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_sbar_unit_date ON nurse_shift_handover_sbar (unit_id, work_date DESC);

-- 16. ล็อกยอดสรุปชั่วโมงทำงานและค่าตอบแทนประจำเดือนเมื่อปิดงวดบัญชี (Payroll Snapshot)
CREATE TABLE IF NOT EXISTS nurse_payroll_monthly_snapshots (
  snapshot_id         BIGSERIAL PRIMARY KEY,
  unit_id             VARCHAR(40) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  month_str           CHAR(7) NOT NULL CHECK (month_str ~ '^\d{4}-\d{2}$'),
  staff_id            VARCHAR(40) NOT NULL REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
  staff_type          VARCHAR(4) NOT NULL CHECK (staff_type IN ('RN', 'PN')),
  count_d             SMALLINT NOT NULL DEFAULT 0,
  count_n             SMALLINT NOT NULL DEFAULT 0,
  count_ot            SMALLINT NOT NULL DEFAULT 0,
  count_holiday_work  SMALLINT NOT NULL DEFAULT 0,
  total_hours         NUMERIC(6,1) NOT NULL DEFAULT 0,
  regular_pay         NUMERIC(12,2) NOT NULL DEFAULT 0,
  holiday_pay         NUMERIC(12,2) NOT NULL DEFAULT 0,
  ot_pay              NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_allowance     NUMERIC(12,2) NOT NULL DEFAULT 0,
  rate_snapshot_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
  snapshot_status     VARCHAR(20) NOT NULL DEFAULT 'LOCKED' CHECK (snapshot_status IN ('LOCKED', 'EXPORTED_ERP', 'PAID')),
  locked_by           VARCHAR(120) NOT NULL DEFAULT '',
  locked_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (unit_id, month_str, staff_id)
);

CREATE INDEX IF NOT EXISTS idx_pg_payroll_snap_unit_month ON nurse_payroll_monthly_snapshots (unit_id, month_str);

-- 17. คิวแจ้งเตือนแบบ Transactional Outbox Pattern (LINE OA / Mobile Push / In-App / Email)
CREATE TABLE IF NOT EXISTS notification_outbox (
  notification_id     VARCHAR(48) PRIMARY KEY,
  event_type          VARCHAR(40) NOT NULL,
  channel             VARCHAR(20) NOT NULL DEFAULT 'LINE_OA' CHECK (channel IN ('LINE_OA', 'MOBILE_PUSH', 'IN_APP', 'EMAIL')),
  recipient_staff_id  VARCHAR(40) REFERENCES m_nursing_staff(staff_id) ON DELETE SET NULL,
  unit_id             VARCHAR(40) REFERENCES m_nursing_units(unit_id) ON DELETE SET NULL,
  title               VARCHAR(180) NOT NULL,
  message             TEXT NOT NULL,
  payload_json        JSONB NOT NULL DEFAULT '{}'::jsonb,
  status              VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
  retry_count         SMALLINT NOT NULL DEFAULT 0,
  last_error          TEXT NOT NULL DEFAULT '',
  scheduled_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pg_outbox_status_sched ON notification_outbox (status, scheduled_at);

-- 18. ข้อมูลสแกนนิ้วดิบจากเครื่องสแกนลายนิ้วมือ (Biometric Raw Punches — เชื่อมด้วย SAP ID)
CREATE TABLE IF NOT EXISTS nurse_biometric_punches (
  punch_id     BIGSERIAL PRIMARY KEY,
  sap_id       VARCHAR(40) NOT NULL,
  punch_at     VARCHAR(24) NOT NULL,
  punch_date   DATE NOT NULL,
  direction    VARCHAR(8) NOT NULL DEFAULT 'IN' CHECK (direction IN ('IN', 'OUT')),
  raw_name     VARCHAR(180) NOT NULL DEFAULT '',
  raw_dep      VARCHAR(180) NOT NULL DEFAULT '',
  source_file  VARCHAR(255) NOT NULL DEFAULT '',
  imported_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(sap_id, punch_at, direction)
);

CREATE INDEX IF NOT EXISTS idx_pg_bio_punches_date_sap ON nurse_biometric_punches (punch_date, sap_id);
CREATE INDEX IF NOT EXISTS idx_pg_bio_punches_sap_at ON nurse_biometric_punches (sap_id, punch_at);

-- 19. การรับรองเวลา/อนุมัติหรือสั่งหักค่าตอบแทนรายกะโดยหัวหน้าหอผู้ป่วย (Attendance & Pay Verification)
CREATE TABLE IF NOT EXISTS nurse_attendance_verifications (
  verify_id        BIGSERIAL PRIMARY KEY,
  unit_id          VARCHAR(40) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
  staff_id         VARCHAR(40) NOT NULL REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
  work_date        DATE NOT NULL,
  shift_code       VARCHAR(20) NOT NULL,
  decision         VARCHAR(32) NOT NULL DEFAULT 'APPROVE_FULL' CHECK (decision IN ('APPROVE_FULL', 'ENFORCE_DEDUCTION', 'DEDUCT_100')),
  manual_check_in  VARCHAR(32) NOT NULL DEFAULT '',
  manual_check_out VARCHAR(32) NOT NULL DEFAULT '',
  reason           TEXT NOT NULL DEFAULT '',
  verified_by      VARCHAR(140) NOT NULL DEFAULT '',
  verified_role    VARCHAR(40) NOT NULL DEFAULT '',
  verified_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(staff_id, work_date, shift_code)
);

CREATE INDEX IF NOT EXISTS idx_pg_att_verify_unit_date ON nurse_attendance_verifications (unit_id, work_date);
