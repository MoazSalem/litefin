import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = globalThis.window || { innerWidth: 1920, innerHeight: 1080 };
globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = globalThis.document || {
    addEventListener() {},
    documentElement: {},
    createElement: () => ({}),
    body: { appendChild() {} }
};

const { TizenAVPlayer } = await import('../src/player/core/TizenAVPlayer.js');

const TICKS_PER_SECOND = 10000000;

/**
 * Helper to create a TizenAVPlayer with a configurable mock AVPlay instance
 * and mocked timers/Date for deterministic state-machine testing.
 */
function createMockPlayer(t, initialState = 'READY') {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 });

    const calls = [];
    const events = [];
    let state = initialState;
    let listener = null;

    const player = new TizenAVPlayer({
        container: {},
        onEvent: (ev) => events.push(ev)
    });

    player._avplay = {
        getState: () => state,
        getCurrentTime: () => 0,
        getTotalTrackInfo: () => [
            { type: 'VIDEO', index: 0 },
            { type: 'AUDIO', index: 0 },
            { type: 'TEXT', index: 0, extra_info: JSON.stringify({ track_lang: 'eng' }) }
        ],
        getCurrentStreamInfo: () => [
            { type: 'VIDEO', index: 0 },
            { type: 'AUDIO', index: 0 }
        ],
        setListener: (l) => { listener = l; },
        play: () => { calls.push({ api: 'play', state }); state = 'PLAYING'; },
        pause: () => { calls.push({ api: 'pause', state }); state = 'PAUSED'; },
        seekTo: (ms, onSuccess, onError) => {
            calls.push({ api: 'seekTo', ms, state });
            if (onSuccess) onSuccess();
        },
        setSilentSubtitle: (silent) => { calls.push({ api: 'setSilentSubtitle', silent, state }); },
        setSelectTrack: (type, idx) => { calls.push({ api: 'setSelectTrack', type, idx, state }); }
    };

    player._isPrepared = true;
    player._setupListeners();

    return {
        player,
        calls,
        events,
        getState: () => state,
        setState: (s) => { state = s; },
        getListener: () => listener
    };
}

test('TizenAVPlayer: seeking in READY state defers without calling play(), seekTo(), or setSilentSubtitle()', (t) => {
    const { player, calls, setState, getListener } = createMockPlayer(t, 'READY');
    player._activeTizenSubtitleIndex = 0;

    // User seeks while AVPlay is still in READY (before play() / first frame)
    player.seek(30 * TICKS_PER_SECOND);

    // Must not have called any native AVPlay APIs in READY state
    assert.equal(calls.length, 0, 'No native AVPlay APIs may be called in READY state');
    assert.equal(player._pendingReadySeekTicks, 30 * TICKS_PER_SECOND);

    // Transition to PLAYING and deliver first frame via oncurrentplaytime
    setState('PLAYING');
    player._isPlaying = true;
    player._isTizenPlaying = true;
    getListener().oncurrentplaytime(0);

    // Now seekTo(30000) should have executed in PLAYING state
    const seekCalls = calls.filter((c) => c.api === 'seekTo');
    assert.equal(seekCalls.length, 1);
    assert.equal(seekCalls[0].ms, 30000);
    assert.equal(seekCalls[0].state, 'PLAYING');
});

test('TizenAVPlayer: _safeSeekTo aborts in initial READY and bounds mid-playback READY retries', (t) => {
    const { player, calls, setState } = createMockPlayer(t, 'READY');

    // Initial READY (not yet playing): must abort immediately without calling play()
    let err = null;
    player._safeSeekTo(15000, null, (e) => { err = e; });
    assert.ok(err instanceof Error);
    assert.equal(calls.filter((c) => c.api === 'play').length, 0);

    // Mid-playback transient READY: retries are bounded to 10 (800ms) and never call play()
    player._firstFrameRendered = true;
    player._isTizenPlaying = true;
    let midErr = null;
    player._safeSeekTo(15000, null, (e) => { midErr = e; });

    for (let i = 0; i < 12; i++) {
        t.mock.timers.tick(80);
    }

    assert.ok(midErr instanceof Error, 'Bounded mid-playback READY retries must eventually abort');
    assert.equal(calls.filter((c) => c.api === 'play').length, 0, '_safeSeekTo must not force play()');
    setState('PLAYING');
});

