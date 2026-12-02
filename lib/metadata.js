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

function waitForMetadataWrites() {
    return metadataWriteChain.catch(() => {});
}

module.exports = {
    initMetadataPath,
    getMetadataPath,
    getCachedMetadata,
    setCachedMetadata,
    loadMetadataSync,
    writeMetadataAtomic,
    waitForMetadataWrites,
    _setMetadataPathForTests
};
