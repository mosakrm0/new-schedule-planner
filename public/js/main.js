import {
    state,
    restoreSelectionsFromStorage,
    saveSelectionsToStorage,
    parseStateFromHash,
    loadBookmarksForCurrentScope,
    copyShareUrl
} from './state.js';
import { esc, showToast, normalizeCSVRow } from './utils.js';
import { resetResultsToEmpty, renderResults, updateStaleResultsNotice } from './results.js';
import { openSectionsModal, closeWinModal } from './sections-modal.js';
import { renderBookmarksBar } from './bookmarks.js';

const {
    normalizeAr,
    cleanCourseName,
    getCourseName,
    getSectionId,
    buildCourseCatalog,
    isClosedSection,
    parseSectionSlots,
    scoreSchedule
} = window.ScheduleCore;

function getCourseCredits(courseKey) {
    const metaCredits = Object.hasOwn(state.courseMetaByKey, courseKey)
        ? state.courseMetaByKey[courseKey]?.credits
        : undefined;
    if (Number.isFinite(metaCredits)) return metaCredits;
    const secs = Object.hasOwn(state.coursesByKey, courseKey)
        ? state.coursesByKey[courseKey]
        : null;
    if (!secs || secs.length === 0) return 0;
    const hrs = parseFloat(String(secs[0]['س.'] || '').trim());
    return Number.isFinite(hrs) ? hrs : 0;
}

function resetResultsState() {
    state.currentPage = 1;
    state.currentSchedules = [];
    state.lastSortedSchedules = [];
    state.lastTotalFound = 0;
    state.lastWasCapped = false;
    state.lastStoppedEarly = false;
    state.lastConflicts = [];
    state.lastConflictTuples = [];
    state.lastConflictReason = '';
    state.lastFilteredOutCourses = [];
}

function getTotalSelectedCredits() {
    let total = 0;
    state.selectedCourses.forEach(key => {
        total += getCourseCredits(key);
    });
    return total;
}

const subCollegeCache = {};

function populateSubCollegeOptions(sortedColleges, syncActiveState = false) {
    const subCollegeSelect = document.getElementById('subCollegeSelect');
    if (!subCollegeSelect) return;

    const preferred = subCollegeSelect.value || state.currentSubCollege;
    subCollegeSelect.innerHTML = '<option value="">الكلية (الجميع)</option>';
    sortedColleges.forEach(c => {
        const opt = document.createElement('option');
        opt.value = c;
        opt.textContent = c;
        subCollegeSelect.appendChild(opt);
    });

    const optExists = [...subCollegeSelect.options].some(o => o.value === preferred);
    if (optExists) {
        subCollegeSelect.value = preferred;
        if (syncActiveState) state.currentSubCollege = preferred;
    } else {
        subCollegeSelect.value = '';
        if (syncActiveState) state.currentSubCollege = '';
    }
}

function populateSubColleges(rawSections) {
    const colleges = new Set();
    rawSections.forEach(s => {
        const c = String(s['الكلية'] || '').trim();
        if (c && c !== 'عام') colleges.add(c);
    });
    const sorted = [...colleges].sort((a, b) => a.localeCompare(b, 'ar'));
    if (state.currentDegree) {
        subCollegeCache[state.currentDegree] = sorted;
    }
    populateSubCollegeOptions(sorted, true);
}

async function preloadSubColleges(degree) {
    if (typeof Papa === 'undefined') return;
    const targetDeg = (degree === '2' || degree === '3') ? degree : '3';
    if (subCollegeCache[targetDeg]) {
        populateSubCollegeOptions(subCollegeCache[targetDeg], false);
        return;
    }

    if (state.subCollegeAbortController) {
        state.subCollegeAbortController.abort();
    }
    state.subCollegeAbortController = new AbortController();
    const reqSeq = ++state.subCollegeLoadSeq;

    const candidates = (degree === '2' || degree === '3') ? [degree] : ['3', '2'];
    for (const deg of candidates) {
        try {
            const res = await fetch(`data/center_${deg}.csv`, { signal: state.subCollegeAbortController.signal });
            if (reqSeq !== state.subCollegeLoadSeq) return;
            if (!res.ok) continue;
            let text = await res.text();
            if (reqSeq !== state.subCollegeLoadSeq) return;
            text = text.replace(/^\uFEFF/, '');
            const parsed = Papa.parse(text, { header: true, skipEmptyLines: true, dynamicTyping: false });
            const colleges = new Set();
            (parsed.data || []).forEach(raw => {
                const row = normalizeCSVRow(raw);
                const c = String(row['الكلية'] || '').trim();
                if (c && c !== 'عام') colleges.add(c);
            });
            const sorted = [...colleges].sort((a, b) => a.localeCompare(b, 'ar'));
            subCollegeCache[deg] = sorted;
            const serverSelect = document.getElementById('serverSelect');
            const degreeSelect = document.getElementById('degreeSelect');
            if (serverSelect && serverSelect.value === 'center' && (!degreeSelect || !degreeSelect.value || degreeSelect.value === deg)) {
                populateSubCollegeOptions(sorted, false);
            }
            return;
        } catch (err) {
            if (err && err.name === 'AbortError') return;
        }
    }
}

function courseMatchesSubCollege(courseKey) {
    if (state.currentServer !== 'center' || !state.currentSubCollege) return true;
    const secs = Object.hasOwn(state.coursesByKey, courseKey) ? state.coursesByKey[courseKey] : null;
    if (!secs || secs.length === 0) return false;
    const normSub = normalizeAr(state.currentSubCollege);
    return secs.some(s => normalizeAr(s['الكلية']) === normSub || String(s['الكلية'] || '').trim() === 'عام');
}

function stopScheduleWorker(terminate = false) {
    if (terminate || state.workerBusy) {
        state.solveRequestSeq++;
        if (state.scheduleWorker) {
            state.scheduleWorker.terminate();
            state.scheduleWorker = null;
        }
    }
    state.workerBusy = false;
    const btnGenerate = document.getElementById('btnGenerate');
    if (btnGenerate) {
        btnGenerate.disabled = state.selectedCourses.size === 0 || Object.keys(state.coursesByKey).length === 0;
    }
}

