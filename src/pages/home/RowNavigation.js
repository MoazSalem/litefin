import { linkBrowseRows } from '../browse/shared/BrowseRow.js';
import { focusManager } from '../../ui/FocusManager.js';
import { layoutManager } from '../../ui/LayoutManager.js';

export const RowNavigation = {
    /** Skeletons participate in Up/Down navigation, but the hero targets the first live row. */
    _relinkAdjacentSections(container) {
        const keys = Array.from(container.querySelectorAll('section[data-row-id]'), (el) =>
            el.getAttribute('data-row-id')
        );
        const more = this._nextDeferredDescIndex < this._deferredDescriptors.length;
        linkBrowseRows(focusManager, 'home-row-', keys, more ? () => this._handleBoundaryLeaveDown() : null);

        const top = container.querySelector('section[data-row-id]:not(.media-row--skeleton)');
        if (!top) return;
        const name = 'home-row-' + top.getAttribute('data-row-id');
        const config = focusManager.getSectionConfig(name);
        const hero = layoutManager.isHeroCarouselEnabled() && focusManager.getSectionConfig('home-hero');
        if (config) config.leaveUp = hero ? 'home-hero' : null;
        if (hero) hero.leaveDown = name;
    },

    /**
     * Resolves the FocusManager section name for the topmost live content row.
     * Dynamic fallback used for home-hero leaveDown and bidirectional navigation.
     * @private
     * @returns {string|null}
     */
    _getFirstLiveRowSectionName() {
        // Container element holding all progressive homepage rows
        const container = this.$('#home-rows') || document.getElementById('home-rows');
        if (!container) return null;

        // Prioritize the first live, non-skeleton content row
        const firstLive = container.querySelector('section[data-row-id]:not(.media-row--skeleton)');
        if (firstLive) {
            const rowId = firstLive.getAttribute('data-row-id');
            const sName = `home-row-${rowId}`;
            if (focusManager.getSectionConfig(sName)) return sName;
        }

        // Fallback: search all section elements with data-row-id in DOM order
        const allSections = container.querySelectorAll('section[data-row-id]');
        for (let i = 0; i < allSections.length; i++) {
            const rowId = allSections[i].getAttribute('data-row-id');
            const sName = `home-row-${rowId}`;
            if (focusManager.getSectionConfig(sName)) return sName;
        }

        return null;
    }
};
