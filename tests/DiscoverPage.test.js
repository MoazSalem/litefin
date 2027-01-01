import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { composePage } from '../src/pages/shared/ComposePage.js';
import { bindBrowseCards, linkBrowseRows, indexedRowNavigation, titledRow } from '../src/pages/browse/shared/BrowseRow.js';

const read = (name) => readFileSync(new URL('../src/pages/' + name + '.js', import.meta.url), 'utf8');
const pageSource = read('discover/DiscoverPage');
const sections = [...pageSource.matchAll(/from '\.\/(Discover\w+)\.js'/g)].map((match) => read('discover/' + match[1]));
const source = [read('browse/shared/RowSentinel'), read('browse/shared/MountBrowseRow'), ...sections, pageSource]
    .join('\n')
    .replace(/^import .*;$/gm, '')
    .replace(/^export default DiscoverPage;/m, 'DiscoverPage;')
    .replace(/^export /gm, '');

function row(key, items = [{ Id: key }]) {
    return { key, title: key, load: async () => items };
}

// Use the real page methods with small stand-ins for the TV DOM, clock and Seerr.
function setup(rows, state = new Map(), available = true) {
    const sections = [];
    const configs = new Map();
    const listeners = {};
    const prefs = new Map();
    const frames = [];
    const events = [];
    const api = { _serverUrl: 'server', _userId: 'user' };
    const container = {
        querySelectorAll: () => sections,
        appendChild: (el) => sections.push(el),
        insertBefore: (el, next) => sections.splice(sections.indexOf(next), 0, el),
        addEventListener: (name, handler) => {
            listeners[name] = handler;
        }
    };
    const content = { scrollTop: 0 };
    const services = {
        composePage,
        bindBrowseCards,
        linkBrowseRows,
        indexedRowNavigation,
        titledRow,
        state,
        api,
        document: {
            createElement: () => {
                const attrs = new Map();
                return {
                    setAttribute: (key, value) => attrs.set(key, String(value)),
                    getAttribute: (key) => attrs.get(key),
                    querySelector: () => ({})
                };
            }
        },
        Page: class {
            el = { querySelector: () => content };
            $(id) {
                return id === '#discover-rows' ? container : id === '#discover-sentinel' ? {} : null;
            }
            registerFocusSection(name, el, options) {
                configs.set(name, { container: el, ...options });
            }
            setActiveSection(name) {
                events.push(name);
            }
            setLoading(value) {
                events.push(value);
            }
            markReady() {
                events.push('ready');
            }
            destroy() {
                events.push('destroy');
            }
        },
        VirtualCardRow: class {
            constructor(track, items, options) {
                this.options = options;
                this.items = items;
                this.currentIndex = 0;
                this.domNodes = new Map(items.map((item, index) => [index, item]));
            }
            _updateWindow(index) {
                events.push('window-' + index);
            }
            syncIndexFromNode(node) {
                this.currentIndex = Number(node.dataset.virtualIndex);
            }
        },
        focusManager: {
            getSectionConfig: (name) => configs.get(name),
            register: (name, el, options) => configs.set(name, options),
            unregister: (name) => configs.delete(name),
            invalidateCache() {},
            focusElement: (item) => events.push('focus-' + item.Id)
        },
        seerr: { status: async () => ({ available }) },
        resolveDiscoverRows: async ({ cached }) => {
            events.push(cached ? 'cached' : 'fresh');
            return { rows, cacheEntry: { sliders: null } };
        },
        bindMediaActions: (page, actions) => {
            listeners.watchlist = actions.options.onWatchlist;
        },
        router: { navigate: (route) => events.push(route), reload: () => events.push('reload') },
        escapeHtml: (title) => title.replaceAll('<', '&lt;'),
        lazyLoader: { observe() {} },
        storage: { getItem: (key) => prefs.get(key) },
        i18n: { t: (key) => key, translateDOM() {}, currentLang: 'en' },
        logger: { create: () => ({ info() {} }) },
        requestAnimationFrame: (fn) => frames.push(fn),
        setTimeout: () => 42,
        clearTimeout: (id) => events.push('clear-' + id),
        IntersectionObserver: class {
            observe() {}
            disconnect() {
                events.push('disconnect');
            }
        }
    };
    const Discover = vm.runInNewContext(source, services);
    return { page: new Discover(), state, events, frames, configs, sections, listeners, prefs, content };
}

