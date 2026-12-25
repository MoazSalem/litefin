/**
 * SubtitleManager — Unified Subtitle Orchestrator
 *
 * Centralized manager for all subtitle rendering across both playback backends
 * (TizenAVPlayer and HtmlVideoPlayer). Implements a priority-based delivery
 * chain: embedded native → external text → burn-in fallback.
 *
 * Phase 1: Text-based subtitles (SRT, VTT, TTML, SMI) via DOM rendering.
 * Phase 2: Native ASS/SSA rendering via canvas overlay (future).
 * Phase 3: PGS bitmap subtitles (future).
 *
 * @module core/SubtitleManager
 */

import { SubtitleParser } from './SubtitleParser.js';
import ASSRenderer from './ASSRenderer.js';
import LibassWasmRenderer from './LibassWasmRenderer.js';
import ASSJSRenderer from './ASSJSRenderer.js';
import PGSRenderer from './PGSRenderer.js';
import MediaHelper from './MediaHelper.js';
import SubtitleStyles from '../../utils/SubtitleStyles.js';
import FontLoader from '../../utils/FontLoader.js';
import { platformInfo } from '../../utils/PlatformInfo.js';
import { logger } from '../../utils/Logger.js';
import { PlayerSettings } from '../../utils/PlayerSettings.js';
import { toast } from '../../ui/Toast.js';
import { i18n } from '../../utils/i18n.js';
import { customHeaders } from '../../utils/CustomHeaders.js';

const log = logger.create('SubtitleManager');

// ============================================================================
// Subtitle delivery method constants
// ============================================================================

const DeliveryMethod = {
    /** Embedded in the container, rendered natively by the backend (Tizen AVPlay) */
    EMBEDDED_NATIVE: 'embedded_native',
    /** Fetched from server as text, rendered by SubtitleManager onto DOM overlay */
    EXTERNAL_TEXT: 'external_text',
    /** Future: ASS/SSA rendered via canvas overlay */
    ASS_CANVAS: 'ass_canvas',
    /** Future: PGS bitmap rendered via canvas overlay */
    PGS_BITMAP: 'pgs_bitmap',
    /** No delivery method available — subtitle cannot be displayed */
    NONE: 'none'
};

// ============================================================================
// Text-based subtitle formats that we can fetch and render ourselves
// ============================================================================

const TEXT_FORMATS = [
    'srt', 'subrip',
    'vtt', 'webvtt',
    'ttml', 'dfxp',
    'smi', 'sami',
    'mov_text', 'tx3g',
    'scc',
    'sbv',
    'ttxt'
];

// ============================================================================
// SubtitleManager Class
// ============================================================================

export default class SubtitleManager {
    /**
     * @param {Object} options
     * @param {string} options.serverUrl - Jellyfin server base URL
     * @param {string} options.authToken - Authentication token for API calls
     * @param {Function} options.onPrimaryCue - Callback when primary subtitle cue changes
     * @param {Function} options.onSecondaryCue - Callback when secondary subtitle cue changes
     * @param {Function} options.onDeliveryChange - Callback when delivery method changes
     */
    constructor(options) {
        // ====================================================================
        // Configuration
        // ====================================================================

        this._serverUrl = options.serverUrl;
        this._authToken = options.authToken;
        this._container = options.container;

        // Callbacks to notify the host (JellyfinPlayer) about cue changes
        this._onPrimaryCue = options.onPrimaryCue || (() => {});
        this._onSecondaryCue = options.onSecondaryCue || (() => {});
        this._onDeliveryChange = options.onDeliveryChange || (() => {});

        // ====================================================================
        // Media Context — set by the host when playback begins
        // ====================================================================

        this._itemId = null;
        this._mediaSourceId = null;
        this._mediaStreams = [];  // All MediaStreams from the current media source
        // Embedded attachments inventory (e.g. ASS container fonts) from media source
        this._mediaAttachments = [];
        this._backendType = null; // 'tizen' or 'html5'
        this._videoElement = null; // Reference to real video element (or null)
        this._isHdr = false;       // Active video stream dynamic range indicator

        // ====================================================================
        // Renderers
        // ====================================================================

        this._assRenderer = null;
        this._pgsRenderer = null;

        // Stale-load guard for the async PGS download pipeline.
        // Incremented every time a new load starts OR destroy() is called.
        // Each invocation of _loadPGSTrack captures the token at entry and
        // checks it after every await — if it has changed, the load is aborted
        // and no zombie PGSRenderer is created.
        this._pgsLoadToken = 0;

        // ====================================================================
        // Stale-load guard for the async ASS download/rendering pipeline.
        // Incremented every time a new load starts OR destroy() is called.
        // Each invocation of _loadASSTrack captures the token at entry and
        // checks it after every await — if it has changed, the load is aborted
        // to prevent rendering subtitles for a superseded/switched track.
        // ====================================================================
        this._assLoadToken = 0;

        // Set to true by destroy() so stray callbacks can bail early.
        this._isDestroyed = false;

        // ====================================================================
        // Primary Subtitle State
        // ====================================================================

        this._primaryTrack = null;          // Selected Jellyfin subtitle stream object
        this._primaryDelivery = DeliveryMethod.NONE;
        this._primaryCues = [];             // Parsed cue array for text-based rendering
        this._activePrimaryCue = null;      // Currently displayed primary cue (legacy single reference)
        this._activePrimaryCues = [];       // Currently displayed primary cues (multi-cue support)
        this._primaryActiveIndex = -1;      // Cached index for sequential search optimization
        this._primaryOffset = 0;            // User-applied timing offset in seconds
        this._primaryMaxDuration = 10;      // Maximum duration across primary cues (for interval search)

        // ====================================================================
        // Secondary Subtitle State
        // ====================================================================

        this._secondaryTrack = null;
        this._secondaryDelivery = DeliveryMethod.NONE;
        this._secondaryCues = [];
        this._activeSecondaryCue = null;
        this._activeSecondaryCues = [];
        this._secondaryActiveIndex = -1;
        this._secondaryOffset = 0;
        this._secondaryMaxDuration = 10;

        log.info('SubtitleManager initialized');
    }

    /**
     * Internal fetch helper that attaches custom reverse proxy headers (e.g.
     * Cloudflare Zero Trust, Pangolin) if the target URL is hosted on the server.
     *
     * @param {string} url - Target URL to fetch
     * @param {Object} [options={}] - Fetch configuration options
     * @returns {Promise<Response>} Native fetch response
     * @private
     */
    _fetchWithHeaders(url, options = {}) {
        const proxyHeaders = customHeaders.getHeadersForUrl(url, this._serverUrl);
        const merged = Object.assign({}, options);

        if (proxyHeaders && typeof proxyHeaders === 'object' && Object.keys(proxyHeaders).length > 0) {
            merged.headers = Object.assign({}, merged.headers, proxyHeaders);
        }

        return fetch(url, merged);
    }

    // ========================================================================
    // Media Context
    // ========================================================================

    /**
     * Set the current media context. Called by JellyfinPlayer when a new
     * item starts playing. This resets all subtitle state.
     *
     * @param {Object} context
     * @param {string} context.itemId - Jellyfin item ID
     * @param {string} context.mediaSourceId - Media source ID
     * @param {Array} context.mediaStreams - All MediaStreams from the media source
     * @param {string} context.backendType - 'tizen' or 'html5'
     */
    setMediaContext(context) {
        // Clear any active subtitles before switching context
        this._clearPrimary();
        this._clearSecondary();

        // Release all blob: URLs from the previous session to prevent memory
        // leaks. This must happen before we download new font attachments.
        FontLoader.clearContainerFonts();

        // Destroy existing renderers as context (video/container) might change
        if (this._assRenderer) {
            this._assRenderer.destroy();
            this._assRenderer = null;
        }
        if (this._pgsRenderer) {
            this._pgsRenderer.destroy();
            this._pgsRenderer = null;
        }

        this._itemId = context.itemId;
        this._mediaSourceId = context.mediaSourceId;
        this._mediaStreams = context.mediaStreams || [];
        // Capture container media attachments (fonts, graphics) essential for
        // high-fidelity ASS subtitle styling via LibassWasmRenderer and FontLoader.
        this._mediaAttachments = context.mediaAttachments || [];
        this._backendType = context.backendType;
        this._selectNativeText = context.selectNativeText;
        // Verify that videoElement is a genuine HTMLVideoElement.
        // Proxy elements (like ExoVideoPlayer's surface placeholder <div>) must not
        // be passed to subtitle engines expecting real HTML5 media playback events.
        const rawVideo = context.videoElement || null;
        const isRealVideo = Boolean(
            rawVideo && (
                rawVideo.tagName === 'VIDEO' ||
                (typeof HTMLVideoElement !== 'undefined' && rawVideo instanceof HTMLVideoElement)
            )
        );
        this._videoElement = isRealVideo ? rawVideo : null;
        this._playMethod = context.playMethod || 'DirectPlay';
        this._isHdr = Boolean(context.isHdr);

        log.info(`Media context set: item=${this._itemId}, source=${this._mediaSourceId}, backend=${this._backendType}, playMethod=${this._playMethod}, isHdr=${this._isHdr}`);
    }

