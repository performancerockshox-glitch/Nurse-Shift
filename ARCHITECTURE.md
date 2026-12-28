# 🏛️ สิ่งที่ต้องรู้ประจำโปรเจกต์ `nurse Appointment` (Core Architecture & Engineering Blueprint)

เอกสารนี้บันทึกโครงสร้างสถาปัตยกรรมหลักและหลักการทางวิศวกรรมที่ผู้พัฒนาและ AI Agent **ต้องทราบและยึดถือเสมอ** เมื่อดูแลหรือต่อยอดระบบบริหารจัดการตารางเวรทางการพยาบาล (`nurse Appointment`)

---

## 1. สถาปัตยกรรมฐานข้อมูล 2-Layer Hybrid Persistence (`L1 Hot Memory + ACID PostgreSQL Write-Through`)

เนื่องจากระบบคำนวณกฎตารางเวรคลินิก ([rosterValidator.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/services/rosterValidator.js) และ [deficitFillService.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/services/deficitFillService.js)) ต้องประมวลผลตรวจสอบเงื่อนไขซับซ้อนหลายพันรอบต่อการเกลี่ยเวร 1 ครั้ง และ [storageEngine.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/db/storageEngine.js) มีโครงสร้าง In-Memory (`this.mem`) รองรับครบทั้ง **21 ตาราง / 100+ เมธอด** ระบบจึงใช้สถาปัตยกรรม **2-Layer Hybrid Persistence** ที่ให้ทั้งความเร็วระดับ `< 1 ms` และความมั่นคงของ **PostgreSQL 100%**:

```mermaid
flowchart TD
    UI["Web Desktop (/) & Mobile Portals (/nurse, /admin)"]
    API["HTTP API Dispatcher (server.js & apiRoutes.js)"]
    SE["StorageEngine (Multi-Driver Facade: postgres | node:sqlite | json-file)"]
    MEM["L1 Hot Memory Store (Read < 1 ms สำหรับคำนวณกฎเวร 12-Pillar & Tier OT)"]
    PGA["PostgresAdapter (Connection Pool + ACID Transaction Queue)"]
    PGB["PgBouncer (Transaction Pooling — รองรับ Burst 08:00 น.)"]
    PG[("PostgreSQL 16+ Database (21 ตารางจริง + JSONB + BRIN Index)")]
    SYNC["PostgreSQL LISTEN / NOTIFY Channel (ซิงก์ข้าม Container อัตโนมัติ)"]

    UI -->|"REST JSON"| API
    API -->|"Read / Validate"| SE
    SE -->|"อ่านความเร็วสูง"| MEM
    API -->|"Write / Approve / Publish"| SE
    SE -->|"Enqueue Parameterized SQL ($1, $2...)"| PGA
    API -->|"await storage.flushWrites() ก่อนส่ง Response"| PGA
    PGA -->|"BEGIN ... COMMIT (Auto-Retry 40001/40P01)"| PGB
    PGB --> PG
    PG -.->|"NOTIFY snr_table_changed"| SYNC
    SYNC -.->|"Refresh ตารางที่เปลี่ยนเข้า L1 ทันที"| MEM
```

### กฎเหล็กการทำงานของชั้นฐานข้อมูล
1. **Multi-Driver Backward Compatibility (`DB_MODE=postgres | sqlite | json | auto`):**
   - ห้ามตัดโหมด `node:sqlite` หรือ `json-file` ทิ้งเด็ดขาด เพื่อให้ระบบยังรันแบบ Standalone Zero-Config และรันชุดทดสอบอัตโนมัติ `npm test` ได้ทันทีบนทุกเครื่อง
   - เมื่อตั้งค่า `DB_MODE=postgres` (หรือตั้ง `DATABASE_URL` / `PGHOST` ใน `.env` ตอนรัน `server.js`) ระบบจะเชื่อมต่อ PostgreSQL ผ่าน [postgresAdapter.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/db/postgresAdapter.js)
2. **ACID Commit Before HTTP Response (Zero Data Loss):**
   - ในโหมด `postgres` ชั้น HTTP Dispatcher ใน [server.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/server.js) จะบังคับรอ `await storage.flushWrites()` ให้ PostgreSQL `COMMIT` สำเร็จก่อนส่ง HTTP Response เสมอ
   - หากเกิดข้อผิดพลาดระหว่าง `COMMIT` ระบบจะ `ROLLBACK` บน PostgreSQL และคืนค่า `this.mem` กลับสู่ Snapshot ล่าสุดที่ Commit สำเร็จทันที (Zero Data Drift) พร้อมส่ง HTTP `500 POSTGRES_COMMIT_FAILED`