test('Discover preserves slider order, escaping, label settings and navigation across empty rows', async () => {
    let finish;
    const first = {
        key: 'one',
        title: '<title',
        noCardLabels: true,
        load: () =>
            new Promise((resolve) => {
                finish = resolve;
            })
    };
    const { page, sections, configs } = setup([first, row('empty', []), row('three')]);
    const pending = page.onInit();
    await new Promise(setImmediate);
    finish([{ Id: 'one' }]);
    await pending;
    assert.deepEqual([...page._orderedRowKeys], ['one', 'three']);
    assert.equal(sections[0].innerHTML, titledRow('&lt;title', 'row-items-one'));
    assert.equal(sections[0].className, 'media-row media-row--no-card-labels');
    const config = configs.get('discover-row-one');
    assert.equal(config.leaveDown, 'discover-row-three');
    assert.equal(config.leaveLeft, 'sidebar');
    assert.equal(config.onRestoreIndex, undefined);
    assert.equal(configs.get('discover-row-three').leaveUp, 'discover-row-one');
    page._renderAndMountRow(first, [{ Id: 'duplicate' }], 0);
    assert.equal(sections.length, 2);
});

test('Discover fills sparse initial batches and repeated Down loads one batch and focuses its first populated row', async () => {
    let loads = 0;
    const rows = [
        row('one'),
        row('two', []),
        row('three', []),
        row('four'),
        row('five', []),
        {
            ...row('six'),
            load: async () => {
                loads++;
                return [{ Id: 'six' }];
            }
        }
    ];
    const { page, events, configs } = setup(rows);
    await page.onInit();
    assert.equal(page._nextRowIndexToLoad, 4);
    const down = configs.get('discover-row-four').leaveDown;
    assert.equal(down(), false);
    assert.equal(down(), false);
    await new Promise(setImmediate);
    assert.equal(loads, 1);
    assert.deepEqual(events.slice(-2), ['discover-row-six', 'focus-six']);
    assert.equal(configs.get('discover-row-six').leaveDown, null);
});

test('Discover opens Seerr details and restores the cached card and scroll before revealing the page', async () => {
    const rows = [row('films', [{ Id: 'a' }, { Id: 'b', _mediaType: 'movie', _tmdbId: 27 }]), row('shows')];
    const { page, state, events, listeners, sections } = setup(rows);
    await page.onInit();
    const card = {
        dataset: { itemId: 'b', virtualIndex: '1' },
        classList: { contains: () => true },
        closest: (selector) => (selector === '.media-card' ? card : sections[0])
    };
    listeners.focusin({ target: card });
    listeners.click({ target: card, stopPropagation() {} });
    assert.equal(events.at(-1), '/seerr/movie/27');
    page.destroy();
    assert.deepEqual(events.slice(-3), ['clear-42', 'disconnect', 'destroy']);
    assert.equal(page._rowRegistry.size, 0);
    const back = setup(rows, state);
    back.page._pendingNavState = { scrollTop: 133 };
    await back.page.onInit();
    assert.deepEqual(back.events, [true, 'cached', 'window-1', 'discover-row-films', 'focus-b']);
    assert.equal(back.content.scrollTop, 133);
    assert.equal(state.has('discover:lastFocusedItem'), false);
    back.frames.shift()();
    assert.deepEqual(back.events.slice(-2), [false, 'ready']);
});

