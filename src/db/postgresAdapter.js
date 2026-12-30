/**
 * Enterprise PostgreSQL Adapter — L1 Hot Memory + ACID Write-Through + LISTEN/NOTIFY Sync
 * รองรับครบทั้ง 21 ตารางของระบบ Smart Nurse Roster:
 *  - Parameterized SQL ($1, $2, ...) ป้องกัน SQL Injection 100%
 *  - ACID Transaction (BEGIN ... COMMIT) พร้อม Auto-Retry สำหรับรหัส 40001 / 40P01
 *  - Automatic Rollback & Memory Restoration เมื่อฐานข้อมูลขัดข้อง (Zero Data Drift)
 *  - PostgreSQL LISTEN / NOTIFY ซิงก์ข้อมูลข้าม Instance แบบ Real-Time
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { REQUEST_TYPES } = require('../config/rosterPolicy');

const NOTIFY_CHANNEL = 'snr_table_changed';
const RETRYABLE_PG_CODES = new Set(['40001', '40P01']);

function toIsoTs(val, fallbackIso = null) {
  if (!val) return fallbackIso;
  if (val instanceof Date) return val.toISOString();
  const strVal = String(val).trim();
  return strVal || fallbackIso;
}

function toDateStr(val, fallback = null) {
  if (!val) return fallback;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  const strVal = String(val).trim();
  return strVal ? strVal.slice(0, 10) : fallback;
}

function toJsonString(val, emptyFallback = '{}') {
  if (val === null || val === undefined) return emptyFallback;
  if (typeof val === 'string') return val.trim() || emptyFallback;
  try {
    return JSON.stringify(val);
  } catch (e) {
    return emptyFallback;
  }
}

function parseJsonSafe(val, fallback) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(String(val));
  } catch (e) {
    return fallback;
  }
}

function numOrNull(v) {
  return (v !== null && v !== undefined && v !== '') ? Number(v) : null;
}

function safeBigIntOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const numVal = Number(v);
  if (!Number.isFinite(numVal) || !Number.isInteger(numVal) || numVal <= 0) return null;
  return numVal;
}

function buildPgPoolConfig(options = {}) {
  if (options.connectionConfig) return options.connectionConfig;
  const connectionString = options.connectionString || process.env.DATABASE_URL || '';
  const max = Math.max(2, Number(options.poolMax || process.env.PGPOOL_MAX || 20));
  const idleTimeoutMillis = Number(process.env.PG_IDLE_TIMEOUT_MS || 30000);
  const connectionTimeoutMillis = Number(process.env.PG_CONNECT_TIMEOUT_MS || 8000);
  const sslMode = String(options.sslMode || process.env.PGSSLMODE || '').toLowerCase();
  const ssl = (sslMode === 'require' || sslMode === 'no-verify')
    ? { rejectUnauthorized: sslMode !== 'no-verify' }
    : undefined;

  if (connectionString) {
    return {
      connectionString,
      max,
      idleTimeoutMillis,
      connectionTimeoutMillis,
      ...(ssl ? { ssl } : {})
    };
  }

  return {
    host: options.host || process.env.PGHOST || '127.0.0.1',
    port: Number(options.port || process.env.PGPORT || 5432),
    database: options.database || process.env.PGDATABASE || 'smart_nurse_roster',
    user: options.user || process.env.PGUSER || 'postgres',
    password: options.password ?? process.env.PGPASSWORD ?? '',
    max,
    idleTimeoutMillis,
    connectionTimeoutMillis,
    ...(ssl ? { ssl } : {})
  };
}

/**
 * นิยามการแปลงข้อมูลทั้ง 21 ตาราง เรียงตามลำดับ Topological Foreign-Key (Parent -> Child)
 * (เวลา Upsert รันจากบนลงล่าง • เวลา Delete รันย้อนจากล่างขึ้นบน)
 */
const MAX_CONSEC_OFF_COL = 'max_consecutive_off_days';

