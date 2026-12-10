/**
 * ============================================================================
 * Litefin Tizen - Tizen Adapter
 * ============================================================================
 * Handles all Tizen-specific functionality including:
 * - Remote control key registration
 * - App lifecycle (exit, suspend, resume)
 * - Device info and capabilities
 * - Platform detection
 * ============================================================================
 */

import { eventBus } from '../core/EventBus.js';
import { storage } from '../utils/StorageService.js';
import { logger } from '../utils/Logger.js';
import { platformInfo } from '../utils/PlatformInfo.js';

const log = logger.create('TizenAdapter');

// ============================================================================
// Key code mappings for Samsung TV remotes
// ============================================================================
const TIZEN_KEYS = {
    // Navigation
    LEFT: 37,
    UP: 38,
    RIGHT: 39,
    DOWN: 40,
    ENTER: 13,
    BACK: 10009,

    // Media controls
    PLAY: 415,
    PAUSE: 19,
    STOP: 413,
    PLAY_PAUSE: 10252,
    REWIND: 412,
    FAST_FORWARD: 417,
    PREVIOUS: 10232,
    NEXT: 10233,

    // Color buttons
    RED: 403,
    GREEN: 404,
    YELLOW: 405,
    BLUE: 406,

    // Numeric
    NUM_0: 48,
    NUM_1: 49,
    NUM_2: 50,
    NUM_3: 51,
    NUM_4: 52,
    NUM_5: 53,
    NUM_6: 54,
    NUM_7: 55,
    NUM_8: 56,
    NUM_9: 57,

    // Other
    INFO: 457,
    TOOLS: 433, // Often used as "Options"
    MENU: 18,
    CHANNEL_UP: 427,
    CHANNEL_DOWN: 428,
    VOLUME_UP: 447,
    VOLUME_DOWN: 448,
    MUTE: 449
};

// After a cold boot, or after 25/50 fps video, Samsung TVs present the web UI at
// 50 Hz while Chromium renders on a 60 Hz clock: 1 in 6 frames never reaches the
// screen, so every scroll and focus animation judders. Playing any 60 Hz-family
// video (24/30/60 fps, or the packaged 15 fps warmup clip) switches the display
// back to 60 Hz until the next 25/50 fps video, cold boot or standby. No Tizen or
// Samsung API sets the refresh rate, so the clip plays briefly in a hidden <video>
// once the first screen is up, after every playback and after a resume (measured
// on a QN90D, Tizen 9: 50.0 -> 60.0 presented fps).
const FRAME_RATE_CLIP_DELAY_MS = 1500;
const FRAME_RATE_CLIP_PLAY_MS = 600;
const FRAME_RATE_CLIP_MAX_MS = 8000;

class TizenAdapter {
    constructor() {
        this._isTizen = false;
        this._tizenVersion = null;
        this._deviceInfo = null;
        this._frameRateClip = null;
        this._frameRateTimerId = null;
        this._frameRatePending = true;
        this._frameRateResume = false;

        // Detect Tizen environment
        this._detectPlatform();
    }

    /**
     * Detect if running on Tizen platform
     * Uses centralized platformInfo single source of truth when available,
     * falling back safely in isolated VM sandboxes.
     * @private
     */
    _detectPlatform() {
        if (typeof platformInfo !== 'undefined') {
            this._isTizen = platformInfo.isTizen;
            this._tizenVersion = platformInfo.tizenVersion;
        } else {
            this._isTizen = typeof tizen !== 'undefined';
            this._tizenVersion = null;
        }

        if (this._isTizen) {
            // Try to get Tizen app info for diagnostic telemetry
            try {
                const appInfo = typeof tizen !== 'undefined' ? tizen.application.getCurrentApplication().appInfo : null;
                if (appInfo) {
                    log.info(
                        `Running on Tizen (App: ${appInfo.id} v${appInfo.version}, OS v${this._tizenVersion || 'unknown'})`
                    );
                } else {
                    log.info(`Running on Tizen OS v${this._tizenVersion || 'unknown'}`);
                }
            } catch (e) {
                log.info(`Running on Tizen OS v${this._tizenVersion || 'unknown'}`);
            }
        } else {
            log.info('Not running on Samsung Tizen platform');
        }
    }

