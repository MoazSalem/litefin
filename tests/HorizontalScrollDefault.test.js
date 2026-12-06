import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * ============================================================================
 * Scroll Animation Mode Default Test Suite
 * ============================================================================
 * Validates that:
 * 1. PerformanceTab offers the compositor camera first (where supported), then
 *    Smooth ('native'), and shows the controller's resolved defaults.
 * 2. ScrollController defaults to the camera on modern-tier TVs with Web Animations and to
 *    'native' (Smooth) everywhere else, for both axes.
 * 3. VirtualCardRow resolves the horizontal mode through ScrollController.
 * ============================================================================
 */

test('PerformanceTab: camera first, then smooth, with the controller defaults', () => {
    const tabPath = path.resolve('src/pages/settings/tabs/PerformanceTab.js');
    const tabSource = readFileSync(tabPath, 'utf8');

    assert.match(
        tabSource,
        /'horizontal-scroll-mode-select'[\s\S]*?\[\s*\.\.\.cameraOption,\s*\{\s*value:\s*'native',\s*label:\s*i18n\.t\('ScrollModeNative'\)/,
        'PerformanceTab must list the camera option first and Smooth (native) next'
    );
    assert.match(tabSource, /cameraOption\s*=\s*isCameraSupported\(\)/, 'camera option only where supported');
    assert.match(tabSource, /horizScrollMode\s*=\s*scrollController\.getHorizontalScrollMode\(\)/);
    assert.match(tabSource, /vertScrollMode\s*=\s*scrollController\.getVerticalScrollMode\(\)/);
});

test('ScrollController: camera on modern-tier TVs with Web Animations, native elsewhere', () => {
    const controllerPath = path.resolve('src/ui/ScrollController.js');
    const controllerSource = readFileSync(controllerPath, 'utf8');

    assert.match(
        controllerSource,
        /_defaultScrollMode\(\)\s*\{\s*const modern = !platformInfo\.isLegacyEngine && platformInfo\.layoutTier === 'modern';\s*return platformInfo\.isTv && modern && isCameraSupported\(\) \? 'camera' : 'native';/,
        'default mode must be camera only on modern-tier TVs that support it'
    );
    assert.match(controllerSource, /getVerticalScrollMode\(\)\s*\{[\s\S]*?return this\._defaultScrollMode\(\);/);
    assert.match(
        controllerSource,
        /getHorizontalScrollMode\(\)\s*\{[\s\S]*?if \(this\._defaultScrollMode\(\) === 'camera'\) return 'camera';[\s\S]*?return 'native';/
    );
});

test('VirtualCardRow: horizontal scroll mode comes from ScrollController', () => {
    const rowPath = path.resolve('src/components/VirtualCardRow.js');
    const rowSource = readFileSync(rowPath, 'utf8');

    assert.match(rowSource, /horizontalScrollMode\s*=\s*scrollController\.getHorizontalScrollMode\(\)/);
    assert.doesNotMatch(rowSource, /storage\.getItem\('pref:horizontalScrollMode'\)/);
});
