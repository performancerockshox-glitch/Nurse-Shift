/**
 * Thai Public Holidays & Audit Trail UI Module
 * แยกออกมาจาก app.js ตามรูปแบบ Modular Strangler Refactor (Zero Regression)
 */
(function () {
  let deps = null;
  let bound = false;

  function init(injectedDeps) {
    deps = injectedDeps;
    if (bound) return;
    bound = true;
    bindEvents();
  }

  async function loadAuditLogs() {
    if (!deps) return;
    const state = deps.getState();
    const el = document.getElementById('audit-log-list');
    if (!window.SmartNurseUI?.isSuperAdminRole?.(state.currentUser)) {
      state.auditLogsList = [];
      if (el) {
        el.innerHTML = `<div class="u-color-hex-94a3b8-5dcd u-text-align-center-91a8 u-padding-24px-ddaf">ประวัติการจัดการ (Audit Trail) ดูได้เฉพาะบัญชี SUPER_ADMIN เท่านั้น</div>`;
      }
      return;
    }
    if (!el) return;
    const unitId = document.getElementById('audit-filter-unit')?.value || '';
    const limit = Number(document.getElementById('audit-limit-select')?.value || 50);
    const qs = new URLSearchParams({ limit: String(limit) });
    if (unitId) qs.set('unitId', unitId);
    const res = await deps.api(`/api/audits?${qs.toString()}`);
    state.auditLogsList = res.data || [];
    renderAuditLogsList();
  }

  function renderAuditLogsList() {
    if (!deps) return;
    const state = deps.getState();
    const el = document.getElementById('audit-log-list');
    if (!el) return;
    const searchQuery = String(document.getElementById('audit-search-input')?.value || '').trim().toLowerCase();
    const logs = (state.auditLogsList || []).filter(l => {
      if (!searchQuery) return true;
      const hay = `${l.action || ''} ${l.detail || ''} ${l.actor || ''} ${l.unit_id || ''}`.toLowerCase();
      return hay.includes(searchQuery);
    });
    if (logs.length === 0) {
      el.innerHTML = `<div class="u-color-hex-94a3b8-5dcd u-text-align-center-91a8 u-padding-24px-ddaf">${searchQuery ? 'ไม่พบประวัติการดำเนินการที่ตรงกับคำค้นหา' : 'ยังไม่มีประวัติการดำเนินการ'}</div>`;
      return;
    }
    el.innerHTML = logs.map(l => `
      <div class="u-padding-8px-2px-40e4 u-border-bottom-1px-solid-e2e8f0-4976 u-font-size-12-5px-6750 u-justify-content-space-between-a562 u-align-items-flex-start-0486 u-gap-12px-ed7b" style="display:flex;">
        <div><strong class="u-color-hex-1e293b-4979">[${deps.esc(l.action)}]</strong> ${deps.esc(deps.formatDisplayTextDates(l.detail))} <span class="u-color-hex-64748b-0640">— โดย ${deps.esc(l.actor)}</span></div>
        <div class="u-color-hex-64748b-0640 u-white-space-nowrap-86ab u-font-size-12px-6cb2">${deps.esc(deps.formatDateTimeDMY(l.created_at))}</div>
      </div>
    `).join('');
  }

  function renderHolidaysModalTable() {
    if (!deps) return;
    const state = deps.getState();
    const tbody = document.getElementById('holidays-modal-tbody');
    if (!tbody) return;
    const activeYear = (state.currentMonth || state.todayDate || '').slice(0, 4);
    const yearHolidays = (state.holidays || []).filter(h => !activeYear || String(h.holiday_date).startsWith(`${activeYear}-`));
    if (yearHolidays.length === 0) {
      const activeYearBe = activeYear ? Number(activeYear) + 543 : '';
      tbody.innerHTML = `<tr><td colspan="5" class="text-center u-color-hex-94a3b8-5dcd u-padding-18px-8e11">ไม่พบรายการวันหยุดในปี พ.ศ. ${deps.esc(activeYearBe)} — กดปุ่มซิงก์หรือเพิ่มวันหยุดด้านบน</td></tr>`;
      return;
    }
    const typeLabelMap = {
      PUBLIC: 'วันหยุดราชการ',
      SUBSTITUTE: 'วันหยุดชดเชย',
      SPECIAL: 'วันหยุดพิเศษ'
    };
    const srcLabelMap = {
      SEED: 'ฐานข้อมูลไทยในตัว',
      ONLINE_SYNC: 'ซิงก์ออนไลน์',
      CUSTOM: 'กำหนดเอง'
    };
    tbody.innerHTML = yearHolidays.map(h => {
      const inCurMonth = state.currentMonth && String(h.holiday_date).startsWith(`${state.currentMonth}-`);
      return `
        <tr style="${inCurMonth ? 'background:#fffbeb;' : ''}">
          <td><strong>${deps.esc(deps.formatDMY(h.holiday_date))}</strong>${inCurMonth ? '<br><small class="u-color-hex-d97706-488b u-font-weight-700-e3ec">(เดือนนี้)</small>' : ''}</td>
          <td>🇹🇭 <strong>${deps.esc(h.holiday_name_th)}</strong></td>
          <td>${deps.esc(typeLabelMap[h.holiday_type] || h.holiday_type)}</td>
          <td><small class="u-color-hex-64748b-0640">${deps.esc(srcLabelMap[h.source] || h.source)}</small></td>
          <td class="text-center">
            <button type="button" class="btn btn-xs q-step-minus" onclick="window.removeThaiHoliday('${deps.esc(h.holiday_date)}')">ลบ</button>
          </td>
        </tr>
      `;
    }).join('');
  }

  function bindEvents() {
    window.removeThaiHoliday = function (holidayDate) {
      const state = deps.getState();
      const hol = (state.holidays || []).find(h => h.holiday_date === holidayDate);
      deps.openConfirmPasswordModal({
        title: '⚠️ ยืนยันการลบวันหยุดออกจากปฏิทิน',
        warnText: 'ระบบจะลบวันหยุดนี้ออกจากปฏิทิน และปรับการคำนวณค่าเวรวันหยุดของ',
        targetInfo: `${deps.formatDMY(holidayDate)}${hol ? ` — ${hol.holiday_name_th}` : ''}`,
        submitLabel: 'ตกลง ลบวันหยุด',
        onConfirm: async (confirmPassword) => {
          const res = await deps.api(`/api/holidays/${encodeURIComponent(holidayDate)}?unitId=${encodeURIComponent(state.currentUnitId)}`, {
            method: 'DELETE',
            body: JSON.stringify({ confirm_password: confirmPassword })
          });
          document.getElementById('modal-clear-roster').style.display = 'none';
          deps.syncAllHolidaysState(res.allHolidays || []);
          renderHolidaysModalTable();
          await deps.refreshAllCurrentUnitViews();
          deps.showToast(`ลบวันหยุดวันที่ ${deps.formatDMY(holidayDate)} เรียบร้อยแล้ว`, 'warning');
        }
      });
    };

    document.getElementById('audit-search-input')?.addEventListener('input', renderAuditLogsList);
    document.getElementById('audit-filter-unit')?.addEventListener('change', () => loadAuditLogs().catch(() => { }));
    document.getElementById('audit-limit-select')?.addEventListener('change', () => loadAuditLogs().catch(() => { }));

    const syncHolidaysBtn = document.getElementById('btn-sync-thai-holidays');
    if (syncHolidaysBtn) {
      syncHolidaysBtn.addEventListener('click', async () => {
        const state = deps.getState();
        syncHolidaysBtn.disabled = true;
        const origTxt = syncHolidaysBtn.textContent;
        syncHolidaysBtn.textContent = '⏳ กำลังซิงก์...';
        try {
          const res = await deps.api('/api/holidays/sync', {
            method: 'POST',
            body: JSON.stringify({ unit_id: state.currentUnitId })
          });
          deps.syncAllHolidaysState(res.allHolidays || []);
          renderHolidaysModalTable();
          await deps.refreshAllCurrentUnitViews();
          const modeLabel = res.syncMode === 'online_google_ics'
            ? 'ซิงก์ปฏิทินวันหยุดประเทศไทยออนไลน์สำเร็จ'
            : 'ซิงก์ฐานข้อมูลวันหยุดราชการไทยมาตรฐานในเครื่องสำเร็จ';
          deps.showToast(`🇹🇭 ${modeLabel} (อัปเดต ${res.upsertedCount} วัน)`, 'success');
        } catch (err) {
          deps.showToast(`⛔ ${err.message}`, 'error');
        } finally {
          syncHolidaysBtn.disabled = false;
          syncHolidaysBtn.textContent = origTxt;
        }
      });
    }

    const addHolidayForm = document.getElementById('form-add-holiday');
    if (addHolidayForm) {
      addHolidayForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const state = deps.getState();
        const holiday_date = document.getElementById('hol-input-date').value;
        const holiday_type = document.getElementById('hol-input-type').value;
        const holiday_name_th = document.getElementById('hol-input-name').value.trim();
        if (!holiday_date || !holiday_name_th) return;
        try {
          const res = await deps.api('/api/holidays', {
            method: 'POST',
            body: JSON.stringify({
              unit_id: state.currentUnitId,
              holiday_date,
              holiday_type,
              holiday_name_th
            })
          });
          document.getElementById('hol-input-name').value = '';
          deps.syncAllHolidaysState(res.allHolidays || []);
          renderHolidaysModalTable();
          await deps.refreshAllCurrentUnitViews();
          deps.showToast(`🇹🇭 บันทึกวันหยุด "${holiday_name_th}" (${holiday_date}) เรียบร้อยแล้ว`, 'success');
        } catch (err) {
          deps.showToast(`⛔ ${err.message}`, 'error');
        }
      });
    }
  }

  window.HolidaysAuditsModule = {
    init,
    loadAuditLogs,
    renderAuditLogsList,
    renderHolidaysModalTable
  };
})();