function resetCatalogState() {
    state.allSections = [];
    state.coursesByKey = {};
    state.courseMetaByKey = {};
    state.coursesByDept = {};
    state.aliasKeyToCanonical = {};
    const totalCoursesEl = document.getElementById('totalCoursesCount');
    const totalSectionsEl = document.getElementById('totalSectionsCount');
    const totalDeptsEl = document.getElementById('totalDeptsCount');
    if (totalCoursesEl) totalCoursesEl.textContent = '--';
    if (totalSectionsEl) totalSectionsEl.textContent = '--';
    if (totalDeptsEl) totalDeptsEl.textContent = '--';
}

async function loadCSV(forceRevalidate) {
    const courseList = document.getElementById('courseList');
    if (!state.currentServer || !state.currentDegree) {
        resetCatalogState();
        const msg = state.selectedCourses.size > 0
            ? 'تم العثور على مواد في الرابط لكن بدون تحديد الكلية أو الدرجة العلمية — يرجى اختيارهما من الأعلى والضغط على «عرض المواد».'
            : 'يرجى تحديد الكلية والدرجة العلمية أولاً من الأعلى للبدء.';
        courseList.innerHTML = `
            <div class="course-list-placeholder">
                ${msg}
            </div>`;
        updateSelectedCountUI();
        renderSelectedPanel();
        return false;
    }

    if (typeof Papa === 'undefined') {
        courseList.innerHTML = `
            <div class="course-list-error">
                تعذّر تحميل مكتبة قراءة البيانات.<br>
                <span>يرجى التحقق من اتصال الإنترنت وإعادة تحميل الصفحة.</span>
            </div>`;
        updateSelectedCountUI();
        renderSelectedPanel();
        return false;
    }

    if (state.csvAbortController) {
        state.csvAbortController.abort();
    }
    state.csvAbortController = new AbortController();
    const requestSeq = ++state.csvLoadSeq;

    courseList.innerHTML = '<div class="sidebar-skeleton"><div class="skeleton-bar"></div><div class="skeleton-bar short"></div><div class="skeleton-bar"></div><div class="skeleton-bar short"></div><div class="skeleton-bar"></div></div>';
    try {
        const fileKey = `${state.currentServer}_${state.currentDegree}`;
        const fetchOpts = { signal: state.csvAbortController.signal };
        if (forceRevalidate) fetchOpts.cache = 'no-cache';

        const response = await fetch(`data/${fileKey}.csv`, fetchOpts);
        if (requestSeq !== state.csvLoadSeq) return false;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        let text = await response.text();
        if (requestSeq !== state.csvLoadSeq) return false;

        text = text.replace(/^\uFEFF/, '');
        const result = Papa.parse(text, { header: true, skipEmptyLines: true, dynamicTyping: false });
        const rows = (result.data || []).map(normalizeCSVRow);
        const rawSections = rows.filter(row => row['الحالة'] && String(row['الحالة']).trim() !== 'ملغاة');

        if (state.currentServer === 'center') {
            populateSubColleges(rawSections);
        }

        state.allSections = rawSections;
        state.allSections.forEach(section => parseSectionSlots(section));

        const catalog = buildCourseCatalog(state.allSections);
        state.coursesByKey = catalog.coursesByKey;
        state.courseMetaByKey = catalog.courseMetaByKey;
        state.coursesByDept = catalog.coursesByDept;
        state.aliasKeyToCanonical = catalog.aliasKeyToCanonical;

        let selectionChanged = false;
        let rulesChanged = false;
        let staleRulesPruned = false;
        const migrated = new Set();
        const seenNormNames = new Set();
        const nextPinned = {};
        const nextExcluded = {};
        for (const item of state.selectedCourses) {
            let resolvedKey = null;
            if (Object.hasOwn(state.coursesByKey, item) && state.coursesByKey[item]) {
                resolvedKey = item;
            } else if (
                Object.hasOwn(state.aliasKeyToCanonical, item)
                && Object.hasOwn(state.coursesByKey, state.aliasKeyToCanonical[item])
                && state.coursesByKey[state.aliasKeyToCanonical[item]]
            ) {
                resolvedKey = state.aliasKeyToCanonical[item];
                selectionChanged = true;
            } else {
                selectionChanged = true;
                const cleanedItem = cleanCourseName(item);
                const normItem = normalizeAr(cleanedItem);
                const exactMatches = Object.keys(state.courseMetaByKey).filter(k => state.courseMetaByKey[k].name === cleanedItem);
                const normMatches = exactMatches.length > 0
                    ? exactMatches
                    : Object.keys(state.courseMetaByKey).filter(k => state.courseMetaByKey[k].normName === normItem);
                if (normMatches.length > 0) {
                    resolvedKey = normMatches[0];
                }
            }

            if (resolvedKey) {
                const normName = Object.hasOwn(state.courseMetaByKey, resolvedKey)
                    ? state.courseMetaByKey[resolvedKey]?.normName
                    : undefined;
                if (normName && seenNormNames.has(normName)) {
                    selectionChanged = true;
                    continue;
                }
                if (normName) seenNormNames.add(normName);
                migrated.add(resolvedKey);

                const resolvedSections = Object.hasOwn(state.coursesByKey, resolvedKey)
                    ? (state.coursesByKey[resolvedKey] || [])
                    : [];
                const validSecIds = new Set(resolvedSections.map(getSectionId));

                if (Object.hasOwn(state.pinnedSections, item) && state.pinnedSections[item]) {
                    const pinId = state.pinnedSections[item];
                    if (validSecIds.has(pinId)) {
                        if (!Object.hasOwn(nextPinned, resolvedKey)) nextPinned[resolvedKey] = pinId;
                        if (resolvedKey !== item) rulesChanged = true;
                    } else {
                        rulesChanged = true;
                        staleRulesPruned = true;
                    }
                }
                if (
                    Object.hasOwn(state.excludedSections, item)
                    && Array.isArray(state.excludedSections[item])
                    && state.excludedSections[item].length > 0
                ) {
                    const rawExc = state.excludedSections[item];
                    const validExc = rawExc.filter(secId => validSecIds.has(secId));
                    if (validExc.length !== rawExc.length) {
                        rulesChanged = true;
                        staleRulesPruned = true;
                    }
                    if (validExc.length > 0) {
                        const prevList = Object.hasOwn(nextExcluded, resolvedKey) ? nextExcluded[resolvedKey] : [];
                        nextExcluded[resolvedKey] = [...new Set([...prevList, ...validExc])];
                        if (resolvedKey !== item) rulesChanged = true;
                    }
                }
            }
        }
        for (const k of Object.keys(state.pinnedSections)) {
            if (!migrated.has(k)) rulesChanged = true;
        }
        for (const k of Object.keys(state.excludedSections)) {
            if (!migrated.has(k)) rulesChanged = true;
        }
        state.selectedCourses = migrated;
        state.pinnedSections = nextPinned;
        state.excludedSections = nextExcluded;

        const shouldSave = !state.loadedFromHash;
        if (selectionChanged) {
            resetResultsState();
            if (shouldSave) saveSelectionsToStorage();
            resetResultsToEmpty();
        } else {
            if (rulesChanged && shouldSave) saveSelectionsToStorage();
            if (state.currentSchedules.length > 0 || state.lastConflictReason) {
                state.resultsStale = true;
            }
        }

        state.expandedDepts.clear();
        state.hasInitializedAccordion = false;

        loadBookmarksForCurrentScope();
        renderBookmarksBar();
        updateStats();
        renderCourseList(document.getElementById('searchInput').value.trim());
        updateSelectedCountUI();
        renderSelectedPanel();
        updateStaleResultsNotice();

        if (staleRulesPruned) {
            showToast('تمت إزالة بعض قواعد الشعب القديمة لأنها لم تعد متوفرة في البيانات المحدثة', 4500);
        }
        return true;
    } catch (err) {
        if (err && err.name === 'AbortError') return false;
        console.error('Error loading CSV:', err);
        resetCatalogState();
        updateSelectedCountUI();
        renderSelectedPanel();
        courseList.innerHTML = `
            <div class="course-list-error">
                تعذّر تحميل بيانات المواد.<br>
                <span>الرجاء التحقق من توفر الدرجة العلمية لهذه الكلية والمحاولة لاحقاً.</span>
            </div>`;
        return false;
    }
}

