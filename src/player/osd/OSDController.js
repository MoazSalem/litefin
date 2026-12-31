import Component from '../../core/Component.js';
import { logger } from '../../utils/Logger.js';
import { PlayerSettings } from '../../utils/PlayerSettings.js';
import { storage } from '../../utils/StorageService.js';
import { playQueue } from '../../core/PlayQueue.js';
import { i18n } from '../../utils/i18n.js';
import { api } from '../../api/index.js';
import { osdIcons } from '../../utils/Icons.js';
import { TrickplayManager } from './TrickplayManager.js';
import { platformInfo } from '../../utils/PlatformInfo.js';
import { desktopAdapter } from '../../desktop/DesktopAdapter.js';
import { webAdapter } from '../../web/WebAdapter.js';
import { timeManager } from '../../utils/TimeManager.js';
import MediaHelper from '../core/MediaHelper.js';

import TrackMenu from './TrackMenu.js';
import SettingsMenu from './SettingsMenu.js';
import SubtitleOffset from './SubtitleOffset.js';
import SubtitleQuickSettings from './SubtitleQuickSettings.js';
import PlaybackInfo from './PlaybackInfo.js';
import AspectRatioMenu from './AspectRatioMenu.js';
import PlaybackSpeedMenu from './PlaybackSpeedMenu.js';
import QualityMenu from './QualityMenu.js';
import PlaybackModeMenu from './PlaybackModeMenu.js';
import RepeatModeMenu from './RepeatModeMenu.js';
import UpNextDialog from './UpNextDialog.js';
import ChaptersModal from './ChaptersModal.js';
import QueueModal from './QueueModal.js';
import LyricsModal from './LyricsModal.js';
import DescriptionModal from './DescriptionModal.js';
import SyncPlayNotification from './SyncPlayNotification.js';
import ConfirmExitModal from './ConfirmExitModal.js';
import ResumeProfilesMenu from './ResumeProfilesMenu.js';
import PlayerMediaInfoModal from './PlayerMediaInfoModal.js';
import SubtitleDownloadModal from './SubtitleDownloadModal.js';
import { customHeaders } from '../../utils/CustomHeaders.js';

import '../../styles/description-modal.css';

const log = logger.create('OSDController');
const SEEK_HOLD_IDLE_MS = 300;
const SEEK_HOLD_MAX_TICK_MS = 200;
const SEEK_BURST_WINDOW_MS = 500;
const SEEK_REPEAT_DELAY_MS = 200;
const TIZEN_SEEK_REPEAT_DELAY_MS = 300;
const TIZEN_STARTUP_SEEK_DELAY_MS = 800;

/**
 * Parses a 6-digit hex color string into RGB channel values.
 * Falls back to dark grey (169, 169, 169) if the input is invalid.
 * @param {string} hex Hex color string (e.g. '#a9a9a9')
 * @returns {{ r: number, g: number, b: number }}
 */
function parseHexRgb(hex) {
    if (typeof hex === 'string') {
        const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
        if (match) {
            const intVal = parseInt(match[1], 16);
            return {
                r: (intVal >> 16) & 255,
                g: (intVal >> 8) & 255,
                b: intVal & 255
            };
        }
    }
    return { r: 169, g: 169, b: 169 };
}

/**
 * Applies computed HDR OSD CSS custom properties onto a target element.
 * @param {HTMLElement} el Target element (.player-osd or document.body)
 * @param {number} r Red channel (0-255)
 * @param {number} g Green channel (0-255)
 * @param {number} b Blue channel (0-255)
 * @param {boolean} isDovi Whether Dolby Vision alpha steps should be used
 */
function applyHdrThemeVars(el, r, g, b, isDovi) {
    if (!el?.style) return;
    el.style.setProperty('--hdr-dimmed-color', `rgb(${r}, ${g}, ${b})`);
    el.style.setProperty('--hdr-dimmed-border', `rgba(${r}, ${g}, ${b}, ${isDovi ? 0.25 : 0.18})`);
    el.style.setProperty('--hdr-dimmed-badge-bg', `rgba(${r}, ${g}, ${b}, ${isDovi ? 0.14 : 0.1})`);
    el.style.setProperty('--hdr-dimmed-badge-border', `rgba(${r}, ${g}, ${b}, ${isDovi ? 0.35 : 0.3})`);
    el.style.setProperty('--hdr-dimmed-ring-bg', `rgba(${r}, ${g}, ${b}, ${isDovi ? 0.25 : 0.2})`);
    el.style.setProperty('--hdr-dimmed-slider-bg', `rgba(${r}, ${g}, ${b}, ${isDovi ? 0.32 : 0.3})`);
}

/**
 * Removes inline HDR OSD CSS custom properties from a target element.
 * @param {HTMLElement} el Target element (.player-osd or document.body)
 */
function clearHdrThemeVars(el) {
    if (!el?.style) return;
    el.style.removeProperty('--hdr-dimmed-color');
    el.style.removeProperty('--hdr-dimmed-border');
    el.style.removeProperty('--hdr-dimmed-badge-bg');
    el.style.removeProperty('--hdr-dimmed-badge-border');
    el.style.removeProperty('--hdr-dimmed-ring-bg');
    el.style.removeProperty('--hdr-dimmed-slider-bg');
}

/**
 * OSDController
 * 
 * Manages the On-Screen Display (OSD) for the video player.
 * It handles:
 * - OSD visibility and timeout (auto-hide).
 * - Focus management between the Header, Main Controls, and Seekbar.
 * - Integration with sub-menus (Settings, Track Selection, Playback Info, Subtitle Offset).
 * - Key event delegation to the appropriate active menu or control.
 * - Player state updates (time, progress, play/pause state).
 */
export default class OSDController extends Component {
    constructor(player, options = {}) {
        super(options);
        this._player = player;
        this._api = options.api || api;
        this._playerPage = options.playerPage;
        this._config = {
            autoHideDelay: 3500,
            seekStepBack: 10,
            seekStepForward: 30,
            updateInterval: 500,
            ...options
        };

        /*
         * Audio mode: when playing Music, Audiobooks, or Podcasts the OSD
         * hides subtitle selection and audio-track buttons (video-only features).
         * Everything else — seekbar, play/pause, skip, rewind, settings, etc.
         * — works identically for audio and video.
         */
        this._isAudio = !!(options.isAudio);

        // State
        this._isOsdVisible = false;
        this._activeMenu = null;
        this._autoHideTimer = null;
        this._updateTimer = null;
        this._isDraggingSeekbar = false;

        // Seek Session
        this._seekTargetTicks = null;
        this._seekInitialPos = null;
        this._seekStartTime = null;
        this._seekDebounceTimer = null;
        this._lastAutomaticSeek = null;
        this._seekRequiresConfirmation = false;
        this._seekLastInputTime = null;
        this._seekConfirmTime = null;
        this._seekHoldTimer = null;
        this._seekHeldDirection = null;
        this._seekHoldElapsed = 0;
        this._seekResumePlayback = false;
        this._seekDirection = null;

        // Focus & Track State
        // Row -1: Overlays (persistent widgets)
        // Row 0: Header (Back)
        // Row 1: Controls
        // Row 2: Seekbar
        this._currentFocusRow = 1;
        this._currentFocusIndex = 2; // Default to Play/Pause
        this._trackTransitionLockoutActive = false;

        this._currentAudioIndex = -1;
        this._currentSubtitleIndex = -1;
        this._currentSecondarySubtitleIndex = -1;

        this._cachedOverlayRow = [];
        this._cachedHeaderRow = [];
        this._cachedControlsRow = [];
        this._cachedSeekbar = null;

        /*
         * ====================================================================
         * STEALTH / ANTI-SPOILER OSD STATE
         * ====================================================================
         * Manages state for the minimalist spoiler-free playback mode:
         * - _isHoldingDown: whether the Down button is currently held down.
         * - _downHoldTimer: 4-second timeout to reveal Layer 1 controls.
         * - _downHoldWatchdog: autorepeat idle watchdog for TV hardware.
         * - _stealthHudTimeout: auto-dismiss timer for the transient HUD.
         * ====================================================================
         */
        this._isHoldingDown = false;
        this._downHoldTimer = null;
        this._downHoldWatchdog = null;
        this._stealthHudTimeout = null;
        this._osdStealthHudEl = null;
        this._osdStealthIconEl = null;
        this._osdStealthTextEl = null;
        this._osdHoldIndicatorEl = null;
        this._osdHoldRingProgressEl = null;

        /*
         * Up Next dialog state.
         * _upNextShown: true once the dialog has been triggered for the current
         *   item — prevents re-triggering on every tick while still visible.
         * _upNextHiddenByUser: true when the user pressed "Hide" manually —
         *   prevents re-showing until they seek back past the threshold.
         */
        this._upNextShown = false;
        this._upNextHiddenByUser = false;

        this._boundHandleQueueUpdate = this._handleQueueUpdate.bind(this);
        this._boundHandleSyncPlayNotification = this._handleSyncPlayNotification.bind(this);
        this._boundSyncPlayButtonState = this._syncPlayButtonState.bind(this);

        import('../../core/EventBus.js').then(({ eventBus }) => {
            eventBus.on('playqueue:updated', this._boundHandleQueueUpdate);
            eventBus.on('syncplay:command', this._boundHandleSyncPlayNotification);
            eventBus.on('syncplay:groupupdate', this._boundHandleSyncPlayNotification);
            // Listen to plugin state changes for the button
            eventBus.on('syncplay:enabled', this._boundSyncPlayButtonState);
            eventBus.on('syncplay:disabled', this._boundSyncPlayButtonState);

            // Listen to skip length setting updates to dynamically update button icons
            this._boundUpdateSkipButtonIcons = () => this._updateSkipButtonIcons();
            eventBus.on('pref:skipBackLength', this._boundUpdateSkipButtonIcons);
            eventBus.on('pref:skipForwardLength', this._boundUpdateSkipButtonIcons);
        });

        this._initMenus();

        if (options.item) {
            this._currentItem = options.item;
        }

        // Bindings
        this._onMouseMove = this._onMouseMove.bind(this);

        /*
         * TrickplayManager — handles sprite-sheet thumbnail math for seek previews.
         * Initialised eagerly so it's always available; actual data is loaded
         * lazily in setMetadata() once we have the item and mediaSource.
         */
        this._trickplay = new TrickplayManager();

        /* Cached media source ID set by PlayerPage after playback starts */
        this._currentMediaSourceId = null;

        /*
         * ========================================================================
         * GHOST CLICK LOCKOUT STATE:
         * Tracks whether we are currently in the 350ms lockout protection window
         * right after focus has transitioned back from overlay widgets (Row -1).
         *
         * _trackTransitionLockoutActive is set by updateItem() when the player
         * switches to a new episode/track. It gates the syncTracks() method,
         * ensuring only a genuine track-start event (not a pause/resume) triggers
         * the 1500ms countdown that releases the lockout.
         * ========================================================================
         */
        this._focusRestoreLockout = false;
        this._focusRestoreLockoutTimer = null;
        this._trackTransitionLockoutActive = false;

        /*
         * Timestamp gating mouse/pointer wakeups after explicit HUD dismissals.
         * Used to filter out gyroscopic tremor and synthetic pointer jitter
         * immediately following remote back-button presses.
         */
        this._mouseWakeLockoutUntil = 0;
    }

    _handleQueueUpdate() {
        this._updateNavigationButtons();
        // Redraw active menu if open to show checks
        if (this.repeatModeMenu && this.repeatModeMenu.isVisible) {
            this.repeatModeMenu.render();
        }
    }

    _handleSyncPlayNotification(...args) {
        if (!this.syncPlayNotification) return;

        // EventBus might pass (eventName, data) or just (data) depending on its API
        const data = args.length > 1 ? args[1] : args[0];
        if (!data) return;

        let action = null;
        let primaryStr = '';
        let secondaryStr = 'SyncPlay';
        let duration = 3000;

        if (data.Command) {
            const cmd = data.Command.toLowerCase();
            if (cmd === 'unpause' || cmd === 'play') {
                action = 'play';
                primaryStr = i18n.t('Play');
            } else if (cmd === 'pause') {
                action = 'pause';
                primaryStr = i18n.t('Pause');
            } else if (cmd === 'seek') {
                action = 'seek';
                primaryStr = i18n.t('Seek');
            } else if (cmd === 'stop') {
                action = 'stop';
                primaryStr = i18n.t('Stop');
            }
        } else if (data.Type) {
            if (data.Type === 'StateUpdate' && data.State === 'Waiting' && data.Reason === 'Buffering') {
                action = 'buffering';
                primaryStr = i18n.t('Buffering');
                secondaryStr = i18n.t('SyncPlay Waiting');
                duration = 0; // Keep showing until another action replaces it or we start playing
            } else if (data.Type === 'UserJoined') {
                action = 'join';
                primaryStr = i18n.t('Joined Group');
            } else if (data.Type === 'UserLeft') {
                action = 'leave';
                primaryStr = i18n.t('Left Group');
            } else if (data.Type === 'GroupLeft') {
                action = 'leave';
                primaryStr = i18n.t('Left Group');
                secondaryStr = i18n.t('Disconnected');
            }
        }

        if (action) {
            this.syncPlayNotification.show(action, primaryStr, secondaryStr, duration);
        }
    }

    _syncPlayButtonState() {
        if (!this._osdEl) return;

        import('../../plugins/PluginManager.js').then(({ pluginManager }) => {
            const btn = this._osdEl.querySelector('#osdSyncPlayBtn');
            if (!btn) return;

            const isInstalled = pluginManager.isEnabled('syncplay');

            if (isInstalled) {
                btn.classList.remove('hidden');
                btn.setAttribute('tabindex', '0');

                // Check if actively in a group
                const syncPlayActive = window.__syncPlayManager && window.__syncPlayManager.isEnabled;
                btn.classList.toggle('syncplay-active', syncPlayActive);

                // Update icon content (Filled/Outline variants handled by CSS based on syncplay-active class)
                btn.innerHTML = `
                    <div class="osd-syncplay-icon-wrap">
                        ${osdIcons.group}
                        <span class="osd-syncplay-dot ${syncPlayActive ? 'visible' : ''}" id="osdSyncPlayDot"></span>
                    </div>
                `;
            } else {
                btn.classList.add('hidden');
                btn.setAttribute('tabindex', '-1');
            }

            this._cacheFocusableElements();
        });
    }

    _initMenus() {
        this.audioMenu = new TrackMenu(this, 'audio');
        this.subtitleMenu = new TrackMenu(this, 'subtitle');
        this.settingsMenu = new SettingsMenu(this);
        this.subtitleOffset = new SubtitleOffset(this);
        this.subtitleQuickSettings = new SubtitleQuickSettings(this);
        this.playbackInfo = new PlaybackInfo(this);

        // Player Settings Sub-menus
        this.aspectRatioMenu = new AspectRatioMenu(this);
        this.playbackSpeedMenu = new PlaybackSpeedMenu(this);
        this.qualityMenu = new QualityMenu(this);
        this.playbackModeMenu = new PlaybackModeMenu(this);
        this.repeatModeMenu = new RepeatModeMenu(this);

        // Up Next dialog — persistent overlay card, not modal
        this.upNextDialog = new UpNextDialog(this);

        // Chapters modal — shows all chapters with current chapter highlighted
        this.chaptersModal = new ChaptersModal(this);

        // Queue modal — shows the full play queue with the current item highlighted
        this.queueModal = new QueueModal(this);

        // Lyrics modal — shows scrolling lyrics for audio items
        this.lyricsModal = new LyricsModal(this);

        // Description modal — shows item details and overview
        this.descriptionModal = new DescriptionModal(this);

        // SyncPlay notification overlay
        this.syncPlayNotification = new SyncPlayNotification(this);
        this.resumeProfilesMenu = new ResumeProfilesMenu(this);

        // Confirm exit modal — prompts before exiting playback
        this.confirmExitModal = new ConfirmExitModal(this);

        // Technical media information modal
        this.playerMediaInfoModal = new PlayerMediaInfoModal(this);

        // In-player remote subtitle download modal
        this.subtitleDownloadModal = new SubtitleDownloadModal(this);

        this.menus = [
            this.audioMenu,
            this.subtitleMenu,
            this.settingsMenu,
            this.subtitleOffset,
            this.subtitleQuickSettings,
            this.playbackInfo,
            this.aspectRatioMenu,
            this.playbackSpeedMenu,
            this.qualityMenu,
            this.playbackModeMenu,
            this.repeatModeMenu,
            this.upNextDialog,
            this.chaptersModal,
            this.queueModal,
            this.lyricsModal,
            this.descriptionModal,
            this.syncPlayNotification,
            this.confirmExitModal,
            this.resumeProfilesMenu,
            this.playerMediaInfoModal,
            this.subtitleDownloadModal
        ];
    }

    /**
     * Open the in-player Subtitle Download Modal.
     * Smoothly transitions from TrackMenu to SubtitleDownloadModal without disrupting playback.
     */
    openSubtitleDownloadModal() {
        if (!this.subtitleDownloadModal) {
            this.subtitleDownloadModal = new SubtitleDownloadModal(this);
        }
        if (this.subtitleMenu) {
            this.subtitleMenu.hide();
        }
        this.activeMenu = this.subtitleDownloadModal;
        this.subtitleDownloadModal.open(this._currentItem);
    }

    showResumeProfiles(onSelect) {
        this.activeMenu = this.resumeProfilesMenu;
        this.resumeProfilesMenu.open(onSelect);
        this._cacheFocusableElements();
    }

    // Public API for components
    get player() { return this._player; }
    get api() { return this._api; }

    // Proxy track indices for compatibility with menus
    get currentAudioIndex() { return this._currentAudioIndex; }
    set currentAudioIndex(val) { this._currentAudioIndex = val; }
    get currentSubtitleIndex() { return this._currentSubtitleIndex; }
    set currentSubtitleIndex(val) { this._currentSubtitleIndex = val; }
    get currentSecondarySubtitleIndex() { return this._currentSecondarySubtitleIndex; }
    set currentSecondarySubtitleIndex(val) { this._currentSecondarySubtitleIndex = val; }

    // Lifecycle
    onMounted() {
        this._startUpdates();

        // Sync tracks initially
        this.syncTracks();

        if (this._currentItem) {
            log.info('OSD Mounted - Setting initial metadata for:', this._currentItem.Name);
            this.setMetadata(this._currentItem);
        }

        // Mouse move to show OSD (attached to container)
        if (this._player) {
            this._player.on('mediastreamschange', (e) => this._onMediaStreamsChange(e));

            // Keep play/pause button state synchronized on all playback transitions
            this._player.on('play', () => this.updatePlayPauseButton());
            this._player.on('playing', () => {
                this.updatePlayPauseButton();
                // Ensure track synchronization and transition lockout release fire on playing
                this.syncTracks();
            });
            this._player.on('pause', () => this.updatePlayPauseButton());

            this._player.on('chaptersloaded', () => this._updateChapterButtons());
            this._player.on('seek', (e) => this._onPlayerSeek(e));
            this._player.on('seeked', (e) => this._onPlayerSeeked(e));
            // Also update markers when duration becomes available
            this._player.on('durationchange', () => this._renderChapterMarkers());
            this._player.on('loadedmetadata', () => this._renderChapterMarkers());
        }

        // Initial render attempt
        this._updateChapterButtons();
        this._renderChapterMarkers();

        // Bind keys
        this._bindKeyEvents();

        // Initial cache
        this._cacheFocusableElements();

        // Pin the initial focus index to the actual play/pause button position.
        // The constructor defaults _currentFocusIndex=2 as a static guess, but that
        // drifts whenever buttons are disabled/enabled (prev track, chapter nav, etc.).
        // Resolving it now guarantees showAndFocusPlayPause() lands correctly on startup.
        const initialPlayIdx = this._findActionIndex('togglePlay');
        if (initialPlayIdx !== -1) {
            this._currentFocusRow = 1;
            this._currentFocusIndex = initialPlayIdx;
        }

        // Apply initial HDR theme state
        this.updateHdrTheme();

        // Start hidden
        this.hide();
    }

    onBeforeDestroy() {
        this._clearSeekState(false);
        document.removeEventListener('keyup', this._onSeekKeyUp, true);

        /*
         * Clean up active OSD state from page and container on destruction.
         * Ensures subtitles never get trapped in an elevated state if the player
         * page unloads while OSD controls are visible.
         */
        const pageEl = this._playerPage?.el || document.querySelector('.player-page');
        if (pageEl) {
            pageEl.classList.remove('osd-active');
        }
        const playerContainer = document.getElementById('player-container');
        if (playerContainer) {
            playerContainer.classList.remove('osd-active');
        }

        // Cancel any pending 2-second stealth hold or active transient HUD
        this._cancelDownHold();
        if (this._stealthHudTimeout) {
            clearTimeout(this._stealthHudTimeout);
            this._stealthHudTimeout = null;
        }
        if (this._onStealthKeyUp) {
            document.removeEventListener('keyup', this._onStealthKeyUp, true);
        }

        this._stopUpdates();
        if (this._updateTimer) clearInterval(this._updateTimer);
        if (this._autoHideTimer) clearTimeout(this._autoHideTimer);
        // Remove HDR theme classes and any inline CSS variables from document.body
        document.body.classList.remove('hdr-darker-white', 'dovi-darker-white');
        clearHdrThemeVars(document.body);
        import('../../core/EventBus.js').then(({ eventBus }) => {
            eventBus.off('playqueue:updated', this._boundHandleQueueUpdate);
            if (this._boundSyncPlayButtonState) {
                eventBus.off('syncplay:enabled', this._boundSyncPlayButtonState);
                eventBus.off('syncplay:disabled', this._boundSyncPlayButtonState);
            }
            if (this._boundHandleSyncPlayNotification) {
                eventBus.off('syncplay:command', this._boundHandleSyncPlayNotification);
                eventBus.off('syncplay:groupupdate', this._boundHandleSyncPlayNotification);
            }
            if (this._boundUpdateSkipButtonIcons) {
                eventBus.off('pref:skipBackLength', this._boundUpdateSkipButtonIcons);
                eventBus.off('pref:skipForwardLength', this._boundUpdateSkipButtonIcons);
            }
        });

        this.menus.forEach(menu => menu.hide?.());

        // Cancel any pending focus restore lockout timers and release lock
        if (this._focusRestoreLockoutTimer) {
            clearTimeout(this._focusRestoreLockoutTimer);
            this._focusRestoreLockoutTimer = null;
        }
        this._focusRestoreLockout = false;
        this._trackTransitionLockoutActive = false;

        if (this._seekResumeTimeout) {
            clearTimeout(this._seekResumeTimeout);
            this._seekResumeTimeout = null;
        }
        this._seekPendingResume = false;

        if (this._player) {
            this._player.removeAllListeners('mediastreamschange');
            this._player.removeAllListeners('play');
            this._player.removeAllListeners('playing');
            this._player.removeAllListeners('pause');
            this._player.removeAllListeners('chaptersloaded');
            this._player.removeAllListeners('seek');
            this._player.removeAllListeners('seeked');
            this._player.removeAllListeners('durationchange');
            this._player.removeAllListeners('loadedmetadata');
            this._player.removeAllListeners('volumechange');
        }

        if (this.container) {
            this.container.removeEventListener('mousemove', this._onMouseMove);
        }

        /* Clean up trickplay state to release image references and settings cache */
        this._trickplay.destroy();
    }

