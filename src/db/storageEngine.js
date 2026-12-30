/**
 * Portable Dual-Mode Storage Engine (Built-in Node SQLite + Atomic JSON Fallback)
 * - ไม่ต้องคอมไพล์ C++ (node-gyp) เวลาคัดลอกไปลงเครื่องอื่น
 * - รองรับ Node.js v22.5+/v24+ (node:sqlite) อัตโนมัติ และสลับเป็น JSON Store อัตโนมัติบน Node 18/20
 * - รองรับระบบโควตาการหยุดรายเดือน (ปรับเพิ่ม/ลด +/- ได้รายคนและรายแผนก) + เพดานหยุดต่อเนื่องสูงสุด (9 วัน)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SHIFT_DEFINITIONS, INITIAL_UNITS, INITIAL_STAFF } = require('./seedData');
const { INITIAL_THAI_HOLIDAYS } = require('./thaiHolidaysSeed');
const {
  LOCKED_SHIFT_CODES,
  REQUEST_TYPES,
  DUTY_ROLE_LABELS,
  SETTING_KEYS,
  SYSTEM_DEFAULTS,
  RULES,
  getDefaultLadderForStaffType,
  normalizeThaiPrefix,
  normalizeClinicalLadderCode,
  sanitizeShiftHeadcountPolicy,
  clampMaxConsecutiveOffDays,
  syncShiftCodeSets,
  getRequestIdPrefix
} = require('../config/rosterPolicy');
const { PostgresAdapter } = require('./postgresAdapter');

function hashPin(rawPin) {
  const plain = String(rawPin ?? '').trim();
  if (!plain) return '';
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPinHash(rawPin, storedHash) {
  const plain = String(rawPin ?? '').trim();
  const hash = String(storedHash ?? '').trim();
  if (!plain || !hash) return false;
  const parts = hash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const derived = crypto.scryptSync(plain, parts[1], 32);
    const expected = Buffer.from(parts[2], 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch (e) {
    return false;
  }
}

function computeShiftWindow(workDate, shiftDef, customStart = '', customEnd = '') {
  const hmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  const cStart = String(customStart || '').trim();
  const cEnd = String(customEnd || '').trim();
  if (hmRe.test(cStart) && hmRe.test(cEnd)) {
    const startAt = `${workDate}T${cStart}:00+07:00`;
    if (cEnd > cStart) {
      return { startAt, endAt: `${workDate}T${cEnd}:00+07:00` };
    }
    const [y, m, d] = workDate.split('-').map(Number);
    const nextIso = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    return { startAt, endAt: `${nextIso}T${cEnd}:00+07:00` };
  }
  if (!shiftDef || shiftDef.shift_category !== 'WORK' || !shiftDef.start_time || !shiftDef.end_time) {
    return { startAt: null, endAt: null };
  }
  const startAt = `${workDate}T${shiftDef.start_time}:00+07:00`;
  if (!shiftDef.is_overnight) {
    return { startAt, endAt: `${workDate}T${shiftDef.end_time}:00+07:00` };
  }
  const [y, m, d] = workDate.split('-').map(Number);
  const nextDateObj = new Date(Date.UTC(y, m - 1, d + 1));
  const nextIso = nextDateObj.toISOString().slice(0, 10);
  return { startAt, endAt: `${nextIso}T${shiftDef.end_time}:00+07:00` };
}

class StorageEngine {
  constructor(options = {}) {
    this.dataDir = options.dataDir || path.resolve(__dirname, '../../data');
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }

    this.requestedMode = String(options.mode || process.env.DB_MODE || 'auto').trim().toLowerCase();
    const envSeed = String(process.env.SEED_DEMO_DATA || 'false').toLowerCase();
    this.seedDemoData = options.seedDemoData !== undefined
      ? Boolean(options.seedDemoData)
      : (envSeed === 'true' || envSeed === '1');
    this._rawOptions = options;
    this.driverName = 'json';
    this.sqliteDb = null;
    this.pgAdapter = null;
    this.jsonFilePath = path.join(this.dataDir, 'nurse_roster_db.json');
    this.sqliteFilePath = path.join(this.dataDir, 'nurse_roster.sqlite');
    this.mem = null;

    this._init();
  }

  _shouldUsePostgres() {
    const opts = this._rawOptions || {};
    if (this.requestedMode === 'postgres' || this.requestedMode === 'postgresql' || this.requestedMode === 'pg') {
      return true;
    }
    if (opts.pgPool || opts.pgOptions || opts.connectionString) {
      return true;
    }
    if (this.requestedMode === 'auto' && (opts.allowAutoPostgres || !opts.dataDir) && !opts.disableAutoPostgres) {
      const hasEnvPg = Boolean(
        (process.env.DATABASE_URL && String(process.env.DATABASE_URL).trim()) ||
        (process.env.PGHOST && String(process.env.PGHOST).trim())
      );
      return hasEnvPg;
    }
    return false;
  }

  _init() {
    if (this._shouldUsePostgres()) {
      const opts = this._rawOptions || {};
      this.driverName = 'postgres';
      this.pgAdapter = new PostgresAdapter({
        ...(opts.pgOptions || {}),
        pool: opts.pgPool || opts.pgOptions?.pool || null,
        connectionString: opts.connectionString || opts.pgOptions?.connectionString
      });
      this._initJsonStore({ skipDiskIo: true });
      return;
    }

    if (this.requestedMode !== 'json') {
      try {
        const sqlite = require('node:sqlite');
        if (sqlite && sqlite.DatabaseSync) {
          this.sqliteDb = new sqlite.DatabaseSync(this.sqliteFilePath);
          this.driverName = 'node:sqlite';
          this._initSqliteTables();
          return;
        }
      } catch (err) {
        try { if (this.sqliteDb) this.sqliteDb.close(); } catch (e) {}
        this.sqliteDb = null;
      }
    }

    this.driverName = 'json-file';
    this._initJsonStore({ skipDiskIo: false });
  }

  _initSqliteTables() {
    this.sqliteDb.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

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

      CREATE TABLE IF NOT EXISTS m_system_settings (
        setting_key TEXT PRIMARY KEY,
        setting_value TEXT NOT NULL,
        description_th TEXT DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS m_nursing_skills (
        skill_id INTEGER PRIMARY KEY AUTOINCREMENT,
        staff_type TEXT NOT NULL,
        skill_name TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        UNIQUE(staff_type, skill_name)
      );

      CREATE TABLE IF NOT EXISTS nurse_monthly_off_quotas (
        staff_id TEXT NOT NULL,
        month_str TEXT NOT NULL,
        off_quota INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (staff_id, month_str)
      );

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

      CREATE INDEX IF NOT EXISTS idx_roster_unit_date ON nurse_roster_schedules(unit_id, work_date);
      CREATE INDEX IF NOT EXISTS idx_roster_staff_date ON nurse_roster_schedules(staff_id, work_date);
      CREATE INDEX IF NOT EXISTS idx_staff_sap_id ON m_nursing_staff(sap_id);
      CREATE INDEX IF NOT EXISTS idx_swaps_unit_status_created ON nurse_shift_swap_requests(unit_id, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_swaps_requester_date ON nurse_shift_swap_requests(requester_staff_id, requester_date);
      CREATE INDEX IF NOT EXISTS idx_audit_unit_logid ON nurse_roster_audit_logs(unit_id, log_id DESC);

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

      CREATE TABLE IF NOT EXISTS m_thai_holidays (
        holiday_date TEXT PRIMARY KEY,
        holiday_name_th TEXT NOT NULL,
        holiday_type TEXT NOT NULL DEFAULT 'PUBLIC',
        source TEXT NOT NULL DEFAULT 'SEED',
        is_active INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS nurse_roster_audit_logs (
        log_id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        unit_id TEXT,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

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
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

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

      CREATE INDEX IF NOT EXISTS idx_sessions_staff ON sys_sessions(staff_id, expires_at);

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

      CREATE INDEX IF NOT EXISTS idx_attendance_unit_date ON nurse_attendance_logs(unit_id, work_date);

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

      CREATE INDEX IF NOT EXISTS idx_bio_punches_date_sap ON nurse_biometric_punches(punch_date, sap_id);
      CREATE INDEX IF NOT EXISTS idx_bio_punches_sap_at ON nurse_biometric_punches(sap_id, punch_at);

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

      CREATE INDEX IF NOT EXISTS idx_att_verify_unit_date ON nurse_attendance_verifications(unit_id, work_date);
      CREATE INDEX IF NOT EXISTS idx_att_verify_staff_date ON nurse_attendance_verifications(staff_id, work_date);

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

      CREATE INDEX IF NOT EXISTS idx_sbar_unit_date ON nurse_shift_handover_sbar(unit_id, work_date);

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

      CREATE INDEX IF NOT EXISTS idx_payroll_snap_unit_month ON nurse_payroll_monthly_snapshots(unit_id, month_str);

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

      CREATE INDEX IF NOT EXISTS idx_outbox_status_sched ON notification_outbox(status, scheduled_at);

      CREATE TABLE IF NOT EXISTS m_unit_staff_assignments (
        unit_id TEXT NOT NULL,
        staff_id TEXT NOT NULL,
        assigned_at TEXT NOT NULL,
        PRIMARY KEY (unit_id, staff_id)
      );

      -- Phase 3: 1NF Normalized Junction Tables (Dual-Write คู่กับ JSON เดิมเพื่อ Zero-Regression)
      CREATE TABLE IF NOT EXISTS m_staff_skills (
        staff_id TEXT NOT NULL,
        staff_type TEXT NOT NULL,
        skill_name TEXT NOT NULL,
        assigned_at TEXT NOT NULL,
        PRIMARY KEY (staff_id, staff_type, skill_name)
      );

      CREATE INDEX IF NOT EXISTS idx_staff_skills_lookup ON m_staff_skills(staff_type, skill_name, staff_id);

      CREATE TABLE IF NOT EXISTS sys_user_unit_scopes (
        auth_id TEXT NOT NULL,
        unit_id TEXT NOT NULL,
        granted_at TEXT NOT NULL,
        PRIMARY KEY (auth_id, unit_id)
      );

      CREATE INDEX IF NOT EXISTS idx_user_unit_scopes_unit ON sys_user_unit_scopes(unit_id, auth_id);
    `);

    // Safe migration for existing SQLite databases
    const safeAlter = (sql) => {
      try {
        this.sqliteDb.exec(sql);
      } catch (e) {
        if (!/duplicate column name/i.test(String(e?.message || ''))) {
          console.warn('[SQLite Migration Warning]', e?.message || e);
        }
      }
    };
    safeAlter('ALTER TABLE m_nursing_units ADD COLUMN max_consecutive_off_days INTEGER NOT NULL DEFAULT 9');
    safeAlter('ALTER TABLE m_nursing_units ADD COLUMN default_off_quota INTEGER NOT NULL DEFAULT 15');
    safeAlter('ALTER TABLE m_nursing_units ADD COLUMN max_rn_day INTEGER');
    safeAlter('ALTER TABLE m_nursing_units ADD COLUMN max_pn_day INTEGER');
    safeAlter('ALTER TABLE m_nursing_units ADD COLUMN max_rn_night INTEGER');
    safeAlter('ALTER TABLE m_nursing_units ADD COLUMN max_pn_night INTEGER');
    safeAlter('ALTER TABLE m_nursing_units ADD COLUMN quota_total_day INTEGER');
    safeAlter('ALTER TABLE m_nursing_units ADD COLUMN quota_total_night INTEGER');
    const staffCols = this.sqliteDb.prepare('PRAGMA table_info(m_nursing_staff)').all().map(c => c.name);
    if (!staffCols.includes('is_in_charge')) {
      safeAlter('ALTER TABLE m_nursing_staff ADD COLUMN is_in_charge INTEGER NOT NULL DEFAULT 0');
    }
    safeAlter('ALTER TABLE m_nursing_staff ADD COLUMN base_off_quota INTEGER');
    safeAlter("ALTER TABLE m_nursing_staff ADD COLUMN pin_hash TEXT DEFAULT ''");
    safeAlter("ALTER TABLE m_nursing_staff ADD COLUMN system_role TEXT NOT NULL DEFAULT 'NURSE'");
    safeAlter("ALTER TABLE m_nursing_staff ADD COLUMN sap_id TEXT DEFAULT ''");
    safeAlter("ALTER TABLE m_nursing_staff ADD COLUMN nickname TEXT DEFAULT ''");
    safeAlter("ALTER TABLE sys_users_auth ADD COLUMN display_name TEXT DEFAULT ''");
    safeAlter("ALTER TABLE sys_users_auth ADD COLUMN sap_id TEXT DEFAULT ''");
    safeAlter('ALTER TABLE nurse_shift_swap_requests ADD COLUMN requester_end_date TEXT');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN min_rn_day INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_rn_day INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN min_pn_day INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_pn_day INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN min_rn_night INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_rn_night INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN min_pn_night INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_pn_night INTEGER');
    safeAlter("ALTER TABLE nurse_shift_definitions ADD COLUMN sub_label TEXT DEFAULT ''");
    safeAlter('ALTER TABLE nurse_shift_definitions ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 10');
    safeAlter('ALTER TABLE nurse_shift_definitions ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1');
    safeAlter('ALTER TABLE nurse_shift_definitions ADD COLUMN is_system_locked INTEGER NOT NULL DEFAULT 0');
    safeAlter('ALTER TABLE nurse_shift_definitions ADD COLUMN rn_meal_rate REAL NOT NULL DEFAULT 0');
    safeAlter('ALTER TABLE nurse_shift_definitions ADD COLUMN pn_meal_rate REAL NOT NULL DEFAULT 0');
    safeAlter('ALTER TABLE m_nursing_staff ADD COLUMN meal_group_id TEXT DEFAULT NULL');
    safeAlter('ALTER TABLE m_nursing_staff ADD COLUMN count_in_shift_quota INTEGER DEFAULT NULL');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_rn_off_override INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_pn_off_override INTEGER');
    safeAlter("ALTER TABLE nurse_roster_schedules ADD COLUMN badge_color TEXT DEFAULT ''");
    safeAlter("ALTER TABLE nurse_roster_schedules ADD COLUMN custom_start_time TEXT DEFAULT ''");
    safeAlter("ALTER TABLE nurse_roster_schedules ADD COLUMN custom_end_time TEXT DEFAULT ''");
    safeAlter('ALTER TABLE nurse_roster_schedules ADD COLUMN is_adhoc INTEGER NOT NULL DEFAULT 0');
    safeAlter('ALTER TABLE nurse_roster_schedules ADD COLUMN ot_in_quota INTEGER NOT NULL DEFAULT 0');
    if (staffCols.includes('seniority_level')) {
      safeAlter('ALTER TABLE m_nursing_staff DROP COLUMN seniority_level');
    }

    // Idempotent Migration: แปลงรหัส clinical_ladder เดิม (N4/N3/N2/N1/PN2/PN1/PN0) เข้าสู่ 7 ระดับมาตรฐาน SSOT (HEAD, SR_RN, RN, NEW_RN, SR_PN, PN, NEW_PN)
    safeAlter("UPDATE m_nursing_staff SET clinical_ladder = 'SR_RN' WHERE staff_type = 'RN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('N4', 'N3', 'RN4', 'RN3')");
    safeAlter("UPDATE m_nursing_staff SET clinical_ladder = 'RN' WHERE staff_type = 'RN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('N2', 'RN2', 'PN2', 'PN1', 'SR_PN', 'PN', 'NEW_PN', 'PN0', '')");
    safeAlter("UPDATE m_nursing_staff SET clinical_ladder = 'NEW_RN' WHERE staff_type = 'RN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('N1', 'RN1')");
    safeAlter("UPDATE m_nursing_staff SET clinical_ladder = 'SR_PN' WHERE staff_type = 'PN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('PN2')");
    safeAlter("UPDATE m_nursing_staff SET clinical_ladder = 'PN' WHERE staff_type = 'PN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('PN1', 'HEAD', 'N4', 'N3', 'N2', 'N1', 'SR_RN', 'RN', 'NEW_RN', '')");
    safeAlter("UPDATE m_nursing_staff SET clinical_ladder = 'NEW_PN' WHERE staff_type = 'PN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('PN0')");
    // Idempotent Migration: แปลงคำนำหน้า "นางสาว" เป็น "น.ส." ทั้งระบบ (SSOT)
    safeAlter("UPDATE m_nursing_staff SET prefix = 'น.ส.' WHERE TRIM(COALESCE(prefix, '')) IN ('นางสาว', 'นางสาว.', 'น.ส')");
    safeAlter("UPDATE sys_users_auth SET display_name = 'น.ส.' || SUBSTR(display_name, 7) WHERE display_name LIKE 'นางสาว%'");
    try {
      const hcRow = this.sqliteDb.prepare('SELECT setting_value FROM m_system_settings WHERE setting_key = ?').get(SETTING_KEYS.SHIFT_HEADCOUNT_POLICY);
      if (hcRow && hcRow.setting_value) {
        const parsedHc = JSON.parse(hcRow.setting_value);
        const normHc = sanitizeShiftHeadcountPolicy(parsedHc);
        const normStr = JSON.stringify(normHc);
        if (normStr !== hcRow.setting_value) {
          this.sqliteDb.prepare('UPDATE m_system_settings SET setting_value = ?, updated_at = ? WHERE setting_key = ?')
            .run(normStr, new Date().toISOString(), SETTING_KEYS.SHIFT_HEADCOUNT_POLICY);
        }
      }
    } catch (e) {}

    const assignCount = this.sqliteDb.prepare('SELECT COUNT(*) AS c FROM m_unit_staff_assignments').get().c;
    if (assignCount === 0) {
      const legacyStaffRows = this.sqliteDb.prepare(`
        SELECT s.staff_id, s.primary_unit_id
        FROM m_nursing_staff s
        INNER JOIN m_nursing_units u ON u.unit_id = s.primary_unit_id
        WHERE s.primary_unit_id IS NOT NULL AND TRIM(s.primary_unit_id) != ''
      `).all();
      if (legacyStaffRows.length > 0) {
        const nowBackfill = new Date().toISOString();
        const insAssign = this.sqliteDb.prepare('INSERT OR IGNORE INTO m_unit_staff_assignments (unit_id, staff_id, assigned_at) VALUES (?, ?, ?)');
        for (const r of legacyStaffRows) {
          insAssign.run(r.primary_unit_id, r.staff_id, nowBackfill);
        }
      }
    }

    const countShifts = this.sqliteDb.prepare('SELECT COUNT(*) AS c FROM nurse_shift_definitions').get().c;
    if (countShifts === 0) {
      const ins = this.sqliteDb.prepare(`
        INSERT INTO nurse_shift_definitions (
          shift_code, shift_name_th, short_label, sub_label, shift_category, start_time, end_time,
          is_overnight, hours_count, rn_allowance_rate, pn_allowance_rate, rn_ot_rate, pn_ot_rate,
          rn_meal_rate, pn_meal_rate,
          badge_color, sort_order, is_active, is_system_locked
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of SHIFT_DEFINITIONS) {
        ins.run(
          s.shift_code, s.shift_name_th, s.short_label, s.sub_label || '', s.shift_category, s.start_time, s.end_time,
          s.is_overnight ? 1 : 0, s.hours_count, s.rn_allowance_rate, s.pn_allowance_rate, s.rn_ot_rate, s.pn_ot_rate,
          Number(s.rn_meal_rate ?? 0), Number(s.pn_meal_rate ?? 0),
          s.badge_color, Number(s.sort_order ?? 10), s.is_active === false ? 0 : 1, s.is_system_locked ? 1 : 0
        );
      }
    } else {
      // ย้ายรหัสเดิม VAC -> V ให้ฐานข้อมูลที่มีอยู่แล้ว (เฉพาะกรณีที่ยังไม่มี V)
      const hasVacDef = this.sqliteDb.prepare("SELECT COUNT(*) AS c FROM nurse_shift_definitions WHERE shift_code = 'VAC'").get().c > 0;
      const hasVDef = this.sqliteDb.prepare("SELECT COUNT(*) AS c FROM nurse_shift_definitions WHERE shift_code = 'V'").get().c > 0;
      if (hasVacDef && !hasVDef) {
        this.sqliteDb.prepare(`
          UPDATE nurse_shift_definitions
          SET shift_code = 'V',
              short_label = CASE WHEN short_label = 'VAC' THEN 'V' ELSE short_label END
          WHERE shift_code = 'VAC'
        `).run();
      } else if (hasVacDef && hasVDef) {
        this.sqliteDb.prepare("DELETE FROM nurse_shift_definitions WHERE shift_code = 'VAC'").run();
      }
      this.sqliteDb.prepare("UPDATE nurse_roster_schedules SET shift_code = 'V' WHERE shift_code = 'VAC'").run();
      this.sqliteDb.prepare("UPDATE nurse_shift_swap_requests SET requester_shift_code = 'V' WHERE requester_shift_code = 'VAC'").run();
      this.sqliteDb.prepare("UPDATE nurse_shift_swap_requests SET target_shift_code = 'V' WHERE target_shift_code = 'VAC'").run();
      this.sqliteDb.prepare("UPDATE nurse_attendance_logs SET shift_code = 'V' WHERE shift_code = 'VAC'").run();

      // Backfill sub_label, sort_order, is_system_locked สำหรับฐานข้อมูลเดิมที่ยังไม่มีค่า
      for (const s of SHIFT_DEFINITIONS) {
        this.sqliteDb.prepare(`
          UPDATE nurse_shift_definitions
          SET sub_label = CASE WHEN sub_label IS NULL OR sub_label = '' THEN ? ELSE sub_label END,
              short_label = CASE WHEN shift_code = 'D' AND short_label = 'D' THEN 'เวร D' WHEN shift_code = 'N' AND short_label = 'N' THEN 'เวร N' ELSE short_label END,
              sort_order = CASE WHEN sort_order = 10 THEN ? ELSE sort_order END,
              is_system_locked = CASE WHEN shift_code IN ('D', 'N', 'OFF') THEN 1 ELSE is_system_locked END
          WHERE shift_code = ?
        `).run(s.sub_label || '', Number(s.sort_order ?? 10), s.shift_code);
      }
    }
    syncShiftCodeSets(this.getShifts({ includeInactive: true }));

    const defComp = SYSTEM_DEFAULTS.DEFAULT_COMPENSATION_POLICY;
    const defaultSettings = [
      ['hospital_name', process.env.HOSPITAL_NAME || SYSTEM_DEFAULTS.HOSPITAL_NAME, 'ชื่อสถานพยาบาล / ฝ่ายการพยาบาล'],
      ['clear_roster_password_hash', hashPin(process.env.CLEAR_ROSTER_PASSWORD || SYSTEM_DEFAULTS.CLEAR_ROSTER_DEFAULT_PIN), 'รหัสผ่านกลางสำหรับล้างตารางและผู้ดูแลระบบ (เข้ารหัส scrypt)'],
      [SETTING_KEYS.ADVANCE_BOOKING_LIMIT_ENABLED, '1', 'เปิดใช้งานกฎจำกัดการจองและจัดตารางเวรล่วงหน้า (1=เปิด, 0=ปิด)'],
      [SETTING_KEYS.ADVANCE_BOOKING_MAX_MONTHS, String(RULES.ADVANCE_BOOKING_MAX_MONTHS), 'จำนวนเดือนสูงสุดที่อนุญาตให้จองเวรล่วงหน้า'],
      [SETTING_KEYS.BOOKING_OPEN_DAY, String(SYSTEM_DEFAULTS.BOOKING_OPEN_DAY), 'วันที่เปิดรอบการจองเดือนใหม่'],
      [SETTING_KEYS.BOOKING_OPEN_HOUR, String(RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI), 'ชั่วโมงที่เปิดรอบการจองเดือนใหม่ (เวลาไทย)'],
      ['comp_rn_in_charge_rate', String(defComp.rn_in_charge_rate), 'ค่าหัวหน้าเวร (In-Charge) สำหรับ RN ต่อเวรติดดาว (บาท/เวร)'],
      ['comp_pn_in_charge_rate', String(defComp.pn_in_charge_rate), 'ค่าหัวหน้าเวร (In-Charge) สำหรับ PN ต่อเวร (บาท/เวร)'],
      ['comp_ot_stack_allowance', defComp.ot_stack_shift_allowance ? '1' : '0', 'บวกค่าผลัดซ้ำเมื่อขึ้นเวร OT (1=บวกค่าผลัด+OT แบบ Excel รพ., 0=ใช้เรต OT รวม)'],
      ['comp_holiday_pay_mode', defComp.holiday_pay_mode, 'วิธีคิดค่าเวรวันหยุดนักขัตฤกษ์ (AUTO_HOLIDAY_OT หรือ EXPLICIT_OT_ONLY)'],
      ['comp_ot_calc_mode', defComp.ot_calc_mode || 'SHIFT_FLAG', 'วิธีคำนวณเงินล่วงเวลา OT (SHIFT_FLAG=ตามป้ายเวร OT รายกะ, HOURLY_NET_EXCESS=ตามชั่วโมงสุทธิเกินเกณฑ์หลังหักวันลา)'],
      ['comp_std_hours_per_day', String(defComp.std_hours_per_day), 'ชั่วโมงทำงานมาตรฐานต่อวันทำการ (ใช้คำนวณชม.มาตรฐานรายเดือน)']
    ];
    const nowInitIso = new Date().toISOString();
    const insSetting = this.sqliteDb.prepare(`
      INSERT OR IGNORE INTO m_system_settings (setting_key, setting_value, description_th, updated_at)
      VALUES (?, ?, ?, ?)
    `);
    for (const [k, v, desc] of defaultSettings) {
      insSetting.run(k, v, desc, nowInitIso);
    }

    if (this.seedDemoData) {
      const countUnits = this.sqliteDb.prepare('SELECT COUNT(*) AS c FROM m_nursing_units').get().c;
      if (countUnits === 0) {
        for (const u of INITIAL_UNITS) {
          this.upsertUnit(u);
        }
      } else {
        for (const seedUnit of INITIAL_UNITS) {
          const rawUnit = this.sqliteDb.prepare('SELECT * FROM m_nursing_units WHERE unit_id = ?').get(seedUnit.unit_id);
          const rawMaxRnD = (rawUnit && rawUnit.max_rn_day !== null && rawUnit.max_rn_day !== undefined)
            ? Number(rawUnit.max_rn_day)
            : Number(rawUnit?.min_rn_day || 0);
          if (rawUnit && Number(rawUnit.min_rn_day) <= 3 && rawMaxRnD <= 3) {
            this.upsertUnit(seedUnit);
            this.sqliteDb.prepare("DELETE FROM nurse_roster_schedules WHERE unit_id = ? AND roster_status = 'DRAFT'").run(seedUnit.unit_id);
            this.sqliteDb.prepare('DELETE FROM nurse_daily_shift_quotas WHERE unit_id = ? AND (max_rn_day <= 3 OR quota_total_day <= 5)').run(seedUnit.unit_id);
          } else if (rawUnit && Number(rawUnit.max_consecutive_shifts) === 4) {
            this.sqliteDb.prepare('UPDATE m_nursing_units SET max_consecutive_shifts = 6 WHERE unit_id = ?').run(seedUnit.unit_id);
          }
        }
      }

      const existingStaffIds = new Set(
        this.sqliteDb.prepare('SELECT staff_id FROM m_nursing_staff').all().map(r => r.staff_id)
      );
      for (const st of INITIAL_STAFF) {
        if (!existingStaffIds.has(st.staff_id)) {
          this.upsertStaff(st);
        }
      }

      const countHolidays = this.sqliteDb.prepare('SELECT COUNT(*) AS c FROM m_thai_holidays').get().c;
      if (countHolidays === 0) {
        const nowIso = new Date().toISOString();
        const insHol = this.sqliteDb.prepare(`
          INSERT OR IGNORE INTO m_thai_holidays (holiday_date, holiday_name_th, holiday_type, source, is_active, updated_at)
          VALUES (?, ?, ?, ?, 1, ?)
        `);
        for (const h of INITIAL_THAI_HOLIDAYS) {
          insHol.run(h.holiday_date, h.holiday_name_th, h.holiday_type || 'PUBLIC', h.source || 'SEED', nowIso);
        }
      }
    }

    // ประกันให้แต่ละกะ (unit_id, work_date, shift_code) มีผู้ถือดาว IN_CHARGE สูงสุดเพียง 1 คนต่อกะเสมอ
    this.normalizeSingleInChargePerShift();

    // ประกันกลุ่มค่าอาหารมาตรฐานตามไฟล์ Excel รพ. (D=40/N=0, หัวหน้าหน่วย=0) และเติมกลุ่มให้บุคลากรที่ยังว่าง
    this._ensureDefaultMealGroupsAndBackfill();

    // Idempotent SSOT Sync: ลด Drift ระหว่าง m_nursing_staff กับ sys_users_auth (Zero Breaking Changes)
    this._reconcileStaffAuthConsistency();

    // Idempotent 1NF Backfill (Phase 3): เติมตารางเชื่อม m_staff_skills และ sys_user_unit_scopes จาก JSON เดิม
    this._backfillNormalizedJunctionTables();
  }

  _syncStaffSkillsJunction(staffId, staffType, skills = []) {
    const sid = String(staffId || '').trim();
    if (!sid) return;
    const type = String(staffType || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
    const cleanSkills = Array.from(new Set(
      (Array.isArray(skills) ? skills : []).map(x => String(x || '').trim()).filter(Boolean)
    ));
    const nowIso = new Date().toISOString();

    for (const skName of cleanSkills) {
      this.addSkill({ staff_type: type, skill_name: skName });
    }

    if (this.sqliteDb) {
      this.sqliteDb.prepare('DELETE FROM m_staff_skills WHERE staff_id = ?').run(sid);
      const ins = this.sqliteDb.prepare(`
        INSERT OR IGNORE INTO m_staff_skills (staff_id, staff_type, skill_name, assigned_at)
        VALUES (?, ?, ?, ?)
      `);
      for (const skName of cleanSkills) {
        ins.run(sid, type, skName, nowIso);
      }
      return;
    }

    if (!Array.isArray(this.mem.staffSkills)) this.mem.staffSkills = [];
    this.mem.staffSkills = this.mem.staffSkills.filter(r => String(r.staff_id) !== sid);
    for (const skName of cleanSkills) {
      this.mem.staffSkills.push({
        staff_id: sid,
        staff_type: type,
        skill_name: skName,
        assigned_at: nowIso
      });
    }
    this._flushJson();
  }

  _syncUserUnitScopesJunction(authId, scopeArr = []) {
    const aid = String(authId || '').trim();
    if (!aid) return;
    const rawUnits = Array.from(new Set(
      (Array.isArray(scopeArr) ? scopeArr : []).map(x => String(x || '').trim()).filter(Boolean)
    ));
    const nowIso = new Date().toISOString();

    if (this.sqliteDb) {
      const validUnits = new Set(
        this.sqliteDb.prepare('SELECT unit_id FROM m_nursing_units').all().map(u => String(u.unit_id))
      );
      this.sqliteDb.prepare('DELETE FROM sys_user_unit_scopes WHERE auth_id = ?').run(aid);
      const ins = this.sqliteDb.prepare(`
        INSERT OR IGNORE INTO sys_user_unit_scopes (auth_id, unit_id, granted_at)
        VALUES (?, ?, ?)
      `);
      for (const uid of rawUnits) {
        if (validUnits.has(uid)) ins.run(aid, uid, nowIso);
      }
      return;
    }

    const validUnits = new Set((this.mem?.units || []).map(u => String(u.unit_id)));
    if (!Array.isArray(this.mem.userUnitScopes)) this.mem.userUnitScopes = [];
    this.mem.userUnitScopes = this.mem.userUnitScopes.filter(r => String(r.auth_id) !== aid);
    for (const uid of rawUnits) {
      if (validUnits.has(uid)) {
        this.mem.userUnitScopes.push({
          auth_id: aid,
          unit_id: uid,
          granted_at: nowIso
        });
      }
    }
    this._flushJson();
  }

  _backfillNormalizedJunctionTables() {
    if (this.sqliteDb) {
      const staffRows = this.sqliteDb.prepare('SELECT staff_id, staff_type, skills_json FROM m_nursing_staff').all();
      for (const s of staffRows) {
        let skList = [];
        try { skList = JSON.parse(s.skills_json || '[]'); } catch { skList = []; }
        this._syncStaffSkillsJunction(s.staff_id, s.staff_type, skList);
      }
      const authRows = this.sqliteDb.prepare('SELECT auth_id, abac_unit_scope_json FROM sys_users_auth').all();
      for (const a of authRows) {
        let scope = [];
        try { scope = JSON.parse(a.abac_unit_scope_json || '[]'); } catch { scope = []; }
        this._syncUserUnitScopesJunction(a.auth_id, scope);
      }
      return;
    }
    if (!this.mem) return;
    const prevStaffSkillsCount = Array.isArray(this.mem.staffSkills) ? this.mem.staffSkills.length : 0;
    const prevScopesCount = Array.isArray(this.mem.userUnitScopes) ? this.mem.userUnitScopes.length : 0;
    const nextStaffSkills = [];
    const nextScopes = [];
    const nowIso = new Date().toISOString();
    const validUnits = new Set((this.mem.units || []).map(u => String(u.unit_id)));

    for (const s of (this.mem.staff || [])) {
      const type = String(s.staff_type || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
      const skList = Array.isArray(s.skills) ? s.skills : [];
      const seen = new Set();
      for (const rawSk of skList) {
        const skName = String(rawSk || '').trim();
        if (!skName || seen.has(skName.toLowerCase())) continue;
        seen.add(skName.toLowerCase());
        this.addSkill({ staff_type: type, skill_name: skName });
        nextStaffSkills.push({ staff_id: s.staff_id, staff_type: type, skill_name: skName, assigned_at: nowIso });
      }
    }
    for (const a of (this.mem.usersAuth || [])) {
      const scope = Array.isArray(a.abac_unit_scope) ? a.abac_unit_scope : [];
      const seen = new Set();
      for (const rawUid of scope) {
        const uid = String(rawUid || '').trim();
        if (!uid || !validUnits.has(uid) || seen.has(uid)) continue;
        seen.add(uid);
        nextScopes.push({ auth_id: a.auth_id, unit_id: uid, granted_at: nowIso });
      }
    }
    this.mem.staffSkills = nextStaffSkills;
    this.mem.userUnitScopes = nextScopes;
    if (nextStaffSkills.length !== prevStaffSkillsCount || nextScopes.length !== prevScopesCount) {
      this._flushJson();
    }
  }

  getStaffIdsBySkill(staffType, skillName) {
    const type = String(staffType || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
    const name = String(skillName || '').trim();
    if (!name) return [];
    if (this.sqliteDb) {
      return this.sqliteDb.prepare(
        'SELECT staff_id FROM m_staff_skills WHERE staff_type = ? AND LOWER(skill_name) = LOWER(?) ORDER BY staff_id ASC'
      ).all(type, name).map(r => r.staff_id);
    }
    return (this.mem?.staffSkills || [])
      .filter(r => String(r.staff_type || '').toUpperCase() === type && String(r.skill_name || '').toLowerCase() === name.toLowerCase())
      .map(r => r.staff_id)
      .sort();
  }

  getUserScopedUnitIds(authId) {
    const aid = String(authId || '').trim();
    if (!aid) return [];
    if (this.sqliteDb) {
      return this.sqliteDb.prepare(
        'SELECT unit_id FROM sys_user_unit_scopes WHERE auth_id = ? ORDER BY unit_id ASC'
      ).all(aid).map(r => r.unit_id);
    }
    return (this.mem?.userUnitScopes || [])
      .filter(r => String(r.auth_id) === aid)
      .map(r => r.unit_id)
      .sort();
  }

  /**
   * Idempotent SSOT Sync (Phase 1):
   * - m_nursing_staff เป็น SSOT ของ sap_id และ status ('ACTIVE'/'INACTIVE')
   * - sys_users_auth เป็น SSOT ของ pin_hash และ rbac_role
   * ซิงก์เฉพาะจุดที่ข้อมูลไม่ตรงกันโดยไม่ลบคอลัมน์เดิม (Backward Compatible 100%)
   */
  _reconcileStaffAuthConsistency() {
    if (!this.sqliteDb) return 0;
    const nowIso = new Date().toISOString();
    let changed = 0;

    try {
      const r1 = this.sqliteDb.prepare(`
        UPDATE sys_users_auth
        SET sap_id = (SELECT s.sap_id FROM m_nursing_staff s WHERE s.staff_id = sys_users_auth.staff_id),
            updated_at = ?
        WHERE staff_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM m_nursing_staff s
            WHERE s.staff_id = sys_users_auth.staff_id
              AND COALESCE(s.sap_id, '') != ''
              AND COALESCE(sys_users_auth.sap_id, '') != s.sap_id
          )
      `).run(nowIso);
      changed += Number(r1?.changes || 0);

      const r2 = this.sqliteDb.prepare(`
        UPDATE m_nursing_staff
        SET system_role = (SELECT UPPER(a.rbac_role) FROM sys_users_auth a WHERE a.staff_id = m_nursing_staff.staff_id)
        WHERE EXISTS (
          SELECT 1 FROM sys_users_auth a
          WHERE a.staff_id = m_nursing_staff.staff_id
            AND COALESCE(a.rbac_role, '') != ''
            AND UPPER(COALESCE(m_nursing_staff.system_role, '')) != UPPER(a.rbac_role)
        )
      `).run();
      changed += Number(r2?.changes || 0);

      const r3 = this.sqliteDb.prepare(`
        UPDATE m_nursing_staff
        SET pin_hash = (SELECT a.pin_hash FROM sys_users_auth a WHERE a.staff_id = m_nursing_staff.staff_id)
        WHERE EXISTS (
          SELECT 1 FROM sys_users_auth a
          WHERE a.staff_id = m_nursing_staff.staff_id
            AND COALESCE(a.pin_hash, '') != ''
            AND COALESCE(m_nursing_staff.pin_hash, '') != a.pin_hash
        )
      `).run();
      changed += Number(r3?.changes || 0);

      const r4 = this.sqliteDb.prepare(`
        UPDATE sys_users_auth
        SET is_active = CASE WHEN (SELECT s.status FROM m_nursing_staff s WHERE s.staff_id = sys_users_auth.staff_id) = 'ACTIVE' THEN 1 ELSE 0 END,
            updated_at = ?
        WHERE staff_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM m_nursing_staff s
            WHERE s.staff_id = sys_users_auth.staff_id
              AND sys_users_auth.is_active != CASE WHEN s.status = 'ACTIVE' THEN 1 ELSE 0 END
          )
      `).run(nowIso);
      changed += Number(r4?.changes || 0);
    } catch (e) {
      console.warn('[SQLite Auth-Staff Sync Warning]', e?.message || e);
    }
    return changed;
  }

  _initJsonStore({ skipDiskIo = false } = {}) {
    if (!skipDiskIo && fs.existsSync(this.jsonFilePath)) {
      try {
        this.mem = JSON.parse(fs.readFileSync(this.jsonFilePath, 'utf8'));
      } catch (e) {
        this.mem = null;
      }
    }
    const nowIso = new Date().toISOString();
    const defComp = SYSTEM_DEFAULTS.DEFAULT_COMPENSATION_POLICY;
    const defaultSettingsObj = {
      hospital_name: { value: process.env.HOSPITAL_NAME || SYSTEM_DEFAULTS.HOSPITAL_NAME, description_th: 'ชื่อสถานพยาบาล / ฝ่ายการพยาบาล', updated_at: nowIso },
      clear_roster_password_hash: { value: hashPin(process.env.CLEAR_ROSTER_PASSWORD || SYSTEM_DEFAULTS.CLEAR_ROSTER_DEFAULT_PIN), description_th: 'รหัสผ่านกลางสำหรับล้างตารางและผู้ดูแลระบบ', updated_at: nowIso },
      [SETTING_KEYS.ADVANCE_BOOKING_LIMIT_ENABLED]: { value: '1', description_th: 'เปิดใช้งานกฎจำกัดการจองและจัดตารางเวรล่วงหน้า', updated_at: nowIso },
      [SETTING_KEYS.ADVANCE_BOOKING_MAX_MONTHS]: { value: String(RULES.ADVANCE_BOOKING_MAX_MONTHS), description_th: 'จำนวนเดือนสูงสุดที่อนุญาตให้จองเวรล่วงหน้า', updated_at: nowIso },
      [SETTING_KEYS.BOOKING_OPEN_DAY]: { value: String(SYSTEM_DEFAULTS.BOOKING_OPEN_DAY), description_th: 'วันที่เปิดรอบการจองเดือนใหม่', updated_at: nowIso },
      [SETTING_KEYS.BOOKING_OPEN_HOUR]: { value: String(RULES.DEFAULT_BOOKING_OPEN_HOUR_THAI), description_th: 'ชั่วโมงที่เปิดรอบการจองเดือนใหม่ (เวลาไทย)', updated_at: nowIso },
      comp_rn_in_charge_rate: { value: String(defComp.rn_in_charge_rate), description_th: 'ค่าหัวหน้าเวร (In-Charge) สำหรับ RN ต่อเวรติดดาว (บาท/เวร)', updated_at: nowIso },
      comp_pn_in_charge_rate: { value: String(defComp.pn_in_charge_rate), description_th: 'ค่าหัวหน้าเวร (In-Charge) สำหรับ PN ต่อเวร (บาท/เวร)', updated_at: nowIso },
      comp_ot_stack_allowance: { value: defComp.ot_stack_shift_allowance ? '1' : '0', description_th: 'บวกค่าผลัดซ้ำเมื่อขึ้นเวร OT', updated_at: nowIso },
      comp_holiday_pay_mode: { value: defComp.holiday_pay_mode, description_th: 'วิธีคิดค่าเวรวันหยุดนักขัตฤกษ์', updated_at: nowIso },
      comp_ot_calc_mode: { value: defComp.ot_calc_mode || 'SHIFT_FLAG', description_th: 'วิธีคำนวณเงินล่วงเวลา OT', updated_at: nowIso },
      comp_std_hours_per_day: { value: String(defComp.std_hours_per_day), description_th: 'ชั่วโมงทำงานมาตรฐานต่อวันทำการ', updated_at: nowIso }
    };
    if (!this.mem) {
      this.mem = {
        shifts: JSON.parse(JSON.stringify(SHIFT_DEFINITIONS)),
        units: this.seedDemoData ? JSON.parse(JSON.stringify(INITIAL_UNITS)) : [],
        staff: this.seedDemoData ? JSON.parse(JSON.stringify(INITIAL_STAFF)) : [],
        holidays: this.seedDemoData ? JSON.parse(JSON.stringify(INITIAL_THAI_HOLIDAYS)) : [],
        settings: defaultSettingsObj,
        skills: [],
        monthlyQuotas: {},
        dailyShiftQuotas: {},
        roster: [],
        swaps: [],
        audits: [],
        usersAuth: [],
        sessions: [],
        attendanceLogs: [],
        biometricPunches: [],
        attendanceVerifications: [],
        handoverSbars: [],
        payrollSnapshots: [],
        notifications: [],
        unitStaffAssignments: [],
        mealAllowanceGroups: [],
        staffSkills: [],
        userUnitScopes: []
      };
      this._flushJson();
    }
    let jsonChanged = false;
    for (const arrKey of ['usersAuth', 'sessions', 'attendanceLogs', 'biometricPunches', 'attendanceVerifications', 'handoverSbars', 'payrollSnapshots', 'notifications', 'unitStaffAssignments', 'mealAllowanceGroups', 'staffSkills', 'userUnitScopes']) {
      if (!Array.isArray(this.mem[arrKey])) {
        this.mem[arrKey] = [];
        jsonChanged = true;
      }
    }
    if (!this.mem.monthlyQuotas) {
      this.mem.monthlyQuotas = {};
      jsonChanged = true;
    }
    if (!this.mem.dailyShiftQuotas) {
      this.mem.dailyShiftQuotas = {};
      jsonChanged = true;
    }
    if (!this.mem.settings) {
      this.mem.settings = defaultSettingsObj;
      jsonChanged = true;
    } else {
      for (const [k, defVal] of Object.entries(defaultSettingsObj)) {
        if (!this.mem.settings[k]) {
          this.mem.settings[k] = defVal;
          jsonChanged = true;
        }
      }
    }
    if (!Array.isArray(this.mem.skills)) {
      this.mem.skills = [];
      jsonChanged = true;
    }
    if (!Array.isArray(this.mem.holidays)) {
      this.mem.holidays = this.seedDemoData ? JSON.parse(JSON.stringify(INITIAL_THAI_HOLIDAYS)) : [];
      jsonChanged = true;
    }
    if (Array.isArray(this.mem.shifts)) {
      const hasVInJson = this.mem.shifts.some(s => s.shift_code === 'V');
      if (!hasVInJson) {
        for (const s of this.mem.shifts) {
          if (s.shift_code === 'VAC') {
            s.shift_code = 'V';
            if (s.short_label === 'VAC') s.short_label = 'V';
            jsonChanged = true;
          }
        }
      } else {
        const beforeLen = this.mem.shifts.length;
        this.mem.shifts = this.mem.shifts.filter(s => s.shift_code !== 'VAC');
        if (this.mem.shifts.length !== beforeLen) jsonChanged = true;
      }
      for (const r of (this.mem.roster || [])) {
        if (r.shift_code === 'VAC') { r.shift_code = 'V'; jsonChanged = true; }
      }
      for (const sw of (this.mem.swaps || [])) {
        if (sw.requester_shift_code === 'VAC') { sw.requester_shift_code = 'V'; jsonChanged = true; }
        if (sw.target_shift_code === 'VAC') { sw.target_shift_code = 'V'; jsonChanged = true; }
      }
      for (const att of (this.mem.attendanceLogs || [])) {
        if (att.shift_code === 'VAC') { att.shift_code = 'V'; jsonChanged = true; }
      }

      const defMap = Object.fromEntries(SHIFT_DEFINITIONS.map(s => [s.shift_code, s]));
      for (const s of this.mem.shifts) {
        const def = defMap[s.shift_code];
        if (s.sub_label === undefined && def) { s.sub_label = def.sub_label || ''; jsonChanged = true; }
        if (s.sort_order === undefined) { s.sort_order = def?.sort_order ?? 10; jsonChanged = true; }
        if (s.is_active === undefined) { s.is_active = true; jsonChanged = true; }
        if (s.is_system_locked === undefined) { s.is_system_locked = LOCKED_SHIFT_CODES.has(s.shift_code); jsonChanged = true; }
      }
    }
    if (this.seedDemoData) {
      const existingIds = new Set((this.mem.staff || []).map(s => s.staff_id));
      for (const st of INITIAL_STAFF) {
        if (!existingIds.has(st.staff_id)) {
          this.mem.staff.push(JSON.parse(JSON.stringify(st)));
          jsonChanged = true;
        }
      }
      for (const st of (this.mem.staff || [])) {
        const normPref = normalizeThaiPrefix(st.prefix);
        if (normPref !== st.prefix) {
          st.prefix = normPref;
          jsonChanged = true;
        }
        const normRole = String(st.staff_type || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
        const normLadder = normalizeClinicalLadderCode(st.clinical_ladder, normRole, getDefaultLadderForStaffType(normRole));
        const targetLadder = normLadder.isValid ? normLadder.code : getDefaultLadderForStaffType(normRole);
        if (st.clinical_ladder !== targetLadder) {
          st.clinical_ladder = targetLadder;
          jsonChanged = true;
        }
        if (st.is_in_charge === undefined) {
          const hasSkill = Array.isArray(st.skills) && st.skills.includes('In-Charge');
          st.is_in_charge = st.staff_type === 'RN' && (hasSkill || st.clinical_ladder === 'HEAD' || st.clinical_ladder === 'SR_RN');
          jsonChanged = true;
        } else if (st.staff_type !== 'RN' && st.is_in_charge) {
          st.is_in_charge = false;
          jsonChanged = true;
        }
      }
    // Also auto-normalize leading นางสาว -> น.ส. in JSON/memory mode
    if (Array.isArray(this.mem.usersAuth)) {
      for (const u of this.mem.usersAuth) {
        if (typeof u.display_name === 'string' && u.display_name.startsWith('นางสาว')) {
          u.display_name = 'น.ส.' + u.display_name.slice(6);
          jsonChanged = true;
        }
      }
    }
    if (this.mem.settings && this.mem.settings[SETTING_KEYS.SHIFT_HEADCOUNT_POLICY]?.value) {
        try {
          const rawHc = this.mem.settings[SETTING_KEYS.SHIFT_HEADCOUNT_POLICY].value;
          const normStr = JSON.stringify(sanitizeShiftHeadcountPolicy(JSON.parse(rawHc)));
          if (normStr !== rawHc) {
            this.mem.settings[SETTING_KEYS.SHIFT_HEADCOUNT_POLICY].value = normStr;
            jsonChanged = true;
          }
        } catch (e) {}
      }
      for (const seedUnit of INITIAL_UNITS) {
        const uIdx = (this.mem.units || []).findIndex(u => u.unit_id === seedUnit.unit_id);
        if (uIdx >= 0) {
          const curU = this.mem.units[uIdx];
          const curMaxRnD = curU.max_rn_day !== undefined && curU.max_rn_day !== null ? Number(curU.max_rn_day) : Number(curU.min_rn_day || 0);
          if (Number(curU.min_rn_day) <= 3 && curMaxRnD <= 3) {
            this.mem.units[uIdx] = JSON.parse(JSON.stringify(seedUnit));
            this.mem.roster = (this.mem.roster || []).filter(r => !(r.unit_id === seedUnit.unit_id && r.roster_status === 'DRAFT'));
            if (this.mem.dailyShiftQuotas && this.mem.dailyShiftQuotas[seedUnit.unit_id]) {
              delete this.mem.dailyShiftQuotas[seedUnit.unit_id];
            }
            jsonChanged = true;
          } else if (Number(curU.max_consecutive_shifts) === 4) {
            this.mem.units[uIdx].max_consecutive_shifts = 6;
            jsonChanged = true;
          }
        }
      }
    }
    if (Array.isArray(this.mem.unitStaffAssignments) && this.mem.unitStaffAssignments.length === 0) {
      const unitIdSet = new Set((this.mem.units || []).map(u => u.unit_id));
      const nowAssignIso = new Date().toISOString();
      for (const st of (this.mem.staff || [])) {
        if (st.primary_unit_id && unitIdSet.has(st.primary_unit_id)) {
          this.mem.unitStaffAssignments.push({
            unit_id: st.primary_unit_id,
            staff_id: st.staff_id,
            assigned_at: nowAssignIso
          });
          jsonChanged = true;
        }
      }
    }
    if (jsonChanged && !skipDiskIo) this._flushJson();
    syncShiftCodeSets(this.getShifts({ includeInactive: true }));
    this._ensureDefaultMealGroupsAndBackfill();
    this._backfillNormalizedJunctionTables();
  }

  _refreshDerivedRuntimeSets() {
    syncShiftCodeSets(this.getShifts({ includeInactive: true }));
  }

  _flushJson() {
    if (!this.mem) return;
    if (this.pgAdapter) {
      this.pgAdapter.markDirty();
      return;
    }
    const tmpPath = `${this.jsonFilePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.mem, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.jsonFilePath);
  }

  async initAsync() {
    if (this.pgAdapter && !this.pgAdapter.isInitialized) {
      await this.pgAdapter.init(this);
      this._refreshDerivedRuntimeSets();
      this._ensureDefaultMealGroupsAndBackfill();
      this._backfillNormalizedJunctionTables();
      if (this.pgAdapter.dirty) {
        await this.pgAdapter.flushWrites();
      }
    }
    return this;
  }

  async flushWrites(options = {}) {
    if (this.pgAdapter) {
      return this.pgAdapter.flushWrites(options);
    }
    return { committed: 0, tables: [] };
  }

  async checkHealth() {
    if (this.pgAdapter) {
      return this.pgAdapter.checkHealth();
    }
    if (this.sqliteDb) {
      const t0 = Date.now();
      this.sqliteDb.prepare('SELECT 1 AS ok').get();
      return { healthy: true, driver: 'node:sqlite', latencyMs: Date.now() - t0 };
    }
    return { healthy: true, driver: 'json-file', latencyMs: 0 };
  }

  exportAllMemoryState() {
    if (!this.sqliteDb) {
      return JSON.parse(JSON.stringify(this.mem || {}));
    }
    const settingsObj = {};
    for (const r of this.sqliteDb.prepare('SELECT * FROM m_system_settings').all()) {
      settingsObj[r.setting_key] = {
        value: String(r.setting_value ?? ''),
        description_th: String(r.description_th || ''),
        updated_at: r.updated_at || new Date().toISOString()
      };
    }
    const monthlyQuotas = {};
    for (const r of this.sqliteDb.prepare('SELECT * FROM nurse_monthly_off_quotas').all()) {
      monthlyQuotas[`${r.month_str}::${r.staff_id}`] = Number(r.off_quota);
    }
    const dailyShiftQuotas = {};
    for (const r of this.sqliteDb.prepare('SELECT * FROM nurse_daily_shift_quotas').all()) {
      dailyShiftQuotas[`${r.unit_id}::${r.work_date}`] = {
        ...this._normalizeDailyQuotaRow(r),
        updated_at: r.updated_at
      };
    }
    return {
      settings: settingsObj,
      shifts: this.getShifts({ includeInactive: true }),
      mealAllowanceGroups: this.sqliteDb.prepare('SELECT * FROM m_meal_allowance_groups ORDER BY sort_order ASC').all(),
      units: this.getUnits({ includeInactive: true }),
      skills: this.sqliteDb.prepare('SELECT * FROM m_nursing_skills ORDER BY skill_id ASC').all(),
      holidays: this.getHolidays({ activeOnly: false }),
      staff: this.sqliteDb.prepare('SELECT * FROM m_nursing_staff').all().map(s => ({
        ...s,
        skills: JSON.parse(s.skills_json || '[]'),
        is_in_charge: Boolean(s.is_in_charge),
        is_float_pool: Boolean(s.is_float_pool)
      })),
      unitStaffAssignments: this.sqliteDb.prepare('SELECT * FROM m_unit_staff_assignments').all(),
      usersAuth: this.listUsersAuth({ includeInactive: true }),
      sessions: this.sqliteDb.prepare('SELECT * FROM sys_sessions').all(),
      monthlyQuotas,
      dailyShiftQuotas,
      roster: this.sqliteDb.prepare('SELECT * FROM nurse_roster_schedules').all().map(r => ({
        ...r,
        is_overtime: Boolean(r.is_overtime),
        ot_in_quota: Boolean(r.ot_in_quota),
        is_adhoc: Boolean(r.is_adhoc)
      })),
      swaps: this.sqliteDb.prepare('SELECT * FROM nurse_shift_swap_requests ORDER BY created_at DESC').all(),
      audits: this.sqliteDb.prepare('SELECT * FROM nurse_roster_audit_logs ORDER BY log_id DESC').all(),
      attendanceLogs: this.sqliteDb.prepare('SELECT * FROM nurse_attendance_logs').all(),
      biometricPunches: this.sqliteDb.prepare('SELECT * FROM nurse_biometric_punches ORDER BY punch_id ASC').all(),
      attendanceVerifications: this.sqliteDb.prepare('SELECT * FROM nurse_attendance_verifications ORDER BY verify_id ASC').all(),
      handoverSbars: this.sqliteDb.prepare('SELECT * FROM nurse_shift_handover_sbar ORDER BY created_at DESC').all(),
      payrollSnapshots: this.sqliteDb.prepare('SELECT * FROM nurse_payroll_monthly_snapshots ORDER BY snapshot_id ASC').all(),
      notifications: this.sqliteDb.prepare('SELECT * FROM notification_outbox ORDER BY created_at DESC').all(),
      staffSkills: this.sqliteDb.prepare('SELECT * FROM m_staff_skills ORDER BY staff_id ASC, skill_name ASC').all(),
      userUnitScopes: this.sqliteDb.prepare('SELECT * FROM sys_user_unit_scopes ORDER BY auth_id ASC, unit_id ASC').all()
    };
  }

  async close() {
    if (this.pgAdapter) {
      await this.pgAdapter.close();
      this.pgAdapter = null;
    }
    if (this.sqliteDb) {
      try {
        this.sqliteDb.close();
      } catch (e) {}
      this.sqliteDb = null;
    }
  }

  // ==================== SHIFTS (MASTER DATA) ====================
  _normalizeShiftRecord(r) {
    if (!r) return null;
    const code = String(r.shift_code || '').trim().toUpperCase();
    const fallbackDef = SHIFT_DEFINITIONS.find(x => x.shift_code === code);
    const startTime = r.start_time || null;
    const endTime = r.end_time || null;
    const defaultSub = (startTime && endTime) ? `${startTime}-${endTime}` : (fallbackDef?.sub_label || '');
    return {
      ...r,
      shift_code: code,
      shift_name_th: String(r.shift_name_th || code).trim(),
      short_label: String(r.short_label || fallbackDef?.short_label || code).trim(),
      sub_label: String(r.sub_label || defaultSub).trim(),
      shift_category: String(r.shift_category || 'LEAVE').trim().toUpperCase(),
      start_time: startTime,
      end_time: endTime,
      is_overnight: Boolean(r.is_overnight),
      hours_count: Number(r.hours_count ?? 0),
      rn_allowance_rate: Number(r.rn_allowance_rate ?? 0),
      pn_allowance_rate: Number(r.pn_allowance_rate ?? 0),
      rn_ot_rate: Number(r.rn_ot_rate ?? 0),
      pn_ot_rate: Number(r.pn_ot_rate ?? 0),
      rn_meal_rate: Number(r.rn_meal_rate ?? 0),
      pn_meal_rate: Number(r.pn_meal_rate ?? 0),
      badge_color: String(r.badge_color || '#0284c7').trim(),
      sort_order: Number(r.sort_order ?? fallbackDef?.sort_order ?? 10),
      is_active: r.is_active === undefined ? true : Boolean(r.is_active),
      is_system_locked: LOCKED_SHIFT_CODES.has(code) || Boolean(r.is_system_locked)
    };
  }

  getShifts({ includeInactive = false } = {}) {
    let list;
    if (this.sqliteDb) {
      list = this.sqliteDb
        .prepare('SELECT * FROM nurse_shift_definitions ORDER BY sort_order ASC, CASE shift_code WHEN \'D\' THEN 1 WHEN \'N\' THEN 2 WHEN \'OFF\' THEN 3 ELSE 4 END, shift_code ASC')
        .all()
        .map(r => this._normalizeShiftRecord(r));
    } else {
      list = (this.mem.shifts || [])
        .map(r => this._normalizeShiftRecord(r))
        .sort((a, b) => (a.sort_order - b.sort_order) || a.shift_code.localeCompare(b.shift_code));
    }
    return includeInactive ? list : list.filter(s => s.is_active);
  }

  getShiftMap({ includeInactive = true } = {}) {
    const map = {};
    for (const s of this.getShifts({ includeInactive })) {
      map[s.shift_code] = s;
    }
    return map;
  }

  upsertShiftDefinition(payload = {}) {
    const code = String(payload.shift_code || '').trim().toUpperCase();
    if (!code || !/^[A-Z0-9_-]{1,12}$/.test(code)) {
      throw new Error('รหัสเวร/การลาต้องเป็นตัวอักษรภาษาอังกฤษหรือตัวเลข 1–12 ตัวอักษร (เช่น BIZ, MAT, EDU)');
    }
    const prev = this.getShiftMap({ includeInactive: true })[code] || null;
    const isLocked = LOCKED_SHIFT_CODES.has(code) || Boolean(prev?.is_system_locked);
    let category = String(payload.shift_category ?? prev?.shift_category ?? 'LEAVE').trim().toUpperCase();
    if (!['WORK', 'OFF', 'LEAVE'].includes(category)) category = 'LEAVE';
    if (isLocked && prev) category = prev.shift_category; // ห้ามเปลี่ยนหมวดของรหัสแกนหลัก D/N/OFF

    const startTime = payload.start_time !== undefined
      ? (String(payload.start_time || '').trim() || null)
      : (prev?.start_time ?? null);
    const endTime = payload.end_time !== undefined
      ? (String(payload.end_time || '').trim() || null)
      : (prev?.end_time ?? null);
    const isActive = isLocked
      ? true
      : (payload.is_active !== undefined ? Boolean(payload.is_active) : (prev ? Boolean(prev.is_active) : true));

    const record = this._normalizeShiftRecord({
      shift_code: code,
      shift_name_th: String(payload.shift_name_th ?? prev?.shift_name_th ?? code).trim(),
      short_label: String(payload.short_label ?? prev?.short_label ?? code).trim(),
      sub_label: String(payload.sub_label ?? prev?.sub_label ?? ((startTime && endTime) ? `${startTime}-${endTime}` : '')).trim(),
      shift_category: category,
      start_time: category === 'WORK' ? startTime : null,
      end_time: category === 'WORK' ? endTime : null,
      is_overnight: category === 'WORK'
        ? (payload.is_overnight !== undefined ? Boolean(payload.is_overnight) : Boolean(prev?.is_overnight))
        : false,
      hours_count: category === 'WORK'
        ? Number(payload.hours_count ?? prev?.hours_count ?? 12.0)
        : 0,
      rn_allowance_rate: Number(payload.rn_allowance_rate ?? prev?.rn_allowance_rate ?? 0),
      pn_allowance_rate: Number(payload.pn_allowance_rate ?? prev?.pn_allowance_rate ?? 0),
      rn_ot_rate: Number(payload.rn_ot_rate ?? prev?.rn_ot_rate ?? 0),
      pn_ot_rate: Number(payload.pn_ot_rate ?? prev?.pn_ot_rate ?? 0),
      rn_meal_rate: Number(payload.rn_meal_rate ?? prev?.rn_meal_rate ?? 0),
      pn_meal_rate: Number(payload.pn_meal_rate ?? prev?.pn_meal_rate ?? 0),
      badge_color: String(payload.badge_color ?? prev?.badge_color ?? '#0d9488').trim(),
      sort_order: Number(payload.sort_order ?? prev?.sort_order ?? 10),
      is_active: isActive,
      is_system_locked: isLocked
    });

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO nurse_shift_definitions (
          shift_code, shift_name_th, short_label, sub_label, shift_category, start_time, end_time,
          is_overnight, hours_count, rn_allowance_rate, pn_allowance_rate, rn_ot_rate, pn_ot_rate,
          rn_meal_rate, pn_meal_rate,
          badge_color, sort_order, is_active, is_system_locked
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(shift_code) DO UPDATE SET
          shift_name_th = excluded.shift_name_th,
          short_label = excluded.short_label,
          sub_label = excluded.sub_label,
          shift_category = excluded.shift_category,
          start_time = excluded.start_time,
          end_time = excluded.end_time,
          is_overnight = excluded.is_overnight,
          hours_count = excluded.hours_count,
          rn_allowance_rate = excluded.rn_allowance_rate,
          pn_allowance_rate = excluded.pn_allowance_rate,
          rn_ot_rate = excluded.rn_ot_rate,
          pn_ot_rate = excluded.pn_ot_rate,
          rn_meal_rate = excluded.rn_meal_rate,
          pn_meal_rate = excluded.pn_meal_rate,
          badge_color = excluded.badge_color,
          sort_order = excluded.sort_order,
          is_active = excluded.is_active,
          is_system_locked = excluded.is_system_locked
      `).run(
        record.shift_code, record.shift_name_th, record.short_label, record.sub_label, record.shift_category,
        record.start_time, record.end_time, record.is_overnight ? 1 : 0, record.hours_count,
        record.rn_allowance_rate, record.pn_allowance_rate, record.rn_ot_rate, record.pn_ot_rate,
        record.rn_meal_rate, record.pn_meal_rate,
        record.badge_color, record.sort_order, record.is_active ? 1 : 0, record.is_system_locked ? 1 : 0
      );
      syncShiftCodeSets(this.getShifts({ includeInactive: true }));
      return this.getShiftMap({ includeInactive: true })[code];
    }

    const idx = (this.mem.shifts || []).findIndex(s => s.shift_code === code);
    if (idx >= 0) this.mem.shifts[idx] = record;
    else this.mem.shifts.push(record);
    this._flushJson();
    syncShiftCodeSets(this.getShifts({ includeInactive: true }));
    return record;
  }

  setShiftActive(shiftCode, isActive) {
    const code = String(shiftCode || '').trim().toUpperCase();
    const prev = this.getShiftMap({ includeInactive: true })[code];
    if (!prev) return null;
    if (prev.is_system_locked && !isActive) {
      throw new Error(`ไม่อนุญาตให้ปิดใช้งานรหัสแกนหลักของระบบ (${code})`);
    }
    return this.upsertShiftDefinition({ ...prev, is_active: Boolean(isActive) });
  }

  deleteShiftDefinition(shiftCode) {
    const code = String(shiftCode || '').trim().toUpperCase();
    const prev = this.getShiftMap({ includeInactive: true })[code];
    if (!prev) return { deleted: false, reason: 'NOT_FOUND' };
    if (prev.is_system_locked) {
      throw new Error(`ไม่อนุญาตให้ลบรหัสแกนหลักของระบบ (${code})`);
    }
    if (this.sqliteDb) {
      const used = this.sqliteDb.prepare('SELECT COUNT(*) AS c FROM nurse_roster_schedules WHERE shift_code = ?').get(code).c;
      if (used > 0) {
        return { deleted: false, reason: 'IN_USE', usedCount: used };
      }
      this.sqliteDb.prepare('DELETE FROM nurse_shift_definitions WHERE shift_code = ?').run(code);
      syncShiftCodeSets(this.getShifts({ includeInactive: true }));
      return { deleted: true };
    }
    const used = (this.mem.roster || []).filter(r => r.shift_code === code).length;
    if (used > 0) return { deleted: false, reason: 'IN_USE', usedCount: used };
    this.mem.shifts = (this.mem.shifts || []).filter(s => s.shift_code !== code);
    this._flushJson();
    syncShiftCodeSets(this.getShifts({ includeInactive: true }));
    return { deleted: true };
  }

  updateShiftRates(shiftCode, payload) {
    const code = String(shiftCode || '').trim().toUpperCase();
    const prev = this.getShiftMap({ includeInactive: true })[code];
    if (!prev) return null;
    return this.upsertShiftDefinition({
      ...prev,
      ...payload,
      shift_code: code
    });
  }

  // ==================== UNITS ====================
  _normalizeUnitRecord(u, isSqlite = false) {
    const qDef = RULES.DEFAULT_UNIT_QUOTAS;
    const minRnD = Math.max(0, Number(u.min_rn_day ?? qDef.min_rn_day));
    const maxRnD = (u.max_rn_day !== null && u.max_rn_day !== undefined)
      ? Math.max(minRnD, Number(u.max_rn_day))
      : minRnD;
    const minPnD = Math.max(0, Number(u.min_pn_day ?? qDef.min_pn_day));
    const maxPnD = (u.max_pn_day !== null && u.max_pn_day !== undefined)
      ? Math.max(minPnD, Number(u.max_pn_day))
      : minPnD;

    const minRnN = Math.max(0, Number(u.min_rn_night ?? qDef.min_rn_night));
    const maxRnN = (u.max_rn_night !== null && u.max_rn_night !== undefined)
      ? Math.max(minRnN, Number(u.max_rn_night))
      : minRnN;
    const minPnN = Math.max(0, Number(u.min_pn_night ?? qDef.min_pn_night));
    const maxPnN = (u.max_pn_night !== null && u.max_pn_night !== undefined)
      ? Math.max(minPnN, Number(u.max_pn_night))
      : minPnN;

    const minTotalD = minRnD + minPnD;
    const maxTotalD = maxRnD + maxPnD;
    const minTotalN = minRnN + minPnN;
    const maxTotalN = maxRnN + maxPnN;

    const quotaD = (u.quota_total_day !== null && u.quota_total_day !== undefined && Number(u.quota_total_day) > 0)
      ? Math.max(0, Number(u.quota_total_day))
      : maxTotalD;
    const quotaN = (u.quota_total_night !== null && u.quota_total_night !== undefined)
      ? Math.max(0, Number(u.quota_total_night))
      : maxTotalN;

    return {
      ...u,
      min_rn_day: minRnD,
      max_rn_day: maxRnD,
      min_pn_day: minPnD,
      max_pn_day: maxPnD,
      min_rn_night: minRnN,
      max_rn_night: maxRnN,
      min_pn_night: minPnN,
      max_pn_night: maxPnN,
      min_total_day: minTotalD,
      max_total_day: maxTotalD,
      min_total_night: minTotalN,
      max_total_night: maxTotalN,
      quota_total_day: quotaD,
      quota_total_night: quotaN,
      max_consecutive_off_days: clampMaxConsecutiveOffDays(u.max_consecutive_off_days),
      default_off_quota: Number(u.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA),
      zones_list: isSqlite ? JSON.parse(u.zones_json || '[]') : (Array.isArray(u.zones_list) ? u.zones_list : []),
      is_active: Boolean(u.is_active)
    };
  }

  getUnits({ includeInactive = false } = {}) {
    const unitRank = (id) => {
      if (id === 'WARD-MED') return 0;
      if (id === 'ICU-01') return 1;
      if (id === 'ER-01') return 2;
      if (id === 'OPD-01') return 3;
      return 4;
    };
    const list = this.sqliteDb
      ? this.sqliteDb.prepare('SELECT * FROM m_nursing_units ORDER BY unit_id ASC').all().map(u => this._normalizeUnitRecord(u, true))
      : this.mem.units.map(u => this._normalizeUnitRecord(u, false));
    const filtered = includeInactive ? list : list.filter(u => u.is_active !== false);
    return filtered.sort((a, b) => {
      const rankDiff = unitRank(a.unit_id) - unitRank(b.unit_id);
      if (rankDiff !== 0) return rankDiff;
      const nameDiff = String(a.unit_name || '').localeCompare(String(b.unit_name || ''), 'th', { numeric: true, sensitivity: 'base' });
      if (nameDiff !== 0) return nameDiff;
      const codeDiff = String(a.unit_code || '').localeCompare(String(b.unit_code || ''), 'en', { numeric: true, sensitivity: 'base' });
      if (codeDiff !== 0) return codeDiff;
      return String(a.unit_id || '').localeCompare(String(b.unit_id || ''), 'en', { numeric: true });
    });
  }

  getUnitById(unitId) {
    return this.getUnits({ includeInactive: true }).find(u => u.unit_id === unitId) || null;
  }

  upsertUnit(u) {
    const targetId = String(u.unit_id || `UNIT-${Date.now()}`).trim();
    const prev = this.getUnitById(targetId);

    const qDef = RULES.DEFAULT_UNIT_QUOTAS;
    const cappedMaxOff = clampMaxConsecutiveOffDays(u.max_consecutive_off_days ?? prev?.max_consecutive_off_days);
    const rawQuota = Number(u.default_off_quota ?? prev?.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA);
    const validQuota = Math.min(31, Math.max(0, isNaN(rawQuota) ? RULES.DEFAULT_MONTHLY_OFF_QUOTA : rawQuota));

    const minRnD = Math.max(0, Math.round(Number(u.min_rn_day ?? prev?.min_rn_day ?? qDef.min_rn_day)));
    const maxRnD = (u.max_rn_day !== undefined && u.max_rn_day !== null && u.max_rn_day !== '')
      ? Math.max(minRnD, Math.round(Number(u.max_rn_day)))
      : (prev?.max_rn_day !== undefined ? Math.max(minRnD, Number(prev.max_rn_day)) : minRnD);
    const minPnD = Math.max(0, Math.round(Number(u.min_pn_day ?? prev?.min_pn_day ?? qDef.min_pn_day)));
    const maxPnD = (u.max_pn_day !== undefined && u.max_pn_day !== null && u.max_pn_day !== '')
      ? Math.max(minPnD, Math.round(Number(u.max_pn_day)))
      : (prev?.max_pn_day !== undefined ? Math.max(minPnD, Number(prev.max_pn_day)) : minPnD);

    const minRnN = Math.max(0, Math.round(Number(u.min_rn_night ?? prev?.min_rn_night ?? qDef.min_rn_night)));
    const maxRnN = (u.max_rn_night !== undefined && u.max_rn_night !== null && u.max_rn_night !== '')
      ? Math.max(minRnN, Math.round(Number(u.max_rn_night)))
      : (prev?.max_rn_night !== undefined ? Math.max(minRnN, Number(prev.max_rn_night)) : minRnN);
    const minPnN = Math.max(0, Math.round(Number(u.min_pn_night ?? prev?.min_pn_night ?? qDef.min_pn_night)));
    const maxPnN = (u.max_pn_night !== undefined && u.max_pn_night !== null && u.max_pn_night !== '')
      ? Math.max(minPnN, Math.round(Number(u.max_pn_night)))
      : (prev?.max_pn_night !== undefined ? Math.max(minPnN, Number(prev.max_pn_night)) : minPnN);

    const computedMaxTotalD = maxRnD + maxPnD;
    const computedMaxTotalN = maxRnN + maxPnN;

    const quotaTotalDay = (u.quota_total_day !== undefined && u.quota_total_day !== null && u.quota_total_day !== '')
      ? Math.max(0, Math.round(Number(u.quota_total_day)))
      : computedMaxTotalD;
    const quotaTotalNight = (u.quota_total_night !== undefined && u.quota_total_night !== null && u.quota_total_night !== '')
      ? Math.max(0, Math.round(Number(u.quota_total_night)))
      : computedMaxTotalN;

    const parsedZones = Array.isArray(u.zones_list)
      ? u.zones_list.map(z => String(z || '').trim()).filter(Boolean)
      : (typeof u.zones_list === 'string'
        ? u.zones_list.split(',').map(z => z.trim()).filter(Boolean)
        : (prev?.zones_list || []));

    const unit = {
      unit_id: targetId,
      unit_code: String(u.unit_code ?? prev?.unit_code ?? targetId).trim(),
      unit_name: String(u.unit_name ?? prev?.unit_name ?? '').trim(),
      unit_type: String(u.unit_type ?? prev?.unit_type ?? 'WARD').toUpperCase(),
      bed_or_room_count: Math.max(0, Number(u.bed_or_room_count ?? prev?.bed_or_room_count ?? 20)),
      zones_list: parsedZones,
      min_rn_day: minRnD,
      max_rn_day: maxRnD,
      min_pn_day: minPnD,
      max_pn_day: maxPnD,
      min_rn_night: minRnN,
      max_rn_night: maxRnN,
      min_pn_night: minPnN,
      max_pn_night: maxPnN,
      min_total_day: minRnD + minPnD,
      max_total_day: computedMaxTotalD,
      min_total_night: minRnN + minPnN,
      max_total_night: computedMaxTotalN,
      quota_total_day: quotaTotalDay,
      quota_total_night: quotaTotalNight,
      max_consecutive_shifts: Number(u.max_consecutive_shifts ?? prev?.max_consecutive_shifts ?? 6),
      max_consecutive_off_days: cappedMaxOff,
      default_off_quota: validQuota,
      is_active: u.is_active !== undefined ? Boolean(u.is_active) : (prev ? prev.is_active !== false : true)
    };

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO m_nursing_units (
          unit_id, unit_code, unit_name, unit_type, bed_or_room_count, zones_json,
          min_rn_day, max_rn_day, min_pn_day, max_pn_day,
          min_rn_night, max_rn_night, min_pn_night, max_pn_night,
          quota_total_day, quota_total_night,
          max_consecutive_shifts, max_consecutive_off_days, default_off_quota, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(unit_id) DO UPDATE SET
          unit_code = excluded.unit_code,
          unit_name = excluded.unit_name,
          unit_type = excluded.unit_type,
          bed_or_room_count = excluded.bed_or_room_count,
          zones_json = excluded.zones_json,
          min_rn_day = excluded.min_rn_day,
          max_rn_day = excluded.max_rn_day,
          min_pn_day = excluded.min_pn_day,
          max_pn_day = excluded.max_pn_day,
          min_rn_night = excluded.min_rn_night,
          max_rn_night = excluded.max_rn_night,
          min_pn_night = excluded.min_pn_night,
          max_pn_night = excluded.max_pn_night,
          quota_total_day = excluded.quota_total_day,
          quota_total_night = excluded.quota_total_night,
          max_consecutive_shifts = excluded.max_consecutive_shifts,
          max_consecutive_off_days = excluded.max_consecutive_off_days,
          default_off_quota = excluded.default_off_quota,
          is_active = excluded.is_active
      `).run(
        unit.unit_id, unit.unit_code, unit.unit_name, unit.unit_type, unit.bed_or_room_count,
        JSON.stringify(unit.zones_list),
        unit.min_rn_day, unit.max_rn_day, unit.min_pn_day, unit.max_pn_day,
        unit.min_rn_night, unit.max_rn_night, unit.min_pn_night, unit.max_pn_night,
        unit.quota_total_day, unit.quota_total_night,
        unit.max_consecutive_shifts, unit.max_consecutive_off_days, unit.default_off_quota,
        unit.is_active ? 1 : 0
      );
      return this.getUnitById(unit.unit_id);
    }

    const idx = this.mem.units.findIndex(x => x.unit_id === unit.unit_id);
    if (idx >= 0) this.mem.units[idx] = unit;
    else this.mem.units.push(unit);
    this._flushJson();
    return this._normalizeUnitRecord(unit, false);
  }

  setUnitActive(unitId, isActive) {
    const prev = this.getUnitById(unitId);
    if (!prev) return null;
    return this.upsertUnit({ ...prev, is_active: Boolean(isActive) });
  }

  deleteUnit(unitId) {
    const prev = this.getUnitById(unitId);
    if (!prev) return { deleted: false, reason: 'NOT_FOUND' };
    if (this.sqliteDb) {
      const rosterCount = this.sqliteDb.prepare('SELECT COUNT(*) AS c FROM nurse_roster_schedules WHERE unit_id = ?').get(unitId).c;
      const swapCount = this.sqliteDb.prepare('SELECT COUNT(*) AS c FROM nurse_shift_swap_requests WHERE unit_id = ?').get(unitId).c;
      const staffCount = this.sqliteDb.prepare('SELECT COUNT(*) AS c FROM m_unit_staff_assignments WHERE unit_id = ?').get(unitId).c;
      if (rosterCount > 0 || swapCount > 0 || staffCount > 0) {
        return { deleted: false, reason: 'IN_USE', rosterCount, swapCount, staffCount };
      }
      this.sqliteDb.prepare('DELETE FROM nurse_daily_shift_quotas WHERE unit_id = ?').run(unitId);
      this.sqliteDb.prepare('DELETE FROM m_nursing_units WHERE unit_id = ?').run(unitId);
      return { deleted: true };
    }
    const rosterCount = (this.mem.roster || []).filter(r => r.unit_id === unitId).length;
    const swapCount = (this.mem.swaps || []).filter(s => s.unit_id === unitId).length;
    const staffCount = (this.mem.unitStaffAssignments || []).filter(a => a.unit_id === unitId).length;
    if (rosterCount > 0 || swapCount > 0 || staffCount > 0) {
      return { deleted: false, reason: 'IN_USE', rosterCount, swapCount, staffCount };
    }
    if (this.mem.dailyShiftQuotas && this.mem.dailyShiftQuotas[unitId]) {
      delete this.mem.dailyShiftQuotas[unitId];
    }
    this.mem.units = (this.mem.units || []).filter(u => u.unit_id !== unitId);
    this._flushJson();
    return { deleted: true };
  }

  // ==================== UNIT STAFF ASSIGNMENTS (MANY-TO-MANY) ====================
  getStaffAssignedUnitsMap() {
    const map = {};
    if (this.sqliteDb) {
      const rows = this.sqliteDb.prepare('SELECT unit_id, staff_id FROM m_unit_staff_assignments ORDER BY assigned_at ASC').all();
      for (const r of rows) {
        if (!map[r.staff_id]) map[r.staff_id] = [];
        if (!map[r.staff_id].includes(r.unit_id)) map[r.staff_id].push(r.unit_id);
      }
      return map;
    }
    for (const r of (this.mem.unitStaffAssignments || [])) {
      if (!map[r.staff_id]) map[r.staff_id] = [];
      if (!map[r.staff_id].includes(r.unit_id)) map[r.staff_id].push(r.unit_id);
    }
    return map;
  }

  getUnitAssignedStaffIds(unitId) {
    if (!unitId) return [];
    if (this.sqliteDb) {
      return this.sqliteDb.prepare('SELECT staff_id FROM m_unit_staff_assignments WHERE unit_id = ?').all(unitId).map(r => r.staff_id);
    }
    return (this.mem.unitStaffAssignments || []).filter(r => r.unit_id === unitId).map(r => r.staff_id);
  }

  assignStaffToUnit(unitId, staffId) {
    const uId = String(unitId || '').trim();
    const sId = String(staffId || '').trim();
    if (!uId || !sId) return false;
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.prepare('INSERT OR IGNORE INTO m_unit_staff_assignments (unit_id, staff_id, assigned_at) VALUES (?, ?, ?)').run(uId, sId, nowIso);
      return true;
    }
    if (!Array.isArray(this.mem.unitStaffAssignments)) this.mem.unitStaffAssignments = [];
    if (!this.mem.unitStaffAssignments.some(x => x.unit_id === uId && x.staff_id === sId)) {
      this.mem.unitStaffAssignments.push({ unit_id: uId, staff_id: sId, assigned_at: nowIso });
      this._flushJson();
    }
    return true;
  }

  unassignStaffFromUnit(unitId, staffId) {
    const uId = String(unitId || '').trim();
    const sId = String(staffId || '').trim();
    if (!uId || !sId) return false;
    if (this.sqliteDb) {
      this.sqliteDb.prepare('DELETE FROM m_unit_staff_assignments WHERE unit_id = ? AND staff_id = ?').run(uId, sId);
      return true;
    }
    if (!Array.isArray(this.mem.unitStaffAssignments)) return false;
    const beforeLen = this.mem.unitStaffAssignments.length;
    this.mem.unitStaffAssignments = this.mem.unitStaffAssignments.filter(x => !(x.unit_id === uId && x.staff_id === sId));
    if (this.mem.unitStaffAssignments.length !== beforeLen) {
      this._flushJson();
      return true;
    }
    return false;
  }

  setUnitStaffAssignments(unitId, staffIds = []) {
    const uId = String(unitId || '').trim();
    if (!uId) return [];
    const cleanIds = [...new Set((staffIds || []).map(x => String(x || '').trim()).filter(Boolean))];
    const cleanSet = new Set(cleanIds);
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.exec('BEGIN');
      try {
        this.sqliteDb.prepare('DELETE FROM m_unit_staff_assignments WHERE unit_id = ?').run(uId);
        const ins = this.sqliteDb.prepare('INSERT OR IGNORE INTO m_unit_staff_assignments (unit_id, staff_id, assigned_at) VALUES (?, ?, ?)');
        for (const sid of cleanIds) {
          ins.run(uId, sid, nowIso);
        }
        const clearedStaff = this.sqliteDb.prepare('SELECT staff_id FROM m_nursing_staff WHERE primary_unit_id = ?').all(uId);
        for (const cs of clearedStaff) {
          if (!cleanSet.has(cs.staff_id)) {
            this.sqliteDb.prepare("UPDATE m_nursing_staff SET primary_unit_id = '' WHERE staff_id = ?").run(cs.staff_id);
          }
        }
        this.sqliteDb.exec('COMMIT');
      } catch (err) {
        this.sqliteDb.exec('ROLLBACK');
        throw err;
      }
      return this.getUnitAssignedStaffIds(uId);
    }
    this.mem.unitStaffAssignments = (this.mem.unitStaffAssignments || []).filter(x => x.unit_id !== uId);
    for (const sid of cleanIds) {
      this.mem.unitStaffAssignments.push({ unit_id: uId, staff_id: sid, assigned_at: nowIso });
    }
    for (const st of (this.mem.staff || [])) {
      if (st.primary_unit_id === uId && !cleanSet.has(st.staff_id)) {
        st.primary_unit_id = '';
      }
    }
    this._flushJson();
    return cleanIds;
  }

  // ==================== MEAL ALLOWANCE GROUPS (MASTER) ====================
  _ensureDefaultMealGroupsAndBackfill() {
    const existingGroups = this.getMealGroups({ includeInactive: true });
    if (existingGroups.length === 0) {
      this.upsertMealGroup({
        group_id: 'MG-STD-HOSP',
        group_name: 'กลุ่มผู้ปฏิบัติงานทั่วไป (RN / PN)',
        day_rate: 40,
        night_rate: 0,
        sort_order: 1,
        description: 'ได้ค่าอาหาร 40 บาท/กะ เฉพาะเวรกลางวัน/บ่าย (D, Di, ช, บ ทั้งปกติและ OT) • เวรดึก/กะ N = 0 บาท (ตามเกณฑ์ Excel รพ.)'
      });
      this.upsertMealGroup({
        group_id: 'MG-HEAD-EXEMPT',
        group_name: 'หัวหน้าหน่วย (ยกเว้นค่าอาหาร)',
        day_rate: 0,
        night_rate: 0,
        sort_order: 2,
        description: 'ตำแหน่งหัวหน้าหน่วย ไม่คำนวณค่าอาหารรายเวร (0 บาท ตามเกณฑ์ Excel รพ.)'
      });
    }

    const stdGroupId = this._resolveDefaultMealGroupId('N1');
    const headGroupId = this._resolveDefaultMealGroupId('HEAD');
    if (!stdGroupId && !headGroupId) return;

    if (this.sqliteDb) {
      if (headGroupId) {
        this.sqliteDb.prepare(`
          UPDATE m_nursing_staff
          SET meal_group_id = ?
          WHERE (meal_group_id IS NULL OR TRIM(meal_group_id) = '')
            AND UPPER(COALESCE(clinical_ladder, '')) = 'HEAD'
        `).run(headGroupId);
      }
      if (stdGroupId) {
        this.sqliteDb.prepare(`
          UPDATE m_nursing_staff
          SET meal_group_id = ?
          WHERE (meal_group_id IS NULL OR TRIM(meal_group_id) = '')
            AND UPPER(COALESCE(clinical_ladder, '')) != 'HEAD'
        `).run(stdGroupId);
      }
    } else if (this.mem && Array.isArray(this.mem.staff)) {
      let changed = false;
      for (const s of this.mem.staff) {
        if (s.meal_group_id && String(s.meal_group_id).trim()) continue;
        const isHead = String(s.clinical_ladder || '').toUpperCase() === 'HEAD';
        const nextId = isHead ? headGroupId : stdGroupId;
        if (nextId) {
          s.meal_group_id = nextId;
          changed = true;
        }
      }
      if (changed) this._flushJson();
    }
  }

  _resolveDefaultMealGroupId(clinicalLadder) {
    const groups = this.getMealGroups({ includeInactive: false });
    if (groups.length === 0) return null;
    const isHead = String(clinicalLadder || '').toUpperCase() === 'HEAD';
    if (isHead) {
      const headGrp = groups.find(g => g.group_id === 'MG-HEAD-EXEMPT')
        || groups.find(g => Number(g.day_rate) === 0 && Number(g.night_rate) === 0);
      return headGrp ? headGrp.group_id : null;
    }
    const stdGrp = groups.find(g => g.group_id === 'MG-STD-HOSP')
      || groups.find(g => Number(g.day_rate) > 0)
      || groups[0];
    return stdGrp ? stdGrp.group_id : null;
  }

  getMealGroups({ includeInactive = true } = {}) {
    const allStaff = this.getStaff({ activeOnly: false });
    const countMap = {};
    for (const s of allStaff) {
      if (s.meal_group_id) countMap[s.meal_group_id] = (countMap[s.meal_group_id] || 0) + 1;
    }
    let rows;
    if (this.sqliteDb) {
      rows = this.sqliteDb.prepare(`
        SELECT * FROM m_meal_allowance_groups
        ORDER BY sort_order ASC, group_name ASC
      `).all().map(r => ({
        group_id: String(r.group_id),
        group_name: String(r.group_name || '').trim(),
        day_rate: Number(r.day_rate ?? 0),
        night_rate: Number(r.night_rate ?? 0),
        description: String(r.description || '').trim(),
        sort_order: Number(r.sort_order ?? 10),
        is_active: Boolean(r.is_active),
        staff_count: countMap[r.group_id] || 0,
        updated_at: r.updated_at || null
      }));
    } else {
      rows = (this.mem.mealAllowanceGroups || [])
        .map(r => ({
          ...r,
          day_rate: Number(r.day_rate ?? 0),
          night_rate: Number(r.night_rate ?? 0),
          sort_order: Number(r.sort_order ?? 10),
          is_active: r.is_active !== false,
          staff_count: countMap[r.group_id] || 0
        }))
        .sort((a, b) => (a.sort_order - b.sort_order) || a.group_name.localeCompare(b.group_name, 'th'));
    }
    return includeInactive ? rows : rows.filter(r => r.is_active);
  }

  getMealGroupsMap() {
    const map = {};
    for (const g of this.getMealGroups({ includeInactive: true })) {
      map[g.group_id] = g;
    }
    return map;
  }

  upsertMealGroup(payload = {}) {
    const now = new Date().toISOString();
    const rawId = String(payload.group_id || '').trim().toUpperCase();
    const groupId = rawId || `MG-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const existing = this.getMealGroups({ includeInactive: true }).find(g => g.group_id === groupId) || null;
    const record = {
      group_id: groupId,
      group_name: String(payload.group_name ?? existing?.group_name ?? '').trim(),
      day_rate: Math.max(0, Number(payload.day_rate ?? existing?.day_rate ?? 0) || 0),
      night_rate: Math.max(0, Number(payload.night_rate ?? existing?.night_rate ?? 0) || 0),
      description: String(payload.description ?? existing?.description ?? '').trim(),
      sort_order: Number.isFinite(Number(payload.sort_order)) ? Number(payload.sort_order) : (existing?.sort_order ?? 10),
      is_active: payload.is_active !== undefined ? Boolean(payload.is_active) : (existing ? existing.is_active : true),
      updated_at: now
    };
    if (!record.group_name) throw new Error('กรุณาระบุชื่อกลุ่มค่าอาหาร');
    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO m_meal_allowance_groups (
          group_id, group_name, day_rate, night_rate, description, sort_order, is_active, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(group_id) DO UPDATE SET
          group_name = excluded.group_name,
          day_rate = excluded.day_rate,
          night_rate = excluded.night_rate,
          description = excluded.description,
          sort_order = excluded.sort_order,
          is_active = excluded.is_active,
          updated_at = excluded.updated_at
      `).run(
        record.group_id, record.group_name, record.day_rate, record.night_rate,
        record.description, record.sort_order, record.is_active ? 1 : 0, record.updated_at
      );
    } else {
      const idx = this.mem.mealAllowanceGroups.findIndex(g => g.group_id === record.group_id);
      if (idx >= 0) this.mem.mealAllowanceGroups[idx] = record;
      else this.mem.mealAllowanceGroups.push(record);
      this._flushJson();
    }
    return this.getMealGroups({ includeInactive: true }).find(g => g.group_id === record.group_id);
  }

  deleteMealGroup(groupId) {
    const id = String(groupId || '').trim();
    if (!id) return false;
    if (this.sqliteDb) {
      this.sqliteDb.prepare('UPDATE m_nursing_staff SET meal_group_id = NULL WHERE meal_group_id = ?').run(id);
      const info = this.sqliteDb.prepare('DELETE FROM m_meal_allowance_groups WHERE group_id = ?').run(id);
      return Number(info.changes || 0) > 0;
    }
    const before = this.mem.mealAllowanceGroups.length;
    this.mem.mealAllowanceGroups = this.mem.mealAllowanceGroups.filter(g => g.group_id !== id);
    for (const s of this.mem.staff) {
      if (s.meal_group_id === id) s.meal_group_id = null;
    }
    if (this.mem.mealAllowanceGroups.length !== before) {
      this._flushJson();
      return true;
    }
    return false;
  }

  bulkAssignMealGroup(staffIds = [], mealGroupId = null) {
    const ids = Array.from(new Set((Array.isArray(staffIds) ? staffIds : []).map(x => String(x || '').trim()).filter(Boolean)));
    const targetGroupId = mealGroupId ? String(mealGroupId).trim() : null;
    if (targetGroupId) {
      const exists = this.getMealGroups({ includeInactive: true }).some(g => g.group_id === targetGroupId);
      if (!exists) throw new Error('ไม่พบกลุ่มค่าอาหารที่เลือก');
    }
    if (ids.length === 0) return 0;
    let updated = 0;
    if (this.sqliteDb) {
      const stmt = this.sqliteDb.prepare('UPDATE m_nursing_staff SET meal_group_id = ? WHERE staff_id = ?');
      for (const sid of ids) {
        const info = stmt.run(targetGroupId, sid);
        updated += Number(info.changes || 0);
      }
      return updated;
    }
    for (const s of this.mem.staff) {
      if (ids.includes(s.staff_id)) {
        s.meal_group_id = targetGroupId;
        updated++;
      }
    }
    if (updated > 0) this._flushJson();
    return updated;
  }

  // ==================== STAFF (RN & PN) ====================
  getStaff(filters = {}) {
    const assignedUnitsMap = this.getStaffAssignedUnitsMap();
    let list;
    if (this.sqliteDb) {
      list = this.sqliteDb.prepare("SELECT * FROM m_nursing_staff ORDER BY CASE staff_type WHEN 'RN' THEN 1 ELSE 2 END, CASE clinical_ladder WHEN 'HEAD' THEN 1 WHEN 'SR_RN' THEN 2 WHEN 'RN' THEN 3 WHEN 'NEW_RN' THEN 4 WHEN 'SR_PN' THEN 5 WHEN 'PN' THEN 6 WHEN 'NEW_PN' THEN 7 ELSE 8 END, staff_id ASC").all().map(s => {
        const assignedUnits = assignedUnitsMap[s.staff_id] ? [...assignedUnitsMap[s.staff_id]] : [];
        if (s.primary_unit_id && !assignedUnits.includes(s.primary_unit_id)) {
          assignedUnits.unshift(s.primary_unit_id);
        }
        return {
          ...s,
          sap_id: String(s.sap_id || '').trim(),
          nickname: String(s.nickname || '').trim(),
          base_off_quota: s.base_off_quota !== null && s.base_off_quota !== undefined ? Number(s.base_off_quota) : null,
          count_in_shift_quota: s.count_in_shift_quota === null || s.count_in_shift_quota === undefined ? null : Boolean(Number(s.count_in_shift_quota)),
          meal_group_id: s.meal_group_id ? String(s.meal_group_id).trim() : null,
          skills: JSON.parse(s.skills_json || '[]'),
          is_in_charge: s.staff_type === 'RN' ? Boolean(s.is_in_charge) : false,
          is_float_pool: Boolean(s.is_float_pool),
          assigned_units: assignedUnits,
          full_name: `${s.prefix}${s.first_name} ${s.last_name}`.trim()
        };
      });
    } else {
      list = this.mem.staff.map(s => {
        const assignedUnits = assignedUnitsMap[s.staff_id] ? [...assignedUnitsMap[s.staff_id]] : [];
        if (s.primary_unit_id && !assignedUnits.includes(s.primary_unit_id)) {
          assignedUnits.unshift(s.primary_unit_id);
        }
        return {
          ...s,
          sap_id: String(s.sap_id || '').trim(),
          nickname: String(s.nickname || '').trim(),
          base_off_quota: s.base_off_quota !== null && s.base_off_quota !== undefined ? Number(s.base_off_quota) : null,
          count_in_shift_quota: s.count_in_shift_quota === null || s.count_in_shift_quota === undefined ? null : Boolean(s.count_in_shift_quota),
          meal_group_id: s.meal_group_id ? String(s.meal_group_id).trim() : null,
          skills: Array.isArray(s.skills) ? s.skills : [],
          is_in_charge: s.staff_type === 'RN' ? Boolean(s.is_in_charge) : false,
          is_float_pool: Boolean(s.is_float_pool),
          assigned_units: assignedUnits,
          full_name: `${s.prefix}${s.first_name} ${s.last_name}`.trim()
        };
      });
    }

    if (filters.unitId) {
      if (filters.includeFloat) {
        list = list.filter(s => s.assigned_units.includes(filters.unitId) || s.primary_unit_id === filters.unitId || s.is_float_pool);
      } else {
        list = list.filter(s => s.assigned_units.includes(filters.unitId) || s.primary_unit_id === filters.unitId);
      }
    }
    if (filters.staffType) {
      const t = String(filters.staffType).toUpperCase();
      list = list.filter(s => s.staff_type === t);
    }
    if (filters.activeOnly) {
      list = list.filter(s => s.status === 'ACTIVE');
    } else if (filters.status) {
      const targetStatus = String(filters.status).toUpperCase();
      list = list.filter(s => String(s.status || '').toUpperCase() === targetStatus);
    }
    return list;
  }

  getStaffById(staffId) {
    return this.getStaff().find(s => s.staff_id === staffId) || null;
  }

  upsertStaff(st) {
    const staffType = String(st.staff_type || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
    let staffId = String(st.staff_id || '').trim();
    if (!staffId) {
      const existingSameType = this.getStaff({ staffType });
      const maxNum = existingSameType.reduce((acc, item) => {
        const m = String(item.staff_id).match(/(\d+)$/);
        return m ? Math.max(acc, parseInt(m[1], 10)) : acc;
      }, 0);
      staffId = `${staffType}-${String(maxNum + 1).padStart(3, '0')}`;
    }

    const prevStaff = staffId ? this.getStaffById(staffId) : null;
    const baseOffQuota = (st.base_off_quota !== undefined && st.base_off_quota !== null && st.base_off_quota !== '')
      ? Math.min(31, Math.max(0, Number(st.base_off_quota)))
      : (prevStaff ? prevStaff.base_off_quota : null);

    const parsedSkills = st.skills !== undefined
      ? (Array.isArray(st.skills)
          ? st.skills
          : String(st.skills || '').split(',').map(x => x.trim()).filter(Boolean))
      : (prevStaff ? prevStaff.skills : []);

    let resolvedInCharge = false;
    if (staffType === 'RN') {
      if (st.is_in_charge !== undefined) {
        resolvedInCharge = Boolean(st.is_in_charge);
      } else if (prevStaff) {
        resolvedInCharge = Boolean(prevStaff.is_in_charge);
      } else {
        const ladderNormIc = normalizeClinicalLadderCode(st.clinical_ladder, staffType, getDefaultLadderForStaffType(staffType));
        resolvedInCharge = parsedSkills.includes('In-Charge') || ladderNormIc.code === 'HEAD';
      }
    }

    const resolvedPinHash = (st.pin !== undefined && String(st.pin).trim() !== '')
      ? hashPin(st.pin)
      : String(st.pin_hash ?? prevStaff?.pin_hash ?? '');
    const rawLadderInput = st.clinical_ladder ?? prevStaff?.clinical_ladder ?? getDefaultLadderForStaffType(staffType);
    const ladderNorm = normalizeClinicalLadderCode(rawLadderInput, staffType, getDefaultLadderForStaffType(staffType));
    const ladderUpper = ladderNorm.isValid ? ladderNorm.code : getDefaultLadderForStaffType(staffType);
    const defaultStaffRole = staffType === 'PN' ? 'PN' : 'RN';
    const resolvedRole = String(
      st.rbac_role ?? st.system_role ?? prevStaff?.system_role ?? (ladderUpper === 'HEAD' ? 'HEAD_NURSE' : defaultStaffRole)
    ).toUpperCase();

    let resolvedMealGroupId;
    if (st.meal_group_id !== undefined) {
      resolvedMealGroupId = st.meal_group_id ? String(st.meal_group_id).trim() : null;
    } else if (!prevStaff) {
      resolvedMealGroupId = this._resolveDefaultMealGroupId(ladderUpper);
    } else {
      const prevLadder = String(prevStaff.clinical_ladder || '').toUpperCase();
      const prevGroupId = prevStaff.meal_group_id ? String(prevStaff.meal_group_id).trim() : null;
      if (prevLadder !== 'HEAD' && ladderUpper === 'HEAD' && (!prevGroupId || prevGroupId === 'MG-STD-HOSP')) {
        resolvedMealGroupId = this._resolveDefaultMealGroupId('HEAD');
      } else if (prevLadder === 'HEAD' && ladderUpper !== 'HEAD' && (!prevGroupId || prevGroupId === 'MG-HEAD-EXEMPT')) {
        resolvedMealGroupId = this._resolveDefaultMealGroupId(ladderUpper);
      } else if (!prevGroupId) {
        resolvedMealGroupId = this._resolveDefaultMealGroupId(ladderUpper);
      } else {
        resolvedMealGroupId = prevGroupId;
      }
    }

    const record = {
      staff_id: staffId,
      employee_code: String(st.employee_code ?? prevStaff?.employee_code ?? `EMP-${staffId}`).trim(),
      sap_id: String(st.sap_id ?? prevStaff?.sap_id ?? '').trim(),
      prefix: normalizeThaiPrefix(st.prefix ?? prevStaff?.prefix ?? (staffType === 'RN' ? 'พว.' : 'ผช.')),
      first_name: String(st.first_name ?? prevStaff?.first_name ?? '').trim(),
      last_name: String(st.last_name ?? prevStaff?.last_name ?? '').trim(),
      nickname: String(st.nickname ?? prevStaff?.nickname ?? '').trim(),
      staff_type: staffType,
      clinical_ladder: ladderUpper,
      license_no: staffType === 'RN' ? String(st.license_no ?? prevStaff?.license_no ?? '').trim() : '',
      license_expiry_date: staffType === 'RN' && (st.license_expiry_date ?? prevStaff?.license_expiry_date)
        ? String(st.license_expiry_date ?? prevStaff?.license_expiry_date).slice(0, 10)
        : null,
      primary_unit_id: String(st.primary_unit_id ?? prevStaff?.primary_unit_id ?? '').trim(),
      phone: String(st.phone ?? prevStaff?.phone ?? '').trim(),
      skills: parsedSkills,
      is_in_charge: resolvedInCharge,
      is_float_pool: st.is_float_pool !== undefined ? Boolean(st.is_float_pool) : Boolean(prevStaff?.is_float_pool),
      count_in_shift_quota: st.count_in_shift_quota !== undefined
        ? (st.count_in_shift_quota === null || st.count_in_shift_quota === '' || String(st.count_in_shift_quota).toLowerCase() === 'auto'
          ? null
          : Boolean(st.count_in_shift_quota && st.count_in_shift_quota !== '0' && String(st.count_in_shift_quota).toLowerCase() !== 'false'))
        : (prevStaff?.count_in_shift_quota === undefined ? null : prevStaff.count_in_shift_quota),
      base_off_quota: baseOffQuota,
      meal_group_id: resolvedMealGroupId,
      pin_hash: resolvedPinHash,
      system_role: resolvedRole,
      status: String(st.status ?? prevStaff?.status ?? 'ACTIVE').toUpperCase()
    };

    for (const sk of parsedSkills) {
      this.addSkill({ staff_type: staffType, skill_name: sk });
    }

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO m_nursing_staff (
          staff_id, employee_code, sap_id, prefix, first_name, last_name, nickname, staff_type,
          clinical_ladder, license_no, license_expiry_date, primary_unit_id,
          phone, skills_json, is_in_charge, is_float_pool, count_in_shift_quota, base_off_quota, meal_group_id, pin_hash, system_role, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(staff_id) DO UPDATE SET
          employee_code = excluded.employee_code,
          sap_id = excluded.sap_id,
          prefix = excluded.prefix,
          first_name = excluded.first_name,
          last_name = excluded.last_name,
          nickname = excluded.nickname,
          staff_type = excluded.staff_type,
          clinical_ladder = excluded.clinical_ladder,
          license_no = excluded.license_no,
          license_expiry_date = excluded.license_expiry_date,
          primary_unit_id = excluded.primary_unit_id,
          phone = excluded.phone,
          skills_json = excluded.skills_json,
          is_in_charge = excluded.is_in_charge,
          is_float_pool = excluded.is_float_pool,
          count_in_shift_quota = excluded.count_in_shift_quota,
          base_off_quota = excluded.base_off_quota,
          meal_group_id = excluded.meal_group_id,
          pin_hash = excluded.pin_hash,
          system_role = excluded.system_role,
          status = excluded.status
      `).run(
        record.staff_id, record.employee_code, record.sap_id, record.prefix, record.first_name, record.last_name, record.nickname,
        record.staff_type, record.clinical_ladder, record.license_no, record.license_expiry_date,
        record.primary_unit_id, record.phone, JSON.stringify(record.skills),
        record.is_in_charge ? 1 : 0, record.is_float_pool ? 1 : 0,
        record.count_in_shift_quota === null ? null : (record.count_in_shift_quota ? 1 : 0),
        record.base_off_quota, record.meal_group_id,
        record.pin_hash, record.system_role, record.status
      );
      this._syncStaffSkillsJunction(record.staff_id, record.staff_type, record.skills);
      if (record.primary_unit_id) {
        this.assignStaffToUnit(record.primary_unit_id, record.staff_id);
      }
      if (st.remove_previous_primary_unit) {
        const prevUnitToRemove = String(st.previous_primary_unit_id || prevStaff?.primary_unit_id || '').trim();
        if (prevUnitToRemove && prevUnitToRemove !== record.primary_unit_id) {
          this.unassignStaffFromUnit(prevUnitToRemove, record.staff_id);
        }
      }
      if (!st._skipAuthSync) {
        const existingAuthForStaff = st.auth_id
          ? this.getUserAuthById(st.auth_id)
          : this.getUserAuthByStaffId(record.staff_id);
        const fullDisplayName = `${record.prefix}${record.first_name} ${record.last_name}`.trim();
        this.upsertUserAuth({
          auth_id: existingAuthForStaff?.auth_id || st.auth_id || undefined,
          staff_id: record.staff_id,
          sap_id: record.sap_id,
          username: String(st.username || existingAuthForStaff?.username || record.employee_code || record.staff_id).trim().toLowerCase(),
          display_name: fullDisplayName,
          password: st.password || undefined,
          pin: st.pin || undefined,
          pin_hash: record.pin_hash || undefined,
          rbac_role: record.system_role,
          abac_unit_scope: Array.isArray(st.abac_unit_scope)
            ? st.abac_unit_scope
            : (existingAuthForStaff?.abac_unit_scope || []),
          is_active: record.status === 'ACTIVE'
        });
      }
      return this.getStaffById(record.staff_id);
    }

    const idx = this.mem.staff.findIndex(x => x.staff_id === record.staff_id);
    if (idx >= 0) this.mem.staff[idx] = record;
    else this.mem.staff.push(record);
    this._syncStaffSkillsJunction(record.staff_id, record.staff_type, record.skills);
    this._flushJson();
    if (record.primary_unit_id) {
      this.assignStaffToUnit(record.primary_unit_id, record.staff_id);
    }
    if (st.remove_previous_primary_unit) {
      const prevUnitToRemove = String(st.previous_primary_unit_id || prevStaff?.primary_unit_id || '').trim();
      if (prevUnitToRemove && prevUnitToRemove !== record.primary_unit_id) {
        this.unassignStaffFromUnit(prevUnitToRemove, record.staff_id);
      }
    }
    if (!st._skipAuthSync) {
      const existingAuthForStaff = st.auth_id
        ? this.getUserAuthById(st.auth_id)
        : this.getUserAuthByStaffId(record.staff_id);
      const fullDisplayName = `${record.prefix}${record.first_name} ${record.last_name}`.trim();
      this.upsertUserAuth({
        auth_id: existingAuthForStaff?.auth_id || st.auth_id || undefined,
        staff_id: record.staff_id,
        sap_id: record.sap_id,
        username: String(st.username || existingAuthForStaff?.username || record.employee_code || record.staff_id).trim().toLowerCase(),
        display_name: fullDisplayName,
        password: st.password || undefined,
        pin: st.pin || undefined,
        pin_hash: record.pin_hash || undefined,
        rbac_role: record.system_role,
        abac_unit_scope: Array.isArray(st.abac_unit_scope)
          ? st.abac_unit_scope
          : (existingAuthForStaff?.abac_unit_scope || []),
        is_active: record.status === 'ACTIVE'
      });
    }
    return this.getStaffById(record.staff_id);
  }

  // ==================== SYSTEM SETTINGS & SKILLS & PIN AUTH ====================
  getSettingsMap() {
    const map = {};
    if (this.sqliteDb) {
      const rows = this.sqliteDb.prepare('SELECT setting_key, setting_value FROM m_system_settings').all();
      for (const r of rows) map[r.setting_key] = r.setting_value;
      return map;
    }
    for (const [k, obj] of Object.entries(this.mem?.settings || {})) {
      map[k] = typeof obj === 'object' && obj !== null ? obj.value : obj;
    }
    return map;
  }

  getSetting(key, fallback = '') {
    const map = this.getSettingsMap();
    return map[key] !== undefined ? map[key] : fallback;
  }

  setSetting(key, value, descriptionTh = '') {
    const k = String(key || '').trim();
    if (!k) throw new Error('กรุณาระบุ setting_key');
    const v = String(value ?? '');
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO m_system_settings (setting_key, setting_value, description_th, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(setting_key) DO UPDATE SET
          setting_value = excluded.setting_value,
          description_th = CASE WHEN excluded.description_th != '' THEN excluded.description_th ELSE m_system_settings.description_th END,
          updated_at = excluded.updated_at
      `).run(k, v, descriptionTh, nowIso);
      return { setting_key: k, setting_value: v, updated_at: nowIso };
    }
    if (!this.mem.settings) this.mem.settings = {};
    const prevDesc = this.mem.settings[k]?.description_th || '';
    this.mem.settings[k] = { value: v, description_th: descriptionTh || prevDesc, updated_at: nowIso };
    this._flushJson();
    return { setting_key: k, setting_value: v, updated_at: nowIso };
  }

  getCompensationPolicy() {
    const defComp = SYSTEM_DEFAULTS.DEFAULT_COMPENSATION_POLICY;
    const map = this.getSettingsMap();
    const rnIc = Number(map.comp_rn_in_charge_rate ?? defComp.rn_in_charge_rate);
    const pnIc = Number(map.comp_pn_in_charge_rate ?? defComp.pn_in_charge_rate);
    const stdHrs = Number(map.comp_std_hours_per_day ?? defComp.std_hours_per_day);
    const stackRaw = String(map.comp_ot_stack_allowance ?? (defComp.ot_stack_shift_allowance ? '1' : '0')).trim().toLowerCase();
    const otStack = stackRaw === '1' || stackRaw === 'true';
    const rawHolidayMode = String(map.comp_holiday_pay_mode || defComp.holiday_pay_mode).trim().toUpperCase();
    const holidayPayMode = rawHolidayMode === 'EXPLICIT_OT_ONLY' ? 'EXPLICIT_OT_ONLY' : 'AUTO_HOLIDAY_OT';
    const rawOtCalcMode = String(map.comp_ot_calc_mode || defComp.ot_calc_mode || 'SHIFT_FLAG').trim().toUpperCase();
    const otCalcMode = rawOtCalcMode === 'HOURLY_NET_EXCESS' ? 'HOURLY_NET_EXCESS' : 'SHIFT_FLAG';
    return {
      rn_in_charge_rate: Number.isFinite(rnIc) && rnIc >= 0 ? rnIc : defComp.rn_in_charge_rate,
      pn_in_charge_rate: Number.isFinite(pnIc) && pnIc >= 0 ? pnIc : defComp.pn_in_charge_rate,
      ot_stack_shift_allowance: otStack,
      holiday_pay_mode: holidayPayMode,
      ot_calc_mode: otCalcMode,
      std_hours_per_day: Number.isFinite(stdHrs) && stdHrs > 0 ? stdHrs : defComp.std_hours_per_day
    };
  }

  updateCompensationPolicy(payload = {}) {
    const current = this.getCompensationPolicy();
    const nextRnIc = payload.rn_in_charge_rate !== undefined
      ? Math.max(0, Number(payload.rn_in_charge_rate) || 0)
      : current.rn_in_charge_rate;
    const nextPnIc = payload.pn_in_charge_rate !== undefined
      ? Math.max(0, Number(payload.pn_in_charge_rate) || 0)
      : current.pn_in_charge_rate;
    const nextStack = payload.ot_stack_shift_allowance !== undefined
      ? Boolean(payload.ot_stack_shift_allowance && payload.ot_stack_shift_allowance !== '0' && payload.ot_stack_shift_allowance !== 'false')
      : current.ot_stack_shift_allowance;
    const rawMode = payload.holiday_pay_mode !== undefined
      ? String(payload.holiday_pay_mode || '').trim().toUpperCase()
      : current.holiday_pay_mode;
    const nextHolidayMode = rawMode === 'EXPLICIT_OT_ONLY' ? 'EXPLICIT_OT_ONLY' : 'AUTO_HOLIDAY_OT';
    const rawOtCalc = payload.ot_calc_mode !== undefined
      ? String(payload.ot_calc_mode || '').trim().toUpperCase()
      : (current.ot_calc_mode || 'SHIFT_FLAG');
    const nextOtCalcMode = rawOtCalc === 'HOURLY_NET_EXCESS' ? 'HOURLY_NET_EXCESS' : 'SHIFT_FLAG';
    const nextStdHours = payload.std_hours_per_day !== undefined
      ? Math.min(24, Math.max(1, Number(payload.std_hours_per_day) || 8))
      : current.std_hours_per_day;

    this.setSetting('comp_rn_in_charge_rate', String(nextRnIc), 'ค่าหัวหน้าเวร (In-Charge) สำหรับ RN ต่อเวรติดดาว (บาท/เวร)');
    this.setSetting('comp_pn_in_charge_rate', String(nextPnIc), 'ค่าหัวหน้าเวร (In-Charge) สำหรับ PN ต่อเวร (บาท/เวร)');
    this.setSetting('comp_ot_stack_allowance', nextStack ? '1' : '0', 'บวกค่าผลัดซ้ำเมื่อขึ้นเวร OT (1=บวกค่าผลัด+OT แบบ Excel รพ., 0=ใช้เรต OT รวม)');
    this.setSetting('comp_holiday_pay_mode', nextHolidayMode, 'วิธีคิดค่าเวรวันหยุดนักขัตฤกษ์ (AUTO_HOLIDAY_OT หรือ EXPLICIT_OT_ONLY)');
    this.setSetting('comp_ot_calc_mode', nextOtCalcMode, 'วิธีคำนวณเงินล่วงเวลา OT (SHIFT_FLAG หรือ HOURLY_NET_EXCESS)');
    this.setSetting('comp_std_hours_per_day', String(nextStdHours), 'ชั่วโมงทำงานมาตรฐานต่อวันทำการ (ใช้คำนวณชม.มาตรฐานรายเดือน)');
    return this.getCompensationPolicy();
  }

  getSkills(staffType = null) {
    const normType = staffType ? (String(staffType).toUpperCase() === 'PN' ? 'PN' : 'RN') : null;
    if (this.sqliteDb) {
      const rows = normType
        ? this.sqliteDb.prepare('SELECT * FROM m_nursing_skills WHERE staff_type = ? AND is_active = 1 ORDER BY skill_name ASC').all(normType)
        : this.sqliteDb.prepare('SELECT * FROM m_nursing_skills WHERE is_active = 1 ORDER BY staff_type ASC, skill_name ASC').all();
      return rows.map(r => ({ ...r, is_active: Boolean(r.is_active) }));
    }
    let list = (this.mem?.skills || []).filter(s => s.is_active !== false);
    if (normType) list = list.filter(s => s.staff_type === normType);
    return list.sort((a, b) => a.skill_name.localeCompare(b.skill_name));
  }

  getSkillsByType() {
    const out = { RN: [], PN: [] };
    for (const row of this.getSkills()) {
      if (row.staff_type === 'PN') out.PN.push(row.skill_name);
      else out.RN.push(row.skill_name);
    }
    return out;
  }

  addSkill({ staff_type = 'RN', skill_name }) {
    const name = String(skill_name || '').trim();
    if (!name) return null;
    const type = String(staff_type || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT OR IGNORE INTO m_nursing_skills (staff_type, skill_name, is_active, created_at)
        VALUES (?, ?, 1, ?)
      `).run(type, name, nowIso);
      return this.sqliteDb.prepare('SELECT * FROM m_nursing_skills WHERE staff_type = ? AND skill_name = ?').get(type, name);
    }
    if (!Array.isArray(this.mem.skills)) this.mem.skills = [];
    const exists = this.mem.skills.find(s => s.staff_type === type && s.skill_name.toLowerCase() === name.toLowerCase());
    if (exists) return exists;
    const created = { skill_id: Date.now() + Math.floor(Math.random() * 1000), staff_type: type, skill_name: name, is_active: true, created_at: nowIso };
    this.mem.skills.push(created);
    this._flushJson();
    return created;
  }

  verifyStaffPin(staff, inputPin) {
    if (!staff) return false;
    const pin = String(inputPin ?? '').trim();
    if (!pin) return false;
    if (staff.pin_hash) {
      return verifyPinHash(pin, staff.pin_hash);
    }
    const digits = String(staff.phone || '').replace(/\D/g, '');
    const fallbackPin = digits.length >= 4 ? digits.slice(-4) : '';
    return Boolean(fallbackPin) && pin === fallbackPin;
  }

  verifyMasterAdminPin(inputPin) {
    const pin = String(inputPin ?? '').trim();
    if (!pin) return false;
    const storedHash = this.getSetting('clear_roster_password_hash', '');
    if (storedHash && verifyPinHash(pin, storedHash)) return true;
    const envMaster = String(process.env.CLEAR_ROSTER_PASSWORD || '').trim();
    if (envMaster && pin === envMaster) return true;
    return false;
  }

  /**
   * ย้ายดาวหัวหน้าเวร (IN_CHARGE ⭐) อัตโนมัติภายในกะเดียวกันของวันนั้น (1 กะ = 1 ดาวเสมอ)
   */
  clearOtherInChargeInShift(unitId, workDate, shiftCode, keepStaffId) {
    const dateIso = String(workDate).slice(0, 10);
    const upperShift = String(shiftCode || '').toUpperCase();
    const nowIso = new Date().toISOString();

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        UPDATE nurse_roster_schedules
        SET duty_role = 'BEDSIDE',
            assigned_zone = CASE WHEN assigned_zone = 'หัวหน้าเวรรวม (In-Charge)' THEN '' ELSE assigned_zone END,
            updated_at = ?
        WHERE unit_id = ?
          AND work_date = ?
          AND shift_code = ?
          AND staff_id != ?
          AND duty_role = 'IN_CHARGE'
      `).run(nowIso, unitId, dateIso, upperShift, keepStaffId);
      return;
    }

    if (!this.mem || !Array.isArray(this.mem.roster)) return;
    let changed = false;
    for (const r of this.mem.roster) {
      if (r.unit_id === unitId && r.work_date === dateIso && r.shift_code === upperShift && r.staff_id !== keepStaffId && r.duty_role === 'IN_CHARGE') {
        r.duty_role = 'BEDSIDE';
        if (r.assigned_zone === 'หัวหน้าเวรรวม (In-Charge)') r.assigned_zone = '';
        r.updated_at = nowIso;
        changed = true;
      }
    }
    if (changed) this._flushJson();
  }

  normalizeSingleInChargePerShift() {
    if (this.sqliteDb) {
      const dupGroups = this.sqliteDb.prepare(`
        SELECT unit_id, work_date, shift_code
        FROM nurse_roster_schedules
        WHERE shift_code IN ('D', 'N') AND duty_role = 'IN_CHARGE'
        GROUP BY unit_id, work_date, shift_code
        HAVING COUNT(*) > 1
      `).all();
      for (const g of dupGroups) {
        const keeper = this.sqliteDb.prepare(`
          SELECT r.staff_id
          FROM nurse_roster_schedules r
          LEFT JOIN m_nursing_staff s ON s.staff_id = r.staff_id
          WHERE r.unit_id = ? AND r.work_date = ? AND r.shift_code = ? AND r.duty_role = 'IN_CHARGE'
          ORDER BY CASE s.clinical_ladder WHEN 'HEAD' THEN 1 WHEN 'SR_RN' THEN 2 WHEN 'RN' THEN 3 WHEN 'NEW_RN' THEN 4 ELSE 5 END, r.staff_id ASC
          LIMIT 1
        `).get(g.unit_id, g.work_date, g.shift_code);
        if (keeper) {
          this.clearOtherInChargeInShift(g.unit_id, g.work_date, g.shift_code, keeper.staff_id);
        }
      }
      return;
    }

    if (!this.mem || !Array.isArray(this.mem.roster)) return;
    const seen = new Set();
    let changed = false;
    for (const r of this.mem.roster) {
      if ((r.shift_code === 'D' || r.shift_code === 'N') && r.duty_role === 'IN_CHARGE') {
        const key = `${r.unit_id}::${r.work_date}::${r.shift_code}`;
        if (seen.has(key)) {
          r.duty_role = 'BEDSIDE';
          if (r.assigned_zone === 'หัวหน้าเวรรวม (In-Charge)') r.assigned_zone = '';
          changed = true;
        } else {
          seen.add(key);
        }
      }
    }
    if (changed) this._flushJson();
  }

  // ==================== ADJUSTABLE MONTHLY OFF QUOTAS (+/-) ====================
  getMonthlyQuotasMap(monthStr) {
    const map = {};
    if (this.sqliteDb) {
      const rows = this.sqliteDb.prepare('SELECT staff_id, off_quota FROM nurse_monthly_off_quotas WHERE month_str = ?').all(monthStr);
      for (const r of rows) {
        map[r.staff_id] = Number(r.off_quota);
      }
      return map;
    }
    const prefix = `${monthStr}::`;
    for (const [k, val] of Object.entries(this.mem.monthlyQuotas || {})) {
      if (k.startsWith(prefix)) {
        map[k.slice(prefix.length)] = Number(val);
      }
    }
    return map;
  }

  getEffectiveStaffOffQuota(staffId, monthStr) {
    const monthMap = this.getMonthlyQuotasMap(monthStr);
    if (monthMap[staffId] !== undefined) {
      return monthMap[staffId];
    }
    const staff = this.getStaffById(staffId);
    if (staff && staff.base_off_quota !== null && staff.base_off_quota !== undefined) {
      return Number(staff.base_off_quota);
    }
    const unit = staff ? this.getUnitById(staff.primary_unit_id) : null;
    return Number(unit?.default_off_quota ?? RULES.DEFAULT_MONTHLY_OFF_QUOTA);
  }

  adjustStaffMonthlyOffQuota(staffId, monthStr, { delta = null, exactQuota = null } = {}) {
    const current = this.getEffectiveStaffOffQuota(staffId, monthStr);
    let nextQuota = current;
    if (exactQuota !== null && exactQuota !== undefined && exactQuota !== '') {
      nextQuota = Number(exactQuota);
    } else if (delta !== null && delta !== undefined) {
      nextQuota = current + Number(delta);
    }
    nextQuota = Math.min(31, Math.max(0, Math.round(isNaN(nextQuota) ? current : nextQuota)));
    const nowIso = new Date().toISOString();

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO nurse_monthly_off_quotas (staff_id, month_str, off_quota, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(staff_id, month_str) DO UPDATE SET
          off_quota = excluded.off_quota,
          updated_at = excluded.updated_at
      `).run(staffId, monthStr, nextQuota, nowIso);
      return { staff_id: staffId, month: monthStr, previous_quota: current, off_quota: nextQuota };
    }

    if (!this.mem.monthlyQuotas) this.mem.monthlyQuotas = {};
    this.mem.monthlyQuotas[`${monthStr}::${staffId}`] = nextQuota;
    this._flushJson();
    return { staff_id: staffId, month: monthStr, previous_quota: current, off_quota: nextQuota };
  }

  // ==================== ADJUSTABLE ROLE-SPECIFIC (RN / PN) & SHIFT QUOTAS (+/-) ====================
  _normalizeDailyQuotaRow(r) {
    if (!r) return null;
    const numOrNull = (v) => (v !== null && v !== undefined && v !== '') ? Number(v) : null;
    return {
      min_rn_day: numOrNull(r.min_rn_day),
      max_rn_day: numOrNull(r.max_rn_day),
      min_pn_day: numOrNull(r.min_pn_day),
      max_pn_day: numOrNull(r.max_pn_day),
      min_rn_night: numOrNull(r.min_rn_night),
      max_rn_night: numOrNull(r.max_rn_night),
      min_pn_night: numOrNull(r.min_pn_night),
      max_pn_night: numOrNull(r.max_pn_night),
      quota_total_day: numOrNull(r.quota_total_day),
      quota_total_night: numOrNull(r.quota_total_night),
      max_rn_off_override: numOrNull(r.max_rn_off_override),
      max_pn_off_override: numOrNull(r.max_pn_off_override),
      max_off_override: numOrNull(r.max_off_override)
    };
  }

  getDailyShiftQuotasMap(unitId, startDate, endDate) {
    const map = {};
    if (this.sqliteDb) {
      const rows = this.sqliteDb.prepare(`
        SELECT *
        FROM nurse_daily_shift_quotas
        WHERE unit_id = ? AND work_date >= ? AND work_date <= ?
      `).all(unitId, startDate, endDate);
      for (const r of rows) {
        map[r.work_date] = this._normalizeDailyQuotaRow(r);
      }
      return map;
    }

    const prefix = `${unitId}::`;
    for (const [k, val] of Object.entries(this.mem.dailyShiftQuotas || {})) {
      if (!k.startsWith(prefix)) continue;
      const d = k.slice(prefix.length);
      if (d >= startDate && d <= endDate) {
        map[d] = this._normalizeDailyQuotaRow(val);
      }
    }
    return map;
  }

  adjustUnitShiftQuota(unitId, { shiftCode, target, delta = null, exactQuota = null } = {}) {
    const unit = this.getUnitById(unitId);
    if (!unit) throw new Error('ไม่พบข้อมูลแผนก');

    const upper = String(target || shiftCode || 'D').toUpperCase();
    const patch = { ...unit };
    const computeNext = (cur, floor = 0, cap = 60) => {
      let n = cur;
      if (exactQuota !== null && exactQuota !== undefined && exactQuota !== '') n = Number(exactQuota);
      else if (delta !== null && delta !== undefined) n = cur + Number(delta);
      return Math.min(cap, Math.max(floor, Math.round(isNaN(n) ? cur : n)));
    };

    let prevVal;
    let nextVal;

    if (upper === 'RN_D') {
      const band = Math.max(0, unit.max_rn_day - unit.min_rn_day);
      prevVal = unit.max_rn_day;
      const newMin = computeNext(unit.min_rn_day, 1);
      patch.min_rn_day = newMin;
      patch.max_rn_day = exactQuota !== null && exactQuota !== undefined && exactQuota !== '' ? newMin : newMin + band;
      nextVal = patch.max_rn_day;
      patch.quota_total_day = patch.max_rn_day + patch.max_pn_day;
    } else if (upper === 'RN_D_MIN') {
      prevVal = unit.min_rn_day;
      nextVal = computeNext(unit.min_rn_day, 1);
      patch.min_rn_day = nextVal;
      if (patch.max_rn_day < nextVal) patch.max_rn_day = nextVal;
      patch.quota_total_day = patch.max_rn_day + patch.max_pn_day;
    } else if (upper === 'RN_D_MAX') {
      prevVal = unit.max_rn_day;
      nextVal = computeNext(unit.max_rn_day, 1);
      patch.max_rn_day = nextVal;
      if (patch.min_rn_day > nextVal) patch.min_rn_day = nextVal;
      patch.quota_total_day = patch.max_rn_day + patch.max_pn_day;
    } else if (upper === 'PN_D' || upper === 'PN_D_MIN' || upper === 'PN_D_MAX') {
      if (upper === 'PN_D_MIN') {
        prevVal = unit.min_pn_day;
        nextVal = computeNext(unit.min_pn_day, 0);
        patch.min_pn_day = nextVal;
        if (patch.max_pn_day < nextVal) patch.max_pn_day = nextVal;
      } else if (upper === 'PN_D_MAX') {
        prevVal = unit.max_pn_day;
        nextVal = computeNext(unit.max_pn_day, 0);
        patch.max_pn_day = nextVal;
        if (patch.min_pn_day > nextVal) patch.min_pn_day = nextVal;
      } else {
        const band = Math.max(0, unit.max_pn_day - unit.min_pn_day);
        prevVal = unit.max_pn_day;
        const newMin = computeNext(unit.min_pn_day, 0);
        patch.min_pn_day = newMin;
        patch.max_pn_day = exactQuota !== null && exactQuota !== undefined && exactQuota !== '' ? newMin : newMin + band;
        nextVal = patch.max_pn_day;
      }
      patch.quota_total_day = patch.max_rn_day + patch.max_pn_day;
    } else if (upper === 'RN_N' || upper === 'RN_N_MIN' || upper === 'RN_N_MAX') {
      if (upper === 'RN_N_MIN') {
        prevVal = unit.min_rn_night;
        nextVal = computeNext(unit.min_rn_night, 0);
        patch.min_rn_night = nextVal;
        if (patch.max_rn_night < nextVal) patch.max_rn_night = nextVal;
      } else if (upper === 'RN_N_MAX') {
        prevVal = unit.max_rn_night;
        nextVal = computeNext(unit.max_rn_night, 0);
        patch.max_rn_night = nextVal;
        if (patch.min_rn_night > nextVal) patch.min_rn_night = nextVal;
      } else {
        const band = Math.max(0, unit.max_rn_night - unit.min_rn_night);
        prevVal = unit.max_rn_night;
        const newMin = computeNext(unit.min_rn_night, 0);
        patch.min_rn_night = newMin;
        patch.max_rn_night = exactQuota !== null && exactQuota !== undefined && exactQuota !== '' ? newMin : newMin + band;
        nextVal = patch.max_rn_night;
      }
      patch.quota_total_night = patch.max_rn_night + patch.max_pn_night;
    } else if (upper === 'PN_N' || upper === 'PN_N_MIN' || upper === 'PN_N_MAX') {
      if (upper === 'PN_N_MIN') {
        prevVal = unit.min_pn_night;
        nextVal = computeNext(unit.min_pn_night, 0);
        patch.min_pn_night = nextVal;
        if (patch.max_pn_night < nextVal) patch.max_pn_night = nextVal;
      } else if (upper === 'PN_N_MAX') {
        prevVal = unit.max_pn_night;
        nextVal = computeNext(unit.max_pn_night, 0);
        patch.max_pn_night = nextVal;
        if (patch.min_pn_night > nextVal) patch.min_pn_night = nextVal;
      } else {
        const band = Math.max(0, unit.max_pn_night - unit.min_pn_night);
        prevVal = unit.max_pn_night;
        const newMin = computeNext(unit.min_pn_night, 0);
        patch.min_pn_night = newMin;
        patch.max_pn_night = exactQuota !== null && exactQuota !== undefined && exactQuota !== '' ? newMin : newMin + band;
        nextVal = patch.max_pn_night;
      }
      patch.quota_total_night = patch.max_rn_night + patch.max_pn_night;
    } else {
      // โหมดปรับยอดรวมกะ D หรือ N โดยตรง
      const field = upper === 'N' ? 'quota_total_night' : 'quota_total_day';
      const minFloor = upper === 'N' ? 0 : 1;
      prevVal = Number(unit[field]);
      nextVal = computeNext(prevVal, minFloor);
      patch[field] = nextVal;
    }

    const updatedUnit = this.upsertUnit(patch);
    return {
      unit_id: unitId,
      target: upper,
      shift_code: upper,
      previous_quota: prevVal,
      shift_quota: nextVal,
      unit: updatedUnit
    };
  }

  adjustDailyShiftQuota(unitId, workDate, { target = 'D', delta = null, exactQuota = null, resetOverride = false } = {}) {
    const unit = this.getUnitById(unitId);
    if (!unit) throw new Error('ไม่พบข้อมูลแผนก');
    const dateIso = String(workDate).slice(0, 10);

    if (resetOverride) {
      if (this.sqliteDb) {
        this.sqliteDb.prepare('DELETE FROM nurse_daily_shift_quotas WHERE unit_id = ? AND work_date = ?').run(unitId, dateIso);
      } else if (this.mem.dailyShiftQuotas) {
        delete this.mem.dailyShiftQuotas[`${unitId}::${dateIso}`];
        this._flushJson();
      }
      return { unit_id: unitId, work_date: dateIso, reset: true };
    }

    const activeStaff = this.getStaff({ unitId, activeOnly: true });
    const activeStaffCount = activeStaff.length;
    const activeRnCount = activeStaff.filter(s => s.staff_type === 'RN').length;
    const activePnCount = activeStaffCount - activeRnCount;

    const currentMap = this.getDailyShiftQuotasMap(unitId, dateIso, dateIso);
    const curRow = currentMap[dateIso] || this._normalizeDailyQuotaRow({});

    const effMinRnD = curRow.min_rn_day !== null ? curRow.min_rn_day : unit.min_rn_day;
    const effMaxRnD = curRow.max_rn_day !== null ? curRow.max_rn_day : unit.max_rn_day;
    const effMinPnD = curRow.min_pn_day !== null ? curRow.min_pn_day : unit.min_pn_day;
    const effMaxPnD = curRow.max_pn_day !== null ? curRow.max_pn_day : unit.max_pn_day;

    const effMinRnN = curRow.min_rn_night !== null ? curRow.min_rn_night : unit.min_rn_night;
    const effMaxRnN = curRow.max_rn_night !== null ? curRow.max_rn_night : unit.max_rn_night;
    const effMinPnN = curRow.min_pn_night !== null ? curRow.min_pn_night : unit.min_pn_night;
    const effMaxPnN = curRow.max_pn_night !== null ? curRow.max_pn_night : unit.max_pn_night;

    const effD = curRow.quota_total_day !== null ? curRow.quota_total_day : (effMaxRnD + effMaxPnD);
    const effN = curRow.quota_total_night !== null ? curRow.quota_total_night : (effMaxRnN + effMaxPnN);
    const effRnOff = curRow.max_rn_off_override !== null
      ? curRow.max_rn_off_override
      : Math.max(0, activeRnCount - (effMinRnD + effMinRnN));
    const effPnOff = curRow.max_pn_off_override !== null
      ? curRow.max_pn_off_override
      : Math.max(0, activePnCount - (effMinPnD + effMinPnN));
    const effOff = curRow.max_off_override !== null
      ? curRow.max_off_override
      : Math.max(0, activeStaffCount - ((curRow.quota_total_day !== null ? effD : (effMinRnD + effMinPnD)) + (curRow.quota_total_night !== null ? effN : (effMinRnN + effMinPnN))));

    const computeNext = (cur, floor = 0, cap = 60) => {
      let n = cur;
      if (exactQuota !== null && exactQuota !== undefined && exactQuota !== '') n = Number(exactQuota);
      else if (delta !== null && delta !== undefined) n = cur + Number(delta);
      return Math.min(cap, Math.max(floor, Math.round(isNaN(n) ? cur : n)));
    };

    const upperTarget = String(target || 'D').toUpperCase();
    let prevVal;
    let nextVal;

    if (upperTarget === 'RN_D_MIN') {
      prevVal = effMinRnD;
      nextVal = computeNext(effMinRnD, 1);
      curRow.min_rn_day = nextVal;
      curRow.max_rn_day = Math.max(effMaxRnD, nextVal);
      curRow.quota_total_day = curRow.max_rn_day + effMaxPnD;
    } else if (upperTarget === 'RN_D_MAX' || upperTarget === 'RN_D') {
      prevVal = effMaxRnD;
      nextVal = computeNext(effMaxRnD, 1);
      curRow.max_rn_day = nextVal;
      curRow.min_rn_day = upperTarget === 'RN_D' ? Math.min(effMinRnD, nextVal) : Math.min(effMinRnD, nextVal);
      if (upperTarget === 'RN_D' && effMinRnD === effMaxRnD) curRow.min_rn_day = nextVal;
      curRow.quota_total_day = curRow.max_rn_day + effMaxPnD;
    } else if (upperTarget === 'PN_D' || upperTarget === 'PN_D_MIN' || upperTarget === 'PN_D_MAX') {
      prevVal = effMaxPnD;
      nextVal = computeNext(effMaxPnD, 0);
      curRow.min_pn_day = upperTarget === 'PN_D_MAX' ? Math.min(effMinPnD, nextVal) : nextVal;
      curRow.max_pn_day = upperTarget === 'PN_D_MIN' ? Math.max(effMaxPnD, nextVal) : nextVal;
      curRow.quota_total_day = effMaxRnD + curRow.max_pn_day;
    } else if (upperTarget === 'RN_N' || upperTarget === 'RN_N_MIN' || upperTarget === 'RN_N_MAX') {
      prevVal = effMaxRnN;
      nextVal = computeNext(effMaxRnN, 0);
      curRow.min_rn_night = upperTarget === 'RN_N_MAX' ? Math.min(effMinRnN, nextVal) : nextVal;
      curRow.max_rn_night = upperTarget === 'RN_N_MIN' ? Math.max(effMaxRnN, nextVal) : nextVal;
      curRow.quota_total_night = curRow.max_rn_night + effMaxPnN;
    } else if (upperTarget === 'PN_N' || upperTarget === 'PN_N_MIN' || upperTarget === 'PN_N_MAX') {
      prevVal = effMaxPnN;
      nextVal = computeNext(effMaxPnN, 0);
      curRow.min_pn_night = upperTarget === 'PN_N_MAX' ? Math.min(effMinPnN, nextVal) : nextVal;
      curRow.max_pn_night = upperTarget === 'PN_N_MIN' ? Math.max(effMaxPnN, nextVal) : nextVal;
      curRow.quota_total_night = effMaxRnN + curRow.max_pn_night;
    } else if (upperTarget === 'RN_OFF') {
      prevVal = effRnOff;
      nextVal = computeNext(effRnOff, 0, activeRnCount);
      curRow.max_rn_off_override = nextVal;
    } else if (upperTarget === 'PN_OFF') {
      prevVal = effPnOff;
      nextVal = computeNext(effPnOff, 0, activePnCount);
      curRow.max_pn_off_override = nextVal;
    } else if (upperTarget === 'D') {
      prevVal = effD;
      nextVal = computeNext(effD, 1);
      curRow.quota_total_day = nextVal;
    } else if (upperTarget === 'N') {
      prevVal = effN;
      nextVal = computeNext(effN, 0);
      curRow.quota_total_night = nextVal;
    } else if (upperTarget === 'OFF') {
      prevVal = effOff;
      nextVal = computeNext(effOff, 0, activeStaffCount);
      curRow.max_off_override = nextVal;
    } else {
      throw new Error(`ประเภทโควตารายวันไม่ถูกต้อง: ${upperTarget}`);
    }

    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO nurse_daily_shift_quotas (
          unit_id, work_date,
          min_rn_day, max_rn_day, min_pn_day, max_pn_day,
          min_rn_night, max_rn_night, min_pn_night, max_pn_night,
          quota_total_day, quota_total_night,
          max_rn_off_override, max_pn_off_override, max_off_override,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(unit_id, work_date) DO UPDATE SET
          min_rn_day = excluded.min_rn_day,
          max_rn_day = excluded.max_rn_day,
          min_pn_day = excluded.min_pn_day,
          max_pn_day = excluded.max_pn_day,
          min_rn_night = excluded.min_rn_night,
          max_rn_night = excluded.max_rn_night,
          min_pn_night = excluded.min_pn_night,
          max_pn_night = excluded.max_pn_night,
          quota_total_day = excluded.quota_total_day,
          quota_total_night = excluded.quota_total_night,
          max_rn_off_override = excluded.max_rn_off_override,
          max_pn_off_override = excluded.max_pn_off_override,
          max_off_override = excluded.max_off_override,
          updated_at = excluded.updated_at
      `).run(
        unitId, dateIso,
        curRow.min_rn_day, curRow.max_rn_day, curRow.min_pn_day, curRow.max_pn_day,
        curRow.min_rn_night, curRow.max_rn_night, curRow.min_pn_night, curRow.max_pn_night,
        curRow.quota_total_day, curRow.quota_total_night,
        curRow.max_rn_off_override, curRow.max_pn_off_override, curRow.max_off_override,
        nowIso
      );
    } else {
      if (!this.mem.dailyShiftQuotas) this.mem.dailyShiftQuotas = {};
      this.mem.dailyShiftQuotas[`${unitId}::${dateIso}`] = { ...curRow, updated_at: nowIso };
      this._flushJson();
    }

    return {
      unit_id: unitId,
      work_date: dateIso,
      target: upperTarget,
      previous_quota: prevVal,
      new_quota: nextVal,
      daily_override: curRow
    };
  }

  // ==================== ROSTER SCHEDULES ====================
  getRosterRange({ unitId = null, startDate, endDate }) {
    if (this.sqliteDb) {
      let sql = 'SELECT * FROM nurse_roster_schedules WHERE work_date >= ? AND work_date <= ?';
      const params = [startDate, endDate];
      if (unitId) {
        sql += ' AND unit_id = ?';
        params.push(unitId);
      }
      sql += ' ORDER BY work_date ASC, staff_id ASC';
      return this.sqliteDb.prepare(sql).all(...params).map(r => ({
        ...r,
        is_overtime: Boolean(r.is_overtime),
        ot_in_quota: Boolean(r.ot_in_quota),
        is_adhoc: Boolean(r.is_adhoc)
      }));
    }
    return this.mem.roster.filter(r => {
      if (r.work_date < startDate || r.work_date > endDate) return false;
      if (unitId && r.unit_id !== unitId) return false;
      return true;
    }).map(r => ({
      ...r,
      is_overtime: Boolean(r.is_overtime),
      ot_in_quota: Boolean(r.ot_in_quota),
      is_adhoc: Boolean(r.is_adhoc)
    }));
  }

  _prepareUpsertRosterStmt() {
    if (!this.sqliteDb) return null;
    return this.sqliteDb.prepare(`
      INSERT INTO nurse_roster_schedules (
        unit_id, staff_id, work_date, shift_code, shift_start_at, shift_end_at,
        duty_role, assigned_zone, is_overtime, ot_in_quota, roster_status, note, badge_color,
        custom_start_time, custom_end_time, is_adhoc, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(staff_id, work_date) DO UPDATE SET
        unit_id = excluded.unit_id,
        shift_code = excluded.shift_code,
        shift_start_at = excluded.shift_start_at,
        shift_end_at = excluded.shift_end_at,
        duty_role = excluded.duty_role,
        assigned_zone = excluded.assigned_zone,
        is_overtime = excluded.is_overtime,
        ot_in_quota = excluded.ot_in_quota,
        roster_status = excluded.roster_status,
        note = excluded.note,
        badge_color = excluded.badge_color,
        custom_start_time = excluded.custom_start_time,
        custom_end_time = excluded.custom_end_time,
        is_adhoc = excluded.is_adhoc,
        updated_at = excluded.updated_at
    `);
  }

  upsertRosterCell(cell, options = {}) {
    const shiftMap = options.shiftMap || this.getShiftMap();
    const shiftCode = String(cell.shift_code || '').toUpperCase();
    if (!shiftCode || shiftCode === 'CLEAR' || shiftCode === '-') {
      return this.deleteRosterCell(cell.staff_id, cell.work_date);
    }
    const shiftDef = shiftMap[shiftCode];
    if (!shiftDef) {
      throw new Error(`รหัสกะไม่ถูกต้อง: ${shiftCode}`);
    }

    const hmRe = /^([01]\d|2[0-3]):[0-5]\d$/;
    const rawCStart = String(cell.custom_start_time || '').trim();
    const rawCEnd = String(cell.custom_end_time || '').trim();
    const resolvedCStart = (hmRe.test(rawCStart) && hmRe.test(rawCEnd)) ? rawCStart : '';
    const resolvedCEnd = (hmRe.test(rawCStart) && hmRe.test(rawCEnd)) ? rawCEnd : '';

    const win = computeShiftWindow(cell.work_date, shiftDef, resolvedCStart, resolvedCEnd);
    const nowIso = new Date().toISOString();
    const resolvedDutyRole = shiftDef.shift_category === 'WORK'
      ? String(cell.duty_role || 'BEDSIDE').toUpperCase()
      : 'NONE';
    const resolvedZone = String(
      cell.assigned_zone || (resolvedDutyRole === 'IN_CHARGE' ? DUTY_ROLE_LABELS.IN_CHARGE_ZONE : '')
    ).trim();
    const rawCellColor = String(cell.badge_color || '').trim();
    const resolvedBadgeColor = /^#[0-9a-fA-F]{6}$/.test(rawCellColor) ? rawCellColor.toLowerCase() : '';
    const isOt = shiftDef.shift_category === 'WORK' ? Boolean(cell.is_overtime) : false;
    const isOtInQuota = isOt ? Boolean(cell.ot_in_quota) : false;
    const entry = {
      unit_id: String(cell.unit_id).trim(),
      staff_id: String(cell.staff_id).trim(),
      work_date: String(cell.work_date).slice(0, 10),
      shift_code: shiftCode,
      shift_start_at: win.startAt,
      shift_end_at: win.endAt,
      duty_role: resolvedDutyRole,
      assigned_zone: resolvedZone,
      is_overtime: isOt,
      ot_in_quota: isOtInQuota,
      roster_status: String(cell.roster_status || 'DRAFT').toUpperCase(),
      note: String(cell.note || '').trim(),
      badge_color: resolvedBadgeColor,
      custom_start_time: resolvedCStart,
      custom_end_time: resolvedCEnd,
      is_adhoc: Boolean(cell.is_adhoc || (resolvedCStart && resolvedCEnd)),
      updated_at: nowIso
    };

    if (this.sqliteDb) {
      const stmt = options.stmt || this._prepareUpsertRosterStmt();
      stmt.run(
        entry.unit_id, entry.staff_id, entry.work_date, entry.shift_code,
        entry.shift_start_at, entry.shift_end_at, entry.duty_role, entry.assigned_zone,
        entry.is_overtime ? 1 : 0, entry.ot_in_quota ? 1 : 0, entry.roster_status, entry.note, entry.badge_color,
        entry.custom_start_time, entry.custom_end_time, entry.is_adhoc ? 1 : 0, entry.updated_at
      );
      return entry;
    }

    const idx = this.mem.roster.findIndex(r => r.staff_id === entry.staff_id && r.work_date === entry.work_date);
    if (idx >= 0) this.mem.roster[idx] = { ...this.mem.roster[idx], ...entry };
    else this.mem.roster.push({ roster_id: Date.now() + Math.random(), ...entry });
    if (!options.skipFlush) this._flushJson();
    return entry;
  }

  bulkUpsertRoster(cells = []) {
    if (!Array.isArray(cells) || cells.length === 0) return 0;
    const shiftMap = this.getShiftMap();
    if (this.sqliteDb) {
      const stmt = this._prepareUpsertRosterStmt();
      this.sqliteDb.exec('BEGIN');
      try {
        for (const c of cells) {
          this.upsertRosterCell(c, { shiftMap, stmt });
        }
        this.sqliteDb.exec('COMMIT');
      } catch (err) {
        this.sqliteDb.exec('ROLLBACK');
        throw err;
      }
      return cells.length;
    }
    for (const c of cells) {
      this.upsertRosterCell(c, { shiftMap, skipFlush: true });
    }
    this._flushJson();
    return cells.length;
  }

  deleteRosterCell(staffId, workDate) {
    if (this.sqliteDb) {
      this.sqliteDb.prepare('DELETE FROM nurse_roster_schedules WHERE staff_id = ? AND work_date = ?').run(staffId, workDate);
      return { deleted: true };
    }
    this.mem.roster = this.mem.roster.filter(r => !(r.staff_id === staffId && r.work_date === workDate));
    this._flushJson();
    return { deleted: true };
  }

  clearUnitMonthRoster(unitId, monthPrefix) {
    const startDate = `${monthPrefix}-01`;
    const endDate = `${monthPrefix}-31`;
    if (this.sqliteDb) {
      this.sqliteDb.prepare('DELETE FROM nurse_roster_schedules WHERE unit_id = ? AND work_date >= ? AND work_date <= ?').run(unitId, startDate, endDate);
      return;
    }
    this.mem.roster = this.mem.roster.filter(r => !(r.unit_id === unitId && r.work_date >= startDate && r.work_date <= endDate));
    this._flushJson();
  }

  publishUnitMonthRoster(unitId, monthPrefix) {
    const startDate = `${monthPrefix}-01`;
    const endDate = `${monthPrefix}-31`;
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      const info = this.sqliteDb.prepare(`
        UPDATE nurse_roster_schedules
        SET roster_status = 'PUBLISHED', updated_at = ?
        WHERE unit_id = ? AND work_date >= ? AND work_date <= ?
      `).run(nowIso, unitId, startDate, endDate);
      return info.changes || 0;
    }
    let count = 0;
    this.mem.roster.forEach(r => {
      if (r.unit_id === unitId && r.work_date >= startDate && r.work_date <= endDate) {
        r.roster_status = 'PUBLISHED';
        r.updated_at = nowIso;
        count++;
      }
    });
    this._flushJson();
    return count;
  }

  // ==================== SHIFT SWAPS, BOOKINGS & PRE-OFF REQUESTS ====================
  getSwaps(unitId = null) {
    if (this.sqliteDb) {
      if (unitId) {
        return this.sqliteDb.prepare('SELECT * FROM nurse_shift_swap_requests WHERE unit_id = ? ORDER BY created_at DESC').all(unitId);
      }
      return this.sqliteDb.prepare('SELECT * FROM nurse_shift_swap_requests ORDER BY created_at DESC').all();
    }
    const list = unitId ? this.mem.swaps.filter(s => s.unit_id === unitId) : [...this.mem.swaps];
    return list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  getSwapById(swapId) {
    return this.getSwaps().find(s => s.swap_id === swapId) || null;
  }

  _getThaiYYMMDD() {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Bangkok',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date());
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    return `${String(map.year || '').slice(-2)}${map.month}${map.day}`;
  }

  _nextSwapRequestId(requestType = REQUEST_TYPES.SWAP) {
    const datePart = this._getThaiYYMMDD();
    const prefix = getRequestIdPrefix(requestType);
    // นับเลข Running 5 หลักรวมต่อวันข้ามทุก Prefix (SHB/SHO/SHS/SHC/SHR รวมถึงรหัสเดิม SWP ในวันเดียวกัน)
    const idPattern = new RegExp(`^(?:SH[A-Z]|SWP)-${datePart}-(\\d+)$`);
    let maxSeq = 0;
    if (this.sqliteDb) {
      const rows = this.sqliteDb
        .prepare('SELECT swap_id FROM nurse_shift_swap_requests WHERE swap_id LIKE ?')
        .all(`%-${datePart}-%`);
      for (const r of rows) {
        const m = String(r.swap_id || '').match(idPattern);
        if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
      }
    } else {
      for (const s of (this.mem.swaps || [])) {
        const m = String(s.swap_id || '').match(idPattern);
        if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
      }
    }
    return `${prefix}-${datePart}-${String(maxSeq + 1).padStart(5, '0')}`;
  }

  createSwapRequest(reqData) {
    const baseItem = {
      unit_id: reqData.unit_id,
      request_type: reqData.request_type || REQUEST_TYPES.SWAP,
      requester_staff_id: reqData.requester_staff_id,
      requester_date: reqData.requester_date,
      requester_end_date: reqData.requester_end_date || reqData.requester_date,
      requester_shift_code: reqData.requester_shift_code,
      target_staff_id: reqData.target_staff_id || null,
      target_date: reqData.target_date || null,
      target_shift_code: reqData.target_shift_code || null,
      reason: reqData.reason || 'ขอจัดการตารางเวรตามความจำเป็น',
      status: 'PENDING',
      reviewed_by: null,
      review_note: null,
      created_at: new Date().toISOString(),
      reviewed_at: null
    };

    if (this.sqliteDb) {
      this.sqliteDb.exec('BEGIN IMMEDIATE');
      try {
        const item = {
          swap_id: reqData.swap_id || this._nextSwapRequestId(baseItem.request_type),
          ...baseItem
        };
        this.sqliteDb.prepare(`
          INSERT INTO nurse_shift_swap_requests (
            swap_id, unit_id, request_type, requester_staff_id, requester_date, requester_end_date, requester_shift_code,
            target_staff_id, target_date, target_shift_code, reason, status, reviewed_by, review_note, created_at, reviewed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          item.swap_id, item.unit_id, item.request_type, item.requester_staff_id, item.requester_date, item.requester_end_date, item.requester_shift_code,
          item.target_staff_id, item.target_date, item.target_shift_code, item.reason, item.status,
          item.reviewed_by, item.review_note, item.created_at, item.reviewed_at
        );
        this.sqliteDb.exec('COMMIT');
        return item;
      } catch (err) {
        this.sqliteDb.exec('ROLLBACK');
        throw err;
      }
    }

    const item = {
      swap_id: reqData.swap_id || this._nextSwapRequestId(baseItem.request_type),
      ...baseItem
    };
    this.mem.swaps.unshift(item);
    this._flushJson();
    return item;
  }

  updateSwapStatus(swapId, { status, reviewed_by, review_note }) {
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        UPDATE nurse_shift_swap_requests
        SET status = ?, reviewed_by = ?, review_note = ?, reviewed_at = ?
        WHERE swap_id = ?
      `).run(status, reviewed_by || 'หัวหน้าพยาบาล', review_note || '', nowIso, swapId);
      return this.getSwapById(swapId);
    }
    const found = this.mem.swaps.find(s => s.swap_id === swapId);
    if (found) {
      found.status = status;
      found.reviewed_by = reviewed_by || 'หัวหน้าพยาบาล';
      found.review_note = review_note || '';
      found.reviewed_at = nowIso;
      this._flushJson();
    }
    return found || null;
  }

  cancelSwapRequest(swapId, cancelledByName = 'ผู้ยื่นคำขอ') {
    return this.updateSwapStatus(swapId, {
      status: 'CANCELLED',
      reviewed_by: cancelledByName,
      review_note: 'ผู้ยื่นคำขอยกเลิกรายการเอง'
    });
  }

  // ==================== THAI PUBLIC HOLIDAYS ====================
  getHolidays({ year = null, month = null, startDate = null, endDate = null, activeOnly = true } = {}) {
    let rows;
    if (this.sqliteDb) {
      rows = this.sqliteDb.prepare('SELECT * FROM m_thai_holidays ORDER BY holiday_date ASC').all().map(r => ({
        ...r,
        is_active: Boolean(r.is_active)
      }));
    } else {
      rows = (this.mem.holidays || []).map(r => ({
        ...r,
        is_active: r.is_active !== false
      })).sort((a, b) => String(a.holiday_date).localeCompare(String(b.holiday_date)));
    }

    return rows.filter(r => {
      if (activeOnly && !r.is_active) return false;
      if (year && !String(r.holiday_date).startsWith(`${year}-`)) return false;
      if (month && !String(r.holiday_date).startsWith(`${month}-`)) return false;
      if (startDate && r.holiday_date < startDate) return false;
      if (endDate && r.holiday_date > endDate) return false;
      return true;
    });
  }

  getHolidaysMap(filters = {}) {
    const list = this.getHolidays(filters);
    const map = {};
    for (const h of list) {
      map[h.holiday_date] = h;
    }
    return map;
  }

  upsertHoliday(h) {
    const holidayDate = String(h.holiday_date || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(holidayDate)) {
      throw new Error('รูปแบบวันที่วันหยุดไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)');
    }
    const holidayName = String(h.holiday_name_th || '').trim();
    if (!holidayName) {
      throw new Error('กรุณาระบุชื่อวันหยุด');
    }
    const validTypes = new Set(['PUBLIC', 'SUBSTITUTE', 'SPECIAL']);
    const holidayType = validTypes.has(String(h.holiday_type || '').toUpperCase())
      ? String(h.holiday_type).toUpperCase()
      : 'SPECIAL';
    const source = String(h.source || 'CUSTOM').toUpperCase();
    const isActive = h.is_active !== false;
    const nowIso = new Date().toISOString();

    const record = {
      holiday_date: holidayDate,
      holiday_name_th: holidayName,
      holiday_type: holidayType,
      source,
      is_active: isActive,
      updated_at: nowIso
    };

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO m_thai_holidays (holiday_date, holiday_name_th, holiday_type, source, is_active, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(holiday_date) DO UPDATE SET
          holiday_name_th = excluded.holiday_name_th,
          holiday_type = excluded.holiday_type,
          source = excluded.source,
          is_active = excluded.is_active,
          updated_at = excluded.updated_at
      `).run(
        record.holiday_date,
        record.holiday_name_th,
        record.holiday_type,
        record.source,
        record.is_active ? 1 : 0,
        record.updated_at
      );
      return this.getHolidays({ startDate: holidayDate, endDate: holidayDate, activeOnly: false })[0] || record;
    }

    const idx = (this.mem.holidays || []).findIndex(x => x.holiday_date === record.holiday_date);
    if (idx >= 0) this.mem.holidays[idx] = record;
    else this.mem.holidays.push(record);
    this._flushJson();
    return record;
  }

  deleteHoliday(holidayDate) {
    const cleanDate = String(holidayDate || '').trim().slice(0, 10);
    if (this.sqliteDb) {
      const info = this.sqliteDb.prepare('DELETE FROM m_thai_holidays WHERE holiday_date = ?').run(cleanDate);
      return { deleted: (info.changes || 0) > 0, holiday_date: cleanDate };
    }
    const before = (this.mem.holidays || []).length;
    this.mem.holidays = (this.mem.holidays || []).filter(x => x.holiday_date !== cleanDate);
    this._flushJson();
    return { deleted: this.mem.holidays.length < before, holiday_date: cleanDate };
  }

  bulkSyncHolidays(items = [], { preserveCustom = true } = {}) {
    let upsertedCount = 0;
    let skippedCustomCount = 0;
    const existingAll = this.getHolidays({ activeOnly: false });
    const existingMap = {};
    for (const ex of existingAll) existingMap[ex.holiday_date] = ex;

    for (const item of items) {
      const d = String(item.holiday_date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !item.holiday_name_th) continue;
      if (preserveCustom && existingMap[d] && existingMap[d].source === 'CUSTOM') {
        skippedCustomCount++;
        continue;
      }
      this.upsertHoliday({
        holiday_date: d,
        holiday_name_th: item.holiday_name_th,
        holiday_type: item.holiday_type || 'PUBLIC',
        source: item.source || 'ONLINE_SYNC',
        is_active: true
      });
      upsertedCount++;
    }
    return { upsertedCount, skippedCustomCount };
  }

  // ==================== AUDIT LOGS ====================
  addAuditLog({ action, actor = 'หัวหน้าพยาบาล (Head Nurse)', unit_id = null, detail }) {
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO nurse_roster_audit_logs (action, actor, unit_id, detail, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(action, actor, unit_id, detail, nowIso);
      return;
    }
    const maxPrevLogId = (this.mem.audits || []).reduce((mx, a) => Math.max(mx, Number(a.log_id || 0)), 0);
    const nextLogId = Math.max(Date.now(), maxPrevLogId + 1);
    this.mem.audits.unshift({
      log_id: nextLogId,
      action,
      actor,
      unit_id,
      detail,
      created_at: nowIso
    });
    const maxAuditKeep = this.pgAdapter ? 1000 : 200;
    this.mem.audits = this.mem.audits.slice(0, maxAuditKeep);
    this._flushJson();
  }

  getAuditLogs(unitId = null, limit = 40) {
    if (this.sqliteDb) {
      if (unitId) {
        return this.sqliteDb.prepare('SELECT * FROM nurse_roster_audit_logs WHERE unit_id = ? ORDER BY log_id DESC LIMIT ?').all(unitId, limit);
      }
      return this.sqliteDb.prepare('SELECT * FROM nurse_roster_audit_logs ORDER BY log_id DESC LIMIT ?').all(limit);
    }
    const list = unitId ? this.mem.audits.filter(a => a.unit_id === unitId) : this.mem.audits;
    return list.slice(0, limit);
  }

  // ==================== ENTERPRISE AUTH & SESSIONS (sys_users_auth / sys_sessions) ====================
  upsertUserAuth(data) {
    const nowIso = new Date().toISOString();
    const staffId = data.staff_id ? String(data.staff_id).trim() : null;
    const existing = data.auth_id
      ? this.getUserAuthById(data.auth_id)
      : (staffId
          ? this.getUserAuthByStaffId(staffId)
          : (data.username ? this.getUserAuthByUsername(data.username) : null));

    const authId = existing?.auth_id || data.auth_id || `AUTH-${staffId || Date.now().toString(36).toUpperCase()}`;
    const sapId = String(data.sap_id ?? existing?.sap_id ?? '').trim();
    const username = String(data.username || existing?.username || staffId || authId).trim().toLowerCase();
    const displayName = String(data.display_name ?? existing?.display_name ?? username).trim();
    const passwordHash = data.password ? hashPin(data.password) : (data.password_hash ?? existing?.password_hash ?? '');
    const pinHash = data.pin ? hashPin(data.pin) : (data.pin_hash ?? existing?.pin_hash ?? '');
    const rbacRole = String(data.rbac_role || existing?.rbac_role || 'RN').toUpperCase();
    const scopeArr = Array.isArray(data.abac_unit_scope)
      ? data.abac_unit_scope
      : (existing?.abac_unit_scope || []);
    const isActive = data.is_active !== undefined ? Boolean(data.is_active) : (existing ? Boolean(existing.is_active) : true);
    const isSecretReset = Boolean(data.password || data.pin);
    const isReactivating = Boolean(existing && !existing.is_active && isActive);
    const failedAttempts = data.failed_attempts !== undefined
      ? Number(data.failed_attempts)
      : ((isSecretReset || isReactivating) ? 0 : (existing?.failed_attempts || 0));
    const lockedUntil = data.locked_until !== undefined
      ? data.locked_until
      : ((isSecretReset || isReactivating) ? null : (existing?.locked_until || null));

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO sys_users_auth (
          auth_id, staff_id, sap_id, username, display_name, password_hash, pin_hash, rbac_role,
          abac_unit_scope_json, failed_attempts, locked_until, last_login_at,
          is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(auth_id) DO UPDATE SET
          staff_id = excluded.staff_id,
          sap_id = excluded.sap_id,
          username = excluded.username,
          display_name = excluded.display_name,
          password_hash = excluded.password_hash,
          pin_hash = excluded.pin_hash,
          rbac_role = excluded.rbac_role,
          abac_unit_scope_json = excluded.abac_unit_scope_json,
          failed_attempts = excluded.failed_attempts,
          locked_until = excluded.locked_until,
          is_active = excluded.is_active,
          updated_at = excluded.updated_at
      `).run(
        authId, staffId, sapId, username, displayName, passwordHash, pinHash, rbacRole,
        JSON.stringify(scopeArr), failedAttempts, lockedUntil,
        existing?.last_login_at || null, isActive ? 1 : 0, existing?.created_at || nowIso, nowIso
      );
      this._syncUserUnitScopesJunction(authId, scopeArr);
      if (!isActive) {
        this.sqliteDb.prepare('UPDATE sys_sessions SET revoked_at = ? WHERE auth_id = ? AND revoked_at IS NULL')
          .run(nowIso, authId);
      }
      return this.getUserAuthById(authId);
    }

    const row = {
      auth_id: authId,
      staff_id: staffId,
      sap_id: sapId,
      username,
      display_name: displayName,
      password_hash: passwordHash,
      pin_hash: pinHash,
      rbac_role: rbacRole,
      abac_unit_scope: scopeArr,
      failed_attempts: failedAttempts,
      locked_until: lockedUntil,
      last_login_at: existing?.last_login_at || null,
      is_active: isActive,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso
    };
    const idx = this.mem.usersAuth.findIndex(u => u.auth_id === authId);
    if (idx >= 0) this.mem.usersAuth[idx] = row;
    else this.mem.usersAuth.push(row);
    this._syncUserUnitScopesJunction(authId, scopeArr);
    if (!isActive) {
      for (const s of (this.mem.sessions || [])) {
        if (s.auth_id === authId && !s.revoked_at) s.revoked_at = nowIso;
      }
    }
    this._flushJson();
    return this._normalizeAuthRow(row);
  }

  _normalizeAuthRow(r) {
    if (!r) return null;
    return {
      ...r,
      sap_id: String(r.sap_id || '').trim(),
      abac_unit_scope: Array.isArray(r.abac_unit_scope) ? r.abac_unit_scope : JSON.parse(r.abac_unit_scope_json || '[]'),
      is_active: Boolean(r.is_active)
    };
  }

  getUserAuthById(authId) {
    if (!authId) return null;
    if (this.sqliteDb) {
      return this._normalizeAuthRow(this.sqliteDb.prepare('SELECT * FROM sys_users_auth WHERE auth_id = ?').get(authId));
    }
    return this._normalizeAuthRow((this.mem.usersAuth || []).find(u => u.auth_id === authId) || null);
  }

  listUsersAuth({ includeInactive = true } = {}) {
    let rows;
    if (this.sqliteDb) {
      rows = this.sqliteDb.prepare('SELECT * FROM sys_users_auth ORDER BY CASE rbac_role WHEN \'SUPER_ADMIN\' THEN 1 WHEN \'ADMIN\' THEN 2 WHEN \'HEAD_NURSE\' THEN 3 ELSE 4 END, created_at ASC').all();
    } else {
      rows = [...(this.mem.usersAuth || [])];
    }
    const normalized = rows.map(r => this._normalizeAuthRow(r));
    return includeInactive ? normalized : normalized.filter(u => u.is_active);
  }

  verifyAuthSecret(authRec, secret) {
    if (!authRec || !secret) return false;
    const raw = String(secret).trim();
    if (authRec.password_hash && verifyPinHash(raw, authRec.password_hash)) return true;
    if (authRec.pin_hash && verifyPinHash(raw, authRec.pin_hash)) return true;
    if (authRec.staff_id) {
      const st = this.getStaffById(authRec.staff_id);
      if (st && this.verifyStaffPin(st, raw)) return true;
    }
    return false;
  }

  recordFailedLogin(authId, maxAttempts = 5, lockMinutes = 15) {
    const rec = this.getUserAuthById(authId);
    if (!rec) return null;
    const nextFail = Number(rec.failed_attempts || 0) + 1;
    const lockedUntil = nextFail >= maxAttempts
      ? new Date(Date.now() + lockMinutes * 60 * 1000).toISOString()
      : null;
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.prepare('UPDATE sys_users_auth SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE auth_id = ?')
        .run(nextFail, lockedUntil, nowIso, authId);
      return this.getUserAuthById(authId);
    }
    rec.failed_attempts = nextFail;
    rec.locked_until = lockedUntil;
    rec.updated_at = nowIso;
    const idx = this.mem.usersAuth.findIndex(u => u.auth_id === authId);
    if (idx >= 0) this.mem.usersAuth[idx] = rec;
    this._flushJson();
    return this._normalizeAuthRow(rec);
  }

  unlockUserAuth(authId) {
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.prepare('UPDATE sys_users_auth SET failed_attempts = 0, locked_until = NULL, is_active = 1, updated_at = ? WHERE auth_id = ?')
        .run(nowIso, authId);
      return this.getUserAuthById(authId);
    }
    const found = (this.mem.usersAuth || []).find(u => u.auth_id === authId);
    if (!found) return null;
    found.failed_attempts = 0;
    found.locked_until = null;
    found.is_active = true;
    found.updated_at = nowIso;
    this._flushJson();
    return this._normalizeAuthRow(found);
  }

  setUserAuthActive(authId, isActive) {
    const activeBool = Boolean(isActive);
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      const existing = this.getUserAuthById(authId);
      if (!existing) return null;
      if (activeBool) {
        this.sqliteDb.prepare(`
          UPDATE sys_users_auth
          SET is_active = 1, failed_attempts = 0, locked_until = NULL, updated_at = ?
          WHERE auth_id = ?
        `).run(nowIso, authId);
      } else {
        this.sqliteDb.prepare(`
          UPDATE sys_users_auth
          SET is_active = 0, updated_at = ?
          WHERE auth_id = ?
        `).run(nowIso, authId);
        this.sqliteDb.prepare(`
          UPDATE sys_sessions
          SET revoked_at = ?
          WHERE auth_id = ? AND revoked_at IS NULL
        `).run(nowIso, authId);
      }
      if (existing.staff_id) {
        this.sqliteDb.prepare('UPDATE m_nursing_staff SET status = ? WHERE staff_id = ?')
          .run(activeBool ? 'ACTIVE' : 'INACTIVE', existing.staff_id);
      }
      return this.getUserAuthById(authId);
    }
    const found = (this.mem.usersAuth || []).find(u => u.auth_id === authId);
    if (!found) return null;
    found.is_active = activeBool;
    if (activeBool) {
      found.failed_attempts = 0;
      found.locked_until = null;
    } else {
      for (const s of (this.mem.sessions || [])) {
        if (s.auth_id === authId && !s.revoked_at) {
          s.revoked_at = nowIso;
        }
      }
    }
    if (found.staff_id) {
      const st = (this.mem.staff || []).find(x => x.staff_id === found.staff_id);
      if (st) st.status = activeBool ? 'ACTIVE' : 'INACTIVE';
    }
    found.updated_at = nowIso;
    this._flushJson();
    return this._normalizeAuthRow(found);
  }

  syncAuthUserToNursingStaff(authRec) {
    if (!authRec) return authRec;
    const role = String(authRec.rbac_role || '').toUpperCase();
    const isRosterRole = role === 'RN' || role === 'PN' || role === 'NURSE';
    const existingStaff = authRec.staff_id ? this.getStaffById(authRec.staff_id) : null;
    if (!isRosterRole && !existingStaff) return authRec;

    const targetUnitId =
      existingStaff?.primary_unit_id ||
      (Array.isArray(authRec.abac_unit_scope) && authRec.abac_unit_scope[0]) ||
      '';

    const staffType = role === 'PN' ? 'PN' : (role === 'RN' || role === 'NURSE' ? 'RN' : (existingStaff?.staff_type || 'RN'));
    const rawName = String(authRec.display_name || authRec.username || '').trim();
    const knownPrefixes = [
      'ว่าที่ ร.ต.', 'ผศ.ดร.', 'รศ.ดร.', 'ศ.ดร.', 'นางสาว', 'น.ส.',
      'พว.', 'ผช.', 'ด.ร.', 'ดร.', 'นพ.', 'พญ.', 'ทพญ.', 'ทพ.',
      'ภญ.', 'ภก.', 'ผศ.', 'รศ.', 'ศ.', 'นาย', 'นาง', 'คุณ',
      'Mr.', 'Mrs.', 'Ms.', 'Dr.'
    ];
    let prefix = existingStaff?.prefix || (staffType === 'PN' ? 'ผช.' : 'พว.');
    let nameBody = rawName;
    let matchedPrefix = false;
    for (const p of knownPrefixes) {
      if (rawName.startsWith(p)) {
        prefix = p;
        nameBody = rawName.slice(p.length).trim();
        matchedPrefix = true;
        break;
      }
    }
    if (!matchedPrefix) {
      const abbrMatch = rawName.match(/^((?:[ก-ฮA-Za-z]{1,6}\.)+)(?:\s*(.+))$/);
      if (abbrMatch && abbrMatch[2]) {
        prefix = abbrMatch[1].trim();
        nameBody = abbrMatch[2].trim();
      }
    }
    const nameParts = nameBody.split(/\s+/).filter(Boolean);
    const firstName = nameParts[0] || nameBody || authRec.username;
    const lastName = nameParts.slice(1).join(' ');

    const savedStaff = this.upsertStaff({
      staff_id: existingStaff?.staff_id || undefined,
      employee_code: existingStaff?.employee_code || String(authRec.username || '').toUpperCase(),
      sap_id: authRec.sap_id || existingStaff?.sap_id || '',
      prefix,
      first_name: firstName,
      last_name: lastName,
      staff_type: staffType,
      clinical_ladder: existingStaff?.clinical_ladder || getDefaultLadderForStaffType(staffType),
      primary_unit_id: targetUnitId,
      pin_hash: authRec.pin_hash || existingStaff?.pin_hash || '',
      system_role: role,
      status: authRec.is_active ? 'ACTIVE' : 'INACTIVE',
      _skipAuthSync: true
    });

    if (!authRec.staff_id || authRec.staff_id !== savedStaff.staff_id) {
      return this.upsertUserAuth({
        auth_id: authRec.auth_id,
        staff_id: savedStaff.staff_id,
        username: authRec.username,
        display_name: authRec.display_name,
        password_hash: authRec.password_hash,
        pin_hash: authRec.pin_hash,
        rbac_role: authRec.rbac_role,
        abac_unit_scope: authRec.abac_unit_scope || [],
        is_active: authRec.is_active
      });
    }
    return authRec;
  }

  getUserAuthByStaffId(staffId) {
    if (!staffId) return null;
    if (this.sqliteDb) {
      const r = this.sqliteDb.prepare('SELECT * FROM sys_users_auth WHERE staff_id = ?').get(staffId);
      return this._normalizeAuthRow(r);
    }
    return this._normalizeAuthRow((this.mem.usersAuth || []).find(u => u.staff_id === staffId) || null);
  }

  getUserAuthByUsername(username) {
    const u = String(username || '').trim().toLowerCase();
    if (!u) return null;
    if (this.sqliteDb) {
      const r = this.sqliteDb.prepare('SELECT * FROM sys_users_auth WHERE username = ?').get(u);
      return this._normalizeAuthRow(r);
    }
    return this._normalizeAuthRow((this.mem.usersAuth || []).find(x => x.username === u) || null);
  }

  createSession({ auth_id = null, staff_id = null, device_info = '', ip_address = '', ttlHours = 12 } = {}) {
    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const sessionId = `SES-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresIso = new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString();

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO sys_sessions (
          session_id, auth_id, staff_id, token_hash, device_info, ip_address, expires_at, revoked_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
      `).run(sessionId, auth_id, staff_id, tokenHash, String(device_info || ''), String(ip_address || ''), expiresIso, nowIso);
      if (auth_id) {
        this.sqliteDb.prepare('UPDATE sys_users_auth SET last_login_at = ?, failed_attempts = 0, updated_at = ? WHERE auth_id = ?').run(nowIso, nowIso, auth_id);
      }
    } else {
      this.mem.sessions.unshift({
        session_id: sessionId,
        auth_id,
        staff_id,
        token_hash: tokenHash,
        device_info: String(device_info || ''),
        ip_address: String(ip_address || ''),
        expires_at: expiresIso,
        revoked_at: null,
        created_at: nowIso
      });
      if (auth_id) {
        const authUser = (this.mem.usersAuth || []).find(u => u.auth_id === auth_id);
        if (authUser) {
          authUser.last_login_at = nowIso;
          authUser.failed_attempts = 0;
          authUser.updated_at = nowIso;
        }
      }
      this._flushJson();
    }

    return {
      session_id: sessionId,
      token: rawToken,
      staff_id,
      expires_at: expiresIso,
      created_at: nowIso
    };
  }

  getSessionByToken(rawToken) {
    const t = String(rawToken || '').trim();
    if (!t) return null;
    const tokenHash = crypto.createHash('sha256').update(t).digest('hex');
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      return this.sqliteDb.prepare(`
        SELECT * FROM sys_sessions
        WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?
      `).get(tokenHash, nowIso) || null;
    }
    return (this.mem.sessions || []).find(s => s.token_hash === tokenHash && !s.revoked_at && s.expires_at > nowIso) || null;
  }

  revokeSession(rawToken) {
    const t = String(rawToken || '').trim();
    if (!t) return false;
    const tokenHash = crypto.createHash('sha256').update(t).digest('hex');
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      const info = this.sqliteDb.prepare('UPDATE sys_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(nowIso, tokenHash);
      return info.changes > 0;
    }
    const found = (this.mem.sessions || []).find(s => s.token_hash === tokenHash && !s.revoked_at);
    if (found) {
      found.revoked_at = nowIso;
      this._flushJson();
      return true;
    }
    return false;
  }

  listActiveSessions(staffId = null) {
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      const rows = staffId
        ? this.sqliteDb.prepare('SELECT session_id, auth_id, staff_id, device_info, ip_address, expires_at, created_at FROM sys_sessions WHERE staff_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC').all(staffId, nowIso)
        : this.sqliteDb.prepare('SELECT session_id, auth_id, staff_id, device_info, ip_address, expires_at, created_at FROM sys_sessions WHERE revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 100').all(nowIso);
      return rows;
    }
    return (this.mem.sessions || [])
      .filter(s => (!staffId || s.staff_id === staffId) && !s.revoked_at && s.expires_at > nowIso)
      .map(({ token_hash, ...rest }) => rest);
  }

  // ==================== ATTENDANCE LOGS (nurse_attendance_logs) ====================
  upsertAttendanceLog(payload) {
    const nowIso = new Date().toISOString();
    const unitId = String(payload.unit_id || '').trim();
    const staffId = String(payload.staff_id || '').trim();
    const workDate = String(payload.work_date || '').slice(0, 10);
    const shiftCode = String(payload.shift_code || 'D').toUpperCase();

    const matchedRoster = this.getRosterRange({ unitId, startDate: workDate, endDate: workDate })
      .find(r => r.staff_id === staffId) || null;
    const rosterId = payload.roster_id ?? matchedRoster?.roster_id ?? null;

    const existingList = this.getAttendanceLogs({ unitId, startDate: workDate, endDate: workDate });
    const prev = existingList.find(a => a.staff_id === staffId && a.shift_code === shiftCode) || null;

    const checkInAt = payload.check_in_at ?? prev?.check_in_at ?? null;
    const checkOutAt = payload.check_out_at ?? prev?.check_out_at ?? null;
    let lateMinutes = payload.late_minutes !== undefined ? Number(payload.late_minutes) : (prev?.late_minutes || 0);
    if (checkInAt && matchedRoster?.shift_start_at && payload.late_minutes === undefined) {
      const diffMin = Math.round((new Date(checkInAt).getTime() - new Date(matchedRoster.shift_start_at).getTime()) / 60000);
      lateMinutes = Math.max(0, Number.isFinite(diffMin) ? diffMin : 0);
    }
    let actualHours = payload.actual_hours !== undefined ? Number(payload.actual_hours) : (prev?.actual_hours || 0);
    if (checkInAt && checkOutAt && payload.actual_hours === undefined) {
      const hrs = (new Date(checkOutAt).getTime() - new Date(checkInAt).getTime()) / 3600000;
      actualHours = Number.isFinite(hrs) && hrs > 0 ? Math.round(hrs * 100) / 100 : 0;
    }
    const status = String(payload.attendance_status || (lateMinutes > 15 ? 'LATE' : 'ON_TIME')).toUpperCase();

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO nurse_attendance_logs (
          unit_id, staff_id, roster_id, work_date, shift_code,
          check_in_at, check_out_at, check_in_method, late_minutes, early_leave_minutes,
          actual_hours, attendance_status, verified_by, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(staff_id, work_date, shift_code) DO UPDATE SET
          roster_id = excluded.roster_id,
          check_in_at = excluded.check_in_at,
          check_out_at = excluded.check_out_at,
          check_in_method = excluded.check_in_method,
          late_minutes = excluded.late_minutes,
          early_leave_minutes = excluded.early_leave_minutes,
          actual_hours = excluded.actual_hours,
          attendance_status = excluded.attendance_status,
          verified_by = excluded.verified_by,
          note = excluded.note,
          updated_at = excluded.updated_at
      `).run(
        unitId, staffId, rosterId, workDate, shiftCode,
        checkInAt, checkOutAt, String(payload.check_in_method || prev?.check_in_method || 'MANUAL').toUpperCase(),
        lateMinutes, Number(payload.early_leave_minutes ?? prev?.early_leave_minutes ?? 0),
        actualHours, status, String(payload.verified_by ?? prev?.verified_by ?? ''),
        String(payload.note ?? prev?.note ?? ''), prev?.created_at || nowIso, nowIso
      );
      return this.sqliteDb.prepare('SELECT * FROM nurse_attendance_logs WHERE staff_id = ? AND work_date = ? AND shift_code = ?').get(staffId, workDate, shiftCode);
    }

    const row = {
      attendance_id: prev?.attendance_id || (Date.now() + Math.floor(Math.random() * 1000)),
      unit_id: unitId,
      staff_id: staffId,
      roster_id: rosterId,
      work_date: workDate,
      shift_code: shiftCode,
      check_in_at: checkInAt,
      check_out_at: checkOutAt,
      check_in_method: String(payload.check_in_method || prev?.check_in_method || 'MANUAL').toUpperCase(),
      late_minutes: lateMinutes,
      early_leave_minutes: Number(payload.early_leave_minutes ?? prev?.early_leave_minutes ?? 0),
      actual_hours: actualHours,
      attendance_status: status,
      verified_by: String(payload.verified_by ?? prev?.verified_by ?? ''),
      note: String(payload.note ?? prev?.note ?? ''),
      created_at: prev?.created_at || nowIso,
      updated_at: nowIso
    };
    const idx = this.mem.attendanceLogs.findIndex(a => a.staff_id === staffId && a.work_date === workDate && a.shift_code === shiftCode);
    if (idx >= 0) this.mem.attendanceLogs[idx] = row;
    else this.mem.attendanceLogs.push(row);
    this._flushJson();
    return row;
  }

  getAttendanceLogs({ unitId = null, startDate = null, endDate = null, staffId = null } = {}) {
    if (this.sqliteDb) {
      let sql = 'SELECT * FROM nurse_attendance_logs WHERE 1=1';
      const params = [];
      if (unitId) { sql += ' AND unit_id = ?'; params.push(unitId); }
      if (staffId) { sql += ' AND staff_id = ?'; params.push(staffId); }
      if (startDate) { sql += ' AND work_date >= ?'; params.push(startDate); }
      if (endDate) { sql += ' AND work_date <= ?'; params.push(endDate); }
      sql += ' ORDER BY work_date DESC, attendance_id DESC';
      return this.sqliteDb.prepare(sql).all(...params);
    }
    return (this.mem.attendanceLogs || []).filter(a => {
      if (unitId && a.unit_id !== unitId) return false;
      if (staffId && a.staff_id !== staffId) return false;
      if (startDate && a.work_date < startDate) return false;
      if (endDate && a.work_date > endDate) return false;
      return true;
    }).sort((a, b) => b.work_date.localeCompare(a.work_date));
  }

  // ==================== BIOMETRIC PUNCHES & ATTENDANCE VERIFICATIONS ====================
  bulkInsertBiometricPunches(punches = [], sourceFile = '') {
    const nowIso = new Date().toISOString();
    const safeFile = String(sourceFile || '').trim();
    const sapSet = new Set();
    let insertedCount = 0;
    let duplicateSkippedCount = 0;
    let minPunchAt = null;
    let maxPunchAt = null;

    const normalized = [];
    for (const p of punches) {
      if (!p) continue;
      const sapId = String(p.sap_id || '').trim();
      const punchAt = String(p.punch_at || '').trim();
      const punchDate = String(p.punch_date || punchAt.slice(0, 10)).trim();
      if (!sapId || !/^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}:\d{2}$/.test(punchAt)) continue;
      const dirRaw = String(p.direction || 'IN').trim().toUpperCase();
      const direction = dirRaw === 'OUT' ? 'OUT' : 'IN';
      sapSet.add(sapId);
      if (!minPunchAt || punchAt < minPunchAt) minPunchAt = punchAt;
      if (!maxPunchAt || punchAt > maxPunchAt) maxPunchAt = punchAt;
      normalized.push({
        sap_id: sapId,
        punch_at: punchAt,
        punch_date: punchDate,
        direction,
        raw_name: String(p.raw_name || '').trim(),
        raw_dep: String(p.raw_dep || '').trim()
      });
    }

    if (this.sqliteDb) {
      const stmt = this.sqliteDb.prepare(`
        INSERT OR IGNORE INTO nurse_biometric_punches (
          sap_id, punch_at, punch_date, direction, raw_name, raw_dep, source_file, imported_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      this.sqliteDb.exec('BEGIN');
      try {
        for (const r of normalized) {
          const info = stmt.run(r.sap_id, r.punch_at, r.punch_date, r.direction, r.raw_name, r.raw_dep, safeFile, nowIso);
          if (info && info.changes > 0) insertedCount++;
          else duplicateSkippedCount++;
        }
        this.sqliteDb.exec('COMMIT');
      } catch (err) {
        try { this.sqliteDb.exec('ROLLBACK'); } catch (e) { /* ignore */ }
        throw err;
      }
      return {
        totalReceived: normalized.length,
        insertedCount,
        duplicateSkippedCount,
        uniqueSapCount: sapSet.size,
        minPunchAt,
        maxPunchAt
      };
    }

    const existingKeys = new Set(
      (this.mem.biometricPunches || []).map(x => `${x.sap_id}|${x.punch_at}|${x.direction}`)
    );
    let seq = (this.mem.biometricPunches || []).length + 1;
    for (const r of normalized) {
      const k = `${r.sap_id}|${r.punch_at}|${r.direction}`;
      if (existingKeys.has(k)) {
        duplicateSkippedCount++;
        continue;
      }
      existingKeys.add(k);
      this.mem.biometricPunches.push({
        punch_id: seq++,
        ...r,
        source_file: safeFile,
        imported_at: nowIso
      });
      insertedCount++;
    }
    if (insertedCount > 0) this._flushJson();
    return {
      totalReceived: normalized.length,
      insertedCount,
      duplicateSkippedCount,
      uniqueSapCount: sapSet.size,
      minPunchAt,
      maxPunchAt
    };
  }

  getBiometricPunches({ startDate = null, endDate = null, sapIds = null } = {}) {
    const sapFilter = Array.isArray(sapIds) && sapIds.length > 0
      ? new Set(sapIds.map(s => String(s || '').trim()).filter(Boolean))
      : null;

    if (this.sqliteDb) {
      let sql = 'SELECT * FROM nurse_biometric_punches WHERE 1=1';
      const params = [];
      if (startDate) { sql += ' AND punch_date >= ?'; params.push(startDate); }
      if (endDate) { sql += ' AND punch_date <= ?'; params.push(endDate); }
      if (sapFilter && sapFilter.size > 0 && sapFilter.size <= 400) {
        const arr = [...sapFilter];
        sql += ` AND sap_id IN (${arr.map(() => '?').join(',')})`;
        params.push(...arr);
      }
      sql += ' ORDER BY punch_at ASC, punch_id ASC';
      const rows = this.sqliteDb.prepare(sql).all(...params);
      if (sapFilter && sapFilter.size > 400) {
        return rows.filter(r => sapFilter.has(r.sap_id));
      }
      return rows;
    }

    return (this.mem.biometricPunches || []).filter(p => {
      if (startDate && p.punch_date < startDate) return false;
      if (endDate && p.punch_date > endDate) return false;
      if (sapFilter && !sapFilter.has(p.sap_id)) return false;
      return true;
    }).sort((a, b) => a.punch_at.localeCompare(b.punch_at));
  }

  getBiometricImportSummary({ startDate = null, endDate = null } = {}) {
    if (this.sqliteDb) {
      let sql = `
        SELECT
          COUNT(*) AS total_punches,
          COUNT(DISTINCT sap_id) AS unique_saps,
          MIN(punch_at) AS min_punch_at,
          MAX(punch_at) AS max_punch_at,
          MAX(imported_at) AS last_imported_at
        FROM nurse_biometric_punches WHERE 1=1
      `;
      const params = [];
      if (startDate) { sql += ' AND punch_date >= ?'; params.push(startDate); }
      if (endDate) { sql += ' AND punch_date <= ?'; params.push(endDate); }
      const agg = this.sqliteDb.prepare(sql).get(...params) || {};

      let fileSql = `
        SELECT source_file, COUNT(*) AS punch_count, MIN(punch_date) AS min_date, MAX(punch_date) AS max_date, MAX(imported_at) AS imported_at
        FROM nurse_biometric_punches WHERE 1=1
      `;
      if (startDate) fileSql += ' AND punch_date >= ?';
      if (endDate) fileSql += ' AND punch_date <= ?';
      fileSql += ' GROUP BY source_file ORDER BY imported_at DESC';
      const files = this.sqliteDb.prepare(fileSql).all(...params);

      return {
        total_punches: Number(agg.total_punches || 0),
        unique_saps: Number(agg.unique_saps || 0),
        min_punch_at: agg.min_punch_at || null,
        max_punch_at: agg.max_punch_at || null,
        last_imported_at: agg.last_imported_at || null,
        files
      };
    }

    const list = this.getBiometricPunches({ startDate, endDate });
    const sapSet = new Set();
    const byFile = new Map();
    let minPunchAt = null;
    let maxPunchAt = null;
    let lastImportedAt = null;
    for (const p of list) {
      sapSet.add(p.sap_id);
      if (!minPunchAt || p.punch_at < minPunchAt) minPunchAt = p.punch_at;
      if (!maxPunchAt || p.punch_at > maxPunchAt) maxPunchAt = p.punch_at;
      if (!lastImportedAt || (p.imported_at && p.imported_at > lastImportedAt)) lastImportedAt = p.imported_at;
      const fk = p.source_file || '';
      if (!byFile.has(fk)) {
        byFile.set(fk, { source_file: fk, punch_count: 0, min_date: p.punch_date, max_date: p.punch_date, imported_at: p.imported_at || '' });
      }
      const f = byFile.get(fk);
      f.punch_count++;
      if (p.punch_date < f.min_date) f.min_date = p.punch_date;
      if (p.punch_date > f.max_date) f.max_date = p.punch_date;
      if (p.imported_at && p.imported_at > f.imported_at) f.imported_at = p.imported_at;
    }
    return {
      total_punches: list.length,
      unique_saps: sapSet.size,
      min_punch_at: minPunchAt,
      max_punch_at: maxPunchAt,
      last_imported_at: lastImportedAt,
      files: [...byFile.values()].sort((a, b) => String(b.imported_at).localeCompare(String(a.imported_at)))
    };
  }

  clearBiometricPunches({ startDate = null, endDate = null, sourceFile = null } = {}) {
    if (this.sqliteDb) {
      let sql = 'DELETE FROM nurse_biometric_punches WHERE 1=1';
      const params = [];
      if (startDate) { sql += ' AND punch_date >= ?'; params.push(startDate); }
      if (endDate) { sql += ' AND punch_date <= ?'; params.push(endDate); }
      if (sourceFile) { sql += ' AND source_file = ?'; params.push(sourceFile); }
      const info = this.sqliteDb.prepare(sql).run(...params);
      return Number(info?.changes || 0);
    }
    const before = (this.mem.biometricPunches || []).length;
    this.mem.biometricPunches = (this.mem.biometricPunches || []).filter(p => {
      const matchStart = !startDate || p.punch_date >= startDate;
      const matchEnd = !endDate || p.punch_date <= endDate;
      const matchFile = !sourceFile || p.source_file === sourceFile;
      return !(matchStart && matchEnd && matchFile);
    });
    const removed = before - this.mem.biometricPunches.length;
    if (removed > 0) this._flushJson();
    return removed;
  }

  upsertAttendanceVerification(payload = {}) {
    const nowIso = new Date().toISOString();
    const unitId = String(payload.unit_id || '').trim();
    const staffId = String(payload.staff_id || '').trim();
    const workDate = String(payload.work_date || '').slice(0, 10);
    const shiftCode = String(payload.shift_code || 'D').trim().toUpperCase();
    const decision = String(payload.decision || 'APPROVE_FULL').trim().toUpperCase();

    if (decision === 'RESET_PENDING' || decision === 'PENDING') {
      if (this.sqliteDb) {
        this.sqliteDb.prepare('DELETE FROM nurse_attendance_verifications WHERE staff_id = ? AND work_date = ? AND shift_code = ?')
          .run(staffId, workDate, shiftCode);
      } else {
        this.mem.attendanceVerifications = (this.mem.attendanceVerifications || [])
          .filter(v => !(v.staff_id === staffId && v.work_date === workDate && v.shift_code === shiftCode));
        this._flushJson();
      }
      return null;
    }

    const manualCheckIn = String(payload.manual_check_in || '').trim();
    const manualCheckOut = String(payload.manual_check_out || '').trim();
    const reason = String(payload.reason || '').trim();
    const verifiedBy = String(payload.verified_by || '').trim();
    const verifiedRole = String(payload.verified_role || '').trim();

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO nurse_attendance_verifications (
          unit_id, staff_id, work_date, shift_code, decision,
          manual_check_in, manual_check_out, reason, verified_by, verified_role, verified_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(staff_id, work_date, shift_code) DO UPDATE SET
          unit_id = excluded.unit_id,
          decision = excluded.decision,
          manual_check_in = excluded.manual_check_in,
          manual_check_out = excluded.manual_check_out,
          reason = excluded.reason,
          verified_by = excluded.verified_by,
          verified_role = excluded.verified_role,
          verified_at = excluded.verified_at
      `).run(unitId, staffId, workDate, shiftCode, decision, manualCheckIn, manualCheckOut, reason, verifiedBy, verifiedRole, nowIso);
      return this.sqliteDb.prepare('SELECT * FROM nurse_attendance_verifications WHERE staff_id = ? AND work_date = ? AND shift_code = ?')
        .get(staffId, workDate, shiftCode);
    }

    const list = this.mem.attendanceVerifications || [];
    const idx = list.findIndex(v => v.staff_id === staffId && v.work_date === workDate && v.shift_code === shiftCode);
    const row = {
      verify_id: idx >= 0 ? list[idx].verify_id : (Date.now() + Math.floor(Math.random() * 1000)),
      unit_id: unitId,
      staff_id: staffId,
      work_date: workDate,
      shift_code: shiftCode,
      decision,
      manual_check_in: manualCheckIn,
      manual_check_out: manualCheckOut,
      reason,
      verified_by: verifiedBy,
      verified_role: verifiedRole,
      verified_at: nowIso
    };
    if (idx >= 0) list[idx] = row;
    else list.push(row);
    this._flushJson();
    return row;
  }

  getAttendanceVerifications({ unitId = null, staffId = null, startDate = null, endDate = null } = {}) {
    if (this.sqliteDb) {
      let sql = 'SELECT * FROM nurse_attendance_verifications WHERE 1=1';
      const params = [];
      if (unitId) { sql += ' AND unit_id = ?'; params.push(unitId); }
      if (staffId) { sql += ' AND staff_id = ?'; params.push(staffId); }
      if (startDate) { sql += ' AND work_date >= ?'; params.push(startDate); }
      if (endDate) { sql += ' AND work_date <= ?'; params.push(endDate); }
      sql += ' ORDER BY work_date ASC, verify_id ASC';
      return this.sqliteDb.prepare(sql).all(...params);
    }
    return (this.mem.attendanceVerifications || []).filter(v => {
      if (unitId && v.unit_id !== unitId) return false;
      if (staffId && v.staff_id !== staffId) return false;
      if (startDate && v.work_date < startDate) return false;
      if (endDate && v.work_date > endDate) return false;
      return true;
    }).sort((a, b) => a.work_date.localeCompare(b.work_date));
  }

  // ==================== SBAR HANDOVER (nurse_shift_handover_sbar) ====================
  upsertHandoverSbar(data) {
    const nowIso = new Date().toISOString();
    const handoverId = data.handover_id || `SBAR-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 900 + 100)}`;
    const fromShift = String(data.from_shift_code || 'N').toUpperCase();
    const toShift = String(data.to_shift_code || (fromShift === 'N' ? 'D' : 'N')).toUpperCase();
    const row = {
      handover_id: handoverId,
      unit_id: String(data.unit_id || '').trim(),
      work_date: String(data.work_date || '').slice(0, 10),
      from_shift_code: fromShift,
      to_shift_code: toShift,
      handover_time: String(data.handover_time || (toShift === 'D' ? '07:00' : '19:00')),
      outgoing_incharge_id: data.outgoing_incharge_id || null,
      incoming_incharge_id: data.incoming_incharge_id || null,
      census_total: Number(data.census_total || 0),
      critical_patients_count: Number(data.critical_patients_count || 0),
      sbar_situation: String(data.sbar_situation || ''),
      sbar_background: String(data.sbar_background || ''),
      sbar_assessment: String(data.sbar_assessment || ''),
      sbar_recommendation: String(data.sbar_recommendation || ''),
      high_alert_notes: String(data.high_alert_notes || ''),
      status: String(data.status || 'SIGNED_OUTGOING').toUpperCase(),
      acknowledged_at: data.acknowledged_at || null,
      created_at: data.created_at || nowIso,
      updated_at: nowIso
    };

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO nurse_shift_handover_sbar (
          handover_id, unit_id, work_date, from_shift_code, to_shift_code, handover_time,
          outgoing_incharge_id, incoming_incharge_id, census_total, critical_patients_count,
          sbar_situation, sbar_background, sbar_assessment, sbar_recommendation,
          high_alert_notes, status, acknowledged_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(handover_id) DO UPDATE SET
          incoming_incharge_id = excluded.incoming_incharge_id,
          census_total = excluded.census_total,
          critical_patients_count = excluded.critical_patients_count,
          sbar_situation = excluded.sbar_situation,
          sbar_background = excluded.sbar_background,
          sbar_assessment = excluded.sbar_assessment,
          sbar_recommendation = excluded.sbar_recommendation,
          high_alert_notes = excluded.high_alert_notes,
          status = excluded.status,
          acknowledged_at = excluded.acknowledged_at,
          updated_at = excluded.updated_at
      `).run(
        row.handover_id, row.unit_id, row.work_date, row.from_shift_code, row.to_shift_code, row.handover_time,
        row.outgoing_incharge_id, row.incoming_incharge_id, row.census_total, row.critical_patients_count,
        row.sbar_situation, row.sbar_background, row.sbar_assessment, row.sbar_recommendation,
        row.high_alert_notes, row.status, row.acknowledged_at, row.created_at, row.updated_at
      );
      return this.sqliteDb.prepare('SELECT * FROM nurse_shift_handover_sbar WHERE handover_id = ?').get(row.handover_id);
    }

    const idx = this.mem.handoverSbars.findIndex(h => h.handover_id === row.handover_id);
    if (idx >= 0) this.mem.handoverSbars[idx] = row;
    else this.mem.handoverSbars.unshift(row);
    this._flushJson();
    return row;
  }

  acknowledgeHandoverSbar(handoverId, incomingInchargeId) {
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        UPDATE nurse_shift_handover_sbar
        SET incoming_incharge_id = COALESCE(?, incoming_incharge_id),
            status = 'ACKNOWLEDGED',
            acknowledged_at = ?,
            updated_at = ?
        WHERE handover_id = ?
      `).run(incomingInchargeId || null, nowIso, nowIso, handoverId);
      return this.sqliteDb.prepare('SELECT * FROM nurse_shift_handover_sbar WHERE handover_id = ?').get(handoverId) || null;
    }
    const found = (this.mem.handoverSbars || []).find(h => h.handover_id === handoverId);
    if (!found) return null;
    if (incomingInchargeId) found.incoming_incharge_id = incomingInchargeId;
    found.status = 'ACKNOWLEDGED';
    found.acknowledged_at = nowIso;
    found.updated_at = nowIso;
    this._flushJson();
    return found;
  }

  getHandoverSbars({ unitId = null, workDate = null, limit = 50 } = {}) {
    if (this.sqliteDb) {
      let sql = 'SELECT * FROM nurse_shift_handover_sbar WHERE 1=1';
      const params = [];
      if (unitId) { sql += ' AND unit_id = ?'; params.push(unitId); }
      if (workDate) { sql += ' AND work_date = ?'; params.push(workDate); }
      sql += ' ORDER BY work_date DESC, created_at DESC LIMIT ?';
      params.push(limit);
      return this.sqliteDb.prepare(sql).all(...params);
    }
    return (this.mem.handoverSbars || [])
      .filter(h => (!unitId || h.unit_id === unitId) && (!workDate || h.work_date === workDate))
      .slice(0, limit);
  }

  // ==================== PAYROLL SNAPSHOTS (nurse_payroll_monthly_snapshots) ====================
  savePayrollSnapshots(unitId, monthStr, rows = [], lockedBy = 'หัวหน้าพยาบาล') {
    const nowIso = new Date().toISOString();
    if (this.sqliteDb) {
      const stmt = this.sqliteDb.prepare(`
        INSERT INTO nurse_payroll_monthly_snapshots (
          unit_id, month_str, staff_id, staff_type,
          count_d, count_n, count_ot, count_holiday_work,
          total_hours, regular_pay, holiday_pay, ot_pay, total_allowance,
          rate_snapshot_json, snapshot_status, locked_by, locked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LOCKED', ?, ?)
        ON CONFLICT(unit_id, month_str, staff_id) DO UPDATE SET
          staff_type = excluded.staff_type,
          count_d = excluded.count_d,
          count_n = excluded.count_n,
          count_ot = excluded.count_ot,
          count_holiday_work = excluded.count_holiday_work,
          total_hours = excluded.total_hours,
          regular_pay = excluded.regular_pay,
          holiday_pay = excluded.holiday_pay,
          ot_pay = excluded.ot_pay,
          total_allowance = excluded.total_allowance,
          rate_snapshot_json = excluded.rate_snapshot_json,
          snapshot_status = 'LOCKED',
          locked_by = excluded.locked_by,
          locked_at = excluded.locked_at
      `);
      for (const r of rows) {
        stmt.run(
          unitId, monthStr, r.staff_id, r.staff_type || 'RN',
          Number(r.count_d || 0), Number(r.count_n || 0), Number(r.count_ot || 0), Number(r.count_holiday_work || 0),
          Number(r.total_hours || 0), Number(r.regular_pay || 0), Number(r.holiday_pay || 0), Number(r.ot_pay || 0),
          Number(r.total_allowance || 0), JSON.stringify(r.rate_snapshot || {}), lockedBy, nowIso
        );
      }
      return this.getPayrollSnapshots(unitId, monthStr);
    }

    this.mem.payrollSnapshots = (this.mem.payrollSnapshots || []).filter(s => !(s.unit_id === unitId && s.month_str === monthStr));
    for (const r of rows) {
      this.mem.payrollSnapshots.push({
        snapshot_id: Date.now() + Math.floor(Math.random() * 10000),
        unit_id: unitId,
        month_str: monthStr,
        staff_id: r.staff_id,
        staff_type: r.staff_type || 'RN',
        count_d: Number(r.count_d || 0),
        count_n: Number(r.count_n || 0),
        count_ot: Number(r.count_ot || 0),
        count_holiday_work: Number(r.count_holiday_work || 0),
        total_hours: Number(r.total_hours || 0),
        regular_pay: Number(r.regular_pay || 0),
        holiday_pay: Number(r.holiday_pay || 0),
        ot_pay: Number(r.ot_pay || 0),
        total_allowance: Number(r.total_allowance || 0),
        rate_snapshot_json: JSON.stringify(r.rate_snapshot || {}),
        snapshot_status: 'LOCKED',
        locked_by: lockedBy,
        locked_at: nowIso
      });
    }
    this._flushJson();
    return this.getPayrollSnapshots(unitId, monthStr);
  }

  getPayrollSnapshots(unitId, monthStr) {
    if (this.sqliteDb) {
      return this.sqliteDb.prepare(`
        SELECT * FROM nurse_payroll_monthly_snapshots
        WHERE unit_id = ? AND month_str = ?
        ORDER BY staff_type ASC, staff_id ASC
      `).all(unitId, monthStr).map(r => ({
        ...r,
        rate_snapshot: JSON.parse(r.rate_snapshot_json || '{}')
      }));
    }
    return (this.mem.payrollSnapshots || [])
      .filter(s => s.unit_id === unitId && s.month_str === monthStr)
      .map(r => ({ ...r, rate_snapshot: JSON.parse(r.rate_snapshot_json || '{}') }));
  }

  // ==================== NOTIFICATION OUTBOX (notification_outbox) ====================
  enqueueNotification({ event_type, channel = 'LINE_OA', recipient_staff_id = null, unit_id = null, title, message, payload = {}, scheduled_at = null }) {
    const nowIso = new Date().toISOString();
    const row = {
      notification_id: `NTF-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      event_type: String(event_type || 'SYSTEM_EVENT').toUpperCase(),
      channel: String(channel || 'LINE_OA').toUpperCase(),
      recipient_staff_id,
      unit_id,
      title: String(title || ''),
      message: String(message || ''),
      payload_json: JSON.stringify(payload || {}),
      status: 'PENDING',
      retry_count: 0,
      last_error: '',
      scheduled_at: scheduled_at || nowIso,
      sent_at: null,
      created_at: nowIso
    };

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO notification_outbox (
          notification_id, event_type, channel, recipient_staff_id, unit_id,
          title, message, payload_json, status, retry_count, last_error,
          scheduled_at, sent_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        row.notification_id, row.event_type, row.channel, row.recipient_staff_id, row.unit_id,
        row.title, row.message, row.payload_json, row.status, row.retry_count, row.last_error,
        row.scheduled_at, row.sent_at, row.created_at
      );
      return { ...row, payload };
    }

    this.mem.notifications.unshift(row);
    this._flushJson();
    return { ...row, payload };
  }

  getNotificationOutbox({ status = null, unitId = null, limit = 50 } = {}) {
    if (this.sqliteDb) {
      let sql = 'SELECT * FROM notification_outbox WHERE 1=1';
      const params = [];
      if (status) { sql += ' AND status = ?'; params.push(String(status).toUpperCase()); }
      if (unitId) { sql += ' AND unit_id = ?'; params.push(unitId); }
      sql += ' ORDER BY created_at DESC LIMIT ?';
      params.push(limit);
      return this.sqliteDb.prepare(sql).all(...params).map(r => ({ ...r, payload: JSON.parse(r.payload_json || '{}') }));
    }
    return (this.mem.notifications || [])
      .filter(n => (!status || n.status === String(status).toUpperCase()) && (!unitId || n.unit_id === unitId))
      .slice(0, limit)
      .map(r => ({ ...r, payload: JSON.parse(r.payload_json || '{}') }));
  }

  updateNotificationStatus(notificationId, { status = 'SENT', last_error = '' } = {}) {
    const nowIso = new Date().toISOString();
    const upper = String(status).toUpperCase();
    const sentAt = upper === 'SENT' ? nowIso : null;
    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        UPDATE notification_outbox
        SET status = ?,
            retry_count = CASE WHEN ? = 'FAILED' THEN retry_count + 1 ELSE retry_count END,
            last_error = ?,
            sent_at = COALESCE(?, sent_at)
        WHERE notification_id = ?
      `).run(upper, upper, String(last_error || ''), sentAt, notificationId);
      return this.sqliteDb.prepare('SELECT * FROM notification_outbox WHERE notification_id = ?').get(notificationId) || null;
    }
    const found = (this.mem.notifications || []).find(n => n.notification_id === notificationId);
    if (!found) return null;
    found.status = upper;
    if (upper === 'FAILED') found.retry_count = (found.retry_count || 0) + 1;
    found.last_error = String(last_error || '');
    if (sentAt) found.sent_at = sentAt;
    this._flushJson();
    return found;
  }
}

module.exports = {
  StorageEngine,
  computeShiftWindow,
  hashPin,
  verifyPinHash
};
