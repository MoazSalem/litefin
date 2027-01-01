import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { watchItemChanges, hasMetadataChanges, prepareCardUpdates } from '../src/pages/browse/shared/ItemChanges.js';
import { linkBrowseRows } from '../src/pages/browse/shared/BrowseRow.js';
import { cardRoute } from '../src/pages/shared/CardRoute.js';
import { setupLibrary } from './helpers/setupLibrary.js';

test('suspended pages own independent item buffers and detach before refresh', () => {
    const bus = new EventEmitter();
    const first = watchItemChanges(bus);
    bus.emit('item:userDataChanged', { itemId: 'e', seriesId: 's', userData: { Played: false } });
    const second = watchItemChanges(bus);
    bus.emit('item:userDataChanged', { itemId: 'e', userData: { IsFavorite: true } });
    bus.emit('item:metadataChanged', { itemId: 'e', seasonId: 'season', imagesChanged: true });
    const snapshot = first();
    bus.emit('item:metadataChanged', { scope: 'all' });
    const later = second();
    assert.deepEqual(bus.eventNames(), []);
    assert.equal(snapshot.metadataAll, false);
    assert.equal(later.metadataAll, true);
    assert.equal(snapshot.imagesChanged, true);
    assert.equal(hasMetadataChanges([{ SeasonId: 'season' }], snapshot.metadataIds), true);
    assert.equal(hasMetadataChanges([{ Id: 'other' }], snapshot.metadataIds), false);
    assert.deepEqual(later.userDataChanges.get('e').userData, { IsFavorite: true });
    const item = { Id: 'e', UserData: { PlayCount: 1 } };
    const updates = prepareCardUpdates(snapshot.userDataChanges, {});
    assert.equal(updates.patch([item], null).patched, true);
    assert.deepEqual(item.UserData, { Played: false, IsFavorite: true, PlayCount: 1 });
    assert.equal(updates.patch([{ Id: 's' }], null).needsReload, true);
});

test('Library patches every mounted copy and reloads only for affected metadata', () => {
    const eventBus = new EventEmitter();
    const cards = [];
    const { page } = setupLibrary('movies', {
        eventBus,
        CardRenderer: { clearCache() {}, patchCardUserData: (card) => cards.push(card) }
    });
    let loads = 0;
    page._loadItems = async () => loads++;
    page._cancelFastScroll = () => {};
    page.state.items = [{ Id: 'episode', SeriesId: 'series' }];
    page.$('#library-grid').querySelectorAll = () => ['first', 'second'];
    page.onSuspend();
    eventBus.emit('item:userDataChanged', { itemId: 'episode', userData: { IsFavorite: true } });
    page.onResume();
    assert.deepEqual(cards, ['first', 'second']);
    assert.equal(loads, 0);
    page.onSuspend();
    eventBus.emit('item:metadataChanged', { itemId: 'series' });
    page.onResume();
    assert.equal(loads, 1);
    assert.deepEqual(eventBus.eventNames(), []);
});

test('relinking replaces a load boundary with its newly mounted neighbor', () => {
    const configs = { rowA: {}, rowB: {}, rowC: {} };
    const manager = { getSectionConfig: (name) => configs[name] };
    let loads = 0;
    linkBrowseRows(manager, 'row', ['A', 'B'], () => loads++);
    assert.equal(configs.rowB.leaveDown(), false);
    assert.equal(loads, 1);
    linkBrowseRows(manager, 'row', ['A', 'B', 'C']);
    assert.equal(configs.rowB.leaveDown, 'rowC');
    assert.equal(configs.rowC.leaveUp, 'rowB');
    assert.equal(configs.rowC.leaveDown, null);
});

test('Jellyfin cards distinguish people and artists from ordinary details', () => {
    for (const type of ['Person', 'Artist', 'MusicArtist', 'AlbumArtist']) {
        assert.equal(cardRoute({ type, itemId: 'id' }), '/person/id');
    }
    assert.equal(cardRoute({ type: 'MusicAlbum', itemId: 'id' }), '/details/id');
});
