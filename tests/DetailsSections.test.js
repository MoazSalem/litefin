import { indexedRowMove, rowEntry } from '../src/pages/shared/VirtualRowFocus.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { bindPersonSwitcher } from '../src/pages/details/person/PersonSwitcher.js';
import { composePage } from '../src/pages/shared/ComposePage.js';

// Supply the platform services at the module boundary without booting the TV app.
function loadSection(path, services) {
    const source = readFileSync(new URL('../src/pages/details/' + path + '.js', import.meta.url), 'utf8');
    const context = vm.createContext(services);
    vm.runInContext(source.replace(/^import .*;/gm, '').replace(/^export /gm, ''), context);
    return context;
}

test('page sections share the page receiver without sharing state or overwriting lifecycle methods', () => {
    class Page {
        destroy() {}
    }
    composePage(Page, {
        select(value) {
            this.value = value;
        }
    });
    const first = new Page();
    first.select(4);
    assert.equal(first.value, 4);
    assert.equal(new Page().value, undefined);
    assert.deepEqual(Object.keys(Page.prototype), []);
    assert.throws(() => composePage(Page, { destroy() {} }), /Duplicate page method/);
});

test('person filters handle clicks, remote Enter and Jellyfin keyboard Enter exactly once', () => {
    for (const acceptEnterKey of [true, false]) {
        const buttons = ['all', 'movie', 'tv'].map((filter) => ({
            dataset: { filter },
            classList: {
                toggle(name, active) {
                    this.active = active;
                }
            }
        }));
        const page = { _selectedFilter: 'all', $: () => ({ querySelectorAll: () => buttons }) };
        const renders = [];
        bindPersonSwitcher(page, () => renders.push(page._selectedFilter), acceptEnterKey);
        const event = { preventDefault() {}, stopPropagation() {} };
        buttons[1].onkeydown({ ...event, key: 'Enter' });
        assert.equal(renders.length, acceptEnterKey ? 1 : 0);
        buttons[1].onclick(event);
        buttons[2].onkeydown({ ...event, keyCode: 13 });
        buttons[2].onclick(event);
        assert.deepEqual(renders, ['movie', 'tv']);
        assert.deepEqual(
            buttons.map((b) => b.classList.active),
            [false, false, true]
        );
    }
});

test('overview uses the two-pixel overflow tolerance and only forces nonempty text', () => {
    for (const always of [true, false]) {
        const { updateOverviewButton } = loadSection('shared/DetailsOverview', {
            shouldAlwaysShowOverviewButton: () => always,
            getOverviewButtonText: () => (always ? 'Details' : 'More')
        });
        const button = {
            setAttribute(key, value) {
                this[key] = value;
            }
        };
        const show = (textContent, scrollHeight) =>
            updateOverviewButton({ textContent, scrollHeight, clientHeight: 50 }, button);
        assert.equal(show('  ', 50), false);
        assert.equal(show('short', 52), always);
        assert.equal(show('long', 53), true);
        assert.equal(button['data-i18n'], always ? 'DetailedView' : 'ShowMore');
        assert.equal(button.textContent, always ? 'Details' : 'More');
    }
});

test('biography preserves provider text handling and wires both directions of remote navigation', () => {
    for (const html of [false, true]) {
        const target = html ? 'person-fav-actions' : 'person-tab-switcher';
        const config = { container: {} };
        const bio = { querySelectorAll: () => [] };
        const button = { style: {}, setAttribute() {} };
        const nodes = { '#person-bio': bio, '.see-more-btn': button };
        let focus,
            frame,
            clicks = 0;
        const page = {
            $: (selector) => nodes[selector],
            registerFocusSection: (name, el, options) => {
                focus = options;
            },
            _person: { Name: 'Name', Overview: '<b>Biography</b>' }
        };
        const { showBiography } = loadSection('person/PersonBiography', {
            DescriptionModal: {
                show({ title, overview }, owner) {
                    assert.equal(owner, page);
                    assert.equal(title, page._person.Name);
                    assert.equal(overview, page._person.Overview);
                    clicks++;
                }
            },
            getOverviewClampClass: () => 'clamp',
            getOverviewButtonText: () => 'More',
            shouldAlwaysShowOverviewButton: () => false,
            updateOverviewButton: () => true,
            requestAnimationFrame: (cb) => {
                frame = cb;
            },
            focusManager: { getSectionConfig: () => config, register: (id) => assert.equal(id, target) }
        });
        showBiography(page, {
            describe: (person) => ({ title: person.Name, overview: person.Overview }),
            nextSection: target,
            html
        });
        assert.equal(bio[html ? 'innerHTML' : 'textContent'], '<b>Biography</b>');
        assert.equal(button.style.display, 'none');
        frame();
        assert.equal(button.style.display, 'block');
        assert.equal(focus.leaveDown, target);
        assert.equal(config.leaveUp, 'person-see-more');
        button.onclick();
        page._person = { Name: 'Updated name', Overview: 'Updated biography' };
        button.onclick();
        page._isDestroyed = true;
        button.onclick();
        assert.equal(clicks, 2);
    }
});