3. **Append-Only Audit Trail:**
   - ตาราง `nurse_roster_audit_logs` ใน PostgreSQL เป็น **Append-Only** (`appendOnly: true` + BRIN Index บน `created_at`) ห้ามลบประวัติ Audit เก่าในฐานข้อมูลแม้ใน L1 Memory จะจำกัดจำนวนรายการล่าสุดไว้ก็ตาม

---

## 2. แผนผังโมดูลระบบ (Clean Modular Architecture)

### ฝั่ง Backend (`src/`)
- **Single Source of Truth (SSOT Policy):** [rosterPolicy.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/config/rosterPolicy.js) — ค่าคงที่ กฎเวร Enums (`RBAC_ROLES`, `SWAP_STATUS`, `ROSTER_STATUS`, `REQUEST_TYPES`, `SETTING_KEYS`) ห้าม Hardcode ซ้ำในไฟล์อื่น (ตรวจจับโดยหมวดทดสอบ 29C)
- **Data Access Layer (`src/db/`):**
  - [storageEngine.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/db/storageEngine.js) — Multi-Driver Facade ครบ 21 ตาราง
  - [postgresAdapter.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/db/postgresAdapter.js) — PostgreSQL Pool, Row-Level Diff Upsert/Delete, ACID Transaction, `LISTEN/NOTIFY`
  - [001_nurse_roster_postgres.sql](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/schemas/001_nurse_roster_postgres.sql) — สคีมา PostgreSQL 21 ตารางแบบ 100% Idempotent
- **API Route Modules (`src/routes/` — 14 ไฟล์):**
  - [apiRoutes.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/routes/apiRoutes.js) (Dispatcher & Auth Guard), `authRoutes.js`, `rosterRoutes.js`, `publishRoutes.js`, `deficitFillRoutes.js`, `swapRoutes.js`, `masterRoutes.js`, `staffRoutes.js`, `portalRoutes.js`, `compensationRoutes.js`, `attendanceRoutes.js`, `workforceRoutes.js`, `reportRoutes.js`, `dashboardRoutes.js`, `enterpriseRoutes.js`

### ฝั่ง Frontend (`public/` — แยก Web กับ Mobile อิสระจากกัน)
- **SSOT Helper กลาง:** [ui-utils.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/js/ui-utils.js) (`window.SmartNurseUI`: Icons, Formatters, `createApiClient`, Runtime Policy) และ [buttons.css](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/css/buttons.css) (คลาสปุ่มกลางทุกหน้า)
- **ฝั่ง Web Desktop (`/` — [index.html](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/index.html)):**
  - โมดูล JS: `app.js` + `roster-popovers.js`, `swap-queue-ui.js`, `units-shifts-master-ui.js`, `staff-accounts-ui.js`, `deficit-autofill.js`, `compensation-ui.js`, `holidays-audits.js`, `attendance-reconcile.js`, `workforce-planner.js`, `dashboard-overview.js`
  - โมดูล CSS: `app.css`, `web-popovers.css`, `web-analytics.css`, `roster-modals.css`, `buttons.css`, `month-stepper.css`, `shadcn-datetime-picker.css`
- **ฝั่ง Mobile (`/mobile`, `/nurse`, `/admin`):**
  - ใช้ฐานสไตล์ร่วมเฉพาะมือถือที่ [mobile-shared.css](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/css/mobile-shared.css) คู่กับ `nurse-portal.css` / `admin-portal.css` (ห้ามนำ CSS มือถือไปปนกับ CSS ฝั่งเว็บ)

---

## 3. คำสั่งสำคัญสำหรับดูแลฐานข้อมูลและการทดสอบ

```bash
# รันชุดทดสอบอัตโนมัติครบทุกหมวด (Zero-Regression Guard)
npm test

# รันตรวจเฉพาะการโหลด Asset JS/CSS ของหน้าเว็บอย่างรวดเร็ว (~1 วินาที)
node tests/verify_standalone.js --only=bundle

# เปิดใช้งาน PostgreSQL 16 + PgBouncer ด้วย Docker
docker compose -f docker-compose.postgres.yml up -d

# ตรวจสอบสถานะการเชื่อมต่อและจำนวนแถวใน PostgreSQL ทั้ง 21 ตาราง
npm run db:check:pg

# โอนย้ายข้อมูลเดิมจาก SQLite/JSON (./data) ขึ้นสู่ PostgreSQL ในคำสั่งเดียว
npm run db:migrate:pg
```
