const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bau-sched-test-'));
const tmpMetaPath = path.join(tmpDataDir, 'metadata.json');
fs.writeFileSync(tmpMetaPath, JSON.stringify({ lastUpdate: '2026-05-30T15:40:31.805Z', files: {} }), 'utf8');
fs.writeFileSync(path.join(tmpDataDir, 'test.csv.tmp'), 'secret-tmp', 'utf8');

process.env.DISABLE_SCRAPER = 'true';
process.env.DATA_DIR = tmpDataDir;

const {
    app,
    SERVERS,
    sendRMI,
    readResponseTextWithLimit,
    scrapeServer,
    maybeRunScraperJob,
    writeMetadataAtomic,
    _setMetadataPathForTests
} = require('../server');
const { getCachedMetadata, setCachedMetadata, normalizeMetadata, renameWithRetry } = require('../lib/metadata');

function rawGet(port, reqPath) {
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method: 'GET' }, res => {
            res.resume();
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
        });
        req.on('error', reject);
        req.end();
    });
}

let server;
let baseUrl;

test.before(async () => {
    await new Promise(resolve => {
        server = app.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            baseUrl = `http://127.0.0.1:${addr.port}`;
            resolve();
        });
    });
});

test.after(async () => {
    if (server) {
        await new Promise(resolve => server.close(resolve));
    }
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
});

test('GET /health returns 200 and is not blocked by apiLimiter', async () => {
    for (let i = 0; i < 5; i++) {
        const res = await fetch(`${baseUrl}/health`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const body = await res.json();
        assert.equal(body.status, 'ok');
    }
});

test('GET /last-update returns metadata with no-store header', async () => {
    const res = await fetch(`${baseUrl}/last-update`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await res.json();
    assert.equal(body.lastUpdate, '2026-05-30T15:40:31.805Z');
});

test('blocks .tmp files and prevents DATA_DIR fallthrough to bundled public/data', async () => {
    const tmpRes = await fetch(`${baseUrl}/data/test.csv.tmp`);
    assert.equal(tmpRes.status, 404);

    const missingRes = await fetch(`${baseUrl}/data/center_3.csv`);
    assert.equal(missingRes.status, 404);
});

test('sendRMI does not retry HTTP 4xx responses', async () => {
    let hits = 0;
    const mockSrv = http.createServer((req, res) => {
        hits++;
        res.statusCode = 404;
        res.end('Not Found');
    });
    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
    const { port } = mockSrv.address();
    try {
        await assert.rejects(
            () => sendRMI(`http://127.0.0.1:${port}/rmi`, { method: 'getColleges', paramsCount: '0' }, 2),
            /HTTP 404/
        );
        assert.equal(hits, 1);
    } finally {
        await new Promise(resolve => mockSrv.close(resolve));
    }
});

test('writeMetadataAtomic recovers after a simulated write failure and creates missing parent directories', async () => {
    const fileBlocker = path.join(tmpDataDir, 'not-a-dir');
    fs.writeFileSync(fileBlocker, 'blocker', 'utf8');
    _setMetadataPathForTests(path.join(fileBlocker, 'metadata.json'));
    await assert.rejects(() => writeMetadataAtomic({ lastUpdate: 'bad', files: {} }));

    const nestedMeta = path.join(tmpDataDir, 'auto-created', 'nested', 'metadata.json');
    _setMetadataPathForTests(nestedMeta);
    await writeMetadataAtomic({ lastUpdate: '2026-05-30T12:00:00.000Z', files: { nested_3: '2026-05-30T12:00:00.000Z' } });
    assert.equal(JSON.parse(fs.readFileSync(nestedMeta, 'utf8')).lastUpdate, '2026-05-30T12:00:00.000Z');

    _setMetadataPathForTests(tmpMetaPath);
    await writeMetadataAtomic({ lastUpdate: '2026-05-31T00:00:00.000Z', files: { test_3: '2026-05-31T00:00:00.000Z' } });
    const saved = JSON.parse(fs.readFileSync(tmpMetaPath, 'utf8'));
    assert.equal(saved.lastUpdate, '2026-05-31T00:00:00.000Z');
});

test('concurrent writeMetadataAtomic updater calls preserve all file keys without losing updates', async () => {
    _setMetadataPathForTests(tmpMetaPath);
    await writeMetadataAtomic({ lastUpdate: null, files: {} });

    await Promise.all([
        writeMetadataAtomic(cur => ({
            lastUpdate: '2026-06-01T00:00:01.000Z',
            files: { ...(cur?.files || {}), center_3: '2026-06-01T00:00:01.000Z' }
        })),
        writeMetadataAtomic(cur => ({
            lastUpdate: '2026-06-01T00:00:02.000Z',
            files: { ...(cur?.files || {}), fet_3: '2026-06-01T00:00:02.000Z' }
        }))
    ]);

    const saved = JSON.parse(fs.readFileSync(tmpMetaPath, 'utf8'));
    assert.equal(saved.files.center_3, '2026-06-01T00:00:01.000Z');
    assert.equal(saved.files.fet_3, '2026-06-01T00:00:02.000Z');
});

test('readResponseTextWithLimit aborts chunked responses exceeding maxBytes without Content-Length', async () => {
    const mockSrv = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.write('a'.repeat(512));
        res.write('b'.repeat(512));
        res.end();
    });
    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
    const { port } = mockSrv.address();
    try {
        const res = await fetch(`http://127.0.0.1:${port}/`);
        await assert.rejects(() => readResponseTextWithLimit(res, 600), /exceeded max size/);
    } finally {
        await new Promise(resolve => mockSrv.close(resolve));
    }
});

