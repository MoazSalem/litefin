import { readLibrarySource } from './helpers/readLibrarySource.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setupLibrary } from './helpers/setupLibrary.js';

test('Library horizontal rows retain their own focus section, sizing and index restoration', () => {
    for (const view of ['Suggestions', 'Upcoming']) {
        const { page, events, sections, rows } = setupLibrary();
        page.state.viewType = view;
        const items = Array.from({ length: 15 }, (_, i) => ({ Id: String(i) }));
        page._renderHorizontalRows([{ title: 'Title', items, isLandscape: view === 'Upcoming' }]);
        const row = page._virtualRows[0];
        assert.equal(row.items.length, 12);
        assert.equal(row.options.focusSectionId, 'library-row-0');
        assert.equal(row.options.initialWindow, view === 'Upcoming' ? 5 : 7);
        assert.match(rows[0].innerHTML, /id="list-0"/);
        assert.match(rows[0].innerHTML, /class="row-items-track"/);
        const config = sections.get('row-0');
        assert.equal(config.orientation, 'horizontal');
        assert.equal(config.leaveUp, 'library-tabs');
        assert.equal(config.leaveDown, 'library-pagination');
        assert.equal(config.selector, view === 'Upcoming' ? '.media-card' : '.header-focusable, .media-card');
        const card = { classList: { contains: () => true } };
        rows[0].focusin({ target: card });
        assert.equal(config.onMove('right', card), true);
        assert.equal(config.onEnter(card, { direction: 'down' }), 'remembered');
        assert.equal(config.onRestoreIndex(3), items[3]);
        assert.deepEqual(events, [card, ['right'], 'next', 1]);
    }
});

test('virtual library rows defer card creation while genre grids render immediately', () => {
    for (const viewType of ['Suggestions', 'Upcoming', 'Genres']) {
        const renders = [];
        const { page } = setupLibrary('movies', {
            CardRenderer: {
                createCardHtml(item, options) {
                    renders.push([item.Id, options.isGrid]);
                    return '<article></article>';
                }
            }
        });
        page.state.viewType = viewType;
        const items = [{ Id: 'one' }, { Id: 'two' }];
        page._renderHorizontalRows([{ title: 'Title', items }]);
        if (viewType === 'Genres') {
            assert.deepEqual(renders, [['one', true], ['two', true]]);
        } else {
            // The test row does not mount a window until its renderer is called.
            assert.deepEqual(renders, []);
            page._virtualRows[0].options.renderCard(items[1]);
            assert.deepEqual(renders, [['two', false]]);
        }
    }
});

test('Library genre grids move Up from the first line to the genre header', () => {
    for (const view of ['Genres', 'MusicGenres']) {
        const { page, events, sections, rows } = setupLibrary();
        page.state.viewType = view;
        page._renderHorizontalRows([{ title: 'Action', genreId: '42', items: [{ Id: 'film' }] }]);
        const config = sections.get('row-0');
        assert.equal(config.orientation, 'grid');
        assert.equal(config.onRestoreIndex, null);
        assert.match(rows[0].innerHTML, /data-genre-id="42"/);
        assert.match(rows[0].innerHTML, /genre-grid-items/);
        assert.ok(!rows[0].innerHTML.includes('row-items-track'));
        const card = { classList: { contains: () => true }, getBoundingClientRect: () => ({ top: 30, height: 20 }) };
        rows[0].querySelectorAll = () => [card];
        rows[0].querySelector = () => 'header';
        assert.equal(config.onMove('up', card), true);
        assert.deepEqual(events, ['header']);
    }
});

function recordLoads(page, events) {
    page._renderGrid = (items) => events.push(['grid', items.length]);
    page._renderHorizontalRows = (rows) => events.push(['rows', rows.length]);
    page._updatePaginationUI = () => events.push('pagination');
    page._updateControlsVisibility = () => events.push('controls');
    page._updateHeaderVisibility = () => events.push('header');
    page._getPortraitColumnOverride = () => null;
}

test('Library query and pagination preserve tab, aligned limit, filters and the infinite fetch context', async () => {
    let query;
    const { page, events } = setupLibrary('movies', {
        api: {
            getItems: async (params) => {
                query = params;
                return { Items: [{ Id: 'a' }], TotalRecordCount: 220 };
            }
        }
    });
    recordLoads(page, events);
    page.params.page = '2';
    Object.assign(page.state, {
        viewType: 'Collections',
        filters: { IsUnplayed: true, Genres: 'Action,Comedy' },
        nameStartsWith: 'A'
    });
    await page._loadItems();
    assert.equal(query.Limit, 56);
    assert.equal(query.StartIndex, 56);
    assert.equal(query.IncludeItemTypes, 'BoxSet');
    assert.equal(query.NameStartsWith, 'A');
    assert.equal(query.Genres, 'Action|Comedy');
    assert.equal(page._lastFetchContext.params, query);
    assert.deepEqual(events, [true, ['grid', 1], 'pagination', false, 'controls', 'header']);
    assert.match(page._getCacheKey(), /tab:Collections:filters:/);
    await page._handlePageChange(1);
    const params = new URL(events.at(-1), 'https://example.test').searchParams;
    assert.equal(params.get('page'), '3');
    assert.equal(params.get('tab'), 'Collections');
    assert.deepEqual(JSON.parse(params.get('filters')), page.state.filters);
});

