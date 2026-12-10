import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

/**
 * ============================================================================
 * PluginManager: Entry Page Replay Test Suite
 * ============================================================================
 * The plugin manager is initialized after the splash screen is hidden, so the
 * first page mounts before any plugin is loaded. A details page opened from a
 * link, a refresh or a deep link never reached the plugins' onPageLoad, and
 * MDBList ratings did not appear on it until the user navigated away and back.
 *
 * init() now replays the page that is still mounted to the loaded plugins.
 * ============================================================================
 */

// PluginManager's app imports, stubbed so the module loads in Node
const STUBS = {
    'Logger.js': 'export const logger = { create: () => ({ info() {}, warn() {}, error() {}, debug() {} }) };',
    'StorageService.js': 'export const storage = { getItem: () => null, setItem() {} };',
    'ServerPluginClient.js':
        'export const serverPluginClient = { init() {}, reset() {}, _availabilityCache: new Map() };',
    'PluginAPI.js': 'export default class PluginAPI { destroy() {} }',
    'PluginWidgetHost.js': 'export default class PluginWidgetHost { destroy() {} }',
    'EventBus.js': 'export const eventBus = { on: () => () => {}, emit() {} };'
};
register(
    'data:text/javascript,' +
        encodeURIComponent(`
const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(specifier, context, next) {
    for (const name of Object.keys(STUBS)) {
        if (specifier.endsWith('/' + name)) {
            return { url: 'data:text/javascript,' + encodeURIComponent(STUBS[name]), shortCircuit: true };
        }
    }
    return next(specifier, context);
}`)
);

const { default: PluginManager } = await import('../src/plugins/PluginManager.js');

/** A PluginManager whose init() "loads" one fake plugin that records its page loads. */
function setup() {
    const pm = new PluginManager();
    const pageLoads = [];
    const fake = {
        id: 'fake',
        onPageLoad: (pageId, pageEl) => pageLoads.push({ pageId, pageEl })
    };
    pm._loadPlugin = async (entry) => {
        if (!pm._plugins.has('fake')) pm._plugins.set('fake', { plugin: fake, api: {}, enabled: true });
    };
    return { pm, pageLoads };
}

test('A page mounted before init() reaches the plugins once they have loaded', async () => {
    const { pm, pageLoads } = setup();
    const pageEl = { isConnected: true };

    pm.notifyPageLoad('details', pageEl); // Router mounts the entry page: no plugins yet
    assert.equal(pageLoads.length, 0);

    await pm.init({ api: {} });
    assert.deepEqual(pageLoads, [{ pageId: 'details', pageEl }]);
});

test('Pages mounted after init() reach the plugins once (no replay)', async () => {
    const { pm, pageLoads } = setup();
    await pm.init({ api: {} });

    const pageEl = { isConnected: true };
    pm.notifyPageLoad('details', pageEl);
    assert.deepEqual(pageLoads, [{ pageId: 'details', pageEl }]);
});

test('A page left before init() finished is not replayed', async () => {
    const { pm, pageLoads } = setup();
    pm.notifyPageLoad('details', { isConnected: true });
    pm.notifyPageUnload('details');

    await pm.init({ api: {} });
    assert.equal(pageLoads.length, 0);
});

test('A page whose element is gone is not replayed', async () => {
    const { pm, pageLoads } = setup();
    pm.notifyPageLoad('details', { isConnected: false });

    await pm.init({ api: {} });
    assert.equal(pageLoads.length, 0);
});

test('Only the latest page is replayed', async () => {
    const { pm, pageLoads } = setup();
    const homeEl = { isConnected: true };
    const detailsEl = { isConnected: true };
    pm.notifyPageLoad('home', homeEl);
    pm.notifyPageUnload('home');
    pm.notifyPageLoad('details', detailsEl);

    await pm.init({ api: {} });
    assert.deepEqual(pageLoads, [{ pageId: 'details', pageEl: detailsEl }]);
});

test('A plugin that already had the page (it mounted while init() was loading others) gets it once', async () => {
    const pm = new PluginManager();
    const pageLoads = [];
    const pageEl = { isConnected: true };
    const fake = { id: 'fake', onPageLoad: (pageId) => pageLoads.push(pageId) };
    let first = true;
    pm._loadPlugin = async () => {
        if (!first) return;
        first = false;
        pm._plugins.set('fake', { plugin: fake, api: {}, enabled: true });
        // The page mounts after this plugin loaded, while init() is still loading the rest
        pm.notifyPageLoad('details', pageEl);
    };

    await pm.init({ api: {} });
    assert.deepEqual(pageLoads, ['details']);
});

test('notifyPageUnload clears loadedPage and destroy clears _currentPage across re-init', async () => {
    const { pm, pageLoads } = setup();
    const pageEl = { isConnected: true };

    await pm.init({ api: {} });
    pm.notifyPageLoad('details', pageEl);
    assert.equal(pageLoads.length, 1);
    assert.ok(pm.getPlugin('fake').loadedPage);

    pm.notifyPageUnload('details');
    assert.equal(pm.getPlugin('fake').loadedPage, null);

    // Mount a page (simulating a persistent container element) before destroy()
    pm.notifyPageLoad('home', { isConnected: true });
    assert.equal(pageLoads.length, 2);

    pm.destroy();
    await pm.init({ api: {} });
    // Re-init after destroy must not replay the pre-destroy page
    assert.equal(pageLoads.length, 2);
});