test('saved card focus respects the preference, consumes one entry and preserves the selected filter', () => {
    const state = new Map();
    let disabled = false;
    const calls = [];
    const page = {
        _focusStateKey: 'person:lastFocusedItem:7',
        el: { querySelector: (selector) => (selector.includes('42') ? 'card' : null) },
        setActiveSection: (id, focus) => calls.push([id, focus])
    };
    const { rememberCard, restoreCardFocus } = loadSection('shared/CardFocus', {
        state,
        storage: { getItem: () => String(disabled) },
        focusManager: {
            getSectionConfig: () => null,
            focusElement: (node, options) => calls.push([node, options.instantScroll])
        }
    });
    rememberCard(page, '42', 'episodes', 'tv');
    assert.equal(state.get(page._focusStateKey).filter, 'tv');
    assert.equal(restoreCardFocus(page, { fallbackSection: 'appearances' }), true);
    assert.deepEqual(calls, [
        ['appearances', false],
        ['card', true]
    ]);
    assert.equal(restoreCardFocus(page), false);
    rememberCard(page, '42', 'episodes');
    disabled = true;
    assert.equal(restoreCardFocus(page), false);
    rememberCard(page, '42', 'episodes');
    assert.equal(state.size, 0);
});

test('virtual rows keep first-entry policy and synchronize before a repeated D-pad move', () => {
    for (const enterAtStart of [true, false]) {
        const calls = [];
        const { mediaRowNavigation } = loadSection('media/MediaRow', {
            indexedRowMove,
            rowEntry,
            focusManager: { focusElement: (node) => calls.push('focus ' + node) }
        });
        const row = {
            currentIndex: 3,
            domNodes: new Map([
                [0, 'first'],
                [3, 'last'],
                [4, 'next']
            ]),
            _updateWindow() {},
            handleMove: (direction, index) => row.domNodes.get(index + 1),
            syncIndexFromNode(node) {
                calls.push('sync ' + node);
                this.currentIndex = 4;
            }
        };
        const nav = mediaRowNavigation(row, { enterAtStart });
        assert.equal(nav.onEnter({}, { direction: 'down' }), enterAtStart ? 'first' : 'last');
        assert.equal(nav.onEnter({}, { direction: 'left' }), null);
        assert.equal(nav.onMove('right', { dataset: { virtualIndex: '3' } }), true);
        assert.deepEqual(calls, ['sync next', 'focus next']);
        assert.equal(nav.onEnter({}, { direction: 'up' }), 'next');
    }
});

test('person grids link visible See More buttons and skip missing grids', () => {
    const { registerPersonGrids } = loadSection('person/PersonGrids', {});
    const links = {};
    const page = {
        _grids: { appearances: { id: 'person-appearances' }, episodes: { id: 'person-episodes' } },
        $: (id) => ({
            style: { display: 'none' },
            offsetParent: id === '#person-appearances-btn' ? {} : null,
            parentElement: {}
        }),
        registerFocusSection: (id, el, config) => {
            links[id] = config;
        }
    };
    registerPersonGrids(page, ['appearances', 'absent', 'episodes'], { moreButtons: true });
    assert.equal(links['person-tab-switcher'].leaveDown, 'person-appearances-items');
    assert.equal(links['person-appearances-items'].leaveDown, 'person-appearances-btn-zone');
    assert.equal(links['person-appearances-btn-zone'].leaveDown, 'person-episodes-items');
    assert.equal(links['person-episodes-items'].leaveUp, 'person-appearances-btn-zone');
    assert.equal(links['person-episodes-items'].leaveDown, null);
    registerPersonGrids(page, ['appearances', 'episodes']);
    assert.equal(links['person-episodes-items'].leaveUp, 'person-appearances-items');
});

