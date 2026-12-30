/**
 * Enterprise Security Guard Utilities (Zero-Dependency SSOT)
 * - HTTP Security Headers (CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy)
 * - Restricted Same-Origin / Allowlist CORS Policy
 * - HTTPS-Aware Session Cookie Builder (HttpOnly + SameSite=Lax + Auto Secure)
 * - Brute-Force Account Lockout & Per-IP Login Rate Limiter (24/7 Memory-Safe)
 * - CSV Formula Injection Neutralizer & Production Error Sanitizer
 */

const { SECURITY_POLICY } = require('../config/rosterPolicy');

const DEFAULT_API_BODY_LIMIT_BYTES = 2 * 1024 * 1024; // 2 MB สำหรับคำขอ JSON ทั่วไป
const UPLOAD_API_BODY_LIMIT_BYTES = 20 * 1024 * 1024; // 20 MB สำหรับอัปโหลดไฟล์ .xlsx / .csv แบบ Base64

const UPLOAD_BODY_PATH_PREFIXES = Object.freeze([
  '/api/staff/import/',
  '/api/attendance/import'
]);

function isHttpsRequest(req) {
  if (!req) return false;
  if (req.socket && req.socket.encrypted) return true;
  const fwdProto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return fwdProto === 'https';
}

function getClientIp(req) {
  if (!req) return 'unknown';
  const fwdFor = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const raw = fwdFor || String(req.socket?.remoteAddress || '').trim() || 'unknown';
  return raw.replace(/^::ffff:/, '').slice(0, 80);
}

function resolveBodyLimitBytes(pathname = '') {
  const itemRec = String(pathname || '');
  if (UPLOAD_BODY_PATH_PREFIXES.some(prefix => itemRec.startsWith(prefix))) {
    return UPLOAD_API_BODY_LIMIT_BYTES;
  }
  return DEFAULT_API_BODY_LIMIT_BYTES;
}

function buildSecurityHeaders(req, { isApi = false } = {}) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'X-XSS-Protection': '0'
  };
  if (isHttpsRequest(req)) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  if (!isApi) {
    headers['Content-Security-Policy'] = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'"
    ].join('; ');
  }
  return headers;
}

