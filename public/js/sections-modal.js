import { state } from './state.js';
import { esc, formatTimeSlotsHTML, formatLecturers, formatRooms } from './utils.js';

const { getSectionId, getSectionMode, isClosedSection } = window.ScheduleCore;

let activeKeyDownHandler = null;
let previousFocusedElement = null;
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
        root.style.display = 'none';
    }
    const toRestore = previousFocusedElement;
    previousFocusedElement = null;
    if (toRestore && toRestore.isConnected && typeof toRestore.focus === 'function') {
        toRestore.focus();
    }
}

export function openSectionsModal(courseKey, onRulesChanged) {
    const root = document.getElementById('winModalRoot');
    if (!root) return;
    const meta = state.courseMetaByKey[courseKey];
    const sections = state.coursesByKey[courseKey] || [];
    if (!meta || sections.length === 0) return;

    let isFirstRender = true;

    const renderModalBody = (refocusInfo = null) => {
        const pinnedId = state.pinnedSections[courseKey] || '';
        const excludedSet = new Set(state.excludedSections[courseKey] || []);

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
                        <button type="button" class="win-btn sec-rule-btn ${isPinned ? 'active-pin' : ''}" data-action="pin">تثبيت</button>
                        <button type="button" class="win-btn sec-rule-btn ${isExcluded ? 'active-exc' : ''}" data-action="exclude">استبعاد</button>
                        <button type="button" class="win-btn sec-rule-btn ${!isPinned && !isExcluded ? 'active-def' : ''}" data-action="default">عادي</button>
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
                        <div class="sec-modal-list">${rowsHtml}</div>
                    </div>
                    <div class="win-modal-footer">
                        <button type="button" class="win-btn" id="secModalResetBtn">إعادة ضبط الشعب</button>
                        <button type="button" class="btn-generate win-modal-close">تم</button>
                    </div>
                </div>
            </div>`;

        root.style.display = 'block';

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

                const curExcluded = new Set(state.excludedSections[courseKey] || []);
                if (action === 'pin') {
                    state.pinnedSections[courseKey] = secId;
                    curExcluded.delete(secId);
                } else if (action === 'exclude') {
                    if (state.pinnedSections[courseKey] === secId) {
                        delete state.pinnedSections[courseKey];
                    }
                    curExcluded.add(secId);
                } else {
                    if (state.pinnedSections[courseKey] === secId) {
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
