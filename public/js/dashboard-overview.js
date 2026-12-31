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
    const valNum = Math.round(Number(n) || 0);
    if (valNum >= 1000000) return `${(valNum / 1000000).toFixed(2).replace(/\.?0+$/, '')}M`;
    if (valNum >= 10000) return `${(valNum / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return valNum.toLocaleString('en-US');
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
    const centerX = 54;
    const centerY = 54;
    const radiusPx = 40;
    const circ = 2 * Math.PI * radiusPx;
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
        const arc = `<circle class="dash-donut-seg" cx="${centerX}" cy="${centerY}" r="${radiusPx}" stroke="${s.color}" stroke-dasharray="${strokeLen.toFixed(2)} ${(circ - strokeLen).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${centerX} ${centerY})" data-chart-tip="${encodeTipHtml(tipHtml)}"></circle>`;
        offset += len;
        return arc;
      }).join('')
      : '';

    return `
      <svg class="dash-donut-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${deps.esc(centerSub)}">
        <circle class="dash-donut-ring-bg" cx="${centerX}" cy="${centerY}" r="${radiusPx}"></circle>
        ${arcsHtml}
        <text class="dash-donut-center-val" x="${centerX}" y="${centerY + 2}">${deps.esc(centerVal)}</text>
        <text class="dash-donut-center-sub" x="${centerX}" y="${centerY + 16}">${deps.esc(centerSub)}</text>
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
    if (lastData) return;
    const loadingBox = '<div class="dash-empty-box"><div><strong>กำลังโหลดข้อมูลกราฟภาพรวม...</strong></div></div>';
    for (const boxId of ['dash-chart-daily-trend', 'dash-chart-ward-staffing', 'dash-chart-ward-budget', 'dash-analytics-body']) {
      const boxEl = document.getElementById(boxId);
      if (boxEl) boxEl.innerHTML = loadingBox;
    }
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
    for (let valNum = 0; valNum <= yMax; valNum += step) {
      const yCoord = yAt(valNum);
      gridHtml += `<line class="dash-svg-grid-line" x1="${padL}" y1="${yCoord.toFixed(1)}" x2="${W - padR}" y2="${yCoord.toFixed(1)}" />`;
      gridHtml += `<text class="dash-svg-axis-label" x="${padL - 8}" y="${(yCoord + 3.5).toFixed(1)}" text-anchor="end">${valNum}</text>`;
    }

    // Holiday bands + Focus date vertical guide
    let bandsHtml = '';
    trend.forEach((d, i) => {
      const centerX = xAt(i);
      if (d.is_holiday) {
        const barX = Math.max(padL, centerX - colW * 0.42);
        const barWidth = Math.min(W - padR - barX, colW * 0.84);
        bandsHtml += `<rect x="${barX.toFixed(1)}" y="${padT}" width="${Math.max(4, barWidth).toFixed(1)}" height="${plotH}" fill="#fef3c7" opacity="0.72" rx="3" />`;
      }
      if (d.date === data.focus_date) {
        bandsHtml += `<line x1="${centerX.toFixed(1)}" y1="${padT}" x2="${centerX.toFixed(1)}" y2="${padT + plotH}" stroke="#2563eb" stroke-width="1.5" stroke-dasharray="3 3" opacity="0.65" />`;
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
      const centerX = xAt(i);
      const yD = yAt(d.d_total);
      const yN = yAt(d.n_total);
      pointsHtml += `<circle cx="${centerX.toFixed(1)}" cy="${yD.toFixed(1)}" r="3.1" fill="#23B3AE" stroke="#ffffff" stroke-width="1.3" />`;
      pointsHtml += `<circle cx="${centerX.toFixed(1)}" cy="${yN.toFixed(1)}" r="3.1" fill="#6366f1" stroke="#ffffff" stroke-width="1.3" />`;

      if (i === 0 || i === trend.length - 1 || d.day_num % 2 === 1) {
        const lblColor = d.is_holiday ? '#dc2626' : (d.date === data.focus_date ? '#2563eb' : '#64748b');
        xLabelsHtml += `<text class="dash-svg-axis-label" style="fill:${lblColor};" x="${centerX.toFixed(1)}" y="${H - 8}" text-anchor="middle">${d.day_num}</text>`;
      }

      const tipHtml = `
        <strong>วันที่ ${deps.esc(deps.formatDMY(d.date))}${d.is_holiday ? ` • 🇹🇭 ${deps.esc(d.holiday_name || 'วันหยุดไทย')}` : ''}</strong>
        <div class="tt-row"><span class="tt-label"><i class="dash-dot u-background-hex-23b3ae-6fca"></i>กะเช้า (D)</span><strong>${fmtInt(d.d_total)} คน (RN ${fmtInt(d.d_rn)} / PN ${fmtInt(d.d_pn)})</strong></div>
        <div class="tt-row"><span class="tt-label"><i class="dash-dot u-background-hex-6366f1-6b56"></i>กะดึก (N)</span><strong>${fmtInt(d.n_total)} คน (RN ${fmtInt(d.n_rn)} / PN ${fmtInt(d.n_pn)})</strong></div>
        <div class="tt-row"><span class="tt-label">เกณฑ์ขั้นต่ำ D / N</span><span>${fmtInt(d.min_d)} / ${fmtInt(d.min_n)} คน</span></div>
      `;
      const hitX = Math.max(padL, centerX - colW * 0.5);
      const hitWidth = Math.min(W - padR - hitX, colW);
      hitsHtml += `<rect class="dash-trend-hit" x="${hitX.toFixed(1)}" y="${padT}" width="${Math.max(8, hitWidth).toFixed(1)}" height="${plotH}" data-chart-tip="${encodeTipHtml(tipHtml)}" />`;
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
    for (let valNum = 0; valNum <= yMax; valNum += step) {
      const yCoord = yAt(valNum);
      gridHtml += `<line class="dash-svg-grid-line" x1="${padL}" y1="${yCoord.toFixed(1)}" x2="${W - padR}" y2="${yCoord.toFixed(1)}" />`;
      gridHtml += `<text class="dash-svg-axis-label" x="${padL - 7}" y="${(yCoord + 3.5).toFixed(1)}" text-anchor="end">${valNum}</text>`;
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

      const groupX = padL + idx * groupW + (groupW - totalBarsW) / 2;
      const items = [
        { val: actualD, color: actualD < minD && w.roster_status !== 'EMPTY' ? '#ef4444' : '#23B3AE' },
        { val: actualN, color: actualN < minN && w.roster_status !== 'EMPTY' ? '#f97316' : '#6366f1' },
        { val: minD, color: '#cbd5e1' }
      ];

      const tipHtml = `
        <strong>${deps.esc(w.unit_name)}</strong>
        <div class="tt-row"><span class="tt-label"><i class="dash-dot u-background-hex-23b3ae-6fca"></i>กะเช้า (D)</span><strong>${fmtInt(actualD)} / เกณฑ์ ${fmtInt(minD)} (RN ${fmtInt(w.today_d_rn)}, PN ${fmtInt(w.today_d_pn)})</strong></div>
        <div class="tt-row"><span class="tt-label"><i class="dash-dot u-background-hex-6366f1-6b56"></i>กะดึก (N)</span><strong>${fmtInt(actualN)} / เกณฑ์ ${fmtInt(minN)} (RN ${fmtInt(w.today_n_rn)}, PN ${fmtInt(w.today_n_pn)})</strong></div>
        <div class="tt-row"><span class="tt-label">กำลังพลรวมแผนก</span><span>${fmtInt(w.total_staff)} คน (RN ${fmtInt(w.rn_count)} / PN ${fmtInt(w.pn_count)})</span></div>
      `;

      const shortLbl = (w.unit_code || w.unit_name || '').slice(0, 12);
      const centerX = padL + idx * groupW + groupW / 2;

      barsHtml += `<g class="dash-bar-group" data-dash-open-unit="${deps.esc(w.unit_id)}" data-dash-open-tab="matrix" data-chart-tip="${encodeTipHtml(tipHtml)}">`;
      items.forEach((it, bi) => {
        const barX = groupX + bi * (barW + barGap);
        const barY = yAt(it.val);
        const barHeight = Math.max(2, padT + plotH - barY);
        barsHtml += `<rect class="dash-bar-rect" x="${barX.toFixed(1)}" y="${barY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="4" fill="${it.color}" />`;
        if (it.val > 0) {
          barsHtml += `<text class="dash-svg-val-label" x="${(barX + barW / 2).toFixed(1)}" y="${(barY - 4).toFixed(1)}" text-anchor="middle">${it.val}</text>`;
        }
      });
      barsHtml += `<text class="dash-svg-axis-label" x="${centerX.toFixed(1)}" y="${H - 18}" text-anchor="middle">${deps.esc(shortLbl)}</text>`;
      barsHtml += `<text class="dash-svg-axis-label u-font-size-9px-fb29 u-fill-hex-94a3b8-5b51" x="${centerX.toFixed(1)}" y="${H - 5}" text-anchor="middle">RN ${fmtInt(w.rn_count)} / PN ${fmtInt(w.pn_count)}</text>`;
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
          const otPayVal = Math.max(0, Math.min(total, Number(w.ot_pay || 0)));
          const reg = Math.max(0, total - otPayVal);
          const regPct = (reg / maxPay) * 100;
          const otPct = (otPayVal / maxPay) * 100;
          const tipHtml = `
            <strong>${deps.esc(w.unit_name)}</strong>
            <div class="tt-row"><span class="tt-label">งบตามตารางรวม</span><strong>${fmtMoney(total)}</strong></div>
            <div class="tt-row"><span class="tt-label"><i class="dash-dot u-background-hex-23b3ae-6fca"></i>ค่าผลัดปกติ/อื่นๆ</span><span>${fmtMoney(reg)}</span></div>
            <div class="tt-row"><span class="tt-label"><i class="dash-dot u-background-hex-f59e0b-070d"></i>ค่า OT (<span class="u-color-hex-ffcc00-9448 u-font-weight-700-e3ec">${fmtInt(w.ot_shifts)} กะ</span>)</span><strong>${fmtMoney(otPayVal)} (${fmtPct(w.ot_share_pct)})</strong></div>
            <div class="tt-row"><span class="tt-label">ยอดจ่ายสุทธิจริง</span><strong class="u-color-hex-4ade80-77c2">${fmtMoney(w.net_pay)}</strong></div>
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
    const summaryInfo = data.summary || {};
    let attPanelHtml = '';
    if (!att.has_biometric_data || checked === 0) {
      const pubUnits = Number(summaryInfo.published_units || 0);
      const draftUnits = Number(summaryInfo.draft_units || 0);
      const emptyUnits = Number(summaryInfo.empty_units || 0);
      const unitTotal = Math.max(1, Number(summaryInfo.unit_count || (pubUnits + draftUnits + emptyUnits)));
      const rosterStatusSegs = [
        { label: 'ประกาศตารางแล้ว', val: pubUnits, color: '#16a34a', displayVal: `${fmtInt(pubUnits)} แผนก` },
        { label: 'อยู่ระหว่างร่าง (Draft)', val: draftUnits, color: '#f59e0b', displayVal: `${fmtInt(draftUnits)} แผนก` },
        { label: 'ยังไม่จัดตารางเวร', val: emptyUnits, color: '#94a3b8', displayVal: `${fmtInt(emptyUnits)} แผนก` }
      ];
      const statusDonutSvg = buildDonutSvg(rosterStatusSegs, `${fmtInt(pubUnits)}/${fmtInt(unitTotal)}`, 'ประกาศแล้ว');
      attPanelHtml = `
        <div class="dash-donut-panel">
          <div class="dash-section-head-row">
            <span class="dash-sub-title">สถานะการประกาศตารางเวรรายแผนก</span>
            <span class="u-font-size-11-5px-1ca9 u-color-hex-64748b-0640">ยังไม่มีไฟล์สแกนนิ้วเดือนนี้</span>
          </div>
          <div class="dash-donut-top">
            ${statusDonutSvg}
            <div class="dash-donut-legend">
              ${rosterStatusSegs.map(seg => `
                <div class="dash-legend-item">
                  <span class="dash-dot" style="background:${seg.color};"></span>
                  <span class="dash-legend-label">${deps.esc(seg.label)}</span>
                  <strong class="dash-legend-val">${fmtInt(seg.val)}</strong>
                  <span class="dash-legend-pct">(${fmtPct((seg.val / unitTotal) * 100)})</span>
                </div>
              `).join('')}
            </div>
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
            <span class="u-font-size-11-5px-1ca9 u-font-weight-700-e3ec u-color-hex-15803d-4a12">ตรงเวลา ${fmtPct(att.on_time_rate_pct)}</span>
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
                <span class="dash-dot u-background-hex-0284c7-5192"></span>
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
            <strong class="u-font-size-11-5px-1ca9 u-color-hex-0f172a-46ba">${fmtMoney(totalCost)}</strong>
          </div>
          <div class="dash-donut-top">
            ${costDonutSvg}
            <div class="dash-donut-legend">${costLegendHtml}</div>
          </div>
        </div>
        ${attPanelHtml}
      </div>
      ${att.has_biometric_data && checked > 0 ? `
        <div class="dash-att-foot u-margin-top-10px-d2c1">
          <span>หักมาสาย/ออกก่อน: <strong class="u-color-hex-dc2626-2056">${fmtMoney(pay.total_deducted_pay)}</strong></span>
          <span>ระงับจ่ายรอลืมสแกน: <strong class="u-color-hex-b45309-6ddf">${fmtMoney(pay.total_held_pay)}</strong></span>
          <span>ยอดจ่ายสุทธิจริง: <strong class="u-color-hex-15803d-4a12">${fmtMoney(pay.total_net_pay)}</strong></span>
        </div>
      ` : ''}
    `;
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

      renderDailyTrendChart(data);
      renderWardStaffingChart(data);
      renderWardBudgetChart(data);
      renderAnalytics(data);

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
