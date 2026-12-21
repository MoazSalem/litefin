import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * ============================================================================
 * X-Ray Plugin Test Suite
 * ============================================================================
 * The panel must follow the scene and the pause state, ask for the version of
 * the title that is playing, and ignore answers for a title played earlier.
 * The remote must be able to go through the list, and the button to hide it.
 * ============================================================================
 */

// Browser shims, same as HomeScreenSectionsPluginDetection.test.js
if (typeof globalThis.window === 'undefined') {
    globalThis.window = { location: { hash: '', origin: 'http://localhost' } };
}
if (typeof globalThis.localStorage === 'undefined') {
    const map = new Map();
    globalThis.localStorage = {
        getItem: (k) => map.get(k) ?? null,
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
        clear: () => map.clear()
    };
}

const { serverPluginClient } = await import('../src/plugins/ServerPluginClient.js');
const { state } = await import('../src/core/StateManager.js');

function createElement() {
    const classes = new Set();
    const el = { children: [], style: {}, _text: '' };
    Object.defineProperty(el, 'className', {
        set: (v) => {
            v.split(' ').forEach((c) => classes.add(c));
        }
    });
    Object.defineProperty(el, 'textContent', {
        get: () => el._text + el.children.map((c) => c.textContent).join('|'),
        set: (v) => {
            el._text = v;
            el.children = [];
        }
    });
    el.classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) };
    el.addEventListener = () => {};
    el.querySelector = (selector) => el.find(selector.slice(1))[0] || null;
    el.appendChild = (child) => el.children.push(child);
    el.find = (name) => [
        ...el.children.filter((c) => c.classList.contains(name)),
        ...el.children.flatMap((c) => c.find(name))
    ];
    return el;
}

/** A fresh plugin, with a clock that only moves when told to. */
function load() {
    const source = readFileSync(new URL('../src/plugins/installed/xray/index.js', import.meta.url), 'utf8')
        .replace(/^import .*;\r?\n/gm, '')
        .replace('export default', 'return');
    const timers = new Map();
    let next = 1;
    const plugin = new Function('i18n', 'jellyfinApi', 'document', 'setInterval', 'clearInterval', source)(
        { t: (key) => key },
        { getImageUrl: (id, type) => `/Items/${id}/Images/${type}` },
        { createElement },
        (tick) => timers.set(next, tick) && next++,
        (id) => timers.delete(id)
    );
    return { plugin, timers, tick: () => timers.forEach((run) => run()) };
}

function createApi(answer, { stored = {}, seconds = 0, paused = false, sourceId = 'version' } = {}) {
    const player = {
        seconds,
        paused,
        getCurrentPositionTicks: () => player.seconds * 10000000,
        isPaused: () => player.paused,
        getCurrentMediaSource: () => (sourceId ? { Id: sourceId } : null)
    };
    const api = {
        player,
        calls: [],
        panels: [],
        visible: null,
        getStorage: () => ({ get: (k) => stored[k] ?? null, set: (k, v) => (stored[k] = String(v)) }),
        setOSDWidgetVisible: (id, visible) => (api.visible = visible),
        addOSDButton: (button) => {
            api.button = { ...button, el: createElement() };
            return api.button.el;
        },
        log: { info() {}, debug() {} },
        t: (key, args) => [key, ...(args || [])].join(' '),
        getPlayer: () => player,
        addOSDWidget: (widget) => {
            api.widget = widget;
            api.panels.push(widget.render());
        },
        serverPlugins: {
            call: (endpoint) => {
                api.calls.push(endpoint);
                return answer(endpoint);
            }
        }
    };
    return api;
}

const settle = () => new Promise((resolve) => setTimeout(resolve));
const film = { Id: 'film', Type: 'Movie' };
const data = {
    People: [{ Id: 'a', Name: 'Ann', Role: 'Spy' }, { Name: 'Bob' }],
    Scenes: [
        { Start: 0, End: 10, People: [0] },
        { Start: 20, End: 30, People: [1, 0] }
    ]
};

