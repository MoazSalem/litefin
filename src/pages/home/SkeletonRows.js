import { focusManager } from '../../ui/FocusManager.js';
import { storage } from '../../utils/StorageService.js';
import CardRenderer from '../../utils/CardRenderer.js';

export const SkeletonRows = {
    /**
     * Inserts a skeleton placeholder `<section>` for each descriptor into the
     * home-rows container. Cards are rendered as static dark rectangles (no
     * animated shimmer) to give the row correct visual sizing while data loads.
     * The placeholders are replaced in-place via _renderRow() once data arrives.
     *
     * Each skeleton uses `data-row-id` to allow `_loadAndRenderRow` to find
     * its placeholder and populate it without shifting other rows.
     *
     * @param {RowDescriptor[]} descriptors
     */
    _insertSkeletonRows(descriptors) {
        // Container element holding all homepage row sections
        const container = this.$('#home-rows');
        if (!container) return;

        // Sentinel element watched by IntersectionObserver to trigger deferred loading
        const sentinel = container.querySelector('#home-rows-sentinel');
        // Layout helper to determine aspect ratio per row
        const isLandscape = (descriptor) => descriptor.layout === 'landscape';
        // User preference to suppress labels on library tiles
        const hideLibraryLabels = storage.getItem('pref:hideLibraryLabels') === 'true';

        for (const descriptor of descriptors) {
            // Defensive guard: never add a skeleton if this row already exists in the container
            // This prevents duplicate skeleton rows when resuming or switching views
            if (container.querySelector(`[data-row-id="${descriptor.id}"]`)) {
                continue;
            }

            const landscape = isLandscape(descriptor);
            const isLibrary = descriptor.id === 'my-media';
            const thumbMode = storage.getItem('pref:libraryThumbMode') || 'off';
            const isDynamicThumbMode = thumbMode !== 'off';
            const shouldHideLabels = isLibrary && (hideLibraryLabels || isDynamicThumbMode);

            // Build a skeleton section element
            const sectionEl = document.createElement('section');
            sectionEl.className = `media-row media-row--skeleton${shouldHideLabels ? ' library-no-labels' : ''}`;
            sectionEl.setAttribute('data-row-id', descriptor.id);

            // Set size variables for skeletons based on active card size scale
            const mediaLayout = document.documentElement.getAttribute('data-layout-media-rows');
            const isModern = mediaLayout === 'modern';
            const isExpanded = mediaLayout === 'expanded';
            const isModernPosters = mediaLayout === 'modern-posters';
            const isExpanding = mediaLayout === 'expanding';

            // -----------------------------------------------------------------
            // Skeleton Layout Variable Normalization
            // -----------------------------------------------------------------
            // Align skeleton placeholder metrics with active media row layout.
            // Modern & Modern Posters rows share identical poster/landscape card
            // footprints (212px poster / 396px landscape / 223px square with 26px margin).
            // Expanding layout uses distinct expansion boundaries (175.5px poster).
            // -----------------------------------------------------------------
            if (isExpanded) {
                const scale = parseFloat(storage.getItem('pref:expandedCardSizeScale')) || 1.2;
                const itemMargin = Math.round(26 * scale);
                sectionEl.style.setProperty('--card-width', `${Math.round(396 * scale)}px`);
                sectionEl.style.setProperty('--card-height', `${Math.round(222.75 * scale)}px`);
                sectionEl.style.setProperty('--card-margin', `${itemMargin}px`);
                sectionEl.style.setProperty('--card-expanded-width', `${Math.round(396 * scale)}px`);
                sectionEl.style.setProperty('--card-square-width', `${Math.round(223 * scale)}px`);
                sectionEl.style.setProperty('--card-expansion', '0px');
            } else if (isModern || isModernPosters) {
                const scale = isModernPosters
                    ? parseFloat(storage.getItem('pref:modernPostersCardSizeScale')) || 1.2
                    : parseFloat(storage.getItem('pref:modernCardSizeScale')) || 1.2;
                const itemMargin = Math.round(26 * scale);
                sectionEl.style.setProperty('--card-width', `${Math.round(212 * scale)}px`);
                sectionEl.style.setProperty('--card-height', `${Math.round(318 * scale)}px`);
                sectionEl.style.setProperty('--card-margin', `${itemMargin}px`);
                sectionEl.style.setProperty('--card-expanded-width', `${Math.round(396 * scale)}px`);
                sectionEl.style.setProperty('--card-landscape-width', `${Math.round(396 * scale)}px`);
                sectionEl.style.setProperty('--card-landscape-height', `${Math.round(222.75 * scale)}px`);
                sectionEl.style.setProperty('--card-square-width', `${Math.round(223 * scale)}px`);
                sectionEl.style.setProperty('--card-square-height', `${Math.round(223 * scale)}px`);
                sectionEl.style.setProperty('--card-expansion', '0px');
            } else if (isExpanding) {
                const scale = parseFloat(storage.getItem('pref:expandingCardSizeScale')) || 1.0;
                const itemMargin = Math.round(31 * scale);
                sectionEl.style.setProperty('--card-width', `${Math.round(175.5 * scale)}px`);
                sectionEl.style.setProperty('--card-height', `${Math.round(263.25 * scale)}px`);
                sectionEl.style.setProperty('--card-margin', `${itemMargin}px`);
                sectionEl.style.setProperty('--card-expanded-width', `${Math.round(468 * scale)}px`);
                sectionEl.style.setProperty('--card-square-width', `${Math.round(264 * scale)}px`);
                sectionEl.style.setProperty('--card-expansion', `${Math.round(292.5 * scale)}px`);
            } else {
                const scale = parseFloat(storage.getItem('pref:classicCardSizeScale')) || 1.0;
                const itemWidth = Math.round((landscape ? 400 : 240) * scale);
                const itemMargin = Math.round(24 * scale);
                sectionEl.style.setProperty('--skeleton-card-width', `${itemWidth}px`);
                sectionEl.style.setProperty('--skeleton-card-margin', `${itemMargin}px`);
            }

            // Build skeleton interior — title + static placeholder cards
            // If items for this descriptor are already prefetched in memory,
            // we don't need to generate heavy skeleton HTML with multiple cards.
            // A clean lightweight placeholder ensures the section exists in the DOM
            // without layout thrashing right before real cards are mounted.
            const hasPrefetched = Boolean(descriptor._preFetchedItems && descriptor._preFetchedItems.length > 0);
            let staticHtml = '';
            if (!hasPrefetched) {
                const skeletonCardCount = landscape || isExpanded ? 5 : 8;
                const rawHtml = CardRenderer.createSkeletonHtml(
                    skeletonCardCount,
                    landscape,
                    descriptor.cardType || 'poster',
                    shouldHideLabels
                );
                staticHtml = rawHtml.replace(/\bskeleton-shimmer\b/g, '');
            }

            sectionEl.innerHTML = `
                <h2 class="row-title">${descriptor.title}</h2>
                <div class="row-items">
                    <div class="row-items-track">
                        ${staticHtml}
                    </div>
                </div>
            `;

            // Always insert before the scroll sentinel so the sentinel remains
            // trailing at the very end of the row stream
            if (sentinel) {
                container.insertBefore(sectionEl, sentinel);
            } else {
                container.appendChild(sectionEl);
            }

            // ── Make the skeleton an instant D-pad navigation target ─────────
            // While this descriptor's data is loading, the placeholder cards are
            // focusable so pressing Down at the row boundary moves focus into
            // this section immediately instead of waiting for the network round
            // trip to finish. _renderRow() replaces the interior and re-registers
            // the same section name with the real VirtualCardRow config.
            // Prefetched descriptors (data already in memory) skip skeleton cards
            // entirely — their section stays empty and the skip loop jumps past;
            // their real row renders almost immediately after.
            if (!hasPrefetched) {
                const cards = sectionEl.querySelectorAll('.media-card');
                cards.forEach((card, i) => {
                    card.setAttribute('tabindex', '0');
                    // Keep the focus position across the skeleton → live swap
                    card.dataset.skeletonIndex = String(i);
                });
            }
            this._registerSkeletonSection(descriptor, sectionEl);
        }
    },

    /**
     * Registers a FocusManager section for a loading row's skeleton placeholder.
     *
     * This gives the D-pad an instant target when the user navigates down past
     * the last rendered row while data is still loading: focus hops into the
     * skeleton's placeholder card right away, and when the real row content
     * arrives, _renderRow() transfers focus onto the first real card at the
     * remembered skeleton index.
     *
     * @param {RowDescriptor} descriptor - Row descriptor being loaded
     * @param {HTMLElement} sectionEl - The skeleton section element
     * @private
     */
    _registerSkeletonSection(descriptor, sectionEl) {
        const itemsContainer = sectionEl.querySelector('.row-items');
        if (!itemsContainer) return;

        this.registerFocusSection(`home-row-${descriptor.id}`, itemsContainer, {
            orientation: 'horizontal',
            leaveUp: null, // Patched by _relinkAdjacentSections()
            leaveDown: null, // Patched by _relinkAdjacentSections()
            leaveLeft: 'sidebar',
            onMove: (direction, currentElement) => {
                const cards = Array.from(itemsContainer.querySelectorAll('.media-card'));
                const idx = cards.indexOf(currentElement);
                if (idx === -1) return false;
                const next = idx + (direction === 'left' ? -1 : 1);
                if (next < 0 || next >= cards.length) return false;
                focusManager.focusElement(cards[next]);
                return true;
            },
            onEnter: (fromElement, options) => {
                if (fromElement && options && options.direction === 'up') {
                    // Entering from below: land on the LAST skeleton card so the
                    // cursor position matches its source position mirrored
                    const cards = itemsContainer.querySelectorAll('.media-card');
                    return cards.length ? cards[cards.length - 1] : null;
                }
                return null;
            }
        });
    }
};
