/**
 * Executive & Operations Command Dashboard (Type C)
 * - รวมภาพรวมผู้บริหาร + ความพร้อมรายหอผู้ป่วย + งบค่าตอบแทน & วินัยสแกนนิ้ว + Action Center + Audit ล่าสุด
 * - ใช้ข้อมูล Single Source of Truth จาก GET /api/dashboard/overview
 * - ป้องกัน DOM Race Condition ด้วย reqSeq และรองรับการกดข้ามไปยังโมดูลเป้าหมายทันที
 */
(function () {
  let deps = null;
  let initialized = false;
  let reqSeq = 0;
  let lastData = null;

  function fmtInt(n) {
    return Math.round(Number(n) || 0).toLocaleString('en-US');
  }

  function fmtMoney(n) {
    return `${fmtInt(n)} บาท`;
  }

  function fmtPct(n) {
    const val = Number(n);
    if (!Number.isFinite(val)) return '-';
    return `${val.toFixed(1).replace(/\.0$/, '')}%`;
  }

  function init(injectedDeps) {
    deps = injectedDeps;
    if (initialized) return;
    initialized = true;

    const unitSel = document.getElementById('dash-unit-filter');
    const monthInp = document.getElementById('dash-month-input');
    const refreshBtn = document.getElementById('btn-dash-refresh');
    const printBtn = document.getElementById('btn-dash-print');
    const gotoAuditsBtn = document.getElementById('btn-dash-goto-audits');
    const tabRoot = document.getElementById('tab-dashboard');

    unitSel?.addEventListener('change', () => {
      loadTab().catch(() => {});
    });

    monthInp?.addEventListener('change', () => {
      loadTab().catch(() => {});
    });

    refreshBtn?.addEventListener('click', () => {
      loadTab({ forceToast: true }).catch(() => {});
    });

    printBtn?.addEventListener('click', () => {
      window.print();
    });

    gotoAuditsBtn?.addEventListener('click', () => {
      deps?.navigateToTarget?.({ tabName: 'audits' });
    });

    // Event delegation สำหรับ Action Center และปุ่มเปิดตารางเวรรายหอผู้ป่วย
    tabRoot?.addEventListener('click', (e) => {
      const openUnitBtn = e.target.closest('[data-dash-open-unit]');
      if (openUnitBtn) {
        const unitId = openUnitBtn.dataset.dashOpenUnit || '';
        const targetTab = openUnitBtn.dataset.dashOpenTab || 'matrix';
        const monthVal = document.getElementById('dash-month-input')?.value || '';
        deps?.navigateToTarget?.({ tabName: targetTab, unitId, monthStr: monthVal });
        return;
      }

      const jumpBtn = e.target.closest('[data-dash-jump-tab]');
      if (jumpBtn) {
        const targetTab = jumpBtn.dataset.dashJumpTab || 'matrix';
        const unitId = jumpBtn.dataset.dashJumpUnit || '';
        const monthVal = document.getElementById('dash-month-input')?.value || '';
        deps?.navigateToTarget?.({ tabName: targetTab, unitId, monthStr: monthVal });
      }
    });
  }

  function syncToolbarDefaults(availableUnits) {
    const state = deps?.getState ? deps.getState() : {};
    const monthInp = document.getElementById('dash-month-input');
    if (monthInp && !monthInp.value) {
      const defMonth = state.currentMonth || (state.todayDate || '').slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(defMonth)) {
        monthInp.value = defMonth;
        monthInp.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    const unitSel = document.getElementById('dash-unit-filter');
    if (unitSel) {
      const units = Array.isArray(availableUnits) && availableUnits.length > 0
        ? availableUnits
        : (Array.isArray(state.units) ? state.units : []);
      const prevVal = unitSel.value || 'ALL';
      const opts = [
        `<option value="ALL">ทุกหอผู้ป่วย / แผนก (รวมทั้งโรงพยาบาล)</option>`,
        ...units.map(u => `<option value="${deps.esc(u.unit_id)}">${deps.esc(u.unit_name)} (${deps.esc(u.unit_code || u.unit_id)})</option>`)
      ].join('');
      unitSel.innerHTML = opts;
      if (prevVal === 'ALL' || units.some(u => u.unit_id === prevVal)) {
        unitSel.value = prevVal;
      } else {
        unitSel.value = 'ALL';
      }
    }
  }

  function renderLoadingState() {
    const kpiEl = document.getElementById('dash-kpi-grid');
    if (kpiEl && !lastData) {
      kpiEl.innerHTML = `
        <div class="wf-kpi-card"><div class="wf-kpi-title">กำลังโหลดข้อมูลภาพรวม...</div><div class="wf-kpi-value" style="color:#64748b;">—</div><div class="wf-kpi-sub">กำลังประมวลผลตารางเวรและรายได้สุทธิ</div></div>
        <div class="wf-kpi-card"><div class="wf-kpi-title">ความปลอดภัยตารางเวร</div><div class="wf-kpi-value" style="color:#64748b;">—</div><div class="wf-kpi-sub">กำลังตรวจสอบกฎความปลอดภัย</div></div>
        <div class="wf-kpi-card"><div class="wf-kpi-title">งานค้างรอดำเนินการ</div><div class="wf-kpi-value" style="color:#64748b;">—</div><div class="wf-kpi-sub">กำลังดึงคำขอและรายการสแกนนิ้ว</div></div>
        <div class="wf-kpi-card"><div class="wf-kpi-title">งบค่าตอบแทนเดือนนี้</div><div class="wf-kpi-value" style="color:#64748b;">—</div><div class="wf-kpi-sub">กำลังสรุปรายได้สุทธิ</div></div>
      `;
    }
  }

  function renderKpis(data) {
    const el = document.getElementById('dash-kpi-grid');
    if (!el) return;
    const s = data.summary || {};
    const today = s.today || {};
    const act = s.actions || {};
    const pay = s.payroll || {};
    const att = s.attendance || {};

    const focusDateLabel = data.is_today_in_month
      ? `วันนี้ (${deps.formatDMY(data.focus_date)})`
      : `วันที่ ${deps.formatDMY(data.focus_date)}`;

    // Card 1: กำลังพล & ขึ้นเวร
    const missingIcHint = today.missing_in_charge > 0
      ? `<span style="color:#b45309; font-weight:700;">ขาดหัวหน้าเวร ${fmtInt(today.missing_in_charge)} กะ</span>`
      : `<span style="color:#15803d; font-weight:600;">มีหัวหน้าเวรครบ</span>`;

    // Card 2: ความปลอดภัย & ประกาศตาราง
    const critCount = Number(s.critical_count || 0);
    const warnCount = Number(s.warning_count || 0);
    const safetyColor = critCount > 0 ? '#dc2626' : (warnCount > 0 ? '#b45309' : '#15803d');
    const safetyHeadline = critCount > 0
      ? `วิกฤต ${fmtInt(critCount)} จุด`
      : (warnCount > 0 ? `แจ้งเตือน ${fmtInt(warnCount)} จุด` : 'ผ่านเกณฑ์ครบ');

    // Card 3: งานค้างรอดำเนินการ
    const pendingSwaps = Number(act.pending_swaps || 0);
    const forgotPending = Number(act.forgot_scan_pending || 0);
    const pendingTotal = pendingSwaps + forgotPending;
    const pendingColor = pendingTotal > 0 ? '#b45309' : '#15803d';

    // Card 4: งบค่าตอบแทน & สุทธิ
    const hasBio = Boolean(att.has_biometric_data);
    const mainMoneyVal = hasBio ? pay.total_net_pay : pay.total_scheduled_pay;
    const mainMoneyTitle = hasBio ? 'ยอดจ่ายสุทธิจริง (หลังตรวจสแกนนิ้ว)' : 'ประมาณการค่าตอบแทนตามตารางเวร';
    const moneySubParts = [
      `ตามตาราง ${fmtMoney(pay.total_scheduled_pay)}`,
      `OT ${fmtPct(pay.ot_share_pct)}`
    ];
    if (hasBio && (pay.total_deducted_pay > 0 || pay.total_held_pay > 0)) {
      moneySubParts.push(`หัก/ระงับ ${fmtMoney(pay.total_deducted_pay + pay.total_held_pay)}`);
    }

    el.innerHTML = `
      <div class="wf-kpi-card">
        <div class="wf-kpi-title" style="color:#1d4ed8;">กำลังพล &amp; ขึ้นเวร (${deps.esc(focusDateLabel)})</div>
        <div class="wf-kpi-value" style="color:#1d4ed8;">${fmtInt(s.total_staff)} คน</div>
        <div class="wf-kpi-sub">
          RN <strong>${fmtInt(s.rn_count)}</strong> • PN <strong>${fmtInt(s.pn_count)}</strong> (${fmtInt(s.unit_count)} แผนก / ${fmtInt(s.total_beds)} เตียง)<br>
          กะ D <strong>${fmtInt(today.total_d)}</strong> คน • กะ N <strong>${fmtInt(today.total_n)}</strong> คน • ${missingIcHint}
        </div>
      </div>

      <div class="wf-kpi-card">
        <div class="wf-kpi-title" style="color:${safetyColor};">ความปลอดภัย &amp; สถานะตารางเวร</div>
        <div class="wf-kpi-value" style="color:${safetyColor};">${safetyHeadline}</div>
        <div class="wf-kpi-sub">
          ประกาศแล้ว <strong>${fmtInt(s.published_units)}/${fmtInt(s.unit_count)}</strong> แผนก • ร่าง ${fmtInt(s.draft_units)} • ว่าง ${fmtInt(s.empty_units)}<br>
          วิกฤต <strong>${fmtInt(critCount)}</strong> จุด • แจ้งเตือน <strong>${fmtInt(warnCount)}</strong> จุด
        </div>
      </div>

      <div class="wf-kpi-card">
        <div class="wf-kpi-title" style="color:${pendingColor};">งานค้างรออนุมัติ / รับรองเวลา</div>
        <div class="wf-kpi-value" style="color:${pendingColor};">${fmtInt(pendingTotal)} รายการ</div>
        <div class="wf-kpi-sub">
          คำขอจอง/หยุด/แลกเวร <strong>${fmtInt(pendingSwaps)}</strong> รายการ<br>
          ลืมสแกนนิ้วรอรับรอง <strong>${fmtInt(forgotPending)}</strong> กะ
        </div>
      </div>

      <div class="wf-kpi-card">
        <div class="wf-kpi-title" style="color:#15803d;">${mainMoneyTitle}</div>
        <div class="wf-kpi-value" style="color:#15803d;">${fmtMoney(mainMoneyVal)}</div>
        <div class="wf-kpi-sub">
          ${moneySubParts.join(' • ')}<br>
          รวม ${fmtInt(pay.total_shifts)} กะ (OT ${fmtInt(pay.total_ot_shifts)} กะ • ${fmtInt(pay.total_hours)} ชม.)
        </div>
      </div>
    `;
  }

  function renderAnalytics(data) {
    const el = document.getElementById('dash-analytics-body');
    if (!el) return;
    const pay = data.summary?.payroll || {};
    const att = data.summary?.attendance || {};

    const totalCost = Math.max(0, Number(pay.total_scheduled_pay || 0));
    const costSegments = [
      { key: 'reg', label: 'ค่าผลัดปกติ & วันหยุด', val: Number(pay.regular_pay || 0) + Number(pay.holiday_pay || 0), color: '#2563eb' },
      { key: 'ot', label: 'ค่าล่วงเวลา (OT + ผลัด OT)', val: Number(pay.ot_pay || 0), color: '#d97706' },
      { key: 'ic', label: 'ค่าหัวหน้าเวร (In-Charge)', val: Number(pay.in_charge_pay || 0), color: '#7c3aed' },
      { key: 'meal', label: 'ค่าอาหารรายเวร', val: Number(pay.meal_pay || 0), color: '#16a34a' }
    ];

    const costBarHtml = totalCost > 0
      ? costSegments
          .filter(seg => seg.val > 0)
          .map(seg => {
            const pct = (seg.val / totalCost) * 100;
            return `<div class="dash-bar-seg" style="width:${pct.toFixed(2)}%; background:${seg.color};" title="${deps.esc(seg.label)}: ${fmtMoney(seg.val)} (${fmtPct(pct)})"></div>`;
          }).join('')
      : `<div class="dash-bar-empty">ยังไม่มีข้อมูลตารางเวรในเดือนที่เลือก</div>`;

    const costLegendHtml = costSegments.map(seg => {
      const pct = totalCost > 0 ? (seg.val / totalCost) * 100 : 0;
      return `
        <div class="dash-legend-item">
          <span class="dash-dot" style="background:${seg.color};"></span>
          <span class="dash-legend-label">${deps.esc(seg.label)}</span>
          <strong class="dash-legend-val">${fmtMoney(seg.val)}</strong>
          <span class="dash-legend-pct">(${fmtPct(pct)})</span>
        </div>
      `;
    }).join('');

    const checked = Number(att.checked_shifts || 0);
    let attSectionHtml = '';
    if (!att.has_biometric_data || checked === 0) {
      attSectionHtml = `
        <div class="dash-empty-box">
          <div>
            <strong>ยังไม่มีไฟล์สแกนนิ้วในเดือนนี้</strong>
            <div class="dash-muted-sub">นำเข้าไฟล์เครื่องสแกน (.xlsx / .csv) เพื่อวิเคราะห์อัตราตรงเวลา มาสาย ออกก่อน และยอดสุทธิจริง</div>
          </div>
          <button type="button" class="btn btn-outline btn-xs" data-dash-jump-tab="attendance">ไปหน้านำเข้าไฟล์สแกน</button>
        </div>
      `;
    } else {
      const attSegs = [
        { label: 'สแกนครบตรงเวลา', val: Number(att.on_time_shifts || 0), color: '#16a34a' },
        { label: 'มาสาย / ออกก่อน', val: Number(att.late_or_early_total || 0), color: '#ea580c' },
        { label: 'ลืมสแกนเข้า/ออก', val: Number(att.forgot_scan_shifts || 0), color: '#dc2626' }
      ];
      const attBarHtml = attSegs
        .filter(seg => seg.val > 0)
        .map(seg => {
          const pct = (seg.val / checked) * 100;
          return `<div class="dash-bar-seg" style="width:${pct.toFixed(2)}%; background:${seg.color};" title="${deps.esc(seg.label)}: ${fmtInt(seg.val)} กะ (${fmtPct(pct)})"></div>`;
        }).join('');

      attSectionHtml = `
        <div class="dash-section-head-row">
          <span class="dash-sub-title">วินัยการลงเวลาสแกนนิ้ว (ตรวจแล้ว ${fmtInt(checked)} กะ)</span>
          <span style="font-size:12.5px; font-weight:700; color:#15803d;">ตรงเวลา ${fmtPct(att.on_time_rate_pct)}</span>
        </div>
        <div class="dash-bar-track">${attBarHtml}</div>
        <div class="dash-legend-grid">
          ${attSegs.map(seg => `
            <div class="dash-legend-item">
              <span class="dash-dot" style="background:${seg.color};"></span>
              <span class="dash-legend-label">${deps.esc(seg.label)}</span>
              <strong class="dash-legend-val">${fmtInt(seg.val)} กะ</strong>
              <span class="dash-legend-pct">(${fmtPct((seg.val / checked) * 100)})</span>
            </div>
          `).join('')}
          <div class="dash-legend-item">
            <span class="dash-dot" style="background:#0284c7;"></span>
            <span class="dash-legend-label">รับรองเวลาแล้ว / นอกตาราง</span>
            <strong class="dash-legend-val">${fmtInt(att.verified_shifts)} / ${fmtInt(att.unscheduled_count)}</strong>
          </div>
        </div>
        <div class="dash-att-foot">
          <span>หักมาสาย/ออกก่อน: <strong style="color:#dc2626;">${fmtMoney(pay.total_deducted_pay)}</strong></span>
          <span>ระงับจ่ายรอลืมสแกน: <strong style="color:#b45309;">${fmtMoney(pay.total_held_pay)}</strong></span>
          <span>ยอดจ่ายสุทธิจริง: <strong style="color:#15803d;">${fmtMoney(pay.total_net_pay)}</strong></span>
        </div>
      `;
    }

    el.innerHTML = `
      <div class="dash-analytics-block">
        <div class="dash-section-head-row">
          <span class="dash-sub-title">โครงสร้างงบค่าตอบแทนตามตารางเวร</span>
          <strong style="font-size:13px; color:#0f172a;">รวม ${fmtMoney(totalCost)}</strong>
        </div>
        <div class="dash-bar-track">${costBarHtml}</div>
        <div class="dash-legend-grid">${costLegendHtml}</div>
      </div>
      <div class="dash-divider"></div>
      <div class="dash-analytics-block">${attSectionHtml}</div>
    `;
  }

  function renderActionCenter(data) {
    const el = document.getElementById('dash-action-list');
    const badgeEl = document.getElementById('dash-action-count-badge');
    if (!el) return;
    const items = Array.isArray(data.action_items) ? data.action_items : [];

    if (badgeEl) {
      badgeEl.textContent = `${fmtInt(items.length)} รายการ`;
      badgeEl.style.color = items.some(i => i.severity === 'CRITICAL')
        ? '#dc2626'
        : (items.length > 0 ? '#b45309' : '#15803d');
    }

    if (items.length === 0) {
      el.innerHTML = `
        <div class="dash-all-clear">
          <img src="/assets/check.png" alt="" width="24" height="24" style="object-fit:contain; flex-shrink:0;" />
          <div>
            <strong>ไม่มีงานค้างด่วนหรือข้อผิดพลาดวิกฤต</strong>
            <div class="dash-muted-sub">ตารางเวร คำขอ และการตรวจสอบเวลาในขอบเขตที่เลือกอยู่ในเกณฑ์เรียบร้อย</div>
          </div>
        </div>
      `;
      return;
    }

    el.innerHTML = items.slice(0, 12).map(item => {
      const sev = String(item.severity || 'INFO').toUpperCase();
      const sevClass = sev === 'CRITICAL' ? 'sev-crit' : (sev === 'WARN' ? 'sev-warn' : 'sev-info');
      const sevLabel = sev === 'CRITICAL' ? 'วิกฤต' : (sev === 'WARN' ? 'รอดำเนินการ' : 'ข้อสังเกต');
      return `
        <div class="dash-action-item ${sevClass}">
          <div class="dash-action-main">
            <div class="dash-action-title">
              <span class="dash-sev-tag ${sevClass}">${sevLabel}</span>
              <span>${deps.esc(item.title)}</span>
            </div>
            <div class="dash-action-detail">${deps.esc(item.detail || '')}</div>
          </div>
          <button type="button" class="btn btn-outline btn-xs dash-action-btn"
            data-dash-jump-tab="${deps.esc(item.target_tab || 'matrix')}"
            data-dash-jump-unit="${deps.esc(item.unit_id || '')}">
            ${deps.esc(item.cta_label || 'เปิดดู')} →
          </button>
        </div>
      `;
    }).join('');
  }

  function renderWardTable(data) {
    const tbody = document.getElementById('dash-wards-tbody');
    const subEl = document.getElementById('dash-wards-subtitle');
    if (!tbody) return;
    const wards = Array.isArray(data.wards) ? data.wards : [];

    if (subEl) {
      const dayLbl = data.is_today_in_month
        ? `โฟกัสการขึ้นเวรวันนี้ (${deps.formatDMY(data.focus_date)})`
        : `โฟกัสการขึ้นเวรวันที่ ${deps.formatDMY(data.focus_date)} (ต้นเดือนที่เลือก)`;
      subEl.textContent = `${dayLbl} • เปรียบเทียบโควตาขั้นต่ำ สถานะตารางเวร วินัยสแกนนิ้ว และงบค่าตอบแทนรายแผนก`;
    }

    if (wards.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center" style="padding:20px; color:#64748b;">ไม่พบหอผู้ป่วย/แผนกในขอบเขตที่เลือก</td></tr>`;
      return;
    }

    tbody.innerHTML = wards.map(w => {
      const statusMap = {
        PUBLISHED: { label: 'ประกาศแล้ว', color: '#15803d' },
        DRAFT: { label: 'ฉบับร่าง', color: '#b45309' },
        EMPTY: { label: 'ยังไม่จัดเวร', color: '#64748b' }
      };
      const stInfo = statusMap[w.roster_status] || statusMap.EMPTY;

      const dOk = w.today_d_rn >= w.min_rn_day && w.today_d_pn >= w.min_pn_day;
      const nOk = w.today_n_rn >= w.min_rn_night && w.today_n_pn >= w.min_pn_night;
      const dColor = w.roster_status === 'EMPTY' ? '#64748b' : (dOk ? '#15803d' : '#dc2626');
      const nColor = w.roster_status === 'EMPTY' ? '#64748b' : (nOk ? '#15803d' : '#dc2626');

      const safetyHtml = w.critical_count > 0
        ? `<div style="color:#dc2626; font-weight:700; font-size:11.5px;">วิกฤต ${fmtInt(w.critical_count)} • เตือน ${fmtInt(w.warning_count)}</div>`
        : (w.warning_count > 0
          ? `<div style="color:#b45309; font-weight:600; font-size:11.5px;">แจ้งเตือน ${fmtInt(w.warning_count)} จุด</div>`
          : `<div style="color:#15803d; font-weight:600; font-size:11.5px;">ปลอดภัยครบ</div>`);

      const attHtml = w.on_time_rate_pct === null
        ? `<span style="color:#64748b; font-size:12px;">ยังไม่มีไฟล์สแกน</span>`
        : `
          <div style="font-weight:700; color:${w.on_time_rate_pct >= 90 ? '#15803d' : (w.on_time_rate_pct >= 75 ? '#b45309' : '#dc2626')};">${fmtPct(w.on_time_rate_pct)} ตรงเวลา</div>
          ${w.forgot_pending_count > 0
            ? `<div style="font-size:11px; color:#b45309;">ลืมสแกนรอรับรอง ${fmtInt(w.forgot_pending_count)} กะ</div>`
            : `<div style="font-size:11px; color:#64748b;">ตรวจสแกนแล้ว</div>`}
        `;

      const swapHtml = w.pending_swaps > 0
        ? `<button type="button" class="btn btn-outline btn-xs" style="color:#b45309; border-color:#fcd34d;" data-dash-open-unit="${deps.esc(w.unit_id)}" data-dash-open-tab="swaps">${fmtInt(w.pending_swaps)} รออนุมัติ</button>`
        : `<span style="color:#64748b; font-size:12px;">0</span>`;

      return `
        <tr>
          <td>
            <div style="font-weight:700; color:#0f172a;">${deps.esc(w.unit_name)}</div>
            <div style="font-size:11.5px; color:#64748b;">${deps.esc(w.unit_code)} • ${fmtInt(w.bed_or_room_count)} เตียง</div>
          </td>
          <td class="text-center">
            <strong>${fmtInt(w.total_staff)}</strong>
            <div style="font-size:11px; color:#475569;">RN ${fmtInt(w.rn_count)} / PN ${fmtInt(w.pn_count)}</div>
          </td>
          <td>
            <div style="font-size:12px; color:${dColor}; font-weight:600;">
              D: RN ${fmtInt(w.today_d_rn)}/${fmtInt(w.min_rn_day)} • PN ${fmtInt(w.today_d_pn)}/${fmtInt(w.min_pn_day)}
            </div>
            <div style="font-size:12px; color:${nColor}; font-weight:600;">
              N: RN ${fmtInt(w.today_n_rn)}/${fmtInt(w.min_rn_night)} • PN ${fmtInt(w.today_n_pn)}/${fmtInt(w.min_pn_night)}
            </div>
          </td>
          <td>
            <div style="font-weight:700; color:${stInfo.color}; font-size:12px;">${stInfo.label}</div>
            ${safetyHtml}
          </td>
          <td class="text-center">${swapHtml}</td>
          <td>${attHtml}</td>
          <td class="text-right">
            <div style="font-weight:700; color:#0f172a;">${fmtMoney(w.net_pay)}</div>
            <div style="font-size:11px; color:#475569;">OT ${fmtMoney(w.ot_pay)} (${fmtPct(w.ot_share_pct)})</div>
          </td>
          <td class="text-center no-print">
            <button type="button" class="btn btn-outline btn-xs" data-dash-open-unit="${deps.esc(w.unit_id)}" data-dash-open-tab="matrix">เปิดตารางเวร</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderRecentAudits(data) {
    const el = document.getElementById('dash-recent-audits');
    if (!el) return;
    const logs = Array.isArray(data.recent_audits) ? data.recent_audits : [];
    if (logs.length === 0) {
      el.innerHTML = `<div class="dash-muted-sub" style="padding:10px 0;">ยังไม่มีประวัติการเปลี่ยนแปลงในขอบเขตนี้</div>`;
      return;
    }

    el.innerHTML = logs.map(log => {
      const tsLabel = deps.formatDateTimeDMY ? deps.formatDateTimeDMY(log.created_at) : (log.created_at || '-');
      return `
        <div class="dash-audit-item">
          <div class="dash-audit-head">
            <strong class="dash-audit-action">${deps.esc(log.action || 'ACTIVITY')}</strong>
            <span class="dash-audit-meta">${deps.esc(log.actor || 'ระบบ')} • ${deps.esc(tsLabel)}</span>
          </div>
          <div class="dash-audit-detail">${deps.esc(log.detail || '-')}</div>
        </div>
      `;
    }).join('');
  }

  async function loadTab(options = {}) {
    if (!deps) return;
    syncToolbarDefaults();

    const state = deps.getState ? deps.getState() : {};
    const monthInp = document.getElementById('dash-month-input');
    const unitSel = document.getElementById('dash-unit-filter');
    const monthStr = (monthInp?.value && /^\d{4}-\d{2}$/.test(monthInp.value))
      ? monthInp.value
      : (state.currentMonth || (state.todayDate || '').slice(0, 7));
    const unitId = unitSel?.value || 'ALL';

    const mySeq = ++reqSeq;
    renderLoadingState();

    const metaEl = document.getElementById('dash-period-meta');
    if (metaEl) metaEl.textContent = 'กำลังอัปเดตข้อมูลล่าสุด...';

    try {
      const qs = new URLSearchParams({ month: monthStr, unitId });
      const res = await deps.api(`/api/dashboard/overview?${qs.toString()}`);
      if (mySeq !== reqSeq) return; // ป้องกัน DOM Race Condition

      const data = res.data || {};
      lastData = data;

      syncToolbarDefaults(data.available_units);
      if (unitSel && data.unit_filter && (data.unit_filter === 'ALL' || (data.available_units || []).some(u => u.unit_id === data.unit_filter))) {
        unitSel.value = data.unit_filter;
      }

      if (metaEl) {
        const mLbl = deps.formatThaiMonthLabel ? deps.formatThaiMonthLabel(data.month) : data.month;
        metaEl.textContent = `ข้อมูลประจำเดือน ${mLbl} • อัปเดตจาก Single Source of Truth (${fmtInt(data.summary?.unit_count || 0)} แผนก)`;
      }

      renderKpis(data);
      renderAnalytics(data);
      renderActionCenter(data);
      renderWardTable(data);
      renderRecentAudits(data);

      if (options.forceToast) {
        deps.showToast('อัปเดตข้อมูลภาพรวม Command Dashboard เรียบร้อยแล้ว', 'success');
      }
    } catch (err) {
      if (mySeq !== reqSeq) return;
      if (metaEl) metaEl.textContent = `โหลดข้อมูลไม่สำเร็จ: ${err.message}`;
      deps.showToast(`โหลดข้อมูลภาพรวมไม่สำเร็จ: ${err.message}`, 'error');
    }
  }

  window.DashboardOverviewModule = {
    init,
    loadTab
  };
})();