test('security headers omit HSTS when ENABLE_HSTS_UPGRADE is false and /data includes rate-limit headers', async () => {
    fs.writeFileSync(path.join(tmpDataDir, 'sample.csv'), '\uFEFFcol1\nval1\n', 'utf8');
    const res = await fetch(`${baseUrl}/data/sample.csv`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('strict-transport-security'), null);
    assert.ok(res.headers.get('ratelimit') || res.headers.get('ratelimit-limit'));
});

test('sendRMI aborts immediately during retry backoff when signal is aborted', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    const start = Date.now();
    await assert.rejects(
        () => sendRMI('http://127.0.0.1:1/rmi', { method: 'getColleges', paramsCount: '0' }, 2, controller.signal),
        /Aborted/
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 220, `Expected fast abort (<220ms), got ${elapsed}ms`);
});

test('QA-011: sendRMI rejects HTTP redirects and oversized Content-Length responses', async () => {
    let redirectTargetHit = false;
    const mockSrv = http.createServer((req, res) => {
        if (req.url === '/target') {
            redirectTargetHit = true;
            res.end('[]');
            return;
        }
        if (req.url === '/redirect') {
            res.writeHead(302, { Location: '/target' });
            res.end();
            return;
        }
        if (req.url === '/huge') {
            res.writeHead(200, { 'Content-Length': String(10 * 1024 * 1024) });
            res.end('x');
            return;
        }
        res.statusCode = 404;
        res.end();
    });
    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
    const { port } = mockSrv.address();
    try {
        await assert.rejects(
            () => sendRMI(`http://127.0.0.1:${port}/redirect`, { method: 'getColleges' }, 0)
        );
        assert.equal(redirectTargetHit, false);

        await assert.rejects(
            () => sendRMI(`http://127.0.0.1:${port}/huge`, { method: 'getColleges' }, 0),
            /Response too large/
        );
    } finally {
        await new Promise(resolve => mockSrv.close(resolve));
    }
});

