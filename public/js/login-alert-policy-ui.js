/**
 * Login Security Email Alert Admin Panel UI Module (Strictly SUPER_ADMIN Only)
 * แสดงผลในแท็บตั้งค่ากลาง (#tab-attendance-master) เฉพาะบัญชี SUPER_ADMIN
 * รองรับ:
 *  - เปิด/ปิดการแจ้งเตือน Login ทางอีเมล (Resend HTTPS API หรือ Custom Webhook)
 *  - ตั้งค่าผู้รับ (คั่นด้วย ,), Username ที่ยกเว้น, Cooldown กันสแปม, ตัวกรองเหตุการณ์และบทบาท
 *  - ปุ่มส่งอีเมลทดสอบ (POST /api/admin/login-alerts/test)
 *  - ตารางประวัติการส่งอีเมลล่าสุด 20 รายการ (notification_outbox channel='EMAIL')
 */
(function () {
  const { esc, isSuperAdminRole, RBAC_ROLES } = window.SmartNurseUI;
  const ROLE_OPTIONS = [
    { code: RBAC_ROLES.SUPER_ADMIN, label: RBAC_ROLES.SUPER_ADMIN },
    { code: RBAC_ROLES.ADMIN, label: RBAC_ROLES.ADMIN },
    { code: RBAC_ROLES.HEAD_NURSE, label: RBAC_ROLES.HEAD_NURSE },
    { code: RBAC_ROLES.RN, label: RBAC_ROLES.RN },
    { code: RBAC_ROLES.PN, label: RBAC_ROLES.PN }
  ];

  let deps = null;
  let bound = false;
  let lastPolicy = null;
  let lastProviderStatus = null;
  let lastAlerts = [];

  function getState() {
    return deps ? deps.getState() : {};
  }

  function init(injectedDeps) {
    deps = injectedDeps;
    if (!bound) {
      bindEvents();
      bound = true;
    }
    syncCardVisibility();
  }

  function syncCardVisibility() {
    const card = document.getElementById('card-login-email-alert-policy');
    if (!card) return false;
    const allowed = isSuperAdminRole(getState().currentUser);
    card.style.display = allowed ? '' : 'none';
    return allowed;
  }

  async function load() {
    if (!deps) return;
    if (!syncCardVisibility()) return;
    try {
      const res = await deps.api('/api/admin/login-alerts/policy');
      lastPolicy = res?.policy || {
        enabled: false,
        recipients: [],
        notify_on_success: true,
        notify_on_lockout: true,
        notify_roles: [],
        skip_usernames: [],
        cooldown_seconds: 60
      };
      lastProviderStatus = res?.providerStatus || { configured: false, provider: 'NONE', fromAddress: '', maskedHint: '', envDefaultRecipient: '' };
      lastAlerts = Array.isArray(res?.recentAlerts) ? res.recentAlerts : [];
      render();
    } catch (err) {
      deps.showToast(`โหลดการตั้งค่าแจ้งเตือนอีเมลไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  function render() {
    if (!syncCardVisibility()) return;
    const pol = lastPolicy || {};
    const prov = lastProviderStatus || { configured: false, provider: 'NONE' };

    const statusPill = document.getElementById('la-status-pill');
    if (statusPill) {
      statusPill.className = `aa-status-pill ${pol.enabled ? 'is-on' : 'is-off'}`;
      statusPill.textContent = pol.enabled ? 'เปิดแจ้งเตือนแล้ว' : 'ปิดอยู่';
    }

    const provPill = document.getElementById('la-provider-pill');
    if (provPill) {
      if (prov.configured) {
        provPill.className = 'aa-status-pill is-on';
        provPill.textContent = `พร้อมส่ง (${prov.provider}: ${prov.maskedHint || 'OK'})`;
      } else {
        provPill.className = 'aa-status-pill is-off';
        provPill.textContent = 'ยังไม่ตั้งค่า RESEND_API_KEY / WEBHOOK';
      }
    }

    const enabledEl = document.getElementById('set-la-enabled');
    if (enabledEl) enabledEl.checked = Boolean(pol.enabled);

    const onSuccessEl = document.getElementById('set-la-notify-success');
    if (onSuccessEl) onSuccessEl.checked = pol.notify_on_success !== false;

    const onLockoutEl = document.getElementById('set-la-notify-lockout');
    if (onLockoutEl) onLockoutEl.checked = pol.notify_on_lockout !== false;

    const recEl = document.getElementById('set-la-recipients');
    if (recEl) {
      const recList = Array.isArray(pol.recipients) ? pol.recipients : [];
      recEl.value = recList.join(', ');
      if (recList.length === 0 && prov.envDefaultRecipient) {
        recEl.placeholder = `ค่าจาก Env: ${prov.envDefaultRecipient} (คั่นหลายอีเมลด้วย ,)`;
      }
    }

    const skipEl = document.getElementById('set-la-skip-usernames');
    if (skipEl) {
      skipEl.value = (Array.isArray(pol.skip_usernames) ? pol.skip_usernames : []).join(', ');
    }

    const cdEl = document.getElementById('set-la-cooldown');
    if (cdEl) cdEl.value = String(pol.cooldown_seconds ?? 60);

    const rolesBox = document.getElementById('la-notify-roles-box');
    if (rolesBox) {
      const selected = new Set(Array.isArray(pol.notify_roles) ? pol.notify_roles : []);
      rolesBox.innerHTML = ROLE_OPTIONS.map(r => `
        <label class="headcount-ladder-item u-min-height-36px-9efc">
          <input type="checkbox" data-la-role="${esc(r.code)}" ${selected.has(r.code) ? 'checked' : ''} />
          <span><strong>${esc(r.label)}</strong></span>
        </label>
      `).join('');
    }

    const fromHint = document.getElementById('la-provider-hint');
    if (fromHint) {
      fromHint.textContent = prov.configured
        ? `ช่องทางปัจจุบัน: ${prov.provider} • ผู้ส่ง: ${prov.fromAddress || '-'}${prov.envDefaultRecipient ? ` • อีเมลสำรองจาก Env: ${prov.envDefaultRecipient}` : ''}`
        : 'ตั้งค่า Env Var บน Railway: RESEND_API_KEY + ALERT_EMAIL_FROM (แนะนำ) หรือ EMAIL_WEBHOOK_URL (+ EMAIL_WEBHOOK_SECRET) โดยไม่ต้องใส่ Key ในฐานข้อมูล';
    }

    renderLogsTable();
  }

  function renderLogsTable() {
    const tbody = document.getElementById('la-recent-logs-tbody');
    if (!tbody) return;
    if (!Array.isArray(lastAlerts) || lastAlerts.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="u-text-align-center-91a8 u-color-hex-64748b-0640 u-padding-14px-8ebc">ยังไม่มีประวัติการส่งอีเมลแจ้งเตือน</td></tr>`;
      return;
    }
    tbody.innerHTML = lastAlerts.map(row => {
      const payloadObj = row.payload || {};
      const statusBadge = row.status === 'SENT'
        ? '<span class="kpi-pill ok">ส่งแล้ว</span>'
        : (row.status === 'FAILED'
          ? `<span class="kpi-pill crit" title="${esc(row.last_error || '')}">ล้มเหลว</span>`
          : '<span class="kpi-pill warn">รอส่ง</span>');
      const evtLabel = row.event_type === 'USER_LOCKOUT_ALERT'
        ? 'บัญชีถูกล็อก'
        : (row.event_type === 'USER_LOGIN_ALERT_TEST' ? 'ทดสอบ' : 'Login สำเร็จ');
      return `
        <tr>
          <td class="u-white-space-nowrap-86ab">${esc(payloadObj.occurred_at_thai || row.created_at || '-')}</td>
          <td>${esc(evtLabel)}</td>
          <td><strong>${esc(payloadObj.display_name || payloadObj.username || '-')}</strong>${payloadObj.rbac_role ? ` <small class="u-color-hex-64748b-0640">(${esc(payloadObj.rbac_role)})</small>` : ''}</td>
          <td>${esc(payloadObj.source_channel || '-')}</td>
          <td class="u-white-space-nowrap-86ab">${esc(payloadObj.ip_address || '-')}</td>
          <td class="u-text-align-center-91a8">${statusBadge}${row.status === 'FAILED' && row.last_error ? `<div class="u-font-size-10-5px-4ade u-color-hex-dc2626-2056 u-margin-top-2px-7a21 u-max-width-180px-532b u-overflow-hidden-6982 u-text-overflow-ellipsis-2bf1 u-white-space-nowrap-86ab" title="${esc(row.last_error)}">${esc(row.last_error)}</div>` : ''}</td>
        </tr>
      `;
    }).join('');
  }

  function collectFormPolicy() {
    const enabled = Boolean(document.getElementById('set-la-enabled')?.checked);
    const notify_on_success = Boolean(document.getElementById('set-la-notify-success')?.checked);
    const notify_on_lockout = Boolean(document.getElementById('set-la-notify-lockout')?.checked);
    const recipients = String(document.getElementById('set-la-recipients')?.value || '').trim();
    const skip_usernames = String(document.getElementById('set-la-skip-usernames')?.value || '').trim();
    const cooldown_seconds = Math.max(0, Math.min(3600, Number(document.getElementById('set-la-cooldown')?.value ?? 60)));
    const notify_roles = [...document.querySelectorAll('[data-la-role]:checked')].map(el => el.dataset.laRole);
    return {
      enabled,
      notify_on_success,
      notify_on_lockout,
      recipients,
      skip_usernames,
      cooldown_seconds,
      notify_roles
    };
  }

  async function save() {
    if (!deps || !isSuperAdminRole(getState().currentUser)) return;
    const btn = document.getElementById('btn-save-login-alert-policy');
    if (btn) btn.disabled = true;
    try {
      const res = await deps.api('/api/admin/login-alerts/policy', {
        method: 'PUT',
        body: JSON.stringify({ policy: collectFormPolicy() })
      });
      lastPolicy = res?.policy || lastPolicy;
      lastProviderStatus = res?.providerStatus || lastProviderStatus;
      lastAlerts = Array.isArray(res?.recentAlerts) ? res.recentAlerts : lastAlerts;
      render();
      deps.showToast('บันทึกการตั้งค่าแจ้งเตือนการเข้าสู่ระบบทางอีเมลเรียบร้อยแล้ว', 'success');
    } catch (err) {
      deps.showToast(err.message || 'บันทึกการตั้งค่าไม่สำเร็จ', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function sendTest() {
    if (!deps || !isSuperAdminRole(getState().currentUser)) return;
    const btn = document.getElementById('btn-test-login-alert-email');
    if (btn) btn.disabled = true;
    try {
      const recipientsVal = String(document.getElementById('set-la-recipients')?.value || '').trim();
      const res = await deps.api('/api/admin/login-alerts/test', {
        method: 'POST',
        body: JSON.stringify({ recipients: recipientsVal || null })
      });
      lastAlerts = Array.isArray(res?.recentAlerts) ? res.recentAlerts : lastAlerts;
      renderLogsTable();
      deps.showToast(`ส่งอีเมลทดสอบสำเร็จผ่าน ${res.provider} ไปยัง ${(res.recipients || []).join(', ')}`, 'success');
    } catch (err) {
      deps.showToast(err.message || 'ส่งอีเมลทดสอบไม่สำเร็จ', 'error');
      await load();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function bindEvents() {
    document.getElementById('btn-save-login-alert-policy')?.addEventListener('click', save);
    document.getElementById('btn-test-login-alert-email')?.addEventListener('click', sendTest);
    document.getElementById('btn-refresh-login-alert-logs')?.addEventListener('click', load);
  }

  window.LoginAlertPolicyUiModule = { init, load, render, save, sendTest, syncCardVisibility };
})();
