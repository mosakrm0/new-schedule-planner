const {
    DAY_FULL,
    DAY_ORDER,
    CALENDAR_DAY_ORDER,
    normalizeAr,
    cleanCourseName,
    getCourseName,
    getCourseCode,
    buildCourseCatalog,
    getSectionMode,
    isClosedSection,
    parseMultiSlots,
    parseSectionSlots,
    mergeDayIntervals,
    scoreSchedule
} = window.ScheduleCore;

// =================== Utility: XSS-safe HTML escaping ===================
function esc(str) {
    if (str == null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// =================== Toast ===================
function getToastContainer() {
    let container = document.querySelector('.toast-container');
    if (!container) {
        container = document.createElement('div');
        container.className = 'toast-container';
        document.body.appendChild(container);
    }
    return container;
}

function showToast(msg, duration = 3000) {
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

// =================== Global State ===================
let allSections = [];
let coursesByKey = {};
let courseMetaByKey = {};
let coursesByDept = {};
let aliasKeyToCanonical = {};
let selectedCourses = new Set();
let currentPage = 1;
let currentSchedules = [];
let lastSortedSchedules = [];
let lastTotalFound = 0;
let lastWasCapped = false;
let lastStoppedEarly = false;
let lastConflicts = [];
let lastConflictTuples = [];
let lastConflictReason = '';
let lastFilteredOutCourses = [];
let scheduleWorker = null;
let solveRequestSeq = 0;
let workerBusy = false;
let csvAbortController = null;
let csvLoadSeq = 0;
let subCollegeAbortController = null;
let subCollegeLoadSeq = 0;
let resultsStale = false;
const expandedDepts = new Set();
let hasInitializedAccordion = false;
const ITEMS_PER_PAGE = 10;

let currentServer = '';
let currentDegree = '';
let currentSubCollege = '';
let availableFiles = new Set();

const VALID_SORT_MODES = new Set(['balanced', 'fewest_days', 'least_breaks', 'morning', 'afternoon']);
const VALID_DAYS = new Set(DAY_ORDER);

let userPrefs = {
    sortMode: 'balanced',
    openOnly: true,
    excludedDays: []
};

// =================== Persistence ===================
const STORAGE_KEY = 'bau_selected_courses';
const SERVER_KEY = 'bau_selected_server';
const DEGREE_KEY = 'bau_selected_degree';
const SUBCOLLEGE_KEY = 'bau_selected_subcollege';
const PREFS_KEY = 'bau_prefs';

const LEGACY_KEYS = {
    [STORAGE_KEY]: 'fet_selected_courses',
    [SERVER_KEY]: 'fet_selected_server',
    [DEGREE_KEY]: 'fet_selected_degree',
    [SUBCOLLEGE_KEY]: 'fet_selected_subcollege'
};

function readWithMigration(newKey) {
    const val = localStorage.getItem(newKey);
    if (val !== null) return val;
    const legacyKey = LEGACY_KEYS[newKey];
    if (!legacyKey) return null;
    const legacyVal = localStorage.getItem(legacyKey);
    if (legacyVal !== null) {
        try {
            localStorage.setItem(newKey, legacyVal);
            localStorage.removeItem(legacyKey);
        } catch (_) { }
    }
    return legacyVal;
}

function saveSelectionsToStorage() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify([...selectedCourses]));
        localStorage.setItem(SERVER_KEY, currentServer);
        localStorage.setItem(DEGREE_KEY, currentDegree);
        localStorage.setItem(SUBCOLLEGE_KEY, currentSubCollege);
        localStorage.setItem(PREFS_KEY, JSON.stringify(userPrefs));
    } catch (_) { }
}

function restoreSelectionsFromStorage() {
    try {
        currentServer = readWithMigration(SERVER_KEY) || '';
        currentDegree = readWithMigration(DEGREE_KEY) || '';
        currentSubCollege = readWithMigration(SUBCOLLEGE_KEY) || '';
    } catch (_) { }

    try {
        const saved = readWithMigration(STORAGE_KEY);
        if (saved) {
            const arr = JSON.parse(saved);
            if (Array.isArray(arr)) {
                arr.forEach(item => {
                    if (typeof item === 'string' && item.trim()) selectedCourses.add(item);
                });
            }
        }
    } catch (_) {
        try { localStorage.removeItem(STORAGE_KEY); } catch (_) { }
    }

    try {
        const savedPrefs = localStorage.getItem(PREFS_KEY);
        if (savedPrefs) {
            const parsed = JSON.parse(savedPrefs);
            if (parsed && typeof parsed === 'object') {
                if (typeof parsed.sortMode === 'string' && VALID_SORT_MODES.has(parsed.sortMode)) {
                    userPrefs.sortMode = parsed.sortMode;
                }
                if (typeof parsed.openOnly === 'boolean') {
                    userPrefs.openOnly = parsed.openOnly;
                }
                if (Array.isArray(parsed.excludedDays)) {
                    userPrefs.excludedDays = [...new Set(parsed.excludedDays.filter(d => VALID_DAYS.has(d)))];
                }
            }
        }
    } catch (_) {
        try { localStorage.removeItem(PREFS_KEY); } catch (_) { }
    }
}

