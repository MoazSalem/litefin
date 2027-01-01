import { auth } from '../../api/index.js';
import { eventBus } from '../../core/EventBus.js';
import { log } from './HomeConfig.js';

export const ServerReadiness = {
    /**
     * Start polling the server every 5 seconds until it finishes starting up
     * (HTTP 503 -> 200 OK), then reload the home screen.
     * @private
     */
    _startServerReadyPolling() {
        // Ensure only one polling interval is active at a time
        this._stopServerReadyPolling();

        log.info('Starting 5s server readiness probe loop...');
        this._serverReadyPollInterval = setInterval(() => {
            this._probeServerReadyOnce();
        }, 5000);
    },

    /**
     * Stop the 5-second server readiness polling timer if active.
     * @private
     */
    _stopServerReadyPolling() {
        if (this._serverReadyPollInterval) {
            clearInterval(this._serverReadyPollInterval);
            this._serverReadyPollInterval = null;
        }
    },

    /**
     * Execute a single readiness probe against /System/Info/Public.
     * When the server responds OK, clears the error banner, notifies the
     * sidebar to reload libraries, and restarts the home render pipeline.
     * @private
     */
    async _probeServerReadyOnce() {
        // Skip if unmounted, suspended in background, or a previous probe is still in flight
        if (!this._isMounted || this._suspended || this._isProbingServerReady) {
            return;
        }

        this._isProbingServerReady = true;
        try {
            log.debug('Probing server readiness...');
            const isReady = await auth.checkServerStatus();

            // Bail out if the user navigated away while the probe was in flight
            if (!this._isMounted || this._suspended) {
                return;
            }

            if (isReady) {
                log.info('Server is ready! Reloading home screen...');
                this._waitingForServerReady = false;
                this._stopServerReadyPolling();
                this.hideError();

                // Notify other shell components (e.g. Sidebar) that the server is up
                eventBus.emit('server:ready');

                // Reset focus/row counters so the fresh pipeline initializes focus cleanly
                this._focusInitialized = false;
                this._renderedRowCount = 0;
                this._startRenderPipeline();
            }
        } catch (probeErr) {
            log.debug('Server readiness probe failed:', probeErr);
        } finally {
            this._isProbingServerReady = false;
        }
    }
};