    /**
     * ========================================================================
     * Dynamic Stream Inventory Synchronization
     * ========================================================================
     * Updates the internal media streams list without resetting currently active
     * subtitle cues, renderers, or timeline clocks.
     * 
     * This is invoked when external subtitles are downloaded or deleted during an
     * active playback session, ensuring that subsequent track searches via
     * _findSubtitleTrack() immediately recognize the newly attached streams.
     * ========================================================================
     * 
     * @param {Array<Object>} mediaStreams - Fresh array of MediaStreams from the server
     */
    updateMediaStreams(mediaStreams) {
        // Guard against null or undefined payloads
        if (!Array.isArray(mediaStreams)) {
            log.warn('updateMediaStreams called with non-array payload:', mediaStreams);
            return;
        }

        // Update internal streams reference
        this._mediaStreams = mediaStreams;
        log.info(`Dynamic stream inventory updated: ${mediaStreams.length} total streams`);
    }

    // ========================================================================
    // Primary Subtitle
    // ========================================================================

    canTryNativeText(streamIndex) {
        const track = this._findSubtitleTrack(streamIndex);
        const isNativeTextBackend =
            this._backendType === 'exoplayer' ||
            (this._backendType === 'webos' && PlayerSettings.get('webosNativeSubtitles') === true);
        return (
            isNativeTextBackend &&
            this._playMethod === 'DirectPlay' &&
            Boolean(
                this._selectNativeText &&
                    track &&
                    !track.IsExternal &&
                    !track.IsExternalUrl &&
                    ['subrip', 'srt', 'webvtt', 'vtt', 'mov_text', 'tx3g'].includes(track.Codec?.toLowerCase())
            )
        );
    }

    /**
     * Set the primary subtitle track and configure its renderer.
     *
     * @param {number} streamIndex - Jellyfin subtitle stream index (-1 to disable)
     * @returns {Promise<string>} The delivery method chosen
     */
    async setPrimaryTrack(streamIndex) {
        // Clear any existing primary subtitle
        this._clearPrimary();
        const nativeLoad = {};
        this._nativePrimaryLoad = nativeLoad;
        const burnIn = PlayerSettings.get('subtitleBurnIn');
        // Clear any prior native text selection once if we won't try native text for this track
        if (burnIn === 'all' || !this.canTryNativeText(streamIndex)) {
            this._selectNativeText?.(null);
        }

        // =====================================================================
        // Burn-in guard: only suppress client rendering when the user has chosen
        // "Always Burn In" (mode: 'all'). In that mode the server bakes EVERY
        // subtitle format into the video frame, so there is nothing left for us
        // to render and we must stay silent to avoid a ghost overlay.
        //
        // "Auto" (mode: 'allcomplex') only burns bitmap/complex formats (PGS,
        // VOBSUB). Text tracks (ASS, SRT, VTT) are still served as External
        // files, so our ASSRenderer must still handle them — do NOT suppress.
        // =====================================================================
        if (burnIn === 'all') {
            log.info(`Primary subtitle suppressed — server burn-in is active (mode: ${burnIn})`);
            this._onDeliveryChange({ primary: DeliveryMethod.NONE });
            return DeliveryMethod.NONE;
        }

        // Disable subtitles entirely
        if (streamIndex === -1) {
            log.info('Primary subtitles disabled');
            this._onDeliveryChange({ primary: DeliveryMethod.NONE });
            return DeliveryMethod.NONE;
        }

        // Find the subtitle track in the media streams
        const track = this._findSubtitleTrack(streamIndex);
        if (!track) {
            log.warn('Primary subtitle track not found for index:', streamIndex);
            return DeliveryMethod.NONE;
        }

        this._primaryTrack = track;

        if (this.canTryNativeText(streamIndex)) {
            this._primaryDelivery = DeliveryMethod.EMBEDDED_NATIVE;
            const selected = await this._selectNativeText(track);
            if (this._nativePrimaryLoad !== nativeLoad) return DeliveryMethod.NONE;
            if (selected) {
                this._onDeliveryChange({ primary: DeliveryMethod.EMBEDDED_NATIVE, track });
                return DeliveryMethod.EMBEDDED_NATIVE;
            }
        }

        // Determine how to deliver this subtitle
        const delivery = this._determineDeliveryMethod(track);
        this._primaryDelivery = delivery;
        log.info(`Primary subtitle: "${track.DisplayTitle}" (${track.Codec}) → delivery: ${delivery}`);

        // Notify host about the delivery method (so it can delegate to backend if needed)
        this._onDeliveryChange({ primary: delivery, track });

        // If we're handling it ourselves (external text), fetch and parse
        if (delivery === DeliveryMethod.EXTERNAL_TEXT) {
            await this._fetchAndParseCues(track, 'primary');
        } else if (delivery === DeliveryMethod.ASS_CANVAS) {
            await this._loadASSTrack(track);
        } else if (delivery === DeliveryMethod.PGS_BITMAP) {
            await this._loadPGSTrack(track);
        }

        // For EMBEDDED_NATIVE, the host (JellyfinPlayer) will delegate to the
        // backend directly. We don't need to do anything else here.

        return delivery;
    }

    /**
     * Set the secondary subtitle track. Always fetched as external text
     * regardless of whether the track is embedded or not.
     *
     * Only text-renderable codecs are accepted — PGS, image-based, and
     * other non-text formats are rejected here to prevent useless fetches
     * and broken rendering.
     *
     * @param {number} streamIndex - Jellyfin subtitle stream index (-1 to disable)
     * @returns {Promise<string>} The delivery method chosen
     */
    async setSecondaryTrack(streamIndex) {
        // Clear existing secondary subtitle
        this._clearSecondary();

        if (streamIndex === -1) {
            log.info('Secondary subtitles disabled');
            return DeliveryMethod.NONE;
        }

        // Find the track
        const track = this._findSubtitleTrack(streamIndex);
        if (!track) {
            log.warn('Secondary subtitle track not found for index:', streamIndex);
            return DeliveryMethod.NONE;
        }

        // ====================================================================
        // Codec guard — secondary slot ONLY supports text-renderable formats.
        // PGS/image-based/unknown codecs cannot be DOM-text-rendered, so we
        // reject them cleanly here rather than fetching and failing silently.
        // ====================================================================
        if (!this._isSecondaryRenderable(track)) {
            log.warn(`Secondary subtitle rejected: "${track.DisplayTitle}" (${track.Codec}) is not a text-renderable format`);
            return DeliveryMethod.NONE;
        }

        this._secondaryTrack = track;

        // Secondary subtitles are always fetched externally and rendered as text
        // (even if the track is embedded, we request it from the server's API)
        this._secondaryDelivery = DeliveryMethod.EXTERNAL_TEXT;
        log.info(`Secondary subtitle: "${track.DisplayTitle}" (${track.Codec}) → delivery: external_text`);

        await this._fetchAndParseCues(track, 'secondary');

        return DeliveryMethod.EXTERNAL_TEXT;
    }

    /**
     * Forces a fallback to DOM rendering (EXTERNAL_TEXT) for a subtitle track.
     * This is an escape hatch used when the backend player (e.g. Tizen AVPlay)
     * realizes it cannot render an embedded format (e.g. because the track
     * index exceeds a hardcoded limit like AVPlay's 30-text-track maximum).
     *
     * @param {number} streamIndex - Jellyfin subtitle stream index
     */
    async forceExternalTextFallback(streamIndex) {
        log.warn(`Forcing EXTERNAL_TEXT fallback for streamIndex: ${streamIndex}`);
        const track = this._findSubtitleTrack(streamIndex);
        if (!track) return;
        
        // Disable backend processing flags and shift to Text
        this._primaryTrack = track;
        this._primaryDelivery = DeliveryMethod.EXTERNAL_TEXT;
        
        // Notify host (JellyfinPlayer) that we took over rendering
        this._onDeliveryChange({ primary: DeliveryMethod.EXTERNAL_TEXT, track });
        
        // Fetch HTML/VTT cues instead of relying on the backend
        await this._fetchAndParseCues(track, 'primary');
    }