// =================== CSV Loading & Parsing ===================
function normalizeCSVRow(row) {
    if (!row || typeof row !== 'object') return row;
    const out = {};
    for (const key of Object.keys(row)) {
        const k = (typeof key === 'string' && key.charCodeAt(0) === 0xFEFF) ? key.slice(1) : key;
        out[k] = row[key];
    }
    return out;
}

function getCourseCredits(courseKey) {
    const secs = coursesByKey[courseKey];
    if (!secs || secs.length === 0) return 0;
    const hrs = parseFloat(String(secs[0]['س.'] || '').trim());
    return Number.isFinite(hrs) ? hrs : 0;
}

function getTotalSelectedCredits() {
    let total = 0;
    selectedCourses.forEach(key => {
        total += getCourseCredits(key);
    });
    return total;
}

const subCollegeCache = {};

function populateSubCollegeOptions(sortedColleges, syncActiveState = false) {
    const subCollegeSelect = document.getElementById('subCollegeSelect');
    if (!subCollegeSelect) return;

    const preferred = subCollegeSelect.value || currentSubCollege;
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
        if (syncActiveState) currentSubCollege = preferred;
    } else {
        subCollegeSelect.value = '';
        if (syncActiveState) currentSubCollege = '';
    }
}

function populateSubColleges(rawSections) {
    const colleges = new Set();
    rawSections.forEach(s => {
        const c = String(s['الكلية'] || '').trim();
        if (c && c !== 'عام') colleges.add(c);
    });
    const sorted = [...colleges].sort((a, b) => a.localeCompare(b, 'ar'));
    if (currentDegree) {
        subCollegeCache[currentDegree] = sorted;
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

    if (subCollegeAbortController) {
        subCollegeAbortController.abort();
    }
    subCollegeAbortController = new AbortController();
    const reqSeq = ++subCollegeLoadSeq;

    const candidates = (degree === '2' || degree === '3') ? [degree] : ['3', '2'];
    for (const deg of candidates) {
        try {
            const res = await fetch(`data/center_${deg}.csv`, { signal: subCollegeAbortController.signal });
            if (reqSeq !== subCollegeLoadSeq) return;
            if (!res.ok) continue;
            let text = await res.text();
            if (reqSeq !== subCollegeLoadSeq) return;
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
            /* ignore and try next candidate */
        }
    }
}

function courseMatchesSubCollege(courseKey) {
    if (currentServer !== 'center' || !currentSubCollege) return true;
    const secs = coursesByKey[courseKey];
    if (!secs || secs.length === 0) return false;
    const normSub = normalizeAr(currentSubCollege);
    return secs.some(s => normalizeAr(s['الكلية']) === normSub || String(s['الكلية'] || '').trim() === 'عام');
}

function stopScheduleWorker(terminate = false) {
    if ((terminate || workerBusy) && scheduleWorker) {
        scheduleWorker.terminate();
        scheduleWorker = null;
    }
    workerBusy = false;
    const btnGenerate = document.getElementById('btnGenerate');
    if (btnGenerate) btnGenerate.disabled = selectedCourses.size === 0;
}

async function loadCSV(forceRevalidate) {
    const courseList = document.getElementById('courseList');
    if (!currentServer || !currentDegree) {
        courseList.innerHTML = `
            <div class="course-list-placeholder">
                يرجى تحديد الكلية والدرجة العلمية أولاً من الأعلى للبدء.
            </div>`;
        return;
    }

    if (typeof Papa === 'undefined') {
        courseList.innerHTML = `
            <div class="course-list-error">
                تعذّر تحميل مكتبة قراءة البيانات.<br>
                <span>يرجى التحقق من اتصال الإنترنت وإعادة تحميل الصفحة.</span>
            </div>`;
        return;
    }

    if (csvAbortController) {
        csvAbortController.abort();
    }
    csvAbortController = new AbortController();
    const requestSeq = ++csvLoadSeq;

    courseList.innerHTML = '<div class="sidebar-skeleton"><div class="skeleton-bar"></div><div class="skeleton-bar short"></div><div class="skeleton-bar"></div><div class="skeleton-bar short"></div><div class="skeleton-bar"></div></div>';
    try {
        const fileKey = `${currentServer}_${currentDegree}`;
        const fetchOpts = { signal: csvAbortController.signal };
        if (forceRevalidate) fetchOpts.cache = 'no-cache';

        const response = await fetch(`data/${fileKey}.csv`, fetchOpts);
        if (requestSeq !== csvLoadSeq) return;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        let text = await response.text();
        if (requestSeq !== csvLoadSeq) return;

        text = text.replace(/^\uFEFF/, '');
        const result = Papa.parse(text, { header: true, skipEmptyLines: true, dynamicTyping: false });
        const rows = (result.data || []).map(normalizeCSVRow);
        const rawSections = rows.filter(row => row['الحالة'] && String(row['الحالة']).trim() !== 'ملغاة');

        if (currentServer === 'center') {
            populateSubColleges(rawSections);
        }

        allSections = rawSections;
        allSections.forEach(section => parseSectionSlots(section));

        const catalog = buildCourseCatalog(allSections);
        coursesByKey = catalog.coursesByKey;
        courseMetaByKey = catalog.courseMetaByKey;
        coursesByDept = catalog.coursesByDept;
        aliasKeyToCanonical = catalog.aliasKeyToCanonical;

        // Migrate legacy name-only selections or collapsed alias keys from localStorage and prune invalid/duplicate-name keys
        let selectionChanged = false;
        const migrated = new Set();
        const seenNormNames = new Set();
        for (const item of selectedCourses) {
            let resolvedKey = null;
            if (coursesByKey[item]) {
                resolvedKey = item;
            } else if (aliasKeyToCanonical[item] && coursesByKey[aliasKeyToCanonical[item]]) {
                resolvedKey = aliasKeyToCanonical[item];
                selectionChanged = true;
            } else {
                selectionChanged = true;
                const cleanedItem = cleanCourseName(item);
                const normItem = normalizeAr(cleanedItem);
                const exactMatches = Object.keys(courseMetaByKey).filter(k => courseMetaByKey[k].name === cleanedItem);
                const normMatches = exactMatches.length > 0
                    ? exactMatches
                    : Object.keys(courseMetaByKey).filter(k => courseMetaByKey[k].normName === normItem);
                if (normMatches.length > 0) {
                    resolvedKey = normMatches[0];
                }
            }

            if (resolvedKey) {
                const normName = courseMetaByKey[resolvedKey]?.normName;
                if (normName && seenNormNames.has(normName)) {
                    selectionChanged = true;
                    continue;
                }
                if (normName) seenNormNames.add(normName);
                migrated.add(resolvedKey);
            }
        }
        selectedCourses = migrated;
        if (selectionChanged) {
            currentSchedules = [];
            lastSortedSchedules = [];
            lastTotalFound = 0;
            lastWasCapped = false;
            lastStoppedEarly = false;
            lastConflicts = [];
            lastConflictTuples = [];
            lastConflictReason = '';
            lastFilteredOutCourses = [];
            saveSelectionsToStorage();
            resetResultsToEmpty();
        } else if (currentSchedules.length > 0 || lastConflictReason) {
            resultsStale = true;
        }

        expandedDepts.clear();
        hasInitializedAccordion = false;

        updateStats();
        renderCourseList(document.getElementById('searchInput').value.trim());
        updateSelectedCountUI();
        renderSelectedPanel();
    } catch (err) {
        if (err && err.name === 'AbortError') return;
        console.error('Error loading CSV:', err);
        allSections = [];
        coursesByKey = {};
        courseMetaByKey = {};
        coursesByDept = {};
        aliasKeyToCanonical = {};
        const totalCoursesEl = document.getElementById('totalCoursesCount');
        const totalSectionsEl = document.getElementById('totalSectionsCount');
        const totalDeptsEl = document.getElementById('totalDeptsCount');
        if (totalCoursesEl) totalCoursesEl.textContent = '--';
        if (totalSectionsEl) totalSectionsEl.textContent = '--';
        if (totalDeptsEl) totalDeptsEl.textContent = '--';
        updateSelectedCountUI();
        renderSelectedPanel();
        courseList.innerHTML = `
            <div class="course-list-error">
                تعذّر تحميل بيانات المواد.<br>
                <span>الرجاء التحقق من توفر الدرجة العلمية لهذه الكلية والمحاولة لاحقاً.</span>
            </div>`;
    }
}

// =================== Time Formatter ===================
function formatMinutes12(mins) {
    const h24 = Math.floor(mins / 60);
    const mm = String(mins % 60).padStart(2, '0');
    const period = h24 >= 12 ? 'م' : 'ص';
    const h12 = h24 > 12 ? h24 - 12 : (h24 === 0 ? 12 : h24);
    return `${h12}:${mm} ${period}`;
}

function formatTimeSlotsHTML(section) {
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
        if (slot.raw) return `<span class="time-slot"><span class="time-range">${esc(slot.raw)}</span></span>`;
        const sortedDays = [...slot.days].sort((a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b));
        const dayLabels = sortedDays.map(d => `<span class="time-day">${esc(DAY_FULL[d] || d)}</span>`).join('');
        return `<span class="time-slot">${dayLabels}<span class="time-range">${esc(slot.start)}–${esc(slot.end)}</span></span>`;
    }).join('');
}

