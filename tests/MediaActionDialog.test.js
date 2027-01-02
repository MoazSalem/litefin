import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function setup(overrides = {}, admin = false) {
    const calls = [];
    const messages = [];
    const item = {
        Id: 'movie',
        Type: 'Movie',
        MediaType: 'Video',
        Name: 'A Movie',
        UserData: { PlaybackPositionTicks: 1230000000 },
        MediaSources: [{ Id: 'a' }, { Id: 'b' }],
        ...overrides
    };
    const api = {
        getItem: async () => item,
        getItems: async () => ({ Items: [] }),
        getItemCollections: async () => ({ Items: [] }),
        markPlayed: async (id) => calls.push(['watched', id]),
        unmarkPlayed: async (id) => calls.push(['unwatched', id]),
        delete: async (path) => calls.push(['delete', path]),
        clearEtagCache() {}
    };
    const context = vm.createContext({
        api,
        window: {},
        escapeHtml: (label) => label,
        focusManager: {
            getFocused: () => null,
            invalidateCache() {},
            focusElement: (element) => {
                dialog.focused = element;
            }
        },
        logger: { create: () => ({ info() {}, error: assert.fail }) },
        state: { get() {}, getAll: () => ({}), delete() {} },
        storage: { getItem() {} },
        getPreferredMediaSource() {},
        i18n: { t: (key, args) => args?.[0] || key },
        toast: { show: (message) => messages.push(message) },
        seerr: { isAvailable: async () => false },
        PlayerSettings: { get() {} },
        eventBus: { emit: (name, data) => calls.push([name, data]) },
        BackdropManager: { getBackdropUrl() {} },
        imageService: { getParams: () => ({}) },
        Component: class {
            destroy() {
                this.el = null;
            }
        }
    });
    for (const name of [
        'core/MediaActions',
        'core/MediaPlayback',
        'core/TargetMembership',
        'components/MediaActionDialog'
    ]) {
        const source = readFileSync(new URL('../src/' + name + '.js', import.meta.url), 'utf8')
            .replace(/^import [^;]+;/gm, '')
            .replace(/^export (default )?/gm, '')
            .replace('const log =', 'var log =');
        vm.runInContext(source, context);
    }
    const Dialog = vm.runInContext('MediaActionDialog', context);
    const dialog = new Dialog({}, item, {
        user: { Policy: { IsAdministrator: admin } },
        onUserData: (changed) => calls.push(['patch', changed.UserData]),
        onDelete: (id) => calls.push(['refresh', id])
    });
    dialog.el = { contains: () => true };
    dialog.$ = (selector) => (selector.startsWith('[data-id=') ? selector : {});
    dialog._list();
    const ids = () => Array.from(dialog._visible, (opt) => opt.id);
    return { dialog, ids, calls, messages, api };
}

test('Home groups permitted management actions after loading item permissions', async () => {
    const { dialog, ids } = setup({ Type: 'Episode', SeriesId: 's', SeasonId: 'season', CanDelete: true });
    assert.equal(dialog._visible[0].label, '2:03');
    assert.ok(ids().includes('go-to-season') && ids().includes('go-to-series'));
    assert.ok(!ids().includes('manage'));
    await dialog._load();
    for (const id of ['resume', 'play', 'reset', 'ghost', 'select-version', 'media-info', 'manage']) {
        assert.ok(ids().includes(id), id);
    }
    for (const id of [
        'shuffle',
        'add-to-playlist',
        'delete',
        'edit-subtitles',
        'refresh',
        'edit-images',
        'add-to-collection',
        'more',
        'audio',
        'subtitle'
    ]) {
        assert.ok(!ids().includes(id), id);
    }
    await dialog._choose('manage');
    assert.deepEqual(ids(), ['add-to-playlist', 'delete']);
    await dialog._choose('delete');
    assert.deepEqual(ids(), ['confirm-delete']);
    assert.equal(dialog.focused, '[data-id="cancel"]');
    await dialog._choose('cancel');
    assert.equal(dialog.focused, '[data-id="delete"]');
    assert.deepEqual(ids(), ['add-to-playlist', 'delete']);
    dialog._back();
    assert.equal(dialog.focused, '[data-id="manage"]');
});

