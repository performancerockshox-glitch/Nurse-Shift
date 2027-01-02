/**
 * Executive Bento Command Dashboard
 * - โครงสร้าง 2 แถว: 4 การ์ด KPI พาสเทล + 3 การ์ด Bento (กราฟแท่งคู่ 12 เดือน/รายแผนก, โดนัทความครอบคลุม, แจ้งเตือนล่าสุด)
 * - ใช้ข้อมูล Single Source of Truth จาก GET /api/dashboard/overview
 * - ป้องกัน DOM Race Condition ด้วย reqSeq และรองรับการกดข้ามไปยังโมดูลเป้าหมายทันที
 */
(function () {
  let deps = null;
  let initialized = false;
  let reqSeq = 0;
  let lastData = null;
  let barChartMode = '12m';

  const { fmtInt } = window.SmartNurseUI;

  function fmtMoney(amountVal) {
    return `${fmtInt(amountVal)} บาท`;
  }

  function encodeTipHtml(htmlText) {
    return String(htmlText || '')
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

  function showChartTooltip(htmlText, clientX, clientY) {
    const tipNode = ensureTooltip();
    tipNode.innerHTML = htmlText;
    tipNode.style.display = 'block';
    const padPx = 14;
    const rect = tipNode.getBoundingClientRect();
    let leftPx = clientX + padPx;
    let topPx = clientY + padPx;
    if (leftPx + rect.width > window.innerWidth - 10) {
      leftPx = Math.max(10, clientX - rect.width - padPx);
    }
    if (topPx + rect.height > window.innerHeight - 10) {
      topPx = Math.max(10, clientY - rect.height - padPx);
    }
    tipNode.style.left = `${leftPx}px`;
    tipNode.style.top = `${topPx}px`;
  }

  function hideChartTooltip() {
    if (tooltipEl) tooltipEl.style.display = 'none';
  }

  function getKpiIconSvg(iconKey) {
    if (iconKey === 'staff') {
      return `<svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="9" cy="8" r="3.6"></circle>
        <path d="M2.5 19.2c0-3.1 2.9-5.2 6.5-5.2s6.5 2.1 6.5 5.2v.8h-13v-.8z"></path>
        <circle cx="16.8" cy="9.2" r="2.7" opacity="0.88"></circle>
        <path d="M16.2 14.2c2.9.2 5.3 1.9 5.3 4.8v1h-4.7v-.8c0-2-.2-3.6-.6-5z" opacity="0.88"></path>
      </svg>`;
    }
    if (iconKey === 'coverage') {
      return `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" fill="currentColor" fill-opacity="0.2"></path>
        <polyline points="9 12 11.2 14.2 15.5 9.8"></polyline>
      </svg>`;
    }
    if (iconKey === 'today') {
      return `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4.5" width="18" height="16.5" rx="2.5"></rect>
        <line x1="16" y1="2.5" x2="16" y2="6.5"></line>
        <line x1="8" y1="2.5" x2="8" y2="6.5"></line>
        <line x1="3" y1="9.5" x2="21" y2="9.5"></line>
        <circle cx="16" cy="15.5" r="3" fill="currentColor" stroke="none"></circle>
        <circle cx="9" cy="14" r="1.2" fill="currentColor" stroke="none"></circle>
        <circle cx="9" cy="17.5" r="1.2" fill="currentColor" stroke="none"></circle>
      </svg>`;
    }
    return `<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.4 0z"></path>
      <rect x="11" y="9" width="2" height="5.4" rx="1" fill="#6c5ce7"></rect>
      <circle cx="12" cy="17" r="1.2" fill="#6c5ce7"></circle>
    </svg>`;
  }

  function getAlertAvatarIcon(toneClass) {
    if (toneClass === 'is-rose') {
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path>
        <line x1="12" y1="9" x2="12" y2="13"></line>
        <line x1="12" y1="17" x2="12.01" y2="17"></line>
      </svg>`;
    }
    if (toneClass === 'is-amber') {
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="18" rx="2"></rect>
        <line x1="16" y1="2" x2="16" y2="6"></line>
        <line x1="8" y1="2" x2="8" y2="6"></line>
        <line x1="3" y1="10" x2="21" y2="10"></line>
        <polyline points="12 13 12 16 14 17.5"></polyline>
      </svg>`;
    }
    if (toneClass === 'is-indigo') {
      return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="17 1 21 5 17 9"></polyline>
        <path d="M3 11V9a4 4 0 0 1 4-4h14"></path>
        <polyline points="7 23 3 19 7 15"></polyline>
        <path d="M21 13v2a4 4 0 0 1-4 4H3"></path>
      </svg>`;
    }
    return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
      <polyline points="22 4 12 14.01 9 11.01"></polyline>
    </svg>`;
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

    tabRoot?.addEventListener('click', (eventObj) => {
      const modeBtn = eventObj.target.closest('[data-dash-bar-mode]');
      if (modeBtn) {
        const nextMode = modeBtn.dataset.dashBarMode === 'wards' ? 'wards' : '12m';
        if (nextMode !== barChartMode) {
          barChartMode = nextMode;
          syncBarModeButtons();
          if (lastData) renderMainPairedBarChart(lastData);
        }
        return;
      }

      const openUnitBtn = eventObj.target.closest('[data-dash-open-unit]');
      if (openUnitBtn) {
        const unitId = openUnitBtn.dataset.dashOpenUnit || '';
        const targetTab = openUnitBtn.dataset.dashOpenTab || 'matrix';
        const monthVal = document.getElementById('dash-month-input')?.value || '';
        deps?.navigateToTarget?.({ tabName: targetTab, unitId, monthStr: monthVal });
        return;
      }

      const jumpBtn = eventObj.target.closest('[data-dash-jump-tab]');
      if (jumpBtn) {
        const targetTab = jumpBtn.dataset.dashJumpTab || 'matrix';
        const unitId = jumpBtn.dataset.dashJumpUnit || '';
        const monthVal = document.getElementById('dash-month-input')?.value || '';
        deps?.navigateToTarget?.({ tabName: targetTab, unitId, monthStr: monthVal });
      }
    });

    tabRoot?.addEventListener('mousemove', (eventObj) => {
      const targetEl = eventObj.target.closest('[data-chart-tip]');
      if (!targetEl) {
        hideChartTooltip();
        return;
      }
      const tipHtml = targetEl.getAttribute('data-chart-tip');
      if (tipHtml) showChartTooltip(tipHtml, eventObj.clientX, eventObj.clientY);
    });
    tabRoot?.addEventListener('mouseleave', hideChartTooltip);
  }

  function syncBarModeButtons() {
    const modeButtons = document.querySelectorAll('#tab-dashboard [data-dash-bar-mode]');
    modeButtons.forEach((btnEl) => {
      const isCurrent = btnEl.dataset.dashBarMode === barChartMode;
      btnEl.classList.toggle('is-active', isCurrent);
      btnEl.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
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
      const optsHtml = [
        '<option value="ALL">ทุกหอผู้ป่วย / แผนก (รวมทั้งโรงพยาบาล)</option>',
        ...units.map(unitObj => `<option value="${deps.esc(unitObj.unit_id)}">${deps.esc(unitObj.unit_name)} (${deps.esc(unitObj.unit_code || unitObj.unit_id)})</option>`)
      ].join('');
      unitSel.innerHTML = optsHtml;
      if (prevVal === 'ALL' || units.some(unitObj => unitObj.unit_id === prevVal)) {
        unitSel.value = prevVal;
      } else {
        unitSel.value = 'ALL';
      }
    }
  }

  function renderLoadingState() {
    if (lastData) return;
    const loadingBox = '<div class="dash-empty-box"><div><strong>กำลังโหลดข้อมูลภาพรวม...</strong></div></div>';
    for (const boxId of ['dash-kpi-grid', 'dash-chart-main-bars', 'dash-analytics-body', 'dash-action-list']) {
      const boxEl = document.getElementById(boxId);
      if (boxEl) boxEl.innerHTML = loadingBox;
    }
  }

  function renderPastelKpiCards(data) {
    const gridEl = document.getElementById('dash-kpi-grid');
    if (!gridEl) return;

    const summary = data.summary || {};
    const todayInfo = summary.today || {};
    const actionsInfo = summary.actions || {};
    const covInfo = data.coverage_donut || {};
    const momInfo = data.mom_delta || {};

    const totalStaff = Number(summary.total_staff || 0);
    const rnCount = Number(summary.rn_count || 0);
    const pnCount = Number(summary.pn_count || 0);
    const unitCount = Number(summary.unit_count || 0);
    const pubUnits = Number(summary.published_units || 0);

    const isSlotMode = covInfo.mode === 'SHIFT_SLOTS';
    const covMainVal = isSlotMode ? Number(covInfo.compliant_count || 0) : pubUnits;
    const covMainUnit = isSlotMode ? 'กะ' : 'แผนก';

    let covTrendText = `ครบเกณฑ์ ${Number(covInfo.compliant_pct || 0)}% • ประกาศ ${fmtInt(pubUnits)}/${fmtInt(unitCount)} แผนก`;
    if (momInfo.shifts_change_pct !== null && momInfo.shifts_change_pct !== undefined) {
      const pctNum = Number(momInfo.shifts_change_pct);
      const arrowMark = pctNum >= 0 ? '↑' : '↓';
      const signMark = pctNum > 0 ? '+' : '';
      covTrendText = `${arrowMark} ${signMark}${pctNum}% เทียบเดือนก่อน (${Number(covInfo.compliant_pct || 0)}% ครบเกณฑ์)`;
    }

    const todayTotal = Number(todayInfo.total_d || 0) + Number(todayInfo.total_n || 0);
    const todayLabel = data.is_today_in_month
      ? 'ขึ้นปฏิบัติงานวันนี้'
      : `ขึ้นเวรวันที่ ${deps.formatDMY ? deps.formatDMY(data.focus_date) : data.focus_date}`;

    const pendingSwaps = Number(actionsInfo.pending_swaps || 0);
    const forgotScan = Number(actionsInfo.forgot_scan_pending || 0);
    const critCount = Number(summary.critical_count || 0);
    const urgentTotal = Number(actionsInfo.total_urgent_count || 0);
    const urgentTargetTab = pendingSwaps > 0 ? 'swaps' : (forgotScan > 0 ? 'attendance' : 'matrix');

    const kpiCards = [
      {
        toneClass: 'is-teal',
        iconKey: 'staff',
        label: 'ทะเบียนบุคลากรปฏิบัติงาน',
        value: fmtInt(totalStaff),
        unit: 'คน',
        trend: `RN ${fmtInt(rnCount)} • PN ${fmtInt(pnCount)} (${fmtInt(unitCount)} แผนก)`,
        jumpTab: 'staff'
      },
      {
        toneClass: 'is-emerald',
        iconKey: 'coverage',
        label: 'จัดเวรครบตามเกณฑ์',
        value: fmtInt(covMainVal),
        unit: covMainUnit,
        trend: covTrendText,
        jumpTab: 'matrix'
      },
      {
        toneClass: 'is-amber',
        iconKey: 'today',
        label: todayLabel,
        value: fmtInt(todayTotal),
        unit: 'คน',
        trend: `กะเช้า (D) ${fmtInt(todayInfo.total_d)} • กะดึก (N) ${fmtInt(todayInfo.total_n)} คน`,
        jumpTab: 'daily'
      },
      {
        toneClass: 'is-indigo',
        iconKey: 'urgent',
        label: 'คำขอค้าง/ต้องติดตาม',
        value: fmtInt(urgentTotal),
        unit: 'รายการ',
        trend: `รออนุมัติ ${fmtInt(pendingSwaps)} • วิกฤต ${fmtInt(critCount)} • ลืมสแกน ${fmtInt(forgotScan)}`,
        jumpTab: urgentTargetTab
      }
    ];

    gridEl.innerHTML = kpiCards.map((cardItem) => `
      <button type="button" class="dash-pastel-card ${cardItem.toneClass}" data-dash-jump-tab="${deps.esc(cardItem.jumpTab)}">
        <span class="dash-pastel-icon-box">${getKpiIconSvg(cardItem.iconKey)}</span>
        <span class="dash-pastel-content">
          <span class="dash-pastel-label">${deps.esc(cardItem.label)}</span>
          <span class="dash-pastel-value-row">
            <span class="dash-pastel-value">${deps.esc(cardItem.value)}</span>
            <span class="dash-pastel-unit">${deps.esc(cardItem.unit)}</span>
          </span>
          <span class="dash-pastel-trend">${deps.esc(cardItem.trend)}</span>
        </span>
      </button>
    `).join('');
  }

  function computeYAxisScale(rawMaxVal) {
    const safeMax = Math.max(4, Number(rawMaxVal || 0));
    let stepVal = 1;
    if (safeMax <= 8) stepVal = 2;
    else if (safeMax <= 20) stepVal = 5;
    else if (safeMax <= 40) stepVal = 10;
    else if (safeMax <= 100) stepVal = 25;
    else if (safeMax <= 200) stepVal = 50;
    else if (safeMax <= 500) stepVal = 100;
    else if (safeMax <= 1000) stepVal = 250;
    else if (safeMax <= 2000) stepVal = 500;
    else stepVal = Math.ceil(safeMax / 4 / 500) * 500;
    return {
      stepVal,
      yMax: Math.ceil(safeMax / stepVal) * stepVal
    };
  }

  function renderMonthly12mBars(data) {
    const stageEl = document.getElementById('dash-chart-main-bars');
    if (!stageEl) return;

    const months = Array.isArray(data.monthly_trend_12m) ? data.monthly_trend_12m : [];
    const totalAllShifts = months.reduce((acc, item) => acc + Number(item.total_shifts || 0), 0);
    if (months.length === 0 || totalAllShifts === 0) {
      stageEl.innerHTML = '<div class="dash-empty-box"><div><strong>ยังไม่มีข้อมูลจัดเวรย้อนหลัง 12 เดือนในแผนกที่เลือก</strong></div></div>';
      return;
    }

    const svgWidth = 620;
    const svgHeight = 232;
    const padLeft = 46;
    const padRight = 10;
    const padTop = 12;
    const padBottom = 30;
    const plotWidth = svgWidth - padLeft - padRight;
    const plotHeight = svgHeight - padTop - padBottom;

    const rawMax = Math.max(4, ...months.map(item => Math.max(Number(item.day_shifts || 0), Number(item.night_shifts || 0))));
    const { stepVal, yMax } = computeYAxisScale(rawMax);
    const yAt = (valNum) => padTop + plotHeight - (Math.max(0, Number(valNum || 0)) / yMax) * plotHeight;

    let gridHtml = '';
    for (let tickVal = 0; tickVal <= yMax; tickVal += stepVal) {
      const yCoord = yAt(tickVal);
      const isBase = tickVal === 0;
      const lineStroke = isBase ? '#64748b' : '#e2e8f0';
      const lineWidth = isBase ? '1.3' : '1';
      gridHtml += `<line x1="${padLeft}" y1="${yCoord.toFixed(1)}" x2="${svgWidth - padRight}" y2="${yCoord.toFixed(1)}" stroke="${lineStroke}" stroke-width="${lineWidth}" />`;
      gridHtml += `<text class="dash-svg-axis-label" x="${padLeft - 8}" y="${(yCoord + 4).toFixed(1)}" text-anchor="end">${fmtInt(tickVal)}</text>`;
    }

    const slotWidth = plotWidth / months.length;
    const barWidth = Math.min(13, Math.max(7, (slotWidth - 12) / 2));
    const barGap = 3;
    const pairWidth = barWidth * 2 + barGap;

    let barsHtml = '';
    months.forEach((monthItem, idx) => {
      const dayCount = Number(monthItem.day_shifts || 0);
      const nightCount = Number(monthItem.night_shifts || 0);
      const groupLeft = padLeft + idx * slotWidth + (slotWidth - pairWidth) / 2;
      const centerX = padLeft + idx * slotWidth + slotWidth / 2;
      const isSelectedMonth = monthItem.month === data.month;

      const dayY = yAt(dayCount);
      const dayH = Math.max(dayCount > 0 ? 3 : 0, padTop + plotHeight - dayY);
      const nightY = yAt(nightCount);
      const nightH = Math.max(nightCount > 0 ? 3 : 0, padTop + plotHeight - nightY);

      const tipHtml = `
        <strong>เดือน ${deps.esc(monthItem.label_th)} 25${deps.esc(monthItem.be_year_short)}</strong>
        <div class="tt-row"><span class="tt-label"><i class="dash-bento-dot is-day"></i>กะเช้า (D)</span><strong>${fmtInt(dayCount)} กะ</strong></div>
        <div class="tt-row"><span class="tt-label"><i class="dash-bento-dot is-night"></i>กะดึก (N)</span><strong>${fmtInt(nightCount)} กะ</strong></div>
        <div class="tt-row"><span class="tt-label">รวมทั้งหมด / OT</span><span>${fmtInt(monthItem.total_shifts)} กะ (OT ${fmtInt(monthItem.ot_shifts)})</span></div>
      `;

      const lblWeight = isSelectedMonth ? '800' : '600';
      const lblFill = isSelectedMonth ? '#0f172a' : '#475569';
      barsHtml += `<g class="dash-bar-group" data-chart-tip="${encodeTipHtml(tipHtml)}">`;
      if (isSelectedMonth) {
        barsHtml += `<rect x="${(padLeft + idx * slotWidth + 2).toFixed(1)}" y="${padTop}" width="${(slotWidth - 4).toFixed(1)}" height="${plotHeight}" rx="6" fill="#f1f5f9" opacity="0.65" />`;
      }
      if (dayH > 0) {
        barsHtml += `<rect class="dash-bar-rect" x="${groupLeft.toFixed(1)}" y="${dayY.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${dayH.toFixed(1)}" rx="2.5" fill="var(--dash-bar-day)" />`;
      }
      if (nightH > 0) {
        barsHtml += `<rect class="dash-bar-rect" x="${(groupLeft + barWidth + barGap).toFixed(1)}" y="${nightY.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${nightH.toFixed(1)}" rx="2.5" fill="var(--dash-bar-night)" />`;
      }
      barsHtml += `<text class="dash-svg-axis-label" style="fill:${lblFill};font-weight:${lblWeight};" x="${centerX.toFixed(1)}" y="${svgHeight - 9}" text-anchor="middle">${deps.esc(monthItem.label_th)}</text>`;
      barsHtml += '</g>';
    });

    stageEl.innerHTML = `
      <div class="dash-svg-wrap">
        <svg class="dash-svg-chart" viewBox="0 0 ${svgWidth} ${svgHeight}" preserveAspectRatio="xMidYMid meet">
          ${gridHtml}
          ${barsHtml}
        </svg>
      </div>
    `;
  }

  function renderWardPairedBars(data) {
    const stageEl = document.getElementById('dash-chart-main-bars');
    if (!stageEl) return;

    const wards = Array.isArray(data.wards) ? data.wards : [];
    if (wards.length === 0) {
      stageEl.innerHTML = '<div class="dash-empty-box"><div><strong>ไม่พบหอผู้ป่วยในขอบเขตที่เลือก</strong></div></div>';
      return;
    }

    const svgWidth = Math.max(580, wards.length * 76 + 56);
    const svgHeight = 232;
    const padLeft = 40;
    const padRight = 12;
    const padTop = 16;
    const padBottom = 34;
    const plotWidth = svgWidth - padLeft - padRight;
    const plotHeight = svgHeight - padTop - padBottom;

    const rawMax = Math.max(
      4,
      ...wards.map(wardItem => Math.max(
        Number(wardItem.today_d_rn || 0) + Number(wardItem.today_d_pn || 0),
        Number(wardItem.today_n_rn || 0) + Number(wardItem.today_n_pn || 0),
        Number(wardItem.min_rn_day || 0) + Number(wardItem.min_pn_day || 0)
      ))
    );
    const { stepVal, yMax } = computeYAxisScale(rawMax);
    const yAt = (valNum) => padTop + plotHeight - (Math.max(0, Number(valNum || 0)) / yMax) * plotHeight;

    let gridHtml = '';
    for (let tickVal = 0; tickVal <= yMax; tickVal += stepVal) {
      const yCoord = yAt(tickVal);
      const isBase = tickVal === 0;
      gridHtml += `<line x1="${padLeft}" y1="${yCoord.toFixed(1)}" x2="${svgWidth - padRight}" y2="${yCoord.toFixed(1)}" stroke="${isBase ? '#64748b' : '#e2e8f0'}" stroke-width="${isBase ? '1.3' : '1'}" />`;
      gridHtml += `<text class="dash-svg-axis-label" x="${padLeft - 8}" y="${(yCoord + 4).toFixed(1)}" text-anchor="end">${fmtInt(tickVal)}</text>`;
    }

    const slotWidth = plotWidth / wards.length;
    const barWidth = Math.min(20, Math.max(10, (slotWidth - 18) / 2));
    const barGap = 4;
    const pairWidth = barWidth * 2 + barGap;

    let barsHtml = '';
    wards.forEach((wardItem, idx) => {
      const actualD = Number(wardItem.today_d_rn || 0) + Number(wardItem.today_d_pn || 0);
      const actualN = Number(wardItem.today_n_rn || 0) + Number(wardItem.today_n_pn || 0);
      const minD = Number(wardItem.min_rn_day || 0) + Number(wardItem.min_pn_day || 0);
      const minN = Number(wardItem.min_rn_night || 0) + Number(wardItem.min_pn_night || 0);
      const groupLeft = padLeft + idx * slotWidth + (slotWidth - pairWidth) / 2;
      const centerX = padLeft + idx * slotWidth + slotWidth / 2;

      const dayY = yAt(actualD);
      const dayH = Math.max(actualD > 0 ? 3 : 0, padTop + plotHeight - dayY);
      const nightY = yAt(actualN);
      const nightH = Math.max(actualN > 0 ? 3 : 0, padTop + plotHeight - nightY);

      const tipHtml = `
        <strong>${deps.esc(wardItem.unit_name)} (${deps.esc(wardItem.unit_code || wardItem.unit_id)})</strong>
        <div class="tt-row"><span class="tt-label"><i class="dash-bento-dot is-day"></i>กะเช้า (D)</span><strong>${fmtInt(actualD)} / เกณฑ์ ${fmtInt(minD)} คน</strong></div>
        <div class="tt-row"><span class="tt-label"><i class="dash-bento-dot is-night"></i>กะดึก (N)</span><strong>${fmtInt(actualN)} / เกณฑ์ ${fmtInt(minN)} คน</strong></div>
        <div class="tt-row"><span class="tt-label">งบประมาณเดือนนี้</span><span>${fmtMoney(wardItem.scheduled_pay)}</span></div>
      `;

      const shortLbl = String(wardItem.unit_code || wardItem.unit_name || '').slice(0, 10);
      barsHtml += `<g class="dash-bar-group" data-dash-open-unit="${deps.esc(wardItem.unit_id)}" data-dash-open-tab="matrix" data-chart-tip="${encodeTipHtml(tipHtml)}">`;
      if (dayH > 0) {
        barsHtml += `<rect class="dash-bar-rect" x="${groupLeft.toFixed(1)}" y="${dayY.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${dayH.toFixed(1)}" rx="3" fill="var(--dash-bar-day)" />`;
      }
      if (nightH > 0) {
        barsHtml += `<rect class="dash-bar-rect" x="${(groupLeft + barWidth + barGap).toFixed(1)}" y="${nightY.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${nightH.toFixed(1)}" rx="3" fill="var(--dash-bar-night)" />`;
      }
      barsHtml += `<text class="dash-svg-axis-label" x="${centerX.toFixed(1)}" y="${svgHeight - 10}" text-anchor="middle">${deps.esc(shortLbl)}</text>`;
      barsHtml += '</g>';
    });

    stageEl.innerHTML = `
      <div class="dash-svg-wrap">
        <svg class="dash-svg-chart" viewBox="0 0 ${svgWidth} ${svgHeight}" preserveAspectRatio="xMidYMid meet">
          ${gridHtml}
          ${barsHtml}
        </svg>
      </div>
    `;
  }

  function renderMainPairedBarChart(data) {
    const titleEl = document.getElementById('dash-main-bar-title');
    if (barChartMode === 'wards') {
      if (titleEl) {
        const dayHint = data.is_today_in_month ? 'วันนี้' : deps.formatDMY(data.focus_date);
        titleEl.textContent = `สถิติกำลังพลขึ้นเวรรายแผนก (${dayHint})`;
      }
      renderWardPairedBars(data);
    } else {
      if (titleEl) titleEl.textContent = 'สถิติการจัดเวรย้อนหลัง 12 เดือน';
      renderMonthly12mBars(data);
    }
  }

  function renderCoverageDonut(data) {
    const wrapEl = document.getElementById('dash-analytics-body');
    const titleEl = document.getElementById('dash-donut-title');
    if (!wrapEl) return;

    const covInfo = data.coverage_donut || {};
    const isSlotMode = covInfo.mode === 'SHIFT_SLOTS';
    if (titleEl) {
      titleEl.textContent = isSlotMode ? 'ความครอบคลุมอัตรากำลัง' : 'สถานะตารางเวรรายแผนก';
    }

    const unitNoun = isSlotMode ? 'กะ' : 'แผนก';
    const segments = [
      {
        label: isSlotMode ? 'ครบตามเกณฑ์' : 'ประกาศตารางแล้ว',
        pct: Number(covInfo.compliant_pct || 0),
        count: Number(covInfo.compliant_count || 0),
        color: 'var(--dash-donut-ok)'
      },
      {
        label: isSlotMode ? 'เฝ้าระวัง/เตือน' : 'อยู่ระหว่างร่าง',
        pct: Number(covInfo.warning_pct || 0),
        count: Number(covInfo.warning_count || 0),
        color: 'var(--dash-donut-warn)'
      },
      {
        label: isSlotMode ? 'ต่ำกว่าเกณฑ์' : 'ยังไม่จัดตาราง',
        pct: Number(covInfo.deficit_pct || 0),
        count: Number(covInfo.deficit_count || 0),
        color: 'var(--dash-donut-crit)'
      }
    ];

    const centerX = 80;
    const centerY = 80;
    const radiusPx = 56;
    const circumference = 2 * Math.PI * radiusPx;
    const totalCount = Number(covInfo.total_count || 0);

    let offsetLen = 0;
    const arcsHtml = totalCount > 0
      ? segments.filter(seg => seg.count > 0).map((seg) => {
        const segLen = (seg.count / totalCount) * circumference;
        const tipHtml = `<strong>${deps.esc(seg.label)}</strong><div class="tt-row"><span class="tt-label">จำนวน</span><strong>${fmtInt(seg.count)} ${unitNoun} (${seg.pct}%)</strong></div>`;
        const arcSvg = `<circle class="dash-cov-seg" cx="${centerX}" cy="${centerY}" r="${radiusPx}" stroke="${seg.color}" stroke-dasharray="${segLen.toFixed(2)} ${(circumference - segLen).toFixed(2)}" stroke-dashoffset="${(-offsetLen).toFixed(2)}" transform="rotate(-90 ${centerX} ${centerY})" data-chart-tip="${encodeTipHtml(tipHtml)}"></circle>`;
        offsetLen += segLen;
        return arcSvg;
      }).join('')
      : '';

    const legendHtml = segments.map((seg) => {
      const tipHtml = `<strong>${deps.esc(seg.label)}</strong><div class="tt-row"><span class="tt-label">จำนวน</span><strong>${fmtInt(seg.count)} ${unitNoun} (${seg.pct}%)</strong></div>`;
      return `
        <div class="dash-cov-legend-item" data-chart-tip="${encodeTipHtml(tipHtml)}">
          <span class="dash-cov-legend-dot" style="background:${seg.color};"></span>
          <div class="dash-cov-legend-text">
            <span class="dash-cov-legend-name">${deps.esc(seg.label)}</span>
            <span class="dash-cov-legend-val">${seg.pct}%</span>
          </div>
        </div>
      `;
    }).join('');

    wrapEl.innerHTML = `
      <svg class="dash-cov-svg" viewBox="0 0 160 160" role="img" aria-label="สัดส่วนความครอบคลุมอัตรากำลัง ${Number(covInfo.compliant_pct || 0)}%">
        <circle class="dash-cov-ring-bg" cx="${centerX}" cy="${centerY}" r="${radiusPx}"></circle>
        ${arcsHtml}
        <text class="dash-cov-center-pct" x="${centerX}" y="80">${Number(covInfo.compliant_pct || 0)}%</text>
        <text class="dash-cov-center-lbl" x="${centerX}" y="99">${deps.esc(covInfo.status_label_th || 'ปกติ')}</text>
      </svg>
      <div class="dash-cov-legend">${legendHtml}</div>
    `;
  }

  function resolveAlertTone(actionItem) {
    if (actionItem.severity === 'CRITICAL') return 'is-rose';
    if (actionItem.category === 'SWAPS') return 'is-indigo';
    if (actionItem.severity === 'WARN' || actionItem.category === 'ATTENDANCE') return 'is-amber';
    return 'is-mint';
  }

  function renderRecentAlertsFeed(data) {
    const feedEl = document.getElementById('dash-action-list');
    if (!feedEl) return;

    const rawItems = Array.isArray(data.action_items) ? data.action_items : [];
    const displayRows = rawItems.slice(0, 3).map((item) => ({
      toneClass: resolveAlertTone(item),
      title: item.title || 'รายการต้องติดตาม',
      detail: item.detail || '',
      targetTab: item.target_tab || 'matrix',
      unitId: item.unit_id || ''
    }));

    const summary = data.summary || {};
    const payrollInfo = summary.payroll || {};
    const attInfo = summary.attendance || {};

    if (displayRows.length < 3) {
      if (attInfo.has_biometric_data && Number(attInfo.checked_shifts || 0) > 0) {
        displayRows.push({
          toneClass: 'is-mint',
          title: `สแกนนิ้วตรงเวลา ${attInfo.on_time_rate_pct}% (${fmtInt(attInfo.on_time_shifts)} กะ)`,
          detail: `ยอดจ่ายสุทธิจริง ${fmtMoney(payrollInfo.total_net_pay)}`,
          targetTab: 'attendance',
          unitId: ''
        });
      } else {
        displayRows.push({
          toneClass: 'is-mint',
          title: `ประกาศตารางแล้ว ${fmtInt(summary.published_units)}/${fmtInt(summary.unit_count)} แผนก`,
          detail: `งบค่าตอบแทนตามตาราง ${fmtMoney(payrollInfo.total_scheduled_pay)}`,
          targetTab: 'matrix',
          unitId: ''
        });
      }
    }

    if (displayRows.length === 1 && rawItems.length === 0) {
      displayRows.push({
        toneClass: 'is-indigo',
        title: 'ไม่มีคำขอแลกเวร/จองเวรค้างอนุมัติ',
        detail: 'ระบบและเกณฑ์ความปลอดภัยอยู่ในภาวะปกติ',
        targetTab: 'swaps',
        unitId: ''
      });
    }

    feedEl.innerHTML = displayRows.slice(0, 4).map((rowItem) => `
      <button type="button" class="dash-alert-row" data-dash-jump-tab="${deps.esc(rowItem.targetTab)}" data-dash-jump-unit="${deps.esc(rowItem.unitId)}">
        <span class="dash-alert-avatar ${rowItem.toneClass}">${getAlertAvatarIcon(rowItem.toneClass)}</span>
        <span class="dash-alert-text">
          <span class="dash-alert-title">${deps.esc(rowItem.title)}</span>
          <span class="dash-alert-sub">${deps.esc(rowItem.detail)}</span>
        </span>
      </button>
    `).join('');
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
      if (unitSel && data.unit_filter && (data.unit_filter === 'ALL' || (data.available_units || []).some(unitObj => unitObj.unit_id === data.unit_filter))) {
        unitSel.value = data.unit_filter;
      }

      if (metaEl) {
        const monthLbl = deps.formatThaiMonthLabel ? deps.formatThaiMonthLabel(data.month) : data.month;
        metaEl.textContent = `ข้อมูลประจำเดือน ${monthLbl} • อัปเดตจาก Single Source of Truth (${fmtInt(data.summary?.unit_count || 0)} แผนก)`;
      }

      syncBarModeButtons();
      renderPastelKpiCards(data);
      renderMainPairedBarChart(data);
      renderCoverageDonut(data);
      renderRecentAlertsFeed(data);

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
