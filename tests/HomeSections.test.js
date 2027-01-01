import { cardRoute, isPersonType } from '../src/pages/shared/CardRoute.js';
import { watchItemChanges, hasMetadataChanges, prepareCardUpdates } from '../src/pages/browse/shared/ItemChanges.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { composePage } from '../src/pages/shared/ComposePage.js';
import { bindBrowseCards, linkBrowseRows, indexedRowNavigation, titledRow } from '../src/pages/browse/shared/BrowseRow.js';
import { readHomeSource } from './helpers/readHomeSource.js';

// Exercise the actual composition and lifecycle without booting device services.
function loadHome(services = {}) {
    const page = readHomeSource('HomePage');
    const modules = [...page.matchAll(/from '\.\/(\w+)\.js'/g)].map((match) => match[1]);
    const source = readHomeSource(
        '../browse/shared/RowSentinel',
        '../browse/shared/MountBrowseRow',
        '../shared/PlaybackState',
        ...modules,
        'CollectionRows',
        'ContinueWatching',
        'HomePage'
    )
        .replace(/^import .*;$/gm, '')
        .replace(/^export default HomePage;/m, 'HomePage;')
        .replace(/^export /gm, '');
    const log = {
        info() {},
        debug() {},
        warn() {},
        error(err, cause) {
            throw cause || Error(err);
        }
    };
    return vm.runInNewContext(source, {
        Page: class {
            $() {
                return null;
            }
        },
        composePage,
        watchItemChanges,
        hasMetadataChanges,
        prepareCardUpdates,
        cardRoute,
        isPersonType,
        bindBrowseCards,
        linkBrowseRows,
        indexedRowNavigation,
        titledRow,
        logger: { create: () => log },
        eventBus: { on() {}, off() {} },
        storage: { getItem: () => null },
        ...services
    });
}

test('Home facade retains the lazy entry and each instance releases its own subscriptions', () => {
    const facade = readFileSync(new URL('../src/pages/HomePage.js', import.meta.url), 'utf8');
    assert.match(facade, /export \{ default \} from '\.\/home\/HomePage.js'/);
    const listeners = new Map();
    const on = (key, fn) => {
        assert.ok(!listeners.has(key));
        listeners.set(key, fn);
    };
    const off = (key, fn) => {
        assert.equal(listeners.get(key), fn);
        listeners.delete(key);
    };
    const Home = loadHome({
        eventBus: { on, off },
        state: { subscribe: on, unsubscribe: off, get: () => ({}) },
        imageCache: { cancel() {} }
    });
    for (let i = 0; i < 2; i++) {
        const page = new Home();
        assert.equal(page._rowRegistry.size, 0);
        page.onSuspend();
        assert.equal(listeners.size, 5);
        page.onResume();
        assert.deepEqual([...listeners.keys()], ['focus:trapPopped']);
        page.onSuspend();
        page.onDestroyed();
        assert.equal(listeners.size, 0);
    }
});

test('separate and merged Continue Watching keep collection order and typed box set fallback', async () => {
    for (const merged of [true, false]) {
        const calls = [];
        const prefs = {
            'pref:enableCollectionRows': 'true',
            'pref:trendingMoviesCollection': 'movies',
            'pref:customCollectionRows': '[{"id":"custom","name":"Custom"}]',
            'pref:homeRowsLimit': '8'
        };
        const Home = loadHome({
            storage: { getItem: (key) => prefs[key] },
            auth: { getCurrentUser: () => null },
            i18n: { t: (key) => key },
            layoutManager: { getLayout: () => 'classic' },
            homeLayoutManager: { applyLayout: (rows) => rows },
            shouldMergeResumeNextUp: () => merged,
            isHomeScreenSectionsEnabled: () => false,
            api: {
                async getPlaylistItems(id, params) {
                    calls.push([id, params.Limit, 'playlist']);
                    return { Items: [] };
                },
                async getItems(params) {
                    calls.push([params.ParentId, params.Limit, params.IncludeItemTypes]);
                    return { Items: params.IncludeItemTypes ? [] : [{ Id: 'item' }] };
                }
            }
        });
        const page = new Home();
        page._libraries = [{ Id: 'movies' }];
        page._getRecommendationDescriptors = () => [];
        const rows = page._getRowDescriptors();
        assert.deepEqual(
            Array.from(rows, (row) => row.id),
            ['my-media', 'resume', 'trending', 'collection-custom', ...(merged ? [] : ['next-up']), 'latest-movies']
        );
        for (const row of [rows[2], rows[3]]) assert.equal((await row.fetchFn())[0].Id, 'item');
        assert.deepEqual(calls, [
            ['movies', 8, 'playlist'],
            ['movies', 8, 'Movie'],
            ['movies', 8, undefined],
            ['custom', 8, 'playlist'],
            ['custom', 8, 'Movie,Series'],
            ['custom', 8, undefined]
        ]);
    }
});

