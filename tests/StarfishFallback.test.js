import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { backfillPlaybackItem, hasKnownEmptyChapters } from '../src/api/ItemMetadata.js';
import { integratedRequest, starfishVideoSupported } from '../src/webos/StarfishRouting.js';

/**
 * ============================================================================
 * Starfish Routing Limits and Fallback Test Suite
 * ============================================================================
 * Files the native service refuses stay on the regular player, and when
 * Starfish still fails (at the start or later), the regular player takes over.
 * The JellyfinPlayer methods are taken from the source and run on a stub
 * player (the module itself needs a full DOM); the routing is the real one.
 * ============================================================================
 */

const source = readFileSync(new URL('../src/player/core/JellyfinPlayer.js', import.meta.url), 'utf8').replace(
    /\r\n/g,
    '\n'
);

function extractMethod(signature) {
    const start = source.indexOf(`\n    ${signature}`);
    assert.ok(start !== -1, `method not found: ${signature}`);
    return source.slice(start + 1, source.indexOf('\n    }\n', start) + 6);
}

const eventStart = source.indexOf('export const PlayerEvent = {');
const playerEventSource = source
    .slice(eventStart, source.indexOf('};', eventStart) + 2)
    .replace('export const', 'const');

const METHODS = [
    'async play(options) {',
    'async stop(options = {}) {',
    '_handleBackendEvent(event) {',
    '_abandonSupersededPlay(stage) {',
    'async _playAfterRestartPause(options, pauseMs) {',
    '_clearResumeAdvanceWait() {'
];

const hevc = (extra) => ({
    Type: 'Video',
    Codec: 'hevc',
    Width: 3840,
    Height: 2160,
    AverageFrameRate: 23.976,
    ...extra
});

test('starfishVideoSupported: only what the native service accepts', () => {
    const supported = (video, dolbyVision = true) => starfishVideoSupported(video, { dolbyVision });

    assert.ok(supported(hevc()));
    assert.ok(supported({ Type: 'Video', Codec: 'hevc' }), 'missing metadata is left to the service');
    assert.ok(supported(hevc({ AverageFrameRate: 59.94 })));
    assert.ok(supported({ Codec: 'h264', Width: 1920, Height: 1080, BitDepth: 8 }));

    assert.ok(!supported(hevc({ Width: 4096, Height: 1716 })), 'DCI 4K');
    assert.ok(!supported(hevc({ Width: 7680, Height: 4320 })), '8K');
    assert.ok(!supported(hevc({ AverageFrameRate: 119.88 })), '120 fps');
    assert.ok(!supported({ Codec: 'h264', Width: 3840, Height: 2160, BitDepth: 8 }), '4K H.264');
    assert.ok(!supported({ Codec: 'h264', Width: 1920, Height: 1080, BitDepth: 10 }), '10-bit H.264');
    assert.ok(!supported(hevc({ IsInterlaced: true })));
    assert.ok(!supported({ Codec: 'av1', Width: 3840, Height: 2160 }));
    assert.ok(!supported(undefined));
});

test('starfishVideoSupported: Dolby Vision profiles', () => {
    const dv = (profile, compatibility, extra) =>
        hevc({ DvProfile: profile, DvBlSignalCompatibilityId: compatibility, ...extra });
    const supported = (video, dolbyVision) => starfishVideoSupported(video, { dolbyVision });

    for (const enabled of [true, false]) {
        assert.ok(supported(dv(7, 6, { ElPresentFlag: 1 }), enabled), 'P7 is converted to 8.1');
        assert.ok(supported(dv(8, 1), enabled), 'P8.1 has an HDR10 base layer');
        assert.ok(!supported(dv(8, 2), enabled));
        assert.ok(!supported(dv(4, 2, { ElPresentFlag: 1 }), enabled));
        assert.ok(!supported(dv(7, 2, { ElPresentFlag: 1 }), enabled));
        assert.ok(!supported(dv(10, 1), enabled));
        // Only where the TV shows Dolby Vision
        assert.equal(supported(dv(5, 0), enabled), enabled);
        assert.equal(supported(dv(8, 4), enabled), enabled);
    }
});

const film = {
    Id: 'film',
    Type: 'Movie',
    Chapters: [{}],
    MediaSources: [
        {
            Id: 'src',
            Protocol: 'File',
            Container: 'mkv',
            Bitrate: 90000000,
            MediaStreams: [
                hevc({ Index: 0 }),
                { Type: 'Audio', Codec: 'truehd', Index: 1, IsDefault: true },
                { Type: 'Audio', Codec: 'ac3', Index: 2 }
            ]
        }
    ]
};

