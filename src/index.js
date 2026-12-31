/**
 * ============================================================================
 * Litefin Tizen - Application Entry Point
 * ============================================================================
 * Main entry point that bootstraps the application.
 * ============================================================================
 */

// Import core modules
import { app } from './core/App.js';
import { logger } from './utils/Logger.js';
import { PlayerSettings } from './utils/PlayerSettings.js';
// Centralized platform identification
import { platformInfo } from './utils/PlatformInfo.js';
import { idleGate } from './utils/IdleGate.js';
import { smartHubManager } from './tizen/SmartHubManager.js';
import { bindMediaCardContextMenu } from './ui/MediaCardActions.js';

const log = logger.create('Bootstrap');

// Import consolidated stylesheet bundle
// Inlines all layout, component, and theme styles into a single module at build time
// Prevents repeated style-loader DOM insertions and reduces startup CSSOM parsing time
import './styles/bundle.css';

// Expose compile-time version to runtime window/globalThis for diagnostic reporting
if (typeof window !== 'undefined') {
    try {
        window.__APP_VERSION__ = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '2.0.350';
    } catch (_) {
        window.__APP_VERSION__ = '2.0.350';
    }
}

/**
 * Bootstrap the application
 */
async function bootstrap() {
    log.info('Starting Bootstrap...');
    bindMediaCardContextMenu();

    // Grid can recognize gap even when Flexbox ignores it. Measure one flex layout
    // before rendering any application views.
    const flex = document.createElement('div');
    flex.style.cssText =
        'position:absolute;visibility:hidden;display:flex;flex-direction:column;gap:1px;padding:0;border:0';
    for (let i = 0; i < 2; i++) {
        const child = document.createElement('div');
        child.style.cssText = 'flex:none;height:1px;margin:0;padding:0;border:0';
        flex.appendChild(child);
    }
    document.body.appendChild(flex);
    const hasFlexGap = flex.offsetHeight === 3;
    document.body.removeChild(flex);
    if (!hasFlexGap) {
        document.documentElement.setAttribute('data-no-flex-gap', '');
    }

    // Initialize the app
    // app.init() now owns the hardware, debug, layout, and auth sequence
    await app.init({
        container: '#app'
    });

    /*
     * Deferred housekeeping: prune stale debug_filter_* localStorage keys.
     *
     * By the time app.init() resolves, every module has been statically
     * imported and called logger.create(), so _registeredModules is complete.
     * We defer via setTimeout so the initial route render (home/login) is
     * not blocked by this housekeeping pass — it runs invisibly in the
     * background a few seconds after startup.
     */
    setTimeout(() => {
        logger.pruneOrphanFilters();
    }, 3000);

    /*
     * Wake up the Node.js background service.
     * Tizen: AppSharedURI will silently wake up the companion web service.
     * WebOS: A dummy luna request will wake up the service context.
     *
     * Gated behind idleGate with a 6s quiet window: spawning the OS service
     * process (and its HTTP endpoint) while HomePage is still fetching and
     * mounting its initial rows competes for CPU, IO and network slots with
     * the first paint and the first D-pad press. Unbounded max-wait (0) means
     * it will wait for genuine idleness instead of forcing a collision.
     */
    idleGate.runWhenIdle(
        function () {
            try {
                const isSvcEnabled = PlayerSettings.get('enableBackgroundService');
                if (isSvcEnabled !== false) {
                    if (typeof tizen !== 'undefined') {
                        // On Tizen 4.0+, SmartHubManager owns the ytresolver background service lifecycle:
                        // it dispatches preview payloads via launchAppControl and relaunches via _relaunchService()
                        // after ACK completion. Launching independently here collides with in-flight commits
                        // and causes a 15-second ACK timeout followed by a mid-scroll relaunch freeze.
                        if (smartHubManager && (smartHubManager.isReady || smartHubManager.isSupported)) {
                            log.info('Tizen background service launch delegated to SmartHubManager');
                            return;
                        }

                        try {
                            const appId = tizen.application.getCurrentApplication().appInfo.id;
                            const pkgId = appId.split('.')[0];
                            tizen.application.launch(
                                pkgId + '.ytresolver',
                                function () {
                                    log.info('Tizen background service launched successfully');
                                },
                                function (err) {
                                    log.error('Failed to launch Tizen background service: ' + err.message);
                                }
                            );
                        } catch (e) {
                            log.error('Exception launching Tizen service: ' + e.message);
                        }
                    } else if (
                        platformInfo.isWebOS &&
                        typeof window.PalmServiceBridge !== 'undefined' &&
                        window.webOS &&
                        window.webOS.service
                    ) {
                        // Wake up webOS background service via Luna bus strictly when running on LG webOS hardware
                        window.webOS.service.request('luna://org.litefin.app.service', {
                            method: 'discover',
                            parameters: { subscribe: false },
                            onSuccess: function () {},
                            onFailure: function () {}
                        });
                    }
                } else {
                    log.info('Background service launch skipped (disabled in settings)');
                }
            } catch (e) {
                log.warn('Failed to wake up background service:', e);
            }
        },
        6000,
        0
    );

    log.info('Bootstrap entry complete');
}

// Wait for DOM ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
} else {
    bootstrap();
}

// Signal to the startup error catcher in index.html that
// our bundle parsed and executed successfully. This disables
// the global error overlay for post-bootstrap errors (which
// the app handles internally).
if (typeof window.__litefin_mark_loaded === 'function') {
    window.__litefin_mark_loaded();
}
