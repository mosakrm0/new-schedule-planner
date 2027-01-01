const test = require('node:test');
const assert = require('node:assert/strict');
const {
    safeParseArray,
    safeParseArrayStrict,
    sanitizeCsvCell,
    detectRowSlotMode,
    stripHtml,
    processScrapedRows,
    shouldAcceptScrape
} = require('../lib/scraper-utils');

test('safeParseArray parses valid JSON and JSON5 object literals while filtering non-objects', () => {
    assert.deepEqual(safeParseArray('[{"id":1,"name":"CS"}]'), [{ id: 1, name: 'CS' }]);
    assert.deepEqual(safeParseArray("[{id: 2, name: 'EE'}]"), [{ id: 2, name: 'EE' }]);
    assert.deepEqual(safeParseArray('not-an-array'), []);
    assert.deepEqual(safeParseArray('[1, "x", null, {id: 3}]'), [{ id: 3 }]);
});

test('stripHtml collapses repeated <br> and || || artifacts', () => {
    assert.equal(stripHtml('ح ث 08:30 09:30<br><br>ن ر 10:00 11:00'), 'ح ث 08:30 09:30 || ن ر 10:00 11:00');
    assert.equal(stripHtml('هـ.ت || || هـ.ت'), 'هـ.ت || هـ.ت');
    assert.equal(stripHtml('<br>  <span>قاعة 1</span> <br/> '), 'قاعة 1');
});

test('processScrapedRows disambiguates internship, adds عام GP rows, and merges split sections cleanly', () => {
    const rows = [
        {
            dept: 'هندسة الحاسوب',
            college: 'كلية الهندسة',
            row: ['101', 'التدريب الميداني', '3', '1', 'ح 08:00 09:00', 'د. علي', 'قاعة 1', 'متاحة', '']
        },
        {
            dept: 'هندسة الحاسوب',
            college: 'كلية الهندسة',
            row: ['202', 'برمجة', '3', '1', 'ح 09:00 10:00', 'د. سارة', 'مختبر 1', 'متاحة', '']
        },
        {
            dept: 'هندسة الحاسوب',
            college: 'كلية الهندسة',
            row: ['202', 'برمجة', '3', '1', 'ن 10:00 11:00 || || ', 'د. سارة', 'مختبر 2', 'متاحة', '']
        },
        {
            dept: 'هندسة الحاسوب',
            college: 'كلية الهندسة',
            row: ['999', 'مشروع التخرج 1', '3', '1', '', '', '', 'متاحة', '']
        }
    ];

    const out = processScrapedRows(rows);
    const internship = out.find(r => r['رقم المادة'] === '101');
    assert.equal(internship['اسم المادة'], 'التدريب الميداني (3 ساعات) — هندسة الحاسوب');

    const merged = out.find(r => r['رقم المادة'] === '202');
    assert.equal(merged['الاوقات'], 'ح 09:00 10:00 || ن 10:00 11:00');
    assert.equal(merged['المحاضرين'], 'د. سارة');
    assert.equal(merged['القاعات'], 'مختبر 1 / مختبر 2');

    const gpRows = out.filter(r => r['رقم المادة'].startsWith('GP'));
    assert.equal(gpRows.length, 3);
    assert.ok(gpRows.every(r => r['الكلية'] === 'عام' && r['القسم'] === 'مشاريع التخرج'));
});

test('shouldAcceptScrape rejects empty scrapes, enforces 50% guard when fresh, and bypasses when >7 days stale', () => {
    const now = Date.parse('2026-06-10T00:00:00Z');
    const freshIso = '2026-06-09T00:00:00Z';
    const staleIso = '2026-06-01T00:00:00Z';

    assert.equal(shouldAcceptScrape(0, 100, freshIso, now), false);
    assert.equal(shouldAcceptScrape(60, 100, freshIso, now), true);
    assert.equal(shouldAcceptScrape(40, 100, freshIso, now), false);
    assert.equal(shouldAcceptScrape(40, 100, staleIso, now), true);
    assert.equal(shouldAcceptScrape(10, 0, freshIso, now), true);
});

