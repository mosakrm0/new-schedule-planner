import { formatMinutes12 } from './utils.js';

const {
    DAY_FULL,
    CALENDAR_DAY_ORDER,
    getCourseName,
    getSectionMode,
    mergeDayIntervals
} = window.ScheduleCore;

const SLOT_START = 8 * 60;
const SLOT_END = 20 * 60;
const SLOT_SIZE = 30;
const COLORS = ['#0b7a41', '#1d4ed8', '#7e22ce', '#c2410c', '#0e7490', '#4d7c0f', '#be185d', '#854d0e'];

export function toggleCalendar(btn, schedule, rank) {
    const panel = document.getElementById(`calendar-${rank}`);
    const card = btn.closest('.schedule-card');
    const cardToggle = card.querySelector('.card-header-toggle');
    if (!card.classList.contains('open')) {
        card.classList.add('open');
        if (cardToggle) cardToggle.setAttribute('aria-expanded', 'true');
    }
    if (panel.style.display !== 'none') {
        panel.style.display = 'none';
        btn.textContent = 'تقويم';
        btn.setAttribute('aria-expanded', 'false');
        return;
    }
    panel.style.display = 'block';
    renderCalendar(panel, schedule);
    btn.textContent = 'إخفاء التقويم';
    btn.setAttribute('aria-expanded', 'true');
}

export function renderCalendar(panel, schedule) {
    let minStart = SLOT_START;
    let maxEnd = SLOT_END;
    let hasFriday = false;

    schedule.forEach(section => {
        (section._parsedSlots || []).forEach(slot => {
            if (slot.start >= 0 && slot.start < minStart) minStart = slot.start;
            if (slot.end > maxEnd) maxEnd = slot.end;
            if ((slot.days || []).includes('ج')) hasFriday = true;
        });
    });

    const calStart = Math.floor(minStart / SLOT_SIZE) * SLOT_SIZE;
    const calEnd = Math.ceil(maxEnd / SLOT_SIZE) * SLOT_SIZE;
    const slots = Math.ceil((calEnd - calStart) / SLOT_SIZE);
    const calDays = hasFriday ? [...CALENDAR_DAY_ORDER, 'ج'] : CALENDAR_DAY_ORDER;

    const grid = document.createElement('div');
    grid.className = 'calendar-grid';
    grid.style.setProperty('--cal-days', String(calDays.length));
    grid.style.gridTemplateRows = `30px repeat(${slots}, 30px)`;

    const emptyHeader = document.createElement('div');
    emptyHeader.className = 'cal-header';
    emptyHeader.style.gridRow = '1';
    emptyHeader.style.gridColumn = '1';
    grid.appendChild(emptyHeader);
    calDays.forEach((d, dIdx) => {
        const h = document.createElement('div');
        h.className = 'cal-header';
        h.textContent = DAY_FULL[d] || d;
        h.style.gridRow = '1';
        h.style.gridColumn = String(dIdx + 2);
        grid.appendChild(h);
    });

    for (let i = 0; i < slots; i++) {
        const rowNum = String(i + 2);
        const mins = calStart + i * SLOT_SIZE;
        const timeCell = document.createElement('div');
        timeCell.className = 'cal-time';
        timeCell.textContent = formatMinutes12(mins);
        timeCell.style.gridRow = rowNum;
        timeCell.style.gridColumn = '1';
        grid.appendChild(timeCell);
        calDays.forEach((_, dIdx) => {
            const cell = document.createElement('div');
            cell.className = 'cal-cell';
            cell.style.gridRow = rowNum;
            cell.style.gridColumn = String(dIdx + 2);
            grid.appendChild(cell);
        });
    }

    schedule.forEach((section, sIdx) => {
        const parsedSlots = section._parsedSlots;
        if (!parsedSlots || parsedSlots.length === 0) return;
        const color = COLORS[sIdx % COLORS.length];
        const courseName = getCourseName(section) || String(section['اسم المادة'] || '').trim();
        const sectionMode = getSectionMode(section);

        const byDay = {};
        parsedSlots.forEach(t => {
            const slotIsOnline = typeof t.isOnline === 'boolean' ? t.isOnline : sectionMode === 'online';
            (t.days || []).forEach(day => {
                if (!byDay[day]) byDay[day] = [];
                byDay[day].push({ start: t.start, end: t.end, isOnline: slotIsOnline });
            });
        });

        Object.entries(byDay).forEach(([day, intervals]) => {
            const dayIdx = calDays.indexOf(day);
            if (dayIdx === -1) return;

            const modeBuckets = [
                { isOnline: false, list: intervals.filter(iv => !iv.isOnline) },
                { isOnline: true, list: intervals.filter(iv => iv.isOnline) }
            ];

            modeBuckets.forEach(({ isOnline: slotIsOnline, list }) => {
                if (list.length === 0) return;
                mergeDayIntervals(list).forEach(interval => {
                    const exactStart = Math.max(0, (interval.start - calStart) / SLOT_SIZE);
                    const exactEnd = Math.min(slots, (interval.end - calStart) / SLOT_SIZE);
                    if (exactStart >= slots || exactEnd <= 0 || exactEnd <= exactStart) return;

                    const firstSlot = Math.floor(exactStart);
                    const lastSlotExcl = Math.max(firstSlot + 1, Math.ceil(exactEnd));
                    const startRow = firstSlot + 2;
                    const endRow = lastSlotExcl + 2;
                    const topFrac = exactStart - firstSlot;
                    const bottomFrac = lastSlotExcl - exactEnd;
                    const durationMins = interval.end - interval.start;

                    const event = document.createElement('div');
                    event.className = 'cal-event'
                        + (durationMins <= 35 ? ' cal-event-compact' : '')
                        + (slotIsOnline ? ' cal-event-online' : '');
                    const timeRangeText = `${formatMinutes12(interval.start)} – ${formatMinutes12(interval.end)}`;
                    event.title = `${courseName} (${timeRangeText})${slotIsOnline ? ' — أونلاين' : ''}`;

                    const titleEl = document.createElement('span');
                    titleEl.className = 'cal-event-title';
                    titleEl.textContent = courseName;

                    const timeEl = document.createElement('span');
                    timeEl.className = 'cal-event-time';
                    timeEl.textContent = timeRangeText;

                    event.appendChild(titleEl);
                    event.appendChild(timeEl);
                    if (slotIsOnline && durationMins > 35) {
                        const modeEl = document.createElement('span');
                        modeEl.className = 'cal-event-mode';
                        modeEl.textContent = 'أونلاين';
                        event.appendChild(modeEl);
                    }
                    const spannedPx = (lastSlotExcl - firstSlot) * 30;
                    let mTop = Math.round(topFrac * 30) + 2;
                    let mBottom = Math.round(bottomFrac * 30) + 2;
                    if (spannedPx - mTop - mBottom < 18) {
                        mTop = Math.max(1, Math.min(mTop, Math.floor((spannedPx - 18) / 2)));
                        mBottom = Math.max(1, Math.min(mBottom, spannedPx - 18 - mTop));
                    }
                    event.style.background = color;
                    event.style.gridColumn = String(dayIdx + 2);
                    event.style.gridRow = `${startRow} / ${endRow}`;
                    event.style.marginTop = `${mTop}px`;
                    event.style.marginBottom = `${mBottom}px`;
                    grid.appendChild(event);
                });
            });
        });
    });

    const scrollWrap = document.createElement('div');
    scrollWrap.className = 'calendar-scroll-wrap';
    scrollWrap.appendChild(grid);

    panel.innerHTML = '';
    panel.appendChild(scrollWrap);
}
