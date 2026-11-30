import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Stub .css imports so ESM modules (e.g. SubtitleManager -> libjass.css) load in Node
const cssLoaderSource = `
export async function load(url, context, nextLoad) {
    if (url.endsWith('.css')) {
        return { format: 'module', shortCircuit: true, source: 'export default {};' };
    }
    return nextLoad(url, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(cssLoaderSource)}`);

// Minimal DOM & storage polyfills for Node test environment
const storageMap = new Map();
globalThis.localStorage = {
    getItem: (key) => storageMap.get(key) || null,
    setItem: (key, val) => storageMap.set(key, String(val)),
    removeItem: (key) => storageMap.delete(key),
    clear: () => storageMap.clear()
};
globalThis.window = globalThis;
globalThis.window.addEventListener = () => {};
globalThis.window.removeEventListener = () => {};
globalThis.window.CSS = { supports: () => false };
globalThis.TextMetrics = function () {};

const createClassList = () => {
    const set = new Set();
    return {
        add: (...cls) => cls.forEach((c) => set.add(c)),
        remove: (...cls) => cls.forEach((c) => set.delete(c)),
        contains: (c) => set.has(c)
    };
};

globalThis.document = {
    body: { classList: createClassList(), append: () => {}, removeChild: () => {} },
    head: { appendChild: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => ({
        style: {},
        classList: createClassList(),
        appendChild: () => {},
        append: () => {},
        remove: () => {},
        getBoundingClientRect: () => ({ width: 0, height: 0 }),
        canPlayType: () => '',
        getContext: () => ({ measureText: () => ({}) })
    })
};

const { JellyfinPlayer } = await import('../src/player/core/JellyfinPlayer.js');
const { default: OSDController } = await import('../src/player/osd/OSDController.js');
const { default: PlayerSettings } = await import('../src/utils/PlayerSettings.js');

/**
 * Helper to invoke isCurrentMediaHDR() on a lightweight mock player instance.
 */
function checkHdr(videoStream, item = null) {
    const mockPlayer = {
        _currentMediaSource: {
            MediaStreams: videoStream ? [{ Type: 'Video', ...videoStream }] : []
        },
        _currentItem: item,
        getCurrentMediaSource() {
            return this._currentMediaSource;
        }
    };
    return JellyfinPlayer.prototype.isCurrentMediaHDR.call(mockPlayer);
}

test('isCurrentMediaHDR detects standard HDR and all Dolby Vision metadata variants', () => {
    // Standard HDR10 / HLG
    assert.equal(checkHdr({ VideoRange: 'HDR' }), true);
    assert.equal(checkHdr({ VideoRangeType: 'HDR10Plus' }), true);
    assert.equal(checkHdr({ VideoRangeType: 'HLG' }), true);

    // Dolby Vision via VideoRange or VideoRangeType
    assert.equal(checkHdr({ VideoRange: 'DolbyVision' }), true);
    assert.equal(checkHdr({ VideoRange: 'DOVI' }), true);
    assert.equal(checkHdr({ VideoRangeType: 'DOVI' }), true);
    assert.equal(checkHdr({ VideoRangeType: 'DOVIWithHDR10' }), true);

    // Dolby Vision reported via Emby ExtendedVideoRangeType / ExtendedVideoType
    assert.equal(checkHdr({ VideoRange: 'SDR', ExtendedVideoRangeType: 'DolbyVision' }), true);
    assert.equal(checkHdr({ VideoRange: 'SDR', ExtendedVideoType: 'DolbyVision' }), true);

    // Dolby Vision reported via VideoDoViTitle, Codec, Profile, or DisplayTitle
    assert.equal(checkHdr({ VideoRange: 'SDR', VideoRangeType: 'Unknown', VideoDoViTitle: 'Dolby Vision Profile 5' }), true);
    assert.equal(checkHdr({ VideoRange: 'SDR', Codec: 'dvhe' }), true);
    assert.equal(checkHdr({ VideoRange: 'SDR', Codec: 'dvh1' }), true);
    assert.equal(checkHdr({ VideoRange: 'SDR', Profile: 'Dolby Vision' }), true);
    assert.equal(checkHdr({ VideoRange: 'SDR', DisplayTitle: '4K Dolby Vision HEVC' }), true);

    // ColorTransfer fallback (PQ / HLG)
    assert.equal(checkHdr({ VideoRange: '', ColorTransfer: 'smpte2084' }), true);
    assert.equal(checkHdr({ VideoRange: '', ColorTransfer: 'arib-std-b67' }), true);

    // Top-level item fallback
    assert.equal(checkHdr({ VideoRange: '' }, { VideoRangeType: 'DOVI' }), true);

    // Standard SDR should remain false (including Unknown/None sentinel values)
    assert.equal(checkHdr({ VideoRange: 'SDR', VideoRangeType: 'SDR' }), false);
    assert.equal(checkHdr({ VideoRange: 'SDR', VideoRangeType: 'Unknown' }), false);
    assert.equal(checkHdr({ VideoRange: '', Codec: 'hevc' }), false);
});

test('OSDController.updateHdrTheme toggles hdr-darker-white on both OSD element and document.body', () => {
    storageMap.clear();
    PlayerSettings.set('osdHdrDarkerWhite', true);

    const mockOsd = {
        _osdEl: { classList: createClassList() },
        _player: { isCurrentMediaHDR: () => true }
    };

    OSDController.prototype.updateHdrTheme.call(mockOsd);
    assert.equal(mockOsd._osdEl.classList.contains('hdr-darker-white'), true);
    assert.equal(document.body.classList.contains('hdr-darker-white'), true);

    // Switching to SDR removes the class from both targets
    mockOsd._player.isCurrentMediaHDR = () => false;
    OSDController.prototype.updateHdrTheme.call(mockOsd);
    assert.equal(mockOsd._osdEl.classList.contains('hdr-darker-white'), false);
    assert.equal(document.body.classList.contains('hdr-darker-white'), false);
});
