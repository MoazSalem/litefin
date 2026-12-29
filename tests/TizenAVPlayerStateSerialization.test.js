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

function createMockPlayer(t, initialState = 'PLAYING') {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000000 });

    const calls = [];
    const events = [];
    let state = initialState;
    let listener = null;
    let seekToBehavior = (ms, onSuccess) => {
        if (onSuccess) onSuccess(ms);
    };

    const player = new TizenAVPlayer({
        container: {},
        onEvent: (ev) => events.push(ev)
    });

    player._avplay = {
        getState: () => state,
        getCurrentTime: () => 0,
        getDuration: () => 600000,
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
        open: (url) => { calls.push({ api: 'open', url }); state = 'IDLE'; },
        prepareAsync: (ok) => { calls.push({ api: 'prepareAsync' }); state = 'READY'; if (ok) ok(); },
        play: () => { calls.push({ api: 'play', state }); state = 'PLAYING'; },
        pause: () => { calls.push({ api: 'pause', state }); state = 'PAUSED'; },
        stop: () => { calls.push({ api: 'stop', state }); state = 'IDLE'; },
        close: () => { calls.push({ api: 'close', state }); state = 'NONE'; },
        suspend: () => { calls.push({ api: 'suspend', state }); },
        seekTo: (ms, onSuccess, onError) => {
            calls.push({ api: 'seekTo', ms, state });
            seekToBehavior(ms, onSuccess, onError);
        },
        setSilentSubtitle: (silent) => { calls.push({ api: 'setSilentSubtitle', silent, state }); },
        setSelectTrack: (type, idx) => { calls.push({ api: 'setSelectTrack', type, idx, state }); },
        setSpeed: (speed) => { calls.push({ api: 'setSpeed', speed, state }); },
        setDisplayRect: (...args) => { calls.push({ api: 'setDisplayRect', args, state }); },
        setDisplayMethod: (m) => { calls.push({ api: 'setDisplayMethod', m, state }); },
        setSubtitlePosition: (ms) => { calls.push({ api: 'setSubtitlePosition', ms, state }); }
    };

    player._isPrepared = true;
    player._isPlaying = true;
    player._isTizenPlaying = initialState === 'PLAYING';
    player._bufferingComplete = true;
    player._setupListeners();

    return {
        player,
        calls,
        events,
        getState: () => state,
        setState: (s) => { state = s; },
        getListener: () => listener,
        setSeekToBehavior: (fn) => { seekToBehavior = fn; }
    };
}

test('TizenAVPlayer: 6000ms failsafe retains native seek lock until native callback or teardown', async (t) => {
    const { player, calls, setSeekToBehavior } = createMockPlayer(t, 'PLAYING');
    let savedSuccess = null;

    // Simulate a hung native seekTo that does not invoke its callback immediately
    setSeekToBehavior((ms, onSuccess) => {
        savedSuccess = onSuccess;
    });

    player.seek(30 * TICKS_PER_SECOND);
    assert.equal(player._seekInProgress, true);
    assert.equal(player._nativeSeekInFlight, true);

    // Advance past 6000ms failsafe: UI _seekInProgress clears, but _nativeSeekInFlight stays locked
    t.mock.timers.tick(6000);
    assert.equal(player._seekInProgress, false);
    assert.equal(player._seekTimedOut, true);
    assert.equal(player._nativeSeekInFlight, true);

    // Other AVPlay APIs must remain blocked while _nativeSeekInFlight is true
    player.setSpeed(1.5);
    player.setAspectRatio('stretch');
    player.setSubtitleOffset(0.5);
    assert.equal(player.suspend(), false, 'suspend() must refuse while native seek is in flight');
    assert.equal(calls.filter((c) => c.api === 'setSpeed').length, 0);
    assert.equal(calls.filter((c) => c.api === 'setDisplayRect').length, 0);
    assert.equal(calls.filter((c) => c.api === 'setSubtitlePosition').length, 0);
    assert.equal(calls.filter((c) => c.api === 'suspend').length, 0);

    // A second seek queues rather than issuing a concurrent native seekTo
    player.seek(60 * TICKS_PER_SECOND);
    assert.equal(calls.filter((c) => c.api === 'seekTo').length, 1);

    // Late native callback releases _nativeSeekInFlight
    savedSuccess(30000);
    assert.equal(player._nativeSeekInFlight, false);
});

