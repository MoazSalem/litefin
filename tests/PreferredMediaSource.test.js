import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * ============================================================================
 * Preferred Media Source Test Suite
 * ============================================================================
 * When the user hasn't picked a version, the server's first version plays,
 * unless it is larger than the device can decode. A 4K version listed first
 * on a 1080p panel would only play transcoded down, so the first version
 * known to fit is preferred.
 * ============================================================================
 */

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
globalThis.window = globalThis;

const { BaseProfile } = await import('../src/api/profiles/BaseProfile.js');

const FHD = { maxVideoWidth: 1920, maxVideoHeight: 1080 };
const UHD = { maxVideoWidth: 3840, maxVideoHeight: 2160 };

/** A media source with one video stream of the given size (or none). */
function source(id, width, height) {
    const streams = width ? [{ Type: 'Video', Width: width, Height: height }] : [];
    return { Id: id, MediaStreams: [...streams, { Type: 'Audio' }] };
}

test('a 4K version listed first on a 1080p panel gives way to the first version that fits', () => {
    const sources = [source('4k', 3840, 2160), source('1080p', 1920, 1080), source('4k-remux', 3840, 2160)];
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, FHD).Id, '1080p');
});

test('a scope 1080p version (1920x800) fits a 1080p panel', () => {
    const sources = [source('4k', 3840, 1600), source('1080p', 1920, 800)];
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, FHD).Id, '1080p');
});

test('the first version stays when it fits', () => {
    const sources = [source('720p', 1280, 720), source('1080p', 1920, 1080)];
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, FHD).Id, '720p');
});

test('a 4K panel keeps the 4K version first', () => {
    const sources = [source('4k', 3840, 2160), source('1080p', 1920, 1080)];
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, UHD).Id, '4k');
});

test('a first version with no known size is kept', () => {
    const sources = [source('unknown'), source('1080p', 1920, 1080)];
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, FHD).Id, 'unknown');
});

test('versions of unknown size are not preferred over the first', () => {
    const sources = [source('4k', 3840, 2160), source('unknown'), source('1080p', 1920, 1080)];
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, FHD).Id, '1080p');
});

test('with no version that fits, the first stays (the server transcodes it down)', () => {
    const sources = [source('4k', 3840, 2160), source('4k-remux', 3840, 2160)];
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, FHD).Id, '4k');
});

test('without a known size limit, the first version stays', () => {
    const sources = [source('4k', 3840, 2160), source('1080p', 1920, 1080)];
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, {}).Id, '4k');
    assert.strictEqual(BaseProfile.preferredMediaSource(sources, null).Id, '4k');
});

test('no versions gives null; one version is returned as it is', () => {
    assert.strictEqual(BaseProfile.preferredMediaSource([], FHD), null);
    assert.strictEqual(BaseProfile.preferredMediaSource(undefined, FHD), null);
    const only = source('4k', 3840, 2160);
    assert.strictEqual(BaseProfile.preferredMediaSource([only], FHD), only);
});
