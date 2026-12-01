import { test } from 'node:test';
import assert from 'node:assert/strict';

// Logger touches browser globals at import time in some builds; stub what it needs
globalThis.window = globalThis.window || globalThis;
globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { splitSelectors, isLive } = await import('../src/utils/CssPruner.js');

function root(attrs) {
    return {
        hasAttribute: (n) => Object.prototype.hasOwnProperty.call(attrs, n),
        getAttribute: (n) => (Object.prototype.hasOwnProperty.call(attrs, n) ? attrs[n] : null)
    };
}

test('splitSelectors keeps commas inside :not() and attribute values', () => {
    assert.deepEqual(splitSelectors('a, b:not(.x, .y) > c, [data-x="1,2"] d'), [
        'a',
        'b:not(.x, .y) > c',
        '[data-x="1,2"] d'
    ]);
});

test('selectors without a leading html gate are always live', () => {
    const r = root({});
    assert.equal(isLive(r, '.media-card'), true);
    assert.equal(isLive(r, '[dir="rtl"] .media-card'), true);
    assert.equal(isLive(r, 'body html[data-x="1"] a'), true);
});

test('html attribute gates follow the current attribute values', () => {
    const r = root({ 'data-layout-media-rows': 'modern', 'data-layout-tier': 'modern', dir: 'ltr' });
    assert.equal(isLive(r, 'html[data-layout-media-rows="modern"] .media-card'), true);
    assert.equal(isLive(r, 'html[data-layout-media-rows="classic"] .media-card'), false);
    assert.equal(isLive(r, 'html[data-layout-tier="ultra-legacy"] .x'), false);
    assert.equal(isLive(r, 'html[dir="rtl"][data-layout-media-rows="modern"] .x'), false);
    assert.equal(isLive(r, 'html[data-layout-media-rows="modern"][dir="ltr"] .x'), true);
    assert.equal(isLive(r, 'html[data-low-vram="true"] *'), false);
    assert.equal(isLive(r, 'html[data-layout-media-rows] .x'), true);
    assert.equal(isLive(r, 'html[data-display-scale] .x'), false);
});

test('prefix, substring and negated gates', () => {
    const r = root({ 'data-layout-sidebar': 'modern-collapsed' });
    assert.equal(isLive(r, 'html[data-layout-sidebar^="modern"] .s'), true);
    assert.equal(isLive(r, 'html[data-layout-sidebar^="classic"] .s'), false);
    assert.equal(isLive(r, 'html[data-layout-sidebar*="collapsed"] .s'), true);
    assert.equal(isLive(r, 'html:not([data-layout-sidebar="modern-collapsed"]) .s'), false);
    assert.equal(isLive(r, 'html:not([data-display-scale]) .s'), true);
    assert.equal(isLive(r, 'html.player-active[data-layout-sidebar="classic"] .s'), false);
});

test('unparseable gates are kept', () => {
    const r = root({});
    assert.equal(isLive(r, 'html[data-x="a" i] .y'), true);
});
