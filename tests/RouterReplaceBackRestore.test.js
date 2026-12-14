import assert from 'node:assert/strict';
import test from 'node:test';

// ============================================================================
// Fake browser boundary: hash location + hashchange dispatch.
// Browsers dispatch hashchange asynchronously (queued), and production
// flows separate navigations by playback/init tasks — so dispatch is queued
// on a microtask and tests await a tick between navigates, mirroring that.
// ============================================================================
const listeners = new Map();
let hashValue = '';
function dispatchHashChange() {
    queueMicrotask(() => {
        for (const fn of listeners.get('hashchange') || []) fn();
    });
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const fakeLocation = {
    get hash() {
        return hashValue;
    },
    set hash(v) {
        const nv = v.startsWith('#') ? v : '#' + v;
        if (nv !== hashValue) {
            hashValue = nv;
            dispatchHashChange();
        }
    },
    replace(url) {
        hashValue = url.startsWith('#') ? url : '#' + url;
        dispatchHashChange();
    }
};
globalThis.window = {
    location: fakeLocation,
    addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
        const a = listeners.get(ev) || [];
        const i = a.indexOf(fn);
        if (i >= 0) a.splice(i, 1);
    },
    CSS: { supports: () => false }
};
globalThis.location = fakeLocation;

const diskStorage = new Map();
globalThis.localStorage = {
    get length() {
        return diskStorage.size;
    },
    key: (idx) => Array.from(diskStorage.keys())[idx] ?? null,
    getItem: (key) => (diskStorage.has(key) ? diskStorage.get(key) : null),
    setItem: (key, val) => diskStorage.set(key, String(val)),
    removeItem: (key) => diskStorage.delete(key),
    clear: () => diskStorage.clear()
};

function fakeEl() {
    return {
        style: {},
        dataset: {},
        classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
        querySelector: () => null,
        querySelectorAll: () => [],
        getAttribute: () => null,
        setAttribute: () => {},
        appendChild: () => {},
        closest: () => null
    };
}
globalThis.document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => fakeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    activeElement: null,
    documentElement: { ...fakeEl(), getAttribute: () => null },
    body: fakeEl(),
    head: fakeEl()
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.screen = { width: 1920, height: 1080 };
try {
    Object.defineProperty(globalThis.navigator, 'userAgent', { value: 'Mozilla/5.0 Tizen', configurable: true });
} catch (_) {
    // Ignore if navigator is non-configurable
}

const { router } = await import('../src/core/Router.js');
const { state } = await import('../src/core/StateManager.js');
const { storage } = await import('../src/utils/StorageService.js');

// Fake pages implementing the documented Page lifecycle surface Router uses.
// init() reproduces the Page.js:113-124 pending-restore consumption contract.
const createdPages = [];
class FakePage {
    constructor(name) {
        this._name = name;
        this.el = fakeEl();
        this.restoredWith = undefined;
        createdPages.push(this);
    }
    init(params) {
        this.restoredWith = router._isBackNavigation ? router._pendingRestoreState : null;
        if (router._isBackNavigation) {
            router._pendingRestoreState = null;
            router._isBackNavigation = false;
        }
        this.params = params;
    }
    destroy() {
        this.destroyed = true;
    }
    suspend() {}
    resume() {}
    canKeepAlive() {
        return false;
    }
    getScrollContainer() {
        return this.el;
    }
    getNavigationState() {
        return { marker: this._name };
    }
}
class FakeHome extends FakePage {
    constructor() {
        super('home');
    }
}
class FakeDetails extends FakePage {
    constructor() {
        super('details');
    }
}
class FakePlayer extends FakePage {
    constructor() {
        super('player');
    }
}
class FakeEmulator extends FakePage {
    constructor() {
        super('emulator');
    }
}