    render() {
        // Main OSD structure
        this._osdEl = document.createElement('div');
        this._osdEl.className = 'player-osd'; // Match CSS
        this._osdEl.innerHTML = `
            <div class="osd-main">
                <!-- Header -->
                <div class="osd-header" id="osdHeader">
                    <div class="osd-header-left">
                        <button class="osd-btn osd-back-btn" data-action="exit" aria-label="${i18n.t('ButtonBack')}" tabindex="0">
                            ${osdIcons.arrowBack}
                        </button>
                        <div class="osd-title-wrap">
                            <div class="osd-title-main">
                                <span class="osd-title" id="osdTitle"></span>
                                <img class="osd-title-logo hidden" id="osdLogo" alt="Logo">
                            </div>
                            <span class="osd-title-secondary" id="osdTitleSecondary"></span>
                        </div>
                    </div>
                    <div class="osd-header-right">
                        <span class="osd-clock" id="osdClock"></span>
                    </div>
                </div>

                <!-- Bottom Area -->
                <div class="osd-bottom">
                    <!-- Controls Row (above slider) -->
                    <div class="osd-controls-row">
                        <div class="osd-controls-left">
                            <button class="osd-btn" data-action="previousTrack" tabindex="0" id="osdPrevBtn">${osdIcons.skipPrevious}</button>
                            <button class="osd-btn osd-btn-disabled" data-action="previousChapter" tabindex="-1" id="osdPrevChapterBtn">${osdIcons.chapterPrevious}</button>
                            <button class="osd-btn" data-action="rewind" tabindex="0">${this._getRewindIcon()}</button>
                            <button class="osd-btn osd-btn-play" id="osdPlayPauseBtn" data-action="togglePlay" tabindex="0">${osdIcons.pause}</button>
                            <button class="osd-btn" data-action="fastForward" tabindex="0">${this._getForwardIcon()}</button>
                            <button class="osd-btn osd-btn-disabled" data-action="nextChapter" tabindex="-1" id="osdNextChapterBtn">${osdIcons.chapterNext}</button>
                            <button class="osd-btn" data-action="nextTrack" tabindex="0" id="osdNextBtn">${osdIcons.skipNext}</button>
                        </div>
                        <div class="osd-ends-at" id="osdEndsAt"></div>
                        <!-- Remaining-duration companion shown beside "Ends At" in 'both' time display mode -->
                        <div class="osd-ends-at osd-remaining-companion hidden" id="osdRemainingTime"></div>
                        <div class="osd-spacer"></div>
                        <div class="osd-controls-right">
                            ${PlayerSettings.get('enableScreenLock') ? `
                            <button class="osd-btn" data-action="lock" tabindex="0" id="osdLockBtn" aria-label="Lock Screen">${osdIcons.lock}</button>
                            ` : ''}
                            <button class="osd-btn" data-action="subtitles" tabindex="0">${osdIcons.closedCaption}</button>
                            <button class="osd-btn" data-action="audio" tabindex="0">${osdIcons.audiotrack}</button>
                            <!-- Chapters modal button (hidden initially; revealed when chapters exist) -->
                            <button class="osd-btn osd-btn-disabled" data-action="chapters" id="osdChaptersBtn" tabindex="-1" aria-label="Chapters">${osdIcons.viewList}</button>
                            <!-- Queue modal button (always available) -->
                            <button class="osd-btn" data-action="queue" id="osdQueueBtn" tabindex="0" aria-label="Queue">${osdIcons.queue}</button>
                            <!-- Lyrics modal button -->
                            <button class="osd-btn osd-btn-disabled hidden" data-action="lyrics" id="osdLyricsBtn" tabindex="-1" aria-label="Lyrics">${osdIcons.lyrics}</button>
                            <!-- SyncPlay group management — only the icon; menu opens on click -->
                            <button class="osd-btn" id="osdSyncPlayBtn" data-action="syncplay" tabindex="0" aria-label="SyncPlay">
                                <div class="osd-syncplay-icon-wrap">
                                    ${osdIcons.group}
                                    <span class="osd-syncplay-dot" id="osdSyncPlayDot"></span>
                                </div>
                            </button>
                            <button class="osd-btn" data-action="description" id="osdInfoBtn" tabindex="0" aria-label="Description">${osdIcons.info}</button>
                            <button class="osd-btn" id="osdFavoriteBtn" data-action="favorite" tabindex="0">${osdIcons.favorite}</button>
                            <button class="osd-btn" data-action="settings" tabindex="0">${osdIcons.settings}</button>
                            ${(platformInfo.isDesktop || platformInfo.isWeb) ? `
                            <!-- ====================================================================
                                 Volume and Mute controls (Desktop and Web runtimes)
                                 Positioned alongside secondary actions and fullscreen toggle
                                 ==================================================================== -->
                            <div class="osd-volume-group" id="osdVolumeGroup">
                                <button class="osd-btn" id="osdVolumeBtn" data-action="toggleMute" tabindex="0" aria-label="${i18n.t('Mute') || 'Mute'}" title="${(i18n.t('Mute') || 'Mute') + ' (M)'}">${osdIcons.volumeUp}</button>
                                <div class="osd-volume-slider-container" id="osdVolumeSliderContainer">
                                    <div class="osd-volume-track">
                                        <div class="osd-volume-fill" id="osdVolumeFill"></div>
                                    </div>
                                    <input type="range" class="osd-volume-slider" id="osdVolumeSlider" min="0" max="100" step="1" value="100" tabindex="0" aria-label="${i18n.t('Volume') || 'Volume'}">
                                </div>
                            </div>
                            <!-- Fullscreen presentation toggle button for desktop window manager and web browsers -->
                            <button class="osd-btn" id="osdFullscreenBtn" data-action="toggleFullscreen" tabindex="0" aria-label="${i18n.t('FullScreen') || 'Full Screen'}" title="${(i18n.t('FullScreen') || 'Full Screen') + ' (F)'}">${osdIcons.fullscreen}</button>
                            ` : ''}
                        </div>
                    </div>

                    <!-- Seekbar Container (below controls) -->
                    <div class="osd-slider-row">
                        <span class="osd-time osd-time-current" id="osdCurrentTime">00:00</span>
                        <div class="osd-slider-container">
                            <div class="osd-seek-tooltip" id="osdSeekTooltip">
                                <!-- Trickplay thumbnail (hidden when not available) -->
                                <div class="osd-trickplay-thumb" id="osdTrickplayThumb"></div>
                                <!-- Time / speed indicator text -->
                                <span class="osd-seek-tooltip-text" id="osdSeekTooltipText"></span>
                            </div>
                            <div class="osd-chapter-markers" id="osdChapterMarkers"></div>
                            <div class="osd-slider-track">
                                <div class="osd-slider-fill" id="osdPositionFill"></div>
                            </div>
                            <!-- tabindex=-1: prevents the browser from giving this range input native DOM focus.
                                 On TV hardware, focusing a range input causes OK/Enter to synthesize a click
                                 at clientX=0, which our seek math interprets as 'seek to 0%' and resets playback.
                                 D-pad row focus is tracked internally via _currentFocusRow=2 instead. -->
                            <input type="range" class="osd-slider" id="osdPositionSlider" min="0" max="100" step="0.01" value="0" tabindex="-1">
                        </div>
                        <span class="osd-time osd-time-total" id="osdTotalTime">00:00</span>
                    </div>
                </div>
            </div>
            <div class="osd-overlays"></div>

            <!-- Transient Action HUD (Spoiler-Free, No Shadow, Frosted Glass) -->
            <div class="osd-stealth-hud hidden" id="osdStealthHud">
                <div class="osd-stealth-hud-pill">
                    <div class="osd-stealth-icon-wrap" id="osdStealthIcon"></div>
                    <span class="osd-stealth-text hidden" id="osdStealthText"></span>
                </div>
            </div>

            <!-- 2-Second Hold Down Gesture Indicator -->
            <div class="osd-hold-indicator hidden" id="osdHoldIndicator">
                <svg class="osd-hold-ring" viewBox="0 0 36 36">
                    <circle class="osd-hold-ring-bg" cx="18" cy="18" r="15.5"></circle>
                    <circle class="osd-hold-ring-progress" id="osdHoldRingProgress" cx="18" cy="18" r="15.5"></circle>
                </svg>
                <span class="osd-hold-label" id="osdHoldLabel">${i18n.t('OsdHoldToReveal') || 'Hold Down to reveal controls'}</span>
            </div>
        `;

        // Cache main elements to avoid redundant querySelector calls in the update loop
        this._osdMainEl = this._osdEl.querySelector('.osd-main');
        this._osdCurrentTimeEl = this._osdEl.querySelector('#osdCurrentTime');
        this._osdTotalTimeEl = this._osdEl.querySelector('#osdTotalTime');
        this._osdPositionFillEl = this._osdEl.querySelector('#osdPositionFill');
        this._osdPositionSliderEl = this._osdEl.querySelector('#osdPositionSlider');
        this._osdBottomEl = this._osdEl.querySelector('.osd-bottom');
        this._osdSliderRowEl = this._osdEl.querySelector('.osd-slider-row');
        this._osdEndsAtEl = this._osdEl.querySelector('#osdEndsAt');
        this._osdRemainingTimeEl = this._osdEl.querySelector('#osdRemainingTime');
        this._osdClockEl = this._osdEl.querySelector('#osdClock');
        this._osdPlayPauseBtnEl = this._osdEl.querySelector('#osdPlayPauseBtn');

        /* Cache stealth HUD and hold gesture elements */
        this._osdStealthHudEl = this._osdEl.querySelector('#osdStealthHud');
        this._osdStealthIconEl = this._osdEl.querySelector('#osdStealthIcon');
        this._osdStealthTextEl = this._osdEl.querySelector('#osdStealthText');
        this._osdHoldIndicatorEl = this._osdEl.querySelector('#osdHoldIndicator');
        this._osdHoldRingProgressEl = this._osdEl.querySelector('#osdHoldRingProgress');

        /* Cache trickplay tooltip sub-elements to avoid repeated queries during seek */
        this._cachedThumbEl = this._osdEl.querySelector('#osdTrickplayThumb');
        this._cachedTooltipTextEl = this._osdEl.querySelector('#osdSeekTooltipText');

        /* Cache fullscreen toggle button on supported desktop and web environments */
        this._osdFullscreenBtnEl = this._osdEl.querySelector('#osdFullscreenBtn');

        /* Cache volume and mute control elements for desktop and web */
        this._osdVolumeBtnEl = this._osdEl.querySelector('#osdVolumeBtn');
        this._osdVolumeSliderEl = this._osdEl.querySelector('#osdVolumeSlider');
        this._osdVolumeFillEl = this._osdEl.querySelector('#osdVolumeFill');
        this._osdVolumeGroupEl = this._osdEl.querySelector('#osdVolumeGroup');
        this._osdVolumeSliderContainerEl = this._osdEl.querySelector('#osdVolumeSliderContainer');

        /*
         * ====================================================================
         * FULLSCREEN PRESENTATION EVENT SYNCHRONIZATION
         * ====================================================================
         * Subscribes to window fullscreen change events dispatched from
         * DesktopAdapter (native Tauri window IPC) and WebAdapter (HTML5 API).
         * Listens to standard browser fullscreenchange events as well,
         * ensuring the OSD button icon and tooltip always stay in sync.
         * ====================================================================
         */
        if (platformInfo.isDesktop || platformInfo.isWeb) {
            // Listen for global adapter broadcast events
            this.on('window:fullscreen', (isFs) => this._updateFullscreenButton(isFs));

            // Listen for native DOM fullscreen changes (e.g., F11 key, Esc key, browser controls)
            if (typeof document !== 'undefined') {
                const handleFsChange = () => this._updateFullscreenButton();
                document.addEventListener('fullscreenchange', handleFsChange);
                document.addEventListener('webkitfullscreenchange', handleFsChange);

                // Ensure listeners are cleaned up when the component is destroyed
                this._subscriptions.push(() => {
                    document.removeEventListener('fullscreenchange', handleFsChange);
                    document.removeEventListener('webkitfullscreenchange', handleFsChange);
                });
            }

            // Synchronize the button's initial visual presentation
            this._updateFullscreenButton();

            /*
             * ====================================================================
             * DESKTOP & WEB AUDIO VOLUME CONTROL INITIALIZATION
             * ====================================================================
             * Configures real-time volume slider scrubbing, mute toggling,
             * player backend synchronization, and mouse wheel input handling.
             * ====================================================================
             */
            // Slider drag / scrub input event
            if (this._osdVolumeSliderEl) {
                const handleVolInput = (e) => this._handleVolumeSliderInput(e);
                const handleVolChange = (e) => this._handleVolumeSliderChange(e);
                this._osdVolumeSliderEl.addEventListener('input', handleVolInput);
                this._osdVolumeSliderEl.addEventListener('change', handleVolChange);

                this._subscriptions.push(() => {
                    this._osdVolumeSliderEl?.removeEventListener('input', handleVolInput);
                    this._osdVolumeSliderEl?.removeEventListener('change', handleVolChange);
                });
            }

            // Mouse wheel listener on volume group container
            const handleVolWheel = (e) => this._handleVolumeWheel(e);
            if (this._osdVolumeGroupEl) {
                this._osdVolumeGroupEl.addEventListener('wheel', handleVolWheel, { passive: false });
                this._subscriptions.push(() => {
                    this._osdVolumeGroupEl?.removeEventListener('wheel', handleVolWheel);
                });
            }

            // Mouse wheel listener across active player page for desktop/web viewing
            const playerPageEl = this._playerPage?.el || (typeof document !== 'undefined' ? document.querySelector('.player-page') : null);
            if (playerPageEl) {
                playerPageEl.addEventListener('wheel', handleVolWheel, { passive: false });
                this._subscriptions.push(() => {
                    playerPageEl?.removeEventListener('wheel', handleVolWheel);
                });
            }

            // Synchronize player backend volume events with the UI slider and icon
            if (this._player) {
                const onVolumeChanged = () => this._updateVolumeUI();
                this._player.on('volumechange', onVolumeChanged);
                this._subscriptions.push(() => {
                    this._player?.removeListener?.('volumechange', onVolumeChanged);
                });
            }

            // Synchronize the volume UI's initial visual presentation
            this._updateVolumeUI();
        }

        // Bind slider
        this._osdPositionSliderEl.addEventListener('input', (e) => this._handlePositionSliderInput(e));
        this._osdPositionSliderEl.addEventListener('change', (e) => this._handlePositionSliderChange(e));

        // Bind clicks (Delegate for dynamic content)
        this._osdEl.addEventListener('click', (e) => {
            // A pointer click on Back may cancel a pending episode. Keep blocking
            // keyboard-generated clicks from focus changes during decoder teardown.
            if (this._playerPage?._switchStop && e.detail > 0 && (e.clientX || e.clientY) &&
                e.target.closest?.('.osd-back-btn')) {
                e.preventDefault();
                e.stopPropagation();
                this._playerPage.onBack();
                return;
            }
            /*
             * ========================================================================
             * GHOST CLICK LOCKOUT CHECK
             * ========================================================================
             * If focus was recently restored back to the controls row from the overlay
             * widgets (e.g. after selecting Skip Intro), we ignore all click events
             * within a 350ms window. This completely blocks any browser-synthesized
             * ghost click events that might target the newly focused Play/Pause button.
             * ========================================================================
             */
            if (this._focusRestoreLockout) {
                log.info('OSDController: Discarding click event during focus restore lockout window');
                e.preventDefault();
                e.stopPropagation();
                return;
            }

            /*
             * ========================================================================
             * TV SYNTHESIZED GHOST CLICK GUARD
             * ========================================================================
             * On WebOS/Tizen, pressing the remote OK button on a focused element
             * synthesizes a native click event at coordinates clientX = 0, clientY = 0.
             * Since we handle Enter/OK keydown events 100% in JS for all OSD rows
             * (via handleInput('enter')), executing actions for these ghost clicks
             * would trigger them twice in rapid succession.
             * 
             * This double-execution is extremely noticeable for cumulative,
             * non-idempotent actions like skip forward and skip backward (fastForward /
             * rewind), which would seek by double the user-configured step.
             * 
             * A real user cursor or mouse click can never land precisely at the
             * coordinate (0, 0) of the viewport. Thus, we safely discard all
             * synthesized click events with (0, 0) coordinates.
             * 
             * ADDITIONAL PROTECTION:
             * When focus is shifted synchronously during an Enter keydown handler
             * (e.g., from the skip-intro button to the Play/Pause button on seek),
             * the browser may synthesize a click event on the newly focused element
             * (Play/Pause) with coordinates corresponding to its center (non-zero).
             * However, all keyboard-synthesized click events natively carry a
             * detail count of 0 (e.detail === 0). Discarding them prevents ghost
             * events from double-triggering actions like play/pause.
             * ========================================================================
             */
            if ((e.clientX === 0 && e.clientY === 0) || e.detail === 0) {
                return;
            }

            /* 
             * DELIBERATE PHYSICAL CLICK EXEMPTION:
             * We do NOT return early even if 'enableMagicCursor' is disabled.
             * Disabling cursor controls prevents highly sensitive gyro movements
             * (mousemove) from waking the OSD or styling hovers. However, physical clicks
             * (via mouse or Magic Remote center/wheel clicks) are always deliberate actions
             * and must register. If the OSD is currently showing, clicking a button
             * should activate it.
             */

            /*
             * WEBOS / TIZEN POINTER-EVENTS BUG WORKAROUND
             *
             * On WebOS Chrome 108, `pointer-events: none` on .osd-overlays (z-index: 1000)
             * is sometimes ignored, causing that transparent container to swallow all clicks
             * that should have landed on the OSD buttons in .osd-main (z-index: 10).
             *
             * When we detect that the click target IS the .osd-overlays div itself
             * (i.e. not a child widget), we use document.elementsFromPoint() to walk the
             * full stacking order at the click coordinates and find the real intended target.
             * This completely bypasses the z-index / pointer-events interaction.
             */
            let resolvedTarget = e.target;
            if (resolvedTarget.classList && resolvedTarget.classList.contains('osd-overlays')) {
                // Find all elements at the click position, then pick the first one that
                // actually has a [data-action] ancestor or is inside .osd-slider-container.
                const els = document.elementsFromPoint(e.clientX, e.clientY);
                for (const el of els) {
                    // Skip the problematic overlay container itself
                    if (el.classList && el.classList.contains('osd-overlays')) continue;
                    // Accept any element that is inside .osd-main (buttons, slider, etc.)
                    if (el.closest?.('.osd-main') || el.closest?.('[data-action]')) {
                        resolvedTarget = el;
                        break;
                    }
                }
            }

            /*
             * ========================================================================
             * HIDDEN OSD / STEALTH MODE CLICK INTERCEPTION
             * ========================================================================
             * When Layer 1 controls are hidden, any click landing on the screen or
             * transparent OSD container must NEVER execute hidden buttons or scrub
             * the invisible timeline.
             * 
             * EXCEPTION: Active Layer 2 modal dialogs (isModalOpen) or floating overlay
             * widgets (e.g., Skip Intro / Skip Outro buttons) must remain clickable.
             * 
             * For all genuine video/background clicks while the OSD is hidden:
             * - In stealth mode (hidden layout): toggle play/pause with transient HUD
             *   feedback without waking or revealing the full OSD.
             * - In standard layout: toggle play/pause and reveal the OSD.
             * ========================================================================
             */
            if (!this._isOsdVisible && !this.isModalOpen && !resolvedTarget.closest?.('.osd-overlays > *')) {
                e.stopPropagation();
                /*
                 * ANDROID TOUCH: Tap toggles OSD visibility, never toggles playback.
                 * On mobile touch screens, the desktop/TV convention of tapping the video
                 * surface to pause causes accidental pauses when users merely want to
                 * reveal playback controls. On touch-primary devices, tapping reveals
                 * the OSD controls with standard auto-hide. Pointers (TV cursor/desktop mouse)
                 * preserve standard play/pause toggling.
                 */
                if (this._isAndroidTouch()) {
                    this.show();
                    return;
                }

                // Encapsulate playback toggle logic
                const executeHiddenPlayPause = () => {
                    // Route through PlayerPage remote play/pause handler to update heartbeat and UI
                    if (this._playerPage && typeof this._playerPage._onRemotePlayPause === 'function') {
                        this._playerPage._onRemotePlayPause();
                    } else if (this._player?.togglePlay) {
                        const wasPaused = this._player.isPaused?.();
                        this._player.togglePlay();
                        // Display appropriate visual feedback based on layout mode
                        if (PlayerSettings.get('osdLayout') === 'hidden') {
                            this.showStealthHud(wasPaused ? 'play' : 'pause');
                        } else {
                            this.showAndFocusPlayPause();
                        }
                    }
                };

                // Buffer single clicks on desktop and web to distinguish double-click fullscreen
                this._dispatchBackgroundClick(executeHiddenPlayPause, e);
                return;
            }

            // Every click inside the active OSD resets the auto-hide timer.
            this.resetAutoHide();

            // A click in a plugin list moves the focus there, so that the arrow keys go on from it.
            const pluginList = resolvedTarget.closest('.plugin-widget-list.visible');
            if (pluginList) {
                e.stopPropagation();
                this.show();
                const row = this._cachedOverlayRow || [];
                const clicked = row.findIndex((el) => pluginList.contains(el) && el.contains(resolvedTarget));
                const index = clicked !== -1 ? clicked : row.findIndex((el) => pluginList.contains(el));
                if (index === -1) return;
                this._currentFocusRow = -1;
                this._currentFocusIndex = index;
                this._updateFocus();
                return;
            }

            // Resolve the [data-action] button from the (possibly remapped) target
            const btn = resolvedTarget.closest('[data-action]');
            if (btn) {
                e.stopPropagation();

                /*
                 * MAGIC CURSOR STATE SYNC — keep the OSD's internal D-pad position in
                 * sync with what was clicked so subsequent _updateFocus() calls restore
                 * the highlight to the correct button, not some stale position.
                 */
                if (btn.classList.contains('osd-back-btn')) {
                    this._currentFocusRow = 0;
                    this._currentFocusIndex = 0;
                } else {
                    const controls = this._getControls();
                    const idx = controls.indexOf(btn);
                    if (idx !== -1) {
                        this._currentFocusRow = 1;
                        this._currentFocusIndex = idx;
                    }
                }

                this._executeAction(btn.dataset.action);
                return;
            }

            /*
             * Magic Cursor: Clicking anywhere in the 36px tall slider container seeks to
             * that position. Without this, the user would have to hit the 8px tall range
             * input precisely, which is nearly impossible with a TV magic cursor.
             *
             * SCOPED TO MAIN SEEKBAR:
             * We verify that the clicked slider container specifically contains the main
             * playback seekbar (#osdPositionSlider). Secondary seekbars (such as Subtitle Offset
             * or appearance settings) must handle their own clicks and never hijack main video seek.
             */
            const sliderContainer = resolvedTarget.closest?.('.osd-slider-container');
            const isMainSeekbarContainer = sliderContainer &&
                this._osdPositionSliderEl &&
                sliderContainer.contains(this._osdPositionSliderEl);

            if (isMainSeekbarContainer && !resolvedTarget.closest?.('.osd-overlays')) {
                e.stopPropagation();

                // Sync focus state to seekbar row so D-pad resumes from here
                this._currentFocusRow = 2;

                /*
                 * TV SYNTHESIZED CLICK GUARD (redundant, handled globally)
                 *
                 * Any synthesized OK ghost click (clientX=0, clientY=0) is already discarded
                 * at the very top of the click handler, so it never reaches this block.
                 */

                const slider = this._osdPositionSliderEl;
                if (slider) {
                    const rect = sliderContainer.getBoundingClientRect();
                    const percent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    slider.value = percent * 100;
                    slider.dispatchEvent(new Event('input', { bubbles: true }));
                    slider.dispatchEvent(new Event('change', { bubbles: true }));
                }
                return;
            }

            // If clicking inside the volume group or volume slider container, do not toggle play/pause
            if (resolvedTarget.closest?.('.osd-volume-group') || resolvedTarget.closest?.('.osd-volume-slider-container')) {
                return;
            }

            /*
             * OSD background click: any click inside the OSD that doesn't land on a
             * specific button or the seekbar is treated as a play/pause toggle on TV/desktop.
             * On Android touch devices, background tap dismisses the OSD back to clean video view.
             */
            if (!this.isModalOpen && !resolvedTarget.closest?.('.osd-overlays > *')) {
                if (this._isAndroidTouch()) {
                    this.hide();
                    return;
                }
                // Buffer single clicks on desktop and web to distinguish double-click fullscreen
                this._dispatchBackgroundClick(() => {
                    this._executeAction('togglePlay');
                }, e);
            }
        });

        /*
         * ====================================================================
         * DESKTOP & WEB DOUBLE-CLICK FULLSCREEN SHORTCUT
         * ====================================================================
         * Double clicking anywhere on the player video surface / background toggles
         * between windowed and fullscreen presentation mode (enables fullscreen
         * on the first double click, disables on the second double click).
         * ====================================================================
         */
        if (platformInfo.isDesktop || platformInfo.isWeb) {
            this._osdEl.addEventListener('dblclick', (e) => {
                // Cancel pending background single-click toggle immediately
                this._clearBackgroundClickTimeout();

                let resolvedTarget = e.target;
                if (resolvedTarget.classList && resolvedTarget.classList.contains('osd-overlays')) {
                    const els = document.elementsFromPoint(e.clientX, e.clientY);
                    for (const el of els) {
                        if (el.classList && el.classList.contains('osd-overlays')) continue;
                        if (el.closest?.('.osd-main') || el.closest?.('[data-action]')) {
                            resolvedTarget = el;
                            break;
                        }
                    }
                }

                // Guard: Ignore double-clicks on buttons, inputs, sliders, volume, menus, modals
                if (
                    resolvedTarget.closest?.('[data-action]') ||
                    resolvedTarget.closest?.('.osd-btn') ||
                    resolvedTarget.closest?.('button') ||
                    resolvedTarget.closest?.('input') ||
                    resolvedTarget.closest?.('.osd-volume-group') ||
                    resolvedTarget.closest?.('.osd-volume-slider-container') ||
                    resolvedTarget.closest?.('.osd-slider-container') ||
                    resolvedTarget.closest?.('.track-menu') ||
                    resolvedTarget.closest?.('.settings-menu') ||
                    resolvedTarget.closest?.('.modal') ||
                    resolvedTarget.closest?.('.osd-menu') ||
                    resolvedTarget.closest?.('.osd-overlays > *') ||
                    this.isModalOpen
                ) {
                    return;
                }

                e.preventDefault();
                e.stopPropagation();
                this._toggleFullscreen();
            });
        }

        /*
         * Audio mode: hide buttons that only apply to video.
         */
        if (this._isAudio) {
            const audioBtn = this._osdEl.querySelector('[data-action="audio"]');
            const subtitleBtn = this._osdEl.querySelector('[data-action="subtitles"]');
            audioBtn?.remove();
            subtitleBtn?.remove();
            this._osdEl.classList.add('osd-audio-mode');
        } else {
            this._osdEl.classList.add('osd-video-mode');
            const lyricsBtn = this._osdEl.querySelector('#osdLyricsBtn');
            lyricsBtn?.remove();
        }

        if(this._config.localPlayback){
            // Only advertise implemented local controls; no fake server actions.
            const supported=new Set(['back','exit','togglePlay','rewind','fastForward','audio','subtitles','settings','playbackInfo']);
            for(const btn of this._osdEl.querySelectorAll('button[data-action]')){
                if(!supported.has(btn.dataset.action)){btn.classList.add('hidden');btn.setAttribute('tabindex','-1');}
            }
        }
        // Initial setup for SyncPlay button visibility
        import('../../plugins/PluginManager.js').then(({ pluginManager }) => {
            if (!pluginManager.isEnabled('syncplay')) {
                const btn = this._osdEl.querySelector('#osdSyncPlayBtn');
                if (btn) {
                    btn.classList.add('hidden');
                    btn.setAttribute('tabindex', '-1');
                    this._cacheFocusableElements();
                }
            }
        });

        if (PlayerSettings.get('osdButtonsLocation') === 'below') {
            const bottomEl = this._osdEl.querySelector('.osd-bottom');
            if (bottomEl) {
                bottomEl.classList.add('buttons-below');
            }
        }

        if (PlayerSettings.get('osdLayout') === 'centered') {
            const leftControls = this._osdEl.querySelector('.osd-controls-left');
            const rightControls = this._osdEl.querySelector('.osd-controls-right');
            const bottomEl = this._osdEl.querySelector('.osd-bottom');

            if (leftControls && rightControls && bottomEl) {
                bottomEl.classList.add('osd-layout-centered');

                const queueBtn = leftControls.querySelector('#osdQueueBtn');
                const lyricsBtn = leftControls.querySelector('#osdLyricsBtn');
                const chaptersBtn = leftControls.querySelector('#osdChaptersBtn');

                if (lyricsBtn) rightControls.insertBefore(lyricsBtn, rightControls.firstChild);
                if (queueBtn) rightControls.insertBefore(queueBtn, rightControls.firstChild);
                if (chaptersBtn) rightControls.insertBefore(chaptersBtn, rightControls.firstChild);
            }
        } else if (PlayerSettings.get('osdLayout') === 'hidden') {
            /*
             * Stealth / Anti-Spoiler layout:
             * Attaches the layout class to suppress Layer 1 presentation
             * while keeping Layer 2 overlays (Skip buttons, Dialogs) visible.
             */
            this._osdEl.classList.add('osd-layout-hidden');
        }

        if (PlayerSettings.get('osdHideFavorite') === true) {
            const favoriteBtn = this._osdEl.querySelector('#osdFavoriteBtn');
            if (favoriteBtn) {
                favoriteBtn.remove();
            }
        }

        if (PlayerSettings.get('osdHideInfo') === true) {
            const infoBtn = this._osdEl.querySelector('#osdInfoBtn');
            if (infoBtn) {
                infoBtn.remove();
            }
        }

        if (PlayerSettings.get('osdHideBackButton') === true) {
            const backBtn = this._osdEl.querySelector('.osd-back-btn');
            if (backBtn) {
                backBtn.remove();
            }
        }

        if (!this._config.localPlayback && PlayerSettings.get('osdCombineSkipButtons') === true) {
            const rewindBtn = this._osdEl.querySelector('[data-action="rewind"]');
            const fastForwardBtn = this._osdEl.querySelector('[data-action="fastForward"]');
            if (rewindBtn) {
                rewindBtn.innerHTML = osdIcons.chapterPrevious;
            }
            if (fastForwardBtn) {
                fastForwardBtn.innerHTML = osdIcons.chapterNext;
            }

            const prevBtn = this._osdEl.querySelector('#osdPrevBtn');
            const prevChapterBtn = this._osdEl.querySelector('#osdPrevChapterBtn');
            const nextChapterBtn = this._osdEl.querySelector('#osdNextChapterBtn');
            const nextBtn = this._osdEl.querySelector('#osdNextBtn');

            if (prevBtn) prevBtn.remove();
            if (prevChapterBtn) prevChapterBtn.remove();
            if (nextChapterBtn) nextChapterBtn.remove();
            if (nextBtn) nextBtn.remove();
        }

        /*
         * Anti-spoiler / minimalist seekbar display mode:
         * Mask progress fill bar, current/total duration timestamps, and 'Ends at' indicator
         * whenever the seekbar is not focused. When focused, values reappear normally.
         */
        if (PlayerSettings.get('osdHideUnfocusedProgress') === true) {
            if (this._osdBottomEl) {
                this._osdBottomEl.classList.add('hide-unfocused-progress');
            }
            if (this._osdSliderRowEl) {
                this._osdSliderRowEl.classList.add('hide-unfocused-progress');
            }
        }

        // Desktop mouse hover synchronization for seekbar row
        if (this._osdSliderRowEl) {
            this._osdSliderRowEl.addEventListener('mouseenter', () => {
                this._osdBottomEl?.classList.add('hovered');
            });
            this._osdSliderRowEl.addEventListener('mouseleave', () => {
                this._osdBottomEl?.classList.remove('hovered');
            });
        }

        this.updatePlayPauseButton();
        this._updateSkipButtonIcons();

        return this._osdEl;
    }

    /**
     * Identifies if currently operating within Android touch-primary shell.
     * Distinguishes phones/tablets from TV pointers (magic cursor, D-pad).
     * @private
     * @returns {boolean}
     */
    _isAndroidTouch() {
        return (
            document.documentElement.hasAttribute('data-litefin-touch') &&
            !window.matchMedia('(pointer: fine)').matches
        );
    }

    _onMouseMove(e) {
        /*
         * ANDROID TOUCH: Android WebView synthesizes mousemove events for every tap.
         * Allowing synthetic mousemove to reveal the OSD races the tap click event,
         * causing erratic flicker. On touch-primary devices, tap click is the authoritative
         * event source for OSD visibility toggling; synthetic mousemoves are ignored.
         */
        if (this._isAndroidTouch()) {
            return;
        }

        /*
         * In stealth mode, cursor movement does NOT resurrect Layer 1.
         * Only explicit manual 4-second hold down is permitted to reveal controls.
         */
        if (PlayerSettings.get('osdLayout') === 'hidden' && !this._isOsdVisible) {
            return;
        }

        /*
         * ====================================================================
         * GYROSCOPIC JITTER & DISMISSAL WAKE LOCKOUT GUARD
         * ====================================================================
         * When the OSD is hidden (especially via physical remote Back key),
         * air remotes (such as LG Magic Remote) transmit continuous gyroscopic
         * jitter and synthetic mousemove events as the user's thumb clicks or
         * releases the button.
         *
         * If the HUD is currently hidden and we are inside the settle window,
         * discard the mousemove event entirely so the OSD remains hidden and
         * subsequent Back presses reach the exit action.
         * ====================================================================
         */
        if (!this._isOsdVisible && this._mouseWakeLockoutUntil && Date.now() < this._mouseWakeLockoutUntil) {
            return;
        }

        this.show();
        this.resetAutoHide();

        if (!e) return;

        // PROGRAMMATIC HOVER SUPPORT
        // Since WebOS 108 ignores pointer-events: none on .osd-overlays, 
        // native CSS :hover is broken for OSD buttons. We simulate it here.
        const els = document.elementsFromPoint(e.clientX, e.clientY);
        let targetBtn = null;

        for (const el of els) {
            // Find the first OSD button or slider under the cursor
            const btn = el.closest?.('[data-action], .osd-slider-container');
            if (btn) {
                targetBtn = btn;
                break;
            }
        }

        // Clean up previous hover
        if (this._lastHoveredEl && this._lastHoveredEl !== targetBtn) {
            this._lastHoveredEl.classList.remove('magic-hover');
        }

        // Apply new hover
        if (targetBtn) {
            targetBtn.classList.add('magic-hover');
            this._lastHoveredEl = targetBtn;

            /* 
             * Handle OSD slider interaction (scrubbing) EXCLUSIVELY for the main seekbar.
             * Secondary seekbars (e.g. Subtitle Offset or Subtitle Quick Settings) maintain
             * their own dedicated pointer/mouse listeners and must never trigger video timeline
             * seeking or show the main seekbar preview thumbnail tooltip.
             */
            const isMainSeekbarHovered = targetBtn.classList.contains('osd-slider-container') &&
                this._osdPositionSliderEl &&
                targetBtn.contains(this._osdPositionSliderEl);

            if (isMainSeekbarHovered) {
                // Reveal seekbar progress, times, and ends-at while magic cursor hovers over seekbar
                if (this._osdSliderRowEl) {
                    this._osdSliderRowEl.classList.add('magic-hover');
                }
                if (this._osdBottomEl) {
                    this._osdBottomEl.classList.add('magic-hover');
                }

                /* 
                 * If the user is HOLDING the button (e.buttons === 1), we treat 
                 * this as an active drag. This bypasses the WebOS pointer-events 
                 * bug where the native <input type="range"> might not receive 
                 * the drag events through the transparent overlays.
                 */
                if (e.buttons === 1) {
                    this._handlePositionSliderManualDrag(e);
                } else {
                    this._handlePositionSliderMouseMove(e);
                }
            } else {
                if (this._osdSliderRowEl) {
                    this._osdSliderRowEl.classList.remove('magic-hover');
                }
                if (this._osdBottomEl) {
                    this._osdBottomEl.classList.remove('magic-hover');
                }
                /* 
                 * When hovering over any non-main element or secondary seekbars,
                 * ensure the main video position slider's preview tooltip is hidden.
                 */
                this._handlePositionSliderMouseLeave(e);
            }
        } else {
            this._lastHoveredEl = null;
            if (this._osdSliderRowEl) {
                this._osdSliderRowEl.classList.remove('magic-hover');
            }
            if (this._osdBottomEl) {
                this._osdBottomEl.classList.remove('magic-hover');
            }
            this._handlePositionSliderMouseLeave(e);
        }
    }

    /**
     * Clear all programmatic hover effects (Magic Cursor).
     * Called when the OSD hides or when D-pad navigation resumes.
     */
    _clearMagicHover() {
        if (this._osdEl) {
            this._osdEl.querySelectorAll('.magic-hover').forEach(el => el.classList.remove('magic-hover'));
        }
        if (this._osdSliderRowEl) {
            this._osdSliderRowEl.classList.remove('magic-hover');
        }
        if (this._osdBottomEl) {
            this._osdBottomEl.classList.remove('magic-hover');
        }
        this._lastHoveredEl = null;
    }

    get isOsdVisible() {
        return this._isOsdVisible;
    }