const TABLE_SPECS = [
  // 1. m_system_settings
  {
    table: 'm_system_settings',
    conflictCols: ['setting_key'],
    columns: ['setting_key', 'setting_value', 'description_th', 'updated_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      return Object.entries(mem.settings || {}).map(([key, obj]) => ({
        setting_key: String(key),
        setting_value: String(typeof obj === 'object' && obj !== null ? (obj.value ?? '') : (obj ?? '')),
        description_th: String((typeof obj === 'object' && obj !== null ? obj.description_th : '') || ''),
        updated_at: toIsoTs(typeof obj === 'object' && obj !== null ? obj.updated_at : null, nowIso)
      }));
    },
    applyToMem(mem, rows) {
      const next = {};
      for (const r of rows) {
        next[String(r.setting_key)] = {
          value: String(r.setting_value ?? ''),
          description_th: String(r.description_th || ''),
          updated_at: toIsoTs(r.updated_at, new Date().toISOString())
        };
      }
      mem.settings = next;
    }
  },

  // 2. nurse_shift_definitions
  {
    table: 'nurse_shift_definitions',
    conflictCols: ['shift_code'],
    columns: [
      'shift_code', 'shift_name_th', 'short_label', 'sub_label', 'shift_category',
      'start_time', 'end_time', 'is_overnight', 'hours_count',
      'rn_allowance_rate', 'pn_allowance_rate', 'rn_ot_rate', 'pn_ot_rate',
      'rn_meal_rate', 'pn_meal_rate', 'badge_color', 'sort_order', 'is_active', 'is_system_locked'
    ],
    extractFromMem(mem) {
      return (mem.shifts || []).map(s => ({
        shift_code: String(s.shift_code || '').toUpperCase(),
        shift_name_th: String(s.shift_name_th || s.shift_code || ''),
        short_label: String(s.short_label || s.shift_code || ''),
        sub_label: String(s.sub_label || ''),
        shift_category: String(s.shift_category || 'LEAVE').toUpperCase(),
        start_time: s.start_time ? String(s.start_time).slice(0, 5) : null,
        end_time: s.end_time ? String(s.end_time).slice(0, 5) : null,
        is_overnight: Boolean(s.is_overnight),
        hours_count: Number(s.hours_count ?? 0),
        rn_allowance_rate: Number(s.rn_allowance_rate ?? 0),
        pn_allowance_rate: Number(s.pn_allowance_rate ?? 0),
        rn_ot_rate: Number(s.rn_ot_rate ?? 0),
        pn_ot_rate: Number(s.pn_ot_rate ?? 0),
        rn_meal_rate: Number(s.rn_meal_rate ?? 0),
        pn_meal_rate: Number(s.pn_meal_rate ?? 0),
        badge_color: String(s.badge_color || '#0284c7'),
        sort_order: Number(s.sort_order ?? 10),
        is_active: s.is_active !== false,
        is_system_locked: Boolean(s.is_system_locked)
      }));
    },
    applyToMem(mem, rows) {
      mem.shifts = rows.map(r => ({
        shift_code: String(r.shift_code || '').toUpperCase(),
        shift_name_th: String(r.shift_name_th || ''),
        short_label: String(r.short_label || ''),
        sub_label: String(r.sub_label || ''),
        shift_category: String(r.shift_category || 'LEAVE').toUpperCase(),
        start_time: r.start_time ? String(r.start_time).slice(0, 5) : null,
        end_time: r.end_time ? String(r.end_time).slice(0, 5) : null,
        is_overnight: Boolean(r.is_overnight),
        hours_count: Number(r.hours_count ?? 0),
        rn_allowance_rate: Number(r.rn_allowance_rate ?? 0),
        pn_allowance_rate: Number(r.pn_allowance_rate ?? 0),
        rn_ot_rate: Number(r.rn_ot_rate ?? 0),
        pn_ot_rate: Number(r.pn_ot_rate ?? 0),
        rn_meal_rate: Number(r.rn_meal_rate ?? 0),
        pn_meal_rate: Number(r.pn_meal_rate ?? 0),
        badge_color: String(r.badge_color || '#0284c7'),
        sort_order: Number(r.sort_order ?? 10),
        is_active: Boolean(r.is_active),
        is_system_locked: Boolean(r.is_system_locked)
      }));
    }
  },

  // 3. m_meal_allowance_groups
  {
    table: 'm_meal_allowance_groups',
    conflictCols: ['group_id'],
    columns: ['group_id', 'group_name', 'day_rate', 'night_rate', 'description', 'sort_order', 'is_active', 'updated_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      return (mem.mealAllowanceGroups || []).map(g => ({
        group_id: String(g.group_id),
        group_name: String(g.group_name || ''),
        day_rate: Number(g.day_rate ?? 0),
        night_rate: Number(g.night_rate ?? 0),
        description: String(g.description || ''),
        sort_order: Number(g.sort_order ?? 10),
        is_active: g.is_active !== false,
        updated_at: toIsoTs(g.updated_at, nowIso)
      }));
    },
    applyToMem(mem, rows) {
      mem.mealAllowanceGroups = rows.map(r => ({
        group_id: String(r.group_id),
        group_name: String(r.group_name || ''),
        day_rate: Number(r.day_rate ?? 0),
        night_rate: Number(r.night_rate ?? 0),
        description: String(r.description || ''),
        sort_order: Number(r.sort_order ?? 10),
        is_active: Boolean(r.is_active),
        updated_at: toIsoTs(r.updated_at)
      }));
    }
  },

  // 4. m_nursing_units
  {
    table: 'm_nursing_units',
    conflictCols: ['unit_id'],
    columns: [
      'unit_id', 'unit_code', 'unit_name', 'unit_type', 'bed_or_room_count', 'zones_json',
      'min_rn_day', 'max_rn_day', 'min_pn_day', 'max_pn_day',
      'min_rn_night', 'max_rn_night', 'min_pn_night', 'max_pn_night',
      'quota_total_day', 'quota_total_night',
      'max_consecutive_shifts', MAX_CONSEC_OFF_COL, 'default_off_quota', 'is_active'
    ],
    jsonbCols: new Set(['zones_json']),
    extractFromMem(mem) {
      return (mem.units || []).map(u => {
        const zones = Array.isArray(u.zones_list) ? u.zones_list : parseJsonSafe(u.zones_json, []);
        return {
          unit_id: String(u.unit_id),
          unit_code: String(u.unit_code || u.unit_id),
          unit_name: String(u.unit_name || ''),
          unit_type: String(u.unit_type || 'WARD').toUpperCase(),
          bed_or_room_count: Number(u.bed_or_room_count ?? 20),
          zones_json: JSON.stringify(zones),
          min_rn_day: Number(u.min_rn_day ?? 7),
          max_rn_day: numOrNull(u.max_rn_day),
          min_pn_day: Number(u.min_pn_day ?? 4),
          max_pn_day: numOrNull(u.max_pn_day),
          min_rn_night: Number(u.min_rn_night ?? 6),
          max_rn_night: numOrNull(u.max_rn_night),
          min_pn_night: Number(u.min_pn_night ?? 4),
          max_pn_night: numOrNull(u.max_pn_night),
          quota_total_day: numOrNull(u.quota_total_day),
          quota_total_night: numOrNull(u.quota_total_night),
          max_consecutive_shifts: Number(u.max_consecutive_shifts ?? 6),
          [MAX_CONSEC_OFF_COL]: Number(u[MAX_CONSEC_OFF_COL] ?? 9),
          default_off_quota: Number(u.default_off_quota ?? 15),
          is_active: u.is_active !== false
        };
      });
    },
    applyToMem(mem, rows) {
      mem.units = rows.map(r => ({
        unit_id: String(r.unit_id),
        unit_code: String(r.unit_code || r.unit_id),
        unit_name: String(r.unit_name || ''),
        unit_type: String(r.unit_type || 'WARD').toUpperCase(),
        bed_or_room_count: Number(r.bed_or_room_count ?? 20),
        zones_list: parseJsonSafe(r.zones_json, []),
        min_rn_day: Number(r.min_rn_day ?? 7),
        max_rn_day: numOrNull(r.max_rn_day),
        min_pn_day: Number(r.min_pn_day ?? 4),
        max_pn_day: numOrNull(r.max_pn_day),
        min_rn_night: Number(r.min_rn_night ?? 6),
        max_rn_night: numOrNull(r.max_rn_night),
        min_pn_night: Number(r.min_pn_night ?? 4),
        max_pn_night: numOrNull(r.max_pn_night),
        quota_total_day: numOrNull(r.quota_total_day),
        quota_total_night: numOrNull(r.quota_total_night),
        max_consecutive_shifts: Number(r.max_consecutive_shifts ?? 6),
        [MAX_CONSEC_OFF_COL]: Number(r[MAX_CONSEC_OFF_COL] ?? 9),
        default_off_quota: Number(r.default_off_quota ?? 15),
        is_active: Boolean(r.is_active)
      }));
    }
  },

  // 5. m_nursing_skills
  {
    table: 'm_nursing_skills',
    conflictCols: ['staff_type', 'skill_name'],
    columns: ['staff_type', 'skill_name', 'is_active', 'created_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const seen = new Set();
      const out = [];
      const addOne = (rawType, rawName, isActive = true, createdAt = nowIso) => {
        const type = String(rawType || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
        const name = String(rawName || '').trim();
        if (!name) return;
        const k = `${type}::${name.toLowerCase()}`;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({
          staff_type: type,
          skill_name: name,
          is_active: isActive !== false,
          created_at: toIsoTs(createdAt, nowIso)
        });
      };
      for (const s of (mem.skills || [])) {
        addOne(s.staff_type, s.skill_name, s.is_active, s.created_at);
      }
      // รับประกันให้ทักษะทั้งหมดที่บุคลากรถืออยู่มีใน Master m_nursing_skills ก่อน upsert m_staff_skills (FK-Safe 100%)
      for (const st of (mem.staff || [])) {
        const skList = Array.isArray(st.skills) ? st.skills : parseJsonSafe(st.skills_json, []);
        for (const skName of skList) addOne(st.staff_type, skName, true, nowIso);
      }
      for (const link of (mem.staffSkills || [])) {
        addOne(link.staff_type, link.skill_name, true, link.assigned_at || nowIso);
      }
      return out;
    },
    applyToMem(mem, rows) {
      mem.skills = rows.map((r, idx) => ({
        skill_id: Number(r.skill_id || (idx + 1)),
        staff_type: String(r.staff_type || 'RN').toUpperCase(),
        skill_name: String(r.skill_name || ''),
        is_active: Boolean(r.is_active),
        created_at: toIsoTs(r.created_at)
      }));
    }
  },

  // 6. m_thai_holidays
  {
    table: 'm_thai_holidays',
    conflictCols: ['holiday_date'],
    columns: ['holiday_date', 'holiday_name_th', 'holiday_type', 'source', 'is_active', 'updated_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      return (mem.holidays || []).map(h => ({
        holiday_date: toDateStr(h.holiday_date),
        holiday_name_th: String(h.holiday_name_th || ''),
        holiday_type: String(h.holiday_type || 'PUBLIC').toUpperCase(),
        source: String(h.source || 'SEED').toUpperCase(),
        is_active: h.is_active !== false,
        updated_at: toIsoTs(h.updated_at, nowIso)
      })).filter(h => Boolean(h.holiday_date));
    },
    applyToMem(mem, rows) {
      mem.holidays = rows.map(r => ({
        holiday_date: toDateStr(r.holiday_date),
        holiday_name_th: String(r.holiday_name_th || ''),
        holiday_type: String(r.holiday_type || 'PUBLIC').toUpperCase(),
        source: String(r.source || 'SEED').toUpperCase(),
        is_active: Boolean(r.is_active),
        updated_at: toIsoTs(r.updated_at)
      }));
    }
  },

  // 7. m_nursing_staff
  {
    table: 'm_nursing_staff',
    conflictCols: ['staff_id'],
    columns: [
      'staff_id', 'employee_code', 'sap_id', 'prefix', 'first_name', 'last_name', 'nickname',
      'staff_type', 'clinical_ladder', 'license_no', 'license_expiry_date', 'primary_unit_id',
      'phone', 'skills_json', 'is_in_charge', 'is_float_pool', 'count_in_shift_quota', 'base_off_quota',
      'meal_group_id', 'pin_hash', 'system_role', 'status'
    ],
    jsonbCols: new Set(['skills_json']),
    extractFromMem(mem) {
      const validMealGroups = new Set((mem.mealAllowanceGroups || []).map(g => String(g.group_id)));
      return (mem.staff || []).map(s => {
        const skillsArr = Array.isArray(s.skills) ? s.skills : parseJsonSafe(s.skills_json, []);
        const rawMg = s.meal_group_id ? String(s.meal_group_id).trim() : null;
        return {
          staff_id: String(s.staff_id),
          employee_code: String(s.employee_code || ''),
          sap_id: String(s.sap_id || ''),
          prefix: String(s.prefix || ''),
          first_name: String(s.first_name || ''),
          last_name: String(s.last_name || ''),
          nickname: String(s.nickname || ''),
          staff_type: String(s.staff_type || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN',
          clinical_ladder: String(s.clinical_ladder || (String(s.staff_type || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN')),
          license_no: String(s.license_no || ''),
          license_expiry_date: toDateStr(s.license_expiry_date, null),
          primary_unit_id: String(s.primary_unit_id || ''),
          phone: String(s.phone || ''),
          skills_json: JSON.stringify(skillsArr),
          is_in_charge: Boolean(s.is_in_charge),
          is_float_pool: Boolean(s.is_float_pool),
          count_in_shift_quota: s.count_in_shift_quota === null || s.count_in_shift_quota === undefined ? null : Boolean(s.count_in_shift_quota),
          base_off_quota: numOrNull(s.base_off_quota),
          meal_group_id: (rawMg && validMealGroups.has(rawMg)) ? rawMg : null,
          pin_hash: String(s.pin_hash || ''),
          system_role: String(s.system_role || 'RN').toUpperCase(),
          status: String(s.status || 'ACTIVE').toUpperCase()
        };
      });
    },
    applyToMem(mem, rows) {
      mem.staff = rows.map(r => ({
        staff_id: String(r.staff_id),
        employee_code: String(r.employee_code || ''),
        sap_id: String(r.sap_id || ''),
        prefix: String(r.prefix || ''),
        first_name: String(r.first_name || ''),
        last_name: String(r.last_name || ''),
        nickname: String(r.nickname || ''),
        staff_type: String(r.staff_type || 'RN').toUpperCase(),
        clinical_ladder: String(r.clinical_ladder || (String(r.staff_type || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN')),
        license_no: String(r.license_no || ''),
        license_expiry_date: toDateStr(r.license_expiry_date, null),
        primary_unit_id: String(r.primary_unit_id || ''),
        phone: String(r.phone || ''),
        skills: parseJsonSafe(r.skills_json, []),
        is_in_charge: Boolean(r.is_in_charge),
        is_float_pool: Boolean(r.is_float_pool),
        count_in_shift_quota: r.count_in_shift_quota === null || r.count_in_shift_quota === undefined ? null : Boolean(r.count_in_shift_quota),
        base_off_quota: numOrNull(r.base_off_quota),
        meal_group_id: r.meal_group_id ? String(r.meal_group_id) : null,
        pin_hash: String(r.pin_hash || ''),
        system_role: String(r.system_role || 'RN').toUpperCase(),
        status: String(r.status || 'ACTIVE').toUpperCase()
      }));
    }
  },

  // 8. m_unit_staff_assignments
  {
    table: 'm_unit_staff_assignments',
    conflictCols: ['unit_id', 'staff_id'],
    columns: ['unit_id', 'staff_id', 'assigned_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validUnits = new Set((mem.units || []).map(u => String(u.unit_id)));
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      return (mem.unitStaffAssignments || [])
        .filter(a => validUnits.has(String(a.unit_id)) && validStaff.has(String(a.staff_id)))
        .map(a => ({
          unit_id: String(a.unit_id),
          staff_id: String(a.staff_id),
          assigned_at: toIsoTs(a.assigned_at, nowIso)
        }));
    },
    applyToMem(mem, rows) {
      mem.unitStaffAssignments = rows.map(r => ({
        unit_id: String(r.unit_id),
        staff_id: String(r.staff_id),
        assigned_at: toIsoTs(r.assigned_at)
      }));
    }
  },

  // 9. sys_users_auth
  {
    table: 'sys_users_auth',
    conflictCols: ['auth_id'],
    columns: [
      'auth_id', 'staff_id', 'sap_id', 'username', 'display_name',
      'password_hash', 'pin_hash', 'rbac_role', 'abac_unit_scope_json',
      'failed_attempts', 'locked_until', 'last_login_at', 'avatar_data_url', 'is_active', 'created_at', 'updated_at'
    ],
    jsonbCols: new Set(['abac_unit_scope_json']),
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      return (mem.usersAuth || []).map(u => {
        const scope = Array.isArray(u.abac_unit_scope) ? u.abac_unit_scope : parseJsonSafe(u.abac_unit_scope_json, []);
        const sid = u.staff_id ? String(u.staff_id).trim() : null;
        return {
          auth_id: String(u.auth_id),
          staff_id: (sid && validStaff.has(sid)) ? sid : null,
          sap_id: String(u.sap_id || ''),
          username: String(u.username || '').toLowerCase(),
          display_name: String(u.display_name || ''),
          password_hash: String(u.password_hash || ''),
          pin_hash: String(u.pin_hash || ''),
          rbac_role: String(u.rbac_role || 'RN').toUpperCase(),
          abac_unit_scope_json: JSON.stringify(scope),
          failed_attempts: Number(u.failed_attempts || 0),
          locked_until: toIsoTs(u.locked_until, null),
          last_login_at: toIsoTs(u.last_login_at, null),
          avatar_data_url: String(u.avatar_data_url || ''),
          is_active: u.is_active !== false,
          created_at: toIsoTs(u.created_at, nowIso),
          updated_at: toIsoTs(u.updated_at, nowIso)
        };
      });
    },
    applyToMem(mem, rows) {
      mem.usersAuth = rows.map(r => ({
        auth_id: String(r.auth_id),
        staff_id: r.staff_id ? String(r.staff_id) : null,
        sap_id: String(r.sap_id || ''),
        username: String(r.username || '').toLowerCase(),
        display_name: String(r.display_name || ''),
        password_hash: String(r.password_hash || ''),
        pin_hash: String(r.pin_hash || ''),
        rbac_role: String(r.rbac_role || 'RN').toUpperCase(),
        abac_unit_scope: parseJsonSafe(r.abac_unit_scope_json, []),
        failed_attempts: Number(r.failed_attempts || 0),
        locked_until: toIsoTs(r.locked_until, null),
        last_login_at: toIsoTs(r.last_login_at, null),
        avatar_data_url: String(r.avatar_data_url || ''),
        is_active: Boolean(r.is_active),
        created_at: toIsoTs(r.created_at),
        updated_at: toIsoTs(r.updated_at)
      }));
    }
  },

  // 10. sys_sessions
  {
    table: 'sys_sessions',
    conflictCols: ['session_id'],
    columns: ['session_id', 'auth_id', 'staff_id', 'token_hash', 'device_info', 'ip_address', 'expires_at', 'revoked_at', 'created_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validAuth = new Set((mem.usersAuth || []).map(u => String(u.auth_id)));
      return (mem.sessions || []).map(s => ({
        session_id: String(s.session_id),
        auth_id: (s.auth_id && validAuth.has(String(s.auth_id))) ? String(s.auth_id) : null,
        staff_id: s.staff_id ? String(s.staff_id) : null,
        token_hash: String(s.token_hash),
        device_info: String(s.device_info || ''),
        ip_address: String(s.ip_address || ''),
        expires_at: toIsoTs(s.expires_at, nowIso),
        revoked_at: toIsoTs(s.revoked_at, null),
        created_at: toIsoTs(s.created_at, nowIso)
      }));
    },
    applyToMem(mem, rows) {
      mem.sessions = rows.map(r => ({
        session_id: String(r.session_id),
        auth_id: r.auth_id ? String(r.auth_id) : null,
        staff_id: r.staff_id ? String(r.staff_id) : null,
        token_hash: String(r.token_hash),
        device_info: String(r.device_info || ''),
        ip_address: String(r.ip_address || ''),
        expires_at: toIsoTs(r.expires_at),
        revoked_at: toIsoTs(r.revoked_at, null),
        created_at: toIsoTs(r.created_at)
      }));
    }
  },

  // 11. nurse_monthly_off_quotas
  {
    table: 'nurse_monthly_off_quotas',
    conflictCols: ['staff_id', 'month_str'],
    columns: ['staff_id', 'month_str', 'off_quota', 'updated_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      const out = [];
      for (const [compoundKey, quotaVal] of Object.entries(mem.monthlyQuotas || {})) {
        const sepIdx = compoundKey.indexOf('::');
        if (sepIdx <= 0) continue;
        const monthStr = compoundKey.slice(0, sepIdx);
        const staffId = compoundKey.slice(sepIdx + 2);
        if (!validStaff.has(staffId)) continue;
        out.push({
          staff_id: staffId,
          month_str: monthStr,
          off_quota: Number(quotaVal ?? 15),
          updated_at: nowIso
        });
      }
      return out;
    },
    applyToMem(mem, rows) {
      const next = {};
      for (const r of rows) {
        next[`${r.month_str}::${r.staff_id}`] = Number(r.off_quota);
      }
      mem.monthlyQuotas = next;
    }
  },

  // 12. nurse_daily_shift_quotas
  {
    table: 'nurse_daily_shift_quotas',
    conflictCols: ['unit_id', 'work_date'],
    columns: [
      'unit_id', 'work_date',
      'min_rn_day', 'max_rn_day', 'min_pn_day', 'max_pn_day',
      'min_rn_night', 'max_rn_night', 'min_pn_night', 'max_pn_night',
      'quota_total_day', 'quota_total_night',
      'max_rn_off_override', 'max_pn_off_override', 'max_off_override', 'updated_at'
    ],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validUnits = new Set((mem.units || []).map(u => String(u.unit_id)));
      const out = [];
      for (const [compoundKey, val] of Object.entries(mem.dailyShiftQuotas || {})) {
        const sepIdx = compoundKey.indexOf('::');
        if (sepIdx <= 0 || !val) continue;
        const unitId = compoundKey.slice(0, sepIdx);
        const workDate = compoundKey.slice(sepIdx + 2);
        if (!validUnits.has(unitId)) continue;
        out.push({
          unit_id: unitId,
          work_date: toDateStr(workDate),
          min_rn_day: numOrNull(val.min_rn_day),
          max_rn_day: numOrNull(val.max_rn_day),
          min_pn_day: numOrNull(val.min_pn_day),
          max_pn_day: numOrNull(val.max_pn_day),
          min_rn_night: numOrNull(val.min_rn_night),
          max_rn_night: numOrNull(val.max_rn_night),
          min_pn_night: numOrNull(val.min_pn_night),
          max_pn_night: numOrNull(val.max_pn_night),
          quota_total_day: numOrNull(val.quota_total_day),
          quota_total_night: numOrNull(val.quota_total_night),
          max_rn_off_override: numOrNull(val.max_rn_off_override),
          max_pn_off_override: numOrNull(val.max_pn_off_override),
          max_off_override: numOrNull(val.max_off_override),
          updated_at: toIsoTs(val.updated_at, nowIso)
        });
      }
      return out;
    },
    applyToMem(mem, rows) {
      const next = {};
      for (const r of rows) {
        const workDateIso = toDateStr(r.work_date);
        next[`${r.unit_id}::${workDateIso}`] = {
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
          max_off_override: numOrNull(r.max_off_override),
          updated_at: toIsoTs(r.updated_at)
        };
      }
      mem.dailyShiftQuotas = next;
    }
  },

  // 13. nurse_roster_schedules
  {
    table: 'nurse_roster_schedules',
    conflictCols: ['staff_id', 'work_date'],
    columns: [
      'unit_id', 'staff_id', 'work_date', 'shift_code', 'shift_start_at', 'shift_end_at',
      'duty_role', 'assigned_zone', 'is_overtime', 'ot_in_quota', 'roster_status',
      'note', 'badge_color', 'custom_start_time', 'custom_end_time', 'is_adhoc', 'updated_at'
    ],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validUnits = new Set((mem.units || []).map(u => String(u.unit_id)));
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      const validShifts = new Set((mem.shifts || []).map(s => String(s.shift_code).toUpperCase()));
      return (mem.roster || [])
        .filter(r => validUnits.has(String(r.unit_id)) && validStaff.has(String(r.staff_id)) && validShifts.has(String(r.shift_code || '').toUpperCase()))
        .map(r => ({
          unit_id: String(r.unit_id),
          staff_id: String(r.staff_id),
          work_date: toDateStr(r.work_date),
          shift_code: String(r.shift_code).toUpperCase(),
          shift_start_at: toIsoTs(r.shift_start_at, null),
          shift_end_at: toIsoTs(r.shift_end_at, null),
          duty_role: String(r.duty_role || 'BEDSIDE').toUpperCase(),
          assigned_zone: String(r.assigned_zone || ''),
          is_overtime: Boolean(r.is_overtime),
          ot_in_quota: Boolean(r.ot_in_quota),
          roster_status: String(r.roster_status || 'DRAFT').toUpperCase(),
          note: String(r.note || ''),
          badge_color: String(r.badge_color || ''),
          custom_start_time: String(r.custom_start_time || ''),
          custom_end_time: String(r.custom_end_time || ''),
          is_adhoc: Boolean(r.is_adhoc),
          updated_at: toIsoTs(r.updated_at, nowIso)
        }));
    },
    applyToMem(mem, rows) {
      mem.roster = rows.map(r => ({
        roster_id: Number(r.roster_id || 0),
        unit_id: String(r.unit_id),
        staff_id: String(r.staff_id),
        work_date: toDateStr(r.work_date),
        shift_code: String(r.shift_code || '').toUpperCase(),
        shift_start_at: toIsoTs(r.shift_start_at, null),
        shift_end_at: toIsoTs(r.shift_end_at, null),
        duty_role: String(r.duty_role || 'BEDSIDE'),
        assigned_zone: String(r.assigned_zone || ''),
        is_overtime: Boolean(r.is_overtime),
        ot_in_quota: Boolean(r.ot_in_quota),
        roster_status: String(r.roster_status || 'DRAFT'),
        note: String(r.note || ''),
        badge_color: String(r.badge_color || ''),
        custom_start_time: String(r.custom_start_time || ''),
        custom_end_time: String(r.custom_end_time || ''),
        is_adhoc: Boolean(r.is_adhoc),
        updated_at: toIsoTs(r.updated_at)
      }));
    }
  },

  // 14. nurse_shift_swap_requests
  {
    table: 'nurse_shift_swap_requests',
    conflictCols: ['swap_id'],
    columns: [
      'swap_id', 'unit_id', 'request_type', 'requester_staff_id',
      'requester_date', 'requester_end_date', 'requester_shift_code',
      'target_staff_id', 'target_date', 'target_shift_code',
      'reason', 'status', 'reviewed_by', 'review_note', 'created_at', 'reviewed_at'
    ],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validUnits = new Set((mem.units || []).map(u => String(u.unit_id)));
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      return (mem.swaps || [])
        .filter(s => validUnits.has(String(s.unit_id)) && validStaff.has(String(s.requester_staff_id)))
        .map(s => ({
          swap_id: String(s.swap_id),
          unit_id: String(s.unit_id),
          request_type: String(s.request_type || REQUEST_TYPES.SWAP).toUpperCase(),
          requester_staff_id: String(s.requester_staff_id),
          requester_date: toDateStr(s.requester_date),
          requester_end_date: toDateStr(s.requester_end_date, toDateStr(s.requester_date)),
          requester_shift_code: String(s.requester_shift_code || ''),
          target_staff_id: (s.target_staff_id && validStaff.has(String(s.target_staff_id))) ? String(s.target_staff_id) : null,
          target_date: toDateStr(s.target_date, null),
          target_shift_code: s.target_shift_code ? String(s.target_shift_code) : null,
          reason: String(s.reason || ''),
          status: String(s.status || 'PENDING').toUpperCase(),
          reviewed_by: s.reviewed_by ? String(s.reviewed_by) : null,
          review_note: s.review_note !== null && s.review_note !== undefined ? String(s.review_note) : null,
          created_at: toIsoTs(s.created_at, nowIso),
          reviewed_at: toIsoTs(s.reviewed_at, null)
        }));
    },
    applyToMem(mem, rows) {
      mem.swaps = rows
        .map(r => ({
          swap_id: String(r.swap_id),
          unit_id: String(r.unit_id),
          request_type: String(r.request_type || REQUEST_TYPES.SWAP),
          requester_staff_id: String(r.requester_staff_id),
          requester_date: toDateStr(r.requester_date),
          requester_end_date: toDateStr(r.requester_end_date, null),
          requester_shift_code: String(r.requester_shift_code || ''),
          target_staff_id: r.target_staff_id ? String(r.target_staff_id) : null,
          target_date: toDateStr(r.target_date, null),
          target_shift_code: r.target_shift_code ? String(r.target_shift_code) : null,
          reason: String(r.reason || ''),
          status: String(r.status || 'PENDING'),
          reviewed_by: r.reviewed_by || null,
          review_note: r.review_note ?? null,
          created_at: toIsoTs(r.created_at),
          reviewed_at: toIsoTs(r.reviewed_at, null)
        }))
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    }
  },

  // 15. nurse_roster_audit_logs (Append-Only WORM Audit Trail — ห้ามลบแถวเก่าใน PostgreSQL)
  {
    table: 'nurse_roster_audit_logs',
    conflictCols: ['log_id'],
    columns: ['log_id', 'action', 'actor', 'unit_id', 'detail', 'created_at'],
    appendOnly: true,
    selectSql: 'SELECT * FROM nurse_roster_audit_logs ORDER BY log_id DESC LIMIT 1000',
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      return (mem.audits || [])
        .filter(a => a && a.log_id !== undefined && a.log_id !== null)
        .map(a => ({
          log_id: Number(a.log_id),
          action: String(a.action || 'SYSTEM'),
          actor: String(a.actor || ''),
          unit_id: a.unit_id ? String(a.unit_id) : null,
          detail: String(a.detail || ''),
          created_at: toIsoTs(a.created_at, nowIso)
        }));
    },
    applyToMem(mem, rows) {
      mem.audits = rows
        .map(r => ({
          log_id: Number(r.log_id),
          action: String(r.action || ''),
          actor: String(r.actor || ''),
          unit_id: r.unit_id ? String(r.unit_id) : null,
          detail: String(r.detail || ''),
          created_at: toIsoTs(r.created_at)
        }))
        .sort((a, b) => Number(b.log_id) - Number(a.log_id));
    }
  },

  // 16. nurse_attendance_logs
  {
    table: 'nurse_attendance_logs',
    conflictCols: ['staff_id', 'work_date', 'shift_code'],
    columns: [
      'unit_id', 'staff_id', 'roster_id', 'work_date', 'shift_code',
      'check_in_at', 'check_out_at', 'check_in_method', 'late_minutes', 'early_leave_minutes',
      'actual_hours', 'attendance_status', 'verified_by', 'note', 'created_at', 'updated_at'
    ],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validUnits = new Set((mem.units || []).map(u => String(u.unit_id)));
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      return (mem.attendanceLogs || [])
        .filter(a => validUnits.has(String(a.unit_id)) && validStaff.has(String(a.staff_id)))
        .map(a => ({
          unit_id: String(a.unit_id),
          staff_id: String(a.staff_id),
          roster_id: safeBigIntOrNull(a.roster_id),
          work_date: toDateStr(a.work_date),
          shift_code: String(a.shift_code || 'D').toUpperCase(),
          check_in_at: toIsoTs(a.check_in_at, null),
          check_out_at: toIsoTs(a.check_out_at, null),
          check_in_method: String(a.check_in_method || 'MANUAL').toUpperCase(),
          late_minutes: Number(a.late_minutes || 0),
          early_leave_minutes: Number(a.early_leave_minutes || 0),
          actual_hours: Number(a.actual_hours || 0),
          attendance_status: String(a.attendance_status || 'ON_TIME').toUpperCase(),
          verified_by: String(a.verified_by || ''),
          note: String(a.note || ''),
          created_at: toIsoTs(a.created_at, nowIso),
          updated_at: toIsoTs(a.updated_at, nowIso)
        }));
    },
    applyToMem(mem, rows) {
      mem.attendanceLogs = rows.map(r => ({
        attendance_id: Number(r.attendance_id || 0),
        unit_id: String(r.unit_id),
        staff_id: String(r.staff_id),
        roster_id: numOrNull(r.roster_id),
        work_date: toDateStr(r.work_date),
        shift_code: String(r.shift_code || 'D'),
        check_in_at: toIsoTs(r.check_in_at, null),
        check_out_at: toIsoTs(r.check_out_at, null),
        check_in_method: String(r.check_in_method || 'MANUAL'),
        late_minutes: Number(r.late_minutes || 0),
        early_leave_minutes: Number(r.early_leave_minutes || 0),
        actual_hours: Number(r.actual_hours || 0),
        attendance_status: String(r.attendance_status || 'ON_TIME'),
        verified_by: String(r.verified_by || ''),
        note: String(r.note || ''),
        created_at: toIsoTs(r.created_at),
        updated_at: toIsoTs(r.updated_at)
      }));
    }
  },

  // 17. nurse_biometric_punches
  {
    table: 'nurse_biometric_punches',
    conflictCols: ['sap_id', 'punch_at', 'direction'],
    columns: ['sap_id', 'punch_at', 'punch_date', 'direction', 'raw_name', 'raw_dep', 'source_file', 'imported_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      return (mem.biometricPunches || []).map(p => ({
        sap_id: String(p.sap_id || ''),
        punch_at: String(p.punch_at || ''),
        punch_date: toDateStr(p.punch_date || String(p.punch_at || '').slice(0, 10)),
        direction: String(p.direction || 'IN').toUpperCase(),
        raw_name: String(p.raw_name || ''),
        raw_dep: String(p.raw_dep || ''),
        source_file: String(p.source_file || ''),
        imported_at: toIsoTs(p.imported_at, nowIso)
      })).filter(p => Boolean(p.sap_id && p.punch_at));
    },
    applyToMem(mem, rows) {
      mem.biometricPunches = rows.map((r, idx) => ({
        punch_id: Number(r.punch_id || (idx + 1)),
        sap_id: String(r.sap_id || ''),
        punch_at: String(r.punch_at || ''),
        punch_date: toDateStr(r.punch_date),
        direction: String(r.direction || 'IN').toUpperCase(),
        raw_name: String(r.raw_name || ''),
        raw_dep: String(r.raw_dep || ''),
        source_file: String(r.source_file || ''),
        imported_at: toIsoTs(r.imported_at)
      }));
    }
  },

  // 18. nurse_attendance_verifications
  {
    table: 'nurse_attendance_verifications',
    conflictCols: ['staff_id', 'work_date', 'shift_code'],
    columns: [
      'unit_id', 'staff_id', 'work_date', 'shift_code', 'decision',
      'manual_check_in', 'manual_check_out', 'reason', 'verified_by', 'verified_role', 'verified_at'
    ],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validUnits = new Set((mem.units || []).map(u => String(u.unit_id)));
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      return (mem.attendanceVerifications || [])
        .filter(v => validUnits.has(String(v.unit_id)) && validStaff.has(String(v.staff_id)))
        .map(v => ({
          unit_id: String(v.unit_id),
          staff_id: String(v.staff_id),
          work_date: toDateStr(v.work_date),
          shift_code: String(v.shift_code || 'D').toUpperCase(),
          decision: String(v.decision || 'APPROVE_FULL').toUpperCase(),
          manual_check_in: String(v.manual_check_in || ''),
          manual_check_out: String(v.manual_check_out || ''),
          reason: String(v.reason || ''),
          verified_by: String(v.verified_by || ''),
          verified_role: String(v.verified_role || ''),
          verified_at: toIsoTs(v.verified_at, nowIso)
        }));
    },
    applyToMem(mem, rows) {
      mem.attendanceVerifications = rows.map((r, idx) => ({
        verify_id: Number(r.verify_id || (idx + 1)),
        unit_id: String(r.unit_id),
        staff_id: String(r.staff_id),
        work_date: toDateStr(r.work_date),
        shift_code: String(r.shift_code || 'D'),
        decision: String(r.decision || 'APPROVE_FULL'),
        manual_check_in: String(r.manual_check_in || ''),
        manual_check_out: String(r.manual_check_out || ''),
        reason: String(r.reason || ''),
        verified_by: String(r.verified_by || ''),
        verified_role: String(r.verified_role || ''),
        verified_at: toIsoTs(r.verified_at)
      }));
    }
  },

  // 19. nurse_shift_handover_sbar
  {
    table: 'nurse_shift_handover_sbar',
    conflictCols: ['handover_id'],
    columns: [
      'handover_id', 'unit_id', 'work_date', 'from_shift_code', 'to_shift_code', 'handover_time',
      'outgoing_incharge_id', 'incoming_incharge_id', 'census_total', 'critical_patients_count',
      'sbar_situation', 'sbar_background', 'sbar_assessment', 'sbar_recommendation',
      'high_alert_notes', 'status', 'acknowledged_at', 'created_at', 'updated_at'
    ],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validUnits = new Set((mem.units || []).map(u => String(u.unit_id)));
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      return (mem.handoverSbars || [])
        .filter(h => validUnits.has(String(h.unit_id)))
        .map(h => ({
          handover_id: String(h.handover_id),
          unit_id: String(h.unit_id),
          work_date: toDateStr(h.work_date),
          from_shift_code: String(h.from_shift_code || 'N'),
          to_shift_code: String(h.to_shift_code || 'D'),
          handover_time: String(h.handover_time || '07:00'),
          outgoing_incharge_id: (h.outgoing_incharge_id && validStaff.has(String(h.outgoing_incharge_id))) ? String(h.outgoing_incharge_id) : null,
          incoming_incharge_id: (h.incoming_incharge_id && validStaff.has(String(h.incoming_incharge_id))) ? String(h.incoming_incharge_id) : null,
          census_total: Number(h.census_total || 0),
          critical_patients_count: Number(h.critical_patients_count || 0),
          sbar_situation: String(h.sbar_situation || ''),
          sbar_background: String(h.sbar_background || ''),
          sbar_assessment: String(h.sbar_assessment || ''),
          sbar_recommendation: String(h.sbar_recommendation || ''),
          high_alert_notes: String(h.high_alert_notes || ''),
          status: String(h.status || 'DRAFT'),
          acknowledged_at: toIsoTs(h.acknowledged_at, null),
          created_at: toIsoTs(h.created_at, nowIso),
          updated_at: toIsoTs(h.updated_at, nowIso)
        }));
    },
    applyToMem(mem, rows) {
      mem.handoverSbars = rows.map(r => ({
        handover_id: String(r.handover_id),
        unit_id: String(r.unit_id),
        work_date: toDateStr(r.work_date),
        from_shift_code: String(r.from_shift_code || 'N'),
        to_shift_code: String(r.to_shift_code || 'D'),
        handover_time: String(r.handover_time || '07:00'),
        outgoing_incharge_id: r.outgoing_incharge_id ? String(r.outgoing_incharge_id) : null,
        incoming_incharge_id: r.incoming_incharge_id ? String(r.incoming_incharge_id) : null,
        census_total: Number(r.census_total || 0),
        critical_patients_count: Number(r.critical_patients_count || 0),
        sbar_situation: String(r.sbar_situation || ''),
        sbar_background: String(r.sbar_background || ''),
        sbar_assessment: String(r.sbar_assessment || ''),
        sbar_recommendation: String(r.sbar_recommendation || ''),
        high_alert_notes: String(r.high_alert_notes || ''),
        status: String(r.status || 'DRAFT'),
        acknowledged_at: toIsoTs(r.acknowledged_at, null),
        created_at: toIsoTs(r.created_at),
        updated_at: toIsoTs(r.updated_at)
      }));
    }
  },

  // 20. nurse_payroll_monthly_snapshots
  {
    table: 'nurse_payroll_monthly_snapshots',
    conflictCols: ['unit_id', 'month_str', 'staff_id'],
    columns: [
      'unit_id', 'month_str', 'staff_id', 'staff_type',
      'count_d', 'count_n', 'count_ot', 'count_holiday_work',
      'total_hours', 'regular_pay', 'holiday_pay', 'ot_pay', 'total_allowance',
      'rate_snapshot_json', 'snapshot_status', 'locked_by', 'locked_at'
    ],
    jsonbCols: new Set(['rate_snapshot_json']),
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validUnits = new Set((mem.units || []).map(u => String(u.unit_id)));
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      return (mem.payrollSnapshots || [])
        .filter(p => validUnits.has(String(p.unit_id)) && validStaff.has(String(p.staff_id)))
        .map(p => ({
          unit_id: String(p.unit_id),
          month_str: String(p.month_str),
          staff_id: String(p.staff_id),
          staff_type: String(p.staff_type || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN',
          count_d: Number(p.count_d || 0),
          count_n: Number(p.count_n || 0),
          count_ot: Number(p.count_ot || 0),
          count_holiday_work: Number(p.count_holiday_work || 0),
          total_hours: Number(p.total_hours || 0),
          regular_pay: Number(p.regular_pay || 0),
          holiday_pay: Number(p.holiday_pay || 0),
          ot_pay: Number(p.ot_pay || 0),
          total_allowance: Number(p.total_allowance || 0),
          rate_snapshot_json: toJsonString(p.rate_snapshot_json ?? p.rate_snapshot, '{}'),
          snapshot_status: String(p.snapshot_status || 'LOCKED'),
          locked_by: String(p.locked_by || ''),
          locked_at: toIsoTs(p.locked_at, nowIso)
        }));
    },
    applyToMem(mem, rows) {
      mem.payrollSnapshots = rows.map((r, idx) => ({
        snapshot_id: Number(r.snapshot_id || (idx + 1)),
        unit_id: String(r.unit_id),
        month_str: String(r.month_str),
        staff_id: String(r.staff_id),
        staff_type: String(r.staff_type || 'RN'),
        count_d: Number(r.count_d || 0),
        count_n: Number(r.count_n || 0),
        count_ot: Number(r.count_ot || 0),
        count_holiday_work: Number(r.count_holiday_work || 0),
        total_hours: Number(r.total_hours || 0),
        regular_pay: Number(r.regular_pay || 0),
        holiday_pay: Number(r.holiday_pay || 0),
        ot_pay: Number(r.ot_pay || 0),
        total_allowance: Number(r.total_allowance || 0),
        rate_snapshot_json: toJsonString(r.rate_snapshot_json, '{}'),
        snapshot_status: String(r.snapshot_status || 'LOCKED'),
        locked_by: String(r.locked_by || ''),
        locked_at: toIsoTs(r.locked_at)
      }));
    }
  },

  // 21. notification_outbox
  {
    table: 'notification_outbox',
    conflictCols: ['notification_id'],
    columns: [
      'notification_id', 'event_type', 'channel', 'recipient_staff_id', 'unit_id',
      'title', 'message', 'payload_json', 'status', 'retry_count', 'last_error',
      'scheduled_at', 'sent_at', 'created_at'
    ],
    jsonbCols: new Set(['payload_json']),
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validUnits = new Set((mem.units || []).map(u => String(u.unit_id)));
      const validStaff = new Set((mem.staff || []).map(s => String(s.staff_id)));
      return (mem.notifications || []).map(n => ({
        notification_id: String(n.notification_id),
        event_type: String(n.event_type || 'SYSTEM_EVENT'),
        channel: String(n.channel || 'LINE_OA'),
        recipient_staff_id: (n.recipient_staff_id && validStaff.has(String(n.recipient_staff_id))) ? String(n.recipient_staff_id) : null,
        unit_id: (n.unit_id && validUnits.has(String(n.unit_id))) ? String(n.unit_id) : null,
        title: String(n.title || ''),
        message: String(n.message || ''),
        payload_json: toJsonString(n.payload_json ?? n.payload, '{}'),
        status: String(n.status || 'PENDING'),
        retry_count: Number(n.retry_count || 0),
        last_error: String(n.last_error || ''),
        scheduled_at: toIsoTs(n.scheduled_at, nowIso),
        sent_at: toIsoTs(n.sent_at, null),
        created_at: toIsoTs(n.created_at, nowIso)
      }));
    },
    applyToMem(mem, rows) {
      mem.notifications = rows.map(r => ({
        notification_id: String(r.notification_id),
        event_type: String(r.event_type || 'SYSTEM_EVENT'),
        channel: String(r.channel || 'LINE_OA'),
        recipient_staff_id: r.recipient_staff_id ? String(r.recipient_staff_id) : null,
        unit_id: r.unit_id ? String(r.unit_id) : null,
        title: String(r.title || ''),
        message: String(r.message || ''),
        payload_json: toJsonString(r.payload_json, '{}'),
        status: String(r.status || 'PENDING'),
        retry_count: Number(r.retry_count || 0),
        last_error: String(r.last_error || ''),
        scheduled_at: toIsoTs(r.scheduled_at),
        sent_at: toIsoTs(r.sent_at, null),
        created_at: toIsoTs(r.created_at)
      }));
    }
  },

  // 22. m_staff_skills (1NF Junction: m_nursing_staff ↔ m_nursing_skills)
  {
    table: 'm_staff_skills',
    conflictCols: ['staff_id', 'staff_type', 'skill_name'],
    columns: ['staff_id', 'staff_type', 'skill_name', 'assigned_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validStaffMap = new Map((mem.staff || []).map(s => [String(s.staff_id), s]));
      const out = [];
      const seen = new Set();
      const pushRow = (sid, rawType, rawName, assignedAt) => {
        if (!validStaffMap.has(sid)) return;
        const type = String(rawType || validStaffMap.get(sid).staff_type || 'RN').toUpperCase() === 'PN' ? 'PN' : 'RN';
        const name = String(rawName || '').trim();
        if (!name) return;
        const k = `${sid}::${type}::${name.toLowerCase()}`;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({
          staff_id: sid,
          staff_type: type,
          skill_name: name,
          assigned_at: toIsoTs(assignedAt, nowIso)
        });
      };
      if (Array.isArray(mem.staffSkills) && mem.staffSkills.length > 0) {
        for (const r of mem.staffSkills) {
          pushRow(String(r.staff_id || ''), r.staff_type, r.skill_name, r.assigned_at);
        }
      } else {
        for (const st of (mem.staff || [])) {
          const skList = Array.isArray(st.skills) ? st.skills : parseJsonSafe(st.skills_json, []);
          for (const skName of skList) pushRow(String(st.staff_id), st.staff_type, skName, nowIso);
        }
      }
      return out;
    },
    applyToMem(mem, rows) {
      mem.staffSkills = rows.map(r => ({
        staff_id: String(r.staff_id),
        staff_type: String(r.staff_type || 'RN').toUpperCase(),
        skill_name: String(r.skill_name || ''),
        assigned_at: toIsoTs(r.assigned_at)
      }));
    }
  },

  // 23. sys_user_unit_scopes (1NF ABAC Junction: sys_users_auth ↔ m_nursing_units)
  {
    table: 'sys_user_unit_scopes',
    conflictCols: ['auth_id', 'unit_id'],
    columns: ['auth_id', 'unit_id', 'granted_at'],
    extractFromMem(mem) {
      const nowIso = new Date().toISOString();
      const validAuthIds = new Set((mem.usersAuth || []).map(a => String(a.auth_id)));
      const validUnitIds = new Set((mem.units || []).map(u => String(u.unit_id)));
      const out = [];
      const seen = new Set();
      const pushRow = (aid, uid, grantedAt) => {
        if (!validAuthIds.has(aid) || !validUnitIds.has(uid)) return;
        const k = `${aid}::${uid}`;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({
          auth_id: aid,
          unit_id: uid,
          granted_at: toIsoTs(grantedAt, nowIso)
        });
      };
      if (Array.isArray(mem.userUnitScopes) && mem.userUnitScopes.length > 0) {
        for (const r of mem.userUnitScopes) {
          pushRow(String(r.auth_id || ''), String(r.unit_id || ''), r.granted_at);
        }
      } else {
        for (const a of (mem.usersAuth || [])) {
          const scope = Array.isArray(a.abac_unit_scope) ? a.abac_unit_scope : parseJsonSafe(a.abac_unit_scope_json, []);
          for (const uid of scope) pushRow(String(a.auth_id), String(uid || ''), a.updated_at || nowIso);
        }
      }
      return out;
    },
    applyToMem(mem, rows) {
      mem.userUnitScopes = rows.map(r => ({
        auth_id: String(r.auth_id),
        unit_id: String(r.unit_id),
        granted_at: toIsoTs(r.granted_at)
      }));
    }
  }
];

