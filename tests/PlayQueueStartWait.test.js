import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * ============================================================================
 * PlayQueue Start Wait Test Suite
 * ============================================================================
 * Sequential series and standalone movies start immediately. Other queues wait at most 2 s.
 * A build that finishes after a newer init() must not overwrite the new queue.
 * ============================================================================
 */

const storageMap = new Map();
globalThis.localStorage = {
    getItem: (key) => storageMap.get(key) || null,
    setItem: (key, val) => storageMap.set(key, String(val)),
    removeItem: (key) => storageMap.delete(key),
    clear: () => storageMap.clear()
};
globalThis.document = {
    createElement: () => ({ canPlayType: () => '' }),
    addEventListener: () => {},
    removeEventListener: () => {},
    documentElement: { setAttribute: () => {}, style: {} },
    body: { appendChild: () => {}, style: {} }
};
globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    localStorage: globalThis.localStorage
};
globalThis.__APP_VERSION__ = '1.0.0';

const { playQueue } = await import('../src/core/PlayQueue.js');
const { api } = await import('../src/api/index.js');
const { eventBus } = await import('../src/core/EventBus.js');

const flush = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

function deferred() {
    let resolve;
    const promise = new Promise((res) => (resolve = res));
    return { promise, resolve };
}

const episodes = Array.from({ length: 16 }, (_, i) => ({ Id: `ep${i + 1}`, SeriesId: 'show', Type: 'Episode', IndexNumber: i + 1 }));

/** api.getEpisodes answering only when the test says so */
function stalledEpisodes(t) {
    const pending = [];
    t.mock.method(api, 'getEpisodes', (seriesId, params = {}) => {
        const answer = deferred();
        pending.push({ params, answer });
        return answer.promise;
    });
    return {
        pending,
        async answerAll() {
            while (pending.length) {
                const { params, answer } = pending.shift();
                const items = params.StartIndex === undefined ? episodes : episodes.slice(params.StartIndex, params.StartIndex + params.Limit);
                answer.resolve({ Items: items.map((e) => ({ ...e })) });
                await flush();
            }
        }
    };
}

function queueUpdates(t) {
    const updates = [];
    const onUpdate = (data) => updates.push(data);
    eventBus.on('playqueue:updated', onUpdate);
    t.after(() => eventBus.off('playqueue:updated', onUpdate));
    return updates;
}

test('PlayQueue: a stalled server does not hold playback start for the episode queue', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const server = stalledEpisodes(t);
    const updates = queueUpdates(t);
    const item = { ...episodes[4] };

    let ready = false;
    const init = playQueue.init(item).then(() => (ready = true));
    await flush();
    t.mock.timers.tick(2000);
    await init;
    assert.ok(ready);
    assert.deepStrictEqual(playQueue.getQueue().map((i) => i.Id), ['ep5'], 'playback waits on the queue requests');
    assert.strictEqual(playQueue.getCurrentItem().Id, 'ep5');

    // The server answers later: the full queue is put in place around the current item
    await server.answerAll();
    await server.answerAll();
    assert.strictEqual(playQueue.getQueue().length, 16);
    assert.strictEqual(playQueue.getCurrentItem(), item, 'the playing item instance (with PlayerPage\'s details) was replaced');
    assert.strictEqual(playQueue.getQueue()[4], item);
    assert.strictEqual(updates.length, 1, 'the OSD queue is not told about the full queue');
});

test('PlayQueue: a queue build that finishes after a newer init() is dropped', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const server = stalledEpisodes(t);

    const first = playQueue.init({ ...episodes[0] });
    await flush();
    t.mock.timers.tick(2000);
    await first;
    const stale = server.pending.splice(0);

    // A movie starts next; its queue is ready at once
    t.mock.method(api, 'getAdditionalParts', async () => ({ Items: [] }));
    await playQueue.init({ Id: 'movie', Type: 'Movie' });
    assert.deepStrictEqual(playQueue.getQueue().map((i) => i.Id), ['movie']);

    // The episode request of the first item answers late
    stale.forEach(({ answer }) => answer.resolve({ Items: episodes.map((e) => ({ ...e })) }));
    await flush();
    await server.answerAll();
    assert.deepStrictEqual(playQueue.getQueue().map((i) => i.Id), ['movie'], 'an earlier item\'s queue replaced the current one');
});

