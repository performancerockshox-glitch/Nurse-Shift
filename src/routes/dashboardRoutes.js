/**
 * Executive & Operations Command Dashboard API Routes
 * Handles:
 *  - GET /api/dashboard/overview?month=YYYY-MM&unitId=ALL|<unit_id>
 */

const { buildCommandDashboard } = require('../services/dashboardService');
const { isSuperAdminRole } = require('../config/rosterPolicy');
const { dispatchRouteTable } = require('./routeTable');

async function getCommandDashboardOverview(req, res, ctx) {
  const {
    query, sendJson, storage,
    requireAuth, getCurrentAuth, getCurrentThaiMonth,
    MANAGER_ROLES
  } = ctx;

  const unitId = String(query.unitId || query.unit_id || 'ALL').trim() || 'ALL';
  if (!requireAuth(MANAGER_ROLES, unitId !== 'ALL' ? unitId : null)) return true;

  const currentAuth = getCurrentAuth ? getCurrentAuth() : null;
  const allowedUnitScope = Array.isArray(currentAuth?.abac_unit_scope) ? currentAuth.abac_unit_scope : [];
  const monthStr = String(query.month || '').trim() || getCurrentThaiMonth();

  const data = buildCommandDashboard(storage, {
    monthStr,
    unitId,
    allowedUnitScope,
    includeAudits: isSuperAdminRole(currentAuth?.rbac_role)
  });
  sendJson(res, 200, { success: true, data });
  return true;
}

const DASHBOARD_ROUTES = [
  { method: 'GET', path: '/api/dashboard/overview', handler: getCommandDashboardOverview }
];

async function handleDashboardRoutes(req, res, ctx) {
  return dispatchRouteTable(DASHBOARD_ROUTES, req, res, ctx);
}

module.exports = { handleDashboardRoutes };
