const JSON5 = require('json5');
const { normalizeAr } = require('../public/schedule-core');
const { STALE_DATA_MS } = require('./config');

const TABLE_COLS = ['رقم المادة', 'اسم المادة', 'س.', 'ش.', 'الاوقات', 'المحاضرين', 'القاعات', 'الحالة', 'ملاحظات'];
const HEADERS = ['الكلية', 'القسم', ...TABLE_COLS, 'نمط الاوقات'];
// Exact department names to exclude (administrative dept and non-prefixed basic sciences dept)
const EXCLUDED_DEPTS = ['القبول والتسجيل', 'العلوم الهندسية الاساسية'];
const SKIP_COLLEGES = ['كلية الدراسات العليا', 'كليات وجامعات اخرى'];
const STATUS_DESC = ['', 'متاحة', 'ملغاة', 'مغلقة'];
const PROJECT_NAMES = ['مشروع التخرج', 'مشروع 1', 'مشروع 2', 'مشروع التخرج 2', 'مشروع التخرج 1', 'مشروع التخرج1', 'مشروع التخرج2'];

/**
 * Safely parse RMI API responses (which may be valid JSON or unquoted JS object-literal arrays).
 * Returns `{ ok: true, items }` when a valid array payload is parsed, or `{ ok: false, items: [] }` otherwise.
 */
function safeParseArrayStrict(text) {
    if (!text || typeof text !== 'string') return { ok: false, items: [] };
    const trimmed = text.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return { ok: false, items: [] };

    try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
            const items = parsed.filter(item => item !== null && typeof item === 'object' && !Array.isArray(item));
            if (parsed.length > 0 && items.length === 0) {
                return { ok: false, items: [] };
            }
            return { ok: true, items };
        }
    } catch { /* fall through to JSON5 */ }

    try {
        const result = JSON5.parse(trimmed);
        if (!Array.isArray(result)) return { ok: false, items: [] };
        const items = result.filter(item =>
            item !== null &&
            typeof item === 'object' &&
            !Array.isArray(item) &&
            Object.getPrototypeOf(item) === Object.prototype
        );
        if (result.length > 0 && items.length === 0) {
            return { ok: false, items: [] };
        }
        return { ok: true, items };
    } catch {
        return { ok: false, items: [] };
    }
}

function safeParseArray(text) {
    return safeParseArrayStrict(text).items;
}

function toStr(v) {
    return v == null ? '' : String(v);
}

function sliceWithoutSplittingSurrogate(str, limit) {
    if (limit <= 0) return '';
    if (str.length <= limit) return str;
    let end = limit;
    const code = str.charCodeAt(end - 1);
    if (code >= 0xD800 && code <= 0xDBFF) {
        end -= 1;
    }
    return str.slice(0, end);
}

/**
 * Normalize and sanitize a CSV cell: strip newlines, cap length, and neutralize spreadsheet formula prefixes.
 */
function sanitizeCsvCell(v, maxLen = 500) {
    const s = toStr(v).replace(/[\r\n]+/g, ' ');
    if (maxLen <= 0) return '';
    const needsPrefix = /^\s*[=+@\t]/.test(s) || /^\s*-(?!\d+(?:\.\d+)?$)/.test(s);
    if (needsPrefix) {
        return `'${sliceWithoutSplittingSurrogate(s, maxLen - 1)}`;
    }
    return sliceWithoutSplittingSurrogate(s, maxLen);
}

function normProjectKey(s) {
    return normalizeAr(s).replace(/(\D)(\d+)$/, '$1 $2');
}

const PROJECT_KEYS = new Set(PROJECT_NAMES.map(n => normProjectKey(n)));

/**
 * Decode common HTML entities into plain text characters.
 */
function decodeHtmlEntities(s) {
    const isValidCodePoint = code =>
        Number.isFinite(code) && code > 0 && code <= 0x10FFFF && !(code >= 0xD800 && code <= 0xDFFF);
    return toStr(s)
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#(?:39|x27);/gi, "'")
        .replace(/&#(\d+);/g, (_, dec) => {
            const code = Number.parseInt(dec, 10);
            return isValidCodePoint(code) ? String.fromCodePoint(code) : _;
        })
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
            const code = Number.parseInt(hex, 16);
            return isValidCodePoint(code) ? String.fromCodePoint(code) : _;
        })
        .replace(/&amp;/gi, '&');
}

/**
 * Clean HTML fragments from RMI fields, collapsing repeated <br> or || separators.
 */