test('Library ignores stale grid results if the active tab changes while loading', async () => {
    let finish;
    const { page, events } = setupLibrary('movies', {
        api: {
            getItems: () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        }
    });
    recordLoads(page, events);
    const loading = page._loadItems();
    page.state.viewType = 'Suggestions';
    finish({ Items: [{ Id: 'stale' }] });
    await loading;
    assert.equal(page.state.items.length, 0);
    assert.deepEqual(events, [true, false, 'controls', 'header']);
});

test('Library Seerr keeps its own page size, context and pending navigation loading state', async () => {
    const query = { mediaType: 'movie' };
    const { page, events } = setupLibrary('seerr', {
        catalogQueryFromLibraryParams: () => query,
        seerrSortParam: () => null,
        fetchCatalogPage: async (q, n) => {
            assert.equal(q, query);
            assert.equal(n, 3);
            return [{ Id: 'movie' }];
        }
    });
    recordLoads(page, events);
    page.state.startIndex = 200;
    page._pendingNavState = {};
    await page._loadItems();
    assert.equal(page.state.limit, 100);
    assert.equal(page.state.totalRecordCount, 400);
    assert.equal(page._lastFetchContext.catalogQuery, query);
    assert.deepEqual(events, [true, ['grid', 1], 'pagination']);
});

test('Library loads the base stylesheet before the row overrides', () => {
    const pageSource = readLibrarySource('LibraryPage');
    const styles = [...pageSource.matchAll(/import ['"][^'"]*\/(library(?:_rows)?\.css)['"]/g)];
    assert.deepEqual(styles.map(([, name]) => name), ['library.css', 'library_rows.css']);
});

test('Library restores cached rows and query context before releasing the focus guard', async () => {
    const state = new Map();
    const frames = [];
    const { page, events } = setupLibrary('movies', {
        state,
        bindMediaActions() {},
        window: { addEventListener() {} },
        animeMarkerService: { onMarkersLoaded() {} },
        requestAnimationFrame: (fn) => frames.push(fn),
        i18n: { t: (key) => key, translateDOM() {} }
    });
    const saved = { viewType: 'Genres', items: [{ title: 'one' }], limit: 50, isInfinite: false };
    const context = { params: { GenreIds: '1' } };
    page.params.tab = 'Genres';
    const key = page._getCacheKey();
    state.set(key, { stateData: saved, lastFetchContext: context });
    for (const name of [
        '_fetchLibraryInfo',
        '_loadPersistedViewMode',
        '_loadPersistedSortMode',
        '_loadPersistedFilters',
        '_renderTabs',
        '_renderAlphaPicker',
        '_updateControlsVisibility',
        '_updateHeaderVisibility',
        '_bindEvents',
        '_updatePaginationUI',
        '_setupFocus',
        'markReady'
    ]) {
        page[name] = () => events.push(name);
    }
    page._renderHorizontalRows = (items) => events.push(items[0].title);
    page._loadItems = () => assert.fail('cache hit requested fresh items');
    await page.onInit();
    assert.equal(page._lastFetchContext, context);
    assert.equal(page._isRestoringFocus, true);
    assert.equal(events.includes('markReady'), false);
    assert.deepEqual(events.slice(-2), ['one', '_updatePaginationUI']);
    frames.shift()();
    assert.equal(page._isRestoringFocus, false);
    assert.equal(state.has(key), false);
    assert.deepEqual(events.slice(-3), ['_setupFocus', false, 'markReady']);
});

test('Library Back dismisses the current modal, restores its opener and clears content after the animation', () => {
    for (const filter of [true, false]) {
        const released = [];
        const queue = [];
        const opener = {};
        const { page } = setupLibrary('movies', {
            document: { body: { contains: (node) => node === opener } },
            focusManager: { unregister: (id) => released.push(id), focusElement: (node) => released.push(node) },
            setTimeout: (fn, ms) => queue.push([fn, ms])
        });
        const overlay = page.$('#modal-overlay');
        overlay.classList.contains = () => true;
        overlay.querySelector = () => (filter ? {} : null);
        overlay.setAttribute = (k, v) => {
            overlay[k] = v;
        };
        overlay.innerHTML = 'dialog';
        page._prevFocus = opener;
        assert.equal(page.onBack(), true);
        assert.equal(overlay['aria-hidden'], 'true');
        assert.ok(released.includes(filter ? 'filter-sidebar' : 'view-mode-options'));
        assert.equal(released.at(-1), opener);
        assert.equal(page._prevFocus, null);
        assert.equal(overlay.innerHTML, 'dialog');
        assert.equal(queue[0][1], 300);
        queue[0][0]();
        assert.equal(overlay.innerHTML, '');
    }
});

