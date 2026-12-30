/**
 * Declarative HTTP Route Table Dispatcher
 * ลด boilerplate `if (req.method === ... && pathname === ...)` ในไฟล์ src/routes/*.js
 * รองรับ:
 *  - method: string | string[] (optional; หากไม่ระบุจะรับทุก method)
 *  - path: string (exact match กับ pathname)
 *  - pattern: RegExp (match กับ pathname และส่ง match array เข้า handler)
 *  - when: (req, pathname, ctx) => boolean (predicate เพิ่มเติม)
 *  - handler: async (req, res, ctx, match) => boolean | undefined
 *    - return true  -> จบการประมวลผล (ส่ง response แล้ว)
 *    - return false -> จบ dispatcher และคืน false ให้ route ถัดไป
 *    - undefined    -> ตรวจ route ถัดไปในตาราง
 */

function matchesMethod(routeMethod, reqMethod) {
  if (!routeMethod) return true;
  if (Array.isArray(routeMethod)) return routeMethod.includes(reqMethod);
  return routeMethod === reqMethod;
}

async function dispatchRouteTable(routes, req, res, ctx) {
  const pathname = ctx?.pathname;
  for (const route of routes) {
    if (!matchesMethod(route.method, req.method)) continue;

    let match = null;
    if (route.path !== undefined) {
      if (pathname !== route.path) continue;
    } else if (route.pattern) {
      match = pathname.match(route.pattern);
      if (!match) continue;
    }

    if (route.when && !route.when(req, pathname, ctx, match)) continue;

    const result = await route.handler(req, res, ctx, match);
    if (result === true) return true;
    if (result === false) return false;
  }
  return false;
}

module.exports = { dispatchRouteTable };
