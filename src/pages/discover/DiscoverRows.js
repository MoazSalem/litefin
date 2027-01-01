import { mountBrowseRow } from '../browse/shared/MountBrowseRow.js';
import { focusManager } from '../../ui/FocusManager.js';
import { lazyLoader } from '../../utils/LazyLoader.js';
import { escapeHtml } from '../../utils/Utils.js';
import { titledRow } from '../browse/shared/BrowseRow.js';

export const DiscoverRows = {
    /**
     * Renders a single row, mounts its VirtualCardRow instance, and inserts it
     * into the DOM in correct descriptor order.
     *
     * @param {Object} def - The row descriptor definition.
     * @param {Array} items - The normalized item list.
     * @param {number} defIndex - The canonical descriptor sequence index.
     * @private
     */
    _renderAndMountRow(def, items, defIndex) {
        const container = this.$('#discover-rows');
        if (!container || !items || items.length === 0) return;
        if (this._rowRegistry.has(def.key)) return;

        const isLandscape = def.cardType === 'landscape';
        const hasNoCardLabels = Boolean(def.noCardLabels);

        // Create the section container for the row
        const sectionEl = document.createElement('section');
        sectionEl.className = hasNoCardLabels ? 'media-row media-row--no-card-labels' : 'media-row';
        sectionEl.setAttribute('data-row-id', def.key);
        sectionEl.setAttribute('data-def-index', defIndex);

        // Build inner HTML structure for title and horizontal scroll track.
        // Custom row titles come from Seerr, so they are escaped.
        const titleText = escapeHtml(def.title);
        sectionEl.innerHTML = titledRow(titleText, `row-items-${def.key}`);

        // Insert section into DOM in correct sequence order by finding the first following section
        const existingSections = Array.from(container.querySelectorAll('section[data-def-index]'));
        const nextSibling = existingSections.find((el) => parseInt(el.getAttribute('data-def-index'), 10) > defIndex);

        if (nextSibling) {
            container.insertBefore(sectionEl, nextSibling);
        } else {
            container.appendChild(sectionEl);
        }

        // Initialize VirtualCardRow for high-performance windowed rendering
        const virtualRow = mountBrowseRow(this, sectionEl, items, {
            isLandscape,
            cardType: def.cardType || 'poster',
            visibleCount: 10,
            initialWindow: Math.min(items.length, 12),
            focusSectionId: `discover-row-${def.key}`,
            renderCard: (item) => this._renderMediaCard(item, isLandscape, def.cardType || 'poster', 'discover')
        });

        // Store references in local registries
        this._rowRegistry.set(def.key, { def, defIndex, sectionEl, virtualRow });
        this._virtualRows.push(virtualRow);

        // Register with global image lazy loader
        lazyLoader.observe(sectionEl);
    },

    _destroyVirtualRows() {
        for (const [key] of this._rowRegistry) {
            focusManager.unregister(`discover-row-${key}`);
        }
        this._virtualRows = [];
        this._rowRegistry.clear();
        this._orderedRowKeys = [];
    }
};
