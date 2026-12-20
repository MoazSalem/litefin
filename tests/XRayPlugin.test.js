import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * ============================================================================
 * X-Ray Plugin Test Suite
 * ============================================================================
 * The panel must follow the scene and the pause state, ask for the version of
 * the title that is playing, and ignore answers for a title played earlier.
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
    Object.defineProperty(el, 'className', { set: (v) => v.split(' ').forEach((c) => classes.add(c)) });
    Object.defineProperty(el, 'textContent', {
        get: () => el._text + el.children.map((c) => c.textContent).join('|'),
        set: (v) => {
            el._text = v;
            el.children = [];
        }
    });
    el.classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) };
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

function createApi(answer, { seconds = 0, paused = false, sourceId = 'version' } = {}) {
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

const settle = () => new Promise((resolve) => setImmediate(resolve));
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
    assert.equal(panel.classList.contains('has-people'), true);
    assert.equal(panel.classList.contains('is-paused'), false);

    api.player.seconds = 15;
    tick();
    assert.equal(panel.classList.contains('has-people'), false);

    api.player.seconds = 20;
    api.player.paused = true;
    tick();
    assert.deepEqual(
        panel.find('xray-name').map((e) => e.textContent),
        ['Bob', 'Ann']
    );
    assert.equal(panel.classList.contains('has-people'), true);
    assert.equal(panel.classList.contains('is-paused'), true);
});

test('the panel never joins the focus handling of the skip buttons', async () => {
    const { plugin } = load();
    const api = createApi(async () => data);
    plugin.onPlayerStart(film, api);
    await settle();
    assert.equal(api.widget.shouldShow(0), false);
});

test('long lists are cut off with a count', async () => {
    const { plugin } = load();
    const People = Array.from({ length: 9 }, (_, i) => ({ Name: `P${i}` }));
    const api = createApi(async () => ({ People, Scenes: [{ Start: 0, End: 10, People: People.map((_, i) => i) }] }));
    plugin.onPlayerStart(film, api);
    await settle();
    assert.equal(api.panels[0].find('xray-name').length, 6);
    assert.equal(api.panels[0].find('xray-more')[0].textContent, 'XRayMorePeople 3');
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
