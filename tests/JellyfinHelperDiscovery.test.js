import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function loadClass(path, name, globals) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8')
        .replace(/^import .*;\r?\n/gm, '')
        .replace(/^export default .*;$/gm, '')
        .replace(/^export const /gm, 'const ');
    return runInNewContext(`${source}\n${name}`, {
        logger: { create: () => ({ debug() {}, warn() {} }) },
        ...globals
    });
}

function deferred() {
    let resolve;
    const promise = new Promise((finish) => {
        resolve = finish;
    });
    return { promise, resolve };
}

test('Trakt Trending renders while the personal feed is pending', async () => {
    const started = [];
    const personal = deferred();
    const trending = deferred();
    const body = { setAttribute() {}, removeAttribute() {} };
    const DiscoveryPage = loadClass('../src/pages/JellyfinHelperDiscoveryPage.js', 'JellyfinHelperDiscoveryPage', {
        Page: class {
            $(selector) {
                assert.equal(selector, '#jfh-body');
                return body;
            }
        },
        focusManager: { unregister() {} },
        i18n: { t: (key) => key },
        jellyfinHelper: {
            getTraktPersonal: () => {
                started.push('personal');
                return personal.promise;
            },
            getTraktTrending: () => {
                started.push('trending');
                return trending.promise;
            }
        }
    });
    const page = new DiscoveryPage();
    const rendered = [];
    page._renderStateMessage = () => {};
    page._renderTabContent = (tab) => rendered.push(tab);
    page._warmTraktTabs();
    assert.deepEqual(started, ['personal', 'trending']);

    const personalLoad = page._loadTab('trakt');
    const trendingLoad = page._loadTab('trakt-trending');
    trending.resolve({ result: {} });
    await trendingLoad;
    personal.resolve({ linked: true, result: {} });
    await personalLoad;
    assert.deepEqual(rendered, ['trakt-trending']);
});

test('the feed keeps all server recommendations and an invalidated request cannot replace it', async () => {
    const requests = [];
    const JellyfinHelperClient = loadClass('../src/api/jellyfinHelperClient.js', 'JellyfinHelperClient', {
        api: {
            get(endpoint, params) {
                const response = deferred();
                requests.push({ endpoint, params, ...response });
                return response.promise;
            }
        },
        eventBus: { on() {} }
    });
    const client = new JellyfinHelperClient();
    const stale = client.getForYou();
    const shared = client.getForYou();
    await Promise.resolve();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].params, undefined);

    client.invalidateFeedCache();
    const fresh = client.getForYou();
    await Promise.resolve();
    const recommendations = Array.from({ length: 20 }, (_, index) => ({ tmdbId: index + 2 }));
    requests[1].resolve({ recommendations });
    await fresh;
    requests[0].resolve({ recommendations: [{ tmdbId: 1 }] });
    await Promise.all([stale, shared]);

    const cached = await client.getForYou();
    assert.deepEqual(Array.from(cached.recommendations, (item) => item.tmdbId), recommendations.map((item) => item.tmdbId));
    assert.equal(requests.length, 2);
});
