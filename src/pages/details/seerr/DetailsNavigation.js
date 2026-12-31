import { restoreCardFocus } from '../shared/CardFocus.js';
import { focusManager } from '../../../ui/FocusManager.js';

export const DetailsNavigation = {
    _restoreLastFocusedItem() {
        if (!this._item) return;

        restoreCardFocus(this, {
            virtualOnly: true,
            resolveRow: (row, itemId, sectionId) => {
                if (!row) return null;
                const index = row.items.findIndex(
                    (item) => String(item.Id) === String(itemId) || String(item._tmdbId) === String(itemId)
                );
                if (index === -1) return null;
                this.setActiveSection(sectionId, false);
                return row.focusByIndex(index);
            }
        });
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

        const sections = [
            { active: hasAction, id: 'seerr-details-actions', selector: '#actions' },
            { active: hasOverviewAction, id: 'seerr-details-overview', selector: '.details-overview', vertical: true },
            { active: hasRichMeta, id: 'details-rich-meta', selector: '#rich-meta-container', vertical: true },
            { active: hasPeople, id: 'seerr-details-people', selector: '#seerr-people-section' },
            { active: hasCollection, id: 'seerr-details-collection', selector: '#seerr-collection-section' },
            { active: hasRecs, id: 'seerr-details-recommendations', selector: '#seerr-recommendations-section' },
            { active: hasSimilar, id: 'seerr-details-similar', selector: '#seerr-similar-section' }
        ].filter((section) => section.active);

        // Update links in place so virtual row callbacks and the current index survive late arrivals.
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

        sections.forEach(({ id, selector, vertical }, index) => {
            const options = { orientation: vertical ? 'vertical' : 'horizontal', leaveLeft: 'sidebar' };
            if (id !== 'seerr-details-actions') options.leaveUp = sections[index - 1]?.id || null;
            if (id !== 'seerr-details-similar') options.leaveDown = sections[index + 1]?.id || null;
            if (id === 'details-rich-meta') {
                options.selector = '#rich-meta';
                options.enterTo = 'first';
            }
            updateSection(id, this.$(selector), options);
        });

        if (hasAction) this.setActiveSection('seerr-details-actions');
        else if (hasOverviewAction) this.setActiveSection('seerr-details-overview');
        else if (hasRichMeta) this.setActiveSection('details-rich-meta');
    }
};
