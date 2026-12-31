import { createOptionsOverlay, registerOptionsFocus } from './OptionsOverlay.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';
import { state } from '../../../core/StateManager.js';
import { ImageEditorModal } from '../../../components/ImageEditorModal.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('PersonPage');

export const PersonAdminMenu = {
    /**
     * Display the contextual More Options modal for administrators.
     * Surfaces options to Refresh Metadata and Replace/Edit Images.
     *
     * @param {string} itemId - Person ID
     * @param {Object} [transitionContext=null] - Navigation / state context passed when returning from child modals
     */
    _showMoreOptionsModal(itemId, transitionContext = null) {
        const oldOnBack = transitionContext?.oldOnBack || this.onBack;

        // Ensure user session & policy data is accessible
        if (!this._currentUser) {
            this._currentUser = state.get('user:data');
        }

        // Snapshot current focus position to restore after modal dismissal
        if (transitionContext?.prevFocus && document.contains(transitionContext.prevFocus)) {
            this._prevFocus = transitionContext.prevFocus;
            this._prevSection = transitionContext.prevSection || 'person-fav-actions';
        } else if (!this._prevFocus || !document.contains(this._prevFocus)) {
            const currentFocused = focusManager.getFocused();
            if (currentFocused && document.contains(currentFocused)) {
                this._prevFocus = currentFocused;
                this._prevSection = focusManager.getActiveSection() || 'person-fav-actions';
            } else {
                this._prevFocus = this.$('.more-btn') || this.$('#person-fav-actions button');
                this._prevSection = 'person-fav-actions';
            }
        }

        // Track whether artwork modifications occurred in sub-dialogs
        if (transitionContext?.hasModified) {
            this._hasModifiedArtwork = true;
        }

        const options = [
            { id: 'refresh', label: i18n.t('RefreshMetadata') || 'Refresh metadata' },
            { id: 'edit-images', label: i18n.t('EditImages') || 'Edit Images' }
        ];

        const overlay = createOptionsOverlay({
            id: 'details-more-menu',
            title: i18n.t('MoreOptions') || 'More Options',
            options,
            cancelId: 'btn-modal-cancel',
            cancelLabel: i18n.t('ButtonCancel') || 'Cancel'
        });

        // Register focus sections with FocusManager
        const optionsSection = 'person-more-menu';
        const actionsSection = 'person-more-menu-actions';

        this._isMoreMenuOpen = true;

        // Mark the action button active while the modal is open
        const moreBtn = this.$('.more-btn') || this.$('#btn-person-more');
        if (moreBtn) {
            moreBtn.classList.add('active');
        }

        registerOptionsFocus(overlay, optionsSection, actionsSection, { enterTo: 'last' }, true);

        // Helper to cleanly dismiss menu and restore focus
        this._closeMoreMenu = () => {
            if (!this._isMoreMenuOpen) return;

            // Remove active visual state from more options button
            const moreBtn = this.$('.more-btn') || this.$('#btn-person-more');
            if (moreBtn) {
                moreBtn.classList.remove('active');
            }

            this._isMoreMenuOpen = false;
            overlay.classList.remove('visible');

            // Unregister temporary modal focus sections
            focusManager.unregister(optionsSection);
            focusManager.unregister(actionsSection);

            // Remove overlay from DOM once fade transition completes
            setTimeout(() => {
                if (!this._isMoreMenuOpen) overlay.remove();
            }, 300);

            // Restore focus back to previous active section and button
            const targetSection = this._prevSection || 'person-fav-actions';
            focusManager.setActiveSection(targetSection, false);

            if (this._prevFocus && document.contains(this._prevFocus)) {
                focusManager.focusElement(this._prevFocus);
            } else {
                const fallbackEl = this.$('.more-btn') || this.$('#person-fav-actions button');
                if (fallbackEl) {
                    focusManager.focusElement(fallbackEl);
                } else {
                    focusManager.setActiveSection(targetSection, true);
                }
            }

            // Reset focus tracking
            this._prevFocus = null;
            this._prevSection = null;
            this.onBack = oldOnBack;

            // Trigger refresh if artwork or metadata was modified in sub-modals
            if (this._hasModifiedArtwork) {
                this._hasModifiedArtwork = false;
                this._refreshItem();
            }
        };

        // Handle hardware back or escape key
        this.onBack = () => {
            this._closeMoreMenu();
            return true;
        };

        // Dismiss when tapping or clicking on backdrop overlay
        overlay.onclick = (e) => {
            if (e.target === overlay) this._closeMoreMenu();
        };

        // Wire selection triggers for menu options
        overlay.querySelectorAll('.modal-option-btn').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const id = btn.dataset.id;
                log.debug(`Selected more-option: ${id}`);

                if (id === 'refresh') {
                    // Close more menu without restoring focus yet, forwarding context to refresh dialog
                    this._isMoreMenuOpen = false;
                    overlay.classList.remove('visible');
                    focusManager.unregister(optionsSection);
                    focusManager.unregister(actionsSection);
                    setTimeout(() => overlay.remove(), 300);

                    this._showRefreshMetadataModal(itemId, {
                        prevFocus: this._prevFocus,
                        prevSection: this._prevSection,
                        fromMoreOptions: true,
                        oldOnBack: oldOnBack
                    });
                } else if (id === 'edit-images') {
                    // Close more menu and route directly to the visual image editor modal
                    this._isMoreMenuOpen = false;
                    overlay.classList.remove('visible');
                    focusManager.unregister(optionsSection);
                    focusManager.unregister(actionsSection);
                    setTimeout(() => overlay.remove(), 300);

                    ImageEditorModal.show(itemId, this, {
                        prevFocus: this._prevFocus,
                        prevSection: this._prevSection,
                        fromMoreOptions: true,
                        oldOnBack: oldOnBack
                    });
                }
            };
        });

        // Wire cancel button
        overlay.querySelector('#btn-modal-cancel').onclick = (e) => {
            e.stopPropagation();
            this._closeMoreMenu();
        };
    }
};
