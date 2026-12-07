import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * ============================================================================
 * Wake-on-LAN Startup Offline Suppression & Request Timeout Recovery Tests
 * ============================================================================
 * Verifies regressions in two WOL flows:
 * 1. Startup / connect WOL loops must suppress global api:offline events on
 *    intermediate probes so OfflinePage does not flash while the server wakes.
 * 2. Request-timeout WOL recovery must dispatch urgent WOL, coalesce
 *    concurrent failing requests, and bound probe fetch timeouts.
 * ============================================================================
 */

test('AuthManager: WOL startup and connect probes suppress api:offline and nested WOL retries', () => {
    const authManagerPath = path.resolve('src/api/AuthManager.js');
    const source = fs.readFileSync(authManagerPath, 'utf8');

    // Verify _blockingRestoreSession configures probeOptions with suppressOfflineEvent and _isWolTimeoutRetry
    const blockingIdx = source.indexOf('async _blockingRestoreSession(');
    assert.ok(blockingIdx !== -1, '_blockingRestoreSession must exist in AuthManager');
    const blockingChunk = source.slice(blockingIdx, blockingIdx + 2200);

    assert.ok(
        blockingChunk.includes('suppressOfflineEvent: true') && blockingChunk.includes('_isWolTimeoutRetry: true'),
        '_blockingRestoreSession must pass suppressOfflineEvent and _isWolTimeoutRetry on WOL probes'
    );

    // Verify connectToServer also suppresses api:offline when WOL is enabled
    const connectIdx = source.indexOf('async connectToServer(');
    assert.ok(connectIdx !== -1, 'connectToServer must exist in AuthManager');
    const connectChunk = source.slice(connectIdx, connectIdx + 4000);

    assert.ok(
        connectChunk.includes('suppressOfflineEvent: true') && connectChunk.includes('_isWolTimeoutRetry: true'),
        'connectToServer must pass suppressOfflineEvent and _isWolTimeoutRetry when WOL is active'
    );
});

test('ApiClient: request respects suppressOfflineEvent before emitting api:offline', () => {
    const apiClientPath = path.resolve('src/api/ApiClient.js');
    const source = fs.readFileSync(apiClientPath, 'utf8');

    assert.ok(
        source.includes('if (!options.suppressOfflineEvent)') &&
            source.includes("eventBus.emit('api:offline'"),
        'ApiClient.request must guard api:offline emission with !options.suppressOfflineEvent'
    );
});

test('ApiClient: WOL on request timeout coalesces recovery, marks urgent, and bounds probe timeout', () => {
    const apiClientPath = path.resolve('src/api/ApiClient.js');
    const source = fs.readFileSync(apiClientPath, 'utf8');

    // Verify coalescing promise exists on instance and in _recoverServerViaWol
    assert.ok(
        source.includes('this._wolRecoveryPromise = null;'),
        'ApiClient constructor must initialize _wolRecoveryPromise'
    );

    const recoverIdx = source.indexOf('async _recoverServerViaWol(');
    assert.ok(recoverIdx !== -1, '_recoverServerViaWol helper must exist on ApiClient');
    const recoverChunk = source.slice(recoverIdx, recoverIdx + 1600);

    assert.ok(
        recoverChunk.includes('if (this._wolRecoveryPromise)') &&
            recoverChunk.includes('return this._wolRecoveryPromise;'),
        '_recoverServerViaWol must coalesce concurrent failing requests'
    );

    assert.ok(
        recoverChunk.includes('sendWakeOnLan(wolMac, { urgent: true })'),
        '_recoverServerViaWol must dispatch sendWakeOnLan with { urgent: true }'
    );

    assert.ok(
        recoverChunk.includes('this._probeServerOnline(3000)'),
        '_recoverServerViaWol must probe server status with a bounded timeout'
    );

    // Verify _probeServerOnline exists and enforces an abort/XHR timeout
    const probeIdx = source.indexOf('async _probeServerOnline(');
    assert.ok(probeIdx !== -1, '_probeServerOnline helper must exist on ApiClient');
    const probeChunk = source.slice(probeIdx, probeIdx + 1800);

    assert.ok(
        probeChunk.includes('controller.abort()') && probeChunk.includes('executeXhrRequest('),
        '_probeServerOnline must bound both native fetch and legacy XHR probes with a timeout'
    );
});

test('ApiClient & App: early slow-start WOL probe, stale-socket retry guard, and speculative WOL on idle/resume', () => {
    const apiClientPath = path.resolve('src/api/ApiClient.js');
    const apiSource = fs.readFileSync(apiClientPath, 'utf8');

    // Verify early probe constants and speculative WOL state tracking
    assert.ok(
        apiSource.includes('const WOL_EARLY_PROBE_DELAY_MS = 3000;') &&
            apiSource.includes('const WOL_EARLY_PROBE_TIMEOUT_MS = 2000;'),
        'ApiClient must define bounded early WOL probe constants'
    );
    assert.ok(
        apiSource.includes('this._lastSuccessfulResponseAt = 0;') &&
            apiSource.includes('this._lastSpeculativeWolAt = 0;'),
        'ApiClient constructor must initialize activity and speculative WOL timestamps'
    );

    // Verify request() runs early probe, sets wolEarlyAborted, and guards stale-socket GET retry
    assert.ok(
        apiSource.includes('wolEarlyAborted = true;') &&
            apiSource.includes('!wolEarlyAborted') &&
            apiSource.includes('shouldRetryStaleSocket = await this._probeServerOnline(WOL_EARLY_PROBE_TIMEOUT_MS);'),
        'ApiClient.request must abort stalled requests on failed early probe and skip blind 30s GET retries'
    );

    // Verify maybeSendSpeculativeWol exists and is wired into idle requests and App.js resume
    assert.ok(
        apiSource.includes('maybeSendSpeculativeWol(') &&
            apiSource.includes("this.maybeSendSpeculativeWol('idle-request')"),
        'ApiClient must expose maybeSendSpeculativeWol and invoke it on idle requests'
    );

    const appPath = path.resolve('src/core/App.js');
    const appSource = fs.readFileSync(appPath, 'utf8');
    assert.ok(
        appSource.includes("api.maybeSendSpeculativeWol?.('app-resume');"),
        'App.js must dispatch speculative WOL when resuming from background'
    );
});
