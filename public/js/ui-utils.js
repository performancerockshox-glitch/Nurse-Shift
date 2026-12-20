/**
 * Shared UI Utility Helpers (SSOT) — Smart Nurse Roster Frontend
 * ใช้ร่วมกันระหว่าง app.js (Desktop), nurse-portal.js (/nurse), และ admin-portal.js (/admin)
 */
(function initSmartNurseUI() {
  const THAI_MONTHS_FULL = [
    'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
    'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
  ];
  const THAI_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const THAI_DOW_SHORT = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
  const DUTY_ROLE_LABELS = Object.freeze({
    IN_CHARGE: 'หัวหน้าเวร',
    IN_CHARGE_ZONE: 'หัวหน้าเวรรวม'
  });

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDMY(iso) {
    if (!iso || typeof iso !== 'string') return iso ? String(iso) : '-';
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return iso;
    return `${m[3]}/${m[2]}/${Number(m[1]) + 543}`;
  }

  function formatMonthMMYYYY(ym) {
    if (!ym) return '-';
    const m = String(ym).match(/^(\d{4})-(\d{2})$/);
    if (!m) return String(ym);
    return `${m[2]}/${Number(m[1]) + 543}`;
  }

  function formatThaiMonthLabel(ym) {
    if (!ym || !String(ym).includes('-')) return ym || '-';
    const [y, m] = String(ym).split('-').map(Number);
    if (!y || !m) return String(ym);
    return `${THAI_MONTHS_FULL[m - 1] || m} ${y + 543}`;
  }

  function syncSelectPinHint({
    selectId,
    hintId,
    attrName = 'data-pin',
    formatMessage = pin => `PIN สำหรับทดสอบ: ${pin}`,
    hideWhenEmpty = false
  } = {}) {
    const staffSel = document.getElementById(selectId);
    const hintEl = document.getElementById(hintId);
    if (!staffSel || !hintEl) return;
    const opt = staffSel.options[staffSel.selectedIndex];
    const hintPin = opt?.getAttribute(attrName) || '';
    hintEl.textContent = hintPin ? formatMessage(hintPin) : '';
    if (hideWhenEmpty) {
      hintEl.style.display = hintPin ? '' : 'none';
    }
  }

  function formatDisplayTextDates(text) {
    if (text === null || text === undefined) return '';
    return String(text)
      .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, y, mo, d) => `${d}/${mo}/${Number(y) + 543}`)
      .replace(/\b(20\d{2})-(\d{2})\b/g, (_, y, mo) => `${mo}/${Number(y) + 543}`);
  }

  function getLastDayOfMonthIso(ym) {
    const [y, m] = String(ym || '').split('-').map(Number);
    if (!y || !m) return '';
    const last = new Date(y, m, 0).getDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  }

  function createToast({
    containerId = 'toast-container',
    toastClass = 'toast',
    durationMs = 4500,
    fadeOutMs = 0,
    formatDates = true
  } = {}) {
    return function showToast(msg, type = 'info', opts = null) {
      const wrap = document.getElementById(containerId);
      if (!wrap) return;
      const el = document.createElement('div');
      el.className = `${toastClass} ${type}`;
      const text = formatDates ? formatDisplayTextDates(msg) : String(msg ?? '');
      if (opts && opts.iconHtml) {
        el.style.display = 'inline-flex';
        el.style.alignItems = 'center';
        el.style.gap = '6px';
        const iconSpan = document.createElement('span');
        iconSpan.style.display = 'inline-flex';
        iconSpan.style.flexShrink = '0';
        iconSpan.innerHTML = opts.iconHtml;
        el.appendChild(iconSpan);
        el.appendChild(document.createTextNode(text));
      } else {
        el.textContent = text;
      }
      wrap.appendChild(el);
      if (fadeOutMs > 0) {
        setTimeout(() => {
          el.style.opacity = '0';
          el.style.transition = `opacity ${fadeOutMs}ms ease`;
          setTimeout(() => el.remove(), fadeOutMs);
        }, durationMs);
      } else {
        setTimeout(() => el.remove(), durationMs);
      }
    };
  }

  window.SmartNurseUI = {
    THAI_MONTHS_FULL,
    THAI_MONTHS_SHORT,
    THAI_DOW_SHORT,
    DUTY_ROLE_LABELS,
    esc,
    formatDMY,
    formatMonthMMYYYY,
    formatThaiMonthLabel,
    formatDisplayTextDates,
    getLastDayOfMonthIso,
    syncSelectPinHint,
    createToast
  };
})();
