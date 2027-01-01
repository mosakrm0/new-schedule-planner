import { state } from './state.js';
import { esc, formatTimeSlotsHTML, formatLecturers, formatRooms } from './utils.js';

const { getSectionId, getSectionMode, isClosedSection } = window.ScheduleCore;

let activeKeyDownHandler = null;
let previousFocusedElement = null;
let activeModalCourseKey = null;
const FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusableElements(container) {
    if (!container) return [];
    return [...container.querySelectorAll(FOCUSABLE_SELECTOR)]
        .filter(el => el.getClientRects().length > 0);
}

export function activateWinModal(root, { focusFirst = false } = {}) {
    if (!root) return;
    if (!previousFocusedElement && document.activeElement instanceof HTMLElement && !root.contains(document.activeElement)) {
        previousFocusedElement = document.activeElement;
    }

    if (activeKeyDownHandler) {
        document.removeEventListener('keydown', activeKeyDownHandler);
        activeKeyDownHandler = null;
    }

    activeKeyDownHandler = e => {
        if (e.key === 'Escape') {
            e.preventDefault();
            closeWinModal();
            return;
        }
        if (e.key === 'Tab') {
            const modal = root.querySelector('.win-modal');
            if (!modal) return;
            const focusables = getFocusableElements(modal);
            if (focusables.length === 0) {
                e.preventDefault();
                modal.focus();
                return;
            }
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (e.shiftKey) {
                if (document.activeElement === first || !modal.contains(document.activeElement)) {
                    e.preventDefault();
                    last.focus();
                }
            } else if (document.activeElement === last || !modal.contains(document.activeElement)) {
                e.preventDefault();
                first.focus();
            }
        }
    };
    document.addEventListener('keydown', activeKeyDownHandler);

    const modal = root.querySelector('.win-modal');
    if (modal && (focusFirst || !root.contains(document.activeElement))) {
        const focusables = getFocusableElements(modal);
        (focusables[0] || modal).focus();
    }
}

export function closeWinModal() {
    if (activeKeyDownHandler) {
        document.removeEventListener('keydown', activeKeyDownHandler);
        activeKeyDownHandler = null;
    }
    const root = document.getElementById('winModalRoot');
    if (root) {
        root.innerHTML = '';
        root.classList.add('is-hidden');
    }
    const toRestore = previousFocusedElement;
    const fallbackCourseKey = activeModalCourseKey;
    previousFocusedElement = null;
    activeModalCourseKey = null;
    if (toRestore && toRestore.isConnected && typeof toRestore.focus === 'function') {
        toRestore.focus();
    } else if (fallbackCourseKey !== null) {
        const fallbackBtn = [...document.querySelectorAll('.selected-tag-sections')]
            .find(el => el.dataset.courseKey === fallbackCourseKey && !el.disabled);
        if (fallbackBtn && typeof fallbackBtn.focus === 'function') {
            fallbackBtn.focus();
        }
    }
}