    // ========================================================================
    // Time-Based Cue Updates (the "tick" method)
    // ========================================================================

    /**
     * Called on every time update to check if the active subtitle cue has
     * changed. This drives the DOM-rendered subtitles.
     *
     * For EMBEDDED_NATIVE delivery, the backend handles its own cue updates
     * via onsubtitlechange, so we skip primary ticking in that case.
     *
     * @param {number} currentTimeSeconds - Current playback position in seconds
     */
    tick(currentTimeSeconds) {
        // Tick primary subtitle (only if we're managing it, not the backend)
        if (this._primaryDelivery === DeliveryMethod.EXTERNAL_TEXT && this._primaryCues.length > 0) {
            this._tickCues(currentTimeSeconds, 'primary');
        }

        // Tick secondary subtitle (always managed by us)
        if (this._secondaryDelivery === DeliveryMethod.EXTERNAL_TEXT && this._secondaryCues.length > 0) {
            this._tickCues(currentTimeSeconds, 'secondary');
        }

        // Tick ASS renderer (needed for virtual video backend on Tizen)
        if (this._primaryDelivery === DeliveryMethod.ASS_CANVAS && this._assRenderer) {
            this._assRenderer.tick(currentTimeSeconds);
        }

        // Tick PGS renderer (needed for Tizen AVPlay / manual timing)
        if (this._primaryDelivery === DeliveryMethod.PGS_BITMAP && this._pgsRenderer) {
            this._pgsRenderer.tick(currentTimeSeconds);
        }
    }

    /**
     * Handle an embedded subtitle event from the backend (TizenAVPlayer).
     * Routes the event through to the primary cue callback.
     *
     * @param {Object} data - Subtitle event data from backend
     * @param {string} data.text - Subtitle text
     * @param {number} data.duration - Duration in milliseconds
     */
    handleEmbeddedSubtitleEvent(data) {
        // Only handle if primary delivery is embedded native
        if (this._primaryDelivery !== DeliveryMethod.EMBEDDED_NATIVE) return;

        // Clean text and extract position if present (prefer backend-supplied position when provided)
        if (data && data.text) {
            const rawText = data.text;
            const position = (data.position === 'top' || data.position === 'bottom')
                ? data.position
                : SubtitleParser._detectPosition('', rawText);
            data.text = SubtitleParser._cleanText(rawText);
            data.position = position;
            data.cues = [{
                text: data.text,
                position,
                duration: data.duration
            }];
        }

        // Pass through to the primary cue callback
        this._onPrimaryCue(data);
    }

    // ========================================================================
    // Subtitle Offset
    // ========================================================================

    /**
     * Set the primary subtitle timing offset.
     * Positive = subtitles display later, negative = earlier.
     *
     * @param {number} seconds - Offset in seconds
     */
    setPrimaryOffset(seconds) {
        this._primaryOffset = seconds;
        log.debug(`Primary subtitle offset set: ${seconds}s`);
        if (this._assRenderer) {
            this._assRenderer.setDelay(seconds);
        }
        if (this._pgsRenderer) {
            this._pgsRenderer.setOffset(seconds);
        }
    }

    /**
     * Set the secondary subtitle timing offset.
     * @param {number} seconds - Offset in seconds
     */
    setSecondaryOffset(seconds) {
        this._secondaryOffset = seconds;
        log.debug(`Secondary subtitle offset set: ${seconds}s`);
    }

    /**
     * Get the current primary subtitle offset.
     * @returns {number} Offset in seconds
     */
    getPrimaryOffset() {
        return this._primaryOffset;
    }

    // ========================================================================
    // Getters
    // ========================================================================

    /**
     * Get the current primary delivery method.
     * @returns {string} One of the DeliveryMethod constants
     */
    getPrimaryDelivery() {
        return this._primaryDelivery;
    }

    /**
     * Determines and returns the user-facing name of the currently active subtitle rendering engine.
     * Evaluates backend type, delivery method, and player preferences to identify the active pipeline.
     * 
     * @returns {string} Human-readable renderer description.
     */
    getSubtitleRendererName() {
        // Return 'None' if there's no active track loaded or if delivery is explicitly disabled.
        if (!this._primaryTrack || this._primaryDelivery === DeliveryMethod.NONE) {
            return i18n.t('None') || 'None';
        }

        // Map the internal delivery method constant to a descriptive name.
        switch (this._primaryDelivery) {
            case DeliveryMethod.EMBEDDED_NATIVE: {
                // For native playback, distinguish based on the target OS environment.
                if (this._backendType === 'webos') {
                    return 'WebOS Native';
                } else if (this._backendType === 'tizen') {
                    return 'Tizen AVPlayer Native';
                } else {
                    return 'HTML5 Native';
                }
            }
            case DeliveryMethod.EXTERNAL_TEXT:
                // DOM rendering of parsed text-based formats (VTT, SRT, etc.).
                return 'DOM / Text';
            case DeliveryMethod.ASS_CANVAS: {
                // Determine ASS/SSA renderer engine: default to libass-wasm on platforms
                // with WebAssembly support (Chromium 57+), or libjass on legacy platforms.
                const defaultEngine = platformInfo.hasWasmSupport ? 'libass-wasm' : 'libjass';
                const preferredEngine = PlayerSettings.get('assRenderer') || defaultEngine;
                return preferredEngine;
            }
            case DeliveryMethod.PGS_BITMAP:
                // Graphics/bitmap subtitle rendering engine.
                return 'PGSRenderer';
            default:
                // Fallback for unexpected delivery states.
                return i18n.t('Unknown') || 'Unknown';
        }
    }

    /**
     * Get the current primary subtitle track.
     * @returns {Object|null} The Jellyfin subtitle stream object
     */
    getPrimaryTrack() {
        return this._primaryTrack;
    }

    /**
     * Refresh subtitle styles across managed renderers (ASS, PGS bitmap, text).
     */
    async refreshStyles() {
        // Forward restyling to active PGS canvas renderer
        if (this.isPGSActive()) {
            this.refreshPgsOpacity(this._isHdr);
        }

        // =================================================================
        // Only push ASS style overrides when the primary track is actually
        // being rendered by the ASS canvas.  Checking for the _assRenderer
        // instance alone is not enough — that object persists across track
        // switches and would incorrectly call into ASS while a plain
        // SRT/VTT track is active, triggering an unwanted overlay.
        // =================================================================
        if (this._assRenderer && this._primaryDelivery === DeliveryMethod.ASS_CANVAS) {
            // Sync the master style modifications toggle and preferred engine
            const enableModifications = PlayerSettings.get('enableAssStyleModifications') === true;
            const defaultEngine = platformInfo.hasWasmSupport ? 'libass-wasm' : 'libjass';
            const preferredEngine = PlayerSettings.get('assRenderer') || defaultEngine;
            this._assRenderer.setStyleConfig({ enableModifications, preferredEngine });

            const overrideAssFonts = PlayerSettings.get('subtitleOverrideAssFonts') === true;
            let fontClass = null;
            let fontFamily = null;

            if (overrideAssFonts) {
                const fontId = SubtitleStyles.getCurrentFontId('subtitleFontAss');
                if (fontId) {
                    await FontLoader.loadFont(fontId);
                }
                fontClass = SubtitleStyles.getFontClassName('subtitleFontAss');
                fontFamily = SubtitleStyles.getFontFamily('subtitleFontAss');
            } else if (this._hasContainerFonts) {
                log.info('Using container fonts for ASS; font override toggle is OFF.');
            } else {
                log.info('Override OFF and no container fonts — restoring original ASS fonts.');
            }

            const fontScale = SubtitleStyles.getFontScale('subtitleFontAss');
            // When the override toggle is off, pass null so the ASS file's own outline/shadow values are kept
            const overrideOutlineShadow = PlayerSettings.get('subtitleOverrideAssOutlineShadow') !== false;
            const outlineThickness = overrideOutlineShadow ? PlayerSettings.get('subtitleOutlineThickness') : null;
            const shadowThickness = overrideOutlineShadow ? PlayerSettings.get('subtitleShadowThickness') : null;
            const lineHeight = PlayerSettings.get('subtitleLineHeight');
            const letterSpacing = PlayerSettings.get('subtitleLetterSpacing');
            const bottomOffset = PlayerSettings.get('subtitleBottomOffset');
            
            await this._assRenderer.setFontStyles(fontClass, fontFamily, fontScale, outlineThickness, shadowThickness, lineHeight, letterSpacing, bottomOffset);
        }
    }

