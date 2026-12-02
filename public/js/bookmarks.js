import { state, saveBookmarksForCurrentScope } from './state.js';
import { esc, showToast, formatMinutes12, getScheduleCredits, getScheduleFingerprint } from './utils.js';
import { closeWinModal, activateWinModal } from './sections-modal.js';

const { getCourseName, getCourseCode, scoreSchedule } = window.ScheduleCore;

export function isScheduleBookmarked(schedule) {
    const fp = getScheduleFingerprint(schedule);
    return state.savedSchedules.some(item => item.fingerprint === fp);
}

export function toggleBookmark(schedule, score) {
    const fp = getScheduleFingerprint(schedule);
    const idx = state.savedSchedules.findIndex(item => item.fingerprint === fp);
    if (idx !== -1) {
        state.savedSchedules.splice(idx, 1);
        const saved = saveBookmarksForCurrentScope();
        if (saved) showToast('تمت إزالة الجدول من المحفوظات');
        renderBookmarksBar();
        return false;
    }

    const computedScore = score || scoreSchedule(schedule, state.userPrefs.sortMode);
    const compact = schedule.map(sec => ({
        code: getCourseCode(sec),
        name: getCourseName(sec) || String(sec['اسم المادة'] || '').trim(),
        secNo: String(sec['ش.'] || '').trim(),
        hours: String(sec['س.'] || '').trim(),
        times: String(sec['الاوقات'] || '').trim(),
        lecturers: String(sec['المحاضرين'] || '').trim(),
        rooms: String(sec['القاعات'] || '').trim()
    }));

    state.savedSchedules.push({
        id: Date.now().toString(36),
        fingerprint: fp,
        savedAt: new Date().toISOString(),
        credits: getScheduleCredits(schedule),
        score: {
            days: computedScore.days,
            breaks: computedScore.breaks,
            earliest: computedScore.earliest,
            latest: computedScore.latest
        },
        sections: compact
    });
    const saved = saveBookmarksForCurrentScope();
    if (saved) showToast('تم حفظ الجدول للمقارنة');
    renderBookmarksBar();
    return true;
}

export function renderBookmarksBar() {
    const bar = document.getElementById('bookmarksBar');
    if (!bar) return;
    if (state.savedSchedules.length === 0) {
        bar.style.display = 'none';
        bar.innerHTML = '';
        return;
    }

    bar.style.display = 'flex';
    bar.innerHTML = `
        <div class="bookmarks-bar-info">
            <span class="bookmarks-star">★</span>
            <span>الجداول المحفوظة: <strong>${state.savedSchedules.length}</strong></span>
        </div>
        <div class="bookmarks-bar-actions">
            <button type="button" class="win-btn" id="btnCompareBookmarks">مقارنة المحفوظة</button>
            <button type="button" class="win-btn" id="btnClearBookmarks">مسح المحفوظة</button>
        </div>`;

    bar.querySelector('#btnCompareBookmarks')?.addEventListener('click', openCompareModal);
    bar.querySelector('#btnClearBookmarks')?.addEventListener('click', () => {
        state.savedSchedules = [];
        saveBookmarksForCurrentScope();
        renderBookmarksBar();
        document.querySelectorAll('.btn-bookmark').forEach(b => {
            b.classList.remove('bookmarked');
            b.textContent = 'حفظ ☆';
        });
    });
}

export function openCompareModal() {
    const root = document.getElementById('winModalRoot');
    if (!root || state.savedSchedules.length === 0) return;

    let isFirstRender = true;

    const renderCompare = () => {
        if (state.savedSchedules.length === 0) {
            closeWinModal();
            return;
        }
        const items = state.savedSchedules.slice(0, 4);
        const colsHtml = items.map((item, idx) => {
            const breakHours = Math.floor((item.score?.breaks || 0) / 60);
            const breakMins = (item.score?.breaks || 0) % 60;
            const breakLabel = (item.score?.breaks || 0) === 0
                ? 'بدون بريكات'
                : breakHours > 0 ? `${breakHours}س ${breakMins}د` : `${breakMins}د`;
            const windowText = item.score?.earliest > 0 && item.score?.latest > 0
                ? `${formatMinutes12(item.score.earliest)} – ${formatMinutes12(item.score.latest)}`
                : '—';

            const secsHtml = (item.sections || []).map(s => `
                <div class="compare-sec-item">
                    <div class="compare-sec-name">${esc(s.name)} <span class="section-course-code">${esc(s.code)}</span></div>
                    <div class="compare-sec-meta">شعبة ${esc(s.secNo)} • ${esc(s.times || 'غير محدد')}</div>
                </div>`).join('');

            return `
                <div class="compare-col">
                    <div class="compare-col-header">
                        <strong>جدول محفوظ #${idx + 1}</strong>
                        <button type="button" class="win-btn compare-remove-btn" data-fp="${esc(item.fingerprint)}">حذف</button>
                    </div>
                    <div class="compare-metrics">
                        <span class="score-badge days">${item.score?.days ?? 0} أيام</span>
                        <span class="score-badge breaks">${esc(breakLabel)}</span>
                        <span class="score-badge time-window">${esc(windowText)}</span>
                        <span class="score-badge credits">${item.credits || 0} ساعة</span>
                    </div>
                    <div class="compare-secs-list">${secsHtml}</div>
                </div>`;
        }).join('');

        root.innerHTML = `
            <div class="win-modal-backdrop" role="presentation">
                <div class="win-window win-modal win-modal-wide" role="dialog" aria-modal="true" aria-labelledby="compareModalTitle" tabindex="-1">
                    <div class="win-titlebar">
                        <span class="win-title-text" id="compareModalTitle">مقارنة الجداول المحفوظة (${items.length})</span>
                        <div class="win-controls">
                            <button type="button" class="win-ctrl-btn win-modal-close" aria-label="إغلاق">×</button>
                        </div>
                    </div>
                    <div class="win-modal-body">
                        <div class="compare-grid">${colsHtml}</div>
                    </div>
                    <div class="win-modal-footer">
                        <button type="button" class="btn-generate win-modal-close">إغلاق</button>
                    </div>
                </div>
            </div>`;
        root.style.display = 'block';

        root.querySelectorAll('.win-modal-close').forEach(b => b.addEventListener('click', closeWinModal));
        root.querySelector('.win-modal-backdrop').addEventListener('click', e => {
            if (e.target === e.currentTarget) closeWinModal();
        });
        root.querySelectorAll('.compare-remove-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const fp = btn.dataset.fp;
                state.savedSchedules = state.savedSchedules.filter(s => s.fingerprint !== fp);
                saveBookmarksForCurrentScope();
                renderBookmarksBar();
                renderCompare();
            });
        });

        activateWinModal(root, { focusFirst: isFirstRender });
        isFirstRender = false;
    };

    renderCompare();
}