// =================== Stats & Metadata ===================
function updateStats() {
    const visibleKeys = Object.keys(coursesByKey).filter(courseMatchesSubCollege);
    const visibleDepts = new Set();
    let totalSections = 0;
    visibleKeys.forEach(key => {
        totalSections += (coursesByKey[key] || []).length;
        const dept = courseMetaByKey[key]?.dept;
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
        if (srv && availableFiles.size > 0 && !availableFiles.has(`${srv}_${opt.value}`)) {
            opt.disabled = true;
            opt.textContent = `${base} (غير متوفر)`;
        } else {
            opt.disabled = false;
            opt.textContent = base;
        }
    });

    const selectedOpt = degreeSelect.options[degreeSelect.selectedIndex];
    if (selectedOpt && selectedOpt.disabled) {
        degreeSelect.value = '';
        if (currentDegree) {
            currentDegree = '';
            saveSelectionsToStorage();
            loadCSV(false);
        }
    }

    if (btnLoadData) {
        btnLoadData.disabled = !serverSelect.value || !degreeSelect.value;
    }
}

let currentLastUpdate = null;

async function fetchLastUpdate(skipAutoReload = false) {
    try {
        const res = await fetch('/last-update', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.files && typeof data.files === 'object') {
            availableFiles = new Set(Object.keys(data.files));
            updateDegreeAvailability();
        }
        if (!currentServer || !currentDegree) {
            showLastUpdate(data?.lastUpdate || null);
            return;
        }
        const fileKey = `${currentServer}_${currentDegree}`;
        const fileTime = data?.files?.[fileKey] || data?.lastUpdate;

        if (fileTime) {
            if (!skipAutoReload && currentLastUpdate && currentLastUpdate !== fileTime) {
                const hadVisibleResults = currentSchedules.length > 0 || Boolean(lastConflictReason);
                await loadCSV(true);
                showToast('تم تحديث بيانات المواد تلقائياً');
                if (hadVisibleResults && selectedCourses.size > 0) {
                    resultsStale = true;
                    generateSchedules();
                }
            }
            currentLastUpdate = fileTime;
            showLastUpdate(fileTime);
        } else {
            showLastUpdate(null);
        }
    } catch (_) {
        if (!currentLastUpdate) showLastUpdate(null);
    }
}

