const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
    normalizeAr,
    getCourseName,
    getCourseKey,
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
    solveSchedules,
    cleanCourseName,
    buildCourseCatalog,
    getSectionId
} = require('../public/schedule-core');

function makeSection(courseName, secNo, times, status = 'متاحة', room = 'قاعة 1') {
    const sec = {
        'اسم المادة': courseName,
        'ش.': secNo,
        'رقم المادة': courseName,
        'س.': '3',
        'الاوقات': times,
        'القاعات': room,
        'الحالة': status,
        'ملاحظات': room === 'online' ? 'عن بعد' : '',
        _courseName: courseName
    };
    return parseSectionSlots(sec);
}

test('parseMultiSlots handles single, multi-slot ||, and empty strings', () => {
    assert.deepEqual(parseMultiSlots('ح ث 08:30 10:00'), [
        { days: ['ح', 'ث'], start: '08:30', end: '10:00' }
    ]);
    assert.deepEqual(parseMultiSlots('ن ر 08:30 09:30 || ث 02:30 05:30'), [
        { days: ['ن', 'ر'], start: '08:30', end: '09:30' },
        { days: ['ث'], start: '02:30', end: '05:30' }
    ]);
    assert.deepEqual(parseMultiSlots(''), []);
});

test('checkConflict detects overlaps and allows touching boundaries', () => {
    const s1 = makeSection('A', '1', 'ح ث 09:30 10:30');
    const s2 = makeSection('B', '1', 'ح ث 10:30 11:30');
    const s3 = makeSection('C', '1', 'ث 10:00 11:00');
    const s4 = makeSection('D', '1', 'ن ر 09:30 10:30');

    assert.equal(checkConflict(s1, s2), false);
    assert.equal(checkConflict(s1, s3), true);
    assert.equal(checkConflict(s1, s4), false);
});

test('scoreSchedule excludes online sections from days/breaks and supports sort modes', () => {
    const onsiteA = makeSection('A', '1', 'ح 08:00 09:00');
    const onsiteB = makeSection('B', '1', 'ح 11:00 12:00');
    const onlineC = makeSection('C', '1', 'ن ر 04:00 05:00', 'متاحة', 'online');

    const balanced = scoreSchedule([onsiteA, onsiteB, onlineC], 'balanced');
    assert.equal(balanced.days, 1);
    assert.equal(balanced.breaks, 120);

    const morning = scoreSchedule([onsiteA, onsiteB], 'morning');
    const afternoon = scoreSchedule([onsiteA, onsiteB], 'afternoon');
    assert.ok(morning.total > 0 && afternoon.total > 0);
});

test('mergeDayIntervals merges contiguous and overlapping slots while preserving disjoint ones', () => {
    const merged = mergeDayIntervals([
        { start: 9 * 60 + 30, end: 10 * 60 },
        { start: 8 * 60 + 30, end: 9 * 60 + 30 },
        { start: 11 * 60, end: 12 * 60 }
    ]);
    assert.deepEqual(merged, [
        { start: 8 * 60 + 30, end: 10 * 60 },
        { start: 11 * 60, end: 12 * 60 }
    ]);
});

test('scoreSchedule differentiates morning, afternoon, fewest_days, and least_breaks modes', () => {
    // Schedule A: 3 morning days, 0 breaks, 8:30-10:30
    const schedMorning = [
        makeSection('M1', '1', 'ح ن ث 08:30 09:30'),
        makeSection('M2', '1', 'ح ن ث 09:30 10:30')
    ];
    // Schedule B: 2 afternoon days, 60m break, 1:00-4:00 PM
    const schedAfternoon = [
        makeSection('M1', '2', 'ن ر 01:00 02:00'),
        makeSection('M2', '2', 'ن ر 03:00 04:00')
    ];

    assert.ok(scoreSchedule(schedMorning, 'morning').total < scoreSchedule(schedAfternoon, 'morning').total);
    assert.ok(scoreSchedule(schedAfternoon, 'afternoon').total < scoreSchedule(schedMorning, 'afternoon').total);
    assert.ok(scoreSchedule(schedAfternoon, 'fewest_days').total < scoreSchedule(schedMorning, 'fewest_days').total);
    assert.ok(scoreSchedule(schedMorning, 'least_breaks').total < scoreSchedule(schedAfternoon, 'least_breaks').total);
});

test('solveSchedules returns true Top-K, filters closed/excluded days, and reports pairwise & 3-way conflicts', () => {
    const c1 = [
        makeSection('C1', '1', 'ح 08:00 09:00', 'مغلقة'),
        makeSection('C1', '2', 'ح 09:00 10:00', 'متاحة'),
        makeSection('C1', '3', 'ن 09:00 10:00', 'متاحة')
    ];
    const c2 = [
        makeSection('C2', '1', 'ح 10:00 11:00', 'متاحة'),
        makeSection('C2', '2', 'ح 12:00 01:00', 'متاحة')
    ];

    // Open-only & Top-1 should pick the 0-break schedule (C1 sec 2 + C2 sec 1)
    const res = solveSchedules([c1, c2], { maxSchedules: 1, openOnly: true, sortMode: 'balanced' });
    assert.equal(res.scoredSchedules.length, 1);
    assert.equal(res.scoredSchedules[0].score.breaks, 0);
    assert.equal(res.wasCapped, true);

    // Excluded day 'ح' leaves C2 with 0 sections -> filtered_out
    const filteredRes = solveSchedules([c1, c2], { excludedDays: ['ح'] });
    assert.equal(filteredRes.conflictReason, 'filtered_out');
    assert.deepEqual(filteredRes.filteredOutCourses, ['C2']);

    // 3-way conflict: each pair can coexist, but all 3 cannot
    const x = [makeSection('X', '1', 'ح 08:00 09:00'), makeSection('X', '2', 'ن 08:00 09:00')];
    const y = [makeSection('Y', '1', 'ح 08:00 09:00'), makeSection('Y', '2', 'ن 08:00 09:00')];
    const z = [makeSection('Z', '1', 'ح 08:00 09:00'), makeSection('Z', '2', 'ن 08:00 09:00')];
    const threeWay = solveSchedules([x, y, z]);
    assert.equal(threeWay.totalFound, 0);
    assert.equal(threeWay.conflictReason, 'multi_way');
});