test('TizenAVPlayer: unpause() respects queued seek gap and active native buffering', (t) => {
    const { player, calls, setState } = createMockPlayer(t, 'PAUSED');

    // Case 1: Queued seek timer active -> unpause() must queue 'play' instead of calling avplay.play()
    player._queuedSeekTimerId = setTimeout(() => {}, 50);
    player.unpause();
    assert.equal(calls.filter((c) => c.api === 'play').length, 0);
    assert.equal(player._pendingOpAfterSeek, 'play');

    // Clear queued seek, but simulate active native buffering
    clearTimeout(player._queuedSeekTimerId);
    player._queuedSeekTimerId = null;
    player._pendingOpAfterSeek = null;
    player._isNativeBuffering = true;
    player._bufferingComplete = false;
    setState('PAUSED');

    player.unpause();
    assert.equal(calls.filter((c) => c.api === 'play').length, 0, 'Must not call play() while native buffering is active');
});

test('TizenAVPlayer: seek() restores subtitle visibility when native seekTo fails', (t) => {
    const { player, calls, setSeekToBehavior } = createMockPlayer(t, 'PLAYING');
    player._activeTizenSubtitleIndex = 0;

    setSeekToBehavior((ms, onSuccess, onError) => {
        if (onError) onError(new Error('SEEK_FAILED'));
    });

    player.seek(45 * TICKS_PER_SECOND);

    const silentCalls = calls.filter((c) => c.api === 'setSilentSubtitle');
    assert.deepEqual(
        silentCalls.map((c) => c.silent),
        [true, false],
        'Subtitles muted before seek must be unmuted when seek fails'
    );
    assert.equal(player._mutedSubtitlesForSeek, false);
});

test('TizenAVPlayer: _assertActiveSubtitleTrack and _assertActiveAudioTrack enforce AVPlay state gates', (t) => {
    const { player, calls, setState } = createMockPlayer(t, 'READY');
    player._activeTizenSubtitleIndex = 0;
    player._activeTizenAudioIndex = 0;

    player._assertActiveSubtitleTrack();
    player._assertActiveAudioTrack();

    assert.equal(calls.filter((c) => c.api === 'setSelectTrack').length, 0, 'Must not call setSelectTrack in READY');
    assert.equal(player._pendingAudioTrackReassert, true, 'Audio re-assert should defer until PLAYING');

    setState('PAUSED');
    player._assertActiveSubtitleTrack();
    assert.equal(
        calls.filter((c) => c.api === 'setSelectTrack' && c.type === 'TEXT').length,
        1,
        'TEXT track re-assert is allowed in PAUSED'
    );
});

