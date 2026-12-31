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
        if (dep.href.startsWith(pages.href + 'details/')) return load(dep);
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