function stripHtml(s) {
    return decodeHtmlEntities(
        toStr(s)
            .replace(/<br\s*\/?>/gi, ' || ')
            .replace(/<[^>]*>/g, ' ')
    )
        .replace(/[\r\n]+/g, ' ')
        .replace(/(?:\s*\|\|\s*)+/g, ' || ')
        .replace(/\s+/g, ' ')
        .replace(/^\s*\|\|\s*|\s*\|\|\s*$/g, '')
        .trim();
}

/**
 * Clean room field, stripping HTML, literal "null" placeholders, and normalizing separators.
 */
function cleanRoomField(s) {
    const cleaned = stripHtml(s);
    if (!cleaned) return '';
    const seen = new Set();
    const tokens = [];
    for (const part of cleaned.split(/\s*(?:\|\||\/)\s*/)) {
        const t = part.trim();
        if (!t || /^null$/i.test(t) || seen.has(t)) continue;
        seen.add(t);
        tokens.push(t);
    }
    return tokens.join(' / ');
}

const STATUS_PRIORITY = {
    'ملغاة': 3,
    'مغلقة': 2,
    'متاحة': 1,
    '': 0
};

const ONLINE_SLOT_RE = /(?:^|[^a-z])on\s*n?line/i;

/**
 * Detect whether a raw unmerged row represents an online or onsite meeting.
 */
function detectRowSlotMode(rowObj) {
    const rooms = toStr(rowObj?.['القاعات']);
    const times = toStr(rowObj?.['الاوقات']);
    const remarks = toStr(rowObj?.['ملاحظات']);

    const hasOnlineRoom = ONLINE_SLOT_RE.test(rooms) || rooms.includes('عن بعد');
    const hasOnlineText = ONLINE_SLOT_RE.test(times)
        || times.includes('عن بعد')
        || ONLINE_SLOT_RE.test(remarks)
        || remarks.includes('عن بعد');

    if (!hasOnlineRoom && !hasOnlineText) return 'onsite';

    const roomTokens = rooms
        .split(/\s*(?:\|\||\/)\s*/)
        .map(t => t.trim())
        .filter(t => t !== '' && !/^null$/i.test(t));
    const hasPhysicalRoom = roomTokens.some(t => !ONLINE_SLOT_RE.test(t) && !t.includes('عن بعد'));
    const hasBlendedWord = remarks.includes('مدمج') || rooms.includes('مدمج');

    if (hasPhysicalRoom) return 'onsite';
    if (hasOnlineRoom) return 'online';
    return hasBlendedWord ? 'onsite' : 'online';
}

/**
 * Transform raw scraped rows into normalized, deduplicated, and merged course section objects.
 */
