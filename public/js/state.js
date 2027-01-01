import { showToast } from './utils.js';

const { DAY_ORDER } = window.ScheduleCore;

export const VALID_SORT_MODES = new Set(['balanced', 'fewest_days', 'least_breaks', 'morning', 'afternoon']);
export const VALID_DAYS = new Set(DAY_ORDER);
export const ITEMS_PER_PAGE = 10;

export const STORAGE_KEY = 'bau_selected_courses';
export const SERVER_KEY = 'bau_selected_server';
export const DEGREE_KEY = 'bau_selected_degree';
export const SUBCOLLEGE_KEY = 'bau_selected_subcollege';
export const PREFS_KEY = 'bau_prefs';
export const SECTION_RULES_KEY = 'bau_section_rules';
export const BOOKMARKS_KEY = 'bau_saved_schedules';

const LEGACY_KEYS = {
    [STORAGE_KEY]: 'fet_selected_courses',
    [SERVER_KEY]: 'fet_selected_server',
    [DEGREE_KEY]: 'fet_selected_degree',
    [SUBCOLLEGE_KEY]: 'fet_selected_subcollege'
};

export const state = {
    allSections: [],
    coursesByKey: {},
    courseMetaByKey: {},
    coursesByDept: {},
    aliasKeyToCanonical: {},
    selectedCourses: new Set(),
    pinnedSections: {},
    excludedSections: {},
    savedSchedules: [],
    currentPage: 1,
    currentSchedules: [],
    lastSortedSchedules: [],
    lastTotalFound: 0,
    lastWasCapped: false,
    lastStoppedEarly: false,
    lastConflicts: [],
    lastConflictTuples: [],
    lastConflictReason: '',
    lastFilteredOutCourses: [],
    scheduleWorker: null,
    solveRequestSeq: 0,
    workerBusy: false,
    csvAbortController: null,
    csvLoadSeq: 0,
    subCollegeAbortController: null,
    subCollegeLoadSeq: 0,
    lastUpdateAbortController: null,
    lastUpdateSeq: 0,
    resultsStale: false,
    expandedDepts: new Set(),
    hasInitializedAccordion: false,
    currentServer: '',
    currentDegree: '',
    currentSubCollege: '',
    availableFiles: new Set(),
    currentLastUpdate: null,
    loadedFromHash: false,
    userPrefs: {
        sortMode: 'balanced',
        openOnly: true,
        excludedDays: [],
        minStartMinutes: null,
        maxEndMinutes: null
    }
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

export function getBookmarkStorageScope() {
    if (!state.currentServer || !state.currentDegree) return '';
    return `${state.currentServer}_${state.currentDegree}`;
}

export function loadBookmarksForCurrentScope() {
    const scope = getBookmarkStorageScope();
    if (!scope) {
        state.savedSchedules = [];
        return;
    }
    try {
        const raw = localStorage.getItem(BOOKMARKS_KEY);
        if (!raw) {
            state.savedSchedules = [];
            return;
        }
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            state.savedSchedules = [];
            return;
        }
        const list = Object.hasOwn(parsed, scope) ? parsed[scope] : null;
        if (!Array.isArray(list)) {
            state.savedSchedules = [];
            return;
        }
        state.savedSchedules = list
            .filter(item => item
                && typeof item === 'object'
                && !Array.isArray(item)
                && typeof item.fingerprint === 'string'
                && item.fingerprint.trim().length > 0)
            .map(item => ({
                ...item,
                credits: Number.isFinite(Number(item?.credits)) ? Number(item.credits) : 0,
                score: {
                    days: Number.isFinite(Number(item?.score?.days)) ? Number(item.score.days) : 0,
                    breaks: Number.isFinite(Number(item?.score?.breaks)) ? Number(item.score.breaks) : 0,
                    earliest: Number.isFinite(Number(item?.score?.earliest)) ? Number(item.score.earliest) : 0,
                    latest: Number.isFinite(Number(item?.score?.latest)) ? Number(item.score.latest) : 0
                },
                sections: Array.isArray(item.sections)
                    ? item.sections.filter(s => s && typeof s === 'object' && !Array.isArray(s))
                    : []
            }));
    } catch (_) {
        state.savedSchedules = [];
    }
}

let lastStorageWarningAt = 0;

function notifyStorageWriteError(err) {
    console.warn('localStorage write failed:', err);
    const now = Date.now();
    if (now - lastStorageWarningAt > 10000) {
        lastStorageWarningAt = now;
        showToast('تعذّر حفظ التغييرات محلياً (قد تكون مساحة التخزين ممتلئة أو التصفح الخاص مفعّلاً)', 4000);
    }
}

