import BaseMenu from './BaseMenu.js';
import { i18n } from '../../utils/i18n.js';
import { languageManager } from '../../utils/LanguageManager.js';
import { PlayerSettings } from '../../utils/PlayerSettings.js';
import { platformInfo } from '../../utils/PlatformInfo.js';

/**
 * TrackMenu
 * 
 * Manages the selection of Audio and Subtitle tracks.
 * - Lists available streams from the current media source.
 * - Handles track switching (direct play or transcoding triggers).
 * - Reflects the currently selected indices.
 * - Supports "Off" state for subtitles.
 * - Filters by Favorite Languages when configured.
 */
export default class TrackMenu extends BaseMenu {
    constructor(osdController) {
        super(osdController);
        this.type = 'subtitles';
        this.mode = 'primary';
        this.isModal = true;
        this._showAllTracks = false;
    }

    async open(type, mode = 'primary') {
        this.type = type;
        this.mode = mode;
        this.focusIndex = 0;
        
        await this.render();
        this.show();
    }

    /**
     * Display the track menu overlay.
     * Preserves the initial OSD focus row and index so that closing the menu
     * restores control to the original trigger button, even if mode switching occurs.
     */
    show() {
        // Only capture initial OSD focus row/index when menu first becomes visible
        if (!this.isVisible) {
            this._prevRow = this.osd._currentFocusRow;
            this._prevIndex = this.osd._currentFocusIndex;
        }

        this.isVisible = true;
        if (this.$el) {
            this.$el.classList.add('visible');
            this.updateFocus();
        }
    }

    /**
     * Hide the track menu overlay and return focus to the OSD controls.
     */
    hide() {
        this.isVisible = false;
        if (this.$el) {
            this.$el.classList.remove('visible');
        }

        if (this._prevRow !== undefined) {
            this.osd._currentFocusRow = this._prevRow;
            this.osd._currentFocusIndex = this._prevIndex;
            this.osd._updateFocus();
        }
    }