function updateStats() {
    const visibleKeys = Object.keys(state.coursesByKey).filter(courseMatchesSubCollege);
    const visibleDepts = new Set();
    let totalSections = 0;
    visibleKeys.forEach(key => {
        const secs = Object.hasOwn(state.coursesByKey, key) ? (state.coursesByKey[key] || []) : [];
        totalSections += secs.length;
        const dept = Object.hasOwn(state.courseMetaByKey, key) ? state.courseMetaByKey[key]?.dept : undefined;
        if (dept) visibleDepts.add(dept);
    });
    document.getElementById('totalCoursesCount').textContent = visibleKeys.length;
    document.getElementById('totalSectionsCount').textContent = totalSections;
    document.getElementById('totalDeptsCount').textContent = visibleDepts.size;
}

function showLastUpdate(dateOrStr) {
    const el = document.getElementById('lastUpdateText');
    if (!el) return;
    if (!dateOrStr) { el.textContent = '--'; return; }
    const d = typeof dateOrStr === 'string' ? new Date(dateOrStr) : dateOrStr;
    if (isNaN(d.getTime())) { el.textContent = '--'; return; }
    const dateStr = d.toLocaleDateString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' });
    const timeStr = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
    el.textContent = `${timeStr} — ${dateStr}`;
}

function updateDegreeAvailability() {
    const serverSelect = document.getElementById('serverSelect');
    const degreeSelect = document.getElementById('degreeSelect');
    const btnLoadData = document.getElementById('btnLoadData');
    if (!serverSelect || !degreeSelect) return;

    const srv = serverSelect.value;
    const baseLabels = { '3': 'بكالوريوس', '2': 'دبلوم متوسط' };

    [...degreeSelect.options].forEach(opt => {
        if (!opt.value) return;
        const base = baseLabels[opt.value] || opt.textContent;
        if (srv && state.availableFiles.size > 0 && !state.availableFiles.has(`${srv}_${opt.value}`)) {
            opt.disabled = true;
            opt.textContent = `${base} (غير متوفر)`;
        } else {
            opt.disabled = false;
            opt.textContent = base;
        }
    });

    const selectedOpt = degreeSelect.options[degreeSelect.selectedIndex];
    if (selectedOpt && selectedOpt.disabled) {
        const disabledDegree = selectedOpt.value;
        degreeSelect.value = '';
        if (srv === state.currentServer && state.currentDegree && state.currentDegree === disabledDegree) {
            state.currentDegree = '';
            if (state.csvAbortController) {
                state.csvAbortController.abort();
            }
            resetCatalogState();
            state.currentLastUpdate = null;
            updateSelectedCountUI();
            renderSelectedPanel();
            loadBookmarksForCurrentScope();
            renderBookmarksBar();
            const courseList = document.getElementById('courseList');
            if (courseList) {
                courseList.innerHTML = `
                    <div class="course-list-placeholder">
                        الدرجة العلمية المختارة غير متوفرة لهذه الكلية. يرجى اختيار درجة علمية متاحة من الأعلى.
                    </div>`;
            }
        }
    }

    if (btnLoadData) {
        btnLoadData.disabled = !serverSelect.value || !degreeSelect.value;
    }
}

