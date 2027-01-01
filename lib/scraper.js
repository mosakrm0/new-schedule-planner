const fs = require('fs');
const path = require('path');
const {
    SERVERS,
    DEGREES,
    STALE_DATA_MS,
    SCRAPE_INTERVAL_MS,
    SCRAPE_RETRY_COOLDOWN_MS,
    SCRAPE_CONCURRENCY,
    MAX_RMI_BYTES,
    MAX_PAGES_PER_DEPT
} = require('./config');
const {
    HEADERS,
    EXCLUDED_DEPTS,
    SKIP_COLLEGES,
    STATUS_DESC,
    toStr,
    safeParseArrayStrict,
    sanitizeCsvCell,
    stripHtml,
    processScrapedRows,
    shouldAcceptScrape
} = require('./scraper-utils');
const { getMetadataPath, renameWithRetry, writeMetadataAtomic, normalizeMetadata } = require('./metadata');

let scraperRunning = false;
const lastServerAttemptMs = new Map();
const failedServers = new Map();
let scraperAbortController = null;
let activeScrapePromise = null;

function isScraperRunning() {
    return scraperRunning;
}

function abortScraper() {
    if (scraperAbortController) {
        scraperAbortController.abort();
    }
}

function waitForActiveScrape(timeoutMs = 3000) {
    if (!activeScrapePromise) return Promise.resolve();
    let timer;
    const timeout = new Promise(resolve => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
    });
    return Promise.race([
        activeScrapePromise.catch(() => {}),
        timeout
    ]).finally(() => clearTimeout(timer));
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

