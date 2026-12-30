/**
 * Frontend Controller: Strategic Nursing Workforce Planning & What-If Simulator
 * ทำงานร่วมกับ app.js ผ่าน window.WorkforcePlannerModule
 */
(function () {
  let deps = null;
  let initialized = false;
  let lastAnalysis = null;
  let lastSimulation = null;
  let activeRequestSeq = 0;

  const PRESETS = {
    EXPAND_IPD: {
      scenario_name: 'แผนขยายเตียงผู้ป่วยใน (IPD) +20 เตียง ระยะ 3 ปี',
      horizon_years: 3,
      add_ward_beds: 20,
      add_icu_beds: 0,
      target_bor_pct: 90,
      nhppd_uplift_pct: 5,
      target_ot_reduction_pct: 50,
      expected_turnover_pct: 6
    },
    NEW_ICU: {
      scenario_name: 'แผนเปิดหอผู้ป่วยวิกฤต (ICU) ใหม่ +10 เตียง ระยะ 2 ปี',
      horizon_years: 2,
      add_ward_beds: 0,
      add_icu_beds: 10,
      target_bor_pct: 85,
      nhppd_uplift_pct: 10,
      target_ot_reduction_pct: 40,
      expected_turnover_pct: 7
    },
    REDUCE_OT: {
      scenario_name: 'นโยบายลดการพึ่งพา OT 50% และป้องกัน Burnout (ระยะ 1 ปี)',
      horizon_years: 1,
      add_ward_beds: 0,
      add_icu_beds: 0,
      target_bor_pct: 85,
      nhppd_uplift_pct: 0,
      target_ot_reduction_pct: 50,
      expected_turnover_pct: 5
    },
    BASELINE: {
      scenario_name: 'ประเมินกรอบอัตรากำลังฐานปัจจุบัน (ไม่ขยายเตียง)',
      horizon_years: 1,
      add_ward_beds: 0,
      add_icu_beds: 0,
      target_bor_pct: 85,
      nhppd_uplift_pct: 0,
      target_ot_reduction_pct: 0,
      expected_turnover_pct: 6
    }
  };

  const { fmtNum, fmtSigned } = window.SmartNurseUI;

  function getSelectedMonth() {
    return window.SmartNurseUI.resolveMonthInputValue('wf-month-input', deps.getState());
  }

  function getSelectedUnitId() {
    return document.getElementById('wf-unit-filter')?.value || 'ALL';
  }

  function getSelectedMode() {
    return document.getElementById('wf-mode-select')?.value || 'SHIFT_BASED';
  }

  function readScenarioFromForm() {
    return {
      month: getSelectedMonth(),
      unitId: getSelectedUnitId(),
      calculation_mode: getSelectedMode(),
      scenario_name: String(document.getElementById('wf-sim-name')?.value || 'แผนยุทธศาสตร์อัตรากำลังพล').trim(),
      horizon_years: Number(document.getElementById('wf-sim-years')?.value || 3),
      add_ward_beds: Number(document.getElementById('wf-sim-add-ward')?.value || 0),
      add_icu_beds: Number(document.getElementById('wf-sim-add-icu')?.value || 0),
      target_bor_pct: Number(document.getElementById('wf-sim-bor')?.value || 85),
      nhppd_uplift_pct: Number(document.getElementById('wf-sim-uplift')?.value || 0),
      target_ot_reduction_pct: Number(document.getElementById('wf-sim-ot-reduce')?.value || 50),
      expected_turnover_pct: Number(document.getElementById('wf-sim-turnover')?.value || 6),
      rn_salary_monthly: Number(document.getElementById('wf-sim-rn-sal')?.value || 32000),
      pn_salary_monthly: Number(document.getElementById('wf-sim-pn-sal')?.value || 18000)
    };
  }

  function syncUnitFilterDropdown() {
    const sel = document.getElementById('wf-unit-filter');
    if (!sel) return;
    const state = deps.getState();
    const prev = sel.value || 'ALL';
    const units = Array.isArray(state.units) ? state.units : [];
    sel.innerHTML = `<option value="ALL">ทั้งองค์กร (รวมทุกแผนก — ${units.length} แผนก)</option>` +
      units.map(u => `<option value="${deps.esc(u.unit_id)}">${deps.esc(u.unit_name)} (${deps.esc(u.unit_type)})</option>`).join('');
    if (prev === 'ALL' || units.some(u => u.unit_id === prev)) {
      sel.value = prev;
    }
  }

  function populateProfileForm(profile) {
    if (!profile) return;
    const state = deps.getState();
    const canAdmin = Boolean(window.SmartNurseUI?.isAdminRole?.(state.currentUser));

    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el) {
        el.value = v;
        el.disabled = !canAdmin;
      }
    };
    setVal('wf-prof-workdays', profile.working_days_per_year);
    setVal('wf-prof-hoursday', profile.hours_per_working_day);
    setVal('wf-prof-relief', profile.relief_factor_pct);
    setVal('wf-prof-bor', profile.default_bor_pct);
    setVal('wf-prof-ot-thresh', profile.ot_burnout_threshold_pct);
    setVal('wf-prof-rn-sal', profile.rn_monthly_salary_cost);
    setVal('wf-prof-pn-sal', profile.pn_monthly_salary_cost);
    setVal('wf-prof-esc', profile.annual_salary_escalation_pct);

    const saveBtn = document.getElementById('btn-wf-save-profile');
    if (saveBtn) saveBtn.style.display = canAdmin ? '' : 'none';

    const tbody = document.getElementById('wf-unit-std-tbody');
    if (tbody && profile.unit_type_standards) {
      const typesOrder = ['WARD', 'ICU', 'ER', 'OPD', 'OR', 'LR', 'OTHER'];
      tbody.innerHTML = typesOrder.map(t => {
        const staffItem = profile.unit_type_standards[t];
        if (!staffItem) return '';
        const dis = canAdmin ? '' : 'disabled';
        return `
          <tr data-wf-std-type="${deps.esc(t)}">
            <td><strong>${deps.esc(t)}</strong> <small class="u-color-hex-64748b-0640">— ${deps.esc(staffItem.label_th || t)}</small></td>
            <td class="text-center"><input type="number" class="wf-std-input" data-field="nhppd" value="${deps.esc(staffItem.nhppd)}" min="1" max="30" step="0.5" ${dis} /></td>
            <td class="text-center"><input type="number" class="wf-std-input" data-field="target_rn_ratio_pct" value="${deps.esc(staffItem.target_rn_ratio_pct)}" min="20" max="100" step="1" ${dis} /></td>
            <td class="text-center"><input type="number" class="wf-std-input" data-field="default_bor_pct" value="${deps.esc(staffItem.default_bor_pct)}" min="10" max="120" step="1" ${dis} /></td>
          </tr>
        `;
      }).join('');
    }
  }

  function renderAnalysisSection(analysis) {
    if (!analysis) return;
    const { esc } = deps;
    const org = analysis.organization_summary;
    const profile = analysis.profile;

    const kpiGrid = document.getElementById('wf-kpi-grid');
    if (kpiGrid) {
      const gapCls = org.gap.total < -0.5 ? 'is-danger' : (org.gap.total > 1 ? 'is-success' : 'is-info');
      const otCls = org.ot_dependency_pct > profile.ot_burnout_threshold_pct || org.break_even_total_positions > 0 ? 'is-warn' : 'is-info';
      kpiGrid.innerHTML = `
        <div class="wf-kpi-card is-primary">
          <div class="wf-kpi-title">กำลังพลจริง (Active Staff)</div>
          <div class="wf-kpi-value">${fmtNum(org.actual_total)} <small>คน</small></div>
          <div class="wf-kpi-sub">
            <strong>RN ${org.actual_rn}</strong> • <strong>PN ${org.actual_pn}</strong> • Float Pool ${org.float_pool_count} คน<br/>
            สัดส่วน RN ${org.actual_rn_ratio_pct}% • พี่เลี้ยง (Head Nurse / Senior RN) ${org.mentor_ratio_pct}%
          </div>
        </div>
        <div class="wf-kpi-card is-teal">
          <div class="wf-kpi-title">กรอบที่ควรมีตามเกณฑ์ (Required FTE)</div>
          <div class="wf-kpi-value">${org.required_primary.total} <small>FTE</small></div>
          <div class="wf-kpi-sub">
            <strong>RN ${org.required_primary.rn}</strong> • <strong>PN ${org.required_primary.pn}</strong> (${org.total_beds} เตียง)<br/>
            Shift FTE: ${org.required_shift.total} | NHPPD FTE: ${org.required_nhppd.total}
          </div>
        </div>
        <div class="wf-kpi-card ${gapCls}">
          <div class="wf-kpi-title">ส่วนต่างอัตรากำลัง (Manpower Gap)</div>
          <div class="wf-kpi-value">${fmtSigned(org.gap.total)} <small>อัตรา</small></div>
          <div class="wf-kpi-sub">
            RN <strong>${fmtSigned(org.gap.rn)}</strong> • PN <strong>${fmtSigned(org.gap.pn)}</strong><br/>
            สถานะ: <strong>${esc(org.status_label_th)}</strong> (ขาด ${org.shortage_units_count}/${org.units_count} แผนก)
          </div>
        </div>
        <div class="wf-kpi-card ${otCls}">
          <div class="wf-kpi-title">ภาระ OT &amp; จุดคุ้มทุนเปิดกรอบเพิ่ม</div>
          <div class="wf-kpi-value">${fmtNum(org.annual_ot_cost_total)} <small>บ./ปี</small></div>
          <div class="wf-kpi-sub">
            <span class="u-color-hex-ffcc00-9448 u-font-weight-700-e3ec">OT ${org.monthly_ot_shifts} กะ/ด.</span> (${org.ot_dependency_pct}% • ≈ ${org.ot_equivalent_fte_total} FTE)<br/>
            คุ้มทุนเปิดกรอบ: <strong>RN ${org.break_even_rn_positions}</strong> / <strong>PN ${org.break_even_pn_positions}</strong> อัตรา
          </div>
        </div>
      `;
    }

    const subEl = document.getElementById('wf-analysis-subtitle');
    if (subEl) {
      subEl.textContent = `ฐานข้อมูลเดือน ${deps.formatThaiMonthLabel(analysis.month)} • วันทำการสุทธิ ${profile.working_days_per_year} วัน/ปี (${fmtNum(profile.productive_hours_per_year)} ชม./ปี) • Relief Factor ${profile.relief_factor_pct}% • ต้นทุนจ้าง RN ${fmtNum(profile.rn_monthly_salary_cost)} บ./ด. | PN ${fmtNum(profile.pn_monthly_salary_cost)} บ./ด.`;
    }

    const tbody = document.getElementById('wf-units-tbody');
    const tfoot = document.getElementById('wf-units-tfoot');
    if (tbody) {
      if (!analysis.units || analysis.units.length === 0) {
        tbody.innerHTML = '<tr><td colspan="11" class="u-text-align-center-91a8 u-padding-24px-ddaf u-color-hex-94a3b8-5dcd">ยังไม่มีข้อมูลแผนก/หอผู้ป่วยในระบบ</td></tr>';
      } else {
        tbody.innerHTML = analysis.units.map(u => {
          const gapCls = u.gap.total < -0.5 ? 'wf-gap-neg' : (u.gap.total > 1 ? 'wf-gap-pos' : '');
          const statusCls = `wf-st-${u.status_code.toLowerCase()}`;
          const alertsHtml = u.alerts.length > 0
            ? u.alerts.map(a => `<div class="wf-alert-line">• ${esc(a)}</div>`).join('')
            : '<div class="wf-ok-line">อัตรากำลังและภาระ OT อยู่ในเกณฑ์เหมาะสม</div>';
          return `
            <tr>
              <td>
                <strong>${esc(u.unit_name)}</strong>
                <div class="u-font-size-11px-11a5 u-color-hex-64748b-0640">${esc(u.unit_code)} • กะ D:${u.min_rn_day}/${u.min_pn_day} | N:${u.min_rn_night}/${u.min_pn_night}</div>
              </td>
              <td class="text-center">
                <strong>${esc(u.unit_type)}</strong>
                <div class="u-font-size-11px-11a5 u-color-hex-64748b-0640">${u.bed_or_room_count} เตียง (BOR ${u.bor_pct}%)</div>
              </td>
              <td class="text-center">
                <strong class="u-color-hex-1e3a8a-142d">${u.actual_rn} / ${u.actual_pn}</strong>
                <div class="u-font-size-11px-11a5 u-color-hex-64748b-0640">รวม ${u.actual_total} คน</div>
              </td>
              <td class="text-center">
                ${u.required_shift.rn} / ${u.required_shift.pn}
                <div class="u-font-size-11px-11a5 u-color-hex-64748b-0640">(${u.required_shift.total} FTE)</div>
              </td>
              <td class="text-center">
                ${u.required_nhppd.rn} / ${u.required_nhppd.pn}
                <div class="u-font-size-11px-11a5 u-color-hex-64748b-0640">(${u.required_nhppd.total} FTE • NHPPD ${u.nhppd})</div>
              </td>
              <td class="text-center ${gapCls}">
                <strong>${fmtSigned(u.gap.rn)} / ${fmtSigned(u.gap.pn)}</strong>
                <div class="u-font-size-11px-11a5">(${fmtSigned(u.gap.total)})</div>
              </td>
              <td class="text-center">
                <strong>${u.actual_rn_ratio_pct}%</strong>
                <div class="u-font-size-11px-11a5 u-color-hex-64748b-0640">เป้า ${u.target_rn_ratio_pct}%</div>
              </td>
              <td class="text-center" style="color:${u.ot_metrics.is_burnout_risk ? '#dc2626' : '#0f172a'};">
                <strong class="u-color-hex-ffcc00-9448">${u.ot_metrics.monthly_ot_shifts} กะ</strong>
                <div class="u-font-size-11px-11a5">(${u.ot_metrics.ot_dependency_pct}%)</div>
              </td>
              <td class="text-right">
                <strong>${fmtNum(u.ot_metrics.annual_ot_cost_total)}</strong>
                <div class="u-font-size-11px-11a5 u-color-hex-64748b-0640">เดือนนี้ ${fmtNum(u.ot_metrics.monthly_ot_pay_total)} บ.</div>
              </td>
              <td class="text-center">
                <strong>${u.ot_metrics.ot_equivalent_fte_total} FTE</strong>
                <div class="u-font-size-11px-11a5 u-color-hex-0f766e-96ca">คุ้มทุน RN:${u.ot_metrics.break_even_rn_positions} | PN:${u.ot_metrics.break_even_pn_positions}</div>
              </td>
              <td>
                <span class="wf-status-badge ${statusCls}">${esc(u.status_label_th)}</span>
                ${alertsHtml}
              </td>
            </tr>
          `;
        }).join('');
      }
    }

    if (tfoot) {
      const gapCls = org.gap.total < -0.5 ? 'wf-gap-neg' : (org.gap.total > 1 ? 'wf-gap-pos' : '');
      tfoot.innerHTML = `
        <tr class="u-background-hex-f1f5f9-1306 u-font-weight-700-e3ec">
          <td>รวมระดับองค์กร (${org.units_count} แผนก)</td>
          <td class="text-center">${org.total_beds} เตียง</td>
          <td class="text-center u-color-hex-1e3a8a-142d">${org.actual_rn} / ${org.actual_pn} (${org.actual_total})</td>
          <td class="text-center">${org.required_shift.rn} / ${org.required_shift.pn} (${org.required_shift.total})</td>
          <td class="text-center">${org.required_nhppd.rn} / ${org.required_nhppd.pn} (${org.required_nhppd.total})</td>
          <td class="text-center ${gapCls}">${fmtSigned(org.gap.rn)} / ${fmtSigned(org.gap.pn)} (${fmtSigned(org.gap.total)})</td>
          <td class="text-center">RN ${org.actual_rn_ratio_pct}%</td>
          <td class="text-center"><span class="u-color-hex-ffcc00-9448">${org.monthly_ot_shifts} กะ</span> (${org.ot_dependency_pct}%)</td>
          <td class="text-right">${fmtNum(org.annual_ot_cost_total)} บ./ปี</td>
          <td class="text-center">${org.ot_equivalent_fte_total} FTE (RN:${org.break_even_rn_positions} PN:${org.break_even_pn_positions})</td>
          <td>${esc(org.status_label_th)}</td>
        </tr>
      `;
    }

    // Skill-Mix & Clinical Ladder Health
    const skillStrip = document.getElementById('wf-skill-ladder-strip');
    if (skillStrip) {
      const ladderDist = analysis.ladder_distribution || {};
      const ssotLadders = window.SmartNurseUI?.getRuntimePolicy?.()?.allClinicalLadders
        || window.SmartNurseUI?.POLICY_DEFAULTS?.ALL_CLINICAL_LADDERS
        || ['HEAD', 'SR_RN', 'RN', 'NEW_RN', 'SR_PN', 'PN', 'NEW_PN'];
      const seniorSet = new Set(
        window.SmartNurseUI?.getRuntimePolicy?.()?.seniorClinicalLadders
        || window.SmartNurseUI?.POLICY_DEFAULTS?.SENIOR_CLINICAL_LADDERS
        || ['HEAD', 'SR_RN']
      );
      const formatLadder = (code) => window.SmartNurseUI?.getClinicalLadderShortLabel?.(code) || code;
      const ladderPills = ssotLadders
        .map(k => `<span class="wf-mini-chip ${seniorSet.has(k) ? 'is-senior' : (k.includes('PN') ? 'is-pn' : 'is-rn')}">${esc(formatLadder(k))}: <strong>${ladderDist[k] || 0}</strong></span>`)
        .join('');
      const topSkillsHtml = (analysis.top_skills || []).slice(0, 14)
        .map(s => `<span class="wf-mini-chip is-skill">${esc(s.skill_name)}: <strong>${s.count}</strong></span>`)
        .join('') || '<span class="u-color-hex-94a3b8-5dcd u-font-size-12px-6cb2">ยังไม่มีข้อมูลทักษะเฉพาะทาง</span>';
      skillStrip.innerHTML = `
        <div class="wf-skill-row">
          <div class="wf-skill-label">ระดับสมรรถนะ (Clinical Ladder) • พี่เลี้ยง/ชำนาญการ ${org.mentor_ratio_pct}%:</div>
          <div class="wf-chip-wrap">${ladderPills}</div>
        </div>
        <div class="wf-skill-row u-margin-top-10px-d2c1">
          <div class="wf-skill-label">ทักษะเฉพาะทางพร้อมปฏิบัติงาน (Active Pool):</div>
          <div class="wf-chip-wrap">${topSkillsHtml}</div>
        </div>
      `;
    }
  }

  function renderSimulationSection(sim) {
    const container = document.getElementById('wf-sim-results');
    if (!container || !sim) return;
    const { esc } = deps;
    const scenarioCfg = sim.scenario;
    const hiringSum = sim.hiring_summary;
    const budgetSum = sim.budget_summary;
    const projTarget = sim.projected_target;

    const netCls = budgetSum.total_net_budget_impact <= 0 ? 'is-success' : 'is-warn';
    const yearRowsHtml = (sim.yearly_projections || []).map(y => `
      <tr>
        <td class="text-center"><strong>${esc(y.phase_label)}</strong></td>
        <td class="text-center"><strong class="u-color-hex-1e3a8a-142d">+${y.new_positions_rn} / +${y.new_positions_pn}</strong> <small>(รวม +${y.new_positions_total})</small></td>
        <td class="text-center">${y.replacement_rn} / ${y.replacement_pn}</td>
        <td class="text-center"><strong>${y.total_recruitment_rn} / ${y.total_recruitment_pn}</strong></td>
        <td class="text-center">${y.projected_headcount_rn} / ${y.projected_headcount_pn} <strong>(${y.projected_headcount_total})</strong></td>
        <td class="text-right">${fmtNum(y.incremental_salary_budget)}</td>
        <td class="text-right u-color-hex-15803d-4a12 u-font-weight-700-e3ec">-${fmtNum(y.annual_ot_savings)}</td>
        <td class="text-right">${fmtNum(y.projected_remaining_ot_cost)}</td>
        <td class="text-right" style="font-weight:700; color:${y.net_budget_impact <= 0 ? '#15803d' : '#b45309'};">${fmtNum(y.net_budget_impact)}</td>
      </tr>
    `).join('');

    const recsHtml = (sim.recommendations || []).map(r => `<li>${esc(r)}</li>`).join('');

    container.innerHTML = `
      <div class="wf-kpi-grid">
        <div class="wf-kpi-card is-primary">
          <div class="wf-kpi-title">ขออนุมัติเปิดกรอบอัตรากำลังใหม่ (${scenarioCfg.horizon_years} ปี)</div>
          <div class="wf-kpi-value">+${hiringSum.net_new_total} <small>อัตรา</small></div>
          <div class="wf-kpi-sub">
            <strong>RN +${hiringSum.net_new_rn}</strong> • <strong>PN +${hiringSum.net_new_pn}</strong><br/>
            รับทดแทนลาออกอีก RN ${hiringSum.replacement_rn_total} / PN ${hiringSum.replacement_pn_total} (รวมสรรหา ${hiringSum.grand_recruitment_total} คน)
          </div>
        </div>
        <div class="wf-kpi-card is-teal">
          <div class="wf-kpi-title">เป้าหมายกำลังพลและจำนวนเตียงสิ้นแผน</div>
          <div class="wf-kpi-value">${projTarget.target_total} <small>FTE</small></div>
          <div class="wf-kpi-sub">
            RN ${projTarget.target_rn} • PN ${projTarget.target_pn}<br/>
            เตียงรวม ${sim.baseline.total_beds} ➔ <strong>${projTarget.total_beds} เตียง</strong> (IPD +${scenarioCfg.add_ward_beds}, ICU +${scenarioCfg.add_icu_beds})
          </div>
        </div>
        <div class="wf-kpi-card is-success">
          <div class="wf-kpi-title">งบค่า OT ที่ประหยัดได้ตลอด ${scenarioCfg.horizon_years} ปี</div>
          <div class="wf-kpi-value">${fmtNum(budgetSum.total_ot_savings)} <small>บาท</small></div>
          <div class="wf-kpi-sub">
            ลด OT ตามเป้าหมาย ${scenarioCfg.target_ot_reduction_pct}%<br/>
            งบเงินเดือนบุคลากรใหม่สะสม ${fmtNum(budgetSum.total_incremental_salary)} บาท
          </div>
        </div>
        <div class="wf-kpi-card ${netCls}">
          <div class="wf-kpi-title">ผลกระทบงบประมาณสุทธิ (${scenarioCfg.horizon_years} ปี)</div>
          <div class="wf-kpi-value">${fmtNum(budgetSum.total_net_budget_impact)} <small>บาท</small></div>
          <div class="wf-kpi-sub">
            เฉลี่ยสุทธิ <strong>${fmtNum(budgetSum.avg_annual_net_budget)} บาท/ปี</strong><br/>
            (งบเงินเดือนเพิ่ม หักลบ ค่า OT ที่ประหยัดได้)
          </div>
        </div>
      </div>

      <div class="table-responsive u-margin-top-12px-56f4">
        <table class="data-table wf-sim-table">
          <thead>
            <tr>
              <th class="text-center">ปีงบประมาณ</th>
              <th class="text-center">ขอเปิดกรอบใหม่<br/><small>(RN / PN)</small></th>
              <th class="text-center">รับทดแทนลาออก<br/><small>(RN / PN)</small></th>
              <th class="text-center">รวมสรรหาทั้งสิ้น<br/><small>(RN / PN)</small></th>
              <th class="text-center">กำลังพลสิ้นปี<br/><small>(RN / PN / รวม)</small></th>
              <th class="text-right">งบเงินเดือนเพิ่ม<br/><small>(บาท/ปี)</small></th>
              <th class="text-right">ประหยัดค่า OT<br/><small>(บาท/ปี)</small></th>
              <th class="text-right">ค่า OT คงเหลือ<br/><small>(บาท/ปี)</small></th>
              <th class="text-right">ผลกระทบงบสุทธิ<br/><small>(บาท/ปี)</small></th>
            </tr>
          </thead>
          <tbody>${yearRowsHtml}</tbody>
          <tfoot>
            <tr class="u-background-hex-f1f5f9-1306 u-font-weight-700-e3ec">
              <td class="text-center">รวมตลอด ${scenarioCfg.horizon_years} ปี</td>
              <td class="text-center u-color-hex-1e3a8a-142d">+${hiringSum.net_new_rn} / +${hiringSum.net_new_pn} (รวม +${hiringSum.net_new_total})</td>
              <td class="text-center">${hiringSum.replacement_rn_total} / ${hiringSum.replacement_pn_total}</td>
              <td class="text-center">${hiringSum.grand_recruitment_rn} / ${hiringSum.grand_recruitment_pn} (${hiringSum.grand_recruitment_total})</td>
              <td class="text-center">เป้า ${projTarget.target_rn} / ${projTarget.target_pn}</td>
              <td class="text-right">${fmtNum(budgetSum.total_incremental_salary)}</td>
              <td class="text-right u-color-hex-15803d-4a12">-${fmtNum(budgetSum.total_ot_savings)}</td>
              <td class="text-center">-</td>
              <td class="text-right" style="color:${budgetSum.total_net_budget_impact <= 0 ? '#15803d' : '#b45309'};">${fmtNum(budgetSum.total_net_budget_impact)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div class="wf-rec-box">
        <div class="wf-rec-title">📌 ข้อเสนอแนะเชิงนโยบายเพื่อนำเสนอผู้บริหาร / ขออนุมัติกรอบอัตรากำลัง</div>
        <ul class="wf-rec-list">${recsHtml}</ul>
      </div>
    `;
  }

  async function loadAnalysisAndSimulate({ syncSimSalariesFromProfile = false } = {}) {
    if (!deps) return;
    const reqSeq = ++activeRequestSeq;
    syncUnitFilterDropdown();
    const monthStr = getSelectedMonth();
    const unitId = getSelectedUnitId();
    const mode = getSelectedMode();

    try {
      const qs = new URLSearchParams({ month: monthStr, unitId, mode });
      const res = await deps.api(`/api/workforce/analysis?${qs.toString()}`);
      if (reqSeq !== activeRequestSeq) return;
      lastAnalysis = res.analysis;
      populateProfileForm(lastAnalysis.profile);
      if (syncSimSalariesFromProfile && lastAnalysis.profile) {
        const rnSalEl = document.getElementById('wf-sim-rn-sal');
        const pnSalEl = document.getElementById('wf-sim-pn-sal');
        const borEl = document.getElementById('wf-sim-bor');
        if (rnSalEl) rnSalEl.value = lastAnalysis.profile.rn_monthly_salary_cost;
        if (pnSalEl) pnSalEl.value = lastAnalysis.profile.pn_monthly_salary_cost;
        if (borEl && !borEl.dataset.touched) borEl.value = lastAnalysis.profile.default_bor_pct;
      }
      renderAnalysisSection(lastAnalysis);
      await runSimulation(false);
    } catch (err) {
      deps.showToast(`⛔ โหลดวิเคราะห์อัตรากำลังพลไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  async function runSimulation(notify = false) {
    if (!deps) return;
    try {
      const scenario = readScenarioFromForm();
      const res = await deps.api('/api/workforce/simulate', {
        method: 'POST',
        body: JSON.stringify(scenario)
      });
      lastAnalysis = res.analysis;
      lastSimulation = res.simulation;
      renderSimulationSection(lastSimulation);
      if (notify) {
        deps.showToast('✅ คำนวณผลจำลองแผนยุทธศาสตร์และประมาณการงบประมาณเรียบร้อยแล้ว', 'success');
      }
    } catch (err) {
      deps.showToast(`⛔ จำลองยุทธศาสตร์ไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  async function saveProfile(e) {
    e.preventDefault();
    if (!deps) return;
    const stdRows = document.querySelectorAll('#wf-unit-std-tbody tr[data-wf-std-type]');
    const unitStandards = {};
    stdRows.forEach(tr => {
      const typeKey = tr.dataset.wfStdType;
      unitStandards[typeKey] = {
        nhppd: Number(tr.querySelector('[data-field="nhppd"]')?.value || 5),
        target_rn_ratio_pct: Number(tr.querySelector('[data-field="target_rn_ratio_pct"]')?.value || 65),
        default_bor_pct: Number(tr.querySelector('[data-field="default_bor_pct"]')?.value || 85)
      };
    });

    const payload = {
      calculation_mode: getSelectedMode(),
      working_days_per_year: Number(document.getElementById('wf-prof-workdays')?.value || 220),
      hours_per_working_day: Number(document.getElementById('wf-prof-hoursday')?.value || 8),
      relief_factor_pct: Number(document.getElementById('wf-prof-relief')?.value || 15),
      default_bor_pct: Number(document.getElementById('wf-prof-bor')?.value || 85),
      ot_burnout_threshold_pct: Number(document.getElementById('wf-prof-ot-thresh')?.value || 15),
      rn_monthly_salary_cost: Number(document.getElementById('wf-prof-rn-sal')?.value || 32000),
      pn_monthly_salary_cost: Number(document.getElementById('wf-prof-pn-sal')?.value || 18000),
      annual_salary_escalation_pct: Number(document.getElementById('wf-prof-esc')?.value || 4),
      unit_type_standards: unitStandards
    };

    try {
      await deps.api('/api/workforce/profile', {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      deps.showToast('✅ บันทึกเกณฑ์มาตรฐานอัตรากำลังพลโรงพยาบาลรัฐเรียบร้อยแล้ว', 'success');
      await loadAnalysisAndSimulate({ syncSimSalariesFromProfile: true });
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    }
  }

  async function exportExecutiveDocx() {
    if (!deps) return;
    const state = deps.getState();
    const scenario = readScenarioFromForm();
    try {
      deps.showToast('กำลังสร้างรายงานผู้บริหารวางแผนอัตรากำลังพล (.docx)...', 'info');
      const headers = { 'Content-Type': 'application/json' };
      if (state.authToken) headers.Authorization = `Bearer ${state.authToken}`;
      const res = await fetch('/api/workforce/report/docx', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          month: scenario.month,
          unitId: scenario.unitId,
          calculation_mode: scenario.calculation_mode,
          include_simulation: true,
          scenario
        })
      });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const j = await res.json();
          if (j?.message) msg = j.message;
        } catch (_parseErr) { /* non-JSON error body, keep fallback message */ }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const fileName = window.SmartNurseUI.parseContentDispositionFilename(
        res.headers.get('Content-Disposition'),
        `รายงานวางแผนอัตรากำลังพลเชิงยุทธศาสตร์_${scenario.month}.docx`
      );
      window.SmartNurseUI.triggerBlobDownloadWithRevoke(blob, fileName);
      deps.showToast(`✅ ดาวน์โหลดรายงานผู้บริหาร (${fileName}) สำเร็จ`, 'success');
    } catch (err) {
      deps.showToast(`⛔ ส่งออกรายงานผู้บริหารไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  function applyPreset(presetKey) {
    const presetCfg = PRESETS[presetKey];
    if (!presetCfg) return;
    const setV = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.value = v;
    };
    setV('wf-sim-name', presetCfg.scenario_name);
    setV('wf-sim-years', String(presetCfg.horizon_years));
    setV('wf-sim-add-ward', presetCfg.add_ward_beds);
    setV('wf-sim-add-icu', presetCfg.add_icu_beds);
    setV('wf-sim-bor', presetCfg.target_bor_pct);
    setV('wf-sim-uplift', presetCfg.nhppd_uplift_pct);
    setV('wf-sim-ot-reduce', presetCfg.target_ot_reduction_pct);
    setV('wf-sim-turnover', presetCfg.expected_turnover_pct);
    runSimulation(true);
  }

  function bindEvents() {
    document.getElementById('wf-month-input')?.addEventListener('change', () => loadAnalysisAndSimulate());
    document.getElementById('wf-unit-filter')?.addEventListener('change', () => loadAnalysisAndSimulate());
    document.getElementById('wf-mode-select')?.addEventListener('change', () => loadAnalysisAndSimulate());

    const profileCard = document.getElementById('wf-profile-card');
    document.getElementById('btn-wf-toggle-profile')?.addEventListener('click', () => {
      if (!profileCard) return;
      profileCard.style.display = profileCard.style.display === 'none' ? '' : 'none';
    });

    document.getElementById('form-wf-profile')?.addEventListener('submit', saveProfile);
    document.getElementById('form-wf-simulate')?.addEventListener('submit', (e) => {
      e.preventDefault();
      runSimulation(true);
    });
    document.getElementById('wf-sim-bor')?.addEventListener('input', (e) => {
      e.target.dataset.touched = '1';
    });

    document.getElementById('wf-sim-presets')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-wf-preset]');
      if (!btn) return;
      applyPreset(btn.dataset.wfPreset);
    });

    const wfExportWrap = document.getElementById('wf-export-dropdown-wrap');
    const wfExportMenuBtn = document.getElementById('btn-wf-export-menu');
    const closeWfExportMenu = () => {
      if (!wfExportWrap) return;
      wfExportWrap.classList.remove('open');
      if (wfExportMenuBtn) wfExportMenuBtn.setAttribute('aria-expanded', 'false');
    };
    if (wfExportMenuBtn && wfExportWrap) {
      wfExportMenuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !wfExportWrap.classList.contains('open');
        wfExportWrap.classList.toggle('open', willOpen);
        wfExportMenuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });
      document.addEventListener('click', (e) => {
        if (!wfExportWrap.contains(e.target)) closeWfExportMenu();
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeWfExportMenu();
      });
    }
    document.getElementById('btn-wf-export-docx')?.addEventListener('click', () => {
      closeWfExportMenu();
      exportExecutiveDocx();
    });
  }

  window.WorkforcePlannerModule = {
    init(injectedDeps) {
      deps = injectedDeps;
      if (!initialized) {
        initialized = true;
        bindEvents();
      }
    },
    async loadTab() {
      if (!deps) return;
      const state = deps.getState();
      const monthInp = document.getElementById('wf-month-input');
      if (monthInp && !monthInp.value) {
        monthInp.value = state.currentMonth || (state.todayDate || '').slice(0, 7);
      }
      await loadAnalysisAndSimulate({ syncSimSalariesFromProfile: !lastAnalysis });
    }
  };
})();
