const fs = require('fs');
const path = require('path');

let META_PATH = path.join(__dirname, '..', 'public', 'data', 'metadata.json');
let cachedMetadata = null;
let metadataWriteChain = Promise.resolve();

function initMetadataPath(p) {
    META_PATH = p;
    cachedMetadata = null;
    metadataWriteChain = Promise.resolve();
}

function getMetadataPath() {
    return META_PATH;
}

function getCachedMetadata() {
    return cachedMetadata;
}

function setCachedMetadata(meta) {
    cachedMetadata = meta;
}

function _setMetadataPathForTests(p) {
    initMetadataPath(p);
}

function normalizeMetadata(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const lastUpdate = typeof parsed.lastUpdate === 'string' ? parsed.lastUpdate : null;
    const files = {};
    if (parsed.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files)) {
        for (const [k, v] of Object.entries(parsed.files)) {
            if (typeof v === 'string') {
                files[k] = v;
            }
        }
    }
    return { lastUpdate, files };
}

function loadMetadataSync() {
    try {
        const raw = fs.readFileSync(META_PATH, 'utf8');
        const normalized = normalizeMetadata(JSON.parse(raw));
        if (normalized) {
            cachedMetadata = normalized;
            return normalized;
        }
    } catch { /* no metadata yet */ }
    return null;
}

async function renameWithRetry(src, dest, retries = 3, delayMs = 50) {
    for (let i = 0; ; i++) {
        try {
            await fs.promises.rename(src, dest);
            return;
        } catch (err) {
            if ((err?.code === 'EPERM' || err?.code === 'EBUSY') && i < retries) {
                await new Promise(resolve => setTimeout(resolve, delayMs * (i + 1)));
                continue;
            }
            throw err;
        }
    }
}

function writeMetadataAtomic(snapshotOrUpdater, customMetaPath) {
    const next = metadataWriteChain.catch(() => {}).then(async () => {
        const targetPath = customMetaPath || META_PATH;
        const isActivePath = path.resolve(targetPath) === path.resolve(META_PATH);
        let current;
        if (isActivePath) {
            current = normalizeMetadata(cachedMetadata) || loadMetadataSync() || { lastUpdate: null, files: {} };
        } else {
            try {
                const raw = await fs.promises.readFile(targetPath, 'utf8');
                current = normalizeMetadata(JSON.parse(raw)) || { lastUpdate: null, files: {} };
            } catch {
                current = { lastUpdate: null, files: {} };
            }
        }
        const currentClone = { lastUpdate: current.lastUpdate, files: { ...current.files } };
        const rawSnapshot = typeof snapshotOrUpdater === 'function'
            ? snapshotOrUpdater(currentClone)
            : snapshotOrUpdater;
        const snapshot = normalizeMetadata(rawSnapshot) || { lastUpdate: null, files: {} };
        const metaTmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
        try {
            await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
            await fs.promises.writeFile(metaTmpPath, JSON.stringify(snapshot), 'utf8');
            await renameWithRetry(metaTmpPath, targetPath);
            if (isActivePath) {
                cachedMetadata = snapshot;
            }
            return snapshot;
        } catch (err) {
            await fs.promises.unlink(metaTmpPath).catch(() => {});
            throw err;
        }
    });
    metadataWriteChain = next.catch(() => {});
    return next;
}

function waitForMetadataWrites() {
    return metadataWriteChain.catch(() => {});
}

module.exports = {
    initMetadataPath,
    getMetadataPath,
    getCachedMetadata,
    setCachedMetadata,
    normalizeMetadata,
    loadMetadataSync,
    renameWithRetry,
    writeMetadataAtomic,
    waitForMetadataWrites,
    _setMetadataPathForTests
};