test('QA-004: scrapeServer stops on abort signal without writing partial CSVs or updating metadata', async () => {
    const abortDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bau-abort-test-'));
    const abortMetaPath = path.join(abortDir, 'metadata.json');
    fs.writeFileSync(abortMetaPath, JSON.stringify({ lastUpdate: null, files: {} }), 'utf8');
    _setMetadataPathForTests(abortMetaPath);

    const controller = new AbortController();
    let getCoursesCalls = 0;

    const mockSrv = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const params = new URLSearchParams(body);
            const method = params.get('method');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            if (method === 'getColleges') {
                res.end(JSON.stringify([{ id: 1, name: 'كلية الهندسة' }]));
            } else if (method === 'getDepartments') {
                res.end(JSON.stringify([{ id: 10, name: 'الحاسوب' }]));
            } else if (method === 'getCoursesPagesCount') {
                res.end('2');
            } else if (method === 'getCourses') {
                getCoursesCalls++;
                if (getCoursesCalls === 1) {
                    res.end(JSON.stringify([{
                        no: '101', name: 'مادة 1', hours: '3', sectionNo: '1',
                        times: 'ح 08:00 09:00', lecturers: 'د. علي', rooms: 'قاعة 1', status: 1, remarks: ''
                    }]));
                } else {
                    controller.abort();
                    res.end('[]');
                }
            } else {
                res.end('[]');
            }
        });
    });

    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
    const { port } = mockSrv.address();
    try {
        const result = await scrapeServer(
            { key: 'aborttest', name: 'Abort Test', url: `http://127.0.0.1:${port}/rmi` },
            { lastUpdate: null, files: {} },
            controller.signal,
            abortDir
        );
        assert.equal(result.wroteAny, false);
        assert.equal(result.hadFailures, true);
        assert.equal(fs.existsSync(path.join(abortDir, 'aborttest_3.csv')), false);
        assert.equal(fs.existsSync(path.join(abortDir, 'aborttest_2.csv')), false);
    } finally {
        _setMetadataPathForTests(tmpMetaPath);
        await new Promise(resolve => mockSrv.close(resolve));
        fs.rmSync(abortDir, { recursive: true, force: true });
    }
});

test('QA-009 & QA-005: scrapeServer safely maps STATUS_DESC and preserves per-|| room modes', async () => {
    const scrapeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bau-scrape-test-'));
    const scrapeMetaPath = path.join(scrapeDir, 'metadata.json');
    fs.writeFileSync(scrapeMetaPath, JSON.stringify({ lastUpdate: null, files: {} }), 'utf8');
    _setMetadataPathForTests(scrapeMetaPath);

    const mockSrv = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const params = new URLSearchParams(body);
            const method = params.get('method');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            if (method === 'getColleges') {
                res.end(JSON.stringify([{ id: 1, name: 'كلية الهندسة' }]));
            } else if (method === 'getDepartments') {
                res.end(JSON.stringify([{ id: 10, name: 'الحاسوب' }]));
            } else if (method === 'getCoursesPagesCount') {
                res.end(params.get('param0') === '3' ? '1' : '0');
            } else if (method === 'getCourses') {
                res.end(JSON.stringify([
                    {
                        no: '101', name: 'مادة أ', hours: '3', sectionNo: '1',
                        times: 'ن 10:00 11:00<br>ر 05:00 07:00', lecturers: 'د. علي',
                        rooms: '6ج<br>ONLINE', status: 'toString', remarks: 'مدمج'
                    },
                    {
                        no: '102', name: 'مادة ب', hours: '3', sectionNo: '1',
                        times: 'ح 08:00 09:00', lecturers: 'د. سارة',
                        rooms: 'قاعة 2', status: '1', remarks: ''
                    }
                ]));
            } else {
                res.end('[]');
            }
        });
    });

    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
    const { port } = mockSrv.address();
    try {
        const result = await scrapeServer(
            { key: 'statustest', name: 'Status Test', url: `http://127.0.0.1:${port}/rmi` },
            { lastUpdate: null, files: {} },
            null,
            scrapeDir
        );
        assert.equal(result.wroteAny, true);
        assert.equal(result.hadFailures, false);
        const csv = fs.readFileSync(path.join(scrapeDir, 'statustest_3.csv'), 'utf8');
        assert.ok(!csv.includes('function toString'), 'Prototype property must not leak into status column');
        assert.ok(csv.includes('"6ج / ONLINE"'));
        assert.ok(csv.includes('"onsite || online"'));
        assert.ok(csv.includes('"متاحة"'));
    } finally {
        _setMetadataPathForTests(tmpMetaPath);
        await new Promise(resolve => mockSrv.close(resolve));
        fs.rmSync(scrapeDir, { recursive: true, force: true });
    }
});