test('stripHtml and processScrapedRows handle numeric fields, literal null rooms, and status precedence', () => {
    assert.equal(stripHtml(203), '203');
    const out = processScrapedRows([
        {
            dept: 'هندسة الحاسوب',
            college: 'كلية الهندسة',
            row: [30801101, 'برمجة', 3, 1, 'ح 08:00 09:00', 'د. علي', 'null || 203', 'متاحة', '']
        },
        {
            dept: 'هندسة الحاسوب',
            college: 'كلية الهندسة',
            row: [30801101, 'برمجة', 3, 1, 'ن 09:00 10:00', 'د. علي', 'null', 'مغلقة', '']
        }
    ], { includeGraduationProjects: false });

    assert.equal(out.length, 1);
    assert.equal(out[0]['رقم المادة'], '30801101');
    assert.equal(out[0]['القاعات'], '203');
    assert.equal(out[0]['الحالة'], 'مغلقة');
});

test('stripHtml decodes common HTML entities cleanly', () => {
    assert.equal(stripHtml('A &amp; B&nbsp;&lt;1&gt; &#39;ok&#x27; &quot;hi&quot;'), 'A & B <1> \'ok\' "hi"');
});

test('processScrapedRows preserves ملاحظات and per-slot نمط الاوقات when merging blended sections', () => {
    const out = processScrapedRows([
        {
            dept: 'العلوم التربوية',
            college: 'كلية الأميرة عالية',
            row: ['022001121', 'التمكين الاقتصادي', '3', '1', 'ن ر 11:30 01:30', 'د. رائد', '6ج', 'متاحة', '']
        },
        {
            dept: 'العلوم التربوية',
            college: 'كلية الأميرة عالية',
            row: ['022001121', 'التمكين الاقتصادي', '3', '1', 'ر 05:00 07:00', 'د. رائد', 'ONLINE', 'متاحة', 'مدمج']
        }
    ], { includeGraduationProjects: false });

    assert.equal(out.length, 1);
    assert.equal(out[0]['الاوقات'], 'ن ر 11:30 01:30 || ر 05:00 07:00');
    assert.equal(out[0]['نمط الاوقات'], 'onsite || online');
    assert.equal(out[0]['ملاحظات'], 'مدمج');
    assert.equal(out[0]['القاعات'], '6ج / ONLINE');
});