test('PlayQueue: standalone movies start before the parts response and preserve injected intros', async (t) => {
    const parts = deferred();
    t.mock.method(api, 'getAdditionalParts', () => parts.promise);
    const updates = queueUpdates(t);

    const movie = { Id: 'movie-part1', Type: 'Movie' };
    await playQueue.init(movie);
    assert.deepStrictEqual(playQueue.getQueue().map((i) => i.Id), ['movie-part1']);

    const intro = { Id: 'intro', Type: 'Video', isIntro: true };
    playQueue.injectPreRoll(intro);
    const pending = playQueue.pendingAdditionalParts;
    parts.resolve({ Items: [{ Id: 'movie-part2', Type: 'Movie' }] });
    await pending;
    assert.deepStrictEqual(playQueue.getQueue().map((i) => i.Id), ['intro', 'movie-part1', 'movie-part2']);
    assert.strictEqual(playQueue.getCurrentItem(), intro);
    assert.strictEqual(playQueue.advance(), movie);
    assert.strictEqual(updates.length, 2);
});

test('PlayQueue: a secondary part uses Details metadata and appears only once in server order', async (t) => {
    const fetch = t.mock.method(api, 'getAdditionalParts', async () => {
        throw new Error('The Details result already includes the additional parts');
    });
    const primary = { Id: 'primary', Type: 'Movie' };
    const selected = { Id: 'part2', Type: 'Movie', UserData: { PlaybackPositionTicks: 5000 } };
    await playQueue.init(selected, null, null, null, {
        rootId: primary.Id,
        primary,
        items: [{ Id: 'part2', Type: 'Movie' }, { Id: 'part3', Type: 'Movie' }]
    });
    await playQueue.pendingAdditionalParts;
    assert.equal(fetch.mock.callCount(), 0);
    assert.deepStrictEqual(playQueue.getQueue().map((item) => item.Id), ['primary', 'part2', 'part3']);
    assert.strictEqual(playQueue.getCurrentItem(), selected);
    assert.equal(playQueue.peekNext().Id, 'part3');
});

test('PlayQueue: additional parts from a replaced movie queue are discarded', async (t) => {
    const parts = deferred();
    t.mock.method(api, 'getAdditionalParts', () => parts.promise);
    await playQueue.init({ Id: 'part1', Type: 'Movie' });
    const pending = playQueue.pendingAdditionalParts;
    playQueue.setQueue([{ Id: 'replacement', Type: 'Movie' }]);
    parts.resolve({ Items: [{ Id: 'part2', Type: 'Movie' }] });
    await pending;
    assert.equal(playQueue.pendingAdditionalParts, null);
    assert.deepStrictEqual(playQueue.getQueue().map((item) => item.Id), ['replacement']);
});

test('PlayQueue: a server ignoring AdjacentTo falls back to the series window', async (t) => {
    const server = stalledEpisodes(t);
    const init = playQueue.init({ ...episodes[2] });
    await flush();
    await server.answerAll();
    await server.answerAll();
    await init;
    assert.strictEqual(playQueue.getQueue().length, 16);
    assert.strictEqual(playQueue.getCurrentItem().Id, 'ep3');
});

