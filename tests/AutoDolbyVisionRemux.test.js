import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { hasStaleItemMetadata, hasKnownEmptyChapters, backfillPlaybackItem } from '../src/api/ItemMetadata.js';
import { shouldAutoRemuxDolbyVision, isRawPlayback } from '../src/player/core/DolbyVisionRemuxPolicy.js';

globalThis.window = globalThis.window || {};
globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {}, removeItem() {} };
const { BaseProfile } = await import('../src/api/profiles/BaseProfile.js');
const { PlayerSettings } = await import('../src/utils/PlayerSettings.js');
const dv = { Type: 'Video', DvProfile: 8, DvBlSignalCompatibilityId: 1, VideoRangeType: 'DOVIWithHDR10' };
const source = { Id: 'dv', Container: 'mkv', SupportsDirectPlay: true, MediaStreams: [dv] };
const sdr = { Id: 'sdr', Container: 'mkv', SupportsDirectPlay: true, MediaStreams: [{ Type: 'Video', VideoRangeType: 'SDR' }] };
const item = { Id: 'movie', Type: 'Movie', MediaSources: [source, sdr] };
const check = (video = dv, overrides = {}) => shouldAutoRemuxDolbyVision({
    backend: 'webos', webosVersion: 6, source: { ...source, MediaStreams: [video] }, ...overrides
});

test('automatic Dolby Vision remux is disabled by default', () => {
    assert.equal(PlayerSettings.getDefaults().autoDolbyVisionRemux, false);
});

test('recognizes DV 8.1 and Jellyfin range/title fallback metadata', () => {
    assert.equal(check(), true);
    assert.equal(check({ Type: 'Video', VideoRangeType: 'DOVIWithHDR10' }), true);
    assert.equal(check({ Type: 'Video', VideoDoViTitle: 'Dolby Vision Profile 8.1' }), true);
    assert.equal(check(dv, { source: { Path: '/movie.mkv', MediaStreams: [dv] } }), true);
});

test('rejects other profiles, enhancement-layer ranges and non-MKV sources', () => {
    for (const video of [
        { Type: 'Video', VideoRangeType: 'SDR' }, { Type: 'Video', VideoRangeType: 'HDR10' },
        { Type: 'Video', VideoRangeType: 'HLG' }, { ...dv, DvProfile: 5 }, { ...dv, DvProfile: 7 },
        { ...dv, DvBlSignalCompatibilityId: 4 }, { ...dv, VideoRangeType: 'DOVIWithEL' },
        { ...dv, VideoDoViTitle: 'Dolby Vision Profile 7' }
    ]) assert.equal(check(video), false);
    assert.equal(check(dv, { source: { ...source, Container: 'mp4', Path: '/movie.mkv' } }), false);
    assert.equal(check(dv, { source: sdr, item: { MediaStreams: [dv] } }), false);
    assert.equal(check(dv, { source: { Container: 'mkv' }, item: { MediaStreams: [dv] } }), false);
});

test('only auto mode on native webOS before webOS 25 is eligible', () => {
    for (const mode of ['remux', 'directPlay', 'transcode', 'forceDirectPlayVideo', 'forceDirectPlayAudio']) {
        assert.equal(check(dv, { mode }), false);
    }
    for (const overrides of [{ backend: 'html5' }, { backend: 'avplay' }, { webosVersion: 25 }, { webosVersion: null }, { item: { Type: 'TvChannel' } }]) {
        assert.equal(check(dv, overrides), false);
    }
    assert.equal(isRawPlayback({ SupportsDirectStream: true }), true);
    assert.equal(isRawPlayback({ SupportsDirectStream: true, TranscodingUrl: '/master.m3u8' }), false);
});