/** @param {(options: Object, native: boolean) => Promise<void>} load - the backend's play() */
function createPlayer(load) {
    class StarfishPlayer {
        configureNative(request) {
            this.request = request;
        }
        async play(options) {
            this.nativeActive = !!this.request;
            player.loads.push({ native: this.nativeActive, start: options.startPositionTicks });
            await load(options, this.nativeActive);
        }
        async stop() {
            this.nativeActive = false;
            this.request = null;
        }
        getVideoElement() {
            return null;
        }
    }
    const context = vm.createContext({
        hasKnownEmptyChapters,
        backfillPlaybackItem,
        integratedRequest,
        StarfishPlayer,
        setTimeout,
        clearTimeout,
        Promise,
        log: { info() {}, debug() {}, warn() {}, error() {} },
        PlayerSettings: { get: (key) => (key === 'starfishLaunchMode' ? 'integrated' : undefined) },
        TizenAVPlayer: class {},
        HtmlVideoPlayer: class {},
        platformInfo: { isWebOS: true },
        webCodecsProbe: {},
        customHeaders: { getHeadersForUrl: () => ({}) },
        isDolbyVisionEnabled: () => true,
        buildJellyfinProfile: () => ({ Name: 'stub', DirectPlayProfiles: [{}] }),
        resolveBestAudioStream: () => null,
        isAudioTrackNativelyPlayable: () => true,
        doesAudioTrackRequireDirectStream: () => false,
        resolveSubtitleStream: () => -1,
        MediaHelper: {
            getPlayMethod: () => 'DirectPlay',
            buildStreamUrl: ({ startPositionTicks }) => ({
                url: 'http://srv/stream.mkv',
                transcodingOffsetTicks: 0,
                playerStartPositionTicks: startPositionTicks
            })
        },
        api: { serverUrl: 'http://srv', accessToken: 'token', buildUrl: (path) => `http://srv${path}` }
    });
    const methods = vm.runInContext(`${playerEventSource}\n({\n${METHODS.map(extractMethod).join(',\n')}\n})`, context);
    const player = Object.assign(Object.create(methods), {
        events: [],
        infoRequests: [],
        loads: [],
        _playRequestId: 0,
        _isRestarting: false,
        _transcodingOffsetTicks: 0,
        _backendType: 'webos',
        _subtitleManager: { setMediaContext() {}, resetActiveCues() {} },
        _playbackMode: 'auto',
        _userPlaybackMode: 'auto',
        _currentSecondarySubtitleStreamIndex: -1,
        position: 0,
        emit(type) {
            this.events.push(type);
        },
        getCurrentPositionTicks() {
            return this.position;
        },
        async _getPlaybackInfo(options) {
            this.infoRequests.push({ ...options });
            return { PlaySessionId: 'session', MediaSources: [structuredClone(film.MediaSources[0])] };
        },
        isCurrentMediaHDR: () => false,
        _getBackendAudioTrackListIndex: () => 0,
        async setSubtitleStreamIndex() {},
        _clearRemuxStuckWatchdog() {}
    });
    player._backend = new StarfishPlayer();
    return player;
}

const starfishError = () => Object.assign(new Error('Starfish could not start: {}'), { starfish: true });
const start = (player, extra) =>
    player.play({ itemId: 'film', mediaSourceId: 'src', item: film, startPositionTicks: 70000000, ...extra });

test('a file Starfish cannot start plays on the regular player, from the same position', async () => {
    const player = createPlayer(async (options, native) => {
        if (native) throw starfishError();
    });
    assert.equal(await start(player), true);
    assert.deepEqual(player.loads, [
        { native: true, start: 70000000 },
        { native: false, start: 70000000 }
    ]);
    assert.ok(!player.events.includes('error'));
    // Starfish had picked the AC-3 track; the regular player chooses for itself again
    assert.equal(player.infoRequests[1].audioStreamIndex, undefined);
    assert.notEqual(player.infoRequests[1].playbackMode, 'transcode');
});

test('when the regular player fails as well, the error is reported once', async () => {
    const player = createPlayer(async (options, native) => {
        throw native ? starfishError() : Object.assign(new Error('offline'), { isNetworkError: true });
    });
    await assert.rejects(start(player), /offline/);
    assert.equal(player.loads.length, 2);
    assert.equal(player.events.filter((e) => e === 'error').length, 1);
});

test('Back while Starfish starts does not start the regular player', async () => {
    const player = createPlayer(async () => {
        await player.stop();
        throw starfishError();
    });
    assert.equal(await start(player), false);
    assert.equal(player.loads.length, 1);
});

test('a failure during playback continues on the regular player where it stopped', async () => {
    const player = createPlayer(async () => {});
    await start(player);
    assert.equal(player.loads[0].native, true);

    player.position = 900000000;
    player._handleBackendEvent({ type: 'error', data: { error: new Error('Starfish status lost'), starfish: true } });
    assert.ok(player.events.includes('restarting'));
    assert.ok(!player.events.includes('error'));
    for (let i = 0; i < 100 && player._isRestarting; i++) await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(player.loads.slice(1), [{ native: false, start: 900000000 }]);
    assert.equal(player.infoRequests[1].audioStreamIndex, 2, 'the track that was playing');
});
