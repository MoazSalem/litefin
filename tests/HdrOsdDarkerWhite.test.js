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
        toggle: (c, force) => {
            if (force === undefined) {
                if (set.has(c)) {
                    set.delete(c);
                    return false;
                }
                set.add(c);
                return true;
            }
            if (force) {
                set.add(c);
            } else {
                set.delete(c);
            }
            return Boolean(force);
        },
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

function checkDovi(videoStream, item = null) {
    const mockPlayer = {
        _currentMediaSource: {
            MediaStreams: videoStream ? [{ Type: 'Video', ...videoStream }] : []
        },
        _currentItem: item,
        getCurrentMediaSource() {
            return this._currentMediaSource;
        }
    };
    return JellyfinPlayer.prototype.isCurrentMediaDolbyVision.call(mockPlayer);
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

test('isCurrentMediaDolbyVision distinguishes Dolby Vision from HDR10/HLG/SDR', () => {
    assert.equal(checkDovi({ VideoRange: 'DolbyVision' }), true);
    assert.equal(checkDovi({ VideoRangeType: 'DOVIWithHDR10' }), true);
    assert.equal(checkDovi({ VideoRange: 'SDR', ExtendedVideoType: 'DolbyVision' }), true);
    assert.equal(checkDovi({ VideoRange: 'SDR', VideoDoViTitle: 'Dolby Vision Profile 8.1' }), true);
    assert.equal(checkDovi({ VideoRange: 'SDR', Codec: 'dvh1' }), true);

    assert.equal(checkDovi({ VideoRange: 'HDR', VideoRangeType: 'HDR10' }), false);
    assert.equal(checkDovi({ VideoRange: 'HDR', VideoRangeType: 'HLG' }), false);
    assert.equal(checkDovi({ VideoRange: 'SDR', VideoRangeType: 'SDR' }), false);
});

test('OSDController.updateHdrTheme toggles hdr-darker-white and dovi-darker-white on OSD and body', () => {
    storageMap.clear();

    // Helper to capture inline CSS custom property updates
    const createStyleMock = () => {
        const props = new Map();
        return {
            setProperty: (k, v) => props.set(k, v),
            removeProperty: (k) => props.delete(k),
            getPropertyValue: (k) => props.get(k) || ''
        };
    };

    const mockOsd = {
        _osdEl: { classList: createClassList(), style: createStyleMock() },
        _player: {
            isCurrentMediaHDR: () => true,
            isCurrentMediaDolbyVision: () => false
        }
    };

    // Standard HDR10 with defaults (dark grey #a9a9a9 at 100% brightness)
    OSDController.prototype.updateHdrTheme.call(mockOsd);
    assert.equal(mockOsd._osdEl.classList.contains('hdr-darker-white'), true);
    assert.equal(document.body.classList.contains('hdr-darker-white'), true);
    assert.equal(mockOsd._osdEl.classList.contains('dovi-darker-white'), false);
    assert.equal(document.body.classList.contains('dovi-darker-white'), false);
    assert.equal(mockOsd._osdEl.style.getPropertyValue('--hdr-dimmed-color'), 'rgb(169, 169, 169)');

    // Dolby Vision with defaults uses osdDoviBrightness (55% of #a9a9a9 -> rgb(93, 93, 93))
    mockOsd._player.isCurrentMediaDolbyVision = () => true;
    OSDController.prototype.updateHdrTheme.call(mockOsd);
    assert.equal(mockOsd._osdEl.classList.contains('hdr-darker-white'), true);
    assert.equal(document.body.classList.contains('hdr-darker-white'), true);
    assert.equal(mockOsd._osdEl.classList.contains('dovi-darker-white'), true);
    assert.equal(document.body.classList.contains('dovi-darker-white'), true);
    assert.equal(mockOsd._osdEl.style.getPropertyValue('--hdr-dimmed-color'), 'rgb(93, 93, 93)');

    // Custom Dolby Vision brightness (80% of #a9a9a9 -> rgb(135, 135, 135))
    PlayerSettings.set('osdDoviBrightness', 80);
    OSDController.prototype.updateHdrTheme.call(mockOsd);
    assert.equal(mockOsd._osdEl.style.getPropertyValue('--hdr-dimmed-color'), 'rgb(135, 135, 135)');

    // Custom color (#ffffff) and brightness (50%) on HDR10 scales to rgb(128, 128, 128)
    mockOsd._player.isCurrentMediaDolbyVision = () => false;
    PlayerSettings.set('osdHdrColor', '#ffffff');
    PlayerSettings.set('osdHdrBrightness', 50);
    OSDController.prototype.updateHdrTheme.call(mockOsd);
    assert.equal(mockOsd._osdEl.style.getPropertyValue('--hdr-dimmed-color'), 'rgb(128, 128, 128)');

    // Switching to SDR removes both classes and inline CSS variables
    mockOsd._player.isCurrentMediaHDR = () => false;
    OSDController.prototype.updateHdrTheme.call(mockOsd);
    assert.equal(mockOsd._osdEl.classList.contains('hdr-darker-white'), false);
    assert.equal(document.body.classList.contains('hdr-darker-white'), false);
    assert.equal(mockOsd._osdEl.classList.contains('dovi-darker-white'), false);
    assert.equal(document.body.classList.contains('dovi-darker-white'), false);
    assert.equal(mockOsd._osdEl.style.getPropertyValue('--hdr-dimmed-color'), '');
});