test('getSectionMode distinguishes onsite, blended (مدمج / ON LINE), and pure online', () => {
    const pureOnline = makeSection('ON1', '1', 'ح ن 04:00 05:00', 'متاحة', 'ON LINE 1');
    assert.equal(getSectionMode(pureOnline), 'online');
    assert.equal(isOnlineSection(pureOnline), true);
    assert.equal(isBlendedSection(pureOnline), false);

    const blendedSpace = makeSection('BL1', '1', 'ح ن 10:30 12:30', 'متاحة', 'E304 || ON LINE');
    blendedSpace['ملاحظات'] = 'مدمج';
    assert.equal(getSectionMode(blendedSpace), 'blended');
    assert.equal(isOnlineSection(blendedSpace), false);
    assert.equal(isBlendedSection(blendedSpace), true);

    const blendedMixed = makeSection('BL2', '1', 'ث ر 10:00 11:30', 'متاحة', 'online || 203');
    assert.equal(getSectionMode(blendedMixed), 'blended');
    assert.equal(isOnlineSection(blendedMixed), false);

    const onsite = makeSection('OS1', '1', 'ح ث 09:00 10:00', 'متاحة', 'قاعة 101');
    assert.equal(getSectionMode(onsite), 'onsite');
    assert.equal(isOnlineSection(onsite), false);
});

test('parseSlotPairMinutes resolves noon-crossing, morning, 07:xx clinical, 06:xx evening, and 24h slots', () => {
    assert.deepEqual(parseSlotPairMinutes('11:30', '01:00', 'blended'), { start: 11 * 60 + 30, end: 13 * 60 });
    assert.deepEqual(parseSlotPairMinutes('10:00', '11:30', 'blended'), { start: 10 * 60, end: 11 * 60 + 30 });
    assert.deepEqual(parseSlotPairMinutes('10:00', '11:20', 'online'), { start: 10 * 60, end: 11 * 60 + 20 });
    assert.deepEqual(parseSlotPairMinutes('07:00', '10:00', 'onsite'), { start: 7 * 60, end: 10 * 60 });
    assert.deepEqual(parseSlotPairMinutes('07:30', '07:30', 'onsite'), { start: 7 * 60 + 30, end: 19 * 60 + 30 });
    assert.deepEqual(parseSlotPairMinutes('06:00', '07:30', 'online'), { start: 18 * 60, end: 19 * 60 + 30 });
    assert.deepEqual(parseSlotPairMinutes('14:30', '17:30', 'onsite'), { start: 14 * 60 + 30, end: 17 * 60 + 30 });
});

test('blended morning/noon sections conflict with overlapping onsite sections', () => {
    const blended = parseSectionSlots({
        'اسم المادة': 'BL',
        'ش.': '1',
        'رقم المادة': 'B101',
        'س.': '3',
        'الاوقات': 'ح ن 11:30 01:00',
        'القاعات': '7ج / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج'
    });
    const onsite = makeSection('OS', '1', 'ح ن 12:00 01:00');
    assert.equal(checkConflict(blended, onsite), true);
});

test('countBreakMinutes merges overlapping slots before computing gaps', () => {
    const s = makeSection('M', '1', 'ح 08:30 11:30 || ح 09:00 10:00 || ح 11:30 12:30');
    assert.equal(countBreakMinutes([s]), 0);
});

test('parseMultiSlots handles consecutive time pairs on shared days', () => {
    assert.deepEqual(parseMultiSlots('ح ث 08:30 09:30 10:30 11:30'), [
        { days: ['ح', 'ث'], start: '08:30', end: '09:30' },
        { days: ['ح', 'ث'], start: '10:30', end: '11:30' }
    ]);
});

test('filterCourseSections handles undefined options and filters blended excludedDays', () => {
    const blended = parseSectionSlots({
        'اسم المادة': 'BL',
        'ش.': '1',
        'رقم المادة': 'B101',
        'س.': '3',
        'الاوقات': 'خ 10:00 11:00',
        'القاعات': 'ONLINE || 203',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج'
    });
    assert.equal(filterCourseSections([blended]).length, 1);
    assert.equal(filterCourseSections([blended], { excludedDays: ['خ'] }).length, 0);
});

test('solveSchedules terminates on timeout even when zero valid schedules exist', () => {
    const courses = Array.from({ length: 10 }, (_, ci) =>
        Array.from({ length: 4 }, (__, si) =>
            makeSection(`C${ci}`, String(si + 1), 'ح 09:00 10:00')
        )
    );
    const res = solveSchedules(courses, { timeLimitMs: 1 });
    assert.equal(res.totalFound, 0);
    assert.ok(res.conflictReason === 'pairwise' || res.conflictReason === 'timeout');
});

test('cleanCourseName strips tatweel and collapses spaces while preserving Arabic letters', () => {
    assert.equal(cleanCourseName('  الثقــافة   الاسلامية  '), 'الثقافة الاسلامية');
    assert.equal(cleanCourseName('إحصـاء  وإحتمالات'), 'إحصاء وإحتمالات');
    assert.equal(cleanCourseName(null), '');
});