export function saveBookmarksForCurrentScope() {
    const scope = getBookmarkStorageScope();
    if (!scope) return true;
    let all = {};
    try {
        const raw = localStorage.getItem(BOOKMARKS_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                all = parsed;
            }
        }
    } catch (_) {
        all = {};
    }
    try {
        all[scope] = state.savedSchedules;
        localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(all));
        return true;
    } catch (err) {
        notifyStorageWriteError(err);
        return false;
    }
}

export function saveSelectionsToStorage() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify([...state.selectedCourses]));
        localStorage.setItem(SERVER_KEY, state.currentServer);
        localStorage.setItem(DEGREE_KEY, state.currentDegree);
        localStorage.setItem(SUBCOLLEGE_KEY, state.currentSubCollege);
        localStorage.setItem(PREFS_KEY, JSON.stringify(state.userPrefs));
        localStorage.setItem(SECTION_RULES_KEY, JSON.stringify({
            pinned: state.pinnedSections,
            excluded: state.excludedSections
        }));
        return true;
    } catch (err) {
        notifyStorageWriteError(err);
        return false;
    }
}

function clampMinutes(val) {
    return Number.isFinite(val) && val >= 0 && val <= 1440 ? val : null;
}

const FORBIDDEN_KEYS = new Set([
    '__proto__',
    'constructor',
    'prototype',
    'hasOwnProperty',
    'toString',
    'valueOf',
    'isPrototypeOf'
]);

function createDefaultPrefs() {
    return {
        sortMode: 'balanced',
        openOnly: true,
        excludedDays: [],
        minStartMinutes: null,
        maxEndMinutes: null
    };
}

function sanitizePinnedSections(obj) {
    const out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    for (const key of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        const val = obj[key];
        if (typeof val === 'string' && val.length > 0) {
            out[key] = val;
        }
    }
    return out;
}

function sanitizeExcludedSections(obj) {
    const out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    for (const key of Object.keys(obj)) {
        if (FORBIDDEN_KEYS.has(key)) continue;
        const val = obj[key];
        if (Array.isArray(val)) {
            const cleaned = [...new Set(val.filter(item => typeof item === 'string' && item.length > 0))];
            if (cleaned.length > 0) out[key] = cleaned;
        }
    }
    return out;
}

export function parseStateFromHash() {
    const hash = window.location.hash || '';
    if (!hash.startsWith('#') || hash.length <= 1) {
        state.loadedFromHash = false;
        return false;
    }
    const params = new URLSearchParams(hash.slice(1));
    if (!params.has('s') && !params.has('c')) {
        state.loadedFromHash = false;
        return false;
    }

    state.loadedFromHash = true;
    state.currentServer = '';
    state.currentDegree = '';
    state.currentSubCollege = '';
    state.selectedCourses.clear();
    state.pinnedSections = {};
    state.excludedSections = {};
    state.userPrefs = createDefaultPrefs();

    if (params.has('s')) state.currentServer = (params.get('s') || '').trim();
    if (params.has('d')) state.currentDegree = (params.get('d') || '').trim();
    if (params.has('sc')) state.currentSubCollege = (params.get('sc') || '').trim();

    if (params.has('c')) {
        state.selectedCourses.clear();
        const rawCourses = (params.get('c') || '').split(',').map(s => s.trim()).filter(Boolean);
        rawCourses.forEach(c => {
            if (!FORBIDDEN_KEYS.has(c)) state.selectedCourses.add(c);
        });
    }

    if (params.has('sm')) {
        const sm = (params.get('sm') || '').trim();
        if (VALID_SORT_MODES.has(sm)) state.userPrefs.sortMode = sm;
    }
    if (params.has('oo')) {
        state.userPrefs.openOnly = (params.get('oo') || '').trim() !== '0';
    }
    if (params.has('ed')) {
        const ed = (params.get('ed') || '').split(',').map(d => d.trim()).filter(d => VALID_DAYS.has(d));
        state.userPrefs.excludedDays = [...new Set(ed)];
    }
    if (params.has('min')) {
        const rawMin = (params.get('min') || '').trim();
        if (/^\d+$/.test(rawMin)) {
            const minVal = Number.parseInt(rawMin, 10);
            state.userPrefs.minStartMinutes = clampMinutes(minVal);
        }
    }
    if (params.has('max')) {
        const rawMax = (params.get('max') || '').trim();
        if (/^\d+$/.test(rawMax)) {
            const maxVal = Number.parseInt(rawMax, 10);
            state.userPrefs.maxEndMinutes = clampMinutes(maxVal);
        }
    }
    if (params.has('pin')) {
        try {
            const p = JSON.parse(params.get('pin'));
            if (p && typeof p === 'object' && !Array.isArray(p)) state.pinnedSections = sanitizePinnedSections(p);
        } catch (_) { }
    }
    if (params.has('exc')) {
        try {
            const e = JSON.parse(params.get('exc'));
            if (e && typeof e === 'object' && !Array.isArray(e)) state.excludedSections = sanitizeExcludedSections(e);
        } catch (_) { }
    }
    return true;
}