test('Sequential series starts immediately, slides across seasons and expands only on demand', async (t) => {
    const first = deferred();
    const calls = [];
    const series = episodes.map((e, i) => ({ ...e, ParentIndexNumber: i < 5 ? 1 : 2 }));
    t.mock.method(api, 'getEpisodes', async (_, params) => {
        calls.push(params);
        if (calls.length === 1) return first.promise;
        if (params.AdjacentTo) {
            const i = series.findIndex((e) => e.Id === params.AdjacentTo);
            return { Items: series.slice(Math.max(0, i - 1), i + 2).map((e) => ({ ...e })) };
        }
        return { Items: series.map((e) => ({ ...e })) };
    });
    const current = { ...series[4] };
    await playQueue.init(current);
    assert.deepEqual(playQueue.getQueue(), [current]);
    assert.equal(calls[0].AdjacentTo, current.Id);
    assert.equal(calls[0].Limit, 3);
    assert.equal(calls[0].SeasonId, undefined);
    first.resolve({ Items: series.slice(3, 6) });
    await playQueue.pendingNeighbours;
    const ids = () => playQueue.getQueue().map((e) => e.Id);
    assert.deepEqual(ids(), ['ep4', 'ep5', 'ep6']);
    assert.equal(playQueue.peekNext().ParentIndexNumber, 2);
    assert.equal(calls.length, 1);
    const next = playQueue.advance();
    await playQueue.pendingNeighbours;
    assert.deepEqual(ids(), ['ep5', 'ep6', 'ep7']);
    assert.equal(playQueue.goBack(), current);
    await playQueue.pendingNeighbours;
    assert.equal(playQueue.peekNext(), next);
    assert.deepEqual(calls.map((p) => p.AdjacentTo), ['ep5', 'ep6', 'ep5']);
    const expansion = playQueue.loadEpisodeWindow();
    assert.equal(playQueue.loadEpisodeWindow(), expansion);
    await expansion;
    assert.equal(calls.length, 5);
    assert.equal(playQueue.getCurrentItem(), current);
    assert.deepEqual(ids(), series.map((e) => e.Id));
});

async function skipWatched(t) {
    const { PlayerSettings } = await import('../src/utils/PlayerSettings.js');
    PlayerSettings.set('enableRewatchingInNextUp', false);
    t.after(() => PlayerSettings.reset('enableRewatchingInNextUp'));
}

function adjacent(items, id) {
    const index = items.findIndex((item) => item.Id === id);
    assert.ok(index >= 0);
    return { Items: items.slice(Math.max(0, index - 1), index + 2) };
}

test('Disabled rewatching skips watched neighbours; playlists retain their explicit order', async (t) => {
    await skipWatched(t);
    const items = episodes.slice(0, 4).map((e, i) => ({ ...e, UserData: { Played: i === 1 } }));
    const requests = [];
    t.mock.method(api, 'getEpisodes', async (_, params) => {
        requests.push(params.AdjacentTo);
        return adjacent(items, params.AdjacentTo);
    });
    t.mock.method(api, 'getPlaylistItems', async () => ({ Items: [items[2], items[0], items[1]] }));
    await playQueue.init(items[0]);
    await playQueue.pendingNeighbours;
    assert.equal(playQueue.peekNext().Id, 'ep3');
    assert.equal(playQueue.hasPrevious(), false);
    await playQueue.init(items[0], 'playlist', 'list');
    assert.equal(playQueue.peekPrevious().Id, 'ep3');
    assert.equal(playQueue.peekNext().Id, 'ep2');
    assert.deepEqual(requests, ['ep1', 'ep2']);
});

test('A watched anchor starts before lookup and keeps Jellyfin ordering across specials and seasons', async (t) => {
    await skipWatched(t);
    const first = deferred();
    const ids = ['special', 's1e8', 's1e9', 's1e10', 's2e1', 's2e2'];
    const items = ids.map((Id, i) => ({ ...episodes[i], Id, UserData: { Played: i > 0 && i < 5 } }));
    const calls = [];
    t.mock.method(api, 'getEpisodes', async (_, params) => {
        calls.push(params.AdjacentTo);
        if (calls.length === 1) return first.promise;
        return adjacent(items, params.AdjacentTo);
    });
    await playQueue.init(items[2]);
    assert.equal(playQueue.getCurrentItem(), items[2]);
    assert.deepEqual(calls, ['s1e9']);
    first.resolve(adjacent(items, 's1e9'));
    await playQueue.pendingNeighbours;
    assert.deepEqual(playQueue.getQueue().map((i) => i.Id), ['special', 's1e9', 's2e2']);
    assert.deepEqual(calls, ['s1e9', 's1e8', 's1e10', 's2e1']);
});

