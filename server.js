const express = require('express');
const compression = require('compression');
const fs = require('fs');
const path = require('path');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const {
    loadAllowlistedEnv,
    SERVERS,
    SCRAPE_CHECK_MS
} = require('./lib/config');
const {
    initMetadataPath,
    getMetadataPath,
    getCachedMetadata,
    setCachedMetadata,
    normalizeMetadata,
    loadMetadataSync,
    writeMetadataAtomic,
    waitForMetadataWrites,
    _setMetadataPathForTests
} = require('./lib/metadata');
const {
    isScraperRunning,
    abortScraper,
    waitForActiveScrape,
    readResponseTextWithLimit,
    sendRMI,
    scrapeServer,
    runScraperJob,
    maybeRunScraperJob
} = require('./lib/scraper');

loadAllowlistedEnv();

const app = express();
const configuredDataDir = (process.env.DATA_DIR || '').trim();
const DATA_DIR = configuredDataDir || path.join(__dirname, 'public', 'data');
initMetadataPath(path.join(DATA_DIR, 'metadata.json'));
loadMetadataSync();

const trustProxyEnv = (process.env.TRUST_PROXY || '').trim().toLowerCase();
const isManagedProxyEnv = Boolean(
    process.env.RAILWAY_ENVIRONMENT ||
    process.env.RAILWAY_PROJECT_ID ||
    process.env.RENDER ||
    process.env.FLY_APP_NAME ||
    process.env.K_SERVICE ||
    process.env.COOLIFY_URL
);
if (trustProxyEnv === 'true') {
    app.set('trust proxy', 1);
} else if (/^\d+$/.test(trustProxyEnv) && Number.parseInt(trustProxyEnv, 10) > 0) {
    app.set('trust proxy', Number.parseInt(trustProxyEnv, 10));
} else if (trustProxyEnv === '' && isManagedProxyEnv) {
    app.set('trust proxy', 1);
} else if (trustProxyEnv !== '' && trustProxyEnv !== 'false' && trustProxyEnv !== '0') {
    console.warn(`[Server] Unrecognized TRUST_PROXY value "${process.env.TRUST_PROXY}"; ignoring.`);
}

const enableHstsUpgrade = (process.env.ENABLE_HSTS_UPGRADE || '').trim().toLowerCase() === 'true';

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

// Block encoded/obfuscated paths targeting /data or temporary atomic-write files
app.use((req, res, next) => {
    let decodedPath;
    try {
        decodedPath = decodeURIComponent(req.path);
    } catch {
        return res.status(400).end();
    }
    const lowerDecoded = decodedPath.toLowerCase();
    const trimmedDecoded = lowerDecoded.replace(/[\s.]+$/, '');
    if (trimmedDecoded.endsWith('.tmp') || /\.tmp[\s.]*\//.test(lowerDecoded)) {
        return res.status(404).end();
    }
    if (/^\/+data(\/|$)/i.test(decodedPath) && !/^\/data(\/|$)/i.test(req.path)) {
        return res.status(404).end();
    }
    next();
});

app.use('/data', dataLimiter);

if (configuredDataDir) {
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
    // Defense-in-depth guard right before express.static('public')
    app.use((req, res, next) => {
        try {
            if (/^\/+data(\/|$)/i.test(decodeURIComponent(req.path))) {
                return res.status(404).end();
            }
        } catch {
            return res.status(400).end();
        }
        next();
    });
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
        } else if (/\.(jpg|jpeg|png|gif|webp|woff2?)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=86400');
        }
    }
}));

app.get('/last-update', apiLimiter, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cached = normalizeMetadata(getCachedMetadata());
    if (cached) {
        return res.json(cached);
    }
    try {
        const raw = await fs.promises.readFile(getMetadataPath(), 'utf8');
        const normalized = normalizeMetadata(JSON.parse(raw));
        if (!normalized) {
            return res.json({ lastUpdate: null, files: {} });
        }
        setCachedMetadata(normalized);
        res.json(normalized);
    } catch {
        res.json({ lastUpdate: null, files: {} });
    }
});

app.get('/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        status: 'ok',
        uptime: Math.floor(process.uptime()),
        scraperRunning: isScraperRunning(),
        lastUpdate: getCachedMetadata()?.lastUpdate || null
    });
});

app.use((err, req, res, next) => {
    console.error('[Server] Unhandled error:', err);
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599
        ? err.status
        : 500;
    const message = status >= 500
        ? (process.env.NODE_ENV === 'production' ? 'Internal Server Error' : (err?.message || 'Internal Server Error'))
        : (typeof err?.message === 'string' && err.message ? err.message : 'Bad Request');
    res.status(status).json({ error: message });
});

let startupTimer = null;
let scrapeInterval = null;
let httpServer = null;
let shuttingDown = false;
let signalsRegistered = false;

function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}, shutting down gracefully...`);
    if (startupTimer) clearTimeout(startupTimer);
    if (scrapeInterval) clearInterval(scrapeInterval);
    abortScraper();

    const finish = () => {
        waitForActiveScrape(2500)
            .then(() => waitForMetadataWrites())
            .finally(() => process.exit(0));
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
    if ((process.env.DISABLE_SCRAPER || '').trim().toLowerCase() !== 'true') {
        startupTimer = setTimeout(() => maybeRunScraperJob(DATA_DIR), 1000);
        scrapeInterval = setInterval(() => maybeRunScraperJob(DATA_DIR), SCRAPE_CHECK_MS);
    }
    let PORT = 3000;
    const rawPort = process.env.PORT === undefined ? '' : String(process.env.PORT).trim();
    if (rawPort !== '') {
        if (!/^\d+$/.test(rawPort)) {
            console.error(`[Server] Invalid PORT "${process.env.PORT}": must be an integer between 0 and 65535.`);
            process.exit(1);
        }
        const parsedPort = Number(rawPort);
        if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
            console.error(`[Server] Invalid PORT "${process.env.PORT}": must be an integer between 0 and 65535.`);
            process.exit(1);
        }
        PORT = parsedPort;
    }
    httpServer = app.listen(PORT, () => {
        const addr = httpServer.address();
        const boundPort = (addr && typeof addr === 'object' && addr.port !== undefined) ? addr.port : PORT;
        console.log(`Server running -> 0.0.0.0:${boundPort}`);
    });
    httpServer.keepAliveTimeout = 65000;
    httpServer.headersTimeout = 66000;
    httpServer.requestTimeout = 30000;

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