function sleepWithSignal(ms, signal) {
    if (signal && signal.aborted) {
        return Promise.reject(new Error('Aborted'));
    }
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(new Error('Aborted'));
        };
        const timer = setTimeout(() => {
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

async function sendRMI(url, params, maxRetries = 2, signal = null) {
    const body = params instanceof URLSearchParams
        ? params.toString()
        : (params && typeof params === 'object' ? new URLSearchParams(params).toString() : toStr(params));

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (signal && signal.aborted) {
            throw new Error('Aborted');
        }
        await sleepWithSignal(attempt === 0 ? 300 : 500 * attempt, signal);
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
                redirect: 'manual',
                signal: reqSignal
            });
            if (res.status >= 300 && res.status < 400) {
                await res.body?.cancel().catch(() => {});
                const err = new Error(`Unexpected redirect (HTTP ${res.status})`);
                err.status = res.status;
                throw err;
            }
            if (!res.ok) {
                await res.body?.cancel().catch(() => {});
                const err = new Error(`HTTP ${res.status}`);
                err.status = res.status;
                if (res.status >= 500 && attempt < maxRetries) continue;
                throw err;
            }
            const contentLength = Number.parseInt(res.headers.get('content-length') || '', 10);
            if (Number.isFinite(contentLength) && contentLength > MAX_RMI_BYTES) {
                await res.body?.cancel().catch(() => {});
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

async function scrapeServer(server, metadata, signal = null, dataDir = null) {
    const targetDataDir = dataDir || path.dirname(getMetadataPath());
    const targetMetaPath = dataDir ? path.join(targetDataDir, 'metadata.json') : undefined;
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
        if (signal && signal.aborted) break;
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
            if (signal?.aborted) break;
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
                if (signal && signal.aborted) break;
                for (let di = 0; di < activeDepts.length; di++) {
                    if (signal && signal.aborted) break;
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
                        if (signal?.aborted) break;
                        continue;
                    }

                    const trimmedCount = toStr(countRaw).trim();
                    if (!/^\d+$/.test(trimmedCount)) {
                        hadFailures = true;
                        continue;
                    }
                    const rawPageCount = Math.max(0, Number.parseInt(trimmedCount, 10) || 0);
                    if (rawPageCount > MAX_PAGES_PER_DEPT) {
                        console.warn(`[Scraper] Page count (${rawPageCount}) for ${server.key}/${degree.id}/${deptName} exceeds MAX_PAGES_PER_DEPT (${MAX_PAGES_PER_DEPT}); truncating.`);
                        hadFailures = true;
                    }
                    const pageCount = Math.min(rawPageCount, MAX_PAGES_PER_DEPT);
                    if (pageCount === 0) continue;

                    for (let page = 1; page <= pageCount; page++) {
                        if (signal && signal.aborted) break;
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
                            if (signal?.aborted) break;
                            continue;
                        }

                        const coursesParsed = safeParseArrayStrict(coursesRaw);
                        if (!coursesParsed.ok) {
                            hadFailures = true;
                            continue;
                        }
                        coursesParsed.items.forEach(c => {
                            const statusStr = toStr(c.status).trim();
                            const statusIdx = /^\d+$/.test(statusStr) ? Number(statusStr) : -1;
                            const statusText = Object.prototype.hasOwnProperty.call(STATUS_DESC, statusIdx) ? STATUS_DESC[statusIdx] : '';
                            const row = [
                                toStr(c.no).trim(),
                                toStr(c.name).trim(),
                                toStr(c.hours).trim(),
                                toStr(c.sectionNo).trim(),
                                stripHtml(c.times),
                                stripHtml(c.lecturers),
                                stripHtml(c.rooms),
                                statusText,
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

            if (signal && signal.aborted) return { wroteAny, hadFailures: true };

            const processed = processScrapedRows(allRows, {
                includeGraduationProjects: degree.id === '3'
            });
            const fileKey = `${server.key}_${degree.id}`;
            const finalPath = path.join(targetDataDir, `${fileKey}.csv`);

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
            const tmpPath = path.join(targetDataDir, `${fileKey}.csv.tmp`);
            try {
                await fs.promises.writeFile(tmpPath, csvContent, 'utf8');
                await renameWithRetry(tmpPath, finalPath);
            } catch (writeErr) {
                await fs.promises.unlink(tmpPath).catch(() => {});
                throw writeErr;
            }

            if (signal && signal.aborted) return { wroteAny, hadFailures: true };

            const nowIso = new Date().toISOString();
            await writeMetadataAtomic(current => ({
                lastUpdate: nowIso,
                files: { ...(current?.files || {}), [fileKey]: nowIso }
            }), targetMetaPath);
            metadata.files[fileKey] = nowIso;
            wroteAny = true;

            console.log(`[Scraper] Saved ${fileKey}.csv with ${processed.length} sections.`);
        } catch (err) {
            anyDegreeFailed = true;
            if (signal?.aborted) return { wroteAny, hadFailures: true };
            console.error(`[Scraper] Error processing ${server.key}_${degree.id}:`, err.message);
        }
    }
    return { wroteAny, hadFailures: anyDegreeFailed || Boolean(signal && signal.aborted) };
}

async function runScraperJob(targetServers = SERVERS, dataDir = null) {
    if (scraperRunning) {
        console.log('[Scraper] Already running, skipping.');
        return;
    }
    const targetDataDir = dataDir || path.dirname(getMetadataPath());
    const metaPath = dataDir ? path.join(dataDir, 'metadata.json') : getMetadataPath();
    const list = Array.isArray(targetServers) && targetServers.length > 0 ? targetServers : SERVERS;
    scraperRunning = true;
    scraperAbortController = new AbortController();
    let resolveDone;
    activeScrapePromise = new Promise(resolve => { resolveDone = resolve; });
    try {
        console.log(`[Scraper] Starting data pull for ${list.length} server(s)...`);
        await fs.promises.mkdir(targetDataDir, { recursive: true });
        let metadata = { lastUpdate: null, files: {} };

        try {
            const rawMeta = await fs.promises.readFile(metaPath, 'utf8');
            const normalized = normalizeMetadata(JSON.parse(rawMeta));
            if (normalized) {
                metadata = normalized;
            }
        } catch { /* ignore if no metadata */ }

        const queue = [...list];
        const workers = Array.from({ length: Math.min(SCRAPE_CONCURRENCY, queue.length) }, async () => {
            while (queue.length > 0 && !scraperAbortController.signal.aborted) {
                const srv = queue.shift();
                if (!srv) break;
                lastServerAttemptMs.set(srv.key, Date.now());
                try {
                    const serverMeta = { lastUpdate: metadata.lastUpdate, files: { ...metadata.files } };
                    const res = await scrapeServer(srv, serverMeta, scraperAbortController.signal, targetDataDir);
                    if (res && res.hadFailures) {
                        failedServers.set(srv.key, Date.now());
                    } else {
                        failedServers.delete(srv.key);
                    }
                } catch (srvErr) {
                    failedServers.set(srv.key, Date.now());
                    console.error(`[Scraper] Unexpected error for ${srv.key}:`, srvErr.message);
                }
            }
        });
        await Promise.all(workers);

        console.log('[Scraper] Done.');
    } catch (err) {
        console.error('[Scraper] Error:', err);
    } finally {
        scraperRunning = false;
        scraperAbortController = null;
        activeScrapePromise = null;
        resolveDone();
    }
}

async function maybeRunScraperJob(dataDir = null) {
    try {
        const now = Date.now();
        const metaPath = dataDir ? path.join(dataDir, 'metadata.json') : getMetadataPath();

        let meta = null;
        try {
            const raw = await fs.promises.readFile(metaPath, 'utf8');
            meta = normalizeMetadata(JSON.parse(raw));
        } catch { /* no file yet — proceed */ }

        const fileMap = meta ? meta.files : {};
        const dueServers = SERVERS.filter(srv => {
            const lastAttempt = lastServerAttemptMs.get(srv.key);
            if (lastAttempt && (now - lastAttempt) < SCRAPE_RETRY_COOLDOWN_MS) {
                return false;
            }
            if (!meta || !meta.lastUpdate) {
                return true;
            }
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
            const oldestMs = Math.min(...timestamps);
            return (now - oldestMs) >= SCRAPE_INTERVAL_MS;
        });

        if (dueServers.length === 0) {
            if (meta && meta.lastUpdate) {
                const ageMs = now - new Date(meta.lastUpdate).getTime();
                if (Number.isFinite(ageMs)) {
                    console.log(`[Scraper] Data is fresh (${Math.round(ageMs / 60000)}m old), skipping.`);
                }
            }
            return;
        }

        return await runScraperJob(dueServers, dataDir);
    } catch (err) {
        console.error('[Scraper] Scheduled check error:', err);
    }
}

module.exports = {
    isScraperRunning,
    abortScraper,
    waitForActiveScrape,
    readResponseTextWithLimit,
    sendRMI,
    scrapeServer,
    runScraperJob,
    maybeRunScraperJob
};
