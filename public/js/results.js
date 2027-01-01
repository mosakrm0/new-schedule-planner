import { state, ITEMS_PER_PAGE } from './state.js';
import {
    esc,
    announceStatus,
    formatMinutes12,
    formatBreakMinutes,
    formatTimeSlotsHTML,
    formatLecturers,
    formatRooms,
    getScheduleCredits,
    getScheduleFingerprint
} from './utils.js';
import { toggleCalendar } from './calendar.js';
import { exportSchedule } from './export.js';
import { isScheduleBookmarked, toggleBookmark } from './bookmarks.js';

const {
    cleanCourseName,
    getCourseName,
    getCourseCode,
    getSectionMode,
    isClosedSection
} = window.ScheduleCore;

export function updateStaleResultsNotice() {
    const resultsArea = document.getElementById('resultsArea');
    if (!resultsArea) return;
    const existing = resultsArea.querySelector('.stale-results-notice');
    const hasResults = state.currentSchedules.length > 0 || Boolean(state.lastConflictReason);
    if (state.resultsStale && hasResults) {
        if (!existing) {
            const notice = document.createElement('div');
            notice.className = 'stale-results-notice';
            notice.setAttribute('role', 'status');
            notice.textContent = 'تم تعديل المواد المختارة — اضغط «توليد الجداول» لتحديث النتائج';
            resultsArea.prepend(notice);
        }
    } else if (existing) {
        existing.remove();
    }
}

export function resetResultsToEmpty() {
    state.resultsStale = false;
    announceStatus('');
    document.getElementById('resultsArea').innerHTML = `
        <div class="empty-state" id="emptyState">
            <div class="empty-icon">
                <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M22 10v6M2 10l10-5 10 5-10 5z" />
                    <path d="M6 12v5c6 3 10 0 12-2v-3" />
                </svg>
            </div>
            <h3>ابدأ بتنظيم جدولك</h3>
            <p>اختر المواد من القائمة الجانبية ثم اضغط على زر التوليد لعرض جميع الجداول الممكنة بدون تعارض.</p>
        </div>`;
}