// =================== Course List ===================
function renderCourseList(filter = '') {
    const container = document.getElementById('courseList');
    if (!currentServer || !currentDegree) return;

    const prevScrollTop = container.scrollTop;
    const normFilter = normalizeAr(filter);
    const rawFilterLower = filter.toLowerCase();

    const depts = Object.keys(coursesByDept).sort((a, b) => {
        const target = 'مشاريع التخرج';
        if (a === target && b !== target) return 1;
        if (b === target && a !== target) return -1;
        return a.localeCompare(b, 'ar');
    });

    if (!hasInitializedAccordion && depts.length > 0) {
        expandedDepts.add(depts[0]);
        hasInitializedAccordion = true;
    }

    const selectedByNormName = getSelectedByNormName();
    const fragment = document.createDocumentFragment();

    depts.forEach((dept, deptIdx) => {
        let courseKeys = (coursesByDept[dept] || []).filter(courseMatchesSubCollege);
        if (normFilter) {
            courseKeys = courseKeys.filter(key => {
                const meta = courseMetaByKey[key];
                if (!meta) return false;
                const codes = Array.isArray(meta.codes) && meta.codes.length > 0
                    ? meta.codes
                    : (meta.code ? [meta.code] : []);
                return normalizeAr(meta.name).includes(normFilter)
                    || (rawFilterLower && codes.some(c => c.toLowerCase().includes(rawFilterLower)));
            });
        }
        if (courseKeys.length === 0) return;

        const isOpen = Boolean(normFilter) || expandedDepts.has(dept);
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
                if (nowOpen) expandedDepts.add(dept);
                else expandedDepts.delete(dept);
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
            const meta = courseMetaByKey[key];
            const sections = coursesByKey[key] || [];
            const openCount = sections.filter(s => !isClosedSection(s)).length;
            const isSelected = selectedCourses.has(key);
            const noOpen = userPrefs.openOnly && openCount === 0;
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

            const countText = userPrefs.openOnly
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
            item.addEventListener('click', () => toggleCourse(item, key));
            item.addEventListener('keydown', e => {
                if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggleCourse(item, key); }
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
    const count = selectedCourses.size;
    const credits = getTotalSelectedCredits();
    document.getElementById('selectedCountNum').textContent = count;
    const creditsNumEl = document.getElementById('selectedCreditsNum');
    if (creditsNumEl) creditsNumEl.textContent = credits;
    const creditsBadgeEl = document.getElementById('selectedCreditsBadge');
    if (creditsBadgeEl) creditsBadgeEl.textContent = `${credits} ساعة معتمدة`;
    document.getElementById('btnGenerate').disabled = workerBusy || count === 0;
}

function getSelectedByNormName() {
    const map = new Map();
    selectedCourses.forEach(key => {
        const normName = courseMetaByKey[key]?.normName;
        if (normName && !map.has(normName)) {
            map.set(normName, key);
        }
    });
    return map;
}

function findSelectedDuplicateByName(courseKey) {
    const targetNorm = courseMetaByKey[courseKey]?.normName;
    if (!targetNorm) return null;
    for (const existingKey of selectedCourses) {
        if (existingKey === courseKey) continue;
        if (courseMetaByKey[existingKey]?.normName === targetNorm) {
            return existingKey;
        }
    }
    return null;
}

function syncAllCourseItemStates() {
    const selectedByNormName = getSelectedByNormName();
    document.querySelectorAll('.course-item').forEach(node => {
        const key = node.dataset.courseKey;
        const isSelected = selectedCourses.has(key);
        const normName = courseMetaByKey[key]?.normName;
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

function toggleCourse(el, courseKey) {
    const willSelect = !selectedCourses.has(courseKey);
    if (willSelect) {
        const existingKey = findSelectedDuplicateByName(courseKey);
        if (existingKey) {
            const meta = courseMetaByKey[courseKey];
            const existingMeta = courseMetaByKey[existingKey];
            const courseName = meta?.name || courseKey;
            const existingCode = existingMeta?.code || existingKey;
            const deptNote = existingMeta?.dept && meta?.dept && existingMeta.dept !== meta.dept
                ? ` (${existingMeta.dept})`
                : '';
            showToast(`تم اختيار «${courseName}» مسبقاً برقم المادة ${existingCode}${deptNote} — أزلها أولاً لاختيار رقم مادة آخر`, 4000);
            return;
        }
        selectedCourses.add(courseKey);
    } else {
        selectedCourses.delete(courseKey);
    }
    if (workerBusy) {
        solveRequestSeq++;
        stopScheduleWorker(true);
    }
    resultsStale = true;
    syncAllCourseItemStates();
    updateSelectedCountUI();
    renderSelectedPanel();
    saveSelectionsToStorage();
}

function resetResultsToEmpty() {
    resultsStale = false;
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

function clearSelections() {
    stopScheduleWorker();
    selectedCourses.clear();
    currentSchedules = [];
    lastSortedSchedules = [];
    lastTotalFound = 0;
    lastWasCapped = false;
    lastStoppedEarly = false;
    lastConflicts = [];
    lastConflictTuples = [];
    lastConflictReason = '';
    lastFilteredOutCourses = [];
    updateSelectedCountUI();
    renderCourseList(document.getElementById('searchInput').value.trim());
    renderSelectedPanel();
    saveSelectionsToStorage();
    resetResultsToEmpty();
}

// =================== Selected Courses Panel ===================
function renderSelectedPanel() {
    const container = document.getElementById('selectedTags');
    if (!container) return;
    if (selectedCourses.size === 0) {
        container.innerHTML = '<span class="selected-panel-empty">لم يتم اختيار مواد بعد</span>';
        return;
    }
    container.innerHTML = '';
    [...selectedCourses].forEach(key => {
        const meta = courseMetaByKey[key];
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
    selectedCourses.delete(key);
    if (workerBusy) {
        solveRequestSeq++;
        stopScheduleWorker(true);
    }
    resultsStale = true;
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

    lastSortedSchedules = scoredSchedules || (validSchedules || []).map(s => ({
        schedule: s,
        score: scoreSchedule(s, userPrefs.sortMode)
    }));
    currentSchedules = lastSortedSchedules.map(item => item.schedule);
    lastTotalFound = totalFound || currentSchedules.length;
    lastWasCapped = Boolean(wasCapped);
    lastStoppedEarly = Boolean(stoppedEarly);
    lastConflicts = incompatiblePairs || [];
    lastConflictTuples = incompatiblePairTuples || [];
    lastConflictReason = conflictReason || '';
    lastFilteredOutCourses = filteredOutCourses || [];
    currentPage = 1;
    renderResults();
}

// =================== Schedule Generation (Web Worker) ===================
function generateSchedules() {
    if (selectedCourses.size === 0) return;

    if (workerBusy) {
        stopScheduleWorker(true);
    }
    resultsStale = false;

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

    function norm(v) { return v == null ? '' : String(v).replace(/\s+/g, ' ').trim(); }
    function getSectionKey(s) {
        return [norm(s['اسم المادة']), norm(s['ش.']), norm(s['رقم المادة']), norm(s['الاوقات'])].join('|');
    }

    const coursesSections = [];
    let errorCourseName = '';

    for (const courseKey of selectedCourses) {
        const allSecs = coursesByKey[courseKey];
        const meta = courseMetaByKey[courseKey];
        if (!allSecs || allSecs.length === 0) {
            errorCourseName = meta?.name || courseKey;
            break;
        }
        const sections = [];
        const seenSec = new Set();
        allSecs.forEach(s => {
            const k = getSectionKey(s);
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
            <div class="no-results">
                <div class="icon"><svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#b91c1c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg></div>
                <h3>خطأ في المادة</h3>
                <p>المادة "${esc(errorCourseName)}" ليس لها شعب مسجلة.</p>
            </div>`;
        return;
    }

    const btnGenerate = document.getElementById('btnGenerate');
    btnGenerate.disabled = true;

    const requestId = ++solveRequestSeq;
    const solveOptions = {
        maxSchedules: 100,
        sortMode: userPrefs.sortMode,
        openOnly: userPrefs.openOnly,
        excludedDays: userPrefs.excludedDays
    };
    workerBusy = true;

    const showWorkerError = err => {
        console.error('Worker error:', err);
        resultsArea.innerHTML = `
            <div class="no-results">
                <div class="icon"><svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#b91c1c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg></div>
                <h3>حدث خطأ أثناء المعالجة</h3>
                <p>يرجى المحاولة مجدداً.</p>
            </div>`;
        stopScheduleWorker(true);
    };

    try {
        if (!scheduleWorker && typeof Worker !== 'undefined') {
            scheduleWorker = new Worker('./worker.js?v=7');
        }
        if (scheduleWorker) {
            scheduleWorker.onmessage = function (e) {
                const payload = e.data || {};
                if (payload.requestId != null && payload.requestId !== solveRequestSeq) return;
                if (payload.error) {
                    showWorkerError(new Error(payload.error));
                    return;
                }
                applySolveResult(payload.result || payload);
                workerBusy = false;
                stopScheduleWorker(false);
            };

            scheduleWorker.onerror = showWorkerError;
            scheduleWorker.postMessage({
                requestId,
                coursesSections,
                options: solveOptions
            });
            return;
        }
    } catch (workerErr) {
        console.warn('Web Worker unavailable, falling back to main thread:', workerErr);
        scheduleWorker = null;
    }

    setTimeout(() => {
        if (requestId !== solveRequestSeq) return;
        try {
            const result = window.ScheduleCore.solveSchedules(coursesSections, solveOptions);
            applySolveResult(result);
            workerBusy = false;
            stopScheduleWorker(false);
        } catch (syncErr) {
            showWorkerError(syncErr);
        }
    }, 0);
}

// =================== Formatters ===================
function formatLecturers(raw) {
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

function formatRooms(raw) {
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

function getScheduleCredits(schedule) {
    return schedule.reduce((sum, s) => {
        const hrs = parseFloat(String(s['س.'] || '').trim());
        return sum + (Number.isFinite(hrs) ? hrs : 0);
    }, 0);
}

// =================== Render Results ===================
function renderResults() {
    const resultsArea = document.getElementById('resultsArea');
    if (currentSchedules.length === 0) {
        let conflictHtml = '';
        let headline = 'يوجد تعارض إجباري في الأوقات بين المواد المختارة.';

        if (lastConflictReason === 'filtered_out' && lastFilteredOutCourses.length > 0) {
            headline = 'بعض المواد المختارة لا تحتوي على شعب مطابقة للفلاتر الحالية.';
            conflictHtml = `
                <div class="conflict-details">
                    <h4>مواد استُبعدت بسبب الفلاتر (الشعب المتاحة فقط / استثناء الأيام):</h4>
                    <ul>
                        ${lastFilteredOutCourses.map(name => `<li>• <strong>${esc(name)}</strong></li>`).join('')}
                    </ul>
                    <p class="conflict-hint">* جرّب إلغاء تفعيل "الشعب المتاحة فقط" أو تقليل الأيام المستثناة.</p>
                </div>`;
        } else if (lastConflictTuples.length > 0 || (lastConflicts && lastConflicts.length > 0)) {
            const pairs = lastConflictTuples.length > 0
                ? lastConflictTuples
                : lastConflicts.map(pair => pair.split(' | '));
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
        } else if (lastConflictReason === 'timeout') {
            headline = 'استغرق البحث وقتاً أطول من الحد المسموح دون العثور على جدول متوافق.';
            conflictHtml = `
                <div class="conflict-details">
                    <h4>تعذّر إكمال البحث ضمن المهلة الزمنية:</h4>
                    <p class="conflict-hint">* عدد التوليفات كبير جداً أو متعارض؛ جرّب تقليل عدد المواد أو تفعيل "الشعب المتاحة فقط".</p>
                </div>`;
        } else if (lastConflictReason === 'multi_way') {
            headline = 'لا يوجد تعارض ثنائي مباشر، لكن 3 مواد أو أكثر تتقاطع معاً في جميع التوليفات الممكنة.';
            conflictHtml = `
                <div class="conflict-details">
                    <h4>تعارض مركّب بين عدة مواد:</h4>
                    <p class="conflict-hint">* كل مادتين يمكن أخذهما معاً بشكل منفرد، ولكن عند جمع كل المواد المختارة لا تتوفر أوقات خالية من التعارض. جرّب إزالة إحدى المواد أو تغيير الفلاتر.</p>
                </div>`;
        }

        resultsArea.innerHTML = `
            <div class="no-results">
                <div class="icon"><svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#9a6700" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div>
                <h3>لا يوجد جداول متاحة</h3>
                <p>${esc(headline)}</p>
                ${conflictHtml}
            </div>`;
        return;
    }

    const scored = lastSortedSchedules;
    const totalPages = Math.ceil(scored.length / ITEMS_PER_PAGE);
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    const end = Math.min(start + ITEMS_PER_PAGE, scored.length);
    const pageSchedules = scored.slice(start, end);

    const wrapper = document.createElement('div');

    const header = document.createElement('div');
    header.className = 'results-header';
    const plusSuffix = lastStoppedEarly ? '+' : '';
    const countText = lastWasCapped
        ? `عرض أفضل <strong>${scored.length}</strong> من أصل <strong>${lastTotalFound}${plusSuffix}</strong> جدول`
        : `تم العثور على <strong>${scored.length}</strong> جدول`;
    header.innerHTML = `
        <h2 class="results-title">الجداول المقترحة</h2>
        <div class="results-count">${countText}</div>`;
    wrapper.appendChild(header);

    if (lastWasCapped) {
        const capWarn = document.createElement('div');
        capWarn.className = 'cap-warning';
        capWarn.textContent = `عدد التوليفات الممكنة كبير (${lastTotalFound}${plusSuffix}) — يتم عرض أفضل ${scored.length} جدول حسب معيار الترتيب المختار.`;
        wrapper.appendChild(capWarn);
    }

    pageSchedules.forEach(({ schedule, score }, idx) => {
        const globalRank = start + idx + 1;
        const breakHours = Math.floor(score.breaks / 60);
        const breakMins = score.breaks % 60;
        const breakLabel = score.breaks === 0 ? 'بدون بريكات'
            : breakHours > 0 ? `${breakHours}س ${breakMins}د` : `${breakMins}د`;
        const totalCredits = getScheduleCredits(schedule);
        const isTop = globalRank <= 3;
        const isInitiallyOpen = idx === 0;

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
            <button type="button" class="btn-calendar" data-rank="${globalRank}" aria-expanded="false" aria-controls="calendar-${globalRank}">تقويم</button>
            <button type="button" class="btn-export" data-rank="${globalRank}">تصدير</button>`;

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
            const meta = section._courseKey ? courseMetaByKey[section._courseKey] : null;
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
        prevBtn.disabled = currentPage === 1;
        prevBtn.addEventListener('click', () => goToPage(currentPage - 1));
        pagination.appendChild(prevBtn);

        let lastWasDots = false;
        for (let p = 1; p <= totalPages; p++) {
            if (totalPages <= 7 || p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1) {
                lastWasDots = false;
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'page-btn' + (p === currentPage ? ' active' : '');
                if (p === currentPage) btn.setAttribute('aria-current', 'page');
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
        nextBtn.disabled = currentPage === totalPages;
        nextBtn.addEventListener('click', () => goToPage(currentPage + 1));
        pagination.appendChild(nextBtn);
        wrapper.appendChild(pagination);
    }

    resultsArea.innerHTML = '';
    resultsArea.appendChild(wrapper);
}

function goToPage(page) {
    const totalPages = Math.ceil(lastSortedSchedules.length / ITEMS_PER_PAGE);
    if (page < 1 || page > totalPages) return;
    currentPage = page;
    renderResults();
    document.getElementById('resultsArea').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// =================== Calendar View ===================
const SLOT_START = 8 * 60;
const SLOT_END = 20 * 60;
const SLOT_SIZE = 30;
const COLORS = ['#0b7a41', '#1d4ed8', '#7e22ce', '#c2410c', '#0e7490', '#4d7c0f', '#be185d', '#854d0e'];

function toggleCalendar(btn, schedule, rank) {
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

function renderCalendar(panel, schedule) {
    let minStart = SLOT_START;
    let maxEnd = SLOT_END;
    let hasFriday = false;

    schedule.forEach(section => {
        (section._parsedSlots || []).forEach(slot => {
            if (slot.start > 0 && slot.start < minStart) minStart = slot.start;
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

// =================== Export Schedule ===================
async function exportSchedule(cardElement, rank, btnElement) {
    if (typeof html2canvas === 'undefined') {
        showToast('تعذّر تحميل مكتبة التصدير — يرجى التحقق من اتصال الإنترنت وإعادة تحميل الصفحة.', 4000);
        return;
    }

    const isMobile = window.innerWidth <= 760;

    try {
        btnElement.textContent = 'جاري التصدير...';
        btnElement.disabled = true;
        cardElement.dataset.exportTarget = '1';

        const canvas = await html2canvas(cardElement, {
            scale: window.devicePixelRatio > 1 ? 2 : 1.5,
            useCORS: true,
            backgroundColor: '#fffcec',
            windowWidth: isMobile ? 1024 : document.documentElement.offsetWidth,
            width: isMobile ? 1024 : undefined,
            onclone(clonedDoc) {
                const clonedCard = clonedDoc.querySelector('[data-export-target="1"]');
                if (!clonedCard) return;
                clonedCard.classList.add('open');
                const clonedScroll = clonedCard.querySelector('.calendar-scroll-wrap');
                if (clonedScroll) clonedScroll.style.overflowX = 'visible';
                if (isMobile) {
                    clonedCard.style.width = '1024px';
                    clonedCard.style.maxWidth = '1024px';
                }
            }
        });

        await new Promise((resolve, reject) => {
            if (typeof canvas.toBlob === 'function') {
                canvas.toBlob(blob => {
                    if (!blob) {
                        reject(new Error('Failed to generate PNG blob'));
                        return;
                    }
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `schedule_${rank}.png`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    resolve();
                }, 'image/png');
            } else {
                const a = document.createElement('a');
                a.href = canvas.toDataURL('image/png');
                a.download = `schedule_${rank}.png`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                resolve();
            }
        });

        showToast(`تم تصدير الجدول رقم ${rank} كصورة بنجاح`);
    } catch (err) {
        console.error('Error exporting image:', err);
        showToast('حدث خطأ أثناء تصدير الصورة');
    } finally {
        delete cardElement.dataset.exportTarget;
        btnElement.textContent = 'تصدير';
        btnElement.disabled = false;
    }
}

// =================== Event Listeners ===================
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

    if (currentServer && [...serverSelect.options].some(o => o.value === currentServer)) {
        serverSelect.value = currentServer;
    } else {
        currentServer = '';
    }
    if (currentDegree && [...degreeSelect.options].some(o => o.value === currentDegree)) {
        degreeSelect.value = currentDegree;
    } else {
        currentDegree = '';
    }
    if (sortModeSelect) sortModeSelect.value = userPrefs.sortMode;
    if (openOnlyToggle) openOnlyToggle.checked = userPrefs.openOnly;

    const excludedSet = new Set(userPrefs.excludedDays);
    if (excludedDaysGroup) {
        excludedDaysGroup.querySelectorAll('.day-toggle-btn').forEach(btn => {
            const day = btn.dataset.day;
            const active = excludedSet.has(day);
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    }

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
    checkDropdowns(Boolean(currentServer === 'center' && currentDegree));

    subCollegeSelect.addEventListener('change', () => {
        if (currentServer === 'center' && serverSelect.value === 'center') {
            currentSubCollege = subCollegeSelect.value;
            saveSelectionsToStorage();
            updateStats();
            renderCourseList(document.getElementById('searchInput').value.trim());
        }
    });

    btnLoadData.addEventListener('click', () => {
        const switchingSource = currentServer !== serverSelect.value || currentDegree !== degreeSelect.value;
        if (switchingSource) {
            stopScheduleWorker();
            currentLastUpdate = null;
            currentServer = serverSelect.value;
            currentDegree = degreeSelect.value;
            if (currentServer === 'center') {
                currentSubCollege = subCollegeSelect.value;
            } else {
                currentSubCollege = '';
                subCollegeSelect.value = '';
            }
            selectedCourses.clear();
            currentSchedules = [];
            lastSortedSchedules = [];
            lastTotalFound = 0;
            lastWasCapped = false;
            lastStoppedEarly = false;
            lastConflicts = [];
            lastConflictTuples = [];
            lastConflictReason = '';
            lastFilteredOutCourses = [];
            saveSelectionsToStorage();
            updateSelectedCountUI();
            renderSelectedPanel();
            resetResultsToEmpty();
        }
        loadCSV(true);
        fetchLastUpdate(true);
    });

    function handlePrefsChange(sortOnly) {
        saveSelectionsToStorage();
        if (!sortOnly) {
            renderCourseList(document.getElementById('searchInput').value.trim());
        }
        if (selectedCourses.size > 0 && (currentSchedules.length > 0 || lastConflictReason)) {
            if (sortOnly && !resultsStale && !lastWasCapped && lastSortedSchedules.length > 0) {
                lastSortedSchedules = lastSortedSchedules.map(item => ({
                    schedule: item.schedule,
                    score: scoreSchedule(item.schedule, userPrefs.sortMode)
                }));
                lastSortedSchedules.sort((a, b) => a.score.total - b.score.total);
                currentSchedules = lastSortedSchedules.map(item => item.schedule);
                currentPage = 1;
                renderResults();
            } else {
                generateSchedules();
            }
        }
    }

    if (sortModeSelect) {
        sortModeSelect.addEventListener('change', () => {
            userPrefs.sortMode = sortModeSelect.value;
            handlePrefsChange(true);
        });
    }

    if (openOnlyToggle) {
        openOnlyToggle.addEventListener('change', () => {
            userPrefs.openOnly = openOnlyToggle.checked;
            handlePrefsChange(false);
        });
    }

    if (excludedDaysGroup) {
        excludedDaysGroup.addEventListener('click', e => {
            const btn = e.target.closest('.day-toggle-btn');
            if (!btn) return;
            const day = btn.dataset.day;
            const idx = userPrefs.excludedDays.indexOf(day);
            if (idx === -1) {
                userPrefs.excludedDays.push(day);
                btn.classList.add('active');
                btn.setAttribute('aria-pressed', 'true');
            } else {
                userPrefs.excludedDays.splice(idx, 1);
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

    fetchLastUpdate();
    loadCSV(true);

    setInterval(fetchLastUpdate, 10 * 60 * 1000);
});
