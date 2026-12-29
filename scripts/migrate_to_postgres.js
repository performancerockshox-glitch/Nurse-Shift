/**
 * เครื่องมือโอนย้ายข้อมูลจาก SQLite / JSON ขึ้นสู่ฐานข้อมูล PostgreSQL (ครบทั้ง 23 ตารางแบบ Idempotent)
 *
 * วิธีใช้งาน:
 *   1) ตรวจสอบการเชื่อมต่อและจำนวนแถวใน PostgreSQL:
 *      npm run db:check:pg
 *   2) โอนย้ายข้อมูลจาก ./data (SQLite หรือ JSON) ขึ้น PostgreSQL:
 *      npm run db:migrate:pg
 */

const fs = require('fs');
const path = require('path');
const { StorageEngine } = require('../src/db/storageEngine');
const { PostgresAdapter, TABLE_SPECS } = require('../src/db/postgresAdapter');

function loadLocalEnv() {
  const envPath = path.resolve(__dirname, '../.env');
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

async function runMigration() {
  loadLocalEnv();
  const checkOnly = process.argv.includes('--check-only');
  const sourceModeArg = (process.argv.find(a => a.startsWith('--source=')) || '').slice(9).trim().toLowerCase();
  const dataDir = process.env.DATA_DIR
    ? path.resolve(__dirname, '..', process.env.DATA_DIR)
    : path.resolve(__dirname, '../data');

  console.log('=========================================================================');
  console.log('🐘 [PostgreSQL Migration & Health Tool] ระบบบริหารจัดการตารางเวรทางการพยาบาล');
  console.log('=========================================================================');

  const adapter = new PostgresAdapter({ enableListenNotify: false });
  const health = await adapter.checkHealth();
  if (!health.healthy) {
    console.error(`❌ ไม่สามารถเชื่อมต่อฐานข้อมูล PostgreSQL ได้: ${health.error}`);
    console.error('   กรุณาตรวจสอบค่า DATABASE_URL หรือ PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD ในไฟล์ .env');
    await adapter.close();
    process.exit(1);
  }
  console.log(`✅ เชื่อมต่อ PostgreSQL สำเร็จ (Latency: ${health.latencyMs} ms)`);

  // สร้าง/อัปเดตสคีมาทั้ง 23 ตารางแบบ Idempotent ก่อนเสมอ
  const schemaSql = fs.readFileSync(adapter.schemaPath, 'utf8');
  await adapter._ensurePool().query(schemaSql);

  if (checkOnly) {
    const pgCounts = await adapter.getTableRowCounts();
    console.log(`\n📊 สรุปจำนวนแถวปัจจุบันในฐานข้อมูล PostgreSQL (${TABLE_SPECS.length} ตาราง):`);
    for (const spec of TABLE_SPECS) {
      console.log(`  • ${spec.table.padEnd(36, ' ')} : ${pgCounts[spec.table] ?? 0} แถว`);
    }
    await adapter.close();
    return;
  }

  // โหลดข้อมูลต้นทางจาก SQLite (หรือ JSON)
  const sourceStorage = new StorageEngine({
    dataDir,
    mode: sourceModeArg || 'sqlite',
    disableAutoPostgres: true,
    seedDemoData: false
  });
  console.log(`📂 อ่านข้อมูลต้นทางจากโหมด: ${sourceStorage.driverName} (${dataDir})`);

  const exportedMem = sourceStorage.exportAllMemoryState();
  await sourceStorage.close();

  // ผูก exportedMem เข้ากับจำลอง Storage Holder แล้วสั่ง Flush All ใน Transaction เดียว
  adapter.storage = {
    mem: exportedMem,
    _refreshDerivedRuntimeSets: () => {}
  };
  adapter.dirty = true;

  const t0 = Date.now();
  const flushResult = await adapter.flushWrites({ forceAll: true });
  await adapter.syncIdentitySequences();
  const elapsedMs = Date.now() - t0;

  const pgCounts = await adapter.getTableRowCounts();
  console.log(`\n🚀 โอนย้ายข้อมูลสำเร็จ (${flushResult.committed} คำสั่ง SQL ภายใน ${elapsedMs} ms):`);
  console.log('-------------------------------------------------------------------------');
  console.log(`${'ตาราง (Table)'.padEnd(38, ' ')} | ${'ต้นทาง'.padStart(8, ' ')} | ${'PostgreSQL'.padStart(10, ' ')}`);
  console.log('-------------------------------------------------------------------------');
  for (const spec of TABLE_SPECS) {
    const srcCount = spec.extractFromMem(exportedMem).length;
    const dstCount = pgCounts[spec.table] ?? 0;
    console.log(`${spec.table.padEnd(38, ' ')} | ${String(srcCount).padStart(8, ' ')} | ${String(dstCount).padStart(10, ' ')}`);
  }
  console.log('-------------------------------------------------------------------------');
  console.log('✅ พร้อมสลับไปใช้ PostgreSQL โดยตั้งค่า DB_MODE=postgres ในไฟล์ .env แล้วรัน npm start');

  await adapter.close();
}

if (require.main === module) {
  runMigration().catch((err) => {
    console.error('❌ [Migration Error]:', err);
    process.exit(1);
  });
}

module.exports = {
  runMigration
};