    /**
     * ========================================================================
     * STEALTH TRANSIENT ACTION HUD
     * ========================================================================
     * Displays a brief, high-aesthetic floating pill in the center of the screen
     * indicating Play, Pause, Rewind 10s, or Forward 10s.
     *
     * Design principles:
     * - ZERO Drop Shadows (box-shadow: none, filter: none)
     * - Pure frosted glass (backdrop-filter: blur)
     * - Smooth spring micro-animations (scale 0.82 -> 1.0)
     * - 100% Anti-Spoiler: omits all timestamps, scrubbing lines, and metadata
     * ========================================================================
     * @param {'pause'|'play'|'unpause'|'seekBack'|'rewind'|'seekForward'|'fastForward'} action 
     * @param {number|string} [param=''] Optional second count (e.g. 10)
     */
    showStealthHud(action, param = '') {
        if (!this._osdStealthHudEl || !this._osdStealthIconEl) return;

        // Clear any pending dismissal timer
        if (this._stealthHudTimeout) {
            clearTimeout(this._stealthHudTimeout);
            this._stealthHudTimeout = null;
        }

        let iconHtml = '';
        let text = '';

        switch (action) {
            case 'pause':
                iconHtml = osdIcons.pause;
                text = '';
                break;
            case 'play':
            case 'unpause':
                iconHtml = osdIcons.play;
                text = '';
                break;
            case 'seekBack':
            case 'rewind': {
                // Determine skip backward seconds from parameter or user settings
                const backSec = param ? Number(param) : Math.round((PlayerSettings.get('skipBackLength') || this._config?.seekStepBack || 10000) / 1000);
                iconHtml = this._getRewindIcon(backSec);
                text = param ? `-${param}s` : `-${backSec}s`;
                break;
            }
            case 'seekForward':
            case 'fastForward': {
                // Determine skip forward seconds from parameter or user settings
                const fwdSec = param ? Number(param) : Math.round((PlayerSettings.get('skipForwardLength') || this._config?.seekStepForward || 10000) / 1000);
                iconHtml = this._getForwardIcon(fwdSec);
                text = param ? `+${param}s` : `+${fwdSec}s`;
                break;
            }
            case 'volume':
            case 'volumeUp':
            case 'volumeDown': {
                // Determine volume level from parameter or current player backend
                const vol = typeof param === 'number' ? param : (parseInt(param, 10) || (this._player?.getVolume?.() ?? 100));
                iconHtml = vol > 50 ? osdIcons.volumeUp : (vol > 0 ? osdIcons.volumeDown : osdIcons.volumeOff);
                text = typeof param === 'string' && param.endsWith('%') ? param : `${Math.round(vol)}%`;
                break;
            }
            case 'mute': {
                // Audio muted indicator state
                iconHtml = osdIcons.volumeOff;
                text = i18n.t('Muted') || 'Muted';
                break;
            }
            default:
                return;
        }

        this._osdStealthIconEl.innerHTML = iconHtml;
        if (text && this._osdStealthTextEl) {
            this._osdStealthTextEl.textContent = text;
            this._osdStealthTextEl.classList.remove('hidden');
        } else if (this._osdStealthTextEl) {
            this._osdStealthTextEl.textContent = '';
            this._osdStealthTextEl.classList.add('hidden');
        }

        // Present with smooth spring easing
        this._osdStealthHudEl.classList.remove('hidden');

        // Auto-dismiss after 1100ms
        this._stealthHudTimeout = setTimeout(() => {
            if (this._osdStealthHudEl) {
                this._osdStealthHudEl.classList.add('hidden');
            }
            this._stealthHudTimeout = null;
        }, 1100);
    }

    /**
     * ========================================================================
     * STEALTH 2-SECOND HOLD GESTURE HANDLER
     * ========================================================================
     * Handles continuous holding of the Down navigation button when Layer 1
     * is hidden. After 2 continuous seconds of hold, Layer 1 (controls & seekbar)
     * is unlocked and revealed to the user.
     * ========================================================================
     */
    _handleDownHold() {
        if (!this._isHoldingDown) {
            this._isHoldingDown = true;

            // Mount and animate hold indicator
            if (this._osdHoldIndicatorEl) {
                this._osdHoldIndicatorEl.classList.remove('hidden');
                // Force layout reflow before adding .active to ensure SVG stroke transition triggers
                void this._osdHoldIndicatorEl.offsetWidth;
                this._osdHoldIndicatorEl.classList.add('active');
            }

            // Set 2-second hold completion timer
            this._downHoldTimer = setTimeout(() => {
                this._onHoldDownComplete();
            }, 2000);

            // Start idle watchdog timer to detect key release on TVs lacking keyup
            this._resetDownHoldWatchdog();
        } else {
            // Consecutive keydown autorepeat tick from TV remote
            this._resetDownHoldWatchdog();
        }
    }

    /**
     * Resets the watchdog timer that catches key release on remote
     * hardware that fails to send reliable keyup events.
     * Hardware typematic repeat delays range between 250ms and 600ms,
     * so 1000ms guarantees we never falsely cancel and restart mid-hold.
     * Key release is already caught instantly (0ms) by keyup listeners.
     */
    _resetDownHoldWatchdog() {
        if (this._downHoldWatchdog) {
            clearTimeout(this._downHoldWatchdog);
        }
        // 1000ms window safely covers typematic repeat delays on all TV remotes and keyboards
        this._downHoldWatchdog = setTimeout(() => {
            this._cancelDownHold();
        }, 1000);
    }

    /**
     * Cancels any pending hold down session and smoothly hides the indicator.
     */
    _cancelDownHold() {
        if (!this._isHoldingDown) return;
        this._isHoldingDown = false;

        if (this._downHoldTimer) {
            clearTimeout(this._downHoldTimer);
            this._downHoldTimer = null;
        }
        if (this._downHoldWatchdog) {
            clearTimeout(this._downHoldWatchdog);
            this._downHoldWatchdog = null;
        }

        if (this._osdHoldIndicatorEl) {
            this._osdHoldIndicatorEl.classList.remove('active');
            this._osdHoldIndicatorEl.classList.add('hidden');
        }
    }

    /**
     * Called when the 2-second hold successfully finishes.
     * Unlocks Layer 1 (OSD header, controls, seekbar) and parks focus on Play/Pause.
     */
    _onHoldDownComplete() {
        log.info('OSDController: 2-second hold completed, revealing Layer 1');
        this._cancelDownHold();
        this.show();
        this.showAndFocusPlayPause();
    }

    // ===================================
    // API for Components
    // ===================================

    get activeMenu() {
        return this._activeMenu;
    }

    set activeMenu(menu) {
        this._activeMenu = menu || null;
        this._syncSubtitleDodgeState();
    }

    /**
     * Whether a modal dialog/menu is currently owning the OSD.
     * While one is open, subtitle dodging is suspended so subtitles rest at
     * their baseline instead of staying raised behind the dialog.
     */
    get _hasOpenDialog() {
        const menu = this.activeMenu;
        if (!menu) return false;
        // LyricsModal is a Component rather than a BaseMenu and has no isModal flag
        if (menu === this.lyricsModal) return true;
        return Boolean(menu.isModal);
    }

    /**
     * Synchronize the 'osd-active' subtitle dodging class on the player page
     * and container. Subtitles are elevated only while the OSD is visible and
     * no dialog is open; opening a dialog lowers them, closing it raises them.
     */
    _syncSubtitleDodgeState() {
        if (typeof document === 'undefined') return;
        const shouldDodge = this._isOsdVisible && !this._hasOpenDialog;
        const pageEl =
            this._playerPage?.el ||
            (typeof document.querySelector === 'function' ? document.querySelector('.player-page') : null);
        if (pageEl?.classList) {
            if (shouldDodge) pageEl.classList.add('osd-active');
            else pageEl.classList.remove('osd-active');
        }
        const playerContainer =
            typeof document.getElementById === 'function' ? document.getElementById('player-container') : null;
        if (playerContainer?.classList) {
            if (shouldDodge) playerContainer.classList.add('osd-active');
            else playerContainer.classList.remove('osd-active');
        }
    }

    get isMenuOpen() {
        return this.activeMenu && this.activeMenu.isVisible;
    }

    get isModalOpen() {
        return this.activeMenu && this.activeMenu.isModal && this.activeMenu.isVisible;
    }

    show() {
        /*
         * Exit lock: if the player is in the process of shutting down (e.g. the back
         * button was clicked and _stopAndExit is awaiting async operations), do not
         * allow cursor movement to resurrect the OSD. Without this guard, _onMouseMove()
         * calling show() during the async shutdown gap makes the OSD flicker back.
         */
        if (this._isExiting) return;

        // Reset any active dismissal lockout when the HUD is intentionally made visible
        this._mouseWakeLockoutUntil = 0;

        /*
         * Cancel the pending focus-reset timer (timeout mode) if the user
         * returns to the OSD before the 10-second deadline.
         * Focus stays wherever they left it — the timer firing early would be wrong.
         */
        if (!this._isOsdVisible && this._focusResetTimer) {
            clearTimeout(this._focusResetTimer);
            this._focusResetTimer = null;
        }

        if (this._osdMainEl) this._osdMainEl.classList.remove('osd-hidden');
        if (this._osdEl) this._osdEl.classList.remove('osd-is-hidden');
        this._isOsdVisible = true;

        /*
         * ====================================================================
         * DYNAMIC SUBTITLE DODGING (SMART SHIFT)
         * ====================================================================
         * When OSD controls become visible, elevate the player page and
         * container state by adding the 'osd-active' class. This triggers smooth,
         * hardware-accelerated spring animations that shift bottom text subtitles
         * upward above the controls bar and seekbar, avoiding any visual overlap.
         * ====================================================================
         */
        this._syncSubtitleDodgeState();

        // Start background polling when OSD becomes visible
        this._startUpdates();

        // Force an immediate layout update so the slider and time text don't
        // visually jump from 00:00 to the actual position on the next 500ms tick.
        this._updateState();

        this.resetAutoHide();
        this._updateNavigationButtons();

        // Refresh fullscreen button icon and tooltip state
        if (platformInfo.isDesktop || platformInfo.isWeb) {
            this._updateFullscreenButton();
        }
    }

    /**
     * Shows the OSD and forces focus to the Play/Pause button 
     * ONLY if the OSD was previously hidden.
     */
    showAndFocusPlayPause() {
        const wasHidden = !this._isOsdVisible;
        this.show();

        if (wasHidden) {
            this._currentFocusRow = 1;
            const playIdx = this._findActionIndex('togglePlay');
            if (playIdx !== -1) {
                this._currentFocusIndex = playIdx;
                this._updateFocus();
            }
        }
    }

    /**
     * ========================================================================
     * OSD HDR Theme Updater
     * ========================================================================
     * Applies user-configured HDR OSD color and brightness overrides to
     * prevent eye strain when watching HDR/Dolby Vision content.
     * Dynamically computes CSS custom properties so any chosen color and
     * brightness percentage scale uniformly across OSD text, icons, borders,
     * badges, rings, slider tracks, and body-mounted overlays/toasts.
     * ========================================================================
     */
    updateHdrTheme() {
        if (!this._osdEl) return;

        const isHdr = this._player?.isCurrentMediaHDR?.() || false;
        const isDovi = isHdr && (this._player?.isCurrentMediaDolbyVision?.() || false);

        if (isHdr) {
            // Read user-configured HDR color (default dark grey) and per-range brightness:
            // Dolby Vision uses its own osdDoviBrightness setting (default 55%) instead of
            // applying an automatic multiplier on top of osdHdrBrightness.
            const colorHex = PlayerSettings.get('osdHdrColor') || '#a9a9a9';
            const brightnessRaw = PlayerSettings.get(isDovi ? 'osdDoviBrightness' : 'osdHdrBrightness');
            const defaultBrightness = isDovi ? 55 : 100;
            const brightnessPct = Number.isFinite(brightnessRaw) ? brightnessRaw : defaultBrightness;

            // Parse base RGB channels from hex string, falling back to dark grey (#a9a9a9)
            const { r: baseR, g: baseG, b: baseB } = parseHexRgb(colorHex);

            // Scale and clamp each RGB channel directly by the user's chosen percentage
            const factor = Math.max(0, Math.min(100, brightnessPct)) / 100;
            const r = Math.max(0, Math.min(255, Math.round(baseR * factor)));
            const g = Math.max(0, Math.min(255, Math.round(baseG * factor)));
            const b = Math.max(0, Math.min(255, Math.round(baseB * factor)));

            // Apply theme classes to both OSD root and body (for toasts/track menus)
            this._osdEl.classList.add('hdr-darker-white');
            document.body.classList.add('hdr-darker-white');
            this._osdEl.classList.toggle('dovi-darker-white', isDovi);
            document.body.classList.toggle('dovi-darker-white', isDovi);

            // Push computed color tokens as inline CSS variables on both targets
            applyHdrThemeVars(this._osdEl, r, g, b, isDovi);
            applyHdrThemeVars(document.body, r, g, b, isDovi);

            log.info(
                `OSD ${isDovi ? 'Dolby Vision' : 'HDR'} theme active (color=${colorHex}, brightness=${brightnessPct}%)`
            );
        } else {
            // Clear HDR theme classes and inline overrides when playing SDR content
            this._osdEl.classList.remove('hdr-darker-white', 'dovi-darker-white');
            document.body.classList.remove('hdr-darker-white', 'dovi-darker-white');
            clearHdrThemeVars(this._osdEl);
            clearHdrThemeVars(document.body);
            log.info('OSD HDR theme inactive');
        }
    }

    /**
     * Called by PluginWidgetHost when a plugin widget becomes visible.
     * Moves OSD focus to the overlay row (Row -1) and shows the OSD,
     * so the button is immediately reachable with a single Enter press.
     *
     * @param {number} [widgetIndex=0] - Index within the overlay row to focus
     */
    focusPluginWidget(widgetIndex = 0) {
        // Rebuild the cache so newly visible buttons are included
        this._cacheFocusableElements();

        // Nothing to focus if there are no focusable buttons in the overlay
        if (this._cachedOverlayRow.length === 0) return;

        // Plugin widget overlays are independent — they float above the video
        // without requiring the main OSD controls to be visible (same pattern
        // as subtitle offset / playback info panels).
        // Do NOT force show() or suppress auto-hide here.

        // Move focus to the overlay row
        this._currentFocusRow = -1;
        this._currentFocusIndex = Math.min(widgetIndex, this._cachedOverlayRow.length - 1);
        this._updateFocus();
    }

    /**
     * Called by PluginWidgetHost when all plugin widgets hide.
     * Returns focus to the Controls row (Row 1) at the Play/Pause button,
     * and re-enables the normal auto-hide timer.
     */
    restoreControlsFocus() {
        // Someone browsing a plugin list stays on the same row of it when a prompt beside it hides
        const focused = this._currentFocusRow === -1 ? this._getFocusedOverlayElement() : null;
        const inPluginList = this._isInPluginList(focused);

        // Rebuild cache so the now-hidden widget buttons are removed
        this._cacheFocusableElements();

        if (inPluginList && !this.upNextDialog?.isVisible) {
            const idx = this._cachedOverlayRow.indexOf(focused);
            if (idx !== -1) {
                this._currentFocusIndex = idx;
                this._updateFocus();
                return;
            }
        }

        /*
         * ========================================================================
         * UP NEXT DIALOG FOCUS RETENTION:
         * If the Up Next episode dialog is currently visible, it actively owns the
         * overlay row (Row -1) and must retain remote focus.
         *
         * When an outro segment ends and its skip-outro button hides, PluginWidgetHost
         * triggers restoreControlsFocus(). Without this check, focus is erroneously
         * pulled away from "Play Now" down to Row 1 (Play/Pause) or the seekbar,
         * causing subsequent OK presses to pause playback rather than starting the next episode.
         * ========================================================================
         */
        if (this.upNextDialog?.isVisible) {
            // Keep remote focus pinned on the overlay row
            this._currentFocusRow = -1;

            // Re-align focus index to the active button inside the Up Next dialog
            if (this.upNextDialog.$el) {
                const buttons = Array.from(this.upNextDialog.$el.querySelectorAll('.upnext-btn'));
                const targetBtn = buttons[this.upNextDialog._focusedButton] || buttons[0];
                const playIdx = targetBtn ? this._cachedOverlayRow.indexOf(targetBtn) : -1;
                if (playIdx !== -1) {
                    this._currentFocusIndex = playIdx;
                }
            }

            // Apply focus styling and update DOM state immediately
            this._updateFocus();
            return;
        }

        // Only restore if focus was actually in the overlay row
        if (this._currentFocusRow === -1) {
            this._currentFocusRow = 1;
            const playIdx = this._findActionIndex('togglePlay');
            if (playIdx !== -1) this._currentFocusIndex = playIdx;

            /*
             * ========================================================================
             * GHOST CLICK LOCKOUT WINDOW:
             * Activating the Skip Intro button synchronously hides the widget, which
             * triggers this focus restore. To prevent TV browser-synthesized ghost click
             * events from immediately triggering the newly focused Play/Pause button,
             * we trigger a 350ms lockout during which OSD click events are completely
             * discarded.
             *
             * TRACK TRANSITION EXCEPTION:
             * If a full track transition lockout is already in effect (set by updateItem
             * and timed-out by syncTracks), we do NOT override the longer 1500ms timer
             * with this short 350ms one. Allowing that overwrite is what previously
             * caused the skip-intro button on the next episode to become responsive
             * only 350ms after the track switch — well within remote key repeat range.
             * ========================================================================
             */
            if (!this._trackTransitionLockoutActive) {
                /*
                 * Normal focus restore path (no track switch in progress):
                 * set a 350ms lockout to absorb ghost clicks after a widget action.
                 */
                this._focusRestoreLockout = true;
                if (this._focusRestoreLockoutTimer) {
                    clearTimeout(this._focusRestoreLockoutTimer);
                }
                this._focusRestoreLockoutTimer = setTimeout(() => {
                    this._focusRestoreLockout = false;
                    this._focusRestoreLockoutTimer = null;
                }, 350);
            } else {
                /*
                 * Track transition lockout is in effect — syncTracks() owns the timer.
                 * Just ensure the flag is set; do NOT start a competing 350ms timer
                 * that would prematurely clear the lock before the new episode settles.
                 */
                this._focusRestoreLockout = true;
                log.debug('OSDController.restoreControlsFocus: skipping 350ms timer — track transition lockout is active');
            }

            /*
             * ========================================================================
             * DEFER DOM FOCUS TRANSITION:
             * Deferring the _updateFocus() call by 50ms ensures that all events of the
             * current Enter/Click event cycle are completely finished propagating
             * before the DOM focus is shifted to the playback controls.
             * ========================================================================
             */
            setTimeout(() => {
                this._updateFocus();
            }, 50);
        }

        // Resume normal auto-hide behaviour
        this.resetAutoHide();
    }


    _updateNavigationButtons() {
        if (!this._osdEl) return;

        // Synchronize skip button icons with user duration preferences
        this._updateSkipButtonIcons();

        const hasPrev = !this._config.localPlayback && playQueue.hasPrevious();
        const discoveringParts = !this._config.localPlayback && playQueue.pendingAdditionalParts &&
            (this._currentItem?.PartCount > 1 || this._currentItem?.PrimaryItemId);
        const hasNext = !this._config.localPlayback && (playQueue.hasNext() || discoveringParts);

        const prevBtn = this._osdEl.querySelector('[data-action="previousTrack"]');
        if (prevBtn) {
            if (hasPrev) {
                prevBtn.classList.remove('osd-btn-disabled');
                prevBtn.setAttribute('tabindex', '0');
            } else {
                prevBtn.classList.add('osd-btn-disabled');
                prevBtn.setAttribute('tabindex', '-1');
            }
        }

        const nextBtn = this._osdEl.querySelector('[data-action="nextTrack"]');
        if (nextBtn) {
            if (hasNext) {
                nextBtn.classList.remove('osd-btn-disabled');
                nextBtn.setAttribute('tabindex', '0');
            } else {
                nextBtn.classList.add('osd-btn-disabled');
                nextBtn.setAttribute('tabindex', '-1');
            }
        }

        const queueBtn = this._osdEl.querySelector('#osdQueueBtn');
        if (queueBtn) {
            const queueLength = !this._config.localPlayback && playQueue.getQueue ? playQueue.getQueue().length : 0;
            if (queueLength <= 1 && !discoveringParts) {
                queueBtn.classList.add('hidden');
                queueBtn.setAttribute('tabindex', '-1');
            } else {
                queueBtn.classList.remove('hidden');
                queueBtn.setAttribute('tabindex', '0');
            }
        }
    }

    _updateChapterButtons() {
        if (!this._osdEl || !this._player) return;

        const chapters = this._player.getChapters ? this._player.getChapters() : [];
        const hasChapters = chapters && chapters.length > 0;

        // Sync button enabled state and render/clear markers
        this._syncChapterButtonState(hasChapters);
        this._renderChapterMarkers();
    }

    /**
     * Enable or disable the lyrics button.
     * @param {boolean} available 
     */
    setLyricsAvailable(available) {
        if (!this._isAudio) return;
        const btn = this._osdEl.querySelector('#osdLyricsBtn');
        if (!btn) return;

        if (available) {
            btn.classList.remove('osd-btn-disabled', 'hidden');
            btn.tabIndex = 0;
        } else {
            btn.classList.add('osd-btn-disabled', 'hidden');
            btn.tabIndex = -1;
        }

        // Re-cache focusable elements since DOM structure changed
        this._cacheFocusableElements();
    }

    _renderChapterMarkers() {
        if (!this._osdEl || !this._player) return;

        const container = this._osdEl.querySelector('#osdChapterMarkers');
        if (!container) {
            // Container might not be in DOM yet if this is called early
            log.debug('#osdChapterMarkers not found, retrying in 500ms');
            setTimeout(() => this._renderChapterMarkers(), 500);
            return;
        }

        const chapters = this._player.getChapters ? this._player.getChapters() : [];
        const duration = this._player.getDurationTicks ? this._player.getDurationTicks() : 0;

        log.debug(`Rendering chapter markers. Count: ${chapters.length}, Duration: ${duration}`);

        if (!chapters.length || duration <= 0) {
            // If we have chapters but duration is 0, we MUST retry once we get duration
            if (chapters.length > 0 && duration === 0) {
                log.debug('Chapters found but duration is 0, will retry when duration changes');
            }
            container.innerHTML = '';
            return;
        }

        // Clear existing
        container.innerHTML = '';

        chapters.forEach((chapter, index) => {
            // First chapter is usually at 0, skipping it for visual clarity as the start is obvious
            if (index === 0 && (chapter.StartPositionTicks === 0 || !chapter.StartPositionTicks)) return;

            const percent = (chapter.StartPositionTicks / duration) * 100;
            if (percent > 0 && percent < 100) {
                const marker = document.createElement('div');
                marker.className = 'osd-chapter-marker';
                marker.style.left = `${percent}%`;
                container.appendChild(marker);
            }
        });

        log.debug(`Rendered ${container.children.length} markers`);

        /*
         * On slower devices (Tizen 5.0), the 'chaptersloaded' event from the player
         * can fire BEFORE OSDController has mounted and registered its listener,
         * leaving the chapter buttons permanently disabled even though chapters
         * are actually available. The seekbar markers render correctly because
         * _renderChapterMarkers() is also triggered by 'durationchange' and
         * 'loadedmetadata' — which always fire after mount.
         *
         * When we reach here, we know chapters are definitely loaded and valid
         * (we just rendered markers). Sync the button state so the buttons are
         * always consistent with what the seekbar shows, regardless of event ordering.
         */
        this._syncChapterButtonState(true);
    }

    /**
     * Enable or disable the prev/next chapter buttons without re-rendering markers.
     * Called from both _updateChapterButtons() and _renderChapterMarkers() so that
     * either code path can recover from missed or out-of-order events.
     * @param {boolean} enabled
     * @private
     */
    _syncChapterButtonState(enabled) {
        const prevChapterBtn = this._osdEl?.querySelector('[data-action="previousChapter"]');
        const nextChapterBtn = this._osdEl?.querySelector('[data-action="nextChapter"]');
        /* The dedicated chapters-list modal button — only enabled when chapters exist. */
        const chaptersModalBtn = this._osdEl?.querySelector('[data-action="chapters"]');

        // Music files generally do not have chapters, and we want to free up space on the OSD
        if (this._isAudio) {
            if (prevChapterBtn) {
                prevChapterBtn.classList.add('hidden');
                prevChapterBtn.setAttribute('tabindex', '-1');
            }
            if (nextChapterBtn) {
                nextChapterBtn.classList.add('hidden');
                nextChapterBtn.setAttribute('tabindex', '-1');
            }
            if (chaptersModalBtn) {
                chaptersModalBtn.classList.add('hidden');
                chaptersModalBtn.setAttribute('tabindex', '-1');
            }
            return;
        }

        if (enabled) {
            prevChapterBtn?.classList.remove('osd-btn-disabled');
            prevChapterBtn?.setAttribute('tabindex', '0');
            nextChapterBtn?.classList.remove('osd-btn-disabled');
            nextChapterBtn?.setAttribute('tabindex', '0');
            chaptersModalBtn?.classList.remove('hidden', 'osd-btn-disabled');
            chaptersModalBtn?.setAttribute('tabindex', '0');
        } else {
            prevChapterBtn?.classList.add('osd-btn-disabled');
            prevChapterBtn?.setAttribute('tabindex', '-1');
            nextChapterBtn?.classList.add('osd-btn-disabled');
            nextChapterBtn?.setAttribute('tabindex', '-1');
            chaptersModalBtn?.classList.add('hidden', 'osd-btn-disabled');
            chaptersModalBtn?.setAttribute('tabindex', '-1');
        }
    }

    hide() {
        this._clearSeekState();
        this._cancelDownHold();
        this._clearBackgroundClickTimeout();
        // Don't hide if a modal menu is open
        if (this.isModalOpen) return;

        if (this._osdMainEl) this._osdMainEl.classList.add('osd-hidden');
        if (this._osdEl) this._osdEl.classList.add('osd-is-hidden');
        this._isOsdVisible = false;

        /*
         * Set a 1200ms cooldown window to suppress instant pointer wakeups.
         * Prevents air-mouse gyroscopic micro-movements on physical button release
         * from immediately undoing the dismissal action.
         */
        this._mouseWakeLockoutUntil = Date.now() + 1200;

        /*
         * ====================================================================
         * SUBTITLE RESTORE ON OSD HIDE
         * ====================================================================
         * Remove the 'osd-active' class so subtitles smoothly glide back down
         * to their baseline positions using fluid spring easing curves.
         * ====================================================================
         */
        this._syncSubtitleDodgeState();

        // Clear Magic Cursor hover when hiding
        this._clearMagicHover();

        // Clear seekbar active state when hiding
        this._osdSliderRowEl?.classList.remove('seekbar-active');
        this._osdBottomEl?.classList.remove('seekbar-active');

        // Potential timer stop: only stop if no menus or overlays are currently
        // active and requiring background updates (like PlaybackInfo).
        if (!this.activeMenu && !this.upNextDialog?.isVisible) {
            this._stopUpdates();
        }

        if (this._autoHideTimer) clearTimeout(this._autoHideTimer);

        /*
         * FOCUS RESTORE — pre-park focus based on user preference.
         *
         * The root problem: on Tizen (and some WebOS) runtimes, pressing OK/Enter
         * while the OSD is hidden generates a ghost click on the DOM-focused element
         * (whatever was last focused before the OSD hid). There is no reliable way
         * to swallow this click after the fact — blur(), e.preventDefault() and
         * capture-phase listeners all arrive too late or are ignored by the platform.
         *
         * The only reliable fix is to ensure the DOM-focused element is ALREADY
         * Play/Pause by the time the user presses OK. Then the ghost click just
         * toggles play/pause, which is the correct and expected behaviour.
         *
         *   'always'  → park focus immediately on hide.
         *   'timeout' → park focus after 10 s via a standalone one-shot timer
         *               (outside the update loop — _stopUpdates() above is unaffected).
         *               show() cancels this timer if the user returns early.
         *   'remember'→ leave focus wherever it is (original behaviour).
         */

        // Cancel any previous pending timer before possibly starting a new one
        if (this._focusResetTimer) {
            clearTimeout(this._focusResetTimer);
            this._focusResetTimer = null;
        }

        // Exception: Do not park focus if the subtitle offset is pinned
        if (this.activeMenu === this.subtitleOffset && PlayerSettings.get('keepFocusOnSubtitleOffset')) {
            return;
        }

        /*
         * Exception: Do not park focus if the Up Next dialog is visible.
         * The dialog stays visible in the corner while the main OSD controls hide.
         * Parking focus on Play/Pause or the seekbar while Up Next is visible would cause
         * subsequent OK/Enter remote presses to toggle playback instead of triggering Play Now.
         */
        if (this.upNextDialog?.isVisible) {
            return;
        }

        // Exception: Do not park focus if a plugin widget currently holds focus
        // (overlay row / Row -1). The widget stays visible even when the main OSD
        // controls hide — e.g. the skip-intro button floats above the video
        // independently. Resetting focus to play/pause here would cause the NEXT
        // OK/Enter press (intended for the widget) to fire togglePlay instead.
        // A plugin list is different: it hides with the controls and has nothing to press.
        if (this._currentFocusRow === -1) {
            if (!this._isInPluginList(this._getFocusedOverlayElement())) return;
            this._resetFocusToPlayPause();
        }

        const mode = PlayerSettings.get('osdFocusRestoreMode') || 'always';

        if (mode === 'always') {
            // Park immediately — next OK press ghost-click hits Play/Pause
            this._resetFocusToPlayPause();
        } else if (mode === 'timeout') {
            // Park after 10 s. One-shot timer, cancelled by show() if OSD reveals early.
            this._focusResetTimer = setTimeout(() => {
                this._focusResetTimer = null;
                this._resetFocusToPlayPause();
            }, 10_000);
        } else if (mode === 'seekbar') {
            // Park immediately on the seekbar
            this._resetFocusToSeekbar();
        }
        // 'remember' → do nothing, focus stays on the last button
    }

    /**
     * Moves focus state to the Play/Pause button and updates the DOM.
     *
     * Called by hide() for 'always' mode, and by the timeout timer for
     * 'timeout' mode. Safe to call while the OSD is hidden — _updateFocus()
     * will move DOM focus (via btn.focus()) to Play/Pause so that any
     * subsequent OK/Enter ghost click fires on the correct element.
     *
     * @private
     */
    _resetFocusToPlayPause() {
        // Guard: never steal focus from Up Next dialog if it is active
        if (this.upNextDialog?.isVisible) return;

        this._currentFocusRow = 1;
        const playIdx = this._findActionIndex('togglePlay');
        if (playIdx !== -1) this._currentFocusIndex = playIdx;
        this._updateFocus();
    }

    /**
     * Moves focus state to the Position Slider (seekbar) and updates the DOM.
     *
     * Called by hide() for 'seekbar' mode. Safe to call while the OSD is hidden.
     * @private
     */
    _resetFocusToSeekbar() {
        // Guard: never steal focus from Up Next dialog if it is active
        if (this.upNextDialog?.isVisible) return;

        this._currentFocusRow = 2; // Position Slider row
        this._currentFocusIndex = 0;
        this._updateFocus();
    }

    resetAutoHide() {
        if (this._autoHideTimer) clearTimeout(this._autoHideTimer);
        // Do not auto-hide if a modal menu is open
        if (this.isModalOpen || this._seekRequiresConfirmation) return;

        this._autoHideTimer = setTimeout(() => this.hide(), this._config.autoHideDelay);
    }