test('QA-028: normalizeMetadata, /last-update normalization, and maybeRunScraperJob(dataDir)', async () => {
    assert.deepEqual(normalizeMetadata({ lastUpdate: '2026-01-01' }), { lastUpdate: '2026-01-01', files: {} });
    assert.equal(normalizeMetadata([]), null);
    assert.equal(normalizeMetadata('bad'), null);

    setCachedMetadata(null);
    fs.writeFileSync(tmpMetaPath, JSON.stringify({ lastUpdate: '2026-06-02T00:00:00.000Z' }), 'utf8');
    const res = await fetch(`${baseUrl}/last-update`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, { lastUpdate: '2026-06-02T00:00:00.000Z', files: {} });
    assert.deepEqual(getCachedMetadata(), { lastUpdate: '2026-06-02T00:00:00.000Z', files: {} });

    // maybeRunScraperJob(customDir) reads customDir/metadata.json rather than global META_PATH
    const customDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bau-custom-meta-'));
    try {
        const nowIso = new Date().toISOString();
        const files = {};
        for (const srv of SERVERS) {
            files[`${srv.key}_3`] = nowIso;
            files[`${srv.key}_2`] = nowIso;
        }
        fs.writeFileSync(path.join(customDir, 'metadata.json'), JSON.stringify({ lastUpdate: nowIso, files }), 'utf8');
        await maybeRunScraperJob(customDir);
    } finally {
        fs.rmSync(customDir, { recursive: true, force: true });
    }
});

test('QA-029: uppercase static asset extensions receive cache header and invalid PORT exits cleanly', async () => {
    const publicImg = path.join(__dirname, '..', 'public', 'images', 'logo.png');
    if (fs.existsSync(publicImg)) {
        const res = await fetch(`${baseUrl}/images/logo.PNG`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'public, max-age=86400');
    }

    const child = spawnSync(
        process.execPath,
        ['-e', "require('./server').startServer()"],
        {
            cwd: path.join(__dirname, '..'),
            env: { ...process.env, PORT: 'not-a-port', DISABLE_SCRAPER: 'true' },
            encoding: 'utf8'
        }
    );
    assert.equal(child.status, 1);
    assert.match(child.stderr, /Invalid PORT/);
});

test('R2-001 & R2-003: encoded/obfuscated /data and .tmp paths are blocked while /DATA routes normally', async () => {
    const { port } = server.address();
    fs.writeFileSync(path.join(tmpDataDir, 'casecheck.csv'), '\uFEFFcol1\nval1\n', 'utf8');

    const blockedPaths = [
        '/%64ata/casecheck.csv',
        '/%64%61%74%61/center_3.csv',
        '//data/casecheck.csv',
        '/data%2fcasecheck.csv',
        '/data/test.csv%2etmp',
        '/data/test.csv.tm%70',
        '/data/test.csv.tmp.',
        '/data/test.csv.tmp%20',
        '/data/test.csv.tmp/foo'
    ];
    for (const p of blockedPaths) {
        const res = await rawGet(port, p);
        assert.equal(res.status, 404, `Expected 404 for ${p}, got ${res.status}`);
    }

    const badEncoding = await rawGet(port, '/data/%E0%A4%A');
    assert.equal(badEncoding.status, 400);

    const upperOk = await rawGet(port, '/DATA/casecheck.csv');
    assert.equal(upperOk.status, 200);
    assert.ok(upperOk.headers['ratelimit'] || upperOk.headers['ratelimit-limit']);

    // Bundled public/data file must still not fall through under /DATA
    const upperMissing = await rawGet(port, '/DATA/center_3.csv');
    assert.equal(upperMissing.status, 404);
});

test('R2-024: sendRMI fails fast on HTTP 3xx redirects without retrying', async () => {
    let hits = 0;
    const mockSrv = http.createServer((req, res) => {
        hits++;
        res.writeHead(302, { Location: 'http://127.0.0.1:1/never' });
        res.end('redirecting');
    });
    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
    const { port } = mockSrv.address();
    try {
        await assert.rejects(
            () => sendRMI(`http://127.0.0.1:${port}/rmi`, { method: 'getColleges' }, 2),
            err => err.status === 302 && /redirect/i.test(err.message)
        );
        assert.equal(hits, 1);
    } finally {
        await new Promise(resolve => mockSrv.close(resolve));
    }
});