test('Library page size changes discard stale navigation items and fetch context', () => {
    const { page, prefs } = setupLibrary();
    prefs.set('pref:libraryPageSize', 'unlimited');
    page.setNavigationState({
        limit: 50,
        isInfinite: false,
        startIndex: 50,
        items: [{ Id: 'a' }],
        lastFetchContext: { viewType: 'Items' }
    });
    assert.equal(page.state.isInfinite, true);
    assert.equal(page.state.limit, 100);
    assert.equal(page.state.startIndex, 0);
    assert.equal(page.state.items.length, 0);
    assert.equal(page._lastFetchContext, undefined);
});

test('Library grids register navigation and release listeners and pending work on destroy', () => {
    for (const infinite of [false, true]) {
        const listeners = new Map();
        const pendingFrames = new Set();
        const cancelImages = test.mock.fn();
        const focus = new Map();
        const listen = (id, fn) => listeners.set(id, fn);
        const remove = (id, fn) => {
            assert.equal(listeners.get(id), fn);
            listeners.delete(id);
        };
        const { page } = setupLibrary('movies', {
            window: { innerHeight: 1080, addEventListener: listen, removeEventListener: remove },
            eventBus: { on: listen, off: remove },
            imageCache: { cancel: cancelImages },
            CardRenderer: { clearCache() {}, createSkeletonHtml: () => '<i></i>' },
            focusManager: { register: (id, el, opts) => focus.set(id, opts) },
            requestAnimationFrame: () => {
                const id = Symbol();
                pendingFrames.add(id);
                return id;
            },
            cancelAnimationFrame: (id) => pendingFrames.delete(id),
            clearTimeout() {}
        });
        const grid = page.$('#library-grid');
        grid.style.setProperty = () => {};
        grid.querySelectorAll = () => [];
        for (const id of ['#library-scroll-container', '#library-tabs', '#alpha-picker']) {
            const el = page.$(id);
            el.addEventListener = (id, fn) => listen('el-' + id, fn);
            el.removeEventListener = (id, fn) => {
                if (listeners.has('el-' + id)) remove('el-' + id, fn);
            };
        }
        page._resolveDynamicGridColumns = () => 7;
        page._buildGridChunkHtml = () => '<b></b>';
        page._measureGridRowHeight = () => 380;
        page._applyUltraLegacyCardWidths = () => {};
        page._hookGridCards = () => {};
        const items = Array.from({ length: infinite ? 100 : 50 }, (_, i) => ({ Id: String(i) }));
        Object.assign(page.state, { items, isInfinite: infinite, limit: items.length, totalRecordCount: 200 });
        page._renderGrid(items);
        assert.equal(grid.innerHTML.includes('data-skeleton="true"'), infinite);
        assert.ok(focus.has('library-grid') && focus.has('library-pagination'));
        assert.ok(listeners.size > 0);
        if (infinite) assert.ok(pendingFrames.size > 0);
        page.destroy();
        assert.equal(listeners.size, 0);
        assert.equal(pendingFrames.size, 0);
        assert.equal(cancelImages.mock.callCount(), 1);
    }
});

test('Library music and video Suggestions keep source order and tolerate an empty source', async () => {
    for (const type of ['music', 'musicvideos', 'tvshows']) {
        const items = [{ Id: 'one' }];
        const result = async () => ({ Items: items });
        const { page, events } = setupLibrary(type, {
            api: {
                getLatestItems: async () => items,
                getResumeAudio: result,
                getRecentlyPlayedAudio: result,
                getFrequentlyPlayedAudio: async () => ({ Items: [] }),
                getItems: result,
                getResumeItems: async () => ({ Items: [] }),
                getNextUp: result,
                getSimilar: result
            }
        });
        recordLoads(page, events);
        page.state.viewType = 'Suggestions';
        await page._loadItems();
        const titles = Array.from(page.state.items, (row) => row.title);
        assert.deepEqual(
            titles,
            type === 'music'
                ? ['HeaderRecentlyAdded', 'HeaderRecentlyPlayed', 'HeaderResume', 'Artists']
                : type === 'musicvideos'
                  ? ['HeaderRecentlyAdded', 'HeaderRecentlyPlayed', 'HeaderFrequentlyPlayed']
                  : ['NextUp', 'HeaderLatestEpisodes', 'RecommendationBecauseYouLike']
        );
        assert.deepEqual(events, [true, ['rows', titles.length], 'pagination', false, 'controls', 'header']);
    }
});
