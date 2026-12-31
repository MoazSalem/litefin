import { focusManager } from '../../../ui/FocusManager.js';
import { storage } from '../../../utils/StorageService.js';
import { state } from '../../../core/StateManager.js';

export const DetailsNavigation = {
    _restoreLastFocusedItem() {
        if (!this._item) return;

        const stateKey = `seerr:lastFocusedItem:${this._item._tmdbId}`;
        if (storage.getItem('pref:disableFocusRestore') === 'true') {
            state.delete(stateKey);
            return;
        }

        const lastFocusedObj = state.get(stateKey);
        if (!lastFocusedObj) return;

        const targetId = lastFocusedObj.itemId;
        const sectionId = lastFocusedObj.sectionId;
        const virtualRow = this._virtualRows ? this._virtualRows[sectionId] : null;

        if (virtualRow) {
            const index = virtualRow.items.findIndex(
                (i) => String(i.Id) === String(targetId) || String(i._tmdbId) === String(targetId)
            );
            if (index !== -1) {
                this.setActiveSection(sectionId, false);
                const node = virtualRow.focusByIndex(index);
                if (node) {
                    focusManager.focusElement(node, { instantScroll: true });
                }
            }
        }
        state.delete(stateKey);
    },

    _registerFocus() {
        const playBtn = this.$('.seerr-play-btn');
        const hasPlayAction = playBtn && !playBtn.classList.contains('hidden');
        const requestButton = this.$('.seerr-request-btn');
        const hasRequestAction = requestButton && !requestButton.classList.contains('hidden');
        const cancelBtn = this.$('.seerr-cancel-request-btn');
        const hasCancelAction = cancelBtn && !cancelBtn.classList.contains('hidden');
        const trailerBtn = this.$('.seerr-trailer-btn');
        const hasTrailerAction = trailerBtn && !trailerBtn.classList.contains('hidden');
        const hasAction =
            hasPlayAction ||
            hasRequestAction ||
            hasCancelAction ||
            !!this.$('.seerr-watchlist-btn') ||
            hasTrailerAction;

        const hasOverviewAction = !this.$('.see-more-btn')?.classList.contains('hidden');
        const hasRichMeta = !this.$('#rich-meta-container')?.classList.contains('hidden');
        const hasPeople = !this.$('#seerr-people-section')?.classList.contains('hidden');
        const hasCollection = !this.$('#seerr-collection-section')?.classList.contains('hidden');
        const hasRecs = !this.$('#seerr-recommendations-section')?.classList.contains('hidden');
        const hasSimilar = !this.$('#seerr-similar-section')?.classList.contains('hidden');

        const getDownFromActions = () => {
            if (hasOverviewAction) return 'seerr-details-overview';
            if (hasRichMeta) return 'details-rich-meta';
            if (hasPeople) return 'seerr-details-people';
            if (hasCollection) return 'seerr-details-collection';
            if (hasRecs) return 'seerr-details-recommendations';
            if (hasSimilar) return 'seerr-details-similar';
            return null;
        };

        const getDownFromOverview = () => {
            if (hasRichMeta) return 'details-rich-meta';
            if (hasPeople) return 'seerr-details-people';
            if (hasCollection) return 'seerr-details-collection';
            if (hasRecs) return 'seerr-details-recommendations';
            if (hasSimilar) return 'seerr-details-similar';
            return null;
        };

        const getDownFromRichMeta = () => {
            if (hasPeople) return 'seerr-details-people';
            if (hasCollection) return 'seerr-details-collection';
            if (hasRecs) return 'seerr-details-recommendations';
            if (hasSimilar) return 'seerr-details-similar';
            return null;
        };

        const getDownFromPeople = () => {
            if (hasCollection) return 'seerr-details-collection';
            if (hasRecs) return 'seerr-details-recommendations';
            if (hasSimilar) return 'seerr-details-similar';
            return null;
        };

        const updateSection = (name, container, opts) => {
            const existing = focusManager.getSectionConfig(name);
            if (existing) {
                if (opts.leaveUp !== undefined) existing.leaveUp = opts.leaveUp;
                if (opts.leaveDown !== undefined) existing.leaveDown = opts.leaveDown;
                if (opts.leaveLeft !== undefined) existing.leaveLeft = opts.leaveLeft;
                if (opts.orientation !== undefined) existing.orientation = opts.orientation;
                if (opts.enterTo !== undefined) existing.enterTo = opts.enterTo;
            } else if (container) {
                this.registerFocusSection(name, container, opts);
            }
        };

        if (hasAction) {
            updateSection('seerr-details-actions', this.$('#actions'), {
                orientation: 'horizontal',
                leaveLeft: 'sidebar',
                leaveDown: getDownFromActions()
            });
        }

        if (hasOverviewAction) {
            updateSection('seerr-details-overview', this.$('.details-overview'), {
                orientation: 'vertical',
                leaveUp: hasAction ? 'seerr-details-actions' : null,
                leaveDown: getDownFromOverview(),
                leaveLeft: 'sidebar'
            });
        }

        if (hasRichMeta) {
            // Target the table element directly to avoid querying or filtering inactive chips on D-pad moves
            updateSection('details-rich-meta', this.$('#rich-meta-container'), {
                orientation: 'vertical',
                selector: '#rich-meta',
                leaveUp: hasOverviewAction ? 'seerr-details-overview' : hasAction ? 'seerr-details-actions' : null,
                leaveDown: getDownFromRichMeta(),
                leaveLeft: 'sidebar',
                enterTo: 'first'
            });
        }

        if (hasPeople) {
            updateSection('seerr-details-people', this.$('#seerr-people-section'), {
                orientation: 'horizontal',
                leaveUp: hasRichMeta
                    ? 'details-rich-meta'
                    : hasOverviewAction
                      ? 'seerr-details-overview'
                      : hasAction
                        ? 'seerr-details-actions'
                        : null,
                leaveDown: getDownFromPeople(),
                leaveLeft: 'sidebar'
            });
        }

        if (hasCollection) {
            updateSection('seerr-details-collection', this.$('#seerr-collection-section'), {
                orientation: 'horizontal',
                leaveUp: hasPeople
                    ? 'seerr-details-people'
                    : hasRichMeta
                      ? 'details-rich-meta'
                      : hasOverviewAction
                        ? 'seerr-details-overview'
                        : hasAction
                          ? 'seerr-details-actions'
                          : null,
                leaveDown: hasRecs ? 'seerr-details-recommendations' : hasSimilar ? 'seerr-details-similar' : null,
                leaveLeft: 'sidebar'
            });
        }

        if (hasRecs) {
            updateSection('seerr-details-recommendations', this.$('#seerr-recommendations-section'), {
                orientation: 'horizontal',
                leaveUp: hasCollection
                    ? 'seerr-details-collection'
                    : hasPeople
                      ? 'seerr-details-people'
                      : hasRichMeta
                        ? 'details-rich-meta'
                        : hasOverviewAction
                          ? 'seerr-details-overview'
                          : hasAction
                            ? 'seerr-details-actions'
                            : null,
                leaveDown: hasSimilar ? 'seerr-details-similar' : null,
                leaveLeft: 'sidebar'
            });
        }

        if (hasSimilar) {
            updateSection('seerr-details-similar', this.$('#seerr-similar-section'), {
                orientation: 'horizontal',
                leaveUp: hasRecs
                    ? 'seerr-details-recommendations'
                    : hasCollection
                      ? 'seerr-details-collection'
                      : hasPeople
                        ? 'seerr-details-people'
                        : hasRichMeta
                          ? 'details-rich-meta'
                          : hasOverviewAction
                            ? 'seerr-details-overview'
                            : hasAction
                              ? 'seerr-details-actions'
                              : null,
                leaveLeft: 'sidebar'
            });
        }

        if (hasAction) this.setActiveSection('seerr-details-actions');
        else if (hasOverviewAction) this.setActiveSection('seerr-details-overview');
        else if (hasRichMeta) this.setActiveSection('details-rich-meta');
    }
};
