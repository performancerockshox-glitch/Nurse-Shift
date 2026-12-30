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
- **Isomorphic Shared Policy (Backend ↔ Frontend SSOT):** [shared-policy.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/js/shared-policy.js) — โมดูล UMD กลางที่ใช้ร่วมกันโดยตรงทั้งฝั่ง Node.js (`require`) และ Browser (`window.SmartNurseSharedPolicy`) สำหรับ Enums (`RBAC_ROLES`, `ROLE_GROUPS`, `SWAP_STATUS`, `ROSTER_STATUS`, `REQUEST_TYPES`), `CLINICAL_LADDER_CATALOG`, `AVATAR_POLICY` และค่าเริ่มต้นระบบ
- **Single Source of Truth (Backend Policy & Rules):** [rosterPolicy.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/config/rosterPolicy.js) — ศูนย์รวมกฎเวร, `SETTING_KEYS` ครบทั้ง 20 รายการ และ `SECURITY_POLICY` ห้าม Hardcode ซ้ำในไฟล์อื่น (ตรวจจับโดยหมวดทดสอบ 29C–29F)
- **Data Access Layer (`src/db/` & `database/`):**
  - [storageEngine.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/db/storageEngine.js) — Multi-Driver Facade ครบ 23 ตาราง (โหลดสคีมา SQLite โดยตรงจาก [schema_sqlite.sql](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/database/schema_sqlite.sql))
  - [postgresAdapter.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/db/postgresAdapter.js) — PostgreSQL Pool, Row-Level Diff Upsert/Delete, ACID Transaction, `LISTEN/NOTIFY`
  - [001_nurse_roster_postgres.sql](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/schemas/001_nurse_roster_postgres.sql) (และสำเนาคู่ขนานที่ตรวจ Byte-Parity 100% ที่ [schema_postgresql.sql](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/database/schema_postgresql.sql)) — สคีมา PostgreSQL 23 ตารางแบบ 100% Idempotent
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

---

## 4. Accepted Design Decisions (Code Quality Audit 2026-12-30)

จากการตรวจสอบคุณภาพโค้ดเชิงลึกครบ 11 หมวดหมู่ (Code Smell & Architecture Audit) รายการต่อไปนี้เป็น **การตัดสินใจทางสถาปัตยกรรมที่คงไว้โดยเจตนา (Intentional Design Decisions)** เพื่อรับประกันความเข้ากันได้ย้อนหลัง 100% (Zero-Regression) และประสิทธิภาพระดับ `< 1 ms`:

1. **Dual-Driver Persistence Branches (`#4 Boilerplate` — 81 จุด `if (this.sqliteDb)` ใน [storageEngine.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/db/storageEngine.js)):**
   - คงโครงสร้างการเขียนคู่ระหว่าง Synchronous `node:sqlite` กับ In-Memory Store (`this.mem` สำหรับโหมด `json-file` และ L1 Cache ของ `PostgresAdapter`) ไว้โดยไม่ห่อด้วย Dynamic Proxy เพื่อหลีกเลี่ยง Overhead ในการวนลูปคำนวณกฎเวรหลายพันรอบ และรักษาความสามารถในการรัน Standalone Zero-Config (`npm test`) บนทุกสภาพแวดล้อม
   - ส่วน HTTP Route Dispatchers ทั้งหมดใน `src/routes/*.js` ได้เปลี่ยนมาใช้ Declarative Route Table ([routeTable.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/routes/routeTable.js) และ [coreRoutes.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/routes/coreRoutes.js)) จนเหลือ `if (req.method === ... && pathname === ...)` = **0 จุด**
2. **Backward-Compatibility Shims (`#7 Legacy Code` — ~89 จุด):**
   - คงลำดับการจัดเรียงหน่วยตัวอย่าง (`WARD-MED`, `ICU-01`, `ER-01`, `OPD-01`), บัญชี PIN กลาง `ADMIN_MASTER` สำหรับหน้าอนุมัติบนมือถือ (`/admin`), และการรองรับรหัสคำขอรุ่นเดิม `SWP-YYMMDD-NNNNN` ควบคู่กับรหัสแยกประเภทใหม่ (`SHB-`, `SHO-`, `SHS-`, `SHC-`, `SHR-`) เพื่อไม่ให้ข้อมูลประวัติเดิมในฐานข้อมูลสูญหายหรือเกิดเลข Running ชนกัน
3. **OOXML Standard Namespace URIs & Runtime-Controlled Inline Styles (`#2 Hardcoded`):**
   - URI มาตรฐาน `http://schemas.openxmlformats.org/...` ในตัวสร้างไฟล์ `.docx` / `.xlsx` เป็นข้อกำหนดบังคับของมาตรฐาน ECMA-376 Office Open XML (ไม่ใช่ Network Endpoint; ส่วน External Service URLs จริงถูกย้ายไปรวมศูนย์ที่ `EXTERNAL_SERVICE_URLS` ใน [rosterPolicy.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/config/rosterPolicy.js) พร้อมรองรับการ Override ผ่าน `.env`)
   - สไตล์แบบคงที่ (Static Inline Styles) ใน HTML และ JS Template ถูกย้ายเข้าสู่ Atomic Utility Classes ใน [utilities.css](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/css/utilities.css) แล้ว คงเหลือเฉพาะ Inline Styles ที่จำเป็นต่อการสลับสถานะการแสดงผลเริ่มต้น (`display: none`), ตำแหน่งพิกัด Popover แบบไดนามิก (`left`, `top`), หรือค่าที่คำนวณผ่าน `${...}` ขณะรันไทม์เท่านั้น
4. **Isomorphic Zero-Build Backend ↔ Frontend SSOT (`#8 Duplicate Code` — 0 Mirrored Definitions):**
   - ใช้โมดูล UMD กลาง [shared-policy.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/js/shared-policy.js) เชื่อมต่อระหว่าง [rosterPolicy.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/src/config/rosterPolicy.js) (Backend) กับ [ui-utils.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/js/ui-utils.js) / [auth-session.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/js/auth-session.js) (Frontend) โดยไม่ต้องพึ่งพา Bundler ทำให้ไม่มีการคัดลอกค่าคงที่ซ้ำข้ามฝั่ง (0 Mirrored Symbols) พร้อมชุดทดสอบอัตโนมัติหมวด **29 (SSOT Static Zero-Drift Guard)** ใน [verify_standalone.js](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/tests/verify_standalone.js) ตรวจความสอดคล้องทั้ง Isomorphic Policy, Database Schema 23 ตาราง และโทเคนสีแบรนด์ใน [tokens.css](file:///c:/Users/User/Desktop/His-project/nurse%20Appointment/public/css/tokens.css) ทุกครั้งที่รัน `npm test`