    /**
     * ========================================================================
     * DYNAMIC OSD LAYOUT MODE LIVE APPLICATION
     * ========================================================================
     * Synchronizes the active DOM and visual presentation of the player overlay
     * when the OSD layout mode changes dynamically at runtime (e.g. via remote
     * button shortcut toggles between Stealth and previous layout modes).
     *
     * State Handlers:
     * - 'hidden' (Stealth Mode): Immediately adds 'osd-layout-hidden' to suppress
     *   all Layer 1 playback controls, timeline, and metadata. Aborts active
     *   down-hold animations and forces the OSD into a hidden state.
     * - 'left' / 'centered': Removes the 'osd-layout-hidden' suppressive styling,
     *   re-arms the OSD visibility pipeline, and focuses the primary Play/Pause
     *   action button to provide instant, reassuring tactile feedback.
     * ========================================================================
     * @param {string} newLayout - Target layout identifier ('hidden', 'left', 'centered')
     */
    updateLayoutMode(newLayout) {
        // Guard against calls prior to DOM instantiation or teardown
        if (!this._osdEl) return;

        log.info(`OSDController: Dynamically applying layout mode switch to "${newLayout}"`);

        // Check target presentation mode
        if (newLayout === 'hidden') {
            // Apply stealth suppressing class on the root OSD container element
            this._osdEl.classList.add('osd-layout-hidden');

            // Abort any ongoing 2-second hold gesture tracking cleanly
            this._cancelDownHold();

            // Dismiss the active Layer 1 display immediately if currently visible
            if (this._isOsdVisible) {
                this.hide();
            }
        } else {
            // Remove stealth class to restore normal interactive presentation
            this._osdEl.classList.remove('osd-layout-hidden');

            // Bring up the restored controls with focus on Play/Pause for visual confirmation
            this.show();
            this.showAndFocusPlayPause();
        }
    }

    closeMenu() {
        if (this.activeMenu) {
            const menu = this.activeMenu;
            menu.hide();
            this.activeMenu = null;

            // Refresh cache before restoring focus
            this._cacheFocusableElements();

            this.show(); // Restore OSD visibility

            // Lock out enter/click inputs for 350ms to absorb any ghost key presses or trailing clicks
            this._focusRestoreLockout = true;
            if (this._focusRestoreLockoutTimer) {
                clearTimeout(this._focusRestoreLockoutTimer);
            }
            this._focusRestoreLockoutTimer = setTimeout(() => {
                this._focusRestoreLockout = false;
                this._focusRestoreLockoutTimer = null;
            }, 350);
        }
    }

    togglePlaybackInfo(show) {
        if (show) {
            this.activeMenu = this.playbackInfo;
            this.playbackInfo.toggle(true);
            this._cacheFocusableElements();

            // Force focus to overlay (Close button usually index 0)
            this._currentFocusRow = -1;
            const closeIdx = this._cachedOverlayRow.findIndex(el => el.classList.contains('playback-info-close'));
            this._currentFocusIndex = closeIdx !== -1 ? closeIdx : 0;
            this._updateFocus();
        } else {
            if (this.activeMenu === this.playbackInfo) {
                this.activeMenu = null;
            }
            this.playbackInfo.toggle(false);
            this._cacheFocusableElements();

            // Ensure OSD is visible when returning from menu
            this.show();

            // Restore focus to Controls (Row 1) -> Play/Pause
            this._currentFocusRow = 1;
            const playIdx = this._findActionIndex('togglePlay');
            if (playIdx !== -1) this._currentFocusIndex = playIdx;

            this._focusRestoreLockout = true;
            if (this._focusRestoreLockoutTimer) {
                clearTimeout(this._focusRestoreLockoutTimer);
            }
            this._focusRestoreLockoutTimer = setTimeout(() => {
                this._focusRestoreLockout = false;
                this._focusRestoreLockoutTimer = null;
            }, 350);

            setTimeout(() => {
                this._updateFocus();
            }, 50);
        }
    }

    toggleSubtitleOffset(show) {
        if (show) {
            this.activeMenu = this.subtitleOffset; // Enable key delegation
            this.subtitleOffset.toggle(true);
            this._cacheFocusableElements();

            // Force focus to overlay (Slider usually index 1, Close index 0)
            this._currentFocusRow = -1;
            // Default directly to the slider for instant D-pad left/right adjustments
            const sliderIdx = this._cachedOverlayRow.findIndex(
                el => el.id === 'osdOffsetSlider' || el.classList.contains('osd-offset-slider') || el.classList.contains('osd-slider')
            );
            this._currentFocusIndex = sliderIdx !== -1 ? sliderIdx : 0;
            this._updateFocus();
        } else {
            if (this.activeMenu === this.subtitleOffset) {
                this.activeMenu = null;
            }
            this.subtitleOffset.toggle(false);
            this._cacheFocusableElements();

            // Ensure OSD is visible when returning from menu
            this.show();

            // Restore focus (e.g. to settings button or options)
            // If we came from Options -> Settings -> Offset, Settings is closed.
            // Focus should go back to OSD -> Play/Pause
            this._currentFocusRow = 1; // Controls
            const playIdx = this._findActionIndex('togglePlay');
            if (playIdx !== -1) this._currentFocusIndex = playIdx;

            this._focusRestoreLockout = true;
            if (this._focusRestoreLockoutTimer) {
                clearTimeout(this._focusRestoreLockoutTimer);
            }
            this._focusRestoreLockoutTimer = setTimeout(() => {
                this._focusRestoreLockout = false;
                this._focusRestoreLockoutTimer = null;
            }, 350);

            setTimeout(() => {
                this._updateFocus();
            }, 50);
        }
    }

    toggleSubtitleQuickSettings(force) {
        if (force === undefined) {
            force = !this.subtitleQuickSettings.isVisible;
        }

        if (force) {
            this.subtitleQuickSettings.open();
            this.activeMenu = this.subtitleQuickSettings;
        } else {
            this.subtitleQuickSettings.hide();
            if (this.activeMenu === this.subtitleQuickSettings) {
                this.activeMenu = null;
            }
            this.show();
            this._updateFocus();
        }
    }


    toggleAspectRatioMenu(force) {
        if (force === undefined) {
            force = !this.aspectRatioMenu.isVisible;
        }

        if (force) {
            this.aspectRatioMenu.open();
            this.activeMenu = this.aspectRatioMenu;
        } else {
            this.aspectRatioMenu.hide();
            if (this.activeMenu === this.aspectRatioMenu) {
                this.activeMenu = null;
            }
            this.show();
            this._updateFocus();
        }
    }

    toggleSettings(force) {
        if (force === undefined) {
            force = !this.settingsMenu.isVisible;
        }

        if (force) {
            this.settingsMenu.open();
            this.activeMenu = this.settingsMenu;
        } else {
            this.settingsMenu.hide();
            if (this.activeMenu === this.settingsMenu) {
                this.activeMenu = null;
            }
            this.show();
            this._updateFocus();
        }
    }

    togglePlaybackModeMenu(force) {
        if (force === undefined) {
            force = !this.playbackModeMenu.isVisible;
        }

        if (force) {
            this.playbackModeMenu.open();
            this.activeMenu = this.playbackModeMenu;
        } else {
            this.playbackModeMenu.hide();
            if (this.activeMenu === this.playbackModeMenu) {
                this.activeMenu = null;
            }
            this.show();
            this._updateFocus();
        }
    }

    /**
     * Called by PlayerPage._onPlaying() every time playback begins (including
     * after a track-to-track transition). When a track switch has occurred,
     * this starts the 1.5-second input lockout countdown to absorb any ghost
     * key presses from the remote that triggered the transition.
     *
     * Design:
     *   updateItem() sets _focusRestoreLockout = true with NO timer because the
     *   loading duration is unknown. syncTracks() fires once the player emits
     *   'playing' (media is live), and only then starts the timed release.
     *
     *   CRITICAL: _trackTransitionLockoutActive must remain TRUE for the entire
     *   1500ms window. Clearing it early would let restoreControlsFocus() see a
     *   false flag and overwrite the 1500ms timer with a shorter 350ms one.
     *   It is cleared inside the timer callback when the window expires.
     */
    syncTracks() {
        if (!this._player) return;

        if (this._trackTransitionLockoutActive) {
            log.info('OSDController.syncTracks: New track playing — starting 1500ms input lockout');

            /* Cancel any existing stale timer before starting the authoritative one */
            if (this._focusRestoreLockoutTimer) {
                clearTimeout(this._focusRestoreLockoutTimer);
            }

            /* Lock out enter/click inputs for 1.5 seconds from playback start */
            this._focusRestoreLockout = true;
            this._focusRestoreLockoutTimer = setTimeout(() => {
                this._focusRestoreLockout = false;
                this._focusRestoreLockoutTimer = null;
                /* Now safe to clear — restoreControlsFocus guard can relax */
                this._trackTransitionLockoutActive = false;
                log.info('OSDController.syncTracks: Transition lockout cleared — widgets re-enabled');
            }, 1500);
        }

        if (this._player.getCurrentAudioStreamIndex) {
            const idx = this._player.getCurrentAudioStreamIndex();
            if (idx !== undefined && idx !== null) this._currentAudioIndex = idx;
        }
        if (this._player.getCurrentSubtitleStreamIndex) {
            const idx = this._player.getCurrentSubtitleStreamIndex();
            if (idx !== undefined && idx !== null) this._currentSubtitleIndex = idx;
        }
        if (this._player.getCurrentSecondarySubtitleStreamIndex) {
            const idx = this._player.getCurrentSecondarySubtitleStreamIndex();
            if (idx !== undefined && idx !== null) this._currentSecondarySubtitleIndex = idx;
        }

        /*
         * ====================================================================
         * Subtitle Dodging Hygiene on Track Synchronization
         * ====================================================================
         * Whenever tracks are synchronized (e.g. on playback start or track switch),
         * verify if OSD controls are hidden. If hidden, ensure 'osd-active' is
         * removed to prevent text subtitles from rendering at an elevated offset.
         * ====================================================================
         */
        if (!this._isOsdVisible) {
            const pageEl = this._playerPage?.el || document.querySelector('.player-page');
            if (pageEl) {
                pageEl.classList.remove('osd-active');
            }
            const playerContainer = document.getElementById('player-container');
            if (playerContainer) {
                playerContainer.classList.remove('osd-active');
            }
        }
    }

    // ===================================
    // Input Handling
    // ===================================

    _bindKeyEvents() {
        this._onSeekKeyUp = (e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.keyCode === 37 || e.keyCode === 39) {
                this._resetSeekHold();
            }
        };
        document.addEventListener('keyup', this._onSeekKeyUp, true);

        // Cancel 2-second hold down on key release
        this._onStealthKeyUp = (e) => {
            if (e.key === 'ArrowDown' || e.keyCode === 40) {
                this._cancelDownHold();
            }
        };
        document.addEventListener('keyup', this._onStealthKeyUp, true);

        // COLOR BUTTONS (Red, Green, Yellow, Blue)
        // Instantly reveal player controls in stealth mode without holding Down.
        const handleColorButtonReveal = (color, e) => {
            // Suppress automatic reveal if this event was already consumed by RemoteButtonManager
            if (e && (e.defaultPrevented || e._remoteActionHandled)) {
                return false;
            }

            // Check if this specific color key is mapped to an intentional custom layout toggle
            const capColor = color.charAt(0).toUpperCase() + color.slice(1);
            const mappedAction = storage.getItem(`pref:remote${capColor}Action`) || 'none';
            if (mappedAction === 'playerToggleOsdLayout' || mappedAction === 'playerToggleStealth') {
                return false;
            }

            if (PlayerSettings.get('osdColorButtonsReveal') !== false &&
                PlayerSettings.get('osdLayout') === 'hidden' &&
                !this._isOsdVisible) {
                log.info(`OSDController: Color button (${color}) pressed in stealth mode, revealing Layer 1`);
                this._cancelDownHold();
                this.show();
                this.showAndFocusPlayPause();
                if (e) {
                    e.preventDefault();
                    e.stopPropagation();
                }
                return true;
            }
            return false;
        };

        this.on('key:red', (e) => handleColorButtonReveal('red', e));
        this.on('key:green', (e) => handleColorButtonReveal('green', e));
        this.on('key:yellow', (e) => handleColorButtonReveal('yellow', e));
        this.on('key:blue', (e) => handleColorButtonReveal('blue', e));

        // Listen for live OSD layout preference changes triggered via shortcuts or settings
        this.on('pref:osdLayout', (newLayout) => {
            this.updateLayoutMode(newLayout);
        });
        // ENTER
        this.on('key:enter', (e) => {
            // Conditionally prevent default inside handleInput based on what is focused
            this.handleInput('enter', e);
        });

        // DIRECTIONAL
        this.on('key:up', (e) => {
            e?.preventDefault();
            this.handleInput('up');
        });
        this.on('key:down', (e) => {
            e?.preventDefault();
            this.handleInput('down');
        });
        this.on('key:left', (e) => {
            e?.preventDefault();
            this.handleInput('left', e);
        });
        this.on('key:right', (e) => {
            e?.preventDefault();
            this.handleInput('right', e);
        });

        // MEDIA KEYS (Play, Pause, stop, etc) are handled by PlayerPage.js
        // to ensure server reporting is preserved and to avoid double-firing.
        // The OSD is notified via direct method calls or internal state updates.

