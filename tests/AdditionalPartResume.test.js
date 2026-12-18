import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/pages/DetailsPage.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// Exercise the actual DetailsPage methods without initializing the TV DOM.
function method(name, start, end, deps) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from, name);
    const code = source.slice(from, to);
    return new Function(...Object.keys(deps), 'return ({' + code + '}).' + name)(...Object.values(deps));
}

function setup(parts, snapshots = {}) {
    const emitted = [];
    const log = { info() {}, warn() {}, error() {} };
    const api = { getAdditionalParts: async () => ({ Items: parts.slice(1) }) };
    const page = {
        _item: parts[0], _itemId: parts[0].Id,
        _selectedMediaSourceId: 'part1-source', _selectedAudioIndex: 4, _selectedSubtitleIndex: 8,
        _isGame: () => false, _backdropUrl: 'cached',
        $: () => ({ classList: { remove() {} } }),
        _renderVirtualRow(config) { this.row = config; }
    };
    page._reconcileItemWithLastStopped = method('_reconcileItemWithLastStopped',
        '    _reconcileItemWithLastStopped(item) {', '    async _loadDetails()', {
            state: { get: (key) => snapshots[key] }
        });
    page._loadAdditionalParts = method('_loadAdditionalParts',
        '    async _loadAdditionalParts() {', '    /**\n     * Render the Additional Parts row', { log, api });
    page._renderAdditionalParts = method('_renderAdditionalParts',
        '    _renderAdditionalParts(parts) {', '    async _loadItemCollections()', { log });
    page._play = method('_play',
        '    async _play({ resume = false', '    /**\n     * ========================================================================\n     * Shuffled Playback Entry Point', {
            log, api, platformInfo: { isWebOS: false },
            imageService: { getParams: () => ({}) }, BackdropManager: {},
            eventBus: { emit: (event, payload) => emitted.push({ event, ...payload }) }
        });
    return { page, emitted };
}

const part = (Id, ticks, Type = 'Movie') => ({
    Id, Type, Name: Id, UserData: { PlaybackPositionTicks: ticks }
});

test('each movie part resumes from its own exact saved position and track defaults', async () => {
    const parts = [part('one', 1110000000), part('two', 2220000000), part('three', 3330000000)];
    const { page, emitted } = setup(parts);
    await page._loadAdditionalParts();
    for (const item of parts.slice(1)) {
        page.row.onClick({ dataset: { itemId: item.Id } });
        const e = emitted.at(-1);
        assert.equal(e.event, 'player:play');
        assert.equal(e.item.Id, item.Id);
        assert.equal(e.resume, true);
        assert.equal(e.startPositionTicks, item.UserData.PlaybackPositionTicks);
        assert.equal(e.mediaSourceId, null);
        assert.equal(e.audioStreamIndex, null);
        assert.equal(e.subtitleStreamIndex, null);
    }
    page.row.onClick({ dataset: { id: 'one' } });
    assert.equal(emitted.at(-1).startPositionTicks, 1110000000);
    assert.equal(emitted.at(-1).mediaSourceId, 'part1-source');
    assert.equal(emitted.at(-1).audioStreamIndex, 4);
});

test('new or invalid-progress parts start at zero; unknown card does not start another file', async () => {
    const parts = [part('one', 123), part('two', 0), part('three', 'invalid')];
    const { page, emitted } = setup(parts);
    await page._loadAdditionalParts();
    for (const id of ['two', 'three']) {
        page.row.onClick({ dataset: { itemId: id } });
        assert.equal(emitted.at(-1).item.Id, id);
        assert.equal(emitted.at(-1).resume, false);
        assert.equal(emitted.at(-1).startPositionTicks, null);
    }
    page.row.onClick({ dataset: { itemId: 'missing' } });
    assert.equal(emitted.length, 2);
});

test('recent item-local stop is reflected in card and playback, completion clears it', async () => {
    const snapshots = {
        'playback:lastStopped:two': { timestamp: Date.now(), positionTicks: 987000000, isNearComplete: false },
        'playback:lastStopped:three': { timestamp: Date.now(), positionTicks: 100, isNearComplete: true }
    };
    const { page, emitted } = setup([part('one', 14), part('two', 0), part('three', 123)], snapshots);
    await page._loadAdditionalParts();
    assert.equal(page.row.items[1].UserData.PlaybackPositionTicks, 987000000);
    assert.equal(page.row.items[2].UserData.PlaybackPositionTicks, 0);
    page.row.onClick({ dataset: { itemId: 'two' } });
    page.row.onClick({ dataset: { itemId: 'three' } });
    assert.equal(emitted[0].startPositionTicks, 987000000);
    assert.equal(emitted[1].resume, false);
});

test('normal movie start-over, ghost mode and episode resume retain their original behavior', async () => {
    const { page, emitted } = setup([part('movie', 123000000)]);
    await page._play();
    assert.equal(emitted.at(-1).resume, false);
    assert.equal(emitted.at(-1).startPositionTicks, null);
    await page._play({ resume: true, ghostMode: true });
    assert.equal(emitted.at(-1).resume, false);
    assert.equal(emitted.at(-1).startPositionTicks, null);
    page._item = part('episode', 666000000, 'Episode');
    await page._play({ resume: true });
    assert.equal(emitted.at(-1).item.Id, 'episode');
    assert.equal(emitted.at(-1).startPositionTicks, 666000000);
    assert.equal(emitted.at(-1).mediaSourceId, 'part1-source');
});