export function openSectionsModal(courseKey, onRulesChanged) {
    const root = document.getElementById('winModalRoot');
    if (!root) return;
    const meta = Object.hasOwn(state.courseMetaByKey, courseKey) ? state.courseMetaByKey[courseKey] : null;
    const sections = Object.hasOwn(state.coursesByKey, courseKey) ? (state.coursesByKey[courseKey] || []) : [];
    if (!meta || sections.length === 0) return;

    activeModalCourseKey = courseKey;
    let isFirstRender = true;

    const renderModalBody = (refocusInfo = null) => {
        const pinnedId = Object.hasOwn(state.pinnedSections, courseKey) ? (state.pinnedSections[courseKey] || '') : '';
        const excludedList = Object.hasOwn(state.excludedSections, courseKey) && Array.isArray(state.excludedSections[courseKey])
            ? state.excludedSections[courseKey]
            : [];
        const excludedSet = new Set(excludedList);
        const pinnedSec = pinnedId ? sections.find(sec => getSectionId(sec) === pinnedId) : null;
        const pinnedIsClosed = Boolean(pinnedSec && isClosedSection(pinnedSec));
        const hasClosedSection = sections.some(isClosedSection);
        const allExcluded = sections.length > 0 && sections.every(sec => excludedSet.has(getSectionId(sec)));

        const warningsHtml = [];
        if (allExcluded) {
            warningsHtml.push('<div class="sec-modal-warning" role="alert">تنبيه: تم استبعاد جميع شعب هذه المادة — لن تظهر أي جداول حتى تعيد تفعيل شعبة واحدة على الأقل.</div>');
        }
        if (state.userPrefs.openOnly && pinnedIsClosed) {
            warningsHtml.push('<div class="sec-modal-warning" role="alert">تنبيه: فلتر «الشعب المتاحة فقط» مفعّل — تثبيت شعبة مغلقة سيمنع ظهور جداول ما لم تعطل الفلتر.</div>');
        } else if (state.userPrefs.openOnly && hasClosedSection) {
            warningsHtml.push('<div class="sec-modal-warning" role="status">ملاحظة: فلتر «الشعب المتاحة فقط» مفعّل — تثبيت شعبة مغلقة سيمنع ظهور جداول ما لم تعطل الفلتر.</div>');
        }

        const rowsHtml = sections.map(sec => {
            const secId = getSectionId(sec);
            const isPinned = pinnedId === secId;
            const isExcluded = excludedSet.has(secId);
            const mode = getSectionMode(sec);
            const closed = isClosedSection(sec);
            const modeLabel = mode === 'online' ? 'أونلاين' : mode === 'blended' ? 'مدمج' : 'وجاهي';
            const statusLabel = closed ? 'مغلقة' : 'متاحة';

            return `
                <div class="sec-modal-row ${isPinned ? 'is-pinned' : ''} ${isExcluded ? 'is-excluded' : ''}" data-sec-id="${esc(secId)}">
                    <div class="sec-modal-info">
                        <div class="sec-modal-top">
                            <strong>شعبة ${esc(sec['ش.'])}</strong>
                            <span class="mode-badge ${mode}">${modeLabel}</span>
                            <span class="mode-badge ${closed ? 'closed' : 'onsite'}">${statusLabel}</span>
                        </div>
                        <div class="sec-modal-times">${formatTimeSlotsHTML(sec)}</div>
                        <div class="sec-modal-meta">
                            <span>المحاضر: ${esc(formatLecturers(sec['المحاضرين']))}</span>
                            <span>القاعة: ${esc(formatRooms(sec['القاعات']))}</span>
                        </div>
                    </div>
                    <div class="sec-modal-actions" role="group" aria-label="حالة الشعبة">
                        <button type="button" class="win-btn sec-rule-btn ${isPinned ? 'active-pin' : ''}" data-action="pin" aria-pressed="${isPinned ? 'true' : 'false'}">تثبيت</button>
                        <button type="button" class="win-btn sec-rule-btn ${isExcluded ? 'active-exc' : ''}" data-action="exclude" aria-pressed="${isExcluded ? 'true' : 'false'}">استبعاد</button>
                        <button type="button" class="win-btn sec-rule-btn ${!isPinned && !isExcluded ? 'active-def' : ''}" data-action="default" aria-pressed="${!isPinned && !isExcluded ? 'true' : 'false'}">عادي</button>
                    </div>
                </div>`;
        }).join('');

        root.innerHTML = `
            <div class="win-modal-backdrop" role="presentation">
                <div class="win-window win-modal" role="dialog" aria-modal="true" aria-labelledby="secModalTitle" tabindex="-1">
                    <div class="win-titlebar">
                        <span class="win-title-text" id="secModalTitle">إدارة شعب: ${esc(meta.name)}</span>
                        <div class="win-controls">
                            <button type="button" class="win-ctrl-btn win-modal-close" aria-label="إغلاق">×</button>
                        </div>
                    </div>
                    <div class="win-modal-body">
                        <p class="sec-modal-hint">يمكنك تثبيت شعبة واحدة مفضلة أو استبعاد شعب معينة قبل توليد الجداول.</p>
                        ${warningsHtml.join('')}
                        <div class="sec-modal-list">${rowsHtml}</div>
                    </div>
                    <div class="win-modal-footer">
                        <button type="button" class="win-btn" id="secModalResetBtn">إعادة ضبط الشعب</button>
                        <button type="button" class="btn-generate win-modal-close">تم</button>
                    </div>
                </div>
            </div>`;

        root.classList.remove('is-hidden');

        root.querySelectorAll('.win-modal-close').forEach(btn => {
            btn.addEventListener('click', closeWinModal);
        });
        root.querySelector('.win-modal-backdrop').addEventListener('click', e => {
            if (e.target === e.currentTarget) closeWinModal();
        });

        const resetBtn = root.querySelector('#secModalResetBtn');
        if (resetBtn) {
            resetBtn.addEventListener('click', () => {
                delete state.pinnedSections[courseKey];
                delete state.excludedSections[courseKey];
                renderModalBody({ type: 'reset' });
                onRulesChanged();
            });
        }

        root.querySelectorAll('.sec-rule-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const row = btn.closest('.sec-modal-row');
                const secId = row?.dataset.secId;
                const action = btn.dataset.action;
                if (!secId) return;

                const curList = Object.hasOwn(state.excludedSections, courseKey) && Array.isArray(state.excludedSections[courseKey])
                    ? state.excludedSections[courseKey]
                    : [];
                const curExcluded = new Set(curList);
                if (action === 'pin') {
                    state.pinnedSections[courseKey] = secId;
                    curExcluded.delete(secId);
                } else if (action === 'exclude') {
                    if (Object.hasOwn(state.pinnedSections, courseKey) && state.pinnedSections[courseKey] === secId) {
                        delete state.pinnedSections[courseKey];
                    }
                    curExcluded.add(secId);
                } else {
                    if (Object.hasOwn(state.pinnedSections, courseKey) && state.pinnedSections[courseKey] === secId) {
                        delete state.pinnedSections[courseKey];
                    }
                    curExcluded.delete(secId);
                }

                if (curExcluded.size > 0) {
                    state.excludedSections[courseKey] = [...curExcluded];
                } else {
                    delete state.excludedSections[courseKey];
                }

                renderModalBody({ type: 'rule', secId, action });
                onRulesChanged();
            });
        });

        activateWinModal(root, { focusFirst: isFirstRender });
        isFirstRender = false;

        if (refocusInfo?.type === 'reset') {
            root.querySelector('#secModalResetBtn')?.focus();
        } else if (refocusInfo?.type === 'rule') {
            const targetRow = [...root.querySelectorAll('.sec-modal-row')]
                .find(r => r.dataset.secId === refocusInfo.secId);
            targetRow?.querySelector(`.sec-rule-btn[data-action="${refocusInfo.action}"]`)?.focus();
        }
    };

    renderModalBody();
}
