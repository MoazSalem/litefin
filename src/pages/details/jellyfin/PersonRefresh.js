import { api } from '../../../api/index.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { i18n } from '../../../utils/i18n.js';
import { state } from '../../../core/StateManager.js';
import { toast } from '../../../ui/Toast.js';
import { logger } from '../../../utils/Logger.js';

const log = logger.create('PersonPage');

export const PersonRefresh = {
    /**
     * Show Refresh Metadata confirmation dialog for person entity.
     *
     * @param {string} itemId - Person ID to refresh
     * @param {Object} [transitionContext=null] - Navigation context from caller modal
     */
    _showRefreshMetadataModal(itemId, transitionContext = null) {
        const oldOnBack = transitionContext?.oldOnBack || this.onBack;
        const prevFocus = transitionContext?.prevFocus || focusManager.getFocused();
        const prevSection = transitionContext?.prevSection || focusManager.getActiveSection();

        // Clear existing refresh menu if present
        let overlay = document.getElementById('details-refresh-menu');
        if (overlay) overlay.remove();

        // Create overlay container
        overlay = document.createElement('div');
        overlay.id = 'details-refresh-menu';
        overlay.className = 'modal-overlay visible';
        document.body.appendChild(overlay);

        // Standard Jellyfin refresh modes
        const options = [
            {
                id: 'scan',
                label: i18n.t('ScanForNewAndUpdatedFiles') || 'Scan for new and updated files',
                mode: 'Default',
                replace: false
            },
            {
                id: 'missing',
                label: i18n.t('SearchForMissingMetadata') || 'Search for missing metadata',
                mode: 'FullRefresh',
                replace: false
            },
            {
                id: 'all',
                label: i18n.t('ReplaceAllMetadata') || 'Replace all metadata',
                mode: 'FullRefresh',
                replace: true
            }
        ];

        // Build option buttons
        const optionsHtml = options
            .map(
                (opt) => `
                <button class="modal-option-btn" data-id="${opt.id}" tabindex="0">
                    <span>${opt.label}</span>
                </button>
            `
            )
            .join('');

        // Mount refresh modal structure
        overlay.innerHTML = `
            <div class="settings-modal" role="dialog" aria-modal="true">
                <div class="modal-header">
                    <h2>${i18n.t('RefreshMetadata') || 'Refresh metadata'}</h2>
                </div>
                <div class="modal-options">
                    ${optionsHtml}
                </div>
                <div class="modal-actions">
                    <button class="modal-action-btn" id="btn-refresh-cancel" tabindex="0">${i18n.t('ButtonCancel') || 'Cancel'}</button>
                </div>
            </div>
        `;

        // Helper to close refresh modal and conditionally restore focus
        const _close = (restoreFocus = true) => {
            this.onBack = oldOnBack;
            overlay.classList.remove('visible');
            focusManager.unregister('person-refresh-menu');
            focusManager.unregister('person-refresh-actions');
            setTimeout(() => overlay.remove(), 300);

            if (restoreFocus) {
                if (prevFocus) focusManager.focusElement(prevFocus);
                if (prevSection) focusManager.setActiveSection(prevSection, false);
            }
        };

        // Handle refresh selection dispatch to server API
        const onSelect = async (optId) => {
            const opt = options.find((o) => o.id === optId);
            if (!opt) return;

            try {
                // Dispatch refresh task to Jellyfin server
                await api.refreshItem(itemId, {
                    MetadataRefreshMode: opt.mode,
                    ImageRefreshMode: opt.mode,
                    ReplaceAllMetadata: opt.replace,
                    ReplaceAllImages: opt.replace
                });

                // Clear HTTP ETag response cache and in-memory state entries
                api.clearEtagCache();
                state.clearByPrefix('home:');
                state.clearByPrefix('details:');
                state.clearByPrefix('person:');

                // Notify user that server background task has been scheduled
                toast.show(i18n.t('MessageRefreshQueued') || 'Refresh queued');

                // Re-fetch person data after a brief delay to reflect server updates
                setTimeout(() => {
                    this._refreshItem().catch(() => {});
                }, 500);
            } catch (e) {
                log.error('Failed to queue metadata refresh for person', e);
                toast.show(i18n.t('MessageRefreshFailed') || 'Refresh failed');
            }
        };

        const section = 'person-refresh-menu';
        const actionsSection = 'person-refresh-actions';

        // Register focus sections
        focusManager.register(section, overlay.querySelector('.modal-options'), {
            orientation: 'vertical',
            circular: false,
            leaveDown: actionsSection
        });

        focusManager.register(actionsSection, overlay.querySelector('.modal-actions'), {
            orientation: 'horizontal',
            leaveUp: section
        });

        focusManager.setActiveSection(section);

        // Bind clicks on refresh option buttons
        overlay.querySelectorAll('.modal-option-btn').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                onSelect(btn.dataset.id);
                _close();
            };
        });

        // Bind cancel button
        overlay.querySelector('#btn-refresh-cancel').onclick = (e) => {
            e.stopPropagation();
            _close();
        };

        // Handle back button: return to more options menu if opened from it
        this.onBack = () => {
            if (transitionContext?.fromMoreOptions) {
                _close(false);
                this._showMoreOptionsModal(itemId);
            } else {
                _close();
            }
            return true;
        };
    },

    /**
     * Re-fetch person metadata and visual assets from the server.
     * Clears cached responses and re-renders the header information and poster.
     */
    async _refreshItem() {
        if (!this._personId) return;

        try {
            log.info(`Re-fetching person metadata and assets for ${this._personId}`);

            // Clear cache entries to guarantee fresh data
            api.clearEtagCache();
            state.clearByPrefix(`details:${this._personId}`);
            state.clearByPrefix(`person:${this._personId}`);

            // Re-fetch person data
            this._person = await api.getPerson(this._personId);
            this.title = this._person.Name;

            // Re-render visual information and re-evaluate smart backdrop
            await this._renderPersonInfo();
            this._setSmartBackdrop();
        } catch (err) {
            log.error('Failed to refresh person details', err);
        }
    }
};
