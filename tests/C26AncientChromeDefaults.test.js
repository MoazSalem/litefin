import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * ============================================================================
 * c26 / Ancient Chrome (< 32) Default Settings Verification Test Suite
 * ============================================================================
 * Verifies that when targeting ancient Chrome / WebKit (c26 quirks), unconfigured
 * preferences default to:
 *   - pref:mediaRowsLayout = 'classic'
 *   - pref:heroCarousel = false
 *   - litefin:themeMode = 'classic-dark'
 *   - litefin:lowVramMode = true
 *   - litefin:disableBlurhash = true (BlurHash off)
 *   - pref:scrollSmoothingDuration = 'instant' & pref:scrollPhysics = 'easing'
 * While modern engines keep their normal defaults and explicit user overrides
 * always take precedence.
 * ============================================================================
 */

// ----------------------------------------------------------------------------
// Minimal DOM & Storage Mocks (before importing app modules)
// ----------------------------------------------------------------------------
const storageMap = new Map();
globalThis.localStorage = {
    getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, val) => storageMap.set(key, String(val)),
    removeItem: (key) => storageMap.delete(key),
    clear: () => storageMap.clear()
};

const docAttrs = new Map();
const makeDummyEl = () => ({
    style: { setProperty: () => {}, removeProperty: () => {} },
    classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
    setAttribute: () => {},
    getAttribute: () => null,
    appendChild: () => {},
    querySelector: () => null,
    querySelectorAll: () => []
});

globalThis.document = {
    documentElement: {
        style: { setProperty: () => {}, removeProperty: () => {} },
        setAttribute: (k, v) => docAttrs.set(k, String(v)),
        getAttribute: (k) => docAttrs.get(k) || null,
        hasAttribute: (k) => docAttrs.has(k),
        removeAttribute: (k) => docAttrs.delete(k),
        classList: { add: () => {}, remove: () => {}, contains: () => false },
        dir: 'ltr'
    },
    body: {
        classList: { add: () => {}, remove: () => {}, contains: () => false },
        appendChild: () => {}
    },
    head: { appendChild: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: makeDummyEl,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => []
};

globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1920,
    innerHeight: 1080,
    location: { protocol: 'http:', href: 'http://localhost/' },
    localStorage: globalThis.localStorage
};

// Default to a modern Chrome UA; individual tests override navigator.userAgent
let currentUA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';
Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
        get userAgent() {
            return currentUA;
        }
    }
});

// Dynamic imports after globals are in place
const { normalizeScrollPhysics, resolveScrollSmoothingDuration } = await import(
    '../src/ui/SpringPhysics.js'
);
const { platformInfo } = await import('../src/utils/PlatformInfo.js');
const { storage } = await import('../src/utils/StorageService.js');
const { layoutManager } = await import('../src/ui/LayoutManager.js');

test('SpringPhysics: c26 / ancient Chrome defaults to instant scrolling with classic easing', () => {
    // Ancient Chrome (isAncientChrome = true) with no stored preference
    assert.equal(normalizeScrollPhysics(null, 'easing'), 'easing');
    assert.equal(resolveScrollSmoothingDuration(null, true), 'instant');

    // Modern Chrome (isAncientChrome = false) with no stored preference
    assert.equal(normalizeScrollPhysics(null, 'spring'), 'spring');
    assert.equal(resolveScrollSmoothingDuration(null, false), 'smooth');

    // Explicit user overrides must always win regardless of platform
    assert.equal(normalizeScrollPhysics('spring', 'easing'), 'spring');
    assert.equal(resolveScrollSmoothingDuration('smooth', true), 'smooth');
});

const clearPrefs = () => {
    for (const k of [
        'pref:mediaRowsLayout',
        'pref:heroCarousel',
        'litefin:themeMode',
        'litefin:lowVramMode',
        'litefin:disableBlurhash'
    ]) {
        storage.removeItem(k);
    }
    storageMap.clear();
    docAttrs.clear();
};

test('LayoutManager: c26 / ancient Chrome applies classic, hero-off, classic-dark, low-vram, blurhash-off defaults', () => {
    clearPrefs();
    currentUA = 'Mozilla/5.0 (SmartHub; Tizen 2.4) AppleWebKit/537.36 Chrome/26.0.1410.64 Safari/537.36';

    assert.equal(platformInfo.isAncientChrome, true, 'Chrome 26 must be detected as isAncientChrome');
    layoutManager.init();

    // Verify all c26 defaults
    assert.equal(layoutManager.getMediaRowsLayout(), 'classic');
    assert.equal(layoutManager.isHeroCarouselEnabled(), false);
    assert.equal(layoutManager.getThemeMode(), 'classic-dark');
    assert.equal(layoutManager.getLowVramMode(), true);
    assert.equal(layoutManager.getDisableBlurhash(), true);
    assert.equal(docAttrs.get('data-layout-quirks'), 'c26');
});

test('LayoutManager: c26 respects explicit user overrides in storage', () => {
    clearPrefs();
    currentUA = 'Mozilla/5.0 (SmartHub; Tizen 2.4) AppleWebKit/537.36 Chrome/26.0.1410.64 Safari/537.36';

    // Simulate user explicitly overriding each c26 default
    storage.setItem('pref:mediaRowsLayout', 'modern');
    storage.setItem('pref:heroCarousel', 'true');
    storage.setItem('litefin:themeMode', 'black');
    storage.setItem('litefin:lowVramMode', 'false');
    storage.setItem('litefin:disableBlurhash', 'false');

    layoutManager.init();

    assert.equal(layoutManager.getMediaRowsLayout(), 'modern');
    assert.equal(layoutManager.isHeroCarouselEnabled(), true);
    assert.equal(layoutManager.getThemeMode(), 'black');
    assert.equal(layoutManager.getLowVramMode(), false);
    assert.equal(layoutManager.getDisableBlurhash(), false);
});

test('LayoutManager: modern Chrome preserves normal defaults', () => {
    clearPrefs();
    currentUA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';

    assert.equal(platformInfo.isAncientChrome, false);
    layoutManager.init();

    assert.equal(layoutManager.getMediaRowsLayout(), 'modern');
    assert.equal(layoutManager.isHeroCarouselEnabled(), true);
    assert.equal(layoutManager.getThemeMode(), 'black');
    assert.equal(layoutManager.getLowVramMode(), false);
    assert.equal(layoutManager.getDisableBlurhash(), false);
});
