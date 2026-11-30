const dotenv = require('dotenv');
const express = require('express');
const compression = require('compression');
const fs = require('fs');
const path = require('path');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const {
    HEADERS,
    EXCLUDED_DEPTS,
    SKIP_COLLEGES,
    STATUS_DESC,
    toStr,
    safeParseArrayStrict,
    sanitizeCsvCell,
    stripHtml,
    cleanRoomField,
    processScrapedRows,
    shouldAcceptScrape
} = require('./lib/scraper-utils');

const ALLOWED_ENV_KEYS = ['PORT', 'TRUST_PROXY', 'DATA_DIR', 'ENABLE_HSTS_UPGRADE', 'DISABLE_SCRAPER'];
(function loadAllowlistedEnv() {
    const envPath = path.join(__dirname, '.env');
    try {
        const raw = fs.readFileSync(envPath, 'utf8');
        const parsed = dotenv.parse(raw);
        for (const key of ALLOWED_ENV_KEYS) {
            if (Object.prototype.hasOwnProperty.call(parsed, key) && process.env[key] === undefined) {
                process.env[key] = parsed[key];
            }
        }
    } catch { /* no .env file */ }
})();

const app = express();
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'public', 'data');
let META_PATH = path.join(DATA_DIR, 'metadata.json');

const trustProxyEnv = (process.env.TRUST_PROXY || '').trim().toLowerCase();
if (trustProxyEnv === 'true') {
    app.set('trust proxy', 1);
} else if (/^\d+$/.test(trustProxyEnv) && Number.parseInt(trustProxyEnv, 10) > 0) {
    app.set('trust proxy', Number.parseInt(trustProxyEnv, 10));
}

const enableHstsUpgrade = process.env.ENABLE_HSTS_UPGRADE === 'true';

app.use(helmet({
    hsts: enableHstsUpgrade ? undefined : false,
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", 'https://cdnjs.cloudflare.com'],
            styleSrc: ["'self'", "'unsafe-inline'"],
            fontSrc: ["'self'"],
            connectSrc: ["'self'"],
            imgSrc: ["'self'", 'data:', 'blob:'],
            workerSrc: ["'self'"],
            upgradeInsecureRequests: enableHstsUpgrade ? [] : null
        }
    }
}));

app.use(compression());

const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false
});

const dataLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false
});

// Block direct access to temporary atomic-write files
app.use((req, res, next) => {
    if (req.path.toLowerCase().endsWith('.tmp')) {
        return res.status(404).end();
    }
    next();
});

app.use('/data', dataLimiter);

if (process.env.DATA_DIR) {
    app.use('/data', express.static(DATA_DIR, {
        maxAge: '5m',
        etag: true,
        lastModified: true,
        setHeaders(res, filePath) {
            const ext = path.extname(filePath).toLowerCase();
            if (ext === '.csv' || ext === '.json') {
                res.setHeader('Cache-Control', 'public, max-age=300');
            }
        }
    }));
    // Prevent falling through to stale bundled public/data when DATA_DIR is configured
    app.use('/data', (req, res) => res.status(404).end());
}

app.use(express.static(path.join(__dirname, 'public'), {
    maxAge: '1h',
    etag: true,
    lastModified: true,
    setHeaders(res, filePath) {
        const ext = path.extname(filePath).toLowerCase();
        if (ext === '.html' || ext === '.js' || ext === '.css') {
            res.setHeader('Cache-Control', 'no-cache');
        } else if (ext === '.csv' || ext === '.json') {
            res.setHeader('Cache-Control', 'public, max-age=300');
        } else if (/\.(jpg|jpeg|png|gif|webp|woff2?)$/.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=86400');
        }
    }
}));