test('detectRowSlotMode, safeParseArrayStrict, and sanitizeCsvCell handle edge cases', () => {
    assert.equal(detectRowSlotMode({ 'القاعات': '6ج', 'الاوقات': 'ن 10:00 11:00', 'ملاحظات': 'مدمج' }), 'onsite');
    assert.equal(detectRowSlotMode({ 'القاعات': 'ONLINE', 'الاوقات': 'ر 05:00 07:00', 'ملاحظات': 'مدمج' }), 'online');
    assert.equal(detectRowSlotMode({ 'القاعات': '101', 'الاوقات': 'ح 08:00 09:00', 'ملاحظات': '' }), 'onsite');

    assert.deepEqual(safeParseArrayStrict('[]'), { ok: true, items: [] });
    assert.deepEqual(safeParseArrayStrict('<html>503</html>'), { ok: false, items: [] });

    assert.equal(sanitizeCsvCell('=CMD()'), "'=CMD()");
    assert.equal(sanitizeCsvCell('+123'), "'+123");
    assert.equal(sanitizeCsvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(sanitizeCsvCell('-SUM(A1)'), "'-SUM(A1)");
    assert.equal(sanitizeCsvCell('-1+1'), "'-1+1");
    assert.equal(sanitizeCsvCell("-2+CMD|'/C calc'!A0"), "'-2+CMD|'/C calc'!A0");
    assert.equal(sanitizeCsvCell('-@SUM(1,2)'), "'-@SUM(1,2)");
    assert.equal(sanitizeCsvCell('-5'), '-5');
    assert.equal(sanitizeCsvCell('-12.34'), '-12.34');
    assert.equal(sanitizeCsvCell('—'), '—');
    assert.equal(sanitizeCsvCell('08:30 - 09:30'), '08:30 - 09:30');
});

test('QA-003: stripHtml guards out-of-range/surrogate HTML entities and avoids &amp; double-decoding', () => {
    assert.equal(stripHtml('&#9999999;'), '&#9999999;');
    assert.equal(stripHtml('&#xFFFFFF;'), '&#xFFFFFF;');
    assert.equal(stripHtml('&#0; &#x0; &#55296; &#xDFFF;'), '&#0; &#x0; &#55296; &#xDFFF;');
    assert.equal(stripHtml('&amp;#9999999; &amp;lt;script&amp;gt;'), '&#9999999; &lt;script&gt;');
    assert.equal(stripHtml('&#65; &#x1F600;'), 'A 😀');
});

test('QA-010: safeParseArrayStrict rejects non-empty arrays containing zero valid objects', () => {
    assert.deepEqual(safeParseArrayStrict('[1, 2, "x", null]'), { ok: false, items: [] });
    assert.deepEqual(safeParseArrayStrict("[null, 'abc', 42]"), { ok: false, items: [] });
    assert.deepEqual(safeParseArrayStrict('[]'), { ok: true, items: [] });
    assert.deepEqual(safeParseArrayStrict('[1, "x", null, {id: 3}]'), { ok: true, items: [{ id: 3 }] });
});

test('QA-005: processScrapedRows maps per-|| room modes before cleanRoomField collapses separators', () => {
    const out = processScrapedRows([
        {
            dept: 'العلوم التربوية',
            college: 'كلية الأميرة عالية',
            row: [
                '022001121',
                'التمكين الاقتصادي',
                '3',
                '1',
                'ن ر 11:30 01:30 || ر 05:00 07:00',
                'د. رائد',
                '6ج || ONLINE',
                'متاحة',
                'مدمج'
            ]
        },
        {
            dept: 'العلوم التربوية',
            college: 'كلية الأميرة عالية',
            row: [
                '022001122',
                'مادة أخرى',
                '3',
                '1',
                'ح 08:00 09:00 || ث 10:00 11:00',
                'د. أمل',
                '6ج',
                'متاحة',
                'مدمج'
            ]
        }
    ], { includeGraduationProjects: false });

    assert.equal(out.length, 2);
    assert.equal(out[0]['القاعات'], '6ج / ONLINE');
    assert.equal(out[0]['نمط الاوقات'], 'onsite || online');
    assert.equal(out[1]['نمط الاوقات'], 'onsite || onsite');
});

test('R2-023: sanitizeCsvCell handles leading whitespace before formulas, maxLen with prefix, and surrogate pairs', () => {
    assert.equal(sanitizeCsvCell(' =CMD()'), "' =CMD()");
    assert.equal(sanitizeCsvCell('  +123'), "'  +123");
    assert.equal(sanitizeCsvCell('\t@SUM(A1)'), "'\t@SUM(A1)");
    assert.equal(sanitizeCsvCell(' -SUM(A1)'), "' -SUM(A1)");
    assert.equal(sanitizeCsvCell('\r=CMD()'), "' =CMD()");
    assert.equal(sanitizeCsvCell('-5'), '-5');
    assert.equal(sanitizeCsvCell(' -5'), ' -5');

    assert.equal(sanitizeCsvCell('=ABCD', 5), "'=ABC");
    assert.equal(sanitizeCsvCell('=ABCD', 5).length, 5);
    assert.equal(sanitizeCsvCell('=A', 1), "'");
    assert.equal(sanitizeCsvCell('=A', 0), '');
    assert.equal(sanitizeCsvCell('=A😀', 4), "'=A");
    assert.equal(sanitizeCsvCell('A😀B', 2), 'A');
});

test('R2-023: processScrapedRows preserves <br> and empty middle room slots for per-slot mode alignment', () => {
    const out = processScrapedRows([
        {
            dept: 'العلوم التربوية',
            college: 'كلية الأميرة عالية',
            row: [
                '022001123',
                'مادة مدمجة',
                '3',
                '1',
                'ح 08:00 09:00 || ن 10:00 11:00 || ر 05:00 07:00',
                'د. رائد',
                '6ج || || ONLINE',
                'متاحة',
                ''
            ]
        },
        {
            dept: 'العلوم التربوية',
            college: 'كلية الأميرة عالية',
            row: [
                '022001124',
                'مادة مدمجة 2',
                '3',
                '1',
                'ح 08:00 09:00 || ن 10:00 11:00 || ر 05:00 07:00',
                'د. رائد',
                '6ج<br><br>ONLINE',
                'متاحة',
                ''
            ]
        },
        {
            dept: 'العلوم التربوية',
            college: 'كلية الأميرة عالية',
            row: [
                '022001125',
                'مادة مدمجة 3',
                '3',
                '1',
                'ح 08:00 09:00 || ر 05:00 07:00',
                'د. رائد',
                '6ج<br>ONLINE',
                'متاحة',
                ''
            ]
        }
    ], { includeGraduationProjects: false });

    assert.equal(out.length, 3);
    assert.equal(out[0]['نمط الاوقات'], 'onsite || onsite || online');
    assert.equal(out[1]['نمط الاوقات'], 'onsite || onsite || online');
    assert.equal(out[2]['نمط الاوقات'], 'onsite || online');
});
