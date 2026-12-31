/**
 * TizenAVPlayer - Tizen Native Video Backend
 *
 * Uses Tizen's AVPlay API for hardware-accelerated playback on Samsung TVs.
 * Provides better codec support and performance than HTML5 video on Tizen.
 *
 * @module core/TizenAVPlayer
 */

import { MediaHelper } from './MediaHelper.js';
import { isAudioOnlyMediaSource } from './StreamUtils.js';
import { logger } from '../../utils/Logger.js';
import { detectTizenVersion, getDeviceCapabilities } from '../../api/profiles/TizenProfile.js';
import { PlayerSettings } from '../../utils/PlayerSettings.js';
import { customHeaders } from '../../utils/CustomHeaders.js';
import { tizenAdapter } from '../../tizen/TizenAdapter.js';

const log = logger.create('TizenAVPlayer');

// ────────────────────────────────────────────────────────────────────────────
// Lazy Platform Capability and Firmware Detection
// ────────────────────────────────────────────────────────────────────────────
// Cached lazily to prevent executing Tizen hardware/firmware detection at module
// import time when running on non-Tizen platforms (e.g. desktop web or WebOS).
let _cachedTizenVersion = null;
let _cachedDeviceCaps = null;

function getTizenVersion() {
    if (_cachedTizenVersion === null) {
        _cachedTizenVersion = detectTizenVersion();
    }
    return _cachedTizenVersion;
}

function getTizenDeviceCaps() {
    if (_cachedDeviceCaps === null) {
        _cachedDeviceCaps = getDeviceCapabilities();
    }
    return _cachedDeviceCaps;
}

// ────────────────────────────────────────────────────────────────────────────
// Audio Capability Detection Helpers
// ────────────────────────────────────────────────────────────────────────────
// Evaluates user settings ('enable', 'disable', 'auto') for high-end audio
// formats. On 'auto', we dynamically query getDeviceCapabilities() to see
// if the current TV hardware actually advertises native decoding capability
// for DTS and TrueHD.
// ────────────────────────────────────────────────────────────────────────────
const isTrueHdSupported = () => {
    const setting = PlayerSettings.get('enableTrueHd');
    if (setting === 'enable') return true;
    if (setting === 'disable') return false;
    try {
        const caps = getTizenDeviceCaps();
        return !!caps?.truehd;
    } catch (e) {
        return false;
    }
};

const isDtsSupported = () => {
    const setting = PlayerSettings.get('enableDts');
    if (setting === 'enable') return true;
    if (setting === 'disable') return false;
    try {
        const caps = getTizenDeviceCaps();
        return !!caps?.dts;
    } catch (e) {
        return false;
    }
};

// ============================================================================
// TizenAVPlayer Class
// ============================================================================

// Id of the <object type="application/avplayer"> element that hosts the AVPlay
// hardware plane during real playback. The id lets a previous session's node be
// re-adopted instead of duplicated, and lets destroy() clean up after a crash.
const AVPLAY_OBJECT_ID = 'litefin-avplayer-host';

export class TizenAVPlayer {
    /**
     * @param {Object} options
     * @param {HTMLElement} options.container - Container element
     * @param {Object} options.settings - Settings manager
     * @param {Function} options.onEvent - Event callback
     */
    constructor(options) {
        this.container = options.container;
        this.settings = options.settings;
        this.onEvent = options.onEvent || (() => { });

        // ====================================================================
        // State
        // ====================================================================

        this._currentSrc = null;
        this._currentPlayOptions = null;
        // <object type="application/avplayer"> owned by this player instance
        this._avplayObjectEl = null;
        this._duration = 0;
        this._isPlaying = false;
        this._isTizenPlaying = false;
        this._bufferingComplete = false;
        this._isPrepared = false;
        this._hasEmittedPlaying = false;

        // Volume (Tizen stores 0-100)
        this._volume = MediaHelper.getSavedVolume() * 100;
        this._isMuted = false;

        // Aspect ratio mode ('auto' | 'stretch')
        this._aspectRatio = options.aspectRatio || 'auto';

        // Position tracking
        this._positionTimer = null;

        // Pending track selection (applied on buffering complete)
        this._pendingAudioIndex = null;
        this._pendingSubtitleIndex = null;

        // Current track indices (Jellyfin indices)
        this._currentAudioStreamIndex = null;
        this._currentSubtitleStreamIndex = null;

        // Tracks the actively selected internal Tizen TEXT track index
        this._activeTizenSubtitleIndex = null;

        // Tracks the actively selected internal Tizen AUDIO track index.
        // Stored in player state to allow re-asserting or unsticking the audio
        // decoder pipeline when Samsung AVPlay drops or desyncs the audio stream during seek.
        this._activeTizenAudioIndex = null;

        // Flag indicating whether active audio track re-assertion is pending playback stabilization
        this._pendingAudioTrackReassert = false;

        // Subtitle offset in seconds (applied via AVPlay's native API)
        this._subtitleOffset = 0;

        // Suspend/restore state for app backgrounding
        this._suspendedUrl = null;
        this._suspendedPositionMs = 0;
        this._isSuspended = false;
        this._wasPlayingBeforeSuspend = false;

        // Throttle for timeupdate events
        this._lastTimeUpdateTicks = 0;

        // Authoritative presentation timestamp (in seconds) of the currently rendered video frame.
        // Anchored directly to AVPlay's hardware presentation clock from oncurrentplaytime(time)
        // or user seek targets, preventing subtitle desync caused by demuxer keyframe drift.
        this._currentTimeSec = 0;

        // When pause() is called while AVPlay is mid-seek or mid-buffer, the native
        // avplay.pause() call would throw PLAYER_ERROR_INVALID_OPERATION. Instead,
        // we set this flag and apply the native pause the next time _checkNativePlay()
        // is called (which happens when buffering completes). This prevents AVPlay from
        // secretly resuming playback after a SyncPlay-triggered seek+handshake.
        this._pendingPause = false;

        // Safety timeout ID utilized to guarantee post-seek playback state correction.
        // On various Samsung Tizen AVPlay configurations, seeking to cached chunks might
        // not fire buffering events, leaving the player asleep in a READY state.
        this._seekSafetyTimeoutId = null;

        // Guards against calling play() or other AVPlay APIs while seekTo is in progress.
        // Per Samsung docs, no other API may be called between seekTo() and its callback.
        // onbufferingcomplete can fire during seek and would otherwise trigger _checkNativePlay
        // which calls play() — violating the contract and causing native decoder freezes.
        this._seekInProgress = false;

        // Authoritative native AVPlay seek lock. Unlike _seekInProgress (which the
        // 6000ms watchdog may clear to unblock UI/remux escalation), this lock is
        // ONLY released when the native seekTo() callback fires or on teardown.
        // No AVPlay API call is permitted while _nativeSeekInFlight is true.
        this._nativeSeekInFlight = false;

        // Tracks whether native subtitles were muted specifically for an active seek,
        // ensuring both success and error paths restore subtitle visibility.
        this._mutedSubtitlesForSeek = false;

        // Monotonic session counter incremented on play(), stop(), and destroy()
        // so stale async continuations (manifest polling, prepareAsync, sleeps)
        // abort cleanly without mutating a newer playback session.
        this._playGeneration = 0;

        // Set when the last seekTo() never called back and the failsafe in _safeSeekTo()
        // gave up on it. Such a seek has not landed, whatever a clock reports.
        this._seekTimedOut = false;

        // Tracks whether onbufferingcomplete fired during an active seek.
        // When seek is in progress, onbufferingcomplete is suppressed (can't call
        // _checkNativePlay). This flag lets the seek success callback know that
        // the hardware buffer is already filled and play() can proceed immediately.
        this._bufferingCompleteDuringSeek = false;

        // Tracks if Tizen AVPlay has actively fired onbufferingstart and is
        // waiting on onbufferingcomplete to refill the network pipeline.
        this._isNativeBuffering = false;

        // Queue for operations that arrive during seek. Per Samsung docs, no
        // AVPlay API calls are permitted between seekTo() and its callback.
        // When play/pause is requested during seek, the operation is saved here
        // and applied after the seek completes.
        this._pendingOpAfterSeek = null;
        // Track pending user seek requested while AVPlay was still in READY state
        // (before play() / first frame). Flushed once playback starts so we
        // never call seekTo() or setSilentSubtitle() in READY state.
        this._pendingReadySeekTicks = null;
        this._pendingReadySeekOptions = null;
        this._readySeekRetryTimerId = null;
        this._pendingResumeSeekTimerId = null;
        this._resumeSeekInFlight = false;
        this._activeSeekToken = 0;

        // If a second seek arrives while one is in flight, queue it here and
        // execute after the current seek finishes.
        this._queuedSeekPositionMs = null;
        this._queuedSeekPositionTicks = null;
        this._queuedSeekOptions = null;
        this._queuedSeekTimerId = null;

        // ── Subtitle Track Change Cooldown ───────────────────────────────────
        // Samsung's hardware decoder needs a settling period after
        // setSelectTrack('TEXT') track selection calls. Issuing seekTo()
        // during this window causes a permanent native decoder crash that
        // requires a full TV restart. We track the last track-change time
        // and defer seeks that arrive within the cooldown period.
        // NOTE: Routine mute/unmute and post-seek track assertions do NOT update
        // this timestamp, ensuring rapid consecutive seeks remain fast and responsive.
        this._lastSubtitleTrackChangeTime = 0;
        this._deferredSeekTicks = null;
        this._deferredSeekTimerId = null;

        // Initial buffer gate timeout ID (3s safety fallback)
        this._initialBufferTimeoutId = null;

        // Post-seek buffer fallback timeout ID. If onbufferingstart fires during
        // a seek but onbufferingcomplete never arrives (common when the seek was
        // performed while paused), _bufferingComplete stays false and playback
        // resume is permanently blocked. This timer mirrors the initial-buffer
        // fallback and forces the gate open after a short window.
        this._seekBufferTimeoutId = null;

        // ── DirectPlay Seek Verification Guard ───────────────────────────────
        // When DirectPlaying raw progressive containers (such as MKVs with
        // missing SeekHead cues), AVPlay may accept seekTo() without actually
        // jumping or may silently fail to decode from the target keyframe.
        // This timer verifies playhead arrival and triggers remux escalation.
        this._directSeekVerifyTimeout = null;
        this._directSeekTargetSec = null;
        this._directSeekPositionTicks = null;
        this._directSeekStartTime = 0;

        // ── Buffering Deadlock Detection ─────────────────────────────────────
        //
        // Certain MKV files contain audio tracks with a "delay relative to video"
        // field (e.g. 12s+). When AVPlay attempts DirectPlay, it tries to buffer
        // both audio and video streams simultaneously, but the audio data doesn't
        // start until many seconds into the file. This causes AVPlay's internal
        // demuxer to buffer indefinitely — onbufferingcomplete never fires, and
        // playback never begins.
        //
        // This timer starts when initial buffering begins. If buffering does not
        // complete within 30 seconds, we surface the error screen so the user
        // can pick a different playback method (e.g. Remux or Transcode) where
        // FFmpeg normalizes the audio timing before streaming.
        // ─────────────────────────────────────────────────────────────────────
        this._bufferingDeadlockTimeoutId = null;

        // Check Tizen availability: prioritize webapis (Samsung Hardware API) over tizen (Universal API)
        // On most Samsung TVs, webapis.avplay is the direct hardware interface.
        const avplay = window.webapis?.avplay || window.tizen?.avplay || null;
        this._avplay = avplay;

        if (!this._avplay) {
            log.warn('Tizen AVPlay API not available');
        }
    }

    // ========================================================================
    // Initialization
    // ========================================================================

    /**
     * Retrieve active video stream dimensions and display aspect ratio (DAR) from
     * hardware stream info or Jellyfin media source metadata.
     *
     * Non-square pixel media (such as standard-definition DVD remuxes encoded in NTSC 720x480
     * or PAL 720x576) have a pixel storage matrix whose aspect ratio differs significantly
     * from the intended presentation display aspect ratio (e.g., 4:3 or 16:9 anamorphic).
     * This method extracts both the pixel dimensions and the authoritative display aspect ratio.
     *
     * @private
     * @returns {{width: number, height: number, aspectRatio: number, isAnamorphic: boolean}}
     */
    _getVideoDimensions() {
        // Track pixel matrix width and height
        let vw = 0;
        let vh = 0;
        // String representation of the presentation aspect ratio (e.g., '4:3', '16:9')
        let aspectStr = '';

        // --------------------------------------------------------------------
        // 1. Hardware Stream Inspection
        // --------------------------------------------------------------------
        // Query the live AVPlay hardware pipeline for active stream descriptors
        if (this._avplay && typeof this._avplay.getCurrentStreamInfo === 'function') {
            try {
                const streamInfo = this._avplay.getCurrentStreamInfo();
                if (Array.isArray(streamInfo)) {
                    // Locate the active video stream descriptor in the hardware pipeline
                    const videoStream = streamInfo.find(
                        (s) => s && s.type && s.type.toUpperCase() === 'VIDEO'
                    );
                    if (videoStream && videoStream.extra_info) {
                        // Tizen may return extra_info as an already-parsed object or as a JSON string
                        const extra = typeof videoStream.extra_info === 'string'
                            ? JSON.parse(videoStream.extra_info)
                            : videoStream.extra_info;
                        vw = Number(extra.Width || extra.width || 0);
                        vh = Number(extra.Height || extra.height || 0);
                        if (extra.AspectRatio || extra.aspect_ratio || extra.aspectRatio) {
                            aspectStr = String(extra.AspectRatio || extra.aspect_ratio || extra.aspectRatio);
                        }
                    }
                }
            } catch (e) {
                log.debug('Could not query hardware stream info via getCurrentStreamInfo:', e);
            }
        }

        // --------------------------------------------------------------------
        // 2. Play Options MediaSource Inspection
        // --------------------------------------------------------------------
        // Fall back to server media stream metadata supplied in playback options
        const mediaSource = this._currentPlayOptions?.mediaSource;
        if (mediaSource) {
            // Check top-level mediaSource dimensions
            if (!vw || !vh) {
                if (mediaSource.Width && mediaSource.Height) {
                    vw = Number(mediaSource.Width);
                    vh = Number(mediaSource.Height);
                }
            }

            // Inspect detailed media streams list
            if (Array.isArray(mediaSource.MediaStreams)) {
                const videoStream = mediaSource.MediaStreams.find((s) => s && s.Type === 'Video');
                if (videoStream) {
                    if (!vw || !vh) {
                        vw = Number(videoStream.Width || 0);
                        vh = Number(videoStream.Height || 0);
                    }
                    if (!aspectStr && videoStream.AspectRatio) {
                        aspectStr = String(videoStream.AspectRatio);
                    }
                }
            }

            // Check container-level aspect ratio
            if (!aspectStr && mediaSource.AspectRatio) {
                aspectStr = String(mediaSource.AspectRatio);
            }
        }

        // --------------------------------------------------------------------
        // 3. Play Options Item Metadata Inspection
        // --------------------------------------------------------------------
        // If media source metadata is absent, check top-level item stream definitions
        const item = this._currentPlayOptions?.item;
        if (item) {
            const streams = item.MediaStreams || item.MediaSources?.[0]?.MediaStreams;
            if (Array.isArray(streams)) {
                const videoStream = streams.find((s) => s && s.Type === 'Video');
                if (videoStream) {
                    if (!vw || !vh) {
                        vw = Number(videoStream.Width || 0);
                        vh = Number(videoStream.Height || 0);
                    }
                    if (!aspectStr && videoStream.AspectRatio) {
                        aspectStr = String(videoStream.AspectRatio);
                    }
                }
            }
            if (!aspectStr && item.AspectRatio) {
                aspectStr = String(item.AspectRatio);
            }
        }

        // --------------------------------------------------------------------
        // 4. Parse Display Aspect Ratio String
        // --------------------------------------------------------------------
        // Converts ratios like "4:3", "16:9", "2.40:1", or numeric decimals like "1.333333"
        let parsedRatio = 0;
        if (aspectStr && typeof aspectStr === 'string') {
            if (aspectStr.includes(':')) {
                const parts = aspectStr.split(':');
                const num = parseFloat(parts[0]);
                const den = parseFloat(parts[1]);
                if (num > 0 && den > 0) {
                    parsedRatio = num / den;
                }
            } else {
                const val = parseFloat(aspectStr);
                if (!isNaN(val) && val > 0) {
                    parsedRatio = val;
                }
            }
        }

        // --------------------------------------------------------------------
        // 5. Evaluate Anamorphic / Non-Square Pixel Geometry
        // --------------------------------------------------------------------
        // In square-pixel content, storage matrix ratio (vw / vh) matches DAR (parsedRatio).
        // For non-square pixel formats (NTSC DVD 720x480 -> 3:2 vs 4:3, PAL DVD 720x576 -> 5:4 vs 4:3),
        // storage ratio diverges significantly from presentation ratio (>5% variance).
        let isAnamorphic = false;
        if (vw > 0 && vh > 0 && parsedRatio > 0) {
            const storageRatio = vw / vh;
            if (Math.abs(storageRatio - parsedRatio) > 0.05) {
                isAnamorphic = true;
            }
        } else if (parsedRatio <= 0 && vw > 0 && vh > 0) {
            parsedRatio = vw / vh;
        }

        return {
            width: vw,
            height: vh,
            aspectRatio: parsedRatio > 0 ? parsedRatio : 0,
            isAnamorphic
        };
    }

    /**
     * Compute and apply hardware-backed video plane layout geometry based on active aspect ratio mode.
     *
     * Samsung Tizen AVPlay does not support CSS object-fit on its underlying hardware overlay plane.
     * Furthermore, AVPlay's hardware scaler strictly ignores SAR/PAR flags for non-square pixel
     * content (such as NTSC 720x480 or PAL 720x576 DVD remuxes) when using standard letterbox mode,
     * incorrectly displaying the raw storage grid (3:2 or 5:4).
     *
     * To achieve pixel-perfect presentation matching true Display Aspect Ratio (DAR):
     * - We detect non-square pixel streams by comparing storage ratio with server DAR metadata.
     * - For anamorphic content, we compute explicit letterbox/pillarbox geometry fitted into the display.
     * - We apply the calculated rectangle to AVPlay via setDisplayRect with PLAYER_DISPLAY_MODE_FULL_SCREEN.
     * - For standard square-pixel streams, native hardware letterbox or auto aspect modes are retained.
     *
     * @private
     */
    _applyDisplayGeometry() {
        if (!this._avplay || this._isSuspended || this._nativeSeekInFlight) return;

        // Display geometry APIs require an opened media session (IDLE/READY/PLAYING/PAUSED)
        try {
            if (typeof this._avplay.getState === 'function' && this._avplay.getState() === 'NONE') {
                return;
            }
        } catch (_) {
            return;
        }

        // Extract container bounds in current DOM coordinate space
        const rect = (this.container && typeof this.container.getBoundingClientRect === 'function')
            ? this.container.getBoundingClientRect()
            : null;
        const cw = (rect && rect.width) || (this.container && this.container.clientWidth) || (typeof window !== 'undefined' ? window.innerWidth : 1920) || 1920;
        const ch = (rect && rect.height) || (this.container && this.container.clientHeight) || (typeof window !== 'undefined' ? window.innerHeight : 1080) || 1080;
        const cLeft = (rect && rect.left) || 0;
        const cTop = (rect && rect.top) || 0;

        const mode = this._aspectRatio || 'auto';

        try {
            // ================================================================
            // Mode 1: Fullscreen Stretch
            // ================================================================
            // Forces the hardware video plane to stretch edge-to-edge across the viewport
            if (mode === 'stretch') {
                this._avplay.setDisplayRect(
                    Math.round(cLeft),
                    Math.round(cTop),
                    Math.round(cw),
                    Math.round(ch)
                );
                this._avplay.setDisplayMethod('PLAYER_DISPLAY_MODE_FULL_SCREEN');
                log.info('Applied display geometry (stretch):', { x: cLeft, y: cTop, width: cw, height: ch });
                return;
            }

            // Inspect video dimensions and presentation aspect ratio metadata
            const dims = this._getVideoDimensions();

            // ================================================================
            // Anamorphic & Non-Square Pixel Handling
            // ================================================================
            // When playing non-square pixel media, AVPlay's letterbox mode fails because it
            // calculates geometry from raw coded frame width/height (e.g. 720x480 -> 3:2).
            // In addition, PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO fails on NTSC streams in Matroska containers.
            // If the stream is anamorphic with a known DAR, compute explicit display rect coordinates
            // and stretch within that mathematically exact bounding box.
            if (dims.isAnamorphic && dims.aspectRatio > 0 && mode !== 'stretch') {
                const targetRatio = dims.aspectRatio;
                const containerRatio = cw / ch;
                let targetW = cw;
                let targetH = ch;
                let targetLeft = cLeft;
                let targetTop = cTop;

                // Fit video inside container while maintaining intended presentation aspect ratio
                if (targetRatio < containerRatio) {
                    // Content is taller/narrower than viewport (e.g. 4:3 content on 16:9 display) -> Pillarbox
                    targetH = Math.round(ch);
                    targetW = Math.round(ch * targetRatio);
                    targetLeft = Math.round(cLeft + (cw - targetW) / 2);
                    targetTop = Math.round(cTop);
                } else if (targetRatio > containerRatio) {
                    // Content is wider than viewport (e.g. 21:9 Cinemascope on 16:9 display) -> Letterbox
                    targetW = Math.round(cw);
                    targetH = Math.round(cw / targetRatio);
                    targetLeft = Math.round(cLeft);
                    targetTop = Math.round(cTop + (ch - targetH) / 2);
                }

                // Push calculated coordinates directly to AVPlay overlay plane
                this._avplay.setDisplayRect(
                    Math.round(targetLeft),
                    Math.round(targetTop),
                    Math.round(targetW),
                    Math.round(targetH)
                );
                this._avplay.setDisplayMethod('PLAYER_DISPLAY_MODE_FULL_SCREEN');
                log.info('Applied display geometry (anamorphic DAR correction):', {
                    x: targetLeft,
                    y: targetTop,
                    width: targetW,
                    height: targetH,
                    aspectRatio: targetRatio
                });
                return;
            }

            // ================================================================
            // Mode 2: Hardware Video Aspect Ratio (Container Metadata DAR/PAR)
            // ================================================================
            if (mode === 'video_aspect_ratio' || mode === 'video' || mode === 'auto_aspect_ratio') {
                this._avplay.setDisplayRect(
                    Math.round(cLeft),
                    Math.round(cTop),
                    Math.round(cw),
                    Math.round(ch)
                );
                this._avplay.setDisplayMethod('PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO');
                log.info('Applied display geometry (video_aspect_ratio):', { x: cLeft, y: cTop, width: cw, height: ch });
                return;
            }

            // ================================================================
            // Mode 3: Auto (Letterbox / Contain) & Fallback
            // ================================================================
            // Samsung Tizen AVPlay renders on a fixed hardware overlay plane that
            // strictly enforces unsigned long coordinates [0, 0, 1920, 1080].
            // Off-screen cropping via negative offsets is rejected by the TV hardware.
            // Standard letterbox mode preserves intrinsic stream geometry cleanly.
            this._avplay.setDisplayRect(
                Math.round(cLeft),
                Math.round(cTop),
                Math.round(cw),
                Math.round(ch)
            );
            this._avplay.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX');
            log.info('Applied display geometry (auto letterbox):', { x: cLeft, y: cTop, width: cw, height: ch });
        } catch (e) {
            log.error('Failed to apply display geometry:', e);
        }
    }

