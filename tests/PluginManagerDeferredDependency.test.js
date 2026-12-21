import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

/**
 * ============================================================================
 * PluginManager: Deferred Server Dependency Test Suite
 * ============================================================================
 * Non-admin users cannot probe most server plugins at startup (the probe needs
 * an itemId), so the plugin stays enabled with dependencyDeferred = true and is
 * re-checked at playback start. These tests cover that re-check path end to end,
 * including the rule that only a deferred placeholder cache entry may be
 * cleared — a confirmed available result must be kept.
 * ============================================================================
 */

// PluginManager's app imports, stubbed so the module loads in Node. The real
// ServerPluginClient is kept so the cache entry shape under test is the real one.
const STUBS = {
    'Logger.js': 'export const logger = { create: () => ({ info() {}, warn() {}, error() {}, debug() {} }) };',
    'StorageService.js': 'export const storage = { getItem: () => null, setItem() {} };',
    'PluginAPI.js': 'export default class PluginAPI {}'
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
const { serverPluginClient } = await import('../src/plugins/ServerPluginClient.js');
const { state } = await import('../src/core/StateManager.js');

/** A PluginManager holding one already-loaded plugin that waits on a server dependency. */
function setup(dep) {
    const pm = new PluginManager();
    const plugin = {
        id: dep,
        serverDependency: dep,
        initCalls: 0,
        async init() {
            this.initCalls++;
        }
    };
    const entry = { plugin, api: { _osdWidgetHost: null }, enabled: true, dependencyDeferred: true };
    pm._plugins.set(dep, entry);
    return { pm, entry, plugin };
}

const ITEM = { Id: 'ep-1', Name: 'Episode 1', Type: 'Episode' };

test('a deferred dependency is re-probed at playback, confirmed and initialized', async () => {
    state.set('user:data', { Policy: { IsAdministrator: false } });
    let online = false;
    const get = async () => {
        if (!online) throw new Error('Server unreachable');
        return { Version: '0.1.11' };
    };
    serverPluginClient.reset();
    serverPluginClient.init({ get, getPlugins: get });

    // Startup probe: server unreachable, so the result is cached as deferred
    assert.equal((await serverPluginClient.isPluginAvailable('xray')).deferred, true);

    const { pm, entry, plugin } = setup('xray');
    online = true;
    await pm.notifyPlayerStart(ITEM, null, null);

    assert.equal(entry.enabled, true);
    assert.equal(entry.dependencyDeferred, false);
    assert.equal(plugin.initCalls, 1);
    assert.equal(serverPluginClient._availabilityCache.get('xray').available, true);
});

test('a confirmed available result is not thrown away at playback', async () => {
    state.set('user:data', { Policy: { IsAdministrator: false } });
    let requests = 0;
    const get = async () => {
        requests++;
        return { Version: '0.1.11' };
    };
    serverPluginClient.reset();
    serverPluginClient.init({ get, getPlugins: get });

    // The dependency was already confirmed (e.g. from Settings → Plugins) before playback
    assert.equal((await serverPluginClient.isPluginAvailable('xray')).available, true);
    assert.equal(requests, 1);

    const { pm, entry } = setup('xray');
    await pm.notifyPlayerStart(ITEM, null, null);

    // The cached available:true entry was reused — no extra request, no re-deferral
    assert.equal(requests, 1);
    assert.equal(entry.enabled, true);
    assert.equal(entry.dependencyDeferred, false);
});

test('a probe that is still deferred at playback keeps the plugin enabled', async () => {
    state.set('user:data', { Policy: { IsAdministrator: false } });
    const notFound = async () => {
        throw Object.assign(new Error('Not found'), { status: 404 });
    };
    serverPluginClient.reset();
    serverPluginClient.init({ get: notFound, getPlugins: notFound });

    // Startup without an item cannot probe intro-skipper
    assert.equal((await serverPluginClient.isPluginAvailable('intro-skipper')).deferred, true);

    const { pm, entry, plugin } = setup('intro-skipper');

    // A Series item cannot be probed either, so the check defers again
    await pm.notifyPlayerStart({ Id: 'series-1', Name: 'Show', Type: 'Series' }, null, null);

    assert.equal(entry.enabled, true);
    assert.equal(entry.dependencyDeferred, true);
    assert.equal(plugin.initCalls, 0);
    assert.equal(serverPluginClient._availabilityCache.get('intro-skipper').deferred, true);
});

test('a plugin whose server dependency is reported missing at playback is disabled', async () => {
    state.set('user:data', { Policy: { IsAdministrator: false } });
    let online = false;
    const get = async () => {
        if (!online) throw new Error('Server unreachable');
        throw Object.assign(new Error('Not found'), { status: 404 });
    };
    serverPluginClient.reset();
    serverPluginClient.init({ get, getPlugins: get });

    // Startup probe was deferred because the server was still starting up
    assert.equal((await serverPluginClient.isPluginAvailable('xray')).deferred, true);

    const { pm, entry, plugin } = setup('xray');
    online = true;

    // At playback the server answers cleanly: the plugin endpoint is simply not there
    await pm.notifyPlayerStart(ITEM, null, null);

    assert.equal(entry.enabled, false);
    assert.equal(entry.dependencyDeferred, false);
    assert.equal(plugin.initCalls, 0);
});