test('Discover rejects stale cache entries and skips the old snapshot after a watchlist reload', async () => {
    const { page, state, prefs, listeners, events } = setup([row('film')]);
    await page.onInit();
    const cache = page._getValidCache();
    assert.ok(cache);
    for (const change of [
        { timestamp: Date.now() - 601000 },
        { serverUrl: 'other' },
        { userId: 'another' },
        { lang: 'fr' }
    ]) {
        state.set('discover:pageCache', { ...cache, ...change });
        assert.equal(page._getValidCache(), null);
        assert.equal(state.has('discover:pageCache'), false);
    }
    prefs.set('pref:seerrUseAppLanguage', 'false');
    page._savePageCache();
    assert.equal(page._getValidCache().lang, 'seerr-default');
    page.constructor.invalidateCache();
    assert.equal(state.has('discover:pageCache'), false);
    listeners.watchlist();
    assert.equal(events.at(-1), 'reload');
    page.destroy();
    assert.equal(state.has('discover:pageCache'), false);
});

test('Discover ignores a pending bottom batch after destruction', async () => {
    let finish;
    const last = {
        ...row('last'),
        load: () =>
            new Promise((resolve) => {
                finish = resolve;
            })
    };
    const { page, configs, sections } = setup([row('a'), row('b'), row('c'), last]);
    await page.onInit();
    const pending = page._loadNextBatch(true);
    page.destroy();
    finish([{ Id: 'late' }]);
    await pending;
    assert.equal(configs.size, 0);
    assert.equal(sections.length, 3);
    assert.equal(page._isLoadingMore, false);
});

test('Discover distinguishes unavailable Seerr from an empty catalog and completes startup', async () => {
    for (const available of [false, true]) {
        const { page, events, state } = setup([row('empty', [])], new Map(), available);
        page._showMessage = (message, button) => events.push([message, button]);
        await page.onInit();
        assert.deepEqual(
            events,
            available
                ? [true, 'fresh', ['SeerrLoadFailed', false], false, 'ready']
                : [true, false, ['SeerrNotConfigured', true], 'ready']
        );
        assert.equal(state.has('discover:pageCache'), false);
    }
});

test('Discover can restore a TMDB item beyond the cached rows without reloading the first batch', async () => {
    const rows = [row('a'), row('b'), row('c'), row('d', [{ Id: 'other' }, { Id: 'target', _tmdbId: 42 }])];
    const first = setup(rows);
    await first.page.onInit();
    first.page.destroy();
    const cached = first.state.get('discover:pageCache');
    assert.equal(cached.nextRowIndexToLoad, 3);
    for (const def of rows.slice(0, 3)) def.load = () => assert.fail('cached row requested again');
    const { page, events, frames } = setup(rows, first.state);
    page.setNavigationState({ lastFocusedItem: { rowId: 'd', itemId: '42' } });
    await page.onInit();
    assert.deepEqual(events, [true, 'cached', 'window-1', 'discover-row-d', 'focus-target']);
    assert.equal(page.getNavigationState().nextRowIndexToLoad, 4);
    page.destroy();
    frames.shift()();
    assert.ok(!events.includes('ready'));
});

test('Discover disables snapshots and focus restoration independently', async () => {
    const rows = [row('a'), row('b')];
    const { page, prefs, state, events } = setup(rows);
    prefs.set('pref:homeScreenCache', 'false');
    state.set('discover:lastFocusedItem', { rowId: 'b', index: 0 });
    await page.onInit();
    assert.equal(state.has('discover:pageCache'), false);
    assert.ok(events.includes('focus-b'));
    const back = setup(rows);
    back.prefs.set('pref:disableFocusRestore', 'true');
    back.state.set('discover:lastFocusedItem', { rowId: 'b', index: 0 });
    await back.page.onInit();
    assert.ok(back.state.has('discover:pageCache'));
    assert.deepEqual(back.events, [true, 'fresh', 'discover-row-a', false, 'ready']);
});