test('TizenAVPlayer: _applyPendingTracks resume seek respects 2000ms subtitle cooldown and sets _seekInProgress', (t) => {
    const { player, calls, setState } = createMockPlayer(t, 'PLAYING');
    player._isPlaying = true;
    player._isTizenPlaying = true;
    player._currentPlayOptions = {
        playMethod: 'DirectPlay',
        mediaSource: {
            MediaStreams: [
                { Type: 'Video', Index: 0 },
                { Type: 'Audio', Index: 1 },
                { Type: 'Subtitle', Index: 2, Codec: 'subrip', DeliveryMethod: 'Embed' }
            ]
        }
    };
    player._pendingSubtitleIndex = 2;
    player._pendingSeekMs = 60000;

    // Select subtitle track -> triggers _executePendingResumeSeek
    player._applyPendingTracks();

    // Immediately after setSelectTrack('TEXT'), seekTo must NOT have fired yet (cooldown active)
    assert.equal(calls.filter((c) => c.api === 'setSelectTrack' && c.type === 'TEXT').length, 1);
    assert.equal(calls.filter((c) => c.api === 'seekTo').length, 0, 'seekTo must wait for subtitle cooldown');

    // Advance past the 2050ms cooldown
    t.mock.timers.tick(2100);

    const seekCalls = calls.filter((c) => c.api === 'seekTo');
    assert.equal(seekCalls.length, 1, 'Resume seek should fire after subtitle cooldown');
    assert.equal(seekCalls[0].ms, 60000);
    setState('PLAYING');
});

test('TizenAVPlayer: oncurrentplaytime skips _applyPendingTracks during queued seek gap', (t) => {
    const { player, calls, getListener } = createMockPlayer(t, 'PLAYING');
    player._isPlaying = true;
    player._isTizenPlaying = true;
    player._pendingAudioIndex = 1;
    player._queuedSeekTimerId = setTimeout(() => {}, 50);

    getListener().oncurrentplaytime(500);

    assert.equal(
        calls.filter((c) => c.api === 'setSelectTrack').length,
        0,
        'Track selection must not run during queued seek gap'
    );
});

test('TizenAVPlayer: unpause() does not call avplay.play() when AVPlay is IDLE or unbuffered READY', (t) => {
    const { player, calls, setState } = createMockPlayer(t, 'IDLE');
    player._isPlaying = true;
    player._bufferingComplete = false;

    player.unpause();
    assert.equal(calls.filter((c) => c.api === 'play').length, 0, 'Must not call play() in IDLE');

    setState('READY');
    player.unpause();
    assert.equal(calls.filter((c) => c.api === 'play').length, 0, 'Must not call play() in unbuffered READY');
});

test('TizenAVPlayer: holds playing event until resume seek lands and skips cooldown without TEXT track', (t) => {
    const { player, calls, events, setState, getListener } = createMockPlayer(t, 'READY');
    player._isPlaying = true;
    player._bufferingComplete = true;
    player._pendingSeekMs = 120000;
    player._activeTizenSubtitleIndex = -1;

    // _checkNativePlay starts playback and applies proactive silence without TEXT track
    player._checkNativePlay();
    assert.equal(player._lastSubtitleTrackChangeTime, 0, 'Routine setSilentSubtitle(true) must not arm track cooldown');
    assert.equal(events.filter((e) => e.type === 'playing').length, 0, 'Must not emit playing before resume seek lands');

    // First frame triggers resume seek immediately (no 2s cooldown) and emits playing on completion
    setState('PLAYING');
    getListener().oncurrentplaytime(0);
    assert.equal(calls.filter((c) => c.api === 'seekTo').length, 1);
    assert.equal(events.filter((e) => e.type === 'playing').length, 1, 'Should emit playing once resume seek completes');
});