async function fetchLastUpdate(skipAutoReload = false) {
    if (state.lastUpdateAbortController) {
        state.lastUpdateAbortController.abort();
    }
    const controller = new AbortController();
    state.lastUpdateAbortController = controller;
    const reqSeq = ++state.lastUpdateSeq;

    try {
        let res;
        try {
            res = await fetch('/last-update', { cache: 'no-store', signal: controller.signal });
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            res = null;
        }
        if (reqSeq !== state.lastUpdateSeq) return;
        if (!res || !res.ok) {
            res = await fetch('data/metadata.json', { cache: 'no-store', signal: controller.signal });
        }
        if (reqSeq !== state.lastUpdateSeq) return;
        if (!res.ok) return;
        const data = await res.json();
        if (reqSeq !== state.lastUpdateSeq) return;
        if (data?.files && typeof data.files === 'object') {
            state.availableFiles = new Set(Object.keys(data.files));
            updateDegreeAvailability();
        }
        if (!state.currentServer || !state.currentDegree) {
            showLastUpdate(data?.lastUpdate || null);
            return;
        }
        const fileKey = `${state.currentServer}_${state.currentDegree}`;
        const fileTime = data?.files?.[fileKey] || data?.lastUpdate;

        if (fileTime) {
            if (!skipAutoReload && state.currentLastUpdate && state.currentLastUpdate !== fileTime) {
                const hadVisibleResults = state.currentSchedules.length > 0 || Boolean(state.lastConflictReason);
                const loadedOk = await loadCSV(true);
                if (reqSeq !== state.lastUpdateSeq) return;
                if (!loadedOk) return;
                state.currentLastUpdate = fileTime;
                showLastUpdate(fileTime);
                showToast('تم تحديث بيانات المواد تلقائياً');
                if (hadVisibleResults && state.selectedCourses.size > 0 && !state.workerBusy) {
                    state.resultsStale = true;
                    generateSchedules();
                }
                return;
            }
            state.currentLastUpdate = fileTime;
            showLastUpdate(fileTime);
        } else {
            showLastUpdate(null);
        }
    } catch (err) {
        if (err && err.name === 'AbortError') return;
        if (!state.currentLastUpdate) showLastUpdate(null);
    }
}

function getSelectedByNormName() {
    const map = new Map();
    state.selectedCourses.forEach(key => {
        const normName = Object.hasOwn(state.courseMetaByKey, key)
            ? state.courseMetaByKey[key]?.normName
            : undefined;
        if (normName && !map.has(normName)) {
            map.set(normName, key);
        }
    });
    return map;
}

function findSelectedDuplicateByName(courseKey) {
    const targetNorm = Object.hasOwn(state.courseMetaByKey, courseKey)
        ? state.courseMetaByKey[courseKey]?.normName
        : undefined;
    if (!targetNorm) return null;
    for (const existingKey of state.selectedCourses) {
        if (existingKey === courseKey) continue;
        const existingNorm = Object.hasOwn(state.courseMetaByKey, existingKey)
            ? state.courseMetaByKey[existingKey]?.normName
            : undefined;
        if (existingNorm === targetNorm) {
            return existingKey;
        }
    }
    return null;
}

function renderCourseList(filter = '') {
    const container = document.getElementById('courseList');
    if (!state.currentServer || !state.currentDegree) return;

    const prevScrollTop = container.scrollTop;
    const normFilter = normalizeAr(filter);
    const rawFilterLower = filter.toLowerCase();

    const depts = Object.keys(state.coursesByDept).sort((a, b) => {
        const target = 'مشاريع التخرج';
        if (a === target && b !== target) return 1;
        if (b === target && a !== target) return -1;
        return a.localeCompare(b, 'ar');
    });

    if (!state.hasInitializedAccordion && depts.length > 0) {
        state.expandedDepts.add(depts[0]);
        state.hasInitializedAccordion = true;
    }

    const selectedByNormName = getSelectedByNormName();
    const fragment = document.createDocumentFragment();

    depts.forEach((dept, deptIdx) => {
        const deptKeys = Object.hasOwn(state.coursesByDept, dept) ? (state.coursesByDept[dept] || []) : [];
        let courseKeys = deptKeys.filter(courseMatchesSubCollege);
        if (normFilter) {
            courseKeys = courseKeys.filter(key => {
                const meta = Object.hasOwn(state.courseMetaByKey, key) ? state.courseMetaByKey[key] : null;
                if (!meta) return false;
                const codes = Array.isArray(meta.codes) && meta.codes.length > 0
                    ? meta.codes
                    : (meta.code ? [meta.code] : []);
                return normalizeAr(meta.name).includes(normFilter)
                    || (rawFilterLower && codes.some(c => c.toLowerCase().includes(rawFilterLower)));
            });
        }
        if (courseKeys.length === 0) return;

        const isOpen = Boolean(normFilter) || state.expandedDepts.has(dept);
        const panelId = `dept-panel-${deptIdx}`;
        const group = document.createElement('div');
        group.className = 'level-group' + (isOpen ? ' open' : '');

        const header = document.createElement('div');
        header.className = 'level-header';
        header.innerHTML = `
            <span class="level-badge"></span>
            <span class="level-title">${esc(dept)}</span>
            <span class="level-count">${courseKeys.length}</span>
            <span class="level-chevron">◀</span>`;
        header.setAttribute('tabindex', '0');
        header.setAttribute('role', 'button');
        header.setAttribute('aria-controls', panelId);
        header.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        header.addEventListener('click', () => {
            const nowOpen = group.classList.toggle('open');
            header.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
            if (!normFilter) {
                if (nowOpen) state.expandedDepts.add(dept);
                else state.expandedDepts.delete(dept);
            }
        });
        header.addEventListener('keydown', e => {
            if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); header.click(); }
        });
        group.appendChild(header);

        const levelCourses = document.createElement('div');
        levelCourses.className = 'level-courses';
        levelCourses.id = panelId;

        courseKeys.forEach(key => {
            const meta = Object.hasOwn(state.courseMetaByKey, key) ? state.courseMetaByKey[key] : null;
            if (!meta) return;
            const sections = Object.hasOwn(state.coursesByKey, key) ? (state.coursesByKey[key] || []) : [];
            const openCount = sections.filter(s => !isClosedSection(s)).length;
            const isSelected = state.selectedCourses.has(key);
            const noOpen = state.userPrefs.openOnly && openCount === 0;
            const conflictingKey = (!isSelected && meta.normName) ? selectedByNormName.get(meta.normName) : null;

            const item = document.createElement('div');
            item.className = 'course-item'
                + (isSelected ? ' selected' : '')
                + (noOpen ? ' all-closed' : '')
                + (conflictingKey ? ' duplicate-selected' : '');
            item.dataset.courseKey = key;
            item.setAttribute('tabindex', '0');
            item.setAttribute('role', 'checkbox');
            item.setAttribute('aria-checked', isSelected ? 'true' : 'false');
            if (conflictingKey) {
                item.setAttribute('aria-disabled', 'true');
            }

            const countText = state.userPrefs.openOnly
                ? `${openCount}/${sections.length} متاحة`
                : `${sections.length} شعب`;

            let codeHtml = '';
            if (meta.codes && meta.codes.length > 1) {
                const label = `${meta.code} (+${meta.codes.length - 1})`;
                const titleAttr = `أرقام المادة المتطابقة: ${meta.codes.join(' / ')}`;
                codeHtml = `<span class="course-code" title="${esc(titleAttr)}">${esc(label)}</span>`;
            } else if (meta.code) {
                const cls = meta.hasSiblingPlan ? 'course-code course-code-dup' : 'course-code';
                const titleAttr = meta.hasSiblingPlan ? ' title="رقم مادة لخطة دراسية مختلفة"' : '';
                codeHtml = `<span class="${cls}"${titleAttr}>${esc(meta.code)}</span>`;
            }

            const creditsHtml = meta.credits > 0
                ? `<span class="course-credits">${esc(meta.credits)} س.</span>`
                : '';

            item.innerHTML = `
                <span class="custom-checkbox" aria-hidden="true"></span>
                <span class="course-info">
                    <span class="course-name">${esc(meta.name)}</span>
                    <span class="course-meta">
                        ${codeHtml}
                        ${creditsHtml}
                    </span>
                </span>
                <span class="course-sections-count">${esc(countText)}</span>`;
            item.addEventListener('click', () => toggleCourse(key));
            item.addEventListener('keydown', e => {
                if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggleCourse(key); }
            });
            levelCourses.appendChild(item);
        });

        group.appendChild(levelCourses);
        fragment.appendChild(group);
    });

    container.innerHTML = '';
    if (fragment.childElementCount === 0) {
        container.innerHTML = '<div class="course-list-placeholder">لا توجد مواد مطابقة للبحث.</div>';
        return;
    }
    container.appendChild(fragment);
    container.scrollTop = prevScrollTop;
}