    /**
     * Create video display area and commit initial raster layout.
     * Preserves the active aspect ratio mode across player initialization.
     * @private
     */
    _createDisplay() {
        this._applyDisplayGeometry();
    }

    /**
     * Set aspect ratio mode on Samsung Tizen AVPlay.
     * Maps user-selected mode to hardware-supported display method constants.
     *
     * In addition to letterbox ('auto') and fullscreen stretch ('stretch'), AVPlay natively
     * supports automatic aspect ratio adjustments based on stream container DAR/PAR metadata
     * via 'PLAYER_DISPLAY_MODE_AUTO_ASPECT_RATIO'.
     *
     * @param {string} mode - 'auto' | 'stretch' | 'video_aspect_ratio'
     */
    setAspectRatio(mode) {
        // Track the current aspect ratio mode locally for OSD sync
        this._aspectRatio = mode || 'auto';
        this._applyDisplayGeometry();
    }

    /**
     * Get current aspect ratio mode
     * @returns {string} 'auto' | 'stretch' | 'video_aspect_ratio'
     */
    getAspectRatio() {
        return this._aspectRatio || 'auto';
    }

    // ========================================================================
    // AVPlay Hardware Plane Host
    // ========================================================================

    /**
     * Mounts the <object type="application/avplayer"> element that hosts the
     * hardware video plane for this playback session.
     *
     * TizenAVPlayer owns this node so it can remove the full-screen plane
     * completely instead of leaving a dormant placeholder behind. The host
     * spans the whole viewport because AVPlay composites through setDisplayRect()
     * screen coordinates — the element itself just has to give the plugin a
     * surface. pointer-events stays 'none' so the OSD overlay keeps receiving
     * keys and pointer input above the video.
     *
     * Idempotent: re-adopts any node left over from a previous session.
     *
     * @returns {HTMLElement|null} The host element, or null if the DOM is inert
     * @private
     */
    _ensureAvPlayerObject() {
        if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') {
            return null;
        }
        try {
            const existing =
                this._avplayObjectEl ||
                (typeof document.getElementById === 'function' ? document.getElementById(AVPLAY_OBJECT_ID) : null);

            let el = existing;
            if (!el) {
                el = document.createElement('object');
                el.id = AVPLAY_OBJECT_ID;
                el.type = 'application/avplayer';
                document.body.appendChild(el);
            }

            el.setAttribute('aria-hidden', 'true');
            el.style.position = 'fixed';
            el.style.top = '0px';
            el.style.left = '0px';
            el.style.width = '100%';
            el.style.height = '100%';
            el.style.opacity = '1';
            el.style.pointerEvents = 'none';
            el.style.zIndex = '0';
            el.style.background = 'transparent';

            this._avplayObjectEl = el;
            return el;
        } catch (err) {
            log.warn('TizenAVPlayer: Failed to mount AVPlayer hardware plane host:', err.message || err);
            return null;
        }
    }

    /**
     * Removes the AVPlay hardware plane host once the native session is fully
     * closed, so no dormant plugin node is left on screen for the next page.
     * Also triggers a WAM compositor layer reset to restore full 60Hz UI.
     * @param {boolean} [resetCompositor=true] - Also reset the WAM compositor (drops player-active)
     * @private
     */
    _removeAvPlayerObject(resetCompositor = true) {
        const el =
            this._avplayObjectEl ||
            (typeof document !== 'undefined' && typeof document.getElementById === 'function'
                ? document.getElementById(AVPLAY_OBJECT_ID)
                : null);
        this._avplayObjectEl = null;

        // ---------------------------------------------------------------------
        // 1. Cleanly unmount registered AVPlayer host node from DOM tree
        // ---------------------------------------------------------------------
        if (el) {
            try {
                if (el.parentNode) {
                    el.parentNode.removeChild(el);
                }
            } catch (err) {
                log.debug('TizenAVPlayer: AVPlayer hardware plane host removal skipped:', err.message || err);
            }
        }

        // ---------------------------------------------------------------------
        // 2. Safety pass: verify no orphaned application/avplayer nodes linger
        // ---------------------------------------------------------------------
        try {
            if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
                const lingering = document.querySelectorAll(`object[type="application/avplayer"], #${AVPLAY_OBJECT_ID}`);
                for (let i = 0; i < lingering.length; i++) {
                    const node = lingering[i];
                    if (node && node.parentNode) {
                        node.parentNode.removeChild(node);
                    }
                }
            }
        } catch (_) {
            // Non-fatal on mock or restricted DOM environments
        }

        // ---------------------------------------------------------------------
        // 3. Force WAM compositor to exit hardware overlay mode and restore 60Hz UI
        // ---------------------------------------------------------------------
        if (!resetCompositor) return;
        try {
            if (tizenAdapter && typeof tizenAdapter.resetCompositorLayer === 'function') {
                tizenAdapter.resetCompositorLayer();
            }
        } catch (_) {
            // Ignore compositor reset failures
        }
    }

    // ========================================================================
    // Playback Control
    // ========================================================================

    /**
     * Start playback
     * @param {Object} options - Play options
     */
    async play(options) {
        if (!this._avplay) {
            throw new Error('Tizen AVPlay not available');
        }

        const generation = ++this._playGeneration;
        log.info('Starting playback');

        try {
            // Track if we were actually active to know if a cleanup sleep is needed
            const wasActive = this._isPlaying || this._isPrepared;

            // Stop any existing playback
            await this._stopInternal();
            if (generation !== this._playGeneration) return;

            // Reset state for new playback session:
            // This MUST happen after _stopInternal() as that reset resets these flags.
            this._isPlaying = options.autoPlay !== false; // Signal intent to play

            // Proactively clear any deferred pause leftover from previous suspend/error
            // cycles so it never intercepts and suppresses our fresh playback start.
            this._pendingPause = false;

            this._isTizenPlaying = false;
            this._bufferingComplete = false;
            this._isNativeBuffering = false;
            this._isPrepared = false;
            this._hasEmittedPlaying = false;
            this._firstFrameRendered = false;
            this._playbackStabilized = false;
            this._firstFrameTimeMs = 0;
            this._pendingSeekMs = null;
            this._resumeSeekInFlight = false;
            this._subtitleOffset = 0;
            this._playStartTime = Date.now();
            this._currentPlayOptions = options;

            // Reset the pre-play await tracks timeout safety net
            this._forceTizenPlayPassed = false;
            if (this._readyTrackTimeoutId) {
                clearTimeout(this._readyTrackTimeoutId);
                this._readyTrackTimeoutId = null;
            }

            // Reset the post-seek safety net timer to clear out any stale handlers
            // leftover from previous media items or streams
            this._seekSafetyTimeoutId = null;

            // Enforce a minimum 100ms hardware decoder settle window after the last
            // avplay.close(), even when stop() was called explicitly before play().
            // If network/PlaybackInfo took longer than 100ms, the remaining wait is 0ms.
            const settleElapsed = this._lastCloseTime ? Date.now() - this._lastCloseTime : Infinity;
            const remainingSettleMs = wasActive ? 100 : Math.max(0, 100 - settleElapsed);
            if (remainingSettleMs > 0) {
                // Give Tizen adequate time to tear down the previous decoder (True Reset)
                await new Promise((resolve) => setTimeout(resolve, remainingSettleMs));
                if (generation !== this._playGeneration) return;
            }

            // Ensure HLS playlist exists before opening the URL (prevents "Unknown Error" on transcode).
            if (options.url && options.url.includes('.m3u8')) {
                await MediaHelper.pollHlsManifest(options.url, () => !this._isPlaying || generation !== this._playGeneration);
                if (generation !== this._playGeneration) return;
            }

            // Open the media
            // Mount our own AVPlay plane host first: the previous session removed its
            // element on teardown, so nothing is guaranteed to be in the DOM here.
            this._ensureAvPlayerObject();
            // Ensure AVPlay is in NONE or IDLE before calling open()
            try {
                const preOpenState = typeof this._avplay.getState === 'function' ? this._avplay.getState() : 'NONE';
                if (preOpenState !== 'NONE' && preOpenState !== 'IDLE') {
                    log.warn(`play(): AVPlay state was '${preOpenState}' before open() — forcing stop/close`);
                    try { this._avplay.stop(); } catch (_) {}
                    try { this._avplay.close(); } catch (_) {}
                }
            } catch (_) {}
            this._avplay.open(options.url);
            this._currentSrc = options.url; // Set currentSrc after open
            try {
                // Determine if this is a video stream
                const isVideo = options.mediaSource?.MediaStreams?.some(s => s.Type === 'Video');

                if (isVideo) {
                    // 1. ABR Quality Kickstart: Prevent ABR jump stutter by starting at high quality.
                    // If no bitrate is provided, default to a high value (20Mbps) to ensure hardware
                    // requests high quality immediately.
                    let bufferPlaySec = PlayerSettings.get('tizenInitialBuffer') || 6;
                    let bufferResumeSec = PlayerSettings.get('tizenResumeBuffer') || 4;
                    const timeoutSec = 8;
                    const bitrate = options.mediaSource?.Bitrate || 20000000;
                    const isDirectPlay = options.playMethod === 'DirectPlay';

                    // ====================================================================
                    // HIGH-BITRATE DIRECTPLAY BUFFER PROTECTION (NIC OVERRUN MITIGATION)
                    // ====================================================================
                    // When streaming high-bitrate media (>= 18 Mbps or 4K/UHD) via DirectPlay over
                    // Fast Ethernet (100 Mbps NIC), requesting large buffer horizons (e.g. 6-10s)
                    // forces AVPlay into unthrottled TCP burst downloads at full line rate.
                    //
                    // On Samsung Smart TVs (where 100Mbit NICs connect via internal USB 2.0 bus
                    // with tiny 16-64KB RX ring buffers), back-to-back TCP packet bursts from high-speed
                    // servers (e.g., 10Gbps backbone) cause hardware RX FIFO overflow and kernel NIC
                    // driver lockups. Clamping buffer thresholds to 2-3s for high-bitrate DirectPlay
                    // keeps the bursts short and allows the TV's USB/NIC queue to drain cleanly.
                    // ====================================================================
                    if (isDirectPlay && (bitrate >= 18000000 || (options.mediaSource?.Width && options.mediaSource.Width >= 3840))) {
                        bufferPlaySec = Math.min(bufferPlaySec, 3);
                        bufferResumeSec = Math.min(bufferResumeSec, 2);
                        log.info(`DirectPlay High-Bitrate Buffer Clamp applied: initial=${bufferPlaySec}s, resume=${bufferResumeSec}s for bitrate ${(bitrate / 1000000).toFixed(1)} Mbps`);
                    }

                    // 1. Advanced Property Hints: Accelerate startup & stabilize Wi-Fi
                    // We use individual try-catch and common key variants for maximum compatibility.
                    try {
                        // User's first tip used USER_AGENT (underscore)
                        this._avplay.setStreamingProperty("USER_AGENT", "JellyfinTizenClient");
                    } catch (e) {
                        try {
                            this._avplay.setStreamingProperty("USERAGENT", "JellyfinTizenClient");
                        } catch (e2) {
                            log.warn('Failed to set USER_AGENT/USERAGENT:', e2.message || e2);
                        }
                    }

                    // ----------------------------------------------------------------
                    // Custom Reverse Proxy Headers (Tizen AVPlay Native Engine)
                    // If custom proxy auth headers are configured for this stream URL,
                    // format and pass them via AVPlay's CUSTOM_MESSAGE property.
                    // ----------------------------------------------------------------
                    try {
                        const targetUrl = options.url || this._currentSrc;
                        const proxyHdrs = customHeaders.getHeadersForUrl(targetUrl, this._serverUrl);
                        if (proxyHdrs && typeof proxyHdrs === 'object' && Object.keys(proxyHdrs).length > 0) {
                            const headerPairs = Object.entries(proxyHdrs)
                                .map(([k, v]) => `${k}: ${v}`)
                                .join('\r\n') + '\r\n';
                            this._avplay.setStreamingProperty("CUSTOM_MESSAGE", headerPairs);
                            log.info('Attached custom headers to AVPlay pipeline');
                        }
                    } catch (eHdr) {
                        log.warn('Failed to set AVPlay CUSTOM_MESSAGE streaming property:', eHdr.message || eHdr);
                    }

                    if (!isDirectPlay) {
                        try {
                            // Some TVs prefer BUFFER_SIZE, others SET_BUFFER_SIZE
                            this._avplay.setStreamingProperty("BUFFER_SIZE", "4194304");
                        } catch (e) {
                            try {
                                this._avplay.setStreamingProperty("SET_BUFFER_SIZE", "4194304");
                            } catch (e2) {
                                log.warn('Failed to set BUFFER_SIZE/SET_BUFFER_SIZE:', e2.message || e2);
                            }
                        }
                    }

                    // 2. Legacy 4K Mode — DEPRECATED on Tizen 5.0+
                    //    SET_MODE_4K is deprecated since Tizen 5.0. On 5.0+, FIXED_MAX_RESOLUTION
                    //    in ADAPTIVE_INFO (set below) replaces it and handles 4K/8K dynamically.
                    //    On Tizen < 5.0, set it only when the device is UHD-capable AND the
                    //    content is 4K+ (or likely 4K+ based on bitrate when resolution unknown).
                    const tizenVersion = getTizenVersion();
                    const deviceCaps = getTizenDeviceCaps();

                    if (!isDirectPlay && tizenVersion < 5.0 && deviceCaps.uhd &&
                        (options.mediaSource?.Height > 1080 || options.mediaSource?.Width > 1920 || options.mediaSource?.Bitrate > 20000000)) {
                        try {
                            this._avplay.setStreamingProperty("SET_MODE_4K", "TRUE");
                        } catch (e) {
                            log.warn('Failed to set SET_MODE_4K:', e.message || e);
                        }
                    }

                    // 3. ABR Quality Kickstart (HLS/Adaptive Only)
                    if (!isDirectPlay) {
                        try {
                            // Extract content width and height from media source metadata
                            const contentWidth = options.mediaSource?.Width || 0;
                            const contentHeight = options.mediaSource?.Height || 0;
                            let fixedMaxRes;

                            // Limit FIXED_MAX_RESOLUTION to 4K (3840x2160) max.
                            // 8K hardware decoder targets (7680x4320) cause HLS pipeline initialization
                            // failures on certain Samsung TVs during adaptive stream setup.
                            const maxAllowedWidth = Math.min(deviceCaps.screenWidth || 3840, 3840);
                            const maxAllowedHeight = Math.min(deviceCaps.screenHeight || 2160, 2160);

                            // Calculate final resolution bounds for the AVPlay ABR pipeline
                            if (contentWidth > 0 && contentHeight > 0) {
                                // Cap resolution to the minimum of stream resolution and 4K bounds
                                const w = Math.min(contentWidth, maxAllowedWidth);
                                const h = Math.min(contentHeight, maxAllowedHeight);
                                fixedMaxRes = `${w}x${h}`;
                            } else {
                                // Fallback when stream dimensions are unknown: enforce 4K max ceiling
                                fixedMaxRes = `${maxAllowedWidth}x${maxAllowedHeight}`;
                            }

                            // Construct ADAPTIVE_INFO string for Samsung AVPlay hardware streaming
                            const props = [
                                `FIXED_MAX_RESOLUTION=${fixedMaxRes}`,
                                'STARTBITRATE=HIGHEST', // Force hardware decoder to initialize at top tier
                                `INITIAL_BUFFER_DURATION=${bufferPlaySec * 1000}`,
                                `RESUME_BUFFER_DURATION=${bufferResumeSec * 1000}`
                            ].join('|');

                            // Pass property hints to native Tizen AVPlay engine
                            this._avplay.setStreamingProperty("ADAPTIVE_INFO", props);
                            log.info(`Hardware ABR Optimized: STARTBITRATE=HIGHEST, FIXED_MAX_RESOLUTION=${fixedMaxRes}`);
                        } catch (e) {
                            log.warn('Failed to set hls-specific properties:', e.message || e);
                        }
                    }

                    // 2. Hardware-Level Stabilization: Buffering Param Control
                    // Based on Samsung documentation: setBufferingParam is the primary control.
                    const _avplay = window.webapis?.avplay || window.tizen?.avplay || this._avplay;
                    let bufferResult = "None";

                    if (_avplay && typeof _avplay.setBufferingParam === 'function') {
                        try {
                            // Initial playback buffer
                            _avplay.setBufferingParam("PLAYER_BUFFER_FOR_PLAY", "PLAYER_BUFFER_SIZE_IN_SECOND", bufferPlaySec);

                            // Rebuffer after stall/seek
                            _avplay.setBufferingParam("PLAYER_BUFFER_FOR_RESUME", "PLAYER_BUFFER_SIZE_IN_SECOND", bufferResumeSec);

                            // Buffering timeout (how long to wait before triggering bufferingcomplete)
                            if (typeof _avplay.setTimeoutForBuffering === 'function') {
                                _avplay.setTimeoutForBuffering(timeoutSec);
                            }

                            bufferResult = `Thresholds (${bufferPlaySec}s/${bufferResumeSec}s)`;
                        } catch (e) {
                            log.warn(`setBufferingParam failed: ${e.message || e}`);

                            // Legacy Fallback Tier 2: setBufferSize (Bytes)
                            if (typeof _avplay.setBufferSize === 'function') {
                                try {
                                    const finalBufferBytes = Math.max(15 * 1024 * 1024, Math.round((bitrate / 8) * bufferPlaySec));
                                    _avplay.setBufferSize(finalBufferBytes);
                                    bufferResult = `Bytes (${Math.round(finalBufferBytes / (1024 * 1024))}MB)`;
                                } catch (e2) {
                                    log.warn(`setBufferSize fallback failed: ${e2.message || e2}`);
                                }
                            }
                        }
                    }

                    // Tier 3: Emergency Property Fallback (Broadest compatibility)
                    if (bufferResult === "None" && !isDirectPlay) {
                        try {
                            // Some older firmware only accepts SET_BUFFER_SIZE as a streaming property
                            this._avplay.setStreamingProperty("SET_BUFFER_SIZE", `${bufferPlaySec}`);
                            bufferResult = "Property Escape Hatch";
                        } catch (e) {
                            log.error('Hardware buffer lock failed:', e.message || e);
                        }
                    }

                    log.info(`Hardware Buffer Strategy: ${bufferResult}`);
                }
            } catch (e) {
                log.warn('Failed to apply hardware buffer optimizations:', e.message || e);
            }

            // Set up event listeners
            this._setupListeners();

            // Only queue native track selection for DirectPlay.
            // During Transcode/DirectStream, audio is baked into the HLS output,
            // so AVPlay only has one muxed audio track — calling setSelectTrack
            // would either silently fail or cause spurious errors, and it retried
            // on every onbufferingcomplete invocation (seeking, re-buffers, etc.).
            const isDirectPlay = options.playMethod === 'DirectPlay';

            // CRITICAL: Set pending indices BEFORE prepareAsync(), not after!
            // onbufferingcomplete fires DURING prepareAsync phase, which is when
            // _applyPendingTracks() runs. Setting these after would mean they're
            // always null when the handler fires, silently dropping initial track selection.
            if (isDirectPlay && options.audioStreamIndex !== undefined && options.audioStreamIndex !== null) {
                this._pendingAudioIndex = options.audioStreamIndex;
            } else {
                this._pendingAudioIndex = null;
            }

            if (isDirectPlay && options.subtitleStreamIndex !== undefined && options.subtitleStreamIndex !== null && options.subtitleStreamIndex !== -1) {
                const playability = this._getSubtitlePlayability(options.subtitleStreamIndex);

                if (playability === 'EXTERNAL') {
                    // HTML Subtitle manager handles this. Tell native player to disable its own subs.
                    this._pendingSubtitleIndex = -1;
                    this._delayedSubtitleIndex = -1;
                } else if (playability === 'INTERNAL_BITMAP') {
                    // Bitmap subtitle (PGS, VobSub): Tizen AVPlay CANNOT render these natively,
                    // but SubtitleManager already knows this and has chosen PGS_BITMAP delivery
                    // (via _determineDeliveryMethod). It will set up PGSRenderer and fetch the
                    // .sup file independently from the Jellyfin API.
                    //
                    // We do NOT emit subtitlefallback here — that would race against the async
                    // setSubtitleStreamIndex() call in JellyfinPlayer, calling forceExternalTextFallback()
                    // on an empty SubtitleManager state and overwriting the PGSRenderer setup with
                    // a broken EXTERNAL_TEXT/VTT fetch (Jellyfin cannot convert PGS bitmaps to text).
                    //
                    // All we need to do is silence AVPlay's own subtitle rendering so it doesn't
                    // attempt to display the raw PGS data as garbage text.
                    this._pendingSubtitleIndex = -1;   // → _applyPendingTracks will call setSilentSubtitle(true)
                    this._delayedSubtitleIndex = -1;
                } else {
                    // It's a supported internal text subtitle. Poll natively.
                    this._pendingSubtitleIndex = options.subtitleStreamIndex;
                    this._delayedSubtitleIndex = options.subtitleStreamIndex; // Used for Tizen 5.0 re-apply
                }
            } else if (isDirectPlay) {
                // ---------------------------------------------------------------------
                // Subtitle Silencing for DirectPlay
                // ---------------------------------------------------------------------
                // If subtitles are turned off (index === -1) or no subtitle stream was
                // explicitly requested (null/undefined), AVPlay's hardware demuxer will
                // automatically display internal subtitles flagged as 'default' unless
                // explicitly instructed to remain silent via setSilentSubtitle(true).
                //
                // By marking _pendingSubtitleIndex as -1, we guarantee that the native
                // AVPlay demuxer is instructed to silence subtitles during initial playback.
                this._pendingSubtitleIndex = -1;
                this._delayedSubtitleIndex = -1;
            } else {
                this._pendingSubtitleIndex = null;
                this._delayedSubtitleIndex = null;
            }
            if (options.playerStartPositionTicks) {
                const startMs = options.playerStartPositionTicks / 10000;

                // ── Deferred resume seek (subtitle-first ordering) ─────────────────────────────
                //
                // We intentionally skip seekTo() here in the READY state.
                //
                // Seeking before play() initializes the VIDEO decoder from the
                // correct position, but leaves Tizen's SUBTITLE cue parser at
                // position 0. When AVPlay then renders frames at e.g. 51 minutes,
                // the subtitle parser is looking for cues near 0:00 that will never
                // arrive — so subtitles are completely silent on resume.
                //
                // The fix: store startMs in _pendingSeekMs and let the flow go:
                //   1.  play() from 0:00  →  subtitle decoder initializes at start
                //   2.  first frame renders  →  _applyPendingTracks selects subtitle
                //   3.  seekTo(startMs)  →  video jumps to resume position
                //   4.  200ms later  →  subtitle re-applied (seek can reset it)
                //   5.  4s confirm timer  →  final belt-and-suspenders re-apply
                //
                // If there is NO native subtitle pending (_pendingSubtitleIndex is
                // null or -1), the seek is applied at first-frame render instead,
                // which preserves the fast "seek once, play from target" behaviour.
                // ────────────────────────────────────────────────────────────────────────────
                log.info(`Deferring resume seek to ${startMs}ms until after subtitle track is confirmed`);
                this._pendingSeekMs = startMs;
            }

            // Some firmware resets display state during prepare — re-apply after.
            this._createDisplay();

            // ── Arm Buffering Deadlock Safety Net ────────────────────────────
            //
            // Start a 30-second countdown BEFORE calling prepareAsync(). If the
            // file has audio tracks with a large "delay relative to video" (a
            // container-level MKV property), AVPlay's internal demuxer may hang
            // indefinitely during the prepare phase — prepareAsync's success
            // callback never fires, and onbufferingstart/onbufferingcomplete
            // never get called either. The entire play() flow just freezes.
            //
            // By arming the timer here (unconditionally, for initial playback),
            // we guarantee it fires regardless of which AVPlay phase deadlocks.
            // The timer is cancelled by onbufferingcomplete, oncurrentplaytime
            // (first frame), and _stopInternal() — so it only triggers on a
            // genuine deadlock.
            // ─────────────────────────────────────────────────────────────────
            if (!this._bufferingDeadlockTimeoutId) {
                this._bufferingDeadlockTimeoutId = setTimeout(() => {
                    this._bufferingDeadlockTimeoutId = null;

                    // Double-check: if first frame rendered (playback truly started),
                    // session was superseded, or user stopped/navigated away, do nothing.
                    // IMPORTANT: We do NOT check _bufferingComplete here because Tizen's
                    // onbufferingcomplete fires when network threshold is reached, which
                    // happens almost instantly even when prepareAsync / audio demuxing
                    // is completely deadlocked on files with audio track delays.
                    if (generation !== this._playGeneration || this._firstFrameRendered || !this._isPlaying) {
                        return;
                    }

                    log.error(
                        'Buffering deadlock detected: initial playback/prepare has not rendered a frame in 15s. ' +
                        'This typically occurs when the container has audio tracks with a delay ' +
                        'relative to video that AVPlay cannot handle during DirectPlay.'
                    );

                    // Surface the error screen with a descriptive message
                    this.onEvent({
                        type: 'error',
                        data: {
                            message: 'Buffering stalled \u2014 this file may have misaligned audio/video streams. Try Remux or Transcode.'
                        }
                    });
                }, 15000);
            }
            // Prepare asynchronously
            await this._prepareAsync();
            if (generation !== this._playGeneration) return;

            // Re-apply display rect after prepare (some firmware resets it).
            this._createDisplay();

            // A tiny delay avoids internal decoder race conditions
            await new Promise((resolve) => setTimeout(resolve, 50));
            if (generation !== this._playGeneration) return;

            // Metadata is now loaded, display is ready, and seek position is set.
            // If awaitTracksBeforePlayback is enabled, we set up a 2-second safety timeout
            // to bypass the track selection gate in case header parsing deadlocks the player.
            // ---------------------------------------------------------------------
            // Track Readiness Evaluation
            // ---------------------------------------------------------------------
            // If awaitTracksBeforePlayback is enabled, check if we are still waiting for audio/subtitle tracks to resolve.
            // If they are pending and the safety timeout has not yet bypassed, we hold playback.
            // Note: If subtitles are disabled (-1), track parsing is not required before playback starts.
            const awaitTracks = PlayerSettings.get('awaitTracksBeforePlayback');
            const hasPending = this._pendingAudioIndex !== null || (this._pendingSubtitleIndex !== null && this._pendingSubtitleIndex !== -1);

            if (awaitTracks && hasPending) {
                log.info('Await tracks before playback is enabled. Setting 2s safety timeout.');
                if (this._readyTrackTimeoutId) clearTimeout(this._readyTrackTimeoutId);
                this._readyTrackTimeoutId = setTimeout(() => {
                    this._readyTrackTimeoutId = null;
                    if (generation !== this._playGeneration) return;
                    log.debug('READY-state safety timeout fired (checking conditions)');
                    if (this._avplay && this._isPrepared && !this._forceTizenPlayPassed) {
                        log.warn('READY-state safety timeout reached. Forcing play to prevent TV UI deadlock.');
                        this._forceTizenPlayPassed = true;
                        // Bypass _bufferingComplete gate — if onbufferingcomplete never
                        // fired (stale decoder state on resume), we must still attempt
                        // play() or the player hangs in READY forever.
                        this._bufferingComplete = true;
                        this._checkNativePlay();
                    }
                }, 2000);
            }

            // Initial buffer gate: 3s timeout fallback.
            // If onbufferingcomplete never fires (unstable network or firmware quirk),
            // force the gate open so the stream starts instead of hanging in READY.
            this._initialBufferTimeoutId = setTimeout(() => {
                this._initialBufferTimeoutId = null;
                if (generation !== this._playGeneration) return;
                if (this._avplay && this._isPrepared && !this._bufferingComplete) {
                    log.warn('Initial buffer timeout (3s) — forcing play');
                    this._bufferingComplete = true;
                    this._checkNativePlay();
                }
            }, 3000);

            // Check if we can start native playback yet (requires buffering complete).
            this._checkNativePlay();

            // Initialize current indices
            this._currentAudioStreamIndex = options.audioStreamIndex;
            this._currentSubtitleStreamIndex = options.subtitleStreamIndex;

            // Start position tracking
            this._startPositionTracking();

            this.onEvent({ type: 'playbackstart' });
        } catch (e) {
            log.error('Playback failed:', e);
            this.onEvent({ type: 'error', data: { message: e.message } });
            throw e;
        }
    }

    /**
     * Prepare media asynchronously
     * @private
     */
    _prepareAsync() {
        const generation = this._playGeneration;
        return new Promise((resolve, reject) => {
            try {
                this._avplay.prepareAsync(
                    () => {
                        if (generation !== this._playGeneration || !this._avplay) {
                            resolve();
                            return;
                        }
                        log.info('Media prepared (decoder ready)');
                        this._isPrepared = true;
                        this._duration = this._avplay.getDuration();

                        // Emit loadedmetadata so OSD can update duration/chapters
                        this.onEvent({
                            type: 'loadedmetadata',
                            data: { duration: this._duration / 1000 }
                        });

                        // ================================================================
                        // IMPROVEMENT A: Eager one-shot track mapping in READY state.
                        //
                        // The recommended production flow (Plex/Emby style) is:
                        //   open → prepareAsync → getTotalTrackInfo → play
                        //
                        // On Tizen 4.x/5.5+, track info is fully populated right after
                        // prepare, before play() is ever called.  Attempting a track switch
                        // in the READY state here means subtitle/audio selection fires
                        // instantly instead of waiting for the first oncurrentplaytime tick.
                        //
                        // On older Tizen (2.4–3.x) this call returns empty arrays, so it
                        // does nothing and the existing oncurrentplaytime polling loop is
                        // still the safety net.  No harm done either way.
                        // ================================================================
                        if (this._pendingAudioIndex !== null || this._pendingSubtitleIndex !== null) {
                            log.debug('prepareAsync: attempting eager pre-play track selection');
                            this._applyPendingTracks();
                        }

                        // Check if we can start native playback now that preparation is complete
                        this._checkNativePlay();
                        resolve();
                    },
                    (error) => {
                        log.error('Prepare failed:', error);
                        reject(new Error('Failed to prepare media'));
                    }
                );
            } catch (e) {
                reject(e);
            }
        });
    }

    /**
     * Set up Tizen AVPlay listeners
     * @private
     */
    _setupListeners() {
        if (!this._avplay) return;

        const listener = {
            onbufferingstart: () => {
                log.debug('Buffering started');
                this._hasEmittedPlaying = false; // Reset so 'playing' fires again upon resume

                // Invalidate the buffering-complete flag. The previous buffer is
                // no longer valid — the hardware is actively refilling. Without
                // this reset, _checkNativePlay() could fire play() against stale
                // _bufferingComplete=true state while the decoder is mid-rebuffer,
                // permanently freezing the pipeline on some Tizen firmware/files.
                this._bufferingComplete = false;
                this._isNativeBuffering = true;

                if (this._isPlaying && !this._suppressWaitingEvent) {
                    this.onEvent({ type: 'waiting' });
                }
            },
            onbufferingprogress: (percent) => {
                // Buffering progress (0-100)
            },
            onbufferingcomplete: () => {
                if (this._initialBufferTimeoutId) {
                    clearTimeout(this._initialBufferTimeoutId);
                    this._initialBufferTimeoutId = null;
                }
                if (this._seekBufferTimeoutId !== null) {
                    clearTimeout(this._seekBufferTimeoutId);
                    this._seekBufferTimeoutId = null;
                }
                log.info('Buffering complete (network threshold reached)');
                this._bufferingComplete = true;
                this._isNativeBuffering = false;

                // ─────────────────────────────────────────────────────────────
                // Hardware Stream Descriptors Inspection
                // ─────────────────────────────────────────────────────────────
                // Query and log active hardware stream descriptors on buffering complete.
                // Exposes post-seek pipeline state, dropped audio entries, or index desyncs.
                try {
                    const currentStreams = (typeof this._avplay?.getCurrentStreamInfo === 'function')
                        ? this._avplay.getCurrentStreamInfo()
                        : (window.webapis?.avplay?.getCurrentStreamInfo ? window.webapis.avplay.getCurrentStreamInfo() : null);
                    log.info('[onbufferingcomplete] webapis.avplay.getCurrentStreamInfo():', currentStreams);

                    // Auto-detect initial native audio track index if not explicitly selected
                    if (this._activeTizenAudioIndex === null && Array.isArray(currentStreams)) {
                        const audioStream = currentStreams.find(
                            (s) => s && s.type && s.type.toUpperCase() === 'AUDIO'
                        );
                        if (audioStream && typeof audioStream.index !== 'undefined') {
                            this._activeTizenAudioIndex = Number(audioStream.index);
                            log.info(`[onbufferingcomplete] Auto-detected active native AUDIO track index: ${this._activeTizenAudioIndex}`);
                        }
                    }
                } catch (streamErr) {
                    log.debug('[onbufferingcomplete] Failed to query getCurrentStreamInfo():', streamErr);
                }

                // Fall back to first available audio track if still untracked
                if (this._activeTizenAudioIndex === null && this._avplay && typeof this._avplay.getTotalTrackInfo === 'function') {
                    try {
                        const totalTracks = this._avplay.getTotalTrackInfo() || [];
                        const audioTracks = totalTracks.filter(
                            (t) => t && t.type && t.type.toUpperCase() === 'AUDIO'
                        );
                        if (audioTracks.length > 0 && typeof audioTracks[0].index !== 'undefined') {
                            this._activeTizenAudioIndex = Number(audioTracks[0].index);
                            log.info(`[onbufferingcomplete] Defaulted active native AUDIO track index: ${this._activeTizenAudioIndex}`);
                        }
                    } catch (_) { }
                }

                // If audio track re-assertion was deferred pending buffer completion, execute it now
                if (this._pendingAudioTrackReassert && !this._hasPendingSeek()) {
                    this._pendingAudioTrackReassert = false;
                    this._assertActiveAudioTrack();
                }

                // Track transition point: Buffer is full but clock hasn't started yet.
                // Apply pending tracks now. If they fail (e.g., Tizen needs more time to parse text),
                // they remain pending and get picked up by oncurrentplaytime.
                if ((this._pendingAudioIndex !== null || this._pendingSubtitleIndex !== null) && !this._hasPendingSeek()) {
                    this._applyPendingTracks();
                }

                // During an active seek, skip _checkNativePlay and _emitPlaying.
                // The seekTo success callback will handle playback resume once the
                // seek completes. Calling play() while seekTo is in progress violates
                // Samsung's AVPlay API contract and can cause native decoder freezes.
                if (!this._hasPendingSeek()) {
                    this._checkNativePlay();

                    if (this._isPlaying && this._isTizenPlaying && this._pendingSeekMs === null && !this._resumeSeekInFlight) {
                        this._emitPlaying();
                    }
                } else {
                    // Buffering completed while seek was in progress. Record this
                    // so the seek success callback knows the hardware buffer is
                    // ready and can immediately call _checkNativePlay() without
                    // waiting for another onbufferingcomplete event that will
                    // never arrive (since it already fired here).
                    this._bufferingCompleteDuringSeek = true;
                    log.debug('onbufferingcomplete suppressed during seek — flagged for post-seek resume');
                }

                // Note: If playback hasn't started natively yet, _checkNativePlay() handles 
                // calling play() and emitting the initial 'playing' event.
            },
            oncurrentplaytime: (time) => {
                // Track when the first frame has actually rendered (time >= 0).
                // This is independent of the 'playing' event — onbufferingcomplete may
                // have already emitted 'playing', but that doesn't mean frames are drawing.
                // Pending subtitle tracks are gated on this flag to avoid silent no-ops.
                if (!this._firstFrameRendered && time >= 0) {
                    this._firstFrameRendered = true;
                    this._firstFrameTimeMs = Date.now();

                    // First frame rendered — cancel the deadlock timer if it's
                    // still pending (belt-and-suspenders alongside the
                    // onbufferingcomplete cancellation above).
                    if (this._bufferingDeadlockTimeoutId) {
                        clearTimeout(this._bufferingDeadlockTimeoutId);
                        this._bufferingDeadlockTimeoutId = null;
                    }

                    // Apply any user seek that was deferred while AVPlay was still in READY state.
                    // An explicit user seek supersedes any pending initial resume seek.
                    if (this._pendingReadySeekTicks !== null) {
                        const readySeekTicks = this._pendingReadySeekTicks;
                        const readySeekOpts = this._pendingReadySeekOptions || {};
                        this._pendingReadySeekTicks = null;
                        this._pendingReadySeekOptions = null;
                        this._pendingSeekMs = null;
            this._resumeSeekInFlight = false;
                        log.info(`Flushing user seek deferred from READY state (${readySeekTicks / 10000}ms)`);
                        this.seek(readySeekTicks, readySeekOpts);
                    }

                    // Apply the deferred resume seek only if there is NO native subtitle
                    // track pending. If a subtitle IS pending, the seek is deferred further
                    // to _applyPendingTracks where it fires AFTER the track is confirmed
                    // applied — this guarantees the subtitle cue parser initialises before
                    // the decoder jumps to the resume position.
                    //
                    // If there's no subtitle (or it's set to -1/disabled), seek normally.
                    if (this._pendingSeekMs !== null &&
                        (this._pendingSubtitleIndex === null || this._pendingSubtitleIndex === -1)) {
                        const seekMs = this._pendingSeekMs;
                        this._pendingSeekMs = null;
            this._resumeSeekInFlight = false;
                        this._executePendingResumeSeek(seekMs);
                    }
                }

                // Track when playback has stabilized (e.g. 1000ms of actual playback).
                // Used to delay the re-application of subtitles on Tizen 5.0, as
                // pausing/resuming immediately on the first frame triggers buffering loops.
                // We base this on real time watched, not absolute media time (which could resume >1000ms).
                if (!this._playbackStabilized && this._firstFrameTimeMs && (Date.now() - this._firstFrameTimeMs >= 1000)) {
                    this._playbackStabilized = true;
                }

                // timeupdate fires as frames are drawn. 
                // We emit 'playing' only after the first frame has rendered (time >= 0).
                // On some Tizen versions, time might stay at 0 for a moment after buffering complete,
                // so we gate it on time >= 0 to be definitive.
                if (this._isPlaying && !this._hasEmittedPlaying && time >= 0 && this._pendingSeekMs === null && !this._resumeSeekInFlight) {
                    log.debug(`First frame rendered (time ${time}), emitting playing`);
                    this._emitPlaying();
                }

                // AVPlay tracks are definitively fully populated once frames start rendering.
                // Apply pending tracks now. If they fail (e.g. index out of bounds or missing),
                // they remain pending. We try for up to 5 seconds of watch time on older Tizen,
                // then drop them to prevent infinite API polling performance penalties.
                if (this._hasPendingSeek()) {
                    log.debug('oncurrentplaytime: deferring track applications — seek in progress, queued, or deferred');
                } else if (this._pendingAudioIndex !== null || this._pendingSubtitleIndex !== null || (this._playbackStabilized && this._delayedSubtitleIndex !== null)) {
                    // Throttle track parsing check to every 500ms. Since oncurrentplaytime fires
                    // almost continuously, spamming getTotalTrackInfo() synchronously locks
                    // the TV's JavaScript thread and freezes the video frame for 5 seconds.
                    const now = Date.now();
                    if (!this._lastTrackPollTime || now - this._lastTrackPollTime > 500) {
                        this._lastTrackPollTime = now;
                        this._applyPendingTracks();
                    }

                    if (this._firstFrameTimeMs && (Date.now() - this._firstFrameTimeMs > 5000)) {
                        if (this._pendingAudioIndex !== null) {
                            log.warn('Pending audio track dropped (timeout)');
                            this._pendingAudioIndex = null;
                        }
                        if (this._pendingSubtitleIndex !== null || this._delayedSubtitleIndex !== null) {
                            log.warn('Pending/delayed subtitle track dropped (timeout), requesting external fallback');

                            // Capture the index before we null it out
                            const failedSubIndex = this._pendingSubtitleIndex !== null ? this._pendingSubtitleIndex : this._delayedSubtitleIndex;

                            this._pendingSubtitleIndex = null;
                            this._delayedSubtitleIndex = null;

                            // Since Tizen failed to map or load the hardware track after 5 seconds,
                            // immediately notify the player logic so it can fetch the subtitle via API 
                            // and render it in HTML (perfect fallback for unsupported formats or bugs)
                            if (failedSubIndex !== null && failedSubIndex !== -1) {
                                this.onEvent({
                                    type: 'subtitlefallback',
                                    data: { index: failedSubIndex }
                                });
                            }

                            // Subtitle failed — flush the deferred seek now so the user
                            // isn't stranded at 0:00. No subtitle re-apply needed since
                            // we just gave up on the native track.
                            if (this._pendingSeekMs !== null) {
                                const stuckSeekMs = this._pendingSeekMs;
                                this._pendingSeekMs = null;
            this._resumeSeekInFlight = false;
                                log.warn(`[SubtitleSeek] Subtitle timed out — flushing deferred seek to ${stuckSeekMs}ms`);
                                this._executePendingResumeSeek(stuckSeekMs);
                            }
                        }
                    }
                }

                // This is called periodically with current time in ms.
                // Throttle to ~250ms to reduce main thread load on slow TVs.
                // ─────────────────────────────────────────────────────────────
                // Seek In-Progress Suppression:
                // While seekTo() is in flight, AVPlay's internal pipeline may
                // report unflushed pre-seek or transitional timestamps.
                // Suppress timeupdate emissions here so the UI doesn't rubber-band.
                // The true position is emitted immediately when seek finishes.
                // ─────────────────────────────────────────────────────────────
                if (this._seekInProgress) {
                    return;
                }

                // ─────────────────────────────────────────────────────────────
                // Presentation Clock Extraction:
                // Samsung AVPlay passes the exact presentation timestamp (in ms)
                // of the video frame currently rendered to the display in the 'time'
                // callback parameter.
                //
                // We MUST use 'time' directly rather than querying this.getCurrentTime()
                // (which makes a synchronous WebIDL IPC call to webapis.avplay.getCurrentTime()).
                // On Samsung Tizen hardware, getCurrentTime() returns the demuxer buffer
                // read head or audio PTS, which after a seek lags behind the video display
                // PTS by the keyframe/preroll delta (0.5s–2.5s). That lag was the direct
                // cause of post-seek external subtitle delay.
                // ─────────────────────────────────────────────────────────────
                const currentTime = (typeof time === 'number' && !isNaN(time) && time >= 0)
                    ? time / 1000
                    : this.getCurrentTime();

                // Cache authoritative presentation timestamp
                this._currentTimeSec = currentTime;
                const currentTimeTicks = Math.floor(currentTime * 10000000);

                // ─────────────────────────────────────────────────────────────
                // DirectPlay Seek Verification Disarm:
                // If a DirectPlay seek verification guard is active, disarm it
                // as soon as rendered display frames confirm arrival near the target.
                // We evaluate absolute drift to verify the hardware demuxer landed
                // within keyframe tolerance. We deliberately avoid checking
                // currentTime >= (target - 15), because when seeking backwards from
                // a later timestamp, an unexecuted or stuck seek would falsely report
                // success and disarm the recovery watchdog prematurely.
                // ─────────────────────────────────────────────────────────────
                if (this._directSeekTargetSec !== null) {
                    // Compute absolute distance between active presentation clock and seek target
                    const drift = Math.abs(currentTime - this._directSeekTargetSec);
                    // Disarm only when playhead position arrives within GOP keyframe tolerance
                    if (drift < 15) {
                        log.debug(`[DirectSeekVerify] Display presentation confirmed at ${currentTime.toFixed(2)}s (target: ${this._directSeekTargetSec.toFixed(2)}s) — guard disarmed`);
                        this._clearDirectSeekVerification();
                    }
                }

                // Throttle to ~250ms (2,500,000 ticks) to protect TV CPU
                if (Math.abs(currentTimeTicks - this._lastTimeUpdateTicks) > 2500000) {
                    this._lastTimeUpdateTicks = currentTimeTicks;
                    this.onEvent({ type: 'timeupdate', data: { time: currentTime } });
                }
            },
            onevent: (eventType, eventData) => {
                log.debug('Event:', eventType, eventData);
            },
            onstreamcompleted: () => {
                log.info('Playback completed');
                this._isPlaying = false;
                this._isTizenPlaying = false;
                this.onEvent({ type: 'ended' });
            },
            onerror: (eventType) => {
                log.error('Error:', eventType);

                // Check if this error is an underlying network/socket disconnection
                const isNetworkError =
                    eventType === 'PLAYER_ERROR_CONNECTION_FAILED' ||
                    eventType === 'PLAYER_ERROR_SERVER_DISCONNECTED' ||
                    eventType === 'PLAYER_ERROR_CANT_RESOLVE_HOSTNAME' ||
                    eventType === 'PLAYER_ERROR_TRANSPORT_TIMEOUT';

                this.onEvent({
                    type: 'error',
                    data: {
                        message: eventType,
                        code: eventType,
                        isNetworkError: isNetworkError
                    }
                });
            },
            onsubtitlechange: (duration, text, type, attributes) => {
                // Emit event with subtitle text so the UI layer can display it
                this.onEvent({
                    type: 'subtitlechange',
                    data: { text: text || '', duration: duration, subType: type, attributes }
                });
            },
            ondrmevent: (drmEvent, drmData) => {
                // DRM events
            }
        };

        this._avplay.setListener(listener);
    }

    /**
     * Set playback speed
     * @param {number} speed
     */
    setSpeed(speed) {
        if (!this._avplay || !this._isPrepared || this._isSuspended || this._nativeSeekInFlight) {
            return;
        }
        try {
            const state = this._avplay.getState();
            if (state === 'READY' || state === 'PLAYING' || state === 'PAUSED') {
                this._avplay.setSpeed(speed);
            } else {
                log.debug(`setSpeed(${speed}) skipped — AVPlay state is '${state}'`);
            }
        } catch (e) {
            log.error('Failed to set speed:', speed, e);
        }
    }

    /**
     * Apply any pending audio/subtitle track selections
     * @private
     */
    _applyPendingTracks() {
        if (!this._avplay || !this._isPrepared || this._isSuspended) return;

        if (this._hasPendingSeek()) {
            log.debug('_applyPendingTracks deferred — seek in progress, queued, or deferred');
            return;
        }

        // Per Samsung docs, getTotalTrackInfo() is valid in PLAYING and PAUSED.
        // READY is only valid when using synchronous prepare() — we use prepareAsync().
        let guardState = 'UNKNOWN';
        try { guardState = this._avplay.getState(); } catch (_) { }
        if (guardState !== 'PLAYING' && guardState !== 'PAUSED') {
            log.debug(`_applyPendingTracks deferred — AVPlay state is '${guardState}', not PLAYING/PAUSED`);
            return;
        }

        const trackInfo = this._avplay.getTotalTrackInfo() || [];

        // If track info is completely empty, older Tizen might still be parsing headers.
        // Return early to try again on next timeupdate/buffering event.
        if (trackInfo.length === 0) {
            log.debug('_applyPendingTracks: No track info available yet, will retry...');
            return;
        }

        if (this._pendingAudioIndex !== null) {
            // For HLS/DASH, setSelectTrack('AUDIO', ...) is only valid in PLAYING state
            // per Samsung docs. Defer if not playing yet — oncurrentplaytime will retry.
            let avplayState = 'UNKNOWN';
            try { avplayState = this._avplay.getState(); } catch (_) { }
            if (avplayState !== 'PLAYING') {
                log.debug(`Audio track selection deferred — AVPlay state is '${avplayState}', not PLAYING`);
            } else {
                const tizenAudioIndex = this._findTizenAudioIndex(this._pendingAudioIndex);
                if (tizenAudioIndex !== null) {
                    try {
                        this._avplay.setSelectTrack('AUDIO', tizenAudioIndex);
                        // Record active native audio track index in player state
                        this._activeTizenAudioIndex = tizenAudioIndex;
                        this._pendingAudioIndex = null;
                    } catch (e) {
                        if (e.name === 'InvalidStateError' || e.code === 11) {
                            log.debug(`Postponing audio track ${tizenAudioIndex} (InvalidStateError)`);
                        } else {
                            log.warn('Failed to apply audio track:', e);
                            this._pendingAudioIndex = null;
                        }
                    }
                } else {
                    const totalTracks = this._avplay.getTotalTrackInfo() || [];
                    if (totalTracks.some(t => t.type === 'AUDIO')) {
                        log.warn(`Could not map pending audio index ${this._pendingAudioIndex}`);
                        this._pendingAudioIndex = null;
                    }
                }
            }
        }

        // Apply subtitle tracks eagerly (works on Tizen 5.5+), but only CLEAR
        // _pendingSubtitleIndex once the first frame has rendered. This way, on
        // Tizen 5.0 where setSelectTrack silently no-ops during buffering, the
        // track gets re-applied from oncurrentplaytime once frames are drawing.
        if (this._pendingSubtitleIndex !== null) {
            if (this._pendingSubtitleIndex === -1) {
                try {
                    this._avplay.setSilentSubtitle(true);
                    this._lastSubtitleTrackChangeTime = Date.now();
                    this._pendingSubtitleIndex = null;
                    this._delayedSubtitleIndex = null;
                    this._activeTizenSubtitleIndex = -1;
                } catch (e) {
                    log.warn('Failed to disable subtitles:', e);
                }
            } else {
                // ================================================================
                // IMPROVEMENT C: State gate before setSelectTrack('TEXT', ...).
                //
                // Per Samsung docs, setSelectTrack('TEXT', ...) is valid in PLAYING
                // and PAUSED for HLS/DASH (READY is Smooth Streaming only). We defer
                // to oncurrentplaytime if not in a valid state.
                //
                // The _delayedSubtitleIndex post-stabilization path provides a retry
                // for firmware where early calls silently no-op.
                // ================================================================
                let avplayState = 'UNKNOWN';
                try { avplayState = this._avplay.getState(); } catch (_) { }

                const isValidForText = avplayState === 'PLAYING' || avplayState === 'PAUSED';

                if (!isValidForText) {
                    log.debug(`Subtitle track selection deferred — AVPlay state is '${avplayState}', not PLAYING/PAUSED`);
                    // Leave _pendingSubtitleIndex set for the next oncurrentplaytime retry.
                } else {
                    const tizenSubIndex = this._findTizenSubtitleIndex(this._pendingSubtitleIndex);
                    if (tizenSubIndex !== null) {
                        try {
                            log.debug(`Attempting${avplayState === 'READY' ? ' (eager READY-state)' : ''} apply of TEXT track index ${tizenSubIndex}`);
                            this._avplay.setSelectTrack('TEXT', tizenSubIndex);
                            this._avplay.setSilentSubtitle(true);
                            this._avplay.setSilentSubtitle(false);
                            log.info(`TEXT track ${tizenSubIndex} applied in ${avplayState} state`);
                            this._lastSubtitleTrackChangeTime = Date.now();
                            this._pendingSubtitleIndex = null; // Clear so we don't spam oncurrentplaytime
                            this._activeTizenSubtitleIndex = tizenSubIndex; // Track active selection

                            // ── 4-second confirmation re-apply ──────────────────────────────────────────
                            //
                            // Some Tizen firmware silently ignores setSelectTrack() during the early
                            // READY/buffering phase — the call doesn't throw but the decoder ignores it.
                            // After 4 seconds the hardware is fully settled and a second unconditional
                            // re-apply guarantees the correct track is active.
                            //
                            // No pause/resume — just the exact same raw setSelectTrack + setSilentSubtitle
                            // toggle that ran above, repeated once more. The timer is cancelled if the
                            // user picks a different track or playback stops before it fires.
                            // ────────────────────────────────────────────────────────────────────────────
                            if (this._subtitleConfirmTimerId !== null) clearTimeout(this._subtitleConfirmTimerId);
                            const _confirmedTizenIndex = tizenSubIndex; // capture for closure
                            this._subtitleConfirmTimerId = setTimeout(() => {
                                this._subtitleConfirmTimerId = null;

                                // Bail out if the session ended or the user changed tracks since we queued
                                if (!this._avplay || !this._isPrepared || !this._isPlaying) return;
                                if (this._activeTizenSubtitleIndex !== _confirmedTizenIndex) return;

                                // CRITICAL: Do NOT call setSelectTrack or any AVPlay API while
                                // seekTo is in progress. Per Samsung docs, no other API may be
                                // called between seekTo() and its callback. Doing so causes a
                                // permanent decoder freeze. The seek's own post-seek subtitle
                                // re-apply path handles track restoration after seek completes.
                                if (this._hasPendingSeek()) {
                                    log.debug('[SubtitleConfirm] Skipped — seek in progress, queued, or deferred');
                                    return;
                                }

                                // Per Samsung docs, setSelectTrack('TEXT', ...) is only valid in
                                // PLAYING or PAUSED for HLS. Skip if state has changed.
                                let confirmState = 'UNKNOWN';
                                try { confirmState = this._avplay.getState(); } catch (_) { }
                                if (confirmState !== 'PLAYING' && confirmState !== 'PAUSED') {
                                    log.debug(`[SubtitleConfirm] Skipped — AVPlay state is '${confirmState}', not PLAYING/PAUSED`);
                                    return;
                                }

                                try {
                                    log.info(`[SubtitleConfirm] Re-applying TEXT track ${_confirmedTizenIndex} at +4s to ensure hardware compliance`);
                                    this._avplay.setSelectTrack('TEXT', _confirmedTizenIndex);
                                    this._avplay.setSilentSubtitle(true);
                                    this._avplay.setSilentSubtitle(false);
                                    this._lastSubtitleTrackChangeTime = Date.now();
                                } catch (e) {
                                    log.warn('[SubtitleConfirm] Re-apply failed:', e.message || e);
                                }
                            }, 4000);

                            // ── Deferred resume seek (fires once subtitle is confirmed) ───────────────
                            //
                            // The deferred seek was held here to allow Tizen's subtitle cue
                            // parser to initialize from position 0 before we jump to the
                            // resume timestamp. Now that the track is selected, do the seek.
                            // seekTo() sometimes resets Tizen's TEXT track selection, so we
                            // schedule a 200ms re-apply immediately after to restore it.
                            // ─────────────────────────────────────────────────────────────────────────
                            if (this._pendingSeekMs !== null) {
                                const seekMs = this._pendingSeekMs;
                                const seekSubIndex = tizenSubIndex; // capture for post-seek closure
                                this._pendingSeekMs = null;
            this._resumeSeekInFlight = false; // consume now to prevent double-apply

                                log.info(`[SubtitleSeek] Subtitle confirmed — scheduling resume seek to ${seekMs}ms after subtitle cooldown`);

                                this._executePendingResumeSeek(seekMs, () => {
                                    if (!this._avplay || !this._isPrepared || !this._isPlaying || this._isSuspended) return;
                                    if (this._hasPendingSeek()) return;
                                    if (this._activeTizenSubtitleIndex !== seekSubIndex) return;

                                    let seekState = 'UNKNOWN';
                                    try { seekState = this._avplay.getState(); } catch (_) { }
                                    if (seekState !== 'PLAYING' && seekState !== 'PAUSED') {
                                        log.debug(`[SubtitleSeek] Skipped — AVPlay state is '${seekState}', not PLAYING/PAUSED`);
                                        return;
                                    }

                                    try {
                                        log.info(`[SubtitleSeek] Post-seek re-apply of TEXT track ${seekSubIndex}`);
                                        this._avplay.setSelectTrack('TEXT', seekSubIndex);
                                        this._avplay.setSilentSubtitle(true);
                                        this._avplay.setSilentSubtitle(false);
                                        this._lastSubtitleTrackChangeTime = Date.now();
                                    } catch (e) {
                                        log.warn('[SubtitleSeek] Post-seek subtitle re-apply failed:', e.message || e);
                                    }
                                });
                            }
                        } catch (e) {
                            // If Tizen returns InvalidStateError, keep trying in the loop.
                            if (e.name === 'InvalidStateError' || e.code === 11) {
                                log.debug(`Postponing subtitle track ${tizenSubIndex} (InvalidStateError)`);
                            } else {
                                log.warn(`Apply of subtitle track ${tizenSubIndex} failed (will retry after stabilization):`, e);
                                // Do NOT clear _pendingSubtitleIndex. Let it stay pending so that
                                // the post-stabilization retry logic can attempt setSubtitleStreamIndex
                                // once the decoder is fully ready.
                            }
                        }
                    } else {
                        // _findTizenSubtitleIndex returned null — either the requested track
                        // doesn't exist in Tizen's TEXT list yet, or we've hit the hard limit.
                        // Check if we have definitively hit the 30-track ceiling.
                        const totalTracks = this._avplay.getTotalTrackInfo() || [];
                        const textTracks = totalTracks.filter(t => t.type === 'TEXT');

                        // We only want to declare a HARD MISS (out of bounds) if the player
                        // has definitively parsed a significant number of tracks or if we've
                        // reached the 5 second timeout (handled outside this function).
                        // Tizen parse limit is 30. If we have >0 tracks but haven't found ours yet,
                        // Tizen might still be parsing tracks 2, 3, 4, etc.
                        // We will only fail early if we hit the hard 30 track limit and our
                        // requested track still isn't there. Otherwise, we let the oncurrentplaytime
                        // timeout logic handle the 5-second drop.
                        if (textTracks.length >= 30) {
                            log.warn(`Could not map pending subtitle index ${this._pendingSubtitleIndex} within Tizen 30-track limit, disabling native subtitles and requesting fallback`);
                            try {
                                this._avplay.setSilentSubtitle(true);
                                this._lastSubtitleTrackChangeTime = Date.now();
                            } catch (e) { }
                            const failedIndex = this._pendingSubtitleIndex;
                            this._pendingSubtitleIndex = null;
                            this._delayedSubtitleIndex = null;

                            // Emit event back to JellyfinPlayer to trigger forceExternalTextFallback
                            // This handles initial tracks that exceed Tizen's 30-track limit
                            this.onEvent({
                                type: 'subtitlefallback',
                                data: { index: failedIndex }
                            });
                        }
                        // Else: AVPlay hasn't parsed text tracks up to our index yet. Remain pending.
                    }
                }
            }
        } else if (this._playbackStabilized && this._delayedSubtitleIndex !== null && this._delayedSubtitleIndex !== -1) {
            if (this._hasPendingSeek()) {
                // Defer post-stabilization subtitle re-apply if a seek is currently in progress, queued, or deferred.
                // Doing so avoids calling setSelectTrack during seekTo, which freezes the player.
                // By not clearing _delayedSubtitleIndex, the next timeupdate tick after seek completion will pick it up.
                log.debug('oncurrentplaytime: deferring post-stabilization subtitle re-apply — seek in progress');
            } else {
                const savedIndex = this._delayedSubtitleIndex;
                this._delayedSubtitleIndex = null;
                try {
                    log.info(`Re-applying subtitle track ${savedIndex} via setSubtitleStreamIndex (post-stabilization)`);
                    this.setSubtitleStreamIndex(savedIndex);
                } catch (e) {
                    log.warn(`Post-stabilization subtitle re-apply failed for index ${savedIndex}:`, e);
                }
            }
        }

        // If all pending tracks are successfully applied, clear the safety timeout and trigger check play
        if (this._pendingAudioIndex === null && this._pendingSubtitleIndex === null) {
            if (this._readyTrackTimeoutId) {
                clearTimeout(this._readyTrackTimeoutId);
                this._readyTrackTimeoutId = null;
            }
            if (PlayerSettings.get('awaitTracksBeforePlayback') && this._isPlaying && !this._isTizenPlaying) {
                log.info('All tracks applied, triggering native check play');
                this._checkNativePlay();
            }
        }
    }

    /**
     * Start position tracking timer
     * @private
     */
    _startPositionTracking() {
        // Position tracking handled by native oncurrentplaytime event to avoid jitter
    }

    /**
     * Returns true if any native or scheduled seek operation is active.
     * Prevents track selection, play/pause transitions, and display mutations
     * from running between consecutive or deferred seeks.
     * @private
     * @returns {boolean}
     */
    _hasPendingSeek() {
        return Boolean(
            this._nativeSeekInFlight ||
            this._seekInProgress ||
            this._queuedSeekPositionMs !== null ||
            this._queuedSeekPositionTicks !== null ||
            this._queuedSeekTimerId !== null ||
            this._deferredSeekTimerId !== null ||
            this._readySeekRetryTimerId !== null ||
            this._pendingResumeSeekTimerId !== null
        );
    }

    /**
     * Centralized eligibility check for resuming native AVPlay playback.
     * Ensures the player is prepared, not suspended, not mid-seek, and buffered.
     * @private
     * @returns {boolean}
     */
    _canResumeNativePlayback() {
        return Boolean(
            this._avplay &&
            this._isPrepared &&
            !this._isSuspended &&
            !this._hasPendingSeek() &&
            !this._isNativeBuffering &&
            this._bufferingComplete
        );
    }

    /**
     * Gated native playback start. Requires:
     * 1. Intent to play (_isPlaying)
     * 2. Decoder ready (_isPrepared)
     * 3. Hardware buffer filled (_bufferingComplete)
     * @private
     */
    _checkNativePlay() {
        // Guards against calling play() or other AVPlay APIs while seekTo or any
        // queued/deferred seek is active, or while the player is suspended.
        if (this._isSuspended || this._hasPendingSeek()) {
            log.debug('_checkNativePlay() deferred — suspended or seek pending');
            return;
        }

        // ── Deferred Pause: apply any pending pause BEFORE we potentially start playing.
        //
        // When pause() is called while AVPlay is mid-seek or mid-buffer (returning
        // a non-PLAYING state), we couldn't call avplay.pause() immediately.
        // After the seek/buffer completes, _checkNativePlay() is called again via
        // onbufferingcomplete. At that point, if _pendingPause is set, we apply the
        // native pause now that AVPlay is back in a stable state — preventing it from
        // sneaking back into playback while SyncPlay thinks we're paused.
        if (this._pendingPause && this._avplay && this._isPrepared) {
            try {
                const state = this._avplay.getState();
                if (state === 'PLAYING') {
                    this._avplay.pause();
                    this._pendingPause = false;
                    log.info('_checkNativePlay(): applied deferred pause (post-seek/buffer)');
                } else if (state === 'PAUSED') {
                    // Already paused natively — the deferred pause is satisfied.
                    // Clear the flag so it doesn't linger and block future play()
                    // attempts once the user decides to resume.
                    this._pendingPause = false;
                    log.debug('_checkNativePlay(): deferred pause already satisfied (state=PAUSED)');
                }
            } catch (e) {
                log.warn('Deferred pause failed (will retry):', e.message || e);
            }
            // Don't proceed with play — we still want to be paused
            return;
        }

        if (this._isPlaying && this._isPrepared && this._bufferingComplete && !this._isTizenPlaying) {
            // -----------------------------------------------------------------
            // Gate Native Play on Active Track Readiness
            // -----------------------------------------------------------------
            // If awaitTracksBeforePlayback is enabled, check if we are still waiting for audio/subtitle tracks to resolve.
            // If they are pending and the safety timeout has not yet bypassed, we hold playback.
            // Note: If subtitles are disabled (-1), track parsing is not required before playback starts.
            const awaitTracks = PlayerSettings.get('awaitTracksBeforePlayback');
            const hasPending = this._pendingAudioIndex !== null || (this._pendingSubtitleIndex !== null && this._pendingSubtitleIndex !== -1);

            if (awaitTracks && hasPending && !this._forceTizenPlayPassed) {
                log.info('_checkNativePlay(): deferring play() because tracks are pending');
                return;
            }

            try {
                let prePlayState = 'UNKNOWN';
                try { prePlayState = this._avplay.getState(); } catch (_) { }

                let didCallNativePlay = false;
                if (prePlayState === 'PLAYING') {
                    // Already playing natively; sync flags without a redundant play() call.
                    this._isTizenPlaying = true;
                } else if (prePlayState === 'READY' || prePlayState === 'PAUSED') {
                    this._avplay.play();
                    this._isTizenPlaying = true;
                    didCallNativePlay = true;
                    log.info('Native play() executed (Double-Gate Strategy: Prepared & Buffered)');
                } else {
                    log.debug(`_checkNativePlay(): skipping play() in state '${prePlayState}'`);
                    return;
                }

                // Proactively silence AVPlay's auto-track behavior only when play() actually
                // transitioned the decoder from READY/PAUSED into PLAYING.
                if (didCallNativePlay) {
                    try {
                        let postPlayState = 'UNKNOWN';
                        try { postPlayState = this._avplay.getState(); } catch (_) { }
                        if (postPlayState === 'PLAYING' || postPlayState === 'PAUSED') {
                            this._avplay.setSilentSubtitle(true);
                            log.debug('Proactive subtitle silence applied immediately after play()');

                            // If a specific track was already successfully applied eagerly during READY state,
                            // the proactive silence just muted it. Unmute it to restore visibility.
                            if (this._activeTizenSubtitleIndex !== null && this._activeTizenSubtitleIndex !== -1) {
                                try {
                                    this._avplay.setSelectTrack('TEXT', this._activeTizenSubtitleIndex);
                                    this._lastSubtitleTrackChangeTime = Date.now();
                                } catch (e) { }
                                this._avplay.setSilentSubtitle(false);
                                log.debug('Restored silence state (unmuted) for active TEXT track');
                            }
                        } else {
                            log.debug('Deferred proactive subtitle silence — state is ' + postPlayState + ' after play()');
                        }
                    } catch (silenceErr) {
                        // Non-fatal — older firmware may throw in early PLAYING phase.
                        log.warn('Proactive setSilentSubtitle(true/false) failed (non-fatal):', silenceErr.message || silenceErr);
                    }
                }

                // Emit 'playing' immediately after play() executes unless a resume seek
                // (_pendingSeekMs / _resumeSeekInFlight) still needs to land first, so
                // the loading overlay stays up until the video is at the resume point.
                if (this._pendingSeekMs === null && !this._resumeSeekInFlight) {
                    this._emitPlaying();
                }

                // If audio track re-assertion was deferred pending PLAYING state, execute it now
                if (this._pendingAudioTrackReassert && !this._hasPendingSeek()) {
                    this._pendingAudioTrackReassert = false;
                    this._assertActiveAudioTrack();
                }

                // IMPROVEMENT E: Eager seek on forced path.
                //
                // When _forceTizenPlayPassed is true, the safety timeout bypassed
                // the awaitTracksBeforePlayback gate. If _pendingSeekMs is set,
                // schedule the seek asynchronously via _pendingResumeSeekTimerId so
                // play() has time to settle out of READY before seekTo() is invoked,
                // and so stop()/destroy()/suspend() or a user seek can cancel it cleanly.
                if (this._forceTizenPlayPassed && this._pendingSeekMs !== null) {
                    const seekMs = this._pendingSeekMs;
                    const generation = this._playGeneration;
                    this._pendingSeekMs = null;
            this._resumeSeekInFlight = false;
                    if (this._pendingResumeSeekTimerId !== null) {
                        clearTimeout(this._pendingResumeSeekTimerId);
                    }
                    log.info('Scheduling forced-path resume seek to ' + seekMs + 'ms');
                    this._pendingResumeSeekTimerId = setTimeout(() => {
                        this._pendingResumeSeekTimerId = null;
                        if (generation !== this._playGeneration || this._isSuspended || !this._avplay || !this._isPrepared) {
                            return;
                        }
                        this._executePendingResumeSeek(seekMs);
                    }, 100);
                }

            } catch (e) {
                log.error('Double-Gate play() failed:', e.message || e);
            }
        } else if (!this._isTizenPlaying) {
            // ── Stale-Buffer Recovery ──────────────────────────────────────────
            // _bufferingComplete can be left false by a seek performed while the
            // pipeline was paused: onbufferingstart fires but onbufferingcomplete
            // may never arrive in a paused decoder, so the gate stays shut and
            // resume is blocked. If the user intends to play and the native layer
            // reports a stable PLAYING/PAUSED state, trust AVPlay over the heuristic:
            // a stable state means the decoder demonstrably has data ready to render,
            // so force the gate open and re-run the play attempt.
            if (this._isPlaying && this._isPrepared && !this._bufferingComplete && !this._isNativeBuffering && this._avplay) {
                let avplayState = 'UNKNOWN';
                try { avplayState = this._avplay.getState(); } catch (_) {}
                if (avplayState === 'PLAYING' || avplayState === 'PAUSED') {
                    log.warn(`_checkNativePlay(): buffer gate stale (state='${avplayState}') — forcing buffering complete`);
                    this._bufferingComplete = true;
                    this._isNativeBuffering = false;
                    this._checkNativePlay();
                    return;
                }
            }
            log.debug(`Double-Gate pending: Playing=${this._isPlaying}, Prep=${this._isPrepared}, Buff=${this._bufferingComplete}`);
        }
    }

    /**
     * Stop position tracking timer
     * @private
     */
    _stopPositionTracking() {
        // No-op (handled by native events)
    }

    /**
     * If a user seek was queued while a native seek was in flight, schedule it
     * after a 50ms settlement delay and return true so the caller skips intermediate
     * completion/error handling.
     * @private
     * @returns {boolean} True if a queued seek was scheduled
     */
    _scheduleQueuedSeekIfPending() {
        const queuedMs = this._queuedSeekPositionMs;
        if (queuedMs === null && this._queuedSeekPositionTicks === null) {
            return false;
        }

        const queuedTicks = this._queuedSeekPositionTicks !== null
            ? this._queuedSeekPositionTicks
            : queuedMs * 10000;
        const queuedOptions = this._queuedSeekOptions || { suppressWaitingEvent: true };

        if (this._queuedSeekTimerId !== null) {
            clearTimeout(this._queuedSeekTimerId);
            this._queuedSeekTimerId = null;
        }
        this._queuedSeekPositionMs = null;
        this._queuedSeekPositionTicks = null;
        this._queuedSeekOptions = null;

        if (this._avplay && this._isPrepared && !this._isSuspended) {
            const generation = this._playGeneration;
            log.debug(`seek(): scheduling queued seek to ${queuedTicks / 10000}ms after hardware seek settlement`);
            this._queuedSeekTimerId = setTimeout(() => {
                this._queuedSeekTimerId = null;
                if (generation === this._playGeneration && this._avplay && this._isPrepared && !this._isSuspended) {
                    this.seek(queuedTicks, queuedOptions);
                }
            }, 50);
            return true;
        }

        return false;
    }

    /**
     * Execute a deferred initial resume seek safely, respecting active seeks
     * and the 2000ms subtitle track-change cooldown window so seekTo() is never
     * called right after setSelectTrack('TEXT') or concurrently with a user seek.
     * @private
     * @param {number} seekMs - Target resume position in milliseconds
     * @param {Function} [onSuccess] - Optional callback after seek lands
     */
    _executePendingResumeSeek(seekMs, onSuccess) {
        if (!this._avplay || !this._isPrepared || this._isSuspended) {
            this._resumeSeekInFlight = false;
            return;
        }

        // If a user seek is already active, queued, or deferred, it supersedes the resume seek
        if (this._nativeSeekInFlight || this._seekInProgress || this._queuedSeekTimerId !== null || this._deferredSeekTimerId !== null) {
            this._resumeSeekInFlight = false;
            log.debug(`_executePendingResumeSeek(${seekMs}ms): superseded by active/queued user seek`);
            return;
        }

        this._resumeSeekInFlight = true;

        const SUBTITLE_TRACK_CHANGE_COOLDOWN_MS = 2000;
        const elapsedSinceSubChange = Date.now() - (this._lastSubtitleTrackChangeTime || 0);
        if (elapsedSinceSubChange < SUBTITLE_TRACK_CHANGE_COOLDOWN_MS) {
            const waitMs = (SUBTITLE_TRACK_CHANGE_COOLDOWN_MS - elapsedSinceSubChange) + 50;
            log.debug(`_executePendingResumeSeek(${seekMs}ms): waiting ${waitMs}ms for subtitle track cooldown`);
            if (this._pendingResumeSeekTimerId !== null) {
                clearTimeout(this._pendingResumeSeekTimerId);
            }
            const generation = this._playGeneration;
            this._pendingResumeSeekTimerId = setTimeout(() => {
                this._pendingResumeSeekTimerId = null;
                if (generation !== this._playGeneration) {
                    this._resumeSeekInFlight = false;
                    return;
                }
                this._executePendingResumeSeek(seekMs, onSuccess);
            }, waitMs);
            return;
        }

        const resumeTicks = Math.round(seekMs * 10000);
        this._verifyDirectPlaySeek(resumeTicks);
        this._seekInProgress = true;

        this._safeSeekTo(
            seekMs,
            (landedMs) => {
                this._seekInProgress = false;
                this._resumeSeekInFlight = false;
                if (this._scheduleQueuedSeekIfPending()) return;
                if (onSuccess) onSuccess(landedMs);
                // Now that the resume seek has landed, hide the loading overlay
                if (this._isPlaying) {
                    this._emitPlaying();
                }
            },
            (e) => {
                this._seekInProgress = false;
                this._resumeSeekInFlight = false;
                if (this._scheduleQueuedSeekIfPending()) return;
                log.warn('Resume seek failed:', e);
                const isDirectPlay = this._currentPlayOptions?.playMethod === 'DirectPlay';
                const isLive = this._currentPlayOptions?.item?.Type === 'TvChannel' || Boolean(this._currentPlayOptions?.mediaSource?.LiveStreamId);
                if (isDirectPlay && !isLive && seekMs >= 5000) {
                    this._clearDirectSeekVerification();
                    log.warn(`TizenAVPlayer: Resume seek to ${seekMs}ms failed natively — escalating to Remux`);
                    this.onEvent({
                        type: 'resumeseekfailed',
                        data: { targetPositionTicks: resumeTicks }
                    });
                    return;
                }
                if (this._isPlaying) {
                    this._emitPlaying();
                }
            }
        );
    }

    /**
     * Wrapper around avplay.seekTo that uses success/error callbacks.
     * Per Samsung docs, no other AVPlay API may be called while seekTo
     * is in progress — the callbacks signal when it's safe.
     * @private
     * @param {number} ms - Target position in milliseconds
     * @param {Function} [onSuccess] - Called when seek completes
     * @param {Function} [onError] - Called if seek fails
     * @param {number} [retryCount=0] - Bounded retry count for mid-playback READY transitions
     */
    _safeSeekTo(ms, onSuccess, onError, retryCount = 0) {
        if (!this._avplay) {
            this._seekInProgress = false;
            if (onError) onError(new Error('No avplay instance'));
            return;
        }

        // Never issue a second native seekTo() while the hardware callback from an
        // earlier seekTo() has not yet arrived (even if the UI watchdog timed out).
        if (this._nativeSeekInFlight) {
            log.warn('_safeSeekTo(): native seekTo still in flight — refusing concurrent native seek');
            if (onError) onError(new Error('Native seek already in flight'));
            return;
        }

        // Defer or abort when AVPlay is not yet in PLAYING/PAUSED (e.g. initial READY).
        let state = 'UNKNOWN';
        try { state = this._avplay.getState(); } catch (_) {}
        if (state !== 'PLAYING' && state !== 'PAUSED') {
            // Only allow bounded retries in READY if playback has ALREADY started
            // (_isTizenPlaying / _firstFrameRendered), e.g., transient mid-stream
            // rebuffer during rapid chapter skipping. Never force play() in initial READY.
            const MAX_READY_RETRIES = 10;
            if (state === 'READY' && this._isPrepared && (this._isTizenPlaying || this._firstFrameRendered) && retryCount < MAX_READY_RETRIES) {
                log.info(`_safeSeekTo(): AVPlay state is 'READY' mid-playback — deferring seek to ${ms}ms (retry ${retryCount + 1}/${MAX_READY_RETRIES})`);
                if (this._readySeekRetryTimerId !== null) {
                    clearTimeout(this._readySeekRetryTimerId);
                }
                const generation = this._playGeneration;
                this._readySeekRetryTimerId = setTimeout(() => {
                    this._readySeekRetryTimerId = null;
                    if (generation === this._playGeneration && this._avplay && this._isPrepared && !this._isSuspended) {
                        this._safeSeekTo(ms, onSuccess, onError, retryCount + 1);
                    } else {
                        this._seekInProgress = false;
                        if (onError) onError(new Error('Player closed during deferred seek'));
                    }
                }, 80);
                return;
            }

            log.warn(`_safeSeekTo(): AVPlay state is '${state}' — seekTo() not valid, aborting`);
            this._seekInProgress = false;
            if (onError) onError(new Error(`Invalid state for seek: ${state}`));
            return;
        }

        // Capture pre-seek hardware decoder position and timing for telemetry
        const requestedMs = ms;
        let beforeMs = 0;
        try {
            beforeMs = Math.round(Number(this._avplay.getCurrentTime()) || 0);
        } catch (_) {
            beforeMs = 0;
        }
        const seekStartTime = Date.now();
        // Track both the UI/watchdog seek state and the strict native operation lock
        this._seekInProgress = true;
        this._nativeSeekInFlight = true;
        this._seekTimedOut = false;
        const seekToken = ++this._activeSeekToken;

        /*
         * ====================================================================
         * HARDWARE SEEK FAILSAFE RECOVERY TIMER
         * ====================================================================
         * On certain Samsung firmware, AVPlay's native C++ player can silently
         * drop asynchronous callbacks if a network hitch or demuxer flush occurs
         * simultaneously. We arm a 6000ms watchdog that clears _seekInProgress
         * and sets _seekTimedOut so UI/remux escalation can proceed — while
         * intentionally keeping _nativeSeekInFlight locked until the native
         * callback or full teardown occurs.
         * ====================================================================
         */
        const failsafeTimer = setTimeout(() => {
            if (this._seekInProgress && this._activeSeekToken === seekToken) {
                log.warn(`[SeekTelemetry] hardware seekTo timed out after 6000ms for target=${requestedMs}ms — clearing UI seekInProgress flag (native lock retained)`);
                this._seekInProgress = false;
                this._seekTimedOut = true;
            }
        }, 6000);

        const clearFailsafe = () => {
            clearTimeout(failsafeTimer);
        };

        try {
            this._avplay.seekTo(
                ms,
                () => {
                    // Mark seek finished in native hardware
                    clearFailsafe();
                    if (this._activeSeekToken === seekToken) {
                        this._nativeSeekInFlight = false;
                    }
                    // Ignore late callback from a stopped/superseded seek so it cannot
                    // clobber a newer session's state.
                    if (!this._avplay || !this._isPrepared || this._activeSeekToken !== seekToken) return;
                    this._seekInProgress = false;
                    const durationMs = Date.now() - seekStartTime;
                    let landedMs = 0;
                    try {
                        landedMs = Math.round(Number(this._avplay.getCurrentTime()) || 0);
                    } catch (_) {
                        landedMs = requestedMs;
                    }
                    const deltaMs = landedMs - requestedMs;

                    // Comprehensive hardware seek telemetry:
                    // Exposes exact landing accuracy vs keyframe boundaries and execution duration.
                    log.info(`[SeekTelemetry] target=${requestedMs}ms before=${beforeMs}ms landed=${landedMs}ms delta=${deltaMs}ms (took ${durationMs}ms)`);

                    // ─────────────────────────────────────────────────────────────
                    // Post-Seek Stream Descriptors Diagnostics
                    // ─────────────────────────────────────────────────────────────
                    // Log webapis.avplay.getCurrentStreamInfo() immediately on seek completion.
                    // Verifies whether native demuxer dropped the audio descriptor, altered track indices,
                    // or left the audio pipeline stalled after buffer flush.
                    try {
                        const currentStreams = (typeof this._avplay?.getCurrentStreamInfo === 'function')
                            ? this._avplay.getCurrentStreamInfo()
                            : (window.webapis?.avplay?.getCurrentStreamInfo ? window.webapis.avplay.getCurrentStreamInfo() : null);
                        log.info('[SeekTelemetry] webapis.avplay.getCurrentStreamInfo():', currentStreams);
                    } catch (streamErr) {
                        log.warn('[SeekTelemetry] Failed to query getCurrentStreamInfo() post-seek:', streamErr);
                    }

                    // Update authoritative presentation time immediately upon hardware seek landing
                    const actualMs = (typeof landedMs === 'number' && !isNaN(landedMs) && landedMs >= 0)
                        ? landedMs
                        : requestedMs;
                    this._currentTimeSec = actualMs / 1000;

                    // Re-assert active subtitle and audio tracks only if no further seek is queued or actively running.
                    // Doing so while another seek is pending causes illegal concurrent AVPlay API invocations.
                    if (!this._hasPendingSeek()) {
                        this._assertActiveSubtitleTrack();
                        // Re-assert and unstick active audio track once seekTo succeeds and AVPlay reaches PLAYING
                        this._assertActiveAudioTrack();
                    }

                    if (onSuccess) onSuccess(landedMs);
                },
                (e) => {
                    // Mark seek finished on hardware error
                    clearFailsafe();
                    if (this._activeSeekToken === seekToken) {
                        this._nativeSeekInFlight = false;
                    }
                    if (!this._avplay || !this._isPrepared || this._activeSeekToken !== seekToken) return;
                    this._seekInProgress = false;
                    const durationMs = Date.now() - seekStartTime;
                    log.warn(`[SeekTelemetry] seekTo FAILED after ${durationMs}ms for target=${requestedMs}ms before=${beforeMs}ms:`, e);
                    if (onError) onError(new Error('seekTo failed'));
                }
            );
        } catch (e) {
            clearFailsafe();
            this._nativeSeekInFlight = false;
            this._seekInProgress = false;
            log.warn('_safeSeekTo threw synchronously:', e);
            if (onError) onError(e);
        }
    }

    /**
     * ── DirectPlay Seek Verification Guard ──────────────────────────────────
     * When DirectPlaying raw progressive media (such as MKV containers missing
     * SeekHead Cues or MP4s with fragmented indices), Samsung AVPlay's hardware
     * demuxer may silently fail to seek, remaining stuck near 0s or rolling back.
     *
     * We monitor seek progress with a non-blocking watchdog:
     * 1. Never prematurely fails while seekTo is still in flight in the native
     *    decoder, while deferred by subtitle cooldown, or while buffering.
     * 2. Disarms immediately when oncurrentplaytime or getCurrentTime confirms
     *    the playhead has landed near the seek target.
     * 3. Escalates to Remux only if the seek settles at an incorrect position
     *    or if hardware completely deadlocks for more than 12 seconds.
     *
     * @private
     * @param {number} positionTicks - Target position in ticks
     */
    _verifyDirectPlaySeek(positionTicks) {
        // DirectPlay check: transcode / HLS streams handle seeking server-side
        const isDirectPlay = this._currentPlayOptions?.playMethod === 'DirectPlay';
        // Live streams cannot be seek-verified using absolute timestamps
        const isLive = this._currentPlayOptions?.item?.Type === 'TvChannel' || Boolean(this._currentPlayOptions?.mediaSource?.LiveStreamId);
        const targetSeconds = positionTicks / 10000000;

        // Skip verification for HLS, Live TV, or near-zero seeks (< 5s)
        if (!isDirectPlay || isLive || targetSeconds < 5) {
            this._clearDirectSeekVerification();
            return;
        }

        // Reset previous pending verification check
        this._clearDirectSeekVerification();

        this._directSeekTargetSec = targetSeconds;
        this._directSeekPositionTicks = positionTicks;
        this._directSeekStartTime = Date.now();

        // Schedule first watchdog check after settling interval
        this._scheduleDirectSeekCheck(1500);
    }

    /**
     * Disarm and reset all DirectPlay seek verification guard state.
     * @private
     */
    _clearDirectSeekVerification() {
        if (this._directSeekVerifyTimeout !== null) {
            clearTimeout(this._directSeekVerifyTimeout);
            this._directSeekVerifyTimeout = null;
        }
        this._directSeekTargetSec = null;
        this._directSeekPositionTicks = null;
        this._directSeekStartTime = 0;
    }

    /**
     * Schedule next iteration of DirectPlay seek verification watchdog.
     * @private
     * @param {number} delayMs - Delay in milliseconds before next check
     */
    _scheduleDirectSeekCheck(delayMs = 1000) {
        if (this._directSeekVerifyTimeout !== null) {
            clearTimeout(this._directSeekVerifyTimeout);
        }

        this._directSeekVerifyTimeout = setTimeout(() => {
            this._directSeekVerifyTimeout = null;
            this._runDirectSeekCheck();
        }, delayMs);
    }

    /**
     * Execute verification check on playhead position after DirectPlay seek.
     * @private
     */
    _runDirectSeekCheck() {
        if (!this._avplay || !this._isPrepared || this._directSeekTargetSec === null) {
            this._clearDirectSeekVerification();
            return;
        }

        const targetSeconds = this._directSeekTargetSec;
        const positionTicks = this._directSeekPositionTicks;
        const elapsedMs = Date.now() - this._directSeekStartTime;
        // 12s upper bound for high-bitrate 4K network seek & buffering on older Tizen CPUs
        const MAX_SEEK_WAIT_MS = 12000;

        // Active execution condition: Seek, cooldown, buffer, or queued skip still in flight
        const isStillWorking = this._seekInProgress ||
                               this._deferredSeekTimerId !== null ||
                               this._queuedSeekPositionMs !== null ||
                               this._queuedSeekTimerId !== null ||
                               this._isNativeBuffering;

        // Never call avplay.getCurrentTime() while a native seekTo() is in flight
        if (this._nativeSeekInFlight) {
            if (!this._seekTimedOut && elapsedMs < MAX_SEEK_WAIT_MS) {
                this._scheduleDirectSeekCheck(1000);
                return;
            }
            log.warn(`TizenAVPlayer: DirectPlay seek to ${targetSeconds.toFixed(2)}s timed out in native hardware (elapsed ${elapsedMs}ms) — emitting resumeseekfailed for Remux fallback`);
            this._clearDirectSeekVerification();
            this.onEvent({
                type: 'resumeseekfailed',
                data: { targetPositionTicks: positionTicks }
            });
            return;
        }

        // Measure both clocks against the target: the presentation clock (oncurrentplaytime
        // or the seek's landing point) and the hardware decoder clock.
        const presentationSec = this.getCurrentTime();
        const decoderSec = (Number(this._avplay?.getCurrentTime()) || 0) / 1000;
        const presentationDrift = Math.abs(presentationSec - targetSeconds);
        const decoderDrift = Math.abs(decoderSec - targetSeconds);
        // Position reported in the logs below: the clock closest to the target
        const curSec = presentationDrift <= decoderDrift ? presentationSec : decoderSec;
        // Allow 15s keyframe drift tolerance (typical max GOP interval for compressed streams).
        // Must evaluate absolute drift exclusively: checking curSec >= (targetSeconds - 15)
        // produces a false-positive whenever seeking backwards and the hardware decoder
        // fails to seek, remaining stuck at a later presentation timestamp.
        const presentationNear = presentationDrift < 15;
        const decoderNear = decoderDrift < 15;
        // Both clocks at the target: landed. A single clock is trusted only once the seek
        // has settled: while seekTo() is in flight some firmware already reports the
        // requested position, and a seekTo() that never called back has not landed. Once
        // settled, one clock still at the old position (e.g. a backward seek whose other
        // clock has not caught up) must not flag a seek that did land.
        const seekSettled = !isStillWorking && !this._seekTimedOut;
        const isNear = (presentationNear && decoderNear) || ((presentationNear || decoderNear) && seekSettled);

        // Success condition: Playhead reached target region
        if (isNear) {
            log.debug(`[DirectSeekVerify] Seek verified at ${curSec.toFixed(2)}s (target: ${targetSeconds.toFixed(2)}s) — guard disarmed`);
            this._clearDirectSeekVerification();
            return;
        }

        if (isStillWorking) {
            // If still within maximum allowable seek window, continue polling
            if (elapsedMs < MAX_SEEK_WAIT_MS) {
                this._scheduleDirectSeekCheck(1000);
                return;
            }
            log.warn(`[DirectSeekVerify] Hardware seek deadlock: seek/buffer still in flight after ${elapsedMs}ms for target ${targetSeconds.toFixed(2)}s`);
        } else {
            // Seek and buffering reported complete; allow 3.5s settling time for initial frame presentation
            if (elapsedMs < 3500) {
                this._scheduleDirectSeekCheck(1000);
                return;
            }
        }

        // Failure condition: Time elapsed and playhead is confirmed stuck
        log.warn(`TizenAVPlayer: DirectPlay seek to ${targetSeconds.toFixed(2)}s failed (stuck at ${curSec.toFixed(2)}s, elapsed ${elapsedMs}ms) — emitting resumeseekfailed for Remux fallback`);
        this._clearDirectSeekVerification();
        this.onEvent({
            type: 'resumeseekfailed',
            data: { targetPositionTicks: positionTicks }
        });
    }

    /**
     * Re-assert the active native subtitle track after a seek completes.
     * Some firmware drops the TEXT track selection during buffer flush, causing
     * subtitles to go silent even though setSilentSubtitle(false) was called.
     */
    _assertActiveSubtitleTrack() {
        if (!this._avplay || !this._isPrepared || this._isSuspended) return;
        if (this._activeTizenSubtitleIndex === null || this._activeTizenSubtitleIndex === -1) return;
        // Do not touch subtitle track APIs if any seek operation is active, queued, or deferred
        if (this._hasPendingSeek()) return;

        let avplayState = 'UNKNOWN';
        try {
            avplayState = this._avplay.getState();
        } catch (_) {
            return;
        }

        // setSelectTrack('TEXT', ...) is valid in PLAYING and PAUSED for HLS/DASH
        if (avplayState !== 'PLAYING' && avplayState !== 'PAUSED') {
            log.debug(`[SubtitleTrackAssert] Deferred — AVPlay state is '${avplayState}', not PLAYING/PAUSED`);
            return;
        }

        try {
            this._avplay.setSelectTrack('TEXT', this._activeTizenSubtitleIndex);
            this._avplay.setSilentSubtitle(false);
            // ─────────────────────────────────────────────────────────────────
            // NOTE: We deliberately do NOT update this._lastSubtitleTrackChangeTime here!
            // Re-asserting an already-selected subtitle track after a buffer flush
            // is routine hardware maintenance, not an intentional track switch.
            // Resetting track change time here would incorrectly throttle subsequent
            // seeks with an artificial 2-second cooldown on consecutive skips.
            // ─────────────────────────────────────────────────────────────────
            log.debug('Post-seek subtitle track re-asserted:', this._activeTizenSubtitleIndex);
        } catch (e) {
            log.warn('Post-seek subtitle re-assertion failed:', e);
        }
    }

    /**
     * Re-assert active native AUDIO track after a seek completes.
     *
     * On Samsung Tizen AVPlay, demuxer buffer flushes during seekTo() frequently result in:
     * 1. The AUDIO stream descriptor disappearing completely from webapis.avplay.getCurrentStreamInfo().
     * 2. The active audio track index silently resetting to track 0 (default/alternate language).
     * 3. The audio stream remaining listed with its original index, but the native decoding
     *    pipeline freezing into a silent/stalled state.
     *
     * Once AVPlay lands in READY or PLAYING state:
     * - If the audio track is missing or switched, re-assert setSelectTrack('AUDIO', targetIndex).
     * - If already on that index, briefly toggle via an alternate audio track (if available)
     *   or re-apply the track selection to kick the hardware decoder pipeline back to life.
     *
     * @private
     */
    _assertActiveAudioTrack() {
        // Validate player readiness and active hardware instance
        if (!this._avplay || !this._isPrepared || this._isSuspended) return;

        // Ensure we have a recorded active native audio track index
        if (this._activeTizenAudioIndex === null || this._activeTizenAudioIndex === undefined) return;

        // Avoid touching track selection while any seek operation is pending or queued
        if (this._hasPendingSeek()) return;

        // Verify native AVPlay state — setSelectTrack('AUDIO', ...) is only universally
        // valid in PLAYING state for HLS/DASH streams; defer otherwise.
        let avplayState = 'UNKNOWN';
        try {
            avplayState = this._avplay.getState();
        } catch (_) { }

        if (avplayState !== 'PLAYING') {
            log.debug(`[AudioTrackAssert] Deferred — AVPlay state is '${avplayState}', not PLAYING`);
            this._pendingAudioTrackReassert = true;
            return;
        }

        const targetIndex = Number(this._activeTizenAudioIndex);

        try {
            // Retrieve current stream info from native AVPlay hardware
            let currentStreams = null;
            if (typeof this._avplay.getCurrentStreamInfo === 'function') {
                try {
                    currentStreams = this._avplay.getCurrentStreamInfo();
                } catch (streamErr) {
                    log.debug('[AudioTrackAssert] getCurrentStreamInfo query failed:', streamErr);
                }
            }

            // Locate active audio stream descriptor in the returned hardware array
            let currentAudioStream = null;
            if (Array.isArray(currentStreams)) {
                currentAudioStream = currentStreams.find(
                    (s) => s && s.type && s.type.toUpperCase() === 'AUDIO'
                );
            }

            // Extract the active audio track index reported by AVPlay
            const currentAudioIndex = currentAudioStream && typeof currentAudioStream.index !== 'undefined'
                ? Number(currentAudioStream.index)
                : null;

            log.info(`[AudioTrackAssert] Target index=${targetIndex}, current reported index=${currentAudioIndex}, state=${avplayState}`);

            // Query total available tracks to determine if an alternative track exists for toggling
            let totalTracks = [];
            try {
                if (typeof this._avplay.getTotalTrackInfo === 'function') {
                    totalTracks = this._avplay.getTotalTrackInfo() || [];
                }
            } catch (_) { }

            // Filter down to available AUDIO descriptors
            const audioTracks = totalTracks.filter(
                (t) => t && t.type && t.type.toUpperCase() === 'AUDIO'
            );

            // If AVPlay still reports the target index, the decoder pipeline may be stalled:
            // Briefly toggle via an alternate audio track or re-apply the track to kick the decoder
            if (currentAudioIndex === targetIndex) {
                const altTrack = audioTracks.find((t) => Number(t.index) !== targetIndex);
                if (altTrack) {
                    log.info(`[AudioTrackAssert] Audio already on index ${targetIndex} — briefly toggling via track ${altTrack.index} to unstall decoder pipeline`);
                    try {
                        this._avplay.setSelectTrack('AUDIO', Number(altTrack.index));
                    } catch (toggleErr) {
                        log.debug('[AudioTrackAssert] Temporary track toggle step failed:', toggleErr);
                    }
                } else {
                    log.info(`[AudioTrackAssert] Audio already on index ${targetIndex} (single track) — re-applying track selection`);
                }
                this._avplay.setSelectTrack('AUDIO', targetIndex);
            } else {
                // Audio track is missing from stream info or switched to another index: re-assert selection
                log.info(`[AudioTrackAssert] Audio desynced or missing (current=${currentAudioIndex}) — re-asserting AUDIO track ${targetIndex}`);
                this._avplay.setSelectTrack('AUDIO', targetIndex);
            }

            this._activeTizenAudioIndex = targetIndex;
            this._pendingAudioTrackReassert = false;
            log.info(`[AudioTrackAssert] Successfully re-asserted AUDIO track index ${targetIndex}`);
        } catch (e) {
            // Handle state transition errors (e.g. HLS streams requiring PLAYING state)
            if (e.name === 'InvalidStateError' || e.code === 11) {
                log.debug(`[AudioTrackAssert] setSelectTrack failed with InvalidStateError in state '${avplayState}', deferring to PLAYING state`);
                this._pendingAudioTrackReassert = true;
            } else {
                log.warn('[AudioTrackAssert] Failed to re-assert AUDIO track:', e);
            }
        }
    }

    /**
     * Find Tizen internal audio track index for a given Jellyfin StreamIndex
     * @private
     * @param {number} streamIndex - Jellyfin Audio StreamIndex
     * @returns {number|null} Tizen track index or null if not found
     */
    _findTizenAudioIndex(streamIndex) {
        try {
            // Query Tizen AVPlay for native track information
            const trackInfo = this._avplay.getTotalTrackInfo();

            // Filter down to available AUDIO type track metadata objects from AVPlay
            const audioTracks = trackInfo.filter((t) => t.type === 'AUDIO');

            // Verify that we have media source metadata available for mapping
            if (!this._currentPlayOptions?.mediaSource?.MediaStreams) {
                log.warn('No MediaStreams info to map audio index');
                return null;
            }

            // Extract all audio streams from the Jellyfin MediaSource metadata
            const mediaSource = this._currentPlayOptions.mediaSource;
            let jellyfinAudioStreams = mediaSource.MediaStreams.filter((s) => s.Type === 'Audio');
            const isAudioOnly = isAudioOnlyMediaSource(mediaSource);

            // Filter out unsupported passthrough audio formats (TrueHD/DTS/FLAC in video)
            // Tizen AVPlay omits unsupported DTS/TrueHD/FLAC tracks from getTotalTrackInfo().
            // Standalone FLAC music files are always playable and must not be filtered out.
            jellyfinAudioStreams = jellyfinAudioStreams.filter((track) => {
                const codec = (track.Codec || '').toLowerCase();
                if (codec === 'truehd' && !isTrueHdSupported()) return false;
                if ((codec.includes('dts') || codec === 'dca') && !isDtsSupported()) return false;
                if (
                    (codec === 'flac' || codec === 'alac') &&
                    !(codec === 'flac' && isAudioOnly) &&
                    !PlayerSettings.get('enableFlacInVideo')
                ) {
                    return false;
                }
                return true;
            });

            // Find position of target streamIndex inside the filtered audio stream list
            const targetStreamIndexInAudioList = jellyfinAudioStreams.findIndex((s) => s.Index === streamIndex);

            if (targetStreamIndexInAudioList === -1) {
                log.warn('Requested audio stream index not found in filtered MediaSource:', streamIndex);
                return null;
            }

            // Map relative position to Tizen's physical native track index
            if (audioTracks[targetStreamIndexInAudioList]) {
                const tizenIndex = audioTracks[targetStreamIndexInAudioList].index;
                log.debug(`Mapped Jellyfin Audio Stream ${streamIndex} to Tizen index ${tizenIndex}`);
                return parseInt(tizenIndex, 10);
            }

            log.warn('Could not map audio stream index (out of bounds)');
            return null;
        } catch (e) {
            log.error('Error mapping audio index:', e);
            return null;
        }
    }

    /**
     * Determines the native playability class of a subtitle stream.
     * @private
     * @param {number} streamIndex - Jellyfin Subtitle StreamIndex
     * @returns {string} 'EXTERNAL', 'INTERNAL_BITMAP', 'INTERNAL_TEXT', or 'UNKNOWN'
     */
    _getSubtitlePlayability(streamIndex) {
        if (!this._currentPlayOptions?.mediaSource?.MediaStreams) return 'UNKNOWN';
        const stream = this._currentPlayOptions.mediaSource.MediaStreams.find(s => s.Index === streamIndex);
        if (!stream) return 'UNKNOWN';

        if (stream.IsExternal) return 'EXTERNAL';

        const codec = (stream.Codec || '').toLowerCase();
        // Codecs that can be rendered natively by Tizen AVPlay
        const nativeTextCodecs = [
            'srt', 'subrip',
            'vtt', 'webvtt',
            'ttml', 'dfxp',
            'smi', 'sami',
            'scc',
            'sbv',
            'ttxt'
        ];
        if (nativeTextCodecs.includes(codec)) {
            return 'INTERNAL_TEXT';
        }

        const isBitmap = codec === 'pgs' || codec === 'pgssub' || codec === 'vobsub' || codec === 'dvdsub' || codec === 'dvd_subtitle';
        if (isBitmap) {
            return 'INTERNAL_BITMAP';
        }

        // All other formats (e.g. ass, ssa, mov_text, tx3g, etc.) are handled externally by SubtitleManager
        return 'EXTERNAL';
    }

    /**
     * Find Tizen internal subtitle track index for a given Jellyfin StreamIndex
     * @private
     * @param {number} streamIndex - Jellyfin Subtitle StreamIndex
     * @returns {number|null} Tizen track index or null if not found
     */
    _findTizenSubtitleIndex(streamIndex) {
        try {
            const trackInfo = this._avplay.getTotalTrackInfo() || [];
            const textTracks = trackInfo.filter((t) => t.type === 'TEXT');

            if (!this._currentPlayOptions?.mediaSource?.MediaStreams) {
                return null;
            }

            // Get ALL embedded subtitles from Jellyfin
            const jellyfinSubStreams = this._currentPlayOptions.mediaSource.MediaStreams.filter(
                (s) => s.Type === 'Subtitle' && !s.IsExternal
            );

            // Is the requested track actually an embedded subtitle?
            const targetStreamIndexInSubList = jellyfinSubStreams.findIndex((s) => s.Index === streamIndex);
            if (targetStreamIndexInSubList === -1) {
                log.warn('Requested subtitle stream not found in internal list:', streamIndex);
                return null;
            }

            // Tizen AVPlay silently skips loading bitmap/image-based embedded subtitles (PGS, VobSub).
            // This means Tizen's TEXT track length will be SHORTER than Jellyfin's Subtitle track length.
            // We must filter out those invisible tracks from Jellyfin's list *before* sequential mapping,
            // so that Jellyfin's text track N exactly aligns with Tizen's text track N.
            const jellyfinTextOnlyStreams = jellyfinSubStreams.filter(s => {
                const codec = (s.Codec || '').toLowerCase();
                return codec !== 'pgs' && codec !== 'pgssub' &&
                    codec !== 'vobsub' && codec !== 'dvdsub' &&
                    codec !== 'dvd_subtitle';
            });

            // Find the sequential position (Nth track) among the visible text tracks
            const occurrenceIndex = jellyfinTextOnlyStreams.findIndex(s => s.Index === streamIndex);

            if (occurrenceIndex === -1) {
                log.warn(`Requested subtitle track ${streamIndex} is a bitmap format not supported by Tizen AVPlay.`);
                return null;
            }

            // Map the Jellyfin Nth text track to Tizen's Nth text track
            if (textTracks[occurrenceIndex]) {
                const tizenIndex = textTracks[occurrenceIndex].index;
                log.debug(`Mapped Jellyfin Subtitle ${streamIndex} (Text sequence #${occurrenceIndex}) to Tizen index ${tizenIndex}`);
                return parseInt(tizenIndex, 10);
            }

            // Should never reach here unless Tizen failed to parse a text track entirely
            log.warn(`Tizen AVPlay out-of-bounds error: Track occurrence ${occurrenceIndex} exceeds Tizen's available TEXT tracks (${textTracks.length}).`);
            return null;

        } catch (e) {
            log.error('Error mapping subtitle index:', e);
            return null; // Safest fallback to let SubtitleManager catch it
        }
    }

    /**
     * Pause playback
     */
    pause() {
        if (!this._avplay) return;

        // Always update the logical play intent so higher layers (JellyfinPlayer,
        // SyncPlayManager) see the player as paused, regardless of AVPlay's current
        // internal state.
        const wasPlaying = this._isPlaying;
        this._isPlaying = false;
        this._isTizenPlaying = false;
        this._hasEmittedPlaying = false;

        // Verify native AVPlay state directly when safe to do so (not suspended or mid-seek)
        // to prevent dropping pause calls when internal flags were desynced.
        let isNativelyPlaying = false;
        if (!this._nativeSeekInFlight && !this._isSuspended) {
            try {
                if (this._avplay && this._avplay.getState() === 'PLAYING') {
                    isNativelyPlaying = true;
                }
            } catch (_) {
                // Ignore getState inspection errors here
            }
        }

        // Only exit early if we were neither logically playing nor natively playing in hardware
        if (!wasPlaying && !isNativelyPlaying) return; // Already considered paused — nothing to do

        // Queue 'pause' as the post-seek operation if any seek is active, queued, or deferred,
        // so the intended state is preserved after the seek completes.
        if (this._hasPendingSeek()) {
            this._pendingOpAfterSeek = 'pause';
        }

        // Only call native pausing if AVPlay is actually in a PLAYING state and no
        // native seekTo() is in flight.
        if (this._nativeSeekInFlight) {
            this._pendingPause = true;
            log.debug('pause(): native seekTo in flight — deferring native pause until callback');
        } else {
            try {
                const state = this._avplay.getState();
                if (state === 'PLAYING') {
                    this._avplay.pause();
                    this._pendingPause = false; // Applied successfully — no deferral needed
                } else {
                    // Non-playing state: defer the native pause
                    this._pendingPause = true;
                    log.debug(`pause(): AVPlay state is '${state}' — deferring native pause until post-seek/buffer`);
                }
            } catch (e) {
                // If getState() itself throws, set pending as a fallback.
                this._pendingPause = true;
                log.warn('pause(): getState() failed — deferring native pause:', e.message || e);
            }
        }

        this.onEvent({ type: 'pause' });
    }

    /**
     * Resume playback.
     *
     * Two cases we handle here:
     *   1. Normal start: _isPlaying was false (normal pause → resume).
     *      We flip _isPlaying and let _checkNativePlay() do the gate-check.
     *   2. Post-seek resume: _isPlaying was already true (we were playing when
     *      a SyncPlay seek came in, which paused us mid-play). In this case
     *      _checkNativePlay() would bail because _isTizenPlaying is still true.
     *      We handle this by directly calling avplay.play() if the state demands it.
     */
    unpause() {
        if (!this._avplay) return;

        // Cancel any deferred pause — we want to play now.
        this._pendingPause = false;

        /*
         * ====================================================================
         * ACTIVE / DEFERRED SEEK RESUME GATE
         * ====================================================================
         * If a native seek is actively executing in hardware or deferred by
         * the subtitle track change cooldown timer, calling avplay.play()
         * immediately would play audio and video frames at the pre-seek timestamp.
         * Queue 'play' as the post-seek operation so playback resumes only after
         * the demuxer lands on the post-seek keyframe.
         * ====================================================================
         */
        if (this._hasPendingSeek()) {
            this._pendingOpAfterSeek = 'play';
            this._isPlaying = true;
            log.debug('unpause(): seek in progress, queued, or deferred — queued play for post-seek');
            return;
        }

        if (!this._isPlaying) {
            // Standard unpause path: was fully paused, go through the double-gate.
            this._isPlaying = true;
            this.onEvent({ type: 'play' });
            this._checkNativePlay();
        } else if (this._canResumeNativePlayback()) {
            // Only call avplay.play() directly when centralized eligibility passes
            // (prepared, not suspended, no pending seek, and buffered).
            let avplayState = 'UNKNOWN';
            try { avplayState = this._avplay.getState(); } catch (_) {}
            if (avplayState === 'PAUSED' || avplayState === 'READY') {
                try {
                    this._avplay.play();
                    this._isTizenPlaying = true;
                    log.info('unpause(): direct avplay.play() after mid-play seek resume');
                    this._emitPlaying();
                } catch (e) {
                    log.error('unpause(): failed to resume after seek:', e);
                }
            } else if (avplayState !== 'PLAYING') {
                this._checkNativePlay();
            }
        } else if (this._isPrepared && !this._isSuspended) {
            // Buffering is still active or state needs recovery — let _checkNativePlay()
            // evaluate stale-buffer recovery without bypassing the buffering gate.
            let avplayState = 'UNKNOWN';
            try { avplayState = this._avplay.getState(); } catch (_) {}
            if (avplayState !== 'PLAYING') {
                this._checkNativePlay();
            }
        }
    }

    /**
     * Cancel all pending player timers so stale callbacks cannot touch AVPlay
     * after stop(), suspend(), or destroy().
     * @private
     */
    _clearAllTimers() {
        if (this._subtitleConfirmTimerId !== null) {
            clearTimeout(this._subtitleConfirmTimerId);
            this._subtitleConfirmTimerId = null;
        }
        if (this._suppressWaitingTimeout) {
            clearTimeout(this._suppressWaitingTimeout);
            this._suppressWaitingTimeout = null;
        }
        if (this._readyTrackTimeoutId) {
            clearTimeout(this._readyTrackTimeoutId);
            this._readyTrackTimeoutId = null;
        }
        if (this._initialBufferTimeoutId) {
            clearTimeout(this._initialBufferTimeoutId);
            this._initialBufferTimeoutId = null;
        }
        if (this._seekBufferTimeoutId !== null) {
            clearTimeout(this._seekBufferTimeoutId);
            this._seekBufferTimeoutId = null;
        }
        this._clearDirectSeekVerification();
        if (this._seekSafetyTimeoutId !== null) {
            clearTimeout(this._seekSafetyTimeoutId);
            this._seekSafetyTimeoutId = null;
        }
        if (this._bufferingDeadlockTimeoutId) {
            clearTimeout(this._bufferingDeadlockTimeoutId);
            this._bufferingDeadlockTimeoutId = null;
        }
        if (this._queuedSeekTimerId !== null) {
            clearTimeout(this._queuedSeekTimerId);
            this._queuedSeekTimerId = null;
        }
        if (this._deferredSeekTimerId !== null) {
            clearTimeout(this._deferredSeekTimerId);
            this._deferredSeekTimerId = null;
        }
        if (this._readySeekRetryTimerId !== null) {
            clearTimeout(this._readySeekRetryTimerId);
            this._readySeekRetryTimerId = null;
        }
        if (this._pendingResumeSeekTimerId !== null) {
            clearTimeout(this._pendingResumeSeekTimerId);
            this._pendingResumeSeekTimerId = null;
        }
    }

    /**
     * Stop playback (internal)
     * @private
     */
    async _stopInternal() {
        this._activeTizenSubtitleIndex = null;
        this._activeTizenAudioIndex = null;
        this._pendingAudioTrackReassert = false;

        // Cancel all pending timeouts BEFORE touching AVPlay so no stale closures
        // call setSelectTrack / seekTo / play on a closing decoder.
        this._clearAllTimers();

        // Clear suspend state on stop
        this._isSuspended = false;
        this._suspendedUrl = null;
        this._suspendedPositionMs = 0;
        this._wasPlayingBeforeSuspend = false;

        // Clear seek locks and queued state so stale state doesn't block a future session
        this._seekInProgress = false;
        this._nativeSeekInFlight = false;
        this._mutedSubtitlesForSeek = false;
        this._seekTimedOut = false;
        this._bufferingCompleteDuringSeek = false;
        this._isNativeBuffering = false;
        this._lastSubtitleTrackChangeTime = 0;
        this._deferredSeekTicks = null;
        this._pendingOpAfterSeek = null;

        // Reset any pending deferred pause on teardown
        this._pendingPause = false;

        this._queuedSeekPositionMs = null;
        this._queuedSeekPositionTicks = null;
        this._queuedSeekOptions = null;
        this._pendingReadySeekTicks = null;
        this._pendingReadySeekOptions = null;
        this._resumeSeekInFlight = false;
        this._activeSeekToken++;

        if (this._avplay) {
            // ── Remove the event listener FIRST before stop/close. ────────────
            //
            // Per Samsung's AVPlay documentation, the listener object holds
            // internal references to the C++ hardware decoder pipeline.
            // Calling setListener(null) explicitly instructs the native layer
            // to release those references BEFORE the decoder is torn down by
            // stop() and close(). Without this, the decoder's texture surfaces
            // (which can be 20–50MB+ for 4K content) may remain pinned in VRAM
            // even after close() returns — causing GPU memory fragmentation that
            // manifests as UI glitches (white flashes, icon disappearance) on
            // the next page after playback.
            //
            try {
                this._avplay.setListener(null);
                log.debug('AVPlay listener cleared (VRAM reference released)');
            } catch (e) {
                // Non-fatal on older firmware — log and continue with stop/close.
                log.debug('setListener(null) failed (non-fatal):', e.message || e);
            }

            // 1. Attempt stop
            try {
                const state = typeof this._avplay.getState === 'function' ? this._avplay.getState() : 'NONE';
                if (state !== 'NONE' && state !== 'IDLE') {
                    this._avplay.stop();
                }
            } catch (e) {
                log.debug('AVPlay stop failed (possibly already idle):', e.message || e);
            }

            // 2. Collapse hardware video display rectangle so WAM releases overlay plane
            try {
                if (typeof this._avplay.setDisplayRect === 'function') {
                    this._avplay.setDisplayRect(0, 0, 0, 0);
                }
            } catch (e) {
                log.debug('AVPlay setDisplayRect(0, 0, 0, 0) failed:', e.message || e);
            }

            // Yield a brief macrotask tick to allow native state machine to transition out of PLAYING
            await new Promise((resolve) => setTimeout(resolve, 0));

            // 3. Force close (True Reset to NONE state).
            // This is critical for episode-to-episode transitions to clear
            // stale buffers and decoder state.
            try {
                this._avplay.close();
            } catch (e) {
                log.debug('AVPlay close failed:', e.message || e);
            }
            // Record close timestamp so a subsequent play() waits only the
            // remaining portion of the hardware decoder settle window.
            this._lastCloseTime = Date.now();
        }
        this._isPrepared = false;
        this._isPlaying = false;
        this._isTizenPlaying = false;
        this._bufferingComplete = false;
        this._lastTrackPollTime = 0;
        this._currentTimeSec = 0;
        this._lastTimeUpdateTicks = 0;
    }

    /**
     * Stop playback
     */
    async stop() {
        this._playGeneration++;
        this._stopPositionTracking();
        await this._stopInternal();
        // Native session is closed — release the plane host we mounted for it. The
        // compositor is not reset here: stop() also runs between two items, while the
        // player page stays open and needs player-active; the page resets it when it closes.
        this._removeAvPlayerObject(false);

        this._currentSrc = null;
        this._currentPlayOptions = null;

        this.onEvent({ type: 'stopped' });
    }

    /**
     * Restore native subtitle visibility if muted specifically for a seek.
     * Safe in READY, PLAYING, and PAUSED states; skipped if a native seek is
     * still in flight.
     * @private
     */
    _restoreSubtitlesAfterSeek() {
        if (!this._mutedSubtitlesForSeek || !this._avplay || this._nativeSeekInFlight) return;
        this._mutedSubtitlesForSeek = false;
        const hasActiveNativeSubtitle = this._activeTizenSubtitleIndex !== null && this._activeTizenSubtitleIndex !== -1;
        if (!hasActiveNativeSubtitle) return;

        try {
            const state = typeof this._avplay.getState === 'function' ? this._avplay.getState() : 'UNKNOWN';
            if (state === 'READY' || state === 'PLAYING' || state === 'PAUSED') {
                log.debug('seek(): unmuting native subtitles post-seek');
                this._avplay.setSilentSubtitle(false);
            }
        } catch (e) {
            log.warn('seek(): failed to unmute native subtitles:', e);
        }
    }

    /**
     * Seek to position
     * @param {number} positionTicks - Position in ticks
     * @param {Object} [options] - Additional options
     * @param {boolean} [options.suppressWaitingEvent] - Don't emit 'waiting' while buffering this seek
     */
    seek(positionTicks, options = {}) {
        if (!this._avplay || !this._isPrepared || this._isSuspended) return;

        // If a native seek is in flight or a queued seek timer is armed, queue this target
        // to execute once the hardware demuxer completes its current operation. This prevents
        // concurrent seekTo calls which violate Samsung's AVPlay API contract.
        if (this._nativeSeekInFlight || this._seekInProgress || this._queuedSeekTimerId !== null) {
            const targetTicks = positionTicks;
            const targetMs = Math.floor(
                Math.max(0, targetTicks - (this._currentPlayOptions?.transcodingOffsetTicks || 0)) / 10000
            );
            this._queuedSeekPositionMs = targetMs;
            this._queuedSeekPositionTicks = positionTicks;
            this._queuedSeekOptions = options;
            log.debug(`seek(): seek in progress or queued — updated queued target to ${targetMs}ms`);
            return;
        }

        try {
            // Defer initial-load seeks in READY until playback starts (so subtitle cue
            // parser initializes from 0:00). If a queued seek arrives in READY/IDLE,
            // clean up any pending post-seek state and unmute subtitles.
            let avplayState = 'UNKNOWN';
            try { avplayState = this._avplay.getState(); } catch (_) {}
            if (avplayState !== 'PLAYING' && avplayState !== 'PAUSED') {
                const hadPendingOp = this._pendingOpAfterSeek;
                this._pendingOpAfterSeek = null;
                if (hadPendingOp === 'pause') {
                    this._isPlaying = false;
                    this._pendingPause = true;
                } else if (hadPendingOp === 'play') {
                    this._isPlaying = true;
                }

                if (avplayState === 'READY') {
                    this._pendingReadySeekTicks = positionTicks;
                    this._pendingReadySeekOptions = options;
                    this._pendingSeekMs = null;
            this._resumeSeekInFlight = false;
                    log.info(`seek(): AVPlay state is 'READY' — deferred seek to ${positionTicks / 10000}ms until playback starts`);
                } else {
                    log.warn(`seek(): AVPlay state is '${avplayState}' — ignoring seek while not ready`);
                }
                this._restoreSubtitlesAfterSeek();
                if (hadPendingOp) {
                    this.onEvent({ type: 'seeked' });
                }
                return;
            }

            if (options.suppressWaitingEvent) {
                this._suppressWaitingEvent = true;

                if (this._suppressWaitingTimeout) clearTimeout(this._suppressWaitingTimeout);
                this._suppressWaitingTimeout = setTimeout(() => {
                    this._suppressWaitingEvent = false;
                }, 3000);
            }

            let targetTicks = positionTicks;
            if (this._currentPlayOptions?.transcodingOffsetTicks) {
                targetTicks = Math.max(0, positionTicks - this._currentPlayOptions.transcodingOffsetTicks);
            }
            let positionMs = Math.floor(targetTicks / 10000);

            // ── LIVE DVR Range Validation ────────────────────────────────────────
            // For live streams, clamp the seek position to the available DVR range.
            if (this._currentPlayOptions?.mediaSource?.IsLive) {
                try {
                    const liveDuration = this._avplay.getStreamingProperty('GET_LIVE_DURATION');
                    if (liveDuration) {
                        const parts = liveDuration.split('|');
                        const dvrStart = parseInt(parts[0], 10);
                        const dvrEnd = parseInt(parts[1], 10);
                        if (!isNaN(dvrStart) && !isNaN(dvrEnd)) {
                            const clamped = Math.max(dvrStart, Math.min(positionMs, dvrEnd));
                            if (clamped !== positionMs) {
                                log.warn(`seek(): Live DVR clamp ${positionMs}ms → ${clamped}ms (range: ${dvrStart}-${dvrEnd})`);
                                positionMs = clamped;
                            }
                        }
                    }
                } catch (e) {
                    log.debug('seek(): GET_LIVE_DURATION not available, skipping DVR clamp');
                }
            }

            // ── Subtitle Track Change Cooldown Gate ───────────────────────────────
            // Samsung's hardware decoder needs a settling period after
            // setSelectTrack('TEXT') track selection calls complete.
            // If seekTo() is issued during this window the native decoder
            // enters an unrecoverable crash state that requires a full TV restart.
            // We only gate seeks against true track changes (not routine seek muting).
            const SUBTITLE_TRACK_CHANGE_COOLDOWN_MS = 2000;
            const timeSinceTrackChange = Date.now() - (this._lastSubtitleTrackChangeTime || 0);
            if (timeSinceTrackChange < SUBTITLE_TRACK_CHANGE_COOLDOWN_MS) {
                const remainingMs = SUBTITLE_TRACK_CHANGE_COOLDOWN_MS - timeSinceTrackChange;
                log.debug(`seek(): subtitle track change cooldown active (${remainingMs}ms remaining) — deferring seek`);

                // Cancel any previously deferred seek (user may have pressed seek multiple times)
                if (this._deferredSeekTimerId !== null) {
                    clearTimeout(this._deferredSeekTimerId);
                }

                // Store the target and schedule execution after the cooldown expires.
                // NOTE: We deliberately do NOT set this._seekInProgress = true here!
                // Setting _seekInProgress while deferred causes the re-entrant this.seek()
                // call in the timer callback to trigger the 'if (this._seekInProgress)' guard
                // at the top of seek(), queueing into _queuedSeekPositionMs and returning
                // without ever calling _safeSeekTo. Cooldown deferral is already safely gated
                // by (this._deferredSeekTimerId !== null) in both isSeeking and unpause().
                const generation = this._playGeneration;
                this._deferredSeekTicks = positionTicks;
                this._deferredSeekTimerId = setTimeout(() => {
                    this._deferredSeekTimerId = null;
                    const pendingTicks = this._deferredSeekTicks;
                    this._deferredSeekTicks = null;
                    if (generation === this._playGeneration && pendingTicks !== null && this._avplay && this._isPrepared && !this._isSuspended) {
                        log.info(`seek(): executing deferred seek to ${pendingTicks / 10000}ms after subtitle track change cooldown`);
                        this.seek(pendingTicks, options);
                    }
                }, remainingMs + 50); // +50ms safety margin
                return;
            }

            // ========================================================================
            // Post-Seek State Management and Automatic Playback Resume
            // ========================================================================
            const wasPlayingBeforeSeek = this._isTizenPlaying || this._isPlaying;

            // Notify UI that a seek operation has started
            this.onEvent({ type: 'seek' });

            // ────────────────────────────────────────────────────────────────────────
            // NOTE: We intentionally DO NOT emit an optimistic timeupdate here.
            // Emitting timeupdate before the hardware seek completes causes severe UI
            // rubber-banding when oncurrentplaytime or intermediate decoder positions leak.
            // The verified landing position will be emitted in the seek success callback below.
            // ────────────────────────────────────────────────────────────────────────

            // ── Invalidate buffer state for the upcoming seek ────────────────────
            // The seek will reposition the decoder, invalidating whatever data was
            // in the hardware buffer. We must reset _bufferingComplete so that the
            // seek success callback doesn't call play() based on stale state from
            // before the seek. On files that need network refetch after seeking
            // (long jumps, remote HLS), calling play() before the new buffer is
            // filled causes a permanent decoder freeze on some Tizen firmware.
            this._bufferingComplete = false;
            this._hasEmittedPlaying = false;
            this._bufferingCompleteDuringSeek = false;
            this._isNativeBuffering = false;

            // Arm DirectPlay seek verification guard
            this._verifyDirectPlaySeek(positionTicks);

            // ── Cancel the subtitle confirmation timer ───────────────────────────
            // The 4-second re-apply timer calls setSelectTrack() + setSilentSubtitle(),
            // which are illegal during seekTo(). Cancel it proactively so there's
            // zero chance of it firing in a gap between seek callbacks.
            if (this._subtitleConfirmTimerId !== null) {
                clearTimeout(this._subtitleConfirmTimerId);
                this._subtitleConfirmTimerId = null;
                log.debug('seek(): cancelled pending subtitle confirmation timer');
            }

            // ── Mute native subtitles during seek to flush ghost cues ────────────
            // For native subtitles, temporarily mute them during the seek.
            // This forces AVPlay to flush the current cue buffer, preventing 
            // the subtitle that was active before the seek from lingering on-screen.
            const hasActiveNativeSubtitle = this._activeTizenSubtitleIndex !== null && this._activeTizenSubtitleIndex !== -1;
            if (hasActiveNativeSubtitle) {
                try {
                    log.debug('seek(): muting native subtitles to prevent ghost cues');
                    this._avplay.setSilentSubtitle(true);
                    this._mutedSubtitlesForSeek = true;
                    // NOTE: Do NOT touch this._lastSubtitleTrackChangeTime here!
                } catch (e) {
                    log.warn('seek(): failed to mute native subtitles:', e);
                }
            }

            // Immediately clear the DOM subtitle overlay on seek start
            this.onEvent({
                type: 'subtitlechange',
                data: { text: '', duration: 0 }
            });

            // ── Mark seek in progress ────────────────────────────────────────────
            // Set before _safeSeekTo so that onbufferingcomplete (which fires during
            // seek) does not trigger _checkNativePlay → play() while seekTo is still
            // active. Per Samsung docs, no other API may be called between seekTo()
            // and its callback — play() included.
            this._seekInProgress = true;

            // ── Execute seek with callbacks ──────────────────────────────────────
            this._safeSeekTo(
                positionMs,
                (landedMs) => {
                    this._seekInProgress = false;

                    /*
                     * ================================================================
                     * CONSECUTIVE QUEUED SEEK EXECUTION (ASYNC SCHEDULING)
                     * ================================================================
                     * If another seek arrived while this hardware seek was in flight
                     * (e.g. user pressed next/previous chapter repeatedly in rapid succession),
                     * schedule the queued target after a brief settling delay (50ms).
                     *
                     * CRITICAL PIPELINE STABILITY RULES:
                     * 1. We MUST NOT call this.seek() synchronously inside the native seekTo callback!
                     *    Calling seekTo() from inside the completion callback is re-entrant into the
                     *    native player's C++ thread and causes PLAYER_ERROR_INVALID_OPERATION or crashes.
                     * 2. We MUST NOT emit 'seeked' or resume playback (_checkNativePlay) here,
                     *    as that would signal intermediate playback transitions before the final target.
                     * 3. A 50ms asynchronous breather allows the native demuxer to finish unwinding
                     *    its callback and settle before the next seekTo() call is dispatched.
                     * ================================================================
                     */
                    if (this._scheduleQueuedSeekIfPending()) return;

                    // ─────────────────────────────────────────────────────────────────
                    // Post-Seek Time Anchor & Demuxer Landed Confirmation:
                    // When seeking in AVPlay (especially with HLS streams where audio is
                    // transcoded and video is direct-streamed), AVPlay lands on the
                    // nearest GOP keyframe represented by landedMs.
                    //
                    // Using landedMs ensures SubtitleManager and the UI timeline align
                    // precisely with the actual demuxed hardware presentation PTS,
                    // preventing subtitles from jumping 1–5s ahead of the video stream.
                    // Fall back to requested positionMs only if landedMs is invalid.
                    // ─────────────────────────────────────────────────────────────────
                    const actualMs = (typeof landedMs === 'number' && !isNaN(landedMs) && landedMs >= 0)
                        ? landedMs
                        : positionMs;
                    const targetSec = actualMs / 1000;
                    this._currentTimeSec = targetSec;
                    this._lastTimeUpdateTicks = Math.floor(targetSec * 10000000);

                    // Dispatch seeked event to unlock orchestrator seeking guards
                    this.onEvent({ type: 'seeked' });
                    this.onEvent({ type: 'timeupdate', data: { time: targetSec } });

                    // If the seek did not trigger native buffering (e.g. seeking within
                    // cached/buffered range), onbufferingstart was never called.
                    // In this case, we can safely mark buffering as complete immediately.
                    if (!this._isNativeBuffering) {
                        log.debug('seek(): target position is within cached range (no buffering triggered)');
                        this._bufferingComplete = true;
                    }

                    // If onbufferingcomplete fired while the seek was in progress,
                    // it was suppressed (couldn't call _checkNativePlay). Restore
                    // _bufferingComplete now so the gate in _checkNativePlay passes.
                    if (this._bufferingCompleteDuringSeek) {
                        this._bufferingComplete = true;
                        this._bufferingCompleteDuringSeek = false;
                    }

                    // ── Post-Seek Buffer Fallback ─────────────────────────────────
                    // If onbufferingstart fired during the seek but onbufferingcomplete
                    // never arrived, _bufferingComplete stays false forever and resume
                    // is permanently blocked. This commonly happens when the seek was
                    // performed while paused — a paused decoder may never reach the
                    // network buffer-full threshold that triggers onbufferingcomplete.
                    // Mirror the initial-buffer fallback: force the gate open after a
                    // short window so playback can resume.
                    if (this._isNativeBuffering) {
                        log.debug('seek(): waiting for native onbufferingcomplete to refill pipeline');
                        if (this._seekBufferTimeoutId !== null) {
                            clearTimeout(this._seekBufferTimeoutId);
                        }
                        this._seekBufferTimeoutId = setTimeout(() => {
                            this._seekBufferTimeoutId = null;
                            if (this._avplay && this._isPrepared && !this._bufferingComplete) {
                                log.warn('seek(): buffering never completed after seek (2500ms timeout) — forcing buffering complete');
                                this._bufferingComplete = true;
                                this._isNativeBuffering = false;
                                this._checkNativePlay();
                            }
                        }, 2500);
                    }

                    // ── Unmute native subtitles post-seek ─────────────────────────
                    this._restoreSubtitlesAfterSeek();

                    // ── Apply pending operation queued during seek ───────────────
                    // If pause() or unpause() was called while the seek was in flight,
                    // apply it now that the seek has completed.
                    const pendingOp = this._pendingOpAfterSeek;
                    this._pendingOpAfterSeek = null;
                    if (pendingOp === 'pause') {
                        this._isPlaying = false;
                        this._isTizenPlaying = false;
                        this._hasEmittedPlaying = false;
                        log.debug('seek(): applied queued pause after seek');
                    } else if (pendingOp === 'play') {
                        this._isPlaying = true;
                        this._isTizenPlaying = false;
                        // _checkNativePlay() self-heals a stale _bufferingComplete
                        // when AVPlay reports a stable state, so no need to gate
                        // on the flag here — the fallback timer covers the READY case.
                        if (this._isPrepared) {
                            this._checkNativePlay();
                        }
                        log.debug('seek(): applied queued play after seek');
                    }

                    // Resume playback now that seek completed successfully.
                    // Only resume normally if no pending op overrode the state.
                    if (!pendingOp && wasPlayingBeforeSeek) {
                        this._isTizenPlaying = false;
                        this._checkNativePlay();
                    }

                    // ── Post-Seek Safety Resume Net ──────────────────────────────
                    // On certain Tizen firmware, seekTo can leave the pipeline stuck
                    // in READY without firing buffering events. This safety timer
                    // re-asserts play() if the native layer hasn't resumed after 250ms.
                    if (wasPlayingBeforeSeek && !pendingOp) {
                        if (this._seekSafetyTimeoutId !== null) {
                            clearTimeout(this._seekSafetyTimeoutId);
                        }
                        this._seekSafetyTimeoutId = setTimeout(() => {
                            this._seekSafetyTimeoutId = null;
                            if (this._avplay && this._isPrepared && this._isPlaying && !this._isTizenPlaying) {
                                log.info('seek(): safety timeout fired, re-asserting native playback after skip/seek');
                                this._bufferingComplete = true;
                                this._checkNativePlay();
                            }
                        }, 250);
                    }
                },
                (e) => {
                    this._seekInProgress = false;
                    this._isNativeBuffering = false;

                    // If a subsequent seek was queued, prioritize executing it over error escalation
                    if (this._scheduleQueuedSeekIfPending()) return;

                    // Restore subtitles if they were muted before this seek failed
                    this._restoreSubtitlesAfterSeek();

                    // Restore buffering state if it completed during the failed seek
                    if (this._bufferingCompleteDuringSeek) {
                        this._bufferingComplete = true;
                        this._bufferingCompleteDuringSeek = false;
                    }

                    // ─────────────────────────────────────────────────────────────────
                    // DirectPlay Transient Seek Error Handling & Guard Retention:
                    // Rapid chapter skips or scrub bursts can trigger transient demuxer
                    // rejections while the native decoder flushes. We intentionally do NOT
                    // immediately emit 'resumeseekfailed' here, as that falsely escalates
                    // temporary skip collisions to a full server Remux restart.
                    // Instead, the authoritative verification watchdog (_verifyDirectPlaySeek)
                    // remains active: if the container is genuinely unseekable (e.g. missing
                    // Cues) and the playhead stays stuck after settling, _runDirectSeekCheck()
                    // will reliably emit 'resumeseekfailed' for Remux fallback.
                    // ─────────────────────────────────────────────────────────────────
                    const isDirectPlay = this._currentPlayOptions?.playMethod === 'DirectPlay';
                    const targetSeconds = positionTicks / 10000000;
                    if (isDirectPlay && targetSeconds >= 5) {
                        log.warn(`TizenAVPlayer: Native seekTo to ${targetSeconds.toFixed(2)}s reported error — keeping verification watchdog active:`, e);
                    }

                    // Apply pending operation on error too
                    const pendingOp = this._pendingOpAfterSeek;
                    this._pendingOpAfterSeek = null;
                    if (pendingOp === 'pause') {
                        this._isPlaying = false;
                        this._isTizenPlaying = false;
                        this._hasEmittedPlaying = false;
                    } else if (pendingOp === 'play') {
                        this._isPlaying = true;
                        this._isTizenPlaying = false;
                        // _checkNativePlay() self-heals a stale _bufferingComplete
                        // when AVPlay reports a stable state, so no need to gate
                        // on the flag here — the fallback timer covers the READY case.
                        if (this._isPrepared) {
                            this._checkNativePlay();
                        }
                    }

                    // Even on error, try to resume playback so the UI isn't stuck.
                    if (!pendingOp && wasPlayingBeforeSeek) {
                        log.warn('seek(): seekTo failed, trying to resume playback:', e);
                        this._isTizenPlaying = false;
                        this._checkNativePlay();
                    }

                    // Arm the safety net as a fallback.
                    if (wasPlayingBeforeSeek && !pendingOp) {
                        if (this._seekSafetyTimeoutId !== null) {
                            clearTimeout(this._seekSafetyTimeoutId);
                        }
                        this._seekSafetyTimeoutId = setTimeout(() => {
                            this._seekSafetyTimeoutId = null;
                            if (this._avplay && this._isPrepared && this._isPlaying && !this._isTizenPlaying) {
                                log.info('seek(): error fallback safety timer fired');
                                this._bufferingComplete = true;
                                this._checkNativePlay();
                            }
                        }, 250);
                    }
                }
            );
        } catch (e) {
            log.error('Seek failed:', e);
        }
    }

    // ========================================================================
    // Volume Control
    // ========================================================================

    /**
     * Set volume
     * @param {number} volume - Volume (0-100)
     */
    setVolume(volume) {
        this._volume = Math.max(0, Math.min(100, volume));

        if (this._avplay && !this._isMuted && !this._isSuspended && !this._nativeSeekInFlight) {
            try {
                if (typeof this._avplay.getState !== 'function' || this._avplay.getState() !== 'NONE') {
                    this._avplay.setVolume(this._volume);
                }
            } catch (e) {
                // Some versions don't support setVolume
            }
        }

        MediaHelper.saveVolume(this._volume / 100);
    }

    /**
     * Get current volume
     * @returns {number} Volume (0-100)
     */
    getVolume() {
        return this._volume;
    }

    /**
     * Toggle mute
     */
    toggleMute() {
        this._isMuted = !this._isMuted;

        if (this._avplay && !this._isSuspended && !this._nativeSeekInFlight) {
            try {
                if (typeof this._avplay.getState !== 'function' || this._avplay.getState() !== 'NONE') {
                    this._avplay.setVolume(this._isMuted ? 0 : this._volume);
                }
            } catch (e) {
                // Ignore
            }
        }
    }

    /**
     * Check if muted
     * @returns {boolean}
     */
    isMuted() {
        return this._isMuted;
    }

    // ========================================================================
    // Track Selection
    // ========================================================================

    /**
     * Set audio stream by backend-visible list index.
     *
     * Converts 0-based listIndex (from JellyfinPlayer._getBackendAudioTrackListIndex)
     * to the corresponding Jellyfin StreamIndex, then uses _findTizenAudioIndex to select
     * the exact Tizen AVPlay native track.
     *
     * @param {number} listIndex - 0-based index into backend-visible audio streams
     */
    setAudioStreamIndex(listIndex) {
        // Validate AVPlay hardware instance availability
        if (!this._avplay) {
            log.error('No avplay instance');
            return;
        }

        // Validate player state
        if (!this._isPrepared) {
            log.error('Player not prepared');
            return;
        }

        try {
            // Retrieve backend-visible Jellyfin audio streams (matching JellyfinPlayer._getBackendAudioTracks)
            const mediaSource = this._currentPlayOptions?.mediaSource;
            const mediaStreams = mediaSource?.MediaStreams || [];
            const isAudioOnly = isAudioOnlyMediaSource(mediaSource);
            const jellyfinAudioStreams = mediaStreams.filter((s) => {
                if (s.Type !== 'Audio') return false;
                const codec = (s.Codec || '').toLowerCase();
                if (codec === 'truehd' && !isTrueHdSupported()) return false;
                if ((codec.includes('dts') || codec === 'dca') && !isDtsSupported()) return false;
                if (
                    (codec === 'flac' || codec === 'alac') &&
                    !(codec === 'flac' && isAudioOnly) &&
                    !PlayerSettings.get('enableFlacInVideo')
                ) {
                    return false;
                }
                return true;
            });

            // Find target stream object at requested listIndex
            const targetStream = jellyfinAudioStreams[listIndex];
            if (!targetStream) {
                log.error('Invalid audio list index:', listIndex, 'max:', jellyfinAudioStreams.length - 1);
                return;
            }

            const streamIndex = targetStream.Index;

            // Per Samsung docs, setSelectTrack('AUDIO', ...) is only valid in PLAYING state for HLS/DASH.
            // If AVPlay is not in PLAYING state or any seek is pending/in-flight, defer execution.
            let avplayState = 'UNKNOWN';
            try { avplayState = this._avplay.getState(); } catch (_) { }
            if (this._hasPendingSeek() || this._isSuspended || avplayState !== 'PLAYING') {
                log.debug(`Audio track Stream ${streamIndex} (list index ${listIndex}) deferred — pendingSeek=${this._hasPendingSeek()}, state='${avplayState}'`);
                this._pendingAudioIndex = streamIndex;
                this._currentAudioStreamIndex = listIndex;
                const deferredTizenIndex = this._findTizenAudioIndex(streamIndex);
                if (deferredTizenIndex !== null) {
                    this._activeTizenAudioIndex = deferredTizenIndex;
                }
                return;
            }

            // Map Jellyfin StreamIndex to native Tizen AVPlay track index
            const tizenAudioIndex = this._findTizenAudioIndex(streamIndex);
            if (tizenAudioIndex !== null) {
                this._avplay.setSelectTrack('AUDIO', tizenAudioIndex);
                this._currentAudioStreamIndex = listIndex;
                this._activeTizenAudioIndex = tizenAudioIndex;
                log.info(`TizenAVPlayer: Selected AUDIO list index ${listIndex} (Stream ${streamIndex}) → native Tizen index ${tizenAudioIndex}`);
            } else {
                log.warn(`TizenAVPlayer: Could not find Tizen audio track for list index ${listIndex} (Stream ${streamIndex})`);
            }
        } catch (e) {
            log.error('Set audio track failed:', e);
        }
    }

    /**
     * Set subtitle stream index
     * @param {number} index - Subtitle stream index (-1 to disable)
     */
    setSubtitleStreamIndex(index) {
        if (!this._avplay) return;

        // If not DirectPlay, AVPlay Native player has no embedded subtitles to switch to.
        // The SubtitleManager handles external/burn-in logic.
        if (this._currentPlayOptions && this._currentPlayOptions.playMethod !== 'DirectPlay') {
            this._currentSubtitleStreamIndex = index;
            return Promise.resolve();
        }

        // Per Samsung docs, setSilentSubtitle and setSelectTrack('TEXT', ...) are only
        // valid in PLAYING or PAUSED state for HLS. If the AVPlay session hasn't started
        // yet (state = NONE/IDLE/READY), is suspended, or any seek is pending, defer via _pendingSubtitleIndex.
        let initState = 'UNKNOWN';
        try { initState = this._avplay.getState(); } catch (_) { }
        if (this._hasPendingSeek() || this._isSuspended || (initState !== 'PLAYING' && initState !== 'PAUSED')) {
            log.debug(`setSubtitleStreamIndex deferred — pendingSeek=${this._hasPendingSeek()}, state='${initState}'`);
            this._pendingSubtitleIndex = index;
            this._currentSubtitleStreamIndex = index;
            this._delayedSubtitleIndex = index;
            return;
        }

        // ================================================================
        // Conditional pause/resume for old Tizen firmware.
        //
        // Samsung docs confirm setSelectTrack('TEXT') can be called directly
        // in the PLAYING state on Tizen 4.0+ (2018+).  However, on Tizen 2.4
        // and 3.0 (2015–2017 TVs), the decoder sometimes doesn't refresh the
        // active cue without a brief pause/resume cycle.
        //
        // On Tizen 4.0+ we skip the pause entirely to avoid an audible audio
        // hitch that the cycle causes.  The setSilentSubtitle toggle already
        // handles cue refresh on modern firmware.
        //
        // Note: Our config.xml requires Tizen 4.0+, so the < 4.0 path only
        // activates if someone sideloads onto an older TV.
        // ================================================================
        const needsPauseForSubSwitch = getTizenVersion() < 4;
        let wasPlaying = false;

        if (needsPauseForSubSwitch) {
            try {
                wasPlaying = this._isPlaying && this._avplay.getState() === 'PLAYING';
                if (wasPlaying) {
                    try {
                        this._avplay.pause();
                    } catch (e) {
                        log.warn('Pause for subtitle switch failed:', e);
                        wasPlaying = false;
                    }
                }
            } catch (stateErr) {
                log.warn('Could not verify playing state for subtitle switch:', stateErr);
                wasPlaying = false;
            }
        }

        try {
            if (index < 0) {
                // -1 = disable subtitles
                this._avplay.setSilentSubtitle(true);
                this._lastSubtitleTrackChangeTime = Date.now();
                this._currentSubtitleStreamIndex = index;
                this._activeTizenSubtitleIndex = -1;
            } else {
                const playability = this._getSubtitlePlayability(index);

                if (playability === 'EXTERNAL') {
                    // External subtitles handled via HTML, disable native.
                    this._avplay.setSilentSubtitle(true);
                    this._lastSubtitleTrackChangeTime = Date.now();
                    this._currentSubtitleStreamIndex = index;
                    this._activeTizenSubtitleIndex = -1;
                    return;
                } else if (playability === 'INTERNAL_BITMAP') {
                    // Unsupported natively. Fast-fail to trigger fallback.
                    this._avplay.setSilentSubtitle(true);
                    this._lastSubtitleTrackChangeTime = Date.now();
                    this._currentSubtitleStreamIndex = index;
                    this._activeTizenSubtitleIndex = -1;
                    this.onEvent({
                        type: 'subtitlefallback',
                        data: { index: index }
                    });
                    return;
                }

                /*
                 * IMPORTANT: `index` here is a Jellyfin stream index (e.g. 3, 5, 7),
                 * NOT a 0-based Tizen array position. Using it directly as textTracks[index]
                 * would select the completely wrong track.
                 *
                 * We must map it via _findTizenSubtitleIndex(), which finds the N-th
                 * embedded subtitle in the Jellyfin MediaStreams list and maps that
                 * to the corresponding Tizen TEXT track by position.
                 */
                const tizenSubIndex = this._findTizenSubtitleIndex(index);
                if (tizenSubIndex !== null) {
                    let avplayState = 'UNKNOWN';
                    try { avplayState = this._avplay.getState(); } catch (e) { }

                    // Per Samsung docs, setSelectTrack('TEXT', ...) is valid in PLAYING
                    // and PAUSED for HLS. Defer if in READY/IDLE/NONE.
                    if (!needsPauseForSubSwitch && avplayState !== 'PLAYING' && avplayState !== 'PAUSED') {
                        this._pendingSubtitleIndex = index;
                        this._currentSubtitleStreamIndex = index;
                        log.debug(`setSubtitleStreamIndex: Player state is ${avplayState}. Deferring TEXT track ${tizenSubIndex}.`);
                        return;
                    }

                    this._avplay.setSelectTrack('TEXT', tizenSubIndex);
                    this._avplay.setSilentSubtitle(true);
                    this._avplay.setSilentSubtitle(false);
                    this._lastSubtitleTrackChangeTime = Date.now();
                    this._currentSubtitleStreamIndex = index;
                    this._activeTizenSubtitleIndex = tizenSubIndex;
                    this._pendingSubtitleIndex = null;
                    log.debug(`setSubtitleStreamIndex: Jellyfin ${index} → Tizen TEXT ${tizenSubIndex}`);
                } else {
                    log.warn(`setSubtitleStreamIndex: Could not map Jellyfin index ${index} to Tizen TEXT track`);
                    throw new Error('OUT_OF_BOUNDS_TIZEN_LIMIT');
                }
            }
        } catch (e) {
            // OUT_OF_BOUNDS_TIZEN_LIMIT is a handled fallback, not a crash — use WARN, not ERROR
            if (e && e.message === 'OUT_OF_BOUNDS_TIZEN_LIMIT') {
                log.warn('Subtitle track exceeds Tizen 30-track limit, requesting external text fallback');
            } else {
                log.error('Failed to set subtitle track:', e);
            }
            throw e; // Re-throw so JellyfinPlayer can catch limits and fallback!
        } finally {
            // Guarantee playback resumes on Tizen < 4 even on early returns or thrown errors,
            // unless the user explicitly paused while the switch was running.
            if (needsPauseForSubSwitch && wasPlaying && this._isPlaying && this._avplay && !this._isSuspended && !this._nativeSeekInFlight) {
                try {
                    const postSwitchState = this._avplay.getState();
                    if (postSwitchState === 'PAUSED' || postSwitchState === 'READY') {
                        this._avplay.play();
                    }
                } catch (e) {
                    log.warn('Resume after subtitle switch failed:', e);
                }
            }
        }
    }

    /**
     * Signal to the UI that subtitle styles should be refreshed.
     * Called by settings menu when style preferences change.
     */
    refreshSubtitles() {
        this.onEvent({ type: 'refreshsubtitles' });
    }

    /**
     * Set subtitle offset using Tizen's native AVPlay API.
     * Positive values delay subtitles, negative values advance them.
     * @param {number} seconds - Offset in seconds
     */
    setSubtitleOffset(seconds) {
        this._subtitleOffset = seconds;
        this._applySubtitlePosition();
    }

    /**
     * Apply the current subtitle offset to AVPlay.
     * Uses webapis.avplay.setSubtitlePosition(ms) which accepts
     * positive (delay) and negative (advance) millisecond values.
     * Only callable in PLAYING or PAUSED states.
     * @private
     */
    _applySubtitlePosition() {
        if (!this._avplay || !this._isPrepared || this._isSuspended || this._nativeSeekInFlight) return;

        // Per Samsung docs, setSubtitlePosition() is only valid in PLAYING or PAUSED.
        let guardState = 'UNKNOWN';
        try { guardState = this._avplay.getState(); } catch (_) { }
        if (guardState !== 'PLAYING' && guardState !== 'PAUSED') {
            log.debug(`Subtitle offset deferred — AVPlay state is '${guardState}', not PLAYING/PAUSED`);
            return;
        }

        try {
            const offsetMs = Math.round(this._subtitleOffset * 1000);
            this._avplay.setSubtitlePosition(offsetMs);
            log.debug(`Subtitle offset applied: ${this._subtitleOffset}s (${offsetMs}ms)`);
        } catch (e) {
            log.warn('Failed to apply subtitle offset:', e);
        }
    }

    /**
     * Get current time in seconds
     * @returns {number}
     */
    async _pollHlsPlaylist(url) {
        if (!url || !url.includes('.m3u8')) return;

        const maxRetries = 30; // 15 seconds total (500ms * 30)
        const delayMs = 500;

        log.info(`[HLS Polling] Waiting for playlist generation: ${url}`);

        for (let i = 0; i < maxRetries; i++) {
            // Stop polling if the player was destroyed or playback was cancelled
            if (!this._isPlaying) {
                log.info('[HLS Polling] Playback cancelled during polling.');
                return;
            }

            try {
                const response = await fetch(url, { method: 'GET' });
                if (response.ok) {
                    const text = await response.text();
                    if (text && text.includes('#EXTM3U')) {
                        log.info(`[HLS Polling] Playlist ready after ${i * delayMs}ms.`);
                        return; // Playlist is ready!
                    }
                }
            } catch (e) {
                // Ignore fetch errors (server might still be refusing connections or 404ing)
            }

            await new Promise(resolve => setTimeout(resolve, delayMs));
        }

        log.warn(`[HLS Polling] Timed out waiting for playlist after ${maxRetries * delayMs}ms. Proceeding anyway.`);
    }

    // ========================================================================
    // State Getters
    // ========================================================================

    /**
     * Get current time in seconds
     * @returns {number}
     */
    /**
     * Emit 'playing' event and update internal state
     * @private
     */
    _emitPlaying() {
        if (!this._hasEmittedPlaying) {
            this._hasEmittedPlaying = true;
            this.onEvent({ type: 'playing' });
        }
    }

    /**
     * Get the current playing URL
     * @returns {string|null}
     */
    getCurrentUrl() {
        return this._currentSrc;
    }

    /**
     * Suspend AVPlay playback and save decoder state.
     * Called when the app transitions into the background.
     * Samsung's hardware media engine preserves stream parameters in memory
     * so it can be resumed via restore() / restoreAsync().
     *
     * @param {boolean} [wasPlaying] - Explicit flag indicating if video was actively playing
     *                                 before the UI initiated its background pause sequence.
     * @returns {boolean} True if suspend was accepted by AVPlay
     */
    suspend(wasPlaying) {
        if (!this._avplay || !this._isPrepared) return false;
        if (this._nativeSeekInFlight) {
            log.warn('[AVPlay] suspend(): native seekTo in flight — cannot suspend during active seek');
            return false;
        }

        try {
            const state = this._avplay.getState();
            if (state === 'NONE' || state === 'IDLE') return false;

            // Cancel pending timers and seek state before suspending so no background
            // callbacks fire against a suspended decoder.
            this._clearAllTimers();
            this._seekInProgress = false;
            this._queuedSeekPositionMs = null;
            this._queuedSeekPositionTicks = null;
            this._queuedSeekOptions = null;
            this._deferredSeekTicks = null;
            this._pendingOpAfterSeek = null;

            // Cache current stream URL and current playback position in milliseconds
            this._suspendedUrl = this._currentSrc;
            this._suspendedPositionMs = Math.floor(this.getCurrentTime() * 1000);

            // If caller provides explicit wasPlaying state, trust it.
            // This prevents UI pause() calls from clobbering the user's true playback state
            // right before suspend() is executed.
            if (typeof wasPlaying === 'boolean') {
                this._wasPlayingBeforeSuspend = wasPlaying;
            } else {
                this._wasPlayingBeforeSuspend = state === 'PLAYING' || this._isPlaying || this._isTizenPlaying;
            }

            log.info(`[AVPlay] suspend(): state='${state}', pos=${this._suspendedPositionMs}ms, wasPlaying=${this._wasPlayingBeforeSuspend}`);

            // Invoke native hardware suspend
            this._avplay.suspend();
            this._isSuspended = true;
            this._isTizenPlaying = false;
            return true;
        } catch (e) {
            log.warn('[AVPlay] suspend() failed:', e.message || e);
            this._isSuspended = false;
            return false;
        }
    }

    /**
     * Get saved position in milliseconds from last suspend call
     * @returns {number}
     */
    getSuspendedPositionMs() {
        return this._suspendedPositionMs || 0;
    }

    /**
     * Restore AVPlay playback from a suspended state.
     * Called when the app returns to foreground. Re-engages the hardware video
     * surface and decoder pipeline.
     *
     * @param {string} [url] - The URL to restore (defaults to saved _suspendedUrl)
     * @param {number} [positionMs] - Position in milliseconds to restore to (0 = position before suspend)
     * @returns {Promise<{success: boolean, wasPlaying: boolean}>}
     */
    async restore(url, positionMs) {
        if (!this._avplay) return { success: false, wasPlaying: false };

        const wasPlaying = this._wasPlayingBeforeSuspend;
        const targetUrl = url || this._suspendedUrl || this._currentSrc;
        const targetPos = (typeof positionMs === 'number' && positionMs > 0)
            ? positionMs
            : (this._suspendedPositionMs || 0);

        try {
            if (typeof this._avplay.restoreAsync === 'function') {
                return await new Promise((resolve) => {
                    try {
                        let beforeState = 'UNKNOWN';
                        try { beforeState = this._avplay.getState(); } catch (_) {}
                        log.info(`[AVPlay] restoreAsync(): beforeState='${beforeState}', url='${targetUrl}', pos=${targetPos}ms, wasPlaying=${wasPlaying}`);

                        // ─────────────────────────────────────────────────────────────
                        // bPrepare parameter: FALSE is CRITICAL here!
                        // Setting bPrepare = false tells AVPlay to automatically restore
                        // the previous playback state and immediately re-engage the hardware
                        // video plane so the decoded picture actually appears on screen.
                        // Setting bPrepare = true leaves AVPlay in READY state with a black screen!
                        // ─────────────────────────────────────────────────────────────
                        this._avplay.restoreAsync(
                            targetUrl,
                            targetPos,
                            false,
                            () => {
                                this._isSuspended = false;
                                this._wasPlayingBeforeSuspend = false;
                                this._isPrepared = true;
                                this._bufferingComplete = true;
                                this._currentSrc = targetUrl;

                                let afterState = 'UNKNOWN';
                                try { afterState = this._avplay.getState(); } catch (_) {}

                                if (wasPlaying) {
                                    this._isPlaying = true;
                                    this._isTizenPlaying = afterState === 'PLAYING';
                                }

                                log.info(`[AVPlay] restoreAsync SUCCESS: state='${afterState}', restored playback`);
                                resolve({ success: true, wasPlaying });
                            },
                            (err) => {
                                this._isSuspended = false;
                                this._wasPlayingBeforeSuspend = false;
                                log.warn('[AVPlay] restoreAsync FAILED callback:', err);
                                resolve({ success: false, wasPlaying: false });
                            }
                        );
                    } catch (e) {
                        this._isSuspended = false;
                        this._wasPlayingBeforeSuspend = false;
                        log.warn('[AVPlay] restoreAsync threw:', e.message || e);
                        resolve({ success: false, wasPlaying: false });
                    }
                });
            }

            log.info(`[AVPlay] restore() synchronous: url='${targetUrl}', pos=${targetPos}ms, wasPlaying=${wasPlaying}`);
            this._avplay.restore(targetUrl, targetPos, false);
            this._isSuspended = false;
            this._wasPlayingBeforeSuspend = false;
            this._isPrepared = true;
            this._bufferingComplete = true;
            if (wasPlaying) {
                this._isPlaying = true;
                this._isTizenPlaying = true;
            }
            this._currentSrc = targetUrl;
            log.info('[AVPlay] restore() synchronous SUCCESS');
            return { success: true, wasPlaying };
        } catch (e) {
            this._isSuspended = false;
            this._wasPlayingBeforeSuspend = false;
            log.warn('AVPlay restore failed:', e.message || e);
            return { success: false, wasPlaying: false };
        }
    }

    /**
     * Check if the player is currently in a suspended state
     * @returns {boolean}
     */
    isSuspended() {
        return this._isSuspended;
    }

    getCurrentTime() {
        if (!this._avplay || !this._isPrepared) return 0;

        // Avoid calling avplay.getCurrentTime() while suspended or while a native
        // seekTo() is in flight (returns cached presentation timestamp instead).
        if (this._isSuspended || this._nativeSeekInFlight) {
            return this._currentTimeSec || 0;
        }

        // ─────────────────────────────────────────────────────────────────────
        // Presentation Clock Precedence:
        // If actively playing natively and we have a valid presentation timestamp from
        // oncurrentplaytime or seek completion, prefer it over polling
        // webapis.avplay.getCurrentTime(). This avoids synchronous WebIDL bridge
        // latency and prevents reading demuxer buffer lag.
        // ─────────────────────────────────────────────────────────────────────
        if (this._isTizenPlaying && this._currentTimeSec > 0) {
            return this._currentTimeSec;
        }

        try {
            const timeMs = Number(this._avplay.getCurrentTime());
            if (isNaN(timeMs)) return this._currentTimeSec || 0;

            return timeMs / 1000;
        } catch (e) {
            return this._currentTimeSec || 0;
        }
    }

    /**
     * Get start position in ticks
     * @returns {number}
     */
    getStartPositionTicks() {
        return this._currentPlayOptions?.playerStartPositionTicks || 0;
    }

    /**
     * Get duration in seconds
     * @returns {number}
     */
    getDuration() {
        return this._duration / 1000;
    }

    /**
     * Check if paused
     * @returns {boolean}
     */
    isPaused() {
        if (!this._avplay) return true;
        if (this._isSuspended || this._nativeSeekInFlight) return !this._isPlaying;

        try {
            const state = this._avplay.getState();
            // In Tizen AVPlay, state can be NONE, IDLE, READY, PLAYING, PAUSED
            // If it's not PLAYING, we consider it logically paused for UI tracking
            return state !== 'PLAYING';
        } catch (e) {
            return !this._isPlaying;
        }
    }

    /**
     * Check if seeking is currently active, queued, or deferred
     * @returns {boolean} True if seek operation, queued seek, or cooldown deferral is active
     */
    // AVPlay can enter buffering loops if playback is disturbed just after its first frame.
    get canSeekImmediately() {
        return Boolean(this._isPrepared && this._playbackStabilized && !this._isSuspended);
    }

    get isSeeking() {
        return Boolean(
            this._nativeSeekInFlight ||
            this._seekInProgress ||
            this._deferredSeekTimerId !== null ||
            this._queuedSeekPositionMs !== null ||
            this._queuedSeekTimerId !== null ||
            this._readySeekRetryTimerId !== null
        );
    }

    // ========================================================================
    // Fullscreen (Tizen TVs are always fullscreen)
    // ========================================================================

    /**
     * Toggle fullscreen (no-op on Tizen TV)
     */
    toggleFullscreen() {
        // Tizen TV apps are always fullscreen
    }

    /**
     * Check if in fullscreen
     * @returns {boolean}
     */
    isFullscreen() {
        return true; // Always fullscreen on TV
    }

    // ========================================================================
    // Cleanup
    // ========================================================================

    /**
     * Destroy the player
     */
    destroy() {
        this._playGeneration++;
        this._stopPositionTracking();
        this._isSuspended = false;
        this._suspendedUrl = null;
        this._suspendedPositionMs = 0;
        this._wasPlayingBeforeSuspend = false;

        // Cancel all pending timeouts and reset seek locks before touching AVPlay
        this._clearAllTimers();
        this._seekInProgress = false;
        this._nativeSeekInFlight = false;
        this._mutedSubtitlesForSeek = false;
        this._pendingReadySeekTicks = null;
        this._pendingReadySeekOptions = null;
        this._resumeSeekInFlight = false;
        this._activeSeekToken++;

        // ---------------------------------------------------------------------
        // Cleanly sequence native decoder release
        // ---------------------------------------------------------------------
        if (this._avplay) {
            // 1. Release listener before stop/close so VRAM references are freed
            try {
                if (typeof this._avplay.setListener === 'function') {
                    this._avplay.setListener(null);
                }
            } catch (_) {
                // Ignore listener cleanup errors during destroy
            }

            // 2. Halt media pipeline if actively playing, paused, or prepared
            try {
                const state = typeof this._avplay.getState === 'function' ? this._avplay.getState() : 'NONE';
                if (state !== 'NONE' && state !== 'IDLE' && typeof this._avplay.stop === 'function') {
                    this._avplay.stop();
                }
            } catch (_) {
                // Ignore stop errors during destroy
            }

            // 3. Reset hardware display rect to zero so WAM disengages video plane
            try {
                if (typeof this._avplay.setDisplayRect === 'function') {
                    this._avplay.setDisplayRect(0, 0, 0, 0);
                }
            } catch (_) {
                // Ignore display rect errors during destroy
            }

            // 4. Force native close to return hardware state machine to NONE
            try {
                if (typeof this._avplay.close === 'function') {
                    this._avplay.close();
                }
            } catch (_) {
                // Ignore close errors during destroy
            }
        }

        // Unmount hardware plane host and trigger WAM compositor reset
        this._removeAvPlayerObject();
        this._avplay = null;
        this._currentSrc = null;
        this._currentPlayOptions = null;
    }

    /**
     * Get current audio stream index
     * @returns {number|null}
     */
    getCurrentAudioStreamIndex() {
        return this._currentAudioStreamIndex;
    }

    /**
     * Get active native Tizen AUDIO track index
     * @returns {number|null}
     */
    getActiveTizenAudioIndex() {
        return this._activeTizenAudioIndex;
    }

    /**
     * Get current subtitle stream index
     * @returns {number|null}
     */
    getCurrentSubtitleStreamIndex() {
        return this._currentSubtitleStreamIndex;
    }
}