let initialized = false;
function resetRouter() {
    diskStorage.clear();
    storage._cache.clear();
    storage._dirtyKeys.clear();
    storage._removedKeys.clear();
    storage._initialized = true;
    hashValue = '';
    createdPages.length = 0;
    router._history = [];
    router._keptPages = [];
    router._currentPage = null;
    router._pendingRestoreState = null;
    router._isBackNavigation = false;
    router._lastNavigatePath = null;
    router._detachedStates?.clear();
    state.delete('router:currentPath');
    state.delete('router:currentParams');
    if (!initialized) {
        router.register('/home', FakeHome);
        router.register('/details/:id', FakeDetails);
        router.register('/player/:id/:resume', FakePlayer);
        router.register('/emulator/:id', FakeEmulator);
        router.init();
        initialized = true;
    }
}

test('TV flow: Details state survives replace-forward to player and replace+isBack exit', async () => {
    resetRouter();

    router.navigate('/home');
    await tick();
    router.navigate('/details/42');
    await tick();
    // App.js TV/desktop: player REPLACES the details entry in history.
    router.navigate('/player/42/false', { replace: true });
    await tick();

    // PlayerPage stop: replace + isBack back to the same details path.
    router.navigate('/details/42', { replace: true, isBack: true });
    await tick();

    const detailsPages = createdPages.filter((p) => p._name === 'details');
    const reopened = detailsPages[detailsPages.length - 1];
    assert.equal(router.getCurrentPage()?._name, 'details');
    assert.deepEqual(
        reopened.restoredWith?.pageState,
        { marker: 'details' },
        'reopened Details page must receive the state captured when leaving for the player'
    );

    // The captured details state must not pollute the /home history entry.
    const homeEntry = router.getHistory().find((h) => h.path === '/home');
    const homePageState = homeEntry?.state?.pageState;
    assert.notDeepEqual(homePageState, { marker: 'details' }, '/home entry state must not be overwritten by Details capture');

    assert.deepEqual(
        router.getHistory().map((h) => h.path),
        ['/home', '/details/42']
    );
});

test('push-forward flow still captures onto the leaving entry (back() restore)', async () => {
    resetRouter();

    router.navigate('/home');
    await tick();
    router.navigate('/details/42');
    await tick();
    router.navigate('/player/42/false'); // push, no replace (web/mobile style)
    await tick();

    router.back();
    await tick();

    const detailsPages = createdPages.filter((p) => p._name === 'details');
    const reopened = detailsPages[detailsPages.length - 1];
    assert.deepEqual(reopened.restoredWith?.pageState, { marker: 'details' });
});

test('emulator push + replace+isBack exit restores from the surviving history entry', async () => {
    resetRouter();

    router.navigate('/home');
    await tick();
    router.navigate('/details/42');
    await tick();
    router.navigate('/emulator/42'); // push launch (DetailsPage._play emulator path)
    await tick();

    // EmulatorPage exit: top entry after pop is the Details entry itself.
    router.navigate('/details/42', { replace: true, isBack: true });
    await tick();

    const detailsPages = createdPages.filter((p) => p._name === 'details');
    const reopened = detailsPages[detailsPages.length - 1];
    assert.deepEqual(reopened.restoredWith?.pageState, { marker: 'details' });
    assert.deepEqual(
        router.getHistory().map((h) => h.path),
        ['/home', '/details/42']
    );
});

test('replace+isBack to an unmatched path does not leak a stale pending restore state', async () => {
    resetRouter();

    router.navigate('/home');
    await tick();
    router.navigate('/details/42');
    await tick();
    router.navigate('/player/42/false', { replace: true });
    await tick();

    // Simulate an unconsumed pending state left over from an earlier flow.
    router._pendingRestoreState = { pageState: { marker: 'sentinel' } };

    // Exit to a DIFFERENT details item: no entry/detached state matches.
    router.navigate('/details/999', { replace: true, isBack: true });
    await tick();

    const detailsPages = createdPages.filter((p) => p._name === 'details');
    const reopened = detailsPages[detailsPages.length - 1];
    assert.equal(reopened.restoredWith, null, 'stale pending state must not be restored onto an unmatched page');
});