test('fresh and cached heroes respect first-row focus, active hero and modal traps', async () => {
    for (const cached of [false, true]) {
        const items = [{ Id: 'movie' }];
        const slide = {};
        const placeholder = { classList: { add() {} }, firstElementChild: slide, contains: () => false };
        const focused = [];
        let active = null;
        let trapped = false;
        const Home = loadHome({
            api: { getHomeHero: async () => ({ Items: items }) },
            pluginManager: { isReady: false },
            HeroCarousel: class {
                render() {
                    return '<div></div>';
                }
                init(el) {
                    assert.equal(el, slide);
                }
            },
            focusManager: {
                getActiveSection: () => active,
                getFocused: () => null,
                isTrapped: () => trapped,
                focusElement: (node) => focused.push(node)
            }
        });
        const page = new Home();
        page.$ = (id) => (id === '#home-hero-placeholder' ? placeholder : null);
        page._scheduleHeroMdbEnrichment = () => {};
        page.setActiveSection = (section) => assert.equal(section, 'home-hero');
        const mount = () => (cached ? page._initHeroCarouselFromItems(items) : page._loadHeroCarousel());
        await mount();
        assert.equal(focused.length, 0);
        active = 'home-hero';
        await mount();
        assert.deepEqual(focused, [slide]);
        trapped = true;
        await mount();
        assert.equal(focused.length, 1);
    }
});

test('skeleton transfer and Back restore address the same virtual row on fresh and cached loads', async () => {
    for (const cached of [false, true]) {
        const list = { clientWidth: 950 };
        const track = {};
        const section = {
            setAttribute(name, value) {
                assert.equal(name, 'data-row-index');
                assert.equal(value, 0);
            },
            querySelector: (selector) => (selector === '.row-items' ? list : track)
        };
        const container = { querySelector: () => section, querySelectorAll: () => [section] };
        const trace = [];
        const items = [{ Id: 'one' }, { Id: 'two' }];
        const Home = loadHome({
            document: { contains: () => false },
            focusManager: {
                getFocused: () => ({ dataset: { skeletonIndex: '1' } }),
                getActiveSection: () => 'home-row-resume',
                focusElement: (card, options) => trace.push([card.Id, options.instantScroll])
            },
            lazyLoader: { observe: (node) => assert.equal(node, section) },
            VirtualCardRow: class {
                constructor(node, data, options) {
                    assert.equal(node, track);
                    assert.equal(data, items);
                    assert.equal(options.focusSectionId, 'home-row-resume');
                }
                focusByIndex(index) {
                    return items[index];
                }
            }
        });
        const page = new Home();
        page.$ = () => container;
        page._computeRowSizing = (landscape, type, width) => {
            assert.equal(width, 950);
            return { visibleCount: 5, initialWindow: 2 };
        };
        let config;
        page.registerFocusSection = (id, el, options) => {
            assert.equal(id, 'home-row-resume');
            assert.equal(el, list);
            config = options;
        };
        page._relinkAdjacentSections = () => trace.push('link');
        page._checkFocusRestoration = () => trace.push('restore');
        const descriptor = { id: 'resume', title: 'Resume', fetchFn: async () => (cached ? null : items) };
        if (cached) page._applyCachedRowData([descriptor], { resume: items });
        page._renderRow(descriptor, await descriptor.fetchFn());
        assert.equal(section.innerHTML, titledRow('Resume', 'row-items-resume'));
        assert.equal(config.onRestoreIndex(0), items[0]);
        assert.equal(page._rowRegistry.get('resume').virtualRow, page._virtualRows[0]);
        assert.deepEqual(trace, [['two', true], 'link', 'restore']);
    }
});

