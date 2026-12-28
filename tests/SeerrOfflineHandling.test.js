import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = { location: { hash: '', origin: 'http://localhost' } };
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.__APP_VERSION__ = '1.0.0';

const { api } = await import('../src/api/ApiClient.js');
const { SeerrClient } = await import('../src/api/seerrClient.js');
const { eventBus } = await import('../src/core/EventBus.js');

const serverUrl = 'http://jellyfin.local:8096';
api.setServer(serverUrl);
api._hasLitefinServerPlugin = true;

test('Seerr status timeout does not take a reachable Jellyfin server offline', async (t) => {
    const offlineEvents = [];
    t.after(eventBus.on('api:offline', (event) => offlineEvents.push(event)));

    const serverInfo = { ServerName: 'Jellyfin' };
    let jellyfinOnline = true;
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url === `${serverUrl}/System/Info/Public` && jellyfinOnline) {
            return Response.json(serverInfo);
        }
        throw new DOMException('Request timed out', 'AbortError');
    });

    const client = new SeerrClient();
    assert.equal(await client.isAvailable(), false);
    assert.deepEqual(await api.getPublicInfo(), serverInfo);
    assert.deepEqual(offlineEvents, []);

    jellyfinOnline = false;
    await assert.rejects(api.getPublicInfo(), { name: 'ServerUnreachableError' });
    assert.deepEqual(offlineEvents, [{ url: serverUrl, isTimeout: true }]);
});

test('Seerr read and write transport errors reach their callers without global offline events', async (t) => {
    const offlineEvents = [];
    t.after(eventBus.on('api:offline', (event) => offlineEvents.push(event)));

    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url === `${serverUrl}/Litefin/Seerr/Status`) {
            return Response.json({ configured: true, available: true });
        }
        throw new TypeError('Failed to fetch');
    });

    const client = new SeerrClient();
    const networkError = { name: 'ServerUnreachableError' };
    await assert.rejects(client.details('movie', 1), networkError);
    await assert.rejects(client.createRequest({ mediaType: 'movie', tmdbId: 1 }), networkError);
    await assert.rejects(client.cancelRequest(1), networkError);
    assert.deepEqual(offlineEvents, []);
});
