import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/plugins/installed/local-intros/index.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '')
    .replace('export default ', 'globalThis.plugin = ');
const plugin = vm.runInNewContext(`${source}\nplugin`, {
    logger: { create: () => ({ info() {}, error() {} }) }
});

function deferred() {
    let resolve;
    const promise = new Promise((res) => (resolve = res));
    return { promise, resolve };
}

function createPlayback() {
    const item = { Id: 'movie', Type: 'Movie' };
    let current = item;
    let active = true;
    const lookups = [];
    const details = [];
    const injected = [];
    const introResponse = deferred();
    const detailResponse = deferred();
    const api = {
        getIntros(id) {
            lookups.push(id);
            return introResponse.promise;
        },
        getItem(id) {
            details.push(id);
            return detailResponse.promise;
        },
        playQueue: {
            getCurrentItem: () => current,
            injectPreRoll(items) { injected.push(...items); }
        }
    };
    return {
        item, api, introResponse, detailResponse, lookups, details, injected,
        context: { isCurrent: () => active },
        leave() { active = false; },
        replace() { current = { Id: 'new-movie', Type: 'Movie' }; }
    };
}

const completeIntro = {
    Id: 'full',
    Name: 'First intro',
    RunTimeTicks: 100000,
    Chapters: [],
    MediaSources: [{ Id: 'full-source', MediaStreams: [{ Type: 'Video' }] }]
};

test('Local Intros reuses full DTOs and preserves the server order when a partial DTO needs details', async () => {
    const playback = createPlayback();
    const { api, item, context, lookups, details, injected } = playback;
    const prepare = plugin.prepareItemPlayback(item, api, context);
    playback.introResponse.resolve({ Items: [completeIntro, { Id: 'partial' }] });
    playback.detailResponse.resolve({ Id: 'partial', Name: 'Second intro' });
    await prepare;

    assert.deepEqual(lookups, ['movie']);
    assert.deepEqual(details, ['partial']);
    assert.deepEqual(injected.map((intro) => intro.Id), ['full', 'partial']);
    assert.ok(injected.every((intro) => intro.isIntro));
    assert.equal(completeIntro.isIntro, undefined);
    assert.equal(item._localIntrosInjected, true);
});

test('Local Intros skips the provider on resume, and leaves a cancelled lookup uncommitted', async () => {
    const playback = createPlayback();
    const { item, api, context, lookups, details, injected } = playback;
    await plugin.prepareItemPlayback(item, api, { ...context, resumePosition: 1 });
    assert.deepEqual(lookups, []);

    const prepare = plugin.prepareItemPlayback(item, api, context);
    playback.leave();
    playback.introResponse.resolve({ Items: [{ Id: 'partial' }] });
    await prepare;
    assert.deepEqual(details, []);
    assert.deepEqual(injected, []);
    assert.equal(item._localIntrosInjected, undefined);
});

test('Local Intros cannot inject details that arrive after the queue item changes', async () => {
    const playback = createPlayback();
    const { item, api, context, details, injected } = playback;
    const prepare = plugin.prepareItemPlayback(item, api, context);
    playback.introResponse.resolve({ Items: [{ Id: 'partial' }] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(details, ['partial']);
    playback.replace();
    playback.detailResponse.resolve({ Id: 'partial', Name: 'Intro' });
    await prepare;
    assert.deepEqual(injected, []);
});
