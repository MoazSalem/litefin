import assert from 'node:assert/strict';
import test from 'node:test';

// Faithful Map-backed localStorage boundary mock.
const diskStorage = new Map();
globalThis.localStorage = {
    get length() {
        return diskStorage.size;
    },
    key: (idx) => Array.from(diskStorage.keys())[idx] ?? null,
    getItem: (key) => (diskStorage.has(key) ? diskStorage.get(key) : null),
    setItem: (key, val) => diskStorage.set(key, String(val)),
    removeItem: (key) => diskStorage.delete(key),
    clear: () => diskStorage.clear()
};
globalThis.window = globalThis;
globalThis.document = { addEventListener: () => {}, createElement: () => ({ canPlayType: () => '' }) };

const { storage } = await import('../src/utils/StorageService.js');

function resetStorageState() {
    diskStorage.clear();
    storage._userSettingsParsed?.clear();
    storage._cache.clear();
    storage._dirtyKeys.clear();
    storage._removedKeys.clear();
    if (storage._flushTimer !== null) {
        clearTimeout(storage._flushTimer);
        storage._flushTimer = null;
    }
    storage._initialized = true;
}

function seedPerUserBlob(keyCount) {
    resetStorageState();
    storage.setItem('litefin:activeUserId', 'user-1');
    storage.setItem('litefin:settings_per_user', 'true');
    const blob = {};
    for (let i = 0; i < keyCount; i++) blob[`pref:k${i}`] = `v${i}`;
    storage.setItem('litefin:user_settings_user-1', JSON.stringify(blob));
    storage.flush();
    return blob;
}

// Count JSON.parse calls whose input is the per-user settings blob.
// Wraps (does not replace) the real JSON.parse.
function countBlobParses(fn) {
    const realParse = JSON.parse;
    let count = 0;
    JSON.parse = (text, reviver) => {
        if (typeof text === 'string' && text.includes('"pref:k0"')) count++;
        return realParse(text, reviver);
    };
    try {
        const result = fn();
        return { result, count };
    } finally {
        JSON.parse = realParse;
    }
}

test('per-user reads do not re-parse the whole settings blob on every getItem', async () => {
    seedPerUserBlob(300);

    const { count } = countBlobParses(() => {
        for (let i = 0; i < 300; i++) {
            assert.equal(storage.getItem(`pref:k${i}`), `v${i}`);
        }
        return null;
    });

    assert.ok(
        count <= 2,
        `300 per-user getItem calls parsed the settings blob ${count} times (expected <= 2)`
    );
});

test('per-user writes/removals still round-trip through the blob', () => {
    seedPerUserBlob(300);

    storage.setItem('pref:k0', 'changed');
    assert.equal(storage.getItem('pref:k0'), 'changed');

    storage.removeItem('pref:k1');
    assert.equal(storage.getItem('pref:k1'), null);

    const removed = storage.clearByPrefix('pref:k29');
    // pref:k29, pref:k290..pref:k299
    assert.equal(removed, 11);
    assert.equal(storage.getItem('pref:k29'), null);
    assert.equal(storage.getItem('pref:k290'), null);
    assert.equal(storage.getItem('pref:k2'), 'v2');

    storage.flush();
    const persisted = JSON.parse(diskStorage.get('litefin:user_settings_user-1'));
    assert.equal(persisted['pref:k0'], 'changed');
    assert.equal(persisted['pref:k29'], undefined);
});

test('externally replaced user blob is picked up (cache invalidation)', () => {
    seedPerUserBlob(10);
    assert.equal(storage.getItem('pref:k0'), 'v0'); // warm any cached parse

    // Simulate BackupTab restore writing a whole new blob via the global path.
    storage.setItem('litefin:user_settings_user-1', JSON.stringify({ 'pref:external': 'yes' }));

    assert.equal(storage.getItem('pref:external'), 'yes');
    assert.equal(storage.getItem('pref:k0'), null);
});

test('global (non per-user) mode behavior is unchanged', () => {
    resetStorageState();
    storage.setItem('litefin:settings_per_user', 'false');
    storage.setItem('pref:g', '1');
    assert.equal(storage.getItem('pref:g'), '1');
    storage.removeItem('pref:g');
    assert.equal(storage.getItem('pref:g'), null);
});