function processScrapedRows(allRows, options = {}) {
    const { includeGraduationProjects = true } = options || {};

    let processed = (allRows || []).map(({ dept, college, row }) => {
        const obj = {
            'الكلية': toStr(college).replace(/[\r\n]+/g, ' ').trim(),
            'القسم': toStr(dept).replace(/[\r\n]+/g, ' ').trim()
        };
        TABLE_COLS.forEach((h, i) => {
            const val = toStr(row?.[i]).replace(/[\r\n]+/g, ' ').trim();
            obj[h] = h === 'القاعات' ? cleanRoomField(val) : val;
        });
        const timeTokens = toStr(obj['الاوقات']).split('||').map(t => t.trim()).filter(Boolean);
        const rawRoomParts = toStr(row?.[6])
            .replace(/<br\s*\/?>/gi, ' || ')
            .replace(/[\r\n]+/g, ' ')
            .split('||')
            .map(t => t.trim());
        if (timeTokens.length > 1 && rawRoomParts.length === timeTokens.length) {
            obj['نمط الاوقات'] = timeTokens
                .map((timeToken, i) => detectRowSlotMode({
                    ...obj,
                    'القاعات': cleanRoomField(rawRoomParts[i]),
                    'الاوقات': timeToken
                }))
                .join(' || ');
        } else {
            const rowMode = detectRowSlotMode(obj);
            obj['نمط الاوقات'] = timeTokens.length > 0
                ? timeTokens.map(() => rowMode).join(' || ')
                : '';
        }
        return obj;
    });

    processed = processed.map(r => {
        if (normalizeAr(r['اسم المادة']) === 'التدريب الميداني') {
            const hours = toStr(r['س.']).trim();
            r['اسم المادة'] = `التدريب الميداني${hours ? ` (${hours} ساعات)` : ''} — ${r['القسم']}`;
        }
        return r;
    });

    if (includeGraduationProjects) {
        processed = processed.filter(r => !PROJECT_KEYS.has(normProjectKey(r['اسم المادة'] || '')));

        ['مشروع التخرج', 'مشروع التخرج 1', 'مشروع التخرج 2'].forEach((projName, idx) => {
            const dummy = { 'الكلية': 'عام', 'القسم': 'مشاريع التخرج' };
            TABLE_COLS.forEach(h => { dummy[h] = ''; });
            Object.assign(dummy, {
                'رقم المادة': `GP${idx + 1}000`,
                'اسم المادة': projName,
                'س.': '3',
                'ش.': '1',
                'الحالة': 'متاحة',
                'نمط الاوقات': ''
            });
            processed.push(dummy);
        });
    }

    const mergeMap = new Map();
    const mergedProcessed = [];
    processed.forEach(r => {
        const key = [r['الكلية'], r['القسم'], r['رقم المادة'], r['ش.']].map(v => toStr(v).trim()).join('||');
        if (!r['رقم المادة'] || !r['ش.']) {
            mergedProcessed.push(r);
            return;
        }
        if (mergeMap.has(key)) {
            const existing = mergeMap.get(key);
            const appendUnique = (field, sep, splitPattern) => {
                const trimSep = sep.trim();
                const splitter = splitPattern || trimSep;
                const aTokens = toStr(existing[field]).split(splitter).map(t => t.trim()).filter(Boolean);
                const bTokens = toStr(r[field]).split(splitter).map(t => t.trim()).filter(Boolean);
                if (bTokens.length === 0) return;
                const seen = new Set(aTokens);
                const newTokens = bTokens.filter(t => !seen.has(t));
                const combined = [...aTokens, ...newTokens];
                existing[field] = combined.join(sep);
            };

            // Merge times and per-slot modes in lockstep
            const aTimes = toStr(existing['الاوقات']).split('||').map(t => t.trim()).filter(Boolean);
            const aModes = toStr(existing['نمط الاوقات']).split('||').map(t => t.trim()).filter(Boolean);
            const bTimes = toStr(r['الاوقات']).split('||').map(t => t.trim()).filter(Boolean);
            const bModes = toStr(r['نمط الاوقات']).split('||').map(t => t.trim()).filter(Boolean);
            if (bTimes.length > 0) {
                const seenTimes = new Set(aTimes);
                const combinedTimes = [...aTimes];
                const combinedModes = aTimes.map((_, i) => aModes[i] || 'onsite');
                bTimes.forEach((t, i) => {
                    if (!seenTimes.has(t)) {
                        seenTimes.add(t);
                        combinedTimes.push(t);
                        combinedModes.push(bModes[i] || 'onsite');
                    }
                });
                existing['الاوقات'] = combinedTimes.join(' || ');
                existing['نمط الاوقات'] = combinedModes.join(' || ');
            }

            appendUnique('المحاضرين', ' || ');
            appendUnique('القاعات', ' / ', /\s*(?:\|\||\/)\s*/);
            appendUnique('ملاحظات', ' || ');

            const curPrio = STATUS_PRIORITY[toStr(existing['الحالة']).trim()] || 0;
            const nextPrio = STATUS_PRIORITY[toStr(r['الحالة']).trim()] || 0;
            if (nextPrio > curPrio) {
                existing['الحالة'] = toStr(r['الحالة']).trim();
            }
        } else {
            const clone = { ...r };
            mergeMap.set(key, clone);
            mergedProcessed.push(clone);
        }
    });

    return mergedProcessed;
}

/**
 * Guard against writing truncated scrapes unless existing data is missing or >7 days stale.
 */
function shouldAcceptScrape(newCount, prevCount, lastFileUpdateIso, nowMs = Date.now()) {
    if (!Number.isFinite(newCount) || newCount <= 0) return false;
    if (!Number.isFinite(prevCount) || prevCount <= 0) return true;
    if (!lastFileUpdateIso) return true;
    const lastMs = new Date(lastFileUpdateIso).getTime();
    if (Number.isNaN(lastMs) || (nowMs - lastMs) > STALE_DATA_MS) return true;
    return newCount >= prevCount * 0.5;
}

module.exports = {
    TABLE_COLS,
    HEADERS,
    EXCLUDED_DEPTS,
    SKIP_COLLEGES,
    STATUS_DESC,
    toStr,
    safeParseArray,
    safeParseArrayStrict,
    sanitizeCsvCell,
    detectRowSlotMode,
    normalizeAr,
    normProjectKey,
    stripHtml,
    cleanRoomField,
    processScrapedRows,
    shouldAcceptScrape
};
