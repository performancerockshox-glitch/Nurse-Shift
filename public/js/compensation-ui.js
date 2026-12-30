/**
 * Compensation Master, Formula Guide & Meal Allowance Groups UI Module
 * แยกออกมาจาก app.js ตามรูปแบบ Modular Strangler Refactor (Zero Regression)
 */
(function () {
  const { ICONS, POLICY_DEFAULTS } = window.SmartNurseUI;
  let deps = null;
  let bound = false;
  let bulkMealStaffCache = [];

  function init(injectedDeps) {
    deps = injectedDeps;
    if (bound) return;
    bound = true;
    bindEvents();
  }

  function renderExtraWorkShiftRateInputs() {
    if (!deps) return;
    const state = deps.getState();
    const container = document.getElementById('extra-work-shift-rates-container');
    if (!container) return;
    const extraWorkShifts = (state.shifts || []).filter(
      s => s.shift_category === 'WORK' && s.shift_code !== 'D' && s.shift_code !== 'N' && s.is_active !== false
    );
    if (extraWorkShifts.length === 0) {
      container.innerHTML = '';
      return;
    }
    container.innerHTML = extraWorkShifts.map(sh => {
      const codeEsc = deps.esc(sh.shift_code);
      const timeHint = (sh.start_time && sh.end_time) ? `${sh.start_time} – ${sh.end_time} น.` : '';
      return `
        <div class="rate-section-box u-padding-top-12px-c1ff" data-extra-shift-rate-code="${codeEsc}">
          <div class="rate-section-head">
            <span class="rate-shift-title" style="color:${deps.esc(sh.badge_color || '#0369a1')};">เวร ${codeEsc} — ${deps.esc(sh.shift_name_th)}${timeHint ? ` (${deps.esc(timeHint)})` : ''}</span>
            <span class="rate-unit-hint">บาท / กะ (${Number(sh.hours_count || 8)} ชม.)</span>
          </div>
          <div class="form-grid-4">
            <div class="form-row">
              <label><span class="rate-role-dot rn">RN</span> ค่าผลัดปกติ</label>
              <div class="rate-input-wrap">
                <input type="number" min="0" step="10" data-extra-rate-field="rn_allowance_rate" data-shift-code="${codeEsc}" value="${Number(sh.rn_allowance_rate || 0)}" />
                <span class="rate-currency">บาท</span>
              </div>
            </div>
            <div class="form-row">
              <label><span class="rate-role-dot pn">PN</span> ค่าผลัดปกติ</label>
              <div class="rate-input-wrap">
                <input type="number" min="0" step="10" data-extra-rate-field="pn_allowance_rate" data-shift-code="${codeEsc}" value="${Number(sh.pn_allowance_rate || 0)}" />
                <span class="rate-currency">บาท</span>
              </div>
            </div>
            <div class="form-row">
              <label><span class="rate-role-dot rn">RN</span> <span class="rate-ot-tag">ค่า OT พื้นฐาน</span></label>
              <div class="rate-input-wrap">
                <input type="number" min="0" step="10" data-extra-rate-field="rn_ot_rate" data-shift-code="${codeEsc}" value="${Number(sh.rn_ot_rate || 0)}" />
                <span class="rate-currency">บาท</span>
              </div>
            </div>
            <div class="form-row">
              <label><span class="rate-role-dot pn">PN</span> <span class="rate-ot-tag">ค่า OT พื้นฐาน</span></label>
              <div class="rate-input-wrap">
                <input type="number" min="0" step="10" data-extra-rate-field="pn_ot_rate" data-shift-code="${codeEsc}" value="${Number(sh.pn_ot_rate || 0)}" />
                <span class="rate-currency">บาท</span>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function getLiveCompensationSnapshot(fromFormInputs = false) {
    const state = deps.getState();
    const shiftD = (state.shifts || []).find(s => s.shift_code === 'D') || {};
    const shiftN = (state.shifts || []).find(s => s.shift_code === 'N') || {};
    const defComp = POLICY_DEFAULTS.DEFAULT_COMPENSATION_POLICY;
    const compPolicy = state.compensationPolicy || {};
    const readNum = (id, fallback) => {
      if (!fromFormInputs) return Number(fallback || 0);
      const el = document.getElementById(id);
      return el ? (Number(el.value) || 0) : Number(fallback || 0);
    };
    const dRn = readNum('rate-d-rn', shiftD.rn_allowance_rate ?? 0);
    const dPn = readNum('rate-d-pn', shiftD.pn_allowance_rate ?? 0);
    const dRnOt = readNum('rate-d-rn-ot', shiftD.rn_ot_rate ?? 0);
    const dPnOt = readNum('rate-d-pn-ot', shiftD.pn_ot_rate ?? 0);
    const nRn = readNum('rate-n-rn', shiftN.rn_allowance_rate ?? 0);
    const nPn = readNum('rate-n-pn', shiftN.pn_allowance_rate ?? 0);
    const nRnOt = readNum('rate-n-rn-ot', shiftN.rn_ot_rate ?? 0);
    const nPnOt = readNum('rate-n-pn-ot', shiftN.pn_ot_rate ?? 0);
    const rnIc = readNum('comp-rn-incharge', compPolicy.rn_in_charge_rate ?? defComp.rn_in_charge_rate);
    const pnIc = readNum('comp-pn-incharge', compPolicy.pn_in_charge_rate ?? defComp.pn_in_charge_rate);
    const stdHrs = Math.max(1, readNum('comp-std-hours', compPolicy.std_hours_per_day ?? defComp.std_hours_per_day));
    const otStackEl = document.getElementById('comp-ot-stack-mode');
    const holModeEl = document.getElementById('comp-holiday-pay-mode');
    const otCalcModeEl = document.getElementById('comp-ot-calc-mode');
    const otStack = fromFormInputs && otStackEl
      ? otStackEl.value === '1'
      : Boolean(compPolicy.ot_stack_shift_allowance ?? defComp.ot_stack_shift_allowance);
    const holidayPayMode = fromFormInputs && holModeEl
      ? (holModeEl.value === 'EXPLICIT_OT_ONLY' ? 'EXPLICIT_OT_ONLY' : 'AUTO_HOLIDAY_OT')
      : ((compPolicy.holiday_pay_mode || defComp.holiday_pay_mode) === 'EXPLICIT_OT_ONLY' ? 'EXPLICIT_OT_ONLY' : 'AUTO_HOLIDAY_OT');
    const otCalcMode = fromFormInputs && otCalcModeEl
      ? (otCalcModeEl.value === 'HOURLY_NET_EXCESS' ? 'HOURLY_NET_EXCESS' : 'SHIFT_FLAG')
      : ((compPolicy.ot_calc_mode || defComp.ot_calc_mode) === 'HOURLY_NET_EXCESS' ? 'HOURLY_NET_EXCESS' : 'SHIFT_FLAG');
    return { dRn, dPn, dRnOt, dPnOt, nRn, nPn, nRnOt, nPnOt, rnIc, pnIc, stdHrs, otStack, holidayPayMode, otCalcMode };
  }

  function buildCompensationFormulaHtml(snap) {
    const state = deps.getState();
    const fmt = (n) => Number(n || 0).toLocaleString();
    const evalData = state.rosterData?.evaluation || {};
    const stdWorkdays = Number(evalData.standardWorkdays || 0);
    const stdMonthlyHours = Number(evalData.standardMonthlyHours || 0);
    const stdMonthHint = stdWorkdays > 0
      ? `เดือน ${deps.formatThaiMonthLabel(state.currentMonth)}: ${stdWorkdays} วันทำการ × ${snap.stdHrs} ชม. = <strong>${stdMonthlyHours} ชม.</strong>`
      : `(จำนวนวันในเดือน − ส.-อา. − วันหยุดไทย) × ${snap.stdHrs} ชม.`;

    const rnDStar = snap.dRnOt + (snap.otStack ? snap.dRn : 0);
    const rnDiStar = rnDStar + snap.rnIc;
    const rnNStar = snap.nRnOt + (snap.otStack ? snap.nRn : 0);
    const rnNiStar = rnNStar + snap.rnIc;
    const pnDStar = snap.dPnOt + (snap.otStack ? snap.dPn : 0);
    const pnNStar = snap.nPnOt + (snap.otStack ? snap.nPn : 0);

    const mealGroups = (state.mealGroups || []).filter(g => g.is_active !== false);
    const mealSummaryText = mealGroups.length > 0
      ? mealGroups.slice(0, 2).map(g => `${deps.esc(g.group_name)} (D:${fmt(g.day_rate)} บาท / N:${fmt(g.night_rate)} บาท)`).join('<br>')
      : 'ยังไม่ได้ตั้งกลุ่มค่าอาหาร (ค่าเริ่มต้น 0 บาท — ตั้งค่าได้ที่การ์ดกลุ่มค่าอาหารด้านล่าง)';

    const otFormulaCode = snap.otCalcMode === 'HOURLY_NET_EXCESS'
      ? `ชั่วโมงเกินเกณฑ์ขั้นต่ำสุทธิ × (เรต OT กะ ÷ 12)${snap.otStack ? ' + ค่าผลัด' : ''}`
      : (snap.otStack
        ? 'ค่าเวร OT = ค่า OT พื้นฐาน + ค่าผลัดกะนั้น (บวกซ้ำ)'
        : 'ค่าเวร OT = ค่า OT พื้นฐาน (จ่ายเรตรวม ไม่บวกผลัดซ้ำ)');

    const starIconHtml = ICONS.starImg(13, 'vertical-align:-0.16em; margin:0 2px;');

    const thunderIconHtml = ICONS.thunderImg(14, 'vertical-align:-0.18em; margin:0 2px;');
    const holFormulaCode = snap.holidayPayMode === 'EXPLICIT_OT_ONLY'
      ? `เวรปกติวันหยุด = ค่าผลัดปกติ (จ่าย OT เฉพาะช่องที่ติ๊ก ${thunderIconHtml}OT)`
      : (snap.otStack
        ? 'เวรปกติวันหยุดไทย = ค่า OT พื้นฐาน + ค่าผลัด (คิดเรตพิเศษอัตโนมัติ)'
        : 'เวรปกติวันหยุดไทย = ค่า OT พื้นฐาน (คิดเรตพิเศษอัตโนมัติ)');

    return `
      <div class="formula-guide-grid">
        <div class="formula-item">
          <div class="formula-item-title"><span>1. ค่า${deps.esc(deps.DUTY_ROLE_LABELS.IN_CHARGE)} (${starIconHtml})</span></div>
          <div class="formula-item-code">จำนวนเวรติดดาว ${starIconHtml} × เรตหัวหน้าเวร</div>
          <div class="formula-item-note">RN = <strong>${fmt(snap.rnIc)} บาท/เวร</strong> • PN = <strong>${fmt(snap.pnIc)} บาท/เวร</strong> (จ่ายเพิ่มทั้งเวรปกติ Di/Ni และเวร OT Di*/Ni*)</div>
        </div>
        <div class="formula-item">
          <div class="formula-item-title"><span>2. ค่าผลัดปกติ (Regular Shift)</span></div>
          <div class="formula-item-code">จำนวนกะปกติ × เรตค่าผลัดของกะนั้น</div>
          <div class="formula-item-note">RN: กะ D = <strong>${fmt(snap.dRn)} บาท</strong>, กะ N = <strong>${fmt(snap.nRn)} บาท</strong><br>PN: กะ D = <strong>${fmt(snap.dPn)} บาท</strong>, กะ N = <strong>${fmt(snap.nPn)} บาท</strong></div>
        </div>
        <div class="formula-item">
          <div class="formula-item-title"><span>3. ค่าล่วงเวลา (OT) &amp; ค่าผลัด OT</span></div>
          <div class="formula-item-code">${otFormulaCode}</div>
          <div class="formula-item-note">RN OT พื้นฐาน: D=${fmt(snap.dRnOt)} บาท / N=${fmt(snap.nRnOt)} บาท<br>PN OT พื้นฐาน: D=${fmt(snap.dPnOt)} บาท / N=${fmt(snap.nPnOt)} บาท</div>
        </div>
        <div class="formula-item">
          <div class="formula-item-title"><span>4. กฎเวรวันหยุดนักขัตฤกษ์</span></div>
          <div class="formula-item-code">${holFormulaCode}</div>
          <div class="formula-item-note">อ้างอิงจากปฏิทินวันหยุดราชการ/นักขัตฤกษ์ในเมนู Master ปฏิทินวันหยุด</div>
        </div>
        <div class="formula-item">
          <div class="formula-item-title"><span>5. ค่าอาหารรายเวร (Meal Group)</span></div>
          <div class="formula-item-code">จำนวนกะ D × เรตอาหาร D + กะ N × เรตอาหาร N</div>
          <div class="formula-item-note">${mealSummaryText}</div>
        </div>
        <div class="formula-item">
          <div class="formula-item-title"><span>6. ชั่วโมงขั้นต่ำสุทธิรายเดือน (หักวันลาตามสิทธิ์)</span></div>
          <div class="formula-item-code">((วันทำการ − วันลา V/TRN/SICK) × ${snap.stdHrs} ชม.)</div>
          <div class="formula-item-note">${stdMonthHint} • ${snap.otCalcMode === 'HOURLY_NET_EXCESS' ? '<strong>คิดเงิน OT จากชม.สุทธิที่เกินเกณฑ์</strong>' : '<strong>คิดเงิน OT ตามป้ายเวร OT รายกะ</strong>'}</div>
        </div>
      </div>
      <div class="formula-example-bar">
        <div class="u-font-weight-700-e3ec u-color-hex-0f172a-46ba">ตัวอย่างยอดค่าตอบแทนต่อ 1 กะ (ยังไม่รวมค่าอาหาร):</div>
        <div class="formula-example-row">
          <span class="formula-chip"><strong class="rn">RN</strong> ปกติ: D = ${fmt(snap.dRn)} บาท | Di${starIconHtml}= ${fmt(snap.dRn + snap.rnIc)} บาท | N = ${fmt(snap.nRn)} บาท | Ni${starIconHtml}= ${fmt(snap.nRn + snap.rnIc)} บาท</span>
        </div>
        <div class="formula-example-row">
          <span class="formula-chip"><strong class="rn">RN</strong> เวร OT${thunderIconHtml}: D* = ${fmt(rnDStar)} บาท | Di*${starIconHtml}= ${fmt(rnDiStar)} บาท | N* = ${fmt(rnNStar)} บาท | Ni*${starIconHtml}= ${fmt(rnNiStar)} บาท</span>
        </div>
        <div class="formula-example-row">
          <span class="formula-chip"><strong class="pn">PN</strong> ปกติ: D = ${fmt(snap.dPn)} บาท | N = ${fmt(snap.nPn)} บาท &nbsp;•&nbsp; <strong class="pn">PN</strong> เวร OT${thunderIconHtml}: D* = ${fmt(pnDStar)} บาท | N* = ${fmt(pnNStar)} บาท</span>
        </div>
      </div>
      <div class="formula-total-bar">
        สูตรยอดรวมสุทธิรายบุคคล = ค่าหัวหน้าเวร (${starIconHtml}) + ค่าผลัดปกติ + ค่าเวรวันหยุด + ค่าล่วงเวลา OT${snap.otStack ? ' + ค่าผลัด OT' : ''} + ค่าอาหาร (ตามกลุ่มบุคลากร)
      </div>
    `;
  }

  function renderCompensationFormulaGuides(fromFormInputs = false) {
    if (!deps) return;
    const snap = getLiveCompensationSnapshot(fromFormInputs);
    const html = buildCompensationFormulaHtml(snap);
    const masterBody = document.getElementById('comp-formula-guide-body');
    if (masterBody) masterBody.innerHTML = html;

    const footNoteEl = document.getElementById('rate-policy-foot-note');
    const thunderIco = ICONS.thunderImg(14, 'vertical-align:-0.18em; margin:0 2px;');
    if (footNoteEl) {
      footNoteEl.innerHTML = snap.holidayPayMode === 'EXPLICIT_OT_ONLY'
        ? `โหมดปัจจุบัน: <strong>คิด OT เฉพาะเวรที่ติ๊ก ${thunderIco}OT</strong> (แบบ Excel รพ.) • ${snap.otStack ? '<strong>OT บวกค่าผลัดซ้ำ</strong>' : 'จ่ายเรต OT รวม'} • ค่าหัวหน้าเวร RN <strong>${snap.rnIc.toLocaleString()} บาท/เวร</strong>`
        : `โหมดปัจจุบัน: <strong>วันหยุดไทยคิดเรต OT อัตโนมัติ</strong> • ${snap.otStack ? '<strong>OT บวกค่าผลัดซ้ำ</strong>' : 'จ่ายเรต OT รวม'} • ค่าหัวหน้าเวร RN <strong>${snap.rnIc.toLocaleString()} บาท/เวร</strong>`;
    }

    const staffSummaryEl = document.getElementById('staff-formula-summary-line');
    if (staffSummaryEl) {
      const modeLabel = snap.holidayPayMode === 'EXPLICIT_OT_ONLY' ? `OT เฉพาะติ๊ก ${thunderIco}` : 'วันหยุดคิด OT อัตโนมัติ';
      const stackLabel = snap.otStack ? 'OT+ค่าผลัด' : 'เรต OT รวม';
      const starIco = ICONS.starImg(13, 'vertical-align:-0.16em; margin:0 2px;');
      staffSummaryEl.innerHTML = `RN: D <strong>${snap.dRn.toLocaleString()} บาท</strong> / N <strong>${snap.nRn.toLocaleString()} บาท</strong> / <span class="u-color-hex-ffcc00-9448 u-font-weight-700-e3ec">OT ${snap.dRnOt.toLocaleString()} บาท</span> / ${starIco}<strong>${snap.rnIc.toLocaleString()} บาท</strong> &nbsp;|&nbsp; PN: D <strong>${snap.dPn.toLocaleString()} บาท</strong> / N <strong>${snap.nPn.toLocaleString()} บาท</strong> / <span class="u-color-hex-ffcc00-9448 u-font-weight-700-e3ec">OT ${snap.dPnOt.toLocaleString()} บาท</span> &nbsp;•&nbsp; <span class="u-color-hex-0369a1-15cd u-font-weight-700-e3ec">${stackLabel} • ${modeLabel}</span>`;
    }
    const staffDetailBody = document.getElementById('staff-formula-detail-body');
    if (staffDetailBody) staffDetailBody.innerHTML = html;
  }

  function renderMealGroupSelectors() {
    if (!deps) return;
    const state = deps.getState();
    const groups = (state.mealGroups || []).filter(g => g.is_active !== false);
    const opts = '<option value="">— ใช้เรตค่าอาหารมาตรฐานกลาง —</option>' + groups.map(g =>
      `<option value="${deps.esc(g.group_id)}">${deps.esc(g.group_name)} (D: ${Number(g.day_rate || 0).toLocaleString()} บาท / N: ${Number(g.night_rate || 0).toLocaleString()} บาท)</option>`
    ).join('');
    ['bulk-mg-target-id'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      const prev = el.value;
      el.innerHTML = opts;
      if (prev && groups.some(g => g.group_id === prev)) el.value = prev;
    });
  }

  function resetMealGroupForm() {
    const editEl = document.getElementById('mg-edit-id');
    const nameEl = document.getElementById('mg-name');
    const dayEl = document.getElementById('mg-day-rate');
    const nightEl = document.getElementById('mg-night-rate');
    const descEl = document.getElementById('mg-desc');
    const titleEl = document.getElementById('mg-form-title');
    const cancelBtn = document.getElementById('btn-cancel-meal-group');
    if (editEl) editEl.value = '';
    if (nameEl) nameEl.value = '';
    if (dayEl) dayEl.value = '0';
    if (nightEl) nightEl.value = '0';
    if (descEl) descEl.value = '';
    if (titleEl) titleEl.textContent = '+ เพิ่มกลุ่มค่าอาหารใหม่';
    if (cancelBtn) cancelBtn.style.display = 'none';
  }

  function renderMealGroupsTable() {
    if (!deps) return;
    const state = deps.getState();
    const tbody = document.getElementById('meal-groups-tbody');
    if (!tbody) return;
    const groups = state.mealGroups || [];
    const isAdmin = Boolean(window.SmartNurseUI?.isAdminRole?.(state.currentUser));
    const formEl = document.getElementById('form-meal-group');
    if (formEl) formEl.style.display = isAdmin ? '' : 'none';
    if (groups.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center u-color-hex-64748b-0640 u-padding-16px-287f">ยังไม่มีกลุ่มค่าอาหาร — สามารถเพิ่มกลุ่มได้จากฟอร์มด้านบน</td></tr>';
      renderCompensationFormulaGuides(false);
      return;
    }
    tbody.innerHTML = groups.map(g => `
      <tr>
        <td><strong>${deps.esc(g.group_name)}</strong></td>
        <td class="text-right">${Number(g.day_rate || 0).toLocaleString()} บาท</td>
        <td class="text-right">${Number(g.night_rate || 0).toLocaleString()} บาท</td>
        <td class="text-center"><strong>${Number(g.staff_count || 0)}</strong> คน</td>
        <td class="u-color-hex-475569-0c43 u-font-size-12-5px-6750">${deps.esc(g.description || '-')}</td>
        <td class="text-center">
          ${isAdmin ? `
            <button type="button" class="btn btn-xs btn-float-blue" onclick="window.editMealGroup('${deps.esc(g.group_id)}')">แก้ไข</button>
            <button type="button" class="btn btn-xs q-step-minus" onclick="window.deleteMealGroup('${deps.esc(g.group_id)}')">ลบ</button>
          ` : '<span class="u-color-hex-94a3b8-5dcd u-font-size-12px-6cb2">ดูอย่างเดียว</span>'}
        </td>
      </tr>
    `).join('');
    renderCompensationFormulaGuides(false);
  }

  function updateBulkMealSelectedCount() {
    const count = document.querySelectorAll('#bulk-mg-staff-list input[type="checkbox"]:checked').length;
    const el = document.getElementById('bulk-mg-selected-count');
    if (el) el.textContent = `เลือกแล้ว ${count} คน`;
  }

  function renderBulkMealStaffList() {
    if (!deps) return;
    const state = deps.getState();
    const container = document.getElementById('bulk-mg-staff-list');
    if (!container) return;
    const searchQuery = String(document.getElementById('bulk-mg-search')?.value || '').trim().toLowerCase();
    const unitNameMap = Object.fromEntries((state.allUnits || state.units || []).map(u => [u.unit_id, u.unit_name]));
    const groupNameMap = Object.fromEntries((state.mealGroups || []).map(g => [g.group_id, g.group_name]));
    const filtered = bulkMealStaffCache.filter(s => {
      if (!searchQuery) return true;
      const uName = unitNameMap[s.primary_unit_id] || '';
      return `${s.full_name} ${s.nickname || ''} ${s.employee_code} ${s.staff_type} ${uName}`.toLowerCase().includes(searchQuery);
    });
    if (filtered.length === 0) {
      container.innerHTML = '<div class="u-text-align-center-91a8 u-color-hex-64748b-0640 u-padding-16px-287f">ไม่พบบุคลากรที่ตรงกับคำค้นหา</div>';
      updateBulkMealSelectedCount();
      return;
    }
    container.innerHTML = filtered.map(s => {
      const uName = unitNameMap[s.primary_unit_id] || 'ยังไม่สังกัด';
      const curGroup = s.meal_group_id ? (groupNameMap[s.meal_group_id] || s.meal_group_id) : 'เรตมาตรฐานกลาง';
      const roleColor = s.staff_type === 'RN' ? '#3730a3' : '#047857';
      return `
        <label class="assign-staff-item u-margin-0-1169 u-background-hex-ffffff-60b3">
          <input type="checkbox" value="${deps.esc(s.staff_id)}" onchange="window.updateBulkMealSelectedCount()" />
          <span style="font-weight:700; color:${roleColor}; min-width:28px;">${deps.esc(s.staff_type)}</span>
          <span class="assign-staff-meta u-flex-1-9744">
            <strong>${deps.esc(s.full_name)}${s.nickname ? ` (${deps.esc(s.nickname)})` : ''}</strong>
            <small>${deps.esc(s.employee_code)} • ${deps.esc(uName)}</small>
          </span>
          <span style="font-size:11.5px; color:${s.meal_group_id ? '#047857' : '#64748b'}; font-weight:600;">${deps.esc(curGroup)}</span>
        </label>
      `;
    }).join('');
    updateBulkMealSelectedCount();
  }

  async function openBulkMealGroupModal() {
    if (!deps) return;
    renderMealGroupSelectors();
    const res = await deps.api('/api/staff?activeOnly=true');
    bulkMealStaffCache = Array.isArray(res.data) ? res.data : [];
    const searchEl = document.getElementById('bulk-mg-search');
    if (searchEl) searchEl.value = '';
    renderBulkMealStaffList();
    document.getElementById('modal-bulk-meal-group').style.display = 'flex';
  }

  function bindEvents() {
    window.updateBulkMealSelectedCount = updateBulkMealSelectedCount;

    window.editMealGroup = function (groupId) {
      const state = deps.getState();
      const mealGroup = (state.mealGroups || []).find(x => x.group_id === groupId);
      if (!mealGroup) return;
      document.getElementById('mg-edit-id').value = mealGroup.group_id;
      document.getElementById('mg-name').value = mealGroup.group_name || '';
      document.getElementById('mg-day-rate').value = mealGroup.day_rate ?? 0;
      document.getElementById('mg-night-rate').value = mealGroup.night_rate ?? 0;
      document.getElementById('mg-desc').value = mealGroup.description || '';
      const titleEl = document.getElementById('mg-form-title');
      if (titleEl) titleEl.textContent = `แก้ไขกลุ่มค่าอาหาร: ${mealGroup.group_name}`;
      const cancelBtn = document.getElementById('btn-cancel-meal-group');
      if (cancelBtn) cancelBtn.style.display = 'inline-flex';
      document.getElementById('mg-name')?.focus();
    };

    window.deleteMealGroup = async function (groupId) {
      const state = deps.getState();
      const mealGroup = (state.mealGroups || []).find(x => x.group_id === groupId);
      if (!mealGroup) return;
      if (!confirm(`ยืนยันการลบกลุ่มค่าอาหาร "${mealGroup.group_name}"?\nบุคลากรในกลุ่มนี้ (${mealGroup.staff_count || 0} คน) จะถูกปรับกลับไปใช้เรตค่าอาหารมาตรฐานกลาง`)) return;
      try {
        const res = await deps.api(`/api/meal-groups/${encodeURIComponent(groupId)}`, { method: 'DELETE' });
        state.mealGroups = res.mealGroups || [];
        resetMealGroupForm();
        renderMealGroupSelectors();
        renderMealGroupsTable();
        deps.showToast(`ลบกลุ่มค่าอาหาร "${mealGroup.group_name}" เรียบร้อยแล้ว`, 'success');
        if (state.currentUnitId) await deps.refreshAllCurrentUnitViews();
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    };

    const formShiftRatesEl = document.getElementById('form-shift-rates');
    if (formShiftRatesEl) {
      formShiftRatesEl.addEventListener('input', () => renderCompensationFormulaGuides(true));
      formShiftRatesEl.addEventListener('change', () => renderCompensationFormulaGuides(true));
      formShiftRatesEl.addEventListener('submit', async (e) => {
        e.preventDefault();
        const state = deps.getState();
        try {
          const shiftsPayload = [
            {
              shift_code: 'D',
              rn_allowance_rate: Number(document.getElementById('rate-d-rn').value) || 0,
              pn_allowance_rate: Number(document.getElementById('rate-d-pn').value) || 0,
              rn_ot_rate: Number(document.getElementById('rate-d-rn-ot').value) || 0,
              pn_ot_rate: Number(document.getElementById('rate-d-pn-ot').value) || 0
            },
            {
              shift_code: 'N',
              rn_allowance_rate: Number(document.getElementById('rate-n-rn').value) || 0,
              pn_allowance_rate: Number(document.getElementById('rate-n-pn').value) || 0,
              rn_ot_rate: Number(document.getElementById('rate-n-rn-ot').value) || 0,
              pn_ot_rate: Number(document.getElementById('rate-n-pn-ot').value) || 0
            }
          ];
          document.querySelectorAll('#extra-work-shift-rates-container [data-extra-shift-rate-code]').forEach(box => {
            const code = box.dataset.extraShiftRateCode;
            if (!code) return;
            shiftsPayload.push({
              shift_code: code,
              rn_allowance_rate: Number(box.querySelector('[data-extra-rate-field="rn_allowance_rate"]')?.value) || 0,
              pn_allowance_rate: Number(box.querySelector('[data-extra-rate-field="pn_allowance_rate"]')?.value) || 0,
              rn_ot_rate: Number(box.querySelector('[data-extra-rate-field="rn_ot_rate"]')?.value) || 0,
              pn_ot_rate: Number(box.querySelector('[data-extra-rate-field="pn_ot_rate"]')?.value) || 0
            });
          });
          const defComp = POLICY_DEFAULTS.DEFAULT_COMPENSATION_POLICY;
          const policyPayload = {
            rn_in_charge_rate: Number(document.getElementById('comp-rn-incharge')?.value) || 0,
            pn_in_charge_rate: Number(document.getElementById('comp-pn-incharge')?.value) || 0,
            std_hours_per_day: Number(document.getElementById('comp-std-hours')?.value) || defComp.std_hours_per_day,
            ot_stack_shift_allowance: document.getElementById('comp-ot-stack-mode')?.value === '1',
            holiday_pay_mode: document.getElementById('comp-holiday-pay-mode')?.value || defComp.holiday_pay_mode,
            ot_calc_mode: document.getElementById('comp-ot-calc-mode')?.value || defComp.ot_calc_mode
          };
          const res = await deps.api('/api/compensation-master', {
            method: 'PUT',
            body: JSON.stringify({ policy: policyPayload, shifts: shiftsPayload })
          });
          if (res.policy) state.compensationPolicy = res.policy;
          deps.syncShiftMasterState(res.shifts || state.shifts, res.allShifts || state.allShifts);
          deps.showToast('💾 บันทึก Master อัตราค่าตอบแทนและนโยบายการคำนวณเรียบร้อยแล้ว', 'success');
          await deps.refreshAllCurrentUnitViews();
          deps.populateStaffAndRuleForms();
        } catch (err) {
          deps.showToast(`⛔ ${err.message}`, 'error');
        }
      });
    }

    document.getElementById('btn-toggle-staff-formula')?.addEventListener('click', () => {
      const body = document.getElementById('staff-formula-detail-body');
      const btn = document.getElementById('btn-toggle-staff-formula');
      if (!body || !btn) return;
      const isHidden = body.style.display === 'none';
      body.style.display = isHidden ? 'block' : 'none';
      btn.setAttribute('aria-expanded', isHidden ? 'true' : 'false');
      btn.textContent = isHidden ? 'ซ่อนรายละเอียดสูตร ▴' : 'ดูรายละเอียดสูตร ▾';
    });

    document.getElementById('form-meal-group')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const state = deps.getState();
      const editId = document.getElementById('mg-edit-id')?.value.trim() || '';
      const payload = {
        group_name: document.getElementById('mg-name')?.value.trim() || '',
        day_rate: Number(document.getElementById('mg-day-rate')?.value || 0),
        night_rate: Number(document.getElementById('mg-night-rate')?.value || 0),
        description: document.getElementById('mg-desc')?.value.trim() || ''
      };
      if (!payload.group_name) {
        deps.showToast('กรุณาระบุชื่อกลุ่มค่าอาหาร', 'error');
        return;
      }
      try {
        const url = editId ? `/api/meal-groups/${encodeURIComponent(editId)}` : '/api/meal-groups';
        const method = editId ? 'PUT' : 'POST';
        const res = await deps.api(url, { method, body: JSON.stringify(payload) });
        state.mealGroups = res.mealGroups || state.mealGroups;
        resetMealGroupForm();
        renderMealGroupSelectors();
        renderMealGroupsTable();
        deps.showToast(`บันทึกกลุ่มค่าอาหาร "${payload.group_name}" เรียบร้อยแล้ว`, 'success');
        if (state.currentUnitId) await deps.refreshAllCurrentUnitViews();
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });

    document.getElementById('btn-cancel-meal-group')?.addEventListener('click', resetMealGroupForm);

    document.getElementById('btn-open-bulk-meal-group')?.addEventListener('click', () => {
      openBulkMealGroupModal().catch(err => deps.showToast(`⛔ ${err.message}`, 'error'));
    });

    document.getElementById('bulk-mg-search')?.addEventListener('input', renderBulkMealStaffList);

    document.getElementById('btn-bulk-mg-select-all')?.addEventListener('click', () => {
      document.querySelectorAll('#bulk-mg-staff-list input[type="checkbox"]').forEach(cb => { cb.checked = true; });
      updateBulkMealSelectedCount();
    });

    document.getElementById('btn-bulk-mg-clear-all')?.addEventListener('click', () => {
      document.querySelectorAll('#bulk-mg-staff-list input[type="checkbox"]').forEach(cb => { cb.checked = false; });
      updateBulkMealSelectedCount();
    });

    document.getElementById('form-bulk-meal-group')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const state = deps.getState();
      const staffIds = Array.from(document.querySelectorAll('#bulk-mg-staff-list input[type="checkbox"]:checked'))
        .map(cb => cb.value)
        .filter(Boolean);
      if (staffIds.length === 0) {
        deps.showToast('กรุณาเลือกบุคลากรอย่างน้อย 1 คน', 'error');
        return;
      }
      const mealGroupId = document.getElementById('bulk-mg-target-id')?.value || null;
      try {
        const res = await deps.api('/api/meal-groups/bulk-assign', {
          method: 'POST',
          body: JSON.stringify({ staff_ids: staffIds, meal_group_id: mealGroupId })
        });
        state.mealGroups = res.mealGroups || state.mealGroups;
        document.getElementById('modal-bulk-meal-group').style.display = 'none';
        renderMealGroupSelectors();
        renderMealGroupsTable();
        deps.showToast(`อัปเดตกลุ่มค่าอาหารให้บุคลากร ${res.updatedCount || staffIds.length} คนเรียบร้อยแล้ว`, 'success');
        if (state.currentUnitId) await deps.refreshAllCurrentUnitViews();
      } catch (err) {
        deps.showToast(`⛔ ${err.message}`, 'error');
      }
    });
  }

  window.CompensationUiModule = {
    init,
    renderExtraWorkShiftRateInputs,
    renderCompensationFormulaGuides,
    renderMealGroupSelectors,
    resetMealGroupForm,
    renderMealGroupsTable,
    openBulkMealGroupModal
  };
})();
