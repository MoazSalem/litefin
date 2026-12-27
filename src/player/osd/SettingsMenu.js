// Base overlay implementation from which SettingsMenu inherits controls.
import BaseMenu from './BaseMenu.js';

// Global SVG icons utility library housing all outline and filled vectors.
import { osdIcons } from '../../utils/Icons.js';

// Localization tools to translate layout terms.
import { i18n } from '../../utils/i18n.js';

/**
 * SettingsMenu
 * 
 * Handles player configuration options.
 * Currently supports:
 * - Playback Speed selection.
 * - "Stats for nerds" (toggling the PlaybackInfo overlay).
 * 
 * Uses a modal list layout for option selection.
 */
export default class SettingsMenu extends BaseMenu {
    constructor(osdController) {
        super(osdController);
        this.isModal = true;
    }

    open(startIndex) {
        if (startIndex !== undefined) {
            this.focusIndex = startIndex;
        }
        this.render();
        this.show();
    }

    show() {
        // Capture focus context before opening
        this._prevFocus = this.osd._getFocused(); // Helper in controller or native
        this._prevRow = this.osd._currentFocusRow;
        this._prevIndex = this.osd._currentFocusIndex;

        this.isVisible = true;
        if (this.$el) {
            this.$el.classList.add('visible');
            this.updateFocus();
        }
    }

    hide() {
        this.isVisible = false;
        if (this.$el) {
            this.$el.classList.remove('visible');
        }

        // Restore focus to the specific button that opened it
        if (this._prevRow !== undefined) {
            this.osd._currentFocusRow = this._prevRow;
            this.osd._currentFocusIndex = this._prevIndex;
            this.osd._updateFocus();
        }
    }

    render() {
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

        // Settings items configuration containing titles, icons, and event names.
        // Media Info is placed first as requested by the user.
        let options = [
            { id: 'mediaInfo', label: i18n.t('MoreMediaInfo') || 'Media Info', key: 'MoreMediaInfo', icon: osdIcons.info },
            { id: 'aspectRatio', label: i18n.t('AspectRatio'), key: 'AspectRatio', icon: osdIcons.aspectRatio },
            { id: 'playbackSpeed', label: i18n.t('PlaybackRate'), key: 'PlaybackRate', icon: osdIcons.speed },
            { id: 'quality', label: i18n.t('Quality'), key: 'Quality', icon: osdIcons.quality },
            { id: 'playbackMode', label: i18n.t('PlaybackMode'), key: 'PlaybackMode', icon: osdIcons.layers },
            { id: 'repeatMode', label: i18n.t('RepeatMode'), key: 'RepeatMode', icon: osdIcons.repeat },
            { id: 'subtitleOffset', label: i18n.t('SubtitleOffset'), key: 'SubtitleOffset', icon: osdIcons.sync },
            { id: 'subtitleAppearance', label: i18n.t('SubtitleAppearance'), key: 'SubtitleAppearance', icon: osdIcons.palette },
            { id: 'playbackInfo', label: i18n.t('PlaybackData'), key: 'PlaybackData', icon: osdIcons.info }
        ];

        if (this.osd._config.localPlayback) {
            // Keep server-specific features out of the USB menu. Use the real
            // OSD track selectors and local repeat/text subtitle settings.
            options = [
                { id: 'audio', label: i18n.t('Audio'), key: 'Audio', icon: osdIcons.audiotrack },
                { id: 'subtitles', label: i18n.t('Subtitles'), key: 'Subtitles', icon: osdIcons.closedCaption },
                ...options.filter(o => ['repeatMode', 'subtitleAppearance', 'playbackInfo'].includes(o.id))
            ];
        }
        this.focusIndex = Math.max(0, Math.min(this.focusIndex, options.length - 1));
        const optionsHtml = options.map((opt, i) => `
            <button class="track-option track-item" data-id="${opt.id}" data-menu-index="${i}">
                <span class="track-option-icon">${opt.icon || ''}</span>
                <span class="track-option-label" data-i18n="${opt.key}">${opt.label}</span>
            </button>
        `).join('');

        this.$el.innerHTML = `
            <div class="track-menu">
                <div class="track-menu-title" data-i18n="Settings">${i18n.t('Settings')}</div>
                <div class="track-menu-options">
                    ${optionsHtml}
                </div>
            </div>
        `;

        this.$el.querySelectorAll('.track-item').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                /*
                 * ================================================================
                 * TIZEN TV CLICK ORIGIN GUARD
                 * ================================================================
                 * Discard synthetic focus-clicks and Enter-synthesized clicks (detail === 0
                 * or clientX === 0 && clientY === 0). D-pad Enter is handled exclusively
                 * via handleKey() -> handleEnter().
                 * ================================================================
                 */
                if (btn._programmaticFocus) return;
                if (e.detail === 0) return;
                if (e.clientX === 0 && e.clientY === 0) return;

                this.focusIndex = parseInt(btn.dataset.menuIndex);
                this.handleEnter();
            });
        });

        this.updateFocus();
    }

    handleKey(key) {
        const options = this.$el?.querySelectorAll('.track-option') || [];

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
                this.osd.closeMenu();
                return true;
        }
        return false;
    }

    handleEnter() {
        const options = this.$el?.querySelectorAll('.track-option') || [];
        const focusedOption = options[this.focusIndex];
        if (!focusedOption) return;

        const actionId = focusedOption.dataset.id;

        // Use closeMenu to cleanup focus properly
        this.osd.closeMenu();

        switch (actionId) {
            case 'audio':
                this.osd.activeMenu = this.osd.audioMenu;
                this.osd.audioMenu.open('audio');
                break;
            case 'subtitles':
                this.osd.activeMenu = this.osd.subtitleMenu;
                this.osd.subtitleMenu.open('subtitles');
                break;
            case 'mediaInfo':
                this.osd.toggleMediaInfoModal(true);
                break;
            case 'aspectRatio':
                this.osd.toggleAspectRatioMenu(true);
                break;
            case 'playbackSpeed':
                this.osd.togglePlaybackSpeedMenu(true);
                break;
            case 'quality':
                this.osd.toggleQualityMenu(true);
                break;
            case 'playbackMode':
                this.osd.togglePlaybackModeMenu(true);
                break;
            case 'repeatMode':
                this.osd.toggleRepeatModeMenu(true);
                break;
            case 'playbackInfo':
                this.osd.togglePlaybackInfo(!this.osd.playbackInfo.isVisible);
                break;
            case 'subtitleOffset':
                this.osd.toggleSubtitleOffset(!this.osd.subtitleOffset.isVisible);
                break;
            case 'subtitleAppearance':
                this.osd.toggleSubtitleQuickSettings(!this.osd.subtitleQuickSettings.isVisible);
                break;
        }
    }

    updateFocus() {
        if (!this.$el) return;
        const options = this.$el.querySelectorAll('.track-option');
        options.forEach((opt, i) => {
            const isFocused = i === this.focusIndex;
            opt.classList.toggle('focused', isFocused);
            if (isFocused) {
                opt._programmaticFocus = true;
                opt.focus({ preventScroll: true });
                setTimeout(() => { opt._programmaticFocus = false; }, 0);
                opt.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
        });
    }
}