// Note: 10 of 12 BAU campus subdomains only serve plaintext HTTP upstream
const SERVERS = [
    { key: 'center', name: 'كليات مركز الجامعة وكلية الأميرة رحمة الجامعية', url: 'https://app2.bau.edu.jo:7799/courses/actions/rmiMethod' },
    { key: 'fet', name: 'كلية الهندسة التكنولوجية', url: 'http://appserver.fet.edu.jo:7778/courses/actions/rmiMethod' },
    { key: 'irbid', name: 'كلية اربد الجامعية', url: 'http://app.irbid.bau.edu.jo:8080/courses/actions/rmiMethod' },
    { key: 'huson', name: 'كلية الحصن الجامعية', url: 'http://app.huson.edu.jo/courses/actions/rmiMethod' },
    { key: 'ajloun', name: 'كلية عجلون الجامعية', url: 'http://appserver.ajloun.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'alia', name: 'كلية الاميرة عالية الجامعية', url: 'http://app.alia.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'amman', name: 'كلية عمان الجامعية', url: 'http://reg.amman.bau.edu.jo:7777/courses/actions/rmiMethod' },
    { key: 'karak', name: 'كلية الكرك الجامعية', url: 'http://kuc-onlinereg.karak.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'maan', name: 'كلية معان', url: 'http://app.maan.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'shoubak', name: 'كلية الشوبك الجامعية', url: 'http://app.shoubak.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'aqaba', name: 'كلية العقبة الجامعية', url: 'https://aqabaapp.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'zarqa', name: 'كلية الزرقاء الجامعية', url: 'http://app.zarqa.bau.edu.jo/courses/actions/rmiMethod' }
];

const DEGREES = [
    { id: '3', name: 'بكالوريوس' },
    { id: '2', name: 'دبلوم متوسط' }
];

const STALE_DATA_MS = 7 * 24 * 60 * 60 * 1000;
const SCRAPE_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const SCRAPE_CHECK_MS = 5 * 60 * 1000;     // check every 5 minutes
const SCRAPE_RETRY_COOLDOWN_MS = 15 * 60 * 1000;
const SCRAPE_CONCURRENCY = 3;
const MAX_RMI_BYTES = 5 * 1024 * 1024;
const MAX_PAGES_PER_DEPT = 200;

let cachedMetadata = null;
let metadataWriteChain = Promise.resolve();
let scraperRunning = false;
let lastScrapeAttemptMs = 0;
let lastScrapeHadFailures = false;
const failedServers = new Map();
let scraperAbortController = null;
let startupTimer = null;
let scrapeInterval = null;
let httpServer = null;
let shuttingDown = false;
let signalsRegistered = false;

function _setMetadataPathForTests(p) {
    META_PATH = p;
    cachedMetadata = null;
    metadataWriteChain = Promise.resolve();
}

function loadMetadataSync() {
    try {
        const raw = fs.readFileSync(META_PATH, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
            if (!parsed.files || typeof parsed.files !== 'object') parsed.files = {};
            cachedMetadata = parsed;
            return parsed;
        }
    } catch { /* no metadata yet */ }
    return null;
}

loadMetadataSync();

function writeMetadataAtomic(snapshotOrUpdater) {
    const next = metadataWriteChain.catch(() => {}).then(async () => {
        const current = cachedMetadata || loadMetadataSync() || { lastUpdate: null, files: {} };
        const snapshot = typeof snapshotOrUpdater === 'function'
            ? snapshotOrUpdater(current)
            : snapshotOrUpdater;
        const metaTmpPath = `${META_PATH}.tmp`;
        try {
            await fs.promises.writeFile(metaTmpPath, JSON.stringify(snapshot), 'utf8');
            await fs.promises.rename(metaTmpPath, META_PATH);
            cachedMetadata = snapshot;
            return snapshot;
        } catch (err) {
            await fs.promises.unlink(metaTmpPath).catch(() => {});
            throw err;
        }
    });
    metadataWriteChain = next.catch(() => {});
    return next;
}

async function readResponseTextWithLimit(res, maxBytes) {
    if (!res.body || typeof res.body.getReader !== 'function') {
        const text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > maxBytes) {
            throw new Error('Response body exceeded max size');
        }
        return text;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const chunks = [];
    let totalBytes = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
                totalBytes += value.byteLength;
                if (totalBytes > maxBytes) {
                    await reader.cancel().catch(() => {});
                    throw new Error('Response body exceeded max size');
                }
                chunks.push(decoder.decode(value, { stream: true }));
            }
        }
        chunks.push(decoder.decode());
        return chunks.join('');
    } catch (err) {
        await reader.cancel().catch(() => {});
        throw err;
    }
}

