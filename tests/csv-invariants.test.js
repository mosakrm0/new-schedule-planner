const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { HEADERS } = require('../lib/scraper-utils');
const { parseSectionSlots, buildCourseCatalog, getSectionMode } = require('../public/schedule-core');

function parseCSVLine(line) {
    const cells = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
                cur += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === ',' && !inQuotes) {
            cells.push(cur);
            cur = '';
        } else {
            cur += ch;
        }
    }
    cells.push(cur);
    return cells;
}

test('all bundled CSV datasets parse with zero inverted or >12h slots', () => {
    const dataDir = path.join(__dirname, '..', 'public', 'data');
    const files = fs.readdirSync(dataDir).filter(f => f.endsWith('.csv'));
    assert.ok(files.length > 0, 'Expected CSV files in public/data');

    for (const file of files) {
        const rawWithBom = fs.readFileSync(path.join(dataDir, file), 'utf8');
        assert.equal(rawWithBom.charCodeAt(0), 0xFEFF, `${file} should include UTF-8 BOM`);
        const raw = rawWithBom.replace(/^\uFEFF/, '');
        const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
        const headers = parseCSVLine(lines[0]);
        assert.deepEqual(headers, HEADERS, `${file} header must match HEADERS`);

        for (let i = 1; i < lines.length; i++) {
            const values = parseCSVLine(lines[i]);
            assert.equal(
                values.length,
                headers.length,
                `${file} line ${i + 1}: expected ${headers.length} columns, got ${values.length}`
            );
            const row = {};
            headers.forEach((h, idx) => { row[h] = values[idx] || ''; });
            if (String(row['الحالة']).trim() === 'ملغاة') continue;

            parseSectionSlots(row);
            for (const rawSlot of row._rawSlots) {
                assert.ok(
                    !rawSlot.raw,
                    `${file} line ${i + 1} (${row['اسم المادة']}): unparsed slot "${rawSlot.raw}"`
                );
            }
            for (const slot of row._parsedSlots) {
                assert.ok(
                    slot.start < slot.end,
                    `${file} line ${i + 1} (${row['اسم المادة']}): inverted slot ${slot.start} >= ${slot.end} from "${row['الاوقات']}"`
                );
                assert.ok(
                    (slot.end - slot.start) <= 12 * 60,
                    `${file} line ${i + 1} (${row['اسم المادة']}): >12h slot ${slot.start}..${slot.end}`
                );
            }
        }
    }
});

function loadCsvRows(filePath) {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
    const headers = parseCSVLine(lines[0]);
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
        const values = parseCSVLine(lines[i]);
        const row = {};
        headers.forEach((h, idx) => { row[h] = values[idx] || ''; });
        if (String(row['الحالة']).trim() === 'ملغاة') continue;
        parseSectionSlots(row);
        rows.push(row);
    }
    return rows;
}

test('buildCourseCatalog collapses identical duplicates in fet_3.csv and keeps distinct plan offerings in center_3.csv', () => {
    const dataDir = path.join(__dirname, '..', 'public', 'data');

    const fetCatalog = buildCourseCatalog(loadCsvRows(path.join(dataDir, 'fet_3.csv')));
    const eeFieldKeys = (fetCatalog.coursesByDept['الهندسة الكهربائية'] || []).filter(
        k => fetCatalog.courseMetaByKey[k].name === 'التدريب الميداني (6 ساعات) — الهندسة الكهربائية'
    );
    assert.equal(eeFieldKeys.length, 1);
    assert.equal(fetCatalog.courseMetaByKey[eeFieldKeys[0]].codes.length, 4);
    assert.equal(fetCatalog.coursesByKey[eeFieldKeys[0]].length, 1);

    const centerCatalog = buildCourseCatalog(loadCsvRows(path.join(dataDir, 'center_3.csv')));
    const l7Key = 'L70100233::قسم العلوم الهندسية الاساسية';
    const bseKey = 'BSE0203::قسم العلوم الهندسية الاساسية';
    assert.ok(centerCatalog.coursesByKey[l7Key]);
    assert.ok(centerCatalog.coursesByKey[bseKey]);
    assert.equal(centerCatalog.courseMetaByKey[l7Key].hasSiblingPlan, true);
    assert.equal(centerCatalog.courseMetaByKey[bseKey].hasSiblingPlan, true);
});

test('bundled CSVs have no diploma GP rows, no literal null rooms, consistent metadata, and accurate mode/catalog handling', () => {
    const dataDir = path.join(__dirname, '..', 'public', 'data');
    const files = fs.readdirSync(dataDir).filter(f => f.endsWith('.csv')).sort();
    const meta = JSON.parse(fs.readFileSync(path.join(dataDir, 'metadata.json'), 'utf8'));

    assert.deepEqual(Object.keys(meta.files).sort(), files.map(f => f.replace(/\.csv$/, '')));
    const maxFileMs = Math.max(...Object.values(meta.files).map(iso => Date.parse(iso)));
    assert.ok(Date.parse(meta.lastUpdate) >= maxFileMs, 'metadata.lastUpdate should be >= max per-file timestamp');

    for (const file of files) {
        const rows = loadCsvRows(path.join(dataDir, file));
        for (const row of rows) {
            if (file.endsWith('_2.csv')) {
                assert.ok(!/^GP\d+$/.test(String(row['رقم المادة']).trim()), `${file} should not contain GP row`);
            }
            assert.ok(!/\bnull\b/i.test(String(row['القاعات'] || '')), `${file} should not contain literal null room`);
        }
    }

    const irbid2 = loadCsvRows(path.join(dataDir, 'irbid_2.csv'));
    const irbid2On = irbid2.find(r => r['رقم المادة'] === 'L60000103' && r['ش.'] === '1');
    assert.ok(irbid2On);
    assert.equal(getSectionMode(irbid2On), 'online');

    const irbid3 = loadCsvRows(path.join(dataDir, 'irbid_3.csv'));
    const irbid3On = irbid3.find(r => r['رقم المادة'] === '35005101' && r['ش.'] === '2');
    assert.ok(irbid3On);
    assert.equal(getSectionMode(irbid3On), 'online');

    const fet2Catalog = buildCourseCatalog(loadCsvRows(path.join(dataDir, 'fet_2.csv')));
    assert.ok(fet2Catalog.coursesByKey['020301291::الهندسة الميكانيكية']);
    assert.equal(fet2Catalog.coursesByKey['020301291::الهندسة الميكانيكية'].length, 2);
});
