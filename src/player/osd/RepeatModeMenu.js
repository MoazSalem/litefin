// Base class representing generic menu configuration and focus loops.
import BaseMenu from './BaseMenu.js';

// Centralized icon store providing scalable vector items.
import { osdIcons } from '../../utils/Icons.js';

// Core play queue manager managing playback sequencing and loop states.
import { playQueue } from '../../core/PlayQueue.js';

// Internationalization utility mapping language translations dynamically.
import { i18n } from '../../utils/i18n.js';

/**
 * RepeatModeMenu
 * 
 * Sub-menu for selecting the repeat mode (Repeat None, Repeat All, Repeat One).
 */
export default class RepeatModeMenu extends BaseMenu {
    constructor(osdController) {
        super(osdController);
        this.isModal = true;
    }

    open() {
        this.render();
        this.show();
    }

    show() {
        this._prevFocus = this.osd._getFocused();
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

        if (this._prevRow !== undefined) {
            this.osd._currentFocusRow = this._prevRow;
            this.osd._currentFocusIndex = this._prevIndex;
            this.osd._updateFocus();

            /*
             * Lock out enter/click inputs for 350ms to absorb any ghost key presses
             * or trailing clicks on the newly focused parent button on the OSD.
             */
            this.osd._focusRestoreLockout = true;
            if (this.osd._focusRestoreLockoutTimer) {
                clearTimeout(this.osd._focusRestoreLockoutTimer);
            }
            this.osd._focusRestoreLockoutTimer = setTimeout(() => {
                this.osd._focusRestoreLockout = false;
                this.osd._focusRestoreLockoutTimer = null;
            }, 350);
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

        const local = this.player.localPlayback;
        const currentMode = (local ? this.player.getRepeatMode() : playQueue.getRepeatMode()) || 'RepeatNone';

        // Array list describing the available repeat modes and their mapped icons.
        let modes = [
            { id: 'RepeatNone', label: i18n.t('Off'), key: 'Off' },
            { id: 'RepeatAll', label: i18n.t('RepeatAll'), key: 'RepeatAll' },
            { id: 'RepeatOne', label: i18n.t('RepeatOne'), key: 'RepeatOne' }
        ];

        if (local) modes = modes.filter(mode => mode.id !== 'RepeatAll');

        // Locate the array index corresponding to the active repeat setting.
        let selectedIndex = modes.findIndex(m => m.id === currentMode);
        if (selectedIndex === -1) selectedIndex = 0;
        this.focusIndex = selectedIndex;

        // Iterate modes array to assemble HTML options elements.
        const optionsHtml = modes.map((mode, i) => {
            // Check if loop item is currently selected in play queue.
            const isSelected = mode.id === currentMode;

            // Build button layout displaying mode status and checkbox icon.
            return `
            <button class="track-option track-item ${isSelected ? 'selected' : ''}" data-id="${mode.id}" data-menu-index="${i}">
                <span class="track-option-label" data-i18n="${mode.key}">${mode.label}</span>
                ${isSelected ? `<span class="track-option-check">${osdIcons.check}</span>` : ''}
            </button>
        `}).join('');

        this.$el.innerHTML = `
            <div class="track-menu">
                <div class="track-menu-title" data-i18n="RepeatMode">${i18n.t('RepeatMode')}</div>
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

        const modeId = focusedOption.dataset.id;
        if (this.player.localPlayback) this.player.setRepeatMode(modeId);
        else playQueue.setRepeatMode(modeId);

        this.osd.closeMenu();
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