test('buildCourseCatalog keeps distinct plan codes separate, collapses identical duplicates, and sorts by normalized name', () => {
    const rawSections = [
        // Distinct study-plan codes for same course in same dept (different schedules)
        { 'القسم': 'العلوم الأساسية', 'رقم المادة': '30202101', 'اسم المادة': 'التفاضل والتكامل (1)', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح ن ث 09:00 10:00', 'القاعات': '101', 'الحالة': 'متاحة', 'ملاحظات': '' },
        { 'القسم': 'العلوم الأساسية', 'رقم المادة': '71602131', 'اسم المادة': 'التفـاضل والتكامل (1)', 'س.': '3', 'ش.': '1', 'الاوقات': 'ن ر 11:00 12:30', 'القاعات': '102', 'الحالة': 'متاحة', 'ملاحظات': '' },

        // Same name & schedule in same dept, but DIFFERENT credit hours -> must stay separate
        { 'القسم': 'الهندسة المدنية', 'رقم المادة': '020112235', 'اسم المادة': 'الميكانيكا الانشائية', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح ن ث ر 11:30 01:00', 'القاعات': '1026', 'الحالة': 'متاحة', 'ملاحظات': '' },
        { 'القسم': 'الهندسة المدنية', 'رقم المادة': 'L60207260', 'اسم المادة': 'الميكانيكا الانشائية', 'س.': '2', 'ش.': '1', 'الاوقات': 'ح ن ث ر 11:30 01:00', 'القاعات': '1026', 'الحالة': 'متاحة', 'ملاحظات': '' },

        // Same name & schedule in same dept, but DIFFERENT open/closed status -> must stay separate
        { 'القسم': 'العلوم التربوية', 'رقم المادة': '022001113', 'اسم المادة': 'العمل الجماعي التطوعي', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح ث 08:30 10:30', 'القاعات': '5ج', 'الحالة': 'متاحة', 'ملاحظات': '' },
        { 'القسم': 'العلوم التربوية', 'رقم المادة': 'L61802142', 'اسم المادة': 'العمل الجماعي التطوعي', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح ث 08:30 10:30', 'القاعات': '5ج', 'الحالة': 'مغلقة', 'ملاحظات': '' },

        // Truly identical offerings in same dept (even with reordered || sub-slots & tatweel) -> must collapse
        { 'القسم': 'العلوم التربوية', 'رقم المادة': 'L61901252', 'اسم المادة': 'أحكام المعاملات', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح ث 12:00 02:00 || ن ر 12:00 01:00', 'القاعات': '8ب', 'الحالة': 'متاحة', 'ملاحظات': '' },
        { 'القسم': 'العلوم التربوية', 'رقم المادة': '021501271', 'اسم المادة': 'احكام المعـاملات', 'س.': '3', 'ش.': '1', 'الاوقات': 'ن ر 12:00 01:00 || ح ث 12:00 02:00', 'القاعات': '8ب', 'الحالة': 'متاحة', 'ملاحظات': '' },

        // Identical offering in a DIFFERENT dept -> must NOT collapse across departments
        { 'القسم': 'قسم آخر', 'رقم المادة': '99901271', 'اسم المادة': 'احكام المعاملات', 'س.': '3', 'ش.': '1', 'الاوقات': 'ن ر 12:00 01:00 || ح ث 12:00 02:00', 'القاعات': '8ب', 'الحالة': 'متاحة', 'ملاحظات': '' }
    ];

    const catalog = buildCourseCatalog(rawSections);

    // 1. Distinct plan codes stay separate and are marked hasSiblingPlan
    assert.ok(catalog.coursesByKey['30202101::العلوم الأساسية']);
    assert.ok(catalog.coursesByKey['71602131::العلوم الأساسية']);
    assert.equal(catalog.courseMetaByKey['30202101::العلوم الأساسية'].hasSiblingPlan, true);
    assert.equal(catalog.courseMetaByKey['71602131::العلوم الأساسية'].hasSiblingPlan, true);
    assert.equal(catalog.courseMetaByKey['71602131::العلوم الأساسية'].name, 'التفاضل والتكامل (1)');

    // 2. Different credit hours stay separate
    assert.ok(catalog.coursesByKey['020112235::الهندسة المدنية']);
    assert.ok(catalog.coursesByKey['L60207260::الهندسة المدنية']);

    // 3. Different open/closed status stay separate
    assert.ok(catalog.coursesByKey['022001113::العلوم التربوية']);
    assert.ok(catalog.coursesByKey['L61802142::العلوم التربوية']);

    // 4. Truly identical offerings collapse to sorted first code ('021501271') with alias mapping
    const collapsedKey = '021501271::العلوم التربوية';
    assert.ok(catalog.coursesByKey[collapsedKey]);
    assert.equal(catalog.coursesByKey['L61901252::العلوم التربوية'], undefined);
    assert.equal(catalog.aliasKeyToCanonical['L61901252::العلوم التربوية'], collapsedKey);
    assert.deepEqual(catalog.courseMetaByKey[collapsedKey].codes, ['021501271', 'L61901252']);
    assert.equal(catalog.coursesByKey[collapsedKey].length, 1);
    assert.equal(catalog.courseMetaByKey[collapsedKey].hasSiblingPlan, false);

    // 5. Different department stays separate
    assert.ok(catalog.coursesByKey['99901271::قسم آخر']);

    // 6. Sorted by normalized Arabic name inside department ('احكام المعاملات' before 'العمل الجماعي التطوعي')
    const eduKeys = catalog.coursesByDept['العلوم التربوية'];
    assert.equal(eduKeys[0], collapsedKey);
    assert.equal(eduKeys[1], '022001113::العلوم التربوية');
});

test('getSectionMode handles numbered/typo online rooms and parseSlotPairMinutes handles 07:00-07:50 online', () => {
    const irbidOnline1 = makeSection('ON_A', '1', 'ح ن ث ر 09:30 11:30', 'متاحة', 'ON LINE-- || ON LINE1');
    irbidOnline1['ملاحظات'] = 'عن بعد';
    assert.equal(getSectionMode(irbidOnline1), 'online');

    const irbidOnline2 = makeSection('ON_B', '2', 'ح ث 01:30 03:30', 'متاحة', 'ON LINE15 || ON LINE..');
    irbidOnline2['ملاحظات'] = 'عن بعد';
    assert.equal(getSectionMode(irbidOnline2), 'online');

    const typoOnline = makeSection('ON_C', '1', 'ح ث 10:00 11:30', 'متاحة', 'ON NLINEE');
    assert.equal(getSectionMode(typoOnline), 'online');

    assert.deepEqual(parseSlotPairMinutes('07:00', '07:50', 'online'), { start: 19 * 60, end: 19 * 60 + 50 });
});

test('buildCourseCatalog keeps distinct section counts and rooms separate', () => {
    const rawSections = [
        { 'القسم': 'الميكانيك', 'رقم المادة': '020202291', 'اسم المادة': 'التدريب', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح 08:30 12:30', 'القاعات': 'ميدان تدريب/ميكانيك', 'الحالة': 'متاحة', 'ملاحظات': 'وجاهي' },
        { 'القسم': 'الميكانيك', 'رقم المادة': '020301291', 'اسم المادة': 'التدريب', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح 08:30 12:30', 'القاعات': 'ميدان تدريب/ميكانيك', 'الحالة': 'متاحة', 'ملاحظات': 'وجاهي' },
        { 'القسم': 'الميكانيك', 'رقم المادة': '020301291', 'اسم المادة': 'التدريب', 'س.': '3', 'ش.': '2', 'الاوقات': 'ح 08:30 12:30', 'القاعات': 'ميدان تدريب/ميكاترونيكس', 'الحالة': 'متاحة', 'ملاحظات': 'وجاهي' }
    ];
    const catalog = buildCourseCatalog(rawSections);
    assert.ok(catalog.coursesByKey['020202291::الميكانيك']);
    assert.ok(catalog.coursesByKey['020301291::الميكانيك']);
    assert.equal(catalog.coursesByKey['020301291::الميكانيك'].length, 2);
});

test('solveSchedules auto-parses raw sections, excludes cancelled, and respects per-slot online mode on blended courses', () => {
    const blended = parseSectionSlots({
        'اسم المادة': 'BL',
        'ش.': '1',
        'رقم المادة': 'BL1',
        'س.': '3',
        'الاوقات': 'ن ر 11:30 01:30 || خ 05:00 07:00',
        'نمط الاوقات': 'onsite || online',
        'القاعات': '6ج / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج'
    });
    const onsite = {
        'اسم المادة': 'OS',
        'ش.': '1',
        'رقم المادة': 'OS1',
        'س.': '3',
        'الاوقات': 'ن ر 01:30 02:30',
        'القاعات': '101',
        'الحالة': 'متاحة',
        'ملاحظات': 'وجاهي'
    };
    const cancelled = {
        'اسم المادة': 'OS',
        'ش.': '2',
        'رقم المادة': 'OS1',
        'س.': '3',
        'الاوقات': 'ح ث 08:00 09:00',
        'القاعات': '102',
        'الحالة': 'ملغاة',
        'ملاحظات': 'وجاهي'
    };

    // Excluding Thursday ('خ') should NOT filter out blended because Thursday slot is online,
    // and breaks should be 0 because online slot is excluded from campus breaks.
    const res = solveSchedules([[blended], [onsite, cancelled]], { excludedDays: ['خ'] });
    assert.equal(res.totalFound, 1);
    assert.equal(res.scoredSchedules[0].score.days, 2);
    assert.equal(res.scoredSchedules[0].score.breaks, 0);

    // Online slot on Thursday still conflicts with another Thursday evening class
    const thursEvening = makeSection('TH', '1', 'خ 05:30 06:30');
    assert.equal(checkConflict(blended, thursEvening), true);
});

test('parseSlotPairMinutes and parseSectionSlots reject out-of-range and inverted time pairs', () => {
    assert.deepEqual(parseSlotPairMinutes('25:90', '26:00', 'onsite'), { start: 0, end: 0 });
    assert.deepEqual(parseSlotPairMinutes('14:00', '13:00', 'onsite'), { start: 0, end: 0 });

    const malformed = parseSectionSlots({
        'اسم المادة': 'BAD',
        'ش.': '1',
        'رقم المادة': 'BAD1',
        'س.': '3',
        'الاوقات': 'ح 25:90 26:00 || ن 14:00 13:00 || ث 09:00 10:00',
        'القاعات': '101',
        'الحالة': 'متاحة',
        'ملاحظات': ''
    });
    assert.equal(malformed._parsedSlots.length, 1);
    assert.deepEqual(malformed._parsedSlots[0].days, ['ث']);
});


test('getSectionId returns stable identifier for a section', () => {
    const s = makeSection('CS101', '2', 'ح ث 09:30 10:30');
    assert.equal(getSectionId(s), 'CS101|2|ح ث 09:30 10:30');
});

test('filterCourseSections enforces minStartMinutes and maxEndMinutes on on-site slots only', () => {
    const early = makeSection('CS101', '1', 'ح 08:00 09:00');
    const mid = makeSection('CS101', '2', 'ح 10:00 11:00');
    const late = makeSection('CS101', '3', 'ح 16:00 17:30');
    const onlineEarly = makeSection('CS101', '4', 'ن 08:00 09:00', 'متاحة', 'online');

    const filtered = filterCourseSections([early, mid, late, onlineEarly], {
        minStartMinutes: 9 * 60,
        maxEndMinutes: 15 * 60
    });
    assert.deepEqual(filtered.map(s => s['ش.']), ['2', '4']);
});

test('solveSchedules respects pinnedSections and excludedSections per course', () => {
    const a1 = makeSection('A', '1', 'ح 08:00 09:00');
    a1._courseKey = 'A::CS';
    const a2 = makeSection('A', '2', 'ح 10:00 11:00');
    a2._courseKey = 'A::CS';
    const b1 = makeSection('B', '1', 'ح 08:00 09:00');
    b1._courseKey = 'B::CS';
    const b2 = makeSection('B', '2', 'ح 12:00 13:00');
    b2._courseKey = 'B::CS';

    const pinnedRes = solveSchedules([[a1, a2], [b1, b2]], {
        pinnedSections: { 'A::CS': getSectionId(a1) }
    });
    assert.equal(pinnedRes.totalFound, 1);
    assert.equal(pinnedRes.validSchedules[0][0]['ش.'], '1');
    assert.equal(pinnedRes.validSchedules[0][1]['ش.'], '2');

    const excludedAllRes = solveSchedules([[a1, a2]], {
        excludedSections: { 'A::CS': [getSectionId(a1), getSectionId(a2)] }
    });
    assert.equal(excludedAllRes.totalFound, 0);
    assert.equal(excludedAllRes.conflictReason, 'filtered_out');
});

test('solveSchedules stops early on unsolvable multi-course input when maxEvaluations is small', () => {
    // 5 courses competing for 4 identical time slots: pairwise compatible, multi-way unsolvable
    const slots = ['ح 08:00 09:00', 'ح 09:00 10:00', 'ح 10:00 11:00', 'ح 11:00 12:00'];
    const courses = ['A', 'B', 'C', 'D', 'E'].map(name =>
        slots.map((time, idx) => makeSection(name, String(idx + 1), time))
    );

    const res = solveSchedules(courses, {
        maxEvaluations: 5,
        timeLimitMs: 5000
    });
    assert.equal(res.totalFound, 0);
    assert.equal(res.stoppedEarly, true);
    assert.equal(res.conflictReason, 'timeout');
});

test('parseSlotPairMinutes handles 00:xx start times without adding 12h to end hour', () => {
    assert.deepEqual(parseSlotPairMinutes('00:30', '01:30', 'onsite'), { start: 30, end: 90 });
    assert.deepEqual(parseSlotPairMinutes('00:30', '00:15', 'onsite'), { start: 0, end: 0 });
});

test('buildCourseCatalog disambiguates getSectionId for colliding code/section/times with different rooms or lecturers', () => {
    const rawSections = [
        { 'القسم': 'الحاسوب', 'رقم المادة': 'CS201', 'اسم المادة': 'تراكيب البيانات', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح ث 09:00 10:00', 'القاعات': '101', 'المحاضرين': 'د. أحمد', 'الحالة': 'متاحة', 'ملاحظات': '' },
        { 'القسم': 'الحاسوب', 'رقم المادة': 'CS201', 'اسم المادة': 'تراكيب البيانات', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح ث 09:00 10:00', 'القاعات': '102', 'المحاضرين': 'د. سارة', 'الحالة': 'متاحة', 'ملاحظات': '' },
        { 'القسم': 'الحاسوب', 'رقم المادة': 'CS201', 'اسم المادة': 'تراكيب البيانات', 'س.': '3', 'ش.': '2', 'الاوقات': 'ح ث 11:00 12:00', 'القاعات': '103', 'المحاضرين': 'د. خالد', 'الحالة': 'متاحة', 'ملاحظات': '' }
    ];
    const catalog = buildCourseCatalog(rawSections);
    const secs = catalog.coursesByKey['CS201::الحاسوب'];
    assert.equal(secs.length, 3);
    assert.notEqual(getSectionId(secs[0]), getSectionId(secs[1]));
    assert.equal(getSectionId(secs[2]), 'CS201|2|ح ث 11:00 12:00');
});

test('solveSchedules short-circuits on pairwise conflicts before backtracking and handles TBA/unscheduled sections', () => {
    const compatibleCourses = ['C1', 'C2', 'C3', 'C4'].map((name, ci) =>
        Array.from({ length: 5 }, (_, si) =>
            makeSection(name, String(si + 1), `ن ${8 + ci}:00 ${9 + ci}:00`)
        )
    );
    const confX = Array.from({ length: 6 }, (_, i) => makeSection('X', String(i + 1), 'ح 08:00 09:00'));
    const confY = Array.from({ length: 6 }, (_, i) => makeSection('Y', String(i + 1), 'ح 08:00 09:00'));

    // With sufficient budget for pairwise pre-check, reports pairwise immediately without stoppedEarly
    const res = solveSchedules([...compatibleCourses, confX, confY], { maxEvaluations: 20, timeLimitMs: 5000 });
    assert.equal(res.totalFound, 0);
    assert.equal(res.stoppedEarly, false);
    assert.equal(res.conflictReason, 'pairwise');
    assert.deepEqual(res.incompatiblePairTuples, [['X', 'Y']]);
    assert.deepEqual(res.incompatiblePairs, ['X | Y']);

    // R2-013: Pairwise pre-check enforces maxEvaluations and returns stoppedEarly + timeout
    const resPairwiseBudget = solveSchedules([...compatibleCourses, confX, confY], { maxEvaluations: 1, timeLimitMs: 5000 });
    assert.equal(resPairwiseBudget.totalFound, 0);
    assert.equal(resPairwiseBudget.stoppedEarly, true);
    assert.equal(resPairwiseBudget.wasCapped, true);
    assert.equal(resPairwiseBudget.conflictReason, 'timeout');

    // An unscheduled (0-slot) section makes its course compatible with all others
    const unscheduled = makeSection('X', '7', '');
    const withTba = solveSchedules([[...confX, unscheduled], confY]);
    assert.equal(withTba.totalFound, 6);
    assert.equal(withTba.conflictReason, '');
});

test('solveSchedules enforces inner-loop maxEvaluations and timeLimitMs on large conflicting lists', () => {
    const courseA = Array.from({ length: 200 }, (_, i) => makeSection('A', String(i + 1), 'ح 08:00 09:00'));
    courseA.push(makeSection('A', '201', 'ح 10:00 11:00'));
    const courseB = Array.from({ length: 1000 }, (_, i) => makeSection('B', String(i + 1), 'ح 08:00 09:00'));

    // Pairwise compatible (A:201 with B:*), but inner loop hits maxEvaluations when evaluating B
    const resBudget = solveSchedules([courseA, courseB], { maxEvaluations: 50, timeLimitMs: 5000 });
    assert.equal(resBudget.stoppedEarly, true);
    assert.equal(resBudget.wasCapped, true);

    // Three-way conflict across large section lists hits timeLimitMs inside inner loop
    const big1 = Array.from({ length: 500 }, (_, i) => makeSection('B1', String(i + 1), i === 0 ? 'ح 08:00 09:00' : 'ن 08:00 09:00'));
    const big2 = Array.from({ length: 500 }, (_, i) => makeSection('B2', String(i + 1), i === 0 ? 'ح 08:00 09:00' : 'ن 08:00 09:00'));
    const big3 = Array.from({ length: 500 }, (_, i) => makeSection('B3', String(i + 1), i === 0 ? 'ح 08:00 09:00' : 'ن 08:00 09:00'));
    const resTimeout = solveSchedules([big1, big2, big3], { maxEvaluations: 10000000, timeLimitMs: 1 });
    assert.equal(resTimeout.totalFound, 0);
    assert.equal(resTimeout.stoppedEarly, true);
    assert.equal(resTimeout.conflictReason, 'timeout');
});

test('parseSectionSlots aligns نمط الاوقات by || block across multi-pair and unparsed leading blocks', () => {
    const multiPair = parseSectionSlots({
        'اسم المادة': 'MP',
        'ش.': '1',
        'رقم المادة': 'MP1',
        'س.': '3',
        'الاوقات': 'ح ث 08:30 09:30 10:30 11:30 || ن 05:00 06:00',
        'نمط الاوقات': 'onsite || online',
        'القاعات': '101 / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج'
    });
    assert.equal(multiPair._parsedSlots.length, 3);
    assert.equal(multiPair._parsedSlots[0].isOnline, false);
    assert.equal(multiPair._parsedSlots[1].isOnline, false);
    assert.equal(multiPair._parsedSlots[2].isOnline, true);

    const unparsedPrefix = parseSectionSlots({
        'اسم المادة': 'UP',
        'ش.': '1',
        'رقم المادة': 'UP1',
        'س.': '3',
        'الاوقات': 'غير محدد || ن 05:00 06:00',
        'نمط الاوقات': 'onsite || online',
        'القاعات': '101 / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج'
    });
    assert.equal(unparsedPrefix._parsedSlots.length, 1);
    assert.equal(unparsedPrefix._parsedSlots[0].isOnline, true);
});

test('parseSectionSlots blended evening fallback marks >=17:00 slots online when نمط الاوقات is empty', () => {
    const synthetic = parseSectionSlots({
        'اسم المادة': 'BL_FALLBACK',
        'ش.': '1',
        'رقم المادة': 'BLF1',
        'س.': '3',
        'الاوقات': 'ن ر 11:30 01:30 || ح ث 11:30 01:30 || ر 05:00 07:00',
        'القاعات': '6ج / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج',
        'نمط الاوقات': ''
    });
    assert.equal(synthetic._parsedSlots.length, 3);
    assert.equal(synthetic._parsedSlots[0].isOnline, false);
    assert.equal(synthetic._parsedSlots[1].isOnline, false);
    assert.equal(synthetic._parsedSlots[2].isOnline, true);
    assert.equal(countBreakMinutes([synthetic]), 0);

    // Pure evening blended without daytime slot should not infer online automatically
    const eveningOnly = parseSectionSlots({
        'اسم المادة': 'BL_EVENING',
        'ش.': '1',
        'رقم المادة': 'BLE1',
        'س.': '3',
        'الاوقات': 'ر 05:00 07:00',
        'القاعات': '6ج / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج',
        'نمط الاوقات': ''
    });
    assert.equal(eveningOnly._parsedSlots[0].isOnline, false);

    // Verify real bundled CSV rows: alia_2.csv:12 and zarqa_3.csv:6
    const parseLine = (line) => {
        const out = [];
        let cur = '';
        let inQ = false;
        for (let i = 0; i < line.length; i++) {
            const c = line[i];
            if (c === '"') {
                if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
                else inQ = !inQ;
            } else if (c === ',' && !inQ) { out.push(cur); cur = ''; }
            else cur += c;
        }
        out.push(cur);
        return out;
    };
    const loadRow = (file, lineNumber) => {
        const lines = fs.readFileSync(path.join(__dirname, '..', 'public', 'data', file), 'utf8')
            .replace(/^\uFEFF/, '')
            .split(/\r?\n/);
        const headers = parseLine(lines[0]);
        const vals = parseLine(lines[lineNumber - 1]);
        const row = {};
        headers.forEach((h, i) => { row[h] = vals[i] || ''; });
        return parseSectionSlots(row);
    };

    const aliaRow12 = loadRow('alia_2.csv', 12);
    assert.equal(countBreakMinutes([aliaRow12]), 0);

    const zarqaRow6 = loadRow('zarqa_3.csv', 6);
    assert.equal(filterCourseSections([zarqaRow6], { maxEndMinutes: 960 }).length, 1);
});

test('parseSlotPairMinutes rejects non-07:xx equal pairs and getCourseName avoids keys[2] fallback', () => {
    assert.deepEqual(parseSlotPairMinutes('08:00', '08:00', 'onsite'), { start: 0, end: 0 });
    assert.deepEqual(parseSlotPairMinutes('12:30', '12:30', 'onsite'), { start: 0, end: 0 });
    assert.deepEqual(parseSlotPairMinutes('07:30', '07:30', 'onsite'), { start: 450, end: 1170 });
    assert.deepEqual(parseSlotPairMinutes('11:30', '01:30', 'onsite'), { start: 690, end: 810 });

    assert.equal(getCourseName({
        'الكلية': 'الهندسة',
        'القسم': 'الحاسوب',
        'رقم المادة': 'CS101',
        'اسم المادة': '12345',
        'س.': '3'
    }), '');
    assert.equal(getCourseName({ 'اسم المادة': '  تراكيب  البيانات  ' }), 'تراكيب البيانات');
    assert.equal(getCourseName(null), '');
});

test('normalizeAr strips Arabic diacritics and normalizes ة/ه alongside أإآ/ى/ـ', () => {
    assert.equal(
        normalizeAr('التمكين الاجتماعي للأسْرَةِ'),
        normalizeAr('التمكين الاجتماعي للاسره')
    );
    assert.equal(normalizeAr('مُحَاضَرَةٌ فـي الكِيمْيَاءِ الحيوية'), 'محاضره في الكيمياء الحيويه');
    assert.equal(normalizeAr('على'), 'علي');
    assert.equal(normalizeAr(null), '');
});

test('unit helpers: isClosedSection, getCourseKey, countDays, getTimeBounds, least_breaks, and edge solveSchedules', () => {
    assert.equal(isClosedSection({ 'الحالة': 'مغلقة' }), true);
    assert.equal(isClosedSection({ 'الحالة': ' متاحة ' }), false);

    assert.equal(getCourseKey({ 'رقم المادة': 'CS101', 'اسم المادة': 'برمجة', 'القسم': 'الحاسوب' }), 'CS101::الحاسوب');
    assert.equal(getCourseKey({ 'اسم المادة': 'برمجة' }), 'برمجة::أخرى');

    // countDays ignores online sections & online slots
    const onsite = makeSection('OS', '1', 'ح ن 08:00 09:00');
    const online = makeSection('ON', '1', 'ث ر خ 17:00 18:00', 'متاحة', 'online');
    assert.equal(countDays([onsite, online]), 2);

    // getTimeBounds weights avgStart by day count and falls back to online slots when no onsite slots exist
    const fourDayEarly = makeSection('E4', '1', 'ح ن ث ر 08:00 09:00'); // 4 days * 480
    const oneDayLate = makeSection('L1', '1', 'خ 13:00 14:00');         // 1 day * 780 -> (4*480 + 780)/5 = 540
    const boundsWeighted = getTimeBounds([fourDayEarly, oneDayLate]);
    assert.equal(boundsWeighted.earliest, 480);
    assert.equal(boundsWeighted.latest, 840);
    assert.equal(boundsWeighted.avgStart, 540);

    const boundsOnlineOnly = getTimeBounds([online]);
    assert.equal(boundsOnlineOnly.earliest, 1020);
    assert.equal(boundsOnlineOnly.latest, 1080);
    assert.equal(boundsOnlineOnly.avgStart, 1020);

    // least_breaks: fewer days beats earlier latest when breaks are tied
    const twoDaysZeroBreaks = [
        makeSection('D1', '1', 'ح ن 15:00 16:00'),
        makeSection('D2', '1', 'ح ن 16:00 17:00')
    ]; // 0 breaks, 2 days, latest = 1020
    const fourDaysZeroBreaks = [
        makeSection('F1', '1', 'ح ن ث ر 08:00 09:00'),
        makeSection('F2', '1', 'ح ن ث ر 09:00 10:00')
    ]; // 0 breaks, 4 days, latest = 600
    assert.ok(
        scoreSchedule(twoDaysZeroBreaks, 'least_breaks').total <
        scoreSchedule(fourDaysZeroBreaks, 'least_breaks').total
    );

    // Empty and single-course solveSchedules
    const emptyRes = solveSchedules([]);
    assert.equal(emptyRes.totalFound, 0);
    assert.equal(emptyRes.conflictReason, '');

    const tba = makeSection('TBA', '1', '');
    assert.equal(tba._parsedSlots.length, 0);
    const singleRes = solveSchedules([[tba]]);
    assert.equal(singleRes.totalFound, 1);
    assert.deepEqual(getTimeBounds([tba]), { earliest: 0, latest: 0, avgStart: 0, hasSlots: false });
});

test('R2-013 & R2-015: pairwise timeLimitMs/budget and lossless duplicate-conflict signature pruning', () => {
    // R2-013: pairwise pre-check respects maxEvaluations on many deduped sections
    const manyA = Array.from({ length: 40 }, (_, i) =>
        makeSection('MA', String(i + 1), `ح ${8 + Math.floor(i / 6)}:${String((i % 6) * 10).padStart(2, '0')} ${8 + Math.floor(i / 6)}:${String((i % 6) * 10 + 5).padStart(2, '0')}`)
    );
    const manyB = Array.from({ length: 40 }, (_, i) =>
        makeSection('MB', String(i + 1), `ن ${8 + Math.floor(i / 6)}:${String((i % 6) * 10).padStart(2, '0')} ${8 + Math.floor(i / 6)}:${String((i % 6) * 10 + 5).padStart(2, '0')}`)
    );
    const manyC = Array.from({ length: 40 }, (_, i) =>
        makeSection('MC', String(i + 1), `ث ${8 + Math.floor(i / 6)}:${String((i % 6) * 10).padStart(2, '0')} ${8 + Math.floor(i / 6)}:${String((i % 6) * 10 + 5).padStart(2, '0')}`)
    );
    const pairwiseStop = solveSchedules([manyA, manyB, manyC], { maxEvaluations: 1 });
    assert.equal(pairwiseStop.stoppedEarly, true);
    assert.equal(pairwiseStop.conflictReason, 'timeout');

    // R2-013: pairwise pre-check checks elapsed timeLimitMs when maxEvaluations is huge
    const origNow = Date.now;
    const overlapA = Array.from({ length: 40 }, (_, i) => {
        const sh = 8 + Math.floor(i / 6);
        const sm = (i % 6) * 2;
        return makeSection('OA', String(i + 1), `ح ${String(sh).padStart(2, '0')}:${String(sm).padStart(2, '0')} 20:00`);
    });
    const overlapB = Array.from({ length: 40 }, (_, i) => {
        const sh = 8 + Math.floor(i / 6);
        const sm = (i % 6) * 2;
        return makeSection('OB', String(i + 1), `ح ${String(sh).padStart(2, '0')}:${String(sm).padStart(2, '0')} 20:01`);
    });
    let calls = 0;
    Date.now = () => {
        calls++;
        return calls === 1 ? 1000 : 10000;
    };
    try {
        const resTime = solveSchedules([overlapA, overlapB], { maxEvaluations: 100000, timeLimitMs: 1 });
        assert.equal(resTime.stoppedEarly, true);
        assert.equal(resTime.conflictReason, 'timeout');
    } finally {
        Date.now = origNow;
    }

    // R2-015: 100 duplicate conflicting sections must NOT exhaust maxEvaluations before reaching a valid section
    const blocker = [makeSection('BLK', '1', 'ح 08:00 09:00')];
    const dupsThenValid = [
        ...Array.from({ length: 100 }, (_, i) => makeSection('DUP', String(i + 1), 'ح 08:00 09:00')),
        makeSection('DUP', '101', 'ن 10:00 11:00')
    ];
    const resPruned = solveSchedules([blocker, dupsThenValid], { maxEvaluations: 10, timeLimitMs: 5000 });
    assert.equal(resPruned.stoppedEarly, false);
    assert.equal(resPruned.totalFound, 1);
    assert.equal(resPruned.validSchedules[0][1]['ش.'], '101');
});

test('R2-014: parseSectionSlots preserves positional alignment with empty نمط الاوقات and empty time blocks', () => {
    // Leading empty mode token: ' || online'
    const case1 = parseSectionSlots({
        'اسم المادة': 'R2_014_A',
        'ش.': '1',
        'رقم المادة': 'R2014A',
        'س.': '3',
        'الاوقات': 'ح 08:30 10:00 || ر 05:00 07:00',
        'نمط الاوقات': ' || online',
        'القاعات': '101 / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج'
    });
    assert.equal(case1._parsedSlots.length, 2);
    assert.equal(case1._parsedSlots[0].isOnline, false);
    assert.equal(case1._parsedSlots[1].isOnline, true);

    // Middle empty time block with matching non-empty mode count
    const case2 = parseSectionSlots({
        'اسم المادة': 'R2_014_B',
        'ش.': '1',
        'رقم المادة': 'R2014B',
        'س.': '3',
        'الاوقات': 'ح 08:30 10:00 || || ر 05:00 07:00',
        'نمط الاوقات': 'onsite || online',
        'القاعات': '101 / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج'
    });
    assert.equal(case2._parsedSlots.length, 2);
    assert.equal(case2._parsedSlots[0].isOnline, false);
    assert.equal(case2._parsedSlots[1].isOnline, true);
});

test('R2-021: parseSlotPairMinutes midnight end, online 07:30-07:30, onsite 07:00-07:50, and blended 07:xx fallback', () => {
    assert.deepEqual(parseSlotPairMinutes('22:00', '00:00', 'onsite'), { start: 22 * 60, end: 24 * 60 });
    assert.deepEqual(parseSlotPairMinutes('07:30', '00:00', 'onsite'), { start: 7 * 60 + 30, end: 24 * 60 });
    assert.deepEqual(parseSlotPairMinutes('00:00', '00:00', 'onsite'), { start: 0, end: 0 });
    assert.deepEqual(parseSlotPairMinutes('07:30', '07:30', 'online'), { start: 0, end: 0 });
    assert.deepEqual(parseSlotPairMinutes('07:30', '07:30', 'onsite'), { start: 7 * 60 + 30, end: 19 * 60 + 30 });
    assert.deepEqual(parseSlotPairMinutes('07:00', '07:50', 'onsite'), { start: 7 * 60, end: 7 * 60 + 50 });
    assert.deepEqual(parseSlotPairMinutes('07:00', '07:50', 'online'), { start: 19 * 60, end: 19 * 60 + 50 });

    // Blended 07:xx evening fallback when slotModes is empty alongside daytime 08:00..16:59 slot
    const blended7 = parseSectionSlots({
        'اسم المادة': 'BL7',
        'ش.': '1',
        'رقم المادة': 'BL7',
        'س.': '3',
        'الاوقات': 'ح ث 09:00 10:00 || ر 07:00 08:30',
        'نمط الاوقات': '',
        'القاعات': '101 / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج'
    });
    assert.equal(blended7._parsedSlots.length, 2);
    assert.equal(blended7._parsedSlots[0].isOnline, false);
    assert.equal(blended7._parsedSlots[1].isOnline, true);
    assert.equal(blended7._parsedSlots[1].start, 19 * 60);
    assert.equal(blended7._parsedSlots[1].end, 20 * 60 + 30);

    // 07:30-07:30 should NOT trigger the blended evening fallback
    const blended7Eq = parseSectionSlots({
        'اسم المادة': 'BL7EQ',
        'ش.': '1',
        'رقم المادة': 'BL7EQ',
        'س.': '3',
        'الاوقات': 'ح ث 09:00 10:00 || ر 07:30 07:30',
        'نمط الاوقات': '',
        'القاعات': '101 / ONLINE',
        'الحالة': 'متاحة',
        'ملاحظات': 'مدمج'
    });
    assert.equal(blended7Eq._parsedSlots[1].isOnline, false);
});

test('R2-022: buildCourseCatalog distinguishes isOnline in collapse signature and guarantees unique getSectionId', () => {
    // Two courses identical except one has onsite slot and one has online slot -> MUST NOT collapse
    const rawDistinctMode = [
        { 'القسم': 'الحاسوب', 'رقم المادة': 'C100', 'اسم المادة': 'مادة تجريبية', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح 08:00 09:00 || ن 05:00 06:00', 'نمط الاوقات': 'onsite || online', 'القاعات': '101 / ONLINE', 'الحالة': 'متاحة', 'ملاحظات': 'مدمج' },
        { 'القسم': 'الحاسوب', 'رقم المادة': 'C200', 'اسم المادة': 'مادة تجريبية', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح 08:00 09:00 || ن 05:00 06:00', 'نمط الاوقات': 'online || onsite', 'القاعات': '101 / ONLINE', 'الحالة': 'متاحة', 'ملاحظات': 'مدمج' }
    ];
    const modeCatalog = buildCourseCatalog(rawDistinctMode);
    assert.ok(modeCatalog.coursesByKey['C100::الحاسوب']);
    assert.ok(modeCatalog.coursesByKey['C200::الحاسوب']);

    // Same baseId with different status/slotModes and exact ties -> all unique getSectionId
    const rawCollisions = [
        { 'القسم': 'الحاسوب', 'رقم المادة': 'C300', 'اسم المادة': 'مادة مكررة', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح 08:00 09:00', 'نمط الاوقات': 'onsite', 'القاعات': '101', 'المحاضرين': 'د. أ', 'الحالة': 'متاحة', 'ملاحظات': '' },
        { 'القسم': 'الحاسوب', 'رقم المادة': 'C300', 'اسم المادة': 'مادة مكررة', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح 08:00 09:00', 'نمط الاوقات': 'onsite', 'القاعات': '101', 'المحاضرين': 'د. أ', 'الحالة': 'مغلقة', 'ملاحظات': '' },
        { 'القسم': 'الحاسوب', 'رقم المادة': 'C300', 'اسم المادة': 'مادة مكررة', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح 08:00 09:00', 'نمط الاوقات': 'online', 'القاعات': '101', 'المحاضرين': 'د. أ', 'الحالة': 'متاحة', 'ملاحظات': '' },
        { 'القسم': 'الحاسوب', 'رقم المادة': 'C300', 'اسم المادة': 'مادة مكررة', 'س.': '3', 'ش.': '1', 'الاوقات': 'ح 08:00 09:00', 'نمط الاوقات': 'onsite', 'القاعات': '101', 'المحاضرين': 'د. أ', 'الحالة': 'متاحة', 'ملاحظات': '' }
    ];
    const colCatalog = buildCourseCatalog(rawCollisions);
    const ids = colCatalog.coursesByKey['C300::الحاسوب'].map(getSectionId);
    assert.equal(new Set(ids).size, 4);
});

test('R2-029: solveSchedules handles null/non-object sections safely', () => {
    const res = solveSchedules([[null]]);
    assert.equal(res.totalFound, 0);
    assert.equal(res.conflictReason, 'filtered_out');
    assert.deepEqual(res.filteredOutCourses, ['مادة']);

    const resMixed = solveSchedules([[null, makeSection('OK', '1', 'ح 08:00 09:00')]]);
    assert.equal(resMixed.totalFound, 1);

    const resNullCourse = solveSchedules([null]);
    assert.equal(resNullCourse.totalFound, 0);
    assert.equal(resNullCourse.conflictReason, 'filtered_out');
});

test('R2-030: normalizeAr collapses whitespace after stripping tatweel and diacritics', () => {
    assert.equal(normalizeAr('البحث الكيميائي ــ ندوه'), 'البحث الكيميائي ندوه');
    assert.equal(normalizeAr('أ   َ  ب'), 'ا ب');
});

test('R2-031: scoreSchedule ranks scheduled morning/afternoon classes ahead of unscheduled TBA schedules', () => {
    const tba = [makeSection('TBA', '1', '')];
    const early = [makeSection('EARLY', '1', 'ح 08:00 09:00')];
    const late = [makeSection('LATE', '1', 'ح 16:00 17:00')];

    assert.equal(getTimeBounds(tba).hasSlots, false);
    assert.equal(getTimeBounds(early).hasSlots, true);
    assert.ok(scoreSchedule(early, 'morning').total < scoreSchedule(tba, 'morning').total);
    assert.ok(scoreSchedule(late, 'afternoon').total < scoreSchedule(tba, 'afternoon').total);
});

test('R2-038: physical room with online remarks (no online room) classifies as blended', () => {
    const labWithOnlineRemark = makeSection('LAB', '1', 'ح ن ث ر 11:30 02:30', 'متاحة', 'D-5 REMOVABLE DENTURE LAB');
    labWithOnlineRemark['ملاحظات'] = 'عن بعد ';
    assert.equal(getSectionMode(labWithOnlineRemark), 'blended');
});
