import { state, saveBookmarksForCurrentScope } from './state.js';
import { esc, showToast, formatMinutes12, formatBreakMinutes, getScheduleCredits, getScheduleFingerprint } from './utils.js';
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
        const [removed] = state.savedSchedules.splice(idx, 1);
        const saved = saveBookmarksForCurrentScope();
        if (!saved) {
            state.savedSchedules.splice(idx, 0, removed);
            renderBookmarksBar();
            return true;
        }
        showToast('تمت إزالة الجدول من المحفوظات');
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
    if (!saved) {
        state.savedSchedules.pop();
        renderBookmarksBar();
        return false;
    }
    showToast('تم حفظ الجدول للمقارنة');
    renderBookmarksBar();
    return true;
}

export function renderBookmarksBar() {
    const bar = document.getElementById('bookmarksBar');
    if (!bar) return;
    if (state.savedSchedules.length === 0) {
        bar.classList.add('is-hidden');
        bar.innerHTML = '';
        return;
    }

    bar.classList.remove('is-hidden');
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
        const prev = state.savedSchedules;
        state.savedSchedules = [];
        if (!saveBookmarksForCurrentScope()) {
            state.savedSchedules = prev;
            renderBookmarksBar();
            return;
        }
        renderBookmarksBar();
        document.querySelectorAll('.btn-bookmark').forEach(b => {
            b.classList.remove('bookmarked');
            b.textContent = 'حفظ ☆';
            b.setAttribute('aria-pressed', 'false');
        });
    });
}

export function openCompareModal() {
    const root = document.getElementById('winModalRoot');
    if (!root || state.savedSchedules.length === 0) return;

    let isFirstRender = true;

    const renderCompare = (nextFocusIndex = null) => {
        if (state.savedSchedules.length === 0) {
            closeWinModal();
            return;
        }
        const items = state.savedSchedules;
        const colsHtml = items.map((item, idx) => {
            const days = Number(item.score?.days) || 0;
            const breaks = Number(item.score?.breaks) || 0;
            const earliest = Number(item.score?.earliest) || 0;
            const latest = Number(item.score?.latest) || 0;
            const credits = Number(item.credits) || 0;
            const breakLabel = formatBreakMinutes(breaks);
            const windowText = earliest > 0 && latest > 0
                ? `${formatMinutes12(earliest)} – ${formatMinutes12(latest)}`
                : '—';

            const secsHtml = (item.sections || [])
                .filter(s => s && typeof s === 'object' && !Array.isArray(s))
                .map(s => `
                <div class="compare-sec-item">
                    <div class="compare-sec-name">${esc(s.name)} <span class="section-course-code">${esc(s.code)}</span></div>
                    <div class="compare-sec-meta">شعبة ${esc(s.secNo)} • ${esc(s.times || 'غير محدد')}</div>
                </div>`).join('');

            return `
                <div class="compare-col">
                    <div class="compare-col-header">
                        <strong>جدول محفوظ #${idx + 1}</strong>
                        <button type="button" class="win-btn compare-remove-btn" data-fp="${esc(item.fingerprint)}" aria-label="حذف الجدول المحفوظ رقم ${idx + 1}">حذف</button>
                    </div>
                    <div class="compare-metrics">
                        <span class="score-badge days">${esc(days)} أيام</span>
                        <span class="score-badge breaks">${esc(breakLabel)}</span>
                        <span class="score-badge time-window">${esc(windowText)}</span>
                        <span class="score-badge credits">${esc(credits)} ساعة</span>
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
        root.classList.remove('is-hidden');

        root.querySelectorAll('.win-modal-close').forEach(b => b.addEventListener('click', closeWinModal));
        root.querySelector('.win-modal-backdrop').addEventListener('click', e => {
            if (e.target === e.currentTarget) closeWinModal();
        });
        const removeBtns = [...root.querySelectorAll('.compare-remove-btn')];
        removeBtns.forEach((btn, btnIdx) => {
            btn.addEventListener('click', () => {
                const fp = btn.dataset.fp;
                const prev = state.savedSchedules;
                state.savedSchedules = state.savedSchedules.filter(s => s.fingerprint !== fp);
                if (!saveBookmarksForCurrentScope()) {
                    state.savedSchedules = prev;
                    return;
                }
                document.querySelectorAll('#resultsArea .btn-bookmark').forEach(b => {
                    if (b.dataset.fp === fp) {
                        b.classList.remove('bookmarked');
                        b.textContent = 'حفظ ☆';
                        b.setAttribute('aria-pressed', 'false');
                    }
                });
                renderBookmarksBar();
                renderCompare(btnIdx);
            });
        });

        activateWinModal(root, { focusFirst: isFirstRender });
        isFirstRender = false;

        if (nextFocusIndex !== null) {
            const remainingBtns = [...root.querySelectorAll('.compare-remove-btn')];
            if (remainingBtns.length > 0) {
                const targetIdx = Math.min(nextFocusIndex, remainingBtns.length - 1);
                remainingBtns[targetIdx].focus();
            } else {
                root.querySelector('.win-modal-close')?.focus();
            }
        }
    };

    renderCompare();
}
