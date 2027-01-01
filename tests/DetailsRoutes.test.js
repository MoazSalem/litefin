import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { transformSync } from '@babel/core';

// Execute the route facades and their real sections, stubbing only dependencies
// outside the details tree. No app bootstrap, network, or TV globals required.
const pages = new URL('../src/pages/', import.meta.url);
const modules = new Map();
const prefs = new Map();
const events = [];
const frames = [];
const services = {
    __esModule: true,
    bindMediaActions() {},
    logger: {
        create: () => ({
            debug() {},
            warn() {},
            error(err) {
                throw Error(err);
            }
        })
    },
    i18n: { t: (key) => key, translateDOM() {} },
    detailsIcons: {},
    storage: { getItem: (key) => prefs.get(key) },
    state: { get() {} },
    eventBus: { emit: (name) => events.push(name), off() {} },
    shouldAlwaysShowOverviewButton: () => false,
    getOverviewButtonText: () => 'More',
    getOverviewClampClass: () => 'clamp',
    seerr: { getUsers: async () => [] },
    api: {},
    router: { getCurrentPath: () => '/home' },
    prewarmManager: { clear() {} },
    themeSongPlayer: { stop() {} }
};

const defaults = { ...services };
test.afterEach(() => {
    for (const key of Object.keys(services)) if (!(key in defaults)) delete services[key];
    Object.assign(services, defaults);
    prefs.clear();
});

class Page {
    $() {
        return null;
    }
    setLoading() {}
    destroy() {
        this._isMounted = false;
    }
    markReady() {
        events.push('ready');
    }
}

