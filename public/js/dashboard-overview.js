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

  const { fmtInt } = window.SmartNurseUI;

  function fmtMoney(n) {
    return `${fmtInt(n)} บาท`;
  }

  function fmtPct(n) {
    const val = Number(n);
    if (!Number.isFinite(val)) return '-';
    return `${val.toFixed(1).replace(/\.0$/, '')}%`;
  }

  function fmtCompactMoney(n) {
    const v = Math.round(Number(n) || 0);
    if (v >= 1000000) return `${(v / 1000000).toFixed(2).replace(/\.?0+$/, '')}M`;
    if (v >= 10000) return `${(v / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return v.toLocaleString('en-US');
  }

  function encodeTipHtml(html) {
    return String(html || '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  let tooltipEl = null;
  function ensureTooltip() {
    if (!tooltipEl) {
      tooltipEl = document.getElementById('dash-chart-tooltip');
      if (!tooltipEl) {
        tooltipEl = document.createElement('div');
        tooltipEl.id = 'dash-chart-tooltip';
        tooltipEl.className = 'dash-chart-tooltip';
        document.body.appendChild(tooltipEl);
      }
    }
    return tooltipEl;
  }

  function showChartTooltip(html, clientX, clientY) {
    const tip = ensureTooltip();
    tip.innerHTML = html;
    tip.style.display = 'block';
    const pad = 14;
    const rect = tip.getBoundingClientRect();
    let left = clientX + pad;
    let top = clientY + pad;
    if (left + rect.width > window.innerWidth - 10) left = Math.max(10, clientX - rect.width - pad);
    if (top + rect.height > window.innerHeight - 10) top = Math.max(10, clientY - rect.height - pad);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function hideChartTooltip() {
    if (tooltipEl) tooltipEl.style.display = 'none';
  }

  function buildDonutSvg(segments, centerVal, centerSub) {
    const size = 108;
    const cx = 54;
    const cy = 54;
    const r = 40;
    const circ = 2 * Math.PI * r;
    const total = segments.reduce((acc, s) => acc + Math.max(0, Number(s.val || 0)), 0);

    let offset = 0;
    const arcsHtml = total > 0
      ? segments.filter(s => Number(s.val || 0) > 0).map(s => {
        const val = Number(s.val || 0);
        const pct = (val / total) * 100;
        const len = (val / total) * circ;
        const dashGap = segments.filter(x => Number(x.val || 0) > 0).length > 1 ? 1.5 : 0;
        const strokeLen = Math.max(0.5, len - dashGap);
        const tipHtml = `<strong>${deps.esc(s.label)}</strong><div class="tt-row"><span class="tt-label">จำนวน/ยอด</span><strong>${deps.esc(s.displayVal || fmtInt(val))} (${fmtPct(pct)})</strong></div>`;
        const arc = `<circle class="dash-donut-seg" cx="${cx}" cy="${cy}" r="${r}" stroke="${s.color}" stroke-dasharray="${strokeLen.toFixed(2)} ${(circ - strokeLen).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" data-chart-tip="${encodeTipHtml(tipHtml)}"></circle>`;
        offset += len;
        return arc;
      }).join('')
      : '';

    return `
      <svg class="dash-donut-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${deps.esc(centerSub)}">
        <circle class="dash-donut-ring-bg" cx="${cx}" cy="${cy}" r="${r}"></circle>
        ${arcsHtml}
        <text class="dash-donut-center-val" x="${cx}" y="${cy + 2}">${deps.esc(centerVal)}</text>
        <text class="dash-donut-center-sub" x="${cx}" y="${cy + 16}">${deps.esc(centerSub)}</text>
      </svg>
    `;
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

    // Interactive hover tooltip delegation for all SVG/Bar charts
    tabRoot?.addEventListener('mousemove', (e) => {
      const target = e.target.closest('[data-chart-tip]');
      if (!target) {
        hideChartTooltip();
        return;
      }
      const html = target.getAttribute('data-chart-tip');
      if (html) showChartTooltip(html, e.clientX, e.clientY);
    });
    tabRoot?.addEventListener('mouseleave', hideChartTooltip);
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
    const safetyColor = (critCount > 0 || warnCount > 0) ? '#dc2626' : '#15803d';
    const safetyHeadline = critCount > 0
      ? `วิกฤต ${fmtInt(critCount)} จุด`
      : (warnCount > 0 ? `แจ้งเตือน ${fmtInt(warnCount)} จุด` : 'ผ่านเกณฑ์ครบ');

    // Card 3: งานค้างรอดำเนินการ
    const pendingSwaps = Number(act.pending_swaps || 0);
    const forgotPending = Number(act.forgot_scan_pending || 0);
    const pendingTotal = pendingSwaps + forgotPending;
    const pendingColor = pendingTotal > 0 ? '#ea580c' : '#15803d';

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

  function renderDailyTrendChart(data) {
    const el = document.getElementById('dash-chart-daily-trend');
    const subEl = document.getElementById('dash-trend-subtitle');
    if (!el) return;

    const trend = Array.isArray(data.daily_trend) ? data.daily_trend : [];
    if (trend.length === 0) {
      el.innerHTML = `<div class="dash-empty-box"><div><strong>ยังไม่มีข้อมูลรายวันสำหรับสร้างกราฟแนวโน้ม</strong></div></div>`;
      return;
    }

    const totalDMonth = trend.reduce((a, d) => a + Number(d.d_total || 0), 0);
    const totalNMonth = trend.reduce((a, d) => a + Number(d.n_total || 0), 0);
    const avgD = (totalDMonth / trend.length).toFixed(1);
    const avgN = (totalNMonth / trend.length).toFixed(1);
    if (subEl) {
      subEl.textContent = `เฉลี่ยขึ้นเวร กะเช้า (D) ${avgD} คน/วัน • กะดึก (N) ${avgN} คน/วัน — ชี้เมาส์บนกราฟเพื่อดูรายละเอียด RN / PN รายวัน`;
    }

    const W = 960;
    const H = 225;
    const padL = 40;
    const padR = 16;
    const padT = 18;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const rawMax = Math.max(
      4,
      ...trend.map(d => Math.max(Number(d.d_total || 0), Number(d.n_total || 0), Number(d.min_d || 0), Number(d.min_n || 0)))
    );
    const step = rawMax <= 10 ? 2 : (rawMax <= 25 ? 5 : (rawMax <= 60 ? 10 : Math.ceil(rawMax / 5 / 10) * 10));
    const yMax = Math.ceil(rawMax / step) * step;

    const xAt = (idx) => padL + (trend.length > 1 ? (idx / (trend.length - 1)) * plotW : plotW / 2);
    const yAt = (val) => padT + plotH - (Math.max(0, Number(val || 0)) / yMax) * plotH;
    const colW = trend.length > 1 ? plotW / (trend.length - 1) : plotW;

    // Gridlines
    let gridHtml = '';
    for (let v = 0; v <= yMax; v += step) {
      const y = yAt(v);
      gridHtml += `<line class="dash-svg-grid-line" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" />`;
      gridHtml += `<text class="dash-svg-axis-label" x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${v}</text>`;
    }

    // Holiday bands + Focus date vertical guide
    let bandsHtml = '';
    trend.forEach((d, i) => {
      const cx = xAt(i);
      if (d.is_holiday) {
        const bx = Math.max(padL, cx - colW * 0.42);
        const bw = Math.min(W - padR - bx, colW * 0.84);
        bandsHtml += `<rect x="${bx.toFixed(1)}" y="${padT}" width="${Math.max(4, bw).toFixed(1)}" height="${plotH}" fill="#fef3c7" opacity="0.72" rx="3" />`;
      }
      if (d.date === data.focus_date) {
        bandsHtml += `<line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${padT + plotH}" stroke="#2563eb" stroke-width="1.5" stroke-dasharray="3 3" opacity="0.65" />`;
      }
    });

    const ptsD = trend.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.d_total).toFixed(1)}`);
    const ptsN = trend.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.n_total).toFixed(1)}`);
    const ptsMinD = trend.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.min_d).toFixed(1)}`);

    const areaD = `M ${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} L ${ptsD.join(' L ')} L ${xAt(trend.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
    const areaN = `M ${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} L ${ptsN.join(' L ')} L ${xAt(trend.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

    // Dots + X axis labels + Hover hit targets
    let pointsHtml = '';
    let xLabelsHtml = '';
    let hitsHtml = '';
    trend.forEach((d, i) => {
      const cx = xAt(i);
      const yD = yAt(d.d_total);
      const yN = yAt(d.n_total);
      pointsHtml += `<circle cx="${cx.toFixed(1)}" cy="${yD.toFixed(1)}" r="3.1" fill="#23B3AE" stroke="#ffffff" stroke-width="1.3" />`;
      pointsHtml += `<circle cx="${cx.toFixed(1)}" cy="${yN.toFixed(1)}" r="3.1" fill="#6366f1" stroke="#ffffff" stroke-width="1.3" />`;

      if (i === 0 || i === trend.length - 1 || d.day_num % 2 === 1) {
        const lblColor = d.is_holiday ? '#dc2626' : (d.date === data.focus_date ? '#2563eb' : '#64748b');
        xLabelsHtml += `<text class="dash-svg-axis-label" style="fill:${lblColor};" x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle">${d.day_num}</text>`;
      }

      const tipHtml = `
        <strong>วันที่ ${deps.esc(deps.formatDMY(d.date))}${d.is_holiday ? ` • 🇹🇭 ${deps.esc(d.holiday_name || 'วันหยุดไทย')}` : ''}</strong>
        <div class="tt-row"><span class="tt-label"><i class="dash-dot" style="background:#23B3AE;"></i>กะเช้า (D)</span><strong>${fmtInt(d.d_total)} คน (RN ${fmtInt(d.d_rn)} / PN ${fmtInt(d.d_pn)})</strong></div>
        <div class="tt-row"><span class="tt-label"><i class="dash-dot" style="background:#6366f1;"></i>กะดึก (N)</span><strong>${fmtInt(d.n_total)} คน (RN ${fmtInt(d.n_rn)} / PN ${fmtInt(d.n_pn)})</strong></div>
        <div class="tt-row"><span class="tt-label">เกณฑ์ขั้นต่ำ D / N</span><span>${fmtInt(d.min_d)} / ${fmtInt(d.min_n)} คน</span></div>
      `;
      const hx = Math.max(padL, cx - colW * 0.5);
      const hw = Math.min(W - padR - hx, colW);
      hitsHtml += `<rect class="dash-trend-hit" x="${hx.toFixed(1)}" y="${padT}" width="${Math.max(8, hw).toFixed(1)}" height="${plotH}" data-chart-tip="${encodeTipHtml(tipHtml)}" />`;
    });

    el.innerHTML = `
      <div class="dash-svg-wrap">
        <svg class="dash-svg-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
          <defs>
            <linearGradient id="dashGradD" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#23B3AE" stop-opacity="0.28" />
              <stop offset="100%" stop-color="#23B3AE" stop-opacity="0.02" />
            </linearGradient>
            <linearGradient id="dashGradN" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#6366f1" stop-opacity="0.18" />
              <stop offset="100%" stop-color="#6366f1" stop-opacity="0.01" />
            </linearGradient>
          </defs>
          ${gridHtml}
          ${bandsHtml}
          <path d="${areaN}" fill="url(#dashGradN)" />
          <path d="${areaD}" fill="url(#dashGradD)" />
          <polyline fill="none" stroke="#64748b" stroke-width="1.6" stroke-dasharray="5 4" points="${ptsMinD.join(' ')}" />
          <polyline fill="none" stroke="#6366f1" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round" points="${ptsN.join(' ')}" />
          <polyline fill="none" stroke="#23B3AE" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" points="${ptsD.join(' ')}" />
          ${pointsHtml}
          ${xLabelsHtml}
          ${hitsHtml}
        </svg>
      </div>
    `;
  }

  function renderWardStaffingChart(data) {
    const el = document.getElementById('dash-chart-ward-staffing');
    const subEl = document.getElementById('dash-ward-staffing-sub');
    if (!el) return;

    const wards = Array.isArray(data.wards) ? data.wards : [];
    if (subEl) {
      const dayLbl = data.is_today_in_month ? `วันนี้ (${deps.formatDMY(data.focus_date)})` : `วันที่ ${deps.formatDMY(data.focus_date)}`;
      subEl.textContent = `โฟกัส${dayLbl} • คลิกแท่งกราฟเพื่อเปิดตารางเวรของแผนกนั้นได้ทันที`;
    }
    if (wards.length === 0) {
      el.innerHTML = `<div class="dash-empty-box"><div><strong>ไม่พบหอผู้ป่วยในขอบเขตที่เลือก</strong></div></div>`;
      return;
    }

    const W = Math.max(520, wards.length * 86 + 60);
    const H = 228;
    const padL = 36;
    const padR = 14;
    const padT = 22;
    const padB = 40;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const rawMax = Math.max(
      4,
      ...wards.map(w => Math.max(
        (w.today_d_rn || 0) + (w.today_d_pn || 0),
        (w.today_n_rn || 0) + (w.today_n_pn || 0),
        (w.min_rn_day || 0) + (w.min_pn_day || 0)
      ))
    );
    const step = rawMax <= 10 ? 2 : (rawMax <= 25 ? 5 : 10);
    const yMax = Math.ceil(rawMax / step) * step;
    const yAt = (v) => padT + plotH - (Math.max(0, Number(v || 0)) / yMax) * plotH;

    let gridHtml = '';
    for (let v = 0; v <= yMax; v += step) {
      const y = yAt(v);
      gridHtml += `<line class="dash-svg-grid-line" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" />`;
      gridHtml += `<text class="dash-svg-axis-label" x="${padL - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${v}</text>`;
    }

    const groupW = plotW / wards.length;
    const barW = Math.min(20, Math.max(10, (groupW - 18) / 3));
    const barGap = 4;
    const totalBarsW = barW * 3 + barGap * 2;

    let barsHtml = '';
    wards.forEach((w, idx) => {
      const actualD = Number(w.today_d_rn || 0) + Number(w.today_d_pn || 0);
      const actualN = Number(w.today_n_rn || 0) + Number(w.today_n_pn || 0);
      const minD = Number(w.min_rn_day || 0) + Number(w.min_pn_day || 0);
      const minN = Number(w.min_rn_night || 0) + Number(w.min_pn_night || 0);

      const gx = padL + idx * groupW + (groupW - totalBarsW) / 2;
      const items = [
        { val: actualD, color: actualD < minD && w.roster_status !== 'EMPTY' ? '#ef4444' : '#23B3AE' },
        { val: actualN, color: actualN < minN && w.roster_status !== 'EMPTY' ? '#f97316' : '#6366f1' },
        { val: minD, color: '#cbd5e1' }
      ];

      const tipHtml = `
        <strong>${deps.esc(w.unit_name)}</strong>
        <div class="tt-row"><span class="tt-label"><i class="dash-dot" style="background:#23B3AE;"></i>กะเช้า (D)</span><strong>${fmtInt(actualD)} / เกณฑ์ ${fmtInt(minD)} (RN ${fmtInt(w.today_d_rn)}, PN ${fmtInt(w.today_d_pn)})</strong></div>
        <div class="tt-row"><span class="tt-label"><i class="dash-dot" style="background:#6366f1;"></i>กะดึก (N)</span><strong>${fmtInt(actualN)} / เกณฑ์ ${fmtInt(minN)} (RN ${fmtInt(w.today_n_rn)}, PN ${fmtInt(w.today_n_pn)})</strong></div>
        <div class="tt-row"><span class="tt-label">กำลังพลรวมแผนก</span><span>${fmtInt(w.total_staff)} คน (RN ${fmtInt(w.rn_count)} / PN ${fmtInt(w.pn_count)})</span></div>
      `;

      const shortLbl = (w.unit_code || w.unit_name || '').slice(0, 12);
      const centerX = padL + idx * groupW + groupW / 2;

      barsHtml += `<g class="dash-bar-group" data-dash-open-unit="${deps.esc(w.unit_id)}" data-dash-open-tab="matrix" data-chart-tip="${encodeTipHtml(tipHtml)}">`;
      items.forEach((it, bi) => {
        const bx = gx + bi * (barW + barGap);
        const by = yAt(it.val);
        const bh = Math.max(2, padT + plotH - by);
        barsHtml += `<rect class="dash-bar-rect" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="${it.color}" />`;
        if (it.val > 0) {
          barsHtml += `<text class="dash-svg-val-label" x="${(bx + barW / 2).toFixed(1)}" y="${(by - 4).toFixed(1)}" text-anchor="middle">${it.val}</text>`;
        }
      });
      barsHtml += `<text class="dash-svg-axis-label" x="${centerX.toFixed(1)}" y="${H - 18}" text-anchor="middle">${deps.esc(shortLbl)}</text>`;
      barsHtml += `<text class="dash-svg-axis-label" style="font-size:9px; fill:#94a3b8;" x="${centerX.toFixed(1)}" y="${H - 5}" text-anchor="middle">RN ${fmtInt(w.rn_count)} / PN ${fmtInt(w.pn_count)}</text>`;
      barsHtml += `</g>`;
    });

    el.innerHTML = `
      <div class="dash-svg-wrap">
        <svg class="dash-svg-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">
          ${gridHtml}
          ${barsHtml}
        </svg>
      </div>
    `;
  }

  function renderWardBudgetChart(data) {
    const el = document.getElementById('dash-chart-ward-budget');
    if (!el) return;

    const wards = Array.isArray(data.wards) ? [...data.wards] : [];
    if (wards.length === 0) {
      el.innerHTML = `<div class="dash-empty-box"><div><strong>ยังไม่มีข้อมูลงบค่าตอบแทนรายแผนก</strong></div></div>`;
      return;
    }

    wards.sort((a, b) => Number(b.scheduled_pay || 0) - Number(a.scheduled_pay || 0));
    const maxPay = Math.max(1, ...wards.map(w => Number(w.scheduled_pay || 0)));

    el.innerHTML = `
      <div class="dash-hbars-list">
        ${wards.map(w => {
          const total = Math.max(0, Number(w.scheduled_pay || 0));
          const ot = Math.max(0, Math.min(total, Number(w.ot_pay || 0)));
          const reg = Math.max(0, total - ot);
          const regPct = (reg / maxPay) * 100;
          const otPct = (ot / maxPay) * 100;
          const tipHtml = `
            <strong>${deps.esc(w.unit_name)}</strong>
            <div class="tt-row"><span class="tt-label">งบตามตารางรวม</span><strong>${fmtMoney(total)}</strong></div>
            <div class="tt-row"><span class="tt-label"><i class="dash-dot" style="background:#23B3AE;"></i>ค่าผลัดปกติ/อื่นๆ</span><span>${fmtMoney(reg)}</span></div>
            <div class="tt-row"><span class="tt-label"><i class="dash-dot" style="background:#f59e0b;"></i>ค่า OT (${fmtInt(w.ot_shifts)} กะ)</span><strong>${fmtMoney(ot)} (${fmtPct(w.ot_share_pct)})</strong></div>
            <div class="tt-row"><span class="tt-label">ยอดจ่ายสุทธิจริง</span><strong style="color:#4ade80;">${fmtMoney(w.net_pay)}</strong></div>
          `;
          return `
            <div class="dash-hbar-row" data-dash-open-unit="${deps.esc(w.unit_id)}" data-dash-open-tab="matrix" data-chart-tip="${encodeTipHtml(tipHtml)}">
              <div class="dash-hbar-head">
                <span class="dash-hbar-name">${deps.esc(w.unit_name)}</span>
                <span class="dash-hbar-val">${fmtMoney(total)}<span class="dash-hbar-ot-tag">OT ${fmtPct(w.ot_share_pct)}</span></span>
              </div>
              <div class="dash-hbar-track">
                <div class="dash-hbar-seg-reg" style="width:${regPct.toFixed(2)}%;"></div>
                <div class="dash-hbar-seg-ot" style="width:${otPct.toFixed(2)}%;"></div>
              </div>
            </div>
          `;
        }).join('')}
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
      { key: 'reg', label: 'ค่าผลัดปกติ & วันหยุด', val: Number(pay.regular_pay || 0) + Number(pay.holiday_pay || 0), color: '#23B3AE', displayVal: fmtMoney(Number(pay.regular_pay || 0) + Number(pay.holiday_pay || 0)) },
      { key: 'ot', label: 'ค่าล่วงเวลา (OT)', val: Number(pay.ot_pay || 0), color: '#f59e0b', displayVal: fmtMoney(Number(pay.ot_pay || 0)) },
      { key: 'ic', label: 'ค่าหัวหน้าเวร (IC)', val: Number(pay.in_charge_pay || 0), color: '#7c3aed', displayVal: fmtMoney(Number(pay.in_charge_pay || 0)) },
      { key: 'meal', label: 'ค่าอาหารรายเวร', val: Number(pay.meal_pay || 0), color: '#2563eb', displayVal: fmtMoney(Number(pay.meal_pay || 0)) }
    ];

    const costDonutSvg = buildDonutSvg(costSegments, fmtCompactMoney(totalCost), 'บาท/เดือน');
    const costLegendHtml = costSegments.map(seg => {
      const pct = totalCost > 0 ? (seg.val / totalCost) * 100 : 0;
      return `
        <div class="dash-legend-item">
          <span class="dash-dot" style="background:${seg.color};"></span>
          <span class="dash-legend-label">${deps.esc(seg.label)}</span>
          <strong class="dash-legend-val">${fmtCompactMoney(seg.val)}</strong>
          <span class="dash-legend-pct">(${fmtPct(pct)})</span>
        </div>
      `;
    }).join('');

    const checked = Number(att.checked_shifts || 0);
    let attPanelHtml = '';
    if (!att.has_biometric_data || checked === 0) {
      attPanelHtml = `
        <div class="dash-donut-panel">
          <div class="dash-section-head-row">
            <span class="dash-sub-title">วินัยการลงเวลาสแกนนิ้ว</span>
          </div>
          <div class="dash-empty-box" style="margin:auto 0;">
            <div>
              <strong>ยังไม่มีไฟล์สแกนนิ้วในเดือนนี้</strong>
              <div class="dash-muted-sub">นำเข้าไฟล์ .xlsx / .csv เพื่อแสดงกราฟโดนัทอัตราตรงเวลาและยอดจ่ายสุทธิจริง</div>
            </div>
            <button type="button" class="btn btn-outline btn-xs" data-dash-jump-tab="attendance">นำเข้าไฟล์สแกน</button>
          </div>
        </div>
      `;
    } else {
      const attSegs = [
        { label: 'สแกนครบตรงเวลา', val: Number(att.on_time_shifts || 0), color: '#16a34a', displayVal: `${fmtInt(att.on_time_shifts)} กะ` },
        { label: 'มาสาย / ออกก่อน', val: Number(att.late_or_early_total || 0), color: '#ea580c', displayVal: `${fmtInt(att.late_or_early_total)} กะ` },
        { label: 'ลืมสแกนเข้า/ออก', val: Number(att.forgot_scan_shifts || 0), color: '#dc2626', displayVal: `${fmtInt(att.forgot_scan_shifts)} กะ` }
      ];
      const attDonutSvg = buildDonutSvg(attSegs, fmtPct(att.on_time_rate_pct), 'ตรงเวลา');
      attPanelHtml = `
        <div class="dash-donut-panel">
          <div class="dash-section-head-row">
            <span class="dash-sub-title">วินัยสแกนนิ้ว (${fmtInt(checked)} กะ)</span>
            <span style="font-size:11.5px; font-weight:700; color:#15803d;">ตรงเวลา ${fmtPct(att.on_time_rate_pct)}</span>
          </div>
          <div class="dash-donut-top">
            ${attDonutSvg}
            <div class="dash-donut-legend">
              ${attSegs.map(seg => `
                <div class="dash-legend-item">
                  <span class="dash-dot" style="background:${seg.color};"></span>
                  <span class="dash-legend-label">${deps.esc(seg.label)}</span>
                  <strong class="dash-legend-val">${fmtInt(seg.val)}</strong>
                  <span class="dash-legend-pct">(${fmtPct((seg.val / checked) * 100)})</span>
                </div>
              `).join('')}
              <div class="dash-legend-item">
                <span class="dash-dot" style="background:#0284c7;"></span>
                <span class="dash-legend-label">รับรองแล้ว / นอกตาราง</span>
                <strong class="dash-legend-val">${fmtInt(att.verified_shifts)}/${fmtInt(att.unscheduled_count)}</strong>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    el.innerHTML = `
      <div class="dash-donut-pair">
        <div class="dash-donut-panel">
          <div class="dash-section-head-row">
            <span class="dash-sub-title">โครงสร้างงบค่าตอบแทน</span>
            <strong style="font-size:11.5px; color:#0f172a;">${fmtMoney(totalCost)}</strong>
          </div>
          <div class="dash-donut-top">
            ${costDonutSvg}
            <div class="dash-donut-legend">${costLegendHtml}</div>
          </div>
        </div>
        ${attPanelHtml}
      </div>
      ${att.has_biometric_data && checked > 0 ? `
        <div class="dash-att-foot" style="margin-top:10px;">
          <span>หักมาสาย/ออกก่อน: <strong style="color:#dc2626;">${fmtMoney(pay.total_deducted_pay)}</strong></span>
          <span>ระงับจ่ายรอลืมสแกน: <strong style="color:#b45309;">${fmtMoney(pay.total_held_pay)}</strong></span>
          <span>ยอดจ่ายสุทธิจริง: <strong style="color:#15803d;">${fmtMoney(pay.total_net_pay)}</strong></span>
        </div>
      ` : ''}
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
      renderDailyTrendChart(data);
      renderWardStaffingChart(data);
      renderWardBudgetChart(data);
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
