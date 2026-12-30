/**
 * Tab 4: Staff Directory, Payroll Summary, Skills Multi-Select, Unified RBAC/ABAC Account Modal,
 * Assign Pool Staff Modal, Admin Accounts Modal & Horizon Master Policy UI Module
 * แยกออกมาจาก app.js ตามรูปแบบ Modular Strangler Refactor (100% Zero Regression)
 */
(function () {
  const {
    POLICY_DEFAULTS,
    syncRuntimePolicy,
    esc,
    formatDMY,
    formatDateTimeDMY
  } = window.SmartNurseUI;

  let deps = null;
  let eventsBound = false;
  let authEventsBound = false;
  let staffImportState = {
    filename: '',
    fileBase64: '',
    lastPreview: null
  };

  const STANDARD_SKILLS_BY_TYPE = {
    RN: [
      'In-Charge',
      'ACLS',
      'ATLS/ACLS',
      'High-Alert Med',
      'e-MAR',
      'IV/Blood Check',
      'SBAR Trainer',
      'Bedside RN',
      'Wound Care',
      'Telemetry',
      'ICU Critical',
      'Ventilator',
      'CRRT',
      'Inotropes/HAM',
      'A-Line Care',
      'ESI Triage',
      'Resuscitation',
      'Fast-Track Stroke/STEMI',
      'Sepsis Fast-Track',
      'Trauma Care',
      'Observe Care',
      'OPD Triage',
      'OPD Screening',
      'OPD Assessment',
      'Specialty Clinic',
      'Treatment Room',
      'Injection/Dressing',
      'Vaccination'
    ],
    PN: [
      'Vital Signs',
      'ADL Care',
      'Bedside Support',
      'Patient Transfer',
      'Wheelchair Support',
      'I&O Chart',
      'I&O Precision',
      'Positioning',
      'ECG',
      'ECG Prep',
      'Specimen Transport',
      'Equipment Sterile Prep',
      'Wound Prep',
      'CPR/Stretcher',
      'Splint Assist',
      'ICU Bedside Support',
      'Exam Room Assist',
      'Triage Assist',
      'Triage Queue Assist',
      'Queue Coordinator'
    ]
  };

  function getState() {
    return deps ? deps.getState() : {};
  }

  function init(injectedDeps) {
    deps = injectedDeps;
  }

  // ==================== TAB 4: STAFF DIRECTORY & PAYROLL SUMMARY ====================
  function populateStaffAndRuleForms() {
    if (!deps) return;
    const state = getState();
    const rosterData = state.rosterData;
    const chosenRuleUnitId = state.ruleSelectedUnitId || state.currentUnitId;
    const activeUnit = (state.units || []).find(x => x.unit_id === chosenRuleUnitId) || rosterData?.unit;
    if (activeUnit) {
      state.ruleSelectedUnitId = activeUnit.unit_id;
      const ruleNameEl = document.getElementById('rule-unit-name');
      if (ruleNameEl) ruleNameEl.textContent = activeUnit.unit_name;
    }

    const shiftD = (state.shifts || []).find(s => s.shift_code === 'D');
    const shiftN = (state.shifts || []).find(s => s.shift_code === 'N');
    if (shiftD) {
      document.getElementById('rate-d-rn').value = shiftD.rn_allowance_rate;
      document.getElementById('rate-d-pn').value = shiftD.pn_allowance_rate;
      document.getElementById('rate-d-rn-ot').value = shiftD.rn_ot_rate;
      document.getElementById('rate-d-pn-ot').value = shiftD.pn_ot_rate;
    }
    if (shiftN) {
      document.getElementById('rate-n-rn').value = shiftN.rn_allowance_rate;
      document.getElementById('rate-n-pn').value = shiftN.pn_allowance_rate;
      document.getElementById('rate-n-rn-ot').value = shiftN.rn_ot_rate;
      document.getElementById('rate-n-pn-ot').value = shiftN.pn_ot_rate;
    }
    const defComp = POLICY_DEFAULTS.DEFAULT_COMPENSATION_POLICY;
    const cp = state.compensationPolicy || {};
    const rnIcEl = document.getElementById('comp-rn-incharge');
    const pnIcEl = document.getElementById('comp-pn-incharge');
    const stdHrsEl = document.getElementById('comp-std-hours');
    const otStackEl = document.getElementById('comp-ot-stack-mode');
    const holModeEl = document.getElementById('comp-holiday-pay-mode');
    const otCalcModeEl = document.getElementById('comp-ot-calc-mode');
    if (rnIcEl) rnIcEl.value = Number(cp.rn_in_charge_rate ?? defComp.rn_in_charge_rate);
    if (pnIcEl) pnIcEl.value = Number(cp.pn_in_charge_rate ?? defComp.pn_in_charge_rate);
    if (stdHrsEl) stdHrsEl.value = Number(cp.std_hours_per_day ?? defComp.std_hours_per_day);
    if (otStackEl) otStackEl.value = (cp.ot_stack_shift_allowance ?? defComp.ot_stack_shift_allowance) ? '1' : '0';
    if (holModeEl) holModeEl.value = (cp.holiday_pay_mode || defComp.holiday_pay_mode) === 'EXPLICIT_OT_ONLY' ? 'EXPLICIT_OT_ONLY' : 'AUTO_HOLIDAY_OT';
    if (otCalcModeEl) otCalcModeEl.value = (cp.ot_calc_mode || defComp.ot_calc_mode) === 'HOURLY_NET_EXCESS' ? 'HOURLY_NET_EXCESS' : 'SHIFT_FLAG';

    deps.renderExtraWorkShiftRateInputs?.();
    deps.renderCompensationFormulaGuides?.(false);
    deps.renderShiftMasterTable?.();
  }

  function syncStaffFilterTriggerUi() {
    const state = getState();
    const activeFilter = state.staffTypeFilter || 'ALL';
    const toggleBtn = document.getElementById('btn-staff-filter-toggle');
    const activeLabelEl = document.getElementById('staff-filter-active-label');
    const countMap = {
      ALL: document.getElementById('staff-filter-count-all')?.textContent ?? '0',
      RN: document.getElementById('staff-filter-count-rn')?.textContent ?? '0',
      PN: document.getElementById('staff-filter-count-pn')?.textContent ?? '0',
      INACTIVE: document.getElementById('staff-filter-count-inactive')?.textContent ?? '0'
    };
    const labelMap = {
      ALL: `ทั้งหมด (${countMap.ALL})`,
      RN: `RN (${countMap.RN})`,
      PN: `PN (${countMap.PN})`,
      INACTIVE: `Inactive (${countMap.INACTIVE})`
    };

    if (activeLabelEl) {
      activeLabelEl.textContent = labelMap[activeFilter] || labelMap.ALL;
    }
    if (toggleBtn) {
      toggleBtn.classList.toggle('is-filtered-rn', activeFilter === 'RN');
      toggleBtn.classList.toggle('is-filtered-pn', activeFilter === 'PN');
      toggleBtn.classList.toggle('is-filtered-inactive', activeFilter === 'INACTIVE');
    }
    document.querySelectorAll('[data-staff-filter]').forEach(opt => {
      const isCurrent = (opt.dataset.staffFilter || 'ALL') === activeFilter;
      opt.classList.toggle('is-active', isCurrent);
      opt.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
    });
  }

  function renderStaffPayrollTable() {
    if (!deps) return;
    const state = getState();
    const rosterData = state.rosterData;
    if (!rosterData) return;
    const tbody = document.getElementById('staff-payroll-tbody');
    const tfoot = document.getElementById('staff-payroll-tfoot');
    if (!tbody || !tfoot) return;

    const statsMap = {};
    const statsSource = (rosterData.allPoolStats && rosterData.allPoolStats.length > 0)
      ? rosterData.allPoolStats
      : (rosterData.evaluation?.staffStats || []);
    for (const statItem of statsSource) statsMap[statItem.staff_id] = statItem;
    const staffRowsSource = (rosterData.allPoolStaff && rosterData.allPoolStaff.length > 0)
      ? rosterData.allPoolStaff
      : (rosterData.allUnitStaff || []);
    const inactiveRowsSource = Array.isArray(rosterData.inactivePoolStaff) ? rosterData.inactivePoolStaff : [];
    const totalRn = staffRowsSource.filter(s => s.staff_type === 'RN').length;
    const totalPn = staffRowsSource.filter(s => s.staff_type === 'PN').length;
    const countAllEl = document.getElementById('staff-filter-count-all');
    const countRnEl = document.getElementById('staff-filter-count-rn');
    const countPnEl = document.getElementById('staff-filter-count-pn');
    const countInactiveEl = document.getElementById('staff-filter-count-inactive');
    if (countAllEl) countAllEl.textContent = staffRowsSource.length;
    if (countRnEl) countRnEl.textContent = totalRn;
    if (countPnEl) countPnEl.textContent = totalPn;
    if (countInactiveEl) countInactiveEl.textContent = inactiveRowsSource.length;
    syncStaffFilterTriggerUi();

    const unitNameMap = {};
    for (const unitItem of (state.units || [])) unitNameMap[unitItem.unit_id] = unitItem.unit_name;

    const activeFilter = state.staffTypeFilter || 'ALL';
    const rawSearch = String(state.staffSearchQuery || '').trim();
    const searchTokens = rawSearch ? rawSearch.toLowerCase().split(/\s+/).filter(Boolean) : [];
    const matchesStaffSearch = (staffItem) => {
      if (searchTokens.length === 0) return true;
      const assignedIds = Array.isArray(staffItem.assigned_units) && staffItem.assigned_units.length > 0
        ? staffItem.assigned_units
        : (staffItem.primary_unit_id ? [staffItem.primary_unit_id] : []);
      const wardNames = assignedIds.map(id => `${id} ${unitNameMap[id] || ''}`).join(' ');
      const haystack = [
        staffItem.staff_id,
        staffItem.employee_code,
        staffItem.sap_id,
        staffItem.full_name,
        staffItem.nickname,
        staffItem.staff_type,
        staffItem.clinical_ladder,
        window.SmartNurseUI?.getClinicalLadderShortLabel?.(staffItem.clinical_ladder),
        staffItem.license_no,
        staffItem.phone,
        wardNames,
        Array.isArray(staffItem.skills) ? staffItem.skills.join(' ') : '',
        staffItem.is_float_pool ? 'float pool' : ''
      ].filter(Boolean).join(' ').toLowerCase();
      return searchTokens.every(tok => haystack.includes(tok));
    };

    const baseStaffRows = activeFilter === 'INACTIVE'
      ? inactiveRowsSource
      : (activeFilter === 'ALL'
        ? staffRowsSource
        : staffRowsSource.filter(s => s.staff_type === activeFilter));
    const filteredStaffRows = searchTokens.length > 0
      ? baseStaffRows.filter(matchesStaffSearch)
      : baseStaffRows;

    let sumD = 0;
    let sumN = 0;
    let sumHolWork = 0;
    let sumOT = 0;
    let sumHours = 0;

    if (filteredStaffRows.length === 0) {
      const emptyMsg = rawSearch
        ? `ไม่พบบุคลากรที่ตรงกับคำค้นหา <strong>"${esc(rawSearch)}"</strong>${activeFilter !== 'ALL' ? ` ในหมวด <strong>${esc(activeFilter)}</strong>` : ''}`
        : (activeFilter === 'INACTIVE'
          ? 'ไม่มีบุคลากรที่ถูกปิดการใช้งาน (Inactive)'
          : (staffRowsSource.length === 0
            ? 'ยังไม่มีรายชื่อพยาบาลในระบบ — กดปุ่ม <strong>+ เพิ่มพยาบาล RN / ผู้ช่วย PN</strong> เพื่อเพิ่มบุคลากรเข้าทะเบียนกลาง'
            : `ไม่พบบุคลากรสายวิชาชีพ <strong>${esc(activeFilter)}</strong>`));
      tbody.innerHTML = `<tr><td colspan="12" class="text-center" style="color:#64748b; padding:20px;">${emptyMsg}</td></tr>`;
    } else {
      tbody.innerHTML = filteredStaffRows.map(staffItem => {
        const stat = statsMap[staffItem.staff_id] || {
          count_d: 0, count_n: 0, count_holiday_work: 0, holiday_work_dates: [], count_ot: 0,
          used_off_total: 0, off_quota: rosterData.unit?.default_off_quota ?? 15, total_hours: 0
        };
        const holCount = Number(stat.count_holiday_work || 0);
        sumD += stat.count_d;
        sumN += stat.count_n;
        sumHolWork += holCount;
        sumOT += stat.count_ot;
        sumHours += stat.total_hours;

        const licText = staffItem.staff_type === 'RN'
          ? `${esc(staffItem.license_no || '-')}${staffItem.license_expiry_date ? ` <small style="color:#64748b;">(หมดอายุ ${esc(formatDMY(staffItem.license_expiry_date))})</small>` : ''}`
          : '<span style="color:#94a3b8;">- (สายสนับสนุน PN)</span>';

        const overQ = stat.used_off_total > stat.off_quota;

        const holDatesDmy = (stat.holiday_work_dates || []).map(formatDMY).join(', ');
        const holCellHtml = holCount > 0
          ? `<span class="holiday-work-pill" title="ขึ้นเวรตรงวันหยุดไทย ${holCount} กะ (${esc(holDatesDmy)})">${holCount}</span>`
          : '<span style="color:#94a3b8;">0</span>';

        const assignedUnitId = (Array.isArray(staffItem.assigned_units) && staffItem.assigned_units.length > 0)
          ? staffItem.assigned_units[0]
          : (staffItem.primary_unit_id || '');
        const assignedUnitName = assignedUnitId ? (unitNameMap[assignedUnitId] || assignedUnitId) : '';
        const wardBadgeHtml = assignedUnitName
          ? `<div style="font-size:11px; color:#0369a1; margin-top:2px;">Ward: ${esc(assignedUnitName)}</div>`
          : `<div style="font-size:11px; color:#94a3b8; margin-top:2px;">ยังไม่สังกัด Ward</div>`;

        const inactiveBadgeHtml = String(staffItem.status || '').toUpperCase() === 'INACTIVE'
          ? '<span class="staff-inactive-badge">Inactive</span>'
          : '';
        const ladderIconInlineHtml = window.SmartNurseUI?.renderClinicalLadderIconHtml?.(staffItem.clinical_ladder, 13, 'head-nurse-crown-mark') || '';
        const sapIdText = String(staffItem.employee_code || staffItem.sap_id || '-').trim() || '-';
        return `
        <tr>
          <td title="รหัสอ้างอิงระบบ: ${esc(staffItem.staff_id)}"><strong>${esc(sapIdText)}</strong></td>
          <td class="text-center" style="color:${staffItem.staff_type === 'RN' ? '#3730a3' : '#047857'}; font-weight:700; text-align:center;">${esc(staffItem.staff_type)}</td>
          <td><strong>${esc(staffItem.full_name)}</strong>${ladderIconInlineHtml}${staffItem.nickname ? ` <span style="color:#64748b; font-size:11.5px;">(${esc(staffItem.nickname)})</span>` : ''}${inactiveBadgeHtml}${wardBadgeHtml}</td>
          <td>${esc(window.SmartNurseUI?.getClinicalLadderShortLabel?.(staffItem.clinical_ladder) || staffItem.clinical_ladder)}</td>
          <td>${licText}</td>
          <td class="text-center">${stat.count_d}</td>
          <td class="text-center">${stat.count_n}</td>
          <td class="text-center">${holCellHtml}</td>
          <td class="text-center" style="color:#ffcc00; font-weight:700;">${stat.count_ot}</td>
          <td class="text-center">
            <div class="quota-stepper">
              <button type="button" class="q-step-btn q-step-minus" onclick="window.adjustStaffOffQuota('${esc(staffItem.staff_id)}', -1)">-</button>
              <strong style="color:${overQ ? '#dc2626' : '#0f172a'}; min-width:44px; display:inline-block;">${stat.used_off_total} / ${stat.off_quota}</strong>
              <button type="button" class="q-step-btn q-step-plus" onclick="window.adjustStaffOffQuota('${esc(staffItem.staff_id)}', 1)">+</button>
            </div>
          </td>
          <td class="text-right"><strong>${stat.total_hours.toLocaleString()}</strong> ชม.</td>
          <td class="text-center">
            <button type="button" class="btn btn-sm btn-float-blue" onclick="window.openEditStaffModal('${esc(staffItem.staff_id)}')">แก้ไข</button>
          </td>
        </tr>
      `;
      }).join('');
    }

    tfoot.innerHTML = `
      <tr>
        <td colspan="5">รวมทั้งหมด (${filteredStaffRows.length} คน${activeFilter !== 'ALL' ? ` • กรอง ${esc(activeFilter)}` : ''}${rawSearch ? ` • ค้นหา "${esc(rawSearch)}"` : ''})</td>
        <td class="text-center">${sumD}</td>
        <td class="text-center">${sumN}</td>
        <td class="text-center">${sumHolWork}</td>
        <td class="text-center" style="color:#ffcc00;">${sumOT}</td>
        <td class="text-center">-</td>
        <td class="text-right">${sumHours.toLocaleString()} ชม.</td>
        <td></td>
      </tr>
    `;
    deps.renderCompensationFormulaGuides?.(false);
  }

  // ==================== SKILLS MULTI-SELECT ====================
  function getAvailableSkillsForStaffType(staffType) {
    const state = getState();
    const normalizedType = staffType === 'PN' ? 'PN' : 'RN';
    const result = [];
    const seenLower = new Set();
    const pushUnique = (raw) => {
      const val = String(raw || '').trim();
      if (!val) return;
      const low = val.toLowerCase();
      if (seenLower.has(low)) return;
      seenLower.add(low);
      result.push(val);
    };

    (STANDARD_SKILLS_BY_TYPE[normalizedType] || []).forEach(pushUnique);

    const customMap = state.customSkillsByType || { RN: new Set(), PN: new Set() };
    if (customMap[normalizedType]) {
      customMap[normalizedType].forEach(pushUnique);
    }

    const allKnownStaff = state.rosterData?.allUnitStaff || state.rosterData?.staff || [];
    allKnownStaff.forEach(s => {
      if (s.staff_type === normalizedType && Array.isArray(s.skills)) {
        s.skills.forEach(pushUnique);
      }
    });

    (state.selectedStaffSkills || []).forEach(pushUnique);
    return result;
  }

  function openSkillsDropdown() {
    const wrap = document.getElementById('st-skills-multiselect');
    const dd = document.getElementById('st-skills-dropdown');
    const searchEl = document.getElementById('st-skills-search');
    if (!wrap || !dd) return;
    wrap.classList.add('open');
    dd.style.display = 'block';
    renderSkillsMultiSelect();
    if (searchEl) {
      setTimeout(() => searchEl.focus(), 10);
    }
  }

  function closeSkillsDropdown() {
    const wrap = document.getElementById('st-skills-multiselect');
    const dd = document.getElementById('st-skills-dropdown');
    const searchEl = document.getElementById('st-skills-search');
    if (wrap) wrap.classList.remove('open');
    if (dd) dd.style.display = 'none';
    if (searchEl && searchEl.value) {
      searchEl.value = '';
    }
  }

  function setStaffModalSkills(skillsInput) {
    const state = getState();
    const arr = Array.isArray(skillsInput)
      ? skillsInput
      : String(skillsInput || '').split(',');
    const cleaned = [];
    const seen = new Set();
    for (const item of arr) {
      const val = String(item || '').trim();
      if (!val) continue;
      const low = val.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      cleaned.push(val);
    }
    state.selectedStaffSkills = cleaned;
    closeSkillsDropdown();
    renderSkillsMultiSelect();
  }

  function addOrSelectSkillTag(skillText) {
    if (!deps) return;
    const state = getState();
    const trimmed = String(skillText || '').trim();
    if (!trimmed) return;
    const currentType = document.getElementById('st-type')?.value === 'PN' ? 'PN' : 'RN';
    if (!state.customSkillsByType) {
      state.customSkillsByType = { RN: new Set(), PN: new Set() };
    }
    const available = getAvailableSkillsForStaffType(currentType);
    const existingMatch = available.find(s => s.toLowerCase() === trimmed.toLowerCase());
    const finalSkill = existingMatch || trimmed;
    if (!existingMatch) {
      state.customSkillsByType[currentType].add(finalSkill);
      deps.api('/api/skills', {
        method: 'POST',
        body: JSON.stringify({ staff_type: currentType, skill_name: finalSkill })
      }).catch(() => { });
    }
    if (!Array.isArray(state.selectedStaffSkills)) {
      state.selectedStaffSkills = [];
    }
    const alreadySelected = state.selectedStaffSkills.some(s => s.toLowerCase() === finalSkill.toLowerCase());
    if (!alreadySelected) {
      state.selectedStaffSkills.push(finalSkill);
    }
    const searchEl = document.getElementById('st-skills-search');
    if (searchEl) searchEl.value = '';
    renderSkillsMultiSelect();
  }

  function toggleSkillSelection(skillName, shouldSelect) {
    const state = getState();
    if (!Array.isArray(state.selectedStaffSkills)) {
      state.selectedStaffSkills = [];
    }
    const low = String(skillName || '').toLowerCase();
    if (shouldSelect) {
      if (!state.selectedStaffSkills.some(s => s.toLowerCase() === low)) {
        state.selectedStaffSkills.push(skillName);
      }
    } else {
      state.selectedStaffSkills = state.selectedStaffSkills.filter(s => s.toLowerCase() !== low);
    }
    renderSkillsMultiSelect();
  }

  function renderSkillsMultiSelect() {
    const state = getState();
    const chipsEl = document.getElementById('st-skills-chips');
    const countEl = document.getElementById('st-skills-count');
    const clearBtn = document.getElementById('st-skills-clear-all');
    const roleHintEl = document.getElementById('st-skills-role-hint');
    const optionsEl = document.getElementById('st-skills-options');
    const hiddenInput = document.getElementById('st-skills');
    const searchEl = document.getElementById('st-skills-search');
    const currentType = document.getElementById('st-type')?.value === 'PN' ? 'PN' : 'RN';
    const isPn = currentType === 'PN';

    const selected = Array.isArray(state.selectedStaffSkills) ? state.selectedStaffSkills : [];
    if (hiddenInput) {
      hiddenInput.value = selected.join(', ');
    }

    if (chipsEl) {
      if (selected.length === 0) {
        chipsEl.innerHTML = `<span class="skills-ms-placeholder">คลิกเพื่อเลือกทักษะเฉพาะทาง (${isPn ? 'สาย PN' : 'สาย RN'} • เลือกได้หลายรายการ)...</span>`;
      } else {
        chipsEl.innerHTML = selected.map(sk => `
          <span class="skill-tag-chip ${isPn ? 'pn-chip' : ''}">
            <span>${esc(sk)}</span>
            <button type="button" class="skill-tag-remove" data-remove-skill="${esc(sk)}" title="ลบ ${esc(sk)}">&times;</button>
          </span>
        `).join('');
      }
    }

    if (countEl) {
      if (selected.length > 0) {
        countEl.style.display = 'inline-block';
        countEl.textContent = `${selected.length}`;
      } else {
        countEl.style.display = 'none';
      }
    }

    if (clearBtn) {
      clearBtn.style.display = selected.length > 0 ? 'inline-block' : 'none';
    }

    if (roleHintEl) {
      roleHintEl.className = `skills-ms-role-hint ${isPn ? 'pn-hint' : ''}`;
      roleHintEl.textContent = isPn
        ? '🧑‍⚕️ รายการทักษะสำหรับผู้ช่วยพยาบาล (PN) — ติ๊กเลือกได้หลายทักษะ'
        : '👩‍⚕️ รายการทักษะเฉพาะทางสำหรับพยาบาลวิชาชีพ (RN) — ติ๊กเลือกได้หลายทักษะ';
    }

    if (optionsEl) {
      const query = String(searchEl?.value || '').trim();
      const queryLow = query.toLowerCase();
      const allOptions = getAvailableSkillsForStaffType(currentType);
      const filtered = query
        ? allOptions.filter(sk => sk.toLowerCase().includes(queryLow))
        : allOptions;
      const hasExactMatch = query
        ? allOptions.some(sk => sk.toLowerCase() === queryLow)
        : true;

      const selectedLowerSet = new Set(selected.map(s => s.toLowerCase()));
      let html = '';

      if (query && !hasExactMatch) {
        html += `
          <div class="skill-opt-add-new" data-add-custom-skill="${esc(query)}">
            <span>➕ เพิ่มทักษะใหม่: <strong>"${esc(query)}"</strong></span>
            <span>คลิกหรือกด Enter เพื่อเพิ่ม</span>
          </div>
        `;
      }

      if (filtered.length === 0 && hasExactMatch) {
        html += `<div class="skills-ms-empty">ไม่พบทักษะที่ค้นหา</div>`;
      } else {
        html += filtered.map(sk => {
          const isChecked = selectedLowerSet.has(sk.toLowerCase());
          return `
            <label class="skill-opt-item ${isChecked ? 'checked' : ''} ${isPn ? 'pn-opt' : ''}">
              <input type="checkbox" data-skill-opt="${esc(sk)}" ${isChecked ? 'checked' : ''} />
              <span>${esc(sk)}</span>
            </label>
          `;
        }).join('');
      }

      optionsEl.innerHTML = html;
    }
  }

  // ==================== UNIFIED STAFF & RBAC/ABAC ACCOUNT MODAL ====================
  function renderAbacUnitScopeCheckboxes(selectedUnitIds = []) {
    const state = getState();
    const wrap = document.getElementById('st-abac-scope-list');
    if (!wrap) return;
    const selectedSet = new Set(Array.isArray(selectedUnitIds) ? selectedUnitIds : []);
    const units = state.units || [];
    if (units.length === 0) {
      wrap.innerHTML = '<small style="color:#94a3b8;">ยังไม่มีหอผู้ป่วยในระบบ</small>';
      return;
    }
    wrap.innerHTML = units.map(unitItem => `
      <label style="display:inline-flex; align-items:center; gap:5px; font-size:12px; cursor:pointer; padding:2px 6px; border-radius:6px; background:#f8fafc; border:1px solid #e2e8f0;">
        <input type="checkbox" class="st-abac-unit-chk" value="${esc(unitItem.unit_id)}" ${selectedSet.has(unitItem.unit_id) ? 'checked' : ''} />
        <span>${esc(unitItem.unit_name)}</span>
      </label>
    `).join('');
  }

  function getUnitLabelById(unitId) {
    const state = getState();
    const list = state.allUnits || state.units || [];
    const found = list.find(u => u.unit_id === unitId);
    return found ? `${found.unit_name} (${found.unit_code || found.unit_id})` : unitId;
  }

  function populatePrimaryUnitSelect(selectedUnitId = '', { prevAssignedUnits = [], isSelfProfile = false } = {}) {
    const state = getState();
    const sel = document.getElementById('st-primary-unit');
    if (!sel) return;

    const currentRole = String(state.currentUser?.rbac_role || '').toUpperCase();
    const userScope = Array.isArray(state.currentUser?.abac_unit_scope) ? state.currentUser.abac_unit_scope : [];
    const isScopedHead = currentRole === 'HEAD_NURSE' && userScope.length > 0;
    const isAdmin = currentRole === 'SUPER_ADMIN' || currentRole === 'ADMIN';

    const activeUnits = (state.units || []).filter(u => !isScopedHead || userScope.includes(u.unit_id));
    const opts = [`<option value="">-- ยังไม่สังกัดแผนก / ส่วนกลาง --</option>`];
    const seen = new Set(['']);
    for (const u of activeUnits) {
      seen.add(u.unit_id);
      opts.push(`<option value="${esc(u.unit_id)}">${esc(u.unit_name)} (${esc(u.unit_code || u.unit_id)})</option>`);
    }
    const cleanSelected = String(selectedUnitId || '').trim();
    if (cleanSelected && !seen.has(cleanSelected)) {
      const inactiveMatch = (state.allUnits || []).find(u => u.unit_id === cleanSelected);
      const lbl = inactiveMatch
        ? `${inactiveMatch.unit_name} (${inactiveMatch.unit_code || inactiveMatch.unit_id})`
        : cleanSelected;
      opts.push(`<option value="${esc(cleanSelected)}">${esc(lbl)}</option>`);
    }
    sel.innerHTML = opts.join('');
    sel.value = cleanSelected;
    sel.dataset.prevUnitId = cleanSelected;
    sel.dataset.prevAssignedUnits = JSON.stringify((prevAssignedUnits || []).filter(Boolean));
    sel.disabled = Boolean(isSelfProfile && !isAdmin);
    syncPrimaryUnitTransferHint();
  }

  function syncPrimaryUnitTransferHint() {
    const sel = document.getElementById('st-primary-unit');
    const wrap = document.getElementById('st-remove-prev-unit-wrap');
    const chk = document.getElementById('st-remove-prev-unit');
    const lbl = document.getElementById('st-remove-prev-unit-label');
    const hint = document.getElementById('st-other-units-hint');
    if (!sel) return;

    const prevUnitId = String(sel.dataset.prevUnitId || '').trim();
    let prevAssigned = [];
    try { prevAssigned = JSON.parse(sel.dataset.prevAssignedUnits || '[]'); } catch (e) { prevAssigned = []; }
    const nextUnitId = String(sel.value || '').trim();

    if (hint) {
      const others = prevAssigned.filter(uid => uid && uid !== nextUnitId);
      if (prevAssigned.length > 1 && others.length > 0) {
        hint.style.display = 'block';
        hint.textContent = `สังกัดร่วมเดิม: ${others.map(getUnitLabelById).join(', ')}`;
      } else {
        hint.style.display = 'none';
        hint.textContent = '';
      }
    }

    const isChangingExistingUnit = Boolean(prevUnitId && prevUnitId !== nextUnitId && !sel.disabled);
    if (wrap && chk && lbl) {
      if (isChangingExistingUnit) {
        wrap.style.display = 'flex';
        lbl.textContent = `นำออกจากสังกัดวอร์ดเดิม (${getUnitLabelById(prevUnitId)}) ด้วย`;
        chk.checked = prevAssigned.length <= 1;
      } else {
        wrap.style.display = 'none';
        chk.checked = false;
      }
    }
  }

  function getSelectedAbacUnitScope() {
    return [...document.querySelectorAll('.st-abac-unit-chk:checked')].map(el => el.value);
  }

  function applyRoleOptionPermissions() {
    const state = getState();
    const roleSel = document.getElementById('st-rbac-role');
    if (!roleSel) return;
    const myRole = state.currentUser?.rbac_role || '';
    const isSuper = myRole === 'SUPER_ADMIN';
    const isAdmin = isSuper || myRole === 'ADMIN';
    [...roleSel.options].forEach(opt => {
      if (opt.value === 'SUPER_ADMIN') opt.hidden = !isSuper;
      else if (opt.value === 'ADMIN') opt.hidden = !isAdmin;
      else opt.hidden = false;
    });
  }

  function toggleRnLicenseVisibility() {
    const type = document.getElementById('st-type')?.value;
    const prefixEl = document.getElementById('st-prefix');
    const ladderEl = document.getElementById('st-ladder');
    const roleEl = document.getElementById('st-rbac-role');
    const licenseRow = document.getElementById('st-rn-license-row');
    if (type === 'PN') {
      if (prefixEl && prefixEl.value === 'พว.') prefixEl.value = 'ผช.';
      if (ladderEl && !['SR_PN', 'PN', 'NEW_PN'].includes(ladderEl.value)) ladderEl.value = 'PN';
      if (roleEl && roleEl.value === 'RN') roleEl.value = 'PN';
      if (licenseRow) licenseRow.style.display = 'none';
    } else {
      if (prefixEl && prefixEl.value === 'ผช.') prefixEl.value = 'พว.';
      if (ladderEl && ['SR_PN', 'PN', 'NEW_PN'].includes(ladderEl.value)) ladderEl.value = 'RN';
      if (roleEl && roleEl.value === 'PN') roleEl.value = 'RN';
      if (licenseRow) licenseRow.style.display = '';
    }
    renderSkillsMultiSelect();
  }

  function syncUnifiedStaffModalUi(fromRoleChange = false) {
    const roleSel = document.getElementById('st-rbac-role');
    const role = String(roleSel?.value || 'RN').toUpperCase();
    const isPureAdmin = (role === 'ADMIN' || role === 'SUPER_ADMIN') && !document.getElementById('st-id')?.value.trim();
    const clinicalSec = document.getElementById('st-clinical-section');
    const abacWrap = document.getElementById('st-abac-scope-wrap');
    const lnameEl = document.getElementById('st-lname');
    const lnameReq = document.getElementById('st-lname-req');
    const typeEl = document.getElementById('st-type');
    const ladderEl = document.getElementById('st-ladder');
    const prefixEl = document.getElementById('st-prefix');

    if (clinicalSec) clinicalSec.style.display = isPureAdmin ? 'none' : 'flex';
    if (abacWrap) abacWrap.style.display = role === 'HEAD_NURSE' ? 'flex' : 'none';
    if (lnameEl) lnameEl.required = !isPureAdmin;
    if (lnameReq) lnameReq.style.display = isPureAdmin ? 'none' : '';

    if (isPureAdmin) {
      if (fromRoleChange && prefixEl && (prefixEl.value === 'พว.' || prefixEl.value === 'ผช.')) {
        prefixEl.value = '';
      }
      return;
    }

    if (fromRoleChange && typeEl) {
      if (role === 'PN') {
        typeEl.value = 'PN';
        if (ladderEl && !['SR_PN', 'PN', 'NEW_PN'].includes(ladderEl.value)) ladderEl.value = 'PN';
        if (prefixEl && (prefixEl.value === 'พว.' || !prefixEl.value)) prefixEl.value = 'ผช.';
      } else if (role === 'HEAD_NURSE') {
        typeEl.value = 'RN';
        if (ladderEl) ladderEl.value = 'HEAD';
        if (prefixEl && (prefixEl.value === 'ผช.' || !prefixEl.value)) prefixEl.value = 'พว.';
      } else {
        typeEl.value = 'RN';
        if (ladderEl && ['SR_PN', 'PN', 'NEW_PN', 'HEAD'].includes(ladderEl.value)) ladderEl.value = 'RN';
        if (prefixEl && (prefixEl.value === 'ผช.' || !prefixEl.value)) prefixEl.value = 'พว.';
      }
    }
    toggleRnLicenseVisibility();
  }

  function splitDisplayNameParts(displayName, defaultPrefix = '') {
    const raw = String(displayName || '').trim();
    const knownPrefixes = [
      'ว่าที่ ร.ต.', 'ผศ.ดร.', 'รศ.ดร.', 'ศ.ดร.', 'นางสาว', 'น.ส.',
      'พว.', 'ผช.', 'ด.ร.', 'ดร.', 'นพ.', 'พญ.', 'ทพญ.', 'ทพ.',
      'ภญ.', 'ภก.', 'ผศ.', 'รศ.', 'ศ.', 'นาย', 'นาง', 'คุณ',
      'Mr.', 'Mrs.', 'Ms.', 'Dr.'
    ];
    let prefix = defaultPrefix;
    let body = raw;
    let matched = false;
    for (const p of knownPrefixes) {
      if (raw.startsWith(p)) {
        prefix = p;
        body = raw.slice(p.length).trim();
        matched = true;
        break;
      }
    }
    if (!matched) {
      const abbrMatch = raw.match(/^((?:[ก-ฮA-Za-z]{1,6}\.)+)(?:\s*(.+))$/);
      if (abbrMatch && abbrMatch[2]) {
        prefix = abbrMatch[1].trim();
        body = abbrMatch[2].trim();
      }
    }
    const parts = body.split(/\s+/).filter(Boolean);
    return {
      prefix,
      first_name: parts[0] || body || '',
      last_name: parts.slice(1).join(' ')
    };
  }

  function setUnifiedStaffStatusToggle(isActive, { disabled = false, title = '' } = {}) {
    const hiddenEl = document.getElementById('st-is-active');
    const btnEl = document.getElementById('btn-st-status-toggle');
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

  function openUnifiedStaffAccountModal({ staff = null, authUser = null, defaultRole = 'RN', isSelfProfile = false } = {}) {
    const state = getState();
    applyRoleOptionPermissions();
    const isEdit = Boolean(staff || authUser);
    const resolvedRole = String(
      authUser?.rbac_role || staff?.rbac_role || staff?.system_role || (staff?.staff_type === 'PN' ? 'PN' : defaultRole)
    ).toUpperCase();
    const normalizedRole = resolvedRole === 'NURSE' ? 'RN' : resolvedRole;

    const titleEl = document.getElementById('modal-staff-title');
    const submitBtn = document.getElementById('btn-st-submit');
    if (titleEl) {
      if (isSelfProfile) {
        titleEl.textContent = `โปรไฟล์ของฉัน (${authUser?.username || staff?.username || ''})`;
      } else {
        titleEl.textContent = isEdit
          ? `แก้ไขบุคลากร & บัญชีผู้ใช้ (${authUser?.username || staff?.username || staff?.staff_id || ''})`
          : 'เพิ่มบุคลากร & บัญชีผู้ใช้งานใหม่ (RN / PN / RBAC)';
      }
    }
    if (submitBtn) {
      submitBtn.textContent = isSelfProfile
        ? 'บันทึกโปรไฟล์ของฉัน'
        : (isEdit ? 'อัปเดตข้อมูลบุคลากร & บัญชีผู้ใช้' : 'บันทึกข้อมูลบุคลากร & บัญชีผู้ใช้');
    }

    document.getElementById('st-id').value = staff?.staff_id || '';
    document.getElementById('st-auth-id').value = authUser?.auth_id || staff?.auth_id || '';

    const targetAuthId = authUser?.auth_id || staff?.auth_id || '';
    const isSelfAccount = Boolean(state.currentUser?.auth_id && targetAuthId && state.currentUser.auth_id === targetAuthId);
    const initialIsActive = authUser?.is_active !== undefined
      ? Boolean(authUser.is_active)
      : (staff?.auth_is_active !== undefined
        ? Boolean(staff.auth_is_active)
        : (staff?.status ? String(staff.status).toUpperCase() === 'ACTIVE' : true));
    const cannotToggleTarget = isSelfAccount || (normalizedRole === 'SUPER_ADMIN' && state.currentUser?.rbac_role !== 'SUPER_ADMIN');
    setUnifiedStaffStatusToggle(initialIsActive, {
      disabled: cannotToggleTarget,
      title: isSelfAccount
        ? 'ไม่สามารถปิดการใช้งานบัญชีของตนเองที่กำลังล็อกอินอยู่ได้'
        : (cannotToggleTarget ? 'เฉพาะ SUPER_ADMIN เท่านั้นที่ปรับสถานะบัญชี SUPER_ADMIN ได้' : '')
    });

    const roleSel = document.getElementById('st-rbac-role');
    if (roleSel) {
      roleSel.value = normalizedRole;
      roleSel.disabled = Boolean(isSelfProfile || isSelfAccount);
    }

    const unameEl = document.getElementById('st-username');
    if (unameEl) unameEl.value = authUser?.username || staff?.username || (staff?.employee_code ? String(staff.employee_code).toLowerCase() : '');

    const pwdEl = document.getElementById('st-password');
    const pwdLbl = document.getElementById('st-password-label');
    if (pwdEl) {
      pwdEl.value = '';
      pwdEl.required = !isEdit;
      pwdEl.placeholder = isEdit ? 'เว้นว่างหากไม่เปลี่ยนรหัสผ่าน' : 'อย่างน้อย 4 ตัวอักษร';
    }
    if (pwdLbl) {
      pwdLbl.innerHTML = isEdit
        ? 'รหัสผ่านใหม่ (ไม่บังคับ)'
        : 'รหัสผ่าน <span class="req-star">*</span>';
    }

    const pinEl = document.getElementById('st-pin');
    if (pinEl) {
      pinEl.value = '';
      pinEl.placeholder = isEdit ? 'เว้นว่างหากไม่เปลี่ยน PIN' : 'เช่น 1234 (ไม่บังคับ)';
    }

    const scope = Array.isArray(authUser?.abac_unit_scope)
      ? authUser.abac_unit_scope
      : (Array.isArray(staff?.abac_unit_scope) ? staff.abac_unit_scope : []);
    renderAbacUnitScopeCheckboxes(scope);

    const countInQuotaEl = document.getElementById('st-count-in-quota');
    const licenseNoEl = document.getElementById('st-license-no');
    const licenseExpiryEl = document.getElementById('st-license-expiry');
    const toCountInQuotaSelectVal = (v) => (v === true || v === 1 ? '1' : (v === false || v === 0 ? '0' : 'AUTO'));

    if (staff) {
      document.getElementById('st-type').value = staff.staff_type || (normalizedRole === 'PN' ? 'PN' : 'RN');
      document.getElementById('st-ladder').value = staff.clinical_ladder || (normalizedRole === 'PN' ? 'PN' : 'RN');
      document.getElementById('st-prefix').value = staff.prefix ?? '';
      document.getElementById('st-fname').value = staff.first_name || '';
      document.getElementById('st-lname').value = staff.last_name || '';
      const nickEl = document.getElementById('st-nickname');
      if (nickEl) nickEl.value = staff.nickname || '';
      document.getElementById('st-empcode').value = staff.employee_code || '';
      document.getElementById('st-phone').value = staff.phone || '';
      if (licenseNoEl) licenseNoEl.value = staff.license_no || '';
      if (licenseExpiryEl) licenseExpiryEl.value = staff.license_expiry_date ? String(staff.license_expiry_date).slice(0, 10) : '';
      document.getElementById('st-float').checked = Boolean(staff.is_float_pool);
      if (countInQuotaEl) countInQuotaEl.value = toCountInQuotaSelectVal(staff.count_in_shift_quota);
      const prevAssignedUnits = Array.isArray(staff.assigned_units) ? staff.assigned_units.filter(Boolean) : [];
      const prevPrimaryUnitId = String(staff.primary_unit_id || prevAssignedUnits[0] || '').trim();
      populatePrimaryUnitSelect(prevPrimaryUnitId, { prevAssignedUnits, isSelfProfile });
      setStaffModalSkills(staff.skills || []);
    } else if (authUser) {
      const isAdminOnly = normalizedRole === 'ADMIN' || normalizedRole === 'SUPER_ADMIN';
      const parts = splitDisplayNameParts(authUser.display_name || authUser.username, isAdminOnly ? '' : (normalizedRole === 'PN' ? 'ผช.' : 'พว.'));
      document.getElementById('st-type').value = normalizedRole === 'PN' ? 'PN' : 'RN';
      document.getElementById('st-ladder').value = normalizedRole === 'HEAD_NURSE' ? 'HEAD' : (normalizedRole === 'PN' ? 'PN' : 'RN');
      document.getElementById('st-prefix').value = parts.prefix;
      document.getElementById('st-fname').value = parts.first_name;
      document.getElementById('st-lname').value = parts.last_name;
      const nickEl = document.getElementById('st-nickname');
      if (nickEl) nickEl.value = '';
      document.getElementById('st-empcode').value = String(authUser.username || '').toUpperCase();
      document.getElementById('st-phone').value = '';
      if (licenseNoEl) licenseNoEl.value = '';
      if (licenseExpiryEl) licenseExpiryEl.value = '';
      document.getElementById('st-float').checked = false;
      if (countInQuotaEl) countInQuotaEl.value = 'AUTO';
      populatePrimaryUnitSelect('', { prevAssignedUnits: [], isSelfProfile });
      setStaffModalSkills([]);
    } else {
      document.getElementById('st-type').value = normalizedRole === 'PN' ? 'PN' : 'RN';
      document.getElementById('st-ladder').value = normalizedRole === 'HEAD_NURSE' ? 'HEAD' : (normalizedRole === 'PN' ? 'PN' : 'RN');
      document.getElementById('st-prefix').value = normalizedRole === 'PN' ? 'ผช.' : (normalizedRole === 'ADMIN' || normalizedRole === 'SUPER_ADMIN' ? '' : 'พว.');
      document.getElementById('st-fname').value = '';
      document.getElementById('st-lname').value = '';
      const nickEl = document.getElementById('st-nickname');
      if (nickEl) nickEl.value = '';
      document.getElementById('st-empcode').value = '';
      document.getElementById('st-phone').value = '';
      if (licenseNoEl) licenseNoEl.value = '';
      if (licenseExpiryEl) licenseExpiryEl.value = '';
      document.getElementById('st-float').checked = false;
      if (countInQuotaEl) countInQuotaEl.value = 'AUTO';
      const curRole = String(state.currentUser?.rbac_role || '').toUpperCase();
      const curScope = Array.isArray(state.currentUser?.abac_unit_scope) ? state.currentUser.abac_unit_scope : [];
      const canUseCurrentUnit = state.currentUnitId && (curRole !== 'HEAD_NURSE' || curScope.length === 0 || curScope.includes(state.currentUnitId));
      populatePrimaryUnitSelect(canUseCurrentUnit ? state.currentUnitId : '', { prevAssignedUnits: [], isSelfProfile });
      setStaffModalSkills([]);
    }

    syncUnifiedStaffModalUi(false);
    document.getElementById('modal-staff').style.display = 'flex';
  }

  function openEditStaffModal(staffId) {
    const state = getState();
    const staffItem = state.rosterData?.allPoolStaff?.find(x => x.staff_id === staffId)
      || state.rosterData?.inactivePoolStaff?.find(x => x.staff_id === staffId)
      || state.rosterData?.allUnitStaff?.find(x => x.staff_id === staffId);
    if (!staffItem) return;
    const linkedAuth = (state.adminUsersList || []).find(u => u.staff_id === staffId) || null;
    openUnifiedStaffAccountModal({ staff: staffItem, authUser: linkedAuth });
  }

  // ==================== ASSIGN POOL STAFF TO WARD MODAL ====================
  async function openAssignUnitStaffModal() {
    if (!deps) return;
    const state = getState();
    if (!state.currentUnitId) {
      deps.showToast('กรุณาสร้างหรือเลือกหอผู้ป่วยก่อนครับ', 'warning');
      return;
    }
    const modal = document.getElementById('modal-assign-unit-staff');
    if (!modal) return;
    try {
      const res = await deps.api(`/api/units/${encodeURIComponent(state.currentUnitId)}/staff`);
      state.assignPoolStaff = res.poolStaff || [];
      state.assignSelectedIds = new Set(res.assignedStaffIds || []);
      const titleEl = document.getElementById('assign-unit-modal-title');
      if (titleEl) {
        titleEl.textContent = `เลือกพยาบาลเข้า ${res.unit?.unit_name || state.currentUnitId}`;
      }
      const searchEl = document.getElementById('assign-staff-search');
      if (searchEl) searchEl.value = '';
      renderAssignStaffChecklist();
      modal.style.display = 'flex';
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  function updateAssignSelectedCount() {
    const state = getState();
    const el = document.getElementById('assign-selected-count');
    if (el) el.textContent = `เลือกแล้ว ${state.assignSelectedIds?.size || 0} คน`;
  }

  function renderAssignStaffChecklist() {
    const state = getState();
    const listEl = document.getElementById('assign-staff-list');
    if (!listEl) return;
    const pool = state.assignPoolStaff || [];
    const query = String(document.getElementById('assign-staff-search')?.value || '').trim().toLowerCase();
    const unitNameMap = {};
    for (const unitItem of (state.units || [])) unitNameMap[unitItem.unit_id] = unitItem.unit_name;

    const filtered = pool.filter(staffItem => {
      if (!query) return true;
      return (
        String(staffItem.full_name || '').toLowerCase().includes(query) ||
        String(staffItem.staff_id || '').toLowerCase().includes(query) ||
        String(staffItem.employee_code || '').toLowerCase().includes(query) ||
        String(staffItem.staff_type || '').toLowerCase().includes(query)
      );
    });

    if (filtered.length === 0) {
      listEl.innerHTML = `<div style="text-align:center; color:#64748b; padding:24px;">ยังไม่มีรายชื่อพยาบาลในทะเบียนกลาง (สามารถเพิ่มได้ที่ปุ่ม "+ เพิ่มพยาบาล RN / ผู้ช่วย PN" หรือในเมนูจัดการบัญชีผู้ใช้งาน)</div>`;
      updateAssignSelectedCount();
      return;
    }

    listEl.innerHTML = filtered.map(staffItem => {
      const isChecked = state.assignSelectedIds?.has(staffItem.staff_id);
      const otherUnits = (staffItem.assigned_units || [])
        .filter(uid => uid !== state.currentUnitId)
        .map(uid => unitNameMap[uid] || uid);
      const isLockedOther = otherUnits.length > 0 && !isChecked;
      const otherBadge = isLockedOther
        ? `<span class="assign-other-unit is-locked">อยู่แผนก: ${esc(otherUnits.join(', '))} (เลือกซ้ำไม่ได้)</span>`
        : (isChecked
          ? `<span class="assign-in-current">ประจำแผนกนี้</span>`
          : `<span class="assign-pool-free">ว่าง (เลือกได้)</span>`);
      return `
        <label class="assign-staff-item ${isChecked ? 'is-selected' : ''} ${isLockedOther ? 'is-locked-other' : ''}" ${isLockedOther ? `title="ประจำอยู่ที่แผนก ${esc(otherUnits.join(', '))} อยู่แล้ว กรุณานำออกจากแผนกเดิมก่อน"` : ''}>
          <input type="checkbox" value="${esc(staffItem.staff_id)}" ${isChecked ? 'checked' : ''} ${isLockedOther ? 'disabled' : ''} onchange="window.onToggleAssignStaff(this)" />
          <span class="role-tag ${staffItem.staff_type === 'RN' ? 'rn' : 'pn'}">${esc(staffItem.staff_type)}</span>
          <span class="assign-staff-meta">
            <strong>${esc(staffItem.full_name)}</strong>
            <small>${esc(staffItem.employee_code || staffItem.staff_id)} • ${esc(window.SmartNurseUI?.getClinicalLadderShortLabel?.(staffItem.clinical_ladder) || staffItem.clinical_ladder)}</small>
          </span>
          ${otherBadge}
        </label>
      `;
    }).join('');
    updateAssignSelectedCount();
  }

  function onToggleAssignStaff(checkbox) {
    const state = getState();
    if (!state.assignSelectedIds) state.assignSelectedIds = new Set();
    if (checkbox.checked) state.assignSelectedIds.add(checkbox.value);
    else state.assignSelectedIds.delete(checkbox.value);
    checkbox.closest('.assign-staff-item')?.classList.toggle('is-selected', checkbox.checked);
    updateAssignSelectedCount();
  }

  // ==================== PROFILE, ADMIN ACCOUNTS & HORIZON MASTER POLICY ====================
  async function openMyProfileModal() {
    if (!deps) return;
    const state = getState();
    try {
      const meRes = await deps.api('/api/auth/me');
      const meUser = meRes?.user || state.currentUser;
      if (!meUser) {
        deps.showToast('ไม่พบข้อมูลผู้ใช้งานที่กำลังเข้าสู่ระบบ', 'error');
        return;
      }
      state.currentUser = meUser;
      deps.renderLoggedInUserBadge?.();

      let linkedStaff = meUser.staff_id
        ? (state.rosterData?.allPoolStaff?.find(x => x.staff_id === meUser.staff_id)
          || state.rosterData?.allUnitStaff?.find(x => x.staff_id === meUser.staff_id)
          || null)
        : null;
      if (meUser.staff_id && !linkedStaff) {
        try {
          const res = await deps.api('/api/staff');
          linkedStaff = (res.data || []).find(x => x.staff_id === meUser.staff_id) || null;
        } catch (err) {
          console.warn('[Profile] โหลดข้อมูลบุคลากรเชื่อมโยงไม่สำเร็จ:', err?.message || err);
        }
      }
      openUnifiedStaffAccountModal({ staff: linkedStaff, authUser: meUser, isSelfProfile: true });
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  async function openEditAdminUser(authId) {
    if (!deps) return;
    const state = getState();
    const userObj = (state.adminUsersList || []).find(x => x.auth_id === authId);
    if (!userObj) return;
    if (userObj.rbac_role === 'SUPER_ADMIN' && state.currentUser?.rbac_role !== 'SUPER_ADMIN') {
      deps.showToast('เฉพาะ SUPER_ADMIN เท่านั้นที่แก้ไขบัญชีนี้ได้', 'error');
      return;
    }
    let linkedStaff = userObj.staff_id
      ? (state.rosterData?.allPoolStaff?.find(x => x.staff_id === userObj.staff_id)
        || state.rosterData?.allUnitStaff?.find(x => x.staff_id === userObj.staff_id)
        || null)
      : null;
    if (userObj.staff_id && !linkedStaff) {
      try {
        const res = await deps.api('/api/staff');
        linkedStaff = (res.data || []).find(x => x.staff_id === userObj.staff_id) || null;
      } catch (err) {
        console.warn('[AdminUser] โหลดข้อมูลบุคลากรเชื่อมโยงไม่สำเร็จ:', err?.message || err);
      }
    }
    openUnifiedStaffAccountModal({ staff: linkedStaff, authUser: userObj });
  }

  function updateHorizonSettingsPreview() {
    const state = getState();
    const enabledEl = document.getElementById('set-horizon-enabled');
    const maxMonthsEl = document.getElementById('set-max-months');
    const openDayEl = document.getElementById('set-open-day');
    const openHourEl = document.getElementById('set-open-hour');
    const fieldsWrap = document.getElementById('horizon-settings-fields');
    if (!enabledEl || !maxMonthsEl || !openDayEl || !openHourEl) return;

    const isAdmin = Boolean(window.SmartNurseUI?.isAdminRole?.(state.currentUser));
    const isEnabled = Boolean(enabledEl.checked);

    enabledEl.disabled = !isAdmin;
    maxMonthsEl.disabled = !isAdmin || !isEnabled;
    openDayEl.disabled = !isAdmin || !isEnabled;
    openHourEl.disabled = !isAdmin || !isEnabled;
    if (fieldsWrap) fieldsWrap.classList.toggle('is-disabled', !isEnabled);
  }

  async function saveHorizonPolicySettings(scope = 'ALL') {
    if (!deps) return;
    const state = getState();
    if (!window.SmartNurseUI?.isAdminRole?.(state.currentUser)) {
      throw new Error('เฉพาะผู้ดูแลระบบ (ADMIN / SUPER_ADMIN) เท่านั้นที่แก้ไขกติกากลางได้');
    }
    const normalizedScope = String(scope || 'ALL').toUpperCase();
    const limitEnabled = Boolean(document.getElementById('set-horizon-enabled')?.checked);
    const maxMonths = Math.max(1, Math.min(12, Number(document.getElementById('set-max-months')?.value || 2)));
    const openDay = Math.max(1, Math.min(28, Number(document.getElementById('set-open-day')?.value || 1)));
    const openHour = Math.max(0, Math.min(23, Number(document.getElementById('set-open-hour')?.value ?? 8)));

    const countedLadders = Array.from(document.querySelectorAll('#headcount-ladder-checkboxes input[data-hc-ladder]:checked'))
      .map(el => el.getAttribute('data-hc-ladder'))
      .filter(Boolean);

    const payload = {};
    if (normalizedScope === 'ALL' || normalizedScope === 'HORIZON') {
      payload.advance_booking_limit_enabled = limitEnabled;
      payload.advance_booking_max_months = maxMonths;
      payload.booking_open_day = openDay;
      payload.booking_open_hour = openHour;
    }
    if (normalizedScope === 'ALL' || normalizedScope === 'HEADCOUNT') {
      payload.shift_headcount_policy = {
        counted_ladders: countedLadders,
        auto_fill_non_headcount: 'SKIP'
      };
    }

    await deps.api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });

    const boot = await deps.api('/api/bootstrap');
    syncRuntimePolicy(boot);
    state.advanceBookingLimitEnabled = boot.advanceBookingLimitEnabled !== false;
    state.maxAdvanceMonths = Number(boot.maxAdvanceMonths || maxMonths);
    state.bookingOpenDay = Number(boot.bookingOpenDay || openDay);
    state.maxAllowedMonth = boot.maxAllowedMonth || '';
    state.bookingOpenTime = boot.bookingOpenTime || `${String(openHour).padStart(2, '0')}:00`;
    state.isWaitingFor0800OnDay1 = Boolean(boot.isWaitingFor0800OnDay1);
    state.nextUnlockMonth = boot.nextUnlockMonth || '';
    state.nextUnlockDate = boot.nextUnlockDate || '';
    state.nextUnlockAtThai = boot.nextUnlockAtThai || '';

    deps.applyAdvanceHorizonBounds?.();
    deps.updateRulesPopoverMonthlyHours?.();
    updateHorizonSettingsPreview();
    if (state.currentUnitId) await deps.refreshAllCurrentUnitViews?.();
  }

  async function loadHorizonPolicyCard() {
    if (!deps) return;
    const state = getState();
    const isAdmin = Boolean(window.SmartNurseUI?.isAdminRole?.(state.currentUser));
    let enabled = state.advanceBookingLimitEnabled !== false;
    let maxMonths = Number(state.maxAdvanceMonths || 2);
    let openDay = Number(state.bookingOpenDay || 1);
    let openHour = Number(String(state.bookingOpenTime || '08:00').split(':')[0]);
    if (!Number.isFinite(openHour)) openHour = 8;

    let headcountPol = null;
    try {
      if (isAdmin) {
        const settingsRes = await deps.api('/api/settings');
        const cfg = settingsRes?.data || {};
        enabled = cfg.advance_booking_limit_enabled !== '0' && cfg.advance_booking_limit_enabled !== false;
        maxMonths = Number(cfg.advance_booking_max_months || maxMonths);
        openDay = Number(cfg.booking_open_day || openDay);
        if (cfg.booking_open_hour !== undefined && cfg.booking_open_hour !== null) {
          openHour = Number(cfg.booking_open_hour);
        }
        headcountPol = cfg.shift_headcount_policy || settingsRes?.policy?.shiftHeadcountPolicy || null;
      } else {
        const polRes = await deps.api('/api/policy');
        const pol = polRes?.policy || {};
        enabled = pol.advanceBookingLimitEnabled !== false;
        maxMonths = Number(pol.advanceBookingMaxMonths || maxMonths);
        openDay = Number(pol.bookingOpenDay || openDay);
        if (pol.bookingOpenHour !== undefined && pol.bookingOpenHour !== null) {
          openHour = Number(pol.bookingOpenHour);
        }
        headcountPol = pol.shiftHeadcountPolicy || null;
      }
    } catch (err) {
      // fallback to current runtime state
    }

    const enabledEl = document.getElementById('set-horizon-enabled');
    const maxMonthsEl = document.getElementById('set-max-months');
    const openDayEl = document.getElementById('set-open-day');
    const openHourEl = document.getElementById('set-open-hour');
    if (enabledEl) enabledEl.checked = enabled;
    if (maxMonthsEl) maxMonthsEl.value = String(maxMonths);
    if (openDayEl) openDayEl.value = String(openDay);
    if (openHourEl) openHourEl.value = String(openHour);

    if (headcountPol && Array.isArray(headcountPol.counted_ladders)) {
      const allowedSet = new Set(headcountPol.counted_ladders.map(x => String(x || '').toUpperCase()));
      document.querySelectorAll('#headcount-ladder-checkboxes input[data-hc-ladder]').forEach(cb => {
        cb.checked = allowedSet.has(String(cb.getAttribute('data-hc-ladder') || '').toUpperCase());
        cb.disabled = !isAdmin;
      });
    } else {
      document.querySelectorAll('#headcount-ladder-checkboxes input[data-hc-ladder]').forEach(cb => {
        cb.disabled = !isAdmin;
      });
    }
    document.querySelectorAll('#card-horizon-master-policy [data-sec-admin-only], #card-shift-headcount-policy [data-sec-admin-only]').forEach(row => {
      row.style.display = isAdmin ? '' : 'none';
    });
    updateHeadcountPolicyWarning();

    updateHorizonSettingsPreview();
  }

  function updateHeadcountPolicyWarning() {
    const warnEl = document.getElementById('headcount-policy-warn');
    if (!warnEl) return;
    const checked = new Set(
      Array.from(document.querySelectorAll('#headcount-ladder-checkboxes input[data-hc-ladder]:checked'))
        .map(el => String(el.getAttribute('data-hc-ladder') || '').toUpperCase())
    );
    const hasRn = checked.has('HEAD') || checked.has('SR_RN') || checked.has('RN') || checked.has('NEW_RN');
    const hasPn = checked.has('SR_PN') || checked.has('PN') || checked.has('NEW_PN');
    const msgs = [];
    if (!hasRn) msgs.push('ยังไม่ได้ติ๊กระดับฝั่ง RN เลย (ยอดกะ RN จะเป็น 0 และข้าม RN ทุกคนออกจาก Auto-Fill)');
    if (!hasPn) msgs.push('ยังไม่ได้ติ๊กระดับฝั่ง PN เลย (ยอดกะ PN จะเป็น 0 และข้าม PN ทุกคนออกจาก Auto-Fill)');
    if (msgs.length > 0) {
      warnEl.textContent = `⚠️ ${msgs.join(' • ')}`;
      warnEl.style.display = 'block';
    } else {
      warnEl.textContent = '';
      warnEl.style.display = 'none';
    }
  }

  async function openAdminAccountsModal() {
    if (!deps) return;
    const state = getState();
    if (!window.SmartNurseUI?.isAdminRole?.(state.currentUser)) {
      deps.showToast('เฉพาะ Admin / Super Admin เท่านั้นที่เปิดตั้งค่าระบบได้', 'error');
      return;
    }
    try {
      const [settingsRes, usersRes] = await Promise.all([
        deps.api('/api/settings'),
        deps.api('/api/auth/users')
      ]);
      const cfg = settingsRes?.data || {};
      const hospEl = document.getElementById('set-hospital-name');
      const pinEl = document.getElementById('set-master-pin');

      if (hospEl) hospEl.value = cfg.hospital_name || state.hospitalName || '';
      if (pinEl) pinEl.value = '';

      renderAdminUsersTable(usersRes?.data || []);
      const modal = document.getElementById('modal-admin-accounts');
      if (modal) modal.style.display = 'flex';
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  function renderAdminUsersTable(users) {
    const state = getState();
    state.adminUsersList = users || [];
    const tbody = document.getElementById('admin-users-tbody');
    if (!tbody) return;
    if (!users || users.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="text-center" style="color:#94a3b8; padding:16px;">ยังไม่มีบัญชีผู้ใช้งาน</td></tr>`;
      return;
    }
    const isSuperAdmin = state.currentUser?.rbac_role === 'SUPER_ADMIN';
    tbody.innerHTML = users.map(userObj => {
      let lastTxt = '-';
      if (userObj.last_login_at) {
        const dt = new Date(userObj.last_login_at);
        if (!Number.isNaN(dt.getTime())) {
          const dPart = dt.toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', day: '2-digit', month: '2-digit', year: 'numeric' });
          const tPart = dt.toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
          lastTxt = `${dPart} ${tPart}`;
        } else {
          lastTxt = formatDateTimeDMY(userObj.last_login_at);
        }
      }
      const roleTagCls = (userObj.rbac_role === 'SUPER_ADMIN' || userObj.rbac_role === 'ADMIN' || userObj.rbac_role === 'RN')
        ? 'rn'
        : ((userObj.rbac_role === 'HEAD_NURSE' || userObj.rbac_role === 'PN') ? 'pn' : '');
      const isSelf = Boolean(state.currentUser?.auth_id && state.currentUser.auth_id === userObj.auth_id);
      const unlockBtn = userObj.is_locked
        ? `<button type="button" class="btn btn-danger btn-xs" onclick="window.unlockAuthUser('${esc(userObj.auth_id)}')">ปลดล็อก (${userObj.failed_attempts})</button>`
        : '';
      let activeControl = '';
      if (isSuperAdmin) {
        if (isSelf) {
          activeControl = `<button type="button" class="user-status-toggle is-active" disabled title="บัญชีของคุณ (กำลังใช้งานอยู่)"><span class="status-dot"></span>Active</button>`;
        } else if (userObj.is_active) {
          activeControl = `<button type="button" class="user-status-toggle is-active" onclick="window.toggleAuthUserStatus('${esc(userObj.auth_id)}', false)" title="คลิกเพื่อปิดการใช้งาน (Inactive)"><span class="status-dot"></span>Active</button>`;
        } else {
          activeControl = `<button type="button" class="user-status-toggle is-inactive" onclick="window.toggleAuthUserStatus('${esc(userObj.auth_id)}', true)" title="คลิกเพื่อเปิดการใช้งาน (Active)"><span class="status-dot"></span>Inactive</button>`;
        }
      } else if (!userObj.is_locked) {
        activeControl = userObj.is_active
          ? `<span class="user-status-badge is-active"><span class="status-dot"></span>Active</span>`
          : `<span class="user-status-badge is-inactive"><span class="status-dot"></span>Inactive</span>`;
      }
      const statusHtml = `<div class="user-status-actions">${unlockBtn}${activeControl}</div>`;
      const canEdit = isSuperAdmin || userObj.rbac_role !== 'SUPER_ADMIN';
      const editBtnHtml = canEdit
        ? `<button type="button" class="btn btn-sm btn-float-blue" onclick="window.openEditAdminUser('${esc(userObj.auth_id)}')">แก้ไข</button>`
        : `<button type="button" class="btn btn-sm btn-outline" disabled title="เฉพาะ SUPER_ADMIN เท่านั้นที่แก้ไขได้">แก้ไข</button>`;
      return `
        <tr>
          <td><strong>${esc(userObj.display_name)}</strong></td>
          <td><code>${esc(userObj.username)}</code></td>
          <td><span class="role-tag ${roleTagCls}">${esc(userObj.rbac_role)}</span></td>
          <td style="font-size:12.5px;">${esc(lastTxt)}</td>
          <td class="text-center">${statusHtml}</td>
          <td class="text-center">${editBtnHtml}</td>
        </tr>
      `;
    }).join('');
  }

  async function toggleAuthUserStatus(authId, nextActive) {
    if (!deps) return;
    const state = getState();
    try {
      const res = await deps.api(`/api/auth/users/${encodeURIComponent(authId)}/status`, {
        method: 'POST',
        body: JSON.stringify({ is_active: Boolean(nextActive) })
      });
      const usersRes = await deps.api('/api/auth/users');
      renderAdminUsersTable(usersRes.data || []);
      if (state.currentUnitId) await deps.refreshAllCurrentUnitViews?.();
      const uName = res.data?.username || authId;
      deps.showToast(
        nextActive ? `เปิดใช้งานบัญชี ${uName} (Active) แล้ว` : `ปิดใช้งานบัญชี ${uName} (Inactive) แล้ว`,
        nextActive ? 'success' : 'warning'
      );
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  async function unlockAuthUser(authId) {
    if (!deps) return;
    try {
      await deps.api(`/api/auth/users/${encodeURIComponent(authId)}/unlock`, { method: 'POST', body: JSON.stringify({}) });
      const usersRes = await deps.api('/api/auth/users');
      renderAdminUsersTable(usersRes.data || []);
      deps.showToast('ปลดล็อกบัญชีผู้ใช้งานเรียบร้อยแล้ว', 'success');
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  // ==================== STAFF IMPORT / EXPORT & TEMPLATE ====================
  async function downloadAuthenticatedFile(url, fallbackFilename) {
    if (!deps) return;
    try {
      const headers = {};
      const tok = window.SmartNurseAuth?.getToken?.() || '';
      if (tok) headers.Authorization = `Bearer ${tok}`;
      const res = await fetch(url, { credentials: 'same-origin', headers });
      if (!res.ok) {
        let msg = `ดาวน์โหลดไม่สำเร็จ (${res.status})`;
        try {
          const j = await res.json();
          if (j?.message) msg = j.message;
        } catch (e) { /* ignore */ }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const utf8Match = disp.match(/filename\*=UTF-8''([^;]+)/i);
      const asciiMatch = disp.match(/filename="([^"]+)"/i);
      const filename = utf8Match
        ? decodeURIComponent(utf8Match[1])
        : (asciiMatch ? asciiMatch[1] : fallbackFilename);
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
      deps.showToast(`ดาวน์โหลด ${filename} เรียบร้อยแล้ว`, 'success');
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  function downloadStaffTemplate(format = 'xlsx') {
    const ext = format === 'csv' ? 'csv' : 'xlsx';
    downloadAuthenticatedFile(`/api/staff/template?format=${ext}`, `SmartNurse_Staff_Template.${ext}`);
  }

  function downloadStaffExport({ scope = 'all', format = 'xlsx' } = {}) {
    const state = getState();
    const ext = format === 'csv' ? 'csv' : 'xlsx';
    const unitParam = scope === 'unit' && state.currentUnitId
      ? `&unitId=${encodeURIComponent(state.currentUnitId)}`
      : '';
    downloadAuthenticatedFile(`/api/staff/export?format=${ext}${unitParam}`, `SmartNurse_Staff_Export.${ext}`);
  }

  function openStaffImportModal() {
    const state = getState();
    const modal = document.getElementById('modal-staff-import');
    if (!modal) return;
    staffImportState = { filename: '', fileBase64: '', lastPreview: null };

    const fileInp = document.getElementById('input-staff-import-file');
    if (fileInp) fileInp.value = '';
    const fbSel = document.getElementById('select-staff-import-fallback-unit');
    if (fbSel) {
      const units = state.units || [];
      fbSel.innerHTML = `<option value="">— ใช้แผนกจากไฟล์เท่านั้น (ไม่ใช้สำรอง) —</option>`
        + units.map(u => `<option value="${esc(u.unit_id)}" ${u.unit_id === state.currentUnitId ? 'selected' : ''}>${esc(u.unit_code || u.unit_id)} — ${esc(u.unit_name)}</option>`).join('');
    }
    const prevWrap = document.getElementById('staff-import-preview-wrap');
    if (prevWrap) prevWrap.style.display = 'none';
    const prevBtn = document.getElementById('btn-staff-import-preview');
    if (prevBtn) prevBtn.disabled = true;
    const commitBtn = document.getElementById('btn-staff-import-commit');
    if (commitBtn) {
      commitBtn.disabled = true;
      commitBtn.textContent = 'ยืนยันนำเข้าข้อมูลบุคลากร';
    }
    const hint = document.getElementById('staff-import-file-hint');
    if (hint) hint.textContent = 'กรุณาเลือกไฟล์ .xlsx หรือ .csv จากนั้นกด "ตรวจสอบไฟล์" เพื่อดูตัวอย่างก่อนบันทึก';
    modal.style.display = 'flex';
  }

  function closeStaffImportModal() {
    const modal = document.getElementById('modal-staff-import');
    if (modal) modal.style.display = 'none';
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        resolve(res.includes(',') ? res.split(',').pop() : res);
      };
      reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ที่เลือกได้'));
      reader.readAsDataURL(file);
    });
  }

  function renderStaffImportPreview(preview) {
    const wrap = document.getElementById('staff-import-preview-wrap');
    const kpiEl = document.getElementById('staff-import-kpi-strip');
    const tbody = document.getElementById('staff-import-preview-tbody');
    const commitBtn = document.getElementById('btn-staff-import-commit');
    if (!wrap || !kpiEl || !tbody) return;

    const s = preview.summary || {};
    kpiEl.innerHTML = `
      <div class="staff-import-kpi-card"><span>ทั้งหมดในไฟล์</span><strong>${s.total || 0}</strong></div>
      <div class="staff-import-kpi-card is-create"><span>เพิ่มใหม่ (CREATE)</span><strong>${s.create || 0}</strong></div>
      <div class="staff-import-kpi-card is-update"><span>อัปเดต (UPDATE)</span><strong>${s.update || 0}</strong></div>
      <div class="staff-import-kpi-card is-skip"><span>ข้าม (SKIP)</span><strong>${s.skip || 0}</strong></div>
      <div class="staff-import-kpi-card is-error"><span>ข้อผิดพลาด (ERROR)</span><strong>${s.error || 0}</strong></div>
    `;

    const actionLabels = { CREATE: 'เพิ่มใหม่', UPDATE: 'อัปเดต', SKIP: 'ข้าม', ERROR: 'ผิดพลาด' };
    tbody.innerHTML = (preview.items || []).map(item => {
      const notes = [
        ...(item.errors || []).map(e => `<div style="color:#dc2626; font-weight:600;">• ${esc(e)}</div>`),
        ...(item.warnings || []).map(w => `<div style="color:#b45309;">• ${esc(w)}</div>`)
      ].join('') || '<span style="color:#15803d;">พร้อมนำเข้า</span>';
      return `
        <tr>
          <td class="text-center">${item.rowNumber}</td>
          <td class="text-center"><span class="staff-import-badge ${esc(item.action)}">${esc(actionLabels[item.action] || item.action)}</span></td>
          <td>${esc(item.employeeCode)}</td>
          <td><strong>${esc(item.displayName)}</strong></td>
          <td class="text-center">${esc(item.staffType)}</td>
          <td>${esc(item.unitName)}</td>
          <td class="text-center">${esc(item.rbacRole)}</td>
          <td>${notes}</td>
        </tr>
      `;
    }).join('');

    wrap.style.display = 'block';
    if (commitBtn) {
      const ready = Number(s.readyToCommit || 0);
      commitBtn.disabled = ready <= 0;
      commitBtn.textContent = ready > 0
        ? `ยืนยันนำเข้าข้อมูลบุคลากร (${ready} รายการ)`
        : 'ไม่มีรายการที่พร้อมนำเข้า';
    }
  }

  async function runStaffImportPreview() {
    if (!deps || !staffImportState.fileBase64) return;
    const btn = document.getElementById('btn-staff-import-preview');
    if (btn) btn.disabled = true;
    try {
      const res = await deps.api('/api/staff/import/preview', {
        method: 'POST',
        body: JSON.stringify({
          filename: staffImportState.filename,
          fileBase64: staffImportState.fileBase64,
          mode: document.getElementById('select-staff-import-mode')?.value || 'UPSERT',
          fallbackUnitId: document.getElementById('select-staff-import-fallback-unit')?.value || '',
          defaultPin: document.getElementById('input-staff-import-default-pin')?.value?.trim() || ''
        })
      });
      staffImportState.lastPreview = res.preview;
      renderStaffImportPreview(res.preview);
      deps.showToast(`ตรวจสอบไฟล์เสร็จสิ้น: พร้อมนำเข้า ${res.preview.summary.readyToCommit} / ${res.preview.summary.total} รายการ`, 'info');
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    } finally {
      if (btn) btn.disabled = !staffImportState.fileBase64;
    }
  }

  async function runStaffImportCommit() {
    if (!deps || !staffImportState.fileBase64) return;
    const btn = document.getElementById('btn-staff-import-commit');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'กำลังนำเข้าข้อมูล...';
    }
    try {
      const res = await deps.api('/api/staff/import/commit', {
        method: 'POST',
        body: JSON.stringify({
          filename: staffImportState.filename,
          fileBase64: staffImportState.fileBase64,
          mode: document.getElementById('select-staff-import-mode')?.value || 'UPSERT',
          fallbackUnitId: document.getElementById('select-staff-import-fallback-unit')?.value || '',
          defaultPin: document.getElementById('input-staff-import-default-pin')?.value?.trim() || ''
        })
      });
      const r = res.result || {};
      closeStaffImportModal();
      deps.showToast(`นำเข้าบุคลากรสำเร็จ: เพิ่มใหม่ ${r.createdCount || 0} คน • อัปเดต ${r.updatedCount || 0} คน${r.skippedCount ? ` • ข้าม ${r.skippedCount} คน` : ''}`, 'success');
      await deps.refreshAllCurrentUnitViews?.();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'ยืนยันนำเข้าข้อมูลบุคลากร';
      }
    }
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    const staffFilterWrap = document.getElementById('staff-type-filter-group');
    const staffFilterToggleBtn = document.getElementById('btn-staff-filter-toggle');
    const closeStaffFilterMenu = () => {
      if (!staffFilterWrap) return;
      staffFilterWrap.classList.remove('open');
      if (staffFilterToggleBtn) staffFilterToggleBtn.setAttribute('aria-expanded', 'false');
    };

    if (staffFilterToggleBtn && staffFilterWrap) {
      staffFilterToggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !staffFilterWrap.classList.contains('open');
        staffFilterWrap.classList.toggle('open', willOpen);
        staffFilterToggleBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });
      document.addEventListener('click', (e) => {
        if (!staffFilterWrap.contains(e.target)) closeStaffFilterMenu();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeStaffFilterMenu();
      });
    }

    document.querySelectorAll('[data-staff-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        const state = getState();
        state.staffTypeFilter = btn.dataset.staffFilter || 'ALL';
        syncStaffFilterTriggerUi();
        closeStaffFilterMenu();
        renderStaffPayrollTable();
      });
    });

    const staffSearchInput = document.getElementById('staff-directory-search');
    const staffSearchClearBtn = document.getElementById('btn-clear-staff-search');
    if (staffSearchInput) {
      const syncStaffSearch = () => {
        const state = getState();
        state.staffSearchQuery = staffSearchInput.value || '';
        if (staffSearchClearBtn) staffSearchClearBtn.hidden = !state.staffSearchQuery.trim();
        renderStaffPayrollTable();
      };
      staffSearchInput.addEventListener('input', syncStaffSearch);
      staffSearchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && staffSearchInput.value) {
          staffSearchInput.value = '';
          syncStaffSearch();
        }
      });
      if (staffSearchClearBtn) {
        staffSearchClearBtn.addEventListener('click', () => {
          staffSearchInput.value = '';
          syncStaffSearch();
          staffSearchInput.focus();
        });
      }
    }

    const COMP_GUIDE_COLLAPSE_KEY = 'snr_comp_formula_guide_collapsed';
    function applyCompGuideCollapseState(isCollapsed) {
      const card = document.getElementById('comp-formula-guide-card');
      const btn = document.getElementById('btn-toggle-comp-guide');
      if (!card || !btn) return;
      card.classList.toggle('is-collapsed', Boolean(isCollapsed));
      btn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      btn.title = isCollapsed ? 'ขยายคำอธิบายสูตรการคำนวณค่าตอบแทน' : 'ย่อคำอธิบายสูตรการคำนวณค่าตอบแทน';
    }
    applyCompGuideCollapseState(localStorage.getItem(COMP_GUIDE_COLLAPSE_KEY) === '1');
    document.getElementById('btn-toggle-comp-guide')?.addEventListener('click', () => {
      const card = document.getElementById('comp-formula-guide-card');
      const nextCollapsed = !card?.classList.contains('is-collapsed');
      localStorage.setItem(COMP_GUIDE_COLLAPSE_KEY, nextCollapsed ? '1' : '0');
      applyCompGuideCollapseState(nextCollapsed);
    });

    const adjustWholeUnitQuota = async (delta) => {
      if (!deps) return;
      const state = getState();
      const targetRuleUnitId = state.ruleSelectedUnitId || state.currentUnitId;
      try {
        const res = await deps.api('/api/quotas/adjust', {
          method: 'POST',
          body: JSON.stringify({
            unit_id: targetRuleUnitId,
            month: state.currentMonth,
            apply_all_staff: true,
            delta
          })
        });
        if (targetRuleUnitId === state.currentUnitId) {
          state.rosterData = res;
          deps.renderTopKpis?.();
          deps.renderSafetyBanner?.();
          deps.renderRosterMatrix?.();
        }
        await deps.refreshAllCurrentUnitViews?.();
        deps.showToast(`ปรับโควตาวันหยุดของบุคลากรทุกคนประจำเดือน ${state.currentMonth} (${delta > 0 ? `+${delta}` : delta} วัน) เรียบร้อย`, 'success');
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    };
    document.getElementById('btn-unit-quota-minus')?.addEventListener('click', () => adjustWholeUnitQuota(-1));
    document.getElementById('btn-unit-quota-plus')?.addEventListener('click', () => adjustWholeUnitQuota(1));
    document.getElementById('btn-unit-quota-sync')?.addEventListener('click', () => {
      const state = getState();
      const targetRuleUnitId = state.ruleSelectedUnitId || state.currentUnitId;
      window.syncUnitOffQuotaFromShifts?.(targetRuleUnitId);
    });
    document.getElementById('btn-goto-comp-master')?.addEventListener('click', () => {
      deps?.switchMainTab?.('shift-master');
      setTimeout(() => {
        document.getElementById('card-compensation-master')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    });

    // Multi-Select Dropdown + Tag Chips (#st-skills-multiselect)
    const skillsWrap = document.getElementById('st-skills-multiselect');
    const skillsControl = document.getElementById('st-skills-control');
    const skillsDropdown = document.getElementById('st-skills-dropdown');
    const skillsSearch = document.getElementById('st-skills-search');
    const skillsOptions = document.getElementById('st-skills-options');
    const skillsClearBtn = document.getElementById('st-skills-clear-all');
    const skillsDoneBtn = document.getElementById('st-skills-done-btn');

    if (skillsControl) {
      skillsControl.addEventListener('click', (e) => {
        const removeBtn = e.target.closest('[data-remove-skill]');
        if (removeBtn) {
          e.stopPropagation();
          toggleSkillSelection(removeBtn.dataset.removeSkill, false);
          return;
        }
        const isOpen = skillsDropdown && skillsDropdown.style.display !== 'none';
        if (isOpen) closeSkillsDropdown();
        else openSkillsDropdown();
      });
      skillsControl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if (e.target.closest('[data-remove-skill]')) return;
          e.preventDefault();
          const isOpen = skillsDropdown && skillsDropdown.style.display !== 'none';
          if (isOpen) closeSkillsDropdown();
          else openSkillsDropdown();
        } else if (e.key === 'Escape') {
          closeSkillsDropdown();
        }
      });
    }

    if (skillsSearch) {
      skillsSearch.addEventListener('input', () => {
        renderSkillsMultiSelect();
      });
      skillsSearch.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const q = skillsSearch.value.trim();
          if (q) addOrSelectSkillTag(q);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeSkillsDropdown();
        }
      });
    }

    if (skillsOptions) {
      skillsOptions.addEventListener('change', (e) => {
        const chk = e.target.closest('input[data-skill-opt]');
        if (!chk) return;
        toggleSkillSelection(chk.dataset.skillOpt, chk.checked);
      });
      skillsOptions.addEventListener('click', (e) => {
        const addBtn = e.target.closest('[data-add-custom-skill]');
        if (!addBtn) return;
        e.stopPropagation();
        addOrSelectSkillTag(addBtn.dataset.addCustomSkill);
      });
    }

    if (skillsClearBtn) {
      skillsClearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const state = getState();
        state.selectedStaffSkills = [];
        renderSkillsMultiSelect();
      });
    }

    if (skillsDoneBtn) {
      skillsDoneBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeSkillsDropdown();
      });
    }

    document.addEventListener('click', (e) => {
      if (skillsWrap && skillsDropdown && skillsDropdown.style.display !== 'none') {
        if (!skillsWrap.contains(e.target)) {
          closeSkillsDropdown();
        }
      }
    });

    document.getElementById('st-type')?.addEventListener('change', toggleRnLicenseVisibility);
    document.getElementById('st-primary-unit')?.addEventListener('change', syncPrimaryUnitTransferHint);
    document.getElementById('st-rbac-role')?.addEventListener('change', () => syncUnifiedStaffModalUi(true));
    document.getElementById('btn-st-status-toggle')?.addEventListener('click', () => {
      const btn = document.getElementById('btn-st-status-toggle');
      if (btn?.disabled) return;
      const curActive = document.getElementById('st-is-active')?.value !== 'false';
      setUnifiedStaffStatusToggle(!curActive);
    });
    document.getElementById('btn-open-add-staff')?.addEventListener('click', () => {
      openUnifiedStaffAccountModal({ defaultRole: 'RN' });
    });
    document.getElementById('btn-open-staff-import')?.addEventListener('click', openStaffImportModal);
    document.getElementById('btn-close-staff-import')?.addEventListener('click', closeStaffImportModal);
    document.getElementById('btn-cancel-staff-import')?.addEventListener('click', closeStaffImportModal);
    document.getElementById('btn-modal-staff-tpl-xlsx')?.addEventListener('click', () => downloadStaffTemplate('xlsx'));
    document.getElementById('btn-modal-staff-tpl-csv')?.addEventListener('click', () => downloadStaffTemplate('csv'));
    document.getElementById('btn-modal-staff-exp-unit')?.addEventListener('click', () => downloadStaffExport({ scope: 'unit', format: 'xlsx' }));
    document.getElementById('btn-modal-staff-exp-all')?.addEventListener('click', () => downloadStaffExport({ scope: 'all', format: 'xlsx' }));
    document.getElementById('input-staff-import-file')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      const prevBtn = document.getElementById('btn-staff-import-preview');
      const hint = document.getElementById('staff-import-file-hint');
      if (!file) {
        staffImportState = { filename: '', fileBase64: '', lastPreview: null };
        if (prevBtn) prevBtn.disabled = true;
        if (hint) hint.textContent = 'กรุณาเลือกไฟล์ .xlsx หรือ .csv';
        return;
      }
      try {
        const b64 = await readFileAsBase64(file);
        staffImportState = { filename: file.name, fileBase64: b64, lastPreview: null };
        if (prevBtn) prevBtn.disabled = false;
        if (hint) hint.textContent = `เลือกไฟล์แล้ว: ${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB) — กด "ตรวจสอบไฟล์" เพื่อดูตัวอย่าง`;
      } catch (err) {
        deps?.showToast?.(`⛔ ${err.message}`, 'error');
      }
    });
    document.getElementById('btn-staff-import-preview')?.addEventListener('click', runStaffImportPreview);
    document.getElementById('btn-staff-import-commit')?.addEventListener('click', runStaffImportCommit);
    document.getElementById('btn-admin-open-unified-create')?.addEventListener('click', () => {
      openUnifiedStaffAccountModal({ defaultRole: 'RN' });
    });

    document.getElementById('form-staff-modal')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!deps) return;
      const state = getState();
      const existingStaffId = document.getElementById('st-id')?.value.trim() || '';
      const existingAuthId = document.getElementById('st-auth-id')?.value.trim() || '';
      const rbacRole = String(document.getElementById('st-rbac-role')?.value || 'RN').toUpperCase();
      const username = String(document.getElementById('st-username')?.value || '').trim().toLowerCase();
      const password = String(document.getElementById('st-password')?.value || '').trim();
      const pin = String(document.getElementById('st-pin')?.value || '').trim();
      const prefix = String(document.getElementById('st-prefix')?.value || '').trim();
      const firstName = String(document.getElementById('st-fname')?.value || '').trim();
      const lastName = String(document.getElementById('st-lname')?.value || '').trim();
      const nickname = String(document.getElementById('st-nickname')?.value || '').trim();
      const isActiveVal = document.getElementById('st-is-active')?.value !== 'false';
      const isPureAdmin = (rbacRole === 'ADMIN' || rbacRole === 'SUPER_ADMIN') && !existingStaffId;

      if (!existingStaffId && !existingAuthId && !password) {
        deps.showToast('กรุณากรอกรหัสผ่านสำหรับบัญชีผู้ใช้งานใหม่', 'error');
        return;
      }

      try {
        let savedAuthData = null;
        if (isPureAdmin) {
          const displayName = `${prefix}${firstName} ${lastName}`.trim() || username;
          const savedRes = await deps.api('/api/auth/users', {
            method: 'POST',
            body: JSON.stringify({
              auth_id: existingAuthId || undefined,
              display_name: displayName,
              username,
              password: password || undefined,
              pin: pin || undefined,
              rbac_role: rbacRole,
              abac_unit_scope: [],
              is_active: isActiveVal
            })
          });
          savedAuthData = savedRes.data || null;
        } else {
          const staffTypeVal = document.getElementById('st-type').value;
          const abacScope = rbacRole === 'HEAD_NURSE' ? getSelectedAbacUnitScope() : [];
          const licenseNoVal = String(document.getElementById('st-license-no')?.value || '').trim();
          const licenseExpiryVal = String(document.getElementById('st-license-expiry')?.value || '').trim();
          const payload = {
            staff_id: existingStaffId || undefined,
            auth_id: existingAuthId || undefined,
            username: username || undefined,
            password: password || undefined,
            pin: pin || undefined,
            rbac_role: rbacRole,
            abac_unit_scope: abacScope,
            staff_type: staffTypeVal,
            clinical_ladder: document.getElementById('st-ladder').value,
            prefix,
            first_name: firstName,
            last_name: lastName,
            nickname,
            employee_code: document.getElementById('st-empcode').value.trim(),
            phone: document.getElementById('st-phone').value.trim(),
            license_expiry_date: staffTypeVal === 'RN' ? (licenseExpiryVal || null) : null,
            skills: Array.isArray(state.selectedStaffSkills) ? [...state.selectedStaffSkills] : [],
            is_float_pool: document.getElementById('st-float').checked,
            count_in_shift_quota: (() => {
              const v = document.getElementById('st-count-in-quota')?.value || 'AUTO';
              return v === '1' ? true : (v === '0' ? false : null);
            })(),
            is_active: isActiveVal,
            status: isActiveVal ? 'ACTIVE' : 'INACTIVE'
          };
          if (staffTypeVal === 'PN') {
            payload.license_no = '';
          } else if (existingStaffId || licenseNoVal) {
            payload.license_no = licenseNoVal;
          }
          const primaryUnitEl = document.getElementById('st-primary-unit');
          if (primaryUnitEl && !primaryUnitEl.disabled) {
            const nextUnitVal = String(primaryUnitEl.value || '').trim();
            const prevUnitVal = String(primaryUnitEl.dataset.prevUnitId || '').trim();
            const removePrevChk = document.getElementById('st-remove-prev-unit');
            payload.primary_unit_id = nextUnitVal;
            if (prevUnitVal && prevUnitVal !== nextUnitVal && removePrevChk?.checked) {
              payload.previous_primary_unit_id = prevUnitVal;
              payload.remove_previous_primary_unit = true;
            }
          }
          const url = existingStaffId ? `/api/staff/${encodeURIComponent(existingStaffId)}` : '/api/staff';
          const method = existingStaffId ? 'PUT' : 'POST';
          const savedRes = await deps.api(url, { method, body: JSON.stringify(payload) });
          if (savedRes.data && state.currentUser?.auth_id && savedRes.data.auth_id === state.currentUser.auth_id) {
            savedAuthData = {
              ...state.currentUser,
              display_name: savedRes.data.full_name || state.currentUser.display_name,
              username: savedRes.data.username || state.currentUser.username,
              rbac_role: savedRes.data.rbac_role || state.currentUser.rbac_role
            };
          }
        }

        if (savedAuthData && state.currentUser?.auth_id === savedAuthData.auth_id) {
          state.currentUser = savedAuthData;
          deps.renderLoggedInUserBadge?.();
        }

        closeSkillsDropdown();
        document.getElementById('modal-staff').style.display = 'none';
        deps.showToast(
          (existingStaffId || existingAuthId)
            ? '💾 อัปเดตข้อมูลบุคลากรและบัญชีผู้ใช้เรียบร้อยแล้ว'
            : '💾 บันทึกข้อมูลบุคลากรและบัญชีผู้ใช้เรียบร้อยแล้ว',
          'success'
        );

        const adminModal = document.getElementById('modal-admin-accounts');
        if (adminModal && adminModal.style.display !== 'none') {
          const usersRes = await deps.api('/api/auth/users');
          renderAdminUsersTable(usersRes.data || []);
        }
        if (state.currentUnitId) await deps.refreshAllCurrentUnitViews?.();
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });

    document.getElementById('btn-assign-unit-staff-top')?.addEventListener('click', openAssignUnitStaffModal);
    document.getElementById('assign-staff-search')?.addEventListener('input', renderAssignStaffChecklist);
    document.getElementById('btn-assign-select-all')?.addEventListener('click', () => {
      const state = getState();
      const checkboxes = document.querySelectorAll('#assign-staff-list input[type="checkbox"]:not(:disabled)');
      checkboxes.forEach(cb => {
        cb.checked = true;
        state.assignSelectedIds.add(cb.value);
        cb.closest('.assign-staff-item')?.classList.add('is-selected');
      });
      updateAssignSelectedCount();
    });
    document.getElementById('btn-assign-clear-all')?.addEventListener('click', () => {
      const state = getState();
      const checkboxes = document.querySelectorAll('#assign-staff-list input[type="checkbox"]:not(:disabled)');
      checkboxes.forEach(cb => {
        cb.checked = false;
        state.assignSelectedIds.delete(cb.value);
        cb.closest('.assign-staff-item')?.classList.remove('is-selected');
      });
      updateAssignSelectedCount();
    });
    document.getElementById('form-assign-unit-staff')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!deps) return;
      const state = getState();
      if (!state.currentUnitId) return;
      try {
        await deps.api(`/api/units/${encodeURIComponent(state.currentUnitId)}/staff`, {
          method: 'PUT',
          body: JSON.stringify({
            staff_ids: [...state.assignSelectedIds],
            month: state.currentMonth
          })
        });
        document.getElementById('modal-assign-unit-staff').style.display = 'none';
        await deps.refreshAllCurrentUnitViews?.();
        deps.showToast('บันทึกรายชื่อพยาบาลเข้า Ward เรียบร้อยแล้ว', 'success');
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });
  }

  function bindAuthAccountEvents() {
    if (authEventsBound) return;
    authEventsBound = true;

    document.getElementById('btn-open-accounts-modal')?.addEventListener('click', openMyProfileModal);
    document.getElementById('btn-drawer-mini-profile')?.addEventListener('click', openMyProfileModal);
    const setHorizonSectionExpanded = (expanded) => {
      const card = document.getElementById('card-horizon-master-policy');
      const form = document.getElementById('form-horizon-policy');
      const btn = document.getElementById('btn-horizon-settings-toggle');
      if (!form || !btn) return;
      form.hidden = !expanded;
      card?.classList.toggle('is-expanded', expanded);
      btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      btn.classList.toggle('is-active', expanded);
    };
    document.getElementById('btn-horizon-settings-toggle')?.addEventListener('click', () => {
      const form = document.getElementById('form-horizon-policy');
      if (!form) return;
      setHorizonSectionExpanded(form.hidden);
    });
    document.getElementById('tab-attendance-master')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-att-sec-toggle]');
      if (!btn) return;
      const section = btn.closest('.att-master-section');
      const body = section?.querySelector('.att-master-sec-body');
      if (!section || !body) return;
      const nextExpanded = body.hidden;
      body.hidden = !nextExpanded;
      section.classList.toggle('is-expanded', nextExpanded);
      btn.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
      btn.classList.toggle('is-active', nextExpanded);
    });
    document.getElementById('horizon-limit-pill')?.addEventListener('click', () => {
      const state = getState();
      if (window.SmartNurseUI?.isAdminRole?.(state.currentUser)) {
        deps?.switchMainTab?.('attendance-master');
        setHorizonSectionExpanded(true);
        document.getElementById('card-horizon-master-policy')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    for (const id of ['set-horizon-enabled', 'set-max-months', 'set-open-day', 'set-open-hour']) {
      const evtName = id === 'set-horizon-enabled' || id === 'set-open-hour' ? 'change' : 'input';
      document.getElementById(id)?.addEventListener(evtName, updateHorizonSettingsPreview);
    }

    document.getElementById('headcount-ladder-checkboxes')?.addEventListener('change', updateHeadcountPolicyWarning);

    document.getElementById('form-horizon-policy')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!deps) return;
      const btn = document.getElementById('btn-save-horizon-policy-sec');
      if (btn) btn.disabled = true;
      try {
        await saveHorizonPolicySettings('HORIZON');
        deps.showToast('บันทึกกติกาการจอง & การจัดตารางเวรล่วงหน้าเรียบร้อยแล้ว', 'success');
      } catch (err) {
        deps.showToast(`⛔ บันทึกไม่สำเร็จ: ${err.message}`, 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.getElementById('btn-save-headcount-policy-sec')?.addEventListener('click', async () => {
      if (!deps) return;
      const btn = document.getElementById('btn-save-headcount-policy-sec');
      if (btn) btn.disabled = true;
      try {
        await saveHorizonPolicySettings('HEADCOUNT');
        deps.showToast('บันทึกกติกาการนับอัตรากำลังในการลงกะเรียบร้อยแล้ว', 'success');
      } catch (err) {
        deps.showToast(`⛔ บันทึกไม่สำเร็จ: ${err.message}`, 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.getElementById('form-system-settings')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!deps) return;
      const state = getState();
      try {
        const res = await deps.api('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            hospital_name: document.getElementById('set-hospital-name').value.trim(),
            clear_roster_password: document.getElementById('set-master-pin').value.trim() || undefined
          })
        });
        state.hospitalName = res.data.hospital_name;
        const printHospEl = document.getElementById('print-hospital-title');
        if (printHospEl) printHospEl.textContent = state.hospitalName;
        document.getElementById('set-master-pin').value = '';
        deps.showToast('บันทึกการตั้งค่าระบบกลางเรียบร้อยแล้ว', 'success');
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });
  }

  window.openEditStaffModal = openEditStaffModal;
  window.onToggleAssignStaff = onToggleAssignStaff;
  window.openEditAdminUser = openEditAdminUser;
  window.toggleAuthUserStatus = toggleAuthUserStatus;
  window.unlockAuthUser = unlockAuthUser;

  window.StaffAccountsUiModule = {
    init,
    bindEvents,
    bindAuthAccountEvents,
    populateStaffAndRuleForms,
    syncStaffFilterTriggerUi,
    renderStaffPayrollTable,
    closeSkillsDropdown,
    openUnifiedStaffAccountModal,
    openAssignUnitStaffModal,
    openMyProfileModal,
    updateHorizonSettingsPreview,
    saveHorizonPolicySettings,
    loadHorizonPolicyCard,
    openAdminAccountsModal,
    renderAdminUsersTable,
    openStaffImportModal,
    downloadStaffTemplate,
    downloadStaffExport
  };
})();
