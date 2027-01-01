(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.ScheduleCore = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const DAY_CHARS = new Set(['ح', 'ن', 'ث', 'ر', 'خ', 'س', 'ج']);
    const DAY_FULL = {
        'س': 'السبت',
        'ح': 'الأحد',
        'ن': 'الإثنين',
        'ث': 'الثلاثاء',
        'ر': 'الأربعاء',
        'خ': 'الخميس',
        'ج': 'الجمعة'
    };
    const DAY_ORDER = ['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'];
    const CALENDAR_DAY_ORDER = ['ح', 'ن', 'ث', 'ر', 'خ', 'س'];
    const DAY_BITS = { 'س': 1, 'ح': 2, 'ن': 4, 'ث': 8, 'ر': 16, 'خ': 32, 'ج': 64 };
    const ONLINE_WORD_RE = /(?:^|[^a-z])on\s*n?line/i;

    function computeDayMask(days) {
        let mask = 0;
        if (!Array.isArray(days)) return 0;
        for (const d of days) {
            mask |= (DAY_BITS[d] || 0);
        }
        return mask;
    }

    function normalizeAr(s) {
        return String(s == null ? '' : s)
            .replace(/[ـ]/g, '')
            .replace(/[\u064B-\u065F\u0670]/g, '')
            .replace(/[أإآ]/g, 'ا')
            .replace(/ة/g, 'ه')
            .replace(/ى/g, 'ي')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function getSectionMode(section) {
        if (!section) return 'onsite';
        const rooms = String(section['القاعات'] || '');
        const times = String(section['الاوقات'] || '');
        const remarks = String(section['ملاحظات'] || '');

        const hasOnlineRoom = ONLINE_WORD_RE.test(rooms) || rooms.includes('عن بعد');
        const hasOnlineText = ONLINE_WORD_RE.test(times)
            || times.includes('عن بعد')
            || ONLINE_WORD_RE.test(remarks)
            || remarks.includes('عن بعد');
        const hasBlendedWord = remarks.includes('مدمج') || rooms.includes('مدمج');

        const roomTokens = rooms
            .split(/\s*(?:\|\||\/)\s*/)
            .map(t => t.trim())
            .filter(t => t !== '' && !/^null$/i.test(t));
        const hasPhysicalRoom = roomTokens.some(t => !ONLINE_WORD_RE.test(t) && !t.includes('عن بعد'));

        if (hasBlendedWord || (hasPhysicalRoom && (hasOnlineRoom || hasOnlineText))) return 'blended';
        if (hasOnlineRoom || hasOnlineText) return 'online';
        return 'onsite';
    }

    function isBlendedSection(section) {
        return getSectionMode(section) === 'blended';
    }

    function isOnlineSection(section) {
        return getSectionMode(section) === 'online';
    }

    function isClosedSection(section) {
        return String(section?.['الحالة'] || '').trim() === 'مغلقة';
    }

    function parseMultiSlots(timeStr) {
        if (!timeStr || String(timeStr).trim() === '') return [];
        const cleaned = String(timeStr)
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\|\|/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        const parts = cleaned.split(/\s+/);
        const slots = [];
        let days = [];
        let times = [];

        const flush = () => {
            if (days.length > 0 && times.length === 2) {
                slots.push({ days: [...days], start: times[0], end: times[1] });
            }
            days = [];
            times = [];
        };

        for (const p of parts) {
            if (DAY_CHARS.has(p)) {
                if (times.length === 2) {
                    flush();
                } else if (times.length > 0) {
                    days = [];
                    times = [];
                }
                days.push(p);
            } else if (/^\d{1,2}:\d{2}$/.test(p)) {
                if (times.length === 2 && days.length > 0) {
                    slots.push({ days: [...days], start: times[0], end: times[1] });
                    times = [p];
                } else {
                    times.push(p);
                }
            }
        }
        flush();

        if (slots.length === 0 && cleaned !== '') return [{ raw: cleaned }];
        return slots;
    }

    function parseSlotPairMinutes(startStr, endStr, mode) {
        const sParts = String(startStr || '').split(':').map(Number);
        const eParts = String(endStr || '').split(':').map(Number);
        if (sParts.length !== 2 || eParts.length !== 2) return { start: 0, end: 0 };
        const [h1, m1] = sParts;
        const [h2, m2] = eParts;
        if (![h1, m1, h2, m2].every(Number.isInteger)) return { start: 0, end: 0 };
        if (h1 < 0 || h1 > 23 || h2 < 0 || h2 > 23 || m1 < 0 || m1 > 59 || m2 < 0 || m2 > 59) {
            return { start: 0, end: 0 };
        }

        if (h1 === 7 && h2 === 7 && m1 === m2 && mode === 'online') {
            return { start: 0, end: 0 };
        }

        let sh;
        if (h1 >= 13 || h1 === 0) sh = h1;
        else if (h1 >= 1 && h1 <= 6) sh = h1 + 12;
        else if (h1 === 7) sh = (mode === 'online' && ((h2 >= 8 && h2 <= 10) || (h2 === 7 && m2 > m1))) ? 19 : 7;
        else sh = h1;

        let eh;
        if (h2 >= 13 || h2 === 0 || (h1 === 0 && h2 >= 1 && h2 <= 7)) eh = h2;
        else if (h1 === 7 && h2 === 7 && m2 > m1) eh = sh;
        else if (h2 >= 1 && h2 <= 7) eh = h2 + 12;
        else eh = h2;

        const s = sh * 60 + m1;
        let e = (h2 === 0 && m2 === 0 && s > 0) ? 24 * 60 : (eh * 60 + m2);
        if (s === e && (h1 !== 7 || mode === 'online')) return { start: 0, end: 0 };
        if (s >= e && h2 >= 1 && h2 <= 11 && (eh + 12) <= 23) {
            eh += 12;
            e = eh * 60 + m2;
        }
        if (s >= e || e > 24 * 60) return { start: 0, end: 0 };
        return { start: s, end: e };
    }

    function parseSectionSlots(section) {
        const mode = getSectionMode(section);
        const timeStr = String(section['الاوقات'] || '');
        const rawSlots = parseMultiSlots(timeStr);
        const rawTimeBlocks = timeStr.split('||').map(t => t.trim());
        const rawSlotModes = String(section['نمط الاوقات'] || '')
            .split('||')
            .map(m => m.trim().toLowerCase());
        const nonEmptyTimeBlocks = rawTimeBlocks.filter(Boolean);
        const nonEmptySlotModes = rawSlotModes.filter(Boolean);

        let timeBlocks;
        let slotModes;
        if (rawTimeBlocks.some(b => !b) && nonEmptySlotModes.length === nonEmptyTimeBlocks.length) {
            timeBlocks = nonEmptyTimeBlocks;
            slotModes = nonEmptySlotModes;
        } else {
            timeBlocks = rawTimeBlocks;
            slotModes = rawSlotModes;
        }

        section._mode = mode;
        section._rawSlots = rawSlots;

        const parsedItems = [];

        for (let blockIdx = 0; blockIdx < timeBlocks.length; blockIdx++) {
            const blockSlots = parseMultiSlots(timeBlocks[blockIdx]);
            const slotModeToken = slotModes[blockIdx] || '';
            const slotIsOnline = mode === 'online' || slotModeToken === 'online';
            const slotParseMode = slotIsOnline ? 'online' : mode;

            for (const slot of blockSlots) {
                if (!slot.days || !slot.start || !slot.end) continue;
                const pair = parseSlotPairMinutes(slot.start, slot.end, slotParseMode);
                if (pair.start >= pair.end || pair.end > 24 * 60) continue;
                parsedItems.push({
                    rawStart: slot.start,
                    rawEnd: slot.end,
                    slot: {
                        days: slot.days,
                        dayMask: computeDayMask(slot.days),
                        start: pair.start,
                        end: pair.end,
                        isOnline: slotIsOnline
                    }
                });
            }
        }

        if (mode === 'blended' && nonEmptySlotModes.length === 0 && parsedItems.length > 0) {
            const isEveningSeven = item => {
                const [h1, m1] = String(item.rawStart || '').split(':').map(Number);
                const [h2, m2] = String(item.rawEnd || '').split(':').map(Number);
                return h1 === 7 && h2 >= 7 && h2 <= 10 && !(h2 === 7 && m2 === m1);
            };
            const isEveningItem = item => item.slot.start >= 17 * 60 || isEveningSeven(item);
            const hasDaytime = parsedItems.some(item => item.slot.start >= 8 * 60 && item.slot.start < 17 * 60);
            const hasEvening = parsedItems.some(isEveningItem);
            if (hasDaytime && hasEvening) {
                for (const item of parsedItems) {
                    if (isEveningItem(item)) {
                        item.slot.isOnline = true;
                        const reparsed = parseSlotPairMinutes(item.rawStart, item.rawEnd, 'online');
                        if (reparsed.start < reparsed.end && reparsed.end <= 24 * 60) {
                            item.slot.start = reparsed.start;
                            item.slot.end = reparsed.end;
                        }
                    }
                }
            }
        }

        section._parsedSlots = parsedItems.map(item => item.slot);
        return section;
    }

    function checkConflict(s1, s2) {
        const slots1 = s1._parsedSlots;
        const slots2 = s2._parsedSlots;
        if (!slots1 || !slots2 || slots1.length === 0 || slots2.length === 0) return false;
        for (const t1 of slots1) {
            const m1 = typeof t1.dayMask === 'number' ? t1.dayMask : computeDayMask(t1.days);
            for (const t2 of slots2) {
                const m2 = typeof t2.dayMask === 'number' ? t2.dayMask : computeDayMask(t2.days);
                if ((m1 & m2) === 0) continue;
                if (t1.start < t2.end && t2.start < t1.end) return true;
            }
        }
        return false;
    }

    function isSlotOnline(section, slot) {
        if (slot && typeof slot.isOnline === 'boolean') return slot.isOnline;
        return isOnlineSection(section);
    }

    function countDays(schedule) {
        const days = new Set();
        schedule.forEach(s => {
            if (isOnlineSection(s)) return;
            (s._parsedSlots || []).forEach(slot => {
                if (isSlotOnline(s, slot)) return;
                slot.days.forEach(d => days.add(d));
            });
        });
        return days.size;
    }

    function countBreakMinutes(schedule) {
        const dayMap = {};
        schedule.forEach(s => {
            if (isOnlineSection(s)) return;
            (s._parsedSlots || []).forEach(slot => {
                if (isSlotOnline(s, slot)) return;
                slot.days.forEach(d => {
                    if (!dayMap[d]) dayMap[d] = [];
                    dayMap[d].push(slot);
                });
            });
        });

        let totalBreaks = 0;
        Object.values(dayMap).forEach(slots => {
            const merged = mergeDayIntervals(slots);
            for (let i = 0; i < merged.length - 1; i++) {
                const gap = merged[i + 1].start - merged[i].end;
                if (gap > 0) totalBreaks += gap;
            }
        });
        return totalBreaks;
    }

    function mergeDayIntervals(intervals) {
        if (!Array.isArray(intervals) || intervals.length === 0) return [];
        const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end);
        const merged = [{ start: sorted[0].start, end: sorted[0].end }];
        for (let i = 1; i < sorted.length; i++) {
            const cur = merged[merged.length - 1];
            const next = sorted[i];
            if (next.start <= cur.end) {
                cur.end = Math.max(cur.end, next.end);
            } else {
                merged.push({ start: next.start, end: next.end });
            }
        }
        return merged;
    }

    function getTimeBounds(schedule) {
        let earliest = Infinity;
        let latest = -Infinity;
        let startSum = 0;
        let weightSum = 0;
        let hasOnsite = false;

        function recordSlot(slot) {
            if (slot.start < earliest) earliest = slot.start;
            if (slot.end > latest) latest = slot.end;
            const weight = Math.max(1, (slot.days || []).length);
            startSum += slot.start * weight;
            weightSum += weight;
        }

        schedule.forEach(s => {
            if (isOnlineSection(s)) return;
            (s._parsedSlots || []).forEach(slot => {
                if (isSlotOnline(s, slot)) return;
                hasOnsite = true;
                recordSlot(slot);
            });
        });

        if (!hasOnsite) {
            schedule.forEach(s => {
                (s._parsedSlots || []).forEach(recordSlot);
            });
        }

        const hasSlots = weightSum > 0;
        return {
            earliest: earliest === Infinity ? 0 : earliest,
            latest: latest === -Infinity ? 0 : latest,
            avgStart: hasSlots ? Math.round(startSum / weightSum) : 0,
            hasSlots
        };
    }

    function scoreSchedule(schedule, sortMode) {
        const mode = sortMode || 'balanced';
        const days = countDays(schedule);
        const breaks = countBreakMinutes(schedule);
        const { earliest, latest, avgStart, hasSlots } = getTimeBounds(schedule);

        const effEarliest = hasSlots ? earliest : (mode === 'morning' ? 24 * 60 : 0);
        const effLatest = hasSlots ? latest : (mode === 'morning' ? 24 * 60 : 0);
        const effAvgStart = hasSlots ? avgStart : (mode === 'morning' ? 24 * 60 : 0);

        let total;
        switch (mode) {
            case 'fewest_days':
                total = days * 100000 + breaks * 10 + effLatest;
                break;
            case 'least_breaks':
                total = breaks * 100000 + days * 2000 + effLatest;
                break;
            case 'morning':
                total = effLatest * 1000 + effAvgStart * 100 + days * 50 + breaks;
                break;
            case 'afternoon':
                total = (24 * 60 - effEarliest) * 1000 + (24 * 60 - effAvgStart) * 100 + days * 50 + breaks;
                break;
            case 'balanced':
            default:
                total = days * 1200 + breaks * 10 + Math.round(effAvgStart / 10);
                break;
        }

        return { days, breaks, earliest, latest, avgStart, total };
    }

    function getSectionId(section) {
        if (!section || typeof section !== 'object') return '';
        if (typeof section._sectionId === 'string' && section._sectionId) return section._sectionId;
        const code = getCourseCode(section);
        const secNo = String(section['ش.'] || '').trim();
        const times = String(section['الاوقات'] || '').replace(/\s+/g, ' ').trim();
        return `${code}|${secNo}|${times}`;
    }

    function filterCourseSections(sections, options) {
        const opts = options || {};
        const openOnly = Boolean(opts.openOnly);
        const excludedSet = new Set(Array.isArray(opts.excludedDays) ? opts.excludedDays : []);
        const minStart = Number.isFinite(opts.minStartMinutes) ? opts.minStartMinutes : null;
        const maxEnd = Number.isFinite(opts.maxEndMinutes) ? opts.maxEndMinutes : null;
        const pinnedId = typeof opts.pinnedSectionId === 'string' && opts.pinnedSectionId ? opts.pinnedSectionId : '';
        const excludedIds = opts.excludedSectionIds instanceof Set
            ? opts.excludedSectionIds
            : new Set(Array.isArray(opts.excludedSectionIds) ? opts.excludedSectionIds : []);

        return sections.filter(sec => {
            if (String(sec?.['الحالة'] || '').trim() === 'ملغاة') return false;
            if (openOnly && isClosedSection(sec)) return false;

            if (pinnedId || excludedIds.size > 0) {
                const secId = getSectionId(sec);
                if (pinnedId && secId !== pinnedId) return false;
                if (excludedIds.size > 0 && excludedIds.has(secId)) return false;
            }

            if ((excludedSet.size > 0 || minStart !== null || maxEnd !== null) && !isOnlineSection(sec)) {
                const slots = sec._parsedSlots || [];
                for (const slot of slots) {
                    if (isSlotOnline(sec, slot)) continue;
                    if (excludedSet.size > 0 && (slot.days || []).some(d => excludedSet.has(d))) return false;
                    if (minStart !== null && slot.start < minStart) return false;
                    if (maxEnd !== null && slot.end > maxEnd) return false;
                }
            }
            return true;
        });
    }

    function solveSchedules(coursesSections, options) {
        const opts = options || {};
        const maxSchedules = opts.maxSchedules || 100;
        const maxEvaluations = opts.maxEvaluations || 100000;
        const timeLimitMs = opts.timeLimitMs || 1500;
        const sortMode = opts.sortMode || 'balanced';

        if (!Array.isArray(coursesSections) || coursesSections.length === 0) {
            return {
                scoredSchedules: [],
                validSchedules: [],
                totalFound: 0,
                wasCapped: false,
                stoppedEarly: false,
                incompatiblePairs: [],
                incompatiblePairTuples: [],
                conflictReason: '',
                filteredOutCourses: []
            };
        }

        const filteredCourses = [];
        const filteredOutCourses = [];

        for (const secs of coursesSections) {
            const prepared = (Array.isArray(secs) ? secs : [])
                .filter(sec => sec && typeof sec === 'object')
                .map(sec => (
                    Array.isArray(sec._parsedSlots) ? sec : parseSectionSlots(sec)
                ));
            const courseKey = prepared[0]?._courseKey || (prepared[0] ? getCourseKey(prepared[0]) : '');
            const courseOpts = {
                ...opts,
                pinnedSectionId: courseKey && opts.pinnedSections ? opts.pinnedSections[courseKey] : '',
                excludedSectionIds: courseKey && opts.excludedSections ? opts.excludedSections[courseKey] : null
            };
            const kept = filterCourseSections(prepared, courseOpts);
            if (kept.length === 0) {
                filteredOutCourses.push(prepared[0]?._courseName || prepared[0]?.['اسم المادة'] || 'مادة');
            }
            filteredCourses.push(kept);
        }

        if (filteredOutCourses.length > 0) {
            return {
                scoredSchedules: [],
                validSchedules: [],
                totalFound: 0,
                wasCapped: false,
                stoppedEarly: false,
                incompatiblePairs: [],
                incompatiblePairTuples: [],
                conflictReason: 'filtered_out',
                filteredOutCourses
            };
        }

        // Fail-first: process courses with fewest sections first
        const ordered = [...filteredCourses].sort((a, b) => a.length - b.length);

        // Fast pairwise compatibility pre-check before backtracking
        const dedupedCourses = ordered.map(courseSecs => {
            let hasUnscheduled = false;
            const bySig = new Map();
            for (const sec of courseSecs) {
                const slots = sec._parsedSlots || [];
                if (slots.length === 0) {
                    hasUnscheduled = true;
                    break;
                }
                const sig = slots
                    .map(s => `${s.dayMask}:${s.start}-${s.end}`)
                    .sort()
                    .join('|');
                if (!bySig.has(sig)) bySig.set(sig, sec);
            }
            return {
                hasUnscheduled,
                sections: hasUnscheduled ? [] : Array.from(bySig.values())
            };
        });

        let nodesVisited = 0;
        let stoppedEarly = false;
        const startTime = Date.now();

        const incompatiblePairs = [];
        const incompatiblePairTuples = [];
        for (let i = 0; i < dedupedCourses.length && !stoppedEarly; i++) {
            if (dedupedCourses[i].hasUnscheduled) continue;
            for (let j = i + 1; j < dedupedCourses.length && !stoppedEarly; j++) {
                if (dedupedCourses[j].hasUnscheduled) continue;
                let canCoexist = false;
                for (const secA of dedupedCourses[i].sections) {
                    for (const secB of dedupedCourses[j].sections) {
                        if (++nodesVisited > maxEvaluations || ((nodesVisited & 1023) === 0 && (Date.now() - startTime) >= timeLimitMs)) {
                            stoppedEarly = true;
                            break;
                        }
                        if (!checkConflict(secA, secB)) {
                            canCoexist = true;
                            break;
                        }
                    }
                    if (canCoexist || stoppedEarly) break;
                }
                if (stoppedEarly) break;
                if (!canCoexist) {
                    const n1 = ordered[i][0]._courseName || ordered[i][0]['اسم المادة'];
                    const n2 = ordered[j][0]._courseName || ordered[j][0]['اسم المادة'];
                    incompatiblePairs.push(`${n1} | ${n2}`);
                    incompatiblePairTuples.push([n1, n2]);
                }
            }
        }

        if (stoppedEarly) {
            return {
                scoredSchedules: [],
                validSchedules: [],
                totalFound: 0,
                wasCapped: true,
                stoppedEarly: true,
                incompatiblePairs: [],
                incompatiblePairTuples: [],
                conflictReason: 'timeout',
                filteredOutCourses: []
            };
        }

        if (incompatiblePairs.length > 0) {
            return {
                scoredSchedules: [],
                validSchedules: [],
                totalFound: 0,
                wasCapped: false,
                stoppedEarly: false,
                incompatiblePairs,
                incompatiblePairTuples,
                conflictReason: 'pairwise',
                filteredOutCourses: []
            };
        }

        const topK = [];
        let totalFound = 0;
        const slotSigCache = new WeakMap();

        function getSolverSlotSig(section) {
            if (slotSigCache.has(section)) return slotSigCache.get(section);
            const slots = section._parsedSlots || [];
            const sig = slots.length === 0
                ? ''
                : slots
                    .map(s => {
                        const m = typeof s.dayMask === 'number' ? s.dayMask : computeDayMask(s.days);
                        return `${m}:${s.start}-${s.end}:${s.isOnline ? 1 : 0}`;
                    })
                    .sort()
                    .join('|');
            slotSigCache.set(section, sig);
            return sig;
        }

        function insertTopK(entry) {
            // Binary insertion keeping topK sorted ascending by score.total
            let lo = 0;
            let hi = topK.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (topK[mid].score.total <= entry.score.total) lo = mid + 1;
                else hi = mid;
            }
            topK.splice(lo, 0, entry);
            if (topK.length > maxSchedules) topK.pop();
        }

        function backtrack(idx, current) {
            if (stoppedEarly) return;
            if (idx === ordered.length) {
                totalFound++;
                const sched = [...current];
                const score = scoreSchedule(sched, sortMode);
                if (topK.length < maxSchedules || score.total < topK[topK.length - 1].score.total) {
                    insertTopK({ schedule: sched, score });
                }
                return;
            }
            const failedConflictSigs = new Set();
            for (const section of ordered[idx]) {
                const sig = getSolverSlotSig(section);
                if (sig && failedConflictSigs.has(sig)) continue;
                if (++nodesVisited > maxEvaluations || ((nodesVisited & 1023) === 0 && (Date.now() - startTime) >= timeLimitMs)) {
                    stoppedEarly = true;
                    return;
                }
                let conflict = false;
                for (const chosen of current) {
                    if (checkConflict(section, chosen)) {
                        conflict = true;
                        break;
                    }
                }
                if (!conflict) {
                    current.push(section);
                    backtrack(idx + 1, current);
                    current.pop();
                    if (stoppedEarly) return;
                } else if (sig) {
                    failedConflictSigs.add(sig);
                }
            }
        }

        backtrack(0, []);

        let conflictReason = '';
        if (totalFound === 0) {
            conflictReason = stoppedEarly ? 'timeout' : 'multi_way';
        }

        return {
            scoredSchedules: topK,
            validSchedules: topK.map(item => item.schedule),
            totalFound,
            wasCapped: totalFound > maxSchedules || stoppedEarly,
            stoppedEarly,
            incompatiblePairs: [],
            incompatiblePairTuples: [],
            conflictReason,
            filteredOutCourses: []
        };
    }

    function cleanCourseName(name) {
        return String(name || '').replace(/[ـ]/g, '').replace(/\s+/g, ' ').trim();
    }

    function getCourseName(section) {
        if (!section || typeof section !== 'object') return '';
        const name = cleanCourseName(section['اسم المادة']);
        if (name && !/^\d+$/.test(name)) return name;
        return '';
    }

    function getCourseCode(section) {
        return String(section?.['رقم المادة'] || '').trim();
    }

    function getDept(section) {
        return String(section?.['القسم'] || 'أخرى').trim() || 'أخرى';
    }

    function getCourseKey(section) {
        const code = getCourseCode(section);
        const name = getCourseName(section);
        const dept = getDept(section);
        return code ? `${code}::${dept}` : `${name}::${dept}`;
    }

    function getSectionScheduleSignature(section) {
        const slots = Array.isArray(section._parsedSlots) ? section._parsedSlots : [];
        let slotsSig;
        if (slots.length > 0) {
            slotsSig = slots.map(slot => {
                const sortedDays = [...(slot.days || [])].sort(
                    (a, b) => DAY_ORDER.indexOf(a) - DAY_ORDER.indexOf(b)
                );
                return `${sortedDays.join('')}:${slot.start}-${slot.end}:${slot.isOnline ? 'ON' : 'OS'}`;
            }).sort().join('|');
        } else {
            slotsSig = String(section['الاوقات'] || '').replace(/\s+/g, ' ').trim();
        }
        const status = isClosedSection(section) ? 'closed' : 'open';
        const mode = section._mode || getSectionMode(section);
        const hours = String(section['س.'] || '').trim();
        const secNo = String(section['ش.'] || '').trim();
        const roomsSig = String(section['القاعات'] || '')
            .split(/\s*(?:\|\||\/)\s*/)
            .map(t => normalizeAr(t))
            .filter(t => t !== '' && !/^null$/i.test(t))
            .filter((t, i, arr) => arr.indexOf(t) === i)
            .sort()
            .join('/');
        const lecturersSig = String(section['المحاضرين'] || '')
            .split('||')
            .map(t => normalizeAr(t))
            .filter(Boolean)
            .filter((t, i, arr) => arr.indexOf(t) === i)
            .sort()
            .join('||');
        return `${slotsSig}#${status}#${mode}#${hours}#${secNo}#${roomsSig}#${lecturersSig}`;
    }

    function buildCourseCatalog(sections) {
        const rawByKey = new Map();

        (sections || []).forEach(section => {
            if (!section || typeof section !== 'object') return;
            if (!Array.isArray(section._parsedSlots)) {
                parseSectionSlots(section);
            }
            const name = getCourseName(section);
            if (!name) return;
            const code = getCourseCode(section);
            const dept = getDept(section);
            const key = code ? `${code}::${dept}` : `${name}::${dept}`;

            if (!rawByKey.has(key)) {
                const hrs = parseFloat(String(section['س.'] || '').trim());
                rawByKey.set(key, {
                    key,
                    code,
                    name,
                    normName: normalizeAr(name),
                    dept,
                    credits: Number.isFinite(hrs) ? hrs : 0,
                    sections: []
                });
            }
            rawByKey.get(key).sections.push(section);
        });

        const collapseGroups = new Map();
        for (const entry of rawByKey.values()) {
            if (entry.normName && entry.sections.length > 0) {
                const scheduleSig = entry.sections.map(getSectionScheduleSignature).sort().join(';;');
                const collapseKey = `${entry.dept}||${entry.normName}||${entry.credits}||${scheduleSig}`;
                if (!collapseGroups.has(collapseKey)) collapseGroups.set(collapseKey, []);
                collapseGroups.get(collapseKey).push(entry);
            } else {
                collapseGroups.set(`__unique__${entry.key}`, [entry]);
            }
        }

        const coursesByKey = {};
        const courseMetaByKey = {};
        const aliasKeyToCanonical = {};

        for (const group of collapseGroups.values()) {
            group.sort((a, b) => a.code.localeCompare(b.code) || a.key.localeCompare(b.key));
            const canonical = group[0];
            const canonicalKey = canonical.key;
            const codes = [...new Set(group.map(e => e.code).filter(Boolean))];
            const aliasKeys = group.map(e => e.key);

            aliasKeys.forEach(k => {
                aliasKeyToCanonical[k] = canonicalKey;
            });

            canonical.sections.forEach(sec => {
                sec._courseKey = canonicalKey;
                sec._courseName = canonical.name;
            });

            const byBaseId = new Map();
            canonical.sections.forEach(sec => {
                delete sec._sectionId;
                const baseId = getSectionId(sec);
                if (!byBaseId.has(baseId)) byBaseId.set(baseId, []);
                byBaseId.get(baseId).push(sec);
            });
            for (const [baseId, list] of byBaseId.entries()) {
                if (list.length <= 1) continue;
                const variants = list.map(sec => {
                    const status = isClosedSection(sec) ? 'closed' : 'open';
                    const slotModes = String(sec['نمط الاوقات'] || '').trim().toLowerCase();
                    return `${normalizeAr(sec['القاعات'])}|${normalizeAr(sec['المحاضرين'])}|${status}|${slotModes}`;
                });
                const hasMultipleVariants = new Set(variants).size > 1;
                const countsByVariant = new Map();
                variants.forEach(v => countsByVariant.set(v, (countsByVariant.get(v) || 0) + 1));
                const seenCount = new Map();
                list.forEach((sec, idx) => {
                    const v = variants[idx];
                    const ordinal = (seenCount.get(v) || 0) + 1;
                    seenCount.set(v, ordinal);
                    const base = hasMultipleVariants ? `${baseId}|${v}` : baseId;
                    sec._sectionId = countsByVariant.get(v) > 1 ? `${base}#${ordinal}` : base;
                });
            }

            coursesByKey[canonicalKey] = canonical.sections;
            courseMetaByKey[canonicalKey] = {
                key: canonicalKey,
                code: canonical.code,
                codes,
                aliasKeys,
                name: canonical.name,
                normName: canonical.normName,
                dept: canonical.dept,
                credits: canonical.credits,
                hasSiblingPlan: false
            };
        }

        const deptNameCounts = new Map();
        Object.values(courseMetaByKey).forEach(meta => {
            if (!meta.normName) return;
            const dn = `${meta.dept}||${meta.normName}`;
            deptNameCounts.set(dn, (deptNameCounts.get(dn) || 0) + 1);
        });
        Object.values(courseMetaByKey).forEach(meta => {
            if (!meta.normName) return;
            const dn = `${meta.dept}||${meta.normName}`;
            meta.hasSiblingPlan = (deptNameCounts.get(dn) || 0) > 1;
        });

        const coursesByDept = {};
        Object.keys(coursesByKey).forEach(key => {
            const dept = courseMetaByKey[key].dept;
            if (!coursesByDept[dept]) coursesByDept[dept] = [];
            coursesByDept[dept].push(key);
        });
        Object.keys(coursesByDept).forEach(dept => {
            coursesByDept[dept].sort((a, b) => {
                const metaA = courseMetaByKey[a];
                const metaB = courseMetaByKey[b];
                const normA = metaA?.normName || a;
                const normB = metaB?.normName || b;
                const cmp = normA.localeCompare(normB, 'ar');
                if (cmp !== 0) return cmp;
                return (metaA?.code || '').localeCompare(metaB?.code || '');
            });
        });

        return { coursesByKey, courseMetaByKey, coursesByDept, aliasKeyToCanonical };
    }

    return {
        DAY_CHARS,
        DAY_FULL,
        DAY_ORDER,
        CALENDAR_DAY_ORDER,
        normalizeAr,
        cleanCourseName,
        getCourseName,
        getCourseCode,
        getDept,
        getCourseKey,
        getSectionId,
        buildCourseCatalog,
        getSectionMode,
        isBlendedSection,
        isOnlineSection,
        isClosedSection,
        parseMultiSlots,
        parseSlotPairMinutes,
        parseSectionSlots,
        checkConflict,
        countDays,
        countBreakMinutes,
        mergeDayIntervals,
        getTimeBounds,
        scoreSchedule,
        filterCourseSections,
        solveSchedules
    };
});
