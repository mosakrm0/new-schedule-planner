const test = require('node:test');
const assert = require('node:assert/strict');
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
    sendRMI,
    readResponseTextWithLimit,
    writeMetadataAtomic,
    _setMetadataPathForTests
} = require('../server');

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

test('writeMetadataAtomic recovers after a simulated write failure', async () => {
    _setMetadataPathForTests(path.join(tmpDataDir, 'nonexistent-dir', 'metadata.json'));
    await assert.rejects(() => writeMetadataAtomic({ lastUpdate: 'bad', files: {} }));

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
