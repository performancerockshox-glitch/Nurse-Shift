/**
 * ============================================================================
 * 🏥 Shadcn UI DateTime Picker Suite (Cloned Standalone from SmartHIS)
 * Standard: JCI 8th / ISO 25010 Usability & Low-Cognitive Load UX
 * Standalone Copy — Zero External Dependencies
 * ============================================================================
 */

(function (global) {
  'use strict';

  const MONTHS_TH = global.SmartNurseUI?.THAI_MONTHS_FULL || [
    'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
    'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
  ];

  const MONTHS_SHORT_TH = global.SmartNurseUI?.THAI_MONTHS_SHORT || [
    'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
    'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
  ];

  const WEEKDAYS_TH = global.SmartNurseUI?.THAI_DOW_SHORT || ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];

  const SVG_ICONS = {
    calendar: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`,
    clock: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`,
    chevronDown: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>`,
    chevronUpDown: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 15 12 20 17 15"></polyline><polyline points="7 9 12 4 17 9"></polyline></svg>`,
    clear: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`
  };

  class ShadcnDatePicker {
    constructor(inputElement, options = {}) {
      if (!inputElement || !inputElement.parentNode || inputElement._shadcnDatePicker || inputElement.getAttribute('data-shadcn-enhanced') === 'true') {
        return inputElement ? inputElement._shadcnDatePicker : null;
      }

      inputElement.setAttribute('data-shadcn-enhanced', 'true');
      this.input = inputElement;
      this.input._shadcnDatePicker = this;

      const isMonth = inputElement.type === 'month' || options.mode === 'month' || inputElement.getAttribute('data-mode') === 'month';
      const isDateTime = !isMonth && (inputElement.type === 'datetime-local' || options.mode === 'datetime' || inputElement.getAttribute('data-mode') === 'datetime');
      this.mode = isMonth ? 'month' : (isDateTime ? 'datetime' : 'date');
      const attrClearable = inputElement.getAttribute('data-clearable');
      const defaultClearable = this.mode === 'month' ? false : (options.clearable !== false);

      this.options = {
        timezone: options.timezone || 'Asia/Bangkok (GMT+7)',
        minYear: options.minYear || 1920,
        maxYear: options.maxYear || (new Date().getFullYear() + 15),
        placeholder: inputElement.placeholder || (this.mode === 'month' ? 'เลือกเดือน' : (this.mode === 'datetime' ? 'เลือกวันและเวลา' : 'เลือกวันที่')),
        clearable: attrClearable === 'true' ? true : (attrClearable === 'false' ? false : defaultClearable),
        showThaiYear: options.showThaiYear !== false,
        ...options
      };

      this.isOpen = false;
      this.isTimeDrawerOpen = false;

      const initialDate = this.parseDate(this.input.value);
      this.selectedDate = initialDate ? new Date(initialDate.getTime()) : null;

      const baseDate = this.selectedDate || new Date();
      this.viewYear = baseDate.getFullYear();
      this.viewMonth = baseDate.getMonth();

      this.selectedHours = this.selectedDate ? this.selectedDate.getHours() : new Date().getHours();
      this.selectedMinutes = this.selectedDate ? this.selectedDate.getMinutes() : new Date().getMinutes();
      this.selectedSeconds = this.selectedDate ? this.selectedDate.getSeconds() : new Date().getSeconds();

      this.buildUI();
      this.bindEvents();
      this.interceptNativeValue();
      this.updateDisplay();
    }

    parseDate(valStr) {
      if (!valStr || typeof valStr !== 'string') return null;
      try {
        const clean = valStr.trim();
        if (!clean) return null;
        if (clean.includes('T')) {
          const dateObj = new Date(clean);
          return isNaN(dateObj.getTime()) ? null : dateObj;
        } else if (/^\d{4}-\d{2}$/.test(clean)) {
          const parts = clean.split('-').map(Number);
          return new Date(parts[0], parts[1] - 1, 1, 0, 0, 0);
        } else if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
          const parts = clean.split('-').map(Number);
          return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0);
        } else {
          const dateObj = new Date(clean);
          return isNaN(dateObj.getTime()) ? null : dateObj;
        }
      } catch (e) {
        return null;
      }
    }

    formatDate(date, mode) {
      if (!date || isNaN(date.getTime())) return '';
      const yearNum = date.getFullYear();
      const monthVal = String(date.getMonth() + 1).padStart(2, '0');
      const dayItem = String(date.getDate()).padStart(2, '0');
      if (mode === 'month') {
        return `${yearNum}-${monthVal}`;
      }
      if (mode === 'date') {
        return `${yearNum}-${monthVal}-${dayItem}`;
      }
      const hoursPad = String(date.getHours()).padStart(2, '0');
      const minutesPad = String(date.getMinutes()).padStart(2, '0');
      const secondsPad = String(date.getSeconds()).padStart(2, '0');
      return `${yearNum}-${monthVal}-${dayItem}T${hoursPad}:${minutesPad}:${secondsPad}`;
    }

    formatDisplayDate(date) {
      if (!date || isNaN(date.getTime())) return '';
      const yBe = date.getFullYear() + 543;
      if (this.mode === 'month') {
        return `${MONTHS_TH[date.getMonth()]} ${yBe}`;
      }
      const monthVal = String(date.getMonth() + 1).padStart(2, '0');
      const dayItem = String(date.getDate()).padStart(2, '0');
      if (this.mode === 'date') {
        return `${dayItem}/${monthVal}/${yBe}`;
      }
      const hoursPad = String(this.selectedHours).padStart(2, '0');
      const minutesPad = String(this.selectedMinutes).padStart(2, '0');
      const secondsPad = String(this.selectedSeconds).padStart(2, '0');
      return `${dayItem}/${monthVal}/${yBe} ${hoursPad}:${minutesPad}:${secondsPad}`;
    }

    isMonthOutOfBounds(year, monthIdx) {
      const yearMonthStr = `${year}-${String(monthIdx + 1).padStart(2, '0')}`;
      const minYm = this.input.min ? String(this.input.min).slice(0, 7) : '';
      const maxYm = this.input.max ? String(this.input.max).slice(0, 7) : '';
      if (minYm && yearMonthStr < minYm) return true;
      if (maxYm && yearMonthStr > maxYm) return true;
      return false;
    }

    isIsoOutOfBounds(isoDateStr) {
      if (!isoDateStr) return false;
      const minIso = this.input.min ? String(this.input.min).slice(0, 10) : '';
      const maxIso = this.input.max ? String(this.input.max).slice(0, 10) : '';
      if (minIso && isoDateStr < minIso) return true;
      if (maxIso && isoDateStr > maxIso) return true;
      return false;
    }

    buildUI() {
      this.wrapper = document.createElement('div');
      this.wrapper.className = 'shadcn-dt-wrapper';

      if (this.input.style.width) {
        this.wrapper.style.width = this.input.style.width;
      }
      if (this.input.style.maxWidth) {
        this.wrapper.style.maxWidth = this.input.style.maxWidth;
      }

      this.input.classList.add('shadcn-dt-native-hidden');
      this.input.parentNode.insertBefore(this.wrapper, this.input);
      this.wrapper.appendChild(this.input);

      this.trigger = document.createElement('button');
      this.trigger.type = 'button';
      this.trigger.className = 'shadcn-dt-trigger';
      if (this.input.disabled) this.trigger.classList.add('is-disabled');

      this.trigger.innerHTML = `
        <span class="dt-icon">${SVG_ICONS.calendar}</span>
        <span class="dt-label dt-placeholder">${this.options.placeholder}</span>
        ${this.options.clearable ? `<span class="dt-clear-btn" title="ล้างวันที่">${SVG_ICONS.clear}</span>` : ''}
      `;
      this.wrapper.appendChild(this.trigger);

      this.labelEl = this.trigger.querySelector('.dt-label');
      this.clearBtn = this.trigger.querySelector('.dt-clear-btn');

      this.popover = document.createElement('div');
      this.popover.className = 'shadcn-dt-popover';
      this.wrapper.appendChild(this.popover);

      this.renderPopover();
    }

    renderPopover() {
      if (this.mode === 'month') {
        this.popover.innerHTML = `
          <div class="shadcn-dt-header shadcn-dt-month-header">
            <button type="button" class="shadcn-dt-year-nav dt-prev-year" title="ปีก่อนหน้า" aria-label="ปีก่อนหน้า">‹</button>
            <div class="shadcn-dt-select-wrapper shadcn-dt-year-select u-flex-1-9744">
              <select class="shadcn-dt-select dt-select-year">
                ${this.buildYearOptions()}
              </select>
              <span class="shadcn-dt-select-icon">${SVG_ICONS.chevronDown}</span>
            </div>
            <button type="button" class="shadcn-dt-year-nav dt-next-year" title="ปีถัดไป" aria-label="ปีถัดไป">›</button>
          </div>

          <div class="shadcn-dt-month-grid"></div>

          <div class="shadcn-dt-footer">
            <div class="shadcn-dt-timezone">
              Timezone: <span class="shadcn-dt-timezone-badge">${this.options.timezone}</span>
            </div>
            <button type="button" class="shadcn-dt-btn-done">ตกลง</button>
          </div>
        `;
        this.renderMonthGrid();
        this.attachPopoverEvents();
        return;
      }

      this.popover.innerHTML = `
        <div class="shadcn-dt-header">
          <div class="shadcn-dt-select-wrapper shadcn-dt-month-select">
            <select class="shadcn-dt-select dt-select-month">
              ${MONTHS_TH.map((m, idx) => `<option value="${idx}" ${idx === this.viewMonth ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
            <span class="shadcn-dt-select-icon">${SVG_ICONS.chevronUpDown}</span>
          </div>
          <div class="shadcn-dt-select-wrapper shadcn-dt-year-select">
            <select class="shadcn-dt-select dt-select-year">
              ${this.buildYearOptions()}
            </select>
            <span class="shadcn-dt-select-icon">${SVG_ICONS.chevronDown}</span>
          </div>
        </div>

        <div class="shadcn-dt-weekdays">
          ${WEEKDAYS_TH.map(w => `<div class="shadcn-dt-weekday">${w}</div>`).join('')}
        </div>

        <div class="shadcn-dt-grid"></div>

        ${this.mode === 'datetime' ? `
          <div class="shadcn-dt-time-section">
            <button type="button" class="shadcn-dt-time-trigger">
              <span class="shadcn-dt-time-trigger-left">
                <span class="time-icon">${SVG_ICONS.clock}</span>
                <span class="shadcn-dt-time-trigger-value">${this.formatTimeString()}</span>
              </span>
              <span class="shadcn-dt-select-icon">${SVG_ICONS.chevronDown}</span>
            </button>
            <div class="shadcn-dt-time-drawer ${this.isTimeDrawerOpen ? 'is-open' : ''}">
              <div class="shadcn-dt-time-col">
                <span class="shadcn-dt-time-col-label">ชั่วโมง</span>
                <select class="shadcn-dt-time-select dt-time-hours">
                  ${Array.from({ length: 24 }, (_, i) => `<option value="${i}" ${i === this.selectedHours ? 'selected' : ''}>${String(i).padStart(2, '0')}</option>`).join('')}
                </select>
              </div>
              <div class="shadcn-dt-time-col">
                <span class="shadcn-dt-time-col-label">นาที</span>
                <select class="shadcn-dt-time-select dt-time-minutes">
                  ${Array.from({ length: 60 }, (_, i) => `<option value="${i}" ${i === this.selectedMinutes ? 'selected' : ''}>${String(i).padStart(2, '0')}</option>`).join('')}
                </select>
              </div>
              <div class="shadcn-dt-time-col">
                <span class="shadcn-dt-time-col-label">วินาที</span>
                <select class="shadcn-dt-time-select dt-time-seconds">
                  ${Array.from({ length: 60 }, (_, i) => `<option value="${i}" ${i === this.selectedSeconds ? 'selected' : ''}>${String(i).padStart(2, '0')}</option>`).join('')}
                </select>
              </div>
            </div>
          </div>
        ` : ''}

        <div class="shadcn-dt-footer">
          <div class="shadcn-dt-timezone">
            Timezone: <span class="shadcn-dt-timezone-badge">${this.options.timezone}</span>
          </div>
          <button type="button" class="shadcn-dt-btn-done">ตกลง</button>
        </div>
      `;

      this.renderDaysGrid();
      this.attachPopoverEvents();
    }

    buildYearOptions() {
      let html = '';
      for (let yearNum = this.options.maxYear; yearNum >= this.options.minYear; yearNum--) {
        const label = this.options.showThaiYear ? `${yearNum + 543} (${yearNum})` : `${yearNum}`;
        html += `<option value="${yearNum}" ${yearNum === this.viewYear ? 'selected' : ''}>${label}</option>`;
      }
      return html;
    }

    formatTimeString() {
      const hoursPad = String(this.selectedHours).padStart(2, '0');
      const minutesPad = String(this.selectedMinutes).padStart(2, '0');
      const secondsPad = String(this.selectedSeconds).padStart(2, '0');
      return `${hoursPad}:${minutesPad}:${secondsPad}`;
    }

    renderMonthGrid() {
      const grid = this.popover.querySelector('.shadcn-dt-month-grid');
      if (!grid) return;
      grid.innerHTML = '';
      const now = new Date();
      const nowY = now.getFullYear();
      const nowM = now.getMonth();

      for (let monthNum = 0; monthNum < 12; monthNum++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'shadcn-dt-month-btn';
        btn.dataset.month = String(monthNum);
        btn.textContent = MONTHS_SHORT_TH[monthNum];
        btn.title = `${MONTHS_TH[monthNum]} ${this.viewYear + 543}`;

        const disabled = this.isMonthOutOfBounds(this.viewYear, monthNum);
        if (disabled) {
          btn.classList.add('is-disabled');
          btn.disabled = true;
        }
        if (this.viewYear === nowY && monthNum === nowM) {
          btn.classList.add('is-today');
        }
        if (this.selectedDate && this.selectedDate.getFullYear() === this.viewYear && this.selectedDate.getMonth() === monthNum) {
          btn.classList.add('is-selected');
        }
        grid.appendChild(btn);
      }
    }

    renderDaysGrid() {
      const grid = this.popover.querySelector('.shadcn-dt-grid');
      if (!grid) return;
      grid.innerHTML = '';

      const firstDayOfMonth = new Date(this.viewYear, this.viewMonth, 1);
      const startDayOfWeek = firstDayOfMonth.getDay();
      const daysInMonth = new Date(this.viewYear, this.viewMonth + 1, 0).getDate();
      const daysInPrevMonth = new Date(this.viewYear, this.viewMonth, 0).getDate();

      const today = new Date();
      const isCurrentMonthToday = today.getFullYear() === this.viewYear && today.getMonth() === this.viewMonth;

      // 1. Previous month overflow days
      for (let i = startDayOfWeek - 1; i >= 0; i--) {
        const dayNum = daysInPrevMonth - i;
        const dtPrev = new Date(this.viewYear, this.viewMonth - 1, dayNum);
        const isoPrev = this.formatDate(dtPrev, 'date');
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'shadcn-dt-day is-outside';
        if (this.isIsoOutOfBounds(isoPrev)) {
          cell.classList.add('is-disabled');
          cell.disabled = true;
        }
        cell.textContent = dayNum;
        cell.dataset.action = 'prev-month-day';
        cell.dataset.day = dayNum;
        grid.appendChild(cell);
      }

      // 2. Current month days
      for (let dayItem = 1; dayItem <= daysInMonth; dayItem++) {
        const dtCur = new Date(this.viewYear, this.viewMonth, dayItem);
        const isoCur = this.formatDate(dtCur, 'date');
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'shadcn-dt-day';
        const hol = global.THAI_HOLIDAYS_MAP && global.THAI_HOLIDAYS_MAP[isoCur];
        if (hol) {
          cell.classList.add('is-holiday');
          cell.title = `🇹🇭 ${hol.holiday_name_th} (${isoCur})`;
        }
        if (this.isIsoOutOfBounds(isoCur)) {
          cell.classList.add('is-disabled');
          cell.disabled = true;
        }
        cell.textContent = dayItem;
        cell.dataset.day = dayItem;

        if (isCurrentMonthToday && today.getDate() === dayItem) {
          cell.classList.add('is-today');
        }

        if (this.selectedDate &&
            this.selectedDate.getFullYear() === this.viewYear &&
            this.selectedDate.getMonth() === this.viewMonth &&
            this.selectedDate.getDate() === dayItem) {
          cell.classList.add('is-selected');
        }

        grid.appendChild(cell);
      }

      // 3. Next month overflow days
      const totalCells = grid.children.length;
      const targetCells = totalCells > 35 ? 42 : 35;
      const remaining = targetCells - totalCells;

      for (let dayItem = 1; dayItem <= remaining; dayItem++) {
        const dtNext = new Date(this.viewYear, this.viewMonth + 1, dayItem);
        const isoNext = this.formatDate(dtNext, 'date');
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'shadcn-dt-day is-outside';
        if (this.isIsoOutOfBounds(isoNext)) {
          cell.classList.add('is-disabled');
          cell.disabled = true;
        }
        cell.textContent = dayItem;
        cell.dataset.action = 'next-month-day';
        cell.dataset.day = dayItem;
        grid.appendChild(cell);
      }
    }

    attachPopoverEvents() {
      const monthSel = this.popover.querySelector('.dt-select-month');
      if (monthSel) {
        monthSel.addEventListener('change', (e) => {
          this.viewMonth = parseInt(e.target.value, 10);
          this.renderDaysGrid();
        });
      }

      const yearSel = this.popover.querySelector('.dt-select-year');
      if (yearSel) {
        yearSel.addEventListener('change', (e) => {
          this.viewYear = parseInt(e.target.value, 10);
          if (this.mode === 'month') this.renderMonthGrid();
          else this.renderDaysGrid();
        });
      }

      const prevYearBtn = this.popover.querySelector('.dt-prev-year');
      if (prevYearBtn) {
        prevYearBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.viewYear > this.options.minYear) {
            this.viewYear--;
            if (yearSel) yearSel.value = String(this.viewYear);
            this.renderMonthGrid();
          }
        });
      }

      const nextYearBtn = this.popover.querySelector('.dt-next-year');
      if (nextYearBtn) {
        nextYearBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.viewYear < this.options.maxYear) {
            this.viewYear++;
            if (yearSel) yearSel.value = String(this.viewYear);
            this.renderMonthGrid();
          }
        });
      }

      const monthGrid = this.popover.querySelector('.shadcn-dt-month-grid');
      if (monthGrid) {
        monthGrid.addEventListener('click', (e) => {
          const btn = e.target.closest('.shadcn-dt-month-btn');
          if (!btn || btn.disabled || btn.classList.contains('is-disabled')) return;
          const mIdx = parseInt(btn.dataset.month, 10);
          this.selectDate(new Date(this.viewYear, mIdx, 1));
          this.renderMonthGrid();
        });
        monthGrid.addEventListener('dblclick', (e) => {
          const btn = e.target.closest('.shadcn-dt-month-btn');
          if (!btn || btn.disabled || btn.classList.contains('is-disabled')) return;
          if (this.selectedDate) {
            this.commitValue();
            this.close();
          }
        });
      }

      const grid = this.popover.querySelector('.shadcn-dt-grid');
      if (grid) {
        grid.addEventListener('click', (e) => {
          const btn = e.target.closest('.shadcn-dt-day');
          if (!btn || btn.disabled || btn.classList.contains('is-disabled')) return;
          const day = parseInt(btn.dataset.day, 10);

          if (btn.dataset.action === 'prev-month-day') {
            this.viewMonth--;
            if (this.viewMonth < 0) {
              this.viewMonth = 11;
              this.viewYear--;
            }
            this.selectDate(new Date(this.viewYear, this.viewMonth, day));
            this.renderPopover();
          } else if (btn.dataset.action === 'next-month-day') {
            this.viewMonth++;
            if (this.viewMonth > 11) {
              this.viewMonth = 0;
              this.viewYear++;
            }
            this.selectDate(new Date(this.viewYear, this.viewMonth, day));
            this.renderPopover();
          } else {
            this.selectDate(new Date(this.viewYear, this.viewMonth, day));
            this.renderDaysGrid();
          }
        });

        grid.addEventListener('dblclick', (e) => {
          const btn = e.target.closest('.shadcn-dt-day');
          if (!btn || btn.disabled || btn.classList.contains('is-disabled')) return;
          if (this.mode === 'date' && this.selectedDate) {
            this.commitValue();
            this.close();
          }
        });
      }

      const timeTrigger = this.popover.querySelector('.shadcn-dt-time-trigger');
      const timeDrawer = this.popover.querySelector('.shadcn-dt-time-drawer');
      if (timeTrigger && timeDrawer) {
        timeTrigger.addEventListener('click', (e) => {
          e.stopPropagation();
          this.isTimeDrawerOpen = !this.isTimeDrawerOpen;
          timeDrawer.classList.toggle('is-open', this.isTimeDrawerOpen);
          timeTrigger.classList.toggle('is-active', this.isTimeDrawerOpen);
        });
      }

      const hoursSel = this.popover.querySelector('.dt-time-hours');
      const minSel = this.popover.querySelector('.dt-time-minutes');
      const secSel = this.popover.querySelector('.dt-time-seconds');

      const onTimeChange = () => {
        if (hoursSel) this.selectedHours = parseInt(hoursSel.value, 10) || 0;
        if (minSel) this.selectedMinutes = parseInt(minSel.value, 10) || 0;
        if (secSel) this.selectedSeconds = parseInt(secSel.value, 10) || 0;

        const timeValEl = this.popover.querySelector('.shadcn-dt-time-trigger-value');
        if (timeValEl) timeValEl.textContent = this.formatTimeString();

        if (this.selectedDate) {
          this.selectedDate.setHours(this.selectedHours, this.selectedMinutes, this.selectedSeconds);
          this.commitValue();
        }
      };

      if (hoursSel) hoursSel.addEventListener('change', onTimeChange);
      if (minSel) minSel.addEventListener('change', onTimeChange);
      if (secSel) secSel.addEventListener('change', onTimeChange);

      const doneBtn = this.popover.querySelector('.shadcn-dt-btn-done');
      if (doneBtn) {
        doneBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!this.selectedDate) {
            this.selectDate(new Date());
          }
          this.commitValue();
          this.close();
        });
      }
    }

    selectDate(date) {
      if (!date || isNaN(date.getTime())) return;
      this.selectedDate = new Date(date.getFullYear(), date.getMonth(), date.getDate(), this.selectedHours, this.selectedMinutes, this.selectedSeconds);
      this.viewYear = this.selectedDate.getFullYear();
      this.viewMonth = this.selectedDate.getMonth();
    }

    commitValue() {
      if (!this.selectedDate) {
        this.input.value = '';
      } else {
        this.selectedDate.setHours(this.selectedHours, this.selectedMinutes, this.selectedSeconds);
        this.input.value = this.formatDate(this.selectedDate, this.mode);
      }

      this.updateDisplay();
      this.input.dispatchEvent(new Event('input', { bubbles: true }));
      this.input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    updateDisplay() {
      if (this.selectedDate) {
        this.labelEl.textContent = this.formatDisplayDate(this.selectedDate);
        this.labelEl.classList.remove('dt-placeholder');
        if (this.clearBtn) this.clearBtn.classList.add('has-value');
      } else {
        this.labelEl.textContent = this.options.placeholder;
        this.labelEl.classList.add('dt-placeholder');
        if (this.clearBtn) this.clearBtn.classList.remove('has-value');
      }
    }

    bindEvents() {
      this._onReposition = () => {
        if (this.isOpen) this.positionPopover();
      };

      this.popover.addEventListener('click', (e) => {
        e.stopPropagation();
      });

      this.trigger.addEventListener('click', (e) => {
        if (this.input.disabled) return;
        if (e.target.closest('.dt-clear-btn')) {
          e.stopPropagation();
          this.clear();
          return;
        }
        this.toggle();
      });

      document.addEventListener('click', (e) => {
        if (this.isOpen && !this.wrapper.contains(e.target) && !this.popover.contains(e.target)) {
          this.close();
        }
      });

      document.addEventListener('keydown', (e) => {
        if (this.isOpen && e.key === 'Escape') {
          this.close();
        }
      });

      if (this.input.form) {
        this.input.form.addEventListener('reset', () => {
          setTimeout(() => {
            const resetVal = this.parseDate(this.input.value);
            this.selectedDate = resetVal;
            this.updateDisplay();
          }, 0);
        });
      }
    }

    positionPopover() {
      if (!this.popover || !this.trigger) return;
      if (this.popover.parentNode !== document.body) {
        document.body.appendChild(this.popover);
      }
      this.popover.classList.add('is-portal');
      this.popover.classList.remove('align-right');

      const rect = this.trigger.getBoundingClientRect();
      const popW = this.popover.offsetWidth || 292;
      const popH = this.popover.offsetHeight || 300;
      const margin = 10;

      let left = rect.left;
      if (left + popW > window.innerWidth - margin) {
        left = rect.right - popW;
      }
      left = Math.max(margin, Math.min(left, window.innerWidth - popW - margin));

      let top = rect.bottom + 6;
      if (top + popH > window.innerHeight - margin && rect.top - 6 - popH >= margin) {
        top = rect.top - popH - 6;
      }
      top = Math.max(margin, Math.min(top, Math.max(margin, window.innerHeight - popH - margin)));

      this.popover.style.left = `${Math.round(left)}px`;
      this.popover.style.top = `${Math.round(top)}px`;
    }

    open() {
      document.querySelectorAll('.shadcn-dt-popover.is-open').forEach(p => {
        if (p !== this.popover) p.classList.remove('is-open');
      });
      document.querySelectorAll('.shadcn-dt-trigger.is-active').forEach(t => {
        if (t !== this.trigger) t.classList.remove('is-active');
      });

      const currentVal = this.parseDate(this.input.value);
      if (currentVal) {
        this.selectedDate = currentVal;
        this.viewYear = currentVal.getFullYear();
        this.viewMonth = currentVal.getMonth();
        this.selectedHours = currentVal.getHours();
        this.selectedMinutes = currentVal.getMinutes();
        this.selectedSeconds = currentVal.getSeconds();
      }

      this.renderPopover();
      if (this.popover.parentNode !== document.body) {
        document.body.appendChild(this.popover);
      }
      this.popover.classList.add('is-portal', 'is-open');
      this.trigger.classList.add('is-active');
      this.isOpen = true;
      this.positionPopover();

      window.addEventListener('resize', this._onReposition);
      window.addEventListener('scroll', this._onReposition, true);
    }

    close() {
      this.popover.classList.remove('is-open');
      this.trigger.classList.remove('is-active');
      this.isOpen = false;
      this.isTimeDrawerOpen = false;
      window.removeEventListener('resize', this._onReposition);
      window.removeEventListener('scroll', this._onReposition, true);
    }

    toggle() {
      if (this.isOpen) {
        this.close();
      } else {
        this.open();
      }
    }

    clear() {
      this.selectedDate = null;
      this.input.value = '';
      this.updateDisplay();
      this.renderDaysGrid();
      this.input.dispatchEvent(new Event('input', { bubbles: true }));
      this.input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    interceptNativeValue() {
      const self = this;
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

      Object.defineProperty(this.input, 'value', {
        get: function () {
          return descriptor.get.call(this);
        },
        set: function (newVal) {
          descriptor.set.call(this, newVal);
          const parsed = self.parseDate(newVal);
          self.selectedDate = parsed;
          if (parsed) {
            self.viewYear = parsed.getFullYear();
            self.viewMonth = parsed.getMonth();
            self.selectedHours = parsed.getHours();
            self.selectedMinutes = parsed.getMinutes();
            self.selectedSeconds = parsed.getSeconds();
          }
          self.updateDisplay();
          if (self.isOpen) {
            self.renderPopover();
          }
        }
      });
    }
  }

  ShadcnDatePicker.enhance = function (el, options) {
    if (!el || el.getAttribute('data-shadcn-enhanced') === 'true') return;
    return new ShadcnDatePicker(el, options);
  };

  ShadcnDatePicker.enhanceAll = function (container = document) {
    const inputs = container.querySelectorAll('input[type="date"], input[type="datetime-local"], input[type="month"], input.shadcn-date');
    inputs.forEach(input => {
      if (input.getAttribute('data-no-shadcn') === 'true') return;
      ShadcnDatePicker.enhance(input);
    });
  };

  ShadcnDatePicker.initGlobalObserver = function () {
    ShadcnDatePicker.enhanceAll(document);

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.matches && node.matches('input[type="date"], input[type="datetime-local"], input[type="month"], input.shadcn-date')) {
              ShadcnDatePicker.enhance(node);
            } else if (node.querySelectorAll) {
              ShadcnDatePicker.enhanceAll(node);
            }
          }
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  };

  ShadcnDatePicker.setHolidaysMap = function (map) {
    global.THAI_HOLIDAYS_MAP = map || {};
  };

  global.ShadcnDatePicker = ShadcnDatePicker;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      ShadcnDatePicker.initGlobalObserver();
    });
  } else {
    ShadcnDatePicker.initGlobalObserver();
  }
})(typeof window !== 'undefined' ? window : this);