test('Long watched runs use one background manifest and hydrate only the two missing neighbours', async (t) => {
    await skipWatched(t);
    const items = episodes.slice(0, 9).map((e, i) => ({ ...e, UserData: { Played: i > 0 && i < 8 } }));
    const manifest = deferred();
    const calls = [];
    t.mock.method(api, 'getEpisodes', async (_, params) => {
        calls.push(params.AdjacentTo);
        return params.AdjacentTo ? adjacent(items, params.AdjacentTo) : manifest.promise;
    });
    const batches = [];
    t.mock.method(api, 'getItems', async (params) => {
        batches.push(params.Ids);
        return { Items: [items[8], items[0]] };
    });
    await playQueue.init(items[4]);
    await flush();
    assert.equal(playQueue.getCurrentItem(), items[4]);
    assert.deepEqual(calls, ['ep5', 'ep4', 'ep6', 'ep3', 'ep7', undefined]);
    manifest.resolve({ Items: items });
    await playQueue.pendingNeighbours;
    assert.deepEqual(batches, ['ep1,ep9']);
    assert.deepEqual(playQueue.getQueue().map((i) => i.Id), ['ep1', 'ep5', 'ep9']);
});

test('An available next episode can advance while a previous lookup is stalled', async (t) => {
    await skipWatched(t);
    const items = episodes.slice(0, 5).map((e, i) => ({ ...e, UserData: { Played: i === 1 } }));
    const behind = deferred();
    t.mock.method(api, 'getEpisodes', async (_, { AdjacentTo: id }) =>
        id === 'ep2' ? behind.promise : adjacent(items, id)
    );
    await playQueue.init(items[2]);
    await flush();
    assert.equal(playQueue.advance(), items[3]);
    await playQueue.pendingNeighbours;
    behind.resolve(adjacent(items, 'ep2'));
    await flush();
    assert.deepEqual(playQueue.getQueue().map((i) => i.Id), ['ep3', 'ep4', 'ep5']);
});

test('Opening the menu during adjacency preserves a queue jump and ignores a late response', async (t) => {
    const lookup = deferred();
    const window = deferred();
    t.mock.method(api, 'getEpisodes', async (_, params) => {
        if (params.AdjacentTo) return lookup.promise;
        if (params.StartIndex !== undefined) return window.promise;
        return { Items: episodes };
    });
    await playQueue.init({ ...episodes[4] });
    const expansion = playQueue.loadEpisodeWindow();
    lookup.resolve({ Items: episodes.slice(3, 6) });
    await flush();
    const snapshot = playQueue.getQueue();
    playQueue.selectQueueItem(snapshot, 2);
    window.resolve({ Items: episodes.map((e) => ({ ...e })) });
    await expansion;
    await flush();
    assert.equal(playQueue.getCurrentItem(), snapshot[2]);
    assert.equal(playQueue.getCurrentIndex(), 5);
    assert.equal(playQueue.getQueue().length, episodes.length);
});

test('Forward manifest fallback does not wait for a stalled backward walk', async (t) => {
    await skipWatched(t);
    const items = episodes.slice(0, 6).map((e, i) => ({ ...e, UserData: { Played: i < 5 } }));
    const behind = deferred();
    t.mock.method(api, 'getEpisodes', async (_, { AdjacentTo: id }) => {
        if (id === 'ep1') return behind.promise;
        return id ? adjacent(items, id) : { Items: items };
    });
    t.mock.method(api, 'getItems', async () => ({ Items: [items[5]] }));
    await playQueue.init(items[1]);
    await flush();
    assert.equal(playQueue.peekNext()?.Id, 'ep6');
    behind.resolve(adjacent(items, 'ep1'));
    await flush();
    assert.deepEqual(playQueue.getQueue().map((e) => e.Id), ['ep2', 'ep6']);
});
