import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers';
import vm from 'node:vm';

const storageMap = new Map();
const documentTarget = { addEventListener() {}, removeEventListener() {} };

globalThis.window = {
    innerWidth: 1920,
    innerHeight: 1080,
    screen: { width: 1920, height: 1080 }
};
globalThis.localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
    clear: () => storageMap.clear(),
    key: (i) => Array.from(storageMap.keys())[i] ?? null,
    get length() {
        return storageMap.size;
    }
};
globalThis.document = Object.assign(documentTarget, {
    documentElement: { clientWidth: 1920, clientHeight: 1080 },
    body: { appendChild: () => {} },
    createElement: () => ({
        classList: { add() {}, remove() {}, toggle() {} },
        style: {},
        canPlayType: () => ''
    })
});

const { PlayerSettings } = await import('../src/utils/PlayerSettings.js');
const { platformInfo } = await import('../src/utils/PlatformInfo.js');
const { SubtitlesTab } = await import('../src/pages/settings/tabs/SubtitlesTab.js');
const { WebOSPlayer } = await import('../src/player/core/WebOSPlayer.js');
const { SubtitleParser } = await import('../src/player/core/SubtitleParser.js');

// Load SubtitleManager via VM (same pattern as SubtitleOverlappingAndPositioning.test.js)
// to avoid Node ESM CSS import limitations from libjass.
const subManagerSource = readFileSync(new URL('../src/player/core/SubtitleManager.js', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/^import .*;\n/gm, '')
    .replace('export default class SubtitleManager', 'class SubtitleManager')
    .replace(/^export .*;\n?/gm, '')
    .replace(/^export default .*;\n?/gm, '');

function createSubtitleManager({ settings = {}, fetchMock } = {}) {
    const context = vm.createContext({
        logger: { create: () => ({ info() {}, warn() {}, error() {}, debug() {} }) },
        FontLoader: { clearContainerFonts() {} },
        PlayerSettings: { get: (key) => (key in settings ? settings[key] : '') },
        SubtitleParser,
        MediaHelper: { getSubtitleUrl: () => '/subtitle.vtt' },
        customHeaders: { getHeadersForUrl: () => ({}) },
        i18n: { t: (k) => k },
        platformInfo: { hasWasmSupport: false },
        toast: { show() {} },
        fetch: fetchMock || (() => Promise.reject(new Error('unexpected fetch'))),
        Math
    });
    const SubtitleManagerClass = vm.runInContext(subManagerSource + '\nSubtitleManager;', context);
    return new SubtitleManagerClass({});
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function createMediaStreams() {
    return [
        { Type: 'Video', Index: 0, Codec: 'hevc', VideoRangeType: 'SDR' },
        { Type: 'Audio', Index: 1, Codec: 'eac3', Language: 'eng' },
        { Type: 'Subtitle', Index: 2, Codec: 'subrip', Language: 'eng', IsExternal: false, DisplayTitle: 'English' },
        { Type: 'Subtitle', Index: 3, Codec: 'subrip', Language: 'tur', IsExternal: false, DisplayTitle: 'Turkish' },
        { Type: 'Subtitle', Index: 4, Codec: 'subrip', Language: 'spa', IsExternal: true, DisplayTitle: 'Spanish (Ext)' },
        { Type: 'Subtitle', Index: 5, Codec: 'mov_text', Language: 'fra', IsExternal: false, DisplayTitle: 'French' },
        { Type: 'Subtitle', Index: 6, Codec: 'ass', Language: 'jpn', IsExternal: false, DisplayTitle: 'Japanese (ASS)' }
    ];
}

function createFakeVideo(mediaId = 'media-1') {
    return {
        playbackRate: 1,
        mediaId,
        style: {},
        textTracks: [],
        pause() {},
        load() {},
        removeAttribute() {},
        firstChild: null
    };
}

function createWebOSPlayer({ mediaId = 'media-1', isHls = false, streams = createMediaStreams() } = {}) {
    const player = new WebOSPlayer({
        container: { style: {}, appendChild() {} },
        onEvent: () => {}
    });
    player._videoElement = createFakeVideo(mediaId);
    player._isHls = isHls;
    player._currentPlayOptions = { mediaSource: { MediaStreams: streams } };
    return player;
}

function createFakeSubtitlesTabPage() {
    return {
        prefLanguages: [],
        _renderDropdown: (id) => `<select id="${id}"></select>`,
        _renderSlider: (id) => `<input id="${id}" />`,
        $: () => null
    };
}

test('PlayerSettings: webosNativeSubtitles defaults to false and persists changes', () => {
    storageMap.clear();
    assert.equal(PlayerSettings.get('webosNativeSubtitles'), false);
    PlayerSettings.set('webosNativeSubtitles', true);
    assert.equal(PlayerSettings.get('webosNativeSubtitles'), true);
    PlayerSettings.reset('webosNativeSubtitles');
    assert.equal(PlayerSettings.get('webosNativeSubtitles'), false);
});

test('SubtitlesTab: shows experimental native subtitle toggle only when webOS native player is active', () => {
    const prevIsWebOS = platformInfo._isWebOS;
    storageMap.clear();
    try {
        const tab = new SubtitlesTab(createFakeSubtitlesTabPage());

        // Non-webOS platform: hidden
        platformInfo._isWebOS = false;
        PlayerSettings.set('playerBackend', 'auto');
        assert.doesNotMatch(tab.render(), /subtitle-webos-native-toggle/);

        // webOS platform with HTML5 backend selected: hidden
        platformInfo._isWebOS = true;
        PlayerSettings.set('playerBackend', 'html5');
        assert.doesNotMatch(tab.render(), /subtitle-webos-native-toggle/);

        // webOS platform with native webOS backend: visible
        PlayerSettings.set('playerBackend', 'webos');
        const htmlWebos = tab.render();
        assert.match(htmlWebos, /id="subtitle-webos-native-toggle"/);
        assert.match(htmlWebos, /data-setting="webosNativeSubtitles"/);

        // webOS platform with auto backend (resolves to webOS native): visible
        PlayerSettings.set('playerBackend', 'auto');
        assert.match(tab.render(), /id="subtitle-webos-native-toggle"/);

        // Clicking the toggle updates PlayerSettings
        const listeners = {};
        const toggledClasses = [];
        const fakeBtn = {
            addEventListener: (ev, fn) => {
                listeners[ev] = fn;
            },
            removeEventListener() {},
            classList: {
                toggle: (cls, state) => toggledClasses.push([cls, state])
            }
        };
        tab.mount({ querySelector: (selector) => (selector === '#subtitle-webos-native-toggle' ? fakeBtn : null) });
        assert.equal(typeof listeners.click, 'function');

        listeners.click();
        assert.equal(PlayerSettings.get('webosNativeSubtitles'), true);
        assert.deepEqual(toggledClasses[0], ['active', true]);

        listeners.click();
        assert.equal(PlayerSettings.get('webosNativeSubtitles'), false);
        assert.deepEqual(toggledClasses[1], ['active', false]);
        tab.destroy();
    } finally {
        platformInfo._isWebOS = prevIsWebOS;
        storageMap.clear();
    }
});

test('SubtitleManager: webOS native text delivery is gated behind webosNativeSubtitles', async () => {
    const streams = createMediaStreams();
    const fetched = [];
    const fetchMock = async (url) => {
        fetched.push(url);
        return { ok: true, text: async () => 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello\n' };
    };

    // Flag off (default): webOS uses EXTERNAL_TEXT; ExoPlayer still uses native text
    const smDisabled = createSubtitleManager({ settings: { webosNativeSubtitles: false }, fetchMock });
    smDisabled.setMediaContext({
        itemId: 'i1',
        mediaSourceId: 's1',
        mediaStreams: streams,
        backendType: 'webos',
        playMethod: 'DirectPlay',
        selectNativeText: async () => true
    });
    assert.equal(smDisabled.canTryNativeText(2), false);
    assert.equal(await smDisabled.setPrimaryTrack(2), 'external_text');
    assert.equal(fetched.length, 1);

    smDisabled.setMediaContext({
        itemId: 'i1',
        mediaSourceId: 's1',
        mediaStreams: streams,
        backendType: 'exoplayer',
        playMethod: 'DirectPlay',
        selectNativeText: async () => true
    });
    assert.equal(smDisabled.canTryNativeText(2), true);

    // Flag on: webOS DirectPlay embedded text uses EMBEDDED_NATIVE with 0 fetches
    const calls = [];
    const smEnabled = createSubtitleManager({ settings: { webosNativeSubtitles: true }, fetchMock });
    smEnabled.setMediaContext({
        itemId: 'i1',
        mediaSourceId: 's1',
        mediaStreams: streams,
        backendType: 'webos',
        playMethod: 'DirectPlay',
        selectNativeText: async (track) => {
            calls.push(track ? track.Index : null);
            return Boolean(track);
        }
    });
    assert.equal(smEnabled.canTryNativeText(2), true);
    assert.equal(smEnabled.canTryNativeText(5), true); // mov_text
    assert.equal(smEnabled.canTryNativeText(4), false); // external
    assert.equal(smEnabled.canTryNativeText(6), false); // ASS

    fetched.length = 0;
    assert.equal(await smEnabled.setPrimaryTrack(3), 'embedded_native');
    assert.equal(smEnabled.getSubtitleRendererName(), 'WebOS Native');
    assert.equal(fetched.length, 0);
    assert.deepEqual(calls, [3]);

    // Switching to external track disables native and fetches VTT
    assert.equal(await smEnabled.setPrimaryTrack(4), 'external_text');
    assert.equal(fetched.length, 1);
    assert.deepEqual(calls, [3, null]);

    // Transcode / HTML5 never attempt native text on webOS
    smEnabled.setMediaContext({
        itemId: 'i1',
        mediaSourceId: 's1',
        mediaStreams: streams,
        backendType: 'webos',
        playMethod: 'Transcode',
        selectNativeText: async () => true
    });
    assert.equal(smEnabled.canTryNativeText(2), false);

    smEnabled.setMediaContext({
        itemId: 'i1',
        mediaSourceId: 's1',
        mediaStreams: streams,
        backendType: 'html5',
        playMethod: 'DirectPlay',
        selectNativeText: async () => true
    });
    assert.equal(smEnabled.canTryNativeText(2), false);
});

test('WebOSPlayer.selectNativeTextTrack: maps embedded ordinal (skipping external) and calls com.webos.media', async () => {
    const prevBridge = globalThis.window.PalmServiceBridge;
    globalThis.window.PalmServiceBridge = class {};
    storageMap.clear();
    try {
        const streams = createMediaStreams();
        const player = createWebOSPlayer({ streams });
        const calls = [];
        const timeouts = [];
        player._callLuna = async (uri, params, timeoutMs) => {
            calls.push({ uri, params });
            if (uri === 'luna://com.webos.media/setSubtitleEnable' || uri === 'luna://com.webos.media/selectTrack') {
                timeouts.push(timeoutMs);
            }
            return { returnValue: true };
        };

        // Stream 5 (mov_text) is embedded ordinal 2 (streams 2, 3, [skip ext 4], 5)
        player._subtitleOffset = 0.75;
        const ok = await player.selectNativeTextTrack(streams[5]);
        assert.equal(ok, true);
        assert.deepEqual(timeouts, [1500, 1500]);
        assert.equal(player._nativeSubtitleActive, true);
        assert.equal(player._nativeSubtitleTrackIndex, 2);
        assert.equal(player._subtitleOffset, 0.75);
        assert.deepEqual(
            calls.find((c) => c.uri === 'luna://com.webos.media/setSubtitleSync'),
            { uri: 'luna://com.webos.media/setSubtitleSync', params: { mediaId: 'media-1', sync: 750 } }
        );
        assert.deepEqual(calls[0], {
            uri: 'luna://com.webos.media/setSubtitleEnable',
            params: { mediaId: 'media-1', enable: true }
        });
        assert.deepEqual(calls[1], {
            uri: 'luna://com.webos.media/selectTrack',
            params: { mediaId: 'media-1', type: 'text', index: 2 }
        });
        // Medium defaults to LG fontSize 0 (calibrated to match DOM Medium)
        const fontCall = calls.find((c) => c.uri === 'luna://com.webos.media/setSubtitleFontSize');
        assert.deepEqual(fontCall, {
            uri: 'luna://com.webos.media/setSubtitleFontSize',
            params: { mediaId: 'media-1', fontSize: 0 }
        });
    } finally {
        globalThis.window.PalmServiceBridge = prevBridge;
    }
});

test('WebOSPlayer.selectNativeTextTrack: waits for late video.mediaId', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const prevBridge = globalThis.window.PalmServiceBridge;
    globalThis.window.PalmServiceBridge = class {};
    try {
        const streams = createMediaStreams();
        const player = createWebOSPlayer({ mediaId: '', streams });
        const calls = [];
        player._callLuna = async (uri, params) => {
            calls.push({ uri, params });
            return { returnValue: true };
        };

        const pending = player.selectNativeTextTrack(streams[2]);
        await flush();
        t.mock.timers.tick(250);
        await flush();
        player._videoElement.mediaId = 'late-media-id';
        t.mock.timers.tick(250);
        await flush();

        assert.equal(await pending, true);
        assert.equal(calls[0].params.mediaId, 'late-media-id');
        assert.equal(calls[1].params.index, 0);
    } finally {
        globalThis.window.PalmServiceBridge = prevBridge;
    }
});

test('WebOSPlayer.selectNativeTextTrack: cleans up and falls back when TV rejects selection', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const prevBridge = globalThis.window.PalmServiceBridge;
    globalThis.window.PalmServiceBridge = class {};
    try {
        const streams = createMediaStreams();
        const player = createWebOSPlayer({ streams });
        const calls = [];
        player._callLuna = async (uri, params) => {
            calls.push({ uri, params });
            if (uri === 'luna://com.webos.media/setSubtitleEnable') return { returnValue: true };
            return { returnValue: false, errorText: 'unsupported' };
        };

        const pending = player.selectNativeTextTrack(streams[2]);
        await flush();
        t.mock.timers.tick(300);
        await flush();
        t.mock.timers.tick(300);
        await flush();

        assert.equal(await pending, false);
        assert.equal(player._nativeSubtitleActive, false);
        assert.equal(player._nativeSubtitleEnabled, false);
        const disableCall = calls.at(-1);
        assert.deepEqual(disableCall, {
            uri: 'luna://com.webos.media/setSubtitleEnable',
            params: { mediaId: 'media-1', enable: false }
        });
    } finally {
        globalThis.window.PalmServiceBridge = prevBridge;
    }
});

test('WebOSPlayer.selectNativeTextTrack: skips Luna when HLS, Starfish, or no PalmServiceBridge', async () => {
    const prevBridge = globalThis.window.PalmServiceBridge;
    try {
        const streams = createMediaStreams();

        // Missing PalmServiceBridge
        delete globalThis.window.PalmServiceBridge;
        const p1 = createWebOSPlayer({ streams });
        assert.equal(await p1.selectNativeTextTrack(streams[2]), false);

        // HLS mode
        globalThis.window.PalmServiceBridge = class {};
        const p2 = createWebOSPlayer({ isHls: true, streams });
        assert.equal(await p2.selectNativeTextTrack(streams[2]), false);

        // Starfish active or pending request
        const p3 = createWebOSPlayer({ streams });
        p3.nativeActive = true;
        assert.equal(await p3.selectNativeTextTrack(streams[2]), false);
        p3.nativeActive = false;
        p3.nativeRequest = { url: 'http://example.invalid/video.mkv' };
        assert.equal(await p3.selectNativeTextTrack(streams[2]), false);
    } finally {
        globalThis.window.PalmServiceBridge = prevBridge;
    }
});

test('WebOSPlayer.selectNativeTextTrack: disabling mid-flight prevents dangling native enable', async () => {
    const prevBridge = globalThis.window.PalmServiceBridge;
    globalThis.window.PalmServiceBridge = class {};
    try {
        const streams = createMediaStreams();
        const player = createWebOSPlayer({ streams });
        const calls = [];
        let resolveEnable;
        player._callLuna = (uri, params) => {
            calls.push({ uri, params });
            if (uri === 'luna://com.webos.media/setSubtitleEnable' && params.enable === true) {
                return new Promise((resolve) => {
                    resolveEnable = resolve;
                });
            }
            return Promise.resolve({ returnValue: true });
        };

        const pending = player.selectNativeTextTrack(streams[2]);
        await flush();

        // User turns subtitles off before enable resolves
        assert.equal(await player.selectNativeTextTrack(null), false);
        resolveEnable({ returnValue: true });
        assert.equal(await pending, false);
        assert.equal(player._nativeSubtitleActive, false);
        assert.ok(
            calls.some((c) => c.uri === 'luna://com.webos.media/setSubtitleEnable' && c.params.enable === false),
            'must send setSubtitleEnable(false) when superseded by null'
        );
    } finally {
        globalThis.window.PalmServiceBridge = prevBridge;
    }
});

test('WebOSPlayer.setSubtitleStreamIndex(-1): cancels an in-flight mediaId poll', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const prevBridge = globalThis.window.PalmServiceBridge;
    globalThis.window.PalmServiceBridge = class {};
    try {
        const streams = createMediaStreams();
        const player = createWebOSPlayer({ mediaId: '', streams });
        const calls = [];
        player._callLuna = async (uri, params) => {
            calls.push({ uri, params });
            return { returnValue: true };
        };

        const pending = player.selectNativeTextTrack(streams[2]);
        await flush();

        // Disable via setSubtitleStreamIndex(-1) while still polling for video.mediaId
        player.setSubtitleStreamIndex(-1);
        player._videoElement.mediaId = 'late-media-id';
        t.mock.timers.tick(250);
        await flush();

        assert.equal(await pending, false);
        assert.equal(player._nativeSubtitleActive, false);
        assert.equal(calls.length, 0, 'cancelled mediaId poll must not call com.webos.media');
    } finally {
        globalThis.window.PalmServiceBridge = prevBridge;
    }
});

