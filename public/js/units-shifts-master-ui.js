/**
 * Units / Wards Master & Shift / Leave Codes Master UI Module (SSOT)
 * แยกออกมาจาก app.js ตามรูปแบบ Modular Strangler Refactor (100% Zero Regression)
 */
(function () {
  const { esc } = window.SmartNurseUI;

  let deps = null;
  let eventsBound = false;

  function getState() {
    return deps ? deps.getState() : {};
  }

  function init(injectedDeps) {
    deps = injectedDeps;
  }

  // ==================== SHIFT & LEAVE MASTER (SSOT) ====================
  function syncShiftMasterState(activeShifts, allShifts) {
    if (!deps) return;
    const state = getState();
    const activeList = Array.isArray(activeShifts) ? activeShifts : [];
    const allList = Array.isArray(allShifts) && allShifts.length > 0 ? allShifts : activeList;
    state.shifts = activeList;
    state.allShifts = allList;
    const map = {};
    for (const shiftItem of allList) {
      if (!shiftItem || !shiftItem.shift_code) continue;
      map[shiftItem.shift_code] = shiftItem;
      if (deps.brushDisplayLabels) {
        deps.brushDisplayLabels[shiftItem.shift_code] = shiftItem.short_label || shiftItem.shift_code;
      }
    }
    state.shiftMap = map;
    renderDynamicShiftUi();
  }

  function renderDynamicShiftUi() {
    const state = getState();
    const activeList = state.shifts || [];

    const swapLeaveSel = document.getElementById('swap-leave-code');
    if (swapLeaveSel && activeList.length > 0) {
      const leaveList = activeList.filter(s => s.shift_category === 'OFF' || s.shift_category === 'LEAVE');
      if (leaveList.length > 0) {
        const prevVal = swapLeaveSel.value;
        swapLeaveSel.innerHTML = leaveList.map(s =>
          `<option value="${esc(s.shift_code)}">${esc(s.shift_code)} — ${esc(s.shift_name_th || s.sub_label || s.shift_code)}</option>`
        ).join('');
        if (prevVal && leaveList.some(s => s.shift_code === prevVal)) {
          swapLeaveSel.value = prevVal;
        }
      }
    }

    renderShiftMasterTable();
  }

  function renderShiftMasterTable() {
    const state = getState();
    const tbody = document.getElementById('shift-master-tbody');
    if (!tbody) return;
    const list = state.allShifts || state.shifts || [];
    const canAdmin = Boolean(window.SmartNurseUI?.isAdminRole?.(state.currentUser));
    const addBtn = document.getElementById('btn-open-add-shift-master');
    if (addBtn) addBtn.style.display = canAdmin ? '' : 'none';

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center" style="padding:18px; color:#94a3b8;">ยังไม่มีข้อมูลรหัสเวร/การลาใน Master</td></tr>`;
      return;
    }

    const catLabels = {
      WORK: { text: 'เวรปฏิบัติงาน (WORK)', cls: 'cat-work' },
      OFF: { text: 'วันหยุด (OFF)', cls: 'cat-off' },
      LEAVE: { text: 'วันลา (LEAVE)', cls: 'cat-leave' }
    };

    tbody.innerHTML = list.map(shiftItem => {
      const cat = catLabels[shiftItem.shift_category] || { text: shiftItem.shift_category, cls: 'cat-off' };
      const isLocked = Boolean(shiftItem.is_system_locked);
      const isActive = shiftItem.is_active !== false;
      const timeStr = (shiftItem.shift_category === 'WORK' && shiftItem.start_time && shiftItem.end_time)
        ? `${shiftItem.start_time}–${shiftItem.end_time} (${Number(shiftItem.hours_count || 12)} ชม.)`
        : '-';
      const subPreview = shiftItem.sub_label ? ` <small style="color:#64748b;">(${esc(shiftItem.sub_label)})</small>` : '';
      const statusHtml = canAdmin
        ? `<button type="button" class="user-status-toggle ${isActive ? 'is-active' : 'is-inactive'}" ${isLocked ? 'disabled title="รหัสแกนหลักของระบบ (D, N, OFF) ถูกล็อกให้เปิดใช้งานเสมอ"' : `onclick="window.toggleShiftMasterStatus('${esc(shiftItem.shift_code)}', ${isActive ? 'false' : 'true'})" title="${isActive ? 'คลิกเพื่อปิดใช้งาน (Inactive)' : 'คลิกเพื่อเปิดใช้งาน (Active)'}"`}><span class="status-dot"></span>${isActive ? 'Active' : 'Inactive'}</button>`
        : `<span class="user-status-toggle ${isActive ? 'is-active' : 'is-inactive'}" style="cursor:default;"><span class="status-dot"></span>${isActive ? 'Active' : 'Inactive'}</span>`;

      const actionsHtml = canAdmin
        ? `<div style="display:inline-flex; gap:6px; align-items:center; justify-content:center;">
            <button type="button" class="btn btn-xs btn-float-blue" onclick="window.openEditShiftMaster('${esc(shiftItem.shift_code)}')">แก้ไข</button>
            ${!isLocked ? `<button type="button" class="btn btn-xs q-step-minus" onclick="window.deleteShiftMaster('${esc(shiftItem.shift_code)}')">ลบ</button>` : ''}
          </div>`
        : '<span style="color:#94a3b8; font-size:11.5px;">อ่านอย่างเดียว</span>';

      return `
        <tr style="${!isActive ? 'opacity:0.65; background:#f8fafc;' : ''}">
          <td class="text-center" style="font-weight:700; color:#475569;">${esc(shiftItem.sort_order ?? 10)}</td>
          <td>
            <span class="shift-master-code-pill" style="background:${esc(shiftItem.badge_color || '#0d9488')};">${esc(shiftItem.shift_code)}</span>
            ${isLocked ? '<span class="shift-lock-tag" title="รหัสแกนหลักที่ผูกกับกฎความปลอดภัย NXD">ล็อกระบบ</span>' : ''}
          </td>
          <td><strong>${esc(shiftItem.shift_name_th || shiftItem.shift_code)}</strong></td>
          <td>${esc(shiftItem.short_label || shiftItem.shift_code)}${subPreview}</td>
          <td><span class="shift-cat-badge ${cat.cls}">${esc(cat.text)}</span></td>
          <td class="text-center" style="font-size:12px; color:#334155;">${esc(timeStr)}</td>
          <td class="text-center">${statusHtml}</td>
          <td class="text-center">${actionsHtml}</td>
        </tr>
      `;
    }).join('');
  }

  function setShiftMasterStatusToggle(isActive, { disabled = false, title = '' } = {}) {
    const hiddenEl = document.getElementById('sm-is-active');
    const btnEl = document.getElementById('btn-sm-status-toggle');
    const activeBool = Boolean(isActive);
    if (hiddenEl) hiddenEl.value = activeBool ? 'true' : 'false';
    if (btnEl) {
      btnEl.classList.toggle('is-active', activeBool);
      btnEl.classList.toggle('is-inactive', !activeBool);
      btnEl.disabled = Boolean(disabled);
      btnEl.setAttribute('aria-pressed', activeBool ? 'true' : 'false');
      btnEl.innerHTML = `<span class="status-dot"></span>${activeBool ? 'Active' : 'Inactive'}`;
      btnEl.title = title || (activeBool
        ? 'สถานะ Active (คลิกเพื่อเปลี่ยนเป็น Inactive)'
        : 'สถานะ Inactive (คลิกเพื่อเปิดใช้งาน Active)');
    }
  }

  function syncShiftMasterCategoryFields() {
    const catEl = document.getElementById('sm-category');
    const workWrap = document.getElementById('sm-work-fields');
    if (!catEl || !workWrap) return;
    const isWork = catEl.value === 'WORK';
    workWrap.style.display = isWork ? '' : 'none';
    ['sm-start-time', 'sm-end-time', 'sm-hours', 'sm-overnight'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.disabled = !isWork;
    });
  }

  function openShiftMasterModal(shiftObj = null) {
    const state = getState();
    const isEdit = Boolean(shiftObj);
    const isLocked = Boolean(shiftObj?.is_system_locked);
    const titleEl = document.getElementById('modal-shift-master-title');
    const submitBtn = document.getElementById('btn-sm-submit');
    if (titleEl) {
      titleEl.textContent = isEdit
        ? `แก้ไขรหัส Master: ${shiftObj.shift_code}`
        : 'เพิ่มรหัสเวร / ประเภทการลาใหม่ (Master)';
    }
    if (submitBtn) {
      submitBtn.textContent = isEdit ? 'อัปเดตข้อมูล Master' : 'บันทึกข้อมูล Master';
    }

    document.getElementById('sm-orig-code').value = shiftObj?.shift_code || '';
    const codeEl = document.getElementById('sm-code');
    codeEl.value = shiftObj?.shift_code || '';
    codeEl.disabled = isEdit;

    const catEl = document.getElementById('sm-category');
    catEl.value = shiftObj?.shift_category || 'LEAVE';
    catEl.disabled = isLocked;

    document.getElementById('sm-name').value = shiftObj?.shift_name_th || '';
    document.getElementById('sm-short-label').value = shiftObj?.short_label || '';
    document.getElementById('sm-sub-label').value = shiftObj?.sub_label || '';

    const colorVal = shiftObj?.badge_color || '#0d9488';
    document.getElementById('sm-color').value = /^#[0-9a-fA-F]{6}$/.test(colorVal) ? colorVal : '#0d9488';
    const hexLbl = document.getElementById('sm-color-hex');
    if (hexLbl) hexLbl.textContent = document.getElementById('sm-color').value;

    const nextSort = isEdit
      ? Number(shiftObj.sort_order ?? 10)
      : (Math.max(0, ...(state.allShifts || []).map(x => Number(x.sort_order || 0))) + 1);
    document.getElementById('sm-sort-order').value = nextSort;

    document.getElementById('sm-start-time').value = shiftObj?.start_time || '07:00';
    document.getElementById('sm-end-time').value = shiftObj?.end_time || '19:00';
    document.getElementById('sm-hours').value = Number(shiftObj?.hours_count) > 0 ? Number(shiftObj.hours_count) : 12;
    document.getElementById('sm-overnight').checked = Boolean(shiftObj?.is_overnight);

    setShiftMasterStatusToggle(shiftObj ? shiftObj.is_active !== false : true, {
      disabled: isLocked,
      title: isLocked ? 'รหัสแกนหลักของระบบ (D, N, OFF) ถูกล็อกให้เปิดใช้งานเสมอ' : ''
    });
    syncShiftMasterCategoryFields();

    document.getElementById('modal-shift-master').style.display = 'flex';
  }

  function openEditShiftMaster(shiftCode) {
    const state = getState();
    const item = (state.allShifts || state.shifts || []).find(s => s.shift_code === shiftCode);
    if (!item) return;
    openShiftMasterModal(item);
  }

  async function toggleShiftMasterStatus(shiftCode, nextActive) {
    if (!deps) return;
    const state = getState();
    try {
      const res = await deps.api(`/api/shifts/${encodeURIComponent(shiftCode)}/status`, {
        method: 'POST',
        body: JSON.stringify({ is_active: Boolean(nextActive) })
      });
      syncShiftMasterState(res.shifts || state.shifts, res.allShifts || state.allShifts);
      deps.showToast(`เปลี่ยนสถานะรหัส ${shiftCode} เป็น ${nextActive ? 'Active' : 'Inactive'} เรียบร้อยแล้ว`, 'success');
      if (state.currentUnitId) await deps.refreshAllCurrentUnitViews?.();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  async function deleteShiftMaster(shiftCode) {
    if (!deps) return;
    if (!confirm(`ต้องการลบรหัส "${shiftCode}" ออกจากฐานข้อมูล Master ใช่หรือไม่?\n(หากรหัสนี้เคยถูกใช้ในตารางเวรแล้ว ระบบจะป้องกันไม่ให้ลบ และแนะนำให้เปลี่ยนเป็น Inactive แทน)`)) return;
    const state = getState();
    try {
      const res = await deps.api(`/api/shifts/${encodeURIComponent(shiftCode)}`, { method: 'DELETE' });
      syncShiftMasterState(res.shifts || state.shifts, res.allShifts || state.allShifts);
      deps.showToast(`ลบรหัส ${shiftCode} ออกจาก Master เรียบร้อยแล้ว`, 'warning');
      if (state.currentUnitId) await deps.refreshAllCurrentUnitViews?.();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  // ==================== UNIT / WARD MASTER (SSOT) ====================
  function syncUnitsMasterState(activeUnits, allUnits) {
    if (!deps) return;
    const state = getState();
    const uScope = state.currentUser?.rbac_role === 'HEAD_NURSE' ? (state.currentUser?.abac_unit_scope || []) : [];
    if (Array.isArray(activeUnits)) {
      state.units = uScope.length > 0 ? activeUnits.filter(u => uScope.includes(u.unit_id)) : activeUnits;
    }
    if (Array.isArray(allUnits)) {
      state.allUnits = uScope.length > 0 ? allUnits.filter(u => uScope.includes(u.unit_id)) : allUnits;
    } else if (Array.isArray(activeUnits)) {
      state.allUnits = [...state.units];
    }
    if (!state.units.some(u => u.unit_id === state.currentUnitId)) {
      state.currentUnitId = state.units[0]?.unit_id || '';
    }
    deps.renderUnitSelectors?.();
    renderUnitMasterTable();
  }

  function renderUnitMasterTable() {
    if (!deps) return;
    const state = getState();
    const tbody = document.getElementById('unit-master-tbody');
    if (!tbody) return;
    const rawList = (state.allUnits && state.allUnits.length > 0) ? state.allUnits : (state.units || []);
    const list = [...rawList].sort((a, b) => {
      const nameDiff = String(a.unit_name || '').localeCompare(String(b.unit_name || ''), 'th', { numeric: true, sensitivity: 'base' });
      if (nameDiff !== 0) return nameDiff;
      const codeDiff = String(a.unit_code || '').localeCompare(String(b.unit_code || ''), 'en', { numeric: true, sensitivity: 'base' });
      if (codeDiff !== 0) return codeDiff;
      return String(a.unit_id || '').localeCompare(String(b.unit_id || ''), 'en', { numeric: true });
    });

    const canAdmin = Boolean(window.SmartNurseUI?.isAdminRole?.(state.currentUser));
    const addBtn = document.getElementById('btn-open-add-unit-master');
    if (addBtn) addBtn.style.display = canAdmin ? '' : 'none';

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center" style="padding:18px; color:#94a3b8;">ยังไม่มีข้อมูลหอผู้ป่วย / แผนกใน Master — กด "+ เพิ่มหอผู้ป่วย / แผนก" เพื่อเริ่มต้น</td></tr>`;
      return;
    }

    const typeMeta = {
      WARD: { label: 'IPD Ward', cls: 'type-ward' },
      ICU: { label: 'ICU', cls: 'type-icu' },
      ER: { label: 'ER', cls: 'type-er' },
      OPD: { label: 'OPD', cls: 'type-opd' }
    };

    tbody.innerHTML = list.map(unitItem => {
      const typeInfo = typeMeta[String(unitItem.unit_type || 'WARD').toUpperCase()] || { label: unitItem.unit_type || 'WARD', cls: 'type-ward' };
      const { pastelClass } = deps.getUnitVisualMeta(unitItem);
      const dotClass = pastelClass.replace('pastel-', 'dot-');
      const isActive = unitItem.is_active !== false;
      const staffCount = state.unitStaffCounts?.[unitItem.unit_id] ?? 0;
      const zonesTxt = Array.isArray(unitItem.zones_list) && unitItem.zones_list.length > 0
        ? unitItem.zones_list.join(' • ')
        : '';
      const rnD = deps.fmtRange(unitItem.min_rn_day, unitItem.max_rn_day);
      const pnD = deps.fmtRange(unitItem.min_pn_day, unitItem.max_pn_day);
      const rnN = deps.fmtRange(unitItem.min_rn_night, unitItem.max_rn_night);
      const pnN = deps.fmtRange(unitItem.min_pn_night, unitItem.max_pn_night);

      const statusHtml = canAdmin
        ? `<button type="button" class="user-status-toggle ${isActive ? 'is-active' : 'is-inactive'}" onclick="window.toggleUnitMasterStatus('${esc(unitItem.unit_id)}', ${isActive ? 'false' : 'true'})" title="${isActive ? 'คลิกเพื่อปิดใช้งาน (Inactive)' : 'คลิกเพื่อเปิดใช้งาน (Active)'}"><span class="status-dot"></span>${isActive ? 'Active' : 'Inactive'}</button>`
        : `<span class="user-status-toggle ${isActive ? 'is-active' : 'is-inactive'}" style="cursor:default;"><span class="status-dot"></span>${isActive ? 'Active' : 'Inactive'}</span>`;

      const actionsHtml = canAdmin
        ? `<div style="display:inline-flex; gap:6px; align-items:center; justify-content:center;">
            <button type="button" class="btn btn-xs btn-float-blue" onclick="window.openEditUnitMaster('${esc(unitItem.unit_id)}')">แก้ไข</button>
            <button type="button" class="btn btn-xs q-step-minus" onclick="window.deleteUnitMaster('${esc(unitItem.unit_id)}')">ลบ</button>
          </div>`
        : '<span style="color:#94a3b8; font-size:11.5px;">อ่านอย่างเดียว</span>';

      return `
        <tr style="${!isActive ? 'opacity:0.65; background:#f8fafc;' : ''}">
          <td>
            <span style="display:inline-flex; align-items:center; gap:7px; font-weight:700; color:#0f172a;">
              <span class="unit-color-dot ${dotClass}" aria-hidden="true"></span>
              ${esc(unitItem.unit_code || unitItem.unit_id)}
            </span>
          </td>
          <td>
            <strong>${esc(unitItem.unit_name)}</strong>
            ${zonesTxt ? `<div class="unit-zones-sub">โซน: ${esc(zonesTxt)}</div>` : ''}
          </td>
          <td class="text-center"><span class="unit-type-badge ${typeInfo.cls}">${esc(typeInfo.label)}</span></td>
          <td class="text-center" style="font-weight:600; color:#334155;">${esc(unitItem.bed_or_room_count ?? 0)}</td>
          <td class="text-center" style="font-weight:700; color:#0369a1;">${esc(staffCount)} คน</td>
          <td style="font-size:12px; color:#334155;">
            <div>D: <strong style="color:#3730a3;">RN ${esc(rnD)}</strong> • <strong style="color:#047857;">PN ${esc(pnD)}</strong></div>
            <div>N: <strong style="color:#3730a3;">RN ${esc(rnN)}</strong> • <strong style="color:#047857;">PN ${esc(pnN)}</strong></div>
          </td>
          <td class="text-center">${statusHtml}</td>
          <td class="text-center">${actionsHtml}</td>
        </tr>
      `;
    }).join('');
  }

  function setUnitModalStatusToggle(isActive) {
    const hiddenEl = document.getElementById('unit-is-active');
    const btnEl = document.getElementById('btn-unit-status-toggle');
    const activeBool = Boolean(isActive);
    if (hiddenEl) hiddenEl.value = activeBool ? 'true' : 'false';
    if (btnEl) {
      btnEl.classList.toggle('is-active', activeBool);
      btnEl.classList.toggle('is-inactive', !activeBool);
      btnEl.setAttribute('aria-pressed', activeBool ? 'true' : 'false');
      btnEl.innerHTML = `<span class="status-dot"></span>${activeBool ? 'Active' : 'Inactive'}`;
      btnEl.title = activeBool
        ? 'สถานะ Active (คลิกเพื่อเปลี่ยนเป็น Inactive)'
        : 'สถานะ Inactive (คลิกเพื่อเปิดใช้งาน Active)';
    }
  }

  function openUnitMasterModal(unitObj = null) {
    const isEdit = Boolean(unitObj);
    const titleEl = document.getElementById('modal-unit-title');
    const submitBtn = document.getElementById('btn-unit-modal-submit');
    if (titleEl) {
      titleEl.textContent = isEdit
        ? `แก้ไขหอผู้ป่วย / แผนก (${unitObj.unit_code || unitObj.unit_id})`
        : 'เพิ่มหอผู้ป่วย / แผนกใหม่';
    }
    if (submitBtn) {
      submitBtn.textContent = isEdit ? 'อัปเดตข้อมูลแผนก' : 'สร้างแผนก';
    }

    document.getElementById('unit-orig-id').value = unitObj?.unit_id || '';
    const codeEl = document.getElementById('new-unit-code');
    codeEl.value = unitObj?.unit_code || unitObj?.unit_id || '';
    codeEl.disabled = false;

    document.getElementById('new-unit-type').value = unitObj?.unit_type || 'WARD';
    document.getElementById('new-unit-name').value = unitObj?.unit_name || '';
    document.getElementById('new-unit-beds').value = Number(unitObj?.bed_or_room_count ?? 20);
    document.getElementById('new-unit-default-off').value = Number(unitObj?.default_off_quota ?? 15);
    document.getElementById('new-unit-zones').value = Array.isArray(unitObj?.zones_list) ? unitObj.zones_list.join(', ') : '';

    document.getElementById('new-min-rn-d').value = Number(unitObj?.min_rn_day ?? 7);
    document.getElementById('new-max-rn-d').value = Number(unitObj?.max_rn_day ?? unitObj?.min_rn_day ?? 8);
    document.getElementById('new-min-pn-d').value = Number(unitObj?.min_pn_day ?? 4);
    const maxPnDEl = document.getElementById('new-max-pn-d');
    if (maxPnDEl) maxPnDEl.value = Number(unitObj?.max_pn_day ?? unitObj?.min_pn_day ?? 4);
    document.getElementById('new-min-rn-n').value = Number(unitObj?.min_rn_night ?? 6);
    const maxRnNEl = document.getElementById('new-max-rn-n');
    if (maxRnNEl) maxRnNEl.value = Number(unitObj?.max_rn_night ?? unitObj?.min_rn_night ?? 6);
    document.getElementById('new-min-pn-n').value = Number(unitObj?.min_pn_night ?? 4);
    const maxPnNEl = document.getElementById('new-max-pn-n');
    if (maxPnNEl) maxPnNEl.value = Number(unitObj?.max_pn_night ?? unitObj?.min_pn_night ?? 4);
    const maxConsecEl = document.getElementById('new-unit-max-consecutive');
    if (maxConsecEl) maxConsecEl.value = Number(unitObj?.max_consecutive_shifts ?? 4);
    const maxConsecOffEl = document.getElementById('new-unit-max-consecutive-off');
    if (maxConsecOffEl) maxConsecOffEl.value = Number(unitObj?.max_consecutive_off_days ?? 9);

    setUnitModalStatusToggle(unitObj ? unitObj.is_active !== false : true);
    document.getElementById('modal-unit').style.display = 'flex';
  }

  function openEditUnitMaster(unitId) {
    const state = getState();
    const target = (state.allUnits || state.units || []).find(u => u.unit_id === unitId);
    if (!target) return;
    openUnitMasterModal(target);
  }

  async function toggleUnitMasterStatus(unitId, nextActive) {
    if (!deps) return;
    const state = getState();
    try {
      const res = await deps.api(`/api/units/${encodeURIComponent(unitId)}/status`, {
        method: 'POST',
        body: JSON.stringify({ is_active: Boolean(nextActive) })
      });
      syncUnitsMasterState(res.units, res.allUnits);
      deps.showToast(`เปลี่ยนสถานะแผนก ${res.data?.unit_name || unitId} เป็น ${nextActive ? 'Active' : 'Inactive'} เรียบร้อยแล้ว`, 'success');
      if (state.currentUnitId) await deps.refreshAllCurrentUnitViews?.();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  async function deleteUnitMaster(unitId) {
    if (!deps) return;
    const state = getState();
    const target = (state.allUnits || state.units || []).find(u => u.unit_id === unitId);
    if (!confirm(`ต้องการลบหอผู้ป่วย/แผนก "${target?.unit_name || unitId}" ออกจาก Master ใช่หรือไม่?\n(หากแผนกมีบุคลากรสังกัด ตารางเวร หรือประวัติคำขออยู่ ระบบจะป้องกันไม่ให้ลบ และแนะนำให้เปลี่ยนเป็น Inactive แทน)`)) return;
    try {
      const res = await deps.api(`/api/units/${encodeURIComponent(unitId)}`, { method: 'DELETE' });
      syncUnitsMasterState(res.units, res.allUnits);
      deps.showToast(`ลบแผนก ${target?.unit_name || unitId} ออกจาก Master เรียบร้อยแล้ว`, 'warning');
      if (state.currentUnitId) await deps.refreshAllCurrentUnitViews?.();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    document.getElementById('btn-open-add-unit-master')?.addEventListener('click', () => {
      openUnitMasterModal(null);
    });
    document.getElementById('btn-unit-status-toggle')?.addEventListener('click', () => {
      const curVal = document.getElementById('unit-is-active')?.value === 'true';
      setUnitModalStatusToggle(!curVal);
    });
    document.getElementById('form-unit-modal')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!deps) return;
      const state = getState();
      const origId = document.getElementById('unit-orig-id')?.value.trim() || '';
      const unitCodeVal = document.getElementById('new-unit-code').value.trim().toUpperCase();
      const unitIdVal = origId || unitCodeVal;
      const minRnD = Number(document.getElementById('new-min-rn-d').value);
      const maxRnDEl = document.getElementById('new-max-rn-d');
      const maxRnD = maxRnDEl ? Math.max(minRnD, Number(maxRnDEl.value)) : minRnD;
      const minPnD = Number(document.getElementById('new-min-pn-d').value);
      const maxPnDEl = document.getElementById('new-max-pn-d');
      const maxPnD = maxPnDEl ? Math.max(minPnD, Number(maxPnDEl.value)) : minPnD;
      const minRnN = Number(document.getElementById('new-min-rn-n').value);
      const maxRnNEl = document.getElementById('new-max-rn-n');
      const maxRnN = maxRnNEl ? Math.max(minRnN, Number(maxRnNEl.value)) : minRnN;
      const minPnN = Number(document.getElementById('new-min-pn-n').value);
      const maxPnNEl = document.getElementById('new-max-pn-n');
      const maxPnN = maxPnNEl ? Math.max(minPnN, Number(maxPnNEl.value)) : minPnN;
      const maxConsecVal = Number(document.getElementById('new-unit-max-consecutive')?.value ?? 4);
      const maxConsecOffVal = Math.min(9, Math.max(1, Number(document.getElementById('new-unit-max-consecutive-off')?.value ?? 9)));
      const zonesRaw = String(document.getElementById('new-unit-zones')?.value || '');
      const zonesList = zonesRaw.split(',').map(z => z.trim()).filter(Boolean);
      const isActiveVal = document.getElementById('unit-is-active')?.value !== 'false';
      const payload = {
        unit_id: unitIdVal,
        unit_code: unitCodeVal,
        unit_type: document.getElementById('new-unit-type').value,
        unit_name: document.getElementById('new-unit-name').value.trim(),
        bed_or_room_count: Number(document.getElementById('new-unit-beds')?.value ?? 20),
        default_off_quota: Number(document.getElementById('new-unit-default-off')?.value ?? 15),
        zones_list: zonesList,
        min_rn_day: minRnD,
        max_rn_day: maxRnD,
        min_pn_day: minPnD,
        max_pn_day: maxPnD,
        min_rn_night: minRnN,
        max_rn_night: maxRnN,
        min_pn_night: minPnN,
        max_pn_night: maxPnN,
        quota_total_day: maxRnD + maxPnD,
        quota_total_night: maxRnN + maxPnN,
        max_consecutive_shifts: maxConsecVal,
        max_consecutive_off_days: maxConsecOffVal,
        apply_default_off_quota_month: origId ? state.currentMonth : undefined,
        apply_default_off_quota_all_staff: origId ? true : undefined,
        is_active: isActiveVal
      };
      try {
        const url = origId ? `/api/units/${encodeURIComponent(origId)}` : '/api/units';
        const method = origId ? 'PUT' : 'POST';
        const res = await deps.api(url, { method, body: JSON.stringify(payload) });
        syncUnitsMasterState(res.units || (origId ? state.units : [...state.units, res.data]), res.allUnits);
        if (!origId && isActiveVal && res.data?.unit_id) {
          state.currentUnitId = res.data.unit_id;
          deps.renderUnitSelectors?.();
        }
        document.getElementById('modal-unit').style.display = 'none';
        deps.showToast(origId ? `อัปเดตแผนก ${res.data.unit_name} เรียบร้อยแล้ว` : `สร้างแผนก ${res.data.unit_name} เรียบร้อยแล้ว`, 'success');
        if (state.currentUnitId) await deps.refreshAllCurrentUnitViews?.();
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });

    document.getElementById('btn-open-add-shift-master')?.addEventListener('click', () => {
      openShiftMasterModal(null);
    });
    document.getElementById('btn-sm-status-toggle')?.addEventListener('click', () => {
      const btnEl = document.getElementById('btn-sm-status-toggle');
      if (btnEl?.disabled) return;
      const curVal = document.getElementById('sm-is-active')?.value === 'true';
      setShiftMasterStatusToggle(!curVal);
    });
    document.getElementById('sm-category')?.addEventListener('change', syncShiftMasterCategoryFields);
    document.getElementById('sm-color')?.addEventListener('input', (e) => {
      const hexLbl = document.getElementById('sm-color-hex');
      if (hexLbl) hexLbl.textContent = e.target.value;
    });
    document.getElementById('form-shift-master')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!deps) return;
      const state = getState();
      const origCode = document.getElementById('sm-orig-code').value.trim().toUpperCase();
      const code = (origCode || document.getElementById('sm-code').value).trim().toUpperCase();
      const category = document.getElementById('sm-category').value;
      const isWork = category === 'WORK';
      const payload = {
        shift_code: code,
        shift_name_th: document.getElementById('sm-name').value.trim(),
        short_label: document.getElementById('sm-short-label').value.trim() || code,
        sub_label: document.getElementById('sm-sub-label').value.trim(),
        shift_category: category,
        badge_color: document.getElementById('sm-color').value || '#0d9488',
        sort_order: Number(document.getElementById('sm-sort-order').value || 10),
        is_active: document.getElementById('sm-is-active').value === 'true',
        start_time: isWork ? (document.getElementById('sm-start-time').value || '07:00') : null,
        end_time: isWork ? (document.getElementById('sm-end-time').value || '19:00') : null,
        hours_count: isWork ? Number(document.getElementById('sm-hours').value || 12) : 0,
        is_overnight: isWork ? document.getElementById('sm-overnight').checked : false
      };
      try {
        const url = origCode ? `/api/shifts/${encodeURIComponent(origCode)}` : '/api/shifts';
        const method = origCode ? 'PUT' : 'POST';
        const res = await deps.api(url, { method, body: JSON.stringify(payload) });
        document.getElementById('modal-shift-master').style.display = 'none';
        syncShiftMasterState(res.shifts || state.shifts, res.allShifts || state.allShifts);
        deps.showToast(`บันทึกรหัส Master [${code}] ${payload.shift_name_th} เรียบร้อยแล้ว`, 'success');
        if (state.currentUnitId) await deps.refreshAllCurrentUnitViews?.();
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });
  }

  window.openEditShiftMaster = openEditShiftMaster;
  window.toggleShiftMasterStatus = toggleShiftMasterStatus;
  window.deleteShiftMaster = deleteShiftMaster;
  window.openUnitMasterModal = openUnitMasterModal;
  window.openEditUnitMaster = openEditUnitMaster;
  window.toggleUnitMasterStatus = toggleUnitMasterStatus;
  window.deleteUnitMaster = deleteUnitMaster;

  window.UnitsShiftsMasterUiModule = {
    init,
    bindEvents,
    syncShiftMasterState,
    renderDynamicShiftUi,
    renderShiftMasterTable,
    openShiftMasterModal,
    syncUnitsMasterState,
    renderUnitMasterTable,
    openUnitMasterModal
  };
})();
