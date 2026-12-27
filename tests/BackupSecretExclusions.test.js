import assert from 'node:assert/strict';
import test from 'node:test';

// ============================================================================
// Environment Mock for ES Module Imports in Node.js
// (Same faithful localStorage/DOM boundary mocks as BackupRestore.test.js)
// ============================================================================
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

globalThis.document = {
    addEventListener: () => {},
    createElement: () => ({ canPlayType: () => '' })
};

globalThis.screen = { width: 1920, height: 1080 };
globalThis.window = globalThis;
globalThis.window.location = { href: 'file:///index.html#/settings', protocol: 'file:', reload: () => {} };
globalThis.addEventListener = () => {};

try {
    Object.defineProperty(globalThis.navigator, 'userAgent', {
        value: 'Mozilla/5.0 (SmartHub; SMART-TV; U; Linux/Tizen)',
        configurable: true
    });
} catch (_) {
    // Ignore if navigator is non-configurable
}

const { storage } = await import('../src/utils/StorageService.js');
const { api } = await import('../src/api/index.js');
const { BackupTab } = await import('../src/pages/settings/tabs/BackupTab.js');

function resetStorageState() {
    diskStorage.clear();
    storage._cache.clear();
    storage._dirtyKeys.clear();
    storage._removedKeys.clear();
    if (storage._flushTimer !== null) {
        clearTimeout(storage._flushTimer);
        storage._flushTimer = null;
    }
    storage._initialized = true;
}

test('BackupTab: PIN hashes and custom proxy headers are excluded from backup payload', async () => {
    resetStorageState();

    // Device-bound secrets that must never leave this device in a cloud backup
    storage.setItem('pin:user-1', 'pbkdf2:local-pin-hash');
    storage.setItem(
        'litefin:customHeaders:https://jf.example.com',
        JSON.stringify([{ key: 'CF-Access-Client-Secret', value: 'super-secret-token', enabled: true }])
    );
    // Ordinary preference that must be backed up
    storage.setItem('pref:themeVariant', 'midnight');
    storage.flush();

    let postedPayload = null;
    const origPost = api.post;
    api.post = async (_url, body) => {
        postedPayload = body;
        return {};
    };

    try {
        const tab = new BackupTab({ _triggerHardReload: () => {} });
        await tab._sendBackup({ Name: 'Secret Check' });
    } finally {
        api.post = origPost;
    }

    assert.ok(postedPayload && postedPayload.Settings, 'Backup payload must contain Settings JSON');
    const parsed = JSON.parse(postedPayload.Settings);
    assert.equal(parsed['pin:user-1'], undefined, 'PIN hash must not be uploaded in backups');
    assert.equal(
        parsed['litefin:customHeaders:https://jf.example.com'],
        undefined,
        'Custom proxy header secrets must not be uploaded in backups'
    );
    assert.equal(parsed['pref:themeVariant'], 'midnight', 'Ordinary preferences must still be backed up');
});

test('BackupTab: restore ignores PIN/custom-header keys from legacy backups and keeps local secrets', async () => {
    resetStorageState();

    // This device's own secrets, set before restoring someone else's backup
    storage.setItem('pin:user-1', 'pbkdf2:local-pin-hash');
    storage.setItem(
        'litefin:customHeaders:https://jf.example.com',
        JSON.stringify([{ key: 'CF-Access-Client-Id', value: 'local-id', enabled: true }])
    );
    storage.flush();

    // A legacy backup created before secret exclusion existed
    const legacyBackup = {
        Settings: JSON.stringify({
            'pin:user-1': 'pbkdf2:foreign-pin-hash',
            'litefin:customHeaders:https://jf.example.com': JSON.stringify([
                { key: 'CF-Access-Client-Secret', value: 'foreign-secret', enabled: true }
            ]),
            'pref:themeVariant': 'midnight'
        })
    };

    const tab = new BackupTab({ _triggerHardReload: () => {} });
    await tab.handleRestoreNow(legacyBackup);

    assert.equal(storage.getItem('pin:user-1'), 'pbkdf2:local-pin-hash', 'Local PIN hash must survive restore');
    assert.ok(
        (storage.getItem('litefin:customHeaders:https://jf.example.com') || '').includes('local-id'),
        'Local custom headers must survive restore'
    );
    assert.equal(storage.getItem('pref:themeVariant'), 'midnight', 'Ordinary preferences must still restore');
});