test('Jellyfin posters retry a failed direct image with headers and retain the page fallback', async () => {
    const requests = [];
    let authenticatedUrl = 'blob:poster';
    const { mountPoster, firstBlurHash } = loadSection('jellyfin/Poster', {
        storage: { getItem: () => 'true' },
        Image: class {},
        customHeaders: {
            hasCustomHeaders: () => true,
            getCachedBlobUrl: () => null,
            async resolveImageUrl(url, unused, options) {
                requests.push(!!options?.bypassNative);
                return options?.bypassNative ? authenticatedUrl : url;
            }
        }
    });
    assert.equal(firstBlurHash({ first: 'abc', second: 'def' }), 'abc');
    const container = {
        appendChild(img) {
            this.image = img;
        }
    };
    const mount = () =>
        mountPoster(container, 'direct', {
            name: 'Actor',
            hashes: { first: 'abc' },
            fallback: () => 'fallback',
            log: { warn() {} },
            kind: 'person'
        });
    mount();
    await new Promise(setImmediate);
    assert.equal(container.image.src, 'direct');
    container.image.onerror();
    await new Promise(setImmediate);
    assert.equal(container.image.src, 'blob:poster');
    assert.deepEqual(requests, [false, true]);
    // The authenticated request succeeded, but the browser cannot decode its blob.
    container.image.onerror();
    await new Promise(setImmediate);
    assert.deepEqual(requests, [false, true], 'a broken blob must not trigger another fetch');
    assert.equal(container.innerHTML, 'fallback');

    // A separate image whose authenticated URL could not be resolved.
    container.innerHTML = '';
    authenticatedUrl = null;
    mount();
    await new Promise(setImmediate);
    container.image.onerror();
    await new Promise(setImmediate);
    assert.equal(container.innerHTML, 'fallback');
});

test('media poster falls back when authenticated resolution rejects or returns the direct URL', async () => {
    for (const reject of [true, false]) {
        const requests = [];
        const { mountPoster } = loadSection('jellyfin/Poster', {
            storage: { getItem: () => 'true' },
            Image: class {},
            customHeaders: {
                hasCustomHeaders: () => true,
                getCachedBlobUrl: () => null,
                async resolveImageUrl(url, unused, options) {
                    requests.push(!!options?.bypassNative);
                    if (reject && options?.bypassNative) throw new Error('image fetch failed');
                    return url;
                }
            }
        });
        const container = {
            appendChild(img) {
                this.image = img;
            }
        };
        mountPoster(container, 'direct', {
            name: 'Episode',
            fallback: () => 'landscape fallback',
            log: { warn() {} },
            kind: 'details'
        });
        await new Promise(setImmediate);
        container.image.onerror();
        await new Promise(setImmediate);
        assert.deepEqual(requests, [false, true]);
        assert.equal(container.innerHTML, 'landscape fallback');
    }
});

test('menu focus wraps only for track and person action menus', () => {
    const configs = new Map();
    const activations = [];
    const { registerOptionsFocus } = loadSection('jellyfin/OptionsOverlay', {
        focusManager: {
            register: (name, el, config) => configs.set(name, config),
            setActiveSection: (name, focus, unused, opts) => activations.push([name, opts?.enterTo])
        }
    });
    const overlay = { querySelector: () => ({}) };
    registerOptionsFocus(overlay, 'list', 'footer', { enterTo: 'last' }, true);
    assert.equal(configs.get('list').leaveUp, 'footer');
    assert.equal(configs.get('footer').onMove('down'), true);
    assert.deepEqual(activations.at(-1), ['list', 'first']);
    registerOptionsFocus(overlay, 'list', 'footer', { circular: false });
    assert.equal(configs.get('footer').onMove, undefined);
    assert.equal(configs.get('list').leaveUp, undefined);
});

test('person headers format valid years and clear stale metadata across providers', () => {
    const { renderPersonHeader } = loadSection('person/PersonHeader', {
        i18n: { t: (key, [year]) => key + ' ' + year }
    });
    const title = {};
    const meta = {};
    const page = { $: (id) => (id === '#person-name' ? title : meta) };
    renderPersonHeader(page, {
        name: 'A',
        birth: '1971-05-03',
        death: 'invalid',
        place: 'Paris',
        department: 'Acting'
    });
    assert.equal(title.textContent, 'A');
    assert.equal(meta.textContent, 'BirthDateValue 1971 • Paris • Acting');
    renderPersonHeader(page, { name: 'B' });
    assert.equal(meta.textContent, '');
});