function load(file) {
    if (modules.has(file.href)) return modules.get(file.href);
    const { code } = transformSync(readFileSync(file, 'utf8'), {
        babelrc: false,
        configFile: false,
        presets: [['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }]]
    });
    const exports = {};
    modules.set(file.href, exports);
    const resolve = (id) => {
        const dep = new URL(id, file);
        if (dep.href.startsWith(pages.href + 'details/') || dep.href.startsWith(pages.href + 'shared/')) return load(dep);
        if (id.endsWith('/Page.js')) return { __esModule: true, default: Page };
        if (id.endsWith('/BackdropManager.js')) return { __esModule: true, default: { clearBackdrop() {} } };
        return services;
    };
    new Function('exports', 'require', 'requestAnimationFrame', 'document', code)(
        exports,
        resolve,
        (cb) => frames.push(cb),
        { getElementById: () => null }
    );
    return exports;
}

const route = (name) => load(new URL(name + '.js', pages)).default;

test('all four lazy entry points render their original page, action and overview selectors', () => {
    for (const name of ['PersonPage', 'SeerrPersonPage', 'DetailsPage', 'SeerrDetailsPage']) {
        const PageClass = route(name);
        const instance = new PageClass();
        const person = name.includes('Person');
        const seerr = name.startsWith('Seerr');
        for (const mode of ['hidden', 'floating', 'cards']) {
            prefs.set('pref:showActionTooltips', mode);
            prefs.set('pref:detailsLayout', 'backdropLeft');
            const html = instance.render();
            assert.ok(html.includes(person ? 'id="person-bio"' : 'id="hero-info"'));
            assert.equal(html.includes('id="person-fav-actions"'), person && !seerr);
            assert.equal(html.includes('id="overview-text"'), !person && seerr);
            assert.equal(html.includes('layout-backdrop-left'), !person);
            assert.equal(html.includes('tooltip-mode-' + mode), !(person && seerr));
            assert.equal(html.match(/class="see-more-btn"/g).length, 1);
        }
        instance.destroy();
    }
    prefs.clear();
});

test('Jellyfin field selection distinguishes initial loads from refresh and respects metadata settings', () => {
    const { detailsFields } = load(new URL('details/jellyfin/DetailsData.js', pages));
    for (const style of ['none', 'genres-writers', 'genres-studios-writers', 'all']) {
        prefs.set('pref:richMetadataStyle', style);
        prefs.set('pref:hideCastSection', 'true');
        const fields = detailsFields(false).split(',');
        assert.equal(detailsFields(true), 'SeriesId,' + fields.join(','));
        assert.equal(fields.includes('Tags'), style === 'all');
        assert.equal(fields.includes('People'), style !== 'none');
        assert.equal(fields.includes('Studios'), ['all', 'genres-studios-writers'].includes(style));
    }
    prefs.clear();
});

test('Jellyfin navigation skips hidden sections symmetrically, including the songs row', () => {
    const Details = route('DetailsPage');
    const page = new Details();
    const visible = new Set(['#special-features-section', '#songs-section', '#similar-section']);
    page.$ = (id) => ({
        classList: { contains: () => !visible.has(id) },
        style: { display: 'none' }
    });
    const order = ['details-actions', 'details-special-features', 'details-songs', 'details-similar'];
    order.forEach((id, index) => {
        assert.equal(page._getNextVisibleSection(id)?.targetName, order[index + 1]);
        assert.equal(page._getPreviousVisibleSection(id)?.targetName, order[index - 1]);
    });
});

test('Jellyfin readiness follows row loading and the prewarm event waits for a mounted frame', async () => {
    const Details = route('DetailsPage');
    for (const leave of [false, true]) {
        events.length = 0;
        const page = new Details();
        Object.assign(page, {
            params: { id: 'movie' },
            _isMounted: true,
            _setupFocus() {},
            _bindActions() {},
            _setupTooltipListener() {},
            _subscribeToUpdates() {},
            async _loadDetails() {
                events.push('rows');
            }
        });
        await page.onInit();
        assert.deepEqual(events, ['rows', 'ready']);
        if (leave) page.destroy();
        frames.shift()();
        assert.deepEqual(events, leave ? ['rows', 'ready'] : ['rows', 'ready', 'details:ready']);
        if (!leave) page.destroy();
    }
});

test('leaving Seerr during a request cannot restart polling or steal focus', async () => {
    const Details = route('SeerrDetailsPage');
    const page = new Details();
    const calls = [];
    let resolve;
    services.seerr.details = (...args) =>
        new Promise((done) => {
            calls.push(args);
            resolve = done;
        });
    Object.assign(page, {
        params: { mediaType: 'movie', tmdbId: '45' },
        _setupDownloadPolling() {
            calls.push('poll');
        },
        _registerFocus() {
            calls.push('focus');
        },
        _updateRequestButton() {
            calls.push('button');
        }
    });
    const loading = page.onInit();
    page.destroy();
    resolve({});
    await loading;
    assert.deepEqual(calls, [['movie', 45, { fresh: true }]]);
});

test('Seerr collection, recommendations and similar rows preserve their own focus key and route', async () => {
    const Details = route('SeerrDetailsPage');
    const page = new Details();
    const rows = [];
    const routes = [];
    const saved = [];
    const original = { state: services.state, router: services.router, seerr: services.seerr };
    try {
        services.state = { set: (key, entry) => saved.push([key, entry]) };
        services.router = { navigate: (path) => routes.push(path) };
        services.seerr = {
            collection: async () => ({ items: [{ Id: 'one', _tmdbId: 1 }] }),
            similar: async () => [{ Id: 'three', _tmdbId: 3 }]
        };
        page._item = {
            _tmdbId: 7,
            collection: { id: 9 },
            Recommendations: [{ Id: 'two', _tmdbId: 2, _mediaType: 'tv' }]
        };
        page._renderVirtualRow = (options) => rows.push(options);
        page._restoreLastFocusedItem = () => {};
        await page._loadSecondaryContent('movie', 7);
        assert.deepEqual(
            rows.map((row) => row.listId),
            ['seerr-collection-row', 'seerr-recommendations-row', 'seerr-similar-row']
        );
        for (const row of rows) row.onClick({}, row.items[0]);
        assert.deepEqual(routes, ['/seerr/movie/1', '/seerr/tv/2', '/seerr/movie/3']);
        assert.deepEqual(
            saved,
            rows.map((row) => ['seerr:lastFocusedItem:7', { itemId: row.items[0].Id, sectionId: row.focusSectionName }])
        );
    } finally {
        Object.assign(services, original);
    }
});

test('Seerr cast and crew share grid settings but keep different roles and click sections', () => {
    const Person = route('SeerrPersonPage');
    const page = new Person();
    const previous = services.default;
    const clicks = [];
    try {
        services.default = class {
            constructor(options) {
                Object.assign(this, options);
            }
            mount() {}
        };
        page.$ = () => ({});
        page._registerWorkSections = () => {};
        page._saveStateAndNavigate = (section) => clicks.push(section);
        page._allCast = [{ id: 7, title: 'Work', character: 'Actor' }];
        page._allCrew = [{ id: 7, title: 'Work', job: 'Director' }];
        page._renderFilteredGrids();
        const { appearances, crew } = page._grids;
        assert.equal(appearances.items[0].Role, 'Actor');
        assert.equal(appearances.items[0]._isCrew, undefined);
        assert.equal(crew.items[0].Role, 'Director');
        assert.equal(crew.items[0]._isCrew, true);
        for (const grid of [appearances, crew]) {
            assert.equal(grid.limit, 200);
            assert.equal(grid.allowSeeMore, false);
            grid.onClick({});
        }
        assert.deepEqual(clicks, ['person-appearances-items', 'person-crew-items']);
    } finally {
        services.default = previous;
    }
});

test('late Jellyfin availability cannot restore Seerr controls or focus after navigation', async () => {
    const Details = route('SeerrDetailsPage');
    const page = new Details();
    page._item = { _jellyfinMediaId: 'movie' };
    const updates = [];
    page._updatePlayButton = () => updates.push('play');
    page._registerFocus = () => updates.push('focus');
    services.api = { getItem: async () => ({ Id: 'movie' }) };
    const pending = page._checkJellyfinMediaAvailability('movie', 1);
    page.destroy();
    await pending;
    assert.deepEqual(updates, []);
});

test('person roles use page-local cards and ignore results after navigation', async () => {
    const Person = route('PersonPage');
    const page = new Person();
    page._personId = 'actor';
    const items = [{ Id: 'film', People: [{ Id: 'actor', Role: 'Lead' }] }];
    const subtitle = { textContent: '2024' };
    page.$ = () => ({ querySelector: () => subtitle });
    services.api = { getPersonItemsWithRoles: async () => ({ Items: items }) };
    page._items = [];
    const pending = page._loadRolesInBackground();
    page.destroy();
    await pending;
    assert.equal(page._roleMap?.size || 0, 0);
    const active = new Person();
    active._personId = 'actor';
    active.$ = page.$;
    for (const source of [items, []]) {
        subtitle.textContent = '2024';
        active._items = source;
        await active._loadRolesInBackground();
        assert.equal(active._roleMap.get('film'), 'Lead');
        assert.equal(subtitle.textContent, '2024 · LabelAsRole');
    }
    active.destroy();
});

test('marker notification and fetch completion update the hero and episode layouts once', async () => {
    const Details = route('DetailsPage');
    const page = new Details();
    let notify;
    const updates = [];
    const meta = { querySelector: () => null, insertAdjacentHTML: (_, html) => updates.push(html) };
    try {
        prefs.set('pref:detailsShowAnimeContentBadges', 'true');
        services.eventBus = { ...services.eventBus, on() {} };
        services.animeMarkerService = {
            onMarkersLoaded(cb) {
                notify = cb;
                return () => {};
            },
            normalizeId: (id) => id,
            getCachedSeriesMarkers: () => null,
            async fetchSeriesMarkers(id) {
                const markers = {};
                notify(id, markers);
                return markers;
            },
            getEpisodePills: (ep) => [ep.Id],
            renderPillsHtml: ([id], opts) => [id, opts?.compact || false, opts?.className || 'list']
        };
        page._item = { Type: 'Series' };
        page._itemId = 'series';
        page._episodes = [{ Id: 'episode' }];
        page._nextUp = [{ Id: 'next' }];
        page._updateHeroAnimeBadges = () => updates.push('hero');
        page.$ = (selector) => (selector.startsWith('.episode-row-card') ? { querySelector: () => meta } : meta);
        for (const method of ['_loadNextUp', '_loadSeasons', '_loadSpecialFeatures', '_loadArtists'])
            page[method] = async () => {};
        page._subscribeToUpdates();
        await page._loadSecondaryContent();
        assert.deepEqual(updates, [
            'hero',
            ['next', true, 'list'],
            ['next', true, 'card-anime-pills'],
            ['episode', false, 'list'],
            ['episode', true, 'card-anime-pills']
        ]);
    } finally {
        page.destroy();
    }
});

test('episode rows keep distinct numbering, overview tags and compact Next Up pills', () => {
    const { renderEpisodeListItem } = load(new URL('details/jellyfin/rows/EpisodeListItem.js', pages));
    prefs.set('pref:detailsShowAudioBadges', 'true');
    services.api = { getImageUrl: () => 'poster' };
    services.imageService = { getParams: () => ({}) };
    services.i18n = { ...services.i18n, ensureBiDi: (text) => text };
    services.default = { getPlayedBadgeHtml: () => '', getQualityBadgeHtml: () => '' };
    services.animeMarkerService = {
        getEpisodePills: () => ['audio'],
        renderPillsHtml: (_, options) => (options?.compact ? 'compact-pill' : 'regular-pill')
    };
    const ep = { Id: 'ep', ParentIndexNumber: 1, IndexNumber: 2, Name: 'Title', Overview: 'Story' };
    const next = renderEpisodeListItem({}, ep, true);
    const season = renderEpisodeListItem({}, ep, false);
    assert.match(next, />S1E2\. Title<.*compact-pill.*<div class="episode-row-overview">Story<\/div>/s);
    assert.match(season, />2\. Title<.*regular-pill.*<p class="episode-row-overview">Story<\/p>/s);
});

test('track prewarming keeps zero and disabled indices and skips series', () => {
    const Details = route('DetailsPage');
    const page = new Details();
    const calls = [];
    try {
        services.prewarmManager = { ...services.prewarmManager, prewarm: (_, options) => calls.push(options) };
        page._item = { Type: 'Movie', MediaSources: [{ Id: 'first' }] };
        page._selectedAudioIndex = 0;
        page._selectedSubtitleIndex = -1;
        page._prewarmSelectedTracks();
        page._prewarmSelectedTracks('second');
        page._item.Type = 'Series';
        page._prewarmSelectedTracks();
        assert.deepEqual(
            calls,
            ['first', 'second'].map((mediaSourceId) => ({
                mediaSourceId,
                audioStreamIndex: 0,
                subtitleStreamIndex: -1
            }))
        );
    } finally {
        page.destroy();
    }
});
