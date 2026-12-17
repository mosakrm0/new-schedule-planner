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
    return {
        lastUpdate: parsed.lastUpdate ?? null,
        files: (parsed.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files))
            ? parsed.files
            : {}
    };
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

function writeMetadataAtomic(snapshotOrUpdater) {
    const next = metadataWriteChain.catch(() => {}).then(async () => {
        const current = normalizeMetadata(cachedMetadata) || loadMetadataSync() || { lastUpdate: null, files: {} };
        const rawSnapshot = typeof snapshotOrUpdater === 'function'
            ? snapshotOrUpdater(current)
            : snapshotOrUpdater;
        const snapshot = normalizeMetadata(rawSnapshot) || { lastUpdate: null, files: {} };
        const metaTmpPath = `${META_PATH}.tmp`;
        try {
            await fs.promises.mkdir(path.dirname(META_PATH), { recursive: true });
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
    writeMetadataAtomic,
    waitForMetadataWrites,
    _setMetadataPathForTests
};
