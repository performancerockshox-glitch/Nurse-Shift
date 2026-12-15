# ER Diagram & Data Dictionary — Smart Nurse Roster System (Enterprise 17-Table Schema)

เอกสารนี้อธิบายโครงสร้างฐานข้อมูล **17 ตารางครบชุดระดับโรงพยาบาล (Clean Production — ไม่มี Seed Data จำลอง)** รองรับทั้ง **SQLite 3** (`database/schema_sqlite.sql`) และ **PostgreSQL 15+** (`database/schema_postgresql.sql`)

---

## 1. Entity-Relationship Diagram (Mermaid)

```mermaid
erDiagram
    m_system_settings {
        varchar setting_key PK
        text setting_value
        text description_th
        timestamptz updated_at
    }

    m_nursing_units {
        varchar unit_id PK
        varchar unit_code UK
        varchar unit_name
        varchar unit_type
        jsonb zones_json
        smallint min_rn_day
        smallint max_rn_day
        smallint min_pn_day
        smallint max_pn_day
        smallint min_rn_night
        smallint max_rn_night
        smallint min_pn_night
        smallint max_pn_night
        smallint max_consecutive_shifts
        smallint max_consecutive_off_days
        smallint default_off_quota
    }

    nurse_shift_definitions {
        varchar shift_code PK
        varchar shift_name_th
        varchar shift_category
        time start_time
        time end_time
        boolean is_overnight
        numeric hours_count
        numeric rn_allowance_rate
        numeric pn_allowance_rate
        numeric rn_ot_rate
        numeric pn_ot_rate
    }

    m_nursing_skills {
        bigserial skill_id PK
        varchar staff_type
        varchar skill_name
        boolean is_active
    }

    m_nursing_staff {
        varchar staff_id PK
        varchar employee_code UK
        varchar full_name
        varchar staff_type
        varchar clinical_ladder
        varchar license_no
        varchar primary_unit_id FK
        jsonb skills_json
        boolean is_in_charge
        boolean is_float_pool
        text pin_hash
        varchar system_role
        varchar status
    }

    m_thai_holidays {
        date holiday_date PK
        varchar holiday_name_th
        varchar holiday_type
        varchar source
        boolean is_active
    }

    nurse_monthly_off_quotas {
        varchar staff_id PK,FK
        char month_str PK
        smallint off_quota
    }

    nurse_daily_shift_quotas {
        varchar unit_id PK,FK
        date work_date PK
        smallint min_rn_day
        smallint max_rn_day
        smallint max_rn_off_override
        smallint max_pn_off_override
    }

    nurse_roster_schedules {
        bigserial roster_id PK
        varchar unit_id FK
        varchar staff_id FK
        date work_date
        varchar shift_code FK
        timestamptz shift_start_at
        timestamptz shift_end_at
        varchar duty_role
        varchar assigned_zone
        boolean is_overtime
        varchar roster_status
    }

    nurse_shift_swap_requests {
        varchar swap_id PK
        varchar unit_id FK
        varchar request_type
        varchar requester_staff_id FK
        date requester_date
        date requester_end_date
        varchar requester_shift_code
        varchar target_staff_id FK
        date target_date
        varchar status
        varchar reviewed_by
    }

    sys_users_auth {
        varchar auth_id PK
        varchar staff_id UK,FK
        varchar username UK
        text password_hash
        text pin_hash
        varchar rbac_role
        jsonb abac_unit_scope_json
        smallint failed_attempts
        timestamptz locked_until
        boolean is_active
    }

    sys_sessions {
        varchar session_id PK
        varchar auth_id FK
        varchar staff_id FK
        varchar token_hash UK
        varchar device_info
        varchar ip_address
        timestamptz expires_at
        timestamptz revoked_at
    }

    nurse_attendance_logs {
        bigserial attendance_id PK
        varchar unit_id FK
        varchar staff_id FK
        bigint roster_id FK
        date work_date
        varchar shift_code
        timestamptz check_in_at
        timestamptz check_out_at
        varchar check_in_method
        integer late_minutes
        numeric actual_hours
        varchar attendance_status
    }

    nurse_shift_handover_sbar {
        varchar handover_id PK
        varchar unit_id FK
        date work_date
        varchar from_shift_code
        varchar to_shift_code
        varchar handover_time
        varchar outgoing_incharge_id FK
        varchar incoming_incharge_id FK
        integer census_total
        integer critical_patients_count
        text sbar_situation
        text sbar_background
        text sbar_assessment
        text sbar_recommendation
        varchar status
    }

    nurse_payroll_monthly_snapshots {
        bigserial snapshot_id PK
        varchar unit_id FK
        char month_str
        varchar staff_id FK
        varchar staff_type
        integer count_d
        integer count_n
        integer count_ot
        integer count_holiday_work
        numeric total_hours
        numeric total_allowance
        jsonb rate_snapshot_json
        varchar snapshot_status
    }

    notification_outbox {
        varchar notification_id PK
        varchar event_type
        varchar channel
        varchar recipient_staff_id FK
        varchar unit_id FK
        varchar title
        text message
        jsonb payload_json
        varchar status
        smallint retry_count
    }

    nurse_roster_audit_logs {
        bigserial log_id PK
        varchar action
        varchar actor
        varchar unit_id
        text detail
        timestamptz created_at
    }

    m_nursing_units ||--o{ m_nursing_staff : "สังกัดแผนกหลัก"
    m_nursing_units ||--o{ nurse_daily_shift_quotas : "กำหนดโควตารายวัน"
    m_nursing_units ||--o{ nurse_roster_schedules : "จัดตารางเวร"
    m_nursing_units ||--o{ nurse_shift_swap_requests : "คำขอในแผนก"
    m_nursing_units ||--o{ nurse_attendance_logs : "บันทึกเวลาเข้าออก"
    m_nursing_units ||--o{ nurse_shift_handover_sbar : "ส่งเวร SBAR"
    m_nursing_units ||--o{ nurse_payroll_monthly_snapshots : "ปิดงวดค่าตอบแทน"
    m_nursing_units ||--o{ notification_outbox : "แจ้งเตือนแผนก"

    m_nursing_staff ||--o| sys_users_auth : "บัญชีผู้ใช้และสิทธิ์"
    sys_users_auth ||--o{ sys_sessions : "เซสชันการเข้าสู่ระบบ"
    m_nursing_staff ||--o{ nurse_monthly_off_quotas : "โควตาวันหยุดรายเดือน"
    m_nursing_staff ||--o{ nurse_roster_schedules : "ขึ้นเวร/วันหยุด"
    m_nursing_staff ||--o{ nurse_shift_swap_requests : "ผู้ยื่นคำขอ"
    m_nursing_staff ||--o{ nurse_attendance_logs : "สแกนเข้าออกเวร"
    m_nursing_staff ||--o{ nurse_payroll_monthly_snapshots : "สรุปค่าเวรปิดงวด"
    m_nursing_staff ||--o{ notification_outbox : "ผู้รับแจ้งเตือน"
    m_nursing_staff ||--o{ nurse_shift_handover_sbar : "หัวหน้าเวรรับ-ส่งเวร"

    nurse_shift_definitions ||--o{ nurse_roster_schedules : "นิยามรหัสกะ"
    nurse_roster_schedules ||--o| nurse_attendance_logs : "เทียบแผนกับเวลาจริง"
```