function updateSelectedCountUI() {
    const count = state.selectedCourses.size;
    const credits = getTotalSelectedCredits();
    document.getElementById('selectedCountNum').textContent = count;
    const creditsNumEl = document.getElementById('selectedCreditsNum');
    if (creditsNumEl) creditsNumEl.textContent = credits;
    const creditsBadgeEl = document.getElementById('selectedCreditsBadge');
    if (creditsBadgeEl) creditsBadgeEl.textContent = `${credits} ساعة معتمدة`;
    document.getElementById('btnGenerate').disabled = state.workerBusy || count === 0 || Object.keys(state.coursesByKey).length === 0;
}

function syncAllCourseItemStates() {
    const selectedByNormName = getSelectedByNormName();
    document.querySelectorAll('.course-item').forEach(node => {
        const key = node.dataset.courseKey;
        const isSelected = state.selectedCourses.has(key);
        const normName = Object.hasOwn(state.courseMetaByKey, key)
            ? state.courseMetaByKey[key]?.normName
            : undefined;
        const isDupSelected = Boolean(!isSelected && normName && selectedByNormName.has(normName));
        node.classList.toggle('selected', isSelected);
        node.classList.toggle('duplicate-selected', isDupSelected);
        node.setAttribute('aria-checked', isSelected ? 'true' : 'false');
        if (isDupSelected) {
            node.setAttribute('aria-disabled', 'true');
        } else {
            node.removeAttribute('aria-disabled');
        }
    });
}

function toggleCourse(courseKey) {
    const willSelect = !state.selectedCourses.has(courseKey);
    if (willSelect) {
        const existingKey = findSelectedDuplicateByName(courseKey);
        if (existingKey) {
            const meta = Object.hasOwn(state.courseMetaByKey, courseKey) ? state.courseMetaByKey[courseKey] : null;
            const existingMeta = Object.hasOwn(state.courseMetaByKey, existingKey) ? state.courseMetaByKey[existingKey] : null;
            const courseName = meta?.name || courseKey;
            const existingCode = existingMeta?.code || existingKey;
            const deptNote = existingMeta?.dept && meta?.dept && existingMeta.dept !== meta.dept
                ? ` (${existingMeta.dept})`
                : '';
            showToast(`تم اختيار «${courseName}» مسبقاً برقم المادة ${existingCode}${deptNote} — أزلها أولاً لاختيار رقم مادة آخر`, 4000);
            return;
        }
        state.selectedCourses.add(courseKey);
    } else {
        state.selectedCourses.delete(courseKey);
        delete state.pinnedSections[courseKey];
        delete state.excludedSections[courseKey];
    }
    state.loadedFromHash = false;
    if (state.workerBusy) {
        stopScheduleWorker(true);
        resetResultsState();
        resetResultsToEmpty();
    } else {
        state.resultsStale = true;
        updateStaleResultsNotice();
    }
    syncAllCourseItemStates();
    updateSelectedCountUI();
    renderSelectedPanel();
    saveSelectionsToStorage();
}

function clearSelections() {
    state.loadedFromHash = false;
    stopScheduleWorker();
    state.selectedCourses.clear();
    state.pinnedSections = {};
    state.excludedSections = {};
    resetResultsState();
    updateSelectedCountUI();
    renderCourseList(document.getElementById('searchInput').value.trim());
    renderSelectedPanel();
    saveSelectionsToStorage();
    resetResultsToEmpty();
}