function parseAllowedCorsOrigins() {
  const raw = String(process.env.CORS_ALLOWED_ORIGINS || '').trim();
  if (!raw) return [];
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

function buildCorsHeaders(req) {
  const origin = String(req?.headers?.origin || '').trim();
  if (!origin) return {};

  const allowedList = parseAllowedCorsOrigins();
  if (allowedList.includes('*')) {
    return {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    };
  }

  const host = String(req?.headers?.host || '').trim().toLowerCase();
  let sameOriginAllowed = false;
  if (host) {
    try {
      const parsed = new URL(origin);
      sameOriginAllowed = parsed.host.toLowerCase() === host && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
    } catch (e) {
      sameOriginAllowed = false;
    }
  }

  if (sameOriginAllowed || allowedList.includes(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    };
  }

  return { 'Vary': 'Origin' };
}

function buildSessionCookie(token, { req = null, maxAgeSeconds = SECURITY_POLICY.SESSION_MAX_AGE_SECONDS } = {}) {
  const forceSecure = String(process.env.COOKIE_SECURE || '').trim().toLowerCase() === 'true';
  const secureFlag = (forceSecure || isHttpsRequest(req)) ? '; Secure' : '';
  if (!token) {
    return `snr_session=; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=0`;
  }
  return `snr_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secureFlag}; Max-Age=${maxAgeSeconds}`;
}

function sanitizeServerErrorMessage(err, fallbackMsg = 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์') {
  const isProd = String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
  if (isProd) return fallbackMsg;
  return err?.message || fallbackMsg;
}

/**
 * ป้องกัน CSV Formula Injection (Excel DDE / สูตรที่ขึ้นต้นด้วย =, +, -, @, Tab, CR)
 * คงค่าตัวเลขติดลบ/บวกปกติ (เช่น -4, +2, -12.5) ไว้โดยไม่ทำให้รูปแบบตัวเลขเสียหาย
 */
function sanitizeCsvCellFormula(val) {
  const strVal = val === null || val === undefined ? '' : String(val);
  if (!strVal) return '';
  const firstChar = strVal[0];
  if (firstChar === '=' || firstChar === '@' || firstChar === '\t' || firstChar === '\r') {
    return `'${strVal}`;
  }
  if ((firstChar === '+' || firstChar === '-') && !/^[+-]\d+(\.\d+)?$/.test(strVal.trim())) {
    return `'${strVal}`;
  }
  return strVal;
}

/**
 * ตัวจำกัดจำนวนครั้งการล็อกอินผิดพลาดแบบ 2 ชั้น (Per-Account Lockout + Per-IP Spraying Limit)
 * - ทำงานร่วมกับฐานข้อมูล sys_users_auth เพื่อคุ้มครองทั้ง /api/auth/login, /api/nurse/login และ /api/admin/login
 * - มีการล้างข้อมูลหมดอายุอัตโนมัติ ป้องกัน Memory Leak สำหรับระบบที่เปิดตลอด 24/7
 */
function createLoginRateLimiter({
  maxAccountFailures = SECURITY_POLICY.MAX_FAILED_LOGIN_ATTEMPTS,
  maxIpFailures = SECURITY_POLICY.MAX_IP_FAILED_ATTEMPTS,
  windowMs = SECURITY_POLICY.ACCOUNT_LOCKOUT_MINUTES * 60 * 1000,
  lockMs = SECURITY_POLICY.ACCOUNT_LOCKOUT_MINUTES * 60 * 1000,
  maxMapSize = 2000
} = {}) {
  const accountBuckets = new Map();
  const ipBuckets = new Map();

  function pruneExpired(map, now) {
    if (map.size <= maxMapSize) return;
    for (const [k, v] of map.entries()) {
      const exp = Math.max(v.lockedUntil || 0, (v.windowStart || 0) + windowMs);
      if (exp <= now) map.delete(k);
    }
  }

  function normKey(raw) {
    return String(raw || '').trim().toLowerCase();
  }

  function checkBlocked(ip, accountKey) {
    const now = Date.now();
    const ipKey = normKey(ip) || 'unknown';
    const ipEntry = ipBuckets.get(ipKey);
    if (ipEntry) {
      if (ipEntry.lockedUntil && ipEntry.lockedUntil > now) {
        const retryAfterSec = Math.max(1, Math.ceil((ipEntry.lockedUntil - now) / 1000));
        return {
          blocked: true,
          statusCode: 429,
          code: 'RATE_LIMITED',
          retryAfterSec,
          message: 'มีการพยายามเข้าสู่ระบบผิดพลาดจากเครือข่ายนี้หลายครั้งเกินกำหนด กรุณารอสักครู่แล้วลองใหม่อีกครั้ง'
        };
      }
      if (now - ipEntry.windowStart > windowMs) {
        ipBuckets.delete(ipKey);
      }
    }

    const accKey = normKey(accountKey);
    if (accKey) {
      const accEntry = accountBuckets.get(accKey);
      if (accEntry) {
        if (accEntry.lockedUntil && accEntry.lockedUntil > now) {
          const retryAfterSec = Math.max(1, Math.ceil((accEntry.lockedUntil - now) / 1000));
          return {
            blocked: true,
            statusCode: 423,
            code: 'ACCOUNT_LOCKED',
            retryAfterSec,
            message: SECURITY_POLICY.buildAccountLockedMessage('รหัสผ่าน/PIN')
          };
        }
        if (now - accEntry.windowStart > windowMs) {
          accountBuckets.delete(accKey);
        }
      }
    }
    return { blocked: false };
  }

  function recordFailure(ip, accountKey) {
    const now = Date.now();
    pruneExpired(ipBuckets, now);
    pruneExpired(accountBuckets, now);

    const ipKey = normKey(ip) || 'unknown';
    let ipEntry = ipBuckets.get(ipKey);
    if (!ipEntry || (now - ipEntry.windowStart > windowMs && (!ipEntry.lockedUntil || ipEntry.lockedUntil <= now))) {
      ipEntry = { count: 0, windowStart: now, lockedUntil: 0 };
    }
    ipEntry.count += 1;
    if (ipEntry.count >= maxIpFailures) {
      ipEntry.lockedUntil = now + lockMs;
    }
    ipBuckets.set(ipKey, ipEntry);

    let accLocked = false;
    const accKey = normKey(accountKey);
    if (accKey) {
      let accEntry = accountBuckets.get(accKey);
      if (!accEntry || (now - accEntry.windowStart > windowMs && (!accEntry.lockedUntil || accEntry.lockedUntil <= now))) {
        accEntry = { count: 0, windowStart: now, lockedUntil: 0 };
      }
      accEntry.count += 1;
      if (accEntry.count >= maxAccountFailures) {
        accEntry.lockedUntil = now + lockMs;
        accLocked = true;
      }
      accountBuckets.set(accKey, accEntry);
    }

    if (ipEntry.lockedUntil && ipEntry.lockedUntil > now) {
      return {
        blocked: true,
        statusCode: 429,
        code: 'RATE_LIMITED',
        retryAfterSec: Math.max(1, Math.ceil((ipEntry.lockedUntil - now) / 1000)),
        message: 'มีการพยายามเข้าสู่ระบบผิดพลาดจากเครือข่ายนี้หลายครั้งเกินกำหนด กรุณารอสักครู่แล้วลองใหม่อีกครั้ง'
      };
    }
    if (accLocked) {
      return {
        blocked: true,
        statusCode: 423,
        code: 'ACCOUNT_LOCKED',
        retryAfterSec: Math.max(1, Math.ceil(lockMs / 1000)),
        message: SECURITY_POLICY.buildLockoutTriggeredMessage('รหัสผ่าน/PIN', maxAccountFailures)
      };
    }
    return { blocked: false };
  }

  function clearAccount(...accountKeys) {
    for (const k of accountKeys) {
      const clean = normKey(k);
      if (clean) accountBuckets.delete(clean);
    }
  }

  return {
    checkBlocked,
    recordFailure,
    clearAccount
  };
}

module.exports = {
  getClientIp,
  resolveBodyLimitBytes,
  buildSecurityHeaders,
  buildCorsHeaders,
  buildSessionCookie,
  sanitizeServerErrorMessage,
  sanitizeCsvCellFormula,
  createLoginRateLimiter
};
