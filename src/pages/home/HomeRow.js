import { titledRow, indexedRowNavigation } from '../browse/shared/BrowseRow.js';
import { VirtualCardRow } from '../../components/VirtualCardRow.js';
import { focusManager } from '../../ui/FocusManager.js';
import { markPerfOperation } from '../../utils/PerfMarker.js';
import { lazyLoader } from '../../utils/LazyLoader.js';
import { storage } from '../../utils/StorageService.js';
import { log } from './HomeConfig.js';

export const HomeRow = {
    /**
     * Replaces a skeleton placeholder with a fully functional VirtualCardRow section.
     *
     * Mutates the DOM in the most minimal way possible:
     * - Finds the existing skeleton `<section>` by `data-row-id`
     * - Rebuilds its interior (title + VirtualCardRow track)
     * - Registers a FocusManager section for the new row
     * - Tracks the VirtualCardRow in `_virtualRows` and `_rowRegistry`
     *
     * @param {RowDescriptor} descriptor
     * @param {Array} items - Fetched media items
     */
    _renderRow(descriptor, items) {
        if (typeof markPerfOperation === 'function') markPerfOperation('HomePage._renderRow');
        const container = this.$('#home-rows');
        if (!container) return;

        // Find the placeholder element for this descriptor, preferring unrendered skeleton
        let sectionEl = container.querySelector(`.media-row--skeleton[data-row-id="${descriptor.id}"]`);
        if (!sectionEl) {
            sectionEl = container.querySelector(`[data-row-id="${descriptor.id}"]`);
        }
        if (!sectionEl) {
            log.warn(`No placeholder found for row "${descriptor.id}" — skipping render`);
            return;
        }

        // Clean up any extraneous duplicate skeleton elements with this row ID
        const allMatching = Array.from(container.querySelectorAll(`[data-row-id="${descriptor.id}"]`));
        if (allMatching.length > 1) {
            allMatching.forEach((el) => {
                if (el !== sectionEl && el.classList.contains('media-row--skeleton')) {
                    el.remove();
                }
            });
        }

        const isLandscape = descriptor.layout === 'landscape';
        const isLibrary = descriptor.id === 'my-media';
        const hideLibraryLabels = storage.getItem('pref:hideLibraryLabels') === 'true';
        const thumbMode = storage.getItem('pref:libraryThumbMode') || 'off';
        const isDynamicThumbMode = thumbMode !== 'off';
        const shouldHideLabels = isLibrary && (hideLibraryLabels || isDynamicThumbMode);

        // Assign the final row index based on DOM order (used for focus linking)
        // We read the position NOW because the skeleton is already in the DOM in
        // the correct final order, so the index is stable.
        const allSections = Array.from(container.querySelectorAll('section[data-row-id]'));
        const rowIndex = allSections.indexOf(sectionEl);

        // ── Update the section element in-place ───────────────────────────────
        // Update class list: remove skeleton state, keep label-hiding modifier
        sectionEl.className = `media-row${shouldHideLabels ? ' library-no-labels' : ''}`;
        sectionEl.setAttribute('data-row-index', rowIndex);

        // Replace interior with real structure (title + VirtualCardRow scaffold)
        sectionEl.innerHTML = titledRow(descriptor.title, `row-items-${descriptor.id}`);

        // ── Instantiate VirtualCardRow ────────────────────────────────────────
        const trackEl = sectionEl.querySelector('.row-items-track');

        const cardType = descriptor.cardType || 'poster';
        const rowItemsEl = sectionEl.querySelector('.row-items');
        const rowWidth = rowItemsEl ? rowItemsEl.clientWidth : 0;
        const { visibleCount, initialWindow } = this._computeRowSizing(isLandscape, cardType, rowWidth);

        const virtualRow = new VirtualCardRow(trackEl, items, {
            isLandscape,
            cardType,
            hideLabels: shouldHideLabels,
            visibleCount,
            initialWindow,
            focusSectionId: `home-row-${descriptor.id}`,
            // Card render function — delegates to CardRenderer via Page._renderMediaCard
            renderCard: (item) =>
                this._renderMediaCard(
                    item,
                    isLandscape,
                    descriptor.cardType || descriptor.contextType || 'poster',
                    descriptor.contextType
                )
        });

        // ── Register FocusManager section for this row ────────────────────────
        // We register on .row-items (not .media-row) to get CSS containment benefits.
        // Note: leaveUp and leaveDown start as null and are patched by
        // _relinkAdjacentSections() after each row renders, so that progressively
        // appearing rows always have correct D-pad navigation links.
        const itemsContainer = sectionEl.querySelector('.row-items');

        this.registerFocusSection(`home-row-${descriptor.id}`, itemsContainer, {
            orientation: 'horizontal',
            leaveUp: null, // Patched post-render by _relinkAdjacentSections()
            leaveDown: null, // Patched post-render by _relinkAdjacentSections()
            leaveLeft: 'sidebar',

            ...indexedRowNavigation(virtualRow, focusManager),

            // Restore specific virtual index (used by back-navigation state)
            onRestoreIndex: (index) => virtualRow.focusByIndex(index)
        });

        // ── Transfer focus that landed on this row's skeleton ─────────────────
        // If the D-pad hopped into the skeleton placeholder while data was still
        // loading, its focus element was just destroyed by the innerHTML swap
        // above. Restore focus onto the real card at the remembered skeleton
        // position so the cursor neither freezes nor jumps to the row start.
        const prevFocused = focusManager.getFocused();
        const activeSection = focusManager.getActiveSection();
        if (activeSection === `home-row-${descriptor.id}` && (!prevFocused || !document.contains(prevFocused))) {
            const skeletonIndex = parseInt(
                (prevFocused && prevFocused.dataset && prevFocused.dataset.skeletonIndex) || '0',
                10
            );
            const focusNode = virtualRow.focusByIndex(isNaN(skeletonIndex) ? 0 : skeletonIndex);
            if (focusNode) {
                focusManager.focusElement(focusNode, { instantScroll: true });
            }
        }

        // ── Track row state ───────────────────────────────────────────────────
        this._rowRegistry.set(descriptor.id, { descriptor, sectionEl, virtualRow });
        this._virtualRows.push(virtualRow); // Ordered list for offset cache pre-warming

        // Start lazy loader for any images in this newly added row
        lazyLoader.observe(sectionEl);

        // ── Patch D-pad Up/Down links for this row and its neighbours ─────────
        // Since rows render progressively, we re-link surrounding sections after
        // each row appears so navigation is always correct and up-to-date.
        this._relinkAdjacentSections(container, sectionEl, descriptor.id);

        // ── First row focus initialization ────────────────────────────────────
        // The very first row to finish rendering should receive focus
        // (unless we're restoring a back-navigation state).
        this._renderedRowCount++;
        this._checkFocusRestoration(descriptor.id, true);

        log.debug(`Row "${descriptor.id}" rendered at index ${rowIndex} (${items.length} items)`);
    }
};