test('Details and Home keep subtitle editing outside Manage and require explicit delete permission', async () => {
    const { dialog, ids } = setup({ Type: 'Series', UserData: {} }, true);
    await dialog._load();
    assert.ok(ids().includes('shuffle'));
    assert.ok(!ids().includes('resume'));
    const managed = ['refresh', 'identify', 'edit-images', 'add-to-playlist', 'add-to-collection'];
    for (const details of [false, true]) {
        dialog._options.details = details;
        dialog._list();
        assert.equal(ids().includes('play'), !details);
        assert.ok(ids().includes('edit-subtitles') && ids().includes('manage'));
        assert.ok(!ids().some((id) => managed.includes(id) || id === 'delete'));
        await dialog._choose('manage');
        assert.deepEqual(ids(), managed);
        await dialog._choose('refresh');
        assert.deepEqual(ids(), ['scan', 'missing', 'all']);
        dialog._back();
        assert.deepEqual(ids(), managed);
        assert.equal(dialog.focused, '[data-id="refresh"]');
        dialog._back();
    }
});

test('Manage is hidden when there are no permitted management actions', async () => {
    const { dialog, ids } = setup({ Type: 'Folder', MediaType: undefined });
    await dialog._load();
    assert.ok(!ids().includes('manage'));
});

test('non-admin subtitle permission keeps the editor on the main menu', async () => {
    const { dialog, ids } = setup();
    dialog._currentUser.Policy.EnableSubtitleManagement = true;
    await dialog._load();
    assert.ok(ids().includes('edit-subtitles'));
    await dialog._choose('manage');
    assert.deepEqual(ids(), ['add-to-playlist']);
});

test('playlist removal requires edit access and removes matching entry IDs after confirmation', async () => {
    const { dialog, api, calls, messages, ids } = setup();
    api.getItems = async () => ({
        Items: [
            { Id: 'editable', Name: 'Editable' },
            { Id: 'read-only', Name: 'Read only' },
            { Id: 'empty', Name: 'Unrelated' },
            { Id: 'private', Name: 'Private' }
        ]
    });
    api.getPlaylistUser = async (id) => {
        if (id === 'private') throw Object.assign(new Error('Forbidden'), { status: 403 });
        return { CanEdit: id !== 'read-only' };
    };
    api.getPlaylistItems = async (id) => {
        assert.ok(['editable', 'empty'].includes(id));
        return {
            Items:
                id === 'editable'
                    ? [
                          { Id: 'movie', PlaylistItemId: 'first' },
                          { Id: 'other', PlaylistItemId: 'unrelated' },
                          { Id: 'movie', PlaylistItemId: 'second' }
                      ]
                    : [{ Id: 'other', PlaylistItemId: 'third' }]
        };
    };
    api.removeFromPlaylist = async (id, entries) => calls.push([id, ...entries]);
    await dialog._load();
    await dialog._choose('manage');
    await dialog._choose('remove-from-playlist');
    assert.deepEqual(
        Array.from(dialog._visible, (action) => action.label),
        ['Editable']
    );
    await dialog._choose('removal-target-0');
    assert.deepEqual(ids(), ['confirm-removal']);
    assert.equal(dialog._visible[0].label, 2);
    assert.deepEqual(calls, []);
    await dialog._choose('cancel');
    assert.equal(dialog.focused, '[data-id="removal-target-0"]');
    await dialog._choose('removal-target-0');
    await dialog._choose('confirm-removal');
    assert.deepEqual(calls, [['editable', 'first', 'second']]);
    assert.deepEqual(messages, ['ItemRemovedFromPlaylist']);
});

