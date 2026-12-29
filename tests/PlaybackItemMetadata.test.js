import assert from 'node:assert/strict';
import test from 'node:test';
import {
    backfillPlaybackItem,
    canReusePlaybackItem,
    copyPlaybackItem,
    hasKnownEmptyChapters,
    recordItemMetadata
} from '../src/api/ItemMetadata.js';

globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { ApiClient } = await import('../src/api/ApiClient.js');

function movie() {
    return {
        Id: 'movie',
        Type: 'Movie',
        RunTimeTicks: 72000000000,
        UserData: { PlaybackPositionTicks: 0 },
        MediaSources: [{ Id: 'version', MediaStreams: [] }],
        Chapters: [],
        Trickplay: { version: {} }
    };
}

test('Single-item metadata is matched to its original item, version, account and age', async () => {
    const api = new ApiClient();
    api.get = async (_path, _params, options) => {
        assert.equal(options.cache, 'no-store');
        assert.match(options.headers['Cache-Control'], /no-cache/);
        return movie();
    };
    const full = await api.getItem('movie');
    const scope = api.itemMetadataScope;
    assert.equal(canReusePlaybackItem(full, 'movie', scope, 'version'), true);
    assert.equal(canReusePlaybackItem(full, 'movie', scope, 'other-version'), false);
    assert.equal(canReusePlaybackItem(movie(), 'movie', scope), false);
    const itemForAnotherUser = await api.getItem('movie', { userId: 'another-user' });
    assert.equal(canReusePlaybackItem(itemForAnotherUser, 'movie', scope), false);
    assert.equal(canReusePlaybackItem(
        recordItemMetadata(movie(), scope, Date.now() - 180001), 'movie', scope
    ), false);
    assert.equal(canReusePlaybackItem({ ...full, Id: 'different' }, 'different', scope), false);

    api.setAuth('another-token', 'another-user');
    assert.equal(canReusePlaybackItem(full, 'movie', api.itemMetadataScope), false);
});

test('Subtitle mutations and server switches invalidate fetched metadata and in-flight responses', async () => {
    const api = new ApiClient();
    let respond;
    api.get = () => new Promise((resolve) => (respond = resolve));
    api.post = async () => null;
    api.delete = async () => null;

    const oldRequest = api.getItem('movie');
    await api.downloadSubtitle('movie', 'subtitle');
    respond(movie());
    assert.equal(canReusePlaybackItem(await oldRequest, 'movie', api.itemMetadataScope), false);

    const beforeDelete = recordItemMetadata(movie(), api.itemMetadataScope, Date.now());
    await api.deleteSubtitle('movie', 1);
    assert.equal(canReusePlaybackItem(beforeDelete, 'movie', api.itemMetadataScope), false);
    assert.equal(hasKnownEmptyChapters(beforeDelete, api.itemMetadataScope), false);

    const beforeServerSwitch = recordItemMetadata(movie(), api.itemMetadataScope, Date.now());
    api.setServer('http://another-server');
    assert.equal(canReusePlaybackItem(beforeServerSwitch, 'movie', api.itemMetadataScope), false);
});

test('Merge adds missing playback fields without marking a queue DTO as a complete item', () => {
    const scope = {};
    const partial = { Id: 'movie', Name: 'Queue title', RunTimeTicks: 22, Chapters: [] };
    const full = recordItemMetadata(movie(), scope, Date.now());
    assert.equal(hasKnownEmptyChapters(partial, scope), false);

    backfillPlaybackItem(partial, full);

    assert.equal(partial.Name, 'Queue title');
    assert.equal(partial.RunTimeTicks, 22);
    assert.deepEqual(partial.MediaSources, full.MediaSources);
    assert.deepEqual(partial.Trickplay, full.Trickplay);
    assert.equal(canReusePlaybackItem(partial, 'movie', scope), false);
    assert.equal(hasKnownEmptyChapters(partial, scope), true);
    assert.equal(hasKnownEmptyChapters(copyPlaybackItem(full), scope), true);
    full.Chapters = null;
    assert.equal(hasKnownEmptyChapters(full, scope), false);
});

test('Intro responses preserve explicit empty chapters without hiding unknown chapter lists', async () => {
    const api = new ApiClient();
    api.get = async () => ({
        Items: [movie(), { Id: 'unknown-chapters' }]
    });
    const { Items: [full, partial] } = await api.getIntros('main-item');
    assert.equal(hasKnownEmptyChapters({ ...full }, api.itemMetadataScope), true);
    assert.equal(hasKnownEmptyChapters(partial, api.itemMetadataScope), false);
});
