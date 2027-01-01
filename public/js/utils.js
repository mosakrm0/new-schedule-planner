const {
    DAY_FULL,
    DAY_ORDER,
    getCourseCode,
    getSectionId,
    parseMultiSlots
} = window.ScheduleCore;

export function esc(str) {
    if (str == null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getToastContainer() {
    let container = document.querySelector('.toast-container');
    if (!container) {
        container = document.createElement('div');
        container.className = 'toast-container';
        document.body.appendChild(container);
    }
    return container;
}

export function showToast(msg, duration = 3000) {
    const container = getToastContainer();
    const t = document.createElement('div');
    t.className = 'toast';
    t.setAttribute('role', 'status');
    t.setAttribute('aria-live', 'polite');
    t.textContent = msg;
    container.appendChild(t);
    void t.offsetWidth;
    t.classList.add('show');
    setTimeout(() => {
        t.classList.remove('show');
        setTimeout(() => t.remove(), 300);
    }, duration);
}

export function normalizeCSVRow(row) {
    if (!row || typeof row !== 'object') return row;
    const out = {};
    for (const key of Object.keys(row)) {
        const k = (typeof key === 'string' && key.charCodeAt(0) === 0xFEFF) ? key.slice(1) : key;
        out[k] = row[key];
    }
    return out;
}

export function announceStatus(msg) {
    const el = document.getElementById('srStatus');
    if (!el) return;
    el.textContent = '';
    el.textContent = msg || '';
}

export function formatMinutes12(mins) {
    const h24 = Math.floor(mins / 60) % 24;
    const mm = String(mins % 60).padStart(2, '0');
    const period = h24 >= 12 ? 'م' : 'ص';
    const h12 = h24 > 12 ? h24 - 12 : (h24 === 0 ? 12 : h24);
    return `${h12}:${mm} ${period}`;
}

export function formatBreakMinutes(breaks) {
    const total = Number(breaks) || 0;
    if (total <= 0) return 'بدون بريكات';
    const breakHours = Math.floor(total / 60);
    const breakMins = total % 60;
    return breakHours > 0 ? `${breakHours}س ${breakMins}د` : `${breakMins}د`;
}

export function formatTimeSlotsHTML(section) {
    const parsed = section._parsedSlots;
    const rawSlots = section._rawSlots || parseMultiSlots(typeof section === 'string' ? section : section['الاوقات']);
    if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(slot => {
            const sortedDays = [...slot.days].sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b));
            const dayLabels = sortedDays.map(d => `<span class="time-day">${esc(DAY_FULL[d] || d)}</span>`).join('');
            return `<span class="time-slot">${dayLabels}<span class="time-range">${esc(formatMinutes12(slot.start))}–${esc(formatMinutes12(slot.end))}</span></span>`;
        }).join('');
    }
    if (!rawSlots || rawSlots.length === 0) {
        const code = typeof section === 'object' ? getCourseCode(section) : '';
        if (code && !code.startsWith('GP')) {
            return '<span class="time-empty time-unscheduled">وقت غير محدد</span>';
        }
        return '<span class="time-empty">—</span>';
    }
    return rawSlots.map(slot => {
        if (slot.raw) {
            return `<span class="time-slot time-unparsed" title="صيغة وقت غير قابلة للتحليل — لا يُحتسب في فحص التعارضات"><span class="time-range">${esc(slot.raw)}</span><span class="time-unparsed-badge">غير محلل</span></span>`;
        }
        const sortedDays = [...slot.days].sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b));
        const dayLabels = sortedDays.map(d => `<span class="time-day">${esc(DAY_FULL[d] || d)}</span>`).join('');
        return `<span class="time-slot">${dayLabels}<span class="time-range">${esc(slot.start)}–${esc(slot.end)}</span></span>`;
    }).join('');
}

export function formatLecturers(raw) {
    if (!raw) return '—';
    const s = String(raw)
        .replace(/<br\s*\/?>/gi, ' || ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!s) return '—';

    if (s.includes('||')) {
        return s.split('||').map(n => n.trim()).filter(Boolean).join(' || ') || '—';
    }

    const parts = s.split(/\s+(?=(?:أ\.د\.|د\.|أ\.|م\.)\s)/u).map(p => p.trim()).filter(Boolean);
    if (parts.length > 1) return parts.join(' || ');
    return s;
}

export function formatRooms(raw) {
    if (!raw) return '—';
    const tokens = String(raw)
        .replace(/<br\s*\/?>/gi, ' || ')
        .replace(/<[^>]*>/g, ' ')
        .split(/\s*(?:\|\||\/)\s*/)
        .map(t => t.replace(/\s+/g, ' ').trim())
        .filter(t => t !== '' && !/^null$/i.test(t));
    if (tokens.length === 0) return '—';
    return [...new Set(tokens)].join(' / ');
}

export function getScheduleCredits(schedule) {
    return schedule.reduce((sum, s) => {
        const hrs = parseFloat(String(s['س.'] || '').trim());
        return sum + (Number.isFinite(hrs) ? hrs : 0);
    }, 0);
}

export function getScheduleFingerprint(schedule) {
    if (!Array.isArray(schedule)) return '';
    return schedule.map(sec => getSectionId(sec)).sort().join(';;');
}