---

## 2. สรุปตารางฐานข้อมูลทั้งหมด 17 ตาราง แบ่งตามโดเมน

| ลำดับ | กลุ่มโดเมน | ชื่อตาราง | บทบาทหลักในระบบ |
| :---: | :--- | :--- | :--- |
| 1 | Master & Config | `m_system_settings` | ค่าตั้งค่าระบบกลาง (ชื่อโรงพยาบาล, Master Password Hash, กรอบจองล่วงหน้า 2 เดือน, เวลาเปิดรอบ 08:00 น.) |
| 2 | Master & Config | `m_nursing_units` | หอผู้ป่วย/แผนก, โซนเตียง และเกณฑ์โควตาพื้นฐานแยก `RN` / `PN` กะ `D` / `N` |
| 3 | Master & Config | `nurse_shift_definitions` | นิยามรหัสกะ (`D`, `N`, `OFF`, `VAC`, `SICK`, `TRN`), เวลาข้ามคืน และอัตราค่าเวร/OT |
| 4 | Master & Config | `m_nursing_skills` | คลังรายการทักษะเฉพาะทางมาตรฐานแยก `RN` / `PN` |
| 5 | Master & Config | `m_nursing_staff` | ทะเบียนบุคลากรพยาบาล `RN` / `PN`, ใบประกอบวิชาชีพ, ทักษะ, `pin_hash` และ `system_role` |
| 6 | Master & Config | `m_thai_holidays` | ปฏิทินวันหยุดราชการและวันหยุดพิเศษสำหรับคำนวณเรตวันหยุด/OT |
| 7 | Quota & Capacity | `nurse_monthly_off_quotas` | โควตาวันหยุดรายเดือนเฉพาะบุคคล (ปรับเพิ่ม/ลด +/- ได้รายคน) |
| 8 | Quota & Capacity | `nurse_daily_shift_quotas` | การปรับโควตากะและเพดานคนหยุดสูงสุดเฉพาะรายวัน (Daily Override) |
| 9 | Roster Operations | `nurse_roster_schedules` | ตารางเวรปฏิบัติงานจริงรายวัน (`DRAFT` / `PUBLISHED` / `SWAPPED`, `IN_CHARGE`, Cross-Midnight) |
| 10 | Roster Operations | `nurse_shift_swap_requests` | คำขอจองเวร (`SHIFT_BOOKING`), ขอหยุด/ลา (`PRE_OFF_REQUEST`) และขอแลกเวร (`SWAP`) |
| 11 | Security & Auth | `sys_users_auth` | บัญชีผู้ใช้งานแยกอิสระ, รหัสผ่าน/PIN แบบ `scrypt`, สิทธิ์ `RBAC/ABAC` และกลไกล็อกบัญชี |
| 12 | Security & Auth | `sys_sessions` | จัดการ Session Token แบบ SHA-256 Hash พร้อมข้อมูลอุปกรณ์, IP, วันหมดอายุ และการ Revoke |
| 13 | Clinical & HR Ops | `nurse_attendance_logs` | บันทึกเวลาสแกนเข้า–ออกเวรจริง (`BIOMETRIC` / `QR_CODE` / `MOBILE_GPS`) เทียบแผนเวร คำนวณสายและชั่วโมงจริง |
| 14 | Clinical & HR Ops | `nurse_shift_handover_sbar` | บันทึกส่งเวรมาตรฐาน JCI SBAR รอบ `07:00` / `19:00 น.` เชื่อมหัวหน้าเวรผู้ส่ง–ผู้รับ พร้อมสถานะ `ACKNOWLEDGED` |
| 15 | Finance & Payroll | `nurse_payroll_monthly_snapshots` | ปิดงวดและล็อกยอดชั่วโมงทำงาน + ค่าเวร/OT/วันหยุด + `rate_snapshot_json` ป้องกันยอดย้อนหลังเปลี่ยน |
| 16 | Integration | `notification_outbox` | คิวแจ้งเตือนแบบ Transactional Outbox Pattern สำหรับส่งเข้า LINE OA / Mobile Push / In-App |
| 17 | Audit & Governance | `nurse_roster_audit_logs` | บันทึกประวัติการกระทำสำคัญทั้งหมดแบบย้อนกลับไม่ได้ (PDPA / JCI / ISO 27001) |