export function goToPage(page) {
    const totalPages = Math.ceil(state.lastSortedSchedules.length / ITEMS_PER_PAGE);
    if (page < 1 || page > totalPages) return;
    state.currentPage = page;
    renderResults();
    document.getElementById('resultsArea').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function renderResults() {
    const resultsArea = document.getElementById('resultsArea');
    if (state.currentSchedules.length === 0) {
        let conflictHtml = '';
        let headline = 'يوجد تعارض إجباري في الأوقات بين المواد المختارة.';

        if (state.lastConflictReason === 'filtered_out' && state.lastFilteredOutCourses.length > 0) {
            headline = 'بعض المواد المختارة لا تحتوي على شعب مطابقة للفلاتر الحالية.';
            conflictHtml = `
                <div class="conflict-details">
                    <h4>مواد استُبعدت بسبب الفلاتر (الشعب المتاحة / الأيام / نافذة الوقت / تثبيت أو استبعاد الشعب):</h4>
                    <ul>
                        ${state.lastFilteredOutCourses.map(name => `<li>• <strong>${esc(name)}</strong></li>`).join('')}
                    </ul>
                    <p class="conflict-hint">* جرّب تخفيف فلاتر الوقت أو الأيام، أو مراجعة الشعب المثبتة والمستبعدة.</p>
                </div>`;
        } else if (state.lastConflictTuples.length > 0 || (state.lastConflicts && state.lastConflicts.length > 0)) {
            const pairs = state.lastConflictTuples.length > 0
                ? state.lastConflictTuples
                : state.lastConflicts.map(pair => pair.split(' | '));
            conflictHtml = `
                <div class="conflict-details">
                    <h4>التعارضات التي منعت توليد الجداول:</h4>
                    <ul>
                        ${pairs.map(([a, b]) => `
                            <li>* تعارض بين <strong>${esc(a)}</strong> و <strong>${esc(b || '')}</strong></li>
                        `).join('')}
                    </ul>
                    <p class="conflict-hint">* يرجى إزالة أو تغيير إحدى هذه المواد والمحاولة مرة أخرى.</p>
                </div>`;
        } else if (state.lastConflictReason === 'timeout') {
            headline = 'استغرق البحث وقتاً أطول من الحد المسموح دون العثور على جدول متوافق.';
            conflictHtml = `
                <div class="conflict-details">
                    <h4>تعذّر إكمال البحث ضمن المهلة الزمنية:</h4>
                    <p class="conflict-hint">* عدد التوليفات كبير جداً أو متعارض؛ جرّب تقليل عدد المواد أو تفعيل "الشعب المتاحة فقط".</p>
                </div>`;
        } else if (state.lastConflictReason === 'multi_way') {
            headline = 'لا يوجد تعارض ثنائي مباشر، لكن 3 مواد أو أكثر تتقاطع معاً في جميع التوليفات الممكنة.';
            conflictHtml = `
                <div class="conflict-details">
                    <h4>تعارض مركّب بين عدة مواد:</h4>
                    <p class="conflict-hint">* كل مادتين يمكن أخذهما معاً بشكل منفرد، ولكن عند جمع كل المواد المختارة لا تتوفر أوقات خالية من التعارض. جرّب إزالة إحدى المواد أو تغيير الفلاتر.</p>
                </div>`;
        }

        resultsArea.innerHTML = `
            <div class="no-results" role="status" aria-live="polite">
                <div class="icon"><svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#9a6700" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div>
                <h3>لا يوجد جداول متاحة</h3>
                <p>${esc(headline)}</p>
                ${conflictHtml}
            </div>`;
        announceStatus(`لا يوجد جداول متاحة. ${headline}`);
        return;
    }

    const scored = state.lastSortedSchedules;
    const totalPages = Math.ceil(scored.length / ITEMS_PER_PAGE);
    const start = (state.currentPage - 1) * ITEMS_PER_PAGE;
    const end = Math.min(start + ITEMS_PER_PAGE, scored.length);
    const pageSchedules = scored.slice(start, end);

    const wrapper = document.createElement('div');

    const header = document.createElement('div');
    header.className = 'results-header';
    const plusSuffix = state.lastStoppedEarly ? '+' : '';
    const countText = state.lastWasCapped
        ? `عرض أفضل <strong>${scored.length}</strong> من أصل <strong>${state.lastTotalFound}${plusSuffix}</strong> جدول`
        : `تم العثور على <strong>${scored.length}</strong> جدول`;
    const countPlain = state.lastWasCapped
        ? `عرض أفضل ${scored.length} من أصل ${state.lastTotalFound}${plusSuffix} جدول`
        : `تم العثور على ${scored.length} جدول`;
    header.innerHTML = `
        <h2 class="results-title">الجداول المقترحة</h2>
        <div class="results-count" role="status" aria-live="polite">${countText}</div>`;
    wrapper.appendChild(header);
    announceStatus(countPlain);

    if (
        state.currentServer === 'center'
        && state.allSections.length > 0
        && state.allSections.every(s => !s['القاعات'] && !s['ملاحظات'])
    ) {
        const centerNotice = document.createElement('div');
        centerNotice.className = 'cap-warning center-mode-notice';
        centerNotice.textContent = 'ملاحظة: بيانات سيرفر المركز لا تتضمن القاعات أو تصنيف التعليم الإلكتروني (أونلاين/مدمج)، لذلك تُعامل جميع الشعب كحضورية (وجاهي) في العرض وحساب الترتيب.';
        wrapper.appendChild(centerNotice);
    }

    if (state.lastWasCapped) {
        const capWarn = document.createElement('div');
        capWarn.className = 'cap-warning';
        capWarn.textContent = `عدد التوليفات الممكنة كبير (${state.lastTotalFound}${plusSuffix}) — يتم عرض أفضل ${scored.length} جدول حسب معيار الترتيب المختار.`;
        wrapper.appendChild(capWarn);
    }

    pageSchedules.forEach(({ schedule, score }, idx) => {
        const globalRank = start + idx + 1;
        const breakLabel = formatBreakMinutes(score.breaks);
        const totalCredits = getScheduleCredits(schedule);
        const isTop = globalRank <= 3;
        const isInitiallyOpen = idx === 0;
        const fp = getScheduleFingerprint(schedule);
        const bookmarked = isScheduleBookmarked(schedule);

        const card = document.createElement('div');
        card.className = 'schedule-card' + (isInitiallyOpen ? ' open' : '');
        if (isTop && globalRank === 1) card.classList.add('rank-one-card');

        const cardHeader = document.createElement('div');
        cardHeader.className = 'card-header';

        const cardToggle = document.createElement('button');
        cardToggle.type = 'button';
        cardToggle.className = 'card-header-toggle';
        cardToggle.setAttribute('aria-expanded', isInitiallyOpen ? 'true' : 'false');
        cardToggle.innerHTML = `
            <div class="card-header-right">
                <span class="card-num-badge">${globalRank}</span>
                <span class="card-num-text">الجدول رقم ${globalRank}</span>
            </div>
            <div class="card-header-left">
                <div class="score-badges">
                    <span class="score-badge days">${score.days} ${score.days === 1 ? 'يوم' : 'أيام'}</span>
                    <span class="score-badge breaks">${esc(breakLabel)}</span>
                    ${score.earliest > 0 && score.latest > 0 ? `<span class="score-badge time-window">${esc(formatMinutes12(score.earliest))} – ${esc(formatMinutes12(score.latest))}</span>` : ''}
                    <span class="score-badge credits">${totalCredits} ساعة</span>
                    ${isTop ? `<span class="score-badge rank-best">${globalRank === 1 ? 'الأفضل' : globalRank === 2 ? 'ممتاز' : 'جيد جداً'}</span>` : ''}
                </div>
                <span class="card-expand-icon" data-html2canvas-ignore="true" aria-hidden="true">▼</span>
            </div>`;

        const cardActions = document.createElement('div');
        cardActions.className = 'card-actions';
        cardActions.setAttribute('data-html2canvas-ignore', 'true');
        cardActions.innerHTML = `
            <button type="button" class="btn-bookmark ${bookmarked ? 'bookmarked' : ''}" data-rank="${globalRank}" data-fp="${esc(fp)}" aria-pressed="${bookmarked ? 'true' : 'false'}" aria-label="حفظ الجدول رقم ${globalRank}">${bookmarked ? 'محفوظ ★' : 'حفظ ☆'}</button>
            <button type="button" class="btn-calendar" data-rank="${globalRank}" aria-expanded="false" aria-controls="calendar-${globalRank}" aria-label="عرض التقويم للجدول رقم ${globalRank}">تقويم</button>
            <button type="button" class="btn-export" data-rank="${globalRank}" aria-label="تصدير الجدول رقم ${globalRank} كصورة">تصدير</button>`;

        cardToggle.addEventListener('click', () => {
            const open = card.classList.toggle('open');
            cardToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        });

        cardHeader.appendChild(cardToggle);
        cardHeader.appendChild(cardActions);

        const cardBody = document.createElement('div');
        cardBody.className = 'card-body';

        const tableHeader = document.createElement('div');
        tableHeader.className = 'table-header';
        tableHeader.innerHTML = '<span>المادة</span><span>الشعبة</span><span>س.</span><span>الوقت</span><span>القاعة</span><span>المحاضر</span><span>النمط</span>';
        cardBody.appendChild(tableHeader);

        schedule.forEach(section => {
            const row = document.createElement('div');
            row.className = 'section-row';
            const mode = getSectionMode(section);
            const closed = isClosedSection(section);
            const modeBadgeClass = mode === 'online'
                ? 'mode-badge online'
                : mode === 'blended'
                    ? 'mode-badge blended'
                    : 'mode-badge onsite';
            const modeLabel = mode === 'online'
                ? 'أونلاين'
                : mode === 'blended'
                    ? 'مدمج'
                    : 'وجاهي';
            const closedBadge = closed ? '<span class="mode-badge closed">مغلقة</span>' : '';
            const courseName = cleanCourseName(getCourseName(section) || String(section['اسم المادة'] || '').trim());
            const courseCode = getCourseCode(section);
            const meta = (section._courseKey && Object.hasOwn(state.courseMetaByKey, section._courseKey))
                ? state.courseMetaByKey[section._courseKey]
                : null;
            let codeBadgeHtml = '';
            if (meta?.codes && meta.codes.length > 1) {
                const codeText = `${meta.code} (+${meta.codes.length - 1})`;
                const codeTitle = `أرقام المادة المتطابقة: ${meta.codes.join(' / ')}`;
                codeBadgeHtml = `<span class="section-course-code" title="${esc(codeTitle)}">${esc(codeText)}</span>`;
            } else if (courseCode) {
                codeBadgeHtml = `<span class="section-course-code">${esc(courseCode)}</span>`;
            }
            row.innerHTML = `
                <span class="section-course-name">${esc(courseName)}${codeBadgeHtml}</span>
                <span class="section-num" data-label="الشعبة">${esc(section['ش.'])}</span>
                <span class="section-hours" data-label="الساعات">${esc(section['س.'] || '—')}</span>
                <span class="section-time" data-label="الوقت">${formatTimeSlotsHTML(section)}</span>
                <span class="section-room" data-label="القاعة">${esc(formatRooms(section['القاعات']))}</span>
                <span class="section-instructor" data-label="المحاضر">${esc(formatLecturers(section['المحاضرين']))}</span>
                <span class="section-mode" data-label="النمط"><span class="${modeBadgeClass}">${modeLabel}</span>${closedBadge}</span>`;
            cardBody.appendChild(row);
        });

        const hasUnscheduled = schedule.some(sec => {
            const code = getCourseCode(sec);
            return (!sec._parsedSlots || sec._parsedSlots.length === 0) && (!code || !code.startsWith('GP'));
        });
        if (hasUnscheduled) {
            const unschedNote = document.createElement('div');
            unschedNote.className = 'unscheduled-notice';
            unschedNote.textContent = 'ملاحظة: يحتوي هذا الجدول على مادة بـ «وقت غير محدد»؛ لا يمكن التحقق من تعارض أوقاتها تلقائياً.';
            cardBody.appendChild(unschedNote);
        }

        const calPanel = document.createElement('div');
        calPanel.className = 'calendar-panel';
        calPanel.id = `calendar-${globalRank}`;
        calPanel.style.display = 'none';
        cardBody.appendChild(calPanel);

        card.appendChild(cardHeader);
        card.appendChild(cardBody);

        cardHeader.querySelector('.btn-bookmark').addEventListener('click', e => {
            e.stopPropagation();
            const nowBookmarked = toggleBookmark(schedule, score);
            e.currentTarget.classList.toggle('bookmarked', nowBookmarked);
            e.currentTarget.textContent = nowBookmarked ? 'محفوظ ★' : 'حفظ ☆';
            e.currentTarget.setAttribute('aria-pressed', nowBookmarked ? 'true' : 'false');
        });
        cardHeader.querySelector('.btn-export').addEventListener('click', e => {
            e.stopPropagation();
            exportSchedule(card, globalRank, e.currentTarget);
        });
        cardHeader.querySelector('.btn-calendar').addEventListener('click', e => {
            e.stopPropagation();
            toggleCalendar(e.currentTarget, schedule, globalRank);
        });

        wrapper.appendChild(card);
    });

    if (totalPages > 1) {
        const pagination = document.createElement('nav');
        pagination.className = 'pagination';
        pagination.setAttribute('aria-label', 'التنقل بين صفحات الجداول');

        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'page-btn';
        prevBtn.textContent = '▶ السابق';
        prevBtn.disabled = state.currentPage === 1;
        prevBtn.addEventListener('click', () => goToPage(state.currentPage - 1));
        pagination.appendChild(prevBtn);

        let lastWasDots = false;
        for (let p = 1; p <= totalPages; p++) {
            if (totalPages <= 7 || p === 1 || p === totalPages || Math.abs(p - state.currentPage) <= 1) {
                lastWasDots = false;
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'page-btn' + (p === state.currentPage ? ' active' : '');
                if (p === state.currentPage) btn.setAttribute('aria-current', 'page');
                btn.textContent = p;
                btn.addEventListener('click', () => goToPage(p));
                pagination.appendChild(btn);
            } else if (!lastWasDots) {
                lastWasDots = true;
                const dots = document.createElement('button');
                dots.type = 'button';
                dots.className = 'page-btn';
                dots.textContent = '...';
                dots.disabled = true;
                pagination.appendChild(dots);
            }
        }

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'page-btn';
        nextBtn.textContent = 'التالي ◀';
        nextBtn.disabled = state.currentPage === totalPages;
        nextBtn.addEventListener('click', () => goToPage(state.currentPage + 1));
        pagination.appendChild(nextBtn);
        wrapper.appendChild(pagination);
    }

    resultsArea.innerHTML = '';
    resultsArea.appendChild(wrapper);
    updateStaleResultsNotice();
}