    async render() {
        if (!this.$el) {
            this.$el = document.createElement('div');
            this.$el.className = 'track-menu-overlay';
            this.mountMenuOverlay();

            this.$el.addEventListener('click', (e) => {
                if (e.target === this.$el) {
                    this.osd.closeMenu();
                }
            });
        }

        const player = this.osd.player;
        let tracks = [];
        let title = '';
        let currentIndex = -1;

        if (this.type === 'subtitles') {
            const tracksRaw = player.getSubtitleTracks ? player.getSubtitleTracks() : [];
            tracks = (tracksRaw.then) ? await tracksRaw : tracksRaw;

            if (this.mode === 'secondary') {
                // ============================================================
                // Secondary subtitle restriction: only text-renderable codecs.
                // PGS, image-based, and unknown formats cannot be DOM-rendered,
                // so we filter them out entirely. This set must stay in sync
                // with SubtitleManager._isSecondaryRenderable().
                // ============================================================
                const TEXT_CODECS = new Set([
                    'srt', 'subrip',
                    'vtt', 'webvtt',
                    'ttml', 'dfxp',
                    'smi', 'sami',
                    'mov_text', 'tx3g',
                    'scc', 'sbv', 'ttxt',
                    'ass', 'ssa'  // server transcodes these to VTT
                ]);
                tracks = tracks.filter(t => TEXT_CODECS.has((t.Codec || '').toLowerCase()));
                title = i18n.t('SecondaryTextOnly');
            } else {
                title = i18n.t('Subtitles');
            }

            currentIndex = (this.mode === 'secondary') ? this.osd.currentSecondarySubtitleIndex : this.osd.currentSubtitleIndex;
            tracks = [{ Index: -1, DisplayTitle: i18n.t('Off') }, ...tracks];
        } else {
            const tracksRaw = player.getAudioTracks ? player.getAudioTracks() : [];
            tracks = (tracksRaw.then) ? await tracksRaw : tracksRaw;
            title = i18n.t('Audio');
            currentIndex = this.osd.currentAudioIndex;
        }

        const totalRawTracks = tracks;
        let isFiltered = false;

        // Apply favorite language filtering if user has favorites configured
        if (languageManager.hasFavorites()) {
            if (!this._showAllTracks) {
                const filtered = tracks.filter(t => t.Index === -1 || t.Index === currentIndex || languageManager.isFavoriteTrack(t));
                if (filtered.length < tracks.length) {
                    tracks = filtered;
                    isFiltered = true;
                }
            } else {
                isFiltered = true;
            }
        }

        // Cache the currently rendered list of tracks for accurate selectTrack lookup
        this._renderedTracks = tracks;

        // Ensure currentIndex is a number for comparison
        currentIndex = parseInt(currentIndex);
        if (isNaN(currentIndex)) currentIndex = -1;

        const trackListIndex = tracks.findIndex(t => t.Index === currentIndex);
        // Header items preceding track list: Secondary Subtitles (mode switch) and Download Subtitles
        const headerOffset = this.type === 'subtitles' && !player.localPlayback ? 2 : 0;
        
        // Default to 'Off' (0 + offset) if not found for subtitles, or first item (0) for audio
        this.focusIndex = trackListIndex < 0 ? (this.type === 'subtitles' ? headerOffset : 0) : trackListIndex + headerOffset;

        let headerHtml = '';
        if (this.type === 'subtitles' && !player.localPlayback) {
            const isRTL = document.documentElement.dir === 'rtl';
            const backArrow = isRTL ? '→' : '←';
            const label = (this.mode === 'primary') ? i18n.t('SecondarySubtitles') : backArrow + ' ' + i18n.t('ButtonBack');
            headerHtml = `
                <button class="track-option track-mode-switch">
                    <span class="track-option-check"></span>
                    <span class="track-option-label">${label}</span>
                </button>
            `;
        }

        let toggleAllHtml = '';
        if (isFiltered) {
            const toggleLabel = this._showAllTracks
                ? `★ ${i18n.t('ShowFavoriteTracksOnly') || 'Show Favorites Only'}`
                : `★ ${i18n.t('ShowAllTracks') || 'Show All Tracks'} (${totalRawTracks.length})`;
            toggleAllHtml = `
                <button class="track-option track-toggle-all-btn" data-action="toggle-all">
                    <span class="track-option-check"></span>
                    <span class="track-option-label">${toggleLabel}</span>
                </button>
            `;
        }

        const optionsHtml = tracks.map((track, i) => {
            const isSelected = track.Index === currentIndex;
            
            const label = track.DisplayTitle || track.Title || track.Language || i18n.t('TrackIndex', [track.Index]);
            let metadataHtml = '';

            // For subtitles, add Type and Location metadata
            if (this.type === 'subtitles' && track.Index !== -1) {
                const type = (track.Codec || '').toUpperCase();
                const location = track.IsExternal ? 'EXT' : 'INT';
                
                metadataHtml = `
                    <span class="track-badge">${type}</span>
                    <span class="track-badge">${location}</span>
                `;
            }

            // For audio tracks, check if the codec is natively playable by the
            // current backend. Unsupported tracks (e.g. FLAC in MKV on HTML5)
            // get a visual indicator showing they'll require a transcode restart.
            let isUnsupported = false;
            if (this.type === 'audio' && track.Index !== -1) {
                isUnsupported = player.isAudioTrackNativelyPlayable
                    ? !player.isAudioTrackNativelyPlayable(track)
                    : false;

                // webOS: a forced TrueHD or DTS track is passed through to the soundbar/AVR directly,
                // so it operates in direct play rather than requiring a transcode.
                // Clear the unsupported state so button styling remains standard and attach PASSTHROUGH badge.
                const codec = (track.Codec || '').toLowerCase();
                const isTrueHd = codec === 'truehd' || codec === 'mlp';
                const isDts = codec.includes('dts') || codec === 'dca';
                const onWebOS = Boolean(platformInfo?.isWebOS);
                const isWebOSPassthrough = onWebOS && (
                    (isTrueHd && PlayerSettings.get('enableTrueHd') === 'enable') ||
                    (isDts && PlayerSettings.get('enableDts') === 'enable')
                );

                if (player.backendType === 'starfish' && (isDts || isTrueHd)) {
                    isUnsupported = false;
                    metadataHtml += '<span class="track-badge">AC3 (TV)</span>';
                } else if (isWebOSPassthrough) {
                    isUnsupported = false;
                    const badgeText = (i18n.t('Passthrough') || 'PASSTHROUGH').toUpperCase();
                    metadataHtml += `<span class="track-badge">${badgeText}</span>`;
                } else if (isUnsupported) {
                    metadataHtml += `<span class="track-badge track-badge-unsupported">${i18n.t('Transcode') || 'TRANSCODE'}</span>`;
                }
            }

            return `
                <button class="track-option track-item ${isSelected ? 'selected' : ''} ${isUnsupported ? 'track-unsupported' : ''}" data-index="${track.Index}" data-menu-index="${i}">
                    <span class="track-option-check"><svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg></span>
                    <span class="track-option-label">
                        <span class="track-label-text">${player.localPlayback ? '' : label}</span>
                        ${metadataHtml}
                    </span>
                </button>
            `;
        }).join('');

        let downloadSubsHtml = '';
        if (this.type === 'subtitles' && !player.localPlayback) {
            downloadSubsHtml = `
                <button class="track-option track-download-subs-btn" data-action="download-subtitles">
                    <span class="track-option-check"><svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM17 13l-5 5-5-5h3V9h4v4h3z"/></svg></span>
                    <span class="track-option-label">
                        <span class="track-label-text">${i18n.t('DownloadSubtitles') || 'Download Subtitles...'}</span>
                    </span>
                </button>
            `;
        }

        this.$el.innerHTML = `
            <div class="track-menu">
                <div class="track-menu-title">${title}</div>
                <div class="track-menu-options">
                    ${headerHtml}
                    ${downloadSubsHtml}
                    ${optionsHtml}
                    ${toggleAllHtml}
                </div>
            </div>
        `;

        this.$el.querySelectorAll('.track-item').forEach((btn, i) => {
            // Titles from removable media must not become executable HTML.
            if (player.localPlayback) {
                const track = tracks[i];
                btn.querySelector('.track-label-text').textContent =
                    track.DisplayTitle || track.Title || track.Language || i18n.t('TrackIndex', [track.Index]);
            }
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                /*
                 * ================================================================
                 * TIZEN TV CLICK ORIGIN GUARD
                 * ================================================================
                 * On Tizen Samsung TVs, two types of synthetic click events can
                 * fire on a focused <button> without a real pointer interaction:
                 *
                 *   1. Focus-click: .focus() fires an immediate click on the element.
                 *   2. Enter-click: Pressing OK/Enter fires a click at (0, 0) with
                 *      detail === 0.
                 *
                 * Both must be discarded. Only clicks from the Magic Remote cursor
                 * (real pointer device, detail >= 1, non-zero coordinates) should
                 * be processed here. D-pad Enter is handled exclusively through the
                 * handleKey() → handleEnter() path to avoid double-execution.
                 * ================================================================
                 */
                if (btn._programmaticFocus) return;
                if (e.detail === 0) return; // Enter-synthesized click, not a real pointer
                if (e.clientX === 0 && e.clientY === 0) return; // TV platform fallback guard
                this.selectTrack(parseInt(btn.dataset.menuIndex));
            });
        });

        const switchBtn = this.$el.querySelector('.track-mode-switch');
        if (switchBtn) {
            switchBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                // Same double-fire guard as .track-item above
                if (switchBtn._programmaticFocus) return;
                if (e.detail === 0) return;
                if (e.clientX === 0 && e.clientY === 0) return;
                this.switchMode();
            });
        }

        const toggleAllBtn = this.$el.querySelector('.track-toggle-all-btn');
        if (toggleAllBtn) {
            toggleAllBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (toggleAllBtn._programmaticFocus) return;
                if (e.detail === 0) return;
                if (e.clientX === 0 && e.clientY === 0) return;
                this._showAllTracks = !this._showAllTracks;
                this.render();
            });
        }

        const downloadSubsBtn = this.$el.querySelector('.track-download-subs-btn');
        if (downloadSubsBtn) {
            downloadSubsBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (downloadSubsBtn._programmaticFocus) return;
                if (e.detail === 0) return;
                if (e.clientX === 0 && e.clientY === 0) return;
                this.osd.openSubtitleDownloadModal();
            });
        }

        this.updateFocus();
    }

    /**
     * Handle directional and selection key events within the track menu.
     * 
     * Aligning with TV interface navigation standards:
     * - UP/DOWN cycles focus within available menu items smoothly.
     * - In sub-menus (Secondary Subtitles), BACK/LEFT/RIGHT returns cleanly to the parent level
     *   (Primary Subtitles) rather than unexpectedly closing the menu to the main OSD.
     * - ENTER activates the focused track or sub-menu toggle.
     *
     * @param {string} key - Directional or action key string ('up', 'down', 'enter', 'back', 'left', 'right')
     * @returns {boolean} True if key was handled
     */
    handleKey(key) {
        const options = this.$el?.querySelectorAll('.track-option') || [];
        if (!options.length) return false;

        switch (key) {
            case 'up':
                if (this.focusIndex > 0) {
                    this.focusIndex--;
                } else {
                    this.focusIndex = options.length - 1;
                }
                this.updateFocus();
                return true;
            case 'down':
                if (this.focusIndex < options.length - 1) {
                    this.focusIndex++;
                } else {
                    this.focusIndex = 0;
                }
                this.updateFocus();
                return true;
            case 'enter':
                this.handleEnter();
                return true;
            case 'back':
            case 'left':
            case 'right':
                // Sub-menu back navigation: returning from secondary subtitles level
                // goes back to primary subtitles track selection menu.
                if (this.type === 'subtitles' && this.mode === 'secondary') {
                    this.switchMode();
                    return true;
                }
                this.osd.closeMenu();
                return true;
        }
        return false;
    }

    handleEnter() {
        const options = this.$el?.querySelectorAll('.track-option') || [];
        const focusedEl = options[this.focusIndex];
        if (!focusedEl) return;

        if (focusedEl.classList.contains('track-mode-switch')) {
            this.switchMode();
            return;
        }

        if (focusedEl.classList.contains('track-toggle-all-btn')) {
            this._showAllTracks = !this._showAllTracks;
            this.render();
            return;
        }

        if (focusedEl.classList.contains('track-download-subs-btn')) {
            this.osd.openSubtitleDownloadModal();
            return;
        }

        if (focusedEl.dataset.menuIndex !== undefined) {
            this.selectTrack(parseInt(focusedEl.dataset.menuIndex));
        }
    }

    switchMode() {
        const newMode = (this.mode === 'primary') ? 'secondary' : 'primary';
        this.open('subtitles', newMode);
    }

    selectTrack(menuIndex) {
        const player = this.osd.player;
        if (!player) return;

        // Retrieve the exact track object rendered at this menu index from cached list
        const selectedTrack = this._renderedTracks ? this._renderedTracks[menuIndex] : null;
        const index = selectedTrack ? (selectedTrack.Index ?? -1) : -1;

        if (this.type === 'subtitles') {
            if (this.mode === 'secondary') {
                this.osd.currentSecondarySubtitleIndex = index;
                player.setSecondarySubtitleStreamIndex?.(index);
            } else {
                this.osd.currentSubtitleIndex = index;
                player.setSubtitleStreamIndex?.(index);
            }
        } else {
            this.osd.currentAudioIndex = index;
            player.setAudioStreamIndex?.(index);
        }
        
        this.osd.closeMenu();
    }

    updateFocus() {
        if (!this.$el) return;
        const options = this.$el.querySelectorAll('.track-option');
        options.forEach((opt, i) => {
            const isFocused = i === this.focusIndex;
            opt.classList.toggle('focused', isFocused);
            if (isFocused) {
                /*
                 * ================================================================
                 * TIZEN PHANTOM CLICK GUARD
                 * ================================================================
                 * On Samsung Tizen TVs, calling element.focus() on a <button>
                 * fires a synthetic click event immediately, even though no key
                 * was pressed. This is a platform-level quirk that causes the
                 * focused button's click listener to fire on every D-pad move.
                 *
                 * The guard works by setting a transient flag on the element
                 * BEFORE calling .focus(), and then ignoring click events in the
                 * listener when that flag is present. The flag is cleared on a
                 * zero-delay timeout so only the synthetic focus-click is blocked;
                 * genuine Enter-key clicks (which arrive on a later event loop
                 * tick) are processed normally.
                 * ================================================================
                 */
                opt._programmaticFocus = true;
                opt.focus({ preventScroll: true });
                setTimeout(() => { opt._programmaticFocus = false; }, 0);

                opt.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
        });
    }
}