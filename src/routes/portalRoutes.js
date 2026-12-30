/**
 * Mobile Nurse & Admin Portal Routes Dispatcher (Phase 2A Clean Architecture)
 * แยกหน้าที่ออกเป็น 2 โมดูลย่อยเพื่อความดูแลง่ายและลดขนาดฟังก์ชัน:
 *  - nursePortalRoutes.js (/api/nurse/directory, /login, /me-roster)
 *  - adminPortalRoutes.js (/api/admin/directory, /login, /dashboard)
 */

const { handleNursePortalRoutes } = require('./nursePortalRoutes');
const { handleAdminPortalRoutes } = require('./adminPortalRoutes');

async function handlePortalRoutes(req, res, ctx) {
  if (await handleNursePortalRoutes(req, res, ctx)) return true;
  if (await handleAdminPortalRoutes(req, res, ctx)) return true;
  return false;
}

module.exports = {
  handlePortalRoutes
};