    /**
     * Initialize Tizen-specific features
     * Call this after DOM is ready
     */
    init() {
        // Enforce strict platform isolation - never run on non-Tizen targets
        if (!this._isTizen) {
            log.info('TizenAdapter: Skipped initialization (target is not Samsung Tizen TV)');
            return;
        }

        log.info('Initializing TizenAdapter for Samsung TV hardware...');

        this._lastInputTime = Date.now();

        // Register remote control keys
        this._registerKeys();

        // Setup key event handler
        this._setupKeyHandler();

        // Setup mouse listeners for Tizen pointer/air-mouse mode
        document.addEventListener('mousemove', () => this.reportInput(), { passive: true });
        document.addEventListener('mousedown', () => this.reportInput(), { passive: true });

        // Get device info
        this._getDeviceInfo();

        // Keep the display at 60 Hz: after the first screen and after playback
        eventBus.on('router:navigate', ({ path } = {}) => this._onNavigateForFrameRate(path));
        // Standby or another app can hand the screen back at 50 Hz while Litefin
        // keeps running (QN90D: 60 -> 50 Hz after standby), so a resume counts as
        // a first screen too.
        eventBus.on('app:hidden', () => {
            this._frameRateResume = true;
        });
        eventBus.on('app:visible', () => {
            if (!this._frameRateResume) return;
            this._frameRateResume = false;
            this._frameRatePending = true;
            this._onNavigateForFrameRate(((window.location && window.location.hash) || '').replace(/^#/, ''));
        });

        log.info('TizenAdapter initialized');
    }

    /**
     * Schedules the 60 Hz clip for the first non-player screen and the first
     * screen after the player; stops a running clip when playback starts.
     * @param {string} path - Route path from router:navigate
     * @private
     */
    _onNavigateForFrameRate(path) {
        if (/^\/?player(\/|$)/.test(path || '')) {
            this._stopFrameRateClip();
            this._frameRatePending = true;
            return;
        }
        if (!this._frameRatePending) return;
        this._frameRatePending = false;
        clearTimeout(this._frameRateTimerId);
        this._frameRateTimerId = setTimeout(() => {
            this._frameRateTimerId = null;
            this.restoreUiFrameRate();
        }, FRAME_RATE_CLIP_DELAY_MS);
    }

    /**
     * Plays the packaged 15 fps clip muted in a hidden 2px <video> for a moment,
     * which switches the TV display from 50 Hz back to 60 Hz (see
     * the note above FRAME_RATE_CLIP_DELAY_MS). Skipped while the player is active.
     * @returns {boolean} True when the clip was started
     */
    restoreUiFrameRate() {
        if (!this._isTizen || this._frameRateClip) return false;
        if (storage.getItem('pref:keepDisplay60Hz') === 'false') return false;
        if (typeof document === 'undefined' || !document.body) return false;
        const hash = (typeof window !== 'undefined' && window.location && window.location.hash) || '';
        if (/^#\/?player(\/|$)/.test(hash)) return false;

        let video;
        try {
            video = document.createElement('video');
            video.muted = true;
            video.playsInline = true;
            video.setAttribute('aria-hidden', 'true');
            video.setAttribute(
                'style',
                'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1'
            );
            video.src = this._resolveWarmupVideoUrl();
            document.body.appendChild(video);
        } catch (err) {
            log.warn('TizenAdapter: 60 Hz clip could not start:', err);
            return false;
        }

        const clip = { video, timerId: null };
        this._frameRateClip = clip;
        const stop = () => this._stopFrameRateClip(clip);
        clip.timerId = setTimeout(stop, FRAME_RATE_CLIP_MAX_MS);
        video.addEventListener('playing', () => {
            clearTimeout(clip.timerId);
            clip.timerId = setTimeout(stop, FRAME_RATE_CLIP_PLAY_MS);
        });
        video.addEventListener('error', stop);
        try {
            const played = video.play();
            if (played && typeof played.catch === 'function') played.catch(stop);
        } catch (_) {
            stop();
        }
        log.info('TizenAdapter: playing hidden clip to keep the display at 60 Hz');
        return true;
    }

    /**
     * Stops and removes the 60 Hz clip (the given one, or whichever is running).
     * @param {Object} [clip]
     * @private
     */
    _stopFrameRateClip(clip = this._frameRateClip) {
        if (!clip || clip !== this._frameRateClip) return;
        this._frameRateClip = null;
        clearTimeout(clip.timerId);
        const video = clip.video;
        try {
            video.pause();
            video.removeAttribute('src');
            video.load();
        } catch (_) {
            // Already released
        }
        if (video.parentNode) video.parentNode.removeChild(video);
    }

    /**
     * Resolves the local packaged URL for assets/warmup.mp4 without being
     * corrupted by hash-router fragments or file:// origin quirks on Tizen.
     * Mirrors i18n._getUrl() directory resolution.
     *
     * This is the URL form an HTML5 <video> element resolves against the
     * WebView document (the 60 Hz clip).
     *
     * @returns {string} Resolved URL pointing to assets/warmup.mp4
     * @private
     */
    _resolveWarmupVideoUrl() {
        let base = '';
        if (typeof window !== 'undefined' && window.location) {
            const href = window.location.href || '';
            const protocol = window.location.protocol || '';

            if (protocol === 'file:') {
                // Strip hash/query before slicing directory so deep links don't corrupt path
                const pathOnly = href.split('#')[0].split('?')[0];
                base = pathOnly.substring(0, pathOnly.lastIndexOf('/') + 1);
            } else if (window.location.origin && window.location.pathname) {
                const pageUrl = window.location.origin + window.location.pathname;
                base = pageUrl.substring(0, pageUrl.lastIndexOf('/') + 1);
            }
        }
        return base + 'assets/warmup.mp4';
    }

    /**
     * Forces the WAM compositor on Samsung Tizen to drop hardware video overlay
     * punch-through planes and re-evaluate the DOM rendering tree for full 60Hz UI.
     *
     * When AVPlay renders on Tizen, WAM allocates a dedicated hardware plane
     * and switches the compositing tree into video overlay mode. When returning to
     * UI routes, toggling a hardware-accelerated transform forces WAM to release
     * the punch-through layer and resume 60Hz UI compositing immediately.
     */
    resetCompositorLayer() {
        if (typeof document === 'undefined' || !document.body) {
            return;
        }

        try {
            // Drop any lingering transparency classes from document root and body
            if (document.documentElement) {
                document.documentElement.classList.remove('player-active');
            }
            document.body.classList.remove('player-active');

            // Momentarily engage hardware layer to force WAM compositor recalculation
            document.body.style.transform = 'translateZ(0)';
            void document.body.offsetHeight;

            // Schedule style clearance on subsequent animation frame
            if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
                window.requestAnimationFrame(() => {
                    if (document.body) {
                        document.body.style.transform = '';
                    }
                });
            } else {
                document.body.style.transform = '';
            }
        } catch (_) {
            // Non-fatal if styling fails in mock or headless environments
        }
    }

    /**
     * Get idle time in milliseconds
     * @returns {number} Idle time
     */
    get idleTime() {
        return Date.now() - (this._lastInputTime || Date.now());
    }

    /**
     * Report an input interaction (mouse, touch etc from outside)
     */
    reportInput() {
        this._lastInputTime = Date.now();
    }

    /**
     * Register remote control keys with Tizen
     * @private
     */
    _registerKeys() {
        if (!this._isTizen) return;

        try {
            const keys = [
                'MediaPlay',
                'MediaPause',
                'MediaStop',
                'MediaPlayPause',
                'MediaRewind',
                'MediaFastForward',
                'MediaTrackPrevious',
                'MediaTrackNext',
                'ColorF0Red',
                'ColorF1Green',
                'ColorF2Yellow',
                'ColorF3Blue',
                'Info',
                'Tools',
                // Numeric keys (0-9). Tizen does NOT deliver these to the web app
                // unless registered. Needed so the profile PIN keypad can read
                // physical remote number presses (see ui/PinDialog.js).
                '0',
                '1',
                '2',
                '3',
                '4',
                '5',
                '6',
                '7',
                '8',
                '9'
            ];

            keys.forEach((key) => {
                try {
                    tizen.tvinputdevice.registerKey(key);
                } catch (e) {
                    // Key might not be available on all devices
                }
            });

            log.info('Remote keys registered');
        } catch (e) {
            log.error('Failed to register keys:', e);
        }
    }

    /**
     * Setup global key event handler
     * @private
     */
    _setupKeyHandler() {
        document.addEventListener('keydown', (e) => {
            this._lastInputTime = Date.now();
            const keyCode = e.keyCode;

            // Block Tizen's default spatial navigation unless user is typing in an input field.
            // Failing to prevent default allows the TV to natively jump its internal hardware focus
            // instantly before JS calculates the virtual row, triggering ghost focusin loops.
            const activeElem = document.activeElement;
            const isTextInput =
                activeElem &&
                !activeElem.readOnly &&
                ((activeElem.tagName === 'INPUT' && activeElem.type !== 'range') || activeElem.tagName === 'TEXTAREA');

            /*
             * Space bar control helper:
             * We only want to hijack the space bar if the player is actively rendering
             * on screen. This prevents breaking standard browser scroll functionality
             * on the settings, details, or library grid pages.
             */
            const isPlayerActive = window.location.hash.startsWith('#/player');

            // Physical keyboard media player shortcuts (J/K/L/M) on attached keyboards
            if (isPlayerActive && !isTextInput && !e.ctrlKey && !e.altKey && !e.metaKey) {
                switch (e.key) {
                    case 'k':
                    case 'K':
                        e.preventDefault();
                        eventBus.emit('key:playPause', e);
                        return;
                    case 'j':
                    case 'J':
                        e.preventDefault();
                        eventBus.emit('key:rewind', e);
                        return;
                    case 'l':
                    case 'L':
                        e.preventDefault();
                        eventBus.emit('key:fastForward', e);
                        return;
                    case 'm':
                    case 'M':
                        e.preventDefault();
                        eventBus.emit('remote:togglemute');
                        return;
                    default:
                        break;
                }
            }

            if (!isTextInput) {
                const keysToPrevent = [
                    TIZEN_KEYS.LEFT,
                    TIZEN_KEYS.RIGHT,
                    TIZEN_KEYS.UP,
                    TIZEN_KEYS.DOWN,
                    TIZEN_KEYS.ENTER
                ];
                if (isPlayerActive && keyCode === 32) {
                    keysToPrevent.push(32);
                }
                if (keysToPrevent.includes(keyCode)) {
                    e.preventDefault();
                }
            }

            // Map key codes to events
            switch (keyCode) {
                // Space bar mapping for web/desktop players
                case 32:
                    if (!isTextInput && isPlayerActive) {
                        e.preventDefault();
                        eventBus.emit('key:playPause', e);
                    }
                    break;
                // Navigation
                case TIZEN_KEYS.LEFT:
                    eventBus.emit('key:left', e);
                    break;
                case TIZEN_KEYS.RIGHT:
                    eventBus.emit('key:right', e);
                    break;
                case TIZEN_KEYS.UP:
                    eventBus.emit('key:up', e);
                    break;
                case TIZEN_KEYS.DOWN:
                    eventBus.emit('key:down', e);
                    break;
                case TIZEN_KEYS.ENTER:
                    eventBus.emit('key:enter', e);
                    break;
                case TIZEN_KEYS.BACK:
                    e.preventDefault();
                    eventBus.emit('key:back', e);
                    break;
                case 27: // Escape
                case 8: // Backspace
                    if (!isTextInput) {
                        e.preventDefault();
                        eventBus.emit('key:back', e);
                    }
                    break;

                // Media controls
                case TIZEN_KEYS.PLAY:
                    e.preventDefault();
                    eventBus.emit('key:play', e);
                    break;
                case TIZEN_KEYS.PAUSE:
                    e.preventDefault();
                    eventBus.emit('key:pause', e);
                    break;
                case TIZEN_KEYS.PLAY_PAUSE:
                    e.preventDefault();
                    eventBus.emit('key:playPause', e);
                    break;
                case TIZEN_KEYS.STOP:
                    e.preventDefault();
                    eventBus.emit('key:stop', e);
                    break;
                case TIZEN_KEYS.REWIND:
                    e.preventDefault();
                    eventBus.emit('key:rewind', e);
                    break;
                case TIZEN_KEYS.FAST_FORWARD:
                    e.preventDefault();
                    eventBus.emit('key:fastForward', e);
                    break;

                // Color buttons
                case TIZEN_KEYS.RED:
                    eventBus.emit('key:red', e);
                    break;
                case TIZEN_KEYS.GREEN:
                    eventBus.emit('key:green', e);
                    break;
                case TIZEN_KEYS.YELLOW:
                    eventBus.emit('key:yellow', e);
                    break;
                case TIZEN_KEYS.BLUE:
                    eventBus.emit('key:blue', e);
                    break;

                case TIZEN_KEYS.INFO:
                    eventBus.emit('key:info', e);
                    break;

                case TIZEN_KEYS.TOOLS:
                    eventBus.emit('key:options', e);
                    break;

                case TIZEN_KEYS.CHANNEL_UP:
                    eventBus.emit('key:channelUp', e);
                    break;

                case TIZEN_KEYS.CHANNEL_DOWN:
                    eventBus.emit('key:channelDown', e);
                    break;

                default:
                    // Emit generic key event with code
                    eventBus.emit('key:any', { keyCode, event: e });
                    break;
            }
        });

        log.info('Key handler setup');
    }

    /**
     * Get device information
     * @private
     */
    _getDeviceInfo() {
        if (!this._isTizen) {
            this._deviceInfo = {
                model: 'Browser',
                platform: 'Web',
                resolution: {
                    width: window.innerWidth,
                    height: window.innerHeight
                }
            };
            return;
        }

        try {
            // Get display info
            tizen.systeminfo.getPropertyValue('DISPLAY', (display) => {
                this._deviceInfo = {
                    resolution: {
                        width: display.resolutionWidth,
                        height: display.resolutionHeight
                    }
                };

                // Check for 4K/8K support
                if (typeof webapis !== 'undefined' && webapis.productinfo) {
                    try {
                        if (webapis.productinfo.is8KPanelSupported && webapis.productinfo.is8KPanelSupported()) {
                            this._deviceInfo.maxResolution = '8K';
                        } else if (webapis.productinfo.isUdPanelSupported && webapis.productinfo.isUdPanelSupported()) {
                            this._deviceInfo.maxResolution = '4K';
                        } else {
                            this._deviceInfo.maxResolution = 'FHD';
                        }
                    } catch (e) {
                        this._deviceInfo.maxResolution = 'Unknown';
                    }
                }

                log.info('Device info (Physical):', this._deviceInfo);

                const manualRes = storage.getItem('player:maxResolution');
                if (manualRes && manualRes !== 'auto') {
                    log.info(`⚠️ MANUAL RESOLUTION OVERRIDE ACTIVE: ${manualRes}`);
                }
            });
        } catch (e) {
            log.error('Failed to get device info:', e);
        }
    }

    /**
     * Exit the application
     */
    exit() {
        if (this._isTizen) {
            // Flush all pending storage writes to disk before exiting.
            // On Tizen 9.0+, Chromium 120 aggressively throttles background timers,
            // so the debounced flush may never fire if the app is suspended. Without
            // this explicit flush, critical keys (server URL, auth tokens) can be lost,
            // causing the app to start fresh on next launch.
            storage.flush();
            try {
                tizen.application.getCurrentApplication().exit();
            } catch (e) {
                log.error('Failed to exit:', e);
            }
        } else {
            log.info('Exit requested (browser mode - no action)');
        }
    }

    /**
     * Check if running on Tizen
     * @returns {boolean} True if on Tizen platform
     */
    isTizen() {
        return this._isTizen;
    }

    /**
     * Get the current Tizen platform version as a float (e.g. 5.0, 4.0, 3.0).
     *
     * Reads the platform.version capability once and caches the result on
     * _tizenVersion (already initialised to null in the constructor) so
     * subsequent calls are free lookups.
     *
     * Returns 0 when not running on Tizen or when the capability API throws.
     *
     * @returns {number} Tizen version as a float, or 0 if unavailable.
     */
    getTizenVersion() {
        /* Non-Tizen environment — return sentinel zero immediately. */
        if (!this._isTizen) return 0;

        /* Return the cached value from a previous call. */
        if (this._tizenVersion !== null) return this._tizenVersion;

        try {
            const raw = tizen.systeminfo.getCapability('http://tizen.org/feature/platform.version');
            this._tizenVersion = parseFloat(raw) || 0;
        } catch (e) {
            log.warn('Could not read Tizen platform version:', e);
            this._tizenVersion = 0;
        }

        return this._tizenVersion;
    }

    /**
     * Get device info
     * @returns {Object} Device information
     */
    getDeviceInfo() {
        return this._deviceInfo;
    }

    /**
     * Get device name
     * @returns {string} Device name (e.g. "Samsung Smart TV" or "Web Browser")
     */
    getDeviceName() {
        if (this._isTizen) {
            // Could try to get specific model if needed, but "Samsung Smart TV" is standard
            return 'Samsung Smart TV';
        }
        return 'Web Browser';
    }

    /**
     * Get device manufacturer
     * @returns {string} Manufacturer name
     */
    getManufacturer() {
        if (this._isTizen) {
            return 'Samsung';
        }
        return 'Generic';
    }

    /**
     * Get key codes map
     * @returns {Object} Key code constants
     */
    getKeyCodes() {
        return { ...TIZEN_KEYS };
    }
    /**
     * Get device IP address
     * @returns {Promise<string|null>} IP address (IPv4) or null
     */
    getIPAddress() {
        return new Promise((resolve) => {
            if (!this._isTizen) {
                resolve(null); // Browser - can't get local IP easily
                return;
            }

            try {
                tizen.systeminfo.getPropertyValue(
                    'NETWORK',
                    (network) => {
                        resolve(network.ipAddress || null);
                    },
                    (error) => {
                        log.warn('Failed to get network info', error);
                        resolve(null);
                    }
                );
            } catch (e) {
                log.error('Error getting IP:', e);
                resolve(null);
            }
        });
    }

    /**
     * Launch the native YouTube application on Samsung Tizen TVs and navigate
     * directly to the specified video.
     *
     * Tries known YouTube App IDs first. If the launch fails (app not installed,
     * or running in browser dev mode), falls back to opening the standard
     * YouTube URL in a browser tab.
     *
     * @param {string} videoId - The YouTube video ID (e.g. "dQw4w9WgXcQ")
     */
    launchYouTube(videoId) {
        if (!videoId) return;

        /* ── Browser / dev fallback ─────────────────────────────────────── */
        if (!this._isTizen) {
            log.info('launchYouTube: not on Tizen, opening browser tab');
            window.open(`https://www.youtube.com/watch?v=${videoId}`, '_blank');
            return;
        }

        log.info(`launchYouTube: launching YouTube app for videoId=${videoId}`);

        /* The ApplicationControl paired with the 111299001912 ID requires the 
           URL to be passed as ApplicationControlData rather than the main URI
           argument, otherwise the YouTube app fails to parse it and opens 
           the browser instead. */
        const appControl = new tizen.ApplicationControl(
            'http://tizen.org/appcontrol/operation/view',
            null, // uri
            null, // mime
            null, // category
            [
                new tizen.ApplicationControlData('http://tizen.org/appcontrol/data/url', [
                    `https://www.youtube.com/watch?v=${videoId}`
                ])
            ]
        );

        // Sequence of app IDs to try.
        // 111299001912 is standard Smart TV YouTube.
        // 9Ur5IzDKqV.TizenYouTube is an alternate reported on some sets.
        const appIds = ['111299001912', '9Ur5IzDKqV.TizenYouTube'];
        let currentTry = 0;

        const tryNextApp = () => {
            if (currentTry >= appIds.length) {
                // All known explicit App IDs failed.
                log.warn('launchYouTube: all explicit app IDs failed, falling back to browser');
                window.open(`https://www.youtube.com/watch?v=${videoId}`, '_blank');
                return;
            }

            const appId = appIds[currentTry];
            currentTry++;

            try {
                tizen.application.launchAppControl(
                    appControl,
                    appId,
                    () => log.info(`launchYouTube: successfully launched app ${appId}`),
                    (err) => {
                        log.warn(`launchYouTube: failed to launch ${appId}`, err);
                        tryNextApp();
                    }
                );
            } catch (e) {
                log.warn(`launchYouTube: exception launching ${appId}`, e);
                tryNextApp();
            }
        };

        tryNextApp();
    }
}

// Export singleton instance
export const tizenAdapter = new TizenAdapter();

// Also export constants
export { TIZEN_KEYS };

export default TizenAdapter;