test('R2-025: scrapeServer with customDataDir isolates metadata.json and warns on page cap overflow', async () => {
    const globalMetaBefore = { lastUpdate: '2026-06-03T00:00:00.000Z', files: { existing_3: '2026-06-03T00:00:00.000Z' } };
    _setMetadataPathForTests(tmpMetaPath);
    await writeMetadataAtomic(globalMetaBefore);

    const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bau-isolated-meta-'));
    const controller = new AbortController();
    const warnings = [];
    const origWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));

    const mockSrv = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const params = new URLSearchParams(body);
            const method = params.get('method');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            if (method === 'getColleges') {
                res.end(JSON.stringify([{ id: 1, name: 'كلية الهندسة' }]));
            } else if (method === 'getDepartments') {
                res.end(JSON.stringify([{ id: 10, name: 'الحاسوب' }]));
            } else if (method === 'getCoursesPagesCount') {
                res.end(params.get('param0') === '3' ? '250' : '0');
            } else if (method === 'getCourses') {
                controller.abort();
                res.end('[]');
            } else {
                res.end('[]');
            }
        });
    });

    await new Promise(resolve => mockSrv.listen(0, '127.0.0.1', resolve));
    const { port } = mockSrv.address();
    try {
        const res = await scrapeServer(
            { key: 'captest', name: 'Cap Test', url: `http://127.0.0.1:${port}/rmi` },
            { lastUpdate: null, files: {} },
            controller.signal,
            isolatedDir
        );
        assert.equal(res.hadFailures, true);
        assert.ok(warnings.some(w => w.includes('MAX_PAGES_PER_DEPT')), `Expected cap warning, got: ${warnings.join('; ')}`);
    } finally {
        console.warn = origWarn;
        await new Promise(resolve => mockSrv.close(resolve));
    }

    // Now test isolated metadata write (no abort, 1 page)
    const mockSrv2 = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const params = new URLSearchParams(body);
            const method = params.get('method');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            if (method === 'getColleges') {
                res.end(JSON.stringify([{ id: 1, name: 'كلية الهندسة' }]));
            } else if (method === 'getDepartments') {
                res.end(JSON.stringify([{ id: 10, name: 'الحاسوب' }]));
            } else if (method === 'getCoursesPagesCount') {
                res.end(params.get('param0') === '3' ? '1' : '0');
            } else if (method === 'getCourses') {
                res.end(JSON.stringify([{
                    no: '101', name: 'مادة', hours: '3', sectionNo: '1',
                    times: 'ح 08:00 09:00', lecturers: 'د. علي', rooms: 'قاعة 1', status: 1, remarks: ''
                }]));
            } else {
                res.end('[]');
            }
        });
    });

    await new Promise(resolve => mockSrv2.listen(0, '127.0.0.1', resolve));
    const port2 = mockSrv2.address().port;
    try {
        const res2 = await scrapeServer(
            { key: 'isotest', name: 'Iso Test', url: `http://127.0.0.1:${port2}/rmi` },
            { lastUpdate: null, files: {} },
            null,
            isolatedDir
        );
        assert.equal(res2.wroteAny, true);
        const isolatedMeta = JSON.parse(fs.readFileSync(path.join(isolatedDir, 'metadata.json'), 'utf8'));
        assert.ok(isolatedMeta.files.isotest_3);

        const globalMetaAfter = JSON.parse(fs.readFileSync(tmpMetaPath, 'utf8'));
        assert.deepEqual(globalMetaAfter, globalMetaBefore);
        assert.deepEqual(getCachedMetadata(), globalMetaBefore);
    } finally {
        await new Promise(resolve => mockSrv2.close(resolve));
        fs.rmSync(isolatedDir, { recursive: true, force: true });
    }
});