const quietLog = { info() {}, debug() {}, warn() {}, error() {} };
const playerSource = readFileSync(new URL('../src/player/core/JellyfinPlayer.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const signature = 'async _getPlaybackInfo(options, deviceProfile, manualBitrate = null) {';
const start = playerSource.indexOf(`\n    ${signature}`);
const end = playerSource.indexOf('\n    }\n', start);
const method = playerSource.slice(start + 1, end + 6);
const timeoutConstant = playerSource.match(/\nconst PLAYBACK_INFO_TIMEOUT_MS = [^;]+;/)?.[0] || '';
const profile = () => ({ DirectPlayProfiles: [{ Container: 'mkv,mp4' }], DirectStreamProfiles: [{ Container: 'mkv' }] });
const options = (overrides = {}) => ({ itemId: 'movie', userId: 'user', item, mediaSourceId: 'dv', ...overrides });

function createPlayer({ enabled = false, cached, response = source, extraSettings = {}, backend = 'webos', version = 6 } = {}) {
    const requests = [];
    let cacheReads = 0;
    const context = vm.createContext({
        hasStaleItemMetadata,
        hasKnownEmptyChapters,
        backfillPlaybackItem,
        log: quietLog, PlayerSettings: { get: (key) => ({ autoDolbyVisionRemux: enabled, ...extraSettings })[key] },
        platformInfo: { webosVersion: version }, BaseProfile, shouldAutoRemuxDolbyVision, isRawPlayback,
        prewarmManager: { consumePlaybackInfo() { cacheReads++; return cached ? Promise.resolve({ MediaSources: [cached] }) : null; } },
        MediaHelper: {
            getProgressiveTranscodeStartTicks: () => null,
            async fetchWithTimeout(url, init) {
                requests.push(JSON.parse(init.body));
                return { response: { ok: true }, body: { MediaSources: [response] } };
            }
        },
        api: { isEmby: () => false, getAuthHeader: () => 'test' }
    });
    const player = Object.assign(vm.runInContext(`${timeoutConstant}\n({${method}})`, context), {
        serverUrl: 'http://example.invalid', _backendType: backend, _playbackMode: 'auto'
    });
    return { player, requests, cacheReads: () => cacheReads };
}

test('opt-in strips MKV from both profiles, without mutating the caller profile', async () => {
    const { player, requests } = createPlayer({ enabled: true });
    const p = profile();
    await player._getPlaybackInfo(options(), p);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].DeviceProfile.DirectPlayProfiles[0].Container, 'mp4');
    assert.deepEqual(requests[0].DeviceProfile.DirectStreamProfiles, []);
    assert.equal(p.DirectPlayProfiles[0].Container, 'mkv,mp4');
});

test('disabled feature, other backend, other media version and manual mode preserve existing policy', async () => {
    for (const [config, opts] of [
        [{ enabled: false }, options()], [{ enabled: true, backend: 'html5' }, options()],
        [{ enabled: true, version: 25 }, options()], [{ enabled: true, response: sdr }, options({ mediaSourceId: 'sdr' })],
        [{ enabled: true }, options({ playbackMode: 'directPlay' })],
        [{ enabled: true, extraSettings: { forceDirectPlay: 'all' } }, options()]
    ]) {
        const { player, requests } = createPlayer(config);
        await player._getPlaybackInfo(opts, profile());
        assert.equal(requests.length, 1);
        assert.ok(requests[0].DeviceProfile.DirectPlayProfiles.some((p) => p.Container.split(',').includes('mkv')));
    }
});

test('late metadata retries exactly once and pins the selected source', async () => {
    const run = createPlayer({ enabled: true });
    await run.player._getPlaybackInfo(options({ item: { Id: 'movie', Type: 'Movie' } }), profile());
    assert.equal(run.requests.length, 2);
    assert.equal(run.requests[0].DeviceProfile.DirectPlayProfiles[0].Container, 'mkv,mp4');
    assert.equal(run.requests[1].DeviceProfile.DirectPlayProfiles[0].Container, 'mp4');
    assert.equal(run.requests[1].MediaSourceId, 'dv');
    assert.equal(run.cacheReads(), 1);
});

test('raw prewarm is discarded only when the feature is enabled', async () => {
    for (const enabled of [false, true]) {
        const { player, requests } = createPlayer({ enabled, cached: source });
        await player._getPlaybackInfo(options(), profile());
        assert.equal(requests.length, enabled ? 1 : 0);
        if (enabled) assert.equal(requests[0].DeviceProfile.DirectPlayProfiles[0].Container, 'mp4');
    }
});

const prewarmSource = readFileSync(new URL('../src/player/core/PrewarmManager.js', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n').replace(/^import .*;\n/gm, '').replace(/^export (?:default|const) .*;\n/gm, '')
    .replace('export class PrewarmManager', 'class PrewarmManager');

test('prewarm uses the opt-in policy and invalidates cached negotiation after toggling', () => {
    const settings = { playerBackend: 'webos', autoDolbyVisionRemux: false };
    const posts = [];
    const context = vm.createContext({
        hasStaleItemMetadata,
        hasKnownEmptyChapters,
        backfillPlaybackItem,
        logger: { create: () => quietLog }, api: { userId: 'user', post(url, body) { posts.push(body); return Promise.resolve({ MediaSources: [source] }); } },
        PlayerSettings: { get: (key) => settings[key] }, buildJellyfinProfile: profile,
        BaseProfile, shouldAutoRemuxDolbyVision, platformInfo: { isWebOS: true, webosVersion: 6 },
        FontLoader: {}, SubtitleStyles: { getCurrentFontId: () => null }, webCodecsProbe: {},
        resolveBestAudioStream: () => null, doesAudioTrackRequireDirectStream: () => false,
        resolveSubtitleStream: () => -1, getEffectiveSubtitleMode: () => 'Default', AbortController
    });
    const manager = vm.runInContext(`${prewarmSource}\nnew PrewarmManager();`, context);
    manager.prewarm(item);
    assert.equal(posts[0].DeviceProfile.DirectPlayProfiles[0].Container, 'mkv,mp4');
    settings.autoDolbyVisionRemux = true;
    assert.equal(manager.consumePlaybackInfo(item.Id), null);
    manager.prewarm(item);
    assert.equal(posts[1].DeviceProfile.DirectPlayProfiles[0].Container, 'mp4');
    settings.autoDolbyVisionRemux = false;
    assert.equal(manager.consumePlaybackInfo(item.Id), null);
});