test('WebOSPlayer: calibrated font sizes, offset sync, refreshSubtitles, and stop() cleanup', async () => {
    const prevBridge = globalThis.window.PalmServiceBridge;
    globalThis.window.PalmServiceBridge = class {};
    storageMap.clear();
    try {
        const streams = createMediaStreams();
        const player = createWebOSPlayer({ streams });
        const calls = [];
        player._callLuna = async (uri, params) => {
            calls.push({ uri, params });
            return { returnValue: true };
        };

        assert.equal(await player.selectNativeTextTrack(streams[2]), true);

        // Verify calibrated LG fontSize mapping via refreshSubtitles()
        const expectedByPreset = [
            ['small', 0],
            ['medium', 0],
            ['mediumlarge', 1],
            ['large', 2],
            ['larger', 3],
            ['extralarge', 4]
        ];
        for (const [preset, expected] of expectedByPreset) {
            calls.length = 0;
            PlayerSettings.set('subtitleSize', preset);
            player.refreshSubtitles();
            const fontCall = calls.find((c) => c.uri === 'luna://com.webos.media/setSubtitleFontSize');
            assert.equal(fontCall?.params.fontSize, expected, `preset ${preset} -> LG ${expected}`);
        }

        // Verify pure red maps to LG color 1 (red) instead of colliding with yellow
        calls.length = 0;
        PlayerSettings.set('subtitleTextColor', '#ff0000');
        player.refreshSubtitles();
        assert.equal(
            calls.find((c) => c.uri === 'luna://com.webos.media/setSubtitleColor')?.params.color,
            1,
            'pure red (#ff0000) must map to LG color 1'
        );
        calls.length = 0;
        PlayerSettings.set('subtitleTextColor', '#ffff00');
        player.refreshSubtitles();
        assert.equal(
            calls.find((c) => c.uri === 'luna://com.webos.media/setSubtitleColor')?.params.color,
            0,
            'yellow (#ffff00) must map to LG color 0'
        );

        // Offset sync in milliseconds
        calls.length = 0;
        player.setSubtitleOffset(1.5);
        assert.deepEqual(calls, [
            { uri: 'luna://com.webos.media/setSubtitleSync', params: { mediaId: 'media-1', sync: 1500 } }
        ]);

        // setSubtitleStreamIndex(-1) disables active native subtitles
        calls.length = 0;
        player.setSubtitleStreamIndex(-1);
        assert.equal(player._nativeSubtitleActive, false);
        assert.ok(calls.some((c) => c.uri === 'luna://com.webos.media/setSubtitleEnable' && c.params.enable === false));

        // Re-enable and verify stop() cleans up
        assert.equal(await player.selectNativeTextTrack(streams[2]), true);
        calls.length = 0;
        await player.stop();
        assert.equal(player._nativeSubtitleActive, false);
        assert.ok(calls.some((c) => c.uri === 'luna://com.webos.media/setSubtitleEnable' && c.params.enable === false));

        // Direct _endSession() without stop() must also clear native flags so no Luna calls leak
        const pSession = createWebOSPlayer({ streams });
        pSession._callLuna = async (uri, params) => {
            calls.push({ uri, params });
            return { returnValue: true };
        };
        assert.equal(await pSession.selectNativeTextTrack(streams[2]), true);
        calls.length = 0;
        pSession._endSession();
        assert.equal(pSession._nativeSubtitleActive, false);
        assert.equal(pSession._nativeSubtitleEnabled, false);
        assert.equal(pSession._nativeSubtitleTrackIndex, -1);
        pSession.refreshSubtitles();
        pSession.setSubtitleOffset(2);
        assert.equal(calls.length, 0, 'no Luna calls should fire after _endSession()');
    } finally {
        globalThis.window.PalmServiceBridge = prevBridge;
        storageMap.clear();
    }
});
