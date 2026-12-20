/**
 * Shared Numeric Utility Helpers (SSOT) — Smart Nurse Roster Backend
 * ใช้ร่วมกันระหว่าง attendanceService, workforcePlannerService และ dashboardService
 */

function round1(val) {
  return Math.round((Number(val) || 0) * 10) / 10;
}

function round2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

module.exports = {
  round1,
  round2,
  clampNum
};