test('BackupTab: custom-header secrets are not uploaded inside per-user profile blobs', async () => {
    resetStorageState();
    storage.setItem('litefin:activeUserId', 'user-1');
    storage.setItem('litefin:settings_per_user', 'true');
    // Non-global keys route into the per-user blob in this mode.
    storage.setItem(
        'litefin:customHeaders:https://jf.example.com',
        JSON.stringify([{ key: 'CF-Access-Client-Secret', value: 'super-secret-token', enabled: true }])
    );
    storage.setItem('pin:user-1', 'pbkdf2:local-pin-hash');
    storage.setItem('pref:themeVariant', 'midnight');
    storage.flush();

    let postedPayload = null;
    const origPost = api.post;
    api.post = async (_url, body) => {
        postedPayload = body;
        return {};
    };
    try {
        const tab = new BackupTab({ _triggerHardReload: () => {} });
        await tab._sendBackup({ Name: 'Per User Check' });
    } finally {
        api.post = origPost;
    }

    assert.ok(postedPayload && postedPayload.Settings, 'Backup payload must contain Settings JSON');
    assert.ok(!postedPayload.Settings.includes('super-secret-token'), 'custom-header secret must not appear anywhere in the payload (incl. profile blobs)');
    assert.ok(!postedPayload.Settings.includes('local-pin-hash'), 'PIN hash must not appear anywhere in the payload');
    assert.ok(postedPayload.Settings.includes('midnight'), 'ordinary preferences must still be backed up');
});

test('BackupTab: restore ignores secrets nested in legacy per-user blobs and keeps local ones', async () => {
    resetStorageState();
    storage.setItem('litefin:activeUserId', 'user-1');
    storage.setItem('litefin:settings_per_user', 'true');
    storage.setItem(
        'litefin:customHeaders:https://jf.example.com',
        JSON.stringify([{ key: 'CF-Access-Client-Id', value: 'local-id', enabled: true }])
    );
    storage.setItem('pin:user-1', 'pbkdf2:local-pin-hash');
    storage.flush();

    const legacyBlob = {
        'litefin:customHeaders:https://jf.example.com': JSON.stringify([
            { key: 'CF-Access-Client-Secret', value: 'foreign-secret', enabled: true }
        ]),
        'pref:themeVariant': 'midnight'
    };
    const legacyBackup = {
        Settings: JSON.stringify({
            'litefin:settings_per_user': 'true',
            'litefin:user_settings_user-1': JSON.stringify(legacyBlob)
        })
    };

    const tab = new BackupTab({ _triggerHardReload: () => {} });
    await tab.handleRestoreNow(legacyBackup);

    const headersAfter = storage.getItem('litefin:customHeaders:https://jf.example.com') || '';
    assert.ok(headersAfter.includes('local-id'), 'local custom headers must survive restore');
    assert.ok(!headersAfter.includes('foreign-secret'), 'foreign custom-header secret from legacy blob must not be adopted');
    assert.equal(storage.getItem('pin:user-1'), 'pbkdf2:local-pin-hash', 'Local PIN hash must survive restore');
    assert.equal(storage.getItem('pref:themeVariant'), 'midnight', 'Ordinary preferences must still restore');
});

test('BackupTab: restore recovers from a corrupt active per-user blob instead of aborting', async () => {
    resetStorageState();
    storage.setItem('litefin:activeUserId', 'user-1');
    storage.setItem('litefin:settings_per_user', 'true');
    storage.setItem('pref:themeVariant', 'before');
    storage.flush();
    // Corrupt the active blob directly (global key write, as restore/other
    // tooling would): subsequent per-user reads of the blob would throw.
    storage.setItem('litefin:user_settings_user-1', 'not-json{{{');
    storage.flush();
    assert.throws(() => storage.getItem('pref:themeVariant'));

    let reloaded = false;
    const tab = new BackupTab({
        _triggerHardReload: () => {
            reloaded = true;
        }
    });
    await tab.handleRestoreNow({
        Settings: JSON.stringify({ 'pref:themeVariant': 'midnight' })
    });

    assert.equal(reloaded, true, 'restore must complete (reload) despite corrupt prior blob');
    assert.equal(storage.getItem('pref:themeVariant'), 'midnight', 'restored preference must be readable after recovery');
});

test('BackupTab: active user custom headers win over inactive blob values on restore', async () => {
    resetStorageState();
    storage.setItem('litefin:activeUserId', 'user-1');
    storage.setItem('litefin:settings_per_user', 'true');
    // Inactive user-2 blob seeded FIRST (insertion order must not matter).
    storage.setItem(
        'litefin:user_settings_user-2',
        JSON.stringify({
            'litefin:customHeaders:https://jf.example.com': JSON.stringify([
                { key: 'CF-Access-Client-Id', value: 'inactive-value', enabled: true }
            ])
        })
    );
    storage.setItem(
        'litefin:customHeaders:https://jf.example.com',
        JSON.stringify([{ key: 'CF-Access-Client-Id', value: 'active-value', enabled: true }])
    );
    storage.flush();

    const tab = new BackupTab({ _triggerHardReload: () => {} });
    await tab.handleRestoreNow({ Settings: JSON.stringify({ 'pref:themeVariant': 'midnight' }) });

    const headersAfter = storage.getItem('litefin:customHeaders:https://jf.example.com') || '';
    assert.ok(headersAfter.includes('active-value'), 'active user value must win');
    assert.ok(!headersAfter.includes('inactive-value'), 'inactive user value must not shadow the active one');
});
