import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

globalThis.window = globalThis.window || {};
globalThis.localStorage = globalThis.localStorage || {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {}
};

const { platformInfo } = await import('../src/utils/PlatformInfo.js');

const moviSource = readFileSync(
    new URL('../src/player/core/MoviVideoPlayer.js', import.meta.url),
    'utf8'
);

/**
 * Compiles the real `ensureLinuxWebKitAudioContextLatency` implementation from
 * `MoviVideoPlayer.js` against the real `platformInfo` singleton so we can
 * test its exact runtime behavior without Webpack's `.css` loader.
 */
function loadRealGuard() {
    const start = moviSource.indexOf('export function ensureLinuxWebKitAudioContextLatency()');
    assert.notEqual(start, -1, 'ensureLinuxWebKitAudioContextLatency must be exported');

    const end = moviSource.indexOf('export function configureMoviEngineLogging', start);
    assert.notEqual(end, -1, 'Expected end marker after ensureLinuxWebKitAudioContextLatency');

    const fnSource = moviSource
        .slice(start, end)
        .replace(/\/\*\*[\s\S]*$/, '')
        .replace('export function ensureLinuxWebKitAudioContextLatency()', 'function ensureLinuxWebKitAudioContextLatency()');

    const factory = new Function(
        'platformInfo',
        'log',
        `const AUDIO_CONTEXT_PATCHED = Symbol('litefinLinuxWebKitAudioLatencyPatched');\n${fnSource}\nreturn ensureLinuxWebKitAudioContextLatency;`
    );

    return factory(platformInfo, { info() {}, warn() {} });
}

function setupGlobals(ua, { hasChrome = false } = {}) {
    const constructedArgs = [];

    class MockAudioContext {
        constructor(options) {
            constructedArgs.push(options);
            this.options = options;
        }
    }

    globalThis.window = {
        AudioContext: MockAudioContext,
        ...(hasChrome ? { chrome: {} } : {})
    };

    Object.defineProperty(globalThis, 'navigator', {
        value: { userAgent: ua },
        configurable: true,
        writable: true
    });

    return { MockAudioContext, constructedArgs };
}

test('MoviVideoPlayer: _ensureMoviRegistered invokes ensureLinuxWebKitAudioContextLatency before importing movi-player', () => {
    const ensureIdx = moviSource.indexOf('async _ensureMoviRegistered()');
    const guardCallIdx = moviSource.indexOf('ensureLinuxWebKitAudioContextLatency();', ensureIdx);
    const importIdx = moviSource.indexOf("import(/* webpackChunkName: \"movi-player\" */ 'movi-player/element/slim')", ensureIdx);

    assert.notEqual(ensureIdx, -1);
    assert.notEqual(guardCallIdx, -1);
    assert.ok(guardCallIdx < importIdx, 'AudioContext latency override must run before movi-player is imported');
});

test('ensureLinuxWebKitAudioContextLatency: upgrades interactive/default latencyHint to playback on Linux WebKitGTK', () => {
    const { MockAudioContext, constructedArgs } = setupGlobals(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
    );
    const ensureLinuxWebKitAudioContextLatency = loadRealGuard();

    assert.equal(ensureLinuxWebKitAudioContextLatency(), true);
    // Second call must be idempotent and not stack proxies
    assert.equal(ensureLinuxWebKitAudioContextLatency(), true);

    const ctx1 = new window.AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    const ctx2 = new window.AudioContext();
    const ctx3 = new window.AudioContext({ latencyHint: 'balanced', sampleRate: 44100 });

    assert.ok(ctx1 instanceof MockAudioContext, 'Wrapped AudioContext must preserve instanceof');
    assert.deepEqual(constructedArgs[0], { latencyHint: 'playback', sampleRate: 48000 });
    assert.deepEqual(constructedArgs[1], { latencyHint: 'playback' });
    assert.deepEqual(constructedArgs[2], { latencyHint: 'balanced', sampleRate: 44100 });
});

test('ensureLinuxWebKitAudioContextLatency: leaves Chromium on Linux untouched', () => {
    const { MockAudioContext, constructedArgs } = setupGlobals(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        { hasChrome: true }
    );
    const ensureLinuxWebKitAudioContextLatency = loadRealGuard();

    assert.equal(ensureLinuxWebKitAudioContextLatency(), false);
    assert.equal(window.AudioContext, MockAudioContext);

    new window.AudioContext({ latencyHint: 'interactive' });
    assert.deepEqual(constructedArgs[0], { latencyHint: 'interactive' });
});

test('ensureLinuxWebKitAudioContextLatency: leaves non-Linux platforms untouched', () => {
    const { MockAudioContext, constructedArgs } = setupGlobals(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
    );
    const ensureLinuxWebKitAudioContextLatency = loadRealGuard();

    assert.equal(ensureLinuxWebKitAudioContextLatency(), false);
    assert.equal(window.AudioContext, MockAudioContext);

    new window.AudioContext({ latencyHint: 'interactive' });
    assert.deepEqual(constructedArgs[0], { latencyHint: 'interactive' });
});
