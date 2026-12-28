import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

/**
 * ============================================================================
 * Web & Desktop Keyboard Input Handling Test Suite
 * ============================================================================
 * Verifies that:
 *   1. Letters 'W' (87), 'X' (88), 'U' (85) are not hijacked as media keys.
 *   2. When actively typing inside form inputs (<input>, <textarea>, contentEditable),
 *      no letter keys or shortcuts call preventDefault() or emit media actions.
 *   3. Escape key continues to emit key:back for dialog dismissal.
 *   4. Outside form inputs, standard shortcuts (e.g. K/Space for playPause) function.
 *   5. Up and Down change the volume, unless the focus is in a list added by a plugin.
 *   6. On desktop, the Back key of a remote (BrowserBack) emits key:back everywhere.
 * ============================================================================
 */

function setupAdapterTest(filePath, adapterExportName, keysName) {
    const source = readFileSync(filePath, 'utf8');

    let keydownListener = null;
    let activeElement = null;
    let pluginListFocus = null;

    const mockDocument = {
        addEventListener(event, handler) {
            if (event === 'keydown') {
                keydownListener = handler;
            }
        },
        removeEventListener() {},
        querySelector(selector) {
            return selector === '.plugin-widget-list.visible .focused' ? pluginListFocus : null;
        },
        get activeElement() {
            return activeElement;
        }
    };

    const emittedEvents = [];
    const mockEventBus = {
        emit(event, payload) {
            emittedEvents.push({ event, payload });
        },
        on() {},
        off() {}
    };

    const mockStorage = {
        getItem() { return null; },
        setItem() {},
        flush() {}
    };

    const mockLogger = {
        create() {
            return { debug() {}, info() {}, warn() {}, error() {} };
        }
    };

    const mockWindow = {
        location: { hash: '#/home' }
    };

    const cleanedSource = source
        .replace(/import\s+[\s\S]*?from\s+['"].*?['"];?/g, '')
        .replace(/export\s+default\s+.*?;?/g, '')
        .replace(/export\s+const\s+(\w+)\s*=/g, 'const $1 =');

    const context = {
        document: mockDocument,
        window: mockWindow,
        navigator: { userAgent: 'Chrome/120.0' },
        eventBus: mockEventBus,
        storage: mockStorage,
        logger: mockLogger,
        console,
        Boolean,
        Date
    };

    vm.createContext(context);
    vm.runInContext(cleanedSource + `\nthis.adapter = ${adapterExportName}; this.KEYS = ${keysName};`, context);

    const adapter = context.adapter;
    const KEYS = context.KEYS;

    adapter._setupKeyHandler();

    return {
        adapter,
        KEYS,
        emittedEvents,
        mockWindow,
        setActiveElement: (elem) => { activeElement = elem; },
        setPluginListFocus: (elem) => { pluginListFocus = elem; },
        dispatchKey: (key, keyCode) => {
            let prevented = false;
            const event = {
                key,
                keyCode,
                preventDefault() { prevented = true; },
                ctrlKey: false,
                altKey: false,
                metaKey: false
            };
            keydownListener(event);
            return { prevented, event };
        }
    };
}

test('WebAdapter: WEB_KEYS does not contain bogus media aliases for W, X, U', () => {
    const { KEYS } = setupAdapterTest('./src/web/WebAdapter.js', 'webAdapter', 'WEB_KEYS');

    assert.equal(KEYS.MEDIA_PLAY_PAUSE_ALT, undefined, 'MEDIA_PLAY_PAUSE_ALT (85) must be removed');
    assert.equal(KEYS.MEDIA_NEXT_ALT, undefined, 'MEDIA_NEXT_ALT (87) must be removed');
    assert.equal(KEYS.MEDIA_PREV_ALT, undefined, 'MEDIA_PREV_ALT (88) must be removed');
});

test('WebAdapter: All letters (including W, X, U) are allowed in text inputs without preventDefault', () => {
    const harness = setupAdapterTest('./src/web/WebAdapter.js', 'webAdapter', 'WEB_KEYS');

    harness.setActiveElement({
        tagName: 'INPUT',
        type: 'text'
    });

    // Test 'w' / 'W' (keyCode 87)
    let res = harness.dispatchKey('w', 87);
    assert.equal(res.prevented, false, "'w' must not be prevented in input");

    // Test 'x' / 'X' (keyCode 88)
    res = harness.dispatchKey('x', 88);
    assert.equal(res.prevented, false, "'x' must not be prevented in input");

    // Test 'u' / 'U' (keyCode 85)
    res = harness.dispatchKey('u', 85);
    assert.equal(res.prevented, false, "'u' must not be prevented in input");

    // Test other letters like 'k', 'j', 'l', 'm', 'f' (player shortcuts)
    for (const [char, code] of [['k', 75], ['j', 74], ['l', 76], ['m', 77], ['f', 70]]) {
        res = harness.dispatchKey(char, code);
        assert.equal(res.prevented, false, `'${char}' must not be prevented in input`);
    }

    // Verify no media events were emitted while typing
    assert.equal(harness.emittedEvents.length, 0, 'No media shortcuts should be emitted when typing in input');
});

test('WebAdapter: Escape inside input field emits key:back and prevents default', () => {
    const harness = setupAdapterTest('./src/web/WebAdapter.js', 'webAdapter', 'WEB_KEYS');

    harness.setActiveElement({
        tagName: 'INPUT',
        type: 'text'
    });

    const res = harness.dispatchKey('Escape', 27);
    assert.equal(res.prevented, true, 'Escape should call preventDefault');
    assert.equal(harness.emittedEvents.some(e => e.event === 'key:back'), true, 'Escape should emit key:back');
});

test('DesktopAdapter: DESKTOP_KEYS does not contain bogus media aliases for W, X, U', () => {
    const { KEYS } = setupAdapterTest('./src/desktop/DesktopAdapter.js', 'desktopAdapter', 'DESKTOP_KEYS');

    assert.equal(KEYS.MEDIA_PLAY_PAUSE_ALT, undefined, 'MEDIA_PLAY_PAUSE_ALT (85) must be removed');
    assert.equal(KEYS.MEDIA_NEXT_ALT, undefined, 'MEDIA_NEXT_ALT (87) must be removed');
    assert.equal(KEYS.MEDIA_PREV_ALT, undefined, 'MEDIA_PREV_ALT (88) must be removed');
});

test('DesktopAdapter: All letters (including W, X, U) are allowed in text inputs without preventDefault', () => {
    const harness = setupAdapterTest('./src/desktop/DesktopAdapter.js', 'desktopAdapter', 'DESKTOP_KEYS');

    harness.setActiveElement({
        tagName: 'INPUT',
        type: 'text'
    });

    // Test 'w' / 'W' (keyCode 87)
    let res = harness.dispatchKey('w', 87);
    assert.equal(res.prevented, false, "'w' must not be prevented in input");

    // Test 'x' / 'X' (keyCode 88)
    res = harness.dispatchKey('x', 88);
    assert.equal(res.prevented, false, "'x' must not be prevented in input");

    // Test 'u' / 'U' (keyCode 85)
    res = harness.dispatchKey('u', 85);
    assert.equal(res.prevented, false, "'u' must not be prevented in input");

    // Test textarea element as well
    harness.setActiveElement({
        tagName: 'TEXTAREA'
    });
    res = harness.dispatchKey('u', 85);
    assert.equal(res.prevented, false, "'u' must not be prevented in textarea");

    // Verify no media events were emitted while typing
    assert.equal(harness.emittedEvents.length, 0, 'No media shortcuts should be emitted when typing in input');
});

test('DesktopAdapter: Outside inputs during video playback, media shortcuts still function', () => {
    const harness = setupAdapterTest('./src/desktop/DesktopAdapter.js', 'desktopAdapter', 'DESKTOP_KEYS');

    // Outside input (e.g. focused on container or button)
    harness.setActiveElement({
        tagName: 'DIV'
    });
    harness.mockWindow.location.hash = '#/player';

    // Press 'k' for play/pause
    const res = harness.dispatchKey('k', 75);
    assert.equal(res.prevented, true, "'k' in player outside inputs should call preventDefault");
    assert.equal(harness.emittedEvents.some(e => e.event === 'key:playPause'), true, "'k' should emit key:playPause");
});

for (const [file, name, keys] of [
    ['./src/web/WebAdapter.js', 'webAdapter', 'WEB_KEYS'],
    ['./src/desktop/DesktopAdapter.js', 'desktopAdapter', 'DESKTOP_KEYS']
]) {
    test(`${name}: Up and Down go through a plugin list that has the focus, and change the volume otherwise`, () => {
        const harness = setupAdapterTest(file, name, keys);
        harness.setActiveElement({ tagName: 'DIV' });
        harness.mockWindow.location.hash = '#/player';
        const press = () => {
            harness.emittedEvents.length = 0;
            harness.dispatchKey('ArrowUp', 38);
            harness.dispatchKey('ArrowDown', 40);
            return harness.emittedEvents.map((e) => e.event);
        };

        assert.deepEqual(press(), ['remote:volumeup', 'remote:volumedown']);
        harness.setPluginListFocus({});
        assert.deepEqual(press(), ['key:up', 'key:down']);
    });
}

for (const [where, tagName, hash] of [
    ['on a page', 'DIV', '#/details/1'],
    ['in the player', 'DIV', '#/player'],
    ['in a text input', 'INPUT', '#/search']
]) {
    test(`desktopAdapter: the Back key of a remote goes back ${where}`, () => {
        const harness = setupAdapterTest('./src/desktop/DesktopAdapter.js', 'desktopAdapter', 'DESKTOP_KEYS');
        harness.setActiveElement({ tagName, type: 'text' });
        harness.mockWindow.location.hash = hash;

        const res = harness.dispatchKey('BrowserBack', 166);

        assert.equal(res.prevented, true);
        assert.deepEqual(harness.emittedEvents.map((e) => e.event), ['key:back']);
    });
}
