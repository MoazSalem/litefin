import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

globalThis.window = { screen: {}, innerWidth: 1920, innerHeight: 1080 };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { warmStaticStream, episodePrewarmAt } = await import('../src/player/core/EpisodePrewarm.js');
const { PlaybackTiming } = await import('../src/player/core/PlaybackTiming.js');

const options = {
    serverUrl: 'https://server.example/jellyfin', itemId: 'ep2', authToken: 'dummy',
    mediaSource: { Id: 'source', Protocol: 'File', Container: 'mkv', SupportsDirectPlay: true, SupportsDirectStream: true },
    playSessionId: 'session', audioStreamIndex: 2
};

class FakeRequest {
    headers = {};
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(key, value) { this.headers[key] = value; }
    getResponseHeader() { return this.length; }
    send() {}
    abort() { this.aborted = true; this.status = 0; this.onloadend(); }
    reply(status, length) {
        Object.assign(this, { status, length, readyState: 2 });
        this.onreadystatechange();
    }
}
globalThis.XMLHttpRequest = FakeRequest;

test('Only a static file is warmed, using the negotiated source, track and session', () => {
    let bytes;
    const xhr = warmStaticStream(options, (size) => { bytes = size; });
    assert.equal(xhr.method, 'GET');
    assert.equal(xhr.headers.Range, 'bytes=0-4194303');
    const url = new URL(xhr.url);
    assert.equal(url.pathname, '/jellyfin/Videos/ep2/stream.mkv');
    for (const [key, value] of Object.entries({ Static: 'true', mediaSourceId: 'source', PlaySessionId: 'session', AudioStreamIndex: '2' })) {
        assert.equal(url.searchParams.get(key), value);
    }
    xhr.reply(206, 1024);
    xhr.response = new ArrayBuffer(1024);
    xhr.onloadend();
    assert.equal(bytes, 1024);
    for (const override of [{ Protocol: 'Http' }, { SupportsDirectPlay: false }, { IsInfiniteStream: true },
        { LiveStreamId: 'live' }, { RequiresOpening: true }, { IsRemote: true }, { SupportsDirectStream: false }]) {
        assert.equal(warmStaticStream({ ...options, mediaSource: { ...options.mediaSource, ...override } }), null);
    }
});

test('Ignored ranges, unknown lengths and oversized responses abort at headers', () => {
    for (const [status, length] of [[200, 123], [206, null], [206, 4194305], [416, 123]]) {
        let bytes;
        const xhr = warmStaticStream(options, (size) => { bytes = size; });
        xhr.reply(status, length);
        assert.equal(xhr.aborted, true);
        assert.equal(bytes, 0);
    }
});

test('Timing distinguishes first frame from playing and ignores abandoned frames', () => {
    let frame;
    const video = { requestVideoFrameCallback(cb) { frame = cb; return 1; } };
    const timing = new PlaybackTiming('ep2', 'auto', Date.now() - 500);
    timing.source(video);
    timing.mark('metadata');
    timing.mark('playing');
    assert.ok(timing.marks.source >= 500);
    assert.equal(timing.marks.firstFrame, undefined);
    frame();
    assert.ok(timing.marks.firstFrame >= timing.marks.source);
    const stopped = new PlaybackTiming('ep3', 'auto');
    stopped.source(video);
    stopped.cancelFrame();
    frame();
    assert.equal(stopped.marks.firstFrame, undefined);
    stopped.source({});
    assert.equal(stopped.marks.firstFrame, undefined);
});

test('Prewarm a minute before the first usable skip, Up Next or natural end', () => {
    const second = 10000000;
    const segment = (a, b) => ({ start: a * second, end: b * second });
    const trigger = (upNext, ...outros) => episodePrewarmAt(1440 * second, upNext * second, outros) / second;
    assert.equal(trigger(0), 1380);
    assert.equal(trigger(1410), 1350);
    assert.equal(trigger(1410, segment(1350, 1440)), 1290);
    assert.equal(trigger(0, segment(1320, 1440)), 1260);
    assert.equal(trigger(1280, segment(1320, 1440)), 1220);
    // Skipping to 1410 leaves 30 seconds of post-credit content.
    assert.equal(trigger(0, segment(1320, 1409)), 1290);
    assert.equal(trigger(0, segment(1200, 1330)), 1380);
    assert.equal(trigger(0, segment(1200, 1309), segment(1340, 1440)), 1170);
});

test('Schedule next episode only in the last minute of eligible autoplay', () => {
    const source = readFileSync(new URL('../src/pages/PlayerPage.js', import.meta.url), 'utf8').replace(/\r/g, '');
    const start = source.indexOf('    _prewarmNextEpisode(ticks) {');
    const method = source.slice(start, source.indexOf('\n    }', start) + 6);
    const settings = { enableNextEpisodeAutoPlay: true, enablePrewarm: true };
    const calls = [];
    const next = { Id: 'ep2', Type: 'Episode' };
    const page = vm.runInNewContext('({' + method + '})', {
        episodePrewarmAt,
        pluginManager: { getPlugin: () => null },
        syncPlayManager: { isEnabled: false },
        getEffectiveSubtitleMode: () => 'None',
        PlayerSettings: { get: (key) => settings[key] },
        playQueue: { peekNext: () => next, getRepeatMode: () => 'RepeatNone' },
        prewarmManager: { cancelNext() {}, isWarmingNext: () => false, prewarmNext: (item) => calls.push(item.Id) }
    });
    const second = 10000000;
    page._item = { Id: 'ep1', Type: 'Episode', RunTimeTicks: 200 * second };
    page._player = {};
    page._hasReportedStart = true;
    page._prewarmNextEpisode(139 * second);
    for (const flag of ['_isGhostMode', '_isPaused', '_isSwitching', '_playbackStallTimer', '_isExiting']) {
        page[flag] = true;
        page._prewarmNextEpisode(145 * second);
        page[flag] = false;
    }
    for (const key of Object.keys(settings)) {
        settings[key] = false;
        page._prewarmNextEpisode(145 * second);
        settings[key] = true;
    }
    assert.equal(calls.length, 0);
    page._prewarmNextEpisode(140 * second);
    assert.deepEqual(calls, ['ep2']);
});