test('collection removal respects delegated permission and checks direct membership on older servers', async () => {
    const { dialog, api, calls, messages, ids } = setup();
    dialog._currentUser.Policy.EnableCollectionManagement = true;
    api.getItemCollections = async () => {
        throw Object.assign(new Error('Not found'), { status: 404 });
    };
    api.getItems = async ({ ParentId, Recursive, IncludeItemTypes }) => {
        if (IncludeItemTypes === 'Playlist') return { Items: [] };
        if (!ParentId) {
            assert.equal(IncludeItemTypes, 'BoxSet');
            return {
                Items: [
                    { Id: 'member', Name: 'Included In' },
                    { Id: 'other', Name: 'Other' }
                ]
            };
        }
        assert.equal(Recursive, false);
        return { Items: ParentId === 'member' ? [{ Id: 'movie' }] : [] };
    };
    api.removeFromCollection = async (id, itemId) => calls.push([id, itemId]);
    dialog._options.onMembershipRemoved = (id, kind) => calls.push([id, kind]);
    await dialog._load();
    await dialog._choose('manage');
    assert.ok(ids().includes('remove-from-collection'));
    await dialog._choose('remove-from-collection');
    assert.deepEqual(
        Array.from(dialog._visible, (action) => action.label),
        ['Included In']
    );
    await dialog._choose('removal-target-0');
    await dialog._choose('confirm-removal');
    assert.deepEqual(calls, [
        ['member', 'movie'],
        ['movie', 'collection']
    ]);
    assert.deepEqual(messages, ['ItemRemovedFromCollection']);
});

test('an administrator sees collection removal for a collection member and no unrelated playlist action', async () => {
    const { dialog, api, ids } = setup({}, true);
    dialog._currentUser.Policy.EnableCollectionManagement = false;
    api.getItemCollections = async () => ({ Items: [{ Id: 'member', Name: 'Included In' }] });
    api.getItems = async () => ({ Items: [{ Id: 'playlist', Name: 'Editable' }] });
    api.getPlaylistUser = async () => ({ CanEdit: true });
    api.getPlaylistItems = async () => ({ Items: [{ Id: 'other', PlaylistItemId: 'entry' }] });
    await dialog._load();
    await dialog._choose('manage');
    assert.ok(ids().includes('remove-from-collection'));
    assert.ok(!ids().includes('remove-from-playlist'));
});

test('leaving Manage while memberships are loading keeps focus on the main menu', async () => {
    const { dialog, api, ids } = setup({}, true);
    let complete;
    api.getItemCollections = () =>
        new Promise((resolve) => {
            complete = resolve;
        });
    await dialog._load();
    const request = dialog._choose('manage');
    assert.ok(ids().includes('add-to-collection'));
    assert.ok(!ids().includes('remove-from-collection'));
    dialog._back();
    complete({ Items: [{ Id: 'member', Name: 'Included In' }] });
    await request;
    assert.ok(ids().includes('manage'));
    assert.ok(!ids().includes('remove-from-collection'));
    assert.equal(dialog.focused, '[data-id="manage"]');
});

test('Home resume, restart and ghost mode launch with the correct return route and position', async () => {
    for (const id of ['resume', 'play', 'ghost']) {
        const { dialog, calls } = setup();
        await dialog._choose(id);
        const [[event, request]] = calls;
        assert.equal(event, 'player:play');
        assert.equal(request.fromBrowse, true);
        assert.equal(request.ghostMode, id === 'ghost');
        assert.equal(request.startPositionTicks, id === 'resume' ? 1230000000 : null);
    }
});

test('reset uses the shared unwatch endpoint once, clears progress and patches Home', async () => {
    const { dialog, calls } = setup();
    await Promise.all([dialog._choose('reset'), dialog._choose('reset')]);
    assert.deepEqual(
        calls.map((c) => c[0]),
        ['unwatched', 'item:userDataChanged', 'patch']
    );
    assert.equal(calls[2][1].PlaybackPositionTicks, 0);
    assert.equal(calls[2][1].Played, false);
});

test('late metadata cannot reopen a dismissed menu or grant missing delete permission', async () => {
    const { dialog, api, ids } = setup({ CanDelete: true }, true);
    api.getItem = async () => ({ Id: 'movie' });
    await dialog._load();
    await dialog._choose('manage');
    assert.ok(!ids().includes('delete'));
    const pending = setup().dialog;
    const request = pending._load();
    pending.destroy();
    await request;
    assert.equal(pending._loaded, false);
});