test('R2-025: renameWithRetry retries transient EPERM/EBUSY errors', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bau-rename-retry-'));
    const src = path.join(dir, 'a.tmp');
    const dest = path.join(dir, 'a.txt');
    fs.writeFileSync(src, 'ok', 'utf8');

    const origRename = fs.promises.rename;
    let attempts = 0;
    fs.promises.rename = async (s, d) => {
        attempts++;
        if (attempts === 1) {
            const err = new Error('busy');
            err.code = 'EBUSY';
            throw err;
        }
        return origRename(s, d);
    };
    try {
        await renameWithRetry(src, dest, 2, 5);
        assert.equal(attempts, 2);
        assert.equal(fs.readFileSync(dest, 'utf8'), 'ok');
    } finally {
        fs.promises.rename = origRename;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('R2-026: normalizeMetadata validates field types and writeMetadataAtomic clones state before calling updater', async () => {
    assert.deepEqual(
        normalizeMetadata({ lastUpdate: 12345, files: { ok: '2026-01-01', bad: 999, badObj: {} } }),
        { lastUpdate: null, files: { ok: '2026-01-01' } }
    );

    _setMetadataPathForTests(tmpMetaPath);
    const initial = { lastUpdate: '2026-06-04T00:00:00.000Z', files: { base_3: '2026-06-04T00:00:00.000Z' } };
    await writeMetadataAtomic(initial);

    await assert.rejects(() => writeMetadataAtomic(cur => {
        cur.files.mutated = 'should-not-persist';
        cur.lastUpdate = 'mutated';
        throw new Error('updater failed');
    }));

    assert.deepEqual(getCachedMetadata(), initial);
    assert.deepEqual(JSON.parse(fs.readFileSync(tmpMetaPath, 'utf8')), initial);
});

test('R2-027 & R2-028: PORT trimming/range validation, TRUST_PROXY warning, and error handler status clamping', async () => {
    const outOfRange = spawnSync(
        process.execPath,
        ['-e', "require('./server').startServer()"],
        {
            cwd: path.join(__dirname, '..'),
            env: { ...process.env, PORT: '70000', DISABLE_SCRAPER: 'true' },
            encoding: 'utf8'
        }
    );
    assert.equal(outOfRange.status, 1);
    assert.match(outOfRange.stderr, /Invalid PORT/);

    // PORT=' 0 ' logs the actual bound ephemeral port (not 0) and TRUST_PROXY='bogus' warns
    const boundCheck = spawnSync(
        process.execPath,
        ['-e', "const s = require('./server').startServer(); s.on('listening', () => { const p = s.address().port; s.close(() => process.exit(p > 0 ? 0 : 2)); });"],
        {
            cwd: path.join(__dirname, '..'),
            env: { ...process.env, PORT: ' 0 ', TRUST_PROXY: 'bogus', DISABLE_SCRAPER: 'true' },
            encoding: 'utf8'
        }
    );
    assert.equal(boundCheck.status, 0, boundCheck.stderr);
    assert.match(boundCheck.stderr, /Unrecognized TRUST_PROXY/);
    assert.match(boundCheck.stdout, /Server running -> 0\.0\.0\.0:[1-9]\d*/);

    // Error handler clamps invalid status to 500 and hides 500 message in production
    const errChild = spawnSync(
        process.execPath,
        ['-e', `
            const http = require('node:http');
            const { app } = require('./server');
            const handler = app.router.stack.at(-1).handle;
            const makeRes = () => ({
                headersSent: false,
                statusCode: 0,
                body: null,
                status(c) { this.statusCode = c; return this; },
                json(b) { this.body = b; return this; }
            });
            const r1 = makeRes();
            handler({ status: 999, message: 'secret-detail' }, {}, r1, () => {});
            const r2 = makeRes();
            handler({ status: 400, message: 'bad-input' }, {}, r2, () => {});
            const r3 = makeRes();
            handler({ status: 418, message: '' }, {}, r3, () => {});
            console.log(JSON.stringify({ r1, r2, r3 }));
        `],
        {
            cwd: path.join(__dirname, '..'),
            env: { ...process.env, NODE_ENV: 'production', DISABLE_SCRAPER: 'true' },
            encoding: 'utf8'
        }
    );
    assert.equal(errChild.status, 0, errChild.stderr);
    const parsed = JSON.parse(errChild.stdout.trim());
    assert.equal(parsed.r1.statusCode, 500);
    assert.equal(parsed.r1.body.error, 'Internal Server Error');
    assert.equal(parsed.r2.statusCode, 400);
    assert.equal(parsed.r2.body.error, 'bad-input');
    assert.equal(parsed.r3.statusCode, 418);
    assert.equal(parsed.r3.body.error, 'Bad Request');
});
