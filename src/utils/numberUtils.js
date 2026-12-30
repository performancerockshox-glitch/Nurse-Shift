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
  const numVal = Number(val);
  if (!Number.isFinite(numVal)) return fallback;
  return Math.min(max, Math.max(min, numVal));
}

module.exports = {
  round1,
  round2,
  clampNum
};