    /**
     * Get the current secondary subtitle track.
     * @returns {Object|null}
     */
    getSecondaryTrack() {
        return this._secondaryTrack;
    }

    /**
     * Check if the primary subtitle is being managed by SubtitleManager
     * (as opposed to the backend handling it natively).
     * @returns {boolean}
     */
    isPrimaryManagedByUs() {
        return this._primaryDelivery === DeliveryMethod.EXTERNAL_TEXT ||
               this._primaryDelivery === DeliveryMethod.ASS_CANVAS ||
               this._primaryDelivery === DeliveryMethod.PGS_BITMAP;
    }

    /**
     * Check if the current primary subtitle is an ASS/SSA track.
     * @returns {boolean}
     */
    isASSActive() {
        return this._primaryDelivery === DeliveryMethod.ASS_CANVAS;
    }

    /**
     * Check if the current primary subtitle is a PGS bitmap track.
     * @returns {boolean}
     */
    isPGSActive() {
        return this._primaryDelivery === DeliveryMethod.PGS_BITMAP;
    }

    /**
     * Dynamically update opacity across active PGS bitmap renderer.
     * Propagates active dynamic range (SDR vs HDR) and triggers renderer restyling.
     * @param {boolean} [isHdr] - Optional updated HDR state
     */
    refreshPgsOpacity(isHdr) {
        // Synchronize internal HDR state if supplied
        if (typeof isHdr === 'boolean') {
            this._isHdr = isHdr;
        }

        // Forward restyling command to active PGS canvas renderer
        if (this._pgsRenderer && typeof this._pgsRenderer.updateOpacity === 'function') {
            this._pgsRenderer.updateOpacity(this._isHdr);
        }
    }


    /**
     * Resets all active subtitle cues and clears all visible screen overlays immediately.
     * 
     * Driven by the JellyfinPlayer seek pipeline to prevent stale/ghost cues from lingering on-screen.
     * Unconditionally dispatches empty cues to wipe DOM and canvas overlays across all delivery modes
     * (including EMBEDDED_NATIVE from Tizen AVPlay).
     */
    resetActiveCues() {
        // Log action with high priority for player tracing
        log.info('Resetting active subtitle cues on player seek');

        // Reset primary active cue tracking reference
        this._activePrimaryCue = null;
        this._activePrimaryCues = [];
        this._primaryActiveIndex = -1;

        // Reset secondary active cue tracking reference
        this._activeSecondaryCue = null;
        this._activeSecondaryCues = [];
        this._secondaryActiveIndex = -1;

        // Force callback triggers with empty text to clear DOM text overlays immediately.
        // NOTE: We execute this unconditionally because EMBEDDED_NATIVE cues bypass
        // _activePrimaryCue tracking in SubtitleManager and must still be wiped on seek.
        this._onPrimaryCue({ text: '', duration: 0, cues: [] });
        this._onSecondaryCue({ text: '', duration: 0, cues: [] });

        // Clear ASS renderer canvas if active
        if (this._assRenderer && typeof this._assRenderer.clear === 'function') {
            try {
                this._assRenderer.clear();
            } catch (e) {
                log.debug('Failed to clear ASS renderer:', e);
            }
        }

        // Clear PGS renderer canvas if active
        if (this._pgsRenderer && typeof this._pgsRenderer.clear === 'function') {
            try {
                this._pgsRenderer.clear();
            } catch (e) {
                log.debug('Failed to clear PGS renderer:', e);
            }
        }
    }

    /**
     * Clear the cached active primary cue reference without firing an empty cue callback.
     * Invoked when PlayerPage auto-clears the DOM overlay so that SubtitleManager's
     * internal state remains strictly synchronized with the visual DOM layer.
     */
    clearActivePrimaryCue() {
        // Invalidate primary cue reference so subsequent ticks can re-render if needed
        this._activePrimaryCue = null;
        this._activePrimaryCues = [];
        this._primaryActiveIndex = -1;
    }

    /**
     * Clear the cached active secondary cue reference without firing an empty cue callback.
     * Keeps secondary subtitle tracking aligned with DOM overlay state.
     */
    clearActiveSecondaryCue() {
        // Invalidate secondary cue reference
        this._activeSecondaryCue = null;
        this._activeSecondaryCues = [];
        this._secondaryActiveIndex = -1;
    }

    // ========================================================================
    // Playback State
    // ========================================================================

    /**
     * Notify the ASS renderer that playback has resumed.
     * Resumes CSS animations and the internal rAF loop.
     */
    play() {
        if (this._assRenderer && typeof this._assRenderer.play === 'function') {
            this._assRenderer.play();
        }
    }

    pause() {
        if (this._assRenderer && typeof this._assRenderer.pause === 'function') {
            this._assRenderer.pause();
        }
    }

    // ========================================================================
    // Cleanup
    // ========================================================================

    /**
     * Full cleanup — destroy the subtitle manager and release all resources.
     */
    destroy() {
        // Mark as destroyed FIRST so any in-flight async _loadPGSTrack knows
        // to abort at its next await point rather than creating a zombie renderer.
        this._isDestroyed = true;

        // Bump the load token so any in-progress PGS download/parse loop
        // sees a stale token and exits cleanly.
        this._pgsLoadToken++;

        // ====================================================================
        // Invalidate in-flight ASS download/processing operations on player exit.
        // Bumping this ensures that any pending _loadASSTrack execution
        // aborts immediately rather than attempting to update or show
        // a renderer that is about to be cleared or replaced.
        // ====================================================================
        this._assLoadToken++;

        this._clearPrimary();
        this._clearSecondary();
        this._itemId = null;
        this._mediaSourceId = null;
        this._mediaStreams = [];
        this._mediaAttachments = [];
        if (this._assRenderer) {
            this._assRenderer.destroy();
            this._assRenderer = null;
        }
        if (this._pgsRenderer) {
            this._pgsRenderer.destroy();
            this._pgsRenderer = null;
        }
        log.info('SubtitleManager destroyed');
    }

    // ========================================================================
    // Private: Delivery Method Resolution
    // ========================================================================

    /**
     * Determine the best delivery method for a given subtitle track.
     * Implements the priority chain:
     *
     * 1. Embedded + TizenAV backend → EMBEDDED_NATIVE (native rendering)
     * 2. Text format → EXTERNAL_TEXT (fetch from server API, render on DOM)
     * 3. Future: ASS → ASS_CANVAS
     * 4. Future: PGS → PGS_BITMAP
     * 5. Fallback → NONE (can't render it)
     *
     * @param {Object} track - Jellyfin subtitle stream object
     * @returns {string} DeliveryMethod constant
     * @private
     */
    _determineDeliveryMethod(track) {
        const codec = (track.Codec || '').toLowerCase();
        const isExternal = track.IsExternal === true;
        const isEmbedded = !isExternal;

        // Priority 1: Embedded subtitle on Tizen AVPlay backend
        // AVPlay can natively render embedded text subtitles, BUT ONLY if DirectPlaying.
        // When Transcoding/Remuxing (HLS), native text tracks are unreliable or missing.
        // We restrict this to known text formats to avoid selecting unsupported tracks.
        if (isEmbedded && this._backendType === 'tizen' && this._playMethod === 'DirectPlay') {
            // Samsung AVPlay claims to support mov_text/tx3g natively, but it frequently fails
            // to display them on-screen. We exclude them from native rendering to force
            // fallback to server-side extraction (EXTERNAL_TEXT).
            if (this._isTextFormat(codec) && codec !== 'mov_text' && codec !== 'tx3g') {
                log.debug(`Track "${track.DisplayTitle}" is embedded text + Tizen DirectPlay → EMBEDDED_NATIVE`);
                return DeliveryMethod.EMBEDDED_NATIVE;
            }
        }

        // Priority 2: ASS/SSA → ASS_CANVAS
        if (codec === 'ass' || codec === 'ssa') {
            const burnIn = PlayerSettings.get('subtitleBurnIn');
            if (burnIn === 'allcomplex' || burnIn === 'auto') {
                log.info(`Track "${track.DisplayTitle}" is ASS/SSA, but mode is ${burnIn} -> NONE (Client rendering skipped)`);
                return DeliveryMethod.NONE;
            }

            // CHECK: Force Text Mode
            // If the user wants to disable ASS styling, we treat it as text.
            // This will cause us to fall through to Priority 3 (EXTERNAL_TEXT),
            // which fetches VTT from the server (server-side transcoding).
            const forceText = PlayerSettings.get('disableAssStyling');
            
            if (!forceText) {
                log.debug(`Track "${track.DisplayTitle}" is ASS/SSA → ASS_CANVAS`);
                return DeliveryMethod.ASS_CANVAS;
            } else {
                log.info(`Track "${track.DisplayTitle}" is ASS/SSA but Force Text is ON → falling back to EXTERNAL_TEXT`);
                return DeliveryMethod.EXTERNAL_TEXT;
            }
        }

        // Priority 3: Text-based format → fetch from server and render on DOM
        // The Jellyfin API can extract embedded text subs and serve them as VTT/SRT,
        // so this works for both embedded and external text subtitles.
        if (this._isTextFormat(codec)) {
            log.debug(`Track "${track.DisplayTitle}" is text format (${codec}) → EXTERNAL_TEXT`);
            return DeliveryMethod.EXTERNAL_TEXT;
        }

        // Priority 4: PGS → PGS_BITMAP
        if (codec === 'pgs' || codec === 'pgssub') {
            const burnIn = PlayerSettings.get('subtitleBurnIn');
            if (burnIn === 'allcomplex' || burnIn === 'auto') {
                log.info(`Track "${track.DisplayTitle}" is PGS, but mode is ${burnIn} -> NONE (Client rendering skipped)`);
                return DeliveryMethod.NONE;
            }

            const pgsMode = PlayerSettings.get('pgsPlaybackMode') || 'client';

            if (pgsMode === 'client') {
                log.debug(`Track "${track.DisplayTitle}" is PGS → PGS_BITMAP`);
                return DeliveryMethod.PGS_BITMAP;
            } else {
                log.info(`Track "${track.DisplayTitle}" is PGS, but mode is ${pgsMode} -> NONE (Client rendering skipped)`);
                return DeliveryMethod.NONE;
            }
        }

        // Image-based subtitles (DVDsub etc.) on HTML5 or unknown codecs cannot be rendered.
        // Only notify the user if they haven't already opted into server-side rendering —
        // if burn-in is active, the server handles this format and the toast is just noise.
        log.warn(`No delivery method for track "${track.DisplayTitle}" (codec: ${codec}, embedded: ${isEmbedded}, backend: ${this._backendType})`);

        const burnIn = PlayerSettings.get('subtitleBurnIn');
        if (!burnIn) {
            // Client Renders mode — user doesn't know the server could handle this, tell them
            toast.show(
                i18n.t('SubtitleFormatError', [codec || 'unknown']),
                8000  // 8 s — enough time to actually read and remember
            );
        }

        return DeliveryMethod.NONE;
    }

