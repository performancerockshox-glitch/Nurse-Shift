/**
 * 🏥 Smart Nurse Roster System (RN & PN | เวร D 07:00-19:00 และ N 19:00-07:00)
 * Standalone Zero-Dependency HTTP Server
 * - ไม่ต้องติดตั้งไลบรารีภายนอก (คัดลอกโฟลเดอร์ไปรันด้วย `node server.js` บนเครื่องใดก็ได้ทันที)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { StorageEngine } = require('./src/db/storageEngine');
const { createApiHandler } = require('./src/routes/apiRoutes');
const { resolveHospitalName } = require('./src/config/rosterPolicy');
const {
  isBlockedPublicAssetPath,
  resolveBodyLimitBytes,
  buildSecurityHeaders,
  buildCorsHeaders,
  verifyCsrfProtection,
  isUnsupportedFormContentType,
  sanitizeServerErrorMessage
} = require('./src/utils/securityGuard');

// โหลดค่าจากไฟล์ .env ในโฟลเดอร์เดียวกัน (ถ้ามี) โดยไม่ต้องพึ่งแพ็กเกจ dotenv ภายนอก
function loadLocalEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadLocalEnv();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

function sendJson(res, statusCode, payload, extraHeaders = {}, req = null) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...buildSecurityHeaders(req, { isApi: true }),
    ...buildCorsHeaders(req),
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let receivedBytes = 0;
    let rejected = false;
    req.on('data', chunk => {
      if (rejected) return;
      receivedBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
      if (receivedBytes > maxBytes) {
        rejected = true;
        const err = new Error('ขนาดข้อมูลคำขอเกินขีดจำกัดที่อนุญาต');
        err.statusCode = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        req.resume();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (rejected) return;
      if (!raw.trim()) return resolve({});
      if (isUnsupportedFormContentType(req)) {
        const mediaErr = new Error('รองรับเฉพาะ Content-Type: application/json เท่านั้น');
        mediaErr.statusCode = 415;
        mediaErr.code = 'UNSUPPORTED_MEDIA_TYPE';
        return reject(mediaErr);
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        const parseErr = new Error('รูปแบบ JSON ไม่ถูกต้อง');
        parseErr.statusCode = 400;
        parseErr.code = 'INVALID_JSON';
        reject(parseErr);
      }
    });
    req.on('error', err => {
      if (!rejected) reject(err);
    });
  });
}

function createNurseRosterServer(options = {}) {
  const storage = options.storage || new StorageEngine({
    dataDir: options.dataDir || (process.env.DATA_DIR ? path.resolve(__dirname, process.env.DATA_DIR) : path.join(__dirname, 'data')),
    mode: options.dbMode || process.env.DB_MODE || 'auto',
    seedDemoData: options.seedDemoData,
    allowAutoPostgres: !options.dataDir
  });

  const hospitalName = options.hospitalName || resolveHospitalName(storage);
  const apiHandler = createApiHandler(storage, { hospitalName, seedDemoData: Boolean(storage.seedDemoData) });
  const publicDir = path.join(__dirname, 'public');
  const ready = storage.initAsync();

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const isApiRequest = pathname.startsWith('/api/');

    // ติดตั้ง HTTP Security Headers มาตรฐานระดับองค์กรกับทุกคำตอบ (HTML, API, Binary Export)
    const baseSecHeaders = buildSecurityHeaders(req, { isApi: isApiRequest });
    for (const [hdrKey, hdrVal] of Object.entries(baseSecHeaders)) {
      res.setHeader(hdrKey, hdrVal);
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...baseSecHeaders,
        ...buildCorsHeaders(req)
      });
      return res.end();
    }

    const query = Object.fromEntries(parsedUrl.searchParams.entries());
    const boundSendJson = (targetRes, statusCode, payload, extraHeaders = {}) =>
      sendJson(targetRes, statusCode, payload, extraHeaders, req);
    const bodyLimitBytes = resolveBodyLimitBytes(pathname);
    const boundReadJsonBody = (targetReq) => readJsonBody(targetReq, bodyLimitBytes);

    if (isApiRequest) {
      const csrfCheck = verifyCsrfProtection(req);
      if (!csrfCheck.ok) {
        return boundSendJson(res, csrfCheck.statusCode, {
          success: false,
          code: csrfCheck.code,
          message: csrfCheck.message
        });
      }
      if (storage.pgAdapter) {
        try {
          await ready;
        } catch (initErr) {
          console.error('[PostgreSQL Init Error]', initErr);
          return boundSendJson(res, 503, {
            success: false,
            code: 'POSTGRES_UNAVAILABLE',
            message: sanitizeServerErrorMessage(initErr, 'ไม่สามารถเชื่อมต่อฐานข้อมูล PostgreSQL ได้ในขณะนี้')
          });
        }

        let bufferedJson = null;
        const deferredSendJson = (targetRes, statusCode, payload, extraHeaders = {}) => {
          bufferedJson = { targetRes, statusCode, payload, extraHeaders };
        };

        await apiHandler(req, res, { pathname, query, readJsonBody: boundReadJsonBody, sendJson: deferredSendJson });

        try {
          if (storage.pgAdapter && storage.pgAdapter.dirty) {
            await storage.flushWrites();
          }
          if (bufferedJson && !res.writableEnded) {
            boundSendJson(bufferedJson.targetRes, bufferedJson.statusCode, bufferedJson.payload, bufferedJson.extraHeaders);
          }
        } catch (commitErr) {
          console.error('[PostgreSQL Commit Error]', commitErr);
          if (!res.headersSent && !res.writableEnded) {
            boundSendJson(res, 500, {
              success: false,
              code: 'POSTGRES_COMMIT_FAILED',
              message: sanitizeServerErrorMessage(commitErr, 'บันทึกข้อมูลลงฐานข้อมูล PostgreSQL ไม่สำเร็จ (ระบบ Rollback อัตโนมัติแล้ว)')
            });
          }
        }
        return;
      }

      return apiHandler(req, res, { pathname, query, readJsonBody: boundReadJsonBody, sendJson: boundSendJson });
    }

    // Serve static files from ./public (รองรับเส้นทางสั้น /mobile, /login, /nurse และ /admin สำหรับมือถือ)
    if (pathname !== '/' && pathname !== '' && isBlockedPublicAssetPath(pathname)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }
    let relPath;
    if (pathname === '/' || pathname === '') {
      relPath = 'index.html';
    } else if (pathname === '/mobile' || pathname === '/mobile/' || pathname === '/login' || pathname === '/login/') {
      relPath = 'mobile-login.html';
    } else if (pathname === '/nurse' || pathname === '/nurse/') {
      relPath = 'nurse.html';
    } else if (pathname === '/admin' || pathname === '/admin/' || pathname === '/approve' || pathname === '/approve/') {
      relPath = 'admin.html';
    } else {
      relPath = pathname.replace(/^\/+/, '');
    }
    const safePath = path.resolve(publicDir, relPath);
    const publicPrefix = publicDir.endsWith(path.sep) ? publicDir : `${publicDir}${path.sep}`;
    if (safePath !== publicDir && !safePath.startsWith(publicPrefix)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }

    let targetFile = safePath;
    if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
      targetFile = path.join(publicDir, 'index.html');
    }

    try {
      const ext = path.extname(targetFile).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(targetFile);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache'
      });
      res.end(content);
    } catch (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('ไม่พบไฟล์ที่ร้องขอ');
    }
  });

  return { server, storage, ready };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3210);
  const { server, storage, ready } = createNurseRosterServer();
  ready
    .then(() => {
      server.listen(PORT, '0.0.0.0', () => {
        console.log('==================================================================');
        console.log('🏥 Smart Nurse Roster System (RN & PN | D 07:00-19:00, N 19:00-07:00)');
        console.log(`🗄️  Storage Engine : ${storage.driverName} (DB_MODE=${storage.requestedMode} | DATABASE_URL=${process.env.DATABASE_URL ? 'set' : 'empty'} | PGHOST=${process.env.PGHOST ? 'set' : 'empty'})`);
        console.log(`🌐 Web Application: http://localhost:${PORT}`);
        console.log('==================================================================');
      });
    })
    .catch((err) => {
      console.error('❌ [Startup Failed] ไม่สามารถเริ่มต้นระบบฐานข้อมูลได้:', err?.message || err);
      process.exit(1);
    });

  const gracefulShutdown = async (signal) => {
    console.log(`\n🛑 ได้รับสัญญาณ ${signal} กำลังปิดการเชื่อมต่อฐานข้อมูลอย่างปลอดภัย...`);
    try {
      await storage.close();
    } catch (closeErr) { /* best-effort DB close during SIGINT/SIGTERM */ }
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

module.exports = {
  createNurseRosterServer
};
