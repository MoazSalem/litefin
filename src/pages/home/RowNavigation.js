import { focusManager } from '../../ui/FocusManager.js';
import { layoutManager } from '../../ui/LayoutManager.js';

export const RowNavigation = {
    /**
     * Patches the leaveUp/leaveDown FocusManager links for a newly rendered row
     * and its immediate neighbours.
     *
     * Because rows appear progressively, a previously-rendered row may not yet
     * know about its new neighbour below it. This method fixes that by:
     *   1. Setting leaveUp/leaveDown for the new row itself.
     *   2. Updating the leaveDown of the row ABOVE the new row to point at it.
     *   3. Updating the leaveUp of the row BELOW the new row to point at it.
     *
     * Only operates on sections that exist in the FocusManager registry
     * (i.e. live rows, not skeleton placeholders).
     *
     * @param {HTMLElement} container - The #home-rows container
     * @param {HTMLElement} sectionEl - The section element of the new row
     * @param {string} rowId - The descriptor.id of the new row
     */
    _relinkAdjacentSections(container, sectionEl, rowId) {
        // Collect only fully-rendered sections (not skeletons) in DOM order
        const liveSections = Array.from(container.querySelectorAll('section[data-row-id]:not(.media-row--skeleton)'));

        // Chain of ALL visible rows INCLUDING loading skeleton placeholders.
        // Skeletons are real navigation targets now: the D-pad hops into them
        // instantly while their data loads, so the Up/Down chain must link
        // through them too.
        const chainSections = Array.from(container.querySelectorAll('section[data-row-id]'));

        // Helper to get the section ID string for FocusManager
        const sId = (el) => (el ? `home-row-${el.getAttribute('data-row-id')}` : null);

        const idx = chainSections.indexOf(sectionEl);
        if (idx === -1) return;

        // ── Sweep the whole visible chain ─────────────────────────────────────
        // Rows appear progressively and in batches, so relinking only the
        // immediate neighbours of one row leaves silent gaps further down
        // (batch skeletons). A sweep keeps every registered section connected.
        const hasDeferredRows = this._nextDeferredDescIndex < this._deferredDescriptors.length;
        for (let i = 0; i < chainSections.length; i++) {
            const chainId = chainSections[i].getAttribute('data-row-id');
            const config = focusManager.getSectionConfig(`home-row-${chainId}`);
            if (!config) continue;

            const prevEl = i > 0 ? chainSections[i - 1] : null;
            const nextEl = i < chainSections.length - 1 ? chainSections[i + 1] : null;

            config.leaveUp = prevEl ? sId(prevEl) : null;

            if (nextEl) {
                config.leaveDown = sId(nextEl);
            } else if (hasDeferredRows) {
                // Last visible row but the deferred queue still has content —
                // hook Down to trigger boundary loading and auto-focus the next batch.
                config.leaveDown = () => {
                    this._handleBoundaryLeaveDown();
                    return false; // Tell FocusManager we handled navigation ourselves
                };
            } else {
                // All deferred rows exhausted — no more to load
                config.leaveDown = null;
            }
        }

        // =====================================================================
        // Bidirectional Section Linking: Top Content Row ↔ Hero Carousel
        // =====================================================================
        // vertical transitions between the hero carousel and content rows must never be severed.
        // Even if the row just rendered is not at idx 0 (e.g. out-of-order network
        // completion or prior row removal), we inspect liveSections[0] to guarantee
        // that the true topmost content row's leaveUp and the hero's leaveDown
        // always reference each other correctly.
        // =====================================================================
        const topRow = liveSections[0];
        if (topRow) {
            const topRowId = topRow.getAttribute('data-row-id');
            const topRowConfig = focusManager.getSectionConfig(`home-row-${topRowId}`);
            const hasHero = layoutManager.isHeroCarouselEnabled() && focusManager.getSectionConfig('home-hero');

            // Wire the topmost row to navigate Up into the hero section
            if (topRowConfig) {
                topRowConfig.leaveUp = hasHero ? 'home-hero' : null;
            }

            // Wire the hero carousel to navigate Down into this topmost row
            if (hasHero) {
                const heroConfig = focusManager.getSectionConfig('home-hero');
                if (heroConfig) {
                    heroConfig.leaveDown = `home-row-${topRowId}`;
                }
            }
        }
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