test('Seerr cards expose local actions only after matching both media type and provider ID', async () => {
    const { dialog, ids, api, calls } = setup({ Id: 'tmdb-tv-42', Type: 'Series', _mediaType: 'tv', _tmdbId: 42 });
    assert.deepEqual(ids(), ['seerr-details']);
    dialog._watchlisted = false;
    const candidates = [
        { Id: 'unrelated', Type: 'Series', ProviderIds: { Tmdb: '99' } },
        { Id: 'wrong-type', Type: 'Movie', ProviderIds: { Tmdb: '42' } }
    ];
    api.getItems = async () => ({ Items: candidates });
    api.getItem = async (id) => {
        calls.push(id);
        return { Id: id, Type: 'Series' };
    };
    dialog._list();
    await dialog._load();
    assert.deepEqual(calls, []);
    assert.deepEqual(ids(), ['seerr-details', 'watchlist']);
    candidates.push({ Id: 'local', Type: 'Series', ProviderIds: { Tmdb: '42' } });
    await dialog._load();
    assert.deepEqual(calls, ['local']);
    assert.ok(ids().includes('play') && ids().includes('watchlist'));
    await dialog._choose('watched');
    assert.deepEqual(calls[1], ['watched', 'local']);
});

test('search hints wait for user data before offering toggles', async () => {
    const { dialog, ids, api } = setup({ UserData: undefined });
    assert.ok(!ids().includes('favorite') && !ids().includes('watched'));
    api.getItem = async () => ({ Id: 'movie', UserData: { Played: true, IsFavorite: true } });
    await dialog._load();
    assert.equal(dialog._visible.find((action) => action.id === 'watched').label, 'MarkUnwatched');
    assert.equal(dialog._visible.find((action) => action.id === 'favorite').label, 'RemoveFromFavorites');
});

test('window capture suppresses native card menus when rows move or have no available actions', async () => {
    const source = readFileSync(new URL('../src/ui/MediaCardActions.js', import.meta.url), 'utf8')
        .replace(/^import [^;]+;/gm, '')
        .replace(/^export /gm, '');
    const { bindMediaActions, bindMediaCardContextMenu } = vm.runInNewContext(
        `${source}\n({ bindMediaActions, bindMediaCardContextMenu })`,
        { logger: { create: () => ({}) }, window: {} }
    );
    const listeners = new Map();
    const pageListeners = new Map();
    bindMediaCardContextMenu({
        addEventListener(type, listener, capture) {
            if (type === 'mousedown' || type === 'contextmenu') assert.equal(capture, true);
            listeners.set(type, listener);
        }
    });
    let opened = 0;
    const root = {
        setAttribute() {},
        addEventListener: (type, listener) => pageListeners.set(type, listener)
    };
    const page = {
        el: root,
        _subscriptions: [],
        get _actionDialog() {
            opened++;
            return { el: {} };
        }
    };
    bindMediaActions(page, { groups: () => [[{ Id: 'movie', Type: 'Movie' }]] });

    const card = {
        isConnected: true,
        dataset: { itemId: 'movie' },
        closest: (selector) => (selector === '[data-media-actions]' ? root : null)
    };
    const outside = { closest: () => null };
    const cardChild = { closest: () => card };
    const unboundCard = { closest: () => ({ isConnected: true, closest: () => null }) };
    const dispatch = async (type, target, x = 20) => {
        const event = new Event(type, { cancelable: true });
        Object.defineProperties(event, {
            target: { value: target },
            button: { value: 2 },
            clientX: { value: x },
            clientY: { value: 30 }
        });
        await (listeners.get(type) || pageListeners.get(type))(event);
        return event.defaultPrevented;
    };

    assert.equal(await dispatch('contextmenu', unboundCard), true);
    assert.equal(await dispatch('contextmenu', outside), false);

    await dispatch('mousedown', cardChild);
    assert.equal(await dispatch('contextmenu', outside), true);
    assert.equal(opened, 1);

    await dispatch('mousedown', cardChild);
    card.dataset.itemId = 'recycled';
    assert.equal(await dispatch('contextmenu', outside), true);
    assert.equal(opened, 1);
    assert.equal(await dispatch('card:longpress', cardChild), false);

    await dispatch('mousedown', cardChild);
    assert.equal(await dispatch('contextmenu', outside, 100), false);
});