function renderSelectedPanel() {
    const container = document.getElementById('selectedTags');
    if (!container) return;
    if (state.selectedCourses.size === 0) {
        container.innerHTML = '<span class="selected-panel-empty">لم يتم اختيار مواد بعد</span>';
        return;
    }
    container.innerHTML = '';
    [...state.selectedCourses].forEach(key => {
        const meta = Object.hasOwn(state.courseMetaByKey, key) ? state.courseMetaByKey[key] : null;
        let label = key;
        if (meta) {
            const codeLabel = meta.codes && meta.codes.length > 1
                ? `${meta.code} +${meta.codes.length - 1}`
                : meta.code;
            label = codeLabel ? `${meta.name} (${codeLabel})` : meta.name;
        }
        const span = document.createElement('span');
        span.className = 'selected-tag';
        if (meta?.codes && meta.codes.length > 1) {
            span.title = `أرقام المادة المتطابقة: ${meta.codes.join(' / ')}`;
        }
        span.appendChild(document.createTextNode(label));

        const hasPinned = Object.hasOwn(state.pinnedSections, key) && Boolean(state.pinnedSections[key]);
        const excCount = Object.hasOwn(state.excludedSections, key) && Array.isArray(state.excludedSections[key])
            ? state.excludedSections[key].length
            : 0;
        const secs = Object.hasOwn(state.coursesByKey, key) ? state.coursesByKey[key] : null;
        const secBtn = document.createElement('button');
        secBtn.type = 'button';
        secBtn.className = 'selected-tag-sections' + (hasPinned || excCount > 0 ? ' has-rules' : '');
        secBtn.dataset.courseKey = key;
        secBtn.textContent = hasPinned ? 'شعبة مثبتة' : (excCount > 0 ? `شعب (-${excCount})` : 'شعب');
        secBtn.disabled = !(secs && secs.length > 0);
        secBtn.setAttribute('aria-label', `إدارة شعب ${label}`);
        secBtn.addEventListener('click', () => {
            openSectionsModal(key, () => {
                state.loadedFromHash = false;
                saveSelectionsToStorage();
                renderSelectedPanel();
                if (state.currentSchedules.length > 0 || state.lastConflictReason) {
                    generateSchedules();
                }
            });
        });
        span.appendChild(secBtn);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'selected-tag-remove';
        removeBtn.textContent = '×';
        removeBtn.setAttribute('aria-label', `إزالة ${label}`);
        removeBtn.addEventListener('click', () => removeCourse(key));
        span.appendChild(removeBtn);
        container.appendChild(span);
    });
}

function removeCourse(key) {
    state.loadedFromHash = false;
    state.selectedCourses.delete(key);
    delete state.pinnedSections[key];
    delete state.excludedSections[key];
    if (state.workerBusy) {
        stopScheduleWorker(true);
        resetResultsState();
        resetResultsToEmpty();
    } else {
        state.resultsStale = true;
        updateStaleResultsNotice();
    }
    updateSelectedCountUI();
    syncAllCourseItemStates();
    renderSelectedPanel();
    saveSelectionsToStorage();
}

function applySolveResult(data) {
    const {
        scoredSchedules,
        validSchedules,
        totalFound,
        wasCapped,
        stoppedEarly,
        incompatiblePairs,
        incompatiblePairTuples,
        conflictReason,
        filteredOutCourses
    } = data || {};

    state.lastSortedSchedules = scoredSchedules || (validSchedules || []).map(s => ({
        schedule: s,
        score: scoreSchedule(s, state.userPrefs.sortMode)
    }));
    state.currentSchedules = state.lastSortedSchedules.map(item => item.schedule);
    state.lastTotalFound = totalFound || state.currentSchedules.length;
    state.lastWasCapped = Boolean(wasCapped);
    state.lastStoppedEarly = Boolean(stoppedEarly);
    state.lastConflicts = incompatiblePairs || [];
    state.lastConflictTuples = incompatiblePairTuples || [];
    state.lastConflictReason = conflictReason || '';
    state.lastFilteredOutCourses = filteredOutCourses || [];
    state.currentPage = 1;
    renderResults();
}

