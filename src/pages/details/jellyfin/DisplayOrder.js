import { createOptionsOverlay, registerOptionsFocus } from './OptionsOverlay.js';
import { api } from '../../../api/index.js';
import MediaActionDialog from '../../../components/MediaActionDialog.js';
import { router } from '../../../core/Router.js';
import { eventBus } from '../../../core/EventBus.js';
import { focusManager } from '../../../ui/FocusManager.js';
import { logger } from '../../../utils/Logger.js';
import { i18n } from '../../../utils/i18n.js';

const log = logger.create('DetailsPage');

export const DisplayOrder = {
    _showMoreOptionsModal() {
        if (this._actionDialog?.el) return;
        if (this._isRichMetaActive) this._deactivateRichMeta();
        this._actionDialog = new MediaActionDialog(this, this._item, {
            details: true,
            user: this._currentUser,
            onRefresh: () => this._refreshItem(),
            onMembershipRemoved: (_itemId, kind) => {
                if (kind === 'collection') return this._loadItemCollections();
            },
            onVersion: (id) => this._versionSelected(id),
            onOrder: () => this._showDisplayOrderMenu(),
            onDelete: () => router.back(),
            onScan: () => {
                if (!this._item?.SeriesId || !this._item?.SeasonId) return;
                this._episodes = null;
                setTimeout(() => {
                    if (!this._isMounted) return;
                    this._loadEpisodes(this._item.SeriesId, this._itemId).catch(() => {});
                    this._loadMoreFromSeason().catch(() => {});
                }, 500);
            }
        });
        this._actionDialog.mount(document.body);
    },

    /**
     * Show Display Order selection menu
     */
    _showDisplayOrderMenu() {
        const oldOnBack = this.onBack;
        const prevFocus = focusManager.getFocused();
        const prevSection = focusManager.getActiveSection();

        const options = [
            { id: 'Default', label: i18n.t('OptionDateModified') || 'Date Modified' },
            { id: 'SortName', label: i18n.t('OptionSortName') || 'Sort Name' },
            { id: 'PremiereDate', label: i18n.t('OptionReleaseDate') || 'Release Date' }
        ];

        const overlay = createOptionsOverlay({
            id: 'details-display-order-menu',
            title: i18n.t('LabelDisplayOrder') || 'Display Order',
            options,
            cancelId: 'btn-display-order-cancel',
            cancelLabel: i18n.t('ButtonCancel')
        });

        const optionsSection = 'display-order-options';
        const actionsSection = 'display-order-actions';

        registerOptionsFocus(overlay, optionsSection, actionsSection, { enterTo: 'last' });

        const closeMenu = () => {
            overlay.classList.remove('visible');
            focusManager.unregister(optionsSection);
            focusManager.unregister(actionsSection);
            setTimeout(() => overlay.remove(), 300);

            this.onBack = oldOnBack;
            if (prevSection) focusManager.setActiveSection(prevSection, false);
            if (prevFocus) focusManager.focusElement(prevFocus);
        };

        this.onBack = () => {
            closeMenu();
            return true;
        };

        overlay.querySelectorAll('.modal-option-btn').forEach((btn) => {
            btn.onclick = async (e) => {
                e.stopPropagation();
                const value = btn.dataset.id;
                closeMenu();
                await this._updateDisplayOrder(value);
            };
        });

        overlay.querySelector('#btn-display-order-cancel').onclick = (e) => {
            e.stopPropagation();
            closeMenu();
        };

        overlay.onclick = (e) => {
            if (e.target === overlay) closeMenu();
        };
    },

    /**
     * Update the display order via API and refresh content
     */
    async _updateDisplayOrder(value) {
        log.info('Updating display order to:', value);

        try {
            // Update the local state first so the reload uses it immediately
            this._item.DisplayOrder = value;

            // Construct a clean metadata object to avoid corruption.
            // We only send the fields that are intended for metadata updates,
            // avoiding large, read-only data like MediaSources and MediaStreams.
            const updateObj = {
                Id: this._item.Id,
                Name: this._item.Name,
                OriginalTitle: this._item.OriginalTitle,
                ForcedSortName: this._item.ForcedSortName,
                DisplayOrder: value,
                Overview: this._item.Overview,
                PremiereDate: this._item.PremiereDate,
                ProductionYear: this._item.ProductionYear,
                Genres: this._item.Genres || [],
                Tags: this._item.Tags || [],
                Studios: (this._item.Studios || []).map((s) => ({ Name: s.Name || s })),
                People: (this._item.People || []).map((p) => ({
                    Name: p.Name,
                    Id: p.Id,
                    Role: p.Role,
                    Type: p.Type,
                    PrimaryImageTag: p.PrimaryImageTag
                })),
                LockData: this._item.LockData || false,
                LockedFields: this._item.LockedFields || [],
                ProviderIds: this._item.ProviderIds || {},
                Taglines: this._item.Taglines || [],
                DateCreated: this._item.DateCreated,
                Status: this._item.Status
            };

            await api.updateItem(updateObj);

            log.info('Display order updated on server');

            eventBus.emit('notify', {
                text: i18n.t('Success'),
                type: 'success'
            });

            // Reload the collection items to reflect the new order
            this._loadCollectionItems();
        } catch (error) {
            log.error('Failed to update display order:', error);
            eventBus.emit('notify', {
                text: i18n.t('LabelFailed'),
                type: 'error'
            });
        }
    }
};