async function sendRMI(url, params, maxRetries = 2, signal = null) {
    const body = params instanceof URLSearchParams
        ? params.toString()
        : (params && typeof params === 'object' ? new URLSearchParams(params).toString() : toStr(params));

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (signal && signal.aborted) {
            throw new Error('Aborted');
        }
        await new Promise(r => setTimeout(r, attempt === 0 ? 300 : 500 * attempt));
        if (signal && signal.aborted) {
            throw new Error('Aborted');
        }
        try {
            const timeoutSignal = AbortSignal.timeout(10000);
            const reqSignal = signal && typeof AbortSignal.any === 'function'
                ? AbortSignal.any([timeoutSignal, signal])
                : timeoutSignal;

            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body,
                signal: reqSignal
            });
            if (!res.ok) {
                const err = new Error(`HTTP ${res.status}`);
                err.status = res.status;
                if (res.status >= 500 && attempt < maxRetries) continue;
                throw err;
            }
            const contentLength = Number.parseInt(res.headers.get('content-length') || '', 10);
            if (Number.isFinite(contentLength) && contentLength > MAX_RMI_BYTES) {
                throw new Error(`Response too large (${contentLength} bytes)`);
            }
            return await readResponseTextWithLimit(res, MAX_RMI_BYTES);
        } catch (err) {
            if ((err && typeof err.status === 'number' && err.status < 500)
                || (signal && signal.aborted)
                || attempt >= maxRetries) {
                throw err;
            }
        }
    }
}