test('replacing or destroying the Home observer ignores queued intersections', () => {
    const observers = [];
    const Home = loadHome({
        IntersectionObserver: class {
            constructor(notify, options) {
                this.notify = notify;
                assert.equal(options.rootMargin, '1200px 0px');
                observers.push(this);
            }
            observe() {}
            disconnect() {
                this.disconnected = true;
            }
        },
        imageCache: { cancel() {} }
    });
    const page = new Home();
    page.$ = (selector) => (selector === '#home-rows-sentinel' ? {} : null);
    page._deferredDescriptors = [{}];
    let loads = 0;
    page._loadNextDeferredBatch = () => loads++;
    page._setupHomeScrollObserver();
    page._setupHomeScrollObserver();
    assert.ok(observers[0].disconnected);
    const visible = [{ isIntersecting: true }];
    observers[0].notify(visible);
    observers[1].notify(visible);
    assert.equal(loads, 1);
    page._isDeferredLoading = true;
    observers[1].notify(visible);
    page._isDeferredLoading = false;
    page.onDestroyed();
    assert.ok(observers[1].disconnected);
    observers[1].notify(visible);
    assert.equal(loads, 1);
});

test('Home delegates recycled card clicks once and keeps season, artist and library destinations', () => {
    for (const [dataset, route] of [
        [{ type: 'Season', seriesId: 'parent' }, '/details/parent'],
        [{ type: 'AlbumArtist' }, '/person/id'],
        [{ type: 'Movie' }, '/details/id'],
        [{ contextType: 'library' }, '/library/id'],
        [{ contextType: 'library', collectionType: 'livetv' }, '/livetv']
    ]) {
        const state = new Map();
        const routes = [];
        const Home = loadHome({
            state,
            router: { navigate: (path) => routes.push(path) },
            bindMediaActions() {},
            isHssPseudoId: () => false
        });
        const page = new Home();
        const handlers = {};
        page.on = () => {};
        page.$ = () => ({ addEventListener: (name, fn) => (handlers[name] = fn) });
        page._attachDelegatedListeners();
        const card = { dataset: { ...dataset, itemId: 'id' }, closest: () => ({ getAttribute: () => 'row' }) };
        const event = { target: { closest: () => card }, stopPropagation() {} };
        handlers.click(event);
        handlers.click(event);
        assert.deepEqual(routes, [route]);
        assert.deepEqual({ ...state.get('home:lastFocusedItem') }, { itemId: 'id', rowId: 'row' });
    }
});

test('Home keeps the hero connected to the first live row when a skeleton resolves', () => {
    const configs = { 'home-hero': {}, 'home-row-a': {}, 'home-row-b': {} };
    const Home = loadHome({
        focusManager: { getSectionConfig: (name) => configs[name] },
        layoutManager: { isHeroCarouselEnabled: () => true }
    });
    const page = new Home();
    const rows = ['a', 'b'].map((id) => ({ getAttribute: () => id }));
    let live = rows[1];
    const container = { querySelectorAll: () => rows, querySelector: () => live };
    page._relinkAdjacentSections(container);
    assert.equal(configs['home-hero'].leaveDown, 'home-row-b');
    assert.equal(configs['home-row-b'].leaveUp, 'home-hero');
    live = rows[0];
    page._relinkAdjacentSections(container);
    assert.equal(configs['home-hero'].leaveDown, 'home-row-a');
    assert.equal(configs['home-row-a'].leaveUp, 'home-hero');
    assert.equal(configs['home-row-a'].leaveDown, 'home-row-b');
    assert.equal(configs['home-row-b'].leaveUp, 'home-row-a');
});

test('Home applies the most specific stop snapshot and ignores stale playback data', () => {
    const id = 'episode';
    const now = Date.now();
    const state = new Map([
        ['playback:lastStopped', { itemId: id, timestamp: now, positionTicks: 10 }],
        ['playback:lastStoppedMap', { [id]: { timestamp: now, positionTicks: 20 } }],
        ['playback:lastStopped:' + id, { timestamp: now, isNearComplete: true }]
    ]);
    const Home = loadHome({ state });
    const page = new Home();
    const item = { Id: id, UserData: { PlaybackPositionTicks: 5, IsFavorite: true } };
    page._reconcileItemWithLastStopped(item);
    assert.equal(item.UserData.Played, true);
    assert.equal(item.UserData.PlaybackPositionTicks, 0);
    assert.equal(item.UserData.IsFavorite, true);
    state.delete('playback:lastStopped:' + id);
    const partial = { Id: id };
    page._reconcileItemWithLastStopped(partial);
    assert.equal(partial.UserData.PlaybackPositionTicks, 20);
    state.delete('playback:lastStoppedMap');
    page._reconcileItemWithLastStopped(partial);
    assert.equal(partial.UserData.PlaybackPositionTicks, 10);
    state.set('playback:lastStopped', { itemId: id, timestamp: now - 3600000, positionTicks: 1 });
    partial.UserData.LastPlayedDate = new Date(now).toISOString();
    page._reconcileItemWithLastStopped(partial);
    assert.equal(partial.UserData.PlaybackPositionTicks, 10);
});
