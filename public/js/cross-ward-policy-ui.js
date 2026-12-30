/**
 * Cross-Ward Open Shift Policy & Per-Ward Credential Rules UI Module (Desktop #tab-attendance-master)
 * รองรับ:
 *  - เปิด/ปิดระบบขอขึ้นเวรข้ามวอร์ด
 *  - ระดับสมรรถนะ (Clinical Ladder) ที่ยกเว้น (ค่าเริ่มต้น New RN / New PN)
 *  - อนุญาตให้รับทับวัน OFF ต้นสังกัด + เกณฑ์วันหยุดคงเหลือขั้นต่ำ (ค่าเริ่มต้น 4 วัน/เดือน)
 *  - เกณฑ์เฉพาะวอร์ด (เช่น ICU / NICU กำหนดระดับขั้นต่ำ SR_RN ขึ้นไป หรือทักษะเฉพาะทาง)
 */
(function () {
  const { esc, isAdminRole, POLICY_DEFAULTS, getClinicalLadderCatalog } = window.SmartNurseUI;
  let deps = null;
  let bound = false;
  let lastPolicy = null;
  let lastUnits = [];

  function getState() {
    return deps ? deps.getState() : {};
  }

  function init(injectedDeps) {
    deps = injectedDeps;
    if (!bound) {
      bindEvents();
      bound = true;
    }
  }

  async function load() {
    if (!deps) return;
    try {
      const res = await deps.api('/api/cross-ward/policy');
      lastPolicy = res?.policy || { ...POLICY_DEFAULTS.DEFAULT_CROSS_WARD_POLICY };
      lastUnits = Array.isArray(res?.units) ? res.units : (getState().units || []);
      render();
    } catch (err) {
      deps.showToast(`โหลดกติกาขึ้นเวรข้ามวอร์ดไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  function render() {
    const state = getState();
    const pol = lastPolicy || POLICY_DEFAULTS.DEFAULT_CROSS_WARD_POLICY;
    const isAdmin = isAdminRole(state.currentUser);
    const abacScope = new Set(Array.isArray(state.currentUser?.abac_unit_scope) ? state.currentUser.abac_unit_scope : []);
    const isHeadScoped = !isAdmin && abacScope.size > 0;

    const pillEl = document.getElementById('cw-policy-status-pill');
    if (pillEl) {
      pillEl.className = `aa-status-pill ${pol.enabled ? 'is-on' : 'is-off'}`;
      pillEl.textContent = pol.enabled ? 'เปิดรับข้ามวอร์ด' : 'ปิดชั่วคราว';
    }

    const enabledEl = document.getElementById('set-cw-enabled');
    if (enabledEl) {
      enabledEl.checked = Boolean(pol.enabled);
      enabledEl.disabled = !isAdmin;
    }

    const replaceOffEl = document.getElementById('set-cw-replace-off');
    if (replaceOffEl) {
      replaceOffEl.checked = pol.allow_replace_home_off !== false;
      replaceOffEl.disabled = !isAdmin;
    }

    const minRestEl = document.getElementById('set-cw-min-rest');
    if (minRestEl) {
      minRestEl.value = String(pol.min_monthly_rest_days ?? 4);
      minRestEl.disabled = !isAdmin;
    }

    const blockedWrap = document.getElementById('cw-blocked-ladders-box');
    if (blockedWrap) {
      const blockedSet = new Set(Array.isArray(pol.blocked_ladders) ? pol.blocked_ladders : ['NEW_RN', 'NEW_PN']);
      const catalog = getClinicalLadderCatalog();
      blockedWrap.innerHTML = catalog.map(l => `
        <label class="headcount-ladder-item">
          <input type="checkbox" data-cw-blocked-ladder="${esc(l.code)}" ${blockedSet.has(l.code) ? 'checked' : ''} ${isAdmin ? '' : 'disabled'} />
          <span><strong>${esc(l.shortLabel)}</strong> — ${esc((l.label || '').split('—')[1]?.trim() || l.shortLabel)}</span>
        </label>
      `).join('');
    }

    const tbody = document.getElementById('cw-unit-rules-tbody');
    if (tbody) {
      const rules = pol.unit_rules || {};
      const visibleUnits = lastUnits.length > 0 ? lastUnits : (state.units || []);
      tbody.innerHTML = visibleUnits.map(u => {
        const unitRule = rules[u.unit_id] || {};
        const canEditRow = isAdmin || (isHeadScoped && abacScope.has(u.unit_id));
        const acceptChecked = unitRule.accept_cross_ward !== false;
        const minRn = String(unitRule.min_rn_ladder || '').toUpperCase();
        const minPn = String(unitRule.min_pn_ladder || '').toUpperCase();
        const skillsTxt = Array.isArray(unitRule.required_skills) ? unitRule.required_skills.join(', ') : '';
        const isCritical = u.unit_type === 'ICU' || u.unit_type === 'NICU';
        return `
          <tr data-cw-unit-row="${esc(u.unit_id)}">
            <td>
              <strong>${esc(u.unit_name)}</strong>
              ${isCritical ? '<div class="u-font-size-10-5px-4ade u-color-hex-b45309-6ddf u-font-weight-600-eed0">วอร์ดวิกฤต — แนะนำตั้งระดับ/ทักษะ</div>' : `<div class="u-font-size-10-5px-4ade u-color-hex-64748b-0640">${esc(u.unit_code || u.unit_id)} • ${esc(u.unit_type || 'WARD')}</div>`}
            </td>
            <td class="u-text-align-center-91a8">
              <input type="checkbox" class="cw-unit-accept" ${acceptChecked ? 'checked' : ''} ${canEditRow ? '' : 'disabled'} />
            </td>
            <td>
              <select class="cw-unit-min-rn" ${canEditRow ? '' : 'disabled'}>
                <option value=""${minRn === '' ? ' selected' : ''}>ตามกติกากลาง (RN ขึ้นไป)</option>
                <option value="RN"${minRn === 'RN' ? ' selected' : ''}>RN ขึ้นไป</option>
                <option value="SR_RN"${minRn === 'SR_RN' ? ' selected' : ''}>Senior RN ขึ้นไป</option>
                <option value="HEAD"${minRn === 'HEAD' ? ' selected' : ''}>Head Nurse เท่านั้น</option>
              </select>
            </td>
            <td>
              <select class="cw-unit-min-pn" ${canEditRow ? '' : 'disabled'}>
                <option value=""${minPn === '' ? ' selected' : ''}>ตามกติกากลาง (PN ขึ้นไป)</option>
                <option value="PN"${minPn === 'PN' ? ' selected' : ''}>PN ขึ้นไป</option>
                <option value="SR_PN"${minPn === 'SR_PN' ? ' selected' : ''}>Senior PN ขึ้นไป</option>
              </select>
            </td>
            <td>
              <input type="text" class="cw-unit-skills" value="${esc(skillsTxt)}" placeholder="เช่น ICU Critical, Ventilator" ${canEditRow ? '' : 'disabled'} />
            </td>
          </tr>
        `;
      }).join('');
    }
  }

  async function save() {
    if (!deps) return;
    const btn = document.getElementById('btn-save-cross-ward-policy-sec');
    if (btn) btn.disabled = true;
    try {
      const state = getState();
      const isAdmin = isAdminRole(state.currentUser);
      const abacScope = new Set(Array.isArray(state.currentUser?.abac_unit_scope) ? state.currentUser.abac_unit_scope : []);
      const blockedLadders = Array.from(document.querySelectorAll('#cw-blocked-ladders-box input[data-cw-blocked-ladder]:checked'))
        .map(el => String(el.getAttribute('data-cw-blocked-ladder') || '').toUpperCase())
        .filter(Boolean);

      const unitRules = {};
      document.querySelectorAll('#cw-unit-rules-tbody tr[data-cw-unit-row]').forEach(tr => {
        const uid = tr.getAttribute('data-cw-unit-row');
        if (!uid) return;
        if (!isAdmin && abacScope.size > 0 && !abacScope.has(uid)) return;
        const accept = Boolean(tr.querySelector('.cw-unit-accept')?.checked);
        const minRn = String(tr.querySelector('.cw-unit-min-rn')?.value || '').trim().toUpperCase();
        const minPn = String(tr.querySelector('.cw-unit-min-pn')?.value || '').trim().toUpperCase();
        const rawSkills = String(tr.querySelector('.cw-unit-skills')?.value || '');
        const reqSkills = rawSkills.split(',').map(s => s.trim()).filter(Boolean);
        unitRules[uid] = {
          accept_cross_ward: accept,
          min_rn_ladder: minRn,
          min_pn_ladder: minPn,
          required_skills: reqSkills
        };
      });

      const payload = isAdmin
        ? {
            enabled: Boolean(document.getElementById('set-cw-enabled')?.checked),
            blocked_ladders: blockedLadders,
            allow_replace_home_off: Boolean(document.getElementById('set-cw-replace-off')?.checked),
            min_monthly_rest_days: Number(document.getElementById('set-cw-min-rest')?.value ?? 4),
            unit_rules: unitRules
          }
        : { unit_rules: unitRules };

      const res = await deps.api('/api/cross-ward/policy', {
        method: 'PUT',
        body: JSON.stringify({ policy: payload })
      });
      lastPolicy = res?.policy || lastPolicy;
      render();
      deps.showToast('บันทึกกติกาการขอขึ้นเวรข้ามวอร์ดเรียบร้อยแล้ว', 'success');
    } catch (err) {
      deps.showToast(`บันทึกไม่สำเร็จ: ${err.message}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function bindEvents() {
    document.getElementById('btn-save-cross-ward-policy-sec')?.addEventListener('click', save);
  }

  window.CrossWardPolicyUiModule = { init, load, render, save };
})();

