import { readHomeSource } from './helpers/readHomeSource.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const homePageSrc = readHomeSource('RenderPipeline', 'ServerReadiness', 'HomeCleanup');
const authManagerSrc = fs.readFileSync(path.join(rootDir, 'src/api/AuthManager.js'), 'utf8');
const sidebarSrc = fs.readFileSync(path.join(rootDir, 'src/components/Sidebar.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(rootDir, 'src/core/App.js'), 'utf8');
const pluginManagerSrc = fs.readFileSync(path.join(rootDir, 'src/plugins/PluginManager.js'), 'utf8');

test('AuthManager: checkServerStatus uses silent and suppressOfflineEvent options', () => {
    assert.match(
        authManagerSrc,
        /checkServerStatus\(\)\s*\{[\s\S]*?getPublicInfo\(\{\s*timeout:\s*3000,\s*silent:\s*true,\s*suppressOfflineEvent:\s*true\s*\}\)/
    );
});

test('HomePage: handles HTTP 503 by starting 5s server readiness polling and reloading on recovery', () => {
    // Verify 503 error branch in _startRenderPipeline
    assert.match(
        homePageSrc,
        /if\s*\(error\s*&&\s*error\.status\s*===\s*503\)\s*\{[\s\S]*?_waitingForServerReady\s*=\s*true;[\s\S]*?_hideSplash\(\);[\s\S]*?_startServerReadyPolling\(\);[\s\S]*?return;[\s\S]*?\}/
    );

    // Verify 5000ms polling interval and cleanup in _cancelBackgroundWork
    assert.match(homePageSrc, /_startServerReadyPolling\(\)\s*\{[\s\S]*?setInterval\([\s\S]*?5000\);/);
    assert.match(homePageSrc, /_cancelBackgroundWork\(\)\s*\{[\s\S]*?this\._stopServerReadyPolling\(\);/);

    // Verify recovery emits server:ready and restarts _startRenderPipeline
    assert.match(
        homePageSrc,
        /_probeServerReadyOnce\(\)\s*\{[\s\S]*?auth\.checkServerStatus\(\)[\s\S]*?if\s*\(isReady\)\s*\{[\s\S]*?eventBus\.emit\('server:ready'\)[\s\S]*?this\._startRenderPipeline\(\);/
    );
});

test('Sidebar: reloads libraries when server:ready is emitted', () => {
    assert.match(sidebarSrc, /eventBus\.on\('server:ready',\s*\(\)\s*=>\s*this\._loadLibraries\(\)\)/);
});

test('PluginManager & App: restarts all plugins after server:ready', () => {
    assert.match(
        pluginManagerSrc,
        /async\s+restart\(\)\s*\{[\s\S]*?this\.destroy\(\);[\s\S]*?this\._currentPage\s*=\s*currentPage;[\s\S]*?await\s+this\.init\(deps\);/
    );
    assert.match(
        appSrc,
        /eventBus\.on\('server:ready',\s*\(\)\s*=>\s*\{[\s\S]*?pluginManager[\s\S]*?\.restart\(\)/
    );
});
