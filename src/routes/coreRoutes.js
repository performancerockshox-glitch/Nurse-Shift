/**
 * Core Top-Level API Route Table Dispatcher
 * รวมศูนย์การกระจายคำขอ (Domain Router Pipeline) และ GET /api/policy
 * ตามลำดับการทำงานเดิม 100% เพื่อ Zero-Regression
 */

const {
  loadShiftHeadcountPolicy,
  loadCrossWardPolicy,
  getPublicPolicySummary
} = require('../config/rosterPolicy');
const { dispatchRouteTable } = require('./routeTable');
const { handleAuthRoutes } = require('./authRoutes');
const { handleRosterRoutes } = require('./rosterRoutes');
const { handleMasterRoutes } = require('./masterRoutes');
const { handleStaffRoutes } = require('./staffRoutes');
const { handlePortalRoutes } = require('./portalRoutes');
const { handleCompensationRoutes } = require('./compensationRoutes');
const { handlePublishRoutes } = require('./publishRoutes');
const { handleSwapRoutes } = require('./swapRoutes');
const { handleReportRoutes } = require('./reportRoutes');
const { handleWorkforceRoutes } = require('./workforceRoutes');
const { handleAttendanceRoutes } = require('./attendanceRoutes');
const { handleDashboardRoutes } = require('./dashboardRoutes');
const { handleDeficitFillRoutes } = require('./deficitFillRoutes');
const { handleCrossWardRoutes } = require('./crossWardRoutes');
const { handleLoginAlertRoutes } = require('./loginAlertRoutes');
const { handleEnterpriseRoutes } = require('./enterpriseRoutes');

const MASTER_EXACT_PATHS = new Set([
  '/api/settings',
  '/api/skills',
  '/api/audits',
  '/api/units',
  '/api/shifts',
  '/api/holidays'
]);
const MASTER_PREFIXES = ['/api/settings/', '/api/units/', '/api/shifts/', '/api/holidays/'];
const PORTAL_EXACT_PATHS = new Set(['/api/admin/directory', '/api/admin/login', '/api/admin/dashboard']);
const SWAP_EXACT_PATHS = new Set(['/api/swaps', '/api/admin/swaps/approve-batch']);

function hasAnyPrefix(pathname, prefixes) {
  return prefixes.some(prefix => pathname.startsWith(prefix));
}

async function getPublicPolicy(req, res, ctx) {
  const { sendJson, storage, getHorizonPolicy } = ctx;
  sendJson(res, 200, {
    success: true,
    policy: getPublicPolicySummary(getHorizonPolicy(), loadShiftHeadcountPolicy(storage), loadCrossWardPolicy(storage))
  });
  return true;
}

async function delegatePublishRoutes(req, res, ctx) {
  const handled = await handlePublishRoutes({
    req,
    res,
    pathname: ctx.pathname,
    storage: ctx.storage,
    readJsonBody: ctx.readJsonBody,
    sendJson: ctx.sendJson,
    requireAuth: ctx.requireAuth,
    MANAGER_ROLES: ctx.MANAGER_ROLES,
    checkHorizon: ctx.checkHorizon,
    getCurrentAuth: ctx.getCurrentAuth,
    applySwapReviewDecision: ctx.applySwapReviewDecision,
    buildFullRosterResponse: ctx.buildFullRosterResponse,
    logAudit: ctx.logAudit
  });
  return handled ? true : undefined;
}

function wrapDomainRouter(routerFn) {
  return async (req, res, ctx) => {
    const handled = await routerFn(req, res, ctx);
    return handled ? true : undefined;
  };
}

const CORE_API_PIPELINE = [
  { method: 'GET', path: '/api/policy', handler: getPublicPolicy },
  { when: (_req, p) => p.startsWith('/api/auth/'), handler: wrapDomainRouter(handleAuthRoutes) },
  { handler: wrapDomainRouter(handleRosterRoutes) },
  { when: (_req, p) => MASTER_EXACT_PATHS.has(p) || hasAnyPrefix(p, MASTER_PREFIXES), handler: wrapDomainRouter(handleMasterRoutes) },
  { when: (_req, p) => p === '/api/staff' || p.startsWith('/api/staff/') || p.startsWith('/api/quotas/'), handler: wrapDomainRouter(handleStaffRoutes) },
  { when: (_req, p) => p.startsWith('/api/nurse/') || PORTAL_EXACT_PATHS.has(p), handler: wrapDomainRouter(handlePortalRoutes) },
  { when: (_req, p) => p.startsWith('/api/compensation-master') || p.startsWith('/api/meal-groups'), handler: wrapDomainRouter(handleCompensationRoutes) },
  { handler: delegatePublishRoutes },
  { when: (_req, p) => SWAP_EXACT_PATHS.has(p) || p.startsWith('/api/swaps/'), handler: wrapDomainRouter(handleSwapRoutes) },
  { when: (_req, p) => p.startsWith('/api/reports/payroll') || p.startsWith('/api/payroll/snapshots'), handler: wrapDomainRouter(handleReportRoutes) },
  { when: (_req, p) => p.startsWith('/api/workforce'), handler: wrapDomainRouter(handleWorkforceRoutes) },
  { when: (_req, p) => p.startsWith('/api/attendance/'), handler: wrapDomainRouter(handleAttendanceRoutes) },
  { when: (_req, p) => p.startsWith('/api/dashboard/'), handler: wrapDomainRouter(handleDashboardRoutes) },
  { when: (_req, p) => p.startsWith('/api/roster/deficit-fill/'), handler: wrapDomainRouter(handleDeficitFillRoutes) },
  { when: (_req, p) => p.startsWith('/api/cross-ward/'), handler: wrapDomainRouter(handleCrossWardRoutes) },
  { when: (_req, p) => p.startsWith('/api/admin/login-alerts/'), handler: wrapDomainRouter(handleLoginAlertRoutes) },
  { handler: wrapDomainRouter(handleEnterpriseRoutes) }
];

async function handleCoreRoutes(req, res, ctx) {
  return dispatchRouteTable(CORE_API_PIPELINE, req, res, ctx);
}

module.exports = { handleCoreRoutes };
