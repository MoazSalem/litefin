import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
    backfillPlaybackItem,
    canReusePlaybackItem,
    copyPlaybackItem,
    hasFreshFullItemMetadata,
    isPlaybackVideoItem,
    recordItemMetadata
} from '../src/api/ItemMetadata.js';

/**
 * ============================================================================
 * PlayerPage Startup After Leaving Test Suite
 * ============================================================================
 * Back during the first loading spinner leaves the player while onInit() is
 * still waiting for the item details or the play queue (up to 2 s), or while
 * _startPlayback() waits for the plugins (Local Intros) or the item details.
 * When those arrived, the page went on to create the player, add its app,
 * network and remote control listeners and start playback for a page that
 * was already gone. It now stops there. The play request's hand-over state
 * (queue context, chosen version and tracks) is taken at once, so a page
 * left while loading no longer passes it on to the next playback.
 * PlayerPage.onInit(), _startPlayback() and destroy() are taken from the
 * source and run on a stub page (the module itself needs a full DOM).
 * ============================================================================
 */

const source = readFileSync(new URL('../src/pages/PlayerPage.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** Source of one class method, from its signature to the closing brace at method indentation. */
function extractMethod(signature) {
    const start = source.indexOf(`\n    ${signature}`);
    assert.ok(start !== -1, `method not found: ${signature}`);
    const end = source.indexOf('\n    }\n', start);
    return source.slice(start + 1, end + 6);
}

const quietLog = { info() {}, debug() {}, warn() {}, error() {} };
const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

function deferred() {
    let resolve;
    const promise = new Promise((res) => (resolve = res));
    return { promise, resolve };
}

const noop = () => {};
const classList = { add: noop, remove: noop, contains: () => false };

/** State App.js leaves for the player page when the user picks version, audio and subtitles */
const HAND_OVER = {
    'player:contextType': 'boxset',
    'player:contextId': 'collection-1',
    'player:boxsetSortBy': 'SortName',
    'player:initialMediaSourceId': 'version-2',
    'player:initialAudioIndex': 3,
    'player:initialSubtitleIndex': 5
};

function createPage({
    handOver = {},
    itemMetadataScope = {},
    path = '/player/movie/false?fromDetails=true',
    SubtitleStyles = { getCurrentFontId: () => null },
    FontLoader = { loadFont: () => Promise.resolve() }
} = {}) {
    const item = deferred();
    const queue = deferred();
    const prepare = deferred();
    const details = deferred();
    const store = new Map(Object.entries(handOver));
    const calls = { queueInit: [], initPlayer: 0, listeners: [], getItem: 0 };

    const context = vm.createContext({
        backfillPlaybackItem,
        canReusePlaybackItem,
        copyPlaybackItem,
        hasFreshFullItemMetadata,
        isPlaybackVideoItem,
        Promise,
        parseInt,
        isNaN,
        setTimeout,
        clearTimeout,
        clearInterval,
        log: quietLog,
        window: {
            addEventListener: (type) => calls.listeners.push(`window:${type}`),
            removeEventListener: noop
        },
        document: {
            body: { classList },
            documentElement: { classList },
            addEventListener: (type) => calls.listeners.push(`document:${type}`),
            removeEventListener: noop,
            getElementById: () => null,
            querySelector: () => null
        },
        api: {
            itemMetadataScope,
            // The page's item, then _startPlayback()'s metadata backfill
            getItem: () => (calls.getItem++ === 0 ? item.promise : details.promise),
            getServerConfiguration: () => Promise.resolve(null)
        },
        router: { getCurrentPath: () => path },
        playQueue: {
            init: (...args) => {
                calls.queueInit.push(args.slice(1));
                return queue.promise;
            },
            getCurrentItem: () => null
        },
        pluginManager: { prepareItemPlayback: () => prepare.promise },
        state: { get: (key) => (store.has(key) ? store.get(key) : null), set: (key, value) => store.set(key, value) },
        eventBus: { on: (event) => calls.listeners.push(`eventBus:${event}`), off: noop },
        globalClock: { setVisibility: noop },
        focusManager: { suspend: noop, resume: noop, unregister: noop, invalidateCache: noop },
        platformInfo: { isAndroid: false, isWebOS: true },
        webosAdapter: { setKeepScreenOn: noop },
        androidAdapter: { setOrientation: noop },
        SubtitleStyles,
        FontLoader,
        sanitizeSubtitleText: (text) => text,
        // Prewarm cache manager mock providing query and invalidation hooks
        PlaybackTiming: class { mark() {} },
        prewarmManager: { cancelNext() {}, getPrewarmedItem: () => null, clear() {} },
        PlayerSettings: { get: () => null, getAdjustedResumePositionTicks: (ticks) => ticks },
        storage: { getItem: () => null },
        imageService: { getParams: () => ({}) },
        BackdropManager: { getBackdropUrl: () => null }
    });
    const methods = vm.runInContext(
        `({\n${[
            'async onInit() {',
            'async _startPlayback() {',
            '_renderCuesIntoOverlay(overlay, cues, isHdr, isSecondary = false) {',
            '_styleSubtitleLines(overlay, isHdr, isSecondary, useSystemFont = false) {',
            '_loadTextSubtitleFont() {',
            'destroy() {'
        ].map(extractMethod).join(',\n')}\n})`,
        context
    );
    // Page.destroy() (super.destroy() in PlayerPage.destroy())
    Object.setPrototypeOf(methods, { destroy() {} });

    const page = Object.assign(Object.create(methods), {
        params: { id: 'movie' },
        el: null,
        _player: null,
        _osd: null,
        _hasReportedStart: false,
        _isExiting: false,
        _isDestroyed: false,
        _playingItemId: null,
        _showLoading: noop,
        _applyLoadingBackdrop: noop,
        _cancelAutoRecovery: noop,
        _stopPauseReportTimer: noop,
        _clearPlaybackStallWatchdog: noop,
        _showError: noop,
        on: (event) => calls.listeners.push(`page:${event}`),
        $: () => null,
        _initPlayer() {
            calls.initPlayer++;
            // The rest of the startup is not under test
            throw new Error('player started');
        }
    });
    return { page, calls, store, item, queue, prepare, details };
}

test('PlayerPage: Back while the play queue loads does not start the player afterwards', async () => {
    const { page, calls, item, queue } = createPage();

    const init = page.onInit();
    item.resolve({ Id: 'movie', Type: 'Movie', Name: 'Movie' });
    await flush();
    assert.strictEqual(calls.queueInit.length, 1);

    // Back: _stopAndExit() navigates away and the router destroys the page
    page._isExiting = true;
    page.destroy();
    queue.resolve();
    await init;

    assert.strictEqual(calls.initPlayer, 0, 'a player was created for a page that is gone');
    assert.deepStrictEqual(calls.listeners, [], 'listeners were added after the page was destroyed');
});

test('PlayerPage: Back while the item details load does not touch the play queue afterwards', async () => {
    const { page, calls, item, queue } = createPage();

    const init = page.onInit();
    await flush();
    page._isExiting = true;
    page.destroy();
    item.resolve({ Id: 'movie', Type: 'Movie', Name: 'Movie' });
    queue.resolve();
    await init;

    assert.strictEqual(calls.queueInit.length, 0, 'the play queue of the next playback can be replaced');
    assert.strictEqual(calls.initPlayer, 0);
});

test('PlayerPage: a page that was destroyed without Back does not start the player either', async () => {
    const { page, calls, item, queue } = createPage();

    const init = page.onInit();
    item.resolve({ Id: 'movie', Type: 'Movie', Name: 'Movie' });
    await flush();
    // e.g. a remote control navigates away
    page.destroy();
    queue.resolve();
    await init;

    assert.strictEqual(page._isDestroyed, true);
    assert.strictEqual(calls.initPlayer, 0);
});

test('PlayerPage: without leaving, the player is started once the queue is ready', async () => {
    const { page, calls, store, item, queue } = createPage({ handOver: HAND_OVER });

    const init = page.onInit();
    item.resolve({ Id: 'movie', Type: 'Movie', Name: 'Movie' });
    await flush();
    queue.resolve();
    await init;

    assert.strictEqual(calls.initPlayer, 1);
    assert.deepStrictEqual(calls.queueInit, [['boxset', 'collection-1', 'SortName']]);
    assert.deepStrictEqual(
        { ...page._initialSelection },
        { mediaSourceId: 'version-2', audioIndex: 3, subtitleIndex: 5 }
    );
    for (const key of Object.keys(HAND_OVER)) assert.strictEqual(store.get(key), null, key);
});

test('PlayerPage: Back while the item details load leaves no play request state for the next playback', async () => {
    const { page, store, item, queue } = createPage({ handOver: HAND_OVER });

    const init = page.onInit();
    await flush();
    page._isExiting = true;
    page.destroy();
    item.resolve({ Id: 'movie', Type: 'Movie', Name: 'Movie' });
    queue.resolve();
    await init;

    // The next title (Continue Watching, Next Up…) would start with audio track 3
    // and the old collection's queue
    for (const key of Object.keys(HAND_OVER)) assert.strictEqual(store.get(key), null, `${key} left behind`);
});

test('PlayerPage: a page left while loading does not clear the next play request', async () => {
    const { page, store, item, queue } = createPage({ handOver: HAND_OVER });

    const init = page.onInit();
    await flush();
    page._isExiting = true;
    page.destroy();
    // The user starts another title before the old item details arrive
    store.set('player:contextType', 'playlist');
    store.set('player:initialAudioIndex', 7);
    item.resolve({ Id: 'movie', Type: 'Movie', Name: 'Movie' });
    queue.resolve();
    await init;

    assert.strictEqual(store.get('player:contextType'), 'playlist');
    assert.strictEqual(store.get('player:initialAudioIndex'), 7);
});

test('PlayerPage: Back while a plugin prepares the item (Local Intros) does not start playback', async () => {
    const { page, prepare } = createPage();
    page._item = { Id: 'movie', Type: 'Movie', RunTimeTicks: 72000000000 };
    page._initialSelection = { mediaSourceId: null, audioIndex: 3, subtitleIndex: null };

    const starting = page._startPlayback();
    await flush();
    page._isExiting = true;
    page.destroy();
    prepare.resolve();
    await starting;

    assert.strictEqual(page._playingItemId, null, 'playback went on for a page that is gone');
    assert.strictEqual(page._initialSelection.audioIndex, 3);
});

test('PlayerPage: Back while _startPlayback() loads missing item details does not start playback', async () => {
    const { page, calls, prepare, details } = createPage();
    page._item = { Id: 'episode', Type: 'Episode' };
    prepare.resolve();
    calls.getItem = 1; // onInit() fetched the page's item before

    const starting = page._startPlayback();
    await flush();
    page._isExiting = true;
    page.destroy();
    details.resolve({ Id: 'episode', RunTimeTicks: 1 });
    await starting;

    assert.strictEqual(page._playingItemId, null, 'playback went on for a page that is gone');
});

test('PlayerPage: without leaving, _startPlayback() goes on with the chosen tracks', async () => {
    const { page, calls, prepare } = createPage();
    page._item = { Id: 'movie', Type: 'Movie', RunTimeTicks: 72000000000, MediaSources: [{ Id: 'source' }] };
    page._initialSelection = { mediaSourceId: null, audioIndex: 3, subtitleIndex: null };

    prepare.resolve();
    // The rest of the start needs the real player modules
    await page._startPlayback().catch(() => {});

    assert.strictEqual(page._playingItemId, 'movie');
    assert.equal(calls.getItem, 0);
    assert.strictEqual(page._preSelectedAudio, 3);
    assert.strictEqual(page._initialSelection.audioIndex, null, 'the choice applies to the next item as well');
});

test('A queue item with duration but no media sources gets missing playback fields', async () => {
    const { page, item, calls, prepare } = createPage();
    page._item = { Id: 'movie', Type: 'Movie', RunTimeTicks: 72000000000 };
    page._initialSelection = { mediaSourceId: null, audioIndex: 3, subtitleIndex: null };
    prepare.resolve();
    item.resolve({
        Id: 'movie',
        Chapters: [{ Name: 'Opening' }],
        MediaSources: [{ Id: 'version-2', MediaStreams: [] }],
        Trickplay: { 'version-2': {} }
    });

    await page._startPlayback().catch(() => {});

    assert.equal(calls.getItem, 1);
    assert.equal(page._item.RunTimeTicks, 72000000000);
    assert.equal(page._item.Chapters[0].Name, 'Opening');
    assert.equal(page._item.MediaSources[0].Id, 'version-2');
    assert.ok(page._item.Trickplay['version-2']);
});

async function createDetailsLaunch(detailsItem, scope, options = {}, additionalParts = null) {
    const app = readFileSync(new URL('../src/core/App.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const start = app.indexOf("            'player:play',\n");
    const end = app.indexOf('\n        );', start);
    const callback = app.slice(start, end).replace("            'player:play',", '');
    const handOver = {};
    let path;
    const requestPlay = vm.runInNewContext(`(${callback})`, {
        canReusePlaybackItem,
        copyPlaybackItem,
        isPlaybackVideoItem,
        api: { itemMetadataScope: scope },
        log: quietLog,
        playQueue: { setShuffleMode() {} },
        platformInfo: {},
        window: {},
        state: { set: (key, value) => (handOver[key] = value) },
        router: { getCurrentPath: () => '/details/movie', navigate: (nextPath) => (path = nextPath) }
    });
    const details = readFileSync(new URL('../src/pages/DetailsPage.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const playStart = details.indexOf('\n    async _play(');
    const playEnd = details.indexOf('\n    }\n', playStart);
    const { _play } = vm.runInNewContext(`({${details.slice(playStart, playEnd + 6)}})`, {
        eventBus: { emit: (event, payload) => requestPlay(payload) },
        imageService: { getParams: () => ({}) }
    });
    await _play.call({
        _item: detailsItem,
        _additionalParts: additionalParts,
        _isGame: () => false,
        _selectedMediaSourceId: 'version-2',
        _selectedAudioIndex: 3,
        _selectedSubtitleIndex: 5,
        _backdropUrl: 'http://srv/backdrop'
    }, options);
    return { handOver, path };
}

const detailsMovie = {
    Id: 'movie',
    Type: 'Movie',
    RunTimeTicks: 72000000000,
    MediaSources: [{ Id: 'version-2', MediaStreams: [{ Index: 3, Type: 'Audio' }] }],
    UserData: { PlaybackPositionTicks: 36000000000 },
    Chapters: []
};

test('Details Play and Resume reuse metadata exactly once without a prewarm cache', async () => {
    for (const resume of [false, true]) {
        const itemMetadataScope = {};
        const original = recordItemMetadata(detailsMovie, itemMetadataScope, Date.now());
        const launch = await createDetailsLaunch(original, itemMetadataScope, { resume });
        const { page, store, queue, calls } = createPage({ ...launch, itemMetadataScope });
        page.params.resume = String(resume);
        if (resume) page.params.startPositionTicks = String(original.UserData.PlaybackPositionTicks);
        queue.resolve();
        await page.onInit();

        assert.equal(calls.getItem, 0);
        assert.equal(calls.initPlayer, 1);
        assert.equal(store.get('player:timingRequest'), null);
        assert.equal(page._resumePosition, resume ? original.UserData.PlaybackPositionTicks : 0);
        assert.equal(page._initialSelection.mediaSourceId, 'version-2');
        assert.equal(page._initialSelection.audioIndex, 3);
        assert.equal(page._initialSelection.subtitleIndex, 5);

        assert.notEqual(page._item, original);
        page._item.UserData.PlaybackPositionTicks = 1;
        page._item.MediaSources[0].MediaStreams[0].Index = 0;
        assert.equal(original.UserData.PlaybackPositionTicks, 36000000000);
        assert.equal(original.MediaSources[0].MediaStreams[0].Index, 3);
    }
});

test('Player startup fetches the item when the metadata scope changes before mount', async () => {
    const oldScope = {};
    const launch = await createDetailsLaunch(recordItemMetadata(detailsMovie, oldScope, Date.now()), oldScope);
    const { page, item, queue, calls } = createPage(launch);
    item.resolve({ ...detailsMovie });
    queue.resolve();
    await page.onInit();

    assert.equal(calls.getItem, 1);
    assert.equal(calls.initPlayer, 1);
});

test('A multipart choice does not hand off the primary item or its track selection', async () => {
    const scope = {};
    const targetItem = { Id: 'part-2', Type: 'Movie' };
    const available = {
        rootId: detailsMovie.Id,
        primary: detailsMovie,
        items: [targetItem],
        scope,
        requestedAt: Date.now()
    };
    const { handOver } = await createDetailsLaunch(recordItemMetadata(detailsMovie, scope, Date.now()), scope, {
        targetItem
    }, available);
    assert.equal(handOver['player:timingRequest'].id, 'part-2');
    assert.equal(handOver['player:timingRequest'].item, null);
    assert.equal(handOver['player:initialMediaSourceId'], null);
    assert.equal(handOver['player:initialAudioIndex'], null);
    assert.equal(handOver['player:timingRequest'].additionalParts, available);
});

function createFontPlayback() {
    const loads = [];
    const overlays = new Map();
    const fonts = new Set();
    const failed = new Set();
    let selectedFont = 'typewriter';
    let textColor = 'white';
    const getStyles = (size) => [
        { name: 'fontFamily', value: selectedFont },
        { name: 'fontSize', value: size },
        { name: 'color', value: textColor }
    ];
    const playback = createPage({
        SubtitleStyles: {
            getCurrentFontId: () => selectedFont,
            getTextStyles: () => getStyles('30px'),
            getSecondaryTextStyles: () => getStyles('24px'),
            applyStyles: (span, styles) => styles.forEach(({ name, value }) => (span.style[name] = value))
        },
        FontLoader: {
            isFontLoaded: (fontId) => fonts.has(fontId),
            hasFontFailed: (fontId) => failed.has(fontId),
            loadFont(fontId) {
                const request = deferred();
                loads.push({ fontId, resolve(loaded) {
                    (loaded ? fonts : failed).add(fontId);
                    request.resolve(loaded);
                } });
                return request.promise;
            }
        }
    });
    playback.page.el = { classList, querySelector: (selector) => overlays.get(selector) };
    return {
        ...playback,
        loads,
        selectFont: (fontId) => (selectedFont = fontId),
        selectColor: (color) => (textColor = color),
        makeOverlay(selector) {
            let html = '';
            let spans = [];
            const classes = new Set(['hidden']);
            const overlay = {
                get innerHTML() { return html; },
                set innerHTML(value) {
                    html = value;
                    spans = value ? [{ style: {} }] : [];
                },
                classList: {
                    contains: (name) => classes.has(name),
                    add: (name) => classes.add(name),
                    remove: (name) => classes.delete(name)
                },
                querySelectorAll: () => spans,
                get cueStyle() { return spans[0]?.style; }
            };
            overlays.set(selector, overlay);
            return overlay;
        }
    };
}

test('A pending text font cannot delay player startup or hide the first primary or secondary cue', async () => {
    const { page, item, queue, calls, loads, makeOverlay, selectColor } = createFontPlayback();
    const opening = page.onInit();
    item.resolve({ Id: 'movie', Type: 'Movie', Name: 'Movie' });
    queue.resolve();
    await flush();
    assert.equal(calls.initPlayer, 1);
    await opening;
    assert.equal(loads.length, 1);

    const primary = makeOverlay('#subtitle-overlay');
    const top = makeOverlay('#subtitle-top-overlay');
    const secondary = makeOverlay('#secondary-subtitle-overlay');
    page._renderCuesIntoOverlay(primary, [{ text: 'First cue' }], false);
    page._renderCuesIntoOverlay(top, [{ text: 'Sign' }], false);
    page._renderCuesIntoOverlay(secondary, [{ text: 'Translation' }], false, true);
    for (const overlay of [primary, top, secondary]) {
        assert.equal(overlay.classList.contains('hidden'), false);
        assert.equal(overlay.cueStyle.fontFamily, 'sans-serif');
    }
    assert.equal(loads.length, 1);

    // The cue and style preference may both have changed while the font loaded.
    page._renderCuesIntoOverlay(primary, [{ text: 'Current cue' }], false);
    page._renderCuesIntoOverlay(top, [], false);
    const currentCue = primary.cueStyle;
    selectColor('yellow');
    loads[0].resolve(true);
    await flush();
    assert.match(primary.innerHTML, /Current cue/);
    assert.equal(primary.cueStyle, currentCue);
    assert.equal(primary.cueStyle.fontFamily, 'typewriter');
    assert.equal(primary.cueStyle.color, 'yellow');
    assert.equal(primary.cueStyle.fontSize, '30px');
    assert.equal(secondary.cueStyle.fontFamily, 'typewriter');
    assert.equal(secondary.cueStyle.fontSize, '24px');
    assert.equal(top.innerHTML, '');
    assert.equal(top.classList.contains('hidden'), true);
});

test('A failed or obsolete text font leaves a readable cue without applying stale styles', async () => {
    const { page, loads, makeOverlay, selectFont } = createFontPlayback();
    const overlay = makeOverlay('#subtitle-overlay');
    const draw = () => page._renderCuesIntoOverlay(overlay, [{ text: 'Cue' }], false);
    draw();
    selectFont('print');
    draw();
    loads[0].resolve(true);
    await flush();
    assert.equal(overlay.cueStyle.fontFamily, 'sans-serif');
    loads[1].resolve(false);
    await flush();
    draw();
    assert.equal(overlay.cueStyle.fontFamily, 'sans-serif');
    assert.equal(loads.length, 2);
});

test('A text font finishing after player teardown cannot restyle its cues', async () => {
    const { page, loads, makeOverlay } = createFontPlayback();
    const overlay = makeOverlay('#subtitle-overlay');
    page._renderCuesIntoOverlay(overlay, [{ text: 'Cue' }], false);
    page._isDestroyed = true;
    loads[0].resolve(true);
    await flush();
    assert.equal(overlay.cueStyle.fontFamily, 'sans-serif');
});