function computeRowKey(spec, row) {
  return spec.conflictCols.map(c => String(row[c] ?? '')).join('\u0000');
}

function buildUpsertStatement(spec, row) {
  const cols = spec.columns;
  const params = cols.map(c => row[c] === undefined ? null : row[c]);
  const placeholders = cols.map((c, idx) => (spec.jsonbCols && spec.jsonbCols.has(c)) ? `$${idx + 1}::jsonb` : `$${idx + 1}`);
  const conflictTarget = spec.conflictCols.join(', ');
  const nonKeyCols = cols.filter(c => !spec.conflictCols.includes(c));

  if (spec.appendOnly || nonKeyCols.length === 0) {
    return {
      text: `INSERT INTO ${spec.table} (${cols.join(', ')}) VALUES (${placeholders.join(', ')}) ON CONFLICT (${conflictTarget}) DO NOTHING`,
      values: params
    };
  }

  const updateAssignments = nonKeyCols.map(c => `${c} = EXCLUDED.${c}`).join(', ');
  return {
    text: `INSERT INTO ${spec.table} (${cols.join(', ')}) VALUES (${placeholders.join(', ')}) ON CONFLICT (${conflictTarget}) DO UPDATE SET ${updateAssignments}`,
    values: params
  };
}

function buildDeleteStatement(spec, keyParts) {
  const whereClauses = spec.conflictCols.map((c, idx) => `${c} = $${idx + 1}`).join(' AND ');
  return {
    text: `DELETE FROM ${spec.table} WHERE ${whereClauses}`,
    values: keyParts
  };
}

