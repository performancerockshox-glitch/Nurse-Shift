/**
 * Strategic Nursing Workforce Planning & What-If Simulator Routes (Public Hospital Edition)
 * Handles:
 *  - GET  /api/workforce/profile
 *  - PUT  /api/workforce/profile
 *  - GET  /api/workforce/analysis
 *  - POST /api/workforce/simulate
 *  - POST /api/workforce/report/docx
 */

const { resolveHospitalName } = require('../config/rosterPolicy');
const {
  loadWorkforceProfile,
  saveWorkforceProfile,
  computeOrganizationWorkforceAnalysis,
  runStrategicWhatIfSimulation
} = require('../services/workforcePlannerService');
const { generateWorkforceExecutiveDocx } = require('../services/workforceDocxGenerator');

async function handleWorkforceRoutes(req, res, ctx) {
  const {
    pathname, query, readJsonBody, sendJson, storage, config,
    requireAuth, getHeadNurseAllowedUnits, logAudit, getCurrentAuth, getCurrentThaiMonth,
    ADMIN_ROLES, MANAGER_ROLES
  } = ctx;

  // 1. GET /api/workforce/profile
  if (req.method === 'GET' && pathname === '/api/workforce/profile') {
    if (!requireAuth(MANAGER_ROLES)) return true;
    const profile = loadWorkforceProfile(storage);
    sendJson(res, 200, { success: true, profile });
    return true;
  }

  // 2. PUT /api/workforce/profile
  if (req.method === 'PUT' && pathname === '/api/workforce/profile') {
    if (!requireAuth(ADMIN_ROLES)) return true;
    const body = await readJsonBody(req);
    const saved = saveWorkforceProfile(storage, body);
    logAudit({
      action: 'UPDATE_WORKFORCE_PROFILE',
      unit_id: null,
      detail: `ปรับเกณฑ์คำนวณอัตรากำลังพลองค์กร (โหมด: ${saved.calculation_mode}, วันทำการ ${saved.working_days_per_year} วัน/ปี, Relief ${saved.relief_factor_pct}%, เงินเดือน RN ${saved.rn_monthly_salary_cost} / PN ${saved.pn_monthly_salary_cost})`
    });
    sendJson(res, 200, { success: true, profile: saved });
    return true;
  }

  // 3. GET /api/workforce/analysis?month=YYYY-MM&unitId=ALL&mode=SHIFT_BASED
  if (req.method === 'GET' && pathname === '/api/workforce/analysis') {
    const requestedUnitId = query.unitId && query.unitId !== 'ALL' ? String(query.unitId) : null;
    if (!requireAuth(MANAGER_ROLES, requestedUnitId)) return true;
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    const unitFilterId = requestedUnitId || (allowedUnits && allowedUnits.size > 0 ? Array.from(allowedUnits)[0] : null);
    const monthStr = /^\d{4}-\d{2}$/.test(String(query.month || '')) ? String(query.month) : getCurrentThaiMonth();
    const modeOverride = ['SHIFT_BASED', 'NHPPD_BASED', 'HYBRID_MAX'].includes(String(query.mode || '').toUpperCase())
      ? { calculation_mode: String(query.mode).toUpperCase() }
      : null;

    const analysis = computeOrganizationWorkforceAnalysis({
      storage,
      monthStr,
      profileOverride: modeOverride,
      unitFilterId
    });
    sendJson(res, 200, { success: true, analysis });
    return true;
  }

  // 4. POST /api/workforce/simulate
  if (req.method === 'POST' && pathname === '/api/workforce/simulate') {
    const body = await readJsonBody(req);
    const requestedUnitId = body.unitId && body.unitId !== 'ALL' ? String(body.unitId) : null;
    if (!requireAuth(MANAGER_ROLES, requestedUnitId)) return true;
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    const unitFilterId = requestedUnitId || (allowedUnits && allowedUnits.size > 0 ? Array.from(allowedUnits)[0] : null);
    const monthStr = /^\d{4}-\d{2}$/.test(String(body.month || '')) ? String(body.month) : getCurrentThaiMonth();
    const modeOverride = ['SHIFT_BASED', 'NHPPD_BASED', 'HYBRID_MAX'].includes(String(body.calculation_mode || '').toUpperCase())
      ? { calculation_mode: String(body.calculation_mode).toUpperCase() }
      : null;

    const analysis = computeOrganizationWorkforceAnalysis({
      storage,
      monthStr,
      profileOverride: modeOverride,
      unitFilterId
    });
    const simulation = runStrategicWhatIfSimulation({ analysis, scenario: body });
    sendJson(res, 200, { success: true, analysis, simulation });
    return true;
  }

  // 5. POST /api/workforce/report/docx
  if (req.method === 'POST' && pathname === '/api/workforce/report/docx') {
    const body = await readJsonBody(req);
    const requestedUnitId = body.unitId && body.unitId !== 'ALL' ? String(body.unitId) : null;
    if (!requireAuth(MANAGER_ROLES, requestedUnitId)) return true;
    const allowedUnits = getHeadNurseAllowedUnits ? getHeadNurseAllowedUnits() : null;
    const unitFilterId = requestedUnitId || (allowedUnits && allowedUnits.size > 0 ? Array.from(allowedUnits)[0] : null);
    const monthStr = /^\d{4}-\d{2}$/.test(String(body.month || '')) ? String(body.month) : getCurrentThaiMonth();
    const modeOverride = ['SHIFT_BASED', 'NHPPD_BASED', 'HYBRID_MAX'].includes(String(body.calculation_mode || '').toUpperCase())
      ? { calculation_mode: String(body.calculation_mode).toUpperCase() }
      : null;

    const analysis = computeOrganizationWorkforceAnalysis({
      storage,
      monthStr,
      profileOverride: modeOverride,
      unitFilterId
    });
    const simulation = body.include_simulation === false
      ? null
      : runStrategicWhatIfSimulation({ analysis, scenario: body.scenario || body });

    const hospitalName = resolveHospitalName(storage, config);
    const currentAuth = getCurrentAuth();

    const docxBuffer = generateWorkforceExecutiveDocx({
      hospitalName,
      analysis,
      simulation,
      generatedBy: currentAuth?.displayName || 'หัวหน้ากลุ่มงานการพยาบาล'
    });

    const safeMonth = String(monthStr).replace(/[^0-9-]/g, '');
    const asciiName = `Strategic_Workforce_Plan_${safeMonth}.docx`;
    const thaiFileName = `รายงานวางแผนอัตรากำลังพลเชิงยุทธศาสตร์_${safeMonth}.docx`;

    logAudit({
      action: 'EXPORT_WORKFORCE_EXECUTIVE_DOCX',
      unit_id: unitFilterId,
      detail: `ส่งออกรายงานผู้บริหารวางแผนอัตรากำลังพล (.docx) เดือน ${monthStr} (${analysis.organization_summary.units_count} แผนก${simulation ? ` • แผนจำลอง ${simulation.scenario.horizon_years} ปี` : ''})`
    });

    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(thaiFileName)}`,
      'Content-Length': docxBuffer.length,
      'Cache-Control': 'no-store'
    });
    res.end(docxBuffer);
    return true;
  }

  return false;
}

module.exports = {
  handleWorkforceRoutes
};
