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

function computeShiftWindow(workDate, shiftDef) {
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

    this.requestedMode = String(options.mode || process.env.DB_MODE || 'auto').toLowerCase();
    const envSeed = String(process.env.SEED_DEMO_DATA || 'false').toLowerCase();
    this.seedDemoData = options.seedDemoData !== undefined
      ? Boolean(options.seedDemoData)
      : (envSeed === 'true' || envSeed === '1');
    this.driverName = 'json';
    this.sqliteDb = null;
    this.jsonFilePath = path.join(this.dataDir, 'nurse_roster_db.json');
    this.sqliteFilePath = path.join(this.dataDir, 'nurse_roster.sqlite');
    this.mem = null;

    this._init();
  }

  _init() {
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
    this._initJsonStore();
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
        shift_category TEXT NOT NULL,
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

      CREATE TABLE IF NOT EXISTS m_nursing_staff (
        staff_id TEXT PRIMARY KEY,
        employee_code TEXT NOT NULL,
        prefix TEXT NOT NULL,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL,
        staff_type TEXT NOT NULL,
        clinical_ladder TEXT NOT NULL DEFAULT 'N1',
        license_no TEXT DEFAULT '',
        license_expiry_date TEXT,
        primary_unit_id TEXT NOT NULL,
        phone TEXT DEFAULT '',
        skills_json TEXT NOT NULL DEFAULT '[]',
        is_in_charge INTEGER NOT NULL DEFAULT 0,
        is_float_pool INTEGER NOT NULL DEFAULT 0,
        base_off_quota INTEGER,
        pin_hash TEXT DEFAULT '',
        system_role TEXT NOT NULL DEFAULT 'RN',
        status TEXT NOT NULL DEFAULT 'ACTIVE'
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
        roster_status TEXT NOT NULL DEFAULT 'DRAFT',
        note TEXT DEFAULT '',
        updated_at TEXT NOT NULL,
        UNIQUE(staff_id, work_date)
      );

      CREATE INDEX IF NOT EXISTS idx_roster_unit_date ON nurse_roster_schedules(unit_id, work_date);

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
    `);

    // Safe migration for existing SQLite databases
    const safeAlter = (sql) => { try { this.sqliteDb.exec(sql); } catch (e) {} };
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
    safeAlter("ALTER TABLE sys_users_auth ADD COLUMN display_name TEXT DEFAULT ''");
    safeAlter('ALTER TABLE nurse_shift_swap_requests ADD COLUMN requester_end_date TEXT');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN min_rn_day INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_rn_day INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN min_pn_day INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_pn_day INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN min_rn_night INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_rn_night INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN min_pn_night INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_pn_night INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_rn_off_override INTEGER');
    safeAlter('ALTER TABLE nurse_daily_shift_quotas ADD COLUMN max_pn_off_override INTEGER');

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
          shift_code, shift_name_th, short_label, shift_category, start_time, end_time,
          is_overnight, hours_count, rn_allowance_rate, pn_allowance_rate, rn_ot_rate, pn_ot_rate, badge_color
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of SHIFT_DEFINITIONS) {
        ins.run(
          s.shift_code, s.shift_name_th, s.short_label, s.shift_category, s.start_time, s.end_time,
          s.is_overnight ? 1 : 0, s.hours_count, s.rn_allowance_rate, s.pn_allowance_rate, s.rn_ot_rate, s.pn_ot_rate, s.badge_color
        );
      }
    }

    const defaultSettings = [
      ['hospital_name', process.env.HOSPITAL_NAME || 'ศูนย์การแพทย์กาญจนาภิเษก', 'ชื่อสถานพยาบาล / ฝ่ายการพยาบาล'],
      ['clear_roster_password_hash', hashPin(process.env.CLEAR_ROSTER_PASSWORD || '1234'), 'รหัสผ่านกลางสำหรับล้างตารางและผู้ดูแลระบบ (เข้ารหัส scrypt)'],
      ['advance_booking_max_months', '2', 'จำนวนเดือนสูงสุดที่อนุญาตให้จองเวรล่วงหน้า'],
      ['booking_open_day', '1', 'วันที่เปิดรอบการจองเดือนใหม่'],
      ['booking_open_hour', '8', 'ชั่วโมงที่เปิดรอบการจองเดือนใหม่ (เวลาไทย)']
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
  }

  _initJsonStore() {
    if (fs.existsSync(this.jsonFilePath)) {
      try {
        this.mem = JSON.parse(fs.readFileSync(this.jsonFilePath, 'utf8'));
      } catch (e) {
        this.mem = null;
      }
    }
    const nowIso = new Date().toISOString();
    const defaultSettingsObj = {
      hospital_name: { value: process.env.HOSPITAL_NAME || 'ศูนย์การแพทย์กาญจนาภิเษก', description_th: 'ชื่อสถานพยาบาล / ฝ่ายการพยาบาล', updated_at: nowIso },
      clear_roster_password_hash: { value: hashPin(process.env.CLEAR_ROSTER_PASSWORD || '1234'), description_th: 'รหัสผ่านกลางสำหรับล้างตารางและผู้ดูแลระบบ', updated_at: nowIso },
      advance_booking_max_months: { value: '2', description_th: 'จำนวนเดือนสูงสุดที่อนุญาตให้จองเวรล่วงหน้า', updated_at: nowIso },
      booking_open_day: { value: '1', description_th: 'วันที่เปิดรอบการจองเดือนใหม่', updated_at: nowIso },
      booking_open_hour: { value: '8', description_th: 'ชั่วโมงที่เปิดรอบการจองเดือนใหม่ (เวลาไทย)', updated_at: nowIso }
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
        handoverSbars: [],
        payrollSnapshots: [],
        notifications: [],
        unitStaffAssignments: []
      };
      this._flushJson();
    }
    let jsonChanged = false;
    for (const arrKey of ['usersAuth', 'sessions', 'attendanceLogs', 'handoverSbars', 'payrollSnapshots', 'notifications', 'unitStaffAssignments']) {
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
    if (this.seedDemoData) {
      const existingIds = new Set((this.mem.staff || []).map(s => s.staff_id));
      for (const st of INITIAL_STAFF) {
        if (!existingIds.has(st.staff_id)) {
          this.mem.staff.push(JSON.parse(JSON.stringify(st)));
          jsonChanged = true;
        }
      }
      for (const st of (this.mem.staff || [])) {
        if (st.is_in_charge === undefined) {
          const hasSkill = Array.isArray(st.skills) && st.skills.includes('In-Charge');
          st.is_in_charge = st.staff_type === 'RN' && (hasSkill || st.clinical_ladder === 'HEAD' || st.clinical_ladder === 'N4');
          jsonChanged = true;
        } else if (st.staff_type !== 'RN' && st.is_in_charge) {
          st.is_in_charge = false;
          jsonChanged = true;
        }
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
    if (jsonChanged) this._flushJson();
  }

  _flushJson() {
    if (!this.mem) return;
    const tmpPath = `${this.jsonFilePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.mem, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.jsonFilePath);
  }

  // ==================== SHIFTS ====================
  getShifts() {
    if (this.sqliteDb) {
      return this.sqliteDb.prepare("SELECT * FROM nurse_shift_definitions ORDER BY CASE shift_code WHEN 'D' THEN 1 WHEN 'N' THEN 2 WHEN 'OFF' THEN 3 ELSE 4 END").all().map(r => ({
        ...r,
        is_overnight: Boolean(r.is_overnight)
      }));
    }
    return this.mem.shifts;
  }

  getShiftMap() {
    const map = {};
    for (const s of this.getShifts()) {
      map[s.shift_code] = s;
    }
    return map;
  }

  updateShiftRates(shiftCode, payload) {
    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        UPDATE nurse_shift_definitions
        SET rn_allowance_rate = ?, pn_allowance_rate = ?, rn_ot_rate = ?, pn_ot_rate = ?
        WHERE shift_code = ?
      `).run(
        Number(payload.rn_allowance_rate || 0),
        Number(payload.pn_allowance_rate || 0),
        Number(payload.rn_ot_rate || 0),
        Number(payload.pn_ot_rate || 0),
        shiftCode
      );
      return this.getShiftMap()[shiftCode];
    }
    const idx = this.mem.shifts.findIndex(s => s.shift_code === shiftCode);
    if (idx >= 0) {
      Object.assign(this.mem.shifts[idx], {
        rn_allowance_rate: Number(payload.rn_allowance_rate || 0),
        pn_allowance_rate: Number(payload.pn_allowance_rate || 0),
        rn_ot_rate: Number(payload.rn_ot_rate || 0),
        pn_ot_rate: Number(payload.pn_ot_rate || 0)
      });
      this._flushJson();
      return this.mem.shifts[idx];
    }
    return null;
  }

  // ==================== UNITS ====================
  _normalizeUnitRecord(u, isSqlite = false) {
    const minRnD = Math.max(0, Number(u.min_rn_day ?? 7));
    const maxRnD = (u.max_rn_day !== null && u.max_rn_day !== undefined)
      ? Math.max(minRnD, Number(u.max_rn_day))
      : minRnD;
    const minPnD = Math.max(0, Number(u.min_pn_day ?? 4));
    const maxPnD = (u.max_pn_day !== null && u.max_pn_day !== undefined)
      ? Math.max(minPnD, Number(u.max_pn_day))
      : minPnD;

    const minRnN = Math.max(0, Number(u.min_rn_night ?? 6));
    const maxRnN = (u.max_rn_night !== null && u.max_rn_night !== undefined)
      ? Math.max(minRnN, Number(u.max_rn_night))
      : minRnN;
    const minPnN = Math.max(0, Number(u.min_pn_night ?? 4));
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
      max_consecutive_off_days: Math.min(9, Math.max(1, Number(u.max_consecutive_off_days ?? 9))),
      default_off_quota: Number(u.default_off_quota ?? 15),
      zones_list: isSqlite ? JSON.parse(u.zones_json || '[]') : (Array.isArray(u.zones_list) ? u.zones_list : []),
      is_active: Boolean(u.is_active)
    };
  }

  getUnits() {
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
    return list.sort((a, b) => (unitRank(a.unit_id) - unitRank(b.unit_id)) || String(a.unit_id).localeCompare(String(b.unit_id)));
  }

  getUnitById(unitId) {
    return this.getUnits().find(u => u.unit_id === unitId) || null;
  }

  upsertUnit(u) {
    const rawMaxOff = Number(u.max_consecutive_off_days ?? 9);
    const cappedMaxOff = Math.min(9, Math.max(1, isNaN(rawMaxOff) ? 9 : rawMaxOff));
    const rawQuota = Number(u.default_off_quota ?? 15);
    const validQuota = Math.min(31, Math.max(0, isNaN(rawQuota) ? 15 : rawQuota));

    const minRnD = Math.max(0, Math.round(Number(u.min_rn_day ?? 7)));
    const maxRnD = (u.max_rn_day !== undefined && u.max_rn_day !== null && u.max_rn_day !== '')
      ? Math.max(minRnD, Math.round(Number(u.max_rn_day)))
      : minRnD;
    const minPnD = Math.max(0, Math.round(Number(u.min_pn_day ?? 4)));
    const maxPnD = (u.max_pn_day !== undefined && u.max_pn_day !== null && u.max_pn_day !== '')
      ? Math.max(minPnD, Math.round(Number(u.max_pn_day)))
      : minPnD;

    const minRnN = Math.max(0, Math.round(Number(u.min_rn_night ?? 6)));
    const maxRnN = (u.max_rn_night !== undefined && u.max_rn_night !== null && u.max_rn_night !== '')
      ? Math.max(minRnN, Math.round(Number(u.max_rn_night)))
      : minRnN;
    const minPnN = Math.max(0, Math.round(Number(u.min_pn_night ?? 4)));
    const maxPnN = (u.max_pn_night !== undefined && u.max_pn_night !== null && u.max_pn_night !== '')
      ? Math.max(minPnN, Math.round(Number(u.max_pn_night)))
      : minPnN;

    const computedMaxTotalD = maxRnD + maxPnD;
    const computedMaxTotalN = maxRnN + maxPnN;

    const quotaTotalDay = (u.quota_total_day !== undefined && u.quota_total_day !== null && u.quota_total_day !== '')
      ? Math.max(0, Math.round(Number(u.quota_total_day)))
      : computedMaxTotalD;
    const quotaTotalNight = (u.quota_total_night !== undefined && u.quota_total_night !== null && u.quota_total_night !== '')
      ? Math.max(0, Math.round(Number(u.quota_total_night)))
      : computedMaxTotalN;

    const unit = {
      unit_id: String(u.unit_id || `UNIT-${Date.now()}`).trim(),
      unit_code: String(u.unit_code || u.unit_id || '').trim(),
      unit_name: String(u.unit_name || '').trim(),
      unit_type: String(u.unit_type || 'WARD').toUpperCase(),
      bed_or_room_count: Number(u.bed_or_room_count ?? 20),
      zones_list: Array.isArray(u.zones_list) ? u.zones_list : [],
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
      max_consecutive_shifts: Number(u.max_consecutive_shifts ?? 6),
      max_consecutive_off_days: cappedMaxOff,
      default_off_quota: validQuota,
      is_active: u.is_active !== false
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

  // ==================== STAFF (RN & PN) ====================
  getStaff(filters = {}) {
    const assignedUnitsMap = this.getStaffAssignedUnitsMap();
    let list;
    if (this.sqliteDb) {
      list = this.sqliteDb.prepare("SELECT * FROM m_nursing_staff ORDER BY CASE staff_type WHEN 'RN' THEN 1 ELSE 2 END, CASE clinical_ladder WHEN 'HEAD' THEN 1 WHEN 'N4' THEN 2 WHEN 'N3' THEN 3 WHEN 'N2' THEN 4 WHEN 'N1' THEN 5 WHEN 'PN2' THEN 6 ELSE 7 END, staff_id ASC").all().map(s => {
        const assignedUnits = assignedUnitsMap[s.staff_id] ? [...assignedUnitsMap[s.staff_id]] : [];
        if (s.primary_unit_id && !assignedUnits.includes(s.primary_unit_id)) {
          assignedUnits.unshift(s.primary_unit_id);
        }
        return {
          ...s,
          base_off_quota: s.base_off_quota !== null && s.base_off_quota !== undefined ? Number(s.base_off_quota) : null,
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
          base_off_quota: s.base_off_quota !== null && s.base_off_quota !== undefined ? Number(s.base_off_quota) : null,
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
        const ladderUpper = String(st.clinical_ladder || 'N1').toUpperCase();
        resolvedInCharge = parsedSkills.includes('In-Charge') || ladderUpper === 'HEAD';
      }
    }

    const resolvedPinHash = (st.pin !== undefined && String(st.pin).trim() !== '')
      ? hashPin(st.pin)
      : String(st.pin_hash ?? prevStaff?.pin_hash ?? '');
    const ladderUpper = String(st.clinical_ladder ?? prevStaff?.clinical_ladder ?? (staffType === 'RN' ? 'N1' : 'PN1')).toUpperCase();
    const defaultStaffRole = staffType === 'PN' ? 'PN' : 'RN';
    const resolvedRole = String(
      st.system_role ?? prevStaff?.system_role ?? (ladderUpper === 'HEAD' ? 'HEAD_NURSE' : defaultStaffRole)
    ).toUpperCase();

    const record = {
      staff_id: staffId,
      employee_code: String(st.employee_code ?? prevStaff?.employee_code ?? `EMP-${staffId}`).trim(),
      prefix: String(st.prefix ?? prevStaff?.prefix ?? (staffType === 'RN' ? 'พว.' : 'ผช.')).trim(),
      first_name: String(st.first_name ?? prevStaff?.first_name ?? '').trim(),
      last_name: String(st.last_name ?? prevStaff?.last_name ?? '').trim(),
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
      base_off_quota: baseOffQuota,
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
          staff_id, employee_code, prefix, first_name, last_name, staff_type,
          clinical_ladder, license_no, license_expiry_date, primary_unit_id,
          phone, skills_json, is_in_charge, is_float_pool, base_off_quota, pin_hash, system_role, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(staff_id) DO UPDATE SET
          employee_code = excluded.employee_code,
          prefix = excluded.prefix,
          first_name = excluded.first_name,
          last_name = excluded.last_name,
          staff_type = excluded.staff_type,
          clinical_ladder = excluded.clinical_ladder,
          license_no = excluded.license_no,
          license_expiry_date = excluded.license_expiry_date,
          primary_unit_id = excluded.primary_unit_id,
          phone = excluded.phone,
          skills_json = excluded.skills_json,
          is_in_charge = excluded.is_in_charge,
          is_float_pool = excluded.is_float_pool,
          base_off_quota = excluded.base_off_quota,
          pin_hash = excluded.pin_hash,
          system_role = excluded.system_role,
          status = excluded.status
      `).run(
        record.staff_id, record.employee_code, record.prefix, record.first_name, record.last_name,
        record.staff_type, record.clinical_ladder, record.license_no, record.license_expiry_date,
        record.primary_unit_id, record.phone, JSON.stringify(record.skills),
        record.is_in_charge ? 1 : 0, record.is_float_pool ? 1 : 0, record.base_off_quota,
        record.pin_hash, record.system_role, record.status
      );
      if (record.primary_unit_id) {
        this.assignStaffToUnit(record.primary_unit_id, record.staff_id);
      }
      if (!st._skipAuthSync) {
        const existingAuthForStaff = this.getUserAuthByStaffId(record.staff_id);
        const fullDisplayName = `${record.prefix}${record.first_name} ${record.last_name}`.trim();
        this.upsertUserAuth({
          staff_id: record.staff_id,
          username: String(st.username || existingAuthForStaff?.username || record.employee_code || record.staff_id).trim().toLowerCase(),
          display_name: fullDisplayName,
          password: st.password || undefined,
          pin_hash: record.pin_hash,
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
    this._flushJson();
    if (record.primary_unit_id) {
      this.assignStaffToUnit(record.primary_unit_id, record.staff_id);
    }
    if (!st._skipAuthSync) {
      const existingAuthForStaff = this.getUserAuthByStaffId(record.staff_id);
      const fullDisplayName = `${record.prefix}${record.first_name} ${record.last_name}`.trim();
      this.upsertUserAuth({
        staff_id: record.staff_id,
        username: String(st.username || existingAuthForStaff?.username || record.employee_code || record.staff_id).trim().toLowerCase(),
        display_name: fullDisplayName,
        password: st.password || undefined,
        pin_hash: record.pin_hash,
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
          ORDER BY CASE s.clinical_ladder WHEN 'HEAD' THEN 1 WHEN 'N4' THEN 2 WHEN 'N3' THEN 3 WHEN 'N2' THEN 4 ELSE 5 END, r.staff_id ASC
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
    return Number(unit?.default_off_quota ?? 15);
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
        is_overtime: Boolean(r.is_overtime)
      }));
    }
    return this.mem.roster.filter(r => {
      if (r.work_date < startDate || r.work_date > endDate) return false;
      if (unitId && r.unit_id !== unitId) return false;
      return true;
    });
  }

  upsertRosterCell(cell) {
    const shiftMap = this.getShiftMap();
    const shiftCode = String(cell.shift_code || '').toUpperCase();
    if (!shiftCode || shiftCode === 'CLEAR' || shiftCode === '-') {
      return this.deleteRosterCell(cell.staff_id, cell.work_date);
    }
    const shiftDef = shiftMap[shiftCode];
    if (!shiftDef) {
      throw new Error(`รหัสกะไม่ถูกต้อง: ${shiftCode}`);
    }

    const win = computeShiftWindow(cell.work_date, shiftDef);
    const nowIso = new Date().toISOString();
    const resolvedDutyRole = shiftDef.shift_category === 'WORK'
      ? String(cell.duty_role || 'BEDSIDE').toUpperCase()
      : 'NONE';
    const resolvedZone = String(
      cell.assigned_zone || (resolvedDutyRole === 'IN_CHARGE' ? 'หัวหน้าเวรรวม (In-Charge)' : '')
    ).trim();
    const entry = {
      unit_id: String(cell.unit_id).trim(),
      staff_id: String(cell.staff_id).trim(),
      work_date: String(cell.work_date).slice(0, 10),
      shift_code: shiftCode,
      shift_start_at: win.startAt,
      shift_end_at: win.endAt,
      duty_role: resolvedDutyRole,
      assigned_zone: resolvedZone,
      is_overtime: shiftDef.shift_category === 'WORK' ? Boolean(cell.is_overtime) : false,
      roster_status: String(cell.roster_status || 'DRAFT').toUpperCase(),
      note: String(cell.note || '').trim(),
      updated_at: nowIso
    };

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO nurse_roster_schedules (
          unit_id, staff_id, work_date, shift_code, shift_start_at, shift_end_at,
          duty_role, assigned_zone, is_overtime, roster_status, note, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(staff_id, work_date) DO UPDATE SET
          unit_id = excluded.unit_id,
          shift_code = excluded.shift_code,
          shift_start_at = excluded.shift_start_at,
          shift_end_at = excluded.shift_end_at,
          duty_role = excluded.duty_role,
          assigned_zone = excluded.assigned_zone,
          is_overtime = excluded.is_overtime,
          roster_status = excluded.roster_status,
          note = excluded.note,
          updated_at = excluded.updated_at
      `).run(
        entry.unit_id, entry.staff_id, entry.work_date, entry.shift_code,
        entry.shift_start_at, entry.shift_end_at, entry.duty_role, entry.assigned_zone,
        entry.is_overtime ? 1 : 0, entry.roster_status, entry.note, entry.updated_at
      );
      return entry;
    }

    const idx = this.mem.roster.findIndex(r => r.staff_id === entry.staff_id && r.work_date === entry.work_date);
    if (idx >= 0) this.mem.roster[idx] = { ...this.mem.roster[idx], ...entry };
    else this.mem.roster.push({ roster_id: Date.now() + Math.random(), ...entry });
    this._flushJson();
    return entry;
  }

  bulkUpsertRoster(cells = []) {
    if (this.sqliteDb) {
      this.sqliteDb.exec('BEGIN');
      try {
        for (const c of cells) {
          this.upsertRosterCell(c);
        }
        this.sqliteDb.exec('COMMIT');
      } catch (err) {
        this.sqliteDb.exec('ROLLBACK');
        throw err;
      }
      return cells.length;
    }
    for (const c of cells) {
      this.upsertRosterCell(c);
    }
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

  createSwapRequest(reqData) {
    const item = {
      swap_id: reqData.swap_id || `SWP-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 900 + 100)}`,
      unit_id: reqData.unit_id,
      request_type: reqData.request_type || 'SWAP',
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
      return item;
    }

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
    this.mem.audits.unshift({
      log_id: Date.now(),
      action,
      actor,
      unit_id,
      detail,
      created_at: nowIso
    });
    this.mem.audits = this.mem.audits.slice(0, 200);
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
    const username = String(data.username || existing?.username || staffId || authId).trim().toLowerCase();
    const displayName = String(data.display_name ?? existing?.display_name ?? username).trim();
    const passwordHash = data.password ? hashPin(data.password) : (data.password_hash ?? existing?.password_hash ?? '');
    const pinHash = data.pin ? hashPin(data.pin) : (data.pin_hash ?? existing?.pin_hash ?? '');
    const rbacRole = String(data.rbac_role || existing?.rbac_role || 'RN').toUpperCase();
    const scopeArr = Array.isArray(data.abac_unit_scope)
      ? data.abac_unit_scope
      : (existing?.abac_unit_scope || []);
    const isActive = data.is_active !== undefined ? Boolean(data.is_active) : (existing ? Boolean(existing.is_active) : true);
    const failedAttempts = data.failed_attempts !== undefined ? Number(data.failed_attempts) : (existing?.failed_attempts || 0);
    const lockedUntil = data.locked_until !== undefined ? data.locked_until : (existing?.locked_until || null);

    if (this.sqliteDb) {
      this.sqliteDb.prepare(`
        INSERT INTO sys_users_auth (
          auth_id, staff_id, username, display_name, password_hash, pin_hash, rbac_role,
          abac_unit_scope_json, failed_attempts, locked_until, last_login_at,
          is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(auth_id) DO UPDATE SET
          staff_id = excluded.staff_id,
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
        authId, staffId, username, displayName, passwordHash, pinHash, rbacRole,
        JSON.stringify(scopeArr), failedAttempts, lockedUntil,
        existing?.last_login_at || null, isActive ? 1 : 0, existing?.created_at || nowIso, nowIso
      );
      return this.getUserAuthById(authId);
    }

    const row = {
      auth_id: authId,
      staff_id: staffId,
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
    this._flushJson();
    return this._normalizeAuthRow(row);
  }

  _normalizeAuthRow(r) {
    if (!r) return null;
    return {
      ...r,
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
    const knownPrefixes = ['พว.', 'ผช.', 'นางสาว', 'น.ส.', 'นาย', 'นาง', 'ดร.'];
    let prefix = existingStaff?.prefix || (staffType === 'PN' ? 'ผช.' : 'พว.');
    let nameBody = rawName;
    for (const p of knownPrefixes) {
      if (rawName.startsWith(p)) {
        prefix = p;
        nameBody = rawName.slice(p.length).trim();
        break;
      }
    }
    const nameParts = nameBody.split(/\s+/).filter(Boolean);
    const firstName = nameParts[0] || nameBody || authRec.username;
    const lastName = nameParts.slice(1).join(' ');

    const savedStaff = this.upsertStaff({
      staff_id: existingStaff?.staff_id || undefined,
      employee_code: existingStaff?.employee_code || String(authRec.username || '').toUpperCase(),
      prefix,
      first_name: firstName,
      last_name: lastName,
      staff_type: staffType,
      clinical_ladder: existingStaff?.clinical_ladder || (staffType === 'PN' ? 'PN1' : 'N2'),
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