class PostgresAdapter {
  constructor(options = {}) {
    this.instanceId = `PGI-${crypto.randomBytes(4).toString('hex')}`;
    this.schemaPath = options.schemaPath || path.resolve(__dirname, '../../schemas/001_nurse_roster_postgres.sql');
    this.enableListenNotify = options.enableListenNotify !== false;
    this.maxRetries = Math.max(1, Number(options.maxRetries || 3));
    this.poolConfig = buildPgPoolConfig(options);
    this.pool = options.pool || null;
    this._ownsPool = !options.pool;
    this.listenClient = null;
    this.storage = null;

    this.isInitialized = false;
    this.dirty = false;
    this._flushChain = Promise.resolve();
    this._committedSnapshots = new Map(); // table -> Map<rowKey, { serialized, keyParts }>
    this._lastCommittedMemClone = null;
  }

  _ensurePool() {
    if (this.pool) return this.pool;
    let PgPool;
    try {
      PgPool = require('pg').Pool;
    } catch (err) {
      throw new Error('ไม่พบแพ็กเกจ "pg" สำหรับเชื่อมต่อ PostgreSQL กรุณารันคำสั่ง npm install pg');
    }
    this.pool = new PgPool(this.poolConfig);
    this.pool.on('error', (err) => {
      console.error('[PostgresAdapter Pool Error]', err?.message || err);
    });
    return this.pool;
  }

