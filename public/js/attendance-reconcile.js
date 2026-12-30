/**
 * Frontend Controller: Biometric Time Attendance, Adjust Master Policy & Net Payroll Reconciliation
 * ทำงานร่วมกับ app.js ผ่าน window.AttendanceReconcileModule
 */
(function () {
  let deps = null;
  let initialized = false;
  let currentPolicy = null;
  let availablePresets = null;
  let lastReconcile = null;
  let activeShiftFilter = 'EXCEPTIONS';
  let focusedStaffId = '';
  let activeReqSeq = 0;

  const { fmtInt: fmtNum, formatDMY: fmtDateTh, ICONS } = window.SmartNurseUI;

  function fmtTimeShort(dtStr) {
    if (!dtStr) return '-';
    return String(dtStr).slice(11, 16);
  }

  function getSelectedUnitId() {
    const sel = document.getElementById('att-unit-select');
    const state = deps.getState();
    const val = String(sel?.value || '').trim();
    if (val) return val;
    return state.currentUnitId || (state.units?.[0]?.unit_id || '');
  }

  function getSelectedMonth() {
    return window.SmartNurseUI.resolveMonthInputValue('att-month-input', deps.getState());
  }

  function syncUnitDropdown() {
    const sel = document.getElementById('att-unit-select');
    if (!sel) return;
    const state = deps.getState();
    const units = Array.isArray(state.units) ? state.units : [];
    const prev = sel.value || state.currentUnitId || '';
    sel.innerHTML = units.map(u =>
      `<option value="${deps.esc(u.unit_id)}">${deps.esc(u.unit_name)} (${deps.esc(u.unit_code || u.unit_id)})</option>`
    ).join('');
    if (prev && units.some(u => u.unit_id === prev)) {
      sel.value = prev;
    } else if (state.currentUnitId && units.some(u => u.unit_id === state.currentUnitId)) {
      sel.value = state.currentUnitId;
    }
  }

  // ==================== MASTER POLICY FORM & LIVE PREVIEW ====================

  function readPolicyForm() {
    const numVal = (id, fb) => {
      const numVal2 = Number(document.getElementById(id)?.value);
      return Number.isFinite(numVal2) ? numVal2 : fb;
    };
    const strVal = (id, fb) => String(document.getElementById(id)?.value || fb);
    const chkVal = (id, fb) => {
      const el = document.getElementById(id);
      return el ? Boolean(el.checked) : fb;
    };

    return {
      grace_late_minutes: numVal('att-pol-grace-late', 15),
      grace_early_out_minutes: numVal('att-pol-grace-early', 15),
      count_late_from: strVal('att-pol-count-from', 'SHIFT_START'),
      scan_in_before_mins: numVal('att-pol-in-before', 180),
      scan_in_after_mins: numVal('att-pol-in-after', 240),
      scan_out_before_mins: numVal('att-pol-out-before', 240),
      scan_out_after_mins: numVal('att-pol-out-after', 300),
      allow_wrong_button_fallback: chkVal('att-pol-wrong-btn', true),
      detect_continuous_back_to_back: chkVal('att-pol-b2b', true),
      cutoff_end_date_auto_cap: chkVal('att-pol-cutoff-cap', true),

      late_deduction_mode: strVal('att-pol-deduct-mode', 'TIERED_STEP'),
      deduct_base_scope: strVal('att-pol-deduct-scope', 'SHIFT_AND_OT'),
      tier1_threshold_mins: numVal('att-pol-t1-mins', 30),
      tier1_deduct_pct: numVal('att-pol-t1-pct', 25),
      tier1_cut_meal: chkVal('att-pol-t1-meal', true),
      tier2_threshold_mins: numVal('att-pol-t2-mins', 120),
      tier2_deduct_pct: numVal('att-pol-t2-pct', 50),
      flat_baht_per_minute: numVal('att-pol-flat-baht', 5),

      hold_pay_on_missing_scan: chkVal('att-pol-hold-missing', true),
      missing_scan_unverified_deduct_pct: numVal('att-pol-unverified-pct', 100),
      no_scan_policy: strVal('att-pol-noscan-policy', 'HOLD_PENDING'),
      max_waived_forgot_per_month: numVal('att-pol-max-forgot', 3),
      over_quota_action: strVal('att-pol-over-quota-act', 'DEDUCT_OVER_QUOTA_PCT'),
      over_quota_deduct_pct: numVal('att-pol-over-quota-pct', 50),
      require_verify_reason: chkVal('att-pol-req-reason', true)
    };
  }

  function detectMatchingPreset(policy) {
    if (!policy || !availablePresets || typeof availablePresets !== 'object') return '';
    for (const [key, presetObj] of Object.entries(availablePresets)) {
      const target = presetObj?.policy;
      if (!target || typeof target !== 'object') continue;
      let matched = true;
      for (const [field, expected] of Object.entries(target)) {
        const actual = policy[field];
        if (typeof expected === 'boolean') {
          if (Boolean(actual) !== expected) { matched = false; break; }
        } else if (typeof expected === 'number') {
          if (Number(actual) !== expected) { matched = false; break; }
        } else if (String(actual ?? '') !== String(expected ?? '')) {
          matched = false; break;
        }
      }
      if (matched) return key;
    }
    return '';
  }

  function syncPresetCheckboxes(policyOrNull, forcedPresetKey = null) {
    const activeKey = forcedPresetKey !== null
      ? forcedPresetKey
      : detectMatchingPreset(policyOrNull || readPolicyForm());
    document.querySelectorAll('#att-policy-presets input[data-att-preset]').forEach(inp => {
      const isSelected = Boolean(activeKey) && inp.dataset.attPreset === activeKey;
      inp.checked = isSelected;
      const lbl = inp.closest('.att-check-item');
      if (lbl) {
        lbl.classList.toggle('is-disabled', Boolean(inp.disabled));
      }
    });
  }

  function syncConditionalPolicyBoxes() {
    const mode = document.getElementById('att-pol-deduct-mode')?.value || 'TIERED_STEP';
    const tieredBox = document.getElementById('att-pol-tiered-box');
    const flatBox = document.getElementById('att-pol-flat-box');
    if (tieredBox) tieredBox.style.display = mode === 'TIERED_STEP' ? '' : 'none';
    if (flatBox) flatBox.style.display = mode === 'FLAT_PER_MINUTE' ? '' : 'none';

    const overAct = document.getElementById('att-pol-over-quota-act')?.value || 'DEDUCT_OVER_QUOTA_PCT';
    const overPctEl = document.getElementById('att-pol-over-quota-pct');
    if (overPctEl) {
      overPctEl.disabled = overAct !== 'DEDUCT_OVER_QUOTA_PCT' || overPctEl.dataset.ro === '1';
    }
    syncPresetCheckboxes(readPolicyForm());
    renderLivePolicyPreview();
  }

  function renderLivePolicyPreview() {
    const box = document.getElementById('att-policy-live-preview');
    if (!box) return;
    const policyFormVal = readPolicyForm();

    // ตัวอย่างที่ 1: เวร D ปกติ (ค่าผลัด 160 บาท + ค่าอาหาร 40 บาท = 200 บาท) เข้างาน 07:45 น. (สายจริง 45 นาที)
    const exLateRaw = 45;
    const exIsLate = exLateRaw > policyFormVal.grace_late_minutes;
    const exBillable = exIsLate ? (policyFormVal.count_late_from === 'AFTER_GRACE' ? exLateRaw - policyFormVal.grace_late_minutes : exLateRaw) : 0;
    let ex1Deduct = 0;
    let ex1Desc = 'ตรงเวลา (ไม่หัก)';
    if (exIsLate) {
      if (policyFormVal.late_deduction_mode === 'NONE') {
        ex1Deduct = 0;
        ex1Desc = `บันทึกสาย ${exBillable} นาที (ไม่หักอัตโนมัติ — รอหัวหน้าพิจารณา)`;
      } else if (policyFormVal.late_deduction_mode === 'PRO_RATA_MINUTE') {
        ex1Deduct = Math.round(160 * (exBillable / 720));
        ex1Desc = `หักตามสัดส่วน ${exBillable}/720 นาที = -${fmtNum(ex1Deduct)} บาท`;
      } else if (policyFormVal.late_deduction_mode === 'FLAT_PER_MINUTE') {
        ex1Deduct = Math.min(200, Math.round(exBillable * policyFormVal.flat_baht_per_minute));
        ex1Desc = `เหมา ${policyFormVal.flat_baht_per_minute} บาท × ${exBillable} นาที = -${fmtNum(ex1Deduct)} บาท`;
      } else {
        if (exBillable >= policyFormVal.tier2_threshold_mins) {
          const meal = policyFormVal.tier1_cut_meal ? 40 : 0;
          ex1Deduct = Math.min(200, Math.round(160 * policyFormVal.tier2_deduct_pct / 100) + meal);
          ex1Desc = `ขั้นที่ 2 (≥${policyFormVal.tier2_threshold_mins} น.): หัก ${policyFormVal.tier2_deduct_pct}%${meal ? ' + ตัดค่าอาหาร 40 บาท' : ''} = -${fmtNum(ex1Deduct)} บาท`;
        } else if (exBillable >= policyFormVal.tier1_threshold_mins) {
          const meal = policyFormVal.tier1_cut_meal ? 40 : 0;
          ex1Deduct = Math.min(200, Math.round(160 * policyFormVal.tier1_deduct_pct / 100) + meal);
          ex1Desc = `ขั้นที่ 1 (≥${policyFormVal.tier1_threshold_mins} น.): หัก ${policyFormVal.tier1_deduct_pct}%${meal ? ' + ตัดค่าอาหาร 40 บาท' : ''} = -${fmtNum(ex1Deduct)} บาท`;
        } else {
          ex1Desc = `สาย ${exBillable} นาที (ต่ำกว่าเกณฑ์ขั้นที่ 1: ${policyFormVal.tier1_threshold_mins} น.) → หัก 0 บาท`;
        }
      }
    }

    // ตัวอย่างที่ 2: ลืมสแกนออกเวร N+OT (ยอดกะ 2,430 บาท)
    const ex2HoldTxt = policyFormVal.hold_pay_on_missing_scan
      ? `ระงับชั่วคราว 2,430 บาท จนกว่าหัวหน้าจะกดยืนยัน`
      : `ไม่ระงับอัตโนมัติ (แสดงป้ายเตือนลืมสแกน)`;

    // ตัวอย่างที่ 3: ลืมสแกนครั้งที่เกินโควตา (ครั้งที่ max + 1)
    let ex3Txt = '';
    if (policyFormVal.over_quota_action === 'DEDUCT_OVER_QUOTA_PCT') {
      const cut = Math.round(630 * policyFormVal.over_quota_deduct_pct / 100);
      ex3Txt = `รับรองเวลาได้ แต่หักอัตโนมัติ ${policyFormVal.over_quota_deduct_pct}% (-${fmtNum(cut)} บาท เหลือ ${fmtNum(630 - cut)} บาท จากเวร N 630 บาท)`;
    } else if (policyFormVal.over_quota_action === 'HARD_BLOCK_WAIVER') {
      ex3Txt = `ระบบบล็อกไม่ให้หัวหน้าหอผู้ป่วยอนุโลมจ่ายเต็ม (ต้องสั่งหัก ${policyFormVal.missing_scan_unverified_deduct_pct}% หรือส่ง Admin)`;
    } else {
      ex3Txt = `ขึ้นป้ายเตือนสีแดง "เกินโควตา" แต่หัวหน้ายังอนุมัติจ่ายเต็มพร้อมเหตุผลได้`;
    }

    box.innerHTML = `
      <div class="att-preview-grid">
        <div class="att-preview-item">
          <div class="att-preview-label">ตัวอย่าง 1: เวร D (ค่าผลัด 160 บาท + อาหาร 40 บาท) สแกนเข้า 07:45 น.</div>
          <div class="att-preview-val">${deps.esc(ex1Desc)} • คงเหลือสุทธิ <strong>${fmtNum(200 - ex1Deduct)} บาท</strong></div>
        </div>
        <div class="att-preview-item">
          <div class="att-preview-label">ตัวอย่าง 2: เวร N+OT (2,430 บาท) ลืมสแกนนิ้วออกงาน</div>
          <div class="att-preview-val">${deps.esc(ex2HoldTxt)}</div>
        </div>
        <div class="att-preview-item">
          <div class="att-preview-label">ตัวอย่าง 3: ลืมสแกนครั้งที่ ${policyFormVal.max_waived_forgot_per_month + 1} ในเดือนเดียวกัน (เกินโควตา ${policyFormVal.max_waived_forgot_per_month} ครั้ง/ด.)</div>
          <div class="att-preview-val">${deps.esc(ex3Txt)}</div>
        </div>
      </div>
    `;
  }

  function populatePolicyForm(policy) {
    if (!policy) return;
    currentPolicy = policy;
    const state = deps.getState();
    const canAdmin = Boolean(window.SmartNurseUI?.isAdminRole?.(state.currentUser));

    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el) {
        el.value = v;
        el.disabled = !canAdmin;
        el.dataset.ro = canAdmin ? '0' : '1';
      }
    };
    const setChk = (id, v) => {
      const el = document.getElementById(id);
      if (el) {
        el.checked = Boolean(v);
        el.disabled = !canAdmin;
      }
    };

    setVal('att-pol-grace-late', policy.grace_late_minutes);
    setVal('att-pol-grace-early', policy.grace_early_out_minutes);
    setVal('att-pol-count-from', policy.count_late_from);
    setVal('att-pol-in-before', policy.scan_in_before_mins);
    setVal('att-pol-in-after', policy.scan_in_after_mins);
    setVal('att-pol-out-before', policy.scan_out_before_mins);
    setVal('att-pol-out-after', policy.scan_out_after_mins);
    setChk('att-pol-wrong-btn', policy.allow_wrong_button_fallback);
    setChk('att-pol-b2b', policy.detect_continuous_back_to_back);
    setChk('att-pol-cutoff-cap', policy.cutoff_end_date_auto_cap);

    setVal('att-pol-deduct-mode', policy.late_deduction_mode);
    setVal('att-pol-deduct-scope', policy.deduct_base_scope);
    setVal('att-pol-t1-mins', policy.tier1_threshold_mins);
    setVal('att-pol-t1-pct', policy.tier1_deduct_pct);
    setChk('att-pol-t1-meal', policy.tier1_cut_meal);
    setVal('att-pol-t2-mins', policy.tier2_threshold_mins);
    setVal('att-pol-t2-pct', policy.tier2_deduct_pct);
    setVal('att-pol-flat-baht', policy.flat_baht_per_minute);

    setVal('att-pol-max-forgot', policy.max_waived_forgot_per_month);
    setVal('att-pol-over-quota-act', policy.over_quota_action);
    setVal('att-pol-over-quota-pct', policy.over_quota_deduct_pct);
    setVal('att-pol-unverified-pct', policy.missing_scan_unverified_deduct_pct);
    setVal('att-pol-noscan-policy', policy.no_scan_policy);
    setChk('att-pol-hold-missing', policy.hold_pay_on_missing_scan);
    setChk('att-pol-req-reason', policy.require_verify_reason);

    const saveBtn = document.getElementById('btn-att-save-policy');
    const roNote = document.getElementById('att-policy-readonly-note');
    if (saveBtn) saveBtn.style.display = canAdmin ? '' : 'none';
    if (roNote) roNote.style.display = canAdmin ? 'none' : '';
    document.querySelectorAll('[data-att-sec-save-row="attendance"]').forEach(row => {
      row.style.display = canAdmin ? '' : 'none';
    });
    document.querySelectorAll('#att-policy-presets [data-att-preset]').forEach(inp => {
      inp.disabled = !canAdmin;
    });

    syncConditionalPolicyBoxes();
    syncPresetCheckboxes(policy);
  }

  // ==================== RECONCILE VIEW RENDERERS ====================

  function renderActivePolicyPill(pol) {
    const el = document.getElementById('att-active-policy-pill');
    if (!el || !pol) return;
    const modeLabel = {
      TIERED_STEP: `ขั้นบันได ≥${pol.tier1_threshold_mins}น.(-${pol.tier1_deduct_pct}%)/≥${pol.tier2_threshold_mins}น.(-${pol.tier2_deduct_pct}%)`,
      PRO_RATA_MINUTE: 'หักสัดส่วนนาทีจริง',
      FLAT_PER_MINUTE: `เหมา ${pol.flat_baht_per_minute} บาท/นาที`,
      NONE: 'ไม่หักสายอัตโนมัติ'
    }[pol.late_deduction_mode] || pol.late_deduction_mode;
    el.innerHTML = `เกณฑ์ Master ที่ใช้งาน: ผ่อนผันสาย <strong>${pol.grace_late_minutes} น.</strong> • ${deps.esc(modeLabel)} • ลืมสแกน${pol.hold_pay_on_missing_scan ? 'ระงับรอตรวจ' : 'ไม่ระงับ'} (โควตา <strong>${pol.max_waived_forgot_per_month}</strong> ครั้ง/ด.)`;
  }

  function renderImportedFilesBar(reconcile) {
    const bar = document.getElementById('att-imported-files-bar');
    if (!bar) return;
    const imp = reconcile.import_summary || {};
    const files = imp.files || [];
    const state = deps.getState();
    const canAdmin = Boolean(window.SmartNurseUI?.isAdminRole?.(state.currentUser));

    if (!files.length) {
      bar.innerHTML = `<span class="att-file-empty">ยังไม่มีข้อมูลสแกนนิ้วในเดือน ${deps.esc(deps.formatThaiMonthLabel(reconcile.month))} — กรุณาเลือกไฟล์ .xlsx หรือ .csv ด้านบนเพื่อนำเข้า</span>`;
      return;
    }

    const xlsIconSvg = `<svg width="18" height="18" viewBox="0 0 32 32" fill="none" aria-hidden="true" style="flex-shrink:0; vertical-align:middle;"><path d="M7.5 2.5h12L26 9v18.5A2.5 2.5 0 0 1 23.5 30h-16A2.5 2.5 0 0 1 5 27.5v-22.5A2.5 2.5 0 0 1 7.5 2.5z" fill="#ecfdf5" stroke="#16a34a" stroke-width="1.5"></path><path d="M19.5 2.5V8a1 1 0 0 0 1 1H26" fill="#bbf7d0" stroke="#16a34a" stroke-width="1.3" stroke-linejoin="round"></path><rect x="4" y="16" width="20" height="10" rx="2" fill="#16a34a"></rect><text x="14" y="23.4" text-anchor="middle" fill="#ffffff" font-size="7.5" font-weight="800" font-family="Arial, sans-serif">XLS</text></svg>`;

    const chips = files.map(f => `
      <span class="att-file-chip">
        <span class="u-align-items-center-7c61 u-gap-5px-e51a" style="display:inline-flex;">${xlsIconSvg}<span><strong>${deps.esc(f.source_file || 'ไม่ระบุชื่อไฟล์')}</strong> (${fmtNum(f.punch_count)} รายการ • ${fmtDateTh(f.min_date)}–${fmtDateTh(f.max_date)})</span></span>
        ${canAdmin ? `<button type="button" class="att-file-del" data-del-file="${deps.esc(f.source_file || '')}" title="ล้างข้อมูลจากไฟล์นี้">&times;</button>` : ''}
      </span>
    `).join('');

    bar.innerHTML = `
      <div class="att-files-wrap">
        <span class="u-font-size-12px-6cb2 u-color-hex-1d4ed8-a372 u-font-weight-600-eed0">ไฟล์สแกนในระบบ (${fmtNum(imp.total_punches)} รายการ / ${fmtNum(imp.unique_saps)} SAP ID • Cutoff ถึง ${fmtDateTh(reconcile.date_range?.effective_cutoff_date)}):</span>
        ${chips}
      </div>
    `;
  }

  function renderSapSuggestions(reconcile) {
    const card = document.getElementById('att-sap-suggest-card');
    const tbody = document.getElementById('att-sap-suggest-tbody');
    if (!card || !tbody) return;
    const list = reconcile.unmatched_staff || [];
    const hasPunches = (reconcile.import_summary?.total_punches || 0) > 0;
    if (!hasPunches || list.length === 0) {
      card.style.display = 'none';
      return;
    }
    card.style.display = '';
    tbody.innerHTML = list.map(u => {
      const hasSug = Boolean(u.suggested_sap_id);
      const sugHtml = hasSug
        ? `<strong class="u-color-hex-0369a1-15cd">${deps.esc(u.suggested_sap_id)}</strong> — ${deps.esc(u.suggested_raw_name)} <small class="u-color-hex-64748b-0640">(${deps.esc(u.suggested_raw_dep || '-')})</small>`
        : `<input type="text" class="att-manual-sap-input u-width-180px-54f9 u-padding-4px-8px-f261 u-font-size-12px-6cb2" data-manual-sap-for="${deps.esc(u.staff_id)}" placeholder="พิมพ์ SAP ID ด้วยตนเอง..." />`;
      return `
        <tr>
          <td><strong>${deps.esc(u.full_name)}</strong> <small class="u-color-hex-64748b-0640">(${deps.esc(u.staff_id)})</small></td>
          <td class="text-center"><span class="role-badge ${u.staff_type === 'PN' ? 'pn' : 'rn'}">${deps.esc(u.staff_type)}</span></td>
          <td>${u.current_sap_id ? deps.esc(u.current_sap_id) : '<span class="u-color-hex-94a3b8-5dcd">ยังไม่ได้ระบุ</span>'}</td>
          <td>${sugHtml}</td>
          <td class="text-right">
            <button type="button" class="btn btn-float-blue btn-xs btn-link-sap"
              data-staff-id="${deps.esc(u.staff_id)}"
              data-suggested-sap="${deps.esc(u.suggested_sap_id || '')}">
              🔗 ผูก SAP ID
            </button>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderKpiCards(reconcile) {
    const grid = document.getElementById('att-kpi-grid');
    if (!grid) return;
    const staffItem = reconcile.summary || {};
    const lateTotal = (staffItem.late_shifts || 0) + (staffItem.early_out_shifts || 0) + (staffItem.late_and_early_shifts || 0);
    const forgotTotal = (staffItem.missing_in_shifts || 0) + (staffItem.missing_out_shifts || 0) + (staffItem.no_scan_shifts || 0);

    grid.innerHTML = `
      <div class="wf-kpi-card kpi-ok">
        <div class="wf-kpi-title u-color-hex-15803d-4a12">สแกนครบตรงเวลา (On-Time)</div>
        <div class="wf-kpi-value u-color-hex-15803d-4a12">${fmtNum((staffItem.on_time_shifts || 0) + (staffItem.cross_cutoff_shifts || 0))} กะ</div>
        <div class="wf-kpi-sub">ตรวจแล้ว ${fmtNum(staffItem.evaluated_shifts)} / ${fmtNum(staffItem.total_work_shifts)} กะ • จับคู่ SAP ได้ <strong>${fmtNum(staffItem.matched_staff_count)}</strong> คน</div>
      </div>
      <div class="wf-kpi-card kpi-warn">
        <div class="wf-kpi-title u-color-hex-b45309-6ddf">มาสาย / ออกก่อนเวลา</div>
        <div class="wf-kpi-value u-color-hex-b45309-6ddf">${fmtNum(lateTotal)} กะ</div>
        <div class="wf-kpi-sub">มาสาย ${staffItem.late_shifts || 0} • ออกก่อน ${staffItem.early_out_shifts || 0} • ทั้งคู่ ${staffItem.late_and_early_shifts || 0}${staffItem.wrong_button_flags ? ` • กดปุ่มสลับฝั่ง ${staffItem.wrong_button_flags}` : ''}</div>
      </div>
      <div class="wf-kpi-card kpi-danger">
        <div class="wf-kpi-title u-color-hex-ef4444-b0eb">ลืมสแกน / ไม่พบสแกน</div>
        <div class="wf-kpi-value u-color-hex-ef4444-b0eb">${fmtNum(forgotTotal)} กะ</div>
        <div class="wf-kpi-sub">ลืมเข้า ${staffItem.missing_in_shifts || 0} • ลืมออก ${staffItem.missing_out_shifts || 0} • ไม่พบ ${staffItem.no_scan_shifts || 0} • <strong>รอยืนยัน ${staffItem.pending_review_count || 0} กะ</strong></div>
      </div>
      <div class="wf-kpi-card kpi-info">
        <div class="wf-kpi-title u-color-hex-1d4ed8-a372">รายได้สุทธิที่ผ่านการยืนยัน</div>
        <div class="wf-kpi-value u-color-hex-1d4ed8-a372">${fmtNum(staffItem.net_verified_pay_total)} <small>บาท</small></div>
        <div class="wf-kpi-sub">ตามตาราง ${fmtNum(staffItem.scheduled_pay_total)} บาท • <span class="u-color-hex-b45309-6ddf">ระงับ ${fmtNum(staffItem.held_pay_total)} บาท</span> • <span class="u-color-hex-ef4444-b0eb">หัก ${fmtNum(staffItem.deducted_pay_total)} บาท</span></div>
      </div>
    `;
  }

  function renderStaffSummaryTable(reconcile) {
    const tbody = document.getElementById('att-staff-tbody');
    const tfoot = document.getElementById('att-staff-tfoot');
    if (!tbody || !tfoot) return;

    const pol = reconcile.policy || {};
    const searchQuery = String(document.getElementById('att-staff-search')?.value || '').trim().toLowerCase();
    const filterMode = document.getElementById('att-staff-filter')?.value || 'ALL';

    const list = (reconcile.staff_summaries || []).filter(st => {
      if (searchQuery) {
        const hay = `${st.full_name} ${st.sap_id} ${st.staff_id} ${st.employee_code}`.toLowerCase();
        if (!hay.includes(searchQuery)) return false;
      }
      if (filterMode === 'ISSUE') {
        return (st.late_count + st.early_out_count + st.forgot_scan_total) > 0 || st.held_pay > 0 || st.deducted_pay > 0;
      }
      if (filterMode === 'OVER_QUOTA') return Boolean(st.over_forgot_quota);
      if (filterMode === 'NO_SAP') return !st.has_biometric_data;
      return true;
    });

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="12" class="text-center u-padding-20px-769f u-color-hex-64748b-0640">ไม่พบข้อมูลบุคลากรตามเงื่อนไขที่เลือก</td></tr>`;
      tfoot.innerHTML = '';
      return;
    }

    let totEval = 0; let totWork = 0; let totOn = 0; let totSched = 0; let totHeld = 0; let totDed = 0; let totNet = 0;

    tbody.innerHTML = list.map(st => {
      totEval += st.evaluated_shifts;
      totWork += st.total_work_shifts;
      totOn += st.on_time_count;
      totSched += st.scheduled_pay;
      totHeld += st.held_pay;
      totDed += st.deducted_pay;
      totNet += st.net_verified_pay;

      const lateCount = st.late_count + st.early_out_count;
      const lateMins = st.late_minutes_total + st.early_out_minutes_total;
      const lateBadge = lateCount > 0
        ? `<span class="att-badge warn">${lateCount} กะ (${lateMins} น.)</span>`
        : `<span class="u-color-hex-94a3b8-5dcd">-</span>`;

      let forgotBadge = `<span class="u-color-hex-94a3b8-5dcd">-</span>`;
      if (st.forgot_scan_total > 0) {
        const cls = st.over_forgot_quota ? 'danger' : 'warn';
        forgotBadge = `<span class="att-badge ${cls}">${st.forgot_scan_total} กะ (อนุโลม ${st.waived_forgot_count}/${pol.max_waived_forgot_per_month})${st.over_forgot_quota ? ' ⚠️' : ''}</span>`;
      }

      const paySubParts = [];
      if (st.regular_pay > 0) paySubParts.push(deps.esc(`ผลัด ${fmtNum(st.regular_pay)}`));
      if (st.holiday_pay > 0) paySubParts.push(deps.esc(`วันหยุด ${fmtNum(st.holiday_pay)}`));
      if (st.ot_pay > 0) paySubParts.push(`<span class="u-color-hex-ffcc00-9448 u-font-weight-700-e3ec">${deps.esc(`OT ${fmtNum(st.ot_pay)}`)}</span>`);
      if (st.in_charge_pay > 0) paySubParts.push(deps.esc(`หัวหน้า ${fmtNum(st.in_charge_pay)}`));
      if (st.meal_pay > 0) paySubParts.push(deps.esc(`อาหาร ${fmtNum(st.meal_pay)}`));
      const payBreakdownTip = [
        `ค่าผลัดปกติ: ${fmtNum(st.regular_pay)} บาท`,
        `ค่าเวรวันหยุด: ${fmtNum(st.holiday_pay)} บาท`,
        `ค่าล่วงเวลา OT: ${fmtNum(st.ot_pay)} บาท`,
        `ค่าหัวหน้าเวร: ${fmtNum(st.in_charge_pay)} บาท`,
        `ค่าอาหาร: ${fmtNum(st.meal_pay)} บาท`
      ].join(' | ');
      const paySubHtml = paySubParts.length > 0
        ? `<div class="pay-cell-sub">${paySubParts.join(' • ')}</div>`
        : '';

      const rowCls = st.over_forgot_quota ? 'att-row-overquota' : (focusedStaffId === st.staff_id ? 'att-row-focused' : '');
      return `
        <tr class="${rowCls}">
          <td><code>${deps.esc(st.sap_id || '-')}</code>${!st.has_biometric_data ? ' <span class="att-badge muted" title="ไม่พบสแกนในไฟล์">ไม่พบสแกน</span>' : ''}</td>
          <td><strong>${deps.esc(st.full_name)}</strong></td>
          <td class="text-center"><span class="role-badge ${st.staff_type === 'PN' ? 'pn' : 'rn'}">${deps.esc(st.staff_type)}</span></td>
          <td class="text-center">${st.evaluated_shifts}/${st.total_work_shifts}</td>
          <td class="text-center u-color-hex-15803d-4a12 u-font-weight-600-eed0">${st.on_time_count}</td>
          <td class="text-center">${lateBadge}</td>
          <td class="text-center">${forgotBadge}</td>
          <td class="text-right" title="${deps.esc(payBreakdownTip)}"><strong>${fmtNum(st.scheduled_pay)}</strong>${paySubHtml}</td>
          <td class="text-right" style="color:${st.held_pay > 0 ? '#b45309' : '#94a3b8'}; font-weight:${st.held_pay > 0 ? '700' : '400'};">${st.held_pay > 0 ? fmtNum(st.held_pay) : '-'}</td>
          <td class="text-right" style="color:${st.deducted_pay > 0 ? '#b91c1c' : '#94a3b8'}; font-weight:${st.deducted_pay > 0 ? '700' : '400'};">${st.deducted_pay > 0 ? `-${fmtNum(st.deducted_pay)}` : '-'}</td>
          <td class="text-right u-color-hex-1d4ed8-a372 u-font-weight-700-e3ec">${fmtNum(st.net_verified_pay)}</td>
          <td class="text-center no-print">
            <button type="button" class="btn btn-outline btn-xs btn-att-focus-staff" data-staff-id="${deps.esc(st.staff_id)}">ดูรายกะ</button>
          </td>
        </tr>
      `;
    }).join('');

    tfoot.innerHTML = `
      <tr class="u-background-hex-f1f5f9-1306 u-font-weight-700-e3ec">
        <td colspan="3">รวมที่แสดง (${list.length} คน)</td>
        <td class="text-center">${totEval}/${totWork}</td>
        <td class="text-center u-color-hex-15803d-4a12">${totOn}</td>
        <td colspan="2"></td>
        <td class="text-right">${fmtNum(totSched)} บาท</td>
        <td class="text-right u-color-hex-b45309-6ddf">${fmtNum(totHeld)} บาท</td>
        <td class="text-right u-color-hex-b91c1c-881d">${totDed > 0 ? `-${fmtNum(totDed)}` : '0'} บาท</td>
        <td class="text-right u-color-hex-1d4ed8-a372">${fmtNum(totNet)} บาท</td>
        <td class="no-print"></td>
      </tr>
    `;
  }

  function statusBadgeHtml(r) {
    const map = {
      ON_TIME: 'ok',
      CROSS_CUTOFF_OUT: 'info',
      PENDING_IMPORT: 'muted',
      LATE: 'warn',
      EARLY_OUT: 'warn',
      LATE_AND_EARLY_OUT: 'danger',
      MISSING_IN: 'danger',
      MISSING_OUT: 'danger',
      NO_SCAN: 'danger',
      VERIFIED_APPROVED: 'ok',
      VERIFIED_OVER_QUOTA: 'warn',
      VERIFIED_DEDUCTED: 'danger'
    };
    const cls = map[r.effective_status] || 'muted';
    return `<span class="att-badge ${cls}">${deps.esc(r.status_label_th)}</span>`;
  }

  const ATT_FILTER_LABELS = {
    EXCEPTIONS: 'เฉพาะรายการผิดปกติ',
    FORGOT: 'ลืมสแกน / รอยืนยัน',
    LATE: 'มาสาย / ออกก่อน',
    VERIFIED: 'ตรวจสอบแล้ว',
    ALL: 'ทั้งหมด',
    UNSCHEDULED: 'สแกนนอกตาราง'
  };

  function matchShiftRecordFilter(r, filterKey) {
    if (filterKey === 'EXCEPTIONS') {
      return r.raw_status !== 'ON_TIME' && r.raw_status !== 'PENDING_IMPORT' && r.raw_status !== 'CROSS_CUTOFF_OUT';
    }
    if (filterKey === 'FORGOT') return Boolean(r.is_forgot_scan);
    if (filterKey === 'LATE') {
      return r.raw_status === 'LATE' || r.raw_status === 'EARLY_OUT' || r.raw_status === 'LATE_AND_EARLY_OUT';
    }
    if (filterKey === 'VERIFIED') return Boolean(r.verification);
    return true;
  }

  function syncAttFilterDropdownUi(reconcile) {
    const scopeRecords = (reconcile?.shift_records || []).filter(r => !focusedStaffId || r.staff_id === focusedStaffId);
    const scopeUnsched = (reconcile?.unscheduled_punches || []).filter(u => !focusedStaffId || u.staff_id === focusedStaffId);
    const counts = {
      EXCEPTIONS: scopeRecords.filter(r => matchShiftRecordFilter(r, 'EXCEPTIONS')).length,
      FORGOT: scopeRecords.filter(r => matchShiftRecordFilter(r, 'FORGOT')).length,
      LATE: scopeRecords.filter(r => matchShiftRecordFilter(r, 'LATE')).length,
      VERIFIED: scopeRecords.filter(r => matchShiftRecordFilter(r, 'VERIFIED')).length,
      ALL: scopeRecords.length,
      UNSCHEDULED: scopeUnsched.length
    };

    const idMap = {
      EXCEPTIONS: 'att-filter-count-exceptions',
      FORGOT: 'att-filter-count-forgot',
      LATE: 'att-filter-count-late',
      VERIFIED: 'att-filter-count-verified',
      ALL: 'att-filter-count-all',
      UNSCHEDULED: 'att-filter-count-unscheduled'
    };
    Object.entries(idMap).forEach(([key, elId]) => {
      const el = document.getElementById(elId);
      if (el) el.textContent = String(counts[key] ?? 0);
    });

    const activeLabel = document.getElementById('att-filter-active-label');
    if (activeLabel) {
      const text = ATT_FILTER_LABELS[activeShiftFilter] || 'ทั้งหมด';
      activeLabel.textContent = `${text} (${counts[activeShiftFilter] ?? 0})`;
    }

    document.querySelectorAll('#att-shift-filter-pills [data-att-filter]').forEach(opt => {
      const isActive = opt.dataset.attFilter === activeShiftFilter;
      opt.classList.toggle('is-active', isActive);
      opt.setAttribute('aria-checked', isActive ? 'true' : 'false');
    });

    const toggleBtn = document.getElementById('btn-att-filter-toggle');
    if (toggleBtn) {
      toggleBtn.classList.remove(
        'is-filtered-att-exceptions',
        'is-filtered-att-forgot',
        'is-filtered-att-late',
        'is-filtered-att-verified',
        'is-filtered-att-unscheduled'
      );
      if (activeShiftFilter !== 'ALL') {
        toggleBtn.classList.add(`is-filtered-att-${activeShiftFilter.toLowerCase()}`);
      }
    }
  }

  function renderShiftDetailTable(reconcile) {
    const tbody = document.getElementById('att-shift-tbody');
    const focusBar = document.getElementById('att-staff-focus-bar');
    if (!tbody) return;
    syncAttFilterDropdownUi(reconcile);

    if (focusBar) {
      if (focusedStaffId) {
        const staffSummary = (reconcile.staff_summaries || []).find(x => x.staff_id === focusedStaffId);
        focusBar.style.display = 'flex';
        focusBar.innerHTML = `
          <span>🔍 กำลังแสดงรายการกะเฉพาะของ: <strong>${deps.esc(staffSummary?.full_name || focusedStaffId)}</strong> (SAP: ${deps.esc(staffSummary?.sap_id || '-')})</span>
          <button type="button" class="btn btn-outline btn-xs" id="btn-att-clear-focus">✕ แสดงทุกคนในแผนก</button>
        `;
      } else {
        focusBar.style.display = 'none';
      }
    }

    // โหมดพิเศษ: สแกนนอกตาราง (Unscheduled Punches)
    if (activeShiftFilter === 'UNSCHEDULED') {
      const list = (reconcile.unscheduled_punches || []).filter(u => !focusedStaffId || u.staff_id === focusedStaffId);
      if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="11" class="text-center u-padding-20px-769f u-color-hex-64748b-0640">ไม่พบการสแกนนิ้วนอกตารางเวรในรอบนี้</td></tr>`;
        return;
      }
      tbody.innerHTML = list.map(u => `
        <tr>
          <td>${fmtDateTh(u.punch_date)}</td>
          <td><strong>${deps.esc(u.full_name)}</strong> <small class="u-color-hex-64748b-0640">(${deps.esc(u.sap_id)})</small></td>
          <td class="text-center"><span class="att-badge muted">ตาราง: ${deps.esc(u.scheduled_code)}</span></td>
          <td class="text-center">${u.direction === 'IN' ? fmtTimeShort(u.punch_at) : '-'}</td>
          <td class="text-center">${u.direction === 'OUT' ? fmtTimeShort(u.punch_at) : '-'}</td>
          <td class="text-center"><span class="att-badge info">สแกนนอกตาราง (${deps.esc(u.direction)})</span></td>
          <td class="text-right">-</td>
          <td class="text-right">-</td>
          <td class="text-right">-</td>
          <td>พบสแกนเวลา ${deps.esc(u.punch_at)} ในวันที่ไม่มีเวรในตาราง (ตรวจสอบหากเป็น OT ด่วน)</td>
          <td class="text-center no-print">-</td>
        </tr>
      `).join('');
      return;
    }

    const records = (reconcile.shift_records || []).filter(r => {
      if (focusedStaffId && r.staff_id !== focusedStaffId) return false;
      return matchShiftRecordFilter(r, activeShiftFilter);
    });

    if (records.length === 0) {
      tbody.innerHTML = `<tr><td colspan="11" class="text-center u-padding-20px-769f u-color-hex-64748b-0640">ไม่พบรายการกะตามตัวกรองที่เลือก</td></tr>`;
      return;
    }

    tbody.innerHTML = records.map(r => {
      const inCell = r.check_in_at
        ? `<span>${fmtTimeShort(r.check_in_at)}${r.wrong_button_in ? ' <span class="att-mini-tag" title="กดปุ่ม Out แทน In">สลับปุ่ม</span>' : ''}</span>`
        : (r.raw_status === 'PENDING_IMPORT' ? '<span class="u-color-hex-94a3b8-5dcd">-</span>' : '<span class="u-color-hex-b91c1c-881d u-font-weight-600-eed0">ไม่พบสแกน</span>');
      const outCell = r.check_out_at
        ? `<span>${fmtTimeShort(r.check_out_at)}${r.wrong_button_out ? ' <span class="att-mini-tag" title="กดปุ่ม In แทน Out">สลับปุ่ม</span>' : ''}</span>`
        : (r.raw_status === 'PENDING_IMPORT' || r.raw_status === 'CROSS_CUTOFF_OUT'
          ? '<span class="u-color-hex-64748b-0640">รอไฟล์รอบถัดไป</span>'
          : '<span class="u-color-hex-b91c1c-881d u-font-weight-600-eed0">ไม่พบสแกน</span>');

      const impactTxt = r.deducted_pay > 0
        ? `<span class="u-color-hex-b91c1c-881d u-font-weight-700-e3ec">หัก -${fmtNum(r.deducted_pay)}</span>`
        : (r.held_pay > 0 ? `<span class="u-color-hex-b45309-6ddf u-font-weight-700-e3ec">ระงับ ${fmtNum(r.held_pay)}</span>` : '<span class="u-color-hex-94a3b8-5dcd">0</span>');

      const verifyInfo = r.verification
        ? `<div class="att-audit-sub">✅ โดย ${deps.esc(r.verification.verified_by)} • เหตุผล: ${deps.esc(r.verification.reason || '-')}</div>`
        : '';

      const canVerify = r.raw_status !== 'PENDING_IMPORT';

      return `
        <tr>
          <td class="u-white-space-nowrap-86ab">${fmtDateTh(r.work_date)}</td>
          <td><strong>${deps.esc(r.full_name)}</strong> <small class="u-color-hex-64748b-0640">(${deps.esc(r.sap_id || '-')})</small></td>
          <td class="text-center u-white-space-nowrap-86ab">
            <strong>${deps.esc(r.shift_code)}</strong>${r.is_overtime ? ' <span class="att-mini-tag ot">OT</span>' : ''}${r.duty_role === 'IN_CHARGE' ? ` ${ICONS.starImg(13, 'vertical-align:-0.16em;')}` : ''}
            <div class="u-font-size-11px-11a5 u-color-hex-64748b-0640">${deps.esc(r.expected_start)}–${deps.esc(r.expected_end)}</div>
          </td>
          <td class="text-center">${inCell}</td>
          <td class="text-center">${outCell}</td>
          <td class="text-center">${statusBadgeHtml(r)}</td>
          <td class="text-right">${fmtNum(r.scheduled_pay)}</td>
          <td class="text-right">${impactTxt}</td>
          <td class="text-right u-font-weight-700-e3ec u-color-hex-1d4ed8-a372">${fmtNum(r.net_pay)}</td>
          <td class="u-font-size-12px-6cb2 u-max-width-290px-0bf7">${deps.esc(r.deduction_note || '-')}${verifyInfo}</td>
          <td class="text-center no-print">
            ${canVerify ? `<button type="button" class="btn btn-outline btn-xs btn-att-open-verify"
              data-unit-id="${deps.esc(r.unit_id)}"
              data-staff-id="${deps.esc(r.staff_id)}"
              data-work-date="${deps.esc(r.work_date)}"
              data-shift-code="${deps.esc(r.shift_code)}">
              ${r.verification ? 'แก้ไขผล' : 'ตรวจสอบ/รับรอง'}
            </button>` : '-'}
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderReconcileView(reconcile) {
    lastReconcile = reconcile;
    renderActivePolicyPill(reconcile.policy);
    renderImportedFilesBar(reconcile);
    renderSapSuggestions(reconcile);
    renderKpiCards(reconcile);
    renderStaffSummaryTable(reconcile);
    renderShiftDetailTable(reconcile);
  }

  // ==================== API CALLS ====================

  async function loadPolicyOnly() {
    const res = await deps.api('/api/attendance/policy');
    if (res?.presets && typeof res.presets === 'object') {
      availablePresets = res.presets;
    }
    if (res?.policy) {
      populatePolicyForm(res.policy);
    }
    return res?.policy;
  }

  async function loadReconcileTab() {
    syncUnitDropdown();
    const unitId = getSelectedUnitId();
    const monthStr = getSelectedMonth();
    if (!unitId || !monthStr) return;

    const startDate = String(document.getElementById('att-start-date')?.value || '').trim();
    const endDate = String(document.getElementById('att-end-date')?.value || '').trim();
    const seq = ++activeReqSeq;

    const params = new URLSearchParams({ unitId, month: monthStr });
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate)) params.set('startDate', startDate);
    if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) params.set('endDate', endDate);

    try {
      const res = await deps.api(`/api/attendance/reconcile?${params.toString()}`);
      if (seq !== activeReqSeq) return;
      if (res?.reconcile) {
        currentPolicy = res.reconcile.policy;
        renderReconcileView(res.reconcile);
      }
    } catch (err) {
      deps.showToast(`⛔ โหลดข้อมูลตรวจสอบเวลาสแกนนิ้วไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  async function loadMasterTab() {
    try {
      await loadPolicyOnly();
    } catch (err) {
      deps.showToast(`⛔ โหลด Master เกณฑ์การลงเวลาไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  function openVerifyModal(unitId, staffId, workDate, shiftCode) {
    if (!lastReconcile) return;
    const rec = (lastReconcile.shift_records || []).find(
      r => r.unit_id === unitId && r.staff_id === staffId && r.work_date === workDate && r.shift_code === shiftCode
    );
    if (!rec) return;

    document.getElementById('att-v-unit-id').value = rec.unit_id;
    document.getElementById('att-v-staff-id').value = rec.staff_id;
    document.getElementById('att-v-work-date').value = rec.work_date;
    document.getElementById('att-v-shift-code').value = rec.shift_code;
    document.getElementById('att-v-decision').value = rec.verification?.decision || 'APPROVE_FULL';
    document.getElementById('att-v-reason').value = rec.verification?.reason || '';

    const stSum = (lastReconcile.staff_summaries || []).find(s => s.staff_id === rec.staff_id);
    const pol = lastReconcile.policy || {};
    const quotaWarn = rec.is_forgot_scan && stSum && stSum.waived_forgot_count >= pol.max_waived_forgot_per_month
      ? `<div class="u-margin-top-6px-fe7b u-padding-6px-8px-8c20 u-background-hex-fef2f2-60cd u-border-1px-solid-fecaca-8700 u-border-radius-6px-0dc8 u-color-hex-b91c1c-881d u-font-size-12px-6cb2">⚠️ บุคลากรนี้ใช้โควตาอนุโลมลืมสแกนไปแล้ว <strong>${stSum.waived_forgot_count}/${pol.max_waived_forgot_per_month}</strong> ครั้งในเดือนนี้ (เกณฑ์ Master: ${deps.esc(pol.over_quota_action)})</div>`
      : '';

    document.getElementById('att-v-summary').innerHTML = `
      <div><strong>${deps.esc(rec.full_name)}</strong> (SAP: ${deps.esc(rec.sap_id || '-')}) • วันที่ <strong>${fmtDateTh(rec.work_date)}</strong> กะ <strong>${deps.esc(rec.shift_code)}</strong> (${deps.esc(rec.expected_start)}–${deps.esc(rec.expected_end)})</div>
      <div class="u-margin-top-4px-96ad u-font-size-12-5px-6750 u-color-hex-334155-6944">
        สแกนเข้า: <strong>${rec.check_in_at ? fmtTimeShort(rec.check_in_at) : 'ไม่พบ'}</strong> |
        สแกนออก: <strong>${rec.check_out_at ? fmtTimeShort(rec.check_out_at) : 'ไม่พบ'}</strong> |
        สถานะ: <strong>${deps.esc(rec.status_label_th)}</strong> |
        ค่าตอบแทนกะ: <strong>${fmtNum(rec.scheduled_pay)} บาท</strong>
      </div>
      ${quotaWarn}
    `;

    document.getElementById('modal-att-verify').style.display = 'flex';
  }

  function exportCsv() {
    if (!lastReconcile) return;
    const pol = lastReconcile.policy || {};
    const headers = [
      'SAP ID', 'ชื่อ-สกุล', 'สายวิชาชีพ', 'กะที่ตรวจ', 'กะทั้งหมด', 'ตรงเวลา',
      'มาสาย(ครั้ง)', 'ออกก่อน(ครั้ง)', 'รวมนาทีสาย/ออกก่อน', 'ลืมสแกน(ครั้ง)',
      `อนุโลมลืมสแกน(โควตา ${pol.max_waived_forgot_per_month})`, 'ยอดตามตาราง(บาท)',
      'ยอดระงับรอยืนยัน(บาท)', 'ยอดหักตามเกณฑ์(บาท)', 'รายได้สุทธิ(บาท)'
    ];
    const rows = (lastReconcile.staff_summaries || []).map(st => [
      st.sap_id || '',
      st.full_name || '',
      st.staff_type || '',
      st.evaluated_shifts,
      st.total_work_shifts,
      st.on_time_count,
      st.late_count,
      st.early_out_count,
      st.late_minutes_total + st.early_out_minutes_total,
      st.forgot_scan_total,
      st.waived_forgot_count,
      st.scheduled_pay,
      st.held_pay,
      st.deducted_pay,
      st.net_verified_pay
    ]);
    const safeCsv = window.SmartNurseUI?.sanitizeCsvCell || (v => String(v ?? ''));
    const csvLines = [headers, ...rows].map(r => r.map(c => `"${String(safeCsv(c)).replace(/"/g, '""')}"`).join(','));
    const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Attendance_Payroll_${lastReconcile.unit.unit_code || lastReconcile.unit.unit_id}_${lastReconcile.month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    deps.showToast('📊 ส่งออกไฟล์ CSV สรุปเวลาสแกนนิ้วและรายได้สุทธิเรียบร้อยแล้ว', 'success');
  }

  async function exportDocx() {
    const unitId = getSelectedUnitId();
    const month = getSelectedMonth();
    const startDate = String(document.getElementById('att-start-date')?.value || '').trim() || null;
    const endDate = String(document.getElementById('att-end-date')?.value || '').trim() || null;
    const btn = document.getElementById('btn-att-export-docx');
    if (btn) btn.disabled = true;
    try {
      const headers = { 'Content-Type': 'application/json' };
      const tok = window.AuthSession?.getToken?.();
      if (tok) headers.Authorization = `Bearer ${tok}`;
      const res = await fetch('/api/attendance/report/docx', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ unit_id: unitId, month, startDate, endDate })
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Attendance_Payroll_${unitId}_${month}.docx`;
      a.click();
      URL.revokeObjectURL(url);
      deps.showToast('📄 ส่งออกรายงาน Word (.docx) เรียบร้อยแล้ว', 'success');
    } catch (err) {
      deps.showToast(`⛔ ส่งออกรายงาน Word ไม่สำเร็จ: ${err.message}`, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ==================== EVENT BINDINGS ====================

  function bindAttendanceRangeAndUploadEvents() {
    document.getElementById('btn-goto-att-master')?.addEventListener('click', () => {
      deps.switchMainTab?.('attendance-master');
    });

    document.getElementById('att-unit-select')?.addEventListener('change', () => {
      focusedStaffId = '';
      loadReconcileTab();
    });
    document.getElementById('att-month-input')?.addEventListener('change', () => {
      const startEl = document.getElementById('att-start-date');
      const endEl = document.getElementById('att-end-date');
      if (startEl) startEl.value = '';
      if (endEl) endEl.value = '';
      focusedStaffId = '';
      loadReconcileTab();
    });
    document.getElementById('att-start-date')?.addEventListener('change', () => loadReconcileTab());
    document.getElementById('att-end-date')?.addEventListener('change', () => loadReconcileTab());

    document.getElementById('btn-att-range-1-15')?.addEventListener('click', () => {
      const monthVal = getSelectedMonth();
      if (!monthVal) return;
      document.getElementById('att-start-date').value = `${monthVal}-01`;
      document.getElementById('att-end-date').value = `${monthVal}-15`;
      loadReconcileTab();
    });
    document.getElementById('btn-att-range-16-end')?.addEventListener('click', () => {
      const monthVal = getSelectedMonth();
      if (!monthVal) return;
      const [yearNum, monthPart] = monthVal.split('-').map(Number);
      const lastDay = new Date(Date.UTC(yearNum, monthPart, 0)).getUTCDate();
      document.getElementById('att-start-date').value = `${monthVal}-16`;
      document.getElementById('att-end-date').value = `${monthVal}-${String(lastDay).padStart(2, '0')}`;
      loadReconcileTab();
    });
    document.getElementById('btn-att-range-auto')?.addEventListener('click', () => {
      document.getElementById('att-start-date').value = '';
      document.getElementById('att-end-date').value = '';
      loadReconcileTab();
    });

    document.getElementById('att-file-input')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      const lbl = document.getElementById('att-file-label');
      if (lbl) {
        lbl.textContent = file
          ? `เลือกไฟล์แล้ว: ${file.name} (${Math.round(file.size / 1024).toLocaleString('en-US')} KB)`
          : 'คลิกเลือกไฟล์ .xlsx หรือ .csv จากเครื่องสแกนนิ้ว';
      }
    });

    document.getElementById('btn-att-upload')?.addEventListener('click', async () => {
      const inp = document.getElementById('att-file-input');
      const file = inp?.files?.[0];
      if (!file) {
        deps.showToast('⚠️ กรุณาเลือกไฟล์ .xlsx หรือ .csv ก่อนกดนำเข้า', 'warning');
        return;
      }
      const btn = document.getElementById('btn-att-upload');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ กำลังอ่านและนำเข้าข้อมูล...'; }
      try {
        const base64 = await window.SmartNurseUI.readFileAsDataUrl(file);
        const res = await deps.api('/api/attendance/import', {
          method: 'POST',
          body: JSON.stringify({ unit_id: getSelectedUnitId(), filename: file.name, file_base64: base64 })
        });
        if (res.minPunchAt && /^\d{4}-\d{2}/.test(res.minPunchAt)) {
          const fileMonth = res.minPunchAt.slice(0, 7);
          const mInp = document.getElementById('att-month-input');
          if (mInp && mInp.value !== fileMonth) {
            mInp.value = fileMonth;
            document.getElementById('att-start-date').value = '';
            document.getElementById('att-end-date').value = '';
          }
        }
        deps.showToast(
          `✅ นำเข้า "${file.name}" สำเร็จ: ${fmtNum(res.totalReceived)} รายการ (เพิ่มใหม่ ${fmtNum(res.insertedCount)} / ซ้ำข้าม ${fmtNum(res.duplicateSkippedCount)} / ${fmtNum(res.uniqueSapCount)} SAP ID)`,
          'success'
        );
        if (inp) inp.value = '';
        const lbl = document.getElementById('att-file-label');
        if (lbl) lbl.textContent = 'คลิกเลือกไฟล์ .xlsx หรือ .csv เพิ่มเติม (เช่น รอบ 16–31)';
        await loadReconcileTab();
      } catch (err) {
        deps.showToast(`⛔ นำเข้าไฟล์สแกนนิ้วไม่สำเร็จ: ${err.message}`, 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '📥 นำเข้าและคำนวณเปรียบเทียบทันที'; }
      }
    });

    document.getElementById('att-imported-files-bar')?.addEventListener('click', async (e) => {
      const delBtn = e.target.closest('.att-file-del');
      if (!delBtn) return;
      const sourceFile = delBtn.dataset.delFile || '';
      if (!confirm(`ต้องการล้างข้อมูลสแกนนิ้วดิบจากไฟล์ "${sourceFile}" ออกจากระบบใช่หรือไม่?`)) return;
      try {
        const res = await deps.api(`/api/attendance/punches?sourceFile=${encodeURIComponent(sourceFile)}`, { method: 'DELETE' });
        deps.showToast(`ล้างข้อมูลสแกนจาก "${sourceFile}" แล้ว (${fmtNum(res.removed)} รายการ)`, 'info');
        await loadReconcileTab();
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });

    document.getElementById('att-sap-suggest-tbody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('.btn-link-sap');
      if (!btn) return;
      const staffId = btn.dataset.staffId;
      let sapId = btn.dataset.suggestedSap || '';
      if (!sapId) {
        const manualInp = document.querySelector(`.att-manual-sap-input[data-manual-sap-for="${CSS.escape(staffId)}"]`);
        sapId = String(manualInp?.value || '').trim();
      }
      if (!sapId) {
        deps.showToast('⚠️ กรุณาระบุรหัส SAP ID ก่อนกดผูกข้อมูล', 'warning');
        return;
      }
      try {
        await deps.api('/api/attendance/link-sap', { method: 'POST', body: JSON.stringify({ staff_id: staffId, sap_id: sapId }) });
        deps.showToast(`🔗 ผูกรหัส SAP ID [${sapId}] สำเร็จ กำลังคำนวณเวลาสแกนใหม่...`, 'success');
        await loadReconcileTab();
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });
  }

  function bindAttendanceTableVerifyAndExportEvents() {
    document.getElementById('att-staff-search')?.addEventListener('input', () => {
      if (lastReconcile) renderStaffSummaryTable(lastReconcile);
    });
    document.getElementById('att-staff-filter')?.addEventListener('change', () => {
      if (lastReconcile) renderStaffSummaryTable(lastReconcile);
    });
    document.getElementById('att-staff-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-att-focus-staff');
      if (!btn) return;
      focusedStaffId = btn.dataset.staffId || '';
      activeShiftFilter = 'ALL';
      syncAttFilterDropdownUi(lastReconcile);
      if (lastReconcile) {
        renderStaffSummaryTable(lastReconcile);
        renderShiftDetailTable(lastReconcile);
      }
      document.getElementById('att-shift-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    document.getElementById('att-staff-focus-bar')?.addEventListener('click', (e) => {
      if (e.target.closest('#btn-att-clear-focus')) {
        focusedStaffId = '';
        if (lastReconcile) {
          renderStaffSummaryTable(lastReconcile);
          renderShiftDetailTable(lastReconcile);
        }
      }
    });

    const attFilterWrap = document.getElementById('att-shift-filter-pills');
    const attFilterToggle = document.getElementById('btn-att-filter-toggle');
    const closeAttFilterMenu = () => {
      if (!attFilterWrap) return;
      attFilterWrap.classList.remove('open');
      if (attFilterToggle) attFilterToggle.setAttribute('aria-expanded', 'false');
    };
    if (attFilterToggle && attFilterWrap) {
      attFilterToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !attFilterWrap.classList.contains('open');
        attFilterWrap.classList.toggle('open', willOpen);
        attFilterToggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });
      attFilterWrap.addEventListener('click', (e) => {
        const opt = e.target.closest('[data-att-filter]');
        if (!opt) return;
        activeShiftFilter = opt.dataset.attFilter || 'EXCEPTIONS';
        closeAttFilterMenu();
        syncAttFilterDropdownUi(lastReconcile);
        if (lastReconcile) renderShiftDetailTable(lastReconcile);
      });
      document.addEventListener('click', (e) => {
        if (!attFilterWrap.contains(e.target)) closeAttFilterMenu();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeAttFilterMenu();
      });
    }
    syncAttFilterDropdownUi(lastReconcile);

    document.getElementById('att-shift-tbody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-att-open-verify');
      if (!btn) return;
      openVerifyModal(btn.dataset.unitId, btn.dataset.staffId, btn.dataset.workDate, btn.dataset.shiftCode);
    });
    document.getElementById('att-v-reason-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-att-reason]');
      if (!chip) return;
      const textareaEl = document.getElementById('att-v-reason');
      if (textareaEl) textareaEl.value = chip.dataset.attReason || '';
    });
    document.getElementById('form-att-verify')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        unit_id: document.getElementById('att-v-unit-id').value,
        staff_id: document.getElementById('att-v-staff-id').value,
        work_date: document.getElementById('att-v-work-date').value,
        shift_code: document.getElementById('att-v-shift-code').value,
        decision: document.getElementById('att-v-decision').value,
        reason: document.getElementById('att-v-reason').value.trim()
      };
      try {
        await deps.api('/api/attendance/verify', { method: 'POST', body: JSON.stringify(payload) });
        document.getElementById('modal-att-verify').style.display = 'none';
        deps.showToast('✅ บันทึกผลการตรวจสอบเวลาและปรับยอดรายได้สุทธิเรียบร้อยแล้ว', 'success');
        await loadReconcileTab();
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });

    const attExportWrap = document.getElementById('att-export-dropdown-wrap');
    const attExportMenuBtn = document.getElementById('btn-att-export-menu');
    const closeAttExportMenu = () => {
      if (!attExportWrap) return;
      attExportWrap.classList.remove('open');
      if (attExportMenuBtn) attExportMenuBtn.setAttribute('aria-expanded', 'false');
    };
    if (attExportMenuBtn && attExportWrap) {
      attExportMenuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !attExportWrap.classList.contains('open');
        attExportWrap.classList.toggle('open', willOpen);
        attExportMenuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });
      document.addEventListener('click', (e) => {
        if (!attExportWrap.contains(e.target)) closeAttExportMenu();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeAttExportMenu();
      });
    }
    document.getElementById('btn-att-export-csv')?.addEventListener('click', () => { closeAttExportMenu(); exportCsv(); });
    document.getElementById('btn-att-export-docx')?.addEventListener('click', () => { closeAttExportMenu(); exportDocx(); });
  }

  function bindAttendancePolicyEvents() {
    const polForm = document.getElementById('form-attendance-policy');
    polForm?.addEventListener('input', syncConditionalPolicyBoxes);
    polForm?.addEventListener('change', syncConditionalPolicyBoxes);

    async function saveAttendancePolicyOnly(triggerBtn) {
      const payload = readPolicyForm();
      if (triggerBtn) triggerBtn.disabled = true;
      try {
        const res = await deps.api('/api/attendance/policy', { method: 'PUT', body: JSON.stringify({ policy: payload }) });
        if (res?.presets && typeof res.presets === 'object') availablePresets = res.presets;
        populatePolicyForm(res.policy);
        deps.showToast('บันทึกเกณฑ์การลงเวลาสแกนนิ้ว & การหักค่าตอบแทนเรียบร้อยแล้ว — ระบบพร้อมใช้คำนวณทันที', 'success');
      } catch (err) {
        deps.showToast(`⛔ บันทึกไม่สำเร็จ: ${err.message}`, 'error');
      } finally {
        if (triggerBtn) triggerBtn.disabled = false;
      }
    }

    polForm?.addEventListener('click', (e) => {
      const secBtn = e.target.closest('button[data-att-sec-save="attendance"]');
      if (secBtn) saveAttendancePolicyOnly(secBtn);
    });

    polForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveAllBtn = document.getElementById('btn-att-save-policy');
      if (saveAllBtn) saveAllBtn.disabled = true;
      const payload = readPolicyForm();
      try {
        const res = await deps.api('/api/attendance/policy', { method: 'PUT', body: JSON.stringify({ policy: payload }) });
        if (res?.presets && typeof res.presets === 'object') availablePresets = res.presets;
        populatePolicyForm(res.policy);
        if (typeof deps.saveHorizonPolicy === 'function') await deps.saveHorizonPolicy('ALL');
        if (typeof deps.saveAutoApprovePolicy === 'function') await deps.saveAutoApprovePolicy({ silent: true });
        deps.showToast('บันทึกเกณฑ์ทั้งหมดในหน้านี้เรียบร้อยแล้ว — ระบบพร้อมใช้งานทันที', 'success');
      } catch (err) {
        deps.showToast(`⛔ บันทึกเกณฑ์ไม่สำเร็จ: ${err.message}`, 'error');
      } finally {
        if (saveAllBtn) saveAllBtn.disabled = false;
      }
    });

    document.getElementById('att-policy-presets')?.addEventListener('change', async (e) => {
      const inp = e.target.closest('input[data-att-preset]');
      if (!inp || inp.disabled) return;
      const preset = inp.dataset.attPreset;
      if (!inp.checked) {
        inp.checked = true;
        syncPresetCheckboxes(currentPolicy, preset);
        return;
      }
      syncPresetCheckboxes(currentPolicy, preset);
      try {
        const res = await deps.api('/api/attendance/policy/preset', { method: 'POST', body: JSON.stringify({ preset }) });
        if (res?.presets && typeof res.presets === 'object') availablePresets = res.presets;
        populatePolicyForm(res.policy);
        syncPresetCheckboxes(res.policy, preset);
        deps.showToast('✅ โหลดและบันทึกชุดเกณฑ์สำเร็จรูปเรียบร้อยแล้ว', 'success');
      } catch (err) {
        syncPresetCheckboxes(currentPolicy);
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });
  }

  function bindEvents() {
    if (initialized) return;
    initialized = true;
    bindAttendanceRangeAndUploadEvents();
    bindAttendanceTableVerifyAndExportEvents();
    bindAttendancePolicyEvents();
  }

  window.AttendanceReconcileModule = {
    init(injectedDeps) {
      deps = injectedDeps;
      bindEvents();
    },
    loadReconcileTab,
    loadMasterTab
  };
})();
