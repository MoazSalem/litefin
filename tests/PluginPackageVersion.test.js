import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolvePluginVersion } from '../scripts/plugin-version.mjs';

/**
 * ============================================================================
 * Litefin Client Plugin: Version and Caching Test Suite
 * ============================================================================
 * 1. Beta (dev) builds were all published as 2.10.20, so Jellyfin never saw a
 *    newer one and kept the first install.
 * 2. meta.json said "2.10.20" while the assembly said 2.10.20.0: Jellyfin lists
 *    the assembly version and looks the plugin up by the meta.json one, so the
 *    dashboard's Uninstall failed.
 * 3. Web client files were served without Cache-Control and keep their names
 *    between builds, so browsers ran old chunks after an update.
 * ============================================================================
 */

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** .NET System.Version ordering: a missing part (-1) sorts below 0. */
function compareDotnetVersions(a, b) {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 4; i++) {
        const x = i < pa.length ? pa[i] : -1;
        const y = i < pb.length ? pb[i] : -1;
        if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
}

test('resolvePluginVersion: stable builds get four parts', () => {
    assert.equal(resolvePluginVersion('2.10.20'), '2.10.20.0');
    assert.equal(resolvePluginVersion('2.10.0', { tagName: 'v2.10.0' }), '2.10.0.0');
    assert.equal(resolvePluginVersion('v2.10.20'), '2.10.20.0');
    assert.equal(resolvePluginVersion('2.10.20.3'), '2.10.20.3');
    // A dev tag doesn't change a stable build
    assert.equal(resolvePluginVersion('2.10.20', { tagName: 'dev-b165-ae74c4a' }), '2.10.20.0');
});

test('resolvePluginVersion: beta builds carry their build number', () => {
    assert.equal(resolvePluginVersion('2.10.20', { isBeta: true, tagName: 'dev-b165-ae74c4a' }), '2.10.20.165');
    assert.equal(resolvePluginVersion('2.10.20', { isBeta: true, tagName: 'dev-b7' }), '2.10.20.7');
    // An explicit build number wins over the tag
    assert.equal(
        resolvePluginVersion('2.10.20', { isBeta: true, tagName: 'dev-b165-ae74c4a', buildNumber: '170' }),
        '2.10.20.170'
    );
    // Beta without a build number (e.g. a local --beta build): four parts, no build number
    assert.equal(resolvePluginVersion('2.10.20', { isBeta: true }), '2.10.20.0');
});

test('resolvePluginVersion: each dev build is newer than the one before, and newer than the old three-part version', () => {
    const b164 = resolvePluginVersion('2.10.20', { isBeta: true, tagName: 'dev-b164-e751ed7' });
    const b165 = resolvePluginVersion('2.10.20', { isBeta: true, tagName: 'dev-b165-ae74c4a' });
    assert.equal(compareDotnetVersions(b165, b164), 1);
    // Installed today as "2.10.20": Jellyfin offers the next build as an update
    assert.equal(compareDotnetVersions(b165, '2.10.20'), 1);
    // A new app version still wins over any build number of the previous one
    assert.equal(
        compareDotnetVersions(resolvePluginVersion('2.10.21', { isBeta: true, tagName: 'dev-b1-abc' }), b165),
        1
    );
});

test('resolvePluginVersion: rejects versions .NET cannot hold', () => {
    assert.throws(() => resolvePluginVersion('2'), /Invalid plugin version/);
    assert.throws(() => resolvePluginVersion('2.10.x'), /Invalid plugin version/);
    assert.throws(() => resolvePluginVersion('2.10.20-beta.1'), /Invalid plugin version/);
    assert.throws(() => resolvePluginVersion('2..20'), /Invalid plugin version/);
    assert.throws(() => resolvePluginVersion('2.10.20.1.2'), /Invalid plugin version/);
    assert.throws(() => resolvePluginVersion('2.70000.0'), /Invalid plugin version/);
    assert.throws(() => resolvePluginVersion('2.10.20', { isBeta: true, buildNumber: '70000' }), /build number/);
    assert.throws(() => resolvePluginVersion('2.10.20', { isBeta: true, buildNumber: '170abc' }), /build number/);
});

test('package-plugin publishes the assembly, meta.json and the manifest with the same version', () => {
    const src = read('../scripts/package-plugin.mjs');
    assert.match(src, /const pluginVersion = resolvePluginVersion\(version, \{/);
    assert.match(
        src,
        /-p:Version=\$\{pluginVersion\} -p:AssemblyVersion=\$\{pluginVersion\} -p:FileVersion=\$\{pluginVersion\}/
    );
    assert.match(src, /\n\s+version: pluginVersion,\n\s+status: 'Active',/, 'meta.json version');
    assert.match(src, /const versionEntry = \{\n\s+version: pluginVersion,/, 'manifest version');
    assert.match(src, /filter\(\(v\) => v\.version !== pluginVersion\)/);
});

test('Web client files are served with Cache-Control: no-cache', () => {
    const src = read('../server-plugin/Controllers/LitefinWebController.cs');
    const helper = /private PhysicalFileResult ServeWebFile\(string filePath\)\s*\{([\s\S]*?)\n {4}\}/.exec(src);
    assert.ok(helper, 'ServeWebFile helper');
    assert.match(helper[1], /Response\.Headers\["Cache-Control"\] = "no-cache";/);

    // GetWebAsset serves files only through the helper (index.html has its own no-store path)
    const getWebAsset = /public IActionResult GetWebAsset\([\s\S]*?\n {4}\}\n/.exec(src)[0];
    assert.equal((getWebAsset.match(/return PhysicalFile\(/g) || []).length, 0);
    assert.equal((getWebAsset.match(/return ServeWebFile\(/g) || []).length, 3);
});