        this.on('key:options', (e) => {
            e?.preventDefault();
            this._executeAction('settings');
        });
        this.on('key:info', (e) => {
            e?.preventDefault();
            this._executeAction('playbackInfo');
        });
    }

    handleInput(key, e) {
        // ====================================================================
        // INPUT PROCESSING TRANSITION & ERROR GUARD
        // ====================================================================
        // If the playback error overlay is visible, or if parent PlayerPage is switching,
        // swallow OSD inputs so focus remains on the error modal options.
        // ====================================================================
        const errorEl = document.getElementById('player-error');
        if (errorEl && !errorEl.classList.contains('hidden')) {
            log.debug('OSDController: Ignoring input key event while player error screen is active:', key);
            return true;
        }

        if (this._playerPage && this._playerPage._isSwitching) {
            if (this.confirmExitModal?.isVisible) return this.confirmExitModal.handleKey(key);
            if (key === 'back') {
                e?.preventDefault();
                return this._playerPage.onBack();
            }
            log.debug('OSDController: Ignoring input key event during active track switch:', key);
            return true;
        }

        /*
         * ========================================================================
         * TIMELINE SEEK CONFIRMATION & GHOST REPEAT GUARD
         * ========================================================================
         * TV remotes can repeat keydown events for Enter, Play, Pause, or Play/Pause
         * without sending distinct keyup events. If a seek confirmation was just
         * committed, consume the rest of the confirmation burst for 800ms so it does
         * not accidentally toggle play/pause immediately after jumping.
         * ========================================================================
         */
        const isConfirmSeekKey = key === 'enter' || key === 'play' || key === 'playPause' || key === 'pause';
        if (isConfirmSeekKey && this._seekConfirmTime !== null) {
            const repeated = e?.repeat || Date.now() - this._seekConfirmTime < 800;
            this._seekConfirmTime = repeated ? Date.now() : null;
            if (repeated) {
                e?.preventDefault();
                return true;
            }
        } else if (!isConfirmSeekKey) {
            this._seekConfirmTime = null;
        }

        /*
         * Cancel pending preview scrub when pressing Back.
         * Restores player state to where it was before scrubbing started.
         */
        if (this._seekRequiresConfirmation && key === 'back') {
            e?.preventDefault();
            return this._handleBack();
        }

        /*
         * ========================================================================
         * MULTI-KEY SEEK CONFIRMATION COMMIT (EXPLICIT & HIDDEN NORMAL MODE)
         * ========================================================================
         * When timeline preview seeking is active on the seekbar (Row 2), users
         * can confirm the jump using either OK/Enter, or dedicated media playback
         * buttons (Play, Pause, Play/Pause).
         *
         * In explicit confirmation mode ('confirmSeekWithOK'), this commits the scrub.
         * In default / normal mode, this functions as a "hidden confirm": when
         * users press OK while debounced seeking is active, it immediately commits
         * the jump to targetTicks rather than toggling play/pause at the old position
         * (which previously caused playback to resume while seeking was still pending).
         *
         * Behavior:
         *   - 'play' / 'playPause': Jumps to target and forces playback to resume.
         *   - 'pause': Jumps to target and keeps playback paused.
         *   - 'enter': Jumps to target and restores the initial playback state.
         * ========================================================================
         */
        if (this.hasPendingSeekConfirmation() && isConfirmSeekKey && (this._seekRequiresConfirmation || this._currentFocusRow === 2)) {
            return this.confirmPendingSeek(key, e);
        }

        const wasHidden = !this._isOsdVisible;

        // Delegate to modal menu first (TrackMenu, SettingsMenu)
        if (this.isModalOpen) {
            if (this.activeMenu.handleKey(key)) return true;

            // If a modal is open, we consume all directional/enter/back keys 
            // even if the menu didn't explicitly handle it (to prevent OSD background move)
            if (['up', 'down', 'left', 'right', 'enter', 'back'].includes(key)) return true;
        }

        // Special case for LyricsMenu: Since we intentionally leave _currentFocusRow at 1
        // to keep the "Lyrics" button highlighted, the Row -1 check above won't catch it.
        // If LyricsModal is active, give it first dibs on all navigational input.
        if (this.activeMenu === this.lyricsModal && ['up', 'down', 'left', 'right', 'enter', 'back'].includes(key)) {
            if (this.lyricsModal.handleKey(key)) return true;
        }

        // Show OSD on Enter press if hidden (Directional keys fall through to _navigate)
        if (wasHidden && key === 'enter') {
            /*
             * ========================================================================
             * STEALTH LAYOUT ENTER / OK INTERCEPTION
             * ========================================================================
             * In stealth mode, actions must not reveal Layer 1.
             * If an overlay widget (Row -1: Skip Intro, Skip Outro, Up Next dialog)
             * is visible and claimed focus, Enter immediately executes its action.
             * Otherwise, Enter cleanly toggles play/pause with the transient HUD
             * without exposing the timeline, controls, or metadata.
             * ========================================================================
             */
            if (PlayerSettings.get('osdLayout') === 'hidden') {
                /*
                 * A skip prompt that is on screen and highlighted owns the press, because
                 * stealth mode never reveals the controls - the press would otherwise
                 * silently toggle playback instead of skipping.
                 */
                if (this._currentFocusRow === 1) {
                    const stealthCta = this._getHighlightedSkipPrompt();
                    if (stealthCta) {
                        stealthCta.click();
                        return true;
                    }
                }

                if (this._currentFocusRow === -1) {
                    const focusedEl = this._getFocusedOverlayElement();
                    if (this._isConnected(focusedEl) && (
                        focusedEl.closest('.plugin-widget.visible') ||
                        focusedEl.closest('.upnext-dialog.visible') ||
                        focusedEl.closest('.osd-offset-popup.visible') ||
                        focusedEl.closest('.playback-info-overlay.visible') ||
                        focusedEl.closest('.playback-info-popup.visible')
                    )) {
                        focusedEl.click();
                        return true;
                    }
                }

                if (e) {
                    e.preventDefault();
                    e.stopPropagation();
                }

                const wasPaused = this._player?.isPaused?.();
                if (this._player?.togglePlay) {
                    this._player.togglePlay();
                }
                this.showStealthHud(wasPaused ? 'play' : 'pause');
                return true;
            }

            /*
             * ========================================================================
             * GHOST KEY LOCKOUT GUARD:
             * Discards any wake-up Enter key events received during the active 350ms
             * lockout window. This blocks rapid TV key bounces or repeat inputs from
             * waking the OSD and triggering double executions.
             * ========================================================================
             */
            if (this._focusRestoreLockout) {
                log.info('OSDController: Discarding wake-up enter key event during focus restore lockout window');
                if (e) e.preventDefault();
                return true;
            }

            if (e) e.preventDefault();
            /*
             * Remember the highlighted skip prompt BEFORE show()/_updateFocus() re-apply the
             * highlight: _updateFocus() clears every .focused class first, so a prompt that was
             * highlighted while the OSD was hidden would no longer be recognisable afterwards.
             * See _getHighlightedSkipPrompt() for why this can happen while the controls row
             * owns the focus.
             */
            const wakeSkipCta = this._currentFocusRow === 1 ? this._getHighlightedSkipPrompt() : null;

            this.show();
            this._updateFocus();

            /*
             * ========================================================================
             * UNIFIED KEYBOARD OK/ENTER DISPATCH WHEN WAKING OSD
             * ========================================================================
             * When the OSD is hidden, pressing OK/Enter must wake the OSD and
             * immediately execute the action of whatever holds the pre-parked focus.
             * Since we discard the TV browser's synthesized ghost clicks globally
             * to prevent double-execution, we must execute the focused action
             * entirely in JavaScript during the wake-up sequence.
             *
             * EXCEPTION: when the "okShowOsdOnly" setting is enabled, this
             * dispatch is skipped for the main OSD rows (Play/Pause, seekbar, back)
             * so the first OK press only reveals the controls — the user must press
             * OK again once the desired button holds focus. Overlay widgets (Row -1,
             * e.g. skip-intro/up-next) are unaffected: those are transient prompts
             * where OK is expected to act immediately.
             * ========================================================================
             */
            const showOsdOnly = PlayerSettings.get('okShowOsdOnly') === true;

            /* The user selected the prompt, so dispatch it before the row handling below. */
            if (wakeSkipCta) {
                wakeSkipCta.click();
                return true;
            }

            if (this._currentFocusRow === -1) {
                // Overlay row (Row -1): a plugin widget (e.g. skip-intro) holds focus.
                // The widget's container has a click listener registered by PluginWidgetHost
                // that routes to the widget's onSelect() callback — so clicking the
                // focused button is sufficient to dispatch the action correctly.
                // We do NOT fall through to togglePlay; the widget owns this press.
                const focusedEl = this._getFocusedOverlayElement();
                /*
                 * ====================================================================
                 * HIDDEN WIDGET & OVERLAY VISIBILITY GUARD
                 * ====================================================================
                 * If the overlay widget (such as Skip Outro or Up Next dialog) that
                 * claimed focus has since been hidden (e.g., episode transitioned or
                 * dismissed), the focused element might either be detached or hidden.
                 * We must only route the click action if the element remains connected
                 * to the active DOM tree and resides inside a visible overlay context.
                 *
                 * Built-in overlay widgets (like Up Next, Subtitle Offset, and Playback
                 * Info) are checked along with plugin widgets using their active classes.
                 * If the target is invalid, we fall back to controls recovery.
                 * ====================================================================
                 */
                if (this._isConnected(focusedEl) && (
                    focusedEl.closest('.plugin-widget.visible') ||
                    focusedEl.closest('.upnext-dialog.visible') ||
                    focusedEl.closest('.osd-offset-popup.visible') ||
                    focusedEl.closest('.playback-info-overlay.visible') ||
                    focusedEl.closest('.playback-info-popup.visible')
                )) {
                    focusedEl.click();
                    return true;
                }

                // Widget is hidden/gone — recover: reset row to controls and
                // execute play/pause as the user's intent for this wakeup press
                // (unless the wake-up press is only supposed to show the controls).
                this._currentFocusRow = 1;
                const playIdx = this._findActionIndex('togglePlay');
                if (playIdx !== -1) this._currentFocusIndex = playIdx;
                this._updateFocus();
                if (!showOsdOnly) this._executeAction('togglePlay');
            } else if (this._currentFocusRow === 2) {
                // Seekbar row: OK = toggle play/pause
                if (!showOsdOnly) this._executeAction('togglePlay');
            } else if (this._currentFocusRow === 1) {
                // Controls row: execute focused action (e.g. play/pause or subtitles)
                if (!showOsdOnly) {
                    const controls = this._getControls();
                    const btn = controls[Math.min(this._currentFocusIndex, controls.length - 1)];
                    if (btn?.dataset?.action) {
                        this._executeAction(btn.dataset.action);
                    }
                }
            } else if (this._currentFocusRow === 0) {
                // Header row (back button)
                if (!showOsdOnly) {
                    const btn = this._cachedHeaderRow[0];
                    if (btn?.dataset?.action) {
                        this._executeAction(btn.dataset.action);
                    } else {
                        this._executeAction('exit');
                    }
                }
            }

            return true;
        }

        // Delegate to active 2nd-layer widget if focus is on Row -1 AND
        // the currently focused element belongs to that widget and is visible.
        // Without the second check, pressing Right on the skip-outro button
        // (also in Row -1) would be incorrectly forwarded to the Up Next dialog
        // because activeMenu is set to upNextDialog for the whole session.
        if (this._currentFocusRow === -1 && this.activeMenu && this.activeMenu.isVisible && !this.activeMenu.isModal) {
            const focusedEl = this._getFocusedOverlayElement();
            const menuOwnsElement = !this.activeMenu.$el || (focusedEl && this.activeMenu.$el.contains(focusedEl));
            if (menuOwnsElement && this.activeMenu.handleKey(key)) return true;
        }



        // Internal OSD Nav
        switch (key) {
            case 'up': return this._navigate('up');
            case 'down': return this._navigate('down');
            case 'left': return this._navigate('left', e);
            case 'right': return this._navigate('right', e);
            case 'back': return this._handleBack();
            case 'enter': {
                /*
                 * ========================================================================
                 * GHOST KEY LOCKOUT GUARD:
                 * Discards any standard Enter key events received during the active 350ms
                 * lockout window. This blocks rapid TV key bounces or repeat inputs from
                 * triggering double executions.
                 * ========================================================================
                 */
                if (this._focusRestoreLockout) {
                    log.info('OSDController: Discarding enter key event during focus restore lockout window');
                    if (e) {
                        e.preventDefault();
                        e.stopPropagation();
                    }
                    return true;
                }

                /*
                 * On TV hardware, pressing OK synthesizes a click at clientX=0, clientY=0.
                 * The OSD click handler uses elementsFromPoint(clientX, clientY) to resolve
                 * the target — but (0,0) is the top-left corner of the viewport, nowhere near
                 * any OSD element. As a result, button presses and slider resets all fail.
                 *
                 * Fix: handle OK entirely in JS for all rows, never relying on the synthesized click.
                 */
                if (e) {
                    e.preventDefault();
                    e.stopPropagation();
                }

                if (this._currentFocusRow === -1) {
                    // Overlay row (Row -1): plugin widget holds focus.
                    // Click the focused button directly in JavaScript.
                    const focusedEl = this._getFocusedOverlayElement();
                    /*
                     * ====================================================================
                     * HIDDEN WIDGET & OVERLAY VISIBILITY GUARD
                     * ====================================================================
                     * Only dispatch the synthetic click action if the focused element is
                     * connected to the DOM and resides inside a visible overlay widget.
                     * This ensures built-in overlays (Up Next, Subtitle Offset, and
                     * Playback Info) handle Enter key clicks correctly on TV adapters.
                     * ====================================================================
                     */
                    if (this._isConnected(focusedEl) && (
                        focusedEl.closest('.plugin-widget.visible') ||
                        focusedEl.closest('.upnext-dialog.visible') ||
                        focusedEl.closest('.osd-offset-popup.visible') ||
                        focusedEl.closest('.playback-info-overlay.visible') ||
                        focusedEl.closest('.playback-info-popup.visible')
                    )) {
                        focusedEl.click();
                        return true;
                    }

                    // Widget is hidden/gone — recover to controls row so the
                    // subsequent row checks below will dispatch correctly.
                    this._currentFocusRow = 1;
                    const recoverPlayIdx = this._findActionIndex('togglePlay');
                    if (recoverPlayIdx !== -1) this._currentFocusIndex = recoverPlayIdx;
                    this._updateFocus();
                }

                if (this._currentFocusRow === 2) {
                    // Seekbar row: OK = toggle play/pause
                    this._executeAction('togglePlay');
                    return true;
                }

                if (this._currentFocusRow === 1) {
                    // Controls row: activate the currently focused button's action directly
                    const controls = this._getControls();
                    const btn = controls[Math.min(this._currentFocusIndex, controls.length - 1)];
                    if (btn?.dataset?.action) {
                        this._executeAction(btn.dataset.action);
                        return true;
                    }
                }

                if (this._currentFocusRow === 0) {
                    // Header row (back button)
                    const btn = this._cachedHeaderRow[0];
                    if (btn?.dataset?.action) {
                        this._executeAction(btn.dataset.action);
                    } else {
                        this._executeAction('exit');
                    }
                    return true;
                }

                break;
            }
        }

        // Media keys
        if (key === 'play' || key === 'playPause') {
            this.show(); // Always show/reset timer

            // Only force focus to Play button if OSD was previously hidden
            if (wasHidden) {
                this._currentFocusRow = 1;
                const playIdx = this._findActionIndex('togglePlay');
                if (playIdx !== -1) this._currentFocusIndex = playIdx;
                this._updateFocus();
            }

            if (key === 'playPause') {
                this._executeAction('togglePlay');
            } else {
                if (this._player.unpause) this._player.unpause();
                else if (this._player.play) this._player.play();
                this.updatePlayPauseButton();
            }
            return true;
        }
        if (key === 'pause') {
            this.show();
            if (this._player.pause) this._player.pause();
            this.updatePlayPauseButton();
            return true;
        }
        if (key === 'fastForward') {
            this._executeAction('fastForward');
            return true;
        }
        if (key === 'rewind') {
            this._executeAction('rewind');
            return true;
        }

        return false;
    }

    _navigate(direction, e) {
        if (this._seekRequiresConfirmation && (direction === 'up' || direction === 'down')) {
            this._clearSeekState();
            this._updateState();
        }
        // When the user picks up the D-pad, clear any Magic Cursor hover state
        // so the two input methods don't visually conflict.
        this._clearMagicHover();

        const wasHidden = !this._isOsdVisible;
        const seekWithArrows = PlayerSettings.get('seekWithArrows') !== false;

        // First D-pad press always reveals OSD if hidden (except in stealth mode)
        // User requested single-press move: trigger show AND allow navigation to proceed.
        if (wasHidden) {
            /*
             * ====================================================================
             * STEALTH LAYOUT REMOTE NAVIGATION (Layer 1 Hidden)
             * ====================================================================
             * In the stealth layout, directional keys should not wake up Layer 1:
             * - Left / Right: routes through the unified debounced seek pipeline
             *   (_performDebouncedSeek) so playback is cleanly paused during scrub,
             *   repeated inputs are grouped, and the hardware seek resumption
             *   gate is honored (no stray frames or audio during demuxing).
             * - Down: starts / maintains 2-second hold tracking to reveal OSD.
             * - Up: suppressed while hidden so Layer 1 stays invisible.
             * ====================================================================
             */
            if (PlayerSettings.get('osdLayout') === 'hidden') {
                if (direction === 'left' || direction === 'right') {
                    // Resolve user-configured skip backward or forward duration in seconds
                    const stepSeconds = (PlayerSettings.get(direction === 'left' ? 'skipBackLength' : 'skipForwardLength') || 10000) / 1000;
                    // Convert seconds into 100-nanosecond ticks with negative sign for rewind
                    const offsetTicks = (stepSeconds * 10000000) * (direction === 'left' ? -1 : 1);
                    // Determine if this is a sustained key hold from remote repeat events
                    const held = e?.repeat === true && this._seekHeldDirection === direction;
                    this._seekHeldDirection = direction;
                    // Execute through debounced seeking pipeline without requiring manual OK confirmation
                    this._performDebouncedSeek(offsetTicks, false, held);
                    return true;
                }
                if (direction === 'down') {
                    this._handleDownHold();
                    return true;
                }
                if (direction === 'up') {
                    return true;
                }
            }

            this.show();

            /*
             * When the OSD is hidden, pressing Left or Right arrow key should always
             * trigger direct seeking (rewind/fastForward) and park focus on the seekbar.
             */
            if (seekWithArrows && (direction === 'left' || direction === 'right')) {
                // Focus the seekbar so subsequent presses continue seeking
                this._currentFocusRow = 2;
                this._updateFocus();
                this._seekTimeline(direction, e);
                return true;
            }
            // Do NOT return here. Let the navigation logic below run.
        } else {
            this.show(); // Always reset auto-hide if already visible
        }

        if (this._navigatePluginList(direction, wasHidden)) {
            this._updateFocus();
            return true;
        }

        if (direction === 'up') {
            const buttonsBelow = PlayerSettings.get('osdButtonsLocation') === 'below';
            if (buttonsBelow) {
                if (this._currentFocusRow === 1) {
                    this._currentFocusRow = 2; // Controls -> Seekbar
                } else if (this._currentFocusRow === 2) {
                    // Seekbar -> Overlay or Header
                    if (this._cachedOverlayRow.length > 0) {
                        this._currentFocusRow = -1;
                        if (this.upNextDialog?.isVisible && this.upNextDialog.$el) {
                            const playNow = this.upNextDialog.$el.querySelector('.upnext-btn-play');
                            const idx = playNow ? this._cachedOverlayRow.indexOf(playNow) : -1;
                            this._currentFocusIndex = idx !== -1 ? idx : 0;
                        } else {
                            this._currentFocusIndex = 0;
                        }
                    } else if (this._cachedHeaderRow.length > 0) {
                        this._currentFocusRow = 0;
                    }
                } else if (this._currentFocusRow === -1) {
                    if (this._cachedOverlayRow.length > 1 && this._currentFocusIndex > 0) {
                        // Move up within vertically stacked overlay buttons
                        this._currentFocusIndex--;
                    } else if (this._cachedHeaderRow.length > 0) {
                        this._currentFocusRow = 0;
                    }
                } else if (this._currentFocusRow === 0) {
                    if (this._cachedOverlayRow.length > 0) {
                        this._currentFocusRow = -1;
                        this._currentFocusIndex = 0;
                    }
                }
            } else {
                if (this._currentFocusRow === 2) {
                    this._currentFocusRow = 1;
                    // Always target Play/Pause when moving UP from the seekbar
                    const playIdx = this._findActionIndex('togglePlay');
                    if (playIdx !== -1) {
                        this._currentFocusIndex = playIdx;
                    }
                } else if (this._currentFocusRow === 1) {
                    // If plugin widgets are visible in the overlay row, go there directly.
                    // The overlay row is visually ABOVE the controls, so Up from controls = overlay.
                    // Only fall through to header (Row 0) when no overlay widgets are present.
                    if (this._cachedOverlayRow.length > 0) {
                        this._currentFocusRow = -1;
                        /*
                         * When the Up Next dialog is visible, land on "Play Now" specifically
                         * rather than blindly using index 0 (which may be the skip-outro button
                         * or any other widget at the front of the overlay DOM order).
                         */
                        if (this.upNextDialog?.isVisible && this.upNextDialog.$el) {
                            const playNow = this.upNextDialog.$el.querySelector('.upnext-btn-play');
                            const idx = playNow ? this._cachedOverlayRow.indexOf(playNow) : -1;
                            this._currentFocusIndex = idx !== -1 ? idx : 0;
                        } else if (this.subtitleOffset?.isVisible) {
                            const sliderIdx = this._cachedOverlayRow.findIndex(
                                el => el.id === 'osdOffsetSlider' || el.classList.contains('osd-offset-slider')
                            );
                            this._currentFocusIndex = sliderIdx !== -1 ? sliderIdx : 0;
                        } else {
                            // Land on the bottom-most overlay button closest to controls
                            this._currentFocusIndex = this._cachedOverlayRow.length - 1;
                        }
                    } else if (this._cachedHeaderRow.length > 0) {
                        this._currentFocusRow = 0;
                    }
                } else if (this._currentFocusRow === -1) {
                    // Overlay → Header (back button). Completes the chain:
                    // Seekbar ↑ Controls ↑ Overlay ↑ Header
                    // From Header the user can then right/left into subtitle offset / playback info.
                    if (this._cachedOverlayRow.length > 1 && this._currentFocusIndex > 0) {
                        // Move up within vertically stacked overlay buttons
                        this._currentFocusIndex--;
                    } else if (this._cachedHeaderRow.length > 0) {
                        this._currentFocusRow = 0;
                    }
                } else if (this._currentFocusRow === 0) {
                    // Header → overlay (for subtitle offset / playback info panels
                    // which are also in the overlay row but triggered via menu buttons)
                    if (this._cachedOverlayRow.length > 0) {
                        this._currentFocusRow = -1;
                        this._currentFocusIndex = 0;
                    }
                }
            }
        } else if (direction === 'down') {
            const buttonsBelow = PlayerSettings.get('osdButtonsLocation') === 'below';
            if (buttonsBelow) {
                if (this._currentFocusRow === 0) {
                    if (this._cachedOverlayRow.length > 0) {
                        this._currentFocusRow = -1;
                        this._currentFocusIndex = 0;
                    } else {
                        this._currentFocusRow = 2; // Header -> Seekbar
                    }
                } else if (this._currentFocusRow === -1) {
                    if (this._cachedOverlayRow.length > 1 && this._currentFocusIndex < this._cachedOverlayRow.length - 1) {
                        // Move down within vertically stacked overlay buttons
                        this._currentFocusIndex++;
                    } else {
                        this._currentFocusRow = 2; // Overlay -> Seekbar
                    }
                } else if (this._currentFocusRow === 2) {
                    this._currentFocusRow = 1; // Seekbar -> Controls
                    const playIdx = this._findActionIndex('togglePlay');
                    if (playIdx !== -1) {
                        this._currentFocusIndex = playIdx;
                    }
                }
            } else {
                if (this._currentFocusRow === -1) {
                    if (this._cachedOverlayRow.length > 1 && this._currentFocusIndex < this._cachedOverlayRow.length - 1) {
                        // Move down within vertically stacked overlay buttons
                        this._currentFocusIndex++;
                    } else {
                        // Return from overlay row straight to Controls, landing on Play/Pause
                        this._currentFocusRow = 1;
                        const playIdx = this._findActionIndex('togglePlay');
                        if (playIdx !== -1) this._currentFocusIndex = playIdx;
                    }
                } else if (this._currentFocusRow === 0) {
                    // Mirror of Up from Row 1: if overlay widgets are visible, stop there first.
                    // Header ↓ Overlay ↓ Controls (symmetric with Controls ↑ Overlay ↑ Header)
                    if (this._cachedOverlayRow.length > 0) {
                        this._currentFocusRow = -1;
                        this._currentFocusIndex = 0;
                    } else {
                        this._currentFocusRow = 1;
                    }
                } else if (this._currentFocusRow === 1) {
                    this._currentFocusRow = 2;
                }
            }
        } else if (direction === 'left') {
            if (this._currentFocusRow === -1) {
                /*
                 * Overlay row Left/Right: In LTR, Left = lower cache index.
                 * In RTL, the physical Left key moves focus to a HIGHER index
                 * (spatially right) — swap the direction so navigation matches
                 * what the user sees on screen.
                 */
                const isRTL = document.documentElement.dir === 'rtl';
                if (isRTL) {
                    if (this._currentFocusIndex < this._cachedOverlayRow.length - 1) this._currentFocusIndex++;
                } else {
                    if (this._currentFocusIndex > 0) this._currentFocusIndex--;
                }
            } else if (this._currentFocusRow === 1) {
                if (this._currentFocusIndex > 0) this._currentFocusIndex--;
            } else if (this._currentFocusRow === 2) {
                this._seekTimeline('left', e);
            } else if (this._currentFocusRow === 0 && document.documentElement.dir === 'rtl') {
                // In RTL, Left from Header (Back) goes to Overlays (which are visually on the left)
                this._enterOverlaysFromHeader();
            }
        } else if (direction === 'right') {
            if (this._currentFocusRow === -1) {
                /*
                 * In RTL, physical Right = spatially left = lower cache index.
                 */
                const isRTL = document.documentElement.dir === 'rtl';
                if (isRTL) {
                    if (this._currentFocusIndex > 0) this._currentFocusIndex--;
                } else {
                    if (this._currentFocusIndex < this._cachedOverlayRow.length - 1) this._currentFocusIndex++;
                }
            } else if (this._currentFocusRow === 1) {
                const controls = this._getControls();
                if (this._currentFocusIndex < controls.length - 1) this._currentFocusIndex++;
            } else if (this._currentFocusRow === 2) {
                this._seekTimeline('right', e);
            } else if (this._currentFocusRow === 0 && document.documentElement.dir !== 'rtl') {
                // In LTR, Right from Header (Back) goes to Overlays (which are visually on the right)
                this._enterOverlaysFromHeader();
            }
        }

        this._updateFocus();
        return true;
    }

    /**
     * Whether an overlay element belongs to a list added by a plugin (see `list` in PluginWidgetHost).
     * @private
     */
    _isInPluginList(el) {
        return !!el?.closest?.('.plugin-widget-list');
    }

    /**
     * D-pad moves into, out of and beside a plugin list, which is at the end of the overlay row.
     *
     * Up from the controls enters it at the bottom. A prompt such as Skip Intro comes first
     * because it is only there for a moment; the list is then beside it. Moves within the
     * list, and up out of it, are left to _navigate().
     *
     * @param {string} direction
     * @param {boolean} wasHidden - This press revealed the controls. It does not go on into the
     *     list, so the focus starts where it always does.
     * @returns {boolean} Whether the move was handled
     * @private
     */
    _navigatePluginList(direction, wasHidden = false) {
        const row = this._cachedOverlayRow || [];
        const first = row.findIndex((el) => this._isInPluginList(el));
        if (first === -1 || this.upNextDialog?.isVisible) return false;

        const last = row.length - 1;
        const buttonsBelow = PlayerSettings.get('osdButtonsLocation') === 'below';

        if (this._currentFocusRow !== -1) {
            if (direction !== 'up' || this._currentFocusRow !== (buttonsBelow ? 2 : 1)) return false;
            // Leave an open panel such as Subtitle Offset to _navigate()
            if (this.activeMenu?.isVisible) return false;
            if (wasHidden && first === 0) return true;
            this._currentFocusRow = -1;
            this._currentFocusIndex = first > 0 ? first - 1 : last;
            return true;
        }

        const index = Math.min(this._currentFocusIndex, last);
        const isRTL = document.documentElement.dir === 'rtl';
        const towardsList = isRTL ? 'left' : 'right';

        if (index >= first) {
            if (direction === 'up' || direction === 'down') return false;
            if (direction !== towardsList && first > 0) this._currentFocusIndex = first - 1;
            return true;
        }
        if (index !== first - 1) return false;
        if (direction === towardsList) {
            this._currentFocusIndex = last;
            return true;
        }
        if (direction === 'down') {
            this._currentFocusRow = buttonsBelow ? 2 : 1;
            // Row 2 is the seekbar, which has no index
            if (!buttonsBelow) {
                const playIdx = this._findActionIndex('togglePlay');
                if (playIdx !== -1) this._currentFocusIndex = playIdx;
            }
            return true;
        }
        return false;
    }

    /**
     * Add a plugin's button to the controls, after the subtitles button, or at the end of the
     * right-hand controls when there is none.
     * Called by PluginWidgetHost.
     *
     * @param {HTMLElement} btn - Its data-action is the action given here
     * @param {string} action
     * @param {Function} onSelect
     * @returns {boolean} Whether the button was added
     */
    addPluginButton(btn, action, onSelect) {
        const subtitles = this._osdEl?.querySelector('.osd-controls-right [data-action="subtitles"]');
        const right = subtitles ? null : this._osdEl?.querySelector('.osd-controls-right');
        if (!subtitles && !right) return false;
        this._pluginActions = this._pluginActions || {};
        this._pluginActions[action] = onSelect;
        this._keepControlsFocus(() =>
            subtitles ? subtitles.parentNode.insertBefore(btn, subtitles.nextSibling) : right.appendChild(btn)
        );
        return true;
    }

    /** Remove a button added with addPluginButton(). */
    removePluginButton(btn, action) {
        if (this._pluginActions) delete this._pluginActions[action];
        this._keepControlsFocus(() => btn.parentNode?.removeChild(btn));
    }

    /**
     * The focus in the controls is an index, which adding or removing a button shifts.
     * @private
     */
    _keepControlsFocus(change) {
        const controls = this._getControls();
        const focused = controls[Math.min(this._currentFocusIndex, controls.length - 1)];
        change();
        if (this._currentFocusRow !== 1 || !focused) return;
        const index = this._getControls().indexOf(focused);
        this._currentFocusIndex = index !== -1 ? index : Math.max(this._findActionIndex('togglePlay'), 0);
    }

    _enterOverlaysFromHeader() {
        // 1. Try Subtitle Offset Close
        let idx = this._cachedOverlayRow.findIndex(el => el.classList.contains('osd-offset-close'));
        if (idx !== -1) {
            this._currentFocusRow = -1;
            this._currentFocusIndex = idx;
            // Explicitly activate menu so its handleKey takes over for Down/Left
            this.activeMenu = this.subtitleOffset;
        } else {
            // 2. Try Playback Info Close
            idx = this._cachedOverlayRow.findIndex(el => el.classList.contains('playback-info-close'));
            if (idx !== -1) {
                this._currentFocusRow = -1;
                this._currentFocusIndex = idx;
                // Explicitly activate menu
                this.activeMenu = this.playbackInfo;
            }
        }
    }




    // Public API for PlayerPage
    handleBack() {
        return this._handleBack();
    }

    _handleBack() {
        if (this._seekRequiresConfirmation) {
            this._clearSeekState();
            this._updateState();
            this.resetAutoHide();
            return true;
        }
        if (this.activeMenu && this.activeMenu.isVisible) {
            // Priority: Try to let the active menu handle the 'back' key itself.
            // This allows sub-menus to return to their parent menus (e.g. Sub-menu -> Settings).
            if (this.activeMenu.handleKey('back')) {
                return true;
            }

            // Fallback: Manually handle specific built-in widgets that might not handle 'back'
            if (this.activeMenu === this.playbackInfo) {
                this.togglePlaybackInfo(false);
                return true;
            }
            if (this.activeMenu === this.subtitleOffset) {
                this.toggleSubtitleOffset(false);
                return true;
            }
            if (this.activeMenu.isModal) {
                this.closeMenu();
                return true;
            }
        }

        /*
         * ====================================================================
         * FULLSCREEN ESCAPE OVERRIDE (DESKTOP & WEB)
         * ====================================================================
         * When in fullscreen mode on desktop or web runtimes, pressing Escape / Back
         * overrides back navigation to exit fullscreen mode first, keeping video
         * playback active in the windowed presentation.
         * ====================================================================
         */
        if ((platformInfo.isDesktop || platformInfo.isWeb) && this._isFullscreen()) {
            log.info('OSDController: Overriding back navigation to exit fullscreen presentation');
            this._toggleFullscreen();
            return true;
        }

        // ====================================================================
        // OSD HIDE / PLAYER EXIT CHAIN
        // ====================================================================
        // When playback controls or seekbar are currently visible, Back dismisses
        // the OSD first so the user can continue watching clean video without HUD.
        // A subsequent Back press when controls are hidden triggers the exit flow.
        // ====================================================================
        if (this._isOsdVisible) {
            this.hide();
            return true;
        }

        // If confirmExitPlayer setting is enabled, show the confirmation dialog
        if (PlayerSettings.get('confirmExitPlayer')) {
            this.toggleConfirmExitModal(true);
            return true;
        }

        // Controls are hidden and no modal is active — trigger player exit
        this._executeAction('exit');
        return true;
    }

    _getFocused() {
        return this._osdEl.querySelector('.focused');
    }

    /**
     * Resolve the overlay-row element that an OK press should activate.
     *
     * The stored index belongs to the focused row and is not reset when that row
     * changes, so it can point outside the overlay row - which usually holds a single
     * button while the controls row holds several. Clamp the index the same way
     * _updateFocus() does and fall back to the element that actually carries .focused.
     * Without this the callers read "undefined" and fell through to their
     * no-overlay-target branch, i.e. OK toggled playback instead of triggering the
     * visible widget.
     */
    _getFocusedOverlayElement() {
        const idx = Math.min(this._currentFocusIndex, Math.max(this._cachedOverlayRow.length - 1, 0));
        return this._cachedOverlayRow[idx] || this._getFocused();
    }

    /**
     * Resolve the skip prompt button that is on screen and currently highlighted, or null.
     *
     * The plugin host only hands focus over to Row -1 while a prompt appears with the OSD
     * hidden, so the prompt can keep looking highlighted after the focus moved on (auto-hide
     * reset, episode change) while the row handling dispatches elsewhere. A widget that is
     * merely .visible does not qualify: .sync-osd keeps that class while the hidden OSD renders
     * the widget transparent and non-interactive.
     *
     * @returns {HTMLElement|null}
     */
    _getHighlightedSkipPrompt() {
        // Query all visible plugin widgets in the overlay layer
        const widgets = this._osdEl.querySelectorAll
            ? Array.from(this._osdEl.querySelectorAll('.osd-overlays .plugin-widget.visible'))
            : [];

        // Fallback for isolated test environments where querySelectorAll might not be mocked
        if (widgets.length === 0) {
            const single = this._osdEl.querySelector?.('.osd-overlays .plugin-widget.visible');
            if (single) widgets.push(single);
        }

        // Locate any active CTA button with remote focus within visible widgets
        for (const widget of widgets) {
            const cta = widget && widget.querySelector?.('.skip-intro-btn.focused');
            if (cta) {
                const widgetStyle = getComputedStyle(widget);
                if (widgetStyle.opacity !== '0' && widgetStyle.pointerEvents !== 'none') {
                    return cta;
                }
            }
        }
        return null;
    }

    /**
     * Connectivity check for the overlay click guards.
     *
     * `Element.isConnected` is Chrome 51+ and is not covered by our polyfills: on
     * Chromium 38 (webOS 3.x) and the other Ultra-Legacy tiers the property is
     * `undefined`, so a guard written as `focusedEl.isConnected && …` never passes
     * there. The OK press then falls through to the controls row - a highlighted
     * skip prompt toggled playback instead of skipping. `document.contains()` is
     * available on every tier we build for, so use it whenever the native property
     * is missing.
     *
     * @param {Element|null} el
     * @returns {boolean}
     */
    _isConnected(el) {
        if (!el) return false;
        return typeof el.isConnected === 'boolean' ? el.isConnected : document.contains(el);
    }

    _getControls() {
        // Return only focusable controls
        const left = Array.from(this._osdEl.querySelectorAll('.osd-controls-left .osd-btn'))
            .filter(btn => btn.offsetParent && btn.getAttribute('tabindex') !== '-1');
        const right = Array.from(this._osdEl.querySelectorAll('.osd-controls-right .osd-btn'))
            .filter(btn => btn.offsetParent && btn.getAttribute('tabindex') !== '-1');
        return [...left, ...right];
    }

    _cacheFocusableElements() {
        // Overlay Row (-1)
        this._cachedOverlayRow = [];
        const overlays = this._osdEl.querySelectorAll('.osd-overlays > *');
        overlays.forEach(overlay => {
            if (overlay.classList.contains('visible')) {
                // Find focusables inside visible overlay
                const focusables = Array.from(overlay.querySelectorAll('button, input[type="range"]'));
                this._cachedOverlayRow.push(...focusables);
            }
        });

        /*
         * Keep _currentFocusIndex properly aligned with the active Up Next dialog button
         * when the dialog is visible and focus is on Row -1, preventing index shifts when
         * preceding widgets (e.g. skip outro) hide and change the array length.
         */
        if (this.upNextDialog?.isVisible && this._currentFocusRow === -1 && this.upNextDialog.$el) {
            const buttons = Array.from(this.upNextDialog.$el.querySelectorAll('.upnext-btn'));
            const targetBtn = buttons[this.upNextDialog._focusedButton] || buttons[0];
            if (targetBtn && this._cachedOverlayRow.length > 0) {
                const idx = this._cachedOverlayRow.indexOf(targetBtn);
                if (idx !== -1) {
                    this._currentFocusIndex = idx;
                }
            }
        }

        // Header (0)
        const backBtn = this._osdEl.querySelector('.osd-back-btn');
        this._cachedHeaderRow = (backBtn && backBtn.offsetParent) ? [backBtn] : [];

        // Controls (1) handled by _getControls()

        // Seekbar (2)
        const slider = this._osdEl.querySelector('#osdPositionSlider');
        this._cachedSeekbar = (slider && slider.offsetParent) ? slider : null;
    }

    _updateFocus() {
        this._osdEl.querySelectorAll('.focused').forEach(el => el.classList.remove('focused'));

        /*
         * Anti-spoiler seekbar active state:
         * Immediately and synchronously strip seekbar-active whenever focus is NOT on the seekbar (Row 2).
         * Guarantees that progress bar, times, and ends-at disappear INSTANTLY when navigating away.
         */
        if (this._currentFocusRow !== 2) {
            this._osdSliderRowEl?.classList.remove('seekbar-active');
            this._osdBottomEl?.classList.remove('seekbar-active');
        }

        if (this._currentFocusRow === -1) {
            const btn = this._cachedOverlayRow[Math.min(this._currentFocusIndex, this._cachedOverlayRow.length - 1)];
            if (btn) {
                btn.classList.add('focused');
                btn.focus();

                /*
                 * If the focused button lives inside the Up Next dialog, sync its
                 * internal _focusedButton counter. This handles the case where the
                 * user navigates FROM the skip-outro button INTO the dialog via
                 * OSD's _navigate() — without this sync the dialog's counter is
                 * stale and left/right navigation would jump to the wrong button.
                 */
                if (this.upNextDialog?.isVisible && this.upNextDialog.$el?.contains(btn)) {
                    const btns = Array.from(this.upNextDialog.$el.querySelectorAll('.upnext-btn'));
                    const btnIdx = btns.indexOf(btn);
                    if (btnIdx !== -1) this.upNextDialog._focusedButton = btnIdx;
                }
            } else {
                // Fallback if overlay closed, but NOT if a full-screen modal is open
                // (since modals handle their own internal focus arrays and might not
                // populate _cachedOverlayRow with buttons).
                if (!this.isModalOpen) {
                    this._currentFocusRow = 0;
                    this._updateFocus();
                }
            }
        } else if (this._currentFocusRow === 0) {
            const btn = this._cachedHeaderRow[0];
            if (btn) {
                btn.classList.add('focused');
                btn.focus();
            }
        } else if (this._currentFocusRow === 1) {
            const controls = this._getControls();
            const btn = controls[Math.min(this._currentFocusIndex, controls.length - 1)];
            if (btn) {
                btn.classList.add('focused');
                btn.focus();
            }
        } else if (this._currentFocusRow === 2) {
            /*
             * Focus the slider CONTAINER, not the <input type="range"> itself.
             * Giving the range input native DOM focus causes the TV browser to
             * synthesize a click at clientX=0 when OK is pressed, which seeks the
             * video to 0% via our own click handler. The container div is
             * focusable (tabindex=0 set below) and visually identical for the user.
             */
            const sliderContainer = this._osdEl.querySelector('.osd-slider-container');
            if (sliderContainer) {
                // Make it focusable if it isn't already
                if (!sliderContainer.hasAttribute('tabindex')) sliderContainer.setAttribute('tabindex', '0');
                sliderContainer.classList.add('focused');
                sliderContainer.focus();
            }

            /*
             * Synchronize focused state with seekbar row and bottom container elements.
             * Smoothly transitions times, ends-at, and progress fill into view if osdHideUnfocusedProgress is on.
             */
            if (this._osdSliderRowEl) {
                this._osdSliderRowEl.classList.add('focused', 'seekbar-active');
            }
            if (this._osdBottomEl) {
                this._osdBottomEl.classList.add('seekbar-active');
            }
        }
    }





    /**
     * Check if a timeline seek scrub session is active and awaiting confirmation or commit.
     * In explicit confirmation mode ('confirmSeekWithOK'), this remains active until confirmed.
     * In normal/default mode, this remains true while the debounce timer is running, allowing
     * OK or Play/Pause to act as a hidden confirm to seek immediately without playback collision.
     * 
     * @returns {boolean} True if the user is scrubbing and has an uncommitted seek target
     */
    hasPendingSeekConfirmation() {
        return Boolean(this._seekTargetTicks !== null);
    }

    /**
     * Commit and confirm the pending seek preview session.
     *
     * @param {string} key - Triggering key: 'enter', 'play', 'playPause', or 'pause'
     * @param {Event|null} [e] - Optional DOM keyboard/key event
     * @returns {boolean} True if a pending seek was confirmed and committed
     */
    confirmPendingSeek(key = 'enter', e = null) {
        if (!this.hasPendingSeekConfirmation()) return false;
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }
        const target = this._seekTargetTicks;
        const resumePlayback = key === 'pause'
            ? false
            : (key === 'play' || key === 'playPause' ? true : this._seekResumePlayback);

        // Clear preview scrub flags before executing the jump
        this._clearSeekState(false);
        try {
            this._player.seek(target);
        } catch (err) {
            log.error('Confirmed seek failed:', err);
        } finally {
            // Ensure playback state matches key intent
            if (key === 'pause') {
                if (typeof this._player.pause === 'function') this._player.pause();
            } else {
                this._restoreSeekPlayback(resumePlayback);
            }
        }

        // Record confirmation timestamp to absorb ghost bounces
        this._seekConfirmTime = Date.now();
        this.updatePlayPauseButton();
        this.resetAutoHide();
        return true;
    }

    _findActionIndex(action) {
        const controls = this._getControls();
        const idx = controls.findIndex(btn => btn.dataset.action === action);
        if (idx !== -1) return idx;

        /*
         * _getControls() drops every element without an offsetParent, so the list is
         * EMPTY while the OSD is hidden. Callers receive -1 in that case and several of
         * them fall back to index 0, i.e. the previous-track button. Resolve the action
         * against the same DOM order without the visibility filter so the result stays
         * correct while the OSD is hidden - tabindex="-1" stays excluded, keeping the
         * list identical to the one used for navigation.
         */
        const all = Array.from(
            this._osdEl.querySelectorAll('.osd-controls-left .osd-btn, .osd-controls-right .osd-btn')
        ).filter(btn => btn.getAttribute('tabindex') !== '-1');
        return all.findIndex(btn => btn.dataset.action === action);
    }

    // ===================================
    // Actions & Logic
    // ===================================

    _executeAction(action, held = false) {
        /*
         * Check if a seek scrub or debounce session is pending confirmation.
         * If togglePlay is received (e.g. from an Enter press on Play/Pause),
         * commit the pending seek immediately instead of toggling playback
         * state at the pre-seek timestamp.
         *
         * For continuous skip actions (rewind / fastForward), preserve the
         * active scrub session so repeated clicks accumulate rather than reset.
         */
        if (this.hasPendingSeekConfirmation()) {
            if (action === 'togglePlay') {
                this.confirmPendingSeek('playPause');
                return;
            }
            if (action !== 'fastForward' && action !== 'rewind') {
                this._clearSeekState();
                this._updateState();
            }
        }
        // ====================================================================
        // ACTIVE TRACK SWITCH GUARD
        // ====================================================================
        // When transitioning between media tracks (e.g., auto-advancing to the 
        // next episode in the queue), the player temporarily cycles the video 
        // element out of and back into the DOM to purge webOS GPU surfaces. 
        // This DOM manipulation triggers synthetic focus resets, blurs, or 
        // ghost key events on Chromium-based TV platforms.
        //
        // If the player page is currently switching tracks, we discard all OSD 
        // actions globally to prevent these synthetic signals from closing 
        // the player mid-transition.
        // ====================================================================
        if (this._playerPage && this._playerPage._isSwitching) {
            log.info('OSDController: Ignoring action during active track switch:', action);
            return;
        }

        if (!this._config.localPlayback && PlayerSettings.get('osdCombineSkipButtons') === true) {
            if (action === 'fastForward') {
                this._forwardClicks = (this._forwardClicks || 0) + 1;
                if (this._forwardTimeout) clearTimeout(this._forwardTimeout);
                this._forwardTimeout = setTimeout(() => {
                    const count = this._forwardClicks;
                    this._forwardClicks = 0;
                    this._forwardTimeout = null;

                    let targetAction = 'fastForward';
                    if (count === 2) targetAction = 'nextChapter';
                    else if (count >= 3) targetAction = 'nextTrack';

                    this._executeActionDirect(targetAction);
                }, 350);
                return;
            }
            if (action === 'rewind') {
                this._rewindClicks = (this._rewindClicks || 0) + 1;
                if (this._rewindTimeout) clearTimeout(this._rewindTimeout);
                this._rewindTimeout = setTimeout(() => {
                    const count = this._rewindClicks;
                    this._rewindClicks = 0;
                    this._rewindTimeout = null;

                    let targetAction = 'rewind';
                    if (count === 2) targetAction = 'previousChapter';
                    else if (count >= 3) targetAction = 'previousTrack';

                    this._executeActionDirect(targetAction);
                }, 350);
                return;
            }
        }

        this._executeActionDirect(action);
    }

    _executeActionDirect(action) {
        if (this._config.localPlayback && !['back','exit','togglePlay','rewind','fastForward','audio','subtitles','settings','playbackInfo'].includes(action)) return;

        if (action !== 'fastForward' && action !== 'rewind') {
            log.info('Execute Action:', action);
        }

        /* 
         * DEBOUNCE: On many TVs (Tizen/WebOS), pressing OK triggers both our explicit
         * remote:select event handler AND the browser's native translated `click`.
         * This causes opening modals to instantly close.
         * Ignore rapid duplicate actions dispatched within 200ms.
         * OVERRIDE: FastForward and Rewind triggers from D-Pad holds (30fps)
         * must bypass this to prevent dropped inputs. They have their own debounce.
         */
        const now = Date.now();
        if (action !== 'fastForward' && action !== 'rewind') {
            if (this._lastActionTime && (now - this._lastActionTime) < 200) {
                log.info(`Ignoring rapid duplicate action: ${action} (last was: ${this._lastActionName})`);
                return;
            }
        }

        this._lastActionName = action;
        this._lastActionTime = now;

        switch (action) {
            case 'back': this._handleBack(); break;
            case 'exit':
                // If confirmExitPlayer setting is enabled, intercept and show the confirmation modal
                if (PlayerSettings.get('confirmExitPlayer')) {
                    this.toggleConfirmExitModal(true);
                    break;
                }
                this.exitPlayerConfirmed();
                break;
            case 'togglePlay':
                if (this._player.togglePlay) this._player.togglePlay();
                this.updatePlayPauseButton();
                break;
            case 'lock':
                log.info('OSD lock action triggered');
                this.emit('lock');
                break;
            case 'rewind': {
                const skipBackMs = PlayerSettings.get('skipBackLength') || this._config.seekStepBack;
                const requireConfirm = PlayerSettings.get('confirmSeekWithOK') === true;
                this._performDebouncedSeek(-skipBackMs * 10000, requireConfirm, held);
                // Only reset auto-hide timer if the OSD is currently displayed to the user
                if (PlayerSettings.get('osdLayout') !== 'hidden' || this._isOsdVisible) {
                    this.resetAutoHide();
                }
                break;
            }
            case 'fastForward': {
                const skipFwdMs = PlayerSettings.get('skipForwardLength') || this._config.seekStepForward;
                const requireConfirm = PlayerSettings.get('confirmSeekWithOK') === true;
                this._performDebouncedSeek(skipFwdMs * 10000, requireConfirm, held);
                // Only reset auto-hide timer if the OSD is currently displayed to the user
                if (PlayerSettings.get('osdLayout') !== 'hidden' || this._isOsdVisible) {
                    this.resetAutoHide();
                }
                break;
            }
            case 'previousTrack': this.emit('previous'); break;
            case 'previousChapter':
                log.info('executeAction previousChapter');
                if (this._player && this._player.previousChapter) {
                    this._player.previousChapter();
                    this.resetAutoHide();
                }
                break;
            case 'nextChapter':
                log.info('executeAction nextChapter');
                if (this._player && this._player.nextChapter) {
                    this._player.nextChapter();
                    this.resetAutoHide();
                }
                break;
            case 'nextTrack': this.emit('next'); break;
            case 'subtitles':
                /*
                 * ============================================================================
                 * SUBTITLES OVERLAY TOGGLE
                 * ============================================================================
                 * If the subtitle track selection menu is already visible on the screen,
                 * close it. Otherwise, open the menu and focus the first element.
                 * ============================================================================
                 */
                if (this.activeMenu === this.subtitleMenu && this.subtitleMenu.isVisible) {
                    log.info('Subtitles menu already open, closing.');
                    this.closeMenu();
                } else {
                    log.info('Opening subtitles menu.');
                    this.activeMenu = this.subtitleMenu;
                    this.subtitleMenu.open('subtitles');
                }
                break;
            case 'audio':
                /*
                 * ============================================================================
                 * AUDIO OVERLAY TOGGLE
                 * ============================================================================
                 * If the audio track selection menu is already visible on the screen,
                 * close it. Otherwise, open the menu and focus the first element.
                 * ============================================================================
                 */
                if (this.activeMenu === this.audioMenu && this.audioMenu.isVisible) {
                    log.info('Audio menu already open, closing.');
                    this.closeMenu();
                } else {
                    log.info('Opening audio menu.');
                    this.activeMenu = this.audioMenu;
                    this.audioMenu.open('audio');
                }
                break;
            case 'settings':
                /*
                 * ============================================================================
                 * QUICK SETTINGS MENU TOGGLE
                 * ============================================================================
                 * If the quick settings menu is already visible on the screen,
                 * close it. Otherwise, open the menu and focus the first element.
                 * ============================================================================
                 */
                if (this.activeMenu === this.settingsMenu && this.settingsMenu.isVisible) {
                    log.info('Settings menu already open, closing.');
                    this.closeMenu();
                } else {
                    log.info('Opening settings menu.');
                    this.activeMenu = this.settingsMenu;
                    this.settingsMenu.open();
                }
                break;
            case 'favorite':
                // Toggle favorite
                this._toggleFavorite();
                break;
            case 'subtitleOffset':
                this.toggleSubtitleOffset(!this.subtitleOffset.isVisible);
                break;
            case 'closeSubtitleOffset':
                this.toggleSubtitleOffset(false);
                break;
            case 'subtitleSettings':
                this.toggleSubtitleQuickSettings(true);
                break;
            case 'closePlaybackInfo':
                this.togglePlaybackInfo(false);
                break;
            case 'playbackInfo':
                // Toggle based on current state
                this.togglePlaybackInfo(!this.playbackInfo.isVisible);
                break;
            case 'chapters':
                /*
                 * ============================================================================
                 * CHAPTERS OVERLAY TOGGLE
                 * ============================================================================
                 * Toggle the full list of chapters. If the chapters modal is currently open,
                 * close it. Otherwise, construct the list, render layout, and open it.
                 * ============================================================================
                 */
                if (this.activeMenu === this.chaptersModal && this.chaptersModal.isVisible) {
                    log.info('Chapters modal already open, closing.');
                    this.toggleChaptersModal(false);
                } else {
                    log.info('Opening chapters modal.');
                    this.toggleChaptersModal(true);
                }
                break;
            case 'queue':
                /*
                 * ============================================================================
                 * PLAYBACK QUEUE OVERLAY TOGGLE
                 * ============================================================================
                 * Toggle the Up Next playback queue overlay. If the queue modal is open,
                 * close it. Otherwise, retrieve the active list and show it.
                 * ============================================================================
                 */
                if (this.activeMenu === this.queueModal && this.queueModal.isVisible) {
                    log.info('Queue modal already open, closing.');
                    this.toggleQueueModal(false);
                } else {
                    log.info('Opening queue modal.');
                    this.toggleQueueModal(true);
                }
                break;
            case 'lyrics':
                this.toggleLyricsModal(true);
                break;
            case 'description':
                this.toggleDescriptionModal(true);
                break;
            case 'syncplay':
                // Lazy-import to avoid loading the group menu CSS on every startup
                // Opens the SyncPlay group management modal overlay
                import('../../core/syncplay/SyncPlayGroupMenu.js').then(({ SyncPlayGroupMenu }) => {
                    const menu = new SyncPlayGroupMenu(this);
                    menu.open();
                }).catch(err => log.error('Failed to open SyncPlayGroupMenu:', err));
                break;
            case 'toggleFullscreen':
                // Toggle between standard viewport and OS-level fullscreen mode
                this._toggleFullscreen();
                break;
            case 'toggleMute':
                // Toggle between muted and audible sound presentation
                this._toggleMute();
                break;
            default:
                this._pluginActions?.[action]?.();
        }
    }


    async _toggleFavorite() {
        if (!this._api || !this._currentItem) return;
        const wasFavorite = this._currentItem.UserData?.IsFavorite;
        try {
            if (wasFavorite) await this._api.unmarkFavorite(this._currentItem.Id);
            else await this._api.markFavorite(this._currentItem.Id);
            this._currentItem.UserData.IsFavorite = !wasFavorite;

            const btn = this._osdEl.querySelector('#osdFavoriteBtn');
            if (btn) {
                btn.classList.remove('pulse-trigger');
                void btn.offsetWidth; // Force reflow
                btn.classList.add('pulse-trigger');
                setTimeout(() => btn.classList.remove('pulse-trigger'), 500);
            }

            this._updateFavoriteButton(this._currentItem);
        } catch (e) {
            log.error('Fav toggle failed. API:', !!this._api, 'Item:', !!this._currentItem, 'Error:', e);
        }
    }

    /**
     * ========================================================================
     * Presentation Mode Fullscreen Inspection
     * ========================================================================
     * Checks if the active application display is currently running in
     * fullscreen mode across desktop window manager and browser runtimes.
     * ========================================================================
     * @private
     * @returns {boolean} True if currently fullscreen.
     */
    _isFullscreen() {
        // Query active document fullscreen elements across browser engines
        if (typeof document !== 'undefined' && (document.fullscreenElement || document.webkitFullscreenElement)) {
            return true;
        }

        // Delegate to desktop runtime adapter when running inside Tauri/packaged shell
        if (platformInfo.isDesktop && typeof desktopAdapter !== 'undefined') {
            return desktopAdapter.isFullscreen();
        }

        // Delegate to web runtime adapter when running in browser viewport
        if (platformInfo.isWeb && typeof webAdapter !== 'undefined') {
            return webAdapter.isFullscreen();
        }

        // Fall back to player instance backend query if present
        if (this._player && typeof this._player.isFullscreen === 'function') {
            return this._player.isFullscreen();
        }

        return false;
    }

    /**
     * ========================================================================
     * Background Single-Click Dispatcher
     * ========================================================================
     * On desktop and web runtimes, buffers single clicks landing on the player
     * background by 250ms. If a second click arrives within this window,
     * the pending single click is cancelled and double-click fullscreen triggers.
     * On TV platforms, executes immediately without latency.
     * ========================================================================
     * @param {Function} action - Action callback to execute on single click.
     * @param {MouseEvent} [e] - Optional DOM mouse event.
     * @private
     */
    _dispatchBackgroundClick(action, e) {
        // Enforce debouncing on desktop and browser runtimes
        if (platformInfo.isDesktop || platformInfo.isWeb) {
            // Cancel any previously scheduled single-click action
            this._clearBackgroundClickTimeout();

            // Discard second click in rapid succession so double click isn't overridden
            if (e && e.detail > 1) {
                return;
            }

            // Schedule buffered single-click action
            this._backgroundClickTimeout = setTimeout(() => {
                this._backgroundClickTimeout = null;
                action();
            }, 250);
        } else {
            // Instant execution on television platforms
            action();
        }
    }

    /**
     * Clears any buffered background single-click timer.
     * @private
     */
    _clearBackgroundClickTimeout() {
        if (this._backgroundClickTimeout) {
            clearTimeout(this._backgroundClickTimeout);
            this._backgroundClickTimeout = null;
        }
    }

    /**
     * ========================================================================
     * Fullscreen Mode Toggle
     * ========================================================================
     * Toggles the display between windowed and fullscreen presentation mode.
     * Routes through platform adapters (DesktopAdapter, WebAdapter, or Player).
     * Includes a 300ms debounce guard to prevent double-invocation jitter.
     * ========================================================================
     * @private
     */
    async _toggleFullscreen() {
        // Debounce double-invocations occurring in rapid succession
        const now = Date.now();
        if (this._lastToggleFullscreenTime && now - this._lastToggleFullscreenTime < 300) {
            return;
        }
        this._lastToggleFullscreenTime = now;

        try {
            // Handle native desktop shell toggling via desktopAdapter
            if (platformInfo.isDesktop && typeof desktopAdapter !== 'undefined') {
                const newState = await desktopAdapter.toggleFullscreen();
                this._updateFullscreenButton(newState);
                return;
            }

            // Handle browser HTML5 fullscreen toggling via webAdapter
            if (platformInfo.isWeb && typeof webAdapter !== 'undefined') {
                const newState = await webAdapter.toggleFullscreen();
                this._updateFullscreenButton(newState);
                return;
            }

            // Fallback: invoke player backend fullscreen toggle
            if (this._player && typeof this._player.toggleFullscreen === 'function') {
                this._player.toggleFullscreen();
                this._updateFullscreenButton(this._isFullscreen());
            }
        } catch (err) {
            log.error('Failed to toggle fullscreen mode:', err);
        }
    }

    /**
     * ========================================================================
     * Fullscreen Button Visual State Synchronization
     * ========================================================================
     * Updates the OSD fullscreen button icon, accessibility label, and tooltip
     * reflecting whether the application is currently windowed or fullscreen.
     * ========================================================================
     * @param {boolean} [isFullscreen] - Optional explicit fullscreen state.
     * @private
     */
    _updateFullscreenButton(isFullscreen) {
        // Find button element in DOM
        const btn = this._osdFullscreenBtnEl || this._osdEl?.querySelector('#osdFullscreenBtn');
        if (!btn) return;

        // Determine current presentation mode
        const isFs = typeof isFullscreen === 'boolean'
            ? isFullscreen
            : this._isFullscreen();

        // Localized label and keyboard shortcut tooltip indicator
        const label = isFs
            ? (i18n.t('ExitFullScreen') || 'Exit Full Screen')
            : (i18n.t('FullScreen') || 'Full Screen');

        // Apply updated accessibility labels and browser native tooltip
        btn.title = `${label} (F)`;
        btn.setAttribute('aria-label', label);

        // Swap between enter fullscreen and exit fullscreen SVG icons
        btn.innerHTML = isFs ? osdIcons.fullscreenExit : osdIcons.fullscreen;
    }

    /**
     * ========================================================================
     * Audio Mute Toggle Action
     * ========================================================================
     * Inverts the current sound presentation state between muted and audible.
     * Restores previous volume level when unmuting, or defaults to 50% if volume was 0%.
     * ========================================================================
     * @private
     */
    _toggleMute() {
        const currentlyMuted = Boolean(this._player?.isMuted?.());
        const currentVol = this._player?.getVolume ? this._player.getVolume() : (MediaHelper.getSavedVolume() * 100);

        if (currentlyMuted) {
            // Unmuting: restore audio playback presentation
            if (this._player && typeof this._player.setMuted === 'function') {
                this._player.setMuted(false);
            } else if (this._player && typeof this._player.toggleMute === 'function') {
                this._player.toggleMute();
            } else if (this._playerPage && typeof this._playerPage._onRemoteToggleMute === 'function') {
                this._playerPage._onRemoteToggleMute();
            }

            // If previous volume was silent, raise to audible baseline level
            if (currentVol === 0) {
                this._setVolume(50);
            }
        } else {
            // Muting: suppress audio output cleanly
            if (this._player && typeof this._player.setMuted === 'function') {
                this._player.setMuted(true);
            } else if (this._player && typeof this._player.toggleMute === 'function') {
                this._player.toggleMute();
            } else if (this._playerPage && typeof this._playerPage._onRemoteToggleMute === 'function') {
                this._playerPage._onRemoteToggleMute();
            }
        }

        // Synchronize visual state immediately across UI controls
        this._updateVolumeUI();
    }

    /**
     * ========================================================================
     * Volume Adjustment Dispatch
     * ========================================================================
     * Clamps target volume (0-100), persists to storage, updates player backend,
     * and automatically unmutes if volume is raised above 0.
     * ========================================================================
     * @param {number} volume - Target volume level between 0 and 100.
     * @private
     */
    _setVolume(volume) {
        const clamped = Math.max(0, Math.min(100, Math.round(volume)));

        // Route through active player backend
        if (this._player && typeof this._player.setVolume === 'function') {
            this._player.setVolume(clamped);

            // Automatically unmute when setting volume > 0 so audio is audible
            if (clamped > 0 && this._player.isMuted?.() && typeof this._player.setMuted === 'function') {
                this._player.setMuted(false);
            }
        } else if (this._playerPage && typeof this._playerPage._onRemoteVolume === 'function') {
            this._playerPage._onRemoteVolume(clamped);
        }

        // Persist volume level across sessions
        MediaHelper.saveVolume(clamped / 100);

        // Update slider and button UI
        this._updateVolumeUI();
    }

    /**
     * ========================================================================
     * Volume UI Synchronization
     * ========================================================================
     * Synchronizes the volume button icon, slider track fill, and range input
     * with the current player audio backend volume level and mute state.
     * ========================================================================
     * @private
     */
    _updateVolumeUI() {
        if (!this._osdEl) return;

        // Locate cached or live DOM elements
        const btn = this._osdVolumeBtnEl || this._osdEl.querySelector('#osdVolumeBtn');
        const slider = this._osdVolumeSliderEl || this._osdEl.querySelector('#osdVolumeSlider');
        const fill = this._osdVolumeFillEl || this._osdEl.querySelector('#osdVolumeFill');

        if (!btn && !slider) return;

        // Determine mute state and volume level
        const isMuted = Boolean(this._player?.isMuted?.());
        const rawVol = this._player?.getVolume ? this._player.getVolume() : (MediaHelper.getSavedVolume() * 100);
        const volume = Math.max(0, Math.min(100, Math.round(rawVol)));

        // When muted, visual slider indicates silent (0%) level
        const displayVol = isMuted ? 0 : volume;

        // Synchronize native input range value
        if (slider && Number(slider.value) !== displayVol) {
            slider.value = displayVol;
        }

        // Synchronize track fill line width
        if (fill) {
            fill.style.width = `${displayVol}%`;
        }

        // Synchronize button icon, accessibility label, and shortcut tooltip
        if (btn) {
            let icon;
            if (isMuted || volume === 0) {
                icon = osdIcons.volumeOff;
            } else if (volume <= 50) {
                icon = osdIcons.volumeDown;
            } else {
                icon = osdIcons.volumeUp;
            }

            const label = isMuted ? (i18n.t('Unmute') || 'Unmute') : (i18n.t('Mute') || 'Mute');
            btn.innerHTML = icon;
            btn.setAttribute('aria-label', label);
            btn.title = `${label} (M)`;
        }
    }

    /**
     * ========================================================================
     * Volume Slider Scrubbing Event Handler
     * ========================================================================
     * Updates visual fill line in real-time as user scrubs slider thumb.
     * ========================================================================
     * @param {Event} e - Input scrub event.
     * @private
     */
    _handleVolumeSliderInput(e) {
        const val = parseFloat(e.target.value);
        if (this._osdVolumeFillEl) {
            this._osdVolumeFillEl.style.width = `${val}%`;
        }
        this._setVolume(val);
        this.resetAutoHide();
    }

    /**
     * ========================================================================
     * Volume Slider Release Event Handler
     * ========================================================================
     * Commits final volume level when user releases slider thumb.
     * ========================================================================
     * @param {Event} e - Change commit event.
     * @private
     */
    _handleVolumeSliderChange(e) {
        const val = parseFloat(e.target.value);
        this._setVolume(val);
        this.resetAutoHide();
    }

    /**
     * ========================================================================
     * Volume Mouse Wheel Event Handler
     * ========================================================================
     * Intercepts vertical mouse wheel scroll over the player or volume slider,
     * stepping volume up or down in 5% increments.
     * ========================================================================
     * @param {WheelEvent} e - Mouse wheel event.
     * @private
     */
    _handleVolumeWheel(e) {
        // Suppress volume scrolling when a modal or dropdown menu is active
        if (this.isModalOpen || (typeof document !== 'undefined' && document.querySelector('.modal-overlay.visible, .track-menu-overlay.visible, .osd-modal.visible, .chapters-modal-overlay.visible, .queue-modal-overlay.visible, .description-modal-overlay.visible, .resume-profiles-overlay.visible, .syncplay-overlay.visible, .track-menu.visible, .settings-menu.visible, .modal.visible, .osd-menu.visible'))) {
            return;
        }

        e.preventDefault();
        const step = 5;
        const currentVol = this._player?.getVolume ? this._player.getVolume() : (MediaHelper.getSavedVolume() * 100);
        const isMuted = Boolean(this._player?.isMuted?.());

        let newVol;
        if (e.deltaY < 0) {
            // Scroll Up: increase sound level and unmute if necessary
            if (isMuted && this._player && typeof this._player.setMuted === 'function') {
                this._player.setMuted(false);
            }
            newVol = Math.min(100, currentVol + step);
        } else if (e.deltaY > 0) {
            // Scroll Down: decrease sound level
            newVol = Math.max(0, currentVol - step);
        }

        if (newVol !== undefined) {
            this._setVolume(newVol);

            // Display transient stealth HUD when full OSD is hidden
            if (!this._isOsdVisible) {
                this.showStealthHud('volume', `${Math.round(newVol)}%`);
            }
        }
    }

    _seekTimeline(direction, e) {
        if (!PlayerSettings.get('confirmSeekWithOK')) {
            this._executeAction(direction === 'left' ? 'rewind' : 'fastForward', e?.repeat === true);
            return;
        }
        const backwards = direction === 'left';
        const step = PlayerSettings.get(backwards ? 'skipBackLength' : 'skipForwardLength');
        // Only native repeated keydowns prove a hold. Separate taps and remote
        // commands without repeat metadata must always use the base step.
        const held = e?.repeat === true && this._seekHeldDirection === direction;
        this._performDebouncedSeek(step * 10000 * (backwards ? -1 : 1), true, held);
        this._seekHeldDirection = direction;
    }

    _performDebouncedSeek(offsetTicks, requireConfirmation = false, held = false) {
        try {
            if (isNaN(offsetTicks)) return;
            if (this._seekRequiresConfirmation !== requireConfirmation) this._clearSeekState();
            this._seekRequiresConfirmation = requireConfirmation;
            const now = Date.now();
            const lastSeek = requireConfirmation ? null : this._lastAutomaticSeek;
            const inBurst = lastSeek && now - lastSeek.at < SEEK_BURST_WINDOW_MS;
            const seeking = !requireConfirmation && this._isPlayerSeeking();
            const ready = this._player.canSeekImmediately !== false;
            const immediate = !requireConfirmation && this._seekTargetTicks === null && ready && !inBurst && !seeking && !held;

            /*
             * ====================================================================
             * SEEK DIRECTION REVERSAL & ACCELERATION RESET
             * ====================================================================
             * Check if the user has changed direction during the active scrub session
             * (e.g., from forward to backward or vice versa). When the user preference
             * 'resetSeekSpeedOnDirectionChange' is enabled, immediately reset the
             * scrub start time and hold elapsed metrics so the speed multiplier
             * drops back to 1x. This gives the user precision control when overshooting
             * a scene without abruptly jumping backwards at high speed multipliers (up to 10x).
             * ====================================================================
             */
            const currentDirection = offsetTicks < 0 ? 'left' : 'right';
            if (this._seekDirection && this._seekDirection !== currentDirection) {
                if (PlayerSettings.get('resetSeekSpeedOnDirectionChange')) {
                    log.info(`Seek direction changed from ${this._seekDirection} to ${currentDirection} — resetting acceleration to 1x`);
                    this._seekStartTime = now;
                    this._seekHoldElapsed = 0;
                    this._seekLastInputTime = now;
                }
            }
            this._seekDirection = currentDirection;
            if (requireConfirmation) {
                // Native repeat proves this is still the same physical hold, even
                // if rendering or image decoding delayed delivery past the idle
                // timeout. Count bounded active intervals, not the whole stall.
                if (!held || this._seekLastInputTime === null) {
                    this._seekHoldElapsed = 0;
                } else {
                    this._seekHoldElapsed += Math.max(
                        0,
                        Math.min(now - this._seekLastInputTime, SEEK_HOLD_MAX_TICK_MS)
                    );
                }
            }
            this._seekLastInputTime = now;

            // In stealth layout when OSD is hidden, keep Layer 1 controls fully tucked away
            const isStealthHidden = PlayerSettings.get('osdLayout') === 'hidden' && !this._isOsdVisible;
            if (!isStealthHidden) {
                this.show();
                this.resetAutoHide();
            }

            if (this._seekTargetTicks === null) {
                // The decoder clock can still be at the old position after the leading skip.
                const startPos = lastSeek && (inBurst || seeking)
                    ? lastSeek.target
                    : (this._player.getCurrentPositionTicks?.() || 0);
                this._seekTargetTicks = startPos;
                this._seekInitialPos = startPos;
                this._seekStartTime = lastSeek && (inBurst || held) ? lastSeek.startedAt : now;

                /*
                 * ====================================================================
                 * PAUSE PLAYBACK ON SCRUB INITIALIZATION
                 * ====================================================================
                 * When the user begins scrubbing the seekbar (either via remote arrows
                 * or fast-forward/rewind actions), check the user's preference for
                 * pausePlaybackOnScrub. If enabled (true by default), capture the
                 * previous playback state and pause the video so the seek preview
                 * remains stationary while the user maneuvers the timeline.
                 *
                 * CRITICAL RESUME INTENT PRESERVATION:
                 * If consecutive seeks occur while a previous seek is still in flight
                 * or waiting on a hardware 'seeked' event, the player is already paused.
                 * We must preserve the existing resume intent (_seekResumePlayback or
                 * _seekPendingResume) rather than overwriting it with false.
                 * ====================================================================
                 */
                if (PlayerSettings.get('pausePlaybackOnScrub')) {
                    // Record whether playback was actively running before scrub started
                    this._seekResumePlayback = Boolean(
                        this._seekResumePlayback ||
                        this._seekPendingResume ||
                        !this._player.isPaused()
                    );
                    // Pause active playback during the scrub operation
                    if (this._seekResumePlayback && typeof this._player.pause === 'function') {
                        this._player.pause();
                        this.updatePlayPauseButton();
                    }
                } else {
                    // Setting disabled: do not capture or alter playback pause state
                    this._seekResumePlayback = false;
                }

                log.info(`Seek scrub session started from: ${this._formatTime(startPos)} (paused=${this._player.isPaused()})`);
            }

            /*
             * ── SEEK ACCELERATION & RAMP LOGIC ────────────────────────────────
             * The longer directional input is sustained, the faster the timeline
             * skips (graduating across 2x, 3x, 4x, 5x, and 10x multipliers).
             *
             * Governed by user preference 'enableSeekAcceleration' (enabled by default).
             * When disabled, the multiplier remains fixed at 1x so each step maintains
             * uniform linear progress.
             */
            const seekDuration = requireConfirmation
                ? this._seekHoldElapsed / 1000
                : (Date.now() - this._seekStartTime) / 1000;
            let speedMultiplier = 1;

            // Evaluate if progressive acceleration is permitted by player settings
            if (PlayerSettings.get('enableSeekAcceleration')) {
                if (requireConfirmation) {
                    // Confirmation mode: shorter hold thresholds for responsive ramping
                    if (seekDuration >= 4.5) speedMultiplier = 10;
                    else if (seekDuration >= 3) speedMultiplier = 5;
                    else if (seekDuration >= 2.25) speedMultiplier = 4;
                    else if (seekDuration >= 1.5) speedMultiplier = 3;
                    else if (seekDuration >= 0.75) speedMultiplier = 2;
                } else {
                    // Debounce mode: standard ramp intervals for automatic seeking
                    if (seekDuration >= 12) speedMultiplier = 10;
                    else if (seekDuration >= 8) speedMultiplier = 5;
                    else if (seekDuration >= 6) speedMultiplier = 4;
                    else if (seekDuration >= 4) speedMultiplier = 3;
                    else if (seekDuration >= 2) speedMultiplier = 2;
                }
            }

            if (isNaN(offsetTicks)) return;
            const adjustedOffset = offsetTicks * speedMultiplier;
            this._seekTargetTicks += adjustedOffset;

            const duration = (this._player.getDurationTicks && this._player.getDurationTicks()) || 0;
            if (this._seekTargetTicks < 0) this._seekTargetTicks = 0;
            if (this._seekTargetTicks > duration) this._seekTargetTicks = duration;

            if (this._seekDebounceTimer) clearTimeout(this._seekDebounceTimer);

            const previewPlayer = {
                getCurrentPositionTicks: () => this._seekTargetTicks,
                getDurationTicks: () => duration
            };
            this._updateTimeDisplay(previewPlayer, true); // true = skipHeavy
            this._updatePositionSlider(previewPlayer);

            // Cache the tooltip to avoid querySelector thrashing at 30fps
            if (!this._cachedTooltipEl) this._cachedTooltipEl = this._osdEl.querySelector('#osdSeekTooltip');
            const tooltip = this._cachedTooltipEl;

            if (isStealthHidden) {
                // In stealth mode with hidden OSD, present transient HUD badge with net scrub offset
                const initial = this._seekInitialPos !== null ? this._seekInitialPos : (this._player.getCurrentPositionTicks?.() || 0);
                const netOffsetTicks = this._seekTargetTicks - initial;
                const netOffsetSec = Math.max(1, Math.round(Math.abs(netOffsetTicks) / 10000000));
                const hudAction = netOffsetTicks < 0 ? 'seekBack' : 'seekForward';
                this.showStealthHud(hudAction, netOffsetSec);
            } else if (tooltip) {
                const speedIndicator = speedMultiplier > 1 ? ` (${speedMultiplier}x)` : '';
                const forceHours = duration >= 3600 * 10000000;
                const timeText = this._formatTime(this._seekTargetTicks, forceHours) + speedIndicator;

                /* Update the text span (always shown) */
                if (this._cachedTooltipTextEl) {
                    this._cachedTooltipTextEl.textContent = timeText;
                } else {
                    /* Fallback: element without child structure (shouldn't happen) */
                    tooltip.textContent = timeText;
                }

                tooltip.classList.add('visible');
                const percent = duration > 0 ? (this._seekTargetTicks / duration) * 100 : 0;
                tooltip.style.left = percent + '%';

                /* Update trickplay thumbnail (only if enabled and data is available) */
                this._updateTrickplayTooltip(this._seekTargetTicks);
            }

            if (requireConfirmation) {
                if (this._seekHoldTimer) clearTimeout(this._seekHoldTimer);
                // Clear the speed badge on inactivity, but retain hold evidence
                // until keyup, a fresh keydown or a direction change. A delayed
                // native repeat must not restart acceleration from zero.
                this._seekHoldTimer = setTimeout(() => this._resetSeekHold(false), SEEK_HOLD_IDLE_MS);
                this._seekDebounceTimer = null;
                return;
            }

            let repeatDelay = SEEK_REPEAT_DELAY_MS;
            if (this._player.backendType === 'tizen') {
                repeatDelay = ready ? TIZEN_SEEK_REPEAT_DELAY_MS : TIZEN_STARTUP_SEEK_DELAY_MS;
            }
            const commit = () => {
                this._seekDebounceTimer = null;
                // ExoPlayer reports completion through its async bridge. Let that
                // request finish before sending the latest accumulated position.
                if (this._player.backendType === 'exoplayer' && this._isPlayerSeeking()) {
                    this._seekDebounceTimer = setTimeout(commit, repeatDelay);
                    return;
                }
                // Capture resume playback flag before clearing session state
                const resumePlayback = this._seekResumePlayback;
                try {
                    if (this._seekTargetTicks !== null && this._player.seek) {
                        const target = this._seekTargetTicks;
                        // TizenAVPlayer owns AVPlay readiness, serialization,
                        // deferred operations and recovery for these requests.
                        log.debug(`Automatic seek dispatch (${this._player.backendType || 'local'}) after ${Date.now() - this._seekLastInputTime} ms`);
                        this._player.seek(target);
                        this._lastAutomaticSeek = { target, at: this._seekLastInputTime, startedAt: this._seekStartTime };
                    }
                } catch (e) {
                    log.error('Deferred seek failed:', e);
                } finally {
                    // Reset internal seek tracking properties
                    this._seekTargetTicks = null;
                    this._seekInitialPos = null;
                    this._seekStartTime = null;
                    this._seekDebounceTimer = null;
                    this._isDraggingSeekbar = false;
                    this._osdSliderRowEl?.classList.remove('dragging');
                    this._osdBottomEl?.classList.remove('dragging');
                    this._seekResumePlayback = false;
                    if (tooltip) tooltip.classList.remove('visible');

                    /* Hide trickplay thumbnail when seek session ends */
                    this._hideTrickplayThumb();

                    /*
                     * If playback was paused specifically for this scrub session,
                     * unpause the player now that the position jump has been applied.
                     */
                    if (resumePlayback) {
                        this._restoreSeekPlayback(resumePlayback);
                    }
                }
            };
            if (immediate) commit();
            else this._seekDebounceTimer = setTimeout(commit, repeatDelay);

        } catch (err) {
            // Log the error but do NOT wipe _seekTargetTicks — an error in
            // show()/resetAutoHide() must not destroy the accumulated seek position.
            log.error('Seek error (non-critical):', err);
        }
    }

    updatePlayPauseButton() {
        if (!this._osdPlayPauseBtnEl || !this._player) return;

        const isPaused = this._player.isPaused();
        // Toggle only osd-btn-paused — avoid replacing the entire className which
        // would wipe transient classes like .magic-hover and .focused on every call.
        this._osdPlayPauseBtnEl.classList.toggle('osd-btn-paused', isPaused);

        // Update the inner SVG icons directly from unified properties
        this._osdPlayPauseBtnEl.innerHTML = isPaused ? osdIcons.play : osdIcons.pause;
    }

    /**
     * Resolves the appropriate replay/rewind SVG icon based on the configured skip backward seconds.
     * Maps 5s -> replay5, 10s -> replay10, 15s -> replay15, 20s -> replay20, 30s & 60s -> replay30.
     * @param {number} [seconds] Optional duration in seconds; defaults to PlayerSettings skipBackLength
     * @returns {string} SVG icon HTML string
     */
    _getRewindIcon(seconds) {
        const icons = typeof osdIcons !== 'undefined' ? osdIcons : {};
        // Resolve seconds from parameter or user preferences
        const sec = seconds !== undefined
            ? Number(seconds)
            : Math.round((PlayerSettings.get('skipBackLength') || this._config?.seekStepBack || 10000) / 1000);

        // Map duration to corresponding SVG icon (60s uses 30s icon per design)
        switch (sec) {
            case 5:
                return icons.replay5 || icons.fastRewind || '';
            case 10:
                return icons.replay10 || icons.fastRewind || '';
            case 15:
                return icons.replay15 || icons.fastRewind || '';
            case 20:
                return icons.replay20 || icons.fastRewind || '';
            case 30:
            case 60:
                return icons.replay30 || icons.fastRewind || '';
            default:
                return icons.replay10 || icons.fastRewind || '';
        }
    }

    /**
     * Resolves the appropriate forward SVG icon based on the configured skip forward seconds.
     * Maps 5s -> forward5, 10s -> forward10, 15s -> forward15, 20s -> forward20, 30s & 60s -> forward30.
     * @param {number} [seconds] Optional duration in seconds; defaults to PlayerSettings skipForwardLength
     * @returns {string} SVG icon HTML string
     */
    _getForwardIcon(seconds) {
        const icons = typeof osdIcons !== 'undefined' ? osdIcons : {};
        // Resolve seconds from parameter or user preferences
        const sec = seconds !== undefined
            ? Number(seconds)
            : Math.round((PlayerSettings.get('skipForwardLength') || this._config?.seekStepForward || 10000) / 1000);

        // Map duration to corresponding SVG icon (60s uses 30s icon per design)
        switch (sec) {
            case 5:
                return icons.forward5 || icons.fastForward || '';
            case 10:
                return icons.forward10 || icons.fastForward || '';
            case 15:
                return icons.forward15 || icons.fastForward || '';
            case 20:
                return icons.forward20 || icons.fastForward || '';
            case 30:
            case 60:
                return icons.forward30 || icons.fastForward || '';
            default:
                return icons.forward10 || icons.fastForward || '';
        }
    }

    /**
     * Updates the inner HTML of the rewind and fastForward buttons with the appropriate
     * numeric skip icon matching the user's configured skip lengths (unless combined skip buttons is enabled).
     */
    _updateSkipButtonIcons() {
        if (!this._osdEl || PlayerSettings.get('osdCombineSkipButtons') === true) return;

        // Update rewind button icon
        const rewindBtn = this._osdEl.querySelector('[data-action="rewind"]');
        if (rewindBtn) {
            rewindBtn.innerHTML = this._getRewindIcon();
        }

        // Update fast-forward button icon
        const fastForwardBtn = this._osdEl.querySelector('[data-action="fastForward"]');
        if (fastForwardBtn) {
            fastForwardBtn.innerHTML = this._getForwardIcon();
        }
    }

    _startUpdates() {
        if (this._updateTimer) return;

        log.debug('Starting OSD update loop (Interval:', this._config.updateInterval, 'ms)');
        this._updateTimer = setInterval(() => this._updateState(), this._config.updateInterval);
    }

    _stopUpdates() {
        if (!this._updateTimer) return;

        log.debug('Stopping OSD update loop');
        clearInterval(this._updateTimer);
        this._updateTimer = null;
    }

    /**
     * Main OSD update tick. Handles time/progress updates and 
     * synchronized state changes.
     * @private
     */
    _updateState() {
        try {
            // Always update playback info if active (it has its own visibility check)
            if (this.activeMenu && this.activeMenu === this.playbackInfo) {
                this.playbackInfo.update();
            }

            // Optimization: If OSD is completely hidden (no menus, no overlays),
            // skip DOM updates. The timer should ideally be stopped, but we guard here too.
            if (!this._isOsdVisible && !this.activeMenu && !this.upNextDialog?.isVisible) {
                return;
            }

            // Seek Safety: skip updates while the user is actively scrubbing
            if (this._seekTargetTicks !== null) {
                if (
                    !this._seekRequiresConfirmation &&
                    this._seekStartTime &&
                    Date.now() - this._seekStartTime > 30000
                ) {
                    log.warn('Seek session safety timeout (30s). Resetting.');
                    this._seekTargetTicks = null;
                    this._seekStartTime = null;
                    const tooltip = this._osdEl.querySelector('#osdSeekTooltip');
                    if (tooltip) tooltip.classList.remove('visible');
                } else {
                    return;
                }
            }

            this._updateTimeDisplay(this._player);
            this._updateClock();

            if (!this._isDraggingSeekbar) {
                this._updatePositionSlider(this._player);
            }

            this.updatePlayPauseButton();
        } catch (e) {
            log.error('Error in OSD update loop:', e);
        }
    }

    /**
     * Update the current/total time strings on the OSD.
     * @param {Object} player 
     * @param {boolean} skipHeavy - Skip less critical updates during rapid seeks
     * @private
     */
    _updateTimeDisplay(player, skipHeavy = false) {
        if (!this._osdCurrentTimeEl || !this._osdTotalTimeEl) return;

        const current = player.getCurrentPositionTicks ? player.getCurrentPositionTicks() : 0;
        const duration = player.getDurationTicks ? player.getDurationTicks() : 0;

        // Force hours if > 1h to prevent layout shifts when jumping between hours
        const forceHours = duration >= 3600 * 10000000;

        // Current time
        const timeStr = this._formatTime(current, forceHours);
        if (this._osdCurrentTimeEl.textContent !== timeStr) {
            this._osdCurrentTimeEl.textContent = timeStr;
        }

        // Time string for the duration label (right side)
        const timeDisplayMode = PlayerSettings.get('osdTimeDisplayMode') || 'total';
        const isRemaining = timeDisplayMode === 'remaining';
        const durationDisplayTicks = isRemaining ? (duration - current) : duration;

        const totalStr = (isRemaining ? '-' : '') + this._formatTime(durationDisplayTicks, forceHours);
        if (this._osdTotalTimeEl.textContent !== totalStr) {
            this._osdTotalTimeEl.textContent = totalStr;
        }

        // Honor the "Hide Ends At" preference. Applied before the heavy-update
        // guard so the visibility stays correct even during rapid seeks, and on
        // the next tick after the setting is changed mid-playback.
        const endsAtEl = this._osdEl.querySelector('#osdEndsAt');
        const hideEndsAt = PlayerSettings.get('osdHideEndsAt') === true;
        if (endsAtEl) {
            const desiredDisplay = hideEndsAt ? 'none' : '';
            if (endsAtEl.style.display !== desiredDisplay) {
                endsAtEl.style.display = desiredDisplay;
            }
        }

        // Heavy updates (localization/extra elements)
        if (skipHeavy) return;

        // Update "Ends at" time (only when it is meant to be visible)
        if (endsAtEl && !hideEndsAt && duration > 0) {
            const remaining = duration - current;
            // Use timeManager.now() so offline Tizen/WebOS TVs accurately reflect local time
            const endTime = new Date(timeManager.now().getTime() + (remaining / 10000));
            // Use 12h/24h format based on user preference via i18n helper
            const endStr = i18n.t('EndsAtValue', [i18n.formatLocalTime(endTime)]);
            if (endsAtEl.textContent !== endStr) {
                endsAtEl.textContent = endStr;
            }
        }

        /*
         * "Total & Remaining" mode: the seek bar keeps showing the total duration
         * (its unchanged default), while the remaining value is paired next to the
         * Ends At indicator so both are visible at once. The companion follows the
         * Ends At visibility (including the Hide Ends At preference) to avoid an
         * orphan value in the controls row.
         */
        const companionEl = this._osdRemainingTimeEl;
        if (companionEl) {
            const showBoth = timeDisplayMode === 'both' && !hideEndsAt && duration > 0;
            if (showBoth) {
                const companionStr = '-' + this._formatTime(duration - current, forceHours);
                if (companionEl.textContent !== companionStr) {
                    companionEl.textContent = companionStr;
                }
                companionEl.classList.remove('hidden');
            } else if (!companionEl.classList.contains('hidden')) {
                companionEl.classList.add('hidden');
            }
        }
    }

    /**
     * Sync the position slider and fill bar with the player position.
     * @param {Object} player 
     * @private
     */
    _updatePositionSlider(player) {
        if (!this._osdPositionSliderEl || !this._osdPositionFillEl) return;

        const current = player.getCurrentPositionTicks ? player.getCurrentPositionTicks() : 0;
        const duration = player.getDurationTicks ? player.getDurationTicks() : 0;

        const percent = duration > 0 ? (current / duration) * 100 : 0;

        // Only update DOM if value changed significantly (save paint cycles)
        const currentVal = parseFloat(this._osdPositionSliderEl.value);
        if (Math.abs(currentVal - percent) > 0.01) {
            this._osdPositionSliderEl.value = percent;
        }

        /* Always update the fill bar width to ensure visual sync, even if the value was set manually */
        this._osdPositionFillEl.style.width = percent + '%';
    }

    /**
     * Update the wall clock on the OSD.
     * @private
     */
    _updateClock() {
        if (!this._osdClockEl) return;

        if (PlayerSettings.get('timeFormat') === 'none') {
            this._osdClockEl.style.display = 'none';
            return;
        }
        this._osdClockEl.style.display = '';
        // Use high-precision local time from TimeManager (Tizen/WebOS/Jellyfin LAN sync)
        const timeStr = i18n.formatLocalTime(timeManager.now());
        if (this._osdClockEl.textContent !== timeStr) {
            this._osdClockEl.textContent = timeStr;
        }
    }

    _formatTime(ticks, forceHours = false) {
        if (!ticks) return forceHours ? '0:00:00' : '00:00';
        const totalSeconds = Math.floor(ticks / 10000000);
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        if (hours > 0 || forceHours) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
        return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
    _handlePositionSliderInput(e) {
        // Disallow scrubbing while OSD is hidden
        if (!this._isOsdVisible) {
            if (this._player) this._updatePositionSlider(this._player);
            return;
        }

        if (this._suppressSliderChange) {
            if (this._player) this._updatePositionSlider(this._player);
            return;
        }

        if (this._seekRequiresConfirmation) this._clearSeekState();

        /*
         * ====================================================================
         * SLIDER SCRUB DRAGGING & PAUSE STATE
         * ====================================================================
         * When mouse/pointer or remote dragging starts on the slider input,
         * engage the dragging flag and optionally pause active playback if
         * pausePlaybackOnScrub is enabled in settings.
         * ====================================================================
         */
        if (!this._isDraggingSeekbar) {
            this._isDraggingSeekbar = true;
            this._osdSliderRowEl?.classList.add('dragging');
            this._osdBottomEl?.classList.add('dragging');
            if (PlayerSettings.get('pausePlaybackOnScrub') && this._player) {
                this._seekResumePlayback = !this._player.isPaused();
                if (this._seekResumePlayback && typeof this._player.pause === 'function') {
                    this._player.pause();
                    this.updatePlayPauseButton();
                }
            }
        }
        this.resetAutoHide();

        const percentRaw = e.target.value;
        const percent = parseFloat(percentRaw);

        /* Update fill bar visually - use cached element for performance */
        if (this._osdPositionFillEl) {
            this._osdPositionFillEl.style.width = percent + '%';
        }

        /* Update time labels live */
        this._syncTimeDisplayToPercent(percent);

        /*
         * Touch scrub preview: during a finger drag the native range input only
         * emits 'input' events (no mousemove fires while dragging, and Android
         * synthetic mousemoves are suppressed), so mirror the keyboard-scrub
         * preview here: time tooltip plus trickplay thumbnail at the drag
         * position. Both are hidden again on 'change' (finger release).
         */
        const duration = this._player.getDurationTicks ? this._player.getDurationTicks() : 0;
        if (this._player && duration > 0) {
            const targetTicks = duration * (percent / 100);
            if (!this._cachedTooltipEl) this._cachedTooltipEl = this._osdEl.querySelector('#osdSeekTooltip');
            const tooltip = this._cachedTooltipEl;
            if (tooltip) {
                const forceHours = duration >= 3600 * 10000000;
                const timeText = this._formatTime(targetTicks, forceHours);
                if (this._cachedTooltipTextEl) {
                    this._cachedTooltipTextEl.textContent = timeText;
                } else {
                    tooltip.textContent = timeText;
                }
                tooltip.classList.add('visible');
                tooltip.style.left = percent + '%';

                this._updateTrickplayTooltip(targetTicks);
            }
        }
    }

    /**
     * Manually sync the current and remaining time displays to a given percentage.
     * Used during dragging/scrubbing to avoid waiting for the next update loop.
     * @param {number} percent - 0 to 100
     * @private
     */
    _syncTimeDisplayToPercent(percent) {
        if (!this._player) return;

        const duration = this._player.getDurationTicks ? this._player.getDurationTicks() : 0;
        if (!duration) return;

        const currentTicks = duration * (percent / 100);
        const forceHours = duration >= 3600 * 10000000;

        if (this._osdCurrentTimeEl) {
            this._osdCurrentTimeEl.textContent = this._formatTime(currentTicks, forceHours);
        }

        const timeDisplayMode = PlayerSettings.get('osdTimeDisplayMode') || 'total';
        const isRemaining = timeDisplayMode === 'remaining';
        const durationDisplayTicks = isRemaining ? (duration - currentTicks) : duration;
        const totalStr = (isRemaining ? '-' : '') + this._formatTime(durationDisplayTicks, forceHours);

        if (this._osdTotalTimeEl) {
            this._osdTotalTimeEl.textContent = totalStr;
        }
    }

    /**
     * Handle manual dragging with the Magic Cursor or Mouse.
     * This simulates the native range input behavior for smoother scrubbing.
     * @param {MouseEvent} e 
     * @private
     */
    _handlePositionSliderManualDrag(e) {
        if (!this._osdPositionSliderEl || !this._player) return;

        const rect = this._osdPositionSliderEl.getBoundingClientRect();
        let percent = ((e.clientX - rect.left) / rect.width) * 100;
        percent = Math.max(0, Math.min(100, percent));

        /* Update the native input value so a subsequent 'change' event works */
        this._osdPositionSliderEl.value = percent;

        /* Force input logic to fire */
        this._handlePositionSliderInput({ target: this._osdPositionSliderEl });

        /* Also show the tooltip since we are dragging */
        this._handlePositionSliderMouseMove(e);
    }

    _handlePositionSliderChange(e) {
        // Disallow commits to timeline while OSD is hidden
        if (!this._isOsdVisible) {
            if (this._player) this._updatePositionSlider(this._player);
            return;
        }

        if (this._suppressSliderChange) {
            this._suppressSliderChange = false;
            // Revert the rogue value=0 change that the TV browser forced upon us
            if (this._player) {
                this._updatePositionSlider(this._player);
            }
            return;
        }

        // Capture scrub playback restore state before resetting drag
        const resumePlayback = this._seekResumePlayback;
        this._isDraggingSeekbar = false;
        this._osdSliderRowEl?.classList.remove('dragging');
        this._osdBottomEl?.classList.remove('dragging');
        this._seekResumePlayback = false;

        /* Hide the scrub preview (time tooltip + trickplay thumb) shown during the drag */
        const dragTooltip = this._cachedTooltipEl || this._osdEl.querySelector('#osdSeekTooltip');
        if (dragTooltip) dragTooltip.classList.remove('visible');
        this._hideTrickplayThumb();

        try {
            if (this._seekRequiresConfirmation) this._clearSeekState(false);
            const duration = this._player.getDurationTicks ? this._player.getDurationTicks() : 0;
            const percent = e.target.value / 100;
            const targetTicks = duration * percent;

            // Optimistic update
            this._updatePositionSlider({
                getCurrentPositionTicks: () => targetTicks,
                getDurationTicks: () => duration
            });

            this._player.seek(targetTicks);
        } catch (err) {
            log.error('Slider seek failed:', err);
        } finally {
            /*
             * Restore active playback if paused when scrubbing began
             */
            if (resumePlayback) {
                this._restoreSeekPlayback(resumePlayback);
            }
            this.updatePlayPauseButton();
        }
    }

    _handlePositionSliderMouseMove(e) {
        if (!PlayerSettings.get('enableHoverTrickplay') || this._seekTargetTicks !== null || !this._player) return;

        const duration = this._player.getDurationTicks ? this._player.getDurationTicks() : 0;
        if (!duration) return;

        const rect = this._osdPositionSliderEl.getBoundingClientRect();
        // Calculate relative position to the slider
        let percent = (e.clientX - rect.left) / rect.width;
        percent = Math.max(0, Math.min(1, percent));

        const targetTicks = duration * percent;

        if (!this._cachedTooltipEl) this._cachedTooltipEl = this._osdEl.querySelector('#osdSeekTooltip');
        const tooltip = this._cachedTooltipEl;

        if (tooltip) {
            const forceHours = duration >= 3600 * 10000000;
            const timeText = this._formatTime(targetTicks, forceHours);

            if (this._cachedTooltipTextEl) {
                this._cachedTooltipTextEl.textContent = timeText;
            } else {
                tooltip.textContent = timeText;
            }

            tooltip.classList.add('visible');
            tooltip.style.left = (percent * 100) + '%';

            this._updateTrickplayTooltip(targetTicks);
        }
    }

    _handlePositionSliderMouseLeave(e) {
        if (this._isDraggingSeekbar || this._seekTargetTicks !== null) return; // Scrubbing handles its own hide logic

        const tooltip = this._cachedTooltipEl || this._osdEl.querySelector('#osdSeekTooltip');
        if (tooltip) {
            tooltip.classList.remove('visible');
        }
        this._hideTrickplayThumb();
    }

    _onMediaStreamsChange(e) {
        if (e.audioStreamIndex !== undefined) {
            this._currentAudioIndex = e.audioStreamIndex;
        }
        if (e.subtitleStreamIndex !== undefined) {
            this._currentSubtitleIndex = e.subtitleStreamIndex;
        }
        if (e.secondarySubtitleStreamIndex !== undefined) {
            this._currentSecondarySubtitleIndex = e.secondarySubtitleStreamIndex;
        }

        // Re-evaluate HDR/Dolby Vision OSD theme whenever active media streams change
        this.updateHdrTheme();
    }

    _resetSeekHold(released = true) {
        if (this._seekHoldTimer) clearTimeout(this._seekHoldTimer);
        this._seekHoldTimer = null;
        if (released) {
            this._seekHeldDirection = null;
            this._seekLastInputTime = null;
            this._seekHoldElapsed = 0;
        }
        if (!this._seekRequiresConfirmation) return;
        if (this._cachedTooltipTextEl && this._seekTargetTicks !== null) {
            this._cachedTooltipTextEl.textContent = this._formatTime(
                this._seekTargetTicks,
                this._player.getDurationTicks() >= 3600 * 10000000
            );
        }
    }

    _isPlayerSeeking() {
        return Boolean(
            (typeof this._player.isSeeking === 'function' ? this._player.isSeeking() : this._player.isSeeking) ||
            this._player._isSeeking
        );
    }

    /*
     * Resumes playback after committing or exiting a timeline seek scrub session
     * if playback was active prior to scrubbing or requested by the confirm key.
     *
     * @param {boolean} resumePlayback - Whether to unpause playback
     * @param {boolean} [force=false]  - Force immediate unpause, bypassing seeking gate
     */
    _restoreSeekPlayback(resumePlayback, force = false) {
        // Exit early if playback should not resume or player instance is gone
        if (!resumePlayback || !this._player) return;

        /*
         * ====================================================================
         * ACTIVE HARDWARE SEEK PLAYBACK RESUME GATE
         * ====================================================================
         * When a seek is committed (either via OK button confirmation or after
         * the debounce timer elapses), the underlying player backend (AVPlay,
         * WebOS, or HTML5 video) begins asynchronous demuxing and buffering
         * to the target position.
         *
         * If unpause() is executed synchronously while that asynchronous seek
         * is in flight, the player unpauses the existing audio/video pipeline
         * at the PRE-SEEK position! This manifests as several seconds of audio
         * and video playback from the old point before abruptly jumping to the
         * seeked target.
         *
         * To eliminate this, if the player is actively seeking and force is not
         * asserted, we defer unpausing until the authoritative 'seeked' event
         * fires from the hardware demuxer.
         *
         * The webOS and HTML5 backends hold the play until the seek lands
         * themselves (queuesPostSeekPlay). webOS carries out a seek on a paused
         * element only once playback starts, so waiting here for 'seeked' only
         * added the 3.5 s timeout to every scrub (LG C4, native HLS remux).
         * ====================================================================
         */
        if (!force && this._isPlayerSeeking() && !this._player.queuesPostSeekPlay && typeof this._player.on === 'function') {
            log.info('OSDController: Deferring playback resume until seeked event completes');
            // Flag that playback resumption is waiting on the hardware seeked event
            this._seekPendingResume = true;
            this._armSeekResumeTimeout();
            return;
        }

        this._seekPendingResume = false;
        if (this._seekResumeTimeout) {
            clearTimeout(this._seekResumeTimeout);
            this._seekResumeTimeout = null;
        }
        try {
            // Attempt standard unpause first, falling back to play if required
            if (typeof this._player.unpause === 'function') {
                this._player.unpause();
            } else if (typeof this._player.play === 'function') {
                this._player.play();
            }
        } catch (err) {
            log.error('Could not resume playback after timeline preview:', err);
        }
        // Keep OSD play/pause button state in sync with actual playback state
        this.updatePlayPauseButton();
    }

    _armSeekResumeTimeout() {
        // Clear any previous safety timer before arming a new one
        if (this._seekResumeTimeout) {
            clearTimeout(this._seekResumeTimeout);
        }
        // Arm 3.5s safety timeout: if hardware demuxer stalls or swallows seeked,
        // force playback resumption so the player never stays frozen forever
        this._seekResumeTimeout = setTimeout(() => {
            this._seekResumeTimeout = null;
            if (this._seekPendingResume && !this._seekResumePlayback) {
                log.warn('OSDController: Seek resume timeout reached (3.5s) — forcing playback resume');
                this._seekPendingResume = false;
                this._restoreSeekPlayback(true, true);
            }
        }, 3500);
    }

    _onPlayerSeeked(e) {
        // Disarm safety timeout as the authoritative hardware event has arrived
        if (this._seekResumeTimeout) {
            clearTimeout(this._seekResumeTimeout);
            this._seekResumeTimeout = null;
        }
        // If playback was deferred awaiting this seek completion, resume now
        if (this._seekPendingResume && !this._seekResumePlayback) {
            log.info('OSDController: Received seeked event — restoring deferred playback');
            this._seekPendingResume = false;
            this._restoreSeekPlayback(true, true);
        }
        // Update OSD timeline, clock, and trickplay elements with post-seek state
        this._updateState();
    }

    _clearSeekState(restorePlayback = true) {
        const resumePlayback = this._seekResumePlayback;
        this._seekResumePlayback = false;
        this._resetSeekHold();
        this._seekRequiresConfirmation = false;
        this._seekLastInputTime = null;
        this._lastAutomaticSeek = null;
        this._seekConfirmTime = null;
        this._seekDirection = null;
        if (this._seekDebounceTimer) {
            clearTimeout(this._seekDebounceTimer);
            this._seekDebounceTimer = null;
        }
        this._seekTargetTicks = null;
        this._seekInitialPos = null;
        this._seekStartTime = null;
        this._isDraggingSeekbar = false;
        this._osdSliderRowEl?.classList.remove('dragging');
        this._osdBottomEl?.classList.remove('dragging');

        const tooltip = this._osdEl?.querySelector('#osdSeekTooltip');
        if (tooltip) tooltip.classList.remove('visible');
        this._hideTrickplayThumb();

        // Only cancel pending resume and safety timeout if we are NOT restoring playback
        // (i.e. explicit cancellation such as user pressing pause or back)
        if (!restorePlayback) {
            if (this._seekResumeTimeout) {
                clearTimeout(this._seekResumeTimeout);
                this._seekResumeTimeout = null;
            }
            this._seekPendingResume = false;
        }

        if (restorePlayback) this._restoreSeekPlayback(resumePlayback);
    }

    _onPlayerSeek(e) {
        // Automatic scrubbing ignores intermediate seek events from a previous
        // commit. A confirmation preview has not sought yet: an external seek
        // (chapter, server remote or SyncPlay) supersedes that preview.
        if (this._seekTargetTicks !== null && !this._seekRequiresConfirmation) {
            log.info('Ignoring player seek event during active scrub session');
            return;
        }
        this._lastAutomaticSeek = null;

        // Only clear OSD seek state if an uncommitted scrub session is active.
        // If this._seekTargetTicks is null, the seek was committed by OSD debounce
        // or confirmation, and clearing here would prematurely disarm _seekPendingResume.
        if (this._seekTargetTicks !== null) {
            this._clearSeekState(false);
        }

        if (e && e.positionTicks !== undefined) {
            // Optimistic update for UI responsiveness
            const tempPlayer = {
                getCurrentPositionTicks: () => e.positionTicks,
                getDurationTicks: () => this._player.getDurationTicks ? this._player.getDurationTicks() : 0
            };
            this._updateTimeDisplay(tempPlayer);
            this._updatePositionSlider(tempPlayer);

            /*
             * If the user seeks BEFORE the Up Next trigger threshold, reset the
             * shown/hidden flags so the dialog can re-trigger when they naturally
             * reach the outro again.
             *
             * Use the cached _upNextShowAtTicks (computed from the last chapter or
             * time-based method) so seeks WITHIN the outro region don't reset the
             * flags and cause the dialog to reappear with a focus-stealing
             * toggleUpNext(true) call.
             *
             * Fall back to 45 s remaining if _upNextShowAtTicks is not yet set
             * (e.g. the user seeks before playback reaches the threshold calculation).
             */
            const duration = this._player.getDurationTicks ? this._player.getDurationTicks() : 0;
            if (duration > 0) {
                const threshold = this._upNextShowAtTicks ?? (duration - 45 * 10_000_000);
                if (e.positionTicks < threshold) {
                    // Genuinely before the outro region — allow the dialog to re-trigger
                    if (this._upNextShown || this._upNextHiddenByUser) {
                        log.debug('[UpNext] Seek reset — dialog will re-trigger near end');
                        this._upNextShown = false;
                        this._upNextHiddenByUser = false;
                        // Hide the dialog if it's still visible
                        if (this.upNextDialog?.isVisible) {
                            this.upNextDialog.hide();
                            if (this.activeMenu === this.upNextDialog) {
                                this.activeMenu = null;
                            }
                            this._cacheFocusableElements();
                        }
                    }
                }
                // Seeking within the outro: keep flags as-is, no retrigger
            }
        }
    }

    // =========================================================================
    // Up Next Dialog management
    // =========================================================================

    /**
     * Open or close the Chapters list modal.
     * Follows the same pattern as togglePlaybackInfo().
     *
     * @param {boolean} show - True to open, false to close.
     */
    toggleChaptersModal(show) {
        if (show) {
            /* Gather chapters and current playback position from the player. */
            const chapters = this._player?.getChapters?.() || [];
            const currentItem = this._currentItem ?? null;
            const positionTicks = this._player?.getCurrentPositionTicks?.() ?? 0;

            if (chapters.length === 0) {
                log.info('toggleChaptersModal: no chapters available, skipping.');
                return;
            }

            this.activeMenu = this.chaptersModal;
            this.chaptersModal.open(chapters, positionTicks, currentItem);

            /* Rebuild cache now that the modal DOM has been injected. */
            this._cacheFocusableElements();

            /* Move focus to the overlay row where the chapter list lives. */
            this._currentFocusRow = -1;
            this._currentFocusIndex = 0;
            this._updateFocus();
        } else {
            if (this.activeMenu === this.chaptersModal) {
                this.activeMenu = null;
            }
            this.chaptersModal.hide();
            this._cacheFocusableElements();

            /* Restore OSD and return focus to controls. */
            this.show();
            this._currentFocusRow = 1;
            const playIdx = this._findActionIndex('togglePlay');
            if (playIdx !== -1) this._currentFocusIndex = playIdx;
            this._updateFocus();
        }
    }

    /**
     * Open or close the Queue modal.
     * Follows the same pattern as togglePlaybackInfo().
     *
     * @param {boolean} show - True to open, false to close.
     */
    toggleQueueModal(show) {
        if (show) {
            this.activeMenu = this.queueModal;
            this.queueModal.open();

            /* Rebuild cache now that the modal DOM has been injected. */
            this._cacheFocusableElements();

            this._currentFocusRow = -1;
            this._currentFocusIndex = 0;
            this._updateFocus();
        } else {
            if (this.activeMenu === this.queueModal) {
                this.activeMenu = null;
            }
            this.queueModal.hide();
            this._cacheFocusableElements();

            this.show();
            this._currentFocusRow = 1;
            const playIdx = this._findActionIndex('togglePlay');
            if (playIdx !== -1) this._currentFocusIndex = playIdx;
            this._updateFocus();
        }
    }

    /**
     * Open or close the Lyrics modal.
     * Follows the same pattern as toggleChaptersModal().
     *
     * @param {boolean} show - True to open, false to close.
     */
    toggleLyricsModal(show) {
        if (show) {
            // TOGGLE: If it's already open, close it instead.
            if (this.activeMenu === this.lyricsModal && this.lyricsModal._isVisible) {
                this.toggleLyricsModal(false);
                return;
            }

            // PlayerPage is responsible for fetching and maintaining lyrics data.
            // We just ask for the current cached lyrics.
            if (!this._playerPage || !this._playerPage._currentLyrics) {
                log.info('toggleLyricsModal: No lyrics available yet.');
                return;
            }

            const positionTicks = this._player?.getCurrentPositionTicks?.() ?? 0;

            this.activeMenu = this.lyricsModal;
            this.lyricsModal.open(this._playerPage._currentLyrics, positionTicks);

            document.body.classList.add('lyrics-active');

            /* Rebuild cache now that the modal DOM has been injected. */
            this._cacheFocusableElements();

            /* 
             * -----------------------------------------------------------------
             * LYRICS MODAL FOCUS TRANSITION
             * -----------------------------------------------------------------
             * Shift focus from the controls row to the overlay row (Row -1),
             * targeting the close button in the lyrics modal header. This
             * allows immediate keyboard navigation and D-pad control.
             * -----------------------------------------------------------------
             */
            this._currentFocusRow = -1;
            const closeBtn = this.lyricsModal.el?.querySelector('.osd-offset-close');
            const closeIdx = closeBtn ? this._cachedOverlayRow.indexOf(closeBtn) : -1;
            this._currentFocusIndex = closeIdx !== -1 ? closeIdx : 0;
            this._updateFocus();
        } else {
            if (this.activeMenu === this.lyricsModal) {
                this.activeMenu = null;
            }
            this.lyricsModal.hide();
            document.body.classList.remove('lyrics-active');
            this._cacheFocusableElements();

            this.show();
            this._currentFocusRow = 1;
            // Ensure focus is restored to the lyrics button specifically
            const lyricsIdx = this._findActionIndex('lyrics');
            this._currentFocusIndex = lyricsIdx !== -1 ? lyricsIdx : 0;
            this._updateFocus();
        }
    }

    /**
     * Open or close the Description modal.
     * Follows the same pattern as toggleChaptersModal().
     *
     * @param {boolean} show - True to open, false to close.
     */
    /**
     * Open or close the Confirm Exit modal.
     * @param {boolean} show - True to open, false to close.
     */
    toggleConfirmExitModal(show) {
        if (show) {
            this.activeMenu = this.confirmExitModal;
            this.confirmExitModal.open();
        } else {
            if (this.activeMenu === this.confirmExitModal) {
                this.activeMenu = null;
            }
            this.confirmExitModal.hide();
            this._cacheFocusableElements();
            this.show();
        }
    }

    /**
     * Confirmed playback exit.
     * Locks out the OSD and emits the final exit event to PlayerPage.
     */
    exitPlayerConfirmed() {
        this._isExiting = true;
        clearTimeout(this._autoHideTimer);
        this.hide();
        this.emit('exit');
    }

    toggleDescriptionModal(show) {
        if (show) {
            this.activeMenu = this.descriptionModal;
            this.descriptionModal.open(this._currentItem);
        } else {
            if (this.activeMenu === this.descriptionModal) {
                this.activeMenu = null;
            }
            this.descriptionModal.hide();
            this._cacheFocusableElements();
            this.show();
        }
    }

    /**
     * Open or close the technical Media Info modal.
     * Follows the BaseMenu modal lifecycle pattern.
     * 
     * @param {boolean} show - True to open, false to close.
     */
    toggleMediaInfoModal(show) {
        if (show) {
            this.activeMenu = this.playerMediaInfoModal;
            this.playerMediaInfoModal.open(this._currentItem);
        } else {
            if (this.activeMenu === this.playerMediaInfoModal) {
                this.activeMenu = null;
            }
            this.playerMediaInfoModal.hide();
            this._cacheFocusableElements();
            this.show();
        }
    }

    /**
     * Show or hide the Up Next dialog.
     * Follows the same toggle pattern as togglePlaybackInfo() / toggleSubtitleOffset().
     *
     * @param {boolean} show - True to show, false to hide
     */
    toggleUpNext(show) {
        if (show) {
            // Guard: only show if there's something to preview
            if (!this.upNextDialog._nextItem) return;

            /*
             * Abort any pending focus reset or auto-hide timer immediately so
             * delayed OSD park timers do not clobber Up Next focus asynchronously.
             */
            if (this._focusResetTimer) {
                clearTimeout(this._focusResetTimer);
                this._focusResetTimer = null;
            }
            if (this._autoHideTimer) {
                clearTimeout(this._autoHideTimer);
                this._autoHideTimer = null;
            }

            /*
             * Set activeMenu so handleInput() at the Row -1 delegation gate
             * (line: `if this._currentFocusRow === -1 && this.activeMenu && !isModal`)
             * will forward Left/Right/Enter/Back to the dialog's handleKey().
             *
             * We do NOT switch _currentFocusRow here — the user navigates to
             * the dialog by pressing Up from the controls row, same as any
             * other overlay widget (subtitle offset, skip-outro, etc.).
             */
            this.activeMenu = this.upNextDialog;
            this.upNextDialog.show();
            this._cacheFocusableElements();

            /*
             * Immediately place OSD focus on Row -1 at the "Play Now" button.
             *
             * Without this, _currentFocusRow stays wherever it was (controls or
             * seekbar) so Right/Left keys hit _navigate() for the wrong row and
             * cause unexpected seeks or control moves instead of moving between
             * Play Now ↔ Hide.
             */
            this._currentFocusRow = -1;
            const playNowBtn = this.upNextDialog.$el?.querySelector('.upnext-btn-play');
            const playNowIdx = playNowBtn ? this._cachedOverlayRow.indexOf(playNowBtn) : 0;
            this._currentFocusIndex = playNowIdx !== -1 ? playNowIdx : 0;
            this._updateFocus();
        } else {
            /* 
             * ========================================================================
             * DIALOG FOCUS ESCAPE RECOVERY
             * ========================================================================
             * Before hiding the Up Next dialog, determine if focus is currently held
             * inside it. If the dialog has active focus, hiding it would leave the D-pad
             * focus row stranded in Row -1 (Overlay row) with no active targets, causing
             * subsequent key events (such as the Back button or Enter) to route into
             * fallback exit actions that exit/close the entire player page.
             *
             * If focus was inside the dialog, we restore it back to the controls row.
             * ========================================================================
             */
            const focusedEl = this._getFocusedOverlayElement();
            const wasDialogFocused = focusedEl && this.upNextDialog.$el?.contains(focusedEl);

            this.upNextDialog.hide();

            // Only clear activeMenu if the dialog was the active one —
            // don't accidentally clobber a settings menu that might be open.
            if (this.activeMenu === this.upNextDialog) {
                this.activeMenu = null;
            }
            this._cacheFocusableElements();

            // Restore focus back to Play/Pause on the primary OSD playback controls
            // without forcing the main OSD to show up if it was hidden.
            if (wasDialogFocused) {
                // Return focus target to controls row (Row 1) Play/Pause
                this._currentFocusRow = 1;
                const playIdx = this._findActionIndex('togglePlay');
                if (playIdx !== -1) this._currentFocusIndex = playIdx;
                this._updateFocus();

                // Lock out inputs for 350ms to absorb keyboard-synthesized click events on the newly focused play button
                this._focusRestoreLockout = true;
                if (this._focusRestoreLockoutTimer) {
                    clearTimeout(this._focusRestoreLockoutTimer);
                }
                this._focusRestoreLockoutTimer = setTimeout(() => {
                    this._focusRestoreLockout = false;
                    this._focusRestoreLockoutTimer = null;
                }, 350);
            }
        }
    }

    /**
     * Evaluate whether to auto-show the Up Next dialog based on playback position.
     * Called from PlayerPage on every timeupdate tick (~500 ms).
     *
     * Scaling thresholds (mirrors jellyfin-web upnextdialog):
     *   episode ≥ 50 min → show at 40 s remaining
     *   episode ≥ 40 min → show at 35 s remaining
     *   everything else (but ≥ 10 min) → show at 30 s remaining
     *
     * @param {number} positionTicks  - Current playback position in 100-ns ticks
     * @param {number} durationTicks  - Total episode duration in 100-ns ticks
     * @param {Object|null} currentItem - The currently playing media item
     */
    showUpNextIfNeeded(positionTicks, durationTicks, currentItem) {
        // Ticks constants (10 million ticks = 1 second, 600 million = 1 minute)
        const TICKS_PER_SECOND = 10_000_000;
        const TICKS_PER_MINUTE = 600_000_000;
        const MIN_DURATION = 10 * TICKS_PER_MINUTE; // Minimum 10-minute episode

        // -------------------------------------------------------------------
        // Fast path: dialog is already visible — just update the countdown.
        // Do NOT re-call toggleUpNext(true) (that would recapture focus on
        // every keyframe while the user is seeking through the outro).
        // -------------------------------------------------------------------
        if (this.upNextDialog.isVisible) {
            const timeRemainingTicks = durationTicks - positionTicks;
            const secondsRemaining = Math.ceil(timeRemainingTicks / TICKS_PER_SECOND);
            this.upNextDialog.updateCountdown(secondsRemaining);
            return;
        }

        // -------------------------------------------------------------------
        // Pre-conditions: bail early if we should not show the dialog
        // -------------------------------------------------------------------

        // Already shown or user explicitly dismissed it this playthrough
        if (this._upNextShown || this._upNextHiddenByUser) return;

        // Only trigger for episodes
        if (!currentItem || currentItem.Type !== 'Episode') return;

        // Need valid timing data
        if (!positionTicks || !durationTicks || durationTicks < MIN_DURATION) return;

        /*
         * Use the module-scope playQueue singleton imported at the top of this file.
         * It is always available synchronously — no dynamic import required.
         */
        if (!playQueue.hasNext()) return;

        // Check the dedicated user setting for whether the Up Next dialog
        // should be displayed. Toggling autoplay off no longer prevents the dialog
        // from showing, allowing users to manually click "Play Now" or dismiss it.
        if (!PlayerSettings.get('enableNextUpDialog')) return;

        // -------------------------------------------------------------------
        // Calculate the "show at" threshold
        // Based on the user's preferred trigger mode setting
        // -------------------------------------------------------------------
        const triggerMode = PlayerSettings.get('nextUpTriggerMode') || 'default';
        let showAtTicks = null;

        if (triggerMode === 'default') {
            /*
             * Default behavior:
             * Priority: start of the last chapter (semantic) -> time-based fallback
             */
            const chapters = this._player?.getChapters ? this._player.getChapters() : [];
            if (chapters && chapters.length >= 2) {
                const lastChapter = chapters[chapters.length - 1];
                const lastChapterTicks = lastChapter.StartPositionTicks || 0;
                const minChapterOffsetTicks = durationTicks * 0.9;
                const MIN_REMAINING = 5 * TICKS_PER_SECOND;
                if (lastChapterTicks >= minChapterOffsetTicks && (durationTicks - lastChapterTicks) >= MIN_REMAINING) {
                    showAtTicks = lastChapterTicks;
                }
            }
        }

        if (showAtTicks == null) {
            // Either 'time_fallback', 'seconds_20', 'seconds_30', or 'default' with no usable chapters
            let showAtSeconds = 30;

            if (triggerMode === 'seconds_20') {
                showAtSeconds = 20;
            } else if (triggerMode === 'seconds_30') {
                showAtSeconds = 30;
            } else {
                // 'time_fallback' or 'default' fallback
                if (durationTicks >= 50 * TICKS_PER_MINUTE) {
                    showAtSeconds = 40;
                } else if (durationTicks >= 40 * TICKS_PER_MINUTE) {
                    showAtSeconds = 35;
                }
            }

            showAtTicks = durationTicks - showAtSeconds * TICKS_PER_SECOND;
        }

        /*
         * Cache the threshold so _onPlayerSeek can compare against the real
         * chapter-aware value instead of a hardcoded 45-second buffer.
         */
        this._upNextShowAtTicks = showAtTicks;

        const timeRemainingTicks = durationTicks - positionTicks;

        // Must have at least 5 seconds remaining to avoid showing for a split second
        const MIN_REMAINING_TICKS = 5 * TICKS_PER_SECOND;

        if (positionTicks >= showAtTicks && timeRemainingTicks >= MIN_REMAINING_TICKS) {
            // Lock the flag so we don't re-trigger on every subsequent tick
            this._upNextShown = true;

            // Populate the next item from the queue
            const nextItem = playQueue.peekNext();
            // Do not prompt already-watched episodes in Up Next unless rewatching is enabled
            const allowRewatch = Boolean(PlayerSettings.get('enableRewatchingInNextUp'));
            if (nextItem && (allowRewatch || !nextItem.UserData?.Played)) {
                this.upNextDialog.setNextItem(nextItem);
                const secondsRemaining = Math.ceil(timeRemainingTicks / TICKS_PER_SECOND);
                this.upNextDialog.updateCountdown(secondsRemaining);
                this.toggleUpNext(true);
                log.debug(`[UpNext] Showing dialog. ${secondsRemaining}s remaining.`);
            } else {
                // Queue check passed but peekNext() returned null or a watched episode — don't spam
                this._upNextShown = false;
            }
        }
    }

    get upNextTriggerTicks() {
        if (this._upNextHiddenByUser || !PlayerSettings.get('enableNextUpDialog')) return null;
        return this._upNextShowAtTicks ?? null;
    }

    /**
     * Hide the Up Next dialog and mark it as user-dismissed.
     * Called by UpNextDialog itself (Hide button / Back key) and by PlayerPage
     * when a new item starts playing.
     *
     * @param {boolean} [userDismissed=true] - Pass false to reset without marking
     *   as user-dismissed (e.g. on item change).
     */
    hideUpNext(userDismissed = true) {
        if (userDismissed) {
            // Mark as explicitly dismissed so we don't re-trigger for this playthrough
            this._upNextHiddenByUser = true;
        }
        this.toggleUpNext(false);
    }

    /**
     * Reset Up Next dialog state entirely.
     * Called by PlayerPage when a new item starts playing so the dialog can
     * trigger fresh for the new episode.
     */
    resetUpNext() {
        this._upNextShown = false;
        this._upNextHiddenByUser = false;
        // Clear the cached trigger threshold so the next episode recalculates fresh
        this._upNextShowAtTicks = null;
        // Hide the dialog if it's still visible from the previous item
        if (this.upNextDialog && this.upNextDialog.isVisible) {
            this.upNextDialog.hide();
            if (this.activeMenu === this.upNextDialog) {
                this.activeMenu = null;
            }
            this._cacheFocusableElements();
        }
    }

    /**
     * Reset Lyrics state entirely.
     * Called by PlayerPage when a new item starts playing to ensure the 
     * lyrics modal is closed and the background state is cleared.
     */
    resetLyrics() {
        if (this.lyricsModal && this.lyricsModal._isVisible) {
            this.lyricsModal.hide();
            if (this.activeMenu === this.lyricsModal) {
                this.activeMenu = null;
            }
            document.body.classList.remove('lyrics-active');
            this._cacheFocusableElements();
        }
    }

    togglePlaybackSpeedMenu(show) {
        if (show) {
            this.settingsMenu.hide();
            this.playbackSpeedMenu.open();
            this.activeMenu = this.playbackSpeedMenu;
        } else {
            this.playbackSpeedMenu.hide();
            this.activeMenu = null;
        }
    }

    toggleQualityMenu(show) {
        if (show) {
            this.settingsMenu.hide();
            this.qualityMenu.open();
            this.activeMenu = this.qualityMenu;
        } else {
            this.qualityMenu.hide();
            this.activeMenu = null;
        }
    }

    toggleRepeatModeMenu(show) {
        if (show) {
            this.closeMenu();
            this.repeatModeMenu.open();
            this.activeMenu = this.repeatModeMenu;
        } else {
            this.repeatModeMenu.hide();
            if (this.activeMenu === this.repeatModeMenu) {
                this.activeMenu = null;
            }
        }
    }

    /**
     * Provide the resolved media source ID so TrickplayManager can look up
     * the correct resolution map inside item.Trickplay.
     *
     * Called by PlayerPage after PLAYBACK_START, once the server has chosen
     * the actual media source (which may differ from the originally requested one).
     *
     * @param {string} mediaSourceId
     */
    setMediaSourceId(mediaSourceId) {
        this._currentMediaSourceId = mediaSourceId;

        /* Re-initialise trickplay now that we have both the item and the source ID.
           This is a no-op if the item isn't set yet — setMetadata will pick it up. */
        if (this._currentItem && mediaSourceId) {
            const serverUrl = this._player?.serverUrl || '';
            const authToken = this._player?.authToken || '';
            this._trickplay.init(this._currentItem, mediaSourceId, serverUrl, authToken);
        }
    }

    setMetadata(item) {
        this._currentItem = item;
        this._isAudio = (item?.MediaType === 'Audio' || item?.Type === 'AudioBook');

        const titleEl = this._osdEl.querySelector('#osdTitle');
        const secondaryEl = this._osdEl.querySelector('#osdTitleSecondary');
        const logoEl = this._osdEl.querySelector('#osdLogo');
        const showLogoSetting = PlayerSettings.get('osdShowLogo');
        const hideShowNameSetting = PlayerSettings.get('osdHideShowName');

        // Reset title wrap classes
        const wrapEl = this._osdEl.querySelector('.osd-title-wrap');
        if (wrapEl) {
            wrapEl.classList.remove('has-logo-small', 'has-logo-medium', 'has-logo-large', 'has-logo-extralarge', 'has-logo-xxl');
        }

        // Always reset to visible title and hidden logo initially to avoid stale images
        if (titleEl) titleEl.classList.remove('hidden');
        if (logoEl) {
            logoEl.classList.add('hidden');
            logoEl.src = '';
            logoEl.classList.remove('logo-small', 'logo-medium', 'logo-large', 'logo-extralarge', 'logo-xxl');
        }
        if (secondaryEl) secondaryEl.textContent = '';

        // Get the split title components
        const titleData = this._getFormattedTitle(item);

        // Set the text titles
        if (titleEl) titleEl.textContent = titleData.main;
        if (secondaryEl) secondaryEl.textContent = titleData.secondary;

        // If logo feature is enabled, try to resolve and show the logo for the MAIN part only
        // Skip if it's an episode and we are hiding the show name (logo represents show)
        const isEpisode = !!item.SeriesName;
        if (showLogoSetting && logoEl && item && !this._isAudio && !(isEpisode && hideShowNameSetting)) {
            /* 
             * Resolve the item ID that has the logo image.
             * 1. Check current item (Movie, Series, Channel)
             * 2. Check parent (Episode -> Series)
             * 3. Check ParentLogoItemId (Metadata fallback)
             */
            let logoItemId = null;
            if (item.ImageTags && item.ImageTags.Logo) {
                logoItemId = item.Id;
            } else if (item.SeriesId && item.SeriesImageTags && item.SeriesImageTags.Logo) {
                logoItemId = item.SeriesId;
            } else if (item.ParentLogoItemId && item.ParentLogoImageTag) {
                logoItemId = item.ParentLogoItemId;
            } else if (item.ChannelId) {
                logoItemId = item.ChannelId;
            }

            if (logoItemId) {
                // Get the custom logo size from player settings (default to medium)
                const logoSize = PlayerSettings.get('osdLogoSize') || 'medium';
                let maxImgHeight = 52;
                let maxImgWidth = 200;
                if (logoSize === 'small') {
                    maxImgHeight = 36;
                    maxImgWidth = 140;
                } else if (logoSize === 'medium') {
                    maxImgHeight = 52;
                    maxImgWidth = 200;
                } else if (logoSize === 'large') {
                    maxImgHeight = 68;
                    maxImgWidth = 260;
                } else if (logoSize === 'extralarge') {
                    maxImgHeight = 84;
                    maxImgWidth = 320;
                } else if (logoSize === 'xxl') {
                    maxImgHeight = 100;
                    maxImgWidth = 380;
                }

                // Add size class to the logo element
                logoEl.classList.add('logo-' + logoSize);

                // Add corresponding class to title wrap to adjust row height dynamically
                if (wrapEl) {
                    wrapEl.classList.add('has-logo-' + logoSize);
                }

                // Retrieve optimized contain-scaled image by specifying exact OSD dimensions and DPR
                const dpr = window.devicePixelRatio || 1;
                const logoUrl = this._api.getImageUrl(logoItemId, 'Logo', {
                    fillWidth: Math.round(maxImgWidth * dpr),
                    fillHeight: Math.round(maxImgHeight * dpr),
                    tag: item.ImageTags?.Logo || item.SeriesImageTags?.Logo || item.ParentLogoImageTag
                });

                logoEl.onload = () => {
                    // Only switch if this is still the active item
                    if (this._currentItem && (this._currentItem.Id === item.Id)) {
                        logoEl.classList.remove('hidden');
                        if (titleEl) titleEl.classList.add('hidden');
                    }
                };

                // Fallback to JS fetch & Blob URL if native request encounters network or auth error
                logoEl.onerror = () => {
                    if (customHeaders?.hasCustomHeaders?.() && !logoEl.dataset.nativeFallbackTried) {
                        logoEl.dataset.nativeFallbackTried = 'true';
                        customHeaders
                            .resolveImageUrl(logoUrl, null, { bypassNative: true })
                            .then((blobUrl) => {
                                if (blobUrl && blobUrl !== logoUrl) {
                                    logoEl.removeAttribute('crossorigin');
                                    logoEl.src = blobUrl;
                                    return;
                                }
                                if (titleEl) titleEl.classList.remove('hidden');
                                logoEl.classList.add('hidden');
                                logoEl.classList.remove('logo-small', 'logo-medium', 'logo-large', 'logo-extralarge', 'logo-xxl');
                                if (wrapEl) {
                                    wrapEl.classList.remove('has-logo-small', 'has-logo-medium', 'has-logo-large', 'has-logo-extralarge', 'has-logo-xxl');
                                }
                            })
                            .catch(() => {
                                if (titleEl) titleEl.classList.remove('hidden');
                                logoEl.classList.add('hidden');
                            });
                        return;
                    }
                    if (titleEl) titleEl.classList.remove('hidden');
                    logoEl.classList.add('hidden');
                    logoEl.classList.remove('logo-small', 'logo-medium', 'logo-large', 'logo-extralarge', 'logo-xxl');
                    if (wrapEl) {
                        wrapEl.classList.remove('has-logo-small', 'has-logo-medium', 'has-logo-large', 'has-logo-extralarge', 'has-logo-xxl');
                    }
                };

                // Attach custom headers via CustomHeadersManager if configured
                if (customHeaders?.hasCustomHeaders?.()) {
                    const cached = customHeaders.getCachedBlobUrl(logoUrl);
                    if (cached) {
                        logoEl.src = cached;
                    } else {
                        customHeaders
                            .resolveImageUrl(logoUrl)
                            .then((resolvedUrl) => {
                                logoEl.src = resolvedUrl;
                            })
                            .catch(() => {
                                logoEl.src = logoUrl;
                            });
                    }
                } else {
                    logoEl.src = logoUrl;
                }
            }
        }

        this._updateFavoriteButton(item);
        this._updateNavigationButtons();

        /*
         * Initialise (or reset) trickplay for the new item.
         * mediaSourceId may be null here if PlayerPage hasn't called setMediaSourceId yet —
         * in that case TrickplayManager.init() will bail out gracefully, and a subsequent
         * setMediaSourceId() call will re-initialise it once the source is known.
         */
        const mediaSourceId = this._currentMediaSourceId || null;
        const serverUrl = this._player?.serverUrl || '';
        const authToken = this._player?.authToken || '';
        this._trickplay.init(item, mediaSourceId, serverUrl, authToken);
    }

    updateItem(item) {
        this._clearSeekState(false);
        this.setMetadata(item);

        /*
         * ============================================================================
         * LIVE TV EPG PROGRAM METADATA CHECK:
         * When updating metadata for the currently airing TV program (EPG guide item),
         * the underlying media stream is already established and running. This is a
         * metadata update, NOT a track transition between different media items.
         * We must not engage track transition lockouts for program guide updates.
         * ============================================================================
         */
        if (item?.Type === 'Program' || (this._currentItem?.Type === 'TvChannel' && item?.ChannelId)) {
            return;
        }

        /*
         * ============================================================================
         * ACTIVE PLAYBACK METADATA REFRESH GUARD:
         * If the player is already playing and no track switch is in progress on the
         * player page, treating this call as an indefinite track transition lockout
         * would trap focus indefinitely.
         * ============================================================================
         */
        if (this._playerPage && !this._playerPage._isSwitching && this._player && !this._player.isPaused()) {
            return;
        }

        /*
         * ============================================================================
         * TRACK TRANSITION FOCUS RESET GUARD
         * ============================================================================
         * When switching tracks or advancing to the next episode (e.g., after clicking
         * Skip Outro), the OSD Controller instance is preserved and reused.
         *
         * If the user previously had focus on an overlay widget (Row -1), such as
         * the skip-outro button, we must explicitly reset the focus row to the
         * Controls row (Row 1, Play/Pause) to ensure that the new track does not
         * inherit a stranded Row -1 focus. This prevents accidental double-skips
         * on the newly loaded item's skip-intro button.
         * ============================================================================
         */
        if (this._currentFocusRow === -1) {
            this._currentFocusRow = 1;
            const playIdx = this._findActionIndex('togglePlay');
            if (playIdx !== -1) this._currentFocusIndex = playIdx;
        }

        /*
         * ============================================================================
         * INDEFINITE TRANSITION LOCKOUT:
         * Enforce an active focus restore lockout when switching items. This lockout
         * persists through the entire track loading and buffering transition phase.
         * The countdown to clear the lockout begins only once the media playback
         * starts and calls syncTracks().
         * ============================================================================
         */
        this._trackTransitionLockoutActive = true;
        this._focusRestoreLockout = true;

        /*
         * ============================================================================
         * SAFETY FALLBACK EXPIRATION TIMER:
         * Never allow the transition lockout to remain active indefinitely if syncTracks()
         * or media events fail to fire (e.g., stalled network, stream error, or dropped
         * playback events). Automatically release the lockout after 8 seconds as a safeguard.
         * ============================================================================
         */
        if (this._focusRestoreLockoutTimer) {
            clearTimeout(this._focusRestoreLockoutTimer);
        }
        this._focusRestoreLockoutTimer = setTimeout(() => {
            if (this._trackTransitionLockoutActive) {
                log.warn('OSDController: Transition lockout safety timeout expired — releasing lockout');
                this._focusRestoreLockout = false;
                this._trackTransitionLockoutActive = false;
                this._focusRestoreLockoutTimer = null;
            }
        }, 8000);
    }

    _getFormattedTitle(item) {
        if (!item) return { main: '', secondary: '' };

        const hideYear = PlayerSettings.get('osdHideYear');
        const hideShowName = PlayerSettings.get('osdHideShowName');

        // Live TV: Channel/Program handling
        if (item.Type === 'TvChannel' || item.ChannelId) {
            const channelNumber = item.Number || item.ChannelNumber;
            const channelName = item.ChannelName || (item.Type === 'TvChannel' ? item.Name : '');
            const programName = (item.Type === 'TvChannel' || item.Name === channelName) ? '' : item.Name;

            let main = '';
            if (channelNumber) main += `${channelNumber} `;
            if (channelName) main += `${channelName}`;

            return {
                main: main.trim() || item.Name || '',
                secondary: programName ? ` - ${programName}` : ''
            };
        }

        if (item.SeriesName) {
            let secondary = '';
            if (item.IndexNumber !== undefined) {
                const s = item.ParentIndexNumber || 1;
                const e = item.IndexNumber;
                secondary += ` S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;
            }
            if (item.Name) secondary += ` - ${item.Name}`;

            if (item.ProductionYear && !hideYear) {
                secondary += ` (${item.ProductionYear})`;
            }

            const mainTitle = hideShowName ? '' : item.SeriesName;

            return {
                main: mainTitle,
                secondary: (mainTitle && secondary) ? ` - ${secondary.trim()}` : secondary.trim()
            };
        }

        let secondary = '';
        if (item.ProductionYear && !hideYear) {
            secondary = ` (${item.ProductionYear})`;
        }

        return {
            main: item.Name || '',
            secondary: secondary
        };
    }

    _updateFavoriteButton(item) {
        const btn = this._osdEl.querySelector('#osdFavoriteBtn');
        if (!btn || !item?.UserData) return;
        const isFavorite = item.UserData.IsFavorite;

        if (isFavorite) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
        btn.style.color = '';
    }

    // -------------------------------------------------------------------------
    // Trickplay Thumbnail Helpers
    // -------------------------------------------------------------------------

    /**
     * Calculate the correct sprite-sheet tile for the given position and apply
     * it to the cached thumbnail div using CSS background properties.
     *
     * This must be as lightweight as possible — it's called on every seek tick
     * (up to ~30fps when the user holds the D-pad).
     *
     * @param {number} positionTicks
     * @private
     */
    _updateTrickplayTooltip(positionTicks) {
        /* Fast exit: no thumbnail element or trickplay not ready */
        if (!this._cachedThumbEl || !this._trickplay.isEnabled()) {
            this._hideTrickplayThumb();
            return;
        }

        const thumb = this._trickplay.getThumbnail(positionTicks);
        if (!thumb) {
            this._hideTrickplayThumb();
            return;
        }

        const el = this._cachedThumbEl;

        /*
         * Apply CSS background shorthand to show the correct tile.
         *
         * background-size MUST match the full sprite sheet dimensions so the
         * browser doesn't scale the image before calculating the offset.
         *   e.g. for a 10×10 grid of 320×180 frames: 3200px 1800px
         *
         * background-position is a negative pixel offset to shift the sheet
         * so only the target tile is visible within the element's fixed w/h.
         */
        el.style.backgroundImage = `url(${thumb.url})`;
        el.style.backgroundSize = `${thumb.spriteWidth}px ${thumb.spriteHeight}px`;
        el.style.backgroundPosition = `${thumb.backgroundX}px ${thumb.backgroundY}px`;
        el.style.backgroundRepeat = 'no-repeat';
        el.style.width = `${thumb.thumbWidth}px`;
        el.style.height = `${thumb.thumbHeight}px`;
        el.style.display = 'block';

        /* Switch tooltip to flex layout so thumb sits above the time text */
        if (this._cachedTooltipEl) {
            this._cachedTooltipEl.classList.add('has-trickplay');
        }
    }

    /**
     * Hide the trickplay thumbnail div and reset the tooltip layout.
     * @private
     */
    _hideTrickplayThumb() {
        if (this._cachedThumbEl) {
            this._cachedThumbEl.style.display = 'none';
        }
        if (this._cachedTooltipEl) {
            this._cachedTooltipEl.classList.remove('has-trickplay');
        }
    }
}