test('the panel follows the scene, also while paused', async () => {
    const { plugin, tick } = load();
    const api = createApi(async () => data);
    plugin.onPlayerStart(film, api);
    await settle();
    const [panel] = api.panels;

    assert.deepEqual(api.calls, ['/XRay/Items/version']);
    assert.equal(panel.textContent, 'XRayInThisScene||Ann|Spy');
    assert.equal(panel.find('xray-photo')[0].style.backgroundImage, 'url("/Items/a/Images/Primary")');
    assert.equal(api.visible, true);
    assert.equal(panel.classList.contains('is-paused'), false);

    api.player.seconds = 15;
    tick();
    assert.equal(api.visible, false);

    api.player.seconds = 20;
    api.player.paused = true;
    tick();
    assert.deepEqual(
        panel.find('xray-name').map((e) => e.textContent),
        ['Bob', 'Ann']
    );
    assert.equal(api.visible, true);
    assert.equal(panel.classList.contains('is-paused'), true);
});

test('the names stay while the panel fades out into a scene with nobody in it', async () => {
    const { plugin, tick } = load();
    const api = createApi(async () => ({ ...data, Scenes: [data.Scenes[0], { Start: 10, End: 20, People: [] }] }));
    plugin.onPlayerStart(film, api);
    await settle();
    const [panel] = api.panels;

    api.player.seconds = 15;
    tick();
    assert.equal(api.visible, false);
    assert.equal(panel.textContent, 'XRayInThisScene||Ann|Spy');
});

test('the list stays as it is while the remote is in it', async () => {
    const { plugin, tick } = load();
    const api = createApi(async () => data);
    plugin.onPlayerStart(film, api);
    await settle();
    const [panel] = api.panels;
    const [ann] = panel.find('xray-person');
    assert.equal(api.widget.list, true);

    ann.classList.add('focused');
    api.player.seconds = 20;
    tick();
    assert.equal(panel.find('xray-person')[0], ann);
    assert.equal(panel.classList.contains('is-browsing'), true);

    ann.classList.remove('focused');
    tick();
    assert.equal(panel.find('xray-person').length, 2);
    assert.equal(panel.classList.contains('is-browsing'), false);
});

test('everyone in a long scene is listed', async () => {
    const { plugin } = load();
    const People = Array.from({ length: 19 }, (_, i) => ({ Name: `P${i}` }));
    const api = createApi(async () => ({ People, Scenes: [{ Start: 0, End: 10, People: People.map((_, i) => i) }] }));
    plugin.onPlayerStart(film, api);
    await settle();
    assert.equal(api.panels[0].find('xray-name').length, 19);
});

test('the button turns the list on and off and is remembered', async () => {
    const stored = {};
    const first = load();
    const api = createApi(async () => data, { stored });
    first.plugin.onPlayerStart(film, api);
    await settle();
    assert.equal(api.visible, true);
    assert.equal(api.button.el.classList.contains('xray-off'), false);

    api.button.onSelect();
    assert.equal(api.visible, false);
    assert.equal(api.button.el.classList.contains('xray-off'), true);

    const later = createApi(async () => data, { stored });
    load().plugin.onPlayerStart(film, later);
    await settle();
    assert.equal(later.visible, false);
    assert.equal(later.button.el.classList.contains('xray-off'), true);
    later.button.onSelect();
    assert.equal(later.visible, true);
});

test('a late answer for an earlier title is ignored', async () => {
    const { plugin, timers } = load();
    const answers = [];
    const api = createApi(() => new Promise((resolve) => answers.push(resolve)));
    plugin.onPlayerStart(film, api);
    plugin.onPlayerStart({ Id: 'next', Type: 'Episode' }, api);
    answers[0](data);
    await settle();
    assert.equal(api.panels.length, 0);

    answers[1](data);
    await settle();
    assert.equal(api.panels.length, 1);
    assert.equal(timers.size, 1);
    plugin.onPlayerStop(api);
    assert.equal(timers.size, 0);
});

test('nothing happens without X-Ray data or for other kinds of media', async () => {
    const { plugin, timers } = load();
    const missing = createApi(
        async () => {
            throw Object.assign(new Error('Not found'), { status: 404 });
        },
        { sourceId: null }
    );
    plugin.onPlayerStart(film, missing);
    await settle();
    assert.deepEqual(missing.calls, ['/XRay/Items/film']);
    plugin.onPlayerStart({ Id: 'song', Type: 'Audio' }, missing);
    await settle();
    assert.equal(missing.calls.length, 1);
    assert.equal(missing.panels.length + timers.size, 0);
});