export function encodeStateToHash() {
    const params = new URLSearchParams();
    if (state.currentServer) params.set('s', state.currentServer);
    if (state.currentDegree) params.set('d', state.currentDegree);
    if (state.currentSubCollege) params.set('sc', state.currentSubCollege);
    if (state.selectedCourses.size > 0) params.set('c', [...state.selectedCourses].join(','));
    if (state.userPrefs.sortMode !== 'balanced') params.set('sm', state.userPrefs.sortMode);
    if (!state.userPrefs.openOnly) params.set('oo', '0');
    if (state.userPrefs.excludedDays.length > 0) params.set('ed', state.userPrefs.excludedDays.join(','));
    if (Number.isFinite(state.userPrefs.minStartMinutes)) params.set('min', String(state.userPrefs.minStartMinutes));
    if (Number.isFinite(state.userPrefs.maxEndMinutes)) params.set('max', String(state.userPrefs.maxEndMinutes));
    if (Object.keys(state.pinnedSections).length > 0) params.set('pin', JSON.stringify(state.pinnedSections));
    if (Object.keys(state.excludedSections).length > 0) params.set('exc', JSON.stringify(state.excludedSections));
    const str = params.toString();
    return str ? `#${str}` : '';
}

export async function copyShareUrl() {
    const hash = encodeStateToHash();
    const url = `${window.location.origin}${window.location.pathname}${hash}`;
    try {
        window.history.replaceState(null, '', hash || window.location.pathname);
    } catch (_) { }

    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(url);
            showToast('تم نسخ رابط الجدول بنجاح');
            return;
        }
    } catch (_) { }

    const ta = document.createElement('textarea');
    ta.value = url;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
        document.execCommand('copy');
        showToast('تم نسخ رابط الجدول بنجاح');
    } catch (_) {
        showToast('تعذّر نسخ الرابط تلقائياً');
    } finally {
        ta.remove();
    }
}

export function restoreSelectionsFromStorage() {
    try {
        state.currentServer = readWithMigration(SERVER_KEY) || '';
        state.currentDegree = readWithMigration(DEGREE_KEY) || '';
        state.currentSubCollege = readWithMigration(SUBCOLLEGE_KEY) || '';
    } catch (_) { }

    try {
        const saved = readWithMigration(STORAGE_KEY);
        if (saved) {
            const arr = JSON.parse(saved);
            if (Array.isArray(arr)) {
                arr.forEach(item => {
                    if (typeof item === 'string') {
                        const trimmed = item.trim();
                        if (trimmed && !FORBIDDEN_KEYS.has(trimmed)) {
                            state.selectedCourses.add(trimmed);
                        }
                    }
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
                    state.userPrefs.sortMode = parsed.sortMode;
                }
                if (typeof parsed.openOnly === 'boolean') {
                    state.userPrefs.openOnly = parsed.openOnly;
                }
                if (Array.isArray(parsed.excludedDays)) {
                    state.userPrefs.excludedDays = [...new Set(parsed.excludedDays.filter(d => VALID_DAYS.has(d)))];
                }
                if (Number.isFinite(parsed.minStartMinutes)) {
                    state.userPrefs.minStartMinutes = clampMinutes(parsed.minStartMinutes);
                }
                if (Number.isFinite(parsed.maxEndMinutes)) {
                    state.userPrefs.maxEndMinutes = clampMinutes(parsed.maxEndMinutes);
                }
            }
        }
    } catch (_) {
        try { localStorage.removeItem(PREFS_KEY); } catch (_) { }
    }

    try {
        const rawRules = localStorage.getItem(SECTION_RULES_KEY);
        if (rawRules) {
            const parsed = JSON.parse(rawRules);
            if (parsed && typeof parsed === 'object') {
                if (parsed.pinned && typeof parsed.pinned === 'object') state.pinnedSections = sanitizePinnedSections(parsed.pinned);
                if (parsed.excluded && typeof parsed.excluded === 'object') state.excludedSections = sanitizeExcludedSections(parsed.excluded);
            }
        }
    } catch (_) {
        try { localStorage.removeItem(SECTION_RULES_KEY); } catch (_) { }
    }

    state.loadedFromHash = false;
    parseStateFromHash();
    loadBookmarksForCurrentScope();
}