  async init(storageEngine) {
    this.storage = storageEngine;
    const pool = this._ensurePool();
    const schemaSql = fs.readFileSync(this.schemaPath, 'utf8');

    const client = await pool.connect();
    try {
      await client.query(schemaSql);
      await client.query('ALTER TABLE m_nursing_staff ADD COLUMN IF NOT EXISTS count_in_shift_quota BOOLEAN DEFAULT NULL');
      await client.query("ALTER TABLE sys_users_auth ADD COLUMN IF NOT EXISTS avatar_data_url TEXT NOT NULL DEFAULT ''");
      await client.query('CREATE INDEX IF NOT EXISTS idx_pg_swaps_requester_date ON nurse_shift_swap_requests (requester_staff_id, requester_date)');
      // Idempotent 7-Level Clinical Ladder SSOT Migration (HEAD, SR_RN, RN, NEW_RN, SR_PN, PN, NEW_PN)
      await client.query("UPDATE m_nursing_staff SET clinical_ladder = 'SR_RN' WHERE staff_type = 'RN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('N4', 'N3', 'RN4', 'RN3')");
      await client.query("UPDATE m_nursing_staff SET clinical_ladder = 'RN' WHERE staff_type = 'RN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('N2', 'RN2', 'PN2', 'PN1', 'SR_PN', 'PN', 'NEW_PN', 'PN0', '')");
      await client.query("UPDATE m_nursing_staff SET clinical_ladder = 'NEW_RN' WHERE staff_type = 'RN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('N1', 'RN1')");
      await client.query("UPDATE m_nursing_staff SET clinical_ladder = 'SR_PN' WHERE staff_type = 'PN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('PN2')");
      await client.query("UPDATE m_nursing_staff SET clinical_ladder = 'PN' WHERE staff_type = 'PN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('PN1', 'HEAD', 'N4', 'N3', 'N2', 'N1', 'SR_RN', 'RN', 'NEW_RN', '')");
      await client.query("UPDATE m_nursing_staff SET clinical_ladder = 'NEW_PN' WHERE staff_type = 'PN' AND UPPER(COALESCE(clinical_ladder, '')) IN ('PN0')");
      await client.query("UPDATE m_nursing_staff SET prefix = 'น.ส.' WHERE TRIM(COALESCE(prefix, '')) IN ('นางสาว', 'นางสาว.', 'น.ส')");
      await client.query("UPDATE sys_users_auth SET display_name = 'น.ส.' || SUBSTRING(display_name FROM 7) WHERE display_name LIKE 'นางสาว%'");
      // Idempotent SSOT Sync: m_nursing_staff (sap_id/status) ↔ sys_users_auth (pin_hash/rbac_role)
      await client.query(`
        UPDATE sys_users_auth a
        SET sap_id = s.sap_id,
            updated_at = NOW()
        FROM m_nursing_staff s
        WHERE a.staff_id = s.staff_id
          AND COALESCE(s.sap_id, '') <> ''
          AND COALESCE(a.sap_id, '') <> s.sap_id
      `);
      await client.query(`
        UPDATE m_nursing_staff s
        SET system_role = UPPER(a.rbac_role)
        FROM sys_users_auth a
        WHERE a.staff_id = s.staff_id
          AND COALESCE(a.rbac_role, '') <> ''
          AND UPPER(COALESCE(s.system_role, '')) <> UPPER(a.rbac_role)
      `);
      await client.query(`
        UPDATE m_nursing_staff s
        SET pin_hash = a.pin_hash
        FROM sys_users_auth a
        WHERE a.staff_id = s.staff_id
          AND COALESCE(a.pin_hash, '') <> ''
          AND COALESCE(s.pin_hash, '') <> a.pin_hash
      `);
      await client.query(`
        UPDATE sys_users_auth a
        SET is_active = (s.status = 'ACTIVE'),
            updated_at = NOW()
        FROM m_nursing_staff s
        WHERE a.staff_id = s.staff_id
          AND a.is_active <> (s.status = 'ACTIVE')
      `);
    } finally {
      client.release();
    }

    const hasExistingData = await this._hasAnyPersistedRows();
    if (hasExistingData) {
      await this.hydrateAllFromPostgres();
      this.dirty = false;
    } else {
      // ฐานข้อมูล PostgreSQL เปล่า: บันทึกค่าเริ่มต้น/Seed จาก StorageEngine ลง PostgreSQL ใน Transaction เดียว
      this._committedSnapshots.clear();
      this.dirty = true;
      await this.flushWrites({ forceAll: true });
    }

    if (this.enableListenNotify && typeof pool.connect === 'function' && this._ownsPool) {
      await this._startListenSubscriber().catch((err) => {
        console.warn('[PostgresAdapter LISTEN Warning] ข้ามโหมด Real-Time Listener (อาจผ่าน PgBouncer Transaction Mode):', err?.message || err);
      });
    }

    this.isInitialized = true;
    return this;
  }

