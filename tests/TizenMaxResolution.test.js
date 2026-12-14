import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * ============================================================================
 * Tizen Max Resolution Test Suite
 * ============================================================================
 * The server only scales a transcode down when it has to cut the bitrate, so
 * a 4K file under the max bitrate reaches a 1080p panel at full size and
 * fails to play in every playback mode. The Tizen profile must send a
 * Width / Height limit, as the webOS profile does:
 *   - from the "Max resolution" setting;
 *   - in auto mode, from the panel class the model name gives.
 * ============================================================================
 */

const storageMap = new Map();
globalThis.localStorage = {
    getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, val) => storageMap.set(key, String(val)),
    removeItem: (key) => storageMap.delete(key),
    clear: () => storageMap.clear()
};
globalThis.document = { createElement: () => ({ canPlayType: () => '' }) };
globalThis.screen = { width: 1920, height: 1080 };
try {
    Object.defineProperty(globalThis.navigator, 'userAgent', {
        value: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 9.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/9.0 TV Safari/537.36',
        configurable: true
    });
} catch (e) {
    // Ignore if not configurable
}
globalThis.window = globalThis;

let modelName = '';
globalThis.tizen = {
    systeminfo: {
        getCapability: (key) => (key === 'http://tizen.org/system/model_name' ? modelName : '')
    }
};

const { storage } = await import('../src/utils/StorageService.js');
const { BaseProfile } = await import('../src/api/profiles/BaseProfile.js');
const TizenProfile = await import('../src/api/profiles/TizenProfile.js');

/** Build a fresh Tizen profile for the given model and Max resolution setting. */
function buildProfile({ model = 'QE55Q80C', maxResolution = 'auto', forceTranscode = false, playbackMode } = {}) {
    modelName = model;
    storage.setItem('player:maxResolution', maxResolution);
    storage.setItem('player:forceTranscode', String(forceTranscode));
    TizenProfile.clearCapabilitiesCache();
    return TizenProfile.buildJellyfinProfile(playbackMode ? { playbackMode } : {});
}

/** The codec-independent Video size limit, as { width, height }, or null when absent. */
function getSizeLimit(profile) {
    const sizeProfile = profile.CodecProfiles.find((p) => BaseProfile.isVideoSizeLimitProfile(p));
    if (!sizeProfile) return null;
    const value = (property) => {
        const condition = sizeProfile.Conditions.find((c) => c.Property === property);
        assert.strictEqual(condition.Condition, 'LessThanEqual');
        return Number(condition.Value);
    };
    return { width: value('Width'), height: value('Height') };
}

test('Tizen auto: a 1080p model (32" Frame) limits the video size to 1920x1080', () => {
    const profile = buildProfile({ model: 'TQ32LS03CBUXXC' });
    assert.deepStrictEqual(getSizeLimit(profile), { width: 1920, height: 1080 });
});

test('Tizen auto: a 4K model is limited to 3840x2160', () => {
    const profile = buildProfile({ model: 'QE55Q80C' });
    assert.deepStrictEqual(getSizeLimit(profile), { width: 3840, height: 2160 });
});

test('Tizen auto: an 8K model is limited to 7680x4320', () => {
    const profile = buildProfile({ model: 'QE65QN900C' });
    assert.deepStrictEqual(getSizeLimit(profile), { width: 7680, height: 4320 });
});

test('Tizen: Max resolution 1920x1080 limits the video size, even on a 4K model', () => {
    const profile = buildProfile({ model: 'QE55Q80C', maxResolution: '1920x1080' });
    assert.deepStrictEqual(getSizeLimit(profile), { width: 1920, height: 1080 });
});

test('Tizen: the Force Transcode playback mode keeps the size limit', () => {
    const profile = buildProfile({ model: 'TQ32LS03CBUXXC', playbackMode: 'transcode' });
    assert.deepStrictEqual(getSizeLimit(profile), { width: 1920, height: 1080 });
});

test('Tizen: the Force Transcode setting keeps the size limit', () => {
    const profile = buildProfile({ model: 'TQ32LS03CBUXXC', forceTranscode: true });
    assert.deepStrictEqual(getSizeLimit(profile), { width: 1920, height: 1080 });
});

test('Tizen: the size limit is a single profile next to the codec profiles', () => {
    const profile = buildProfile({ model: 'TQ32LS03CBUXXC' });
    const kept = profile.CodecProfiles.filter((p) => BaseProfile.isVideoSizeLimitProfile(p));
    assert.strictEqual(kept.length, 1);
    assert.ok(profile.CodecProfiles.length > kept.length, 'other codec profiles are not size limits');
});

test('Tizen auto: a 1080p model prefers the 1080p version over a 4K one listed first', () => {
    buildProfile({ model: 'TQ32LS03CBUXXC' });
    const caps = TizenProfile.getDeviceCapabilities();
    const video = (width, height) => [{ Type: 'Video', Width: width, Height: height }];
    const sources = [
        { Id: '4k', MediaStreams: video(3840, 2160) },
        { Id: '1080p', MediaStreams: video(1920, 1080) }
    ];
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, caps).Id, '1080p');
});