function generateSchedules() {
    if (state.selectedCourses.size === 0) return;

    if (state.workerBusy) {
        stopScheduleWorker(true);
    }
    state.resultsStale = false;

    const resultsArea = document.getElementById('resultsArea');
    resultsArea.innerHTML = `
        <div class="loading-state">
            <div class="skeleton-container">
                <div class="skeleton-card"></div>
                <div class="skeleton-card"></div>
                <div class="skeleton-card"></div>
            </div>
            <div class="loading-text">جاري تحليل الجداول الممكنة...</div>
            <div class="loading-ai-text">محرك الجدولة يبحث عن أفضل التوافيق بدون تعارض</div>
        </div>`;

    const coursesSections = [];
    let errorCourseName = '';

    for (const courseKey of state.selectedCourses) {
        const allSecs = Object.hasOwn(state.coursesByKey, courseKey) ? state.coursesByKey[courseKey] : null;
        const meta = Object.hasOwn(state.courseMetaByKey, courseKey) ? state.courseMetaByKey[courseKey] : null;
        if (!allSecs || allSecs.length === 0) {
            errorCourseName = meta?.name || courseKey;
            break;
        }
        const sections = [];
        const seenSec = new Set();
        allSecs.forEach(s => {
            const k = getSectionId(s);
            if (!seenSec.has(k)) {
                seenSec.add(k);
                s._courseName = meta?.name || getCourseName(s);
                sections.push(s);
            }
        });
        coursesSections.push(sections);
    }

    if (errorCourseName) {
        resultsArea.innerHTML = `
            <div class="no-results" role="status" aria-live="polite">
                <div class="icon"><svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#b91c1c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg></div>
                <h3>خطأ في المادة</h3>
                <p>المادة "${esc(errorCourseName)}" ليس لها شعب مسجلة.</p>
            </div>`;
        return;
    }

    const btnGenerate = document.getElementById('btnGenerate');
    btnGenerate.disabled = true;

    const requestId = ++state.solveRequestSeq;
    const solveOptions = {
        maxSchedules: 100,
        sortMode: state.userPrefs.sortMode,
        openOnly: state.userPrefs.openOnly,
        excludedDays: state.userPrefs.excludedDays,
        minStartMinutes: state.userPrefs.minStartMinutes,
        maxEndMinutes: state.userPrefs.maxEndMinutes,
        pinnedSections: state.pinnedSections,
        excludedSections: state.excludedSections
    };
    state.workerBusy = true;

    const showWorkerError = err => {
        console.error('Worker error:', err);
        resultsArea.innerHTML = `
            <div class="no-results" role="status" aria-live="polite">
                <div class="icon"><svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#b91c1c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg></div>
                <h3>حدث خطأ أثناء المعالجة</h3>
                <p>يرجى المحاولة مجدداً.</p>
            </div>`;
        stopScheduleWorker(true);
    };

    try {
        if (!state.scheduleWorker && typeof Worker !== 'undefined') {
            state.scheduleWorker = new Worker('./worker.js?v=11');
        }
        if (state.scheduleWorker) {
            state.scheduleWorker.onmessage = function (e) {
                const payload = e.data || {};
                if (payload.requestId != null && payload.requestId !== state.solveRequestSeq) return;
                if (payload.error) {
                    showWorkerError(new Error(payload.error));
                    return;
                }
                applySolveResult(payload.result || payload);
                state.workerBusy = false;
                stopScheduleWorker(false);
            };

            state.scheduleWorker.onerror = showWorkerError;
            state.scheduleWorker.postMessage({
                requestId,
                coursesSections,
                options: solveOptions
            });
            return;
        }
    } catch (workerErr) {
        console.warn('Web Worker unavailable, falling back to main thread:', workerErr);
        state.scheduleWorker = null;
    }

    setTimeout(() => {
        if (requestId !== state.solveRequestSeq) return;
        try {
            const result = window.ScheduleCore.solveSchedules(coursesSections, solveOptions);
            applySolveResult(result);
            state.workerBusy = false;
            stopScheduleWorker(false);
        } catch (syncErr) {
            showWorkerError(syncErr);
        }
    }, 0);
}

