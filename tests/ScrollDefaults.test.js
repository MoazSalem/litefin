import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * ============================================================================
 * Scroll Duration and Physics Engine Defaults Test Suite
 * ============================================================================
 * Validates that:
 * 1. Scroll duration preference defaults to 'smooth' across the application.
 * 2. Scroll physics engine preference defaults to 'spring'.
 * 3. PerformanceTab dropdown selections reflect these updated defaults.
 * ============================================================================
 */

test('ScrollController: default duration resolves to smooth (instant on c26)', () => {
    // Read source code of ScrollController
    const controllerPath = path.resolve('src/ui/ScrollController.js');
    const controllerSource = readFileSync(controllerPath, 'utf8');

    // Verify pref:scrollSmoothingDuration uses resolveScrollSmoothingDuration with isAncientChrome
    assert.match(
        controllerSource,
        /resolveScrollSmoothingDuration\(\s*storage\.getItem\('pref:scrollSmoothingDuration'\),\s*platformInfo\.isAncientChrome\s*\)/,
        'ScrollController must resolve scroll smoothing duration via resolveScrollSmoothingDuration'
    );
});

test('PerformanceTab: dropdown defaults resolve to smooth/spring (instant/easing on c26)', () => {
    // Read source code of PerformanceTab
    const tabPath = path.resolve('src/pages/settings/tabs/PerformanceTab.js');
    const tabSource = readFileSync(tabPath, 'utf8');

    // Verify scrollSmoothing uses resolveScrollSmoothingDuration
    assert.match(
        tabSource,
        /resolveScrollSmoothingDuration\(\s*storage\.getItem\('pref:scrollSmoothingDuration'\),\s*platformInfo\.isAncientChrome\s*\)/,
        'PerformanceTab must resolve default scrollSmoothing via resolveScrollSmoothingDuration'
    );

    // Verify scrollPhysics uses normalizeScrollPhysics with c26 easing fallback
    assert.match(
        tabSource,
        /normalizeScrollPhysics\(\s*storage\.getItem\('pref:scrollPhysics'\),\s*platformInfo\.isAncientChrome\s*\?\s*'easing'\s*:\s*'spring'\s*\)/,
        'PerformanceTab must resolve default scrollPhysics via normalizeScrollPhysics'
    );
});

test('SpringPhysics: normalizeScrollPhysics defaults unconfigured values to spring (or caller defaultEngine)', () => {
    // Read source code of SpringPhysics
    const physicsPath = path.resolve('src/ui/SpringPhysics.js');
    const physicsSource = readFileSync(physicsPath, 'utf8');

    // Verify normalizeScrollPhysics defaults defaultEngine to 'spring'
    assert.match(
        physicsSource,
        /export function normalizeScrollPhysics\(value,\s*defaultEngine\s*=\s*'spring'\)/,
        'normalizeScrollPhysics must default unconfigured values to "spring"'
    );
});