    /**
     * Load an ASS/SSA track and initialize the ASSRenderer.
     * @param {Object} track
     * @private
     */
    async _loadASSTrack(track) {
        if (!this._itemId || !this._mediaSourceId) return;

        // ====================================================================
        // Stale-load guard — capture the current session token at start.
        //
        // _loadASSTrack is a multi-step asynchronous operation. If the user
        // exits the player, switches tracks, or changes context while loading,
        // we must abort to prevent operations on a null or stale _assRenderer.
        // ====================================================================
        this._assLoadToken++;
        const myToken = this._assLoadToken;

        // ====================================================================
        // Returns true if the loader has been superseded, destroyed, or if
        // the selected track has changed since we started loading.
        // ====================================================================
        const isStale = () => this._isDestroyed || 
                               this._assLoadToken !== myToken || 
                               this._primaryTrack !== track;

        try {
            // Fetch raw ASS content
            // We request the original format (no conversion to vtt)
            const url = MediaHelper.getSubtitleUrl(
                track,
                this._serverUrl,
                this._itemId,
                this._mediaSourceId,
                this._authToken,
                track.Codec // 'ass' or 'ssa'
            );

            log.debug(`Fetching ASS subtitle: ${url}`);
            
            // ================================================================
            // Start fetching subtitle content asynchronously
            // ================================================================
            const subtitleFetchPromise = this._fetchWithHeaders(url).then(async (response) => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.text();
            });

            // Start preloading container fonts or custom font in parallel with the subtitle fetch
            const overrideAssFonts = PlayerSettings.get('subtitleOverrideAssFonts') === true;
            const loadContainerFontsEnabled = PlayerSettings.get('subtitleAssLoadContainerFonts') !== false;
            let fontsPromise;

            if (overrideAssFonts) {
                // If override is enabled, load the custom override font in parallel
                const fontId = SubtitleStyles.getCurrentFontId('subtitleFontAss');
                fontsPromise = fontId ? FontLoader.loadFont(fontId) : Promise.resolve(false);
            } else if (loadContainerFontsEnabled) {
                // Otherwise, download container fonts in parallel.
                // We pass a promise that extracts the ASS font names once the subtitle fetch finishes.
                const assFontnamesPromise = subtitleFetchPromise.then(content => this._extractAssFontnames(content));
                fontsPromise = FontLoader.loadContainerFonts(
                    this._mediaAttachments,
                    this._serverUrl,
                    this._itemId,
                    this._mediaSourceId,
                    this._authToken,
                    assFontnamesPromise
                );
            } else {
                fontsPromise = Promise.resolve([]);
            }

            // ================================================================
            // Wait for both subtitle content to be downloaded and fonts to be loaded/registered in parallel
            // ================================================================
            const [content, loadedFontsResult] = await Promise.all([
                subtitleFetchPromise,
                fontsPromise
            ]);

            // ================================================================
            // Check if the request was superseded during network transmission or font load
            // ================================================================
            if (isStale()) {
                log.info('[ASSRenderer Setup] Aborting load: session is stale after fetch & font load');
                return;
            }

            // Select and initialize ASS subtitle rendering backend with WASM feature gating
            // Default to libass-wasm on platforms with WebAssembly capability (Chromium 57+)
            const defaultEngine = platformInfo.hasWasmSupport ? 'libass-wasm' : 'libjass';
            const preferredEngine = PlayerSettings.get('assRenderer') || defaultEngine;
            let TargetRendererClass;
            
            // Check if the user selected libass-wasm as the preferred renderer
            if (preferredEngine === 'libass-wasm') {
                // Verify hardware/browser support for WebAssembly execution at runtime
                if (LibassWasmRenderer.isSupported()) {
                    TargetRendererClass = LibassWasmRenderer;
                } else {
                    // Fall back to libjass DOM rendering if the engine lacks WebAssembly capability
                    log.warn('libass-wasm requested but WebAssembly is not supported on this platform; falling back to ASSRenderer (libjass)');
                    TargetRendererClass = ASSRenderer;
                }
            } else if (preferredEngine === 'assjs') {
                TargetRendererClass = ASSJSRenderer;
            } else {
                TargetRendererClass = ASSRenderer;
            }

            // Check if existing renderer needs to be swapped out
            if (this._assRenderer && !(this._assRenderer instanceof TargetRendererClass)) {
                this._assRenderer.destroy();
                this._assRenderer = null;
            }

            if (!this._assRenderer) {
                let width = 1920;
                let height = 1080;
                let videoFrameRate = 24;
                const videoStream = this._mediaStreams.find(s => s.Type === 'Video');
                if (videoStream && videoStream.Width && videoStream.Height) {
                    width = videoStream.Width;
                    height = videoStream.Height;
                }
                if (videoStream && videoStream.RealFrameRate) {
                    videoFrameRate = videoStream.RealFrameRate;
                }

                try {
                    this._assRenderer = new TargetRendererClass({
                        container: this._container,
                        video: this._videoElement,
                        width,
                        height,
                        videoFrameRate
                    });
                } catch (initErr) {
                    log.warn(`Failed to initialize ${TargetRendererClass.name}, falling back to ASSRenderer (libjass):`, initErr);
                    TargetRendererClass = ASSRenderer;
                    this._assRenderer = new TargetRendererClass({
                        container: this._container,
                        video: this._videoElement,
                        width,
                        height
                    });
                }
            }

            // Sync master style modifications toggle and engine config
            const enableAssMods = PlayerSettings.get('enableAssStyleModifications') === true;
            this._assRenderer.setStyleConfig({ enableModifications: enableAssMods, preferredEngine });

            // Apply current subtitle font override
            let fontClass = null;
            let fontFamily = null;

            if (overrideAssFonts) {
                fontClass = SubtitleStyles.getFontClassName('subtitleFontAss');
                fontFamily = SubtitleStyles.getFontFamily('subtitleFontAss');
            } else {
                this._hasContainerFonts = Array.isArray(loadedFontsResult) && loadedFontsResult.length > 0;
            }

            const fontScale = SubtitleStyles.getFontScale('subtitleFontAss');
            // When the override toggle is off, pass null so the ASS file's own outline/shadow values are kept
            const overrideOutlineShadow = PlayerSettings.get('subtitleOverrideAssOutlineShadow') !== false;
            const outlineThickness = overrideOutlineShadow ? PlayerSettings.get('subtitleOutlineThickness') : null;
            const shadowThickness = overrideOutlineShadow ? PlayerSettings.get('subtitleShadowThickness') : null;
            const lineHeight = PlayerSettings.get('subtitleLineHeight');
            const letterSpacing = PlayerSettings.get('subtitleLetterSpacing');
            const bottomOffset = PlayerSettings.get('subtitleBottomOffset');
            
            // ================================================================
            // Step 5: Configure styling properties on ASSRenderer upfront
            // ----------------------------------------------------------------
            // By applying the styling options now, we avoid an expensive re-parse 
            // and WebRenderer/wrapper recreation cycle inside setTrack.
            // ================================================================
            await this._assRenderer.setFontStyles(fontClass, fontFamily, fontScale, outlineThickness, shadowThickness, lineHeight, letterSpacing, bottomOffset);

            // ================================================================
            // Check if stale after applying styles
            // ================================================================
            if (isStale()) {
                log.info('[ASSRenderer Setup] Aborting load: session is stale after applying styles');
                return;
            }

            // ================================================================
            // Step 6: Parse the track and create the renderer with fully-loaded fonts
            // ----------------------------------------------------------------
            // The file is preprocessed and parsed once, instantly using the correct
            // customizations, margins, outline sizes, and registered fonts.
            // ================================================================
            await this._assRenderer.setTrack(content);
            
            // ================================================================
            // Check if context changed or was destroyed during track parsing
            // ================================================================
            if (isStale()) {
                log.info('[ASSRenderer Setup] Aborting load: session is stale after setTrack');
                return;
            }

            this._assRenderer.show();

        } catch (err) {
            // ================================================================
            // Skip logging if the session is stale to avoid polluting logs with
            // aborted exceptions from destroyed / closed player instances.
            // ================================================================
            if (!isStale()) {
                const errorMsg = err ? (err.name + ': ' + err.message + '\n' + err.stack) : err;
                log.error('Failed to load ASS track:', errorMsg);
            }
        }
    }

    /**
     * Parse the [V4+ Styles] section of an ASS file and return a Set of all
     * unique Fontname values. The result is passed to FontLoader so it can
     * register each container font attachment under the exact name the ASS
     * file uses, guaranteeing a CSS font-family match at render time.
     *
     * @param {string} assContent - Raw ASS/SSA content string
     * @returns {Set<string>}
     * @private
     */
    _extractAssFontnames(assContent) {
        const fontnames = new Set();
        if (!assContent) return fontnames;

        const lines = assContent.split(/\r?\n/);
        let inStyles = false;
        let styleFormat = null;
        let fontnameIdx = -1;

        for (const line of lines) {
            const trimmed = line.trim();

            // Enter the Styles section
            if (/^\[V4\+?\s*Styles\]/i.test(trimmed)) {
                inStyles = true;
                continue;
            }

            // Leave the Styles section when a new section starts
            if (trimmed.startsWith('[') && inStyles) {
                inStyles = false;
                break; // Styles always come before Events; we can stop here
            }

            if (!inStyles) continue;

            // Capture column order from the Format: line
            if (trimmed.startsWith('Format:')) {
                styleFormat = trimmed.substring(trimmed.indexOf(':') + 1).split(',').map(s => s.trim());
                fontnameIdx = styleFormat.indexOf('Fontname');
                continue;
            }

            // Extract the Fontname from each Style: line
            if (trimmed.startsWith('Style:') && fontnameIdx !== -1) {
                // +1 to skip past the "Style:" prefix itself
                const parts = trimmed.substring(trimmed.indexOf(':') + 1).split(',');
                const fontname = parts[fontnameIdx] ? parts[fontnameIdx].trim() : '';
                if (fontname) fontnames.add(fontname);
            }
        }

        return fontnames;
    }

    /**
     * Load a PGS track and initialize the PGSRenderer.
     *
     * We intentionally pre-fetch the binary .sup file ourselves here rather than
     * passing subUrl to PGSRenderer and letting libpgs fetch it internally.
     *
     * Reason: libpgs's internal loadFromUrl() uses XHR/fetch without propagating
     * errors back to the caller. On Tizen, this silently fails (bad MIME type,
     * Tizen XHR quirk, or timing issue), leaving `updateTimestamps` empty forever.
     * When timestamps are empty, `renderAtTimestamp` always returns index -1,
     * and after the very first -1 render the dedup guard (`previousTimestampIndex`)
     * keeps blocking every subsequent call — subtitle never appears.
     *
     * By fetching here, we get proper error logging and can abort cleanly.
     *
     * @param {Object} track
     * @private
     */
    async _loadPGSTrack(track) {
        if (!this._itemId || !this._mediaSourceId) return;

        // ====================================================================
        // Stale-load guard — capture the current session token at start.
        //
        // _loadPGSTrack is a long-running async function (URL probe + up to
        // 24 chunked Range requests on a 120 MB file). If the user exits
        // the player (or switches tracks) while a download is in progress,
        // destroy() / _clearPrimary() bumps this._pgsLoadToken. After every
        // await we compare our captured token to the current one — if they
        // differ, we abort and do NOT create a renderer, preventing a zombie
        // PGSRenderer from appearing after the SubtitleManager is destroyed.
        // ====================================================================
        this._pgsLoadToken++;
        const myToken = this._pgsLoadToken;

        /** Returns true if this invocation has been superseded or destroyed. */
        const isStale = () => this._isDestroyed || this._pgsLoadToken !== myToken;

        try {
            // Build the subtitle URL — use the server-provided DeliveryUrl directly,
            // just as jellyfin-web does in getTextTrackUrl(track, item) with no format
            // override.  The server bakes the correct extension plus the start-position
            // segment into DeliveryUrl; we must not override it.
            const url = MediaHelper.getSubtitleUrl(
                track,
                this._serverUrl,
                this._itemId,
                this._mediaSourceId,
                this._authToken
                // No format arg → uses track.DeliveryUrl as-is
            );

            // Destroy any existing renderer before creating a new one.
            if (this._pgsRenderer) {
                this._pgsRenderer.destroy();
                this._pgsRenderer = null;
            }

            let subUrl = url;
            const subBuffer = null;

            // ================================================================
            // URL validation and Chunked Download Fallback
            //
            // Only performed for external subtitles. If the subtitle is embedded,
            // the server extracts it on the fly. Probing an embedded subtitle
            // tricks the server into extracting it fully just to serve the 'bytes=0-0'
            // range, which blocks the connection for several minutes and causes
            // a duplicate extraction delay when the Worker actually requests it.
            // ================================================================
            if (track.IsExternal) {
                log.info(`Validating external PGS subtitle URL: ${url}`);
                const probeResponse = await this._fetchWithHeaders(url, {
                    headers: { Range: 'bytes=0-0' }
                });

                if (isStale()) return;

                if (!probeResponse.ok) {
                    throw new Error(`Server returned HTTP ${probeResponse.status} for PGS subtitle: ${url}`);
                }

                const contentRange = probeResponse.headers.get('content-range');
                const contentLength = probeResponse.headers.get('content-length');
                const totalBytes = contentRange
                    ? parseInt(contentRange.split('/')[1], 10)
                    : parseInt(contentLength || '0', 10);
                
                // Tizen Chunked Download Fallback for very large DirectPlay PGS streams
                if (platformInfo.isTizen && totalBytes > 0) {
                    const sizeLabel = `${(totalBytes / 1024 / 1024).toFixed(1)} MB`;
                    log.info(`Tizen detected — downloading external PGS via 5MB chunks (Total: ${sizeLabel})...`);
                    const chunkSize = 5 * 1024 * 1024;
                    const buffer = new Uint8Array(totalBytes);
                    let offset = 0;
                    let lastPercent = 0;

                    while (offset < totalBytes) {
                        if (isStale()) return;
                        const end = Math.min(offset + chunkSize - 1, totalBytes - 1);
                        const chunkResp = await this._fetchWithHeaders(url, {
                            headers: { Range: `bytes=${offset}-${end}` }
                        });

                        if (!chunkResp.ok) throw new Error(`Chunk fetch failed: ${chunkResp.status}`);
                        const chunkArray = new Uint8Array(await chunkResp.arrayBuffer());
                        buffer.set(chunkArray, offset);
                        offset += chunkArray.byteLength;

                        const percent = Math.floor((offset / totalBytes) * 100);
                        if (percent >= lastPercent + 25 || offset === totalBytes) {
                            log.debug(`PGS Download progress: ${percent}%`);
                            lastPercent = percent;
                        }
                    }

                    if (isStale()) return;
                    
                    // Progressive parsing fix
                    const blob = new Blob([buffer.buffer], { type: 'application/octet-stream' });
                    subUrl = URL.createObjectURL(blob);
                    log.info(`Blob URL created for progressive parsing: ${subUrl.slice(0, 40)}...`);
                }
            } else {
                log.info(`Skipping probe for embedded PGS track — handing URL directly to renderer.`);
            }

            this._pgsRenderer = new PGSRenderer({
                track,
                container: this._container,
                videoElement: this._videoElement,
                subUrl,
                subBuffer,
                timeOffset: this._primaryOffset,
                isHdr: this._isHdr
            });

        } catch (err) {
            // Ignore errors from stale/superseded sessions — don't pollute the log
            if (!isStale()) {
                log.error('Failed to load PGS track:', err?.message || err);
            }
        }
    }


    /**
     * Check if a codec is a text-based subtitle format that we can parse.
     * @param {string} codec - Subtitle codec name (lowercase)
     * @returns {boolean}
     * @private
     */
    _isTextFormat(codec) {
        return TEXT_FORMATS.includes(codec);
    }

    /**
     * Check if a subtitle track can be rendered in the secondary slot.
     *
     * Secondary subtitles are always DOM-text-rendered, so we only accept
     * pure text codecs plus ASS/SSA (which the server can transcode to VTT).
     * PGS and image-based formats are not supported and must be rejected.
     *
     * @param {Object} track - Subtitle stream object with a Codec property
     * @returns {boolean} True if the track can be shown in the secondary slot
     * @private
     */
    _isSecondaryRenderable(track) {
        const codec = (track.Codec || '').toLowerCase();
        // Text formats can be fetched directly; ASS/SSA are transcoded to VTT by the server
        return this._isTextFormat(codec) || codec === 'ass' || codec === 'ssa';
    }

    // ========================================================================
    // Private: Track Lookup
    // ========================================================================

    /**
     * Find a subtitle track in the current media streams by its stream index.
     * @param {number} streamIndex - Jellyfin subtitle stream index
     * @returns {Object|null} The matching subtitle stream, or null
     * @private
     */
    _findSubtitleTrack(streamIndex) {
        return this._mediaStreams.find(
            (s) => s.Type === 'Subtitle' && s.Index === streamIndex
        ) || null;
    }

    // ========================================================================
    // Private: Fetch & Parse
    // ========================================================================

    /**
     * Fetch a subtitle track from the Jellyfin API and parse it into cues.
     * We request VTT format from the server — it handles conversion for us.
     *
     * @param {Object} track - Subtitle stream object
     * @param {'primary'|'secondary'} slot - Which subtitle slot to populate
     * @private
     */
    async _fetchAndParseCues(track, slot) {
        if (!this._itemId || !this._mediaSourceId) {
            log.error(`Cannot fetch subtitle — missing media context (${slot})`);
            return;
        }

        const loadKey = slot === 'primary' ? '_primaryTextLoad' : '_secondaryTextLoad';
        const load = {};
        this[loadKey] = load;
        const isCurrent = () => !this._isDestroyed && this[loadKey] === load &&
            (slot === 'primary' ? this._primaryTrack : this._secondaryTrack) === track;

        try {
            // Build the subtitle URL — Jellyfin converts to VTT on the fly
            const url = MediaHelper.getSubtitleUrl(
                track,
                this._serverUrl,
                this._itemId,
                this._mediaSourceId,
                this._authToken,
                'vtt'  // Request VTT format; server transcodes from any source format
            );


            // ================================================================
            // Fetch the subtitle VTT text from server asynchronously
            // ================================================================
            const response = await this._fetchWithHeaders(url);
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const text = await response.text();
            
            // ================================================================
            // Guard: If the player has been destroyed, or the active track for
            // this slot has been changed during the fetch, abort immediately.
            // This prevents out-of-order responses from overwriting the correct cues.
            // ================================================================
            if (!isCurrent()) return;

            const cues = SubtitleParser.parse(text);

            // ================================================================
            // Re-verify track validity after the CPU-heavy parsing step
            // ================================================================
            if (!isCurrent()) return;

            // Store parsed cues in the correct slot and compute maximum cue duration
            // for fast O(1)/O(log N) overlapping interval searches during playback
            if (slot === 'primary') {
                this._primaryCues = cues;
                this._primaryMaxDuration = this._computeMaxCueDuration(cues);
                this._activePrimaryCue = null;
                this._activePrimaryCues = [];
                this._primaryActiveIndex = -1;
            } else {
                this._secondaryCues = cues;
                this._secondaryMaxDuration = this._computeMaxCueDuration(cues);
                this._activeSecondaryCue = null;
                this._activeSecondaryCues = [];
                this._secondaryActiveIndex = -1;
            }

            log.info(`Parsed ${cues.length} ${slot} subtitle cues from "${track.DisplayTitle}"`);
        } catch (err) {
            // ================================================================
            // Only log and clear if the track is still current for this slot.
            // If the track changed, we don't care about errors from the stale request.
            // ================================================================
            if (isCurrent()) {
                log.error(`Failed to fetch/parse ${slot} subtitle:`, err ? (err.name + ': ' + err.message + '\n' + err.stack) : err);

                // Clear cues on failure
                if (slot === 'primary') {
                    this._primaryCues = [];
                    this._activePrimaryCue = null;
                    this._activePrimaryCues = [];
                    this._primaryActiveIndex = -1;
                    this._primaryMaxDuration = 10;
                } else {
                    this._secondaryCues = [];
                    this._activeSecondaryCue = null;
                    this._activeSecondaryCues = [];
                    this._secondaryActiveIndex = -1;
                    this._secondaryMaxDuration = 10;
                }
            }
        }
    }

    /**
     * Calculates the maximum duration across all cues in a track.
     * Used by the interval search algorithm in _tickCues to bound backwards
     * traversal without missing long signs or background cues.
     *
     * @param {Array<Object>} cues - Array of cue objects
     * @returns {number} Maximum cue duration in seconds
     * @private
     */
    _computeMaxCueDuration(cues) {
        let max = 10;
        if (!cues || cues.length === 0) return max;
        for (let i = 0; i < cues.length; i++) {
            const dur = cues[i].end - cues[i].start;
            if (dur > max) {
                max = dur;
            }
        }
        return max;
    }

    // ========================================================================
    // Private: Cue Ticking
    // ========================================================================

    /**
     * Filters out the dying tail of an older cue when a newer sequential cue
     * in the same screen hemisphere overlaps it by less than 1 second.
     * Prevents brief two-line stacking flicker ("ghosting") caused by slight
     * timing bleed between consecutive dialogue lines, while preserving:
     * - Cross-hemisphere overlaps (e.g. top sign + bottom dialogue)
     * - Short nested cues whose end time falls within an ongoing cue
     * - True concurrent dialogue with >= 1.0s of overlap
     *
     * @param {Array<Object>} activeCues - Chronologically sorted active cues
     * @returns {Array<Object>} Filtered active cues
     * @private
     */
    _filterBriefTailOverlaps(activeCues) {
        // Minimum overlap duration (seconds) required to stack same-position cues
        const MIN_READABLE_OVERLAP_SEC = 1.0;

        if (!activeCues || activeCues.length <= 1) {
            return activeCues;
        }

        // Evaluate each older cue against subsequent newer cues
        return activeCues.filter((older, i) => {
            const olderPos = older.position || 'bottom';

            for (let j = i + 1; j < activeCues.length; j++) {
                const newer = activeCues[j];
                const newerPos = newer.position || 'bottom';

                // Cross-hemisphere cues (top vs bottom) render in separate overlays
                // and never cause layout shifts, so keep both
                if (olderPos !== newerPos) {
                    continue;
                }

                // Only trim when the newer cue outlives the older cue (handoff);
                // short nested cues (newer.end <= older.end) keep both visible
                if (newer.end > older.end && (older.end - newer.start) < MIN_READABLE_OVERLAP_SEC) {
                    return false;
                }
            }

            return true;
        });
    }

    /**
     * Check if active cues have changed for a given subtitle slot, and
     * fire the appropriate callback if so.
     *
     * Supports simultaneous overlapping cues (e.g. concurrent dialogue and signs,
     * multiple speakers) without skipping or dropping intermediate cues.
     *
     * @param {number} currentTimeSeconds - Current playback position
     * @param {'primary'|'secondary'} slot - Which subtitle slot to tick
     * @private
     */
    _tickCues(currentTimeSeconds, slot) {
        const cues = slot === 'primary' ? this._primaryCues : this._secondaryCues;
        const offset = slot === 'primary' ? this._primaryOffset : this._secondaryOffset;
        const callback = slot === 'primary' ? this._onPrimaryCue : this._onSecondaryCue;
        const maxDuration = slot === 'primary' ? this._primaryMaxDuration : this._secondaryMaxDuration;

        if (!cues || cues.length === 0) {
            return;
        }

        // Apply the user's timing offset
        const adjustedTime = currentTimeSeconds - offset;

        // =====================================================================
        // Optimized Stateful Interval Search:
        // Cues are sorted by start time. To capture ALL overlapping cues at adjustedTime,
        // we first identify the latest cue index whose start time <= adjustedTime (upperBound).
        //
        // In sequential playback, we probe forward or backward from the cached index (O(1)).
        // On seek or rapid scrubbing, we fall back to binary search (O(log N)).
        // =====================================================================
        const currentIndex = slot === 'primary' ? this._primaryActiveIndex : this._secondaryActiveIndex;
        let upperBound = -1;

        // 1. Fast O(1) sequential forward progression
        if (currentIndex >= 0 && currentIndex < cues.length) {
            if (cues[currentIndex].start <= adjustedTime) {
                upperBound = currentIndex;
                while (upperBound + 1 < cues.length && cues[upperBound + 1].start <= adjustedTime) {
                    upperBound++;
                }
            } else if (currentIndex > 0 && cues[currentIndex - 1].start <= adjustedTime) {
                // Minor seek-back or paused clock jitter
                upperBound = currentIndex - 1;
                while (upperBound > 0 && cues[upperBound].start > adjustedTime) {
                    upperBound--;
                }
            }
        }

        // 2. Binary search fallback on seek / non-contiguous jump
        if (upperBound === -1) {
            let low = 0;
            let high = cues.length - 1;
            while (low <= high) {
                const mid = (low + high) >> 1;
                if (cues[mid].start <= adjustedTime) {
                    upperBound = mid;
                    low = mid + 1; // Seek further right to find latest start time <= adjustedTime
                } else {
                    high = mid - 1;
                }
            }
        }

        // 3. Interval collection:
        // A cue is active at adjustedTime iff: cue.start <= adjustedTime <= cue.end.
        // Because cues are sorted by start time:
        // - No cue after upperBound can have cue.start <= adjustedTime.
        // - Any active cue must have cue.start >= adjustedTime - maxDuration.
        // We scan backwards from upperBound, breaking immediately once start < minStart.
        let activeCues = [];
        if (upperBound >= 0) {
            const minStart = adjustedTime - maxDuration;
            for (let i = upperBound; i >= 0; i--) {
                const cue = cues[i];
                if (cue.start < minStart) {
                    break; // Cues prior to this cannot reach adjustedTime
                }
                if (adjustedTime <= cue.end) {
                    activeCues.push(cue);
                }
            }
            // Reverse so active cues appear in authored timeline order
            activeCues.reverse();
        }

        // Cache search index for the subsequent tick
        if (slot === 'primary') {
            this._primaryActiveIndex = upperBound;
        } else {
            this._secondaryActiveIndex = upperBound;
        }

        // Check user preference for overlapping cues (defaults to true)
        const allowOverlapping = PlayerSettings.get('subtitleOverlappingCues') !== false;
        if (activeCues.length > 1) {
            if (!allowOverlapping) {
                // When disabled, replicate legacy single active cue presentation:
                // if an already active cue is still in progress, maintain it until its end time
                const currentCue = slot === 'primary' ? this._activePrimaryCue : this._activeSecondaryCue;
                if (currentCue && activeCues.includes(currentCue)) {
                    activeCues = [currentCue];
                } else {
                    // Otherwise present only the first matching cue
                    activeCues = [activeCues[0]];
                }
            } else {
                // Suppress brief (< 1s) same-hemisphere tail overlaps to prevent
                // two-line stacking flicker on sequential cues with slight timing bleed
                activeCues = this._filterBriefTailOverlaps(activeCues);
            }
        }

        // Retrieve existing active cues for change detection
        const currentActive = slot === 'primary' ? this._activePrimaryCues : this._activeSecondaryCues;

        // Check if the set of active cues actually changed (to prevent redundant DOM layout reflows)
        let changed = currentActive.length !== activeCues.length;
        if (!changed) {
            for (let i = 0; i < activeCues.length; i++) {
                if (activeCues[i] !== currentActive[i]) {
                    changed = true;
                    break;
                }
            }
        }

        if (changed) {
            if (slot === 'primary') {
                this._activePrimaryCues = activeCues;
                this._activePrimaryCue = activeCues[0] || null;
            } else {
                this._activeSecondaryCues = activeCues;
                this._activeSecondaryCue = activeCues[0] || null;
            }

            if (activeCues.length > 0) {
                // Find maximum end time across all active cues for sync timer clearing
                let maxEnd = activeCues[0].end;
                let maxDurationSec = activeCues[0].end - activeCues[0].start;
                for (let i = 1; i < activeCues.length; i++) {
                    if (activeCues[i].end > maxEnd) {
                        maxEnd = activeCues[i].end;
                    }
                    const dur = activeCues[i].end - activeCues[i].start;
                    if (dur > maxDurationSec) {
                        maxDurationSec = dur;
                    }
                }

                // Dispatch active cues array along with joined text for backwards compatibility
                callback({
                    text: activeCues.map(c => c.text).join('<br>'),
                    cues: activeCues,
                    duration: maxDurationSec * 1000,
                    // Absolute cue end position in video ticks (100ns units)
                    endTicks: Math.round((maxEnd + offset) * 10000000)
                });
            } else {
                // Silence / no active cues — clear screen overlays
                callback({
                    text: '',
                    cues: [],
                    duration: 0,
                    endTicks: null
                });
            }
        }
    }

    // ========================================================================
    // Private: Cleanup Helpers
    // ========================================================================

    /**
     * Clear all primary subtitle state and notify the host.
     * @private
     */
    _clearPrimary() {
        this._nativePrimaryLoad = null;
        const wasActive = this._primaryTrack !== null;

        this._primaryTrack = null;
        this._primaryDelivery = DeliveryMethod.NONE;
        this._primaryCues = [];
        this._activePrimaryCue = null;
        this._activePrimaryCues = [];
        this._primaryActiveIndex = -1;
        this._primaryOffset = 0;
        this._primaryMaxDuration = 10;

        // Invalidate any in-flight PGS download by bumping the load token.
        // _loadPGSTrack captures myToken at entry and checks isStale() after
        // each await — bumping here causes it to abort at the next chunk boundary
        // rather than completing and creating a renderer for the wrong track.
        this._pgsLoadToken++;

        // ====================================================================
        // Also invalidate any in-flight ASS download/processing pipeline.
        // Bumping this ensures that any pending _loadASSTrack execution
        // aborts immediately rather than attempting to update or show
        // a renderer that is about to be cleared or replaced.
        // ====================================================================
        this._assLoadToken++;

        // Clear the display if something was showing
        if (wasActive) {
            this._onPrimaryCue({ text: '', cues: [] });
        }
        
        // Soft-reset ASS if it was active — this stops the clock and drops the
        // track's ASS object/renderer so the instance is fully dormant. The DOM
        // wrapper and video event listeners are kept so setTrack() can cheaply
        // reuse the same instance next time an ASS subtitle is loaded.
        if (this._assRenderer) {
            this._assRenderer.clearTrack();
        }
        
        // Destroy PGS renderer to stop worker and clear canvas
        if (this._pgsRenderer) {
            this._pgsRenderer.destroy();
            this._pgsRenderer = null;
        }
    }

    /**
     * Clear all secondary subtitle state and notify the host.
     * @private
     */
    _clearSecondary() {
        const wasActive = this._secondaryTrack !== null;

        this._secondaryTrack = null;
        this._secondaryDelivery = DeliveryMethod.NONE;
        this._secondaryCues = [];
        this._activeSecondaryCue = null;
        this._activeSecondaryCues = [];
        this._secondaryActiveIndex = -1;
        this._secondaryOffset = 0;
        this._secondaryMaxDuration = 10;

        // Clear the display if something was showing
        if (wasActive) {
            this._onSecondaryCue({ text: '', cues: [] });
        }
    }
}

// Export the delivery method constants for use by other modules
export { DeliveryMethod };
