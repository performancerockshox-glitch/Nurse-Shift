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

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 25 * 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('รูปแบบ JSON ไม่ถูกต้อง'));
      }
    });
    req.on('error', reject);
  });
}

function createNurseRosterServer(options = {}) {
  const storage = options.storage || new StorageEngine({
    dataDir: options.dataDir || (process.env.DATA_DIR ? path.resolve(__dirname, process.env.DATA_DIR) : path.join(__dirname, 'data')),
    mode: options.dbMode || process.env.DB_MODE || 'auto',
    seedDemoData: options.seedDemoData
  });

  const hospitalName = options.hospitalName || storage.getSetting('hospital_name', '') || process.env.HOSPITAL_NAME || 'ศูนย์การแพทย์กาญจนาภิเษก';
  const apiHandler = createApiHandler(storage, { hospitalName, seedDemoData: Boolean(storage.seedDemoData) });
  const publicDir = path.join(__dirname, 'public');

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization'
      });
      return res.end();
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const query = Object.fromEntries(parsedUrl.searchParams.entries());

    if (pathname.startsWith('/api/')) {
      return apiHandler(req, res, { pathname, query, readJsonBody, sendJson });
    }

    // Serve static files from ./public (รองรับเส้นทางสั้น /mobile, /login, /nurse และ /admin สำหรับมือถือ)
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
    const safePath = path.normalize(path.join(publicDir, relPath));
    if (!safePath.startsWith(publicDir)) {
      res.writeHead(403);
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

  return { server, storage };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3210);
  const { server, storage } = createNurseRosterServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log('==================================================================');
    console.log('🏥 Smart Nurse Roster System (RN & PN | D 07:00-19:00, N 19:00-07:00)');
    console.log(`🗄️  Storage Engine : ${storage.driverName}`);
    console.log(`🌐 Web Application: http://localhost:${PORT}`);
    console.log('==================================================================');
  });
}

module.exports = {
  createNurseRosterServer
};
