-- =============================================================================
-- Smart Nurse Roster (RN & PN | 12-Hour D/N Shift) - PostgreSQL Enterprise Schema
-- สำหรับกรณีนำระบบไปติดตั้งเชื่อมต่อฐานข้อมูล PostgreSQL บนเซิร์ฟเวอร์โรงพยาบาล
-- =============================================================================

CREATE TABLE IF NOT EXISTS m_nursing_units (
    unit_id VARCHAR(50) PRIMARY KEY,
    unit_code VARCHAR(30) NOT NULL UNIQUE,
    unit_name VARCHAR(150) NOT NULL,
    unit_type VARCHAR(20) NOT NULL CHECK (unit_type IN ('WARD', 'ICU', 'ER', 'OPD')),
    bed_or_room_count INT NOT NULL DEFAULT 20,
    zones_list JSONB NOT NULL DEFAULT '[]'::jsonb,
    min_rn_day INT NOT NULL DEFAULT 7,
    max_rn_day INT NOT NULL DEFAULT 8,
    min_pn_day INT NOT NULL DEFAULT 4,
    max_pn_day INT NOT NULL DEFAULT 4,
    min_rn_night INT NOT NULL DEFAULT 6,
    max_rn_night INT NOT NULL DEFAULT 6,
    min_pn_night INT NOT NULL DEFAULT 4,
    max_pn_night INT NOT NULL DEFAULT 4,
    quota_total_day INT NOT NULL DEFAULT 12,
    quota_total_night INT NOT NULL DEFAULT 10,
    max_consecutive_shifts INT NOT NULL DEFAULT 4,
    max_consecutive_off_days INT NOT NULL DEFAULT 9,
    default_off_quota INT NOT NULL DEFAULT 15,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS nurse_shift_definitions (
    shift_code VARCHAR(15) PRIMARY KEY,
    shift_name_th VARCHAR(100) NOT NULL,
    shift_category VARCHAR(20) NOT NULL CHECK (shift_category IN ('WORK', 'OFF', 'LEAVE')),
    start_time TIME,
    end_time TIME,
    is_overnight BOOLEAN NOT NULL DEFAULT FALSE,
    hours_count NUMERIC(4,1) NOT NULL DEFAULT 12.0,
    rn_allowance_rate NUMERIC(10,2) NOT NULL DEFAULT 0,
    pn_allowance_rate NUMERIC(10,2) NOT NULL DEFAULT 0,
    rn_ot_rate NUMERIC(10,2) NOT NULL DEFAULT 0,
    pn_ot_rate NUMERIC(10,2) NOT NULL DEFAULT 0,
    badge_color VARCHAR(20) NOT NULL DEFAULT '#0284c7'
);

CREATE TABLE IF NOT EXISTS m_nursing_staff (
    staff_id VARCHAR(50) PRIMARY KEY,
    employee_code VARCHAR(50) NOT NULL UNIQUE,
    prefix VARCHAR(30) NOT NULL,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    staff_type VARCHAR(10) NOT NULL CHECK (staff_type IN ('RN', 'PN')),
    clinical_ladder VARCHAR(20) NOT NULL DEFAULT 'N1',
    license_no VARCHAR(50),
    license_expiry_date DATE,
    primary_unit_id VARCHAR(50) NOT NULL REFERENCES m_nursing_units(unit_id),
    phone VARCHAR(30),
    skills JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_in_charge BOOLEAN NOT NULL DEFAULT FALSE,
    is_float_pool BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ON_LEAVE', 'INACTIVE')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS nurse_roster_schedules (
    roster_id BIGSERIAL PRIMARY KEY,
    unit_id VARCHAR(50) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
    staff_id VARCHAR(50) NOT NULL REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
    work_date DATE NOT NULL,
    shift_code VARCHAR(15) NOT NULL REFERENCES nurse_shift_definitions(shift_code),
    shift_start_at TIMESTAMPTZ,
    shift_end_at TIMESTAMPTZ,
    duty_role VARCHAR(30) NOT NULL DEFAULT 'BEDSIDE'
        CHECK (duty_role IN ('IN_CHARGE', 'TEAM_LEAD', 'BEDSIDE', 'TRIAGE', 'ROOM_ASSIST', 'FLOAT', 'NONE')),
    assigned_zone VARCHAR(120) DEFAULT '',
    is_overtime BOOLEAN NOT NULL DEFAULT FALSE,
    roster_status VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
        CHECK (roster_status IN ('DRAFT', 'PUBLISHED', 'SWAPPED')),
    note TEXT DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_nurse_roster_staff_date UNIQUE (staff_id, work_date)
);

CREATE INDEX IF NOT EXISTS idx_nurse_roster_unit_date ON nurse_roster_schedules(unit_id, work_date);
CREATE INDEX IF NOT EXISTS idx_nurse_roster_window ON nurse_roster_schedules(shift_start_at, shift_end_at);

CREATE TABLE IF NOT EXISTS nurse_shift_swap_requests (
    swap_id VARCHAR(50) PRIMARY KEY,
    unit_id VARCHAR(50) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
    request_type VARCHAR(20) NOT NULL CHECK (request_type IN ('SWAP', 'PRE_OFF_REQUEST', 'SHIFT_BOOKING')),
    requester_staff_id VARCHAR(50) NOT NULL REFERENCES m_nursing_staff(staff_id),
    requester_date DATE NOT NULL,
    requester_end_date DATE,
    requester_shift_code VARCHAR(15) NOT NULL,
    target_staff_id VARCHAR(50) REFERENCES m_nursing_staff(staff_id),
    target_date DATE,
    target_shift_code VARCHAR(15),
    reason TEXT NOT NULL,
    status VARCHAR(25) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    reviewed_by VARCHAR(100),
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS nurse_monthly_off_quotas (
    staff_id VARCHAR(50) NOT NULL REFERENCES m_nursing_staff(staff_id) ON DELETE CASCADE,
    month_str VARCHAR(7) NOT NULL,
    off_quota INT NOT NULL DEFAULT 15,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (staff_id, month_str)
);

CREATE TABLE IF NOT EXISTS nurse_daily_shift_quotas (
    unit_id VARCHAR(50) NOT NULL REFERENCES m_nursing_units(unit_id) ON DELETE CASCADE,
    work_date DATE NOT NULL,
    min_rn_day INT,
    max_rn_day INT,
    min_pn_day INT,
    max_pn_day INT,
    min_rn_night INT,
    max_rn_night INT,
    min_pn_night INT,
    max_pn_night INT,
    quota_total_day INT,
    quota_total_night INT,
    max_rn_off_override INT,
    max_pn_off_override INT,
    max_off_override INT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (unit_id, work_date)
);

CREATE TABLE IF NOT EXISTS m_thai_holidays (
    holiday_date DATE PRIMARY KEY,
    holiday_name_th VARCHAR(200) NOT NULL,
    holiday_type VARCHAR(30) NOT NULL DEFAULT 'PUBLIC'
        CHECK (holiday_type IN ('PUBLIC', 'SUBSTITUTE', 'SPECIAL')),
    source VARCHAR(30) NOT NULL DEFAULT 'SEED',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS nurse_roster_audit_logs (
    log_id BIGSERIAL PRIMARY KEY,
    action VARCHAR(50) NOT NULL,
    actor VARCHAR(100) NOT NULL DEFAULT 'HEAD_NURSE',
    unit_id VARCHAR(50),
    detail TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