test('the server plugin is detected for everyone', async () => {
    const detect = async (isAdmin, get) => {
        serverPluginClient.reset();
        state.set('user:data', { Policy: { IsAdministrator: isAdmin } });
        serverPluginClient.init({ get, getPlugins: () => get('/Plugins') });
        return serverPluginClient.isPluginAvailable('xray');
    };
    const notFound = async () => {
        throw Object.assign(new Error('Not found'), { status: 404 });
    };

    const viewer = await detect(false, async (url) => (url === '/XRay/Info' ? { Version: '0.1.11' } : notFound()));
    assert.equal(viewer.available, true);
    assert.equal((await detect(false, notFound)).available, false);
    const admin = await detect(true, async (url) =>
        url === '/Plugins' ? [{ Name: 'X-Ray', Id: 'guid', Status: 'Active' }] : notFound()
    );
    assert.equal(admin.available, true);
});

test('a server that does not answer is asked again later, instead of turning the plugin off', async () => {
    state.set('user:data', { Policy: { IsAdministrator: false } });

    // Simulate a transient outage followed by recovery without wiping the whole client
    let online = false;
    const get = async () => {
        if (!online) throw new Error('Server unreachable');
        return {};
    };
    serverPluginClient.reset();
    serverPluginClient.init({ get, getPlugins: get });

    // First probe fails with no HTTP status and should be cached as deferred
    const result = await serverPluginClient.isPluginAvailable('xray');
    assert.equal(result.available, false);
    assert.equal(result.deferred, true);

    // Clear only the deferred cache entry, matching PluginManager's retry flow
    online = true;
    const cached = serverPluginClient._availabilityCache.get('xray');
    assert.equal(cached?.deferred, true);
    serverPluginClient._availabilityCache.delete('xray');
    assert.equal((await serverPluginClient.isPluginAvailable('xray')).available, true);

    // Unexpected 4xx errors (other than 401/403/404) should NOT be deferred
    const badRequest = async () => {
        throw Object.assign(new Error('Bad Request'), { status: 400 });
    };
    serverPluginClient.reset();
    serverPluginClient.init({ get: badRequest, getPlugins: badRequest });
    const clientErr = await serverPluginClient.isPluginAvailable('xray');
    assert.equal(clientErr.available, false);
    assert.equal(clientErr.deferred, undefined);
});

test('a server that answers with 5xx is asked again later too', async () => {
    state.set('user:data', { Policy: { IsAdministrator: false } });
    const serverError = async () => {
        throw Object.assign(new Error('Internal Server Error'), { status: 500 });
    };
    serverPluginClient.reset();
    serverPluginClient.init({ get: serverError, getPlugins: serverError });

    const result = await serverPluginClient.isPluginAvailable('xray');
    assert.equal(result.available, false);
    assert.equal(result.deferred, true);
});

test('a server that never recovers is asked a few times, then left alone', async () => {
    state.set('user:data', { Policy: { IsAdministrator: false } });

    let requests = 0;
    const serverError = async () => {
        requests++;
        throw Object.assign(new Error('Internal Server Error'), { status: 500 });
    };
    serverPluginClient.reset();
    serverPluginClient.init({ get: serverError, getPlugins: serverError });

    // Each playback start clears the deferred placeholder and probes again
    const probeAtPlayback = async () => {
        serverPluginClient._availabilityCache.delete('xray');
        return serverPluginClient.isPluginAvailable('xray');
    };

    assert.equal((await serverPluginClient.isPluginAvailable('xray')).deferred, true);
    assert.equal((await probeAtPlayback()).deferred, true);

    // Third failure in a row: stop deferring, so the cached result is kept from now on
    const last = await probeAtPlayback();
    assert.equal(last.available, false);
    assert.equal(last.deferred, undefined);
    assert.equal(requests, 3);

    // A plain check no longer reaches the server
    assert.equal((await serverPluginClient.isPluginAvailable('xray')).available, false);
    assert.equal(requests, 3);
});

test('a server that comes back within the retry budget is detected again', async () => {
    state.set('user:data', { Policy: { IsAdministrator: false } });

    let online = false;
    const get = async () => {
        if (!online) throw Object.assign(new Error('Bad Gateway'), { status: 502 });
        return { Version: '0.1.11' };
    };
    serverPluginClient.reset();
    serverPluginClient.init({ get, getPlugins: get });

    assert.equal((await serverPluginClient.isPluginAvailable('xray')).deferred, true);

    // Second attempt succeeds — the failure streak is forgotten
    online = true;
    serverPluginClient._availabilityCache.delete('xray');
    assert.equal((await serverPluginClient.isPluginAvailable('xray')).available, true);
    assert.equal(serverPluginClient._transientProbeFailures.get('xray'), undefined);
});