async function scrapeServer(server, metadata, signal = null) {
    console.log(`\n[Scraper] Connecting to server: ${server.name}`);
    let collegesRaw;
    try {
        collegesRaw = await sendRMI(server.url, { method: 'getColleges', paramsCount: '0' }, 2, signal);
    } catch (e) {
        console.error(`[Scraper] Failed to get colleges for ${server.name}:`, e.message);
        return { wroteAny: false, hadFailures: true };
    }

    const collegesParsed = safeParseArrayStrict(collegesRaw);
    if (!collegesParsed.ok) {
        console.warn(`[Scraper] Invalid getColleges payload for ${server.name}. Skipping.`);
        return { wroteAny: false, hadFailures: true };
    }
    const filteredColleges = collegesParsed.items.filter(c => c.name && !SKIP_COLLEGES.includes(toStr(c.name).trim()));
    if (!filteredColleges.length) {
        console.warn(`[Scraper] No colleges found for ${server.name}. Skipping.`);
        return { wroteAny: false, hadFailures: true };
    }

    // Fetch departments once per college (independent of degree)
    let deptFetchFailed = false;
    const collegeDepts = [];
    for (let ci = 0; ci < filteredColleges.length; ci++) {
        const college = filteredColleges[ci];
        const collegeName = toStr(college.name).trim();
        let deptsRaw;
        try {
            deptsRaw = await sendRMI(server.url, {
                method: 'getDepartments',
                paramsCount: '1',
                param0: toStr(college.id)
            }, 2, signal);
        } catch (e) {
            deptFetchFailed = true;
            console.warn(`[Scraper] Failed getDepartments for ${collegeName}: ${e.message}`);
            continue;
        }

        const deptsParsed = safeParseArrayStrict(deptsRaw);
        if (!deptsParsed.ok) {
            deptFetchFailed = true;
            console.warn(`[Scraper] Invalid getDepartments payload for ${collegeName}`);
            continue;
        }
        const activeDepts = deptsParsed.items.filter(d => d.name && !EXCLUDED_DEPTS.includes(toStr(d.name).trim()));
        if (activeDepts.length > 0) {
            collegeDepts.push({ college, collegeName, activeDepts });
        }
    }

    let wroteAny = false;
    let anyDegreeFailed = deptFetchFailed;
    for (const degree of DEGREES) {
        if (signal && signal.aborted) break;
        try {
            const allRows = [];
            let hadFailures = deptFetchFailed;

            for (const { college, collegeName, activeDepts } of collegeDepts) {
                for (let di = 0; di < activeDepts.length; di++) {
                    const deptName = toStr(activeDepts[di].name).trim();
                    const deptId = toStr(activeDepts[di].id);

                    let countRaw;
                    try {
                        countRaw = await sendRMI(server.url, {
                            method: 'getCoursesPagesCount',
                            paramsCount: '3',
                            param0: degree.id,
                            param1: toStr(college.id),
                            param2: deptId
                        }, 2, signal);
                    } catch {
                        hadFailures = true;
                        continue;
                    }

                    const trimmedCount = toStr(countRaw).trim();
                    if (!/^\d+$/.test(trimmedCount)) {
                        hadFailures = true;
                        continue;
                    }
                    const pageCount = Math.min(Math.max(0, Number.parseInt(trimmedCount, 10) || 0), MAX_PAGES_PER_DEPT);
                    if (pageCount === 0) continue;

                    for (let page = 1; page <= pageCount; page++) {
                        let coursesRaw;
                        try {
                            coursesRaw = await sendRMI(server.url, {
                                method: 'getCourses',
                                paramsCount: '4',
                                param0: degree.id,
                                param1: toStr(college.id),
                                param2: deptId,
                                param3: String(page)
                            }, 2, signal);
                        } catch {
                            hadFailures = true;
                            continue;
                        }

                        const coursesParsed = safeParseArrayStrict(coursesRaw);
                        if (!coursesParsed.ok) {
                            hadFailures = true;
                            continue;
                        }
                        coursesParsed.items.forEach(c => {
                            const row = [
                                toStr(c.no).trim(),
                                toStr(c.name).trim(),
                                toStr(c.hours).trim(),
                                toStr(c.sectionNo).trim(),
                                stripHtml(c.times),
                                stripHtml(c.lecturers),
                                cleanRoomField(c.rooms),
                                STATUS_DESC[c.status] || '',
                                stripHtml(c.remarks)
                            ];
                            if (row[0] !== 'رقم المادة' && row[0] !== '') {
                                allRows.push({ dept: deptName, college: collegeName, row });
                            }
                        });
                    }
                }
            }

            if (hadFailures) anyDegreeFailed = true;

            if (allRows.length === 0) {
                console.log(`[Scraper] No courses found for ${server.name} - ${degree.name}.`);
                continue;
            }

            const processed = processScrapedRows(allRows, {
                includeGraduationProjects: degree.id === '3'
            });
            const fileKey = `${server.key}_${degree.id}`;
            const finalPath = path.join(DATA_DIR, `${fileKey}.csv`);

            let prevCount = 0;
            try {
                const existing = await fs.promises.readFile(finalPath, 'utf8');
                const nonEmptyLines = existing.split(/\r?\n/).filter(l => l.trim().length > 0);
                prevCount = Math.max(0, nonEmptyLines.length - 1);
            } catch { /* no file yet */ }

            const lastFileIso = metadata.files[fileKey];
            const lastFileMs = lastFileIso ? new Date(lastFileIso).getTime() : NaN;
            const isFresh = Number.isFinite(lastFileMs) && (Date.now() - lastFileMs) <= STALE_DATA_MS;

            if (hadFailures && prevCount > 0 && (isFresh || processed.length < prevCount * 0.95)) {
                console.warn(`[Scraper] Partial fetch failures for ${fileKey}; preserving existing intact dataset.`);
                continue;
            }

            if (!shouldAcceptScrape(processed.length, prevCount, lastFileIso)) {
                console.warn(`[Scraper] New data for ${fileKey} (${processed.length} vs ${prevCount}) is too low. Aborting write.`);
                continue;
            }

            const csvLines = [HEADERS.join(',')];
            processed.forEach(r => {
                csvLines.push(HEADERS.map(h => {
                    const cleanCell = sanitizeCsvCell(r[h]).replace(/"/g, '""');
                    return `"${cleanCell}"`;
                }).join(','));
            });
            const csvContent = '\uFEFF' + csvLines.join('\n');
            const tmpPath = path.join(DATA_DIR, `${fileKey}.csv.tmp`);
            try {
                await fs.promises.writeFile(tmpPath, csvContent, 'utf8');
                await fs.promises.rename(tmpPath, finalPath);
            } catch (writeErr) {
                await fs.promises.unlink(tmpPath).catch(() => {});
                throw writeErr;
            }

            const nowIso = new Date().toISOString();
            await writeMetadataAtomic(current => ({
                lastUpdate: nowIso,
                files: { ...(current?.files || {}), [fileKey]: nowIso }
            }));
            metadata.files[fileKey] = nowIso;
            metadata.lastUpdate = nowIso;
            wroteAny = true;

            console.log(`[Scraper] Saved ${fileKey}.csv with ${processed.length} sections.`);
        } catch (err) {
            anyDegreeFailed = true;
            console.error(`[Scraper] Error processing ${server.key}_${degree.id}:`, err.message);
        }
    }
    return { wroteAny, hadFailures: anyDegreeFailed };
}

async function runScraperJob(targetServers = SERVERS) {
    if (scraperRunning) {
        console.log('[Scraper] Already running, skipping.');
        return;
    }
    const list = Array.isArray(targetServers) && targetServers.length > 0 ? targetServers : SERVERS;
    scraperRunning = true;
    lastScrapeAttemptMs = Date.now();
    scraperAbortController = new AbortController();
    let anyServerFailed = false;
    try {
        console.log(`[Scraper] Starting data pull for ${list.length} server(s)...`);
        await fs.promises.mkdir(DATA_DIR, { recursive: true });
        let metadata = { lastUpdate: null, files: {} };

        try {
            const rawMeta = await fs.promises.readFile(META_PATH, 'utf8');
            const parsed = JSON.parse(rawMeta);
            if (parsed && typeof parsed === 'object') {
                metadata = parsed;
                if (!metadata.files || typeof metadata.files !== 'object') metadata.files = {};
            }
        } catch { /* ignore if no metadata */ }

        const queue = [...list];
        const workers = Array.from({ length: Math.min(SCRAPE_CONCURRENCY, queue.length) }, async () => {
            while (queue.length > 0 && !scraperAbortController.signal.aborted) {
                const srv = queue.shift();
                if (!srv) break;
                try {
                    const res = await scrapeServer(srv, metadata, scraperAbortController.signal);
                    if (res && res.hadFailures) {
                        anyServerFailed = true;
                        failedServers.set(srv.key, Date.now());
                    } else {
                        failedServers.delete(srv.key);
                    }
                } catch (srvErr) {
                    anyServerFailed = true;
                    failedServers.set(srv.key, Date.now());
                    console.error(`[Scraper] Unexpected error for ${srv.key}:`, srvErr.message);
                }
            }
        });
        await Promise.all(workers);

        lastScrapeHadFailures = failedServers.size > 0 || anyServerFailed;
        console.log('[Scraper] Done.');
    } catch (err) {
        lastScrapeHadFailures = true;
        console.error('[Scraper] Error:', err);
    } finally {
        scraperRunning = false;
        scraperAbortController = null;
    }
}

async function maybeRunScraperJob() {
    const now = Date.now();
    if (lastScrapeAttemptMs && (now - lastScrapeAttemptMs) < SCRAPE_RETRY_COOLDOWN_MS) {
        return;
    }

    let meta = null;
    try {
        const raw = await fs.promises.readFile(META_PATH, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
            meta = parsed;
        }
    } catch { /* no file yet — proceed */ }

    if (!meta || !meta.lastUpdate) {
        return runScraperJob(SERVERS);
    }

    const fileMap = meta.files && typeof meta.files === 'object' ? meta.files : {};
    const dueServers = SERVERS.filter(srv => {
        const failedAt = failedServers.get(srv.key);
        if (failedAt && (now - failedAt) >= SCRAPE_RETRY_COOLDOWN_MS) {
            return true;
        }
        const timestamps = DEGREES
            .map(deg => fileMap[`${srv.key}_${deg.id}`])
            .filter(Boolean)
            .map(iso => new Date(iso).getTime())
            .filter(Number.isFinite);
        if (timestamps.length === 0) return true;
        const newestMs = Math.max(...timestamps);
        return (now - newestMs) >= SCRAPE_INTERVAL_MS;
    });

    if (dueServers.length === 0) {
        const ageMs = now - new Date(meta.lastUpdate).getTime();
        console.log(`[Scraper] Data is fresh (${Math.round(ageMs / 60000)}m old), skipping.`);
        return;
    }

    return runScraperJob(dueServers);
}

app.get('/last-update', apiLimiter, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (cachedMetadata) {
        return res.json(cachedMetadata);
    }
    try {
        const raw = await fs.promises.readFile(META_PATH, 'utf8');
        const parsed = JSON.parse(raw);
        cachedMetadata = parsed;
        res.json(parsed);
    } catch {
        res.json({ lastUpdate: null, files: {} });
    }
});