document.addEventListener('DOMContentLoaded', () => {
    restoreSelectionsFromStorage();

    const serverSelect = document.getElementById('serverSelect');
    const degreeSelect = document.getElementById('degreeSelect');
    const subCollegeContainer = document.getElementById('subCollegeContainer');
    const subCollegeSelect = document.getElementById('subCollegeSelect');
    const btnLoadData = document.getElementById('btnLoadData');
    const sortModeSelect = document.getElementById('sortModeSelect');
    const openOnlyToggle = document.getElementById('openOnlyToggle');
    const excludedDaysGroup = document.getElementById('excludedDaysGroup');
    const minStartSelect = document.getElementById('minStartSelect');
    const maxEndSelect = document.getElementById('maxEndSelect');
    const btnShareLink = document.getElementById('btnShareLink');

    function syncControlsFromState() {
        if (state.currentServer && [...serverSelect.options].some(o => o.value === state.currentServer)) {
            serverSelect.value = state.currentServer;
        } else {
            state.currentServer = '';
            serverSelect.value = '';
        }
        if (state.currentDegree && [...degreeSelect.options].some(o => o.value === state.currentDegree)) {
            degreeSelect.value = state.currentDegree;
        } else {
            state.currentDegree = '';
            degreeSelect.value = '';
        }
        if (sortModeSelect) sortModeSelect.value = state.userPrefs.sortMode;
        if (openOnlyToggle) openOnlyToggle.checked = state.userPrefs.openOnly;
        if (minStartSelect) {
            const minStr = Number.isFinite(state.userPrefs.minStartMinutes) ? String(state.userPrefs.minStartMinutes) : '';
            if (minStr && [...minStartSelect.options].some(o => o.value === minStr)) {
                minStartSelect.value = minStr;
            } else {
                minStartSelect.value = '';
                state.userPrefs.minStartMinutes = null;
            }
        }
        if (maxEndSelect) {
            const maxStr = Number.isFinite(state.userPrefs.maxEndMinutes) ? String(state.userPrefs.maxEndMinutes) : '';
            if (maxStr && [...maxEndSelect.options].some(o => o.value === maxStr)) {
                maxEndSelect.value = maxStr;
            } else {
                maxEndSelect.value = '';
                state.userPrefs.maxEndMinutes = null;
            }
        }
        if (subCollegeSelect) {
            if (state.currentSubCollege && [...subCollegeSelect.options].some(o => o.value === state.currentSubCollege)) {
                subCollegeSelect.value = state.currentSubCollege;
            } else {
                subCollegeSelect.value = '';
            }
        }
        const excludedSet = new Set(state.userPrefs.excludedDays);
        if (excludedDaysGroup) {
            excludedDaysGroup.querySelectorAll('.day-toggle-btn').forEach(btn => {
                const day = btn.dataset.day;
                const active = excludedSet.has(day);
                btn.classList.toggle('active', active);
                btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
        }
    }

    syncControlsFromState();

    function checkDropdowns(skipPreload = false) {
        if (serverSelect.value === 'center') {
            subCollegeContainer.classList.add('visible');
            if (!skipPreload) preloadSubColleges(degreeSelect.value);
        } else {
            subCollegeContainer.classList.remove('visible');
            subCollegeSelect.value = '';
        }
        updateDegreeAvailability();
    }

    serverSelect.addEventListener('change', () => checkDropdowns(false));
    degreeSelect.addEventListener('change', () => {
        btnLoadData.disabled = !serverSelect.value || !degreeSelect.value;
        if (serverSelect.value === 'center') {
            preloadSubColleges(degreeSelect.value);
        }
    });
    checkDropdowns(Boolean(state.currentServer === 'center' && state.currentDegree));

    subCollegeSelect.addEventListener('change', () => {
        if (state.currentServer === 'center' && serverSelect.value === 'center') {
            state.loadedFromHash = false;
            state.currentSubCollege = subCollegeSelect.value;
            saveSelectionsToStorage();
            updateStats();
            renderCourseList(document.getElementById('searchInput').value.trim());
        }
    });

    btnLoadData.addEventListener('click', () => {
        state.loadedFromHash = false;
        stopScheduleWorker(true);
        const switchingSource = state.currentServer !== serverSelect.value || state.currentDegree !== degreeSelect.value;
        if (switchingSource) {
            state.currentLastUpdate = null;
            state.currentServer = serverSelect.value;
            state.currentDegree = degreeSelect.value;
            if (state.currentServer === 'center') {
                state.currentSubCollege = subCollegeSelect.value;
            } else {
                state.currentSubCollege = '';
                subCollegeSelect.value = '';
            }
            state.selectedCourses.clear();
            state.pinnedSections = {};
            state.excludedSections = {};
            resetResultsState();
            saveSelectionsToStorage();
            loadBookmarksForCurrentScope();
            renderBookmarksBar();
            updateSelectedCountUI();
            renderSelectedPanel();
            resetResultsToEmpty();
        }
        loadCSV(true);
        fetchLastUpdate(true);
    });

    function handlePrefsChange(sortOnly) {
        state.loadedFromHash = false;
        saveSelectionsToStorage();
        if (
            !sortOnly
            && Number.isFinite(state.userPrefs.minStartMinutes)
            && Number.isFinite(state.userPrefs.maxEndMinutes)
            && state.userPrefs.minStartMinutes >= state.userPrefs.maxEndMinutes
        ) {
            showToast('وقت البداية يجب أن يكون قبل وقت النهاية', 4500);
        }
        if (!sortOnly) {
            renderCourseList(document.getElementById('searchInput').value.trim());
        }
        if (state.selectedCourses.size > 0 && (state.currentSchedules.length > 0 || state.lastConflictReason)) {
            if (sortOnly && !state.resultsStale && !state.lastWasCapped && state.lastSortedSchedules.length > 0) {
                state.lastSortedSchedules = state.lastSortedSchedules.map(item => ({
                    schedule: item.schedule,
                    score: scoreSchedule(item.schedule, state.userPrefs.sortMode)
                }));
                state.lastSortedSchedules.sort((a, b) => a.score.total - b.score.total);
                state.currentSchedules = state.lastSortedSchedules.map(item => item.schedule);
                state.currentPage = 1;
                renderResults();
            } else {
                generateSchedules();
            }
        }
    }

    if (sortModeSelect) {
        sortModeSelect.addEventListener('change', () => {
            state.userPrefs.sortMode = sortModeSelect.value;
            handlePrefsChange(true);
        });
    }

    if (openOnlyToggle) {
        openOnlyToggle.addEventListener('change', () => {
            state.userPrefs.openOnly = openOnlyToggle.checked;
            handlePrefsChange(false);
        });
    }

    if (minStartSelect) {
        minStartSelect.addEventListener('change', () => {
            const val = Number.parseInt(minStartSelect.value, 10);
            state.userPrefs.minStartMinutes = Number.isFinite(val) ? val : null;
            handlePrefsChange(false);
        });
    }

    if (maxEndSelect) {
        maxEndSelect.addEventListener('change', () => {
            const val = Number.parseInt(maxEndSelect.value, 10);
            state.userPrefs.maxEndMinutes = Number.isFinite(val) ? val : null;
            handlePrefsChange(false);
        });
    }

    if (excludedDaysGroup) {
        excludedDaysGroup.addEventListener('click', e => {
            const btn = e.target.closest('.day-toggle-btn');
            if (!btn) return;
            const day = btn.dataset.day;
            const idx = state.userPrefs.excludedDays.indexOf(day);
            if (idx === -1) {
                state.userPrefs.excludedDays.push(day);
                btn.classList.add('active');
                btn.setAttribute('aria-pressed', 'true');
            } else {
                state.userPrefs.excludedDays.splice(idx, 1);
                btn.classList.remove('active');
                btn.setAttribute('aria-pressed', 'false');
            }
            handlePrefsChange(false);
        });
    }

    let searchDebounce;
    document.getElementById('searchInput').addEventListener('input', e => {
        clearTimeout(searchDebounce);
        searchDebounce = setTimeout(() => renderCourseList(e.target.value.trim()), 150);
    });

    document.getElementById('btnGenerate').addEventListener('click', generateSchedules);
    document.getElementById('btnClear').addEventListener('click', clearSelections);
    if (btnShareLink) {
        btnShareLink.addEventListener('click', copyShareUrl);
    }

    window.addEventListener('hashchange', () => {
        closeWinModal();
        stopScheduleWorker(true);
        resetResultsState();
        resetResultsToEmpty();
        resetCatalogState();
        state.currentLastUpdate = null;
        const parsed = parseStateFromHash();
        if (!parsed) {
            state.selectedCourses.clear();
            state.pinnedSections = {};
            state.excludedSections = {};
            restoreSelectionsFromStorage();
        }
        syncControlsFromState();
        checkDropdowns(Boolean(state.currentServer === 'center' && state.currentDegree));
        loadBookmarksForCurrentScope();
        renderBookmarksBar();
        updateSelectedCountUI();
        renderSelectedPanel();
        fetchLastUpdate(true);
        loadCSV(true);
        if (state.loadedFromHash && state.selectedCourses.size > 0 && (!state.currentServer || !state.currentDegree)) {
            showToast('الرابط يحتوي على مواد بدون تحديد الكلية أو الدرجة العلمية', 4500);
        }
    });

    updateSelectedCountUI();
    renderSelectedPanel();
    renderBookmarksBar();
    if (state.loadedFromHash && state.selectedCourses.size > 0 && (!state.currentServer || !state.currentDegree)) {
        showToast('الرابط يحتوي على مواد بدون تحديد الكلية أو الدرجة العلمية', 4500);
    }
    fetchLastUpdate();
    loadCSV(true);

    setInterval(fetchLastUpdate, 10 * 60 * 1000);
});