  async _hasAnyPersistedRows() {
    const pool = this._ensurePool();
    const res = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM m_system_settings) AS settings_cnt,
        (SELECT COUNT(*) FROM nurse_shift_definitions) AS shifts_cnt,
        (SELECT COUNT(*) FROM m_nursing_units) AS units_cnt
    `);
    const row = res.rows?.[0] || {};
    return Number(row.settings_cnt || 0) > 0 || Number(row.shifts_cnt || 0) > 0 || Number(row.units_cnt || 0) > 0;
  }

  _captureCurrentSnapshots(mem) {
    const nextMap = new Map();
    for (const spec of TABLE_SPECS) {
      const rowMap = new Map();
      const rows = spec.extractFromMem(mem);
      for (const r of rows) {
        const key = computeRowKey(spec, r);
        const keyParts = spec.conflictCols.map(c => r[c]);
        rowMap.set(key, {
          serialized: JSON.stringify(r),
          keyParts,
          row: r
        });
      }
      nextMap.set(spec.table, rowMap);
    }
    this._committedSnapshots = nextMap;
    this._lastCommittedMemClone = JSON.stringify(mem);
  }

  async hydrateAllFromPostgres(targetTables = null) {
    if (!this.storage || !this.storage.mem) return;
    const pool = this._ensurePool();
    const filterSet = Array.isArray(targetTables) && targetTables.length > 0 ? new Set(targetTables) : null;
    const client = await pool.connect();
    try {
      for (const spec of TABLE_SPECS) {
        if (filterSet && !filterSet.has(spec.table)) continue;
        const sql = spec.selectSql || `SELECT * FROM ${spec.table}`;
        const res = await client.query(sql);
        spec.applyToMem(this.storage.mem, res.rows || []);
      }
    } finally {
      client.release();
    }
    this.storage._refreshDerivedRuntimeSets?.();
    this._captureCurrentSnapshots(this.storage.mem);
  }

  markDirty() {
    this.dirty = true;
  }

  _buildDiffOperations(mem, { forceAll = false } = {}) {
    const upserts = [];
    const deletes = [];
    const changedTables = new Set();
    const nextSnapshots = new Map();

    for (const spec of TABLE_SPECS) {
      const prevRowMap = forceAll ? new Map() : (this._committedSnapshots.get(spec.table) || new Map());
      const curRowMap = new Map();
      const rows = spec.extractFromMem(mem);

      for (const row of rows) {
        const key = computeRowKey(spec, row);
        const serialized = JSON.stringify(row);
        const keyParts = spec.conflictCols.map(c => row[c]);
        curRowMap.set(key, { serialized, keyParts, row });

        const prev = prevRowMap.get(key);
        if (!prev || prev.serialized !== serialized) {
          upserts.push({ table: spec.table, stmt: buildUpsertStatement(spec, row) });
          changedTables.add(spec.table);
        }
      }

      if (!spec.appendOnly) {
        for (const [prevKey, prevEntry] of prevRowMap.entries()) {
          if (!curRowMap.has(prevKey)) {
            deletes.push({ table: spec.table, specIndex: TABLE_SPECS.indexOf(spec), stmt: buildDeleteStatement(spec, prevEntry.keyParts) });
            changedTables.add(spec.table);
          }
        }
      } else {
        // คงจำรายการเดิมของตาราง Append-Only ไว้เพื่อไม่ยิง INSERT ซ้ำและไม่ลบประวัติเก่า
        for (const [prevKey, prevEntry] of prevRowMap.entries()) {
          if (!curRowMap.has(prevKey)) {
            curRowMap.set(prevKey, prevEntry);
          }
        }
      }

      nextSnapshots.set(spec.table, curRowMap);
    }

    // ลบข้อมูลตารางลูกก่อนตารางแม่ (Reverse Topological FK Order)
    deletes.sort((a, b) => b.specIndex - a.specIndex);

    return {
      statements: [
        ...deletes.map(d => d.stmt),
        ...upserts.map(u => u.stmt)
      ],
      changedTables: [...changedTables],
      nextSnapshots
    };
  }

  flushWrites(options = {}) {
    this._flushChain = this._flushChain.then(
      () => this._executeFlush(options),
      () => this._executeFlush(options)
    );
    return this._flushChain;
  }

  async _executeFlush({ forceAll = false } = {}) {
    if (!this.storage || !this.storage.mem) return { committed: 0, tables: [] };
    if (!this.dirty && !forceAll) return { committed: 0, tables: [] };

    const { statements, changedTables, nextSnapshots } = this._buildDiffOperations(this.storage.mem, { forceAll });
    if (statements.length === 0) {
      this.dirty = false;
      return { committed: 0, tables: [] };
    }

    const pool = this._ensurePool();
    let attempt = 0;

    while (attempt < this.maxRetries) {
      attempt++;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const stmt of statements) {
          await client.query(stmt.text, stmt.values);
        }
        const notifyPayload = JSON.stringify({
          instanceId: this.instanceId,
          tables: changedTables,
          ts: Date.now()
        });
        await client.query('SELECT pg_notify($1, $2)', [NOTIFY_CHANNEL, notifyPayload]);
        await client.query('COMMIT');

        this._committedSnapshots = nextSnapshots;
        this._lastCommittedMemClone = JSON.stringify(this.storage.mem);
        this.dirty = false;
        return { committed: statements.length, tables: changedTables };
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (rbErr) {
          // ignore secondary rollback failure
        }

        const pgCode = String(err?.code || '');
        if (RETRYABLE_PG_CODES.has(pgCode) && attempt < this.maxRetries) {
          await new Promise(r => setTimeout(r, 40 * attempt));
          continue;
        }

        // Rollback L1 Memory กลับสู่สถานะที่ Commit สำเร็จล่าสุดบน PostgreSQL ทันที (ป้องกัน Data Drift 100%)
        if (this._lastCommittedMemClone) {
          try {
            this.storage.mem = JSON.parse(this._lastCommittedMemClone);
            this.storage._refreshDerivedRuntimeSets?.();
          } catch (restoreErr) {
            console.error('[PostgresAdapter Memory Rollback Error]', restoreErr);
          }
        }
        this.dirty = false;
        throw err;
      } finally {
        client.release();
      }
    }
    return { committed: 0, tables: [] };
  }

  async _startListenSubscriber() {
    const pool = this._ensurePool();
    this.listenClient = await pool.connect();
    await this.listenClient.query(`LISTEN ${NOTIFY_CHANNEL}`);
    this.listenClient.on('notification', (msg) => {
      if (!msg || msg.channel !== NOTIFY_CHANNEL || !msg.payload) return;
      try {
        const parsed = JSON.parse(msg.payload);
        if (!parsed || parsed.instanceId === this.instanceId) return;
        const tables = Array.isArray(parsed.tables) ? parsed.tables : null;
        this.hydrateAllFromPostgres(tables).catch((err) => {
          console.warn('[PostgresAdapter Notify Refresh Error]', err?.message || err);
        });
      } catch (e) {
        // ignore malformed payload
      }
    });
    this.listenClient.on('error', (err) => {
      console.warn('[PostgresAdapter Listen Client Disconnected]', err?.message || err);
      this.listenClient = null;
    });
  }

  async checkHealth() {
    const started = Date.now();
    try {
      const pool = this._ensurePool();
      await pool.query('SELECT 1 AS ok');
      return {
        healthy: true,
        driver: 'postgres',
        latencyMs: Date.now() - started,
        totalPoolCount: Number(pool.totalCount || 0),
        idlePoolCount: Number(pool.idleCount || 0),
        waitingPoolCount: Number(pool.waitingCount || 0),
        hasPendingWrites: Boolean(this.dirty)
      };
    } catch (err) {
      return {
        healthy: false,
        driver: 'postgres',
        latencyMs: Date.now() - started,
        error: err?.message || 'PostgreSQL health check failed'
      };
    }
  }

  async getTableRowCounts() {
    const pool = this._ensurePool();
    const counts = {};
    const client = await pool.connect();
    try {
      for (const spec of TABLE_SPECS) {
        const res = await client.query(`SELECT COUNT(*) AS c FROM ${spec.table}`);
        counts[spec.table] = Number(res.rows?.[0]?.c || 0);
      }
    } finally {
      client.release();
    }
    return counts;
  }

  async syncIdentitySequences() {
    const pool = this._ensurePool();
    const identityTables = [
      ['m_nursing_skills', 'skill_id'],
      ['nurse_roster_schedules', 'roster_id'],
      ['nurse_roster_audit_logs', 'log_id'],
      ['nurse_attendance_logs', 'attendance_id'],
      ['nurse_biometric_punches', 'punch_id'],
      ['nurse_attendance_verifications', 'verify_id'],
      ['nurse_payroll_monthly_snapshots', 'snapshot_id']
    ];
    const client = await pool.connect();
    try {
      for (const [tbl, col] of identityTables) {
        await client.query(`
          SELECT setval(
            pg_get_serial_sequence('${tbl}', '${col}'),
            GREATEST(COALESCE((SELECT MAX(${col}) FROM ${tbl}), 1), 1),
            (SELECT COUNT(*) > 0 FROM ${tbl})
          )
        `);
      }
    } finally {
      client.release();
    }
  }

  async close() {
    if (this.dirty) {
      try {
        await this.flushWrites();
      } catch (e) {
        // ignore flush failure during shutdown
      }
    }
    if (this.listenClient) {
      try {
        await this.listenClient.query(`UNLISTEN ${NOTIFY_CHANNEL}`);
      } catch (unlistenErr) { /* connection may already be closed during shutdown */ }
      try {
        this.listenClient.release();
      } catch (releaseErr) { /* release is best-effort during shutdown */ }
      this.listenClient = null;
    }
    if (this.pool && this._ownsPool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}

module.exports = {
  PostgresAdapter,
  TABLE_SPECS,
  NOTIFY_CHANNEL
};
