/**
 * Frontend Controller: Smart Hour-Deficit & Equitable D:N Balance Auto-Completer
 * ระบบเติมกะอัตโนมัติสำหรับพยาบาลที่ชั่วโมงทำงานไม่ครบเกณฑ์ของเดือน + เกลี่ยความเท่าเทียมสัดส่วนเวร D : N (±3–4 เวร)
 * ทำงานร่วมกับ app.js ผ่าน window.DeficitAutoFillModule
 */
(function () {
  let deps = null;
  let initialized = false;
  let lastPreview = null;
  let canApplyNow = true;
  let horizonMsg = '';
  let loading = false;
  let previewRequestSeq = 0;
  let lastKpiHtml = '';
  let lastTbodyHtml = '';

  // แผนที่สถานะโต้ตอบรายบุคคลและรายชิปกะในหน้า Preview
  // staffEnabledMap[staffId] = boolean
  // chipStateMap[`${staffId}_${workDate}`] = { staff_id, work_date, shift_code, enabled, reason_th, relaxed_spread }
  let staffEnabledMap = {};
  let chipStateMap = {};
  let dayOnlySet = new Set();

  const {
    fmtSigned: formatSigned,
    formatShortDate,
    SYSTEM_NOTES
  } = window.SmartNurseUI;

  function getFairnessBadgeMeta(diff, idealSpread, maxSpread, isDayOnly) {
    if (isDayOnly) {
      return { cls: 'exempt', text: 'เฉพาะเช้า' };
    }
    const abs = Math.abs(diff);
    const sign = formatSigned(diff);
    if (abs <= idealSpread) {
      return { cls: 'ok', text: `Δ ${sign}` };
    }
    if (abs <= maxSpread) {
      return { cls: 'warn', text: `Δ ${sign}` };
    }
    return { cls: 'bad', text: `Δ ${sign}` };
  }

  function getControlValues() {
    const targetMode = document.getElementById('deficit-target-mode')?.value || 'STANDARD_HOURS';
    const maxDnSpread = Number(document.getElementById('deficit-max-spread')?.value || 4);
    const respectPendingRequests = document.getElementById('deficit-respect-pending')?.checked !== false;
    const onlyShortfall = document.getElementById('deficit-only-shortfall')?.checked !== false;
    return { targetMode, maxDnSpread, respectPendingRequests, onlyShortfall };
  }

  function computeStaffLiveProjection(staffRow) {
    const enabledStaff = staffEnabledMap[staffRow.staff_id] !== false;
    let addD = 0;
    let addN = 0;
    let activeCount = 0;
    let addHours = 0;
    for (const sh of (staffRow.proposed_shifts || [])) {
      const key = `${staffRow.staff_id}_${sh.work_date}`;
      const st = chipStateMap[key];
      if (enabledStaff && st && st.enabled) {
        activeCount++;
        addHours += Number(st.hours || sh.hours || 12);
        if (st.shift_code === 'D') addD++;
        else if (st.shift_code === 'N') addN++;
      }
    }
    const afterD = Number(staffRow.before_d || 0) + addD;
    const afterN = Number(staffRow.before_n || 0) + addN;
    const afterHours = Math.round((Number(staffRow.before_hours || 0) + addHours) * 100) / 100;
    return {
      enabledStaff,
      activeCount,
      addD,
      addN,
      addHours: Math.round(addHours * 100) / 100,
      afterD,
      afterN,
      afterDiff: afterD - afterN,
      afterHours
    };
  }

  function collectSelectedPlacements() {
    if (!lastPreview) return [];
    const out = [];
    for (const row of (lastPreview.all_staff || [])) {
      if (staffEnabledMap[row.staff_id] === false) continue;
      for (const sh of (row.proposed_shifts || [])) {
        const key = `${row.staff_id}_${sh.work_date}`;
        const st = chipStateMap[key];
        if (!st || !st.enabled) continue;
        out.push({
          staff_id: row.staff_id,
          work_date: sh.work_date,
          shift_code: st.shift_code,
          hours: Number(st.hours || sh.hours || 12),
          is_partial_shift: Boolean(st.is_partial_shift || sh.is_partial_shift),
          is_adhoc: Boolean(st.is_adhoc || sh.is_adhoc),
          custom_start_time: st.custom_start_time || sh.custom_start_time || '',
          custom_end_time: st.custom_end_time || sh.custom_end_time || '',
          assigned_zone: st.assigned_zone || sh.assigned_zone || '',
          reason_th: st.reason_th || sh.reason_th || 'เติมกะให้ครบชั่วโมง/สมดุล D:N'
        });
      }
    }
    return out;
  }

  function hydrateInteractiveStateFromPreview(preview) {
    staffEnabledMap = {};
    chipStateMap = {};
    dayOnlySet = new Set(preview?.options?.day_only_staff_ids || []);

    for (const row of (preview?.all_staff || [])) {
      const hasProposed = Array.isArray(row.proposed_shifts) && row.proposed_shifts.length > 0;
      staffEnabledMap[row.staff_id] = hasProposed;
      for (const sh of (row.proposed_shifts || [])) {
        const key = `${row.staff_id}_${sh.work_date}`;
        chipStateMap[key] = {
          staff_id: row.staff_id,
          work_date: sh.work_date,
          shift_code: sh.shift_code,
          hours: Number(sh.hours || 12),
          is_partial_shift: Boolean(sh.is_partial_shift),
          is_adhoc: Boolean(sh.is_adhoc),
          custom_start_time: sh.custom_start_time || '',
          custom_end_time: sh.custom_end_time || '',
          assigned_zone: sh.assigned_zone || '',
          enabled: true,
          reason_th: sh.reason_th || '',
          relaxed_spread: Boolean(sh.relaxed_spread)
        };
      }
    }
  }

  function renderPreviewUI() {
    const esc = deps.esc;
    const p = lastPreview;
    const kpiEl = document.getElementById('deficit-kpi-strip');
    const tbody = document.getElementById('deficit-preview-tbody');
    const subEl = document.getElementById('deficit-modal-subtitle');
    const warnEl = document.getElementById('deficit-horizon-warn');
    const applyBtn = document.getElementById('btn-deficit-apply');
    const undoBtn = document.getElementById('btn-deficit-undo');
    const selectAllEl = document.getElementById('deficit-select-all');
    if (!p || !kpiEl || !tbody) return;

    const { onlyShortfall } = getControlValues();
    const idealSpread = Number(p.options?.ideal_dn_spread || 3);
    const maxSpread = Number(p.options?.max_dn_spread || 4);

    if (subEl) {
      const nextSub = `${p.unit?.unit_name || ''} • เดือน ${deps.formatThaiMonthLabel(p.month)} (${p.days_in_month} วัน • หยุด ส-อา/นักขัตฤกษ์ ${p.weekend_and_holiday_count} วัน • วันทำการ ${p.standard_workdays} วัน × ${p.std_hours_per_day} ชม. = ${p.standard_monthly_hours} ชม.)`;
      if (subEl.textContent !== nextSub) subEl.textContent = nextSub;
    }

    if (warnEl) {
      const nextDisplay = (!canApplyNow && horizonMsg) ? 'block' : 'none';
      if (warnEl.style.display !== nextDisplay) warnEl.style.display = nextDisplay;
      if (nextDisplay === 'block') {
        const nextWarn = `⚠️ ${horizonMsg} (สามารถดูพรีวิวได้ แต่ยังไม่สามารถบันทึกทับลงตารางเดือนที่ยังไม่เปิดรอบได้)`;
        if (warnEl.textContent !== nextWarn) warnEl.textContent = nextWarn;
      }
    }

    const selectedPlacements = collectSelectedPlacements();
    const selD = selectedPlacements.filter(x => x.shift_code === 'D' && !x.is_partial_shift).length;
    const selN = selectedPlacements.filter(x => x.shift_code === 'N').length;
    const selPartial = selectedPlacements.filter(x => x.is_partial_shift).length;
    const selHours = Math.round(selectedPlacements.reduce((acc, x) => acc + Number(x.hours || 12), 0) * 100) / 100;

    let liveImbalanced = 0;
    let liveResolved = 0;
    for (const row of (p.all_staff || [])) {
      const proj = computeStaffLiveProjection(row);
      if (!row.is_day_only && Math.abs(proj.afterDiff) > maxSpread) liveImbalanced++;
      if (row.shifts_needed > 0 && proj.afterHours >= row.target_hours) liveResolved++;
    }

    const nextKpiHtml = `
      <div class="deficit-kpi-card">
        <span class="dk-label">เกณฑ์ชั่วโมงทำงานเดือนนี้</span>
        <strong class="dk-val is-teal">${p.standard_monthly_hours} ชม.</strong>
        <small class="dk-sub">(${p.days_in_month} วัน − หยุด ${p.weekend_and_holiday_count} วัน) × ${p.std_hours_per_day} ชม.</small>
      </div>
      <div class="deficit-kpi-card">
        <span class="dk-label">บุคลากรชั่วโมงไม่ครบเกณฑ์</span>
        <strong class="dk-val ${p.summary.deficit_staff_count > 0 ? 'is-amber' : 'is-green'}">${p.summary.deficit_staff_count} / ${p.summary.total_active_staff} คน</strong>
        <small class="dk-sub">เติมครบพอดีเกณฑ์แล้ว ${liveResolved} คน</small>
      </div>
      <div class="deficit-kpi-card">
        <span class="dk-label">กะที่เลือกเติมลงตาราง</span>
        <strong class="dk-val is-blue">+${selectedPlacements.length} กะ (+${selHours} ชม.)</strong>
        <small class="dk-sub">เวร D: ${selD} • เวร N: ${selN}${selPartial > 0 ? ` • กะสั้น: ${selPartial}` : ''}</small>
      </div>
      <div class="deficit-kpi-card">
        <span class="dk-label">สมดุล D : N หลังเติม (±${maxSpread})</span>
        <strong class="dk-val ${liveImbalanced === 0 ? 'is-green' : 'is-red'}">${liveImbalanced === 0 ? 'สมดุลครบทุกคน' : `เกินกรอบ ${liveImbalanced} คน`}</strong>
        <small class="dk-sub">เกณฑ์เหมาะสม ≤ ±${idealSpread} เวร (ผ่อนผัน ±${maxSpread})</small>
      </div>
    `;
    if (nextKpiHtml !== lastKpiHtml) {
      kpiEl.innerHTML = nextKpiHtml;
      lastKpiHtml = nextKpiHtml;
    }

    const visibleRows = onlyShortfall
      ? (p.all_staff || []).filter(r => r.shifts_needed > 0)
      : (p.all_staff || []);

    if (selectAllEl) {
      const selectableRows = visibleRows.filter(r => (r.proposed_shifts || []).length > 0);
      const allChecked = selectableRows.length > 0 && selectableRows.every(r => staffEnabledMap[r.staff_id] !== false);
      selectAllEl.checked = allChecked;
      selectAllEl.disabled = selectableRows.length === 0;
    }

    let nextTbodyHtml = '';
    if (visibleRows.length === 0) {
      nextTbodyHtml = `
        <tr>
          <td colspan="7" style="text-align:center; padding:32px 16px; color:#15803d; font-weight:600;">
            บุคลากรทุกคนในแผนกนี้มีชั่วโมงทำงานครบตามเกณฑ์เป้าหมาย (${p.options.target_mode === 'QUOTA_SHIFTS' ? 'โควตากะปกติ' : `${p.standard_monthly_hours} ชม.`}) แล้ว
            <div style="font-size:12px; font-weight:400; color:#64748b; margin-top:4px;">หากต้องการตรวจดูสมดุลเวร D : N ของทุกคน ให้เอาเครื่องหมาย "แสดงเฉพาะคนชม.ไม่ครบ" ออก</div>
          </td>
        </tr>
      `;
    } else {
      nextTbodyHtml = visibleRows.map(row => {
        const proj = computeStaffLiveProjection(row);
        const hasChips = Array.isArray(row.proposed_shifts) && row.proposed_shifts.length > 0;
        const isRowChecked = hasChips && staffEnabledMap[row.staff_id] !== false;
        const beforeBadge = getFairnessBadgeMeta(row.before_dn_diff, idealSpread, maxSpread, row.is_day_only);
        const afterBadge = getFairnessBadgeMeta(proj.afterDiff, idealSpread, maxSpread, row.is_day_only);
        const roleCls = row.staff_type === 'RN' ? 'rn' : 'pn';

        const hist = row.history || { prev_d: 0, prev_n: 0, prev_diff: 0, night_comp_credit: 0 };
        const histText = (hist.prev_d + hist.prev_n) > 0
          ? `D ${hist.prev_d} : N ${hist.prev_n}`
          : 'ไม่มีประวัติ';
        const compTag = hist.night_comp_credit >= 8
          ? '<div class="deficit-comp-tag is-plus" title="เดือนก่อนรับเวรเช้ามากกว่าค่าเฉลี่ยกลุ่ม — เดือนนี้ได้คิวเวร N ชดเชยก่อน">+คิวชดเชย N</div>'
          : (hist.night_comp_credit <= -8
            ? '<div class="deficit-comp-tag is-minus" title="เดือนก่อนได้เวร N มากกว่าค่าเฉลี่ยกลุ่ม">เดือนก่อน N เยอะ</div>'
            : '');

        const hoursOkAfter = proj.afterHours >= row.target_hours;
        const chipsHtml = hasChips
          ? row.proposed_shifts.map(sh => {
            const key = `${row.staff_id}_${sh.work_date}`;
            const st = chipStateMap[key] || { shift_code: sh.shift_code, enabled: true, hours: sh.hours || 12, is_partial_shift: Boolean(sh.is_partial_shift), assigned_zone: sh.assigned_zone || '' };
            const activeCls = (isRowChecked && st.enabled) ? 'is-on' : 'is-off';
            const isPartial = Boolean(st.is_partial_shift || sh.is_partial_shift);
            const shiftCls = isPartial ? 'is-partial' : (st.shift_code === 'N' ? 'is-n' : 'is-d');
            const codeLabel = isPartial ? (st.assigned_zone || `D${st.hours || sh.hours}`) : st.shift_code;
            const timeTxt = isPartial && (st.custom_start_time || sh.custom_start_time)
              ? ` (${st.custom_start_time || sh.custom_start_time}–${st.custom_end_time || sh.custom_end_time} น.)`
              : '';
            const tip = `${deps.formatDMY(sh.work_date)} • กะ ${codeLabel}${timeTxt} • ${sh.reason_th || ''}`;
            return `
              <span class="deficit-shift-chip ${shiftCls} ${activeCls}" title="${esc(tip)}">
                <button type="button" class="dsc-toggle" data-chip-toggle="${esc(key)}">
                  <span class="dsc-date">${esc(formatShortDate(sh.work_date))}</span>
                  <strong class="dsc-code">${esc(codeLabel)}</strong>
                </button>
                ${(row.is_day_only || isPartial) ? '' : `<button type="button" class="dsc-flip" data-chip-flip="${esc(key)}" title="สลับกะ D ↔ N">⇄</button>`}
              </span>
            `;
          }).join('')
          : (row.shifts_needed > 0
            ? `<span class="deficit-empty-note">${esc(row.unfilled_reason || 'ไม่พบวันว่างที่ผ่านกฎความปลอดภัยและโควตาแผนก')}</span>`
            : '<span class="deficit-ok-note">ครบชั่วโมงเกณฑ์แล้ว</span>');

        const unfilledNote = (row.unfilled_shifts_count > 0 && hasChips)
          ? `<div class="deficit-unfilled-warn">ขาดอีก ${row.unfilled_shifts_count} กะ (${esc(row.unfilled_reason)})</div>`
          : '';

        return `
          <tr class="${row.shifts_needed > 0 ? 'is-deficit-row' : 'is-ok-row'} ${!isRowChecked && hasChips ? 'is-unchecked' : ''}">
            <td style="text-align:center;">
              <input type="checkbox" class="deficit-row-check" data-staff-check="${esc(row.staff_id)}" ${isRowChecked ? 'checked' : ''} ${hasChips ? '' : 'disabled'} />
            </td>
            <td>
              <div class="deficit-staff-name">
                <span class="deficit-role-tag ${roleCls}">${esc(row.staff_type)}</span>
                <strong>${esc(row.full_name)}</strong>
              </div>
              <div class="deficit-staff-sub">
                ${esc(row.clinical_ladder || '')}${row.pending_hours_counted > 0 ? ` • รวมคำขอค้าง +${row.pending_hours_counted} ชม.` : ''}
              </div>
            </td>
            <td style="text-align:center;">
              <input type="checkbox" class="deficit-dayonly-check" data-dayonly-staff="${esc(row.staff_id)}" ${dayOnlySet.has(row.staff_id) || row.is_day_only ? 'checked' : ''} title="ติ๊กเพื่อให้ระบบเติมเฉพาะเวรเช้า D เท่านั้น และยกเว้นเกณฑ์สมดุล D:N" />
            </td>
            <td style="text-align:center;">
              <div class="deficit-hist-val">${esc(histText)}</div>
              ${compTag}
            </td>
            <td style="text-align:center;">
              <div class="deficit-hrs-flow">
                <span class="dh-before">${row.before_hours}</span>
                <span class="dh-arrow">➔</span>
                <strong class="dh-after ${hoursOkAfter ? 'is-ok' : 'is-short'}">${proj.afterHours}</strong>
              </div>
              <div class="deficit-hrs-target">เกณฑ์ ${row.target_hours} ชม.</div>
            </td>
            <td style="text-align:center;">
              <div class="deficit-dn-flow">
                <span>${row.before_d}:${row.before_n}</span>
                <span class="deficit-dn-pill ${beforeBadge.cls}">${esc(beforeBadge.text)}</span>
                <span class="dh-arrow">➔</span>
                <strong>${proj.afterD}:${proj.afterN}</strong>
                <span class="deficit-dn-pill ${afterBadge.cls}">${esc(afterBadge.text)}</span>
              </div>
            </td>
            <td>
              <div class="deficit-chips-wrap">${chipsHtml}</div>
              ${unfilledNote}
            </td>
          </tr>
        `;
      }).join('');
    }
    if (nextTbodyHtml !== lastTbodyHtml) {
      tbody.innerHTML = nextTbodyHtml;
      lastTbodyHtml = nextTbodyHtml;
    }

    if (applyBtn) {
      const nextDisabled = loading || !canApplyNow || selectedPlacements.length === 0;
      const nextApplyTxt = selectedPlacements.length > 0
        ? `ยืนยันเติมกะที่เลือก (${selectedPlacements.length} กะ ➔ Draft)`
        : 'ไม่มีกะที่เลือกเติม';
      if (applyBtn.disabled !== nextDisabled) applyBtn.disabled = nextDisabled;
      if (applyBtn.textContent !== nextApplyTxt) applyBtn.textContent = nextApplyTxt;
    }

    if (undoBtn) {
      const existingAuto = Number(p.summary?.existing_autofill_cells_count || 0);
      const nextUndoDisp = existingAuto > 0 ? 'inline-flex' : 'none';
      const nextUndoTxt = `ยกเลิกเวรที่เติมอัตโนมัติ (Undo ${existingAuto} ช่อง)`;
      if (undoBtn.style.display !== nextUndoDisp) undoBtn.style.display = nextUndoDisp;
      if (undoBtn.textContent !== nextUndoTxt) undoBtn.textContent = nextUndoTxt;
      if (undoBtn.disabled !== loading) undoBtn.disabled = loading;
    }
  }

  async function fetchPreview({ persistDayOnly = false } = {}) {
    if (!deps) return;
    const st = deps.getState();
    const unitId = st.currentUnitId;
    const monthStr = st.currentMonth;
    if (!unitId || !monthStr) {
      deps.showToast('กรุณาเลือกแผนกและเดือนที่ต้องการตรวจสอบก่อน', 'error');
      return;
    }

    const reqSeq = ++previewRequestSeq;
    loading = true;
    const tbody = document.getElementById('deficit-preview-tbody');
    const tableWrap = document.querySelector('#modal-deficit-autofill .deficit-table-wrap');
    const recalcBtn = document.getElementById('btn-deficit-recalc');
    const prevScrollTop = tableWrap ? tableWrap.scrollTop : 0;

    // แสดงแถว Loading เฉพาะตอนเปิดครั้งแรกที่ยังไม่มีข้อมูลเท่านั้น
    if (!lastPreview && tbody) {
      lastTbodyHtml = '';
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:28px; color:#64748b;">กำลังวิเคราะห์ชั่วโมงทำงาน ประวัติย้อนหลัง และเกลี่ยสมดุล D:N...</td></tr>';
    }

    // หน่วง 300ms ก่อนแสดงสถานะกำลังคำนวณ เพื่อไม่ให้เกิดการวูบ/กระพริบเมื่อ API ตอบกลับเร็ว
    const slowTimer = setTimeout(() => {
      if (reqSeq !== previewRequestSeq || !loading) return;
      if (recalcBtn) {
        recalcBtn.disabled = true;
        recalcBtn.textContent = 'กำลังคำนวณ...';
      }
    }, 300);

    try {
      const { targetMode, maxDnSpread, respectPendingRequests } = getControlValues();
      const payload = {
        unitId,
        month: monthStr,
        targetMode,
        maxDnSpread,
        respectPendingRequests
      };
      if (persistDayOnly) {
        payload.dayOnlyStaffIds = Array.from(dayOnlySet);
        payload.persistDayOnly = true;
      }

      const res = await deps.api('/api/roster/deficit-fill/preview', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (reqSeq !== previewRequestSeq) return;
      lastPreview = res.preview;
      canApplyNow = res.canApply !== false;
      horizonMsg = res.horizon?.valid === false ? (res.horizon?.message || '') : '';
      hydrateInteractiveStateFromPreview(lastPreview);
    } catch (err) {
      if (reqSeq !== previewRequestSeq) return;
      if (!lastPreview && tbody) {
        lastTbodyHtml = '';
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:24px; color:#dc2626;">เกิดข้อผิดพลาด: ${deps.esc(err.message)}</td></tr>`;
      }
      deps.showToast(`⛔ ${err.message}`, 'error');
    } finally {
      clearTimeout(slowTimer);
      if (reqSeq !== previewRequestSeq) return;
      loading = false;
      if (recalcBtn) {
        if (recalcBtn.disabled) recalcBtn.disabled = false;
        if (recalcBtn.textContent !== 'คำนวณใหม่') recalcBtn.textContent = 'คำนวณใหม่';
      }
      if (lastPreview) {
        renderPreviewUI();
        if (tableWrap) tableWrap.scrollTop = prevScrollTop;
      }
    }
  }

  async function handleApply() {
    if (!deps || !lastPreview || loading) return;
    const placements = collectSelectedPlacements();
    if (placements.length === 0) {
      deps.showToast('กรุณาเลือกอย่างน้อย 1 กะที่ต้องการเติมลงตาราง', 'error');
      return;
    }
    const st = deps.getState();
    const applyBtn = document.getElementById('btn-deficit-apply');
    loading = true;
    if (applyBtn) {
      applyBtn.disabled = true;
      applyBtn.textContent = 'กำลังบันทึกกะลงตาราง...';
    }

    try {
      const res = await deps.api('/api/roster/deficit-fill/apply', {
        method: 'POST',
        body: JSON.stringify({
          unitId: st.currentUnitId,
          month: st.currentMonth,
          placements,
          dayOnlyStaffIds: Array.from(dayOnlySet)
        })
      });

      const r = res.result || {};
      const parts = [`เติมกะอัตโนมัติลงตาราง Draft สำเร็จ ${r.appliedCount || 0} กะ`];
      if (r.skippedOccupiedCount > 0) parts.push(`ข้ามช่องที่มีเวรเดิม ${r.skippedOccupiedCount} ช่อง`);
      if (r.skippedRuleConflictCount > 0) parts.push(`ข้ามช่องที่ติดกฎความปลอดภัย/โควตา ${r.skippedRuleConflictCount} ช่อง`);

      deps.showToast(parts.join(' • '), r.skippedRuleConflictCount > 0 ? 'warn' : 'success');
      if (typeof deps.onRosterUpdated === 'function') {
        deps.onRosterUpdated(res);
      }
      closeModal();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    } finally {
      loading = false;
      if (lastPreview) renderPreviewUI();
    }
  }

  async function handleUndo() {
    if (!deps || loading) return;
    const st = deps.getState();
    const existingAuto = Number(lastPreview?.summary?.existing_autofill_cells_count || 0);
    if (existingAuto <= 0) return;

    const ok = window.confirm(`ต้องการล้างเฉพาะเวรที่ระบบเติมอัตโนมัติ (${SYSTEM_NOTES.AUTO_FILL_PREFIX}) จำนวน ${existingAuto} ช่อง ในเดือน ${deps.formatThaiMonthLabel(st.currentMonth)} ใช่หรือไม่?\n(เวรที่หัวหน้าจัดเองและคำขอที่อนุมัติแล้วจะไม่ถูกลบ)`);
    if (!ok) return;

    loading = true;
    try {
      const res = await deps.api('/api/roster/deficit-fill/undo', {
        method: 'POST',
        body: JSON.stringify({
          unitId: st.currentUnitId,
          month: st.currentMonth
        })
      });
      deps.showToast(`ยกเลิกกะที่ระบบเติมอัตโนมัติเรียบร้อยแล้ว ${res.removedCount || 0} ช่อง`, 'success');
      if (typeof deps.onRosterUpdated === 'function') {
        deps.onRosterUpdated(res);
      }
      await fetchPreview();
    } catch (err) {
      deps.showToast(`⛔ ${err.message}`, 'error');
    } finally {
      loading = false;
      if (lastPreview) renderPreviewUI();
    }
  }

  function openModal() {
    const modal = document.getElementById('modal-deficit-autofill');
    if (!modal) return;
    const st = deps?.getState?.();
    if (!lastPreview || lastPreview.unit?.unit_id !== st?.currentUnitId || lastPreview.month !== st?.currentMonth) {
      lastPreview = null;
      lastKpiHtml = '';
      lastTbodyHtml = '';
    }
    modal.style.display = 'flex';
    fetchPreview();
  }

  function closeModal() {
    const modal = document.getElementById('modal-deficit-autofill');
    if (modal) modal.style.display = 'none';
  }

  function updateToolbarBadge(rosterData) {
    const badge = document.getElementById('deficit-staff-count-badge');
    const btn = document.getElementById('btn-open-deficit-autofill');
    if (!badge || !btn) return;
    const stdHours = Number(rosterData?.evaluation?.standardMonthlyHours || 0);
    const stats = Array.isArray(rosterData?.evaluation?.staffStats)
      ? rosterData.evaluation.staffStats
      : Object.values(rosterData?.evaluation?.staffStats || {});
    if (!stdHours || stats.length === 0) {
      badge.style.display = 'none';
      return;
    }
    const deficitCount = stats.filter(s => Number(s.total_hours || 0) < stdHours).length;
    badge.textContent = String(deficitCount);
    badge.style.display = deficitCount > 0 ? 'inline-flex' : 'none';
    btn.title = deficitCount > 0
      ? `พบบุคลากรชั่วโมงทำงานต่ำกว่าเกณฑ์เดือนนี้ (${stdHours} ชม.) จำนวน ${deficitCount} คน — คลิกเพื่อดูพรีวิวเติมกะและเกลี่ยสมดุล D:N`
      : `บุคลากรทุกคนครบเกณฑ์ ${stdHours} ชม. แล้ว — คลิกเพื่อตรวจสอบความเท่าเทียมสัดส่วนเวร D:N`;
  }

  function bindEvents() {
    document.getElementById('btn-open-deficit-autofill')?.addEventListener('click', openModal);
    document.getElementById('btn-close-deficit-modal')?.addEventListener('click', closeModal);
    document.getElementById('btn-deficit-recalc')?.addEventListener('click', () => fetchPreview());
    document.getElementById('btn-deficit-apply')?.addEventListener('click', handleApply);
    document.getElementById('btn-deficit-undo')?.addEventListener('click', handleUndo);

    document.getElementById('deficit-target-mode')?.addEventListener('change', () => fetchPreview());
    document.getElementById('deficit-max-spread')?.addEventListener('change', () => fetchPreview());
    document.getElementById('deficit-respect-pending')?.addEventListener('change', () => fetchPreview());
    document.getElementById('deficit-only-shortfall')?.addEventListener('change', () => renderPreviewUI());

    document.getElementById('deficit-select-all')?.addEventListener('change', (e) => {
      const checked = Boolean(e.target.checked);
      const { onlyShortfall } = getControlValues();
      const rows = onlyShortfall
        ? (lastPreview?.all_staff || []).filter(r => r.shifts_needed > 0)
        : (lastPreview?.all_staff || []);
      for (const r of rows) {
        if ((r.proposed_shifts || []).length > 0) {
          staffEnabledMap[r.staff_id] = checked;
        }
      }
      renderPreviewUI();
    });

    const modal = document.getElementById('modal-deficit-autofill');
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    const tbody = document.getElementById('deficit-preview-tbody');
    tbody?.addEventListener('change', (e) => {
      const rowChk = e.target.closest('.deficit-row-check');
      if (rowChk) {
        const sid = rowChk.dataset.staffCheck;
        if (sid) {
          staffEnabledMap[sid] = Boolean(rowChk.checked);
          renderPreviewUI();
        }
        return;
      }
      const dayOnlyChk = e.target.closest('.deficit-dayonly-check');
      if (dayOnlyChk) {
        const sid = dayOnlyChk.dataset.dayonlyStaff;
        if (sid) {
          if (dayOnlyChk.checked) dayOnlySet.add(sid);
          else dayOnlySet.delete(sid);
          fetchPreview({ persistDayOnly: true });
        }
      }
    });

    tbody?.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('[data-chip-toggle]');
      if (toggleBtn) {
        const key = toggleBtn.dataset.chipToggle;
        if (key && chipStateMap[key]) {
          chipStateMap[key].enabled = !chipStateMap[key].enabled;
          renderPreviewUI();
        }
        return;
      }
      const flipBtn = e.target.closest('[data-chip-flip]');
      if (flipBtn) {
        const key = flipBtn.dataset.chipFlip;
        if (key && chipStateMap[key]) {
          chipStateMap[key].shift_code = chipStateMap[key].shift_code === 'D' ? 'N' : 'D';
          chipStateMap[key].enabled = true;
          renderPreviewUI();
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal && modal.style.display !== 'none') {
        closeModal();
      }
    });
  }

  window.DeficitAutoFillModule = {
    init(moduleDeps) {
      deps = moduleDeps;
      if (!initialized) {
        bindEvents();
        initialized = true;
      }
    },
    openModal,
    closeModal,
    updateToolbarBadge
  };
})();
