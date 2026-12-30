/**
 * Single Source of Truth (SSOT) — Frontend Auth Session & RBAC Helpers
 * เชื่อมกลุ่มสิทธิ์ ROLE_GROUPS จาก window.SmartNurseSharedPolicy โดยตรง (ไม่ประกาศ Set สิทธิ์ซ้ำ)
 * ใช้ร่วมกันระหว่าง /mobile, /nurse, /admin และ / (Desktop)
 */
(function (global) {
  const sharedPol = global.SmartNurseSharedPolicy;
  const roleGroups = sharedPol?.ROLE_GROUPS;

  const KEYS = Object.freeze({
    UNIFIED_TOKEN: 'smart_nurse_roster_auth_token_v1',
    NURSE_TOKEN: 'smart_nurse_portal_token_v1',
    NURSE_STAFF_ID: 'smart_nurse_portal_staff_id',
    ADMIN_SESSION: 'smart_nurse_roster_admin_session_v1',
    DESKTOP_TOKEN: 'smart_nurse_roster_desktop_token_v1'
  });

  const ADMIN_ROLES = roleGroups.ADMIN_ROLES;
  const MANAGER_ROLES = roleGroups.MANAGER_ROLES;
  const SELF_SERVICE_ROLES = roleGroups.SELF_SERVICE_ROLES;

  function getToken() {
    const direct =
      localStorage.getItem(KEYS.UNIFIED_TOKEN) ||
      localStorage.getItem(KEYS.NURSE_TOKEN) ||
      localStorage.getItem(KEYS.DESKTOP_TOKEN) ||
      '';
    if (direct) return direct;
    try {
      const raw = localStorage.getItem(KEYS.ADMIN_SESSION);
      return raw ? (JSON.parse(raw)?.token || '') : '';
    } catch (e) {
      return '';
    }
  }

  function persistSession(token, user) {
    const tok = token || getToken();
    if (tok) {
      localStorage.setItem(KEYS.UNIFIED_TOKEN, tok);
      localStorage.setItem(KEYS.NURSE_TOKEN, tok);
      localStorage.setItem(KEYS.DESKTOP_TOKEN, tok);
    }
    if (user?.staff_id) {
      localStorage.setItem(KEYS.NURSE_STAFF_ID, user.staff_id);
    } else if (user) {
      localStorage.removeItem(KEYS.NURSE_STAFF_ID);
    }
    if (user && MANAGER_ROLES.has(user.rbac_role)) {
      const scope = Array.isArray(user.abac_unit_scope) ? user.abac_unit_scope : [];
      localStorage.setItem(KEYS.ADMIN_SESSION, JSON.stringify({
        profile: {
          staff_id: user.staff_id || user.auth_id || user.username,
          full_name: user.display_name || user.username,
          role_label: user.rbac_role,
          rbac_role: user.rbac_role,
          primary_unit_id: user.primary_unit_id || scope[0] || '',
          abac_unit_scope: scope
        },
        token: tok,
        unitId: scope[0] || user.primary_unit_id || ''
      }));
    } else if (user) {
      localStorage.removeItem(KEYS.ADMIN_SESSION);
    }
  }

  function clearAll() {
    localStorage.removeItem(KEYS.UNIFIED_TOKEN);
    localStorage.removeItem(KEYS.NURSE_TOKEN);
    localStorage.removeItem(KEYS.NURSE_STAFF_ID);
    localStorage.removeItem(KEYS.ADMIN_SESSION);
    localStorage.removeItem(KEYS.DESKTOP_TOKEN);
  }

  async function fetchMe(tokenOverride) {
    const tok = tokenOverride !== undefined ? tokenOverride : getToken();
    const headers = tok ? { Authorization: `Bearer ${tok}` } : {};
    const res = await fetch('/api/auth/me', { credentials: 'same-origin', headers });
    return res.json().catch(() => ({}));
  }

  async function logout(tokenOverride) {
    const tok = tokenOverride !== undefined ? tokenOverride : getToken();
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...(tok ? { Authorization: `Bearer ${tok}` } : {})
        },
        body: JSON.stringify({ token: tok })
      });
    } catch (e) {
      // Ignore network errors during logout
    }
    clearAll();
  }

  function resolveMobileLandingPath(user, searchString) {
    const params = new URLSearchParams(searchString !== undefined ? searchString : window.location.search);
    const nextRaw = String(params.get('next') || '').trim();
    const isSafeNext =
      nextRaw.startsWith('/') &&
      !nextRaw.startsWith('//') &&
      !nextRaw.startsWith('/mobile') &&
      !nextRaw.startsWith('/login');
    const isManager = MANAGER_ROLES.has(user?.rbac_role);

    if (isSafeNext) {
      if (nextRaw.startsWith('/admin') || nextRaw.startsWith('/approve')) {
        if (isManager) return nextRaw;
        return user?.staff_id ? '/nurse' : null;
      }
      if (nextRaw.startsWith('/nurse')) {
        if (user?.staff_id) return nextRaw;
        return isManager ? '/admin' : null;
      }
      return nextRaw;
    }
    if (isManager) return '/admin';
    return user?.staff_id ? '/nurse' : null;
  }

  global.SmartNurseAuth = Object.freeze({
    KEYS,
    ADMIN_ROLES,
    MANAGER_ROLES,
    SELF_SERVICE_ROLES,
    getToken,
    persistSession,
    clearAll,
    fetchMe,
    logout,
    resolveMobileLandingPath
  });
})(window);