test('TizenAVPlayer: setSubtitleStreamIndex on Tizen < 4 always resumes playback via finally', (t) => {
    const origUserAgent = globalThis.navigator?.userAgent;
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
        value: { userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 3.0)' },
        configurable: true
    });

    try {
        const { player, calls, setState } = createMockPlayer(t, 'PLAYING');
        player._currentPlayOptions = {
            playMethod: 'DirectPlay',
            mediaSource: {
                MediaStreams: [
                    { Type: 'Video', Index: 0 },
                    { Type: 'Subtitle', Index: 5, Codec: 'ass', IsExternal: false }
                ]
            }
        };

        // Early return for EXTERNAL playability (ass) must still resume playback
        player.setSubtitleStreamIndex(5);
        assert.equal(calls.filter((c) => c.api === 'pause').length, 1);
        assert.equal(calls.filter((c) => c.api === 'play').length, 1);

        // Thrown OUT_OF_BOUNDS_TIZEN_LIMIT must also resume playback
        setState('PLAYING');
        player._currentPlayOptions.mediaSource.MediaStreams = [
            { Type: 'Video', Index: 0 },
            { Type: 'Subtitle', Index: 99, Codec: 'srt', IsExternal: false }
        ];
        // Make getTotalTrackInfo return no TEXT tracks so mapping throws OUT_OF_BOUNDS_TIZEN_LIMIT
        player._avplay.getTotalTrackInfo = () => [{ type: 'VIDEO', index: 0 }];
        assert.throws(() => player.setSubtitleStreamIndex(99), /OUT_OF_BOUNDS_TIZEN_LIMIT/);
        assert.equal(calls.filter((c) => c.api === 'play').length, 2);
    } finally {
        if (origNav === undefined) {
            delete globalThis.navigator;
        } else {
            Object.defineProperty(globalThis, 'navigator', { value: origNav, configurable: true });
        }
    }
});

test('TizenAVPlayer: play() generation guard aborts stale async continuation when stop() is called', async (t) => {
    const { player, calls } = createMockPlayer(t, 'NONE');
    // Real timers needed because _stopInternal() yields via setTimeout(resolve, 0)
    t.mock.timers.reset();
    player._isPrepared = false;
    player._isPlaying = false;
    player._isTizenPlaying = false;

    const playPromise = player.play({
        url: 'http://example.com/video.mp4',
        playMethod: 'DirectPlay',
        mediaSource: { MediaStreams: [{ Type: 'Video', Index: 0 }] }
    });

    // Stop immediately while play() is awaiting _stopInternal()
    await player.stop();
    await playPromise;

    assert.equal(calls.filter((c) => c.api === 'open').length, 0, 'Superseded play() must not call avplay.open()');
    assert.equal(calls.filter((c) => c.api === 'prepareAsync').length, 0, 'Superseded play() must not call prepareAsync()');
});

test('TizenAVPlayer: user seek queued during _executePendingResumeSeek is drained and not stranded', (t) => {
    const { player, calls, setSeekToBehavior } = createMockPlayer(t, 'PLAYING');
    let pendingSuccess = null;
    setSeekToBehavior((ms, onSuccess) => {
        pendingSuccess = onSuccess;
    });

    player._executePendingResumeSeek(30000);
    assert.equal(calls.filter((c) => c.api === 'seekTo').length, 1);

    // User seeks while resume seek is in flight
    player.seek(90 * TICKS_PER_SECOND);
    assert.equal(player._queuedSeekPositionMs, 90000);

    // Complete resume seek -> queued seek must be scheduled and executed after 50ms
    pendingSuccess(30000);
    t.mock.timers.tick(50);
    const seekCalls = calls.filter((c) => c.api === 'seekTo');
    assert.equal(seekCalls.length, 2);
    assert.equal(seekCalls[1].ms, 90000);
});

test('TizenAVPlayer: getCurrentTime() and isPaused() avoid avplay calls while _nativeSeekInFlight', (t) => {
    const { player } = createMockPlayer(t, 'PAUSED');
    let timeCalls = 0;
    let stateCalls = 0;
    player._avplay.getCurrentTime = () => { timeCalls++; return 12000; };
    player._avplay.getState = () => { stateCalls++; return 'PAUSED'; };

    player._nativeSeekInFlight = true;
    player._currentTimeSec = 42;
    player._isPlaying = false;

    assert.equal(player.getCurrentTime(), 42);
    assert.equal(player.isPaused(), true);
    assert.equal(timeCalls, 0, 'getCurrentTime() must not call avplay.getCurrentTime() during native seek');
    assert.equal(stateCalls, 0, 'isPaused() must not call avplay.getState() during native seek');
});
