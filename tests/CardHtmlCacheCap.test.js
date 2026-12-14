import assert from 'node:assert/strict';
import test from 'node:test';

// Polyfill window, document, and localStorage for Node testing
// (same faithful boundary mocks as AnimeBadgesCardRenderer.test.js).
if (typeof globalThis.window === 'undefined') {
    globalThis.window = { location: { origin: 'http://localhost' } };
}
if (typeof globalThis.localStorage === 'undefined') {
    const store = new Map();
    globalThis.localStorage = {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear(),
        length: 0,
        key: () => null
    };
}
if (typeof globalThis.document === 'undefined') {
    globalThis.document = {
        createElement: () => ({ canPlayType: () => '', setAttribute: () => {} }),
        querySelector: () => null,
        querySelectorAll: () => [],
        documentElement: {
            getAttribute: () => 'classic',
            setAttribute: () => {},
            style: {}
        },
        head: { appendChild: () => {} },
        addEventListener: () => {},
        removeEventListener: () => {}
    };
}
if (typeof globalThis.__APP_VERSION__ === 'undefined') {
    globalThis.__APP_VERSION__ = '1.0.0';
}

const { default: CardRenderer } = await import('../src/utils/CardRenderer.js');

function movie(i) {
    return { Id: `cap-${i}`, Type: 'Movie', Name: `Title ${i}` };
}

test('CardRenderer HTML cache stays bounded when rendering a large library', () => {
    CardRenderer.clearCache();

    let lastHtml = '';
    for (let i = 0; i < 1200; i++) {
        lastHtml = CardRenderer.createCardHtml(movie(i), {});
    }

    assert.ok(lastHtml.includes('Title 1199'), 'most recent card must render correctly');
    assert.equal(
        CardRenderer._htmlCache.size,
        500,
        `HTML cache must plateau at exactly its 500-entry cap, got ${CardRenderer._htmlCache.size} after 1200 renders`
    );
    // FIFO boundary: the newest 500 entries are retained, older ones evicted.
    assert.ok(CardRenderer._htmlCache.has('cap-1199:0:0'), 'newest entry retained');
    assert.ok(CardRenderer._htmlCache.has('cap-700:0:0'), 'oldest retained entry present');
    assert.ok(!CardRenderer._htmlCache.has('cap-699:0:0'), 'entry just past the cap was evicted');
});

test('CardRenderer still serves correct HTML for evicted and cached items', () => {
    CardRenderer.clearCache();
    for (let i = 0; i < 600; i++) {
        CardRenderer.createCardHtml(movie(i), {});
    }

    // Most recent item: served (from cache or regeneration), must be correct.
    const recentHtml = CardRenderer.createCardHtml(movie(599), {});
    assert.ok(recentHtml.includes('Title 599'));

    // Oldest item: evicted from the bounded cache, must regenerate correctly.
    const oldestHtml = CardRenderer.createCardHtml(movie(0), {});
    assert.ok(oldestHtml.includes('Title 0'));

    // Cache remains bounded after the extra renders above.
    assert.ok(CardRenderer._htmlCache.size <= 500, `cache grew to ${CardRenderer._htmlCache.size}`);
});

test('CardRenderer HTML cache holds small render sets intact', () => {
    CardRenderer.clearCache();
    CardRenderer.createCardHtml(movie(1), {});
    CardRenderer.createCardHtml(movie(2), {});
    CardRenderer.createCardHtml(movie(3), {});
    assert.equal(CardRenderer._htmlCache.size, 3);
});