app.get('/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        status: 'ok',
        uptime: Math.floor(process.uptime()),
        scraperRunning,
        lastUpdate: cachedMetadata?.lastUpdate || null
    });
});

app.use((err, req, res, next) => {
    console.error('[Server] Unhandled error:', err);
    if (res.headersSent) return next(err);
    const status = typeof err?.status === 'number' ? err.status : 500;
    res.status(status).json({
        error: process.env.NODE_ENV === 'production' ? 'Internal Server Error' : (err?.message || 'Internal Server Error')
    });
});

function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}, shutting down gracefully...`);
    if (startupTimer) clearTimeout(startupTimer);
    if (scrapeInterval) clearInterval(scrapeInterval);
    if (scraperAbortController) scraperAbortController.abort();

    const finish = () => {
        metadataWriteChain.catch(() => {}).finally(() => process.exit(0));
    };

    if (httpServer) {
        httpServer.close(finish);
        httpServer.closeIdleConnections?.();
        setTimeout(() => httpServer.closeAllConnections?.(), 3000).unref();
    } else {
        finish();
    }
    setTimeout(() => process.exit(0), 5000).unref();
}

function startServer() {
    if (process.env.DISABLE_SCRAPER !== 'true') {
        startupTimer = setTimeout(maybeRunScraperJob, 1000);
        scrapeInterval = setInterval(maybeRunScraperJob, SCRAPE_CHECK_MS);
    }
    const PORT = process.env.PORT || 3000;
    httpServer = app.listen(PORT, () => console.log(`Server running -> 0.0.0.0:${PORT}`));

    httpServer.on('error', err => {
        console.error('[Server] Listen error:', err);
        process.exit(1);
    });

    if (!signalsRegistered) {
        signalsRegistered = true;
        process.once('SIGTERM', () => shutdown('SIGTERM'));
        process.once('SIGINT', () => shutdown('SIGINT'));
    }
    return httpServer;
}

if (require.main === module) {
    startServer();
}

module.exports = {
    app,
    SERVERS,
    dataLimiter,
    readResponseTextWithLimit,
    sendRMI,
    writeMetadataAtomic,
    scrapeServer,
    runScraperJob,
    maybeRunScraperJob,
    startServer,
    _setMetadataPathForTests
};
